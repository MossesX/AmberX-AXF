package ai.amberx.phoneconnect.overlaymenu

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The live state of every overlay item (overlay-menu@1): off | starting | on | error | unavailable, with since, file
 * and reason. Fed by the items' own state broadcasts ([ai.amberx.phoneconnect.overlaymenu.sync.OverlayStateReporter])
 * and by the menu itself (`starting` on a tap, `unavailable` / `error` when the start never reached the item).
 * The bubble redraws and the console hears about it through [listen].
 */
object OverlayMenuState {
    data class ItemState(val state: String, val since: Long, val reason: String? = null, val file: String? = null, val word: String? = null) {
        fun json(id: String): JSONObject = JSONObject().put("id", id).put("state", state).put("since", Instant.ofEpochMilli(since).toString())
            .apply { if (!reason.isNullOrEmpty()) put("reason", reason); if (!file.isNullOrEmpty()) put("file", file); if (!word.isNullOrEmpty()) put("word", word) }
    }

    fun interface Listener { fun changed(id: String, s: ItemState) }

    private val states = ConcurrentHashMap<String, ItemState>()
    private val listeners = CopyOnWriteArrayList<Listener>()

    fun listen(l: Listener) { listeners.addIfAbsent(l) }

    fun get(id: String): ItemState = states[id] ?: ItemState(OverlayMenu.OFF, 0L)

    /**
     * Records a state; unknown states are dropped. `since` moves only when the state itself changes, so a repeated
     * report (a new file part, a reason update) keeps the original start time.
     */
    fun set(id: String, state: String, reason: String? = null, file: String? = null, word: String? = null) {
        if (!OverlayMenu.isId(id) || state !in OverlayMenu.STATES) return
        val prev = states[id]
        val since = if (prev != null && prev.state == state) prev.since else System.currentTimeMillis()
        val next = ItemState(state, since, reason?.take(400)?.ifEmpty { null }, file?.take(400)?.ifEmpty { null } ?: if (prev?.state == state) prev?.file else null,
            word?.take(40)?.ifEmpty { null })
        if (prev == next) return
        states[id] = next
        for (l in listeners) runCatching { l.changed(id, next) }
    }

    /** Seeds a state at start without telling anyone (no report for a value nothing changed). */
    fun seed(id: String, state: String, reason: String? = null, word: String? = null) {
        if (OverlayMenu.isId(id) && state in OverlayMenu.STATES) states.putIfAbsent(id, ItemState(state, System.currentTimeMillis(), reason, null, word))
    }

    /** Every registered item plus any other item that reported (a newer option), registry order first. */
    fun snapshot(): JSONObject {
        val arr = JSONArray()
        val ids = OverlayMenu.all().map { it.id }
        for (id in ids) arr.put(get(id).json(id))
        for ((id, s) in states) if (id !in ids) arr.put(s.json(id))
        return JSONObject().put("protocol", "overlay-menu@1").put("items", arr).put("at", Instant.now().toString())
    }
}
