package {{package}}.features.comms.e2e

import android.content.Context
import {{package}}.features.comms.relay.Envelope
import {{package}}.features.comms.relay.EnvelopeKind
import {{package}}.features.comms.relay.RelayClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.util.UUID

/** Public half of a member's keys, as published through the relay. Contains no secrets. */
@Serializable
data class KeyBundle(
    val memberId: String,
    /** Tink public keyset (JSON) for hybrid encryption to this member. */
    val encryptionKey: String,
    /** Tink public keyset (JSON) that verifies this member's signatures. */
    val verifyKey: String,
)

@Serializable
data class KnownMember(
    val bundle: KeyBundle,
    val verified: Boolean = false,
    /** Set when a new bundle replaced the pinned one; cleared by checking the safety number again. */
    val keyChanged: Boolean = false,
)

/**
 * Members' public keys, learned from KEY envelopes (trust on first use) and pinned on this device.
 * A key that changes after first use is flagged and, with hold on key change, not sent to until re-checked.
 */
class KeyDirectory(context: Context, private val self: KeyBundle) {
    private val prefs = context.getSharedPreferences("axf_e2e_directory", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    private val _members = MutableStateFlow(load())
    val members: StateFlow<Map<String, KnownMember>> = _members.asStateFlow()

    val selfBundle: KeyBundle get() = self

    fun bundleOf(memberId: String): KeyBundle? =
        if (memberId == self.memberId) self else _members.value[memberId]?.bundle

    /** Sends this device's public bundle to [groupId] or a single member [to]. */
    fun publish(relay: RelayClient, groupId: String? = null, to: String? = null) {
        relay.send(
            Envelope(
                id = UUID.randomUUID().toString(),
                kind = EnvelopeKind.KEY,
                from = self.memberId,
                to = to,
                groupId = groupId,
                sentAt = System.currentTimeMillis(),
                body = json.encodeToString(self),
            ),
        )
    }

    /** Handles an incoming KEY envelope. Returns true when the stored key changed. */
    fun accept(envelope: Envelope): Boolean {
        val bundle = runCatching { json.decodeFromString<KeyBundle>(envelope.body) }.getOrNull() ?: return false
        if (bundle.memberId != envelope.from || bundle.memberId == self.memberId) return false
        val current = _members.value[bundle.memberId]
        val next = when {
            current == null -> KnownMember(bundle)
            current.bundle == bundle -> return false
            // Any replacement of a pinned key is flagged, verified or not: first use is the only silent trust.
            else -> KnownMember(bundle, verified = false, keyChanged = true)
        }
        update(bundle.memberId, next)
        return true
    }

    fun markVerified(memberId: String) {
        val current = _members.value[memberId] ?: return
        update(memberId, current.copy(verified = true, keyChanged = false))
    }

    private fun update(memberId: String, member: KnownMember) {
        val map = _members.value + (memberId to member)
        _members.value = map
        prefs.edit().putString("members", json.encodeToString(map)).apply()
    }

    private fun load(): Map<String, KnownMember> =
        prefs.getString("members", null)
            ?.let { runCatching { json.decodeFromString<Map<String, KnownMember>>(it) }.getOrNull() }
            ?: emptyMap()
}
