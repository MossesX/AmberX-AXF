/* ------------------------------------------------------------------ what is said back */

function toast(message, tone = 'danger', action = null) {
  const note = el('div', `fx-toast fx-toast--${tone}`, { role: tone === 'danger' ? 'alert' : 'status' }, el('div', 'fx-toast__text', {}, el('span', 'fx-text', {}, message)));
  // one press beside what was said (Undo): it runs once and the note goes; a note with a press stays a little longer
  if (action) {
    const b = el('button', 'fx-btn fx-toast__act', { type: 'button', 'data-axf-target': action.address, 'data-axf-command': action.command, title: action.title ?? action.label }, words(action.label));
    b.addEventListener('click', (e) => { e.stopPropagation(); note.remove(); action.press(); });
    note.append(b);
  }
  $('amberx-toasts').append(note);
  setTimeout(() => note.remove(), action ? 10000 : 6000);
  noticeSignal();
}

/**
 * Tell the polish library's sounds a notice came in (polish@1 signals: `axf-polish-signal`). It answers something he
 * just did while a press of his is on its way (or right after a tap or a key); anything else is a live update he did
 * not cause, and that plays nothing. A page without the library hears nothing and nothing breaks.
 */
function noticeSignal() {
  try {
    const userCaused = (busy && !busyQuiet) || navigator.userActivation?.isActive === true;
    document.dispatchEvent(new CustomEvent('axf-polish-signal', { detail: { kind: 'notice', userCaused } }));
  } catch { /* no sound is never a broken page */ }
}

/* ------------------------------------------------------------------ commands */

let busy = false;
/**
 * Whether the command on its way is the page's own housekeeping (fitting the windows, the list of a link, a search
 * being typed), and the press made meanwhile. A press never loses to housekeeping: it runs right after it. A press
 * made while another press is on its way is still dropped, so a double tap never does a thing twice.
 */
let busyQuiet = false;
let pressNext = null;

/**
 * Run one of the shell's commands, then draw what the shell says now. `quiet` = the page's own housekeeping: no toast.
 * `say` = what the shell said back is shown too (a specimen of the skin preview: its press is only seen and heard).
 */
async function run(command, args = {}, quiet = false, say = false, after = null) {
  if (busy) { if (busyQuiet && !quiet) pressNext = [command, args, say, after]; return; }
  busy = true;
  busyQuiet = quiet;
  if (!quiet) { openMenu = ''; armed = ''; rowMenu = null; ctxMenu = null; }
  $('amberx-view').setAttribute('aria-busy', 'true');
  const fill = quiet ? null : fills(command, args);
  clearTimeout(loadTimer);
  if (fill) loadTimer = setTimeout(() => { focusAfterLoad = document.activeElement?.getAttribute?.('data-axf-target') ?? ''; loading = fill; paint(); }, loadAfterMs());
  try {
    // what was typed into a rule and not sent yet goes first: no press ever leaves typed words behind
    const typed = await flushEdit();
    const r = command === EDIT_FLUSH || (typed.away && !typed.ok) ? typed : await ask('api/shell/run', { command, args });
    // a command the shell never got is not sent again by itself: it is said, and the press is the person's to repeat
    if (!r.ok && !quiet) toast(r.away ? 'The shell did not answer, so that was not done. Try it again in a moment.' : r.message || 'That did not work.');
    // a change that can be taken back says so with its Undo (`r.undo`, a command of the same app), whoever pressed;
    // one that is asked about first (`r.asked`) says nothing here: the question is on the screen
    // (a list that was only asked for carries the Undo of its tools: that is no change, and says nothing here)
    else if (r.ok && typeof r.said === 'string' && !r.asked && (say || (r.undo && !fill))) {
      const undo = r.undo && typeof r.undo.command === 'string' ? `${command.split('.')[0]}.${r.undo.command}` : '';
      toast(r.undo ? r.said.replace(/ Say "undo[^"]*" to [a-z ]+\.$/, '') : r.said, 'success', undo ? { label: r.undo.label ?? 'Undo', title: 'Take this change back', command: undo, address: `view:${command.split('.')[0]}/button:toast-undo`, press: () => { void run(undo, r.undo.args ?? {}, false, true); } } : null);
    }
    // an answer that hands over words to copy (`copy`) puts them on the clipboard: the press was the person's own
    // an answer that hands over a file (`file`, `name`) is saved by the browser; one that names a page (`openUrl`) opens it,
    // one that asks to listen, to be read aloud or for the keyboard gets that (amberx-answer@1, desk/answer.mjs), once
    if (r.ok && r.file && typeof r.file === 'object' && typeof r.name === 'string' && !quiet) downloadFile(r);
    if (!quiet) honourAnswer(r, command);
    // a leave of the desktop (desktop-leave@1): the AXF Console app puts it away; a plain browser has nothing to leave to
    if (r.ok && r.leave && typeof r.leave === 'object' && !quiet) { leaveSeen = Math.max(leaveSeen, Number(r.leave.n) || 0); leaveDesktop(); }
    if (r.ok && typeof r.copy === 'string' && r.copy) { try { await navigator.clipboard.writeText(r.copy); } catch { toast('This browser did not let the page copy that. The words are in the answer.', 'warning'); } }
    // what the press itself wants done once the shell took it (the words typed into a form are let go)
    if (r.ok && after) { try { after(r); } catch { /* the press's own trouble */ } }
    // an answer that says where to look next (`focus`: "appearance" opens Settings at its Appearance) takes the keyboard there
    if (r.ok && typeof r.focus === 'string' && r.focus && !quiet) focusNext = r.focus;
    await draw();
    // a tip's Show me that is about one of the desktop's menus (desktop-tips@1): the menu opens, the card stays where it is
    if (r.ok && typeof r.tipsMenu === 'string' && !quiet) openTipMenu(r.tipsMenu);
    return r;
  } finally {
    busy = false;
    $('amberx-view').removeAttribute('aria-busy');
    if (endLoading()) paint();
    if (pressNext) { const [c, a, s, f] = pressNext; pressNext = null; void run(c, a, false, s, f); }
  }
}

/**
 * A button that runs a registered command. `o.address` is where console-control@1 reaches this very button (else the
 * command's own address); a command the shell does not have leaves the button there but disabled.
 */
function commandButton(command, args, className, o, ...children) {
  const b = el('button', className, { type: 'button', 'data-axf-target': o.address ?? command?.address, 'data-axf-command': command?.id, title: o.title ?? command?.label, 'aria-label': o.label, 'aria-pressed': o.pressed === undefined ? undefined : String(o.pressed) }, ...children);
  // `o.inert`: drawn as it is, but a press is not its own (edit mode: a tap on it picks it as a piece instead)
  if (o.inert) return b;
  // a press shows at once where it was made (the answer draws everything again, so the mark goes by itself)
  if (command) b.addEventListener('click', (e) => { e.stopPropagation(); if (!busy || busyQuiet) { b.setAttribute('data-axf-waiting', ''); b.closest?.('[data-axf-row]')?.setAttribute('data-axf-waiting', ''); } void run(command.id, args); });
  else b.disabled = true;
  return b;
}
const words = (text, className = 'fx-text') => el('span', className, {}, text);

