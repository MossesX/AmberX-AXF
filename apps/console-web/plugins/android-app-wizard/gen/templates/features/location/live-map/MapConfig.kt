package {{package}}.location.map

import android.content.Context
import {{package}}.location.LocationPreferences

/** Live map options picked in the wizard. Generated; change them in the wizard and regenerate. */
object MapConfig {
    const val PROVIDER: String = {{config.mapProvider}}
    const val OSM_USER_AGENT: String = {{config.osmUserAgent}}
    const val FOLLOW_ME: Boolean = {{config.followMe}}
    const val SHOW_TRAIL: Boolean = {{config.showTrail}}
    val DEFAULT_ZOOM: Double = ({{config.defaultZoom}}).toDouble()

    /** The user's own choices from Settings, falling back to the wizard defaults. */
    fun followMe(context: Context): Boolean = prefs(context).getBoolean("live-map.followMe", FOLLOW_ME)
    fun showTrail(context: Context): Boolean = prefs(context).getBoolean("live-map.showTrail", SHOW_TRAIL)

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(LocationPreferences.FILE, Context.MODE_PRIVATE)
}
