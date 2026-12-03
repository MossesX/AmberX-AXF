package {{package}}.features.safety.indicator

import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.icons.AxfIcon
import ai.amberx.axf.ui.theme.Axf
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics

/**
 * The in-app notice. It sits above every screen while monitoring is active and has no close
 * button on purpose. Screen readers announce it when it appears or changes.
 */
@Composable
fun MonitoringBanner(modifier: Modifier = Modifier) {
    val active by Monitoring.active.collectAsState()
    if (!IndicatorConfig.BANNER_IN_APP || active.isEmpty()) return
    val mic = active.any { it.kind == MonitoringKind.MICROPHONE }
    Row(
        modifier.fillMaxWidth()
            .background(if (mic) Axf.colors.danger else Axf.colors.warning)
            .padding(horizontal = Axf.space.two, vertical = Axf.space.one)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Axf.space.one),
    ) {
        val on = if (mic) Axf.colors.onDanger else Axf.colors.onWarning
        AxfIcon(if (mic) "mic" else "eye", tint = on, contentDescription = null)
        AxfText(MonitoringText.describe(active, IndicatorConfig.SHOW_WHO), style = Axf.type.bodyMedium, color = on)
    }
}

/** Wraps the app's content so the banner is on every screen. The generated App host uses this. */
@Composable
fun WithMonitoringBanner(content: @Composable () -> Unit) {
    Column {
        MonitoringBanner()
        content()
    }
}
