package {{package}}.location.map

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import ai.amberx.axf.ui.theme.Axf
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.model.BitmapDescriptorFactory
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.LatLng
import com.google.maps.android.compose.CameraMoveStartedReason
import com.google.maps.android.compose.Circle
import com.google.maps.android.compose.GoogleMap
import com.google.maps.android.compose.MapUiSettings
import com.google.maps.android.compose.Marker
import com.google.maps.android.compose.Polyline
import com.google.maps.android.compose.rememberCameraPositionState
import com.google.maps.android.compose.rememberMarkerState
import {{package}}.location.LocationFix

/**
 * Live map, Google Maps back end (maps-compose). The API key is read at build time from local.properties
 * (MAPS_API_KEY) into the manifest; it is never in the source.
 *
 * Same signature as the OpenStreetMap back end, so screens do not care which one was generated.
 */
@Composable
fun LiveMap(
    markers: List<MapMarker>,
    trail: List<LocationFix>,
    follow: MapMarker?,
    camera: MapCamera?,
    onUserMoved: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Axf.colors
    val space = Axf.space
    val trailPx = with(LocalDensity.current) { (space.borderWidth * 3).toPx() }
    val ringPx = with(LocalDensity.current) { (space.borderWidth * 2).toPx() }
    val cameraState = rememberCameraPositionState {
        position = CameraPosition.fromLatLngZoom(LatLng(0.0, 0.0), 2f)
    }

    val latestOnUserMoved by rememberUpdatedState(onUserMoved)
    LaunchedEffect(cameraState.isMoving) {
        if (cameraState.isMoving && cameraState.cameraMoveStartedReason == CameraMoveStartedReason.GESTURE) latestOnUserMoved()
    }
    LaunchedEffect(follow?.lat, follow?.lng) {
        follow ?: return@LaunchedEffect
        val zoom = if (cameraState.position.zoom < 4f) MapConfig.DEFAULT_ZOOM.toFloat() else cameraState.position.zoom
        cameraState.animate(CameraUpdateFactory.newLatLngZoom(LatLng(follow.lat, follow.lng), zoom))
    }
    LaunchedEffect(camera) {
        camera ?: return@LaunchedEffect
        cameraState.animate(CameraUpdateFactory.newLatLngZoom(LatLng(camera.lat, camera.lng), camera.zoom.toFloat()), 600)
    }

    GoogleMap(
        modifier = modifier,
        cameraPositionState = cameraState,
        uiSettings = MapUiSettings(zoomControlsEnabled = false, myLocationButtonEnabled = false, mapToolbarEnabled = false),
    ) {
        if (trail.size > 1) {
            Polyline(points = trail.map { LatLng(it.lat, it.lng) }, color = colors.accent, width = trailPx)
        }
        markers.forEach { m -> key(m.id) {
            val position = LatLng(m.lat, m.lng)
            val markerState = rememberMarkerState(position = position)
            markerState.position = position
            if (m.isMe && m.accuracyM != null && m.accuracyM > 0f) {
                Circle(
                    center = position,
                    radius = m.accuracyM.toDouble(),
                    fillColor = colors.accentSoft.copy(alpha = 0.35f),
                    strokeColor = colors.accent.copy(alpha = 0.6f),
                    strokeWidth = ringPx,
                )
            }
            Marker(
                state = markerState,
                title = m.label,
                snippet = m.detail,
                alpha = if (m.stale) 0.5f else 1f,
                icon = BitmapDescriptorFactory.defaultMarker(hueOf(if (m.isMe) colors.accent else if (m.stale) colors.muted else colors.info)),
            )
        } }
    }
}

/** Google's default marker takes a hue (0-360); derive it from the theme colour so markers follow the app's theme. */
private fun hueOf(color: Color): Float {
    val hsv = FloatArray(3)
    android.graphics.Color.RGBToHSV((color.red * 255).toInt(), (color.green * 255).toInt(), (color.blue * 255).toInt(), hsv)
    return hsv[0]
}
