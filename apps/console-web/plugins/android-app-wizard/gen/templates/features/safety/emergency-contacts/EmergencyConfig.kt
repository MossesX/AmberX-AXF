package {{package}}.features.safety.emergency

/** Values picked in the wizard for the Emergency contacts feature. */
object EmergencyConfig {
    /** "sms", "voice" or "both". */
    const val CHANNELS: String = {{config.channels}}
    /** "compose" opens the phone's messaging app with the text filled in; "direct" sends it straight away. */
    const val SMS_MODE: String = {{config.smsMode}}
    /** Your server that places the voice calls. Empty turns voice messages off. */
    const val VOICE_GATEWAY_URL: String = {{config.voiceGatewayUrl}}
    const val MAX_CONTACTS: Int = {{config.maxContacts}}
    const val REASONS: String = {{config.reasons}}
    const val INCLUDE_MAP_LINK: Boolean = {{config.includeMapLink}}
    const val COUNTDOWN_SECONDS: Int = {{config.countdownSeconds}}
    const val MAX_VOICE_SECONDS: Int = {{config.maxVoiceSeconds}}

    val reasons: List<String> get() = REASONS.split(',').map { it.trim() }.filter { it.isNotEmpty() }
    val smsEnabled: Boolean get() = CHANNELS != "voice"
    val voiceEnabled: Boolean get() = CHANNELS != "sms" && VOICE_GATEWAY_URL.startsWith("https://")
}
