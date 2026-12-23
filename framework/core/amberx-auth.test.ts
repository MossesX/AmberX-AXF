/**
 * Sign-in is axHub's: one sign-in for the shell and every app, and no credential anywhere else (amberx-auth@1).
 *
 *   npx -y tsx framework/core/amberx-auth.test.ts
 *
 * Fails when:
 *   - the shell has a sign-in screen of its own, takes a user name or password, or signs anyone in without axHub
 *   - signing into axHub does not sign the person into the shell and every app on it, or an app has to ask again
 *   - signing out of axHub (here or anywhere else) leaves the shell or any app signed in, an app open or a tile shown
 *   - a command runs for somebody axHub does not know, or axHub being unreachable lets anyone in
 *   - an app running outside the shell has no sign-in screen of its own, or its screen signs in without axHub
 *   - a sign-in action is not a command with an address and spoken phrases, or does not run by voice
 *   - a password, token or CSRF value is kept, answered, told to a listener or saved anywhere (the code is read, and
 *     everything the sign-in answers and the store receives is searched for them)
 *   - an answer asked of axHub before a sign-out is believed after it
 *
 * axHub here is a stand-in with one account and one session, the way the hub's own session route answers.
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework and has
 * no Node types.
 */
import {
  AUTH_ADDRESS, AUTH_CODES, AUTH_COMMANDS, AUTH_FRAME, AUTH_SCREEN, AUTH_WHERE, createAmberxAuth, createAppSignIn, personOf,
  type AuthCredentials, type AuthState, type AxHubPort,
} from './amberx-auth';
import { DESKTOP_COMMANDS, DESKTOP_SCREEN } from './amberx-desktop';
import { ENGINE_HOST } from './amberx-engines';
import { SKIN_COMMANDS } from './amberx-skin';
import { SHELL_CODES, SHELL_EVENTS, SHELL_ID, createAmberxShell, type ShellContext, type ShellStore } from './amberx-shell';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);

// one async function: a .ts file with no module package around it may not await at the top
async function main() {
const fs = await node('fs');
const path = await node('path');
const url = await node('url');
const here = path.dirname(url.fileURLToPath(import.meta.url));

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ axHub (a stand-in: one account, one session) */

const PASSWORD = 'pw-Kr4k-not-to-be-kept';
const CSRF = 'csrf-9f3c-not-to-be-kept';
const TOKEN = 'tok-77aa-not-to-be-kept';
const LOGIN = 'https://axhub.example/auth/login';

function axhub() {
  let signedIn = false;
  let up = true;
  let asked = 0;
  let hold: Promise<void> | null = null;
  const watchers = new Set<() => void>();
  const typed: AuthCredentials[] = [];
  const port: AxHubPort = {
    session: async () => {
      asked++;
      const answer = signedIn; // what is true when asked, even if the answer arrives later
      if (hold) await hold;
      if (!up) throw new Error('axHub is down');
      return answer
        ? { signedIn: true, hub: 'axhub', loginUrl: LOGIN, admin: true, csrf: CSRF, token: TOKEN, user: { id: 'u1', username: 'brett', name: 'Brett', role: 'admin', disabled: false, permissions: ['*', '*'], password: PASSWORD } }
        : { signedIn: false, hub: 'axhub', loginUrl: LOGIN };
    },
    signIn: async (c) => {
      typed.push(c);
      if (c.user !== 'brett' || c.password !== PASSWORD) throw new Error(`Wrong user name or password (${c.password}).`);
      signedIn = true;
      return { ok: true, token: TOKEN };
    },
    signOut: async () => { signedIn = false; },
    loginUrl: (returnTo) => (returnTo ? `${LOGIN}?next=${encodeURIComponent(returnTo)}` : LOGIN),
    watch: (fn) => { watchers.add(fn); return () => { watchers.delete(fn); }; },
  };
  return {
    port, typed,
    asked: () => asked,
    watchers: () => watchers.size,
    /** somebody signs in or out on axHub itself, in another tab or on another device */
    elsewhere: (on: boolean, tell = true) => { signedIn = on; if (tell) for (const w of [...watchers]) w(); },
    down: (is: boolean) => { up = !is; },
    holdAnswers: () => { let free = () => {}; hold = new Promise<void>((r) => { free = r; }); return () => { hold = null; free(); }; },
  };
}
const settled = () => new Promise<void>((r) => setTimeout(r, 0));

/* ------------------------------------------------------------------ who axHub says it is, and nothing else */

const doc = { signedIn: true, csrf: CSRF, token: TOKEN, admin: false, user: { username: ' brett ', name: '', role: 'user', permissions: ['notes', 'notes', 7, ''], password: PASSWORD, sessionId: TOKEN } };
const who = personOf(doc);
check('a person is a name, a role and permissions', same(who, { user: 'brett', name: 'brett', role: 'user', admin: false, perms: ['notes'] }), JSON.stringify(who));
check('nothing else of the session document is taken', same(Object.keys(who ?? {}).sort(), ['admin', 'name', 'perms', 'role', 'user']) && Object.isFrozen(who) && Object.isFrozen(who?.perms));
for (const [name, raw] of Object.entries({
  'signed out': { signedIn: false, user: { username: 'brett' } }, 'no user': { signedIn: true }, 'no user name': { signedIn: true, user: { name: 'Brett' } },
  'a disabled account': { signedIn: true, user: { username: 'brett', disabled: true } }, 'a password to change first': { signedIn: true, mustChangePassword: true, user: { username: 'brett' } },
  'signedIn not true': { signedIn: 'yes', user: { username: 'brett' } }, 'nothing': null, 'a list': [], 'text': 'brett',
})) check(`${name}: nobody is signed in`, personOf(raw) === null);

/* ------------------------------------------------------------------ the shell: you sign into axHub, not the shell */

const hub = axhub();
let clock = 1000;
const auth = createAmberxAuth({ hub: hub.port, freshMs: 500, now: () => clock });
const later = () => { clock += 1000; };

const saved: Array<{ owner: string; rel: string; data: unknown }> = [];
const kept = new Map<string, unknown>();
const store = (owner: string): ShellStore => ({
  value: async (rel, fallback = null) => (kept.has(`${owner}/${rel}`) ? kept.get(`${owner}/${rel}`) : fallback),
  set: async (rel, data) => { saved.push({ owner, rel, data }); kept.set(`${owner}/${rel}`, data); return data; },
  delete: async (rel) => kept.delete(`${owner}/${rel}`),
});

const shell = createAmberxShell({ store, auth });
const events: Array<{ event: string; data: unknown }> = [];
for (const e of SHELL_EVENTS) shell.on(e, (data) => events.push({ event: e, data }));

let notesCtx: ShellContext | null = null;
let ran = 0;
const notes = () => ({
  id: 'notes', label: 'Notes', start: (ctx: ShellContext) => { notesCtx = ctx; },
  commands: [{ id: 'new', label: 'New note', phrases: ['new note'], run: (_a: Record<string, unknown>, ctx: ShellContext) => { ran++; return { by: ctx.user()?.user ?? null }; } }],
});
check('an app installs on the shell', shell.install(notes()).ok && shell.install({ id: 'timers', label: 'Timers', commands: [{ id: 'start', label: 'Start a timer', run: (_a, ctx) => ({ by: ctx.user()?.user ?? null }) }] }).ok);

check('the shell has no sign-in screen: its only screen is the desktop', same(shell.screens(), [DESKTOP_SCREEN]) && !shell.screens().includes(AUTH_SCREEN));
check('the shell hands on the sign-in it was given', shell.auth === auth && auth.frame === AUTH_FRAME);
check('the shell has the sign-in commands besides the desktop\'s', same(shell.commands(SHELL_ID).map((c) => c.id), [...DESKTOP_COMMANDS.map((c) => c.id), ...SKIN_COMMANDS.map((c) => c.id), ...AUTH_COMMANDS.map((c) => `${SHELL_ID}.${c.id}`)].sort()));
const { parseAddress } = ENGINE_HOST.get('console-control');
for (const c of AUTH_COMMANDS) {
  const reg = shell.commands(SHELL_ID).find((x) => x.id === `${SHELL_ID}.${c.id}`);
  let sound = false;
  try { parseAddress(reg?.address ?? ''); sound = true; } catch { sound = false; }
  check(`"${c.id}" is a command with an address and words to say`, reg && sound && reg.phrases.length > 0 && reg.group === 'Account');
  check(`"${c.id}" is found by voice`, c.phrases.every((p) => shell.match(p)?.command === `${SHELL_ID}.${c.id}`));
}
check('not_signed_in is a code of the shell and of the sign-in', (SHELL_CODES as readonly string[]).includes('not_signed_in') && (AUTH_CODES as readonly string[]).includes('not_signed_in'));

// signed out of axHub: signed out of the shell and every app
check('nobody is signed in to start with', same(await shell.session(), { $axf: AUTH_FRAME, signedIn: false, person: null, where: AUTH_WHERE, reachable: true }));
const refused = await shell.run('notes.new');
check('an app\'s command does not run signed out', !refused.ok && refused.code === 'not_signed_in' && ran === 0 && refused.message.includes(LOGIN), JSON.stringify(refused));
check('a desktop command does not run signed out', (await shell.run('amberx.open', { app: 'notes' })).ok === false && same(shell.state(), { screen: DESKTOP_SCREEN, app: null }));
check('said aloud it does not run either', ((await shell.voice('open notes')) as any).code === 'not_signed_in' && ((await shell.voice('new note')) as any).code === 'not_signed_in');
check('an app running another\'s command is refused the same', ((await notesCtx!.run('timers.start')) as any).code === 'not_signed_in');
check('signed out, the desktop shows no tile', (await shell.desktop()).tiles.length === 0 && (await shell.desktop()).hidden.length === 0);
check('signed out, an app is given nobody', notesCtx!.user() === null);
check('a command that is not there still answers not_available', ((await shell.run('nope.nothing')) as any).code === 'not_available');

later();
const where = await shell.voice('sign in');
check('"sign in" answers where axHub\'s sign-in is, and signs nobody in', where.ok && where.signedIn === false && where.where === AUTH_WHERE && where.url === LOGIN, JSON.stringify(where));
const typedHere = await shell.run('amberx.sign-in', { user: 'brett', password: PASSWORD });
check('the shell takes no user name or password', !typedHere.ok && typedHere.code === 'invalid' && hub.typed.length === 0 && !JSON.stringify(typedHere).includes(PASSWORD), JSON.stringify(typedHere));
check('"who am i" signed out says so', same((await shell.voice('who am i')) as any, { signedIn: false, where: AUTH_WHERE, $axf: 'amberx-shell@1', ok: true, command: 'amberx.who' }));

// signing into axHub (on axHub's own page) signs into the shell and every app
hub.elsewhere(true);
await settled();
check('signing into axHub tells the shell', same(events.filter((e) => e.event.startsWith('signed.')), [{ event: 'signed.in', data: { user: 'brett', name: 'Brett', role: 'admin' } }]), JSON.stringify(events));
check('the shell is signed in, by axHub', same((await shell.session())?.person, { user: 'brett', name: 'Brett', role: 'admin', admin: true, perms: ['*'] }));
const made = await shell.run('notes.new');
check('an app\'s command runs, as that person, with no sign-in of its own', made.ok && made.by === 'brett' && ran === 1, JSON.stringify(made));
check('every app on the shell is signed in at once', ((await shell.run('timers.start')) as any).by === 'brett' && notesCtx!.user()?.user === 'brett' && Object.isFrozen(notesCtx!.user()));
check('the desktop shows the apps', same((await shell.desktop()).tiles.map((t) => t.id), ['notes', 'timers']));
check('"who am i" by voice says who, and that it is axHub', same((await shell.voice('who am i')) as any, { signedIn: true, where: AUTH_WHERE, user: 'brett', name: 'Brett', role: 'admin', $axf: 'amberx-shell@1', ok: true, command: 'amberx.who' }));
check('an app opens', (await shell.voice('open notes')).ok && shell.state().app === 'notes');

// axHub's answer is reused only for a moment, and never past a sign-out
const before = hub.asked();
await shell.run('notes.new'); await shell.run('notes.new');
check('axHub is not asked again within the moment its answer is fresh', hub.asked() === before);
hub.elsewhere(false, false); // signed out on axHub, and nobody told the shell
check('inside that moment the last answer stands', (await shell.run('notes.new')).ok);
later();
const stale = await shell.run('notes.new');
check('after it, axHub is asked and the sign-out is found without being told', !stale.ok && stale.code === 'not_signed_in' && hub.asked() === before + 1, JSON.stringify(stale));
check('the open app was closed and the desktop cleared', same(shell.state(), { screen: DESKTOP_SCREEN, app: null }) && (await shell.desktop()).tiles.length === 0);
check('the sign-out was told once', events.filter((e) => e.event === 'signed.out').length === 1);

// signing out of axHub from the shell, by voice
hub.elsewhere(true);
await settled();
check('signed in again', (await shell.voice('open timers')).ok && shell.state().app === 'timers');
const out = await shell.voice('sign out');
check('"sign out" signs out of axHub', out.ok && out.signedIn === false && out.where === AUTH_WHERE && (await hub.port.session() as any).signedIn === false, JSON.stringify(out));
check('and with it out of the shell and every app', ((await shell.run('notes.new')) as any).code === 'not_signed_in' && ((await shell.run('timers.start')) as any).code === 'not_signed_in' && notesCtx!.user() === null && shell.state().app === null);
check('signed.in and signed.out were told in turn', same(events.filter((e) => e.event.startsWith('signed.')).map((e) => e.event), ['signed.in', 'signed.out', 'signed.in', 'signed.out']));

// axHub unreachable: nobody is in
hub.elsewhere(true);
await settled();
check('signed in once more', (await shell.run('notes.new')).ok);
hub.down(true);
later();
const blind = await shell.run('notes.new');
check('axHub cannot be reached: nobody is signed in', !blind.ok && blind.code === 'not_signed_in' && same(await shell.session(), { $axf: AUTH_FRAME, signedIn: false, person: null, where: AUTH_WHERE, reachable: false }));
hub.down(false);
later();
check('axHub is back: signed in again with nothing typed', (await shell.run('notes.new')).ok);

// an answer asked for before a sign-out is never believed after it
later();
const free = hub.holdAnswers();
const slow = auth.check(true); // asked while signed in; the answer is on its way
const leaving = auth.signOut();
free();
const [slowAnswer, left] = await Promise.all([slow, leaving]);
check('an answer from before a sign-out is not believed after it', left.ok && slowAnswer.signedIn === false && auth.state().signedIn === false && auth.person() === null, JSON.stringify(slowAnswer));

// uninstalling an app leaves nothing of the sign-in behind, and a shell with no sign-in is as before
check('uninstalling an app leaves the sign-in commands', (await shell.uninstall('notes')).ok && AUTH_COMMANDS.every((c) => shell.commands().some((x) => x.id === `${SHELL_ID}.${c.id}`)) && shell.commands().every((c) => c.owner !== 'notes'));
const plain = createAmberxShell({ store });
check('a shell given no sign-in has no sign-in commands and asks nobody', plain.auth === null && (await plain.session()) === null && same(plain.commands(SHELL_ID).map((c) => c.id), [...DESKTOP_COMMANDS, ...SKIN_COMMANDS].map((c) => c.id).sort()) && ((await plain.voice('sign out')) as any).code === 'not_available');
const noHub = createAmberxShell({ store, auth: createAmberxAuth() });
noHub.install(notes());
check('a sign-in with no way to axHub lets nobody in', ((await noHub.run('notes.new')) as any).code === 'not_signed_in' && ((await noHub.run('amberx.sign-out')) as any).code === 'not_available' && ((await noHub.voice('sign in')) as any).signedIn === false);

/* ------------------------------------------------------------------ an app on its own: its own screen, axHub's sign-in */

const hub2 = axhub();
let clock2 = 1000;
const app = createAppSignIn({ app: 'expenses', label: 'Expenses', hub: hub2.port, freshMs: 500, now: () => clock2 });
const shell2 = createAmberxShell({ store, auth: app.auth }); // a shell on the same axHub session
shell2.install(notes());

const first = await app.screen();
check('an app on its own has a sign-in screen', first.screen === AUTH_SCREEN && first.address === AUTH_ADDRESS && first.app === 'expenses' && first.title === 'Sign in to Expenses' && first.where === AUTH_WHERE && !first.signedIn);
check('it asks for an axHub user name and password, with the framework\'s controls', same(first.fields, [{ id: 'user', label: 'axHub user name', control: 'TextField', secret: false }, { id: 'password', label: 'axHub password', control: 'TextField', secret: true }]));
check('its actions are commands with addresses and words to say', same(app.commands().map((a) => a.command), ['expenses.sign-in', 'expenses.sign-out', 'expenses.who']) && app.commands().every((a) => { try { parseAddress(a.address); return a.phrases.length > 0; } catch { return false; } }));
check('signed out, the screen offers sign in and not sign out', same(first.actions.map((a) => a.command), ['expenses.sign-in', 'expenses.who']) && first.url === LOGIN);

const said = await app.voice('sign in');
check('"sign in" said aloud shows the screen and sends nothing', !said.ok && said.code === 'not_signed_in' && said.url === LOGIN && hub2.typed.length === 0, JSON.stringify(said));
const wrong = await app.run('expenses.sign-in', { user: 'brett', password: 'guess-1234' });
check('a wrong password is refused by axHub, in axHub\'s words without the password', !wrong.ok && wrong.code === 'not_signed_in' && !wrong.signedIn && !JSON.stringify(wrong).includes('guess-1234') && wrong.message.startsWith('Wrong user name or password'), JSON.stringify(wrong));
check('half a sign-in is not sent', ((await app.run('expenses.sign-in', { user: 'brett' })) as any).code === 'invalid' && ((await app.run('expenses.sign-in', { user: '', password: PASSWORD })) as any).code === 'invalid' && hub2.typed.length === 1);
check('nobody is in yet', ((await shell2.run('notes.new')) as any).code === 'not_signed_in' && ((await app.voice('who am i')) as any).code === 'not_signed_in');

const heard: AuthState[] = [];
app.auth.on((s) => heard.push(s));
const inNow = await app.run('expenses.sign-in', { user: 'brett', password: PASSWORD });
check('the right one signs in, checked by axHub', inNow.ok && inNow.signedIn && inNow.person?.user === 'brett' && inNow.where === AUTH_WHERE && same(hub2.typed.at(-1), { user: 'brett', password: PASSWORD }), JSON.stringify(inNow));
check('it is the same axHub sign-in: the shell on it is signed in too', ((await shell2.run('notes.new')) as any).by === 'brett');
const second = await app.screen();
check('signed in, the screen asks for nothing and offers sign out', second.signedIn && second.fields.length === 0 && second.title === 'Expenses' && same(second.actions.map((a) => a.command), ['expenses.sign-out', 'expenses.who']) && second.message === 'Signed in as Brett, through axHub.');
check('"who am i" by voice says who', ((await app.voice('who am i')) as any).person?.user === 'brett');

// the app is signed in only while axHub says so
hub2.elsewhere(false);
await settled();
check('signed out of axHub elsewhere: the app is signed out', !(await app.screen()).signedIn && app.auth.person() === null && ((await shell2.run('notes.new')) as any).code === 'not_signed_in');
await app.run('expenses.sign-in', { user: 'brett', password: PASSWORD });
const bye = await app.voice('sign out');
check('"sign out" in the app signs out of axHub, and so of the shell', bye.ok && !bye.signedIn && (await hub2.port.session() as any).signedIn === false && ((await shell2.run('notes.new')) as any).code === 'not_signed_in');
check('listeners heard each change once', same(heard.map((s) => s.signedIn), [true, false, true, false]));

// a host with no way to send what is typed: the screen points at axHub
const linkOnly = createAppSignIn({ app: 'molly', hub: { session: hub2.port.session, signOut: hub2.port.signOut, loginUrl: hub2.port.loginUrl } });
const sent = await linkOnly.run('molly.sign-in', { user: 'brett', password: PASSWORD });
check('with no way to hand it to axHub, nothing is signed in here', !sent.ok && sent.code === 'not_available' && sent.url === LOGIN && !JSON.stringify(sent).includes(PASSWORD));
check('an unknown command is not available', ((await app.run('expenses.nope')) as any).code === 'not_available' && ((await app.voice('make me a sandwich')) as any).code === 'not_available' && app.match('') === null);
let bad = false;
try { createAppSignIn({ app: 'Not An Id' }); } catch { bad = true; }
check('an app names itself with an id', bad);
check('the return address is handed to axHub', app.auth.signInUrl('https://expenses.example/') === `${LOGIN}?next=${encodeURIComponent('https://expenses.example/')}`);

// stopping lets go of axHub
check('axHub is listened to', hub2.watchers() >= 1);
const lone = createAmberxAuth({ hub: hub2.port });
const n = hub2.watchers();
lone.stop();
check('stop lets go of axHub', hub2.watchers() === n - 1);

/* ------------------------------------------------------------------ no credential is kept anywhere but axHub */

const SECRETS = [PASSWORD, CSRF, TOKEN, 'guess-1234'];
const told = JSON.stringify([
  events, heard, saved, [...kept], first, second, said, wrong, inNow, bye, sent, where, typedHere, out,
  auth.state(), app.auth.state(), await shell.session(), await shell2.session(), await app.screen(), await shell.desktop(), shell.commands(), app.commands(),
]);
check('no password, token or CSRF value is in anything answered, told or saved', SECRETS.every((x) => !told.includes(x)), SECRETS.filter((x) => told.includes(x)).join(', '));
check('signing in and out saved nothing: who is signed in lives on axHub only', saved.every((x) => !/sign|auth|session|user|person/i.test(`${x.rel} ${JSON.stringify(x.data)}`)), JSON.stringify(saved));
check('the sign-in objects hold no field at all', [auth, app.auth, app].every((x) => Object.isFrozen(x) && Object.values(x).every((v) => typeof v === 'function' || typeof v === 'string' || v === app.auth)));

// the code is read: no storage, no network, no file system of its own (words spelled in parts, never whole here)
const text: string = fs.readFileSync(path.join(here, 'amberx-auth.ts'), 'utf8');
const bare = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const KEEPERS = new RegExp(`\\b(${[...['local', 'session'].map((w) => `${w}Storage`), `indexed${'DB'}`, ...['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]), `create${'WriteStream'}`, `XML${'HttpRequest'}`, `Web${'Socket'}`].join('|')})\\b|document\\s*\\.\\s*cookie|\\bfetch\\s*\\(|['"\`](?:node:)?(?:fs|fs/promises|http|https|net|child_process)['"\`]`);
check('the sign-in code keeps nothing and reaches nothing by itself', !KEEPERS.test(bare), bare.match(KEEPERS)?.[0] ?? '');
check('the reading catches a kept credential', KEEPERS.test(`${'local'}Storage.setItem("token", t)`) && KEEPERS.test(`document.${'cookie'} = "s=1"`) && KEEPERS.test(`fetch${'('}"/login")`));
check('the only module it loads is the engine registry', same([...bare.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]), ['./amberx-engines']));
check('no variable outlives a call with what was typed', !/\b(?:let|var)\s+\w*(?:password|credential|token|csrf|secret)\w*/i.test(bare) && !/\bthis\./.test(bare));
const shellText: string = fs.readFileSync(path.join(here, 'amberx-shell.ts'), 'utf8');
check('the shell never calls the typed sign-in', !/auth\??\.signIn\s*\(/.test(shellText) && !/\.password\b(?!\s*!==\s*undefined)/.test(shellText.replace(/\/\*[\s\S]*?\*\//g, '')));

/* ------------------------------------------------------------------ result */

console.log(`amberx-auth: ${passed} passed, ${failed} failed`);
if (failed) throw new Error(`${failed} check(s) failed`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  (globalThis as any).process.exitCode = 1;
});
