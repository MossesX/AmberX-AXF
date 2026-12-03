package {{package}}.features.comms.relay

import android.util.Base64

/**
 * Turns a payload into an envelope body and back. Messaging, voice notes and call signaling
 * all go through the codec, so turning on End-to-end encryption changes no screen code.
 */
interface EnvelopeCodec {
    /** True when bodies are unreadable to the relay. Screens show a lock badge when it is. */
    val endToEnd: Boolean

    /** Seals [payload] for [recipients] (member ids, never including the sender unless it must read it back). */
    fun seal(payload: ByteArray, recipients: List<String>): String

    /** Opens a body addressed to this device, or null when it cannot (wrong key, tampered). */
    fun open(body: String, from: String): ByteArray?

    /** Called after this device joins [groupId] or opens a chat with [memberId]; key-based codecs announce their public key. */
    fun announce(relay: RelayClient, groupId: String? = null, memberId: String? = null) {}
}

/** Default when End-to-end encryption is not picked: transport security (wss://) only. */
class PlainCodec : EnvelopeCodec {
    override val endToEnd = false
    override fun seal(payload: ByteArray, recipients: List<String>): String =
        Base64.encodeToString(payload, Base64.NO_WRAP)

    override fun open(body: String, from: String): ByteArray? =
        runCatching { Base64.decode(body, Base64.NO_WRAP) }.getOrNull()
}
