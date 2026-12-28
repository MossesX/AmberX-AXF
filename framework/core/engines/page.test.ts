/**
 * page@1: a plugin's or an app's own page, as data.
 *
 *   npx -y tsx framework/core/engines/page.test.ts
 *
 * Fails when:
 *   - a page a port could not draw gets through (no title, an unknown block, a press with no command, a grid row with
 *     the wrong number of cells, a chip that is a colour with no word, a drop-down inside a drop-down)
 *   - a good page is refused, or one answered through the shell (which carries the shell's frame) is
 *   - a press is missed when the presses of a page are listed (a row's menu, an opened row, the dialog)
 *   - an address made for a piece of a page is not a console-control@1 address
 *   - a phone is not drawn as a phone, or a refresh is taken outside what a port allows
 */
import { PAGE_ANIMS, PAGE_BLOCKS, PAGE_CONTRACT, PAGE_KIND, PAGE_NARROW, PAGE_REFRESH, pageActions, pageAddress, pageNarrow, pageProblems, pageRefresh, type PageDoc } from './page';
import { parseAddress } from './console-control';

let passed = 0;
let failed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)}` : ''}`);
}

const base = 'view:amberx-desktop/panel:notes/tab:page=timer';
const press = (id: string, command = 'timer.show', more: Record<string, unknown> = {}) => ({ id, label: `Do ${id}`, command, ...more });
const good = (): PageDoc => ({
  $axf: PAGE_CONTRACT, kind: PAGE_KIND, screen: 'timer', title: 'Timers', address: base, asset: 'page:timer.screen', refresh: 5,
  blocks: [
    { kind: 'nav', id: 'nav', label: 'Timers', items: [
      { id: 'all', label: 'All', on: true, action: press('all') },
      { id: 'more', label: 'More', badge: 2, items: [{ id: 'old', label: 'Old ones', action: press('old') }, { separator: true }, { id: 'new', label: 'New', action: press('new', 'timer.start') }] },
    ] },
    { kind: 'head', title: 'Timers', text: 'Every timer.', actions: [press('start', 'timer.start', { tone: 'primary' })] },
    { kind: 'note', tone: 'warning', text: 'One is over.', actions: [press('stop', 'timer.stop')] },
    { kind: 'toolbar', id: 'tools', label: 'Filter', groups: [{ label: 'Status', caption: 'Status', items: [
      press('running', 'timer.filter', { on: true }), { kind: 'search', id: 'q', label: 'Search', value: '', action: press('search', 'timer.search') },
      { kind: 'select', id: 'kind', label: 'Kind', value: '', options: [{ id: '', label: 'Every kind' }], action: press('kind', 'timer.filter') }, { kind: 'text', id: 't', text: '3 running' },
    ] }] },
    { kind: 'badges', id: 'slots', label: 'Slots', items: [{ id: 's1', label: '1', text: 'free' }, { id: 's2', label: '2', text: 'tea', ticker: 'tea, 3 minutes left', anim: 'running', action: press('slot', 'timer.slot') }] },
    { kind: 'grid', id: 'list', label: 'Timers', columns: [{ id: 'name', label: 'Name', size: 'main', sort: press('sort', 'timer.sort'), sorted: 'asc' }, { id: 'state', label: 'State', size: 'narrow' }],
      rows: [{ id: 'a', cells: [{ text: 'Tea', sub: '3 min' }, { chip: { label: 'Running', anim: 'running' } }], action: press('open', 'timer.open'), open: true, flash: true, anim: 'running',
        menu: [press('stop', 'timer.stop', { confirm: 'Stop it?' }), { separator: true }, { id: 'more', label: 'More', items: [press('copy', 'timer.copy')] }],
        detail: [{ kind: 'facts', items: [{ label: 'Left', value: '3 min', chip: { label: 'Soon', tone: 'warning' } }] }, { kind: 'actions', items: [press('again', 'timer.again')] }] }],
      empty: { kind: 'state', state: 'empty', title: 'No timers', text: 'Start one.', actions: [press('first', 'timer.start')] }, more: press('more', 'timer.more') },
    { kind: 'section', id: 'sec', title: 'New', fold: press('fold', 'timer.fold'), blocks: [
      { kind: 'form', id: 'new', label: 'New timer', inline: true, fields: [
        { id: 'name', kind: 'text', label: 'Name', required: true }, { id: 'minutes', kind: 'number', label: 'Minutes', value: 5, save: press('save', 'timer.set') },
        { id: 'kind', kind: 'select', label: 'Kind', options: [{ id: 'tea', label: 'Tea' }] }, { id: 'loud', kind: 'check', label: 'Loud', value: true }, { id: 'note', kind: 'area', label: 'Note' },
      ], actions: [press('add', 'timer.start', { fields: ['name', 'minutes'] })] },
      { kind: 'text', text: 'Saved on axHub.', tone: 'muted' },
    ] },
    { kind: 'skins', id: 'looks', label: 'Skins', sheet: 'skins.css?k=3', groups: [{ id: 'pro', label: 'Professional', cards: [
      { id: 'harbor', name: 'Harbor', line: 'Crisp blue.', side: 'system', on: true, chips: [{ label: 'In use', tone: 'success' }], action: press('look', 'timer.look'), actions: [press('use', 'timer.use', { tone: 'primary' })], menu: [press('hide', 'timer.hide')] },
    ] }], empty: { kind: 'state', state: 'empty', title: 'No skins', text: 'Clear the search.' } },
  ],
  dialog: { id: 'ask', title: 'Stop it?', size: 'small', blocks: [{ kind: 'text', text: 'It stops now.' }], actions: [press('yes', 'timer.stop')], close: press('close', 'timer.close') },
});

check('a good page has nothing wrong with it', pageProblems(good()).length === 0, pageProblems(good()));
check('a page that came through the shell (the shell\'s frame in $axf) is still a page', pageProblems({ ...good(), $axf: 'amberx-shell@1' }).length === 0);
{
  const withSkins = (patch: Record<string, unknown>) => { const d = good() as any; const b = d.blocks.find((x: any) => x.kind === 'skins'); Object.assign(b, patch); return pageProblems(d); };
  check('a skins block wears the host\'s own skins.css only', withSkins({ sheet: 'https://elsewhere.example/x.css' }).some((p) => p.includes('sheet')) && withSkins({ sheet: 'skins.css' }).length === 0);
  check('a skin card needs a side, and a large look shows one card', withSkins({ groups: [{ id: 'g', label: 'G', cards: [{ id: 'harbor', name: 'Harbor', side: 'sideways' }] }] }).some((p) => p.includes('side is light'))
    && withSkins({ size: 'large', groups: [{ id: 'g', label: 'G', cards: [{ id: 'a1', name: 'A', side: 'light' }, { id: 'b1', name: 'B', side: 'dark' }] }] }).some((p) => p.includes('one card')));
  check('every press of a skin card is a press of the page', ['look', 'use', 'hide'].every((id) => pageActions(good()).some((a) => a.id === id && a.command.startsWith('timer.'))));
}
check('every block kind is in the good page, or is one a port knows', PAGE_BLOCKS.every((k) => JSON.stringify(good()).includes(`"kind":"${k}"`)), PAGE_BLOCKS.filter((k) => !JSON.stringify(good()).includes(`"kind":"${k}"`)));

const bad = (change: (d: any) => void): string[] => { const d: any = good(); change(d); return pageProblems(d); };
const refused: Array<[string, (d: any) => void, RegExp]> = [
  ['not a page', (d) => { d.kind = 'panes'; }, /kind must be "page"/],
  ['no title', (d) => { d.title = ''; }, /needs a title/],
  ['no address', (d) => { delete d.address; }, /console-control address/],
  ['a screen that is no id', (d) => { d.screen = 'My Page'; }, /screen is the id/],
  ['an unknown block', (d) => { d.blocks.push({ kind: 'iframe', src: 'x' }); }, /a block's kind is one of/],
  ['a press with no command', (d) => { d.blocks[1].actions[0].command = ''; }, /full id of a registered command/],
  ['a press whose command is not a full id', (d) => { d.blocks[1].actions[0].command = 'start'; }, /full id of a registered command/],
  ['a press with no label', (d) => { delete d.blocks[1].actions[0].label; }, /needs a label/],
  ['a nav entry with nothing to press', (d) => { delete d.blocks[0].items[0].action; }, /needs a press or a drop-down/],
  ['a drop-down inside a drop-down', (d) => { d.blocks[0].items[1].items[0].items = []; }, /not another drop-down/],
  ['a toolbar with no label', (d) => { delete d.blocks[3].label; }, /needs a label/],
  ['a badge that says nothing', (d) => { d.blocks[4].items[0].text = ''; }, /a badge needs/],
  ['an animation nobody knows', (d) => { d.blocks[4].items[1].anim = 'disco'; }, /anim is one of/],
  ['a row with a cell too few', (d) => { d.blocks[5].rows[0].cells.pop(); }, /one cell per column/],
  ['the same row twice', (d) => { d.blocks[5].rows.push({ ...d.blocks[5].rows[0] }); }, /is there twice/],
  ['a chip that is a colour with no word', (d) => { d.blocks[5].rows[0].cells[1].chip = { tone: 'danger' }; }, /never a colour alone/],
  ['two columns that both take the room', (d) => { d.blocks[5].columns[1].size = 'main'; }, /not two/],
  ['a submenu in a submenu', (d) => { d.blocks[5].rows[0].menu[2].items.push({ id: 'deeper', label: 'Deeper', items: [] }); }, /not another submenu/],
  ['a field of a kind nobody draws', (d) => { d.blocks[6].blocks[0].fields[0].kind = 'date'; }, /kind is one of/],
  ['a press that sends a field the form does not have', (d) => { d.blocks[6].blocks[0].actions[0].fields = ['nope']; }, /does not have/],
  ['a state that says nothing', (d) => { d.blocks[5].empty.text = ''; }, /what happened/],
  ['a dialog that cannot be closed', (d) => { delete d.dialog.close; }, /closes it/],
  ['a refresh every half second', (d) => { d.refresh = 0.5; }, /refresh is a whole number/],
  ['an asset that is no ref', (d) => { d.asset = 'build studio'; }, /asset is a ref/],
];
for (const [name, change, re] of refused) { const p = bad(change); check(`refused: ${name}`, p.some((x) => re.test(x)), p); }
check('what is not an object is refused in plain words', pageProblems(null)[0] === 'a page is an object' && pageProblems('x').length === 1);
check('a page with a hundred things wrong says the first twenty', pageProblems({ kind: 'page', screen: 'x', title: 'X', address: 'view:x', blocks: Array.from({ length: 100 }, () => ({ kind: 'nope' })) }).length === 20);

const acts = pageActions(good());
const ids = acts.map((a) => `${a.id}:${a.command}`);
for (const want of ['all:timer.show', 'old:timer.show', 'new:timer.start', 'start:timer.start', 'stop:timer.stop', 'running:timer.filter', 'search:timer.search', 'kind:timer.filter', 'slot:timer.slot', 'sort:timer.sort', 'open:timer.open', 'copy:timer.copy', 'again:timer.again', 'first:timer.start', 'more:timer.more', 'fold:timer.fold', 'save:timer.set', 'add:timer.start', 'yes:timer.stop', 'close:timer.close']) {
  check(`the presses of a page list ${want}`, ids.includes(want), ids);
}
check('a text in a toolbar is not a press', !acts.some((a) => (a as any).kind === 'text'));

for (const [kind, id] of [['button', 'add'], ['row', 'p-123'], ['grid', 'plans'], ['toolbar', 'nav'], ['setting', 'new-plan title'], ['step', 's/1']] as const) {
  const a = pageAddress(kind === 'row' ? `${base}/grid:plans` : kind === 'step' ? `${base}/grid:plans/row:x` : base, kind, id);
  let ok = true;
  try { parseAddress(a); } catch { ok = false; }
  check(`an address for a ${kind} is a console-control@1 address`, ok && !/\s/.test(a), a);
}
check('an id with nothing usable in it still makes an address', pageAddress(base, 'button', '///').endsWith('/button:x'));

check('a phone is drawn as a phone, a laptop is not, no width is not', pageNarrow(390) && pageNarrow(PAGE_NARROW - 1) && !pageNarrow(PAGE_NARROW) && !pageNarrow(1440) && !pageNarrow(0) && !pageNarrow(undefined) && !pageNarrow(NaN));
check('a refresh is kept inside what a port allows', pageRefresh(5) === 5 && pageRefresh(0.2) === PAGE_REFRESH.min && pageRefresh(100000) === PAGE_REFRESH.max && pageRefresh(0) === null && pageRefresh('5') === null && pageRefresh(-1) === null);
check('the animations name what is going on: building, CI, merging and landing among them', ['building', 'ci', 'merging', 'landed', 'splitting', 'fixing', 'running', 'failed', 'waiting'].every((a) => (PAGE_ANIMS as readonly string[]).includes(a)));
const before = JSON.stringify(good());
const d = good(); pageProblems(d); pageActions(d);
check('nothing is changed in the page it is given', JSON.stringify(d) === before);

console.log(`page@1: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
