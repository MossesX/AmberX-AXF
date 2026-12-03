package {{package}}.location

import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * One location reading, free of Android types so the speed, group and geofence logic is plain Kotlin and unit-tested on
 * the JVM. [speedMps] / [bearingDeg] / [accuracyM] are null when the source did not report them.
 */
data class LocationFix(
    val lat: Double,
    val lng: Double,
    val accuracyM: Float?,
    val timeMs: Long,
    /** Monotonic clock (SystemClock.elapsedRealtimeNanos) at the fix; use it, not [timeMs], for intervals. */
    val elapsedNanos: Long,
    val speedMps: Float? = null,
    /** One-sigma error of [speedMps] (Android 8+). Lets the speed monitor decide whether to trust the reading. */
    val speedAccuracyMps: Float? = null,
    val bearingDeg: Float? = null,
    val altitudeM: Double? = null,
    val provider: String = "",
) {
    /** Great-circle distance to [other] in metres. */
    fun distanceTo(other: LocationFix): Double = Geo.distanceMeters(lat, lng, other.lat, other.lng)
}

object Geo {
    private const val EARTH_RADIUS_M = 6_371_008.8

    /** Haversine distance in metres. Accurate to well under 0.5% at the distances tracking deals with. */
    fun distanceMeters(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val p1 = Math.toRadians(lat1)
        val p2 = Math.toRadians(lat2)
        val dp = p2 - p1
        val dl = Math.toRadians(lng2 - lng1)
        val h = sin(dp / 2).pow(2) + cos(p1) * cos(p2) * sin(dl / 2).pow(2)
        return 2 * EARTH_RADIUS_M * asin(sqrt(h.coerceIn(0.0, 1.0)))
    }
}

/** Distance and speed units picked in the wizard (and changeable in the app's Settings). */
enum class Units(val id: String, val speedLabel: String, val distanceLabel: String, val smallDistanceLabel: String) {
    METRIC("metric", "km/h", "km", "m"),
    IMPERIAL("imperial", "mph", "mi", "ft");

    /** Metres per second to this unit's speed (km/h or mph). */
    fun speedFromMps(mps: Double): Double = when (this) {
        METRIC -> mps * 3.6
        IMPERIAL -> mps * 2.236_936_292
    }

    /** This unit's speed (km/h or mph) to metres per second. */
    fun speedToMps(value: Double): Double = when (this) {
        METRIC -> value / 3.6
        IMPERIAL -> value / 2.236_936_292
    }

    fun formatSpeed(mps: Double): String = "${speedFromMps(mps).toInt()} $speedLabel"

    /** Short distance text: metres/feet under 1 km/0.2 mi, then km/mi with one decimal. */
    fun formatDistance(meters: Double): String = when (this) {
        METRIC -> if (meters < 1000) "${meters.toInt()} m" else String.format(java.util.Locale.ROOT, "%.1f km", meters / 1000)
        IMPERIAL -> {
            val miles = meters / 1609.344
            if (miles < 0.2) "${(meters * 3.280_84).toInt()} ft" else String.format(java.util.Locale.ROOT, "%.1f mi", miles)
        }
    }

    companion object {
        fun of(id: String?): Units = entries.firstOrNull { it.id == id } ?: METRIC
    }
}
