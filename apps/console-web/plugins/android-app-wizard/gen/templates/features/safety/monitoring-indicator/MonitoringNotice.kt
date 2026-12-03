package {{package}}.features.safety.indicator

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The notice in the status bar and notification shade while this phone is being monitored.
 *
 * It is ongoing, shows on the lock screen and is put straight back if it is removed (Android 14
 * lets people swipe ongoing notifications away; [RestoreReceiver] re-posts it while monitoring is
 * still running). The only way to make it go away is to stop the monitoring.
 */
object MonitoringNotice {
    const val CHANNEL_ID = "safety_monitoring"
    const val NOTIFICATION_ID = 0x5AFE01
    private const val ACTION_RESTORE = "{{package}}.safety.RESTORE_MONITORING_NOTICE"

    /** True when the person holding the phone can actually see the notice. */
    fun canShow(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return false
        ensureChannel(context)
        val channel = context.getSystemService(NotificationManager::class.java).getNotificationChannel(CHANNEL_ID)
        return channel == null || channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun build(context: Context, active: Collection<ActiveWatch>): Notification {
        ensureChannel(context)
        val text = MonitoringText.describe(active, IndicatorConfig.SHOW_WHO)
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val restore = PendingIntent.getBroadcast(
            context, 0, Intent(context, RestoreReceiver::class.java).setAction(ACTION_RESTORE),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val mic = active.any { it.kind == MonitoringKind.MICROPHONE }
        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(if (mic) android.R.drawable.ic_btn_speak_now else android.R.drawable.ic_menu_view)
            .setContentTitle(IndicatorConfig.TITLE)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open)
            .setDeleteIntent(restore)
            .apply { if (IndicatorConfig.STATUS_BAR_CHIP && mic) setUsesChronometer(true).setShowWhen(true) }
            .build()
    }

    /** Posts the notice for [active], or removes it when nothing is active any more. */
    fun show(context: Context, active: Collection<ActiveWatch>) {
        val manager = NotificationManagerCompat.from(context)
        if (active.isEmpty()) {
            manager.cancel(NOTIFICATION_ID)
        } else if (canShow(context)) {
            @Suppress("MissingPermission")
            manager.notify(NOTIFICATION_ID, build(context, active))
        }
    }

    private fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, "Monitoring notice", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shows whenever a linked parent can see or hear this phone. It cannot be hidden while monitoring is on."
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    /** Puts the notice back when it is swiped away while monitoring is still running. */
    class RestoreReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != ACTION_RESTORE) return
            // If the notice can no longer be shown, monitoring ends rather than running unseen.
            Monitoring.enforce(context)
            show(context, Monitoring.active.value)
        }
    }
}
