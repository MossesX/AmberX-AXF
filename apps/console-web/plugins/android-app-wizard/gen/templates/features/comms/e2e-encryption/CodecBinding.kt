package {{package}}.features.comms.relay

import android.content.Context
import {{package}}.features.comms.e2e.E2e
import {{package}}.features.comms.e2e.TinkEnvelopeCodec
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

/** Written instead of the plain binding when End-to-end encryption is picked. */
internal fun bindCodec(context: Context, relay: RelayClient, selfId: String): EnvelopeCodec {
    val codec = TinkEnvelopeCodec.create(context, selfId)
    E2e.codec = codec
    Comms.scope.launch {
        relay.incoming.filter { it.kind == EnvelopeKind.KEY }.collect { envelope ->
            val isNew = codec.directory.bundleOf(envelope.from) == null
            codec.directory.accept(envelope)
            // Answer a member we just learned about so both sides hold each other's key.
            if (isNew) codec.directory.publish(relay, to = envelope.from)
        }
    }
    return codec
}
