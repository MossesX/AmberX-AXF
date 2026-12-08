package ai.amberx.phoneconnect.micmute

/**
 * The mic mute's state logic, free of Android so the JVM unit test can check it.
 *
 * The mute covers the owner's microphone only: the uplink / capture mic (AudioManager's microphone mute) and the
 * app's own capture sessions. It never touches media or call playback volume.
 */
object MicMuteRules {
    const val ITEM = "mic-mute"

    const val ACTION_TOGGLE = "ai.amberx.phoneconnect.overlay.MIC_MUTE_TOGGLE"
    const val ACTION_START = "ai.amberx.phoneconnect.overlay.MIC_MUTE_START"
    const val ACTION_STOP = "ai.amberx.phoneconnect.overlay.MIC_MUTE_STOP"
    const val ACTION_STATE = "ai.amberx.phoneconnect.overlay.STATE"

    const val EXTRA_ITEM = "item"
    const val EXTRA_STATE = "state"
    const val EXTRA_REASON = "reason"

    const val STATE_ON = "on"
    const val STATE_OFF = "off"
    const val STATE_ERROR = "error"

    /** The reason code sent with `state=error` when the device refuses the mute. */
    const val UNAVAILABLE = "unavailable"

    /** What an overlay action asks for: true = mute, false = unmute, null = not a mic mute action. */
    fun wanted(action: String?, mutedNow: Boolean): Boolean? = when (action) {
        ACTION_TOGGLE -> !mutedNow
        ACTION_START -> true
        ACTION_STOP -> false
        else -> null
    }

    /** One report to the overlay: the `STATE` broadcast's extras. */
    data class Report(val state: String, val reason: String) {
        val item: String get() = ITEM
    }

    /**
     * The report after an attempt to set the mute to [wanted].
     * [permitted] is false when the app lacks the permission to change the mic mute; [actual] is the mute the
     * system reports afterwards (null when it could not be read). A system that does not follow the request is
     * reported as `error` / unavailable with a plain reason, never as success.
     */
    fun report(wanted: Boolean, permitted: Boolean, actual: Boolean?): Report = when {
        !permitted -> Report(STATE_ERROR, "$UNAVAILABLE: this phone did not let the app change the microphone mute (missing audio settings permission)")
        actual == null -> Report(STATE_ERROR, "$UNAVAILABLE: the phone did not say whether the microphone is muted")
        actual != wanted -> Report(
            STATE_ERROR,
            if (wanted) "$UNAVAILABLE: the phone refused to mute the microphone"
            else "$UNAVAILABLE: the phone kept the microphone muted",
        )
        wanted -> Report(STATE_ON, "microphone muted")
        else -> Report(STATE_OFF, "microphone live")
    }

    /**
     * The report after an unmute that aimed the system mic mute at [restoredTo] (the mute the phone had before the
     * overlay muted it). Unmute always releases the app's own capture sessions, so a phone that never let the app
     * change the mic mute is not an error here.
     */
    fun unmuteReport(restoredTo: Boolean, permitted: Boolean, actual: Boolean?): Report = when {
        !permitted -> Report(STATE_OFF, "overlay mute off")
        actual == null -> Report(STATE_ERROR, "$UNAVAILABLE: the phone did not say whether the microphone is muted")
        actual != restoredTo -> Report(STATE_ERROR, "$UNAVAILABLE: the phone kept the microphone muted")
        restoredTo -> Report(STATE_OFF, "overlay mute off; the microphone was already muted before it")
        else -> Report(STATE_OFF, "microphone live")
    }

    /**
     * Whether the controller should put the mute back: the owner wants it muted but the system lifted it (a call
     * started or ended, the screen went off and the vendor reset audio, another app unmuted).
     */
    fun shouldReassert(desired: Boolean, actual: Boolean?): Boolean = desired && actual == false

    /**
     * What unmute restores: the mic mute the phone had before this app muted it. Unmuting never un-mutes a mic the
     * owner (or the dialler) had already muted before the overlay mute was pressed.
     */
    fun restoreTo(mutedBefore: Boolean?): Boolean = mutedBefore ?: false
}
