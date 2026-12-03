package {{package}}.features.safety.alarm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import {{package}}.features.comms.relay.Comms
import {{package}}.features.safety.consent.ConsentStore
import {{package}}.features.safety.consent.SafetyCapability
import {{package}}.features.safety.link.FamilyRole
import {{package}}.features.safety.link.LinkStore
import {{package}}.features.safety.link.SafetyChannel
import {{package}}.features.safety.link.SafetyMessage
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/** The alarm sounding on this phone. */
data class RingingAlarm(val fromId: String, val fromName: String, val message: String, val at: Long)

/** What the sender's screen shows about the last alarm they sent. */
sealed interface AlarmDelivery {
    data object None : AlarmDelivery
    data class Sent(val toId: String, val at: Long) : AlarmDelivery
    data class Ringing(val toId: String) : AlarmDelivery
    data class Acknowledged(val toId: String, val at: Long) : AlarmDelivery
    data class Failed(val reason: String) : AlarmDelivery
}

/** Pure rules: who may ring this phone, and how often. */
object AlarmRules {
    fun mayRing(fromLinkedParent: Boolean, consented: Boolean): Boolean = fromLinkedParent && consented

    fun coolingDown(lastSentAt: Long, now: Long, cooldownSeconds: Int): Boolean = lastSentAt > 0 && now - lastSentAt < cooldownSeconds * 1_000L

    fun cleanMessage(input: String, fallback: String): String = input.trim().take(MAX_MESSAGE).ifBlank { fallback }

    const val MAX_MESSAGE = 120
}

/**
 * Remote alarm, both ends.
 *
 * Parent: [send] rings a linked child's phone. Child: the phone sounds the alarm, shows who sent
 * it and why, and stops when the child taps "I'm OK" (which tells the parent) or when the ring
 * time runs out. Only a linked parent can ring a phone, and only if the family agreed to alarms.
 */
object RemoteAlarm {
    const val RING = "alarm.ring"
    const val RINGING = "alarm.ringing"
    const val ACK = "alarm.ack"
    const val CANCEL = "alarm.cancel"
    const val REFUSED = "alarm.refused"
    private const val FIELD_MESSAGE = "message"
    private const val CHANNEL_ID = "safety_alarm"
    private const val NOTIFICATION_ID = 0x5AFE03
    private const val ACTION_ACK = "{{package}}.safety.ALARM_ACK"

    private var job: Job? = null
    private var autoStop: Job? = null
    private var player: AlarmPlayer? = null
    private var lastSentAt = 0L
    private val _ringing = MutableStateFlow<RingingAlarm?>(null)
    private val _delivery = MutableStateFlow<AlarmDelivery>(AlarmDelivery.None)

    val ringing: StateFlow<RingingAlarm?> = _ringing
    val delivery: StateFlow<AlarmDelivery> = _delivery

    /** Call once after ParentLink.start. */
    fun start(context: Context) {
        if (job != null || !Comms.isStarted) return
        val app = context.applicationContext
        ConsentStore.load(app)
        job = Comms.scope.launch { SafetyChannel.incoming.collect { handle(app, it) } }
    }

    // Parent side

    fun send(childId: String, message: String = "") {
        if (LinkStore.state.value.role != FamilyRole.PARENT) return
        val now = System.currentTimeMillis()
        if (AlarmRules.coolingDown(lastSentAt, now, AlarmConfig.COOLDOWN_SECONDS)) {
            _delivery.value = AlarmDelivery.Failed("Wait a moment before sending another alarm.")
            return
        }
        val text = AlarmRules.cleanMessage(message, AlarmConfig.DEFAULT_MESSAGE)
        if (SafetyChannel.send(childId, RING, mapOf(FIELD_MESSAGE to text))) {
            lastSentAt = now
            _delivery.value = AlarmDelivery.Sent(childId, now)
        } else {
            _delivery.value = AlarmDelivery.Failed("Could not reach that phone.")
        }
    }

    fun cancel(childId: String) {
        SafetyChannel.send(childId, CANCEL)
        _delivery.value = AlarmDelivery.None
    }

    // Child side

    /** The child taps "I'm OK": the alarm stops and the parent is told. */
    fun acknowledge(context: Context) {
        val alarm = _ringing.value ?: return
        silence(context)
        SafetyChannel.send(alarm.fromId, ACK)
    }

    private fun handle(context: Context, message: SafetyMessage) {
        when (message.type) {
            RING -> {
                if (!AlarmRules.mayRing(SafetyChannel.fromParent(message), ConsentStore.allows(SafetyCapability.ALARM))) {
                    SafetyChannel.send(message.from, REFUSED)
                    return
                }
                val name = LinkStore.state.value.peer(message.from)?.peerName.orEmpty()
                ring(context, RingingAlarm(message.from, name, AlarmRules.cleanMessage(message[FIELD_MESSAGE].orEmpty(), AlarmConfig.DEFAULT_MESSAGE), System.currentTimeMillis()))
                SafetyChannel.send(message.from, RINGING)
            }
            CANCEL -> if (_ringing.value?.fromId == message.from) silence(context)
            RINGING -> _delivery.value = AlarmDelivery.Ringing(message.from)
            ACK -> _delivery.value = AlarmDelivery.Acknowledged(message.from, System.currentTimeMillis())
            REFUSED -> _delivery.value = AlarmDelivery.Failed("Alarms are switched off on that phone.")
        }
    }

    private fun ring(context: Context, alarm: RingingAlarm) {
        _ringing.value = alarm
        (player ?: AlarmPlayer(context).also { player = it }).start()
        notify(context, alarm)
        autoStop?.cancel()
        autoStop = Comms.scope.launch {
            delay(AlarmConfig.RING_SECONDS * 1_000L)
            silence(context)
        }
    }

    private fun silence(context: Context) {
        autoStop?.cancel()
        autoStop = null
        player?.stop()
        _ringing.value = null
        NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID)
    }

    private fun notify(context: Context, alarm: RingingAlarm) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            // The sound comes from AlarmPlayer so it follows the alarm settings; the channel itself is silent.
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Family alarm", NotificationManager.IMPORTANCE_HIGH).apply {
                    setSound(null, null)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                },
            )
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { PendingIntent.getActivity(context, 3, it, flags) }
        val ack = PendingIntent.getBroadcast(context, 4, Intent(context, AckReceiver::class.java).setAction(ACTION_ACK), flags)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(if (alarm.fromName.isBlank()) "Family alarm" else "Alarm from ${alarm.fromName}")
            .setContentText(alarm.message)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setContentIntent(open)
            .addAction(0, "I'm OK", ack)
            .apply { if (AlarmConfig.FULL_SCREEN) setFullScreenIntent(open, true) }
            .build()
        @Suppress("MissingPermission")
        runCatching { NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification) }
    }

    /** "I'm OK" from the notification. */
    class AckReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == ACTION_ACK) acknowledge(context.applicationContext)
        }
    }
}
