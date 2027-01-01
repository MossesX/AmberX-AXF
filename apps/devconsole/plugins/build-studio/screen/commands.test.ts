/**
 * Build Studio's sub build and pieces commands (screen/commands.ts), by themselves: the voice and axHub answers, on a
 * document in memory. No shell, no screen drawn.
 *
 *   npx -y tsx apps/devconsole/plugins/build-studio/screen/commands.test.ts
 *
 * Fails when:
 *   - "open the sub build" does not open the one sub build, does not ask which (naming them) when there are two, or
 *     a sub build has no way back to the build it came from
 *   - "queue the sub build" queues more than once, queues one that is not waiting, queues for anyone but Brett, or
 *     leaves `subWaiting` on it
 *   - a build's answer does not name its sub builds and how they stand (waiting, running, failed, landed), or says
 *     just Landed when steps moved to a sub build
 *   - "how many pieces" does not give the line of 3 on a running build, say a build is being split, read one step and
 *     one piece as singular, or answer a stopped or landed build from its kept pieces; or any of it changes a piece
 */
import * as M from '../model';
import { screenCommands, buildSaid } from './commands';
import type { ScreenDeps } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

let failed = 0;
let passed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}` : ''}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/* ---------------------------------------------------------------- a document in memory */

const plan = (n: number, extra: M.Rec = {}) => Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, title: `Plan step ${i + 1}`, text: 'Do it.', status: 'todo', ...extra }));
const piece = (id: string, covers: string[], status = 'todo') => ({ id, title: `Piece ${id}`, text: 'Do it.', covers, status, minutes: 10, after: [] });
const origin = (failedStep = 'q2') => ({ failedStep, why: 'the type check failed three times', branch: 'claude/sub', tries: [{ n: 1, did: 'wrote it', stopped: 'type check', next: 'smaller' }] });

function world(items: M.Rec[]) {
  let raw: M.Rec = M.normalize({ items: clone(items) } as any);
  let writes = 0;
  const ctx: any = { id: 'ctx' };
  const deps: ScreenDeps = {
    read: async () => M.openDoc(clone(raw) as any, {}),
    change: async (_c, fn) => { const doc = M.openDoc(clone(raw) as any, {}); const out = fn(doc); M.closeDoc(doc); raw = M.normalize(doc); writes++; return clone(out); },
    store: () => ({ parent: async () => null }) as any,
    driverSaid: () => '',
  };
  const cmds = screenCommands(deps);
  const run = (id: string, args: M.Rec = {}) => cmds[id]!(args, ctx) as Promise<any>;
  const item = (id: string): any => (raw.items as M.Rec[]).find((x) => x.id === id);
  const codeOf = async (fn: () => Promise<unknown>) => { try { await fn(); return ''; } catch (e: any) { return e?.reason ?? e?.code ?? String(e); } };
  return { run, item, ctx, codeOf, writes: () => writes, doc: () => M.openDoc(clone(raw) as any, {}) };
}

const parent = (extra: M.Rec = {}): M.Rec => ({ id: 'p-a', kind: 'plan', title: 'The port', status: 'landed', steps: [{ ...plan(3)[0], status: 'done' }, { ...plan(3)[1], status: 'failed', movedTo: 'p-a-sub1', movedWhy: 'the type check failed three times' }, { ...plan(3)[2], status: 'done' }], ...extra });
const sub = (id: string, title: string, extra: M.Rec = {}): M.Rec => ({ id, kind: 'plan', title, status: 'planned', steps: plan(1), parentId: 'p-a', origin: origin(), subWaiting: true, ...extra });

/* ---------------------------------------------------------------- "open the sub build": one, then two */
{
  const w = world([parent(), sub('p-a-sub1', 'Port fix one')]);
  const out = await w.run('sub-build.open', { words: 'the port' });
  check('one sub build: "open the sub build of the port" opens it', out.plan.id === 'p-a-sub1' && out.open === true && out.from.id === 'p-a', out);
  check('its answer says what it is and the step it took over', /^The sub build "Port fix one" of "The port", waiting for you\./.test(out.said) && out.said.includes('"Plan step 2"') && out.said.includes('1 try so far'), out.said);
  const open = await w.run('sub-build.open', {});
  check('with no name, it works on the build that is open: now the sub build, so it goes back to the build it came from', open.plan.id === 'p-a' && /^Back to "The port"/.test(open.said) && open.said.includes('Landed, 1 step moved to a sub build'), open);
  const back = await w.run('sub-build.open', { id: 'p-a-sub1', back: true });
  check('"back": from a sub build to its build, whatever is open', back.plan.id === 'p-a', back);
  const agent = await w.run('sub-build.open', { id: 'p-a', by: 'agent' });
  check('asked by someone else (by), it answers but says it opened nothing on his screen', agent.plan.id === 'p-a-sub1' && agent.open === false, agent);
  const lone = world([parent({ steps: plan(2) })]);
  check('a build with no sub build says so and opens nothing', (await lone.codeOf(() => lone.run('sub-build.open', { id: 'p-a' }))) === 'not_found');
  check('and one that is no sub build has no way back', (await lone.codeOf(() => lone.run('sub-build.open', { id: 'p-a', back: true }))) === 'not_found');
}
{
  const w = world([parent(), sub('p-a-sub1', 'Port fix one'), sub('p-a-sub2', 'Port fix two', { status: 'landed', subWaiting: false })]);
  const ask = await w.run('sub-build.open', { id: 'p-a' });
  check('two sub builds: it asks which, naming them and how they stand', ask.ask === true && ask.open === false && same(ask.subBuilds.map((x: any) => x.id), ['p-a-sub1', 'p-a-sub2'])
    && ask.said.includes('"Port fix one" (p-a-sub1), waiting for you') && ask.said.includes('"Port fix two" (p-a-sub2), landed') && /Which one\?/.test(ask.said), ask.said);
  const picked = await w.run('sub-build.open', { id: 'p-a', sub: 'fix two' });
  check('and opens the one he names', picked.plan.id === 'p-a-sub2' && picked.open === true, picked);
  const said = await w.run('sub-build.open', { words: 'port fix one' });
  check('"open sub build port fix one": the words may name the sub build itself', said.plan.id === 'p-a-sub1', said);
  check('a name that is none of them is refused, naming them', (await w.codeOf(() => w.run('sub-build.open', { id: 'p-a', sub: 'nothing like it' }))) === 'not_found');
}

/* ---------------------------------------------------------------- "queue the sub build": once, only a waiting one, only Brett */
{
  const w = world([parent(), sub('p-a-sub1', 'Port fix one')]);
  check('asked by someone else (a pipeline, an agent), it is refused: only Brett queues a sub build', (await w.codeOf(() => w.run('sub-build.queue', { id: 'p-a', by: 'pipeline' }))) === 'refused' && w.item('p-a-sub1').status === 'planned' && w.item('p-a-sub1').subWaiting === true && w.writes() === 0);
  const q1 = await w.run('sub-build.queue', { id: 'p-a' });
  check('his word queues it through the store\'s queue call, and it stops waiting', q1.queued === true && q1.plan.id === 'p-a-sub1' && w.item('p-a-sub1').status === 'queued' && !('subWaiting' in w.item('p-a-sub1')) && w.item('p-a-sub1').parentId === 'p-a' && q1.said === '"Port fix one" is queued.', { q1, it: w.item('p-a-sub1') });
  const q2 = await w.run('sub-build.queue', { id: 'p-a-sub1' });
  check('said again, it says it is already queued and does nothing', q2.queued === false && /already queued/.test(q2.said) && w.writes() === 1, q2);
}
for (const [status, word] of [['building', 'running'], ['landed', 'landed'], ['failed', 'failed']] as const) {
  const w = world([parent(), sub('p-a-sub1', 'Port fix one', { status, subWaiting: false })]);
  const q = await w.run('sub-build.queue', { id: 'p-a' });
  check(`a sub build that is ${word} is not queued: it says so and does nothing`, q.queued === false && q.said.includes(`already ${word}`) && w.writes() === 0 && w.item('p-a-sub1').status === status, q);
}
{
  const w = world([parent({ status: 'building' }), sub('p-a-sub1', 'Port fix one')]);
  const q = await w.run('sub-build.queue', { id: 'p-a-sub1' });
  check('given before its build has landed, his word is kept and it is not queued yet', q.queued === false && w.item('p-a-sub1').status === 'planned' && !!w.item('p-a-sub1').subQueue && /once "The port" has landed/.test(q.said), q);
  const again = await w.run('sub-build.queue', { id: 'p-a-sub1' });
  check('and said again, it says it already has his word and does nothing', again.queued === false && /already has your word/.test(again.said) && w.writes() === 1, again);
}
{
  const w = world([parent(), sub('p-a-sub1', 'Port fix one'), sub('p-a-sub2', 'Port fix two')]);
  const ask = await w.run('sub-build.queue', { id: 'p-a' });
  check('two waiting: it asks which, naming them, and queues nothing', ask.ask === true && ask.queued === false && w.writes() === 0 && ask.said.includes('"Port fix one"') && ask.said.includes('"Port fix two"'), ask);
  const one = await w.run('sub-build.queue', { id: 'p-a', sub: 'fix two' });
  check('then the one he names, and only that one', one.queued === true && w.item('p-a-sub2').status === 'queued' && w.item('p-a-sub1').status === 'planned' && w.item('p-a-sub1').subWaiting === true, one);
}

/* ---------------------------------------------------------------- a build's answer names its sub builds */
for (const [status, word] of [['planned', 'waiting for you'], ['building', 'running'], ['failed', 'failed'], ['landed', 'landed']] as const) {
  const w = world([parent(), sub('p-a-sub1', 'Port fix one', { status, subWaiting: status === 'planned' })]);
  const out = await w.run('build.answer', { id: 'p-a' });
  check(`the parent landed, the sub build ${word}: the answer says "Landed, 1 step moved to a sub build", never just Landed, and names it`,
    out.said.startsWith('The port: Landed, 1 step moved to a sub build.') && out.said.includes(`It has 1 sub build: "Port fix one" (p-a-sub1), ${word}.`) && out.build.statusWords === 'Landed, 1 step moved to a sub build' && out.build.subBuilds[0].state === (word === 'waiting for you' ? 'waiting' : word), out);
  const s = await w.run('build.answer', { id: 'p-a-sub1' });
  check(`the sub build (${word}) names the build it came from`, s.said.includes('It is a sub build of "The port" (p-a)') && s.build.parentId === 'p-a' && (status === 'planned') === s.said.includes('waiting for your word to queue it'), s.said);
}
{
  const w = world([parent({ status: 'building', steps: plan(2) })]);
  const out = await w.run('build.answer', { id: 'p-a' });
  check('a build with no sub builds and no moved steps answers with its status alone', out.said === 'The port: Building.' && out.build.subBuilds.length === 0, out.said);
  check('buildSaid is the same words the command answers', buildSaid(w.doc(), w.doc().items[0]) === out.said);
}

/* ---------------------------------------------------------------- "how many pieces" */
{
  const w = world([parent({ status: 'building', steps: plan(2), buildSteps: [piece('a', ['q1'], 'done'), piece('b', ['q1'], 'running'), piece('c', ['q2']), piece('d', ['q2', 'q1'])] })]);
  const before = clone(w.item('p-a'));
  const out = await w.run('pieces', { id: 'p-a' });
  check('a running build: the line of 3, counting live', out.said === 'The port: 2 plan steps, 4 pieces: 1 done, 1 running, 2 to go.' && out.pieces.source === 'live' && out.pieces.totals.pieces === 4, out);
  check('reading the pieces changes nothing', same(before, w.item('p-a')) && w.writes() === 0);
  const ans = await w.run('build.answer', { id: 'p-a' });
  check('the build\'s answer carries the same line', ans.said.includes('2 plan steps, 4 pieces: 1 done, 1 running, 2 to go.'), ans.said);
  check('with no name it reads the build that is open', (await w.codeOf(() => w.run('pieces', {}))) === 'invalid');
}
{
  const w = world([parent({ status: 'splitting', steps: plan(7) })]);
  const out = await w.run('pieces', { words: 'the port' });
  check('a build being split says so', out.said === 'The port: 7 plan steps, being split into pieces.' && out.pieces.splitting === true, out);
}
{
  const w = world([parent({ status: 'building', steps: plan(1), buildSteps: [piece('only', ['q1'], 'running')] })]);
  const out = await w.run('pieces', { id: 'p-a' });
  check('one step and one piece reads as one of one', out.said === 'The port: 1 plan step, 1 piece: 0 done, 1 running, 0 to go.', out.said);
}
for (const status of ['failed', 'landed'] as const) {
  const kept = [{ ...piece('a', ['q1'], 'done'), ended: 'done' }, { ...piece('b', ['q2'], status === 'landed' ? 'done' : 'running'), ended: status === 'landed' ? 'done' : 'stopped while it ran' }];
  const w = world([parent({ status, steps: plan(2), keptPieces: kept })]);
  const out = await w.run('pieces', { id: 'p-a' });
  const word = status === 'landed' ? 'landed' : 'stopped';
  check(`a ${word} build answers from its kept pieces`, out.pieces.source === 'kept' && out.pieces.totals.pieces === 2 && out.said.startsWith('The port: 2 plan steps, 2 pieces:') && out.said.endsWith(`As they ended, when it ${word}.`), out);
}

/* ---------------------------------------------------------------- the fold presses: sub builds and pieces */
{
  const w = world([parent(), sub('p-a-sub1', 'Port fix one')]);
  // waiting for him, the sub builds show; his press folds them, the words say so, and it is kept in the document
  const folded = await w.run('subs.fold', { id: 'p-a', open: false });
  check('subs.fold: his press folds the sub builds away and says so', folded.open === false && folded.said === 'Folded away the sub builds of "The port".' && w.writes() === 1, folded);
  check('and the fold is kept (it lasts over a reload)', (await import('../subbuilds')).subsOpen(w.doc(), w.doc().items as any, 'p-a') === false);
  const spoken = await w.run('subs.fold', { words: 'the port' });
  check('by voice, "show the sub builds of the port" turns them the other way round, naming how they stand', spoken.open === true && /^The sub builds of "The port" show: 1 sub build/.test(spoken.said) && w.writes() === 2, spoken);
  const agent = await w.run('subs.fold', { id: 'p-a', open: false, by: 'pipeline' });
  check('asked by someone else (by), nothing is folded on his screen', agent.open === true && w.writes() === 2, agent);
  check('a build with no sub build says so', (await w.codeOf(() => w.run('subs.fold', { id: 'p-a-sub1' }))) === 'not_found');
}
{
  const w = world([parent({ status: 'building', steps: plan(2), buildSteps: [piece('a', ['q1'], 'running'), piece('b', ['q2'])] })]);
  const shut = await w.run('pieces.fold', { id: 'p-a', step: 'q1', open: false });
  check('pieces.fold: his press folds the pieces of a plan step and says so', shut.open === false && shut.step === 'q1' && /^Folded the pieces of step 1 of The port/.test(shut.said), shut);
  const spoken = await w.run('pieces.fold', { words: 'step 1 of the port' });
  check('by voice, "show the pieces of step 1 of the port" opens them again and says how many stand there', spoken.open === true && spoken.step === 'q1' && spoken.said === "The pieces of step 1 of The port are open: 0 of 1 piece done.", spoken);
  check('folding pieces changes no record (it is how his screen stands)', w.writes() === 0);
  check('a step the build does not have is refused', (await w.codeOf(() => w.run('pieces.fold', { words: 'step 9 of the port' }))) === 'not-found');
  check('words that name no step are refused, saying how to say it', (await w.codeOf(() => w.run('pieces.fold', { words: 'the port' }))) === 'invalid');
}

console.log(`commands.test: ${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
