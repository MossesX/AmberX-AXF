/**
 * rules-owners@1: a tab per owner in the Rules plugin, each tab that owner's slice of the one rules store.
 *
 *   npx -y tsx framework/core/rules-owners.test.ts
 *
 * Runs the store, the book and the tabs whole around the stand-in walls of amberx-db@1 (no Postgres needed).
 *
 * Fails when:
 *   - an owner with rules has no tab, an owner without has one, or the tabs come in another order
 *   - a tab is not the store's own rows (a copy, or a row of another owner)
 *   - a change made on the splitter's tab does not show in the Rules list, or the other way round
 *   - a setting changes its type (a number turned to text), or anybody but Brett changes one
 *   - a plugin installed later gets no tab, or an uninstalled one keeps its tab or its rows in force
 *   - a retired plugin's rows, with Brett's changes, are not brought back whole by restore
 */
import { createAmberxDb } from './amberx-db';
import { standInData, standInWalls } from './amberx-db-standin';
import { createRulesStore, rulesDefaults, type RulesBy, type RulesDb } from './rules-store';
import { createRulesBook } from './rules-book';
import { OWNER_TABS, RULES_OWNERS_PERSON_ONLY, createOwnerTabs, ownerTabCommands, ownerTabs, tabOf, tabQuery, tabRows, valueFields, valuePatch, type OwnerPlugin } from './rules-owners';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown): void => {
  if (ok) console.log(`ok   ${name}`);
  else { failed++; console.log(`FAIL ${name}`, detail === undefined ? '' : JSON.stringify(detail)); }
};
const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const throws = async (fn: () => Promise<unknown>, code?: string): Promise<boolean> => { try { await fn(); return false; } catch (e: any) { return !code || e?.code === code; } };

async function main(): Promise<void> {
  const fs = await node('fs');
  const path = await node('path');
  const url = await node('url');
  const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '../..');
  const doc = JSON.parse(fs.readFileSync(path.join(root, 'framework/schemas/framework-rules.json'), 'utf8'));
  const defaults = rulesDefaults(doc);

  /* ------------------------------------------------------------ pure */

  const tabs0 = ownerTabs(defaults, []);
  check('a tab for each owner that has rows, in the one order', eq(tabs0.map((t) => t.id), OWNER_TABS.map((t) => t.id).filter((id) => OWNER_TABS.find((t) => t.id === id)!.owners.some((o) => defaults.some((r) => r.owner === o)))), tabs0.map((t) => t.id));
  check('the framework, the splitter and the pipeline each have a tab', ['framework', 'splitter', 'pipeline'].every((id) => tabs0.some((t) => t.id === id)));
  const gates = tabs0.find((t) => t.id === 'gates');
  check('the two gates share one tab, a section each', !gates || eq(gates.sections.map((s) => s.owner), gates.owners), gates);
  check('a tab counts every row of its owners', tabs0.every((t) => t.total === defaults.filter((r) => t.owners.includes(r.owner)).length));
  check('no tab for an owner with no rows', !ownerTabs(defaults.filter((r) => r.owner !== 'pipeline')).some((t) => t.id === 'pipeline'));
  const withPlugin = [...defaults, { ...defaults.find((r) => r.owner === 'splitter')!, id: 'notes-short', owner: 'plugins/notes', order: 1 }];
  const tp = ownerTabs(withPlugin, [{ id: 'notes', name: 'Notes' }]);
  check('a plugin with rows gets its tab by itself, after the framework\'s own, by its name', tp.at(-1)?.id === 'plugins/notes' && tp.at(-1)?.label === 'Notes' && tp.at(-1)?.installed === true);
  check('a plugin tab whose plugin is gone says so', ownerTabs(withPlugin, []).at(-1)?.installed === false && ownerTabs(withPlugin).at(-1)?.installed === null);
  check('tabOf: the gates share a tab, a plugin is its own', tabOf('merge-gate') === 'gates' && tabOf('sandbox-gate') === 'gates' && tabOf('plugins/notes') === 'plugins/notes');
  check('a tab is a query of the store, every state', eq(tabQuery('gates'), { owner: ['sandbox-gate', 'merge-gate'], state: 'any' }) && eq(tabQuery('plugins/notes'), { owner: ['plugins/notes'], state: 'any' }));
  check('a name that is not a tab is refused', await throws(async () => tabQuery('nobody'), 'invalid'));
  const sp = tabRows(defaults, 'splitter');
  check('the splitter tab holds only the splitter\'s rows, the same objects', sp.length > 0 && sp.every((r) => r.owner === 'splitter' && defaults.includes(r)));

  const fable = defaults.find((r) => r.id === 'splitter-splits-on-fable')!;
  const fields = valueFields(fable, { model: ['fable', 'opus'] });
  check('the splitter\'s settings as fields: the model with its choices, the numbers as numbers', eq(fields.map((f) => [f.key, f.type]).sort(), [['askTimeoutS', 'number'], ['indexMax', 'number'], ['model', 'text']]) && eq(fields.find((f) => f.key === 'model')!.choices, ['fable', 'opus']) && fields.find((f) => f.key === 'askTimeoutS')!.label === 'Ask timeout (seconds)', fields);
  check('a number set from what was said stays a number, the rest of the value kept', eq(valuePatch(fable, 'askTimeoutS', '300'), { value: { ...(fable.value as object), askTimeoutS: 300 } }));
  check('a value that does not fit is refused', await throws(async () => valuePatch(fable, 'askTimeoutS', 'soon'), 'invalid') && await throws(async () => valuePatch(fable, 'model', 'sonnet', { model: ['fable', 'opus'] }), 'invalid') && await throws(async () => valuePatch(fable, 'nope', 1), 'invalid'));
  check('a row that reads nothing has no settings', valueFields({ value: null }).length === 0);

  /* ------------------------------------------------------------ on the store */

  const data = standInData();
  const db: RulesDb = createAmberxDb({ sql: standInWalls(data) });
  let clock = Date.parse('2026-12-25T12:00:00.000Z');
  const now = () => new Date((clock += 1000));
  const store = createRulesStore({ db, defaults, now, cacheMs: 0 });
  await store.seed();
  const book = createRulesBook({ store, db, now });
  let plugins: OwnerPlugin[] = [];
  const tabs = createOwnerTabs({ store, db, changer: book, plugins: () => plugins, choices: { model: ['fable', 'opus'] }, now });
  const brett: RulesBy = { name: 'Brett', person: true };

  const t1 = await tabs.tabs();
  check('the tabs come from the store', t1.source === 'store' && eq(t1.tabs.map((t) => t.id), tabs0.map((t) => t.id)));
  const s1 = await tabs.tab('splitter');
  check('the splitter tab is the store\'s slice for the splitter', s1.source === 'store' && eq(s1.rules, (await store.slice({ owner: 'splitter', state: 'any' })).rules) && s1.tab.label === 'Splitter');
  check('asked with the version it holds: nothing changed', (await tabs.tab('splitter', s1.version)).same === true);

  // a change on the splitter's tab is a change of the one row: the Rules list sees it
  const changed = await tabs.set(brett, 'splitter-splits-on-fable', 'askTimeoutS', 300);
  check('a setting changed on the splitter tab is saved on the row', (changed.value as any).askTimeoutS === 300 && changed.edited.includes('value'));
  const listed = (await book.all()).rules.find((r) => r.id === 'splitter-splits-on-fable');
  check('the Rules list shows it at once', (listed?.value as any)?.askTimeoutS === 300);
  const s2 = await tabs.tab('splitter', s1.version);
  check('the tab\'s version moved, so the other screen reads again', !s2.same && s2.version !== s1.version && (s2.rules.find((r) => r.id === 'splitter-splits-on-fable')!.value as any).askTimeoutS === 300);
  check('it is in the history, so it can be undone', (await book.history('splitter-splits-on-fable')).length > 0);
  // and the other way: a change in the Rules list shows on the splitter's tab
  await book.change(brett, 'splitter-splits-on-fable', { state: 'watch' });
  check('a change in the Rules list shows on the splitter tab', (await tabs.tab('splitter')).rules.find((r) => r.id === 'splitter-splits-on-fable')!.state === 'watch');
  check('nobody but Brett changes a setting', await throws(() => tabs.set({ name: 'a session' }, 'splitter-splits-on-fable', 'askTimeoutS', 10), 'refused')
    && await throws(() => tabs.set({ name: 'splitter', owner: 'splitter' }, 'splitter-splits-on-fable', 'model', 'opus'), 'refused'));

  // a plugin installed later: its tab comes by itself
  plugins = [{ id: 'notes', name: 'Notes' }];
  const notes: RulesBy = { name: 'notes', owner: 'plugins/notes' };
  await store.register(notes, 'plugins/notes', [
    { id: 'notes-short', title: 'Notes stay short', text: 'A note is at most 500 words.', value: { maxWords: 500 } },
    { id: 'notes-dated', title: 'Notes carry a date', text: 'Every note shows when it was written.' },
  ]);
  const t2 = await tabs.tabs();
  check('the plugin has its tab, last, by its name', t2.tabs.at(-1)?.id === 'plugins/notes' && t2.tabs.at(-1)?.label === 'Notes' && t2.tabs.at(-1)?.total === 2);
  await tabs.set(brett, 'notes-short', 'maxWords', '300');
  await store.allow(brett, 'notes-dated', ['state']);
  await store.add(brett, { id: 'notes-no-ads', owner: 'plugins/notes', title: 'No ads in notes', text: 'A note never shows an ad.' });
  await store.move(brett, 'notes-no-ads', 1);
  const beforeRetire = (await tabs.tab('plugins/notes')).rules;

  // uninstalled: the tab goes, its rows to a backup, not in force
  check('only Brett or the plugin itself retires its rules', await throws(() => tabs.retire({ name: 'a session' }, 'plugins/notes'), 'refused'));
  check('the framework\'s own owners are not uninstalled', await throws(() => tabs.retire(brett, 'splitter'), 'invalid'));
  plugins = [];
  const r = await tabs.retire(notes, 'plugins/notes');
  check('retire takes every row out', eq([...r.rows].sort(), ['notes-dated', 'notes-no-ads', 'notes-short']), r);
  check('the tab is gone', !(await tabs.tabs()).tabs.some((t) => t.id === 'plugins/notes'));
  check('its rows are no longer in force', (await store.slice({ owner: 'plugins/notes' })).rules.length === 0 && (await store.slice({})).rules.every((x) => x.owner !== 'plugins/notes'));
  const bk = await tabs.backups();
  check('the backup lists it, with Brett\'s changes kept', bk.length === 1 && bk[0]!.owner === 'plugins/notes' && bk[0]!.count === 3 && bk[0]!.label === 'Notes', bk);
  check('the backup is on axHub\'s database, under the store\'s owner', (await db.table('framework/rules', 'rules_backup').ids()).length === 1);
  check('restore waits for the plugin to be installed again', await throws(() => tabs.restore(brett, 'plugins/notes'), 'invalid'));
  check('only Brett restores', await throws(() => tabs.restore(notes, 'plugins/notes'), 'refused'));

  // installed again and restored: back as they were
  plugins = [{ id: 'notes', name: 'Notes' }];
  const back = await tabs.restore(brett, 'plugins/notes');
  check('restore brings every row back', eq([...back.rows].sort(), ['notes-dated', 'notes-no-ads', 'notes-short']), back);
  const after = (await tabs.tab('plugins/notes')).rules;
  const shape = (x: any) => ({ id: x.id, order: x.order, state: x.state, value: x.value, source: x.source, edited: x.edited, ownerMay: x.ownerMay, title: x.title, text: x.text, shipped: x.shipped });
  check('as they were: order, Brett\'s changes, his rule, what he let it change', eq(after.map(shape), beforeRetire.map(shape)), { after: after.map(shape), before: beforeRetire.map(shape) });
  check('the backup is used up', (await tabs.backups()).length === 0);
  check('the plugin registering again keeps Brett\'s changes', (await store.register(notes, 'plugins/notes', [
    { id: 'notes-short', title: 'Notes stay short', text: 'A note is at most 500 words.', value: { maxWords: 500 } },
    { id: 'notes-dated', title: 'Notes carry a date', text: 'Every note shows when it was written.' },
  ])).removed.length === 0 && ((await store.get('notes-short'))!.value as any).maxWords === 300);

  /* ------------------------------------------------------------ as commands */

  let by: RulesBy = brett;
  const cmds = ownerTabCommands({ tabs, by: () => by });
  const run = (id: string, a: Record<string, unknown>) => cmds.find((c) => c.id === `rules.${id}`)!.run(a, {} as any) as Promise<any>;
  check('every tab action is a command with a phrase', cmds.length === 6 && cmds.every((c) => c.phrases && c.phrases.length && c.group === 'Rules store'));
  check('the changing ones are Brett\'s only', eq(RULES_OWNERS_PERSON_ONLY, ['amberx.rules.owner.set', 'amberx.rules.owner.retire', 'amberx.rules.owner.restore']));
  check('"show the splitter rules" opens the splitter tab', (await run('owner', { words: 'splitter' })).tab.id === 'splitter' && (await run('owner', { words: 'the gates tab' })).tab.id === 'gates');
  check('"rules tab notes" opens the plugin tab', (await run('owner', { words: 'notes' })).tab.id === 'plugins/notes');
  check('a setting set by command is saved', (await run('owner.set', { id: 'splitter-splits-on-fable', key: 'model', value: 'opus' })).rule.value.model === 'opus');
  by = { name: 'a session' };
  check('a command run for a session changes nothing', await throws(() => run('owner.set', { id: 'splitter-splits-on-fable', key: 'model', value: 'fable' })) && ((await store.get('splitter-splits-on-fable'))!.value as any).model === 'opus');
  check('a tab that is not there answers not available', await throws(() => run('owner', { tab: 'nobody here' })) === true);

  if (failed) { console.log(`\n${failed} failed`); (globalThis as any).process.exit(1); }
  console.log('\nrules-owners@1: all passed');
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
