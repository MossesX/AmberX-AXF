/**
 * The container's process: the AmberX shell with its database, served by `host.ts` on one port.
 *
 *   AMBERX_DATABASE_URL   Postgres (the `amberx` database in the data container's Postgres). Without it the shell
 *                         still runs; anything that would save answers `not_available`.
 *   AMBERX_WALL_SECRET, AMBERX_TRUST_WALL=1   axHub's sign-in wall (see host.ts). Without them nobody is let in.
 *                         Who is signed in is the hub's word on every request (amberx-accounts@1): a hub admin is the
 *                         owner, every other hub account a user. While Brett keeps AmberX closed to users (the
 *                         default) a user gets only the "not ready" page; once it is open each one gets a desktop of
 *                         their own (amberx-users@1) with none of his tools in it.
 *   PORT (7310), AMBERX_SHA (the commit the image was started from; shown by /api/health)
 *   AMBERX_FILES_URL, AMBERX_FILES_SECRET   the file service on the internal network and the secret shared with it
 *                         (amberx-files@1). Without them the shell runs with no file store: files answer `not_available`.
 *   AMBERX_MCP_TOKEN      axHub's token for the MCP door at /mcp (amberx-mcp@1, hub-service.ts). Made by the installer,
 *                         kept by axHub. Without it (the sandbox) the door answers "not connected".
 *   AMBERX_HUB_URL        the hub the accounts are on (https://axhub.amberxai.com when not set). The owner's presses
 *                         that add, pause or delete an account call its users API with the hub session of his own
 *                         request (hub-users.ts); no hub password or token is kept here.
 *   AMBERX_DOMAIN, AMBERX_SANDBOX=1   the host name it serves, and whether it is the sandbox (sandbox.amberxai.com, run
 *                         off a test copy of the repo by deploy/install-sandbox.sh); `amberx.host` says both
 *   AXF_BROWSER_URL, AXF_BROWSER_SECRET   the RunPod app's browser service on the internal network
 *                         (http://devconsole-browser:7320) and the secret shared with it (runpod-browser-host@1,
 *                         host.ts). The owner's page reaches it at /api/runpod/browser/…; the service asks its profile
 *                         key and sealed sign-ins on AXF_BROWSER_CALLBACK_PORT (7312), never routed by Traefik. Without
 *                         them the Website tab says the website cannot be reached and the rest of the app works.
 *   AXF_ROLE              which parts start (server-role@1, role.ts): unset or "all" = the page and the back end
 *                         together, as always; "backend" = the same stores, routes and /mcp with no page, plus
 *                         GET /healthz (container axf-backend, deploy/backend/); "console" = the page only
 *   AXF_BACKEND_URL       the back end's address (http://axf-backend:7310). Set, the process is the console role: it
 *                         serves the page and passes every other call to that address (backend-proxy.ts), opens no
 *                         store and does not use a database address. Unset = today, nothing changes.
 *
 * Every role with the stores (unset, "all", "backend") answers GET /framework/rules from the real rules store
 * (rules-api@1, `handleFrameworkRules`): axHub serves it at https://axhub.amberxai.com/framework/rules.
 *
 * All of it comes from the installer's env file (`deploy/install-devconsole.sh`), never from the image. The process
 * writes no file: the container's file system is read-only and it has no volume. The page and the assets its look is
 * compiled from ship in the image and are read once at start (`files.ts`).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import { gzip } from 'node:zlib';
import { CONSOLE_PERSON, accountsCommands, createAccounts, roleOf, userIdOf, type Person } from '../../../framework/core/amberx-accounts';
import { createAmberxDb, type AmberxSql } from '../../../framework/core/amberx-db';
import { createAppRegistry } from '../../../framework/core/amberx-apps';
import { usersSection } from '../../../framework/core/amberx-users';
import { createUserHost } from './user-desks';
import { createPeople } from '../../../framework/core/amberx-people';
import { createHubUsers, hubBase, hubCookieOf, tempPassword } from './hub-users';
import { randomBytes } from 'node:crypto';
import { createAppEdit } from '../../../framework/core/amberx-edit';
import { createEditLand, landedLive, type EditLanding } from '../../../framework/core/amberx-edit-land';
import { createAppSettings } from '../../../framework/core/amberx-settings';
import { createSettingsPages, type SettingsOwner, type SettingsPages } from '../../../framework/core/settings-page';
import { createTipsPolicy } from '../../../framework/core/desktop-tips';
import { widgetsFromAssets } from '../../../framework/core/desktop-widgets';
import { FILES_MIN_SECRET, createAmberxFiles, type AmberxFiles } from '../../../framework/core/amberx-files';
import { createFilesCommands, filesFamily } from '../../../framework/core/amberx-files-commands';
import { createFilesRelay, httpTransport, type FilesRelay } from './files-relay';
import { createSkinPreview } from '../../../framework/core/amberx-skins';
import { createSharedSkins, createSkinLibrary } from '../../../framework/core/amberx-skin-library';
import { SHELL_STORE_OWNER, createAmberxShell } from '../../../framework/core/amberx-shell';
import { createPluginLoader } from '../../../framework/core/amberx-plugin-loader';
import { createRulesStore, rulesDefaults, type RulesDb } from '../../../framework/core/rules-store';
import { RULES_API_PATH, handleFrameworkRules } from '../../../framework/core/rules-api';
import { createRulesBook } from '../../../framework/core/rules-book';
import { rulesCommands } from '../../../framework/core/rules-commands';
import rulesDoc from '../../../framework/schemas/framework-rules.json';
import { LANDED_DIR, loadHostFiles } from './files';
import { BROWSER_CALLBACK_PORT, BROWSER_ENV, HOST_ENV, HOST_PORT, bodyLimitOf, browserCommand, browserServiceOf, createBrowserCallbacks, createBrowserRelay, createHost, readBody, hostCommands, hostInfo, type HostRequest, type HostResponse } from './host';
import { createBackendProxy } from './backend-proxy';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pluginSource, standaloneFolders } from './plugins';
import { HUB_SERVICE, createHubService, offeredOwners } from './hub-service';
import { pageErrorCommands } from '../page-errors.mjs';
import { HEALTHZ_PATH, healthzAnswer, pathOfUrl, serverParts, type ServerParts } from './role';

const env = (name: string): string | undefined => process.env[name];
const log = (line: string) => console.log(`[devconsole] ${new Date().toISOString()} ${line}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The pool, and the tables made, or null with no address. Tries for a minute (the database may still be starting). */
async function openDatabase(): Promise<AmberxSql | null> {
  const dsn = (env(HOST_ENV.database) ?? '').trim();
  if (!dsn) { log('no database address: running without one (nothing can be saved)'); return null; }
  const pg = await import('pg');
  const Pool = (pg.default ?? pg).Pool;
  const pool = new Pool({ connectionString: dsn, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
  pool.on('error', (e: Error) => log(`database connection lost: ${e.message}`));
  // `connect` hands out one connection for one transaction: an owner's role is taken there and nowhere else
  const sql: AmberxSql = { query: (text, params) => pool.query(text, params as unknown[]), connect: () => pool.connect() };
  let last = '';
  for (let i = 0; i < 30; i++) {
    try { await createAmberxDb({ sql }).migrate(); log('database ready (amberx-db@1: a schema and a role per app and plugin)'); return sql; } catch (e) { last = (e as Error).message; await sleep(2000); }
  }
  // never the address: it carries the password
  throw new Error(`the database did not answer in 60 s: ${last}`);
}

/** Answers at least this long go out gzipped where the browser takes it. */
const PACK_FROM_BYTES = 2048;

/**
 * Who is asking, carried per request and per piece of the console's own work (never a variable two requests share).
 * The database reads it for every statement: a person's rows carry their user id and Postgres shows nobody another's.
 * Starting up and the console's timers run as the console itself; a request runs as nobody until the host has worked
 * out from the hub's signed answer who it is, so a part of a request that forgets to say who it is for gets nothing.
 */
const asking = new AsyncLocalStorage<Person>();
/**
 * The hub session cookie the browser sent with the request being served, for that request only (hub-users.ts): the
 * owner's presses that change accounts on axHub are made with his own sign-in. Never kept past the request, never logged.
 */
const hubSession = new AsyncLocalStorage<string>();

/**
 * One answer out: a long one (the shell's view with a list of hundreds of rows, the stylesheet, the page's script) goes
 * out packed where the browser takes it, so a phone gets a tenth of the bytes.
 */
function send(req: IncomingMessage, res: ServerResponse, r: HostResponse): void {
  const packed = req.method !== 'HEAD' && typeof r.body === 'string' && r.body.length >= PACK_FROM_BYTES && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) && !Object.keys(r.headers).some((k) => k.toLowerCase() === 'content-encoding');
  if (!packed) { res.writeHead(r.status, r.headers); res.end(req.method === 'HEAD' ? undefined : r.body); return; }
  gzip(r.body, (err, body) => {
    if (err) { res.writeHead(r.status, r.headers); res.end(r.body); return; }
    res.writeHead(r.status, { ...r.headers, 'content-encoding': 'gzip', vary: 'accept-encoding', 'content-length': String(body.length) });
    res.end(body);
  });
}

/** Stop on SIGTERM / SIGINT: let what is running finish, at most ten seconds. */
function stopOnSignal(server: ReturnType<typeof createServer>): void {
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { log(`${sig}: stopping`); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 10_000).unref(); });
}

/**
 * The console role: only the screen. The page is served here; every other call goes to the back end unchanged
 * (backend-proxy.ts). No store is opened and the database address, if one is still set, is not used.
 */
function startConsole(parts: ServerParts): void {
  if ((env(HOST_ENV.database) ?? '').trim()) log('a database address is set: the console role does not use it (the back end has the database)');
  const shipped = loadHostFiles();
  const info = hostInfo(env);
  log(`page and ${shipped.assetCount} look assets read; every other call goes to the back end at ${new URL(parts.backend).host}`);
  const proxy = createBackendProxy({ backend: parts.backend, page: shipped.page, env, send, log });
  const server = createServer((req, res) => {
    if (parts.healthz && pathOfUrl(req.url) === HEALTHZ_PATH) { const h = healthzAnswer(parts.role, req.method ?? 'GET', info.sha); res.writeHead(h.status, h.headers); res.end(req.method === 'HEAD' ? undefined : h.body); req.resume(); return; }
    proxy.handle(req, res);
  });
  // an event stream passed through stays open as long as the back end keeps it open
  server.keepAliveTimeout = 120_000;
  server.requestTimeout = 0;
  const port = Number(env(HOST_ENV.port)) || HOST_PORT;
  server.listen(port, '0.0.0.0', () => log(`amberx-shell@1 on :${port} as console (the page; every other call to the back end, database not used)`));
  stopOnSignal(server);
}

async function main() {
  // which parts this process starts (role.ts): asked first, so an unknown AXF_ROLE stops it before anything opens
  const parts = serverParts(env);
  if (parts.role === 'console') { log('role console: the page only, every other call passed to the back end'); startConsole(parts); return; }
  if (parts.role !== 'all') log(`role ${parts.role}: the stores, their routes and /mcp, no page`);
  const sql = await openDatabase();
  const db = sql ? createAmberxDb({ sql, user: () => userIdOf(asking.getStore()) }) : null;
  // The file store (amberx-files@1): records in each owner's schema in Postgres, bytes behind the file service on
  // the internal network. This process keeps no file: pieces and files pass through as streams.
  let fileStore: AmberxFiles | null = null;
  const shell = createAmberxShell({ db, files: () => fileStore });
  const filesUrl = (env(HOST_ENV.filesUrl) ?? '').trim();
  const filesSecret = (env(HOST_ENV.filesSecret) ?? '').trim();
  let relay: FilesRelay | null = null;
  // made further down (the accounts are the shell's own rows); asked only once a request is being served
  let accountsOf: () => ReturnType<typeof createAccounts> = () => { throw new Error('the accounts are not ready'); };
  // whether Brett paused an account (amberx-people@1, made further down): a paused account's file links answer nothing
  let pausedOf: (person: Person) => Promise<boolean> = async () => false;
  // whether Brett has AmberX open to users (amberx-users@1, made further down): until then no file link opens for a user
  let usersIn: () => Promise<boolean> = async () => false;
  let filesUi: ReturnType<typeof createFilesCommands> | null = null;
  if (db && /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/.test(filesUrl) && filesSecret.length >= FILES_MIN_SECRET) {
    const service = httpTransport(filesUrl);
    fileStore = createAmberxFiles({
      db, service, secret: filesSecret, family: filesFamily(shell),
      // told once when an app or the store passes the warning level; it is also a row in the store's own table
      warn: (w) => log(`files: ${w.message}`),
    });
    relay = createFilesRelay({
      files: fileStore, service, env,
      open: () => asking.run(CONSOLE_PERSON, () => usersIn()),
      // who is signed in, as their files carry it: the account is looked up the way the host does for every request
      who: async (caller) => {
        // the role is the hub's signed one whatever the accounts say: with the accounts away the owner is still the
        // console, and a user has no id, so no link is theirs
        let person: Person = { account: '', role: roleOf(caller.role), name: caller.name, by: 'none' };
        try { const p = await asking.run(CONSOLE_PERSON, () => accountsOf().person({ username: caller.name, role: caller.role, ...(caller.uid !== undefined ? { uid: caller.uid } : {}) })); if (p) person = { ...p, role: roleOf(caller.role) }; } catch { /* the accounts are away */ }
        if (person.role === 'user' && (await asking.run(CONSOLE_PERSON, () => pausedOf(person)).catch(() => false))) return null;
        return userIdOf(person);
      },
    });
    filesUi = createFilesCommands({ shell, files: fileStore });
    const added = shell.extend(filesUi.specs);
    if (!added.ok) log(`the file store's commands could not be added: ${added.message}`);
    // what time takes away (trash past 30 days, uploads never finished, what an uninstall set aside past 14 days)
    const sweep = () => { void fileStore!.admin.sweep().then((r) => { if (r.purged || r.stale || r.retired || r.expired || r.warned) log(`files swept: ${JSON.stringify(r)}`); }, (e: Error) => log(`files could not be swept: ${e.message}`)); };
    setTimeout(sweep, 60_000).unref();
    setInterval(sweep, 60 * 60_000).unref();
    log('file store ready (amberx-files@1: records in Postgres, bytes behind the file service)');
  } else log('no file service address or secret: running without a file store');
  const files = loadHostFiles();
  log(`page, ${files.assetCount} look assets, ${files.apps.length} app manifest(s), ${files.plugins.length} plugin folder(s) and ${files.landed.length} landed tweak asset(s) read`);
  const info = hostInfo(env);
  if (info.sandbox) log(`this is the sandbox (${info.domain}): a test copy of the repo with its own database`);
  const extended = shell.extend(hostCommands(env));
  if (!extended.ok) log(`the host's own command could not be added: ${extended.message}`);
  // What goes wrong on the page is logged on axHub (amberx-page-errors@1): a row per error in the shell's own rows.
  const logging = shell.extend(pageErrorCommands());
  if (!logging.ok) log(`the page error log could not be added: ${logging.message}`);
  // Accounts (amberx-accounts@1): axHub has them; here a person the hub named gets a stable id, kept as rows in the
  // shell's part of Postgres. Who asked is carried per request (`asking`), so the owner's two commands know who
  // closed an account.
  // The owner account (amberx-db@1 version 5): everything the console had was handed to it by the installer
  // (deploy/devconsole-own.mjs), and Postgres reads the console's id as that account. The database says which
  // account it is; asked at the start and every minute, so a hand-over done while this runs is picked up.
  let ownerAccount = '';
  const learnOwner = async () => { try { ownerAccount = (await db!.ownerAccount())?.account ?? ''; } catch { /* asked again in a minute */ } };
  if (db) {
    await learnOwner();
    log(ownerAccount ? 'everything on this console belongs to the owner account' : 'nothing was handed to an owner account yet: the rows carry the console\'s own id');
    setInterval(() => { void learnOwner(); }, 60_000).unref();
  }
  const accounts = createAccounts({ store: () => (db ? db.store(SHELL_STORE_OWNER) : null), owner: () => ownerAccount });
  accountsOf = () => accounts;
  const counted = shell.extend(accountsCommands({ accounts, by: () => asking.getStore()?.name ?? '' }));
  if (!counted.ok) log(`the accounts' commands could not be added: ${counted.message}`);
  // The rules store (rules-store@1) and what is kept about the rules (rules-book@1: history, results, proposals,
  // parked plans): rows in Postgres, the framework as owner. They are opened to plugins as commands of the shell
  // (`amberx.rules.*`); the Rules plugin is the screen on top. Every command that reaches this shell came through
  // axHub's sign-in wall as the owner, a signed-in hub admin (host.ts runs nothing for a user), so who asks here is Brett himself;
  // a build never gets here, and what it may send (a proposal, a result) changes no rule.
  // With no database the store is still there and answers what the framework ships (never no rules); a change says
  // it cannot be made.
  const noDatabase = (): never => { throw new Error('this host has no database'); };
  const rulesDb: RulesDb = db ?? { table: noDatabase, settings: noDatabase };
  const rules = createRulesStore({ db: rulesDb, defaults: rulesDefaults(rulesDoc) });
  const book = createRulesBook({ db: rulesDb, store: rules });
  const ruled = shell.extend(rulesCommands({ book, by: () => ({ name: 'Brett', person: true }) }));
  if (!ruled.ok) log(`the rules store's commands could not be added: ${ruled.message}`);
  // the defaults the framework ships are brought in: new ones added, his changes kept (safe on every start)
  try { const s = await rules.seed(); if (s.added.length || s.updated.length) log(`rules: ${s.added.length} default(s) added, ${s.updated.length} updated, ${s.kept.length} of his changes kept`); } catch (e) { log(`the rules store cannot be reached (the rules the framework ships are in force): ${(e as Error).message}`); }
  // Apps are manifests (amberx-app@1). The ones that ship are installed on a first start; after that the list saved in
  // Postgres says which are installed, so an uninstalled app stays away. Their plugins are the folders that ship
  // (amberx-plugin@1): the loader checks each one's contract and loads it when its app is installed; one that is not
  // there or is refused is reported as not available and the app installs without it.
  const loader = createPluginLoader({ shell, source: pluginSource(files.plugins) });
  // Every app gets the default settings interface (amberx-app-settings@1): Files when the file store is here,
  // Notifications from the app's own notification store, About and Reset, saved in Postgres. This host is the
  // desktop (`desktop: true`), so no app's or plugin's page has Appearance: the look is set once, in the Appearance
  // box at the top of the desktop's Settings, and everything on the desktop wears it. A look an app was given for
  // itself before is kept on axHub for when it is opened on its own, and not worn here. What an app has (its notification types, version and build) is read from its manifest every
  // time, so a type added later is there. Made before the apps are installed, so each app's menu has its Settings entry.
  let registry: ReturnType<typeof createAppRegistry> | null = null;
  // Every app and every plugin has a full settings page, made from the settings its manifest lists (settings-list@1,
  // settings-page@1): its own sections, search, reset, Show on desktop for a plugin with a screen, and one Settings place
  // that lists them all. The pages are made on top of the default interface, so they are handed to it late.
  let pages: SettingsPages | null = null;
  // Who may use AmberX besides Brett (amberx-users@1): one row of the console's own, read as the console.
  // Tips when the desktop opens (desktop-tips@1): whether everybody else gets them is one row of the console's own,
  // set by the owner in his Desktop settings and only read by a user's desktop.
  const tipsPolicy = createTipsPolicy({ store: () => (db ? db.store(SHELL_STORE_OWNER) : null), asConsole: (run) => asking.run(CONSOLE_PERSON, run) });
  const hubAddress = () => hubBase(env(HOST_ENV.hub));
  const people = createUserHost({ db, files: () => fileStore, apps: files.apps, plugins: files.plugins, assets: files.assets, build: () => info.sha, accounts, as: (person, run) => asking.run(person, run), tips: tipsPolicy, widgets: () => widgetsFromAssets(files.widgets), hub: hubAddress });
  const usersPolicy = people.policy;
  usersIn = async () => (await usersPolicy.get()).open;
  try { await usersPolicy.get(); } catch { /* read again on every request */ }
  const defaults = createAppSettings({ shell, desktop: true, assets: files.assets, info: (id) => registry?.apps().find((a) => a.id === id) ?? null, build: () => info.sha,
    sections: async (app) => [
      ...(pages ? await pages.sections(app) : []), ...(filesUi ? [await filesUi.section(app)] : []),
      // who else may use AmberX and what they start with: on the Users plugin's settings page (its own icon and gear),
      // and on the Dev Console's own, which has no icon on the desktop any more and opens by voice
      ...(app.id === 'devconsole' || app.id === 'users' ? [await usersSection({ app, policy: usersPolicy, catalog: () => files.apps })] : []),
    ],
    listed: { changed: async (id) => (pages ? pages.listed.changed(id) : false), reset: async (id) => { await pages?.listed.reset(id); } },
  });
  const apps = createAppRegistry({ shell, catalog: files.apps, loader });
  registry = apps;
  const manifestOf = (folder: string) => files.plugins.find((f) => f.folder === folder)?.manifest;
  const deskWidgets = widgetsFromAssets(files.widgets);
  const settings = createSettingsPages({
    shell, settings: defaults,
    // the Appearance box at the top of Settings picks the desktop's skin and side (the skin preview is made below)
    skins: () => skins,
    // the owner's own tips switch, and his say for everybody else (Tips for users: on the owner's desktop only)
    tips: { who: 'owner', policy: tipsPolicy, hub: hubAddress },
    // the desktop's own widgets: the assets of the type desktop-widget that ship (desktop-widget@1)
    widgets: { own: () => deskWidgets },
    // asked every time: an app or a plugin installed later has its page at once
    owners: (): SettingsOwner[] => [
      ...apps.apps().map((a): SettingsOwner => ({ id: a.id, label: a.name, ...(a.icon ? { icon: a.icon } : {}), kind: 'app', manifest: a })),
      ...loader.plugins().map((p): SettingsOwner => {
        const m = manifestOf(p.folder) as { icon?: string } | undefined;
        return { id: p.id, label: p.label, ...(m?.icon ? { icon: m.icon } : {}), kind: 'plugin', ...(p.app ? { app: p.app } : {}), manifest: m ?? {} };
      }),
    ],
  });
  pages = settings;
  const restored = await apps.restore();
  if (restored.ok) log(`apps installed: ${(restored.installed as string[]).join(', ') || 'none'}${(restored.refused as unknown[]).length ? ` (${(restored.refused as unknown[]).length} refused)` : ''}`);
  else log(`apps could not be restored: ${restored.message}`);
  for (const a of apps.apps()) for (const m of a.missing) log(`${a.id}: plugin ${m.plugin} is ${m.code} (${m.message})`);
  // A plugin that names no app stands on its own (amberx-plugin@1): it is loaded here and has its own icon and window.
  for (const folder of standaloneFolders(files.plugins)) {
    if (loader.plugins().some((p) => p.folder === folder)) continue;
    const r = await loader.load(folder);
    log(r.ok ? `plugin ${folder} loaded on its own (${(r.commands as unknown[]).length} commands)` : `plugin ${folder} could not be loaded: ${r.message}`);
  }
  // Said once at start, with everything installed: the apps that were given a look of their own. The desktop does
  // not wear it any more and keeps it for when the app is opened on its own.
  try {
    const kept = Object.keys(await defaults.ownLooks());
    if (kept.length) log(`${kept.length} ${kept.length === 1 ? 'app has' : 'apps have'} a look of ${kept.length === 1 ? 'its' : 'their'} own (${kept.join(', ')}): kept on axHub for when ${kept.length === 1 ? 'it is' : 'they are'} opened on ${kept.length === 1 ? 'its' : 'their'} own, not worn on the desktop`);
  } catch { /* the store is away: nothing to say */ }
  // Edit mode (amberx-edit@1): flip it on, tap a piece of an app's screen and change it there. Each change is an
  // asset change, a row in Postgres under the app's own owner; nothing is built and nothing is written here.
  // The tweaks that were landed (asset@1 documents that came with the image) are how the apps ship.
  // Once those landed tweaks are live (a merged landing of this console's is exactly what the image ships), this
  // console's own copy of them is dropped by itself; a tweak not sent yet is never touched.
  let landings: ((appId: string) => Promise<EditLanding[]>) | null = null;
  const edit = createAppEdit({ shell, apps, settings, landed: () => files.landed, live: async (id) => !!landings && !!landedLive(edit.landed(id), await landings(id)) });
  // The selection matrix (amberx-edit-landing@1): every logged tweak with a checkbox; the checked ones are asked to
  // land as a row in Postgres. The VPS's landing tick opens the pull request; nothing is merged or written from here.
  // A skin pick is a tweak too: the matrix lists the shell's logged picks and lands the checked one as a skin asset.
  let skins: ReturnType<typeof createSkinPreview> | null = null;
  const land = createEditLand({
    shell, edit, dir: LANDED_DIR, host: () => hostInfo(env).domain,
    // Send it live with no tweak to send passes to the whole build showing in the sandbox (the Sandbox plugin's command)
    sendBuild: 'sandbox.approve',
    skins: { picks: async (limit) => (skins ? skins.picks(limit) : []), landAsset: (app, pick) => skins?.landAsset(app, pick) ?? null, landed: (app) => skins?.landed(app) ?? null },
  });
  // The skin preview (amberx-skin-preview@1): the ten preset skins tried on with every element on one screen. Which
  // one is tried on is the running shell's; a pick is one row in Postgres (axHub's appearance document), logged as a
  // row of its own. A landed pick that came with the image is worn from this start on (once: a later pick stays).
  // The owner's own skins (amberx-skin-library@1): his copies, favorites and hidden skins, a skin tried on in the Skin
  // Manager, and what he offers to everybody (the console's own rows: the copies offered, what a new account starts with).
  const skinLibrary = files.assets ? createSkinLibrary({
    shell, assets: files.assets, owner: true,
    shared: createSharedSkins({ store: () => (db ? db.store(SHELL_STORE_OWNER) : null), asConsole: (run) => asking.run(CONSOLE_PERSON, run), owner: true }),
  }) : undefined;
  skins = createSkinPreview({ shell, assets: files.assets, landed: () => files.landed, ...(skinLibrary ? { library: skinLibrary } : {}) });
  try { if (await skins.adopt()) log('the landed skin pick this image ships with is now the skin in force'); } catch (e) { log(`the landed skin pick could not be taken on yet: ${(e as Error).message}`); }
  landings = (id) => land.landings(id);
  for (const a of apps.apps()) {
    try { if ((await edit.settle(a.id)).dropped) log(`${a.id}: its tweaks are live; this console's own copy of them is dropped`); } catch (e) { log(`${a.id}: its live tweaks could not be tidied yet: ${(e as Error).message}`); }
  }
  // axHub's way in (amberx-mcp@1): the plugins that say what their commands do are offered to the hub as MCP tools
  // at /mcp, behind the hub's own token. The sandbox gets no token, so nothing of it is offered.
  const mcp = createHubService({ shell, version: info.sha || '0' });
  log((env(HOST_ENV.mcpToken) ?? '').trim()
    ? `axHub service "${HUB_SERVICE}": ${mcp.tools().length} tools offered (${offeredOwners(shell).join(', ') || 'no plugin offers itself'})`
    : 'no axHub token for the MCP door: this console is not offered to axHub as a service');
  // Every user's own desktop (amberx-users@1): a shell of their own with the apps a user may have and nothing of
  // Brett's, made on their first request and let go of when idle (`user-desks.ts`); Brett's say over it is commands
  // of the console's own shell, in no user's.
  const peopled = shell.extend(people.commands);
  if (!peopled.ok) log(`the users' commands could not be added: ${peopled.message}`);
  // The owner's hands on accounts (amberx-people@1): add, pause, limit, remove, look at a desktop. What needs axHub is
  // done with the hub session of the owner's own request; the Users plugin is the screen on top.
  const hands = createPeople({
    store: () => (db ? db.store(SHELL_STORE_OWNER) : null), accounts, desks: people.peopleDesks,
    hub: createHubUsers({
      hub: () => hubBase(env(HOST_ENV.hub)), cookie: () => hubSession.getStore() ?? '',
      // the sandbox is a test copy: it shows the real accounts and changes none of them
      readOnly: () => (hostInfo(env).sandbox ? 'This is the sandbox, a test copy of the console: it does not add, change or delete accounts on axHub. Do this on the live console.' : ''),
    }),
    files: () => (fileStore ? {
      usage: async () => (await fileStore!.admin.users()).map((u) => ({ user: u.user, total: u.total })),
      limits: async () => { const s = await fileStore!.admin.settings(); return { userLimitBytes: s.userLimitBytes, userLimits: s.userLimits }; },
      limit: async (user, bytes) => { await fileStore!.admin.userLimit(user, bytes); },
      setDefault: async (bytes) => { await fileStore!.admin.set({ userLimitBytes: bytes }); },
    } : null),
    by: () => asking.getStore()?.name ?? '',
    password: () => tempPassword((n) => randomBytes(n)),
    token: () => randomBytes(24).toString('base64url'),
  });
  pausedOf = async (person) => (await hands.gate(person)).paused;
  const handed = shell.extend(hands.commands);
  if (!handed.ok) log(`the accounts' own commands could not be added: ${handed.message}`);
  const host = createHost({ shell, apps, settings, edit, land, skins, ...(skinLibrary ? { skinLibrary } : {}), env, ...(parts.page ? { page: files.page } : {}), assets: files.assets, mcp, accounts, users: people.users, people: hands, as: (person, run) => asking.run(person, run) });

  // The RunPod app's browser service (runpod-browser-host@1, host.ts): the owner's page reaches it only through the
  // relay at /api/runpod/browser/…, which adds the shared secret and a pass for him; the service asks its profile key
  // and its vault of sealed sign-ins on a port of its own that Traefik never routes to. Not set up = the relay says so.
  const browser = createBrowserRelay({
    env, log,
    // the pass names the owner's account id, looked up the way the host does for every request
    personOf: async (caller) => {
      try { const p = await asking.run(CONSOLE_PERSON, () => accounts.person({ username: caller.name, role: caller.role, ...(caller.uid !== undefined ? { uid: caller.uid } : {}) })); return (p ? userIdOf({ ...p, role: roleOf(caller.role) }) : '') || caller.name; } catch { return caller.name; }
    },
  });
  // the owner's own commands on the host (the RunPod app's Website tab and its voice commands) reach the same service
  // through `amberx.browser`, as the one asking (the same person the relay names in the pass for his page)
  const browsed = shell.extend([browserCommand({ relay: browser, who: () => { const p = asking.getStore(); return p ? { role: p.role, id: userIdOf(p) || p.name } : null; } })]);
  if (!browsed.ok) log(`the browser's command could not be added: ${browsed.message}`);
  const browserService = browserServiceOf(env);
  if (browserService) {
    const callbacks = createBrowserCallbacks({ env, log, store: () => (db ? db.store(SHELL_STORE_OWNER) : null), asConsole: (run) => asking.run(CONSOLE_PERSON, run) });
    const inside = createServer((req, res) => { void callbacks.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); });
    const insidePort = Number(env(BROWSER_ENV.callbackPort)) || BROWSER_CALLBACK_PORT;
    inside.listen(insidePort, '0.0.0.0', () => log(`the browser service's callbacks (profile key, sealed sign-ins) on :${insidePort}, for the service only; the website at ${new URL(browserService.url).host}`));
  } else log('no browser service address or secret: the RunPod app\'s Website tab says it cannot be reached');

  const server = createServer((req, res) => {
    // the back end's plain health address: open, says only that it is up and its role
    if (parts.healthz && pathOfUrl(req.url) === HEALTHZ_PATH) { const h = healthzAnswer(parts.role, req.method ?? 'GET', info.sha); res.writeHead(h.status, h.headers); res.end(req.method === 'HEAD' ? undefined : h.body); req.resume(); return; }
    // the browser's picture and input: straight through to the service, the picture as a stream, never packed
    if (browser.owns(req.url)) { req.on('error', () => { res.destroy(); }); void asking.exit(() => browser.handle(req, res)).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); return; }
    // the rules in force, from the real rules store (rules-api@1): what axHub serves at /framework/rules (read only, no
    // session: a reader needs none, and the store answers 503 rather than the shipped rules when it is away)
    if (parts.stores && pathOfUrl(req.url).replace(/\/+$/, '') === RULES_API_PATH) {
      req.resume();
      void handleFrameworkRules({ method: req.method ?? 'GET', url: req.url ?? '/' }, { store: rules }).then((r) => send(req, res, r), (e: Error) => send(req, res, { status: 500, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, body: JSON.stringify({ ok: false, code: 'not_available', error: `The rules could not be read: ${e.message}` }) }));
      return;
    }
    // a file's bytes never go through the shell: straight to the file service and back, as streams
    if (relay && (req.url ?? '').startsWith('/api/files/')) { void asking.exit(() => relay!.handle(req, res)).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); return; }
    // the body is read up to its address's limit (1 MB on /api/shell/run, 64 KB elsewhere) and no further: over it the
    // read stops, the host refuses it with the limit named, and the connection is closed so the rest is never taken in.
    // After the answer the rest is drained and thrown away (never kept) for up to 2 s before the close: closing with
    // unread bytes makes the kernel reset the connection, and the client then loses the refusal it was sent.
    req.on('error', () => { res.destroy(); });
    void readBody(req, bodyLimitOf(req.url), req.headers['content-length']).then((read) => {
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v;
      const request: HostRequest = { method: req.method ?? 'GET', url: req.url ?? '/', headers, body: read.body, ...(read.tooBig ? { bodyTooBig: true } : {}) };
      if (read.tooBig) { res.on('finish', () => { req.resume(); setTimeout(() => req.destroy(), 2_000).unref(); }); }
      // nobody is asking yet: the host says who, from the hub's signed answer, before anything is read or saved
      void hubSession.run(hubCookieOf(headers.cookie), () => asking.exit(() => host.handle(request))).then((r) => send(req, res, r));
    }, () => { res.destroy(); });
  });
  server.keepAliveTimeout = 120_000;
  const port = Number(env(HOST_ENV.port)) || HOST_PORT;
  server.listen(port, '0.0.0.0', () => log(`amberx-shell@1 on :${port}${parts.role !== 'all' ? ` as ${parts.role}` : ''} (${shell.engines.ids.length} engines, database ${sql ? 'ready' : 'not available'})`));
  stopOnSignal(server);
}

asking.run(CONSOLE_PERSON, main).catch((e: Error) => { log(`could not start: ${e.message}`); process.exit(1); });
