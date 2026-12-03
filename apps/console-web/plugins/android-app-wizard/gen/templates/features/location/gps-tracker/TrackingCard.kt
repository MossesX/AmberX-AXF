package {{package}}.location

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.M3Badge
import ai.amberx.axf.ui.components.M3Button
import ai.amberx.axf.ui.theme.Axf

/**
 * The tracking-status data view (`tracking-status`): whether tracking is on, the last fix and its accuracy, and a
 * Start/Stop button that runs the permission flow first. Placed by the shell wherever the wizard put it.
 */
@Composable
fun TrackingCard(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val status by LocationStore.status.collectAsStateWithLifecycle()
    val fix by LocationStore.latest.collectAsStateWithLifecycle()
    val units = LocationPreferences(context).units
    val permissions = rememberLocationPermissionFlow { LocationTrackingService.start(context) }
    val running = status.state == TrackingState.ON || status.state == TrackingState.STARTING

    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Axf.space.one)) {
        LocationPermissionPrompt(permissions)
        AxfCard(
            modifier = Modifier.fillMaxWidth(),
            title = "Location",
            icon = "map",
            actions = {
                M3Badge(
                    text = when (status.state) {
                        TrackingState.ON -> "Tracking"
                        TrackingState.STARTING -> "Starting"
                        TrackingState.OFF -> "Off"
                        TrackingState.NO_PERMISSION -> "No permission"
                        TrackingState.ERROR -> "Problem"
                    },
                    tone = when (status.state) {
                        TrackingState.ON -> "success"
                        TrackingState.STARTING, TrackingState.OFF -> "info"
                        else -> "danger"
                    },
                )
            },
        ) {
            val f = fix
            if (f == null) {
                AxfText(if (running) "Waiting for the first location…" else "Tracking is off.", muted = true)
            } else {
                AxfText(String.format(java.util.Locale.ROOT, "%.5f, %.5f", f.lat, f.lng), mono = true)
                val details = buildList {
                    f.accuracyM?.let { add("± " + units.formatDistance(it.toDouble())) }
                    f.speedMps?.let { add(units.formatSpeed(it.toDouble())) }
                    add(ago(f.timeMs))
                }
                AxfText(details.joinToString("  ·  "), muted = true)
                if (!LocationPermissions.hasPrecise(context)) {
                    AxfText("Approximate location only. Allow precise location in Android settings for an accurate position.", muted = true)
                }
            }
            status.message?.let { AxfText(it, color = Axf.colors.danger) }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                if (running) {
                    M3Button(text = "Stop", icon = "pause", onClick = { LocationTrackingService.stop(context) }, tone = ButtonTone.DANGER)
                } else {
                    M3Button(text = "Start tracking", icon = "play", onClick = permissions::start, tone = ButtonTone.PRIMARY)
                }
            }
        }
    }
}

internal fun ago(timeMs: Long, now: Long = System.currentTimeMillis()): String {
    val s = ((now - timeMs) / 1000).coerceAtLeast(0)
    return when {
        s < 10 -> "just now"
        s < 60 -> "${s}s ago"
        s < 3600 -> "${s / 60} min ago"
        s < 86_400 -> "${s / 3600} h ago"
        else -> "${s / 86_400} d ago"
    }
}
