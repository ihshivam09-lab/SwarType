package com.swartype.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

/**
 * MainActivity configured for hardware acceleration, WebAssembly, IndexedDB offline storage,
 * runtime microphone permissions in WebView, and always-on floating bubble persistence.
 */
public class MainActivity extends BridgeActivity {

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(VoiceOverlayPlugin.class);
        super.onCreate(savedInstanceState);

        boolean debuggable = SecurityHelper.isDebuggable(this);
        WebView.setWebContentsDebuggingEnabled(debuggable);

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            // Enable hardware acceleration for smooth soundwave & UI animations
            webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);       // localStorage & IndexedDB
            settings.setDatabaseEnabled(true);         // Offline model persistence
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);

            // Hardened WebView security defaults (OWASP Mobile Top 10)
            settings.setAllowFileAccess(false);
            settings.setAllowFileAccessFromFileURLs(false);
            settings.setAllowUniversalAccessFromFileURLs(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

            // Smooth WebView audio-capture permission handoff when Android RECORD_AUDIO is granted
            webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    boolean micGranted = ContextCompat.checkSelfPermission(
                            MainActivity.this,
                            Manifest.permission.RECORD_AUDIO
                    ) == PackageManager.PERMISSION_GRANTED;

                    boolean asksAudio = false;
                    for (String res : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                            asksAudio = true;
                            break;
                        }
                    }

                    if (asksAudio && micGranted) {
                        runOnUiThread(() -> request.grant(request.getResources()));
                    } else {
                        super.onPermissionRequest(request);
                    }
                }
            });
        }
    }

    private void ensureBubbleIfEnabled() {
        if (OverlayService.isAlwaysOnEnabled(this) && Settings.canDrawOverlays(this)) {
            OverlayService.ensureRunning(this);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        ensureBubbleIfEnabled();
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        // Guarantee the floating bubble is up as soon as the user minimizes or hits Home.
        ensureBubbleIfEnabled();
    }

    @Override
    public void onPause() {
        super.onPause();
        // Keep the WebView JS timer responsive when the floating bubble is active over another app.
        if (OverlayService.isRunning() || (OverlayService.isAlwaysOnEnabled(this) && Settings.canDrawOverlays(this))) {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) {
                webView.resumeTimers();
            }
        }
    }

    @Override
    public void onStop() {
        ensureBubbleIfEnabled();
        super.onStop();
        if (OverlayService.isRunning()) {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) {
                webView.resumeTimers();
            }
        }
    }
}
