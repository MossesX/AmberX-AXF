package {{package}}.features.comms.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import {{package}}.features.comms.relay.Comms

/**
 * Route `chats/{conversationId}`: one conversation. Group chat and Voice recorder pass
 * [senderName], [composerLeading] and [onPlayAudio] to extend it; on its own it is a plain thread.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatThreadScreen(
    conversationId: String,
    onBack: () -> Unit,
    senderName: (memberId: String) -> String? = { null },
    titleAction: @Composable (() -> Unit)? = null,
    composerLeading: @Composable (() -> Unit)? = null,
    onPlayAudio: ((ChatMessage) -> Unit)? = null,
) {
    val repo = ChatRepository.get(LocalContext.current)
    val conversation by repo.conversation(conversationId).collectAsState(initial = null)
    val messages by repo.messages(conversationId).collectAsState(initial = emptyList())
    val typing by repo.typing.collectAsState()
    var draft by rememberSaveable { mutableStateOf("") }
    val listState = rememberLazyListState()

    LaunchedEffect(messages.size) {
        repo.markRead(conversationId)
        if (messages.isNotEmpty()) listState.animateScrollToItem(messages.lastIndex)
    }
    LaunchedEffect(Unit) { repo.expireTyping() }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
                },
                title = {
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(conversation?.title ?: conversationId, style = MaterialTheme.typography.titleMedium)
                            if (Comms.isStarted && Comms.codec.endToEnd) {
                                Icon(
                                    Icons.Filled.Lock,
                                    contentDescription = "End-to-end encrypted",
                                    modifier = Modifier.padding(start = 6.dp).size(16.dp),
                                )
                            }
                        }
                        if (typing.containsKey(conversationId)) {
                            Text("typing…", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                },
                actions = { titleAction?.invoke() },
            )
        },
        bottomBar = {
            Composer(
                text = draft,
                onTextChange = {
                    if (draft.isEmpty() && it.isNotEmpty()) repo.setTyping(conversationId)
                    draft = it
                },
                onSend = {
                    repo.send(conversationId, draft)
                    draft = ""
                },
                leading = composerLeading,
                modifier = Modifier.imePadding(),
            )
        },
    ) { padding ->
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().padding(padding),
        ) {
            items(messages, key = { it.id }) { message ->
                MessageBubble(
                    message = message,
                    senderName = if (conversation?.isGroup == true) senderName(message.from) ?: message.from else null,
                    onPlayAudio = onPlayAudio,
                    onRetry = { repo.retry(it) },
                )
            }
        }
    }
}
