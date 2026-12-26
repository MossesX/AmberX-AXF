/**
 * amberx-accounts@1: who a signed-in person is on AmberX. Accounts are axHub's, and only axHub's.
 *
 * axHub already has the accounts: an admin and a user role, hashed passwords, temporary passwords, disable, delete,
 * its own account page. Nothing here makes, signs in or stores an account's credentials, and there is no sign-up:
 * a person exists here only because the hub's admin made them an account there (invite only) and the hub's sign-in
 * wall named them on a request, signed. What this file adds is the one thing the hub's wall does not give: a stable
 * id for everything a person will own here.
 *
 *   owner   a hub admin (Brett). Everything is his: approvals, vetoes, VPS commands, GitHub, Hostinger, server
 *           settings, every app's data as it is today.
 *   user    every other signed-in hub account.
 *
 * The role is read from the hub's signed answer on every request and never from a saved row, so a hub account that
 * is no longer an admin stops being the owner on its very next request.
 *
 * The stable id. What a person owns here is never kept under their username: it is kept under an account id made
 * here (`Account.id`, random, never reused). An account is tied to the hub account it was made for:
 *
 *   by the hub's own user id   when the wall sends one (`X-Auth-Uid`, signed; see WHAT AXHUB HAS TO SEND below).
 *                              A username that comes back with another hub id is another account: the old one is
 *                              closed by itself and the new one starts empty. A renamed hub account keeps its own.
 *   by the username            while the wall sends only that (today). The hub cannot tell this side that a username
 *                              was deleted and made again, so the owner closes the account here when he deletes it
 *                              there (`amberx.accounts.close`, "close the account of <name>"). A closed account's id
 *                              is never given out again: the same username gets a new, empty account. Once an account
 *                              is tied to a hub id it is never again accepted by its username alone.
 *
 * Closing deletes nothing: the row stays, closed, with who closed it and when, so what the account owned can be kept
 * or removed on purpose later and can never be reached by signing in.
 *
 * The owner account. Everything the console had before there were accounts was handed to one account, the owner's
 * own (amberx-db@1 version 5, `amberx_admin.own()`; the installer's `deploy/devconsole-own.mjs` does it once, with a
 * backup and a rehearsal on a copy). Its id is what those rows carry in Postgres, and the database says which it is
 * (`owner`, handed in here). The hand-over picks the account of the hub admin that is already here; when nobody has
 * signed in yet it makes the id itself, and the first hub admin to sign in is given that account instead of a new
 * one. That is how Brett signs in the same way as before and finds everything his. The owner account cannot be
 * closed, and it is never accepted from somebody the hub calls a user: an admin the hub demotes gets nothing with
 * it, as before.
 *
 * WHAT AXHUB HAS TO SEND (its repo, not this one): `/auth/verify` answers with the user's `id` as `X-Auth-Uid` and
 * signs it: `X-Auth-Sig = "v2.<ts>.<hex HMAC-SHA256(secret, "v2|<ts>|<uid>|<user>|<role>|<perms>|<host>")>"`. The
 * host here already takes that form (`apps/devconsole/server/host.ts`) and ties accounts by it from the first
 * request that carries it.
 *
 * Rows live in the store the caller hands in (the shell's part of Postgres on axHub), table `accounts`:
 *   a-<id>        the account
 *   uid-<hub id>  which account a hub id has
 *   name-<name>   which open account a username has
 *   index         every account id, for the owner's list
 *
 * Pure: no DOM, no Node, no clock or random source of its own beyond the ones handed in. Kotlin twin deferred
 * (Android on hold, spec/PORTING.md).
 */
import { DB_CONSOLE_USER, DB_USER_RE } from './amberx-db';
import { ShellError, type ShellCommandSpec, type ShellStore } from './amberx-shell';

export const ACCOUNTS_FRAME = 'amberx-accounts@1';
export const ACCOUNT_FRAME = 'amberx-account@1';
export const ACCOUNTS_TABLE = 'accounts';
export const ACCOUNT_ROLES = Object.freeze(['owner', 'user'] as const);
export type AccountRole = (typeof ACCOUNT_ROLES)[number];
/** The commands as the shell registers them (`amberx.<id>`). */
export const ACCOUNT_COMMANDS = Object.freeze({ list: 'accounts.list', close: 'accounts.close', closeNow: 'accounts.close.confirm' } as const);
/** What a user is told until their part of AmberX is open (the host answers this and nothing else). */
export const NOT_READY_CODE = 'not_ready';
export const NOT_READY_TITLE = 'AmberX is not ready for your account yet';

/** A hub username as the wall sends it (lower case), and a hub user id. */
export const HUB_NAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
export const HUB_UID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,55}$/;

/** Who the hub's signed answer names. Never anything a page sent. */
export interface HubPerson { username: string; role: 'admin' | 'user'; /** the hub's own user id, when the wall sends it signed */ uid?: string }

export interface Account {
  $axf: typeof ACCOUNT_FRAME;
  /** made here, random, never reused: what a person's things are kept under */
  id: string;
  /** the hub username it was last seen with */
  username: string;
  /** the hub's user id it is tied to, '' while the wall sends none */
  uid: string;
  /** the role the hub gave it when it was last seen to change (the role in force is always the hub's signed one) */
  role: AccountRole;
  since: string;
  closed?: { at: string; by: string; why: string };
}

/** The signed-in person of one request. */
export interface Person {
  /** the account id; '' when the accounts could not be read (no database): the role still stands, nothing is owned */
  account: string;
  role: AccountRole;
  name: string;
  /** what the account is tied to */
  by: 'uid' | 'username' | 'none';
}

export interface Accounts {
  readonly frame: typeof ACCOUNTS_FRAME;
  /** the account of who the hub named, made on first sight; null when this person cannot be told apart safely */
  person(hub: HubPerson): Promise<Person | null>;
  list(): Promise<Account[]>;
  /** close the open account of a username: its id is never given out again. The owner account is never closed. */
  close(username: string, by: string, why?: string): Promise<Account | null>;
  /** the id of the owner account everything the console has belongs to; '' when nothing was handed over yet */
  owner(): string;
}

/**
 * The console itself, when it works for nobody in particular: starting up, its timers, looking up who somebody is,
 * and what axHub sends through its own door. It is not an account and can never be signed in as.
 */
export const CONSOLE_PERSON: Person = Object.freeze({ account: '', role: 'owner', name: 'console', by: 'none' }) as Person;

/**
 * The user id a person's rows carry in Postgres (amberx-db@1: `user_id` on every row, held by row level security).
 *
 *   the owner   the console's own id, which Postgres reads as the owner account once everything was handed to it
 *               (amberx-db@1 version 5): everything the console has, and the console's own work. Every hub admin
 *               is the owner and works in the same rows.
 *   a user      their account id (never their name). No account id (the accounts could not be read, or the account
 *               is tied to a hub id that was not sent): null, and then nothing at all is read or saved for them.
 *
 * An account id that is the console's own id is never accepted: nobody becomes the console by being given a name.
 */
export function userIdOf(person: Person | null | undefined): string | null {
  if (!person) return null;
  if (person.role === 'owner') return DB_CONSOLE_USER;
  if (person.role !== 'user') return null;
  const id = person.account;
  return typeof id === 'string' && DB_USER_RE.test(id) && id !== DB_CONSOLE_USER ? id : null;
}

/** The role here of a hub role: a hub admin is the owner, everyone else a user. */
export const roleOf = (hubRole: unknown): AccountRole => (hubRole === 'admin' ? 'owner' : 'user');

// a username is lower case, so a capital is free to stand for the one character a row id cannot hold
const nameKey = (username: string) => `name-${username.replace(/\./g, 'P')}`;
const row = (id: string) => `tables/${ACCOUNTS_TABLE}/${id}.json`;
const INDEX = row('index');

const isAccount = (v: unknown): v is Account => !!v && typeof v === 'object' && (v as Account).$axf === ACCOUNT_FRAME && typeof (v as Account).id === 'string';

export function createAccounts(o: {
  /** the shell's part of the store on axHub, asked every time; null = no database here */
  store: () => ShellStore | null | undefined;
  now?: () => Date;
  /** a new account id (random); the default is the platform's UUID */
  id?: () => string;
  /** how long an answer is reused, in ms (0 = never): one person asks many times a minute */
  cacheMs?: number;
  /** the owner account of this database (`db.ownerAccount()`), asked every time; nothing = not handed over yet */
  owner?: () => string | null | undefined;
}): Accounts {
  const now = o.now ?? (() => new Date());
  const newId = o.id ?? (() => globalThis.crypto.randomUUID());
  const cacheMs = o.cacheMs ?? 30_000;
  const cache = new Map<string, { at: number; person: Person | null }>();
  const ownerId = (): string => { const id = o.owner?.(); return typeof id === 'string' && DB_USER_RE.test(id) && id !== DB_CONSOLE_USER ? id : ''; };
  // one change at a time: two first requests of one person must not make two accounts
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => { const next = queue.then(fn, fn); queue = next.catch(() => undefined); return next; };

  const need = (): ShellStore => { const s = o.store(); if (!s) throw new ShellError('not_available', 'There is no database here, so accounts cannot be read.'); return s; };
  const read = async (s: ShellStore, id: string): Promise<Account | null> => { const v = await s.value(row(`a-${id}`), null); return isAccount(v) ? v : null; };
  const pointed = async (s: ShellStore, key: string): Promise<Account | null> => {
    const p = (await s.value(row(key), null)) as { account?: unknown } | null;
    return p && typeof p.account === 'string' ? read(s, p.account) : null;
  };
  const ids = async (s: ShellStore): Promise<string[]> => { const v = (await s.value(INDEX, null)) as { ids?: unknown } | null; return Array.isArray(v?.ids) ? v!.ids.filter((x): x is string => typeof x === 'string') : []; };

  async function mint(s: ShellStore, hub: HubPerson): Promise<Account> {
    // the owner account the rows were handed to before anybody had signed in is the first hub admin's
    const waiting = hub.role === 'admin' && ownerId() && !(await read(s, ownerId())) ? ownerId() : '';
    const id = waiting || newId();
    if (typeof id !== 'string' || !DB_USER_RE.test(id) || id === DB_CONSOLE_USER) throw new ShellError('failed', 'An account id must be letters, digits, dashes and underscores (64 at most), and never the console\'s own.');
    const a: Account = { $axf: ACCOUNT_FRAME, id, username: hub.username, uid: hub.uid ?? '', role: roleOf(hub.role), since: now().toISOString() };
    await s.set(row(`a-${a.id}`), a);
    await s.set(INDEX, { $axf: ACCOUNTS_FRAME, ids: [...(await ids(s)), a.id] });
    await s.set(row(nameKey(a.username)), { account: a.id });
    if (a.uid) await s.set(row(`uid-${a.uid}`), { account: a.id });
    return a;
  }
  async function shut(s: ShellStore, a: Account, by: string, why: string): Promise<Account> {
    const closed: Account = { ...a, closed: { at: now().toISOString(), by, why } };
    await s.set(row(`a-${a.id}`), closed);
    const named = await pointed(s, nameKey(a.username));
    if (named?.id === a.id) await s.delete(row(nameKey(a.username)));
    return closed;
  }

  async function resolve(hub: HubPerson): Promise<Account | null> {
    const s = need();
    const uid = hub.uid ?? '';
    let named = await pointed(s, nameKey(hub.username));
    if (named?.closed) named = null;
    let mine: Account | null = null;
    if (uid) {
      const tied = await pointed(s, `uid-${uid}`);
      if (tied && !tied.closed) mine = tied;
      // the username belongs to another hub account now: the one that had it was deleted (or renamed) on the hub
      if (named && named.uid && named.uid !== uid) { await shut(s, named, 'axHub', `the hub gave the username ${hub.username} to another account`); named = null; }
      if (named && named.id !== mine?.id && mine) { await shut(s, named, 'axHub', `the hub gave the username ${hub.username} to another account`); named = null; }
      if (!mine && named && !named.uid && !tied) {
        // the first request that carries the hub's id: the account that had only a username is tied to it from here on
        mine = { ...named, uid };
        await s.set(row(`a-${mine.id}`), mine);
        await s.set(row(`uid-${uid}`), { account: mine.id });
      }
      if (!mine) {
        if (named) await shut(s, named, 'axHub', `the hub gave the username ${hub.username} to another account`);
        mine = await mint(s, hub);
      } else if (mine.username !== hub.username) {
        // renamed on the hub: the same account under its new name
        const old = await pointed(s, nameKey(mine.username));
        if (old?.id === mine.id) await s.delete(row(nameKey(mine.username)));
        mine = { ...mine, username: hub.username };
        await s.set(row(`a-${mine.id}`), mine);
        await s.set(row(nameKey(hub.username)), { account: mine.id });
      }
    } else {
      // an account tied to a hub id is never taken by its username alone
      if (named?.uid) return null;
      mine = named ?? (await mint(s, hub));
    }
    if (mine.role !== roleOf(hub.role)) { mine = { ...mine, role: roleOf(hub.role) }; await s.set(row(`a-${mine.id}`), mine); }
    // the owner account is everything the console has: it is never a user's, whatever the hub calls its holder now
    if (roleOf(hub.role) === 'user' && mine.id === ownerId()) return null;
    return mine;
  }

  return {
    frame: ACCOUNTS_FRAME,
    async person(hub) {
      if (!hub || !HUB_NAME_RE.test(hub.username) || (hub.role !== 'admin' && hub.role !== 'user') || (hub.uid !== undefined && !HUB_UID_RE.test(hub.uid))) return null;
      const key = `${hub.uid ?? ''}|${hub.username}|${hub.role}`;
      const hit = cache.get(key);
      const t = now().getTime();
      if (hit && cacheMs > 0 && t - hit.at < cacheMs) return hit.person;
      const a = await inTurn(() => resolve(hub));
      const person: Person | null = a ? { account: a.id, role: roleOf(hub.role), name: hub.username, by: a.uid ? 'uid' : 'username' } : null;
      if (cacheMs > 0) { if (cache.size > 500) cache.clear(); cache.set(key, { at: t, person }); }
      return person;
    },
    async list() {
      const s = need();
      const out: Account[] = [];
      for (const id of await ids(s)) { const a = await read(s, id); if (a) out.push(a); }
      return out;
    },
    close(username, by, why = 'closed by the owner') {
      return inTurn(async () => {
        const s = need();
        const a = await pointed(s, nameKey(username));
        cache.clear();
        if (a && !a.closed && a.id === ownerId()) throw new ShellError('invalid', `${username} has the owner account: everything on this console belongs to it, so it is not closed.`);
        return a && !a.closed ? shut(s, a, by, why) : null;
      });
    },
    owner: ownerId,
  };
}

/**
 * The owner's commands (`amberx.accounts.list`, `amberx.accounts.close` and, for saying it, its confirmed form),
 * added with `shell.extend`, so they run by a tap's route, by voice and by REST like every other. The host lets only the owner run any command, and `by`
 * is who the hub's signed answer named on that request.
 */
export function accountsCommands(o: { accounts: Accounts; by: () => string; cleanPhrase?: (text: unknown) => string }): ShellCommandSpec[] {
  const clean = o.cleanPhrase ?? ((t: unknown) => String(t ?? '').toLowerCase().trim());
  const said = (a: Account) => `${a.username} (${a.role}${a.id === o.accounts.owner() ? ', the owner account: everything on this console is its own' : ''}${a.closed ? ', closed' : ''}, ${a.uid ? 'tied to its axHub id' : 'tied to its username'})`;
  const close = async (args: Record<string, unknown>, confirmed: boolean) => {
    const words = clean(args.words).split(/\s+/).filter(Boolean);
    const username = (typeof args.username === 'string' ? args.username : words[words.length - 1] ?? '').trim().toLowerCase();
    if (!HUB_NAME_RE.test(username)) throw new ShellError('invalid', 'Say whose account: { "username": "…" } (the axHub username).');
    if (username === o.by()) throw new ShellError('invalid', 'You cannot close the account you are signed in with.');
    const open = (await o.accounts.list()).find((a) => a.username === username && !a.closed);
    if (!open) throw new ShellError('not_available', `${username} has no open account here.`);
    if (open.id === o.accounts.owner()) throw new ShellError('invalid', `${username} has the owner account: everything on this console belongs to it, so it is not closed.`);
    if (!confirmed) return { username, closed: false, needsConfirm: true, message: `Closing the account of ${username} cuts it off from everything it owns here for good: if that username signs in again it starts with a new, empty account. Nothing is deleted. Do this when you delete the account on axHub. Say "confirm close the account of ${username}" to do it.` };
    const done = await o.accounts.close(username, o.by() || 'the owner');
    return { username, closed: Boolean(done), account: done?.id ?? open.id, message: `The account of ${username} is closed. That username starts empty if it signs in again.` };
  };
  return [
    {
      id: ACCOUNT_COMMANDS.list, label: 'Who has an account', group: 'Accounts', effect: 'read',
      phrases: ['who has an account', 'list the accounts', 'show the accounts'],
      async run() {
        const accounts = await o.accounts.list();
        const open = accounts.filter((a) => !a.closed);
        return {
          $axf: ACCOUNTS_FRAME, accounts, owner: o.accounts.owner(),
          said: !accounts.length ? 'Nobody has signed in here yet. Accounts are made on axHub.'
            : `${open.length} open account${open.length === 1 ? '' : 's'}: ${open.map(said).join(', ') || 'none'}.${accounts.length > open.length ? ` ${accounts.length - open.length} closed.` : ''}`,
        };
      },
    },
    {
      id: ACCOUNT_COMMANDS.close, label: 'Close an account', group: 'Accounts', effect: 'remove',
      takes: '{ "username": "…", "confirm": true }',
      phrases: ['close the account of *'],
      run: (args) => close(args, args.confirm === true),
    },
    {
      // closing is asked twice: sent again with `confirm`, or said with "confirm" in front
      id: ACCOUNT_COMMANDS.closeNow, label: 'Close an account, confirmed', group: 'Accounts', effect: 'remove',
      takes: '{ "username": "…" }',
      phrases: ['confirm close the account of *'],
      run: (args) => close(args, true),
    },
  ];
}

/**
 * What a user sees until their part of AmberX is open: one page@1 document with one state, no press and nothing of
 * anybody's. The host draws it as plain HTML with the framework's stylesheet and the starter look.
 */
export function notReadyPage(name: string): { $axf: 'page@1'; kind: 'page'; screen: string; title: string; address: string; asset: string; blocks: Array<{ kind: 'state'; state: 'away'; title: string; text: string }> } {
  return {
    $axf: 'page@1', kind: 'page', screen: 'amberx-not-ready', title: NOT_READY_TITLE, address: 'view:amberx-not-ready', asset: 'page:amberx-not-ready',
    blocks: [{ kind: 'state', state: 'away', title: NOT_READY_TITLE, text: `You are signed in to axHub as ${name}. Nothing here is open to you yet, and there is nothing you need to do: you will be told when it is ready.` }],
  };
}
