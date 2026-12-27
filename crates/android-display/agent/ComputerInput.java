package ai.remote.display;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.content.Context;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Bundle;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.List;

/** Edits stay on the requested display. Never export existing text or access either clipboard. */
final class ComputerInput {
    private static final int MAX_COMMIT_BYTES = 4096;
    private static final int WINDOW_WAIT_MS = 300;
    private final Display display;
    private final String packageName;

    private ComputerInput(Display display, String packageName) {
        this.display = display;
        this.packageName = packageName;
    }

    static void serve(Context context, int displayId, String name, String packageName) throws Exception {
        if (displayId <= 0 || Build.VERSION.SDK_INT < 31) return;
        Display display = context.getSystemService(DisplayManager.class).getDisplay(displayId);
        if (display == null || !name.equals(display.getName())) return;
        ComputerInput editor = new ComputerInput(display, packageName);
        HandlerThread callbacks = new HandlerThread("DisplayInput");
        callbacks.start();
        try (BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.US_ASCII))) {
            String line;
            while ((line = input.readLine()) != null && display.isValid()) {
                byte[] bytes = Base64.decode(line, Base64.NO_WRAP);
                if (bytes.length == 0 || bytes.length > MAX_COMMIT_BYTES) return;
                boolean done = editor.commit(callbacks.getLooper(), new String(bytes, StandardCharsets.UTF_8));
                System.out.write(done ? '1' : '0');
                System.out.flush();
            }
        } finally {
            callbacks.quitSafely();
        }
    }

    // Android allows a single automation connection. Release it between edits, even when no
    // field accepts input, and leave the user's accessibility services running throughout.
    private boolean commit(Looper looper, String text) throws Exception {
        Object connection = Class.forName("android.app.UiAutomationConnection").getConstructor().newInstance();
        UiAutomation ui = UiAutomation.class.getConstructor(Looper.class,
                Class.forName("android.app.IUiAutomationConnection")).newInstance(looper, connection);
        UiAutomation.class.getMethod("connect", int.class).invoke(ui,
                UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
        try {
            AccessibilityServiceInfo info = ui.getServiceInfo();
            info.packageNames = new String[] { packageName };
            info.eventTypes = 0;
            info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            ui.setServiceInfo(info);
            AccessibilityNodeInfo field = focusedEditor(ui);
            return field != null && insert(field, text);
        } finally {
            UiAutomation.class.getMethod("disconnect").invoke(ui);
        }
    }

    private AccessibilityNodeInfo focusedEditor(UiAutomation ui) {
        long deadline = SystemClock.uptimeMillis() + WINDOW_WAIT_MS;
        do {
            List<AccessibilityWindowInfo> windows = ui.getWindowsOnAllDisplays().get(display.getDisplayId());
            if (windows != null && !windows.isEmpty()) return fromWindows(windows);
            // A query before window tracking starts can cache an empty display indefinitely.
            SystemClock.sleep(20);
            if (Build.VERSION.SDK_INT >= 34) ui.clearCache();
            else ui.setServiceInfo(ui.getServiceInfo());
        } while (SystemClock.uptimeMillis() < deadline);
        return null;
    }

    private AccessibilityNodeInfo fromWindows(List<AccessibilityWindowInfo> windows) {
        for (AccessibilityWindowInfo window : windows) {
            if (!window.isFocused() || window.getDisplayId() != display.getDisplayId()) continue;
            if (window.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) return null;
            AccessibilityNodeInfo root = Build.VERSION.SDK_INT >= 33 ? window.getRoot(0) : window.getRoot();
            if (root == null || !packageName.equals(root.getPackageName())) return null;
            AccessibilityNodeInfo field = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (field == null || field.getWindowId() != window.getId()) return null;
            return field;
        }
        return null;
    }

    private boolean acceptsInput(AccessibilityNodeInfo field) {
        if (!display.isValid() || !field.refresh() || !packageName.equals(field.getPackageName())) return false;
        if (!field.isVisibleToUser() || !field.isEnabled() || !field.isEditable() || !field.isFocused()) return false;
        if (field.isPassword() || FieldEdit.password(field.getInputType())) return false;
        return field.getActionList().contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_TEXT);
    }

    private boolean insert(AccessibilityNodeInfo field, String text) {
        if (!acceptsInput(field)) return false;
        CharSequence value = field.getText();
        String before = field.isShowingHintText() || value == null ? "" : value.toString();
        FieldEdit edit = FieldEdit.insert(before, field.getTextSelectionStart(), field.getTextSelectionEnd(), text);
        if (edit == null || !edit.allowed(field.getInputType(), field.getMaxTextLength())) return false;
        boolean moveCaret = edit.caret != edit.value.length();
        if (moveCaret &&
                !field.getActionList().contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_SELECTION)) {
            return false;
        }
        Bundle change = new Bundle();
        change.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, edit.value);
        if (!field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, change)) return false;
        if (!moveCaret) return true;
        // ACTION_SET_TEXT leaves the cursor at the end. Only reposition it in the unchanged field.
        if (!acceptsInput(field) || field.getText() == null || !edit.value.contentEquals(field.getText())) return false;
        Bundle selection = new Bundle();
        selection.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, edit.caret);
        selection.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, edit.caret);
        return field.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selection);
    }
}
