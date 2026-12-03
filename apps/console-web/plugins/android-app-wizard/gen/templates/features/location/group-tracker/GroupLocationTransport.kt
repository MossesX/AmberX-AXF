package {{package}}.location.group

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/**
 * How member locations travel between phones. The group tracker only knows this interface; the transport comes from
 * another feature:
 *
 * - with Push relay picked, the generated app binds the relay's group channel here (and with End-to-end encryption,
 *   the payload is sealed for the group before it leaves the phone, so the relay never sees a location);
 * - with neither, [LocalOnlyTransport] keeps the group map working for this phone alone, so the app still builds and runs.
 *
 * Bind it once at start-up: `GroupLocations.transport = …`.
 */
interface GroupLocationTransport {
    /** This phone's member id and display name in the group. */
    val selfId: String
    val selfName: String

    /** Sends this member's location to the group. Throws on failure; the caller retries on the next fix. */
    suspend fun publish(location: MemberLocation)

    /** Locations from the other members as they arrive (never this member's own). */
    fun incoming(): Flow<MemberLocation>
}

/** No network: only this phone appears on the group map. The default until a real transport is bound. */
class LocalOnlyTransport(
    override val selfId: String = "me",
    override val selfName: String = "You",
) : GroupLocationTransport {
    private val nothing = MutableSharedFlow<MemberLocation>()
    override suspend fun publish(location: MemberLocation) = Unit
    override fun incoming(): Flow<MemberLocation> = nothing.asSharedFlow()
}
