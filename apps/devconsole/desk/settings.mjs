/* ------------------------------------------------------------------ the Settings place: every app and plugin, with the way to its page */

function drawPlace(screen, commands) {
  const rows = screen.rows.map((r) => el('div', 'fx-row fx-row--between', { role: 'listitem', 'data-axf-row': r.id },
    el('span', 'fx-row', {}, art(r.icon ?? DEFAULT_ICON, r.kind === 'Desktop' ? 'system' : toneOf(r.id)),
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-switchrow__label', {}, r.label), el('span', 'fx-switchrow__hint', {}, `${r.where}. ${r.words}${/[.!?]$/.test(r.words) ? '' : '.'}`))),
    settingsAction(r.open, commands, 'fx-btn')));
  // Appearance first, by itself in a box with a divider under it: the desktop's skin and side, nothing of any app
  const look = screen.appearance;
  // axf-asset: settings-page:amberx.app-settings
  const appearance = look ? [el('section', 'fx-card', { 'aria-label': look.label, 'data-axf-target': look.address, 'data-axf-settings-section': 'appearance', 'data-axf-place-appearance': '' },
    el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, look.label)),
    el('div', 'fx-card__body fx-stack', {},
      el('p', 'fx-text fx-text--sm fx-muted', {}, look.locked ?? look.hint),
      drawSelect(look.skin, commands),
      drawSegmented(look.side, commands),
      // More skins: the Skin Manager, where every skin is a picture to try on
      ...(look.more ? [el('div', 'fx-row', {}, settingsAction(look.more, commands, 'fx-btn'))] : []),
      // Polish (polish-panel@1): calm to loud, motion, glow, sounds and a live preview, the person's own
      ...(look.polish ? [drawPolish(look.polish, commands)] : []))),
  el('hr', 'fx-divider', { 'aria-hidden': 'true' })] : [];
  return [el('div', 'fx-stack fx-stack--lg', { 'data-axf-target': screen.address, 'data-axf-settings-place': '' },
    el('div', 'fx-row fx-row--between', {},
      el('h2', 'fx-heading fx-heading--3', {}, screen.label),
      actionButton(screen.close, commands, 'fx-btn fx-btn--primary', {}, ...parts(icon('home'), words(screen.close.label)))),
    el('p', 'fx-text fx-muted', {}, screen.hint),
    ...(screen.search ? [drawPlaceSearch(screen, commands)] : []),
    ...appearance,
    ...(screen.search?.none ? [stateBlock('empty', 'Nothing found', screen.search.none, [settingsAction(screen.search.clear, commands, 'fx-btn fx-btn--primary')], { address: `${screen.address}/part:nothing-found` })] : []),
    ...(rows.length || screen.empty ? [el('section', 'fx-card', { 'aria-label': 'Every settings page' },
      el('div', 'fx-card__body fx-stack', { role: 'list', 'aria-label': 'Desktop, apps and plugins' }, ...rows, ...(screen.empty ? [el('p', 'fx-empty', {}, screen.empty)] : [])))] : []))];
}

/* ------------------------------------------------------------------ Polish, in the Appearance box (polish-panel@1) */

/** The phone or the computer asks for less motion (watched live by the motion pieces; the panel only says so). */
const lessMotionAsked = window.matchMedia('(prefers-reduced-motion: reduce)');
/** A phone that can buzz: the buzz row is shown only there. */
const canBuzz = () => typeof navigator.vibrate === 'function' && window.matchMedia('(pointer: coarse)').matches;

/**
 * A scale from one end to the other (calm to loud, the volume): its named steps as the framework's segmented
 * control, the one nearest the value on, each a press of the row's own command with that value. `onHover` hears the
 * step under the pointer or the focus (the preview shows it before it is picked) and `null` when it leaves.
 */
function drawSteps(item, commands, onHover = null) {
  const field = drawSegmented({ label: item.label, address: item.address, hint: item.hint, locked: item.locked, options: item.steps }, commands);
  if (onHover) {
    for (const b of field.querySelectorAll('.fx-seg__opt')) {
      const step = item.steps.find((x) => x.address === b.getAttribute('data-axf-target'));
      if (!step) continue;
      b.addEventListener('pointerenter', () => onHover(step.value));
      b.addEventListener('focus', () => onHover(step.value));
      b.addEventListener('pointerleave', () => onHover(null));
      b.addEventListener('blur', () => onHover(null));
    }
  }
  return field;
}

/** A row of the Polish section, by its kind, with the settings interface's own controls. */
function drawPolishRow(item, commands, onHover) {
  if (item.device === 'can-buzz' && !canBuzz()) return null;
  return item.kind === 'range' ? drawSteps(item, commands, onHover) : drawSetting(item, commands);
}

/**
 * The live preview: a small card and button wearing the person's level and switches (the library's depth, glow and
 * press pieces on the skin's own tokens, put on the frame by the library's `wearPolish`). It shows the step under the
 * pointer before it is picked, and what is saved again when the pointer leaves.
 */
function drawPolishPreview(p, commands) {
  const less = lessMotionAsked.matches;
  // axf-asset: settings-page:amberx.app-settings#polish.preview
  const frame = el('div', 'fx-row fx-row--wrap', { role: 'group', 'aria-label': p.label, 'data-axf-target': p.address });
  const wear = (attrs, vars) => {
    wearPolish(frame, { attrs, vars });
    if (less) frame.setAttribute('data-fx-motion', 'reduced');
  };
  wear(p.attrs, p.vars);
  const said = less ? p.says.replace('Things move.', 'Moves are short fades.') : p.says;
  const says = el('p', 'fx-text fx-text--sm fx-muted', { role: 'status', 'aria-live': 'polite' }, said);
  frame.append(
    el('div', p.card.className, {}, el('div', 'fx-card__body fx-stack fx-stack--sm', {}, el('span', 'fx-text fx-text--strong', {}, p.card.title), el('span', 'fx-text fx-text--sm', {}, p.card.text))),
    settingsAction(p.button.action, commands, p.button.className));
  const show = (value) => {
    const stop = value === null ? null : p.stops.find((x) => Math.abs(x.value - value) < 1e-6);
    if (!stop) { wear(p.attrs, p.vars); says.textContent = said; return; }
    wear({ 'data-fx-polish-level': stop.level }, stop.vars);
    const word = stop.level.charAt(0).toUpperCase() + stop.level.slice(1);
    says.textContent = said.replace(/^[^.]+\./, `${word}.`);
  };
  return { node: el('div', 'fx-stack fx-stack--sm', {}, el('div', 'fx-heading fx-heading--4 fx-text--strong', { role: 'heading', 'aria-level': '5' }, p.label), frame, says), show };
}

/**
 * Polish in the Appearance box: the slider from calm to loud, Motion (with its one line while the device asks for
 * less motion), Glow, the live preview, then Sounds: the one switch for all, the volume, each kind, quiet hours and
 * the buzz (only on a phone that can), and Reset. Every row runs its own command (`amberx.polish.*`), the same as by voice.
 */
function drawPolish(panel, commands) {
  const preview = drawPolishPreview(panel.preview, commands);
  const look = panel.look.map((item) => {
    const node = drawPolishRow(item, commands, item.key === 'polish.level' ? preview.show : null);
    const lm = panel.lessMotion;
    if (item.key !== 'polish.motion' || !node || !(lm.shown === true || (lm.shown === null && lessMotionAsked.matches))) return node;
    return el('div', 'fx-stack fx-stack--sm', {}, node, el('p', 'fx-text fx-text--sm fx-muted', { role: 'status', 'data-axf-target': lm.address }, lm.text));
  }).filter(Boolean);
  // axf-asset: settings-page:amberx.app-settings#polish.section
  return el('section', 'fx-stack', { 'aria-label': panel.label, 'data-axf-target': panel.address, 'data-axf-settings-section': 'polish' },
    el('hr', 'fx-divider', { 'aria-hidden': 'true' }),
    el('h4', 'fx-heading fx-heading--4', {}, panel.label),
    el('p', 'fx-text fx-text--sm fx-muted', {}, panel.hint),
    ...look,
    preview.node,
    el('div', 'fx-heading fx-heading--4 fx-text--strong', { role: 'heading', 'aria-level': '5' }, 'Sounds'),
    ...panel.sounds.map((item) => drawPolishRow(item, commands, null)).filter(Boolean),
    el('div', 'fx-row', {}, settingsAction(panel.reset, commands, 'fx-btn')));
}

/** The search of the Settings place: what is typed hides every row, and Appearance, that does not have it, a moment after the last key. */
let placeSearchTimer = 0;
function drawPlaceSearch(screen, commands) {
  const s = screen.search;
  const command = commands.get(s.find.command);
  const input = el('input', 'fx-input', { type: 'search', placeholder: s.placeholder, 'aria-label': `${s.placeholder}: every settings page`, 'data-axf-target': s.address, 'data-axf-command': command?.id, autocomplete: 'off', enterkeyhint: 'search' });
  input.value = typedSettings.get(s.address) ?? s.text;
  input.disabled = !command;
  const send = () => {
    clearTimeout(placeSearchTimer);
    const text = input.value;
    whenFree(() => { void run(s.find.command, { ...s.find.args, text }, true).finally(() => { if (typedSettings.get(s.address) === text) typedSettings.delete(s.address); }); });
  };
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => { e.stopPropagation(); typedSettings.set(s.address, input.value); clearTimeout(placeSearchTimer); placeSearchTimer = setTimeout(send, 200); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
  return el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': 'Search every settings page', 'data-axf-toolbar': 'settings-place-search', 'data-axf-target': `${screen.address}/toolbar:search` }, el('div', 'fx-grow', {}, input));
}

/* ------------------------------------------------------------------ a settings page in a dialog over what is open */

/**
 * Every settings page on the desktop (an app's, a plugin's, the desktop's own) opens in a dialog over whatever is
 * open, never in the main area of a window; on a phone it fills the screen. Closing it with something typed and not
 * saved asks first: the first press says so and arms, the second drops it and closes.
 */
let settingsDialogShown = '';
function settingsDialog(screen, commands, body) {
  const close = screen.close;
  const closeAt = close.address;
  const pending = () => [...typedSettings.keys()].filter((k) => k.startsWith(`${screen.address}/`) && !k.endsWith('/setting:search'));
  const shut = () => {
    const left = pending();
    if (left.length && armed !== closeAt) {
      armed = closeAt;
      clearTimeout(disarm);
      disarm = setTimeout(() => { if (armed === closeAt) { armed = ''; paint(); } }, 4000);
      paint();
      return;
    }
    for (const k of left) typedSettings.delete(k);
    armed = '';
    if (commands.get(close.command)) void run(close.command, close.args ?? {});
  };
  const waiting = armed === closeAt;
  const x = el('button', `fx-btn fx-btn--ghost${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': closeAt, 'data-axf-command': close.command, 'aria-pressed': String(waiting), title: waiting ? 'Close again to drop what is not saved' : close.hint ?? close.label }, words(waiting ? 'Close anyway?' : close.label));
  // a press on Back (or beside the dialog) does not take the keyboard from a field with something typed in it: leaving
  // the field would save it, and closing is what is asked about first
  const keepTyping = (e) => { if (pending().length) e.preventDefault(); };
  x.addEventListener('pointerdown', keepTyping);
  x.addEventListener('mousedown', keepTyping);
  x.addEventListener('click', (e) => { e.stopPropagation(); shut(); });
  // axf-asset: dialog:amberx.settings-dialog
  const box = el('div', 'fx-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': screen.label, 'data-axf-settings-dialog': screen.app, 'data-fx-dialog-size': 'wide', 'data-axf-asset': 'dialog:amberx.settings-dialog' },
    el('div', 'fx-dialog__head', {}, el('h2', 'fx-heading', {}, screen.label), x),
    // asked in the dialog itself, under its head, where nothing covers the Back it is about
    ...(waiting ? [el('div', 'fx-note is-warning', { role: 'alert', 'data-axf-target': `${screen.address}/part:unsaved` }, el('div', 'fx-note__body', {}, el('p', 'fx-text', {}, 'A change is typed and not saved yet. Press Enter in its field to save it, or press Close anyway to drop it.')))] : []),
    el('div', 'fx-dialog__body', {}, body));
  const back = el('div', 'fx-backdrop', { 'data-axf-settings-dialog-of': screen.app });
  back.append(box);
  // a settings page is a dialog: it grows from what was tapped, once, and shrinks back to it (lib-polish)
  deskPolish.dialog(box, `settings:${screen.address}`, { backdrop: back });
  back.addEventListener('pointerdown', (e) => { if (e.target === back) keepTyping(e); });
  back.addEventListener('mousedown', (e) => { if (e.target === back) keepTyping(e); });
  back.addEventListener('click', (e) => { if (e.target === back) { e.stopPropagation(); shut(); } });
  box.addEventListener('click', (e) => e.stopPropagation());
  box.addEventListener('contextmenu', (e) => e.stopPropagation());
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ctxMenu && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); shut(); return; }
    if (e.key !== 'Tab') return;
    // the keyboard stays inside the dialog while it is open
    const all = [...box.querySelectorAll('button, input, select, textarea, a[href]')].filter((n) => !n.disabled && !n.hidden);
    if (!all.length) return;
    const first = all[0]; const last = all[all.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  // a dialog that just opened takes the keyboard, once: its search, else its close. On a touch screen its close: a
  // dialog never brings the on-screen keyboard up by itself, the search is pressed for it
  if (settingsDialogShown !== screen.address) {
    settingsDialogShown = screen.address;
    if (!focusNext) focusNext = (touchScreen() ? null : screen.search?.address) ?? closeAt;
  }
  return back;
}

