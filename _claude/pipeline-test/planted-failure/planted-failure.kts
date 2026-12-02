// PLANTED FAILURE for big-pipeline-test-every-gate-constraint: the lander should hand this to Fable as its own fix PR
// Deliberate, do not fix in the build itself. This file is not part of any Gradle build; nothing compiles or runs it.
// Failing check: "Build engine sweep (Node)", step "Plugin lifecycle" (node framework/cli/plugin-lifecycle.mjs check gate):
// the line below names a plugin's folder from outside the plugin, which the stale-reference scan refuses.
// The one-line fix: delete the next line (the `val plantedFailure = ...` line).
val plantedFailure = "apps/console-web/plugins/gate/"
