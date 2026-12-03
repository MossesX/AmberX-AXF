package {{package}}.features.safety.listen

import ai.amberx.axf.ui.components.AxfButton
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfEmptyState
import ai.amberx.axf.ui.components.AxfListItem
import ai.amberx.axf.ui.components.AxfNote
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.NoteTone
import ai.amberx.axf.ui.theme.Axf
import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import {{package}}.features.safety.consent.ConsentStore
import {{package}}.features.safety.consent.SafetyCapability
import {{package}}.features.safety.link.FamilyRole
import {{package}}.features.safety.link.LinkStore
import {{package}}.features.safety.link.ParentLinkConfig

/** Listen in. A parent sees their linked children and a Listen button; a child sees who can listen and when they are. */
@Composable
fun ListenInScreen(modifier: Modifier = Modifier) {
    val link by LinkStore.state.collectAsState()
    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Axf.space.three),
        verticalArrangement = Arrangement.spacedBy(Axf.space.two),
    ) {
        AxfText("Listen in", style = Axf.type.headlineMedium)
        when (link.role) {
            FamilyRole.PARENT -> ParentListen()
            FamilyRole.CHILD -> ChildListen()
            null -> AxfEmptyState("Link your family first", message = "Listening works between a linked parent and child.", icon = "link")
        }
    }
}

@Composable
private fun ParentListen() {
    val link by LinkStore.state.collectAsState()
    val state by ListenIn.state.collectAsState()
    val children = link.links.filter { it.peerRole == FamilyRole.CHILD }
    if (children.isEmpty()) {
        AxfEmptyState("No one to listen to", message = "Link a ${ParentLinkConfig.CHILD_LABEL.lowercase()} first.", icon = "mic")
        return
    }
    AxfNote(
        "Their phone shows a notice the whole time you are listening" + (if (ListenConfig.CHILD_CAN_STOP) ", and they can stop it." else ".") +
            " Listening ends by itself after ${ListenConfig.MAX_MINUTES} minutes. Nothing is recorded.",
        tone = NoteTone.INFO, icon = "shield",
    )
    (state as? ListenState.Ended)?.let { AxfNote(it.reason, tone = NoteTone.WARNING) }
    AxfCard(title = "Listen to", icon = "mic") {
        children.forEach { child ->
            val asking = (state as? ListenState.Asking)?.childId == child.peerId
            val listening = (state as? ListenState.Listening)?.childId == child.peerId
            AxfListItem(
                child.peerName,
                subtitle = when { listening -> "Listening now"; asking -> "Asking their phone…"; else -> null },
                icon = "user",
                trailing = {
                    if (asking || listening) AxfButton("Stop", { ListenIn.stopListening() }, tone = ButtonTone.DANGER, icon = "x")
                    else AxfButton("Listen", { ListenIn.request(child.peerId) }, tone = ButtonTone.PRIMARY, icon = "mic", enabled = state !is ListenState.Asking && state !is ListenState.Listening)
                },
            )
        }
    }
}

@Composable
private fun ChildListen() {
    val context = LocalContext.current
    val consent by ConsentStore.record.collectAsState()
    val session by MicListenService.session.collectAsState()
    val pending by ListenIn.pending.collectAsState()
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> if (granted) ListenIn.allow(context) else ListenIn.decline(context) }
    val allowed = consent != null && ConsentStore.allows(SafetyCapability.MICROPHONE)

    pending?.let { request ->
        AxfCard(title = "${request.parentName} wants to listen", icon = "mic") {
            Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
                AxfText("If you allow it, ${request.parentName} hears this phone's microphone until one of you stops, for up to ${ListenConfig.MAX_MINUTES} minutes.", muted = true)
                Row(horizontalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                    AxfButton("Allow", { askMic.launch(Manifest.permission.RECORD_AUDIO) }, Modifier.weight(1f), tone = ButtonTone.PRIMARY, icon = "check")
                    AxfButton("Not now", { ListenIn.decline(context) }, Modifier.weight(1f), tone = ButtonTone.NEUTRAL)
                }
            }
        }
    }
    val current = session
    if (current != null) {
        AxfNote("${current.parentName} is listening through this phone's microphone.", tone = NoteTone.DANGER, icon = "mic")
        if (ListenConfig.CHILD_CAN_STOP) AxfButton("Stop listening", { ListenIn.stopOnDevice(context) }, Modifier.fillMaxWidth(), tone = ButtonTone.DANGER, icon = "x")
    } else if (pending == null) {
        AxfCard(title = "Nobody is listening", icon = "mic") {
            Column(verticalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                AxfText(
                    if (allowed) "A linked parent can ask to listen. This phone always shows a notice while they are, and you will hear a short tone when it starts."
                    else "Listening is switched off for this phone. It can be turned on in Family consent if you both agree.",
                    muted = true,
                )
                if (allowed) AxfButton("Turn listening off", { ConsentStore.withdraw(SafetyCapability.MICROPHONE) }, tone = ButtonTone.GHOST)
            }
        }
    }
}
