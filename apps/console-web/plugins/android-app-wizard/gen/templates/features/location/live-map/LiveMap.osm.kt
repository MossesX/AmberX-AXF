package {{package}}.location.map

import android.annotation.SuppressLint
import android.graphics.drawable.GradientDrawable
import android.view.MotionEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import ai.amberx.axf.ui.theme.Axf
import org.osmdroid.config.Configuration
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.CustomZoomButtonsController
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.CopyrightOverlay
import org.osmdroid.views.overlay.Marker
import org.osmdroid.views.overlay.Polygon
import org.osmdroid.views.overlay.Polyline
import {{package}}.location.LocationFix

/**
 * Live map, OpenStreetMap back end (osmdroid). No account or key. The "© OpenStreetMap contributors" credit stays
 * visible, as the tile licence requires.
 *
 * Same signature as the Google back end, so screens do not care which one was generated.
 */
@SuppressLint("ClickableViewAccessibility")
@Composable
fun LiveMap(
    markers: List<MapMarker>,
    trail: List<LocationFix>,
    follow: MapMarker?,
    camera: MapCamera?,
    onUserMoved: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val colors = Axf.colors
    val space = Axf.space
    val meColor = colors.accent.toArgb()
    val otherColor = colors.info.toArgb()
    val staleColor = colors.muted.toArgb()
    val ringStroke = colors.accent.copy(alpha = 0.6f).toArgb()
    val ringFill = colors.accentSoft.copy(alpha = 0.35f).toArgb()
    val outline = colors.surface.toArgb()
    val dotPx = with(density) { space.iconSize.roundToPx() }
    val strokePx = with(density) { (space.borderWidth * 2).roundToPx() }
    val trailPx = with(density) { (space.borderWidth * 3).toPx() }

    val latestOnUserMoved by rememberUpdatedState(onUserMoved)
    val map = remember {
        Configuration.getInstance().userAgentValue = MapConfig.OSM_USER_AGENT
        MapView(context).apply {
            setTileSource(TileSourceFactory.MAPNIK)
            setMultiTouchControls(true)
            zoomController.setVisibility(CustomZoomButtonsController.Visibility.NEVER)
            isTilesScaledToDpi = true
            controller.setZoom(MapConfig.DEFAULT_ZOOM)
            setOnTouchListener { _, e -> if (e.action == MotionEvent.ACTION_MOVE) latestOnUserMoved(); false }
        }
    }

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, map) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> map.onResume()
                Lifecycle.Event.ON_PAUSE -> map.onPause()
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); map.onDetach() }
    }

    LaunchedEffect(follow?.lat, follow?.lng) {
        follow?.let { map.controller.animateTo(GeoPoint(it.lat, it.lng)) }
    }
    LaunchedEffect(camera) {
        camera?.let { map.controller.animateTo(GeoPoint(it.lat, it.lng), it.zoom, 600L) }
    }

    fun dot(fill: Int): GradientDrawable = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(fill)
        setStroke(strokePx, outline)
        setSize(dotPx, dotPx)
    }

    AndroidView(
        factory = { map },
        modifier = modifier,
        update = { view ->
            view.overlays.clear()
            if (trail.size > 1) {
                view.overlays.add(Polyline(view).apply {
                    setPoints(trail.map { GeoPoint(it.lat, it.lng) })
                    outlinePaint.color = meColor
                    outlinePaint.strokeWidth = trailPx
                    isGeodesic = false
                })
            }
            markers.forEach { m ->
                val point = GeoPoint(m.lat, m.lng)
                if (m.isMe && m.accuracyM != null && m.accuracyM > 0f) {
                    view.overlays.add(Polygon(view).apply {
                        points = Polygon.pointsAsCircle(point, m.accuracyM.toDouble())
                        fillPaint.color = ringFill
                        outlinePaint.color = ringStroke
                        outlinePaint.strokeWidth = strokePx.toFloat()
                        setOnClickListener { _, _, _ -> false }
                    })
                }
                view.overlays.add(Marker(view).apply {
                    position = point
                    title = m.label
                    snippet = m.detail
                    icon = dot(if (m.isMe) meColor else if (m.stale) staleColor else otherColor)
                    setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_CENTER)
                })
            }
            view.overlays.add(CopyrightOverlay(context))
            view.invalidate()
        },
    )
}
