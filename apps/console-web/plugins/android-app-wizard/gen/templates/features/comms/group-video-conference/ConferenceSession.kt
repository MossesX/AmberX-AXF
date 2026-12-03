package {{package}}.features.comms.conference

import android.content.Context
import {{package}}.features.comms.relay.Comms
import {{package}}.features.comms.relay.Envelope
import {{package}}.features.comms.relay.EnvelopeKind
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.webrtc.AudioTrack
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoTrack
import java.util.UUID

/** Values picked in the wizard for Group video conference. */
object ConferenceConfig {
    const val MAX_PARTICIPANTS: Int = {{config.maxParticipants}}
    const val START_WITH_CAMERA: Boolean = {{config.startWithCamera}}
    const val START_MUTED: Boolean = {{config.startMuted}}
    const val VIDEO_QUALITY: String = {{config.videoQuality}}
    const val STUN_URL: String = {{config.stunUrl}}
    const val TURN_URL: String = {{config.turnUrl}}

    val captureSize: Pair<Int, Int> get() = when (VIDEO_QUALITY) {
        "low" -> 480 to 360
        "high" -> 1280 to 720
        else -> 960 to 540
    }
}

/** Signaling message carried inside a SIGNAL envelope (sealed by the codec like any other body). */
@Serializable
internal data class Signal(
    val type: String,
    val room: String,
    val sdp: String? = null,
    val sdpType: String? = null,
    val candidate: String? = null,
    val sdpMid: String? = null,
    val sdpMLineIndex: Int = 0,
)

data class Participant(
    val id: String,
    val video: VideoTrack? = null,
    val connected: Boolean = false,
)

/**
 * A group call as a full mesh: one PeerConnection per other participant, signaling through the relay.
 * Mesh keeps the relay free of media and every stream DTLS-SRTP encrypted end to end; it suits small
 * groups (the wizard caps it). For larger calls, replace this class with an SFU client behind the same API.
 *
 * Glare rule: of two participants, the one with the smaller id sends the offer.
 */
class ConferenceSession(
    private val context: Context,
    val room: String,
    private val members: List<String>,
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val self = Comms.selfId
    val egl: EglBase = EglBase.create()

    private val factory: PeerConnectionFactory by lazy {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext).createInitializationOptions(),
        )
        PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
    }

    private val iceServers: List<PeerConnection.IceServer> get() = buildList {
        if (ConferenceConfig.STUN_URL.isNotBlank()) add(PeerConnection.IceServer.builder(ConferenceConfig.STUN_URL).createIceServer())
        // TURN credentials are issued per session by your backend; set them before join() via [turnCredentials].
        if (ConferenceConfig.TURN_URL.isNotBlank()) {
            add(
                PeerConnection.IceServer.builder(ConferenceConfig.TURN_URL)
                    .setUsername(turnCredentials?.first.orEmpty())
                    .setPassword(turnCredentials?.second.orEmpty())
                    .createIceServer(),
            )
        }
    }

    private var capturer: CameraVideoCapturer? = null
    private var textureHelper: SurfaceTextureHelper? = null
    private var localAudio: AudioTrack? = null
    private var localVideoTrack: VideoTrack? = null
    private val peers = mutableMapOf<String, PeerConnection>()
    /** ICE candidates that arrived before the remote description; added once it is set. */
    private val pendingIce = mutableMapOf<String, MutableList<IceCandidate>>()
    private var listener: Job? = null

    private val _participants = MutableStateFlow<Map<String, Participant>>(emptyMap())
    val participants: StateFlow<Map<String, Participant>> = _participants.asStateFlow()

    private val _localVideo = MutableStateFlow<VideoTrack?>(null)
    val localVideo: StateFlow<VideoTrack?> = _localVideo.asStateFlow()

    private val _micOn = MutableStateFlow(!ConferenceConfig.START_MUTED)
    val micOn: StateFlow<Boolean> = _micOn.asStateFlow()

    private val _cameraOn = MutableStateFlow(ConferenceConfig.START_WITH_CAMERA)
    val cameraOn: StateFlow<Boolean> = _cameraOn.asStateFlow()

    /** Joins the call. The caller holds CAMERA and RECORD_AUDIO. */
    fun join() {
        localAudio = factory.createAudioTrack("a-$self", factory.createAudioSource(MediaConstraints())).apply {
            setEnabled(_micOn.value)
        }
        startCamera()
        listener = Comms.scope.launch {
            Comms.relay.incoming.filter { it.kind == EnvelopeKind.SIGNAL }.collect(::onEnvelope)
        }
        broadcast(Signal(type = "join", room = room))
    }

    fun leave() {
        broadcast(Signal(type = "leave", room = room))
        listener?.cancel()
        peers.values.forEach { it.close() }
        peers.clear()
        runCatching { capturer?.stopCapture() }
        capturer?.dispose()
        textureHelper?.dispose()
        localVideoTrack?.dispose()
        localAudio?.dispose()
        _participants.value = emptyMap()
        _localVideo.value = null
        egl.release()
    }

    fun setMic(on: Boolean) {
        localAudio?.setEnabled(on)
        _micOn.value = on
    }

    fun setCamera(on: Boolean) {
        localVideoTrack?.setEnabled(on)
        if (on) capturer?.startCapture(ConferenceConfig.captureSize.first, ConferenceConfig.captureSize.second, 30)
        else runCatching { capturer?.stopCapture() }
        _cameraOn.value = on
    }

    fun switchCamera() {
        capturer?.switchCamera(null)
    }

    // --- signaling ---------------------------------------------------------------------------

    private fun onEnvelope(env: Envelope) {
        if (env.from == self) return
        val signal = Comms.codec.open(env.body, env.from)
            ?.let { runCatching { json.decodeFromString<Signal>(String(it)) }.getOrNull() }
            ?.takeIf { it.room == room } ?: return
        val from = env.from
        when (signal.type) {
            "join" -> {
                send(from, Signal(type = "present", room = room))
                meet(from)
            }
            "present" -> meet(from)
            "offer" -> {
                val pc = peerFor(from) ?: return
                pc.setRemoteDescription(Sdp { flushIce(from); pc.createAnswer(Sdp(onCreate = { answer ->
                    pc.setLocalDescription(Sdp(), answer)
                    send(from, Signal(type = "answer", room = room, sdp = answer.description, sdpType = "answer"))
                }), MediaConstraints()) }, SessionDescription(SessionDescription.Type.OFFER, signal.sdp))
            }
            "answer" -> peers[from]?.setRemoteDescription(Sdp { flushIce(from) }, SessionDescription(SessionDescription.Type.ANSWER, signal.sdp))
            "ice" -> {
                val candidate = IceCandidate(signal.sdpMid, signal.sdpMLineIndex, signal.candidate)
                val pc = peers[from]
                if (pc?.remoteDescription != null) pc.addIceCandidate(candidate)
                else synchronized(pendingIce) { pendingIce.getOrPut(from) { mutableListOf() }.add(candidate) }
            }
            "leave" -> drop(from)
        }
    }

    /** Both sides know each other now; the smaller id offers. */
    private fun meet(other: String) {
        if (peers.containsKey(other) || self > other) return
        val pc = peerFor(other) ?: return
        pc.createOffer(Sdp(onCreate = { offer ->
            pc.setLocalDescription(Sdp(), offer)
            send(other, Signal(type = "offer", room = room, sdp = offer.description, sdpType = "offer"))
        }), MediaConstraints())
    }

    private fun peerFor(other: String): PeerConnection? {
        peers[other]?.let { return it }
        if (peers.size + 2 > ConferenceConfig.MAX_PARTICIPANTS) return null
        val config = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }
        val pc = factory.createPeerConnection(config, PeerObserver(other)) ?: return null
        localAudio?.let { pc.addTrack(it, listOf("s-$self")) }
        localVideoTrack?.let { pc.addTrack(it, listOf("s-$self")) }
        peers[other] = pc
        _participants.value = _participants.value + (other to Participant(other))
        return pc
    }

    private fun flushIce(other: String) {
        val pc = peers[other] ?: return
        synchronized(pendingIce) { pendingIce.remove(other) }?.forEach { pc.addIceCandidate(it) }
    }

    private fun drop(other: String) {
        synchronized(pendingIce) { pendingIce.remove(other) }
        peers.remove(other)?.close()
        _participants.value = _participants.value - other
    }

    private fun send(to: String, signal: Signal) = post(signal, to = to, recipients = listOf(to))

    private fun broadcast(signal: Signal) = post(signal, to = null, recipients = members.filter { it != self })

    private fun post(signal: Signal, to: String?, recipients: List<String>) {
        Comms.relay.send(
            Envelope(
                id = UUID.randomUUID().toString(),
                kind = EnvelopeKind.SIGNAL,
                from = self,
                to = to,
                groupId = room.takeIf { to == null },
                sentAt = System.currentTimeMillis(),
                body = Comms.codec.seal(json.encodeToString(signal).toByteArray(), recipients),
            ),
        )
    }

    private fun startCamera() {
        val enumerator = Camera2Enumerator(context)
        val name = enumerator.deviceNames.firstOrNull { enumerator.isFrontFacing(it) } ?: enumerator.deviceNames.firstOrNull() ?: return
        val cam = enumerator.createCapturer(name, null)
        val helper = SurfaceTextureHelper.create("conference-capture", egl.eglBaseContext)
        val source = factory.createVideoSource(false)
        cam.initialize(helper, context, source.capturerObserver)
        if (_cameraOn.value) cam.startCapture(ConferenceConfig.captureSize.first, ConferenceConfig.captureSize.second, 30)
        capturer = cam
        textureHelper = helper
        localVideoTrack = factory.createVideoTrack("v-$self", source).apply { setEnabled(_cameraOn.value) }
        _localVideo.value = localVideoTrack
    }

    private inner class PeerObserver(private val other: String) : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) {
            send(other, Signal(type = "ice", room = room, candidate = candidate.sdp, sdpMid = candidate.sdpMid, sdpMLineIndex = candidate.sdpMLineIndex))
        }

        override fun onAddTrack(receiver: RtpReceiver, streams: Array<out MediaStream>) {
            val track = receiver.track() as? VideoTrack ?: return
            update(other) { it.copy(video = track) }
        }

        override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
            when (state) {
                PeerConnection.PeerConnectionState.CONNECTED -> update(other) { it.copy(connected = true) }
                PeerConnection.PeerConnectionState.FAILED, PeerConnection.PeerConnectionState.CLOSED -> drop(other)
                else -> Unit
            }
        }

        override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit
        override fun onAddStream(stream: MediaStream) = Unit
        override fun onRemoveStream(stream: MediaStream) = Unit
        override fun onDataChannel(channel: DataChannel) = Unit
        override fun onRenegotiationNeeded() = Unit
    }

    private fun update(id: String, change: (Participant) -> Participant) {
        val current = _participants.value[id] ?: Participant(id)
        _participants.value = _participants.value + (id to change(current))
    }

    companion object {
        /** Short-lived TURN username/password from your backend, set before [join]. */
        @Volatile
        var turnCredentials: Pair<String, String>? = null
    }
}

/** SdpObserver with only the callbacks a caller needs. */
private class Sdp(
    private val onCreate: (SessionDescription) -> Unit = {},
    private val onSet: () -> Unit = {},
) : SdpObserver {
    override fun onCreateSuccess(description: SessionDescription) = onCreate(description)
    override fun onSetSuccess() = onSet()
    override fun onCreateFailure(error: String?) = Unit
    override fun onSetFailure(error: String?) = Unit
}
