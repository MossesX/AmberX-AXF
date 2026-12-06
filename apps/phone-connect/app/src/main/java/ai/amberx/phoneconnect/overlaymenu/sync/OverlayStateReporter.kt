package ai.amberx.phoneconnect.overlaymenu.sync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.util.Log
import androidx.core.content.ContextCompat
import ai.amberx.axf.phoneconnect.link.LinkRules
import ai.amberx.axf.phoneconnect.link.PhoneLink
import ai.amberx.axf.phoneconnect.link.PhoneStore
import ai.amberx.phoneconnect.overlaymenu.OverlayMenu
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuPrefs
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuState
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Carries the overlay items' live state to the console (overlay-menu@1).
 *
 * Each item sends the local broadcast `ai.amberx.phoneconnect.overlay.STATE` (extras item, state, reason, file; sent
 * with setPackage to this app, received here unexported). The state goes into [OverlayMenuState] (the bubble redraws),
 * and every change, also the menu's own `starting` / `unavailable`, goes to the console over the existing Phone Connect
 * link: the same console origin, device token and AXPP header as the watch, at
 * `POST /api/plugins/phone-connect/overlay-menu/state`. Changes in a burst go as one report with the whole menu.
 * A report that can't reach the console is not retried on its own: the next change and every overlay command's
 * answer carry the full state again. The console may answer with `settings` (flat `phoneConnect.*` keys), which are
 * stored for the menu and the items.
 */
object OverlayStateReporter {
    const val PATH = "/overlay-menu/state"
    private val JSON = "application/json".toMediaType()
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "overlay-state").apply { isDaemon = true } }
    private val queued = AtomicBoolean(false)
    @Volatile private var started = false
    @Volatile private var last: Pair<String, OverlayMenuState.ItemState>? = null

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != OverlayMenu.ACTION_STATE) return
            val id = intent.getStringExtra(OverlayMenu.X_ITEM)
            val state = intent.getStringExtra(OverlayMenu.X_STATE)
            // any well-formed id is kept: a newer item reports before this build's registry knows it
            if (!OverlayMenu.isId(id) || state !in OverlayMenu.STATES) return
            OverlayMenuState.set(id!!, state!!, intent.getStringExtra(OverlayMenu.X_REASON), intent.getStringExtra(OverlayMenu.X_FILE))
        }
    }

    @Synchronized fun start(ctx: Context) {
        if (started) return
        started = true
        val app = ctx.applicationContext
        ContextCompat.registerReceiver(app, receiver, IntentFilter(OverlayMenu.ACTION_STATE), ContextCompat.RECEIVER_NOT_EXPORTED)
        OverlayMenuState.listen { id, s -> last = id to s; report(app) }
    }

    /** Sends the menu's state soon; changes that arrive meanwhile ride along in the same report. */
    fun report(ctx: Context) {
        if (!queued.compareAndSet(false, true)) return
        io.execute {
            queued.set(false)
            runCatching { send(ctx) }.onFailure { Log.w("OverlayStateReporter", "report failed: ${it.javaClass.simpleName}") }
        }
    }

    private fun send(ctx: Context) {
        val store = PhoneStore(ctx)
        val tok = store.token ?: return // not paired: nothing to tell
        val body = JSONObject()
            .put("protocol", "overlay-menu@1")
            .put("deviceId", store.deviceId)
            .put("menu", OverlayMenuState.snapshot())
        last?.let { (id, s) -> body.put("item", s.json(id)) }
        val req = Request.Builder().url("${store.origin}${LinkRules.BASE_PATH}$PATH")
            .header("Authorization", "Bearer $tok").header(LinkRules.HEADER, LinkRules.PROTOCOL)
            .post(body.toString().toRequestBody(JSON)).build()
        try {
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) { Log.i("OverlayStateReporter", "console answered ${res.code}"); return }
                val text = res.body?.string()?.take(LinkRules.REPLY_MAX_BYTES) ?: return
                val json = runCatching { JSONObject(text) }.getOrNull() ?: return
                OverlayMenuPrefs.applySettings(ctx, json.optJSONObject("settings"))
            }
        } catch (e: IOException) {
            Log.i("OverlayStateReporter", "console not reachable (${e.javaClass.simpleName})")
        }
    }

    private val http by lazy { PhoneLink.client() }
}
