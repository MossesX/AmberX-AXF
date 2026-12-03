package {{package}}.location.group

import android.content.Context
import android.os.BatteryManager
import androidx.core.content.getSystemService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import {{package}}.location.LocationFix
import {{package}}.location.LocationPreferences
import {{package}}.location.LocationStore

/**
 * Shares this phone's fixes with the group and keeps the latest location of every member. Runs in its own process-wide
 * scope, so sharing goes on while the tracking service runs even with no screen open. Call [start] from the
 * Application's onCreate (the group screen also calls it); the group map reads [members] and [sharing].
 */
object GroupLocations {
    @Volatile var transport: GroupLocationTransport = LocalOnlyTransport()

    private val _members = MutableStateFlow<Map<String, MemberLocation>>(emptyMap())
    private val _sharing = MutableStateFlow(true)
    private val _lastError = MutableStateFlow<String?>(null)

    /** Latest location per member id, including this phone's own (under [GroupLocationTransport.selfId]). */
    val members: StateFlow<Map<String, MemberLocation>> = _members.asStateFlow()

    /** True while this phone shares its location. The sharing banner is shown whenever this is true. */
    val sharing: StateFlow<Boolean> = _sharing.asStateFlow()

    /** The last send failure, cleared on the next success. */
    val lastError: StateFlow<String?> = _lastError.asStateFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var jobs: List<Job> = emptyList()
    private var lastSharedNanos: Long? = null
    private var lastShared: LocationFix? = null

    @Synchronized
    fun start(context: Context) {
        if (jobs.any { it.isActive }) return
        val app = context.applicationContext
        val prefs = app.getSharedPreferences(LocationPreferences.FILE, Context.MODE_PRIVATE)
        _sharing.value = prefs.getBoolean(KEY_SHARING, true)
        val t = transport
        jobs = listOf(
            scope.launch {
                LocationStore.fixes.collect { fix -> onOwnFix(app, t, fix) }
            },
            scope.launch {
                t.incoming().collect { loc -> if (loc.memberId != t.selfId) _members.update { it + (loc.memberId to loc) } }
            },
        )
    }

    @Synchronized
    fun stop() {
        jobs.forEach { it.cancel() }
        jobs = emptyList()
    }

    /** Pauses or resumes sharing. The group sees "Paused" on this member; the position is not updated while paused. */
    fun setSharing(context: Context, on: Boolean) {
        if (!on && !GroupConfig.ALLOW_PAUSE) return
        _sharing.value = on
        context.applicationContext.getSharedPreferences(LocationPreferences.FILE, Context.MODE_PRIVATE)
            .edit().putBoolean(KEY_SHARING, on).apply()
        val t = transport
        val last = _members.value[t.selfId] ?: return
        scope.launch { runCatching { t.publish(last.copy(sharing = on, timeMs = System.currentTimeMillis())) } }
    }

    private suspend fun onOwnFix(context: Context, t: GroupLocationTransport, fix: LocationFix) {
        val own = MemberLocation.from(fix, t.selfId, t.selfName, battery(context), sharing = _sharing.value)
        _members.update { it + (t.selfId to own) }
        if (!_sharing.value) return
        if (!shouldShare(lastSharedNanos, lastShared, fix, GroupConfig.SHARE_INTERVAL_S * 1000L)) return
        runCatching { t.publish(own) }
            .onSuccess { lastSharedNanos = fix.elapsedNanos; lastShared = fix; _lastError.value = null }
            .onFailure { _lastError.value = "Could not share your location. Retrying with the next update." }
    }

    private fun battery(context: Context): Int? {
        if (!shareBattery(context)) return null
        val bm: BatteryManager = context.getSystemService() ?: return null
        return bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).takeIf { it in 0..100 }
    }

    private fun shareBattery(context: Context): Boolean =
        context.getSharedPreferences(LocationPreferences.FILE, Context.MODE_PRIVATE).getBoolean("group-tracker.shareBattery", GroupConfig.SHARE_BATTERY)

    private const val KEY_SHARING = "group-tracker.sharing"
}
