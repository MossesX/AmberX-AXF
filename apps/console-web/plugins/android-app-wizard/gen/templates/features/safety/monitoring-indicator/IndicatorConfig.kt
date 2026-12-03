package {{package}}.features.safety.indicator

/** Values picked in the wizard for the Monitoring indicator feature. */
object IndicatorConfig {
    const val TITLE: String = {{config.title}}
    const val SHOW_WHO: Boolean = {{config.showWho}}
    const val BANNER_IN_APP: Boolean = {{config.bannerInApp}}
    const val STATUS_BAR_CHIP: Boolean = {{config.liveChip}}
}
