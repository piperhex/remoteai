package ai.remote.display;

import static android.text.InputType.*;

/** Host-side checks for selection and field restrictions. Never packaged in the device helper. */
public final class FieldEditTest {
    public static void main(String[] args) {
        FieldEdit word = FieldEdit.insert("", -1, -1, "北京");
        assert word.value.equals("北京") && word.caret == 2;
        assert word.allowed(TYPE_CLASS_TEXT, 2) && !word.allowed(TYPE_CLASS_TEXT, 1);
        assert !word.allowed(TYPE_CLASS_NUMBER, -1);
        assert !word.allowed(TYPE_CLASS_PHONE, -1);
        assert !word.allowed(TYPE_CLASS_DATETIME, -1);
        assert !word.allowed(TYPE_CLASS_TEXT | TYPE_TEXT_VARIATION_PASSWORD | TYPE_TEXT_FLAG_NO_SUGGESTIONS, -1);
        assert !word.allowed(TYPE_CLASS_TEXT | TYPE_TEXT_VARIATION_WEB_PASSWORD, -1);
        assert !word.allowed(TYPE_CLASS_TEXT | TYPE_TEXT_VARIATION_VISIBLE_PASSWORD, -1);

        FieldEdit middle = FieldEdit.insert("前后", 1, 1, "文字🚲");
        assert middle.value.equals("前文字🚲后") && middle.caret == 5;
        assert FieldEdit.insert(middle.value, 4, 4, "a") == null;
        assert FieldEdit.insert("文字", -1, 1, "a") == null;
        assert FieldEdit.insert("文字", 0, 3, "a") == null;
        assert FieldEdit.insert("", 0, 2, "a") == null;
        assert FieldEdit.insert("文字", 1, 2, "") == null;
        assert FieldEdit.insert(new String(new char[65536]), 0, 0, "a") == null;

        FieldEdit number = FieldEdit.insert("1234", 4, 0, "56");
        assert number.value.equals("56") && number.caret == 2;
        assert number.allowed(TYPE_CLASS_NUMBER, 2);
        assert !number.allowed(TYPE_CLASS_NUMBER | TYPE_NUMBER_VARIATION_PASSWORD, -1);
        FieldEdit price = FieldEdit.insert("2.50", 0, 0, "-");
        assert !price.allowed(TYPE_CLASS_NUMBER, -1);
        assert price.allowed(TYPE_CLASS_NUMBER | TYPE_NUMBER_FLAG_DECIMAL | TYPE_NUMBER_FLAG_SIGNED, -1);
        assert FieldEdit.insert("", 0, 0, "12:34").allowed(TYPE_CLASS_DATETIME, -1);
        assert FieldEdit.insert("", 0, 0, "+1 (555) 0100").allowed(TYPE_CLASS_PHONE, -1);
    }
}
