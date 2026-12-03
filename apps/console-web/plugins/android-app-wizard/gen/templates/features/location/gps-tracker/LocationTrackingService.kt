package {{package}}.location

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import ai.amberx.axf.notifications.AxfNotifications
import ai.amberx.axf.notifications.ChannelImportance
import ai.amberx.axf.notifications.ChannelSpec
import ai.amberx.axf.notifications.LockScreen
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import {{package}}.MainActivity
import {{package}}.R

/**
 * Foreground location service. While it runs, a notification is always on screen ("Location tracking is on") with a
 * Stop button, so the person carrying the phone can always see and end tracking. Android requires the
 * `location` foreground service type for this (declared in the manifest fragment).
 */
class LocationTrackingService : LifecycleService() {
    private var collector: Job? = null
    private var prefsListener: android.content.SharedPreferences.OnSharedPreferenceChangeListener? = null
    private val prefs by lazy { LocationPreferences(this) }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        if (intent?.action == ACTION_STOP) {
            prefs.trackingWanted = false
            stopTracking()
            return START_NOT_STICKY
        }
        // Go foreground first: Android allows only a few seconds between startForegroundService and this call.
        ensureChannel(this)
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
        val started = runCatching { ServiceCompat.startForeground(this, LocationConfig.NOTIFICATION_ID, buildNotification(), type) }
        if (started.isFailure || !LocationPermissions.hasForeground(this)) {
            LocationStore.setStatus(TrackingState.NO_PERMISSION, "Location permission is needed to track.")
            stopTracking()
            return START_NOT_STICKY
        }
        prefs.trackingWanted = true
        if (collector == null) startCollecting()
        return START_STICKY
    }

    private fun startCollecting() {
        LocationStore.setStatus(TrackingState.STARTING)
        val source = createLocationSource(this)
        collector = lifecycleScope.launch {
            source.lastKnown()?.let(LocationStore::onFix)
            source.fixes(prefs.request())
                .catch { LocationStore.setStatus(TrackingState.ERROR, it.message ?: "Location is not available.") }
                .collect { fix ->
                    if (LocationStore.status.value.state != TrackingState.ON) LocationStore.setStatus(TrackingState.ON)
                    LocationStore.onFix(fix)
                }
        }
        // A change in Settings (interval, accuracy) restarts the request with the new values.
        prefsListener = prefs.onChange { restartCollecting() }
    }

    private fun restartCollecting() {
        collector?.cancel()
        collector = null
        prefsListener?.let(prefs::removeListener)
        prefsListener = null
        startCollecting()
    }

    private fun stopTracking() {
        collector?.cancel()
        collector = null
        prefsListener?.let(prefs::removeListener)
        prefsListener = null
        if (LocationStore.status.value.state != TrackingState.NO_PERMISSION) LocationStore.setStatus(TrackingState.OFF)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        collector?.cancel()
        prefsListener?.let(prefs::removeListener)
        if (LocationStore.status.value.state == TrackingState.ON || LocationStore.status.value.state == TrackingState.STARTING) {
            LocationStore.setStatus(TrackingState.OFF)
        }
        super.onDestroy()
    }

    private fun buildNotification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this, 1,
            Intent(this, LocationTrackingService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, LocationConfig.CHANNEL_TRACKING)
            .setSmallIcon(R.drawable.ic_stat_location)
            .setContentTitle(LocationConfig.NOTIFICATION_TITLE)
            .setContentText(LocationConfig.NOTIFICATION_TEXT)
            .setContentIntent(open)
            .addAction(0, "Stop", stop)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    companion object {
        private const val ACTION_STOP = "{{package}}.location.STOP"

        /** Starts tracking. Call after [LocationPermissions] has granted at least approximate location. */
        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, LocationTrackingService::class.java))
        }

        fun stop(context: Context) {
            context.startService(Intent(context, LocationTrackingService::class.java).setAction(ACTION_STOP))
        }

        /** The tracking channel: low importance (no sound), shown on the lock screen so tracking is never hidden. */
        fun ensureChannel(context: Context) {
            AxfNotifications.channels(
                context,
                listOf(
                    ChannelSpec(
                        id = LocationConfig.CHANNEL_TRACKING,
                        name = "Location tracking",
                        importance = ChannelImportance.LOW,
                        description = "Shown the whole time your location is being tracked.",
                        lockScreen = LockScreen.PUBLIC,
                        showBadge = false,
                    ),
                ),
            )
        }
    }
}
