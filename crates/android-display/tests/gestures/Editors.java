package ai.remote.display.test;

import android.app.Activity;
import android.content.Context;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.InputType;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeProvider;
import android.widget.EditText;
import android.widget.LinearLayout;

/** A disposable emulator target. Only the exact expected contents turn each field green. */
public final class Editors extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setFocusableInTouchMode(true);
        // Distinct backgrounds make the first decoded frame identifiable before any text arrives.
        Field search = new Field(this, "Search", "ABC", 0xffedf2fa) {
            @Override public void onInitializeAccessibilityNodeInfo(AccessibilityNodeInfo node) {
                super.onInitializeAccessibilityNodeInfo(node);
                // Model a WebView retaining its DOM focus when the containing view regains input.
                if (getRootView().findFocus() instanceof Reply) node.setFocused(true);
            }
        };
        panel.addView(search, row());
        panel.addView(new Reply(this, "Reply", false, search), row());
        panel.addView(new Reply(this, "Ambiguous focus", true, null), row());
        Field password = new Field(this, "Password", null, 0xffd4dce8);
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        panel.addView(password, row());
        setContentView(panel);
        panel.requestFocus();
    }

    private static LinearLayout.LayoutParams row() {
        return new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1);
    }

    private static class Field extends EditText {
        private static final int MATCH = 0xffb0f0cb;
        private static final int FIRST_COMMIT = 0xff87bafa;
        private static final int AFTER_HOME = 0xfffbc171;
        private final String expected;
        private final int initial;

        Field(Context context, String hint, String expected, int initial) {
            super(context);
            this.expected = expected;
            this.initial = initial;
            setHint(hint);
            setPadding(40, 0, 40, 0);
            setBackgroundColor(initial);
        }

        @Override protected void onTextChanged(CharSequence text, int start, int before, int count) {
            super.onTextChanged(text, start, before, count);
            if (expected == null) return;
            if ("?北京!".contentEquals(text)) setBackgroundColor(AFTER_HOME);
            else if ("北京".contentEquals(text)) setBackgroundColor(FIRST_COMMIT);
            else setBackgroundColor(expected.contentEquals(text) ? MATCH : initial);
        }
    }

    // The host view has Android input focus. Like a virtualized UI, it exposes the actual editor
    // only in its node tree and does not implement AccessibilityNodeProvider.findFocus().
    private static final class Reply extends Field {
        private static final int EDITOR = 1;
        private static final int SECOND = 2;
        private static final int SLOW_REPLY_MS = 2200;
        private final boolean ambiguous;
        private final View retained;

        Reply(Context context, String hint, boolean ambiguous, View retained) {
            super(context, hint, "北京!", ambiguous ? 0xfffff1ed : 0xffbfd8f8);
            this.ambiguous = ambiguous;
            this.retained = retained;
        }

        private final AccessibilityNodeProvider provider = new AccessibilityNodeProvider() {
            @Override public AccessibilityNodeInfo createAccessibilityNodeInfo(int id) {
                AccessibilityNodeInfo node = AccessibilityNodeInfo.obtain(Reply.this, id);
                Reply.this.onInitializeAccessibilityNodeInfo(node);
                if (id == HOST_VIEW_ID) {
                    node.setClassName(View.class.getName());
                    node.setEditable(false);
                    node.removeAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_TEXT);
                    if (retained != null) node.addChild(retained);
                    node.addChild(Reply.this, EDITOR);
                    if (ambiguous) node.addChild(Reply.this, SECOND);
                } else {
                    node.setParent(Reply.this);
                    // Some WebViews return 0/0 for the caret even after acknowledging SET_SELECTION.
                    if (isFocused()) node.setTextSelection(0, 0);
                }
                return node;
            }

            @Override public boolean performAction(int id, int action, Bundle arguments) {
                if (id != EDITOR || !Reply.this.performAccessibilityAction(action, arguments)) return false;
                if (action == AccessibilityNodeInfo.ACTION_SET_TEXT) {
                    // A busy Android service can acknowledge a successful follow-up edit late.
                    if ("北京!".contentEquals(getText())) SystemClock.sleep(SLOW_REPLY_MS);
                    // WebView contenteditable can put the caret at the start even for an append.
                    setSelection(0);
                }
                return true;
            }
        };

        @Override public AccessibilityNodeProvider getAccessibilityNodeProvider() { return provider; }
    }
}
