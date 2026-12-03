package {{package}}.features.comms.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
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
import {{package}}.features.comms.relay.Comms
import java.text.DateFormat
import java.util.Date

/** Route `chats`: every conversation, newest first, with unread counts. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatListScreen(
    onOpen: (conversationId: String) -> Unit,
    showTopBar: Boolean = true,
) {
    val repo = ChatRepository.get(LocalContext.current)
    val conversations by repo.conversations.collectAsState(initial = emptyList())
    var composing by remember { mutableStateOf(false) }

    Scaffold(
        topBar = { if (showTopBar) TopAppBar(title = { Text("Chats") }) },
        floatingActionButton = {
            FloatingActionButton(onClick = { composing = true }) {
                Icon(Icons.Filled.Add, contentDescription = "New conversation")
            }
        },
    ) { padding ->
        if (conversations.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(padding).padding(32.dp), contentAlignment = Alignment.Center) {
                Text(
                    ChatConfig.EMPTY_STATE_TEXT,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
        } else {
            LazyColumn(Modifier.fillMaxSize().padding(padding)) {
                items(conversations, key = { it.id }) { conv ->
                    ConversationRow(conv, onClick = { onOpen(conv.id) })
                    HorizontalDivider()
                }
            }
        }
    }

    if (composing) {
        NewConversationDialog(
            onDismiss = { composing = false },
            onStart = { memberId, name ->
                composing = false
                repo.upsertConversation(Conversation(id = memberId, title = name.ifBlank { memberId }))
                onOpen(memberId)
            },
        )
    }
}

@Composable
private fun ConversationRow(conv: Conversation, onClick: () -> Unit) {
    val time = if (conv.lastAt == 0L) "" else DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(conv.lastAt))
    ListItem(
        modifier = Modifier.clickable(onClick = onClick),
        leadingContent = {
            if (conv.isGroup) Icon(Icons.Filled.Groups, contentDescription = "Group") else Avatar(conv.title)
        },
        headlineContent = { Text(conv.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        supportingContent = {
            Text(conv.lastMessage, maxLines = 1, overflow = TextOverflow.Ellipsis)
        },
        trailingContent = {
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(time, style = MaterialTheme.typography.labelSmall)
                if (conv.unread > 0) Badge { Text(conv.unread.toString()) }
            }
        },
    )
}

@Composable
private fun NewConversationDialog(onDismiss: () -> Unit, onStart: (memberId: String, name: String) -> Unit) {
    var memberId by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("New conversation") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(value = memberId, onValueChange = { memberId = it.trim() }, label = { Text("Member id") }, singleLine = true)
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Name") }, singleLine = true)
            }
        },
        confirmButton = {
            TextButton(onClick = { onStart(memberId, name) }, enabled = memberId.isNotEmpty() && memberId != Comms.selfId) {
                Text("Start")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
