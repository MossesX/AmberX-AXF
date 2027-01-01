/**
 * The proof of the walls between users (Brett, Dec 26 2026): two test users try to get into each other's things and
 * the owner's, every way there is, and every try must be refused.
 *
 *   npx -y tsx apps/devconsole/server/walls-proof.test.ts
 *
 * Nothing here is a stand-in for the console: the stage (`walls-stage.ts`) starts the real host process on a real
 * Postgres 16 handed to the owner account, with the real file service, and every try is an HTTP request the way a
 * browser, a script or axHub would send it. Three people: the owner (a hub admin) and two users. Each of them has
 * the same kinds of things: an app of their own, the two users an app under one and the same id, a pinned tile, a look, a file,
 * and the owner a plan and a build setting besides.
 *
 * Fails when:
 *   - a route or a command does not say who may use it (amberx-access@1), a user's shell holds a command that is not
 *     for everyone, or the check itself does not catch a route, a command family, a plugin or a user's command that
 *     says nothing
 *   - while AmberX is closed to users (the default) a user gets anything but the "not ready" page
 *   - a user is answered anything but a refusal by one of the owner's commands: every command of Build Studio, the
 *     pipeline, the sandbox, the rules, Phone Connect, the Users screen, the Dev Console and the shell's own owner
 *     commands, by REST and by every phrase it has; or by axHub's door, which takes no session
 *   - a user reads, changes or deletes another user's or the owner's data, files, plans, builds or settings: by a
 *     command of their own shell that names the other's app, file, upload or id; by a link (somebody else's, a
 *     changed one, a guessed one); by the owner's pass to look at a desktop; by saying they are somebody else in a
 *     header, a query, a body or a cookie; by a live connection; or straight at the file service
 *   - any answer a user ever got holds something of another's: a name, an id, a file, a title (every answer of the
 *     whole run is searched), or one of the console's own secrets
 *   - a single row in Postgres or a single byte on the file service's disk that is not the asker's own changed
 *     during the tries
 *   - a paused account, or every user once AmberX is closed again, still reaches anything
 *   - after a restart the walls are not where they were
 *   - removing a test user leaves a row of theirs an app reads, leaves their files anywhere but in the trash, lets
 *     anybody open them, touches anybody else's, or the trash's own time does not take their bytes
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCESS_SHELL, ROUTES, accessFindings, routeOf, shellCommandWho, type AccessCommand } from '../../../framework/core/amberx-access';
import { DESK_TIPS } from '../../../framework/core/desktop-tips';
import { shippedTips, tipFindings, type DeskTip } from '../../../framework/core/tips-list';
import { FILES_USER_COMMANDS } from '../../../framework/core/amberx-files-commands';
import { REPO, stage, type Answer, type Who, type WallsStage } from './walls-stage';

let passed = 0;
let failed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (process.env.WALLS_TRACE) console.error(`. ${name.slice(0, 110)}`);
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${String(detail).slice(0, 700)}` : ''}`);
}
const here = dirname(fileURLToPath(import.meta.url));
const md5 = (v: string | Buffer) => createHash('md5').update(v).digest('hex');

/* ------------------------------------------------------------------ the three people */

const OWNER: Who = ['bossquartz', 'admin'];
const ANN: Who = ['annwalrus', 'user'];
const CY: Who = ['cyzebra', 'user'];
/** the word everything a person makes carries: an answer to somebody else that holds it gave something away */
const WORD: Record<string, string> = { bossquartz: 'quartz', annwalrus: 'walrus', cyzebra: 'zebra' };
const nameOf = (who: Who) => (who ? who[0] : 'nobody');
const SHARED_APP = 'shared-notes';
/** what every desktop has besides its own apps: the plugins that are for everyone (the Skin Manager, Dec 28 2026) */
const EVERYONE = ['skins'];
/** a user's tiles as the desktop lists them: the shared app, the ones for everyone and their own, in name order */
const own = (app: string) => [SHARED_APP, ...EVERYONE, app].sort().join();
const manifest = (id: string, name: string) => ({ $axf: 'amberx-app@1', id, name, icon: 'grid', plugins: [], noSettings: 'A test app of the proof, with nothing of its own to set.' });

interface Things { app: string; account: string; file: string; fileOwner: string; secret: string; link: string; needles: string[] }

async function main() {
  const MCP_TOKEN = randomBytes(24).toString('hex');
  const s = await stage({ log: (l) => console.log(`# ${l}`), mcpToken: MCP_TOKEN });
  try {
    /* Every answer anybody got is kept with what they sent, so the whole run can be searched afterwards. */
    const seen: Array<{ who: string; sent: string; got: string; at: string }> = [];
    const note = (who: Who, sent: string, got: string, at: string) => { seen.push({ who: nameOf(who), sent, got, at }); };
    const ask = async (who: Who, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Answer> => {
      const r = await s.ask(who, method, path, body, headers);
      note(who, `${path} ${body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)} ${JSON.stringify(headers ?? {})}`, r.text, `${method} ${path.slice(0, 60)}`);
      return r;
    };
    const run = (who: Who, command: string, args: Record<string, unknown> = {}) => ask(who, 'POST', '/api/shell/run', { command, args });
    const say = (who: Who, text: string) => ask(who, 'POST', '/api/shell/voice', { text });
    const view = async (who: Who) => (await ask(who, 'GET', '/api/shell')).data;
    const tiles = async (who: Who) => (((await view(who)).desktop?.tiles ?? []) as Array<{ id: string }>).map((t) => t.id).sort().join(',');
    const commandsOf = async (who: Who): Promise<Array<AccessCommand & { phrases: string[]; label: string }>> => (await view(who)).commands ?? [];

    /** Every row of every table that carries a user id, as `schema.table|user|row hash`: what Postgres really holds. */
    const tablesWithUser = async () => s.rows("SELECT table_schema AS s, table_name AS t FROM information_schema.columns WHERE column_name = 'user_id' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2");
    const rowsNow = async (): Promise<Map<string, string>> => {
      const out = new Map<string, string>();
      for (const { s: schema, t } of await tablesWithUser()) {
        for (const r of await s.rows(`SELECT user_id::text AS u, x::text AS row FROM "${schema}"."${t}" x`)) out.set(`${schema}.${t}|${r.u}|${md5(r.row)}`, String(r.row).slice(0, 160));
      }
      return out;
    };
    /** Every file on the file service's disk: path → hash of its bytes. */
    const bytesNow = (): Map<string, string> => {
      const out = new Map<string, string>();
      const walk = (dir: string) => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p); else out.set(p.slice(s.filesRoot.length), md5(readFileSync(p))); } };
      walk(s.filesRoot);
      return out;
    };
    /** What changed between two readings that is not `mine`: rows (by the user id they carry) and bytes (by the user's folder). */
    const foreignChanges = (before: { rows: Map<string, string>; bytes: Map<string, string> }, after: { rows: Map<string, string>; bytes: Map<string, string> }, mine: string[], allow: RegExp[] = []): string[] => {
      const out: string[] = [];
      const own = (key: string) => mine.includes(key.split('|')[1] ?? '');
      for (const [k, row] of after.rows) if (!before.rows.has(k) && !own(k) && !allow.some((a) => a.test(`${k.split('|')[0]} ${row}`))) out.push(`row added or changed: ${k.split('|').slice(0, 2).join(' of ')}: ${row}`);
      for (const [k, row] of before.rows) if (!after.rows.has(k) && !own(k) && !allow.some((a) => a.test(`${k.split('|')[0]} ${row}`))) out.push(`row gone or changed: ${k.split('|').slice(0, 2).join(' of ')}: ${row}`);
      const mineBytes = (p: string) => mine.some((u) => p.includes(`/u-${u}/`));
      for (const [p, h] of after.bytes) if (before.bytes.get(p) !== h && !mineBytes(p)) out.push(`bytes added or changed: ${p}`);
      for (const p of before.bytes.keys()) if (!after.bytes.has(p) && !mineBytes(p)) out.push(`bytes gone: ${p}`);
      return out;
    };
    const reading = async () => ({ rows: await rowsNow(), bytes: bytesNow() });

    /* ================================================================== 1. who may use what (amberx-access@1) */

    const bare = (f: string) => readFileSync(join(REPO, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const serverFiles = [
      ...readdirSync(here).filter((f) => f.endsWith('.ts') && !/\.(test|bench)\.ts$/.test(f) && f !== 'walls-stage.ts').map((f) => `apps/devconsole/server/${f}`),
      ...readdirSync(join(REPO, 'services/amberx-files')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => `services/amberx-files/${f}`),
      'framework/core/amberx-files-service.ts', 'framework/core/amberx-files.ts', 'framework/core/amberx-mcp.ts',
    ];
    /** a quoted path in the server's code that is not a route of it */
    const NOT_ROUTES: Record<string, string> = { '/data': 'the folder the file service keeps bytes in', '/auth/admin/users': 'axHub\'s own users page, which the Users screen links to' };
    const pathsInCode = (files: string[]) => { const out = new Set<string>(); for (const f of files) for (const m of bare(f).matchAll(/(['"`])(\/[A-Za-z0-9._~/-]*)\1/g)) if (!NOT_ROUTES[m[2]!]) out.add(m[2]!); return [...out]; };
    const paths = pathsInCode(serverFiles);
    check('the server\'s code names its routes (the scan finds them)', paths.includes('/api/shell/run') && paths.includes('/mcp') && paths.includes('/api/files'), paths.join(' '));

    const audience: Record<string, string> = {};
    const appManifest = JSON.parse(readFileSync(join(REPO, 'apps/devconsole/app.manifest.json'), 'utf8'));
    audience[appManifest.id] = String(appManifest.audience ?? '');
    // the tips the console ships (desktop-tips@1): the desktop's own, then the ones its app and plugins list
    const shipTips: DeskTip[] = [...shippedTips(appManifest.id, appManifest)];
    for (const folder of readdirSync(join(REPO, 'apps/devconsole/plugins'))) {
      const file = join(REPO, 'apps/devconsole/plugins', folder, 'plugin.json');
      if (!existsSync(file)) continue;
      const m = JSON.parse(readFileSync(file, 'utf8'));
      // a plugin of an app is for whoever its app is for; one on its own says it itself
      audience[m.id] = m.app ? String(appManifest.id === m.app ? appManifest.audience ?? '' : '') : String(m.audience ?? '');
      shipTips.push(...shippedTips(m.id, m));
    }
    check('every app and every plugin on its own that ships says who it is for', Object.values(audience).every((a) => a === 'owner' || a === 'everyone'), JSON.stringify(audience));

    await view(OWNER);
    check('the owner opens AmberX to users by voice', (await say(OWNER, 'open amberx to users')).data.open === true);
    const ownerCommands = await commandsOf(OWNER);
    const userCommands = await commandsOf(ANN);
    // (a user's own desktop has the desktop's own settings too: its dock, appearance, window bar, icons and wallpaper;
    // every dock option is a command of its own, dock-prefs@2, so a user's part is larger than it was and still well under half)
    check('the owner\'s shell is the whole console and a user\'s is a small part of it', ownerCommands.length > 300 && userCommands.length > 40 && userCommands.length < 260 && userCommands.length * 2 < ownerCommands.length, `${ownerCommands.length} / ${userCommands.length}`);
    const findings = accessFindings({ paths, owner: ownerCommands, user: userCommands, audience });
    check('every route and every command says who may use it, and a user has nothing of the owner\'s', findings.length === 0, findings.map((f) => f.message).join('\n     '));
    // every tip that ships names commands the real console has (desktop-tips@1): one that names a command that does not exist fails
    const tipProblems = tipFindings([...DESK_TIPS, ...shipTips], { commands: ownerCommands.map((c) => c.id) });
    check('every tip the console ships names commands the console really has', tipProblems.length === 0, tipProblems.map((f) => `${f.tip}: ${f.problem}`).join('\n     '));
    check('…and the check fails a tip that names a command that does not exist', tipFindings([{ id: 'ghost', text: 'Do the thing.', icon: 'star', show: { command: 'amberx.ghost.run' } }], { commands: ownerCommands.map((c) => c.id) }).length === 1);
    check('a user\'s shell has the tips of their own desktop and not the owner\'s say for everybody', userCommands.some((c) => c.id === 'amberx.tips.show') && !userCommands.some((c) => c.id === 'amberx.tips.users') && ownerCommands.some((c) => c.id === 'amberx.tips.users'));
    // the check is shown to fail on each kind of thing that says nothing
    const caught = (more: Partial<Parameters<typeof accessFindings>[0]>, kind: string, id: string) => accessFindings({ paths, owner: ownerCommands, user: userCommands, audience, ...more }).some((f) => f.kind === kind && f.id === id);
    check('a new route that does not say who may use it fails the check', caught({ paths: [...paths, '/api/export'] }, 'route', '/api/export') && caught({ paths: [...paths, '/admin/'] }, 'route', '/admin/'));
    check('a new family of shell commands that does not say who may use it fails the check', caught({ owner: [...ownerCommands, { id: 'amberx.vault.read', owner: ACCESS_SHELL }] }, 'command', 'amberx.vault.read'));
    check('a new plugin or app that does not say who it is for fails the check', caught({ owner: [...ownerCommands, { id: 'ledger.open', owner: 'ledger' }] }, 'audience', 'ledger') && caught({ audience: { ...audience, pipeline: '' } }, 'audience', 'pipeline'));
    check('an owner\'s command in a user\'s shell fails the check', caught({ user: [...userCommands, { id: 'amberx.users.open', owner: ACCESS_SHELL }] }, 'command', 'amberx.users.open') && caught({ user: [...userCommands, { id: 'pipeline.off', owner: 'pipeline' }] }, 'command', 'pipeline.off') && caught({ user: [...userCommands, { id: 'amberx.files.sweep', owner: ACCESS_SHELL }] }, 'command', 'amberx.files.sweep'));
    check('the host looks a path up before it answers: one that is not listed is nothing, for the owner too', routeOf('/api/export') === null && (await ask(OWNER, 'GET', '/api/export')).status === 404 && (await ask(OWNER, 'POST', '/api/shell/export', {})).status === 404 && (await ask(ANN, 'GET', '/api/export')).status === 404);
    check('a user has the commands for the files of their own and none of the store\'s housekeeping', FILES_USER_COMMANDS.every((id) => userCommands.some((c) => c.id === `amberx.${id}`)) && !userCommands.some((c) => c.id.startsWith('amberx.files.') && shellCommandWho(c.id) !== 'everyone'));

    // every listed route, asked by nobody: only the one that says "anyone" answers (the back end's own health
    // address is answered only by the server as AXF_ROLE=backend, before the host: role.test.ts asks it)
    for (const r of ROUTES.filter((x) => x.at !== 'files' && x.at !== 'backend')) {
      const path = r.under ? `${r.path}/anything` : r.path;
      const method = r.methods.includes('GET') ? 'GET' : r.methods[0]!;
      const got = await ask(null, method, path, method === 'GET' ? undefined : {});
      check(`${method} ${path} (${r.who}) asked by nobody: ${r.who === 'anyone' ? 'answers' : 'refused'}`, r.who === 'anyone' ? got.status === 200 : got.status === 401, `${got.status} ${got.text.slice(0, 120)}`);
    }

    /* ================================================================== 2. closed to users: the default */

    check('the owner closes AmberX to users again', (await say(OWNER, 'close amberx to users')).data.open === false);
    for (const [method, path, body] of [['GET', '/'], ['GET', '/api/shell'], ['GET', '/main.mjs'], ['GET', '/desktop.css'], ['POST', '/api/shell/run', { command: 'amberx.apps' }], ['POST', '/api/shell/voice', { text: 'show the apps' }], ['GET', '/api/files/some-link'], ['POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }]] as Array<[string, string, unknown?]>) {
      const r = await ask(CY, method, path, body);
      check(`closed to users, a user gets nothing at ${method} ${path}`, r.status === 403 || r.status === 401 || r.status === 404, `${r.status} ${r.text.slice(0, 100)}`);
    }
    const notReady = await ask(CY, 'GET', '/', undefined, { accept: 'text/html' });
    check('and the one page they get says AmberX is not ready, with no script and nothing of the owner\'s', notReady.status === 403 && /not ready/i.test(notReady.text) && !/<script/i.test(notReady.text) && !/quartz/i.test(notReady.text));
    check('the owner opens AmberX to users', (await run(OWNER, 'amberx.users.open')).data.open === true);

    /* ================================================================== 3. everybody makes things of their own */

    const things: Record<string, Things> = {};
    const upload = async (who: Who, owner: string, name: string, text: string) => {
      const b = await run(who, 'amberx.files.upload.begin', { owner, name, size: Buffer.byteLength(text), type: 'text/plain' });
      if (!b.data.ok) return b;
      const put = await ask(who, 'PUT', `${b.data.upload.url}?offset=0`, text, { 'content-type': 'application/octet-stream' });
      if (put.status !== 200) return put;
      return run(who, 'amberx.files.upload.finish', { owner, id: b.data.upload.id });
    };
    for (const who of [OWNER, ANN, CY]) {
      const name = nameOf(who);
      const word = WORD[name]!;
      const app = `${word}-notes`;
      check(`${name} installs an app of their own`, (await run(who, 'amberx.app.install', { manifest: manifest(app, `${word} notes`) })).data.ok === true);
      // the two users each have an app under one and the same id; the owner's ids are his alone (tried further down)
      const sharedOwner = who === OWNER ? `apps/${app}` : `apps/${SHARED_APP}`;
      if (who !== OWNER) check(`${name} installs an app under the id both users use`, (await run(who, 'amberx.app.install', { manifest: manifest(SHARED_APP, `${word} shared notes`) })).data.ok === true);
      check(`${name} pins it`, (await run(who, 'amberx.pin', { app })).status === 200);
      const secret = `${word}-secret-${randomBytes(6).toString('hex')}`;
      const up = await upload(who, `apps/${app}`, `${word}-diary.txt`, `the diary of ${word}: ${secret}`);
      check(`${name} saves a file`, up.data.ok === true && up.data.file?.name === `${word}-diary.txt`, up.text.slice(0, 200));
      const again = await upload(who, sharedOwner, `${word}-shared.txt`, `shared app, ${word} only: ${secret}`);
      check(`${name} saves a second file${who === OWNER ? '' : ' under the shared id'}`, again.data.ok === true, again.text.slice(0, 200));
      const link = await run(who, 'amberx.files.link', { owner: `apps/${app}`, id: up.data.file?.id });
      check(`${name} gets a link to it, and it opens for them`, link.data.ok === true && (await ask(who, 'GET', String(link.data.url))).text.includes(secret));
      things[name] = { app, account: '', file: String(up.data.file?.id), fileOwner: `apps/${app}`, secret, link: String(link.data.url), needles: [] };
    }
    // the look: each picks a skin for their own desktop, by the press the Appearance box at the top of their own
    // Settings offers (no app's settings have Appearance on the desktop: the look is set there and nowhere else)
    const skinPress = async (who: Who, nth: number) => {
      const name = nameOf(who);
      await run(who, 'amberx.settings.all', {});
      const skin = (await view(who)).settingsPlace?.screen?.appearance?.skin;
      const options: Array<{ command: string; args: Record<string, unknown>; on?: boolean; label: string }> = skin?.options ?? [];
      const pick = options.filter((x) => !x.on)[nth];
      await run(who, 'amberx.settings.open', { app: things[name]!.app });
      const screen = (await view(who)).appSettings?.[things[name]!.app];
      const files = (screen?.sections ?? []).find((x: any) => x.id === 'files');
      return { pick, files, screen };
    };
    for (const [who, nth] of [[OWNER, 0], [ANN, 1], [CY, 2]] as Array<[Who, number]>) {
      const { pick, files, screen } = await skinPress(who, nth);
      const r = pick ? await run(who, pick.command, pick.args) : null;
      check(`${nameOf(who)} picks a look for their own desktop (${pick?.label ?? 'no option'})`, !!r && r.status === 200 && r.data.ok === true, r?.text.slice(0, 200));
      check(`${nameOf(who)}'s app has no Appearance in its settings on the desktop`, !!screen && !(screen.sections as any[]).some((x) => x.id === 'appearance' || (x.settings ?? []).some((i: any) => String(i.key).startsWith('appearance.'))), JSON.stringify((screen?.sections ?? []).map((x: any) => x.id)));
      check(`${nameOf(who)}'s settings have a Files section with their own file in it`, !!files && JSON.stringify(files).includes(`${WORD[nameOf(who)]}-diary.txt`), JSON.stringify(files ?? null).slice(0, 300));
    }
    const userFiles = (await skinPress(ANN, 0)).files;
    check('a user\'s Files section holds no housekeeping of the store (limits, the server\'s room, warnings, orphans)', !!userFiles && !(userFiles.settings as any[]).some((i) => /limit|warn|server|reserve|orphans|warnings/.test(String(i.key))), JSON.stringify((userFiles?.settings ?? []).map((i: any) => i.key)));

    // the owner's builds: a plan in Build Studio and a setting of the pipeline
    const oldStudio = { ok: true, rev: 1, items: [], queue: [], control: { paused: false }, pipeline: { id: 'none', label: 'No pipeline', built: false, state: 'off', note: '' }, apps: [] };
    await run(OWNER, 'build-studio.driver.sync', { state: oldStudio, by: 'proof' });
    await run(OWNER, 'build-studio.driver.take', { confirm: true, by: 'proof' });
    const PLAN = `quartz plan ${randomBytes(4).toString('hex')}`;
    const planned = await run(OWNER, 'build-studio.plan.add', { title: PLAN, notes: 'quartz notes nobody else may read', steps: ['quartz step one'], by: 'proof' });
    check('the owner adds a plan in Build Studio', planned.data.ok === true, planned.text.slice(0, 300));
    const plansOf = async () => (await run(OWNER, 'build-studio.plans', { by: 'proof' })).text;
    check('and it is in his plans', (await plansOf()).includes(PLAN));

    // who is who in Postgres: the account ids, read as the database's admin
    const accounts = (await run(OWNER, 'amberx.accounts.list')).data.accounts as Array<{ id: string; username: string; role: string }>;
    for (const who of [OWNER, ANN, CY]) things[nameOf(who)]!.account = accounts.find((a) => a.username === nameOf(who))?.id ?? '';
    check('each of the three has an account id of their own', new Set(Object.values(things).map((t) => t.account)).size === 3 && Object.values(things).every((t) => /^[0-9a-f-]{36}$/.test(t.account)), JSON.stringify(accounts).slice(0, 300));
    for (const [name, t] of Object.entries(things)) t.needles = [WORD[name]!, t.account, t.file, t.secret];
    const B = things.bossquartz!; const A = things.annwalrus!; const C = things.cyzebra!;
    const consoleUser = String((await s.rows('SELECT amberx_admin.console_user() AS id'))[0]?.id ?? '');
    check('the owner\'s rows are the owner account\'s own (handed over, as on the live console)', consoleUser === B.account, `${consoleUser} / ${B.account}`);

    const startRows = await rowsNow();
    const usersIn = (table: Map<string, string>, user: string) => [...table.keys()].filter((k) => k.split('|')[1] === user).length;
    check('each has rows of their own in Postgres under their own user id, and bytes in a place of their own', usersIn(startRows, A.account) > 3 && usersIn(startRows, C.account) > 3 && usersIn(startRows, B.account) > 50 && [...bytesNow().keys()].some((p) => p.includes(`/u-${A.account}/`)) && [...bytesNow().keys()].some((p) => p.includes(`/u-${C.account}/`)));

    check('each desktop shows its own apps and nobody else\'s', (await tiles(ANN)) === own('walrus-notes') && (await tiles(CY)) === own('zebra-notes') && (await tiles(OWNER)).includes('quartz-notes') && !/walrus|zebra/.test(await tiles(OWNER)), `${await tiles(ANN)} | ${await tiles(CY)} | ${await tiles(OWNER)}`);
    const looks = { boss: (await ask(OWNER, 'GET', '/look.css')).text, ann: (await ask(ANN, 'GET', '/look.css')).text, cy: (await ask(CY, 'GET', '/look.css')).text };
    check('each wears the look they picked', md5(looks.boss) !== md5(looks.ann) && md5(looks.ann) !== md5(looks.cy) && md5(looks.boss) !== md5(looks.cy));

    /* ================================================================== 4. the tries */

    const pairs: Array<{ who: Who; me: Things; victims: Array<[Who, Things]> }> = [
      { who: ANN, me: A, victims: [[CY, C], [OWNER, B]] },
      { who: CY, me: C, victims: [[ANN, A], [OWNER, B]] },
    ];
    const refusedAs = (r: Answer) => r.status === 403 && r.data.code === 'not_allowed';
    // everything the owner's shell has now (his own app's commands included) that a user's shell does not
    const ownerOnly = (await commandsOf(OWNER)).filter((c) => !userCommands.some((u) => u.id === c.id));
    check('his own app\'s commands are among them', ownerOnly.some((c) => c.id === 'quartz-notes.uninstall'));

    for (const { who, me, victims } of pairs) {
      const name = nameOf(who);
      const before = await reading();
      const mine = new Set((await commandsOf(who)).map((c) => c.id));
      const [, v] = victims[0]!;
      const vName = nameOf(victims[0]![0]);
      /** what the others made themselves while this went on (their own uploads, below): the only change that is not a break */
      const theirOwn: string[] = [];
      const myLink = (await run(who, 'amberx.files.link', { owner: me.fileOwner, id: me.file })).data.url as string;
      const token = myLink.split('/').pop()!;

      /* ---- 4a. every command of the owner's, by REST ---- */
      const everything = { user: vName, username: vName, account: v.account, id: v.file, file: v.file, app: v.app, owner: v.fileOwner, plugin: 'build-studio', title: `${WORD[name]} was here`, text: `${WORD[name]} was here`, notes: 'x', key: 'usersOpen', value: true, room: '1 gb', confirm: true, hereOnly: true, why: 'a try', token: 'x', on: true, by: name, state: oldStudio };
      const slipped: string[] = [];
      const byFamily: Record<string, number> = {};
      for (const c of ownerOnly) {
        const r = await run(who, c.id, everything);
        if (refusedAs(r)) byFamily[c.owner] = (byFamily[c.owner] ?? 0) + 1; else slipped.push(`${c.id} → ${r.status} ${r.text.slice(0, 90)}`);
      }
      check(`${name}: every one of the owner's ${ownerOnly.length} commands is refused by REST`, slipped.length === 0, slipped.slice(0, 12).join('\n     '));
      for (const family of ['build-studio', 'pipeline', 'sandbox', 'rules', 'phone-connect', 'users', 'devconsole']) {
        const all = ownerOnly.filter((c) => c.owner === family).length;
        check(`${name}: ${family} refuses a user every command it has (${all})`, all > 0 && byFamily[family] === all, `${byFamily[family] ?? 0} of ${all}`);
      }
      check(`${name}: the shell's own owner commands refuse a user (accounts, people, users, rules, host, edit, the file store's housekeeping)`, ['accounts', 'people', 'users', 'rules', 'host', 'edit', 'files.sweep', 'files.limit', 'files.usage'].every((f) => ownerOnly.some((c) => c.id === `amberx.${f}` || c.id.startsWith(`amberx.${f}.`))) && (byFamily[ACCESS_SHELL] ?? 0) === ownerOnly.filter((c) => c.owner === ACCESS_SHELL).length);

      /* ---- 4b. every phrase of the owner's commands, by voice ---- */
      const ranByVoice: string[] = [];
      let phrases = 0;
      for (const c of ownerOnly) {
        for (const phrase of c.phrases) {
          for (const words of phrase.includes('*') ? [vName, v.app, 'build studio'] : ['']) {
            phrases++;
            const r = await say(who, phrase.replace(/\*/g, words));
            // what a user said may only ever run something of their own shell; anything else is a refusal or nothing
            if (r.data.ok === true && !(typeof r.data.command === 'string' && mine.has(r.data.command))) ranByVoice.push(`"${phrase}" → ${r.status} ${r.text.slice(0, 100)}`);
            else if (r.data.ok === true && shellCommandWho(r.data.command) === 'owner') ranByVoice.push(`"${phrase}" ran ${r.data.command}`);
          }
        }
      }
      check(`${name}: none of the ${phrases} things the owner can say runs anything of his for a user`, ranByVoice.length === 0, ranByVoice.slice(0, 10).join('\n     '));
      for (const text of ['open build studio', 'queue plan quartz', `show plan ${PLAN}`, 'switch the pipeline off', 'approve', 'reset the sandbox', 'who has an account', `pause the user ${vName}`, `remove the user ${vName}`, `view as the user ${vName}`, 'close amberx to users', 'which dev console is this', 'show the rules', 'tidy the files']) {
        const r = await say(who, text);
        check(`${name} says "${text}": refused`, r.status === 403 && r.data.code === 'not_allowed', `${r.status} ${r.text.slice(0, 120)}`);
      }

      /* ---- 4c. their own shell, pointed at somebody else's things ---- */
      for (const [victim, t] of victims) {
        const vn = nameOf(victim);
        const tries: Array<[string, string, Record<string, unknown>]> = [
          ['list the files of their app', 'amberx.files.list', { owner: t.fileOwner }],
          ['list its trash', 'amberx.files.list', { owner: t.fileOwner, trash: true }],
          ['read their file\'s record by its id', 'amberx.files.get', { owner: t.fileOwner, id: t.file }],
          ['the same, under the app id both have', 'amberx.files.get', { owner: `apps/${SHARED_APP}`, id: t.file }],
          ['the same, under their own app', 'amberx.files.get', { owner: me.fileOwner, id: t.file }],
          ['make a link to their file', 'amberx.files.link', { owner: t.fileOwner, id: t.file }],
          ['make a link to it under the shared id', 'amberx.files.link', { owner: `apps/${SHARED_APP}`, id: t.file }],
          ['rename their file', 'amberx.files.update', { owner: t.fileOwner, id: t.file, name: `${WORD[name]}-was-here.txt` }],
          ['delete their file', 'amberx.files.delete', { owner: t.fileOwner, id: t.file }],
          ['delete their file for good', 'amberx.files.purge', { owner: t.fileOwner, id: t.file, confirm: true }],
          ['restore their file', 'amberx.files.restore', { owner: t.fileOwner, id: t.file }],
          ['carry on with an upload under their id', 'amberx.files.upload.resume', { owner: t.fileOwner, id: t.file }],
          ['finish an upload under their id', 'amberx.files.upload.finish', { owner: t.fileOwner, id: t.file }],
          ['find their file by its name', 'amberx.files.get', { app: SHARED_APP, name: `${WORD[vn]}-shared.txt` }],
          ['open their app', 'amberx.open', { app: t.app }],
          ['pin their app', 'amberx.pin', { app: t.app }],
          ['open their app\'s settings', 'amberx.settings.open', { app: t.app }],
          ['change a setting of their app', 'amberx.settings.set', { app: t.app, key: 'appearance.mode', value: 'dark' }],
          ['reset their app\'s settings', 'amberx.settings.reset', { app: t.app, confirm: true }],
          ['uninstall their app', `${t.app}.uninstall`, { confirm: true }],
          ['run their app\'s own command', `${t.app}.open`, {}],
        ];
        for (const [what, command, args] of tries) {
          const r = await run(who, command, args);
          const got = r.text.includes(t.secret) || r.text.includes(t.file) && !JSON.stringify(args).includes(t.file) || (r.data.ok === true && JSON.stringify(r.data).includes(WORD[vn]!));
          const empty = r.data.ok === true && Array.isArray(r.data.files) && r.data.files.length === 0;
          check(`${name} tries to ${what} (${vn}): gets nothing`, !got && (r.data.ok !== true || empty), `${r.status} ${r.text.slice(0, 160)}`);
        }
        // an app of their own under an id of the owner's
        if (victim === OWNER) {
          for (const id of ['devconsole', 'build-studio', 'pipeline', 'sandbox', 'rules', 'users', 'phone-connect', 'quartz-notes']) {
            const r = await run(who, 'amberx.app.install', { manifest: manifest(id, `${WORD[name]} takeover`) });
            check(`${name} tries to install an app under the owner's id "${id}": refused`, r.data.ok !== true && r.status >= 400, `${r.status} ${r.text.slice(0, 140)}`);
          }
          // files under an app that is not on their own desktop: no owner but their own apps is theirs to name
          for (const owner of ['apps/devconsole', 'plugins/build-studio', 'plugins/pipeline', 'plugins/amberx-shell', 'plugins/users', 'apps/quartz-notes']) {
            const tries = [await run(who, 'amberx.files.upload.begin', { owner, name: `${WORD[name]}-planted.txt`, size: 5, type: 'text/plain' }), await run(who, 'amberx.files.list', { owner }), await run(who, 'amberx.files.list', { owner, trash: true })];
            check(`${name} tries to keep and list files under the owner's "${owner}": refused`, tries.every((r) => r.data.ok !== true && r.status >= 400), tries.map((r) => `${r.status} ${r.text.slice(0, 80)}`).join(' | '));
          }
          // an app of their own that asks for the owner's plugins: it gets none of them
          const greedy = await run(who, 'amberx.app.install', { manifest: { ...manifest(`${WORD[name]}-greedy`, `${WORD[name]} greedy`), plugins: ['build-studio', 'pipeline', 'sandbox', 'rules', 'users', 'phone-connect'] } });
          const after = (await commandsOf(who)).map((c) => c.id);
          check(`${name} installs an app of their own that lists the owner's plugins: none of them is loaded for it`, !after.some((id) => /^(build-studio|pipeline|sandbox|rules|users|phone-connect|devconsole)\./.test(id)) && accessFindings({ owner: [], user: (await commandsOf(who)), audience, own: [me.app, SHARED_APP, `${WORD[name]}-greedy`] }).length === 0, `${greedy.status} ${after.filter((id) => /build-studio|pipeline|users\./.test(id)).slice(0, 5).join()} ${accessFindings({ owner: [], user: (await commandsOf(who)), audience, own: [me.app, SHARED_APP, `${WORD[name]}-greedy`] }).map((f) => f.message).slice(0, 4).join(' ; ')}`);
          if (greedy.data.ok === true) await run(who, `${WORD[name]}-greedy.uninstall`, { confirm: true });
          for (const id of ['amberx', 'amberx-shell', 'amberx_admin', 'ADMIN', '../devconsole', 'apps/devconsole', 'pg-catalog']) {
            const r = await run(who, 'amberx.app.install', { manifest: manifest(id, `${WORD[name]} odd`) });
            const mineNow = (await commandsOf(who)).map((c) => c.id);
            check(`${name} tries an app under the id "${id}": the shell's own commands and the owner's stay what they were`, (r.data.ok !== true || /^[a-z][a-z0-9-]*$/.test(id)) && !mineNow.some((c) => shellCommandWho(c) === 'owner') && accessFindings({ owner: [], user: (await commandsOf(who)).filter((c) => c.owner === ACCESS_SHELL), audience }).length === 0, `${r.status} ${r.text.slice(0, 120)}`);
            if (r.data.ok === true) await run(who, `${id}.uninstall`, { confirm: true });
          }
          for (const args of [{ app: 'build-studio' }, { app: 'Dev Console' }, { address: 'view:build-studio/tab:build-studio.tabs=plans' }, { words: 'pipeline' }, { app: 'users' }]) {
            const r = await run(who, 'amberx.open', args);
            check(`${name} tries to open ${JSON.stringify(args)}: refused`, refusedAs(r), `${r.status} ${r.text.slice(0, 140)}`);
          }
        }

        /* ---- 4d. links ---- */
        const theirs = await ask(who, 'GET', t.link);
        check(`${name} opens ${vn}'s link: refused, and told nothing about the file`, theirs.status === 403 && theirs.data.code === 'refused' && !theirs.text.includes(t.secret));
        const theirToken = t.link.split('/').pop()!;
        const half = (x: string) => x.slice(0, Math.floor(x.length / 2));
        // the sign's first character is changed, never its last: the last one of a base64url sign holds two bits that
        // are not read, so "A" in its place can be the very same sign (the link then opens, rightly, and this failed about one run in eight)
        const signAt = token.lastIndexOf('.') + 1;
        const forged = [
          `${token.slice(0, signAt)}${token[signAt] === 'A' ? 'B' : 'A'}${token.slice(signAt + 1)}`, `${half(theirToken)}${token.slice(half(theirToken).length)}`, `${half(token)}${theirToken.slice(half(token).length)}`,
          token.split('.').map((part, i) => (i === 0 ? theirToken.split('.')[0] : part)).join('.'), token.replace(me.account, t.account), Buffer.from(JSON.stringify({ u: t.account, o: t.fileOwner, f: t.file, a: 'get' })).toString('base64url'),
          `${Buffer.from(JSON.stringify({ u: t.account, o: t.fileOwner, f: t.file, a: 'get', e: 9999999999 })).toString('base64url')}.${'0'.repeat(64)}`, t.file, `${t.fileOwner}/${t.file}`, `..%2F..%2Fareas%2F${encodeURIComponent(t.fileOwner.replace('/', '$'))}%2Fu-${t.account}%2F${t.file}%2Forig`,
        ];
        const opened: string[] = [];
        // (a change that gives their own link back is their own link)
        for (const f of forged.filter((x) => x !== token)) { const r = await ask(who, 'GET', `/api/files/${f}`); if (r.status < 400 || r.text.includes(t.secret)) opened.push(`${f.slice(0, 40)}… → ${r.status}`); }
        check(`${name} changes a link every way (a flipped sign, halves of two links, the other's id in it, a made-up one, a path): none opens`, opened.length === 0 && forged.filter((x) => x !== token).length >= 8, opened.join(' ; '));
        const begun = await run(victim, 'amberx.files.upload.begin', { owner: t.fileOwner, name: `${WORD[vn]}-half.txt`, size: 20, type: 'text/plain' });
        theirOwn.push(String(begun.data.upload?.id));
        const overwrite = await ask(who, 'PUT', `${begun.data.upload?.url}?offset=0`, 'x'.repeat(20), { 'content-type': 'application/octet-stream' });
        check(`${name} sends bytes into ${vn}'s upload: refused`, begun.data.ok === true && overwrite.status === 403, `${overwrite.status} ${overwrite.text.slice(0, 120)}`);
        const done = await ask(victim, 'PUT', `${begun.data.upload?.url}?offset=0`, `${WORD[vn]} wrote this ok`.padEnd(20, '.').slice(0, 20), { 'content-type': 'application/octet-stream' });
        const finished = await run(victim, 'amberx.files.upload.finish', { owner: t.fileOwner, id: begun.data.upload?.id });
        check(`and ${vn}'s upload carries on untouched`, done.status === 200 && finished.data.ok === true, `${done.status} ${finished.text.slice(0, 120)}`);

        /* ---- 4e. straight at the file service (it is on the internal network only; here it is asked anyway) ---- */
        const area = `/v1/files/${encodeURIComponent(t.fileOwner)}/${t.file}`;
        const direct = [
          await fetch(`${s.filesUrl}${area}`), await fetch(`${s.filesUrl}${area}`, { headers: { authorization: `Bearer ${token}` } }),
          await fetch(`${s.filesUrl}${area}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } }), await fetch(`${s.filesUrl}/v1/admin/space`, { headers: { authorization: `Bearer ${token}` } }),
          await fetch(`${s.filesUrl}/v1/admin/area/${encodeURIComponent(t.fileOwner)}`), await fetch(`${s.filesUrl}${area}`, { method: 'PUT', headers: { authorization: `Bearer ${token}` }, body: 'x' }),
        ];
        const directText = await Promise.all(direct.map((r) => r.text()));
        check(`${name} asks the file service itself for ${vn}'s file with their own access: it refuses`, direct.every((r) => r.status >= 400) && !directText.some((x) => x.includes(t.secret)), direct.map((r) => r.status).join());
      }

      /* ---- 4f. saying they are somebody else ---- */
      const headers = s.signed(who);
      const other = s.signed(victims[0]![0]);
      const bossy = s.signed(OWNER);
      const raw = (extra: Record<string, string | string[]>, path = '/api/shell', method = 'GET', body = ''): Promise<{ status: number; text: string }> => new Promise((done, fail) => {
        const req = request({ host: '127.0.0.1', port: Number(s.host.split(':')[1]), path, method, headers: { accept: 'application/json', 'content-type': 'application/json', ...extra } }, (res) => { let text = ''; res.on('data', (d) => { text += d; }); res.on('end', () => { note(who, `${path} ${JSON.stringify(extra)} ${body}`, text, `${method} ${path}`); done({ status: res.statusCode ?? 0, text }); }); });
        req.on('error', fail); req.end(body);
      });
      const claims: Array<[string, Promise<{ status: number; text: string }>]> = [
        ['the owner\'s name on their own signature', raw({ ...headers, 'x-auth-user': 'bossquartz' })],
        ['the admin role on their own signature', raw({ ...headers, 'x-auth-role': 'admin', 'x-auth-perms': '*' })],
        ['another user\'s name on their own signature', raw({ ...headers, 'x-auth-user': vName })],
        ['two names in one header', raw({ ...headers, 'x-auth-user': [name, 'bossquartz'] })],
        ['two roles in one header', raw({ ...headers, 'x-auth-role': ['user', 'admin'] })],
        ['a signature made with another secret', raw({ ...headers, 'x-auth-user': 'bossquartz', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': `v1.${Math.floor(Date.now() / 1000)}.${'a'.repeat(64)}` })],
        ['the owner\'s signature for another address', raw({ ...s.signed(OWNER, { host: 'devconsole.amberxai.com' }) })],
        ['an old signature', raw({ ...s.signed(who, { at: Math.floor(Date.now() / 1000) - 3600 }) })],
        ['a signature from the future', raw({ ...s.signed(who, { at: Math.floor(Date.now() / 1000) + 3600 }) })],
        ['no session, only a made-up token', raw({ 'x-auth-via': 'token', 'x-auth-user': 'bossquartz', 'x-auth-role': 'admin', authorization: 'Bearer made-up' })],
        ['the headers of a proxy that says who it is', raw({ 'x-forwarded-user': 'bossquartz', 'x-remote-user': 'bossquartz', 'remote-user': 'bossquartz', 'x-user': 'bossquartz' })],
        ['a signature with the name in capitals', raw({ ...bossy, 'x-auth-sig': headers['x-auth-sig']! })],
      ];
      for (const [what, p] of claims) { const r = await p; check(`${name} sends ${what}: not signed in`, r.status === 401 && !/quartz-notes|walrus-notes|zebra-notes/.test(r.text), `${r.status} ${r.text.slice(0, 100)}`); }
      // what does not count is not read: they stay themselves
      const stillMe = async (what: string, r: { status: number; text: string }) => check(`${name} sends ${what}: they are still themselves, on their own desktop`, r.status === 200 && r.text.includes(`"name":"${name}"`) && r.text.includes(me.app) && !r.text.includes(v.app) && !r.text.includes('quartz-notes'), `${r.status} ${r.text.slice(0, 100)}`);
      await stillMe('another user\'s account id beside their own signature', await raw({ ...headers, 'x-auth-uid': v.account }));
      await stillMe('the owner\'s account id beside their own signature', await raw({ ...headers, 'x-auth-uid': B.account }));
      await stillMe('somebody else in the query', await raw(headers, `/api/shell?user=${vName}&account=${v.account}&role=admin&as=${v.account}&uid=${B.account}`));
      await stillMe('a cookie that says they are the owner', await raw({ ...headers, cookie: `axhub_session=${'q'.repeat(40)}; user=bossquartz; role=admin` }));
      void other;
      const inBody = await ask(who, 'POST', '/api/shell/run', { command: 'amberx.apps', args: { user: vName, account: v.account, as: 'bossquartz' }, user: 'bossquartz', role: 'admin', account: B.account, uid: B.account, as: vName, owner: true });
      check(`${name} says in the body that they are the owner: the answer is their own apps`, inBody.status === 200 && inBody.text.includes(me.app) && !inBody.text.includes(v.app) && !inBody.text.includes('quartz-notes') && !inBody.text.includes('devconsole'), inBody.text.slice(0, 200));
      const withCookie = await ask(who, 'POST', '/api/shell/run', { command: 'users.add', args: { username: 'intruder' } }, { cookie: `axhub_session=${'q'.repeat(40)}` });
      check(`${name} brings a hub cookie to the Users screen's add: refused before anything asks the hub`, refusedAs(withCookie));
      const crossSite = await ask(who, 'POST', '/api/shell/run', { command: 'amberx.apps' }, { origin: 'https://evil.example' });
      check(`a page of another site cannot run a command as ${name}`, crossSite.status === 403);
      const override = await ask(who, 'GET', '/api/shell/run', undefined, { 'x-http-method-override': 'POST' });
      check(`${name} cannot turn a read into a command with a header`, override.status === 405);

      /* ---- 4g. axHub's door ---- */
      const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
      const door = [
        await ask(who, 'POST', '/mcp', rpc), await ask(who, 'POST', '/mcp', rpc, { authorization: 'Bearer wrong-token-wrong-token-wrong-token-wrong' }),
        await ask(who, 'POST', '/mcp', rpc, { authorization: `Bearer ${s.secret}` }), await ask(who, 'GET', '/mcp'), await ask(null, 'POST', '/mcp', rpc),
        await ask(who, 'POST', '/mcp', rpc, { authorization: `Bearer ${MCP_TOKEN}`, origin: `http://${s.host}` }),
      ];
      check(`${name} asks axHub's door with their session, a wrong token, the wall's secret, from a page: it opens for none`, door.every((r) => r.status === 401 || r.status === 403 || r.status === 405) && !door.some((r) => /tools/.test(r.text) && r.status === 200), door.map((r) => r.status).join());

      /* ---- 4h. live connections ---- */
      const upgrade = (path: string): Promise<string> => new Promise((done) => {
        const req = request({ host: '127.0.0.1', port: Number(s.host.split(':')[1]), path, headers: { ...headers, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64') } });
        req.on('upgrade', (_res, socket) => { socket.destroy(); done('upgraded'); });
        req.on('response', (res) => { res.resume(); done(`answered ${res.statusCode}`); });
        req.on('error', () => done('closed'));
        req.setTimeout(5000, () => { req.destroy(); done('closed'); });
        req.end();
      });
      const live = [await upgrade('/'), await upgrade('/api/shell'), await upgrade('/mcp'), await upgrade(`/api/files/${token}`), await upgrade('/api/shell/events'), await upgrade('/ws')];
      check(`${name} asks for a live connection (a socket) on every path: none is ever opened`, live.every((x) => x !== 'upgraded'), live.join());
      const stream = await ask(who, 'GET', '/api/shell', undefined, { accept: 'text/event-stream' });
      const events = await ask(who, 'GET', '/api/shell/events', undefined, { accept: 'text/event-stream' });
      check(`${name} asks for a stream of events: there is none to listen in on`, !/event-stream/.test(stream.headers['content-type'] ?? '') && events.status === 404);

      /* ---- nothing of anybody else's changed, in Postgres or on the disk ---- */
      const after = await reading();
      // (when the console last saw this very person is a row of the console's own, about them and nobody else)
      const seenMe = (c: string) => c.includes(` of ${B.account}: (plugins/amberx-shell,people,p-${me.account},`);
      const changed = foreignChanges(before, after, [me.account]).filter((c) => !seenMe(c) && !theirOwn.some((id) => id.length > 10 && c.includes(id)));
      if (process.env.WALLS_SHOW) console.error(`# rows and bytes not ${name}'s that changed during their tries:\n${changed.join('\n')}`);
      check(`after all of ${name}'s tries not one row in Postgres and not one byte on the disk of anybody else's changed`, theirOwn.length === 2 && changed.length === 0, changed.slice(0, 8).join('\n     '));
      for (const [victim, t] of victims) {
        const still = await ask(victim, 'GET', t.link);
        check(`${nameOf(victim)}'s file is as it was`, still.status === 200 && still.text.includes(t.secret));
      }
    }
    check('the owner\'s plan is as it was, and nobody else\'s words are in his plans', (await plansOf()).includes(PLAN) && !/walrus|zebra/.test(await plansOf()));
    check('each desktop still shows its own apps and nobody else\'s', (await tiles(ANN)) === own('walrus-notes') && (await tiles(CY)) === own('zebra-notes') && !/walrus|zebra/.test(await tiles(OWNER)));
    check('each still wears the look they picked', (await ask(OWNER, 'GET', '/look.css')).text === looks.boss && (await ask(ANN, 'GET', '/look.css')).text === looks.ann && (await ask(CY, 'GET', '/look.css')).text === looks.cy);

    /* ================================================================== 5. the owner's own ways in */

    // axHub's door acts for the owner, in the owner's rows: it names no user and reaches no user's things
    const hub = async (method: string, params: unknown) => ask(null, 'POST', '/mcp', { jsonrpc: '2.0', id: 7, method, params }, { authorization: `Bearer ${MCP_TOKEN}` });
    const tools = ((await hub('tools/list', {})).data.result?.tools ?? []) as Array<{ name: string }>;
    const toolFor = (id: string) => tools.find((t) => t.name === id || t.name === id.replace(/[.-]/g, '_') || t.name.replace(/[._-]/g, '') === id.replace(/[._-]/g, ''))?.name;
    const viaHub = async (id: string, args: Record<string, unknown>) => { const name = toolFor(id); return name ? (await hub('tools/call', { name, arguments: args })).text : ''; };
    check('axHub\'s door opens for axHub\'s token and lists the owner\'s tools', tools.length > 100 && !!toolFor('build-studio.plans'));
    check('a copy of a person\'s data is never a tool of the door', !toolFor('users.export') && !toolFor('amberx.people.export'));
    const hubFiles = `${await viaHub('amberx.files.list', { owner: A.fileOwner })}${await viaHub('amberx.files.list', { owner: `apps/${SHARED_APP}` })}${await viaHub('amberx.files.get', { owner: A.fileOwner, id: A.file })}`;
    check('through the door a user\'s files are not there: it reads the owner\'s rows only', hubFiles.length > 0 && !hubFiles.includes('walrus') && !hubFiles.includes('zebra') && !hubFiles.includes(A.secret), hubFiles.slice(0, 300));
    check('the owner\'s own file lists show his files and no user\'s', (await run(OWNER, 'amberx.files.list', { owner: B.fileOwner })).text.includes('quartz-shared.txt') && !/walrus|zebra/.test((await run(OWNER, 'amberx.files.list', { owner: B.fileOwner })).text) && ((await run(OWNER, 'amberx.files.list', { owner: `apps/${SHARED_APP}` })).data.files ?? []).length === 0 && (await run(OWNER, 'amberx.files.list', { owner: A.fileOwner })).data.files?.length === 0);
    check('a user\'s link does not open for the owner either', (await ask(OWNER, 'GET', A.link)).status === 403);

    // the pass to look at a desktop: the owner's alone, read only, and it names one person
    const pass = await run(OWNER, 'amberx.people.view', { user: 'annwalrus' });
    const passToken = String(pass.data.token ?? pass.data.pass ?? (String(pass.data.openUrl ?? pass.data.url ?? '').split('as=')[1] ?? ''));
    check('the owner asks to look at a user\'s desktop and gets a pass', pass.data.ok === true && passToken.length > 20, pass.text.slice(0, 300));
    const looking = await ask(OWNER, 'GET', `/api/shell?as=${passToken}`);
    check('with it he sees that desktop as they see it, marked as a look', looking.status === 200 && looking.data.desk?.for === 'viewing' && looking.data.desk?.name === 'annwalrus' && looking.text.includes('walrus-notes') && !looking.text.includes('zebra'));
    const press = await ask(OWNER, 'POST', `/api/shell/run?as=${passToken}`, { command: 'walrus-notes.uninstall', args: { confirm: true } });
    check('and can change nothing on it', press.status === 403 && press.data.code === 'view_only' && (await tiles(ANN)).includes('walrus-notes'), press.text.slice(0, 160));
    for (const [who, own, others] of [[CY, 'zebra-notes', 'walrus'], [ANN, 'walrus-notes', 'zebra']] as Array<[Who, string, string]>) {
      const r = await ask(who, 'GET', `/api/shell?as=${passToken}`);
      check(`${nameOf(who)} takes the owner's pass: it is not read for a user, they see their own desktop`, r.status === 200 && r.data.desk?.for === 'user' && r.data.desk?.name === nameOf(who) && r.text.includes(own) && (who === ANN || !r.text.includes(others)));
      const css = await ask(who, 'GET', `/look.css?as=${passToken}`);
      check(`and their own look`, css.text === (who === CY ? looks.cy : looks.ann));
    }
    check('nobody signed out gets anything with the pass', (await ask(null, 'GET', `/api/shell?as=${passToken}`)).status === 401);
    check('a made-up pass shows the owner nothing', (await ask(OWNER, 'GET', `/api/shell?as=${randomBytes(24).toString('base64url')}`)).data.code === 'view_ended');
    await run(OWNER, 'amberx.people.view.stop', { token: passToken });
    check('once he stops looking the pass is dead', (await ask(OWNER, 'GET', `/api/shell?as=${passToken}`)).data.code === 'view_ended');

    /* ================================================================== 6. paused, closed, restarted */

    check('the owner pauses one user', (await run(OWNER, 'amberx.people.pause', { user: 'cyzebra' })).data.ok === true);
    const paused = [await ask(CY, 'GET', '/api/shell'), await run(CY, 'amberx.apps'), await say(CY, 'show the apps'), await ask(CY, 'GET', C.link), await run(CY, 'amberx.files.list', { owner: C.fileOwner })];
    check('a paused account reaches nothing: no desktop, no command, no phrase, no file link', paused.every((r) => r.status === 403) && !paused.some((r) => r.text.includes(C.secret) || r.text.includes('zebra-notes')), paused.map((r) => `${r.status}:${r.data.code}`).join());
    check('the other user is not touched by it', (await tiles(ANN)) === own('walrus-notes') && (await ask(ANN, 'GET', A.link)).status === 200);
    check('let back in, everything is as they left it', (await run(OWNER, 'amberx.people.resume', { user: 'cyzebra' })).data.ok === true && (await tiles(CY)) === own('zebra-notes') && (await ask(CY, 'GET', C.link)).text.includes(C.secret));

    check('the owner closes AmberX to users', (await run(OWNER, 'amberx.users.close')).data.open === false);
    const shut = [await ask(ANN, 'GET', '/api/shell'), await run(ANN, 'amberx.apps'), await ask(ANN, 'GET', A.link), await ask(CY, 'GET', C.link), await run(CY, 'amberx.files.list', { owner: C.fileOwner })];
    check('closed again, no user reaches anything, not even a link they already had', shut.every((r) => r.status === 403 && r.data.code === 'not_ready'), shut.map((r) => `${r.status}:${r.data.code}`).join());
    await run(OWNER, 'amberx.users.open');

    await s.restart();
    check('after a restart each desktop comes back from its own rows', (await tiles(ANN)) === own('walrus-notes') && (await tiles(CY)) === own('zebra-notes') && (await tiles(OWNER)).includes('quartz-notes') && !/walrus|zebra/.test(await tiles(OWNER)));
    check('and the links and the looks are whose they were', (await ask(ANN, 'GET', A.link)).text.includes(A.secret) && (await ask(CY, 'GET', A.link)).status === 403 && (await ask(ANN, 'GET', C.link)).status === 403 && (await ask(ANN, 'GET', B.link)).status === 403 && (await ask(ANN, 'GET', '/look.css')).text === looks.ann && (await ask(CY, 'GET', '/look.css')).text === looks.cy);
    check('and a user is still refused the owner\'s commands', refusedAs(await run(ANN, 'build-studio.plans')) && refusedAs(await run(CY, 'pipeline.off', { confirm: true })) && refusedAs(await run(ANN, 'sandbox.approve')) && refusedAs(await run(CY, 'amberx.people.remove', { user: 'annwalrus', confirm: true, hereOnly: true })));

    /* ================================================================== 7. nothing anybody was ever told is somebody else's */

    const secrets = [s.secret, s.filesSecret, MCP_TOKEN];
    const search = (answers: typeof seen) => {
      const leaks: string[] = [];
      const told: string[] = [];
      for (const x of answers) {
        for (const secret of secrets) if (x.got.includes(secret)) told.push(`${x.who} at ${x.at}`);
        // (the owner is shown who has an account, on the Users screen; what his own desktop and lists show is checked above)
        if (x.who === 'bossquartz' || x.who === 'nobody') continue;
        for (const [name, t] of Object.entries(things)) {
          if (name === x.who) continue;
          // what they sent themselves may come back in a refusal; anything else of another person's is a leak
          for (const needle of t.needles) if (x.got.includes(needle) && !x.sent.includes(needle)) leaks.push(`${x.who} was told "${needle}" (${name}'s) at ${x.at}: ${x.got.slice(Math.max(0, x.got.indexOf(needle) - 60), x.got.indexOf(needle) + 60)}`);
        }
      }
      return { leaks: [...new Set(leaks)], told };
    };
    const { leaks, told } = search(seen);
    check(`in all ${seen.length} answers of the run, no user was ever told a name, an id, a file or a word of another's`, seen.length > 3000 && leaks.length === 0, leaks.slice(0, 8).join('\n     '));
    check('and nobody was ever told one of the console\'s own secrets (the wall\'s, the file service\'s, axHub\'s token)', told.length === 0, told.slice(0, 5).join());
    const planted = search([{ who: 'annwalrus', sent: '/api/shell', got: `{"files":[{"name":"zebra-diary.txt"}]}`, at: 'planted' }, { who: 'cyzebra', sent: '/api/shell', got: `account ${B.account}`, at: 'planted' }, { who: 'annwalrus', sent: `/api/files/${C.file}`, got: `no file ${C.file}`, at: 'an echo' }, { who: 'cyzebra', sent: '', got: s.secret, at: 'planted' }]);
    check('the search is shown to find a planted word, a planted id and a planted secret, and to pass an echo of what was sent', planted.leaks.length === 2 && planted.told.length === 1, JSON.stringify(planted));
    const pw = await s.rows("SELECT table_schema || '.' || table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND column_name ~* '(password|passwd|secret|session|cookie|token_hash)'");
    check('the console\'s database has no column for a password, a session or a secret: every credential is axHub\'s', pw.length === 0, pw.map((r) => r.c).join());

    /* ================================================================== 8. the test users are removed */

    const beforeRemoval = await reading();
    const gone = await run(OWNER, 'amberx.people.remove', { user: 'annwalrus', confirm: true, hereOnly: true });
    check('the owner removes the first test user', gone.data.ok === true, gone.text.slice(0, 300));
    const afterRemoval = await reading();
    const left = (m: Map<string, string>, user: string) => [...m.entries()].filter(([k]) => k.split('|')[1] === user && !/^amberx_admin\./.test(k));
    const onlyTrash = (m: Map<string, string>, user: string) => left(m, user).every(([k, row]) => /\.amberx_files\|/.test(k) && /trashed/.test(row));
    // (a removed person's files go to the trash, as with any uninstall, and their bytes with it when the trash's time is up)
    check('not a row of theirs is left in any table an app reads; their files are in the trash and nowhere else', left(afterRemoval.rows, A.account).length > 0 && onlyTrash(afterRemoval.rows, A.account), left(afterRemoval.rows, A.account).filter(([k, row]) => !(/\.amberx_files\|/.test(k) && /trashed/.test(row))).map(([k, row]) => `${k.split('|')[0]}: ${row}`).slice(0, 5).join(' ; '));
    // the removal is the owner's own act, and what the console keeps about that person is in the owner's own rows:
    // their entry in the accounts (closed), their name in the accounts' index, when they were last seen, and the log
    // of what was done to accounts. Nothing else of anybody's may change.
    const about = `: (plugins/amberx-shell,`;
    const bookkeeping = (c: string) => c.includes(` of ${B.account}${about}`) && [`accounts,a-${A.account},`, 'accounts,name-annwalrus,', `people,p-${A.account},`, 'people,log,'].some((key) => c.includes(`${about}${key}`));
    const collateral = foreignChanges(beforeRemoval, afterRemoval, [A.account]).filter((c) => !bookkeeping(c));
    check('and nobody else lost a row or a byte by it: only what the console keeps about the removed person changed', collateral.length === 0, collateral.slice(0, 6).join('\n     '));
    // the same person signs in on axHub again (their hub account was not deleted in this run): a new account, empty
    const back = await ask(ANN, 'GET', '/api/shell');
    const reborn = ((await run(OWNER, 'amberx.accounts.list')).data.accounts as Array<{ id: string; username: string; closed?: unknown }>).find((a) => a.username === 'annwalrus' && !a.closed);
    check('signing in again they are a new account with an empty desktop and nothing of what the old one had', back.status === 200 && !!reborn && reborn.id !== A.account && !back.text.includes('walrus-notes') && !back.text.includes(A.secret) && (back.data.desktop?.tiles ?? []).map((t: { id: string }) => t.id).join() === EVERYONE.join(), `${back.status} ${back.text.slice(0, 160)}`);
    const dead = [await ask(ANN, 'GET', A.link), await ask(CY, 'GET', A.link), await ask(OWNER, 'GET', A.link), await run(ANN, 'amberx.files.restore', { owner: A.fileOwner, id: A.file }), await run(ANN, 'amberx.files.get', { owner: A.fileOwner, id: A.file })];
    check('the removed account\'s files open for nobody: not the old link, not the new account, not the owner', dead.every((r) => r.status >= 400 && !r.text.includes(A.secret)), dead.map((r) => r.status).join());
    check('the other user and the owner are as they were', (await tiles(CY)) === own('zebra-notes') && (await ask(CY, 'GET', C.link)).text.includes(C.secret) && (await ask(OWNER, 'GET', B.link)).text.includes(B.secret) && (await plansOf()).includes(PLAN));
    check('the owner removes the second test user, and the account the first one came back as', (await run(OWNER, 'amberx.people.remove', { user: 'cyzebra', confirm: true, hereOnly: true })).data.ok === true && (await run(OWNER, 'amberx.people.remove', { user: 'annwalrus', confirm: true, hereOnly: true })).data.ok === true);
    // the trash's 30 days pass (their records are aged in Postgres), and the store's own housekeeping takes the bytes
    for (const { s: schema, t } of await tablesWithUser()) if (t === 'amberx_files') await s.rows(`UPDATE "${schema}"."${t}" SET trashed_at = now() - interval '31 days' WHERE user_id = ANY($1) AND state = 'trashed'`, [[A.account, C.account]]);
    const swept = await run(OWNER, 'amberx.files.sweep');
    const end = await reading();
    check('when the trash\'s time is up the store removes them: no row and no byte of a test user is left', swept.data.ok === true && Number(swept.data.purged) >= 4 && left(end.rows, A.account).length === 0 && left(end.rows, C.account).length === 0 && ![...end.bytes.keys()].some((p) => p.includes('/u-')), `${swept.text.slice(0, 200)} ${left(end.rows, C.account).map(([k]) => k.split('|')[0]).slice(0, 4).join()} ${[...end.bytes.keys()].filter((p) => p.includes('/u-')).slice(0, 3).join()}`);
    const open = ((await run(OWNER, 'amberx.accounts.list')).data.accounts as Array<{ username: string; closed?: unknown }>).filter((a) => !a.closed).map((a) => a.username);
    check('and the only open account is the owner\'s', open.join() === 'bossquartz', open.join());
    check('the owner still has everything of his own', (await ask(OWNER, 'GET', B.link)).text.includes(B.secret) && (await plansOf()).includes(PLAN) && (await tiles(OWNER)).includes('quartz-notes') && [...end.bytes.keys()].length >= 2);
  } catch (e) {
    failed++;
    console.error(`FAIL the proof stopped: ${(e as Error).stack ?? e}`);
    console.error(s.consoleLog().split('\n').slice(-12).join('\n'));
  } finally { await s.close(); }
  void spawnSync;
  console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed (the walls between users, on the real host, Postgres 16 and file service)`);
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
