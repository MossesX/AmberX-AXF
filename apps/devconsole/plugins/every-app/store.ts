/**
 * The Every App list: what every app and every plugin gets, in Brett's own words (Brett, Dec 31 2026, voice: "I need a
 * way to define things that every app needs. It doesn't have to be code defined because AI is gonna read it when it
 * builds the apps. Just in English."). It is not the rules (those are rules and gates, the Rules app); it is a plain
 * list a build reads.
 *
 * Where it lives. Each line is one row of the plugin's own `lines` table, and every version of a line is one row of its
 * `history` table: rows on axHub's Postgres (amberx-plugin@1 tables, `plugins/every-app`). Nothing is kept anywhere
 * else: no file, no browser storage, nothing in memory that is not on screen.
 *
 * A line:
 *   name     what it is called ("Text always wraps")
 *   text     what it is, in plain English
 *   for      both (every app and every plugin), apps, plugins, or picked (only the apps and plugins in `picked`)
 *   on       a line that is off stays in the list and no build gets it
 *   group    a heading it sits under ("Window", "Look")
 *   order    its place in the list
 *
 * Deleting a line marks it deleted (who, when) and it leaves the list; Undo brings the last one back. Every change is a
 * new version, so what a line said before can be read and put back.
 *
 * For builds: `linesFor(table, target)` answers the lines that fit one app or plugin (on, and for every app, every
 * plugin, both, or that picked one) as they are in the store at that moment, and throws `EveryAppStoreError` when the
 * store cannot be read. A build that gets the error waits and says so: it never goes on without the list.
 *
 * Imports nothing but the contract's types.
 */
import type { PluginTable } from '../../../../framework/core/amberx-plugin-contract';

export const PLUGIN = 'every-app';
export const LINE_FRAME = 'every-app-line@1';
export const VERSION_FRAME = 'every-app-version@1';
/** The plugin's tables (its manifest names the same). */
export const TABLES = Object.freeze({ lines: 'lines', history: 'history', checks: 'checks', meta: 'meta' });

/** Who a line is for. */
export const FOR = Object.freeze(['both', 'apps', 'plugins', 'picked'] as const);
export type LineFor = (typeof FOR)[number];
export const FOR_WORDS: Readonly<Record<LineFor, string>> = Object.freeze({
  both: 'Every app and plugin', apps: 'Every app', plugins: 'Every plugin', picked: 'Picked ones',
});
export const LIMITS = Object.freeze({ name: 200, text: 4000, group: 60, picked: 50, lines: 500, id: 60 });
export const DEFAULT_GROUP = 'General';

export interface Line {
  $axf: typeof LINE_FRAME;
  id: string;
  name: string;
  text: string;
  for: LineFor;
  /** the ids of the apps and plugins a `picked` line is for */
  picked: string[];
  on: boolean;
  group: string;
  order: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  by: string;
  deletedAt?: string;
  deletedBy?: string;
}
/** What a version keeps: the line as it was. */
export type LineSnap = Pick<Line, 'name' | 'text' | 'for' | 'picked' | 'on' | 'group' | 'order'>;
export const VERSION_ACTIONS = Object.freeze(['added', 'changed', 'moved', 'grouped', 'on', 'off', 'deleted', 'restored', 'reverted', 'started'] as const);
export type VersionAction = (typeof VERSION_ACTIONS)[number];
export interface Version { $axf: typeof VERSION_FRAME; line: string; v: number; at: string; by: string; action: VersionAction; snap: LineSnap }

/** What a build hands in: the app or plugin it is building. */
export interface Target { kind: 'app' | 'plugin'; id: string }
/** A line as a build reads it. */
export interface BuildLine { id: string; name: string; text: string; for: LineFor; group: string }

/** The store could not be read: a build that gets this waits and says so. */
export class EveryAppStoreError extends Error {
  readonly code = 'store_unreadable';
  constructor(why: string) {
    super(`The Every App list could not be read (${why}). A build waits until it can be read and says so; it never goes on without it.`);
    this.name = 'EveryAppStoreError';
  }
}

/** What a build asks for: only reading. */
export type LinesReader = Pick<PluginTable, 'rows' | 'get'>;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const clean = (v: unknown, cap: number): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, cap);
/** Plain text that keeps its line breaks (what a line is may have several sentences on lines of their own). */
const cleanText = (v: unknown, cap: number): string => (typeof v === 'string' ? v : '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, cap);
const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ROW_RE = /^[A-Za-z0-9_-]+$/;
export const slug = (v: string): string => v.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, LIMITS.id - 2).replace(/-+$/, '') || 'line';
/** A name as a person would write it: the first letter big. */
export const named = (v: unknown): string => { const t = clean(v, LIMITS.name); return t ? t[0]!.toUpperCase() + t.slice(1) : ''; };

export const forOf = (v: unknown): LineFor | null => {
  const t = clean(v, 40).toLowerCase();
  if ((FOR as readonly string[]).includes(t)) return t as LineFor;
  if (/^(every )?(app|apps)( only)?$|^only apps$/.test(t)) return 'apps';
  if (/^(every )?(plugin|plugins)( only)?$|^only plugins$/.test(t)) return 'plugins';
  if (/^(every(thing| app and (every )?plugin)?|all|apps and plugins|both)$/.test(t)) return 'both';
  if (/^(picked|picked ones|some|only some)$/.test(t)) return 'picked';
  return null;
};

/** A line read from a row, or null when the row is not one. */
export function lineOf(raw: unknown): Line | null {
  if (!isObj(raw) || raw.$axf !== LINE_FRAME || typeof raw.id !== 'string' || !ROW_RE.test(raw.id)) return null;
  const name = clean(raw.name, LIMITS.name);
  const f = forOf(raw.for);
  if (!name || !f) return null;
  const picked = Array.isArray(raw.picked) ? [...new Set(raw.picked.map((p) => clean(p, 80).toLowerCase()).filter((p) => ID_RE.test(p)))].slice(0, LIMITS.picked) : [];
  return {
    $axf: LINE_FRAME, id: raw.id, name, text: cleanText(raw.text, LIMITS.text), for: f, picked, on: raw.on !== false,
    group: clean(raw.group, LIMITS.group) || DEFAULT_GROUP, order: Number.isFinite(raw.order) ? Number(raw.order) : 0,
    version: Number.isInteger(raw.version) && Number(raw.version) > 0 ? Number(raw.version) : 1,
    createdAt: clean(raw.createdAt, 40), updatedAt: clean(raw.updatedAt, 40), by: clean(raw.by, 80),
    ...(typeof raw.deletedAt === 'string' && raw.deletedAt ? { deletedAt: raw.deletedAt, deletedBy: clean(raw.deletedBy, 80) } : {}),
  };
}

const snapOf = (l: Line): LineSnap => ({ name: l.name, text: l.text, for: l.for, picked: [...l.picked], on: l.on, group: l.group, order: l.order });
const byOrder = (a: Line, b: Line) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** Whether a line fits one app or plugin. */
export function fits(l: Line, t: Target): boolean {
  if (!l.on || l.deletedAt) return false;
  if (l.for === 'both') return true;
  if (l.for === 'apps') return t.kind === 'app';
  if (l.for === 'plugins') return t.kind === 'plugin';
  return l.picked.includes(t.id);
}

/**
 * For builds: the lines that fit one app or plugin, as they are in the store right now, in the list's order. Throws
 * `EveryAppStoreError` when the store cannot be read, a row cannot be read, or a row is not a line: a build never goes
 * on with part of the list.
 */
export async function linesFor(table: LinesReader, target: Target): Promise<BuildLine[]> {
  if (!isObj(target) || (target.kind !== 'app' && target.kind !== 'plugin') || !ID_RE.test(String(target.id))) {
    throw new Error('linesFor needs the app or plugin being built: { kind: "app" | "plugin", id }.');
  }
  if (!table || typeof table.rows !== 'function' || typeof table.get !== 'function') throw new EveryAppStoreError('no store was handed in');
  let ids: unknown;
  try { ids = await table.rows(); } catch (e) { throw new EveryAppStoreError(clean((e as Error)?.message, 300) || 'the store did not answer'); }
  if (!Array.isArray(ids)) throw new EveryAppStoreError('the store answered something that is not a list of rows');
  const lines: Line[] = [];
  for (const id of ids) {
    let raw: unknown;
    try { raw = await table.get(String(id)); } catch (e) { throw new EveryAppStoreError(`row ${String(id)}: ${clean((e as Error)?.message, 300) || 'it did not answer'}`); }
    if (raw === null || raw === undefined) continue; // deleted between the listing and the read
    const l = lineOf(raw);
    if (!l) throw new EveryAppStoreError(`row ${String(id)} is not a line of the list`);
    lines.push(l);
  }
  return lines.filter((l) => fits(l, { kind: target.kind, id: String(target.id) })).sort(byOrder)
    .map((l) => ({ id: l.id, name: l.name, text: l.text, for: l.for, group: l.group }));
}

/* ------------------------------------------------------------------ the starting lines */

/** What is true after the build that made this list (Brett edits from there). */
export const STARTING_LINES: ReadonlyArray<{ id: string; name: string; text: string; group: string }> = Object.freeze([
  { id: 'l-floating-window', group: 'Window', name: 'Opens in a floating window that goes full screen',
    text: 'It opens in a floating window of its own on the desktop. The window can be moved, sized and made full screen, and back. It draws no window frame of its own: the framework\'s window library draws it.' },
  { id: 'l-banner-title-bar', group: 'Window', name: 'The banner title bar, with its own live information in it',
    text: 'Its window has the framework\'s banner title bar. The app or plugin says what goes in each slot (its logo and name, a title that changes, counts, badges, progress) and keeps those values live while the window is open.' },
  { id: 'l-settings-style', group: 'Settings', name: 'Settings in one of the seven styles',
    text: 'Its settings page is made by the framework from its settings list, in one of the seven settings styles, with the Settings style drop-down on the page, sections that fold, and search. There are no levels. It never draws a settings screen of its own.' },
  { id: 'l-shared-toolbar', group: 'Tools', name: 'Its tools in the shared toolbar, placed by the skin',
    text: 'Its tools (add, search, filter and the like) are in the one shared toolbar, in groups. The skin decides where the bar sits and whether it shows icons, names or both. No loose buttons above its list; what does not fit goes into More.' },
  { id: 'l-drawn-from-skin', group: 'Look', name: 'Everything drawn from the skin',
    text: 'Every colour, size, font, spacing, corner and icon comes from the skin in force, in light and in dark. Nothing is hard-coded, so changing the skin changes it with no code edits.' },
  { id: 'l-voice-and-axhub', group: 'Voice', name: 'Every action by voice and through axHub',
    text: 'Every button, menu item, row action and setting is a registered command with words to say it, so it works by voice from the phone, by REST and through axHub, not only by tapping.' },
  { id: 'l-works-on-phone', group: 'Phone', name: 'Works on the phone',
    text: 'It works on Brett\'s phone as well as on a computer: laid out for a narrow screen, nothing runs off the side, and everything can be tapped with a finger.' },
  { id: 'l-text-wraps', group: 'Look', name: 'Text always wraps',
    text: 'Every text box and text field wraps its words onto the next line, so a long name never runs off the side. It uses the framework\'s shared text field, never a one-line field of its own.' },
  { id: 'l-edit-mode', group: 'Look', name: 'Every piece of the screen can be changed in edit mode',
    text: 'In edit mode every piece of its screen (each tab, toolbar, panel, list and field) can be picked and changed, because every piece has an id of its own. A piece that must stay as it is is named in its manifest under "edit": { "fixed": [{ "piece": "<id>", "reason": "<why>" }] }, with the reason in plain words.' },
]);
export const STARTED_BY = 'The first build of Every App';

/* ------------------------------------------------------------------ the store the plugin works on */

export interface LineInput { name?: unknown; text?: unknown; for?: unknown; picked?: unknown; on?: unknown; group?: unknown }
export type Fail = (code: string, message: string) => Error;
const failOf: Fail = (code, message) => Object.assign(new Error(message), { code });

export function createLineStore(o: { lines: PluginTable; history: PluginTable; meta: PluginTable; now?: () => Date; fail?: Fail }) {
  const now = () => (o.now ? o.now() : new Date()).toISOString();
  const fail = o.fail ?? failOf;

  /** Every line there is, the deleted ones too. A row that is not a line is left out here (the builds' read refuses it). */
  async function everything(): Promise<Line[]> {
    const out: Line[] = [];
    for (const id of await o.lines.rows()) { const l = lineOf(await o.lines.get(id)); if (l) out.push(l); }
    return out.sort(byOrder);
  }
  const list = async (): Promise<Line[]> => (await everything()).filter((l) => !l.deletedAt);

  async function record(l: Line, action: VersionAction, by: string): Promise<void> {
    const v: Version = { $axf: VERSION_FRAME, line: l.id, v: l.version, at: l.updatedAt, by, action, snap: snapOf(l) };
    await o.history.put(`${l.id}_v${l.version}`, v);
  }
  async function save(l: Line, action: VersionAction, by: string, bump = true): Promise<Line> {
    const next: Line = { ...l, ...(bump ? { version: l.version + 1 } : {}), updatedAt: now(), by };
    await o.lines.put(next.id, next);
    await record(next, action, by);
    return next;
  }

  /** The line some words name: its id, its number in the list ("3", "line 3"), its name, or words of its name. */
  async function find(words: unknown, among?: Line[]): Promise<Line> {
    const all = among ?? await list();
    const w = clean(words, LIMITS.name).toLowerCase().replace(/^(the )?line\s+/, '').replace(/^["“']|["”']$/g, '');
    if (!w) throw fail('invalid', 'Say which line: its name or its number.');
    const n = /^\d+$/.test(w) ? Number(w) : NaN;
    const hit = all.find((l) => l.id === w)
      ?? (Number.isInteger(n) && n >= 1 && n <= all.length ? all[n - 1] : undefined)
      ?? all.find((l) => l.name.toLowerCase() === w)
      ?? all.find((l) => l.name.toLowerCase().replace(/[^a-z0-9 ]/g, '').includes(w.replace(/[^a-z0-9 ]/g, '')));
    if (!hit) throw fail('not_available', `There is no line called "${clean(words, 80)}". The list has ${all.length}.`);
    return hit;
  }

  /** Put the list in the order given, numbering it 1, 2, 3; only rows whose place changed are written. */
  async function renumber(ordered: Line[], by: string, moved?: string): Promise<Line[]> {
    const out: Line[] = [];
    for (let i = 0; i < ordered.length; i++) {
      const l = ordered[i]!;
      if (l.order === i + 1) { out.push(l); continue; }
      const next = { ...l, order: i + 1 };
      if (l.id === moved) out.push(await save(next, 'moved', by));
      else { await o.lines.put(next.id, next); out.push(next); }
    }
    return out;
  }

  function inputOf(i: LineInput, base: LineSnap): LineSnap {
    const f = i.for === undefined ? base.for : forOf(i.for);
    if (!f) throw fail('invalid', `Who is it for? ${FOR.map((k) => FOR_WORDS[k].toLowerCase()).join(', ')}.`);
    const picked = i.picked === undefined ? base.picked
      : (Array.isArray(i.picked) ? i.picked : String(i.picked).split(/[,\n]| and /)).map((p) => slug(clean(p, 80))).filter((p) => ID_RE.test(p) && p !== 'line');
    const snap: LineSnap = {
      name: i.name === undefined ? base.name : named(i.name),
      text: i.text === undefined ? base.text : cleanText(i.text, LIMITS.text),
      for: f, picked: [...new Set(picked)].slice(0, LIMITS.picked), on: i.on === undefined ? base.on : i.on !== false,
      group: i.group === undefined ? base.group : (clean(i.group, LIMITS.group) || DEFAULT_GROUP), order: base.order,
    };
    if (!snap.name) throw fail('invalid', 'A line needs a name: what every app gets.');
    if (snap.for === 'picked' && !snap.picked.length) throw fail('invalid', 'A line for picked ones needs the apps or plugins it is for.');
    if (snap.for !== 'picked') snap.picked = [];
    return snap;
  }

  /** What a line said before: every version, newest first. */
  async function history(words: unknown): Promise<{ line: Line; versions: Version[] }> {
    const l = await find(words, await list());
    const versions: Version[] = [];
    for (const id of await o.history.rows()) {
      if (!id.startsWith(`${l.id}_v`)) continue;
      const v = await o.history.get(id);
      if (isObj(v) && v.$axf === VERSION_FRAME && v.line === l.id) versions.push(v as unknown as Version);
    }
    return { line: l, versions: versions.sort((a, b) => b.v - a.v) };
  }

  return {
    everything, list, find,

    /** The starting lines, once: a list Brett emptied stays empty. */
    async seed(): Promise<{ seeded: boolean }> {
      if (await o.meta.get('seeded')) return { seeded: false };
      const have = new Set(await o.lines.rows());
      let order = (await list()).length;
      for (const s of STARTING_LINES) {
        if (have.has(s.id)) continue;
        const at = now();
        const l: Line = { $axf: LINE_FRAME, id: s.id, name: s.name, text: s.text, for: 'both', picked: [], on: true, group: s.group, order: ++order, version: 1, createdAt: at, updatedAt: at, by: STARTED_BY };
        await o.lines.put(l.id, l);
        await record(l, 'started', STARTED_BY);
      }
      await o.meta.put('seeded', { $axf: 'every-app-meta@1', at: now(), lines: STARTING_LINES.length });
      return { seeded: true };
    },

    async add(i: LineInput, by: string): Promise<Line> {
      const all = await everything();
      if (all.filter((l) => !l.deletedAt).length >= LIMITS.lines) throw fail('invalid', `The list holds ${LIMITS.lines} lines at most.`);
      const snap = inputOf(i, { name: '', text: '', for: 'both', picked: [], on: true, group: DEFAULT_GROUP, order: 0 });
      const same = all.find((l) => !l.deletedAt && l.name.toLowerCase() === snap.name.toLowerCase());
      if (same) throw fail('invalid', `There is a line called "${same.name}" already. Change that one instead.`);
      const ids = new Set(all.map((l) => l.id));
      const base = `l-${slug(snap.name)}`;
      let id = base;
      for (let n = 2; ids.has(id); n++) id = `${base.slice(0, LIMITS.id - 4)}-${n}`;
      const at = now();
      const l: Line = { $axf: LINE_FRAME, id, ...snap, text: snap.text || `${snap.for === 'plugins' ? 'Every plugin' : snap.for === 'apps' ? 'Every app' : 'Every app and every plugin'} gets this: ${snap.name.charAt(0).toLowerCase()}${snap.name.slice(1)}.`, order: all.filter((x) => !x.deletedAt).length + 1, version: 1, createdAt: at, updatedAt: at, by };
      await o.lines.put(l.id, l);
      await record(l, 'added', by);
      return l;
    },

    async change(words: unknown, i: LineInput, by: string): Promise<{ line: Line; changed: string[] }> {
      const l = await find(words);
      const snap = inputOf(i, snapOf(l));
      const changed = (['name', 'text', 'for', 'picked', 'on', 'group'] as const).filter((k) => JSON.stringify(snap[k]) !== JSON.stringify(l[k]));
      if (!changed.length) return { line: l, changed };
      if (changed.includes('name')) {
        const same = (await list()).find((x) => x.id !== l.id && x.name.toLowerCase() === snap.name.toLowerCase());
        if (same) throw fail('invalid', `There is a line called "${same.name}" already.`);
      }
      const action: VersionAction = changed.length === 1 && changed[0] === 'group' ? 'grouped' : changed.length === 1 && changed[0] === 'on' ? (snap.on ? 'on' : 'off') : 'changed';
      return { line: await save({ ...l, ...snap }, action, by), changed };
    },

    /** Move a line: `to` is its new place from 1, or `delta` steps up (-1) or down (1). */
    async move(words: unknown, where: { to?: unknown; delta?: unknown }, by: string): Promise<{ line: Line; from: number; to: number }> {
      const all = await list();
      const l = await find(words, all);
      const from = all.findIndex((x) => x.id === l.id);
      let to = Number.isFinite(Number(where.to)) && where.to !== undefined && where.to !== '' ? Number(where.to) - 1 : from + (Number(where.delta) || 0);
      to = Math.max(0, Math.min(all.length - 1, Math.round(to)));
      if (to === from) return { line: l, from: from + 1, to: to + 1 };
      const rest = all.filter((x) => x.id !== l.id);
      rest.splice(to, 0, l);
      const out = await renumber(rest, by, l.id);
      return { line: out.find((x) => x.id === l.id)!, from: from + 1, to: to + 1 };
    },

    async remove(words: unknown, by: string): Promise<Line> {
      const l = await find(words);
      const at = now();
      const gone = await save({ ...l, deletedAt: at, deletedBy: by }, 'deleted', by);
      await renumber(await list(), by);
      return gone;
    },

    /** Bring back the line deleted last, at the place it had. */
    async undo(by: string): Promise<Line | null> {
      const gone = (await everything()).filter((l) => l.deletedAt).sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
      const l = gone[0];
      if (!l) return null;
      const { deletedAt: _d, deletedBy: _b, ...kept } = l;
      const back = await save({ ...kept }, 'restored', by);
      const rest = (await list()).filter((x) => x.id !== back.id);
      rest.splice(Math.max(0, Math.min(rest.length, back.order - 1)), 0, back);
      await renumber(rest, by);
      return (await list()).find((x) => x.id === back.id) ?? back;
    },
    async lastDeleted(): Promise<Line | null> {
      return (await everything()).filter((l) => l.deletedAt).sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)))[0] ?? null;
    },

    history,

    /** Put a line back to what it said in an older version (its place in the list stays). */
    async revert(words: unknown, v: unknown, by: string): Promise<{ line: Line; from: Version }> {
      const { line, versions } = await history(words);
      const n = Number(clean(v, 20).replace(/^version\s+/i, ''));
      const old = versions.find((x) => x.v === n) ?? (v === undefined || v === '' ? versions[1] : undefined);
      if (!old) throw fail('not_available', `Line "${line.name}" has versions ${versions.map((x) => x.v).reverse().join(', ')}.`);
      if (old.v === line.version) throw fail('invalid', `Version ${old.v} is what "${line.name}" says now.`);
      const same = (await list()).find((x) => x.id !== line.id && x.name.toLowerCase() === old.snap.name.toLowerCase());
      if (same) throw fail('invalid', `Version ${old.v} was called "${old.snap.name}", and another line is called that now.`);
      const back = await save({ ...line, ...old.snap, order: line.order }, 'reverted', by);
      return { line: back, from: old };
    },

    /** Everything this plugin ever saved, for the uninstall check. */
    async clear(): Promise<void> {
      for (const t of [o.lines, o.history, o.meta]) for (const id of await t.rows()) await t.delete(id);
    },
  };
}
export type LineStore = ReturnType<typeof createLineStore>;

/* ------------------------------------------------------------------ the Check: which apps have each line */

/**
 * Check asks Claude, on Brett's own subscription like the builds, which apps and plugins have each line now and which
 * do not. Pressing it writes one row of the `checks` table (waiting); the headless run on the VPS takes it
 * (`every-app.check.take`: the row turns running and it gets the brief), reads the code and answers
 * (`every-app.check.report`). Nothing is built and nothing is changed by a check: the missing ones go into a Build
 * Studio plan only when Brett presses the plan button, and that plan is saved, not queued.
 */
export const CHECK_FRAME = 'every-app-check@1';
export const CHECK_STATES = Object.freeze(['waiting', 'running', 'done', 'failed'] as const);
export type CheckState = (typeof CHECK_STATES)[number];
/** A running check that has not answered in this long is given up on (the run stopped): Check can be pressed again. */
export const CHECK_STALE_MS = 60 * 60_000;
/** It runs like the builds: on his subscription, on Opus (never Sonnet or Haiku). */
export const CHECK_RUNS_ON = 'subscription';
export const CHECK_MODEL = 'opus';

export interface CheckTarget { id: string; label: string; kind: 'app' | 'plugin' }
export interface CheckLine { id: string; name: string; text: string; for: LineFor; picked: string[] }
export interface CheckResult { line: string; has: string[]; missing: string[]; notes?: string }
export interface CheckPlan { line?: string; plan: string; title: string; at: string; by: string }
export interface Check {
  $axf: typeof CHECK_FRAME;
  id: string;
  state: CheckState;
  askedAt: string;
  askedBy: string;
  runsOn: typeof CHECK_RUNS_ON;
  model: typeof CHECK_MODEL;
  lines: CheckLine[];
  targets: CheckTarget[];
  takenAt?: string;
  doneAt?: string;
  results?: CheckResult[];
  why?: string;
  plans?: CheckPlan[];
}

const targetOf = (raw: unknown): CheckTarget | null => {
  if (!isObj(raw)) return null;
  const id = clean(raw.id, 80).toLowerCase();
  if (!ID_RE.test(id)) return null;
  return { id, label: clean(raw.label, 120) || id, kind: raw.kind === 'plugin' ? 'plugin' : 'app' };
};
const idsOf = (v: unknown, known: Set<string>): string[] => (Array.isArray(v) ? [...new Set(v.map((x) => clean(isObj(x) ? x.id : x, 80).toLowerCase()).filter((x) => known.has(x)))] : []);

/** Which apps and plugins a line is for, among those checked. */
export const targetsFor = (l: Pick<Line, 'for' | 'picked'>, targets: readonly CheckTarget[]): CheckTarget[] =>
  targets.filter((t) => fits({ ...l, on: true } as Line, { kind: t.kind, id: t.id }));

/** What the run is asked: plain words, the lines, the apps and plugins, and the one way to answer. */
export function checkBrief(c: Check): string {
  const lines = c.lines.map((l, i) => `${i + 1}. [${l.id}] ${l.name} (for: ${l.for === 'picked' ? l.picked.join(', ') : FOR_WORDS[l.for].toLowerCase()})\n   ${l.text.replace(/\n/g, '\n   ')}`).join('\n');
  const targets = c.targets.map((t) => `- ${t.id} (${t.kind}): ${t.label}`).join('\n');
  return [
    'Every App check. Read the new console\'s code on main (apps/devconsole, its plugins and the framework it runs on) and say, for every line below, which of the apps and plugins it is for have it now and which do not. Change nothing; this is a read.',
    '', 'The lines:', lines, '', 'The apps and plugins (add any plugin of apps/devconsole/plugins that is missing here, with its kind):', targets, '',
    `Answer once, with the command every-app.check.report { id: "${c.id}", results: [{ line: "<line id>", has: ["<app or plugin id>"], missing: ["<app or plugin id>"], notes: "<one line, optional>" }], targets: [{ id, label, kind: "app" | "plugin" }] }. If you cannot finish, answer { id: "${c.id}", failed: "<why, in one line>" }.`,
  ].join('\n');
}

export function createCheckStore(o: { checks: PluginTable; now?: () => Date; fail?: Fail }) {
  const nowMs = () => (o.now ? o.now() : new Date()).getTime();
  const iso = () => new Date(nowMs()).toISOString();
  const fail = o.fail ?? failOf;
  const read = async (id: string): Promise<Check | null> => { const c = await o.checks.get(id); return isObj(c) && c.$axf === CHECK_FRAME ? (c as unknown as Check) : null; };

  /** A running check that stopped answering counts as failed. */
  const settled = (c: Check): Check => (c.state === 'running' && nowMs() - Date.parse(c.takenAt ?? c.askedAt) > CHECK_STALE_MS
    ? { ...c, state: 'failed', why: 'The run stopped answering, so it was given up on. Press Check to ask again.' } : c);

  async function all(): Promise<Check[]> {
    const out: Check[] = [];
    for (const id of await o.checks.rows()) { const c = await read(id); if (c) out.push(settled(c)); }
    return out.sort((a, b) => b.askedAt.localeCompare(a.askedAt) || b.id.localeCompare(a.id));
  }
  const open = async (): Promise<Check | null> => (await all()).find((c) => c.state === 'waiting' || c.state === 'running') ?? null;
  const lastDone = async (): Promise<Check | null> => (await all()).find((c) => c.state === 'done') ?? null;

  return {
    all, open, lastDone,
    latest: async (): Promise<Check | null> => (await all())[0] ?? null,

    async ask(lines: Line[], targets: CheckTarget[], by: string): Promise<{ check: Check; already: boolean }> {
      const have = await open();
      if (have) return { check: have, already: true };
      if (!lines.length) throw fail('invalid', 'There is no line switched on to check.');
      const at = iso();
      let id = `c-${at.replace(/[^0-9]/g, '').slice(0, 14)}`;
      for (let n = 2; await o.checks.get(id); n++) id = `c-${at.replace(/[^0-9]/g, '').slice(0, 14)}-${n}`;
      const check: Check = {
        $axf: CHECK_FRAME, id, state: 'waiting', askedAt: at, askedBy: by, runsOn: CHECK_RUNS_ON, model: CHECK_MODEL,
        lines: lines.map((l) => ({ id: l.id, name: l.name, text: l.text, for: l.for, picked: [...l.picked] })),
        targets: targets.map((t) => ({ ...t })),
      };
      await o.checks.put(id, check);
      return { check, already: false };
    },

    /** The run takes the waiting check: it turns running, and the run gets what to do. Nothing waiting = null. */
    async take(by: string): Promise<{ check: Check; brief: string } | null> {
      const waiting = (await all()).filter((c) => c.state === 'waiting').sort((a, b) => a.askedAt.localeCompare(b.askedAt))[0];
      if (!waiting) return null;
      const check: Check = { ...waiting, state: 'running', takenAt: iso(), why: undefined };
      delete check.why;
      await o.checks.put(check.id, { ...check, takenBy: clean(by, 80) });
      return { check, brief: checkBrief(check) };
    },

    /** What the run found, or why it could not finish. */
    async report(args: { id?: unknown; results?: unknown; targets?: unknown; failed?: unknown }): Promise<Check> {
      const id = clean(args.id, 80);
      const c = id ? await read(id) : null;
      if (!c) throw fail('not_available', `There is no check "${id}".`);
      if (c.state !== 'running' && c.state !== 'waiting') throw fail('invalid', `Check ${id} is ${c.state} already; a second answer is not taken.`);
      const failed = clean(args.failed, 400);
      if (failed) {
        const out: Check = { ...c, state: 'failed', doneAt: iso(), why: failed };
        await o.checks.put(c.id, out);
        return out;
      }
      const targets = [...c.targets];
      for (const t of Array.isArray(args.targets) ? args.targets : []) { const x = targetOf(t); if (x && !targets.some((y) => y.id === x.id)) targets.push(x); }
      const known = new Set(targets.map((t) => t.id));
      const lineIds = new Set(c.lines.map((l) => l.id));
      if (!Array.isArray(args.results)) throw fail('invalid', 'results is a list: [{ line, has, missing, notes? }].');
      const results: CheckResult[] = [];
      for (const r of args.results) {
        if (!isObj(r) || !lineIds.has(clean(r.line, 80))) continue;
        const has = idsOf(r.has, known);
        const missing = idsOf(r.missing, known).filter((x) => !has.includes(x));
        const notes = clean(r.notes, 400);
        results.push({ line: clean(r.line, 80), has, missing, ...(notes ? { notes } : {}) });
      }
      if (!results.length) throw fail('invalid', 'The answer names none of the lines that were checked.');
      const out: Check = { ...c, state: 'done', doneAt: iso(), targets, results };
      delete out.why;
      await o.checks.put(c.id, out);
      return out;
    },

    async planned(c: Check, p: CheckPlan): Promise<Check> {
      const fresh = (await read(c.id)) ?? c;
      const out: Check = { ...fresh, plans: [...(fresh.plans ?? []), p] };
      await o.checks.put(c.id, out);
      return out;
    },

    async clear(): Promise<void> { for (const id of await o.checks.rows()) await o.checks.delete(id); },
  };
}
export type CheckStore = ReturnType<typeof createCheckStore>;

/** What the last finished check said about one line: who has it, who does not, and whether the line changed since. */
export function resultOf(l: Line, c: Check | null): { checked: boolean; stale: boolean; has: CheckTarget[]; missing: CheckTarget[]; notes?: string } {
  const r = c?.results?.find((x) => x.line === l.id);
  if (!c || !r) return { checked: false, stale: false, has: [], missing: [] };
  const asked = c.lines.find((x) => x.id === l.id);
  const stale = !asked || asked.name !== l.name || asked.text !== l.text || asked.for !== l.for || JSON.stringify(asked.picked) !== JSON.stringify(l.picked);
  const by = new Map(c.targets.map((t) => [t.id, t]));
  const pick = (ids: string[]) => ids.map((id) => by.get(id)).filter((t): t is CheckTarget => !!t);
  return { checked: true, stale, has: pick(r.has), missing: pick(r.missing), ...(r.notes ? { notes: r.notes } : {}) };
}
