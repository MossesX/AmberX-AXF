package {{package}}.location

import org.junit.Assert.assertEquals
import org.junit.Test

class LocationFixTest {
    private fun fix(lat: Double, lng: Double) = LocationFix(lat, lng, accuracyM = 5f, timeMs = 0, elapsedNanos = 0)

    @Test fun distanceOfOneDegreeOfLatitudeIsAbout111Km() {
        assertEquals(111_195.0, fix(0.0, 0.0).distanceTo(fix(1.0, 0.0)), 50.0)
    }

    @Test fun distanceIsZeroForTheSamePoint() {
        assertEquals(0.0, fix(48.1, 11.5).distanceTo(fix(48.1, 11.5)), 1e-9)
    }

    @Test fun knownCityPairDistance() {
        // London to Paris, about 343.5 km.
        assertEquals(343_500.0, fix(51.5074, -0.1278).distanceTo(fix(48.8566, 2.3522)), 1_500.0)
    }

    @Test fun speedUnitsRoundTrip() {
        assertEquals(36.0, Units.METRIC.speedFromMps(10.0), 1e-9)
        assertEquals(22.369, Units.IMPERIAL.speedFromMps(10.0), 1e-3)
        assertEquals(10.0, Units.IMPERIAL.speedToMps(Units.IMPERIAL.speedFromMps(10.0)), 1e-9)
    }

    @Test fun distanceFormatting() {
        assertEquals("850 m", Units.METRIC.formatDistance(850.0))
        assertEquals("1.5 km", Units.METRIC.formatDistance(1500.0))
        assertEquals("164 ft", Units.IMPERIAL.formatDistance(50.0))
        assertEquals("1.0 mi", Units.IMPERIAL.formatDistance(1609.344))
    }

    @Test fun unknownUnitsFallBackToMetric() {
        assertEquals(Units.METRIC, Units.of("parsecs"))
        assertEquals(Units.IMPERIAL, Units.of("imperial"))
    }

    @Test fun agoText() {
        assertEquals("just now", ago(1_000, now = 5_000))
        assertEquals("30s ago", ago(0, now = 30_000))
        assertEquals("5 min ago", ago(0, now = 300_000))
    }
}
