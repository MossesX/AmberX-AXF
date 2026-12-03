package {{package}}.features.comms.recorder

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeFloatingActionButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.delay
import java.text.DateFormat
import java.util.Date

/** Route `recorder`: record, list, play, delete. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RecorderScreen(showTopBar: Boolean = true) {
    val context = LocalContext.current
    val recorder = remember { VoiceRecorder(context) }
    val state by recorder.state.collectAsState()
    val recordings by recorder.recordings.collectAsState()
    val playing by recorder.playing.collectAsState()
    var denied by remember { mutableStateOf(false) }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        denied = !granted
        if (granted) recorder.start()
    }

    DisposableEffect(Unit) { onDispose { recorder.release() } }
    val view = LocalView.current
    DisposableEffect(state is RecorderState.Recording) {
        view.keepScreenOn = RecorderConfig.KEEP_SCREEN_ON && state is RecorderState.Recording
        onDispose { view.keepScreenOn = false }
    }

    fun toggle() {
        if (state is RecorderState.Recording) {
            recorder.stop()
        } else if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            recorder.start()
        } else {
            permission.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    Scaffold(topBar = { if (showTopBar) TopAppBar(title = { Text(RecorderConfig.SCREEN_TITLE) }) }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            (state as? RecorderState.Recording)?.let { MicOnBanner(it, recorder) }
            (state as? RecorderState.Error)?.let {
                Text(it.message, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp))
            }
            if (denied) {
                Text(
                    "Recording needs the microphone. Allow it in Settings › Apps › Permissions.",
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(16.dp),
                )
            }

            Column(
                Modifier.fillMaxWidth().padding(vertical = 32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                LargeFloatingActionButton(
                    onClick = ::toggle,
                    containerColor = if (state is RecorderState.Recording) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.primaryContainer,
                ) {
                    Icon(
                        if (state is RecorderState.Recording) Icons.Filled.Stop else Icons.Filled.Mic,
                        contentDescription = if (state is RecorderState.Recording) "Stop recording" else "Start recording",
                        modifier = Modifier.size(36.dp),
                    )
                }
                Text(
                    if (state is RecorderState.Recording) "Tap to stop" else "Tap to record",
                    style = MaterialTheme.typography.labelLarge,
                )
            }

            HorizontalDivider()
            if (recordings.isEmpty()) {
                Text(
                    "Your recordings appear here.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(24.dp),
                )
            }
            LazyColumn(Modifier.fillMaxSize()) {
                items(recordings, key = { it.file.absolutePath }) { rec ->
                    val isPlaying = playing == rec.file
                    ListItem(
                        headlineContent = { Text(rec.title) },
                        supportingContent = {
                            Text("${formatClock(rec.millis)} · ${DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(rec.createdAt))}")
                        },
                        leadingContent = {
                            IconButton(onClick = { if (isPlaying) recorder.stopPlayback() else recorder.play(rec.file) }) {
                                Icon(
                                    if (isPlaying) Icons.Filled.Stop else Icons.Filled.PlayArrow,
                                    contentDescription = if (isPlaying) "Stop" else "Play ${rec.title}",
                                )
                            }
                        },
                        trailingContent = {
                            IconButton(onClick = { recorder.delete(rec) }) {
                                Icon(Icons.Filled.Delete, contentDescription = "Delete ${rec.title}")
                            }
                        },
                    )
                }
            }
        }
    }
}

/** Always visible while the microphone is open: elapsed time, level, and a way to discard. */
@Composable
fun MicOnBanner(state: RecorderState.Recording, recorder: VoiceRecorder) {
    var elapsed by remember { mutableLongStateOf(0L) }
    var level by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(state.startedAt) {
        while (true) {
            elapsed = System.currentTimeMillis() - state.startedAt
            level = recorder.level()
            delay(100)
        }
    }
    Surface(color = MaterialTheme.colorScheme.errorContainer, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Mic, contentDescription = null, tint = MaterialTheme.colorScheme.onErrorContainer)
                Spacer(Modifier.size(8.dp))
                Text(
                    "Microphone on · ${formatClock(elapsed)} / ${formatClock(RecorderConfig.MAX_SECONDS * 1000L)}",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                )
                IconButton(onClick = { recorder.cancel() }) {
                    Icon(Icons.Filled.Close, contentDescription = "Discard recording", tint = MaterialTheme.colorScheme.onErrorContainer)
                }
            }
            Spacer(Modifier.height(4.dp))
            LinearProgressIndicator(progress = { level.coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth())
        }
    }
}

fun formatClock(millis: Long): String {
    val s = millis / 1000
    return "%d:%02d".format(s / 60, s % 60)
}
