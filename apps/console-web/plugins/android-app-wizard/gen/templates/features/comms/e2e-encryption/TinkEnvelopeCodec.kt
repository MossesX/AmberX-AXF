package {{package}}.features.comms.e2e

import android.content.Context
import android.util.Base64
import com.google.crypto.tink.HybridDecrypt
import com.google.crypto.tink.HybridEncrypt
import com.google.crypto.tink.KeyTemplates
import com.google.crypto.tink.KeysetHandle
import com.google.crypto.tink.PublicKeySign
import com.google.crypto.tink.PublicKeyVerify
import com.google.crypto.tink.TinkJsonProtoKeysetFormat
import com.google.crypto.tink.hybrid.HybridConfig
import com.google.crypto.tink.integration.android.AndroidKeysetManager
import com.google.crypto.tink.signature.SignatureConfig
import {{package}}.features.comms.relay.EnvelopeCodec
import {{package}}.features.comms.relay.RelayClient
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.nio.ByteBuffer

/**
 * Sign-then-encrypt envelope codec on Google Tink.
 *
 * For every recipient: plaintext = sigLen(2) || Ed25519 signature over (payload || recipientId) || payload,
 * encrypted with HPKE (X25519, HKDF-SHA256, AES-256-GCM) using the sender id as context info.
 * The receiver checks the signature with the sender's pinned verify key, so the relay can neither read,
 * forge nor redirect an envelope. Private keysets are wrapped by a key in the Android Keystore.
 */
class TinkEnvelopeCodec private constructor(
    private val selfId: String,
    private val decrypt: HybridDecrypt,
    private val sign: PublicKeySign,
    val directory: KeyDirectory,
) : EnvelopeCodec {

    override val endToEnd = true
    private val json = Json

    override fun seal(payload: ByteArray, recipients: List<String>): String {
        val sealed = recipients.distinct().mapNotNull { to ->
            val bundle = directory.bundleOf(to) ?: return@mapNotNull null
            if (HOLD_ON_KEY_CHANGE && directory.members.value[to]?.keyChanged == true) return@mapNotNull null
            val encrypt = publicHandle(bundle.encryptionKey).getPrimitive(HybridEncrypt::class.java)
            val signature = sign.sign(payload + to.toByteArray())
            val inner = ByteBuffer.allocate(2 + signature.size + payload.size)
                .putShort(signature.size.toShort()).put(signature).put(payload).array()
            to to b64(encrypt.encrypt(inner, selfId.toByteArray()))
        }.toMap()
        return json.encodeToString(sealed)
    }

    override fun open(body: String, from: String): ByteArray? = runCatching {
        val sealed = json.decodeFromString<Map<String, String>>(body)
        val ciphertext = Base64.decode(sealed[selfId] ?: return null, Base64.NO_WRAP)
        val inner = ByteBuffer.wrap(decrypt.decrypt(ciphertext, from.toByteArray()))
        val signature = ByteArray(inner.short.toInt()).also { inner.get(it) }
        val payload = ByteArray(inner.remaining()).also { inner.get(it) }
        val verifyKey = directory.bundleOf(from)?.verifyKey ?: return null
        publicHandle(verifyKey).getPrimitive(PublicKeyVerify::class.java)
            .verify(signature, payload + selfId.toByteArray())
        payload
    }.getOrNull()

    override fun announce(relay: RelayClient, groupId: String?, memberId: String?) {
        directory.publish(relay, groupId = groupId, to = memberId)
    }

    /** Short number two members compare in person; equal on both phones only if no key was swapped. */
    fun safetyNumber(memberId: String): String? =
        directory.bundleOf(memberId)?.let { SafetyNumber.of(directory.selfBundle, it) }

    companion object {
        const val SAFETY_NUMBERS: Boolean = {{config.safetyNumbers}}
        const val HOLD_ON_KEY_CHANGE: Boolean = {{config.holdOnKeyChange}}

        private const val PREFS = "axf_e2e_keys"
        private const val MASTER_KEY = "android-keystore://axf_e2e_master"

        fun create(context: Context, selfId: String): TinkEnvelopeCodec {
            HybridConfig.register()
            SignatureConfig.register()
            val hybrid = keyset(context, "hybrid", "DHKEM_X25519_HKDF_SHA256_HKDF_SHA256_AES_256_GCM")
            val signing = keyset(context, "signing", "ED25519")
            val self = KeyBundle(
                memberId = selfId,
                encryptionKey = TinkJsonProtoKeysetFormat.serializeKeysetWithoutSecret(hybrid.publicKeysetHandle),
                verifyKey = TinkJsonProtoKeysetFormat.serializeKeysetWithoutSecret(signing.publicKeysetHandle),
            )
            return TinkEnvelopeCodec(
                selfId = selfId,
                decrypt = hybrid.getPrimitive(HybridDecrypt::class.java),
                sign = signing.getPrimitive(PublicKeySign::class.java),
                directory = KeyDirectory(context, self),
            )
        }

        private fun keyset(context: Context, name: String, template: String): KeysetHandle =
            AndroidKeysetManager.Builder()
                .withSharedPref(context, "axf_e2e_$name", PREFS)
                .withKeyTemplate(KeyTemplates.get(template))
                .withMasterKeyUri(MASTER_KEY)
                .build()
                .keysetHandle

        private fun publicHandle(serialized: String): KeysetHandle =
            TinkJsonProtoKeysetFormat.parseKeysetWithoutSecret(serialized)

        private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    }
}
