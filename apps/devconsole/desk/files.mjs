/* ---- files (amberx-files@1): an upload goes up in pieces and carries on after a lost connection ---- */

/** The upload going on: its name and how far it is, shown where the button is. One at a time. */
let uploading = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Send a picked file: the shell's command starts it (the record, the room check, an access for the pieces), the
 * pieces go to the host's `/api/files/<access>`, and the shell's command finishes it. A piece that does not arrive
 * is not sent blind again: the shell is asked how much it has, and the upload carries on from there.
 */
async function uploadFile(action, file) {
  if (uploading) { toast('One upload at a time: wait for the one going on.', 'warning'); return; }
  const begun = await ask('api/shell/run', { command: action.command, args: { ...action.args, name: file.name, size: file.size, type: file.type || undefined } });
  if (!begun.ok) { toast(begun.away ? 'The shell did not answer, so nothing was uploaded. Try it again in a moment.' : begun.message || 'That file was not taken.'); return; }
  let up = begun.upload;
  uploading = { name: file.name, sent: up.received, size: file.size };
  paint();
  let misses = 0;
  try {
    while (up.received < file.size) {
      let got = null;
      try {
        const res = await fetch(`${up.url.replace(/^\//, '')}?offset=${up.received}`, { method: 'PUT', body: file.slice(up.received, up.received + up.chunk), credentials: 'same-origin', cache: 'no-store' });
        got = await res.json();
      } catch { got = null; }
      if (got && got.ok) { up = { ...up, received: got.received }; misses = 0; }
      else {
        // refused for a reason that waiting does not change (no room, not this file's access)
        if (got && got.code && got.code !== 'failed' && got.code !== 'invalid' && got.code !== 'refused') throw new Error(got.message);
        if (++misses > 8) throw new Error(got?.message || 'The connection keeps dropping. What arrived is kept for a day: pick the file again to carry on later.');
        uploading.waiting = true; paint();
        await sleep(Math.min(30000, 1000 * 2 ** misses));
        const again = await ask('api/shell/run', { command: 'amberx.files.upload.resume', args: { owner: up.owner, id: up.id } });
        if (again.ok) up = again.upload;
        uploading.waiting = false;
      }
      uploading.sent = up.received; paint();
    }
    const done = await ask('api/shell/run', { command: 'amberx.files.upload.finish', args: { owner: up.owner, id: up.id } });
    if (!done.ok) throw new Error(done.message || 'The upload could not be finished.');
    toast(done.said || `"${file.name}" is uploaded.`, 'success');
  } catch (e) { toast(e.message || 'The upload did not work.'); } finally { uploading = null; await draw(); }
}

/** A button of a settings row. One that removes something is pressed twice; one that takes a file opens the picker first. */
function settingsAction(a, commands, className = 'fx-btn fx-btn--ghost') {
  const command = commands.get(a.command);
  const waiting = Boolean(a.confirm) && armed === a.address;
  const b = el('button', `${className}${waiting ? ' is-active' : ''}`, { type: 'button', 'data-axf-target': a.address, 'data-axf-command': command?.id, title: a.hint ?? a.label, 'aria-pressed': a.confirm ? String(waiting) : undefined }, words(waiting ? `${a.label}?` : a.label));
  if (!command) { b.disabled = true; return b; }
  if (a.file) {
    const input = el('input', '', { type: 'file', 'aria-label': a.label, tabindex: '-1', hidden: '' });
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('change', (e) => { e.stopPropagation(); const f = input.files?.[0]; input.value = ''; if (f) void uploadFile(a, f); });
    b.addEventListener('click', (e) => { e.stopPropagation(); input.click(); });
    b.disabled = Boolean(uploading);
    return el('span', 'fx-row', {}, b, input);
  }
  b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(a); });
  return b;
}

/** Rows of words, each with its buttons (the biggest files, the trash). */
function drawList(item, commands) {
  return el('div', 'fx-field', { 'data-axf-target': item.address },
    el('div', 'fx-row fx-row--between', {},
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-label', {}, item.label), el('span', 'fx-switchrow__hint', {}, item.hint)),
      el('span', 'fx-row', {}, ...(item.actions ?? []).map((a) => settingsAction(a, commands)))),
    ...(item.rows ?? []).map((r) => el('div', 'fx-row fx-row--between', { 'data-axf-row': r.id },
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-text fx-text--truncate', {}, r.label), el('span', 'fx-switchrow__hint', {}, r.text)),
      el('span', 'fx-row', {}, ...r.actions.map((a) => settingsAction(a, commands))))));
}


/**
 * A select: the framework's select field, one compact dropdown of the setting's options. Picking one runs that
 * option's command at once. One that is locked is greyed out under a note saying why.
 */
function drawSelect(item, commands) {
  const id = `axf-setting-${++fieldIds}`;
  const picked = (item.options ?? []).find((o) => o.on);
  const select = el('select', 'fx-input fx-field__input', { id, 'data-axf-target': item.address, 'data-axf-command': picked?.command, 'aria-describedby': `${id}-hint` });
  for (const opt of item.options ?? []) {
    const node = el('option', '', { value: opt.id, 'data-axf-target': opt.address, title: opt.hint }, opt.label);
    node.selected = opt.on;
    select.append(node);
  }
  select.disabled = Boolean(item.locked) || !(item.options ?? []).some((o) => commands.get(o.command));
  select.addEventListener('click', (e) => e.stopPropagation());
  select.addEventListener('change', (e) => {
    e.stopPropagation();
    const opt = (item.options ?? []).find((o) => o.id === select.value);
    if (opt && commands.get(opt.command)) void run(opt.command, opt.args);
  });
  return el('div', 'fx-field', {},
    el('label', 'fx-field__label', { for: id }, item.label),
    select,
    el('p', 'fx-field__hint', { id: `${id}-hint` }, item.locked ?? item.hint));
}

/**
 * Two or three options side by side: the framework's segmented choice. With none picked (light or dark before a
 * pick) the one the device is on is marked, so the control always says what is on screen.
 */
function drawSegmented(item, commands) {
  const seg = el('div', 'fx-seg', { role: 'radiogroup', 'aria-label': item.label, 'data-axf-target': item.address });
  const none = !(item.options ?? []).some((o) => o.on);
  for (const opt of item.options ?? []) {
    const on = opt.on || (none && opt.id === (dark.matches ? 'dark' : 'light'));
    const b = actionButton(opt, commands, `fx-seg__opt${on ? ' is-on' : ''}`, {}, opt.label);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(on));
    if (item.locked) b.disabled = true;
    seg.append(b);
  }
  return el('div', 'fx-field', {},
    el('span', 'fx-field__label', {}, item.label),
    // in a row of its own, so it is as wide as its options and no wider
    el('div', 'fx-row', {}, seg),
    el('p', 'fx-field__hint', {}, item.locked ?? item.hint));
}

/**
 * Something that is only read (About: the name, the version, the build): its label and what it says. One with
 * buttons beside it (the room an app's files take) says its hint under it, and an upload's progress while one is going.
 */
function drawInfo(item, commands) {
  if (item.preview) return drawWallPreview(item);
  if (!item.actions?.length) {
    return el('div', 'fx-row fx-row--between', { 'data-axf-target': item.address },
      el('span', 'fx-label', {}, item.label),
      el('span', item.value ? 'fx-text' : 'fx-text fx-muted', {}, item.value || item.hint));
  }
  const going = uploading && item.actions.some((a) => a.file);
  return el('div', 'fx-field', { 'data-axf-target': item.address },
    el('div', 'fx-row fx-row--between', {},
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-switchrow__label', {}, `${item.label}: ${item.value}`), el('span', 'fx-switchrow__hint', {}, item.hint)),
      el('span', 'fx-row', {}, ...item.actions.map((a) => settingsAction(a, commands)))),
    ...(going ? [el('div', 'fx-note', { role: 'status' }, el('p', 'fx-text', {}, `${uploading.waiting ? 'Waiting for the connection' : 'Uploading'} "${uploading.name}": ${Math.floor((uploading.sent / Math.max(1, uploading.size)) * 100)} %`))] : []));
}

/**
 * One button (Reset). One that removes something (`confirm`) asks first: the first press says what it does and arms
 * it, a second press on it sends the command with `confirm`.
 */
function drawAction(item, commands) {
  const a = item.action;
  const command = a ? commands.get(a.command) : null;
  const waiting = Boolean(a?.confirm) && armed === a.address;
  const b = el('button', a?.confirm ? 'fx-btn fx-btn--danger' : 'fx-btn', { type: 'button', 'data-axf-target': a?.address ?? item.address, 'data-axf-command': command?.id, title: a?.hint ?? item.label, 'aria-pressed': a?.confirm ? String(waiting) : undefined },
    words(waiting ? `${item.label}: press again` : item.label));
  if (command) b.addEventListener('click', (e) => { e.stopPropagation(); pressItem(a); });
  else b.disabled = true;
  return el('div', 'fx-row fx-row--between', {}, el('span', 'fx-field__hint', {}, item.hint), b);
}

