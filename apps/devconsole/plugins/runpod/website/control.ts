/**
 * Take over and Give back (runpod-website-lock@1): who has the Website's window, Brett or Claude.
 *
 * Brett: "while Brett has it, Claude does nothing." One lock per person, kept on the server: a row of the plugin's own
 * table on axHub (`website-lock`, row `lock-<person>`), so a Take over on the phone stops a Claude that runs
 * anywhere else for the same person. Nothing is kept in the browser.
 *
 *   const control = createWindowControl({ table: ctx.table(WINDOW_LOCK_TABLE.id), person });
 *   useWindowControl(control);                      // the app's one control (what `whoHasTheWindow` reads)
 *   await whoHasTheWindow()                         // { holder: 'brett' | 'claude', why, says, since }
 *   await claudeMayAct()                            // { ok: true } or { ok: false, code: 'taken_over', said }
 *   control.takeOver()                              // Claude stops at once, also in the middle of an action
 *   await control.giveBack()                        // Claude may act again
 *   await control.act(async (turn) => { ...; if (!turn.still()) return; ... })   // every Claude action runs in one
 *   control.atField({ name, brettOnly: 'password' })   // password, sign-in code, card number, key: the window goes to Brett
 *
 * Every Claude action on the website checks it first (`claudeMayAct`, or `act`, which checks it, then keeps checking:
 * a Take over while the action is on its way aborts the action's `signal` and makes `still()` false at once, before
 * the lock is even written). The window goes to Brett by itself at a secret field (the page reader's `brettOnly`, or
 * a field that looks like one) and while the site asks for a person; Claude goes on only when Brett says so (Give
 * back). A lock that cannot be read counts as Brett's: when it is not known who has the window, Claude waits.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

export const WINDOW_LOCK_SCHEMA = 'runpod-website-lock@1';
/** The table the lock is a row of (the plugin's `plugin.json` names it with its other tables). */
export const WINDOW_LOCK_TABLE = Object.freeze({ id: 'website-lock', label: 'Website: who has the window, Brett or Claude (one row per person)' });

export type Holder = 'brett' | 'claude';
/** Why the window is Brett's. */
export type LockWhy = 'took_over' | 'secret_field' | 'human_check' | 'unknown';
/** The fields that are Brett's only (the page reader's kinds, services/runpod-browser/page-reader.ts). */
export type SecretKind = 'password' | 'one-time code' | 'card number' | 'card expiry' | 'security code' | 'key or secret';
export const SECRET_KINDS: readonly SecretKind[] = Object.freeze(['password', 'one-time code', 'card number', 'card expiry', 'security code', 'key or secret']);

export interface WindowLock {
  $axf: typeof WINDOW_LOCK_SCHEMA;
  person: string;
  holder: Holder;
  why: LockWhy | null;
  /** the secret field it went to Brett at */
  field?: { name: string; kind: SecretKind } | null;
  /** when it changed hands (ms) */
  since: number;
  /** goes up each time Brett takes the window: an action Claude started before it is void */
  turn: number;
  /** goes up on every change: the newer row wins; on a tie, Brett's */
  v: number;
}

export interface WhoHas { holder: Holder; why: LockWhy | null; says: string; since: number; field?: { name: string; kind: SecretKind } | null }
export type MayAct = { ok: true; said: string } | { ok: false; code: 'taken_over' | 'no_control'; said: string; why?: LockWhy | null };

/** The lock's store: the plugin's table on axHub (`ctx.table(...)`), or anything with the same two calls. */
export interface LockTable { get(row: string): Promise<unknown>; put(row: string, data: unknown): Promise<void> }

/** One Claude action, while it runs: `still()` is false the moment Brett takes over; `signal` aborts then too. */
export interface Turn { readonly still: () => boolean; readonly signal: AbortSignal | null; readonly refused: () => MayAct }

export interface WindowControl {
  readonly person: string;
  /** who has it, read from the server (the local answer when the server cannot be read, or Brett's when none is known) */
  who(): Promise<WhoHas>;
  /** who has it as this copy knows it, at once (no read) */
  now(): WhoHas;
  /** asks the server; every Claude action asks this first */
  claudeMayAct(): Promise<MayAct>;
  /** Brett takes the window: Claude stops at once, also in the middle of an action; written to the server after */
  takeOver(why?: LockWhy, field?: { name: string; kind: SecretKind } | null): { ok: true; said: string; saved: Promise<boolean> };
  /** Brett says Claude may go on */
  giveBack(): Promise<{ ok: boolean; said: string; code?: string }>;
  /** a Claude action, checked first and all the way through; answers the refusal when Brett has the window */
  act<T>(fn: (turn: Turn) => Promise<T>): Promise<{ ok: true; value: T } | (MayAct & { ok: false })>;
  /** Claude is about to use this field: a secret one hands the window to Brett (answers the refusal), else null */
  atField(field: FieldLike | null | undefined): MayAct | null;
  /** the site asks for a person (the browser service's `needs_brett`) */
  humanCheck(says?: string): void;
  /** told on every change of hands */
  onChange(fn: (w: WhoHas) => void): () => void;
  /** reads the server again (another device took or gave it) */
  refresh(): Promise<WhoHas>;
}

/** What Claude is about to type into or press, as the page reader (services/runpod-browser/page-reader.ts) or the page says it. */
export interface FieldLike { name?: string; brettOnly?: string; fieldType?: string; autocomplete?: string; label?: string }

const SECRET_WORDS: Array<[RegExp, SecretKind]> = [
  [/\b(?:password|passcode|passwd|pass phrase|passphrase)\b/i, 'password'],
  [/\b(?:one[- ]time|otp|2fa|two[- ]factor|verification code|sign[- ]in code|security code sent|authenticat(?:or|ion) code|mfa)\b/i, 'one-time code'],
  [/\b(?:card number|credit card|debit card|cc[- ]?number|card no)\b/i, 'card number'],
  [/\b(?:expiry|expiration|exp(?:iry)? date|mm ?\/ ?yy)\b/i, 'card expiry'],
  [/\b(?:cvc|cvv|csc|security code)\b/i, 'security code'],
  [/\b(?:api[- ]?key|secret|access token|private key|token)\b/i, 'key or secret'],
];
const AUTOCOMPLETE: Record<string, SecretKind> = {
  'current-password': 'password', 'new-password': 'password', 'one-time-code': 'one-time code',
  'cc-number': 'card number', 'cc-exp': 'card expiry', 'cc-exp-month': 'card expiry', 'cc-exp-year': 'card expiry', 'cc-csc': 'security code',
};

/**
 * Whether a field is Brett's only, and what kind: the page reader's mark first, then the field's type and
 * `autocomplete`, then its name or label. Pure.
 */
export function secretFieldKind(f: FieldLike | null | undefined): SecretKind | null {
  if (!f || typeof f !== 'object') return null;
  if (typeof f.brettOnly === 'string' && (SECRET_KINDS as readonly string[]).includes(f.brettOnly)) return f.brettOnly as SecretKind;
  if (typeof f.brettOnly === 'string' && f.brettOnly) return 'key or secret';
  if (String(f.fieldType ?? '').toLowerCase() === 'password') return 'password';
  const ac = String(f.autocomplete ?? '').toLowerCase().split(/\s+/).find((t) => AUTOCOMPLETE[t]);
  if (ac) return AUTOCOMPLETE[ac]!;
  const words = `${f.name ?? ''} ${f.label ?? ''}`.replace(/[_-]+/g, ' ');
  for (const [re, kind] of SECRET_WORDS) if (re.test(words)) return kind;
  return null;
}

const FIELD_WORDS: Record<SecretKind, string> = {
  password: 'a password', 'one-time code': 'a sign-in code', 'card number': 'a card number', 'card expiry': 'a card\'s expiry date',
  'security code': 'a card\'s security code', 'key or secret': 'a key',
};

/** What the window's holder means, in plain words. Pure. */
export function saysWho(w: Pick<WhoHas, 'holder' | 'why' | 'field'>): string {
  if (w.holder === 'claude') return 'Claude may use the website when asked.';
  switch (w.why) {
    case 'secret_field': return `The site wants ${w.field ? FIELD_WORDS[w.field.kind] : 'a secret'}, so the window is yours. Claude waits until you give it back.`;
    case 'human_check': return 'The site is asking for a person, so the window is yours. Claude waits until you give it back.';
    case 'unknown': return 'It is not known who has the window, so Claude waits.';
    default: return 'You have the window. Claude does nothing until you give it back.';
  }
}

const rowOf = (person: string) => `lock-${String(person || 'owner').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 100)}`;

/** A row read back from the table, or null when it is not a lock (written by something else, or cut off). */
export function readLock(raw: unknown, person: string): WindowLock | null {
  const r = raw as Rec;
  if (!r || typeof r !== 'object' || r.$axf !== WINDOW_LOCK_SCHEMA) return null;
  if (r.holder !== 'brett' && r.holder !== 'claude') return null;
  if (String(r.person ?? '') !== person) return null;
  const why = ['took_over', 'secret_field', 'human_check', 'unknown'].includes(r.why) ? (r.why as LockWhy) : null;
  const field = r.field && typeof r.field.name === 'string' && (SECRET_KINDS as readonly string[]).includes(r.field.kind) ? { name: String(r.field.name).slice(0, 120), kind: r.field.kind as SecretKind } : null;
  return { $axf: WINDOW_LOCK_SCHEMA, person, holder: r.holder, why: r.holder === 'brett' ? why ?? 'took_over' : null, field, since: Number(r.since) || 0, turn: Math.max(0, Math.floor(Number(r.turn) || 0)), v: Math.max(0, Math.floor(Number(r.v) || 0)) };
}

/** A lock kept in memory only (tests, and the app before it has its table: a reload forgets it). */
export function memoryLockTable(): LockTable & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  return { rows, get: async (row) => (rows.has(row) ? JSON.parse(JSON.stringify(rows.get(row))) : null), put: async (row, data) => { rows.set(row, JSON.parse(JSON.stringify(data))); } };
}

export function createWindowControl(o: { table: LockTable; person: string; now?: () => number; log?: (line: string) => void }): WindowControl {
  const person = String(o.person || 'owner');
  const row = rowOf(person);
  const clock = o.now ?? Date.now;
  const log = (l: string) => { try { o.log?.(l); } catch { /* never stops a press */ } };
  let lock: WindowLock = { $axf: WINDOW_LOCK_SCHEMA, person, holder: 'claude', why: null, field: null, since: 0, turn: 0, v: 0 };
  let known = false;
  const live = new Set<AbortController>();
  const listeners = new Set<(w: WhoHas) => void>();

  const view = (l: WindowLock): WhoHas => ({ holder: l.holder, why: l.why, says: saysWho(l), since: l.since, field: l.field ?? null });
  const tell = () => { const w = view(lock); for (const f of [...listeners]) { try { f(w); } catch { /* a listener never stops the lock */ } } };
  const abortAll = () => { for (const a of [...live]) { try { a.abort(); } catch { /* gone */ } } live.clear(); };
  const refusal = (): MayAct & { ok: false } => ({ ok: false, code: 'taken_over', why: lock.why, said: lock.why === 'took_over' || !lock.why ? 'Brett has the window, so Claude does nothing.' : saysWho(lock) });

  /** a version above this copy's and the server's: the newest change wins, whichever device made it */
  const nextV = () => Math.max(lock.v + 1, Math.floor(clock()));
  async function save(): Promise<boolean> {
    try {
      // above what the server holds now, so this change is the newest everywhere
      let cur: WindowLock | null = null;
      try { cur = readLock(await o.table.get(row), person); } catch { /* written anyway */ }
      if (cur && cur.v >= lock.v) lock = { ...lock, v: cur.v + 1, turn: Math.max(lock.turn, cur.turn) };
      await o.table.put(row, lock);
      return true;
    } catch { log('the website lock could not be written'); return false; }
  }
  async function read(): Promise<'read' | 'none' | 'failed'> {
    let raw: unknown;
    try { raw = await o.table.get(row); } catch { return 'failed'; }
    const l = readLock(raw, person);
    if (!l) return raw == null ? 'none' : 'failed';
    // ours is newer (written a moment ago, or on its way): it stands; on a tie, Brett's stands
    if (known && (l.v < lock.v || (l.v === lock.v && lock.holder === 'brett'))) return 'read';
    const changed = l.holder !== lock.holder || l.why !== lock.why;
    if (l.holder === 'brett' || l.turn !== lock.turn) abortAll();
    lock = { ...l, turn: Math.max(l.turn, lock.turn + (l.holder === 'brett' && lock.holder === 'claude' ? 1 : 0)) };
    known = true;
    if (changed) tell();
    return 'read';
  }

  function toBrett(why: LockWhy, field: { name: string; kind: SecretKind } | null = null): Promise<boolean> {
    const had = lock.holder;
    lock = { ...lock, holder: 'brett', why, field, since: clock(), turn: lock.turn + 1, v: nextV() };
    known = true;
    abortAll();
    if (had !== 'brett' || why !== 'took_over') log(why === 'took_over' ? 'Brett took the website window' : `the website window went to Brett (${why})`);
    tell();
    return save();
  }

  const c: WindowControl = {
    person,
    async who() { const r = await read(); if (r === 'failed' && !known) return view({ ...lock, holder: 'brett', why: 'unknown' }); return view(lock); },
    now: () => view(lock),
    async claudeMayAct() {
      const r = await read();
      if (r === 'failed' && !known) return { ok: false, code: 'taken_over', why: 'unknown', said: saysWho({ holder: 'brett', why: 'unknown' }) };
      if (lock.holder === 'brett') return refusal();
      return { ok: true, said: 'Claude may act.' };
    },
    takeOver(why = 'took_over', field = null) {
      const saved = toBrett(why, field);
      return { ok: true, said: why === 'took_over' ? 'The window is yours. Claude stopped.' : saysWho(lock), saved };
    },
    async giveBack() {
      const r = await read();
      if (lock.holder === 'claude' && known && r !== 'failed') return { ok: true, said: 'Claude already may use the website.' };
      const before = lock;
      const was = known;
      lock = { ...lock, holder: 'claude', why: null, field: null, since: clock(), v: nextV() };
      const ok = await save();
      // not saved: Claude still waits (the window stays Brett's here and everywhere)
      if (!ok) { lock = before.holder === 'brett' || !was ? { ...before, holder: 'brett', why: before.why ?? 'unknown' } : before; known = was; tell(); return { ok: false, code: 'not_saved', said: 'It could not be saved on axHub, so Claude still waits. Try Give back again.' }; }
      known = true;
      log('Brett gave the website window back to Claude');
      tell();
      return { ok: true, said: 'Given back. Claude may use the website again.' };
    },
    async act(fn) {
      const may = await c.claudeMayAct();
      if (!may.ok) return may;
      const turn = lock.turn;
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      if (ac) live.add(ac);
      const t: Turn = { still: () => lock.holder === 'claude' && lock.turn === turn && !ac?.signal.aborted, signal: ac?.signal ?? null, refused: () => refusal() };
      try {
        const value = await fn(t);
        if (!t.still()) return refusal();
        return { ok: true, value };
      } catch (e) {
        if (!t.still()) return refusal();
        throw e;
      } finally { if (ac) live.delete(ac); }
    },
    atField(field) {
      const kind = secretFieldKind(field);
      if (!kind) return null;
      void toBrett('secret_field', { name: String(field?.name ?? field?.label ?? 'a field').slice(0, 120), kind });
      return refusal();
    },
    humanCheck() { if (lock.holder !== 'brett' || lock.why !== 'human_check') void toBrett('human_check'); },
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    async refresh() { await read(); return view(lock); },
  };
  return c;
}

/* ------------------------------------------------------------------ the app's one control */

let shared: WindowControl | null = null;
/** The app's control (set by the app when it has the plugin's table and knows who is signed in). */
export const useWindowControl = (c: WindowControl | null): void => { shared = c; };
export const currentWindowControl = (): WindowControl | null => shared;

/** Who has the window: Brett or Claude. With no control set up, nobody has let Claude: Brett's. */
export async function whoHasTheWindow(c: WindowControl | null = shared): Promise<WhoHas> {
  if (!c) return { holder: 'brett', why: 'unknown', says: 'The website\'s lock is not set up here, so Claude waits.', since: 0, field: null };
  return c.who();
}

/** Claude may act on the website: every Claude action asks this first. With no control set up, no. */
export async function claudeMayAct(c: WindowControl | null = shared): Promise<MayAct> {
  if (!c) return { ok: false, code: 'no_control', said: 'The website\'s lock is not set up here, so Claude does not act.' };
  return c.claudeMayAct();
}
