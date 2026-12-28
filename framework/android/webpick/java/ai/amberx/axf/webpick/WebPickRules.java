package ai.amberx.axf.webpick;

/**
 * webpick@1 on Android, the part with no Android imports (so plain JUnit runs it: {@code WebPickRulesTest}). The spec is
 * framework/spec/WEBPICK.md.
 *
 * A WebView can show a page's {@code <select>} list, its date and time pickers and a {@code <datalist>}'s suggestions
 * only while an activity shows it: they are dialogs and popups of its own. In an overlay window there is no activity
 * and a tap on them does nothing. There the app injects {@code axf-webpick.js} (framework/android/webpick/assets, made
 * by framework/cli/webpick-bundle.mjs) and switches it on; it opens them as the framework's drop-down, drawn in the
 * page. In an activity it stays off and the phone's own list is used.
 */
public final class WebPickRules {
    private WebPickRules() {}

    /** The contract, as the script names itself. */
    public static final String CONTRACT = "webpick@1";
    /** The script, in the app's assets (both apps add framework/android/webpick/assets to theirs). */
    public static final String ASSET = "axf-webpick.js";
    /** How long Back waits for the page's answer before the app's own Back runs. */
    public static final long BACK_WAIT_MS = 300;

    /** Back: closes an open list; the answer is the JSON string "closed" when it did. */
    public static final String BACK_JS = "(function(){try{var p=window.axfWebPick;return p&&p.back()?'closed':''}catch(e){return ''}})()";
    /** Closes whatever list is open (the window it is in is going away). */
    public static final String CLOSE_JS = "(function(){try{var p=window.axfWebPick;if(p)p.close()}catch(e){}})()";

    /**
     * Whether the page's pickers need the stand-in: true when no activity shows the WebView (an overlay window, or no
     * window at all), false in an ordinary app screen, where the phone's own list works.
     */
    public static boolean standIn(boolean activityShowsPage) {
        return !activityShowsPage;
    }

    /** Switches the stand-in on or off. {@code keys}: the window takes typing (a long list then gets a search box). */
    public static String setJs(boolean active, boolean keys) {
        return "(function(){try{var p=window.axfWebPick;if(p)p.set({active:" + active + ",keys:" + keys + "})}catch(e){}})()";
    }

    /** The script to run when a page has loaded: the stand-in (it puts itself on the page once), then its switch. */
    public static String injectJs(String bundle, boolean active, boolean keys) {
        if (bundle == null || bundle.isEmpty()) return setJs(active, keys);
        return bundle + "\n;" + setJs(active, keys);
    }

    /** {@code evaluateJavascript}'s answer to {@link #BACK_JS}: true when a list was closed (Back is used up). */
    public static boolean closed(String answer) {
        return "\"closed\"".equals(answer);
    }

    /** Whether a text read from the assets is the stand-in (a broken or missing asset is never run). */
    public static boolean isBundle(String text) {
        return text != null && text.contains("'" + CONTRACT + "'") && text.contains("axfWebPick");
    }
}
