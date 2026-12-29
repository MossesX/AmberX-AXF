package ai.amberx.axf.phoneconnect.watch

import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import androidx.compose.ui.graphics.toArgb
import ai.amberx.axf.phoneconnect.link.LinkRules
import ai.amberx.axf.phoneconnect.link.PhoneStore
import ai.amberx.axf.platform.AxfApplication
import ai.amberx.axf.ui.theme.AxfTheme
import ai.amberx.phoneconnect.overlay.OverlayFeatures
import org.json.JSONObject
import ai.amberx.axf.webpick.WebPick
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * A console pop-up (popup@1: an alert, an approval, a veto, a question) as a floating web card over whatever is on
 * screen, the console open anywhere or not. Needs "display over other apps".
 *
 * The console sends a pop-up as `browser.open` on its pop-up page (`…/?axf-open=phone.popup:<id>`, where: overlay).
 * [open] takes those: it loads the console's pop-up card for that id (the console in page mode on the view
 * [CARD_VIEW], plugin phone-connect `web/Popup.tsx` → `PopupCard`) in the app's console WebView
 * ([ConsoleOverlay.webView]) and, once the page says the pop-up is on it ([Bridge.ready]), puts it on screen as a
 * card. The page passes the console's wall on the axHub sign-in this app holds ([ConsoleOverlay.signIn]); Approve,
 * Deny and a veto's Deny are decided by the hub from the card, through the console's deciding seams, exactly as in
 * the console. This app decides nothing and hands the page no secret.
 *
 * When the web piece can't load (the console is down, the wall wants a sign-in this app does not hold, no WebView on
 * the phone, the page never reports in within [LOAD_WAIT_MS]) nothing is put on screen and [open] answers null: the
 * caller goes on as before (the page in the browser, or a tap-to-open notification), and what was already shown
 * natively stays, the approval's own card with Approve and Deny ([ApprovalOverlay]) and its notification, an alert's
 * notification. When the web card does come up for an approval, it takes the native card's place (one card, not two).
 *
 * Whether a pop-up comes up as this card at all is the overlay's feature map's call ([OverlayFeatures]): with pop-ups
 * switched to native [open] answers null straight away, and with approvals switched to native a pop-up that carries an
 * approval leaves it to the native card (the page says which approval it shows in [Bridge.ready]); both go the same way
 * as a web piece that can't load.
 *
 * Like the native card: Android does not draw this window over the lock screen, a touch while the phone is locked is
 * swallowed, and a touch that reaches the page through another app's window is dropped (filterTouchesWhenObscured).
 * A plain View window around the WebView; its colours, sizes, radius and border are the compiled theme's ([AxfTheme]).
 */
object PopupOverlay {
    /** The object the card's page finds on `window` (web/Popup.tsx `PhonePopupBridge`). */
    const val BRIDGE = "AxfPhonePopup"
    /** The console view that is the card (web/Popup.tsx `POPUP_CARD_VIEW`). */
    const val CARD_VIEW = "phone-connect-popup-card"
    /** The address parameter naming the card's pop-up (web/Popup.tsx `POPUP_CARD_QUERY`). */
    const val CARD_QUERY = "axf-popup"
    /** browser.open's `how` when the pop-up came up as this card. */
    const val HOW = "popup-card"
    /** How long the page may take to say the pop-up is on it before the card counts as not loading. */
    const val LOAD_WAIT_MS = 8_000L
    /** Cards on screen at once; an older one makes room (its pop-up still waits in the bubble's notifications). */
    const val MAX_CARDS = 3
    /** A card nobody touched leaves after this long (no pop-up waits longer than an hour). */
    const val MAX_SHOWN_MS = 3_600_000L
    /** The card's share of the screen height: what it starts at, and the most it grows to, in percent. */
    private const val START_PERCENT = 25
    private const val MAX_PERCENT = 70
    private const val TAG = "PopupOverlay"

    private val POPUP_PAGE = Regex("^/\\?axf-open=phone\\.popup(?::|%3A|%3a)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")

    private val ui by lazy { Handler(Looper.getMainLooper()) }
    private var root: LinearLayout? = null
    private val cards = LinkedHashMap<String, Card>()

    internal class Card(val id: String, val url: String, val web: WebView, val box: LinearLayout, val minHeight: Int, val done: CountDownLatch) {
        /** The card's own page is what the WebView shows (main thread writes, the bridge reads). */
        @Volatile var pageOurs = false
        /** The page said the pop-up is on it: the card is (or is about to be) on screen. */
        @Volatile var ready = false
        /** Why it did not come up; null while loading or once ready. */
        @Volatile var failed: String? = null
        var shown = false
    }

    fun allowed(ctx: Context): Boolean = Settings.canDrawOverlays(ctx)

    /**
     * The pop-up a console page is for: its id when [url] is the pop-up page of the console at [origin]
     * (`<origin>/?axf-open=phone.popup:<id>`), else null. Nothing that only looks like it, and no other console.
     */
    fun popupId(origin: String, url: String?): String? {
        val o = LinkRules.normalizeOrigin(origin) ?: return null
        if (url == null || !url.startsWith(o)) return null
        return POPUP_PAGE.matchEntire(url.substring(o.length))?.groupValues?.get(1)
    }

    /** The card's page for pop-up [id], rebuilt from the id (a link in a command is never loaded as given). */
    fun cardUrl(origin: String, id: String): String =
        "${origin.trimEnd('/')}/?axf-embed=${ConsoleOverlay.EMBED_HOST}&axf-embed-page=view:$CARD_VIEW&$CARD_QUERY=$id"

    /**
     * Shows the pop-up behind [url] as a floating web card and waits (≤ [LOAD_WAIT_MS]) until it is really there.
     * The answer is browser.open's result (`how`: [HOW]); null when [url] is no pop-up page of the paired console or
     * the card could not come up, and the caller opens the page its usual way. Never call it on the main thread.
     */
    fun open(ctx: Context, url: String): JSONObject? {
        val app = ctx.applicationContext
        if (Looper.myLooper() == Looper.getMainLooper() || !allowed(app)) return null
        if (!OverlayFeatures.web(app, OverlayFeatures.POPUPS)) return null // pop-ups are native on this phone
        val store = runCatching { PhoneStore(app) }.getOrNull()?.takeIf { it.paired } ?: return null
        val origin = LinkRules.normalizeOrigin(store.origin) ?: return null
        val id = popupId(origin, url) ?: return null
        val theme = theme(app) ?: return null
        val done = CountDownLatch(1)
        var card: Card? = null
        val built = CountDownLatch(1)
        ui.post {
            card = runCatching { build(app, theme, origin, store.hub, id, done) }
                .onFailure { Log.w(TAG, "no card: ${it.javaClass.simpleName}") }.getOrNull()
            built.countDown()
        }
        if (!built.await(LOAD_WAIT_MS, TimeUnit.MILLISECONDS)) return null
        val c = card ?: return null
        done.await(LOAD_WAIT_MS, TimeUnit.MILLISECONDS)
        if (c.ready) return JSONObject().put("opened", true).put("overlay", true).put("how", HOW)
        Log.i(TAG, "the pop-up card did not come up: ${c.failed ?: "no word from the page in time"}")
        ui.post { c.failed = c.failed ?: "timeout"; remove(c) }
        return null
    }

    /** Takes the card of pop-up [id] off the screen (the pop-up itself is untouched). */
    fun dismiss(id: String) { ui.post { cards[id]?.let { remove(it) } } }

    /**
     * Main thread. The console app's floating full screen went up over the cards ([ConsoleOverlay.front]): their window
     * is added again as it is, so they stay within reach.
     */
    internal fun raiseNow() {
        val host = root ?: return
        if (!ConsoleOverlay.again(host)) cards.values.filter { it.shown }.forEach { remove(it) } // each still waits in the notifications
    }

    private fun theme(ctx: Context): AxfTheme? =
        runCatching { AxfTheme.from((ctx.applicationContext as AxfApplication).kernel.runtime.compiled.value.theme) }.getOrNull()

    private fun px(ctx: Context, dp: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, dp, ctx.resources.displayMetrics).toInt()

    /** Main thread. Makes the card and starts loading its page; it goes on screen only once the page reports in. */
    private fun build(app: Context, t: AxfTheme, origin: String, hub: String, id: String, done: CountDownLatch): Card {
        cards[id]?.let { remove(it) } // a pop-up sent again replaces its first card
        val url = cardUrl(origin, id)
        val web = ConsoleOverlay.webView(app)
        val border = px(app, t.spacing.borderWidth.value).coerceAtLeast(1)
        val box = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                setColor(t.colors.surface.toArgb())
                cornerRadius = px(app, t.shapes.lg.value).toFloat()
                setStroke(border, t.colors.border.toArgb())
            }
            clipToOutline = true
            elevation = px(app, t.elevation(3).value).toFloat()
            setPadding(border, border, border, border)
            addView(web, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, app.resources.displayMetrics.heightPixels * START_PERCENT / 100))
        }
        val card = Card(id, url, web, box, px(app, t.spacing.touchTarget.value), done)
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return true // the card frames nothing
                val to = request.url.toString()
                if (to == url) return false
                // sent somewhere else on the way in: the wall wants a sign-in this app does not hold; its page is never shown here
                if (request.isRedirect || !card.ready) { fail(card, "sign-in"); return true }
                // a button's target is a page of its own: in the browser, in front; the card stays the card
                if (LinkRules.openable(to)) Pages.open(app, to, chrome = true)
                return true
            }

            override fun onPageStarted(view: WebView, started: String?, favicon: Bitmap?) { card.pageOurs = started == url }

            override fun onPageFinished(view: WebView, finished: String?) {
                card.pageOurs = finished == url
                // the card's own pickers (select, date, time, datalist) open as the framework's drop-down: an overlay
                // window has no activity for the phone's own list; the window takes no typing (webpick@1)
                if (card.pageOurs) WebPick.inject(view, false)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) fail(card, "unreachable")
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame) fail(card, if (response.statusCode in LinkRules.REJECTED_STATUSES) "sign-in" else "http-${response.statusCode}")
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                fail(card, "renderer-gone") // Android took the page's process: the card goes with it
                return true
            }
        }
        web.addJavascriptInterface(Bridge(app, card), BRIDGE)
        // a decision needs the phone unlocked: a touch while it is locked never reaches the page
        web.setOnTouchListener { _, _ -> app.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true }
        cards[id] = card
        runCatching { ConsoleOverlay.signIn(origin, hub) } // without it the wall answers with its sign-in page: fail("sign-in")
        web.loadUrl(url)
        return card
    }

    /** The card's page did not load, or stopped being the card: off the screen, and [open] stops waiting. */
    private fun fail(card: Card, why: String) {
        ui.post {
            if (card.failed == null) card.failed = why
            card.pageOurs = false
            card.done.countDown()
            // a card that was already up and lost its page leaves; one still loading is cleaned up by open()
            if (card.ready) remove(card)
        }
    }

    /** Main thread. The page says the pop-up is on it: the card goes on screen. */
    private fun show(app: Context, card: Card, approvalId: String) {
        if (cards[card.id] !== card || card.failed != null) return
        // approvals are native on this phone: the native card keeps Approve / Deny, this one does not come up beside it
        if (!card.shown && LinkRules.isUuid(approvalId) && !OverlayFeatures.web(app, OverlayFeatures.APPROVALS)) { fail(card, "approvals-native"); return }
        val first = !card.shown
        if (first) {
            val wm = app.getSystemService(WindowManager::class.java) ?: run { fail(card, "no-window"); return }
            val t = theme(app) ?: run { fail(card, "no-theme"); return }
            val one = px(app, t.spacing.one.value)
            val host = root ?: LinearLayout(app).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(one, one + topInset(wm), one, one)
                val lp = WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT,
                ).apply { gravity = Gravity.TOP }
                wm.addView(this, lp)
                root = this
            }
            // room for the new one: the oldest card on screen leaves (its pop-up still waits in the notifications)
            while (cards.values.count { it.shown } >= MAX_CARDS) cards.values.firstOrNull { it.shown }?.let { remove(it) } ?: break
            host.addView(card.box, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = one })
            card.shown = true
            ui.postDelayed({ if (cards[card.id] === card) remove(card) }, MAX_SHOWN_MS)
        }
        card.ready = true
        card.done.countDown()
        // the web card carries Approve / Deny now: the native card for the same approval makes way (its notification stays)
        if (first && LinkRules.isUuid(approvalId)) ApprovalOverlay.dismiss(approvalId)
    }

    /** Main thread. The card as tall as the pop-up needs ([cssPx] of page height), up to [MAX_PERCENT] of the screen. */
    private fun resize(app: Context, card: Card, cssPx: Int) {
        if (cards[card.id] !== card) return
        val most = app.resources.displayMetrics.heightPixels * MAX_PERCENT / 100
        val want = px(app, cssPx.coerceIn(1, 4000).toFloat()).coerceIn(card.minHeight.coerceAtMost(most), most)
        val lp = card.web.layoutParams ?: return
        if (lp.height == want) return
        lp.height = want
        card.web.layoutParams = lp
    }

    /** Main thread. */
    private fun remove(card: Card) {
        if (cards[card.id] === card) cards.remove(card.id)
        card.pageOurs = false
        card.done.countDown()
        runCatching { card.web.removeJavascriptInterface(BRIDGE); card.web.stopLoading() }
        val host = root
        if (card.shown && host != null) host.removeView(card.box)
        card.shown = false
        runCatching { card.box.removeView(card.web); card.web.destroy() }
        if (host != null && host.childCount == 0) {
            runCatching { host.context.getSystemService(WindowManager::class.java)?.removeView(host) }
            root = null
        }
    }

    /** The status bar / cutout height, so the card sits below them. */
    private fun topInset(wm: WindowManager): Int =
        if (Build.VERSION.SDK_INT >= 30) wm.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.statusBars() or WindowInsets.Type.displayCutout()).top
        else 0

    /**
     * What the card's page may tell the app. Called on WebView's own thread; nothing here trusts what the page sends,
     * and nothing is heard unless the card's own page is the one loaded. None of it decides or answers anything.
     */
    class Bridge internal constructor(private val app: Context, private val card: Card) {
        /** The pop-up is on the page: the card goes on screen. [approvalId] is the approval it shows, if any. */
        @JavascriptInterface
        fun ready(kind: String?, approvalId: String?) {
            if (!card.pageOurs) return
            ui.post { show(app, card, approvalId.orEmpty()) }
        }

        /** The page's height in CSS pixels. */
        @JavascriptInterface
        fun size(height: Int) {
            if (!card.pageOurs) return
            ui.post { resize(app, card, height) }
        }

        /** Hidden, or answered and done: the card leaves. */
        @JavascriptInterface
        fun close() {
            if (!card.pageOurs) return
            ui.post { remove(card) }
        }

        /** The page could not read the pop-up (the console did not answer it, or it is gone). */
        @JavascriptInterface
        fun failed(why: String?) {
            if (!card.pageOurs || card.ready) return
            fail(card, "page: ${why.orEmpty().take(120)}")
        }
    }
}
