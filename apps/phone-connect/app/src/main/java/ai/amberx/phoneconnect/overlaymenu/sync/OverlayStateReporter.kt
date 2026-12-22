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
import ai.amberx.phoneconnect.overlay.OverlayBubble
import ai.amberx.phoneconnect.overlaymenu.OverlayLook
import ai.amberx.phoneconnect.overlaymenu.OverlayMenu
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuPrefs
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuState
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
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
 * `POST /api/plugins/phone-connect/device/overlay-menu/state` (the phone's own address: the console's sign-in wall
 * answers 401 on every other one). Changes in a burst go as one report with the whole menu.
 * A report that can't reach the console is not retried on its own: the next change and every overlay command's
 * answer carry the full state again.
 *
 * The report is the contract's own state (`$axf` overlay-menu@1, at, open, items with id / state / since / file /
 * reason, a reason being a word), wrapped as `{state, overlay: {notYet}}`; the console checks it strictly, so a sentence
 * for a reason travels only in the menu's own rows on the phone. The console answers with `flat`: every menu and
 * overlay setting as the `phoneConnect.*` keys the app stores. [pull] reads the same from
 * `GET …/device/overlay-menu/settings` when the link comes up and when the console pushes `overlay.settings.sync`;
 * whatever changed restyles the bubble at once ([OverlayBubble.restyle]).
 */
object OverlayStateReporter {
    // the device addresses: a walled console lets a phone's link token through only under /device/
    const val PATH = "/device/overlay-menu/state"
    const val SETTINGS_PATH = "/device/overlay-menu/settings"
    private val WORD = Regex("^[a-z][a-z0-9]*(-[a-z0-9]+)*$")
    private val JSON = "application/json".toMediaType()
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "overlay-state").apply { isDaemon = true } }
    private val queued = AtomicBoolean(false)
    @Volatile private var started = false
    @Volatile private var last: Pair<String, OverlayMenuState.ItemState>? = null

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != OverlayMenu.ACTION_STATE) return
            val id = intent.getStringExtra(OverlayMenu.X_ITEM)
            // every recorder's own words (`recording`, `idle`, `stopped`) become the contract's states here
            val state = OverlayMenu.normalState(intent.getStringExtra(OverlayMenu.X_STATE))
            // any well-formed id is kept: a newer item reports before this build's registry knows it
            if (!OverlayMenu.isId(id) || state == null) return
            OverlayMenuState.set(id!!, state, intent.getStringExtra(OverlayMenu.X_REASON), intent.getStringExtra(OverlayMenu.X_FILE),
                intent.getStringExtra(OverlayMenu.X_WORD))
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

    /** Reads the settings from the console now (on the overlay thread) and applies them. */
    fun pull(ctx: Context) {
        val app = ctx.applicationContext
        io.execute { runCatching { fetch(app) }.onFailure { Log.w("OverlayStateReporter", "pull failed: ${it.javaClass.simpleName}") } }
    }

    /** GET the settings and apply them; true when it reached the console. Blocking: call off the main thread. */
    fun fetch(ctx: Context): Boolean {
        val store = PhoneStore(ctx)
        val tok = store.token ?: return false
        val req = Request.Builder().url("${store.origin}${LinkRules.BASE_PATH}$SETTINGS_PATH")
            .header("Authorization", "Bearer $tok").header(LinkRules.HEADER, LinkRules.PROTOCOL).get().build()
        return try {
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) { Log.i("OverlayStateReporter", "settings: console answered ${res.code}"); return false }
                val text = res.body?.string()?.take(LinkRules.REPLY_MAX_BYTES) ?: return false
                took(ctx, runCatching { JSONObject(text) }.getOrNull())
                true
            }
        } catch (e: IOException) {
            Log.i("OverlayStateReporter", "console not reachable (${e.javaClass.simpleName})"); false
        }
    }

    /** Stores what a console answer carried and, when anything changed, redraws the bubble with it. */
    private fun took(ctx: Context, json: JSONObject?) {
        if (OverlayMenuPrefs.applyAnswer(ctx, json)) OverlayBubble.restyle(ctx)
    }

    /** The menu's state as the contract has it: reasons are words, a file only where one can be. */
    fun wire(): JSONObject {
        val snap = OverlayMenuState.snapshot()
        val items = JSONArray()
        val rows = snap.optJSONArray("items") ?: JSONArray()
        for (i in 0 until rows.length()) {
            val r = rows.optJSONObject(i) ?: continue
            val id = r.optString("id")
            val state = r.optString("state", OverlayMenu.OFF)
            val since = OverlayMenuState.get(id).since
            // the item's own reason word when it sent one; else its reason when that already is a word
            val word = r.optString("word").takeIf { WORD.matches(it) && it.length <= 40 }
                ?: r.optString("reason").takeIf { WORD.matches(it) && it.length <= 40 } ?: ""
            val reason = when (state) {
                OverlayMenu.ERROR -> word.ifEmpty { "failed" }
                OverlayMenu.UNAVAILABLE -> word.ifEmpty { "not-supported" }
                OverlayMenu.ON -> word.takeIf { it in CAUTIONS } ?: ""
                else -> ""
            }
            // the console takes a file name, never the phone's folder path
            val file = if (state == OverlayMenu.STARTING || state == OverlayMenu.UNAVAILABLE || id == OverlayMenu.MIC_MUTE) "" else r.optString("file").substringAfterLast('/').take(300)
            items.put(JSONObject().put("id", id).put("state", state).put("since", if (since > 0) r.optString("since") else "").put("file", file).put("reason", reason))
        }
        return JSONObject().put("\$axf", "overlay-menu@1").put("at", java.time.Instant.ofEpochMilli(System.currentTimeMillis()).toString()).put("open", OverlayBubble.expandedNow).put("items", items)
    }

    /** Reasons the contract allows on an item that is on (cautions). */
    private val CAUTIONS = setOf("speaker-off", "mic-muted", "media-only", "far-side-dropped")

    private fun send(ctx: Context) {
        val store = PhoneStore(ctx)
        val tok = store.token ?: return // not paired: nothing to tell
        val notYet = JSONArray().apply { OverlayLook.read(ctx).notYet().forEach { put(it) } }
        val body = JSONObject().put("state", wire()).put("overlay", JSONObject().put("notYet", notYet))
        val req = Request.Builder().url("${store.origin}${LinkRules.BASE_PATH}$PATH")
            .header("Authorization", "Bearer $tok").header(LinkRules.HEADER, LinkRules.PROTOCOL)
            .post(body.toString().toRequestBody(JSON)).build()
        try {
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) { Log.i("OverlayStateReporter", "console answered ${res.code}"); return }
                val text = res.body?.string()?.take(LinkRules.REPLY_MAX_BYTES) ?: return
                took(ctx, runCatching { JSONObject(text) }.getOrNull())
            }
        } catch (e: IOException) {
            Log.i("OverlayStateReporter", "console not reachable (${e.javaClass.simpleName})")
        }
    }

    private val http by lazy { PhoneLink.client() }
}
