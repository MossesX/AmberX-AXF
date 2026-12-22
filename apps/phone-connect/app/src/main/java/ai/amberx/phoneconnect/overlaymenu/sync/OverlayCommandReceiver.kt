package ai.amberx.phoneconnect.overlaymenu.sync

import android.content.Context
import ai.amberx.axf.phoneconnect.watch.Commands
import ai.amberx.phoneconnect.callrecord.CallCaptureHelper
import ai.amberx.axf.phoneconnect.watch.Outcome
import ai.amberx.phoneconnect.overlay.OverlayBubble
import ai.amberx.phoneconnect.overlaymenu.OverlayIntents
import ai.amberx.phoneconnect.overlaymenu.OverlayMenu
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuPrefs
import ai.amberx.phoneconnect.overlaymenu.OverlayMenuState
import org.json.JSONObject

/**
 * The console's overlay-menu commands on the phone (overlay-menu@1). They arrive on the existing Phone Connect link
 * (the watch's long-poll, AXPP calls) as tools in its open [Commands] registry; no other transport. Each one becomes
 * the same explicit in-app intent a tap on the menu fires, `ai.amberx.phoneconnect.overlay.<ITEM>_<START|STOP|TOGGLE>`:
 *
 * | command | intent |
 * | --- | --- |
 * | overlay.menu.open | drops the bubble's menu down |
 * | overlay.mic.mute / unmute / toggle | MIC_MUTE_START / _STOP / _TOGGLE |
 * | overlay.call-record.start / stop | CALL_RECORD_START / _STOP |
 * | overlay.bg-video.start / stop | BG_VIDEO_START / _STOP |
 * | overlay.bg-audio.start / stop | BG_AUDIO_START / _STOP |
 * | overlay.menu.status | (none) the live state of every item |
 * | overlay.settings.sync | (none) the console's settings changed: pull them and restyle the bubble |
 * | overlay.bubble.show / hide | (none) the console's Show bubble switch: bring the bubble back, or put it away |
 *
 * The answer's `state` carries the whole menu (`overlay-menu@1`), so the console sees `starting` at once; the item's
 * own report (on / error / its file) follows through [OverlayStateReporter]. An optional `settings` argument (flat
 * `phoneConnect.*` keys) is stored first, so a command can carry the settings it needs.
 */
object OverlayCommandReceiver {
    /** Command → (item id, verb). */
    val ROUTES: Map<String, Pair<String, OverlayMenu.Verb>> = linkedMapOf(
        "overlay.mic.mute" to (OverlayMenu.MIC_MUTE to OverlayMenu.Verb.START),
        "overlay.mic.unmute" to (OverlayMenu.MIC_MUTE to OverlayMenu.Verb.STOP),
        "overlay.mic.toggle" to (OverlayMenu.MIC_MUTE to OverlayMenu.Verb.TOGGLE),
        "overlay.call-record.start" to (OverlayMenu.CALL_RECORD to OverlayMenu.Verb.START),
        "overlay.call-record.stop" to (OverlayMenu.CALL_RECORD to OverlayMenu.Verb.STOP),
        "overlay.bg-video.start" to (OverlayMenu.BG_VIDEO to OverlayMenu.Verb.START),
        "overlay.bg-video.stop" to (OverlayMenu.BG_VIDEO to OverlayMenu.Verb.STOP),
        "overlay.bg-audio.start" to (OverlayMenu.BG_AUDIO to OverlayMenu.Verb.START),
        "overlay.bg-audio.stop" to (OverlayMenu.BG_AUDIO to OverlayMenu.Verb.STOP),
    )
    const val MENU_OPEN = "overlay.menu.open"
    const val MENU_STATUS = "overlay.menu.status"
    const val SETTINGS_SYNC = "overlay.settings.sync"
    const val BUBBLE_SHOW = "overlay.bubble.show"
    const val BUBBLE_HIDE = "overlay.bubble.hide"

    @Volatile private var registered = false

    /** The whole menu, and whether the call-capture helper is on, with every answer. */
    private fun menuState(ctx: Context): JSONObject = JSONObject().put("overlay-menu@1", OverlayStateReporter.wire()) // the contract's form, reason words included
        .put("call-capture@1", CallCaptureHelper.state(ctx))

    @Synchronized fun register() {
        if (registered) return
        registered = true
        Commands.register(MENU_OPEN) { ctx, _, args ->
            OverlayMenuPrefs.applySettings(ctx, args.optJSONObject("settings"))
            if (!OverlayBubble.allowed(ctx)) return@register Outcome.Failed("consent_required",
                "Phone Connect may not display over other apps: allow it on the phone to show the overlay menu.")
            if (!OverlayBubble.open(ctx)) return@register Outcome.Failed("unavailable", "The overlay menu could not be shown yet: open Phone Connect once and try again.")
            Outcome.Done(JSONObject().put("opened", true), menuState(ctx))
        }
        Commands.register(MENU_STATUS) { ctx, _, _ -> Outcome.Done(OverlayMenuState.snapshot(), menuState(ctx)) }
        Commands.register(SETTINGS_SYNC) { ctx, _, _ ->
            if (!OverlayStateReporter.fetch(ctx)) return@register Outcome.Failed("unavailable", "The phone could not read the overlay settings from the console.")
            Outcome.Done(JSONObject().put("applied", true).put("showing", OverlayBubble.showing), menuState(ctx))
        }
        Commands.register(BUBBLE_SHOW) { ctx, _, _ ->
            OverlayMenuPrefs.setBubbleOn(ctx, true)
            if (!OverlayBubble.allowed(ctx)) return@register Outcome.Failed("consent_required",
                "Phone Connect may not display over other apps: allow it on the phone to show the bubble.")
            if (!OverlayBubble.showAgain(ctx)) return@register Outcome.Failed("unavailable", "The bubble could not be shown yet: open Phone Connect once and try again.")
            Outcome.Done(JSONObject().put("shown", true), menuState(ctx))
        }
        Commands.register(BUBBLE_HIDE) { ctx, _, _ ->
            OverlayMenuPrefs.setBubbleOn(ctx, false)
            OverlayBubble.hide()
            Outcome.Done(JSONObject().put("shown", false), menuState(ctx))
        }
        for ((tool, route) in ROUTES) {
            val (id, verb) = route
            Commands.register(tool) { ctx, _, args ->
                OverlayMenuPrefs.applySettings(ctx, args.optJSONObject("settings"))
                val item = OverlayMenu.item(id) ?: return@register Outcome.Failed("not_found", "This app has no $id item.")
                val sent = OverlayIntents.fire(ctx, item, verb, "console", args)
                if (!sent.ok) return@register Outcome.Failed(
                    if (OverlayMenuState.get(id).state == OverlayMenu.UNAVAILABLE) "unavailable" else "denied",
                    sent.reason ?: "The phone could not run $tool.")
                Outcome.Done(JSONObject().put("sent", true).put("item", id).put("action", sent.action)
                    .put("item_state", OverlayMenuState.get(id).json(id)), menuState(ctx))
            }
        }
    }
}
