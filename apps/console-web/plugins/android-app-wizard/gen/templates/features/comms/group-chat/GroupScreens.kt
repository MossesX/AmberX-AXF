package {{package}}.features.comms.groupchat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.GroupAdd
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.People
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import {{package}}.features.comms.chat.Avatar
import {{package}}.features.comms.chat.ChatMessage
import {{package}}.features.comms.chat.ChatRepository
import {{package}}.features.comms.chat.ChatThreadScreen
import {{package}}.features.comms.relay.Comms

/** Route `groups`: the groups this member belongs to. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GroupListScreen(onOpen: (groupId: String) -> Unit, showTopBar: Boolean = true) {
    val context = LocalContext.current
    val repo = ChatRepository.get(context)
    val groups by repo.conversations.collectAsState(initial = emptyList())
    val mine = groups.filter { it.isGroup }
    var creating by remember { mutableStateOf(false) }

    Scaffold(
        topBar = { if (showTopBar) TopAppBar(title = { Text("Groups") }) },
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = { creating = true },
                icon = { Icon(Icons.Filled.GroupAdd, contentDescription = null) },
                text = { Text("New group") },
            )
        },
    ) { padding ->
        if (mine.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(padding).padding(32.dp), contentAlignment = Alignment.Center) {
                Text(
                    "No groups yet. Create one and add the people you want in it.",
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
        } else {
            LazyColumn(Modifier.fillMaxSize().padding(padding)) {
                items(mine, key = { it.id }) { group ->
                    ListItem(
                        modifier = Modifier.clickable { onOpen(group.id) },
                        leadingContent = { Icon(Icons.Filled.Groups, contentDescription = null) },
                        headlineContent = { Text(group.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        supportingContent = {
                            Text("${group.members.size} members · ${group.lastMessage}", maxLines = 1, overflow = TextOverflow.Ellipsis)
                        },
                        trailingContent = { if (group.unread > 0) Badge { Text(group.unread.toString()) } },
                    )
                    HorizontalDivider()
                }
            }
        }
    }

    if (creating) {
        MembersDialog(
            title = "New group",
            withName = true,
            onDismiss = { creating = false },
            onConfirm = { name, ids ->
                when (val result = GroupChat(context).create(name, ids)) {
                    is GroupChat.Result.Created -> { creating = false; onOpen(result.groupId) }
                    else -> result
                }
            },
        )
    }
}

/**
 * Route `groups/{groupId}`: the shared chat thread with sender names and a members sheet.
 * [onMemberClick] opens a member (for example their safety number when End-to-end encryption is on).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GroupThreadScreen(
    groupId: String,
    onBack: () -> Unit,
    onMemberClick: (memberId: String) -> Unit = {},
    composerLeading: @Composable (() -> Unit)? = null,
    onPlayAudio: ((ChatMessage) -> Unit)? = null,
) {
    val context = LocalContext.current
    val repo = ChatRepository.get(context)
    val group by repo.conversation(groupId).collectAsState(initial = null)
    var showMembers by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }

    ChatThreadScreen(
        conversationId = groupId,
        onBack = onBack,
        senderName = { id -> if (GroupChatConfig.SHOW_SENDER_NAMES) id else null },
        titleAction = {
            IconButton(onClick = { showMembers = true }) { Icon(Icons.Filled.People, contentDescription = "Members") }
        },
        composerLeading = composerLeading,
        onPlayAudio = onPlayAudio,
    )

    val current = group
    if (showMembers && current != null) {
        ModalBottomSheet(onDismissRequest = { showMembers = false }) {
            Column(Modifier.padding(bottom = 24.dp)) {
                Text(
                    "${current.members.size} of ${GroupChatConfig.maxMembers} members",
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
                )
                current.members.forEach { id ->
                    ListItem(
                        modifier = Modifier.clickable(enabled = id != Comms.selfId) { onMemberClick(id) },
                        leadingContent = { Avatar(id) },
                        headlineContent = { Text(if (id == Comms.selfId) "$id (you)" else id) },
                    )
                }
                if (GroupChatConfig.MEMBERS_CAN_INVITE && current.members.size < GroupChatConfig.maxMembers) {
                    ListItem(
                        modifier = Modifier.clickable { adding = true },
                        leadingContent = { Icon(Icons.Filled.GroupAdd, contentDescription = null) },
                        headlineContent = { Text("Add members") },
                    )
                }
                ListItem(
                    modifier = Modifier.clickable { GroupChat(context).leave(current); showMembers = false; onBack() },
                    leadingContent = { Icon(Icons.AutoMirrored.Filled.ExitToApp, contentDescription = null, tint = MaterialTheme.colorScheme.error) },
                    headlineContent = { Text("Leave group", color = MaterialTheme.colorScheme.error) },
                )
            }
        }
    }

    if (adding && current != null) {
        MembersDialog(
            title = "Add members",
            withName = false,
            onDismiss = { adding = false },
            onConfirm = { _, ids ->
                val result = GroupChat(context).addMembers(current, ids)
                if (result is GroupChat.Result.Created) adding = false
                result
            },
        )
    }
}

@Composable
private fun MembersDialog(
    title: String,
    withName: Boolean,
    onDismiss: () -> Unit,
    onConfirm: (name: String, memberIds: List<String>) -> Any,
) {
    var name by remember { mutableStateOf("") }
    var ids by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (withName) {
                    OutlinedTextField(
                        value = name, onValueChange = { name = it }, singleLine = true,
                        label = { Text("Group name") }, placeholder = { Text(GroupChatConfig.DEFAULT_GROUP_NAME) },
                    )
                }
                OutlinedTextField(
                    value = ids, onValueChange = { ids = it; error = null },
                    label = { Text("Member ids, separated by commas") },
                    isError = error != null,
                    supportingText = { error?.let { Text(it) } },
                )
            }
        },
        confirmButton = {
            TextButton(onClick = {
                error = when (val r = onConfirm(name, ids.split(','))) {
                    is GroupChat.Result.TooMany -> "A group can have at most ${r.limit} members."
                    GroupChat.Result.Empty -> "Add at least one member."
                    else -> null
                }
            }) { Text("Done") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
