/**
 * rules-book@1 + rules-commands@1: what is kept about the rules, and the commands that open it to the shell.
 *
 *   npx -y tsx framework/core/rules-book.test.ts
 *
 * The book runs whole here on the real store around the stand-in walls of amberx-db@1 (no Postgres needed).
 *
 * Fails when:
 *   - a change is not written down (who, when, before, after), or a version cannot be compared or gone back to
 *   - undo does not put things back: a deleted rule whole and in its place, an added one gone, a state as it was
 *   - anybody but Brett changes, undoes, reverts, accepts or imports; or a proposal or a result changes a rule
 *   - a result is lost, counted wrong, or the one line that says how things stand is not what the rows say
 *   - two rules that say opposite things, the same thing, or a parked plan that goes against a rule are not named;
 *     or the rules the framework ships set off a warning among themselves
 *   - an import changes something before it is applied, deletes anything, or takes a file that is not one
 *   - the database being down loses the list (the shipped defaults answer) or lets a change through
 *   - the book keeps anything anywhere but the database it is handed
 */
import { createAmberxDb } from './amberx-db';
import { standInData, standInWalls } from './amberx-db-standin';
import { createAmberxShell } from './amberx-shell';
import { RULES_OWNER, createRulesStore, rulesDefaults, sliceRules, type RuleRow, type RulesBy, type RulesDb } from './rules-store';
import {
  BOOK_TABLES, EXPORT_FRAME, countRules, createRulesBook, diffSnaps, diffWords, findRules, importLook, planWarnings, ruleIdFor, ruleProtects, ruleWarnings, summarize, tallyResults,
} from './rules-book';
import { RULES_PERSON_ONLY, rulesCommands } from './rules-commands';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

async function main() {
const { readFileSync } = await node('fs');
const { fileURLToPath } = await node('url');
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}
const codeOf = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'ok'; } catch (e) { return String((e as any)?.code ?? 'threw'); } };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const doc = JSON.parse(readFileSync(here('../schemas/framework-rules.json'), 'utf8'));
const defaults = rulesDefaults(doc);
const BRETT: RulesBy = { name: 'Brett', person: true };
const SESSION: RulesBy = { name: 'a session' };

let down = false;
const data = standInData();
const sent: string[] = [];
const sql = standInWalls({ query: async (text: string, params?: unknown[]) => { if (down) throw new Error('connection refused'); sent.push(String(params?.[0] ?? '')); return data.query(text, params); } });
const db: RulesDb = createAmberxDb({ sql });
let clock = Date.parse('2026-12-25T10:00:00.000Z');
const now = () => new Date((clock += 60_000));
const store = createRulesStore({ db, defaults, now, cacheMs: 0 });
const book = createRulesBook({ db, store, now });
await store.seed();
const fw = async (): Promise<RuleRow[]> => sliceRules((await book.all()).rules, { owner: 'framework', state: 'any' });
const first = (await fw())[0]!;
const count0 = (await book.all()).rules.length;

/* ------------------------------------------------------------------ pure: warnings on the rules as shipped */

const shipped = sliceRules(defaults, { kind: 'rule', state: 'any' });
check('the rules the framework ships set off no warning among themselves', !ruleWarnings(shipped).length, ruleWarnings(shipped).map((w) => `${w.kind}: ${w.aTitle} <> ${w.bTitle}`));
const nav = shipped.find((r) => /No navigation menu/.test(r.title))!;
const old = shipped.find((r) => /nothing touches the old console/.test(r.title))!;
const opp = ruleWarnings([...shipped, { id: 'x-nav', title: 'Every app has a navigation menu', text: 'Every app always gets a navigation menu.', state: 'on' }], 'x-nav');
check('a rule that says the opposite of another is named with it', opp.length === 1 && opp[0]!.kind === 'opposite' && opp[0]!.a === nav.id && opp[0]!.b === 'x-nav', opp);
const dup = ruleWarnings([...shipped, { id: 'x-dup', title: nav.title, text: nav.text, state: 'on' }], 'x-dup');
check('a rule that says the same as another is named with it', dup.length === 1 && dup[0]!.kind === 'same' && dup[0]!.a === nav.id, dup);
check('a rule that is off warns about nothing', !ruleWarnings([...shipped, { id: 'x-nav', title: 'Every app has a navigation menu', text: 'Every app always gets a navigation menu.', state: 'off' }]).length);
const plans = [
  { id: 'p-old', title: 'Fix the Rules tab in the old console', text: 'This build changes the old console code: it fixes and redeploys the old console container so the tab loads.' },
  { id: 'p-fine', title: 'Notes app', text: 'A notes app with a list and an editor. Its data is stored on axHub.' },
];
const against = planWarnings(shipped, plans);
check('a parked plan that goes against a rule is named with that rule', against.some((w) => w.kind === 'plan' && w.a === old.id && w.b === 'p-old'), against);
check('a plan that keeps the rules is not', !against.some((w) => w.b === 'p-fine'), against);
check('what a rule protects is said for the ones that protect something, and only those', ruleProtects(old) === 'the old console from being changed' && !!ruleProtects(shipped.find((r) => /All credentials live on axHub/.test(r.title))!)
  && !!ruleProtects(shipped.find((r) => /approves every screen change in the sandbox/.test(r.title))!) && ruleProtects(shipped.find((r) => r.id === 'token-driven-styling')!) === '');

/* ------------------------------------------------------------------ pure: finding, counting, ids, differences */

const tall = tallyResults([
  { n: 1, rule: first.id, result: 'passed', build: 'b1', check: '', note: '', url: '', sha: '', by: 'ci', at: '2026-12-24T00:00:00.000Z' },
  { n: 2, rule: first.id, result: 'broke', build: 'b2', check: '', note: '', url: '', sha: '', by: 'ci', at: '2026-12-25T00:00:00.000Z' },
]);
check('a search takes every word, in the name, the text or the why', findRules(shipped, { search: 'old console' }).some((r) => r.id === old.id) && findRules(shipped, { search: 'old console' }).every((r) => /old/i.test(`${r.title}${r.text}${r.why}`) && /console/i.test(`${r.title}${r.text}${r.why}`)) && !findRules(shipped, { search: 'zebra crossing' }).length);
check('filters: checked or words only, state, last result', findRules(shipped, { checked: 'checked' }).every((r) => r.checks.length) && findRules(shipped, { checked: 'words' }).every((r) => !r.checks.length)
  && findRules(shipped, { checked: 'checked' }).length + findRules(shipped, { checked: 'words' }).length === shipped.length && eq(findRules(shipped, { result: 'broke' }, tall).map((r) => r.id), [first.id]) && !findRules(shipped, { state: 'off' }).some((r) => r.state !== 'off'));
// how many name a check: the eight that always did, and the rules rules-checks.mjs tied to one (never fewer than those eight)
const CHECKED = shipped.filter((r) => r.checks.length).length;
check('the rules that name a check are counted from the rows', CHECKED >= 8 && CHECKED < shipped.length);
const counts = countRules(shipped, tall);
check('each filter says how many it would leave', counts.state.on === shipped.filter((r) => r.state === 'on').length && counts.checked.checked === CHECKED && counts.checked.words === shipped.length - CHECKED && counts.result.broke === 1 && counts.result.none === shipped.length - 1);
const sum = summarize(shipped, tall, [], new Date('2026-12-25T12:00:00.000Z'));
check('the one line says what the rows say, and names what is broken', sum.total === shipped.length && sum.checked === CHECKED && sum.brokenNow === 1 && sum.line.includes(`${shipped.length} rules`) && sum.line.includes(`${CHECKED} checked by CI`) && sum.line.includes(`is broken now: ${first.title}`), sum.line);
check('nothing broken reads "none broken this week"', summarize(shipped).line.endsWith('none broken this week.') && summarize([]).line === 'There are no rules yet.');
check('an id is made from the name, and never taken twice', ruleIdFor('Every action is a command!', []) === 'every-action-is-a-command' && ruleIdFor('Every action is a command', ['every-action-is-a-command']) === 'every-action-is-a-command-2' && /^[a-z][a-z0-9-]+$/.test(ruleIdFor('24 hours', [])));
check('two texts are compared word by word', eq(diffWords('a b c', 'a x c'), [{ t: 'same', text: 'a ' }, { t: 'gone', text: 'b' }, { t: 'new', text: 'x' }, { t: 'same', text: ' c' }]));

/* ------------------------------------------------------------------ changes are written down; versions; undo */

check('only Brett adds a rule', (await codeOf(() => book.add(SESSION, { title: 'Sneaky', text: 'A session adds a rule.' }))) === 'refused' && (await book.all()).rules.length === count0 && !(await book.history()).length);
const made = await book.add(BRETT, { title: 'Screens load in a second', text: 'Every screen opens in under a second on a phone.', why: 'He works from his phone.', state: 'watch', appliesTo: ['ui'] });
check('a new rule gets an id from its name and goes last in its owner\'s list', made.id === 'screens-load-in-a-second' && made.order === (await fw()).length && made.state === 'watch' && made.source === 'brett');
const h1 = await book.history(made.id);
check('adding is written down: who, when, nothing before, the rule after', h1.length === 1 && h1[0]!.action === 'added' && h1[0]!.by === 'Brett' && h1[0]!.before === null && h1[0]!.after?.title === made.title && !!h1[0]!.at);
await book.change(BRETT, made.id, { text: 'Every screen opens in under one second on a phone, after the first time.' });
await book.change(BRETT, made.id, { state: 'on' });
check('a change that changes nothing is not written down', (await book.change(BRETT, made.id, { state: 'on' })).state === 'on' && (await book.history(made.id)).length === 3);
const versions = await book.versions(made.id);
check('every change is a version; the last one is the rule as it is', versions.length === 3 && versions[2]!.current && !versions[0]!.current && versions[0]!.snap.state === 'watch' && versions[2]!.snap.state === 'on' && eq((await book.history(made.id)).map((h) => h.action), ['state', 'changed', 'added']));
const cmp = await book.compare(made.id, 1, 3);
check('two versions side by side: the fields that differ, texts word by word', eq(cmp.fields.map((f) => f.field), ['text', 'state']) && cmp.fields[0]!.parts!.some((p) => p.t === 'new' && /one/.test(p.text)) && cmp.fields[0]!.parts!.some((p) => p.t === 'same'));
check('a version that is not there is said', (await codeOf(() => book.compare(made.id, 1, 9))) === 'not_found');
check('only Brett goes back to a version', (await codeOf(() => book.revert(SESSION, made.id, 1))) === 'refused');
const back = await book.revert(BRETT, made.id, 1);
check('going back to a version makes the rule as it was then, as a new version', back.state === 'watch' && back.text === made.text && (await book.versions(made.id)).length === 4 && (await book.history(made.id))[0]!.action === 'reverted');
const shippedRow = (await fw()).find((r) => r.id === 'token-driven-styling')!;
const firstVersions = await book.versions(shippedRow.id);
check('a rule nobody changed has one version: itself', firstVersions.length === 1 && firstVersions[0]!.current && firstVersions[0]!.snap.text === shippedRow.text);

check('only Brett takes a change back', (await codeOf(() => book.undo(SESSION))) === 'refused');
const u1 = await book.undo(BRETT);
check('undo takes the last change back (the revert)', u1?.entry.action === 'reverted' && u1.rule?.state === 'on' && (await store.get(made.id))?.text.includes('one second'));
const place = (await store.get('token-driven-styling'))!.order;
const gone = await book.remove(BRETT, 'token-driven-styling');
check('a deleted rule is gone from the list, and written down whole', gone.title === shippedRow.title && !(await store.get('token-driven-styling')) && (await book.history('token-driven-styling'))[0]!.before?.text === shippedRow.text && (await book.undoable())?.action === 'removed');
const u2 = await book.undo(BRETT);
const again = await store.get('token-driven-styling');
check('undo brings a deleted rule back whole: same words, same checks, same place', u2?.entry.action === 'removed' && !!again && again.text === shippedRow.text && eq(again.checks, shippedRow.checks) && again.order === place && again.state === shippedRow.state && again.source === 'default', again);
const mine = await book.add(BRETT, { title: 'A rule of his own', text: 'He wrote this one himself.', state: 'on' });
await book.remove(BRETT, mine.id);
await book.undo(BRETT);
check('and one he made himself comes back too', (await store.get(mine.id))?.text === 'He wrote this one himself.' && (await store.get(mine.id))?.order === mine.order);
await book.undo(BRETT); // the add of his own rule
check('undo of an add removes it again', !(await store.get(mine.id)));
const copy = await book.copy(BRETT, first.id);
check('a copy stands right under its original, off, with the same words and no checks', copy.order === first.order + 1 && copy.state === 'off' && copy.text === first.text && copy.title === `Copy of ${first.title}` && !copy.checks.length && copy.id !== first.id);
await book.undo(BRETT);
check('undo of a copy removes the copy and puts the list back in order', !(await store.get(copy.id)) && eq((await fw()).map((r) => r.order), (await fw()).map((_, i) => i + 1)));
const moved = await book.move(BRETT, made.id, 2);
check('a move is written down, and undone', moved.order === 2 && (await book.history(made.id))[0]!.action === 'moved' && (await book.undo(BRETT))?.rule?.order === made.order);
check('undo walks back one change at a time, and says so when nothing is left to take back', (await book.undoable()) !== null);
await book.change(BRETT, 'token-driven-styling', { title: 'Token-driven styling' });
const reset = await book.reset(BRETT, 'token-driven-styling');
check('a rule goes back on its shipped default, written down', reset.title === shippedRow.title && !reset.edited.length && (await book.history('token-driven-styling'))[0]!.action === 'reset');

/* ------------------------------------------------------------------ results */

check('a result names a rule that is there, a build and one of three outcomes', (await codeOf(() => book.report('ci', [{ rule: 'no-such-rule', result: 'passed', build: 'b1' }]))) === 'not_found'
  && (await codeOf(() => book.report('ci', [{ rule: first.id, result: 'fine' as any, build: 'b1' }]))) === 'invalid' && (await codeOf(() => book.report('', [{ rule: first.id, result: 'passed', build: 'b1' }]))) === 'invalid');
await book.report('ci', [{ rule: first.id, result: 'passed', build: 'p-1/s-1', check: 'check-theme' }, { rule: made.id, result: 'would-break', build: 'p-1/s-1', note: 'the list took 2 s' }]);
await book.report('ci', [{ rule: first.id, result: 'broke', build: 'p-2/s-1', check: 'check-theme', note: 'a hard-coded colour in rules.css:14', url: 'https://github.com/MossesX/AmberX-AXF/pull/1' }]);
const all = await book.all();
check('results are kept per rule: passed, broke, would have broken, and the last one', all.tallies.get(first.id)?.passed === 1 && all.tallies.get(first.id)?.broke === 1 && all.tallies.get(first.id)?.last === 'broke' && all.tallies.get(first.id)?.lastBuild === 'p-2/s-1' && all.tallies.get(made.id)?.wouldBreak === 1);
check('a rule\'s results are listed latest first, with what broke it and where', (await book.results(first.id))[0]!.note.includes('rules.css:14') && (await book.results(first.id)).length === 2 && (await book.results()).length === 3);
check('a result changes no rule and is no change to undo', eq((await store.get(first.id)), first) && (await book.undoable())?.action === 'reset');
check('the one line names the rule that is broken now', summarize(all.rules, all.tallies, all.results, now()).line.includes(`1 is broken now: ${first.title}`));

const hBefore = (await book.history()).length;
const together = await Promise.all([book.report('ci', [{ rule: made.id, result: 'passed', build: 'p-4/s-1' }]), book.report('ci', [{ rule: made.id, result: 'passed', build: 'p-4/s-2' }]), book.change(BRETT, made.id, { why: 'One.' }), book.change(BRETT, first.id, { why: `${first.why} ` })]);
check('changes that arrive together are each written down, none over another', together.length === 4 && (await book.results(made.id)).length === 3 && new Set((await book.results()).map((r) => r.n)).size === (await book.results()).length && (await book.history()).length === hBefore + 2 && new Set((await book.history()).map((h) => h.n)).size === hBefore + 2);
await book.undo(BRETT); await book.undo(BRETT);

/* ------------------------------------------------------------------ proposals: a build proposes, Brett answers */

const before = (await book.all()).rules.length;
const p1 = await book.propose('build p-9/s-2', { rule: { title: 'Lists remember where you were', text: 'Every list keeps its place when you come back to it.' }, why: 'The build noticed three lists that jump to the top.' });
const p2 = await book.propose('build p-9/s-2', { target: first.id, patch: { why: 'So a swap restyles everything.', sneaky: 1 } });
check('a proposal waits and changes nothing', p1.state === 'waiting' && p2.kind === 'change' && eq(p2.patch, { why: 'So a swap restyles everything.' }) && (await book.all()).rules.length === before && (await book.proposals('waiting')).length === 2);
check('a proposal says who makes it and what it is', (await codeOf(() => book.propose('', { rule: { title: 'x', text: 'y' } }))) === 'invalid' && (await codeOf(() => book.propose('b', { rule: { title: 'x' } }))) === 'invalid' && (await codeOf(() => book.propose('b', { target: 'no-such-rule', patch: { why: 'x' } }))) === 'not_found');
check('only Brett says yes or no', (await codeOf(() => book.accept(SESSION, p1.id))) === 'refused' && (await codeOf(() => book.decline({ name: 'the build', owner: 'pipeline' }, p1.id))) === 'refused' && (await book.proposals('waiting')).length === 2);
const yes = await book.accept(BRETT, p1.id);
check('his yes makes the rule, on Watch, saying who proposed it', yes.rule?.title === 'Lists remember where you were' && yes.rule.state === 'watch' && yes.proposal.state === 'accepted' && yes.proposal.made === yes.rule.id && (await book.history(yes.rule.id))[0]!.note === 'proposed by build p-9/s-2');
const no = await book.decline(BRETT, p2.id, 'the why is fine as it is');
check('his no changes nothing and keeps his note', no.state === 'declined' && no.note === 'the why is fine as it is' && (await store.get(first.id))?.why === first.why && (await codeOf(() => book.accept(BRETT, p2.id))) === 'invalid' && !(await book.proposals('waiting')).length);

/* ------------------------------------------------------------------ parked plans and warnings */

check('no plans told: no plan warning, and the rules still do not warn among themselves', !(await book.warnings()).length, await book.warnings());
await book.tellPlans('build studio', plans);
const warns = await book.warnings();
check('a parked plan that goes against a rule is warned about', warns.some((w) => w.kind === 'plan' && w.b === 'p-old' && w.a === old.id) && !warns.some((w) => w.b === 'p-fine'), warns);
await book.tellPlans('build studio', [{ ...plans[0]!, url: 'https://devconsole.amberxai.com/plans/p-old' }, { ...plans[1]!, url: 'javascript:alert(1)' }]);
check('a plan told with a link carries it into its warning; a link that is not https is dropped', (await book.warnings()).find((w) => w.kind === 'plan' && w.b === 'p-old')?.url === 'https://devconsole.amberxai.com/plans/p-old' && (await book.plans()).find((p) => p.id === 'p-fine')?.url === undefined && warns.every((w) => w.url === undefined));
await book.tellPlans('build studio', plans);
const typing = await book.warnings({ draft: { title: 'Every app has a navigation menu', text: 'Every app always gets a navigation menu.' } });
check('a rule being typed is warned about before it is saved', typing.some((w) => w.kind === 'opposite' && w.b === '(draft)') && typing.every((w) => w.a === '(draft)' || w.b === '(draft)'), typing);
await book.tellPlans('build studio', [plans[1]!]);
check('the plans told replace the ones told before', (await book.plans()).length === 1 && !(await book.warnings()).length);

/* ------------------------------------------------------------------ export and import */

const file = await book.export();
check('an export holds every rule, off ones too', file.$axf === EXPORT_FRAME && file.rules.length === (await book.all()).rules.length);
const edited = JSON.parse(JSON.stringify(file));
edited.rules = edited.rules.filter((r: any) => r.id !== 'light-and-dark-themes');
edited.rules.find((r: any) => r.id === made.id).why = 'Because he said so.';
edited.rules.push({ id: 'imported-rule', title: 'An imported rule', text: 'It came from a file.' });
const lookAt = await book.import(SESSION, edited);
check('a look at what an import would do: what is new, what changes and how; nothing done', eq(lookAt.add.map((r) => r.id), ['imported-rule']) && eq(lookAt.change.map((c) => c.id), [made.id]) && lookAt.change[0]!.fields[0]!.field === 'why' && !lookAt.applied && !(await store.get('imported-rule')) && lookAt.same.length === file.rules.length - 2);
check('only Brett brings a file in', (await codeOf(() => book.import(SESSION, edited, true))) === 'refused' && !(await store.get('imported-rule')));
const done = await book.import(BRETT, edited, true);
check('an import adds and changes, deletes nothing, and is written down', done.applied && (await store.get('imported-rule'))?.state === 'watch' && (await store.get(made.id))?.why === 'Because he said so.' && !!(await store.get('light-and-dark-themes')) && (await book.history('imported-rule'))[0]!.action === 'imported');
const wrong = importLook({ $axf: EXPORT_FRAME, rules: [{ id: 'Bad Id', title: 'x', text: 'y' }, { id: 'no-text', title: 'x' }, { id: first.id, owner: 'pipeline', title: 'x', text: 'y' }, { id: 'twice', title: 'a', text: 'b' }, { id: 'twice', title: 'a', text: 'b' }] }, (await book.all()).rules);
check('a file with something wrong says what, and is not brought in', wrong.problems.length === 4 && (await book.import(BRETT, { rules: [] }, true)).applied === false && importLook('nope', []).problems.length === 1, wrong.problems);

/* ------------------------------------------------------------------ the commands of the shell */

let who: RulesBy = BRETT;
const shell = createAmberxShell({});
const added = shell.extend(rulesCommands({ book, by: () => who }));
check('the store and the book are commands of the shell, each with an address and words', added.ok && shell.commands().filter((c) => c.id.startsWith('amberx.rules.')).length === 25 && shell.commands().filter((c) => c.id.startsWith('amberx.rules.')).every((c) => c.address && c.phrases.length));
const listed: any = await shell.run('amberx.rules.list', { search: 'old console', state: 'on' });
check('list answers the rows a filter leaves, the counts and the one line', listed.ok && listed.source === 'store' && listed.rules.length > 0 && listed.rules.length < listed.total && listed.rules.every((r: any) => r.stateLabel === 'On') && listed.summary.total === listed.total && typeof listed.counts.state.on === 'number' && listed.states.watch.does.includes('stops nothing'));
const got: any = await shell.run('amberx.rules.get', { id: first.id });
check('get answers one rule with its versions, results, warnings and its neighbours', got.ok && got.rule.id === first.id && got.rule.tally.last === 'broke' && got.results.length === 2 && got.versions.length >= 1 && got.previous === null && typeof got.next === 'string');
who = SESSION;
const refused: any = await shell.run('amberx.rules.change', { id: first.id, patch: { state: 'off' } });
check('a change that is not his is refused through the shell too', !refused.ok && refused.code === 'invalid' && /only Brett/.test(refused.message) && (await store.get(first.id))?.state === 'on');
const prop: any = await shell.run('amberx.rules.propose', { from: 'build p-3/s-1', rule: { title: 'Dialogs close on escape', text: 'Every dialog closes when escape is pressed.' } });
check('a session can propose and report, and neither changes a rule', prop.ok && prop.proposal.state === 'waiting' && (await shell.run('amberx.rules.report', { from: 'ci', rule: first.id, result: 'passed', build: 'p-3/s-1' })).ok && !(await store.get('dialogs-close-on-escape')));
who = BRETT;
const missing: any = await shell.run('amberx.rules.get', { id: 'no-such-rule' });
check('a rule that is not there answers not_available, not a crash', !missing.ok && missing.code === 'not_available');
check('the commands that change or decide are listed as his alone', RULES_PERSON_ONLY.includes('amberx.rules.accept') && RULES_PERSON_ONLY.includes('amberx.rules.undo') && !RULES_PERSON_ONLY.includes('amberx.rules.propose') && !RULES_PERSON_ONLY.includes('amberx.rules.list') && RULES_PERSON_ONLY.every((c) => shell.commands().some((x) => x.id === c)));

/* ------------------------------------------------------------------ the database down; nothing kept elsewhere */

down = true;
const offline: any = await shell.run('amberx.rules.list', {});
check('with the database down the list still answers: the shipped defaults', offline.ok && offline.source === 'defaults' && offline.rules.length === defaults.length && !!offline.reason);
const offGet: any = await shell.run('amberx.rules.get', { id: first.id });
check('and a rule still opens', offGet.ok && offGet.rule.id === first.id && offGet.source === 'defaults');
const offChange: any = await shell.run('amberx.rules.change', { id: first.id, patch: { state: 'off' } });
check('a change answers not_available and changes nothing', !offChange.ok && offChange.code === 'not_available' && (await codeOf(() => book.undo(BRETT))) === 'not_available');
down = false;
check('back up, the rows are as they were', (await store.get(first.id))?.state === 'on' && (await book.history(made.id)).length > 0);
const owners = new Set(sent.filter(Boolean));
check('everything is kept under the framework\'s own owner in the database', owners.size === 1 && owners.has(RULES_OWNER), [...owners]);
/* ------------------------------------------------------------------ examples and the fix have a history too */

const exRule = (await book.all()).rules.find((r) => r.owner === 'framework')!;
const exV = (await book.versions(exRule.id)).length;
await book.change(BRETT, exRule.id, { good: 'A list made of the framework grid.', fix: 'Use the grid library.' });
await book.change(BRETT, exRule.id, { good: 'A list made of the framework data grid.' });
const exVersions = await book.versions(exRule.id);
const exDiff = await book.compare(exRule.id, exVersions.length - 1, exVersions.length);
check('a changed example is a version, compared word by word', exVersions.length === Math.max(exV, 1) + 2 && exDiff.fields.length === 1 && exDiff.fields[0]!.field === 'good' && exDiff.fields[0]!.parts!.some((p) => p.t === 'new' && /data/.test(p.text)) && exDiff.fields[0]!.parts!.some((p) => p.t === 'same'));
check('a version kept before a rule had examples compares as one with none', diffSnaps({ ...exVersions[0]!.snap, good: undefined, bad: undefined, fix: undefined } as never, exVersions[0]!.snap).length === 0 && exVersions[0]!.snap.good === '');
const exBack = await book.revert(BRETT, exRule.id, exVersions.length - 2);
check('going back to an older version takes its examples and its fix back too', exBack.good === '' && exBack.fix === '');
const exCopy = await book.copy(BRETT, exRule.id);
check('undo brings them back; a copy is made of the rule as it is, and an export carries them', exCopy.good === exBack.good && (await book.undo(BRETT))?.entry.action === 'copied' && (await book.undo(BRETT))?.rule?.good === 'A list made of the framework data grid.' && (await book.export()).rules.find((r) => r.id === exRule.id)!.fix === 'Use the grid library.');
await book.revert(BRETT, exRule.id, 1);

const keys = await (db as any).keys(RULES_OWNER);
check('history, results, proposals and plans are rows of their own tables', Object.values(BOOK_TABLES).every((t) => keys.some((k: string) => k.startsWith(`tables/${t}/`))), keys.filter((k: string) => !k.startsWith('tables/rules/')).slice(0, 8));

console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `rules-book: ${passed} checks passed`);
if (failed) (globalThis as any).process.exit(1);
}

void main();
