package {{package}}.features.comms.chat

import kotlinx.serialization.Serializable

/** Values picked in the wizard for Text messaging. */
object ChatConfig {
    const val MAX_MESSAGE_LENGTH: Int = {{config.maxMessageLength}}
    const val READ_RECEIPTS: Boolean = {{config.readReceipts}}
    const val TYPING_INDICATOR: Boolean = {{config.typingIndicator}}
    /** 0 keeps history forever. */
    const val LOCAL_HISTORY_DAYS: Int = {{config.localHistoryDays}}
    const val EMPTY_STATE_TEXT: String = {{config.emptyStateText}}
}

enum class Delivery { Sending, Sent, Delivered, Read, Failed }

@Serializable
data class Conversation(
    /** Peer member id for a direct chat, group id for a group chat. */
    val id: String,
    val title: String,
    val isGroup: Boolean = false,
    val members: List<String> = emptyList(),
    val lastMessage: String = "",
    val lastAt: Long = 0,
    val unread: Int = 0,
    val muted: Boolean = false,
)

@Serializable
data class ChatMessage(
    val id: String,
    val conversationId: String,
    val from: String,
    val text: String,
    val sentAt: Long,
    val mine: Boolean,
    val delivery: Delivery = Delivery.Sending,
    /** Set for voice notes sent from the Voice recorder; [text] is then the caption. */
    val audioPath: String? = null,
    val audioMillis: Long = 0,
)

/** What travels inside an envelope body (after the codec opens it). */
@Serializable
internal data class ChatPayload(
    val messageId: String,
    val text: String = "",
    val groupTitle: String? = null,
    val members: List<String>? = null,
    val audio: String? = null,
    val audioMillis: Long = 0,
    val receipt: Delivery? = null,
)
