/**
 * amberx-users@1: every signed-in account has a desktop of its own (Brett, Dec 26 2026).
 *
 * Which apps and plugins are installed, the icons and their places, the dock, the open windows, the skin and the
 * colour theme, and every app's settings are each account's own. The owner (a hub admin, Brett) keeps the desktop the
 * console has always had. A user gets a desktop of their own, made for them and nobody else:
 *
 *   their own shell        one AmberX shell per account (`UserDesks`): its windows, dock, tiles, the screen showing and
 *                          every open menu or preview are that account's, in memory and walled off by construction.
 *   their own rows         everything it saves goes to Postgres on axHub under the account's user id (amberx-db@1
 *                          version 4, row level security): the list of installed apps, the arrangement, the pins, the
 *                          look (axHub's appearance document), every app's settings. Installing or removing an app
 *                          changes that account's rows and nothing else.
 *   a clean start          a new account starts with no app but the short starter set Brett chose (`starter`, eight at
 *                          most), and only on its first visit: what it removes later stays removed.
 *   what it builds         an app an account installs from a manifest of its own is on its desktop and nobody else's,
 *                          until Brett shares it (`shared`): then every account may install it.
 *   never Brett's tools    an app is the owner's unless its manifest says `"audience": "everyone"` (amberx-app@1). The
 *                          Dev Console, the Sandbox, Rules, the Pipeline, the server screens and the shell's own owner
 *                          commands are never in a user's shell, never offered to one, and a user who names them (a
 *                          command, a phrase, an app, an address) is refused with `not_allowed`, not merely shown
 *                          nothing (`ownerRefusal`).
 *
 * The owner decides, with commands of the shell (`amberx.users.*`, owner only: they are not in any user's shell): whether
 * AmberX is open to users at all (closed by default: a user gets the "not ready" page, as before), the starter set,
 * and what is shared. The decision is one row in the console's own rows (`users.json`). The Dev Console's settings
 * show it as a section (`usersSection`), every press a command.
 *
 * Pure apart from what is handed in: no DOM, no Node, no file. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { userMayRunShell } from './amberx-access';
import { APP_FRAME, appManifestProblems, openToUsers, type AppManifest, type AppRegistry } from './amberx-apps';
import { DESKTOP_ADDRESS, findApp } from './amberx-desktop';
import { settingAddress, settingsButtonAddress, settingsPart, type SettingsAction, type SettingsItem, type SettingsSection } from './amberx-settings';
import { SHELL_ID, ShellError, type AmberxShell, type ShellApp, type ShellCommandSpec, type ShellStore } from './amberx-shell';
import type { SettingsLevel } from './engines/settingsui';

export const USERS_FRAME = 'amberx-users@1';
/** Where the owner's decision is kept, in the console's own rows of the shell's part of the store. */
export const USERS_DOC = 'users.json';
/** A short starter set: no more than this many apps. */
export const USERS_STARTER_MAX = 8;
/** What a user is answered when they name something of the owner's. */
export const NOT_ALLOWED_CODE = 'not_allowed';
/** The commands as the shell registers them (`amberx.<id>`): the owner's, in no user's shell. */
export const USERS_COMMANDS = Object.freeze({
  status: 'users.status', open: 'users.open', close: 'users.close',
  starterAdd: 'users.starter.add', starterRemove: 'users.starter.remove',
  share: 'users.share', unshare: 'users.unshare', apps: 'users.apps',
} as const);
/** The Users section of the Dev Console's settings. */
export const USERS_SECTION = 'users';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const command = (id: string) => `${SHELL_ID}.${id}`;

/* ================================================================== the owner's decision */

/** An app an account built that Brett shared: every account may install it from then on. */
export interface SharedApp { manifest: AppManifest; /** the account that built it */ by: string; byName: string; at: string }

export interface UsersPolicy {
  $axf: typeof USERS_FRAME;
  /** whether users get a desktop at all; closed = the "not ready" page */
  open: boolean;
  /** what a new account's desktop starts with: app ids, in order */
  starter: string[];
  shared: SharedApp[];
}

export const closedPolicy = (): UsersPolicy => ({ $axf: USERS_FRAME, open: false, starter: [], shared: [] });

/** Any saved value as the decision: what is not sound is left out, so a bad row never opens anything. */
export function normalizeUsersPolicy(raw: unknown): UsersPolicy {
  if (!isObj(raw) || raw.$axf !== USERS_FRAME) return closedPolicy();
  const starter: string[] = [];
  for (const id of Array.isArray(raw.starter) ? raw.starter : []) if (typeof id === 'string' && ID_RE.test(id) && !starter.includes(id) && starter.length < USERS_STARTER_MAX) starter.push(id);
  const shared: SharedApp[] = [];
  for (const s of Array.isArray(raw.shared) ? raw.shared : []) {
    if (!isObj(s) || appManifestProblems(s.manifest).length) continue;
    const m = s.manifest as AppManifest;
    if (shared.some((x) => x.manifest.id === m.id)) continue;
    shared.push({ manifest: { ...m, audience: 'everyone' }, by: String(s.by ?? ''), byName: String(s.byName ?? ''), at: String(s.at ?? '') });
  }
  return { $axf: USERS_FRAME, open: raw.open === true, starter, shared };
}

/**
 * The manifests a user's desktop may install: the host's apps that are for everyone, then the apps Brett shared. An
 * app of the owner's is never in it, whatever the starter set or a shared copy says.
 */
export function userCatalog(hostCatalog: readonly unknown[], policy: UsersPolicy): AppManifest[] {
  const out: AppManifest[] = [];
  const owners = new Set<string>();
  for (const m of hostCatalog) {
    if (appManifestProblems(m).length) continue;
    const id = (m as AppManifest).id;
    if (!openToUsers(m)) { owners.add(id); continue; }
    if (!out.some((x) => x.id === id)) out.push(m as AppManifest);
  }
  for (const s of policy.shared) if (!owners.has(s.manifest.id) && !out.some((x) => x.id === s.manifest.id)) out.push({ ...s.manifest, audience: 'everyone' });
  return out;
}

/** The starter set as it is installed: only ids a user may have, in Brett's order. */
export const starterOf = (policy: UsersPolicy, catalog: readonly AppManifest[]): string[] =>
  policy.starter.filter((id) => catalog.some((m) => m.id === id)).slice(0, USERS_STARTER_MAX);

/** The decision, kept as one row of the console's own; the last one read is held for what must answer at once. */
export interface UsersPolicyStore {
  get(): Promise<UsersPolicy>;
  set(next: UsersPolicy): Promise<UsersPolicy>;
  /** the last one read or saved (closed until the first read) */
  last(): UsersPolicy;
}

export function createUsersPolicy(o: {
  /** the shell's part of the store on axHub; null = no database here (then users stay out) */
  store: () => ShellStore | null | undefined;
  /** runs a read or a save as the console itself: the decision is the console's row, whoever asks */
  asConsole?: <T>(run: () => Promise<T>) => Promise<T>;
}): UsersPolicyStore {
  let last = closedPolicy();
  const asConsole = o.asConsole ?? (<T>(run: () => Promise<T>) => run());
  return {
    async get() {
      const s = o.store();
      if (!s) return (last = closedPolicy());
      try { last = normalizeUsersPolicy(await asConsole(() => s.value(USERS_DOC, null))); } catch { last = closedPolicy(); }
      return last;
    },
    async set(next) {
      const s = o.store();
      if (!s) throw new ShellError('not_available', 'There is no database here, so who may use AmberX cannot be saved.');
      const clean = normalizeUsersPolicy(next);
      await asConsole(() => s.set(USERS_DOC, clean));
      return (last = clean);
    },
    last: () => last,
  };
}

/* ================================================================== a desktop per account */

/** One account's desktop: its own shell and everything drawn on it. */
export interface UserWorld {
  shell: AmberxShell;
  apps: AppRegistry;
  /** what else was made for it (settings, the skin preview), let go of with it */
  dispose(): void;
  [part: string]: unknown;
}

export interface UserDesks {
  /** the desktop of one account, made on its first request (once, however many ask at the same moment) */
  world(account: string): Promise<UserWorld>;
  /** let go of one account's desktop, or of every one (nothing saved is touched) */
  drop(account?: string): void;
  /** the accounts whose desktop is held now */
  held(): string[];
}

export function createUserDesks(o: {
  make(account: string): Promise<UserWorld>;
  /** an account not seen for this long is let go of (ms; default 30 minutes) */
  idleMs?: number;
  /** at most this many held at once; the one seen longest ago goes first (default 200) */
  max?: number;
  now?: () => number;
}): UserDesks {
  const idleMs = o.idleMs ?? 30 * 60_000;
  const max = Math.max(1, o.max ?? 200);
  const now = o.now ?? (() => Date.now());
  const held = new Map<string, { at: number; world: Promise<UserWorld> }>();
  const letGo = (account: string) => {
    const h = held.get(account);
    if (!h) return;
    held.delete(account);
    void h.world.then((w) => { try { w.dispose(); } catch { /* its own trouble */ } }, () => undefined);
  };
  const tidy = (t: number) => {
    for (const [a, h] of held) if (t - h.at > idleMs) letGo(a);
    while (held.size > max) letGo([...held.entries()].sort((x, y) => x[1].at - y[1].at)[0]![0]);
  };
  return {
    async world(account) {
      if (typeof account !== 'string' || !account) throw new ShellError('invalid', 'A desktop is made for an account.');
      const t = now();
      tidy(t);
      let h = held.get(account);
      if (!h) {
        h = { at: t, world: o.make(account) };
        held.set(account, h);
        // one that could not be made is not kept: the next request tries again
        h.world.catch(() => { if (held.get(account) === h) held.delete(account); });
        tidy(t);
      }
      h.at = t;
      return h.world;
    },
    drop(account) { for (const a of account === undefined ? [...held.keys()] : [account]) letGo(a); },
    held: () => [...held.keys()],
  };
}

/* ================================================================== what a user may never reach */

/** What the refusal is checked against: the owner's own shell, and the user's. */
export interface RefusalSides {
  owner: Pick<AmberxShell, 'apps' | 'commands' | 'match'>;
  user: Pick<AmberxShell, 'apps' | 'commands' | 'match'>;
  /** the ids of the apps a user may have (`userCatalog`) */
  open: ReadonlySet<string>;
}

/** The app an app or plugin id belongs to: itself for an app, its app for a plugin. */
const topOf = (apps: readonly ShellApp[], id: string) => { const a = apps.find((x) => x.id === id); return a?.kind === 'plugin' && a.app ? a.app : id; };

/** The ids (apps and plugins) of the owner's shell a user may never have. */
export function ownerOnlyIds(s: RefusalSides): Set<string> {
  const all = s.owner.apps();
  return new Set(all.filter((a) => !s.open.has(topOf(all, a.id))).map((a) => a.id));
}

const said = (label: string) => `${label} is Brett's own and is not open to your account.`;

/**
 * Why a user may not run this, or null when nothing in it is the owner's. A command the owner's shell has and the
 * user's has not, of the shell itself or of an app a user may never have; an app, a plugin or an address of one named
 * in its arguments; an app manifest that would take the id of one. Never the owner's data: only ids and labels.
 */
export function ownerRefusal(s: RefusalSides, commandId: unknown, args: Record<string, unknown> = {}): string | null {
  const id = typeof commandId === 'string' ? commandId : '';
  const mine = new Set(s.user.commands().map((c) => c.id));
  const theirs = s.owner.commands().find((c) => c.id === id);
  const ownerIds = ownerOnlyIds(s);
  const ownerApps = s.owner.apps().filter((a) => ownerIds.has(a.id));
  // a command of the shell itself runs for a user only where it says it is for everyone (amberx-access@1): one that
  // is the owner's, or that does not say, is refused whether or not it ever got into a user's shell
  if (id.startsWith(`${SHELL_ID}.`) && !userMayRunShell(id)) {
    const known = theirs ?? s.user.commands().find((c) => c.id === id);
    if (known) return said(`"${known.label}"`);
  }
  if (theirs && !mine.has(id)) {
    if (theirs.owner === SHELL_ID) return said(`"${theirs.label}"`);
    if (ownerIds.has(theirs.owner)) return said(ownerApps.find((a) => a.id === theirs.owner)?.label ?? theirs.label);
  }
  // an app or a plugin named by id or by what was said to a command of the shell (open, close, pin, its settings…),
  // that the user's own desktop does not have; the words said to an app's own command are that app's to read
  const shellCommand = id.startsWith(`${SHELL_ID}.`) || !mine.has(id);
  for (const v of shellCommand ? [args.app, args.owner, args.plugin, args.words] : []) {
    if (typeof v !== 'string' || !v.trim()) continue;
    if (findApp(s.user.apps(), v)) continue;
    const direct = ownerApps.find((a) => a.id === v.trim());
    const hit = direct ?? findApp(ownerApps, v);
    if (hit) return said(hit.label);
  }
  // an address (console-control@1) of an owner's app, plugin or command: any of its segments naming one
  for (const v of [args.address, args.target, args.at]) {
    if (typeof v !== 'string' || !v) continue;
    for (const part of v.split(/[/:#=?&]/)) {
      const hit = ownerApps.find((a) => part === a.id || part.startsWith(`${a.id}.`));
      if (hit) return said(hit.label);
    }
  }
  // a manifest of the user's own may not take the id of one of the owner's
  if (isObj(args.manifest) && typeof args.manifest.id === 'string') {
    const hit = ownerApps.find((a) => a.id === (args.manifest as { id: string }).id);
    if (hit) return `That id is taken by ${hit.label}, which is Brett's own. Give your app an id of its own.`;
  }
  return null;
}

/** Why what a user said may not run (it means something of the owner's), or null. */
export function ownerVoiceRefusal(s: RefusalSides, text: unknown): string | null {
  const m = s.user.match(text);
  // what the user's own shell makes of it counts when it is sure: an exact phrase, an app's own words, or a shell
  // phrase whose words name an app on their desktop ("show *" with words naming nothing of theirs is not sure)
  const words = typeof m?.args.words === 'string' ? m.args.words : '';
  const sure = !!m && (!words || !m.command.startsWith(`${SHELL_ID}.`) || !!findApp(s.user.apps(), words));
  if (m && sure && !ownerRefusal(s, m.command, m.args)) return null;
  const theirs = s.owner.match(text);
  if (theirs) { const r = ownerRefusal(s, theirs.command, theirs.args); if (r) return r; }
  return m ? ownerRefusal(s, m.command, m.args) : null;
}

/* ================================================================== the owner's commands */

/** An account and the apps on its desktop, as the owner's list shows them. */
export interface AccountApps { account: string; name: string; apps: AppManifest[] }

export interface UsersCommandsOptions {
  policy: UsersPolicyStore;
  /** the manifests the host ships (every one; the owner's included, so they can be refused by name) */
  catalog: () => readonly unknown[];
  /** every open account and the apps on its desktop (read from its own rows) */
  accounts: () => Promise<AccountApps[]>;
  /** let go of the desktops held, so the next request reads the decision afresh */
  desks?: Pick<UserDesks, 'drop' | 'held'>;
  now?: () => string;
  cleanPhrase?: (text: unknown) => string;
}

/** The starter set, the shared apps and the door for users, as commands of the shell (`amberx.users.*`). */
export function usersCommands(o: UsersCommandsOptions): ShellCommandSpec[] {
  const clean = o.cleanPhrase ?? ((t: unknown) => String(t ?? '').toLowerCase().trim());
  const now = o.now ?? (() => new Date().toISOString());
  const names = (p: UsersPolicy, ids: readonly string[]) => { const c = userCatalog(o.catalog(), p); return ids.map((id) => c.find((m) => m.id === id)?.name ?? id); };
  const list = (xs: string[]) => (xs.length ? xs.join(', ') : 'nothing');
  /** An app a user may have, by id or by name; an owner's app is refused by name. */
  const pick = (p: UsersPolicy, args: Record<string, unknown>): AppManifest => {
    const asked = args.app ?? args.words;
    const open = userCatalog(o.catalog(), p);
    const hit = findApp(open.map((m) => ({ id: m.id, label: m.name })), asked);
    if (hit) return open.find((m) => m.id === hit.id)!;
    const owners = o.catalog().filter((m): m is AppManifest => !appManifestProblems(m).length && !openToUsers(m));
    const theirs = findApp(owners.map((m) => ({ id: m.id, label: m.name })), asked);
    if (theirs) throw new ShellError('invalid', `${theirs.label} is your own tool: it is never offered to a user.`);
    throw new ShellError('not_available', `No app called "${String(asked ?? '')}" can be given to users. Apps for users say so in their manifest, or are apps a user built that you shared.`);
  };
  const changed = async (next: UsersPolicy) => { const saved = await o.policy.set(next); o.desks?.drop(); return saved; };
  const status = (p: UsersPolicy) => ({
    $axf: USERS_FRAME, open: p.open, starter: p.starter, shared: p.shared.map((s) => ({ id: s.manifest.id, name: s.manifest.name, by: s.byName, at: s.at })),
    forUsers: userCatalog(o.catalog(), p).map((m) => ({ id: m.id, name: m.name })), held: o.desks?.held().length ?? 0,
  });

  return [
    {
      id: USERS_COMMANDS.status, label: 'Who may use AmberX', group: 'Users', effect: 'read',
      phrases: ['who may use amberx', 'is amberx open to users', 'what is in the starter set', 'show the starter set'],
      async run() {
        const p = await o.policy.get();
        return { ...status(p), said: `AmberX is ${p.open ? 'open' : 'closed'} to users. A new account starts with ${list(names(p, p.starter))}. Shared: ${list(p.shared.map((s) => s.manifest.name))}.` };
      },
    },
    {
      id: USERS_COMMANDS.open, label: 'Open AmberX to users', group: 'Users',
      phrases: ['open amberx to users', 'let users in', 'give users their desktops'],
      async run() {
        const p = await changed({ ...(await o.policy.get()), open: true });
        return { ...status(p), said: `AmberX is open to users: each one signed in on axHub gets a desktop of their own, starting with ${list(names(p, p.starter))}.` };
      },
    },
    {
      id: USERS_COMMANDS.close, label: 'Close AmberX to users', group: 'Users',
      phrases: ['close amberx to users', 'keep users out', 'shut amberx to users'],
      async run() {
        const p = await changed({ ...(await o.policy.get()), open: false });
        return { ...status(p), said: 'AmberX is closed to users: they see the "not ready" page. Their desktops are kept and come back as they left them when it opens again.' };
      },
    },
    {
      id: USERS_COMMANDS.starterAdd, label: 'Add an app to the starter set', group: 'Users', takes: '{ "app": "…" }',
      phrases: ['add * to the starter set', 'put * in the starter set', 'start new users with *'],
      async run(args) {
        const p = await o.policy.get();
        const m = pick(p, args);
        if (p.starter.includes(m.id)) return { ...status(p), said: `${m.name} is already in the starter set.` };
        if (p.starter.length >= USERS_STARTER_MAX) throw new ShellError('invalid', `The starter set is kept short: ${USERS_STARTER_MAX} apps at most. Take one out first.`);
        const next = await changed({ ...p, starter: [...p.starter, m.id] });
        return { ...status(next), said: `${m.name} is in the starter set: every new account starts with it. Accounts that already have a desktop keep theirs.` };
      },
    },
    {
      id: USERS_COMMANDS.starterRemove, label: 'Take an app out of the starter set', group: 'Users', takes: '{ "app": "…" }',
      phrases: ['take * out of the starter set', 'remove * from the starter set'],
      async run(args) {
        const p = await o.policy.get();
        const asked = String(args.app ?? args.words ?? '');
        const m = findApp(p.starter.map((id, i) => ({ id, label: names(p, p.starter)[i]! })), asked);
        if (!m) throw new ShellError('not_available', `"${asked}" is not in the starter set.`);
        const next = await changed({ ...p, starter: p.starter.filter((id) => id !== m.id) });
        return { ...status(next), said: `${m.label} is out of the starter set. Nobody's desktop changes: new accounts just do not start with it.` };
      },
    },
    {
      id: USERS_COMMANDS.apps, label: 'What users have on their desktops', group: 'Users', effect: 'read',
      phrases: ['what apps have users built', 'what do users have', 'show the users desktops'],
      async run() {
        const p = await o.policy.get();
        const known = new Set([...o.catalog().map((m) => (m as AppManifest)?.id), ...p.shared.map((s) => s.manifest.id)]);
        const accounts = await o.accounts();
        const rows = accounts.map((a) => ({ account: a.account, name: a.name, apps: a.apps.map((m) => ({ id: m.id, name: m.name, built: !known.has(m.id) })) }));
        const built = rows.flatMap((r) => r.apps.filter((x) => x.built).map((x) => `${x.name} (${r.name})`));
        return { $axf: USERS_FRAME, accounts: rows, said: !rows.length ? 'No user has a desktop yet.' : `${rows.length} user${rows.length === 1 ? '' : 's'} with a desktop. Built by users: ${list(built)}.` };
      },
    },
    {
      id: USERS_COMMANDS.share, label: 'Share an app a user built', group: 'Users', takes: '{ "app": "…", "user": "<username>" }',
      phrases: ['share * with everyone', 'share * with every user'],
      async run(args) {
        const p = await o.policy.get();
        const asked = String(args.app ?? args.words ?? '').trim();
        const who = typeof args.user === 'string' ? args.user.trim().toLowerCase() : '';
        const ownerIds = new Set(o.catalog().map((m) => (m as AppManifest)?.id));
        const found: Array<{ a: AccountApps; m: AppManifest }> = [];
        for (const a of await o.accounts()) {
          if (who && a.name !== who) continue;
          const m = findApp(a.apps.filter((x) => !ownerIds.has(x.id)).map((x) => ({ id: x.id, label: x.name })), asked);
          if (m) found.push({ a, m: a.apps.find((x) => x.id === m.id)! });
        }
        if (!found.length) throw new ShellError('not_available', `No user built an app called "${asked}"${who ? ` (looked on the desktop of ${who})` : ''}.`);
        if (new Set(found.map((f) => f.a.account)).size > 1) throw new ShellError('invalid', `More than one user built "${asked}" (${found.map((f) => f.a.name).join(', ')}): say whose, { "user": "…" }.`);
        const { a, m } = found[0]!;
        if (p.shared.some((s) => s.manifest.id === m.id)) return { ...status(p), said: `${m.name} is already shared.` };
        const manifest: AppManifest = { ...m, $axf: APP_FRAME, audience: 'everyone' };
        const next = await changed({ ...p, shared: [...p.shared, { manifest, by: a.account, byName: a.name, at: now() }] });
        return { ...status(next), said: `${m.name} by ${a.name} is shared: every user may install it from their desktop. You can put it in the starter set too.` };
      },
    },
    {
      id: USERS_COMMANDS.unshare, label: 'Stop sharing an app', group: 'Users', takes: '{ "app": "…" }',
      phrases: ['stop sharing *', 'unshare *'],
      async run(args) {
        const p = await o.policy.get();
        const asked = String(args.app ?? args.words ?? '');
        const m = findApp(p.shared.map((s) => ({ id: s.manifest.id, label: s.manifest.name })), asked);
        if (!m) throw new ShellError('not_available', `"${asked}" is not shared.`);
        const next = await changed({ ...p, shared: p.shared.filter((s) => s.manifest.id !== m.id), starter: p.starter.filter((id) => id !== m.id) });
        return { ...status(next), said: `${m.label} is no longer offered to users. Whoever installed it keeps it; it leaves the starter set.` };
      },
    },
  ];
}

/* ================================================================== the Users section of the Dev Console's settings */

/** The owner's decision as a section of a settings screen: every press is one of the commands above. */
export async function usersSection(o: { app: { id: string; label: string }; policy: UsersPolicyStore; catalog: () => readonly unknown[]; shown: (level: SettingsLevel) => boolean }): Promise<SettingsSection> {
  const key = (k: string) => `${USERS_SECTION}.${k}`;
  const button = (id: string) => settingsButtonAddress(o.app.id, `users-${id}`);
  const act = (id: string, label: string, cmd: string, args: Record<string, unknown>, more: Partial<SettingsAction> = {}): SettingsAction => ({ id, label, command: command(cmd), args, address: button(id), ...more });
  const item = (k: string, label: string, hint: string, kind: SettingsItem['kind'], level: SettingsLevel, value: boolean | string): SettingsItem => ({ key: key(k), label, hint, kind, level, shown: o.shown(level), value, address: settingAddress(o.app.id, key(k)), part: settingsPart(USERS_SECTION, key(k)) });
  let p: UsersPolicy;
  try { p = await o.policy.get(); } catch { p = closedPolicy(); }
  const open = userCatalog(o.catalog(), p);
  const starter = new Set(p.starter);
  const settings: SettingsItem[] = [
    {
      ...item('open', 'Open to users', p.open ? 'Everyone signed in on axHub gets a desktop of their own. Your tools are never on it.' : 'Users see a page that says AmberX is not ready for them yet.', 'switch', 'simple', p.open),
      flip: act('open', p.open ? 'Close AmberX to users' : 'Open AmberX to users', p.open ? USERS_COMMANDS.close : USERS_COMMANDS.open, { on: !p.open }),
    },
    {
      ...item('starter', 'Starter set', open.length
        ? `What a new account's desktop starts with (${USERS_STARTER_MAX} at most). Accounts that already have a desktop keep theirs.`
        : 'No app is for users yet. An app is offered to users when its manifest says it is for everyone, or when you share an app a user built.', 'list', 'simple', String(p.starter.length)),
      rows: open.map((m) => ({
        id: m.id, label: m.name, text: starter.has(m.id) ? 'In the starter set' : 'Not in the starter set',
        actions: [starter.has(m.id) ? act(`starter-remove-${m.id}`, 'Take out', USERS_COMMANDS.starterRemove, { app: m.id }) : act(`starter-add-${m.id}`, 'Add', USERS_COMMANDS.starterAdd, { app: m.id })],
      })),
    },
    {
      ...item('shared', 'Shared apps', p.shared.length ? 'Apps users built that every user may install.' : 'None. An app a user builds stays on their desktop until you share it.', 'list', 'basic', String(p.shared.length)),
      rows: p.shared.map((s) => ({ id: s.manifest.id, label: s.manifest.name, text: `Built by ${s.byName || 'a user'}${s.at ? ` · shared ${s.at.slice(0, 10)}` : ''}`, actions: [act(`unshare-${s.manifest.id}`, 'Stop sharing', USERS_COMMANDS.unshare, { app: s.manifest.id })] })),
      actions: [act('apps', 'What users built', USERS_COMMANDS.apps, {})],
    },
  ];
  return { id: USERS_SECTION, label: 'Users', part: settingsPart(USERS_SECTION), settings };
}

/** The address of the desktop's empty state a user sees (for the page's own words). */
export const USER_DESK_EMPTY_ADDRESS = `${DESKTOP_ADDRESS}/part:empty`;

/** What an empty desktop says to a user, in plain words. */
export const userDeskEmpty = (offers: number): string => (offers
  ? 'Your desktop is empty. Install an app below and it shows up here, on your desktop only.'
  : 'Your desktop is empty. Brett has not given accounts any apps yet: when he does, they show up here to install.');
