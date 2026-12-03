package {{package}}.location

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import androidx.core.content.getSystemService
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow

/** Location source: the plain Android LocationManager. For phones without Google Play services. */
fun createLocationSource(context: Context): LocationSource = AndroidLocationSource(context.applicationContext)

private class AndroidLocationSource(context: Context) : LocationSource {
    private val manager: LocationManager = requireNotNull(context.getSystemService()) { "No LocationManager on this device" }

    /** GPS for high accuracy; network (Wi-Fi/cell) otherwise. Falls back to whichever is enabled. */
    private fun providersFor(accuracy: String): List<String> {
        val wanted = if (accuracy == "high") listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
        else listOf(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER)
        val enabled = wanted.filter { runCatching { manager.isProviderEnabled(it) }.getOrDefault(false) }
        return if (accuracy == "high") enabled else enabled.take(1)
    }

    @SuppressLint("MissingPermission") // The tracking service checks the permission before collecting.
    override fun fixes(request: LocationRequestSpec): Flow<LocationFix> = callbackFlow {
        val providers = providersFor(request.accuracy)
        if (providers.isEmpty()) {
            close(IllegalStateException("Location is turned off on this phone"))
            return@callbackFlow
        }
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) { trySend(location.toFix()) }
            override fun onProviderEnabled(provider: String) = Unit
            override fun onProviderDisabled(provider: String) = Unit
            @Deprecated("Required on API < 29")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
        }
        providers.forEach { manager.requestLocationUpdates(it, request.intervalMs, request.minDistanceM, listener, Looper.getMainLooper()) }
        awaitClose { manager.removeUpdates(listener) }
    }

    @SuppressLint("MissingPermission")
    override suspend fun lastKnown(): LocationFix? = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
        .mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }
        .maxByOrNull { it.elapsedRealtimeNanos }
        ?.toFix()
}
