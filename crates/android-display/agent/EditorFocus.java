package ai.remote.display;

import android.app.UiAutomation;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/** Resolve input focus for one edit on the requested display. Never move focus. */
final class EditorFocus {
    private static final int MAX_NODES = 256;
    private static final int SEARCH_MS = 600;
    private static final int POLL_MS = 25;
    private static final int NO_WINDOW = -1;
    private final UiAutomation ui;
    private final int displayId;
    private final String launcher;
    private final PackageManager packages;
    private String packageName;
    private int windowId = NO_WINDOW;
    private boolean pending;

    EditorFocus(UiAutomation ui, int displayId, String launcher, PackageManager packages) {
        this.ui = ui;
        this.displayId = displayId;
        this.launcher = launcher;
        this.packages = packages;
    }

    AccessibilityNodeInfo find() {
        long deadline = SystemClock.uptimeMillis() + SEARCH_MS;
        do {
            pending = false;
            AccessibilityNodeInfo editor = query();
            if (!pending) return editor;
            // Android can publish the window before its root or virtual focus is ready.
            SystemClock.sleep(POLL_MS);
            clearCache();
        } while (SystemClock.uptimeMillis() < deadline);
        return null;
    }

    private void clearCache() {
        if (Build.VERSION.SDK_INT >= 34) ui.clearCache();
        else ui.setServiceInfo(ui.getServiceInfo());
    }

    private AccessibilityNodeInfo notReady() {
        pending = true;
        return null;
    }

    private AccessibilityWindowInfo focusedWindow() {
        List<AccessibilityWindowInfo> windows = ui.getWindowsOnAllDisplays().get(displayId);
        if (windows == null) return null;
        for (AccessibilityWindowInfo window : windows) {
            if (window.isFocused() && window.getDisplayId() == displayId) return window;
        }
        return null;
    }

    private AccessibilityNodeInfo query() {
        AccessibilityWindowInfo window = focusedWindow();
        if (window == null) return notReady();
        if (window.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) return null;
        if (windowId != NO_WINDOW && windowId != window.getId()) return null;
        windowId = window.getId();
        AccessibilityNodeInfo root = Build.VERSION.SDK_INT >= 33 ? window.getRoot(0) : window.getRoot();
        if (root == null) return notReady();
        if (root.getPackageName() == null) return null;
        if (packageName == null) packageName = root.getPackageName().toString();
        if (!belongsToWindow(root) || !authorized(window)) return null;
        return findInRoot(root);
    }

    private AccessibilityNodeInfo findInRoot(AccessibilityNodeInfo root) {
        // Before API 33, getRoot() can prefetch a nested provider's stale focus into the cache.
        if (Build.VERSION.SDK_INT < 33) clearCache();
        AccessibilityNodeInfo focus = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (focus != null) {
            if (!belongsToWindow(focus) || sensitive(focus)) return null;
            if (focus.isEditable()) return focus;
        }
        // Providers can expose focused virtual children without implementing findFocus().
        // Stay inside the reported host when one exists. Never pick the first editable field.
        AccessibilityNodeInfo host = focus == null ? root : focus;
        AccessibilityNodeInfo editor = uniqueEditor(host, host.equals(root) ? null : viewId(host));
        if (editor == null) return null;
        clearCache();
        AccessibilityWindowInfo current = focusedWindow();
        if (current == null || current.getId() != windowId || !authorized(current)) return null;
        // Traversal populates Android's focus cache. Ask the window again after clearing it.
        AccessibilityNodeInfo latest = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        return editor.equals(latest) || Objects.equals(focus, latest) ? editor : null;
    }

    private boolean authorized(AccessibilityWindowInfo window) {
        return window.getType() == AccessibilityWindowInfo.TYPE_APPLICATION
                && (launcher.equals(packageName) || SettingsSearch.owns(packages, window, launcher, packageName));
    }

    boolean belongsToWindow(AccessibilityNodeInfo node) {
        return node.getWindowId() == windowId && packageName.equals(node.getPackageName());
    }

    static boolean sensitive(AccessibilityNodeInfo node) {
        return node.isPassword() || FieldEdit.password(node.getInputType());
    }

    // The full source identifies a host view and its virtual descendant across automation connections.
    static long sourceOf(AccessibilityNodeInfo node) throws ReflectiveOperationException {
        return (long) AccessibilityNodeInfo.class.getMethod("getSourceNodeId").invoke(node);
    }

    // Virtual children share the accessibility view ID of their provider. A nested WebView
    // can retain a focused DOM editor after Android has moved input back to the outer view.
    private static Integer viewId(AccessibilityNodeInfo node) {
        try {
            return (int) AccessibilityNodeInfo.class.getMethod("getAccessibilityViewId", long.class)
                    .invoke(null, sourceOf(node));
        } catch (ReflectiveOperationException | SecurityException unavailable) {
            // Without the view ID, uniqueness must hold across the entire subtree.
            return null;
        }
    }

    private AccessibilityNodeInfo uniqueEditor(AccessibilityNodeInfo host, Integer owner) {
        long deadline = SystemClock.uptimeMillis() + SEARCH_MS;
        ArrayList<AccessibilityNodeInfo> nodes = new ArrayList<>();
        nodes.add(host);
        AccessibilityNodeInfo editor = null;
        for (int i = 0; i < nodes.size(); i++) {
            AccessibilityNodeInfo node = nodes.get(i);
            if (owner != null && node != host) {
                Integer provider = viewId(node);
                if (provider == null) return null;
                if (!owner.equals(provider)) continue;
            }
            if (node.isFocused() && sensitive(node)) return null;
            if (node.isFocused() && node.isEditable()) {
                if (editor != null) return null;
                editor = node;
            }
            // An incomplete search cannot establish that the target is unique.
            int count = node.getChildCount();
            if (count > MAX_NODES - nodes.size()) return null;
            for (int index = 0; index < count; index++) {
                if (SystemClock.uptimeMillis() >= deadline) return null;
                AccessibilityNodeInfo child = childAt(node, index);
                if (child == null) return notReady();
                if (!belongsToWindow(child)) return null;
                nodes.add(child);
            }
        }
        return editor == null ? notReady() : editor;
    }

    private static AccessibilityNodeInfo childAt(AccessibilityNodeInfo node, int index) {
        if (Build.VERSION.SDK_INT < 33) return node.getChild(index);
        // Fetch siblings with the first child to avoid one Binder round trip per visible row.
        return node.getChild(index, AccessibilityNodeInfo.FLAG_PREFETCH_ANCESTORS
                | AccessibilityNodeInfo.FLAG_PREFETCH_SIBLINGS
                | AccessibilityNodeInfo.FLAG_PREFETCH_DESCENDANTS_HYBRID
                | AccessibilityNodeInfo.FLAG_PREFETCH_UNINTERRUPTIBLE);
    }
}
