package {{package}}.features.safety.link

/** Values picked in the wizard for the Parent link feature. */
object ParentLinkConfig {
    const val PARENT_LABEL: String = {{config.parentLabel}}
    const val CHILD_LABEL: String = {{config.childLabel}}
    const val MAX_LINKS: Int = {{config.maxLinks}}
    const val CODE_MINUTES: Int = {{config.codeMinutes}}
    const val CHILD_CAN_UNLINK: Boolean = {{config.childCanUnlink}}
}
