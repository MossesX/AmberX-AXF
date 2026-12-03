package {{package}}.features.safety.emergency

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class EmergencyContact(
    val id: String,
    val name: String,
    val phone: String,
    val bySms: Boolean = true,
    val byVoice: Boolean = false,
)

object PhoneNumbers {
    /** Keeps digits and one leading plus; null unless 7 to 15 digits are left. Emergency service numbers are refused. */
    fun normalize(input: String): String? {
        val trimmed = input.trim()
        val digits = trimmed.filter { it.isDigit() }
        if (digits.length !in 7..15) return null
        return (if (trimmed.startsWith("+")) "+" else "") + digits
    }
}

/** Emergency contacts, kept on this device only. */
object EmergencyContacts {
    private const val PREFS = "safety_emergency"
    private const val KEY = "contacts"
    private val json = Json { ignoreUnknownKeys = true }
    private val _contacts = MutableStateFlow<List<EmergencyContact>>(emptyList())
    private var appContext: Context? = null

    val contacts: StateFlow<List<EmergencyContact>> = _contacts

    fun load(context: Context) {
        if (appContext != null) return
        appContext = context.applicationContext
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return
        _contacts.value = runCatching { json.decodeFromString<List<EmergencyContact>>(raw) }.getOrDefault(emptyList())
    }

    /** Adds or replaces a contact. False when the number is not valid or the list is full. */
    fun save(contact: EmergencyContact): Boolean {
        val phone = PhoneNumbers.normalize(contact.phone) ?: return false
        val current = _contacts.value
        if (current.none { it.id == contact.id } && current.size >= EmergencyConfig.MAX_CONTACTS) return false
        val clean = contact.copy(name = contact.name.trim().take(40), phone = phone)
        store(if (current.any { it.id == clean.id }) current.map { if (it.id == clean.id) clean else it } else current + clean)
        return true
    }

    fun remove(id: String) = store(_contacts.value.filterNot { it.id == id })

    private fun store(next: List<EmergencyContact>) {
        _contacts.value = next
        appContext?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.putString(KEY, json.encodeToString(next))?.apply()
    }
}
