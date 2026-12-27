package ai.amberx.axf.ui.components

import ai.amberx.axf.kernel.dropdown.DropdownRules
import ai.amberx.axf.ui.theme.AxfTheme
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.compose.ui.graphics.toArgb

/**
 * The framework's drop-down as a plain Android View (dropdown@1), for windows drawn without Compose, such as an overlay
 * window over other apps, where a PopupWindow or Compose's DropdownMenu (a window of its own) fails. Same rules as
 * [AxfDropdown] (the kernel's `DropdownRules`, one shared fixture with the web): one choice or many, search in long
 * lists, groups, disabled choices, a None choice, loading and empty states. The list opens in place under the field,
 * inside the window it is in (it pushes what is below down, and scrolls inside itself when it is long). Back and a second
 * press on the field close it; TalkBack hears a drop-down list with its label, open or closed, and each choice's place.
 * Colours, sizes and shapes are the theme's (`AxfTheme`, the same tokens Compose reads).
 *
 *   val dd = AxfDropdownView(context, theme, label = "Size", options = listOf(OptionInput("s", "Small")), value = "s") { v -> … }
 *   dd.say("small")   // voice: what was said, or the error in plain words
 */
@SuppressLint("ViewConstructor")
public class AxfDropdownView(
    context: Context,
    private val theme: AxfTheme,
    private var label: String = "",
    options: List<DropdownRules.OptionInput> = emptyList(),
    value: String = "",
    private val multiple: Boolean = false,
    private val none: String? = null,
    private val placeholder: String? = null,
    private val onChange: (List<String>) -> Unit = {},
) : LinearLayout(context) {

    private var opts: List<DropdownRules.Option> = DropdownRules.normalize(options, none)
    private var chosen: List<String> = if (multiple) value.split(',').filter { it.isNotEmpty() } else listOf(value)
    private var open = false
    private var query = ""
    public var loading: Boolean = false
        set(v) { field = v; paint() }
    public var emptyWords: String? = null

    private val dp = resources.displayMetrics.density
    private fun px(d: androidx.compose.ui.unit.Dp): Int = (d.value * dp).toInt()
    private val c get() = theme.colors

    private val fieldView = TextView(context)
    private val list = LinearLayout(context).apply { orientation = VERTICAL }
    private val scroll = ScrollView(context).apply { addView(list) }
    private val search = EditText(context)

    init {
        orientation = VERTICAL
        fieldView.apply {
            isFocusable = true
            isClickable = true
            gravity = Gravity.CENTER_VERTICAL
            minHeight = maxOf(px(theme.spacing.controlHeight), px(theme.spacing.touchTarget))
            setPadding(px(theme.spacing.x(1.25)), px(theme.spacing.one), px(theme.spacing.x(1.25)), px(theme.spacing.one))
            setSingleLine(true)
            ellipsize = TextUtils.TruncateAt.END
            setTextSize(TypedValue.COMPLEX_UNIT_SP, theme.typography.bodyMedium.fontSize.value)
            setOnClickListener { if (open) close() else openList() }
            setOnKeyListener { _, code, e -> if (open && code == KeyEvent.KEYCODE_BACK && e.action == KeyEvent.ACTION_UP) { close(); true } else open && code == KeyEvent.KEYCODE_BACK }
            accessibilityDelegate = object : View.AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = "android.widget.Spinner"
                    info.addAction(if (open) AccessibilityNodeInfo.AccessibilityAction.ACTION_COLLAPSE else AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND)
                    if (android.os.Build.VERSION.SDK_INT >= 30) info.stateDescription = if (open) "Expanded" else "Collapsed"
                }
                override fun performAccessibilityAction(host: View, action: Int, args: android.os.Bundle?): Boolean = when (action) {
                    AccessibilityNodeInfo.ACTION_EXPAND -> { openList(); true }
                    AccessibilityNodeInfo.ACTION_COLLAPSE -> { close(); true }
                    else -> super.performAccessibilityAction(host, action, args)
                }
            }
        }
        search.apply {
            hint = DropdownRules.WORDS.getValue("search")
            setSingleLine(true)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, theme.typography.bodyMedium.fontSize.value)
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
                override fun afterTextChanged(s: Editable?) { query = s?.toString() ?: ""; drawList() }
            })
        }
        addView(fieldView, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        paint()
    }

    /** The value now (many choices: the values). */
    public fun values(): List<String> = chosen.toList()

    /** New choices (and, when given, a new value), as the host's data changes. */
    public fun setOptions(options: List<DropdownRules.OptionInput>, value: String? = null) {
        opts = DropdownRules.normalize(options, none)
        if (value != null) chosen = if (multiple) value.split(',').filter { it.isNotEmpty() } else listOf(value)
        paint()
        if (open) drawList()
    }

    /** Set it by voice: what was said; answers the value picked or the error in plain words. */
    public fun say(spoken: String): DropdownRules.Voice {
        val r = DropdownRules.voicePick(opts, spoken)
        if (r.error != null || r.value == null) return r
        val i = opts.indexOfFirst { it.value == r.value }
        if (i >= 0) pick(i) else if (r.clear) { chosen = emptyList(); paint(); onChange(chosen) }
        return r
    }

    public fun openList() {
        if (open || !isEnabled) return
        open = true
        query = ""
        search.setText("")
        if (DropdownRules.wantsSearch(opts.size)) addView(search, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(theme.spacing.half) })
        // a long list scrolls inside itself, at most about eight rows tall
        val rowPx = maxOf(px(theme.spacing.rowHeight), px(theme.spacing.touchTarget))
        addView(scroll, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, if (opts.size > DropdownRules.Defaults.PAGE) rowPx * DropdownRules.Defaults.PAGE else ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(theme.spacing.half) })
        scroll.background = box(c.surface.toArgb(), c.border.toArgb(), theme.shapes.md.value)
        drawList()
        paint()
        fieldView.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED)
    }

    public fun close() {
        if (!open) return
        open = false
        removeView(search)
        removeView(scroll)
        paint()
        fieldView.requestFocus()
    }

    override fun setEnabled(enabled: Boolean) { super.setEnabled(enabled); fieldView.isEnabled = enabled; if (!enabled) close(); paint() }

    private fun box(fill: Int, stroke: Int, radiusDp: Float): GradientDrawable = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = radiusDp * dp
        setStroke(maxOf(1, px(theme.spacing.borderWidth)), stroke)
    }

    private fun paint() {
        val words = if (loading && opts.isEmpty()) DropdownRules.Summary(DropdownRules.WORDS.getValue("loading"), true)
            else if (multiple) DropdownRules.summaryMany(opts, chosen, placeholder) else DropdownRules.summarySingle(opts, chosen.firstOrNull() ?: "", placeholder)
        fieldView.text = words.text
        fieldView.setTextColor((if (words.empty) c.placeholder else c.text).toArgb())
        fieldView.background = box(c.bg.toArgb(), (if (open) c.accent else c.border).toArgb(), theme.shapes.sm.value)
        fieldView.alpha = if (isEnabled) 1f else theme.opacityDisabled
        fieldView.contentDescription = listOf(label, words.text).filter { it.isNotEmpty() }.joinToString(": ")
    }

    private fun pick(index: Int) {
        if (multiple) {
            val r = DropdownRules.pickMany(opts, chosen, index)
            if (r.changed) { chosen = r.value; onChange(chosen) }
            drawList()
        } else {
            val r = DropdownRules.pickSingle(opts, chosen.firstOrNull() ?: "", index)
            if (r.changed) { chosen = listOf(r.single ?: ""); onChange(chosen) }
            if (r.close) close()
        }
        paint()
    }

    private fun drawList() {
        list.removeAllViews()
        val rows = DropdownRules.rows(opts, query)
        val shown = DropdownRules.shown(rows)
        val pad = px(theme.spacing.one)
        fun state(text: String) = list.addView(TextView(context).apply { this.text = text; setTextColor(c.muted.toArgb()); setPadding(pad, pad, pad, pad); setTextSize(TypedValue.COMPLEX_UNIT_SP, theme.typography.bodyMedium.fontSize.value) })
        if (loading && opts.isEmpty()) { state(DropdownRules.WORDS.getValue("loading")); return }
        if (shown.isEmpty()) { state(if (opts.isEmpty()) emptyWords ?: DropdownRules.WORDS.getValue("empty") else "${DropdownRules.WORDS.getValue("noMatch")} \"$query\""); return }
        for (r in rows) when (r) {
            is DropdownRules.Row.Group -> list.addView(TextView(context).apply {
                text = r.label.uppercase()
                setTextColor(c.muted.toArgb())
                setTypeface(typeface, Typeface.BOLD)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, theme.typography.bodySmall.fontSize.value)
                setPadding(pad, pad / 2, pad, pad / 2)
                if (android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
            })
            is DropdownRules.Row.Item -> {
                val o = opts[r.index]
                val on = o.value in chosen && !(multiple && o.none)
                list.addView(TextView(context).apply {
                    text = if (o.hint.isNotEmpty()) "${o.label}\n${o.hint}" else o.label
                    minHeight = maxOf(px(theme.spacing.rowHeight), px(theme.spacing.touchTarget))
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(pad, pad / 2, pad, pad / 2)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, theme.typography.bodyMedium.fontSize.value)
                    setTextColor((if (o.none) c.muted else if (on) c.accent else c.text).toArgb())
                    if (on) { setTypeface(typeface, Typeface.BOLD); background = box(c.accentSoft.toArgb(), c.accentSoft.toArgb(), theme.shapes.sm.value) }
                    alpha = if (o.disabled) theme.opacityDisabled else 1f
                    isEnabled = !o.disabled
                    isSelected = on
                    isClickable = !o.disabled
                    setOnClickListener { pick(r.index) }
                    accessibilityDelegate = object : View.AccessibilityDelegate() {
                        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                            super.onInitializeAccessibilityNodeInfo(host, info)
                            info.className = if (multiple) "android.widget.CheckBox" else "android.widget.RadioButton"
                            info.isCheckable = true
                            info.isChecked = on
                            @Suppress("DEPRECATION")
                            info.collectionItemInfo = AccessibilityNodeInfo.CollectionItemInfo.obtain(r.pos - 1, 1, 0, 1, false, on)
                        }
                    }
                })
            }
        }
        list.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                @Suppress("DEPRECATION")
                info.collectionInfo = AccessibilityNodeInfo.CollectionInfo.obtain(shown.size, 1, false, if (multiple) AccessibilityNodeInfo.CollectionInfo.SELECTION_MODE_MULTIPLE else AccessibilityNodeInfo.CollectionInfo.SELECTION_MODE_SINGLE)
            }
        }
    }
}
