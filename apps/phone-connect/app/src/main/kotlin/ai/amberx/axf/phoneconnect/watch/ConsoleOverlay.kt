package ai.amberx.axf.phoneconnect.watch

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import ai.amberx.axf.hub.HubCredential
import ai.amberx.axf.hub.cookieCredentials
import ai.amberx.axf.phoneconnect.link.LinkRules
import org.json.JSONObject

/**
 * The hand-off to the AXF Console app (console-overlay@1; the console app's side is
 * `apps/console-droid/.../PhoneConnectProvider.java` and `PhoneConnectRules.java`, whose JUnit test checks these names).
 *
 * [open] is one synchronous `ContentResolver.call`: the console app loads the page in its one console WebView and
 * shows it over whatever is on screen, in its expanded overlay or, with the toolbar off, as the app itself. It
 * answers only once the page is really there. When the console app may not come to the front by itself (it lacks
 * "Display over other apps") but this app may, [launch] starts the console activity from here on the page. In every
 * other case browser.open opens the page in the browser.
 *
 * It is also where this app's own console WebView is made ([webView]): one hardened set-up for every console page the
 * app shows itself, first the bubble's web panel (`overlaymenu/OverlayWebPanel`, the console's overlay panel in page
 * mode, [panelUrl]). The page comes through the console's wall on the axHub sign-in this app already holds (the one
 * pairing needed, [signIn]); what the page reads and sends goes over the Phone Connect link with the device token
 * ([linkHeaders]), which stays in the app and is never handed to the page.
 */
object ConsoleOverlay {
    const val AUTHORITY = "ai.amberx.consoleapp.overlay"
    const val OPEN = "open"
    const val STATE = "state"
    const val EXTRA_WHERE = "where"
    const val PACKAGE = "ai.amberx.consoleapp"
    const val ACTIVITY = "ai.amberx.consoleapp.ConsoleActivity"
    /** The console app's refusal when it lacks "Display over other apps": this app may still start it ([launch]). */
    const val NO_OVERLAY = "no_overlay"
    /** No console app on the phone (or one too old to answer). */
    const val ABSENT = "absent"

    /** embed@1: the host id this app marks the console pages it shows with (`AXF-Embed/phone-connect`, `?axf-embed=`). */
    const val EMBED_HOST = "phone-connect"
    /** The console view the bubble's drop-down shows (plugin phone-connect, web/OverlayMenuView.tsx `OVERLAY_PANEL_VIEW`). */
    const val PANEL_VIEW = "phone-connect-overlay-panel"

    /** The overlay panel on its own: the console in page mode (embed@1 `page`), that one view and no chrome. */
    fun panelUrl(origin: String): String = "${origin.trimEnd('/')}/?axf-embed=$EMBED_HOST&axf-embed-page=view:$PANEL_VIEW"

    /** Whether [url] is a page of the console at [origin] (same scheme, host and port; nothing that only starts like it). */
    fun ours(origin: String, url: String?): Boolean {
        val o = origin.trimEnd('/')
        return url != null && (url == o || url.startsWith("$o/") || url.startsWith("$o?") || url.startsWith("$o#"))
    }

    /** What every call over the link carries: the device token and the protocol. Only ever sent to the paired console. */
    fun linkHeaders(token: String): Map<String, String> = mapOf("Authorization" to "Bearer $token", LinkRules.HEADER to LinkRules.PROTOCOL)

    /**
     * A WebView for the console's own pages: scripts and page storage on (the console is a web app); no file or content
     * access, no mixed content, no new windows; marked as embedded in this app (embed@1 user agent), so the console
     * hides the chrome this app shows. A tap that reaches it through another app's window is dropped. Main thread only;
     * throws when the phone has no WebView.
     */
    @SuppressLint("SetJavaScriptEnabled")
    fun webView(ctx: Context): WebView = WebView(ctx).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.setSupportMultipleWindows(false)
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.mediaPlaybackRequiresUserGesture = true
        settings.setGeolocationEnabled(false)
        settings.userAgentString = "${settings.userAgentString} AXF-Embed/$EMBED_HOST"
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
        filterTouchesWhenObscured = true
        isVerticalScrollBarEnabled = false
        setBackgroundColor(Color.TRANSPARENT)
    }

    /**
     * Lets the console's wall see the axHub sign-in this app holds (the session the pairing screen's sign-in left in
     * the WebView cookie store): the same cookie the pairing claim sends, set for the console origin only, https only.
     * False when there is no sign-in (the wall then answers with its sign-in page, which the panel never shows).
     */
    fun signIn(origin: String, hub: String): Boolean {
        if (LinkRules.normalizeOrigin(origin) == null) return false
        val cookie = (cookieCredentials { hub }.current() as? HubCredential.SessionCookie)?.cookie?.takeIf { it.isNotBlank() } ?: return false
        val jar = CookieManager.getInstance()
        for (part in cookie.split(';')) {
            val one = part.trim()
            if (one.isNotEmpty() && one.contains('=')) jar.setCookie(origin, "$one; Path=/; Secure; HttpOnly; SameSite=Lax")
        }
        return true
    }

    /** [json] is the console app's answer when the page opened there; otherwise [code] says why it did not. */
    class Answer(val json: JSONObject?, val code: String)

    private fun call(ctx: Context, method: String, arg: String?, extras: Bundle?): Bundle? =
        // not installed (IllegalArgumentException: unknown authority) or the call failed: null
        runCatching { ctx.contentResolver.call(Uri.parse("content://$AUTHORITY"), method, arg, extras) }.getOrNull()

    /** Asks the console app to show [url]. The result's `how` is `console-overlay` or `console-app`. */
    fun open(ctx: Context, url: String, where: String): Answer {
        val r = call(ctx, OPEN, url, Bundle().apply { putString(EXTRA_WHERE, where) }) ?: return Answer(null, ABSENT)
        if (!r.getBoolean("ok", false)) {
            Log.i("ConsoleOverlay", "console app declined: ${r.getString("code")} ${r.getString("message")}")
            return Answer(null, r.getString("code") ?: "")
        }
        val json = runCatching { JSONObject(r.getString("json") ?: "{}") }.getOrNull() ?: return Answer(null, "")
        // `opened` is the console app's own word (false for a collapse verb, which opens nothing)
        return Answer(json.put("how", LinkRules.consoleHow(json.optBoolean("overlay", false))), "")
    }

    /** Whether the console app is on screen right now; null when it can't say (not installed, an older build). */
    fun visible(ctx: Context): Boolean? {
        val r = call(ctx, STATE, null, null)?.takeIf { it.getBoolean("ok", false) } ?: return null
        val json = runCatching { JSONObject(r.getString("json") ?: "{}") }.getOrNull() ?: return null
        return if (json.has("visible")) json.optBoolean("visible") else null
    }

    /**
     * Starts the console activity on [url] from this app (which must be in front or allowed to display over other
     * apps) and waits until the console app says it is on screen. Null when it did not come up: Android drops a
     * blocked start without raising anything, so only the console app's own word counts.
     */
    fun launch(ctx: Context, url: String): JSONObject? {
        val i = Intent(Intent.ACTION_VIEW, Uri.parse(url)).setClassName(PACKAGE, ACTIVITY).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try { ctx.startActivity(i) } catch (e: ActivityNotFoundException) { return null } catch (e: SecurityException) { return null }
        val end = SystemClock.elapsedRealtime() + LinkRules.FRONT_WAIT_MS
        var seen = visible(ctx)
        while (seen == false && SystemClock.elapsedRealtime() < end) { Thread.sleep(150); seen = visible(ctx) }
        if (seen != true) return null
        return JSONObject().put("opened", true).put("how", LinkRules.consoleHow(false)).put("via", "phone-connect")
    }
}
