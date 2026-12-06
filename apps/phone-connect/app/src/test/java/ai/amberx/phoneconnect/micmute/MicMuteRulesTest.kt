package ai.amberx.phoneconnect.micmute

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MicMuteRulesTest {
    @Test fun actions() {
        assertEquals(true, MicMuteRules.wanted(MicMuteRules.ACTION_TOGGLE, mutedNow = false))
        assertEquals(false, MicMuteRules.wanted(MicMuteRules.ACTION_TOGGLE, mutedNow = true))
        assertEquals(true, MicMuteRules.wanted(MicMuteRules.ACTION_START, mutedNow = true))
        assertEquals(false, MicMuteRules.wanted(MicMuteRules.ACTION_STOP, mutedNow = false))
        assertNull(MicMuteRules.wanted("ai.amberx.phoneconnect.overlay.CALL_RECORD_TOGGLE", mutedNow = false))
        assertNull(MicMuteRules.wanted(null, mutedNow = false))
    }

    @Test fun actionNames() {
        assertEquals("ai.amberx.phoneconnect.overlay.MIC_MUTE_TOGGLE", MicMuteRules.ACTION_TOGGLE)
        assertEquals("ai.amberx.phoneconnect.overlay.MIC_MUTE_START", MicMuteRules.ACTION_START)
        assertEquals("ai.amberx.phoneconnect.overlay.MIC_MUTE_STOP", MicMuteRules.ACTION_STOP)
        assertEquals("ai.amberx.phoneconnect.overlay.STATE", MicMuteRules.ACTION_STATE)
    }

    @Test fun muteReports() {
        val on = MicMuteRules.report(wanted = true, permitted = true, actual = true)
        assertEquals("on", on.state)
        assertEquals("mic-mute", on.item)

        val refused = MicMuteRules.report(wanted = true, permitted = true, actual = false)
        assertEquals("error", refused.state)
        assertTrue(refused.reason.startsWith("unavailable"))

        val noPermission = MicMuteRules.report(wanted = true, permitted = false, actual = false)
        assertEquals("error", noPermission.state)
        assertTrue(noPermission.reason.startsWith("unavailable"))

        assertEquals("error", MicMuteRules.report(wanted = true, permitted = true, actual = null).state)
    }

    @Test fun unmuteReports() {
        assertEquals("off", MicMuteRules.unmuteReport(restoredTo = false, permitted = true, actual = false).state)
        // the mic was muted before the overlay mute: unmute leaves it that way and is not an error
        assertEquals("off", MicMuteRules.unmuteReport(restoredTo = true, permitted = true, actual = true).state)
        // without the permission nothing system-wide changed; the app's own sessions are released
        assertEquals("off", MicMuteRules.unmuteReport(restoredTo = false, permitted = false, actual = true).state)
        val stuck = MicMuteRules.unmuteReport(restoredTo = false, permitted = true, actual = true)
        assertEquals("error", stuck.state)
        assertTrue(stuck.reason.startsWith("unavailable"))
    }

    @Test fun restoreAndReassert() {
        assertFalse(MicMuteRules.restoreTo(null))
        assertTrue(MicMuteRules.restoreTo(true))
        assertFalse(MicMuteRules.restoreTo(false))

        assertTrue(MicMuteRules.shouldReassert(desired = true, actual = false))
        assertFalse(MicMuteRules.shouldReassert(desired = true, actual = true))
        assertFalse(MicMuteRules.shouldReassert(desired = true, actual = null))
        assertFalse(MicMuteRules.shouldReassert(desired = false, actual = false))
    }
}
