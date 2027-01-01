/**
 * rules-store@1 + rules-api@1: one store for every rule and every gate, read through one door.
 *
 *   npx -y tsx framework/core/rules-store.test.ts
 *
 * The store and the door run whole here around the stand-in walls of amberx-db@1 (no Postgres needed); the Node
 * readers' side (framework-rules.mjs) is run against the same door.
 *
 * Fails when:
 *   - a rule brought over from the old table changed: its id, its place, its words or on / off
 *   - the shipped defaults read differently in TypeScript and in Node (rows, slices, versions)
 *   - a reader gets no rules: the database down, the door unreachable, or nothing saved yet
 *   - anybody but Brett changes a row, or an owner changes more than he allowed
 *   - a change Brett made is lost when the default changes, or he is not shown the difference
 *   - an owner's rules stay behind after it unregistered, or one owner takes another's rule
 *   - the store or the door keeps anything anywhere but the database it is handed
 *   - a row that was there before origins does not get one, or anything else in it changes; the migration runs twice
 *   - an origin changes any other way than by Brett's move
 *   - a framework rule he changed does not give its default's words, or cannot be put back
 *   - the store keeps a check the runner could not run (the kinds and their answers differ between the two)
 */
import { createAmberxDb } from './amberx-db';
import { standInData, standInWalls } from './amberx-db-standin';
import { RULES_API_PATH, createRulesApi, createRulesClient } from './rules-api';
import {
  CAUGHT_WORDS, GATE_OWNERS, ORIGINS_FRAME, RULES_FRAME, RULES_OWNER, RULES_STORE_PERSON_ONLY, RULES_TABLE, RULE_CHECK_KINDS, RULE_ORIGINS, RULE_OWNERS,
  caughtBy, caughtWords, compareOldRules, createRulesStore, defaultSlice, originCounts, originOf, ruleCheckProblems, ruleDefault, rulesBrief, rulesDefaults, rulesStoreCommands, rulesVersion, sliceRules,
  type OldRule, type RuleRow, type RulesBy, type RulesDb,
} from './rules-store';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);
const mjs = (file: string): Promise<any> => import(/* @vite-ignore */ file);

/** The 26 rules of the old console's table build_studio_rules as they were read on Dec 25 2026: id, on / off, and a hash of title + text, in order. */
const BROUGHT: Array<[string, string, string]> = [
  ['framework-engines-only', 'on', '367c6c40'],
  ['token-driven-styling', 'on', '9a44c164'],
  ['light-and-dark-themes', 'on', '6741263c'],
  ['framework-default-theme', 'on', '7f1aae22'],
  ['landing-and-settings-screens', 'on', '559bf39a'],
  ['app-menu-only-what-it-needs', 'on', '72816b1e'],
  ['every-action-is-a-command', 'on', '767cf631'],
  ['plugins-live-in-their-own-folder', 'on', '2acb9ccb'],
  ['r-c6fedf27', 'on', 'd68dbce7'],
  ['r-bc085183', 'on', '12f2d5a0'],
  ['r-f9d94385', 'on', 'c1e249f4'],
  ['r-a63d3f30', 'on', '696cb421'],
  ['r-712b8573', 'on', 'b64354cb'],
  ['r-f29653b0', 'on', '19b9cad0'],
  ['r-6e21b2e3', 'on', 'd642f031'],
  ['r-6016538a', 'on', '91531bf7'],
  ['r-4da0e4f2', 'on', '2c5c0261'],
  ['r-7a2a4dff', 'on', 'c352458e'],
  ['r-c92531d9', 'on', '7ecfc0ca'],
  ['r-2e103900', 'on', '86021cd2'],
  ['r-268b714b', 'on', 'f071dddf'],
  ['r-5b63bbfe', 'on', '08285cb6'],
  // reworded Dec 28 2026 (Brett: "You don't need to do things in the sandbox unless it's a UI."); it was 1cc310bd
  ['r-b6a4ea5b', 'on', '4980be97'],
  ['r-2fce2d5c', 'on', 'a9322793'],
  ['r-40df8d2f', 'on', 'af09ea40'],
  ['r-0db70d6e', 'on', '24263841'],
];

/** The framework rules added after the old table was brought over, in order (they were never in the old table). */
const ADDED = ['settings-page-from-the-list', 'own-dropdowns-and-popups', 'every-screen-editable'];
const FW = BROUGHT.length + ADDED.length;

async function main() {
const { readFileSync } = await node('fs');
const { fileURLToPath } = await node('url');
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const FR = await mjs('./framework-rules.mjs');

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const codeOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return String((e as any)?.code ?? 'threw'); } };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const hash = (t: string) => { let x = 0x811c9dc5; for (let i = 0; i < t.length; i++) { x ^= t.charCodeAt(i); x = Math.imul(x, 0x01000193); } return (x >>> 0).toString(16).padStart(8, '0'); };

const doc = JSON.parse(readFileSync(here('../schemas/framework-rules.json'), 'utf8'));
const defaults = rulesDefaults(doc);
const BRETT: RulesBy = { name: 'Brett', person: true };
const READER: RulesBy = { name: 'a session' };

/* ------------------------------------------------------------------ the shipped defaults */

const fw = sliceRules(defaults, { owner: 'framework', kind: 'rule', state: 'any' });
check('the framework list is the 26 rules of the old table, then the rules added since', fw.length === BROUGHT.length + ADDED.length, fw.length);
check('same ids, in the same order', eq(fw.map((r) => r.id), [...BROUGHT.map((b) => b[0]), ...ADDED]), fw.map((r) => r.id));
check('same on / off', eq(fw.slice(0, BROUGHT.length).map((r) => r.state), BROUGHT.map((b) => b[1])) && fw.slice(BROUGHT.length).every((r) => r.state === 'on'));
const moved = fw.slice(0, BROUGHT.length).filter((r, i) => hash(`${r.title}\n${r.text}`) !== BROUGHT[i]![2]).map((r) => r.id);
check('same words (title and text)', !moved.length, moved);
check('the order is 1, 2, 3… in every owner', [...new Set(defaults.map((r) => r.owner))].every((o) => eq(defaults.filter((r) => r.owner === o).map((r) => r.order), defaults.filter((r) => r.owner === o).map((_, i) => i + 1))));
check('every owner the step names has rows', RULE_OWNERS.every((o) => defaults.some((r) => r.owner === o)));
check('ids are used once', new Set(defaults.map((r) => r.id)).size === defaults.length);
check('every row says where it came from', defaults.every((r) => r.from), defaults.filter((r) => !r.from).map((r) => r.id));
check('gates carry what they read', (defaults.find((r) => r.id === 'pipeline-fix-cap')?.value as any)?.default === 3 && (defaults.find((r) => r.id === 'pipeline-step-slots')?.value as any)?.default === 6
  && eq((defaults.find((r) => r.id === 'splitter-fable-or-opus-only')?.value as any)?.allowed, ['opus', 'fable']) && (defaults.find((r) => r.id === 'merge-needs-his-approval')?.value as any)?.status === 'Sandbox approval (Brett)');
const edited = defaults.find((r) => r.id === 'landing-and-settings-screens')!;
const shippedRule = doc.rules.find((r: any) => r.id === 'landing-and-settings-screens');
check('a default Brett had changed keeps his words, and the default beside them', eq(edited.edited, ['title', 'text', 'why']) && edited.shipped?.title === shippedRule.title && edited.title !== shippedRule.title && edited.shipped?.text === shippedRule.text);
check('the plugin-folder rule keeps the data its check reads', Array.isArray((defaults.find((r) => r.id === 'plugins-live-in-their-own-folder')?.extra as any)?.sharedFiles));
check('the framework rules CI checks are still the file\'s', doc.rules.every((r: any) => eq(defaults.find((d) => d.id === r.id)?.checks, r.checks)));

// TypeScript and Node read the defaults the same
// (the Node reader's rows carry no origin, check or waits yet: builds get every origin together, and the pipeline
// hands the runner the store's own rows; the rest of a row reads the same in both)
const bareRow = (r: RuleRow) => { const { origin: _o, check: _c, waits: _w, ...rest } = r as any; return rest; };
const bareRows = (rows: readonly RuleRow[]) => rows.map(bareRow);
const nodeRows: RuleRow[] = FR.storeDefaults(doc);
check('framework-rules.mjs storeDefaults = rulesDefaults', eq(nodeRows, bareRows(defaults)));
for (const q of [{}, { owner: 'framework' }, { owner: 'pipeline', kind: 'gate' }, { appliesTo: 'ui' }, { appliesTo: 'plugin,server', state: 'any' }, { owner: ['sandbox-gate', 'merge-gate'] }, { owner: 'plugins/none' }]) {
  check(`the same slice in both (${JSON.stringify(q)})`, eq(FR.sliceRules(nodeRows, q), bareRows(sliceRules(defaults, q))) && FR.rulesVersion(FR.sliceRules(nodeRows, q)) === rulesVersion(sliceRules(defaults, q)));
  check(`the same defaults answer in both (${JSON.stringify(q)})`, eq(FR.defaultSlice(q, doc), { ...defaultSlice(defaults, q), rules: bareRows(defaultSlice(defaults, q).rules) }));
}
check('a UI build gets the rules for everything and for screens, not the plugin-only ones', sliceRules(defaults, { owner: 'framework', appliesTo: 'ui' }).some((r) => r.id === 'token-driven-styling')
  && sliceRules(defaults, { owner: 'framework', appliesTo: 'ui' }).some((r) => r.appliesTo.includes('all')) && !sliceRules(defaults, { owner: 'framework', appliesTo: 'ui' }).some((r) => r.id === 'plugins-live-in-their-own-folder'));
check('the brief numbers the rules that are on', rulesBrief(fw).includes('\n1. Framework engines only: ') && rulesBrief(fw).includes('\n26. One thing at a time, locked down before the next: ') && rulesBrief(fw).includes('\n27. Every app and plugin has a full settings page, built by the framework from its settings list: ') && rulesBrief(fw).includes('\n28. Every app draws its own drop-downs and pop-ups: ') && !rulesBrief(fw).includes(`\n${FW + 1}. `) && rulesBrief([]) === '');

// the compare the bring-over runs
const asOld = (r: RuleRow): OldRule => ({ id: r.id, title: r.title, text: r.text, why: r.why, appliesTo: r.appliesTo, on: r.state === 'on', checks: r.checks });
const cmp0 = compareOldRules(fw.map(asOld), defaults);
check('the old rows compare clean', cmp0.same.length === FW && !cmp0.different.length && !cmp0.missing.length, cmp0.different);
const cmp1 = compareOldRules([{ ...asOld(fw[1]!), text: 'other words' }, asOld(fw[0]!), { ...asOld(fw[2]!), id: 'r-unknown' }], defaults);
check('a changed text, a moved rule and a missing one are each named', cmp1.different.some((d) => d.id === fw[1]!.id && d.field === 'text') && cmp1.different.some((d) => d.field === 'order') && eq(cmp1.missing, ['r-unknown']), cmp1);

/* ------------------------------------------------------------------ the store, on the database layer that is there today */

const data = standInData();
let down = false;
const sent: string[] = [];
const sql = standInWalls({ query: async (text: string, params?: unknown[]) => { if (down) throw new Error('connection refused'); sent.push(String(params?.[0] ?? '')); return data.query(text, params); } });
const db: RulesDb = createAmberxDb({ sql });
let clock = Date.parse('2026-12-25T12:00:00.000Z');
const now = () => new Date((clock += 1000));
const store = createRulesStore({ db, defaults, now, cacheMs: 0 });

const before = await store.slice({ owner: 'framework' });
check('nothing saved yet: the shipped defaults are in force', before.source === 'defaults' && before.rules.length === FW && !!before.reason, before.reason);
const seeded = await store.seed();
check('seeding brings every default in', seeded.added.length === defaults.length && !seeded.updated.length && !seeded.kept.length, seeded);
const again = await store.seed();
check('seeding again changes nothing', !again.added.length && !again.updated.length, again);
const s1 = await store.slice({ owner: 'framework', kind: 'rule', state: 'any' });
check('the store answers the same rows the defaults hold', s1.source === 'store' && eq(s1.rules, fw));
check('one row per rule, under the framework\'s own owner', eq((await db.table(RULES_OWNER, RULES_TABLE).ids()).sort(), defaults.map((r) => r.id).sort()));
check('nothing was sent for any other owner', sent.filter(Boolean).every((o) => o === RULES_OWNER), [...new Set(sent)]);
check('a version comes with every slice and holds while nothing changes', !!s1.version && (await store.slice({ owner: 'framework', kind: 'rule', state: 'any' })).version === s1.version);
check('each reader gets its own slice', (await store.slice({ owner: 'pipeline' })).rules.every((r) => r.owner === 'pipeline') && (await store.slice({ owner: 'splitter', kind: 'gate' })).rules.map((r) => r.id).join() === 'splitter-fable-or-opus-only');

// only Brett changes a row
check('a session cannot change a rule', await codeOf(() => store.change(READER, 'pipeline-fix-cap', { state: 'off' })) === 'refused');
check('an owner cannot change its rule until Brett allows it', await codeOf(() => store.change({ name: 'pipeline', owner: 'pipeline' }, 'pipeline-fix-cap', { value: { default: 9 } })) === 'refused');
check('a session cannot add, remove, move, allow or reset', (await Promise.all([codeOf(() => store.add(READER, { id: 'x-rule', title: 'X', text: 'x' })), codeOf(() => store.remove(READER, 'pipeline-fix-cap')),
  codeOf(() => store.move(READER, 'pipeline-fix-cap', 1)), codeOf(() => store.allow(READER, 'pipeline-fix-cap', ['value'])), codeOf(() => store.reset(READER, 'pipeline-fix-cap'))])).every((c) => c === 'refused'));
await store.allow(BRETT, 'pipeline-fix-cap', ['value']);
const byOwner = await store.change({ name: 'pipeline', owner: 'pipeline' }, 'pipeline-fix-cap', { value: { default: 4 } });
check('where Brett allowed, the owner changes that field', (byOwner.value as any).default === 4 && byOwner.changedBy === 'pipeline' && eq(byOwner.edited, ['value']));
check('and nothing else of it', await codeOf(() => store.change({ name: 'pipeline', owner: 'pipeline' }, 'pipeline-fix-cap', { state: 'off' })) === 'refused');
check('another owner cannot', await codeOf(() => store.change({ name: 'splitter', owner: 'splitter' }, 'pipeline-fix-cap', { value: { default: 5 } })) === 'refused');

const ch = await store.change(BRETT, 'framework-engines-only', { state: 'watch', text: 'Brett\'s own words.' });
check('Brett changes a row: who and when are written', ch.state === 'watch' && ch.changedBy === 'Brett' && ch.changedAt > '2026-12-25T12:00' && eq(ch.edited, ['text', 'state']));
const s2 = await store.slice({ owner: 'framework', kind: 'rule', state: 'any' });
check('the version changes with it', s2.version !== s1.version);
check('a watched rule is in the default slice, an off one is not', (await store.slice({ owner: 'framework' })).rules.some((r) => r.id === 'framework-engines-only')
  && !(await store.change(BRETT, 'light-and-dark-themes', { state: 'off' }) && (await store.slice({ owner: 'framework' })).rules.some((r) => r.id === 'light-and-dark-themes')));
check('a bad value is refused and nothing is saved', await codeOf(() => store.change(BRETT, 'framework-engines-only', { state: 'maybe' })) === 'invalid' && await codeOf(() => store.change(BRETT, 'framework-engines-only', { id: 'x' } as any)) === 'invalid'
  && await codeOf(() => store.change(BRETT, 'no-such-rule', { state: 'on' })) === 'not_found');
const diffs = await store.differences();
check('he is shown each difference from the default', diffs.some((d) => d.id === 'framework-engines-only' && d.field === 'text' && d.yours === 'Brett\'s own words.' && d.shipped === doc.rules[0].text)
  && diffs.some((d) => d.id === 'landing-and-settings-screens' && d.field === 'title'), diffs.map((d) => `${d.id}.${d.field}`));

// the default changes under him: his change is kept, the rest follows
const doc2 = JSON.parse(JSON.stringify(doc));
doc2.rules[0].text = 'The default, reworded.'; doc2.rules[0].why = 'A new reason.'; doc2.rules[1].title = 'Tokens only';
doc2.store.rows.push({ id: 'pipeline-new-limit', owner: 'pipeline', kind: 'gate', title: 'A new limit', text: 'New.', why: '', appliesTo: ['all'], state: 'on', checks: [], from: 'a later release' });
const store2 = createRulesStore({ db, defaults: rulesDefaults(doc2), now, cacheMs: 0 });
const seed2 = await store2.seed();
const r0 = (await store2.get('framework-engines-only'))!;
check('his words stay when the default changes', r0.text === 'Brett\'s own words.' && r0.state === 'watch' && r0.shipped?.text === 'The default, reworded.');
check('and he is told which default moved', seed2.kept.some((k) => k.id === 'framework-engines-only' && k.field === 'text' && k.shipped === 'The default, reworded.') && !seed2.kept.some((k) => k.field === 'state'), seed2.kept);
check('a field he did not change follows the default', r0.why === 'A new reason.' && (await store2.get('token-driven-styling'))!.title === 'Tokens only');
check('a new default is added, the rest is left alone', eq(seed2.added, ['pipeline-new-limit']) && ((await store2.get('pipeline-fix-cap'))!.value as any).default === 4);
const back = await store2.reset(BRETT, 'framework-engines-only', ['text']);
check('reset puts a field back on the default', back.text === 'The default, reworded.' && eq(back.edited, ['state']));

// removed stays removed, until restored
await store.remove(BRETT, 'splitter-step-files');
await store.seed();
check('a default he removed stays removed', (await store.get('splitter-step-files')) === null);
check('restore brings it back', (await store.restore(BRETT, 'splitter-step-files')).id === 'splitter-step-files' && (await store.get('splitter-step-files')) !== null);

// order
const mv = await store.move(BRETT, 'r-0db70d6e', 1);
check('move puts a row in its place and renumbers the list', mv[0]!.id === 'r-0db70d6e' && eq(mv.map((r) => r.order), mv.map((_, i) => i + 1)) && mv[1]!.id === 'framework-engines-only');
await store.move(BRETT, 'r-0db70d6e', 26);

// Brett's own rule
const own = await store.add(BRETT, { id: 'r-test-own', title: 'His own', text: 'Words.', appliesTo: ['ui', 'amberx'], order: 2 });
check('Brett adds a rule where he wants it', own.source === 'brett' && own.order === 2 && own.shipped === null && eq(own.appliesTo, ['ui', 'amberx']));
check('an id is used once', await codeOf(() => store.add(BRETT, { id: 'r-test-own', title: 'x', text: 'x' })) === 'invalid');
await store.remove(BRETT, 'r-test-own');

// a plugin's own rules and gates, through the contract
const NOTES: RulesBy = { name: 'plugins/notes', owner: 'plugins/notes' };
const reg = await store.register(NOTES, 'plugins/notes', [{ id: 'notes-max-size', kind: 'gate', title: 'Note size', text: 'A note is at most 1 MB.', value: { maxBytes: 1048576 } }, { id: 'notes-plain-text', title: 'Plain text', text: 'Notes are plain text.', appliesTo: ['plugin'] }]);
check('a plugin registers its own', eq(reg.added, ['notes-max-size', 'notes-plain-text']) && (await store.slice({ owner: 'plugins/notes' })).rules.length === 2);
check('not under another owner, and not another owner\'s id', await codeOf(() => store.register(NOTES, 'pipeline', [])) === 'refused' && await codeOf(() => store.register(NOTES, 'plugins/notes', [{ id: 'pipeline-fix-cap', title: 'x', text: 'x' }])) === 'refused'
  && await codeOf(() => store.register(NOTES, 'framework', [])) === 'invalid');
await store.change(BRETT, 'notes-plain-text', { state: 'off' });
const reg2 = await store.register(NOTES, 'plugins/notes', [{ id: 'notes-plain-text', title: 'Plain text only', text: 'Notes are plain text.', appliesTo: ['plugin'] }]);
const np = (await store.get('notes-plain-text'))!;
check('registering again: Brett\'s off stays, the new title comes, what it dropped goes', np.state === 'off' && np.title === 'Plain text only' && eq(reg2.removed, ['notes-max-size']));
check('a session cannot unregister it', await codeOf(() => store.unregister(READER, 'plugins/notes')) === 'refused');
await store.unregister(NOTES, 'plugins/notes');
check('uninstalled: nothing of it is left', (await store.slice({ owner: 'plugins/notes', state: 'any' })).rules.length === 0 && !(await db.table(RULES_OWNER, RULES_TABLE).ids()).some((id) => id.startsWith('notes-')));

// the old table, read once, into a store that does not have Brett's rows yet
const bare = createRulesStore({ db: createAmberxDb({ sql: standInWalls(standInData()) }), defaults: defaults.filter((r) => doc.rules.some((x: any) => x.id === r.id) || r.owner !== 'framework'), now, cacheMs: 0 });
await bare.seed();
check('only Brett brings the old rules over', await codeOf(() => bare.bringOver(READER, fw.map(asOld), 'the old table')) === 'refused');
const over = await bare.bringOver(BRETT, fw.map(asOld), 'the old table');
check('brought over: his rows added, all of them the same, in the old order', over.added.length === FW - doc.rules.length && over.same.length === FW && !over.different.length && !over.missing.length
  && eq((await bare.slice({ owner: 'framework', state: 'any' })).rules.map((r) => r.id), [...BROUGHT.map((b) => b[0]), ...ADDED]), over.different);
check('bringing over again adds nothing', (await bare.bringOver(BRETT, fw.map(asOld), 'the old table')).added.length === 0);

/* ------------------------------------------------------------------ the door */

const api = createRulesApi({ store });
const get = (path: string, query: Record<string, string> = {}) => api.handle({ method: 'GET', path, query });
const g1 = await get('/', { owner: 'pipeline', kind: 'gate' });
check('GET / answers a slice with its version', g1.status === 200 && g1.body.frame === RULES_FRAME && g1.body.source === 'store' && typeof g1.body.version === 'string' && (g1.body.rules as RuleRow[]).every((r) => r.owner === 'pipeline' && r.kind === 'gate'));
const g2 = await get('/', { owner: 'pipeline', kind: 'gate', version: String(g1.body.version) });
check('a reader that holds the version is told nothing changed', g2.body.same === true && !('rules' in g2.body));
check('GET /<id> and GET /differences', (await get('/pipeline-fix-cap')).body.rule !== undefined && (await get('/nope')).status === 404 && Array.isArray((await get('/differences')).body.differences));
check('a change without a caller is 401', (await api.handle({ method: 'PATCH', path: '/pipeline-fix-cap', body: { state: 'off' } })).status === 401);
check('a change by a session is 403', (await api.handle({ method: 'PATCH', path: '/pipeline-fix-cap', body: { state: 'off' }, caller: { name: 'a session', owner: 'splitter' } })).status === 403);
const p1 = await api.handle({ method: 'PATCH', path: '/pipeline-queue-limit', body: { value: { default: 10, min: 1, max: 100 } }, caller: BRETT });
check('Brett changes a gate through the door', p1.status === 200 && ((p1.body.rule as RuleRow).value as any).default === 10);
check('a bad change is 400, an unknown path 404', (await api.handle({ method: 'PATCH', path: '/pipeline-queue-limit', body: { kind: 'law' }, caller: BRETT })).status === 400 && (await api.handle({ method: 'PUT', path: '/x/y/z', caller: BRETT })).status === 404);
check('seed through the door is Brett\'s', (await api.handle({ method: 'POST', path: '/seed', caller: NOTES })).status === 403 && (await api.handle({ method: 'POST', path: '/seed', caller: BRETT })).status === 200);
const viaDoor = await api.handle({ method: 'POST', path: '/register', body: { rules: [{ id: 'notes-door', title: 'Door', text: 'Through the door.' }] }, caller: NOTES });
check('an owner registers through the door, and leaves through it', viaDoor.status === 200 && eq((await api.handle({ method: 'POST', path: '/unregister', caller: NOTES })).body.removed, ['notes-door']));
check('the door has a path on axHub', RULES_API_PATH.startsWith('/'));

// readers: the TypeScript client and the Node one, against the same door
const served: string[] = [];
const fetchDoor = async (url: string, init: any = {}) => {
  served.push(url);
  const u = new URL(url);
  const auth = String(init.headers?.authorization ?? '');
  const res = await api.handle({ method: init.method ?? 'GET', path: u.pathname.slice('/framework/rules'.length) || '/', query: Object.fromEntries(u.searchParams as any), body: init.body ? JSON.parse(init.body) : undefined,
    caller: auth === 'Bearer brett' ? BRETT : null });
  return { ok: res.status < 400, status: res.status, json: async () => res.body };
};
const client = createRulesClient({ url: 'https://hub.test/framework/rules/', fetch: fetchDoor, defaults });
const c1 = await client.slice({ owner: 'splitter' });
check('the client gets its slice from the store', c1.source === 'store' && c1.rules.length > 0 && c1.rules.every((r) => r.owner === 'splitter'));
check('and null while its version holds', (await client.changed({ owner: 'splitter' }, c1.version)) === null);
check('a reader cannot change through the client', await codeOf(() => client.call('PATCH', '/splitter-model-picks', { state: 'off' })) === 'refused');
const brettClient = createRulesClient({ url: 'https://hub.test/framework/rules', fetch: fetchDoor, defaults, headers: () => ({ authorization: 'Bearer brett' }) });
await brettClient.call('PATCH', '/splitter-model-picks', { state: 'watch' });
const c2 = await client.changed({ owner: 'splitter' }, c1.version);
check('Brett\'s change reaches the reader as a new version', c2 !== null && c2.version !== c1.version && c2.rules.find((r) => r.id === 'splitter-model-picks')?.state === 'watch');
const dead = createRulesClient({ url: 'https://hub.test/framework/rules', fetch: async () => { throw new Error('no route to host'); }, defaults });
const c3 = await dead.slice({ owner: 'framework' });
check('the door unreachable: the shipped defaults, never no rules', c3.source === 'defaults' && c3.rules.length === FW && /no route to host/.test(c3.reason ?? ''));
check('a 404 at the door: the defaults too', (await createRulesClient({ url: 'https://hub.test/x', fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }), defaults }).slice({ owner: 'merge-gate' })).rules.length === 3);

const n1 = await FR.rulesThroughDoor({ owner: 'pipeline', kind: 'gate' }, { url: 'https://hub.test/framework/rules', fetch: fetchDoor, doc, env: {} });
check('framework-rules.mjs reads its slice through the same door', n1.source === 'store' && (n1.rules.find((r: RuleRow) => r.id === 'pipeline-queue-limit')?.value as any)?.default === 10 && served.at(-1)!.includes('owner=pipeline'));
const n2 = await FR.rulesThroughDoor({ owner: 'framework' }, { url: 'https://hub.test/framework/rules', fetch: async () => { throw new Error('down'); }, doc, env: {} });
check('and falls back to the defaults', n2.source === 'defaults' && n2.rules.length === FW && !!n2.reason);
check('switched off, it asks nobody', (await FR.rulesThroughDoor({}, { fetch: async () => { throw new Error('asked'); }, doc, env: { AXF_RULES_URL: 'off' } })).reason.includes('switched off'));
check('the door is on axHub unless another is named', FR.doorUrl({}) === 'https://axhub.amberxai.com/framework/rules' && FR.doorUrl({ AXHUB_URL: 'https://hub.test/mcp' }) === 'https://hub.test/framework/rules' && FR.doorUrl({ AXF_RULES_URL: 'https://x.test/r/' }) === 'https://x.test/r');
const live = await FR.loadRulesLive({ url: 'https://hub.test/framework/rules', fetch: fetchDoor, doc, env: {} });
check('the gates\' own readers work on what the store holds', live.source === 'store' && live.rules.length === FW && live.rules.find((r: any) => r.id === 'framework-engines-only').on === false
  && live.rules.find((r: any) => r.id === 'framework-engines-only').state === 'watch' && !FR.rulesFor(live, 'ui').some((r: any) => r.id === 'framework-engines-only')
  && FR.rulesFor(live, 'ui').some((r: any) => r.id === 'token-driven-styling') && FR.findRule(live, 'plugins-live-in-their-own-folder').sharedFiles.length >= 4);

/* ------------------------------------------------------------------ the database down */

down = true;
const d1 = await store.slice({ owner: 'sandbox-gate' });
check('the database down: a read answers the defaults and says why', d1.source === 'defaults' && d1.rules.length === 6 && /cannot be reached/.test(d1.reason ?? ''), d1.reason);
check('a change answers not available and changes nothing', await codeOf(() => store.change(BRETT, 'pipeline-fix-cap', { state: 'off' })) === 'not_available');
check('the door says 503 for the change, 200 with the defaults for the read', (await api.handle({ method: 'PATCH', path: '/pipeline-fix-cap', body: { state: 'off' }, caller: BRETT })).status === 503 && (await get('/', { owner: 'merge-gate' })).body.source === 'defaults');
check('a reader behind the door gets the defaults', (await client.slice({ owner: 'merge-gate' })).source === 'defaults');
down = false;
check('back up: the store again, the change not made', (await store.slice({ owner: 'pipeline' })).source === 'store' && (await store.get('pipeline-fix-cap'))!.state === 'on');

/* ------------------------------------------------------------------ a good and a bad example, and how to fix it */

const exId = defaults.find((r) => r.owner === 'framework')!.id;
/** The shipped rules whose words in the store came with a good example, a bad example and a fix (copied with them). */
const SHIPS_EXAMPLES = ['every-screen-editable'];
check('every row has a good example, a bad example and a fix, empty until somebody writes one', defaults.filter((r) => !SHIPS_EXAMPLES.includes(r.id)).every((r) => r.good === '' && r.bad === '' && r.fix === '' && r.shipped?.good === ''));
check('a rule shipped with its examples keeps them, and its shipped copy says the same', SHIPS_EXAMPLES.every((id) => { const r = defaults.find((x) => x.id === id); return !!r && !!r.good && !!r.bad && !!r.fix && r.shipped?.good === r.good && r.shipped?.bad === r.bad && r.shipped?.fix === r.fix; }));
const exBefore = (await store.slice({ owner: 'framework', kind: 'rule', state: 'any' })).version;
const withEx = await store.change(BRETT, exId, { good: 'A framework Button.', bad: 'A hand-made button.', fix: 'Use the framework Button.' });
check('they are fields like the rest: changed by Brett, marked as his, and the version moves', withEx.good === 'A framework Button.' && withEx.fix === 'Use the framework Button.' && ['good', 'bad', 'fix'].every((f) => withEx.edited.includes(f as never)) && (await store.slice({ owner: 'framework', kind: 'rule', state: 'any' })).version !== exBefore);
check('an example is text', (await codeOf(() => store.change(BRETT, exId, { good: 7 as never }))) === 'invalid' && (await codeOf(() => store.change(READER, exId, { fix: 'x' }))) === 'refused');
// a row saved before a rule had these: it reads as a rule with none, and can be changed like any other
const oldId = defaults.filter((r) => r.owner === 'framework')[1]!.id;
const oldRow = { ...(await db.table(RULES_OWNER, RULES_TABLE).get(oldId)) as Record<string, unknown> };
delete oldRow.good; delete oldRow.bad; delete oldRow.fix;
oldRow.shipped = Object.fromEntries(Object.entries(oldRow.shipped as Record<string, unknown>).filter(([k]) => !['good', 'bad', 'fix'].includes(k)));
await db.table(RULES_OWNER, RULES_TABLE).put(oldId, oldRow);
const store3 = createRulesStore({ db, defaults, now, cacheMs: 0 });
const oldRead = await store3.get(oldId);
check('a row saved before they existed reads with none, and is not taken for a changed one', oldRead?.good === '' && oldRead.fix === '' && oldRead.shipped?.bad === '' && !(await store3.seed()).kept.some((k) => k.id === oldId) && !(await store3.get(oldId))!.edited.some((f) => ['good', 'bad', 'fix'].includes(f)));
check('and takes one like any other', (await store3.change(BRETT, oldId, { fix: 'Do it the framework way.' })).fix === 'Do it the framework way.');
await store.reset(BRETT, exId); await store3.reset(BRETT, oldId);

/* ------------------------------------------------------------------ origin: mine, framework, gate */

check('every shipped row has an origin', defaults.every((r) => (RULE_ORIGINS as readonly string[]).includes(r.origin)));
const shippedCounts = originCounts(defaults);
check('the gates are the rows of the splitter, the pipeline and the two gates (27 on Dec 31 2026; 28 since pipeline-step-tests-only-what-it-touched, Jan 1 2027)', shippedCounts.gate === 28 && defaults.every((r) => (r.origin === 'gate') === GATE_OWNERS.includes(r.owner)), shippedCounts);
check('the framework rules split into his and the framework\'s, and the three add up', shippedCounts.mine + shippedCounts.framework === FW && shippedCounts.all === defaults.length && shippedCounts.mine > 0 && shippedCounts.framework > 0, shippedCounts);
check('a rule he added in the old console is his; one the framework shipped is the framework\'s', defaults.find((r) => r.id === 'r-40df8d2f')?.origin === 'mine' && defaults.find((r) => r.id === 'settings-page-from-the-list')?.origin === 'mine'
  && defaults.find((r) => r.id === 'token-driven-styling')?.origin === 'framework' && defaults.find((r) => r.id === 'own-dropdowns-and-popups')?.origin === 'framework');
check('every origin comes with its reason in plain words', defaults.every((r) => originOf(r).reason.length > 20 && originOf(r).origin === r.origin));
check('a framework rule he changed stays a framework rule, marked Changed by you, with the default\'s words', edited.origin === 'framework' && ruleDefault(edited).changed && ruleDefault(edited).label === 'Changed by you'
  && ruleDefault(edited).fields.some((f) => f.field === 'title' && f.shipped === shippedRule.title && f.yours === edited.title) && ruleDefault(edited).shipped?.text === shippedRule.text);
check('a rule nobody changed is not marked', !ruleDefault(defaults.find((r) => r.id === 'token-driven-styling')!).changed);
check('the version a reader sees is the one from before origins (rows with no check read as before)', FR.rulesVersion(FR.sliceRules(nodeRows, {})) === rulesVersion(sliceRules(defaults, {})));

// the rows that are there now: a store seeded the way the live one was, its rows saved with no origin, check or waits
const oData = standInData();
const oDb: RulesDb = createAmberxDb({ sql: standInWalls({ query: (text: string, params?: unknown[]) => oData.query(text, params) }) });
let oClock = Date.parse('2026-12-31T12:00:00.000Z');
const oNow = () => new Date((oClock += 1000));
const oTable = oDb.table(RULES_OWNER, RULES_TABLE);
{
  const first = createRulesStore({ db: oDb, defaults, now: oNow, cacheMs: 0 });
  await first.seed();
  await first.add(BRETT, { id: 'his-own-rule', title: 'His own rule', text: 'A build does it his way.' });
  await first.change(BRETT, 'token-driven-styling', { text: 'His words for the tokens rule.' });
  await first.register({ name: 'plugins/notes', owner: 'plugins/notes' }, 'plugins/notes', [{ id: 'notes-gate', kind: 'gate', title: 'Notes gate', text: 'Notes are checked.' }, { id: 'notes-rule', title: 'Notes rule', text: 'Notes are short.' }]);
  for (const id of await oTable.ids()) { const row = { ...(await oTable.get(id)) as Record<string, unknown> }; delete row.origin; delete row.check; delete row.waits; await oTable.put(id, row); }
  await oDb.settings(RULES_OWNER).set('origins', false);   // as a store that never ran the migration
}
const rawBefore = new Map<string, any>();
for (const id of await oTable.ids()) rawBefore.set(id, await oTable.get(id));
check('the rows that are there now have no origin', rawBefore.size === defaults.length + 3 && [...rawBefore.values()].every((r) => !('origin' in r)));
const oStore = createRulesStore({ db: oDb, defaults, now: oNow, cacheMs: 0 });
check('before it ran there is nothing to read back, and a reader already sees an origin on every row', (await oStore.origins()) === null && (await oStore.slice({ state: 'any' })).rules.every((r) => (RULE_ORIGINS as readonly string[]).includes(r.origin)));
const mig = await oStore.migrateOrigins();
const rawAfter = new Map<string, any>();
for (const id of await oTable.ids()) rawAfter.set(id, await oTable.get(id));
check('the migration gives every row there now an origin', mig.ran && mig.frame === ORIGINS_FRAME && mig.rows.length === rawBefore.size && [...rawAfter.values()].every((r) => (RULE_ORIGINS as readonly string[]).includes(r.origin)));
const stripped = (r: any) => { const { origin: _o, check: _c, waits: _w, ...rest } = r; return rest; };
const touched = [...rawBefore.keys()].filter((id) => !eq(stripped(rawAfter.get(id)), rawBefore.get(id)));
check('and the same row otherwise: nothing else in a row changed', rawAfter.size === rawBefore.size && !touched.length && [...rawAfter.values()].every((r) => r.check === null && r.waits === ''), touched);
check('each row of the list says which origin and why', mig.rows.every((n) => n.reason.length > 20 && rawAfter.get(n.id).origin === n.origin) && mig.rows.find((n) => n.id === 'his-own-rule')?.origin === 'mine'
  && mig.rows.find((n) => n.id === 'token-driven-styling')?.origin === 'framework' && mig.rows.find((n) => n.id === 'notes-gate')?.origin === 'gate' && mig.rows.find((n) => n.id === 'notes-rule')?.origin === 'framework'
  && mig.rows.find((n) => n.id === 'pipeline-fix-cap')?.origin === 'gate' && mig.rows.find((n) => n.id === 'r-0db70d6e')?.origin === 'mine');
const migCounts = originCounts((await oStore.slice({ state: 'any' })).rules);
check('the live rows count the same as the shipped ones, plus what was added', migCounts.gate === 29 && migCounts.mine === shippedCounts.mine + 1 && migCounts.framework === shippedCounts.framework + 1, migCounts);
const sentBefore = JSON.stringify([...rawAfter.entries()]);
const mig2 = await oStore.migrateOrigins();
const oStore2 = createRulesStore({ db: oDb, defaults, now: oNow, cacheMs: 0 });
const mig3 = await oStore2.migrateOrigins();
const rawAgain: Array<[string, unknown]> = [];
for (const id of await oTable.ids()) rawAgain.push([id, await oTable.get(id)]);
check('it runs once: a second run, and one after a restart, change nothing and answer what the first did', !mig2.ran && !mig3.ran && mig2.at === mig.at && eq(mig3.rows, mig.rows) && JSON.stringify(rawAgain) === sentBefore);
check('it can be read back', eq((await oStore2.origins())?.rows, mig.rows) && (await oStore2.origins())?.at === mig.at && eq((await oStore2.origins())?.moves, []));
const seededAfter = await oStore2.seed();
check('seeding runs it too (a host needs no call of its own) and moves no origin', !seededAfter.added.length && (await oStore2.slice({ state: 'any' })).rules.every((r) => r.origin === rawAfter.get(r.id).origin));
// a store that never ran it: the first seed does
{
  const d2 = standInData();
  const db2: RulesDb = createAmberxDb({ sql: standInWalls({ query: (text: string, params?: unknown[]) => d2.query(text, params) }) });
  const s2 = createRulesStore({ db: db2, defaults, now: oNow, cacheMs: 0 });
  await s2.seed();
  check('a new store writes the origins down on its first seed, and its rows are made with theirs', (await s2.origins())?.frame === ORIGINS_FRAME && eq(originCounts((await s2.slice({ state: 'any' })).rules), shippedCounts));
}

// an origin cannot be changed except by the move
const originsNow = async () => Object.fromEntries((await oStore2.slice({ state: 'any' })).rules.map((r) => [r.id, r.origin] as const).sort((x, y) => (x[0] < y[0] ? -1 : 1)));
const o0 = await originsNow();
check('a change cannot name the origin', (await codeOf(() => oStore2.change(BRETT, 'his-own-rule', { origin: 'framework' } as never))) === 'invalid' && (await codeOf(() => oStore2.change(BRETT, 'his-own-rule', { title: 'His own rule, renamed', origin: 'framework' } as never))) === 'invalid');
await oStore2.change(BRETT, 'his-own-rule', { title: 'His own rule, renamed', state: 'watch' });
await oStore2.change(BRETT, 'r-40df8d2f', { text: 'Professional grade, in other words.' });
await oStore2.reset(BRETT, 'r-40df8d2f');
await oStore2.move(BRETT, 'his-own-rule', 1);
await oStore2.allow(BRETT, 'notes-rule', ['state']);
await oStore2.change({ name: 'plugins/notes', owner: 'plugins/notes' }, 'notes-rule', { state: 'watch' });
await oStore2.register({ name: 'plugins/notes', owner: 'plugins/notes' }, 'plugins/notes', [{ id: 'notes-gate', kind: 'rule', title: 'Notes gate, reworded', text: 'Notes are checked twice.', origin: 'mine' } as never, { id: 'notes-rule', title: 'Notes rule', text: 'Notes are short.' }]);
await oStore2.remove(BRETT, 'token-driven-styling'); await oStore2.restore(BRETT, 'token-driven-styling');
await oStore2.seed();
check('changing, resetting, reordering, registering again, removing and restoring, seeding: no origin moved', eq(await originsNow(), o0), await originsNow());
check('a rule Brett adds is his; one he adds for a gate\'s owner is a gate; an added rule cannot name its origin', (await oStore2.add(BRETT, { id: 'another-of-his', title: 'Another of his', text: 'Do it so.', origin: 'framework' } as never)).origin === 'mine'
  && (await oStore2.add(BRETT, { id: 'his-pipeline-gate', owner: 'pipeline', kind: 'gate', title: 'His pipeline gate', text: 'At most two.' })).origin === 'gate');
check('only Brett moves a rule', (await codeOf(() => oStore2.moveOrigin(READER, 'his-own-rule', 'framework'))) === 'refused' && (await codeOf(() => oStore2.moveOrigin({ name: 'plugins/notes', owner: 'plugins/notes' }, 'notes-rule', 'mine'))) === 'refused'
  && (await oStore2.get('his-own-rule'))?.origin === 'mine');
const movedRow = await oStore2.moveOrigin(BRETT, 'his-own-rule', 'framework');
const keptRow = (await oStore2.get('his-own-rule'))!;
check('the move changes the origin and nothing else', movedRow.origin === 'framework' && eq(stripped(keptRow), stripped({ ...keptRow, origin: 'mine' })) && keptRow.title === 'His own rule, renamed' && keptRow.changedBy === 'Brett' && keptRow.state === 'watch');
check('a move is written down and can be read back', eq((await oStore2.origins())?.moves.map((m) => [m.id, m.from, m.to, m.by]), [['his-own-rule', 'mine', 'framework', 'Brett']]));
check('and it moves back', (await oStore2.moveOrigin(BRETT, 'his-own-rule', 'mine')).origin === 'mine' && (await oStore2.origins())?.moves.length === 2);
check('a framework rule can be moved to his', (await oStore2.moveOrigin(BRETT, 'own-dropdowns-and-popups', 'mine')).origin === 'mine' && (await oStore2.moveOrigin(BRETT, 'own-dropdowns-and-popups', 'framework')).origin === 'framework');
check('a gate stays a gate, and nothing moves to the gates', (await codeOf(() => oStore2.moveOrigin(BRETT, 'pipeline-fix-cap', 'mine'))) === 'refused' && (await codeOf(() => oStore2.moveOrigin(BRETT, 'his-own-rule', 'gate'))) === 'invalid'
  && (await codeOf(() => oStore2.moveOrigin(BRETT, 'no-such-rule', 'mine'))) === 'not_found');
check('moving to where it is changes nothing', (await oStore2.moveOrigin(BRETT, 'his-own-rule', 'mine')).origin === 'mine' && (await oStore2.origins())?.moves.length === 4);

// a changed framework rule gives its default and goes back
const changedFw = await oStore2.change(BRETT, 'light-and-dark-themes', { text: 'Every skin ships light and dark, and he likes dark.', state: 'watch' });
const dflt = ruleDefault(changedFw);
const shippedText = doc.rules.find((r: any) => r.id === 'light-and-dark-themes').text;
check('a framework rule he changed stays a framework rule and gives the default\'s words', changedFw.origin === 'framework' && dflt.changed && dflt.label === 'Changed by you' && eq(dflt.fields.map((f) => f.field), ['text', 'state'])
  && dflt.fields[0]!.shipped === shippedText && dflt.fields[0]!.yours === changedFw.text && dflt.shipped?.state === 'on');
const backOne = await oStore2.reset(BRETT, 'light-and-dark-themes', ['text']);
check('one field goes back and the other stays his', backOne.text === shippedText && backOne.state === 'watch' && eq(ruleDefault(backOne).fields.map((f) => f.field), ['state']) && backOne.origin === 'framework');
const backAll = await oStore2.reset(BRETT, 'light-and-dark-themes');
check('put back whole: the default\'s words, not marked any more, still a framework rule', backAll.text === shippedText && backAll.state === 'on' && !ruleDefault(backAll).changed && backAll.origin === 'framework');
check('a rule of his own has no default to go back to', (await codeOf(() => oStore2.reset(BRETT, 'another-of-his'))) === 'invalid' && ruleDefault((await oStore2.get('another-of-his'))!).shipped === null);

/* ------------------------------------------------------------------ how a rule is caught: a check as data, or read by the build */

const RC = await mjs('./rules-checks.mjs');
check('the store and the runner know the same kinds of check', eq([...RULE_CHECK_KINDS], [...RC.CHECK_KINDS]));
const CHECK_EXAMPLES: unknown[] = [
  { kind: 'files', in: 'apps/**/*.ts', must: 'not-have', text: 'localStorage' }, { kind: 'files', in: ['apps/**/*.ts'], must: 'have', pattern: '^export ' }, { kind: 'files', in: 'apps/*/secrets.txt', must: 'not-have' },
  { kind: 'each', of: 'plugin', has: 'README.md' }, { kind: 'each', of: 'app', has: 'project.manifest.json', key: 'name' }, { kind: 'count', of: 'lines', in: '**/*.ts', max: 2000 }, { kind: 'count', of: 'matches', in: '**/*.ts', text: 'TODO', max: 0, per: 'all' },
  { kind: 'exists', what: 'command', id: 'open', in: 'plugin', every: true }, { kind: 'exists', what: 'setting', id: 'rowHeight' }, { kind: 'exists', what: 'file', id: 'README.md' },
  // and ones that cannot be kept
  null, 'files', {}, { kind: 'ask-claude' }, { kind: 'files', in: 'a', must: 'maybe' }, { kind: 'files', must: 'have' }, { kind: 'files', in: 'a', must: 'have', pattern: '(' }, { kind: 'files', in: 'a', must: 'have', text: 'x', pattern: 'y' },
  { kind: 'each', of: 'app' }, { kind: 'each', of: 'app', has: 'a.json', key: 'x', text: 'y' }, { kind: 'count', of: 'lines', in: 'a', max: -1 }, { kind: 'count', of: 'matches', in: 'a', max: 1 }, { kind: 'count', of: 'words', in: 'a', max: 1 },
  { kind: 'exists', what: 'button', id: 'x' }, { kind: 'exists', what: 'command' }, { kind: 'exists', what: 'command', id: 'x', every: 'yes' }, { kind: 'files', in: 'a', must: 'have', text: 'x'.repeat(9000) },
];
check('the store refuses exactly what the runner could not run', CHECK_EXAMPLES.every((c) => eq(ruleCheckProblems(c), RC.checkProblems(c))) && CHECK_EXAMPLES.slice(0, 10).every((c) => !ruleCheckProblems(c).length) && CHECK_EXAMPLES.slice(10).every((c) => ruleCheckProblems(c).length > 0),
  CHECK_EXAMPLES.filter((c) => !eq(ruleCheckProblems(c), RC.checkProblems(c))));
const noCheck = (await oStore2.get('another-of-his'))!;
check('a rule with no check is read by the build, and says it is a judgment call', caughtBy(noCheck) === 'read' && caughtWords(noCheck).label === CAUGHT_WORDS.read && /judgment call/.test(caughtWords(noCheck).says) && /splitter/.test(caughtWords(noCheck).says));
check('a rule CI has a check for is checked by code', caughtBy((await oStore2.get('token-driven-styling'))!) === 'code' && caughtWords((await oStore2.get('token-driven-styling'))!).label === 'Checked by code');
const vBefore = (await oStore2.slice({ owner: 'framework', state: 'any' })).version;
const withCheck = await oStore2.setCheck(BRETT, 'another-of-his', { kind: 'files', in: 'apps/**/*.ts', must: 'not-have', text: 'localStorage' });
check('a check is kept with its rule as data, and the rule is then checked by code', eq(withCheck.check, { in: 'apps/**/*.ts', kind: 'files', must: 'not-have', text: 'localStorage' }) && caughtBy(withCheck) === 'code' && /stopped/.test(caughtWords(withCheck).says) && withCheck.origin === 'mine'
  && eq((await createRulesStore({ db: oDb, defaults, now: oNow, cacheMs: 0 }).get('another-of-his'))?.check, withCheck.check));
check('the version a reader sees moves when a check is kept', (await oStore2.slice({ owner: 'framework', state: 'any' })).version !== vBefore);
check('on Watch it says a break is only told', /only told/.test(caughtWords({ ...withCheck, state: 'watch' }).says));
check('a check the runner could not run is refused, and only Brett keeps one', (await codeOf(() => oStore2.setCheck(BRETT, 'another-of-his', { kind: 'ask-claude' }))) === 'invalid' && (await codeOf(() => oStore2.setCheck(BRETT, 'another-of-his', { kind: 'files', in: 'a', must: 'have', pattern: '(' }))) === 'invalid'
  && (await codeOf(() => oStore2.setCheck(READER, 'another-of-his', null))) === 'refused' && eq((await oStore2.get('another-of-his'))?.check, withCheck.check));
const waiting = await oStore2.setCheck(BRETT, 'another-of-his', null, 'whether two screens look alike');
check('a rule that needs a check the framework has no kind for is marked, and read by builds in the meantime', waiting.check === null && waiting.waits === 'whether two screens look alike' && caughtBy(waiting) === 'read' && /no kind for yet \(whether two screens look alike\)/.test(caughtWords(waiting).says));
check('a rule with a check waits for nothing', (await oStore2.setCheck(BRETT, 'another-of-his', { kind: 'each', of: 'plugin', has: 'README.md' }, 'ignored')).waits === '');
check('changing a rule keeps its check, and a change cannot name one', (await oStore2.change(BRETT, 'another-of-his', { why: 'Because.' })).check?.kind === 'each' && (await codeOf(() => oStore2.change(BRETT, 'another-of-his', { check: null } as never))) === 'invalid');
check('taking the check off', (await oStore2.setCheck(BRETT, 'another-of-his', null)).check === null && caughtBy((await oStore2.get('another-of-his'))!) === 'read');

// the commands a host adds for the move, the check and the origins list
const who = { by: BRETT as RulesBy };
const cmds = rulesStoreCommands({ store: oStore2, by: () => who.by });
const cmdOf = (id: string) => cmds.find((c) => c.id === `rules.${id}`)!;
check('three commands, and the two that change something are his alone', eq(cmds.map((c) => c.id), ['rules.origin', 'rules.check', 'rules.origins']) && eq([...RULES_STORE_PERSON_ONLY], ['amberx.rules.origin', 'amberx.rules.check']));
const viaCmd = await cmdOf('origin').run({ id: 'his-own-rule', to: 'framework' }) as any;
check('the move as a command answers the rule with its words', viaCmd.rule.origin === 'framework' && viaCmd.rule.originLabel === 'Framework rules' && viaCmd.rule.caught.label === 'Read by the build' && viaCmd.rule.default.changed === false);
await cmdOf('origin').run({ id: 'his-own-rule', to: 'mine' });
who.by = READER;
check('asked by anybody else it is refused in the shell\'s own codes', (await codeOf(() => cmdOf('origin').run({ id: 'his-own-rule', to: 'framework' }))) === 'invalid' && (await codeOf(() => cmdOf('check').run({ id: 'his-own-rule', check: null }))) === 'invalid'
  && (await oStore2.get('his-own-rule'))?.origin === 'mine');
who.by = BRETT;
check('a rule that is not there is not available; a move with no rule named is invalid', (await codeOf(() => cmdOf('origin').run({ id: 'no-such-rule', to: 'mine' }))) === 'not_available' && (await codeOf(() => cmdOf('origin').run({ to: 'mine' }))) === 'invalid');
const listed = await cmdOf('origins').run({}) as any;
check('the origins list: counts per origin, the tabs\' words, and the migration with his moves', listed.counts.all === (await oStore2.slice({ state: 'any' })).rules.length && listed.counts.mine + listed.counts.framework + listed.counts.gate === listed.counts.all
  && listed.words.mine.label === 'My rules' && listed.record.rows.length === mig.rows.length && listed.record.moves.length >= 6);
check('a check kept by command', ((await cmdOf('check').run({ id: 'his-own-rule', check: { kind: 'exists', what: 'setting', id: 'rowHeight' } })) as any).rule.caught.label === 'Checked by code' && ((await cmdOf('check').run({ id: 'his-own-rule', check: null })) as any).rule.check === null);

/* ------------------------------------------------------------------ nothing is kept anywhere else */

for (const f of ['./rules-store.ts', './rules-api.ts']) {
  const code = String(readFileSync(here(f), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const hit = /localStorage|sessionStorage|indexedDB|document\.cookie|node:fs|require\(|writeFile|appendFile|process\.env|password/i.exec(code);
  check(`${f} keeps nothing outside the database it is handed, and holds no credential`, !hit, hit?.[0]);
}

console.log(`rules-store: ${passed} passed, ${failed} failed (${defaults.length} shipped rows: ${[...new Set(defaults.map((r) => r.owner))].map((o) => `${o} ${defaults.filter((r) => r.owner === o).length}`).join(', ')})`);
if (failed) (globalThis as any).process.exit(1);
}
main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
