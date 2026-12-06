#!/usr/bin/env node
/* axf-check@1 {"id":"fixer-run","command":"node framework/spec/check-fixer-run.mjs","applies":["framework/core/fixer-run.mjs","framework/spec/fixtures/fixer-run.json","framework/spec/FIXER-RUN.md","framework/spec/check-fixer-run.mjs"],"rules":[{"text":"step() never changes its input; only the next seq moves the cursor; a dropped event hands back the very same document.","pattern":"framework/core/fixer-run.mjs"},{"text":"The document is always normalised and parents-first; badges and subtree costs agree with the rows under them.","pattern":"framework/core/fixer-run.mjs"},{"text":"The cost total never goes down and always equals the rows plus unattributed; nothing is left running once the run has ended.","pattern":"framework/core/fixer-run.mjs"},{"text":"The reducer answers exactly what the fixture records however events are delivered (twice, overlapping, shuffled, with a hole, resumed); regenerate and commit after a change on purpose.","pattern":"framework/spec/fixtures/fixer-run.json"}],"generates":[{"command":"node framework/spec/check-fixer-run.mjs --write","outputs":["framework/spec/fixtures/fixer-run.json"]}]} */
/**
 * fixer-run@1 checks: the reference reducer for the live stream of an autonomous fixer run
 * (framework/core/fixer-run.mjs, contract framework/spec/FIXER-RUN.md) against its golden cases in
 * fixtures/fixer-run.json.
 *
 * `scripts` fold one stream event by event through step(), in the order the events are listed (which is the order they
 * were delivered, not always `seq` order): one line per event, then the final document. `deliveries` take a script's
 * events and deliver them another way (twice over, overlapping after a reconnect, shuffled, with a hole, resumed from a
 * snapshot) and record what step() made of each one. `views` replay tree / flatRows / planCosts / totals / healthOf on
 * a script's document. `details`, `rollups`, `states` and `events` replay mergeDetail, rollup, normState and
 * validateEvent.
 *
 * On top of the cases, the invariants every surface leans on: step never changes its input, only the next `seq`
 * moves the cursor, a dropped event hands back the very same document, the document is always normalised and
 * parents-first, badges and subtree costs agree with the rows under them, the cost total never goes down and always
 * equals the rows plus `unattributed`, and nothing is left running once the run has ended.
 *
 *   node framework/spec/check-fixer-run.mjs            compare the engine with the fixture
 *   node framework/spec/check-fixer-run.mjs --write    regenerate the fixture's `out` blocks from the engine
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures/fixer-run.json');
const WRITE = process.argv.includes('--write');

const F = await import('../core/fixer-run.mjs');

let n = 0; let failed = 0;
const ok = (cond, what) => { n++; if (!cond) { failed++; console.error(`FAIL ${what}`); } };
const brief = (v) => { const s = JSON.stringify(v); return s && s.length > 600 ? `${s.slice(0, 600)}…` : s; };
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${brief(a)} != ${brief(b)}`);
const golden = (c, got, what) => { if (WRITE) c.out = JSON.parse(JSON.stringify(got)); else eq(got, c.out, what); };
const plain = (v) => JSON.parse(JSON.stringify(v));

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
eq(fixture.$axf, 'fixer-run-cases@1', 'fixture schema');

// ---------------- the vocabulary: the contract's words, in the contract's order
eq(F.CONTRACT, 'fixer-run@1', 'the contract id');
eq(F.VERSION, 1, 'the envelope version');
eq(F.KINDS, ['run', 'output', 'say', 'plan', 'decision', 'action-start', 'action-detail', 'action-end', 'cost', 'timer', 'health', 'kill', 'snapshot'], 'event kinds');
eq(F.NODE_TYPES, ['plan', 'decision', 'action'], 'node types');
eq(F.STATUSES, ['running', 'passed', 'failed', 'skipped'], 'badges');
eq(F.END_STATUSES, ['passed', 'failed', 'skipped'], 'the statuses an action ends with');
eq(F.RUN_STATES, ['starting', 'running', 'stopping', 'ended'], 'run states');
eq(F.OUTCOMES, ['', 'passed', 'failed', 'killed', 'capped', 'stopped'], 'outcomes');
eq(F.TONES, ['info', 'good', 'warn', 'bad'], 'tones');
eq(F.STREAMS, ['out', 'err', 'in'], 'terminal streams');
eq(F.KILL_PHASES, ['requested', 'stopping', 'done', 'refused'], 'kill phases');
eq(F.TOKEN_CLASSES, ['input', 'output', 'cacheRead', 'cacheWrite'], 'token classes');
eq(F.ROLLUP_ORDER, ['running', 'failed', 'passed', 'skipped'], 'roll-up order');
eq(F.STEP_RESULTS, ['applied', 'unknown', 'snapshot', 'duplicate', 'gap', 'ended', 'other-run', 'invalid'], 'what step can do with an event');
eq(F.PARENT_TYPES, { plan: ['', 'decision', 'plan'], decision: ['plan', 'action', 'decision'], action: ['decision', 'action'] }, 'who may hang under whom');
eq([F.LIMITS.nodes, F.LIMITS.output, F.LIMITS.says, F.LIMITS.list, F.LIMITS.chunk, F.LIMITS.detailOutput], [5000, 2000, 500, 200, 8000, 20000], 'the limits the contract names');
golden(fixture.registry, F.REGISTRY, 'registry snapshot');

// ---------------- the shapes
eq(Object.keys(F.emptyState()), ['$axf', 'seq', 'run', 'nodes', 'cost', 'unattributed', 'timer', 'health', 'kill', 'says', 'output'], 'the document shape');
eq(Object.keys(F.emptyRun()), ['id', 'state', 'outcome', 'title', 'model', 'session', 'startedAt', 'endedAt', 'cap', 'why'], 'the run shape');
eq(Object.keys(F.normNode({})), ['id', 'type', 'parent', 'title', 'status', 'explicit', 'seq', 'startedAt', 'endedAt', 'cost', 'subtreeCost', 'detail'], 'the node shape');
eq(Object.keys(F.emptyDetail()), ['goal', 'steps', 'why', 'options', 'tool', 'commands', 'exitCode', 'output', 'errors', 'files', 'links', 'summary'], 'the detail shape');
eq(Object.keys(F.emptyTimer()), ['at', 'elapsedMs', 'capMs', 'leftMs', 'action', 'actionElapsedMs'], 'the timer shape');
eq(Object.keys(F.emptyKill()), ['phase', 'by', 'why', 'at'], 'the kill shape');
eq(F.emptyCost(), { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 0 }, 'the cost shape');
eq(Object.keys(F.normHealth({})), ['at', 'cpuPct', 'load1', 'cores', 'memUsedBytes', 'memTotalBytes', 'diskFreeBytes', 'diskTotalBytes', 'mount'], 'the health shape');
for (const junk of [undefined, null, 7, 'x', [], {}]) eq(F.normState(junk), F.emptyState(), `norm state of ${JSON.stringify(junk)} is the empty document`);
eq(F.emptyState().health, null, 'no health before the first sample');

// ---------------- what holds for every document step() hands back
const usdMicros = (c) => Math.round(c.usd * 1e6);
const costParts = (c) => [c.tokens.input, c.tokens.output, c.tokens.cacheRead, c.tokens.cacheWrite, usdMicros(c)];
function checkDocument(s, what, { folded = true } = {}) {
  eq(F.normState(s), s, `${what}: the document is normalised`);
  const at = new Map(s.nodes.map((node, i) => [node.id, i]));
  eq(at.size, s.nodes.length, `${what}: one row per id`);
  ok(s.nodes.every((node, i) => i === 0 || s.nodes[i - 1].seq < node.seq), `${what}: rows are in seq order`);
  ok(s.nodes.every((node) => node.seq >= 1 && node.seq <= s.seq), `${what}: no row is newer than the cursor`);
  const kids = s.nodes.map(() => []);
  s.nodes.forEach((node, i) => { if (at.has(node.parent)) kids[at.get(node.parent)].push(i); });
  for (const [i, node] of s.nodes.entries()) {
    const what2 = `${what}: row ${node.id}`;
    if (node.type === 'action') ok(node.explicit, `${what2}: an action's badge is its own`);
    if (!node.explicit) eq(node.status, F.rollup(kids[i].map((k) => s.nodes[k].status)), `${what2}: the badge is rolled up from its children`);
    const sum = costParts(node.cost);
    for (const k of kids[i]) costParts(s.nodes[k].subtreeCost).forEach((v, j) => { sum[j] += v; });
    eq(costParts(node.subtreeCost), sum, `${what2}: subtree cost = own cost + the subtrees under it`);
    if (node.type === 'action') eq(node.endedAt !== '', node.status !== 'running', `${what2}: an action has an end exactly when it is not running`);
  }
  const rows = [0, 0, 0, 0, 0];
  for (const node of s.nodes) costParts(node.cost).forEach((v, j) => { rows[j] += v; });
  const total = costParts(s.cost);
  eq(costParts(s.unattributed), total.map((v, j) => Math.max(0, v - rows[j])), `${what}: unattributed = the total minus the rows`);
  ok(s.timer.capMs === s.run.cap.ms, `${what}: one time cap`);
  ok(s.timer.leftMs >= 0 && s.timer.leftMs <= s.timer.capMs, `${what}: time left is never negative and never more than the cap`);
  if (folded) {
    // Folded from an emitter's figures (a stored document may carry whatever its writer put there).
    eq(s.timer.leftMs, s.timer.capMs > 0 ? Math.max(0, s.timer.capMs - s.timer.elapsedMs) : 0, `${what}: time left = cap - elapsed, floored at 0`);
    ok(s.timer.action === '' || (at.has(s.timer.action) && s.nodes[at.get(s.timer.action)].status === 'running') || s.run.state === 'ended', `${what}: the action clock is on a running action`);
  }
  ok(s.says.every((x, i) => i === 0 || s.says[i - 1].seq < x.seq) && s.output.every((x, i) => i === 0 || s.output[i - 1].seq < x.seq), `${what}: lines and chunks are in seq order`);
  if (s.run.state === 'ended') {
    ok(s.nodes.every((node) => node.status !== 'running'), `${what}: nothing is left running after the end`);
    ok(s.run.outcome !== '' && s.run.endedAt !== '', `${what}: an ended run has an outcome and an end time`);
  } else {
    eq([s.run.outcome, s.run.endedAt], ['', ''], `${what}: only an ended run has an outcome`);
  }
}

/** Fold one event and check everything that must hold whatever the event is. */
function stepChecked(s, ev, what) {
  const before = JSON.stringify(s);
  const r = F.step(s, ev);
  eq(JSON.stringify(s), before, `${what}: step never changes its input`);
  ok(F.STEP_RESULTS.includes(r.result), `${what}: a known result`);
  eq(r.applied, ['applied', 'unknown', 'snapshot'].includes(r.result), `${what}: applied exactly when the cursor moved`);
  if (!r.applied) ok(r.state === s, `${what}: a dropped event hands back the same document`);
  if (r.result === 'applied' || r.result === 'unknown') eq(r.state.seq, s.seq + 1, `${what}: the cursor moves by exactly one`);
  if (r.result === 'unknown') eq({ ...r.state, seq: 0, run: 0 }, { ...s, seq: 0, run: 0 }, `${what}: an unknown kind only moves the cursor`);
  if (r.result === 'snapshot') eq(r.state.seq, ev.state.seq || ev.seq, `${what}: a snapshot sets the cursor to its own seq`);
  if (r.result !== 'snapshot') {
    ok(costParts(r.state.cost).every((v, j) => v >= costParts(s.cost)[j]), `${what}: the cost total never goes down`);
    ok(s.nodes.every((node) => r.state.nodes.some((x) => x.id === node.id && x.type === node.type && x.seq === node.seq)), `${what}: a row is never removed or retyped`);
    ok(s.nodes.every((node) => node.type !== 'action' || node.status === 'running' || r.state.nodes.find((x) => x.id === node.id).status === node.status), `${what}: a finished action stays finished`);
  }
  eq(F.reduce(s, ev), r.state, `${what}: reduce is step's state`);
  checkDocument(r.state, what);
  return r;
}

const nodeLine = (node) => `${node.id}:${node.type}:${node.status}${node.type !== 'action' && node.explicit ? ':explicit' : ''}@${node.parent || '-'}`;
const stepLine = (ev, r) => ({
  event: `${ev?.seq ?? '?'} ${ev?.kind ?? '?'}`,
  result: r.result,
  seq: r.state.seq,
  run: `${r.state.run.state}${r.state.run.outcome ? `:${r.state.run.outcome}` : ''}`,
  nodes: r.state.nodes.map(nodeLine),
  clock: `${r.state.timer.elapsedMs}/${r.state.timer.leftMs} ${r.state.timer.action || '-'}:${r.state.timer.actionElapsedMs}`,
  usd: r.state.cost.usd,
  tokens: F.tokenCount(r.state.cost),
  unattributedUsd: r.state.unattributed.usd,
  kill: r.state.kill.phase,
  says: r.state.says.length,
  output: r.state.output.length,
});

// ---------------- scripts: one stream, event by event, in delivery order
ok(fixture.scripts.length > 0, 'scripts: has cases');
const scripts = new Map();
for (const sc of fixture.scripts) {
  let s = F.emptyState();
  const steps = [];
  const trail = [s]; // trail[k] is the document after the k-th delivery
  for (const [i, ev] of sc.events.entries()) {
    const r = stepChecked(s, ev, `script ${sc.name} #${i} ${ev?.kind}`);
    steps.push(stepLine(ev, r));
    s = r.state;
    trail.push(s);
  }
  const re = F.replay(sc.events);
  eq(re.state, s, `script ${sc.name}: replay gives the same document`);
  eq(Object.values(re.results).reduce((a, b) => a + b, 0), sc.events.length, `script ${sc.name}: replay accounts for every event`);
  golden(sc, { steps, results: re.results, gapAt: re.gapAt, state: s }, `script: ${sc.name}`);
  ok(!scripts.has(sc.name), `script ${sc.name}: a unique name`);
  scripts.set(sc.name, { events: sc.events, state: s, trail });

  // Replay: the whole script delivered again over the finished document changes nothing.
  const again = F.replay(sc.events, s);
  ok(again.state === s, `script ${sc.name}: replayed over itself, the very same document comes back`);
  eq(again.results.applied + again.results.unknown + again.results.snapshot, 0, `script ${sc.name}: replayed over itself, nothing applies`);
  // Every event delivered twice in a row folds to the same document as once.
  eq(F.replay(sc.events.flatMap((ev) => [ev, ev])).state, s, `script ${sc.name}: every event twice is every event once`);
  // A snapshot of the finished document, into an empty reader, is that document.
  const snap = F.snapshotOf(s);
  if (s.seq > 0) {
    eq(F.step(F.emptyState(), snap).state, s, `script ${sc.name}: its snapshot rebuilds it`);
    eq(F.step(s, snap).result, 'duplicate', `script ${sc.name}: its own snapshot is a duplicate`);
    eq(F.validateEvent(snap).errors, [], `script ${sc.name}: snapshotOf is a valid event`);
  }
}

/** The in-order stream of a script: the events step() folded (applied or unknown), which carry seq 1..n. */
function streamOf(name) {
  const sc = scripts.get(name);
  const stream = [];
  sc.events.forEach((ev, i) => { if (sc.trail[i + 1].seq === sc.trail[i].seq + 1 && ev.kind !== 'snapshot') stream.push(ev); });
  return stream;
}
/** The document a script's stream folds to once `seq` events are in. */
const stateAt = (name, seq) => F.replay(streamOf(name).filter((ev) => ev.seq <= seq)).state;

/** A script that opens with a snapshot has no seq 1: its stream cannot be rebuilt from nothing. */
const fromSeqOne = (name) => !scripts.get(name).events.some((ev) => ev?.kind === 'snapshot');

for (const sc of fixture.scripts) {
  if (!fromSeqOne(sc.name)) { ok(!sc.strict, `script ${sc.name}: a script that opens with a snapshot is not replayed strictly`); continue; }
  const stream = streamOf(sc.name);
  eq(stream.map((ev) => ev.seq), stream.map((_, i) => i + 1), `script ${sc.name}: its stream is seq 1..n`);
  eq(F.replay(stream).state, scripts.get(sc.name).state, `script ${sc.name}: the stream alone folds to the same document`);
  if (sc.strict) {
    // An emitter's stream: every event is valid where it stands.
    let s = F.emptyState();
    for (const ev of stream) {
      eq(F.validateEvent(ev, s).errors, [], `script ${sc.name}: event ${ev.seq} ${ev.kind} is valid in place`);
      s = F.reduce(s, ev);
    }
  }
  // Resume from every point by snapshot: the snapshot at k, then the rest, is the whole stream.
  const whole = JSON.stringify(scripts.get(sc.name).state);
  const broken = stream.map((_, i) => i + 1).filter((k) => JSON.stringify(F.replay([F.snapshotOf(stateAt(sc.name, k)), ...stream.slice(k)]).state) !== whole);
  eq(broken, [], `script ${sc.name}: the snapshot at any seq, then the rest, is the whole stream`);
}

// ---------------- deliveries: the same stream, delivered another way
// `deliver` items: a number is that seq of the script's stream; { snapshotAt: k } is the snapshot of the document at
// seq k (snapshotOf); { event } is a literal event. `from` (optional) starts the reader at the document at that seq.
ok(fixture.deliveries.length > 0, 'deliveries: has cases');
const seenResults = new Set(fixture.scripts.flatMap((sc) => Object.entries(sc.out?.results ?? {}).filter(([, v]) => v > 0).map(([k]) => k)));
for (const c of fixture.deliveries) {
  ok(scripts.has(c.script) && fromSeqOne(c.script), `delivery ${c.name}: script "${c.script}" exists and starts at seq 1`);
  const stream = streamOf(c.script);
  const whole = scripts.get(c.script).state;
  const toEvent = (item) => (typeof item === 'number' ? stream[item - 1]
    : item && item.snapshotAt != null ? F.snapshotOf(stateAt(c.script, item.snapshotAt))
      : item?.event);
  const events = c.deliver.map(toEvent);
  let s = c.from ? stateAt(c.script, c.from) : F.emptyState();
  const start = s;
  const steps = [];
  for (const [i, ev] of events.entries()) {
    const r = stepChecked(s, ev, `delivery ${c.name} #${i}`);
    const item = c.deliver[i];
    steps.push(`${typeof item === 'number' ? item : item?.snapshotAt != null ? `snapshot@${item.snapshotAt}` : `event ${ev?.seq ?? '?'} ${ev?.kind ?? '?'}`} → ${r.result}, cursor ${r.state.seq}`);
    seenResults.add(r.result);
    s = r.state;
  }
  const re = F.replay(events, start);
  eq(re.state, s, `delivery ${c.name}: replay gives the same document`);
  const got = {
    steps,
    results: re.results,
    gapAt: re.gapAt,
    cursor: s.seq,
    run: s.run.id,
    sameAsScript: JSON.stringify(s) === JSON.stringify(whole),
    sameAsScriptAtCursor: JSON.stringify(s) === JSON.stringify(stateAt(c.script, s.seq)),
  };
  golden(c, got, `delivery: ${c.name}`);
  if (re.gapAt) eq(re.gapAt, s.seq, `delivery ${c.name}: the reader resumes from its cursor`);
  // Whatever arrived, resuming from the cursor in order always heals the reader.
  if (s.run.id === whole.run.id) eq(F.replay(stream.filter((ev) => ev.seq > s.seq), s).state, whole, `delivery ${c.name}: resuming from the cursor reaches the whole document`);
}
{
  // Any order at all: a reader fed a shuffled stream never holds anything but a prefix of it, and looping over what
  // it has not applied yet (what a reconnect does) always ends on the whole document.
  let seed = 20261129;
  const rand = (m) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % m; };
  for (const [name, sc] of scripts) {
    if (!fromSeqOne(name)) continue;
    const stream = streamOf(name);
    for (let round = 0; round < 5; round++) {
      const shuffled = stream.slice();
      for (let i = shuffled.length - 1; i > 0; i--) { const j = rand(i + 1); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
      let s = F.emptyState();
      let passes = 0;
      let fine = true;
      while (s.seq < stream.length && passes <= stream.length) {
        for (const ev of shuffled) {
          const r = F.step(s, ev);
          fine = fine && (r.applied ? ev.seq === s.seq + 1 : r.state === s);
          s = r.state;
        }
        passes++;
      }
      ok(fine, `shuffle ${name} #${round}: only the next seq ever applies`);
      eq(s, sc.state, `shuffle ${name} #${round}: redelivery in any order ends on the whole document`);
    }
  }
}

// ---------------- views: what the page draws from a document
ok(fixture.views.length > 0, 'views: has cases');
const rowLine = (row) => `${'  '.repeat(row.depth)}${row.hasChildren ? (row.collapsed ? '+ ' : '- ') : '  '}${row.id} [${row.status}] ${row.type} plan=${row.plan || '-'} ${row.durationMs}ms $${row.subtreeCost.usd}`;
for (const c of fixture.views) {
  ok(scripts.has(c.script), `view ${c.name}: script "${c.script}" exists`);
  const s = c.at != null ? stateAt(c.script, c.at) : scripts.get(c.script).state;
  const before = JSON.stringify(s);
  const opts = { sinceMs: c.sinceMs ?? 0 };
  const collapsed = c.collapsed === 'all' ? F.branchIds(s) : c.collapsed ?? [];
  const rows = F.flatRows(s, { ...opts, collapsed });
  const got = {
    totals: F.totals(s, opts),
    health: F.healthOf(s),
    planCosts: F.planCosts(s).map((p) => ({ id: p.id, parent: p.parent, status: p.status, tokens: p.tokens, usd: p.usd, share: Math.round(p.share * 1e4) / 1e4 })),
    branchIds: F.branchIds(s),
    rows: rows.map(rowLine),
  };
  golden(c, got, `view: ${c.name}`);
  eq(JSON.stringify(s), before, `view ${c.name}: a view never changes the document`);
  const what = `view ${c.name}`;
  const all = F.flatRows(s, opts);
  eq(all.map((r) => r.id).sort(), s.nodes.map((x) => x.id).sort(), `${what}: every row is on screen once when nothing is collapsed`);
  ok(all.every((r, i) => r.depth === 0 || all.slice(0, i).some((p) => p.id === r.parent && p.depth === r.depth - 1)), `${what}: a row sits one indent under its parent, after it`);
  eq(F.flatRows(s, { ...opts, collapsed: F.branchIds(s) }).map((r) => r.id), F.tree(s, opts).map((r) => r.id), `${what}: collapse all leaves the top-level rows`);
  ok(rows.every((r) => !r.collapsed || collapsed.includes(r.id)), `${what}: only the rows asked for are collapsed`);
  ok(all.every((r) => r.durationMs >= 0 && Number.isInteger(r.durationMs)), `${what}: durations are whole and never negative`);
  const t = got.totals;
  eq(t.leftMs, t.capMs > 0 ? Math.max(0, t.capMs - t.runtimeMs) : 0, `${what}: time left = cap - runtime`);
  eq(t.tokens, F.TOKEN_CLASSES.reduce((sum, k) => sum + s.cost.tokens[k], 0), `${what}: the token meter is every class added up`);
  eq(t.counts.all.total, s.nodes.length, `${what}: every row has one badge`);
  if (!t.live) eq(F.totals(s, { sinceMs: 0 }), t, `${what}: the clocks of a run that is not live do not count`);
  ok(!(t.canKill && t.killing) && (t.live || (!t.canKill && !t.killing)), `${what}: the kill switch is armed, pulled or off`);
  for (const p of F.planCosts(s)) eq(p.cost, s.nodes.find((x) => x.id === p.id).subtreeCost, `${what}: plan ${p.id} shows its subtree cost`);
}

// ---------------- details
for (const c of fixture.details) {
  const got = F.mergeDetail(c.base, c.more);
  golden(c, got, `details: ${c.name}`);
  eq(F.normDetail(got), got, `details: ${c.name}: the result is normalised`);
}
eq(F.normDetail({ output: `${'x'.repeat(F.LIMITS.detailOutput)}TAIL` }).output.endsWith('TAIL'), true, 'long output keeps its tail');
eq(F.normDetail({ output: 'x'.repeat(F.LIMITS.detailOutput + 50) }).output.length, F.LIMITS.detailOutput, 'long output is capped');
eq(F.normDetail({ commands: Array.from({ length: F.LIMITS.list + 5 }, (_, i) => `c${i}`) }).commands.at(-1), `c${F.LIMITS.list + 4}`, 'a long list keeps its newest entries');
eq(F.normDetail({ commands: Array.from({ length: F.LIMITS.list + 5 }, (_, i) => `c${i}`) }).commands.length, F.LIMITS.list, 'a long list is capped');

// ---------------- roll-up
for (const c of fixture.rollups) golden(c, F.rollup(c.children), `rollup: ${c.name}`);
eq(F.rollup([]), 'running', 'no children: running');
for (const a of F.STATUSES) for (const b of F.STATUSES) eq(F.rollup([a, b]), F.rollup([b, a]), `rollup of ${a} + ${b} does not depend on order`);

// ---------------- stored documents and snapshots off the wire
for (const c of fixture.states) {
  const got = F.normState(c.in);
  golden(c, got, `states: ${c.name}`);
  eq(F.normState(got), got, `states: ${c.name}: norm is a fixed point`);
  checkDocument(got, `states: ${c.name}`, { folded: false });
}

// ---------------- the strict side: validateEvent
// `after` (optional) is [script, seq]: the event is checked against the document that script's stream folds to there.
for (const c of fixture.events) {
  const state = c.after ? stateAt(c.after[0], c.after[1]) : null;
  const v = F.validateEvent(c.in, state);
  golden(c, { ok: v.ok, errors: v.errors }, `events: ${c.name}`);
  eq(v.ok, v.errors.length === 0, `events: ${c.name}: ok exactly when there are no errors`);
  const r = F.step(state ?? undefined, c.in);
  ok(F.STEP_RESULTS.includes(r.result), `events: ${c.name}: step takes it without throwing`);
}

// ---------------- the reducer is total
for (const ev of [undefined, null, 7, 'x', [], {}, { kind: 'run' }, { v: 2, run: 'r', seq: 1, kind: 'run' }, { v: 1, run: 'R!', seq: 1, kind: 'run' }, { v: 1, run: 'r', seq: 0, kind: 'run' }, { v: 1, run: 'r', seq: 1.5, kind: 'run' }, { v: 1, run: 'r', seq: 1 }]) {
  const r = F.step(undefined, ev);
  eq([r.result, r.applied, r.state], ['invalid', false, F.emptyState()], `not an event: ${JSON.stringify(ev)}`);
}
for (const kind of F.KINDS) {
  const r = F.step(undefined, { v: 1, run: 'r', seq: 1, at: 'not a time', kind });
  ok(F.STEP_RESULTS.includes(r.result) && r.state.$axf === F.CONTRACT, `step never throws on a bare ${kind}`);
  if (kind !== 'snapshot') eq([r.result, r.state.seq, r.state.run.id, r.state.nodes], ['applied', 1, 'r', []], `a bare ${kind} still consumes its seq`);
  checkDocument(r.state, `bare ${kind}`);
}

// ---------------- the limits: tails keep their newest, a running branch is never folded away
{
  const env = (seq, kind, more) => ({ v: 1, run: 'big', seq, at: '2026-11-29T09:00:00.000Z', kind, ...more });
  let seq = 0;
  let s = F.reduce(F.emptyState(), env(++seq, 'run', { state: 'running' }));
  for (let i = 0; i < F.LIMITS.output + 5; i++) s = F.reduce(s, env(++seq, 'output', { text: `line ${i}\n` }));
  eq([s.output.length, s.output[0].text, s.output.at(-1).text], [F.LIMITS.output, 'line 5\n', `line ${F.LIMITS.output + 4}\n`], 'the terminal keeps its newest chunks');
  for (let i = 0; i < F.LIMITS.says + 5; i++) s = F.reduce(s, env(++seq, 'say', { text: `line ${i}` }));
  eq([s.says.length, s.says[0].text, s.says.at(-1).text], [F.LIMITS.says, 'line 5', `line ${F.LIMITS.says + 4}`], 'the plain-English feed keeps its newest lines');
  eq(F.reduce(s, env(++seq, 'output', { text: 'x'.repeat(F.LIMITS.chunk + 9) })).output.at(-1).text.length, F.LIMITS.chunk, 'a chunk is capped');

  // Three top-level plans: `old` (finished), `live` (an action still running), then `fill` grows past the limit.
  s = F.emptyState(); seq = 0;
  const send = (kind, more) => { s = F.reduce(s, env(++seq, kind, more)); };
  send('run', { state: 'running' });
  send('plan', { id: 'old' }); send('decision', { id: 'old-d', parent: 'old' });
  send('action-start', { id: 'old-a', parent: 'old-d', title: 'done long ago' }); send('action-end', { id: 'old-a', status: 'passed' });
  send('cost', { tokens: { input: 10 }, usd: 0.5, total: { tokens: { input: 10 }, usd: 0.5 }, node: 'old-a' });
  send('plan', { id: 'live' }); send('decision', { id: 'live-d', parent: 'live' });
  send('action-start', { id: 'live-a', parent: 'live-d', title: 'still going' });
  send('plan', { id: 'fill' }); send('decision', { id: 'fill-d', parent: 'fill' });
  const room = F.LIMITS.nodes - s.nodes.length;
  for (let i = 0; i < room; i++) send('action-start', { id: `f${i}`, parent: 'fill-d', title: 'filler' });
  eq(s.nodes.length, F.LIMITS.nodes, 'the tree fills to the limit');
  ok(s.nodes.some((x) => x.id === 'old'), 'at the limit nothing is folded away yet');
  send('action-start', { id: 'one-more', parent: 'fill-d', title: 'past the limit' });
  ok(!s.nodes.some((x) => x.id.startsWith('old')), 'past the limit the oldest finished top-level plan goes, whole');
  ok(['live', 'live-d', 'live-a', 'fill', 'fill-d', 'one-more'].every((k) => s.nodes.some((x) => x.id === k)), 'a running branch is never folded away');
  eq([s.cost.usd, s.unattributed.usd], [0.5, 0.5], 'the spend of a folded branch stays in the total, as unattributed');
  checkDocument(s, 'past the node limit');
}

// ---------------- coverage: the cases reach every word of the contract
const streams = fixture.scripts.flatMap((sc) => sc.events).filter((ev) => ev && typeof ev === 'object');
const finals = [...scripts.values()].map((sc) => sc.state);
const everyStep = fixture.scripts.flatMap((sc) => sc.out?.steps ?? []);
ok(F.KINDS.every((kind) => streams.some((ev) => ev.kind === kind) || fixture.deliveries.some((c) => c.deliver.some((item) => (kind === 'snapshot' && item?.snapshotAt != null) || item?.event?.kind === kind))), 'the cases use every event kind');
for (const res of F.STEP_RESULTS) ok(seenResults.has(res), `the cases reach step result "${res}"`);
for (const st of F.STATUSES) for (const type of F.NODE_TYPES) ok(everyStep.some((x) => x.nodes.some((line) => line.split('@')[0].startsWith(`${line.split(':')[0]}:${type}:${st}`))), `the scripts show a ${st} ${type}`);
for (const st of F.RUN_STATES) ok(everyStep.some((x) => x.run.split(':')[0] === st), `the scripts reach run state "${st}"`);
for (const o of F.OUTCOMES.filter(Boolean)) ok(finals.some((s) => s.run.outcome === o), `a script ends "${o}"`);
for (const p of F.KILL_PHASES) ok(everyStep.some((x) => x.kill === p), `the scripts reach kill phase "${p}"`);
for (const t of F.TONES) ok(finals.some((s) => s.says.some((x) => x.tone === t)), `the scripts say something "${t}"`);
for (const st of F.STREAMS) ok(finals.some((s) => s.output.some((x) => x.stream === st)), `the scripts write to "${st}"`);
for (const [type, parents] of Object.entries(F.PARENT_TYPES)) {
  for (const p of parents) ok(finals.some((s) => s.nodes.some((x) => x.type === type && (p === '' ? x.parent === '' : s.nodes.find((y) => y.id === x.parent)?.type === p))), `the scripts hang a ${type} under ${p || 'the top level'}`);
}
ok(finals.some((s) => s.unattributed.usd > 0), 'a script has spend outside the tree');
ok(finals.some((s) => s.nodes.some((x) => x.type === 'plan' && x.subtreeCost.usd > x.cost.usd)), 'a plan shows spend from the rows under it');
ok(fixture.deliveries.some((c) => c.out?.gapAt > 0), 'a delivery ends on a gap');
ok(fixture.deliveries.some((c) => c.out?.results.duplicate > 0 && c.out.sameAsScript), 'a delivery replays events and still ends on the whole document');
ok(fixture.deliveries.some((c) => c.out?.results.snapshot > 0 && c.out.sameAsScript), 'a delivery resumes from a snapshot and ends on the whole document');

if (WRITE) {
  writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`check-fixer-run: fixture regenerated (${n} checks run while writing${failed ? `, ${failed} failed` : ''})`);
  if (failed) process.exit(1);
} else if (failed) {
  console.error(`check-fixer-run: ${failed} of ${n} failed`);
  process.exit(1);
} else {
  console.log(`check-fixer-run: ${n} checks passed`);
}
