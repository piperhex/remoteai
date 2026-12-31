package ai.remote.display;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.Looper;
import android.system.Os;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import org.json.JSONObject;

/** A short-lived shell process. Never install an APK or request additional phone permissions. */
public final class Bridge {
    private static final int ICON_SIZE = 64;

    private Bridge() {}

    @SuppressWarnings("deprecation")
    public static void main(String[] args) {
        try {
            if (Os.getuid() == 0) Os.setuid(2000);
            Looper.prepareMainLooper();
            Class.forName("com.genymobile.scrcpy.Workarounds").getMethod("apply").invoke(null);
            Context context = (Context) Class.forName("com.genymobile.scrcpy.FakeContext")
                    .getMethod("get").invoke(null);
            if (args.length == 0) {
                list(context.getPackageManager());
            } else if (args.length == 3) {
                ComputerInput.serve(context, Integer.parseInt(args[0]), args[1], args[2]);
            } else {
                Playback.stream(context, args[0], new FileOutputStream(FileDescriptor.out));
            }
        } catch (Exception failure) {
            System.exit(1);
        }
        System.exit(0);
    }

    private static void list(PackageManager pm) {
        System.out.println("sdk=" + Build.VERSION.SDK_INT);
        for (ApplicationInfo app : pm.getInstalledApplications(0)) {
            if (!app.enabled) continue;
            try {
                Intent launch = pm.getLaunchIntentForPackage(app.packageName);
                if (launch == null) launch = pm.getLeanbackLaunchIntentForPackage(app.packageName);
                if (launch == null) continue;
                PackageInfo info = pm.getPackageInfo(app.packageName, 0);
                JSONObject item = new JSONObject();
                item.put("package", app.packageName);
                item.put("name", pm.getApplicationLabel(app).toString());
                item.put("version", info.versionName == null ? "" : info.versionName);
                item.put("audio", Build.VERSION.SDK_INT >= 33 && Playback.unique(pm, app));
                item.put("supportsComputerInput", Build.VERSION.SDK_INT >= 31);
                item.put("icon", icon(pm, app, launch));
                System.out.println(item);
            } catch (Exception removed) {
                // An app may be updated or uninstalled while resolving its launcher entry.
            }
        }
    }

    private static String icon(PackageManager pm, ApplicationInfo app, Intent launch) {
        Bitmap bitmap = Bitmap.createBitmap(ICON_SIZE, ICON_SIZE, Bitmap.Config.ARGB_8888);
        try {
            Drawable drawable;
            try {
                drawable = pm.getActivityIcon(launch);
            } catch (Exception missing) {
                drawable = app.loadIcon(pm);
            }
            drawable.setBounds(0, 0, ICON_SIZE, ICON_SIZE);
            drawable.draw(new Canvas(bitmap));
            ByteArrayOutputStream png = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, png);
            return Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP);
        } catch (RuntimeException brokenIcon) {
            return "";
        } finally {
            bitmap.recycle();
        }
    }
}
