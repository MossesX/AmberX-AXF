package ai.amberx.consoleapp;

/**
 * The screenshot call's pure rules ({@code window.axfNativeHost.screenshot}, bridge feature {@code screenshot}): what
 * a request may ask, when a capture is possible, how big the picture is, and the answers the page reads. No Android
 * imports, so it runs under plain JUnit ({@code ShotRulesTest}).
 *
 * Brett, Dec 24 2026: the console's screenshot command answered "the phone app has no screenshot call (update the
 * console app)", so Claude could not see his screen. The page asks with {@code {id, maxWidth}}; the shell answers
 * {@code {ok:true, pending:true}} at once and then an {@code axf-native} event {@code screenshot} with
 * {@code {id, ok, png, width, height}} or {@code {id, ok:false, error}} (the contract the console's capture reads).
 * The picture is one frame of the page's own area; the page crops it to one part or stitches the whole page.
 *
 * Only when asked (one bridge call = one frame), only for Brett's own pages ({@link ShellRules#bridgeAllowed}), and
 * never stored on the phone: the picture exists in memory until it is handed to the page that asked, which sends it
 * to axHub.
 */
final class ShotRules {
    private ShotRules() {}

    /** The bridge feature name the console looks for ({@code info().features}), and the event's type. */
    static final String FEATURE = "screenshot", EVENT = "screenshot";
    /** The widest picture the shell sends (the console's CONSOLE_SHOT_MAX_WIDTH), and the narrowest a page may ask for. */
    static final int MAX_WIDTH = 1600, MIN_WIDTH = 240;
    static final int MAX_ID = 64;

    static final String NOT_ON_SCREEN = "the console page that asked is not on screen (it is in a tab in the background)";
    static final String NOT_SHOWN = "the console is not on screen (open the console app or expand the floating toolbar)";
    static final String NO_SIZE = "the console page has no size yet (it is still being laid out)";
    static final String BUSY = "another screenshot is still being taken";

    /** What the page asked for. */
    static final class Request {
        final String id;
        final int maxWidth;

        Request(String id, int maxWidth) { this.id = id; this.maxWidth = maxWidth; }
    }

    /** The request as the shell runs it: a safe id (or none) and a width inside the limits. */
    static Request request(String id, int maxWidth) {
        return new Request(id(id), maxWidth(maxWidth));
    }

    /** A request id the answer can carry back as is: letters, digits, - and _, at most {@link #MAX_ID}; else none. */
    static String id(String raw) {
        if (raw == null || raw.isEmpty() || raw.length() > MAX_ID) return "";
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            boolean fine = c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_';
            if (!fine) return "";
        }
        return raw;
    }

    /** The width limit for a request: {@link #MAX_WIDTH} when none (or a bad one) is asked, never outside the limits. */
    static int maxWidth(int asked) {
        if (asked <= 0) return MAX_WIDTH;
        return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, asked));
    }

    /** Why the page can't be captured now, or "" when it can. */
    static String problem(boolean callerOnScreen, boolean attached, boolean shown, int width, int height, boolean busy) {
        if (!callerOnScreen) return NOT_ON_SCREEN;
        if (!attached || !shown) return NOT_SHOWN;
        if (width < 1 || height < 1) return NO_SIZE;
        return busy ? BUSY : "";
    }

    /** The picture's size for a page area of {@code width}×{@code height} pixels: never wider than {@code maxWidth}, same shape. */
    static int[] size(int width, int height, int maxWidth) {
        int limit = maxWidth(maxWidth);
        if (width <= limit) return new int[] { width, height };
        return new int[] { limit, Math.max(1, (int) Math.round(height * (double) limit / width)) };
    }

    /** The answer the call gives at once: the picture follows as an event. */
    static String pending(String id) {
        return "{\"ok\":true,\"pending\":true,\"id\":" + TabRules.quote(id == null ? "" : id) + "}";
    }

    /** The event's data for a picture ({@code png}: base64, no line breaks). */
    static String done(String id, String png, int width, int height) {
        return "{\"ok\":true" + idPart(id) + ",\"png\":\"" + png + "\",\"width\":" + width + ",\"height\":" + height + "}";
    }

    /** The event's data for a capture that failed: why, in plain words. */
    static String failed(String id, String why) {
        return "{\"ok\":false" + idPart(id) + ",\"error\":" + TabRules.quote(why == null || why.isEmpty() ? "the screen could not be captured" : why) + "}";
    }

    /** No id asked = no id answered (the page then takes the answer as its own). */
    private static String idPart(String id) {
        return id == null || id.isEmpty() ? "" : ",\"id\":" + TabRules.quote(id);
    }
}
