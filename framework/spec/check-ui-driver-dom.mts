/* axf-check@1 {"id":"ui-driver-dom","command":"npx -y tsx framework/spec/check-ui-driver-dom.mts","applies":["framework/react/uiDriver.ts","framework/react/tapConfirm.ts","framework/spec/check-ui-driver-dom.mts"],"rules":[{"text":"The UI driver collects the elements of a page (page, banner, toolbar, nav, dialog, menu, portal) and carries plans out in the DOM: click, type by label, switch, select / tab / dropdown pick, popup and context menus; guards hold and nothing behind a modal dialog is reached.","pattern":"framework/react/uiDriver.ts"}],"generates":[]} */
/**
 * ui-driver@1, DOM half (framework/react/uiDriver.ts): collect the elements of a page in jsdom (page, banner, toolbar,
 * dialog, menu, portal) and carry plans out: click, type into a field by its label (React controlled input included),
 * flip a switch, pick a native select / tab / custom dropdown, open a popup menu and walk a submenu, context menu,
 * guards and the modal dialog's reach.
 *   cd framework && npm install && cd .. && npx -y tsx framework/spec/check-ui-driver-dom.mts
 */
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://console.example.test/', pretendToBeVisual: true });
const W = dom.window as unknown as Record<string, unknown> & Window;
const g = globalThis as Record<string, unknown>;
for (const k of ['window', 'document', 'Document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'InputEvent', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage'] as const) {
  const v = W[k];
  if (v !== undefined) Object.defineProperty(g, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? (v as (...a: unknown[]) => unknown).bind(dom.window) : v, configurable: true, writable: true });
}
g.IS_REACT_ACT_ENVIRONMENT = true;
const quiet = console.error;
console.error = (...a: unknown[]) => { if (!/not wrapped in act/.test(String(a[0]))) quiet(...a); };

const { runUiDriver, readUiElements, walkUiMenu } = await import('../react/uiDriver.ts');
const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');

let ok = 0, fail = 0;
const check = (cond: unknown, msg: string) => { if (cond) ok++; else { fail++; console.log(`✗ ${msg}`); } };
const doc = W.document as Document;
const $ = (sel: string) => doc.querySelector<HTMLElement>(sel)!;
const log: string[] = [];

doc.body.innerHTML = `
<div class="fx-shell">
  <div class="fx-banner" aria-label="Systems check"><button id="fix">Fix</button></div>
  <div role="toolbar" aria-label="Builds"><button id="save" data-axf-target="button:save">Save</button><button id="saveas">Save as…</button>
    <button id="more" aria-haspopup="menu" aria-expanded="false">More</button></div>
  <nav aria-label="Main"><a href="#builds" id="nav-builds">Builds</a></nav>
  <main class="fx-main">
    <div class="fx-field"><label class="fx-field__label" for="name">Build name</label><input id="name" class="fx-input"></div>
    <label class="fx-switchrow"><span class="fx-switch"><input id="dark" type="checkbox" role="switch"></span><span class="fx-switchrow__text"><span class="fx-switchrow__label">Dark mode</span><span class="fx-switchrow__hint">Use the dark colours</span></span></label>
    <div class="fx-field"><label class="fx-field__label" for="model">Model</label><select id="model"><option value="opus">Opus</option><option value="sonnet">Sonnet</option><option value="fable" disabled>Fable</option></select></div>
    <div role="tablist" aria-label="Views"><button role="tab" aria-selected="true" id="t1">Overview</button><button role="tab" aria-selected="false" id="t2">Steps</button></div>
    <button id="combo" role="combobox" aria-label="Colour theme" aria-controls="lb" aria-expanded="false">Soft studio</button>
    <div id="lb" role="listbox" hidden><div role="option" data-value="soft" aria-selected="true">Soft studio</div><div role="option" data-value="night">Night</div></div>
    <div data-axf-approval=""><button id="approve">Approve</button></div>
    <button id="del">Delete build</button>
    <input id="secret" type="password" aria-label="API key">
    <button id="hiddenbtn" hidden>Ghost</button>
    <div id="root"></div>
  </main>
</div>
<div id="portal"></div>`;

const on = (id: string, ev: string, fn: (e: Event) => void) => $(`#${id}`).addEventListener(ev, fn);
on('save', 'click', () => log.push('save'));
on('fix', 'click', () => log.push('fix'));
on('t2', 'click', () => { $('#t1').setAttribute('aria-selected', 'false'); $('#t2').setAttribute('aria-selected', 'true'); log.push('tab:steps'); });
on('combo', 'click', () => { const lb = $('#lb'); lb.hidden = !lb.hidden; $('#combo').setAttribute('aria-expanded', String(!lb.hidden)); });
for (const o of doc.querySelectorAll('#lb [role=option]')) o.addEventListener('click', () => { log.push(`theme:${o.getAttribute('data-value')}`); $('#lb').hidden = true; $('#combo').setAttribute('aria-expanded', 'false'); });
on('model', 'change', () => log.push(`model:${($('#model') as HTMLSelectElement).value}`));
on('more', 'click', () => {
  $('#more').setAttribute('aria-expanded', 'true');
  $('#portal').innerHTML = `<div class="fx-ctx fx-popover" role="menu" aria-label="More"><button role="menuitem" id="exp" aria-haspopup="menu" aria-expanded="false">Export</button><button role="menuitem" id="dup">Duplicate</button></div>`;
  $('#exp').addEventListener('click', () => {
    $('#exp').setAttribute('aria-expanded', 'true');
    $('#exp').insertAdjacentHTML('afterend', `<div role="menu" aria-label="Export"><button role="menuitem" id="png">PNG</button></div>`);
    $('#png').addEventListener('click', () => log.push('export:png'));
  });
});
doc.addEventListener('contextmenu', (e) => { log.push(`ctx:${(e.target as Element).id}`); e.preventDefault(); });

// React: a controlled field sees what is typed
function Controlled() {
  const [v, setV] = React.useState('');
  return React.createElement('div', { className: 'fx-field' },
    React.createElement('label', { className: 'fx-field__label', htmlFor: 'q' }, 'Search builds'),
    React.createElement('input', { id: 'q', value: v, onChange: (e: { target: HTMLInputElement }) => { setV(e.target.value); log.push(`react:${e.target.value}`); } }));
}
await act(async () => { createRoot($('#root')).render(React.createElement(Controlled)); });

const run = (cmd: unknown) => runUiDriver(null, cmd);

// ---- collection
const snap = readUiElements(null);
const by = (id: string) => snap.elements.find((e) => e.text === id || e.label === id || e.ariaLabel === id);
check(snap.$axf === 'ui-elements@1', 'snapshot frame');
check(by('Fix')?.scope === 'banner' && by('Fix')?.scopeLabel === 'Systems check', 'banner scope and label');
check(by('Save')?.scope === 'toolbar' && by('Save')?.target === 'button:save', 'toolbar scope, data-axf-target address');
check(by('Builds')?.role === 'link' && by('Builds')?.scope === 'nav', 'nav link');
check(by('Build name')?.role === 'textbox', 'field labelled by <label for>');
check(by('Dark mode')?.role === 'switch' && by('Dark mode')?.checked === false, 'switch row label, checked state');
check(by('Model')?.role === 'combobox' && by('Model')?.options?.length === 3 && by('Model')?.value === 'opus', 'native select options and value');
check(by('Views')?.role === 'tablist' && by('Views')?.options?.map((o) => o.label).join() === 'Overview,Steps', 'tab row options');
check(by('Approve')?.guard === 'person', 'approval surface is guarded');
check(by('API key')?.guard === 'owner' && by('API key')?.value === undefined, 'secret field: owner guard, no value');
check(!snap.elements.some((e) => e.text === 'Ghost'), 'hidden elements are left out');
check(by('More')?.menus?.includes('popup') && by('More')?.menus?.includes('context'), 'popup and context menus');

// ---- verbs
let r = await run({ verb: 'click', query: 'Save' });
check(r.ok && log.includes('save') && r.ok && (r as { action?: { ref: string } }).action, 'click Save (exact beats Save as…)');
r = await run({ verb: 'click', query: { name: 'Fix', in: 'systems check' } });
check(r.ok && log.includes('fix'), 'click in the banner');
r = await run({ verb: 'type', query: 'Build name', value: 'nightly' });
check(r.ok && ($('#name') as HTMLInputElement).value === 'nightly', 'type into a field by its label');
await act(async () => { r = await run({ verb: 'type', query: { name: 'search builds', role: 'field' }, value: 'voice' }); });
check(r.ok && log.includes('react:voice') && ($('#q') as HTMLInputElement).value === 'voice', 'type reaches a React controlled input');
r = await run({ verb: 'toggle', query: 'dark mode', value: true });
check(r.ok && ($('#dark') as HTMLInputElement).checked, 'flip a switch on');
r = await run({ verb: 'toggle', query: 'dark mode', value: true });
check(r.ok && (r as { changed?: boolean }).changed === false, 'already on: changed false');
r = await run({ verb: 'pick', query: 'Model', value: 'Sonnet' });
check(r.ok && log.includes('model:sonnet'), 'pick in a native select');
r = await run({ verb: 'pick', query: 'Model', value: 'Fable' });
check(!r.ok && r.code === 'unavailable', 'a disabled option is refused');
r = await run({ verb: 'pick', query: 'Views', value: 'steps' });
check(r.ok && log.includes('tab:steps'), 'pick a tab');
r = await run({ verb: 'pick', query: 'Colour theme', value: 'Night' });
check(r.ok && log.includes('theme:night'), 'pick in a closed custom dropdown (opened first)');
r = await run({ verb: 'click', query: 'Approve' });
check(!r.ok && r.code === 'denied', 'approve is never drivable');
r = await run({ verb: 'click', query: 'Delete build' });
check(!r.ok && r.code === 'confirmation_required', 'destructive press needs confirm');
r = await run({ verb: 'open-menu', query: 'Builds', options: { menu: 'context' } });
check(r.ok && log.includes('ctx:nav-builds'), 'context menu opens on the element');

// ---- menus: popup, then a submenu walk; the menu is its own layer
r = await walkUiMenu(null, 'More', ['Export', 'PNG']);
check(r.ok && log.includes('export:png'), 'walk More › Export › PNG');
const menuSnap = readUiElements(null);
const dup = menuSnap.elements.find((e) => e.text === 'Duplicate');
check(dup?.scope === 'menu' && (dup?.layer ?? 0) > 0, 'menu items are on a portal layer');

// ---- a modal dialog puts the page out of reach
$('#portal').innerHTML = `<div class="fx-dialog" role="dialog" aria-modal="true" aria-label="Edit build"><button id="dsave">Save</button></div>`;
$('#dsave').addEventListener('click', () => log.push('dialog-save'));
r = await run({ verb: 'click', query: 'Save' });
check(r.ok && log.includes('dialog-save') && (r as { element?: { scope: string } }).element?.scope === 'dialog', 'the dialog in front wins');
r = await run({ verb: 'click', query: 'Fix' });
check(!r.ok && r.code === 'unavailable' && (r as { because?: string }).because === 'behind-dialog', 'behind the modal dialog');

// ---- refs from a read work in the next command
const s2 = readUiElements(null);
const ref = s2.elements.find((e) => e.text === 'Save' && e.scope === 'dialog')!.ref;
const before = log.length;
r = await run({ verb: 'click', query: { ref } });
check(r.ok && log.length === before + 1, 'query.ref from the last read');

// ---- behaves like a person (s5): event order, tap-to-confirm, what changed
$('#portal').innerHTML = '';
const { installTapConfirm, confirmedPress } = await import('../react/tapConfirm.ts');
const tap = installTapConfirm(doc, () => undefined);
doc.body.insertAdjacentHTML('beforeend', `<div role="toolbar" aria-label="Ordered"><button id="ord">Order check</button><button id="nav2">Go to steps</button><button id="rm" data-axf-destructive>Remove step</button></div><div id="react2"></div>`);
const seen: string[] = [];
for (const t of ['pointerdown', 'mousedown', 'focus', 'pointerup', 'mouseup', 'click']) $('#ord').addEventListener(t, () => seen.push(t));
r = await run({ verb: 'click', query: 'Order check' });
check(r.ok && seen.join() === 'pointerdown,mousedown,focus,pointerup,mouseup,click', `pointer, mouse, focus, click in a browser's order (got ${seen.join()})`);
check(r.ok && (r as { changes?: { screen?: string } }).changes?.screen !== undefined, 'a press answers what changed');
// a finger press that is not confirmed is swallowed by the tap host; the same click inside confirmedPress goes through
const PE2 = (W as unknown as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? W.MouseEvent;
const fingerClick = () => { const pd = new PE2('pointerdown', { bubbles: true } as MouseEventInit); Object.defineProperty(pd, 'pointerType', { value: 'touch' }); $('#ord').dispatchEvent(pd); $('#ord').dispatchEvent(new W.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); };
seen.length = 0; fingerClick();
check(!seen.includes('click'), 'tap host swallows a first finger tap');
seen.length = 0; confirmedPress(fingerClick);
check(seen.includes('click'), 'a confirmed (driver) press passes tap-to-confirm');
on('nav2', 'click', () => { W.location.hash = '#steps'; });
r = await run({ verb: 'click', query: 'Go to steps' });
const ch = (r as { changes?: { screenChanged?: boolean; screen?: string } }).changes;
check(r.ok && ch?.screenChanged && ch.screen?.endsWith('#steps'), 'a press that moves the screen answers the new address');
on('rm', 'click', () => { $('#portal').innerHTML = `<div role="alertdialog" aria-modal="true" aria-label="Remove step?"><button id="yes">Remove</button></div>`; });
r = await run({ verb: 'click', query: 'Remove step' });
check(!r.ok && r.code === 'confirmation_required', 'destructive press still needs confirm');
r = await run({ verb: 'click', query: 'Remove step', confirm: (r as { confirm?: string }).confirm });
const rc = r as { changes?: { dialogOpened?: string }; awaiting?: string };
check(r.ok && rc.changes?.dialogOpened === 'Remove step?' && rc.awaiting === 'confirm-dialog' && !!$('#yes'), 'the app confirm dialog opens and is left for the person');
$('#portal').innerHTML = '';
tap.dispose();
function Checked() {
  const [on2, setOn] = React.useState(false);
  return React.createElement('label', { className: 'fx-switchrow' }, React.createElement('input', { id: 'rsw', type: 'checkbox', role: 'switch', checked: on2, onChange: (e: { target: HTMLInputElement }) => setOn(e.target.checked) }), React.createElement('span', { className: 'fx-switchrow__label' }, 'Auto deploy'));
}
await act(async () => { createRoot($('#react2')).render(React.createElement(Checked)); });
await act(async () => { r = await run({ verb: 'toggle', query: 'Auto deploy', value: true }); });
check(r.ok && ($('#rsw') as HTMLInputElement).checked && (r as { changes?: { state?: { checked?: boolean } } }).changes?.state?.checked === true, 'a React-controlled switch flips and reports its value');
const keys: string[] = [];
for (const t of ['keydown', 'beforeinput', 'input', 'keyup', 'change']) $('#name').addEventListener(t, () => keys.push(t));
r = await run({ verb: 'type', query: 'Build name', value: 'v2' });
check(r.ok && keys.join() === 'keydown,beforeinput,input,change,keyup' && (r as { changes?: { state?: { value?: string } } }).changes?.state?.value === 'v2', `typing fires key, input and change events (got ${keys.join()})`);

console.log(`${fail ? '✗' : '✓'} ui-driver DOM: ${ok} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
