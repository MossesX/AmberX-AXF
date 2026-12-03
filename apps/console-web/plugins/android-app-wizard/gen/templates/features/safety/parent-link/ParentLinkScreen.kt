package {{package}}.features.safety.link

import ai.amberx.axf.ui.components.AxfButton
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfEmptyState
import ai.amberx.axf.ui.components.AxfListItem
import ai.amberx.axf.ui.components.AxfNote
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.AxfTextField
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.NoteTone
import ai.amberx.axf.ui.theme.Axf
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier

/** Family link: choose who this device belongs to, link a parent and a child with a code, remove a link. */
@Composable
fun ParentLinkScreen(modifier: Modifier = Modifier) {
    val state by LinkStore.state.collectAsState()
    val pairing by ParentLink.pairing.collectAsState()

    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Axf.space.three),
        verticalArrangement = Arrangement.spacedBy(Axf.space.two),
    ) {
        AxfText("Family link", style = Axf.type.headlineMedium)
        val role = state.role
        if (role == null || state.selfName.isBlank()) {
            IdentityCard(state)
            return@Column
        }
        AxfText(
            "${state.selfName}, ${(if (role == FamilyRole.PARENT) ParentLinkConfig.PARENT_LABEL else ParentLinkConfig.CHILD_LABEL).lowercase()}",
            style = Axf.type.bodyLarge, muted = true,
        )
        PairingCard(role, pairing, state.canAddLink)
        AxfCard(title = "Linked people", icon = "users") {
            if (state.links.isEmpty()) {
                AxfEmptyState("Nobody is linked yet", message = "Link a device with a code to get started.", icon = "link")
            }
            state.links.forEach { link ->
                val canRemove = role == FamilyRole.PARENT || ParentLinkConfig.CHILD_CAN_UNLINK
                AxfListItem(
                    link.peerName,
                    subtitle = if (link.peerRole == FamilyRole.PARENT) ParentLinkConfig.PARENT_LABEL else ParentLinkConfig.CHILD_LABEL,
                    icon = "user",
                    trailing = { if (canRemove) AxfButton("Remove", { ParentLink.unlink(link.peerId) }, tone = ButtonTone.DANGER, icon = "trash") },
                )
            }
        }
        if (role == FamilyRole.CHILD) {
            AxfNote(
                if (ParentLinkConfig.CHILD_CAN_UNLINK) "A linked ${ParentLinkConfig.PARENT_LABEL.lowercase()} can only use what this family agreed to at setup. You can remove a link here at any time."
                else "A linked ${ParentLinkConfig.PARENT_LABEL.lowercase()} can only use what this family agreed to at setup. Ask them to remove the link, or uninstall the app to end it.",
                tone = NoteTone.INFO, icon = "shield",
            )
        }
    }
}

@Composable
private fun IdentityCard(state: LinkState) {
    var name by remember { mutableStateOf(state.selfName) }
    var role by remember { mutableStateOf(state.role) }
    AxfCard(title = "Who uses this phone?", icon = "user") {
        Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
            AxfTextField(name, { name = it.take(LinkStore.MAX_NAME) }, Modifier.fillMaxWidth(), label = "Your name", leadingIcon = "user")
            Row(horizontalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                AxfButton(ParentLinkConfig.PARENT_LABEL, { role = FamilyRole.PARENT }, Modifier.weight(1f), tone = if (role == FamilyRole.PARENT) ButtonTone.PRIMARY else ButtonTone.NEUTRAL)
                AxfButton(ParentLinkConfig.CHILD_LABEL, { role = FamilyRole.CHILD }, Modifier.weight(1f), tone = if (role == FamilyRole.CHILD) ButtonTone.PRIMARY else ButtonTone.NEUTRAL)
            }
            AxfText("This cannot be changed while someone is linked.", style = Axf.type.bodySmall, muted = true)
            AxfButton(
                "Continue", { role?.let { LinkStore.setIdentity(it, name) } }, Modifier.fillMaxWidth(),
                tone = ButtonTone.PRIMARY, enabled = role != null && name.isNotBlank(),
            )
        }
    }
}

@Composable
private fun PairingCard(role: FamilyRole, pairing: PairingState, canAdd: Boolean) {
    var typed by remember { mutableStateOf("") }
    AxfCard(title = if (role == FamilyRole.PARENT) "Add a ${ParentLinkConfig.CHILD_LABEL.lowercase()}" else "Link to a ${ParentLinkConfig.PARENT_LABEL.lowercase()}", icon = "link") {
        Column(verticalArrangement = Arrangement.spacedBy(Axf.space.oneHalf)) {
            when (pairing) {
                is PairingState.ShowingCode -> {
                    AxfText("Enter this code on the other phone", muted = true)
                    AxfText(PairingCode.display(pairing.code), style = Axf.type.headlineMedium, mono = true)
                    AxfText("Good for ${ParentLinkConfig.CODE_MINUTES} minutes. Only share it with the person you are linking.", style = Axf.type.bodySmall, muted = true)
                    AxfButton("Cancel", { ParentLink.cancelPairing() }, Modifier.fillMaxWidth(), tone = ButtonTone.GHOST)
                }
                is PairingState.ConfirmRequest -> {
                    AxfNote("${pairing.childName} entered your code. Link only if this is the person next to you.", tone = NoteTone.WARNING)
                    AxfButton("Link ${pairing.childName}", { ParentLink.confirm() }, Modifier.fillMaxWidth(), tone = ButtonTone.PRIMARY, icon = "check")
                    AxfButton("Not them", { ParentLink.cancelPairing() }, Modifier.fillMaxWidth(), tone = ButtonTone.GHOST)
                }
                is PairingState.WaitingForParent -> {
                    AxfText("Waiting for the other phone to confirm…", muted = true)
                    AxfButton("Cancel", { ParentLink.cancelPairing() }, Modifier.fillMaxWidth(), tone = ButtonTone.GHOST)
                }
                else -> {
                    if (pairing is PairingState.Linked) AxfNote("Linked with ${pairing.name}.", tone = NoteTone.SUCCESS, icon = "check-circle")
                    if (pairing is PairingState.Failed) AxfNote(pairing.reason, tone = NoteTone.DANGER)
                    if (!canAdd) {
                        AxfText("This device has reached its ${ParentLinkConfig.MAX_LINKS} links.", muted = true)
                    } else if (role == FamilyRole.PARENT) {
                        AxfButton("Show a link code", { ParentLink.createCode() }, Modifier.fillMaxWidth(), tone = ButtonTone.PRIMARY, icon = "plus")
                    } else {
                        AxfTextField(typed, { typed = it.uppercase().take(PairingCode.LENGTH + 1) }, Modifier.fillMaxWidth(), label = "Link code", placeholder = "ABCD-EFGH", monospace = true)
                        AxfButton("Link", { ParentLink.enterCode(typed); typed = "" }, Modifier.fillMaxWidth(), tone = ButtonTone.PRIMARY, enabled = PairingCode.normalize(typed) != null)
                    }
                }
            }
        }
    }
}
