package {{package}}.features.safety.consent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConsentRulesTest {
    private val all = SafetyCapability.entries.toList()
    private fun record(version: Int = 1, member: Boolean = true, guardian: Boolean = true, caps: Set<SafetyCapability> = setOf(SafetyCapability.LOCATION)) =
        ConsentRecord(version, agreedAt = 0, memberName = "Ava", guardianName = "Sam", memberAgreed = member, guardianAgreed = guardian, capabilities = caps)

    @Test
    fun nothingIsAllowedWithoutARecord() {
        all.forEach { assertFalse(ConsentRules.allows(null, it, 1, all)) }
    }

    @Test
    fun bothPeopleMustAgree() {
        assertFalse(ConsentRules.isCurrent(record(member = false), 1))
        assertFalse(ConsentRules.isCurrent(record(guardian = false), 1))
        assertTrue(ConsentRules.isCurrent(record(), 1))
    }

    @Test
    fun onlyTheChosenCapabilitiesAreAllowed() {
        val r = record(caps = setOf(SafetyCapability.LOCATION))
        assertTrue(ConsentRules.allows(r, SafetyCapability.LOCATION, 1, all))
        assertFalse(ConsentRules.allows(r, SafetyCapability.MICROPHONE, 1, all))
    }

    @Test
    fun aNewPolicyVersionAsksAgain() {
        assertFalse(ConsentRules.allows(record(version = 1), SafetyCapability.LOCATION, 2, all))
    }

    @Test
    fun aCapabilityTheAppDoesNotAskAboutIsNeverAllowed() {
        val r = record(caps = setOf(SafetyCapability.MICROPHONE))
        assertFalse(ConsentRules.allows(r, SafetyCapability.MICROPHONE, 1, listOf(SafetyCapability.LOCATION)))
        assertEquals(listOf(SafetyCapability.ALARM), ConsentRules.asked(location = false, speed = false, microphone = false, alarm = true, emergency = false))
    }

    @Test
    fun reviewReminder() {
        assertFalse(ConsentRules.reviewDue(record(), 89 * 86_400_000L, 90))
        assertTrue(ConsentRules.reviewDue(record(), 90 * 86_400_000L, 90))
        assertFalse(ConsentRules.reviewDue(record(), Long.MAX_VALUE, 0))
    }
}
