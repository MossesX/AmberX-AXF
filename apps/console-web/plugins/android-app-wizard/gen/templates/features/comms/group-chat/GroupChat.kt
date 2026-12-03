package {{package}}.features.comms.groupchat

import android.content.Context
import {{package}}.features.comms.chat.ChatRepository
import {{package}}.features.comms.chat.Conversation
import {{package}}.features.comms.relay.Comms
import {{package}}.features.comms.relay.RelayConfig
import java.util.UUID

/** Values picked in the wizard for Group chat. */
object GroupChatConfig {
    const val DEFAULT_GROUP_NAME: String = {{config.defaultGroupName}}
    const val MEMBERS_CAN_INVITE: Boolean = {{config.membersCanInvite}}
    const val SHOW_SENDER_NAMES: Boolean = {{config.showSenderNames}}

    /** Bounded by the relay, which rejects joins above its own limit. */
    val maxMembers: Int get() = RelayConfig.MAX_GROUP_SIZE
}

/**
 * Creates and changes groups. A group is a [Conversation] with isGroup = true; messages, receipts and
 * history are handled by [ChatRepository], so a group thread is the same screen as a direct one.
 */
class GroupChat(context: Context) {
    private val chats = ChatRepository.get(context)

    sealed interface Result {
        data class Created(val groupId: String) : Result
        data class TooMany(val limit: Int) : Result
        data object Empty : Result
    }

    fun create(title: String, memberIds: List<String>): Result {
        val members = (memberIds.map(String::trim).filter(String::isNotEmpty) + Comms.selfId).distinct()
        if (members.size < 2) return Result.Empty
        if (members.size > GroupChatConfig.maxMembers) return Result.TooMany(GroupChatConfig.maxMembers)
        val id = "g-" + UUID.randomUUID().toString()
        chats.upsertConversation(
            Conversation(
                id = id,
                title = title.trim().ifEmpty { GroupChatConfig.DEFAULT_GROUP_NAME },
                isGroup = true,
                members = members,
                lastAt = System.currentTimeMillis(),
            ),
        )
        // The first message carries the title and member list, so every member's app creates the group.
        chats.send(id, "Created the group")
        return Result.Created(id)
    }

    fun addMembers(group: Conversation, memberIds: List<String>): Result {
        val members = (group.members + memberIds.map(String::trim).filter(String::isNotEmpty)).distinct()
        if (members.size > GroupChatConfig.maxMembers) return Result.TooMany(GroupChatConfig.maxMembers)
        chats.upsertConversation(group.copy(members = members))
        chats.send(group.id, "Added ${memberIds.joinToString(", ")}")
        return Result.Created(group.id)
    }

    fun leave(group: Conversation) {
        chats.send(group.id, "Left the group")
        Comms.relay.leaveGroup(group.id)
        chats.deleteConversation(group.id)
    }
}
