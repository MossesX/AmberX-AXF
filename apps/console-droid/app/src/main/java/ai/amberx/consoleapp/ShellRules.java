package ai.amberx.consoleapp;

import java.net.URI;
import java.util.Locale;

/**
 * The shell's pure rules: which pages stay inside the app, where it starts, and how a deep link becomes an address.
 * No Android imports, so it runs under plain JUnit ({@code ShellRulesTest}).
 *
 * Brett, Nov 13 2026: "make the console an Android app, just a wrapper for the web app, keep it floating on top".
 * Brett, Dec 26 2026: "the phone app points to the desktop, not to the console". The app is a live web page in a
 * WebView: the new desktop (https://devconsole.amberxai.com/) by default, the old console
 * (https://console.amberxai.com/) when the Opens setting says so ({@link OpensRules}). Native code only does what
 * Android requires (overlay, notifications, mic, open_url, wake, permissions).
 */
final class ShellRules {
    private ShellRules() {}

    /** The old web console: the one page that runs the console's own actions, links and update check. */
    static final String CONSOLE = OpensRules.CONSOLE_URL;

    /** The start page: the desktop, or the old console when the Opens setting says so. A deploy there updates the app. */
    static String home() { return OpensRules.home(); }
    /** Brett's own domains: the only pages that stay inside the app and may reach the native bridge. */
    static final String[] DOMAINS = { "amberxai.com" };
    /** The custom scheme for deep links: {@code axf-console://open/<target>}. */
    static final String SCHEME = "axf-console";
    static final int MAX_URL = 2000;
    /** The old console's deep-link parameter for a console-control@1 address (apps/console-web/src/native). */
    static final String OPEN_PARAM = "axf-open";
    /** The old console's parameter for a queued command or its search palette. */
    static final String CMD_PARAM = "axf-cmd";

    /** The URL if the shell may load it inside the app, else throws with a message the caller can show. */
    static String allowed(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) throw new IllegalArgumentException("url is required.");
        if (s.length() > MAX_URL) throw new IllegalArgumentException("url is too long.");
        URI u;
        try { u = new URI(s); } catch (Exception e) { throw new IllegalArgumentException("url isn't a valid address."); }
        if (!"https".equalsIgnoreCase(u.getScheme())) throw new IllegalArgumentException("Only https pages can be opened.");
        if (u.getRawUserInfo() != null) throw new IllegalArgumentException("url can't carry a user name or password.");
        if (u.getPort() != -1 && u.getPort() != 443) throw new IllegalArgumentException("url can't name a port.");
        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        if (!ownDomain(host)) throw new IllegalArgumentException("The app only opens Brett's own sites (" + String.join(", ", DOMAINS) + "), not \"" + host + "\".");
        return u.toString();
    }

    /** {@link #allowed} or {@code fallback} when it isn't. */
    static String linkOr(String raw, String fallback) {
        try { return allowed(raw); } catch (IllegalArgumentException e) { return fallback; }
    }

    static boolean ownDomain(String host) {
        if (host == null || host.isEmpty() || host.endsWith(".")) return false;
        for (String d : DOMAINS) if (host.equals(d) || host.endsWith("." + d)) return true;
        return false;
    }

    /** True when a link followed inside the WebView stays there; anything else goes to the phone's browser. */
    static boolean staysInside(String url) {
        return !linkOr(url, "").isEmpty();
    }

    /** True when the page now showing may call {@code window.axfNative} (only Brett's own sites). */
    static boolean bridgeAllowed(String currentUrl) {
        return staysInside(currentUrl);
    }

    /**
     * True when the page now showing is the old console itself (it runs the console's actions; the desktop and the
     * hub's pages don't).
     */
    static boolean onConsole(String currentUrl) {
        String home = CONSOLE.substring(0, CONSOLE.length() - 1);
        String u = linkOr(currentUrl, "");
        return u.equals(home) || u.startsWith(CONSOLE) || u.startsWith(home + "?") || u.startsWith(home + "#");
    }

    /**
     * What an incoming link opens. {@code https://…amberxai.com/…} opens as is, whatever the Opens setting says: a
     * link that names an address goes to that address. {@code axf-console://open/<target>} (a console-control@1
     * address, e.g. {@code settings.plugins}) becomes the old console's {@code ?axf-open=<address>}, which it runs
     * through its control executor on load; {@code axf-console://search/<words>} its search palette
     * ({@code ?axf-cmd=search&q=}). Only the old console understands those two, so they go there even with the
     * desktop chosen ({@link #oldConsoleOnly}; the shell says so). Anything else names no address: the start page of
     * the choice now.
     */
    static String deepLink(String raw) {
        if (raw == null || raw.trim().isEmpty()) return home();
        String s = raw.trim();
        if (s.regionMatches(true, 0, SCHEME + "://", 0, SCHEME.length() + 3)) {
            String[] va = verbAndArg(s);
            if ("search".equals(va[0]) && !va[1].isEmpty()) return CONSOLE + "?" + CMD_PARAM + "=search&q=" + encode(va[1]);
            if ("open".equals(va[0]) && !va[1].isEmpty()) return CONSOLE + "?" + OPEN_PARAM + "=" + encode(va[1]);
            return home();
        }
        return linkOr(s, home());
    }

    /** {@code axf-console://<verb>/<arg>} → {verb (lower case), arg (decoded, no trailing slash)}. */
    private static String[] verbAndArg(String link) {
        String rest = link.substring(SCHEME.length() + 3);
        int slash = rest.indexOf('/');
        String verb = (slash < 0 ? rest : rest.substring(0, slash)).toLowerCase(Locale.ROOT);
        String arg = slash < 0 ? "" : rest.substring(slash + 1);
        if (arg.endsWith("/")) arg = arg.substring(0, arg.length() - 1);
        return new String[] { verb, decode(arg) };
    }

    /**
     * True for a link only the old console understands: {@code axf-console://open/…}, {@code axf-console://search/…},
     * and an old console address carrying {@code ?axf-open=} or {@code ?axf-cmd=}. The desktop answers none of them
     * today; when it does, this is the one place that changes.
     */
    static boolean oldConsoleOnly(String raw) {
        if (raw == null) return false;
        String s = raw.trim();
        if (s.regionMatches(true, 0, SCHEME + "://", 0, SCHEME.length() + 3)) {
            String[] va = verbAndArg(s);
            return ("open".equals(va[0]) || "search".equals(va[0])) && !va[1].isEmpty();
        }
        String u = linkOr(s, "");
        if (!onConsole(u)) return false;
        try {
            String q = new URI(u).getRawQuery();
            if (q == null) return false;
            for (String part : q.split("&")) {
                int eq = part.indexOf('=');
                String k = eq < 0 ? part : part.substring(0, eq);
                if (OPEN_PARAM.equals(k) || CMD_PARAM.equals(k)) return true;
            }
        } catch (Exception ignored) { /* not an address */ }
        return false;
    }

    /**
     * What to tell Brett when a link opens: {@link OpensRules#OLD_CONSOLE_ONLY} when the desktop is chosen and the link
     * had to go to the old console, else null (nothing to say).
     */
    static String notice(String opens, String raw) {
        return OpensRules.DESKTOP.equals(opens) && oldConsoleOnly(raw) ? OpensRules.OLD_CONSOLE_ONLY : null;
    }

    /**
     * True when a link is the running old console page's to open, with no reload: the console already shows
     * ({@link #onConsole}) and the link is the console's own root carrying only hints ({@code axf-open=<address>},
     * {@code axf-cmd=<queued command>}). The search palette's link ({@code axf-cmd=search}), a hard refresh
     * ({@code axf-refresh}) and every other path or site are loaded as before.
     *
     * Brett, Nov 23 2026: "Every time you try to load a screen, it refreshes and loads the main console first." A
     * wake or a show used to load its link into the WebView whatever was showing, so the page started again at its
     * home screen and the screen that was asked for came late or never.
     */
    static boolean inPage(String currentUrl, String url) {
        if (!onConsole(currentUrl)) return false;
        String u = linkOr(url, "");
        if (!onConsole(u)) return false;
        try {
            URI x = new URI(u);
            String path = x.getRawPath();
            if (path != null && !path.isEmpty() && !"/".equals(path)) return false;
            String q = x.getRawQuery();
            if (q == null) return true;
            for (String part : q.split("&")) {
                int eq = part.indexOf('=');
                String k = eq < 0 ? part : part.substring(0, eq);
                String v = eq < 0 ? "" : part.substring(eq + 1);
                if ("axf-refresh".equals(k) || ("axf-cmd".equals(k) && "search".equals(v))) return false;
            }
            return true;
        } catch (Exception e) { return false; }
    }

    /** How long the page has to say it took a link ({@link #handOffScript}) before the shell loads it instead. */
    static final long HAND_OFF_MS = 1_500;

    /**
     * The script that hands a link to the running page ({@code window.axfNative.open(url)},
     * apps/console-web/src/native/axfNative.ts). It evaluates to {@code true} only when the page took the link; a
     * console from before this (no {@code open}), or a page still starting, answers anything else and the shell loads
     * the link as it always did.
     */
    static String handOffScript(String url) {
        return "(function(){try{return !!(window.axfNative&&window.axfNative.open&&window.axfNative.open(" + jsString(url) + "))}catch(e){return false}})()";
    }

    /** A JavaScript string literal (quotes, backslashes, line ends and {@code <} escaped). */
    static String jsString(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char ch : (s == null ? "" : s).toCharArray()) {
            if (ch == '"' || ch == '\\') b.append('\\').append(ch);
            else if (ch < 0x20 || ch == '<' || ch == 0x2028 || ch == 0x2029) b.append(String.format("\\u%04x", (int) ch));
            else b.append(ch);
        }
        return b.append('"').toString();
    }

    /** The back key: one page back while there is history, else leave the app (the overlay stays). */
    static String back(boolean canGoBack) { return canGoBack ? "back" : "leave"; }

    static String encode(String s) {
        try { return java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20"); } catch (Exception e) { return ""; }
    }

    static String decode(String s) {
        try { return java.net.URLDecoder.decode(s.replace("+", "%2B"), "UTF-8"); } catch (Exception e) { return s; }
    }
}
