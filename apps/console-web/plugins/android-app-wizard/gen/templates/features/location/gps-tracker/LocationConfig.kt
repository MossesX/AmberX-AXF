package {{package}}.location

import android.content.Context
import android.content.SharedPreferences

/** The GPS tracker options picked in the wizard. Generated; change them in the wizard and regenerate. */
object LocationConfig {
    const val UPDATE_INTERVAL_S: Int = {{config.updateInterval}}
    val MIN_DISTANCE_M: Float = ({{config.minDistance}}).toFloat()
    const val ACCURACY: String = {{config.accuracy}}
    const val UNITS: String = {{config.units}}
    const val BACKGROUND: Boolean = {{config.background}}
    const val RESUME_AFTER_RESTART: Boolean = {{config.resumeAfterRestart}}
    const val TRAIL_LENGTH: Int = {{config.trailLength}}
    const val NOTIFICATION_TITLE: String = {{config.notificationTitle}}
    const val NOTIFICATION_TEXT: String = {{config.notificationText}}

    const val CHANNEL_TRACKING: String = "location.tracking"
    const val NOTIFICATION_ID: Int = 4101

    /** Rationale shown before each system prompt (from the catalog entry's permissions). */
    const val RATIONALE_LOCATION_TITLE: String = {{permissions.ACCESS_COARSE_LOCATION.title}}
    const val RATIONALE_LOCATION_TEXT: String = {{permissions.ACCESS_COARSE_LOCATION.text}}
    const val RATIONALE_PRECISE_TEXT: String = {{permissions.ACCESS_FINE_LOCATION.text}}
    const val RATIONALE_BACKGROUND_TITLE: String = {{permissions.ACCESS_BACKGROUND_LOCATION.title}}
    const val RATIONALE_BACKGROUND_TEXT: String = {{permissions.ACCESS_BACKGROUND_LOCATION.text}}
    const val RATIONALE_NOTIFICATIONS_TITLE: String = {{permissions.POST_NOTIFICATIONS.title}}
    const val RATIONALE_NOTIFICATIONS_TEXT: String = {{permissions.POST_NOTIFICATIONS.text}}
}

/**
 * The user-changeable part of the config (the options marked `userSetting` in the wizard). Stored under the shared app
 * settings file with the `<feature>.<option>` keys the generated Settings screen writes, so a change there applies on
 * the next fix request without a restart.
 */
class LocationPreferences(context: Context) {
    private val prefs: SharedPreferences = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    val updateIntervalS: Int get() = prefs.number("gps-tracker.updateInterval", LocationConfig.UPDATE_INTERVAL_S.toDouble()).toInt().coerceAtLeast(1)
    val accuracy: String get() = prefs.getString("gps-tracker.accuracy", LocationConfig.ACCURACY) ?: LocationConfig.ACCURACY
    val units: Units get() = Units.of(prefs.getString("gps-tracker.units", LocationConfig.UNITS))

    /** Whether the user last left tracking on (used to resume after a restart). */
    var trackingWanted: Boolean
        get() = prefs.getBoolean(KEY_WANTED, false)
        set(value) { prefs.edit().putBoolean(KEY_WANTED, value).apply() }

    fun request(): LocationRequestSpec = LocationRequestSpec(
        intervalMs = updateIntervalS * 1000L,
        minDistanceM = LocationConfig.MIN_DISTANCE_M,
        accuracy = accuracy,
    )

    fun onChange(listener: () -> Unit): SharedPreferences.OnSharedPreferenceChangeListener {
        val l = SharedPreferences.OnSharedPreferenceChangeListener { _, key -> if (key?.startsWith("gps-tracker.") == true && key != KEY_WANTED) listener() }
        prefs.registerOnSharedPreferenceChangeListener(l)
        return l
    }

    fun removeListener(l: SharedPreferences.OnSharedPreferenceChangeListener) = prefs.unregisterOnSharedPreferenceChangeListener(l)

    companion object {
        const val FILE: String = "app_settings"
        private const val KEY_WANTED = "gps-tracker.trackingWanted"
    }
}

/** A numeric setting however the Settings screen stored it (Int, Long or Float), or [default] when unset. */
fun SharedPreferences.number(key: String, default: Double): Double = (all[key] as? Number)?.toDouble() ?: default
