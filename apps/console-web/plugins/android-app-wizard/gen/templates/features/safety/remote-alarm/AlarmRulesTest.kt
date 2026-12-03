package {{package}}.features.safety.alarm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AlarmRulesTest {
    @Test
    fun onlyALinkedParentWithConsentMayRing() {
        assertTrue(AlarmRules.mayRing(fromLinkedParent = true, consented = true))
        assertFalse(AlarmRules.mayRing(fromLinkedParent = false, consented = true))
        assertFalse(AlarmRules.mayRing(fromLinkedParent = true, consented = false))
    }

    @Test
    fun cooldownStopsRepeatAlarms() {
        assertFalse(AlarmRules.coolingDown(0, 1_000, 10))
        assertTrue(AlarmRules.coolingDown(1_000, 5_000, 10))
        assertFalse(AlarmRules.coolingDown(1_000, 11_000, 10))
    }

    @Test
    fun messageIsTrimmedCappedAndDefaults() {
        assertEquals("Call me", AlarmRules.cleanMessage("  ", "Call me"))
        assertEquals("Come back", AlarmRules.cleanMessage(" Come back ", "Call me"))
        assertEquals(AlarmRules.MAX_MESSAGE, AlarmRules.cleanMessage("x".repeat(500), "Call me").length)
    }
}
