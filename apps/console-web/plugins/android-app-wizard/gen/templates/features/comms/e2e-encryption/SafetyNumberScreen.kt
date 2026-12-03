package {{package}}.features.comms.e2e

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp

/** Route `safety/{memberId}`: compare the number with the other member, then mark them verified. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SafetyNumberScreen(memberId: String, memberName: String, onBack: () -> Unit) {
    val codec = E2e.codec
    val members by (codec?.directory?.members ?: return).collectAsState()
    val member = members[memberId]
    val number = codec.safetyNumber(memberId)

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Safety number") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier.fillMaxSize().padding(padding).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (member?.keyChanged == true) {
                Card {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Filled.Warning, contentDescription = null, tint = MaterialTheme.colorScheme.error)
                        Text(
                            "$memberName's key changed. This happens when they reinstall the app or get a new phone. " +
                                "Compare the number again before you send anything private.",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            }
            Text(
                "Compare this number with $memberName, in person or on a call. If it matches on both phones, " +
                    "nobody can read your messages in between.",
                style = MaterialTheme.typography.bodyLarge,
            )
            if (number == null) {
                Text("Waiting for $memberName's key.", style = MaterialTheme.typography.bodyMedium)
            } else {
                Text(
                    text = number.chunked(18).joinToString("\n"),
                    style = MaterialTheme.typography.headlineSmall.copy(fontFamily = FontFamily.Monospace),
                    modifier = Modifier.semantics { contentDescription = "Safety number $number" },
                )
                if (member?.verified == true) {
                    Icon(Icons.Filled.Lock, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Text("Verified", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                } else {
                    Button(onClick = { codec.directory.markVerified(memberId) }) { Text("Mark as verified") }
                }
            }
        }
    }
}
