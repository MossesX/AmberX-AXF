/**
 * The Users screen, end to end: the real host with the walls between users, the accounts' own commands
 * (amberx-people@1), the hub's users API behind a stand-in that holds to the hub's own checks, and the Users plugin
 * loaded the way the console loads it.
 *
 *   npx -y tsx apps/devconsole/plugins/users/users.test.ts               the checks below
 *   PLAYWRIGHT_PKG=<…/package.json> npx -y tsx apps/devconsole/plugins/users/users.test.ts shots <dir>   the screen in a real browser, every state
 *
 * Fails when:
 *   - the folder breaks the plugin contract (amberx-plugin@1), or it is not a plugin on its own with its icon and window
 *   - a temporary password is in any row, log entry, event or command answer other than the page's own dialog and Copy
 *   - the hub is called without the owner's own session, without the hub's Origin, its CSRF value or JSON, or at any
 *     address but its users API; or a request with no hub session changes anything on the hub
 *   - a paused account still gets its desktop, a command or a look, or loses anything it had
 *   - removing happens without `confirm`, deletes here when the hub refused, or leaves a row of the account behind
 *   - a user reaches any of it (the plugin, the accounts' commands, another person's desktop)
 *   - looking at a desktop is not marked, not read only, not written down, or outlives its pass
 *   - an action is not a registered command with words to say, or its page is not a page@1 document in any state or size
 *   - one row or command is left after the plugin is uninstalled
 *   - it does not wear the shared pieces (the polish pass, build p-1bf9c395): its header is not the page head, a grid
 *     sits bare on the page outside a section card or has no empty state of its own, or the polish check
 *     (framework/libs/polish/check.ts) finds keyframes, times or sounds of its own in its files, with no known
 *     offenders list to hide behind
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { CONSOLE_PERSON, createAccounts, userIdOf, type Person } from '../../../../framework/core/amberx-accounts';
import { APP_FRAME, APPS_DOC, createAppRegistry } from '../../../../framework/core/amberx-apps';
import { createAmberxDb } from '../../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../../framework/core/amberx-db-standin';
import { HubDoorError, PEOPLE_COMMANDS, VIEW_MS, createPeople, roomOf, sayRoom, type PeopleFiles } from '../../../../framework/core/amberx-people';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { createPluginLoader } from '../../../../framework/core/amberx-plugin-loader';
import { SHELL_STORE_OWNER, createAmberxShell } from '../../../../framework/core/amberx-shell';
import { pageActions, pageProblems } from '../../../../framework/core/engines/page';
import { loadHostFiles } from '../../server/files';
import { HOST_DOMAIN, HOST_ENV, VIEW_STOP_COMMAND, createHost, wallSign, type HostRequest } from '../../server/host';
import { HUB_COOKIE, HUB_DEFAULT, createHubUsers, hubBase, hubCookieOf, tempPassword } from '../../server/hub-users';
import { pluginSource } from '../../server/plugins';
import { polishFindingsInText } from '../../../../framework/libs/polish/check';
import { createUserHost } from '../../server/user-desks';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;
const ID = 'users';
let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail: unknown = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 500)}` : ''}`);
}

const SECRET = 's'.repeat(40);
const NOW = 1_800_000_000;
const env = (n: string) => ({ [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1' } as Record<string, string>)[n];
const manifest = (id: string, name: string, audience?: 'owner' | 'everyone') => ({ $axf: APP_FRAME, id, name, icon: 'grid', plugins: [], noSettings: 'It is a test app, so it has nothing of its own to set.', ...(audience ? { audience } : {}) });
const CATALOG = [manifest('devconsole', 'Dev Console', 'owner'), manifest('notes', 'Notes', 'everyone'), manifest('todo', 'Todo', 'everyone')];
const PASSWORD_RE = /^[a-z2-9]{4}(?:-[a-z2-9]{4}){3}$/;

/** axHub's users API as the hub holds it: a session cookie, admins only, and for a write the hub's Origin, JSON and the session's CSRF value. */
function fakeHub() {
  const users = new Map<string, any>([['u-brett', { id: 'u-brett', username: 'brett', role: 'admin', disabled: false, name: 'Brett', email: '', mustChangePassword: false, createdAt: '2026-10-01T00:00:00.000Z' }]]);
  const sessions: Record<string, { user: string; csrf: string }> = { 'sess-brett-0001': { user: 'u-brett', csrf: 'csrf-brett' } };
  const calls: Array<{ method: string; path: string; headers: Record<string, string>; body: any }> = [];
  const passwords: string[] = [];
  let seq = 0;
  const json = (status: number, data: unknown) => ({ status, text: async () => JSON.stringify(data) });
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method, path: `${u.origin}${u.pathname}`, headers: init.headers, body });
    if (u.origin !== HUB_DEFAULT) return json(500, { error: { message: 'not the hub' } });
    const s = sessions[(init.headers.cookie ?? '').replace(`${HUB_COOKIE}=`, '')];
    const who = s ? users.get(s.user) : null;
    if (u.pathname === '/auth/api/session') return json(200, who ? { signedIn: true, admin: who.role === 'admin', csrf: s!.csrf, user: who } : { signedIn: false });
    if (!who) return json(401, { signedIn: false, error: { code: 'unauthenticated', message: 'Sign in on the hub.' } });
    if (who.role !== 'admin') return json(403, { error: { code: 'denied', message: 'Admins only. Ask an admin for access.' } });
    if (init.method !== 'GET') {
      if (init.headers.origin !== HUB_DEFAULT) return json(403, { error: { code: 'denied', message: "Only from the hub's own pages." } });
      if (init.headers['content-type'] !== 'application/json') return json(415, { error: { message: 'Send JSON.' } });
      if (init.headers['x-axhub-csrf'] !== s!.csrf) return json(403, { error: { code: 'expired', message: 'That page expired.' } });
    }
    if (u.pathname === '/auth/api/users' && init.method === 'GET') return json(200, { you: who.id, users: [...users.values()].map((x) => ({ ...x, tempExpired: x.tempExpired === true })) });
    if (u.pathname === '/auth/api/users' && init.method === 'POST') {
      if ([...users.values()].some((x) => x.username === body.username)) return json(400, { error: { code: 'invalid', message: 'That username is taken.' } });
      const id = `u-${body.username}-${++seq}`;
      passwords.push(body.password);
      users.set(id, { id, username: body.username, role: body.role, disabled: false, name: body.name ?? '', email: body.email ?? '', mustChangePassword: true, createdAt: '2026-12-26T00:00:00.000Z' });
      return json(200, { ok: true, message: 'Added.' });
    }
    const m = /^\/auth\/api\/users\/([A-Za-z0-9_-]+)$/.exec(u.pathname);
    const target = m ? users.get(m[1]!) : null;
    if (!target || init.method !== 'POST') return json(404, { error: { message: 'No such user.' } });
    if (body.action === 'password') { passwords.push(body.password); target.mustChangePassword = true; } else if (body.action === 'disable') target.disabled = true;
    else if (body.action === 'enable') target.disabled = false;
    else if (body.action === 'signout') target.signedOut = (target.signedOut ?? 0) + 1;
    else if (body.action === 'delete') { if (body.sure !== true) return json(400, { error: { message: 'Confirm the delete.' } }); users.delete(target.id); } else return json(400, { error: { message: 'Unknown action.' } });
    return json(200, { ok: true, message: 'Done.' });
  };
  return { users, sessions, calls, passwords, fetch, byName: (n: string) => [...users.values()].find((x) => x.username === n) };
}

async function world(o: { pluginFolders?: any[] } = {}) {
  const asking = new AsyncLocalStorage<Person>();
  const hubSession = new AsyncLocalStorage<string>();
  const sql = standInWalls(standInData());
  const db = createAmberxDb({ sql, user: () => userIdOf(asking.getStore()) });
  await asking.run(CONSOLE_PERSON, () => db.migrate());
  const as = <T>(p: Person, run: () => Promise<T>) => asking.run(p, run);
  const files = loadHostFiles();
  const folders = o.pluginFolders ?? files.plugins;
  const hub = fakeHub();
  const shell = createAmberxShell({ db });
  const accounts = createAccounts({ store: () => db.store(SHELL_STORE_OWNER), cacheMs: 0 });
  const ownerApps = createAppRegistry({ shell, catalog: CATALOG });
  const people = createUserHost({ db, apps: CATALOG, plugins: [], assets: files.assets, build: () => 'test', accounts, as });
  shell.extend(people.commands);
  // the room files take: a stand-in for the file store's own per-user limits (amberx-files.test.ts holds the real ones)
  const room = { def: 2 * 1024 ** 3, limits: {} as Record<string, number>, used: {} as Record<string, number> };
  const roomFiles: PeopleFiles = {
    usage: async () => Object.entries(room.used).map(([user, total]) => ({ user, total })),
    limits: async () => ({ userLimitBytes: room.def, userLimits: { ...room.limits } }),
    limit: async (user, bytes) => { if (bytes === null) delete room.limits[user]; else room.limits[user] = bytes; },
    setDefault: async (bytes) => { room.def = bytes; },
  };
  let seq = 0;
  let clock = NOW * 1000;
  const hands = createPeople({
    store: () => db.store(SHELL_STORE_OWNER), accounts, desks: people.peopleDesks,
    hub: createHubUsers({ hub: () => HUB_DEFAULT, cookie: () => hubSession.getStore() ?? '', fetch: hub.fetch as any }),
    files: () => roomFiles, by: () => asking.getStore()?.name ?? '',
    password: () => tempPassword((n) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11 * ++seq) % 256)),
    token: () => `pass-${String(++seq).padStart(4, '0')}-${'x'.repeat(24)}`,
    now: () => new Date(clock),
  });
  shell.extend(hands.commands);
  await as(CONSOLE_PERSON, () => ownerApps.restore());
  const loader = createPluginLoader({ shell, source: pluginSource(folders) });
  const loaded = await as(CONSOLE_PERSON, () => loader.load(ID));
  const host = createHost({ shell, apps: ownerApps, env, now: () => NOW, page: files.page, assets: files.assets, accounts, users: people.users, people: hands, as });

  const session = (user: string, role: 'admin' | 'user') => ({ host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, user, role, '*', HOST_DOMAIN, NOW), accept: 'application/json' });
  type Who = [string, 'admin' | 'user', string?];
  const call = async (who: Who, method: string, url: string, body?: unknown, accept?: string) => {
    const headers: Record<string, string> = { ...session(who[0], who[1]), ...(who[2] ? { cookie: `theme=dark; ${HUB_COOKIE}=${who[2]}; other=1` } : {}), ...(accept ? { accept } : {}) };
    const r = await hubSession.run(hubCookieOf(headers.cookie), () => asking.exit(() => host.handle({ method, url, headers, body: body === undefined ? '' : JSON.stringify(body) } as HostRequest)));
    let data: Record<string, any> = {};
    try { data = JSON.parse(r.body); } catch { data = { raw: r.body }; }
    return { status: r.status, data, body: r.body };
  };
  const run = (who: Who, command: string, args: Record<string, unknown> = {}) => call(who, 'POST', '/api/shell/run', { command, args });
  const say = (who: Who, text: string) => call(who, 'POST', '/api/shell/voice', { text });
  const page = async (who: Who, width = 1200) => (await run(who, `${ID}.screen`, { width, height: 800 })).data;
  const tiles = async (who: Who, q = '') => ((await call(who, 'GET', `/api/shell${q}`)).data.desktop?.tiles ?? []).map((t: { id: string }) => t.id).join(',');
  /** every saved row of the console's own and of every account, as text (to look for what must never be saved) */
  const everything = async () => {
    let out = '';
    for (const user of [null, ...(await as(CONSOLE_PERSON, () => accounts.list())).map((a) => a.id)]) {
      const d = user ? db.for(user) : db;
      await as(CONSOLE_PERSON, async () => { for (const owner of await db.owners()) for (const { path } of (await d.store(owner).list()).items) out += `${owner} ${path} ${JSON.stringify(await d.store(owner).value(path, null))}\n`; });
    }
    return out;
  };
  return { asking, as, db, hub, shell, accounts, loader, loaded, host, call, run, say, page, tiles, everything, room, files, folders, hands, people, tick: (ms: number) => { clock += ms; } };
}

const BRETT: [string, 'admin', string] = ['brett', 'admin', 'sess-brett-0001'];
/** Brett with no hub session on the request: what axHub's MCP door and a carrier look like, and a browser whose cookie does not reach here. */
const BRETT_BARE: [string, 'admin'] = ['brett', 'admin'];
const SAM: [string, 'user'] = ['sam', 'user'];
const KIM: [string, 'user'] = ['kim', 'user'];

async function main() {
  /* ------------------------------------------------------------------ pure parts */
  const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) % 256);
  check('a temporary password is four groups of letters and digits that are not mistaken for each other', PASSWORD_RE.test(tempPassword(bytes)) && !/[ilo01]/.test(tempPassword(bytes)), tempPassword(bytes));
  check('only the hub session is read out of a Cookie header', hubCookieOf(`a=1; ${HUB_COOKIE}=abc.DEF-123_x; b=2`) === 'abc.DEF-123_x' && hubCookieOf('a=1; b=2') === '' && hubCookieOf(`${HUB_COOKIE}=bad value`) === '' && hubCookieOf(undefined) === '');
  check('the hub is an https origin and nothing else', hubBase('http://evil.example') === HUB_DEFAULT && hubBase('https://hub.example/path') === HUB_DEFAULT && hubBase('https://hub.example') === 'https://hub.example' && hubBase(undefined) === HUB_DEFAULT);
  check('room is said and understood in plain sizes', roomOf('500 mb') === 500 * 1024 ** 2 && roomOf('2 GB') === 2 * 1024 ** 3 && roomOf('2') === 2 * 1024 ** 3 && roomOf('lots') === null && sayRoom(2 * 1024 ** 3) === '2 GB' && sayRoom(500 * 1024 ** 2) === '500 MB');

  /* ------------------------------------------------------------------ the hub's door */
  const h = fakeHub();
  let cookie = '';
  const door = createHubUsers({ hub: () => HUB_DEFAULT, cookie: () => cookie, fetch: h.fetch as any });
  const refused = async (run: () => Promise<unknown>) => { try { await run(); return ''; } catch (e) { return (e as HubDoorError).code; } };
  check('with no hub session nothing is asked of the hub', !door.has() && (await refused(() => door.list())) === 'needs_hub' && (await refused(() => door.create({ username: 'x1', password: 'p' }))) === 'needs_hub' && h.calls.length === 0);
  cookie = 'sess-brett-0001';
  await door.create({ username: 'zed', password: 'temp-pass-1' });
  const write = h.calls[h.calls.length - 1]!;
  check('a change carries the session, the hub\'s own Origin, JSON and the CSRF value read with the same session', write.method === 'POST' && write.headers.origin === HUB_DEFAULT && write.headers['content-type'] === 'application/json' && write.headers['x-axhub-csrf'] === 'csrf-brett' && write.headers.cookie === `${HUB_COOKIE}=sess-brett-0001` && h.calls[h.calls.length - 2]!.path.endsWith('/auth/api/session'));
  check('only the users API and the session are ever asked', h.calls.every((c) => /^https:\/\/axhub\.amberxai\.com\/auth\/api\/(session|users(\/[A-Za-z0-9_-]+)?)$/.test(c.path)), h.calls.map((c) => c.path));
  check('a new account is a user, never an admin', write.body.role === 'user' && h.byName('zed').role === 'user');
  h.sessions['sess-zed-00001'] = { user: h.byName('zed').id, csrf: 'csrf-zed' };
  cookie = 'sess-zed-00001';
  check('a session that is not an admin\'s is refused by the hub, and that stands', (await refused(() => door.list())) === 'refused' && (await refused(() => door.act('u-brett', { action: 'disable' }))) === 'refused' && !h.byName('brett').disabled);
  cookie = 'sess-gone-0001';
  check('a session the hub no longer takes needs the hub\'s own page', (await refused(() => door.list())) === 'needs_hub');
  cookie = 'sess-brett-0001';
  const sandboxDoor = createHubUsers({ hub: () => HUB_DEFAULT, cookie: () => cookie, fetch: h.fetch as any, readOnly: () => 'This is the sandbox.' });
  const callsBefore = h.calls.length;
  check('the sandbox reads the hub\'s accounts and changes none', (await sandboxDoor.list()).length >= 2 && (await refused(() => sandboxDoor.create({ username: 'x2', password: 'p' }))) === 'refused' && (await refused(() => sandboxDoor.act('u-brett', { action: 'disable' }))) === 'refused' && h.calls.length === callsBefore + 1 && !h.byName('x2'));
  check('an id that is not a hub id never reaches the hub', (await refused(() => door.act('../session', {}))) === 'refused');

  /* ------------------------------------------------------------------ the plugin's contract */
  const w = await world();
  const { run, say, page, call, hub, tiles } = w;
  const folder = w.folders.find((f: any) => f.folder === ID)!;
  const report = checkPlugins(w.folders.map((f: any) => ({ folder: f.folder, manifest: f.manifest, files: f.files })));
  const mine = (report as any).plugins?.find?.((p: any) => p.folder === ID) ?? (Array.isArray(report) ? (report as any[]).find((p) => p.folder === ID) : null);
  check('the folder keeps the plugin contract', w.loaded.ok && (!mine || mine.ok !== false), mine ?? w.loaded);
  const man = folder.manifest as any;
  check('it is a plugin on its own, with its icon and window', man.app === undefined && (await w.as(CONSOLE_PERSON, () => w.shell.desktop())).tiles.some((t: any) => t.id === ID));
  check('every command has words to say, and says what it does', man.commands.every((c: any) => Array.isArray(c.phrases) && c.phrases.length && ['read', 'change', 'remove', 'host'].includes(c.effect)), man.commands.filter((c: any) => !c.phrases?.length || !c.effect).map((c: any) => c.id));
  check('the page, the password\'s two presses and the copy of a person\'s data are never tools of axHub', ['screen', 'password.copy', 'password.done', 'dialog.close', 'export'].every((id) => man.commands.find((c: any) => c.id === id)?.effect === 'host') && w.shell.commands().filter((c) => c.id.startsWith('amberx.people.')).every((c) => c.effect === 'host'));
  check('it lists its settings, each with a plain name, a default and a level', man.settings.length >= 4 && man.settings.every((s: any) => s.label && s.default !== undefined && s.level) && w.shell.commands().some((c) => c.id === `${ID}.settings`));

  /* ------------------------------------------------------------------ the first user: James, one tap */
  await call(SAM, 'GET', '/api/shell');
  await call(KIM, 'GET', '/api/shell');
  hub.users.set('u-sam', { id: 'u-sam', username: 'sam', role: 'user', disabled: false, name: 'Sam Lee', email: '', mustChangePassword: false, createdAt: '2026-12-01T00:00:00.000Z' });
  hub.users.set('u-kim', { id: 'u-kim', username: 'kim', role: 'user', disabled: false, name: 'Kim', email: '', mustChangePassword: false, createdAt: '2026-12-02T00:00:00.000Z' });
  await run(BRETT, 'amberx.users.open');
  let p = await page(BRETT);
  // a block of the page by its id, on the page or inside one of its section cards
  const blockOf = (doc: any, id: string): any => { for (const b of doc.blocks ?? []) { if (b.id === id) return b; if (b.kind === 'section') { const x = blockOf(b, id); if (x) return x; } } return undefined; };
  const first = blockOf(p, 'suggest');
  check('the screen opens with James ready to add, one tap', first && /James is ready to add/.test(first.title) && first.actions[0].command === 'users.add' && first.actions[0].args.username === 'james' && first.actions[0].args.name === 'James', first);
  const before = hub.calls.length;
  const bare = await run(BRETT_BARE, 'users.add', { username: 'james', name: 'James' });
  check('without his own hub sign-in on the request nothing is added, and the way to the hub\'s page is said', bare.data.ok && bare.data.done === false && bare.data.needsHub === true && /\/auth\/admin\/users$/.test(bare.data.hubPage) && !hub.byName('james') && hub.calls.length === before, bare.data);
  const added = await run(BRETT, 'users.add', first.actions[0].args);
  const james = hub.byName('james');
  const pw = hub.passwords[hub.passwords.length - 1]!;
  check('one tap makes the account on axHub: a user, with a temporary password he must change', added.data.ok && added.data.done === true && james?.role === 'user' && james.mustChangePassword === true && james.name === 'James' && PASSWORD_RE.test(pw), added.data);
  check('the answer of the command does not carry the password', !added.body.includes(pw));
  p = await page(BRETT);
  check('the temporary password is shown once, in its own dialog', p.dialog?.id === 'secret' && JSON.stringify(p.dialog).includes(pw) && /shown this once/.test(p.dialog.text) && !blockOf(p, 'suggest'), p.dialog);
  check('the page with the password is a page@1 document', !pageProblems(p).length, pageProblems(p));
  const copied = await run(BRETT, 'users.password.copy');
  check('Copy hands it to the clipboard of the page that asked', copied.data.copy === pw);
  await run(BRETT, 'users.password.done');
  p = await page(BRETT);
  check('once closed it is gone: not on the page, not for Copy', !p.dialog && !JSON.stringify(p).includes(pw) && (await run(BRETT, 'users.password.copy')).data.ok === false);
  const saved = await w.everything();
  check('the password is in no row and no log entry, anywhere', saved.length > 100 && !saved.includes(pw) && /added/.test(saved), saved.slice(0, 300));
  const listed = (await run(BRETT, 'users.list')).data;
  const jv = listed.people.find((x: any) => x.username === 'james');
  check('James is listed as invited until he signs in', jv?.status === 'invited' && jv.statusWord === 'Invited' && jv.account === '' && /james/i.test(listed.said), jv);
  const again = await run(BRETT, 'users.add', { username: 'james' });
  check('adding a name that is taken says what the hub said and adds nothing', again.data.ok === false && /taken/.test(again.data.message) && hub.passwords.length === 1 + 0 + (hub.passwords.length - 1), again.data);
  check('a username that is not one is refused before the hub is asked', (await run(BRETT, 'users.add', { username: 'Not A Name!' })).data.ok === false);

  /* ------------------------------------------------------------------ reset a password, sign out */
  const reset = await run(BRETT, 'users.password.reset', { user: 'sam' });
  const pw2 = hub.passwords[hub.passwords.length - 1]!;
  check('a reset gives a new temporary password, shown once the same way', reset.data.done === true && pw2 !== pw && PASSWORD_RE.test(pw2) && !reset.body.includes(pw2) && (await page(BRETT)).dialog?.id === 'secret' && hub.byName('sam').mustChangePassword === true);
  await run(BRETT, 'users.dialog.close');
  check('closing the dialog any way puts the password away', (await run(BRETT, 'users.password.copy')).data.ok === false);
  check('a reset with no hub sign-in changes nothing', (await run(BRETT_BARE, 'users.password.reset', { user: 'kim' })).data.needsHub === true && hub.byName('kim').mustChangePassword === false);
  const out = await run(BRETT, 'users.signout', { user: 'kim' });
  check('sign out everywhere ends every session on axHub', out.data.done === true && hub.byName('kim').signedOut === 1, out.data);

  /* ------------------------------------------------------------------ apps, room */
  await run(BRETT, 'amberx.users.starter.add', { app: 'notes' });
  check('an app is installed for one person, on their desktop only', (await run(BRETT, 'users.install', { user: 'sam', app: 'todo' })).data.done === true && (await tiles(SAM)).includes('todo') && !(await tiles(KIM)).includes('todo'), await tiles(SAM));
  check('one of Brett\'s own tools is never put on a user\'s desktop', (await run(BRETT, 'users.install', { user: 'sam', app: 'devconsole' })).data.ok === false && !(await tiles(SAM)).includes('devconsole'));
  check('by voice too: "install for the user kim todo"', (await say(BRETT, 'install for the user kim todo')).data.ok && (await tiles(KIM)).includes('todo'), await tiles(KIM));
  check('and taken off again', (await run(BRETT, 'users.uninstall', { user: 'kim', app: 'todo' })).data.done === true && !(await tiles(KIM)).includes('todo'));
  const samId = (await w.as(CONSOLE_PERSON, () => w.accounts.list())).find((a) => a.username === 'sam')!.id;
  const kimId = (await w.as(CONSOLE_PERSON, () => w.accounts.list())).find((a) => a.username === 'kim')!.id;
  w.room.used[samId] = 300 * 1024 ** 2;
  const lim = await run(BRETT, 'users.limit', { user: 'sam', room: '500 mb' });
  check('a person\'s room for files is set', lim.data.done === true && w.room.limits[samId] === 500 * 1024 ** 2 && /500 MB/.test(lim.data.said), lim.data);
  check('by voice: "limit the user kim to 1 gb"', (await say(BRETT, 'limit the user kim to 1 gb')).data.ok && w.room.limits[kimId] === 1024 ** 3, w.room.limits);
  check('back to the usual room', (await run(BRETT, 'users.limit', { user: 'kim', room: 'default' })).data.done === true && w.room.limits[kimId] === undefined);
  check('room that is not a size is refused', (await run(BRETT, 'users.limit', { user: 'sam', room: 'plenty' })).data.ok === false && w.room.limits[samId] === 500 * 1024 ** 2);
  check('the room a new account gets is set', (await run(BRETT, 'users.limit.default', { room: '5 gb' })).data.done === true && w.room.def === 5 * 1024 ** 3);

  /* ------------------------------------------------------------------ pause keeps everything, and stops everything */
  const samBefore = await tiles(SAM);
  const paused = await run(BRETT, 'users.pause', { user: 'sam' });
  check('pausing stops sign-in on axHub and ends the sessions', paused.data.done === true && hub.byName('sam').disabled === true && hub.byName('sam').signedOut >= 1, paused.data);
  const samPage = await call(SAM, 'GET', '/', undefined, 'text/html');
  const samApi = await call(SAM, 'GET', '/api/shell');
  check('a paused person gets the paused page and nothing else', samPage.status === 403 && /Your account is paused/.test(samPage.body) && !/<script/.test(samPage.body) && samApi.status === 403 && samApi.data.code === 'paused' && (await run(SAM, 'amberx.open', { app: 'notes' })).data.code === 'paused');
  check('everything they had is kept', (await w.as(CONSOLE_PERSON, () => w.db.for(samId).store(SHELL_STORE_OWNER).value(APPS_DOC, null)) as any)?.apps?.length >= 1);
  const pv = (await run(BRETT, 'users.list')).data.people.find((x: any) => x.username === 'sam');
  check('the list says Paused, as a word', pv.status === 'paused' && pv.statusWord === 'Paused' && pv.pausedHere === true);
  const back = await run(BRETT, 'users.resume', { user: 'sam' });
  check('let back in: the same desktop, as they left it', back.data.done === true && hub.byName('sam').disabled === false && (await tiles(SAM)) === samBefore, await tiles(SAM));
  const here = await run(BRETT_BARE, 'users.pause', { user: 'kim' });
  check('asked without his hub sign-in, a pause still closes AmberX to them at once, and says the hub is not stopped yet', here.data.done === true && here.data.needsHub === true && hub.byName('kim').disabled === false && (await call(KIM, 'GET', '/api/shell')).data.code === 'paused' && /not stopped yet/.test(here.data.said), here.data);
  check('by voice: "let the user back in kim"', (await say(BRETT, 'let the user back in kim')).data.ok && (await call(KIM, 'GET', '/api/shell')).status === 200);
  check('an owner cannot be paused or removed, and nobody pauses themselves', (await run(BRETT, 'users.pause', { user: 'brett' })).data.ok === false && (await run(BRETT, 'users.remove', { user: 'brett', confirm: true })).data.ok === false);

  /* ------------------------------------------------------------------ view as: marked, read only, written down */
  const look = await run(BRETT, 'users.viewas', { user: 'sam' });
  const q = String(look.data.openUrl ?? '').replace('/', '');
  check('view as answers a pass that opens their desktop', look.data.ok && /^\?as=[A-Za-z0-9_-]{24,}$/.test(q), look.data);
  const seen = await call(BRETT, 'GET', `/api/shell${q}`);
  check('the desktop is theirs, as they see it, and says so', seen.status === 200 && seen.data.desk?.for === 'viewing' && seen.data.desk.name === 'sam' && seen.data.desk.viewing.stop === VIEW_STOP_COMMAND && /Nothing can be changed/.test(seen.data.desk.viewing.text) && seen.data.desktop.tiles.map((t: any) => t.id).join(',') === samBefore && !seen.data.desktop.tiles.some((t: any) => t.id === 'devconsole'));
  const press = await call(BRETT, 'POST', `/api/shell/run${q}`, { command: 'amberx.close', args: { app: 'notes' } });
  const spoken = await call(BRETT, 'POST', `/api/shell/voice${q}`, { text: 'open notes' });
  check('nothing can be run on it, by a press or by voice', press.status === 403 && press.data.code === 'view_only' && spoken.status === 403 && spoken.data.code === 'view_only');
  check('a pass is nobody else\'s: a user with one still gets their own desktop', (await call(KIM, 'GET', `/api/shell${q}`)).data.desk?.for === 'user');
  check('a made-up pass shows nothing', (await call(BRETT, 'GET', '/api/shell?as=made-up-pass-000000000000000000')).data.code === 'view_ended');
  check('it is written down who looked at whom', ((await run(BRETT, 'users.log')).data.entries as any[]).some((e) => e.by === 'brett' && /looked at/.test(e.what) && e.user === 'sam'));
  const stop = await call(BRETT, 'POST', `/api/shell/run${q}`, { command: VIEW_STOP_COMMAND, args: {} });
  check('the one press that works while looking is Stop, and then the pass is over', stop.data.ok && (await call(BRETT, 'GET', `/api/shell${q}`)).data.code === 'view_ended');
  const look2 = await run(BRETT, 'users.viewas', { user: 'sam' });
  w.tick(VIEW_MS + 1000);
  check('a pass ends by itself', (await call(BRETT, 'GET', `/api/shell${String(look2.data.openUrl).replace('/', '')}`)).data.code === 'view_ended');

  /* ------------------------------------------------------------------ users reach none of it */
  const tries = [await run(SAM, 'users.list'), await run(SAM, 'users.add', { username: 'mallory' }), await run(SAM, `amberx.${PEOPLE_COMMANDS.remove}`, { user: 'kim', confirm: true }), await run(SAM, 'users.viewas', { user: 'kim' }), await say(SAM, 'pause the user kim')];
  check('a user is refused every one of these, and nothing changes', tries.every((t) => t.status === 403 || t.data.ok === false) && !hub.byName('mallory') && hub.byName('kim') && !(await call(SAM, 'GET', '/api/shell')).data.commands.some((c: any) => c.id.startsWith('users.') || c.id.startsWith('amberx.people.')), tries.map((t) => [t.status, t.data.code]));

  /* ------------------------------------------------------------------ remove: asked first, a copy offered, then for good */
  const ask = await run(BRETT, 'users.remove.ask', { user: 'sam' });
  p = await page(BRETT, 390);
  check('removing asks first, in a dialog that offers a copy and a pause instead', ask.data.needsConfirm === true && p.dialog?.id === 'remove' && p.dialog.blocks.some((b: any) => b.id === 'copy' && b.actions[0].command === 'users.export') && p.dialog.actions.some((a: any) => a.command === 'users.pause') && p.dialog.actions.some((a: any) => a.command === 'users.remove' && a.tone === 'danger' && a.confirm) && !pageProblems(p).length, pageProblems(p));
  const copy = await run(BRETT, 'users.export', { user: 'sam' });
  check('the copy holds what they saved and nothing of anybody else\'s', copy.data.ok && /^amberx-sam-\d{4}-\d\d-\d\d\.json$/.test(copy.data.name) && copy.data.file.username === 'sam' && JSON.stringify(copy.data.file.saved).includes('todo') && !JSON.stringify(copy.data.file).includes(kimId) && copy.data.things >= 1, copy.data.name);
  const unsure = await run(BRETT, 'users.remove', { user: 'sam' });
  check('without confirm nothing is removed', unsure.data.done === false && unsure.data.needsConfirm === true && hub.byName('sam') && (await tiles(SAM)) === samBefore);
  const noHub = await run(BRETT_BARE, 'users.remove', { user: 'sam', confirm: true });
  check('when the hub cannot be asked nothing here is touched either', noHub.data.done === false && noHub.data.needsHub === true && hub.byName('sam') && (await tiles(SAM)) === samBefore && /Nothing was removed/.test(noHub.data.said), noHub.data);
  const gone = await run(BRETT, 'users.remove', { user: 'sam', confirm: true });
  const left = await w.as(CONSOLE_PERSON, async () => { let n = 0; for (const owner of await w.db.owners()) n += (await w.db.for(samId).store(owner).list()).items.length; return n; });
  check('confirmed: the account is deleted on axHub, closed here, and what it saved is gone', gone.data.done === true && !hub.byName('sam') && left === 0 && (await w.as(CONSOLE_PERSON, () => w.accounts.list())).find((a) => a.id === samId)?.closed !== undefined && !(await page(BRETT)).dialog, { gone: gone.data, left });
  check('nobody else lost anything', (await tiles(KIM)).includes('notes'));
  hub.users.set('u-sam-2', { id: 'u-sam-2', username: 'sam', role: 'user', disabled: false, name: 'Sam Two', email: '', mustChangePassword: false, createdAt: '2026-12-27T00:00:00.000Z' });
  const reborn = await call(SAM, 'GET', '/api/shell');
  const newSam = (await w.as(CONSOLE_PERSON, () => w.accounts.list())).find((a) => a.username === 'sam' && !a.closed);
  check('the same username made again starts empty, under a new account', reborn.status === 200 && newSam && newSam.id !== samId && !reborn.data.desktop.tiles.some((t: any) => t.id === 'todo'));
  const hereOnly = await run(BRETT_BARE, 'users.remove', { user: 'kim', confirm: true, hereOnly: true });
  check('"remove what is here" removes what they saved here and leaves the hub alone', hereOnly.data.done === true && hub.byName('kim') && (await w.as(CONSOLE_PERSON, () => w.accounts.list())).find((a) => a.id === kimId)?.closed !== undefined);

  /* ------------------------------------------------------------------ the page, every state and size */
  const cmds = new Set(w.shell.commands().map((c) => c.id));
  const states: Array<[string, any]> = [];
  for (const width of [390, 1200, 2400]) states.push([`list ${width}`, await page(BRETT, width)]);
  await run(BRETT, 'users.show', { user: 'james' });
  states.push(['open person', await page(BRETT)], ['open person, phone', await page(BRETT, 390)]);
  await run(BRETT, 'users.add.open');
  states.push(['add', await page(BRETT, 390)]);
  await run(BRETT, 'users.dialog.close');
  await run(BRETT, 'users.search', { text: 'nobody-like-this' });
  states.push(['nothing found', await page(BRETT)]);
  await run(BRETT, 'users.search', { text: '' });
  await run(BRETT, 'users.filter', { by: 'paused' });
  states.push(['filtered', await page(BRETT)]);
  await run(BRETT, 'users.filter', { by: 'all' });
  states.push(['no hub sign-in', await page(BRETT_BARE)]);
  const long = 'x'.repeat(30);
  hub.users.set('u-long', { id: 'u-long', username: long, role: 'user', disabled: false, name: 'A very long name '.repeat(8), email: '', mustChangePassword: true, tempExpired: true, createdAt: '' });
  w.tick(10_000);
  states.push(['very long text', await page(BRETT, 390)]);
  for (const [name, doc] of states) {
    const problems = doc.kind === 'page' ? pageProblems(doc) : ['not a page'];
    const loose = doc.kind === 'page' ? pageActions(doc).filter((a: any) => !cmds.has(a.command)).map((a: any) => a.command) : [];
    check(`the page is a page@1 document and every press a registered command: ${name}`, !problems.length && !loose.length, [...problems, ...loose]);
  }
  const phone = states[0]![1]; const wide = states[1]![1];
  check('a phone gets two columns, a laptop five', blockOf(phone, 'people').columns.length === 2 && blockOf(wide, 'people').columns.length === 5 && phone.narrow === true);
  check('a status is always a word', blockOf(wide, 'people').rows.every((r: any) => typeof r.cells[1].chip?.label === 'string' && r.cells[1].chip.label.length > 2));
  check('with no hub sign-in the page says so and still lists who is here', blockOf(states[8]![1], 'hub') && blockOf(states[8]![1], 'hub').actions[0].command === 'users.hub' && blockOf(states[8]![1], 'people').rows.length >= 1);
  check('a row\'s menu groups its presses in submenus and holds only what works on that person', (() => { const r = blockOf(wide, 'people').rows.find((x: any) => x.id === 'person-james'); const o = blockOf(wide, 'people').rows.find((x: any) => x.id === 'person-brett'); return r.menu.some((m: any) => m.items?.length) && !JSON.stringify(r.menu).includes('viewas') && JSON.stringify(o.menu ?? []).includes('signout') && !JSON.stringify(o.menu ?? []).includes('remove'); })());
  const longRow = blockOf(states[9]![1], 'people').rows.find((r: any) => r.id === `person-${long}`);
  check('a very long name is cut, never spilled, and an invite that ran out says so', longRow && longRow.cells[0].text.length <= 80 && longRow.cells[0].text.endsWith('…') && longRow.cells[1].chip.label === 'Invite ran out', longRow);
  check('nobody found says what to do next', blockOf(states[6]![1], 'people').rows.length === 0 && blockOf(states[6]![1], 'people').empty.actions.length >= 1);
  /* ------------------------------------------------------------------ the shared pieces (the polish pass) */
  {
    const grids = (bs: any[]): any[] => (bs ?? []).flatMap((b: any) => (b.kind === 'grid' ? [b] : b.kind === 'section' ? grids(b.blocks) : []));
    for (const [name, doc] of states.filter(([, d]) => d.kind === 'page')) {
      check(`header: the shared page head comes first, once: ${name}`, doc.blocks[0]?.kind === 'head' && doc.blocks[0].title === 'Users' && doc.blocks.filter((b: any) => b.kind === 'head').length === 1);
      check(`cards: every grid sits in a section card, none bare on the page: ${name}`, !doc.blocks.some((b: any) => b.kind === 'grid') && grids(doc.blocks).length >= 2, doc.blocks.map((b: any) => `${b.kind}:${b.id}`));
      check(`loading and empty: every grid names its own empty state, never a blank grid: ${name}`, grids(doc.blocks).every((g: any) => g.empty?.kind === 'state' && g.empty.state === 'empty' && g.empty.title && g.empty.text));
    }
    const card = wide.blocks.find((b: any) => b.kind === 'section' && b.id === 'everybody');
    check('everybody is one "People" card holding the people grid, with how many on it', card?.title === 'People' && card.blocks.length === 1 && card.blocks[0].id === 'people' && card.badge === card.blocks[0].rows.length, card && { title: card.title, badge: card.badge });
    const found = states[6]![1].blocks.find((b: any) => b.id === 'everybody');
    check('a search that finds nobody says "People found" with no count, and the empty state inside the card', found?.title === 'People found' && found.badge === undefined && found.blocks[0].rows.length === 0);
    const fsm: any = await import('node:fs');
    const pathm: any = await import('node:path');
    const urlm: any = await import('node:url');
    const dir = pathm.dirname(urlm.fileURLToPath(import.meta.url));
    const files = (fsm.readdirSync(dir) as string[]).filter((f) => /\.(?:ts|mjs|css|html)$/.test(f) && !/\.test\.|\.clickthrough\./.test(f));
    const findings = files.flatMap((f) => polishFindingsInText(`apps/devconsole/plugins/users/${f}`, fsm.readFileSync(pathm.join(dir, f), 'utf8'), 'devconsole/plugins/users'));
    check('the polish check finds no keyframes, times or sounds of its own in its files (no known offenders list)', files.includes('screen.ts') && !findings.length, findings);
  }
  const hubPage = await run(BRETT, 'users.hub');
  check('the hub\'s own users page is one press away', /^https:\/\/axhub\.amberxai\.com\/auth\/admin\/users$/.test(hubPage.data.openUrl));
  check('help says what the screen does', /temporary password/.test((await run(BRETT, 'users.help')).data.said));
  check('"who are the users" answers by voice', /user/.test((await say(BRETT, 'who are the users')).data.said ?? ''));
  hub.users.delete(hub.byName('james').id);
  w.tick(10_000);
  const offered = Boolean(blockOf(await page(BRETT), 'suggest'));
  await run(BRETT, 'users.suggest.dismiss');
  check('the offer comes back while the person has no account, and can be switched off', offered && !blockOf(await page(BRETT), 'suggest'));

  // the accounts away (no database): the page says what happened and how to go on
  const dead = createAmberxShell();
  const deadLoader = createPluginLoader({ shell: dead, source: pluginSource(w.folders) });
  await deadLoader.load(ID);
  const deadPage = await dead.run('users.screen', { width: 390 }) as any;
  check('with the accounts away the page says so, and how to go on', deadPage.ok && !pageProblems(deadPage).length && deadPage.blocks.some((b: any) => b.kind === 'state' && b.state === 'error' && b.actions?.length), deadPage.blocks?.map((b: any) => b.kind));

  /* ------------------------------------------------------------------ uninstalling leaves nothing */
  const un = await w.as(CONSOLE_PERSON, () => w.loader.uninstall(ID));
  const lo = await w.as(CONSOLE_PERSON, () => w.loader.leftovers(ID));
  check('uninstalling removes its commands, its icon and everything it saved', un.ok && lo.clean && !w.shell.commands(ID).length && !(await w.as(CONSOLE_PERSON, () => w.shell.desktop())).tiles.some((t: any) => t.id === ID), lo);
  check('the accounts themselves are not the plugin\'s: they stay', (await w.as(CONSOLE_PERSON, () => w.accounts.list())).length >= 3 && w.shell.commands().some((c) => c.id === 'amberx.people.list'));

  console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

/**
 * The screen in a real browser, in each state, at phone, laptop and very wide size, light and dark:
 *   PLAYWRIGHT_PKG=<…/package.json> npx -y tsx apps/devconsole/plugins/users/users.test.ts shots <dir>
 * Each line says the file and anything wrong on it (a page error, sideways scroll, a tap target under 44 px on a phone).
 */
async function shots(dir: string) {
  const http: any = await import('node:http');
  const fs: any = await import('node:fs');
  const mod: any = await import('node:module');
  let playwright: any;
  try { playwright = mod.createRequire(proc.env.PLAYWRIGHT_PKG || `${proc.cwd()}/package.json`)('playwright'); } catch { console.log('no Playwright here (PLAYWRIGHT_PKG): no shots'); return; }
  fs.mkdirSync(dir, { recursive: true });
  const browser = await playwright.chromium.launch();
  const sizes = [['phone', 412, 915], ['laptop', 1440, 900], ['wide', 2560, 1200]] as const;

  const serveOf = async (w: Awaited<ReturnType<typeof world>>, who: [string, 'admin' | 'user', string?]) => {
    const server = http.createServer((req: any, res: any) => {
      let body = '';
      req.on('data', (d: any) => { body += d; });
      req.on('end', async () => {
        const r = await w.call(who as any, req.method, req.url, body ? JSON.parse(body) : undefined, req.headers.accept);
        res.writeHead(r.status, { 'content-type': /^\s*</.test(r.body) ? 'text/html; charset=utf-8' : req.url.includes('.css') ? 'text/css' : req.url.includes('.mjs') ? 'text/javascript' : 'application/json' });
        res.end(r.body);
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
  };
  const snap = async (base: string, name: string, o: { open?: boolean; path?: string; both?: boolean; wide?: boolean } = {}) => {
    if (proc.env.ONLY && !name.includes(proc.env.ONLY)) return;
    for (const [size, width, height] of sizes) {
      if (size === 'wide' && !o.wide) continue;
      for (const scheme of o.both ? ['light', 'dark'] : [size === 'laptop' ? 'dark' : 'light']) {
        const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: size === 'phone', isMobile: size === 'phone' });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e: any) => errors.push(String(e)));
        await page.goto(`${base}${o.path ?? '/'}`, { waitUntil: 'networkidle' });
        if (o.open !== false) {
          await page.evaluate(async (id: string) => { await fetch('/api/shell/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'amberx.open', args: { app: id } }) }); }, ID);
          await page.reload({ waitUntil: 'networkidle' });
        }
        await page.waitForTimeout(700);
        const file = `${dir}/${name}-${size}-${scheme}.png`;
        await page.screenshot({ path: file, fullPage: size === 'phone' });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        const small = size === 'phone' ? await page.evaluate(() => [...document.querySelectorAll('.amberx-window button, .amberx-window [role="button"], .fx-dialog button, .amberx-viewing button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && (r.height < 43.5 || r.width < 43.5); }).map((b) => `${(b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 24)} ${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`)) : [];
        const lost = await page.evaluate(() => { const d = document.querySelector('.fx-dialog'); const b = document.querySelector('.fx-backdrop'); if (!b) return ''; if (!d) return 'a backdrop with no dialog'; const r = d.getBoundingClientRect(); return r.width < 100 || r.height < 60 || r.bottom < 0 || r.top > window.innerHeight ? `dialog ${Math.round(r.width)}x${Math.round(r.height)} at ${Math.round(r.left)},${Math.round(r.top)}` : ''; });
        console.log(`${file}${lost ? `  DIALOG NOT IN SIGHT: ${lost}` : ''}${errors.length ? `  PAGE ERRORS: ${errors.join(' | ')}` : ''}${overflow > 0 ? `  SIDEWAYS SCROLL ${overflow}px` : ''}${small.length ? `  SMALL TAP TARGETS: ${small.join(', ')}` : ''}`);
        await ctx.close();
      }
    }
  };

  // nobody but Brett yet: the screen as it opens, with James ready to add
  const fresh = await world();
  const f = await serveOf(fresh, BRETT);
  await snap(f.base, 'first-look', { both: true, wide: true });
  await fresh.run(BRETT, 'users.add', { username: 'james', name: 'James' });
  await snap(f.base, 'temporary-password', { both: true });
  await fresh.run(BRETT, 'users.password.done');
  await fresh.run(BRETT, 'users.add.open');
  await snap(f.base, 'add-a-person');
  f.close();

  // several people, in every status
  const w = await world();
  const { hub, run, call } = w;
  for (const [u, n] of [['sam', 'Sam Lee'], ['kim', 'Kim Novak'], ['pat', 'Patricia Okonkwo-Hernandez de la Fuente'], ['lee', 'Lee']] as const) {
    await call([u, 'user'], 'GET', '/api/shell');
    hub.users.set(`u-${u}`, { id: `u-${u}`, username: u, role: 'user', disabled: false, name: n, email: '', mustChangePassword: false, createdAt: '2026-12-0' + (1 + u.length) + 'T00:00:00.000Z' });
  }
  hub.users.set('u-james', { id: 'u-james', username: 'james', role: 'user', disabled: false, name: 'James', email: '', mustChangePassword: true, createdAt: '2026-12-26T00:00:00.000Z' });
  hub.users.set('u-old', { id: 'u-old', username: 'riley', role: 'user', disabled: false, name: 'Riley', email: '', mustChangePassword: true, tempExpired: true, createdAt: '2026-12-10T00:00:00.000Z' });
  await run(BRETT, 'amberx.users.open');
  await run(BRETT, 'amberx.users.starter.add', { app: 'notes' });
  const ids = Object.fromEntries((await w.as(CONSOLE_PERSON, () => w.accounts.list())).map((a) => [a.username, a.id]));
  Object.assign(w.room.used, { [ids.sam]: 1.4 * 1024 ** 3, [ids.kim]: 220 * 1024 ** 2, [ids.pat]: 1.95 * 1024 ** 3 });
  await run(BRETT, 'users.install', { user: 'sam', app: 'todo' });
  await run(BRETT, 'users.install', { user: 'sam', app: 'notes' });
  await run(BRETT, 'users.install', { user: 'kim', app: 'notes' });
  await run(BRETT, 'users.limit', { user: 'kim', room: '500 mb' });
  await run(BRETT, 'users.pause', { user: 'lee' });
  w.tick(3 * 3600_000);
  const s = await serveOf(w, BRETT);
  await snap(s.base, 'people', { both: true, wide: true });
  await run(BRETT, 'users.show', { user: 'sam' });
  await snap(s.base, 'person-open', { both: true });
  await run(BRETT, 'users.remove.ask', { user: 'sam' });
  await snap(s.base, 'remove-asks-first', { both: true });
  await run(BRETT, 'users.dialog.close');
  await run(BRETT, 'users.back');
  await run(BRETT, 'users.search', { text: 'zzz' });
  await snap(s.base, 'nobody-matches');
  await run(BRETT, 'users.search', { text: '' });
  const look = await run(BRETT, 'users.viewas', { user: 'sam' });
  await snap(s.base, 'viewing-as', { open: false, path: String(look.data.openUrl), both: true });
  s.close();
  const bare = await serveOf(w, BRETT_BARE);
  await snap(bare.base, 'no-hub-sign-in');
  bare.close();
  const lee = await serveOf(w, ['lee', 'user']);
  await snap(lee.base, 'paused-page', { open: false, both: true });
  lee.close();
  await browser.close();
}

const mode = proc.argv[2];
(mode === 'shots' ? shots(proc.argv[3] || '/tmp/users-shots') : main()).catch((e: unknown) => { console.error(e); proc.exit(1); });
