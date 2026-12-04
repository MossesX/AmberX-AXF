#!/usr/bin/env node
/**
 * check-mockup: the X Gallery mockup's own checks (CI runs it next to the typecheck and the build).
 *
 *   1. Screens: every folder in src/screens/ has an index.tsx with a default export and an exported `meta`
 *      whose id is a valid route id.
 *   2. Routes: all seven planned routes (ROUTES in src/shell/screens.ts) resolve to a built screen folder.
 *   3. Nothing real behind it: no fetch, XMLHttpRequest, WebSocket, EventSource or sendBeacon, and no outside URLs,
 *      in the app's own code (src/, apart from the baked framework copy in src/axf, which the CI re-bakes) or in the
 *      app's own assets; the app imports none of the framework's network libraries; and when a build is present the
 *      built JS opens no connection either.
 *   4. Sample data: every item id referenced by a post or an album (and every album cover) exists, ids are unique,
 *      and every sample media file and avatar exists in public/.
 *   5. Themes: the xg-dark and xg-light colour themes and the xg-style style theme validate against the framework's
 *      asset-type registry (framework/schemas/asset-types.json): envelope, required fields, enums, nested keys, and
 *      every colour token parses as a colour.
 *
 * Usage: node apps/xgallery-mockup/scripts/check-mockup.mjs [--json]
 * Exit 0 = all pass, 1 = at least one failure. Section 4 needs typescript (npm ci in the app) to load the sample
 * module; without it that section fails with a hint.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(APP, '../..');
const SRC = join(APP, 'src');
const PUBLIC = join(APP, 'public');
const JSON_OUT = process.argv.includes('--json');

const results = [];
const section = (name) => {
  const s = { name, pass: [], fail: [] };
  results.push(s);
  return { ok: (m) => s.pass.push(m), bad: (m) => s.fail.push(m) };
};
const rel = (p) => relative(APP, p).split('\\').join('/');
const read = (p) => readFileSync(p, 'utf8');

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/* ---------------- 1 + 2. screens and routes ---------------- */

const ROUTE_ID = /^[a-z][a-z0-9-]*$/;

function plannedRoutes() {
  const text = read(join(SRC, 'shell/screens.ts'));
  const block = text.match(/export const ROUTES[^=]*=\s*\[([\s\S]*?)\];/);
  if (!block) return null;
  return [...block[1].matchAll(/\{\s*id:\s*'([^']+)'/g)].map((m) => m[1]);
}

function checkScreens() {
  const s = section('screens');
  const dir = join(SRC, 'screens');
  const found = new Map(); // route id → folder
  const folders = existsSync(dir) ? readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory()).sort() : [];
  if (!folders.length) s.bad('src/screens/ has no screen folders');
  for (const name of folders) {
    const file = join(dir, name, 'index.tsx');
    if (!existsSync(file)) { s.bad(`src/screens/${name}/ has no index.tsx`); continue; }
    const text = read(file);
    const hasDefault = /^export default\s+(function\b|class\b|[A-Za-z_$][\w$]*\s*;?\s*$)/m.test(text)
      || /^export\s*\{[^}]*\bas\s+default\b[^}]*\}/m.test(text);
    if (!hasDefault) s.bad(`src/screens/${name}/index.tsx has no default export`);
    const meta = text.match(/^export const meta\b[^=]*=\s*\{([\s\S]*?)\}\s*(?:as const|satisfies [\w<>]+)?\s*;/m);
    if (!meta) { s.bad(`src/screens/${name}/index.tsx exports no meta`); continue; }
    const id = meta[1].match(/\bid:\s*'([^']+)'/)?.[1];
    const title = meta[1].match(/\btitle:\s*'([^']+)'/)?.[1];
    if (!id || !ROUTE_ID.test(id)) { s.bad(`src/screens/${name}: meta.id missing or not a route id`); continue; }
    if (!title) s.bad(`src/screens/${name}: meta.title missing`);
    if (found.has(id)) s.bad(`route '${id}' is claimed by both src/screens/${found.get(id)} and src/screens/${name}`);
    found.set(id, name);
    if (hasDefault && title) s.ok(`src/screens/${name}: default export, meta { id: '${id}', title: '${title}' }`);
  }

  const r = section('routes');
  const planned = plannedRoutes();
  if (!planned) { r.bad('could not read ROUTES from src/shell/screens.ts'); return; }
  if (planned.length !== 7) r.bad(`ROUTES lists ${planned.length} routes, expected seven`);
  for (const id of planned) {
    if (found.has(id)) r.ok(`#/${id} → src/screens/${found.get(id)}`);
    else r.bad(`#/${id} does not resolve: no screen folder exports meta.id '${id}' (the shell would show a placeholder)`);
  }
}

/* ---------------- 3. nothing real behind it ---------------- */

const NET_CALLS = [
  [/\bfetch\s*\(/, 'fetch('],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bWebSocket\b/, 'WebSocket'],
  [/\bEventSource\b/, 'EventSource'],
  [/\bsendBeacon\b/, 'sendBeacon'],
  [/\bRTCPeerConnection\b/, 'RTCPeerConnection'],
];
// XML / SVG namespace identifiers are names, not addresses: nothing is ever requested from them.
const NAMESPACE_URL = /^https?:\/\/www\.w3\.org\//;
const URL_RE = /\b(?:https?|wss?):\/\/[^\s"'`)<>]+/g;
// Framework libraries that talk to a server; the mockup must never import them.
const NETWORK_LIBS = ['apiclient', 'hub', 'hubstatus', 'mcp', 'docstore', 'approvals', 'alerts'];

function isFrameworkAsset(file) {
  const r = relative(join(SRC, 'assets'), file);
  const twin = join(REPO, 'framework/assets', r);
  return existsSync(twin) && read(twin) === read(file);
}

function checkOffline() {
  const s = section('offline');
  const code = walk(SRC).filter((f) => !rel(f).startsWith('src/axf/'));
  let scanned = 0;
  for (const file of code) {
    const r = rel(file);
    const isAsset = r.startsWith('src/assets/');
    if (isAsset && isFrameworkAsset(file)) continue; // stock framework asset data, baked as is
    if (!/\.(tsx?|jsx?|mjs|css|json|html|svg)$/.test(file)) continue;
    scanned++;
    const lines = read(file).split('\n');
    lines.forEach((line, i) => {
      if (!isAsset) for (const [re, name] of NET_CALLS) if (re.test(line)) s.bad(`${r}:${i + 1} uses ${name}`);
      for (const url of line.match(URL_RE) ?? []) if (!NAMESPACE_URL.test(url)) s.bad(`${r}:${i + 1} outside URL ${url}`);
      const imp = line.match(/from\s+'([^']*\/axf\/libs\/([\w-]+))/);
      if (imp && NETWORK_LIBS.includes(imp[2])) s.bad(`${r}:${i + 1} imports the network library axf/libs/${imp[2]}`);
    });
  }
  s.ok(`${scanned} app files scanned`);

  // The built bundle, when there is one: the real proof that nothing in the shipped JS opens a connection.
  const dist = join(APP, 'dist');
  const js = walk(join(dist, 'assets')).filter((f) => f.endsWith('.js'));
  if (!js.length) { s.ok('no dist/ build present: bundle scan skipped'); return; }
  for (const file of js) {
    const text = read(file);
    for (const [re, name] of NET_CALLS) {
      const m = text.match(new RegExp(re.source, 'g'));
      if (!m) continue;
      // Vite's modulepreload polyfill uses fetch() to warm same-origin chunks; that is the only allowed use.
      if (name === 'fetch(' && m.length === allowedPreloadFetches(text)) continue;
      s.bad(`${rel(file)}: built bundle contains ${name} (${m.length}×)`);
    }
  }
  s.ok(`${js.length} built JS file(s) scanned`);
}

function allowedPreloadFetches(text) {
  // vite:modulepreload-polyfill: `fetch(e.href,r)` inside the link[rel=modulepreload] handler.
  return (text.match(/modulepreload[\s\S]{0,600}?\bfetch\s*\(\s*\w+\.href/g) ?? []).length;
}

/* ---------------- 4. sample data ---------------- */

async function loadSample() {
  const file = join(SRC, 'sample/index.ts');
  const req = createRequire(join(APP, 'package.json'));
  let ts;
  try { ts = req('typescript'); } catch { return { error: 'typescript is not installed (run npm ci in apps/xgallery-mockup)' }; }
  const out = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const dir = mkdtempSync(join(tmpdir(), 'xg-sample-'));
  try {
    const tmp = join(dir, 'sample.mjs');
    writeFileSync(tmp, out);
    return { mod: await import(pathToFileURL(tmp).href) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function publicFile(url) {
  // Sample paths are site-absolute ('/sample/x.svg'); they are served from public/.
  return join(PUBLIC, url.replace(/^\.?\//, ''));
}

async function checkSample() {
  const s = section('sample');
  const { mod, error } = await loadSample();
  if (error) { s.bad(error); return; }
  const { items = [], albums = [], posts = [], shows = [], me, livePoster, PHOTO_COUNT, VIDEO_COUNT } = mod;
  const ids = new Set();
  for (const it of items) {
    if (ids.has(it.id)) s.bad(`item id '${it.id}' is used twice`);
    ids.add(it.id);
    for (const url of [it.src, it.poster].filter(Boolean)) {
      if (!existsSync(publicFile(url))) s.bad(`item ${it.id}: ${url} is not in public/`);
    }
  }
  const photos = items.filter((i) => i.kind === 'photo').length;
  const videos = items.filter((i) => i.kind === 'video').length;
  if (photos !== PHOTO_COUNT) s.bad(`${photos} photos but PHOTO_COUNT is ${PHOTO_COUNT}`);
  if (videos !== VIDEO_COUNT) s.bad(`${videos} videos but VIDEO_COUNT is ${VIDEO_COUNT}`);
  s.ok(`${items.length} items (${photos} photos, ${videos} videos), ids unique, media files present`);

  let refs = 0;
  const seen = new Set();
  for (const [kind, list] of [['post', posts], ['album', albums], ['show', shows]]) {
    for (const x of list) {
      if (seen.has(x.id)) s.bad(`${kind} id '${x.id}' is used twice`);
      seen.add(x.id);
    }
  }
  for (const p of posts) {
    if (!p.itemIds?.length) s.bad(`post ${p.id} has no items`);
    for (const id of p.itemIds ?? []) { refs++; if (!ids.has(id)) s.bad(`post ${p.id} references missing item '${id}'`); }
  }
  for (const a of albums) {
    refs++;
    if (!ids.has(a.coverId)) s.bad(`album ${a.id} cover '${a.coverId}' is not an item`);
    else if (!a.itemIds.includes(a.coverId)) s.bad(`album ${a.id} cover '${a.coverId}' is not in the album`);
    for (const id of a.itemIds ?? []) { refs++; if (!ids.has(id)) s.bad(`album ${a.id} references missing item '${id}'`); }
  }
  s.ok(`${posts.length} posts and ${albums.length} albums: ${refs} item references checked`);

  for (const url of [me?.avatar, me?.banner, livePoster].filter(Boolean)) {
    if (!existsSync(publicFile(url))) s.bad(`${url} is not in public/`);
  }
  // Avatars taken from the old demo's look: Brett's own and the anonymous set Avatar.tsx hashes names into.
  const avatarTsx = join(SRC, 'look/Avatar.tsx');
  if (existsSync(avatarTsx)) {
    const count = Number(read(avatarTsx).match(/ANON_AVATAR_COUNT\s*=\s*(\d+)/)?.[1] ?? 0);
    const need = ['brett.jpg', ...Array.from({ length: count }, (_, i) => `anon-${String(i + 1).padStart(2, '0')}.jpg`)];
    const missing = need.filter((n) => !existsSync(join(PUBLIC, 'avatars', n)));
    if (missing.length) s.bad(`public/avatars/ is missing ${missing.join(', ')}`);
    else s.ok(`avatars: brett.jpg and ${count} anonymous avatars present`);
  }
}

/* ---------------- 5. themes ---------------- */

const COLOUR = /^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\([\d.\s,%/]+\)|hsla?\([\d.\s,%/deg]+\)|transparent)$/i;

function checkAsset(s, type, id, expect = {}) {
  const file = join(SRC, 'assets', type, `${id}.json`);
  if (!existsSync(file)) { s.bad(`src/assets/${type}/${id}.json is missing`); return; }
  let a;
  try { a = JSON.parse(read(file)); } catch (e) { s.bad(`${type}/${id}: not JSON (${e.message})`); return; }
  const registry = JSON.parse(read(join(REPO, 'framework/schemas/asset-types.json')));
  const env = registry.envelope;
  const spec = registry.types[type];
  const before = results.at(-1).fail.length;
  for (const k of env.required) if (a[k] === undefined) s.bad(`${type}/${id}: envelope field '${k}' missing`);
  if (a.$axf !== env.frame) s.bad(`${type}/${id}: $axf is '${a.$axf}', expected '${env.frame}'`);
  if (a.type !== type) s.bad(`${type}/${id}: type is '${a.type}'`);
  if (a.id !== id) s.bad(`${type}/${id}: id is '${a.id}', the file name says '${id}'`);
  if (!new RegExp(env.idPattern).test(a.id ?? '')) s.bad(`${type}/${id}: id does not match ${env.idPattern}`);
  const data = a.data ?? {};
  for (const k of spec.required ?? []) if (data[k] === undefined) s.bad(`${type}/${id}: data.${k} missing`);
  for (const [k, allowed] of Object.entries(spec.enums ?? {})) {
    if (data[k] !== undefined && !allowed.includes(data[k])) s.bad(`${type}/${id}: data.${k} '${data[k]}' not one of ${allowed.join(', ')}`);
  }
  for (const [k, keys] of Object.entries(spec.nested ?? {})) {
    for (const n of keys) if (data[k]?.[n] === undefined) s.bad(`${type}/${id}: data.${k}.${n} missing`);
  }
  for (const [k, v] of Object.entries(expect)) if (data[k] !== v) s.bad(`${type}/${id}: data.${k} is '${data[k]}', expected '${v}'`);
  if (type === 'color-theme') {
    for (const [k, v] of Object.entries(data.tokens ?? {})) if (!COLOUR.test(String(v).trim())) s.bad(`${type}/${id}: token ${k} '${v}' is not a colour`);
  }
  if (type === 'style-theme') {
    for (const k of ['fontSize', 'space', 'borderWidth', 'motion', 'blur', 'headingWeight', 'tracking']) {
      if (data[k] !== undefined && typeof data[k] !== 'number') s.bad(`${type}/${id}: data.${k} is not a number`);
    }
    for (const k of ['sm', 'md', 'lg']) if (data.radius && typeof data.radius[k] !== 'number') s.bad(`${type}/${id}: data.radius.${k} is not a number`);
  }
  if (results.at(-1).fail.length === before) s.ok(`${type}/${id} valid`);
}

function checkThemes() {
  const s = section('themes');
  checkAsset(s, 'color-theme', 'xg-dark', { scheme: 'dark' });
  checkAsset(s, 'color-theme', 'xg-light', { scheme: 'light' });
  checkAsset(s, 'style-theme', 'xg-style');
}

/* ---------------- run ---------------- */

checkScreens();
checkOffline();
await checkSample();
checkThemes();

const failed = results.reduce((n, s) => n + s.fail.length, 0);
if (JSON_OUT) {
  console.log(JSON.stringify({ ok: failed === 0, failed, sections: results }, null, 2));
} else {
  for (const s of results) {
    console.log(`${s.fail.length ? '✗' : '✓'} ${s.name}`);
    for (const m of s.pass) console.log(`    ok   ${m}`);
    for (const m of s.fail) console.log(`    FAIL ${m}`);
  }
  console.log(failed ? `\ncheck-mockup: ${failed} failure(s)` : '\ncheck-mockup: all checks pass');
}
process.exit(failed ? 1 : 0);
