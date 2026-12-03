package {{package}}.location

import android.annotation.SuppressLint
import android.content.Context
import android.os.Looper
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

/** Location source: Google Play services fused provider (GPS, Wi-Fi and cell combined; best battery for the accuracy). */
fun createLocationSource(context: Context): LocationSource = FusedLocationSource(context.applicationContext)

private class FusedLocationSource(context: Context) : LocationSource {
    private val client = LocationServices.getFusedLocationProviderClient(context)

    @SuppressLint("MissingPermission") // The tracking service checks the permission before collecting.
    override fun fixes(request: LocationRequestSpec): Flow<LocationFix> = callbackFlow {
        val priority = when (request.accuracy) {
            "high" -> Priority.PRIORITY_HIGH_ACCURACY
            "low" -> Priority.PRIORITY_LOW_POWER
            else -> Priority.PRIORITY_BALANCED_POWER_ACCURACY
        }
        val req = LocationRequest.Builder(priority, request.intervalMs)
            .setMinUpdateIntervalMillis((request.intervalMs / 2).coerceAtLeast(500))
            .setMinUpdateDistanceMeters(request.minDistanceM)
            .setWaitForAccurateLocation(request.accuracy == "high")
            .build()
        val callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                result.locations.forEach { trySend(it.toFix()) }
            }
        }
        client.requestLocationUpdates(req, callback, Looper.getMainLooper())
            .addOnFailureListener { close(it) }
        awaitClose { client.removeLocationUpdates(callback) }
    }

    @SuppressLint("MissingPermission")
    override suspend fun lastKnown(): LocationFix? = runCatching { client.lastLocation.await()?.toFix() }.getOrNull()
}
