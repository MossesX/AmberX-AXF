package {{package}}.location.group

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfEmptyState
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.M3Badge
import ai.amberx.axf.ui.components.M3Button
import ai.amberx.axf.ui.components.M3ListItem
import ai.amberx.axf.ui.theme.Axf
import kotlinx.coroutines.delay
import {{package}}.location.LocationPreferences
import {{package}}.location.LocationStore
import {{package}}.location.TrackingCard
import {{package}}.location.map.LiveMap
import {{package}}.location.map.MapCamera
import {{package}}.location.map.cameraToFit

/**
 * The Group screen (route `group`): every member on the live map, the sharing banner on top, and the member list at the
 * bottom. Tapping a member flies the map to them; "Show everyone" fits the whole group.
 */
@Composable
fun GroupMapScreen(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val members by GroupLocations.members.collectAsStateWithLifecycle()
    val trail by LocationStore.trail.collectAsStateWithLifecycle()
    val units = remember { LocationPreferences(context).units }
    val selfId = GroupLocations.transport.selfId
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var camera by remember { mutableStateOf<MapCamera?>(null) }

    LaunchedEffect(Unit) { GroupLocations.start(context) }
    // Re-evaluate "x min ago" and stale markers every 30 s without new data.
    LaunchedEffect(Unit) { while (true) { delay(30_000); now = System.currentTimeMillis() } }

    val markers = members.values.map { m -> m.toMarker(now).copy(isMe = m.memberId == selfId, label = if (m.memberId == selfId) "You" else m.name) }
    val others = members.values.filter { it.memberId != selfId }.sortedBy { it.name.lowercase() }

    Box(modifier.fillMaxSize()) {
        LiveMap(
            markers = markers,
            trail = trail,
            follow = null,
            camera = camera,
            onUserMoved = {},
            modifier = Modifier.fillMaxSize(),
        )
        Column(Modifier.align(Alignment.TopCenter).fillMaxWidth().padding(Axf.space.two)) {
            SharingBanner()
        }
        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(Axf.space.two),
            verticalArrangement = Arrangement.spacedBy(Axf.space.one),
        ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                M3Button(
                    text = "Show everyone",
                    icon = "users",
                    onClick = { camera = cameraToFit(markers) },
                    enabled = markers.isNotEmpty(),
                    tone = ButtonTone.PRIMARY,
                )
            }
            AxfCard(modifier = Modifier.fillMaxWidth(), title = "Group", icon = "users", actions = { M3Badge(text = "${others.size}", tone = "accent") }) {
                if (others.isEmpty()) {
                    AxfEmptyState(
                        title = "No one else yet",
                        message = "Members appear here once they join the group and share their location.",
                        icon = "users",
                    )
                } else {
                    Column(Modifier.heightIn(max = Axf.space.touchTarget * 4).verticalScroll(rememberScrollState())) {
                        others.forEach { m ->
                            val speed = m.speedMps?.takeIf { it > 1f }?.let { " · " + units.formatSpeed(it.toDouble()) } ?: ""
                            M3ListItem(
                                title = m.name,
                                subtitle = m.statusLine(now) + speed,
                                icon = if (m.isStale(now)) "clock" else "user",
                                onClick = { camera = MapCamera(m.lat, m.lng, 17.0) },
                                trailing = { if (m.isStale(now)) M3Badge(text = if (m.sharing) "Out of date" else "Paused", tone = "warning") },
                            )
                        }
                    }
                }
            }
            TrackingCard()
        }
    }
}
