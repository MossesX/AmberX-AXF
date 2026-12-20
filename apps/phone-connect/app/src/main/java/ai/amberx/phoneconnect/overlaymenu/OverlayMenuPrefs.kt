package ai.amberx.phoneconnect.overlaymenu

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * The overlay's own look and feel (overlay-look@1), as the console's Overlay settings send it: every setting is the
 * flat key `phoneConnect.overlay.<group>.<name>` ([OverlayMenuPrefs.LOOK_PREFIX]). A value missing or of the wrong kind
 * is the setting's default, the same default the console's catalog (server/overlay_menu.py LOOK) gives. A colour is a
 * theme token name (`accent`, `accent-text` …: it follows light and dark) or a `#rrggbb` of Brett's own.
 */
data class OverlayLook(private val v: Map<String, Any?>) {
    private fun s(rel: String, def: String): String = (v["${OverlayMenuPrefs.LOOK_PREFIX}.$rel"] as? String)?.takeIf { it.isNotEmpty() } ?: def
    private fun b(rel: String, def: Boolean): Boolean = v["${OverlayMenuPrefs.LOOK_PREFIX}.$rel"] as? Boolean ?: def
    private fun n(rel: String, def: Int): Int = when (val x = v["${OverlayMenuPrefs.LOOK_PREFIX}.$rel"]) {
        is Int -> x
        is Long -> x.toInt()
        is String -> x.toDoubleOrNull()?.toInt() ?: def
        else -> def
    }

    val shape get() = s("look.shape", "bubble")
    val size get() = s("look.size", "medium")
    val icon get() = s("look.icon", "smartphone")
    val showLabel get() = b("look.showLabel", false)
    val opacity get() = n("look.opacity", 90).coerceIn(0, 100)
    val rounding get() = s("look.rounding", "full")
    val background get() = s("look.background", "solid")
    val blur get() = n("look.blur", 0)
    val border get() = s("look.border", "thin")
    val shadow get() = s("look.shadow", "soft")
    val mode get() = s("look.mode", "system")
    val skin get() = s("look.skin", "app")
    val menuWidth get() = s("look.menuWidth", "regular")
    val menuDensity get() = s("look.menuDensity", "comfortable")
    fun color(rel: String, def: String) = s("colors.$rel", def)
    val anchor get() = s("position.anchor", "right")
    val margin get() = s("position.margin", "small")
    val snap get() = b("position.snap", true)
    val perOrientation get() = b("position.perOrientation", true)
    val drag get() = b("position.drag", true)
    val menuSide get() = s("position.menuSide", "auto")
    val avoidKeyboard get() = b("position.avoidKeyboard", true)
    val animations get() = b("animations.enabled", true)
    val open get() = s("animations.open", "slide")
    val close get() = s("animations.close", "fade")
    val speed get() = s("animations.speed", "normal")
    val bounce get() = b("animations.bounce", false)
    val badgePulse get() = b("animations.badgePulse", true)
    val recordingPulse get() = b("animations.recordingPulse", true)
    val reduceMotion get() = b("animations.reduceMotion", true)
    val startAs get() = s("behavior.startAs", "collapsed")
    val autoHide get() = s("behavior.autoHide", "fade")
    val idleAfterMs: Long get() = when (s("behavior.idleAfter", "5s")) { "3s" -> 3_000L; "10s" -> 10_000L; "30s" -> 30_000L; "1m" -> 60_000L; else -> 5_000L }
    val idleOpacity get() = n("behavior.idleOpacity", 40).coerceIn(0, 100)
    val tapAction get() = s("behavior.tapAction", "menu")
    val longPressAction get() = s("behavior.longPressAction", "settings")
    val longPressMs get() = n("behavior.longPressMs", 500).coerceIn(100, 5_000)
    val haptics get() = b("behavior.haptics", true)
    val recordingDot get() = b("behavior.recordingDot", true)
    val showNotifications get() = b("behavior.showNotifications", true)
    val closeOnOutsideTap get() = b("behavior.closeOnOutsideTap", true)
    val hideInFullscreen get() = b("behavior.hideInFullscreen", false)

    /**
     * The settings this build cannot draw natively yet, by `group.name` (reported to the console, which says so on
     * those rows; its own preview still shows them). Blur needs a backdrop blur an overlay window does not get, the
     * keyboard and full-screen checks need what only an accessibility service sees, and a skin other than the app's
     * own needs the skin compiled on the phone.
     */
    fun notYet(): List<String> = buildList {
        add("position.avoidKeyboard"); add("behavior.hideInFullscreen")
        if (blur > 0) add("look.blur")
        if (skin != "app") add("look.skin")
    }

    companion object {
        fun read(ctx: Context): OverlayLook = OverlayLook(runCatching { OverlayMenuPrefs.prefs(ctx).all.filterKeys { it.startsWith(OverlayMenuPrefs.LOOK_PREFIX + ".") } }.getOrDefault(emptyMap()))
    }
}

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
    /** Where Brett last dragged the bubble (pixels from the top); with perOrientation, one per orientation. */
    const val KEY_BUBBLE_Y = "phoneConnect.overlayMenu.bubbleY"
    /** Which side the bubble snapped to after a drag (`left` / `right`), and its sideways place without snapping. */
    const val KEY_BUBBLE_X = "phoneConnect.overlayMenu.bubbleX"
    /** The overlay's look and feel (overlay-look@1), `phoneConnect.overlay.<group>.<name>`. */
    const val LOOK_PREFIX = "phoneConnect.overlay"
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

    fun setBubbleOn(ctx: Context, on: Boolean) { prefs(ctx).edit().putBoolean(KEY_BUBBLE, on).apply() }

    private fun placeKey(key: String, landscape: Boolean?): String = if (landscape == null) key else key + if (landscape) ".landscape" else ".portrait"
    /** [landscape] null = one place for both orientations (perOrientation off). */
    fun bubbleY(ctx: Context, fallback: Int, landscape: Boolean? = null): Int =
        runCatching { prefs(ctx).getInt(placeKey(KEY_BUBBLE_Y, landscape), fallback) }.getOrDefault(fallback)
    fun saveBubbleY(ctx: Context, y: Int, landscape: Boolean? = null) { prefs(ctx).edit().putInt(placeKey(KEY_BUBBLE_Y, landscape), y).apply() }
    fun bubbleX(ctx: Context, fallback: Int, landscape: Boolean? = null): Int =
        runCatching { prefs(ctx).getInt(placeKey(KEY_BUBBLE_X, landscape), fallback) }.getOrDefault(fallback)
    fun saveBubbleX(ctx: Context, x: Int, landscape: Boolean? = null) { prefs(ctx).edit().putInt(placeKey(KEY_BUBBLE_X, landscape), x).apply() }
    /** Forget every place Brett dragged it to (the anchor changed: it starts at the new one). */
    fun clearPlace(ctx: Context) {
        val e = prefs(ctx).edit()
        for (k in listOf(KEY_BUBBLE_X, KEY_BUBBLE_Y)) for (l in listOf<Boolean?>(null, true, false)) e.remove(placeKey(k, l))
        e.apply()
    }

    /**
     * The settings from a console answer: its `flat` object (every `phoneConnect.*` key, the form the app stores), else
     * the older nested `overlay` look turned into flat keys. True when something changed.
     */
    fun applyAnswer(ctx: Context, answer: JSONObject?): Boolean {
        if (answer == null) return false
        answer.optJSONObject("flat")?.let { return applySettings(ctx, it) }
        val nested = answer.optJSONObject("overlay") ?: return false
        val flat = JSONObject()
        for (group in nested.keys()) {
            val g = nested.optJSONObject(group) ?: continue
            for (name in g.keys()) flat.put("$LOOK_PREFIX.$group.$name", g.opt(name))
        }
        return applySettings(ctx, flat)
    }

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
