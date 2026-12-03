package {{package}}.location.geofence

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfEmptyState
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.M3Badge
import ai.amberx.axf.ui.components.M3Button
import ai.amberx.axf.ui.components.M3Chip
import ai.amberx.axf.ui.components.M3IconButton
import ai.amberx.axf.ui.components.M3ListItem
import ai.amberx.axf.ui.components.M3Slider
import ai.amberx.axf.ui.components.M3TextField
import ai.amberx.axf.ui.theme.Axf
import kotlinx.coroutines.launch
import {{package}}.location.LocationPreferences
import {{package}}.location.LocationStore
import {{package}}.location.TrackingCard
import {{package}}.location.ago

/**
 * The Places screen (route `places`): add a place where you are standing, see which places you are in, remove places,
 * and the recent arrivals and departures.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlacesScreen(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember { GeofenceStore(context) }
    val units = remember { LocationPreferences(context).units }
    val places by store.places.collectAsStateWithLifecycle(initialValue = emptyList())
    val events by store.events.collectAsStateWithLifecycle(initialValue = emptyList())
    val inside by GeofenceMonitor.inside.collectAsStateWithLifecycle()
    val fix by LocationStore.latest.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { GeofenceMonitor.start(context) }

    var name by remember { mutableStateOf("") }
    var radius by remember { mutableFloatStateOf(GeofenceConfig.DEFAULT_RADIUS_M.toFloat()) }
    var message by remember { mutableStateOf<String?>(null) }
    val suggestions = GeofenceConfig.starterNames().filter { s -> places.none { it.name.equals(s, ignoreCase = true) } }

    fun addHere() {
        val here = fix ?: run { message = "Start tracking first so the app knows where you are."; return }
        scope.launch {
            val ok = store.add(name, here.lat, here.lng, radius.toDouble())
            message = if (ok) null else "You can have up to ${GeofenceConfig.MAX_PLACES} places. Remove one to add another."
            if (ok) name = ""
        }
    }

    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Axf.space.two),
        verticalArrangement = Arrangement.spacedBy(Axf.space.two),
    ) {
        TrackingCard()

        AxfCard(modifier = Modifier.fillMaxWidth(), title = "Add a place here", icon = "plus") {
            M3TextField(value = name, onValueChange = { name = it }, label = "Name", placeholder = "Home, School, Grandma's")
            if (suggestions.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(Axf.space.one)) {
                    suggestions.forEach { s -> M3Chip(text = s, icon = "plus", onClick = { name = s }) }
                }
            }
            M3Slider(
                label = "Radius",
                value = radius,
                onChange = { radius = it },
                min = 50f,
                max = 2000f,
                step = 50f,
                unit = "m",
            )
            AxfText(
                fix?.let { "Uses where you are now (± ${units.formatDistance((it.accuracyM ?: 0f).toDouble())})." }
                    ?: "Waiting for your location.",
                muted = true,
            )
            message?.let { AxfText(it, color = Axf.colors.danger) }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                M3Button(text = "Add place", icon = "plus", onClick = ::addHere, enabled = fix != null, tone = ButtonTone.PRIMARY)
            }
        }

        AxfCard(modifier = Modifier.fillMaxWidth(), title = "Places", icon = "shield", actions = { M3Badge(text = "${places.size}") }) {
            if (places.isEmpty()) {
                AxfEmptyState(title = "No places yet", message = "Add one above to get arrive and leave alerts.", icon = "shield")
            } else {
                places.forEach { p ->
                    M3ListItem(
                        title = p.name,
                        subtitle = "Radius " + units.formatDistance(p.radiusM),
                        icon = "shield",
                        trailing = {
                            if (p.id in inside) M3Badge(text = "You are here", tone = "success")
                            M3IconButton(icon = "trash", contentDescription = "Remove ${p.name}", onClick = { scope.launch { store.remove(p.id) } })
                        },
                    )
                }
            }
        }

        AxfCard(
            modifier = Modifier.fillMaxWidth(),
            title = "Recent",
            icon = "history",
            actions = { if (events.isNotEmpty()) M3Button(text = "Clear", onClick = { scope.launch { store.clearHistory() } }, tone = ButtonTone.GHOST) },
        ) {
            if (events.isEmpty()) {
                AxfText("Arrivals and departures show up here.", muted = true)
            } else {
                val now = System.currentTimeMillis()
                events.take(20).forEach { e ->
                    M3ListItem(
                        title = e.text,
                        subtitle = ago(e.timeMs, now),
                        icon = when (e.transition) { Transition.ENTER -> "arrow-right"; Transition.EXIT -> "arrow-left"; Transition.DWELL -> "clock" },
                    )
                }
            }
        }
    }
}
