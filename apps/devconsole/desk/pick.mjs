/**
 * The desktop's drop-downs: every one is the framework's (dropdown@1, `/dropdown.mjs`, the file
 * framework/core/dropdown.mjs as it is), never a <select> of the desktop's own. `deskPick` makes one from the shell's
 * choices (`{ id, label, hint?, disabled? }`): picking one runs `onPick(id)` (a command, as before); the field carries
 * the address and the command it runs, so voice, REST and MCP reach the same command. Its list is drawn in the page
 * (never a window of its own) and placed from what can be seen, so a window's scrolling box, the screen's edge or the
 * phone's keyboard never cuts it off; on a phone a long list opens as a sheet. The field answers `value` and sends
 * `change` like the select it replaced, so a form reads it the same way.
 */
function deskPick({ options, value, label, className = '', size, id, address, command, describedBy, required, disabled, onPick }) {
  const made = {
    options: (options ?? []).map((o) => ({ value: String(o.id), label: String(o.label ?? o.id), hint: o.hint, ...(o.group ? { group: String(o.group) } : {}), disabled: Boolean(o.disabled) })),
    value: String(value ?? ''), label, title: label, className, size, id, address, command, describedBy, required, disabled: Boolean(disabled),
    onChange: (v) => onPick?.(String(v)),
  };
  const d = createDropdown(made);
  deskPicks.set(d.el, { d, made });
  return d.el;
}

/* ---- an open drop-down outlives a draw ---- */

/** Every drop-down's field on the page, with the framework's controller of it and what it was made from. */
const deskPicks = new WeakMap();
const pickWindow = (n) => n.closest?.('[data-axf-window-key]')?.getAttribute('data-axf-window-key') ?? '';

/**
 * Every draw makes the page again, the drop-downs' fields too, and a list whose field is gone closes. So the one that
 * is open is noted before a draw, and after it its own field (the list hangs from it) is put where the draw put the
 * new field of the same address in the same window. It takes what the new one was made from (the choices as they are
 * now, what a pick runs), so the update is in it, and the list stays open, where it was, on the row it was on. The
 * new draw reads the field it made (a form's value); that one answers with the kept field's value from then on.
 * Only when the draw has no such field any more (its section went, it cannot be changed now) does the list close.
 * Every drop-down of the desktop comes from `deskPick`, so every one has this; nothing is done per drop-down.
 */
function keepOpenPick() {
  let field = null;
  try { field = document.querySelector('.fx-pick.is-open'); } catch { return () => {}; }
  const mine = field ? deskPicks.get(field) : null;
  if (!mine || !mine.d.isOpen()) return () => {};
  const address = field.getAttribute('data-axf-target') ?? '';
  const win = pickWindow(field);
  return () => {
    try {
      if (field.isConnected || !mine.d.isOpen()) return;
      const twin = address ? [...document.querySelectorAll('.fx-pick')].find((n) => n !== field && deskPicks.has(n) && n.getAttribute('data-axf-target') === address && pickWindow(n) === win) : null;
      if (!twin || twin.disabled) { mine.d.close(false); return; }
      const { made } = deskPicks.get(twin);
      twin.replaceWith(field);
      field.id = twin.id;
      Object.defineProperty(twin, 'value', { configurable: true, get: () => field.value, set: (v) => { field.value = v; } });
      twin.focus = (o) => field.focus(o);
      mine.d.update(made);
      deskPicks.set(field, { d: mine.d, made });
    } catch { try { mine.d.close(false); } catch { /* the draw stands as it is */ } }
  };
}
