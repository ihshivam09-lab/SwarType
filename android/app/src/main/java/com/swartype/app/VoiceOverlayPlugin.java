package com.swartype.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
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

    private JSObject buildStatusObject() {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("overlayGranted", Settings.canDrawOverlays(ctx));
        ret.put("accessibilityEnabled", VoiceAccessibilityService.isEnabled(ctx));
        ret.put("micGranted", getPermissionState("microphone") == PermissionState.GRANTED);
        ret.put("overlayRunning", OverlayService.isRunning());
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
    public void startOverlay(PluginCall call) {
        Context ctx = getContext();
        if (!Settings.canDrawOverlays(ctx)) {
            call.reject("Overlay permission not granted");
            return;
        }
        Intent intent = new Intent(ctx, OverlayService.class);
        intent.setAction(OverlayService.ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.startForegroundService(intent);
        } else {
            ctx.startService(intent);
        }
        JSObject res = buildStatusObject();
        res.put("overlayRunning", true);
        call.resolve(res);
    }

    @PluginMethod
    public void stopOverlay(PluginCall call) {
        Context ctx = getContext();
        Intent intent = new Intent(ctx, OverlayService.class);
        intent.setAction(OverlayService.ACTION_STOP);
        ctx.startService(intent);
        JSObject res = buildStatusObject();
        res.put("overlayRunning", false);
        call.resolve(res);
    }

    @PluginMethod
    public void updateOverlayState(PluginCall call) {
        Context ctx = getContext();
        boolean listening = Boolean.TRUE.equals(call.getBoolean("listening", false));
        String label = call.getString("label", listening ? "Listening…" : "Speak");
        Intent intent = new Intent(ctx, OverlayService.class);
        intent.setAction(OverlayService.ACTION_UPDATE);
        intent.putExtra(OverlayService.EXTRA_LISTENING, listening);
        intent.putExtra(OverlayService.EXTRA_LABEL, label);
        ctx.startService(intent);
        call.resolve();
    }

    @PluginMethod
    public void insertText(PluginCall call) {
        String text = call.getString("text", "");
        boolean inserted = VoiceAccessibilityService.insertTextOrCopy(getContext(), text);
        JSObject ret = new JSObject();
        ret.put("inserted", inserted);
        ret.put("copied", !inserted);
        call.resolve(ret);
    }
}
