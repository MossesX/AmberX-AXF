package ai.amberx.phoneconnect.overlaymenu

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * The overlay menu's settings on the phone, in the app's default preferences (the file every overlay item reads its
 * own `phoneConnect.*` keys from). The console's Phone Connect settings send them down with a state report's answer
 * or a command's arguments ([applySettings]).
 *
 * [KEY_ITEMS] is a JSON array in menu order; each entry is an id or `{ "id": …, "shown": true|false }`. Ids the
 * registry does not know are ignored (a newer console may list options this build lacks); registry items the list
 * does not mention are appended, shown, so a new option appears without a settings change.
 */
object OverlayMenuPrefs {
    const val KEY_ITEMS = "phoneConnect.overlayMenu.items"
    /** Whether the bubble shows at all while the link is up (default on). */
    const val KEY_BUBBLE = "phoneConnect.overlayMenu.bubble"
    /** Where Brett last dragged the bubble (pixels from the top). */
    const val KEY_BUBBLE_Y = "phoneConnect.overlayMenu.bubbleY"
    private const val NAMESPACE = "phoneConnect."

    fun prefs(ctx: Context): SharedPreferences =
        ctx.applicationContext.getSharedPreferences(ctx.applicationContext.packageName + "_preferences", Context.MODE_PRIVATE)

    /** The ids to show, in order: [raw] parsed against the [known] registry ids. */
    fun order(raw: String?, known: List<String>): List<String> {
        val seen = LinkedHashMap<String, Boolean>()
        val arr = runCatching { JSONArray(raw ?: "[]") }.getOrNull() ?: JSONArray()
        for (i in 0 until arr.length()) {
            val e = arr.opt(i)
            val (id, shown) = when (e) {
                is String -> e to true
                is JSONObject -> e.optString("id") to e.optBoolean("shown", true)
                else -> continue
            }
            if (id !in known || id in seen) continue
            seen[id] = shown
        }
        for (id in known) if (id !in seen) seen[id] = true
        return seen.filterValues { it }.keys.toList()
    }

    /** The menu rows to show, in order. */
    fun shownItems(ctx: Context): List<OverlayMenu.Item> {
        val raw = runCatching { prefs(ctx).getString(KEY_ITEMS, null) }.getOrNull()
        return order(raw, OverlayMenu.all().map { it.id }).mapNotNull { OverlayMenu.item(it) }
    }

    fun bubbleOn(ctx: Context): Boolean = runCatching { prefs(ctx).getBoolean(KEY_BUBBLE, true) }.getOrDefault(true)

    fun bubbleY(ctx: Context, fallback: Int): Int = runCatching { prefs(ctx).getInt(KEY_BUBBLE_Y, fallback) }.getOrDefault(fallback)
    fun saveBubbleY(ctx: Context, y: Int) { prefs(ctx).edit().putInt(KEY_BUBBLE_Y, y).apply() }

    /**
     * Writes the console's settings: a flat object of `phoneConnect.*` keys (strings, booleans, numbers; an array or
     * object is stored as its JSON text). Anything outside the namespace is ignored. True when something changed.
     */
    fun applySettings(ctx: Context, settings: JSONObject?): Boolean {
        if (settings == null || settings.length() == 0) return false
        val p = prefs(ctx)
        val e = p.edit()
        var changed = false
        for (key in settings.keys()) {
            if (!key.startsWith(NAMESPACE) || key.length > 120) continue
            when (val v = settings.opt(key)) {
                is Boolean -> { if (!p.contains(key) || runCatching { p.getBoolean(key, !v) }.getOrNull() != v) { e.putBoolean(key, v); changed = true } }
                is Int, is Long -> { val n = (v as Number).toInt(); if (runCatching { p.getInt(key, n.inv()) }.getOrNull() != n) { e.putInt(key, n); changed = true } }
                is Number, is String, is JSONArray, is JSONObject -> {
                    val s = v.toString().take(4000)
                    if (runCatching { p.getString(key, null) }.getOrNull() != s) { e.remove(key).putString(key, s); changed = true }
                }
                JSONObject.NULL -> if (p.contains(key)) { e.remove(key); changed = true }
            }
        }
        if (changed) e.apply()
        return changed
    }
}
