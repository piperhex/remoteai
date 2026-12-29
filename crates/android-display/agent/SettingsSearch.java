package ai.remote.display;

import android.app.ActivityManager.RunningTaskInfo;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.provider.Settings;
import android.view.accessibility.AccessibilityWindowInfo;
import java.util.List;

/** Some devices delegate the Settings search box to a separate system activity in the same task. */
final class SettingsSearch {
    private SettingsSearch() {}

    static boolean owns(PackageManager packages, AccessibilityWindowInfo window, String launcher, String editor) {
        try {
            ActivityInfo settings = systemActivity(packages, Settings.ACTION_SETTINGS);
            if (settings == null || !launcher.equals(settings.packageName)) return false;
            ActivityInfo search = systemActivity(packages, Settings.ACTION_APP_SEARCH_SETTINGS);
            if (search == null || !editor.equals(search.packageName)) return false;
            RunningTaskInfo task = foregroundTask(window.getDisplayId());
            if (task == null || task.baseActivity == null || task.taskId < 0) return false;
            int windowTask = (int) AccessibilityWindowInfo.class.getMethod("getTaskId").invoke(window);
            return task.taskId == windowTask && task.isVisible() && task.numActivities >= 2
                    && launcher.equals(task.baseActivity.getPackageName()) && matches(search, task.topActivity);
        } catch (ReflectiveOperationException | RuntimeException | LinkageError unavailable) {
            // Keep the single-package boundary if Android cannot prove the delegation.
            return false;
        }
    }

    // PackageManager can return an activity-alias while the running task reports its target.
    private static boolean matches(ActivityInfo search, ComponentName top) {
        if (top == null || !search.packageName.equals(top.getPackageName())) return false;
        String name = top.getClassName();
        return name.equals(search.name) || name.equals(search.targetActivity);
    }

    private static ActivityInfo systemActivity(PackageManager packages, String action) {
        ResolveInfo match = packages.resolveActivity(new Intent(action),
                PackageManager.MATCH_SYSTEM_ONLY | PackageManager.MATCH_DEFAULT_ONLY);
        ActivityInfo activity = match == null ? null : match.activityInfo;
        if (activity == null || !activity.exported || !activity.isEnabled()) return null;
        if ((activity.applicationInfo.flags & ApplicationInfo.FLAG_SYSTEM) == 0) return null;
        return activity;
    }

    // Request only the top task of this virtual display, without intent extras.
    private static RunningTaskInfo foregroundTask(int displayId) throws ReflectiveOperationException {
        if (displayId <= 0) return null;
        Class<?> type = Class.forName("android.app.ActivityTaskManager");
        Object manager = type.getMethod("getInstance").invoke(null);
        List<?> tasks = (List<?>) type.getMethod("getTasks", int.class, boolean.class, boolean.class, int.class)
                .invoke(manager, 1, false, false, displayId);
        return tasks.size() == 1 ? (RunningTaskInfo) tasks.get(0) : null;
    }
}
