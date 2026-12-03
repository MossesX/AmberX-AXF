package {{package}}.features.comms.recorder

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import {{package}}.features.comms.chat.ChatMessage
import {{package}}.features.comms.chat.ChatRepository

/**
 * Written when Text messaging is picked too: a mic button for the chat composer.
 * Tap to record a voice note, tap again to send it to [conversationId].
 */
@Composable
fun VoiceNoteButton(conversationId: String) {
    val context = LocalContext.current
    val recorder = remember { VoiceRecorder(context) }
    val state by recorder.state.collectAsState()
    DisposableEffect(Unit) { onDispose { recorder.release() } }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { if (it) recorder.start() }
    val recording = state is RecorderState.Recording

    IconButton(
        onClick = {
            when {
                recording -> recorder.stop()?.let { rec ->
                    ChatRepository.get(context).send(conversationId, "", rec.file.absolutePath, rec.millis)
                }
                ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> recorder.start()
                else -> permission.launch(Manifest.permission.RECORD_AUDIO)
            }
        },
        colors = if (recording) IconButtonDefaults.filledIconButtonColors(containerColor = MaterialTheme.colorScheme.error) else IconButtonDefaults.iconButtonColors(),
    ) {
        Icon(
            if (recording) Icons.AutoMirrored.Filled.Send else Icons.Filled.Mic,
            contentDescription = if (recording) "Microphone on. Tap to send voice message" else "Record voice message",
        )
    }
}

/** Plays a voice note from a chat bubble. */
@Composable
fun rememberVoiceNotePlayer(): (ChatMessage) -> Unit {
    val context = LocalContext.current
    val recorder = remember { VoiceRecorder(context) }
    DisposableEffect(Unit) { onDispose { recorder.release() } }
    return { message -> message.audioPath?.let { recorder.play(java.io.File(it)) } }
}
