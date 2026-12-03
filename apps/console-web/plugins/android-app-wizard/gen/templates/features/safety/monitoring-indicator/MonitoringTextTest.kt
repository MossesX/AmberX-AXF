package {{package}}.features.safety.indicator

import org.junit.Assert.assertEquals
import org.junit.Test

class MonitoringTextTest {
    @Test
    fun namesWhatAndWho() {
        val active = listOf(ActiveWatch(MonitoringKind.LOCATION, "Sam"), ActiveWatch(MonitoringKind.SPEED, "Sam"))
        assertEquals("Sam can see or hear this phone's location and speed.", MonitoringText.describe(active, showWho = true))
        assertEquals("A linked parent can see or hear this phone's location and speed.", MonitoringText.describe(active, showWho = false))
    }

    @Test
    fun microphoneAloneSaysListening() {
        val active = listOf(ActiveWatch(MonitoringKind.MICROPHONE, "Sam"))
        assertEquals("Sam is listening through this phone's microphone.", MonitoringText.describe(active, showWho = true))
    }

    @Test
    fun listsEverythingInAFixedOrder() {
        val active = listOf(ActiveWatch(MonitoringKind.MICROPHONE, "Sam"), ActiveWatch(MonitoringKind.LOCATION, "Kim"), ActiveWatch(MonitoringKind.SPEED, "Kim"))
        assertEquals("Sam and Kim can see or hear this phone's location, speed and microphone.", MonitoringText.describe(active, showWho = true))
    }

    @Test
    fun emptyIsPlain() {
        assertEquals("Nothing is being monitored.", MonitoringText.describe(emptyList(), showWho = true))
    }
}
