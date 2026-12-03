package {{package}}.location.geofence

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import {{package}}.location.LocationFix

class GeofenceEvaluatorTest {
    private val degPerMetre = 1.0 / 111_195.0
    private val home = Geofence(id = "home", name = "Home", lat = 0.0, lng = 0.0, radiusM = 100.0)
    private val minute = 60.0

    private fun at(metresNorth: Double, seconds: Double, accuracy: Float = 10f) = LocationFix(
        lat = metresNorth * degPerMetre,
        lng = 0.0,
        accuracyM = accuracy,
        timeMs = (seconds * 1000).toLong(),
        elapsedNanos = (seconds * 1e9).toLong(),
    )

    private fun transitions(events: List<GeofenceEvent>) = events.map { it.transition }

    @Test fun firstFixSetsStateWithoutAnAlert() {
        val e = GeofenceEvaluator(dwellMs = Long.MAX_VALUE)
        assertTrue(e.onFix(listOf(home), at(0.0, 0.0)).isEmpty())
        assertEquals(true, e.isInside("home"))
    }

    @Test fun leavingAndComingBack() {
        val e = GeofenceEvaluator(dwellMs = Long.MAX_VALUE)
        e.onFix(listOf(home), at(0.0, 0.0))
        assertEquals(listOf(Transition.EXIT), transitions(e.onFix(listOf(home), at(300.0, 60.0))))
        assertEquals(listOf(Transition.ENTER), transitions(e.onFix(listOf(home), at(10.0, 120.0))))
    }

    @Test fun jitterAtTheEdgeDoesNotFlap() {
        val e = GeofenceEvaluator(dwellMs = Long.MAX_VALUE)
        e.onFix(listOf(home), at(0.0, 0.0))
        // 30 m accuracy gives a band from 85 m to 115 m where nothing changes.
        assertTrue(e.onFix(listOf(home), at(105.0, 10.0, accuracy = 30f)).isEmpty())
        assertTrue(e.onFix(listOf(home), at(95.0, 20.0, accuracy = 30f)).isEmpty())
        assertEquals(listOf(Transition.EXIT), transitions(e.onFix(listOf(home), at(120.0, 30.0, accuracy = 30f))))
    }

    @Test fun fixLessAccurateThanTheRadiusDecidesNothing() {
        val e = GeofenceEvaluator(dwellMs = Long.MAX_VALUE)
        e.onFix(listOf(home), at(0.0, 0.0))
        assertTrue(e.onFix(listOf(home), at(5_000.0, 10.0, accuracy = 500f)).isEmpty())
        assertEquals(true, e.isInside("home"))
    }

    @Test fun longStayFiresOnce() {
        val e = GeofenceEvaluator(dwellMs = 30 * 60_000L)
        e.onFix(listOf(home), at(500.0, 0.0))
        assertEquals(listOf(Transition.ENTER), transitions(e.onFix(listOf(home), at(0.0, minute))))
        assertTrue(e.onFix(listOf(home), at(0.0, 20 * minute)).isEmpty())
        assertEquals(listOf(Transition.DWELL), transitions(e.onFix(listOf(home), at(0.0, 31 * minute))))
        assertTrue(e.onFix(listOf(home), at(0.0, 60 * minute)).isEmpty())
    }

    @Test fun removedPlaceIsForgotten() {
        val e = GeofenceEvaluator(dwellMs = Long.MAX_VALUE)
        e.onFix(listOf(home), at(0.0, 0.0))
        e.onFix(emptyList(), at(0.0, 10.0))
        assertEquals(null, e.isInside("home"))
    }

    @Test fun eventFilter() {
        assertTrue(wanted("enter-exit", Transition.ENTER))
        assertTrue(wanted("enter-exit", Transition.EXIT))
        assertFalse(wanted("enter-exit", Transition.DWELL))
        assertFalse(wanted("enter", Transition.EXIT))
        assertFalse(wanted("exit", Transition.ENTER))
        assertTrue(wanted("all", Transition.DWELL))
    }

    @Test fun eventText() {
        assertEquals("Arrived at Home", GeofenceEvent("home", "Home", Transition.ENTER, 0).text)
        assertEquals("Left Home", GeofenceEvent("home", "Home", Transition.EXIT, 0).text)
    }
}
