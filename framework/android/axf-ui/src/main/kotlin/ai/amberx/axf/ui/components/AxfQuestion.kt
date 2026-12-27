package ai.amberx.axf.ui.components

import ai.amberx.axf.kernel.dropdown.DropdownRules
import ai.amberx.axf.ui.kit.AxfButton
import ai.amberx.axf.ui.theme.Axf
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight

/**
 * The yes-or-no question and the message box (dropdown@1's questions; they stand in for alert / confirm): drawn over
 * the screen inside the window it is in (put it last in an [AxfDropdownHost] or any full-size Box), never a window of
 * its own, so it works in an overlay window too. Buttons and what Back or a tap beside it answers come from
 * `DropdownRules.questionButtons`, the same as the web's askYesNo / tellMessage: no for a question, OK for a message.
 */
@Composable
public fun AxfQuestion(
    title: String,
    message: String,
    onAnswer: (Boolean) -> Unit,
    yes: String? = null,
    no: String? = null,
    danger: Boolean = false,
) : Unit = QuestionBox("question", title, message, yes, no, null, danger) { onAnswer(it == "yes") }

/** The message box: one OK. */
@Composable
public fun AxfMessage(title: String, message: String, onClose: () -> Unit, ok: String? = null): Unit =
    QuestionBox("message", title, message, null, null, ok, false) { onClose() }

@Composable
private fun QuestionBox(kind: String, title: String, message: String, yes: String?, no: String?, ok: String?, danger: Boolean, answer: (String) -> Unit) {
    val theme = Axf.theme
    val c = theme.colors
    val spec = DropdownRules.questionButtons(kind, yes, no, ok, danger)
    BackHandler { answer(spec.dismiss) }
    Box(Modifier.fillMaxSize().background(c.scrim.copy(alpha = theme.opacityScrim)).clickable(onClickLabel = spec.buttons.first { it.id == spec.dismiss }.label) { answer(spec.dismiss) }, contentAlignment = Alignment.Center) {
        Column(
            Modifier.padding(theme.spacing.two).widthIn(max = theme.spacing.x(60)).fillMaxWidth()
                .clip(theme.shapes.lgShape).background(c.surface, theme.shapes.lgShape).border(theme.spacing.borderWidth, c.border, theme.shapes.lgShape)
                .pointerInput(Unit) { detectTapGestures { } }.semantics { paneTitle = title },
            verticalArrangement = Arrangement.spacedBy(theme.spacing.oneHalf),
        ) {
            Text(title, Modifier.padding(start = theme.spacing.two, end = theme.spacing.two, top = theme.spacing.two).semantics { heading() }, style = theme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = c.text)
            Text(message, Modifier.padding(horizontal = theme.spacing.two), style = theme.typography.bodyMedium, color = c.text)
            Row(Modifier.fillMaxWidth().padding(theme.spacing.oneHalf), horizontalArrangement = Arrangement.spacedBy(theme.spacing.one, Alignment.End)) {
                for (b in spec.buttons) AxfButton(b.label, { answer(b.id) }, tone = if (b.danger == true) ButtonTone.DANGER else if (b.primary) ButtonTone.PRIMARY else ButtonTone.GHOST)
            }
        }
    }
}
