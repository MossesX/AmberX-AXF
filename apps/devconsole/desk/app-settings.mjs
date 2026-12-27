/* ------------------------------------------------------------------ an app's settings screen */

/** What is unfolded: an app's "More settings" container, a section made to collapse. Gone when the page is loaded again. */
const unfolded = new Set();

/** A button for something the settings screen says can be pressed: the shell's command, with the screen's own address. */
const actionButton = (a, commands, className, o, ...children) =>
  commandButton(commands.get(a.command), a.args, className, { address: a.address, title: a.hint ?? a.label, ...o }, ...children);

/** A switch: the framework's switch row. A flip runs the setting's command with the value it flips to. */
function drawSwitch(item, commands) {
  const command = commands.get(item.flip?.command);
  const input = el('input', 'fx-switch__input', { type: 'checkbox', role: 'switch', 'aria-label': item.label, 'data-axf-target': item.address, 'data-axf-command': command?.id });
  input.checked = item.value === true;
  input.disabled = !command || Boolean(item.locked);
  if (command) input.addEventListener('change', (e) => { e.stopPropagation(); void run(command.id, item.flip.args); });
  input.addEventListener('click', (e) => e.stopPropagation());
  return el('label', `fx-switchrow${input.disabled ? ' is-disabled' : ''}`, { title: item.flip?.label },
    el('span', 'fx-switchrow__text', {}, el('span', 'fx-switchrow__label', {}, item.label), el('span', 'fx-switchrow__hint', {}, item.hint)),
    el('span', 'fx-switch', {}, input, el('span', 'fx-switch__track', { 'aria-hidden': 'true' }, el('span', 'fx-switch__thumb', {}))));
}

let fieldIds = 0;

