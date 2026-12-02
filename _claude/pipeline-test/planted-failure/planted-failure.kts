// PLANTED FAILURE for big-pipeline-test-every-gate-constraint: the lander should hand this to Fable as its own fix PR
// Deliberate, do not fix in the build itself. This file is not part of any Gradle build; nothing compiles or runs it.
// Failing check: "Build engine sweep (Node)", step "Plugin lifecycle" (node framework/cli/plugin-lifecycle.mjs check gate):
// a line here named a plugin folder from outside the plugin, which the stale-reference scan refuses.
// Fixed by the lander fix session: the offending `val plantedFailure` line was deleted.
