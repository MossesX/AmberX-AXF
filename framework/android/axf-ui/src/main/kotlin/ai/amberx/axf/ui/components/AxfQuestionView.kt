package ai.amberx.axf.ui.components

import ai.amberx.axf.kernel.dropdown.DropdownRules
import ai.amberx.axf.ui.theme.AxfTheme
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.compose.ui.graphics.toArgb

/**
 * The yes-or-no question and the message box as a plain Android View (dropdown@1's questions), for windows drawn
 * without Compose, such as an overlay window over other apps, where an AlertDialog (a window of its own) cannot open.
 * The twin of the Compose [AxfQuestion] / [AxfMessage]: the buttons, what Back or a tap beside it answers and which
 * button has the focus come from `DropdownRules.questionButtons`, the same as the web's askYesNo / tellMessage.
 * It covers the view it is added to (add it last to a FrameLayout that fills the window) and takes itself out when
 * answered. Colours, sizes and shapes are the theme's (`AxfTheme`, the same tokens Compose reads).
 *
 *   AxfQuestionView.ask(root, theme, "Delete the note?", "It cannot be brought back.", danger = true) { yes -> … }
 *   AxfQuestionView.tell(root, theme, "Saved", "The note is on axHub.") { … }
 */
@SuppressLint("ViewConstructor")
public class AxfQuestionView(
    context: Context,
    private val theme: AxfTheme,
    kind: String,
    title: String,
    message: String,
    yes: String? = null,
    no: String? = null,
    ok: String? = null,
    danger: Boolean = false,
    private val onAnswer: (String) -> Unit,
) : FrameLayout(context) {

    private val spec = DropdownRules.questionButtons(kind, yes, no, ok, danger)
    private val dp = resources.displayMetrics.density
    private fun px(d: androidx.compose.ui.unit.Dp): Int = (d.value * dp).toInt()
    private val c get() = theme.colors
    private var answered = false

    init {
        val scrim = c.scrim
        setBackgroundColor(scrim.copy(alpha = theme.opacityScrim).toArgb())
        isClickable = true
        isFocusableInTouchMode = true
        setOnClickListener { answer(spec.dismiss) }
        val pad = px(theme.spacing.two)
        val card = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            isClickable = true   // a tap on the card is not a tap beside it
            background = GradientDrawable().apply {
                setColor(c.surface.toArgb())
                cornerRadius = theme.shapes.lg.value * dp
                setStroke(maxOf(1, px(theme.spacing.borderWidth)), c.border.toArgb())
            }
            setPadding(pad, pad, pad, px(theme.spacing.oneHalf))
            if (android.os.Build.VERSION.SDK_INT >= 28) accessibilityPaneTitle = title
        }
        card.addView(TextView(context).apply {
            text = title
            setTextColor(c.text.toArgb())
            setTypeface(typeface, Typeface.BOLD)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, theme.typography.bodyMedium.fontSize.value)
            if (android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
        })
        card.addView(TextView(context).apply {
            text = message
            setTextColor(c.text.toArgb())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, theme.typography.bodyMedium.fontSize.value)
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(theme.spacing.oneHalf) })
        val row = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.END }
        var focus: TextView? = null
        for (b in spec.buttons) {
            val tone = if (b.danger == true) c.danger else if (b.primary) c.accent else null
            val btn = TextView(context).apply {
                text = b.label
                gravity = Gravity.CENTER
                isFocusable = true
                isClickable = true
                minHeight = maxOf(px(theme.spacing.controlHeight), px(theme.spacing.touchTarget))
                minWidth = px(theme.spacing.touchTarget)
                setPadding(px(theme.spacing.two), 0, px(theme.spacing.two), 0)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, theme.typography.bodyMedium.fontSize.value)
                setTextColor((if (tone != null) c.accentText else c.text).toArgb())
                if (tone != null) setTypeface(typeface, Typeface.BOLD)
                background = GradientDrawable().apply {
                    setColor((tone ?: c.surface).toArgb())
                    cornerRadius = theme.shapes.sm.value * dp
                    if (tone == null) setStroke(maxOf(1, px(theme.spacing.borderWidth)), c.border.toArgb())
                }
                contentDescription = b.label
                setOnClickListener { answer(b.id) }
            }
            row.addView(btn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = px(theme.spacing.one) })
            if (b.id == spec.focus) focus = btn
        }
        card.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(theme.spacing.two) })
        val width = minOf(px(theme.spacing.x(60)), resources.displayMetrics.widthPixels - 2 * pad)
        addView(card, LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        post { (focus ?: this).requestFocus() }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK || event.keyCode == KeyEvent.KEYCODE_ESCAPE) {
            if (event.action == KeyEvent.ACTION_UP) answer(spec.dismiss)
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    /** Answer it as if that button was pressed (voice: "yes", "no", "ok"); an unknown id answers what Back answers. */
    public fun answer(id: String) {
        if (answered) return
        answered = true
        (parent as? ViewGroup)?.removeView(this)
        onAnswer(if (spec.buttons.any { it.id == id }) id else spec.dismiss)
    }

    public companion object {
        /** A yes-or-no question over `host` (a FrameLayout that fills the window); `onAnswer(true)` = yes. */
        public fun ask(host: ViewGroup, theme: AxfTheme, title: String, message: String, yes: String? = null, no: String? = null, danger: Boolean = false, onAnswer: (Boolean) -> Unit): AxfQuestionView =
            AxfQuestionView(host.context, theme, "question", title, message, yes, no, null, danger) { onAnswer(it == "yes") }.also { host.addView(it, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)) }

        /** A message box with one OK over `host`. */
        public fun tell(host: ViewGroup, theme: AxfTheme, title: String, message: String, ok: String? = null, onClose: () -> Unit = {}): AxfQuestionView =
            AxfQuestionView(host.context, theme, "message", title, message, null, null, ok, false) { onClose() }.also { host.addView(it, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)) }
    }
}
