/**
 * expected-state@1 — what may run on the VPS right now (framework/spec/EXPECTED-STATE.md). Pure: no IO, no clock of its
 * own (every function takes `at`). The IO side is expected-state.mjs in this folder; the watchdog reads the same file
 * through `allowed()` and `storeCheck()`.
 *
 * Brett, Nov 29 2026: "Why can't we have a watchdog that you keep updated on the regular that just keeps us straight?"
 * and "That's not going to be anything I have to do, right? It's going to be automatically updated."
 *
 * The document:
 *
 *   { $axf: 'expected-state@1', version, rev, updatedAt, updatedBy, why,
 *     sessions: [entry],        tmux sessions that may exist (match = an exact name or a glob with `*`)
 *     builds:   [entry],        builds that may stand in an active status (match = a build id or a glob)
 *     store:    { key, where, mode, profile, expectedBuilds, tolerance, at, by, why } }   the one active builds store
 *               profile = the build store (build-store-profiles@1) the expected count was taken from ('' = not
 *               recorded). The watchdog follows the active build store: when another one is made active, it re-takes
 *               expectedBuilds from that store's count and records the switch in the history (Dec 7 2026).
 *
 *   entry = { match, label, why, by, at, until, protected }
 *     until      ''  = until taken off; an ISO time = allowed until then (an expired entry allows nothing and is dropped
 *                by the next change, which says so in its history line)
 *     protected  only the seed sets it: no command takes a protected entry off or replaces it (the Pipeline Autofixer)
 *
 * Every change goes through `apply()` and must say who and why; it returns the new document and one history line
 * (expected-state-change@1) carrying the request word for word. Kinds, ops and sources are open lists: a new kind of
 * thing to allow (a systemd unit, a cron, a container) is one more key in KINDS, nothing else changes shape.
 */
export const SCHEMA = 'expected-state@1';
export const CHANGE_FRAME = 'expected-state-change@1';
export const VERSION = 1;

/** kind → the document list that holds its entries. */
export const KINDS = Object.freeze({ session: 'sessions', build: 'builds' });
export const OPS = Object.freeze(['seed', 'reset', 'allow', 'disallow', 'store', 'replace']);
/** The list ops, refused since Nov 30 2026 (kept in OPS so an old caller gets the reason, not "unknown op"). */
export const LIST_OPS = Object.freeze(['allow', 'disallow', 'replace']);
export const LISTS_RETIRED = 'The allowed lists were removed (one build ID, Nov 30 2026): the watchdog judges by the builds store. A session may run for a build that has an ID and is not complete; nothing is put on a list. To let a rejected build run, un-reject it; the Pipeline Autofixer is never touched.';
export const SOURCES = Object.freeze(['cli', 'api', 'mcp', 'voice', 'dispatcher', 'watchdog', 'seed']);
/** Build statuses that count as active (the watchdog compares these against `builds`). */
export const ACTIVE_STATUSES = Object.freeze(['queued', 'running', 'waiting', 'building', 'landing', 'fixing', 'verifying']);

export const MATCH_PATTERN = '^[A-Za-z0-9*][A-Za-z0-9._:*-]{0,159}$';
export const ENTRIES_MAX = 500;
export const WHY_MIN = 3;
export const WHY_MAX = 600;
export const SAID_MAX = 4000;
export const DEFAULT_TOLERANCE = 25;
export const DEFAULT_STORE = Object.freeze({ key: 'builds/store.json', where: 'axf-data', mode: 'cutover', profile: '', expectedBuilds: 0, tolerance: DEFAULT_TOLERANCE, at: '', by: '', why: '' });

const MATCH_RE = new RegExp(MATCH_PATTERN);
const str = (v, max = 400) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const int = (v, d = 0) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.max(0, Math.round(Number(v))) : d);
const iso = (v) => { const t = Date.parse(str(v)); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };

export class ExpectedStateError extends Error {
  constructor(code, message) { super(message); this.name = 'ExpectedStateError'; this.code = code; }
}
const refuse = (code, message) => { throw new ExpectedStateError(code, message); };

/** `2h`, `30m`, `7d`, an ISO time or '' → an ISO time or ''. A value that is neither is refused. */
export function untilOf(v, at = new Date().toISOString()) {
  const s = str(v);
  if (!s) return '';
  const m = /^(\d{1,5})\s*(m|h|d)$/i.exec(s);
  if (m) return new Date(Date.parse(at) + Number(m[1]) * { m: 60e3, h: 3600e3, d: 86400e3 }[m[2].toLowerCase()]).toISOString();
  return iso(s) || refuse('invalid', `until "${s}" is not a time (use 30m, 2h, 7d or an ISO time)`);
}

export function normEntry(e, at = '') {
  const o = obj(typeof e === 'string' ? { match: e } : e);
  return { match: str(o.match, 160), label: str(o.label, 160), why: str(o.why, WHY_MAX), by: str(o.by, 120), at: iso(o.at) || at, until: iso(o.until), protected: o.protected === true };
}

export function normStoreRef(s) {
  const o = obj(s);
  return { key: str(o.key, 200) || DEFAULT_STORE.key, where: str(o.where, 80) || DEFAULT_STORE.where, mode: str(o.mode, 40) || DEFAULT_STORE.mode, profile: str(o.profile, 80),
    expectedBuilds: int(o.expectedBuilds), tolerance: int(o.tolerance, DEFAULT_TOLERANCE), at: iso(o.at), by: str(o.by, 120), why: str(o.why, WHY_MAX) };
}

/** Any input → a well-formed document. Unknown top-level keys are kept (a newer writer's fields survive an older one). */
export function normState(doc, at = '') {
  const o = obj(doc);
  const out = { ...o, $axf: SCHEMA, version: VERSION, rev: int(o.rev), updatedAt: iso(o.updatedAt), updatedBy: str(o.updatedBy, 120), why: str(o.why, WHY_MAX) };
  for (const list of Object.values(KINDS)) {
    const seen = new Set();
    out[list] = (Array.isArray(o[list]) ? o[list] : []).map((e) => normEntry(e, at)).filter((e) => MATCH_RE.test(e.match) && !seen.has(e.match) && seen.add(e.match)).slice(0, ENTRIES_MAX);
  }
  out.store = normStoreRef(o.store);
  return out;
}

export function stateErrors(doc) {
  const errors = [];
  const o = obj(doc);
  if (o.$axf !== SCHEMA) errors.push(`$axf must be ${SCHEMA}`);
  for (const [kind, list] of Object.entries(KINDS)) {
    if (!Array.isArray(o[list])) { errors.push(`${list} must be a list`); continue; }
    o[list].forEach((e, i) => {
      if (!MATCH_RE.test(str(obj(e).match))) errors.push(`${list}[${i}].match is not a ${kind} name or pattern`);
      if (obj(e).until && !iso(obj(e).until)) errors.push(`${list}[${i}].until is not a time`);
    });
  }
  if (!obj(o.store).key) errors.push('store.key is missing');
  return errors;
}

/** An exact name, or a glob where `*` is any run of characters. */
export function matches(pattern, name) {
  const p = str(pattern, 160); const n = str(name, 400);
  if (!p || !n) return false;
  if (!p.includes('*')) return p === n;
  return new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(n);
}

export const expired = (entry, at = new Date().toISOString()) => Boolean(entry.until) && Date.parse(entry.until) <= Date.parse(at);

/** May this session / build run now? → { allowed, kind, name, entry, reason }. */
export function allowed(state, kind, name, at = new Date().toISOString()) {
  const list = KINDS[kind];
  if (!list) return { allowed: false, kind, name, entry: null, reason: `unknown kind "${kind}"` };
  const hits = normState(state)[list].filter((e) => matches(e.match, name));
  const entry = hits.find((e) => !expired(e, at)) ?? null;
  if (entry) return { allowed: true, kind, name, entry, reason: entry.why || entry.label || 'on the list' };
  return { allowed: false, kind, name, entry: null, reason: hits.length ? `its entry ${hits[0].match} ran out at ${hits[0].until}` : 'not on the expected-state list' };
}

/** Is an entry protected (never stopped, never taken off)? */
export const isProtected = (state, kind, name, at) => allowed(state, kind, name, at).entry?.protected === true;

/** The store's build count against the expected one → { ok, expected, actual, delta, tolerance }. */
export function storeCheck(state, actual) {
  const s = normState(state).store; const n = int(actual);
  const delta = n - s.expectedBuilds;
  return { ok: s.expectedBuilds === 0 || Math.abs(delta) <= s.tolerance, expected: s.expectedBuilds, actual: n, delta, tolerance: s.tolerance, key: s.key, where: s.where, profile: s.profile };
}

function itemsOf(change) {
  const c = obj(change);
  const raw = Array.isArray(c.items) && c.items.length ? c.items : [{ kind: c.kind, match: c.match, label: c.label, until: c.until }];
  const items = raw.map((i) => ({ kind: str(obj(i).kind, 40), match: str(obj(i).match, 160), label: str(obj(i).label ?? c.label, 160), until: str(obj(i).until ?? c.until, 40) }));
  for (const i of items) {
    if (!KINDS[i.kind]) refuse('invalid', `kind must be one of ${Object.keys(KINDS).join(', ')} (got "${i.kind}")`);
    if (!MATCH_RE.test(i.match)) refuse('invalid', `"${i.match}" is not a ${i.kind} name or pattern`);
    if (/^\*+$/.test(i.match)) refuse('invalid', 'a bare * would allow everything: name what may run');
  }
  return items;
}

/**
 * One change → { state, entry }. `change` = { op, why, by, source, session, build, said, … }:
 *   allow     { kind, match, label?, until? } or { items: [{ kind, match, label?, until? }] }     same match = replaced
 *   disallow  { kind, match } or { items }            protected entries are refused, an unknown match is refused
 *   store     { expectedBuilds?, tolerance?, key?, where?, mode?, profile? }
 *   replace   { sessions?, builds?, store? }          whole lists; protected entries always stay
 *   seed      { seed }  first document     ·     reset { seed }  back to the seed
 * Refusals throw ExpectedStateError (code invalid | protected | not_found | unchanged).
 */
export function apply(state, change, { at = new Date().toISOString() } = {}) {
  const c = obj(change);
  const op = str(c.op, 20);
  if (!OPS.includes(op)) refuse('invalid', `op must be one of ${OPS.join(', ')}`);
  const why = str(c.why, WHY_MAX); const by = str(c.by, 120);
  if (why.length < WHY_MIN) refuse('invalid', 'say why (--why "…"): every change to the expected state carries its reason');
  if (!by) refuse('invalid', 'say who (--by, or AXF_SESSION): every change to the expected state carries its sender');
  const prev = normState(state, at);
  const next = structuredClone(prev);
  const added = []; const removed = []; const gone = [];
  const stamp = (e) => ({ ...normEntry(e, at), why: str(obj(e).why, WHY_MAX) || why, by: str(obj(e).by, 120) || by, at: iso(obj(e).at) || at });

  if (op === 'seed' || op === 'reset') {
    const seed = normState(c.seed, at);
    if (op === 'seed' && prev.rev > 0) refuse('unchanged', 'the expected state already exists (reset puts the seed back)');
    for (const list of Object.values(KINDS)) {
      for (const e of prev[list]) if (!seed[list].some((s) => s.match === e.match)) removed.push({ kind: kindOf(list), match: e.match });
      for (const e of seed[list]) if (!prev[list].some((s) => s.match === e.match)) added.push({ kind: kindOf(list), match: e.match });
      next[list] = seed[list].map((e) => ({ ...stamp(e), protected: e.protected }));
    }
    next.store = { ...seed.store, at: seed.store.at || at, by: seed.store.by || by, why: seed.store.why || why };
  } else {
    for (const [kind, list] of Object.entries(KINDS)) { // expired entries leave with the next change
      next[list] = next[list].filter((e) => !expired(e, at) || (gone.push({ kind, match: e.match, until: e.until }), false));
    }
  }

  // build-id@1 (Brett, Nov 30 2026): the hand-kept allowed lists are gone. What may run is read from the builds store
  // (a build with an id that is not complete), so nothing is put on or taken off a list any more
  if (LIST_OPS.includes(op)) refuse('retired', LISTS_RETIRED);
  if (op === 'allow') {
    for (const i of itemsOf(c)) {
      const list = next[KINDS[i.kind]];
      const at0 = list.findIndex((e) => e.match === i.match);
      if (at0 >= 0 && list[at0].protected) refuse('protected', `${i.kind} ${i.match} is protected: it is always allowed and never changed by a command`);
      const entry = { match: i.match, label: i.label, why, by, at, until: untilOf(i.until, at), protected: false };
      if (at0 >= 0) list[at0] = entry; else list.push(entry);
      if (list.length > ENTRIES_MAX) refuse('invalid', `more than ${ENTRIES_MAX} ${KINDS[i.kind]}: take finished ones off first`);
      added.push({ kind: i.kind, match: i.match, ...(entry.until ? { until: entry.until } : {}) });
    }
  }
  if (op === 'disallow') {
    for (const i of itemsOf(c)) {
      const list = next[KINDS[i.kind]];
      const at0 = list.findIndex((e) => e.match === i.match);
      if (at0 < 0) { if (gone.some((g) => g.kind === i.kind && g.match === i.match)) continue; refuse('not_found', `${i.kind} ${i.match} is not on the list`); }
      if (list[at0].protected) refuse('protected', `${i.kind} ${i.match} is protected: no command takes it off`);
      list.splice(at0, 1);
      removed.push({ kind: i.kind, match: i.match });
    }
  }
  if (op === 'replace') {
    for (const [kind, list] of Object.entries(KINDS)) {
      if (!Array.isArray(c[list])) continue;
      const wanted = normState({ [list]: c[list] }, at)[list].map((e) => ({ ...stamp(e), until: e.until, protected: false }));
      const kept = next[list].filter((e) => e.protected);
      const fresh = wanted.filter((e) => !kept.some((k) => k.match === e.match));
      for (const e of next[list]) if (!e.protected && !fresh.some((f) => f.match === e.match)) removed.push({ kind, match: e.match });
      for (const e of fresh) if (!next[list].some((p) => p.match === e.match)) added.push({ kind, match: e.match });
      next[list] = [...kept, ...fresh.map((e) => next[list].find((p) => p.match === e.match) ?? e)]; // an entry that stays keeps its who, when and why
    }
  }
  let store = null;
  const storeIn = op === 'store' ? c : op === 'replace' && c.store ? obj(c.store) : null;
  if (storeIn) {
    const s = { ...next.store };
    if (storeIn.expectedBuilds !== undefined && storeIn.expectedBuilds !== '') {
      if (!Number.isFinite(Number(storeIn.expectedBuilds)) || Number(storeIn.expectedBuilds) < 0) refuse('invalid', 'expectedBuilds must be a count');
      s.expectedBuilds = int(storeIn.expectedBuilds);
    }
    if (storeIn.tolerance !== undefined && storeIn.tolerance !== '') {
      if (!Number.isFinite(Number(storeIn.tolerance)) || Number(storeIn.tolerance) < 0) refuse('invalid', 'tolerance must be a count');
      s.tolerance = int(storeIn.tolerance);
    }
    for (const k of ['key', 'where', 'mode', 'profile']) if (str(storeIn[k])) s[k] = str(storeIn[k], k === 'profile' ? 80 : 200);
    const same = ['key', 'where', 'mode', 'profile', 'expectedBuilds', 'tolerance'].every((k) => s[k] === next.store[k]);
    if (op === 'store' && same) refuse('unchanged', 'nothing to change: give --expected, --sync, --tolerance, --key, --where, --mode or --profile');
    if (!same) { store = { before: pickStore(next.store), after: pickStore(s) }; next.store = { ...s, at, by, why }; }
  }
  if (op === 'seed' || op === 'reset') store = { before: prev.rev ? pickStore(prev.store) : null, after: pickStore(next.store) };
  if (op === 'replace' && !added.length && !removed.length && !store) refuse('unchanged', 'the lists already say that');

  next.rev = prev.rev + 1; next.updatedAt = at; next.updatedBy = by; next.why = why;
  const entry = {
    $axf: CHANGE_FRAME, rev: next.rev, at, by, why, op,
    source: SOURCES.includes(str(c.source, 20)) ? str(c.source, 20) : str(c.source, 20) || 'cli',
    session: str(c.session, 160), build: str(c.build, 160), host: str(c.host, 120),
    said: str(c.said, SAID_MAX), added, removed, expired: gone, store,
    counts: Object.fromEntries(Object.values(KINDS).map((list) => [list, next[list].length])),
  };
  return { state: next, entry };
}

const kindOf = (list) => Object.keys(KINDS).find((k) => KINDS[k] === list);
const pickStore = (s) => ({ key: s.key, where: s.where, mode: s.mode, profile: s.profile || '', expectedBuilds: s.expectedBuilds, tolerance: s.tolerance });

/** One history line as a plain sentence (the CLI and the console page print the same words). */
export function describe(entry) {
  const e = obj(entry);
  const names = (l) => l.map((i) => `${i.kind} ${i.match}`).join(', ');
  const parts = [];
  if (e.added?.length) parts.push(`allowed ${names(e.added)}`);
  if (e.removed?.length) parts.push(`took off ${names(e.removed)}`);
  if (e.expired?.length) parts.push(`ran out: ${names(e.expired)}`);
  if (e.store?.after) parts.push(`store ${e.store.after.where}:${e.store.after.key}${e.store.after.profile ? ` (build store ${e.store.after.profile})` : ''} expects ${e.store.after.expectedBuilds} builds (±${e.store.after.tolerance})`);
  return `rev ${e.rev} · ${e.at} · ${e.by} · ${e.op}: ${parts.join('; ') || 'no list change'} · why: ${e.why}`;
}

/** The document for people: what may run now, expired entries left out. */
export function summary(state, at = new Date().toISOString()) {
  const s = normState(state);
  const live = (list) => s[list].filter((e) => !expired(e, at));
  return { $axf: 'expected-state-summary@1', rev: s.rev, updatedAt: s.updatedAt, updatedBy: s.updatedBy, why: s.why,
    sessions: live('sessions').map((e) => e.match), builds: live('builds').map((e) => e.match),
    protected: Object.entries(KINDS).flatMap(([kind, list]) => s[list].filter((e) => e.protected).map((e) => `${kind} ${e.match}`)),
    store: pickStore(s.store) };
}
