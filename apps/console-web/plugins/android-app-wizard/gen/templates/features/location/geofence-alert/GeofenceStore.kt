package {{package}}.location.geofence

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import java.util.UUID

private val Context.placesStore: DataStore<Preferences> by preferencesDataStore(name = "places")

/** The user's places and the recent arrival/departure history, stored on the phone only. */
class GeofenceStore(context: Context) {
    private val store = context.applicationContext.placesStore
    private val json = Json { ignoreUnknownKeys = true }
    private val fenceList = ListSerializer(Geofence.serializer())
    private val eventList = ListSerializer(GeofenceEvent.serializer())

    val places: Flow<List<Geofence>> = store.data.map { decode(it[PLACES], fenceList) }
    val events: Flow<List<GeofenceEvent>> = store.data.map { decode(it[EVENTS], eventList) }

    /** Adds a place; returns false when the limit from the wizard is reached. */
    suspend fun add(name: String, lat: Double, lng: Double, radiusM: Double): Boolean {
        var added = false
        store.edit { p ->
            val list = decode(p[PLACES], fenceList)
            if (list.size >= GeofenceConfig.MAX_PLACES) return@edit
            val place = Geofence(UUID.randomUUID().toString(), name.trim().ifEmpty { "Place ${list.size + 1}" }, lat, lng, radiusM, System.currentTimeMillis())
            p[PLACES] = json.encodeToString(fenceList, list + place)
            added = true
        }
        return added
    }

    suspend fun remove(id: String) {
        store.edit { p -> p[PLACES] = json.encodeToString(fenceList, decode(p[PLACES], fenceList).filterNot { it.id == id }) }
    }

    /** Keeps the newest [HISTORY] events. */
    suspend fun record(events: List<GeofenceEvent>) {
        if (events.isEmpty()) return
        store.edit { p -> p[EVENTS] = json.encodeToString(eventList, (events.reversed() + decode(p[EVENTS], eventList)).take(HISTORY)) }
    }

    suspend fun clearHistory() {
        store.edit { it.remove(EVENTS) }
    }

    private fun <T> decode(raw: String?, s: kotlinx.serialization.KSerializer<List<T>>): List<T> =
        raw?.let { runCatching { json.decodeFromString(s, it) }.getOrNull() } ?: emptyList()

    private companion object {
        val PLACES = stringPreferencesKey("places")
        val EVENTS = stringPreferencesKey("events")
        const val HISTORY = 50
    }
}
