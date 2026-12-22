package ai.amberx.phoneconnect.overlaymenu

import ai.amberx.axf.phoneconnect.link.LinkRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The recorders' state words reach the menu and the console in the contract's own (overlay-menu@1). */
class OverlayMenuStatesTest {
    @Test fun contractStatesPassThrough() {
        for (s in OverlayMenu.STATES) assertEquals(s, OverlayMenu.normalState(s))
    }

    @Test fun recorderWordsBecomeContractStates() {
        assertEquals(OverlayMenu.ON, OverlayMenu.normalState("recording"))
        assertEquals(OverlayMenu.ON, OverlayMenu.normalState("stopping"))
        assertEquals(OverlayMenu.OFF, OverlayMenu.normalState("idle"))
        assertEquals(OverlayMenu.OFF, OverlayMenu.normalState("stopped"))
    }

    @Test fun anythingElseIsDropped() {
        assertNull(OverlayMenu.normalState(null))
        assertNull(OverlayMenu.normalState(""))
        assertNull(OverlayMenu.normalState("paused"))
    }

    @Test fun thePhoneTellsTheConsoleItHasTheOverlayMenu() {
        // without this capability the console refuses every overlay.* command ("install the current app")
        assertTrue("overlay-menu@1" in LinkRules.CAPABILITIES)
    }

    @Test fun everyRecorderNamesThePermissionItsStartNeeds() {
        for (id in listOf(OverlayMenu.CALL_RECORD, OverlayMenu.BG_VIDEO, OverlayMenu.BG_AUDIO)) {
            assertTrue("$id names a permission", OverlayMenu.item(id)!!.permissions.isNotEmpty())
        }
        assertTrue(OverlayMenu.item(OverlayMenu.MIC_MUTE)!!.permissions.isEmpty())
    }
}
