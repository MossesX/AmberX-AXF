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
 * A skin picked in the skin preview (amberx-skin-preview@1) is a tweak like the others: each pick is logged by the
 * shell, and the matrix of every app lists it (screen "Desktop") with a checkbox. Landed, it is one more file of the
 * landing: the skin asset `skin/default-<app id>-skin.json` (the picked preset whole, and the pick). A host whose
 * image ships it wears that skin from its first start. Only the latest pick can be checked: an earlier one was
 * replaced, and going back to the default has nothing of its own to land.
 *
 * A reset has nothing of its own to land and has no checkbox. A tweak in a landing that is asked, running, in CI or
 * merged cannot be picked again; one whose landing failed or was cancelled can. One landing of an app at a time.
 *
 * Send it live (Brett, Dec 25 2026: "build things on the sandbox, then flick a switch and send it to me"): one switch
 * on the matrix sends the tweaks to the live app. It sends the checked ones; with nothing checked it sends them all,
 * and unchecking one from there leaves all the others checked. A landing asked this way carries `send.live`: flipping
 * the switch is his approval of exactly those tweaks, so the sandbox gate does not ask him again (it does if the code
 * has to change to merge). Nothing runs CI while tweaks stay in the sandbox: CI starts when the switch is flipped,
 * and nothing merges until it is green. The matrix says where the send is in plain words (`sendWhere`): sent,
 * testing, live, or failed and why. **Take it back** takes the last send back: before it is live the landing is
 * cancelled (the VPS closes its pull request); once live, a landing that puts the files back is sent the same way.
 * With no tweak to send, the switch passes to the host's command for the whole build showing in the sandbox.
 *
 * Everything is a command of the shell (`amberx.edit.matrix`, `.check`, `.uncheck`, `.land`, `.send-live`,
 * `.send-back`, `.landings`, `.land-cancel`, `.matrix-close`) with an address and spoken phrases. Which boxes are checked, and whether the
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
import { skinLandId, type SkinLandAsset, type SkinPick, type SkinPreview } from './amberx-skins';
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
export const LAND_TYPES = Object.freeze(['layout', 'app-menu', 'nav-menu', 'container', 'skin'] as const);
/** What a logged skin pick is in the matrix: the change it is, and the screen and piece it is listed under. */
export const SKIN_ROW = Object.freeze({ change: 'skin', screen: 'Desktop', piece: 'Skin' } as const);
/** The most tweaks one landing takes. */
export const LAND_MAX_PICKS = 200;
export const LAND_COMMANDS = Object.freeze({
  matrix: 'edit.matrix', close: 'edit.matrix-close', check: 'edit.check', uncheck: 'edit.uncheck', land: 'edit.land', landings: 'edit.landings', cancel: 'edit.land-cancel',
  send: 'edit.send-live', back: 'edit.send-back',
} as const);
/** Where a send is, in plain words. `back` = taken back. */
export const SEND_STATES = Object.freeze(['sent', 'testing', 'live', 'failed', 'back'] as const);
export type SendState = (typeof SEND_STATES)[number];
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
  /**
   * Sent with the one switch (Send it live, or Take it back): flipping it was his approval of exactly these files, so
   * the sandbox gate does not ask him a second time.
   */
  send?: { live: true; at: string };
  /** a landing that takes one back: the id of the landing whose files it puts back */
  undo?: string;
  /** when he took it back before it was live (ISO 8601): the tick closes its pull request */
  back?: string;
  /** written back by the tick (`head` = the commit it pushed, the only one the gate lets through unasked) */
  branch?: string; pr?: number; url?: string; sha?: string; note?: string; at?: string; doneAt?: string; head?: string; ciAskedAt?: string;
}

/** Where the last send stands, as the switch says it. */
export interface SendView { state: SendState; words: string; landing: string; undo: boolean; pr?: number; url?: string }

export interface LandingPlan { edits: AppEdits; assets: EditAsset[]; files: LandFile[]; done: EditLanding['changes']; skipped: EditLanding['skipped'] }
/** A checked skin pick as a landing takes it: the asset it comes to (null = it cannot be landed here) and what main holds at its path. */
export interface LandingSkin { pick: SkinPick; asset: SkinLandAsset | null; was: string | null }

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
  change: EditChange['change'] | typeof SKIN_ROW.change;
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
  /** how many tweaks the switch would send: the checked ones, or every one that can be landed when none is checked */
  sending: number;
  /** where the last send stands (sent, testing, live, failed and why, taken back); null = nothing was sent */
  send: SendView | null;
  /** `send` = the one switch (Send it live); `back` = take the last send back */
  bar: { address: string; checkAll?: EditAction; uncheckAll?: EditAction; land?: EditAction; send?: EditAction; back?: EditAction; cancel?: EditAction; close: EditAction };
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
export const landFileText = (asset: EditAsset | SkinLandAsset): string => `${JSON.stringify(asset, null, 2)}\n`;
export const landFilePath = (dir: string, asset: { type: string; id: string }): string => `${dir}/${asset.type}/${asset.id}.json`;
/** Where an app's landed skin pick is in the repo. */
export const landSkinPath = (dir: string, appId: string): string => landFilePath(dir, { type: 'skin', id: skinLandId(appId) });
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
 *
 * `skin` = the checked skin pick, when there is one: it comes to one more file, the app's landed skin asset.
 */
export function landingPlan(o: { app: { id: string; label: string }; raw: EditBase; landed: readonly EditAsset[]; picks: readonly EditChange[]; dir: string; skin?: LandingSkin | null }): LandingPlan {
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
  if (o.skin) {
    const { pick, asset, was } = o.skin;
    const now = asset ? landFileText(asset) : null;
    if (!asset || asset.id !== skinLandId(app.id) || !ASSET_ID_RE.test(asset.id)) skipped.push({ id: pick.id, summary: pick.summary, why: pick.skin ? 'That skin does not ship here whole.' : 'Going back to the default has nothing of its own to land.' });
    else if (now === was) skipped.push({ id: pick.id, summary: pick.summary, why: `${app.label} already ships with that skin.` });
    else {
      files.push({ path: landFilePath(dir, asset), was, now });
      done.push({ id: pick.id, at: pick.at, summary: pick.summary });
      done.sort((a, b) => a.id.localeCompare(b.id));
    }
  }
  return { edits, assets, files, done, skipped };
}

/**
 * The merged landing the image's landed tweaks are, or null: what tells a console its tweaks went live. Only a landing
 * that merged counts, and only when the image ships exactly what main held after it (its `landed` set). A branch
 * showing in the sandbox (a landing still in CI, a build that is not main's) is no proof, so nothing is dropped.
 */
export function landedLive(image: readonly EditAsset[], landings: readonly EditLanding[]): EditLanding | null {
  if (!image.length) return null;
  return landings.find((l) => l.state === 'merged' && sameAssets(image, landAssets(l.landed))) ?? null;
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
  // a landing that was taken back (its undo merged) holds its tweaks no more; the undo itself never holds any
  const undone = new Set(landings.filter((l) => l.undo && l.state === 'merged').map((l) => l.undo));
  // latest first: the first landing seen for a tweak is the one that counts
  for (const l of landings) {
    if (l.state === 'failed' || l.state === 'cancelled' || l.undo || undone.has(l.id)) continue;
    for (const c of l.changes) if (!out.has(c.id)) out.set(c.id, l);
  }
  return out;
}

const prWords = (l: Pick<EditLanding, 'pr'>) => (l.pr ? ` (pull request #${l.pr})` : '');

/** Where a send stands, in plain words: sent, testing, live, failed and why, or taken back. Pure. */
export function sendWhere(l: EditLanding): SendView {
  const undo = !!l.undo;
  const [state, words]: [SendState, string] =
    l.state === 'asked' || l.state === 'running' ? ['sent', undo ? 'Taking it back: sent. The VPS starts CI on it within five minutes.' : 'Sent. The VPS puts it on a branch and starts CI within five minutes.']
    : l.state === 'ci' ? (l.back
      ? ['back', `Taking it back before it is live: the VPS closes its pull request within five minutes${prWords(l)}.`]
      : ['testing', `${undo ? 'Taking it back: testing' : 'Testing'}: CI is running${prWords(l)}. It ${undo ? 'is back as it was' : 'goes live'} when CI is green.`])
    : l.state === 'merged' ? (undo ? ['back', `Taken back${prWords(l)}: the live app ships as it did before the last send.`] : ['live', `Live: merged${prWords(l)}. The live app picks it up within minutes.`])
    : l.state === 'failed' ? ['failed', `${undo ? 'Taking it back failed' : 'Failed'}: ${(l.note || 'it did not go through').replace(/\.+$/, '')}.`]
    : ['back', 'Taken back before it was live: nothing of it merged.'];
  return { state, words, landing: l.id, undo, ...(l.pr ? { pr: l.pr } : {}), ...(l.url ? { url: l.url } : {}) };
}

/**
 * The last send of an app (`landings` latest first): `shown` = the landing whose standing the switch says (a send or
 * a take-back); `takeable` = the send that can still be taken back, with how (`cancel` before the VPS started it,
 * `close` while it is on a branch or in CI, `undo` once it is live). Pure.
 */
export function lastSend(landings: readonly EditLanding[]): { shown: EditLanding | null; takeable: { landing: EditLanding; how: 'cancel' | 'close' | 'undo' } | null } {
  const shown = landings.find((l) => l.send?.live === true) ?? null;
  const last = landings.find((l) => l.send?.live === true && !l.undo) ?? null;
  let takeable: { landing: EditLanding; how: 'cancel' | 'close' | 'undo' } | null = null;
  if (last && !last.back) {
    if (last.state === 'asked') takeable = { landing: last, how: 'cancel' };
    else if (last.state === 'running' || last.state === 'ci') takeable = { landing: last, how: 'close' };
    else if (last.state === 'merged' && !landings.some((u) => u.undo === last.id && u.state !== 'failed' && u.state !== 'cancelled')) takeable = { landing: last, how: 'undo' };
  }
  return { shown, takeable };
}

/** The tweaks the switch sends: the checked ones, or every one that can be landed when none is checked. Pure. */
export const sendRows = (rows: readonly MatrixRow[]): MatrixRow[] => (rows.some((r) => r.checked) ? rows.filter((r) => r.checked) : rows.filter((r) => r.landable));

/**
 * The matrix of an app: every logged tweak (latest first) with its checkbox and where it stands. Pure.
 *
 * `skins` = the shell's logged skin picks (latest first): each is a row among the app's own tweaks, in the order they
 * were made. A pick is the shell's, so where it stands is looked up in the landings of every app (`elsewhere`: the
 * other apps' landings); only the latest pick has a checkbox.
 */
export function matrixView(o: { app: { id: string; label: string }; changes: readonly EditChange[]; landings: readonly EditLanding[]; checked: ReadonlySet<string>; open: boolean; skins?: readonly SkinPick[]; elsewhere?: readonly EditLanding[] }): MatrixView {
  const { app } = o;
  const stands = standing(o.landings);
  const skins = o.skins ?? [];
  const skinStands = skins.length ? standing([...o.landings, ...(o.elsewhere ?? [])].sort((a, b) => b.id.localeCompare(a.id))) : stands;
  const latestSkin = skins.reduce<string>((id, p) => (p.id.localeCompare(id) > 0 ? p.id : id), '');
  const skinIds = new Set(skins.map((p) => p.id));
  const act = (id: string, label: string, cmd: string, args: Record<string, unknown>, more: Partial<EditAction> = {}): EditAction =>
    ({ id, label, command: command(cmd), args: { app: app.id, ...args }, address: matrixButtonAddress(app.id, id), ...more });
  type Listed = { id: string; at: string; summary: string; screen: string; piece: string | null; change: MatrixRow['change']; no: string };
  const listed: Listed[] = [
    ...o.changes.filter((c) => !skinIds.has(c.id)).map((c): Listed => ({ id: c.id, at: c.at, summary: c.summary, screen: c.screen.label, piece: c.piece?.name ?? null, change: c.change, no: notLandable(c) })),
    ...skins.map((p): Listed => ({
      id: p.id, at: p.at, summary: p.summary, screen: SKIN_ROW.screen, piece: SKIN_ROW.piece, change: SKIN_ROW.change,
      no: !p.skin ? 'Going back to the default has nothing of its own to land.' : p.id !== latestSkin ? 'A later skin pick took its place.' : '',
    })),
  ].sort((a, b) => b.id.localeCompare(a.id));
  const rows = listed.map((c, i): MatrixRow => {
    const landing = (c.change === SKIN_ROW.change ? skinStands : stands).get(c.id);
    const why = c.no || (landing ? (landing.state === 'merged' ? 'It is landed.' : 'It is in a landing that is on its way.') : '');
    const checked = !why && o.checked.has(c.id);
    const address = matrixRowAddress(app.id, c.id);
    return {
      id: c.id, n: i + 1, at: c.at, summary: c.summary, screen: c.screen, piece: c.piece, change: c.change, checked, landable: !why, ...(why ? { why } : {}),
      state: landing ? landing.state : 'logged', ...(landing ? { landing: { id: landing.id, ...(landing.pr ? { pr: landing.pr } : {}), ...(landing.url ? { url: landing.url } : {}) } } : {}),
      address,
      ...(why ? {} : { toggle: { id: `check-${c.id}`, label: checked ? `Uncheck: ${c.summary}` : `Check: ${c.summary}`, command: command(checked ? LAND_COMMANDS.uncheck : LAND_COMMANDS.check), args: { app: app.id, change: c.id }, address, on: checked } }),
    };
  });
  const checked = rows.filter((r) => r.checked).length;
  const landable = rows.filter((r) => r.landable).length;
  const going = o.landings.find((l) => LAND_OPEN_STATES.includes(l.state)) ?? null;
  const last = going ?? o.landings[0] ?? null;
  const sending = going ? 0 : sendRows(rows).length;
  const { shown, takeable } = lastSend(o.landings);
  const send = shown ? sendWhere(shown) : null;
  const n = (count: number) => `${count} ${count === 1 ? 'change' : 'changes'}`;
  const said = (l: EditLanding) => l.state === 'asked' ? 'asked; the VPS opens its pull request within five minutes'
    : l.state === 'running' ? 'being put on a branch'
    : l.state === 'ci' ? `in CI${l.pr ? ` (pull request #${l.pr})` : ''}; it merges when CI passes`
    : l.state === 'merged' ? `merged${l.pr ? ` (pull request #${l.pr})` : ''}; it ships with the next image`
    : l.state === 'failed' ? `not landed: ${l.note || 'it failed'}` : 'cancelled';
  return {
    $axf: LAND_FRAME, app: app.id, open: o.open, address: matrixAddress(app.id),
    title: `Changes to ${app.label}`,
    hint: !rows.length ? `Nothing in ${app.label} was changed in edit mode yet.`
      : going ? (going.send?.live ? sendWhere(going).words : `A landing is ${said(going)}.`)
      : checked ? `${checked} checked. Send it live sends just ${checked === 1 ? 'that one' : 'those'} to the live app: CI runs then, and ${checked === 1 ? 'it merges' : 'they merge'} when it is green.`
      : `${last ? (last.send?.live ? `${sendWhere(last).words} ` : `The last landing was ${said(last)}. `) : ''}${sending ? `Send it live sends ${sending === 1 ? 'the 1 change' : `all ${sending} changes`} to the live app; check some to send only those.` : 'Nothing is left to send.'}`,
    rows, checked, sending, send,
    bar: {
      address: matrixBarAddress(app.id),
      ...(landable > checked ? { checkAll: act('check-all', 'Check all', LAND_COMMANDS.check, { all: true }, { hint: 'Check every change that can be landed.' }) } : {}),
      ...(checked ? { uncheckAll: act('uncheck-all', 'Uncheck all', LAND_COMMANDS.uncheck, { all: true }) } : {}),
      ...(checked && !going ? { land: act('land', `Land ${checked} ${checked === 1 ? 'change' : 'changes'}`, LAND_COMMANDS.land, {}, { hint: 'Just the checked changes go on a branch and through CI; you are asked about them in the sandbox before they merge.' }) } : {}),
      ...(sending ? { send: act('send-live', 'Send it live', LAND_COMMANDS.send, {}, { hint: `${checked ? `Just the ${n(checked)} checked` : sending === 1 ? 'The 1 change' : `All ${n(sending)}`} go to the live app. Flipping this is your approval of exactly ${sending === 1 ? 'that one' : 'those'}: CI runs now, and nothing merges until it is green.` }) } : {}),
      ...(takeable ? { back: act('send-back', 'Take it back', LAND_COMMANDS.back, {}, { hint: takeable.how === 'undo' ? 'Take the last send back: the live app goes back to how it shipped before it.' : 'Take the last send back before it is live: nothing of it merges.' }) } : {}),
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
  /** the skin preview (amberx-skin-preview@1): its logged picks are rows of every matrix, and land as a skin asset; none = no skin rows */
  skins?: Pick<SkinPreview, 'picks' | 'landAsset' | 'landed'> | null;
  /** which Dev Console this is (its host name), written on a landing */
  host?: () => string;
  /**
   * The host's command that sends the whole build showing in the sandbox live (a plugin's, named by the host: this
   * file knows no plugin). The switch runs it when there is no tweak to send; none = the switch is for tweaks only.
   */
  sendBuild?: string;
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

  /** The shell's logged skin picks, latest first; none without a skin preview, or while its log does not answer. */
  const skinPicks = async (): Promise<SkinPick[]> => {
    if (!o.skins) return [];
    try { return await o.skins.picks(); } catch { return []; }
  };
  /** The landings of every other app: where a skin pick (the shell's, not one app's) stands. */
  const elsewhere = async (appId: string): Promise<EditLanding[]> => {
    const out: EditLanding[] = [];
    for (const a of apps()) if (a.id !== appId) out.push(...(await landings(a.id)));
    return out;
  };
  const viewOf = async (app: ShellApp): Promise<MatrixView> => {
    const skins = await skinPicks();
    return matrixView({
      app, changes: await edit.changes(app.id, EDIT_CHANGES_MAX), landings: await landings(app.id), checked: checked.get(app.id) ?? new Set(), open: open.has(app.id),
      skins, elsewhere: skins.length ? await elsewhere(app.id) : [],
    });
  };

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
    // with nothing checked the switch sends them all: unchecking one from there leaves all the others checked
    if (!to && one && one.landable && !set.size) for (const r of (await viewOf(app)).rows) if (r.landable) set.add(r.id);
    for (const r of rows) { if (to && r.landable) set.add(r.id); else if (!to) set.delete(r.id); }
    if (set.size) checked.set(app.id, set); else checked.delete(app.id);
    const view = await viewOf(app);
    return { app: app.id, checked: view.checked, changes: view.rows.filter((r) => r.checked).map((r) => r.id), message: view.checked ? `${view.checked} ${view.checked === 1 ? 'change is' : 'changes are'} checked.` : 'Nothing is checked.', matrix: view };
  };

  /**
   * Ask for one landing of the picked tweaks. `live` = sent with the one switch: the landing says so, which is his
   * approval of exactly these tweaks (the sandbox gate does not ask him again).
   */
  const ask = async (app: ShellApp, picked: string[], ctx: Parameters<ShellCommandSpec['run']>[1], live: boolean) => {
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
    // the checked skin pick (only the latest has a checkbox): one more file, the app's landed skin asset
    const skinPick = (await skinPicks()).find((p) => picked.includes(p.id)) ?? null;
    let skin: LandingSkin | null = null;
    if (skinPick && o.skins) {
      const path = landSkinPath(o.dir, app.id);
      const shipped = o.skins.landed(app.id);
      let was = shipped ? landFileText(shipped) : null;
      // what main holds: the image's file, or the last merged landing's where the image predates it
      const wrote = all.filter((l) => l.state === 'merged').map((l) => l.files.find((f) => f.path === path)).find(Boolean);
      if (wrote && was === wrote.was && was !== wrote.now) was = wrote.now;
      skin = { pick: skinPick, asset: o.skins.landAsset(app, skinPick), was };
    }
    const plan = landingPlan({ app, raw, landed, picks, dir: o.dir, skin });
    if (!plan.files.length) throw new ShellError('invalid', `Nothing to land: ${plan.skipped.map((s) => s.why)[0] ?? 'the checked changes come to nothing new'}`);
    const s = stamp();
    const landing: EditLanding = {
      $axf: LAND_FRAME, id: s.id, app: app.id, appLabel: app.label, state: 'asked', askedAt: s.at, from: o.host ? o.host() : '', ...(live ? { send: { live: true as const, at: s.at } } : {}),
      title: `${app.label}: land ${plan.done.length} edit-mode ${plan.done.length === 1 ? 'tweak' : 'tweaks'}`,
      changes: plan.done, skipped: plan.skipped, files: plan.files, base: landTexts(landed), landed: landTexts(plan.assets),
    };
    await store(app.id).set(landingPath(landing.id), landing);
    checked.delete(app.id);
    ctx.emit(LAND_EVENT, { app: app.id, landing: landing.id, state: landing.state, ...(live ? { send: true } : {}) });
    return {
      app: app.id, landing: { id: landing.id, state: landing.state, title: landing.title, changes: landing.changes, skipped: landing.skipped, files: landing.files.map((f) => f.path) },
      message: live
        ? `${plan.done.length} ${plan.done.length === 1 ? 'change is' : 'changes are'} sent live${plan.skipped.length ? ` (${plan.skipped.length} left out)` : ''}. ${sendWhere(landing).words} You are not asked again unless the code has to change to merge.`
        : `${plan.done.length} ${plan.done.length === 1 ? 'change is' : 'changes are'} asked to land${plan.skipped.length ? ` (${plan.skipped.length} left out)` : ''}. The VPS opens the pull request within five minutes; it merges when CI passes.`,
      matrix: await viewOf(app),
    };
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
        return ask(app, picked, ctx, false);
      },
    },
    {
      id: LAND_COMMANDS.send, label: 'Send it live', group: 'Edit', address: at('send-live'),
      phrases: ['send it live', 'send them live', 'send the changes live', 'send it to live', 'send it to the live app', 'flip the switch', 'go live'],
      run: async (args, ctx) => {
        const named = args.app !== undefined && args.app !== null && String(args.app).trim() !== '';
        let app: ShellApp | null = null;
        let why: unknown = null;
        try { app = target(args.app); } catch (e) { why = e; }
        const picked = app ? sendRows((await viewOf(app)).rows).map((r) => r.id) : [];
        if (app && picked.length) return ask(app, picked, ctx, true);
        // no tweak to send: the same switch sends the whole build showing in the sandbox (the host says which command)
        if (!named && o.sendBuild) {
          const r = await ctx.run(o.sendBuild);
          if (r.ok) return { ...r, build: true };
          if (r.code !== 'not_available') throw new ShellError(r.code, r.message);
        }
        if (why) throw why;
        throw new ShellError('invalid', `Nothing to send: ${app!.label} has no change that is not already sent or live${o.sendBuild ? ', and no build is waiting in the sandbox' : ''}.`);
      },
    },
    {
      id: LAND_COMMANDS.back, label: 'Take the last send back', group: 'Edit', address: at('send-back'),
      phrases: ['take it back', 'take the last send back', 'take that back', 'undo the send', 'undo the last send', 'take it off live'],
      run: async (args, ctx) => {
        const app = target(args.app);
        const all = await landings(app.id);
        const { takeable, shown } = lastSend(all);
        if (!takeable) throw new ShellError(shown ? 'invalid' : 'not_available', shown ? `The last send of ${app.label} cannot be taken back: ${sendWhere(shown).words}` : `Nothing of ${app.label} was sent live.`);
        const { landing: last, how } = takeable;
        const s = store(app.id);
        const when = clock().toISOString();
        if (how !== 'undo') {
          // before it is live: cancelled here if the VPS has not started it, else the VPS closes its pull request
          const next: EditLanding = how === 'cancel' ? { ...last, state: 'cancelled', back: when, doneAt: when } : { ...last, back: when };
          await s.set(landingPath(last.id), next);
          ctx.emit(LAND_EVENT, { app: app.id, landing: last.id, state: next.state, back: true });
          return { app: app.id, back: last.id, how, message: sendWhere(next).words, matrix: await viewOf(app) };
        }
        // it is live: a landing that puts every file back as it was, sent the same way
        const going = all.find((l) => LAND_OPEN_STATES.includes(l.state));
        if (going) throw new ShellError('invalid', `A landing of ${app.label} is already on its way (${going.state}${going.pr ? `, pull request #${going.pr}` : ''}). One at a time.`);
        const paths = new Set(last.files.map((f) => f.path));
        const later = all.find((l) => l.id.localeCompare(last.id) > 0 && l.state === 'merged' && !l.undo && l.files.some((f) => paths.has(f.path)));
        if (later) throw new ShellError('invalid', `A later landing of ${app.label} changed the same files${later.pr ? ` (pull request #${later.pr})` : ''}: the last send cannot be taken back by itself.`);
        const st = stamp();
        const undo: EditLanding = {
          $axf: LAND_FRAME, id: st.id, app: app.id, appLabel: app.label, state: 'asked', askedAt: st.at, from: o.host ? o.host() : '',
          title: `${app.label}: take back ${last.changes.length} edit-mode ${last.changes.length === 1 ? 'tweak' : 'tweaks'}`,
          changes: last.changes, skipped: [], files: last.files.map((f) => ({ path: f.path, was: f.now, now: f.was })), base: last.landed, landed: last.base,
          send: { live: true, at: st.at }, undo: last.id,
        };
        await s.set(landingPath(undo.id), undo);
        ctx.emit(LAND_EVENT, { app: app.id, landing: undo.id, state: undo.state, back: true });
        return { app: app.id, back: last.id, how, landing: { id: undo.id, state: undo.state, title: undo.title, files: undo.files.map((f) => f.path) }, message: sendWhere(undo).words, matrix: await viewOf(app) };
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
