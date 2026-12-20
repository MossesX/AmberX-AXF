#!/usr/bin/env node
/**
 * deploy/axhub-web-retire.sh against a fake docker and curl in a temp folder (nothing on this machine changes):
 * the redirect is written and proven before the old app is removed, a redirect that doesn't answer is taken away
 * again and leaves the app alone, the router takes only the hub's two page paths, --check and --undo, bad names.
 *
 *   node deploy/axhub-web-retire.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'axhub-web-retire.sh');
let passed = 0;
const ok = (v, what) => { if (!v) { console.error(`✗ ${what}`); process.exit(1); } passed += 1; console.log(`  ✓ ${what}`); };

/** A fake host: a Traefik dynamic folder, cron and bin folders, and docker / curl stand-ins driven by plain files. */
function host({ app = true, proxy = true, answers = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'axhub-web-retire-'));
  const p = (...a) => join(root, ...a);
  for (const d of ['stubs', 'cron', 'bin']) mkdirSync(p(d));
  if (proxy) mkdirSync(p('dynamic'));
  if (app) {
    writeFileSync(p('containers'), 'axhub\naxhub-web\naxf-console\n');
    writeFileSync(p('cron', 'axhub-web'), '*/5 * * * * root /usr/local/bin/axhub-web-update\n');
    writeFileSync(p('bin', 'axhub-web-update'), '#!/bin/sh\n');
  } else writeFileSync(p('containers'), 'axhub\naxf-console\n');
  // docker: `ps` lists the containers file, `rm -f <name>` drops a line from it; every call is logged
  writeFileSync(p('stubs', 'docker'), `#!/usr/bin/env bash
echo "docker $*" >> "${root}/calls.log"
case "$1" in
  ps) cat "${root}/containers" ;;
  rm) sed -i "/^$3\\$/d" "${root}/containers" ;;
esac
exit 0
`);
  // curl: answers like Traefik would, but only while the redirect file is there (and this host "answers")
  writeFileSync(p('stubs', 'curl'), `#!/usr/bin/env bash
echo "curl $*" >> "${root}/calls.log"
if [ -f "${root}/dynamic/axhub-web-retired.yaml" ] && [ "${answers ? 1 : 0}" = 1 ]; then
  printf '302 %s' "$(sed -n 's/^ *replacement: "\\(.*\\)"$/\\1/p' "${root}/dynamic/axhub-web-retired.yaml")"
else printf '200 '; fi
`);
  chmodSync(p('stubs', 'docker'), 0o755);
  chmodSync(p('stubs', 'curl'), 0o755);
  const run = (args = [], env = {}) => spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${p('stubs')}:${process.env.PATH}`, AXF_TRAEFIK_DYNAMIC: p('dynamic'), AXF_CRON_DIR: p('cron'), AXF_BIN_DIR: p('bin'), AXF_RETIRE_VERIFY_TRIES: '1', ...env },
  });
  const read = (f) => (existsSync(p(f)) ? readFileSync(p(f), 'utf8') : '');
  return { p, run, read, yaml: () => read('dynamic/axhub-web-retired.yaml'), done: () => rmSync(root, { recursive: true, force: true }) };
}

console.log('retire');
let h = host();
ok(h.run(['--check']).status === 1, 'before: --check says it is not retired');
let r = h.run();
ok(r.status === 0, `retires (exit 0): ${r.stdout}${r.stderr}`);
const y = h.yaml();
ok(y.includes('rule: Host(`axhub.amberxai.com`) && (Path(`/`) || Path(`/index.html`)) && (Method(`GET`) || Method(`HEAD`))'), 'the router takes only GET / and /index.html on the hub host');
ok(!/PathPrefix|HostRegexp/.test(y) && (y.match(/rule:/g) ?? []).length === 1, 'one router, no prefix or pattern match: /mcp, /auth, /oauth, /apps… stay with the hub');
ok(y.includes('replacement: "https://console.amberxai.com/"') && y.includes('permanent: false') && y.includes('service: noop@internal'), 'it redirects to the console, not permanently, with no backend of its own');
ok(!y.includes('#'.concat('/')), 'the target carries no #/route of its own, so the browser keeps the one it had');
ok(y.includes('priority: 2000') && y.includes('certResolver: letsencrypt') && y.includes('- https'), 'above the hub router, on https with the proxy\'s certificate resolver');
ok(!existsSync(h.p('cron', 'axhub-web')) && !existsSync(h.p('bin', 'axhub-web-update')), 'the cron and the update script are gone');
ok(!h.read('containers').includes('axhub-web') && h.read('containers') === 'axhub\naxf-console\n', 'the axhub-web container is gone; the hub and the console are untouched');
const calls = h.read('calls.log').split('\n').filter((l) => l.startsWith('docker '));
ok(calls.every((l) => /^docker (ps -a --format \{\{\.Names\}\}|rm -f axhub-web|image rm axhub-web:latest)$/.test(l)), `docker is only asked about axhub-web: ${calls.join(' | ')}`);
ok(h.read('calls.log').indexOf('curl ') < h.read('calls.log').indexOf('docker rm'), 'the redirect is proven before anything is removed');
ok(h.read('calls.log').includes('--resolve axhub.amberxai.com:443:127.0.0.1'), 'the proof asks this machine\'s own proxy');
ok(h.run(['--check']).status === 0, 'after: --check says retired');
r = h.run();
ok(r.status === 0 && r.stdout.includes('already in place') && h.yaml() === y, 'running it again changes nothing');

console.log('undo');
r = h.run(['--undo']);
ok(r.status === 0 && h.yaml() === '' && h.run(['--check']).status === 1, '--undo takes the redirect away; --check says so');
h.done();

console.log('a redirect that does not answer');
h = host({ answers: false });
r = h.run();
ok(r.status === 1 && h.yaml() === '', 'fails, and the redirect file is taken away again');
ok(existsSync(h.p('cron', 'axhub-web')) && existsSync(h.p('bin', 'axhub-web-update')) && h.read('containers').includes('axhub-web') && !h.read('calls.log').includes('docker rm'), 'the old app is left exactly as it was');
h.done();

console.log('other hosts and names');
h = host({ proxy: false });
r = h.run();
ok(r.status === 1 && existsSync(h.p('cron', 'axhub-web')) && !h.read('calls.log').includes('docker rm'), 'no Coolify proxy folder: nothing changes');
h.done();
h = host({ app: false });
r = h.run([], { CONSOLE_DOMAIN: 'console.example.com', HUB_DOMAIN: 'hub.example.com' });
ok(r.status === 0 && h.yaml().includes('Host(`hub.example.com`)') && h.yaml().includes('replacement: "https://console.example.com/"'), 'a host the app already left still gets the redirect, for its own domains');
for (const [env, what] of [[{ CONSOLE_DOMAIN: 'x.com/`) || Host(`evil' }, 'a console name that is not a host name'], [{ HUB_DOMAIN: 'a b' }, 'a hub name that is not a host name'],
  [{ CONSOLE_DOMAIN: 'axhub.amberxai.com' }, 'the console on the hub\'s own host'], [{ AXHUB_WEB_NAME: '../x' }, 'an app name that is not a name']]) {
  h.run(['--undo']);
  r = h.run([], env);
  ok(r.status === 2 && h.yaml() === '', `refused: ${what}`);
}
ok(h.run(['--nope']).status === 2, 'an unknown option is refused');
h.done();

console.log(`\naxhub-web-retire: ${passed} checks passed`);
