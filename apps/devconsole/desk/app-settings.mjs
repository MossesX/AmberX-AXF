/* ------------------------------------------------------------------ an app's settings screen */

/** What is unfolded: a section made to collapse. Gone when the page is loaded again. */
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

/**
 * Every app's and every plugin's settings page ends with its Title bar section (desk/titlebar-settings.mjs), added
 * here once for all of them: no app or plugin adds it itself, and none can leave it out. `body` is the page as
 * drawn (settings-list@1); the desktop's own settings are no app's and have none.
 */
function withTitleBarSection(view, w, commands, body) {
  const settings = view.appSettings?.[w.app];
  const app = w.app;
  const section = settings ? drawTitleBarSection(view, app, onDesktop.apps.get(app)?.label ?? w.label, commands, settings.address) : null;
  if (section) (body.querySelector(':scope > .fx-stack') ?? body).append(section);
  return body;
}

