/**
 * Who is who on the new console (amberx-accounts@1): axHub's accounts, the owner and the users.
 *
 *   npx -y tsx apps/devconsole/server/accounts.test.ts
 *
 * Fails when:
 *   - a signed-in hub user gets anything but the "not ready" page: the shell, a command (sent or spoken), a file, the
 *     page's script, the look the owner picked, or anything read from the database for them
 *   - who somebody is comes from anything but the hub's signed headers: a name, a role or an id in a body, a query or
 *     a header a page could send, or a hub user id that the signature does not cover
 *   - a hub admin is not the owner, or anybody else is
 *   - what a person owns could be reached under a username: an account id is reused, a closed account is given back to
 *     its username, a username that comes back under another hub id inherits the old account, or an account tied to a
 *     hub id is taken by its username alone
 *   - there is a way to sign up here, or an account, a role or a credential is kept anywhere but rows on axHub
 *   - the owner's commands do not run by voice, or closing an account is not asked first
 *   - the wall in front of the live console does not pass signed-in users on, the sandbox's does, or the installer's
 *     check no longer proves what a user gets
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ACCOUNTS_FRAME, ACCOUNTS_TABLE, ACCOUNT_COMMANDS, ACCOUNT_FRAME, CONSOLE_PERSON, NOT_READY_CODE, NOT_READY_TITLE, accountsCommands, createAccounts, notReadyPage, roleOf, userIdOf, type Account, type Person } from '../../../framework/core/amberx-accounts';
import { DB_CONSOLE_USER, createAmberxDb } from '../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../framework/core/amberx-db-standin';
import { LOOK_DOC, STARTER_SKIN, lookCss, shellLook } from '../../../framework/core/amberx-look';
import { pageActions, pageProblems } from '../../../framework/core/engines/page';
import { PRESET_SKINS } from '../../../framework/core/amberx-settings';
import { SHELL_STORE_OWNER, createAmberxShell } from '../../../framework/core/amberx-shell';
import { loadHostFiles } from './files';
import { createFilesRelay } from './files-relay';
import { HOST_DOMAIN, HOST_ENV, callerOf, createHost, isOwner, notReadyHtml, wallSign, wallSignUid, wallVerify, type HostRequest } from './host';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

/** Rows as Postgres on axHub keeps them, by owner and path; every read and write is counted. */
function fakeDb() {
  const rows = new Map<string, unknown>();
  const reads: string[] = [];
  const store = (owner: string) => ({
    value: async (rel: string, fallback: unknown = null) => { reads.push(`${owner}/${rel}`); return rows.has(`${owner}/${rel}`) ? JSON.parse(JSON.stringify(rows.get(`${owner}/${rel}`))) : fallback; },
    set: async (rel: string, data: unknown) => { rows.set(`${owner}/${rel}`, JSON.parse(JSON.stringify(data))); return null; },
    delete: async (rel: string) => { rows.delete(`${owner}/${rel}`); return null; },
  });
  return { rows, reads, store };
}

async function main() {
  /* ------------------------------------------------------------------ the accounts: a stable id, never a username */
  let n = 0;
  let clock = Date.parse('2026-12-26T12:00:00Z');
  const db = fakeDb();
  const made = () => createAccounts({ store: () => db.store(SHELL_STORE_OWNER), id: () => `id-${++n}`, now: () => new Date(clock), cacheMs: 0 });
  const accounts = made();
  const brett = await accounts.person({ username: 'brett', role: 'admin' });
  const sam = await accounts.person({ username: 'sam', role: 'user' });
  check('a hub admin is the owner, everybody else a user', brett?.role === 'owner' && sam?.role === 'user' && roleOf('admin') === 'owner' && roleOf('user') === 'user' && roleOf('owner') === 'user' && roleOf(undefined) === 'user');
  check('each gets an account id of its own on first sight', brett?.account === 'id-1' && sam?.account === 'id-2' && sam?.by === 'username');
  check('the same person is the same account every time', (await accounts.person({ username: 'sam', role: 'user' }))?.account === 'id-2' && (await made().person({ username: 'sam', role: 'user' }))?.account === 'id-2' && n === 2);
  const twenty = await Promise.all(Array.from({ length: 20 }, () => accounts.person({ username: 'first.timer', role: 'user' })));
  check('twenty first requests of one person at once make one account', new Set(twenty.map((p) => p?.account)).size === 1 && n === 3, `${n} accounts`);
  check('a name, a role or an id that is not the hub\'s kind names nobody', (await accounts.person({ username: 'Sam', role: 'user' })) === null && (await accounts.person({ username: 'sam', role: 'owner' as never })) === null && (await accounts.person({ username: '../x', role: 'user' })) === null && (await accounts.person({ username: 'sam', role: 'user', uid: 'a b' })) === null && (await accounts.person(null as never)) === null && n === 3);
  check('the role is the hub\'s on every request, never the saved one', (await accounts.person({ username: 'sam', role: 'admin' }))?.role === 'owner' && (await accounts.person({ username: 'sam', role: 'user' }))?.role === 'user' && (await accounts.person({ username: 'sam', role: 'user' }))?.account === 'id-2');

  // deleted on the hub and made again, while the hub sends only the username: the owner closes it here
  const closed = await accounts.close('sam', 'brett');
  check('closing keeps the row, closed, with who and when; nothing is deleted', closed?.id === 'id-2' && closed.closed?.by === 'brett' && typeof closed.closed?.at === 'string' && ((await accounts.list()).find((a) => a.id === 'id-2') as Account).closed !== undefined);
  const samAgain = await accounts.person({ username: 'sam', role: 'user' });
  check('the same username then starts with a new account: the old id is never given out again', samAgain?.account === 'id-4' && samAgain.account !== 'id-2');
  check('closing twice, or closing nobody, changes nothing', (await accounts.close('nobody', 'brett')) === null && (await accounts.close('sam', 'brett'))?.id === 'id-4' && (await accounts.close('sam', 'brett')) === null && (await accounts.list()).filter((a) => a.username === 'sam').every((a) => a.closed));
  const ids = (await accounts.list()).map((a) => a.id);
  check('no account id is ever used twice', new Set(ids).size === ids.length && ids.length === n);

  // once the hub signs its own user id (X-Auth-Uid), the id decides and the username is only a label
  const hub1 = 'a1b2c3d4-0000-4000-8000-000000000001';
  const hub2 = 'a1b2c3d4-0000-4000-8000-000000000002';
  const kimByName = await accounts.person({ username: 'kim', role: 'user' });
  const kimTied = await accounts.person({ username: 'kim', role: 'user', uid: hub1 });
  check('the first request with the hub\'s id ties the account to it', kimTied?.account === kimByName?.account && kimTied?.by === 'uid');
  check('an account tied to a hub id is never taken by its username alone', (await accounts.person({ username: 'kim', role: 'user' })) === null);
  const kimRemade = await accounts.person({ username: 'kim', role: 'user', uid: hub2 });
  const kimOld = (await accounts.list()).find((a) => a.id === kimTied?.account);
  check('the username made again on the hub (another hub id) gets a new, empty account, and the old one is closed by itself', kimRemade !== null && kimRemade.account !== kimTied?.account && kimOld?.closed?.by === 'axHub' && /another account/.test(kimOld.closed.why));
  check('the old hub id never gets the new account', (await accounts.person({ username: 'kim', role: 'user', uid: hub1 }))?.account !== kimRemade?.account);
  const renamed = await accounts.person({ username: 'kimberly', role: 'user', uid: hub1 });
  const hub1Now = await accounts.person({ username: 'kimberly', role: 'user', uid: hub1 });
  check('a hub account that was renamed keeps its own account', renamed?.account === hub1Now?.account && (await accounts.list()).find((a) => a.id === renamed?.account)?.username === 'kimberly');
  await accounts.person({ username: 'lee', role: 'user' });
  const took = await accounts.person({ username: 'lee', role: 'user', uid: hub1 });
  check('a hub account renamed onto a username that had an account here does not get that account', took?.account === hub1Now?.account && (await accounts.list()).some((a) => a.username === 'lee' && a.closed?.by === 'axHub'));
  check('every row is in the shell\'s own accounts table on axHub and nowhere else', db.rows.size > 0 && [...db.rows.keys()].every((k) => k.startsWith(`${SHELL_STORE_OWNER}/tables/${ACCOUNTS_TABLE}/`)), [...db.rows.keys()].filter((k) => !k.startsWith(`${SHELL_STORE_OWNER}/tables/${ACCOUNTS_TABLE}/`)).join(', '));
  check('an account holds no credential: who it is, what it is tied to and since when', [...db.rows.values()].every((v) => !/pass|secret|token|hash|cookie|session/i.test(JSON.stringify(v))) && (await accounts.list()).every((a) => a.$axf === ACCOUNT_FRAME && Object.keys(a).every((k) => ['$axf', 'id', 'username', 'uid', 'role', 'since', 'closed'].includes(k))));

  /* ------------------------------------------------------------------ the owner account: everything the console has is its own */
  {
    const odb = fakeDb();
    let k = 0;
    let owner = '';
    const acc = () => createAccounts({ store: () => odb.store(SHELL_STORE_OWNER), id: () => `o-${++k}`, now: () => new Date(clock), cacheMs: 0, owner: () => owner });
    check('with nothing handed over there is no owner account, and everything is as it was', acc().owner() === '' && (await acc().person({ username: 'early', role: 'admin' }))?.account === 'o-1');
    // the hand-over made the account's id itself: nobody it could have picked had signed in on this database
    const odb2 = fakeDb();
    const acc2 = () => createAccounts({ store: () => odb2.store(SHELL_STORE_OWNER), id: () => `o-${++k}`, now: () => new Date(clock), cacheMs: 0, owner: () => owner });
    owner = 'owner-account-made-by-the-move';
    const pat = await acc2().person({ username: 'pat', role: 'user' });
    check('a user who signs in first never gets the owner account', pat?.account === 'o-2' && pat.role === 'user');
    const boss = await acc2().person({ username: 'brett', role: 'admin' });
    check('the first hub admin to sign in is given the owner account instead of a new one', boss?.account === owner && boss.role === 'owner' && k === 2 && acc2().owner() === owner);
    check('and is the same account on every request after', (await acc2().person({ username: 'brett', role: 'admin' }))?.account === owner && (await acc2().list()).filter((a) => a.id === owner).length === 1 && (await acc2().list()).find((a) => a.id === owner)?.username === 'brett');
    const second = await acc2().person({ username: 'dana', role: 'admin' });
    check('a second hub admin gets an account of their own, and works in the owner\'s rows by role as before', second?.account === 'o-3' && userIdOf(second) === DB_CONSOLE_USER && userIdOf(boss) === DB_CONSOLE_USER);
    check('the owner account is never a user\'s: demoted on the hub, its holder gets nothing with it', (await acc2().person({ username: 'brett', role: 'user' })) === null && (await acc2().person({ username: 'brett', role: 'admin' }))?.account === owner);
    let refusedClose = '';
    try { await acc2().close('brett', 'dana'); } catch (e) { refusedClose = (e as Error).message; }
    const cmds = accountsCommands({ accounts: acc2(), by: () => 'dana' });
    let refusedCmd = '';
    try { await cmds.find((c) => c.id === ACCOUNT_COMMANDS.closeNow)!.run({ username: 'brett' }, {} as never); } catch (e) { refusedCmd = (e as Error).message; }
    check('the owner account cannot be closed, by the engine or by the command', /owner account/.test(refusedClose) && /owner account/.test(refusedCmd) && !(await acc2().list()).find((a) => a.id === owner)?.closed);
    const listed = (await cmds.find((c) => c.id === ACCOUNT_COMMANDS.list)!.run({}, {} as never)) as { said: string; owner: string };
    check('the list says which account is the owner account', listed.owner === owner && /brett \(owner, the owner account: everything on this console is its own/.test(listed.said) && !/dana \(owner, the owner account/.test(listed.said), listed.said);
    check('another user can still be closed', (await acc2().close('pat', 'brett'))?.id === 'o-2');
    // the hand-over picked the account of the hub admin who was already here
    owner = 'o-1';
    check('an admin who was here before the hand-over keeps the account they had: it is the owner account', (await acc().person({ username: 'early', role: 'admin' }))?.account === 'o-1' && acc().owner() === 'o-1' && k === 3);
    check('an id that is not an account id, or the console\'s own, is no owner account', (owner = 'console', acc().owner() === '') && (owner = 'not an id', acc().owner() === ''));
  }
  const none = createAccounts({ store: () => null });
  check('with no database nobody has an account, and it says so', await none.person({ username: 'sam', role: 'user' }).then(() => false, (e: Error & { code?: string }) => e.code === 'not_available'));
  // an answer is reused for a moment, and never past a close
  const cached = createAccounts({ store: () => db.store(SHELL_STORE_OWNER), id: () => `id-${++n}`, now: () => new Date(clock) });
  const pat = await cached.person({ username: 'pat', role: 'user' });
  const before = db.reads.length;
  await cached.person({ username: 'pat', role: 'user' });
  check('asked again within the half minute, the database is not read again', db.reads.length === before);
  await cached.close('pat', 'brett');
  check('a closed account is gone on the very next request', (await cached.person({ username: 'pat', role: 'user' }))?.account !== pat?.account);
  clock += 31_000;

  /* ------------------------------------------------------------------ the hub's signature, with and without its user id */
  const SECRET = 'test-wall-secret-0123456789abcdef0123456789';
  const NOW = 1_800_000_000;
  const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1' };
  const session = (user = 'brett', role = 'admin', perms = '*') => ({ host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': perms, 'x-auth-sig': wallSign(SECRET, user, role, perms, HOST_DOMAIN, NOW) });
  const sessionUid = (uid: string, user = 'brett', role = 'admin', perms = '*') => ({ ...session(user, role, perms), 'x-auth-uid': uid, 'x-auth-sig': wallSignUid(SECRET, uid, user, role, perms, HOST_DOMAIN, NOW) });
  const who = (headers: Record<string, string>) => callerOf({ method: 'GET', url: '/', headers }, (k) => env[k], NOW);
  check('a signed session names the hub username and role', JSON.stringify(who(session('sam', 'user', ''))) === '{"name":"sam","role":"user"}' && isOwner(who(session())) && !isOwner(who(session('sam', 'user', ''))) && !isOwner(null));
  check('a hub user id beside a signature that does not cover it is not read', who({ ...session('sam', 'user', ''), 'x-auth-uid': hub1 })?.uid === undefined);
  check('the form that signs the hub user id names it', who(sessionUid(hub1, 'sam', 'user', ''))?.uid === hub1);
  check('a hub user id changed after signing is refused', who({ ...sessionUid(hub1, 'sam', 'user', ''), 'x-auth-uid': hub2 }) === null);
  check('that form is never taken without an id, and the old form never with one', who({ ...sessionUid(hub1, 'sam', 'user', ''), 'x-auth-uid': '' }) === null && !wallVerify(SECRET, wallSign(SECRET, 'sam', 'user', '', HOST_DOMAIN, NOW), 'sam', 'user', '', HOST_DOMAIN, NOW, 120, hub1) && !wallVerify(SECRET, wallSignUid(SECRET, hub1, 'sam', 'user', '', HOST_DOMAIN, NOW), 'sam', 'user', '', HOST_DOMAIN, NOW));
  check('an id cannot be moved into the name: the two forms sign different messages', who({ ...session(`${hub1}|sam`.slice(0, 20), 'user', ''), 'x-auth-sig': wallSignUid(SECRET, hub1, 'sam', 'user', '', HOST_DOMAIN, NOW) }) === null);

  /* ------------------------------------------------------------------ what a user gets from the host: the page, nothing else */
  const files = loadHostFiles();
  const hostDb = fakeDb();
  // the owner picked another skin than the starter one: a user must never be drawn with it
  const otherSkin = PRESET_SKINS.find((id) => id !== STARTER_SKIN && files.assets('skin', id)) ?? '';
  hostDb.rows.set(`${SHELL_STORE_OWNER}/${LOOK_DOC}`, { $axf: 'appearance@1', defaultSkin: { id: otherSkin } });
  const shell = createAmberxShell({ db: hostDb as never });
  let ran = 0;
  shell.install({ id: 'notes', label: 'Notes', kind: 'app', commands: [{ id: 'add', label: 'Add a note', phrases: ['add a note *'], run: () => { ran++; return { added: true }; } }] } as never);
  const hostAccounts = createAccounts({ store: () => hostDb.store(SHELL_STORE_OWNER), cacheMs: 0 });
  let asking: Person | null = null;
  const asked: Person[] = [];
  shell.extend(accountsCommands({ accounts: hostAccounts, by: () => asking?.name ?? '' }));
  const host = createHost({ shell, env: (k) => env[k], now: () => NOW, page: files.page, assets: files.assets, accounts: hostAccounts, as: async (person, run) => { asked.push(person); asking = person; try { return await run(); } finally { asking = null; } } });
  const call = async (method: string, url: string, headers: Record<string, string>, body?: unknown) => {
    const r = await host.handle({ method, url, headers, body: body === undefined ? '' : JSON.stringify(body) } as HostRequest);
    let data: Record<string, unknown> | null = null;
    try { data = JSON.parse(r.body); } catch { data = null; }
    return { status: r.status, headers: r.headers, body: r.body, data };
  };
  const user = (extra: Record<string, string> = {}) => ({ ...session('sam', 'user', 'console.themes'), ...extra });
  const origin = { origin: `https://${HOST_DOMAIN}` };

  const page = await call('GET', '/', user({ accept: 'text/html,application/xhtml+xml' }));
  check('a user\'s page says AmberX is not ready for their account', page.status === 403 && /^text\/html/.test(page.headers['content-type']) && page.body.includes(NOT_READY_TITLE) && page.body.includes('signed in to axHub as sam') && page.body === notReadyHtml('sam'));
  check('that page runs no script and loads only the framework\'s stylesheet and the look', !/<script|\son[a-z]+=|javascript:|<a |<form|<button|<input/i.test(page.body) && [...page.body.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]).join() === '/axf.css,/look.css' && /script-src 'self'/.test(page.headers['content-security-policy']) && page.headers['cache-control'] === 'no-store');
  check('it sets no colour, size or font of its own', !/style=|<style/i.test(page.body) && /class="fx-state"[^>]* data-state="away"/.test(page.body) && page.body.includes('data-axf-asset="page:amberx-not-ready"'));
  check('it holds nothing of the console: no command, app, engine or address of the shell', !/amberx-desk|amberx-shell@1|main\.mjs|desktop\.css|notes|commands|\/api\//.test(page.body));
  const doc = notReadyPage('sam');
  check('the page is a page@1 document with one state and no press', pageProblems(doc).length === 0 && pageActions(doc as never).length === 0 && doc.blocks.length === 1, pageProblems(doc).join('; '));
  check('a name is never written into the page as markup', !notReadyHtml('<img src=x onerror=1>').includes('<img'));
  for (const path of ['/anything', '/settings', '/index.html']) check(`any other page a user opens (${path}) is the same page`, (await call('GET', path, user({ accept: 'text/html' }))).body === page.body);

  for (const [method, path, body] of [['GET', '/api/shell'], ['GET', '/'], ['POST', '/api/shell/run', { command: 'notes.add' }], ['POST', '/api/shell/run', { command: 'amberx.apps' }], ['POST', '/api/shell/voice', { text: 'add a note milk' }], ['POST', '/api/shell/voice', { text: 'who has an account' }], ['GET', '/main.mjs'], ['GET', '/page-errors.mjs'], ['GET', '/desktop.css'], ['GET', '/api/files/x'], ['PUT', '/'], ['DELETE', '/api/shell']] as Array<[string, string, unknown?]>) {
    const r = await call(method, path, user(method === 'POST' ? origin : {}), body);
    check(`a user gets nothing from ${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`, r.status === 403 && r.data?.code === NOT_READY_CODE && r.data.ok === false && Object.keys(r.data).sort().join() === '$axf,code,message,ok', `${r.status} ${r.body.slice(0, 120)}`);
  }
  check('no command of a user\'s ran, and nothing of a user\'s request ran as the owner: only the look-up of who they are runs as the console, the rest as the user', ran === 0 && asked.length > 0 && asked.every((p) => p === CONSOLE_PERSON || (p.role === 'user' && p.name === 'sam')) && asked.some((p) => p.role === 'user'));
  const mcp = await call('POST', '/mcp', user(), { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  check('a user\'s session opens nothing at axHub\'s door', mcp.status !== 200 && mcp.status !== 202);

  const base = await call('GET', '/axf.css', user());
  check('a user gets the framework\'s base stylesheet for that page', base.status === 200 && base.body === read('framework/ui/axf.css'));
  const userLook = await call('GET', '/look.css', user());
  const starter = shellLook(files.assets, null);
  check('a user\'s look is the starter one the framework ships, light and dark', userLook.status === 200 && !!starter && userLook.body === lookCss(starter) && /prefers-color-scheme: dark/.test(userLook.body));
  const ownerLook = await call('GET', '/look.css', session());
  check('never the look the owner picked', otherSkin !== '' && ownerLook.status === 200 && ownerLook.body !== userLook.body && ownerLook.body === lookCss(shellLook(files.assets, { $axf: 'appearance@1', defaultSkin: { id: otherSkin } })), `the owner's skin: ${otherSkin || 'none ships to compare with'}`);
  hostDb.reads.length = 0;
  await call('GET', '/look.css', user());
  await call('GET', '/', user({ accept: 'text/html' }));
  await call('GET', '/api/shell', user());
  await call('POST', '/api/shell/run', user(origin), { command: 'amberx.apps' });
  const userReads = hostDb.reads.filter((k) => !k.startsWith(`${SHELL_STORE_OWNER}/tables/${ACCOUNTS_TABLE}/`));
  check('nothing but their own account is read from the database for a user', userReads.length === 0, userReads.join(', '));

  /* ------------------------------------------------------------------ who it is comes from the hub's signature, never the page */
  const claims = [
    ['a body', () => call('POST', '/api/shell/run', user(origin), { command: 'amberx.apps', user: 'brett', role: 'admin', account: 'id-1', owner: true, as: 'brett' })],
    ['a query', () => call('GET', '/api/shell?user=brett&role=admin&account=id-1&as=brett', user())],
    ['headers a page can send', () => call('GET', '/api/shell', user({ 'x-user': 'brett', 'x-role': 'admin', 'x-account': 'id-1', 'x-amberx-user': 'brett', authorization: 'Bearer brett', cookie: 'user=brett; role=admin' }))],
    ['a hub user id the signature does not cover', () => call('GET', '/api/shell', user({ 'x-auth-uid': hub1 }))],
    ['the role header alone', () => call('GET', '/api/shell', user({ 'x-auth-role': 'admin' }))],
  ] as Array<[string, () => ReturnType<typeof call>]>;
  for (const [what, ask] of claims) { const r = await ask(); check(`claiming to be the owner in ${what} gets a user nothing`, (r.status === 403 && r.data?.code === NOT_READY_CODE) || r.status === 401, `${r.status}`); }
  const text = read('apps/devconsole/server/host.ts');
  const relayText = read('apps/devconsole/server/files-relay.ts');
  const code = text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  check('only callerOf reads the hub\'s headers, and nothing else in the host names a person', (code.match(/'x-auth-[a-z]+'/g) ?? []).length === 6 && code.indexOf("'x-auth-user'") > code.indexOf('export function callerOf') && code.indexOf("'x-auth-uid'") < code.indexOf('export const isOwner') && !/body\.(user|role|account|uid|owner)\b|cookie/i.test(code)
    // the one thing read from a query is the owner's own pass to look at a desktop (amberx-people@1): after the hub's signed headers said it is the owner, and it names nobody by itself
    && (code.match(/searchParams/gi) ?? []).length === 1 && code.indexOf('URLSearchParams') > code.indexOf('if (!isOwner(caller)) return user(req, method, path, person);') && /\.get\('as'\)/.test(code));
  check('the file path asks the same question', /callerOf\(asHost, o\.env, now\(\)\)/.test(relayText) && /if \(!isOwner\(caller\) && !usersIn\) return done\(403, NOT_READY_CODE/.test(relayText) && relayText.indexOf('isOwner(caller)') < relayText.indexOf('o.files.access('));
  check('the host keeps no live connection a person could be remembered on', !/WebSocket|EventSource|text\/event-stream|\.on\('upgrade'/.test(code + read('apps/devconsole/server/main.ts')));

  /* ------------------------------------------------------------------ a user and the files */
  const relay = createFilesRelay({ files: { access: async () => { throw new Error('asked for a user'); } } as never, service: (async () => { throw new Error('reached the file service'); }) as never, env: (k) => env[k], now: () => NOW });
  const relayAsk = async (headers: Record<string, string>) => {
    const out = { status: 0, body: '' };
    const req = { url: '/api/files/some-access', method: 'GET', headers, resume() { /* drained */ } } as unknown as IncomingMessage;
    const res = { headersSent: false, writeHead(status: number) { out.status = status; }, end(text?: string) { out.body = text ?? ''; } } as unknown as ServerResponse;
    try { await relay.handle(req, res); } catch (e) { out.body = (e as Error).message; }
    return out;
  };
  const userFile = await relayAsk(user());
  check('a user gets no file, and the file store is not even asked', userFile.status === 403 && JSON.parse(userFile.body).code === NOT_READY_CODE);
  check('signed out, no file either', (await relayAsk({ host: HOST_DOMAIN })).status === 401);

  /* ------------------------------------------------------------------ the owner */
  const view = await call('GET', '/api/shell', session());
  check('the owner gets the shell, as before', view.status === 200 && view.data?.shell === 'amberx-shell@1' && asked[asked.length - 1]?.role === 'owner' && asked[asked.length - 1]?.name === 'brett' && asked[asked.length - 1]?.account.length > 8);
  check('the owner still gets in when the accounts cannot be read', (await createHost({ shell: createAmberxShell(), env: (k) => env[k], now: () => NOW, accounts: createAccounts({ store: () => null }) }).handle({ method: 'GET', url: '/api/shell', headers: session() } as HostRequest)).status === 200);
  check('a user does not, whatever the accounts say', (await createHost({ shell: createAmberxShell(), env: (k) => env[k], now: () => NOW, accounts: { person: async () => ({ account: 'x', role: 'owner', name: 'sam', by: 'uid' }) } }).handle({ method: 'GET', url: '/api/shell', headers: user() } as HostRequest)).status === 403);
  check('the owner\'s commands are commands of the shell with words to say', Object.values(ACCOUNT_COMMANDS).every((id) => shell.commands().some((c) => c.id === `amberx.${id}` && c.phrases.length > 0 && c.group === 'Accounts')));
  const listed = await call('POST', '/api/shell/voice', { ...session(), ...origin }, { text: 'who has an account' });
  const names = ((listed.data?.accounts ?? []) as Account[]).map((a) => a.username).sort().join();
  check('by voice: "who has an account" lists the owner and the user who came by', listed.status === 200 && listed.data?.$axf !== undefined && names === 'brett,sam' && /2 open accounts/.test(String(listed.data?.said)), JSON.stringify(listed.data).slice(0, 300));
  const samId = ((listed.data?.accounts ?? []) as Account[]).find((a) => a.username === 'sam')?.id;
  const askedFirst = await call('POST', '/api/shell/voice', { ...session(), ...origin }, { text: 'close the account of sam' });
  check('closing an account is asked first', askedFirst.status === 200 && askedFirst.data?.needsConfirm === true && askedFirst.data.closed === false && (await hostAccounts.list()).every((a) => !a.closed));
  check('the owner cannot close his own', (await call('POST', '/api/shell/run', { ...session(), ...origin }, { command: `amberx.${ACCOUNT_COMMANDS.close}`, args: { username: 'brett', confirm: true } })).status === 400);
  check('nobody to close is said, not done', (await call('POST', '/api/shell/run', { ...session(), ...origin }, { command: `amberx.${ACCOUNT_COMMANDS.close}`, args: { username: 'nobody', confirm: true } })).status === 404);
  const shut = await call('POST', '/api/shell/voice', { ...session(), ...origin }, { text: 'confirm close the account of sam' });
  const samRow = (await hostAccounts.list()).find((a) => a.id === samId);
  check('by voice: "confirm close the account of sam" closes it, and says who did', shut.status === 200 && shut.data?.closed === true && samRow?.closed?.by === 'brett', JSON.stringify(shut.data));
  await call('GET', '/', user({ accept: 'text/html' }));
  const samNew = (await hostAccounts.list()).find((a) => a.username === 'sam' && !a.closed);
  check('the username that signs in again starts with a new, empty account', !!samNew && samNew.id !== samId);
  check('there is no way to sign up or to make an account here: the only commands are list and close', Object.keys(ACCOUNT_COMMANDS).sort().join() === 'close,closeNow,list' && !shell.commands().some((c) => /sign.?up|register|invite|password/i.test(`${c.id} ${c.label}`)) && ACCOUNTS_FRAME === 'amberx-accounts@1');

  /* ------------------------------------------------------------------ nothing is kept anywhere but axHub */
  const lib = read('framework/core/amberx-accounts.ts');
  const libCode = lib.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  check('the accounts keep nothing in a file, in the browser or in the environment', !/node:fs|writeFile|localStorage|sessionStorage|indexedDB|document\.cookie|process\.env/.test(libCode) && !/from 'node:/.test(libCode));
  check('and nothing that signs anybody in: no password, hash or session of their own', !/password|bcrypt|scrypt|argon|createHash|set-cookie/i.test(libCode));
  const mainText = read('apps/devconsole/server/main.ts');
  check('the process keeps the accounts in the shell\'s rows on axHub and carries who asked per request', /createAccounts\(\{ store: \(\) => \(db \? db\.store\(SHELL_STORE_OWNER\) : null\), owner: \(\) => ownerAccount \}\)/.test(mainText) && /new AsyncLocalStorage<Person>\(\)/.test(mainText) && /accounts, as: \(person, run\) => asking\.run\(person, run\)/.test(mainText));

  /* ------------------------------------------------------------------ every request tells the database who is asking */
  {
    // the real layer (amberx-db@1) over the tests' stand-in Postgres, wired the way main.ts wires it
    const who = new AsyncLocalStorage<Person>();
    const walls = standInWalls(standInData());
    const db = createAmberxDb({ sql: walls, user: () => userIdOf(who.getStore()) });
    const NOTES = 'apps/notes';
    const saved: string[] = [];
    const made = await who.run(CONSOLE_PERSON, async () => {
      const sh = createAmberxShell({ db });
      sh.install({ id: 'notes', label: 'Notes', kind: 'app', commands: [
        { id: 'save', label: 'Save a note', run: async (args: Record<string, unknown>) => { await db.table(NOTES, 'notes').put('n1', { text: String(args.text) }); saved.push(db.user()); return { saved: true }; } },
        { id: 'read', label: 'Read the note', effect: 'read', run: async () => ({ note: await db.table(NOTES, 'notes').get('n1', null), mine: await db.table(NOTES, 'notes').ids() }) },
      ] } as never);
      const acc = createAccounts({ store: () => db.store(SHELL_STORE_OWNER), cacheMs: 0 });
      return { sh, acc, host: createHost({ shell: sh, env: (k) => env[k], now: () => NOW, page: files.page, assets: files.assets, accounts: acc, as: (person, run) => who.run(person, run) }) };
    });
    // a request arrives with nobody asking, the way main.ts hands it over (`asking.exit`)
    const ask = async (headers: Record<string, string>, command: string, args: Record<string, unknown> = {}) => {
      const r = await who.exit(() => made.host.handle({ method: 'POST', url: '/api/shell/run', headers: { ...headers, ...origin }, body: JSON.stringify({ command, args }) } as HostRequest));
      let data: any = null; try { data = JSON.parse(r.body); } catch { data = null; }
      return { status: r.status, data };
    };
    const put = await ask(session(), 'notes.save', { text: 'the owner\'s' });
    const got = await ask(session(), 'notes.read');
    check('the owner\'s request reads and saves the console\'s rows', put.status === 200 && saved.join() === DB_CONSOLE_USER && JSON.stringify(got.data?.result?.note ?? got.data?.note ?? got.data) .includes('the owner\'s'), JSON.stringify(got.data).slice(0, 200));
    const sam = await who.run(CONSOLE_PERSON, () => made.acc.person({ username: 'sam', role: 'user' }));
    const samPerson: Person = { account: sam!.account, role: 'user', name: 'sam', by: 'username' };
    check('a user\'s rows are kept under their account id, never their name, and never the console\'s id', userIdOf(samPerson) === sam!.account && sam!.account !== 'sam' && sam!.account !== DB_CONSOLE_USER && userIdOf({ ...samPerson, account: DB_CONSOLE_USER }) === null && userIdOf({ ...samPerson, account: '' }) === null && userIdOf({ ...samPerson, account: 'sam; DROP' }) === null && userIdOf(null) === null && userIdOf({ ...samPerson, role: 'owner' }) === DB_CONSOLE_USER);
    // what the next steps will let a user do, run the way the host runs a user's part of a request: as that user
    const asSam = await who.run(samPerson, async () => ({ note: await db.table(NOTES, 'notes').get('n1', null), ids: await db.table(NOTES, 'notes').ids(), look: await db.store(SHELL_STORE_OWNER).value('tables/accounts/index.json', null) }));
    check('as a user, the same code finds nothing of the owner\'s: not the note, not the list, not the accounts', asSam.note === null && asSam.ids.length === 0 && asSam.look === null);
    await who.run(samPerson, () => db.table(NOTES, 'notes').put('n1', { text: 'sam\'s' }));
    const after = await ask(session(), 'notes.read');
    check('what a user saves under the same row id is theirs, and the owner\'s stays the owner\'s', JSON.stringify(after.data).includes('the owner\'s') && !JSON.stringify(after.data).includes('sam\'s') && JSON.stringify(await who.run(samPerson, () => db.table(NOTES, 'notes').get('n1'))) === JSON.stringify({ text: 'sam\'s' }));
    const nobody = await who.exit(async () => { try { await db.table(NOTES, 'notes').get('n1'); return 'answered'; } catch (e) { return String((e as { code?: string }).code); } });
    const noAccount = await who.run({ account: '', role: 'user', name: 'pat', by: 'none' }, async () => { try { await db.table(NOTES, 'notes').ids(); return 'answered'; } catch (e) { return String((e as { code?: string }).code); } });
    check('a part of a request that says nobody is asking gets nothing, and so does a user with no account id', nobody === 'refused' && noAccount === 'refused');
    const samTries = await ask(user(), 'notes.read');
    check('a user\'s own request still runs no command', samTries.status === 403 && samTries.data?.code === NOT_READY_CODE);
    await who.run(samPerson, () => db.uninstall(NOTES));
    const kept = await ask(session(), 'notes.read');
    check('uninstalling for a user removes only that user\'s rows: the owner\'s note is still there', JSON.stringify(kept.data).includes('the owner\'s') && (await who.run(samPerson, () => db.table(NOTES, 'notes').get('n1', null))) === null && walls.installed().includes(NOTES));
  }
  check('main.ts asks who is asking for every statement: start-up and timers as the console, a request as nobody until the host has said who', /createAmberxDb\(\{ sql, user: \(\) => userIdOf\(asking\.getStore\(\)\) \}\)/.test(mainText) && /asking\.exit\(\(\) => host\.handle\(request\)\)/.test(mainText) && /asking\.run\(CONSOLE_PERSON, main\)/.test(mainText));
  const hostText = read('apps/devconsole/server/host.ts');
  check('the host runs the look-up of who somebody is and axHub\'s own door as the console, and everything else as the person', /as\(CONSOLE_PERSON, \(\) => accounts\.person\(/.test(hostText) && /as\(CONSOLE_PERSON, \(\) => o\.mcp!\.handle\(message\)\)/.test(hostText) && /return as\(person, \(\) => \{\n\s+if \(!isOwner\(caller\)\) return user\(req, method, path, person\);/.test(hostText) && /return pass !== null \? viewAs\(req, method, path, pass\) : serve\(ownerWorld, req, method, path\);/.test(hostText));

  /* ------------------------------------------------------------------ the wall in front */
  const inst = read('deploy/install-devconsole.sh');
  check('the live console\'s wall passes every signed-in hub account on, on every path', /axf_wall_labels RUN "\$R" "\$\(axf_wall_verify_url "\$WALL_HUB" "\$\(\[ "\$WALL_USERS" = on \] && echo \/ \|\| true\)"\)"/.test(inst) && /WALL_USERS="\$\{AXF_WALL_USERS:-on\}"/.test(inst));
  check('a client cannot send the hub user id itself: it is stripped with the rest', /AXF_WALL_HEADERS="\$AXF_WALL_HEADERS,X-Auth-Uid"/.test(inst) && inst.indexOf('AXF_WALL_HEADERS="$AXF_WALL_HEADERS,X-Auth-Uid"') < inst.indexOf('axf_wall_labels RUN'));
  check('the installer proves what a user gets: no data, no command, only the not-ready page', /"on:"\*":200 401 403 page"/.test(inst) && inst.includes('not ready for your account') && NOT_READY_TITLE.includes('not ready for your account') && /who_ok "\$WHO_IN" \|\| STATE=failed/.test(inst));
  check('the sandbox stays hub admins only', /AXF_WALL_USERS=off/.test(read('deploy/install-sandbox.sh')));
  const dry = read('deploy/dryrun/devconsole.sh');
  check('the dry run tests the new rule instead of dropping the check', /hands a signed-in user the shell/.test(dry) && /is not the not-ready page/.test(dry) && /auth\/verify\?user_paths=\/\]/.test(dry));

  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ amberx-accounts@1: ${passed} checks`);
  if (failed) process.exit(1);
}

void main();
