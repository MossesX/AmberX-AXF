package {{package}}.features.comms.relay

import android.content.Context

/** Written when End-to-end encryption is not picked; that feature ships its own binding at this path. */
internal fun bindCodec(@Suppress("UNUSED_PARAMETER") context: Context, @Suppress("UNUSED_PARAMETER") relay: RelayClient, @Suppress("UNUSED_PARAMETER") selfId: String): EnvelopeCodec = PlainCodec()
