package ai.amberx.phoneconnect.callrecord

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.telecom.TelecomManager

/**
 * What the phone's audio routing lets an ordinary app do around a call. Android never hands apps the call stream, so
 * the options are (a) the speaker on plus the mic, and (b) bringing up the phone's own in-call screen, where Samsung's
 * recorder sits. No accessibility service is used.
 */
class CallAudio(private val ctx: Context) {
    private val am = ctx.getSystemService(AudioManager::class.java)
    private var speakerBefore: Boolean? = null
    private var commDeviceSet = false

    /** A call is up (cellular or VoIP). Read from the audio mode, which needs no phone permission. */
    fun callActive(): Boolean = am?.mode == AudioManager.MODE_IN_CALL || am?.mode == AudioManager.MODE_IN_COMMUNICATION

    /** Turns the speaker on for the call; true when the speaker is the route afterwards. Remembers the old route for [restoreSpeaker]. */
    @Suppress("DEPRECATION")
    fun speakerOn(): Boolean {
        val a = am ?: return false
        if (Build.VERSION.SDK_INT >= 31) {
            val speaker = a.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            if (a.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return true
            if (speaker != null && runCatching { a.setCommunicationDevice(speaker) }.getOrDefault(false)) { commDeviceSet = true; return true }
        }
        speakerBefore = a.isSpeakerphoneOn
        runCatching { a.isSpeakerphoneOn = true }
        return a.isSpeakerphoneOn || (Build.VERSION.SDK_INT >= 31 && a.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
    }

    /** Puts the route back the way it was before [speakerOn]. */
    @Suppress("DEPRECATION")
    fun restoreSpeaker() {
        val a = am ?: return
        if (commDeviceSet && Build.VERSION.SDK_INT >= 31) runCatching { a.clearCommunicationDevice() }
        speakerBefore?.let { before -> runCatching { a.isSpeakerphoneOn = before } }
        commDeviceSet = false; speakerBefore = null
    }

    /**
     * Brings up the in-call screen (Samsung's record button lives there). TelecomManager.showInCallScreen when the phone
     * permission is granted, else Samsung's in-call activity when it resolves. False when nothing could be opened.
     */
    @SuppressLint("MissingPermission")
    fun openInCallScreen(): Boolean {
        if (granted(Manifest.permission.READ_PHONE_STATE)) {
            val tm = ctx.getSystemService(TelecomManager::class.java)
            if (tm != null && runCatching { tm.isInCall }.getOrDefault(false)) {
                if (runCatching { tm.showInCallScreen(false); true }.getOrDefault(false)) return true
            }
        }
        // Package visibility hides other apps from resolveActivity without a <queries> entry, so try the launch itself:
        // a missing or unexported activity throws (ActivityNotFoundException / SecurityException) and the next one is tried.
        for (c in SAMSUNG_IN_CALL) {
            val i = Intent(Intent.ACTION_MAIN).setComponent(c).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            if (runCatching { ctx.startActivity(i); true }.getOrDefault(false)) return true
        }
        return false
    }

    private fun granted(p: String) = ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    companion object {
        private val SAMSUNG_IN_CALL = listOf(
            ComponentName("com.samsung.android.incallui", "com.android.incallui.InCallActivity"),
            ComponentName("com.samsung.android.incallui", "com.samsung.android.incallui.InCallActivity"),
            ComponentName("com.android.incallui", "com.android.incallui.InCallActivity"),
        )
    }
}
