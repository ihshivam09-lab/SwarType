package com.swartype.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.lang.ref.WeakReference;

/**
 * Custom Capacitor plugin bridging Swar Type's web speech engine with Android's
 * Floating Overlay Bubble (OverlayService) and System-Wide Auto-Paste (VoiceAccessibilityService).
 */
@CapacitorPlugin(
        name = "VoiceOverlay",
        permissions = {
                @Permission(
                        alias = "microphone",
                        strings = { Manifest.permission.RECORD_AUDIO }
                )
        }
)
public class VoiceOverlayPlugin extends Plugin {

    private static WeakReference<VoiceOverlayPlugin> sActive = new WeakReference<>(null);

    @Override
    public void load() {
        super.load();
        sActive = new WeakReference<>(this);
    }

    @Override
    protected void handleOnDestroy() {
        if (sActive.get() == this) {
            sActive = new WeakReference<>(null);
        }
        super.handleOnDestroy();
    }

    public static void emitEvent(String eventName) {
        VoiceOverlayPlugin plugin = sActive.get();
        if (plugin != null) {
            plugin.notifyListeners(eventName, new JSObject(), true);
        }
    }

    private boolean isBatteryUnrestricted(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        return pm == null || pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
    }

    private JSObject buildStatusObject() {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("overlayGranted", Settings.canDrawOverlays(ctx));
        ret.put("accessibilityEnabled", VoiceAccessibilityService.isEnabled(ctx));
        ret.put("micGranted", getPermissionState("microphone") == PermissionState.GRANTED);
        ret.put("overlayRunning", OverlayService.isRunning());
        ret.put("alwaysOn", OverlayService.isAlwaysOnEnabled(ctx));
        ret.put("autoListenOnFocus", OverlayService.isAutoListenEnabled(ctx));
        ret.put("batteryUnrestricted", isBatteryUnrestricted(ctx));
        return ret;
    }

    @PluginMethod
    public void getPermissionStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void requestMicPermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            call.resolve(buildStatusObject());
            return;
        }
        requestPermissionForAlias("microphone", call, "micPermissionCallback");
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void requestOverlayPermission(PluginCall call) {
        Context ctx = getContext();
        // Once the user enables overlay permission, default always-on to true so it stays visible everywhere.
        OverlayService.setAlwaysOnEnabled(ctx, true);
        if (!Settings.canDrawOverlays(ctx)) {
            Intent intent = new Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + ctx.getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        }
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void openAccessibilitySettings(PluginCall call) {
        Context ctx = getContext();
        Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !isBatteryUnrestricted(ctx)) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            } catch (Exception ignored) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fallback);
                } catch (Exception ignored2) {}
            }
        }
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void setAlwaysOn(PluginCall call) {
        Context ctx = getContext();
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        OverlayService.setAlwaysOnEnabled(ctx, enabled);
        if (enabled && Settings.canDrawOverlays(ctx)) {
            OverlayService.ensureRunning(ctx);
        } else if (!enabled) {
            Intent intent = new Intent(ctx, OverlayService.class);
            intent.setAction(OverlayService.ACTION_STOP);
            intent.putExtra(OverlayService.EXTRA_USER_STOP, true);
            try {
                ctx.startService(intent);
            } catch (Exception ignored) {}
        }
        JSObject res = buildStatusObject();
        res.put("alwaysOn", enabled);
        call.resolve(res);
    }

    @PluginMethod
    public void resetOverlayPosition(PluginCall call) {
        Context ctx = getContext();
        OverlayService.resetSavedPosition(ctx);
        if (OverlayService.isRunning()) {
            Intent intent = new Intent(ctx, OverlayService.class);
            intent.setAction(OverlayService.ACTION_RESET_POSITION);
            try {
                ctx.startService(intent);
            } catch (Exception ignored) {}
        }
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void startOverlay(PluginCall call) {
        Context ctx = getContext();
        if (!Settings.canDrawOverlays(ctx)) {
            call.reject("Overlay permission not granted");
            return;
        }
        OverlayService.setAlwaysOnEnabled(ctx, true);
        Intent intent = new Intent(ctx, OverlayService.class);
        intent.setAction(OverlayService.ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.startForegroundService(intent);
        } else {
            ctx.startService(intent);
        }
        JSObject res = buildStatusObject();
        res.put("overlayRunning", true);
        res.put("alwaysOn", true);
        call.resolve(res);
    }

    @PluginMethod
    public void stopOverlay(PluginCall call) {
        Context ctx = getContext();
        OverlayService.setAlwaysOnEnabled(ctx, false);
        Intent intent = new Intent(ctx, OverlayService.class);
        intent.setAction(OverlayService.ACTION_STOP);
        intent.putExtra(OverlayService.EXTRA_USER_STOP, true);
        try {
            ctx.startService(intent);
        } catch (Exception ignored) {}
        JSObject res = buildStatusObject();
        res.put("overlayRunning", false);
        res.put("alwaysOn", false);
        call.resolve(res);
    }

    @PluginMethod
    public void updateOverlayState(PluginCall call) {
        Context ctx = getContext();
        if (!OverlayService.isRunning()) {
            call.resolve();
            return;
        }
        boolean listening = Boolean.TRUE.equals(call.getBoolean("listening", false));
        String label = call.getString("label", listening ? "Listening…" : "Speak");
        Intent intent = new Intent(ctx, OverlayService.class);
        intent.setAction(OverlayService.ACTION_UPDATE);
        intent.putExtra(OverlayService.EXTRA_LISTENING, listening);
        intent.putExtra(OverlayService.EXTRA_LABEL, label);
        try {
            ctx.startService(intent);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void setAutoListenOnFocus(PluginCall call) {
        Context ctx = getContext();
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        OverlayService.setAutoListenEnabled(ctx, enabled);
        if (!enabled) {
            VoiceAccessibilityService.resetLiveSession();
        }
        JSObject res = buildStatusObject();
        res.put("autoListenOnFocus", enabled);
        call.resolve(res);
    }

    @PluginMethod
    public void resetLiveSession(PluginCall call) {
        VoiceAccessibilityService.resetLiveSession();
        call.resolve();
    }

    @PluginMethod
    public void getSecurityStatus(PluginCall call) {
        call.resolve(SecurityHelper.getIntegrityReport(getContext()));
    }

    @PluginMethod
    public void insertText(PluginCall call) {
        String text = call.getString("text", "");
        boolean isLive = Boolean.TRUE.equals(call.getBoolean("live", false));
        boolean isFinal = !isLive || Boolean.TRUE.equals(call.getBoolean("final", false));
        boolean inserted = VoiceAccessibilityService.updateLiveTextOrCopy(getContext(), text, isLive, isFinal);
        JSObject ret = new JSObject();
        ret.put("inserted", inserted);
        ret.put("copied", isFinal && !inserted);
        call.resolve(ret);
    }
}
