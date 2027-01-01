/**
 * desktop-toolbar@1: the one shared toolbar. The model (`desktop-toolbar.ts`) and the piece that draws it
 * (`apps/devconsole/desk/toolbar.mjs`, with `toolbar.css`).
 *
 *   npx -y tsx framework/core/desktop-toolbar.test.ts
 *
 * The model: groups in order; a button group marks the one in use; a button says its value; a toggle; a menu; the
 * search box; tools for ticked rows show only when something is ticked; badges; every tool has an address and a
 * command; what is wrong with a list, in plain words; what fits at a width and what goes into More, and back.
 * The piece: the real `toolbar.mjs` run on a small page of the test's own (elements, attributes, focus, a caret,
 * widths), with the framework's real drop-down rules for More and menus. The bar at the top and at the bottom from the
 * same list; a narrow window puts what does not fit into More and a wide one brings it back, the same tools the model
 * says; the search box keeps its words and its caret through an update and through a draw; an update never closes an
 * open menu; icons, names or both are the skin's (the stylesheet reads the look's stamp); every tool is reached by
 * keyboard and carries the command voice presses.
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DESKTOP_TOOLBAR, TOOLBAR_PLACES, TOOLBAR_WORDS, TOOL_KINDS, fitToolbar, moreRows, toolBadge, toolbarPlace, toolbarPress, toolbarProblems, toolbarShow, toolbarView, toolsOf,
  type ToolbarInput, type ToolbarView,
} from './desktop-toolbar';
import { toolbarStyle } from './engines/components';
import { TOOLBAR_DEFAULTS, parseWhen } from './engines/toolbar-rules.mjs';
import { partProblems, partsOf } from '../../apps/devconsole/page-parts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const read = (p: string) => readFileSync(join(repo, p), 'utf8');

let n = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  n += 1;
  if (ok) return;
  failed += 1;
  console.error(`✗ ${name}${detail ? `: ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ what an app lists */

/** The Rules app's tools, as an app would list them: nothing but groups of tools. */
const RULES: ToolbarInput = {
  id: 'main', label: 'Rules tools', address: 'view:rules',
  groups: [
    { id: 'make', label: 'New', tools: [
      { kind: 'button', id: 'add', label: 'New rule', icon: 'plus', command: 'rules.add', priority: 900 },
      { kind: 'button', id: 'import', label: 'Import', icon: 'upload', command: 'rules.import', priority: 200 },
    ] },
    { id: 'find', label: 'Find', tools: [
      { kind: 'search', id: 'search', label: 'Search rules', command: 'rules.search', value: 'state:search', placeholder: 'Search rules' },
    ] },
    { id: 'view', label: 'View', tools: [
      { kind: 'choice', id: 'density', label: 'Rows', command: 'rules.density', value: 'state:density', priority: 300, options: [{ id: 'compact', label: 'Compact', icon: 'rows' }, { id: 'comfortable', label: 'Comfortable', icon: 'list' }] },
      { kind: 'value', id: 'sort', label: 'Sort', icon: 'sort', command: 'rules.sort', value: 'state:sort', priority: 400, options: [{ id: 'name', label: 'Name' }, { id: 'changed', label: 'Last changed' }] },
      { kind: 'toggle', id: 'off-too', label: 'Show rules that are off', icon: 'eye', command: 'rules.show-off', on: 'state:showOff', priority: 250 },
      { kind: 'value', id: 'scope', label: 'Scope', command: 'rules.scope', value: 'state:scope', priority: 150 },
    ] },
    { id: 'ticked', label: 'Ticked rules', when: 'selection.count>0', tools: [
      { kind: 'button', id: 'turn-off', label: 'Turn off', icon: 'pause', command: 'rules.turn-off', args: { ticked: true }, badge: 'state:selection.count', priority: 800 },
      { kind: 'button', id: 'delete', label: 'Delete', icon: 'trash', command: 'rules.delete', danger: true, enabledWhen: '!selection.locked', priority: 700 },
    ] },
    { id: 'other', label: 'More to do', tools: [
      { kind: 'menu', id: 'export', label: 'Export', icon: 'download', priority: 100, badge: 'state:exports', items: [
        { id: 'json', label: 'As a file', command: 'rules.export', args: { as: 'file' } },
        { id: 'copy', label: 'Copy as text', command: 'rules.export', args: { as: 'text' } },
        { id: 'ticked', label: 'Only the ticked ones', command: 'rules.export', args: { ticked: true }, when: 'selection.count>0' },
      ] },
      { kind: 'button', id: 'help', label: 'Help', icon: 'help', command: 'rules.help', overflow: 'always' },
    ] },
  ],
};
const COMMANDS = ['rules.add', 'rules.import', 'rules.search', 'rules.density', 'rules.sort', 'rules.show-off', 'rules.scope', 'rules.turn-off', 'rules.delete', 'rules.export', 'rules.help'];
const NONE = { search: '', density: 'compact', sort: 'name', showOff: false, scope: 'Every app', selection: { count: 0 }, exports: 0 };
const TICKED = { ...NONE, selection: { count: 3 }, exports: 2 };
const at = (state: unknown, place: 'top' | 'bottom' | 'none' = 'top') => toolbarView(RULES, { place, state });
const tool = (v: ToolbarView, id: string) => toolsOf(v).find((t) => t.id === id);

/* ------------------------------------------------------------------ the model */

{
  check('the contract has a name, the six kinds of tool and the three places', DESKTOP_TOOLBAR === 'desktop-toolbar@1' && same(TOOL_KINDS, ['button', 'choice', 'value', 'toggle', 'menu', 'search']) && same(TOOLBAR_PLACES, ['top', 'bottom', 'none']));
  check('the list an app hands in has nothing wrong with it', same(toolbarProblems(RULES, { place: 'top', commands: COMMANDS }), []), toolbarProblems(RULES, { place: 'top', commands: COMMANDS }).join('; '));
  check('it stands on the framework\'s toolbar rules: More is their word, a when is their term', TOOLBAR_WORDS.more === TOOLBAR_DEFAULTS.overflow.label && parseWhen('selection.count>0') !== null);

  const v = at(NONE);
  check('groups in order, each with its tools in order', same(v.groups.map((g) => [g.id, g.tools.map((t) => t.id)]), [['make', ['add', 'import']], ['find', ['search']], ['view', ['density', 'sort', 'off-too', 'scope']], ['other', ['export', 'help']]]), JSON.stringify(v.groups.map((g) => [g.id, g.tools.map((t) => t.id)])));
  check('a group says what it is', same(v.groups.map((g) => g.label), ['New', 'Find', 'View', 'More to do']));
  check('a button is an icon from the skin\'s pack and a name', tool(v, 'add')?.icon === 'plus' && tool(v, 'add')?.label === 'New rule' && tool(v, 'add')?.kind === 'button');

  const density = tool(v, 'density');
  check('a button group marks the one in use, and only that one', same(density?.options?.map((x) => [x.id, x.on]), [['compact', true], ['comfortable', false]]));
  check('the other one is marked once it is in use', same(tool(at({ ...NONE, density: 'comfortable' }), 'density')?.options?.map((x) => x.on), [false, true]));
  check('each of its buttons runs the group\'s command with its own id', same(density?.options?.map((x) => [x.command, x.args]), [['rules.density', { value: 'compact' }], ['rules.density', { value: 'comfortable' }]]));

  check('a button says its value: what the list is sorted by', tool(v, 'sort')?.valueLabel === 'Name' && tool(at({ ...NONE, sort: 'changed' }), 'sort')?.valueLabel === 'Last changed');
  check('a button that says its value and opens its options has them as rows', same(tool(v, 'sort')?.rows?.map((r) => [r.value, r.label, r.hint]), [['sort:name', 'Name', TOOLBAR_WORDS.inUse], ['sort:changed', 'Last changed', undefined]]));
  check('a button that says its value and has no options says the words it was given', tool(v, 'scope')?.valueLabel === 'Every app' && !tool(v, 'scope')?.rows);
  check('a toggle is off, then on, and its press asks for the other', tool(v, 'off-too')?.on === false && same(tool(v, 'off-too')?.args, { on: true }) && tool(at({ ...NONE, showOff: true }), 'off-too')?.on === true && same(tool(at({ ...NONE, showOff: true }), 'off-too')?.args, { on: false }));
  check('a menu lists what works now', same(tool(v, 'export')?.rows?.map((r) => r.label), ['As a file', 'Copy as text']) && same(tool(at(TICKED), 'export')?.rows?.map((r) => r.label), ['As a file', 'Copy as text', 'Only the ticked ones']));
  check('the search box sits in the same bar, with its words', tool(v, 'search')?.kind === 'search' && tool(at({ ...NONE, search: 'theme' }), 'search')?.value === 'theme' && tool(v, 'search')?.placeholder === 'Search rules');

  check('tools for ticked rows are not there while nothing is ticked', !v.groups.some((g) => g.id === 'ticked') && !tool(v, 'turn-off') && !tool(v, 'delete'));
  const t = at(TICKED);
  check('they show once something is ticked, in their place among the groups', same(t.groups.map((g) => g.id), ['make', 'find', 'view', 'ticked', 'other']) && Boolean(tool(t, 'turn-off')) && Boolean(tool(t, 'delete')));
  check('and go again when nothing is', !at({ ...TICKED, selection: { count: 0 } }).groups.some((g) => g.id === 'ticked'));
  check('a tool that cannot be pressed now is there and off', tool(t, 'delete')?.enabled === true && tool(at({ ...TICKED, selection: { count: 3, locked: true } }), 'delete')?.enabled === false);

  check('a small badge with a count on a tool', tool(t, 'turn-off')?.badge === 3 && tool(t, 'turn-off')?.badgeLabel === '3' && tool(t, 'export')?.badge === 2);
  check('no badge at nothing', tool(v, 'export')?.badge === 0 && tool(v, 'export')?.badgeLabel === '' && toolBadge(-4, {}) === 0 && toolBadge('state:list', { list: ['a', 'b'] }) === 2 && toolBadge(7, {}) === 7);

  check('every tool has an address of its own', new Set(toolsOf(t).map((x) => x.address)).size === toolsOf(t).length && tool(t, 'add')?.address === 'view:rules/toolbar:main/button:add' && tool(t, 'search')?.address === 'view:rules/toolbar:main/field:search' && tool(t, 'export')?.address === 'view:rules/toolbar:main/menu:export' && t.more.address === 'view:rules/toolbar:main/menu:more');
  check('every tool has a command name so voice can press it', toolsOf(t).every((x) => (x.kind === 'menu' ? x.rows!.every((r) => COMMANDS.includes(r.command)) : x.options ? x.options.every((y) => COMMANDS.includes(y.command)) : COMMANDS.includes(x.command))));
  check('what a press runs: a button, a toggle, an option, a menu\'s item, the search with its words', same(toolbarPress(t, 'turn-off'), { command: 'rules.turn-off', args: { ticked: true } }) && same(toolbarPress(t, 'off-too'), { command: 'rules.show-off', args: { on: true } }) && same(toolbarPress(t, 'density:comfortable'), { command: 'rules.density', args: { value: 'comfortable' } }) && same(toolbarPress(t, 'export:copy'), { command: 'rules.export', args: { as: 'text' } }) && same(toolbarPress(t, 'search', 'theme'), { command: 'rules.search', args: { text: 'theme' } }));
  check('a tool that is not on the bar now, or is off, runs nothing', toolbarPress(v, 'delete') === null && toolbarPress(at({ ...TICKED, selection: { count: 1, locked: true } }), 'delete') === null && toolbarPress(v, 'nothing') === null && toolbarPress(v, 'export') === null);

  // where it sits is an input; this piece never decides it
  check('the bar at the top and at the bottom from the same list', at(NONE, 'top').place === 'top' && at(NONE, 'bottom').place === 'bottom' && same(at(NONE, 'top').groups, at(NONE, 'bottom').groups) && at(NONE, 'top').shown && at(NONE, 'bottom').shown);
  check('not shown when the layout engine says so: the same tools, nothing drawn', at(NONE, 'none').shown === false && at(NONE, 'none').place === 'none' && same(at(NONE, 'none').groups, at(NONE, 'top').groups));
  check('a bar with no tool that shows now is not drawn', toolbarView({ ...RULES, groups: [RULES.groups[3]] }, { place: 'top', state: NONE }).shown === false);
  check('a place that is not one of the three is said', toolbarPlace('left') === 'top' && toolbarProblems(RULES, { place: 'left' }).some((p) => /where the bar sits/.test(p)));

  // how it looks is the skin's
  check('icons, names or both are named from the skin\'s toolbar asset', toolbarShow('icons') === 'icons' && toolbarShow('labels') === 'names' && toolbarShow('icons-labels') === 'both' && toolbarShow(undefined) === 'both');
  check('the look stamps the skin\'s choice on the page as data-fx-toolbar', (['icons', 'labels', 'icons-labels'] as const).every((variant) => toolbarStyle({ variant, align: 'start', groups: [], showSearch: false }).attrs['data-fx-toolbar'] === variant));
}

/* what is wrong with a list, in plain words */
{
  const bad = (groups: unknown, extra: Record<string, unknown> = {}) => toolbarProblems({ id: 'main', label: 'Tools', address: 'view:x', groups, ...extra }, { commands: ['x.go'] });
  const has = (problems: string[], re: RegExp) => problems.some((p) => re.test(p));
  check('a tool with no command is refused: voice could not press it', has(bad([{ id: 'a', tools: [{ kind: 'button', id: 'go', label: 'Go' }] }]), /the tool go has no command: every tool has one, so voice can press it/));
  check('a command that is not registered is said', has(bad([{ id: 'a', tools: [{ kind: 'button', id: 'go', label: 'Go', command: 'x.gone' }] }]), /names the command x\.gone, which is not registered/));
  check('a tool with no name is said', has(bad([{ id: 'a', tools: [{ kind: 'button', id: 'go', command: 'x.go' }] }]), /the tool go needs a name/));
  check('a tool listed twice is said', has(bad([{ id: 'a', tools: [{ kind: 'button', id: 'go', label: 'Go', command: 'x.go' }] }, { id: 'b', tools: [{ kind: 'button', id: 'go', label: 'Go', command: 'x.go' }] }]), /the tool go is listed twice/));
  check('a kind that is not a tool is said', has(bad([{ id: 'a', tools: [{ kind: 'slider', id: 'go', label: 'Go', command: 'x.go' }] }]), /must be one of: button, choice, value, toggle, menu, search/));
  check('a button group needs two options', has(bad([{ id: 'a', tools: [{ kind: 'choice', id: 'rows', label: 'Rows', command: 'x.go', value: 'a', options: [{ id: 'a', label: 'A' }] }] }]), /needs at least two options/));
  check('a menu needs items, each with a command', has(bad([{ id: 'a', tools: [{ kind: 'menu', id: 'm', label: 'M', items: [] }] }]), /needs its items/) && has(bad([{ id: 'a', tools: [{ kind: 'menu', id: 'm', label: 'M', items: [{ id: 'one', label: 'One' }] }] }]), /the item one of the tool m has no command/));
  check('a search box never goes into More, and a bar has one', has(bad([{ id: 'a', tools: [{ kind: 'search', id: 's', label: 'Search', command: 'x.go', overflow: 'always' }, { kind: 'search', id: 's2', label: 'Search', command: 'x.go' }] }]), /never goes into More/) && has(bad([{ id: 'a', tools: [{ kind: 'search', id: 's', label: 'Search', command: 'x.go' }, { kind: 'search', id: 's2', label: 'Search', command: 'x.go' }] }]), /more than one search box/));
  check('a when that is no term is said, and its tool is left out', has(bad([{ id: 'a', tools: [{ kind: 'button', id: 'go', label: 'Go', command: 'x.go', when: 'a b c' }] }]), /when must be a term/) && toolsOf(toolbarView({ id: 'main', label: 'T', address: 'view:x', groups: [{ id: 'a', tools: [{ kind: 'button', id: 'go', label: 'Go', command: 'x.go', when: 'a b c' }] }] }, { place: 'top' })).length === 0);
  check('a tool with something wrong is left out of the bar, never drawn half', same(toolsOf(toolbarView({ id: 'main', label: 'T', address: 'view:x', groups: [{ id: 'a', tools: [{ kind: 'button', id: 'ok', label: 'Fine', command: 'x.go' }, { kind: 'button', id: 'no', label: 'No command' } as never] }] }, { place: 'top' })).map((x) => x.id), ['ok']));
  check('a toolbar with no id, name or page is said', toolbarProblems({ groups: [] }).length === 3 && toolbarProblems(null).length === 1);
}

/* ------------------------------------------------------------------ what fits: More, by the window's width */

const WIDTHS: Record<string, number> = { add: 100, import: 90, search: 160, density: 200, sort: 120, 'off-too': 180, scope: 140, 'turn-off': 110, delete: 90, export: 100, help: 80 };
const MORE_W = 70;
{
  const v = at(TICKED);
  const fit = (width: number) => fitToolbar(v, { width, widths: WIDTHS, more: MORE_W });
  const wide = fit(4000);
  check('a wide window: everything is on the bar but what is only ever in More', same(wide.more, ['help']) && wide.bar.length === 10 && wide.hasMore);
  const noHelp = toolbarView({ ...RULES, groups: RULES.groups.map((g) => ({ ...g, tools: g.tools.filter((t) => t.id !== 'help') })) }, { place: 'top', state: TICKED });
  check('with room for every tool there is no More at all', same(fitToolbar(noHelp, { width: 1290, widths: WIDTHS, more: MORE_W }), { bar: toolsOf(noHelp).map((t) => t.id), more: [], hasMore: false }));
  check('one pixel short and the first tool goes, with More taking its own room', same(fitToolbar(noHelp, { width: 1289, widths: WIDTHS, more: MORE_W }).more, ['export']));
  check('the order tools go into More: what is only ever there, then the lower priority first', same(v.fold, ['help', 'export', 'scope', 'import', 'off-too', 'density', 'sort', 'delete', 'turn-off', 'add']), v.fold.join());
  check('the search box never goes into More', !v.fold.includes('search') && fit(10).bar.includes('search') && !moreRows(v, fit(10).more).some((r) => /search/i.test(r.value)));
  const narrow = fit(700);
  check('on a narrow window what does not fit goes into More', narrow.hasMore && same(narrow.more, ['import', 'density', 'off-too', 'scope', 'export', 'help']) && same(narrow.bar, ['add', 'search', 'sort', 'turn-off', 'delete']), JSON.stringify(narrow));
  const sum = narrow.bar.reduce((w, id) => w + WIDTHS[id], MORE_W);
  check('what stays fits beside the More button', sum <= 700, String(sum));
  check('it comes back when the window is wide again: the width alone says what fits', same(fit(4000), wide) && same(fit(700), narrow));
  check('narrower still, more goes; the tools for ticked rows and New rule go last', same(fit(450).bar, ['add', 'search', 'turn-off']) && same(fit(420).bar, ['add', 'search']) && same(fit(200).bar, ['search']));
  const rows = moreRows(v, narrow.more);
  check('More lists the tools that went, in the bar\'s order, each as it is', same(rows.map((r) => [r.value, r.label, r.hint ?? '', r.group ?? '']), [['import', 'Import', '', ''], ['density:compact', 'Compact', 'In use', 'Rows'], ['density:comfortable', 'Comfortable', '', 'Rows'], ['off-too', 'Show rules that are off', 'Off', ''], ['scope', 'Scope', 'Every app', ''], ['export:json', 'As a file', '', 'Export'], ['export:copy', 'Copy as text', '', 'Export'], ['export:ticked', 'Only the ticked ones', '', 'Export'], ['help', 'Help', '', '']]), JSON.stringify(rows.map((r) => [r.value, r.label, r.hint ?? '', r.group ?? ''])));
  const tiny = moreRows(v, fit(200).more);
  check('a button group in More keeps its mark: the one in use says so', same(rows.filter((r) => r.group === 'Rows').map((r) => [r.label, r.hint]), [['Compact', 'In use'], ['Comfortable', undefined]]));
  check('a badge goes into More with its tool', tiny.find((r) => r.value === 'turn-off')?.label === 'Turn off (3)');
  check('a pick in More runs the same command the tool does', same(toolbarPress(v, 'export:copy'), { command: 'rules.export', args: { as: 'text' } }) && tiny.find((r) => r.value === 'delete')?.command === 'rules.delete' && tiny.find((r) => r.value === 'delete')?.danger === true);
  check('gaps between tools and between groups count', fitToolbar(noHelp, { width: 1290, widths: WIDTHS, more: MORE_W, gap: 4 }).hasMore && fitToolbar(noHelp, { width: 1290 + 9 * 4 + 4 * 12, widths: WIDTHS, more: MORE_W, gap: 4, groupGap: 12 }).hasMore === false);
}

/* ------------------------------------------------------------------ the piece that draws it: the real toolbar.mjs on a small page */

type Listener = (e: Record<string, unknown>) => void;
class Node {
  tagName: string; attrs = new Map<string, string>(); children: Node[] = []; parentNode: Node | null = null; text = '';
  style: Record<string, unknown> = { setProperty() {}, removeProperty() {} }; dataset: Record<string, string> = {}; scrollTop = 0; scrollHeight = 0; clientHeight = 0; offsetHeight = 0;
  listeners = new Map<string, Listener[]>(); disabled = false; _value = ''; selectionStart = 0; selectionEnd = 0; doc: Doc;
  constructor(doc: Doc, tag: string) { this.doc = doc; this.tagName = tag.toUpperCase(); }
  get className() { return this.attrs.get('class') ?? ''; } set className(v: string) { this.attrs.set('class', v); }
  get id() { return this.attrs.get('id') ?? ''; } set id(v: string) { this.attrs.set('id', v); }
  get hidden() { return this.attrs.has('hidden'); } set hidden(v: boolean) { if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }
  get value() { return this._value; } set value(v: string) { this._value = String(v); this.selectionStart = this.selectionEnd = this._value.length; }
  get textContent(): string { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.text; }
  set textContent(v: string) { for (const c of this.children) c.parentNode = null; this.children = []; this.text = String(v); }
  get classList() { const self = this; const list = () => self.className.split(/\s+/).filter(Boolean); return { contains: (c: string) => list().includes(c), toggle(c: string, on?: boolean) { const has = list().includes(c); const want = on ?? !has; self.className = (want ? [...list().filter((x) => x !== c), c] : list().filter((x) => x !== c)).join(' '); return want; }, add: (c: string) => { self.classList.toggle(c, true); }, remove: (c: string) => { self.classList.toggle(c, false); } }; }
  get isConnected(): boolean { let n: Node | null = this; while (n) { if (n === this.doc.body) return true; n = n.parentNode; } return false; }
  get firstChild() { return this.children[0] ?? null; }
  get childElementCount() { return this.children.length; }
  setAttribute(k: string, v: string) { this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string) { return this.attrs.has(k); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  toggleAttribute(k: string, on?: boolean) { const want = on ?? !this.attrs.has(k); if (want) this.attrs.set(k, ''); else this.attrs.delete(k); return want; }
  private take(c: Node | string): Node { const node = typeof c === 'string' ? Object.assign(new Node(this.doc, '#text'), { text: c }) : c; node.remove(); node.parentNode = this; return node; }
  append(...cs: (Node | string)[]) { for (const c of cs) this.children.push(this.take(c)); }
  prepend(...cs: (Node | string)[]) { this.children.unshift(...cs.map((c) => this.take(c))); }
  insertBefore(c: Node, ref: Node | null) { const node = this.take(c); const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(node); else this.children.splice(i, 0, node); return node; }
  replaceChildren(...cs: (Node | string)[]) { for (const c of [...this.children]) c.remove(); this.append(...cs); }
  replaceWith(c: Node) { const p = this.parentNode; if (!p) return; const i = p.children.indexOf(this); c.remove(); p.children[i] = c; c.parentNode = p; this.parentNode = null; this.doc.left(this); }
  remove() { const p = this.parentNode; if (!p) return; p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; this.doc.left(this); }
  contains(n: Node | null) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  closest(sel: string): Node | null { let n: Node | null = this; while (n) { if (n.matches(sel)) return n; n = n.parentNode; } return null; }
  matches(sel: string): boolean {
    return sel.split(',').some((one) => {
      const s = one.trim();
      const attr = /^\[([\w-]+)(?:=['"]?([^'"\]]*)['"]?)?\]$/.exec(s);
      if (attr) return attr[2] === undefined ? this.attrs.has(attr[1]) : this.attrs.get(attr[1]) === attr[2];
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      return this.tagName === s.toUpperCase();
    });
  }
  all(): Node[] { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel: string) { return this.all().filter((n) => n.matches(sel)); }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; }
  addEventListener(type: string, fn: Listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener(type: string, fn: Listener) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)); }
  /** an event at this node, going up through its parents like a real one */
  fire(type: string, init: Record<string, unknown> = {}) {
    let stopped = false;
    const e = { type, target: this, key: '', defaultPrevented: false, preventDefault() { e.defaultPrevented = true; }, stopPropagation() { stopped = true; }, ...init };
    for (let n: Node | null = this; n && !stopped; n = n.parentNode) for (const fn of n.listeners.get(type) ?? []) fn(e);
    return e;
  }
  dispatchEvent(e: { type: string }) { this.fire(e.type); return true; }
  click() { if (!this.disabled) this.fire('click'); }
  focus() { if (this.isConnected && !this.disabled) this.doc.activeElement = this; }
  blur() { if (this.doc.activeElement === this) this.doc.activeElement = this.doc.body; }
  setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b; }
  getBoundingClientRect() { const w = this.doc.widthOf(this); return { left: 0, top: 0, right: w, bottom: 30, width: w, height: 30, x: 0, y: 0 }; }
  scrollIntoView() {}
  /** what is in it, side by side: every piece of it that is shown and has a width of its own */
  get scrollWidth(): number { const walk = (n: Node): number => (n.hidden ? 0 : this.doc.widthOf(n) || n.children.reduce((w, c) => w + walk(c), 0)); return this.children.reduce((w, c) => w + walk(c), 0); }
  get clientWidth(): number { return this.doc.room; }
  get offsetWidth(): number { return this.doc.widthOf(this); }
}
class Doc {
  body: Node; activeElement: Node; room = 4000; widths: Record<string, number> = {}; defaultView: unknown = null;
  constructor() { this.body = new Node(this, 'body'); this.activeElement = this.body; }
  createElement(tag: string) { return new Node(this, tag); }
  createElementNS(_ns: string, tag: string) { return new Node(this, tag); }
  createTextNode(text: string) { return Object.assign(new Node(this, '#text'), { text }); }
  /** a node that left the page loses the keyboard, as in a browser */
  left(n: Node) { if (this.activeElement !== this.body && (n === this.activeElement || n.contains(this.activeElement)) && !this.activeElement.isConnected) this.activeElement = this.body; }
  /** a tool's width: the one the test gave its address */
  widthOf(n: Node) { const a = n.getAttribute('data-axf-target') ?? ''; const id = a.split(/[:/]/).pop() ?? ''; return a.endsWith('/menu:more') ? MORE_W : n.tagName === 'BUTTON' || n.tagName === 'INPUT' || n.classList.contains('fx-seg') ? this.widths[id] ?? 0 : 0; }
  querySelector(sel: string) { return this.body.querySelector(sel); }
  querySelectorAll(sel: string) { return this.body.querySelectorAll(sel); }
  getElementById(id: string) { return this.body.all().find((n) => n.id === id) ?? null; }
  addEventListener() {} removeEventListener() {}
}

/** The desktop's page for one test: the real toolbar.mjs with the helpers the other parts give it. */
async function page() {
  const doc = new Doc();
  doc.widths = { ...WIDTHS };
  const ran: [string, unknown, boolean][] = [];
  const timers: (() => void)[] = [];
  const micro: (() => void)[] = [];
  const observers: { fn: () => void; nodes: Set<Node> }[] = [];
  const win = {
    document: doc, innerWidth: 1200, innerHeight: 800, visualViewport: null,
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout: (i: number) => { if (i) timers[i - 1] = () => {}; },
    setInterval: () => 0, clearInterval: () => {}, requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
    Event: class { type: string; constructor(type: string) { this.type = type; } },
    addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), getComputedStyle: () => ({ getPropertyValue: () => '' }),
  };
  doc.defaultView = win;
  // the framework's real drop-down, drawing on this page
  const dropdown = await import('./dropdown.mjs');
  const el = (tag: string, className: string, attrs: Record<string, unknown> = {}, ...children: (Node | string)[]) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    node.append(...children);
    return node;
  };
  const icon = (name: string) => (name ? el('svg', 'fx-icon', { 'data-glyph': name, 'aria-hidden': 'true' }) : null);
  class ResizeObserver { fn: () => void; nodes = new Set<Node>(); constructor(fn: () => void) { this.fn = fn; observers.push(this); } observe(n: Node) { this.nodes.add(n); } unobserve(n: Node) { this.nodes.delete(n); } disconnect() { this.nodes.clear(); } }
  const source = read('apps/devconsole/desk/toolbar.mjs');
  const helpers = {
    document: doc, window: win, el, icon, icons: { id: 'pack' }, parts: (...nodes: unknown[]) => nodes.filter(Boolean),
    createDropdown: (o: Record<string, unknown>) => dropdown.createDropdown({ ...o, doc }),
    run: (command: string, args: unknown, quiet = false) => { ran.push([command, args, quiet]); return Promise.resolve({ ok: true }); },
    whenFree: (fn: () => void) => fn(), placeFocus: (n: Node) => n.focus(), busy: false, busyQuiet: false,
    queueMicrotask: (fn: () => void) => { micro.push(fn); }, getComputedStyle: () => ({ fontSize: '13px' }), setTimeout: win.setTimeout, clearTimeout: win.clearTimeout, ResizeObserver,
  };
  const made = new Function(...Object.keys(helpers), `${source}\nreturn { deskToolbar, withDeskToolbar, deskBars };`)(...Object.values(helpers)) as {
    deskToolbar: (view: ToolbarView, commands: Map<string, unknown>, o?: { window?: string }) => Node | null;
    withDeskToolbar: (view: ToolbarView, commands: Map<string, unknown>, body: Node, o?: { window?: string }) => Node;
    deskBars: Map<string, { el: Node; fit: () => void; isFolded: (id: string) => boolean }>;
  };
  const commands = new Map(COMMANDS.map((id) => [id, { id }]));
  const screen = doc.createElement('section');
  doc.body.append(screen);
  /** one draw of the whole page, the way the desktop draws: everything is made again and put in place of what was there */
  const draw = (view: ToolbarView) => {
    const list = el('div', 'rules-list', {}, 'the list');
    const frame = made.withDeskToolbar(view, commands, list);
    screen.replaceChildren(frame);
    for (const fn of micro.splice(0)) fn();
    return frame;
  };
  /** the window got this wide: the bar is measured again, as the page's observer does */
  const resize = (room: number) => { doc.room = room; for (const o of observers) if ([...o.nodes].some((x) => x.isConnected)) o.fn(); };
  const byAddress = (address: string) => doc.body.all().find((x) => x.getAttribute('data-axf-target') === address) ?? null;
  const onBar = () => [...made.deskBars.values()][0];
  const shownTools = (bar: Node) => bar.all().filter((x) => !x.closest('[hidden]') && x.getAttribute('data-axf-target') && (x.classList.contains('fx-seg') || ((x.tagName === 'BUTTON' || x.tagName === 'INPUT') && !x.classList.contains('fx-seg__opt') && !x.getAttribute('data-axf-target')!.endsWith('/menu:more')))).map((x) => x.getAttribute('data-axf-target')!.split(/[:/]/).pop()!);
  return { doc, made, commands, draw, resize, byAddress, onBar, shownTools, ran, timers, micro, dropdown };
}

async function main() {
{
  const p = await page();
  const B = 'view:rules/toolbar:main';
  const frame = p.draw(at(NONE));
  const bar = p.onBar().el;
  check('the piece draws one toolbar, named, with its address', bar.getAttribute('role') === 'toolbar' && bar.getAttribute('aria-label') === 'Rules tools' && bar.getAttribute('data-axf-toolbar') === 'main' && bar.getAttribute('data-axf-target') === B && bar.classList.contains('fx-toolbar'));
  const groups = bar.children.filter((c) => c.getAttribute('role') === 'group' && !c.hidden);
  check('groups in order, each named, with its tools in order', same(groups.map((g) => [g.getAttribute('data-axf-group'), g.getAttribute('aria-label')]), [['make', 'New'], ['find', 'Find'], ['view', 'View'], ['other', 'More to do']]) && same(p.shownTools(bar), ['add', 'import', 'search', 'density', 'sort', 'off-too', 'scope', 'export']), p.shownTools(bar).join());
  check('the bar is at the top: before the screen it belongs to', frame.getAttribute('data-place') === 'top' && frame.children[0] === bar && frame.children[1].className === 'rules-list' && bar.getAttribute('data-place') === 'top');

  const add = p.byAddress(`${B}/button:add`)!;
  check('a button: its icon from the skin\'s pack, its name, its command', add.tagName === 'BUTTON' && add.querySelector('.fx-icon')?.getAttribute('data-glyph') === 'plus' && add.querySelector('.fx-toolbtn__label')?.textContent === 'New rule' && add.getAttribute('data-axf-command') === 'rules.add' && add.getAttribute('aria-label') === 'New rule');
  add.click();
  check('pressing it runs its command', same(p.ran.pop(), ['rules.add', {}, false]));

  const compact = p.byAddress(`${B}/button:density-compact`)!;
  const comfy = p.byAddress(`${B}/button:density-comfortable`)!;
  check('a button group marks the one in use: to the eye and to a screen reader', compact.classList.contains('is-on') && compact.getAttribute('aria-pressed') === 'true' && !comfy.classList.contains('is-on') && comfy.getAttribute('aria-pressed') === 'false' && compact.parentNode!.getAttribute('role') === 'group' && compact.parentNode!.getAttribute('aria-label') === 'Rows');
  comfy.click();
  check('pressing the other one asks for it', same(p.ran.pop(), ['rules.density', { value: 'comfortable' }, false]));
  compact.click();
  check('pressing the one in use does nothing', p.ran.length === 0);
  p.draw(at({ ...NONE, density: 'comfortable' }));
  check('the mark moves when the shell says the other is in use, on the same two buttons', p.byAddress(`${B}/button:density-comfortable`) === comfy && comfy.classList.contains('is-on') && comfy.getAttribute('aria-pressed') === 'true' && !compact.classList.contains('is-on') && compact.getAttribute('aria-pressed') === 'false');

  const scope = p.byAddress(`${B}/button:scope`)!;
  check('a button says its value', scope.querySelector('.amberx-toolbar__value')?.textContent === 'Every app' && scope.getAttribute('aria-label') === 'Scope: Every app');
  const sort = p.byAddress(`${B}/button:sort`)!;
  check('what the list is sorted by is on its button, which opens the framework\'s drop-down', sort.classList.contains('fx-pick') && /Name/.test(sort.textContent) && /Sort/.test(sort.textContent) && sort.getAttribute('aria-haspopup') === 'listbox');
  const toggle = p.byAddress(`${B}/button:off-too`)!;
  check('a toggle says off', toggle.getAttribute('aria-pressed') === 'false' && !toggle.classList.contains('is-on'));
  toggle.click();
  check('pressing it asks for on', same(p.ran.pop(), ['rules.show-off', { on: true }, false]));
  p.draw(at({ ...NONE, showOff: true }));
  check('and it says on once the shell does', toggle.getAttribute('aria-pressed') === 'true' && toggle.classList.contains('is-on') && toggle.getAttribute('aria-label') === 'Show rules that are off: on');

  // tools for ticked rows
  check('no tool for ticked rows while nothing is ticked', !p.byAddress(`${B}/button:turn-off`) && !p.byAddress(`${B}/button:delete`));
  p.draw(at(TICKED));
  const off = p.byAddress(`${B}/button:turn-off`);
  check('they show once something is ticked, between View and the rest', Boolean(off) && Boolean(p.byAddress(`${B}/button:delete`)) && same(bar.children.filter((c) => c.getAttribute('role') === 'group' && !c.hidden).map((g) => g.getAttribute('data-axf-group')), ['make', 'find', 'view', 'ticked', 'other']));
  check('a small badge with the count on the tool, said to a screen reader too', off!.querySelector('.fx-toolbtn__badge')?.textContent === '3' && off!.querySelector('.fx-toolbtn__badge')?.hidden === false && off!.getAttribute('aria-label') === 'Turn off, 3');
  check('a tool that destroys is in the danger tone', p.byAddress(`${B}/button:delete`)!.classList.contains('fx-toolbtn--danger'));
  p.draw(at({ ...TICKED, selection: { count: 1 } }));
  check('the badge follows the count on the same button', p.byAddress(`${B}/button:turn-off`) === off && off!.querySelector('.fx-toolbtn__badge')?.textContent === '1');
  p.draw(at(NONE));
  check('and they go when nothing is ticked', !p.byAddress(`${B}/button:turn-off`) && !bar.children.some((c) => c.getAttribute('data-axf-group') === 'ticked'));

  // the bar at the bottom, from the same list
  const below = p.draw(at(NONE, 'bottom'));
  check('the bar drawn at the bottom from the same list: after its screen, the same bar and tools', below.getAttribute('data-place') === 'bottom' && below.children[0].className === 'rules-list' && below.children[1] === bar && bar.getAttribute('data-place') === 'bottom' && same(p.shownTools(bar), ['add', 'import', 'search', 'density', 'sort', 'off-too', 'scope', 'export']));
  const gone = p.draw(at(NONE, 'none'));
  check('not shown when the layout engine says so: the screen alone', gone.getAttribute('data-place') === 'none' && gone.children.length === 1 && gone.children[0].className === 'rules-list' && p.made.deskToolbar(at(NONE, 'none'), p.commands) === null);
  check('a bar no draw asks for is let go', p.made.deskBars.size === 0);
}

/* a narrow window: More, and back */
{
  const p = await page();
  const B = 'view:rules/toolbar:main';
  const v = at(TICKED);
  p.draw(v);
  const bar = p.onBar().el;
  const more = () => p.byAddress(`${B}/menu:more`)!;
  const moreBox = more().parentNode!;
  for (const width of [4000, 1289, 700, 420, 200]) {
    p.resize(width);
    const want = fitToolbar(v, { width, widths: WIDTHS, more: MORE_W });
    check(`at ${width} wide the bar holds what the model says fits`, same(p.shownTools(bar), want.bar) && moreBox.hidden === !want.hasMore, `${p.shownTools(bar).join()} / ${want.bar.join()}`);
  }
  p.resize(700);
  check('on a narrow window what does not fit is in More', same(p.shownTools(bar), ['add', 'search', 'sort', 'turn-off', 'delete']) && !moreBox.hidden && bar.hasAttribute('data-more'));
  check('More is the bar\'s last piece and is the framework\'s drop-down', bar.children[bar.children.length - 1] === moreBox && more().classList.contains('fx-pick') && more().getAttribute('aria-haspopup') === 'listbox' && /More/.test(more().textContent));
  const d = p.dropdown.dropdownAt(`${B}/menu:more`)!;
  check('it lists the tools that went, in the bar\'s order', same(d.options().map((o: { label: string }) => o.label), ['Import', 'Compact', 'Comfortable', 'Show rules that are off', 'Scope', 'As a file', 'Copy as text', 'Only the ticked ones', 'Help']), d.options().map((o: { label: string }) => o.label).join());
  check('the badges of the tools in More are counted on it', moreBox.querySelector('.fx-toolbtn__badge')?.textContent === '2' && more().getAttribute('aria-label') === 'More, 2');
  d.choose('export:copy');
  check('a pick in More runs the tool\'s own command, and More says More again', same(p.ran.pop(), ['rules.export', { as: 'text' }, false]) && d.value() === '');
  d.choose('off-too');
  check('a toggle in More flips', same(p.ran.pop(), ['rules.show-off', { on: true }, false]));
  check('a tool in More is not on the bar twice', !p.byAddress(`${B}/button:import`));
  p.resize(4000);
  check('and it comes back when the window is wide again', same(p.shownTools(bar), fitToolbar(v, { width: 4000, widths: WIDTHS, more: MORE_W }).bar) && Boolean(p.byAddress(`${B}/button:import`)) && same(d.options().map((o: { label: string }) => o.label), ['Help']));
  const noHelp = toolbarView({ ...RULES, groups: RULES.groups.map((g) => ({ ...g, tools: g.tools.filter((t) => t.id !== 'help') })) }, { place: 'top', state: TICKED });
  p.draw(noHelp);
  check('with room for everything there is no More button', moreBox.hidden && !bar.hasAttribute('data-more'));
  check('it is the width of the bar in its window that counts, never the screen\'s', !/innerWidth|screen\.|matchMedia|100vw/.test(read('apps/devconsole/desk/toolbar.mjs')) && /scrollWidth <= bar\.clientWidth/.test(read('apps/devconsole/desk/toolbar.mjs')) && /new ResizeObserver/.test(read('apps/devconsole/desk/toolbar.mjs')));
}

/* the search box keeps its words and its caret; an open menu stays open */
{
  const p = await page();
  const B = 'view:rules/toolbar:main';
  p.draw(at(NONE));
  const input = p.byAddress(`${B}/field:search`)!;
  check('the search box sits in the bar: a box to type in, named, with its command', input.tagName === 'INPUT' && input.getAttribute('role') === 'searchbox' && input.getAttribute('aria-label') === 'Search rules' && input.getAttribute('data-axf-command') === 'rules.search' && input.closest('[role="toolbar"]') === p.onBar().el);
  input.focus();
  input.value = 'dark the';
  input.setSelectionRange(4, 4);
  input.fire('input');
  // a badge and a value change while the words are half typed: an update of the same bar
  p.made.deskToolbar(at({ ...TICKED, sort: 'changed' }), p.commands);
  check('an update keeps the search box\'s words and caret', p.byAddress(`${B}/field:search`) === input && input.value === 'dark the' && input.selectionStart === 4 && input.selectionEnd === 4 && p.doc.activeElement === input);
  // a whole draw: the page is made again around the bar
  p.draw(at({ ...TICKED, sort: 'changed', search: '' }));
  check('a draw of the whole page keeps them too: the same box, its words, its caret and the keyboard', p.byAddress(`${B}/field:search`) === input && input.value === 'dark the' && input.selectionStart === 4 && input.selectionEnd === 4 && p.doc.activeElement === input);
  check('what the shell still says was searched for never replaces what is being typed', input.value === 'dark the');
  // a draw that asks for the bar twice before it is over (the desktop does, when a menu's button went): the second
  // time the box has already left the old page, and it is still the person's
  for (const fn of p.timers.splice(0)) fn();
  await Promise.resolve(); await Promise.resolve();
  p.ran.length = 0;
  {
    const one = p.made.withDeskToolbar(at({ ...TICKED, search: '' }), p.commands, p.doc.createElement('div'));
    const two = p.made.withDeskToolbar(at({ ...NONE, search: '' }), p.commands, p.doc.createElement('div'));
    p.doc.body.children[0].replaceChildren(two);
    for (const fn of p.micro.splice(0)) fn();
    check('a draw that makes the page twice keeps the words, the caret and the keyboard', one !== two && input.isConnected && input.value === 'dark the' && input.selectionStart === 4 && p.doc.activeElement === input, `${input.value} ${input.selectionStart}`);
  }
  input.value = 'dark the'; input.setSelectionRange(4, 4); input.fire('input');
  for (const fn of p.timers.splice(0)) fn();
  check('a moment after the last key the search runs, quietly, with the words', same(p.ran.pop(), ['rules.search', { text: 'dark the' }, true]));
  await Promise.resolve(); await Promise.resolve();
  input.blur();
  p.draw(at({ ...NONE, search: 'theme' }));
  check('left alone, the box takes the words the shell says (a search made by voice)', input.value === 'theme');
  const clear = input.parentNode!.querySelector('.fx-search__clear')!;
  check('with words in it there is a Clear button', clear.hidden === false && clear.getAttribute('aria-label') === 'Clear the search');
  clear.click();
  check('Clear empties it, runs the search and leaves the keyboard in the box', input.value === '' && same(p.ran.pop(), ['rules.search', { text: '' }, true]) && p.doc.activeElement === input && clear.hidden);

  // an open menu through updates
  p.draw(at(TICKED));
  const menu = p.dropdown.dropdownAt(`${B}/menu:export`)!;
  menu.open();
  check('the menu is open', menu.isOpen() && same(menu.options().map((o: { label: string }) => o.label), ['As a file', 'Copy as text', 'Only the ticked ones']));
  p.made.deskToolbar(at({ ...TICKED, exports: 5, selection: { count: 4 }, sort: 'changed' }), p.commands);
  check('updating a tool\'s value or badge never closes an open menu', menu.isOpen() && p.byAddress(`${B}/menu:export`) === menu.el && menu.el.parentNode!.querySelector('.fx-toolbtn__badge')?.textContent === '5');
  p.draw(at({ ...TICKED, exports: 6 }));
  check('nor does a draw of the whole page: the same menu, still open, with its rows as they are now', menu.isOpen() && menu.el.isConnected && p.dropdown.dropdownAt(`${B}/menu:export`) === menu);
  p.draw(at({ ...NONE, exports: 6 }));
  check('its rows follow what works now while it is open', menu.isOpen() && same(menu.options().map((o: { label: string }) => o.label), ['As a file', 'Copy as text']));
  menu.choose('export:json');
  check('a pick runs the item\'s command and the menu says its name again', same(p.ran.pop(), ['rules.export', { as: 'file' }, false]) && menu.value() === '' && /Export/.test(menu.el.textContent));
  p.resize(700);
  const moreD = p.dropdown.dropdownAt(`${B}/menu:more`)!;
  moreD.open();
  p.made.deskToolbar(at({ ...NONE, exports: 9, scope: 'This app' }), p.commands);
  check('More stays open through an update too, with the new value in it', moreD.isOpen() && moreD.options().some((o: { label: string; hint?: string }) => o.label === 'Scope' && o.hint === 'This app'));
  moreD.close();
  p.resize(4000);

  // by keyboard
  const bar = p.onBar().el;
  const stops = bar.querySelectorAll('button, input').filter((x) => !x.disabled && !x.closest('[hidden]'));
  check('every tool is a real button or a box: reached by Tab, pressed by Enter or Space', stops.length >= 8 && stops.every((x) => x.tagName === 'BUTTON' || x.tagName === 'INPUT') && toolsOf(at(NONE)).every((t) => t.kind === 'choice' || t.overflow === 'always' || Boolean(p.byAddress(t.address))));
  const first = p.byAddress(`${B}/button:add`)!;
  first.focus();
  const e = first.fire('keydown', { key: 'ArrowRight' });
  check('Right goes to the next tool, Left back', p.doc.activeElement === p.byAddress(`${B}/button:import`) && e.defaultPrevented === true && (p.doc.activeElement.fire('keydown', { key: 'ArrowLeft' }), p.doc.activeElement === first));
  input.focus();
  check('in the search box the arrows are the caret\'s', input.fire('keydown', { key: 'ArrowRight' }).defaultPrevented === false && p.doc.activeElement === input);
  check('every tool carries the command voice presses', bar.all().filter((x) => (x.tagName === 'BUTTON' || x.tagName === 'INPUT') && x.getAttribute('data-axf-target') && !x.classList.contains('fx-pick') && !x.classList.contains('fx-search__clear')).every((x) => COMMANDS.includes(x.getAttribute('data-axf-command') ?? '')));
  p.draw(at({ ...TICKED, selection: { count: 2, locked: true } }));
  check('a tool that cannot be pressed now is disabled, and one whose command the shell does not have is too', p.byAddress(`${B}/button:delete`)!.disabled === true && (p.commands.delete('rules.add'), p.draw(at(TICKED)), p.byAddress(`${B}/button:add`)!.disabled === true));
}

/* two windows of one app, and three places on the same app */
{
  const p = await page();
  const a = p.made.deskToolbar(at(NONE, 'top'), p.commands, { window: 'w1' });
  const b = p.made.deskToolbar(at(NONE, 'bottom'), p.commands, { window: 'w2' });
  check('two windows of one app have a bar each', Boolean(a) && Boolean(b) && a !== b && p.made.deskBars.size === 2);
  const places = (['top', 'bottom', 'none'] as const).map((place) => { const body = p.doc.createElement('div'); const f = p.made.withDeskToolbar(at(NONE, place), p.commands, body, { window: 'w3' }); return [f.getAttribute('data-place'), f.children.map((c) => (c === body ? 'screen' : 'bar')).join('+')]; });
  check('the toolbar in three places on the same app, from one list', same(places, [['top', 'bar+screen'], ['bottom', 'screen+bar'], ['none', 'screen']]), JSON.stringify(places));
}

/* ------------------------------------------------------------------ the stylesheet and the part itself */
{
  const css = read('apps/devconsole/desk/toolbar.css');
  const code = read('apps/devconsole/desk/toolbar.mjs');
  check('icons, names or both from the skin: the stylesheet reads the look\'s stamp, the script does not', /\[data-fx-toolbar='icons'\][^{]*\.fx-toolbtn__label/.test(css) && /\[data-fx-toolbar='labels'\][^{]*\.fx-icon\s*\{\s*display:\s*none/.test(css) && !/data-fx-toolbar/.test(code));
  check('in icons, a name stays for a screen reader and a tool with no icon keeps its name', /\[data-fx-toolbar='icons'\][^{]*:not\(\[data-noicon\]\)[^{]*\{[^}]*clip-path/.test(css) && !/\[data-fx-toolbar='icons'\][^{]*\{[^}]*display:\s*none/.test(css));
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
  check('the stylesheet sets no colour, size or font of its own: the look\'s tokens only, and no fallback', !/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\d(?:px|rem|em|pt)\b/i.test(rules) && !/var\([^()]*,/.test(rules) && !/--fx-[\w-]+\s*:/.test(rules));
  check('light and dark are the look\'s: nothing here asks which', !/prefers-color-scheme|data-fx-mode/.test(rules));
  check('a finger gets a target big enough to tap', /@media \(pointer: coarse\)[\s\S]*min-block-size/.test(css));
  check('the part sets no colour or size on an element', !/\.style\b|style=|cssText/.test(code));
  check('the part draws no drop-down or question of its own', !/<select|datalist|\balert\(|\bconfirm\(|\bprompt\(/.test(code) && /createDropdown\(/.test(code));
  check('the part keeps nothing in the browser', !/localStorage|sessionStorage|indexedDB|document\.cookie/.test(code));
  const start = read('apps/devconsole/main.mjs');
  const layout = read('apps/devconsole/desktop.css');
  check('the page\'s script and layout name the part, so it is served', partsOf(start).includes('desk/toolbar.mjs') && partsOf(layout).includes('desk/toolbar.css') && partsOf(start).indexOf('desk/toolbar.mjs') > partsOf(start).indexOf('desk/pick.mjs'));
  check('it is a part like the others: no import, no export, ends with a new line', same(partProblems('//@part desk/toolbar.mjs\n', () => code), []) && css.endsWith('\n'));
}

}

main().then(() => {
  if (failed) { console.error(`✗ ${DESKTOP_TOOLBAR}: ${failed} of ${n} checks failed`); process.exit(1); }
  console.log(`✓ ${DESKTOP_TOOLBAR}: ${n} checks`);
}, (e) => { console.error(e); process.exit(1); });
