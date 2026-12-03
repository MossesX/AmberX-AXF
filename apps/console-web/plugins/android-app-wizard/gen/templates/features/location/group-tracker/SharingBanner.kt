package {{package}}.location.group

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.M3Button
import ai.amberx.axf.ui.icons.AxfIcon
import ai.amberx.axf.ui.theme.Axf

/**
 * Always-visible notice on this member's own screen while their location is shared. It cannot be hidden by the app
 * configuration: a member must always be able to see that they are being located, and pause it when allowed.
 */
@Composable
fun SharingBanner(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val sharing by GroupLocations.sharing.collectAsStateWithLifecycle()
    val error by GroupLocations.lastError.collectAsStateWithLifecycle()
    val colors = Axf.colors
    val tone = if (sharing) colors.successSoft else colors.warningSoft
    val fg = if (sharing) colors.success else colors.warning

    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = Axf.space.touchTarget)
                .background(tone, Axf.shapes.smShape)
                .padding(horizontal = Axf.space.two, vertical = Axf.space.one)
                .semantics { liveRegion = LiveRegionMode.Polite },
            horizontalArrangement = Arrangement.spacedBy(Axf.space.oneHalf),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AxfIcon(if (sharing) "users" else "pause", tint = fg, contentDescription = null)
            AxfText(
                text = if (sharing) GroupConfig.SHARING_BANNER else "Location sharing is paused",
                modifier = Modifier.weight(1f),
                color = fg,
            )
            if (sharing && GroupConfig.ALLOW_PAUSE) {
                M3Button(text = "Pause", icon = "pause", onClick = { GroupLocations.setSharing(context, false) }, tone = ButtonTone.GHOST)
            } else if (!sharing) {
                M3Button(text = "Resume", icon = "play", onClick = { GroupLocations.setSharing(context, true) }, tone = ButtonTone.PRIMARY)
            }
        }
        error?.let { AxfText(it, muted = true, modifier = Modifier.padding(top = Axf.space.half)) }
    }
}
