package ai.amberx.axf.phoneconnect.recorder

import ai.amberx.axf.phoneconnect.watch.Commands
import ai.amberx.axf.phoneconnect.watch.Outcome
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The recorder session a console command or the overlay started (session name, axHub group, note, mic wanted) and the
 * command waiting on it. [listeners] hear every change (the overlay's background-audio item follows the recorder here).
 */
object RecordSession {
    @Volatile var session: String = ""
    @Volatile var group: String = ""
    @Volatile var note: String = ""
    @Volatile var waiting: String = "" // the recorder.start command id still waiting for its result
    @Volatile var running: Boolean = false
    @Volatile var since: String = ""
    @Volatile var parts: Int = 0
    @Volatile var queue: Int = 0
    @Volatile var mic: Boolean = false     // "Record my mic too" asked for this session (two tracks: L = mic, R = playback)
    @Volatile var micLive: Boolean = false // the mic track is really recording
    @Volatile var lastFile: String = ""    // the last part closed on this phone

    /** Recorder events: `recording`, `notice` (still recording, [reason] says what changed), `part`, `error`, `idle`. */
    fun interface Listener { fun on(event: String, reason: String, file: String) }
    val listeners = CopyOnWriteArrayList<Listener>()

    fun state(): JSONObject = JSONObject().put("running", running).put("since", since).put("session", session)
        .put("parts", parts).put("queue", queue).put("mic", micLive).put("micWanted", mic)

    fun started(at: String) {
        running = true; since = at; parts = 0
        settle(Outcome.Done(JSONObject().put("running", true).put("since", at).put("session", session), JSONObject().put("recorder@1", state())))
        emit("recording", if (mic && !micLive) "Recording the phone's sound only: Android didn't hand over the mic." else "", "")
    }

    fun refused(why: String) {
        settle(Outcome.Failed("consent_required", why))
        mic = false
        emit("error", why, "")
    }

    fun notice(why: String) = emit("notice", why, "")

    fun partClosed(path: String) { lastFile = path; emit("part", "", path) }

    fun stopped() {
        val wasRunning = running
        running = false; session = ""; group = ""; note = ""; mic = false; micLive = false
        if (wasRunning) emit("idle", "", lastFile)
    }

    private fun emit(event: String, reason: String, file: String) {
        for (l in listeners) runCatching { l.on(event, reason, file) }
    }

    private fun settle(o: Outcome) {
        val id = waiting
        if (id.isNotEmpty()) { waiting = ""; Commands.later.add(id to o) }
    }
}
