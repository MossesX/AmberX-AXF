package {{package}}.location.speed

import android.content.Context
import android.content.SharedPreferences
import ai.amberx.axf.notifications.AlertSpec
import ai.amberx.axf.notifications.AxfNotifications
import ai.amberx.axf.notifications.ChannelImportance
import ai.amberx.axf.notifications.ChannelSpec
import ai.amberx.axf.notifications.LockScreen
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import {{package}}.MainActivity
import {{package}}.R
import {{package}}.location.LocationPreferences
import {{package}}.location.LocationStore
import {{package}}.location.Units
import {{package}}.location.number

/**
 * Turns the GPS tracker's fixes into speed and posts the over-limit alert. Process-wide, so it keeps working while the
 * tracking service runs with no screen open. Call [start] from the Application's onCreate (the speed screen also does).
 */
object SpeedMonitor {
    const val CHANNEL_SPEED: String = "location.speed"
    private const val ALERT_TAG = "speed-limit"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val calculator = SpeedCalculator()
    private val _state = MutableStateFlow(SpeedState())
    private var job: Job? = null

    val state: StateFlow<SpeedState> = _state.asStateFlow()

    @Synchronized
    fun start(context: Context) {
        if (job?.isActive == true) return
        val app = context.applicationContext
        val prefs = app.getSharedPreferences(LocationPreferences.FILE, Context.MODE_PRIVATE)
        ensureChannel(app)
        job = scope.launch {
            LocationStore.fixes.collect { fix ->
                val units = LocationPreferences(app).units
                calculator.rules = rulesFrom(prefs, units)
                val s = calculator.onFix(fix)
                _state.value = s
                if (s.limitJustExceeded) alert(app, s, units)
                if (!s.overLimit) AxfNotifications.cancelTag(app, ALERT_TAG)
            }
        }
    }

    /** Clears top speed, average and distance (the Reset trip action). */
    fun resetTrip() {
        calculator.reset()
        _state.value = SpeedState()
    }

    private fun rulesFrom(prefs: SharedPreferences, units: Units): SpeedRules {
        val alertOn = prefs.getBoolean("speed-monitor.limitAlert", SpeedSettings.LIMIT_ALERT)
        val limit = prefs.number("speed-monitor.speedLimit", SpeedSettings.SPEED_LIMIT)
        return SpeedRules(
            alpha = SpeedSettings.alpha(SpeedSettings.SMOOTHING),
            maxAccuracyM = SpeedSettings.MAX_ACCURACY_M,
            stillBelowMps = units.speedToMps(SpeedSettings.STILL_BELOW),
            limitMps = if (alertOn) units.speedToMps(limit) else null,
            limitHoldMs = SpeedSettings.LIMIT_HOLD_S * 1000L,
        )
    }

    private fun alert(context: Context, s: SpeedState, units: Units) {
        val open = AxfNotifications.activityIntent(context, MainActivity::class.java, requestCode = 41, extras = mapOf("route" to "speed"))
        AxfNotifications.alert(
            context,
            AlertSpec(
                channel = CHANNEL_SPEED,
                tag = ALERT_TAG,
                title = "Over the speed limit",
                text = "Speed ${units.formatSpeed(s.currentMps)}, limit ${calculator.rules.limitMps?.let(units::formatSpeed) ?: ""}.",
                smallIcon = R.drawable.ic_stat_location,
                publicTitle = "Speed alert",
                publicText = "Unlock to see details",
                autoCancel = true,
            ),
            open,
        )
    }

    private fun ensureChannel(context: Context) {
        AxfNotifications.channels(
            context,
            listOf(
                ChannelSpec(
                    id = CHANNEL_SPEED,
                    name = "Speed alerts",
                    importance = ChannelImportance.HIGH,
                    description = "When the speed stays over the limit you set.",
                    lockScreen = LockScreen.PRIVATE,
                    vibrate = true,
                ),
            ),
        )
    }
}
