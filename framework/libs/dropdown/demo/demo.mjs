/**
 * The drop-down library's demo page (dropdown@1): every state, drawn with the framework's own drop-down
 * (framework/core/dropdown.mjs, served as /dropdown.mjs) and the framework's classes only. Served by framework/spec/dropdown-demo.mts, which
 * also walks it in a browser at phone and computer sizes, light and dark.
 */
import { askYesNo, createDropdown, tellMessage } from '/dropdown.mjs';

const root = document.getElementById('demo');
const said = document.createElement('p');
said.className = 'fx-text fx-muted';
said.setAttribute('role', 'status');
said.id = 'demo-said';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
const field = (label, hint, dd, error) => {
  const box = el('div', `fx-field${error ? ' is-error' : ''}`);
  const id = dd.el.id;
  const lab = el('label', 'fx-field__label', label); lab.htmlFor = id;
  box.append(lab, dd.el);
  if (error) box.append(el('p', 'fx-field__error', error));
  else if (hint) box.append(el('p', 'fx-field__hint', hint));
  return box;
};
const card = (title, ...kids) => { const c = el('section', 'fx-card fx-stack'); c.append(el('h2', 'fx-text', title), ...kids); return c; };
const tell = (what) => (v) => { said.textContent = `${what}: ${Array.isArray(v) ? (v.join(', ') || 'none') : (v || 'none')}`; };

const COUNTRIES = ['Argentina', 'Australia', 'Austria', 'Belgium', 'Brazil', 'Canada', 'Chile', 'China', 'Colombia', 'Denmark', 'Egypt', 'Finland', 'France', 'Germany', 'Greece', 'India', 'Indonesia', 'Ireland', 'Israel', 'Italy', 'Japan', 'Kenya', 'Mexico', 'Netherlands', 'New Zealand', 'Nigeria', 'Norway', 'Peru', 'Poland', 'Portugal', 'South Africa', 'South Korea', 'Spain', 'Sweden', 'Switzerland', 'Thailand', 'Türkiye', 'Ukraine', 'United Kingdom', 'United States', 'Vietnam'];
const LONG = 'A choice whose words are much longer than the field is wide, so they are cut short with an ellipsis and read whole by a screen reader';

const mk = (id, o) => createDropdown({ id, address: `setting:demo-${id}`, ...o });
const one = mk('one', { label: 'Size', options: [{ value: 's', label: 'Small' }, { value: 'm', label: 'Medium' }, { value: 'l', label: 'Large' }], value: 'm', onChange: tell('Size') });
const none = mk('none', { label: 'Folder', none: 'No folder', placeholder: 'Choose a folder', options: ['Inbox', 'Work', 'Home'], value: '', onChange: tell('Folder') });
const groups = mk('groups', {
  label: 'Food', value: 'apple', onChange: tell('Food'),
  options: [
    { value: 'apple', label: 'Apple', group: 'Fruit', icon: '●', hint: 'Crisp and sweet' }, { value: 'banana', label: 'Banana', group: 'Fruit', icon: '●', disabled: true, hint: 'Out of stock' },
    { value: 'cherry', label: 'Cherry', group: 'Fruit', icon: '●' }, { value: 'carrot', label: 'Carrot', group: 'Vegetables', icon: '■' }, { value: 'pea', label: 'Pea', group: 'Vegetables', icon: '■' }, { value: 'long', label: LONG, group: 'Vegetables' },
  ],
  iconText: (i) => i,
});
const search = mk('search', { label: 'Country', placeholder: 'Choose a country', options: COUNTRIES, value: '', onChange: tell('Country') });
const many = mk('many', { label: 'Days', multiple: true, none: 'No days', options: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], value: ['Monday', 'Friday'], onChange: tell('Days') });
const loading = mk('loading', { label: 'Projects', loading: true, options: [], placeholder: 'Choose a project' });
const empty = mk('empty', { label: 'Builds', options: [], empty: 'No builds yet: start one in Build Studio', placeholder: 'Choose a build' });
const off = mk('off', { label: 'Plan', options: ['Free', 'Pro'], value: 'Free', disabled: true });
const bad = mk('bad', { label: 'Region', options: ['Europe', 'Americas', 'Asia'], value: '', placeholder: 'Choose a region', invalid: true, required: true, describedBy: 'demo-bad-err', onChange: tell('Region') });
const time = mk('time', { kind: 'time', label: 'Start', time: { step: 30, from: '08:00', to: '18:00' }, value: '09:30', onChange: tell('Start') });
const date = mk('date', { kind: 'date', label: 'Due', value: '2026-12-27', placeholder: 'Choose a day', onChange: tell('Due') });

const scrollBox = el('div', 'fx-card fx-stack');
scrollBox.id = 'demo-scrollbox';
scrollBox.style.maxHeight = 'calc(var(--fx-row-h) * 4)';
scrollBox.style.overflow = 'auto';
scrollBox.append(el('p', 'fx-text fx-muted', 'This box scrolls. The list below opens over its edge and is never cut off.'));
const inBox = mk('inbox', { label: 'Colour', options: ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet'], value: 'Blue', sheet: false, onChange: tell('Colour') });
scrollBox.append(field('Colour', 'Inside a scrolling box', inBox), el('p', 'fx-text fx-muted', 'More text under it, so the box scrolls.'), el('p', 'fx-text fx-muted', 'And a little more.'));

const ask = el('button', 'fx-btn', 'Ask a yes-or-no question'); ask.type = 'button'; ask.id = 'demo-ask';
ask.addEventListener('click', async () => { const yes = await askYesNo({ title: 'Delete this build?', message: 'The build and its notes are removed. This cannot be undone.', yes: 'Delete', no: 'Keep', danger: true }); said.textContent = yes ? 'Answered: delete' : 'Answered: keep'; });
const msg = el('button', 'fx-btn', 'Show a message'); msg.type = 'button'; msg.id = 'demo-msg';
msg.addEventListener('click', async () => { await tellMessage({ title: 'Saved', message: 'Your change is saved on axHub.' }); said.textContent = 'Message closed'; });
const row = el('div', 'fx-row'); row.append(ask, msg);

root.append(
  el('h1', 'fx-text', 'Drop-downs'), said,
  card('Choose one', field('Size', 'One choice', one), field('Folder', 'With a None choice', none), field('Food', 'Groups, icons, hints, a disabled choice and very long words', groups)),
  card('Long lists and many choices', field('Country', 'A long list: it has a search box; on a phone it opens as a sheet', search), field('Days', 'Many choices', many)),
  card('States', field('Projects', 'Loading', loading), field('Builds', 'Nothing to choose from', empty), field('Plan', 'Turned off', off), field('Region', '', bad, 'Choose a region to go on')),
  card('Time and date', field('Start', 'A time', time), field('Due', 'A day', date)),
  scrollBox,
  card('Questions and messages', el('p', 'fx-text fx-muted', 'They stand in for the browser\'s confirm and alert.'), row),
);
document.getElementById('demo-bad')?.setAttribute('aria-describedby', 'demo-bad-err');
root.querySelector('.fx-field.is-error .fx-field__error')?.setAttribute('id', 'demo-bad-err');
