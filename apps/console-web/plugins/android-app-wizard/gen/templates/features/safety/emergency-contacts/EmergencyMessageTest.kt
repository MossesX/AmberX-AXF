package {{package}}.features.safety.emergency

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EmergencyMessageTest {
    private val place = Place(51.50735, -0.12776, 12f, at = 0)

    @Test
    fun textSaysWhoWhyAndWhere() {
        val text = EmergencyMessage.text(EmergencyAlert("Ava", "Sam", "Not answering.", place, appName = "Family"), now = 5 * 60_000L, includeMapLink = true)
        assertTrue(text.startsWith("EMERGENCY ALERT from Sam via Family. Ava may need help: Not answering. "))
        assertTrue(text.contains("5 min ago, within 12 m"))
        assertTrue(text.endsWith("https://maps.google.com/?q=51.50735,-0.12776"))
    }

    @Test
    fun selfAlertSpeaksInFirstPerson() {
        val text = EmergencyMessage.text(EmergencyAlert("Sam", "Sam", "Car accident", null, appName = "Family"), now = 0, includeMapLink = true)
        assertTrue(text.contains("I may need help: Car accident."))
        assertTrue(text.endsWith("Location not available."))
    }

    @Test
    fun coordinatesWithoutALinkWhenTurnedOff() {
        val text = EmergencyMessage.text(EmergencyAlert("Ava", "Sam", "Lost", place, appName = "Family"), now = 0, includeMapLink = false)
        assertFalse(text.contains("https://"))
        assertTrue(text.endsWith("51.50735, -0.12776"))
    }

    @Test
    fun spokenVersionHasNoLink() {
        val spoken = EmergencyMessage.spoken(EmergencyAlert("Ava", "Sam", "Lost", place, appName = "Family"), now = 0)
        assertFalse(spoken.contains("http"))
        assertTrue(spoken.contains("Ava may need help."))
    }

    @Test
    fun phoneNumbers() {
        assertEquals("+15550100199", PhoneNumbers.normalize("+1 (555) 010-0199"))
        assertEquals("5550100199", PhoneNumbers.normalize("555 010 0199"))
        assertNull(PhoneNumbers.normalize("911"))
        assertNull(PhoneNumbers.normalize("call me"))
    }
}
