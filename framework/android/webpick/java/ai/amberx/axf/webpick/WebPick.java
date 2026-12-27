package ai.amberx.axf.webpick;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * A page's own pickers in an overlay WebView (webpick@1; rules in {@link WebPickRules}, spec framework/spec/WEBPICK.md).
 * One copy for every app: apps/console-droid and apps/phone-connect add framework/android/webpick/java and
 * framework/android/webpick/assets to their source sets.
 *
 * Use: {@link #inject} in {@code onPageFinished}; {@link #set} whenever the WebView moves between an activity and an
 * overlay window; {@link #back} first on the phone's Back; {@link #close} when the window it is in goes away. All on the
 * main thread.
 */
public final class WebPick {
    private WebPick() {}

    private static volatile String bundle;

    /** The stand-in script from the app's assets (read once); null when the asset is missing or not the stand-in. */
    public static String script(Context c) {
        String b = bundle;
        if (b != null) return b.isEmpty() ? null : b;
        String read = "";
        try (InputStream in = c.getApplicationContext().getAssets().open(WebPickRules.ASSET)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            read = new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            read = "";
        }
        bundle = WebPickRules.isBundle(read) ? read : "";
        return bundle.isEmpty() ? null : bundle;
    }

    /** Is an activity showing this WebView now? (Its context, through any wrappers, is a live activity.) */
    public static boolean activityShows(WebView view) {
        for (Context x = view.getContext(); x instanceof ContextWrapper; x = ((ContextWrapper) x).getBaseContext()) {
            if (x instanceof Activity) { Activity a = (Activity) x; return !a.isFinishing() && !a.isDestroyed(); }
        }
        return false;
    }

    /** The page loaded: puts the stand-in on it, switched on when no activity shows the page. */
    public static void inject(WebView view, boolean keys) {
        String b = script(view.getContext());
        view.evaluateJavascript(WebPickRules.injectJs(b, WebPickRules.standIn(activityShows(view)), keys), null);
    }

    /** The WebView moved (into an activity, or into an overlay window): the stand-in follows. */
    public static void set(WebView view, boolean keys) {
        view.evaluateJavascript(WebPickRules.setJs(WebPickRules.standIn(activityShows(view)), keys), null);
    }

    /** The window the page is in goes away: an open list closes with it. */
    public static void close(WebView view) {
        view.evaluateJavascript(WebPickRules.CLOSE_JS, null);
    }

    /**
     * The phone's Back: an open list closes and Back is used up; otherwise (nothing open, no stand-in, or no answer in
     * {@link WebPickRules#BACK_WAIT_MS}) {@code otherwise} runs, exactly once.
     */
    public static void back(WebView view, Runnable otherwise) {
        AtomicBoolean done = new AtomicBoolean();
        Handler ui = new Handler(Looper.getMainLooper());
        Runnable fallback = () -> { if (done.compareAndSet(false, true)) otherwise.run(); };
        ui.postDelayed(fallback, WebPickRules.BACK_WAIT_MS);
        view.evaluateJavascript(WebPickRules.BACK_JS, answer -> {
            if (!done.compareAndSet(false, true)) return;
            ui.removeCallbacks(fallback);
            if (!WebPickRules.closed(answer)) otherwise.run();
        });
    }
}
