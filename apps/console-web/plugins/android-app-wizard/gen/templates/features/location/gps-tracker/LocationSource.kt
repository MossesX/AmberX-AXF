package {{package}}.location

import android.location.Location
import android.os.Build
import kotlinx.coroutines.flow.Flow

/** What the tracker asks the location source for. [accuracy] is `high`, `balanced` or `low`. */
data class LocationRequestSpec(val intervalMs: Long, val minDistanceM: Float, val accuracy: String)

/**
 * A stream of fixes. Two implementations ship, one is generated into PlatformSource.kt depending on the wizard's
 * "Location source": Google Play services (fused) or the plain Android LocationManager. Both expose
 * [createLocationSource] so nothing else changes.
 */
interface LocationSource {
    /** Cold flow: collecting starts updates, cancelling stops them. Callers must hold a location permission. */
    fun fixes(request: LocationRequestSpec): Flow<LocationFix>

    /** The most recent fix the system has, without starting the radio. Null when there is none. */
    suspend fun lastKnown(): LocationFix?
}

internal fun Location.toFix(): LocationFix = LocationFix(
    lat = latitude,
    lng = longitude,
    accuracyM = if (hasAccuracy()) accuracy else null,
    timeMs = time,
    elapsedNanos = elapsedRealtimeNanos,
    speedMps = if (hasSpeed()) speed else null,
    speedAccuracyMps = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && hasSpeedAccuracy()) speedAccuracyMetersPerSecond else null,
    bearingDeg = if (hasBearing()) bearing else null,
    altitudeM = if (hasAltitude()) altitude else null,
    provider = provider ?: "",
)
