#!/usr/bin/env node
/**
 * Builds read their rules from the Rules plugin's store (deploy/rules-brief.mjs + deploy/claude-headless.sh), on a
 * stand-in: the door is played by this file, `claude` and `tmux` by two small scripts in a temp HOME. Nothing on this
 * machine changes and nothing leaves it.
 *
 *   node deploy/rules-brief.test.mjs
 *
 * Fails when:
 *   - a way the pipeline starts a run does not come through the launcher with a brief file (a step, a retry, a fix
 *     run, a CI fix, a conflict fix), so its rules could not be swapped
 *   - a brief of any of those shapes keeps the old Rules tab's list, gets two lists, or loses a word outside its rules
 *   - a screen, an app, a plugin or a server build gets other rules than it got before, with the same rules in both places
 *   - a rule that is off is sent, a watched rule is sent as enforced (or stops the run), or the list has no version
 *   - a broken rule that is on does not fail its CI check with the rule's name, a watched one fails it, or an off one runs
 *   - the Rules plugin's host removed leaves a run with no rules instead of the framework's defaults
 *   - a run starts when the store cannot be reached, Brett is not told, or told more than once
 *   - the launcher starts `claude` on the old list, or its session-end line does not say which rules version it had
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STORE_FRAME, loadRules, rulesVersion, sliceRules, storeDefaults } from '../framework/core/framework-rules.mjs';
import { CHECKS, memTree, resultWords, runCheck } from '../framework/core/rules-checks.mjs';
import { HEAD_RE, OLD_HEAD, askDoor, blockOf, filesOf, findBlocks, main, rulesForStep, rulesOrWait, swapBrief, waitingAlert } from './rules-brief.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
let failed = 0; let passed = 0;
const check = (name, ok, detail = '') => { if (ok) passed += 1; else { failed += 1; console.error(`✗ ${name}${detail ? `\n    ${detail}` : ''}`); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const doc = loadRules();
const rows = sliceRules(storeDefaults(doc), { owner: 'framework', kind: 'rule', state: 'any' });
const sliceOf = (list, source = 'store') => { const rules = list.filter((r) => r.state !== 'off'); return { frame: STORE_FRAME, source, version: `${source === 'store' ? '' : 'd'}${rulesVersion(rules)}`, rules }; };
const withState = (id, state, list = rows) => list.map((r) => (r.id === id ? { ...r, state } : r));

// ------------------------------------------------------------------ the old place, word for word
// build-studio/server/rules.py rules_for + brief, pipeline.py step_brief, pipeline-v1 fixer.py and jam.py briefs.

const oldRulesFor = (table, scopes = null) => table.filter((r) => r.state === 'on' && (!scopes || !scopes.length || r.appliesTo.includes('all') || r.appliesTo.some((s) => scopes.includes(s))));
const oldBrief = (rules) => (!rules.length ? '' : [OLD_HEAD, ...rules.map((r, i) => `${i + 1}. ${r.title}: ${r.text}`.replace(/[: ]+$/, ''))].join('\n'));
const DONE = 'Done means:\n1. Only the files this step lists changed.\n2. The tests pass.';
const stepBrief = (rulesText, step) => [rulesText, `Step: ${step.title}`, step.text,
  step.files?.length ? `${step.fromSplitter ? "Where the splitter expects this step to work (worked out from the step's text; it runs side by side with steps that work elsewhere, so stay inside these where you can):\n" : 'Files this step may touch:\n'}${step.files.map((f) => `- ${f}`).join('\n')}` : '', DONE].filter(Boolean).join('\n\n');
const ciFixBrief = (rulesText) => [rulesText, "Fix: CI went red on PR #12 (https://example.test/pr/12) for build 'A build'. This is fix attempt 1 of 3; it goes out as its own PR on top of the build's branch claude/pv1-p-1.",
  'Failing jobs:\n- framework', 'CI run: https://example.test/run/1', 'Failing log (last lines):\n```\nboom\n\nStep: not a step\n```', DONE].filter(Boolean).join('\n\n');
const conflictBrief = (rulesText) => [rulesText, "Fix: PR #12 (https://example.test/pr/12) for build 'A build' conflicts with main: main moved while the build ran. This is fix attempt 1 of 3.",
  'Files git could not merge (they hold conflict markers):\n- apps/devconsole/main.mjs\n- framework/ui/axf.css', DONE].filter(Boolean).join('\n\n');
const retryBrief = (brief) => [brief.trimEnd(), 'This is a re-run (try 2 of 3). The run before this one did not finish the step. What went wrong:\n\nTry 1 of 3: it did not finish the step\n(it left no log)',
  'The worktree still holds what earlier runs left. Look at it first.'].join('\n\n');
const fixRunBrief = (brief, step) => ["Fix run: step 'A step' of build 'A build' failed 3 times in a row. Find out why and repair the cause.", `The step's brief:\n\`\`\`\n${brief.trim()}\n\`\`\``,
  `The step's files: ${step.files.join(', ')}`, 'The failures:\n\nTry 1 of 3: it did not finish the step', DONE].join('\n\n');

const KINDS = {
  screen: { scopes: ['ui'], files: ['framework/react/components/Thing.tsx', 'framework/ui/axf.css'] },
  app: { scopes: ['app'], files: ['framework/templates/react-ts/package.json', 'framework/cli/build-engine.mjs'] },
  plugin: { scopes: ['plugin'], files: ['apps/console-web/plugins/some-plugin/install.mjs'] },
  server: { scopes: ['server'], files: ['services/axf-data/tables.py'] },
};
const stepOf = (k) => ({ title: `A ${k} build`, text: 'Do the thing.\n\nIn two parts.', files: KINDS[k].files, fromSplitter: true });
/** The rules a swapped brief carries: [{ n, title, text }] of the enforced part, and of the watched part. */
function listOf(brief) {
  const b = findBlocks(brief)[0];
  if (!b) return { on: [], watch: [], head: '', last: '' };
  const lines = b.text.split('\n'); const on = []; const watch = []; let into = on; let n = 1;
  for (const l of lines.slice(1, -1)) {
    if (l.startsWith('Watched, not enforced')) { into = watch; continue; }
    const m = l.match(/^(\d+)\. ([\s\S]*)$/);
    if (m && Number(m[1]) === n) { into.push(m[2]); n += 1; } else if (into.length) into[into.length - 1] += `\n${l}`;
  }
  return { on, watch, head: lines[0], last: lines[lines.length - 1] };
}
const flat = (s) => s.replace(/\n\s*\n/g, '\n');
const asSent = (rules) => rules.map((r) => flat(`${r.title}: ${r.text}`));

// ------------------------------------------------------------------ 1. every way a run is started comes through the launcher

// The old pipeline's code is found by its parts, not by one path: this file must not count as a reference its uninstall
// would have to clean up. When that plugin is gone this part is skipped, and this file goes with it.
const PV1 = join(ROOT, 'apps', 'console-web', 'plugins', ['pipeline', 'v1'].join('-'), 'server');
if (existsSync(join(PV1, 'launcher.py'))) {   // read only: the old console is not changed, and this part goes when it does
  const src = Object.fromEntries(['__init__', 'launcher', 'fixer', 'jam', 'splitter', 'runner', 'driver', 'prci', 'throttle'].map((f) => [f, existsSync(join(PV1, `${f}.py`)) ? readFileSync(join(PV1, `${f}.py`), 'utf8') : '']));
  const all = Object.values(src).join('\n');
  check('the pipeline starts a process that keeps running in one place only (launcher.start_step)', (all.match(/subprocess\.Popen\(/g) || []).length === 1 && /def start_step[\s\S]*?brief\.write_text\(plan\["brief"\]\)[\s\S]*?subprocess\.Popen\(plan\["argv"\]/.test(src.launcher));
  const plans = [...all.matchAll(/argv = \["bash", str\((?:launcher\.)?headless\(\)\), "--name", name, "--brief", str\((?:brief_file|bf)\)/g)];
  check('a step, a retry or fix run, and a CI or conflict fix each make their run as: the launcher with --brief <file>', plans.length === 3 && /def launch_plan/.test(src.launcher) && /def fix_plan/.test(src.fixer) && /def plan\(/.test(src.jam), `${plans.length} plans`);
  check('every start is start_step: steps and fixes (__init__), retries and fix runs (jam)', (src.__init__.match(/launcher\.start_step\(/g) || []).length === 2 && (src.jam.match(/launcher\.start_step\(/g) || []).length === 2);
  check('the launcher the pipeline names is deploy/claude-headless.sh', /root\(\) \/ "deploy\/claude-headless\.sh"/.test(src.launcher));
  check('the one call that goes around the launcher is the splitter asking the model, and it carries no build rules', /"\$CLAUDE" "\$@" < "\$DIR\/prompt\.txt"/.test(src.splitter) && !/Rules every build follows/.test(src.splitter)
    && !Object.entries(src).some(([f, t]) => f !== 'splitter' && /shutil\.which\("claude"/.test(t)));
  check('the old place still writes the list this file looks for', src.fixer.includes(`"${OLD_HEAD}"`));
}
const sh = readFileSync(join(HERE, 'claude-headless.sh'), 'utf8');
check('the launcher reads the brief only after the swap, in both ways it starts a run', !/cat "\$brief"/.test(sh) && (sh.match(/cat "\$brief_in"/g) || []).length === 2 && sh.indexOf('swap_rules; rules_rc=$?') < sh.indexOf('prompt="$(cat "$brief_in")"'));

// ------------------------------------------------------------------ 2. every brief shape: one list, the rest untouched

const table = rows;   // the same rules in both places
const store = sliceOf(table);
const oldAll = oldBrief(oldRulesFor(table));
const step = stepOf('screen');
const shapes = {
  step: stepBrief(oldAll, step), 'CI fix': ciFixBrief(oldAll), 'conflict fix': conflictBrief(oldAll),
  retry: retryBrief(stepBrief(oldAll, step)), 'fix run': fixRunBrief(stepBrief(oldAll, step), step),
};
for (const [name, brief] of Object.entries(shapes)) {
  const r = swapBrief(brief, store);
  const blocks = findBlocks(r.text);
  check(`${name}: the old Rules tab's list is taken out and one list is put in`, r.replaced === 1 && blocks.length === 1 && !r.text.includes('Build Studio → Rules') && r.text.includes(`version ${store.version}`));
  check(`${name}: nothing outside the rules changes`, r.text.replace(blocks[0].text, oldAll) === brief);
  check(`${name}: the list has no empty line, so it is read as one part`, !blocks[0].text.includes('\n\n'));
  check(`${name}: swapping again changes nothing`, swapBrief(r.text, store).text === r.text);
  check(`${name}: its last line asks for the version in the result`, blocks[0].text.split('\n').pop().startsWith(`Rules version: ${store.version} `));
}
check('a brief with no rules part gets one first when it is a pipeline run', (() => { const r = swapBrief(stepBrief('', step), store, { insert: true }); return r.inserted && HEAD_RE.test(r.text.split('\n')[0]) && r.text.endsWith(stepBrief('', step)); })());
check('and is left alone when it is not', swapBrief('Say hello.', store).text === 'Say hello.');
check('the files a step touches are read from its brief', same(filesOf(shapes.step), step.files) && same(filesOf(shapes['conflict fix']), ['apps/devconsole/main.mjs', 'framework/ui/axf.css']) && same(filesOf(shapes['fix run']), step.files) && !filesOf(shapes['CI fix']).length);

// ------------------------------------------------------------------ 3. the same rules before and after

for (const k of Object.keys(KINDS)) {
  // as the pipeline runs builds today: no scopes on the build, so the old place sent every rule that is on
  const before = oldRulesFor(table);
  const after = listOf(swapBrief(stepBrief(oldBrief(before), stepOf(k)), store).text);
  check(`a ${k} build gets the same rules as before, in the same order and words`, same(after.on, asSent(before)) && !after.watch.length, `${after.on.length} now, ${before.length} before`);
  // a build that names its scopes: nothing the old place sent is lost; what is added is for a named app or for what the step's files touch
  const scoped = oldRulesFor(table, KINDS[k].scopes);
  const r = swapBrief(stepBrief(oldBrief(scoped), stepOf(k)), store);
  const got = listOf(r.text).on;
  const generic = new Set(doc.scopes.map((s) => s.id));
  const extra = r.on.filter((id) => !scoped.some((x) => x.id === id)).map((id) => table.find((x) => x.id === id));
  check(`a ${k} build that names its scopes loses no rule and keeps their order`, same(got.filter((t) => asSent(scoped).includes(t)), asSent(scoped)));
  check(`what a scoped ${k} build gets on top is for a named app or for what its files touch`, extra.every((x) => x.appliesTo.some((s) => !generic.has(s) || r.touched.includes(s))), extra.map((x) => x.id).join(', '));
  check(`a rule for another kind of work is not sent to a scoped ${k} build`, r.left.every((id) => { const x = table.find((y) => y.id === id); return !x.appliesTo.includes('all') && x.appliesTo.every((s) => generic.has(s) && !r.touched.includes(s)); }));
}
check('a fix (no file list) gets every rule that is on', same(listOf(swapBrief(ciFixBrief(oldAll), store).text).on, asSent(oldRulesFor(table))));
check('a new rule in the Rules plugin reaches the steps it applies to, and only them', (() => {
  const added = [...table, { ...table[0], id: 'r-new', title: 'A new server rule', text: 'Servers do it this way.', appliesTo: ['server'], order: table.length + 1 }];
  const s = sliceOf(added);
  return swapBrief(stepBrief(oldAll, stepOf('server')), s).on.includes('r-new') && !swapBrief(stepBrief(oldAll, stepOf('screen')), s).on.includes('r-new') && swapBrief(ciFixBrief(oldAll), s).on.includes('r-new');
})());
check('the order is the Rules plugin\'s, not the old tab\'s', (() => { const moved = [table[3], ...table.filter((_, i) => i !== 3)]; return listOf(swapBrief(shapes.step, sliceOf(moved)).text).on[0] === asSent([table[3]])[0]; })());
check('changed words in the Rules plugin are what the run reads', listOf(swapBrief(shapes.step, sliceOf(table.map((r, i) => (i === 0 ? { ...r, text: 'New words.' } : r)))).text).on[0] === `${table[0].title}: New words.`);

// ------------------------------------------------------------------ 4. off is not sent, watch is reported and does not stop

const offId = table[1].id; const watchId = table[2].id;
const mixed = withState(watchId, 'watch', withState(offId, 'off'));
const mr = swapBrief(shapes.step, sliceOf(mixed));
const ml = listOf(mr.text);
check('a rule switched off is not sent', !mr.text.includes(table[1].title) && !mr.on.includes(offId) && !mr.watch.includes(offId));
check('a watched rule is listed apart, not with the enforced ones', same(mr.watch, [watchId]) && same(ml.watch, asSent([table[2]])) && !ml.on.includes(asSent([table[2]])[0]) && mr.text.includes('Watched, not enforced (these do not stop the step'));
check('the first line counts them', ml.head.includes(`${mr.on.length} on, 1 watched`));
check('the difference with the old Rules tab is said in plain words', mr.differs.some((d) => d.includes(table[1].title) && d.includes('it is off or there is no rule of that name')) && mr.differs.some((d) => d.includes(table[2].title) && d.includes('only watches')));
check('no difference is said when both places hold the same', !swapBrief(shapes.step, store).differs.length);
check('a rule the old tab still lists that the Rules plugin does not have is said too', swapBrief(stepBrief(`${oldAll}\n${table.length + 1}. Typed in the old tab: do this.`, step), store).differs.some((d) => d.includes('Typed in the old tab')));
check('one version for one list: it changes when a rule is switched', sliceOf(mixed).version !== store.version && mr.version === sliceOf(mixed).version);
check('no rule on at all still says so, with a version', (() => { const b = blockOf(rulesForStep([], {}), { version: '0-00000000', source: 'store' }); return b.includes('(no rule that is on applies to this step)') && b.includes('Rules version: 0-00000000'); })());

// CI runs the checks of the same list: a broken rule that is on fails with its name, a watched one is reported, an off one does not run
const c = CHECKS.find((x) => x.id === 'rule-stored-on-axhub');
const ruleId = c.rules.find((id) => rows.some((r) => r.id === id));
const rule = rows.find((r) => r.id === ruleId);
const others = c.rules.filter((id) => id !== ruleId);
const stateRows = (state) => rows.map((r) => (r.id === ruleId ? { ...r, state } : others.includes(r.id) ? { ...r, state: 'off' } : r));
const broken = memTree({ files: { 'apps/devconsole/plugins/x/index.ts': 'export const keep = () => localStorage.setItem("a", "b");\n' } });
const onRun = runCheck(c.id, { tree: broken, rows: stateRows('on') });
const watchRun = runCheck(c.id, { tree: broken, rows: stateRows('watch') });
const offRun = runCheck(c.id, { tree: broken, rows: stateRows('off') });
check('a broken rule that is on fails its CI check, with the rule\'s name', onRun.result === 'broke' && resultWords(onRun).includes(`"${rule.title}"`) && resultWords(onRun).startsWith('✗ Breaks rule'), resultWords(onRun).split('\n')[0]);
check('the same break under Watch is reported and stops nothing', watchRun.result === 'would-break' && resultWords(watchRun).includes('nothing is stopped') && resultWords(watchRun).includes(`"${rule.title}"`));
check('and under Off the check does not run', offRun.result === 'off');
check('the brief and CI read the same states', (() => { const s = sliceOf(stateRows('watch')); const r = swapBrief(ciFixBrief(''), s, { insert: true }); return r.watch.includes(ruleId) && !r.on.includes(ruleId) && !swapBrief(ciFixBrief(''), sliceOf(stateRows('off')), { insert: true }).text.includes(rule.title); })());

// ------------------------------------------------------------------ 5. the door: store, defaults, or nobody

const answer = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new Error('not JSON'); return body; } });
const URL_ = 'https://hub.test/framework/rules';
const env = {};
const fromStore = await askDoor({ url: URL_, env, doc, fetch: answer(200, { ok: true, ...sliceOf(mixed) }) });
check('the door answers the store: that list, that version', fromStore.state === 'store' && fromStore.slice.version === sliceOf(mixed).version && fromStore.slice.rules.length === mixed.length - 1);
const sayDefaults = await askDoor({ url: URL_, env, doc, fetch: answer(200, { ok: true, ...sliceOf(rows, 'defaults'), reason: 'the database cannot be reached' }) });
check('the door says its defaults are in force: the defaults, marked as such', sayDefaults.state === 'defaults' && sayDefaults.slice.source === 'defaults' && sayDefaults.slice.version.startsWith('d') && sayDefaults.reason.includes('database'));
const gone = await askDoor({ url: URL_, env, doc, fetch: answer(404, { error: 'not found' }) });
const shipped = sliceRules(storeDefaults(doc), { owner: 'framework', kind: 'rule' });
check("the Rules plugin's host removed (404): the framework's defaults are in force, never no rules", gone.state === 'defaults' && gone.slice.rules.length === shipped.length && shipped.length > 0 && same(gone.slice.rules.map((r) => r.id), shipped.map((r) => r.id)) && gone.slice.version === `d${rulesVersion(shipped)}`);
const goneBrief = swapBrief(shapes.step, gone.slice);
check('and the brief says so, with their version', listOf(goneBrief.text).head.includes("the framework's shipped defaults, version d") && same(listOf(goneBrief.text).on, asSent(shipped.filter((r) => r.state === 'on'))));
let askedOff = 0;
const off = await askDoor({ env: { AXF_RULES_URL: 'off' }, doc, fetch: async () => { askedOff += 1; throw new Error('asked'); } });
check('switched off by hand: the defaults, and nobody is asked', off.state === 'defaults' && askedOff === 0);
for (const [name, f] of Object.entries({
  'a server error': answer(503, { ok: false }), 'a refusal': answer(401, { error: 'sign in' }), 'not JSON': answer(200, undefined), 'something that is not a list': answer(200, { ok: true, rules: 'none' }),
  'a list of things that are not rules': answer(200, { ok: true, frame: STORE_FRAME, source: 'store', version: '1-x', rules: [{ id: 'x' }] }), 'no network': async () => { throw new Error('ECONNREFUSED'); },
})) check(`${name} is "cannot be reached", never a guess`, (await askDoor({ url: URL_, env, doc, fetch: f })).state === 'unreachable');
const tokens = [];
const grab = async (u, o) => { tokens.push(o.headers.authorization || ''); return answer(404)(); };
await askDoor({ env: { AXHUB_URL: 'https://hub.test', AXHUB_TOKEN: 'tok' }, doc, fetch: grab });
await askDoor({ env: { AXHUB_URL: 'https://hub.test', AXHUB_TOKEN: 'tok', AXF_RULES_URL: 'https://elsewhere.test/rules' }, doc, fetch: grab });
check("the hub's token goes to the hub's door only", same(tokens, ['Bearer tok', '']));

// waiting: nobody answers → the run waits, Brett is told once, it starts by itself when the store answers
const said = []; const told = []; const slept = [];
let n = 0;
const flaky = async () => { n += 1; return n <= 3 ? answer(503, {})() : answer(200, { ok: true, ...store })(); };
const waited = await rulesOrWait({ url: URL_, env, doc, fetch: flaky, name: 'pv1-p-1-s-1', retryMs: 30000, sleep: async (ms) => { slept.push(ms); }, say: (l) => said.push(l), tell: async (a) => { told.push(a); return true; } });
check('it waits while the store cannot be reached and starts when it answers', waited.slice?.source === 'store' && waited.asked === 4 && same(slept, [30000, 30000, 30000]) && waited.waited === 90);
check('Brett is told once, in plain words, with the run\'s name', told.length === 1 && told[0].title.includes('pv1-p-1-s-1') && told[0].body.includes('has not started') && same(told[0], waitingAlert('pv1-p-1-s-1', 'the rules door answered 503')));
check('the log says it waits, and that it carries on', said[0].includes('WAITING') && said.some((l) => l.includes('Brett was told')) && said[said.length - 1].includes('answers again'));
const capped = await rulesOrWait({ url: URL_, env, doc, fetch: answer(500, {}), name: 'x', retryMs: 1000, waitMs: 2000, sleep: async () => {}, tell: async () => false, say: (l) => said.push(l) });
check('with a cap it gives up instead of starting', capped.gaveUp === true && !capped.slice && said.some((l) => l.includes('could not be sent')));
const quiet = await rulesOrWait({ url: URL_, env, doc, fetch: answer(404, {}), sleep: async () => { throw new Error('slept'); }, tell: async () => { throw new Error('told'); } });
check('a door that is not there is not waited for and nobody is alerted', quiet.slice?.source === 'defaults' && quiet.asked === 1);

// ------------------------------------------------------------------ 6. the command and the launcher, end to end

const tmp = mkdtempSync(join(tmpdir(), 'rules-brief-test-'));
const door = { mode: 'store', hits: 0, slice: sliceOf(mixed) };
const server = createServer((req, res) => {
  door.hits += 1;
  if (door.mode === 'down' || (door.mode === 'flaky' && door.hits <= 2)) { res.writeHead(503); res.end('{}'); return; }
  if (door.mode === 'gone') { res.writeHead(404); res.end('{}'); return; }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, ...door.slice }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const doorUrl = `http://127.0.0.1:${server.address().port}/framework/rules`;
try {
  const briefFile = join(tmp, 'brief.md'); const outFile = join(tmp, 'out.md');
  writeFileSync(briefFile, shapes.step);
  const lines = [];
  const rc = await main(['swap', '--brief', briefFile, '--out', outFile, '--name', 'pv1-p-1-s-1'], { AXF_RULES_URL: doorUrl, AXF_RULES_NOTIFY: 'off' }, { out: (l) => lines.push(l), say: (l) => lines.push(l) });
  check('swap writes the new brief beside the old one and says what it did', rc === 0 && readFileSync(briefFile, 'utf8') === shapes.step && readFileSync(outFile, 'utf8') === mr.text && lines[0].includes(`from the Rules plugin, version ${door.slice.version}`) && lines.some((l) => l.includes('the old Rules tab no longer counts')));
  door.hits = 0;
  writeFileSync(briefFile, 'Just a chat session.');
  const rc2 = await main(['swap', '--brief', briefFile, '--out', outFile, '--name', 'chat'], { AXF_RULES_URL: doorUrl }, { out: () => {}, say: () => {} });
  check('a session that is not a build is left alone and the door is not asked', rc2 === 0 && readFileSync(outFile, 'utf8') === 'Just a chat session.' && door.hits === 0);
  writeFileSync(briefFile, shapes.step);
  const rc3 = await main(['swap', '--brief', briefFile, '--out', outFile], { AXF_RULES_URL: doorUrl, AXF_RULES_BRIEF: 'off' }, { out: () => {}, say: () => {} });
  check('switched off, the brief is handed on as it is', rc3 === 0 && readFileSync(outFile, 'utf8') === shapes.step && door.hits === 0);
  door.mode = 'down';
  const rc4 = await main(['swap', '--brief', briefFile, '--out', join(tmp, 'never.md'), '--name', 'pv1-x'], { AXF_RULES_URL: doorUrl, AXF_RULES_RETRY_S: '1', AXF_RULES_WAIT_S: '1', AXF_RULES_NOTIFY_CMD: `cat >> ${join(tmp, 'alerts.jsonl')}; echo >> ${join(tmp, 'alerts.jsonl')}` }, { out: () => {}, say: () => {} });
  const alerts = existsSync(join(tmp, 'alerts.jsonl')) ? readFileSync(join(tmp, 'alerts.jsonl'), 'utf8').trim().split('\n').filter(Boolean) : [];
  check('the store away past the cap: exit 75, no brief written, one alert sent', rc4 === 75 && !existsSync(join(tmp, 'never.md')) && alerts.length === 1 && JSON.parse(alerts[0]).key === 'pipeline-v1:stuck:rules:pv1-x');
  check('bad arguments are refused', (await main(['swap', '--brief', briefFile], {}, { out: () => {}, say: () => {} })) === 2);

  // `list`: the rules as the new console's pipeline hands them to Build Studio, asked once and never waited on
  const listed = async (mode) => { door.mode = mode; door.hits = 0; const got = []; const rc = await main(['list', '--json'], { AXF_RULES_URL: doorUrl }, { out: (l) => got.push(l), say: () => {} }); return { rc, hits: door.hits, ...JSON.parse(got[0]) }; };
  const ls = await listed('store');
  check('list: the store\'s rules that are on or watched, with the version, in order', ls.rc === 0 && ls.state === 'store' && ls.version === door.slice.version && ls.rules.length === door.slice.rules.filter((r) => r.state !== 'off').length
    && ls.rules.every((r) => r.id && r.title && typeof r.text === 'string' && Array.isArray(r.appliesTo) && ['on', 'watch'].includes(r.state)) && !ls.rules.some((r) => r.state === 'off'), JSON.stringify(ls).slice(0, 300));
  const ld = await listed('down');
  check('list: a store that does not answer says so at once, with no rules and no wait', ld.rc === 0 && ld.ok === false && ld.state === 'unreachable' && ld.rules.length === 0 && ld.hits === 1, JSON.stringify(ld).slice(0, 300));
  const lg = await listed('gone');
  check('list: no store on that host hands in the framework\'s shipped defaults', lg.rc === 0 && lg.state === 'defaults' && lg.rules.length > 0 && lg.version.startsWith('d'), JSON.stringify(lg).slice(0, 200));
  door.mode = 'store'; door.hits = 0;

  // the launcher itself, with a stand-in claude that keeps what it was handed
  const home = join(tmp, 'home'); const bin = join(home, '.local/bin'); const work = join(tmp, 'work'); const hdir = join(tmp, 'headless');
  mkdirSync(bin, { recursive: true }); mkdirSync(work, { recursive: true });
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\ncat > "$RB_GOT"\necho \'{"type":"result","subtype":"success","result":"done","is_error":false}\'\n');
  writeFileSync(join(bin, 'tmux'), '#!/usr/bin/env bash\nexit 1\n');
  chmodSync(join(bin, 'claude'), 0o755); chmodSync(join(bin, 'tmux'), 0o755);
  const launch = (name, brief, extra = {}) => new Promise((resolve) => {
    const got = join(tmp, `${name}.got`);
    writeFileSync(join(work, `${name}.md`), brief);
    const child = spawn('bash', [join(HERE, 'claude-headless.sh'), '--inner', '--name', name, '--brief', join(work, `${name}.md`), '--log', `${name}.log`, '--', '--model', 'opus'], {
      cwd: work, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, RB_GOT: got, AXF_HEADLESS_DIR: hdir, AXF_OWN_LOGIN: 'off', AXF_WORKERS: 'off', AXF_GITHUB_KEY: 'off', AXF_WATCH_LIVE: 'off', AXF_RULES: 'off',
        AXF_CLOSE_AFTER: '0', AXF_ACCOUNT_SWITCH: 'off', AXF_RULES_URL: doorUrl, AXF_RULES_RETRY_S: '1', AXF_RULES_NOTIFY_CMD: `cat >> ${join(tmp, `${name}.alerts`)}; echo >> ${join(tmp, `${name}.alerts`)}`, ...extra } });
    let screen = ''; child.stdout.on('data', (d) => { screen += d; }); child.stderr.on('data', (d) => { screen += d; });
    const timer = setTimeout(() => child.kill('TERM'), 60000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
      const ends = read(join(hdir, 'events.jsonl')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.event === 'session-end' && e.name === name);
      resolve({ code, screen, got: existsSync(got) ? read(got) : null, log: read(join(work, `${name}.log`)), end: ends[ends.length - 1] || null, alerts: read(join(tmp, `${name}.alerts`)).trim().split('\n').filter(Boolean), pipelineBrief: read(join(work, `${name}.md`)) });
    });
  });

  door.mode = 'store'; door.hits = 0;
  const run = await launch('pv1-p-1-s-1', shapes.step);
  check('the launcher hands claude the Rules plugin\'s list, not the old tab\'s', run.code === 0 && run.got === mr.text, `exit ${run.code}\n${run.screen.slice(-600)}`);
  check('the pipeline\'s own brief file is not written', run.pipelineBrief === shapes.step);
  check('the run\'s log says which rules version it had', run.log.includes(`from the Rules plugin, version ${door.slice.version}`) && run.log.includes('the old Rules tab no longer counts'));
  check('its session-end line carries the version', run.end?.rules === door.slice.version && run.end?.rulesSource === 'store' && run.end?.exit === 0);
  check('no swapped copy is left behind', !spawnSync('bash', ['-c', `ls ${tmp}/axf-brief-rules.* 2>/dev/null`], { encoding: 'utf8' }).stdout.trim());

  door.mode = 'flaky'; door.hits = 0;
  const late = await launch('pv1-p-1-s-2', shapes.retry);
  check('the store away at the start: the run waits, then starts on the right list', late.code === 0 && late.got === swapBrief(shapes.retry, door.slice).text && door.hits === 3 && late.screen.includes('WAITING'), `exit ${late.code}, ${door.hits} asks\n${late.screen.slice(-600)}`);
  check('and Brett was told once', late.alerts.length === 1 && JSON.parse(late.alerts[0]).title.includes('pv1-p-1-s-2'));

  door.mode = 'down';
  const never = await launch('pv1-p-1-s-3', shapes.step, { AXF_RULES_WAIT_S: '1' });
  check('the store away past the cap: claude never starts, the run ends 75 and says why', never.code === 75 && never.got === null && never.end?.exit === 75 && never.log.includes('WAITING') && never.screen.includes('not started'), `exit ${never.code}\n${never.screen.slice(-600)}`);

  door.mode = 'gone';
  const dflt = await launch('pv1-p-1-fix1', ciFixBrief(oldAll));
  check("the Rules plugin's host removed: the run starts under the framework's defaults and says so", dflt.code === 0 && dflt.got === swapBrief(ciFixBrief(oldAll), gone.slice).text && dflt.end?.rulesSource === 'defaults' && dflt.end?.rules === gone.slice.version && dflt.log.includes("the framework's shipped defaults"));

  door.mode = 'store'; door.hits = 0;
  const chat = await launch('chat-1', 'Say hello.');
  check('a session that is not a build runs as before', chat.code === 0 && chat.got === 'Say hello.' && door.hits === 0 && !chat.end?.rules);
  const bare = await launch('pv1-p-1-s-4', stepBrief('', step));
  check('a pipeline run whose brief came with no rules gets them', bare.code === 0 && bare.got === swapBrief(stepBrief('', step), door.slice, { insert: true }).text && bare.end?.rules === door.slice.version);
} finally {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`${failed ? '✗' : '✓'} rules-brief: ${passed} passed${failed ? `, ${failed} failed` : ''}`);
process.exit(failed ? 1 : 0);
