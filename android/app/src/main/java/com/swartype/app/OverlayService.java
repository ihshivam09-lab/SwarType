package com.swartype.app;

import android.animation.ObjectAnimator;
import android.animation.PropertyValuesHolder;
import android.animation.ValueAnimator;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Draggable Floating Overlay Mic Bubble for Swar Type.
 * Runs as a lightweight foreground microphone service so voice typing stays accessible over
 * WhatsApp, Gmail, Chrome, or any other Android app.
 */
public class OverlayService extends Service {

    public static final String ACTION_START = "com.swartype.app.overlay.START";
    public static final String ACTION_STOP = "com.swartype.app.overlay.STOP";
    public static final String ACTION_UPDATE = "com.swartype.app.overlay.UPDATE";
    public static final String EXTRA_LISTENING = "listening";
    public static final String EXTRA_LABEL = "label";

    private static final String CHANNEL_ID = "swartype_overlay_channel";
    private static final int NOTIFICATION_ID = 4107;

    private static boolean sRunning = false;

    private WindowManager windowManager;
    private FrameLayout rootView;
    private View pulseRing;
    private LinearLayout pill;
    private TextView labelView;
    private WindowManager.LayoutParams params;
    private ObjectAnimator pulseAnimator;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean isListening = false;
    private boolean holdTriggered = false;
    private boolean dragged = false;

    private final Runnable longPressRunnable = () -> {
        if (!dragged) {
            holdTriggered = true;
            setListeningUi(true, "Listening…");
            VoiceOverlayPlugin.emitEvent("bubbleHoldStart");
        }
    };

    public static boolean isRunning() {
        return sRunning;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;

        if (ACTION_STOP.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE.equals(action)) {
            boolean listening = intent.getBooleanExtra(EXTRA_LISTENING, false);
            String label = intent.getStringExtra(EXTRA_LABEL);
            setListeningUi(listening, label);
            return START_STICKY;
        }

        if (!Settings.canDrawOverlays(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        startInForeground();
        if (rootView == null) {
            showBubble();
        }
        sRunning = true;
        return START_STICKY;
    }

    private void startInForeground() {
        Notification notification = buildNotification("Swar Type bubble is ready");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                    ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    : ServiceInfo.FOREGROUND_SERVICE_TYPE_MANIFEST;
            try {
                startForeground(NOTIFICATION_ID, notification, type);
            } catch (Exception e) {
                startForeground(NOTIFICATION_ID, notification);
            }
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Swar Type Floating Bubble",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps the floating voice typing bubble ready over other apps.");
            channel.setShowBadge(false);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(channel);
        }
    }

    private Notification buildNotification(String text) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent openPending = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        Intent stopIntent = new Intent(this, OverlayService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(this, 1, stopIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        return builder
                .setSmallIcon(R.drawable.ic_overlay_mic)
                .setContentTitle("Swar Type")
                .setContentText(text)
                .setContentIntent(openPending)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Hide", stopPending).build())
                .build();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()
        ));
    }

    private void showBubble() {
        rootView = new FrameLayout(this);
        rootView.setClipChildren(false);
        rootView.setClipToPadding(false);
        int pad = dp(8);
        rootView.setPadding(pad, pad, pad, pad);

        // Pulse halo ring visible while actively listening
        pulseRing = new View(this);
        GradientDrawable ringBg = new GradientDrawable();
        ringBg.setShape(GradientDrawable.RECTANGLE);
        ringBg.setCornerRadius(dp(999));
        ringBg.setColor(Color.parseColor("#44C85A32"));
        pulseRing.setBackground(ringBg);
        pulseRing.setAlpha(0f);
        FrameLayout.LayoutParams ringLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        );
        ringLp.gravity = Gravity.CENTER;
        rootView.addView(pulseRing, ringLp);

        // Clean obsidian pill matching Swar Type's floating bubble design
        pill = new LinearLayout(this);
        pill.setOrientation(LinearLayout.HORIZONTAL);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setPadding(dp(12), dp(9), dp(8), dp(9));
        pill.setElevation(dp(8));
        pill.setBackground(makePillBackground("#191815"));

        ImageView micIcon = new ImageView(this);
        micIcon.setImageResource(R.drawable.ic_overlay_mic);
        LinearLayout.LayoutParams micLp = new LinearLayout.LayoutParams(dp(18), dp(18));
        micLp.setMarginEnd(dp(7));
        pill.addView(micIcon, micLp);

        labelView = new TextView(this);
        labelView.setText("Speak");
        labelView.setTextColor(Color.WHITE);
        labelView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        labelView.setTypeface(labelView.getTypeface(), android.graphics.Typeface.BOLD);
        LinearLayout.LayoutParams labelLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        labelLp.setMarginEnd(dp(6));
        pill.addView(labelView, labelLp);

        ImageView closeIcon = new ImageView(this);
        closeIcon.setImageResource(R.drawable.ic_overlay_close);
        closeIcon.setPadding(dp(4), dp(4), dp(4), dp(4));
        closeIcon.setContentDescription("Hide floating bubble");
        closeIcon.setOnClickListener(v -> {
            VoiceOverlayPlugin.emitEvent("overlayDismissed");
            stopSelf();
        });
        pill.addView(closeIcon, new LinearLayout.LayoutParams(dp(24), dp(24)));

        FrameLayout.LayoutParams pillLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT
        );
        pillLp.gravity = Gravity.CENTER;
        rootView.addView(pill, pillLp);

        int windowType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;

        params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                windowType,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
        );
        params.gravity = Gravity.TOP | Gravity.START;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        params.x = dm.widthPixels - dp(148);
        params.y = (int) (dm.heightPixels * 0.62);

        setupDragAndTap(pill);
        windowManager.addView(rootView, params);
    }

    private GradientDrawable makePillBackground(String hex) {
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.RECTANGLE);
        bg.setCornerRadius(dp(999));
        bg.setColor(Color.parseColor(hex));
        bg.setStroke(dp(1), Color.parseColor("#33FFFFFF"));
        return bg;
    }

    private void setupDragAndTap(View touchView) {
        touchView.setOnTouchListener(new View.OnTouchListener() {
            private int startX, startY;
            private float touchX, touchY;
            private final int dragSlop = dp(8);

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        startX = params.x;
                        startY = params.y;
                        touchX = event.getRawX();
                        touchY = event.getRawY();
                        dragged = false;
                        holdTriggered = false;
                        v.animate().scaleX(0.95f).scaleY(0.95f).setDuration(100).start();
                        handler.postDelayed(longPressRunnable, 380);
                        return true;

                    case MotionEvent.ACTION_MOVE:
                        int dx = Math.round(event.getRawX() - touchX);
                        int dy = Math.round(event.getRawY() - touchY);
                        if (Math.abs(dx) > dragSlop || Math.abs(dy) > dragSlop) {
                            dragged = true;
                            handler.removeCallbacks(longPressRunnable);
                        }
                        if (dragged) {
                            params.x = startX + dx;
                            params.y = Math.max(dp(24), startY + dy);
                            try {
                                windowManager.updateViewLayout(rootView, params);
                            } catch (Exception ignored) {}
                        }
                        return true;

                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL:
                        handler.removeCallbacks(longPressRunnable);
                        v.animate().scaleX(1f).scaleY(1f).setDuration(120).start();
                        if (holdTriggered) {
                            holdTriggered = false;
                            VoiceOverlayPlugin.emitEvent("bubbleHoldStop");
                        } else if (dragged) {
                            snapToEdge();
                        } else {
                            VoiceOverlayPlugin.emitEvent("bubbleToggle");
                        }
                        return true;
                }
                return false;
            }
        });
    }

    private void snapToEdge() {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int screenW = dm.widthPixels;
        int viewW = rootView != null ? rootView.getWidth() : dp(120);
        int margin = dp(8);
        int targetX = (params.x + viewW / 2) < screenW / 2 ? margin : Math.max(margin, screenW - viewW - margin);
        ValueAnimator anim = ValueAnimator.ofInt(params.x, targetX);
        anim.setDuration(220);
        anim.setInterpolator(new DecelerateInterpolator());
        anim.addUpdateListener(a -> {
            if (rootView == null) return;
            params.x = (int) a.getAnimatedValue();
            try {
                windowManager.updateViewLayout(rootView, params);
            } catch (Exception ignored) {}
        });
        anim.start();
    }

    private void setListeningUi(boolean listening, String customLabel) {
        handler.post(() -> {
            isListening = listening;
            if (pill == null || labelView == null) return;
            pill.setBackground(makePillBackground(listening ? "#C85A32" : "#191815"));
            if (customLabel != null && !customLabel.isEmpty()) {
                labelView.setText(customLabel);
            } else {
                labelView.setText(listening ? "Listening…" : "Speak");
            }
            if (listening) {
                startPulse();
            } else {
                stopPulse();
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, buildNotification(listening ? "Listening…" : "Swar Type bubble is ready"));
            }
        });
    }

    private void startPulse() {
        if (pulseAnimator != null && pulseAnimator.isRunning()) return;
        pulseRing.setAlpha(1f);
        pulseAnimator = ObjectAnimator.ofPropertyValuesHolder(
                pulseRing,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.18f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.24f),
                PropertyValuesHolder.ofFloat(View.ALPHA, 0.85f, 0f)
        );
        pulseAnimator.setDuration(1050);
        pulseAnimator.setRepeatCount(ValueAnimator.INFINITE);
        pulseAnimator.start();
    }

    private void stopPulse() {
        if (pulseAnimator != null) {
            pulseAnimator.cancel();
            pulseAnimator = null;
        }
        if (pulseRing != null) {
            pulseRing.setScaleX(1f);
            pulseRing.setScaleY(1f);
            pulseRing.setAlpha(0f);
        }
    }

    @Override
    public void onDestroy() {
        sRunning = false;
        handler.removeCallbacks(longPressRunnable);
        stopPulse();
        if (rootView != null && windowManager != null) {
            try {
                windowManager.removeView(rootView);
            } catch (Exception ignored) {}
            rootView = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
