package {{package}}.features.safety.listen

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ListenRulesTest {
    private val ok = ListenChecks(fromLinkedParent = true, consented = true, noticeVisible = true, microphoneGranted = true, endToEnd = true)

    @Test
    fun startsOnlyWhenEverythingHolds() {
        assertNull(ListenRules.refusal(ok))
    }

    @Test
    fun everySingleMissingConditionRefuses() {
        assertNotNull(ListenRules.refusal(ok.copy(fromLinkedParent = false)))
        assertNotNull(ListenRules.refusal(ok.copy(consented = false)))
        assertNotNull(ListenRules.refusal(ok.copy(noticeVisible = false)))
        assertNotNull(ListenRules.refusal(ok.copy(microphoneGranted = false)))
        assertNotNull(ListenRules.refusal(ok.copy(endToEnd = false)))
        assertNotNull(ListenRules.refusal(ok.copy(alreadyListening = true)))
    }

    @Test
    fun autoModeStillAsksWhenTheAppIsHidden() {
        assertTrue(ListenRules.shouldAsk("ask", appVisible = true))
        assertTrue(ListenRules.shouldAsk("auto", appVisible = false))
        assertFalse(ListenRules.shouldAsk("auto", appVisible = true))
    }

    @Test
    fun timeLimit() {
        assertFalse(ListenRules.timeLimitReached(0, 4 * 60_000L, 5))
        assertTrue(ListenRules.timeLimitReached(0, 5 * 60_000L, 5))
    }

    @Test
    fun frameIsATenthOfASecond() {
        assertEquals(3200, ListenProtocol.frameBytes(16_000))
    }
}
