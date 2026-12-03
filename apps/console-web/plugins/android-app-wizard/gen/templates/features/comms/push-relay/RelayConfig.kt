package {{package}}.features.comms.relay

/** Values picked in the wizard for the Push relay feature. */
object RelayConfig {
    const val RELAY_URL: String = {{config.relayUrl}}
    const val MAX_GROUP_SIZE: Int = {{config.maxGroupSize}}
    const val RETENTION_DAYS: Int = {{config.retentionDays}}
    const val RECONNECT_MAX_SECONDS: Int = {{config.reconnectMaxSeconds}}
    const val NOTIFY_WHILE_CLOSED: Boolean = {{config.backgroundWake}}

    /** Release builds refuse a cleartext relay; ws:// is accepted for debug builds only. */
    fun validate(isDebug: Boolean) {
        require(RELAY_URL.startsWith("wss://") || (isDebug && RELAY_URL.startsWith("ws://"))) {
            "Relay URL must use wss:// in release builds"
        }
    }
}
