/* ------------------------------------------------------------------ edit mode: tap a piece, change it there */

/** What the shell says of an app's screen as edited (amberx-edit@1): its layout, and which sections collapse. */
const editedOf = (view, app) => view.edit?.apps?.[app] ?? null;
/** The same, only while edit mode is on: then its pieces can be tapped. */
const editingOf = (view, app) => (view.edit?.on ? editedOf(view, app) : null);

/**
 * Make an element a piece that can be tapped in edit mode: a tap picks it (the shell's `amberx.edit.pick`), and the
 * edit bar then shows the changes that work on it. The framework's arrange outline marks what can be tapped and its
 * focus tint the piece picked; what is inside a piece is not pressed while editing.
 */
function asPiece(node, editing, pieceId, commands) {
  const pick = commands.get('amberx.edit.pick');
  if (!editing || !pieceId || !pick || !editing.pieces.some((p) => p.id === pieceId)) return node;
  node.classList.add('fx-arrange__item');
  node.setAttribute('data-axf-piece', pieceId);
  node.setAttribute('data-axf-command', pick.id);
  if (!['BUTTON', 'INPUT'].includes(node.tagName)) { node.setAttribute('role', 'button'); node.setAttribute('tabindex', '0'); }
  if (editing.picked === pieceId) { node.classList.add('fx-control-focus'); node.setAttribute('aria-current', 'true'); }
  const go = (e) => { e.preventDefault(); e.stopPropagation(); void run(pick.id, { app: editing.app, piece: pieceId }); };
  node.addEventListener('click', go);
  node.addEventListener('keydown', (e) => { if (e.target === node && (e.key === 'Enter' || e.key === ' ')) go(e); });
  return node;
}

/**
 * The edit bar of the app in this window: what is picked, a button per change that works on it, a Show for every
 * hidden piece, Reset every edit and Done. Every button is one of the shell's commands.
 */
function drawEditBar(w, editing, commands, changes) {
  const bar = editing.bar;
  const group = (label, ...nodes) => el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': label }, ...nodes);
  const button = (a, className = 'fx-btn fx-btn--quiet') => {
    if (a.confirm) {
      const waiting = armed === a.address;
      const b = el('button', className, { type: 'button', 'data-axf-target': a.address, 'data-axf-command': a.command, title: a.hint ?? a.label, 'aria-pressed': String(waiting) }, words(waiting ? `${a.label}: press again` : a.label));
      b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(a); });
      return b;
    }
    return commandButton(commands.get(a.command), a.args, className, { address: a.address, title: a.hint ?? a.label, pressed: a.on }, words(a.label));
  };
  const nodes = [group('Edit mode', el('span', 'fx-text fx-text--truncate', { title: bar.hint }, bar.title))];
  // choices of one thing (where the navigation sits) are one segmented control; the rest are buttons
  const choices = bar.actions.filter((a) => a.on !== undefined);
  const presses = bar.actions.filter((a) => a.on === undefined && !a.input);
  if (choices.length) {
    const seg = el('div', 'fx-seg', { role: 'group', 'aria-label': 'Navigation' });
    for (const a of choices) seg.append(commandButton(commands.get(a.command), a.args, `fx-seg__opt${a.on ? ' is-on' : ''}`, { address: a.address, title: a.hint ?? a.label, pressed: a.on }, a.label));
    nodes.push(group('Layout', seg));
  }
  if (presses.length) nodes.push(group('Changes', ...presses.map((a) => button(a))));
  for (const a of bar.actions.filter((x) => x.input)) {
    // typed words (a new name): sent with the command when the button, or Enter, is pressed
    const command = commands.get(a.command);
    // (the shared text field: one value that wraps; Enter sends it, a pasted line break is a space)
    const input = deskField({ kind: 'text', className: 'fx-input', size: 'sm', value: a.input.value, max: 64, label: a.input.label, address: `${a.address}-text`, enterHint: 'send', onEnter: () => send() });
    const send = () => { if (command && input.value.trim()) void run(command.id, { ...a.args, [a.input.arg]: input.value.trim() }); };
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => e.stopPropagation());
    const b = el('button', 'fx-btn fx-btn--quiet', { type: 'button', 'data-axf-target': a.address, 'data-axf-command': a.command, title: a.hint ?? a.label }, words(a.label));
    b.addEventListener('click', (e) => { e.stopPropagation(); send(); });
    if (!command) b.disabled = true;
    nodes.push(group(a.label, input, b));
  }
  if (bar.hidden.length) nodes.push(group('Hidden', ...bar.hidden.map((a) => button(a))));
  // Changes opens the selection matrix: every logged tweak with a checkbox, to land just the checked ones
  nodes.push(group('Edit mode', ...(changes ? [button(changes)] : []), ...(bar.resetAll ? [button(bar.resetAll)] : []), button(bar.done, 'fx-btn fx-btn--primary')));
  return el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${w.label}: edit`, 'data-axf-toolbar': `${w.app}-edit`, 'data-axf-target': bar.address, 'data-axf-edit-bar': w.app }, ...nodes);
}

/* ------------------------------------------------------------------ the selection matrix: check the tweaks to land */

/** What a logged tweak's chip says of where it stands (amberx-edit-landing@1). */
const MATRIX_CHIPS = { logged: ['Logged', 'fx-chip'], asked: ['Asked to land', 'fx-chip fx-chip--warning'], running: ['On a branch', 'fx-chip fx-chip--warning'], ci: ['In CI', 'fx-chip fx-chip--warning'], merged: ['Landed', 'fx-chip fx-chip--success'] };

/**
 * The selection matrix of the app in this window: every logged tweak with a checkbox, and a toolbar that checks them
 * all, unchecks them and lands just the checked ones. Every box and button is one of the shell's commands.
 */
function drawMatrix(w, matrix, commands) {
  const group = (label, ...nodes) => el('div', 'fx-toolbar__group', { role: 'group', 'aria-label': label }, ...nodes);
  const button = (a, className = 'fx-btn fx-btn--quiet') => actionButton(a, commands, className, {}, words(a.label));
  const { bar } = matrix;
  const toolbar = el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${w.label}: changes`, 'data-axf-toolbar': `${w.app}-changes`, 'data-axf-target': bar.address },
    group('Checked', el('span', 'fx-text', {}, matrix.checked === 1 ? '1 checked' : `${matrix.checked} checked`), ...[bar.checkAll, bar.uncheckAll].filter(Boolean).map((a) => button(a))),
    // Send it live is the one switch (the checked tweaks, or all of them when none is checked); Take it back undoes the last send
    group('Send', ...(bar.send ? [button(bar.send, 'fx-btn fx-btn--primary')] : []), ...(bar.back ? [button(bar.back)] : [])),
    group('Land', ...(bar.land ? [button(bar.land, bar.send ? 'fx-btn' : 'fx-btn fx-btn--primary')] : []), ...(bar.cancel ? [button(bar.cancel)] : []), button(bar.close)));
  const list = el('div', 'fx-stack fx-stack--sm', { role: 'list', 'aria-label': matrix.title });
  for (const r of matrix.rows) {
    const command = r.toggle ? commands.get(r.toggle.command) : null;
    const box = el('input', 'fx-check', { type: 'checkbox', 'aria-label': r.summary, 'data-axf-target': r.address, 'data-axf-command': command?.id });
    box.checked = r.checked;
    box.disabled = !command;
    box.addEventListener('click', (e) => e.stopPropagation());
    if (command) box.addEventListener('change', () => { void run(command.id, r.toggle.args); });
    const [said, chip] = MATRIX_CHIPS[r.state] ?? MATRIX_CHIPS.logged;
    list.append(el('div', 'fx-row fx-row--between fx-row--wrap', { role: 'listitem', 'data-axf-change': r.id },
      el('label', `fx-checkrow${box.disabled ? ' is-disabled' : ''}`, { title: r.why }, box, deskName(`${r.n}. ${r.summary}`, { className: 'fx-text' })),
      el('span', 'fx-row fx-row--tight', {},
        words(`${r.screen} · ${new Date(r.at).toLocaleString()}`, 'fx-text fx-text--sm fx-muted'),
        el('span', chip, {}, r.landing?.pr ? `${said} #${r.landing.pr}` : said))));
  }
  return el('div', 'fx-tabgroup__body', { 'data-axf-target': matrix.address, 'data-axf-matrix': w.app },
    el('div', 'fx-stack', {},
      deskName(matrix.title, { tag: 'h2', className: 'fx-heading fx-heading--3' }),
      el('p', 'fx-text fx-text--sm fx-muted', { role: 'status' }, matrix.hint),
      toolbar,
      ...(matrix.rows.length ? [list] : [])));
}

