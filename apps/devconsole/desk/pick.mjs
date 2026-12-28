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
  const d = createDropdown({
    options: (options ?? []).map((o) => ({ value: String(o.id), label: String(o.label ?? o.id), hint: o.hint, ...(o.group ? { group: String(o.group) } : {}), disabled: Boolean(o.disabled) })),
    value: String(value ?? ''), label, title: label, className, size, id, address, command, describedBy, required, disabled: Boolean(disabled),
    onChange: (v) => onPick?.(String(v)),
  });
  return d.el;
}
