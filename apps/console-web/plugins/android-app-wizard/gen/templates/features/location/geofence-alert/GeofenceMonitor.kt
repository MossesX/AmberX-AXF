package {{package}}.location.geofence

import android.content.Context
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
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import {{package}}.MainActivity
import {{package}}.R
import {{package}}.location.LocationPreferences
import {{package}}.location.LocationStore

/**
 * Watches the GPS tracker's fixes against the user's places and posts arrive/leave/long-stay alerts. Process-wide, so
 * it keeps working while the tracking service runs with no screen open. Call [start] from the Application's onCreate
 * (the Places screen also does).
 */
object GeofenceMonitor {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val evaluator = GeofenceEvaluator()
    private var job: Job? = null
    private val _inside = MutableStateFlow<Set<String>>(emptySet())

    /** Ids of the places the phone is in right now, for the Places screen's badges. */
    val inside: StateFlow<Set<String>> = _inside.asStateFlow()

    @Synchronized
    fun start(context: Context) {
        if (job?.isActive == true) return
        val app = context.applicationContext
        val store = GeofenceStore(app)
        val prefs = app.getSharedPreferences(LocationPreferences.FILE, Context.MODE_PRIVATE)
        ensureChannel(app)
        job = scope.launch {
            val places = store.places.stateIn(this, SharingStarted.Eagerly, emptyList())
            LocationStore.fixes.collect { fix ->
                val fences = places.value
                val events = evaluator.onFix(fences, fix)
                _inside.value = fences.filter { evaluator.isInside(it.id) == true }.map { it.id }.toSet()
                if (events.isEmpty()) return@collect
                store.record(events)
                val wantedEvents = prefs.getString("geofence-alert.events", GeofenceConfig.EVENTS) ?: GeofenceConfig.EVENTS
                events.filter { wanted(wantedEvents, it.transition) }.forEach { notify(app, it) }
            }
        }
    }

    private fun notify(context: Context, e: GeofenceEvent) {
        val open = AxfNotifications.activityIntent(context, MainActivity::class.java, requestCode = 42, extras = mapOf("route" to "places"))
        AxfNotifications.alert(
            context,
            AlertSpec(
                channel = GeofenceConfig.CHANNEL_PLACES,
                tag = "place-${e.fenceId}",
                title = e.text,
                text = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(e.timeMs)),
                smallIcon = R.drawable.ic_stat_location,
                publicTitle = "Place alert",
                publicText = "Unlock to see details",
            ),
            open,
        )
    }

    private fun ensureChannel(context: Context) {
        AxfNotifications.channels(
            context,
            listOf(
                ChannelSpec(
                    id = GeofenceConfig.CHANNEL_PLACES,
                    name = "Place alerts",
                    importance = ChannelImportance.HIGH,
                    description = "Arrivals at and departures from your places.",
                    lockScreen = LockScreen.PRIVATE,
                    vibrate = true,
                ),
            ),
        )
    }
}
