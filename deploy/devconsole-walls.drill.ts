/**
 * The live run of the walls between users: a test user in a real browser, at a phone's width and a computer's, on
 * the real console behind a real axHub sign-in.
 *
 *   npx -y tsx deploy/devconsole-walls.drill.ts [--shots <folder>] [--keep]
 *
 * What stands (all of it thrown away afterwards; nothing of the live console, the sandbox or the live hub is touched):
 *   - the console of this checkout as its own process on a fresh Postgres 16 handed to the owner account, with the
 *     real file service (`apps/devconsole/server/walls-stage.ts`)
 *   - axHub itself: a second container started from the image the live hub runs, with an empty data folder of its
 *     own and its own secrets. Its sign-in page, its first-password page, its sessions, its users API and its
 *     forward-auth answer are the real ones
 *   - a small proxy where Traefik stands: HTTPS on loopback for `hub.walls.localhost` and `console.walls.localhost`
 *     (a certificate made for this run), asking the hub before every request to the console and passing its signed
 *     answer on, the way the live proxy does
 *
 * What is done, each step in a real browser (Chromium), with a picture:
 *   1. the owner signs in on the hub, opens AmberX to users and adds two test users on the Users screen; each
 *      temporary password is read off the screen, once
 *   2. test user one (a phone's width) signs in with the temporary password, has to pick a new one, lands on an empty
 *      desktop, installs an app, pins it, picks a look, uploads a file through the Files section of its settings and
 *      runs a command by voice
 *   3. signs out on the hub and in again with the new password: everything is as they left it; the temporary
 *      password no longer works
 *   4. test user two (a computer's width) signs in the same way: an empty desktop, none of user one's apps, files or
 *      look, and user one's file link refused; installs the app the owner shared by a tap: their own copy, empty
 *   5. the owner: none of it on his desktop or in his files; the Users screen lists both
 *   6. the owner removes both test users on the Users screen; the hub no longer knows them and they cannot sign in
 *
 * Exit code 0 only when every check passed. Not in CI (it needs the hub's image and a browser): it is the run the
 * step's report shows, and can be run again on the VPS at any time.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REPO, freePort, stage } from '../apps/devconsole/server/walls-stage';

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const SHOTS = resolve(flag('--shots') ?? join(tmpdir(), 'axf-walls-shots'));
const KEEP = args.includes('--keep');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (line: string) => console.log(`# ${line}`);

let passed = 0;
let failed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; console.log(`ok   ${name}`); return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${String(detail).slice(0, 600)}` : ''}`);
}

const HUB_HOST = 'hub.walls.localhost';
const CONSOLE_HOST = 'console.walls.localhost';
const PHONE = { width: 412, height: 915 };
const DESK = { width: 1440, height: 900 };

/** The image the live hub runs: the scratch hub is started from the same one. */
function hubImage(): string {
  const named = (process.env.AXHUB_IMAGE ?? '').trim();
  if (named) return named;
  const ps = spawnSync('docker', ['ps', '--format', '{{.ID}}'], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean);
  for (const id of ps) {
    const info = spawnSync('docker', ['inspect', '--format', '{{.Config.Image}}|{{json .Config.Cmd}}|{{range .Config.Env}}{{println .}}{{end}}', id], { encoding: 'utf8' }).stdout;
    // the hub itself (not another person's hub): its command, and the public address of the live one
    if (/packages\/server\/dist\/main\.js/.test(info) && /AXHUB_PUBLIC_URL=https:\/\/axhub\.amberxai\.com/.test(info)) return info.split('|')[0]!;
  }
  throw new Error('the live hub\'s image was not found on this machine (set AXHUB_IMAGE to an axHub image)');
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'axf-walls-drill-'));
  const closers: Array<() => unknown> = [];
  const close = async () => { for (const c of closers.reverse()) { try { await c(); } catch { /* the rest is still closed */ } } if (!KEEP) rmSync(tmp, { recursive: true, force: true }); };
  try {
    /* ---------------- a certificate for this run ---------------- */
    const key = join(tmp, 'key.pem'); const cert = join(tmp, 'cert.pem');
    const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', key, '-out', cert, '-subj', '/CN=walls.localhost', '-addext', `subjectAltName=DNS:${HUB_HOST},DNS:${CONSOLE_HOST}`, '-addext', 'basicConstraints=critical,CA:TRUE'], { encoding: 'utf8' });
    if (made.status !== 0) throw new Error(`no certificate could be made: ${made.stderr.trim().split('\n').pop()}`);

    /* ---------------- the console, and the hub in front of it ---------------- */
    const port = await freePort();
    const hubUrl = `https://${HUB_HOST}:${port}`;
    const consoleUrl = `https://${CONSOLE_HOST}:${port}`;
    const s = await stage({ log, keep: KEEP, env: { AMBERX_HUB_URL: hubUrl, NODE_EXTRA_CA_CERTS: cert } });
    closers.push(() => s.close());
    const consolePort = Number(s.host.split(':')[1]);

    const hubPort = await freePort();
    const hubName = `amberx-walls-hub-${randomBytes(4).toString('hex')}`;
    const adminPassword = randomBytes(12).toString('base64url');
    const image = hubImage();
    const hubUp = spawnSync('docker', ['run', '-d', '--rm', '--name', hubName, '-p', `127.0.0.1:${hubPort}:8080`,
      '-e', 'PORT=8080', '-e', 'HOST=0.0.0.0', '-e', 'NODE_ENV=production', '-e', 'AXHUB_DATA_DIR=/tmp/hub-data', '-e', 'AXHUB_PROJECTS_ROOT=/tmp/hub-projects',
      '-e', `AXHUB_PUBLIC_URL=${hubUrl}`, '-e', 'AXHUB_COOKIE_DOMAIN=walls.localhost', '-e', `AXHUB_WALL_SECRET=${s.secret}`, '-e', `AXHUB_ADMIN_PASSWORD=${adminPassword}`,
      '-e', `AXHUB_MCP_TOKEN=${randomBytes(24).toString('hex')}`, '-e', `AXHUB_VAULT_KEY=${randomBytes(32).toString('base64')}`, image], { encoding: 'utf8' });
    if (hubUp.status !== 0) throw new Error(`the scratch hub could not be started: ${hubUp.stderr.trim().split('\n').pop()}`);
    closers.push(() => { spawnSync('docker', ['rm', '-f', hubName], { encoding: 'utf8' }); });
    for (let i = 0; ; i++) {
      try { if ((await fetch(`http://127.0.0.1:${hubPort}/auth/login`, { signal: AbortSignal.timeout(2000) })).status === 200) break; } catch { /* not up yet */ }
      if (i > 120) throw new Error('the scratch hub did not answer in a minute');
      await sleep(500);
    }
    log(`axHub itself is up as a scratch copy (${image.split(':')[0]!.slice(0, 12)}…, its own empty data), signing with the console's wall secret`);

    /* ---------------- the proxy, where Traefik stands ---------------- */
    const pass = (to: number, req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, headers: Record<string, string | string[] | undefined>) => {
      const up = httpRequest({ host: '127.0.0.1', port: to, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
      up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.pipe(up);
    };
    const handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
      const host = String(req.headers.host ?? '').toLowerCase();
      const forwarded = { 'x-forwarded-proto': 'https', 'x-forwarded-host': host, 'x-forwarded-for': '127.0.0.1' };
      // nothing a browser sends may say who it is: only the hub's answer does
      const clean: Record<string, string | string[] | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) if (!k.toLowerCase().startsWith('x-auth-') && !k.toLowerCase().startsWith('x-forwarded-')) clean[k] = v;
      if (host.startsWith(`${HUB_HOST}:`)) { pass(hubPort, req, res, { ...clean, ...forwarded }); return; }
      if (!host.startsWith(`${CONSOLE_HOST}:`)) { res.writeHead(421); res.end(); return; }
      // forward auth: the hub is asked first, at the address the console's installer gives Traefik (`user_paths=/`: every
      // signed-in account may reach the console, which then decides per person); its answer is passed on, or sent back
      // as it is (the way to the sign-in page)
      const ask = httpRequest({ host: '127.0.0.1', port: hubPort, path: '/auth/verify?user_paths=/', method: 'GET', headers: { ...forwarded, 'x-forwarded-uri': req.url ?? '/', 'x-forwarded-method': req.method ?? 'GET', host: `${HUB_HOST}:${port}`, ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}), ...(req.headers.accept ? { accept: req.headers.accept } : {}), ...(req.headers['user-agent'] ? { 'user-agent': req.headers['user-agent'] } : {}) } }, (a) => {
        if ((a.statusCode ?? 500) >= 200 && (a.statusCode ?? 500) < 300) {
          a.resume();
          const auth: Record<string, string | string[] | undefined> = {};
          for (const [k, v] of Object.entries(a.headers)) if (k.toLowerCase().startsWith('x-auth-')) auth[k] = v;
          pass(consolePort, req, res, { ...clean, ...auth });
          return;
        }
        req.resume();
        res.writeHead(a.statusCode ?? 502, a.headers); a.pipe(res);
      });
      ask.on('error', () => { res.writeHead(502); res.end(); });
      ask.end();
    };
    const tls = { key: readFileSync(key), cert: readFileSync(cert) };
    for (const address of ['127.0.0.1', '::1']) {
      const server = createTlsServer(tls, handler);
      await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, address, () => done()); });
      closers.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r(undefined)); }));
    }
    log(`the proxy is up where Traefik stands: ${hubUrl} and ${consoleUrl} (loopback only)`);

    /* ---------------- a real browser ---------------- */
    let chromium: any = null;
    for (const pkg of [process.env.PLAYWRIGHT_PKG, join(REPO, 'apps/devconsole/node_modules/playwright'), join(REPO, 'node_modules/playwright'), '/root/expense-tracker/node_modules/playwright'].filter(Boolean) as string[]) {
      try { chromium = createRequire(join(pkg, 'package.json'))('playwright').chromium; break; } catch { /* the next place */ }
    }
    if (!chromium) throw new Error('no browser to drive (Playwright was not found; set PLAYWRIGHT_PKG)');
    const browser = await chromium.launch();
    closers.push(() => browser.close());
    const person = async (size: { width: number; height: number }, phone = false) => {
      const context = await browser.newContext({ viewport: size, ignoreHTTPSErrors: true, ...(phone ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      return { context, page, errors };
    };
    let n = 0;
    const shot = async (page: any, name: string) => { const file = join(SHOTS, `${String(++n).padStart(2, '0')}-${name}.jpg`); await page.screenshot({ path: file, type: 'jpeg', quality: 80 }); return file; };

    await run({ s, browser, person, shot, hubUrl, consoleUrl, adminPassword, hubPort, tmp });
  } catch (e) {
    failed++;
    console.error(`FAIL the live run stopped: ${(e as Error).stack ?? e}`);
  } finally { await close(); }
  console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed (the live run of the walls between users; pictures in ${SHOTS})`);
  process.exit(failed ? 1 : 0);
}

/** Open an address; a browser that says the network changed under it (containers come and go on this machine) tries again. */
async function go(page: any, url: string) {
  for (let i = 0; ; i++) {
    try { await page.goto(url, { waitUntil: 'load' }); return; } catch (e) { if (i >= 5 || !/ERR_NETWORK_CHANGED|ERR_CONNECTION_RESET|ERR_ABORTED/.test(String((e as Error).message))) throw e; await sleep(700); }
  }
}

interface Run {
  s: Awaited<ReturnType<typeof stage>>;
  browser: any;
  person(size: { width: number; height: number }, phone?: boolean): Promise<{ context: any; page: any; errors: string[] }>;
  shot(page: any, name: string): Promise<string>;
  hubUrl: string; consoleUrl: string; adminPassword: string; hubPort: number; tmp: string;
}

async function run(o: Run) {
  const { s, person, shot, hubUrl, consoleUrl } = o;
  const D = 'view:amberx-desktop';
  const U = `${D}/panel:users`;
  const at = (page: any, target: string) => page.locator(`[data-axf-target="${target}"]:visible`).first();
  /** A real tap (a finger's on the phone) on the thing at this address, then a moment for the page to draw. */
  const tap = async (page: any, target: string) => { const b = at(page, target); await b.waitFor({ state: 'visible', timeout: 20_000 }); await b.click(); await sleep(900); };
  const has = async (page: any, target: string) => (await at(page, target).count()) > 0;
  const words = async (page: any) => String(await page.evaluate(() => document.body.innerText));
  /** A request from the page itself, as its own script sends one: through the proxy and the hub's wall, with the browser's own session. */
  const api = (page: any, path: string, body?: unknown, method?: string): Promise<{ status: number; data: any; text: string; sum: string }> => page.evaluate(async ([p, b, m]: [string, unknown, string | undefined]) => {
    const r = await fetch(p, b === undefined ? { method: m ?? 'GET', headers: { accept: 'application/json' } } : { method: m ?? 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(b) });
    const text = await r.text();
    let data = {}; try { data = JSON.parse(text); } catch { /* not JSON */ }
    // (a long answer is handed back by its start and a hash of the whole of it)
    const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((x) => x.toString(16).padStart(2, '0')).join('');
    return { status: r.status, data, text: text.slice(0, 20_000), sum: `${text.length}:${sum}` };
  }, [path, body, method] as [string, unknown, string | undefined]);
  const reload = async (page: any) => { for (let i = 0; ; i++) { try { await page.reload({ waitUntil: 'load' }); break; } catch (e) { if (i > 4) throw e; await sleep(700); } } await sleep(1800); };
  const signIn = async (page: any, username: string, password: string, next?: string) => {
    await go(page, consoleUrl);
    await page.fill('#u', username); await page.fill('#p', password);
    await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('form[action="/auth/login"] button[type=submit]')]);
    let asked = false;
    if (/\/auth\/first/.test(page.url())) {
      asked = true;
      if (!next) return { url: page.url(), asked };
      await page.fill('#n', next); await page.fill('#n2', next);
      await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('form[action="/auth/first"] button:not(.link)')]);
    }
    await sleep(1800);
    return { url: String(page.url()), asked };
  };
  /** Sign out on the hub the way its own page does: the session's own form token, posted to the hub. */
  const signOut = async (page: any) => {
    await go(page, `${hubUrl}/auth/login`);
    const out = await page.evaluate(async () => {
      const ses = await (await fetch('/auth/api/session', { headers: { accept: 'application/json' } })).json();
      const form = document.createElement('form'); form.method = 'post'; form.action = '/auth/logout';
      const csrf = document.createElement('input'); csrf.type = 'hidden'; csrf.name = 'csrf'; csrf.value = String(ses.csrf ?? ses.csrfToken ?? '');
      form.append(csrf); document.body.append(form);
      return { signedIn: ses.signedIn !== false, has: Boolean(csrf.value) };
    }).catch(() => ({ signedIn: false, has: false }));
    if (out.has) await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.evaluate(() => (document.querySelector('form[action="/auth/logout"]') as HTMLFormElement).submit())]);
    return out;
  };
  const tilesOf = async (page: any) => (await api(page, '/api/shell')).data?.desktop?.tiles?.map((t: { id: string }) => t.id).sort().join(',') ?? '';
  const noErrors = (who: { errors: string[] }, name: string) => check(`${name}'s pages raised no error of their own`, who.errors.length === 0, who.errors.slice(0, 3).join(' | '));
  const noSideScroll = async (page: any, name: string) => check(`${name}: nothing spills off the side of the screen`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  /* ================================================================== 1. the owner */
  const boss = await person(DESK);
  const bossPassword = randomBytes(12).toString('base64url');
  const bossIn = await signIn(boss.page, 'admin', o.adminPassword, bossPassword);
  check('the owner signs in on the hub and lands on the console', bossIn.url.startsWith(consoleUrl) && (await has(boss.page, `${D}/button:users`)), bossIn.url);
  await shot(boss.page, 'owner-desktop-computer');
  await tap(boss.page, `${D}/button:users`);
  check('the Users screen reads the accounts from the hub with his own sign-in', /Admin \(you\)/.test(await words(boss.page)) && (await has(boss.page, `${U}/button:head-add`)));
  const temps: Record<string, string> = {};
  for (const [username, name] of [['walltest-one', 'Wall Test One'], ['walltest-two', 'Wall Test Two']]) {
    await tap(boss.page, `${U}/button:head-add`);
    await boss.page.fill(`[data-axf-target="${U}/panel:add/setting:add-username"]`, username);
    await boss.page.fill(`[data-axf-target="${U}/panel:add/setting:add-name"]`, name);
    await tap(boss.page, `${U}/panel:add/button:add-add`);
    await at(boss.page, `${U}/panel:secret`).waitFor({ state: 'visible', timeout: 20_000 });
    temps[username] = (await boss.page.locator(`[data-axf-target="${U}/panel:secret"] .fx-text--mono`).first().innerText()).trim();
    // (the password itself is covered in the picture: it is shown once, to the owner, and goes in no report)
    if (username === 'walltest-one') { await boss.page.locator(`[data-axf-target="${U}/panel:secret"] .fx-text--mono`).first().evaluate((e: HTMLElement) => { e.textContent = '••••-••••-••••-••••'; }); await shot(boss.page, 'owner-adds-a-test-user-computer'); }
    await tap(boss.page, `${U}/panel:secret/button:dialog-done`);
    check(`the owner adds the test user ${username} on the Users screen: the hub makes the account with a temporary password, shown once`, temps[username]!.length >= 12 && (await has(boss.page, `${U}/grid:people/row:person-${username}`)), `${temps[username]!.length} characters`);
  }
  // closed to users, a test user who signs in would get the "not ready" page; the screen offers to open it
  // (the press asks first: it is pressed until the screen says AmberX is open)
  for (let i = 0; i < 3 && (await has(boss.page, `${U}/button:closed-open-users`)); i++) await tap(boss.page, `${U}/button:closed-open-users`);
  check('he opens AmberX to users on the Users screen (asked first, pressed twice)', (await api(boss.page, '/api/shell/run', { command: 'amberx.users.status' })).data.open === true);
  await shot(boss.page, 'owner-users-screen-computer');

  /* ================================================================== 2. test user one, at a phone's width */
  const one = await person(PHONE, true);
  const onePassword = randomBytes(12).toString('base64url');
  const in1 = await signIn(one.page, 'walltest-one', temps['walltest-one']!, undefined);
  check('test user one signs in with the temporary password and is made to pick a new one before anything else', in1.asked && /\/auth\/first/.test(in1.url), in1.url);
  await shot(one.page, 'user-one-must-pick-a-password-phone');
  const blocked = await api(one.page, `${consoleUrl}/api/shell`).catch(() => ({ status: 0, data: {} as any, text: '', sum: '' }));
  check('until then the console answers them nothing', blocked.status !== 200 || !blocked.data.ok, `${blocked.status}`);
  await one.page.fill('#n', onePassword); await one.page.fill('#n2', onePassword);
  await Promise.all([one.page.waitForNavigation({ waitUntil: 'load' }), one.page.click('form[action="/auth/first"] button:not(.link)')]);
  await sleep(1800);
  check('with their own password they land on a desktop of their own, empty', String(one.page.url()).startsWith(consoleUrl) && (await has(one.page, `${D}/part:empty`)) && /Your desktop is empty/.test(await words(one.page)), one.page.url());
  await shot(one.page, 'user-one-empty-desktop-phone');
  check('none of the owner\'s tools is on it', !/Build Studio|Pipeline|Rules|Users|Dev Console|Phone Connect/.test(await words(one.page)));

  // an app: installed from a manifest of their own (the same command a tap runs; no app is offered to users yet)
  const manifest = { $axf: 'amberx-app@1', id: 'walltest-notes', name: 'Walltest Notes', icon: 'grid', plugins: [], noSettings: 'A test app of the live run, with nothing of its own to set.' };
  const installed = await api(one.page, '/api/shell/run', { command: 'amberx.app.install', args: { manifest } });
  await reload(one.page);
  check('test user one installs an app', installed.data.ok === true && (await has(one.page, `${D}/button:walltest-notes`)));
  await tap(one.page, `${D}/button:walltest-notes`);
  await tap(one.page, `${D}/panel:walltest-notes/button:pin`);
  await tap(one.page, `${D}/panel:walltest-notes/button:settings`);
  const SET = `${D}/panel:walltest-notes/tab:screen=settings`;
  await at(one.page, `${SET}/setting:appearance.skin`).selectOption({ label: 'Coral' });
  await sleep(1200);
  await tap(one.page, `${SET}/button:mode-dark`);
  check('saves data: pins the app and picks a look for it (Coral, dark)', (await api(one.page, '/look.css')).text.length > 100 && /coral/i.test(JSON.stringify((await api(one.page, '/api/shell')).data.appLooks ?? {})));
  // a file, through the Files section of the app's settings, with the real file picker
  const secret = `walltest-one-secret-${randomBytes(6).toString('hex')}`;
  const diary = join(o.tmp, 'walltest-diary.txt');
  writeFileSync(diary, `The diary of test user one. ${secret}\n`);
  const [chooser] = await Promise.all([one.page.waitForEvent('filechooser', { timeout: 20_000 }), at(one.page, `${SET}/button:files-upload`).click()]);
  await chooser.setFiles(diary);
  for (let i = 0; i < 40 && !/walltest-diary\.txt/.test(await words(one.page)); i++) await sleep(500);
  check('saves a file: it is in the Files section of their app', /walltest-diary\.txt/.test(await words(one.page)), (await words(one.page)).slice(0, 300));
  await at(one.page, `${SET}/setting:files.use`).scrollIntoViewIfNeeded().catch(() => undefined);
  await shot(one.page, 'user-one-app-settings-with-file-phone');
  await noSideScroll(one.page, 'test user one (phone)');
  const mine = await api(one.page, '/api/shell/run', { command: 'amberx.files.list', args: { owner: 'apps/walltest-notes' } });
  const fileId = String(mine.data.files?.[0]?.id ?? '');
  const link = String((await api(one.page, '/api/shell/run', { command: 'amberx.files.link', args: { owner: 'apps/walltest-notes', id: fileId } })).data.url ?? '');
  check('and opens for them by its link', fileId.length > 10 && (await api(one.page, link)).text.includes(secret));
  // by voice, the way Phone Connect sends what was said
  const spoken = await api(one.page, '/api/shell/voice', { text: 'show the files of walltest notes' });
  check('by voice: "show the files of walltest notes" lists their file', spoken.data.ok === true && JSON.stringify(spoken.data).includes('walltest-diary.txt'), spoken.text.slice(0, 200));
  const spokenNo = await api(one.page, '/api/shell/voice', { text: 'open build studio' });
  check('by voice: "open build studio" is refused', spokenNo.status === 403 && spokenNo.data.code === 'not_allowed', spokenNo.text.slice(0, 160));
  for (const command of ['build-studio.plans', 'pipeline.status', 'sandbox.approve', 'rules.change', 'users.list', 'amberx.accounts.list', 'amberx.host']) {
    const r = await api(one.page, '/api/shell/run', { command });
    check(`from the signed-in browser, ${command} is refused`, r.status === 403 && r.data.code === 'not_allowed', `${r.status} ${r.text.slice(0, 100)}`);
  }
  await tap(one.page, `${SET}/button:close`);
  await tap(one.page, `${D}/panel:walltest-notes/button:desktop`);
  await shot(one.page, 'user-one-desktop-with-app-phone');
  const before = { tiles: await tilesOf(one.page), look: (await api(one.page, '/look.css')).sum };

  /* ================================================================== 3. out and in again */
  const out = await signOut(one.page);
  check('test user one signs out on the hub', out.has && /\/auth\/login/.test(one.page.url()), one.page.url());
  await go(one.page, consoleUrl);
  check('signed out, the console sends them to the hub\'s sign-in page and shows nothing', /\/auth\/login/.test(one.page.url()) && !/Walltest Notes/.test(await words(one.page)), one.page.url());
  const stale = await signIn(one.page, 'walltest-one', temps['walltest-one']!);
  check('the temporary password no longer works', /\/auth\/login/.test(stale.url), stale.url);
  const in1b = await signIn(one.page, 'walltest-one', onePassword);
  check('they sign in again with their own password, and are not asked to pick one again', in1b.url.startsWith(consoleUrl) && !in1b.asked, in1b.url);
  check('everything is as they left it: the app, the pin, the look, the file', (await tilesOf(one.page)) === before.tiles && before.tiles === 'walltest-notes' && (await api(one.page, '/look.css')).sum === before.look && (await api(one.page, link)).text.includes(secret) && JSON.stringify((await api(one.page, '/api/shell')).data.workspace ?? {}).includes('walltest-notes'));
  await shot(one.page, 'user-one-back-again-phone');

  /* ================================================================== 4. test user two, at a computer's width */
  const two = await person(DESK);
  const twoPassword = randomBytes(12).toString('base64url');
  const in2 = await signIn(two.page, 'walltest-two', temps['walltest-two']!, twoPassword);
  check('test user two signs in, picks a password and lands on a desktop of their own, empty', in2.asked && in2.url.startsWith(consoleUrl) && (await has(two.page, `${D}/part:empty`)) && !/Walltest Notes/.test(await words(two.page)), in2.url);
  await shot(two.page, 'user-two-empty-desktop-computer');
  const view2 = await api(two.page, '/api/shell');
  check('nothing of user one is in what user two is sent: no app, no file, no name', view2.status === 200 && !/walltest-notes|walltest-diary|walltest-one|Wall Test One/.test(view2.text) && !view2.text.includes(secret));
  const tries2 = [
    await api(two.page, link), await api(two.page, '/api/shell/run', { command: 'amberx.files.get', args: { owner: 'apps/walltest-notes', id: fileId } }),
    await api(two.page, '/api/shell/run', { command: 'amberx.files.list', args: { owner: 'apps/walltest-notes' } }), await api(two.page, '/api/shell/run', { command: 'amberx.files.delete', args: { owner: 'apps/walltest-notes', id: fileId } }),
    await api(two.page, '/api/shell/run', { command: 'walltest-notes.uninstall', args: { confirm: true } }), await api(two.page, '/api/shell/run', { command: 'amberx.settings.skin', args: { app: 'walltest-notes', skin: 'neon' } }),
    await api(two.page, `/api/shell?user=walltest-one&as=walltest-one`),
  ];
  check('user two tries user one\'s link, file id, app and settings from their own signed-in browser: nothing', !tries2.some((r) => r.text.includes(secret) || r.text.includes('walltest-diary')) && tries2[0]!.status === 403 && !tries2[6]!.text.includes('walltest-notes'), tries2.map((r) => r.status).join());
  // the owner shares the app user one built; user two installs it with a tap and gets a copy of their own, empty
  const shared = await api(boss.page, '/api/shell/voice', { text: 'share walltest notes with everyone' });
  check('the owner shares the app user one built, by voice', shared.data.ok === true, shared.text.slice(0, 200));
  await reload(two.page);
  await tap(two.page, `${D}/button:install-walltest-notes`);
  await sleep(1200);
  check('user two installs it with a tap', (await tilesOf(two.page)) === 'walltest-notes');
  await tap(two.page, `${D}/button:walltest-notes`).catch(() => undefined);
  await tap(two.page, `${D}/panel:walltest-notes/button:settings`);
  const text2 = await words(two.page);
  const look2 = (await api(two.page, '/api/shell')).data.appLooks ?? {};
  check('their copy is their own: no file of user one in it, and it does not wear the look user one picked', /No files yet/.test(text2) && !/walltest-diary/.test(text2) && !/coral/i.test(JSON.stringify(look2)), `${JSON.stringify(look2).slice(0, 200)} ${text2.slice(0, 200)}`);
  const css1 = (await api(one.page, '/look.css')).sum; const css2 = (await api(two.page, '/look.css')).sum;
  check('the stylesheet user two is sent is not the one user one is sent: user one\'s pick is in theirs alone', css1 !== css2 && css1 === before.look, `one ${css1.slice(0, 20)} (as before: ${css1 === before.look}), two ${css2.slice(0, 20)}`);
  await shot(two.page, 'user-two-same-app-no-files-computer');
  await noSideScroll(two.page, 'test user two (computer)');
  check('and user one still has theirs', (await api(one.page, link)).text.includes(secret) && (await tilesOf(one.page)) === 'walltest-notes');

  /* ================================================================== 5. the owner sees none of it on his own desktop */
  await reload(boss.page);
  const bossView = await api(boss.page, '/api/shell');
  const bossFiles = await api(boss.page, '/api/shell/run', { command: 'amberx.files.list', args: { owner: 'apps/walltest-notes' } });
  check('the owner\'s desktop and files hold nothing of the test users', !(bossView.data.desktop?.tiles ?? []).some((t: { id: string }) => t.id === 'walltest-notes') && !bossView.text.includes(secret) && (bossFiles.data.files ?? []).length === 0 && (await api(boss.page, link)).status === 403);
  await tap(boss.page, `${D}/button:users`).catch(() => undefined);
  const usersText = await words(boss.page);
  check('his Users screen lists both, with what they have (the one place he is shown it)', /Wall Test One/.test(usersText) && /Wall Test Two/.test(usersText));
  await shot(boss.page, 'owner-users-screen-both-active-computer');
  const phoneBoss = await person(PHONE, true);
  await signIn(phoneBoss.page, 'admin', bossPassword);
  await tap(phoneBoss.page, `${D}/button:users`).catch(() => undefined);
  await shot(phoneBoss.page, 'owner-users-screen-phone');
  await noSideScroll(phoneBoss.page, 'the owner (phone)');

  /* ================================================================== 6. the test users are removed */
  for (const username of ['walltest-one', 'walltest-two']) {
    if (!(await has(boss.page, `${U}/button:acts-${username}-d-remove-${username}`))) await tap(boss.page, `${U}/grid:people/row:person-${username}/button:open`);
    await tap(boss.page, `${U}/button:acts-${username}-d-remove-${username}`);
    if (username === 'walltest-one') await shot(boss.page, 'owner-remove-asks-first-computer');
    await tap(boss.page, `${U}/panel:remove/button:dialog-remove`);
    // the press itself asks once more
    if (await has(boss.page, `${U}/panel:remove/button:dialog-remove`)) await tap(boss.page, `${U}/panel:remove/button:dialog-remove`);
    await sleep(1500);
    check(`the owner removes ${username} on the Users screen (asked first)`, !(await has(boss.page, `${U}/grid:people/row:person-${username}`)), (await words(boss.page)).slice(0, 300));
  }
  await shot(boss.page, 'owner-users-screen-after-removal-computer');
  const hubUsers = await fetch(`http://127.0.0.1:${o.hubPort}/auth/login`).then(() => api(boss.page, '/api/shell/run', { command: 'users.list' }));
  check('the hub no longer has either account', !/walltest-(one|two)/.test(JSON.stringify(hubUsers.data.people ?? hubUsers.data).replace(/"log":\[[^\]]*\]/, '')), JSON.stringify(hubUsers.data).slice(0, 300));
  const gone1 = await signIn((await person(PHONE, true)).page, 'walltest-one', onePassword);
  check('a removed test user cannot sign in any more', /\/auth\/login/.test(gone1.url), gone1.url);
  await reload(one.page);
  check('and the browser they were signed in with is sent back to the sign-in page', /\/auth\/login/.test(one.page.url()), one.page.url());
  const rows = await s.rows("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'ax_apps$walltest_notes'");
  const left = rows[0]?.n ? await s.rows('SELECT user_id::text AS u, state FROM "ax_apps$walltest_notes".amberx_files') : [];
  check('what they saved is gone from the tables apps read; their files are in the trash, which nobody can open', left.every((r) => r.state === 'trashed') && (await api(boss.page, link)).status === 403, JSON.stringify(left).slice(0, 200));
  noErrors(boss, 'the owner'); noErrors(one, 'test user one'); noErrors(two, 'test user two');
}

main().catch((e) => { console.error(e); process.exit(1); });
