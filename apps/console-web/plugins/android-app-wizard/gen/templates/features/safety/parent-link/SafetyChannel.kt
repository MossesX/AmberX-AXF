package {{package}}.features.safety.link

import {{package}}.features.comms.relay.Comms
import {{package}}.features.comms.relay.Envelope
import java.util.UUID
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** One safety command or reply between linked devices. [from] is filled in on receipt, never trusted from the wire. */
@Serializable
data class SafetyMessage(
    val type: String,
    val fields: Map<String, String> = emptyMap(),
    val sentAt: Long = 0,
    val from: String = "",
) {
    operator fun get(key: String): String? = fields[key]
}

/**
 * The private line between a parent and a child device. Every Family safety feature sends and
 * receives through it. A message is delivered only when its sender is on this device's link list;
 * [fromParent] is the check for commands only a parent may give.
 */
object SafetyChannel {
    const val KIND = "safety"
    private const val MAX_AGE_MS = 2 * 60_000L
    private val json = Json { ignoreUnknownKeys = true }
    private val _incoming = MutableSharedFlow<SafetyMessage>(extraBufferCapacity = 64)
    private var job: Job? = null

    /** Messages from linked people only. */
    val incoming: SharedFlow<SafetyMessage> = _incoming

    /** True when the relay cannot read safety messages (End-to-end encryption is on). */
    val endToEnd: Boolean get() = Comms.isStarted && Comms.codec.endToEnd

    /** Starts listening. Call after [Comms.start]; safe to call twice. */
    fun start() {
        if (job != null || !Comms.isStarted) return
        job = Comms.scope.launch {
            Comms.relay.incoming.collect { envelope ->
                if (envelope.kind == KIND) accept(envelope)?.let { _incoming.emit(it) }
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    /** Sends to one linked person. False when they are not linked or the relay is not running. */
    fun send(peerId: String, type: String, fields: Map<String, String> = emptyMap()): Boolean {
        if (!Comms.isStarted || LinkStore.state.value.peer(peerId) == null) return false
        return sendRaw(peerId, type, fields)
    }

    /** Sends to every linked person holding [role]. Returns how many were queued. */
    fun sendToAll(role: FamilyRole, type: String, fields: Map<String, String> = emptyMap()): Int =
        LinkStore.state.value.links.filter { it.peerRole == role }.count { send(it.peerId, type, fields) }

    fun fromParent(message: SafetyMessage): Boolean = LinkStore.state.value.isParent(message.from)

    internal fun sendRaw(peerId: String, type: String, fields: Map<String, String>): Boolean {
        val payload = json.encodeToString(SafetyMessage(type, fields, System.currentTimeMillis()))
        val body = Comms.codec.seal(payload.toByteArray(), listOf(peerId))
        return Comms.relay.send(
            Envelope(id = UUID.randomUUID().toString(), kind = KIND, from = Comms.selfId, to = peerId, sentAt = System.currentTimeMillis(), body = body),
        )
    }

    private fun accept(envelope: Envelope): SafetyMessage? {
        if (LinkStore.state.value.peer(envelope.from) == null) return null
        val plain = Comms.codec.open(envelope.body, envelope.from) ?: return null
        val message = runCatching { json.decodeFromString<SafetyMessage>(String(plain)) }.getOrNull() ?: return null
        // A command that sat in the relay for minutes must not fire late (an alarm, a listen request).
        if (System.currentTimeMillis() - message.sentAt > MAX_AGE_MS) return null
        return message.copy(from = envelope.from)
    }
}
