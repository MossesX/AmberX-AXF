package {{package}}.features.safety.link

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** Which side of the link this device is. A device has exactly one role. */
enum class FamilyRole { PARENT, CHILD }

/** One linked person: the other end of a parent and child pair. */
@Serializable
data class FamilyLink(
    val peerId: String,
    val peerName: String,
    val peerRole: FamilyRole,
    val linkedAt: Long,
)

@Serializable
data class LinkState(
    val role: FamilyRole? = null,
    val selfName: String = "",
    val links: List<FamilyLink> = emptyList(),
) {
    fun peer(id: String): FamilyLink? = links.firstOrNull { it.peerId == id }

    /** True only for a linked peer holding the parent role. Parent-only commands check this. */
    fun isParent(id: String): Boolean = peer(id)?.peerRole == FamilyRole.PARENT

    val canAddLink: Boolean get() = links.size < ParentLinkConfig.MAX_LINKS
}

/**
 * Links kept on this device only. Every safety command is checked against this list, so a
 * message from anyone who is not linked is dropped before a feature sees it.
 */
object LinkStore {
    private const val PREFS = "safety_link"
    private const val KEY = "state"
    private val json = Json { ignoreUnknownKeys = true }
    private val _state = MutableStateFlow(LinkState())
    private var appContext: Context? = null

    val state: StateFlow<LinkState> = _state

    fun load(context: Context) {
        if (appContext != null) return
        appContext = context.applicationContext
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return
        runCatching { json.decodeFromString<LinkState>(raw) }.onSuccess { _state.value = it }
    }

    fun setIdentity(role: FamilyRole, name: String) {
        // The role is fixed once someone is linked: switching it would turn a child into a parent.
        val current = _state.value
        val nextRole = if (current.links.isEmpty()) role else current.role ?: role
        save(current.copy(role = nextRole, selfName = name.trim().take(MAX_NAME)))
    }

    fun add(link: FamilyLink): Boolean {
        val current = _state.value
        if (current.peer(link.peerId) == null && !current.canAddLink) return false
        save(current.copy(links = current.links.filterNot { it.peerId == link.peerId } + link))
        return true
    }

    fun remove(peerId: String) {
        val current = _state.value
        save(current.copy(links = current.links.filterNot { it.peerId == peerId }))
    }

    private fun save(next: LinkState) {
        _state.value = next
        appContext?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.putString(KEY, json.encodeToString(next))?.apply()
    }

    const val MAX_NAME = 40
}
