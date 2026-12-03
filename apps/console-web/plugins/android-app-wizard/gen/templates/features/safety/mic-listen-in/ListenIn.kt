package {{package}}.features.safety.listen

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import {{package}}.features.comms.relay.Comms
import {{package}}.features.safety.indicator.MonitoringNotice
import {{package}}.features.safety.link.FamilyRole
import {{package}}.features.safety.link.LinkStore
import {{package}}.features.safety.link.SafetyChannel
import {{package}}.features.safety.link.SafetyMessage
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/** What the parent's screen shows for one child. */
sealed interface ListenState {
    data object Idle : ListenState
    data class Asking(val childId: String) : ListenState
    data class Listening(val childId: String, val since: Long) : ListenState
    data class Ended(val reason: String) : ListenState
}

/** A request waiting for the child to answer on their own phone. */
data class ListenRequest(val parentId: String, val parentName: String, val at: Long)

/**
 * Listen in, both ends.
 *
 * Parent: [request] asks a linked child's phone; audio that comes back is played here.
 * Child: a request from a linked parent either starts [MicListenService] (auto mode, app open) or
 * shows an Allow / Not now prompt. Nothing is ever recorded to a file on either phone.
 */
object ListenIn {
    private const val REQUEST_CHANNEL = "safety_listen_request"
    private const val REQUEST_NOTIFICATION = 0x5AFE02
    private var job: Job? = null
    private var timeout: Job? = null
    private var track: AudioTrack? = null
    private val _state = MutableStateFlow<ListenState>(ListenState.Idle)
    private val _pending = MutableStateFlow<ListenRequest?>(null)

    val state: StateFlow<ListenState> = _state

    /** Child: the request to answer on screen, if any. */
    val pending: StateFlow<ListenRequest?> = _pending

    /** Call once after ParentLink.start. */
    fun start(context: Context) {
        if (job != null || !Comms.isStarted) return
        val app = context.applicationContext
        job = Comms.scope.launch { SafetyChannel.incoming.collect { handle(app, it) } }
    }

    // Parent side

    fun request(childId: String) {
        if (LinkStore.state.value.role != FamilyRole.PARENT) return
        if (!SafetyChannel.endToEnd) { _state.value = ListenState.Ended("End-to-end encryption is not active, so listening is off."); return }
        if (!SafetyChannel.send(childId, ListenProtocol.REQUEST)) { _state.value = ListenState.Ended("Could not reach that phone."); return }
        _state.value = ListenState.Asking(childId)
        timeout?.cancel()
        timeout = Comms.scope.launch {
            delay(ListenConfig.REQUEST_TIMEOUT_SECONDS * 1_000L)
            if (_state.value is ListenState.Asking) _state.value = ListenState.Ended("No answer.")
        }
    }

    fun stopListening() {
        val childId = when (val s = _state.value) { is ListenState.Listening -> s.childId; is ListenState.Asking -> s.childId; else -> null }
        if (childId != null) SafetyChannel.send(childId, ListenProtocol.STOP)
        releasePlayer()
        _state.value = ListenState.Idle
    }

    // Child side

    fun allow(context: Context) {
        val request = _pending.value ?: return
        clearRequest(context)
        ContextCompat.startForegroundService(context, MicListenService.startIntent(context, request.parentId))
    }

    fun decline(context: Context) {
        val request = _pending.value ?: return
        clearRequest(context)
        SafetyChannel.send(request.parentId, ListenProtocol.DECLINED, mapOf(ListenProtocol.FIELD_REASON to "Not now."))
    }

    fun stopOnDevice(context: Context) {
        if (ListenConfig.CHILD_CAN_STOP) context.startService(MicListenService.stopIntent(context, byChild = true))
    }

    /** Shows the Allow / Not now prompt as a notification and in the app. */
    internal fun askOnDevice(context: Context, parentId: String) {
        val parent = LinkStore.state.value.peer(parentId) ?: return
        _pending.value = ListenRequest(parentId, parent.peerName, System.currentTimeMillis())
        if (!MonitoringNotice.canShow(context)) return
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(REQUEST_CHANNEL) == null) {
            manager.createNotificationChannel(NotificationChannel(REQUEST_CHANNEL, "Listen requests", NotificationManager.IMPORTANCE_HIGH))
        }
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        // Tapping Allow is the user action Android needs before a hidden app may open the microphone.
        val allow = PendingIntent.getForegroundService(context, 1, MicListenService.startIntent(context, parentId), flags)
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { PendingIntent.getActivity(context, 2, it, flags) }
        val notification = NotificationCompat.Builder(context, REQUEST_CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("${parent.peerName} wants to listen")
            .setContentText("Allow ${parent.peerName} to hear this phone's microphone?")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setAutoCancel(true)
            .setTimeoutAfter(ListenConfig.REQUEST_TIMEOUT_SECONDS * 1_000L)
            .setContentIntent(open)
            .addAction(0, "Allow", allow)
            .build()
        @Suppress("MissingPermission")
        NotificationManagerCompat.from(context).notify(REQUEST_NOTIFICATION, notification)
    }

    private fun clearRequest(context: Context) {
        _pending.value = null
        NotificationManagerCompat.from(context).cancel(REQUEST_NOTIFICATION)
    }

    private fun handle(context: Context, message: SafetyMessage) {
        when (message.type) {
            ListenProtocol.REQUEST -> {
                // Only a linked parent may ask, and only a child's phone answers.
                if (LinkStore.state.value.role != FamilyRole.CHILD || !SafetyChannel.fromParent(message)) return
                val visible = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
                if (ListenRules.shouldAsk(ListenConfig.START_MODE, visible)) askOnDevice(context, message.from)
                else runCatching { ContextCompat.startForegroundService(context, MicListenService.startIntent(context, message.from)) }
                    .onFailure { askOnDevice(context, message.from) }
            }
            ListenProtocol.STOP -> if (MicListenService.session.value?.parentId == message.from) {
                context.startService(MicListenService.stopIntent(context, byChild = false))
            } else if (_pending.value?.parentId == message.from) clearRequest(context)
            ListenProtocol.STARTED -> (_state.value as? ListenState.Asking)?.takeIf { it.childId == message.from }?.let {
                _state.value = ListenState.Listening(message.from, System.currentTimeMillis())
            }
            ListenProtocol.AUDIO -> (_state.value as? ListenState.Listening)?.takeIf { it.childId == message.from }?.let {
                val pcm = runCatching { Base64.decode(message[ListenProtocol.FIELD_PCM].orEmpty(), Base64.NO_WRAP) }.getOrNull() ?: return
                player().write(pcm, 0, pcm.size, AudioTrack.WRITE_NON_BLOCKING)
            }
            ListenProtocol.DECLINED, ListenProtocol.ENDED -> {
                val s = _state.value
                val childId = when (s) { is ListenState.Listening -> s.childId; is ListenState.Asking -> s.childId; else -> null }
                if (childId == message.from) {
                    releasePlayer()
                    _state.value = ListenState.Ended(message[ListenProtocol.FIELD_REASON] ?: "Ended.")
                }
            }
        }
    }

    private fun player(): AudioTrack = track ?: AudioTrack.Builder()
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setAudioFormat(AudioFormat.Builder().setSampleRate(ListenConfig.SAMPLE_RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
        .setBufferSizeInBytes(ListenProtocol.frameBytes(ListenConfig.SAMPLE_RATE) * 10)
        .setTransferMode(AudioTrack.MODE_STREAM)
        .build().also { it.play(); track = it }

    private fun releasePlayer() {
        track?.let { runCatching { it.stop() }; it.release() }
        track = null
    }
}
