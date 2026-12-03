package {{package}}.features.safety.link

import java.security.MessageDigest
import java.security.SecureRandom

/**
 * The one-time code a parent reads out or shows to the child. Letters and digits that are easy
 * to confuse (0/O, 1/I/L) are left out so it can be spoken or typed without mistakes.
 */
object PairingCode {
    const val LENGTH = 8
    private const val ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    private val random = SecureRandom()

    fun generate(): String = buildString { repeat(LENGTH) { append(ALPHABET[random.nextInt(ALPHABET.length)]) } }

    /** Upper-cases and strips spaces and dashes; null when what is left is not a valid code. */
    fun normalize(input: String): String? {
        val cleaned = input.uppercase().filter { it != ' ' && it != '-' }
        return cleaned.takeIf { it.length == LENGTH && it.all { c -> c in ALPHABET } }
    }

    /** Shown as two groups of four: ABCD-EFGH. */
    fun display(code: String): String = code.chunked(4).joinToString("-")

    /** The relay group both devices meet in. The relay sees this hash, never the code itself. */
    fun meetingGroup(code: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest("safety-link:$code".toByteArray())
        return "link-" + digest.take(16).joinToString("") { "%02x".format(it) }
    }

    fun isExpired(createdAt: Long, now: Long, minutes: Int): Boolean = now - createdAt > minutes * 60_000L
}
