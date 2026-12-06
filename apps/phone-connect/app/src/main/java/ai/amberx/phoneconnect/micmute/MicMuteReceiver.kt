package ai.amberx.phoneconnect.micmute

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build

/**
 * Takes the overlay's mic mute actions: [MicMuteRules.ACTION_TOGGLE], [MicMuteRules.ACTION_START] (mute) and
 * [MicMuteRules.ACTION_STOP] (unmute). The controller answers each with the app-local
 * [MicMuteRules.ACTION_STATE] broadcast.
 *
 * Usable from the manifest (not exported) or registered at runtime with [register], which keeps it app-private.
 */
class MicMuteReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        MicMuteController.get(context).handle(intent.action)
    }

    companion object {
        val ACTIONS = listOf(MicMuteRules.ACTION_TOGGLE, MicMuteRules.ACTION_START, MicMuteRules.ACTION_STOP)

        fun filter(): IntentFilter = IntentFilter().apply { ACTIONS.forEach(::addAction) }

        /** Registers an app-private receiver for the mic mute actions; keep the result to unregister it. */
        fun register(context: Context): MicMuteReceiver {
            val receiver = MicMuteReceiver()
            val app = context.applicationContext
            if (Build.VERSION.SDK_INT >= 33) {
                app.registerReceiver(receiver, filter(), Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                app.registerReceiver(receiver, filter())
            }
            MicMuteController.get(app).resume()
            return receiver
        }
    }
}
