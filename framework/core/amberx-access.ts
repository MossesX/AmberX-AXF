/**
 * amberx-access@1: who may use what on AmberX. Every route of the host and every command says it here, and what does
 * not say it is not answered (Brett, Dec 26 2026: two users must not get into each other's things or his).
 *
 *   anyone     nobody has to be signed in (the one such route says nothing but "up")
 *   hub        axHub itself, with its own token: never a browser, never a session
 *   internal   the console's host on the internal network only (the file service): no route from outside
 *   everyone   whoever is signed in on axHub, each on what is their own: the owner on his desktop, a user on theirs.
 *              Postgres holds the line between them (amberx-db@1: a user id on every row), so "everyone" never
 *              means "everybody's": it means "your own".
 *   owner      the owner only (a hub admin, Brett). A user who names it is refused with `not_allowed`.
 *
 * Routes: `ROUTES` is every path the host, the file relay and the file service answer. The host looks a path up here
 * before it answers (`routeOf`): a path that is not listed is "nothing here", and a route that says `owner` is refused
 * to a user before anything of it runs. So a new route cannot work until it says who may use it.
 *
 * Commands: a command of the shell itself (`amberx.*`) says who may use it by its family in `SHELL_COMMANDS`, or by
 * its own id where one command of a family differs. A family that is not listed is the owner's and fails the check
 * (`accessFindings`): default deny. A command of an app or a plugin is for whoever the app is for: its manifest's
 * `audience` (amberx-app@1; a plugin that stands on its own says it in its own manifest, amberx-plugin@1), and an app
 * a user installed from a manifest of their own is theirs alone. None said = the owner's, and the check says so.
 *
 * `accessFindings` is the check a build fails on: it is handed the routes the code answers and the commands the two
 * kinds of shell really have, and names every one that does not say who may use it, or that a user has and may not.
 *
 * Pure: no DOM, no Node, no file. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */

export const ACCESS_FRAME = 'amberx-access@1';
export const ACCESS_WHO = Object.freeze(['anyone', 'hub', 'internal', 'everyone', 'owner'] as const);
export type AccessWho = (typeof ACCESS_WHO)[number];
/** The shell's own id (`amberx-shell.ts` SHELL_ID; said again here so this file stands alone). */
export const ACCESS_SHELL = 'amberx';

export interface AccessRoute {
  /** the path as the host is asked it; with `under` every path below it too */
  path: string;
  under?: boolean;
  methods: readonly string[];
  who: AccessWho;
  /**
   * where it is answered: the console's host, its file relay, the file service on the internal network, or the back
   * end's own process before the host (the console's server run with AXF_ROLE=backend, server-role@1)
   */
  at: 'host' | 'relay' | 'files' | 'backend';
  what: string;
}

const READ = Object.freeze(['GET', 'HEAD'] as const);
const route = (path: string, methods: readonly string[], who: AccessWho, at: AccessRoute['at'], what: string, under = false): AccessRoute => Object.freeze({ path, methods, who, at, what, ...(under ? { under: true } : {}) });

/** Every route there is. A path that is not here is not answered. */
export const ROUTES: readonly AccessRoute[] = Object.freeze([
  route('/api/health', READ, 'anyone', 'host', 'whether the host is up: nothing of anybody\'s'),
  route('/healthz', READ, 'anyone', 'backend', 'whether the back end (the console\'s server as AXF_ROLE=backend) is up, and its role: nothing of anybody\'s'),
  route('/framework/rules', READ, 'anyone', 'backend', 'the rules in force, read only, from the rules store (rules-api@1; axHub serves it at axhub.amberxai.com/framework/rules): the framework\'s rules, nothing of anybody\'s'),
  route('/mcp', ['POST'], 'hub', 'host', 'axHub\'s own door, with axHub\'s own token; it acts for the owner under the hub\'s approvals'),
  route('/', READ, 'everyone', 'host', 'the page: your own desktop (a user while AmberX is closed to users, or paused: one plain page)'),
  route('/main.mjs', READ, 'everyone', 'host', 'the page\'s script'),
  route('/page-errors.mjs', READ, 'everyone', 'host', 'what the script imports to log the page\'s own errors'),
  route('/desktop-widget-rules.mjs', READ, 'everyone', 'host', 'what the script imports to lay out the widgets of the desktop: the framework\'s own rules, no data'),
  route('/dropdown.mjs', READ, 'everyone', 'host', 'what the script imports to draw every drop-down: the framework\'s own drop-down (dropdown@1), no data'),
  route('/windows.mjs', READ, 'everyone', 'host', 'what the script imports to draw every dialog: the framework\'s window and dialog library (window-frame@1), bundled whole, no data'),
  route('/polish.mjs', READ, 'everyone', 'host', 'what the script imports for the controls\' motion, depth, glow, loading looks and sounds: the framework\'s polish library (polish@1), bundled whole, no data'),
  route('/axf.css', READ, 'everyone', 'host', 'the framework\'s stylesheet'),
  route('/desktop.css', READ, 'everyone', 'host', 'the desktop\'s layout'),
  route('/look.css', READ, 'everyone', 'host', 'the look you wear: your own pick'),
  route('/skins.css', READ, 'everyone', 'host', 'the Skin Manager\'s cards: every skin in your own list, each wearing its own tokens'),
  route('/fonts', READ, 'everyone', 'host', 'the fonts the skins wear, bundled with the app, each with its licence beside it: the framework\'s own files, no data', true),
  route('/api/shell', READ, 'everyone', 'host', 'your own desktop as data'),
  route('/api/shell/run', ['POST'], 'everyone', 'host', 'run a command of your own shell; each command says who may use it'),
  route('/api/shell/voice', ['POST'], 'everyone', 'host', 'run what was said, on your own shell'),
  route('/api/shell/leave', READ, 'everyone', 'host', 'whether a leave of your own desktop was asked, and whether its tips are open (the page in the AXF Console app asks it every moment)'),
  route('/api/files', ['GET', 'HEAD', 'PUT'], 'everyone', 'relay', 'a file of your own, or a piece of your own upload: the link names its user', true),
  route('/health', READ, 'internal', 'files', 'whether the file service is up'),
  route('/v1', ['GET', 'HEAD', 'PUT', 'POST', 'DELETE'], 'internal', 'files', 'the file service: the console\'s host only, each call with an access for one user, one owner, one file and one use', true),
]);

const cleanPath = (path: unknown): string => String(path ?? '/').split('?')[0]!.replace(/\/+$/, '') || '/';

/** The route a path is, or null: nothing is answered there. `at` narrows it to one of the three places. */
export function routeOf(path: unknown, at?: AccessRoute['at']): AccessRoute | null {
  const p = cleanPath(path);
  for (const r of ROUTES) {
    if (at && r.at !== at) continue;
    // a route with paths under it is those paths: the bare start of them is not a route
    if (r.under ? p.startsWith(`${r.path}/`) : r.path === p) return r;
  }
  return null;
}

/** Whether a route takes this method. */
export const routeTakes = (r: AccessRoute, method: unknown): boolean => r.methods.includes(String(method ?? 'GET').toUpperCase());

/**
 * The shell's own commands, by family (the word after `amberx.`), and the single commands that differ from their
 * family. `everyone` = on your own desktop, in your own rows.
 */
export const SHELL_COMMANDS: Readonly<Record<string, AccessWho>> = Object.freeze({
  // your own desktop: its apps, tiles, dock and windows
  app: 'everyone', apps: 'everyone', desktop: 'everyone', open: 'everyone', pin: 'everyone', unpin: 'everyone',
  tile: 'everyone', tiles: 'everyone', window: 'everyone', windows: 'everyone',
  // your own settings and look: the skin and side, the dock, the windows' bar and buttons, the wallpaper
  settings: 'everyone', skins: 'everyone', appearance: 'everyone', dock: 'everyone', wallpaper: 'everyone',
  // offering a copy of a skin to everybody, and the skin a new account starts with, are the owner's
  'skins.offer': 'owner', 'skins.starter': 'owner',
  // the tips of your own desktop; whether everybody else gets them is the owner's
  tips: 'everyone', 'tips.users': 'owner',
  // the widgets of your own desktop: which are on, where, how big, their own settings
  widget: 'everyone', widgets: 'everyone',
  // your own title bar of each app: what is in it, its order, back to the app's own (desktop-titlebar-edits@1)
  titlebar: 'everyone',
  // your own Polish: calm to loud, motion, glow and sounds (polish-panel@1), each person's own
  polish: 'everyone',
  // what goes wrong on your own page, logged under your own id
  page: 'everyone',
  // your own files; the store's housekeeping is the owner's (below)
  files: 'everyone',
  'files.usage': 'owner', 'files.share': 'owner', 'files.unshare': 'owner', 'files.shares': 'owner',
  'files.limit': 'owner', 'files.warn': 'owner', 'files.reserve': 'owner', 'files.orphans': 'owner', 'files.orphans.remove': 'owner',
  'files.warnings': 'owner', 'files.warnings.clear': 'owner', 'files.sweep': 'owner',
  // the owner's own: accounts and people, who may use AmberX, the rules, which console this is, changing how apps ship
  accounts: 'owner', people: 'owner', users: 'owner', rules: 'owner', host: 'owner', edit: 'owner',
});

/** Who may use a command of the shell itself (`amberx.<family>…`), or null when it does not say. */
export function shellCommandWho(id: unknown): AccessWho | null {
  const text = typeof id === 'string' ? id : '';
  if (!text.startsWith(`${ACCESS_SHELL}.`)) return null;
  const local = text.slice(ACCESS_SHELL.length + 1);
  if (Object.hasOwn(SHELL_COMMANDS, local)) return SHELL_COMMANDS[local]!;
  const family = local.split('.')[0]!;
  return Object.hasOwn(SHELL_COMMANDS, family) ? SHELL_COMMANDS[family]! : null;
}

/** Whether a user may run this command of the shell: only one that says it is for everyone. */
export const userMayRunShell = (id: unknown): boolean => shellCommandWho(id) === 'everyone';

/** A command as a shell lists it: its id and the app or plugin (or the shell) it belongs to. */
export interface AccessCommand { id: string; owner: string }

export interface AccessFacts {
  /** the paths the code answers, as its own text names them (a prefix ends in `/`) */
  paths?: readonly string[];
  /** every command of the owner's shell */
  owner: readonly AccessCommand[];
  /** every command of a user's shell */
  user: readonly AccessCommand[];
  /**
   * who each app and each plugin on its own is for, as its manifest says (`owner`, `everyone`), or '' when it does
   * not say; a plugin of an app is for whoever its app is for
   */
  audience: Readonly<Record<string, string>>;
  /** the ids of apps a user installed from a manifest of their own: theirs alone */
  own?: readonly string[];
}

export interface AccessFinding { kind: 'route' | 'command' | 'audience'; id: string; message: string }

/**
 * What does not say who may use it, or is in a user's hands and may not be. Empty = every route and every command
 * says who may use it and no user has anything of the owner's.
 */
export function accessFindings(f: AccessFacts): AccessFinding[] {
  const out: AccessFinding[] = [];
  for (const raw of f.paths ?? []) {
    const p = raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
    // (the code may name a route whole, the start of several, or the start of the paths under one)
    if (!routeOf(p) && !ROUTES.some((r) => r.path.startsWith(`${p}/`) || (r.under && r.path === p))) out.push({ kind: 'route', id: raw, message: `the route ${raw} does not say who may use it: add it to ROUTES (amberx-access@1) with who it is for` });
  }
  for (const r of ROUTES) if (!(ACCESS_WHO as readonly string[]).includes(r.who) || !r.what.trim() || !r.methods.length) out.push({ kind: 'route', id: r.path, message: `the route ${r.path} must say who may use it, how it is asked and what it is` });
  const own = new Set(f.own ?? []);
  const whoOf = (c: AccessCommand): AccessWho | null => {
    if (c.owner === ACCESS_SHELL) return shellCommandWho(c.id);
    if (own.has(c.owner)) return 'everyone';
    const a = f.audience[c.owner];
    return a === 'owner' || a === 'everyone' ? a : null;
  };
  const said = new Set<string>();
  for (const c of f.owner) {
    if (whoOf(c)) continue;
    const key = c.owner === ACCESS_SHELL ? `${ACCESS_SHELL}.${c.id.slice(ACCESS_SHELL.length + 1).split('.')[0]}` : c.owner;
    if (said.has(key)) continue;
    said.add(key);
    out.push(c.owner === ACCESS_SHELL
      ? { kind: 'command', id: c.id, message: `the shell's "${key}" commands (${c.id}) do not say who may use them: add the family to SHELL_COMMANDS (amberx-access@1)` }
      : { kind: 'audience', id: c.owner, message: `${c.owner} does not say who it is for: its manifest needs "audience": "owner" or "everyone"` });
  }
  for (const c of f.user) {
    const who = whoOf(c);
    if (who === 'everyone') continue;
    out.push({ kind: 'command', id: c.id, message: who === null ? `a user's shell has ${c.id}, which does not say who may use it` : `a user's shell has ${c.id}, which is the owner's` });
  }
  return out;
}
