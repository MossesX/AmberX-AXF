package {{package}}.location.map

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.M3Button
import ai.amberx.axf.ui.theme.Axf
import {{package}}.location.LocationStore
import {{package}}.location.TrackingCard

/**
 * The Map screen (route `map`): the live map filling the screen, a Recenter button once the user has panned away, and
 * the tracking card at the bottom (status, accuracy, speed, Start/Stop). [extraMarkers] lets other features (the group
 * tracker) put their markers on the same map; [overlay] lets them add a card on top.
 */
@Composable
fun LiveMapScreen(
    modifier: Modifier = Modifier,
    extraMarkers: List<MapMarker> = emptyList(),
    overlay: (@Composable () -> Unit)? = null,
) {
    val context = LocalContext.current
    val me by LocationStore.latest.collectAsStateWithLifecycle()
    val trail by LocationStore.trail.collectAsStateWithLifecycle()
    val showTrail = remember { MapConfig.showTrail(context) }
    var following by rememberSaveable { mutableStateOf(MapConfig.followMe(context)) }
    val meMarker = me?.toMeMarker()

    Box(modifier.fillMaxSize()) {
        LiveMap(
            markers = extraMarkers + listOfNotNull(meMarker),
            trail = if (showTrail) trail else emptyList(),
            follow = if (following) meMarker else null,
            camera = null,
            onUserMoved = { following = false },
            modifier = Modifier.fillMaxSize(),
        )
        Column(
            Modifier.align(Alignment.TopCenter).fillMaxWidth().padding(Axf.space.two),
            verticalArrangement = Arrangement.spacedBy(Axf.space.one),
        ) {
            overlay?.invoke()
        }
        Column(
            Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(Axf.space.two),
            verticalArrangement = Arrangement.spacedBy(Axf.space.one),
            horizontalAlignment = Alignment.End,
        ) {
            if (!following && meMarker != null) {
                M3Button(text = "Recenter", icon = "flag", onClick = { following = true }, tone = ButtonTone.PRIMARY)
            }
            TrackingCard()
        }
    }
}
