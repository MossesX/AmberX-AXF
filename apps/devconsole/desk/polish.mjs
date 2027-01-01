/* ------------------------------------------------------------------ the polish library on every control */

/**
 * After every draw (polish@1, the framework's polish library, `/polish.mjs`): buttons, icons, switches and tabs get
 * their lift and glow, toolbars their layer, headers and dividers their accent, text on an accent or status colour the
 * colour that reads on it; and what changed since the last draw moves once: a page beside a nav slides the way he
 * went, a section he opened opens to its real height, a changed number ticks, a changed status pulses, done, failed
 * and waiting each have their own move, a flipped switch springs and sounds. A live update he did not cause moves what
 * changed but plays no sound (`userCaused`: the draw answers his own press); what did not change never moves again.
 * The presses themselves are the library's own listeners, installed once when it loaded.
 */
function polishDraw() {
  try { sweepControls(document, { userCaused: (busy && !busyQuiet) || navigator.userActivation?.isActive === true }); } catch (e) { pageErrors.report('polish', e); }
}
