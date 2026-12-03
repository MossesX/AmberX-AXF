package {{package}}.features.comms.e2e

import java.security.MessageDigest

/** Holds the live codec when End-to-end encryption is on, for screens that show keys. */
object E2e {
    @Volatile
    var codec: TinkEnvelopeCodec? = null
}

/**
 * A 60-digit number derived from both members' public bundles, shown as 12 groups of 5.
 * Order-independent, so both phones show the same digits.
 */
object SafetyNumber {
    fun of(a: KeyBundle, b: KeyBundle): String {
        val (first, second) = listOf(a, b).sortedBy { it.memberId }
        val digest = MessageDigest.getInstance("SHA-512")
        listOf(first, second).forEach { bundle ->
            digest.update(bundle.memberId.toByteArray())
            digest.update(0)
            digest.update(bundle.encryptionKey.toByteArray())
            digest.update(0)
            digest.update(bundle.verifyKey.toByteArray())
            digest.update(0)
        }
        val hash = digest.digest()
        return (0 until 12).joinToString(" ") { group ->
            val chunk = (0 until 5).fold(0L) { acc, i -> (acc shl 8) or (hash[group * 5 + i].toLong() and 0xff) }
            (chunk % 100_000).toString().padStart(5, '0')
        }
    }
}
