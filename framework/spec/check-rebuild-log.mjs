#!/usr/bin/env node
// Rebuild shots and rebuild log (rule 51, Tighten Up Watchdog review, Dec 7 2026): a rebuild's before / after shots go
// to UI Review with choices or a single-option reason (framework/cli/rebuild-shots.mjs), and the rebuild log is a
// read-only export of the builds store (framework/cli/rebuild-log.mjs). Pure parts, then both CLIs on a temp store.
//   node framework/spec/check-rebuild-log.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as L from '../cli/rebuild-log.mjs';
import * as S from '../cli/rebuild-shots.mjs';
import * as c from '../plan/builds-store-core.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
let n = 0; const fails = [];
const t = (name, fn) => { try { fn(); n += 1; } catch (e) { fails.push(`✗ ${name}\n  ${String(e.message).split('\n').join('\n  ')}`); } };
const ta = async (name, fn) => { try { await fn(); n += 1; } catch (e) { fails.push(`✗ ${name}\n  ${String(e.message).split('\n').join('\n  ')}`); } };
const at = '2026-12-08T09:00:00.000Z';
const step = (id, model = 'Fable') => ({ id, text: `step ${id}`, model, estimate: '10 min' });
const build = (id, extra = {}) => ({ id, title: `Title of ${id}`, profiles: ['all'], order: { all: 0 }, status: 'pending', steps: [step('s1')], createdAt: at, updatedAt: at, ...extra });

// ------------------------------------------------------------------ rebuild-log: the rows
const builds = [
  build('plain'),
  build('older', { rebuild: { of: 'first-try', shots: [] }, updatedAt: '2026-12-01T10:00:00.000Z', branch: 'claude/older', detail: 'One engine instead of two. More words after.' }),
  build('newer', { rebuild: { of: 'older', shots: ['ui-review:r-abc123', 'before/home-phone.png', 'after/home-phone.png', 'after/home-desktop.png'] }, steps: [step('s1', 'Fable'), step('s2', 'Opus'), step('s3', 'Fable')],
    branch: 'claude/newer', pr: '1170', prUrl: 'https://github.com/x/y/pull/1170', landed: { mergedAt: '2026-12-08T10:00:00.000Z' }, updatedAt: '2026-12-09T00:00:00.000Z', detail: 'Cells | with pipes\nand a line break.' }),
  build('same-day', { rebuild: { of: '', shots: ['shots/extra.png'] }, updatedAt: '2026-12-08T23:00:00.000Z', report: '_claude/builds/reports/same-day.md' }),
  build('gone', { rebuild: { of: 'older', shots: [] }, deleted: true, deletedAt: at }),
  build('empty-record', { rebuild: { of: '', shots: [] } }),
  build('not-an-object', { rebuild: 'older' }),
];
const rows = L.rebuildRows({ builds });
t('only builds with a rebuild record are rows; deleted, empty and malformed records are not', () => assert.deepEqual(rows.map((r) => r.id), ['newer', 'same-day', 'older']));
t('newest first by the merge date, then built / last change; the same day sorts by id', () => {
  assert.deepEqual(rows.map((r) => r.date), ['2026-12-08', '2026-12-08', '2026-12-01']);
  assert.equal(L.rebuildRows([build('b', { rebuild: { of: 'x' } }), build('a', { rebuild: { of: 'x' } })]).map((r) => r.id).join(), 'a,b');
  assert.equal(L.rebuildRow(build('d', { rebuild: { of: 'x' }, builtAt: '2026-11-02T00:00:00Z' })).date, '2026-11-02');
});
t('a row carries what it rebuilds, the models of its steps, branch, PR and the first sentence of the detail', () => {
  const r = rows[0];
  assert.equal(r.of, 'older'); assert.deepEqual(r.models, ['Fable', 'Opus']); assert.equal(r.branch, 'claude/newer'); assert.equal(r.pr, '1170');
  assert.equal(rows[2].summary, 'One engine instead of two.');
  assert.equal(L.rebuildRow(build('p', { rebuild: { of: 'x' }, pr: 0 })).pr, ''); assert.equal(L.rebuildRow(build('p', { rebuild: { of: 'x' }, pr: '#12' })).pr, '12');
  assert.deepEqual(L.rebuildRow(build('m', { rebuild: { of: 'x' }, steps: [], pending: { model: 'Opus' } })).models, ['Opus']);
});
t('firstSentence: one sentence, one line, cut with an ellipsis past the limit', () => {
  assert.equal(L.firstSentence('A.  B.'), 'A.'); assert.equal(L.firstSentence('no stop\nhere'), 'no stop here'); assert.equal(L.firstSentence(null), '');
  const long = L.firstSentence('x'.repeat(400)); assert.equal(long.length, 300); assert.ok(long.endsWith('…'));
});
t('the report link: the record\'s report, else <id>.md beside the log, else the build report, relative to the log', () => {
  assert.equal(rows[1].report, '../../../builds/reports/same-day.md');
  assert.equal(L.reportLink({ id: 'a', report: 'https://example.com/r.md' }), 'https://example.com/r.md');
  assert.equal(L.reportLink({ id: 'a' }, (p) => p === '_claude/memory/docs/rebuilds/a.md'), 'a.md');
  assert.equal(L.reportLink({ id: 'a' }, (p) => p === '_claude/builds/reports/a.md'), '../../../builds/reports/a.md');
  assert.equal(L.reportLink({ id: 'a' }, (p) => p.endsWith('/a.md')), 'a.md', 'the report beside the log wins');
  assert.equal(L.reportLink({ id: 'a' }), '');
});
t('the Screenshots cell names the UI Review item and counts each side', () => {
  assert.equal(L.shotsCell(rows[0].shots), 'UI Review `r-abc123`: 1 before + 2 after');
  assert.equal(L.shotsCell(['shots/extra.png']), '1 other'); assert.equal(L.shotsCell([]), 'none'); assert.equal(L.shotsCell(undefined), 'none');
  assert.equal(L.shotsCell(['ui-review:a', 'ui-review:b']), 'UI Review `a`, `b`');
  assert.equal(L.sideOf('before--home.png'), 'before'); assert.equal(L.sideOf('x/after/home.png'), 'after'); assert.equal(L.sideOf('afterwards.png'), '');
});
t('a row line is one table row: pipes escaped, line breaks flattened, 7 cells', () => {
  const line = L.rowLine(rows[0]);
  assert.ok(!line.includes('\n')); assert.equal(line.replace(/\\\|/g, '').split('|').length - 2, 7);
  assert.match(line, /Cells \\\| with pipes and a line break\./);
  assert.match(line, /newer \(Title of newer\); rebuilds `older`/); assert.match(line, /Fable \+ Opus/);
  assert.match(line, /`claude\/newer` · \[PR #1170\]\(https:\/\/github\.com\/x\/y\/pull\/1170\)/);
  const bare = L.rowLine(L.rebuildRow({ id: 'bare', rebuild: { of: 'x' } }));
  assert.match(bare, /\| not dated \| bare; rebuilds `x` \| not set \| none yet \| none yet \| none \|/);
});

// ------------------------------------------------------------------ rebuild-log: the file
const hand = '# Rebuild log\n\nOld intro.\n\n| Date | Item |\n|---|---|\n| 2026-10-20 | lib-mcp |\n| 2026-10-21 | theme-from-hub |\n';
const first = L.renderLog(rows, { history: L.historyOf(hand) });
t('the file says it is generated, read-only, and how to regenerate it', () => {
  assert.match(first, /^# Rebuild log\n/); assert.match(first, /Read-only export/); assert.match(first, /rebuild-log\.mjs write/); assert.match(first, /not edited by hand/);
});
t('the hand-written rows of the old log are kept word for word below the history marker', () => {
  const below = first.slice(first.indexOf(L.HISTORY_MARK));
  for (const l of hand.split('\n').filter((x) => x.startsWith('|'))) assert.ok(below.includes(l), l);
  assert.ok(!below.includes('Old intro.'));
  assert.ok(first.indexOf('| 2026-12-08 | newer') < first.indexOf(L.HISTORY_MARK), 'store rows sit above the marker');
});
t('regenerating is stable: the same rows and history give the same text, history is not nested', () => {
  const second = L.renderLog(rows, { history: L.historyOf(first) });
  assert.equal(second, first); assert.equal(second.split(L.HISTORY_MARK).length, 2);
  assert.equal(L.renderLog(rows, { history: L.historyOf(second) }), first);
});
t('a hand edit above the marker is dropped, one below it is kept', () => {
  const edited = first.replace('| 2026-12-08 | newer', '| 2026-12-08 | EDITED').replace('| 2026-10-20 | lib-mcp |', '| 2026-10-20 | lib-mcp (note) |');
  const again = L.renderLog(rows, { history: L.historyOf(edited) });
  assert.ok(!again.includes('EDITED')); assert.ok(again.includes('lib-mcp (note)'));
});
t('no rebuild in the store, no old log: a valid empty log', () => {
  const empty = L.renderLog([], { history: L.historyOf('') });
  assert.match(empty, /No build in the store carries a `rebuild` record yet\./); assert.ok(empty.trimEnd().endsWith(L.HISTORY_MARK));
  assert.equal(L.historyOf('# Rebuild log\n\nno table\n'), '');
});
t('the log in the repo is a generated one: marker present, every row before the export kept', () => {
  const repoLog = readFileSync(join(ROOT, L.LOG_REL), 'utf8');
  assert.ok(repoLog.includes(L.HISTORY_MARK), 'run node framework/cli/rebuild-log.mjs write');
  const hist = L.historyOf(repoLog);
  for (const id of ['plugin-manager', 'lib-mcp', 'app-menu-hooks', 'fable-rebuild-2-2-both-watchdogs-one', 'rebuild-every-toolbar-page-specific']) assert.ok(hist.includes(`| ${id}`), id);
  assert.equal(L.renderLog([], { history: hist }).slice(L.renderLog([], { history: hist }).indexOf(L.HISTORY_MARK)), repoLog.slice(repoLog.indexOf(L.HISTORY_MARK)), 'the history section is stable');
});

// ------------------------------------------------------------------ rebuild-shots: what a send needs
const ok = { rebuild: 'newer', out: '/tmp/x', name: 'Home, rebuilt', app: 'console-web', 'single-option': 'same pixels as before: a refactor' };
t('a rebuild send needs the build, a name, the app and choices or a single-option reason; each missing flag is named', () => {
  assert.equal(S.rebuildGap(ok), '');
  assert.equal(S.rebuildGap({ ...ok, 'single-option': undefined, choices: 'choices.json' }), '');
  assert.match(S.rebuildGap({ ...ok, 'single-option': undefined }), /--choices <file\.json> .* or --single-option/);
  assert.match(S.rebuildGap({ ...ok, 'single-option': true }), /--single-option/, 'a flag with no value is not a reason');
  assert.match(S.rebuildGap({ ...ok, 'single-option': '   ' }), /--single-option/);
  assert.match(S.rebuildGap({ ...ok, name: undefined }), /--name/); assert.equal(S.rebuildGap({ ...ok, name: undefined, title: 'T' }), '');
  assert.match(S.rebuildGap({ ...ok, app: true }), /--app/);
  assert.match(S.rebuildGap({ ...ok, rebuild: true }), /--rebuild <build id>/);
  assert.match(S.rebuildGap({ ...ok, of: 'newer' }), /never rebuilds itself/);
  const all = S.rebuildGap({}); for (const f of ['--rebuild', '--name', '--app', '--single-option']) assert.ok(all.includes(f), f);
});
t('the after side of a rebuild sends; the before side only captures; --send always sends', () => {
  assert.equal(S.sendsRebuild({ rebuild: 'b' }), true); assert.equal(S.sendsRebuild({ rebuild: 'b', label: 'after' }), true);
  assert.equal(S.sendsRebuild({ rebuild: 'b', label: 'before' }), false); assert.equal(S.sendsRebuild({ send: true, label: 'before' }), true);
  assert.equal(S.sendsRebuild({ submit: 'screen' }), false); assert.equal(S.sendsRebuild({}), false);
});
t('parseFlags: values, bare flags, the last of a repeated flag', () => {
  assert.deepEqual(S.parseFlags(['--send', '--out', 'd', '--pr', '1', '--pr', '2', '--console']), { send: true, out: 'd', pr: '2', console: true });
});

const T = mkdtempSync(join(tmpdir(), 'axf-rebuild-log-'));
// a 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const shotsDir = join(T, 'shots');
for (const f of ['before/home-phone.png', 'before/home-desktop.png', 'after/home-phone.png', 'after/home-desktop.png', 'after/settings-phone.png', 'after/notes.txt']) { mkdirSync(dirname(join(shotsDir, f)), { recursive: true }); writeFileSync(join(shotsDir, f), f.endsWith('.png') ? PNG : 'x'); }
const sides = S.rebuildSides(shotsDir);
t('rebuildSides: the pictures of <out>/before and <out>/after, sorted, nothing else', () => {
  assert.deepEqual(sides.before.map((f) => basename(f)), ['home-desktop.png', 'home-phone.png']);
  assert.deepEqual(sides.after.map((f) => basename(f)), ['home-desktop.png', 'home-phone.png', 'settings-phone.png']);
  assert.deepEqual(S.rebuildSides(join(T, 'nowhere')), { before: [], after: [] });
});
t('stageSides: one flat set named before--… / after--…, so one item shows both sides', () => {
  const staged = S.stageSides(sides, join(T, 'staged'));
  assert.deepEqual(staged.map((f) => basename(f)), ['before--home-desktop.png', 'before--home-phone.png', 'after--home-desktop.png', 'after--home-phone.png', 'after--settings-phone.png']);
  assert.ok(staged.every((f) => existsSync(f))); assert.equal(readdirSync(join(shotsDir, 'after')).length, 4, 'the originals stay');
});
t('shotRefs + mergeRebuild: the item first, each shot by side, earlier shots kept, no repeats, `of` kept unless given', () => {
  const refs = S.shotRefs('r-1', sides);
  assert.deepEqual(refs, ['ui-review:r-1', 'before/home-desktop.png', 'before/home-phone.png', 'after/home-desktop.png', 'after/home-phone.png', 'after/settings-phone.png']);
  assert.deepEqual(S.mergeRebuild(undefined, { of: 'old', refs }), { of: 'old', shots: refs });
  const again = S.mergeRebuild({ of: 'old', shots: refs }, { refs: S.shotRefs('r-2', sides) });
  assert.equal(again.of, 'old'); assert.deepEqual(again.shots.slice(0, 2), ['ui-review:r-2', 'before/home-desktop.png']); assert.equal(again.shots.length, refs.length + 1);
  assert.equal(S.mergeRebuild({ of: 'old', shots: [] }, { of: 'other' }).of, 'other');
  assert.equal(L.shotsCell(again.shots), 'UI Review `r-2`, `r-1`: 2 before + 3 after', 'the log reads what the send records');
  assert.equal(S.REVIEW_REF, L.REVIEW_REF);
});
t('submitArgv: the choices or the single-option reason travel with the item, with its build, branch and PR', () => {
  const a = S.submitArgv({ ...ok, build: 'newer', branch: 'claude/newer', pr: '1170', group: 'newer - Dec 8 9:00 AM', console: true, notes: 'By hand.' }, { kind: 'screen', screen: 'home', files: ['a.png', 'b.png'], notes: 'Rebuild of older.' });
  const flag = (k) => a[a.indexOf(k) + 1];
  assert.equal(a[0], 'submit'); assert.equal(flag('--single-option'), ok['single-option']); assert.equal(flag('--shots'), 'a.png,b.png'); assert.equal(flag('--name'), ok.name);
  assert.equal(flag('--build'), 'newer'); assert.equal(flag('--branch'), 'claude/newer'); assert.equal(flag('--pr'), '1170'); assert.equal(flag('--notes'), 'By hand. Rebuild of older.');
  assert.ok(a.includes('--console')); assert.ok(!a.includes('--choices'));
  assert.equal(S.submitArgv({ ...ok, 'single-option': undefined, choices: 'c.json' }, { kind: 'screen', screen: 's', files: [] }).includes('--choices'), true);
});
t('the submitter is found by capability (ui-review@1)', () => { assert.match(S.reviewCli(), /review\.mjs$/); assert.equal(S.reviewCli(join(T, 'no-plugins')), ''); });

await ta('sendRebuild: refused with nothing submitted when the reason is missing or there is no after shot', async () => {
  let calls = 0; const submit = () => { calls += 1; return { status: 0, stdout: '{}' }; };
  const a = await S.sendRebuild({ ...ok, out: shotsDir, 'single-option': undefined }, { submit });
  assert.equal(a.ok, false); assert.match(a.why, /--single-option/);
  const b = await S.sendRebuild({ ...ok, out: join(T, 'nowhere') }, { submit });
  assert.equal(b.ok, false); assert.match(b.why, /no after shots/);
  assert.equal(calls, 0);
});
await ta('sendRebuild: one item with both sides, then the build\'s rebuild record', async () => {
  let sent = null; const rec = { id: 'newer', rebuild: { of: 'older', shots: ['ui-review:r-0'] } };
  const r = await S.sendRebuild({ ...ok, out: shotsDir, of: 'older', branch: 'claude/newer' }, {
    tmp: join(T, 'send-a'), submit: (argv) => { sent = argv; return { status: 0, stdout: `${JSON.stringify({ ok: true, item: { id: 'r-9' } })}\n` }; }, record: (id, fn) => { assert.equal(id, 'newer'); fn(rec); },
  });
  assert.equal(r.ok, true); assert.equal(r.recorded, true); assert.equal(r.item.id, 'r-9');
  const flag = (k) => sent[sent.indexOf(k) + 1];
  assert.equal(flag('--shots').split(',').length, 5); assert.ok(flag('--shots').split(',').every((f) => /^(before|after)--/.test(basename(f))));
  assert.equal(flag('--build'), 'newer'); assert.equal(flag('--kind'), 'screen'); assert.equal(flag('--screen'), 'home, settings');
  assert.match(flag('--notes'), /Rebuild of older: 2 before, 3 after\./); assert.ok(sent.includes('--json'));
  assert.deepEqual(rec.rebuild.shots.slice(0, 2), ['ui-review:r-9', 'before/home-desktop.png']); assert.ok(rec.rebuild.shots.includes('ui-review:r-0')); assert.equal(rec.rebuild.of, 'older');
});
await ta('sendRebuild: a refused item records nothing; a failed record still says the item was sent; --no-record leaves the store', async () => {
  let recorded = 0; const record = () => { recorded += 1; };
  const refused = await S.sendRebuild({ ...ok, out: shotsDir }, { tmp: join(T, 'send-b'), submit: () => ({ status: 1, stdout: '' }), record });
  assert.equal(refused.ok, false); assert.match(refused.why, /refused/); assert.equal(recorded, 0);
  const lost = await S.sendRebuild({ ...ok, out: shotsDir }, { tmp: join(T, 'send-c'), submit: () => ({ status: 0, stdout: '{"item":{"id":"r-3"}}' }), record: () => { throw new Error('no build "newer"'); } });
  assert.equal(lost.ok, true); assert.equal(lost.recorded, false); assert.match(lost.why, /sent to UI Review as r-3, but .*no build "newer"/);
  const skip = await S.sendRebuild({ ...ok, out: shotsDir, 'no-record': true }, { tmp: join(T, 'send-d'), submit: () => ({ status: 0, stdout: '{"item":{"id":"r-4"}}' }), record });
  assert.equal(skip.ok, true); assert.equal(skip.recorded, false); assert.equal(recorded, 0);
  const onlyAfter = join(T, 'new-screen'); mkdirSync(join(onlyAfter, 'after'), { recursive: true }); writeFileSync(join(onlyAfter, 'after', 'new-phone.png'), PNG);
  let notes = ''; await S.sendRebuild({ ...ok, out: onlyAfter }, { tmp: join(T, 'send-e'), submit: (argv) => { notes = argv[argv.indexOf('--notes') + 1]; return { status: 0, stdout: '{"item":{"id":"r-5"}}' }; } });
  assert.match(notes, /No before shots/);
});

// ------------------------------------------------------------------ both CLIs on a temp store and a temp UI Review folder
const storeFile = join(T, 'store', 'store.json'); mkdirSync(dirname(storeFile), { recursive: true });
const store = { ...c.emptyStore(at), builds: [c.normBuild(build('newer', { branch: 'claude/newer', pr: '1170', detail: 'The home screen on the new engine. Same pixels.' })), c.normBuild(build('plain'))] };
writeFileSync(storeFile, `${JSON.stringify(store, null, 1)}\n`);
const env = { ...process.env, AXF_BUILDS_STORE: storeFile, AXF_BUILDS_LIVE: '0', AXF_BUILDS_EXPORT: '0', AXF_CONSOLE_ROOT: 'off', AXF_BUILD_PROFILE: 'all', AXF_DATA_DIR: 'off', AXF_UI_REVIEW_DIR: join(T, 'review'), AXF_ACTOR: 'check-rebuild-log' };
const cli = (script, ...args) => spawnSync(process.execPath, [join(ROOT, 'framework/cli', script), ...args], { cwd: ROOT, encoding: 'utf8', env });
const logFile = join(T, 'LOG.md'); writeFileSync(logFile, hand);

t('rebuild-log check: a hand-written log is not what the store generates (exit 1)', () => { const r = cli('rebuild-log.mjs', 'check', '--out', logFile); assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stdout, /rebuild-log\.mjs write/); });
t('rebuild-log write: the export, with the old rows as history; then check passes and a second write changes nothing', () => {
  const w = cli('rebuild-log.mjs', 'write', '--out', logFile, '--json'); assert.equal(w.status, 0, w.stderr);
  assert.deepEqual({ ...JSON.parse(w.stdout), file: '' }, { ok: true, rows: 0, file: '', changed: true });
  const text = readFileSync(logFile, 'utf8'); assert.ok(text.includes('| 2026-10-20 | lib-mcp |')); assert.ok(text.includes(L.HISTORY_MARK));
  assert.equal(cli('rebuild-log.mjs', 'check', '--out', logFile).status, 0);
  assert.equal(JSON.parse(cli('rebuild-log.mjs', 'write', '--out', logFile, '--json').stdout).changed, false);
  assert.equal(cli('rebuild-log.mjs', 'print', '--out', logFile).stdout, text);
});
t('rebuild-shots --send: refused (exit 2) before anything is sent when choices and the single-option reason are both missing', () => {
  const r = cli('rebuild-shots.mjs', '--send', '--out', shotsDir, '--rebuild', 'newer', '--name', 'Home, rebuilt', '--app', 'console-web');
  assert.equal(r.status, 2, r.stdout + r.stderr); assert.match(r.stderr, /--choices <file\.json> .* or --single-option/);
  assert.ok(!existsSync(join(T, 'review', 'items.json')));
  assert.equal(cli('rebuild-shots.mjs', '--send', '--rebuild', 'newer').status, 2, 'no --out');
});
const send = cli('rebuild-shots.mjs', '--send', '--out', shotsDir, '--rebuild', 'newer', '--of', 'older', '--name', 'Home, rebuilt', '--app', 'console-web',
  '--single-option', 'same pixels as before: a refactor', '--source', 'headless', '--by', 'build:claude/newer', '--branch', 'claude/newer', '--pr', '1170', '--group', 'newer - Dec 8 9:00 AM');
let itemId = '';
t('rebuild-shots --send: both sides land in UI Review as one waiting item carrying the single-option reason', () => {
  assert.equal(send.status, 0, send.stdout + send.stderr);
  const doc = JSON.parse(readFileSync(join(T, 'review', 'items.json'), 'utf8'));
  assert.equal(doc.items.length, 1); const it = doc.items[0]; itemId = it.id;
  assert.match(send.stdout, new RegExp(`sent to UI Review as ${itemId} \\(5 shots\\)`));
  const text = JSON.stringify(it);
  assert.ok(text.includes('same pixels as before: a refactor'), 'the reason is on the item'); assert.ok(text.includes('claude/newer')); assert.ok(text.includes('Rebuild of older: 2 before, 3 after.'));
  const stored = readdirSync(join(T, 'review', 'shots', itemId)).sort();
  assert.deepEqual(stored, ['after--home-desktop.png', 'after--home-phone.png', 'after--settings-phone.png', 'before--home-desktop.png', 'before--home-phone.png']);
});
t('rebuild-shots --send: the build\'s rebuild record holds the item and the shots, and survives a read of the store', () => {
  const b = JSON.parse(readFileSync(storeFile, 'utf8')).builds.find((x) => x.id === 'newer');
  assert.equal(b.rebuild.of, 'older'); assert.equal(b.rebuild.shots[0], `ui-review:${itemId}`); assert.equal(b.rebuild.shots.length, 6);
  assert.ok(!('rebuild' in JSON.parse(readFileSync(storeFile, 'utf8')).builds.find((x) => x.id === 'plain')));
});
t('rebuild-log: the build now shows as a row, the stale file fails check, write brings it in above the history', () => {
  const r = cli('rebuild-log.mjs', '--out', logFile); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`newer \\(Title of newer\\); rebuilds \`older\` \\| Fable \\| \`claude/newer\` · PR #1170 \\| none yet \\| UI Review \`${itemId}\`: 2 before \\+ 3 after \\| The home screen on the new engine\\. \\|`));
  assert.equal(r.stdout.trim().split('\n').length, 1, 'the build without a rebuild record is not a row');
  assert.equal(cli('rebuild-log.mjs', 'check', '--out', logFile).status, 1);
  assert.equal(cli('rebuild-log.mjs', 'write', '--out', logFile).status, 0);
  const text = readFileSync(logFile, 'utf8');
  assert.ok(text.indexOf('newer (Title of newer)') > 0 && text.indexOf('newer (Title of newer)') < text.indexOf(L.HISTORY_MARK)); assert.ok(text.includes('| 2026-10-21 | theme-from-hub |'));
  assert.equal(cli('rebuild-log.mjs', 'check', '--out', logFile).status, 0);
});
t('rebuild-shots --send for a build the store does not hold: sent, and the missing record is said (exit 1)', () => {
  const r = cli('rebuild-shots.mjs', '--send', '--out', shotsDir, '--rebuild', 'nobody', '--name', 'Home', '--app', 'console-web', '--single-option', 'one layout', '--source', 'headless', '--by', 'build:claude/nobody');
  assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stderr, /sent to UI Review as .* but the build's rebuild record was not written/);
});
t('rebuild-log: an unknown command is refused (exit 2)', () => assert.equal(cli('rebuild-log.mjs', 'edit').status, 2));

if (fails.length) { console.error(fails.join('\n')); console.error(`check-rebuild-log: ${fails.length} failed, ${n} passed`); process.exit(1); }
console.log(`check-rebuild-log: ${n} checks passed`);
