package ai.amberx.phoneconnect.overlaymenu

/**
 * The overlay menu's open item registry (overlay-menu@1): what a press on the Phone Connect bubble drops down.
 *
 * Each item names the in-app component that does the work by its class-name string, so the menu has no compile-time
 * tie to it: mic mute, call record, background video and background audio each live in their own package and a later
 * option slots in with one more [register] call. The order and which items show come from the pref
 * [OverlayMenuPrefs.KEY_ITEMS]; ids the registry does not know are ignored there.
 *
 * Every row fires an explicit intent with action `ai.amberx.phoneconnect.overlay.<ITEM>_<START|STOP|TOGGLE>`; the
 * component answers with the local broadcast [ACTION_STATE] (extras item, state, reason, file).
 */
object OverlayMenu {
    const val ACTION_PREFIX = "ai.amberx.phoneconnect.overlay."
    /** The state broadcast every item sends after a change (sent with setPackage to this app). */
    const val ACTION_STATE = ACTION_PREFIX + "STATE"

    const val X_ITEM = "item"
    const val X_STATE = "state"
    const val X_REASON = "reason"
    const val X_FILE = "file"
    /** Who asked: `overlay` (a tap on the menu) or `console` (a command from the paired console). */
    const val X_SOURCE = "source"
    /** The contract's reason word for the console (`no-permission`, `helper-off`, …); [X_REASON] stays the sentence the menu shows. */
    const val X_WORD = "word"

    const val OFF = "off"
    const val STARTING = "starting"
    const val ON = "on"
    const val ERROR = "error"
    const val UNAVAILABLE = "unavailable"
    val STATES = listOf(OFF, STARTING, ON, ERROR, UNAVAILABLE)

    /**
     * A reported state in the contract's words, or null when it is none. The recorders were built side by side and
     * some still say `recording` / `idle` / `stopped` / `stopping`; without this the menu dropped those reports and
     * a running recorder stayed on "Starting…" (video) or "Off" (audio).
     */
    fun normalState(raw: String?): String? = when (raw) {
        in STATES -> raw
        "recording", "stopping" -> ON
        "idle", "stopped" -> OFF
        else -> null
    }

    /** The reason words of overlay-menu@1 (framework/schemas/overlay-menu.json → reasons). */
    object Why {
        const val NO_PERMISSION = "no-permission"
        const val NEEDS_PHONE_TAP = "needs-phone-tap"
        const val CONSENT_REQUIRED = "consent-required"
        const val NO_CALL = "no-call"
        const val HELPER_OFF = "helper-off"
        const val BUSY = "busy"
        const val CAMERA_BUSY = "camera-busy"
        const val STORAGE_FULL = "storage-full"
        const val NOT_SUPPORTED = "not-supported"
        const val FAILED = "failed"
        const val SPEAKER_OFF = "speaker-off"
        const val MEDIA_ONLY = "media-only"
        const val FAR_SIDE_DROPPED = "far-side-dropped"
    }

    private val ID = Regex("^[a-z0-9][a-z0-9-]{0,39}$")
    fun isId(id: String?): Boolean = id != null && ID.matches(id)

    enum class Verb { START, STOP, TOGGLE }

    /** How the item's component is reached: a foreground service, or a manifest receiver. */
    enum class Target { SERVICE, BROADCAST }

    /**
     * One menu option. [action] is the intent action stem (`MIC_MUTE` → `ai.amberx.phoneconnect.overlay.MIC_MUTE_TOGGLE`),
     * [className] the component that handles it, [icon] an Android drawable.
     */
    data class Item(
        val id: String,
        val action: String,
        val label: String,
        val icon: Int,
        val className: String,
        val target: Target,
        /** Runtime permissions a start needs; a tap on the menu asks for the missing ones before it starts. */
        val permissions: List<String> = emptyList(),
    )

    private val registry = LinkedHashMap<String, Item>()

    @Synchronized fun register(item: Item) { require(isId(item.id)); registry[item.id] = item }
    @Synchronized fun all(): List<Item> = registry.values.toList()
    @Synchronized fun item(id: String?): Item? = id?.let { registry[it] }

    fun action(item: Item, verb: Verb): String = ACTION_PREFIX + item.action + "_" + verb.name

    const val MIC_MUTE = "mic-mute"
    const val CALL_RECORD = "call-record"
    const val BG_VIDEO = "bg-video"
    const val BG_AUDIO = "bg-audio"

    init {
        register(Item(MIC_MUTE, "MIC_MUTE", "Mute my mic", android.R.drawable.ic_btn_speak_now,
            "ai.amberx.phoneconnect.micmute.MicMuteReceiver", Target.BROADCAST))
        register(Item(CALL_RECORD, "CALL_RECORD", "Record call", android.R.drawable.ic_menu_call,
            "ai.amberx.phoneconnect.callrecord.CallRecordService", Target.SERVICE, listOf(android.Manifest.permission.RECORD_AUDIO)))
        register(Item(BG_VIDEO, "BG_VIDEO", "Background video", android.R.drawable.ic_menu_camera,
            "ai.amberx.axf.phoneconnect.bgvideo.BackgroundVideoService", Target.SERVICE, listOf(android.Manifest.permission.CAMERA)))
        register(Item(BG_AUDIO, "BG_AUDIO", "Background audio", android.R.drawable.ic_lock_silent_mode_off,
            "ai.amberx.axf.phoneconnect.bgaudio.BgAudioReceiver", Target.BROADCAST, listOf(android.Manifest.permission.RECORD_AUDIO)))
    }
}
