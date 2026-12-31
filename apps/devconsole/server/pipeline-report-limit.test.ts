/**
 * The pipeline's largest report goes through the real door and the real host, whole (Dec 30 2026).
 *
 *   npx -y tsx apps/devconsole/server/pipeline-report-limit.test.ts
 *
 * The whole road a split's `design` report takes, end to end, with nothing stood in for but the container:
 *   apps/devconsole/plugins/pipeline/host/door.py (`ShellStudio.report` → `Door.run`, run by python3 from here, the
 *   live branch: `docker exec -i <container> node -e SIGNED_CALL …`) → the signed request SIGNED_CALL makes inside
 *   the container → an HTTP server served as main.ts serves it (`readBody` up to `bodyLimitOf`) → `createHost`
 *   (server/host.ts) → the shell → Build Studio's `pipeline.report` command.
 * The only stand-ins: `docker` is a small script on PATH that drops `exec -i <container>` and runs the same `node`
 * command here, and `build-studio` is a stand-in app whose `pipeline.status` / `pipeline.report` keep what they were
 * handed and answer it back (the real store's side is proved in plugins/build-studio/store.test.ts).
 *
 * Fails when:
 *   - a design of 40 build steps of 12,000 characters each (every step's text different, with quotes, backslashes,
 *     new lines and non-ASCII in it) is refused anywhere on the road, or reaches Build Studio, or comes back to the
 *     door, with any step missing, out of order, or its text changed by a single character
 *   - a call over the door's limit is sent at all, or its refusal does not name the door's real limit
 *   - a body over 1 MB on /api/shell/run reaches the shell, or its refusal (413) does not name 1 MB
 *   - another road (/api/shell/voice) takes a body over 64 KB, or its refusal does not name 64 KB
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAmberxShell } from '../../../framework/core/amberx-shell';
import { HOST_DOMAIN, HOST_ENV, MAX_BODY_BYTES, MAX_RUN_BODY_BYTES, RUN_PATH, bodyLimitOf, createHost, readBody, wallSign } from './host';

const here = dirname(fileURLToPath(import.meta.url));
const DOOR = resolve(here, '../plugins/pipeline/host/door.py');

let failed = 0;
let passed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

/* ---------------------------------------------------------------- the design: 40 steps, every text its own */
const STEPS = 40;
const TEXT = 12_000;
// characters a design's words may hold, the awkward ones for JSON and UTF-8 among them (none outside the BMP, so a
// JavaScript string's length and a Python string's length are the same count)
const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:-_()[]{}"\'\\/\n\téüñ—–…✓→';
function stepText(i: number): string {
  let seed = (i + 1) * 2_654_435_761 >>> 0;
  let out = `Step ${i + 1} of ${STEPS}: `;
  while (out.length < TEXT) {
    seed = (seed * 1_103_515_245 + 12_345) >>> 0;
    out += ALPHABET[seed % ALPHABET.length];
  }
  return out.slice(0, TEXT);
}
const steps = Array.from({ length: STEPS }, (_, i) => ({ id: `s${i + 1}`, title: `Build step ${i + 1}`, text: stepText(i), files: [`apps/devconsole/part-${i + 1}.ts`] }));
const design = { steps };

/** Each step compared with what was sent, character for character; the first difference named. */
function sameSteps(back: unknown): string {
  const got = (back as { steps?: unknown } | null | undefined)?.steps;
  if (!Array.isArray(got)) return 'no steps came back';
  if (got.length !== STEPS) return `${got.length} steps came back, not ${STEPS}`;
  for (let i = 0; i < STEPS; i++) {
    const g = got[i] as { id?: unknown; title?: unknown; text?: unknown };
    if (g?.id !== steps[i].id || g?.title !== steps[i].title) return `step ${i + 1} is ${String(g?.id)} "${String(g?.title)}"`;
    const t = typeof g.text === 'string' ? g.text : '';
    if (t.length !== TEXT) return `step ${i + 1}: ${t.length} characters, not ${TEXT}`;
    for (let c = 0; c < TEXT; c++) if (t.charCodeAt(c) !== steps[i].text.charCodeAt(c)) return `step ${i + 1}: character ${c} differs`;
  }
  return '';
}

/** Runs the real door with python3: `mode` "report" sends the design through ShellStudio.report, "over" a call past BODY_MAX. */
const DRIVER = String.raw`
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("pipeline_host_door", sys.argv[1])
door = importlib.util.module_from_spec(spec); spec.loader.exec_module(door)
ask = json.load(sys.stdin)
d = door.Door()
out = {"bodyMax": door.BODY_MAX}
try:
    if ask["mode"] == "report":
        studio = door.ShellStudio(d)
        out["answer"] = studio.report({"id": "p-big", "kind": "split", "design": ask["design"]})
    else:
        d.run("build-studio.pipeline.report", {"report": {"pad": "y" * (door.BODY_MAX + 1)}})
        out["sent"] = True
except door.Refused as e:
    out["refused"] = {"code": e.code, "detail": e.detail}
except BaseException as e:
    out["error"] = type(e).__name__ + ": " + str(e)
sys.stdout.write(json.dumps(out, ensure_ascii=False))
`;

async function main() {
  check('the design: 40 steps of 12,000 characters, every one different', steps.length === STEPS && steps.every((s) => s.text.length === TEXT) && new Set(steps.map((s) => s.text)).size === STEPS);

  /* ---------------------------------------------------------------- the real host, served as main.ts serves it */
  const SECRET = 'pipeline-report-limit-secret-0123456789abcdef';
  const env: Record<string, string> = { [HOST_ENV.secret]: SECRET, [HOST_ENV.trust]: '1', [HOST_ENV.sha]: 'abc1234' };
  const shell = createAmberxShell();
  const reports: Array<Record<string, unknown>> = [];
  let voiced = 0;
  const driver = { on: true, holder: 'pipeline', epoch: 3 };
  shell.install({
    id: 'build-studio', label: 'Build Studio', kind: 'app',
    commands: [
      { id: 'pipeline.status', label: 'Pipeline status', phrases: ['pipeline status'], run: () => ({ driver }) },
      { id: 'pipeline.report', label: 'Take a pipeline report', phrases: ['take a pipeline report'], run: (args: Record<string, unknown>) => { reports.push(args); return { driver, build: (args.report ?? {}) as Record<string, unknown> }; } },
    ],
  } as never);
  shell.install({
    id: 'reports', label: 'Reports', kind: 'app',
    commands: [{ id: 'take', label: 'Take a report', phrases: ['take a report'], run: () => { voiced++; return {}; } }],
  } as never);
  const host = createHost({ shell, env: (n) => env[n] });
  let readOnServer = 0;
  const server = createServer((req, res) => {
    req.on('error', () => { res.destroy(); });
    void readBody(req, bodyLimitOf(req.url), req.headers['content-length']).then((read) => {
      readOnServer = read.bytes;
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : v;
      if (read.tooBig) { res.shouldKeepAlive = false; res.on('finish', () => { setTimeout(() => req.destroy(), 2_000).unref(); }); }
      void host.handle({ method: req.method ?? 'GET', url: req.url ?? '/', headers, body: read.body, ...(read.tooBig ? { bodyTooBig: true } : {}) }).then((r) => { res.writeHead(r.status, r.headers); res.end(r.body); });
    }, () => { res.destroy(); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;

  // `docker exec -i <container> node -e SIGNED_CALL <domain> <who>` made here: the same node command, this machine
  const bin = mkdtempSync(join(tmpdir(), 'axf-door-'));
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\n[ "$1" = exec ] && shift\n[ "$1" = -i ] && shift\nshift\nexec "$@"\n');
  chmodSync(join(bin, 'docker'), 0o755);
  writeFileSync(join(bin, 'driver.py'), DRIVER);
  const doorEnv: NodeJS.ProcessEnv = {
    ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, AXF_PIPELINE_DOOR: '', AXF_DEVCONSOLE_CONTAINER: 'devconsole-test',
    AXF_DEVCONSOLE_DOMAIN: HOST_DOMAIN, AMBERX_WALL_SECRET: SECRET, PORT: String(port),
  };
  // the door is run in its own process while this one keeps serving the host
  const runDoor = (ask: unknown) => new Promise<Record<string, any>>((done) => {
    setImmediate(() => {
      const p = spawn('python3', ['-I', join(bin, 'driver.py'), DOOR], { env: doorEnv });
      let out = ''; let err = '';
      p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
      p.on('close', (code) => { try { done(JSON.parse(out)); } catch { done({ error: `python3 exit ${code}: ${err.slice(0, 600)} ${out.slice(0, 200)}` }); } });
      p.stdin.end(JSON.stringify(ask));
    });
  });
  const signed = () => ({ host: HOST_DOMAIN, 'content-type': 'application/json', 'x-auth-via': 'session', 'x-auth-user': 'pipeline', 'x-auth-role': 'admin', 'x-auth-perms': '*', 'x-auth-sig': wallSign(SECRET, 'pipeline', 'admin', '*', HOST_DOMAIN, Math.floor(Date.now() / 1000)) });
  const post = (path: string, body: string) => new Promise<{ status: number; text: string }>((done) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { ...signed(), 'content-length': Buffer.byteLength(body) } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (d) => { text += d; }); res.on('end', () => done({ status: res.statusCode ?? 0, text }));
      res.on('error', () => done({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', (e) => done({ status: 0, text: String(e) }));
    req.end(body);
  });

  try {
    check('python3 runs', spawnSync('python3', ['--version']).status === 0);
    const source = readFileSync(DOOR, 'utf8');
    check('the door is the real one (door.py with its Door, ShellStudio and SIGNED_CALL)', /class Door:/.test(source) && /class ShellStudio:/.test(source) && /SIGNED_CALL = r"""/.test(source));

    /* ---------------------------------------------------------------- the largest design, whole */
    const r1 = await runDoor({ mode: 'report', design });
    check('the door sends the 40-step design and Build Studio answers', !r1.error && !r1.refused && r1.answer?.ok === true, JSON.stringify(r1).slice(0, 400));
    const bytes = readOnServer;
    check('the report on the wire is over 64 KB and under the door\'s limit and the host\'s 1 MB', bytes > MAX_BODY_BYTES && bytes <= r1.bodyMax && r1.bodyMax < MAX_RUN_BODY_BYTES, `${bytes} bytes, door ${r1.bodyMax}`);
    check('the host ran exactly one report', reports.length === 1, String(reports.length));
    const took = (reports[0]?.report ?? {}) as Record<string, unknown>;
    const inStudio = sameSteps(took.design);
    check('Build Studio was handed every one of the 40 steps, its text unchanged character for character', !inStudio, inStudio);
    check('the report carries the driver\'s epoch and who sent it', took.epoch === driver.epoch && reports[0]?.by === 'pipeline' && took.id === 'p-big', JSON.stringify({ epoch: took.epoch, by: reports[0]?.by, id: took.id }));
    const back = sameSteps((r1.answer?.item as Record<string, unknown> | undefined)?.design);
    check('the answer reaches the door with every step whole', !back, back);

    /* ---------------------------------------------------------------- over the door's limit: never sent */
    const before = reports.length;
    const r2 = await runDoor({ mode: 'over' });
    check('a call over the door\'s limit is refused by the door, and nothing is sent', r2.refused?.code === 'invalid' && !r2.sent && reports.length === before, JSON.stringify(r2).slice(0, 400));
    const limitWords = `${Number(r2.bodyMax).toLocaleString('en-US')} bytes`;
    check('its refusal names the door\'s real limit', String(r2.refused?.detail ?? '').includes(limitWords) && String(r2.refused?.detail ?? '').includes(`${Math.floor(r2.bodyMax / 1024)} KB`), String(r2.refused?.detail));

    /* ---------------------------------------------------------------- over 1 MB at the host: refused, the limit named */
    const big = JSON.stringify({ command: 'build-studio.pipeline.report', args: { report: { pad: 'y'.repeat(MAX_RUN_BODY_BYTES) } } });
    // The host answers an over-limit body without reading it and closes the connection, so a sender still writing may
    // lose the connection before it reads the answer (status 0, EPIPE or ECONNRESET). Either way nothing runs; the
    // words of the refusal are checked on an answer that got through, so a broken send is made again (5 times at most).
    const answered = async <T extends { status?: number }>(send: () => Promise<T>): Promise<T> => {
      let r = await send();
      for (let n = 1; n < 5 && !r.status; n++) r = await send();
      return r;
    };
    const h1 = await answered(() => post(RUN_PATH, big));
    const a1 = (() => { try { return JSON.parse(h1.text); } catch { return {}; } })();
    check('/api/shell/run over 1 MB is refused (413) naming 1 MB, and does not reach Build Studio', h1.status === 413 && a1.ok === false && /over 1 MB/.test(String(a1.message)) && reports.length === before, `${h1.status} ${h1.text.slice(0, 200)}`);
    check('and the host read no more than its limit', readOnServer <= MAX_RUN_BODY_BYTES, String(readOnServer));
    // the same over-limit body as the door's own SIGNED_CALL sends it, signed inside the "container"
    const signedOver = () => new Promise<{ status?: number; body?: string; stderr: string }>((done) => {
      const p = spawn('docker', ['exec', '-i', 'devconsole-test', 'node', '-e', source.split('SIGNED_CALL = r"""')[1].split('"""')[0], HOST_DOMAIN, 'pipeline'], { env: doorEnv });
      let stdout = ''; let stderr = '';
      p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
      p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
      p.on('close', () => { try { done({ ...(JSON.parse(stdout) as { status?: number; body?: string }), stderr }); } catch { done({ stderr }); } });
      p.stdin.end(big);
    });
    const s1 = await answered(signedOver);
    check('signed as the door signs it, over 1 MB is refused (413) naming 1 MB', s1.status === 413 && /over 1 MB/.test(String(s1.body)) && reports.length === before, `${s1.status} ${String(s1.body).slice(0, 200)} ${s1.stderr.slice(0, 200)}`);

    /* ---------------------------------------------------------------- another road keeps 64 KB */
    const v1 = await answered(() => post('/api/shell/voice', JSON.stringify({ text: `take a report ${'z'.repeat(MAX_BODY_BYTES)}` })));
    const k1 = (() => { try { return JSON.parse(v1.text); } catch { return {}; } })();
    check('/api/shell/voice over 64 KB is refused (413) naming 64 KB, and nothing runs', v1.status === 413 && /over 64 KB/.test(String(k1.message)) && !/1 MB/.test(String(k1.message)) && voiced === 0, `${v1.status} ${v1.text.slice(0, 200)}`);
    const v2 = await post('/api/shell/voice', JSON.stringify({ text: 'take a report' }));
    check('the same road under 64 KB still runs (the refusal is the size, not the road)', v2.status === 200 && voiced === 1, `${v2.status} ${v2.text.slice(0, 200)}`);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
    rmSync(bin, { recursive: true, force: true });
  }

  console.log(`pipeline-report-limit: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

void main().catch((e) => { console.error(e); process.exit(1); });
