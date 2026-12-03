package {{package}}.features.comms.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Done
import androidx.compose.material.icons.filled.DoneAll
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date

@Composable
fun Avatar(name: String, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier.size(44.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = name.trim().split(" ").mapNotNull { it.firstOrNull()?.uppercase() }.take(2).joinToString(""),
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
    }
}

@Composable
fun DeliveryMark(delivery: Delivery) {
    val (icon, label) = when (delivery) {
        Delivery.Sending -> Icons.Filled.Schedule to "Sending"
        Delivery.Sent -> Icons.Filled.Done to "Sent"
        Delivery.Delivered -> Icons.Filled.DoneAll to "Delivered"
        Delivery.Read -> Icons.Filled.DoneAll to "Read"
        Delivery.Failed -> Icons.Filled.ErrorOutline to "Not sent, tap to retry"
    }
    val tint = when (delivery) {
        Delivery.Read -> MaterialTheme.colorScheme.primary
        Delivery.Failed -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(14.dp))
}

/**
 * One message. [senderName] is shown above incoming messages in group chats;
 * [onPlayAudio] is wired by the Voice recorder when a message carries a voice note.
 */
@Composable
fun MessageBubble(
    message: ChatMessage,
    senderName: String? = null,
    onPlayAudio: ((ChatMessage) -> Unit)? = null,
    onRetry: ((ChatMessage) -> Unit)? = null,
) {
    val time = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(message.sentAt))
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp),
        horizontalArrangement = if (message.mine) Arrangement.End else Arrangement.Start,
    ) {
        Surface(
            color = if (message.mine) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant,
            shape = MaterialTheme.shapes.large,
            modifier = Modifier.widthIn(max = 320.dp),
            onClick = { if (message.delivery == Delivery.Failed) onRetry?.invoke(message) },
            enabled = message.delivery == Delivery.Failed && onRetry != null,
        ) {
            Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                if (senderName != null && !message.mine) {
                    Text(senderName, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                }
                if (message.audioPath != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = { onPlayAudio?.invoke(message) }, enabled = onPlayAudio != null) {
                            Icon(Icons.Filled.GraphicEq, contentDescription = "Play voice message")
                        }
                        Text(formatDuration(message.audioMillis), style = MaterialTheme.typography.bodyMedium)
                    }
                }
                if (message.text.isNotEmpty()) {
                    Text(message.text, style = MaterialTheme.typography.bodyLarge)
                }
                Row(
                    modifier = Modifier.align(Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(time, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (message.mine) DeliveryMark(message.delivery)
                }
            }
        }
    }
}

@Composable
fun Composer(
    text: String,
    onTextChange: (String) -> Unit,
    onSend: () -> Unit,
    modifier: Modifier = Modifier,
    leading: @Composable (() -> Unit)? = null,
) {
    Row(
        modifier = modifier.fillMaxWidth().padding(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        leading?.invoke()
        OutlinedTextField(
            value = text,
            onValueChange = { onTextChange(it.take(ChatConfig.MAX_MESSAGE_LENGTH)) },
            placeholder = { Text("Message") },
            maxLines = 5,
            modifier = Modifier.weight(1f).semantics { contentDescription = "Message" },
        )
        IconButton(onClick = onSend, enabled = text.isNotBlank()) {
            Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send")
        }
    }
}

fun formatDuration(millis: Long): String {
    val seconds = millis / 1000
    return "%d:%02d".format(seconds / 60, seconds % 60)
}
