package ai.amberx.phoneconnect.overlaymenu

import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.util.TypedValue
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import androidx.compose.ui.graphics.toArgb
import ai.amberx.axf.phoneconnect.link.LinkRules
import ai.amberx.axf.phoneconnect.link.PhoneLink
import ai.amberx.axf.phoneconnect.link.PhoneStore
import ai.amberx.axf.phoneconnect.watch.ConsoleOverlay
import ai.amberx.axf.phoneconnect.watch.Pages
import ai.amberx.axf.platform.AxfApplication
import ai.amberx.axf.ui.theme.AxfTheme
import ai.amberx.phoneconnect.overlay.OverlayFeatures
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.UUID
import ai.amberx.axf.webpick.WebPick
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The web panel in the bubble's drop-down (overlay-menu@1): the console's own overlay pieces, shown above the menu's
 * native rows. It loads one console page, the overlay panel in page mode ([ConsoleOverlay.panelUrl]), in the app's
 * console WebView ([ConsoleOverlay.webView]): notifications with the missed count, what waits for Brett (approvals
 * with Approve / Deny, vetoes with their countdown and Deny), then everything else.
 *
 * Signed in two ways, neither of which gives the page a secret:
 * - the page itself passes the console's wall on the axHub sign-in this app holds ([ConsoleOverlay.signIn]); an
 *   approval or veto is decided there by the hub, through the console's deciding seams, as in its pop-up page;
 * - everything the panel reads and sends about notifications goes over the Phone Connect link: the page asks through
 *   the [BRIDGE] object (`window.AxfPhoneLink.request(id, method, path, body)`), this app makes the call to the
 *   plugin's device routes with the link token ([ConsoleOverlay.linkHeaders]) and hands back only the answer, as the
 *   page event [EVENT]. The token never enters the page.
 *
 * What the bridge will do is fixed here, not by the page: only the notifications addresses in [ALLOWED], only while the
 * panel's own page is the one loaded. A tap on a notification's button (`…/act`) is sent as Brett's tap only when a
 * finger really touched the panel just before ([TAP_WINDOW_MS]) and the phone is unlocked; the tap id is made here.
 *
 * Which of its pieces the panel is for comes from the overlay's feature map ([OverlayFeatures]): it shows the features
 * that run as web ([SECTIONS]). With none of them on the web side there is no panel; a piece that runs natively is
 * named to the page in [NATIVE_QUERY], so it leaves that piece to the app.
 *
 * The bubble adds the panel with [attach] each time it draws its drop-down and takes it off by redrawing; the page
 * stays loaded while the bubble is on screen (folded, it still reads now and then, so [unseen] stays right for the
 * bubble's badge) and goes with it ([release]). Main thread, like the bubble.
 */
object OverlayWebPanel {
    /** The object the page finds on `window` inside this panel. */
    const val BRIDGE = "AxfPhoneLink"
    /** The page event an answer arrives as: `detail = { id, body }` (web/OverlayMenuView.tsx `LINK_EVENT`). */
    const val EVENT = "axf-phone-link"
    /** How long after a real touch on the panel a button tap counts as Brett's. */
    const val TAP_WINDOW_MS = 2_000L
    private const val CALL_TIMEOUT_S = 15L
    /** The panel's share of the screen height, in percent. */
    private const val HEIGHT_PERCENT = 45
    /** The features whose web version is a piece of this panel. */
    val SECTIONS = listOf(OverlayFeatures.NOTIFICATIONS, OverlayFeatures.APPROVALS)
    /** The address parameter naming the pieces the app shows natively (comma-separated feature ids); absent when none. */
    const val NATIVE_QUERY = "axf-overlay-native"

    private val ID = Regex("^[A-Za-z0-9_-]{1,40}$")
    /** The only addresses the page may reach, all under the plugin's device routes: method → path. */
    private val ALLOWED = listOf(
        "GET" to Regex("^overlay-menu/notifications$"),
        "POST" to Regex("^overlay-menu/notifications/(seen|clear)$"),
        "POST" to Regex("^overlay-menu/notifications/[A-Za-z0-9_-]{1,80}/(dismiss|act)$"),
    )
    private val JSON = "application/json".toMediaType()

    private val ui = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "overlay-web-panel").apply { isDaemon = true } }
    private val http by lazy { PhoneLink.client().newBuilder().callTimeout(CALL_TIMEOUT_S, TimeUnit.SECONDS).build() }
    private val badgeListeners = CopyOnWriteArrayList<(Int) -> Unit>()

    private var host: LinearLayout? = null
    private var web: WebView? = null
    private var status: TextView? = null
    private var origin: String? = null
    /** The page this panel was built for ([panelUrl]); it changes with the console and with the feature map. */
    private var panel: String? = null
    private var broken = false
    /** The panel's own page is what the WebView shows right now (set on the main thread, read by the bridge). */
    @Volatile private var pageOurs = false
    @Volatile private var touchedAt = 0L

    /** Notifications Brett has not seen, as the panel last counted them: the bubble's badge. */
    @Volatile var unseen: Int = 0
        private set

    /** Told on the main thread whenever [unseen] changes. */
    fun onBadge(l: (Int) -> Unit) { badgeListeners.addIfAbsent(l) }

    fun allowed(method: String?, path: String?): Boolean =
        method != null && path != null && ALLOWED.any { (m, p) -> m == method && p.matches(path) }

    /** The panel's page for the console at [origin] with [native] pieces left to the app. */
    fun panelUrl(origin: String, native: List<String>): String =
        ConsoleOverlay.panelUrl(origin) + if (native.isEmpty()) "" else "&$NATIVE_QUERY=${native.joinToString(",")}"

    /**
     * Puts the panel at the top of [parent] (the bubble's drop-down), [width] pixels wide. False when there is none to
     * show: no feature of the panel runs as web, the phone is not paired, or it has no WebView. The same loaded page is reused from one call to the next.
     */
    fun attach(ctx: Context, parent: ViewGroup, width: Int): Boolean {
        val app = ctx.applicationContext
        val store = runCatching { PhoneStore(app) }.getOrNull()?.takeIf { it.paired } ?: run { release(); return false }
        val o = LinkRules.normalizeOrigin(store.origin) ?: run { release(); return false }
        // the feature map decides: only what runs as web is shown here, and with nothing on the web side there is no panel
        val native = SECTIONS.filter { OverlayFeatures.native(app, it) }
        if (native.size == SECTIONS.size) { release(); return false }
        val url = panelUrl(o, native)
        if (host == null || panel != url) {
            release()
            if (!build(app, o, url)) return false
            load(store)
        } else if (broken) load(store)
        val h = host ?: return false
        (h.parent as? ViewGroup)?.removeView(h)
        val height = app.resources.displayMetrics.heightPixels * HEIGHT_PERCENT / 100
        parent.addView(h, 0, LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT))
        web?.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, height)
        return true
    }

    /** Takes the panel off the drop-down; the page stays loaded for the next [attach]. */
    fun fold() {
        web?.let { WebPick.close(it) } // an open list goes with the drop-down
        host?.let { (it.parent as? ViewGroup)?.removeView(it) }
    }

    /** The bubble left the screen (or the phone was unpaired): the page goes too. */
    fun release() {
        fold()
        web?.let { w -> runCatching { w.removeJavascriptInterface(BRIDGE); w.stopLoading(); w.destroy() } }
        host = null; web = null; status = null; origin = null; panel = null; broken = false; pageOurs = false
        badge(0)
    }

    private fun theme(ctx: Context): AxfTheme? =
        runCatching { AxfTheme.from((ctx.applicationContext as AxfApplication).kernel.runtime.compiled.value.theme) }.getOrNull()

    private fun px(ctx: Context, dp: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, dp, ctx.resources.displayMetrics).toInt()

    private fun build(app: Context, o: String, panel: String): Boolean {
        val t = theme(app) ?: return false
        val w = runCatching { ConsoleOverlay.webView(app) }.getOrElse { Log.w(TAG, "no WebView on this phone: ${it.javaClass.simpleName}"); return false }
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return true // the panel frames nothing
                val url = request.url.toString()
                if (url == panel) return false
                // sent somewhere else on the way in: the wall wants a sign-in this app does not hold; its page is never shown here
                if (request.isRedirect) { fail("Open Phone Connect and sign in to axHub to see your notifications here. Tap to try again."); return true }
                // anything the page opens is a page of its own: in the browser, in front; the panel stays the panel
                if (LinkRules.openable(url)) Pages.open(app, url, chrome = true)
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) { pageOurs = url == panel }

            override fun onPageFinished(view: WebView, url: String?) {
                pageOurs = url == panel
                // the panel's own pickers (select, date, time, datalist) open as the framework's drop-down: an overlay
                // window has no activity for the phone's own list; the window takes no typing (webpick@1)
                if (pageOurs) WebPick.inject(view, false)
                if (pageOurs && !broken) show(null)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) fail("Can't reach the console. Tap to try again.")
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (!request.isForMainFrame) return
                fail(if (response.statusCode in LinkRules.REJECTED_STATUSES) "Open Phone Connect and sign in to axHub to see your notifications here. Tap to try again."
                else "The console answered ${response.statusCode}. Tap to try again.")
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                ui.post { release() } // Android took the page's process: the next attach builds a new one
                return true
            }
        }
        w.addJavascriptInterface(Bridge(app), BRIDGE)
        // a real finger on the panel (never one that came through another app's window) is what makes a tap Brett's
        w.setOnTouchListener { _, e ->
            if (e.actionMasked == MotionEvent.ACTION_UP && (e.flags and (MotionEvent.FLAG_WINDOW_IS_OBSCURED or MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED)) == 0) touchedAt = SystemClock.elapsedRealtime()
            false
        }
        val one = px(app, t.spacing.one.value)
        val s = TextView(app).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, t.typography.bodySmall.fontSize.value)
            setTextColor(t.colors.muted.toArgb())
            setPadding(one, one, one, one)
            minHeight = px(app, t.spacing.touchTarget.value)
            visibility = View.GONE
            setOnClickListener { runCatching { PhoneStore(app) }.getOrNull()?.let { load(it) } }
        }
        val h = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
            addView(s, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
            addView(w, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        host = h; web = w; status = s; origin = o; this.panel = panel
        return true
    }

    private fun load(store: PhoneStore) {
        val w = web ?: return
        val o = origin ?: return
        val url = panel ?: return
        broken = false
        pageOurs = false
        show("Loading your notifications…")
        // without the sign-in the wall answers with its sign-in page, which fail() turns into words
        runCatching { ConsoleOverlay.signIn(o, store.hub) }
        w.loadUrl(url)
    }

    /** [text] above the page, or the page alone when null. */
    private fun show(text: String?) {
        status?.apply { this.text = text.orEmpty(); visibility = if (text == null) View.GONE else View.VISIBLE }
        web?.visibility = if (text == null || !broken) View.VISIBLE else View.GONE
    }

    private fun fail(text: String) {
        ui.post {
            broken = true
            pageOurs = false
            web?.stopLoading()
            show(text)
        }
    }

    private fun badge(n: Int) {
        val next = n.coerceIn(0, 999)
        if (next == unseen) return
        unseen = next
        ui.post { for (l in badgeListeners) runCatching { l(next) } }
    }

    private fun wireError(code: String, message: String, retryable: Boolean): String =
        JSONObject().put("ok", false).put("error", JSONObject().put("code", code).put("message", message).put("retryable", retryable)).toString()

    /** Hands [body] (JSON text) to the page as the answer to its call [id]. */
    private fun answer(id: String, body: String) {
        ui.post {
            val w = web ?: return@post
            if (!pageOurs) return@post
            w.evaluateJavascript("window.dispatchEvent(new CustomEvent(${JSONObject.quote(EVENT)},{detail:{id:${JSONObject.quote(id)},body:${JSONObject.quote(body)}}}))", null)
        }
    }

    /** One call to the plugin's device routes with the link token; always answers with JSON text (a wire error when it failed). */
    private fun call(app: Context, method: String, path: String, body: JSONObject?): String {
        val store = PhoneStore(app)
        val tok = store.token ?: return wireError("unpaired", "This phone is not paired: enter a code from the console.", false)
        val b = Request.Builder().url("${store.origin}${LinkRules.BASE_PATH}/device/$path")
        for ((k, v) in ConsoleOverlay.linkHeaders(tok)) b.header(k, v)
        if (method == "POST") b.post((body ?: JSONObject()).toString().toRequestBody(JSON)) else b.get()
        return try {
            http.newCall(b.build()).execute().use { res ->
                val text = res.body?.byteStream()?.let { readCapped(it) }
                val json = text?.let { runCatching { JSONObject(it) }.getOrNull() }
                when {
                    json != null && (res.isSuccessful || json.optJSONObject("error") != null) -> json.toString()
                    else -> wireError(if (res.code >= 500) "unavailable" else "unexpected", "The console answered ${res.code}.", res.code >= 500)
                }
            }
        } catch (e: IOException) {
            wireError("unavailable", "Can't reach the console (${e.javaClass.simpleName}).", true)
        }
    }

    /** The reply as text, or null when it is over the link's 256 KB cap. */
    private fun readCapped(input: java.io.InputStream): String? {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            if (out.size() > LinkRules.REPLY_MAX_BYTES) return null
        }
        return out.toString("UTF-8")
    }

    /** What the page may ask of the app. Called on WebView's own thread; nothing here trusts what the page sends. */
    class Bridge internal constructor(private val app: Context) {
        @JavascriptInterface
        fun request(id: String?, method: String?, path: String?, body: String?) {
            if (id == null || !ID.matches(id)) return
            if (!pageOurs) return
            if (!allowed(method, path)) { answer(id, wireError("denied", "The overlay panel can't reach that from the phone.", false)); return }
            val sent = runCatching { JSONObject(body.orEmpty().ifBlank { "{}" }) }.getOrNull() ?: JSONObject()
            val out = JSONObject()
            when {
                path!!.endsWith("/act") -> {
                    // Brett's tap, vouched for here: a real touch on the panel just now, on an unlocked phone
                    val touched = SystemClock.elapsedRealtime() - touchedAt <= TAP_WINDOW_MS
                    val locked = app.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true
                    if (!touched || locked) { answer(id, wireError("denied", "That needs your own tap on the phone, unlocked.", false)); return }
                    touchedAt = 0L // one touch, one answer
                    out.put("button", sent.optString("button")).put("by", JSONObject().put("kind", "person").put("tap", UUID.randomUUID().toString()))
                }
                path.endsWith("/seen") -> sent.optJSONArray("ids")?.let { out.put("ids", it) }
            }
            io.execute { answer(id, runCatching { call(app, method!!, path, out) }.getOrElse { wireError("unexpected", "The phone could not make that call (${it.javaClass.simpleName}).", false) }) }
        }

        /** The page's count of notifications not seen yet, for the bubble's badge. */
        @JavascriptInterface
        fun badge(unseen: Int) { OverlayWebPanel.badge(unseen) }
    }

    private const val TAG = "OverlayWebPanel"
}
