/**
 * desktop-titlebar-edits@1: the person's own title bars, kept on axHub (Brett, Dec 31 2026: each app's title bar is
 * his to change, per app: add, take off, show, hide, reorder, and back to the app's own).
 *
 * What is kept is `TitleBarEdits` (core/desktop-titlebar.ts): app or plugin id -> the person's edits of its bar, in
 * order. One row in the shell's own part of the store on axHub (`TITLE_BAR_EDITS_DOC`), which is the signed-in
 * person's own store, so two people never share a bar and nothing is kept in the page, the app or the browser.
 *
 * Every change is one of the shell's commands (`amberx.titlebar.*`; said as "add the clock to the Notes title bar",
 * "hide the count in the title bar", "reset the Notes title bar"), so it is done the same way by a tap in an app's
 * settings (its Title bar section, apps/devconsole/desk/titlebar-settings.mjs), by voice through Phone Connect, REST
 * and MCP. Each answers the edits as they are now (`titleBarEdits`), so the page brings the open window's bar up to
 * them at once, in place (the window library merges them with `mergeTitleBarEdits`).
 *
 * The window's own buttons (Close, Minimize, Maximize) are never a piece: no edit can name, move or cover them
 * (`normalizeTitleBarPiece` refuses their ids, and the model places them first).
 *
 * Pure but for the store it is given. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { DESKTOP_ADDRESS } from './amberx-desktop';
import { SHELL_STORE_OWNER, ShellError, type AmberxShell, type ShellCommandSpec, type ShellStore, type ShellStoreSource } from './amberx-shell';
import {
  TITLE_BAR_EDITS_DOC, TITLE_BAR_KINDS, TITLE_BAR_SLOTS, mergeTitleBarEdits, normalizeTitleBarEdits, normalizeTitleBarPiece, titleBarOwnLayout, withTitleBarEdit, withoutTitleBarEdits,
  type TitleBarEdit, type TitleBarEdits, type TitleBarKind, type TitleBarPieceInput, type TitleBarSlot,
} from './desktop-titlebar';

export const TITLE_BAR_EDITS_MODULE = 'desktop-titlebar-edits@1';

/** The shell's commands for the person's own title bars (registered as `amberx.<id>`). */
export const TITLE_BAR_EDIT_COMMANDS = Object.freeze({
  edits: 'titlebar.edits', add: 'titlebar.add', remove: 'titlebar.remove', hide: 'titlebar.hide', show: 'titlebar.show', move: 'titlebar.move', reset: 'titlebar.reset',
} as const);

/** What each kind of piece is called, in a list and when it is said. */
export const TITLE_BAR_KIND_WORDS: Readonly<Record<TitleBarKind, { label: string; hint: string; said: readonly string[] }>> = Object.freeze({
  'logo-name': { label: 'Logo and name', hint: 'The app\'s logo and its name.', said: ['logo and name', 'logo', 'name', 'app name'] },
  title: { label: 'Title', hint: 'What is open in the app: the photo, plan or file. It changes as you open things.', said: ['title', 'changing title', 'what is open'] },
  badge: { label: 'Status badge', hint: 'A word that says how things stand, with its colour.', said: ['status badge', 'badge', 'status'] },
  count: { label: 'Count', hint: 'A number the app keeps up to date.', said: ['count', 'counter', 'number'] },
  progress: { label: 'Progress', hint: 'How far something the app is doing has got.', said: ['progress', 'progress bar'] },
  clock: { label: 'Clock', hint: 'The time, brought up to the minute.', said: ['clock', 'time'] },
  search: { label: 'Search box', hint: 'Search the app from its title bar.', said: ['search box', 'search'] },
  button: { label: 'Button', hint: 'One of the app\'s own commands, one press away.', said: ['button'] },
  menu: { label: 'Menu', hint: 'A menu of the app\'s own commands.', said: ['menu'] },
  widget: { label: 'Banner widget', hint: 'Any banner widget the framework has.', said: ['widget', 'banner widget'] },
  account: { label: 'Account', hint: 'Who is signed in.', said: ['account', 'account icon', 'profile'] },
  gear: { label: 'Settings gear', hint: 'Opens the app\'s settings.', said: ['settings gear', 'gear', 'settings'] },
});
export const TITLE_BAR_SLOT_WORDS: Readonly<Record<TitleBarSlot, string>> = Object.freeze({ left: 'Left', middle: 'Middle', right: 'Right' });

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export interface TitleBarEditsRunning {
  readonly frame: typeof TITLE_BAR_EDITS_MODULE;
  /** every app's edits of the signed-in person */
  all(): Promise<TitleBarEdits>;
  dispose(): void;
}

/**
 * The commands, kept in the shell's part of the store. `store` is the host's per-person store (none = the shell's
 * database); with neither, a change answers `not_available` and nothing is kept anywhere else.
 */
export function createTitleBarEdits(o: { shell: AmberxShell; store?: ShellStoreSource }): TitleBarEditsRunning {
  const { shell } = o;
  const { cleanPhrase } = shell.engines.get('console-control-voice');
  const store = (): ShellStore | null => (o.store ? o.store(SHELL_STORE_OWNER) ?? null : shell.db ? shell.db.store(SHELL_STORE_OWNER) : null);
  const unavailable = (e: unknown) => (e instanceof ShellError && e.code === 'not_available') || (e as { code?: unknown } | null)?.code === 'unavailable';

  const all = async (): Promise<TitleBarEdits> => {
    let d: unknown = null;
    try { d = await store()?.value(TITLE_BAR_EDITS_DOC, null); } catch (e) { if (!unavailable(e)) throw e; }
    return normalizeTitleBarEdits(isObj(d) ? d.apps : null);
  };
  const save = async (next: TitleBarEdits) => {
    const s = store();
    if (!s) throw new ShellError('not_available', 'the store on axHub is not available here: a title bar cannot be changed');
    if (Object.keys(next).length) await s.set(TITLE_BAR_EDITS_DOC, { $axf: TITLE_BAR_EDITS_MODULE, apps: next });
    else if ((await s.value(TITLE_BAR_EDITS_DOC, null)) !== null) await s.delete(TITLE_BAR_EDITS_DOC);
  };

  /** The app whose bar it is: named (`app`), said ("the Notes title bar"), else the one in front. */
  const appOf = async (args: Record<string, unknown>): Promise<{ id: string; label: string; rest: string }> => {
    const apps = shell.apps();
    const said = cleanPhrase(args.words ?? '');
    if (typeof args.app === 'string') {
      const a = apps.find((x) => x.id === args.app);
      if (!a) throw new ShellError('invalid', `No app or plugin "${args.app}" is installed.`);
      return { id: a.id, label: a.label, rest: said };
    }
    const byName = [...apps].sort((a, b) => b.label.length - a.label.length).find((a) => ` ${said} `.includes(` ${cleanPhrase(a.label)} `));
    if (byName) return { id: byName.id, label: byName.label, rest: ` ${said} `.replace(` ${cleanPhrase(byName.label)} `, ' ').trim() };
    const ws = await shell.workspace();
    const top = ws.windows.find((w) => (w as { key?: string }).key === ws.focusedWindow || w.app === ws.focusedWindow) ?? null;
    const a = top ? apps.find((x) => x.id === top.app) : null;
    if (!a) throw new ShellError('invalid', 'Say whose title bar: an app is named, or one is open in front.');
    return { id: a.id, label: a.label, rest: said };
  };
  /** A kind of piece from what was said ("the clock"). */
  const kindSaid = (said: string): TitleBarKind | null => {
    const w = ` ${said.replace(/\b(?:the|a|an|title bar|titlebar|bar|of|in|on|off|to|from|its|s)\b/g, ' ').replace(/\s+/g, ' ').trim()} `;
    const all = TITLE_BAR_KINDS.flatMap((k) => TITLE_BAR_KIND_WORDS[k].said.map((s) => [k, s] as const)).sort((a, b) => b[1].length - a[1].length);
    return all.find(([, s]) => w.includes(` ${s} `))?.[0] ?? null;
  };
  const slotSaid = (said: string): TitleBarSlot | null => (TITLE_BAR_SLOTS as readonly string[]).find((s) => ` ${said} `.includes(` ${s} `)) as TitleBarSlot | undefined ?? (/\bcent(?:er|re)\b/.test(said) ? 'middle' : null);
  const idOf = (args: Record<string, unknown>, rest: string): string => {
    if (typeof args.id === 'string' && ID.test(args.id)) return args.id;
    const k = kindSaid(rest);
    if (k) return k;
    throw new ShellError('invalid', 'Say which piece of the title bar: the clock, the count, the search box, …');
  };
  const answer = async (message: string, app: string | null, more: Record<string, unknown> = {}) => ({ ...more, ...(app ? { app } : {}), titleBarEdits: await all(), message });
  const change = async (app: { id: string; label: string }, edit: TitleBarEdit, message: string) => {
    const next = withTitleBarEdit(await all(), app.id, edit);
    await save(next);
    return answer(message, app.id, { edit });
  };

  const C = TITLE_BAR_EDIT_COMMANDS;
  const at = (fn: string) => `${DESKTOP_ADDRESS}/function:titlebar-${fn}`;
  const pieceName = (id: string) => (TITLE_BAR_KIND_WORDS[id as TitleBarKind]?.label ?? id).toLowerCase();
  const specs: ShellCommandSpec[] = [
    {
      id: C.edits, label: 'Say how each title bar was changed', group: 'Title bar', address: at('edits'), effect: 'read',
      phrases: ['title bar changes', 'how did i change the title bars', 'my title bars'],
      run: async () => { const e = await all(); const n = Object.keys(e).length; return { titleBarEdits: e, message: n ? `${n} title bar${n === 1 ? ' is' : 's are'} your own.` : 'Every title bar is its app\'s own.' }; },
    },
    {
      id: C.add, label: 'Add a piece to an app\'s title bar', group: 'Title bar', address: at('add'), takes: 'app, piece (a kind or { kind, … }), slot, before',
      phrases: ['add * title bar', 'put * title bar', 'title bar add *'],
      run: async (args) => {
        const app = await appOf(args);
        const piece: TitleBarPieceInput | null = isObj(args.piece) || typeof args.piece === 'string' ? args.piece as TitleBarPieceInput : kindSaid(app.rest);
        const p = piece ? normalizeTitleBarPiece(piece, 'person') : null;
        if (!p) throw new ShellError('invalid', `Say what to add: ${TITLE_BAR_KINDS.map((k) => TITLE_BAR_KIND_WORDS[k].label.toLowerCase()).join(', ')}.`);
        if (p.kind === 'button' && !p.command) throw new ShellError('invalid', 'A button runs one of the app\'s commands: say which.');
        if (p.kind === 'search' && !p.command) throw new ShellError('invalid', 'A search box sends what is typed to one of the app\'s commands: say which.');
        if (p.kind === 'menu' && !p.items?.length) throw new ShellError('invalid', 'A menu lists the commands it holds.');
        if (p.kind === 'widget' && !p.widget) throw new ShellError('invalid', 'A widget names the banner widget it is.');
        // a piece already in the bar (the app's own, or added before) is not added twice
        const info = shell.apps().find((a) => a.id === app.id);
        const edits = await all();
        const bar = mergeTitleBarEdits(titleBarOwnLayout((info?.titleBar ?? null) as never, null), edits[app.id] ?? [], null);
        if (TITLE_BAR_SLOTS.some((s) => bar[s].some((x) => x.id === p.id))) return answer(`The ${pieceName(p.kind)} is in ${app.label}'s title bar already.`, app.id, { already: true });
        const slot = (TITLE_BAR_SLOTS as readonly unknown[]).includes(args.slot) ? args.slot as TitleBarSlot : slotSaid(app.rest) ?? 'right';
        const before = typeof args.before === 'string' && ID.test(args.before) ? args.before : null;
        return change(app, { op: 'add', piece: piece!, slot, ...(before ? { before } : {}) }, `The ${pieceName(p.kind)} is in ${app.label}'s title bar, on the ${slot === 'middle' ? 'middle' : slot}.`);
      },
    },
    {
      id: C.remove, label: 'Take a piece off an app\'s title bar', group: 'Title bar', address: at('remove'), effect: 'remove', takes: 'app, id',
      phrases: ['take * title bar', 'remove * title bar', 'title bar remove *'],
      run: async (args) => { const app = await appOf(args); const id = idOf(args, app.rest); return change(app, { op: 'remove', id }, `The ${pieceName(id)} is off ${app.label}'s title bar. Back to the app's own puts it back.`); },
    },
    {
      id: C.hide, label: 'Hide a piece of an app\'s title bar', group: 'Title bar', address: at('hide'), takes: 'app, id',
      phrases: ['hide * title bar', 'title bar hide *'],
      run: async (args) => { const app = await appOf(args); const id = idOf(args, app.rest); return change(app, { op: 'hide', id }, `The ${pieceName(id)} is hidden in ${app.label}'s title bar.`); },
    },
    {
      id: C.show, label: 'Show a hidden piece of an app\'s title bar', group: 'Title bar', address: at('show'), takes: 'app, id',
      phrases: ['unhide * title bar', 'show * title bar again', 'title bar show *'],
      run: async (args) => { const app = await appOf(args); const id = idOf(args, app.rest); return change(app, { op: 'show', id }, `The ${pieceName(id)} shows in ${app.label}'s title bar again.`); },
    },
    {
      id: C.move, label: 'Move a piece of an app\'s title bar', group: 'Title bar', address: at('move'), takes: 'app, id, slot, before',
      phrases: ['move * title bar', 'title bar move *'],
      run: async (args) => {
        const app = await appOf(args);
        const id = idOf(args, app.rest);
        const slot = (TITLE_BAR_SLOTS as readonly unknown[]).includes(args.slot) ? args.slot as TitleBarSlot : slotSaid(app.rest);
        const before = typeof args.before === 'string' && ID.test(args.before) ? args.before : null;
        if (!slot && !before && args.before !== null) throw new ShellError('invalid', 'Say where to: the left, the middle or the right.');
        return change(app, { op: 'move', id, ...(slot ? { slot } : {}), ...(before ? { before } : {}) }, `The ${pieceName(id)} moved in ${app.label}'s title bar.`);
      },
    },
    {
      id: C.reset, label: 'Put an app\'s title bar back to the app\'s own', group: 'Title bar', address: at('reset'), takes: 'app',
      phrases: ['put the title bar back', 'reset the title bar', 'reset * title bar', 'put * title bar back', 'title bar back to its own *'],
      run: async (args) => {
        const app = await appOf(args);
        await save(withoutTitleBarEdits(await all(), app.id));
        return answer(`${app.label}'s title bar is the app's own again.`, app.id);
      },
    },
  ];
  const extended = shell.extend(specs);
  if (!extended.ok) throw new ShellError(extended.code, `the title bars could not add their commands: ${extended.message}`);
  // an app that leaves takes the person's edits of its bar with it
  const offs = [shell.on('app.uninstalled', (d) => {
    const id = isObj(d) && typeof d.id === 'string' ? d.id : '';
    if (!id) return;
    void all().then((e) => (e[id] ? save(withoutTitleBarEdits(e, id)) : undefined)).catch(() => { /* kept as it was; the edits of an app that is gone do nothing */ });
  })];
  return Object.freeze({ frame: TITLE_BAR_EDITS_MODULE, all, dispose: () => { for (const off of offs) off(); } });
}
