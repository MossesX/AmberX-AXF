package ai.amberx.phoneconnect.overlaymenu

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import androidx.core.content.ContextCompat
import org.json.JSONObject

/**
 * Fires an overlay item's explicit in-app intent: action `ai.amberx.phoneconnect.overlay.<ITEM>_<VERB>`, component by
 * class-name string inside this app, never exported. A tap on the menu and a command from the console take this same
 * road, so both behave alike.
 */
object OverlayIntents {
    /** [ok] false: the intent did not reach the item, [reason] says why (and the item's state says so too). */
    data class Sent(val ok: Boolean, val action: String, val reason: String? = null)

    /** [args]: the command's own arguments (`mode`, `camera`, `quality`, …) ride along as string extras, for this one press. */
    fun intent(ctx: Context, item: OverlayMenu.Item, verb: OverlayMenu.Verb, source: String, args: JSONObject? = null): Intent =
        Intent(OverlayMenu.action(item, verb))
            .setClassName(ctx.packageName, item.className)
            .putExtra(OverlayMenu.X_ITEM, item.id)
            .putExtra(OverlayMenu.X_SOURCE, source)
            .apply {
                if (args != null) for (k in args.keys()) {
                    if (k == "settings" || k in RESERVED) continue
                    when (val v = args.opt(k)) { is String -> putExtra(k, v.take(40)); is Number, is Boolean -> putExtra(k, v.toString()) }
                }
            }

    private val RESERVED = setOf(OverlayMenu.X_ITEM, OverlayMenu.X_SOURCE, OverlayMenu.X_STATE, OverlayMenu.X_REASON, OverlayMenu.X_FILE, OverlayMenu.X_WORD)

    /** Recorders that can't run together (overlay-menu@1 `excludes`): the console refuses a report with both on. */
    private val EXCLUDES = mapOf(OverlayMenu.CALL_RECORD to OverlayMenu.BG_AUDIO, OverlayMenu.BG_AUDIO to OverlayMenu.CALL_RECORD)

    /** The permissions of [item] this app does not hold yet. */
    fun missingPermissions(ctx: Context, item: OverlayMenu.Item): List<String> =
        item.permissions.filter { ContextCompat.checkSelfPermission(ctx, it) != PackageManager.PERMISSION_GRANTED }

    /** Whether this build of the app carries the item's component. */
    fun present(ctx: Context, item: OverlayMenu.Item): Boolean {
        val i = Intent(OverlayMenu.action(item, OverlayMenu.Verb.TOGGLE)).setClassName(ctx.packageName, item.className)
        val pm = ctx.packageManager
        return runCatching {
            when (item.target) {
                OverlayMenu.Target.SERVICE -> pm.resolveService(i, PackageManager.MATCH_DISABLED_COMPONENTS) != null
                OverlayMenu.Target.BROADCAST -> pm.queryBroadcastReceivers(i, PackageManager.MATCH_DISABLED_COMPONENTS).isNotEmpty()
            }
        }.getOrDefault(false)
    }

    fun missing(item: OverlayMenu.Item): String = "${item.label} is not in this build of Phone Connect: install the current app."

    fun fire(ctx: Context, item: OverlayMenu.Item, verb: OverlayMenu.Verb, source: String, args: JSONObject? = null): Sent {
        val app = ctx.applicationContext
        val action = OverlayMenu.action(item, verb)
        if (!present(app, item)) {
            OverlayMenuState.set(item.id, OverlayMenu.UNAVAILABLE, missing(item), word = OverlayMenu.Why.NOT_SUPPORTED)
            return Sent(false, action, missing(item))
        }
        val before = OverlayMenuState.get(item.id).state
        val starts = verb == OverlayMenu.Verb.START || (verb == OverlayMenu.Verb.TOGGLE && before != OverlayMenu.ON && before != OverlayMenu.STARTING)
        if (starts) {
            val other = EXCLUDES[item.id]?.let { OverlayMenu.item(it) }
            if (other != null && OverlayMenuState.get(other.id).state.let { it == OverlayMenu.ON || it == OverlayMenu.STARTING }) {
                val why = "${other.label} holds the microphone. Stop it first, then start ${item.label.lowercase()}."
                OverlayMenuState.set(item.id, OverlayMenu.ERROR, why, word = OverlayMenu.Why.BUSY)
                return Sent(false, action, why)
            }
            val need = missingPermissions(app, item)
            if (need.isNotEmpty()) {
                // Android shows its permission prompt only from a screen: a small see-through one asks, then presses the item again
                val asked = OverlayPermissionActivity.ask(app, item, verb, need)
                val why = if (asked) "Allow ${names(need)} on the phone: ${item.label.lowercase()} starts as soon as you do."
                    else "Phone Connect has no ${names(need)} permission. Open Phone Connect on the phone and allow it."
                OverlayMenuState.set(item.id, OverlayMenu.ERROR, why, word = OverlayMenu.Why.NO_PERMISSION)
                return Sent(false, action, why)
            }
        }
        val i = intent(app, item, verb, source, args)
        return try {
            when (item.target) {
                OverlayMenu.Target.BROADCAST -> app.sendBroadcast(i)
                // a start must become a foreground service at once (it records with the screen off); a stop reaches the
                // running one, which already holds the app in the foreground
                OverlayMenu.Target.SERVICE -> if (starts) ContextCompat.startForegroundService(app, i) else app.startService(i)
            }
            // a recorder shows `starting` until it reports; mic mute answers at once, so it goes by its own report
            if (starts && item.target == OverlayMenu.Target.SERVICE) OverlayMenuState.set(item.id, OverlayMenu.STARTING)
            Sent(true, action)
        } catch (e: IllegalStateException) {
            // Android 12+: ForegroundServiceStartNotAllowedException (a subclass) or a background start refused
            blocked(item, action, e)
        } catch (e: SecurityException) {
            blocked(item, action, e)
        }
    }

    private fun blocked(item: OverlayMenu.Item, action: String, e: Exception): Sent {
        Log.w("OverlayIntents", "$action refused: ${e.javaClass.simpleName}")
        val why = "Android refused to start ${item.label.lowercase()} from the background. Open the overlay menu on the phone and tap it there."
        OverlayMenuState.set(item.id, OverlayMenu.ERROR, why, word = OverlayMenu.Why.NEEDS_PHONE_TAP)
        return Sent(false, action, why)
    }

    private fun names(permissions: List<String>): String = permissions.joinToString(" and ") {
        when (it) {
            android.Manifest.permission.CAMERA -> "camera"
            android.Manifest.permission.RECORD_AUDIO -> "microphone"
            else -> it.substringAfterLast('.').lowercase()
        }
    }
}
