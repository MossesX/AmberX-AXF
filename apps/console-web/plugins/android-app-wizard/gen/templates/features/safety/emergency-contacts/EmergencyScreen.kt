package {{package}}.features.safety.emergency

import ai.amberx.axf.ui.components.AxfButton
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfChip
import ai.amberx.axf.ui.components.AxfEmptyState
import ai.amberx.axf.ui.components.AxfListItem
import ai.amberx.axf.ui.components.AxfNote
import ai.amberx.axf.ui.components.AxfSwitch
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.AxfTextField
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.NoteTone
import ai.amberx.axf.ui.theme.Axf
import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import {{package}}.features.safety.link.FamilyRole
import {{package}}.features.safety.link.LinkStore
import java.util.UUID
import kotlinx.coroutines.delay

/** Emergency: send an alert, manage the contacts, record the voice message. */
@Composable
fun EmergencyScreen(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    LaunchedEffect(Unit) { EmergencyContacts.load(context); LinkStore.load(context) }
    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Axf.space.three),
        verticalArrangement = Arrangement.spacedBy(Axf.space.two),
    ) {
        AxfText("Emergency", style = Axf.type.headlineMedium)
        AxfNote("This alerts your own contacts. It does not call the emergency services: in real danger, call them first.", tone = NoteTone.WARNING, icon = "alert")
        SendAlertCard()
        ContactsCard()
        if (EmergencyConfig.voiceEnabled) VoiceMessageCard()
    }
}

@Composable
private fun SendAlertCard() {
    val context = LocalContext.current
    val link by LinkStore.state.collectAsState()
    val contacts by EmergencyContacts.contacts.collectAsState()
    val reasons = remember { EmergencyConfig.reasons }
    val children = if (link.role == FamilyRole.PARENT) link.links.filter { it.peerRole == FamilyRole.CHILD } else emptyList()

    var aboutId by remember { mutableStateOf<String?>(null) }
    var reason by remember { mutableStateOf(reasons.firstOrNull().orEmpty()) }
    var custom by remember { mutableStateOf("") }
    var countdown by remember { mutableIntStateOf(-1) }
    var busy by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<DispatchResult?>(null) }
    val askSms = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { countdown = EmergencyConfig.COUNTDOWN_SECONDS }

    suspend fun dispatch() {
        busy = true
        val selfName = link.selfName.ifBlank { "Someone" }
        val child = children.firstOrNull { it.peerId == aboutId }
        val place = if (child != null) ChildLocator.locate(child.peerId) else ChildLocator.ownLocation(context)
        val alert = EmergencyAlert(aboutName = child?.peerName ?: selfName, senderName = selfName, reason = custom.ifBlank { reason }, place = place,
            appName = context.applicationInfo.loadLabel(context.packageManager).toString())
        result = EmergencyDispatcher.send(context, alert, contacts, VoiceMessage(context).file.takeIf { it.length() > 0 })
        busy = false
    }

    LaunchedEffect(countdown) {
        if (countdown > 0) { delay(1_000); countdown -= 1 } else if (countdown == 0) { countdown = -1; dispatch() }
    }

    AxfCard(title = "Send an alert", icon = "alert") {
        Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
            if (children.isNotEmpty()) {
                AxfText("Who needs help?", style = Axf.type.titleSmall)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                    AxfChip("Me", selected = aboutId == null, onClick = { aboutId = null })
                    children.forEach { child -> AxfChip(child.peerName, selected = aboutId == child.peerId, onClick = { aboutId = child.peerId }) }
                }
            }
            AxfText("What is happening?", style = Axf.type.titleSmall)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                reasons.forEach { r -> AxfChip(r, selected = custom.isBlank() && reason == r, onClick = { reason = r; custom = "" }) }
            }
            AxfTextField(custom, { custom = it.take(120) }, Modifier.fillMaxWidth(), label = "Or say it in your own words")
            result?.let { r ->
                if (r.textsSent > 0) AxfNote("Text sent to ${r.textsSent} ${if (r.textsSent == 1) "contact" else "contacts"}.", tone = NoteTone.SUCCESS, icon = "check-circle")
                if (r.callsQueued > 0) AxfNote("Voice call on its way to ${r.callsQueued} ${if (r.callsQueued == 1) "contact" else "contacts"}.", tone = NoteTone.SUCCESS, icon = "check-circle")
                if (r.needsUser) AxfNote("Your messaging app is open with the alert ready. Press send there.", tone = NoteTone.WARNING)
                r.problems.forEach { AxfNote(it, tone = NoteTone.DANGER) }
            }
            when {
                countdown >= 0 -> {
                    AxfNote("Sending in $countdown…", tone = NoteTone.DANGER, icon = "clock")
                    AxfButton("Cancel", { countdown = -1 }, Modifier.fillMaxWidth(), tone = ButtonTone.NEUTRAL, icon = "x")
                }
                else -> AxfButton(
                    if (busy) "Sending…" else "Alert ${contacts.size} ${if (contacts.size == 1) "contact" else "contacts"}",
                    {
                        result = null
                        if (EmergencyConfig.smsEnabled && EmergencyConfig.SMS_MODE == "direct") askSms.launch(Manifest.permission.SEND_SMS)
                        else countdown = EmergencyConfig.COUNTDOWN_SECONDS
                    },
                    Modifier.fillMaxWidth(), tone = ButtonTone.DANGER, icon = "send",
                    enabled = !busy && contacts.isNotEmpty() && (custom.isNotBlank() || reason.isNotBlank()),
                )
            }
            AxfText("The alert says who needs help, why, and their last known location.", style = Axf.type.bodySmall, muted = true)
        }
    }
}

@Composable
private fun ContactsCard() {
    val contacts by EmergencyContacts.contacts.collectAsState()
    var name by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var byVoice by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    AxfCard(title = "Emergency contacts", icon = "users") {
        Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
            if (contacts.isEmpty()) AxfEmptyState("No contacts yet", message = "Add someone who should hear about an emergency. Ask them first.", icon = "user")
            contacts.forEach { contact ->
                AxfListItem(
                    contact.name, subtitle = contact.phone + if (contact.byVoice && EmergencyConfig.voiceEnabled) " · text and voice call" else " · text", icon = "user",
                    trailing = { AxfButton("Remove", { EmergencyContacts.remove(contact.id) }, tone = ButtonTone.GHOST, icon = "trash") },
                )
            }
            if (contacts.size < EmergencyConfig.MAX_CONTACTS) {
                AxfTextField(name, { name = it.take(40) }, Modifier.fillMaxWidth(), label = "Name", leadingIcon = "user")
                AxfTextField(phone, { phone = it.take(20) }, Modifier.fillMaxWidth(), label = "Mobile number", placeholder = "+1 555 010 0199", error = error,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))
                if (EmergencyConfig.voiceEnabled) AxfSwitch(byVoice, { byVoice = it }, Modifier.fillMaxWidth(), label = "Also call with the voice message")
                AxfButton("Add contact", {
                    val saved = EmergencyContacts.save(EmergencyContact(UUID.randomUUID().toString(), name, phone, bySms = true, byVoice = byVoice))
                    if (saved) { name = ""; phone = ""; byVoice = false; error = null } else error = "Enter a full mobile number, with the country code if you can."
                }, Modifier.fillMaxWidth(), tone = ButtonTone.PRIMARY, icon = "plus", enabled = name.isNotBlank() && phone.isNotBlank())
            } else {
                AxfText("You can have up to ${EmergencyConfig.MAX_CONTACTS} contacts.", style = Axf.type.bodySmall, muted = true)
            }
        }
    }
}

@Composable
private fun VoiceMessageCard() {
    val context = LocalContext.current
    val voice = remember { VoiceMessage(context.applicationContext) }
    var recording by remember { mutableStateOf(false) }
    var exists by remember { mutableStateOf(voice.exists) }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) recording = voice.startRecording { recording = false; exists = voice.exists }
    }
    DisposableEffect(Unit) { onDispose { voice.stopRecording(); voice.stopPlayback() } }

    AxfCard(title = "Voice message", icon = "mic") {
        Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
            AxfText(
                "Record what your contacts should hear, up to ${EmergencyConfig.MAX_VOICE_SECONDS} seconds. The reason for the alert is read out after it.",
                muted = true,
            )
            if (recording) {
                AxfNote("Recording…", tone = NoteTone.DANGER, icon = "mic")
                AxfButton("Stop", { voice.stopRecording(); recording = false; exists = voice.exists }, Modifier.fillMaxWidth(), tone = ButtonTone.PRIMARY, icon = "check")
            } else {
                AxfButton(if (exists) "Record again" else "Record", { askMic.launch(Manifest.permission.RECORD_AUDIO) }, Modifier.fillMaxWidth(), tone = if (exists) ButtonTone.NEUTRAL else ButtonTone.PRIMARY, icon = "mic")
                if (exists) Row(horizontalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                    AxfButton("Play", { voice.play() }, Modifier.weight(1f), icon = "play")
                    AxfButton("Delete", { voice.delete(); exists = false }, Modifier.weight(1f), tone = ButtonTone.GHOST, icon = "trash")
                }
            }
        }
    }
}
