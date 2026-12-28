/* ------------------------------------------------------------------ the skin preview: every element on one screen */

/** The preview's sample dialog while it is open over the page, as the last draw made it; null otherwise. */
let skinOverlay = null;
/** Back to desktop, drawn over the page (beside the windows) while the skin preview is open. */
let skinBack = null;

/** A card of the preview: a heading and what it holds. */
const sampleCard = (kind, label, ...body) => el('section', 'fx-card', { 'aria-label': label, 'data-axf-sample': kind },
  el('div', 'fx-card__head', {}, el('h3', 'fx-heading', {}, label)),
  el('div', 'fx-card__body fx-stack', {}, ...body));

/** A field of the preview, in the framework's field: its label, the control, then its hint or error. */
function sampleField(f) {
  const id = `amberx-sample-${f.id}`;
  const common = { id, 'data-axf-target': `${shown.skins.screen.address}/setting:sample-${f.id}`, 'aria-label': f.label };
  if (f.kind === 'check') {
    const box = el('input', 'fx-check', { ...common, type: 'checkbox' });
    box.checked = f.value === true;
    return el('label', 'fx-checkrow', {}, box, words(f.label));
  }
  if (f.kind === 'switch') {
    const input = el('input', 'fx-switch__input', { ...common, type: 'checkbox', role: 'switch' });
    input.checked = f.value === true;
    return el('label', 'fx-switchrow', {},
      el('span', 'fx-switchrow__text', {}, el('span', 'fx-switchrow__label', {}, f.label), el('span', 'fx-switchrow__hint', {}, f.hint)),
      el('span', 'fx-switch', {}, input, el('span', 'fx-switch__track', { 'aria-hidden': 'true' }, el('span', 'fx-switch__thumb', {}))));
  }
  if (f.kind === 'choice') {
    const seg = el('div', 'fx-seg', { role: 'radiogroup', 'aria-label': f.label, 'data-axf-target': common['data-axf-target'] });
    const opts = f.options.map((o) => el('button', `fx-seg__opt${o === f.value ? ' is-on' : ''}`, { type: 'button', role: 'radio', 'aria-checked': String(o === f.value) }, o));
    // a choice of one: the press moves the pick, here on the page only (a specimen keeps nothing)
    for (const b of opts) b.addEventListener('click', () => { for (const x of opts) { x.classList.toggle('is-on', x === b); x.setAttribute('aria-checked', String(x === b)); } });
    seg.append(...opts);
    return el('div', 'fx-field', {}, el('span', 'fx-field__label', {}, f.label), seg);
  }
  let control;
  if (f.kind === 'select') {
    // the framework's drop-down; a specimen keeps nothing, so a pick only moves it here on the page
    control = deskPick({ id: common.id, label: f.label, className: 'fx-field__input', address: common['data-axf-target'], options: f.options.map((o) => ({ id: o, label: o })), value: f.value });
  } else if (f.kind === 'area') {
    control = el('textarea', 'fx-input fx-field__input', { ...common, rows: '2' });
    control.value = f.value;
  } else {
    control = el('input', 'fx-input fx-field__input', { ...common, type: 'text', value: f.value, placeholder: f.placeholder });
    control.disabled = f.disabled === true;
  }
  return el('div', `fx-field${f.error ? ' is-error' : ''}`, {},
    el('label', 'fx-field__label', { for: id }, f.label), control,
    ...(f.error ? [el('p', 'fx-field__error', { role: 'alert' }, f.error)] : f.hint ? [el('p', 'fx-field__hint', {}, f.hint)] : []));
}


/**
 * The preview's sample of the desktop under the skin tried on (desk-skin@1): two windows, one on top and one behind,
 * each with its title bar, window buttons, a menu bar and, in the one on top, a status bar with badges; icons on a
 * wallpaper; the dock with an open app marked. Drawn with the desktop's own pieces, so it is exactly what the skin
 * does to them. A picture only: nothing in it is pressed. Under it, every part in words and whose it is.
 */
function sampleDesktop(screen) {
  const winButtons = () => el('div', 'amberx-lights', { 'aria-hidden': 'true' },
    el('span', 'amberx-light amberx-light--close', { 'data-fx-row': '' }, ...parts(icon('x'))),
    el('span', 'amberx-light amberx-light--min', { 'data-fx-row': '' }),
    el('span', 'amberx-light amberx-light--max', { 'data-fx-row': '' }));
  // (each sample window is a part of the skin preview's page, as its sample menu bar is)
  // axf-asset: page:amberx.skin-preview
  const sampleWindow = (id, label, glyph, front) => el('div', `fx-window ${front ? 'is-focused is-front' : 'is-behind'}`, { 'data-amberx-bar': 'medium' },
    el('div', 'fx-window__title', {}, winButtons(), el('span', 'amberx-titlebar', {}, art(glyph, toneOf(id)), el('span', 'fx-window__name', {}, label))),
    // axf-asset: page:amberx.skin-preview#menu
    el('div', 'fx-menubar', {}, el('div', 'fx-menubar__menus', {}, ...['File', 'View', 'Help'].map((m) => el('span', 'fx-menubar__btn', {}, m)))),
    el('div', 'fx-window__body', {},
      el('p', 'fx-text', {}, front ? 'The window on top.' : 'A window behind it.'),
      ...(front ? [el('div', 'fx-statusbadges', { 'data-axf-statusbar': '' },
        el('span', 'fx-statusbadge', { 'data-tone': 'accent' }, el('span', 'fx-statusbadge__name', {}, 'S1'), el('span', 'fx-statusbadge__text', {}, 'Running')),
        el('span', 'fx-statusbadge', {}, el('span', 'fx-statusbadge__name', {}, 'S2'), el('span', 'fx-statusbadge__text', {}, 'Waiting')))] : [])));
  const tile = (id, label, glyph) => el('span', 'amberx-tile', { 'data-fx-row': '' }, art(glyph, toneOf(id)), words(label, 'amberx-tile__label'));
  const dockItem = (id, glyph, state) => el('span', `amberx-dock__item ${state}`, { 'data-fx-row': '' }, el('span', 'amberx-dock__art', {}, art(glyph, toneOf(id))), el('span', 'amberx-dock__dot', {}));
  const desk = el('div', 'amberx-skindesk amberx-wallpreview', { role: 'img', 'aria-label': `The desktop in the ${screen.skin.name} skin: two windows, one on top and one behind, icons, a menu bar, a status bar and the dock` },
    el('div', 'amberx-skindesk__icons', {}, tile('files', 'Files', 'folder'), tile('build-studio', 'Build Studio', 'layers'), tile('pipeline', 'Pipeline', 'package')),
    sampleWindow('pipeline', 'Pipeline', 'package', false),
    sampleWindow('build-studio', 'Build Studio', 'layers', true),
    el('div', 'amberx-dockrow', {}, el('div', 'amberx-dock', {},
      dockItem('files', 'folder', ''), dockItem('pipeline', 'package', 'is-open'), dockItem('build-studio', 'layers', 'is-open is-top'))));
  stampWall(desk, { kind: 'look' });
  const list = el('dl', 'fx-facts', {}, ...(screen.skin.desk ?? []).flatMap((d) => [el('dt', 'fx-facts__label', {}, d.label), el('dd', 'fx-facts__value', {}, d.from === 'skin' ? d.says : 'The framework\'s own')]));
  return sampleCard('desktop', 'The desktop', desk, list);
}
