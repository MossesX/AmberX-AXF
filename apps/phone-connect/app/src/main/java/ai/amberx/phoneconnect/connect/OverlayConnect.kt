package ai.amberx.phoneconnect.connect

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.media.AudioManager
import android.net.Uri
import android.util.Log
import ai.amberx.axf.phoneconnect.link.LinkState
import ai.amberx.axf.phoneconnect.link.PhoneStore
import ai.amberx.phoneconnect.overlay.OverlayBubble
import ai.amberx.phoneconnect.overlaymenu.OverlayIntents
import ai.amberx.phoneconnect.overlaymenu.OverlayMenu
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuState
import ai.amberx.phoneconnect.overlaymenu.sync.OverlayCommandReceiver
import ai.amberx.phoneconnect.overlaymenu.sync.OverlayStateReporter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Ties the overlay menu to the Phone Connect link, once per process:
 * - the console's `overlay.*` commands join the watch's command registry ([OverlayCommandReceiver]);
 * - the items' state broadcasts are heard and reported to the console ([OverlayStateReporter]), and the console's
 *   overlay settings are pulled each time the link comes up;
 * - the bubble shows while the link is up (paired, the watch on, "display over other apps" allowed) and goes when
 *   the phone is unpaired, refused or the watch is switched off.
 */
object OverlayConnect {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    @Volatile private var started = false
    private var wasConnected = false

    @Synchronized fun start(ctx: Context) {
        if (started) return
        started = true
        val app = ctx.applicationContext
        OverlayCommandReceiver.register()
        OverlayStateReporter.start(app)
        scope.launch {
            withContext(Dispatchers.IO) { seed(app) }
            LinkState.status.collectLatest { status ->
                // re-checked while it lasts (the watch switch does not change the status line); a new status cancels the delay
                while (true) {
                    follow(app, status)
                    delay(RECHECK_MS)
                }
            }
        }
    }

    /** What each item is before anything reports: unavailable when this build lacks it, the mic's real mute state. */
    private fun seed(ctx: Context) {
        for (item in OverlayMenu.all()) {
            if (!OverlayIntents.present(ctx, item)) OverlayMenuState.seed(item.id, OverlayMenu.UNAVAILABLE, OverlayIntents.missing(item))
        }
        val muted = runCatching { ctx.getSystemService(AudioManager::class.java)?.isMicrophoneMute }.getOrNull()
        if (muted != null && OverlayIntents.present(ctx, OverlayMenu.item(OverlayMenu.MIC_MUTE)!!)) {
            OverlayMenuState.seed(OverlayMenu.MIC_MUTE, if (muted) OverlayMenu.ON else OverlayMenu.OFF)
        }
    }

    private suspend fun follow(ctx: Context, status: String) {
        val up = (status == CONNECTED || status.startsWith(OFFLINE) || status == CONNECTING) && status != LinkState.DISCONNECTED
        val linked = up && withContext(Dispatchers.IO) { runCatching { PhoneStore(ctx).let { it.paired && it.watch } }.getOrDefault(false) }
        if (status == CONNECTED && !wasConnected) {
            OverlayBubble.allowAgain()
            OverlayStateReporter.pull(ctx) // the console's overlay settings, fresh each time the link comes up
        }
        wasConnected = status == CONNECTED
        if (!linked) { if (OverlayBubble.showing) OverlayBubble.hide(); return }
        if (!OverlayBubble.showing && !OverlayBubble.show(ctx)) Log.d("OverlayConnect", "bubble not shown yet (permission, switched off or no theme)")
    }

    private const val CONNECTED = "Connected"
    private const val CONNECTING = "Connecting…"
    private const val OFFLINE = "Offline"
    private const val RECHECK_MS = 30_000L
}

/**
 * Starts [OverlayConnect] with the app process (an unexported init provider, so the watch and the app shell need no
 * change to carry the overlay menu). It serves no data.
 */
class OverlayConnectInit : ContentProvider() {
    override fun onCreate(): Boolean {
        context?.let { runCatching { OverlayConnect.start(it) }.onFailure { e -> Log.e("OverlayConnect", "start failed", e) } }
        return true
    }
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}
