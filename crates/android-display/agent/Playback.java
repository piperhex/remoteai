package ai.remote.display;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.os.Build;
import java.io.IOException;
import java.io.OutputStream;
import java.lang.reflect.Method;

/** Android 13+ playback policy restricted to a single non-shared app UID and media/game playback. */
final class Playback {
    private static final String PREFIX = "android.media.audiopolicy.";

    private Playback() {}

    static boolean unique(PackageManager pm, ApplicationInfo app) {
        String[] packages = pm.getPackagesForUid(app.uid);
        return app.uid >= 10000 && packages != null && packages.length == 1 && app.packageName.equals(packages[0]);
    }

    static void stream(Context context, String name, OutputStream out) throws Exception {
        PackageManager pm = context.getPackageManager();
        ApplicationInfo app = pm.getApplicationInfo(name, 0);
        if (Build.VERSION.SDK_INT < 33 || !unique(pm, app)) return;
        Object mix = mix(rule(app.uid));
        Class<?> builder = Class.forName(PREFIX + "AudioPolicy$Builder");
        Object policyBuilder = builder.getConstructor(Context.class).newInstance(context);
        builder.getMethod("addMix", mix.getClass()).invoke(policyBuilder, mix);
        Object policy = builder.getMethod("build").invoke(policyBuilder);
        if ((int) callPolicy("registerAudioPolicyStatic", policy) != 0) return;
        try {
            Method sink = policy.getClass().getMethod("createAudioRecordSink", mix.getClass());
            record((AudioRecord) sink.invoke(policy, mix), out);
        } finally {
            callPolicy("unregisterAudioPolicyAsyncStatic", policy);
        }
    }

    private static Object callPolicy(String method, Object policy) throws Exception {
        Method call = AudioManager.class.getDeclaredMethod(method, policy.getClass());
        call.setAccessible(true);
        return call.invoke(null, policy);
    }

    private static Object rule(int uid) throws Exception {
        Class<?> type = Class.forName(PREFIX + "AudioMixingRule");
        Class<?> builder = Class.forName(PREFIX + "AudioMixingRule$Builder");
        Object target = builder.getConstructor().newInstance();
        builder.getMethod("setTargetMixRole", int.class).invoke(target, type.getField("MIX_ROLE_PLAYERS").getInt(null));
        Method add = builder.getMethod("addMixRule", int.class, Object.class);
        add.invoke(target, type.getField("RULE_MATCH_UID").getInt(null), uid);
        int usageRule = type.getField("RULE_MATCH_ATTRIBUTE_USAGE").getInt(null);
        for (int usage : new int[]{AudioAttributes.USAGE_MEDIA, AudioAttributes.USAGE_GAME}) {
            add.invoke(target, usageRule, new AudioAttributes.Builder().setUsage(usage).build());
        }
        return builder.getMethod("build").invoke(target);
    }

    private static Object mix(Object rule) throws Exception {
        AudioFormat format = new AudioFormat.Builder().setSampleRate(48000)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build();
        Class<?> type = Class.forName(PREFIX + "AudioMix");
        Class<?> builder = Class.forName(PREFIX + "AudioMix$Builder");
        Object target = builder.getConstructor(rule.getClass()).newInstance(rule);
        builder.getMethod("setFormat", AudioFormat.class).invoke(target, format);
        int flags = type.getField("ROUTE_FLAG_LOOP_BACK_RENDER").getInt(null);
        builder.getMethod("setRouteFlags", int.class).invoke(target, flags);
        return builder.getMethod("build").invoke(target);
    }

    private static void record(AudioRecord input, OutputStream out) throws IOException {
        try {
            input.startRecording();
            if (input.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) return;
            out.write(new byte[]{'P', 'C', 'M', 1});
            byte[] block = new byte[3840]; // 20 ms stereo
            int count;
            while ((count = input.read(block, 0, block.length)) > 0) out.write(block, 0, count);
        } finally {
            input.release();
        }
    }
}
