/**
 * The AmberX shell's own container (amberx-host@1): who gets in, what it answers, and that it stores nothing.
 *
 *   npx -y tsx apps/devconsole/server/host.test.ts
 *
 * Fails when:
 *   - the wall signature here and the fixture every port shares (`framework/spec/fixtures/wall-signature.json`) differ
 *   - anyone but a hub admin signed in on axHub gets past /api/health (no session, headers a client made up, a stale
 *     or foreign-host signature, a signed-in non-admin, the wall switched off)
 *   - a command sent from another site is run
 *   - the desktop, the commands and the engines are not what the shell itself says, or a command or spoken phrase
 *     does not reach the shell
 *   - the host, its image or its installer can store data, settings or a credential outside Postgres on axHub: a way
 *     to write a file or use browser storage in the host's code, a volume or a secret in the image, a writable or
 *     published container, a secret passed as a docker argument, or anything of the old console's touched
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE_IDS } from '../../../framework/core/amberx-engines';
import { createAmberxShell } from '../../../framework/core/amberx-shell';
import { HOST_DOMAIN, HOST_ENV, HOST_FRAME, HOST_PORT, MAX_BODY_BYTES, createHost, wallSign, wallVerify, type HostRequest } from './host';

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

async function main() {
  /* ------------------------------------------------------------------ the signature is the one every port uses */
  const fx = JSON.parse(read('framework/spec/fixtures/wall-signature.json'));
  for (const c of fx.cases) {
    const got = wallVerify(c.secret ?? fx.secret, c.sig, c.user, c.role, c.perms, c.host, c.now ?? fx.now, fx.maxAgeS);
    check(`wall fixture: ${c.name}`, got === c.expect, `expected ${c.expect}, got ${got}`);
  }
  check('wall fixture has cases', fx.cases.length >= 5);
  check('sign makes what verify takes', wallVerify(fx.secret, wallSign(fx.secret, 'admin', 'admin', '*', HOST_DOMAIN, fx.now), 'admin', 'admin', '*', HOST_DOMAIN, fx.now));
  check('sign is HMAC-SHA256 of the pinned message', wallSign(fx.secret, 'a1', 'user', 'x', 'H.example', 5) === `v1.5.${createHmac('sha256', fx.secret).update('v1|5|a1|user|x|h.example').digest('hex')}`);

  /* ------------------------------------------------------------------ who gets in */
  const SECRET = 'test-wall-secret-0123456789abcdef0123456789';
  const NOW = 1_800_000_000;
  let envNow: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'abc1234' };
  const shell = createAmberxShell();
  let ran = 0;
  shell.install({
    id: 'notes', label: 'Notes', kind: 'app',
    commands: [{ id: 'add', label: 'Add a note', phrases: ['add a note *'], run: (args: Record<string, unknown>) => { ran++; return { saidWords: args.words ?? null, given: args.title ?? null }; } }],
  } as never);
  const host = createHost({ shell, env: (n) => envNow[n], now: () => NOW });
  const session = (user = 'brett', role = 'admin', perms = '*', o: { host?: string; ts?: number; secret?: string } = {}) => ({
    host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': role, 'x-auth-perms': perms,
    'x-auth-sig': wallSign(o.secret ?? SECRET, user, role, perms, o.host ?? HOST_DOMAIN, o.ts ?? NOW),
  });
  const call = async (method: string, url: string, headers: Record<string, string | undefined> = { host: HOST_DOMAIN }, body?: unknown) => {
    const r = await host.handle({ method, url, headers, body: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) } as HostRequest);
    return { status: r.status, headers: r.headers, data: JSON.parse(r.body) };
  };

  const health = await call('GET', '/api/health');
  check('health is open and says up', health.status === 200 && health.data.ok === true && health.data.shell === 'amberx-shell@1' && health.data.sha === 'abc1234');
  check('health says there is no database when none was given', health.data.database === 'not_available');
  check('health tells nothing else', Object.keys(health.data).sort().join() === '$axf,database,ok,sha,shell');
  check('answers are never cached or indexed', health.headers['cache-control'] === 'no-store' && /noindex/.test(health.headers['x-robots-tag']));

  for (const path of ['/', '/api/shell', '/api/shell/run', '/api/shell/voice', '/anything']) {
    const r = await call(path.includes('run') || path.includes('voice') ? 'POST' : 'GET', path, { host: HOST_DOMAIN }, { command: 'amberx.apps', text: 'desktop' });
    check(`signed out: ${path} is refused`, r.status === 401 && r.data.code === 'not_signed_in');
  }
  const forged = { host: HOST_DOMAIN, 'x-auth-via': 'session', 'x-auth-user': 'brett', 'x-auth-role': 'admin', 'x-auth-perms': '*' };
  check('headers without the hub\'s signature are refused', (await call('GET', '/api/shell', forged)).status === 401);
  check('a signature made with another secret is refused', (await call('GET', '/api/shell', session('brett', 'admin', '*', { secret: 'another-secret-0123456789abcdef0123456789' }))).status === 401);
  check('a signature for another host is refused', (await call('GET', '/api/shell', session('brett', 'admin', '*', { host: 'console.amberxai.com' }))).status === 401);
  check('an old signature is refused', (await call('GET', '/api/shell', session('brett', 'admin', '*', { ts: NOW - 121 }))).status === 401);
  check('a role changed after signing is refused', (await call('GET', '/api/shell', { ...session('conrad', 'user', ''), 'x-auth-role': 'admin' })).status === 401);
  check('a token-style caller (not a session) is refused', (await call('GET', '/api/shell', { ...session(), 'x-auth-via': 'token' })).status === 401);
  const user = await call('GET', '/api/shell', session('conrad', 'user', 'console.themes'));
  check('a signed-in non-admin is refused', user.status === 403 && user.data.code === 'not_allowed');
  envNow = { ...envNow, [HOST_ENV.trust]: '0' };
  check('wall switched off: nobody gets in', (await call('GET', '/api/shell', session())).status === 401);
  envNow = { ...envNow, [HOST_ENV.trust]: '1', [HOST_ENV.secret]: 'short' };
  check('a short wall secret lets nobody in', (await call('GET', '/api/shell', { ...session('brett', 'admin', '*', { secret: 'short' }) })).status === 401);
  envNow = { ...envNow, [HOST_ENV.secret]: SECRET };

  /* ------------------------------------------------------------------ what a hub admin gets */
  const view = await call('GET', '/api/shell', session());
  check('admin: the shell as data', view.status === 200 && view.data.$axf === HOST_FRAME && view.data.shell === shell.frame);
  check('the desktop is the shell\'s own', JSON.stringify(view.data.desktop) === JSON.stringify(await shell.desktop()) && view.data.desktop.tiles.some((t: { id: string }) => t.id === 'notes'));
  check('the skin in force is the shell\'s: the starter skin until axHub names another', JSON.stringify(view.data.skin) === JSON.stringify(await shell.skin()) && view.data.skin.starter === true && view.data.skin.colorThemes.light && view.data.skin.colorThemes.dark);
  check('every command is listed with its address and phrases', JSON.stringify(view.data.commands) === JSON.stringify(shell.commands()) && view.data.commands.every((c: { address: string; phrases: string[] }) => c.address && c.phrases.length > 0));
  check('every engine of the framework is there', JSON.stringify(view.data.engines) === JSON.stringify([...ENGINE_IDS]) && ENGINE_IDS.length > 20);
  check('the only screen of its own is the desktop', JSON.stringify(view.data.screens) === JSON.stringify(shell.screens()) && view.data.screens.length === 1);
  check('/ answers the same', JSON.stringify((await call('GET', '/', session())).data) === JSON.stringify(view.data));
  check('a query string does not change the path', (await call('GET', '/api/shell?x=1', session())).status === 200);

  const run = await call('POST', '/api/shell/run', session(), { command: 'notes.add', args: { title: 'milk' } });
  check('a command runs through the shell', run.status === 200 && run.data.ok === true && ran === 1 && run.data.given === 'milk', JSON.stringify(run.data));
  const said = await call('POST', '/api/shell/voice', session(), { text: 'add a note buy coffee milk' });
  check('a spoken phrase runs the same command', said.status === 200 && said.data.ok === true && ran === 2, JSON.stringify(said.data));
  const own = await call('POST', '/api/shell/voice', { ...session(), origin: `https://${HOST_DOMAIN}` }, { text: 'list the apps' });
  check('the shell\'s own commands work by voice, from this site', own.status === 200 && own.data.ok === true, JSON.stringify(own.data));
  const missing = await call('POST', '/api/shell/run', session(), { command: 'nobody.home' });
  check('a command that is not there answers not_available and breaks nothing', missing.status === 404 && missing.data.code === 'not_available' && (await call('GET', '/api/shell', session())).status === 200);
  const unheard = await call('POST', '/api/shell/voice', session(), { text: 'make me a sandwich' });
  check('words that mean nothing answer not_available', unheard.status === 404 && unheard.data.ok === false);

  const before = ran;
  const cross = await call('POST', '/api/shell/run', { ...session(), origin: 'https://evil.example' }, { command: 'notes.add' });
  check('a command from another site is refused and not run', cross.status === 403 && ran === before);
  check('a GET never runs a command', (await call('GET', '/api/shell/run', session())).status === 405 && ran === before);
  check('a POST never reads the shell', (await call('POST', '/api/shell', session(), {})).status === 405);
  check('a body that is not an object is refused', (await call('POST', '/api/shell/run', session(), '[1]')).status === 400 && (await call('POST', '/api/shell/run', session(), '{nope')).status === 400);
  check('a body over the limit is refused', (await call('POST', '/api/shell/run', session(), JSON.stringify({ command: 'notes.add', pad: 'x'.repeat(MAX_BODY_BYTES) }))).status === 400 && ran === before);
  check('no command named is refused', (await call('POST', '/api/shell/run', session(), {})).status === 400 && (await call('POST', '/api/shell/voice', session(), { text: ' ' })).status === 400);
  check('an unknown path is not there', (await call('GET', '/api/other', session())).status === 404);

  /* ------------------------------------------------------------------ nothing is stored outside Postgres on axHub */
  // Spelled in parts, so this file never holds the words it forbids.
  const WRITERS = [
    ...['write', 'append'].flatMap((w) => [`${w}FileSync`, `${w}File`]), `create${'WriteStream'}`,
    ...['mkdir', 'rename', 'copyFile', 'truncate', 'symlink'].flatMap((w) => [`${w}Sync`, `${w}(`]),
    `local${'Storage'}`, `session${'Storage'}`, `indexed${'DB'}`, `document.${'cookie'}`, `node:${'fs'}`, `'${'fs'}'`, `set-${'cookie'}`,
  ];
  for (const file of ['apps/devconsole/server/host.ts', 'apps/devconsole/server/main.ts']) {
    const text = read(file);
    const hit = WRITERS.filter((w) => text.includes(w));
    check(`${file} cannot write a file, set a cookie or use browser storage`, hit.length === 0, hit.join(', '));
  }
  const mainText = read('apps/devconsole/server/main.ts');
  check('the database is amberx-db@1 on the address it is given', mainText.includes('createAmberxDb') && mainText.includes('HOST_ENV.database') && !/postgres(?:ql)?:\/\//.test(mainText));

  const docker = read('apps/devconsole/Dockerfile');
  const instructions = docker.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
  check('the image declares no volume', !instructions.some((l) => /^\s*VOLUME\b/i.test(l)));
  check('the image carries no secret, database address or env file', !instructions.some((l) => /SECRET|PASSWORD|TOKEN|DATABASE_URL|(^|[\s\/])\.env\b/i.test(l)));
  check('the image runs unprivileged on the host\'s port', instructions.some((l) => /^USER node$/.test(l.trim())) && instructions.some((l) => l.trim() === `EXPOSE ${HOST_PORT}`));
  const ignore = read('apps/devconsole/Dockerfile.dockerignore').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  check('the build context is closed, then opened for the host and the framework only', ignore[0] === '*' && ignore.filter((l) => l.startsWith('!')).every((l) => /^!(apps\/devconsole\/|framework\/(core|schemas)$)/.test(l)) && ignore.includes('**/*.env'));

  const inst = read('deploy/install-devconsole.sh');
  const code = inst.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  // What the container is created with: the RUN array (the router and wall labels are added to it by the shared helpers).
  const runArgs = (/\nRUN=\(\n([\s\S]*?)\n\)\n/.exec(code)?.[1] ?? '').split(/\s+/).filter(Boolean);
  check('the container\'s file system is read-only and it has no capabilities', runArgs.includes('--read-only') && runArgs.includes('--cap-drop') && runArgs.includes('no-new-privileges'));
  const open = runArgs.filter((a) => /^(-v|--volume|--mount|--tmpfs|-p|--publish|-P|-e|--env|--privileged|--user)(=|$)/.test(a));
  check('the container has no volume, no published port and no env on the command line', runArgs.length > 5 && open.length === 0, open.join(' '));
  check('nothing is added to the container but labels', !/RUN\+=/.test(code) && !/docker run\b/.test(code));
  check('secrets go in by the root-only env file', /--env-file "\$ENV_FILE"/.test(code) && /umask 077/.test(code) && /chmod 600 "\$ENV_FILE/.test(code));
  check('the wall is in front of every path', /axf_wall_labels RUN/.test(code) && !/AXF_ROUTER_PATHS/.test(code));
  check(`the installer serves ${HOST_DOMAIN} on the host's port`, code.includes(`DOMAIN="\${DOMAIN:-${HOST_DOMAIN}}"`) && code.includes(`PORT=${HOST_PORT}`));
  // The old console: its container, host name, installer and database are never named in a command.
  const old = [/(?<![\w.-])axf-console\b/, /(?<![\w-])console\.amberxai\.com/, /install-console/, /\baxfdata\b/].filter((w) => w.test(code)).map(String);
  check('the installer touches nothing of the old console', old.length === 0, old.join(', '));
  check('the old console\'s wall secret is only read', !/>\s*"?\$CONSOLE_WSEC/.test(code));

  console.log(failed ? `\n${failed} failed, ${passed} passed` : `✓ amberx-host@1: ${passed} checks`);
  if (failed) process.exit(1);
}

void main();
