package com.swartype.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;
import android.os.Debug;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Hardware-backed AndroidKeyStore AES-256-GCM storage and runtime integrity helper
 * for Swar Type (signature verification, debug/tamper detection, root heuristics).
 *
 * Note: Subscription/Pro entitlement is verified server-side via read-only Firestore
 * entitlements (users/{uid}/entitlements/{id}) and never trusted as a local boolean flag.
 */
public final class SecurityHelper {

    private static final String KEY_ALIAS = "swartype_secure_storage_key_v1";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String SECURE_PREFS = "swartype_secure_prefs";
    private static final String CIPHER_MODE = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;

    private SecurityHelper() {}

    public static boolean isDebuggable(Context ctx) {
        return (ctx.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    public static boolean isDebuggerAttached() {
        return Debug.isDebuggerConnected() || Debug.waitingForDebugger();
    }

    public static boolean hasRootIndicators() {
        String tags = Build.TAGS;
        if (tags != null && tags.contains("test-keys")) return true;
        String[] paths = {
                "/system/app/Superuser.apk",
                "/sbin/su",
                "/system/bin/su",
                "/system/xbin/su",
                "/data/local/xbin/su",
                "/data/local/bin/su",
                "/system/sd/xbin/su",
                "/system/bin/failsafe/su",
                "/data/local/su",
        };
        for (String p : paths) {
            if (new File(p).exists()) return true;
        }
        return false;
    }

    public static String getSigningCertSha256(Context ctx) {
        try {
            PackageManager pm = ctx.getPackageManager();
            String pkg = ctx.getPackageName();
            Signature[] sigs;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                SigningInfo si = info.signingInfo;
                if (si == null) return "";
                sigs = si.hasMultipleSigners() ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
            } else {
                @SuppressWarnings("deprecation")
                PackageInfo info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
                sigs = info.signatures;
            }
            if (sigs == null || sigs.length == 0) return "";
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(sigs[0].toByteArray());
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(String.format("%02x", b & 0xff));
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    public static JSObject getIntegrityReport(Context ctx) {
        boolean debuggable = isDebuggable(ctx);
        boolean debugger = isDebuggerAttached();
        boolean rootHints = hasRootIndicators();
        String certSha256 = getSigningCertSha256(ctx);
        String expected = BuildConfig.EXPECTED_CERT_SHA256 != null
                ? BuildConfig.EXPECTED_CERT_SHA256.trim().toLowerCase().replace(":", "")
                : "";
        boolean signatureVerified = !certSha256.isEmpty() && (expected.isEmpty() || certSha256.equals(expected));
        boolean tampered = !signatureVerified || (!debuggable && debugger);

        JSObject ret = new JSObject();
        ret.put("signatureVerified", signatureVerified);
        ret.put("signaturePinned", !expected.isEmpty());
        ret.put("isDebuggable", debuggable);
        ret.put("debuggerAttached", debugger);
        ret.put("rootIndicators", rootHints);
        ret.put("tampered", tampered);
        ret.put("certFingerprintPrefix", certSha256.length() >= 12 ? certSha256.substring(0, 12) : "");
        return ret;
    }

    private static SecretKey getOrCreateKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build();
        kg.init(spec);
        return kg.generateKey();
    }

    public static boolean putSecureString(Context ctx, String key, String value) {
        if (ctx == null || key == null) return false;
        try {
            SecretKey sk = getOrCreateKey();
            Cipher cipher = Cipher.getInstance(CIPHER_MODE);
            cipher.init(Cipher.ENCRYPT_MODE, sk);
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal((value != null ? value : "").getBytes(StandardCharsets.UTF_8));
            String encoded = Base64.encodeToString(iv, Base64.NO_WRAP)
                    + ":"
                    + Base64.encodeToString(ct, Base64.NO_WRAP);
            SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE);
            sp.edit().putString(key, encoded).apply();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public static String getSecureString(Context ctx, String key, String fallback) {
        if (ctx == null || key == null) return fallback;
        try {
            SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE);
            String stored = sp.getString(key, null);
            if (stored == null || !stored.contains(":")) return fallback;
            String[] parts = stored.split(":", 2);
            byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
            byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
            SecretKey sk = getOrCreateKey();
            Cipher cipher = Cipher.getInstance(CIPHER_MODE);
            cipher.init(Cipher.DECRYPT_MODE, sk, new GCMParameterSpec(GCM_TAG_BITS, iv));
            return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return fallback;
        }
    }
}
