package {{package}}.location.speed

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import {{package}}.location.LocationFix

class SpeedCalculatorTest {
    /** 0.0001 degrees of latitude is about 11.12 m. */
    private val degPerMetre = 1.0 / 111_195.0

    private fun fix(metresNorth: Double, seconds: Double, accuracy: Float = 5f, speed: Float? = null, speedAcc: Float? = null) = LocationFix(
        lat = metresNorth * degPerMetre,
        lng = 0.0,
        accuracyM = accuracy,
        timeMs = (seconds * 1000).toLong(),
        elapsedNanos = (seconds * 1e9).toLong(),
        speedMps = speed,
        speedAccuracyMps = speedAcc,
    )

    private val raw = SpeedRules(alpha = 1.0, stillBelowMps = 0.5)

    @Test fun firstFixHasNoSpeedYet() {
        val s = SpeedCalculator(raw).onFix(fix(0.0, 0.0))
        assertTrue(s.hasFix)
        assertEquals(0.0, s.currentMps, 1e-9)
    }

    @Test fun speedFromDistanceOverTime() {
        val c = SpeedCalculator(raw)
        c.onFix(fix(0.0, 0.0))
        val s = c.onFix(fix(100.0, 10.0))
        assertEquals(10.0, s.currentMps, 0.05)
        assertEquals("distance", s.source)
    }

    @Test fun sensorSpeedIsPreferredWhenTrustworthy() {
        val c = SpeedCalculator(raw)
        c.onFix(fix(0.0, 0.0))
        val s = c.onFix(fix(100.0, 10.0, speed = 12f, speedAcc = 0.5f))
        assertEquals(12.0, s.currentMps, 1e-6)
        assertEquals("sensor", s.source)
    }

    @Test fun sensorSpeedWithLargeErrorFallsBackToDistance() {
        val c = SpeedCalculator(raw)
        c.onFix(fix(0.0, 0.0))
        val s = c.onFix(fix(100.0, 10.0, speed = 3f, speedAcc = 4f))
        assertEquals(10.0, s.currentMps, 0.05)
    }

    @Test fun inaccurateFixesAreIgnored() {
        val c = SpeedCalculator(raw.copy(maxAccuracyM = 30f))
        c.onFix(fix(0.0, 0.0))
        val before = c.onFix(fix(100.0, 10.0))
        val after = c.onFix(fix(5_000.0, 11.0, accuracy = 300f))
        assertEquals(before.currentMps, after.currentMps, 1e-9)
    }

    @Test fun implausibleJumpIsDropped() {
        val c = SpeedCalculator(raw)
        c.onFix(fix(0.0, 0.0))
        c.onFix(fix(100.0, 10.0))
        val s = c.onFix(fix(5_100.0, 11.0)) // 5 km in 1 s
        assertEquals(10.0, s.currentMps, 0.05)
    }

    @Test fun gpsDriftWhileStandingStillReadsZero() {
        val c = SpeedCalculator(raw.copy(stillBelowMps = 1.0))
        c.onFix(fix(0.0, 0.0))
        val s = c.onFix(fix(3.0, 10.0)) // 0.3 m/s of drift
        assertEquals(0.0, s.currentMps, 1e-9)
        assertEquals(0.0, s.distanceM, 1e-9)
    }

    @Test fun smoothingDampsASpike() {
        val c = SpeedCalculator(raw.copy(alpha = 0.5))
        c.onFix(fix(0.0, 0.0))
        c.onFix(fix(100.0, 10.0)) // 10 m/s
        val s = c.onFix(fix(400.0, 20.0)) // 30 m/s raw
        assertEquals(20.0, s.currentMps, 0.1)
    }

    @Test fun maxAverageAndDistance() {
        val c = SpeedCalculator(raw)
        c.onFix(fix(0.0, 0.0))
        c.onFix(fix(100.0, 10.0)) // 10 m/s
        c.onFix(fix(400.0, 20.0)) // 30 m/s
        val s = c.onFix(fix(400.0, 60.0)) // stopped 40 s
        assertEquals(30.0, s.maxMps, 0.1)
        assertEquals(400.0, s.distanceM, 1.0)
        assertEquals(20.0, s.averageMps, 0.2) // 400 m over 20 s moving; the stop does not count
    }

    @Test fun limitNeedsToHoldBeforeAlerting() {
        val c = SpeedCalculator(raw.copy(limitMps = 20.0, limitHoldMs = 10_000))
        c.onFix(fix(0.0, 0.0))
        val first = c.onFix(fix(250.0, 10.0)) // 25 m/s
        assertFalse(first.overLimit)
        val second = c.onFix(fix(500.0, 20.0)) // still 25 m/s, 10 s over
        assertTrue(second.overLimit)
        assertTrue(second.limitJustExceeded)
        val third = c.onFix(fix(750.0, 30.0))
        assertTrue(third.overLimit)
        assertFalse("alert fires once", third.limitJustExceeded)
    }

    @Test fun limitClearsOnlyWellBelow() {
        val c = SpeedCalculator(raw.copy(limitMps = 20.0, limitHoldMs = 0))
        c.onFix(fix(0.0, 0.0))
        assertTrue(c.onFix(fix(250.0, 10.0)).overLimit) // 25
        assertTrue("19.8 is within the 3% band", c.onFix(fix(448.0, 20.0)).overLimit) // 19.8
        assertFalse(c.onFix(fix(598.0, 30.0)).overLimit) // 15
    }

    @Test fun duplicateFixIsIgnored() {
        val c = SpeedCalculator(raw)
        c.onFix(fix(0.0, 0.0))
        val a = c.onFix(fix(100.0, 10.0))
        val b = c.onFix(fix(100.0, 10.0))
        assertEquals(a, b.copy(limitJustExceeded = a.limitJustExceeded))
    }

    @Test fun resetClearsTheTrip() {
        val c = SpeedCalculator(raw)
        c.onFix(fix(0.0, 0.0))
        c.onFix(fix(100.0, 10.0))
        c.reset()
        assertEquals(SpeedState(), c.state)
    }
}
