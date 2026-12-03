package {{package}}.features.safety.consent

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** One thing a linked parent can do on this device. Each is agreed to, and can be withdrawn, on its own. */
enum class SafetyCapability(val label: String, val icon: String, val plain: String) {
    LOCATION("Location", "map", "A linked parent can see where this phone is while location sharing is on."),
    SPEED("Speed", "zap", "A linked parent can see how fast this phone is moving, for example in a car."),
    MICROPHONE("Listen in", "mic", "A linked parent can listen through this phone's microphone. This phone always shows when that is happening."),
    ALARM("Alarm", "bell", "A linked parent can make this phone sound a loud alarm."),
    EMERGENCY("Emergency alerts", "alert", "A linked parent can send this phone's location and a reason to your emergency contacts."),
}

/**
 * What the family agreed to on this device, and when. Kept on the device; nothing is monitored
 * unless a current record allows it.
 */
@Serializable
data class ConsentRecord(
    val policyVersion: Int,
    val agreedAt: Long,
    val memberName: String,
    val guardianName: String,
    val memberAgreed: Boolean,
    val guardianAgreed: Boolean,
    val capabilities: Set<SafetyCapability>,
)

/** The rules, with no Android in them so they can be unit tested. */
object ConsentRules {
    /** The capabilities the wizard chose to ask about. One that is not asked can never be allowed. */
    fun asked(
        location: Boolean = ConsentConfig.ASK_LOCATION,
        speed: Boolean = ConsentConfig.ASK_SPEED,
        microphone: Boolean = ConsentConfig.ASK_MICROPHONE,
        alarm: Boolean = ConsentConfig.ASK_ALARM,
        emergency: Boolean = ConsentConfig.ASK_EMERGENCY,
    ): List<SafetyCapability> = buildList {
        if (location) add(SafetyCapability.LOCATION)
        if (speed) add(SafetyCapability.SPEED)
        if (microphone) add(SafetyCapability.MICROPHONE)
        if (alarm) add(SafetyCapability.ALARM)
        if (emergency) add(SafetyCapability.EMERGENCY)
    }

    /** A record counts only when both people agreed and it was made for the current policy version. */
    fun isCurrent(record: ConsentRecord?, policyVersion: Int): Boolean =
        record != null && record.policyVersion == policyVersion && record.memberAgreed && record.guardianAgreed &&
            record.memberName.isNotBlank() && record.guardianName.isNotBlank()

    fun allows(record: ConsentRecord?, capability: SafetyCapability, policyVersion: Int, asked: List<SafetyCapability>): Boolean =
        isCurrent(record, policyVersion) && capability in asked && capability in record!!.capabilities

    /** True when it is time to show the family what is switched on again. 0 days turns reminders off. */
    fun reviewDue(record: ConsentRecord?, now: Long, reviewDays: Int): Boolean =
        record != null && reviewDays > 0 && now - record.agreedAt >= reviewDays * 86_400_000L
}

/** The consent record on this device. Every Family safety feature asks [allows] before it does anything. */
object ConsentStore {
    private const val PREFS = "safety_consent"
    private const val KEY = "record"
    private val json = Json { ignoreUnknownKeys = true }
    private val _record = MutableStateFlow<ConsentRecord?>(null)
    private var appContext: Context? = null

    val record: StateFlow<ConsentRecord?> = _record

    fun load(context: Context) {
        if (appContext != null) return
        appContext = context.applicationContext
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return
        _record.value = runCatching { json.decodeFromString<ConsentRecord>(raw) }.getOrNull()
    }

    val isCurrent: Boolean get() = ConsentRules.isCurrent(_record.value, ConsentConfig.POLICY_VERSION)

    fun allows(capability: SafetyCapability): Boolean =
        ConsentRules.allows(_record.value, capability, ConsentConfig.POLICY_VERSION, ConsentRules.asked())

    fun agree(memberName: String, guardianName: String, capabilities: Set<SafetyCapability>) {
        save(
            ConsentRecord(
                policyVersion = ConsentConfig.POLICY_VERSION,
                agreedAt = System.currentTimeMillis(),
                memberName = memberName.trim(),
                guardianName = guardianName.trim(),
                memberAgreed = true,
                guardianAgreed = true,
                capabilities = capabilities intersect ConsentRules.asked().toSet(),
            ),
        )
    }

    /** Takes one permission back. Features watching [record] stop at once. */
    fun withdraw(capability: SafetyCapability) {
        val current = _record.value ?: return
        save(current.copy(capabilities = current.capabilities - capability))
    }

    /** Takes everything back. Monitoring stops and the setup screen shows again. */
    fun withdrawAll() = save(null)

    private fun save(next: ConsentRecord?) {
        _record.value = next
        val prefs = appContext?.getSharedPreferences(PREFS, Context.MODE_PRIVATE) ?: return
        if (next == null) prefs.edit().remove(KEY).apply() else prefs.edit().putString(KEY, json.encodeToString(next)).apply()
    }
}
