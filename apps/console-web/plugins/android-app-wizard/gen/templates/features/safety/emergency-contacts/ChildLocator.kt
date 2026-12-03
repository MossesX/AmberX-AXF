package {{package}}.features.safety.emergency

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import {{package}}.features.comms.relay.Comms
import {{package}}.features.safety.consent.ConsentStore
import {{package}}.features.safety.consent.SafetyCapability
import {{package}}.features.safety.link.LinkStore
import {{package}}.features.safety.link.SafetyChannel
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Finds where someone is for an emergency alert.
 *
 * For this phone it reads the last known location. For a linked child it asks their phone, which
 * answers only to a linked parent, only if the family agreed to emergency alerts, and tells the
 * child with a notification that its location was sent.
 */
object ChildLocator {
    private const val REQUEST = "locate.request"
    private const val REPLY = "locate.reply"
    private const val CHANNEL_ID = "safety_emergency"
    private const val NOTIFICATION_ID = 0x5AFE04
    private var job: Job? = null

    /** Call once after ParentLink.start. */
    fun start(context: Context) {
        if (job != null || !Comms.isStarted) return
        val app = context.applicationContext
        ConsentStore.load(app)
        job = Comms.scope.launch {
            SafetyChannel.incoming.collect { message ->
                if (message.type != REQUEST || !SafetyChannel.fromParent(message)) return@collect
                if (!ConsentStore.allows(SafetyCapability.EMERGENCY)) {
                    SafetyChannel.send(message.from, REPLY, mapOf("ok" to "false"))
                    return@collect
                }
                val place = ownLocation(app)
                val fields = if (place == null) mapOf("ok" to "false") else mapOf(
                    "ok" to "true", "lat" to place.latitude.toString(), "lon" to place.longitude.toString(),
                    "acc" to (place.accuracyMeters?.toString() ?: ""), "at" to place.at.toString(),
                )
                SafetyChannel.send(message.from, REPLY, fields)
                tellChild(app, LinkStore.state.value.peer(message.from)?.peerName.orEmpty())
            }
        }
    }

    /** The newest last-known location of this phone, or null without the permission or a fix. */
    fun ownLocation(context: Context): Place? {
        val fine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fine && !coarse) return null
        val manager = context.getSystemService(LocationManager::class.java) ?: return null
        @Suppress("MissingPermission")
        val best = manager.getProviders(true).mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }.maxByOrNull { it.time }
        return best?.let { Place(it.latitude, it.longitude, if (it.hasAccuracy()) it.accuracy else null, it.time) }
    }

    /** Parent: asks a linked child's phone where it is. Null when it does not answer in time or says no. */
    suspend fun locate(childId: String, timeoutMs: Long = 8_000): Place? {
        if (!SafetyChannel.send(childId, REQUEST)) return null
        val reply = withTimeoutOrNull(timeoutMs) { SafetyChannel.incoming.first { it.type == REPLY && it.from == childId } } ?: return null
        if (reply["ok"] != "true") return null
        val lat = reply["lat"]?.toDoubleOrNull() ?: return null
        val lon = reply["lon"]?.toDoubleOrNull() ?: return null
        if (lat !in -90.0..90.0 || lon !in -180.0..180.0) return null
        return Place(lat, lon, reply["acc"]?.toFloatOrNull(), reply["at"]?.toLongOrNull() ?: System.currentTimeMillis())
    }

    private fun tellChild(context: Context, parentName: String) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, "Emergency alerts", NotificationManager.IMPORTANCE_DEFAULT))
        }
        val who = parentName.ifBlank { "A linked parent" }
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("Your location was shared")
            .setContentText("$who used it for an emergency alert to your family's emergency contacts.")
            .setAutoCancel(true)
            .build()
        @Suppress("MissingPermission")
        runCatching { NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification) }
    }
}
