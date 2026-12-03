package {{package}}.features.safety.alarm

import ai.amberx.axf.ui.components.AxfButton
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfEmptyState
import ai.amberx.axf.ui.components.AxfListItem
import ai.amberx.axf.ui.components.AxfNote
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.AxfTextField
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.NoteTone
import ai.amberx.axf.ui.icons.AxfIcon
import ai.amberx.axf.ui.theme.Axf
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import {{package}}.features.safety.consent.ConsentStore
import {{package}}.features.safety.consent.SafetyCapability
import {{package}}.features.safety.link.FamilyRole
import {{package}}.features.safety.link.LinkStore

/** Remote alarm. A parent picks a child and sends the alarm; a child sees whether alarms are on. */
@Composable
fun AlarmScreen(modifier: Modifier = Modifier) {
    val link by LinkStore.state.collectAsState()
    val delivery by RemoteAlarm.delivery.collectAsState()
    var message by remember { mutableStateOf("") }

    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Axf.space.three),
        verticalArrangement = Arrangement.spacedBy(Axf.space.two),
    ) {
        AxfText("Alarm", style = Axf.type.headlineMedium)
        if (link.role == FamilyRole.PARENT) {
            val children = link.links.filter { it.peerRole == FamilyRole.CHILD }
            if (children.isEmpty()) {
                AxfEmptyState("No one to alert", message = "Link a family member first.", icon = "bell")
                return@Column
            }
            when (val d = delivery) {
                is AlarmDelivery.Sent -> AxfNote("Alarm sent. Waiting for their phone…", tone = NoteTone.INFO)
                is AlarmDelivery.Ringing -> AxfNote("Their phone is sounding the alarm.", tone = NoteTone.WARNING, icon = "bell")
                is AlarmDelivery.Acknowledged -> AxfNote("They tapped \"I'm OK\".", tone = NoteTone.SUCCESS, icon = "check-circle")
                is AlarmDelivery.Failed -> AxfNote(d.reason, tone = NoteTone.DANGER)
                AlarmDelivery.None -> Unit
            }
            AxfCard(title = "Send an alarm", icon = "bell") {
                Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
                    AxfTextField(message, { message = it.take(AlarmRules.MAX_MESSAGE) }, Modifier.fillMaxWidth(), label = "Message", placeholder = AlarmConfig.DEFAULT_MESSAGE)
                    AxfText("Sounds at full volume for up to ${AlarmConfig.RING_SECONDS} seconds, even on silent" + (if (AlarmConfig.PLAY_IN_CAR) ", and through a connected car or speaker." else "."), style = Axf.type.bodySmall, muted = true)
                    children.forEach { child ->
                        val ringing = (delivery as? AlarmDelivery.Ringing)?.toId == child.peerId
                        AxfListItem(
                            child.peerName, icon = "user",
                            trailing = {
                                if (ringing) AxfButton("Stop", { RemoteAlarm.cancel(child.peerId) }, tone = ButtonTone.NEUTRAL, icon = "x")
                                else AxfButton("Sound alarm", { RemoteAlarm.send(child.peerId, message) }, tone = ButtonTone.DANGER, icon = "bell")
                            },
                        )
                    }
                }
            }
        } else {
            val consent by ConsentStore.record.collectAsState()
            val on = consent != null && ConsentStore.allows(SafetyCapability.ALARM)
            AxfCard(title = if (on) "Alarms are on" else "Alarms are off", icon = "bell") {
                Column(verticalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                    AxfText(
                        if (on) "A linked parent can make this phone sound a loud alarm to get your attention. Tap \"I'm OK\" to stop it and let them know."
                        else "This phone will not sound an alarm for anyone. It can be turned on in Family consent if you both agree.",
                        muted = true,
                    )
                    if (on) AxfButton("Turn alarms off", { ConsentStore.withdraw(SafetyCapability.ALARM) }, tone = ButtonTone.GHOST)
                }
            }
        }
    }
}

/**
 * Covers the app while an alarm is sounding on this phone. The generated App host draws it above
 * every screen; it goes away when the child taps the button or the alarm times out.
 */
@Composable
fun AlarmOverlay(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val alarm = RemoteAlarm.ringing.collectAsState().value ?: return
    Box(modifier.fillMaxSize().background(Axf.colors.danger).padding(Axf.space.four), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Axf.space.three)) {
            AxfIcon("bell", size = Axf.space.x(8), tint = Axf.colors.onDanger, contentDescription = null)
            AxfText(if (alarm.fromName.isBlank()) "Family alarm" else "Alarm from ${alarm.fromName}", style = Axf.type.headlineMedium, color = Axf.colors.onDanger)
            AxfText(alarm.message, style = Axf.type.titleLarge, color = Axf.colors.onDanger)
            AxfButton("I'm OK", { RemoteAlarm.acknowledge(context) }, Modifier.fillMaxWidth(), tone = ButtonTone.NEUTRAL, icon = "check")
        }
    }
}
