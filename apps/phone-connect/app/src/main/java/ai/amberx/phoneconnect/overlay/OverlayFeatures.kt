package ai.amberx.phoneconnect.overlay

import android.content.Context
import ai.amberx.phoneconnect.overlaymenu.OverlayMenu
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuPrefs

/**
 * The overlay's feature map (overlay-features@1): for each overlay feature, whether this build does it natively or
 * shows the console's web version. Native first: a feature is native when the map says so; anything not native uses
 * the web version (the bubble's web panel, the floating pop-up card, a console page).
 *
 * The map ships with the app ([SHIPPED]): it says what this build has. One switch per feature moves a feature to the
 * other side without a new build: the pref `phoneConnect.overlay.features.<id>` = `native` | `web`, sent down with the
 * console's settings like every other `phoneConnect.*` key ([OverlayMenuPrefs.applySettings]). A switch asking for a
 * side this build does not have is ignored, so a feature is never left with nothing: no switch, an unknown value or a
 * missing side all give the shipped side.
 *
 * Open list: a later feature is one more row in [SHIPPED]; a web feature that gets its native twin flips its
 * `shipped` side (and `hasNative`) here, nowhere else.
 */
object OverlayFeatures {
    enum class Side(val id: String) { NATIVE("native"), WEB("web") }

    /**
     * One overlay feature: the side this build ships it on, and which sides exist at all in this build.
     * [shipped] is always a side that exists.
     */
    data class Feature(val id: String, val label: String, val shipped: Side, val hasNative: Boolean, val hasWeb: Boolean) {
        fun has(side: Side): Boolean = if (side == Side.NATIVE) hasNative else hasWeb
    }

    const val NOTIFICATIONS = "notifications"
    const val APPROVALS = "approvals"
    const val POPUPS = "popups"
    const val SETTINGS = "settings"
    const val CALL_RECORD = OverlayMenu.CALL_RECORD
    const val BG_VIDEO = OverlayMenu.BG_VIDEO
    const val BG_AUDIO = OverlayMenu.BG_AUDIO

    /** The switch of feature `<id>`: `phoneConnect.overlay.features.<id>` = `native` | `web`. */
    const val KEY_PREFIX = OverlayMenuPrefs.LOOK_PREFIX + ".features."

    /**
     * The map as shipped. Notifications, approvals, pop-ups and settings are the console's own pieces, shown as web;
     * approvals and pop-ups also have a native side (the approval card with Approve / Deny, a notification). Recording
     * a call and background video / audio are done by the phone itself and have no web side.
     */
    val SHIPPED: List<Feature> = listOf(
        Feature(NOTIFICATIONS, "Notifications", Side.WEB, hasNative = false, hasWeb = true),
        Feature(APPROVALS, "Approvals", Side.WEB, hasNative = true, hasWeb = true),
        Feature(POPUPS, "Pop-ups", Side.WEB, hasNative = true, hasWeb = true),
        Feature(SETTINGS, "Settings", Side.WEB, hasNative = false, hasWeb = true),
        Feature(CALL_RECORD, "Record call", Side.NATIVE, hasNative = true, hasWeb = false),
        Feature(BG_VIDEO, "Background video", Side.NATIVE, hasNative = true, hasWeb = false),
        Feature(BG_AUDIO, "Background audio", Side.NATIVE, hasNative = true, hasWeb = false),
    )

    fun feature(id: String?): Feature? = SHIPPED.firstOrNull { it.id == id }

    /** The side [f] runs on given its switch's stored value [switch]: the switch when that side exists, else as shipped. */
    fun resolve(f: Feature, switch: String?): Side =
        Side.values().firstOrNull { it.id == switch?.trim()?.lowercase() }?.takeIf { f.has(it) } ?: f.shipped

    /** The side feature [id] runs on right now. A feature the map does not know is web: nothing native exists for it. */
    fun side(ctx: Context, id: String): Side {
        val f = feature(id) ?: return Side.WEB
        val switch = runCatching { OverlayMenuPrefs.prefs(ctx).getString(KEY_PREFIX + id, null) }.getOrNull()
        return resolve(f, switch)
    }

    fun native(ctx: Context, id: String): Boolean = side(ctx, id) == Side.NATIVE
    fun web(ctx: Context, id: String): Boolean = side(ctx, id) == Side.WEB

    /** Every feature and the side it runs on right now, in map order: what a state report or a settings row shows. */
    fun sides(ctx: Context): Map<String, String> = SHIPPED.associate { it.id to side(ctx, it.id).id }
}
