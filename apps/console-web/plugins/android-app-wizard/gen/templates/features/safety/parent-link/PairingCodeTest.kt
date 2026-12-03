package {{package}}.features.safety.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingCodeTest {
    @Test
    fun generatedCodesAreValidAndDiffer() {
        val a = PairingCode.generate()
        val b = PairingCode.generate()
        assertEquals(PairingCode.LENGTH, a.length)
        assertEquals(a, PairingCode.normalize(a))
        assertNotEquals(a, b)
    }

    @Test
    fun normalizeAcceptsSpokenAndTypedForms() {
        assertEquals("ABCDEFGH", PairingCode.normalize("abcd-efgh"))
        assertEquals("ABCDEFGH", PairingCode.normalize(" ABCD EFGH "))
        assertNull(PairingCode.normalize("ABCD"))
        assertNull(PairingCode.normalize("ABCD-EFG0"))
    }

    @Test
    fun meetingGroupHidesTheCode() {
        val group = PairingCode.meetingGroup("ABCDEFGH")
        assertFalse(group.contains("ABCDEFGH"))
        assertEquals(group, PairingCode.meetingGroup("ABCDEFGH"))
        assertNotEquals(group, PairingCode.meetingGroup("ABCDEFGJ"))
    }

    @Test
    fun codesExpire() {
        assertFalse(PairingCode.isExpired(0, 9 * 60_000L, 10))
        assertTrue(PairingCode.isExpired(0, 11 * 60_000L, 10))
    }

    @Test
    fun onlyLinkedParentsCountAsParents() {
        val state = LinkState(
            role = FamilyRole.CHILD,
            links = listOf(FamilyLink("p1", "Sam", FamilyRole.PARENT, 0), FamilyLink("c2", "Ava", FamilyRole.CHILD, 0)),
        )
        assertTrue(state.isParent("p1"))
        assertFalse(state.isParent("c2"))
        assertFalse(state.isParent("stranger"))
    }
}
