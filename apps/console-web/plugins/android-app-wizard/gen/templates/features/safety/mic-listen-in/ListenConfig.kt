package {{package}}.features.safety.listen

/** Values picked in the wizard for the Listen in feature. */
object ListenConfig {
    /** "ask": the child taps Allow each time. "auto": starts by itself while the app is open, asks otherwise. */
    const val START_MODE: String = {{config.startMode}}
    const val MAX_MINUTES: Int = {{config.maxMinutes}}
    const val CHILD_CAN_STOP: Boolean = {{config.childCanStop}}
    const val START_TONE: Boolean = {{config.startTone}}
    const val REQUEST_TIMEOUT_SECONDS: Int = {{config.requestTimeoutSeconds}}
    const val SAMPLE_RATE: Int = {{config.sampleRate}}
}
