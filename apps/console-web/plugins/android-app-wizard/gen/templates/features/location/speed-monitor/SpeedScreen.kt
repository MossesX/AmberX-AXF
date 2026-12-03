package {{package}}.location.speed

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.M3Badge
import ai.amberx.axf.ui.components.M3Button
import ai.amberx.axf.ui.theme.Axf
import {{package}}.location.LocationPreferences
import {{package}}.location.TrackingCard

/** The Speed screen (route `speed`): a large live readout, top/average/distance, the limit state and Reset trip. */
@Composable
fun SpeedScreen(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val state by SpeedMonitor.state.collectAsStateWithLifecycle()
    val units = remember { LocationPreferences(context).units }
    LaunchedEffect(Unit) { SpeedMonitor.start(context) }

    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Axf.space.two),
        verticalArrangement = Arrangement.spacedBy(Axf.space.two),
    ) {
        CurrentSpeed(state, units.speedFromMps(state.currentMps).toInt(), units.speedLabel)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Axf.space.one)) {
            Stat("Top", units.formatSpeed(state.maxMps), Modifier.weight(1f))
            Stat("Average", units.formatSpeed(state.averageMps), Modifier.weight(1f))
            Stat("Distance", units.formatDistance(state.distanceM), Modifier.weight(1f))
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            M3Button(text = "Reset trip", icon = "refresh", onClick = SpeedMonitor::resetTrip, tone = ButtonTone.NEUTRAL)
        }
        TrackingCard()
        AxfText("Speed is estimated from GPS and can lag or read low in tunnels and between tall buildings.", muted = true)
    }
}

/** The big number. Also the `current-speed` data view other screens (the map card) can place. */
@Composable
fun CurrentSpeed(state: SpeedState, value: Int, unitLabel: String, modifier: Modifier = Modifier) {
    val colors = Axf.colors
    AxfCard(
        modifier = modifier.fillMaxWidth(),
        title = "Speed",
        icon = "zap",
        actions = {
            when {
                !state.hasFix -> M3Badge(text = "Waiting for GPS", tone = "info")
                state.overLimit -> M3Badge(text = "Over limit", tone = "danger")
                else -> M3Badge(text = "Live", tone = "success")
            }
        },
    ) {
        Column(
            Modifier.fillMaxWidth().semantics { contentDescription = "$value $unitLabel" },
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            AxfText(
                text = if (state.hasFix) "$value" else "–",
                style = Axf.type.displayLarge,
                color = if (state.overLimit) colors.danger else colors.text,
            )
            AxfText(unitLabel, style = Axf.type.titleMedium, muted = true)
        }
    }
}

@Composable
private fun Stat(label: String, value: String, modifier: Modifier = Modifier) {
    AxfCard(modifier = modifier) {
        AxfText(label, style = Axf.type.labelMedium, muted = true)
        AxfText(value, style = Axf.type.titleMedium)
    }
}
