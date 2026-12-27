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

