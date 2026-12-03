package {{package}}.location

import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** Where tracking is. [NO_PERMISSION] and [ERROR] carry a message for the UI in [TrackingStatus.message]. */
enum class TrackingState { OFF, STARTING, ON, NO_PERMISSION, ERROR }

data class TrackingStatus(val state: TrackingState = TrackingState.OFF, val message: String? = null)

/**
 * The one place location fixes land. The tracking service writes; the map, group, speed and geofence features read.
 * Process-wide on purpose: the service and the UI share the same process.
 */
object LocationStore {
    private val _status = MutableStateFlow(TrackingStatus())
    private val _latest = MutableStateFlow<LocationFix?>(null)
    private val _trail = MutableStateFlow<List<LocationFix>>(emptyList())
    private val _fixes = MutableSharedFlow<LocationFix>(extraBufferCapacity = 64)

    val status: StateFlow<TrackingStatus> = _status.asStateFlow()
    val latest: StateFlow<LocationFix?> = _latest.asStateFlow()

    /** The last [LocationConfig.TRAIL_LENGTH] fixes, oldest first. */
    val trail: StateFlow<List<LocationFix>> = _trail.asStateFlow()

    /** Every fix as it arrives, for consumers that must see each one (speed, geofences). */
    val fixes: SharedFlow<LocationFix> = _fixes.asSharedFlow()

    fun onFix(fix: LocationFix) {
        _latest.value = fix
        if (LocationConfig.TRAIL_LENGTH > 0) {
            _trail.update { (it + fix).takeLast(LocationConfig.TRAIL_LENGTH) }
        }
        _fixes.tryEmit(fix)
    }

    fun setStatus(state: TrackingState, message: String? = null) {
        _status.value = TrackingStatus(state, message)
    }

    fun clearTrail() {
        _trail.value = emptyList()
    }
}
