package {{package}}.features.safety.consent

/** Values picked in the wizard for the Family consent feature. */
object ConsentConfig {
    /** Raise this when what the app monitors changes: everyone is asked to agree again. */
    const val POLICY_VERSION: Int = {{config.policyVersion}}
    const val TITLE: String = {{config.title}}
    const val INTRO: String = {{config.intro}}
    const val PRIVACY_URL: String = {{config.privacyPolicyUrl}}
    const val MIN_AGE_SELF_CONSENT: Int = {{config.selfConsentAge}}
    const val REVIEW_DAYS: Int = {{config.reviewDays}}
    const val ASK_LOCATION: Boolean = {{config.askLocation}}
    const val ASK_SPEED: Boolean = {{config.askSpeed}}
    const val ASK_MICROPHONE: Boolean = {{config.askMicrophone}}
    const val ASK_ALARM: Boolean = {{config.askAlarm}}
    const val ASK_EMERGENCY: Boolean = {{config.askEmergency}}
}
