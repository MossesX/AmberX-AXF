/**
 * amberx-access@1: who may use what. The table itself, and the check a build fails on.
 *
 *   npx -y tsx framework/core/amberx-access.test.ts
 *
 * Fails when a route or a family of shell commands is listed without saying who may use it, when the look-up answers
 * a path that is not listed, when a command that does not say is treated as anybody's, or when the check passes a
 * route, a command family, an app, a plugin or a user's command that says nothing. The check on the real console
 * (every route in the code, every command of both shells) is `apps/devconsole/server/walls-proof.test.ts`.
 */
import { ACCESS_FRAME, ACCESS_SHELL, ACCESS_WHO, ROUTES, SHELL_COMMANDS, accessFindings, routeOf, routeTakes, shellCommandWho, userMayRunShell } from './amberx-access';
import { SHELL_ID } from './amberx-shell';
import { FILES_COMMANDS, FILES_USER_COMMANDS } from './amberx-files-commands';
import { USERS_COMMANDS } from './amberx-users';
import { FILES_LINK_BASE } from './amberx-files';

let passed = 0;
let failed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

check('the frame and the shell\'s id are the ones the rest of the framework uses', ACCESS_FRAME === 'amberx-access@1' && ACCESS_SHELL === SHELL_ID);

/* ---------------- routes ---------------- */
check('every route says who may use it, how it is asked, where it is answered and what it is', ROUTES.length >= 12 && ROUTES.every((r) => (ACCESS_WHO as readonly string[]).includes(r.who) && r.methods.length > 0 && r.methods.every((m) => /^[A-Z]+$/.test(m)) && ['host', 'relay', 'files', 'backend'].includes(r.at) && r.what.trim().length > 10 && r.path.startsWith('/')));
check('no route is listed twice', new Set(ROUTES.map((r) => `${r.at} ${r.path}`)).size === ROUTES.length);
check('only the health answers and the rules in force are open to anyone, and they are read only', ROUTES.filter((r) => r.who === 'anyone').map((r) => r.path).join() === '/api/health,/healthz,/framework/rules' && ['/api/health', '/healthz', '/framework/rules'].every((p) => !routeTakes(routeOf(p)!, 'POST')));
check('the back end\'s health address is answered by the back end alone, never by the host', routeOf('/healthz')?.at === 'backend' && routeOf('/healthz', 'host') === null);
check('axHub\'s door is axHub\'s alone', routeOf('/mcp')?.who === 'hub' && ROUTES.filter((r) => r.who === 'hub').length === 1);
check('no route of the host is the owner\'s by its path: what is the owner\'s is a command, refused by name', !ROUTES.some((r) => r.who === 'owner'));
check('a path is looked up whole: a query and a trailing slash do not change it', routeOf('/api/shell?as=x')?.path === '/api/shell' && routeOf('/api/shell/')?.path === '/api/shell' && routeOf('/')?.path === '/');
const NOTHING = ['/api', '/api/', '/api/shell/export', '/api/shellx', '/api/health/x', '/mcp/x', '/admin', '/main.mjs.map', '/..', '/api/files', '/api/files/', '/v1'];
check('a path that is not listed is nothing', NOTHING.every((p) => routeOf(p) === null), NOTHING.filter((p) => routeOf(p) !== null).join());
check('a file link is a route below the files path, and only there', routeOf(`${FILES_LINK_BASE}/some-link`)?.at === 'relay' && routeOf(`${FILES_LINK_BASE}/a/b`)?.at === 'relay' && routeOf(`${FILES_LINK_BASE}x/a`) === null);
check('a route is found only in the place that answers it', routeOf('/api/shell', 'relay') === null && routeOf('/api/files/x', 'host') === null && routeOf('/v1/files/a/b', 'host') === null && routeOf('/v1/files/a/b', 'files')?.who === 'internal');
check('a route takes only the methods it lists', routeTakes(routeOf('/api/shell/run')!, 'post') && !routeTakes(routeOf('/api/shell/run')!, 'GET') && !routeTakes(routeOf('/api/shell')!, 'DELETE') && routeTakes(routeOf('/api/files/x')!, 'PUT'));

/* ---------------- commands of the shell ---------------- */
check('every family says owner or everyone', Object.values(SHELL_COMMANDS).every((w) => w === 'owner' || w === 'everyone'));
check('a command says who by its family, or by its own id where it differs', shellCommandWho('amberx.app.install') === 'everyone' && shellCommandWho('amberx.files.list') === 'everyone' && shellCommandWho('amberx.files.sweep') === 'owner' && shellCommandWho('amberx.files.orphans.remove') === 'owner' && shellCommandWho('amberx.users.open') === 'owner' && shellCommandWho('amberx.host') === 'owner');
check('a family that is not listed does not say, and is nobody\'s to run as a user', shellCommandWho('amberx.vault.read') === null && !userMayRunShell('amberx.vault.read') && shellCommandWho('amberx') === null && shellCommandWho('amberx.') === null && shellCommandWho('amberxx.app.install') === null && shellCommandWho(42) === null);
check('a command of an app or a plugin is not the shell\'s to say', shellCommandWho('build-studio.plans') === null && shellCommandWho('users.add') === null);
check('a made-up name does not ride on the object\'s own', shellCommandWho('amberx.constructor') === null && shellCommandWho('amberx.__proto__.x') === null && shellCommandWho('amberx.toString') === null);
check('the owner\'s say over users is the owner\'s, every command of it', Object.values(USERS_COMMANDS).every((id) => shellCommandWho(`${SHELL_ID}.${id}`) === 'owner'));
check('a user\'s file commands are exactly the ones that say everyone', Object.values(FILES_COMMANDS).every((id) => (shellCommandWho(`${SHELL_ID}.${id}`) === 'everyone') === FILES_USER_COMMANDS.includes(id)), Object.values(FILES_COMMANDS).filter((id) => (shellCommandWho(`${SHELL_ID}.${id}`) === 'everyone') !== FILES_USER_COMMANDS.includes(id)).join());

/* ---------------- the check ---------------- */
const owner = [{ id: 'amberx.app.install', owner: 'amberx' }, { id: 'amberx.users.open', owner: 'amberx' }, { id: 'devconsole.open', owner: 'devconsole' }, { id: 'pipeline.off', owner: 'pipeline' }, { id: 'sandbox.approve', owner: 'sandbox' }];
const user = [{ id: 'amberx.app.install', owner: 'amberx' }, { id: 'notes.open', owner: 'notes' }];
const audience = { devconsole: 'owner', pipeline: 'owner', sandbox: 'owner', notes: 'everyone' };
const good = { paths: ['/', '/api/shell', '/api/', '/api/files/', '/mcp'], owner, user, audience };
check('a console where everything says who may use it passes', accessFindings(good).length === 0, JSON.stringify(accessFindings(good)));
const one = (f: Parameters<typeof accessFindings>[0]) => accessFindings(f).map((x) => `${x.kind}:${x.id}`).join();
check('a route that does not say fails', one({ ...good, paths: [...good.paths, '/api/export'] }) === 'route:/api/export' && one({ ...good, paths: ['/internal/'] }) === 'route:/internal/');
check('a family of shell commands that does not say fails, once', one({ ...good, owner: [...owner, { id: 'amberx.vault.read', owner: 'amberx' }, { id: 'amberx.vault.write', owner: 'amberx' }] }) === 'command:amberx.vault.read');
check('an app or a plugin that does not say who it is for fails', one({ ...good, owner: [...owner, { id: 'ledger.open', owner: 'ledger' }] }) === 'audience:ledger' && one({ ...good, audience: { ...audience, pipeline: 'anyone' } }) === 'audience:pipeline');
check('an owner\'s command in a user\'s shell fails', one({ ...good, user: [...user, { id: 'amberx.users.open', owner: 'amberx' }] }) === 'command:amberx.users.open' && one({ ...good, user: [...user, { id: 'pipeline.off', owner: 'pipeline' }] }) === 'command:pipeline.off');
check('a command that says nothing in a user\'s shell fails', one({ ...good, user: [...user, { id: 'mystery.run', owner: 'mystery' }] }) === 'command:mystery.run');
check('an app a user installed from a manifest of their own is theirs', accessFindings({ ...good, user: [...user, { id: 'my-app.open', owner: 'my-app' }], own: ['my-app'] }).length === 0);

console.log(`${failed ? 'FAILED' : 'ok'}: ${passed} passed, ${failed} failed (amberx-access@1)`);
if (failed) (globalThis as any).process.exit(1);
