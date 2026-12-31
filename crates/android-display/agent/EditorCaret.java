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
    private final String packageName;
    private final long source;
    private final byte[] digest;
    private final int offset;

    private EditorCaret(String packageName, long source, byte[] digest, int offset) {
        this.packageName = packageName;
        this.source = source;
        this.digest = digest;
        this.offset = offset;
    }

    static EditorCaret remember(AccessibilityNodeInfo field, FieldEdit edit) {
        if (!at(field, 0)) return null;
        try {
            return new EditorCaret(field.getPackageName().toString(), EditorFocus.sourceOf(field),
                    fingerprint(edit.value), edit.caret);
        } catch (ReflectiveOperationException | SecurityException | NoSuchAlgorithmException unavailable) {
            // Without a stable source identity we must rely on Android's live selection.
            return null;
        }
    }

    int continuingOffset(AccessibilityNodeInfo field, String value) {
        if (!packageName.equals(field.getPackageName()) || !at(field, 0)) return -1;
        if (SystemClock.elapsedRealtime() - created > MAX_AGE_MS) return -1;
        try {
            if (source != EditorFocus.sourceOf(field)) return -1;
            if (MessageDigest.isEqual(digest, fingerprint(value))) return offset;
        } catch (ReflectiveOperationException | SecurityException | NoSuchAlgorithmException unavailable) {
            // A platform that restricts node identity cannot safely restore an offset.
        }
        return -1;
    }

    static boolean at(AccessibilityNodeInfo field, int offset) {
        return field.getTextSelectionStart() == offset && field.getTextSelectionEnd() == offset;
    }

    private static byte[] fingerprint(String value) throws NoSuchAlgorithmException {
        return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
    }
}
