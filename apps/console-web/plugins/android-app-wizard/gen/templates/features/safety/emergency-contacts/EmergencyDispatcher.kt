package {{package}}.features.safety.emergency

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.telephony.SmsManager
import androidx.core.content.ContextCompat
import {{package}}.features.comms.relay.Comms
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What happened to one alert. [needsUser] means the messaging app was opened and the user still has to press send. */
data class DispatchResult(val textsSent: Int, val callsQueued: Int, val needsUser: Boolean, val problems: List<String>) {
    val reached: Boolean get() = textsSent > 0 || callsQueued > 0 || needsUser
}

/**
 * Sends an alert to the emergency contacts.
 *
 * Text: either straight from this phone (needs the Send SMS permission) or by opening the
 * messaging app with everyone and the text filled in. Voice: Android apps cannot play audio into
 * a phone call, so the recording and the spoken text go to your voice gateway, which places the
 * calls. If the gateway is not set or fails, the text still goes out.
 */
object EmergencyDispatcher {
    suspend fun send(context: Context, alert: EmergencyAlert, contacts: List<EmergencyContact>, voice: File?): DispatchResult {
        val now = System.currentTimeMillis()
        val problems = mutableListOf<String>()
        var texts = 0
        var calls = 0
        var needsUser = false

        val voiceTo = if (EmergencyConfig.voiceEnabled) contacts.filter { it.byVoice } else emptyList()
        if (voiceTo.isNotEmpty()) {
            val ok = withContext(Dispatchers.IO) { runCatching { postVoice(alert, voiceTo, voice, now) }.getOrDefault(false) }
            if (ok) calls = voiceTo.size else problems += "The voice calls could not be placed."
        }

        // Anyone whose voice call failed gets the text instead, so nobody is silently skipped.
        val smsTo = contacts.filter { (EmergencyConfig.smsEnabled && it.bySms) || (it.byVoice && calls == 0) }
        if (smsTo.isNotEmpty()) {
            val text = EmergencyMessage.text(alert, now, EmergencyConfig.INCLUDE_MAP_LINK)
            val direct = EmergencyConfig.SMS_MODE == "direct" &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED
            if (direct) {
                val sms = if (Build.VERSION.SDK_INT >= 31) context.getSystemService(SmsManager::class.java) else @Suppress("DEPRECATION") SmsManager.getDefault()
                smsTo.forEach { contact ->
                    runCatching { sms.sendMultipartTextMessage(contact.phone, null, sms.divideMessage(text), null, null) }
                        .onSuccess { texts++ }
                        .onFailure { problems += "The text to ${contact.name} could not be sent." }
                }
            } else {
                val intent = Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + smsTo.joinToString(";") { it.phone }))
                    .putExtra("sms_body", text)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { context.startActivity(intent) }.onSuccess { needsUser = true }.onFailure { problems += "No messaging app is set up on this phone." }
            }
        }
        if (contacts.isEmpty()) problems += "There are no emergency contacts yet."
        return DispatchResult(texts, calls, needsUser, problems)
    }

    /** Multipart POST: `to` (comma separated), `text` (spoken), `reason`, `lat`, `lon` and the optional `audio` file. */
    private fun postVoice(alert: EmergencyAlert, contacts: List<EmergencyContact>, voice: File?, now: Long): Boolean {
        val boundary = "axf-" + UUID.randomUUID()
        val connection = URL(EmergencyConfig.VOICE_GATEWAY_URL).openConnection() as HttpURLConnection
        return try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 10_000
            connection.readTimeout = 15_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            if (Comms.isStarted) connection.setRequestProperty("X-Sender", Comms.selfId)
            connection.outputStream.use { out ->
                fun field(name: String, value: String) =
                    out.write("--$boundary\r\nContent-Disposition: form-data; name=\"$name\"\r\n\r\n$value\r\n".toByteArray())
                field("to", contacts.joinToString(",") { it.phone })
                field("text", EmergencyMessage.spoken(alert, now))
                field("reason", alert.reason.replace("\r", " ").replace("\n", " "))
                alert.place?.let { field("lat", it.latitude.toString()); field("lon", it.longitude.toString()) }
                if (voice != null && voice.length() > 0) {
                    out.write("--$boundary\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"voice-message.m4a\"\r\nContent-Type: audio/mp4\r\n\r\n".toByteArray())
                    voice.inputStream().use { it.copyTo(out) }
                    out.write("\r\n".toByteArray())
                }
                out.write("--$boundary--\r\n".toByteArray())
            }
            connection.responseCode in 200..299
        } finally {
            connection.disconnect()
        }
    }
}
