package com.swartype.app;

import android.accessibilityservice.AccessibilityService;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.widget.Toast;

import java.lang.ref.WeakReference;
import java.util.List;

/**
 * System-wide auto-listen and live auto-typing Accessibility Service for Swar Type.
 *
 * - Whenever Swar Type's floating bubble is visible and the user taps/focuses any non-password
 *   text box in another app, automatically starts voice listening via VoiceOverlayPlugin.
 * - Streams spoken text live into that active text box using an anchored replacement session
 *   so words type continuously without duplicating or erasing existing text.
 * - Stops auto-listening when the user leaves the text box or switches away.
 */
public class VoiceAccessibilityService extends AccessibilityService {

    private static final long TRIGGER_COOLDOWN_MS = 750L;
    private static final long STOP_GRACE_MS = 1200L;

    private static WeakReference<VoiceAccessibilityService> sInstance = new WeakReference<>(null);
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    // Auto-listen tracking
    private boolean autoListenActive = false;
    private long lastTriggerAtMs = 0L;
    private String lastActivePackage = "";

    // Anchored live-typing session state
    private boolean sessionActive = false;
    private String sessionBefore = "";
    private String sessionAfter = "";
    private String sessionLastInserted = "";
    private String sessionPackage = "";

    private final Runnable checkFocusLostRunnable = () -> {
        if (!autoListenActive) return;
        if (!OverlayService.isRunning() || !OverlayService.isAlwaysOnEnabled(this)) {
            stopAutoListen();
            return;
        }
        AccessibilityNodeInfo editable = findFocusedEditable();
        if (editable == null || editable.isPassword()) {
            stopAutoListen();
        }
    };

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        sInstance = new WeakReference<>(this);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;

        // Only auto-activate when Swar Type's floating bubble is actively showing on screen.
        if (!OverlayService.isRunning()
                || !OverlayService.isAlwaysOnEnabled(this)
                || !OverlayService.isAutoListenEnabled(this)) {
            if (autoListenActive) {
                stopAutoListen();
            }
            return;
        }

        CharSequence pkgCs = event.getPackageName();
        String pkg = pkgCs != null ? pkgCs.toString() : "";
        if (pkg.isEmpty()) return;

        // Never hijack taps inside Swar Type itself or system UI overlay/status bar.
        if (getPackageName().equals(pkg)
                || "com.android.systemui".equals(pkg)) {
            return;
        }

        int eventType = event.getEventType();

        if (eventType == AccessibilityEvent.TYPE_VIEW_CLICKED
                || eventType == AccessibilityEvent.TYPE_VIEW_FOCUSED) {
            AccessibilityNodeInfo node = resolveEditableFromEvent(event);
            if (node != null && !node.isPassword()) {
                MAIN.removeCallbacks(checkFocusLostRunnable);
                String targetPkg = node.getPackageName() != null ? node.getPackageName().toString() : pkg;
                if (getPackageName().equals(targetPkg)) return;

                boolean switchedField = !targetPkg.equals(lastActivePackage);
                long now = SystemClock.elapsedRealtime();

                if (!autoListenActive || switchedField || (now - lastTriggerAtMs) > TRIGGER_COOLDOWN_MS) {
                    lastTriggerAtMs = now;
                    lastActivePackage = targetPkg;
                    if (switchedField) {
                        resetSessionInternal();
                    }
                    captureAnchorFromNode(node, targetPkg);
                    autoListenActive = true;
                    OverlayService.updateListeningState(this, true, "I am listening…");
                    VoiceOverlayPlugin.emitEvent("autoListenStart");
                }
                return;
            }

            // User tapped a non-editable view in another app while auto-listening: check shortly after.
            if (autoListenActive && eventType == AccessibilityEvent.TYPE_VIEW_CLICKED) {
                if (!isImePackage(pkg)) {
                    MAIN.removeCallbacks(checkFocusLostRunnable);
                    MAIN.postDelayed(checkFocusLostRunnable, STOP_GRACE_MS);
                }
            }
        } else if (eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            if (autoListenActive && !isImePackage(pkg)) {
                // Delay check slightly so keyboard animations / dialogs don't prematurely stop capture.
                MAIN.removeCallbacks(checkFocusLostRunnable);
                MAIN.postDelayed(checkFocusLostRunnable, STOP_GRACE_MS);
            }
        }
    }

    private boolean isImePackage(String pkg) {
        String lower = pkg.toLowerCase();
        return lower.contains("inputmethod")
                || lower.contains("keyboard")
                || lower.contains("gboard")
                || lower.contains("swiftkey")
                || lower.contains("honeyboard");
    }

    private void stopAutoListen() {
        autoListenActive = false;
        MAIN.removeCallbacks(checkFocusLostRunnable);
        resetSessionInternal();
        VoiceOverlayPlugin.emitEvent("autoListenStop");
    }

    private AccessibilityNodeInfo resolveEditableFromEvent(AccessibilityEvent event) {
        AccessibilityNodeInfo src = null;
        try {
            src = event.getSource();
        } catch (Exception ignored) {}
        if (isUsableEditable(src)) {
            return src;
        }
        // Many chat apps wrap the EditText inside a clickable container, so inspect active focus too.
        return findFocusedEditable();
    }

    @Override
    public void onInterrupt() {
        autoListenActive = false;
        MAIN.removeCallbacks(checkFocusLostRunnable);
        resetSessionInternal();
    }

    @Override
    public void onDestroy() {
        autoListenActive = false;
        MAIN.removeCallbacks(checkFocusLostRunnable);
        resetSessionInternal();
        if (sInstance.get() == this) {
            sInstance = new WeakReference<>(null);
        }
        super.onDestroy();
    }

    public static boolean isEnabled(Context context) {
        String expected = context.getPackageName() + "/" + VoiceAccessibilityService.class.getCanonicalName();
        String enabledServices = Settings.Secure.getString(
                context.getContentResolver(),
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        );
        if (TextUtils.isEmpty(enabledServices)) return false;
        TextUtils.SimpleStringSplitter splitter = new TextUtils.SimpleStringSplitter(':');
        splitter.setString(enabledServices);
        while (splitter.hasNext()) {
            String component = splitter.next();
            if (component.equalsIgnoreCase(expected)
                    || component.equalsIgnoreCase(context.getPackageName() + "/.VoiceAccessibilityService")) {
                return true;
            }
        }
        return false;
    }

    public static void resetLiveSession() {
        VoiceAccessibilityService svc = sInstance.get();
        if (svc != null) {
            svc.resetSessionInternal();
            svc.autoListenActive = false;
            MAIN.removeCallbacks(svc.checkFocusLostRunnable);
        }
    }

    private void resetSessionInternal() {
        sessionActive = false;
        sessionBefore = "";
        sessionAfter = "";
        sessionLastInserted = "";
        sessionPackage = "";
    }

    /**
     * Inserts spoken text (streaming partial updates or final cleaned text) into the currently
     * focused editable input across any app.
     *
     * @param isLive  true for real-time partial replacement updates while the user is speaking.
     * @param isFinal true when finalizing the utterance (applies cleaned text & resets session).
     * @return true if written directly into an input box, false if not written (or copied on final).
     */
    public static boolean updateLiveTextOrCopy(Context context, String text, boolean isLive, boolean isFinal) {
        if (text == null || text.trim().isEmpty()) {
            if (isFinal) resetLiveSession();
            return false;
        }
        final String clean = text.trim();

        VoiceAccessibilityService svc = sInstance.get();
        if (svc != null) {
            try {
                boolean ok = svc.trySetLiveText(clean, isLive, isFinal);
                if (ok) {
                    if (isFinal) {
                        svc.resetSessionInternal();
                    }
                    return true;
                }
            } catch (Exception ignored) {
                // Fall through to clipboard fallback on final only.
            }
        }

        if (isFinal) {
            resetLiveSession();
            copyWithToast(context, clean);
        }
        return false;
    }

    /**
     * Backwards-compatible final insertion helper.
     */
    public static boolean insertTextOrCopy(Context context, String text) {
        return updateLiveTextOrCopy(context, text, false, true);
    }

    private String readRealText(AccessibilityNodeInfo target) {
        CharSequence existing = target.getText();
        String current = existing != null ? existing.toString() : "";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            CharSequence hint = target.getHintText();
            if (target.isShowingHintText() || (hint != null && current.contentEquals(hint))) {
                return "";
            }
        }
        return current;
    }

    private void captureAnchorFromNode(AccessibilityNodeInfo target, String pkg) {
        String current = readRealText(target);
        int selStart = target.getTextSelectionStart();
        int selEnd = target.getTextSelectionEnd();
        if (selStart >= 0 && selEnd >= selStart && selEnd <= current.length()) {
            sessionBefore = current.substring(0, selStart);
            sessionAfter = current.substring(selEnd);
        } else {
            sessionBefore = current;
            sessionAfter = "";
        }
        sessionLastInserted = "";
        sessionPackage = pkg != null ? pkg : "";
        sessionActive = true;
    }

    private boolean trySetLiveText(String text, boolean isLive, boolean isFinal) {
        AccessibilityNodeInfo target = findFocusedEditable();
        if (target == null || target.isPassword()) return false;

        String pkg = target.getPackageName() != null ? target.getPackageName().toString() : "";
        String current = readRealText(target);

        boolean needsNewAnchor = !sessionActive || (!sessionPackage.isEmpty() && !sessionPackage.equals(pkg));

        // If user hit Send or cleared the box mid-dictation, start fresh instead of resurrecting old text!
        if (!needsNewAnchor && !sessionLastInserted.isEmpty()) {
            if (current.isEmpty()) {
                needsNewAnchor = true;
            } else if (!current.startsWith(sessionBefore)) {
                needsNewAnchor = true;
            }
        }

        if (needsNewAnchor) {
            captureAnchorFromNode(target, pkg);
        }

        String leadSpace = (!sessionBefore.isEmpty()
                && !Character.isWhitespace(sessionBefore.charAt(sessionBefore.length() - 1)))
                ? " " : "";
        String trailSpace = (!sessionAfter.isEmpty()
                && !Character.isWhitespace(sessionAfter.charAt(0)))
                ? " " : "";

        String combined = sessionBefore + leadSpace + text + trailSpace + sessionAfter;
        int cursorPos = (sessionBefore + leadSpace + text).length();

        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, combined);
        if (target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
            sessionLastInserted = text;
            Bundle sel = new Bundle();
            sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, cursorPos);
            sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, cursorPos);
            target.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel);
            return true;
        }

        // Only invoke clipboard + paste fallback on final commit (never hijack clipboard while streaming).
        if (isFinal) {
            copySilent(this, text);
            return target.performAction(AccessibilityNodeInfo.ACTION_PASTE);
        }
        return false;
    }

    private AccessibilityNodeInfo findFocusedEditable() {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root != null) {
            CharSequence rootPkg = root.getPackageName();
            if (rootPkg == null || !getPackageName().contentEquals(rootPkg)) {
                AccessibilityNodeInfo focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
                if (isUsableEditable(focused)) return focused;
                AccessibilityNodeInfo found = searchEditable(root);
                if (found != null) return found;
            }
        }

        List<AccessibilityWindowInfo> windows = getWindows();
        if (windows != null) {
            for (AccessibilityWindowInfo w : windows) {
                AccessibilityNodeInfo wr = w.getRoot();
                if (wr == null) continue;
                CharSequence pkg = wr.getPackageName();
                if (pkg != null && getPackageName().contentEquals(pkg)) continue;
                AccessibilityNodeInfo focused = wr.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
                if (isUsableEditable(focused)) return focused;
            }
        }
        return null;
    }

    private AccessibilityNodeInfo searchEditable(AccessibilityNodeInfo node) {
        if (node == null) return null;
        if (isUsableEditable(node) && node.isFocused()) return node;
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo found = searchEditable(node.getChild(i));
            if (found != null) return found;
        }
        return null;
    }

    private boolean isUsableEditable(AccessibilityNodeInfo node) {
        if (node == null || !node.isVisibleToUser() || node.isPassword()) return false;
        if (node.isEditable()) return true;

        CharSequence clsCs = node.getClassName();
        String cls = clsCs != null ? clsCs.toString() : "";
        if (cls.endsWith("EditText")
                || cls.endsWith("AutoCompleteTextView")
                || cls.endsWith("SearchAutoComplete")) {
            return true;
        }

        // Catch WebView / custom framework text inputs that expose inputType + ACTION_SET_TEXT
        if (node.getInputType() != 0 && hasAction(node, AccessibilityNodeInfo.ACTION_SET_TEXT)) {
            return true;
        }
        return false;
    }

    private boolean hasAction(AccessibilityNodeInfo node, int actionId) {
        if (node == null) return false;
        List<AccessibilityNodeInfo.AccessibilityAction> actions = node.getActionList();
        if (actions == null) return false;
        for (AccessibilityNodeInfo.AccessibilityAction action : actions) {
            if (action.getId() == actionId) return true;
        }
        return false;
    }

    public static void copySilent(Context context, String text) {
        ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) {
            cm.setPrimaryClip(ClipData.newPlainText("Swar Type", text));
        }
    }

    public static void copyWithToast(Context context, String text) {
        copySilent(context, text);
        final Context appCtx = context.getApplicationContext();
        MAIN.post(() -> Toast.makeText(appCtx, "Copied!", Toast.LENGTH_SHORT).show());
    }
}
