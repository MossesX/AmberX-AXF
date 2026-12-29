/**
 * amberx-people@1: the owner's hands on every account (Brett, Dec 25 2026: "do this build so James can get in").
 *
 * The accounts are axHub's (amberx-accounts@1): the hub makes them, keeps their passwords and signs them in. This
 * file is what the owner does with them from AmberX, each a command of the shell (`amberx.people.*`, in the owner's
 * shell only, never a tool of axHub's door):
 *
 *   list        every person: status, last seen, the apps on their desktop, the room their files take and their limit
 *   add         make the account on axHub with a temporary password, shown once; the person picks their own at
 *               their first sign-in. The password is made here per call, sent to the hub, answered once and kept
 *               nowhere: not in a row, not in a log, not in the list of what was done
 *   password    a new temporary password for somebody, the same way
 *   signout     end every sign-in of somebody on axHub
 *   pause       stops them here at once and keeps everything they have (`gate`); with the owner's own hub sign-in on
 *               the request it also stops their sign-in on axHub and ends their sessions. `resume` undoes both
 *   export      a copy of everything somebody saved here, as one file
 *   remove      asked first: deletes the account on axHub, closes it here for good and removes what it saved (the
 *               database keeps its own backup for 14 days). Nothing goes without `confirm`
 *   limit       the room somebody's files may take (amberx-files@1 holds every upload to it); `room` is what every
 *               account without a limit of its own gets
 *   install     put an app on somebody's desktop, or take one off (`uninstall`): only apps a user may have
 *   view        look at somebody's desktop the way they see it: a pass that ends by itself, marked on the page,
 *               read only, and written down (`log`)
 *
 * What needs the hub goes through a `HubDoor` the host hands in: the hub's own users API, called with the hub
 * session of the very request that asked (the owner's own browser). Nothing of the hub's is kept here. A request that
 * brought no such session (axHub's MCP door, a carrier) is answered `needsHub` with the address of the hub's own
 * users page, and nothing on the hub changes: no check of the hub's is worked around.
 *
 * Rows (the console's own, in the shell's part of Postgres on axHub), table `people`:
 *   p-<account>   paused or not, and when the account was last seen
 *   views         the passes to look at somebody's desktop that have not ended
 *   log           what was done to whom, by whom, newest first (200 at most; never a password)
 *
 * Pure apart from what is handed in: no DOM, no Node, no network of its own. Kotlin twin deferred (Android on hold,
 * spec/PORTING.md).
 */
import { HUB_NAME_RE, type Account, type Accounts, type Person } from './amberx-accounts';
import type { AppManifest } from './amberx-apps';
import { ShellError, type ShellCommandSpec, type ShellStore } from './amberx-shell';

export const PEOPLE_FRAME = 'amberx-people@1';
export const PEOPLE_TABLE = 'people';
/** The commands as the shell registers them (`amberx.<id>`). */
export const PEOPLE_COMMANDS = Object.freeze({
  list: 'people.list', add: 'people.add', password: 'people.password', signout: 'people.signout', pause: 'people.pause', resume: 'people.resume',
  export: 'people.export', remove: 'people.remove', limit: 'people.limit', install: 'people.install', uninstall: 'people.uninstall',
  view: 'people.view', viewStop: 'people.view.stop', log: 'people.log', room: 'people.room',
} as const);
/** What a paused account is answered. */
export const PAUSED_CODE = 'paused';
export const PAUSED_TITLE = 'Your account is paused';
/** What a press on somebody's desktop answers while the owner is only looking. */
export const VIEW_ONLY_CODE = 'view_only';
export const VIEW_ENDED_CODE = 'view_ended';
/** A pass to look at a desktop ends by itself after this long. */
export const VIEW_MS = 30 * 60_000;
export const PEOPLE_LOG_MAX = 200;
/** An account's last-seen time is saved again only after this long. */
export const SEEN_EVERY_MS = 5 * 60_000;
/** The list of people is held this long between two draws of the screen. */
export const LIST_HELD_MS = 5_000;
/** How long a temporary password of the hub's is good for (said to the owner; the hub holds to it). */
export const TEMP_PASSWORD_DAYS = 3;

/** A user as the hub's own users API lists it. */
export interface HubUser { id: string; username: string; role: 'admin' | 'user'; disabled: boolean; name: string; email: string; mustChangePassword: boolean; tempExpired: boolean; createdAt: string }

/** Why the hub could not be asked. `needs_hub`: the request brought no hub sign-in of the owner's own. */
export class HubDoorError extends Error {
  code: 'needs_hub' | 'refused' | 'away';
  constructor(code: 'needs_hub' | 'refused' | 'away', message: string) { super(message); this.name = 'HubDoorError'; this.code = code; }
}

/** The hub's users API, with the hub session of the request that is being served. */
export interface HubDoor {
  /** whether this request brought the owner's own hub sign-in */
  has(): boolean;
  /** the hub's own users page, for what cannot be done from here */
  page(): string;
  /** why this host only reads the hub's accounts and never changes one (the sandbox: a test copy), '' when it may */
  readOnly?(): string;
  list(): Promise<HubUser[]>;
  create(user: { username: string; password: string; name?: string; email?: string }): Promise<void>;
  /** `POST /auth/api/users/<id>` with the hub's own action */
  act(id: string, body: Record<string, unknown>): Promise<void>;
}

export const PERSON_STATUSES = Object.freeze(['owner', 'active', 'invited', 'expired', 'paused', 'new'] as const);
export type PersonStatus = (typeof PERSON_STATUSES)[number];
/** A status as a word (never a colour alone). */
export const STATUS_WORDS: Readonly<Record<PersonStatus, string>> = Object.freeze({
  owner: 'Owner', active: 'Active', invited: 'Invited', expired: 'Invite ran out', paused: 'Paused', new: 'Not here yet',
});

export interface PersonView {
  /** the account id here; '' for somebody the hub has who never came here */
  account: string;
  username: string;
  /** the name the hub has for them, '' when none or the hub was not asked */
  name: string;
  role: 'owner' | 'user';
  status: PersonStatus;
  /** the status as a word (`STATUS_WORDS`) */
  statusWord: string;
  /** the status in a sentence */
  about: string;
  pausedHere: boolean;
  /** as the hub says; undefined when the hub was not asked */
  hubDisabled?: boolean;
  /** the hub's own id, when the hub was asked and has them */
  hubId?: string;
  /** the one who is asking */
  you: boolean;
  since: string;
  seen: string;
  apps: Array<{ id: string; name: string }>;
  bytes: number;
  limit: number;
}

/** What the host hands in to work on one account's desktop and rows. */
export interface PeopleDesks {
  /** the apps on an account's desktop, read from its own rows */
  apps(account: string): Promise<AppManifest[]>;
  /** install or remove an app on an account's desktop, as that account */
  install(person: Person, app: string): Promise<{ ok: boolean; message?: string }>;
  uninstall(person: Person, app: string): Promise<{ ok: boolean; message?: string }>;
  /** the apps a user may have */
  offered(): AppManifest[];
  /** let go of an account's desktop held in memory (its next request reads its rows afresh) */
  drop(account: string): void;
  /** everything an account saved, by owner and path */
  export(account: string): Promise<Record<string, Record<string, unknown>>>;
  /** remove everything an account saved (the database backs it up first); answers how many things went */
  wipe(account: string): Promise<number>;
}

/** The room accounts' files take, and their limits (amberx-files@1); none = this host has no file store. */
export interface PeopleFiles {
  usage(): Promise<Array<{ user: string; total: number }>>;
  limits(): Promise<{ userLimitBytes: number; userLimits: Record<string, number> }>;
  limit(user: string, bytes: number | null): Promise<void>;
  /** the room every account without a limit of its own gets */
  setDefault(bytes: number): Promise<void>;
}

export interface PeopleOptions {
  /** the shell's part of the store, as the console (the caller runs this as the console, or as the owner) */
  store: () => ShellStore | null | undefined;
  accounts: Pick<Accounts, 'list' | 'close'>;
  hub: HubDoor;
  desks: PeopleDesks;
  files?: () => PeopleFiles | null | undefined;
  /** who is asking (the hub's signed name on this request) */
  by: () => string;
  /** a new temporary password: random, never the same twice */
  password: () => string;
  /** a new pass id: random, unguessable */
  token: () => string;
  now?: () => Date;
}

interface PeopleRow { paused?: { at: string; by: string }; seen?: string }
interface ViewPass { token: string; account: string; username: string; by: string; at: string; until: string }
export interface PeopleLogEntry { at: string; by: string; what: string; user: string }

export interface People {
  readonly frame: typeof PEOPLE_FRAME;
  commands: ShellCommandSpec[];
  /** called by the host for every request of a user: whether the account is paused; notes when it was seen */
  gate(person: Person): Promise<{ paused: boolean }>;
  /** the pass a token stands for, or null when there is none or it has ended */
  viewing(token: unknown): Promise<{ account: string; username: string; until: string } | null>;
  list(): Promise<{ people: PersonView[]; hub: { reached: boolean; has: boolean; page: string; why: string; readOnly: string } }>;
}

const row = (id: string) => `tables/${PEOPLE_TABLE}/${id}.json`;
const VIEWS = row('views');
const LOG = row('log');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const TOKEN_RE = /^[A-Za-z0-9_-]{24,96}$/;
const APP_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** A size in plain words. */
export function sayRoom(bytes: number): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(b >= 10 * 1024 ** 3 ? 0 : 1).replace(/\.0$/, '')} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return b ? `${b} bytes` : 'Nothing';
}

/** A limit as said or typed ("500 mb", "2 gb", "2", 2048 MB as a number), in bytes; null = not a size. A bare number is GB. */
export function roomOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v * 1024 ** 3);
  const m = /^\s*(\d+(?:\.\d+)?)\s*(gb|g|gigabytes?|gigs?|mb|m|megabytes?|megs?)?\s*$/i.exec(String(v ?? ''));
  if (!m) return null;
  const unit = (m[2] ?? 'gb').toLowerCase();
  return Math.floor(Number(m[1]) * (unit.startsWith('m') ? 1024 ** 2 : 1024 ** 3));
}

export function createPeople(o: PeopleOptions): People {
  const now = o.now ?? (() => new Date());
  const need = (): ShellStore => { const s = o.store(); if (!s) throw new ShellError('not_available', 'There is no database here, so accounts cannot be worked on.'); return s; };
  const readRow = async (account: string): Promise<PeopleRow> => { const v = await need().value(row(`p-${account}`), null); return isObj(v) ? (v as PeopleRow) : {}; };
  const saveRow = (account: string, r: PeopleRow) => need().set(row(`p-${account}`), r);
  const seenAt = new Map<string, number>();
  const pausedNow = new Map<string, { at: number; paused: boolean }>();

  async function note(what: string, user: string): Promise<void> {
    try {
      const s = need();
      const v = (await s.value(LOG, null)) as { entries?: unknown } | null;
      const entries = Array.isArray(v?.entries) ? (v!.entries as PeopleLogEntry[]) : [];
      await s.set(LOG, { $axf: PEOPLE_FRAME, entries: [{ at: now().toISOString(), by: o.by() || 'the owner', what, user }, ...entries].slice(0, PEOPLE_LOG_MAX) });
    } catch { /* a log that cannot be written never stops the work */ }
  }
  const passes = async (): Promise<ViewPass[]> => {
    const v = (await need().value(VIEWS, null)) as { passes?: unknown } | null;
    const t = now().getTime();
    return (Array.isArray(v?.passes) ? (v!.passes as ViewPass[]) : []).filter((p) => isObj(p) && typeof p.token === 'string' && Date.parse(p.until) > t);
  };

  /** The hub's list, or why it could not be had. Never throws. */
  async function hubList(): Promise<{ users: HubUser[] | null; why: string }> {
    if (!o.hub.has()) return { users: null, why: 'Your axHub sign-in did not come with this request, so what only axHub knows (names, invites, sign-in stopped) is not shown.' };
    try { return { users: await o.hub.list(), why: '' }; } catch (e) { return { users: null, why: (e as Error).message || 'axHub did not answer.' }; }
  }

  // The list is asked for with every draw of the screen: it is held for a few seconds, apart for a request that
  // brought the owner's hub sign-in and one that did not, and let go of by every command that changes anything.
  type Listed = { people: PersonView[]; hub: { reached: boolean; has: boolean; page: string; why: string; readOnly: string } };
  let held: { at: number; key: string; value: Listed } | null = null;
  async function list(): Promise<Listed> {
    const key = `${o.hub.has() ? 'hub' : 'bare'}|${o.by()}`;
    const t = now().getTime();
    if (held && held.key === key && Math.abs(t - held.at) < LIST_HELD_MS) return held.value;
    const value = await listFresh();
    held = { at: t, key, value };
    return value;
  }
  async function listFresh(): Promise<Listed> {
    const me = o.by();
    const accounts = (await o.accounts.list()).filter((a) => !a.closed);
    const hub = await hubList();
    const files = o.files?.() ?? null;
    let usage: Array<{ user: string; total: number }> = [];
    let limits = { userLimitBytes: 0, userLimits: {} as Record<string, number> };
    if (files) { try { usage = await files.usage(); limits = await files.limits(); } catch { /* the file store is away: no sizes */ } }
    const out: PersonView[] = [];
    const seenNames = new Set<string>();
    const view = async (a: Account | null, h: HubUser | null): Promise<PersonView> => {
      const username = a?.username ?? h!.username;
      const role = (h ? h.role === 'admin' : a!.role === 'owner') ? 'owner' : 'user';
      const r = a ? await readRow(a.id) : {};
      const pausedHere = Boolean(r.paused);
      const status: PersonStatus = role === 'owner' ? 'owner'
        : pausedHere || h?.disabled ? 'paused'
          : h?.mustChangePassword ? (h.tempExpired ? 'expired' : 'invited')
            : a ? 'active' : 'new';
      const about = status === 'owner' ? 'An axHub admin: everything here is theirs.'
        : status === 'paused' ? (pausedHere && h?.disabled ? 'Cannot sign in, and is stopped here. Everything they have is kept.' : pausedHere ? (h ? 'Stopped here; can still sign in on axHub. Everything they have is kept.' : 'Stopped here. Everything they have is kept.') : 'Sign-in is stopped on axHub. Everything they have is kept.')
          : status === 'invited' ? 'Has a temporary password and has not picked their own yet.'
            : status === 'expired' ? `The temporary password ran out (it is good for ${TEMP_PASSWORD_DAYS} days). Give them a new one.`
              : status === 'new' ? 'Has an account on axHub and has not opened AmberX yet.'
                : 'Can sign in and use AmberX.';
      let apps: Array<{ id: string; name: string }> = [];
      if (a && role === 'user') { try { apps = (await o.desks.apps(a.id)).map((m) => ({ id: m.id, name: m.name })); } catch { apps = []; } }
      return {
        account: a?.id ?? '', username, name: h?.name ?? '', role, status, statusWord: STATUS_WORDS[status], about, pausedHere,
        ...(h ? { hubDisabled: h.disabled, hubId: h.id } : {}),
        you: username === me, since: a?.since ?? h?.createdAt ?? '', seen: r.seen ?? '', apps,
        bytes: a ? usage.find((u) => u.user === a.id)?.total ?? 0 : 0,
        limit: a && role === 'user' ? limits.userLimits[a.id] ?? limits.userLimitBytes : 0,
      };
    };
    for (const a of accounts) {
      seenNames.add(a.username);
      out.push(await view(a, hub.users?.find((h) => (a.uid ? h.id === a.uid : h.username === a.username)) ?? null));
    }
    for (const h of hub.users ?? []) if (!seenNames.has(h.username) && !out.some((p) => p.hubId === h.id)) out.push(await view(null, h));
    // the owner first, then by name
    out.sort((x, y) => Number(y.role === 'owner') - Number(x.role === 'owner') || x.username.localeCompare(y.username));
    return { people: out, hub: { reached: hub.users !== null, has: o.hub.has(), page: o.hub.page(), why: hub.why, readOnly: o.hub.readOnly?.() ?? '' } };
  }

  /** The person a command names: by username, by the name the hub has, by account id; said words take the last one. */
  async function pick(args: Record<string, unknown>): Promise<PersonView> {
    const said = String(args.user ?? args.username ?? args.words ?? '').trim().toLowerCase().replace(/^(the account of|user|for)\s+/, '');
    if (!said) throw new ShellError('invalid', 'Say who: { "user": "<their axHub username>" }.');
    const { people } = await list();
    const words = said.split(/\s+/);
    const hit = people.find((p) => p.username === said || (p.account && p.account === String(args.user ?? '')))
      ?? people.find((p) => p.name && p.name.toLowerCase() === said)
      ?? people.find((p) => words.includes(p.username) || (p.name && words.includes(p.name.toLowerCase().split(/\s+/)[0]!)));
    if (!hit) throw new ShellError('not_available', `Nobody called "${said}" has an account. Say "who has an account" for the list.`);
    return hit;
  }
  const notOwner = (p: PersonView, what: string): void => {
    if (p.you) throw new ShellError('invalid', `You cannot ${what} the account you are signed in with.`);
    if (p.role === 'owner') throw new ShellError('invalid', `${p.username} is an axHub admin, so an owner here. Change that on axHub's own users page first.`);
  };
  /** What a hub step answers when it could not be done: said, never thrown, so what was done here still stands. */
  const hubStep = async (run: () => Promise<void>): Promise<{ done: boolean; needsHub: boolean; why: string }> => {
    if (!o.hub.has()) return { done: false, needsHub: true, why: 'Your own axHub sign-in did not come with this request.' };
    try { await run(); return { done: true, needsHub: false, why: '' }; } catch (e) {
      const err = e as HubDoorError;
      return { done: false, needsHub: err.code === 'needs_hub', why: err.message || 'axHub did not answer.' };
    }
  };
  const hubWay = () => ({ needsHub: true, openUrl: o.hub.page() });
  const hubId = (p: PersonView, what: string): string => {
    if (!p.hubId) throw new ShellError('not_available', `axHub's list could not be read, so ${p.username} cannot be ${what} from here. Do it on axHub's own users page.`);
    return p.hubId;
  };
  const personOf = (p: PersonView): Person => ({ account: p.account, role: 'user', name: p.username, by: 'username' });

  const commands: ShellCommandSpec[] = [
    {
      id: PEOPLE_COMMANDS.list, label: 'Every person and what they have', group: 'People', effect: 'host',
      async run() {
        let room = 0;
        try { room = (await o.files?.()?.limits())?.userLimitBytes ?? 0; } catch { room = 0; }
        return { $axf: PEOPLE_FRAME, ...(await list()), offered: o.desks.offered().map((m) => ({ id: m.id, name: m.name })), room };
      },
    },
    {
      id: PEOPLE_COMMANDS.room, label: 'Set the room a new account\'s files may take', group: 'People', effect: 'host', takes: '{ "room": "2 gb" }',
      async run(args) {
        const files = o.files?.() ?? null;
        if (!files) throw new ShellError('not_available', 'This host has no file store, so there is no room to limit.');
        const bytes = roomOf(args.room);
        if (bytes === null) throw new ShellError('invalid', 'Say how much room: "500 mb" or "2 gb".');
        await files.setDefault(bytes);
        await note(`set the room for files to ${sayRoom(bytes)} for`, 'every account without a limit of its own');
        return { $axf: PEOPLE_FRAME, room: bytes, said: `An account without a limit of its own may keep ${sayRoom(bytes)} of files. Nothing anybody has is deleted.` };
      },
    },
    {
      id: PEOPLE_COMMANDS.add, label: 'Add a person', group: 'People', effect: 'host', takes: '{ "username": "…", "name"?: "…", "email"?: "…" }',
      async run(args) {
        const username = String(args.username ?? '').trim().toLowerCase();
        if (!HUB_NAME_RE.test(username)) throw new ShellError('invalid', 'A username is 2 to 32 lower-case letters, digits, dots, dashes or underscores, starting with a letter or a digit.');
        const name = String(args.name ?? '').trim().slice(0, 80);
        const email = String(args.email ?? '').trim().slice(0, 200);
        if (!o.hub.has()) return { $axf: PEOPLE_FRAME, added: false, username, ...hubWay(), message: `Accounts are made on axHub with your own sign-in, and it did not come with this request. Add ${name || username} on axHub's users page, or tap Add in Users on the console.` };
        const password = o.password();
        try { await o.hub.create({ username, password, ...(name ? { name } : {}), ...(email ? { email } : {}) }); } catch (e) {
          const err = e as HubDoorError;
          if (err.code === 'needs_hub') return { $axf: PEOPLE_FRAME, added: false, username, ...hubWay(), message: `${err.message} Add ${name || username} on axHub's users page.` };
          throw new ShellError('failed', `axHub did not add ${username}: ${err.message || 'it did not answer'}`);
        }
        await note('added', username);
        // answered once, to the press that asked; kept nowhere here
        return { $axf: PEOPLE_FRAME, added: true, username, name, password, days: TEMP_PASSWORD_DAYS, said: `${name || username} has an account. Give them the temporary password; they pick their own the first time they sign in.` };
      },
    },
    {
      id: PEOPLE_COMMANDS.password, label: 'Give a person a new temporary password', group: 'People', effect: 'host', takes: '{ "user": "…" }',
      async run(args) {
        const p = await pick(args);
        if (p.you) throw new ShellError('invalid', 'Change your own password on axHub, under Account: it asks for the one you have now.');
        if (!o.hub.has()) return { $axf: PEOPLE_FRAME, reset: false, username: p.username, ...hubWay(), message: `A password is set on axHub with your own sign-in, and it did not come with this request. Reset it on axHub's users page, or tap Reset password in Users on the console.` };
        const id = hubId(p, 'given a password');
        const password = o.password();
        try { await o.hub.act(id, { action: 'password', password }); } catch (e) {
          const err = e as HubDoorError;
          if (err.code === 'needs_hub') return { $axf: PEOPLE_FRAME, reset: false, username: p.username, ...hubWay(), message: `${err.message} Reset it on axHub's users page.` };
          throw new ShellError('failed', `axHub did not set a password for ${p.username}: ${err.message || 'it did not answer'}`);
        }
        await note('gave a new temporary password to', p.username);
        return { $axf: PEOPLE_FRAME, reset: true, username: p.username, name: p.name, password, days: TEMP_PASSWORD_DAYS, said: `${p.name || p.username} has a new temporary password. The old one no longer works; they pick their own at their next sign-in.` };
      },
    },
    {
      id: PEOPLE_COMMANDS.signout, label: 'Sign a person out everywhere', group: 'People', effect: 'host', takes: '{ "user": "…" }',
      async run(args) {
        const p = await pick(args);
        if (p.account) o.desks.drop(p.account);
        if (!o.hub.has() || !p.hubId) return { $axf: PEOPLE_FRAME, signedOut: false, username: p.username, ...hubWay(), message: `Signing ${p.username} out is done on axHub with your own sign-in, and it did not come with this request. Do it on axHub's users page, or tap Sign out everywhere in Users on the console.` };
        const step = await hubStep(() => o.hub.act(p.hubId!, { action: 'signout' }));
        if (!step.done) return { $axf: PEOPLE_FRAME, signedOut: false, username: p.username, ...(step.needsHub ? hubWay() : {}), message: `${p.username} was not signed out: ${step.why}` };
        await note('signed out everywhere', p.username);
        return { $axf: PEOPLE_FRAME, signedOut: true, username: p.username, said: p.you ? 'Your other browsers are signed out. This one stays signed in.' : `${p.name || p.username} is signed out everywhere and has to sign in again.` };
      },
    },
    {
      id: PEOPLE_COMMANDS.pause, label: 'Pause a person', group: 'People', effect: 'host', takes: '{ "user": "…" }',
      async run(args) {
        const p = await pick(args);
        notOwner(p, 'pause');
        if (p.account && !p.pausedHere) {
          await saveRow(p.account, { ...(await readRow(p.account)), paused: { at: now().toISOString(), by: o.by() || 'the owner' } });
          pausedNow.delete(p.account);
          o.desks.drop(p.account);
        }
        const step = p.hubId && !p.hubDisabled ? await hubStep(async () => { await o.hub.act(p.hubId!, { action: 'disable' }); await o.hub.act(p.hubId!, { action: 'signout' }); }) : { done: Boolean(p.hubDisabled), needsHub: !p.hubId, why: '' };
        if (!p.account && !step.done) return { $axf: PEOPLE_FRAME, paused: false, username: p.username, ...hubWay(), message: `${p.username} has not opened AmberX yet, so there is nothing to stop here, and their sign-in on axHub was not stopped: ${step.why || 'your own axHub sign-in did not come with this request'}.` };
        await note(step.done ? 'paused (here and on axHub)' : 'paused (here)', p.username);
        return {
          $axf: PEOPLE_FRAME, paused: true, username: p.username, hub: step.done, ...(step.done ? {} : hubWay()),
          said: step.done ? `${p.name || p.username} is paused: they cannot sign in, and everything they have is kept.`
            : `${p.name || p.username} is paused here: AmberX is closed to them and everything they have is kept. Their sign-in on axHub itself is not stopped yet${step.why ? ` (${step.why.replace(/[.\s]+$/, '')})` : ''}: tap Pause in Users on the console, or stop it on axHub's users page.`,
        };
      },
    },
    {
      id: PEOPLE_COMMANDS.resume, label: 'Let a paused person back in', group: 'People', effect: 'host', takes: '{ "user": "…" }',
      async run(args) {
        const p = await pick(args);
        if (p.status !== 'paused') return { $axf: PEOPLE_FRAME, resumed: false, username: p.username, said: `${p.name || p.username} is not paused.` };
        const step = p.hubId && p.hubDisabled ? await hubStep(() => o.hub.act(p.hubId!, { action: 'enable' })) : { done: true, needsHub: false, why: '' };
        if (p.account && p.pausedHere) {
          const r = await readRow(p.account);
          delete r.paused;
          await saveRow(p.account, r);
          pausedNow.delete(p.account);
        }
        await note(step.done ? 'let back in' : 'let back in (here)', p.username);
        return {
          $axf: PEOPLE_FRAME, resumed: true, username: p.username, hub: step.done, ...(step.done ? {} : hubWay()),
          // axHub's own list was not read: whether sign-in is stopped there too is not known from here
          said: step.done && !p.hubId ? `${p.name || p.username} is no longer stopped here, with everything as they left it. If their sign-in was stopped on axHub too, allow it on axHub's users page.`
            : step.done ? `${p.name || p.username} can sign in again, with everything as they left it.`
            : `${p.name || p.username} is no longer stopped here, but their sign-in on axHub is still stopped (${step.why.replace(/[.\s]+$/, '')}): tap Let back in in Users on the console, or allow it on axHub's users page.`,
        };
      },
    },
    {
      id: PEOPLE_COMMANDS.export, label: 'A copy of what a person saved', group: 'People', effect: 'host', takes: '{ "user": "…" }',
      async run(args) {
        const p = await pick(args);
        if (!p.account) throw new ShellError('not_available', `${p.username} has not opened AmberX yet, so there is nothing of theirs here to copy.`);
        const saved = await o.desks.export(p.account);
        const things = Object.values(saved).reduce((n, rows) => n + Object.keys(rows).length, 0);
        await note('made a copy of the data of', p.username);
        return {
          $axf: PEOPLE_FRAME, username: p.username, things,
          name: `amberx-${p.username}-${now().toISOString().slice(0, 10)}.json`,
          file: { $axf: 'amberx-people-export@1', username: p.username, name: p.name, account: p.account, since: p.since, exportedAt: now().toISOString(), apps: p.apps, fileBytes: p.bytes, saved },
          said: things ? `A copy of what ${p.name || p.username} saved (${things} thing${things === 1 ? '' : 's'}).` : `${p.name || p.username} has saved nothing yet; the copy says so.`,
        };
      },
    },
    {
      id: PEOPLE_COMMANDS.remove, label: 'Remove a person', group: 'People', effect: 'host', takes: '{ "user": "…", "confirm": true, "hereOnly"?: true }',
      async run(args) {
        const p = await pick(args);
        notOwner(p, 'remove');
        const who = p.name || p.username;
        if (args.confirm !== true) return { $axf: PEOPLE_FRAME, removed: false, needsConfirm: true, username: p.username, message: `Removing ${who} deletes their account on axHub and everything they saved here, for good. Take a copy of their data first if you want one. Send it again with confirm to do it.` };
        // the hub first: if it cannot be done there, nothing here is touched
        let hubDone = false;
        if (args.hereOnly !== true) {
          if (!o.hub.has() || !p.hubId) return { $axf: PEOPLE_FRAME, removed: false, username: p.username, ...hubWay(), message: `Nothing was removed. The account of ${who} is deleted on axHub with your own sign-in, and it did not come with this request: tap Remove in Users on the console, or delete it on axHub's users page and then remove what is here.` };
          const step = await hubStep(() => o.hub.act(p.hubId!, { action: 'delete', sure: true }));
          if (!step.done) return { $axf: PEOPLE_FRAME, removed: false, username: p.username, ...(step.needsHub ? hubWay() : {}), message: `Nothing was removed: axHub did not delete the account of ${who} (${step.why.replace(/[.\s]+$/, '')}).` };
          hubDone = true;
        }
        let things = 0;
        if (p.account) {
          o.desks.drop(p.account);
          // closed first: from here on the username can never reach these rows again, whatever happens next
          await o.accounts.close(p.username, o.by() || 'the owner', 'removed by the owner');
          things = await o.desks.wipe(p.account);
          try { await o.files?.()?.limit(p.account, null); } catch { /* no file store */ }
          try { await need().delete(row(`p-${p.account}`)); } catch { /* the row was never made */ }
          pausedNow.delete(p.account);
          seenAt.delete(p.account);
        }
        await note(hubDone ? 'removed (on axHub and here)' : 'removed (here only)', p.username);
        return {
          $axf: PEOPLE_FRAME, removed: true, username: p.username, hub: hubDone, things,
          said: `${who} is removed${hubDone ? ': the account is deleted on axHub' : ' here'}${things ? `, and ${things} thing${things === 1 ? '' : 's'} they saved went with it` : ''}. The database keeps its own backup of what went for 14 days.`,
        };
      },
    },
    {
      id: PEOPLE_COMMANDS.limit, label: 'Set the room a person\'s files may take', group: 'People', effect: 'host', takes: '{ "user": "…", "room": "2 gb" | null }',
      async run(args) {
        const files = o.files?.() ?? null;
        if (!files) throw new ShellError('not_available', 'This host has no file store, so there is no room to limit.');
        const p = await pick(args);
        if (!p.account || p.role !== 'user') throw new ShellError('invalid', p.role === 'owner' ? 'An owner has no limit of their own: each app has one, in its settings.' : `${p.username} has not opened AmberX yet. Their limit is the one every new account starts with.`);
        const reset = args.room === null || /^(default|usual|normal)$/i.test(String(args.room ?? '').trim());
        const bytes = reset ? null : roomOf(args.room);
        if (!reset && bytes === null) throw new ShellError('invalid', 'Say how much room: "500 mb", "2 gb", or "default".');
        await files.limit(p.account, bytes);
        const l = await files.limits();
        await note(`set the room for files to ${bytes === null ? 'the default' : sayRoom(bytes)} for`, p.username);
        const nowIs = bytes ?? l.userLimitBytes;
        return { $axf: PEOPLE_FRAME, username: p.username, limit: nowIs, said: `${p.name || p.username} may keep ${sayRoom(nowIs)} of files${bytes === null ? ' (the default)' : ''}.${p.bytes > nowIs ? ` They already use ${sayRoom(p.bytes)}: nothing is deleted, but nothing more fits until they make room.` : ''}` };
      },
    },
    ...(['install', 'uninstall'] as const).map((what): ShellCommandSpec => ({
      id: PEOPLE_COMMANDS[what], label: what === 'install' ? 'Put an app on a person\'s desktop' : 'Take an app off a person\'s desktop', group: 'People', effect: 'host', takes: '{ "user": "…", "app": "…" }',
      async run(args) {
        const p = await pick(args);
        if (!p.account || p.role !== 'user') throw new ShellError('invalid', p.role === 'owner' ? 'An owner installs apps on their own desktop.' : `${p.username} has not opened AmberX yet, so they have no desktop. Put the app in the starter set instead: every new account starts with it.`);
        const asked = String(args.app ?? '').trim().toLowerCase();
        const offered = o.desks.offered();
        const m = offered.find((x) => x.id === asked) ?? offered.find((x) => x.name.toLowerCase() === asked);
        if (!m || !APP_ID_RE.test(m.id)) throw new ShellError('not_available', offered.length ? `"${asked}" is not an app a user may have. They may have: ${offered.map((x) => x.name).join(', ')}.` : 'No app is for users yet. An app is offered to users when its manifest says it is for everyone, or when you share an app a user built.');
        const has = p.apps.some((a) => a.id === m.id);
        if (what === 'install' && has) return { $axf: PEOPLE_FRAME, username: p.username, app: m.id, said: `${p.name || p.username} already has ${m.name}.` };
        if (what === 'uninstall' && !has) return { $axf: PEOPLE_FRAME, username: p.username, app: m.id, said: `${p.name || p.username} does not have ${m.name}.` };
        const r = await o.desks[what](personOf(p), m.id);
        if (!r.ok) throw new ShellError('failed', `${m.name} could not be ${what === 'install' ? 'put on' : 'taken off'} the desktop of ${p.username}: ${r.message || 'the app registry did not say why'}`);
        await note(what === 'install' ? `installed ${m.name} for` : `took ${m.name} off the desktop of`, p.username);
        return { $axf: PEOPLE_FRAME, username: p.username, app: m.id, said: what === 'install' ? `${m.name} is on the desktop of ${p.name || p.username}.` : `${m.name} is off the desktop of ${p.name || p.username}. What they saved in it went with it.` };
      },
    })),
    {
      id: PEOPLE_COMMANDS.view, label: 'Look at a person\'s desktop as they see it', group: 'People', effect: 'host', takes: '{ "user": "…" }',
      async run(args) {
        const p = await pick(args);
        if (!p.account || p.role !== 'user') throw new ShellError('invalid', p.role === 'owner' ? 'That is an owner: their desktop is this one.' : `${p.username} has not opened AmberX yet, so they have no desktop to look at.`);
        const token = o.token();
        if (!TOKEN_RE.test(token)) throw new ShellError('failed', 'A pass could not be made.');
        const at = now();
        const pass: ViewPass = { token, account: p.account, username: p.username, by: o.by() || 'the owner', at: at.toISOString(), until: new Date(at.getTime() + VIEW_MS).toISOString() };
        await need().set(VIEWS, { $axf: PEOPLE_FRAME, passes: [...(await passes()), pass].slice(-20) });
        await note('looked at the desktop of', p.username);
        return { $axf: PEOPLE_FRAME, username: p.username, until: pass.until, openUrl: `/?as=${token}`, said: `The desktop of ${p.name || p.username} opens as they see it, for ${Math.round(VIEW_MS / 60_000)} minutes. Nothing can be changed from there, and it is written down that you looked.` };
      },
    },
    {
      id: PEOPLE_COMMANDS.viewStop, label: 'Stop looking at a person\'s desktop', group: 'People', effect: 'host', takes: '{ "token"?: "…" } (none: every pass)',
      async run(args) {
        const all = await passes();
        const keep = typeof args.token === 'string' ? all.filter((p) => p.token !== args.token) : [];
        await need().set(VIEWS, { $axf: PEOPLE_FRAME, passes: keep });
        return { $axf: PEOPLE_FRAME, ended: all.length - keep.length, said: all.length - keep.length ? 'You are back on your own desktop.' : 'You were not looking at anybody\'s desktop.' };
      },
    },
    {
      id: PEOPLE_COMMANDS.log, label: 'What was done to accounts', group: 'People', effect: 'host',
      async run() {
        const v = (await need().value(LOG, null)) as { entries?: unknown } | null;
        return { $axf: PEOPLE_FRAME, entries: Array.isArray(v?.entries) ? v!.entries : [] };
      },
    },
  ];

  // whatever a command did, the next list is read afresh
  const reads = new Set<string>([PEOPLE_COMMANDS.list, PEOPLE_COMMANDS.log]);
  for (const c of commands) {
    if (reads.has(c.id)) continue;
    const run = c.run;
    c.run = async (args, ctx) => { held = null; try { return await run(args, ctx); } finally { held = null; } };
  }

  return {
    frame: PEOPLE_FRAME,
    commands,
    list,
    async gate(person) {
      if (!person?.account || person.role !== 'user') return { paused: false };
      const t = now().getTime();
      const held = pausedNow.get(person.account);
      let paused = held && t - held.at < 15_000 ? held.paused : null;
      let r: PeopleRow | null = null;
      if (paused === null) { r = await readRow(person.account); paused = Boolean(r.paused); pausedNow.set(person.account, { at: t, paused }); if (pausedNow.size > 1000) pausedNow.clear(); }
      if (!paused && t - (seenAt.get(person.account) ?? 0) > SEEN_EVERY_MS) {
        seenAt.set(person.account, t);
        if (seenAt.size > 1000) seenAt.clear();
        try { await saveRow(person.account, { ...(r ?? (await readRow(person.account))), seen: new Date(t).toISOString() }); } catch { /* seen next time */ }
      }
      return { paused };
    },
    async viewing(token) {
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
      let all: ViewPass[] = [];
      try { all = await passes(); } catch { return null; }
      const p = all.find((x) => x.token === token);
      if (!p) return null;
      // an account closed or paused since is still shown as it stands; one that is gone is not
      const open = (await o.accounts.list()).some((a) => a.id === p.account && !a.closed);
      return open ? { account: p.account, username: p.username, until: p.until } : null;
    },
  };
}

/** The page a paused account gets instead of anything else: what happened, and that nothing is lost. */
export function pausedPage(name: string): { $axf: 'page@1'; kind: 'page'; screen: string; title: string; address: string; asset: string; blocks: Array<{ kind: 'state'; state: 'denied'; title: string; text: string }> } {
  return {
    $axf: 'page@1', kind: 'page', screen: 'amberx-paused', title: PAUSED_TITLE, address: 'view:amberx-paused', asset: 'page:amberx-paused',
    blocks: [{ kind: 'state', state: 'denied', title: PAUSED_TITLE, text: `You are signed in to axHub as ${name}, and Brett has paused this account. Everything you have here is kept as you left it. Ask Brett to let you back in.` }],
  };
}
