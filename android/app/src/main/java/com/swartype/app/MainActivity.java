package com.swartype.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

/**
 * MainActivity configured for hardware acceleration, WebAssembly, IndexedDB offline storage,
 * runtime microphone permissions in WebView, and the VoiceOverlay native plugin.
 */
public class MainActivity extends BridgeActivity {

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(VoiceOverlayPlugin.class);
        super.onCreate(savedInstanceState);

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
}
