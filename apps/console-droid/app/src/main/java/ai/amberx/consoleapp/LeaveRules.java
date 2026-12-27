package ai.amberx.consoleapp;

/**
 * Leaving the desktop (desktop-leave@1, framework/core/desktop-leave.ts; Brett, Dec 26 2026: "I want another way to
 * exit out of the desktop. ... Triple. Triple tap."). No Android imports, so it runs under plain JUnit
 * ({@code LeaveRulesTest}).
 *
 * The page asks {@code window.axfNativeHost.leave()} (a triple tap on empty desktop, Leave the desktop in its hold
 * menu, "leave the desktop" by voice) and the app puts itself away, whichever way it was opened: the floating full
 * screen folds to the small floating button, the ordinary app goes to what was behind it. Tabs, voice and open windows
 * stay as they were. The phone's Back asks the page first ({@link #BACK_JS}): the desktop closes a menu, then a
 * dialog, then puts away the window on top, and only with nothing left to close answers {@code leave}. A page that
 * does not answer (the old console, an older desktop, any other page) keeps the app's own Back. The page knows the
 * app can do it from feature {@link #FEATURE} in {@code info()}; an older app has neither, and the page says so.
 */
final class LeaveRules {
    private LeaveRules() {}

    /** The bridge feature the desktop looks for ({@code info().features}). */
    static final String FEATURE = "leave";
    /** How the app left: the expanded overlay folded to its button, or the app went to what was behind it. */
    static final String FOLD = "fold", AWAY = "away";
    /** What Back does: the page took it, one page back in the tab, or leave (fold / away). */
    static final String PAGE = "page", BACK = "back";

    /** What the app asks the page on Back: the desktop's answer, or null where the page has none. */
    static final String BACK_JS = "(function(){try{return typeof window.axfDesktopBack==='function'?String(window.axfDesktopBack()):null}catch(e){return null}})()";
    /** How long Back waits for the page's answer before doing what it always did (a page that hangs never traps Back). */
    static final long BACK_WAIT_MS = 600;

    /** How to leave now: fold the expanded overlay, else put the app away when it is on screen, else nothing to leave (null). */
    static String how(boolean overlayExpanded, boolean appInFront) {
        if (overlayExpanded) return FOLD;
        if (appInFront) return AWAY;
        return null;
    }

    /** The bridge's answer to {@code leave()}. */
    static String answer(String how) {
        if (how == null) return "{\"ok\":false,\"error\":\"the desktop is not on screen, so there is nothing to put away\"}";
        return "{\"ok\":true,\"left\":\"" + how + "\"}";
    }

    /**
     * The page's answer to {@link #BACK_JS} as evaluateJavascript hands it over (a JSON value: {@code "\"menu\""},
     * {@code "null"}), cleaned to the bare word, or "" when there is none.
     */
    static String pageAnswer(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) s = s.substring(1, s.length() - 1);
        return "null".equals(s) || "undefined".equals(s) ? "" : s;
    }

    /**
     * What Back does once the page has answered (or not): the desktop closed something itself ({@code menu},
     * {@code dialog}, {@code window}) = {@link #PAGE}; it has nothing left ({@code leave}) = leave as {@link #how};
     * no answer = what Back always did: one page back while there is history, else leave.
     */
    static String back(String answer, boolean canGoBack, boolean overlayExpanded) {
        String a = answer == null ? "" : answer;
        if ("menu".equals(a) || "dialog".equals(a) || "window".equals(a)) return PAGE;
        if (!"leave".equals(a) && canGoBack) return BACK;
        return overlayExpanded ? FOLD : AWAY;
    }
}
