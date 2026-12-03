package {{package}}.location.group

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import {{package}}.location.LocationFix
import {{package}}.location.map.MapMarker
import {{package}}.location.map.cameraToFit

class GroupMemberTest {
    private val minute = 60_000L

    private fun member(timeMs: Long, sharing: Boolean = true, battery: Int? = null) =
        MemberLocation(memberId = "a", name = "Alex", lat = 1.0, lng = 2.0, timeMs = timeMs, batteryPct = battery, sharing = sharing)

    private fun fix(lat: Double, seconds: Long) =
        LocationFix(lat, 0.0, accuracyM = 5f, timeMs = seconds * 1000, elapsedNanos = seconds * 1_000_000_000L)

    @Test fun freshMemberIsNotStale() {
        assertFalse(member(timeMs = 0).isStale(now = 2 * minute, staleAfterMs = 10 * minute))
    }

    @Test fun oldMemberIsStale() {
        assertTrue(member(timeMs = 0).isStale(now = 11 * minute, staleAfterMs = 10 * minute))
    }

    @Test fun pausedMemberIsAlwaysStale() {
        assertTrue(member(timeMs = 0, sharing = false).isStale(now = 0, staleAfterMs = 10 * minute))
    }

    @Test fun statusLineShowsPauseAgeAndBattery() {
        assertEquals("Paused · 5 min ago · 40%", member(timeMs = 0, sharing = false, battery = 40).statusLine(now = 5 * minute))
    }

    @Test fun firstFixIsAlwaysShared() {
        assertTrue(shouldShare(null, null, fix(0.0, 0), intervalMs = 30_000))
    }

    @Test fun fixesInsideTheIntervalAreHeldBack() {
        assertFalse(shouldShare(0L, fix(0.0, 0), fix(0.0, 10), intervalMs = 30_000))
    }

    @Test fun fixAfterTheIntervalIsShared() {
        assertTrue(shouldShare(0L, fix(0.0, 0), fix(0.0, 30), intervalMs = 30_000))
    }

    @Test fun bigMoveIsSharedEarlyButNotFasterThanFiveSeconds() {
        val start = fix(0.0, 0)
        // 0.001 degrees of latitude is about 111 m.
        assertFalse(shouldShare(0L, start, fix(0.001, 3), intervalMs = 30_000))
        assertTrue(shouldShare(0L, start, fix(0.001, 6), intervalMs = 30_000))
    }

    @Test fun cameraFitsAllMarkers() {
        val cam = cameraToFit(listOf(MapMarker("a", "A", 10.0, 20.0), MapMarker("b", "B", 10.02, 20.04)))!!
        assertEquals(10.01, cam.lat, 1e-9)
        assertEquals(20.02, cam.lng, 1e-9)
        assertTrue(cam.zoom in 2.0..17.0)
    }

    @Test fun noMarkersNoCamera() {
        assertEquals(null, cameraToFit(emptyList()))
    }
}
