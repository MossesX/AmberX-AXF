package {{package}}.features.safety.indicator

import android.content.Context
import {{package}}.features.safety.consent.ConsentStore
import {{package}}.features.safety.consent.SafetyCapability
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** What a linked parent can watch on this device. */
enum class MonitoringKind(val capability: SafetyCapability, val phrase: String) {
    LOCATION(SafetyCapability.LOCATION, "location"),
    SPEED(SafetyCapability.SPEED, "speed"),
    MICROPHONE(SafetyCapability.MICROPHONE, "microphone"),
}

/** One running watch: what, and who is watching. */
data class ActiveWatch(val kind: MonitoringKind, val watcherName: String)

sealed interface MonitoringStart {
    data object Started : MonitoringStart
    data class Refused(val reason: String) : MonitoringStart
}

/** The words on the notice. Pure, so the wording is unit tested. */
object MonitoringText {
    fun describe(active: Collection<ActiveWatch>, showWho: Boolean): String {
        if (active.isEmpty()) return "Nothing is being monitored."
        val kinds = MonitoringKind.entries.filter { kind -> active.any { it.kind == kind } }.map { it.phrase }
        val what = when (kinds.size) {
            1 -> kinds[0]
            2 -> "${kinds[0]} and ${kinds[1]}"
            else -> kinds.dropLast(1).joinToString(", ") + " and " + kinds.last()
        }
        val names = active.map { it.watcherName }.filter { it.isNotBlank() }.distinct()
        val who = if (showWho && names.isNotEmpty()) names.joinToString(" and ") else "A linked parent"
        val plural = showWho && names.size > 1
        return if (kinds == listOf("microphone")) "$who ${if (plural) "are" else "is"} listening through this phone's microphone."
        else "$who can see or hear this phone's $what."
    }
}

/**
 * The single switch every monitoring feature goes through.
 *
 * [begin] refuses unless the family consented to that capability and the notice can actually be
 * seen (notifications are on). While anything is active the notice stays up: the user cannot
 * swipe it away and there is no setting that hides it. [end] takes it down with the last watch.
 */
object Monitoring {
    private val _active = MutableStateFlow<List<ActiveWatch>>(emptyList())

    val active: StateFlow<List<ActiveWatch>> = _active

    fun isActive(kind: MonitoringKind): Boolean = _active.value.any { it.kind == kind }

    fun begin(context: Context, kind: MonitoringKind, watcherName: String): MonitoringStart {
        ConsentStore.load(context)
        if (!ConsentStore.allows(kind.capability)) {
            return MonitoringStart.Refused("The family has not agreed to ${kind.phrase} monitoring on this phone.")
        }
        if (!MonitoringNotice.canShow(context)) {
            return MonitoringStart.Refused("Notifications are off, so this phone cannot show that it is being monitored. Monitoring stays off until they are turned on.")
        }
        val watch = ActiveWatch(kind, watcherName)
        if (watch !in _active.value) _active.value = _active.value + watch
        MonitoringNotice.show(context, _active.value)
        return MonitoringStart.Started
    }

    fun end(context: Context, kind: MonitoringKind, watcherName: String? = null) {
        _active.value = _active.value.filterNot { it.kind == kind && (watcherName == null || it.watcherName == watcherName) }
        MonitoringNotice.show(context, _active.value)
    }

    /**
     * Re-checks consent and the notice. Features call this on a timer and stop when it returns
     * false, so withdrawing consent or turning notifications off ends monitoring within seconds.
     */
    fun mayContinue(context: Context, kind: MonitoringKind): Boolean =
        isActive(kind) && ConsentStore.allows(kind.capability) && MonitoringNotice.canShow(context)

    /** Ends every watch whose consent has been withdrawn. Returns the kinds that were stopped. */
    fun enforce(context: Context): List<MonitoringKind> {
        val stale = _active.value.map { it.kind }.distinct().filterNot { ConsentStore.allows(it.capability) && MonitoringNotice.canShow(context) }
        stale.forEach { end(context, it) }
        return stale
    }
}
