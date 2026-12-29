package ai.amberx.consoleapp;

import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/**
 * The road back to Phone Connect ({@link PhoneConnectRules#ROAD_AUTHORITY}, {@code console-overlay@1}; Brett, Dec 26
 * 2026: the Phone Connect bubble did not show over the console). The floating full-screen form and Phone Connect's
 * bubble are windows of the same kind, and Android puts the one added last on top, so each time the full-screen
 * window goes up this app says so and Phone Connect adds its bubble (and any approval card) again, above it.
 *
 * One {@code ContentResolver.call}, off the UI thread, in the order the changes happened. Phone Connect answers where
 * its bubble is, and the toolbar keeps clear of it ({@link OverlayService#bubbleAt}). Nobody to tell (Phone Connect
 * not installed, or one from before this road) is not an error: the call raises an unknown authority and nothing else
 * happens.
 */
final class PhoneConnectRoad {
    private PhoneConnectRoad() {}

    private static final Uri URI = Uri.parse("content://" + PhoneConnectRules.ROAD_AUTHORITY);
    private static final Handler ui = new Handler(Looper.getMainLooper());
    private static final ExecutorService one = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "axf-console-phone-connect");
        t.setDaemon(true);
        return t;
    });

    /** Tells Phone Connect the floating windows changed ({@code expanded}: the full-screen form just went up). Never blocks. */
    static void tell(Context c, boolean expanded) {
        Context app = c.getApplicationContext();
        try {
            one.execute(() -> {
                int[] bubble = ask(app, expanded);
                ui.post(() -> OverlayService.bubbleAt(bubble));
            });
        } catch (RejectedExecutionException ignored) { /* the process is going away */ }
    }

    /** Where the bubble is, or null: no bubble on screen, no Phone Connect, an older one, or it did not answer. */
    private static int[] ask(Context app, boolean expanded) {
        try {
            Bundle in = new Bundle();
            in.putBoolean(PhoneConnectRules.EXTRA_EXPANDED, expanded);
            Bundle r = app.getContentResolver().call(URI, PhoneConnectRules.FRONT, null, in);
            if (r == null || !r.getBoolean(PhoneConnectRules.K_OK, false)) return null;
            return PhoneConnectRules.box(new JSONObject(r.getString(PhoneConnectRules.K_JSON, "{}")).optString(PhoneConnectRules.K_BUBBLE, ""));
        } catch (Exception e) {
            return null;
        }
    }

    /** Where the toolbar is on screen, read on the UI thread from a binder thread (at most a second; "" when it took longer). */
    static String toolbarBox() {
        if (Looper.myLooper() == Looper.getMainLooper()) return OverlayService.toolbarBox();
        String[] out = { "" };
        CountDownLatch done = new CountDownLatch(1);
        ui.post(() -> { try { out[0] = OverlayService.toolbarBox(); } finally { done.countDown(); } });
        try { return done.await(1, TimeUnit.SECONDS) ? out[0] : ""; }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); return ""; }
    }
}
