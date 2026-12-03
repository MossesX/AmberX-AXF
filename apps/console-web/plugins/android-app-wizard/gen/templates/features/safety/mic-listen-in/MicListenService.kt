package {{package}}.features.safety.listen

import android.Manifest
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.ToneGenerator
import android.os.Build
import android.os.IBinder
import android.util.Base64
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import {{package}}.features.safety.consent.ConsentStore
import {{package}}.features.safety.indicator.Monitoring
import {{package}}.features.safety.indicator.MonitoringKind
import {{package}}.features.safety.indicator.MonitoringNotice
import {{package}}.features.safety.indicator.MonitoringStart
import {{package}}.features.safety.link.LinkStore
import {{package}}.features.safety.link.SafetyChannel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Sends this phone's microphone to one linked parent, as a foreground service of type
 * "microphone".
 *
 * The microphone opens only after [Monitoring.begin] has put the monitoring notice on screen, and
 * the service's own notification is that same notice, so audio can never flow without it. Consent,
 * the notice and the link are re-checked every second; if any of them goes away the service stops.
 */
class MicListenService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var capture: Job? = null
    private var listenerId: String? = null
    private var listenerName: String = ""

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> begin(intent.getStringExtra(EXTRA_PARENT_ID).orEmpty())
            ACTION_STOP -> finish(if (intent.getBooleanExtra(EXTRA_BY_CHILD, false)) "Stopped on the phone." else "Stopped.")
            else -> stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun begin(parentId: String) {
        ConsentStore.load(this)
        LinkStore.load(this)
        val parent = LinkStore.state.value.peer(parentId)
        val refusal = ListenRules.refusal(
            ListenChecks(
                fromLinkedParent = LinkStore.state.value.isParent(parentId),
                consented = ConsentStore.allows(MonitoringKind.MICROPHONE.capability),
                noticeVisible = MonitoringNotice.canShow(this),
                microphoneGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED,
                endToEnd = SafetyChannel.endToEnd,
                alreadyListening = capture != null,
            ),
        )
        if (refusal != null || parent == null) return refuse(parentId, refusal ?: "Only a linked parent can ask to listen.")
        val started = Monitoring.begin(this, MonitoringKind.MICROPHONE, parent.peerName)
        if (started is MonitoringStart.Refused) return refuse(parentId, started.reason)

        listenerId = parentId
        listenerName = parent.peerName
        try {
            ServiceCompat.startForeground(
                this, MonitoringNotice.NOTIFICATION_ID, MonitoringNotice.build(this, Monitoring.active.value),
                if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0,
            )
        } catch (e: Exception) {
            // Android refuses a microphone service started while the app is hidden. Ask on screen instead.
            Monitoring.end(this, MonitoringKind.MICROPHONE)
            listenerId = null
            ListenIn.askOnDevice(this, parentId)
            stopSelf()
            return
        }
        if (ListenConfig.START_TONE) runCatching {
            ToneGenerator(AudioManager.STREAM_NOTIFICATION, 80).apply { startTone(ToneGenerator.TONE_PROP_BEEP2, 250) }
        }
        _session.value = ListenSession(parentId, parent.peerName, System.currentTimeMillis())
        SafetyChannel.send(parentId, ListenProtocol.STARTED)
        capture = scope.launch { record(parentId) }
    }

    private suspend fun record(parentId: String) {
        val rate = ListenConfig.SAMPLE_RATE
        val frame = ListenProtocol.frameBytes(rate)
        val minBuffer = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val recorder = try {
            @Suppress("MissingPermission")
            AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuffer, frame * 4))
        } catch (e: Exception) {
            return finish("The microphone could not be opened.")
        }
        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder.release()
            return finish("The microphone could not be opened.")
        }
        val startedAt = System.currentTimeMillis()
        var lastCheck = 0L
        var seq = 0L
        var reason = "Stopped."
        val buffer = ByteArray(frame)
        try {
            recorder.startRecording()
            while (currentCoroutineContext().isActive) {
                val now = System.currentTimeMillis()
                if (now - lastCheck >= 1_000) {
                    lastCheck = now
                    if (!Monitoring.mayContinue(this, MonitoringKind.MICROPHONE)) { reason = "Consent or the monitoring notice was turned off."; break }
                    if (!LinkStore.state.value.isParent(parentId)) { reason = "The link was removed."; break }
                    if (!SafetyChannel.endToEnd) { reason = "End-to-end encryption is not active."; break }
                    if (ListenRules.timeLimitReached(startedAt, now, ListenConfig.MAX_MINUTES)) { reason = "The ${ListenConfig.MAX_MINUTES} minute limit was reached."; break }
                }
                val read = recorder.read(buffer, 0, frame)
                if (read <= 0) { reason = "The microphone stopped."; break }
                SafetyChannel.send(
                    parentId, ListenProtocol.AUDIO,
                    mapOf(ListenProtocol.FIELD_SEQ to (seq++).toString(), ListenProtocol.FIELD_PCM to Base64.encodeToString(buffer, 0, read, Base64.NO_WRAP)),
                )
            }
        } finally {
            runCatching { recorder.stop() }
            recorder.release()
        }
        // Already finished when the stop came from outside the loop.
        if (listenerId == parentId) finish(reason)
    }

    private fun refuse(parentId: String, reason: String) {
        SafetyChannel.send(parentId, ListenProtocol.DECLINED, mapOf(ListenProtocol.FIELD_REASON to reason))
        if (capture == null) stopSelf()
    }

    private fun finish(reason: String) {
        val parentId = listenerId
        listenerId = null
        capture?.cancel()
        capture = null
        _session.value = null
        Monitoring.end(this, MonitoringKind.MICROPHONE)
        if (parentId != null) SafetyChannel.send(parentId, ListenProtocol.ENDED, mapOf(ListenProtocol.FIELD_REASON to reason))
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
        MonitoringNotice.show(this, Monitoring.active.value)
        stopSelf()
    }

    override fun onDestroy() {
        if (listenerId != null) finish("Stopped.")
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        const val ACTION_START = "{{package}}.safety.LISTEN_START"
        const val ACTION_STOP = "{{package}}.safety.LISTEN_STOP"
        const val EXTRA_PARENT_ID = "parentId"
        const val EXTRA_BY_CHILD = "byChild"

        private val _session = MutableStateFlow<ListenSession?>(null)

        /** The running session on this (monitored) phone, or null. */
        val session: StateFlow<ListenSession?> = _session

        fun startIntent(context: Context, parentId: String): Intent =
            Intent(context, MicListenService::class.java).setAction(ACTION_START).putExtra(EXTRA_PARENT_ID, parentId)

        fun stopIntent(context: Context, byChild: Boolean): Intent =
            Intent(context, MicListenService::class.java).setAction(ACTION_STOP).putExtra(EXTRA_BY_CHILD, byChild)
    }
}

data class ListenSession(val parentId: String, val parentName: String, val startedAt: Long)
