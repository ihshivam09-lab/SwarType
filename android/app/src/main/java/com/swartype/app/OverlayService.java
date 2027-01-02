package com.swartype.app;

import android.animation.ObjectAnimator;
import android.animation.PropertyValuesHolder;
import android.animation.ValueAnimator;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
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
 *
 * - Default position: bottom-right corner above the navigation/gesture bar.
 * - Free drag anywhere on screen with smooth horizontal edge snap and saved position.
 * - When "always on" is enabled, stays visible over ALL apps and the Android home screen,
 *   even when Swar Type is minimized or swiped away from recents.
 */
public class OverlayService extends Service {

    public static final String ACTION_START = "com.swartype.app.overlay.START";
    public static final String ACTION_STOP = "com.swartype.app.overlay.STOP";
    public static final String ACTION_UPDATE = "com.swartype.app.overlay.UPDATE";
    public static final String ACTION_RESET_POSITION = "com.swartype.app.overlay.RESET_POSITION";

    public static final String EXTRA_LISTENING = "listening";
    public static final String EXTRA_LABEL = "label";
    public static final String EXTRA_USER_STOP = "user_stop";

    private static final String PREFS_NAME = "swartype_overlay_prefs";
    private static final String PREF_ALWAYS_ON = "always_on";
    private static final String PREF_AUTO_LISTEN_ON_FOCUS = "auto_listen_on_focus";
    private static final String PREF_POS_SAVED = "pos_saved";
    private static final String PREF_POS_X = "pos_x";
    private static final String PREF_POS_Y = "pos_y";
    private static final String PREF_POS_EDGE_RIGHT = "pos_edge_right";
    private static final String PREF_POS_X_RATIO = "pos_x_ratio";
    private static final String PREF_POS_Y_RATIO = "pos_y_ratio";

    private static final String CHANNEL_ID = "swartype_overlay_channel";
    private static final int NOTIFICATION_ID = 4107;
    private static final int RESTART_REQUEST_CODE = 4108;

    private static boolean sRunning = false;

    private WindowManager windowManager;
    private LinearLayout rootView;
    private FrameLayout petContainer;
    private View pulseRing;
    private ImageView petAvatar;
    private TextView statusBubble;
    private WindowManager.LayoutParams params;
    private ObjectAnimator pulseAnimator;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean isListening = false;
    private boolean holdTriggered = false;
    private boolean dragged = false;
    private boolean explicitStop = false;

    private final Runnable longPressRunnable = () -> {
        if (!dragged) {
            holdTriggered = true;
            setListeningUi(true, "I am listening…");
            VoiceOverlayPlugin.emitEvent("bubbleHoldStart");
        }
    };

    public static boolean isRunning() {
        return sRunning;
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static boolean isAlwaysOnEnabled(Context ctx) {
        return prefs(ctx).getBoolean(PREF_ALWAYS_ON, true);
    }

    public static void setAlwaysOnEnabled(Context ctx, boolean enabled) {
        prefs(ctx).edit().putBoolean(PREF_ALWAYS_ON, enabled).apply();
    }

    public static boolean isAutoListenEnabled(Context ctx) {
        return prefs(ctx).getBoolean(PREF_AUTO_LISTEN_ON_FOCUS, true);
    }

    public static void setAutoListenEnabled(Context ctx, boolean enabled) {
        prefs(ctx).edit().putBoolean(PREF_AUTO_LISTEN_ON_FOCUS, enabled).apply();
    }

    public static void updateListeningState(Context ctx, boolean listening, String label) {
        if (ctx == null || !sRunning) return;
        Intent intent = new Intent(ctx, OverlayService.class);
        intent.setAction(ACTION_UPDATE);
        intent.putExtra(EXTRA_LISTENING, listening);
        intent.putExtra(EXTRA_LABEL, label);
        try {
            ctx.startService(intent);
        } catch (Exception ignored) {}
    }

    public static void resetSavedPosition(Context ctx) {
        prefs(ctx).edit()
                .remove(PREF_POS_SAVED)
                .remove(PREF_POS_X)
                .remove(PREF_POS_Y)
                .remove(PREF_POS_EDGE_RIGHT)
                .remove(PREF_POS_X_RATIO)
                .remove(PREF_POS_Y_RATIO)
                .apply();
    }

    public static void ensureRunning(Context ctx) {
        if (ctx == null) return;
        if (!Settings.canDrawOverlays(ctx)) return;
        if (!isAlwaysOnEnabled(ctx)) return;
        Intent intent = new Intent(ctx, OverlayService.class);
        intent.setAction(ACTION_START);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent);
            } else {
                ctx.startService(intent);
            }
        } catch (Exception ignored) {
            // Android 12+ may restrict background FGS launch in certain states; retry on next resume.
        }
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
            explicitStop = true;
            if (intent != null && intent.getBooleanExtra(EXTRA_USER_STOP, false)) {
                setAlwaysOnEnabled(this, false);
            }
            cancelScheduledRestart();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_RESET_POSITION.equals(action)) {
            resetSavedPosition(this);
            if (rootView != null && params != null) {
                applyDefaultBottomCorner(true);
            }
            return START_STICKY;
        }

        if (ACTION_UPDATE.equals(action)) {
            boolean listening = intent != null && intent.getBooleanExtra(EXTRA_LISTENING, false);
            String label = intent != null ? intent.getStringExtra(EXTRA_LABEL) : null;
            setListeningUi(listening, label);
            return START_STICKY;
        }

        if (!Settings.canDrawOverlays(this)) {
            explicitStop = true;
            stopSelf();
            return START_NOT_STICKY;
        }

        explicitStop = false;
        if (!startInForeground()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (rootView == null) {
            showBubble();
        }
        sRunning = true;
        return START_STICKY;
    }

    private boolean startInForeground() {
        Notification notification = buildNotification("Swar Type pet bubble is ready");
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                        ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                        : ServiceInfo.FOREGROUND_SERVICE_TYPE_MANIFEST;
                try {
                    startForeground(NOTIFICATION_ID, notification, type);
                } catch (SecurityException se) {
                    // Fallback when microphone permission isn't granted yet so the bubble can still show safely.
                    startForeground(NOTIFICATION_ID, notification);
                }
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Swar Type Floating Bubble",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps the cute floating voice typing pet ready over all apps and the home screen.");
            channel.setShowBadge(false);
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(channel);
        }
    }

    private Notification buildNotification(String text) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent openPending = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        Intent stopIntent = new Intent(this, OverlayService.class);
        stopIntent.setAction(ACTION_STOP);
        stopIntent.putExtra(EXTRA_USER_STOP, true);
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

    private int getStatusBarHeight() {
        int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return resId > 0 ? getResources().getDimensionPixelSize(resId) : dp(24);
    }

    private int getNavBarHeight() {
        int resId = getResources().getIdentifier("navigation_bar_height", "dimen", "android");
        return resId > 0 ? getResources().getDimensionPixelSize(resId) : dp(48);
    }

    private void showBubble() {
        // Vertical wrapper holding the optional "I am listening…" speech bubble above the cute pet avatar
        rootView = new LinearLayout(this);
        rootView.setOrientation(LinearLayout.VERTICAL);
        rootView.setGravity(Gravity.CENTER_HORIZONTAL);
        rootView.setClipChildren(false);
        rootView.setClipToPadding(false);
        int pad = dp(4);
        rootView.setPadding(pad, pad, pad, pad);

        // Mini speech bubble — visible when actively listening
        statusBubble = new TextView(this);
        statusBubble.setText("I am listening…");
        statusBubble.setTextColor(Color.WHITE);
        statusBubble.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        statusBubble.setTypeface(statusBubble.getTypeface(), android.graphics.Typeface.BOLD);
        statusBubble.setPadding(dp(12), dp(6), dp(12), dp(6));
        statusBubble.setElevation(dp(8));
        statusBubble.setBackground(makePillBackground("#060D21"));
        statusBubble.setVisibility(View.GONE);
        LinearLayout.LayoutParams statusLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        statusLp.bottomMargin = dp(6);
        rootView.addView(statusBubble, statusLp);

        // Circular cute pet container
        int containerSize = dp(74);
        int avatarSize = dp(58);
        petContainer = new FrameLayout(this);
        petContainer.setClipChildren(false);
        petContainer.setClipToPadding(false);
        LinearLayout.LayoutParams containerLp = new LinearLayout.LayoutParams(containerSize, containerSize);
        rootView.addView(petContainer, containerLp);

        // Animated pulse halo ring visible while actively listening
        pulseRing = new View(this);
        GradientDrawable ringBg = new GradientDrawable();
        ringBg.setShape(GradientDrawable.OVAL);
        ringBg.setColor(Color.parseColor("#662563EB"));
        pulseRing.setBackground(ringBg);
        pulseRing.setAlpha(0f);
        FrameLayout.LayoutParams ringLp = new FrameLayout.LayoutParams(avatarSize + dp(12), avatarSize + dp(12));
        ringLp.gravity = Gravity.CENTER;
        petContainer.addView(pulseRing, ringLp);

        // Circular pet badge with soft sky-blue/white border and elevation
        FrameLayout badge = new FrameLayout(this);
        badge.setElevation(dp(10));
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setShape(GradientDrawable.OVAL);
        badgeBg.setColor(Color.parseColor("#E6F2FF"));
        badgeBg.setStroke(dp(2), Color.WHITE);
        badge.setBackground(badgeBg);
        badge.setClipToOutline(true);
        badge.setOutlineProvider(android.view.ViewOutlineProvider.BACKGROUND);

        petAvatar = new ImageView(this);
        petAvatar.setImageResource(R.drawable.pet_idle);
        petAvatar.setScaleType(ImageView.ScaleType.CENTER_CROP);
        FrameLayout.LayoutParams avLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        );
        badge.addView(petAvatar, avLp);

        FrameLayout.LayoutParams badgeLp = new FrameLayout.LayoutParams(avatarSize, avatarSize);
        badgeLp.gravity = Gravity.CENTER;
        petContainer.addView(badge, badgeLp);

        // Small corner close chip to hide the bubble anytime
        ImageView closeIcon = new ImageView(this);
        closeIcon.setImageResource(R.drawable.ic_overlay_close);
        closeIcon.setPadding(dp(4), dp(4), dp(4), dp(4));
        closeIcon.setElevation(dp(12));
        GradientDrawable closeBg = new GradientDrawable();
        closeBg.setShape(GradientDrawable.OVAL);
        closeBg.setColor(Color.parseColor("#CC060D21"));
        closeBg.setStroke(dp(1), Color.WHITE);
        closeIcon.setBackground(closeBg);
        closeIcon.setContentDescription("Hide floating pet");
        closeIcon.setOnClickListener(v -> {
            explicitStop = true;
            setAlwaysOnEnabled(this, false);
            cancelScheduledRestart();
            VoiceOverlayPlugin.emitEvent("overlayDismissed");
            stopSelf();
        });
        FrameLayout.LayoutParams closeLp = new FrameLayout.LayoutParams(dp(20), dp(20));
        closeLp.gravity = Gravity.TOP | Gravity.END;
        closeLp.topMargin = dp(2);
        closeLp.rightMargin = dp(2);
        petContainer.addView(closeIcon, closeLp);

        int windowType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;

        // Small WRAP_CONTENT overlay + FLAG_NOT_FOCUSABLE + FLAG_NOT_TOUCH_MODAL so ALL apps underneath work normally!
        params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                windowType,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
        );
        params.gravity = Gravity.TOP | Gravity.START;

        SharedPreferences p = prefs(this);
        if (p.getBoolean(PREF_POS_SAVED, false)) {
            restoreSavedPosition();
        } else {
            applyDefaultBottomCorner(false);
        }

        setupDragAndTap(badge);
        try {
            windowManager.addView(rootView, params);
            rootView.post(() -> {
                if (rootView == null || params == null) return;
                if (prefs(this).getBoolean(PREF_POS_SAVED, false)) {
                    clampAndApply(params.x, params.y);
                } else {
                    applyDefaultBottomCorner(false);
                }
            });
        } catch (Exception e) {
            rootView = null;
        }
    }

    private void applyDefaultBottomCorner(boolean saveNow) {
        if (params == null) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int viewW = (rootView != null && rootView.getWidth() > 0) ? rootView.getWidth() : dp(82);
        int viewH = (rootView != null && rootView.getHeight() > 0) ? rootView.getHeight() : dp(82);
        int marginX = dp(10);
        int bottomSafe = getNavBarHeight() + dp(18);
        params.x = Math.max(marginX, dm.widthPixels - viewW - marginX);
        params.y = Math.max(getStatusBarHeight() + dp(12), dm.heightPixels - viewH - bottomSafe);
        if (rootView != null && rootView.isAttachedToWindow()) {
            try {
                windowManager.updateViewLayout(rootView, params);
            } catch (Exception ignored) {}
        }
        if (saveNow) {
            savePosition();
        }
    }

    private void restoreSavedPosition() {
        if (params == null) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        SharedPreferences p = prefs(this);
        int viewW = (rootView != null && rootView.getWidth() > 0) ? rootView.getWidth() : dp(82);
        int viewH = (rootView != null && rootView.getHeight() > 0) ? rootView.getHeight() : dp(82);
        int minX = dp(4);
        int maxX = Math.max(minX, dm.widthPixels - viewW - dp(4));
        int minY = getStatusBarHeight() + dp(6);
        int maxY = Math.max(minY, dm.heightPixels - viewH - getNavBarHeight() - dp(6));

        float xRatio = p.getFloat(PREF_POS_X_RATIO, -1f);
        float yRatio = p.getFloat(PREF_POS_Y_RATIO, -1f);

        int x;
        int y;
        if (xRatio >= 0f && xRatio <= 1f) {
            x = Math.round(minX + xRatio * (maxX - minX));
        } else {
            x = p.getInt(PREF_POS_X, maxX);
        }
        if (yRatio >= 0f && yRatio <= 1f) {
            y = Math.round(minY + yRatio * (maxY - minY));
        } else {
            y = p.getInt(PREF_POS_Y, maxY);
        }
        params.x = Math.max(minX, Math.min(maxX, x));
        params.y = Math.max(minY, Math.min(maxY, y));
    }

    private void clampAndApply(int x, int y) {
        if (params == null || rootView == null) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int viewW = rootView.getWidth() > 0 ? rootView.getWidth() : dp(82);
        int viewH = rootView.getHeight() > 0 ? rootView.getHeight() : dp(82);
        int minX = dp(4);
        int minY = getStatusBarHeight() + dp(6);
        int maxX = Math.max(minX, dm.widthPixels - viewW - dp(4));
        int maxY = Math.max(minY, dm.heightPixels - viewH - getNavBarHeight() - dp(6));

        params.x = Math.max(minX, Math.min(maxX, x));
        params.y = Math.max(minY, Math.min(maxY, y));
        try {
            windowManager.updateViewLayout(rootView, params);
        } catch (Exception ignored) {}
    }

    private void savePosition() {
        if (params == null) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int viewW = (rootView != null && rootView.getWidth() > 0) ? rootView.getWidth() : dp(82);
        int viewH = (rootView != null && rootView.getHeight() > 0) ? rootView.getHeight() : dp(82);
        int minX = dp(4);
        int maxX = Math.max(minX, dm.widthPixels - viewW - dp(4));
        int minY = getStatusBarHeight() + dp(6);
        int maxY = Math.max(minY, dm.heightPixels - viewH - getNavBarHeight() - dp(6));
        float xRatio = maxX > minX ? (float) (params.x - minX) / (float) (maxX - minX) : 1f;
        float yRatio = maxY > minY ? (float) (params.y - minY) / (float) (maxY - minY) : 1f;
        xRatio = Math.max(0f, Math.min(1f, xRatio));
        yRatio = Math.max(0f, Math.min(1f, yRatio));

        prefs(this).edit()
                .putBoolean(PREF_POS_SAVED, true)
                .putInt(PREF_POS_X, params.x)
                .putInt(PREF_POS_Y, params.y)
                .putFloat(PREF_POS_X_RATIO, xRatio)
                .putFloat(PREF_POS_Y_RATIO, yRatio)
                .apply();
    }

    private GradientDrawable makePillBackground(String hex) {
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.RECTANGLE);
        bg.setCornerRadius(dp(999));
        bg.setColor(Color.parseColor(hex));
        bg.setStroke(dp(1), Color.parseColor("#66FFFFFF"));
        return bg;
    }

    private void setupDragAndTap(View touchView) {
        touchView.setOnTouchListener(new View.OnTouchListener() {
            private int startX, startY;
            private float touchX, touchY;
            private final int dragSlop = dp(6);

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
                        v.animate().scaleX(0.92f).scaleY(0.92f).setDuration(90).start();
                        handler.postDelayed(longPressRunnable, 420);
                        return true;

                    case MotionEvent.ACTION_MOVE:
                        int dx = Math.round(event.getRawX() - touchX);
                        int dy = Math.round(event.getRawY() - touchY);
                        if (Math.abs(dx) > dragSlop || Math.abs(dy) > dragSlop) {
                            dragged = true;
                            handler.removeCallbacks(longPressRunnable);
                        }
                        if (dragged) {
                            clampAndApply(startX + dx, startY + dy);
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
                            // Free placement anywhere on screen — never snap away from where user dropped it!
                            savePosition();
                        } else {
                            // Instant visual feedback right on tap
                            boolean nextListen = !isListening;
                            setListeningUi(nextListen, nextListen ? "I am listening…" : "Speak");
                            VoiceOverlayPlugin.emitEvent("bubbleToggle");
                        }
                        return true;
                }
                return false;
            }
        });
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (rootView != null && params != null) {
            rootView.post(() -> {
                if (prefs(this).getBoolean(PREF_POS_SAVED, false)) {
                    restoreSavedPosition();
                    try {
                        windowManager.updateViewLayout(rootView, params);
                    } catch (Exception ignored) {}
                } else {
                    applyDefaultBottomCorner(false);
                }
            });
        }
    }

    private void setListeningUi(boolean listening, String customLabel) {
        handler.post(() -> {
            isListening = listening;
            if (petAvatar != null) {
                petAvatar.setImageResource(listening ? R.drawable.pet_listen : R.drawable.pet_idle);
            }
            if (statusBubble != null) {
                if (listening) {
                    statusBubble.setText(customLabel != null && !customLabel.isEmpty() ? customLabel : "I am listening…");
                    statusBubble.setVisibility(View.VISIBLE);
                } else {
                    statusBubble.setVisibility(View.GONE);
                }
            }
            if (listening) {
                startPulse();
            } else {
                stopPulse();
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, buildNotification(listening ? "I am listening…" : "Swar Type pet bubble is ready"));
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

    private void scheduleRestart() {
        if (explicitStop) return;
        if (!isAlwaysOnEnabled(this) || !Settings.canDrawOverlays(this)) return;
        Intent restartIntent = new Intent(getApplicationContext(), OverlayService.class);
        restartIntent.setAction(ACTION_START);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pending = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? PendingIntent.getForegroundService(getApplicationContext(), RESTART_REQUEST_CODE, restartIntent, piFlags)
                : PendingIntent.getService(getApplicationContext(), RESTART_REQUEST_CODE, restartIntent, piFlags);
        AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        if (am != null) {
            try {
                am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 800, pending);
            } catch (Exception ignored) {}
        }
    }

    private void cancelScheduledRestart() {
        Intent restartIntent = new Intent(getApplicationContext(), OverlayService.class);
        restartIntent.setAction(ACTION_START);
        int piFlags = PendingIntent.FLAG_NO_CREATE
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pending = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? PendingIntent.getForegroundService(getApplicationContext(), RESTART_REQUEST_CODE, restartIntent, piFlags)
                : PendingIntent.getService(getApplicationContext(), RESTART_REQUEST_CODE, restartIntent, piFlags);
        AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        if (am != null && pending != null) {
            try {
                am.cancel(pending);
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (!explicitStop && isAlwaysOnEnabled(this) && Settings.canDrawOverlays(this)) {
            scheduleRestart();
        }
        super.onTaskRemoved(rootIntent);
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
