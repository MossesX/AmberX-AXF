package ai.amberx.consoleapp;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.PixelCopy;
import android.view.Window;
import android.webkit.WebView;
import java.io.ByteArrayOutputStream;
import org.json.JSONObject;

/**
 * Takes the picture for the bridge's screenshot call ({@link ShotRules}): one frame of a console page's own area, as
 * it is on screen. In the app it is the window's real pixels (PixelCopy, cropped to the page), so dialogs, menus and
 * anything mid-animation come out as shown; in the expanded overlay (no activity window to copy) and whenever the copy
 * fails, the page is drawn into a bitmap instead.
 *
 * Nothing is kept: the bitmap and the PNG live in memory until the answer is handed to the page that asked, and no
 * file is ever written. Main thread only, except the PNG encoding.
 */
final class ScreenShot {
    private ScreenShot() {}

    private static final Handler ui = new Handler(Looper.getMainLooper());
    /** One capture at a time: each holds a full-screen bitmap. */
    private static boolean busy;

    static void take(WebView page, ShotRules.Request req) {
        boolean attached = page != null && page.isAttachedToWindow();
        String problem = ShotRules.problem(page != null && page == WebHost.current(), attached, attached && page.isShown(),
            page == null ? 0 : page.getWidth(), page == null ? 0 : page.getHeight(), busy);
        if (!problem.isEmpty()) { answer(page, ShotRules.failed(req.id, problem)); return; }
        busy = true;
        try {
            Window window = windowOf(page);
            if (window == null) { encode(page, req, drawn(page)); return; }
            int[] at = new int[2];
            page.getLocationInWindow(at);
            Bitmap frame = Bitmap.createBitmap(page.getWidth(), page.getHeight(), Bitmap.Config.ARGB_8888);
            Rect area = new Rect(at[0], at[1], at[0] + page.getWidth(), at[1] + page.getHeight());
            PixelCopy.request(window, area, frame, result -> {
                try {
                    if (result == PixelCopy.SUCCESS) { encode(page, req, frame); return; }
                    frame.recycle();
                    encode(page, req, drawn(page)); // the window gave no pixels (no surface yet): draw the page instead
                } catch (Throwable t) { fail(page, req, t); }
            }, ui);
        } catch (Throwable t) {
            // the window can't be copied (it has no surface, or the page is partly outside it): draw the page instead
            try { encode(page, req, drawn(page)); } catch (Throwable again) { fail(page, req, again); }
        }
    }

    /** The app's window when it is the one showing the page; null in the overlay (its window can't be copied this way). */
    private static Window windowOf(WebView page) {
        Activity a = WebHost.activity;
        Window w = a == null ? null : a.getWindow();
        return w != null && w.peekDecorView() != null && w.peekDecorView() == page.getRootView() ? w : null;
    }

    /** The page drawn into a bitmap of its own size. */
    private static Bitmap drawn(WebView page) {
        Bitmap frame = Bitmap.createBitmap(page.getWidth(), page.getHeight(), Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(frame);
        canvas.drawColor(ShellTheme.bg);
        canvas.translate(-page.getScrollX(), -page.getScrollY());
        page.draw(canvas);
        return frame;
    }

    /** Scales the frame to the width asked, encodes it off the main thread and answers the page. */
    private static void encode(WebView page, ShotRules.Request req, Bitmap frame) {
        new Thread(() -> {
            String data;
            try {
                int[] size = ShotRules.size(frame.getWidth(), frame.getHeight(), req.maxWidth);
                Bitmap out = size[0] == frame.getWidth() ? frame : Bitmap.createScaledBitmap(frame, size[0], size[1], true);
                ByteArrayOutputStream png = new ByteArrayOutputStream();
                boolean encoded = out.compress(Bitmap.CompressFormat.PNG, 100, png);
                if (out != frame) out.recycle();
                data = encoded
                    ? ShotRules.done(req.id, Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP), size[0], size[1])
                    : ShotRules.failed(req.id, "the picture could not be encoded");
            } catch (Throwable t) {
                data = ShotRules.failed(req.id, why(t));
            } finally {
                frame.recycle();
            }
            String answer = data;
            ui.post(() -> { busy = false; answer(page, answer); });
        }, "axf-screenshot").start();
    }

    private static void fail(WebView page, ShotRules.Request req, Throwable t) {
        busy = false;
        answer(page, ShotRules.failed(req.id, why(t)));
    }

    private static String why(Throwable t) {
        if (t instanceof OutOfMemoryError) return "the phone ran out of memory for the picture";
        String m = t.getMessage();
        return m == null || m.isEmpty() ? t.getClass().getSimpleName() : m;
    }

    /** The {@code screenshot} event, to the page that asked (not whichever tab is on screen by now). */
    private static void answer(WebView page, String data) {
        if (page == null) return;
        String script = "window.dispatchEvent(new CustomEvent('axf-native',{detail:{type:" + JSONObject.quote(ShotRules.EVENT) + ",data:" + data + "}}))";
        try { page.evaluateJavascript(script, null); } catch (Throwable ignored) { /* the page was closed meanwhile */ }
    }
}
