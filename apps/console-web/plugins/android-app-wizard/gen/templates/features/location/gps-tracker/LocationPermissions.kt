package {{package}}.location

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import ai.amberx.axf.ui.components.AxfCard
import ai.amberx.axf.ui.components.AxfText
import ai.amberx.axf.ui.components.ButtonTone
import ai.amberx.axf.ui.components.M3Button
import ai.amberx.axf.ui.theme.Axf

/** Permission checks for location. Approximate-only is accepted: tracking works, just less precisely. */
object LocationPermissions {
    private fun granted(context: Context, permission: String): Boolean =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    fun hasForeground(context: Context): Boolean =
        granted(context, Manifest.permission.ACCESS_COARSE_LOCATION) || granted(context, Manifest.permission.ACCESS_FINE_LOCATION)

    fun hasPrecise(context: Context): Boolean = granted(context, Manifest.permission.ACCESS_FINE_LOCATION)

    fun hasBackground(context: Context): Boolean =
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) hasForeground(context)
        else granted(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)

    fun hasNotifications(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || granted(context, Manifest.permission.POST_NOTIFICATIONS)

    /** Precise and approximate together, so Android 12+ shows its "Precise / Approximate" choice. */
    val foregroundRequest: Array<String> =
        if (LocationConfig.ACCURACY == "low") arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION)
        else arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

    fun openAppSettings(context: Context) {
        context.startActivity(
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }
}

/** The steps, in the order Android requires: notifications and foreground location first, background last and alone. */
enum class PermissionStep { NOTIFICATIONS, LOCATION, BACKGROUND }

/**
 * Asks for what tracking needs, one step at a time, always explaining first (Google Play's "prominent disclosure"):
 * the app shows [LocationPermissionPrompt] with the reason, and the system dialog only opens after Continue.
 */
@Stable
class LocationPermissionFlow internal constructor(
    private val context: Context,
    private val needBackground: Boolean,
    private val onReady: () -> Unit,
) {
    /** The step waiting for the user, or null when nothing is being asked. */
    var pending: PermissionStep? by mutableStateOf(null)
        internal set

    /** Set after a refusal; the prompt then offers Android settings instead of asking again. */
    var refused: PermissionStep? by mutableStateOf(null)
        internal set

    internal var launch: (PermissionStep) -> Unit = {}

    /** Starts (or continues) the flow. Calls onReady as soon as foreground location is granted and nothing else is due. */
    fun start() {
        refused = null
        pending = next()
        if (pending == null && LocationPermissions.hasForeground(context)) onReady()
    }

    fun accept() { pending?.let(launch) }

    fun dismiss() {
        val was = pending
        pending = null
        // Background and notifications are optional: tracking still runs while the app is open.
        if (was != PermissionStep.LOCATION && LocationPermissions.hasForeground(context)) onReady()
    }

    internal fun onResult(step: PermissionStep, granted: Boolean) {
        if (!granted && step == PermissionStep.LOCATION) {
            refused = step
            return
        }
        start()
    }

    private var askedNotifications = false
    private var askedBackground = false

    private fun next(): PermissionStep? = when {
        !askedNotifications && !LocationPermissions.hasNotifications(context) -> PermissionStep.NOTIFICATIONS.also { askedNotifications = true }
        !LocationPermissions.hasForeground(context) -> PermissionStep.LOCATION
        needBackground && !askedBackground && !LocationPermissions.hasBackground(context) -> PermissionStep.BACKGROUND.also { askedBackground = true }
        else -> null
    }
}

@Composable
fun rememberLocationPermissionFlow(needBackground: Boolean = LocationConfig.BACKGROUND, onReady: () -> Unit): LocationPermissionFlow {
    val context = LocalContext.current
    val latestOnReady by rememberUpdatedState(onReady)
    val flow = remember(context, needBackground) { LocationPermissionFlow(context, needBackground) { latestOnReady() } }
    val multi = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        flow.onResult(PermissionStep.LOCATION, result.values.any { it })
    }
    val single = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val step = flow.pending ?: return@rememberLauncherForActivityResult
        flow.onResult(step, granted)
    }
    flow.launch = { step ->
        when (step) {
            PermissionStep.LOCATION -> multi.launch(LocationPermissions.foregroundRequest)
            PermissionStep.NOTIFICATIONS ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) single.launch(Manifest.permission.POST_NOTIFICATIONS) else flow.onResult(step, true)
            // Android 11+ opens the location settings page for this one; the text tells the user what to pick.
            PermissionStep.BACKGROUND ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) single.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION) else flow.onResult(step, true)
        }
    }
    return flow
}

/** The explanation shown before each system prompt. Renders nothing when no step is pending. */
@Composable
fun LocationPermissionPrompt(flow: LocationPermissionFlow, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val refused = flow.refused
    val step = refused ?: flow.pending ?: return
    val (title, text) = when (step) {
        PermissionStep.NOTIFICATIONS -> LocationConfig.RATIONALE_NOTIFICATIONS_TITLE to LocationConfig.RATIONALE_NOTIFICATIONS_TEXT
        PermissionStep.LOCATION -> LocationConfig.RATIONALE_LOCATION_TITLE to
            (if (LocationConfig.ACCURACY == "low") LocationConfig.RATIONALE_LOCATION_TEXT else LocationConfig.RATIONALE_LOCATION_TEXT + "\n\n" + LocationConfig.RATIONALE_PRECISE_TEXT)
        PermissionStep.BACKGROUND -> LocationConfig.RATIONALE_BACKGROUND_TITLE to LocationConfig.RATIONALE_BACKGROUND_TEXT
    }
    AxfCard(modifier = modifier.fillMaxWidth(), title = title, icon = if (step == PermissionStep.NOTIFICATIONS) "bell" else "map") {
        AxfText(text, style = Axf.type.bodyMedium)
        if (refused != null) {
            AxfText("Location is off for this app. Turn it on in Android settings to start tracking.", muted = true)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Axf.space.one, Alignment.End)) {
            M3Button(text = "Not now", onClick = { flow.refused = null; flow.dismiss() }, tone = ButtonTone.GHOST)
            if (refused != null) {
                M3Button(text = "Open settings", onClick = { flow.refused = null; flow.pending = null; LocationPermissions.openAppSettings(context) }, tone = ButtonTone.PRIMARY)
            } else {
                M3Button(text = "Continue", onClick = flow::accept, tone = ButtonTone.PRIMARY)
            }
        }
    }
}
