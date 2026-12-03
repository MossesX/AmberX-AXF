package {{package}}.features.comms.relay

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Dispatchers

/**
 * The one place the Communication features get their relay and codec from.
 * The generated Application calls [start] after sign-in and [stop] on sign-out.
 */
object Comms {
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    lateinit var relay: RelayClient
        private set
    lateinit var codec: EnvelopeCodec
        private set
    lateinit var selfId: String
        private set

    val isStarted: Boolean get() = ::relay.isInitialized

    fun start(context: Context, selfId: String, isDebug: Boolean) {
        if (isStarted && this.selfId == selfId) return
        RelayConfig.validate(isDebug)
        this.selfId = selfId
        relay = OkHttpRelayClient(scope)
        codec = bindCodec(context.applicationContext, relay, selfId)
        relay.connect(selfId)
    }

    fun stop() {
        if (isStarted) relay.disconnect()
    }
}
