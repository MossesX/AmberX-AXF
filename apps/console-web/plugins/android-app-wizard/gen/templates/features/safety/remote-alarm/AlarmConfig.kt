package {{package}}.features.safety.alarm

/** Values picked in the wizard for the Remote alarm feature. */
object AlarmConfig {
    const val RING_SECONDS: Int = {{config.ringSeconds}}
    const val FULL_VOLUME: Boolean = {{config.fullVolume}}
    const val VIBRATE: Boolean = {{config.vibrate}}
    /** Also play on the media stream, which is what a connected car or Bluetooth speaker plays. */
    const val PLAY_IN_CAR: Boolean = {{config.playInCar}}
    /** Needs Play approval for the full-screen intent permission; off shows a normal high-priority notification. */
    const val FULL_SCREEN: Boolean = {{config.fullScreen}}
    const val DEFAULT_MESSAGE: String = {{config.defaultMessage}}
    const val COOLDOWN_SECONDS: Int = {{config.cooldownSeconds}}
}
