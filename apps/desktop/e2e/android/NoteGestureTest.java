package dev.codexswitch.testing;

import android.app.UiAutomation;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import com.android.uiautomator.core.UiDevice;
import com.android.uiautomator.testrunner.UiAutomatorTestCase;
import java.lang.reflect.Field;
import java.lang.reflect.Method;

/** Android's shell tap only sends the primary button. Verify secondary clicks on isolated library fixtures. */
public final class NoteGestureTest extends UiAutomatorTestCase {
    public void testRightClick() throws Exception {
        UiAutomation automation = automation();
        String fixture = getParams().getString("fixture");
        if (!"library".equals(fixture) && !"references".equals(fixture)) fixture = "notes";
        // Android can briefly expose no window root while a document WebView is closing.
        AccessibilityNodeInfo root = automation.getRootInActiveWindow();
        for (int attempt = 0; root == null && attempt < 20; attempt++) {
            Thread.sleep(100);
            root = automation.getRootInActiveWindow();
        }
        assertNotNull(root);
        assertEquals("com.codexswitch.mobile." + fixture + "test", root.getPackageName().toString());
        MotionEvent.PointerProperties properties = new MotionEvent.PointerProperties();
        properties.id = 0;
        properties.toolType = MotionEvent.TOOL_TYPE_MOUSE;
        MotionEvent.PointerCoords coords = new MotionEvent.PointerCoords();
        coords.x = Float.parseFloat(getParams().getString("x"));
        coords.y = Float.parseFloat(getParams().getString("y"));
        long start = SystemClock.uptimeMillis();
        int[] actions = { MotionEvent.ACTION_DOWN, MotionEvent.ACTION_BUTTON_PRESS,
            MotionEvent.ACTION_BUTTON_RELEASE, MotionEvent.ACTION_UP };
        for (int action : actions) {
            boolean down = action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_BUTTON_PRESS;
            coords.pressure = down ? 1 : 0;
            MotionEvent event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, 1,
                new MotionEvent.PointerProperties[] { properties }, new MotionEvent.PointerCoords[] { coords },
                0, down ? MotionEvent.BUTTON_SECONDARY : 0, 1, 1, 0, 0, InputDevice.SOURCE_MOUSE, 0);
            if (action == MotionEvent.ACTION_BUTTON_PRESS || action == MotionEvent.ACTION_BUTTON_RELEASE) {
                MotionEvent.class.getMethod("setActionButton", int.class).invoke(event, MotionEvent.BUTTON_SECONDARY);
            }
            try { assertTrue(automation.injectInputEvent(event, true)); }
            finally { event.recycle(); }
            Thread.sleep(100);
        }
    }

    private UiAutomation automation() throws Exception {
        Method method = UiDevice.class.getDeclaredMethod("getAutomatorBridge");
        method.setAccessible(true);
        Object bridge = method.invoke(getUiDevice());
        for (Class<?> type = bridge.getClass(); type != null; type = type.getSuperclass()) {
            for (Field field : type.getDeclaredFields()) {
                if (!UiAutomation.class.isAssignableFrom(field.getType())) continue;
                field.setAccessible(true);
                return (UiAutomation) field.get(bridge);
            }
        }
        throw new IllegalStateException("UiAutomation is unavailable");
    }
}
