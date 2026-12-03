package {{package}}.location.group

import kotlinx.serialization.Serializable
import {{package}}.location.LocationFix
import {{package}}.location.ago
import {{package}}.location.map.MapMarker

/** Group tracker options picked in the wizard. Generated; change them in the wizard and regenerate. */
object GroupConfig {
    const val SHARE_INTERVAL_S: Int = {{config.shareInterval}}
    const val STALE_AFTER_MIN: Int = {{config.staleAfter}}
    const val SHARE_WHEN_CLOSED: Boolean = {{config.shareWhenClosed}}
    const val SHARE_BATTERY: Boolean = {{config.shareBattery}}
    const val SHARING_BANNER: String = {{config.sharingBanner}}
    const val ALLOW_PAUSE: Boolean = {{config.allowPause}}
}

/**
 * One member's last shared location, as it travels between phones. Kept small: no history, no address. [sharing]
 * false means the member paused sharing; the position is their last one before the pause.
 */
@Serializable
data class MemberLocation(
    val memberId: String,
    val name: String,
    val lat: Double,
    val lng: Double,
    val accuracyM: Float? = null,
    val speedMps: Float? = null,
    val timeMs: Long,
    val batteryPct: Int? = null,
    val sharing: Boolean = true,
) {
    fun isStale(now: Long, staleAfterMs: Long = GroupConfig.STALE_AFTER_MIN * 60_000L): Boolean =
        !sharing || now - timeMs > staleAfterMs

    fun toMarker(now: Long): MapMarker = MapMarker(
        id = memberId,
        label = name,
        lat = lat,
        lng = lng,
        accuracyM = accuracyM,
        detail = statusLine(now),
        stale = isStale(now),
    )

    /** "2 min ago · 54%" or "Paused · 1 h ago". */
    fun statusLine(now: Long): String = buildList {
        if (!sharing) add("Paused")
        add(ago(timeMs, now))
        batteryPct?.let { add("$it%") }
    }.joinToString(" · ")

    companion object {
        fun from(fix: LocationFix, memberId: String, name: String, batteryPct: Int?, sharing: Boolean = true) = MemberLocation(
            memberId = memberId,
            name = name,
            lat = fix.lat,
            lng = fix.lng,
            accuracyM = fix.accuracyM,
            speedMps = fix.speedMps,
            timeMs = fix.timeMs,
            batteryPct = batteryPct,
            sharing = sharing,
        )
    }
}

/**
 * Whether a fix should be shared now: at most once per [intervalMs] (monotonic clock), but always when the previous
 * share is older than the interval or the member moved more than [moveM] metres since it.
 */
fun shouldShare(lastSharedNanos: Long?, lastShared: LocationFix?, fix: LocationFix, intervalMs: Long, moveM: Double = 50.0): Boolean {
    if (lastSharedNanos == null || lastShared == null) return true
    val elapsedMs = (fix.elapsedNanos - lastSharedNanos) / 1_000_000
    if (elapsedMs >= intervalMs) return true
    // A big move (a car pulling away) goes out early, but never more than once every 5 seconds.
    return elapsedMs >= 5_000 && fix.distanceTo(lastShared) > moveM
}
