package ai.amberx.consoleapp;

import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import ai.amberx.axf.webpick.WebPick;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Leaving the desktop ({@link LeaveRules}): the bridge's {@code leave()} and the phone's Back, in the app and in the
 * expanded overlay. Runs on the UI thread.
 */
final class Leave {
    private Leave() {}

    private static boolean expanded() { return OverlayService.running != null && OverlayRules.EXPANDED.equals(OverlayService.state); }
    private static boolean appInFront() { return WebHost.activity != null && WebHost.activity.hasWindowFocus(); }

    /** Puts the app away now (the page asked: a triple tap, the hold menu, voice); answers how, or null when nothing shows. */
    static String now() {
        String how = LeaveRules.how(expanded(), appInFront());
        if (how != null) act(how);
        return how;
    }

    /**
     * The phone's Back: an open list of the page's own pickers closes first (webpick@1, in the overlay); then the page
     * on screen is asked ({@link LeaveRules#BACK_JS}); the desktop closes what it has open, or says {@code leave}. A
     * page with no answer, or one that takes too long, gets the app's own Back.
     */
    static void back() {
        WebView w = WebHost.current();
        if (w == null) { act(LeaveRules.back("", false, expanded())); return; }
        WebPick.back(w, () -> pageBack(w));
    }

    private static void pageBack(WebView w) {
        if (!ShellRules.bridgeAllowed(NativeBridge.currentUrl)) { act(LeaveRules.back("", w.canGoBack(), expanded())); return; }
        AtomicBoolean done = new AtomicBoolean();
        Handler ui = new Handler(Looper.getMainLooper());
        Runnable fallback = () -> { if (done.compareAndSet(false, true)) act(LeaveRules.back("", w.canGoBack(), expanded())); };
        ui.postDelayed(fallback, LeaveRules.BACK_WAIT_MS);
        w.evaluateJavascript(LeaveRules.BACK_JS, v -> {
            if (!done.compareAndSet(false, true)) return;
            ui.removeCallbacks(fallback);
            act(LeaveRules.back(LeaveRules.pageAnswer(v), w.canGoBack(), expanded()));
        });
    }

    private static void act(String what) {
        if (LeaveRules.PAGE.equals(what)) return;
        if (LeaveRules.BACK.equals(what)) { WebView w = WebHost.current(); if (w != null) w.goBack(); return; }
        if (LeaveRules.FOLD.equals(what)) { if (OverlayService.running != null) OverlayService.running.show(OverlayRules.TOOLBAR); return; }
        // the page (and its live stream) keeps running; the floating toolbar stays on top
        if (WebHost.activity != null) WebHost.activity.moveTaskToBack(true);
    }
}
