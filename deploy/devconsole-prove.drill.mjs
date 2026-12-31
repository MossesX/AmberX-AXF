#!/usr/bin/env node
/**
 * The proof, practised (deploy/devconsole-prove.mjs sandbox): small real builds go from a plan to main on the new
 * console's pipeline, with the old console gone.
 *
 *   node deploy/devconsole-prove.mjs sandbox [--claude real] [--out <report.md>] [--shots <dir>] [--keep]
 *
 * What is real:
 *   - the new console: this checkout's own host (apps/devconsole/server/main.ts) as its own process, with the shell,
 *     Build Studio, the Pipeline plugin and Phone Connect loaded the way the container loads them, behind the sign-in
 *     wall (every call is signed the way axHub's wall signs), on a real Postgres 16 with the database walls
 *   - the pipeline's host code: every pass is its own process (`python3 …/pipeline/drive.py pass`), as cron runs it
 *   - git: a repo with an origin, the builds' worktrees, branches, pushes, merges
 *   - the checks: the stand-in for CI really runs the repo's own check on the pushed commit, and a red run's log is
 *     that check's own output
 *   - with `--claude real`: the step runs and the fix run are real headless Claude runs through the host launcher
 *     (deploy/claude-headless.sh) on this host's logins. Without it a stand-in does what the brief says
 *
 * What is stood in for, and why:
 *   - GitHub (`gh`): pull requests, CI runs and the merge are answered on this machine, against the scratch origin.
 *     A real pull request would have to be merged into the real main, and only Brett approves that
 *   - Brett's answer in the sandbox gate: the drill writes the status his approval writes, for the exact commit
 *   - the old console: nothing. Its address is a closed port, and the drill fails if anything is ever sent there
 *   - the database is a throwaway Postgres of its own (docker), never the sandbox's or the live one: those hold
 *     copies of real builds in progress, and a second pipeline must never be handed them
 *
 * The road (each line is a check; one that fails fails the drill):
 *   1. the old console is gone and the new one starts, takes the driver and switches its pipeline on
 *   2. a plan is made by a tap and sent: with `--shots` (a Playwright package on this machine) by real taps in a real
 *      browser at a phone's size; without one, the page's own buttons are pressed as the page presses them
 *   3. a plan is made by voice (the phone's road, `/api/shell/voice`) and sent
 *   4. the first is taken and split; its step starts in a run
 *   5. THE PIPELINE IS KILLED in the middle of that step: a pass is killed half way, then the console itself is
 *      killed and started again. The run goes on; the next passes carry on, and the build passes its checks, waits
 *      for Brett in the sandbox, and lands on main
 *   6. THE SECOND IS BROKEN ON PURPOSE: a bad line is put into its work before it is pushed. The check goes red, the
 *      pipeline starts a fix run with the failing log, the fix goes out as its own pull request, the check goes
 *      green, and the build lands
 *   7. the proof build (the very code that runs after the live switch): asked, made, followed, passed
 *   8. nothing was ever sent to the old console's address; main holds every line and passes its own check
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tick as proveTick } from './devconsole-prove.mjs';
import { OLD_PIPELINE } from './devconsole-switch.mjs';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PIPELINE = join(HERE, 'apps/devconsole/plugins/pipeline');
const BS = 'build-studio';
const PL = 'pipeline';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((done) => { const s = netServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...o });
const must = (cmd, args, o = {}) => { const r = sh(cmd, args, o); if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 4).join(' ')} failed: ${(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ')}`); return (r.stdout || '').trim(); };

/* ================================================================== the stand-ins, as files of the scratch folder */

/** The repo's own check, as CI runs it: every line of a proof file is a heading or a proof line. */
const CHECK = `#!/usr/bin/env node
// The check of this repo: every line in proof/*.md is a heading, empty, or a proof line ("- proof <id>: <words>.").
import { readdirSync, readFileSync } from 'node:fs';
let bad = 0;
for (const f of readdirSync('proof').filter((n) => n.endsWith('.md')).sort()) {
  readFileSync('proof/' + f, 'utf8').split('\\n').forEach((line, i) => {
    if (!line.trim() || line.startsWith('#') || /^- proof \\S+: .+\\.$/.test(line)) return;
    bad++;
    console.log('FAILED proof/' + f + ' line ' + (i + 1) + ' is not a proof line: ' + JSON.stringify(line) + '. Remove that line; keep every other line as it is.');
  });
}
if (bad) { console.log(bad + ' bad line(s). A proof line starts with "- proof ", then an id, a colon, words, and ends with a full stop.'); process.exit(1); }
console.log('every proof file is clean');
`;

/** `gh`, stood in for: pull requests, CI runs (the repo's own check, really run on the pushed commit) and merges, on the scratch origin. */
const GH = `#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const G = process.env.AXF_PROVE_GH_DIR; const ORIGIN = process.env.AXF_PROVE_ORIGIN;
const argv = process.argv.slice(2);
mkdirSync(G, { recursive: true });
appendFileSync(join(G, 'log'), argv.join(' ') + '\\n');
const opt = (name) => { const i = argv.indexOf('--' + name); return i >= 0 ? String(argv[i + 1] ?? '') : ''; };
const git = (...a) => execFileSync('git', ['--git-dir', ORIGIN, ...a], { encoding: 'utf8' }).trim();
const head = (branch) => { try { return git('rev-parse', '--verify', '-q', 'refs/heads/' + branch); } catch { return ''; } };
const readPr = (n) => { try { return Object.fromEntries(readFileSync(join(G, 'pr-' + n), 'utf8').split('\\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])); } catch { return null; } };
const writePr = (n, pr) => writeFileSync(join(G, 'pr-' + n), Object.entries(pr).map(([k, v]) => k + '=' + v).join('\\n') + '\\n');
const prs = () => readdirSync(G).filter((f) => /^pr-\\d+$/.test(f)).map((f) => ({ number: Number(f.slice(3)), ...readPr(f.slice(3)) }));
const url = (n) => 'https://github.com/stand-in/proof/pull/' + n;
const out = (v) => { process.stdout.write(typeof v === 'string' ? v + '\\n' : JSON.stringify(v) + '\\n'); process.exit(0); };
const die = (m) => { process.stderr.write(m + '\\n'); process.exit(1); };
/** CI for a commit: the repo's own check, run once on that exact commit. "<id> <exit>" then its output. */
function ci(sha) {
  const f = join(G, 'ci-' + sha);
  if (!existsSync(f)) {
    const dir = mkdtempSync(join(tmpdir(), 'prove-ci-'));
    try {
      execFileSync('bash', ['-c', 'git --git-dir "$0" archive "$1" | tar -x -C "$2"', ORIGIN, sha, dir]);
      const r = spawnSync('node', ['check.mjs'], { cwd: dir, encoding: 'utf8' });
      const id = readdirSync(G).filter((n) => n.startsWith('run-')).length + 9001;
      writeFileSync(join(G, 'run-' + id), sha + '\\n');
      writeFileSync(f, id + ' ' + (r.status ?? 1) + '\\n' + (r.stdout || '') + (r.stderr || ''));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const text = readFileSync(f, 'utf8'); const [first, ...log] = text.split('\\n'); const [id, code] = first.split(' ');
  return { id: Number(id), ok: code === '0', log: log.join('\\n') };
}
const [a, b, c] = argv;
if (a === 'pr' && b === 'list') {
  const search = opt('search').replace(/^head:/, '');
  const open = prs().filter((p) => p.state === 'OPEN' && (search ? p.head.startsWith(search) : p.head === opt('head') && (!opt('base') || p.base === opt('base'))));
  out(open.map((p) => ({ number: p.number, url: url(p.number), headRefName: p.head })));
}
if (a === 'pr' && b === 'create') {
  if (!head(opt('head'))) die('the head branch ' + opt('head') + ' is not on origin');
  const n = Math.max(100, ...prs().map((p) => p.number)) + 1;
  writePr(n, { head: opt('head'), base: opt('base'), state: 'OPEN', merge: '', oid: '', title: opt('title').replace(/\\n/g, ' ') });
  out(url(n));
}
if (a === 'workflow' && b === 'run') process.exit(0);
if (a === 'run' && b === 'list') {
  const sha = head(opt('branch'));
  if (!sha) out([]);
  const r = ci(sha);
  out([{ databaseId: r.id, status: 'completed', conclusion: r.ok ? 'success' : 'failure', url: 'https://github.com/stand-in/proof/actions/runs/' + r.id, headSha: sha }]);
}
if (a === 'run' && b === 'view') {
  const sha = readFileSync(join(G, 'run-' + c), 'utf8').trim(); const r = ci(sha);
  if (argv.includes('--log-failed')) out(r.ok ? '' : r.log.split('\\n').filter(Boolean).map((l) => 'checks\\tnode check.mjs\\t' + l).join('\\n'));
  out({ jobs: [{ name: 'checks', conclusion: r.ok ? 'success' : 'failure' }] });
}
if (a === 'pr' && b === 'view') {
  const pr = readPr(c); if (!pr) die('no pull request ' + c);
  out({ state: pr.state, baseRefName: pr.base, headRefName: pr.head, headRefOid: pr.oid || head(pr.head), mergeCommit: pr.merge ? { oid: pr.merge } : null, mergeable: 'MERGEABLE' });
}
if (a === 'pr' && b === 'merge') {
  const pr = readPr(c); if (!pr || pr.state !== 'OPEN') die('pull request ' + c + ' is not open');
  const at = head(pr.head); const want = opt('match-head-commit');
  if (want && want !== at) die('head commit ' + at.slice(0, 8) + ' does not match ' + want.slice(0, 8));
  const dir = mkdtempSync(join(tmpdir(), 'prove-merge-'));
  try {
    const g = (...x) => execFileSync('git', ['-c', 'user.name=stand-in', '-c', 'user.email=stand-in@example.invalid', '-C', dir, ...x], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    execFileSync('git', ['clone', '-q', '--branch', pr.base, ORIGIN, dir], { stdio: 'ignore' });
    try { g('merge', '-q', '--no-ff', '-m', 'Merge pull request #' + c + ' from ' + pr.head, 'origin/' + pr.head); } catch (e) { die('merge conflict: ' + String(e.stderr || e.message).split('\\n')[0]); }
    g('push', '-q', 'origin', pr.base);
    writePr(c, { ...pr, state: 'MERGED', merge: g('rev-parse', 'HEAD'), oid: at });
  } finally { rmSync(dir, { recursive: true, force: true }); }
  process.exit(0);
}
if (a === 'pr' && b === 'close') { const pr = readPr(c); if (pr && pr.state === 'OPEN') writePr(c, { ...pr, state: 'CLOSED' }); process.exit(0); }
if (a === 'api') {
  const sha = (b.match(/commits\\/([0-9a-f]+)\\/statuses/) || [])[1] || '';
  // as GitHub does: every status names who wrote it (the sandbox gate's answer is written by github-actions[bot])
  try { const [state, by, ...words] = readFileSync(join(G, 'status-' + sha), 'utf8').trim().split('\\n'); out([{ context: 'Sandbox approval (Brett)', state, description: words.join(' '), creator: { login: by } }]); } catch { out([]); }
}
die('the stand-in for gh does not know: ' + argv.join(' '));
`;

/** The host launcher, stood in for (without --claude real): it does what the step's brief says, as a run would. */
const LAUNCHER = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf('--' + name); return i >= 0 ? String(argv[i + 1] ?? '') : ''; };
const HD = process.env.AXF_HEADLESS_DIR; const name = opt('name'); const brief = readFileSync(opt('brief'), 'utf8');
appendFileSync(join(HD, 'launches'), name + '\\n');
writeFileSync(join(HD, name + '.brief'), brief);
const said = [];
// a step: "Append exactly this line to the end of \`file\` …: \`line\`"
const add = brief.match(/Append exactly this line to the end of \`([^\`]+)\`[^:]*: \`([^\`]+)\`/);
if (add && !/Failing log/.test(brief)) {
  const was = existsSync(add[1]) ? readFileSync(add[1], 'utf8') : '';
  writeFileSync(add[1], was + (was && !was.endsWith('\\n') ? '\\n' : '') + add[2] + '\\n');
  said.push('added the line to ' + add[1]);
}
// the step said by voice: "the voice proof line" and "the voice proof file" are what the repo's readme says they are
if (/voice proof line/i.test(brief) && !/Failing log/.test(brief) && existsSync('README.md')) {
  const readme = readFileSync('README.md', 'utf8');
  const file = (readme.match(/The voice proof file is \`([^\`]+)\`/) || [])[1]; const line = (readme.match(/The voice proof line is exactly:\\s+\`([^\`]+)\`/) || [])[1];
  if (file && line) { const was = existsSync(file) ? readFileSync(file, 'utf8') : ''; writeFileSync(file, was + (was && !was.endsWith('\\n') ? '\\n' : '') + line + '\\n'); said.push('added the voice proof line to ' + file); }
}
// a fix run: the failing log names each bad line; they are removed, and nothing else is changed
for (const m of brief.matchAll(/FAILED (proof\\/[\\w.-]+) line \\d+ is not a proof line: ("(?:[^"\\\\\\\\]|\\\\\\\\.)*")/g)) {
  const bad = JSON.parse(m[2]);
  if (!existsSync(m[1])) continue;
  const lines = readFileSync(m[1], 'utf8').split('\\n');
  if (lines.includes(bad)) { writeFileSync(m[1], lines.filter((l) => l !== bad).join('\\n')); said.push('removed the bad line from ' + m[1]); }
}
writeFileSync(opt('log'), name + ' said: ' + (said.join('; ') || 'nothing to do') + '\\n');
const wait = async () => { while (existsSync(join(HD, 'hold')) && !existsSync(join(HD, 'go-' + name))) await new Promise((r) => setTimeout(r, 50)); };
await wait();
appendFileSync(join(HD, 'events.jsonl'), JSON.stringify({ event: 'session-end', name, exit: 0, at: new Date().toISOString().replace(/\\.\\d+Z$/, 'Z') }) + '\\n'); // axf-data: not data (the stand-in writes the launcher's own end line, in a scratch folder that is removed)
`;

/* ================================================================== the stage */

/** A throwaway Postgres 16 with the database walls, as the installer makes one. Returns { url, stop }. */
async function postgres(tag, log) {
  const port = await freePort();
  const name = `amberx-prove-${tag}`;
  const secret = randomBytes(12).toString('hex');
  const login = randomBytes(12).toString('hex');
  must('docker', ['run', '-d', '--rm', '--name', name, '-e', `POSTGRES_PASSWORD=${secret}`, '-p', `127.0.0.1:${port}:5432`, 'postgres:16-alpine']);
  const stop = () => { sh('docker', ['rm', '-f', name]); };
  try {
    const psql = (db, sql, more = []) => must('docker', ['exec', '-i', name, 'psql', '-q', '-X', '--set', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db, ...more], { input: sql });
    // Probe over TCP: the image's entrypoint first runs a socket-only init server and then restarts it,
    // so a socket probe can pass against the init server and the next psql finds the socket gone.
    for (let i = 0; ; i++) { if (sh('docker', ['exec', name, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-c', 'SELECT 1']).status === 0) break; if (i > 120) throw new Error('the throwaway Postgres did not start in a minute'); await sleep(500); }
    psql('postgres', `CREATE ROLE prove_login LOGIN PASSWORD '${login}'; CREATE DATABASE prove OWNER prove_login; REVOKE ALL ON DATABASE prove FROM PUBLIC;`);
    psql('prove', readFileSync(join(HERE, 'framework/core/amberx-db-schema.sql'), 'utf8'), ['-v', 'login=prove_login']);
    log('a throwaway Postgres 16 with the database walls is up (its own container, removed afterwards)');
    return { url: `postgresql://prove_login:${login}@127.0.0.1:${port}/prove`, stop, name };
  } catch (e) { stop(); throw e; }
}

/**
 * Everything the drill stands on. `o`: { log, claude: 'real' | '', keep }.
 * Returns the handles: run / voice / page (the console, signed), pass / passKilled (the pipeline's host), restartConsole,
 * git, the folders, and close().
 */
export async function stage(o = {}) {
  const log = o.log ?? (() => undefined);
  const tag = randomBytes(4).toString('hex');
  const tmp = mkdtempSync(join(tmpdir(), 'axf-prove-'));
  const closers = [];
  const close = async () => { for (const c of closers.reverse()) { try { await c(); } catch { /* the rest is still closed */ } } if (!o.keep) rmSync(tmp, { recursive: true, force: true }); };
  try {
    const pg = await postgres(tag, log);
    closers.push(pg.stop);

    // the new console: this checkout's own host, as its own process
    const secret = randomBytes(24).toString('hex');
    const consolePort = await freePort();
    const consoleEnv = { ...process.env, AMBERX_DATABASE_URL: pg.url, AMBERX_WALL_SECRET: secret, AMBERX_TRUST_WALL: '1', AMBERX_SHA: 'prove', AMBERX_SANDBOX: '', AMBERX_DOMAIN: '', PORT: String(consolePort), AMBERX_FILES_URL: '', AMBERX_FILES_SECRET: '', AMBERX_MCP_TOKEN: '' };
    let consoleProc = null;
    const consoleLog = join(tmp, 'console.log');
    const host = `127.0.0.1:${consolePort}`;
    const signed = (user) => { const ts = Math.floor(Date.now() / 1000); return { 'x-auth-via': 'session', 'x-auth-user': user, 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': `v1.${ts}.${createHmac('sha256', secret).update(['v1', ts, user, 'admin', '*', host].join('|')).digest('hex')}` }; };
    const ask = async (method, path, body, user = 'brett') => {
      const res = await fetch(`http://${host}${path}`, { method, headers: { 'content-type': 'application/json', accept: 'application/json', ...signed(user) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60_000) });
      return res.json().catch(() => ({ ok: false, code: 'failed', message: `the console answered ${res.status} with no answer` }));
    };
    const startConsole = async () => {
      consoleProc = spawn('npx', ['-y', 'tsx', join(HERE, 'apps/devconsole/server/main.ts')], { cwd: HERE, env: consoleEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      const take = (d) => appendFileSync(consoleLog, d);
      consoleProc.stdout.on('data', take); consoleProc.stderr.on('data', take);
      for (let i = 0; ; i++) {
        try { const h = await ask('GET', '/api/health'); if (h.ok === true && h.database === 'ready') return h; } catch { /* not up yet */ }
        if (consoleProc.exitCode !== null) throw new Error(`the console ended at its start: ${readFileSync(consoleLog, 'utf8').trim().split('\n').slice(-4).join(' | ')}`);
        if (i > 240) throw new Error('the console did not answer in two minutes');
        await sleep(500);
      }
    };
    const killConsole = async () => { if (!consoleProc || consoleProc.exitCode !== null) return; const p = consoleProc; try { process.kill(-p.pid, 'SIGKILL'); } catch { p.kill('SIGKILL'); } for (let i = 0; i < 100 && p.exitCode === null && p.signalCode === null; i++) await sleep(50); };
    closers.push(killConsole);
    await startConsole();
    log('the new console is up: this checkout\'s own host, behind the sign-in wall, on that Postgres');

    // the pipeline's door: a loopback address that signs each call the way the wall does (the secret stays in this process)
    const proxy = createServer((req, res) => {
      const chunks = [];
      req.on('data', (d) => chunks.push(d));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const fwd = request({ host: '127.0.0.1', port: consolePort, path: req.url, method: req.method, headers: { host, 'content-type': req.headers['content-type'] ?? 'application/json', accept: req.headers.accept ?? '*/*', 'content-length': body.length, ...signed(String(req.headers['x-prove-user'] ?? 'pipeline')) } }, (up) => {
          const { 'content-security-policy': _csp, ...rest } = up.headers;
          res.writeHead(up.statusCode ?? 502, rest); up.pipe(res);
        });
        fwd.on('error', () => { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'failed', message: 'the console does not answer' })); });
        fwd.end(body);
      });
    });
    await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
    closers.push(() => new Promise((r) => proxy.close(r)));
    const door = `http://127.0.0.1:${proxy.address().port}`;

    // the old console's address: a port where nothing may ever arrive
    const old = { hits: [] };
    const oldServer = createServer((req, res) => { old.hits.push(`${req.method} ${req.url}`); req.socket.destroy(); res.destroy(); });
    await new Promise((r) => oldServer.listen(0, '127.0.0.1', r));
    const oldPort = oldServer.address().port;
    closers.push(() => new Promise((r) => oldServer.close(r)));

    // the host: a repo with an origin, the builds' folder, the stand-ins
    const [origin, scr, hd, pv1, gh] = ['origin.git', 'repo', 'headless', 'pv1', 'gh-state'].map((n) => join(tmp, n));
    const gitId = ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid'];
    const git = (...a) => must('git', [...gitId, '-C', scr, ...a]);
    must('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    must('git', ['clone', '-q', origin, scr]);
    mkdirSync(join(scr, 'proof')); mkdirSync(hd); mkdirSync(gh); mkdirSync(join(scr, '_claude/builds/proof'), { recursive: true });
    writeFileSync(join(scr, 'check.mjs'), CHECK);
    writeFileSync(join(scr, 'README.md'), '# The proof repo\n\nA scratch repo for the proof of the new console\'s pipeline. Its check: `node check.mjs`.\n');
    writeFileSync(join(scr, 'proof/tap.md'), '# Made by a tap\n\n');
    writeFileSync(join(scr, 'proof/voice.md'), '# Made by voice\n\n');
    writeFileSync(join(scr, '_claude/builds/proof/devconsole-pipeline.md'), '# Proof builds of the new console\'s pipeline\n\n');
    git('add', '-A'); git('commit', '-qm', 'the proof repo'); git('push', '-q', 'origin', 'HEAD:main');
    const file = (name, text) => { const f = join(tmp, name); writeFileSync(f, text); chmodSync(f, 0o755); return f; };
    const ghBin = file('gh.mjs', GH.replace('#!/usr/bin/env node', `#!${process.execPath}`));
    const launcherJs = file('launcher.mjs', LAUNCHER);
    const launcher = file('launcher.sh', `#!/usr/bin/env bash\nexec "${process.execPath}" "${launcherJs}" "$@"\n`);
    const real = o.claude === 'real';
    const passEnv = {
      ...process.env,
      AXF_PIPELINE_DOOR: door, AXF_PIPELINE_OLD: `http://127.0.0.1:${oldPort}`, AXF_PIPELINE_ENV: join(tmp, 'no.env'), AXF_PIPELINE_LOCK: join(tmp, 'pass.lock'),
      AXF_PIPELINE_V1_DIR: pv1, AXF_PIPELINE_REPO: scr, AXF_PIPELINE_GH: ghBin, AXF_PROVE_GH_DIR: gh, AXF_PROVE_ORIGIN: origin,
      AXF_PIPELINE_HEADLESS: real ? join(HERE, 'deploy/claude-headless.sh') : launcher, ...(real ? { AXF_PIPELINE_WORKERS: join(HERE, 'deploy/claude-workers.mjs'), AXF_GITHUB_KEY: 'off', AXF_WATCH_LIVE: 'off', AXF_AGENT_BOOK: 'off' } : { AXF_HEADLESS_DIR: hd, AXF_PIPELINE_WORKERS: 'off' }),
      AXF_PIPELINE_SPLITTER: 'off', AXF_RULES_URL: 'off', AXF_PIPELINE_ALERT_TOOL: '', AXHUB_TOKEN: '',
      AXF_PIPELINE_GATE: 'on', GATE_MERGE: 'off',                 // the gate is there; the drill plays Brett, and the pipeline merges the commit he approved
      AXF_PIPELINE_LOAD_HEAVY: '1000000', AXF_PIPELINE_MEM_LOW: '0',  // never slow this host's real runs
      GIT_AUTHOR_NAME: 'proof', GIT_AUTHOR_EMAIL: 'proof@example.invalid', GIT_COMMITTER_NAME: 'proof', GIT_COMMITTER_EMAIL: 'proof@example.invalid',
    };
    const drive = join(PIPELINE, 'drive.py');
    const passLog = join(tmp, 'passes.log');
    /** One pass of the pipeline's host, as its own process (what cron runs). Its exit code. */
    const pass = () => new Promise((done) => {
      const p = spawn('python3', [drive, 'pass'], { env: passEnv, cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
      const t = setTimeout(() => p.kill('SIGKILL'), 600_000);
      p.on('close', (code) => { clearTimeout(t); appendFileSync(passLog, `--- pass (exit ${code})\n${out}`); done(code ?? 1); });
    });
    /** A pass that is killed (SIGKILL, its whole group) after `ms`: the host process going away in the middle of its work. */
    const passKilled = (ms) => new Promise((done) => {
      const p = spawn('python3', [drive, 'pass'], { env: passEnv, cwd: HERE, stdio: 'ignore', detached: true });
      const t = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* it ended first */ } }, ms);
      p.on('close', (code, signal) => { clearTimeout(t); appendFileSync(passLog, `--- pass killed after ${ms} ms (${signal ?? `exit ${code}`})\n`); done(signal === 'SIGKILL'); });
    });
    const run = (command, args = {}, user = 'brett') => ask('POST', '/api/shell/run', { command, args }, user);
    const voice = (text) => ask('POST', '/api/shell/voice', { text });
    return {
      tmp, log, door, host: `http://${host}`, old, origin, scr, hd: real ? '/var/tmp/axf-headless' : hd, pv1, gh, real, passEnv, passLog, consoleLog, secret,
      run, voice, ask, pass, passKilled, git,
      restartConsole: async () => { await killConsole(); await startConsole(); },
      consoleUp: async () => { try { return (await ask('GET', '/api/health')).ok === true; } catch { return false; } },
      close,
    };
  } catch (e) { await close(); throw e; }
}

/* ================================================================== the road */

const TAP_LINE = '- proof tap: made by a tap on the page and built by the new pipeline.';
const VOICE_LINE = '- proof voice: said on the phone and built by the new pipeline.';
const BAD_LINE = 'BROKEN ON PURPOSE by the proof drill';
const README = `# The proof repo

A scratch repo for the proof of the new console's pipeline. Its check: \`node check.mjs\`.

The voice proof file is \`proof/voice.md\`. The voice proof line is exactly:

\`${VOICE_LINE}\`
`;

/** Every action (a button, a menu item) of a page@1 document. */
function actionsOf(page) {
  const out = [];
  (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (typeof v.command === 'string') out.push(v); Object.values(v).forEach(walk); } })(page);
  return out;
}

/**
 * A real browser on the console (Chromium at a phone's size, with touch), when a Playwright package is on this machine
 * (`PLAYWRIGHT_PKG` = the folder of its package.json, or one of the usual places). Null without one.
 */
export async function browserOn(s, dir, env = process.env) {
  const { createRequire } = await import('node:module');
  let chromium = null;
  for (const pkg of [env.PLAYWRIGHT_PKG, join(HERE, 'apps/devconsole/node_modules/playwright'), join(HERE, 'node_modules/playwright'), '/root/expense-tracker/node_modules/playwright'].filter(Boolean)) {
    try { chromium = createRequire(join(pkg, 'package.json'))('playwright').chromium; break; } catch { /* the next place */ }
  }
  if (!chromium) return null;
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const sizes = { phone: { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true }, desktop: { viewport: { width: 1440, height: 900 } } };
  const phone = await (await browser.newContext(sizes.phone)).newPage();
  const errors = [];
  phone.on('pageerror', (e) => errors.push(String(e)));
  const show = async (page, commands) => { for (const [c, args] of commands) await s.run(c, args ?? {}); await page.goto(`${s.door}/`, { waitUntil: 'networkidle' }); await page.waitForTimeout(400); };
  return {
    phone, errors,
    /** Build Studio's page in the phone, at a section. */
    studio: async (to = 'plans') => { await show(phone, [[`${BS}.open`], [`${BS}.go`, { to }]]); return phone.locator('[data-axf-page="build-studio"]').first(); },
    /** A picture of what the console shows now, at a phone's and a laptop's size, light and dark where asked. */
    shot: async (name, commands, o = {}) => {
      const out = [];
      for (const [size, opts] of Object.entries(sizes)) {
        const ctx = await browser.newContext({ ...opts, colorScheme: o.dark ? 'dark' : 'light' });
        const page = await ctx.newPage();
        await show(page, commands);
        const file = join(dir, `${size}-${o.dark ? 'dark' : 'light'}-${name}.png`);
        await page.screenshot({ path: file, fullPage: size === 'phone' });
        out.push(file);
        await ctx.close();
      }
      return out;
    },
    close: () => browser.close(),
  };
}

/**
 * The whole practice on a stage. `o`: { stage, log, verbose, browser (browserOn's, or null) }. Returns { checks: [{ name, ok, detail }], facts }.
 */
export async function drill(o) {
  const s = o.stage;
  const log = o.log ?? (() => undefined);
  const checks = [];
  const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail: ok ? '' : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 900) }); log(`${ok ? 'ok    ' : 'FAILED'}  ${name}${ok || !detail ? '' : `: ${checks[checks.length - 1].detail}`}`); };
  const facts = {};
  const real = s.real;
  const gap = real ? 15_000 : 150;
  const runMax = real ? 100 : 60;              // looks while a run is going (real: 25 minutes)
  const plan = async (id) => (await s.run(`${BS}.plan`, { id, by: 'proof' })).plan ?? {};
  const main = (file) => { const r = sh('git', ['--git-dir', s.origin, 'show', `main:${file}`]); return r.status === 0 ? r.stdout : ''; };
  const live = async () => (await s.run(`${PL}.status`, { by: 'proof' })).passes?.live ?? {};
  const ended = (name) => { const f = join(s.hd, 'events.jsonl'); return existsSync(f) && readFileSync(f, 'utf8').split('\n').some((l) => l.includes('"session-end"') && l.includes(`"name":"${name}"`) && Date.parse((l.match(/"at":"([^"]+)"/) ?? [])[1] ?? '') >= t0 - 2000); };
  const t0 = Date.now();
  const runName = (p, step) => `pv1-${p}-${step}`.slice(0, 48);
  /** Brett's answer in the sandbox, for the exact commit of a build's pull request. */
  const gate = (pr, state, words, by = 'github-actions[bot]') => { const text = readFileSync(join(s.gh, `pr-${pr}`), 'utf8'); const head = (text.match(/^head=(.*)$/m) ?? [])[1]; const sha = must('git', ['--git-dir', s.origin, 'rev-parse', `refs/heads/${head}`]); writeFileSync(join(s.gh, `status-${sha}`), `${state}\n${by}\n${words}\n`); return sha; };
  /** Passes until `cond()` holds (a look between each). */
  const until = async (cond, max = 30, wait = gap) => { for (let i = 0; i < max; i++) { if (await cond()) return true; await s.pass(); if (await cond()) return true; await sleep(wait); } return false; };

  writeFileSync(join(s.scr, 'README.md'), README);
  s.git('add', '-A'); s.git('commit', '-qm', 'what the voice proof line is'); s.git('push', '-q', 'origin', 'HEAD:main');

  /* 1. the old console is gone; the new one takes the driver and switches its pipeline on */
  const before = await s.run(`${BS}.driver`, { by: 'proof' });
  check('at the start the new Build Studio does not drive, and its pipeline is off', before.driver?.on === false && (await s.run(`${PL}.switch`, { by: 'proof' })).on === false, before.driver);
  check('a pass before the switch does nothing at all', (await s.pass()) === 0 && !(await live()).at && !existsSync(join(s.pv1, 'worktrees')));
  const state = { ok: true, rev: 1, items: [], queue: [], control: { paused: false }, pipeline: { id: 'none', label: 'No pipeline', built: false, state: 'off', note: '' }, apps: [] };
  await s.run(`${BS}.driver.sync`, { state, by: 'proof' });
  const took = await s.run(`${BS}.driver.take`, { confirm: true, by: 'proof' });
  const on = await s.run(`${PL}.on`, { confirm: true, by: 'proof' });
  check('with the old pipeline off, the driver is handed to the new Build Studio and its pipeline is switched on', took.switched === true && on.switched === true, [took.said, on.said]);
  // this practice proves the sandbox gate's path (parked until Brett approves the exact commit), so it switches the
  // Pipeline setting sandboxGate on (off by default: then a build lands on green CI)
  const gateOn = await s.run('amberx.settings.set', { owner: PL, key: 'sandboxGate', value: true });
  check('the sandbox gate is switched on in the Pipeline\'s settings, and the host reads it', gateOn?.ok !== false && (await s.run(`${PL}.switch`, { by: 'proof' })).settings?.sandboxGate === true, gateOn);
  await s.pass();
  const hello = await s.run(`${BS}.pipeline.status`, { by: 'proof' });
  const first = await s.run(`${PL}.status`, { by: 'proof' });
  check('the first pass says hello: Build Studio shows this pipeline, and the old console did not have to answer', hello.pipeline?.id === 'pipeline' && ['ready', 'working'].includes(first.state) && first.passes?.live?.rules?.count > 0, [hello.pipeline, first.said]);

  // one build at a time, so the two plans are told apart: the first is killed in the middle, the second broken on purpose
  const one = await s.run(`${BS}.builds-at-once`, { value: 1, by: 'proof' });
  check('builds at once is set to one for the practice (the brake Build Studio keeps)', one.ok === true, one.message);

  /* 2. a plan by a tap: the page's own buttons, pressed as the page presses them (command + args + the form's fields) */
  const stepText = `Append exactly this line to the end of \`proof/tap.md\`: \`${TAP_LINE}\` Change nothing else.`;
  let a = '';
  const web = o.browser ?? null;
  if (web) {
    // real taps, in a real browser at a phone's size: the nav, the New plan field, Add plan, the New step field, Add step, To the queue
    const bs = await web.studio('plans');
    const at = (suffix) => bs.locator(`[data-axf-target$="${suffix}"]`).first();
    const tap = async (loc) => { await loc.scrollIntoViewIfNeeded(); await loc.tap(); await web.phone.waitForTimeout(600); };
    const box = async (loc) => { const r = await loc.boundingBox(); return r ? Math.min(r.width, r.height) : 0; };
    let how = '';
    try {
      await at('setting:new-plan-title').fill('Proof by a tap');
      const small = [await box(at('button:new-plan-add'))];
      await tap(at('button:new-plan-add'));
      a = ((await s.run(`${BS}.plans`, { by: 'proof' })).plans ?? []).find((p) => p.title === 'Proof by a tap')?.id ?? '';
      await at('setting:step-add-title').fill(stepText);
      small.push(await box(at('button:step-add-add')));
      await tap(at('button:step-add-add'));
      small.push(await box(at('button:plan-acts-queue')));
      await tap(at('button:plan-acts-queue'));
      if ((await plan(a)).status !== 'queued') await tap(at('button:plan-acts-queue'));   // a toolbar button on touch: the first tap arms it, the second runs it
      facts.tapTargets = small.map((n) => Math.round(n));
    } catch (e) { how = e instanceof Error ? e.message.split('\n')[0] : String(e); }
    const pA = a ? await plan(a) : {};
    check('by a tap, in a real browser at a phone\'s size (Chromium, touch): the New plan field and Add plan, the New step field and Add step, and To the queue make the plan and send it; nothing breaks on the page', pA.status === 'queued' && pA.steps?.length === 1 && pA.steps[0].title.includes(TAP_LINE) && !web.errors.length, [how, pA.status, web.errors.slice(0, 2)]);
    check('each of those buttons is at least 44 px to tap on the phone', (facts.tapTargets ?? []).length === 3 && facts.tapTargets.every((n) => n >= 44), facts.tapTargets);
  } else {
    const page0 = await s.run(`${BS}.screen`, { width: 412 });
    const toPlans = actionsOf(page0).find((x) => x.command === `${BS}.go` && x.args?.to === 'plans');
    if (toPlans) await s.run(toPlans.command, toPlans.args);
    const page1 = await s.run(`${BS}.screen`, { width: 412 });
    const addPlan = actionsOf(page1).find((x) => x.command === `${BS}.plan.add`);
    const madeA = addPlan ? await s.run(addPlan.command, { ...(addPlan.args ?? {}), title: 'Proof by a tap', type: '', app: '' }) : {};
    a = madeA.plan?.id ?? '';
    const page2 = await s.run(`${BS}.screen`, { width: 412 });
    const addStep = actionsOf(page2).find((x) => x.command === `${BS}.step.add` && x.args?.id === a);
    const stepA = addStep ? await s.run(addStep.command, { ...addStep.args, title: stepText }) : {};
    const page3 = await s.run(`${BS}.screen`, { width: 412 });
    const send = actionsOf(page3).find((x) => x.command === `${BS}.queue` && x.args?.id === a);
    const sentA = send ? await s.run(send.command, send.args) : {};
    check('by a tap: Plans in the nav bar, New plan, Add step and To the queue are buttons of Build Studio\'s page (a phone\'s width), and pressing them makes the plan and sends it', !!toPlans && !!addPlan && !!addStep && !!send && madeA.ok && stepA.ok && sentA.ok && (await plan(a)).status === 'queued', [madeA.message, stepA.message, sentA.message]);
  }
  const sa = (await plan(a)).steps?.[0]?.id ?? '';

  /* 3. a plan by voice: the phone's road */
  const v1 = await s.voice('new plan Proof by voice');
  const b = v1.plan?.id ?? '';
  const v2 = await s.voice('add step append the voice proof line to the voice proof file as the readme says to proof by voice');
  const v3 = await s.voice('queue plan proof by voice');
  check('by voice: "new plan …", "add step … to …" and "queue plan …" make the second plan and send it', v1.ok && v1.command === `${BS}.plan.add` && v2.ok && v2.command === `${BS}.step.add` && v3.ok && (await plan(b)).status === 'queued' && (await plan(b)).steps?.length === 1, [v1.message ?? v1.said, v2.message ?? v2.said, v3.message ?? v3.said]);
  const sb = (await plan(b)).steps?.[0]?.id ?? '';
  const shots = [];
  const picture = async (name, commands, more) => { if (web) shots.push(...await web.shot(name, commands, more)); };
  const studioAt = (to) => [[`${BS}.open`], [`${BS}.go`, { to }]];
  const pipelineAt = [['amberx.open', { app: 'pipeline' }], [`${PL}.open`]];
  await picture('01-two-plans-sent', studioAt('plans'));

  /* 4. the first is taken and split; its step starts */
  if (!real) writeFileSync(join(s.hd, 'hold'), '');
  await s.pass();
  let pa = await plan(a);
  check('the first plan is taken from the queue and split, and its step starts in a run; the second waits its turn', pa.status === 'building' && pa.steps?.[0]?.status === 'running' && /split/.test(JSON.stringify(pa.build ?? {})) && (await plan(b)).status === 'queued', [pa.status, pa.steps?.[0]?.result, pa.build?.pipeline]);
  const briefA = join(s.pv1, 'briefs', `${a}-${sa}.md`);
  const briefText = existsSync(briefA) ? readFileSync(briefA, 'utf8') : '';
  check('the step\'s brief carries the rules every build follows, the step and the one file the splitter found in its words', /Rules every build follows/.test(briefText) && briefText.includes(TAP_LINE) && /\n- proof\/tap\.md\n/.test(briefText) && /Done means:/.test(briefText), briefText.slice(0, 300) || `no brief at ${briefA}`);

  await picture('02-first-building', studioAt('builds'));

  /* 5. the pipeline is killed in the middle of the step */
  let killed = false;
  for (const ms of [450, 300, 200, 120]) { if (await s.passKilled(ms)) { killed = true; facts.killedAfterMs = ms; break; } }
  check('a pass is killed half way through its work (SIGKILL, the whole process group)', killed);
  await s.restartConsole();
  pa = await plan(a);
  const again = await s.run(`${PL}.status`);
  check('the console itself is killed and started again: the build, its running step, the switch and the driver are all still there (Postgres)', pa.status === 'building' && pa.steps?.[0]?.status === 'running' && again.on === true && again.driver?.on === true, [pa.status, pa.steps?.[0]?.status, again.said]);
  if (!real) writeFileSync(join(s.hd, `go-${runName(a, sa)}`), '');
  let runEnded = false;
  for (let i = 0; i < runMax * (real ? 1 : 4); i++) { if (ended(runName(a, sa))) { runEnded = true; break; } await sleep(real ? gap : 50); }
  check('the step\'s run went on while the pipeline was down, and ended', runEnded, `no end line for ${runName(a, sa)}`);
  const builtA = await until(async () => ['built', 'failed', 'landed'].includes((await plan(a)).status), 20);
  pa = await plan(a);
  const prA = Number(pa.build?.pr?.number) || 0;
  check('the next passes carry on: the ended run is collected, the pull request opened, and the checks pass', builtA && pa.status === 'built' && pa.steps[0].status === 'done' && String(pa.steps[0].files) === 'proof/tap.md' && prA > 0, [pa.status, pa.steps?.[0]?.result, pa.build?.pipeline?.note]);
  const ciA = existsSync(s.gh) ? readdirSync(s.gh).filter((f) => f.startsWith('ci-')).map((f) => readFileSync(join(s.gh, f), 'utf8')) : [];
  check('the check that passed was really run on the pushed commit (the repo\'s own check, by the stand-in for CI)', ciA.length === 1 && / 0\n/.test(ciA[0]) && /every proof file is clean/.test(ciA[0]), ciA);
  let lv = await live();
  check('built, it waits for Brett in the sandbox: parked, not stuck, and nothing is merged', (lv.parked ?? []).some((p) => p.id === a) && !(lv.stuck ?? []).length && !main('proof/tap.md').includes(TAP_LINE), lv);
  await picture('03-built-waiting-for-brett', pipelineAt);
  gate(prA, 'pending', 'Waiting for Brett in the sandbox (parked, no time cap)');
  await s.pass(); await s.pass();
  check('shown to him and not answered yet, it stays parked however many passes are made', (await plan(a)).status === 'built' && !main('proof/tap.md').includes(TAP_LINE));
  // an approval somebody else wrote (not the gate's own writer) is no approval: the build stays parked, nothing merges
  gate(prA, 'success', 'Brett approved this exact commit in the sandbox', 'amberx-server-token');
  await s.pass(); await s.pass();
  check('an approval written by anybody but the sandbox gate (github-actions[bot]) is not trusted: still parked, nothing merged', (await plan(a)).status === 'built' && !main('proof/tap.md').includes(TAP_LINE), [(await plan(a)).status, (await plan(a)).build?.pipeline?.note]);
  gate(prA, 'success', 'Brett approved this exact commit in the sandbox');
  const landedA = await until(async () => (await plan(a)).status === 'landed', 8);
  check('approved: that exact commit is merged, and the build is landed', landedA && main('proof/tap.md').includes(TAP_LINE) && !existsSync(join(s.pv1, 'worktrees', a)), [(await plan(a)).status, (await plan(a)).build?.pipeline?.note]);

  /* 6. the second is broken on purpose, and the pipeline fixes it */
  if (!real) rmSync(join(s.hd, 'hold'), { force: true });
  const startedB = await until(async () => (await plan(b)).steps?.[0]?.status === 'running' || (await plan(b)).steps?.[0]?.status === 'done', 6);
  let endedB = false;
  for (let i = 0; i < runMax * (real ? 1 : 4); i++) { if (ended(runName(b, sb))) { endedB = true; break; } await sleep(real ? gap : 50); }
  check('the second plan (the one made by voice) is taken when the first has landed, and its run ends', startedB && endedB, [(await plan(b)).status, (await plan(b)).steps?.[0]?.result]);
  const wtB = join(s.pv1, 'worktrees', b);
  const voiceFile = join(wtB, 'proof/voice.md');
  const didIt = existsSync(voiceFile) && (readFileSync(voiceFile, 'utf8').includes(VOICE_LINE) || sh('git', ['-C', wtB, 'show', 'HEAD:proof/voice.md']).stdout.includes(VOICE_LINE));
  check('the run did what was said by voice: the voice proof line is in the voice proof file', didIt, existsSync(voiceFile) ? readFileSync(voiceFile, 'utf8') : 'no file');
  // broken on purpose, before the pipeline has collected the run: a bad line in the build's own work
  if (existsSync(voiceFile)) appendFileSync(voiceFile, `${BAD_LINE}\n`);
  // Brett approves whatever of this build is shown to him; nothing else is helped along
  const seen = new Set();
  const landedB = await until(async () => {
    const p = await plan(b);
    seen.add(p.status);
    const lvB = await live();
    if ((lvB.fixing ?? []).some((x) => x.id === b)) facts.fixing = lvB.fixing;
    if (p.status === 'built' && p.build?.pr?.number) gate(p.build.pr.number, 'success', 'Brett approved this exact commit in the sandbox');
    return ['landed', 'failed'].includes(p.status);
  }, real ? 120 : 40);
  let pb = await plan(b);
  for (const h of pb.history ?? []) seen.add(h.to);
  const redRun = readdirSync(s.gh).filter((f) => f.startsWith('ci-')).map((f) => readFileSync(join(s.gh, f), 'utf8')).find((t) => t.includes(BAD_LINE)) ?? '';
  check('broken on purpose: the check goes red on its pull request, for the bad line, and the build goes to Fix PR', seen.has('fix-pr') && / 1\n/.test(redRun) && redRun.includes('is not a proof line'), [[...seen], redRun.slice(0, 200)]);
  const fixFile = join(s.pv1, 'briefs', `${b}-fix1.md`);
  const fixBrief = existsSync(fixFile) ? readFileSync(fixFile, 'utf8') : '';
  check('the pipeline starts a fix run by itself, and its brief carries the failing log', fixBrief.includes('Failing log') && fixBrief.includes('is not a proof line') && fixBrief.includes(BAD_LINE), fixBrief ? fixBrief.slice(-400) : `no fix brief at ${fixFile}`);
  const prsB = readdirSync(s.gh).filter((f) => /^pr-\d+$/.test(f)).map((f) => readFileSync(join(s.gh, f), 'utf8')).filter((t) => t.includes(`head=claude/pv1-${b}`));
  check('the fix goes out as its own pull request on the build\'s branch, the check goes green, and the build lands', landedB && pb.status === 'landed' && prsB.length === 2 && prsB.some((t) => new RegExp(`base=claude/pv1-${b}\\n`).test(t)) && prsB.every((t) => /state=MERGED/.test(t)), [pb.status, pb.build?.pipeline?.note, prsB]);
  check('main holds the line said by voice and not the bad line', main('proof/voice.md').includes(VOICE_LINE) && !main('proof/voice.md').includes(BAD_LINE), main('proof/voice.md'));

  /* 7. the proof build: the code that runs after the live switch, on this stage */
  const io = { t: { name: 'the proof console' }, env: {}, log: (l) => { if (o.verbose) log(`        ${l}`); }, repo: s.scr, run: (c, args = {}) => s.run(c, args, 'proof'), must: async (c, args = {}) => { const r = await s.run(c, args, 'proof'); if (r.ok === false) throw new Error(`${c}: ${r.message ?? r.code}`); return r; } };
  const first1 = await s.voice('run the proof build');
  const asked = await s.voice('run the proof build');
  check('by voice: "run the proof build" asks first; said again, it is asked', first1.confirm === true && first1.asked === false && asked.ok && asked.asked === true, [first1.said, asked.said ?? asked.message]);
  await proveTick(io);
  let pf = (await s.run(`${PL}.proof.status`)).run ?? {};
  const c = pf.build?.id ?? '';
  check('the VPS makes its plan through Build Studio and sends it: one step, one file', pf.state === 'building' && !!c && (await plan(c)).status === 'queued' && (await plan(c)).steps?.length === 1 && String((await plan(c)).steps[0].files) === pf.plan?.file, pf);
  await proveTick(io);
  check('a second look makes no second plan', (await s.run(`${BS}.plans`, { q: pf.id, by: 'proof' })).total === 1);
  let proofEnded = false;
  for (let i = 0; i < (real ? 120 : 40) && !proofEnded; i++) {
    await s.pass();
    const p = await plan(c);
    if (p.status === 'built' && p.build?.pr?.number) gate(p.build.pr.number, 'success', 'Brett approved this exact commit in the sandbox');
    await proveTick(io);
    pf = (await s.run(`${PL}.proof.status`)).run ?? {};
    proofEnded = ['passed', 'failed'].includes(pf.state);
    if (!proofEnded) await sleep(gap);
  }
  const st = await s.run(`${PL}.proof.status`);
  check('the proof build goes from the queue to main, every check is said, and the proof passes', pf.state === 'passed' && pf.checks?.length === 7 && pf.checks.every((x) => x.state === 'done') && main(pf.plan.file).includes(pf.plan.line), [pf.state, pf.note, (pf.checks ?? []).map((x) => `${x.id}:${x.state}`)]);
  check('with that, this console says its port is proven, with the build and its pull request', st.done === true && st.proven?.build === c && st.proven?.pr > 0 && /The port is proven/.test(st.said), st.said);
  const pagePl = await s.run(`${PL}.screen`, { width: 412 });
  check('the Pipeline page shows the proof with its seven checks and the word Proven', JSON.stringify(pagePl.blocks?.find((x) => x.id === 'proof') ?? {}).includes('"Proven"') && pagePl.blocks.find((x) => x.id === 'proof').blocks.some((x) => x.id === 'proof-checks' && x.rows.length === 7), pagePl.blocks?.find((x) => x.id === 'proof'));

  await picture('04-all-landed', studioAt('plans'));
  await picture('05-proven', pipelineAt);
  await picture('05-proven', pipelineAt, { dark: true });
  facts.shots = shots;

  /* 8. the end */
  const dir = mkdtempSync(join(tmpdir(), 'prove-main-'));
  let clean = { status: 1, stdout: '' };
  try { must('bash', ['-c', 'git --git-dir "$0" archive main | tar -x -C "$1"', s.origin, dir]); clean = sh('node', ['check.mjs'], { cwd: dir }); } finally { rmSync(dir, { recursive: true, force: true }); }
  check('main, as the three builds left it, passes its own check', clean.status === 0, clean.stdout);
  check('the old console\'s address never answered, and nothing but the question "is the old pipeline on" was ever sent there', s.old.hits.every((h) => h === `GET /api/plugins/${OLD_PIPELINE}/status`), [...new Set(s.old.hits)]);
  const told = await s.run('phone-connect.notices', { by: 'proof' });
  const titles = (told.notices ?? []).map((n) => String(n.title));
  check('Phone Connect holds a notice for each landing and for the proof\'s result (kept for the phone; nothing leaves this machine)', told.ok && titles.filter((t) => /^Landed: /.test(t)).length === 3 && titles.some((t) => /The proof build landed/.test(t)), titles);
  const end = await s.run(`${PL}.status`);
  check('at the end nothing is stuck and nothing is left running', !(end.passes?.live?.stuck ?? []).length && end.active === 0 && end.queued === 0 && !readdirSync(join(s.pv1, 'worktrees')).length, [end.said, existsSync(join(s.pv1, 'worktrees')) ? readdirSync(join(s.pv1, 'worktrees')) : []]);
  facts.plans = { tap: a, voice: b, proof: c };
  facts.prs = readdirSync(s.gh).filter((f) => /^pr-\d+$/.test(f)).length;
  facts.oldAsked = s.old.hits.length;
  return { checks, facts };
}

/* ================================================================== sandbox: the practice on this machine */

export async function sandbox(argv, env = process.env, log = console.log) {
  const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? String(argv[i + 1] ?? '') : ''; };
  const real = opt('claude') === 'real';
  const t0 = Date.now();
  let s;
  try { s = await stage({ log, claude: real ? 'real' : '', keep: argv.includes('--keep') }); } catch (e) { log(`FAILED  the stage could not be set up: ${e instanceof Error ? e.message : e}`); return 1; }
  let web = null;
  try {
    if (opt('shots')) { web = await browserOn(s, resolve(opt('shots')), env); log(web ? `a real browser is on the console (Chromium, a phone's size, touch); pictures go to ${resolve(opt('shots'))}` : 'no Playwright package on this machine: the taps are pressed as the page presses them, and no pictures are taken'); }
    const out = await drill({ stage: s, log, verbose: argv.includes('--verbose'), browser: web });
    const failed = out.checks.filter((c) => !c.ok).length;
    const mins = Math.max(1, Math.round((Date.now() - t0) / 60000));
    log(`${out.checks.length - failed} of ${out.checks.length} passed in ${mins} minute${mins === 1 ? '' : 's'}; the runs were ${real ? 'real headless Claude runs' : 'a stand-in that does what the brief says'}; ${out.facts.prs ?? 0} pull requests, ${out.facts.oldAsked ?? 0} unanswered questions to the old console's address`);
    if (opt('out')) {
      writeFileSync(resolve(opt('out')), [
        `The proof, practised: ${new Date().toISOString()}`, '',
        `The runs: ${real ? 'real headless Claude runs through deploy/claude-headless.sh' : 'a stand-in that does what the brief says'}. Took ${mins} minute${mins === 1 ? '' : 's'}.`, '',
        ...out.checks.map((c) => `- ${c.ok ? 'ok' : 'FAILED'}: ${c.name}${c.detail ? ` (${c.detail})` : ''}`), '',
      ].join('\n'));
    }
    if (argv.includes('--keep')) log(`kept: ${s.tmp}`);
    return failed ? 1 : 0;
  } catch (e) {
    log(`FAILED  the drill itself broke: ${e instanceof Error ? e.stack : e}`);
    return 1;
  } finally { if (web) await web.close().catch(() => undefined); await s.close(); }
}
