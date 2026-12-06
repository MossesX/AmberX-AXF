package ai.amberx.phoneconnect.overlaymenu

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * Fires an overlay item's explicit in-app intent: action `ai.amberx.phoneconnect.overlay.<ITEM>_<VERB>`, component by
 * class-name string inside this app, never exported. A tap on the menu and a command from the console take this same
 * road, so both behave alike.
 */
object OverlayIntents {
    /** [ok] false: the intent did not reach the item, [reason] says why (and the item's state says so too). */
    data class Sent(val ok: Boolean, val action: String, val reason: String? = null)

    fun intent(ctx: Context, item: OverlayMenu.Item, verb: OverlayMenu.Verb, source: String): Intent =
        Intent(OverlayMenu.action(item, verb))
            .setClassName(ctx.packageName, item.className)
            .putExtra(OverlayMenu.X_ITEM, item.id)
            .putExtra(OverlayMenu.X_SOURCE, source)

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

    fun fire(ctx: Context, item: OverlayMenu.Item, verb: OverlayMenu.Verb, source: String): Sent {
        val app = ctx.applicationContext
        val action = OverlayMenu.action(item, verb)
        if (!present(app, item)) {
            OverlayMenuState.set(item.id, OverlayMenu.UNAVAILABLE, missing(item))
            return Sent(false, action, missing(item))
        }
        val before = OverlayMenuState.get(item.id).state
        val starts = verb == OverlayMenu.Verb.START || (verb == OverlayMenu.Verb.TOGGLE && before != OverlayMenu.ON && before != OverlayMenu.STARTING)
        val i = intent(app, item, verb, source)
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
        OverlayMenuState.set(item.id, OverlayMenu.ERROR, why)
        return Sent(false, action, why)
    }
}
