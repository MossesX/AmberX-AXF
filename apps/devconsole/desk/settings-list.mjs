/* ---- listed settings (settings-list@1): a control per kind, what differs from its default, its own Reset ---- */

/** What is typed into a settings field and not sent yet, by the field's address: a draw meanwhile does not wipe it. Gone with the page. */
const typedSettings = new Map();
let settingsSearchTimer = 0;

/** Send a changed value: the setting's own command with the value. One that did not change sends nothing. */
function commitSetting(item, value) {
  typedSettings.delete(item.address);
  const c = item.change;
  if (!c || value === item.value) return;
  void run(c.command, { ...c.args, value });
}

/** A number, text, a color or a time: the framework's field of that type. It is saved when it is left or Enter is pressed. */
function drawTyped(item, commands) {
  const id = `axf-setting-${++fieldIds}`;
  const input = el('input', 'fx-input fx-field__input', {
    id, type: item.kind, 'data-axf-target': item.address, 'data-axf-command': item.change?.command, 'aria-describedby': `${id}-hint`,
    min: item.min, max: item.max, step: item.step, inputmode: item.kind === 'number' ? 'decimal' : undefined, autocomplete: 'off',
  });
  input.value = typedSettings.get(item.address) ?? String(item.value);
  input.disabled = Boolean(item.locked) || !commands.get(item.change?.command);
  // shown live, before it is saved: what the value would do (its preview), and a color as it is picked
  const preview = item.previewOf ? el('p', 'fx-field__hint', { role: 'status' }, item.preview) : null;
  const picked = item.kind === 'color' ? el('span', 'fx-text fx-text--sm', {}, input.value) : null;
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => {
    e.stopPropagation();
    typedSettings.set(item.address, input.value);
    if (preview) preview.textContent = item.previewOf.replace(/\{value\}/g, `${input.value}${item.unit ? ` ${item.unit}` : ''}`);
    if (picked) picked.textContent = input.value;
  });
  // (a field the page draws again while it is typed in is not left: the one in its place saves when it is)
  input.addEventListener('change', (e) => { e.stopPropagation(); if (painting || !input.isConnected) return; commitSetting(item, item.kind === 'number' && input.value.trim() !== '' && Number.isFinite(Number(input.value)) ? Number(input.value) : input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  return el('div', 'fx-field', {},
    el('label', 'fx-field__label', { for: id }, item.unit ? `${item.label} (${item.unit})` : item.label),
    picked ? el('div', 'fx-row', {}, input, picked) : input,
    el('p', 'fx-field__hint', { id: `${id}-hint` }, item.locked ?? item.hint),
    ...(preview ? [preview] : []));
}

/** A list of words: each one a chip with its Remove, and a field that adds (several at once with commas). */
function drawWords(item, commands) {
  const id = `axf-setting-${++fieldIds}`;
  const list = item.words ?? [];
  const can = Boolean(commands.get(item.change?.command)) && !item.locked;
  const send = (next) => { typedSettings.delete(item.address); void run(item.change.command, { ...item.change.args, value: next }); };
  const chips = list.map((w) => {
    const x = el('button', 'fx-iconbtn', { type: 'button', 'data-axf-target': `${item.address}/button:remove-${w.replace(/[^A-Za-z0-9]+/g, '-')}`, 'data-axf-command': item.change?.command, 'aria-label': `Remove ${w} from ${item.label}`, title: `Remove ${w}` }, ...parts(icon('x')));
    x.disabled = !can;
    x.addEventListener('click', (e) => { e.stopPropagation(); send(list.filter((v) => v !== w)); });
    return el('span', 'fx-chip', {}, words(w), x);
  });
  const full = item.max !== undefined && list.length >= item.max;
  const input = el('input', 'fx-input fx-field__input', { id, type: 'text', 'data-axf-target': item.address, 'data-axf-command': item.change?.command, 'aria-describedby': `${id}-hint`, placeholder: full ? `${item.max} at most` : 'Add one', autocomplete: 'off', enterkeyhint: 'done' });
  input.value = typedSettings.get(item.address) ?? '';
  input.disabled = !can || full;
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => { e.stopPropagation(); typedSettings.set(item.address, input.value); });
  input.addEventListener('change', (e) => {
    e.stopPropagation();
    if (painting || !input.isConnected) return;
    const more = input.value.split(',').map((w) => w.trim()).filter((w) => w && !list.includes(w));
    typedSettings.delete(item.address);
    if (more.length) send([...list, ...new Set(more)]);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  return el('div', 'fx-field', {},
    el('label', 'fx-field__label', { for: id }, item.label),
    ...(chips.length ? [el('div', 'fx-row fx-row--wrap', { role: 'list', 'aria-label': item.label }, ...chips)] : [el('p', 'fx-text fx-muted', {}, 'Nothing yet.')]),
    input,
    el('p', 'fx-field__hint', { id: `${id}-hint` }, item.locked ?? item.hint));
}

/** A key kept on axHub: the page only ever knows whether one is set. A new one is typed, sent once and gone from the page. */
function drawSecret(item, commands) {
  const id = `axf-setting-${++fieldIds}`;
  const isSet = item.value === 'Set';
  const input = el('input', 'fx-input fx-field__input', { id, type: 'password', 'data-axf-target': item.address, 'data-axf-command': item.change?.command, 'aria-describedby': `${id}-hint`, placeholder: isSet ? 'Type a new key to replace it' : 'Type the key', autocomplete: 'new-password', enterkeyhint: 'done' });
  input.value = typedSettings.get(item.address) ?? '';
  input.disabled = Boolean(item.locked) || !commands.get(item.change?.command);
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => { e.stopPropagation(); typedSettings.set(item.address, input.value); });
  input.addEventListener('change', (e) => {
    e.stopPropagation();
    if (painting || !input.isConnected) return;
    const key = input.value;
    typedSettings.delete(item.address);
    input.value = '';
    if (key) void run(item.change.command, { ...item.change.args, value: key });
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  return el('div', 'fx-field', {},
    el('div', 'fx-row fx-row--between', {}, el('label', 'fx-field__label', { for: id }, item.label), el('span', 'fx-chip', { role: 'status' }, item.value)),
    input,
    el('p', 'fx-field__hint', { id: `${id}-hint` }, item.locked ?? (item.hint || 'Kept on axHub. It is never shown again once it is saved.')));
}

/** A file of the owner's on axHub: its name, and the button that picks one (the upload goes up in pieces). */
function drawFile(item, commands) {
  const node = drawInfo({ ...item, value: item.value || 'No file', hint: item.locked ?? item.hint }, commands);
  if (item.accept) node.querySelector('input[type="file"]')?.setAttribute('accept', item.accept);
  if (item.locked) for (const b of node.querySelectorAll('button')) b.disabled = true;
  return node;
}

const SETTING_DRAWS = {
  switch: drawSwitch, select: drawSelect, segmented: drawSegmented, info: drawInfo, action: drawAction, list: drawList,
  number: drawTyped, text: drawTyped, color: drawTyped, time: drawTyped, words: drawWords, secret: drawSecret, file: drawFile,
};
/**
 * A setting is drawn by its kind, with the framework's control for it; a kind this port does not know is not drawn.
 * One that differs from its default says so, with what the default is and its own Reset.
 */
function drawSetting(item, commands) {
  const node = SETTING_DRAWS[item.kind]?.(item, commands) ?? null;
  if (!node || !item.changed) return node;
  return el('div', 'fx-stack fx-stack--sm', { 'data-axf-changed': item.key }, node,
    el('div', 'fx-row fx-row--wrap', {}, el('span', 'fx-chip', {}, 'Changed'), el('span', 'fx-text fx-text--sm fx-muted', {}, `Default: ${item.default}`), ...(item.reset ? [settingsAction(item.reset, commands)] : [])));
}

/** The search of a settings page: what is typed filters every section a moment after the last key; beside it, only what differs. */
function drawSettingsSearch(screen, commands) {
  const s = screen.search;
  const command = commands.get(s.find.command);
  const input = el('input', 'fx-input', { type: 'search', placeholder: s.placeholder, 'aria-label': `${s.placeholder}: ${screen.label}`, 'data-axf-target': s.address, 'data-axf-command': command?.id, autocomplete: 'off', enterkeyhint: 'search' });
  input.value = typedSettings.get(s.address) ?? s.text;
  input.disabled = !command;
  const send = () => {
    clearTimeout(settingsSearchTimer);
    const text = input.value;
    whenFree(() => { void run(s.find.command, { ...s.find.args, text }, true).finally(() => { if (typedSettings.get(s.address) === text) typedSettings.delete(s.address); }); });
  };
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('input', (e) => { e.stopPropagation(); typedSettings.set(s.address, input.value); clearTimeout(settingsSearchTimer); settingsSearchTimer = setTimeout(send, 200); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
  return el('div', 'fx-stack fx-stack--sm', {},
    el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${screen.label}: search`, 'data-axf-toolbar': `${screen.app}-settings-search`, 'data-axf-target': `${screen.address}/toolbar:search` },
      el('div', 'fx-grow', {}, input),
      actionButton(s.only, commands, s.only.on ? 'fx-btn fx-btn--primary' : 'fx-btn', { pressed: s.only.on }, words(s.only.label))),
    el('p', 'fx-text fx-text--sm fx-muted', { role: 'status' }, screen.differs?.words ?? ''));
}

/**
 * The settings screen of the app in this window: the level toolbar, then a container per section (Appearance,
 * Notifications, About, Reset: the asset's order)
 * with the settings of the level picked, then the rest in a container of their own, folded until it is asked for.
 */
function drawSettings(w, screen, commands, edited, editing, o = {}) {
  // in a dialog the dialog's own head has the name and the way back
  const nodes = o.bare ? [] : [el('div', 'fx-row fx-row--between', {},
    el('h2', 'fx-heading fx-heading--3', {}, screen.label),
    actionButton(screen.close, commands, 'fx-btn fx-btn--ghost', { label: screen.close.hint }, words(screen.close.label)))];

  if (screen.levelBar) {
    const seg = el('div', 'fx-seg', { role: 'group', 'aria-label': 'Settings level' });
    for (const level of screen.levels) {
      const b = actionButton(level, commands, `fx-seg__opt${level.on ? ' is-on' : ''}`, { pressed: level.on }, level.label);
      seg.append(b);
    }
    nodes.push(el('div', 'fx-toolbar', { role: 'toolbar', 'aria-label': `${screen.label}: level`, 'data-axf-toolbar': `${screen.app}-settings-level`, 'data-axf-target': `${screen.address}/toolbar:level` }, seg));
  }

  // a page made from a settings list (settings-page@1): its search, and why it lists nothing of its own when it says so
  if (screen.search) nodes.push(drawSettingsSearch(screen, commands));
  if (screen.none && !screen.search?.text && !screen.search?.changedOnly) nodes.push(el('p', 'fx-text fx-muted', { 'data-axf-settings-none': screen.owner?.id }, `No settings of its own. ${screen.none}`));
  if (screen.search?.none) nodes.push(stateBlock('empty', 'Nothing to show', screen.search.none, [settingsAction(screen.search.clear, commands, 'fx-btn fx-btn--primary')], { address: `${screen.address}/part:nothing-found` }));

  const more = [];
  for (const section of screen.sections) {
    const here = section.settings.filter((s) => s.shown);
    more.push(...section.settings.filter((s) => !s.shown));
    // a section that holds nothing says so in its own words (an app with no notifications); else it is not drawn
    if (!here.length && !(section.note && !section.settings.length)) continue;
    // a section made to collapse (an asset change) is folded under its heading; Show opens it until the page is loaded again
    const made = edited?.sections?.[section.id];
    const key = `${screen.app}/section/${section.id}`;
    const folded = made?.collapsed === true && (editing || !unfolded.has(key));
    const head = [el('h3', 'fx-heading', {}, section.label)];
    if (made?.collapsed && !editing) {
      const fold = el('button', 'fx-btn fx-btn--ghost', { type: 'button', 'aria-expanded': String(!folded), 'data-axf-target': made.address }, words(folded ? 'Show' : 'Hide'));
      fold.addEventListener('click', (e) => { e.stopPropagation(); if (folded) unfolded.add(key); else unfolded.delete(key); paint(); });
      head.push(fold);
    }
    nodes.push(asPiece(el('section', 'fx-card', { 'aria-label': section.label, 'data-axf-settings-section': section.id, 'data-fx-collapsible': made?.collapsed ? (folded ? 'closed' : 'open') : undefined },
      el('div', 'fx-card__head', {}, ...head),
      ...(folded ? [] : [el('div', 'fx-card__body fx-stack', {}, ...(here.length ? here.map((s) => drawSetting(s, commands)).filter(Boolean) : [el('p', 'fx-text fx-muted', {}, section.note)]))])), editing, made?.piece, commands));
  }
  if (more.length) {
    const isOpen = unfolded.has(screen.app);
    const fold = el('button', 'fx-btn fx-btn--ghost', { type: 'button', 'aria-expanded': String(isOpen), 'data-axf-target': `${screen.address}/button:more` }, words(isOpen ? 'Hide' : `Show ${more.length}`));
    fold.addEventListener('click', (e) => { e.stopPropagation(); if (isOpen) unfolded.delete(screen.app); else unfolded.add(screen.app); paint(); });
    nodes.push(el('section', 'fx-card', { 'aria-label': 'More settings', 'data-fx-collapsible': isOpen ? 'open' : 'closed', 'data-axf-settings-section': 'more' },
      el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, 'More settings'), fold),
      ...(isOpen ? [el('div', 'fx-card__body fx-stack', {}, ...more.map((s) => drawSetting(s, commands)).filter(Boolean))] : [])));
  }
  return el('div', 'fx-tabgroup__body', { 'data-axf-target': screen.address, 'data-axf-settings': screen.app }, el('div', 'fx-stack', {}, ...nodes));
}

