package ai.remote.display.test;

import android.app.Activity;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Bundle;
import android.widget.TextView;

/** Test signal with an integer number of periods per 20 ms block. Only installed on a test emulator. */
public final class Tone extends Activity {
    private static final int RATE = 48000;
    private AudioTrack player;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        int frequency = getPackageName().endsWith(".low") ? 450 : 950;
        TextView view = new TextView(this);
        view.setText(frequency + " Hz");
        setContentView(view);
        short[] signal = new short[RATE / 5];
        for (int n = 0; n < signal.length; ++n) {
            signal[n] = (short) (3000 * Math.sin(2 * Math.PI * frequency * n / RATE));
        }
        AudioFormat format = new AudioFormat.Builder().setSampleRate(RATE)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build();
        AudioAttributes attr = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_ALL).build();
        player = new AudioTrack.Builder().setAudioAttributes(attr).setAudioFormat(format)
                .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(signal.length * 2).build();
        player.write(signal, 0, signal.length);
        player.setLoopPoints(0, signal.length, -1);
        player.play();
    }

    @Override
    public void onDestroy() {
        if (player != null) player.release();
        super.onDestroy();
    }
}
