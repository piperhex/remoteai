package ai.remote.display.test;

import android.app.Activity;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;

/** A disposable emulator target. Android scroll events move the disc and the scale detector resizes it. */
public final class Gestures extends Activity {
    private Pad pad;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        pad = new Pad(this);
        setContentView(pad);
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == KeyEvent.ACTION_UP) pad.back = !pad.back;
        } else if (event.getKeyCode() == KeyEvent.KEYCODE_ENTER) {
            pad.enter = event.getAction() == KeyEvent.ACTION_DOWN;
        } else {
            return super.dispatchKeyEvent(event);
        }
        pad.invalidate();
        return true;
    }

    static final class Pad extends View implements ScaleGestureDetector.OnScaleGestureListener {
        final ScaleGestureDetector detector;
        final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        float scale = 1, tapX = -100, tapY = -100, scrollOffset;
        int fingers;
        boolean single, back, enter, held;

        Pad(Context context) {
            super(context);
            detector = new ScaleGestureDetector(context, this);
            detector.setQuickScaleEnabled(false);
        }

        @Override public boolean onGenericMotionEvent(MotionEvent e) {
            if (e.getActionMasked() != MotionEvent.ACTION_SCROLL) return super.onGenericMotionEvent(e);
            // Move one visible step per tick so the decoded frame shows the Android scroll direction.
            scrollOffset += Math.signum(e.getAxisValue(MotionEvent.AXIS_VSCROLL)) * getHeight() * .08f;
            invalidate();
            return true;
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            if (e.getActionMasked() == MotionEvent.ACTION_DOWN) single = true;
            if (e.getPointerCount() > 1) {
                single = false;
                fingers = e.getPointerCount();
            }
            held = single && e.getActionMasked() != MotionEvent.ACTION_UP
                && e.getActionMasked() != MotionEvent.ACTION_CANCEL;
            if (single) {
                tapX = e.getX();
                tapY = e.getY();
            }
            detector.onTouchEvent(e);
            invalidate();
            return true;
        }

        @Override public boolean onScaleBegin(ScaleGestureDetector d) { return true; }
        @Override public void onScaleEnd(ScaleGestureDetector d) {}
        @Override public boolean onScale(ScaleGestureDetector d) {
            scale *= d.getScaleFactor();
            return true;
        }

        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight(), r = w * .24f * scale;
            c.drawColor(0xfff4f8ff);
            c.translate(0, scrollOffset);
            paint.setColor(0xffc8d7ee);
            for (float x = 0; x <= w; x += w / 16) {
                for (float y = 0; y <= h; y += w / 16) c.drawCircle(x, y, 2, paint);
            }
            paint.setTextAlign(Paint.Align.CENTER);
            paint.setTextSize(w * .044f);
            paint.setColor(0xff263d65);
            c.drawText("ScaleGestureDetector", w / 2, h * .16f, paint);
            paint.setColor(0xff3167dd);
            c.drawCircle(w / 2, h / 2, r, paint);
            paint.setColor(0xffffffff);
            paint.setTypeface(Typeface.DEFAULT_BOLD);
            paint.setTextSize(w * .105f);
            c.drawText(Math.round(scale * 100) + "%", w / 2, h / 2 + w * .037f, paint);
            paint.setTypeface(Typeface.DEFAULT);
            paint.setColor(held ? 0xffcc267b : 0xffec6b1c);
            c.drawCircle(tapX, tapY, w * .035f, paint);
            paint.setColor(0xffcc267b);
            if (back) c.drawCircle(.25f * w, .72f * h, w * .05f, paint);
            if (enter) c.drawCircle(.75f * w, .72f * h, w * .05f, paint);
            paint.setColor(0xff129575);
            for (int i = 0; i < fingers; i++) c.drawCircle(w * (.46f + .08f * i), h * .84f, w * .027f, paint);
        }
    }
}
