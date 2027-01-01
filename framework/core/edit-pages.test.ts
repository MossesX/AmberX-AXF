/**
 * edit-pages@1: the one way a page is wired for edit mode.
 *
 *   npx -y tsx framework/core/edit-pages.test.ts
 *
 * Fails when:
 *   - a kind of block, a tab of a nav, or a group or tool of a toolbar is not a piece, or a grid's rows or a state
 *     block are
 *   - a piece's id is not made from the page's own ids, or an edit is lost when the page's data changes
 *   - a tab leaves its tab group, a tool its toolbar, or a section goes into itself
 *   - a fixed piece is handed to edit mode, moved, renamed or given a look
 *   - a page with no edits comes back changed, or the page handed in is changed
 *   - edit mode itself (amberx-edit) does not take the screen as it is made, or draws another order than the page
 *   - a problem is not said in words: no id, no name, an id twice, a fixed piece not on the page or with no reason
 */
import { appEditView, normalizeScreen, type AppEdits } from './amberx-edit';
import { PAGE_BLOCKS, PAGE_CONTRACT, PAGE_KIND, pageProblems, type PageBlock, type PageDoc } from './engines/page';
import { applyPageEdits, editPageProblems, editPlacesOf, editScreenOf, type PageEdits } from './edit-pages';

let passed = 0;
let failed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const press = (id: string, label = `Do ${id}`) => ({ id, label, command: 'timer.show' });
const row = (id: string, name: string) => ({ id, cells: [{ text: name }] });
/** A page with every kind of block, each with an id and a name. `rows` is its data. */
const good = (rows = [row('r1', 'Tea'), row('r2', 'Eggs')]): PageDoc => ({
  $axf: PAGE_CONTRACT, kind: PAGE_KIND, screen: 'timer', title: 'Timers', address: 'view:amberx-desktop/panel:timer',
  blocks: [
    { kind: 'nav', id: 'tabs', label: 'Views', items: [
      { id: 'all', label: 'All', on: true, action: press('all') },
      { id: 'done', label: 'Done', action: press('done') },
      { id: 'more', label: 'More', items: [{ id: 'old', label: 'Old ones', action: press('old') }] },
    ] },
    { kind: 'head', id: 'head', title: 'Timers', text: 'Every timer.' },
    { kind: 'note', id: 'paused', title: 'Paused', text: 'One is paused.' },
    { kind: 'toolbar', id: 'tools', label: 'Filter', groups: [
      { label: 'Status', items: [press('running', 'Running'), { kind: 'search', id: 'q', label: 'Search', value: '', action: press('search') }] },
      { label: 'Sort', items: [press('newest', 'Newest'), { kind: 'text', id: 'count', text: `${rows.length} timers` }] },
    ] },
    { kind: 'badges', id: 'slots', label: 'Slots', items: [{ id: 's1', label: '1', text: 'free' }] },
    { kind: 'grid', id: 'list', label: 'Timers', columns: [{ id: 'name', label: 'Name' }], rows, empty: { kind: 'state', state: 'empty', title: 'No timers', text: 'Start one.' } },
    { kind: 'facts', id: 'totals', label: 'Totals', items: [{ label: 'Running', value: String(rows.length) }] } as PageBlock,
    { kind: 'section', id: 'history', title: 'History', blocks: [
      { kind: 'text', id: 'history-words', label: 'About history', text: 'What ran before.' } as PageBlock,
      { kind: 'section', id: 'older', title: 'Older', blocks: [{ kind: 'text', id: 'older-words', label: 'About older ones', text: 'Last year.' } as PageBlock] },
    ] },
    { kind: 'form', id: 'new', label: 'New timer', fields: [{ id: 'name', kind: 'text', label: 'Name' }], actions: [press('start')] },
    { kind: 'state', state: 'empty', title: 'Nothing else', text: 'That is all.' },
    { kind: 'text', id: 'foot', label: 'Footnote', text: 'Times are local.' } as PageBlock,
    { kind: 'actions', id: 'ends', label: 'Page presses', items: [press('clear')] } as PageBlock,
    { kind: 'skins', id: 'looks', label: 'Looks', sheet: 'skins.css', groups: [{ id: 'g', label: 'All', cards: [{ id: 'coral', name: 'Coral', side: 'light' }] }] },
  ],
});
const APP = { app: 'timer' };
const ids = (s: { parts: Array<{ id: string }> }) => s.parts.map((p) => p.id);
const blockIds = (p: PageDoc) => p.blocks.map((b) => (b as { id?: string }).id ?? b.kind);
const find = (p: PageDoc, id: string): any => {
  const walk = (list: any[]): any => { for (const b of list) { if (b.id === id) return b; const hit = b.kind === 'section' ? walk(b.blocks) : null; if (hit) return hit; } return null; };
  return walk(p.blocks as any[]);
};

/* ---- the page of the test is a good page@1 ---- */
check('the test page is a page a port can draw', pageProblems(good()).length === 0, pageProblems(good()));
check('the test page has every kind of block', PAGE_BLOCKS.every((k) => JSON.stringify(good()).includes(`"kind":"${k}"`)));

/* ---- each kind of block is a piece ---- */
const screen = editScreenOf(good(), APP);
const part = (id: string) => screen.parts.find((p) => p.id === id);
for (const [id, region, kind] of [
  ['tabs', 'top', 'part'], ['head', 'top', 'part'], ['tools', 'top', 'part'], ['slots', 'top', 'part'],
  ['paused', 'main', 'part'], ['list', 'main', 'part'], ['totals', 'main', 'part'], ['history', 'main', 'section'], ['new', 'main', 'part'],
  ['foot', 'main', 'part'], ['ends', 'main', 'part'], ['looks', 'main', 'part'],
  ['history-words', 'history', 'part'], ['older', 'history', 'section'], ['older-words', 'older', 'part'],
] as const) {
  check(`the ${id} block is a piece (${kind}) in ${region}`, part(id)?.region === region && part(id)?.kind === kind, part(id));
}
check('every tab of a nav is a piece, a row of its own tab group', ['tabs.all', 'tabs.done', 'tabs.more'].every((id) => part(id)?.region === 'tabs' && part(id)?.kind === 'row'), screen.parts.filter((p) => p.region === 'tabs'));
check('an entry of a tab\'s drop-down is not a piece', !ids(screen).some((id) => id.endsWith('.old')));
check('every group of a toolbar is a piece of its toolbar', part('tools.group-status')?.region === 'tools' && part('tools.group-sort')?.region === 'tools');
check('every tool of a toolbar is a piece, a row of its group', part('tools.running')?.region === 'tools.group-status' && part('tools.q')?.kind === 'row' && part('tools.newest')?.region === 'tools.group-sort' && part('tools.count')?.region === 'tools.group-sort');
check('rows of data in a grid are not pieces', !ids(screen).some((id) => id === 'r1' || id.endsWith('.r1')));
check('a state block is not a piece (the page\'s own, nor a grid\'s empty one)', screen.parts.length === 24 && !screen.parts.some((p) => /nothing else|no timers/i.test(p.label)), screen.parts.length);
check('the regions: top, main, one for each section, and one for each tab group, toolbar and group',
  same(screen.regions.map((r) => r.id), ['top', 'main', 'tabs', 'tools', 'tools.group-status', 'tools.group-sort', 'history', 'older']), screen.regions);
check('a name is the block\'s title or label', part('head')?.label === 'Timers' && part('list')?.label === 'Timers' && part('history')?.label === 'History' && part('tabs.done')?.label === 'Done' && part('tools.q')?.label === 'Search');
check('a tool that is only words is called by its words', part('tools.count')?.label === '2 timers');
check('a folded section ships collapsed', editScreenOf({ ...good(), blocks: [{ kind: 'section', id: 's', title: 'S', folded: true, blocks: [] }] }, APP).parts[0]?.collapsed === true && part('history')?.collapsed === undefined);
check('a plugin\'s page names the plugin as the owner; the app\'s own names none', editScreenOf(good(), { app: 'timer', plugin: 'notes' }).parts.every((p) => p.owner === 'notes') && screen.parts.every((p) => p.owner === undefined));
check('a toolbar group with an id of its own is called by it', editScreenOf({ ...good(), blocks: [{ kind: 'toolbar', id: 't', label: 'T', groups: [{ id: 'g1', label: 'Status', items: [] } as any] }] }, APP).parts.some((p) => p.id === 't.group-g1'));

/* ---- edit mode takes it as it is ---- */
const normal = normalizeScreen('timer', screen);
check('edit mode takes the screen whole: every region and every piece', normal?.regions.length === screen.regions.length && same(ids(normal!), ids(screen)) && normal!.parts.every((p, i) => p.region === screen.parts[i]!.region && p.label === screen.parts[i]!.label && p.kind === screen.parts[i]!.kind));

/* ---- ids are the page's own: the same on every draw, and after the data changes ---- */
check('the same page gives the same pieces on every draw', same(editScreenOf(good(), APP), editScreenOf(good(), APP)));
const other = good([row('r9', 'Rice'), row('r1', 'Tea'), row('r3', 'Pasta')]);
check('a page whose data changes keeps its piece ids', same(ids(editScreenOf(other, APP)), ids(screen)));

const key = (id: string) => `timer/${id}`;
const edits: PageEdits = {
  parts: {
    [key('list')]: { label: 'My timers', look: { background: { light: 'surface2', dark: 'surface2' }, space: 'lg' } },
    [key('history')]: { label: 'Before', collapsed: true },
    [key('tabs.done')]: { label: 'Finished' },
    [key('tools.q')]: { label: 'Find', look: { size: 'sm' } },
    [key('head')]: { label: 'All timers' },
    [key('totals')]: { collapsed: true },
    [key('gone')]: { label: 'Was here' },
  },
  arrange: {
    main: [key('new'), key('list'), key('paused'), key('totals'), key('history'), key('foot'), key('ends'), key('looks'), key('gone')],
    tabs: [key('tabs.done'), key('tabs.all'), key('tabs.more')],
    'tools.group-status': [key('tools.newest'), key('tools.running'), key('tools.q')],
  },
};
const before = JSON.stringify(good());
const handed = good();
const editsBefore = JSON.stringify(edits);
const page = applyPageEdits(handed, edits);
check('the page handed in is never changed, nor the edits', JSON.stringify(handed) === before && JSON.stringify(edits) === editsBefore);
check('an edited page is still a page a port can draw', pageProblems(page).length === 0, pageProblems(page));
check('a saved name is on the piece: a label, a title, a tab, a tool', find(page, 'list').label === 'My timers' && find(page, 'head').title === 'All timers' && find(page, 'history').title === 'Before'
  && find(page, 'tabs').items[0].label === 'Finished' && find(page, 'tools').groups[0].items.find((t: any) => t.id === 'q').label === 'Find');
check('a saved fold is on the section', find(page, 'history').folded === true && find(handed, 'history').folded === undefined);
check('a fold of a piece that is not a section is stamped on it', find(page, 'totals').edit?.collapsed === true);
check('a saved look is on the piece, as ids and as the skin\'s tokens', same(find(page, 'list').edit, { look: { background: { light: 'surface2', dark: 'surface2' }, space: 'lg' }, tokens: { light: { background: '--fx-surface2' }, dark: { background: '--fx-surface2' }, space: '--fx-dens-gap-lg' } }), find(page, 'list').edit);
check('a look that is not one of the skin\'s is not put on the page', applyPageEdits(good(), { parts: { [key('list')]: { look: { background: { light: '#ff0000' }, space: '40px' } as any } } }).blocks.every((b: any) => b.edit === undefined));
check('the saved order is on the page: top first, then main as arranged; a state block keeps its place',
  same(blockIds(page), ['tabs', 'head', 'tools', 'slots', 'new', 'list', 'paused', 'totals', 'history', 'state', 'foot', 'ends', 'looks']), blockIds(page));
check('the saved order of the tabs is on the nav', same(find(page, 'tabs').items.map((t: any) => t.id), ['done', 'all', 'more']));
check('a tool moved to another group of its toolbar is there, and gone from where it was', same(find(page, 'tools').groups.map((g: any) => g.items.map((t: any) => t.id)), [['newest', 'running', 'q'], ['count']]));
check('an edit of a piece that is gone is left out', !JSON.stringify(page).includes('Was here') && !JSON.stringify(page).includes('"gone"'));
check('the data of the page is as it was', same(find(page, 'list').rows, find(handed, 'list').rows) && same(find(page, 'list').empty, find(handed, 'list').empty));

/* ---- a page whose data changes keeps its edits ---- */
const later = applyPageEdits(other, edits);
check('a page whose data changes keeps its edits: names, order, folds, looks', find(later, 'list').label === 'My timers' && find(later, 'list').rows.length === 3 && find(later, 'history').folded === true
  && same(blockIds(later), blockIds(page)) && same(find(later, 'tabs').items.map((t: any) => t.id), ['done', 'all', 'more']) && find(later, 'list').edit?.look?.space === 'lg');
const without = { ...good(), blocks: good().blocks.filter((b: any) => b.id !== 'new' && b.id !== 'tabs') };
const back = applyPageEdits(without, edits);
check('a piece that is gone for now takes nothing with it: the others keep their edits', same(blockIds(back), ['head', 'tools', 'slots', 'list', 'paused', 'totals', 'history', 'state', 'foot', 'ends', 'looks']) && find(back, 'list').label === 'My timers', blockIds(back));
check('and its edit fits again when it is back', same(blockIds(applyPageEdits(good(), edits)), blockIds(page)) && JSON.stringify(edits) === editsBefore);
const grown = good();
(grown.blocks as any[]).splice(5, 0, { kind: 'text', id: 'news', label: 'News', text: 'New here.' });
check('a block the edits have not seen is drawn after the arranged ones of its region', same(blockIds(applyPageEdits(grown, edits)).slice(-2), ['looks', 'news']), blockIds(applyPageEdits(grown, edits)));

/* ---- edit mode draws the same order as the page ---- */
const view = appEditView({ id: 'timer', label: 'Timer' }, { nav: null, menu: null, sections: [], screen }, { layout: {}, menus: [], nav: [], containers: [], parts: edits.parts, arrange: edits.arrange } as AppEdits, { on: true, picked: null });
const drawn = (region: string) => view.screen!.regions.find((r) => r.id === region)!.parts.map((p) => p.id);
check('edit mode draws the pieces in the order the page has them', same([...drawn('top'), ...drawn('main')], blockIds(page).filter((id) => id !== 'state'))
  && same(drawn('tabs'), ['tabs.done', 'tabs.all', 'tabs.more']) && same(drawn('tools.group-status'), ['tools.newest', 'tools.running', 'tools.q']) && same(drawn('tools.group-sort'), ['tools.count']),
  [drawn('top'), drawn('main')]);
check('edit mode calls each piece by its saved name', view.pieces.find((p) => p.id === 'part:timer/list')?.label === 'My timers' && view.pieces.find((p) => p.id === 'part:timer/tabs.done')?.name === 'Finished row');

/* ---- a tab never leaves its tab group ---- */
const places = editPlacesOf(good(), APP);
check('a tab may sit only in its own tab group', same(places['tabs.all'], ['tabs']));
check('a tool may sit only in the groups of its own toolbar, a group only in its toolbar', same(places['tools.q'], ['tools.group-status', 'tools.group-sort']) && same(places['tools.group-sort'], ['tools']));
check('a block may go to the top, the main part or a section, never into a tab group or a toolbar', same(places.list, ['top', 'main', 'history', 'older']));
check('a section never goes into itself, nor into a section inside it', same(places.history, ['top', 'main']) && same(places.older, ['top', 'main', 'history']));
const twoNavs = (): PageDoc => ({ ...good(), blocks: [
  { kind: 'nav', id: 'a', label: 'A', items: [{ id: 'one', label: 'One', action: press('one') }, { id: 'two', label: 'Two', action: press('two') }] },
  { kind: 'nav', id: 'b', label: 'B', items: [{ id: 'three', label: 'Three', action: press('three') }] },
  { kind: 'toolbar', id: 't', label: 'T', groups: [{ label: 'G', items: [press('go')] }] },
  { kind: 'toolbar', id: 'u', label: 'U', groups: [{ label: 'H', items: [press('stop')] }] },
  { kind: 'section', id: 's', title: 'S', blocks: [{ kind: 'section', id: 'in', title: 'In', blocks: [] }] },
  { kind: 'section', id: 'z', title: 'Z', blocks: [] },
] });
const strayed = applyPageEdits(twoNavs(), { arrange: {
  b: ['timer/a.one', 'timer/b.three'], main: ['timer/a.two', 'timer/t.go', 'timer/s', 'timer/z'], 'u.group-h': ['timer/t.go', 'timer/u.stop'], u: ['timer/t.group-g', 'timer/u.group-h'],
  in: ['timer/s'], s: ['timer/a', 'timer/in'], a: ['timer/z'],
} });
check('a tab never leaves its tab group: not to another one, not to the page', same(find(strayed, 'a').items.map((t: any) => t.id), ['one', 'two']) && same(find(strayed, 'b').items.map((t: any) => t.id), ['three']) && !strayed.blocks.some((b: any) => b.id === 'two'));
check('a tool never leaves its toolbar, nor a group', same(find(strayed, 't').groups.map((g: any) => g.items.map((x: any) => x.id)), [['go']]) && same(find(strayed, 'u').groups.map((g: any) => g.items.map((x: any) => x.id)), [['stop']]));
check('a section is never put into itself, and a block never into a tab group', find(strayed, 's') !== null && find(strayed, 'in') !== null && find(strayed, 'z') !== null && strayed.blocks.some((b: any) => b.id === 'z') && JSON.stringify(strayed).split('"id":"s"').length === 2);
check('a block does go into a section when it is moved there', find(strayed, 's').blocks[0].id === 'a' && !strayed.blocks.some((b: any) => b.id === 'a'), find(strayed, 's').blocks.map((b: any) => b.id));
const swapped = applyPageEdits(twoNavs(), { arrange: { s: ['timer/z'], z: ['timer/s'] } });
check('two sections put into each other: the first move counts, nothing is lost', find(swapped, 's').blocks.some((b: any) => b.id === 'z') && swapped.blocks.some((b: any) => b.id === 's') && !swapped.blocks.some((b: any) => b.id === 'z')
  && ['a', 'b', 't', 'u', 's', 'in', 'z'].every((id) => JSON.stringify(swapped).split(`"id":"${id}"`).length === 2));

/* ---- a fixed piece cannot be moved ---- */
const fixed = [{ piece: 'head', reason: 'The title is the app\'s name.' }, { piece: 'tabs.all', reason: 'The first tab is always All.' }, { piece: 'history', reason: 'History stays at the end.' }];
const fixedScreen = editScreenOf(good(), { app: 'timer', fixed });
check('a fixed piece is not handed to edit mode', !ids(fixedScreen).includes('head') && !ids(fixedScreen).includes('tabs.all') && !ids(fixedScreen).includes('history') && fixedScreen.parts.length === screen.parts.length - 3);
check('what is inside a fixed section can still be edited', ids(fixedScreen).includes('history-words') && fixedScreen.regions.some((r) => r.id === 'history'));
check('a fixed piece has no place it can be moved to', editPlacesOf(good(), { app: 'timer', fixed }).head === undefined);
const held = applyPageEdits(good(), {
  parts: { [key('head')]: { label: 'Mine', look: { space: 'lg' } }, [key('history')]: { collapsed: true }, [key('history-words')]: { label: 'Renamed inside' } },
  arrange: { top: [key('slots'), key('tools'), key('head'), key('tabs')], tabs: [key('tabs.done'), key('tabs.more'), key('tabs.all')], older: [key('history')], main: [key('history'), key('list')] },
}, { fixed });
check('a fixed piece cannot be moved: the others move around it', same(blockIds(held).slice(0, 4), ['slots', 'head', 'tools', 'tabs']) && same(find(held, 'tabs').items.map((t: any) => t.id), ['all', 'done', 'more']), [blockIds(held), find(held, 'tabs').items.map((t: any) => t.id)]);
check('a fixed section stays where it is', blockIds(held).indexOf('history') === blockIds(good()).indexOf('history') && find(held, 'older').blocks.length === 1);
check('a fixed piece is not renamed, folded or given a look', find(held, 'head').title === 'Timers' && find(held, 'head').edit === undefined && find(held, 'history').folded === undefined);
check('an edit inside a fixed section is applied', find(held, 'history-words').label === 'Renamed inside');

/* ---- no edits means no change ---- */
const plain = good();
check('a page with no edits comes back the same', applyPageEdits(plain, null) === plain && applyPageEdits(plain, undefined) === plain && applyPageEdits(plain, {}) === plain && applyPageEdits(plain, { parts: {}, arrange: {} }) === plain);
check('edits of pieces that are all gone change nothing', same(applyPageEdits(good(), { parts: { [key('gone')]: { label: 'X' } }, arrange: { main: [key('gone')], nowhere: [key('list')] } }), good()));
check('edits of another owner change nothing', same(applyPageEdits(good(), { parts: { 'other/list': { label: 'X' } }, arrange: { main: ['other/new', 'other/list'] } }), good()));
check('a plugin\'s page takes the edits saved under the plugin', (applyPageEdits(good(), { parts: { 'notes/list': { label: 'X' } } }, { app: 'desk', plugin: 'notes' }).blocks as any[]).find((b) => b.id === 'list').label === 'X');
check('a rename alone leaves the order of the page as it is', same(blockIds(applyPageEdits({ ...good(), blocks: [...good().blocks].reverse() }, { parts: { [key('list')]: { label: 'X' } } })), blockIds(good()).reverse()));

/* ---- each problem said in words ---- */
check('a wired page has no problems', editPageProblems(good(), fixed).length === 0, editPageProblems(good(), fixed));
const broken: PageDoc = { ...good(), blocks: [
  { kind: 'head', title: 'No id here' },
  { kind: 'text', id: 'words', text: 'No name here.' },
  { kind: 'nav', id: 'tabs', label: 'Views', items: [{ id: '', label: 'No id', action: press('x') } as any, { id: 'b', label: '', action: press('y') } as any] },
  { kind: 'toolbar', id: 'tools', label: 'Tools', groups: [{ label: 'Group', items: [{ id: '', label: 'No id', command: 'timer.show' } as any, { kind: 'text', id: 't1', text: '' } as any] }, { label: '', items: [] }] },
  { kind: 'grid', id: 'tabs', label: 'Twice', columns: [{ id: 'c', label: 'C' }], rows: [] },
  { kind: 'form', id: 'Tools.Group-Group', label: 'Reads the same', fields: [] },
  { kind: 'section', id: 'main', title: 'Main', blocks: [] },
  { kind: 'section', id: 'a/b', title: 'Slash', blocks: [] },
  { kind: 'state', state: 'empty', title: '', text: '' } as any,
] };
const problems = editPageProblems(broken, [{ piece: 'nope', reason: 'Because.' }, { piece: 'words', reason: '' }, { piece: '' } as any, { piece: 'words', reason: 'again' }]);
const says = (...words: string[]) => problems.some((p) => words.every((w) => p.includes(w)));
check('a block with no id is said', says('blocks[0] head', 'a block needs an id'), problems);
check('a block with no name is said', says('blocks[1] text "words"', 'needs a name', 'a title or a label'), problems);
check('a tab with no id is said', says('blocks[2] nav tab[0]', 'a tab needs an id'), problems);
check('a tab with no name is said', says('blocks[2] nav tab[1] "b"', 'a tab needs a name'), problems);
check('a tool with no id is said', says('blocks[3] toolbar group[0] tool[0]', 'a tool needs an id'), problems);
check('a tool with no name is said', says('blocks[3] toolbar group[0] tool[1] "t1"', 'a tool needs a name'), problems);
check('a toolbar group with no label is said', says('blocks[3] toolbar group[1]', 'a toolbar group needs a label'), problems);
check('an id that is there twice is said, with both places', says('the id "tabs" is there twice', 'blocks[2] nav', 'blocks[4] grid'), problems);
check('two ids that read the same to edit mode are said', says('there twice', '"tools.group-group" and "Tools.Group-Group"'), problems);
check('an id that is the name of a place is said', says('blocks[6] section', 'top, main'), problems);
check('an id edit mode cannot take is said', says('blocks[7] section', '"a/b"', 'cannot take'), problems);
check('a state block is never a problem', !says('state'), problems);
check('a fixed piece that is not on the page is said', says('the fixed piece "nope" is not on the page'), problems);
check('a fixed piece with no reason is said', says('the fixed piece "words" needs a reason'), problems);
check('a fixed entry that names no piece, and one listed twice, are said', says('fixed[2]', 'names its piece') && says('"words" is listed twice'), problems);
check('a fixed list that is not a list is said', editPageProblems(good(), { piece: 'head' } as any).some((p) => p.includes('fixed is a list')));
check('something that is not a page is said, not thrown', editPageProblems(null as any).length === 1 && editPageProblems({} as any)[0]!.includes('blocks'));
check('every problem is words', problems.every((p) => typeof p === 'string' && p.length > 20) && problems.length === 15, problems);
check('a page with problems is still read: what has an id is a piece, the rest is left out', same(ids(editScreenOf(broken, APP)), ['words', 'tabs', 'tabs.b', 'tools', 'tools.group-group', 'tools.t1']), ids(editScreenOf(broken, APP)));
check('and it is never broken by its edits', pageProblems(applyPageEdits(broken, { parts: { [key('words')]: { label: 'X' } }, arrange: { main: [key('words')], top: [key('tools'), key('tabs')] } })).length === pageProblems(broken).length);

console.log(`edit-pages@1: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
