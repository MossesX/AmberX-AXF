#!/usr/bin/env node
/**
 * rules-brief.mjs — the rules a run reads come from the Rules plugin's store, put into its brief just before it starts.
 *
 * Build Studio and the pipeline still run in the old console: they read the rules from the old table and write them
 * into every brief ("Rules every build follows (Build Studio → Rules; …):"). The old console is not changed. Every
 * run (a step, a retry, a fix run, a CI fix, a conflict fix) is started by deploy/claude-headless.sh with a brief
 * file, so the swap is done there: this file takes the rules part out of the brief and puts in the list the rules
 * store holds now (rules-store@1, through its one door: framework/core/framework-rules.mjs), for what the step
 * touches. The pipeline's brief file is never written; the launcher hands the run the swapped text.
 *
 *   node deploy/rules-brief.mjs swap --brief <file> --out <file> [--name <run>] [--json]
 *   node deploy/rules-brief.mjs show --brief <file>            the block it would put in, nothing written
 *   node deploy/rules-brief.mjs list [--json]                  the list itself, asked once (the new console's pipeline
 *                                                              hands it to Build Studio with every ask for builds)
 *
 * One list, with its version. The block names the version, and its last line asks the run to repeat it in its
 * result ("Rules version: …"), so every step's report says which rules it had.
 *
 *   on      listed and enforced
 *   watch   listed apart: the run says in its result what it would have broken; it does not stop the step
 *   off     not sent
 *
 * Which rules a step gets: every rule that is on or watched and applies to it. A rule for `all` always does. The
 * step's files (the brief's own list) say what it touches (framework-rules.mjs scopesFor). A rule is left out only
 * when it is for kinds of work the step does not touch, and the old place did not send it either: a rule the old
 * brief carried still applies (the old place knew the build's scopes), and a rule for one named app is always sent,
 * because a path cannot say which app a step is for. A brief that names no files gets every rule.
 *
 * Where the list comes from, and never two of them:
 *   store        the door answered what Brett set in the Rules plugin
 *   defaults     the framework's shipped defaults are in force: the door says so itself (no database, nothing
 *                saved), the door is not there (the plugin's host was removed: 404), or it is switched off by hand
 *                (AXF_RULES_URL=off)
 *   unreachable  no answer, a refusal or an answer that is not a list. The run does NOT start on a guess: it waits,
 *                asks again every AXF_RULES_RETRY_S (30) seconds, and Brett is told once (the run's log, and one
 *                alert). AXF_RULES_WAIT_S caps the wait (0 = no cap); past it the swap ends with exit 75.
 *
 * A brief with no rules part gets one only when it is a pipeline run (name pv1-…, or AXF_RULES_BRIEF=always); any
 * other headless session is left as it is and the door is not asked. AXF_RULES_BRIEF=off switches the swap off.
 *
 * The new console's pipeline (apps/devconsole/plugins/pipeline) hands Build Studio the same list (`list`), and Build
 * Studio writes it into each brief; the swap at launch stays, so a run always starts under the list in force when it
 * starts, with its version. When the old console's pipeline is gone, the parts about the old Rules tab can go.
 *
 * Exit: 0 swapped (or nothing to do), 2 bad arguments, 75 gave up waiting. Holds no credential and reads no table.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ALL, STORE_FRAME, defaultSlice, doorUrl, loadRules, scopesFor } from '../framework/core/framework-rules.mjs';

export const FRAME = 'rules-brief@1';
/** The first line of a rules part, the old place's and this file's. */
export const HEAD_RE = /^Rules every build follows \([^\n]*\):[ \t]*$/m;
export const OLD_HEAD = 'Rules every build follows (Build Studio → Rules; only rules that are on):';
/** What follows a rules part in every brief the pipeline writes (build-studio pipeline.py, pipeline-v1 fixer.py, jam.py). */
const NEXT_PARTS = ['\n\nStep: ', '\n\nFix: ', '\n\nFix run: ', '\n```'];
const QUERY = Object.freeze({ owner: 'framework', kind: 'rule' });
const PIPELINE_RUN_RE = /^(axf-)?pv1-/;

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const oneBlock = (s) => String(s ?? '').replace(/\r/g, '').replace(/\n[ \t]*(\n[ \t]*)+/g, '\n').trim();
const isRow = (r) => !!r && typeof r === 'object' && typeof r.id === 'string' && typeof r.title === 'string' && typeof r.text === 'string'
  && Array.isArray(r.appliesTo) && ['on', 'watch', 'off'].includes(r.state);

// ------------------------------------------------------------------ reading a brief

/** Every rules part of a brief: [{ start, end, text }] (a fix run's brief quotes the step's brief, so it can sit anywhere). */
export function findBlocks(brief) {
  const text = String(brief ?? '');
  const out = [];
  let from = 0;
  for (;;) {
    const m = HEAD_RE.exec(text.slice(from));
    if (!m) break;
    const start = from + m.index;
    const body = start + m[0].length;
    let end = -1;
    for (const n of NEXT_PARTS) { const i = text.indexOf(n, body); if (i >= 0 && (end < 0 || i < end)) end = i; }
    if (end < 0) { const i = text.indexOf('\n\n', body); end = i >= 0 ? i : text.length; }
    out.push({ start, end, text: text.slice(start, end) });
    from = end;
  }
  return out;
}

/** The files a brief says its step touches (the step's list, a conflict fix's files, a fix run's "The step's files:"). */
export function filesOf(brief) {
  const text = String(brief ?? '');
  const out = new Set();
  const lists = /^(?:Where the splitter expects this step to work[^\n]*|Files this step may touch:|Files git could not merge[^\n]*)\n((?:- [^\n]+\n?)+)/gm;
  for (const m of text.matchAll(lists)) for (const l of m[1].split('\n')) { const f = l.replace(/^- /, '').trim(); if (f) out.add(f); }
  for (const m of text.matchAll(/^The step's files: ([^\n]+)$/gm)) {
    if (m[1].startsWith('(')) continue;
    for (const f of m[1].split(',')) if (f.trim()) out.add(f.trim());
  }
  return [...out];
}

/** Was this rule in the old place's list? (by its name at the start of a numbered line) */
export const inBlock = (block, title) => !!title && new RegExp(`^\\d+\\. ${esc(String(title).trim())}(: |$)`, 'm').test(String(block || ''));

// ------------------------------------------------------------------ which rules, and the block

/**
 * The rules of a list that a step gets: { on, watch, left } (rows, in the list's order). `files` = what the step
 * touches (none = every rule), `old` = the rules part the old place wrote (a rule it carried still applies).
 */
export function rulesForStep(rules, { files = [], old = '', doc = loadRules() } = {}) {
  const generic = new Set((doc.scopes || []).map((s) => s.id).filter((s) => s !== ALL));
  const touched = files.length ? scopesFor(files, doc) : [ALL];
  const everything = touched.includes(ALL);
  const applies = (r) => everything || r.appliesTo.includes(ALL) || r.appliesTo.some((s) => !generic.has(s) || touched.includes(s)) || inBlock(old, r.title);
  const on = []; const watch = []; const left = [];
  for (const r of rules) {
    if (r.state !== 'on' && r.state !== 'watch') continue;
    if (!applies(r)) left.push(r);
    else (r.state === 'on' ? on : watch).push(r);
  }
  return { on, watch, left, touched };
}

const line = (n, r) => `${n}. ${oneBlock(r.title)}: ${oneBlock(r.text)}`.replace(/[: ]+$/, '');

/** The rules part as a brief carries it: one list, its version, watched rules apart. Never holds an empty line. */
export function blockOf({ on, watch }, { version, source }) {
  const from = source === 'store' ? 'the Rules plugin' : "the framework's shipped defaults";
  const counts = `${on.length} on${watch.length ? `, ${watch.length} watched` : ''}`;
  const out = [`Rules every build follows (${from}, version ${version}; ${counts}; only rules that are on or watched and apply to what this step touches):`];
  on.forEach((r, i) => out.push(line(i + 1, r)));
  if (!on.length) out.push('(no rule that is on applies to this step)');
  if (watch.length) {
    out.push('Watched, not enforced (these do not stop the step: keep them where you can, and say in your result which of them your work would have broken):');
    watch.forEach((r, i) => out.push(line(on.length + i + 1, r)));
  }
  out.push(`Rules version: ${version} (${from}). Repeat this line in your result, so the step's report says which rules it had.`);
  return out.join('\n');
}

/** Where the old place's list and the new one differ, in plain words ([] = the same rules, by name). */
export function differences(old, { on, watch }, rules) {
  if (!old || !String(old).split('\n')[0].includes('Build Studio')) return [];   // only the old place's own list is compared
  const out = [];
  const sent = [...on, ...watch];
  for (const r of watch) if (inBlock(old, r.title)) out.push(`"${r.title}" is on in the old Rules tab; the Rules plugin only watches it`);
  for (const r of sent) if (!inBlock(old, r.title)) out.push(`"${r.title}" is not in the old Rules tab's list (new, renamed or off there); it is sent`);
  const names = new Set(rules.filter((r) => r.state !== 'off').map((r) => String(r.title).trim()));
  let n = 1;
  for (const l of old.split('\n').slice(1)) {
    const m = l.match(/^(\d+)\. (.*)$/);
    if (!m || Number(m[1]) !== n) continue;
    n += 1;
    if (![...names].some((t) => m[2] === t || m[2].startsWith(`${t}: `))) out.push(`the old Rules tab lists "${m[2].split(': ')[0].slice(0, 80)}"; in the Rules plugin it is off or there is no rule of that name, so it was not sent`);
  }
  return out;
}

/**
 * The brief with its rules part(s) replaced by the list of `slice` (pure). `insert` puts a rules part first in a brief
 * that has none. → { text, changed, replaced, inserted, version, source, on, watch, left, differs }
 */
export function swapBrief(brief, slice, { insert = false, doc = loadRules() } = {}) {
  const text = String(brief ?? '');
  const blocks = findBlocks(text);
  const old = blocks.map((b) => b.text).join('\n');
  const picked = rulesForStep(slice.rules, { files: filesOf(text), old, doc });
  const block = blockOf(picked, slice);
  let out = text;
  for (const b of [...blocks].reverse()) out = out.slice(0, b.start) + block + out.slice(b.end);
  const inserted = !blocks.length && insert;
  if (inserted) out = `${block}\n\n${text}`;
  return { text: out, changed: out !== text, replaced: blocks.length, inserted, version: slice.version, source: slice.source,
    on: picked.on.map((r) => r.id), watch: picked.watch.map((r) => r.id), left: picked.left.map((r) => r.id), touched: picked.touched,
    differs: differences(blocks[0]?.text || '', picked, slice.rules) };
}

// ------------------------------------------------------------------ the door

/**
 * Ask the door for the framework's rules that are on or watched: { state: 'store' | 'defaults' | 'unreachable',
 * slice?, reason }. Unlike rulesThroughDoor (which always answers something), this says when nobody answered, so a
 * run can wait instead of starting on a list that may not be Brett's. Never throws.
 *   opts: { url, fetch, token, timeoutMs (6000), doc, env }
 */
export async function askDoor(opts = {}) {
  const env = opts.env || process.env;
  const doc = opts.doc || loadRules();
  const defaults = (reason) => ({ state: 'defaults', slice: defaultSlice(QUERY, doc, reason), reason });
  const url = opts.url === undefined ? doorUrl(env) : String(opts.url || '').replace(/\/+$/, '');
  if (!url) return defaults('the door is switched off (AXF_RULES_URL=off)');
  const ask = opts.fetch || globalThis.fetch;
  if (typeof ask !== 'function') return { state: 'unreachable', reason: 'this Node has no fetch' };
  // the hub's own token goes to the hub only: a door named by hand (AXF_RULES_URL) is asked without it
  const hub = String(env.AXHUB_URL || 'https://axhub.amberxai.com').replace(/\/+$/, '').replace(/\/mcp$/, '');
  const token = opts.token ?? (url.startsWith(`${hub}/`) ? env.AXHUB_TOKEN ?? '' : '');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs || 6000);
  try {
    const res = await ask(`${url}?${new URLSearchParams(QUERY)}`, { headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: ctl.signal });
    if (res.status === 404 || res.status === 410) return defaults(`the rules door is not there (${url} answered ${res.status}): the Rules plugin's store is not installed on that host`);
    if (!res.ok) return { state: 'unreachable', reason: `the rules door answered ${res.status}` };
    const body = await res.json();
    if (!body || body.frame !== STORE_FRAME || !Array.isArray(body.rules) || typeof body.version !== 'string' || !body.version || !body.rules.every(isRow))
      return { state: 'unreachable', reason: 'the rules door answered something that is not a list of rules' };
    const rules = body.rules.filter((r) => r.owner === 'framework' && (r.kind || 'rule') === 'rule');
    if (body.source === 'store') return { state: 'store', slice: { frame: STORE_FRAME, source: 'store', version: body.version, rules }, reason: '' };
    const reason = String(body.reason || 'the store says its shipped defaults are in force');
    return { state: 'defaults', slice: { frame: STORE_FRAME, source: 'defaults', version: body.version.startsWith('d') ? body.version : `d${body.version}`, rules, reason }, reason };
  } catch (e) {
    return { state: 'unreachable', reason: `the rules door could not be reached (${e && e.name === 'AbortError' ? 'timed out' : (e && (e.cause?.code || e.message)) || e})` };
  } finally { clearTimeout(timer); }
}

/** The alert Brett gets when a run waits for its rules (the pipeline's own "a build can't move" kind). */
export function waitingAlert(name, reason) {
  return { source: 'pipeline-v1', severity: 'warning', key: `pipeline-v1:stuck:rules:${String(name || 'run').slice(0, 80)}`,
    title: `${name || 'A run'} is waiting for its rules`.slice(0, 200),
    body: `The Rules plugin's store cannot be reached: ${reason}. The run has not started and will not start on a guess: it asks again every few seconds and starts by itself when the store answers.`.slice(0, 1500),
    link: 'view:build-studio', meta: { run: String(name || ''), reason: String(reason || '').slice(0, 300) } };
}

async function tell(alert, env) {
  if (env.AXF_RULES_NOTIFY === 'off') return false;
  try {
    const { postAlert } = await import('./claude-login-notify.mjs');
    return postAlert(alert, { ...env, AXF_LOGIN_NOTIFY: 'on', AXF_LOGIN_NOTIFY_CMD: env.AXF_RULES_NOTIFY_CMD || '' });
  } catch { return false; }
}

/**
 * The list a run starts under, waiting while nobody answers: { slice, waited (seconds), asked } or { gaveUp, reason }.
 *   opts: askDoor's, plus { name, retryMs, waitMs (0 = no cap), sleep, say (a line for the log), tell (the alert) }
 */
export async function rulesOrWait(opts = {}) {
  const env = opts.env || process.env;
  const num = (v, d) => (Number.isFinite(Number(v)) && String(v ?? '') !== '' ? Number(v) : d);
  const retryMs = opts.retryMs ?? Math.max(1, num(env.AXF_RULES_RETRY_S, 30)) * 1000;
  const waitMs = opts.waitMs ?? Math.max(0, num(env.AXF_RULES_WAIT_S, 0)) * 1000;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const say = opts.say || (() => {});
  const send = opts.tell || ((a) => tell(a, env));
  let waited = 0; let asked = 0; let told = false;
  for (;;) {
    const a = await askDoor(opts);
    asked += 1;
    if (a.state !== 'unreachable') {
      if (told) say(`# rules: the rules store answers again after ${Math.round(waited / 1000)} s; the run starts`);
      return { slice: a.slice, waited: Math.round(waited / 1000), asked };
    }
    if (!told) {
      told = true;
      say(`# rules: WAITING. ${a.reason}. This run does not start without the rules Brett set: asking again every ${Math.round(retryMs / 1000)} s${waitMs ? `, for at most ${Math.round(waitMs / 1000)} s` : ''}.`);
      const sent = await send(waitingAlert(opts.name, a.reason));
      say(sent ? '# rules: Brett was told (one alert)' : '# rules: the alert to Brett could not be sent; this log is where it says so');
    }
    if (waitMs && waited >= waitMs) return { gaveUp: true, reason: a.reason, waited: Math.round(waited / 1000), asked };
    await sleep(retryMs);
    waited += retryMs;
  }
}

// ------------------------------------------------------------------ CLI

function arg(argv, name) { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] ?? '' : ''; }

export async function main(argv = process.argv.slice(2), env = process.env, io = {}) {
  const out = io.out || ((s) => process.stdout.write(`${s}\n`));
  const say = io.say || ((s) => process.stderr.write(`${s}\n`));
  const cmd = argv[0];
  const briefFile = arg(argv, 'brief'); const outFile = arg(argv, 'out'); const name = arg(argv, 'name');
  const json = argv.includes('--json');
  if (cmd === 'list') {
    // the list as the new console's pipeline hands it to Build Studio (PIPELINE.md: `rules` on pipeline.next / .running):
    // asked once, never waited on. `unreachable` hands in nothing; the run's brief then gets its rules at launch (swap).
    const a = await askDoor({ ...io.door, env });
    const rules = (a.slice?.rules || []).filter((r) => r.state === 'on' || r.state === 'watch').map((r) => ({ id: r.id, title: r.title, text: r.text, why: r.why || '', appliesTo: r.appliesTo, state: r.state }));
    const got = { frame: FRAME, ok: a.state !== 'unreachable', state: a.state, source: a.slice?.source || '', version: a.slice?.version || '', reason: a.reason || '', rules };
    out(json ? JSON.stringify(got) : a.state === 'unreachable' ? `# rules: not read: ${a.reason}`
      : [`# rules: ${rules.length} from ${a.state === 'store' ? 'the Rules plugin' : "the framework's shipped defaults"}, version ${got.version}`, ...rules.map((r, i) => `${i + 1}. ${r.title}${r.state === 'watch' ? ' (watched)' : ''}`)].join('\n'));
    return 0;
  }
  if (!['swap', 'show'].includes(cmd) || !briefFile || (cmd === 'swap' && !outFile)) {
    say('usage: node deploy/rules-brief.mjs swap --brief <file> --out <file> [--name <run>] [--json] | show --brief <file> | list [--json]');
    return 2;
  }
  let brief;
  try { brief = readFileSync(briefFile, 'utf8'); } catch (e) { say(`rules-brief: the brief cannot be read (${e.message})`); return 2; }
  const mode = String(env.AXF_RULES_BRIEF || 'on').toLowerCase();
  const has = findBlocks(brief).length > 0;
  const insert = mode === 'always' || PIPELINE_RUN_RE.test(name);
  if (mode === 'off' || (!has && !insert)) {
    if (cmd === 'swap') writeFileSync(outFile, brief);
    const why = mode === 'off' ? 'switched off (AXF_RULES_BRIEF=off)' : 'the brief has no rules part and is not a pipeline run';
    out(json ? JSON.stringify({ frame: FRAME, ok: true, changed: false, why }) : `# rules: the brief is left as it is: ${why}`);
    return 0;
  }
  const got = await rulesOrWait({ ...io.door, env, name, say });
  if (got.gaveUp) {
    out(json ? JSON.stringify({ frame: FRAME, ok: false, waited: got.waited, reason: got.reason }) : `# rules: gave up after ${got.waited} s: ${got.reason}. The run did not start.`);
    return 75;
  }
  const r = swapBrief(brief, got.slice, { insert });
  if (cmd === 'show') { out(findBlocks(r.text)[0]?.text || ''); return 0; }
  writeFileSync(outFile, r.text);
  const where = r.source === 'store' ? 'the Rules plugin' : "the framework's shipped defaults";
  const lineOut = `# rules: this run reads ${r.on.length} rule${r.on.length === 1 ? '' : 's'}${r.watch.length ? ` and ${r.watch.length} watched` : ''} from ${where}, version ${r.version}`
    + `${r.source === 'store' ? '' : ` (${got.slice.reason || 'defaults'})`}${r.replaced ? '; the old Rules tab\'s list was taken out of the brief' : ''}`;
  if (json) out(JSON.stringify({ frame: FRAME, ok: true, changed: r.changed, version: r.version, source: r.source, on: r.on, watch: r.watch, left: r.left, replaced: r.replaced, inserted: r.inserted,
    waited: got.waited, differs: r.differs, reason: got.slice.reason || '', line: lineOut }));
  else { out(lineOut); for (const d of r.differs) out(`# rules: the old Rules tab no longer counts, and it differs: ${d}`); }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await main());
