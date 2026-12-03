package {{package}}.location.map

import {{package}}.location.LocationFix

/**
 * One point on the live map. The map back ends (OpenStreetMap or Google) draw these; the group tracker adds one per
 * member. [stale] markers are drawn muted; [isMe] is drawn in the accent colour with its accuracy ring.
 */
data class MapMarker(
    val id: String,
    val label: String,
    val lat: Double,
    val lng: Double,
    val accuracyM: Float? = null,
    val detail: String? = null,
    val isMe: Boolean = false,
    val stale: Boolean = false,
)

fun LocationFix.toMeMarker(label: String = "You"): MapMarker =
    MapMarker(id = "me", label = label, lat = lat, lng = lng, accuracyM = accuracyM, isMe = true)

/** A camera target: centre and zoom (3 = continent, 16 = streets, 20 = building). */
data class MapCamera(val lat: Double, val lng: Double, val zoom: Double)

/** Smallest camera that shows all [markers], or null when there are none. Used by the group map's "Show everyone". */
fun cameraToFit(markers: List<MapMarker>, maxZoom: Double = 17.0): MapCamera? {
    if (markers.isEmpty()) return null
    val minLat = markers.minOf { it.lat }
    val maxLat = markers.maxOf { it.lat }
    val minLng = markers.minOf { it.lng }
    val maxLng = markers.maxOf { it.lng }
    val span = maxOf(maxLat - minLat, maxLng - minLng).coerceAtLeast(1e-6)
    // Each zoom level halves the visible span; 360 degrees fit at zoom 0. Leave a margin of one level.
    val zoom = (kotlin.math.ln(360.0 / span) / kotlin.math.ln(2.0) - 1.0).coerceIn(2.0, maxZoom)
    return MapCamera((minLat + maxLat) / 2, (minLng + maxLng) / 2, zoom)
}
