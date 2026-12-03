package {{package}}.location

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Resumes tracking after a restart or an app update, only when the user had it on and "Allow all the time" location
 * is granted (Android does not let a location service start from the background otherwise).
 */
class TrackingBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (!LocationConfig.RESUME_AFTER_RESTART) return
        if (!LocationPreferences(context).trackingWanted) return
        if (!LocationPermissions.hasForeground(context) || !LocationPermissions.hasBackground(context)) return
        runCatching { LocationTrackingService.start(context) }
    }
}
