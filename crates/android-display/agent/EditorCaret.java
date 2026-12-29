package ai.remote.display;

import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** Some virtual editors acknowledge a selection yet keep reporting 0/0 after inserting text. */
final class EditorCaret {
    private static final int MAX_AGE_MS = 5000;
    private final long created = SystemClock.elapsedRealtime();
    private final long source;
    private final byte[] digest;
    private final int offset;

    private EditorCaret(long source, byte[] digest, int offset) {
        this.source = source;
        this.digest = digest;
        this.offset = offset;
    }

    static EditorCaret remember(AccessibilityNodeInfo field, FieldEdit edit) {
        if (!atStart(field)) return null;
        try {
            return new EditorCaret(sourceOf(field), fingerprint(edit.value), edit.caret);
        } catch (ReflectiveOperationException | SecurityException | NoSuchAlgorithmException unavailable) {
            // Without a stable source identity we must rely on Android's live selection.
            return null;
        }
    }

    int continuingOffset(AccessibilityNodeInfo field, String value) {
        if (!atStart(field) || SystemClock.elapsedRealtime() - created > MAX_AGE_MS) return -1;
        try {
            if (source == sourceOf(field) && MessageDigest.isEqual(digest, fingerprint(value))) return offset;
        } catch (ReflectiveOperationException | SecurityException | NoSuchAlgorithmException unavailable) {
            // A platform that restricts node identity cannot safely restore an offset.
        }
        return -1;
    }

    private static boolean atStart(AccessibilityNodeInfo field) {
        return field.getTextSelectionStart() == 0 && field.getTextSelectionEnd() == 0;
    }

    // Accessibility window IDs can change on reconnect. The source ID includes both the host
    // view and its virtual descendant. Bounds or a widget class alone cannot identify a field.
    private static long sourceOf(AccessibilityNodeInfo field) throws ReflectiveOperationException {
        return (long) AccessibilityNodeInfo.class.getMethod("getSourceNodeId").invoke(field);
    }

    private static byte[] fingerprint(String value) throws NoSuchAlgorithmException {
        return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
    }
}
