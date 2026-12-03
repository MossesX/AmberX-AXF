package {{package}}.features.comms.chat

import android.content.Context
import {{package}}.features.comms.relay.Comms
import {{package}}.features.comms.relay.Envelope
import {{package}}.features.comms.relay.EnvelopeKind
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Conversations and messages for direct and group chats. Sends through [Comms.relay], seals every
 * body with [Comms.codec] and keeps history in one JSON file in app-private storage.
 */
class ChatRepository private constructor(private val file: File) {

    @Serializable
    private data class Store(
        val conversations: Map<String, Conversation> = emptyMap(),
        val messages: Map<String, List<ChatMessage>> = emptyMap(),
    )

    private val json = Json { ignoreUnknownKeys = true }
    private val store = MutableStateFlow(load())
    private val _typing = MutableStateFlow<Map<String, Long>>(emptyMap())
    private var listener: Job? = null

    val conversations: Flow<List<Conversation>> =
        store.map { s -> s.conversations.values.sortedByDescending { it.lastAt } }

    /** conversationId -> time the peer last reported typing. */
    val typing: StateFlow<Map<String, Long>> = _typing.asStateFlow()

    fun messages(conversationId: String): Flow<List<ChatMessage>> =
        store.map { it.messages[conversationId].orEmpty() }

    fun conversation(conversationId: String): Flow<Conversation?> =
        store.map { it.conversations[conversationId] }

    /** Starts listening to the relay. Called once after [Comms.start]. */
    fun attach() {
        if (listener != null) return
        prune()
        store.value.conversations.values.filter { it.isGroup }.forEach { Comms.relay.joinGroup(it.id) }
        listener = Comms.scope.launch {
            Comms.relay.incoming.collect { env ->
                when (env.kind) {
                    EnvelopeKind.MESSAGE, EnvelopeKind.VOICE_NOTE -> receive(env)
                    EnvelopeKind.RECEIPT -> receipt(env)
                    EnvelopeKind.TYPING -> _typing.value = _typing.value + (conversationKey(env) to env.sentAt)
                }
            }
        }
    }

    fun upsertConversation(conversation: Conversation) {
        val isNew = store.value.conversations[conversation.id] == null
        upsertStored(conversation)
        if (isNew && Comms.isStarted) {
            if (conversation.isGroup) Comms.relay.joinGroup(conversation.id)
            if (conversation.isGroup) Comms.codec.announce(Comms.relay, groupId = conversation.id)
            else Comms.codec.announce(Comms.relay, memberId = conversation.id)
        }
    }

    private fun upsertStored(conversation: Conversation) = mutate { s ->
        val existing = s.conversations[conversation.id]
        s.copy(conversations = s.conversations + (conversation.id to (existing?.copy(
            title = conversation.title,
            members = conversation.members,
        ) ?: conversation)))
    }

    fun send(conversationId: String, text: String, audioPath: String? = null, audioMillis: Long = 0) {
        val trimmed = text.trim().take(ChatConfig.MAX_MESSAGE_LENGTH)
        if (trimmed.isEmpty() && audioPath == null) return
        val conv = store.value.conversations[conversationId] ?: return
        val message = ChatMessage(
            id = UUID.randomUUID().toString(),
            conversationId = conversationId,
            from = Comms.selfId,
            text = trimmed,
            sentAt = System.currentTimeMillis(),
            mine = true,
            audioPath = audioPath,
            audioMillis = audioMillis,
        )
        append(message)
        val audio = audioPath?.let { android.util.Base64.encodeToString(File(it).readBytes(), android.util.Base64.NO_WRAP) }
        val payload = ChatPayload(
            messageId = message.id,
            text = trimmed,
            groupTitle = conv.title.takeIf { conv.isGroup },
            members = conv.members.takeIf { conv.isGroup },
            audio = audio,
            audioMillis = audioMillis,
        )
        val ok = dispatch(conv, if (audio != null) EnvelopeKind.VOICE_NOTE else EnvelopeKind.MESSAGE, payload)
        setDelivery(conversationId, message.id, if (ok) Delivery.Sent else Delivery.Failed)
    }

    fun retry(message: ChatMessage) {
        deleteMessage(message)
        send(message.conversationId, message.text, message.audioPath, message.audioMillis)
    }

    fun deleteMessage(message: ChatMessage) = mutate { s ->
        s.copy(messages = s.messages + (message.conversationId to s.messages[message.conversationId].orEmpty().filterNot { it.id == message.id }))
    }

    fun markRead(conversationId: String) {
        val conv = store.value.conversations[conversationId] ?: return
        if (conv.unread == 0) return
        mutate { s -> s.copy(conversations = s.conversations + (conversationId to conv.copy(unread = 0))) }
        if (!ChatConfig.READ_RECEIPTS) return
        store.value.messages[conversationId].orEmpty()
            .filter { !it.mine }
            .takeLast(1)
            .forEach { dispatch(conv, EnvelopeKind.RECEIPT, ChatPayload(messageId = it.id, receipt = Delivery.Read), only = it.from) }
    }

    fun setTyping(conversationId: String) {
        if (!ChatConfig.TYPING_INDICATOR) return
        val conv = store.value.conversations[conversationId] ?: return
        dispatch(conv, EnvelopeKind.TYPING, ChatPayload(messageId = ""))
    }

    fun deleteConversation(conversationId: String) = mutate { s ->
        s.copy(conversations = s.conversations - conversationId, messages = s.messages - conversationId)
    }

    // --- internals -------------------------------------------------------------------------

    private fun dispatch(conv: Conversation, kind: String, payload: ChatPayload, only: String? = null): Boolean {
        val recipients = only?.let(::listOf) ?: if (conv.isGroup) conv.members.filter { it != Comms.selfId } else listOf(conv.id)
        val body = Comms.codec.seal(json.encodeToString(payload).toByteArray(), recipients)
        return Comms.relay.send(
            Envelope(
                id = UUID.randomUUID().toString(),
                kind = kind,
                from = Comms.selfId,
                to = if (conv.isGroup && only == null) null else recipients.first(),
                groupId = conv.id.takeIf { conv.isGroup },
                sentAt = System.currentTimeMillis(),
                body = body,
            ),
        )
    }

    private fun conversationKey(env: Envelope) = env.groupId ?: env.from

    private fun open(env: Envelope): ChatPayload? =
        Comms.codec.open(env.body, env.from)
            ?.let { runCatching { json.decodeFromString<ChatPayload>(String(it)) }.getOrNull() }

    private fun receive(env: Envelope) {
        val payload = open(env) ?: return
        val key = conversationKey(env)
        val audioPath = payload.audio?.let { b64 ->
            File(file.parentFile, "chat-audio").apply { mkdirs() }
                .resolve("${payload.messageId}.m4a")
                .apply { writeBytes(android.util.Base64.decode(b64, android.util.Base64.NO_WRAP)) }
                .absolutePath
        }
        if (store.value.conversations[key] == null) {
            env.groupId?.let { Comms.relay.joinGroup(it) }
            upsertConversation(
                Conversation(
                    id = key,
                    title = payload.groupTitle ?: env.from,
                    isGroup = env.groupId != null,
                    members = payload.members.orEmpty(),
                ),
            )
        }
        append(
            ChatMessage(
                id = payload.messageId,
                conversationId = key,
                from = env.from,
                text = payload.text,
                sentAt = env.sentAt,
                mine = false,
                delivery = Delivery.Delivered,
                audioPath = audioPath,
                audioMillis = payload.audioMillis,
            ),
        )
        _typing.value = _typing.value - key
        if (ChatConfig.READ_RECEIPTS) {
            store.value.conversations[key]?.let {
                dispatch(it, EnvelopeKind.RECEIPT, ChatPayload(messageId = payload.messageId, receipt = Delivery.Delivered), only = env.from)
            }
        }
    }

    private fun receipt(env: Envelope) {
        val payload = open(env) ?: return
        val state = payload.receipt ?: return
        val key = store.value.messages.entries.firstOrNull { (_, list) -> list.any { it.id == payload.messageId } }?.key ?: return
        setDelivery(key, payload.messageId, state)
    }

    private fun append(message: ChatMessage) = mutate { s ->
        val list = s.messages[message.conversationId].orEmpty()
        if (list.any { it.id == message.id }) return@mutate s
        val conv = s.conversations[message.conversationId]
        s.copy(
            messages = s.messages + (message.conversationId to list + message),
            conversations = if (conv == null) s.conversations else s.conversations + (conv.id to conv.copy(
                lastMessage = message.text.ifEmpty { "Voice message" },
                lastAt = message.sentAt,
                unread = if (message.mine) conv.unread else conv.unread + 1,
            )),
        )
    }

    private fun setDelivery(conversationId: String, messageId: String, state: Delivery) = mutate { s ->
        val list = s.messages[conversationId] ?: return@mutate s
        s.copy(messages = s.messages + (conversationId to list.map {
            val advances = state == Delivery.Failed || it.delivery.ordinal < state.ordinal
            if (it.id == messageId && advances) it.copy(delivery = state) else it
        }))
    }

    private fun prune() {
        if (ChatConfig.LOCAL_HISTORY_DAYS <= 0) return
        val cutoff = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(ChatConfig.LOCAL_HISTORY_DAYS.toLong())
        mutate { s -> s.copy(messages = s.messages.mapValues { (_, list) -> list.filter { it.sentAt >= cutoff } }) }
    }

    @Synchronized
    private fun mutate(change: (Store) -> Store) {
        val next = change(store.value)
        if (next === store.value) return
        store.value = next
        Comms.scope.launch { persist(next) }
    }

    @Synchronized
    private fun persist(s: Store) {
        val tmp = File(file.path + ".tmp")
        tmp.writeText(json.encodeToString(s))
        tmp.renameTo(file)
    }

    private fun load(): Store =
        runCatching { json.decodeFromString<Store>(file.readText()) }.getOrDefault(Store())

    companion object {
        @Volatile private var instance: ChatRepository? = null

        fun get(context: Context): ChatRepository = instance ?: synchronized(this) {
            instance ?: ChatRepository(File(context.applicationContext.filesDir, "chat-store.json")).also { instance = it }
        }

        /** How long a typing report stays visible. */
        const val TYPING_TTL_MS = 6_000L
    }

    /** Clears stale typing marks every second; screens run it from a LaunchedEffect. */
    suspend fun expireTyping() {
        while (true) {
            delay(1_000)
            val now = System.currentTimeMillis()
            val current = _typing.value
            val fresh = current.filterValues { now - it < TYPING_TTL_MS }
            if (fresh.size != current.size) _typing.value = fresh
        }
    }
}
