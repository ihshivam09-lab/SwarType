package com.swartype.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;

/**
 * Restores the always-on floating bubble after app update or device boot
 * (safely guarded against Android 14+ background FGS restrictions).
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            if (OverlayService.isAlwaysOnEnabled(context) && Settings.canDrawOverlays(context)) {
                OverlayService.ensureRunning(context);
            }
        }
    }
}
