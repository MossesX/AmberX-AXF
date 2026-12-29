/**
 * amberx-auth@1: sign-in through axHub (build "AmberX shell", Dec 2026).
 *
 * Nobody signs into the AmberX shell, and nobody signs into an app on it. There is one sign-in, axHub's:
 *
 *   in the shell     the shell has no sign-in screen and takes no password. It asks axHub who is signed in
 *                    (`auth.check`), and that one answer signs the person into the shell and into every app on it:
 *                    an app reads the person from the shell (`ctx.user()`) and never asks again. Signing out of
 *                    axHub signs out of all of them at once; "sign in" answers where axHub's own sign-in page is.
 *   outside it       an app running on its own has its own sign-in screen (`createAppSignIn`: the model a port
 *                    draws with the framework's controls and the skin), but what is typed there is handed straight
 *                    to axHub, and the app is signed in only while axHub says so. It is the same axHub session, so
 *                    signing in there signs the shell in too, and signing out anywhere signs out everywhere.
 *
 * Nothing is kept here: no password, token, session id or CSRF value, in memory or anywhere else. The only thing held
 * is axHub's last answer to "who is signed in" (a name, a role, permissions), for `freshMs` at most, and it is dropped
 * the moment axHub says otherwise. If axHub cannot be reached, nobody is signed in.
 *
 * The host gives the way to axHub (`AxHubPort`): a browser port reads the hub's session route with the browser's own
 * hub session, a server port reads what the hub's wall signed. This file knows neither.
 *
 * Every action here is a command with an address and spoken phrases (`AUTH_COMMANDS`): sign in, sign out, who am I.
 *
 * Pure: no DOM, no React, no network of its own. Kotlin twin deferred (Android on hold, spec/PORTING.md).
 */
import { ENGINE_HOST } from './amberx-engines';

export const AUTH_FRAME = 'amberx-auth@1';
/** Where every sign-in happens and every credential lives. */
export const AUTH_WHERE = 'axhub';
/** The sign-in screen of an app running outside the shell. The shell has none. */
export const AUTH_SCREEN = 'amberx-sign-in';
export const AUTH_ADDRESS = `view:${AUTH_SCREEN}`;
export const AUTH_CODES = Object.freeze(['not_signed_in', 'not_available', 'invalid', 'failed'] as const);
export type AuthCode = (typeof AUTH_CODES)[number];
/** How long axHub's last answer may be reused before it is asked again (ms). */
export const AUTH_FRESH_MS = 2000;

const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/* ================================================================== types */

/** Who axHub says is signed in. Who they are, never how they proved it. */
export interface AuthPerson {
  user: string;
  name: string;
  role: string;
  admin: boolean;
  perms: readonly string[];
}

/** What is typed on a sign-in screen. Handed to axHub and never kept. */
export interface AuthCredentials { user: string; password: string }

/** The host's way to axHub. Everything about a sign-in is asked of it; nothing is answered from here. */
export interface AxHubPort {
  /** axHub's session document for whoever is calling (`{ signedIn, user: { username, role, … } }`) */
  session(): Promise<unknown>;
  /** signs out of axHub, which is signing out of everything */
  signOut(): Promise<unknown>;
  /** hands what was typed on an app's own sign-in screen to axHub; rejects when axHub refuses it */
  signIn?(credentials: AuthCredentials): Promise<unknown>;
  /** axHub's own sign-in page, coming back to `returnTo` afterwards */
  loginUrl?(returnTo?: string): string;
  /** axHub says its session changed (signed in or out somewhere else); answers how to stop listening */
  watch?(fn: () => void): () => void;
}

export interface AuthState {
  $axf: typeof AUTH_FRAME;
  signedIn: boolean;
  person: AuthPerson | null;
  where: typeof AUTH_WHERE;
  /** false when axHub could not be asked: then nobody is signed in */
  reachable: boolean;
}

export interface AuthFailure { $axf: typeof AUTH_FRAME; ok: false; code: AuthCode; message: string; signedIn: boolean; where: typeof AUTH_WHERE; url?: string }
export interface AuthSuccess { $axf: typeof AUTH_FRAME; ok: true; signedIn: boolean; person: AuthPerson | null; where: typeof AUTH_WHERE; url?: string }
export type AuthResult = AuthSuccess | AuthFailure;

export interface AmberxAuth {
  readonly frame: typeof AUTH_FRAME;
  /** axHub's last answer, without asking */
  state(): AuthState;
  /** asks axHub who is signed in (its last answer is reused for `freshMs`; `force` always asks) */
  check(force?: boolean): Promise<AuthState>;
  /** the signed-in person as of the last answer, or null */
  person(): AuthPerson | null;
  /** where to sign in: axHub's own page, or null when the host knows none */
  signInUrl(returnTo?: string): string | null;
  /** an app's own sign-in screen only: hands what was typed to axHub. The shell never calls this. */
  signIn(credentials: unknown): Promise<AuthResult>;
  /** signs out of axHub: the shell and every app are signed out with it */
  signOut(): Promise<AuthResult>;
  /** told whenever who is signed in changes */
  on(fn: (state: AuthState) => void): () => void;
  /** stops listening to axHub and tells nobody anything more */
  stop(): void;
}

export interface AuthCommandSpec {
  /** local id; the shell registers it as `amberx.<id>`, an app on its own as `<app>.<id>` */
  id: 'sign-in' | 'sign-out' | 'who';
  label: string;
  phrases: string[];
  group: string;
  /** may run while nobody is signed in */
  open: boolean;
}

/** Every sign-in action. Each is a command, so it runs by voice, REST and MCP the same way it runs by a tap. */
export const AUTH_COMMANDS: readonly AuthCommandSpec[] = Object.freeze([
  { id: 'sign-in', label: 'Sign in', phrases: ['sign in', 'sign me in', 'log in', 'sign in to axhub', 'sign into axhub'], group: 'Account', open: true },
  { id: 'sign-out', label: 'Sign out', phrases: ['sign out', 'sign me out', 'log out', 'sign out of axhub', 'sign out of everything'], group: 'Account', open: true },
  { id: 'who', label: 'Who is signed in', phrases: ['who am i', 'who is signed in', 'am i signed in'], group: 'Account', open: true },
]);

/* ================================================================== helpers */

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * The person in axHub's session document, or null when it names nobody who may come in (signed out, disabled, a
 * password that must be changed on axHub first, any other shape). Only who they are is taken: a CSRF value, a token
 * or anything else in the document is left behind. Pure.
 */
export function personOf(raw: unknown): AuthPerson | null {
  const r = obj(raw);
  if (!r || r.signedIn !== true || r.mustChangePassword === true) return null;
  const u = obj(r.user);
  const user = str(u?.username);
  if (!u || !user || u.disabled === true || u.mustChangePassword === true) return null;
  const role = str(u.role) || 'user';
  const perms: string[] = [];
  for (const p of Array.isArray(u.permissions) ? u.permissions : []) if (typeof p === 'string' && p && !perms.includes(p)) perms.push(p);
  return Object.freeze({ user, name: str(u.name) || user, role, admin: r.admin === true || role === 'admin', perms: Object.freeze(perms) });
}

const failure = (code: AuthCode, message: string, signedIn: boolean, url?: string | null): AuthFailure =>
  ({ $axf: AUTH_FRAME, ok: false, code, message, signedIn, where: AUTH_WHERE, ...(url ? { url } : {}) });

/* ================================================================== the sign-in */

export function createAmberxAuth(o: { hub?: AxHubPort | null; freshMs?: number; now?: () => number } = {}): AmberxAuth {
  const hub = o.hub ?? null;
  const freshMs = typeof o.freshMs === 'number' && o.freshMs >= 0 ? o.freshMs : AUTH_FRESH_MS;
  const now = o.now ?? (() => Date.now());

  let person: AuthPerson | null = null;
  let reachable = false;
  let checkedAt: number | null = null;
  let asking: Promise<AuthState> | null = null;
  /** goes up whenever a sign-in or sign-out is sent, so an answer asked for before it is never believed after it */
  let epoch = 0;
  let stopped = false;
  const listeners = new Set<(state: AuthState) => void>();

  const state = (): AuthState => ({ $axf: AUTH_FRAME, signedIn: !!person, person, where: AUTH_WHERE, reachable });
  const settle = (next: AuthPerson | null, ok: boolean): AuthState => {
    const changed = JSON.stringify(person) !== JSON.stringify(next);
    person = next; reachable = ok; checkedAt = now();
    const s = state();
    // one listener failing never stops the others
    if (changed && !stopped) for (const fn of [...listeners]) { try { fn(s); } catch { /* a listener's own trouble */ } }
    return s;
  };

  function check(force = false): Promise<AuthState> {
    if (!hub) return Promise.resolve(settle(null, false));
    if (!force && checkedAt !== null && now() - checkedAt < freshMs) return Promise.resolve(state());
    if (asking) return asking;
    const mine = epoch;
    const answer = (async (): Promise<{ next: AuthPerson | null; ok: boolean }> => {
      try { return { next: personOf(await hub.session()), ok: true }; } catch { return { next: null, ok: false }; }
    })();
    const p: Promise<AuthState> = answer.then(({ next, ok }) => {
      if (asking === p) asking = null;
      // a sign-in or sign-out went out while this was asked: ask again, this answer is from before it
      if (mine !== epoch) return check(true);
      return settle(next, ok);
    });
    asking = p;
    return p;
  }

  const moved = () => { epoch++; asking = null; };

  async function signIn(credentials: unknown): Promise<AuthResult> {
    const url = signInUrl();
    if (!hub?.signIn) return failure('not_available', 'Signing in here is not available: sign in on axHub.', !!person, url);
    const c = obj(credentials);
    const user = str(c?.user);
    const password = typeof c?.password === 'string' ? c.password : '';
    if (!user || !password) return failure('invalid', 'An axHub user name and password are needed.', !!person, url);
    try {
      await hub.signIn({ user, password });
    } catch (e) {
      moved();
      await check(true);
      // axHub's own words, never with what was typed in them
      const said = (e instanceof Error ? e.message : '').split(password).join('…').trim();
      return failure('not_signed_in', said || 'axHub did not accept that sign-in.', !!person, url);
    }
    moved();
    const s = await check(true);
    if (!s.signedIn) return failure(s.reachable ? 'not_signed_in' : 'not_available', s.reachable ? 'axHub did not sign you in.' : 'axHub could not be reached.', false, url);
    return { $axf: AUTH_FRAME, ok: true, signedIn: true, person: s.person, where: AUTH_WHERE };
  }

  async function signOut(): Promise<AuthResult> {
    if (!hub) return failure('not_available', 'axHub is not available here.', false);
    let said = '';
    try { await hub.signOut(); } catch (e) { said = e instanceof Error ? e.message : String(e); }
    moved();
    const s = await check(true);
    if (s.signedIn) return failure('failed', `axHub did not sign you out${said ? `: ${said}` : '.'}`, true);
    const url = signInUrl();
    return { $axf: AUTH_FRAME, ok: true, signedIn: false, person: null, where: AUTH_WHERE, ...(url ? { url } : {}) };
  }

  function signInUrl(returnTo?: string): string | null {
    try { return str(hub?.loginUrl?.(returnTo)) || null; } catch { return null; }
  }

  let unwatch: (() => void) | null = null;
  try { unwatch = hub?.watch?.(() => { if (!stopped) { moved(); void check(true); } }) ?? null; } catch { unwatch = null; }

  return Object.freeze({
    frame: AUTH_FRAME,
    state, check, signIn, signOut, signInUrl,
    person: () => person,
    on: (fn: (state: AuthState) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    stop: () => { stopped = true; listeners.clear(); try { unwatch?.(); } catch { /* the host's own trouble */ } unwatch = null; },
  });
}

/* ================================================================== an app on its own */

export interface SignInField {
  id: 'user' | 'password';
  label: string;
  /** the framework control a port draws it with */
  control: 'TextField';
  /** typed hidden, and never read back, kept or logged */
  secret: boolean;
}

export interface SignInAction { command: string; label: string; address: string; phrases: string[]; group: string }

/** The sign-in screen of an app running outside the shell: what a port draws, with the framework's controls. */
export interface SignInScreen {
  $axf: typeof AUTH_FRAME;
  screen: typeof AUTH_SCREEN;
  address: typeof AUTH_ADDRESS;
  app: string;
  title: string;
  /** who checks the sign-in: always axHub */
  where: typeof AUTH_WHERE;
  signedIn: boolean;
  person: AuthPerson | null;
  /** what to type; empty once signed in */
  fields: SignInField[];
  actions: SignInAction[];
  /** axHub's own sign-in page, when the host knows it */
  url: string | null;
  message: string;
}

export interface AppSignIn {
  readonly frame: typeof AUTH_FRAME;
  readonly app: string;
  /** the same sign-in as everywhere: axHub's */
  readonly auth: AmberxAuth;
  /** the screen as it is now (asks axHub first) */
  screen(): Promise<SignInScreen>;
  /** the commands of this screen, named `<app>.<id>` */
  commands(): SignInAction[];
  run(command: string, args?: Record<string, unknown>): Promise<AuthResult>;
  /** the command a spoken phrase means, or null. What is said never carries a password. */
  match(text: unknown): string | null;
  voice(text: unknown): Promise<AuthResult>;
}

/**
 * The sign-in of an app running outside the shell. It has its own screen, and still signs into axHub: what is typed
 * goes to axHub and nowhere else, and the app is signed in only while axHub says so. Give it the same `auth` as a
 * shell and they are one sign-in.
 */
export function createAppSignIn(o: { app: string; label?: string; hub?: AxHubPort | null; auth?: AmberxAuth; freshMs?: number; now?: () => number }): AppSignIn {
  if (typeof o?.app !== 'string' || !ID_RE.test(o.app)) throw new Error('an app id is lower case letters, digits and dashes');
  const app = o.app;
  const label = str(o.label) || app;
  const auth = o.auth ?? createAmberxAuth({ hub: o.hub, freshMs: o.freshMs, now: o.now });
  // the framework's engines, through the one registry
  const { cleanPhrase } = ENGINE_HOST.get('console-control-voice');
  const { parseAddress } = ENGINE_HOST.get('console-control');

  const actions: SignInAction[] = AUTH_COMMANDS.map((c) => {
    const address = `${AUTH_ADDRESS}/function:${c.id}`;
    parseAddress(address); // throws on an address console-control@1 would refuse
    return { command: `${app}.${c.id}`, label: c.label, address, phrases: [...new Set(c.phrases.map((p) => cleanPhrase(p)).filter(Boolean))], group: c.group };
  });
  const commands = () => actions.map((a) => ({ ...a, phrases: [...a.phrases] }));

  async function screen(message = ''): Promise<SignInScreen> {
    const s = await auth.check();
    return {
      $axf: AUTH_FRAME, screen: AUTH_SCREEN, address: AUTH_ADDRESS, app, title: s.signedIn ? label : `Sign in to ${label}`, where: AUTH_WHERE,
      signedIn: s.signedIn, person: s.person,
      fields: s.signedIn ? [] : [
        { id: 'user', label: 'axHub user name', control: 'TextField', secret: false },
        { id: 'password', label: 'axHub password', control: 'TextField', secret: true },
      ],
      actions: commands().filter((a) => a.command !== `${app}.${s.signedIn ? 'sign-in' : 'sign-out'}`),
      url: auth.signInUrl(),
      message: message || (s.signedIn ? `Signed in as ${s.person!.name}, through axHub.` : s.reachable ? 'Sign in with your axHub account.' : 'axHub could not be reached, so nobody can sign in right now.'),
    };
  }

  async function run(command: string, args: Record<string, unknown> = {}): Promise<AuthResult> {
    const id = actions.find((a) => a.command === command)?.command.slice(app.length + 1);
    if (!id) return failure('not_available', `command "${command}" is not available`, !!auth.person());
    if (id === 'sign-out') return auth.signOut();
    const s = await auth.check(id === 'sign-in');
    const url = auth.signInUrl();
    if (id === 'sign-in' && !s.signedIn) {
      // a tap on the screen's button carries what was typed; said aloud it only shows the screen
      if (args && (args.user !== undefined || args.password !== undefined)) return auth.signIn(args);
      return failure('not_signed_in', s.reachable ? 'Type your axHub user name and password to sign in.' : 'axHub could not be reached.', false, url);
    }
    if (id === 'who' && !s.signedIn) return failure('not_signed_in', 'Nobody is signed in.', false, url);
    return { $axf: AUTH_FRAME, ok: true, signedIn: s.signedIn, person: s.person, where: AUTH_WHERE };
  }

  function match(text: unknown): string | null {
    const said = cleanPhrase(text);
    if (!said) return null;
    return actions.find((a) => a.phrases.includes(said))?.command ?? null;
  }

  return Object.freeze({
    frame: AUTH_FRAME, app, auth,
    screen: () => screen(),
    commands, run, match,
    voice: async (text: unknown) => {
      const command = match(text);
      return command ? run(command) : failure('not_available', `nothing here answers to "${String(text ?? '').trim()}"`, !!auth.person());
    },
  });
}
