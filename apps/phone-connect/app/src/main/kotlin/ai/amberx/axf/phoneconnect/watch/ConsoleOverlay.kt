package ai.amberx.axf.phoneconnect.watch

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import ai.amberx.axf.hub.HubCredential
import ai.amberx.axf.hub.cookieCredentials
import ai.amberx.axf.phoneconnect.link.LinkRules
import ai.amberx.phoneconnect.overlay.OverlayBubble
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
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
 *
 * And it is how this app's floating windows stay on top of the console app (Brett, Dec 26 2026: the bubble did not
 * show over the console). The console's floating full screen is a window of the same kind as the bubble, and Android
 * puts the one added last on top. So the console app says when its full screen goes up ([ConsoleRoad], the same road
 * the other way) and the bubble and any approval card are added again, above it ([front]); for a console app from
 * before that, the same happens after a page this app handed over opened there ([open]). The two apps also tell each
 * other where their floating pieces are ([toolbar], and `bubble` in [front]'s answer), so the bubble and the console's
 * toolbar never sit on each other.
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

    /** The road back: this app's provider the console app calls ([ConsoleRoad]; console-droid's `PhoneConnectRoad`). */
    const val ROAD_AUTHORITY = "ai.amberx.axf.phoneconnect.console"
    /** `call(FRONT, null, {expanded})`: the console's floating windows changed; with `expanded` its full screen went up. */
    const val FRONT = "front"
    const val EXTRA_EXPANDED = "expanded"
    /** Where a floating piece is on screen ([LinkRules.box]): the bubble in [front]'s answer, the toolbar in the console's state. */
    const val K_BUBBLE = "bubble"
    const val K_TOOLBAR = "toolbar"
    private const val FRONT_WAIT_MS = 1_000L
    /** When the console app last used the road back (elapsed realtime); 0 = never, so it is one from before the road. */
    @Volatile internal var toldAt = 0L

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
        val asked = SystemClock.elapsedRealtime()
        val r = call(ctx, OPEN, url, Bundle().apply { putString(EXTRA_WHERE, where) }) ?: return Answer(null, ABSENT)
        if (!r.getBoolean("ok", false)) {
            Log.i("ConsoleOverlay", "console app declined: ${r.getString("code")} ${r.getString("message")}")
            return Answer(null, r.getString("code") ?: "")
        }
        val json = runCatching { JSONObject(r.getString("json") ?: "{}") }.getOrNull() ?: return Answer(null, "")
        // The page is in the console's floating full screen, which went up over the bubble. A console app with the
        // road back has said so itself by now; one from before it says nothing, so the bubble comes back on top here.
        if (json.optBoolean("overlay", false) && json.optBoolean("opened", false) && toldAt < asked) onTop()
        // `opened` is the console app's own word (false for a collapse verb, which opens nothing)
        return Answer(json.put("how", LinkRules.consoleHow(json.optBoolean("overlay", false))), "")
    }

    /** Where the console app's floating toolbar is on screen (x, y, width, height); null when it is not up or the app can't say. */
    fun toolbar(ctx: Context): IntArray? {
        val r = call(ctx, STATE, null, null)?.takeIf { it.getBoolean("ok", false) } ?: return null
        val json = runCatching { JSONObject(r.getString("json") ?: "{}") }.getOrNull() ?: return null
        return LinkRules.box(json.optString(K_TOOLBAR, ""))
    }

    /**
     * Main thread. This app's floating windows go back on top: the bubble first, in the same place with its menu as
     * it was, then the approval cards above it, so a decision that waits is never under anything.
     */
    private fun raiseAll() {
        OverlayBubble.raiseNow()
        ApprovalOverlay.raiseNow()
        PopupOverlay.raiseNow()
    }

    /** The same from any thread, without waiting. */
    fun onTop() { Handler(Looper.getMainLooper()).post { runCatching { raiseAll() } } }

    /**
     * The console app said its floating windows changed ([ConsoleRoad]). With [expanded] its full screen just went
     * up: everything of this app that floats goes back on top of it. The answer says where the bubble is, so the
     * console's toolbar keeps clear of it. Called on a binder thread; waits for the main thread at most a second.
     */
    internal fun front(expanded: Boolean): JSONObject {
        val out = AtomicReference<JSONObject?>(null)
        val done = CountDownLatch(1)
        Handler(Looper.getMainLooper()).post {
            runCatching {
                // where it is now: it comes back in the same place
                val json = JSONObject().put("showing", OverlayBubble.showing).put(K_BUBBLE, OverlayBubble.box())
                if (expanded) raiseAll()
                out.set(json.put("raised", expanded && OverlayBubble.showing))
            }.onFailure { Log.w("ConsoleOverlay", "front failed: ${it.javaClass.simpleName}") }
            done.countDown()
        }
        runCatching { done.await(FRONT_WAIT_MS, TimeUnit.MILLISECONDS) }
        return out.get() ?: JSONObject().put("showing", false).put(K_BUBBLE, "").put("raised", false)
    }

    /**
     * Main thread. Adds one of this app's overlay windows again, as it is, so it is above every overlay window added
     * before now. False when it is no longer on screen afterwards (Android took the permission away meanwhile).
     */
    internal fun again(host: View): Boolean {
        val lp = host.layoutParams as? WindowManager.LayoutParams ?: return false
        val wm = host.context.getSystemService(WindowManager::class.java) ?: return false
        return runCatching { wm.removeViewImmediate(host); wm.addView(host, lp); true }
            .getOrElse { Log.w("ConsoleOverlay", "window not added again: ${it.javaClass.simpleName}"); false }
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

/**
 * The road back from the AXF Console app (console-overlay@1; its side is `apps/console-droid/.../PhoneConnectRoad.java`
 * and `PhoneConnectRules.java`, whose JUnit test checks these names). Not a data provider: only [call] answers.
 *
 * `call("front", null, {expanded})`: the console app's floating windows changed ([ConsoleOverlay.front]). The answer is
 * `{ok: true, json: {showing, raised, bubble}}`; a refusal is `{ok: false, code, message}` with `denied` (not the
 * console app) or `validation` (no such method). Only the console app's package may call; Android vouches for the
 * calling package.
 */
class ConsoleRoad : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        if (callingPackage != ConsoleOverlay.PACKAGE) return refused("denied", "Only the AXF Console app may say its windows changed.")
        if (method != ConsoleOverlay.FRONT) return refused("validation", "Phone Connect answers ${ConsoleOverlay.FRONT} here.")
        ConsoleOverlay.toldAt = SystemClock.elapsedRealtime()
        val json = ConsoleOverlay.front(extras?.getBoolean(ConsoleOverlay.EXTRA_EXPANDED, false) == true)
        return Bundle().apply { putBoolean("ok", true); putString("json", json.toString()) }
    }

    private fun refused(code: String, message: String): Bundle =
        Bundle().apply { putBoolean("ok", false); putString("code", code); putString("message", message) }

    // Not a data provider: no rows, no writes.
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}
