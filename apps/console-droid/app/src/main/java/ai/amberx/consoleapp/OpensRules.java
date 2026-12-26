package ai.amberx.consoleapp;

import java.net.URI;
import java.util.Locale;

/**
 * What the app opens: the new desktop (the default) or the old console. Pure (no Android imports), so every rule is
 * tested ({@code OpensRulesTest}); {@link Opens} keeps the choice on the phone and draws the picker.
 *
 * Brett, Dec 26 2026: "the phone app points to the desktop, not to the console". The desktop
 * (https://devconsole.amberxai.com/) is the framework; the Dev Console is an app that runs inside it. One setting,
 * <b>Opens</b>: New desktop or Old console, that he can flip on the phone at any time, natively, even when no page
 * loads: a long press on the app icon (its two shortcuts), a long press on the floating toolbar's button (the picker),
 * the bridge ({@code axfNativeHost.opens}) and the deep link {@code axf-console://opens/<desktop|console>}.
 *
 * The choice decides the start page (the app, a new tab, the last tab closed), the floating toolbar's button, the way
 * back from the approvals page, the address the offline page names and retries, and where a link that names no address
 * goes. It never rewrites a link that names an address: {@code https://console.amberxai.com/builds} still opens that
 * page with the desktop chosen.
 */
final class OpensRules {
    private OpensRules() {}

    static final String DESKTOP = "desktop", CONSOLE = "console";
    static final String[] VALUES = { DESKTOP, CONSOLE };
    static final String DEFAULT = DESKTOP;

    /** The new desktop: the framework's shell, where the Dev Console runs as an app. */
    static final String DESKTOP_URL = "https://devconsole.amberxai.com/";
    /** The old web console. */
    static final String CONSOLE_URL = "https://console.amberxai.com/";

    /** The bridge feature a page looks for before it offers the switch ({@code info().features}). */
    static final String FEATURE = "opens";
    /** {@code axf-console://opens/<desktop|console>} */
    static final String LINK_HOST = "opens";
    /** The app-icon shortcuts' intent (res/xml/shortcuts.xml) and the extra that carries the choice. */
    static final String INTENT_ACTION = "ai.amberx.consoleapp.OPENS";
    static final String INTENT_EXTRA = "opens";
    /** Where the choice is kept on the phone (it has to be readable with no page and no network). */
    static final String PREFS = "opens", KEY = "opens";
    /** What the bridge's {@code opens(verb)} takes: read it, or set it. */
    static final String STATE = "state";

    /** The picker's title and the words every surface uses for the setting. */
    static final String TITLE = "Opens";
    static final String CANCEL = "Cancel";
    /** Said by the floating button to a screen reader, after its own word. */
    static final String HOLD_HINT = "Hold to choose what the app opens";

    /** The choice now. Set by {@link Opens} (loaded when the process starts, before the first page). */
    static volatile String current = DEFAULT;

    static boolean known(String v) {
        return DESKTOP.equals(v) || CONSOLE.equals(v);
    }

    /** A stored or spoken value as one of {@link #VALUES}: anything that isn't the old console is the desktop. */
    static String normal(String v) {
        String s = v == null ? "" : v.trim().toLowerCase(Locale.ROOT);
        return CONSOLE.equals(s) ? CONSOLE : DESKTOP;
    }

    /** The start page for a choice. */
    static String home(String opens) {
        return CONSOLE.equals(opens) ? CONSOLE_URL : DESKTOP_URL;
    }

    /** The start page for the choice now. */
    static String home() { return home(current); }

    static String other(String opens) {
        return CONSOLE.equals(opens) ? DESKTOP : CONSOLE;
    }

    /** The option's name in the picker and on the app icon's shortcuts. */
    static String name(String opens) {
        return CONSOLE.equals(opens) ? "Old console" : "New desktop";
    }

    /** The floating toolbar's button. */
    static String button(String opens) {
        return CONSOLE.equals(opens) ? "Console" : "Desktop";
    }

    /** The place in a sentence. */
    static String place(String opens) {
        return CONSOLE.equals(opens) ? "the old console" : "the desktop";
    }

    /** What is said once the choice is made. */
    static String chosen(String opens) {
        return "The app opens " + place(opens) + " now";
    }

    /** What is said when a link had to go to the old console although the desktop is chosen. */
    static final String OLD_CONSOLE_ONLY = "This link only works in the old console, so it opened there";

    /** The place an address belongs to, in a sentence: the desktop, the old console, else its host. */
    static String placeOf(String url) {
        String host = host(url);
        if (host.equals(host(DESKTOP_URL))) return place(DESKTOP);
        if (host.equals(host(CONSOLE_URL))) return place(CONSOLE);
        return host.isEmpty() ? place(current) : host;
    }

    static String host(String url) {
        try {
            String h = new URI(url == null ? "" : url.trim()).getHost();
            return h == null ? "" : h.toLowerCase(Locale.ROOT);
        } catch (Exception e) { return ""; }
    }

    /** {@code axf-console://opens/desktop} → "desktop", {@code …/console} → "console", anything else → null. */
    static String linkTarget(String link) {
        if (link == null) return null;
        String s = link.trim();
        String head = ShellRules.SCHEME + "://" + LINK_HOST + "/";
        if (!s.regionMatches(true, 0, head, 0, head.length())) return null;
        String arg = s.substring(head.length());
        int cut = arg.indexOf('?');
        if (cut >= 0) arg = arg.substring(0, cut);
        while (arg.endsWith("/")) arg = arg.substring(0, arg.length() - 1);
        arg = arg.toLowerCase(Locale.ROOT);
        return known(arg) ? arg : null;
    }

    /** The link that makes a choice. */
    static String link(String opens) {
        return ShellRules.SCHEME + "://" + LINK_HOST + "/" + normal(opens);
    }

    /** True for a word the bridge's {@code opens(verb)} takes. */
    static boolean verb(String v) {
        return STATE.equals(v) || known(v);
    }

    static String verbsHelp() { return "opens verbs: state, desktop, console"; }

    /**
     * {@code {"opens":"desktop","home":"https://devconsole.amberxai.com/","name":"New desktop","options":[…]}}: the
     * bridge's answer and the {@code opens} event's data.
     */
    static String stateJson(String opens) {
        String o = normal(opens);
        StringBuilder b = new StringBuilder("{\"opens\":").append(TabRules.quote(o)).append(",\"home\":").append(TabRules.quote(home(o)))
            .append(",\"name\":").append(TabRules.quote(name(o))).append(",\"options\":[");
        for (int k = 0; k < VALUES.length; k++) {
            String v = VALUES[k];
            b.append(k == 0 ? "" : ",").append("{\"id\":").append(TabRules.quote(v)).append(",\"name\":").append(TabRules.quote(name(v)))
                .append(",\"home\":").append(TabRules.quote(home(v))).append(",\"link\":").append(TabRules.quote(link(v))).append('}');
        }
        return b.append("]}").toString();
    }

    /** The shell's one local page. */
    static final String OFFLINE = "file:///android_asset/offline.html";

    /**
     * The offline page for an address that did not load: it names that address's place and retries that address
     * (one of Brett's own sites; anything else retries the start page of the choice now).
     */
    static String offlinePage(String failedUrl) {
        String to = ShellRules.linkOr(failedUrl, home());
        return OFFLINE + "#to=" + ShellRules.encode(to) + "&name=" + ShellRules.encode(placeOf(to));
    }

    /** True when {@code url} is the offline page (whatever address it retries). */
    static boolean onOfflinePage(String url) {
        return url != null && (url.equals(OFFLINE) || url.startsWith(OFFLINE + "#") || url.startsWith(OFFLINE + "?"));
    }
}
