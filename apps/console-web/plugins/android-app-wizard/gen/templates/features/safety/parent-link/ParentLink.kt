package {{package}}.features.safety.link

import android.content.Context
import {{package}}.features.comms.relay.Comms
import {{package}}.features.comms.relay.Envelope
import java.util.UUID
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** Where a pairing attempt stands on this device. */
sealed interface PairingState {
    data object Idle : PairingState

    /** Parent: the code is on screen and the device is waiting for the child to enter it. */
    data class ShowingCode(val code: String, val createdAt: Long) : PairingState

    /** Parent: a device entered the code. Nothing is linked until the parent confirms the name. */
    data class ConfirmRequest(val code: String, val childId: String, val childName: String) : PairingState

    /** Child: the code was sent and the parent has not confirmed yet. */
    data class WaitingForParent(val code: String) : PairingState

    data class Linked(val name: String) : PairingState
    data class Failed(val reason: String) : PairingState
}

@Serializable
private data class LinkOffer(val step: String, val id: String, val name: String)

/**
 * Links a parent device and a child device with a one-time code.
 *
 * The parent shows the code, the child types it in, and the parent confirms the child's name
 * before anything is linked. Both people have to act, on both devices: a link can never be made
 * silently. Either side can remove it again from the Family link screen.
 */
object ParentLink {
    private const val KIND = "safety-link"
    private const val STEP_REQUEST = "request"
    private const val STEP_ACCEPT = "accept"
    const val UNLINK = "link.removed"

    private val json = Json { ignoreUnknownKeys = true }
    private val _pairing = MutableStateFlow<PairingState>(PairingState.Idle)
    private var pairingJob: Job? = null
    private var listenJob: Job? = null

    val pairing: StateFlow<PairingState> = _pairing

    /** Call once after sign-in, after [Comms.start]. */
    fun start(context: Context) {
        LinkStore.load(context)
        SafetyChannel.start()
        if (listenJob == null && Comms.isStarted) {
            listenJob = Comms.scope.launch {
                SafetyChannel.incoming.collect { if (it.type == UNLINK) LinkStore.remove(it.from) }
            }
        }
    }

    /** Parent: makes a new code and waits for a child device to enter it. */
    fun createCode() {
        val state = LinkStore.state.value
        if (state.role != FamilyRole.PARENT) return fail("Only a ${ParentLinkConfig.PARENT_LABEL.lowercase()} device can add someone.")
        if (!state.canAddLink) return fail("This device already has ${ParentLinkConfig.MAX_LINKS} links.")
        if (!Comms.isStarted) return fail("Not connected. Check your connection and try again.")
        cancelPairing()
        val code = PairingCode.generate()
        val createdAt = System.currentTimeMillis()
        val group = PairingCode.meetingGroup(code)
        Comms.relay.joinGroup(group)
        _pairing.value = PairingState.ShowingCode(code, createdAt)
        pairingJob = Comms.scope.launch {
            Comms.relay.incoming.collect { envelope ->
                if (envelope.kind != KIND || envelope.groupId != group) return@collect
                val offer = decode(envelope) ?: return@collect
                val showing = _pairing.value as? PairingState.ShowingCode ?: return@collect
                if (offer.step != STEP_REQUEST || offer.id != envelope.from) return@collect
                if (PairingCode.isExpired(showing.createdAt, System.currentTimeMillis(), ParentLinkConfig.CODE_MINUTES)) {
                    cancelPairing()
                    fail("That code ran out. Make a new one.")
                } else {
                    // First device in wins; the parent still has to confirm the name on screen.
                    _pairing.value = PairingState.ConfirmRequest(code, envelope.from, offer.name.take(LinkStore.MAX_NAME))
                }
            }
        }
    }

    /** Parent: confirms the person who entered the code. This is the moment the link exists. */
    fun confirm() {
        val request = _pairing.value as? PairingState.ConfirmRequest ?: return
        val group = PairingCode.meetingGroup(request.code)
        if (!LinkStore.add(FamilyLink(request.childId, request.childName, FamilyRole.CHILD, System.currentTimeMillis()))) {
            cancelPairing()
            return fail("This device already has ${ParentLinkConfig.MAX_LINKS} links.")
        }
        sendOffer(group, STEP_ACCEPT)
        leave(group)
        _pairing.value = PairingState.Linked(request.childName)
    }

    /** Child: enters the code the parent is showing. */
    fun enterCode(input: String) {
        val state = LinkStore.state.value
        if (state.role != FamilyRole.CHILD) return fail("Enter the code on the ${ParentLinkConfig.CHILD_LABEL.lowercase()}'s device.")
        if (!state.canAddLink) return fail("This device already has ${ParentLinkConfig.MAX_LINKS} links.")
        val code = PairingCode.normalize(input) ?: return fail("That code does not look right. It has ${PairingCode.LENGTH} letters and numbers.")
        if (!Comms.isStarted) return fail("Not connected. Check your connection and try again.")
        cancelPairing()
        val group = PairingCode.meetingGroup(code)
        Comms.relay.joinGroup(group)
        _pairing.value = PairingState.WaitingForParent(code)
        pairingJob = Comms.scope.launch {
            Comms.relay.incoming.collect { envelope ->
                if (envelope.kind != KIND || envelope.groupId != group) return@collect
                val offer = decode(envelope) ?: return@collect
                if (offer.step != STEP_ACCEPT || offer.id != envelope.from) return@collect
                LinkStore.add(FamilyLink(envelope.from, offer.name.take(LinkStore.MAX_NAME), FamilyRole.PARENT, System.currentTimeMillis()))
                leave(group)
                _pairing.value = PairingState.Linked(offer.name)
            }
        }
        sendOffer(group, STEP_REQUEST)
    }

    fun cancelPairing() {
        when (val current = _pairing.value) {
            is PairingState.ShowingCode -> leave(PairingCode.meetingGroup(current.code))
            is PairingState.ConfirmRequest -> leave(PairingCode.meetingGroup(current.code))
            is PairingState.WaitingForParent -> leave(PairingCode.meetingGroup(current.code))
            else -> Unit
        }
        pairingJob?.cancel()
        pairingJob = null
        _pairing.value = PairingState.Idle
    }

    /** Removes a link on this device and tells the other one, so neither keeps a one-sided link. */
    fun unlink(peerId: String): Boolean {
        val state = LinkStore.state.value
        if (state.role == FamilyRole.CHILD && !ParentLinkConfig.CHILD_CAN_UNLINK) return false
        SafetyChannel.send(peerId, UNLINK)
        LinkStore.remove(peerId)
        return true
    }

    private fun sendOffer(group: String, step: String) {
        val offer = LinkOffer(step, Comms.selfId, LinkStore.state.value.selfName)
        // The meeting group has no shared key yet, so the offer carries a name and an id only.
        Comms.relay.send(
            Envelope(id = UUID.randomUUID().toString(), kind = KIND, from = Comms.selfId, groupId = group, sentAt = System.currentTimeMillis(), body = json.encodeToString(offer)),
        )
    }

    private fun decode(envelope: Envelope): LinkOffer? = runCatching { json.decodeFromString<LinkOffer>(envelope.body) }.getOrNull()

    private fun leave(group: String) {
        pairingJob?.cancel()
        pairingJob = null
        if (Comms.isStarted) Comms.relay.leaveGroup(group)
    }

    private fun fail(reason: String) {
        _pairing.value = PairingState.Failed(reason)
    }
}
