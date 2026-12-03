package {{package}}.location.geofence

import {{package}}.location.Geo
import {{package}}.location.LocationFix

/**
 * Decides arrivals, departures and long stays from the GPS tracker's fixes. Works without Google's geofencing API, so
 * it behaves the same with either location source.
 *
 * GPS jitters, so the evaluator keeps a band around each edge: it only says "inside" once the fix is inside the circle
 * by half its accuracy, and only says "outside" once it is outside by half its accuracy. A fix less accurate than the
 * circle's radius decides nothing. The first decided fix for a place sets where you are without an alert, so opening
 * the app at home does not report "Arrived at Home".
 *
 * Plain Kotlin with no Android types: unit-tested on the JVM.
 */
class GeofenceEvaluator(private val dwellMs: Long = GeofenceConfig.DWELL_MINUTES * 60_000L) {
    private data class FenceState(val inside: Boolean, val sinceNanos: Long, val dwellSent: Boolean = false)

    private val states = mutableMapOf<String, FenceState>()

    /** Whether the last decided fix was inside [fenceId]; null when not known yet. */
    fun isInside(fenceId: String): Boolean? = states[fenceId]?.inside

    fun forget(fenceId: String) { states.remove(fenceId) }

    /** All transitions [fix] causes across [fences]. Places that were removed are dropped from the state. */
    fun onFix(fences: List<Geofence>, fix: LocationFix): List<GeofenceEvent> {
        states.keys.retainAll(fences.map { it.id }.toSet())
        val out = mutableListOf<GeofenceEvent>()
        val acc = (fix.accuracyM ?: 0f).toDouble()
        for (f in fences) {
            if (acc > f.radiusM) continue
            val d = fix.distanceTo(f.lat, f.lng)
            val margin = acc / 2
            val decided: Boolean? = when {
                d <= f.radiusM - margin -> true
                d >= f.radiusM + margin -> false
                else -> null
            }
            val prev = states[f.id]
            when {
                decided == null -> Unit
                prev == null -> states[f.id] = FenceState(decided, fix.elapsedNanos)
                decided != prev.inside -> {
                    states[f.id] = FenceState(decided, fix.elapsedNanos)
                    out += GeofenceEvent(f.id, f.name, if (decided) Transition.ENTER else Transition.EXIT, fix.timeMs)
                }
            }
            val now = states[f.id] ?: continue
            if (now.inside && !now.dwellSent && (fix.elapsedNanos - now.sinceNanos) / 1_000_000 >= dwellMs) {
                states[f.id] = now.copy(dwellSent = true)
                out += GeofenceEvent(f.id, f.name, Transition.DWELL, fix.timeMs)
            }
        }
        return out
    }
}

private fun LocationFix.distanceTo(lat: Double, lng: Double): Double = Geo.distanceMeters(this.lat, this.lng, lat, lng)
