package com.swartype.app;

import android.accessibilityservice.AccessibilityService;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.widget.Toast;

import java.lang.ref.WeakReference;
import java.util.List;

/**
 * System-wide auto-paste Accessibility Service for Swar Type.
 * Finds the currently focused editable text field in any active app and injects spoken text
 * directly via ACTION_SET_TEXT or ACTION_PASTE, with clipboard + "Copied!" toast fallback.
 */
public class VoiceAccessibilityService extends AccessibilityService {

    private static WeakReference<VoiceAccessibilityService> sInstance = new WeakReference<>(null);
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        sInstance = new WeakReference<>(this);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Focus lookup runs lazily on insertion so zero CPU is wasted during normal browsing.
    }

    @Override
    public void onInterrupt() {
        // No persistent speech output to interrupt.
    }

    @Override
    public void onDestroy() {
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

    /**
     * Inserts spoken text into the currently focused editable input across any app.
     * Falls back to copying to clipboard + showing a "Copied!" toast if direct paste is blocked.
     *
     * @return true if inserted directly into an input box, false if copied to clipboard fallback.
     */
    public static boolean insertTextOrCopy(Context context, String text) {
        if (text == null || text.trim().isEmpty()) return false;
        final String clean = text.trim();

        VoiceAccessibilityService svc = sInstance.get();
        if (svc != null) {
            try {
                if (svc.tryInsert(clean)) {
                    return true;
                }
            } catch (Exception ignored) {
                // Fall through to clipboard fallback.
            }
        }

        copyWithToast(context, clean);
        return false;
    }

    private boolean tryInsert(String text) {
        AccessibilityNodeInfo target = findFocusedEditable();
        if (target == null) return false;
        if (target.isPassword()) return false;

        // 1. Prefer ACTION_SET_TEXT when existing text is safe to append/splice cleanly.
        CharSequence existing = target.getText();
        String current = existing != null ? existing.toString() : "";
        boolean showingHint = false;
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            CharSequence hint = target.getHintText();
            showingHint = target.isShowingHintText()
                    || (hint != null && current.contentEquals(hint));
        }

        String combined;
        int cursorPos;
        int selStart = target.getTextSelectionStart();
        int selEnd = target.getTextSelectionEnd();

        if (showingHint || current.isEmpty()) {
            combined = text;
            cursorPos = combined.length();
        } else if (selStart >= 0 && selEnd >= selStart && selEnd <= current.length()) {
            String before = current.substring(0, selStart);
            String after = current.substring(selEnd);
            String leadSpace = (!before.isEmpty() && !Character.isWhitespace(before.charAt(before.length() - 1))) ? " " : "";
            String trailSpace = (!after.isEmpty() && !Character.isWhitespace(after.charAt(0))) ? " " : "";
            combined = before + leadSpace + text + trailSpace + after;
            cursorPos = (before + leadSpace + text).length();
        } else {
            String leadSpace = !Character.isWhitespace(current.charAt(current.length() - 1)) ? " " : "";
            combined = current + leadSpace + text;
            cursorPos = combined.length();
        }

        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, combined);
        if (target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
            Bundle sel = new Bundle();
            sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, cursorPos);
            sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, cursorPos);
            target.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel);
            return true;
        }

        // 2. Fallback: copy into clipboard and invoke ACTION_PASTE (works in many WebViews & chat apps).
        copySilent(this, text);
        return target.performAction(AccessibilityNodeInfo.ACTION_PASTE);
    }

    private AccessibilityNodeInfo findFocusedEditable() {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root != null) {
            AccessibilityNodeInfo focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (isUsableEditable(focused)) return focused;
            AccessibilityNodeInfo found = searchEditable(root);
            if (found != null) return found;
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
        if (node.isEditable() && node.isFocused()) return node;
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo found = searchEditable(node.getChild(i));
            if (found != null) return found;
        }
        return null;
    }

    private boolean isUsableEditable(AccessibilityNodeInfo node) {
        return node != null && node.isEditable() && node.isVisibleToUser();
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
