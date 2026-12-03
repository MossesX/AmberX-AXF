package {{package}}.features.safety.consent

import ai.amberx.axf.ui.components.AxfButton
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfCheckbox
import ai.amberx.axf.ui.components.AxfNote
import ai.amberx.axf.ui.components.AxfSwitch
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.AxfTextField
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.NoteTone
import ai.amberx.axf.ui.theme.Axf
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import java.text.DateFormat
import java.util.Date

/**
 * Shows the app only once the family has agreed on this device. Put it around the content of the
 * monitored device; a parent's own device can pass [required] = false.
 */
@Composable
fun ConsentGate(required: Boolean = true, content: @Composable () -> Unit) {
    val context = LocalContext.current
    LaunchedEffect(Unit) { ConsentStore.load(context) }
    val record by ConsentStore.record.collectAsState()
    if (!required || ConsentRules.isCurrent(record, ConsentConfig.POLICY_VERSION)) content() else ConsentScreen()
}

/**
 * The setup consent screen, and later the place to review or withdraw it. Nothing here is
 * pre-ticked: every permission starts off and both people have to tick their own box.
 */
@Composable
fun ConsentScreen(modifier: Modifier = Modifier, onAgreed: () -> Unit = {}) {
    val context = LocalContext.current
    LaunchedEffect(Unit) { ConsentStore.load(context) }
    val record by ConsentStore.record.collectAsState()
    val current = ConsentRules.isCurrent(record, ConsentConfig.POLICY_VERSION)
    val asked = remember { ConsentRules.asked() }

    var memberName by remember(record) { mutableStateOf(record?.memberName.orEmpty()) }
    var guardianName by remember(record) { mutableStateOf(record?.guardianName.orEmpty()) }
    var chosen by remember(record) { mutableStateOf(if (current) record!!.capabilities else emptySet()) }
    var memberAgrees by remember(record) { mutableStateOf(false) }
    var guardianAgrees by remember(record) { mutableStateOf(false) }

    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Axf.space.three),
        verticalArrangement = Arrangement.spacedBy(Axf.space.two),
    ) {
        AxfText(ConsentConfig.TITLE, style = Axf.type.headlineMedium)
        AxfText(ConsentConfig.INTRO, style = Axf.type.bodyLarge, muted = true)

        if (current) {
            val date = DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(record!!.agreedAt))
            AxfNote("${record!!.memberName} and ${record!!.guardianName} agreed on $date.", tone = NoteTone.SUCCESS, icon = "check-circle")
            if (ConsentRules.reviewDue(record, System.currentTimeMillis(), ConsentConfig.REVIEW_DAYS)) {
                AxfNote("It has been a while. Check together that this is still what you both want.", tone = NoteTone.WARNING)
            }
        } else if (record != null) {
            AxfNote("What this app can do has changed. Read it again and agree together to carry on.", tone = NoteTone.WARNING)
        }

        AxfCard(title = "What a linked parent can do", icon = "shield") {
            Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
                asked.forEach { capability ->
                    AxfSwitch(
                        capability in chosen,
                        { on -> chosen = if (on) chosen + capability else chosen - capability },
                        Modifier.fillMaxWidth(), label = capability.label, description = capability.plain,
                    )
                }
                AxfText("Anything left off stays off. This phone always shows a notice while a parent is watching or listening.", style = Axf.type.bodySmall, muted = true)
            }
        }

        AxfCard(title = "Agree together", icon = "users") {
            Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
                AxfTextField(memberName, { memberName = it.take(40) }, Modifier.fillMaxWidth(), label = "Person using this phone", leadingIcon = "user")
                AxfCheckbox(memberAgrees, { memberAgrees = it }, label = "I use this phone. I understand what is switched on above and I agree.")
                AxfTextField(guardianName, { guardianName = it.take(40) }, Modifier.fillMaxWidth(), label = "Parent or guardian", leadingIcon = "user")
                AxfCheckbox(
                    guardianAgrees, { guardianAgrees = it },
                    label = "I am this person's parent or legal guardian, or they are ${ConsentConfig.MIN_AGE_SELF_CONSENT} or older and agree for themselves. I will only use this to keep them safe.",
                )
                if (ConsentConfig.PRIVACY_URL.isNotBlank()) {
                    AxfButton("Read the privacy policy", {
                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(ConsentConfig.PRIVACY_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    }, tone = ButtonTone.GHOST, icon = "external")
                }
                AxfButton(
                    if (current) "Save changes" else "We agree",
                    { ConsentStore.agree(memberName, guardianName, chosen); onAgreed() },
                    Modifier.fillMaxWidth(), tone = ButtonTone.PRIMARY, icon = "check",
                    enabled = memberAgrees && guardianAgrees && memberName.isNotBlank() && guardianName.isNotBlank(),
                )
            }
        }

        if (record != null) {
            AxfCard(title = "Change your mind", icon = "undo") {
                Column(verticalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                    AxfText("Withdrawing stops all monitoring on this phone straight away. You can agree again later.", muted = true)
                    AxfButton("Withdraw consent", { ConsentStore.withdrawAll() }, Modifier.fillMaxWidth(), tone = ButtonTone.DANGER)
                }
            }
        }
    }
}
