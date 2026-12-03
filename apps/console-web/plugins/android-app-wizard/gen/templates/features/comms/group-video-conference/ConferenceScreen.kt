package {{package}}.features.comms.conference

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CallEnd
import androidx.compose.material.icons.filled.Cameraswitch
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material.icons.filled.VideocamOff
import androidx.compose.material3.Button
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FilledTonalIconToggleButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import org.webrtc.EglBase
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoTrack

private val callPermissions = arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)

/**
 * Route `call/{roomId}`: a group video call for the members of [roomId] (usually a group chat id).
 * Asks for camera and microphone, shows an always-visible "Camera and microphone on" bar, a tile per
 * participant and the call controls.
 */
@Composable
fun ConferenceScreen(roomId: String, title: String, members: List<String>, onLeave: () -> Unit) {
    val context = LocalContext.current
    var granted by remember {
        mutableStateOf(callPermissions.all { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED })
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        granted = result.values.all { it }
    }

    if (!granted) {
        Column(
            Modifier.fillMaxSize().padding(32.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text("Join $title", style = MaterialTheme.typography.headlineSmall)
            Text(
                "The call uses your camera and microphone while you are in it. Nothing is recorded.",
                style = MaterialTheme.typography.bodyLarge,
            )
            Button(onClick = { launcher.launch(callPermissions) }) { Text("Allow and join") }
        }
        return
    }

    val session = remember(roomId) { ConferenceSession(context, roomId, members) }
    DisposableEffect(session) {
        session.join()
        onDispose { session.leave() }
    }
    val participants by session.participants.collectAsState()
    val local by session.localVideo.collectAsState()
    val micOn by session.micOn.collectAsState()
    val cameraOn by session.cameraOn.collectAsState()

    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface)) {
        Surface(color = MaterialTheme.colorScheme.errorContainer, modifier = Modifier.fillMaxWidth()) {
            Text(
                when {
                    micOn && cameraOn -> "In call · camera and microphone on"
                    micOn -> "In call · microphone on"
                    cameraOn -> "In call · camera on"
                    else -> "In call · camera and microphone off"
                },
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onErrorContainer,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
        }

        val tiles = listOf(Triple("You", local, true)) +
            participants.values.map { Triple(it.id, it.video, it.connected) }
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = 160.dp),
            modifier = Modifier.weight(1f).padding(8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(tiles, key = { it.first }) { (name, track, connected) ->
                VideoTile(name, track, connected, session.egl, mirror = name == "You")
            }
        }
        if (participants.isEmpty()) {
            Text(
                "Waiting for others to join…",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.align(Alignment.CenterHorizontally).padding(8.dp),
            )
        }

        Row(
            Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FilledTonalIconToggleButton(checked = micOn, onCheckedChange = session::setMic) {
                Icon(if (micOn) Icons.Filled.Mic else Icons.Filled.MicOff, contentDescription = if (micOn) "Mute" else "Unmute")
            }
            FilledTonalIconToggleButton(checked = cameraOn, onCheckedChange = session::setCamera) {
                Icon(
                    if (cameraOn) Icons.Filled.Videocam else Icons.Filled.VideocamOff,
                    contentDescription = if (cameraOn) "Turn camera off" else "Turn camera on",
                )
            }
            FilledTonalIconButton(onClick = session::switchCamera, enabled = cameraOn) {
                Icon(Icons.Filled.Cameraswitch, contentDescription = "Switch camera")
            }
            FilledIconButton(
                onClick = onLeave,
                colors = IconButtonDefaults.filledIconButtonColors(containerColor = MaterialTheme.colorScheme.error),
            ) {
                Icon(Icons.Filled.CallEnd, contentDescription = "Leave call", tint = MaterialTheme.colorScheme.onError)
            }
        }
    }
}

@Composable
private fun VideoTile(name: String, track: VideoTrack?, connected: Boolean, egl: EglBase, mirror: Boolean) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier.aspectRatio(3f / 4f),
    ) {
        Box {
            if (track != null) {
                val renderer = remember { mutableStateOf<SurfaceViewRenderer?>(null) }
                AndroidView(
                    factory = { ctx ->
                        SurfaceViewRenderer(ctx).apply {
                            init(egl.eglBaseContext, null)
                            setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FILL)
                            setMirror(mirror)
                            track.addSink(this)
                            renderer.value = this
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                )
                DisposableEffect(track) {
                    onDispose {
                        renderer.value?.let { track.removeSink(it); it.release() }
                    }
                }
            }
            Text(
                if (connected) name else "$name · connecting",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.align(Alignment.BottomStart).padding(8.dp),
            )
        }
    }
}
