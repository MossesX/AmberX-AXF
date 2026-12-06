/**
 * fixer-run@1 — the reference reducer for the live stream of one autonomous fixer run. Pure, IO-free, no clock.
 *
 * The fixer's runner emits one ordered stream of events per run (framework/spec/FIXER-RUN.md, schema
 * framework/schemas/fixer-run.json). This module folds that stream into the one document every surface reads: the
 * watch page, REST, MCP and the CLI all call `step` / `replay` here, so the Terminal tab, the Plain English tab, the
 * plan tree, the timer, the cost meter and the health strip cannot disagree about what has happened.
 *
 * The folded document (`$defs/state` in the schema; `emptyState`, `normState`):
 *   { $axf: 'fixer-run@1', seq, run, nodes[], cost, unattributed, timer, health, kill, says[], output[] }
 *   run     { id, state, outcome, title, model, session, startedAt, endedAt, cap { ms, usd }, why }
 *   node    { id, type, parent, title, status, explicit, seq, startedAt, endedAt, cost, subtreeCost, detail }
 *           type plan | decision | action; `status` is the badge as shown (rolled up when `explicit` is false);
 *           `cost` is the row's own spend, `subtreeCost` the row plus every row under it (the figure a plan shows)
 *   cost    { tokens { input, output, cacheRead, cacheWrite }, usd }   the run's total; `unattributed` has no row
 *   timer   { at, elapsedMs, capMs, leftMs, action, actionElapsedMs }  figures true at `at` on the emitter's clock
 *   health  null | { at, cpuPct, load1, cores, memUsedBytes, memTotalBytes, diskFreeBytes, diskTotalBytes, mount }
 *   kill    { phase, by, why, at }
 *   says    [{ seq, at, text, tone, node }]     newest 500 plain-English lines, oldest first
 *   output  [{ seq, at, stream, text, node }]   newest 2000 terminal chunks, oldest first
 *
 * Folding (`step`, `reduce`, `replay`):
 *   - `seq` is the only ordering key. An event applies only when `seq === state.seq + 1`. A lower `seq` is a
 *     duplicate and is dropped, so replaying events already folded changes nothing; a higher one is a gap and is not
 *     applied (the reader reconnects from its cursor). `at` is never compared to order events.
 *   - A `snapshot` replaces the whole document and is exempt from that rule; one that is not newer than what the
 *     reader already holds for the same run is dropped as a duplicate.
 *   - The `run` event with state `ended` is the last event of a run: every row still running is closed and nothing
 *     after it applies.
 *   - A reader is lenient: an unknown kind or a known kind with unusable fields still consumes its `seq` and changes
 *     nothing else. `validateEvent` is the strict side, for emitters.
 *   - `step` never mutates its input and shares every part of the document an event did not touch, so a view can
 *     compare by identity to skip work.
 *
 * Views (`tree`, `flatRows`, `planCosts`, `totals`, `healthOf`) derive what the page draws. Nothing here reads a
 * clock: the views that count take `sinceMs`, the reader's own monotonic time since `state.timer` last changed.
 *
 * Times are ISO strings ('' = not set). Dollars are rounded to 6 places, token counts are whole numbers.
 */

export const CONTRACT = 'fixer-run@1';
export const EVENT_CONTRACT = 'fixer-event@1';
export const VERSION = 1;

export const KINDS = [
  'run', 'output', 'say', 'plan', 'decision', 'action-start', 'action-detail', 'action-end',
  'cost', 'timer', 'health', 'kill', 'snapshot',
];
export const NODE_TYPES = ['plan', 'decision', 'action'];
/** The badge on a tree row. */
export const STATUSES = ['running', 'passed', 'failed', 'skipped'];
/** The statuses an `action-end` may carry. */
export const END_STATUSES = ['passed', 'failed', 'skipped'];
export const RUN_STATES = ['starting', 'running', 'stopping', 'ended'];
/** Why a run ended; '' while it has not. */
export const OUTCOMES = ['', 'passed', 'failed', 'killed', 'capped', 'stopped'];
export const TONES = ['info', 'good', 'warn', 'bad'];
export const STREAMS = ['out', 'err', 'in'];
export const KILL_PHASES = ['requested', 'stopping', 'done', 'refused'];
export const TOKEN_CLASSES = ['input', 'output', 'cacheRead', 'cacheWrite'];

/** Roll-up order for a plan or decision without an explicit status: the first badge any direct child has wins. */
export const ROLLUP_ORDER = ['running', 'failed', 'passed', 'skipped'];

/** Which node types each node type may hang under ('' = top level). The strict side; a reader accepts any parent. */
export const PARENT_TYPES = {
  plan: ['', 'decision', 'plan'],
  decision: ['plan', 'action', 'decision'],
  action: ['decision', 'action'],
};

/** Caps, so one runaway run cannot grow the document without bound. Lists keep their newest entries. */
export const LIMITS = {
  nodes: 5000, output: 2000, says: 500,
  title: 200, model: 80, session: 120, why: 600, by: 80, mount: 200,
  chunk: 8000, say: 600,
  goal: 1000, step: 300, steps: 100, reason: 2000, optionLabel: 200, optionWhy: 600, options: 20,
  tool: 80, line: 2000, list: 200, detailOutput: 20000, file: 400,
  linkLabel: 120, linkUrl: 600, links: 50, summary: 1000,
};

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// ---------------------------------------------------------------- small pure helpers

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clip = (s, max) => (s.length > max ? s.slice(0, max) : s);
const str = (v, max) => (typeof v === 'string' ? clip(v.trim(), max) : '');
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
/** A run or node id, or '' when the value is not one. */
export const id = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : '');
/** An ISO time, or '' when the value is not a time. */
export const iso = (v) => {
  if (v == null || v === '' || typeof v === 'boolean') return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
};
const msOf = (v) => (v ? Date.parse(v) : NaN);
/** Milliseconds from one ISO time to a later one on the same clock; 0 when either is missing or the order is wrong. */
const between = (from, to) => {
  const d = msOf(to) - msOf(from);
  return Number.isFinite(d) && d > 0 ? d : 0;
};
/** A whole number of 0 or more. */
const count = (v) => {
  const n = Number(v);
  return typeof v !== 'boolean' && v != null && v !== '' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};
const isCount = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
/** A USD amount: finite, never negative, 6 decimal places. */
export const usd = (v) => {
  const n = Number(v);
  return typeof v !== 'boolean' && Number.isFinite(n) && n > 0 ? Math.round(n * 1e6) / 1e6 : 0;
};
const result = (errors) => ({ ok: errors.length === 0, errors });

// ---------------------------------------------------------------- cost

export const emptyTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
export const emptyCost = () => ({ tokens: emptyTokens(), usd: 0 });

export function normTokens(raw) {
  const t = isObj(raw) ? raw : {};
  return { input: count(t.input), output: count(t.output), cacheRead: count(t.cacheRead), cacheWrite: count(t.cacheWrite) };
}

export function normCost(raw) {
  const c = isObj(raw) ? raw : {};
  return { tokens: normTokens(c.tokens), usd: usd(c.usd) };
}

const combine = (a, b, f) => ({
  tokens: {
    input: f(a.tokens.input, b.tokens.input),
    output: f(a.tokens.output, b.tokens.output),
    cacheRead: f(a.tokens.cacheRead, b.tokens.cacheRead),
    cacheWrite: f(a.tokens.cacheWrite, b.tokens.cacheWrite),
  },
  usd: usd(f(a.usd, b.usd)),
});
export const addCost = (a, b) => combine(a, b, (x, y) => x + y);
const maxCost = (a, b) => combine(a, b, Math.max);
/** `a - b`, each figure floored at 0. */
const restCost = (a, b) => combine(a, b, (x, y) => Math.max(0, x - y));
const sameCost = (a, b) => a.usd === b.usd && a.tokens.input === b.tokens.input && a.tokens.output === b.tokens.output
  && a.tokens.cacheRead === b.tokens.cacheRead && a.tokens.cacheWrite === b.tokens.cacheWrite;
const isZeroCost = (c) => c.usd === 0 && c.tokens.input === 0 && c.tokens.output === 0 && c.tokens.cacheRead === 0 && c.tokens.cacheWrite === 0;
/** All token classes added up: the one number the meter shows. */
export const tokenCount = (cost) => TOKEN_CLASSES.reduce((n, k) => n + count(cost?.tokens?.[k]), 0);

// ---------------------------------------------------------------- detail

export function emptyDetail() {
  return {
    goal: '', steps: [], why: '', options: [], tool: '', commands: [], exitCode: null, output: '',
    errors: [], files: [], links: [], summary: '',
  };
}

/** Non-empty strings, each clipped, exact repeats dropped; the newest `max` are kept. */
const strList = (v, len, max) => {
  const out = [];
  for (const x of Array.isArray(v) ? v : []) {
    const s = str(x, len);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.length > max ? out.slice(out.length - max) : out;
};
/** Objects with a key field: a later entry with the same key replaces the earlier one in place. */
const keyedList = (v, norm, key, max) => {
  const out = [];
  for (const x of Array.isArray(v) ? v : []) {
    const item = norm(x);
    if (!item[key]) continue;
    const at = out.findIndex((o) => o[key] === item[key]);
    if (at >= 0) out[at] = item; else out.push(item);
  }
  return out.length > max ? out.slice(out.length - max) : out;
};
const normOption = (raw) => {
  const o = isObj(raw) ? raw : {};
  return { label: str(o.label, LIMITS.optionLabel), chosen: o.chosen === true, why: str(o.why, LIMITS.optionWhy) };
};
const normLink = (raw) => {
  const l = isObj(raw) ? raw : {};
  return { label: str(l.label, LIMITS.linkLabel), url: str(l.url, LIMITS.linkUrl) };
};
/** Long output keeps its tail: the end of a log is where the failure is. */
const tail = (v, max) => {
  const s = typeof v === 'string' ? v : '';
  return s.length > max ? s.slice(s.length - max) : s;
};
const exitCode = (v) => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/** The full detail record in a fixed key order. A fixed point. */
export function normDetail(raw) {
  const d = isObj(raw) ? raw : {};
  return {
    goal: str(d.goal, LIMITS.goal),
    steps: strList(d.steps, LIMITS.step, LIMITS.steps),
    why: str(d.why, LIMITS.reason),
    options: keyedList(d.options, normOption, 'label', LIMITS.options),
    tool: str(d.tool, LIMITS.tool),
    commands: strList(d.commands, LIMITS.line, LIMITS.list),
    exitCode: exitCode(d.exitCode),
    output: tail(d.output, LIMITS.detailOutput),
    errors: strList(d.errors, LIMITS.line, LIMITS.list),
    files: strList(d.files, LIMITS.file, LIMITS.list),
    links: keyedList(d.links, normLink, 'url', LIMITS.links),
    summary: str(d.summary, LIMITS.summary),
  };
}

/**
 * Detail from a later event folded into what the row already has. Lists append and drop repeats (an option with a
 * known label or a link with a known url replaces the old entry), keeping their newest entries; `output` appends and
 * keeps its tail; every other field replaces, but only when the event gave it.
 */
export function mergeDetail(base, more) {
  const b = normDetail(base);
  if (!isObj(more)) return b;
  const list = (k) => (Array.isArray(more[k]) ? [...b[k], ...more[k]] : b[k]);
  const text = (k) => (typeof more[k] === 'string' ? more[k] : b[k]);
  return normDetail({
    goal: text('goal'),
    steps: list('steps'),
    why: text('why'),
    options: list('options'),
    tool: text('tool'),
    commands: list('commands'),
    exitCode: has(more, 'exitCode') ? more.exitCode : b.exitCode,
    output: typeof more.output === 'string' ? b.output + more.output : b.output,
    errors: list('errors'),
    files: list('files'),
    links: list('links'),
    summary: text('summary'),
  });
}

// ---------------------------------------------------------------- the document's parts

export function emptyRun(runId = '') {
  return {
    id: id(runId), state: 'starting', outcome: '', title: '', model: '', session: '', startedAt: '', endedAt: '',
    cap: { ms: 0, usd: 0 }, why: '',
  };
}

const normCap = (raw) => {
  const c = isObj(raw) ? raw : {};
  return { ms: count(c.ms), usd: usd(c.usd) };
};

/** The full run header. An unknown state becomes `starting`; an outcome exists only on an ended run. */
export function normRun(raw) {
  const r = isObj(raw) ? raw : {};
  const state = oneOf(r.state, RUN_STATES, 'starting');
  const ended = state === 'ended';
  return {
    id: id(r.id),
    state,
    outcome: ended ? (oneOf(r.outcome, OUTCOMES, '') || 'stopped') : '',
    title: str(r.title, LIMITS.title),
    model: str(r.model, LIMITS.model),
    session: str(r.session, LIMITS.session),
    startedAt: iso(r.startedAt),
    endedAt: ended ? iso(r.endedAt) : '',
    cap: normCap(r.cap),
    why: str(r.why, LIMITS.why),
  };
}

export const isEnded = (state) => state?.run?.state === 'ended';
/** A run that has started and not ended: its clocks count and its stream is expected to talk. */
export const isLive = (state) => count(state?.seq) > 0 && !isEnded(state);

export function emptyTimer() {
  return { at: '', elapsedMs: 0, capMs: 0, leftMs: 0, action: '', actionElapsedMs: 0 };
}

const leftOf = (capMs, elapsedMs) => (capMs > 0 ? Math.max(0, capMs - elapsedMs) : 0);

export function normTimer(raw) {
  const t = isObj(raw) ? raw : {};
  const elapsedMs = count(t.elapsedMs);
  const capMs = count(t.capMs);
  const action = id(t.action);
  return {
    at: iso(t.at),
    elapsedMs,
    capMs,
    leftMs: capMs > 0 ? Math.min(isCount(t.leftMs) ? t.leftMs : leftOf(capMs, elapsedMs), capMs) : 0,
    action,
    actionElapsedMs: action ? count(t.actionElapsedMs) : 0,
  };
}

/**
 * The timer moved to a later moment on the emitter's own clock: both `timer.at` and `at` come from events, so the
 * difference is real time on one clock. An earlier or missing `at` leaves the figures alone.
 */
function timerAt(timer, at) {
  const d = between(timer.at, at);
  if (!d && timer.at) return timer;
  const elapsedMs = timer.elapsedMs + d;
  return {
    at: at || timer.at,
    elapsedMs,
    capMs: timer.capMs,
    leftMs: leftOf(timer.capMs, elapsedMs),
    action: timer.action,
    actionElapsedMs: timer.action ? timer.actionElapsedMs + d : 0,
  };
}

/** One health sample. `load1` and `cores` are null when the emitter did not send them. */
export function normHealth(raw) {
  if (!isObj(raw)) return null;
  const memTotalBytes = count(raw.memTotalBytes);
  const diskTotalBytes = count(raw.diskTotalBytes);
  return {
    at: iso(raw.at),
    cpuPct: Math.min(100, num(raw.cpuPct)),
    load1: typeof raw.load1 === 'number' && Number.isFinite(raw.load1) && raw.load1 >= 0 ? raw.load1 : null,
    cores: count(raw.cores) || null,
    memUsedBytes: count(raw.memUsedBytes),
    memTotalBytes,
    diskFreeBytes: count(raw.diskFreeBytes),
    diskTotalBytes,
    mount: str(raw.mount, LIMITS.mount) || '/',
  };
}

export const emptyKill = () => ({ phase: '', by: '', why: '', at: '' });

export function normKill(raw) {
  const k = isObj(raw) ? raw : {};
  return { phase: oneOf(k.phase, KILL_PHASES, ''), by: str(k.by, LIMITS.by), why: str(k.why, LIMITS.why), at: iso(k.at) };
}

const normSay = (raw) => {
  const s = isObj(raw) ? raw : {};
  return { seq: count(s.seq), at: iso(s.at), text: str(s.text, LIMITS.say), tone: oneOf(s.tone, TONES, 'info'), node: id(s.node) };
};
/** Terminal text is kept byte for byte: ANSI escapes, line ends and leading spaces all matter. */
const normChunk = (raw) => {
  const o = isObj(raw) ? raw : {};
  return {
    seq: count(o.seq), at: iso(o.at), stream: oneOf(o.stream, STREAMS, 'out'),
    text: typeof o.text === 'string' ? clip(o.text, LIMITS.chunk) : '', node: id(o.node),
  };
};
const newest = (list, max) => (list.length > max ? list.slice(list.length - max) : list);
const push = (list, item, max) => (list.length >= max ? [...list.slice(list.length - max + 1), item] : [...list, item]);

// ---------------------------------------------------------------- nodes and the tree

/** The full node record. An action's status is always its own, so it is always explicit. */
export function normNode(raw) {
  const n = isObj(raw) ? raw : {};
  const type = oneOf(n.type, NODE_TYPES, 'action');
  return {
    id: id(n.id),
    type,
    parent: id(n.parent),
    title: str(n.title, LIMITS.title),
    status: oneOf(n.status, STATUSES, 'running'),
    explicit: type === 'action' ? true : n.explicit === true,
    seq: count(n.seq),
    startedAt: iso(n.startedAt),
    endedAt: iso(n.endedAt),
    cost: normCost(n.cost),
    subtreeCost: normCost(n.subtreeCost),
    detail: normDetail(n.detail),
  };
}

/** The badge of a plan or decision that has no explicit status, from the badges of its direct children. */
export function rollup(childStatuses) {
  for (const s of ROLLUP_ORDER) if (childStatuses.includes(s)) return s;
  return 'running';
}

/**
 * The tree's shape over a node list: where each node sits, its children in `seq` order, the top-level rows, and a
 * parents-first order. A node whose parent is not in the list (a bug upstream, or a branch folded away) is a
 * top-level row until that parent arrives.
 */
function shape(nodes) {
  const index = new Map();
  nodes.forEach((n, i) => index.set(n.id, i));
  const kids = nodes.map(() => []);
  const roots = [];
  nodes.forEach((n, i) => {
    const p = n.parent && n.parent !== n.id && index.has(n.parent) ? index.get(n.parent) : -1;
    if (p < 0) roots.push(i); else kids[p].push(i);
  });
  const order = [];
  const stack = [...roots].reverse();
  while (stack.length) {
    const i = stack.pop();
    order.push(i);
    for (let k = kids[i].length - 1; k >= 0; k--) stack.push(kids[i][k]);
  }
  return { index, kids, roots, order };
}

/** `parent`, or '' when hanging `nodeId` there would close a loop. `parentOf` gives a known node's parent. */
function loopFree(parentOf, count, nodeId, parent) {
  let at = parent;
  for (let hops = 0; at && hops <= count; hops++) {
    if (at === nodeId) return '';
    at = parentOf(at) ?? '';
  }
  return parent;
}

const STATUS_BIT = { running: 1, failed: 2, passed: 4, skipped: 8 };
const micros = (v) => Math.round(v * 1e6);

/**
 * Every derived figure on the rows, recomputed: the rolled-up badge of each plan and decision without an explicit
 * status, and each row's subtree cost. Rows that did not change keep their identity; so does the list. One pass with
 * no per-row allocation: this runs on every event that touches the tree. Dollars are summed as whole millionths, so
 * the order of the rows cannot change a figure.
 */
function settleNodes(nodes) {
  const n = nodes.length;
  if (!n) return nodes;
  const index = new Map();
  for (let i = 0; i < n; i++) index.set(nodes[i].id, i);
  const parent = new Int32Array(n);
  let inOrder = true;
  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    const p = node.parent && node.parent !== node.id ? index.get(node.parent) : undefined;
    parent[i] = p === undefined ? -1 : p;
    if (parent[i] > i) inOrder = false;
  }
  // Children before parents. Rows are in seq order and parents come first, so that is simply back to front; only a
  // row adopted by a parent that arrived late needs the real tree order.
  const order = inOrder ? null : shape(nodes).order;
  const kidBits = new Uint8Array(n);
  const sums = new Float64Array(n * 5);
  let out = nodes;
  for (let o = n - 1; o >= 0; o--) {
    const i = order ? order[o] : o;
    const node = nodes[i];
    const at = i * 5;
    const t = node.cost.tokens;
    sums[at] += t.input; sums[at + 1] += t.output; sums[at + 2] += t.cacheRead; sums[at + 3] += t.cacheWrite;
    sums[at + 4] += micros(node.cost.usd);
    let status = node.status;
    if (!node.explicit) {
      const bits = kidBits[i];
      status = statusOfBits(bits);
    }
    const p = parent[i];
    if (p >= 0) {
      kidBits[p] |= STATUS_BIT[status];
      const up = p * 5;
      for (let k = 0; k < 5; k++) sums[up + k] += sums[at + k];
    }
    const sub = node.subtreeCost;
    const st = sub.tokens;
    const usdSum = sums[at + 4] / 1e6;
    if (status !== node.status || sub.usd !== usdSum || st.input !== sums[at] || st.output !== sums[at + 1]
      || st.cacheRead !== sums[at + 2] || st.cacheWrite !== sums[at + 3]) {
      if (out === nodes) out = nodes.slice();
      out[i] = {
        ...node,
        status,
        subtreeCost: { tokens: { input: sums[at], output: sums[at + 1], cacheRead: sums[at + 2], cacheWrite: sums[at + 3] }, usd: usdSum },
      };
    }
  }
  return out;
}

const statusOfBits = (bits) => (bits & 1 ? 'running' : bits & 2 ? 'failed' : bits & 4 ? 'passed' : bits & 8 ? 'skipped' : 'running');

/**
 * The same figures after one row changed (its status, or `delta` more spend on it): only that row and the rows above
 * it can differ, so only they are recomputed. Gives exactly what `settleNodes` gives; it is the fast path for a live
 * stream, where almost every event touches one row.
 */
function settleUp(nodes, i, delta = null) {
  const chain = [i];
  for (let at = nodes[i]; at.parent && at.parent !== at.id && chain.length <= nodes.length;) {
    const p = findNode(nodes, at.parent);
    if (p < 0) break;
    chain.push(p);
    at = nodes[p];
  }
  const slot = new Map();
  for (let k = 0; k < chain.length; k++) slot.set(nodes[chain[k]].id, k);
  // The badges of every other child of the rows on the chain; the chain's own child is added on the way up.
  const bits = new Uint8Array(chain.length);
  for (let j = 0; j < nodes.length; j++) {
    const n = nodes[j];
    if (!n.parent || n.parent === n.id) continue;
    const k = slot.get(n.parent);
    if (k === undefined || (k > 0 && chain[k - 1] === j)) continue;
    bits[k] |= STATUS_BIT[n.status];
  }
  let out = nodes;
  let below = 0;
  for (let k = 0; k < chain.length; k++) {
    const n = nodes[chain[k]];
    const status = n.explicit ? n.status : statusOfBits(bits[k] | below);
    below = STATUS_BIT[status];
    if (status === n.status && !delta) continue;
    if (out === nodes) out = nodes.slice();
    out[chain[k]] = { ...n, status, subtreeCost: delta ? addCost(n.subtreeCost, delta) : n.subtreeCost };
  }
  return out;
}

/**
 * Past the node limit the oldest finished top-level branch is folded away, whole. A branch with anything still
 * running in it is never dropped, so a run with that many live rows keeps them all.
 */
function foldAway(nodes) {
  let list = nodes;
  while (list.length > LIMITS.nodes) {
    const { kids, roots } = shape(list);
    let drop = null;
    for (const r of roots) {
      const branch = [];
      const stack = [r];
      let running = false;
      while (stack.length && !running) {
        const i = stack.pop();
        branch.push(i);
        if (list[i].status === 'running') running = true;
        for (const k of kids[i]) stack.push(k);
      }
      if (!running) { drop = new Set(branch); break; }
    }
    if (!drop) break;
    list = list.filter((_, i) => !drop.has(i));
  }
  return list;
}

function sumOwn(nodes) {
  let input = 0; let output = 0; let cacheRead = 0; let cacheWrite = 0; let usdMicros = 0;
  for (let i = 0; i < nodes.length; i++) {
    const c = nodes[i].cost;
    if (c.usd === 0 && c.tokens.input === 0 && c.tokens.output === 0 && c.tokens.cacheRead === 0 && c.tokens.cacheWrite === 0) continue;
    input += c.tokens.input; output += c.tokens.output; cacheRead += c.tokens.cacheRead; cacheWrite += c.tokens.cacheWrite;
    usdMicros += micros(c.usd);
  }
  return { tokens: { input, output, cacheRead, cacheWrite }, usd: usdMicros / 1e6 };
}

/**
 * Rows settled, the limit kept, and `unattributed` set to the part of the run's total that no row holds. `touched`
 * is the index of the one row an event changed (with `delta`, the spend it added); without it every row is redone.
 */
function settle(state, touched = -1, delta = null) {
  let nodes = touched >= 0 ? settleUp(state.nodes, touched, delta) : settleNodes(state.nodes);
  if (nodes.length > LIMITS.nodes) nodes = settleNodes(foldAway(nodes));
  const unattributed = restCost(state.cost, sumOwn(nodes));
  return {
    ...state,
    nodes,
    unattributed: sameCost(unattributed, state.unattributed) ? state.unattributed : unattributed,
  };
}

// ---------------------------------------------------------------- the whole document

export function emptyState(runId = '') {
  return {
    $axf: CONTRACT,
    seq: 0,
    run: emptyRun(runId),
    nodes: [],
    cost: emptyCost(),
    unattributed: emptyCost(),
    timer: emptyTimer(),
    health: null,
    kill: emptyKill(),
    says: [],
    output: [],
  };
}

/**
 * The full document in a fixed key order, from anything: a snapshot off the wire, a stored copy, garbage. Rows are
 * ordered by `seq`, a repeated id keeps its first row, a loop of parents is cut, badges and subtree costs are
 * recomputed. A fixed point: `normState(normState(x))` equals `normState(x)`.
 */
export function normState(raw) {
  const s = isObj(raw) ? raw : {};
  const byId = new Map();
  const rows = (Array.isArray(s.nodes) ? s.nodes : []).map(normNode).filter((n) => n.id)
    .sort((a, b) => a.seq - b.seq);
  for (const n of rows) {
    if (byId.has(n.id)) continue;
    byId.set(n.id, { ...n, parent: loopFree((k) => byId.get(k)?.parent, byId.size, n.id, n.parent === n.id ? '' : n.parent) });
  }
  const timer = normTimer(s.timer);
  const run = normRun(s.run);
  if (timer.capMs && !run.cap.ms) run.cap.ms = timer.capMs;
  else if (run.cap.ms !== timer.capMs) { timer.capMs = run.cap.ms; timer.leftMs = leftOf(timer.capMs, timer.elapsedMs); }
  return settle({
    $axf: CONTRACT,
    seq: count(s.seq),
    run,
    nodes: [...byId.values()],
    cost: normCost(s.cost),
    unattributed: emptyCost(),
    timer,
    health: normHealth(s.health),
    kill: normKill(s.kill),
    says: newest((Array.isArray(s.says) ? s.says : []).map(normSay).filter((x) => x.text), LIMITS.says),
    output: newest((Array.isArray(s.output) ? s.output : []).map(normChunk).filter((x) => x.text), LIMITS.output),
  });
}

// ---------------------------------------------------------------- folding one event

const findNode = (nodes, nodeId) => {
  // Events mostly touch the newest rows, so look from the end.
  for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i].id === nodeId) return i;
  return -1;
};
const replaceAt = (list, i, item) => { const out = list.slice(); out[i] = item; return out; };

/** The innermost action still running above `node`, or null. */
function runningParentAction(nodes, node) {
  let at = node.parent;
  for (let hops = 0; at && hops <= nodes.length; hops++) {
    const i = findNode(nodes, at);
    if (i < 0) return null;
    if (nodes[i].type === 'action' && nodes[i].status === 'running') return nodes[i];
    at = nodes[i].parent;
  }
  return null;
}

function newNode(s, e, type, at) {
  const parent = id(e.parent);
  const parentOf = (k) => { const i = findNode(s.nodes, k); return i < 0 ? undefined : s.nodes[i].parent; };
  const status = type === 'action' ? 'running' : oneOf(e.status, STATUSES, '');
  return {
    id: e.id,
    type,
    parent: loopFree(parentOf, s.nodes.length, e.id, parent === e.id ? '' : parent),
    title: str(e.title, LIMITS.title),
    status: status || 'running',
    explicit: type === 'action' || status !== '',
    seq: e.seq,
    startedAt: at,
    endedAt: status && status !== 'running' ? at : '',
    cost: emptyCost(),
    subtreeCost: emptyCost(),
    detail: normDetail(e.detail),
  };
}

/** A new row at the end of the list. Rows that were waiting for it as their parent move under it. */
function addNode(s, node) {
  const adopts = s.nodes.some((n) => n.parent === node.id);
  return settle({ ...s, nodes: [...s.nodes, node] }, adopts ? -1 : s.nodes.length);
}

/** `plan` and `decision`: add the row, or update the one with that id (fields given replace, detail merges). */
function foldBranch(s, e, type, at) {
  if (!id(e.id)) return s;
  const i = findNode(s.nodes, e.id);
  if (i < 0) return addNode(s, newNode(s, e, type, at));
  const old = s.nodes[i];
  if (old.type !== type) return s;
  const next = { ...old };
  if (typeof e.title === 'string') next.title = str(e.title, LIMITS.title);
  if (STATUSES.includes(e.status)) {
    next.status = e.status;
    next.explicit = true;
    next.endedAt = e.status === 'running' ? '' : (old.explicit && old.status !== 'running' && old.endedAt) || at;
  }
  if (isObj(e.detail)) next.detail = mergeDetail(old.detail, e.detail);
  return settle({ ...s, nodes: replaceAt(s.nodes, i, next) }, i);
}

const folders = {
  run(s, e, at) {
    const old = s.run;
    const state = oneOf(e.state, RUN_STATES, old.state);
    const ended = state === 'ended';
    const cap = isObj(e.cap)
      ? { ms: has(e.cap, 'ms') ? count(e.cap.ms) : old.cap.ms, usd: has(e.cap, 'usd') ? usd(e.cap.usd) : old.cap.usd }
      : old.cap;
    const text = (k, max) => (typeof e[k] === 'string' ? str(e[k], max) : old[k]);
    const run = {
      id: old.id,
      state,
      outcome: ended ? (oneOf(e.outcome, OUTCOMES, '') || 'stopped') : '',
      title: text('title', LIMITS.title),
      model: text('model', LIMITS.model),
      session: text('session', LIMITS.session),
      startedAt: iso(e.startedAt) || old.startedAt || at,
      endedAt: ended ? iso(e.endedAt) || at : '',
      cap,
      why: text('why', LIMITS.why),
    };
    let timer = s.timer;
    if (cap.ms !== timer.capMs) timer = { ...timer, capMs: cap.ms, leftMs: leftOf(cap.ms, timer.elapsedMs) };
    if (!ended) return { ...s, run, timer };
    // The last event of the run: the clocks stop here and every row still running is closed.
    timer = timerAt(timer, run.endedAt);
    const closeAs = run.outcome === 'failed' ? 'failed' : 'skipped';
    const { kids } = shape(s.nodes);
    const nodes = s.nodes.map((n, i) => {
      const open = n.explicit ? n.status === 'running' : kids[i].length === 0;
      return open ? { ...n, status: closeAs, explicit: true, endedAt: run.endedAt } : n;
    });
    return settle({ ...s, run, timer, nodes });
  },

  output(s, e, at) {
    if (typeof e.text !== 'string' || e.text === '') return s;
    const chunk = { seq: e.seq, at, stream: oneOf(e.stream, STREAMS, 'out'), text: clip(e.text, LIMITS.chunk), node: id(e.node) };
    return { ...s, output: push(s.output, chunk, LIMITS.output) };
  },

  say(s, e, at) {
    const text = str(e.text, LIMITS.say);
    if (!text) return s;
    return { ...s, says: push(s.says, { seq: e.seq, at, text, tone: oneOf(e.tone, TONES, 'info'), node: id(e.node) }, LIMITS.says) };
  },

  plan: (s, e, at) => foldBranch(s, e, 'plan', at),
  decision: (s, e, at) => foldBranch(s, e, 'decision', at),

  'action-start'(s, e, at) {
    if (!id(e.id) || findNode(s.nodes, e.id) >= 0) return s;
    // The action clock restarts at 0 without waiting for the next timer event.
    const timer = { ...timerAt(s.timer, at), action: e.id, actionElapsedMs: 0 };
    return addNode({ ...s, timer }, newNode(s, e, 'action', at));
  },

  'action-detail'(s, e) {
    const i = findNode(s.nodes, id(e.id));
    if (i < 0 || !isObj(e.detail)) return s;
    const old = s.nodes[i];
    if (old.type !== 'action' || old.status !== 'running') return s;
    return { ...s, nodes: replaceAt(s.nodes, i, { ...old, detail: mergeDetail(old.detail, e.detail) }) };
  },

  'action-end'(s, e, at) {
    const i = findNode(s.nodes, id(e.id));
    if (i < 0 || !END_STATUSES.includes(e.status)) return s;
    const old = s.nodes[i];
    if (old.type !== 'action' || old.status !== 'running') return s;
    const node = { ...old, status: e.status, endedAt: at, detail: isObj(e.detail) ? mergeDetail(old.detail, e.detail) : old.detail };
    const nodes = replaceAt(s.nodes, i, node);
    let timer = s.timer;
    if (timer.action === node.id) {
      // The action clock goes back to the parent action when that is still running, else it clears.
      timer = timerAt(timer, at);
      const outer = runningParentAction(nodes, node);
      timer = { ...timer, action: outer ? outer.id : '', actionElapsedMs: outer ? between(outer.startedAt, timer.at) : 0 };
    }
    return settle({ ...s, timer, nodes }, i);
  },

  cost(s, e) {
    const delta = normCost({ tokens: e.tokens, usd: e.usd });
    // The total on the event is authoritative and never goes down; without one the delta is all there is.
    const cost = isObj(e.total) ? maxCost(s.cost, normCost(e.total)) : addCost(s.cost, delta);
    const i = isZeroCost(delta) ? -1 : findNode(s.nodes, id(e.node));
    const nodes = i < 0 ? s.nodes : replaceAt(s.nodes, i, { ...s.nodes[i], cost: addCost(s.nodes[i].cost, delta) });
    const next = { ...s, cost: sameCost(cost, s.cost) ? s.cost : cost, nodes };
    if (i >= 0) return settle(next, i, delta);
    const unattributed = restCost(next.cost, sumOwn(nodes));
    return sameCost(unattributed, s.unattributed) ? next : { ...next, unattributed };
  },

  timer(s, e, at) {
    if (!isCount(e.elapsedMs)) return s;
    const capMs = isCount(e.capMs) ? e.capMs : s.timer.capMs;
    const timer = normTimer({ at, elapsedMs: e.elapsedMs, capMs, leftMs: e.leftMs, action: e.action, actionElapsedMs: e.actionElapsedMs });
    const run = capMs === s.run.cap.ms ? s.run : { ...s.run, cap: { ...s.run.cap, ms: capMs } };
    return { ...s, run, timer };
  },

  health(s, e, at) {
    return { ...s, health: normHealth({ ...e, at }) };
  },

  kill(s, e, at) {
    if (!KILL_PHASES.includes(e.phase)) return s;
    // A new request starts a new attempt; the later phases of one attempt keep who pulled it and why.
    const fresh = e.phase === 'requested' && s.kill.phase !== 'requested';
    const text = (k, max) => (typeof e[k] === 'string' ? str(e[k], max) : (fresh ? '' : s.kill[k]));
    return { ...s, kill: { phase: e.phase, by: text('by', LIMITS.by), why: text('why', LIMITS.why), at } };
  },
};

/** What `step` did with an event. Only `applied`, `unknown` and `snapshot` move the cursor. */
export const STEP_RESULTS = ['applied', 'unknown', 'snapshot', 'duplicate', 'gap', 'ended', 'other-run', 'invalid'];

const envelopeOk = (e) => isObj(e) && (e.v === VERSION || e.v == null) && id(e.run) !== ''
  && Number.isInteger(e.seq) && e.seq >= 1 && typeof e.kind === 'string';

/**
 * Fold one event into the document. Returns `{ state, applied, result }`:
 *   applied    the event was next in line and was folded in
 *   unknown    next in line, a kind this reader does not know: only the cursor moved
 *   snapshot   the document was replaced by the snapshot's
 *   duplicate  already folded (`seq` at or below the cursor): nothing changed, the same `state` object comes back
 *   gap        ahead of the cursor: not applied, reconnect from `state.seq`
 *   ended      the run has ended and nothing follows its last event
 *   other-run  an event of another run: discard the cursor and reconnect for that run
 *   invalid    not an event of this contract
 * `applied` is true for the first three. The input state is never mutated.
 */
export function step(state, event) {
  const s = isObj(state) && state.$axf === CONTRACT && Array.isArray(state.nodes) ? state : normState(state);
  const out = (next, res) => ({ state: next, applied: res === 'applied' || res === 'unknown' || res === 'snapshot', result: res });
  if (!envelopeOk(event)) return out(s, 'invalid');

  if (event.kind === 'snapshot') {
    if (!isObj(event.state)) return out(s, 'invalid');
    const next = normState(event.state);
    if (!next.run.id) next.run.id = event.run;
    if (!next.seq) next.seq = event.seq;
    if (s.run.id === next.run.id && next.seq <= s.seq) return out(s, 'duplicate');
    return out(next, 'snapshot');
  }

  if (s.run.id && event.run !== s.run.id) return out(s, 'other-run');
  if (event.seq <= s.seq) return out(s, 'duplicate');
  if (event.seq > s.seq + 1) return out(s, 'gap');
  if (isEnded(s)) return out(s, 'ended');

  const base = { ...s, seq: event.seq, run: s.run.id ? s.run : { ...s.run, id: event.run } };
  const fold = has(folders, event.kind) ? folders[event.kind] : null;
  if (!fold) return out(base, 'unknown');
  return out(fold(base, event, iso(event.at)), 'applied');
}

export const reduce = (state, event) => step(state, event).state;

/**
 * Fold a list of events, in the order given. `results` counts what happened to them (keys of `STEP_RESULTS`), and
 * `gapAt` is the `seq` the reader should resume from when the list ran ahead of the cursor (0 when it did not).
 */
export function replay(events, state = emptyState()) {
  let s = isObj(state) && state.$axf === CONTRACT ? state : normState(state);
  const results = Object.fromEntries(STEP_RESULTS.map((r) => [r, 0]));
  let gapAt = 0;
  for (const e of Array.isArray(events) ? events : []) {
    const r = step(s, e);
    results[r.result] += 1;
    if (r.result === 'gap' && !gapAt) gapAt = s.seq;
    else if (r.applied) gapAt = 0;
    s = r.state;
  }
  return { state: s, results, gapAt };
}

/** The `snapshot` event that carries a document: what a server sends to a reader it cannot resume event by event. */
export function snapshotOf(state, at = '') {
  const s = normState(state);
  return { v: VERSION, run: s.run.id, seq: Math.max(1, s.seq), at: iso(at) || s.timer.at || s.run.startedAt, kind: 'snapshot', state: s };
}

// ---------------------------------------------------------------- views

/**
 * How long a row has run or ran, in ms. A finished row: its end minus its start. A running row: up to the timer's
 * last sync (the same clock as the row's start) plus `sinceMs`, the reader's own time since that sync arrived.
 */
export function nodeDuration(node, state, sinceMs = 0) {
  if (!node?.startedAt) return 0;
  if (node.endedAt) return between(node.startedAt, node.endedAt);
  if (node.status !== 'running') return 0;
  const live = isLive(state) ? num(sinceMs) : 0;
  return between(node.startedAt, state?.timer?.at) + Math.round(live);
}

/**
 * The plan tree, nested: top-level rows first, each `{ ...node, depth, plan, durationMs, endedAt, children[] }`.
 * `plan` is the nearest plan at or above the row ('' when none). A plan or decision that finished by roll-up has no
 * end time of its own, so the row shows the newest end time under it.
 */
export function tree(state, { sinceMs = 0 } = {}) {
  const nodes = Array.isArray(state?.nodes) ? state.nodes : [];
  const { kids, roots, order } = shape(nodes);
  const rows = new Array(nodes.length);
  for (let o = order.length - 1; o >= 0; o--) {
    const i = order[o];
    const n = nodes[i];
    const children = kids[i].map((k) => rows[k]);
    let endedAt = n.endedAt;
    if (!endedAt && n.status !== 'running') {
      for (const c of children) if (c.endedAt > endedAt) endedAt = c.endedAt;
    }
    const row = { ...n, endedAt, depth: 0, plan: '', durationMs: 0, children };
    row.durationMs = nodeDuration(row, state, sinceMs);
    rows[i] = row;
  }
  const top = roots.map((r) => rows[r]);
  const stack = top.map((row) => [row, 0, '']);
  while (stack.length) {
    const [row, depth, plan] = stack.pop();
    row.depth = depth;
    row.plan = row.type === 'plan' ? row.id : plan;
    for (const c of row.children) stack.push([c, depth + 1, row.plan]);
  }
  return top;
}

/**
 * The tree as the flat list of rows on screen, top to bottom. A row whose id is in `collapsed` keeps its own line
 * and hides everything under it. Each row gains `hasChildren` and `collapsed`.
 */
export function flatRows(state, { collapsed = [], sinceMs = 0 } = {}) {
  const shut = collapsed instanceof Set ? collapsed : new Set(Array.isArray(collapsed) ? collapsed : []);
  const out = [];
  const stack = tree(state, { sinceMs }).reverse();
  while (stack.length) {
    const row = stack.pop();
    const isShut = shut.has(row.id) && row.children.length > 0;
    out.push({ ...row, hasChildren: row.children.length > 0, collapsed: isShut });
    if (!isShut) for (let k = row.children.length - 1; k >= 0; k--) stack.push(row.children[k]);
  }
  return out;
}

/** Every id that can be collapsed: what "collapse all" sets. */
export const branchIds = (state) => {
  const nodes = Array.isArray(state?.nodes) ? state.nodes : [];
  const parents = new Set(nodes.map((n) => n.parent));
  return nodes.filter((n) => parents.has(n.id)).map((n) => n.id);
};

/**
 * Cost per plan, in tree order: the plan's own spend plus every row under it, so a sub-plan's spend counts in its
 * parent plan too. `share` is the plan's part of the run's dollars, 0 to 1.
 */
export function planCosts(state) {
  const total = usd(state?.cost?.usd);
  return (Array.isArray(state?.nodes) ? state.nodes : []).filter((n) => n.type === 'plan').map((n) => ({
    id: n.id,
    parent: n.parent,
    title: n.title,
    status: n.status,
    tokens: tokenCount(n.subtreeCost),
    usd: n.subtreeCost.usd,
    cost: n.subtreeCost,
    share: total > 0 ? Math.min(1, n.subtreeCost.usd / total) : 0,
  }));
}

/** How many rows carry each badge, by type and in all. */
export function counts(state) {
  const zero = () => ({ total: 0, running: 0, passed: 0, failed: 0, skipped: 0 });
  const out = { all: zero(), plan: zero(), decision: zero(), action: zero() };
  for (const n of Array.isArray(state?.nodes) ? state.nodes : []) {
    for (const bucket of [out.all, out[n.type]]) { bucket.total += 1; bucket[n.status] += 1; }
  }
  return out;
}

/**
 * The run's totals: the three clocks, the cost meter and the kill switch, as the page shows them.
 *
 * `sinceMs` is the reader's own monotonic time since `state.timer` last changed (the reader notes its clock whenever
 * a fold hands back a new `timer` object). It is added to the emitter's figures while the run is live and ignored
 * once it has ended, so the clocks freeze on the last figures. The reader never subtracts an event's `at` from its
 * own wall clock.
 */
export function totals(state, { sinceMs = 0 } = {}) {
  const s = isObj(state) && state.$axf === CONTRACT ? state : normState(state);
  const live = isLive(s);
  const add = live ? Math.max(0, Math.round(num(sinceMs))) : 0;
  const t = s.timer;
  const runtimeMs = t.elapsedMs + add;
  const actionAt = t.action ? findNode(s.nodes, t.action) : -1;
  const capUsd = s.run.cap.usd;
  return {
    runId: s.run.id,
    state: s.run.state,
    outcome: s.run.outcome,
    live,
    runtimeMs,
    actionId: t.action,
    actionTitle: actionAt >= 0 ? s.nodes[actionAt].title : '',
    actionMs: t.action ? t.actionElapsedMs + add : 0,
    capMs: t.capMs,
    leftMs: leftOf(t.capMs, runtimeMs),
    capFraction: t.capMs > 0 ? Math.min(1, runtimeMs / t.capMs) : 0,
    tokens: tokenCount(s.cost),
    tokensByClass: s.cost.tokens,
    usd: s.cost.usd,
    unattributedUsd: s.unattributed.usd,
    capUsd,
    usdLeft: capUsd > 0 ? usd(Math.max(0, capUsd - s.cost.usd)) : 0,
    usdFraction: capUsd > 0 ? Math.min(1, s.cost.usd / capUsd) : 0,
    killPhase: s.kill.phase,
    killing: live && (s.kill.phase === 'requested' || s.kill.phase === 'stopping'),
    canKill: live && s.run.state !== 'stopping' && s.kill.phase !== 'requested' && s.kill.phase !== 'stopping',
    counts: counts(s),
  };
}

const pct = (part, whole) => (whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 1000) / 10)) : 0);

/** The health strip's figures from the newest sample, or null before the first one. Percentages have one decimal. */
export function healthOf(state) {
  const h = normHealth(state?.health);
  if (!h) return null;
  return {
    ...h,
    cpuPct: Math.round(h.cpuPct * 10) / 10,
    loadPct: h.load1 != null && h.cores ? pct(h.load1, h.cores) : null,
    memPct: pct(h.memUsedBytes, h.memTotalBytes),
    diskUsedBytes: Math.max(0, h.diskTotalBytes - h.diskFreeBytes),
    diskUsedPct: h.diskTotalBytes > 0 ? pct(h.diskTotalBytes - h.diskFreeBytes, h.diskTotalBytes) : 0,
  };
}

// ---------------------------------------------------------------- the strict side, for emitters

const DETAIL_KEYS = Object.keys(emptyDetail());

function detailErrors(d, at) {
  if (!isObj(d)) return [`${at}: not an object`];
  const e = [];
  for (const k of Object.keys(d)) if (!DETAIL_KEYS.includes(k)) e.push(`${at}.${k}: not a detail field`);
  for (const k of ['goal', 'why', 'tool', 'output', 'summary']) if (has(d, k) && typeof d[k] !== 'string') e.push(`${at}.${k}: not a string`);
  for (const k of ['steps', 'commands', 'errors', 'files']) {
    if (has(d, k) && !(Array.isArray(d[k]) && d[k].every((x) => typeof x === 'string'))) e.push(`${at}.${k}: a list of strings`);
  }
  if (has(d, 'exitCode') && d.exitCode !== null && !Number.isInteger(d.exitCode)) e.push(`${at}.exitCode: an integer or null`);
  if (has(d, 'options') && !(Array.isArray(d.options) && d.options.every((o) => isObj(o) && typeof o.label === 'string' && o.label))) e.push(`${at}.options: each needs a label`);
  if (has(d, 'links') && !(Array.isArray(d.links) && d.links.every((l) => isObj(l) && typeof l.url === 'string' && l.url))) e.push(`${at}.links: each needs a url`);
  return e;
}

function tokenErrors(t, at) {
  if (!isObj(t)) return [`${at}: not an object`];
  const e = [];
  for (const k of Object.keys(t)) {
    if (!TOKEN_CLASSES.includes(k)) e.push(`${at}.${k}: not a token class`);
    else if (!isCount(t[k])) e.push(`${at}.${k}: a whole number of 0 or more`);
  }
  return e;
}

const isUsd = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * Is this a well-formed event of the contract? `{ ok, errors[] }` on the raw event, before a lenient reader hides a
 * mistake. With `state` (the document so far) the tree rules are checked too: the parent exists and is of a type the
 * node may hang under, an id is not reused across types, an ended action is not touched, `seq` is next in line.
 */
export function validateEvent(raw, state = null) {
  if (!isObj(raw)) return result(['event: not an object']);
  const e = [];
  const ev = raw;
  if (ev.v !== VERSION) e.push(`v: must be ${VERSION}`);
  if (!id(ev.run)) e.push('run: an id is required');
  if (!(Number.isInteger(ev.seq) && ev.seq >= 1)) e.push('seq: an integer of 1 or more');
  if (!(typeof ev.at === 'string' && ev.at && iso(ev.at))) e.push('at: an ISO time is required');
  if (!KINDS.includes(ev.kind)) return result([...e, `kind: "${ev.kind}" is not one of ${KINDS.join(' | ')}`]);

  const optId = (k) => { if (has(ev, k) && ev[k] !== '' && !id(ev[k])) e.push(`${k}: not an id`); };
  const optStr = (k) => { if (has(ev, k) && typeof ev[k] !== 'string') e.push(`${k}: not a string`); };
  const needId = (k) => { if (!id(ev[k])) e.push(`${k}: an id is required`); };
  const optDetail = () => { if (has(ev, 'detail')) e.push(...detailErrors(ev.detail, 'detail')); };
  const optStatus = () => { if (has(ev, 'status') && !STATUSES.includes(ev.status)) e.push(`status: "${ev.status}" is not one of ${STATUSES.join(' | ')}`); };

  switch (ev.kind) {
    case 'run':
      if (!RUN_STATES.includes(ev.state)) e.push(`state: "${ev.state}" is not one of ${RUN_STATES.join(' | ')}`);
      if (has(ev, 'outcome') && !OUTCOMES.includes(ev.outcome)) e.push(`outcome: "${ev.outcome}" is not an outcome`);
      if (ev.state === 'ended' && !ev.outcome) e.push('outcome: required when the run has ended');
      if (ev.state !== 'ended' && ev.outcome) e.push('outcome: only an ended run has one');
      for (const k of ['title', 'model', 'session', 'why']) optStr(k);
      for (const k of ['startedAt', 'endedAt']) if (has(ev, k) && ev[k] !== '' && !iso(ev[k])) e.push(`${k}: not an ISO time`);
      if (has(ev, 'cap')) {
        if (!isObj(ev.cap)) e.push('cap: not an object');
        else {
          if (has(ev.cap, 'ms') && !isCount(ev.cap.ms)) e.push('cap.ms: a whole number of 0 or more');
          if (has(ev.cap, 'usd') && !isUsd(ev.cap.usd)) e.push('cap.usd: a number of 0 or more');
        }
      }
      break;
    case 'output':
      if (typeof ev.text !== 'string') e.push('text: required');
      else if (ev.text.length > LIMITS.chunk) e.push(`text: at most ${LIMITS.chunk} characters a chunk`);
      if (has(ev, 'stream') && !STREAMS.includes(ev.stream)) e.push(`stream: "${ev.stream}" is not one of ${STREAMS.join(' | ')}`);
      optId('node');
      break;
    case 'say':
      if (typeof ev.text !== 'string' || !ev.text.trim()) e.push('text: required');
      else if (ev.text.length > LIMITS.say) e.push(`text: at most ${LIMITS.say} characters`);
      if (has(ev, 'tone') && !TONES.includes(ev.tone)) e.push(`tone: "${ev.tone}" is not one of ${TONES.join(' | ')}`);
      optId('node');
      break;
    case 'plan':
      needId('id'); optId('parent'); optStr('title'); optStatus(); optDetail();
      break;
    case 'decision':
      needId('id'); needId('parent'); optStr('title'); optStatus(); optDetail();
      break;
    case 'action-start':
      needId('id'); needId('parent'); optDetail();
      if (typeof ev.title !== 'string' || !ev.title.trim()) e.push('title: required');
      if (has(ev, 'status')) e.push('status: an action starts running; its status comes with action-end');
      break;
    case 'action-detail':
      needId('id');
      if (!has(ev, 'detail')) e.push('detail: required'); else optDetail();
      break;
    case 'action-end':
      needId('id'); optDetail();
      if (!END_STATUSES.includes(ev.status)) e.push(`status: "${ev.status}" is not one of ${END_STATUSES.join(' | ')}`);
      break;
    case 'cost':
      e.push(...tokenErrors(ev.tokens, 'tokens'));
      if (!isUsd(ev.usd)) e.push('usd: a number of 0 or more');
      if (!isObj(ev.total)) e.push('total: required');
      else {
        e.push(...tokenErrors(ev.total.tokens, 'total.tokens'));
        if (!isUsd(ev.total.usd)) e.push('total.usd: a number of 0 or more');
      }
      optId('node'); optStr('model');
      if (has(ev, 'estimated') && typeof ev.estimated !== 'boolean') e.push('estimated: true or false');
      break;
    case 'timer':
      for (const k of ['elapsedMs', 'capMs']) if (!isCount(ev[k])) e.push(`${k}: a whole number of 0 or more`);
      for (const k of ['leftMs', 'actionElapsedMs']) if (has(ev, k) && !isCount(ev[k])) e.push(`${k}: a whole number of 0 or more`);
      optId('action');
      break;
    case 'health':
      if (!(typeof ev.cpuPct === 'number' && ev.cpuPct >= 0 && ev.cpuPct <= 100)) e.push('cpuPct: a number from 0 to 100');
      for (const k of ['memUsedBytes', 'memTotalBytes', 'diskFreeBytes', 'diskTotalBytes']) if (!isCount(ev[k])) e.push(`${k}: a whole number of 0 or more`);
      if (has(ev, 'load1') && !isUsd(ev.load1)) e.push('load1: a number of 0 or more');
      if (has(ev, 'cores') && !(isCount(ev.cores) && ev.cores >= 1)) e.push('cores: a whole number of 1 or more');
      optStr('mount');
      break;
    case 'kill':
      if (!KILL_PHASES.includes(ev.phase)) e.push(`phase: "${ev.phase}" is not one of ${KILL_PHASES.join(' | ')}`);
      optStr('by'); optStr('why');
      break;
    case 'snapshot':
      if (!isObj(ev.state) || ev.state.$axf !== CONTRACT) e.push(`state: a ${CONTRACT} document is required`);
      else if (ev.state.seq !== ev.seq && !(ev.state.seq === 0 && ev.seq === 1)) e.push('seq: a snapshot carries the seq of its state');
      break;
    default:
  }

  if (isObj(state) && ev.kind !== 'snapshot' && Array.isArray(state.nodes)) {
    if (state.run?.id && id(ev.run) && ev.run !== state.run.id) e.push(`run: this stream is run "${state.run.id}"`);
    if (Number.isInteger(ev.seq) && ev.seq !== count(state.seq) + 1) e.push(`seq: the next event is ${count(state.seq) + 1}`);
    if (isEnded(state)) e.push('run: it has ended, nothing follows its last event');
    const byId = new Map(state.nodes.map((n) => [n.id, n]));
    const type = { plan: 'plan', decision: 'decision', 'action-start': 'action' }[ev.kind];
    if (type && id(ev.id)) {
      const known = byId.get(ev.id);
      if (known && (known.type !== type || type === 'action')) e.push(`id: "${ev.id}" is already a ${known.type}`);
      else if (known && has(ev, 'parent') && (ev.parent ?? '') !== known.parent) e.push('parent: a node never moves');
      else if (!known) {
        const parent = typeof ev.parent === 'string' ? ev.parent : '';
        const parentType = parent ? byId.get(parent)?.type : '';
        if (parent && !parentType) e.push(`parent: "${parent}" is not in the tree yet; parents come first`);
        else if (!PARENT_TYPES[type].includes(parentType)) e.push(`parent: a ${type} cannot hang under ${parentType ? `a ${parentType}` : 'the top level'}`);
      }
    }
    if ((ev.kind === 'action-detail' || ev.kind === 'action-end') && id(ev.id)) {
      const known = byId.get(ev.id);
      if (!known || known.type !== 'action') e.push(`id: "${ev.id}" is not an action in the tree`);
      else if (known.status !== 'running') e.push(`id: action "${ev.id}" has ended; a retry is a new action`);
    }
    for (const k of ['node', 'action']) {
      if (has(ev, k) && id(ev[k]) && !byId.has(ev[k])) e.push(`${k}: "${ev[k]}" is not in the tree yet`);
    }
  }
  return result(e);
}

/** What this module is, for registries and the porting table. */
export const REGISTRY = {
  contract: CONTRACT,
  event: EVENT_CONTRACT,
  version: VERSION,
  schema: 'framework/schemas/fixer-run.json',
  spec: 'framework/spec/FIXER-RUN.md',
  kinds: KINDS,
  nodeTypes: NODE_TYPES,
  statuses: STATUSES,
  runStates: RUN_STATES,
  outcomes: OUTCOMES,
  limits: LIMITS,
};
