package ai.amberx.phoneconnect.overlay

import android.animation.ValueAnimator
import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.WindowInsets
import android.view.WindowManager
import android.view.animation.AccelerateInterpolator
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.compose.ui.graphics.toArgb
import ai.amberx.axf.kernel.asset.AssetTypes
import ai.amberx.axf.kernel.asset.ColorTheme
import ai.amberx.axf.kernel.asset.Scheme
import ai.amberx.axf.kernel.asset.StyleTheme
import ai.amberx.axf.kernel.engine.ThemeEngine
import ai.amberx.axf.phoneconnect.link.LinkRules
import ai.amberx.axf.phoneconnect.link.PhoneStore
import ai.amberx.axf.phoneconnect.watch.ConsoleOverlay
import ai.amberx.axf.platform.AxfApplication
import ai.amberx.axf.ui.theme.AxfTheme
import ai.amberx.phoneconnect.overlaymenu.OverlayIntents
import ai.amberx.phoneconnect.overlaymenu.OverlayLook
import ai.amberx.phoneconnect.overlaymenu.OverlayMenu
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuPrefs
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuState
import ai.amberx.phoneconnect.overlaymenu.OverlayWebPanel
import kotlin.math.abs
import kotlin.math.min

/**
 * The Phone Connect bubble: the overlay that sits over other apps while the link to the console is up. A tap drops
 * down the overlay menu (overlay-menu@1): the console's web panel (notifications, approvals, vetoes) and one row per
 * shown item, in the order from [OverlayMenuPrefs.KEY_ITEMS], each with its icon, label and live state; a tap on a row
 * fires that item's `…_TOGGLE` intent ([OverlayIntents]). A tap outside folds the menu.
 *
 * Every setting of the console's Overlay settings (overlay-look@1, [OverlayLook]) is drawn here, read fresh on every
 * build and applied again whenever the console pushes a change ([restyle]):
 * - look: shape (bubble / bar / pill), size, icon, label, opacity, corner rounding, background (solid / glass /
 *   gradient / outline), border, shadow, light / dark / system, drop-down width and row height;
 * - colors: every one, a theme colour by its token (it follows light and dark) or Brett's own #rrggbb;
 * - position: anchor, gap from the edge, snapping, a place per orientation, dragging, the side the drop-down opens;
 * - animations: on / off, opening and closing moves, speed, the landing bounce, the badge and recording-dot pulses,
 *   the phone's reduce-motion setting;
 * - behavior: starts collapsed or open, fading or tucking away when idle, what a tap and a long press do, how long the
 *   hold is, haptics, the recording dot, the notifications panel, closing on an outside tap.
 * The few it cannot draw natively yet are named by [OverlayLook.notYet] and reported to the console.
 *
 * Needs "display over other apps" (the same permission the approval card uses). Android never draws it over the lock
 * screen. A plain View window (no Compose host in a service); every colour, size, radius, border and duration comes
 * from the compiled theme tokens ([AxfTheme]) or from Brett's own setting, so it follows the app's look.
 *
 * While the bubble is on screen Android also lets the app start the recorders' foreground services from the
 * background (the visible-overlay exemption), so console commands can start them.
 *
 * It stays on top of the AXF Console app (Brett, Dec 26 2026). That app's floating full screen is a window of the
 * same kind, and Android puts the one added last on top, so when it goes up the bubble's window is added again
 * ([raiseNow]): a new window in the same place with the menu as it was, the old one taken away only once the new one
 * is drawn, so there is never a moment without a bubble; never while a finger is on the bubble or its menu (it waits
 * for the lift). And it never sits on the console's floating toolbar: where it lands on it after a drag, or first
 * shows on it, it settles just below or above ([clearOfToolbar]).
 */
object OverlayBubble {
    private val ui = Handler(Looper.getMainLooper())
    private var app: Context? = null
    private var root: LinearLayout? = null
    private var params: WindowManager.LayoutParams? = null
    private var face: FrameLayout? = null
    private var bubble: LinearLayout? = null
    private var icon: ImageView? = null
    private var dot: View? = null
    private var badge: TextView? = null
    private var menu: LinearLayout? = null
    private var expanded = false
    private var look = OverlayLook(emptyMap())
    private var theme: AxfTheme? = null
    private var lastAnchor: String? = null
    /** Where the bubble itself sits on screen (top-left corner, window pixels), whatever the window's gravity. */
    private var bx = 0
    private var by = 0
    private var bw = 0
    private var bh = 0
    private var pulse: ValueAnimator? = null
    private val idle = Runnable { goIdle() }
    /** Brett hid the bubble from its menu: it stays away until the link comes up again, the app restarts or the console shows it. */
    @Volatile private var hiddenByBrett = false
    @Volatile private var listening = false
    /** A finger is on the bubble or its menu: the window is not taken from under it. */
    private var touching = false
    /** The window is to be added again ([raiseNow]) once the finger lifts. */
    private var raiseWaits = false

    fun allowed(ctx: Context): Boolean = Settings.canDrawOverlays(ctx)

    val showing: Boolean get() = root != null

    /** Whether the drop-down is down now (the state report's `open`). */
    val expandedNow: Boolean get() = expanded

    /** The theme in the scheme the overlay asks for: the app's own, or its light / dark counterpart. */
    private fun theme(ctx: Context, mode: String = look.mode): AxfTheme? = runCatching {
        val rt = (ctx.applicationContext as AxfApplication).kernel.runtime
        val base = rt.compiled.value.theme
        val night = (ctx.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val want = when (mode) { "light" -> Scheme.LIGHT; "dark" -> Scheme.DARK; else -> if (night) Scheme.DARK else Scheme.LIGHT }
        if (base.scheme == want) return@runCatching AxfTheme.from(base)
        val color = rt.asset(AssetTypes.COLOR_THEME)?.let { ColorTheme.fromJson(it.data) }
        val pair = color?.pair?.let { rt.registry.get(AssetTypes.COLOR_THEME, it) }?.let { ColorTheme.fromJson(it.data) }
        val style = rt.asset(AssetTypes.STYLE_THEME)?.let { StyleTheme.fromJson(it.data) }
        // no counterpart authored: the app's own scheme (System on a one-scheme theme follows the theme)
        if (pair == null || pair.scheme != want || style == null) AxfTheme.from(base) else AxfTheme.from(ThemeEngine.compile(pair, style, rt.spacing()))
    }.getOrNull()

    /** Puts the bubble on screen. False when it can't be shown: no permission, switched off, or no theme yet. */
    fun show(ctx: Context): Boolean = place(ctx, expand = false, byCommand = false)

    /** Puts the bubble on screen with its menu dropped down (overlay.menu.open). */
    fun open(ctx: Context): Boolean = place(ctx, expand = true, byCommand = true)

    /** The console's Show bubble: back on screen even after Brett hid it from its menu. */
    fun showAgain(ctx: Context): Boolean = place(ctx, expand = false, byCommand = true)

    /** The link came up again: a bubble Brett hid from its menu may come back. */
    fun allowAgain() { hiddenByBrett = false }

    fun hide() { ui.post { remove() } }

    /**
     * The settings changed (a console push or pull): draw the bubble again with them, keeping whether its menu is
     * down; take it away when the Show bubble switch went off; bring it back when it went on while the phone is linked.
     */
    fun restyle(ctx: Context) {
        val a = ctx.applicationContext
        val on = OverlayMenuPrefs.bubbleOn(a)
        val linked = runCatching { PhoneStore(a).let { it.paired && it.watch } }.getOrDefault(false)
        ui.post {
            runCatching {
                when {
                    !on -> remove()
                    root != null -> { val keep = expanded; remove(); build(a); expanded = keep; redraw(animate = false) }
                    linked && !hiddenByBrett -> place(a, expand = false, byCommand = false)
                }
            }.onFailure { Log.w("OverlayBubble", "restyle failed: ${it.javaClass.simpleName}") }
        }
    }

    private fun place(ctx: Context, expand: Boolean, byCommand: Boolean): Boolean {
        val a = ctx.applicationContext
        if (!allowed(a)) return false
        if (!byCommand && (hiddenByBrett || !OverlayMenuPrefs.bubbleOn(a))) return false
        if (theme(a, OverlayLook.read(a).mode) == null) return false
        if (byCommand) hiddenByBrett = false
        app = a
        if (!listening) {
            listening = true
            OverlayMenuState.listen { _, _ -> ui.post { redraw(animate = false) } }
            OverlayWebPanel.onBadge { ui.post { drawBadge(true) } }
        }
        ui.post {
            runCatching {
                val first = root == null
                if (first) build(a)
                if (expand && !expanded) { expanded = true; redraw(animate = true) } else redraw(animate = false)
                if (first) clearOfToolbar(a)
            }
        }
        return true
    }

    /** Where the bubble itself is on screen as [LinkRules.box] (its resting place while tucked away); "" while it is not up. Main thread. */
    internal fun box(): String {
        val f = face ?: return ""
        if (root == null || !f.isAttachedToWindow) return ""
        val at = IntArray(2)
        f.getLocationOnScreen(at)
        return LinkRules.box(at[0] - f.translationX.toInt(), at[1], f.width, f.height)
    }

    /** The same as [raiseNow], from any thread. */
    fun raise() { ui.post { raiseNow() } }

    /**
     * Main thread. Another app's overlay window went up over the bubble (the AXF Console app's floating full screen):
     * the bubble's window is added again, which puts it on top. Same place, same look, the menu open or folded as it
     * was, with the console's panel kept as it is (it moves into the new menu, it is not loaded again). The old window
     * goes only after the new one is drawn. With a finger on the bubble or its menu it waits for the lift.
     */
    internal fun raiseNow() {
        val old = root ?: return
        val a = app ?: return
        if (touching) { raiseWaits = true; return }
        raiseWaits = false
        runCatching {
            val keep = expanded
            val was = face
            val alpha = was?.alpha
            val tucked = was?.translationX
            ui.removeCallbacks(idle)
            pulse?.cancel(); pulse = null
            was?.animate()?.cancel()
            menu?.animate()?.cancel()
            root = null
            build(a)
            val fresh = root
            if (fresh == null) { root = old; return } // no theme or window service just now: the one on screen stays
            expanded = keep
            // faded or tucked away for being idle: it comes back the same, not woken
            if (alpha != null && tucked != null) face?.let { it.alpha = alpha; it.translationX = tucked }
            redraw(animate = false)
            dropOnceDrawn(fresh, old)
        }.onFailure {
            Log.w("OverlayBubble", "raise failed: ${it.javaClass.simpleName}")
            if (root == null) root = old
        }
    }

    /** Takes the [old] window away once the [fresh] one has been drawn (or, with the screen off, after a moment). */
    private fun dropOnceDrawn(fresh: View, old: View) {
        var dropped = false
        val drop = Runnable {
            if (!dropped) {
                dropped = true
                runCatching { old.context.getSystemService(WindowManager::class.java)?.removeViewImmediate(old) }
            }
        }
        fresh.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                fresh.viewTreeObserver.removeOnPreDrawListener(this)
                ui.postDelayed(drop, DRAWN_MS)
                return true
            }
        })
        ui.postDelayed(drop, UNDRAWN_MS)
    }
    /** From the new window's first draw to the frame being on screen (a few frames), and the wait when nothing draws. */
    private const val DRAWN_MS = 64L
    private const val UNDRAWN_MS = 1_000L

    /**
     * The bubble never sits on the AXF Console app's floating toolbar: asked off the main thread where the toolbar is
     * ([ConsoleOverlay.toolbar]; nothing to do when that app is missing, older, or its toolbar is not up), then
     * [stepAside]. Called when the bubble first shows and after a drag, so the piece that just moved makes room.
     */
    private fun clearOfToolbar(ctx: Context) {
        Thread {
            val bar = runCatching { ConsoleOverlay.toolbar(ctx) }.getOrNull() ?: return@Thread
            ui.post { runCatching { stepAside(ctx, bar, again = true) } }
        }.apply { isDaemon = true }.start()
    }

    /** Main thread. Where the bubble meets the toolbar ([bar]: x, y, width, height on screen) it moves just below or above it, and keeps that place. */
    private fun stepAside(ctx: Context, bar: IntArray, again: Boolean) {
        val host = root ?: return
        val f = face ?: return
        val lp = params ?: return
        val t = theme ?: return
        if (expanded || touching) return
        if (!f.isAttachedToWindow || f.width == 0) { if (again) f.post { runCatching { stepAside(ctx, bar, again = false) } }; return } // not laid out yet
        val wm = ctx.getSystemService(WindowManager::class.java) ?: return
        val at = IntArray(2)
        f.getLocationOnScreen(at)
        // where it rests: not tucked away, and at the end of a snap to the edge that may still be moving
        val x = at[0] - f.translationX.toInt() + (bx - lp.x)
        if (!LinkRules.meets(x, f.width, bar[0], bar[0] + bar[2])) return
        val (_, sh) = screen(wm, ctx)
        val to = LinkRules.clear(at[1], f.height, bar[1], bar[1] + bar[3], px(ctx, t.spacing.one.value), topInset(wm), sh)
        if (to == at[1]) return
        by += to - at[1]
        clamp(wm, ctx)
        lp.y = by
        runCatching { wm.updateViewLayout(host, lp) }
        OverlayMenuPrefs.saveBubbleY(ctx, by, landscape(ctx))
    }

    private fun px(ctx: Context, dp: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, dp, ctx.resources.displayMetrics).toInt()

    private fun box(color: Int, radius: Float, border: Int = 0, borderColor: Int = 0, oval: Boolean = false): GradientDrawable = GradientDrawable().apply {
        if (oval) shape = GradientDrawable.OVAL else cornerRadius = radius
        setColor(color)
        if (border > 0) setStroke(border, borderColor)
    }

    private fun label(ctx: Context, text: String, sizeSp: Float, color: Int, bold: Boolean = false): TextView = TextView(ctx).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        setTextColor(color)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    /** A colour setting as a colour: a theme token by its asset name (`accent-text` = `accentText`), or Brett's #rrggbb. */
    private fun color(t: AxfTheme, rel: String, def: String): Int {
        val v = look.color(rel, def)
        if (v.startsWith("#")) runCatching { return Color.parseColor(v) }
        val name = v.split('-').mapIndexed { i, w -> if (i == 0) w else w.replaceFirstChar { it.uppercase() } }.joinToString("")
        return (t.colors.get(name) ?: t.colors.get(def.split('-').mapIndexed { i, w -> if (i == 0) w else w.replaceFirstChar { it.uppercase() } }.joinToString("")) ?: t.colors.accent).toArgb()
    }

    private fun withAlpha(c: Int, a: Float): Int = Color.argb((Color.alpha(c) * a.coerceIn(0f, 1f)).toInt(), Color.red(c), Color.green(c), Color.blue(c))

    /** Animations on, unless switched off or the phone asks for less motion and the setting follows it. */
    private fun moving(ctx: Context): Boolean {
        if (!look.animations) return false
        if (!look.reduceMotion) return true
        val scale = runCatching { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) }.getOrDefault(1f)
        return scale > 0f
    }

    private fun duration(t: AxfTheme): Long = when (look.speed) { "slow" -> t.motion.slow; "fast" -> t.motion.fast; else -> t.motion.normal }.toLong()

    private fun landscape(ctx: Context): Boolean? =
        if (look.perOrientation) ctx.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE else null

    private fun screen(wm: WindowManager, ctx: Context): Pair<Int, Int> =
        if (Build.VERSION.SDK_INT >= 30) wm.currentWindowMetrics.bounds.let { it.width() to it.height() }
        else ctx.resources.displayMetrics.let { it.widthPixels to it.heightPixels }

    private fun gap(t: AxfTheme, ctx: Context): Int = when (look.margin) {
        "none" -> 0
        "medium" -> px(ctx, t.spacing.two.value)
        "large" -> px(ctx, t.spacing.four.value)
        else -> px(ctx, t.spacing.one.value)
    }

    /** The bubble's own width and height for the shape, size and anchor. */
    private fun faceSize(t: AxfTheme, ctx: Context): Pair<Int, Int> {
        val touch = px(ctx, t.spacing.touchTarget.value)
        val k = when (look.size) { "small" -> 0.75f; "large" -> 1.3f; "huge" -> 1.7f; else -> 1f }
        val base = (touch * k).toInt()
        val sideways = look.anchor == "top" || look.anchor == "bottom"
        return when (look.shape) {
            "bar" -> if (sideways) base * 5 / 2 to base / 2 else base / 2 to base * 2
            "pill" -> ViewGroup.LayoutParams.WRAP_CONTENT to base
            else -> if (look.showLabel) ViewGroup.LayoutParams.WRAP_CONTENT to base else base to base
        }
    }

    private fun iconRes(): Int = when (look.icon) {
        "bell" -> android.R.drawable.ic_popup_reminder
        "mic" -> android.R.drawable.ic_btn_speak_now
        "eye" -> android.R.drawable.ic_menu_view
        "play" -> android.R.drawable.ic_media_play
        "layers" -> android.R.drawable.ic_menu_agenda
        "list" -> android.R.drawable.ic_menu_more
        "star" -> android.R.drawable.btn_star_big_on
        "zap" -> android.R.drawable.ic_lock_idle_charging
        "circle" -> android.R.drawable.presence_invisible
        else -> android.R.drawable.ic_dialog_dialer
    }

    /** Where the bubble starts for its anchor (no place saved yet for it). */
    private fun anchored(t: AxfTheme, ctx: Context, wm: WindowManager, w: Int, h: Int): Pair<Int, Int> {
        val (sw, sh) = screen(wm, ctx)
        val g = gap(t, ctx)
        val top = topInset(wm) + g
        val touch = px(ctx, t.spacing.touchTarget.value)
        val left = g
        val right = sw - w - g
        val midX = (sw - w) / 2
        val bottom = sh - h - g - touch
        val midY = top + touch * 3
        return when (look.anchor) {
            "top-left" -> left to top
            "top" -> midX to top
            "top-right" -> right to top
            "left" -> left to midY
            "bottom-left" -> left to bottom
            "bottom" -> midX to bottom
            "bottom-right" -> right to bottom
            else -> right to midY
        }
    }

    private fun build(ctx: Context) {
        val wm = ctx.getSystemService(WindowManager::class.java) ?: return
        look = OverlayLook.read(ctx)
        val t = theme(ctx) ?: return
        theme = t
        if (lastAnchor != null && lastAnchor != look.anchor) OverlayMenuPrefs.clearPlace(ctx)
        lastAnchor = look.anchor
        val one = px(ctx, t.spacing.one.value)
        val half = px(ctx, t.spacing.half.value)
        val (fw, fh) = faceSize(t, ctx)
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.START }
        val host = object : LinearLayout(ctx) {
            /** A finger on the bubble or its menu: the window is never added again under it ([raiseNow] waits for the lift). */
            override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
                when (ev.actionMasked) {
                    MotionEvent.ACTION_DOWN -> touching = true
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        touching = false
                        if (raiseWaits) ui.post { raiseNow() } // after the tap itself has run
                    }
                }
                return super.dispatchTouchEvent(ev)
            }
        }.apply {
            // a tap anywhere else folds the menu (when that setting is on)
            setOnTouchListener { _, e ->
                if (e.actionMasked == MotionEvent.ACTION_OUTSIDE && expanded && look.closeOnOutsideTap) { expanded = false; redraw(animate = true) }
                false
            }
        }
        val b = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(half, 0, half, 0)
            contentDescription = "Phone Connect menu"
            filterTouchesWhenObscured = true
            isHapticFeedbackEnabled = look.haptics
        }
        val iconSize = if (look.shape == "bar") min(if (fw > 0) fw else fh, fh) * 3 / 4 else px(ctx, t.spacing.iconSize.value)
        val i = ImageView(ctx).apply { setImageResource(iconRes()); scaleType = ImageView.ScaleType.CENTER_INSIDE }
        b.addView(i, LinearLayout.LayoutParams(iconSize, iconSize))
        if (look.showLabel && look.shape != "bar") {
            b.addView(label(ctx, "Phone Connect", t.typography.labelLarge.fontSize.value, color(t, "icon", "accent-text"), bold = true).apply { maxLines = 1 },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = half })
        }
        val f = FrameLayout(ctx).apply { clipChildren = false; clipToPadding = false }
        f.addView(b, FrameLayout.LayoutParams(fw, fh))
        val d = View(ctx).apply { visibility = View.GONE }
        f.addView(d, FrameLayout.LayoutParams(one, one, Gravity.TOP or Gravity.START))
        val bd = label(ctx, "", t.typography.labelSmall.fontSize.value, color(t, "badgeText", "bg"), bold = true).apply {
            gravity = Gravity.CENTER; visibility = View.GONE; setPadding(half, 0, half, 0)
        }
        f.addView(bd, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END))
        val m = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        host.addView(f)
        host.addView(m)
        // measure once so the anchored place knows the face's real width (a pill or a label wraps its content)
        f.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
        bw = f.measuredWidth; bh = f.measuredHeight
        val (ax, ay) = anchored(t, ctx, wm, bw, bh)
        val land = landscape(ctx)
        bx = OverlayMenuPrefs.bubbleX(ctx, ax, land); by = OverlayMenuPrefs.bubbleY(ctx, ay, land)
        clamp(wm, ctx)
        lp.x = bx; lp.y = by
        touch(ctx, wm, host, b, lp)
        wm.addView(host, lp)
        root = host; params = lp; face = f; bubble = b; icon = i; dot = d; badge = bd; menu = m
        if (look.startAs == "expanded") expanded = true
        styleFace(ctx, t)
        idleSoon()
    }

    private fun clamp(wm: WindowManager, ctx: Context) {
        val (sw, sh) = screen(wm, ctx)
        bx = bx.coerceIn(0, (sw - bw).coerceAtLeast(0))
        by = by.coerceIn(0, (sh - bh).coerceAtLeast(0))
    }

    /** The face's look: background, border, shadow, opacity, the icon's colour. */
    private fun styleFace(ctx: Context, t: AxfTheme) {
        val b = bubble ?: return
        val f = face ?: return
        val bg = color(t, "background", "accent")
        val fg = color(t, "icon", "accent-text")
        val line = px(ctx, t.spacing.borderWidth.value).coerceAtLeast(1)
        val border = when (look.border) { "none" -> 0; "thick" -> line * 3; else -> line }
        val borderColor = color(t, "border", "border")
        val h = if (bh > 0) bh else px(ctx, t.spacing.touchTarget.value)
        val radius = when (look.rounding) {
            "square" -> 0f
            "soft" -> px(ctx, t.shapes.sm.value).toFloat()
            "round" -> px(ctx, t.shapes.lg.value).toFloat()
            else -> h / 2f
        }
        val oval = look.shape == "bubble" && look.rounding == "full" && !look.showLabel
        b.background = when (look.background) {
            "glass" -> box(withAlpha(bg, t.opacityGlass), radius, border, borderColor, oval)
            "outline" -> box(Color.TRANSPARENT, radius, border.coerceAtLeast(line * 2), bg, oval)
            "gradient" -> GradientDrawable(GradientDrawable.Orientation.TL_BR, intArrayOf(bg, t.colors.accentSoft.toArgb())).apply {
                if (oval) shape = GradientDrawable.OVAL else cornerRadius = radius
                if (border > 0) setStroke(border, borderColor)
            }
            else -> box(bg, radius, border, borderColor, oval)
        }
        icon?.imageTintList = ColorStateList.valueOf(if (look.background == "outline") bg else fg)
        f.elevation = when (look.shadow) { "none" -> 0f; "strong" -> px(ctx, t.elevation(4).value).toFloat(); else -> px(ctx, t.elevation(2).value).toFloat() }
        b.elevation = f.elevation
        f.alpha = look.opacity / 100f
        f.translationX = 0f
        drawDot(ctx, t)
        drawBadge(false)
    }

    /** The recording dot: shown while anything records (and the setting is on), pulsing when that is on. */
    private fun drawDot(ctx: Context, t: AxfTheme) {
        val d = dot ?: return
        val anyOn = OverlayMenu.all().any { OverlayMenuState.get(it.id).state == OverlayMenu.ON && it.id != OverlayMenu.MIC_MUTE }
        val show = look.recordingDot && anyOn
        if (!show) { d.visibility = View.GONE; pulse?.cancel(); pulse = null; d.alpha = 1f; return }
        val size = px(ctx, t.spacing.one.value) * 3 / 2
        d.layoutParams = (d.layoutParams as FrameLayout.LayoutParams).apply { width = size; height = size }
        d.background = box(color(t, "recordingDot", "danger"), 0f, px(ctx, t.spacing.borderWidth.value).coerceAtLeast(1), color(t, "background", "accent"), oval = true)
        d.elevation = (face?.elevation ?: 0f) + 1f
        d.visibility = View.VISIBLE
        if (look.recordingPulse && moving(ctx) && pulse == null) {
            pulse = ValueAnimator.ofFloat(1f, t.opacityMuted).apply {
                duration = t.motion.slow.toLong() * 2
                repeatMode = ValueAnimator.REVERSE; repeatCount = ValueAnimator.INFINITE
                addUpdateListener { d.alpha = it.animatedValue as Float }
                start()
            }
        } else if (!look.recordingPulse || !moving(ctx)) { pulse?.cancel(); pulse = null; d.alpha = 1f }
    }

    /** The badge: notifications not seen yet (when the notifications panel is on); a pulse on a new one. */
    private fun drawBadge(fresh: Boolean) {
        val ctx = app ?: return
        val t = theme ?: return
        val bd = badge ?: return
        val n = OverlayWebPanel.unseen
        if (n <= 0 || !look.showNotifications) { bd.visibility = View.GONE; return }
        bd.text = if (n > 99) "99+" else n.toString()
        bd.setTextColor(color(t, "badgeText", "bg"))
        val h = px(ctx, t.spacing.one.value) * 2
        bd.minWidth = h; bd.minHeight = h
        bd.background = box(color(t, "badge", "danger"), h / 2f)
        bd.elevation = (face?.elevation ?: 0f) + 1f
        bd.visibility = View.VISIBLE
        if (fresh && look.badgePulse && moving(ctx)) {
            bd.animate().cancel()
            bd.scaleX = 1f; bd.scaleY = 1f
            bd.animate().scaleX(1.4f).scaleY(1.4f).setDuration(duration(t) / 2).withEndAction {
                bd.animate().scaleX(1f).scaleY(1f).setDuration(duration(t) / 2).start()
            }.start()
        }
    }

    /** Tap, long press and drag on the face, as the behavior and position settings say. */
    private fun touch(ctx: Context, wm: WindowManager, host: View, b: View, lp: WindowManager.LayoutParams) {
        val slop = ViewConfiguration.get(ctx).scaledTouchSlop
        var downX = 0f
        var downY = 0f
        var startX = 0
        var startY = 0
        var dragging = false
        var longDone = false
        val long = Runnable {
            longDone = true
            if (look.haptics) b.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            act(ctx, look.longPressAction)
        }
        b.setOnTouchListener { v, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = e.rawX; downY = e.rawY; startX = bx; startY = by; dragging = false; longDone = false
                    wake()
                    if (look.longPressAction != "none") ui.postDelayed(long, look.longPressMs.toLong())
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.rawX - downX
                    val dy = e.rawY - downY
                    if (!dragging && look.drag && !longDone && (abs(dx) > slop || abs(dy) > slop)) { dragging = true; ui.removeCallbacks(long) }
                    if (dragging) {
                        bx = (startX + dx).toInt(); by = (startY + dy).toInt()
                        clamp(wm, ctx)
                        if (!expanded) { lp.gravity = Gravity.TOP or Gravity.START; lp.x = bx; lp.y = by; runCatching { wm.updateViewLayout(host, lp) } }
                    }
                }
                MotionEvent.ACTION_UP -> {
                    ui.removeCallbacks(long)
                    when {
                        dragging -> landed(ctx, wm, host, lp)
                        longDone -> Unit
                        else -> {
                            v.performClick()
                            if (look.haptics) b.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                            act(ctx, look.tapAction)
                        }
                    }
                    idleSoon()
                }
                MotionEvent.ACTION_CANCEL -> { ui.removeCallbacks(long); idleSoon() }
            }
            true
        }
    }

    /** What a tap or a long press does: the menu, the notifications (the menu with its panel), mute the mic, the settings. */
    private fun act(ctx: Context, what: String) {
        when (what) {
            // the notifications sit at the top of the drop-down, so both open (or fold) the same drop-down
            "menu", "notifications" -> { expanded = !expanded; redraw(animate = true) }
            "mute-mic" -> OverlayMenu.item(OverlayMenu.MIC_MUTE)?.let { OverlayIntents.fire(ctx, it, OverlayMenu.Verb.TOGGLE, "overlay") }
            "settings" -> openSettings(ctx)
        }
    }

    /** The console's Phone Connect settings (where the Overlay settings live), in the AXF Console app or the browser. */
    private fun openSettings(ctx: Context) {
        val origin = runCatching { PhoneStore(ctx).origin }.getOrNull()?.trimEnd('/') ?: return
        val url = "$origin/?axf-open=" + android.net.Uri.encode(SETTINGS_ADDRESS, ":/=.,_-")
        Thread {
            val r = runCatching { ConsoleOverlay.open(ctx, url, "overlay") }.getOrNull()
            if (r?.json == null) runCatching { ConsoleOverlay.launch(ctx, url) }
        }.apply { isDaemon = true }.start()
    }
    private const val SETTINGS_ADDRESS = "view:settings/tab:settings.tabs=plugins/subtab:settings.subtabs=phone-connect"

    /** After a drag: snap to the nearer side edge (with the landing bounce when on), and keep the place. */
    private fun landed(ctx: Context, wm: WindowManager, host: View, lp: WindowManager.LayoutParams) {
        val t = theme ?: return
        val land = landscape(ctx)
        val (sw, _) = screen(wm, ctx)
        val target = if (look.snap) { val g = gap(t, ctx); if (bx + bw / 2 < sw / 2) g else sw - bw - g } else bx
        val from = bx
        bx = target.coerceAtLeast(0)
        if (bx != from && moving(ctx)) {
            ValueAnimator.ofInt(from, bx).apply {
                duration = duration(t)
                interpolator = if (look.bounce) OvershootInterpolator() else DecelerateInterpolator()
                addUpdateListener { a -> if (!expanded && root != null) { lp.x = a.animatedValue as Int; runCatching { wm.updateViewLayout(host, lp) } } }
                start()
            }
        } else if (!expanded) { lp.x = bx; runCatching { wm.updateViewLayout(host, lp) } }
        OverlayMenuPrefs.saveBubbleX(ctx, bx, land)
        OverlayMenuPrefs.saveBubbleY(ctx, by, land)
        if (expanded) redraw(animate = false)
        clearOfToolbar(ctx) // dropped on the console's floating toolbar: it settles beside it
    }

    /** Idle: fade it or tuck it toward its edge after the idle time, unless its menu is down. */
    private fun idleSoon() {
        ui.removeCallbacks(idle)
        if (look.autoHide != "off") ui.postDelayed(idle, look.idleAfterMs)
    }

    private fun goIdle() {
        val f = face ?: return
        val ctx = app ?: return
        val t = theme ?: return
        if (expanded || look.autoHide == "off") return
        val wm = ctx.getSystemService(WindowManager::class.java) ?: return
        val (sw, _) = screen(wm, ctx)
        val alpha = look.idleOpacity / 100f
        val shift = if (look.autoHide == "hide") (if (bx + bw / 2 < sw / 2) -bw else bw) * 0.6f else 0f
        if (moving(ctx)) f.animate().alpha(alpha).translationX(shift).setDuration(duration(t)).start() else { f.alpha = alpha; f.translationX = shift }
    }

    private fun wake() {
        val f = face ?: return
        ui.removeCallbacks(idle)
        f.animate().cancel()
        f.alpha = look.opacity / 100f
        f.translationX = 0f
    }

    private fun stateText(id: String, state: String): String = when (state) {
        OverlayMenu.ON -> if (id == OverlayMenu.MIC_MUTE) "Muted" else "On"
        OverlayMenu.STARTING -> "Starting…"
        OverlayMenu.ERROR -> "Error"
        OverlayMenu.UNAVAILABLE -> "Unavailable"
        else -> if (id == OverlayMenu.MIC_MUTE) "Live" else "Off"
    }

    /** Which side the drop-down opens on, from the setting (auto: below in the top half of the screen, else above). */
    private fun side(wm: WindowManager, ctx: Context): String {
        val s = look.menuSide
        if (s != "auto") return s
        val (_, sh) = screen(wm, ctx)
        return if (by + bh / 2 < sh / 2) "below" else "above"
    }

    /**
     * Lays the window out for the menu's side: the window grows away from the bubble (down for below, up for above,
     * sideways for left and right), so the bubble itself stays where it is.
     */
    private fun arrange(ctx: Context, wm: WindowManager, host: LinearLayout, f: View, m: View, lp: WindowManager.LayoutParams, t: AxfTheme) {
        val (sw, sh) = screen(wm, ctx)
        val gapPx = px(ctx, t.spacing.half.value)
        val rightHalf = bx + bw / 2 >= sw / 2
        host.removeAllViews()
        if (!expanded) {
            host.orientation = LinearLayout.VERTICAL
            host.addView(f); host.addView(m)
            lp.gravity = Gravity.TOP or Gravity.START; lp.x = bx; lp.y = by
            return
        }
        when (val s = side(wm, ctx)) {
            "left", "right" -> {
                host.orientation = LinearLayout.HORIZONTAL
                host.gravity = Gravity.TOP
                if (s == "left") { host.addView(m); host.addView(f) } else { host.addView(f); host.addView(m) }
                (m.layoutParams as? LinearLayout.LayoutParams)?.apply { topMargin = 0; bottomMargin = 0; marginStart = if (s == "right") gapPx else 0; marginEnd = if (s == "left") gapPx else 0 }
                lp.gravity = Gravity.TOP or if (s == "left") Gravity.END else Gravity.START
                lp.x = if (s == "left") sw - (bx + bw) else bx
                lp.y = by
            }
            else -> {
                host.orientation = LinearLayout.VERTICAL
                host.gravity = if (rightHalf) Gravity.END else Gravity.START
                if (s == "above") { host.addView(m); host.addView(f) } else { host.addView(f); host.addView(m) }
                (m.layoutParams as? LinearLayout.LayoutParams)?.apply { marginStart = 0; marginEnd = 0; topMargin = if (s == "below") gapPx else 0; bottomMargin = if (s == "above") gapPx else 0 }
                lp.gravity = (if (s == "above") Gravity.BOTTOM else Gravity.TOP) or (if (rightHalf) Gravity.END else Gravity.START)
                lp.x = if (rightHalf) sw - (bx + bw) else bx
                lp.y = if (s == "above") sh - (by + bh) else by
            }
        }
    }

    /** Draws the face's state (dot, badge) and the drop-down in the menu settings' look, then places the window. */
    private fun redraw(animate: Boolean) {
        val ctx = app ?: return
        val host = root ?: return
        val t = theme ?: return
        val f = face ?: return
        val m = menu ?: return
        val lp = params ?: return
        val wm = ctx.getSystemService(WindowManager::class.java) ?: return
        drawDot(ctx, t)
        drawBadge(false)
        if (!expanded) {
            val wasOpen = m.visibility == View.VISIBLE
            val done = {
                m.removeAllViews(); m.visibility = View.GONE
                arrange(ctx, wm, host, f, m, lp, t)
                runCatching { wm.updateViewLayout(host, lp) }
            }
            if (wasOpen && animate && moving(ctx) && look.close != "none") move(m, look.close, t, out = true) { done() } else done()
            idleSoon()
            return
        }
        wake()
        m.removeAllViews()
        m.visibility = View.VISIBLE
        val one = px(ctx, t.spacing.one.value)
        val two = px(ctx, t.spacing.two.value)
        val touch = px(ctx, t.spacing.touchTarget.value)
        val iconPx = px(ctx, t.spacing.iconSize.value)
        val line = px(ctx, t.spacing.borderWidth.value).coerceAtLeast(1)
        val menuBg = color(t, "menuBackground", "surface")
        val menuText = color(t, "menuText", "text")
        val menuMuted = color(t, "menuMuted", "muted")
        val menuLine = color(t, "menuBorder", "border")
        val accent = color(t, "accent", "accent")
        m.background = box(menuBg, px(ctx, t.shapes.lg.value).toFloat(), line, menuLine)
        m.elevation = px(ctx, t.elevation(3).value).toFloat()
        m.setPadding(one, one, one, one)
        val (sw, _) = screen(wm, ctx)
        val width = when (look.menuWidth) { "compact" -> sw * 11 / 20; "wide" -> sw * 9 / 10; "full" -> sw - two; else -> sw * 3 / 4 }
        val (rowMin, padV) = when (look.menuDensity) {
            "compact" -> px(ctx, t.spacing.controlHeight.value) to one / 4
            "roomy" -> touch * 4 / 3 to one
            else -> touch to one / 2
        }
        // the console's overlay pieces (notifications, approvals, vetoes) in a web panel above the rows; none when unpaired or switched off
        if (look.showNotifications) OverlayWebPanel.attach(ctx, m, width) else OverlayWebPanel.fold()
        for (item in OverlayMenuPrefs.shownItems(ctx)) {
            val s = OverlayMenuState.get(item.id)
            val (chipBg, chipFg) = when (s.state) {
                OverlayMenu.ON -> accent to t.colors.accentText.toArgb()
                OverlayMenu.STARTING -> t.colors.warningSoft.toArgb() to menuText
                OverlayMenu.ERROR -> t.colors.dangerSoft.toArgb() to menuText
                OverlayMenu.UNAVAILABLE -> t.colors.surface3.toArgb() to menuMuted
                else -> t.colors.surface2.toArgb() to menuText
            }
            val words = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                addView(label(ctx, item.label, t.typography.labelLarge.fontSize.value, menuText, bold = true))
                val why = s.reason ?: s.file
                if (!why.isNullOrEmpty() && s.state != OverlayMenu.OFF) addView(label(ctx, why, t.typography.bodySmall.fontSize.value, menuMuted).apply {
                    maxLines = 3; ellipsize = TextUtils.TruncateAt.END
                })
            }
            val row = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = rowMin
                setPadding(one, padV, one, padV)
                background = box(menuBg, px(ctx, t.shapes.md.value).toFloat())
                isClickable = true
                isHapticFeedbackEnabled = look.haptics
                filterTouchesWhenObscured = true // a tap through another app's window never starts a recorder
                contentDescription = "${item.label}: ${stateText(item.id, s.state)}"
                setOnClickListener { v ->
                    if (look.haptics) v.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                    OverlayIntents.fire(ctx, item, OverlayMenu.Verb.TOGGLE, "overlay")
                }
                addView(ImageView(ctx).apply {
                    setImageResource(item.icon)
                    imageTintList = ColorStateList.valueOf(if (s.state == OverlayMenu.ON) accent else menuText)
                }, LinearLayout.LayoutParams(iconPx, iconPx).apply { marginEnd = one })
                addView(words, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
                addView(label(ctx, stateText(item.id, s.state), t.typography.labelMedium.fontSize.value, chipFg, bold = true).apply {
                    background = box(chipBg, px(ctx, t.shapes.sm.value).toFloat())
                    setPadding(one, one / 2, one, one / 2)
                }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = one })
            }
            m.addView(row, LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT))
            m.addView(View(ctx).apply { setBackgroundColor(menuLine) }, LinearLayout.LayoutParams(width, line))
        }
        // hides the bubble only, until the link comes up again or the console shows it; nothing that is recording stops
        m.addView(label(ctx, "Hide bubble", t.typography.labelMedium.fontSize.value, color(t, "buttonText", "accent-text"), bold = true).apply {
            gravity = Gravity.CENTER
            minHeight = rowMin
            setPadding(two, 0, two, 0)
            background = box(color(t, "button", "accent"), px(ctx, t.shapes.md.value).toFloat())
            setOnClickListener { hiddenByBrett = true; remove() }
        }, LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = one })
        arrange(ctx, wm, host, f, m, lp, t)
        runCatching { wm.updateViewLayout(host, lp) }
        if (animate && moving(ctx) && look.open != "none") move(m, look.open, t, out = false) {}
    }

    /** One opening or closing move on the drop-down: slide, fade, scale or bounce. */
    private fun move(v: View, how: String, t: AxfTheme, out: Boolean, then: () -> Unit) {
        val ms = duration(t)
        val shift = (v.height.takeIf { it > 0 } ?: (bh * 2)) / 4f
        v.animate().cancel()
        val a = v.animate().setDuration(ms)
        if (!out) {
            v.alpha = 0f
            when (how) {
                "slide" -> { v.translationY = -shift; a.translationY(0f) }
                "scale" -> { v.scaleX = 0.85f; v.scaleY = 0.85f; a.scaleX(1f).scaleY(1f) }
                "bounce" -> { v.scaleX = 0.7f; v.scaleY = 0.7f; a.scaleX(1f).scaleY(1f).setInterpolator(OvershootInterpolator()) }
            }
            a.alpha(1f)
            if (how != "bounce") a.setInterpolator(DecelerateInterpolator())
        } else {
            when (how) {
                "slide" -> a.translationY(-shift)
                "scale", "bounce" -> a.scaleX(0.85f).scaleY(0.85f)
            }
            a.alpha(0f).setInterpolator(AccelerateInterpolator())
        }
        a.withEndAction { v.alpha = 1f; v.translationY = 0f; v.scaleX = 1f; v.scaleY = 1f; then() }.start()
    }

    private fun remove() {
        val host = root ?: return
        ui.removeCallbacks(idle)
        pulse?.cancel(); pulse = null
        runCatching { host.context.getSystemService(WindowManager::class.java)?.removeView(host) }
        root = null; params = null; face = null; bubble = null; icon = null; dot = null; badge = null; menu = null; expanded = false
        touching = false; raiseWaits = false // a window taken away under a finger never sees the lift
        OverlayWebPanel.release()
    }

    /** The status bar / cutout height, so the bubble starts below them. */
    private fun topInset(wm: WindowManager): Int =
        if (Build.VERSION.SDK_INT >= 30) wm.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.statusBars() or WindowInsets.Type.displayCutout()).top
        else 0
}
