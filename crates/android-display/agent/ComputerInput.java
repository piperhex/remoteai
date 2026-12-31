package ai.remote.display;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.content.Context;
import android.content.pm.PackageManager;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Bundle;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;

/** Edits stay on the requested display. Never export existing text or access either clipboard. */
final class ComputerInput {
    private static final int MAX_COMMIT_BYTES = 4096;
    // Leave room for focus discovery and Binder calls within the host's five-second reply timeout.
    private static final int EDIT_WAIT_MS = 1500;
    private static final int INITIAL_POLL_MS = 10;
    private static final int MAX_POLL_MS = 50;
    private static final String CONTINUATION = ":";
    private final Display display;
    private final String packageName;
    private final PackageManager packages;
    private EditorCaret previousCaret;

    private enum Outcome {
        REJECTED('0'), CONFIRMED('1'), UNKNOWN('?');

        final int code;

        Outcome(int code) { this.code = code; }
    }

    private ComputerInput(Display display, String packageName, PackageManager packages) {
        this.display = display;
        this.packageName = packageName;
        this.packages = packages;
    }

    static void serve(Context context, int displayId, String name, String packageName) throws Exception {
        if (displayId <= 0 || Build.VERSION.SDK_INT < 31) return;
        Display display = context.getSystemService(DisplayManager.class).getDisplay(displayId);
        if (display == null || !name.equals(display.getName())) return;
        ComputerInput editor = new ComputerInput(display, packageName, context.getPackageManager());
        HandlerThread callbacks = new HandlerThread("DisplayInput");
        callbacks.start();
        try (BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.US_ASCII))) {
            String line;
            while ((line = input.readLine()) != null && display.isValid()) {
                if (line.startsWith(CONTINUATION)) line = line.substring(CONTINUATION.length());
                else editor.previousCaret = null;
                byte[] bytes = Base64.decode(line, Base64.NO_WRAP);
                if (bytes.length == 0 || bytes.length > MAX_COMMIT_BYTES) return;
                Outcome outcome = editor.commit(callbacks.getLooper(), new String(bytes, StandardCharsets.UTF_8));
                if (outcome != Outcome.CONFIRMED) editor.previousCaret = null;
                System.out.write(outcome.code);
                System.out.flush();
            }
        } finally {
            callbacks.quitSafely();
        }
    }

    // Android allows a single automation connection. Release it between edits, even when no
    // field accepts input, and leave the user's accessibility services running throughout.
    private Outcome commit(Looper looper, String text) throws Exception {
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
            EditorFocus focus = new EditorFocus(ui, display.getDisplayId(), packageName, packages);
            AccessibilityNodeInfo field = focus.find();
            return field == null ? Outcome.REJECTED : insert(focus, field, text);
        } finally {
            UiAutomation.class.getMethod("disconnect").invoke(ui);
        }
    }

    private boolean acceptsInput(EditorFocus focus, AccessibilityNodeInfo field) {
        if (!display.isValid() || !field.refresh() || !focus.belongsToWindow(field)) return false;
        if (!field.isVisibleToUser() || !field.isEnabled() || !field.isEditable() || !field.isFocused()) return false;
        if (EditorFocus.sensitive(field)) return false;
        return field.getActionList().contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_TEXT);
    }

    private static String contents(AccessibilityNodeInfo field) {
        CharSequence value = field.getText();
        return field.isShowingHintText() || value == null ? "" : value.toString();
    }

    private Outcome insert(EditorFocus focus, AccessibilityNodeInfo field, String text) {
        if (!acceptsInput(focus, field)) return Outcome.REJECTED;
        String before = contents(field);
        int offset = previousCaret == null ? -1 : previousCaret.continuingOffset(field, before);
        previousCaret = null;
        int start = offset >= 0 ? offset : field.getTextSelectionStart();
        int end = offset >= 0 ? offset : field.getTextSelectionEnd();
        FieldEdit edit = FieldEdit.insert(before, start, end, text);
        if (edit == null || !edit.allowed(field.getInputType(), field.getMaxTextLength())) return Outcome.REJECTED;
        if (edit.caret != edit.value.length() && !canSelect(field)) return Outcome.REJECTED;
        Bundle change = new Bundle();
        change.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, edit.value);
        if (!field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, change)) return Outcome.REJECTED;
        return confirm(focus, field, before, edit);
    }

    private static boolean canSelect(AccessibilityNodeInfo field) {
        return field.getActionList().contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_SELECTION);
    }

    // Web editors can apply SET_TEXT asynchronously and reset the caret to the beginning.
    // Only poll the same field, never resend the text or move the caret in a different value.
    private Outcome confirm(EditorFocus focus, AccessibilityNodeInfo field, String before, FieldEdit edit) {
        long deadline = SystemClock.uptimeMillis() + EDIT_WAIT_MS;
        int delay = INITIAL_POLL_MS;
        while (acceptsInput(focus, field)) {
            String current = contents(field);
            if (edit.value.equals(current)) return restoreCaret(focus, field, edit);
            long remaining = deadline - SystemClock.uptimeMillis();
            if (!before.equals(current) || remaining <= 0) break;
            SystemClock.sleep(Math.min(delay, remaining));
            delay = Math.min(delay * 2, MAX_POLL_MS);
        }
        // A timeout, closed search field or reformatted value cannot establish a new insertion point.
        return Outcome.UNKNOWN;
    }

    private Outcome restoreCaret(EditorFocus focus, AccessibilityNodeInfo field, FieldEdit edit) {
        if (EditorCaret.at(field, edit.caret)) return Outcome.CONFIRMED;
        // Some providers only expose SET_SELECTION once the field contains text.
        if (!canSelect(field) || !setCaret(field, edit.caret)) return Outcome.UNKNOWN;
        if (!acceptsInput(focus, field) || !edit.value.equals(contents(field))) return Outcome.UNKNOWN;
        if (EditorCaret.at(field, edit.caret)) return Outcome.CONFIRMED;
        previousCaret = EditorCaret.remember(field, edit);
        return previousCaret != null ? Outcome.CONFIRMED : Outcome.UNKNOWN;
    }

    private static boolean setCaret(AccessibilityNodeInfo field, int caret) {
        Bundle selection = new Bundle();
        selection.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, caret);
        selection.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, caret);
        return field.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selection);
    }
}
