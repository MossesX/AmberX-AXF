/**
 * Each user gets their own desktop (amberx-users@1): their own apps, plugins, settings and look, and none of Brett's
 * tools.
 *
 *   npx -y tsx apps/devconsole/server/users-desktop.test.ts
 *
 * Runs the real host, the real per-user wiring (`user-desks.ts`) and the real database layer over the stand-in that
 * holds the line between users the way row level security does. Fails when:
 *   - a user gets anything but the "not ready" page while Brett has AmberX closed to users (the default)
 *   - installing, removing, opening, pinning, arranging, a setting or a skin of one account shows on another's desktop
 *     or on Brett's, or Brett's changes show on a user's
 *   - a new account does not start with exactly the starter set Brett chose, or a later change to it touches an account
 *     that already has a desktop
 *   - an app a user built shows anywhere but on their desktop before Brett shares it, or is not offered once he does
 *   - one of Brett's tools (the Dev Console, a plugin of it, a shell command of his, the users' commands themselves) is
 *     offered to a user, or a user who names it by command, by voice, by app, by address or by manifest id is not
 *     refused with `not_allowed`
 *   - a user's own commands do not run by voice
 *   - the starter set takes one of Brett's tools, or grows past eight
 *   - a held desktop is made twice for one account, or is not let go of when idle or past the cap
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { CONSOLE_PERSON, createAccounts, userIdOf, type Person } from '../../../framework/core/amberx-accounts';
import { APP_FRAME, appManifestProblems, openToUsers } from '../../../framework/core/amberx-apps';
import { createAmberxDb } from '../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../framework/core/amberx-db-standin';
import { createAppRegistry } from '../../../framework/core/amberx-apps';
import { SHELL_STORE_OWNER, createAmberxShell } from '../../../framework/core/amberx-shell';
import {
  NOT_ALLOWED_CODE, USERS_COMMANDS, USERS_FRAME, USERS_STARTER_MAX, createUserDesks, normalizeUsersPolicy, ownerRefusal, userCatalog, usersSection, type UserWorld,
} from '../../../framework/core/amberx-users';
import { loadHostFiles } from './files';
import { HOST_DOMAIN, HOST_ENV, createHost, wallSign, type HostRequest } from './host';
import { createUserHost } from './user-desks';

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

const SECRET = 's'.repeat(40);
const NOW = 1_800_000_000;
const env = (n: string) => ({ [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1' } as Record<string, string>)[n];

const manifest = (id: string, name: string, audience?: 'owner' | 'everyone') => ({ $axf: APP_FRAME, id, name, icon: 'grid', plugins: [], noSettings: 'It is a test app, so it has nothing of its own to set.', ...(audience ? { audience } : {}) });
const DEV = manifest('devconsole', 'Dev Console', 'owner');
const SECRET_TOOL = manifest('server-screens', 'Server Screens');
const NOTES = manifest('notes', 'Notes', 'everyone');
const TODO = manifest('todo', 'Todo', 'everyone');
const CATALOG = [DEV, SECRET_TOOL, NOTES, TODO];

async function main() {
  /* ------------------------------------------------------------------ pure parts */
  check('an app is the owner\'s unless its manifest says it is for everyone', !openToUsers(DEV) && !openToUsers(SECRET_TOOL) && openToUsers(NOTES) && !appManifestProblems(NOTES).length && appManifestProblems({ ...NOTES, audience: 'all' }).some((p) => /audience/.test(p)));
  check('a bad decision row opens nothing', normalizeUsersPolicy(null).open === false && normalizeUsersPolicy({ $axf: 'x', open: true }).open === false && normalizeUsersPolicy({ $axf: USERS_FRAME, open: 'yes' }).open === false);
  const crowded = normalizeUsersPolicy({ $axf: USERS_FRAME, open: true, starter: Array.from({ length: 20 }, (_, i) => `app-${i}`), shared: [] });
  check('the starter set is kept short', crowded.starter.length === USERS_STARTER_MAX);
  const sneaky = normalizeUsersPolicy({ $axf: USERS_FRAME, open: true, starter: ['devconsole'], shared: [{ manifest: { ...DEV, audience: 'everyone' }, by: 'x', byName: 'x', at: '' }] });
  check('a shared copy of one of Brett\'s tools is never in a user\'s catalog', !userCatalog(CATALOG, sneaky).some((m) => m.id === 'devconsole'));
  check('a user\'s catalog is the apps for everyone', userCatalog(CATALOG, normalizeUsersPolicy(null)).map((m) => m.id).join() === 'notes,todo');

  // held desktops: one per account, made once, let go of when idle or past the cap
  let made = 0; let disposed = 0; let clock = 0;
  const fakeWorld = (): UserWorld => ({ shell: createAmberxShell(), apps: null as never, dispose: () => { disposed++; } });
  const desks = createUserDesks({ make: async () => { made++; await new Promise((r) => setTimeout(r, 5)); return fakeWorld(); }, idleMs: 1000, max: 2, now: () => clock });
  const same = await Promise.all([desks.world('a'), desks.world('a'), desks.world('a')]);
  check('twenty requests of one account at once make one desktop', made === 1 && same[0] === same[1] && same[1] === same[2]);
  await desks.world('b'); clock = 10; await desks.world('c');
  await new Promise((r) => setTimeout(r, 10));
  check('past the cap the one seen longest ago is let go of', desks.held().length === 2 && !desks.held().includes('a') && disposed === 1, desks.held().join());
  clock = 5000; await desks.world('d'); await new Promise((r) => setTimeout(r, 10));
  check('an idle desktop is let go of', desks.held().join() === 'd' && disposed === 3, `${desks.held().join()} ${disposed}`);
  let fails = 0;
  const flaky = createUserDesks({ make: async () => { if (fails++ === 0) throw new Error('away'); return fakeWorld(); } });
  check('a desktop that could not be made is tried again', (await flaky.world('x').then(() => false, () => true)) && !!(await flaky.world('x')));

  /* ------------------------------------------------------------------ the host, with real walls between users */
  const asking = new AsyncLocalStorage<Person>();
  const sql = standInWalls(standInData());
  const db = createAmberxDb({ sql, user: () => userIdOf(asking.getStore()) });
  await asking.run(CONSOLE_PERSON, () => db.migrate());
  const as = <T>(p: Person, run: () => Promise<T>) => asking.run(p, run);
  const files = loadHostFiles();

  // Brett's own shell, as main.ts makes it (apps from the catalog; one shell command of his own besides)
  const shell = createAmberxShell({ db });
  const accounts = createAccounts({ store: () => db.store(SHELL_STORE_OWNER), cacheMs: 0 });
  const ownerApps = createAppRegistry({ shell, catalog: CATALOG });
  shell.extend([{ id: 'rules.list', label: 'Show the rules', phrases: ['show the rules'], run: () => ({ rules: [] }) }]);
  const people = createUserHost({ db, apps: CATALOG, plugins: files.plugins, assets: files.assets, build: () => 'test', accounts, as });
  check('Brett\'s say over users is commands of his shell', shell.extend(people.commands).ok);
  await as(CONSOLE_PERSON, () => ownerApps.restore());
  const host = createHost({ shell, apps: ownerApps, env, now: () => NOW, page: files.page, assets: files.assets, accounts, users: people.users, as });

  const session = (user: string, role: 'admin' | 'user') => ({ host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, user, role, '*', HOST_DOMAIN, NOW), accept: 'application/json' });
  const call = async (who: [string, 'admin' | 'user'], method: string, url: string, body?: unknown) => {
    const r = await host.handle({ method, url, headers: session(...who), body: body === undefined ? '' : JSON.stringify(body) } as HostRequest);
    let data: Record<string, any> = {};
    try { data = JSON.parse(r.body); } catch { data = { raw: r.body }; }
    return { status: r.status, data, body: r.body };
  };
  const BRETT: [string, 'admin'] = ['brett', 'admin'];
  const SAM: [string, 'user'] = ['sam', 'user'];
  const KIM: [string, 'user'] = ['kim', 'user'];
  const LEE: [string, 'user'] = ['lee', 'user'];
  const run = (who: [string, 'admin' | 'user'], command: string, args: Record<string, unknown> = {}) => call(who, 'POST', '/api/shell/run', { command, args });
  const say = (who: [string, 'admin' | 'user'], text: string) => call(who, 'POST', '/api/shell/voice', { text });
  const view = async (who: [string, 'admin' | 'user']) => (await call(who, 'GET', '/api/shell')).data;
  // (the apps of a desktop; the Skin Manager, a desktop plugin for everybody, is checked on its own below)
  const allTiles = async (who: [string, 'admin' | 'user']) => ((await view(who)).desktop?.tiles ?? []).map((t: { id: string }) => t.id);
  const tiles = async (who: [string, 'admin' | 'user']) => (await allTiles(who)).filter((id: string) => id !== 'skins').join(',');

  // closed: the "not ready" page, as before
  const closed = await call(SAM, 'GET', '/api/shell');
  check('closed to users (the default), a user gets "not ready" and nothing else', closed.status === 403 && closed.data.code === 'not_ready');
  check('the owner\'s commands about users are not a user\'s to run', (await run(SAM, `amberx.${USERS_COMMANDS.open}`)).status === 403);

  // Brett opens it and picks the starter set
  check('Brett opens AmberX to users by voice', (await say(BRETT, 'open amberx to users')).data.open === true);
  check('Brett puts Notes in the starter set', (await run(BRETT, `amberx.${USERS_COMMANDS.starterAdd}`, { app: 'notes' })).data.starter?.join() === 'notes');
  const devStarter = await run(BRETT, `amberx.${USERS_COMMANDS.starterAdd}`, { app: 'Dev Console' });
  check('Brett\'s own tools never go in the starter set', devStarter.status === 400 && /own tool/.test(devStarter.data.message ?? ''));
  check('an app that does not say it is for everyone is Brett\'s', (await run(BRETT, `amberx.${USERS_COMMANDS.starterAdd}`, { app: 'server-screens' })).status === 400);

  // a new user: a clean desktop with the starter set and nothing else
  const samView = await view(SAM);
  check('a user gets a desktop of their own', samView.ok === true && samView.desk?.for === 'user' && samView.desk?.name === 'sam');
  check('a new user starts with exactly the starter set', (await tiles(SAM)) === 'notes', await tiles(SAM));
  check('every user also has the Skin Manager, a desktop plugin for everybody, with its own icon', (await allTiles(SAM)).includes('skins'), (await allTiles(SAM)).join());
  check('a user is offered only apps for everyone', (samView.available ?? []).map((a: { id: string }) => a.id).join() === 'todo');
  const samCommands: string[] = samView.commands.map((c: { id: string }) => c.id);
  check('none of Brett\'s commands is in a user\'s shell', !samCommands.some((id) => /^amberx\.(users|rules|accounts|host|edit|land)\b/.test(id) || id.startsWith('devconsole.') || id.startsWith('server-screens.')), samCommands.filter((id) => /users|rules|devconsole/.test(id)).join());
  check('a user\'s desktop has the settings and the skins of its own', samCommands.includes('amberx.settings.open') && samCommands.includes('amberx.skins.open'));
  check('Brett\'s desktop is his, as before', (await tiles(BRETT)) === 'devconsole,notes,server-screens,todo', await tiles(BRETT));

  // installing and removing changes only that user's desktop
  const inst = await run(SAM, 'amberx.app.install', { app: 'todo' });
  check('a user installs an app', inst.status === 200);
  check('it is on their desktop', (await tiles(SAM)) === 'notes,todo');
  check('another user starts clean, with only the starter set', (await tiles(KIM)) === 'notes');
  check('Brett\'s desktop does not change', (await tiles(BRETT)) === 'devconsole,notes,server-screens,todo');
  check('a user removes an app (asked first)', (await run(SAM, 'notes.uninstall')).data.needsConfirm === true && (await run(SAM, 'notes.uninstall', { confirm: true })).status === 200);
  check('it leaves their desktop only', (await tiles(SAM)) === 'todo' && (await tiles(KIM)) === 'notes' && (await tiles(BRETT)).includes('notes'));

  // windows, dock, arrangement: each user's own
  check('a user opens an app by voice', (await say(SAM, 'open todo')).data.ok === true);
  check('their window is theirs alone', (await view(SAM)).workspace.windows.length === 1 && (await view(KIM)).workspace.windows.length === 0 && (await view(BRETT)).workspace.windows.length === 0);
  check('a user pins an app', (await run(SAM, 'amberx.pin', { app: 'todo' })).status === 200);
  check('the dock is theirs alone', (await view(SAM)).workspace.dock.some((d: { id: string; pinned: boolean }) => d.id === 'todo' && d.pinned) && !(await view(KIM)).workspace.dock.length && !(await view(BRETT)).workspace.dock.some((d: { pinned: boolean }) => d.pinned));
  check('a user hides a tile', (await run(KIM, 'amberx.tile.hide', { app: 'notes' })).status === 200 && (await tiles(KIM)) === '' && (await tiles(SAM)) === 'todo' && (await tiles(BRETT)).includes('notes'));
  await run(KIM, 'amberx.tile.show', { app: 'notes' });

  // settings and the look: each user's own
  // (on the desktop the look is the desktop's: "dark mode" with an app on top makes that user's whole desktop dark,
  // and no app of anybody's has a look, or an Appearance section, of its own)
  const darkened = await run(SAM, 'amberx.settings.mode', { app: 'todo', mode: 'dark' });
  check('a user says dark mode with an app of theirs on top: their whole desktop goes dark', darkened.status === 200 && darkened.data.ok === true && darkened.data.desktop === true, JSON.stringify(darkened.data).slice(0, 200));
  await run(KIM, 'amberx.app.install', { app: 'todo' });
  const pageOf = async (who: [string, 'admin' | 'user']) => { await run(who, 'amberx.settings.open', { app: 'todo' }); await run(who, 'amberx.open', { app: 'todo' }); const v = await view(who); return { side: v.skins?.inForce?.mode ?? null, app: v.appSettings?.todo, looks: JSON.stringify(v.appLooks ?? {}) }; };
  const [samPage, kimPage, brettPage] = [await pageOf(SAM), await pageOf(KIM), await pageOf(BRETT)];
  check('that side is theirs alone', samPage.side === 'dark' && kimPage.side !== 'dark' && brettPage.side !== 'dark', `${samPage.side} ${kimPage.side} ${brettPage.side}`);
  check('no app on anybody\'s desktop has a look or an Appearance section of its own', !!samPage.app && !!kimPage.app && [samPage, kimPage, brettPage].every((x) => x.looks === '{}' && (!x.app || (x.app.mode === null && x.app.skin === null && !(x.app.sections as Array<{ id: string; settings: Array<{ key: string }> }>).some((sec) => sec.id === 'appearance' || sec.settings.some((i) => i.key.startsWith('appearance.')))))));
  // no levels (Dec 31 2026): what only the owner may see or change is decided by who is signed in, never by a level
  {
    type Item = { key: string; label: string };
    const itemsOf = (page: { sections: Array<{ id: string; settings: Item[] }> } | undefined) => (page?.sections ?? []).flatMap((sec) => sec.settings);
    const ownerOnly = (i: Item) => /^(?:files\.(?:server|reserve|warn|warnings|orphans)|users\.)/.test(i.key) || /tips\.users$/.test(i.key) || /tips for users/i.test(i.label);
    check('no settings page of anybody has a level toolbar, a level or a setting held back', !!samPage.app && !!kimPage.app && [samPage, kimPage, brettPage].every((x) => !x.app || (!('levelBar' in x.app) && !('levels' in x.app) && !('level' in x.app) && itemsOf(x.app).every((i) => !('level' in i) && !('shown' in i)))));
    check('a user sees no owner-only setting on an app\'s page', !itemsOf(samPage.app).some(ownerOnly) && !itemsOf(kimPage.app).some(ownerOnly), itemsOf(samPage.app).filter(ownerOnly).map((i) => i.key).join(' '));
    await run(SAM, 'amberx.desktop.settings');
    const samDesk = (await view(SAM)).desktopSettings;
    check('nor on their Desktop settings: they have their own tips switch, and not Tips for users', !!samDesk && itemsOf(samDesk).some((i) => i.key === 'desktop.desktop.tips') && !itemsOf(samDesk).some(ownerOnly) && !('level' in samDesk) && !('levelBar' in samDesk), itemsOf(samDesk).map((i) => i.key).join(' '));
    const samCommands = ((await view(SAM)).commands as Array<{ id: string }>).map((c) => c.id);
    const ownersOwn = ['amberx.tips.users', 'amberx.files.reserve', 'amberx.files.warn', 'amberx.files.orphans.remove', `amberx.${USERS_COMMANDS.open}`];
    check('and has no command that changes one, nor a level or a Where it opens command', !samCommands.some((id) => ownersOwn.includes(id) || ['amberx.settings.level', 'amberx.settings.levelbar', 'amberx.settings.opens', 'amberx.desktop.settings.level'].includes(id)), samCommands.filter((id) => ownersOwn.includes(id)).join(' '));
    const tried = await run(SAM, 'amberx.tips.users', { users: 'off' });
    check('a user who sends the owner\'s command anyway changes nothing', tried.status !== 200 || tried.data.ok === false, JSON.stringify(tried.data).slice(0, 160));
    await run(SAM, 'amberx.desktop.settings.close');
  }
  await run(SAM, 'amberx.appearance.side', { side: 'system' });
  const skin = files.assets ? ['marine', 'graphite', 'meadow', 'ember'].find((id) => files.assets!('skin', id)) : undefined;
  if (skin) {
    const used = await run(SAM, 'amberx.skins.use', { skin, scheme: 'dark' });
    check('a user picks a skin of their own', used.status === 200, JSON.stringify(used.data).slice(0, 200));
    await run(SAM, 'amberx.skins.close');
    const lookOf = async (who: [string, 'admin' | 'user']) => (await view(who)).look?.skin;
    check('the skin and the side are theirs alone', (await lookOf(SAM))?.id === skin && (await lookOf(KIM))?.id !== skin && (await lookOf(BRETT))?.id !== skin, `${JSON.stringify(await lookOf(SAM))}`);
    const css = async (who: [string, 'admin' | 'user']) => (await call(who, 'GET', '/look.css')).body;
    check('their stylesheet is their look', (await css(SAM)) !== (await css(KIM)) && (await css(KIM)) === (await css(BRETT)));
  } else check('the host ships a preset skin to pick', false);

  // Brett's tools refuse a user: by command, by voice, by app, by address, by manifest id
  const refused = async (what: string, p: Promise<{ status: number; data: Record<string, any> }>) => { const r = await p; check(`a user is refused ${what}`, r.status === 403 && r.data.code === NOT_ALLOWED_CODE, `${r.status} ${JSON.stringify(r.data).slice(0, 160)}`); };
  await refused('a shell command of Brett\'s', run(SAM, 'amberx.rules.list'));
  await refused('an accounts command', run(SAM, 'amberx.users.status'));
  await refused('a command of the Dev Console', run(SAM, 'devconsole.open'));
  await refused('opening the Dev Console by name', run(SAM, 'amberx.open', { app: 'Dev Console' }));
  await refused('installing the Dev Console', run(SAM, 'amberx.app.install', { app: 'devconsole' }));
  await refused('installing a tool of Brett\'s that names no audience', run(SAM, 'amberx.app.install', { app: 'Server Screens' }));
  await refused('the Dev Console\'s address', run(SAM, 'amberx.settings.all', { address: 'view:amberx-desktop/panel:devconsole' }));
  await refused('a manifest that takes the id of one of Brett\'s tools', run(SAM, 'amberx.app.install', { manifest: manifest('devconsole', 'My console') }));
  await refused('saying "open dev console"', say(SAM, 'open dev console'));
  await refused('saying "show the rules"', say(SAM, 'show the rules'));
  await refused('saying "close amberx to users"', say(SAM, 'close amberx to users'));
  const unknown = await run(SAM, 'nothing.here');
  check('a command nobody has is "not available", not Brett\'s', unknown.status === 404);
  check('a user\'s own app named in words is not taken for Brett\'s', !ownerRefusal({ owner: shell, user: shell, open: new Set(['notes', 'todo']) }, 'todo.open', { words: 'dev console notes' }));

  // an app a user builds: on their desktop only, until Brett shares it
  const diary = manifest('my-diary', 'My Diary');
  check('a user installs an app they built', (await run(SAM, 'amberx.app.install', { manifest: diary })).status === 200 && (await tiles(SAM)).includes('my-diary'));
  check('it is on nobody else\'s desktop, and offered to nobody', !(await tiles(KIM)).includes('my-diary') && !((await view(KIM)).available ?? []).some((a: { id: string }) => a.id === 'my-diary') && !(await tiles(BRETT)).includes('my-diary'));
  const built = await run(BRETT, `amberx.${USERS_COMMANDS.apps}`);
  check('Brett sees what users built', built.status === 200 && built.data.accounts.some((a: { name: string; apps: Array<{ id: string; built: boolean }> }) => a.name === 'sam' && a.apps.some((x) => x.id === 'my-diary' && x.built)), JSON.stringify(built.data).slice(0, 300));
  check('Brett shares it by voice', (await say(BRETT, 'share my diary with everyone')).data.shared?.some((s: { id: string }) => s.id === 'my-diary'));
  check('once shared every user is offered it', ((await view(KIM)).available ?? []).some((a: { id: string }) => a.id === 'my-diary') && !(await tiles(KIM)).includes('my-diary'));

  // the starter set changes only what a new account starts with
  await run(BRETT, `amberx.${USERS_COMMANDS.starterAdd}`, { app: 'todo' });
  check('a new account starts with the new starter set', (await tiles(LEE)) === 'notes,todo', await tiles(LEE));
  check('an account that had a desktop keeps its own', (await tiles(SAM)) === 'my-diary,todo' || (await tiles(SAM)) === 'todo,my-diary', await tiles(SAM));

  // closing keeps every desktop; opening again gives it back
  await run(BRETT, `amberx.${USERS_COMMANDS.close}`);
  check('closed again, a user gets "not ready"', (await call(SAM, 'GET', '/api/shell')).status === 403);
  await run(BRETT, `amberx.${USERS_COMMANDS.open}`);
  check('opened again, their desktop is as they left it, from their own rows', (await tiles(SAM)).split(',').sort().join() === 'my-diary,todo' && (await view(SAM)).look?.skin?.id === skin);

  // the rows: each user's under their own id, Brett's where they always were
  const brettList = await as(CONSOLE_PERSON, () => db.store(SHELL_STORE_OWNER).value('apps.json', null)) as { apps: Array<{ id: string }> };
  check('Brett\'s list of installed apps is untouched by users', brettList.apps.map((m) => m.id).sort().join() === 'devconsole,notes,server-screens,todo');
  const samId = (await as(CONSOLE_PERSON, () => accounts.list())).find((a) => a.username === 'sam')!.id;
  const samList = await as(CONSOLE_PERSON, () => db.for(samId).store(SHELL_STORE_OWNER).value('apps.json', null)) as { apps: Array<{ id: string }> };
  check('a user\'s list is in their own rows', samList.apps.map((m) => m.id).sort().join() === 'my-diary,todo');

  // the Dev Console's settings: the Users section, every press a command of Brett's
  const sec = await usersSection({ app: { id: 'devconsole', label: 'Dev Console' }, policy: people.policy, catalog: () => CATALOG });
  const commands = new Set(shell.commands().map((c) => c.id));
  const presses = sec.settings.flatMap((s) => [s.flip, ...(s.rows ?? []).flatMap((r) => r.actions), ...(s.actions ?? [])]).filter(Boolean);
  check('the Users section has the switch, the starter set and the shared apps', sec.settings.map((s) => s.key).join() === 'users.open,users.starter,users.shared' && sec.settings[0]!.value === true);
  check('the starter set lists only apps for everyone', (sec.settings[1]!.rows ?? []).map((r) => r.id).join() === 'notes,todo,my-diary');
  check('every press in it is a command of Brett\'s shell', presses.length > 0 && presses.every((p) => commands.has(p!.command)), presses.map((p) => p!.command).join());

  console.log(`users-desktop: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
