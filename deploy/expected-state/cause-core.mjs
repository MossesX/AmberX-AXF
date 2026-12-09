/**
 * expected-state-cause@1: the root cause of everything the expected-state watchdog stops (framework/spec/EXPECTED-STATE.md,
 * "Root cause"). Pure: no IO, no clock of its own. The IO side is watchdog.mjs.
 *
 * For each thing the watchdog stops it answers three questions:
 *   1. what launched it: `attribute()` reads the evidence the watchdog collected (an explicit launcher stamp, the process's
 *      parent chain, its systemd unit, the tmux session it ran in, who put a build in its active status) and names the
 *      launcher: { kind, name, key, via }. Kinds are an open list (LAUNCHER_KINDS); a new one is one more rule in RULES.
 *   2. may that launcher start it again: `record()` puts a block on (launcher key, thing) and `blockOf()` answers the
 *      launch gate (watchdog.mjs gate, called by claude-headless.sh before every session) and the next pass (a blocked
 *      launcher that starts the same thing again gets no grace). A block holds until it is cleared (`clear()`), or the
 *      thing is put on the expected-state list (then it is approved, and nothing needs blocking).
 *   3. who fixes it: no junk fix builds (Brett, Dec 7 2026, the Tighten Up Watchdog review): a first stop is blocked,
 *      logged and alerted, nothing is filed, and an unknown session (one that names no build in the store) never gets a
 *      fix build. `fixBuild()` is the build the watchdog files only when the same problem repeats (`repeats`) on a known
 *      build: one step pinned to Fable that finds why the launcher started it and fixes the launcher, left in Pending
 *      (the watchdog never queues what it files). A block with a fix build that offends again appends a note to it.
 * Repeat offenders (`repeatOf()`): a block hit REPEAT_AT times or more, or a launcher with LAUNCHER_REPEAT_AT offenses over
 * its open blocks, is escalated on AmberX (notify type expected-state.repeat, pushed), at most once per ESCALATE_GAP_H
 * per block.
 *
 * The blocks document (watchdog-blocks.json beside the expected-state file):
 *   { $axf: 'expected-state-blocks@1', blocks: { <id>: block } }
 *   block = { id, launcher: { kind, name, key, via }, thing, target, firstAt, lastAt, count, refused,
 *             offenses: [{ at, action, why }] (last OFFENSES_KEEP), fix: { build, at } | null,
 *             escalatedAt, escalations, cleared: { at, by, why } | null }
 */
export const SCHEMA = 'expected-state-cause@1';
export const BLOCKS_FRAME = 'expected-state-blocks@1';
export const LAUNCHER_KINDS = Object.freeze(['dispatcher', 'lander', 'cron', 'systemd', 'session', 'console', 'shell', 'unknown']);
export const REPEAT_AT = 2;
export const LAUNCHER_REPEAT_AT = 3;
export const ESCALATE_GAP_H = 6;
export const OFFENSES_KEEP = 20;
export const FIX_PREFIX = 'watchdog-fix-';
/** Where the watchdog's fix plans go in Plan Studio: Fixes, the watchdog's subgroup (framework/cli/build-id.mjs fixesUnder('Watchdog')). */
export const FIX_UNDER = 'Fixes > Watchdog fixes';
export const FIX_MODEL = 'Fable'; // orchestrator-core MODELS

const str = (v, max = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const slug = (s, max = 40) => str(s, 200).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');
/** A short stable hash (FNV-1a, 32 bit, base 36): ids that never change for the same launcher + thing. */
export function hash(s) { let h = 0x811c9dc5; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); }

/** A launcher record. A name equal to its kind is dropped ('lander:lander' says nothing more than 'lander'). */
const launcher = (kind, name, via) => { const k = LAUNCHER_KINDS.includes(kind) ? kind : 'unknown'; const n = str(name, 120) === k ? '' : str(name, 120); return { kind: k, name: n, key: n ? `${k}:${n}` : k, via: str(via, 300) }; };

/**
 * Name rules, nearest evidence first. Each rule: a test on one line of evidence (a command line, a unit, a `by`) → the
 * launcher. The dispatcher runs from cron, so its rule comes before cron's: the nearest meaningful launcher wins.
 */
export const RULES = Object.freeze([
  { kind: 'dispatcher', test: /orchestrator\.mjs\s+(tick|act)\b|pipeline2?\.mjs\s+(tick|fill|advance)\b|watchdog\/cron\.mjs|\bdispatcher\b/i },
  { kind: 'lander', test: /\blander\b|axf-lander/i },
  { kind: 'console', test: /^console:|axf-console\b|uvicorn|console-server/i },
  { kind: 'cron', test: /(^|[\s/])(cron|crond|CRON|anacron)(\s|$|\.service)/ },
]);
const nameOf = (kind, line) => {
  const m = kind === 'dispatcher' ? /(orchestrator\.mjs\s+\w+|pipeline2?\.mjs\s+\w+|watchdog\/cron\.mjs|dispatcher)/i.exec(line)
    : kind === 'lander' ? /(axf-lander[\w.@-]*|[\w.-]*lander[\w-]*\.(?:mjs|js|sh))/i.exec(line) : kind === 'console' ? /^console:([\w.@-]+)/.exec(line) : null;
  return m ? (m[1] || m[0]).replace(/\s+/g, ' ') : '';
};

/**
 * What launched it → launcher. evidence = {
 *   hint      an explicit stamp 'kind:name' (AXF_LAUNCHER in the process's environment, @axf_launcher on a tmux session)
 *   chain     [command line, …] from the parent up (nearest first)
 *   unit      the systemd unit the process runs in ('' = none, 'session-N.scope' = a login)
 *   session   the tmux session a process runs in (a session started it, unless the chain says more)
 *   by        who put a build in its active status (statusBy)
 * }
 */
export function attribute(evidence) {
  const e = obj(evidence);
  const hint = str(e.hint, 160);
  if (hint) { const i = hint.indexOf(':'); const kind = i > 0 ? hint.slice(0, i) : hint; return launcher(kind, i > 0 ? hint.slice(i + 1) : '', 'stamp'); }
  const chain = (Array.isArray(e.chain) ? e.chain : []).map((l) => str(l, 400)).filter(Boolean);
  for (const line of chain) {
    if (/(^|\/)claude-headless\.sh\b/.test(line) || /(^|[\s/])(bash|sh|node|env|timeout|nohup|sudo|tmux)$/.test(line)) continue; // plumbing between a launcher and what it started
    for (const r of RULES) if (r.test.test(line)) return launcher(r.kind, nameOf(r.kind, line), `parent: ${line.slice(0, 200)}`);
    if (/(^|[\s/])claude(\s|$)/.test(line) && !/\s(-p|--print)(\s|=|$)/.test(line)) return launcher('session', str(e.session) || 'interactive claude', `parent: ${line.slice(0, 200)}`);
  }
  const unit = str(e.unit, 160);
  if (unit) {
    for (const r of RULES) if (r.test.test(unit)) return launcher(r.kind, r.kind === 'cron' ? 'cron.service' : unit, `unit ${unit}`);
    if (/^session-\d+\.scope$/.test(unit)) { /* a login: decided below */ } else if (/\.(service|timer)$/.test(unit)) return launcher('systemd', unit, `unit ${unit}`);
  }
  if (str(e.session)) return launcher('session', str(e.session), 'runs in that tmux session');
  const by = str(e.by, 160);
  if (by) {
    for (const r of RULES) if (r.test.test(by)) return launcher(r.kind, nameOf(r.kind, by) || by, `statusBy ${by}`);
    if (/^axf-/.test(by)) return launcher('session', by, `statusBy ${by}`);
    if (/^(pipeline|orchestrator)$/.test(by)) return launcher('dispatcher', by, `statusBy ${by}`);
    return launcher('unknown', by, `statusBy ${by}`);
  }
  if (chain.some((l) => /(^|[\s/])(sshd|mosh-server|login)(\s|:|$)/.test(l)) || /^session-\d+\.scope$/.test(unit)) return launcher('shell', 'a login shell', chain.length ? `parent: ${chain[0].slice(0, 200)}` : `unit ${unit}`);
  return launcher('unknown', '', chain.length ? `parent: ${chain[0].slice(0, 200)}` : 'no parent left (orphaned) and no stamp');
}

/** A tmux session name without the -HHMMSS a relaunch beside a live one gets (the same thing started again). */
export const baseSession = (name) => str(name, 160).replace(/-\d{6}$/, '');
/** The thing a stopped action is: one build, one session, one command line (the same thing again = the same key). */
export function thingOf(a) {
  const x = obj(a);
  if (x.build) return `build:${x.build}`;
  if (x.session) return `session:${baseSession(x.session)}`;
  return `process:${str(x.args, 400).replace(/\s+/g, ' ').replace(/\b\d{3,}\b/g, 'N').slice(0, 120) || x.pid}`;
}
export const blockId = (launcherKey, thing) => `${slug(launcherKey, 24) || 'unknown'}-${hash(`${launcherKey}|${thing}`)}`;

export const emptyBlocks = () => ({ $axf: BLOCKS_FRAME, blocks: {} });
export function normBlocks(doc) { const d = obj(doc); return { $axf: BLOCKS_FRAME, blocks: Object.fromEntries(Object.entries(obj(d.blocks)).filter(([, b]) => b && b.id && b.thing)) }; }
const open = (b) => b && !b.cleared;

/**
 * The open block for (launcher, thing), or null. `allowedNow` = the thing is on the expected-state list (approved since):
 * the block no longer applies. Either side may be a launcher object or its key.
 */
export function blockOf(doc, launcherKey, thing, { allowedNow = false } = {}) {
  if (allowedNow) return null;
  const k = typeof launcherKey === 'string' ? launcherKey : obj(launcherKey).key;
  return Object.values(normBlocks(doc).blocks).find((b) => open(b) && b.launcher.key === k && b.thing === thing) ?? null;
}

/**
 * Record the stops of one pass. causes = [{ launcher, thing, target, action, why }] → { doc, fresh, again, repeats }:
 *   fresh    blocks new this pass (alerted; no fix build)
 *   again    blocks that already existed and were hit again (a fix build they have gets a note)
 *   repeats  blocks to escalate now (repeat offenders, not escalated in the last ESCALATE_GAP_H); one on a known
 *            build gets its one fix build, in Pending
 */
export function record(doc, causes, at) {
  const d = structuredClone(normBlocks(doc));
  const fresh = []; const again = []; const touched = new Set();
  for (const c of Array.isArray(causes) ? causes : []) {
    const l = obj(c.launcher); if (!l.key || !c.thing) continue;
    const id = blockId(l.key, c.thing);
    const off = { at, action: str(c.action, 40), why: str(c.why, 300) };
    let b = d.blocks[id];
    if (!b || b.cleared) {
      const prior = b ? { count: b.count, cleared: b.cleared } : null;
      b = d.blocks[id] = { id, launcher: { kind: l.kind, name: l.name, key: l.key, via: l.via }, thing: c.thing, target: str(c.target, 200), firstAt: at, lastAt: at, count: 1, refused: 0, offenses: [off], fix: null, escalatedAt: '', escalations: 0, cleared: null, ...(prior ? { before: prior } : {}) };
      if (prior) b.count += Number(prior.count) || 0; // a cleared block hit again: the history counts toward repeat
      fresh.push(b);
    } else if (!touched.has(id)) {
      b.count += 1; b.lastAt = at; b.offenses = [...b.offenses, off].slice(-OFFENSES_KEEP);
      again.push(b);
    }
    touched.add(id);
  }
  const repeats = [];
  const byLauncher = {};
  for (const b of Object.values(d.blocks)) if (open(b)) byLauncher[b.launcher.key] = (byLauncher[b.launcher.key] ?? 0) + b.count;
  for (const id of touched) {
    const b = d.blocks[id];
    const rep = b.count >= REPEAT_AT || byLauncher[b.launcher.key] >= LAUNCHER_REPEAT_AT;
    const gapOk = !b.escalatedAt || Date.parse(at) - Date.parse(b.escalatedAt) >= ESCALATE_GAP_H * 3600e3;
    if (rep && gapOk) { b.escalatedAt = at; b.escalations = (b.escalations ?? 0) + 1; repeats.push({ ...b, launcherCount: byLauncher[b.launcher.key] }); }
  }
  return { doc: d, fresh, again, repeats };
}

/** The gate refused a launch: counted on the block (the block doing its job, not a new offense). */
export function refused(doc, id, at) {
  const d = structuredClone(normBlocks(doc)); const b = d.blocks[id];
  if (b) { b.refused = (b.refused ?? 0) + 1; b.lastRefusedAt = at; }
  return d;
}

/** Remember the fix build filed for a block. */
export function withFix(doc, id, build, at) { const d = structuredClone(normBlocks(doc)); if (d.blocks[id]) d.blocks[id].fix = { build, at }; return d; }

/**
 * Clear blocks. `what` = a block id, a launcher key (every open block of it) or a thing (`build:<id>`). → { doc, cleared: [ids] }.
 * Refused without a reason; refused when nothing open matches.
 */
export function clear(doc, what, { by, why, at }) {
  const w = str(what, 200);
  if (!w) throw Object.assign(new Error('clear <block id | launcher key | thing> --why "…"'), { code: 'usage' });
  if (str(why).length < 3) throw Object.assign(new Error('say why (--why "…"): clearing a block lets that launcher start it again'), { code: 'invalid' });
  const d = structuredClone(normBlocks(doc));
  const hit = Object.values(d.blocks).filter((b) => open(b) && (b.id === w || b.launcher.key === w || b.thing === w));
  if (!hit.length) throw Object.assign(new Error(`no open block matches ${w}`), { code: 'not_found' });
  for (const b of hit) b.cleared = { at, by: str(by, 120) || 'unknown', why: str(why, 600) };
  return { doc: d, cleared: hit.map((b) => b.id) };
}

export const openBlocks = (doc) => Object.values(normBlocks(doc).blocks).filter(open).sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));

/** One plain line for a block (CLI, log, FYI). */
export function blockLine(b) {
  const x = obj(b);
  return `${x.id}: ${x.launcher?.key ?? '?'} may not start ${x.thing} again (${x.count}× since ${x.firstAt}${x.refused ? `, ${x.refused} launch${x.refused === 1 ? '' : 'es'} refused` : ''})${x.fix?.build ? ` · fix build ${x.fix.build}` : ''}${x.cleared ? ` · cleared ${x.cleared.at} by ${x.cleared.by}` : ''}`;
}

/**
 * The fix build for a block: an orchestrator `add` change with one step pinned to Fable. It carries NO id (build-id@1,
 * framework/spec/BUILD-ID.md): the orchestrator asks the one maker on the VPS for the plan and its build ID, and the
 * title starts with "Watchdog fix" so the id the maker gives reads `watchdog-fix-…`. Its plan is filed under Fixes, in
 * the watchdog's subgroup (`under`, FIX_UNDER), never at the top level of Plan Studio. `ref` only names the hand-off in
 * the test sink and the log; it is never a build ID.
 */
export function fixBuild(b, { offense = {} } = {}) {
  const x = obj(b); const l = obj(x.launcher);
  const ref = `${FIX_PREFIX}${slug(l.key, 30) || 'unknown'}-${hash(x.id)}`;
  const evidence = [`launcher: ${l.key} (${l.via || 'no detail'})`, `stopped: ${x.target || x.thing}`, `why it was stopped: ${offense.why || x.offenses?.at(-1)?.why || ''}`, `block: ${x.id} (thing ${x.thing})`].join('\n');
  const text = [
    `Root cause from the expected-state watchdog: ${l.key} started ${x.thing}, which belongs to no open build (a build with a build ID that is not complete), and the watchdog stopped it.`,
    'Find why this launcher starts a session for something that is not an open build and fix the launcher in code (a session runs only for a build with a build ID from Plan Studio that is not complete; `node deploy/expected-state/expected-state.mjs check session <name>` says whether one may). Never fix it by hand on the VPS and never widen the watchdog\'s rulele to make the stop go away.',
    `Add a test that fails on the old behaviour. When the fix is merged, clear the block: node deploy/expected-state/watchdog.mjs clear ${x.id} --why "<the PR>".`,
    `Evidence:\n${evidence}`,
  ].join('\n\n');
  return {
    action: 'add', ref, under: FIX_UNDER, title: `Watchdog fix: ${l.key} started ${x.thing.replace(/^\w+:/, '')}, which belongs to no open build`.slice(0, 280),
    category: 'Pipeline', detail: text.slice(0, 8000), model: FIX_MODEL,
    steps: [{ text: text.slice(0, 2000), model: FIX_MODEL, minutes: 15 }],
    origin: { by: 'expected-state-watchdog', block: x.id, launcher: l.key, thing: x.thing },
  };
}

/** The escalation for a repeat offender (null = none). Source pipeline, key expected-state:repeat:<block>:<n> (notify.json). */
export function escalationOf(b, { at } = {}) {
  const x = obj(b); if (!x.id) return null;
  return {
    source: 'pipeline', key: `expected-state:repeat:${x.id}:${x.escalations || 1}`, severity: 'critical',
    link: 'view:expected-state',
    title: `Repeat offender: ${x.launcher?.key} keeps starting ${x.thing} off the expected-state list`,
    body: [`${x.launcher?.key} started ${x.thing} ${x.count} times; the watchdog stopped it each time${x.launcherCount > x.count ? ` (${x.launcherCount} stops over all its blocks)` : ''}.`,
      `Since ${x.firstAt}, last ${x.lastAt || at}. Launcher evidence: ${x.launcher?.via || 'none'}.`,
      x.fix?.build ? `Fix build ${x.fix.build} (Fable) is filed in Pending for it; the launcher stays blocked until the block is cleared.` : 'No fix build: an unknown session is alerted, not handed to a fix.',
      `Clear once fixed: node deploy/expected-state/watchdog.mjs clear ${x.id} --why "…"`].join('\n').slice(0, 1500),
    meta: { kind: 'expected-state.repeat', block: String(x.id ?? ''), launcher: String(x.launcher?.key ?? ''), thing: String(x.thing ?? ''), count: Number(x.count) || 0, fix: String(x.fix?.build ?? '') }, // flat: the console refuses nested meta (422)
  };
}
