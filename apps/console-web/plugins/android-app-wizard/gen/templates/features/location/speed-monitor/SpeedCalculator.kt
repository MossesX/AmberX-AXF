package {{package}}.location.speed

import {{package}}.location.LocationFix

/** Speed monitor options picked in the wizard. Generated; change them in the wizard and regenerate. */
object SpeedSettings {
    const val LIMIT_ALERT: Boolean = {{config.limitAlert}}
    /** In the GPS tracker's units (km/h or mph). */
    val SPEED_LIMIT: Double = ({{config.speedLimit}}).toDouble()
    const val LIMIT_HOLD_S: Int = {{config.limitHoldSeconds}}
    const val SMOOTHING: String = {{config.smoothing}}
    val MAX_ACCURACY_M: Float = ({{config.maxAccuracy}}).toFloat()
    /** In the GPS tracker's units (km/h or mph). */
    val STILL_BELOW: Double = ({{config.stillBelow}}).toDouble()

    /** Weight of the newest reading in the moving average: 1 = raw, smaller = smoother but slower. */
    fun alpha(smoothing: String): Double = when (smoothing) {
        "off" -> 1.0
        "light" -> 0.6
        "strong" -> 0.2
        else -> 0.35
    }
}

/** Everything in metres, seconds and metres per second; the UI converts to the user's units. */
data class SpeedRules(
    val alpha: Double = 0.35,
    val maxAccuracyM: Float = 30f,
    val stillBelowMps: Double = 0.5,
    /** Null = no limit alert. */
    val limitMps: Double? = null,
    val limitHoldMs: Long = 10_000,
    /** Readings above this are GPS glitches, not real speed (about 400 km/h). */
    val implausibleMps: Double = 110.0,
)

data class SpeedState(
    val currentMps: Double = 0.0,
    val maxMps: Double = 0.0,
    /** Distance over time spent moving, so stops at traffic lights do not drag the average down. */
    val averageMps: Double = 0.0,
    val distanceM: Double = 0.0,
    val movingMs: Long = 0,
    val overLimit: Boolean = false,
    /** True only on the fix where [overLimit] turned on: post the alert once, not on every fix. */
    val limitJustExceeded: Boolean = false,
    /** False until the first usable fix. */
    val hasFix: Boolean = false,
    /** How the last reading was obtained: "sensor" (the phone's Doppler speed) or "distance" (between fixes). */
    val source: String = "",
)

/**
 * Speed from location fixes. Prefers the phone's own speed reading (GPS Doppler, accurate to a few tenths of a m/s)
 * when it is there and its reported error is small; otherwise uses distance between consecutive fixes over the
 * monotonic time between them. Fixes less accurate than [SpeedRules.maxAccuracyM] are ignored, implausible jumps are
 * dropped, the result is smoothed, and anything under [SpeedRules.stillBelowMps] reads as standing still.
 *
 * Plain Kotlin with no Android types: unit-tested on the JVM.
 */
class SpeedCalculator(var rules: SpeedRules = SpeedRules()) {
    private var prev: LocationFix? = null
    private var smoothed: Double? = null
    private var overSinceNanos: Long? = null
    var state: SpeedState = SpeedState()
        private set

    fun reset() {
        prev = null
        smoothed = null
        overSinceNanos = null
        state = SpeedState()
    }

    fun onFix(fix: LocationFix): SpeedState {
        val accuracy = fix.accuracyM
        if (accuracy != null && accuracy > rules.maxAccuracyM) return state.copy(limitJustExceeded = false)

        val last = prev
        val dtNanos = if (last != null) fix.elapsedNanos - last.elapsedNanos else 0L
        if (last != null && dtNanos <= 0L) return state.copy(limitJustExceeded = false) // duplicate or out-of-order fix
        val dtS = dtNanos / 1e9
        val moved = if (last != null) fix.distanceTo(last) else 0.0

        val sensor = fix.speedMps?.toDouble()?.takeIf { s ->
            val err = fix.speedAccuracyMps?.toDouble()
            s >= 0 && (err == null || err <= maxOf(1.0, s * 0.5))
        }
        val (raw, source) = when {
            sensor != null -> sensor to "sensor"
            last != null -> moved / dtS to "distance"
            else -> {
                prev = fix
                state = state.copy(hasFix = true)
                return state
            }
        }
        if (raw > rules.implausibleMps) return state.copy(limitJustExceeded = false)

        val s = smoothed?.let { rules.alpha * raw + (1 - rules.alpha) * it } ?: raw
        smoothed = s
        val current = if (s < rules.stillBelowMps) 0.0 else s
        val moving = current > 0.0 && last != null

        val distance = state.distanceM + if (moving) moved else 0.0
        val movingMs = state.movingMs + if (moving) (dtNanos / 1_000_000) else 0L
        val average = if (movingMs > 0) distance / (movingMs / 1000.0) else 0.0

        // Over the limit only after it has held for limitHoldMs; back under once 3% below, so it does not flicker.
        val limit = rules.limitMps
        var over = state.overLimit
        if (limit == null) {
            over = false
            overSinceNanos = null
        } else if (current > limit) {
            val since = overSinceNanos ?: fix.elapsedNanos.also { overSinceNanos = it }
            if ((fix.elapsedNanos - since) / 1_000_000 >= rules.limitHoldMs) over = true
        } else if (current < limit * 0.97) {
            over = false
            overSinceNanos = null
        }

        prev = fix
        state = SpeedState(
            currentMps = current,
            maxMps = maxOf(state.maxMps, current),
            averageMps = average,
            distanceM = distance,
            movingMs = movingMs,
            overLimit = over,
            limitJustExceeded = over && !state.overLimit,
            hasFix = true,
            source = source,
        )
        return state
    }
}
