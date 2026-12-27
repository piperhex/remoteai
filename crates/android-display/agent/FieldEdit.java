package ai.remote.display;

import android.text.InputType;

/** A plain-text edit and its Android UTF-16 caret offset. No device calls or side effects. */
final class FieldEdit {
    private static final int MAX_FIELD_LENGTH = 65536;
    final String value;
    final int caret;

    private FieldEdit(String value, int caret) {
        this.value = value;
        this.caret = caret;
    }

    static boolean password(int inputType) {
        int type = inputType & (InputType.TYPE_MASK_CLASS | InputType.TYPE_MASK_VARIATION);
        return type == (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD)
                || type == (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)
                || type == (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)
                || type == (InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
    }

    // ACTION_SET_TEXT can bypass the keypad's character filter, even on a standard EditText.
    // Validate before writing so an incompatible selection never replaces the original digits.
    boolean allowed(int type, int limit) {
        if (password(type) || (limit >= 0 && value.length() > limit)) return false;
        switch (type & InputType.TYPE_MASK_CLASS) {
            case InputType.TYPE_CLASS_NUMBER:
                String sign = (type & InputType.TYPE_NUMBER_FLAG_SIGNED) == 0 ? "" : "[+-]?";
                String fraction = (type & InputType.TYPE_NUMBER_FLAG_DECIMAL) == 0 ? "" : "(?:[.,]\\p{Nd}*)?";
                return value.matches(sign + "\\p{Nd}*" + fraction);
            case InputType.TYPE_CLASS_PHONE:
                return value.matches("[\\p{Nd} +*#(),.;/-]+");
            case InputType.TYPE_CLASS_DATETIME:
                return value.matches("[\\p{Nd} :./APMapm-]+");
            default:
                return true;
        }
    }

    private static boolean boundary(String value, int index) {
        if (index < 0 || index > value.length()) return false;
        return index == 0 || index == value.length() || !Character.isLowSurrogate(value.charAt(index));
    }

    static FieldEdit insert(String before, int anchor, int cursor, String text) {
        if (text.isEmpty() || before.length() > MAX_FIELD_LENGTH) return null;
        if (before.isEmpty() && (anchor > 0 || cursor > 0)) return null;
        int start = before.isEmpty() ? 0 : Math.min(anchor, cursor);
        int end = before.isEmpty() ? 0 : Math.max(anchor, cursor);
        // Don't replace a nonempty field if the app didn't expose a reliable selection.
        if (!boundary(before, start) || !boundary(before, end)) return null;
        if (before.length() - (end - start) + text.length() > MAX_FIELD_LENGTH) return null;
        return new FieldEdit(before.substring(0, start) + text + before.substring(end), start + text.length());
    }
}
