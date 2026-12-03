package {{package}}.location.geofence

import kotlinx.serialization.Serializable

/** Geofence options picked in the wizard. Generated; change them in the wizard and regenerate. */
object GeofenceConfig {
    /** `enter-exit`, `enter`, `exit` or `all` (adds long stays). */
    const val EVENTS: String = {{config.events}}
    val DEFAULT_RADIUS_M: Double = ({{config.defaultRadius}}).toDouble()
    const val DWELL_MINUTES: Int = {{config.dwellMinutes}}
    const val ALERT_WHEN_CLOSED: Boolean = {{config.alertWhenClosed}}
    const val STARTER_PLACES: String = {{config.starterPlaces}}
    const val MAX_PLACES: Int = {{config.maxPlaces}}

    const val CHANNEL_PLACES: String = "location.places"

    fun starterNames(): List<String> = STARTER_PLACES.split(',').map { it.trim() }.filter { it.isNotEmpty() }
}

/** A named circle on the map. */
@Serializable
data class Geofence(
    val id: String,
    val name: String,
    val lat: Double,
    val lng: Double,
    val radiusM: Double,
    val createdMs: Long = 0,
)

enum class Transition { ENTER, EXIT, DWELL }

/** One arrival, departure or long stay, kept in the Places screen's history. */
@Serializable
data class GeofenceEvent(
    val fenceId: String,
    val name: String,
    val transition: Transition,
    val timeMs: Long,
) {
    val text: String get() = when (transition) {
        Transition.ENTER -> "Arrived at $name"
        Transition.EXIT -> "Left $name"
        Transition.DWELL -> "Still at $name"
    }
}

/** Which transitions the user wants alerts for (the `events` option). */
fun wanted(events: String, t: Transition): Boolean = when (events) {
    "enter" -> t == Transition.ENTER
    "exit" -> t == Transition.EXIT
    "all" -> true
    else -> t != Transition.DWELL
}
