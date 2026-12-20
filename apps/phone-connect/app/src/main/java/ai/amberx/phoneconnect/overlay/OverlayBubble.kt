package ai.amberx.phoneconnect.overlay

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.compose.ui.graphics.toArgb
import ai.amberx.axf.platform.AxfApplication
import ai.amberx.axf.ui.theme.AxfTheme
import ai.amberx.phoneconnect.overlaymenu.OverlayIntents
import ai.amberx.phoneconnect.overlaymenu.OverlayMenu
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuPrefs
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuState
import ai.amberx.phoneconnect.overlaymenu.OverlayWebPanel
import kotlin.math.abs

/**
 * The Phone Connect bubble: a small round button at the screen's edge while the link to the console is up. A press
 * drops down the overlay menu (overlay-menu@1): one row per shown item, in the order from
 * [OverlayMenuPrefs.KEY_ITEMS], each with its icon, label and live state; a tap on a row fires that item's
 * `…_TOGGLE` intent ([OverlayIntents]). Drag the bubble up or down to move it; a tap outside folds the menu.
 *
 * Needs "display over other apps" (the same permission the approval card uses). Android never draws it over the lock
 * screen. A plain View window (no Compose host in a service); every colour, size, radius and border is read from the
 * compiled theme tokens ([AxfTheme]), so it follows the app's look.
 *
 * While the bubble is on screen Android also lets the app start the recorders' foreground services from the
 * background (the visible-overlay exemption), so console commands can start them.
 */
object OverlayBubble {
    private val ui = Handler(Looper.getMainLooper())
    private var app: Context? = null
    private var root: LinearLayout? = null
    private var params: WindowManager.LayoutParams? = null
    private var bubble: ImageView? = null
    private var menu: LinearLayout? = null
    private var expanded = false
    /** Brett hid the bubble from its menu: it stays away until the link comes up again or the app restarts. */
    @Volatile private var hiddenByBrett = false
    @Volatile private var listening = false

    fun allowed(ctx: Context): Boolean = Settings.canDrawOverlays(ctx)

    val showing: Boolean get() = root != null

    private fun theme(ctx: Context): AxfTheme? =
        runCatching { AxfTheme.from((ctx.applicationContext as AxfApplication).kernel.runtime.compiled.value.theme) }.getOrNull()

    /** Puts the bubble on screen (folded). False when it can't be shown: no permission, switched off, or no theme yet. */
    fun show(ctx: Context): Boolean = place(ctx, expand = false, byCommand = false)

    /** Puts the bubble on screen with its menu dropped down (overlay.menu.open). */
    fun open(ctx: Context): Boolean = place(ctx, expand = true, byCommand = true)

    /** The link came up again: a bubble Brett hid from its menu may come back. */
    fun allowAgain() { hiddenByBrett = false }

    fun hide() { ui.post { remove() } }

    private fun place(ctx: Context, expand: Boolean, byCommand: Boolean): Boolean {
        val a = ctx.applicationContext
        if (!allowed(a)) return false
        if (!byCommand && (hiddenByBrett || !OverlayMenuPrefs.bubbleOn(a))) return false
        if (theme(a) == null) return false
        if (byCommand) hiddenByBrett = false
        app = a
        if (!listening) {
            listening = true
            OverlayMenuState.listen { _, _ -> ui.post { redraw() } }
        }
        ui.post {
            runCatching {
                if (root == null) build(a)
                if (expand) { expanded = true }
                redraw()
            }
        }
        return true
    }

    private fun px(ctx: Context, dp: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, dp, ctx.resources.displayMetrics).toInt()

    private fun box(color: Int, radius: Int, border: Int = 0, borderColor: Int = 0, oval: Boolean = false): GradientDrawable = GradientDrawable().apply {
        if (oval) shape = GradientDrawable.OVAL else cornerRadius = radius.toFloat()
        setColor(color)
        if (border > 0) setStroke(border, borderColor)
    }

    private fun label(ctx: Context, text: String, sizeSp: Float, color: Int, bold: Boolean = false): TextView = TextView(ctx).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        setTextColor(color)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun build(ctx: Context) {
        val wm = ctx.getSystemService(WindowManager::class.java) ?: return
        val t = theme(ctx) ?: return
        val one = px(ctx, t.spacing.one.value)
        val touch = px(ctx, t.spacing.touchTarget.value)
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = one
            y = OverlayMenuPrefs.bubbleY(ctx, topInset(wm) + touch * 3)
        }
        val host = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.END
            // a tap anywhere else folds the menu
            setOnTouchListener { _, e -> if (e.actionMasked == MotionEvent.ACTION_OUTSIDE && expanded) { expanded = false; redraw() }; false }
        }
        val b = ImageView(ctx).apply {
            setImageResource(android.R.drawable.ic_menu_more)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            val pad = px(ctx, t.spacing.half.value)
            setPadding(pad, pad, pad, pad)
            contentDescription = "Phone Connect menu"
            filterTouchesWhenObscured = true
        }
        host.addView(b, LinearLayout.LayoutParams(touch, touch))
        val m = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        host.addView(m, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = one / 2 })
        drag(ctx, wm, host, b, lp)
        wm.addView(host, lp)
        root = host; params = lp; bubble = b; menu = m
    }

    /** Drag moves the bubble up and down; a press without a drag drops the menu down or folds it. */
    private fun drag(ctx: Context, wm: WindowManager, host: View, b: View, lp: WindowManager.LayoutParams) {
        val slop = ViewConfiguration.get(ctx).scaledTouchSlop
        var downY = 0f
        var startY = 0
        var dragging = false
        b.setOnTouchListener { v, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { downY = e.rawY; startY = lp.y; dragging = false }
                MotionEvent.ACTION_MOVE -> {
                    val dy = e.rawY - downY
                    if (!dragging && abs(dy) > slop) dragging = true
                    if (dragging) { lp.y = (startY + dy).toInt().coerceAtLeast(0); runCatching { wm.updateViewLayout(host, lp) } }
                }
                MotionEvent.ACTION_UP -> if (dragging) OverlayMenuPrefs.saveBubbleY(ctx, lp.y) else { v.performClick(); expanded = !expanded; redraw() }
            }
            true
        }
    }

    private fun stateText(id: String, state: String): String = when (state) {
        OverlayMenu.ON -> if (id == OverlayMenu.MIC_MUTE) "Muted" else "On"
        OverlayMenu.STARTING -> "Starting…"
        OverlayMenu.ERROR -> "Error"
        OverlayMenu.UNAVAILABLE -> "Unavailable"
        else -> if (id == OverlayMenu.MIC_MUTE) "Live" else "Off"
    }

    /** Redraws the bubble ring (anything on shows a danger-coloured ring: Brett can see a recorder is running) and the menu. */
    private fun redraw() {
        val ctx = app ?: return
        val host = root ?: return
        val t = theme(ctx) ?: return
        val b = bubble ?: return
        val m = menu ?: return
        val border = px(ctx, t.spacing.borderWidth.value).coerceAtLeast(1)
        val anyOn = OverlayMenu.all().any { OverlayMenuState.get(it.id).state == OverlayMenu.ON }
        b.background = box(t.colors.accent.toArgb(), 0, if (anyOn) border * 3 else border, if (anyOn) t.colors.danger.toArgb() else t.colors.border.toArgb(), oval = true)
        b.imageTintList = ColorStateList.valueOf(t.colors.accentText.toArgb())
        b.elevation = px(ctx, t.elevation(3).value).toFloat()
        m.removeAllViews()
        if (!expanded) { m.visibility = View.GONE; host.requestLayout(); return }
        m.visibility = View.VISIBLE
        val one = px(ctx, t.spacing.one.value)
        val two = px(ctx, t.spacing.two.value)
        val touch = px(ctx, t.spacing.touchTarget.value)
        val icon = px(ctx, t.spacing.iconSize.value)
        m.background = box(t.colors.surface.toArgb(), px(ctx, t.shapes.lg.value), border, t.colors.border.toArgb())
        m.elevation = px(ctx, t.elevation(3).value).toFloat()
        m.setPadding(one, one, one, one)
        val width = (ctx.resources.displayMetrics.widthPixels * 3) / 4
        // the console's overlay pieces (notifications, approvals, vetoes) in a web panel above the rows; none when unpaired
        OverlayWebPanel.attach(ctx, m, width)
        for (item in OverlayMenuPrefs.shownItems(ctx)) {
            val s = OverlayMenuState.get(item.id)
            val (chipBg, chipFg) = when (s.state) {
                OverlayMenu.ON -> t.colors.danger to t.colors.onDanger
                OverlayMenu.STARTING -> t.colors.warningSoft to t.colors.text
                OverlayMenu.ERROR -> t.colors.dangerSoft to t.colors.text
                OverlayMenu.UNAVAILABLE -> t.colors.surface3 to t.colors.muted
                else -> t.colors.surface2 to t.colors.text
            }
            val words = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                addView(label(ctx, item.label, t.typography.labelLarge.fontSize.value, t.colors.text.toArgb(), bold = true))
                val why = s.reason ?: s.file
                if (!why.isNullOrEmpty() && s.state != OverlayMenu.OFF) addView(label(ctx, why, t.typography.bodySmall.fontSize.value, t.colors.muted.toArgb()).apply {
                    maxLines = 3; ellipsize = TextUtils.TruncateAt.END
                })
            }
            val row = LinearLayout(ctx).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = touch
                setPadding(one, one / 2, one, one / 2)
                background = box(t.colors.surface.toArgb(), px(ctx, t.shapes.md.value))
                isClickable = true
                filterTouchesWhenObscured = true // a tap through another app's window never starts a recorder
                contentDescription = "${item.label}: ${stateText(item.id, s.state)}"
                setOnClickListener { OverlayIntents.fire(ctx, item, OverlayMenu.Verb.TOGGLE, "overlay") }
                addView(ImageView(ctx).apply {
                    setImageResource(item.icon)
                    imageTintList = ColorStateList.valueOf(t.colors.text.toArgb())
                }, LinearLayout.LayoutParams(icon, icon).apply { marginEnd = one })
                addView(words, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
                addView(label(ctx, stateText(item.id, s.state), t.typography.labelMedium.fontSize.value, chipFg.toArgb(), bold = true).apply {
                    background = box(chipBg.toArgb(), px(ctx, t.shapes.sm.value))
                    setPadding(one, one / 2, one, one / 2)
                }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = one })
            }
            m.addView(row, LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        // hides the bubble only, until the link comes up again; nothing that is recording stops
        m.addView(label(ctx, "Hide bubble", t.typography.labelMedium.fontSize.value, t.colors.muted.toArgb()).apply {
            gravity = Gravity.CENTER
            minHeight = touch
            setPadding(two, 0, two, 0)
            setOnClickListener { hiddenByBrett = true; remove() }
        }, LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT))
        host.requestLayout()
    }

    private fun remove() {
        val host = root ?: return
        runCatching { host.context.getSystemService(WindowManager::class.java)?.removeView(host) }
        root = null; params = null; bubble = null; menu = null; expanded = false
        OverlayWebPanel.release()
    }

    /** The status bar / cutout height, so the bubble starts below them. */
    private fun topInset(wm: WindowManager): Int =
        if (Build.VERSION.SDK_INT >= 30) wm.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.statusBars() or WindowInsets.Type.displayCutout()).top
        else 0
}
