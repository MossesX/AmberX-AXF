package {{package}}.features.safety.emergency

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** A place and when it was measured. */
data class Place(val latitude: Double, val longitude: Double, val accuracyMeters: Float?, val at: Long)

/** One alert: who it is about, who is sending it, why, and where. */
data class EmergencyAlert(
    val aboutName: String,
    val senderName: String,
    val reason: String,
    val place: Place?,
    val appName: String,
)

/** Builds the words that are texted and spoken. Pure, so the wording is unit tested. */
object EmergencyMessage {
    fun mapLink(place: Place): String = "https://maps.google.com/?q=%.5f,%.5f".format(Locale.US, place.latitude, place.longitude)

    fun text(alert: EmergencyAlert, now: Long, includeMapLink: Boolean): String = buildString {
        val self = alert.aboutName == alert.senderName
        append("EMERGENCY ALERT from ${alert.senderName} via ${alert.appName}. ")
        append(if (self) "I may need help" else "${alert.aboutName} may need help")
        append(": ${alert.reason.trim().trimEnd('.')}. ")
        append(where(alert, now, includeMapLink))
    }.trim()

    /** The same content for a spoken call: no link, coordinates left out, short sentences. */
    fun spoken(alert: EmergencyAlert, now: Long): String = buildString {
        val self = alert.aboutName == alert.senderName
        append("This is an emergency alert from ${alert.senderName}. ")
        append(if (self) "They may need help. " else "${alert.aboutName} may need help. ")
        append("Reason: ${alert.reason.trim().trimEnd('.')}. ")
        append(if (alert.place == null) "Their location is not known. " else "Their location has been sent to you by text message where possible. ")
        append("Please try to reach them now.")
    }

    private fun where(alert: EmergencyAlert, now: Long, includeMapLink: Boolean): String {
        val place = alert.place ?: return "Location not available."
        val time = SimpleDateFormat("HH:mm", Locale.US).format(Date(place.at))
        val age = (now - place.at) / 60_000
        val fresh = if (age <= 1) "now" else "$age min ago"
        val accuracy = place.accuracyMeters?.let { ", within ${it.toInt()} m" }.orEmpty()
        val link = if (includeMapLink) mapLink(place) else "%.5f, %.5f".format(Locale.US, place.latitude, place.longitude)
        return "Last location ($time, $fresh$accuracy): $link"
    }
}
