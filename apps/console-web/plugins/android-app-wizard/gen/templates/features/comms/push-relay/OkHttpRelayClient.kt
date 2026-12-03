package {{package}}.features.comms.relay

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import kotlin.math.min

/** Control frames exchanged with the relay; envelopes travel inside [Frame.envelope]. */
@Serializable
private data class Frame(
    val op: String,
    val selfId: String? = null,
    val groupId: String? = null,
    val retentionDays: Int? = null,
    val envelope: Envelope? = null,
    val error: String? = null,
)

/**
 * [RelayClient] over one OkHttp WebSocket with exponential backoff and an offline outbox.
 */
class OkHttpRelayClient(
    private val scope: CoroutineScope,
    private val url: String = RelayConfig.RELAY_URL,
    private val maxBackoffSeconds: Int = RelayConfig.RECONNECT_MAX_SECONDS,
    private val outboxLimit: Int = 500,
) : RelayClient {

    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }
    private val http = OkHttpClient.Builder()
        .pingInterval(25, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val _state = MutableStateFlow<RelayState>(RelayState.Disconnected)
    override val state: StateFlow<RelayState> = _state.asStateFlow()

    private val _incoming = MutableSharedFlow<Envelope>(extraBufferCapacity = 256)
    override val incoming: SharedFlow<Envelope> = _incoming.asSharedFlow()

    private val outbox = ConcurrentLinkedQueue<Envelope>()
    private val groups = mutableSetOf<String>()
    @Volatile private var socket: WebSocket? = null
    private var selfId: String? = null
    private var reconnectJob: Job? = null
    private var attempt = 0
    private var wanted = false

    override fun connect(selfId: String) {
        this.selfId = selfId
        if (wanted) return
        wanted = true
        open()
    }

    override fun disconnect() {
        wanted = false
        reconnectJob?.cancel()
        socket?.close(1000, "bye")
        socket = null
        _state.value = RelayState.Disconnected
    }

    override fun send(envelope: Envelope): Boolean {
        val ws = socket
        if (ws != null && _state.value == RelayState.Connected) {
            if (ws.send(json.encodeToString(Frame(op = "send", envelope = envelope)))) return true
        }
        if (outbox.size >= outboxLimit) return false
        outbox.add(envelope)
        return true
    }

    override fun joinGroup(groupId: String) {
        synchronized(groups) { groups.add(groupId) }
        socket?.send(json.encodeToString(Frame(op = "join", groupId = groupId)))
    }

    override fun leaveGroup(groupId: String) {
        synchronized(groups) { groups.remove(groupId) }
        socket?.send(json.encodeToString(Frame(op = "leave", groupId = groupId)))
    }

    private fun open() {
        attempt += 1
        _state.value = RelayState.Connecting(attempt)
        val request = Request.Builder().url(url).build()
        socket = http.newWebSocket(request, Listener())
    }

    private fun scheduleReconnect(reason: String) {
        socket = null
        if (!wanted) return
        val wait = min(maxBackoffSeconds, 1 shl min(attempt, 6))
        _state.value = RelayState.Waiting(wait, reason)
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            delay(wait * 1000L)
            if (wanted) open()
        }
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            attempt = 0
            webSocket.send(
                json.encodeToString(
                    Frame(op = "hello", selfId = selfId, retentionDays = RelayConfig.RETENTION_DAYS),
                ),
            )
            synchronized(groups) { groups.toList() }.forEach {
                webSocket.send(json.encodeToString(Frame(op = "join", groupId = it)))
            }
            _state.value = RelayState.Connected
            while (true) {
                val next = outbox.peek() ?: break
                if (!webSocket.send(json.encodeToString(Frame(op = "send", envelope = next)))) break
                outbox.poll()
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (webSocket !== socket) return
            val frame = runCatching { json.decodeFromString<Frame>(text) }.getOrNull() ?: return
            when (frame.op) {
                "deliver" -> frame.envelope?.let { env ->
                    // Ack only what was handed on; the relay redelivers anything left unacknowledged.
                    if (_incoming.tryEmit(env)) {
                        webSocket.send(json.encodeToString(Frame(op = "ack", envelope = env.copy(body = ""))))
                    }
                }
                "error" -> {
                    // Drop the connection and come back with backoff, so queued envelopes are flushed again.
                    webSocket.close(1000, null)
                    scheduleReconnect(frame.error ?: "Relay error")
                }
            }
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            // A socket that was already replaced or dropped must not disturb the current one.
            if (webSocket !== socket) return
            scheduleReconnect(reason.ifBlank { "Closed" })
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (webSocket !== socket) return
            scheduleReconnect(t.message ?: "Network error")
        }
    }
}
