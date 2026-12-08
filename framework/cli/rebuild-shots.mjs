#!/usr/bin/env node
// rebuild-shots — screenshots of the web Dev Console for rebuild logs (rebuild-log rule, Oct 20 2026).
//
//   node framework/cli/rebuild-shots.mjs --repo <checkout> --out <dir> --shots <shots.json> [--label before|after] [--web-port N] [--env K=V …] [--nav-timeout ms] [--start-timeout ms]
//
// --web-port pins Vite's port (an app that must be on a known origin, e.g. allow-listed on a local axHub); --env adds
// variables for the API and Vite (AXF_APPEARANCE_HUB=http://127.0.0.1:18080 points the console at a local hub). A shot
// may carry "signIn": {"url", "username", "password"}: the browser posts that sign-in form first (a local hub's
// /auth/login) so the app has a hub session; "path" (the page to open, default "/") and "userAgent" (a suffix such as
// "AXF-Embed/host") show the console the way a host app embeds it (embed@1).
//
// Starts the console API (uvicorn, scratch data dir, throwaway token) and Vite from <checkout>/apps/console-web,
// opens it in headless Chromium (Playwright), and for every shot runs its steps and saves
// <out>/<label>/<name>-<phone|desktop>.png. Shots file: [{ "name": "plugin-manager", "steps": [
//   {"search": "Plugin Manager"}            // Ctrl+K, type, Enter (the console's global search)
//   {"press": "Escape"} {"click": "text=Cards"} {"type": "abc"} {"wait": 800} {"eval": "js expression"}
// ], "viewports": ["phone","desktop"] }].
// --submit <kind> sends what was captured to UI Review for Brett's approval (the plugin providing ui-review@1, its
// review.mjs) as one ui-review-item@1: --name "…" (--title is the same) and --app are required, --group "<name>" (ask
// Brett; headless builds name it after the build), the screen is the shots' names (or --screen), --source / --by
// (else the Claude Code session running this), --build, --step, --branch, --pr, --notes; --console posts to the running
// console (AXF_CONSOLE_URL + AXF_TOKEN) instead of this checkout's data folder. Anything missing is refused, field named.
//
// A rebuild's shots go to UI Review, not only into the repo (rule 51, Tighten Up Watchdog review, Dec 7 2026):
//   --rebuild <build id> [--of <the build it rebuilds>]   with --label after (the default): once captured, every picture
//       in <out>/before and <out>/after is sent as ONE UI Review item (files named before--… / after--…), and the build's
//       `rebuild` record { of, shots } in the builds store gets the item (`ui-review:<id>`) and the shot names, which is
//       what rebuild-log.mjs writes the rebuild log from. Needs --name, --app and --choices <file.json> (ui-choices@1) or
//       --single-option "<why there is only one>": refused before anything starts when one is missing. --label before
//       only captures (the after run sends both sides). --kind picks the section (default screen); --no-record leaves
//       the store alone.
//   --send   no capture: send what is already in <out>/before and <out>/after (then --repo and --shots are not needed).
// Needs: Python with the console's requirements, npm deps in apps/console-web, Playwright + Chromium
// (PLAYWRIGHT_BROWSERS_PATH). Android screenshots come from CI (see _claude/rules/RULES.md, rebuild log).
import { spawn, execSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { basename, join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const IMG = /\.(png|jpe?g|webp)$/i;
export const REVIEW_REF = 'ui-review:';
/** --flag value pairs (a flag with no value is true; a repeated flag keeps its last value). */
export const parseFlags = (argv) => Object.fromEntries(argv.reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]] : a), []));
const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** Does this run send a rebuild's before / after shots? (--rebuild on the after side, or --send.) */
export const sendsRebuild = (args) => !!args.send || (!!args.rebuild && (args.label || 'after') === 'after');
/** What a rebuild send still needs, each flag named; '' when it can go. Checked before anything is started. */
export function rebuildGap(args) {
  const miss = [];
  if (!text(args.rebuild)) miss.push('--rebuild <build id> (the build whose shots these are)');
  if (!text(args.name) && !text(args.title)) miss.push('--name "<what Brett is looking at>"');
  if (!text(args.app)) miss.push('--app <app>');
  if (!text(args.choices) && !text(args['single-option'])) miss.push('--choices <file.json> (the options) or --single-option "<why there is only one>"');
  if (text(args.of) && text(args.of) === text(args.rebuild)) miss.push('--of names another build (a build never rebuilds itself)');
  return miss.length ? `a rebuild's shots go to UI Review; missing: ${miss.join('; ')}` : '';
}
/** The pictures of a rebuild: <out>/before and <out>/after, sorted. → { before: [files], after: [files] } */
export function rebuildSides(outDir) {
  const side = (n) => { const d = join(resolve(outDir), n); return existsSync(d) ? readdirSync(d).filter((f) => IMG.test(f)).sort().map((f) => join(d, f)) : []; };
  return { before: side('before'), after: side('after') };
}
/** Copies named before--<file> / after--<file> in `dir`, so one review item shows which side each picture is. → [files] */
export function stageSides(sides, dir) {
  mkdirSync(dir, { recursive: true });
  const out = [];
  for (const k of ['before', 'after']) for (const f of sides[k]) { const to = join(dir, `${k}--${basename(f)}`); copyFileSync(f, to); out.push(to); }
  return out;
}
/** What the build's `rebuild.shots` holds: the UI Review item, then every shot as before/<file> or after/<file>. */
export const shotRefs = (itemId, sides) => [...(itemId ? [`${REVIEW_REF}${itemId}`] : []), ...['before', 'after'].flatMap((k) => sides[k].map((f) => `${k}/${basename(f)}`))];
/** `rebuild` after this send: `of` kept unless given, this item and these shots first, earlier ones kept, no repeats. */
export function mergeRebuild(was, { of = '', refs = [] } = {}) {
  const old = was && typeof was === 'object' && !Array.isArray(was) ? was : {};
  const shots = [...new Set([...refs, ...(Array.isArray(old.shots) ? old.shots : [])].filter((x) => typeof x === 'string' && x.trim()))].slice(0, 200);
  return { of: text(of) || text(old.of), shots };
}
/** The UI Review submitter, found by capability (ui-review@1), never by plugin folder name. → its review.mjs or '' */
export function reviewCli(plugins = join(HERE, '../../apps/console-web/plugins')) {
  const owner = existsSync(plugins) ? readdirSync(plugins).map((n) => join(plugins, n)).find((d) => { try { return JSON.parse(readFileSync(join(d, 'plugin.json'), 'utf8')).provides?.includes('service:ui-review@1') && existsSync(join(d, 'review.mjs')); } catch { return false; } }) : null;
  return owner ? join(owner, 'review.mjs') : '';
}
/** review.mjs submit arguments for one item. A build ships its options (ui-choices@1), or says why there is one. */
export function submitArgv(args, { kind, screen, files, notes = '' }) {
  const argv = ['submit', '--kind', kind, '--name', text(args.name) || text(args.title), '--screen', screen, '--shots', files.join(',')];
  for (const k of ['choices', 'single-option']) if (typeof args[k] === 'string') argv.push(`--${k}`, args[k]);
  for (const k of ['app', 'group', 'source', 'by', 'build', 'step', 'branch', 'pr']) if (typeof args[k] === 'string') argv.push(`--${k}`, args[k]);
  const note = [text(args.notes), notes].filter(Boolean).join(' ');
  if (note) argv.push('--notes', note);
  if (args.console) argv.push('--console');
  return argv;
}
const screenOf = (files) => [...new Set(files.map((f) => basename(f).replace(/\.[a-z0-9]+$/i, '').replace(/[-_.](phone|desktop|laptop)$/i, '')))].join(', ');

/**
 * Send a rebuild's before / after shots to UI Review as one item and record them on the build. → { ok, item, refs, why }
 * `submit(argv)` runs review.mjs and gives { status, stdout }; `record(build, fn)` changes the build in the store.
 */
export async function sendRebuild(args, { submit, record, tmp = mkdtempSync(join(tmpdir(), 'axf-rebuild-send-')) } = {}) {
  const gap = rebuildGap(args);
  if (gap) return { ok: false, why: gap };
  const sides = rebuildSides(args.out);
  if (!sides.after.length) return { ok: false, why: `no after shots in ${join(resolve(args.out), 'after')}: nothing to send` };
  const files = stageSides(sides, tmp);
  const build = text(args.rebuild); const of = text(args.of);
  const notes = [`Rebuild${of ? ` of ${of}` : ''}: ${sides.before.length} before, ${sides.after.length} after.`, sides.before.length ? '' : 'No before shots (nothing to compare with: a new screen).'].filter(Boolean).join(' ');
  const argv = submitArgv({ ...args, build: text(args.build) || build }, { kind: args.submit && args.submit !== true ? String(args.submit) : text(args.kind) || 'screen', screen: text(args.screen) || screenOf([...sides.before, ...sides.after]), files, notes });
  const r = submit([...argv, '--json']);
  let item = null;
  try { item = JSON.parse(String(r.stdout ?? '').trim().split('\n').pop()).item ?? null; } catch { /* not sent */ }
  if (r.status !== 0 || !item?.id) return { ok: false, why: `UI Review refused the rebuild's shots (exit ${r.status}); they are kept in ${resolve(args.out)}` };
  const refs = shotRefs(item.id, sides);
  if (args['no-record'] || !record) return { ok: true, item, refs, recorded: false };
  try { await record(build, (b) => { b.rebuild = mergeRebuild(b.rebuild, { of, refs }); }); return { ok: true, item, refs, recorded: true }; }
  catch (e) { return { ok: true, item, refs, recorded: false, why: `sent to UI Review as ${item.id}, but the build's rebuild record was not written: ${e.message}` }; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

async function main() {
const args = parseFlags(process.argv.slice(2));
// a rebuild's shots go to UI Review: what the send needs is asked for before anything is started
if (sendsRebuild(args)) { const gap = !args.out ? 'usage: rebuild-shots --send --out <dir> --rebuild <build id> …' : rebuildGap(args); if (gap) { console.error(gap); process.exit(2); } }
if (args.send) { await finishRebuild(args); return; }
if (!args.repo || !args.out || !args.shots) { console.error('usage: rebuild-shots --repo <checkout> --out <dir> --shots <shots.json> [--label after]'); process.exit(2); }
const repo = resolve(args.repo), web = join(repo, 'apps/console-web'), label = args.label || 'after';
const shots = JSON.parse(readFileSync(args.shots, 'utf8'));
const VIEWPORTS = { phone: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desktop: { viewport: { width: 1366, height: 860 }, deviceScaleFactor: 1 }, laptop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } };

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const waitFor = async (url, ms = 90000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const r = await fetch(url); if (r.status < 500) return; } catch { /* not up */ } await new Promise((r) => setTimeout(r, 500)); } throw new Error(`timeout waiting for ${url}`); };

let playwright;
const globalRoot = (() => { try { return execSync('npm root -g', { encoding: 'utf8' }).trim(); } catch { return ''; } })();
for (const base of [web, repo, process.cwd(), globalRoot && join(globalRoot, '..')].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { try { playwright = await import('playwright'); } catch { console.error('playwright not found: npm i -D playwright (browsers come from PLAYWRIGHT_BROWSERS_PATH)'); process.exit(2); } }

const token = 'shots-' + Math.random().toString(36).slice(2, 12);
const data = mkdtempSync(join(tmpdir(), 'axf-shots-'));
const apiPort = await freePort(), webPort = args['web-port'] ? Number(args['web-port']) : await freePort();
// every --env counts (args keeps only the last value of a repeated flag)
const envArgs = process.argv.slice(2).flatMap((v, i, all) => (v === '--env' && typeof all[i + 1] === 'string' && all[i + 1].includes('=') ? [all[i + 1]] : []));
const extraEnv = Object.fromEntries(envArgs.map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
const env = { ...process.env, ...extraEnv, AXF_TOKEN: token, AXF_DATA_DIR: data, AXF_TOKEN_FILE: join(data, 'env'), AXF_STATE: join(data, 'state.json'), AXF_API: `http://127.0.0.1:${apiPort}` };
const procs = [];
const run = (cmd, argv, cwd) => { const p = spawn(cmd, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); let log = ''; p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; }); p.log = () => log.slice(-4000); procs.push(p); return p; };
const stop = () => { for (const p of procs) { try { process.kill(-p.pid, 'SIGTERM'); } catch { /* gone */ } } };
process.on('exit', stop); process.on('SIGINT', () => { stop(); process.exit(130); });

const api = run('python3', ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', String(apiPort)], join(web, 'server'));
const vite = run('npx', ['vite', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], web);
const startMs = Number(args['start-timeout']) || 90000; // a busy VPS can need longer to start the API and Vite
try { await waitFor(`http://127.0.0.1:${apiPort}/api/health`, startMs); } catch (e) { console.error(api.log()); throw e; }
try { await waitFor(`http://127.0.0.1:${webPort}/`, startMs); } catch (e) { console.error(vite.log()); throw e; }

const browser = await playwright.chromium.launch();
const saved = [];
try {
  for (const shot of shots) {
    for (const vp of shot.viewports || ['phone', 'desktop']) {
      // "userAgent" (a host app's marker, e.g. "AXF-Embed/host") and "path" (e.g. "/?axf-embed=host") show the console as another app embeds it (embed@1).
      const ctx = await browser.newContext({ ...VIEWPORTS[vp], colorScheme: shot.colorScheme || 'dark', ...(shot.userAgent ? { userAgent: `Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 ${shot.userAgent}` } : {}) });
      await ctx.addInitScript((t) => { try { localStorage.setItem('axf-console:token', t); } catch { /* blocked */ } }, token);
      const page = await ctx.newPage(); page.setDefaultNavigationTimeout(Number(args['nav-timeout']) || 30_000); page.on('pageerror', (e) => console.error(`[page error] ${shot.name}: ${e.message}\n${(e.stack ?? '').split('\n').slice(0, 4).join('\n')}`));
      // AXF_SHOTS_DEBUG=1: the page's console errors too (a React render crash shows only there)
      if (process.env.AXF_SHOTS_DEBUG) page.on('console', (m) => { if (m.type() === 'error') console.error(`[console] ${shot.name}/${vp}: ${m.text().slice(0, 600)}`); });
      if (shot.signIn) {
        // a hub session first (local axHub): post its sign-in form, keep the cookie in this context
        await page.goto(shot.signIn.url, { waitUntil: 'load' });
        await page.fill('input[name=username]', shot.signIn.username); await page.fill('input[name=password]', shot.signIn.password);
        await page.click('button[type=submit]'); await page.waitForTimeout(800);
      }
      await page.goto(`http://127.0.0.1:${webPort}${shot.path || '/'}`, { waitUntil: 'load' });
      await page.waitForTimeout(shot.settle ?? 3500);
      for (const s of shot.steps || []) {
        if (s.search) { await page.keyboard.press('Control+K'); await page.keyboard.type(s.search, { delay: 20 }); await page.waitForTimeout(500); await page.keyboard.press('Enter'); }
        else if (s.press) await page.keyboard.press(s.press);
        else if (s.click) await page.click(s.click, { timeout: 8000 });
        else if (s.type) await page.keyboard.type(s.type, { delay: 20 });
        else if (s.eval) await page.evaluate(s.eval);
        await page.waitForTimeout(s.wait ?? 700);
      }
      const dir = join(resolve(args.out), label); mkdirSync(dir, { recursive: true });
      const file = join(dir, `${shot.name}-${vp}.png`);
      await page.screenshot({ path: file, fullPage: !!shot.fullPage });
      saved.push(file); await ctx.close();
    }
  }
} finally { await browser.close(); stop(); }
console.log(saved.join('\n'));
// Keep the repo light: scale + palette-compress what was just captured (no-op without Pillow).
try { execSync(`python3 ${JSON.stringify(join(dirname(fileURLToPath(import.meta.url)), 'shrink-shots.py'))} ${JSON.stringify(join(resolve(args.out), label))}`, { stdio: 'inherit' }); } catch { /* shrinking is best effort */ }
if (!existsSync(join(resolve(args.out), label))) process.exit(1);
if (sendsRebuild(args)) await finishRebuild(args);
else if (args.submit) submitForReview(join(resolve(args.out), label), saved);
else if (label === 'after') console.error('note: these shots are only on disk. A rebuild sends them to UI Review: --rebuild <build id> --name "…" --app <app> with --choices <file.json> or --single-option "<why>".');


/** One label's shots as one UI Review item (--submit <kind>). */
function submitForReview(dir, files) {
  const cli = reviewCli();
  if (!cli) { console.error('--submit: no plugin provides ui-review@1 here; screenshots kept, nothing submitted'); process.exitCode = 1; return; }
  const argv = submitArgv(args, { kind: args.submit === true ? 'screen' : String(args.submit), screen: typeof args.screen === 'string' ? args.screen : [...new Set(shots.map((s) => s.name))].join(', '), files });
  const r = spawnSync(process.execPath, [cli, ...argv], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`--submit failed (exit ${r.status}); screenshots kept in ${dir}`); process.exitCode = 1; }
}
}

/** The rebuild send from the command line: review.mjs as the submitter, the builds store as the record. */
async function finishRebuild(args) {
  const cli = reviewCli();
  if (!cli) { console.error('no plugin provides ui-review@1 here; screenshots kept, nothing sent'); process.exitCode = 1; return; }
  const r = await sendRebuild(args, {
    submit: (argv) => spawnSync(process.execPath, [cli, ...argv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }),
    record: async (build, fn) => { const { withBuild } = await import('./builds-store.mjs'); withBuild(build, fn, { by: 'rebuild-shots', action: 'rebuild:shots', note: 'before / after shots sent to UI Review' }); },
  });
  if (!r.ok) { console.error(r.why); process.exitCode = 1; return; }
  console.log(`sent to UI Review as ${r.item.id} (${r.refs.length - 1} shots): waiting for Brett there`);
  if (r.recorded) console.log(`recorded on ${args.rebuild}: rebuild.shots (the rebuild log reads it: node framework/cli/rebuild-log.mjs write)`);
  else if (r.why) { console.error(r.why); process.exitCode = 1; }
}
