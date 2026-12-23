/**
 * amberx-edit-landing@1: the selection matrix of edit mode. Every logged tweak with a checkbox; pick any combination
 * and land just those pieces.
 *
 * Edit mode (amberx-edit@1) logs every tweak as its own row. The matrix lists them, latest first, each with a
 * checkbox. **Land** takes the checked ones, makes just those tweaks again on the app as it ships (in the order they
 * were made, nothing of the unchecked ones), and asks for them to be landed: one row in the app's `landings` table in
 * its part of Postgres on axHub (`apps/<app id>`, `tables/landings/<id>.json`). The row holds the asset@1 documents
 * the picks come to, as the files they are in the repo (`<dir>/<type>/<id>.json`: what each file holds now, and what
 * it will hold).
 *
 * Nothing is merged from here. The VPS's landing tick (`deploy/devconsole-land.mjs`) takes the oldest row asked, puts
 * the files on a branch off main and opens a pull request. CI runs on it like on any other (the framework's validator
 * on every landed asset is one of its checks); the merge queue merges it only when CI passed. The tick writes back
 * what happened: `running`, `ci` with the pull request, then `merged` with the commit or `failed` with why. A merged
 * landing ships with the next image, where it is how the app ships: the base every later edit is made on
 * (`landedBase` in amberx-edit.ts).
 *
 * A reset has nothing of its own to land and has no checkbox. A tweak in a landing that is asked, running, in CI or
 * merged cannot be picked again; one whose landing failed or was cancelled can. One landing of an app at a time.
 *
 * Everything is a command of the shell (`amberx.edit.matrix`, `.check`, `.uncheck`, `.land`, `.landings`,
 * `.land-cancel`, `.matrix-close`) with an address and spoken phrases. Which boxes are checked, and whether the
 * matrix is showing, is the running shell's, like the piece picked.
 *
 * Pure: no DOM, no React, no file system, no git. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS, findApp, windowAddress } from './amberx-desktop';
import {
  EDIT_CHANGES_MAX, appEditView, editAssets, editsOfAssets, tweaked,
  type AppEdit, type AppEdits, type EditAction, type EditAsset, type EditBase, type EditChange,
} from './amberx-edit';
import { appSettingsOwner } from './amberx-settings';
import { ShellError, type AmberxShell, type ShellApp, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';
import { validateAsset } from './validate';

export const LAND_FRAME = 'amberx-edit-landing@1';
/** The table an app's landings are asked in, in its part of the store (`apps/<app id>`). */
export const LAND_TABLE = 'landings';
const LAND_PREFIX = `tables/${LAND_TABLE}/`;
export const landingPath = (id: string) => `${LAND_PREFIX}${id}.json`;
/** A landing's id: the time it was asked to the millisecond, then a count. The tick takes nothing else for one. */
export const LAND_ID_RE = /^[0-9]{14}-[0-9]{4}$/;
/** Where a landing stands. `asked` → `running` → `ci` → `merged`; `failed` and `cancelled` end it without a merge. */
export const LAND_STATES = Object.freeze(['asked', 'running', 'ci', 'merged', 'failed', 'cancelled'] as const);
export type LandState = (typeof LAND_STATES)[number];
/** The states of a landing that is still on its way: no other landing of the app is asked meanwhile. */
export const LAND_OPEN_STATES: readonly LandState[] = Object.freeze(['asked', 'running', 'ci']);
/** The asset types a landing may write, and so the only folders under `dir` it ever names. */
export const LAND_TYPES = Object.freeze(['layout', 'app-menu', 'nav-menu', 'container'] as const);
/** The most tweaks one landing takes. */
export const LAND_MAX_PICKS = 200;
export const LAND_COMMANDS = Object.freeze({
  matrix: 'edit.matrix', close: 'edit.matrix-close', check: 'edit.check', uncheck: 'edit.uncheck', land: 'edit.land', landings: 'edit.landings', cancel: 'edit.land-cancel',
} as const);
/** The event told when a landing is asked or cancelled (`amberx.app.landing`: `{ app, landing, state }`). */
export const LAND_EVENT = 'app.landing';

export const matrixAddress = (appId: string) => `${windowAddress(appId)}/grid:changes`;
export const matrixRowAddress = (appId: string, changeId: string) => `${matrixAddress(appId)}/row:${changeId}`;
export const matrixBarAddress = (appId: string) => `${windowAddress(appId)}/toolbar:changes`;
export const matrixButtonAddress = (appId: string, button: string) => `${matrixBarAddress(appId)}/button:${button}`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const command = (id: string) => `amberx.${id}`;
const ASSET_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/* ================================================================== types */

/** One file of a landing: where it is in the repo, what it holds on main now (null = not there) and after. */
export interface LandFile { path: string; was: string | null; now: string | null }

/** One landing: the picked tweaks, the files they come to, and where it stands. */
export interface EditLanding {
  $axf: typeof LAND_FRAME;
  id: string;
  app: string;
  appLabel: string;
  state: LandState;
  /** when it was asked, ISO 8601 (UTC) */
  askedAt: string;
  /** which Dev Console asked: its host name */
  from: string;
  /** the pull request's title */
  title: string;
  /** the tweaks picked, in the order they were made */
  changes: Array<{ id: string; at: string; summary: string }>;
  /** picked, but nothing of them could be landed, and why */
  skipped: Array<{ id: string; summary: string; why: string }>;
  files: LandFile[];
  /**
   * The app's landed assets before this landing, and with it: each as the text of its file (`landFileText`), sorted
   * by id. Text, because Postgres keeps no key order and a file is compared byte for byte.
   */
  base: string[];
  landed: string[];
  /** written back by the tick */
  branch?: string; pr?: number; url?: string; sha?: string; note?: string; at?: string; doneAt?: string;
}

export interface LandingPlan { edits: AppEdits; assets: EditAsset[]; files: LandFile[]; done: EditLanding['changes']; skipped: EditLanding['skipped'] }

export type MatrixRowState = 'logged' | LandState;

export interface MatrixRow {
  /** the logged tweak's id */
  id: string;
  /** its number in the list, from 1 (the latest): what "check 2" means */
  n: number;
  at: string;
  summary: string;
  /** the screen it was made on, and the piece */
  screen: string;
  piece: string | null;
  change: EditChange['change'];
  checked: boolean;
  /** it has a checkbox */
  landable: boolean;
  /** why it has none */
  why?: string;
  /** `logged` until it is in a landing; then that landing's state */
  state: MatrixRowState;
  landing?: { id: string; pr?: number; url?: string };
  address: string;
  /** the press that flips its checkbox (none where it has no checkbox) */
  toggle?: EditAction;
}

export interface MatrixView {
  $axf: typeof LAND_FRAME;
  app: string;
  open: boolean;
  address: string;
  title: string;
  hint: string;
  rows: MatrixRow[];
  /** how many boxes are checked */
  checked: number;
  bar: { address: string; checkAll?: EditAction; uncheckAll?: EditAction; land?: EditAction; cancel?: EditAction; close: EditAction };
  /** the landing on its way, else the last one */
  landing: Pick<EditLanding, 'id' | 'state' | 'title' | 'askedAt' | 'pr' | 'url' | 'sha' | 'note'> | null;
}

export interface LandViews { $axf: typeof LAND_FRAME; apps: Record<string, { toggle: EditAction; matrix: MatrixView | null }> }

export interface LandLeftovers { id: string; clean: boolean; checked: number; open: boolean; /** landings still saved (null = no store here) */ landings: number | null }

export interface EditLand {
  readonly frame: typeof LAND_FRAME;
  /** an app's matrix: every logged tweak, its checkbox and where it stands; null for something that is not an app */
  matrix(appId: string): Promise<MatrixView | null>;
  /** every open app's matrix button and, where it is showing, its matrix */
  views(windows: ReadonlyArray<{ app: string }>): Promise<LandViews>;
  /** an app's landings, latest first */
  landings(appId: string): Promise<EditLanding[]>;
  leftovers(appId: string): Promise<LandLeftovers>;
  idle(): Promise<void>;
  dispose(): void;
}

/* ================================================================== the plan (pure) */

/** A landed asset as the file it is in the repo: two-space JSON and a newline, byte for byte what the tick writes. */
export const landFileText = (asset: EditAsset): string => `${JSON.stringify(asset, null, 2)}\n`;
export const landFilePath = (dir: string, asset: Pick<EditAsset, 'type' | 'id'>): string => `${dir}/${asset.type}/${asset.id}.json`;
const byId = (list: readonly EditAsset[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
/** The same set of landed assets, whatever order they are in. */
export const sameAssets = (a: readonly EditAsset[], b: readonly EditAsset[]): boolean => JSON.stringify(byId(a)) === JSON.stringify(byId(b));
/** A set of landed assets as a landing keeps it (the text of each file, sorted by id), and read back. */
export const landTexts = (assets: readonly EditAsset[]): string[] => byId(assets).map(landFileText);
export function landAssets(texts: unknown): EditAsset[] {
  const out: EditAsset[] = [];
  for (const t of Array.isArray(texts) ? texts : []) {
    try { const a: unknown = typeof t === 'string' ? JSON.parse(t) : null; if (isObj(a) && typeof a.id === 'string') out.push(a as unknown as EditAsset); } catch { /* not an asset */ }
  }
  return out;
}

/** Why a logged tweak has no checkbox, or '' when it has one. */
export function notLandable(change: Pick<EditChange, 'change'>): string {
  return change.change === 'reset' || change.change === 'reset-all' ? 'A reset puts things back: it has nothing of its own to land.' : '';
}

/**
 * What landing some picked tweaks comes to. The picks are made again, oldest first, on the app as it ships (`raw`: what
 * its manifest makes of its screens; `landed`: the tweaks already landed), and nothing else is: a tweak that was not
 * picked is not in the result. Pure: the same picks on the same app always give the same files.
 */
export function landingPlan(o: { app: { id: string; label: string }; raw: EditBase; landed: readonly EditAsset[]; picks: readonly EditChange[]; dir: string }): LandingPlan {
  const { app, raw, dir } = o;
  // what main holds is the landed assets as they are, not as they would be written today
  const before = o.landed.filter((a) => editAssets(app, editsOfAssets(app.id, [a])).length === 1);
  let edits = editsOfAssets(app.id, o.landed);
  const done: LandingPlan['done'] = [];
  const skipped: LandingPlan['skipped'] = [];
  for (const c of [...o.picks].sort((a, b) => a.id.localeCompare(b.id))) {
    const skip = (why: string) => { skipped.push({ id: c.id, summary: c.summary, why }); };
    const no = notLandable(c);
    if (no) { skip(no); continue; }
    if (c.app !== app.id || !c.piece) { skip('It is not a tweak of this app.'); continue; }
    const piece = appEditView(app, raw, edits, { on: true, picked: null }).pieces.find((p) => p.id === c.piece!.id);
    if (!piece) { skip(`${c.piece.name} is not in ${app.label} as it ships.`); continue; }
    let next: AppEdits;
    try { next = tweaked(raw, edits, piece, c.change, c.to); } catch (e) { skip(e instanceof ShellError ? e.message : 'It could not be made again.'); continue; }
    const made = editAssets(app, next);
    if (sameAssets(made, editAssets(app, edits))) { skip(`${app.label} already ships that way.`); continue; }
    const bad = made.find((a) => !ASSET_ID_RE.test(a.id) || !(LAND_TYPES as readonly string[]).includes(a.type) || !validateAsset(a).ok);
    if (bad) { skip(`It does not come to a valid ${bad.type} asset.`); continue; }
    edits = next;
    done.push({ id: c.id, at: c.at, summary: c.summary });
  }
  const assets = editAssets(app, edits);
  const text = (list: readonly EditAsset[], id: string) => { const a = list.find((x) => x.id === id); return a ? landFileText(a) : null; };
  const files: LandFile[] = [];
  for (const a of byId([...before, ...assets.filter((x) => !before.some((y) => y.id === x.id))])) {
    const was = text(before, a.id);
    const now = text(assets, a.id);
    if (was !== now) files.push({ path: landFilePath(dir, a), was, now });
  }
  return { edits, assets, files, done, skipped };
}

/** A saved row read back as a landing, or null when it is not one. */
export function landingOf(raw: unknown): EditLanding | null {
  if (!isObj(raw) || raw.$axf !== LAND_FRAME || typeof raw.id !== 'string' || !LAND_ID_RE.test(raw.id) || typeof raw.app !== 'string') return null;
  if (!(LAND_STATES as readonly unknown[]).includes(raw.state) || !Array.isArray(raw.changes) || !Array.isArray(raw.files)) return null;
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []);
  return { ...(raw as unknown as EditLanding), skipped: Array.isArray(raw.skipped) ? (raw.skipped as EditLanding['skipped']) : [], base: texts(raw.base), landed: texts(raw.landed) };
}

/** Where each tweak stands: the latest landing it is in that is on its way or merged. */
function standing(landings: readonly EditLanding[]): Map<string, EditLanding> {
  const out = new Map<string, EditLanding>();
  // latest first: the first landing seen for a tweak is the one that counts
  for (const l of landings) {
    if (l.state === 'failed' || l.state === 'cancelled') continue;
    for (const c of l.changes) if (!out.has(c.id)) out.set(c.id, l);
  }
  return out;
}

/**
 * The matrix of an app: every logged tweak (latest first) with its checkbox and where it stands. Pure.
 */
export function matrixView(o: { app: { id: string; label: string }; changes: readonly EditChange[]; landings: readonly EditLanding[]; checked: ReadonlySet<string>; open: boolean }): MatrixView {
  const { app } = o;
  const stands = standing(o.landings);
  const act = (id: string, label: string, cmd: string, args: Record<string, unknown>, more: Partial<EditAction> = {}): EditAction =>
    ({ id, label, command: command(cmd), args: { app: app.id, ...args }, address: matrixButtonAddress(app.id, id), ...more });
  const rows = o.changes.map((c, i): MatrixRow => {
    const landing = stands.get(c.id);
    const why = notLandable(c) || (landing ? (landing.state === 'merged' ? 'It is landed.' : 'It is in a landing that is on its way.') : '');
    const checked = !why && o.checked.has(c.id);
    const address = matrixRowAddress(app.id, c.id);
    return {
      id: c.id, n: i + 1, at: c.at, summary: c.summary, screen: c.screen.label, piece: c.piece?.name ?? null, change: c.change, checked, landable: !why, ...(why ? { why } : {}),
      state: landing ? landing.state : 'logged', ...(landing ? { landing: { id: landing.id, ...(landing.pr ? { pr: landing.pr } : {}), ...(landing.url ? { url: landing.url } : {}) } } : {}),
      address,
      ...(why ? {} : { toggle: { id: `check-${c.id}`, label: checked ? `Uncheck: ${c.summary}` : `Check: ${c.summary}`, command: command(checked ? LAND_COMMANDS.uncheck : LAND_COMMANDS.check), args: { app: app.id, change: c.id }, address, on: checked } }),
    };
  });
  const checked = rows.filter((r) => r.checked).length;
  const landable = rows.filter((r) => r.landable).length;
  const going = o.landings.find((l) => LAND_OPEN_STATES.includes(l.state)) ?? null;
  const last = going ?? o.landings[0] ?? null;
  const said = (l: EditLanding) => l.state === 'asked' ? 'asked; the VPS opens its pull request within five minutes'
    : l.state === 'running' ? 'being put on a branch'
    : l.state === 'ci' ? `in CI${l.pr ? ` (pull request #${l.pr})` : ''}; it merges when CI passes`
    : l.state === 'merged' ? `merged${l.pr ? ` (pull request #${l.pr})` : ''}; it ships with the next image`
    : l.state === 'failed' ? `not landed: ${l.note || 'it failed'}` : 'cancelled';
  return {
    $axf: LAND_FRAME, app: app.id, open: o.open, address: matrixAddress(app.id),
    title: `Changes to ${app.label}`,
    hint: !rows.length ? `Nothing in ${app.label} was changed in edit mode yet.`
      : going ? `A landing is ${said(going)}.`
      : checked ? `${checked} checked. Land puts just ${checked === 1 ? 'that one' : 'those'} through CI and merges ${checked === 1 ? 'it' : 'them'}.`
      : last ? `Check the changes to land. The last landing was ${said(last)}.` : 'Check the changes to land. Only the checked ones are landed.',
    rows, checked,
    bar: {
      address: matrixBarAddress(app.id),
      ...(landable > checked ? { checkAll: act('check-all', 'Check all', LAND_COMMANDS.check, { all: true }, { hint: 'Check every change that can be landed.' }) } : {}),
      ...(checked ? { uncheckAll: act('uncheck-all', 'Uncheck all', LAND_COMMANDS.uncheck, { all: true }) } : {}),
      ...(checked && !going ? { land: act('land', `Land ${checked} ${checked === 1 ? 'change' : 'changes'}`, LAND_COMMANDS.land, {}, { hint: 'Just the checked changes go on a branch and through CI; they merge when it passes.' }) } : {}),
      ...(going?.state === 'asked' ? { cancel: act('land-cancel', 'Cancel the landing', LAND_COMMANDS.cancel, {}, { hint: 'Take back the landing nobody has started yet.' }) } : {}),
      close: { id: 'close', label: 'Close', hint: 'Close the list of changes', command: command(LAND_COMMANDS.close), args: { app: app.id }, address: matrixButtonAddress(app.id, 'close') },
    },
    landing: last ? { id: last.id, state: last.state, title: last.title, askedAt: last.askedAt, ...(last.pr ? { pr: last.pr } : {}), ...(last.url ? { url: last.url } : {}), ...(last.sha ? { sha: last.sha } : {}), ...(last.note ? { note: last.note } : {}) } : null,
  };
}

/* ================================================================== the matrix on a shell */

export function createEditLand(o: {
  shell: AmberxShell;
  edit: AppEdit;
  /** the folder of the repo an app's landed assets are in (`<dir>/<type>/<id>.json`), as the host ships them */
  dir: string;
  store?: ShellStoreSource;
  /** which Dev Console this is (its host name), written on a landing */
  host?: () => string;
  now?: () => Date;
}): EditLand {
  const { shell, edit } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  if (!/^[a-z0-9]+(?:[/-][a-z0-9]+)*$/.test(o.dir)) throw new ShellError('invalid', `"${o.dir}" is not a folder a landing can name`);

  /** the boxes checked, by app; and the apps whose matrix is showing */
  const checked = new Map<string, Set<string>>();
  const open = new Set<string>();
  const known = new Set<string>();
  let clearing: Promise<void> = Promise.resolve();

  const apps = (): ShellApp[] => shell.apps().filter((a) => a.kind === 'app');
  for (const a of apps()) known.add(a.id);

  const store = (appId: string): ShellStore => {
    const owner = appSettingsOwner(appId);
    const s = o.store ? o.store(owner) : shell.db ? shell.db.store(owner) : null;
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: a landing cannot be asked');
    return s;
  };
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  const clock = o.now ?? (() => new Date());
  let seq = 0;
  const stamp = () => {
    const when = clock();
    seq = (seq + 1) % 10000;
    return { at: when.toISOString(), id: `${String(when.getTime()).padStart(14, '0')}-${String(seq).padStart(4, '0')}` };
  };

  /** The path of every landing of an app, oldest first; none where the store cannot list. */
  const paths = async (appId: string): Promise<string[]> => {
    const s = store(appId) as ShellStore & { list?: (opts?: { prefix?: string; after?: string }) => Promise<{ items: Array<{ path: string }>; next: string }> };
    if (typeof s.list !== 'function') return [];
    const out: string[] = [];
    let after = '';
    for (;;) {
      const page = await s.list({ prefix: LAND_PREFIX, ...(after ? { after } : {}) });
      for (const i of page.items) out.push(i.path);
      if (!page.next || page.next === after) break;
      after = page.next;
    }
    return out.sort();
  };
  const landings = async (appId: string): Promise<EditLanding[]> => {
    await clearing;
    try {
      const s = store(appId);
      const out: EditLanding[] = [];
      for (const p of (await paths(appId)).reverse()) { const l = landingOf(await s.value(p, null)); if (l) out.push(l); }
      return out;
    } catch (e) {
      if (unavailable(e)) return [];
      throw e;
    }
  };

  const viewOf = async (app: ShellApp): Promise<MatrixView> =>
    matrixView({ app, changes: await edit.changes(app.id, EDIT_CHANGES_MAX), landings: await landings(app.id), checked: checked.get(app.id) ?? new Set(), open: open.has(app.id) });

  /** The app a command is about: the one named, else the one on top. */
  const target = (named: unknown): ShellApp => {
    if (named !== undefined && named !== null && String(named).trim()) {
      const app = findApp(apps(), named);
      if (!app) throw new ShellError('not_available', `no app called "${String(named)}" is installed`);
      return app;
    }
    const top = shell.state().app;
    const app = top ? apps().find((a) => a.id === top) : undefined;
    if (!app) throw new ShellError('invalid', 'Say which app: no app is open on top.');
    return app;
  };

  const ALL_WORDS = ['all', 'everything', 'every change', 'all of them', 'them all', 'all the changes', 'every one'];
  /** The rows a check or an uncheck is about: the one named by id, every one, the one numbered, or the one said. */
  const rowsOf = (app: ShellApp, view: MatrixView, args: Record<string, unknown>): MatrixRow[] => {
    if (typeof args.change === 'string' && args.change) {
      const r = view.rows.find((x) => x.id === args.change);
      if (!r) throw new ShellError('not_available', `${app.label} has no logged change "${args.change}"`);
      return [r];
    }
    const w = cleanPhrase(args.words).replace(/^(?:the\s+)?(?:change\s+)?(?:number\s+)?/, '');
    if (args.all === true || ALL_WORDS.includes(w)) return view.rows.filter((r) => r.landable);
    if (!w) throw new ShellError('invalid', 'Say which change: its number in the list, what it did, or "all".');
    if (/^[0-9]+$/.test(w)) {
      const r = view.rows[Number(w) - 1];
      if (!r) throw new ShellError('not_available', `${app.label} has no change number ${w}: the list has ${view.rows.length}.`);
      return [r];
    }
    const said = (r: MatrixRow) => cleanPhrase(r.summary);
    const r = view.rows.find((x) => said(x) === w) ?? view.rows.find((x) => said(x).startsWith(w)) ?? view.rows.find((x) => said(x).includes(w));
    if (!r) throw new ShellError('not_available', `no logged change of ${app.label} reads "${String(args.words)}"`);
    return [r];
  };
  const flip = (to: boolean): ShellCommandSpec['run'] => async (args) => {
    const app = target(args.app);
    const rows = rowsOf(app, await viewOf(app), args);
    const one = rows.length === 1 && args.all !== true ? rows[0]! : null;
    if (to && one && !one.landable) throw new ShellError('invalid', one.why ?? 'That change cannot be landed.');
    const set = checked.get(app.id) ?? new Set<string>();
    for (const r of rows) { if (to && r.landable) set.add(r.id); else if (!to) set.delete(r.id); }
    if (set.size) checked.set(app.id, set); else checked.delete(app.id);
    const view = await viewOf(app);
    return { app: app.id, checked: view.checked, changes: view.rows.filter((r) => r.checked).map((r) => r.id), message: view.checked ? `${view.checked} ${view.checked === 1 ? 'change is' : 'changes are'} checked.` : 'Nothing is checked.', matrix: view };
  };

  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:edit-${fn}`;
  const specs: ShellCommandSpec[] = [
    {
      id: LAND_COMMANDS.matrix, label: 'Show the changes to land', group: 'Edit', address: at('matrix'),
      phrases: ['selection matrix', 'show the selection matrix', 'changes to land', 'show the changes to land', 'what can i land'],
      run: async (args) => {
        const app = target(args.app);
        open.add(app.id);
        const view = await viewOf(app);
        return { app: app.id, matrix: view, message: view.rows.length ? `${view.rows.length} ${view.rows.length === 1 ? 'change' : 'changes'} of ${app.label}, ${view.checked} checked. ${view.hint}` : view.hint };
      },
    },
    {
      id: LAND_COMMANDS.close, label: 'Close the changes to land', group: 'Edit', address: at('matrix-close'),
      phrases: ['close the selection matrix', 'close the matrix', 'close the changes', 'hide the changes to land'],
      run: (args) => {
        // none named = the app on top, else every matrix that is showing
        const named = args.app !== undefined && args.app !== null && String(args.app).trim() ? target(args.app).id : shell.state().app;
        if (named && open.has(named)) open.delete(named); else open.clear();
        return { open: [...open] };
      },
    },
    {
      id: LAND_COMMANDS.check, label: 'Check a change to land', group: 'Edit', address: at('check'),
      phrases: ['check change *', 'check number *', 'check *', 'tick *', 'pick change *'],
      run: flip(true),
    },
    {
      id: LAND_COMMANDS.uncheck, label: 'Uncheck a change', group: 'Edit', address: at('uncheck'),
      phrases: ['uncheck change *', 'uncheck number *', 'uncheck *', 'untick *'],
      run: flip(false),
    },
    {
      id: LAND_COMMANDS.land, label: 'Land the checked changes', group: 'Edit', address: at('land'),
      phrases: ['land the checked changes', 'land the changes', 'land the picks', 'land them', 'land it'],
      run: async (args, ctx) => {
        const app = target(args.app);
        const view = await viewOf(app);
        const picked = view.rows.filter((r) => r.checked).map((r) => r.id);
        if (!picked.length) throw new ShellError('invalid', 'Check at least one change first: only the checked ones are landed.');
        if (picked.length > LAND_MAX_PICKS) throw new ShellError('invalid', `One landing takes ${LAND_MAX_PICKS} changes at most; ${picked.length} are checked.`);
        const all = await landings(app.id);
        const going = all.find((l) => LAND_OPEN_STATES.includes(l.state));
        if (going) throw new ShellError('invalid', `A landing of ${app.label} is already on its way (${going.state}${going.pr ? `, pull request #${going.pr}` : ''}). One at a time.`);
        const raw = await edit.base(app.id, { raw: true });
        if (!raw) throw new ShellError('not_available', `${app.label} is not installed`);
        // what the app ships with: the image's landed assets, or the last merged landing's where the image predates it
        const image = edit.landed(app.id);
        const last = all.find((l) => l.state === 'merged');
        const landed = last && sameAssets(image, landAssets(last.base)) && !sameAssets(image, landAssets(last.landed)) ? landAssets(last.landed) : image;
        const picks = (await edit.changes(app.id, EDIT_CHANGES_MAX)).filter((c) => picked.includes(c.id));
        const plan = landingPlan({ app, raw, landed, picks, dir: o.dir });
        if (!plan.files.length) throw new ShellError('invalid', `Nothing to land: ${plan.skipped.map((s) => s.why)[0] ?? 'the checked changes come to nothing new'}`);
        const s = stamp();
        const landing: EditLanding = {
          $axf: LAND_FRAME, id: s.id, app: app.id, appLabel: app.label, state: 'asked', askedAt: s.at, from: o.host ? o.host() : '',
          title: `${app.label}: land ${plan.done.length} edit-mode ${plan.done.length === 1 ? 'tweak' : 'tweaks'}`,
          changes: plan.done, skipped: plan.skipped, files: plan.files, base: landTexts(landed), landed: landTexts(plan.assets),
        };
        await store(app.id).set(landingPath(landing.id), landing);
        checked.delete(app.id);
        ctx.emit(LAND_EVENT, { app: app.id, landing: landing.id, state: landing.state });
        return {
          app: app.id, landing: { id: landing.id, state: landing.state, title: landing.title, changes: landing.changes, skipped: landing.skipped, files: landing.files.map((f) => f.path) },
          message: `${plan.done.length} ${plan.done.length === 1 ? 'change is' : 'changes are'} asked to land${plan.skipped.length ? ` (${plan.skipped.length} left out)` : ''}. The VPS opens the pull request within five minutes; it merges when CI passes.`,
          matrix: await viewOf(app),
        };
      },
    },
    {
      id: LAND_COMMANDS.landings, label: 'List the landings', group: 'Edit', address: at('landings'),
      phrases: ['landings', 'list the landings', 'landing status', 'did it land', 'what landed'],
      run: async (args) => {
        const app = target(args.app);
        const list = await landings(app.id);
        const l = list[0];
        return {
          app: app.id,
          landings: list.map(({ files, base: _b, landed: _l, ...rest }) => ({ ...rest, files: files.map((f) => f.path) })),
          message: l ? `The last landing of ${app.label} (${l.changes.length} ${l.changes.length === 1 ? 'change' : 'changes'}) is ${l.state}${l.pr ? `, pull request #${l.pr}` : ''}${l.state === 'failed' && l.note ? `: ${l.note}` : ''}.` : `Nothing of ${app.label} was asked to land.`,
        };
      },
    },
    {
      id: LAND_COMMANDS.cancel, label: 'Cancel the landing', group: 'Edit', address: at('land-cancel'),
      phrases: ['cancel the landing', 'stop the landing', 'do not land it'],
      run: async (args, ctx) => {
        const app = target(args.app);
        const going = (await landings(app.id)).find((l) => LAND_OPEN_STATES.includes(l.state));
        if (!going) throw new ShellError('not_available', `no landing of ${app.label} is waiting`);
        if (going.state !== 'asked') throw new ShellError('invalid', `The landing has already started${going.pr ? `: close pull request #${going.pr} to stop it` : ''}.`);
        const s = store(app.id);
        const next: EditLanding = { ...going, state: 'cancelled', doneAt: clock().toISOString() };
        await s.set(landingPath(going.id), next);
        ctx.emit(LAND_EVENT, { app: app.id, landing: going.id, state: next.state });
        return { app: app.id, cancelled: going.id, matrix: await viewOf(app) };
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the selection matrix could not add its commands: ${extended.message}`);

  const idOf = (d: unknown) => (isObj(d) && typeof d.id === 'string' ? d.id : '');
  const offs = [
    shell.on('app.installed', (d) => { const id = idOf(d); if (apps().some((a) => a.id === id)) known.add(id); }),
    // an app that leaves takes its landings with it (one already on a branch is the pull request's to finish or close)
    shell.on('app.uninstalled', (d) => {
      const id = idOf(d);
      checked.delete(id);
      open.delete(id);
      if (!known.delete(id)) return;
      clearing = clearing.then(async () => {
        try { const s = store(id); for (const p of await paths(id)) await s.delete(p); } catch { /* no store, or it is away: leftovers says what stayed */ }
      });
    }),
    shell.on('signed.out', () => { checked.clear(); open.clear(); }),
  ];

  const toggle = (app: ShellApp): EditAction => {
    const isOpen = open.has(app.id);
    return {
      id: 'changes', label: 'Changes', hint: isOpen ? 'Close the list of changes' : 'Every logged change with a checkbox: pick the ones to land',
      command: command(isOpen ? LAND_COMMANDS.close : LAND_COMMANDS.matrix), args: { app: app.id }, address: matrixButtonAddress(app.id, 'changes'), on: isOpen,
    };
  };

  return Object.freeze({
    frame: LAND_FRAME,
    matrix: async (appId: string) => { const app = apps().find((a) => a.id === appId); return app ? viewOf(app) : null; },
    views: async (windows: ReadonlyArray<{ app: string }>): Promise<LandViews> => {
      const out: LandViews['apps'] = {};
      for (const w of windows) {
        const app = apps().find((a) => a.id === w.app);
        // the list is read only for a matrix that is showing
        if (app) out[app.id] = { toggle: toggle(app), matrix: open.has(app.id) ? await viewOf(app) : null };
      }
      return { $axf: LAND_FRAME, apps: out };
    },
    landings,
    leftovers: async (appId: string): Promise<LandLeftovers> => {
      await clearing;
      let saved: number | null = null;
      try { saved = (await paths(appId)).length; } catch (e) { if (!unavailable(e)) throw e; }
      const n = checked.get(appId)?.size ?? 0;
      return { id: appId, clean: !n && !open.has(appId) && !saved, checked: n, open: open.has(appId), landings: saved };
    },
    idle: async () => { await clearing; },
    dispose: () => { for (const off of offs) off(); },
  });
}
