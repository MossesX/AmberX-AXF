/**
 * The Sandbox plugin, end to end on the Dev Console's own host parts (the folder reader, the plugin source and the
 * host's `amberx.host` command), with the store on axHub in memory.
 *
 *   npx -y tsx apps/devconsole/plugins/sandbox/sandbox.test.ts
 *
 * Fails when:
 *   - the folder breaks the plugin contract (amberx-plugin@1), or the host does not load it with the Dev Console app
 *   - one of its actions is not a registered command, cannot be done by voice, or is missing from the app's nav / menu
 *   - it cannot tell the sandbox from the live Dev Console, or breaks when the host does not say
 *   - a reset is not a row in its own table on axHub in the shape the VPS's sandbox tick reads (state, branch), a
 *     second one is queued while one waits, or a branch that is not a plain name gets through
 *   - cancel, history, the kept-history setting or clear do not do what they say
 *   - after Approve or Deny the page does not say where the answer is (approved, sent, testing, live, or failed with
 *     why), does not read itself again while it is on its way, still offers the buttons, or a second press writes
 *   - a build that changed no screen (the gate's no-screen pass) is shown as waiting for him or as his answer, can
 *     be approved or denied, or is not in the history as "No screen changed" with where its merge is; or the help
 *     still says every build waits in the sandbox
 *   - uninstalling the app leaves a command, a nav entry or one row of it behind
 */
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader, type PluginStore } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { createAppRegistry } from '../../../../framework/core/amberx-apps';
import { readPluginFolders } from '../../server/files';
import { hostCommands } from '../../server/host';
import { pluginSource } from '../../server/plugins';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const pluginsDir = path.resolve(here, '..');
  const appManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../app.manifest.json'), 'utf8'));

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
  };

  const { createDataStore, memoryBackend, ownerStore } = await import(/* @vite-ignore */ `../../../../framework/core/data-store.${'mjs'}`);
  const data = createDataStore({ backend: memoryBackend(), by: 'svc:test' });
  const asked = new Set<string>();
  const store = (owner: string): PluginStore => { asked.add(owner); return ownerStore(data, owner); };
  const keysOf = async (owner: string): Promise<string[]> => (await ownerStore(data, owner).list()).items.map((i: { path: string }) => i.path);

  /* ---------------------------------------------------------------- the folder keeps the contract */

  const folders = readPluginFolders(pluginsDir);
  const sandbox = folders.find((f) => f.folder === 'sandbox');
  check('the host finds the sandbox folder', !!sandbox);
  check('its test is not shipped as its code', sandbox && !Object.keys(sandbox.files).some((f) => f.endsWith('.test.ts')), Object.keys(sandbox?.files ?? {}).join(', '));
  const contract = checkPlugins(folders);
  check('every Dev Console plugin folder keeps the contract', contract.ok, contract.problems.join('\n     '));
  check('the Dev Console app names the sandbox plugin', Array.isArray(appManifest.plugins) && appManifest.plugins.includes('sandbox'));

  /* ---------------------------------------------------------------- the live Dev Console */

  const env: Record<string, string> = { AMBERX_SHA: '0123456789abcdef0123', AMBERX_DOMAIN: 'devconsole.amberxai.com' };
  const shell = createAmberxShell({ store });
  const ext = shell.extend(hostCommands((n) => env[n]));
  check('the host adds amberx.host', ext.ok, JSON.stringify(ext));
  const loader = createPluginLoader({ shell, source: pluginSource(folders), store });
  const apps = createAppRegistry({ shell, catalog: [appManifest], loader, store });
  const restored = await apps.restore();
  check('the Dev Console app installs', restored.ok && (restored.installed as string[]).includes('devconsole'), JSON.stringify(restored));
  const app = apps.apps().find((a) => a.id === 'devconsole');
  check('the sandbox plugin is loaded with it', !!app && app.loaded.includes('sandbox') && app.missing.length === 0, JSON.stringify(app));

  const ids = shell.commands('sandbox').map((c) => c.id);
  for (const c of ['open', 'where', 'reset', 'cancel', 'history', 'clear', 'visit', 'help', 'screen']) check(`sandbox.${c} is a registered command`, ids.includes(`sandbox.${c}`), ids.join(', '));
  for (const c of shell.commands('sandbox')) check(`${c.id} has a console-control@1 address and a phrase`, !!c.address && c.phrases.length > 0, JSON.stringify(c));
  const nav = JSON.stringify(apps.nav('devconsole'));
  check('the app nav lists the sandbox', nav.includes('sandbox.open'), nav);
  const menu = JSON.stringify(apps.menu('devconsole'));
  check('the app menu has its Sandbox and History submenus', menu.includes('"Sandbox"') && menu.includes('"History"') && menu.includes('sandbox.reset'), menu);

  const run = (command: string, args: Record<string, unknown> = {}) => shell.run(command, args) as Promise<any>;

  // its own icon and window (the Dev Console has none: Brett, Dec 26 2026), and a page of its own
  check('it has its own icon on the desktop, and the Dev Console has none', (await shell.desktop()).tiles.some((t) => t.id === 'sandbox') && !(await shell.desktop()).tiles.some((t) => t.id === 'devconsole'));
  const page = await run('sandbox.screen', { width: 1000, height: 700 });
  check('its page is a page@1 document with its mapped asset', page.ok && page.kind === 'page' && page.screen === 'sandbox' && page.asset === 'page:sandbox.status' && Array.isArray(page.blocks) && page.blocks.length > 3, JSON.stringify(page).slice(0, 300));
  const viaNav = await shell.voice('open the sandbox') as any;
  check('by voice: "open the sandbox" opens it in its own window', viaNav.ok && viaNav.command === 'sandbox.open' && (await shell.workspace()).focused === 'sandbox', JSON.stringify(viaNav).slice(0, 200));
  await run('amberx.window.close', { app: 'sandbox' });
  const helped = await shell.voice('what is the sandbox') as any;
  check('by voice: "what is the sandbox" says what it is and how a build is approved', helped.ok && helped.command === 'sandbox.help' && /test copy/.test(helped.said) && /Approve or Deny/.test(helped.said), JSON.stringify(helped).slice(0, 200));

  const opened = await run('sandbox.open');
  check('open says this is the live one and where the sandbox is', opened.ok && opened.here === 'live' && opened.url === 'https://sandbox.amberxai.com' && opened.sha === '0123456789ab' && opened.pending === null, JSON.stringify(opened));
  const byVoice = await shell.voice('is this the sandbox') as any;
  check('by voice: "is this the sandbox" answers live', byVoice.ok && byVoice.command === 'sandbox.where' && byVoice.here === 'live', JSON.stringify(byVoice));

  /* ---------------------------------------------------------------- a reset */

  const heard: unknown[] = [];
  shell.on('sandbox.reset.asked', (d) => heard.push(d));
  const reset = await shell.voice('reset the sandbox from feature/try-it') as any;
  check('by voice: "reset the sandbox from …" asks for a fresh copy of that branch', reset.ok && reset.command === 'sandbox.reset' && reset.asked === true && reset.branch === 'feature/try-it', JSON.stringify(reset));
  check('the ask is told to everyone', heard.length === 1, JSON.stringify(heard));
  const row = await ownerStore(data, 'plugins/sandbox').value(`tables/requests/${reset.id}.json`, null);
  check('the ask is a row in its own table on axHub, as the VPS tick reads it', row && row.state === 'asked' && row.branch === 'feature/try-it' && row.kind === 'reset' && row.from === 'live', JSON.stringify(row));
  const again = await run('sandbox.reset');
  check('a second reset while one waits is not queued', again.ok && again.asked === false && again.pending?.id === reset.id, JSON.stringify(again));
  for (const bad of ['a;rm -rf /', '../main', '-x', 'main..x', 'x.lock', '$(id)']) {
    const r = await run('sandbox.reset', { branch: bad });
    check(`a branch "${bad}" is refused`, !r.ok && r.code === 'invalid', JSON.stringify(r));
  }
  const pend = await run('sandbox.open');
  check('open shows the waiting reset', pend.pending?.id === reset.id, JSON.stringify(pend));

  const cancelled = await shell.voice('cancel the sandbox reset') as any;
  check('by voice: a waiting reset is cancelled', cancelled.ok && cancelled.cancelled === reset.id, JSON.stringify(cancelled));
  const none = await run('sandbox.cancel');
  check('cancelling with nothing waiting answers not_available', !none.ok && none.code === 'not_available', JSON.stringify(none));

  // what the VPS does with a row: running, then done (deploy/install-sandbox.sh --tick)
  const tick = async (id: string, state: string) => {
    const s = ownerStore(data, 'plugins/sandbox');
    const r = await s.value(`tables/requests/${id}.json`, null);
    await s.set(`tables/requests/${id}.json`, { ...r, state, ...(state === 'done' ? { sha: 'feedfacecafe', doneAt: '2026-12-23T05:00:00Z' } : {}) });
  };
  const second = await run('sandbox.reset');
  check('with no branch named it copies the one in its settings (main)', second.ok && second.asked && second.branch === 'main', JSON.stringify(second));
  await tick(second.id, 'running');
  const started = await run('sandbox.cancel');
  check('a reset the VPS has started cannot be cancelled', !started.ok && started.code === 'invalid', JSON.stringify(started));
  await tick(second.id, 'done');
  const last = await run('sandbox.open');
  check('open shows the last reset done and what it runs', last.pending === null && last.last?.id === second.id && last.last?.sha === 'feedfacecafe', JSON.stringify(last));

  const set = await run('sandbox.settings.set', { key: 'keep', value: 2 });
  check('its kept history is a setting', set.ok, JSON.stringify(set));
  for (let i = 0; i < 3; i++) { const r = await run('sandbox.reset'); await tick(r.id, 'done'); }
  const hist = await shell.voice('sandbox history') as any;
  check('by voice: the history keeps only as many finished resets as the setting says (newest first)', hist.ok && hist.resets.length <= 3 && hist.resets[0].state === 'done', JSON.stringify(hist));
  const cleared = await run('sandbox.clear');
  check('clear forgets the finished resets', cleared.ok && (await run('sandbox.history')).resets.length === 0, JSON.stringify(cleared));

  /* ---------------------------------------------------------------- the sandbox itself, and a host that does not say */

  env.AMBERX_SANDBOX = '1';
  env.AMBERX_DOMAIN = 'sandbox.amberxai.com';
  const inside = await run('sandbox.where');
  check('in the sandbox it says so', inside.ok && inside.here === 'sandbox' && inside.domain === 'sandbox.amberxai.com', JSON.stringify(inside));

  /* ---------------------------------------------------------------- approve or deny a build before it merges */

  const sbx = ownerStore(data, 'plugins/sandbox');
  const SHA_A = `${'a1'.repeat(20)}`;
  const SHA_B = `${'b2'.repeat(20)}`;
  const review = (pr: number, sha: string, state: string, more: Record<string, unknown> = {}) => ({
    $axf: 'sandbox-review@1', kind: 'review', pr, branch: `claude/build-${pr}`, sha, state, askedAt: `2026-12-23T06:0${pr}:00.000Z`, round: 1,
    title: `Build ${pr}`, url: `https://github.com/x/y/pull/${pr}`, ...more,
  });
  const rowAt = (id: string) => sbx.value(`tables/reviews/${id}.json`, null) as Promise<any>;
  const nothing = await shell.voice('what needs my approval') as any;
  check('by voice: with no build asked, nothing is waiting', nothing.ok && nothing.command === 'sandbox.waiting' && nothing.review === null && nothing.queued === 0, JSON.stringify(nothing));
  const noBuild = await run('sandbox.approve');
  check('approve with nothing waiting is "not available"', !noBuild.ok && noBuild.code === 'not_available', JSON.stringify(noBuild));

  // what the VPS's gate tick writes: one build showing, one queued behind it
  await sbx.set('tables/reviews/v000001-a1a1a1a1a1a1.json', review(1, SHA_A, 'showing', { changed: 'Adds a history screen.', look: 'It changes what is on screen: look at it here in the sandbox.', proof: '5 of 5 checks passed.', screens: true, files: { count: 2, names: ['a.tsx', 'b.ts'] } }));
  await sbx.set('tables/reviews/v000002-b2b2b2b2b2b2.json', review(2, SHA_B, 'asked'));
  const wait = await run('sandbox.waiting');
  check('waiting shows the build in the sandbox: what changed, the proof, and the queue', wait.ok && wait.review?.pr === 1 && wait.review.sha === 'a1a1a1a1a1a1' && wait.review.changed === 'Adds a history screen.' && wait.review.proof === '5 of 5 checks passed.' && wait.queued === 1 && /waiting for your answer/.test(wait.said), JSON.stringify(wait));
  check('open shows it too', (await run('sandbox.open')).review?.pr === 1);

  env.AMBERX_SHA = SHA_B;
  const wrong = await shell.voice('approve it') as any;
  check('approve is refused while the sandbox runs another commit', !wrong.ok && wrong.code === 'invalid' && (await rowAt('v000001-a1a1a1a1a1a1')).state === 'showing', JSON.stringify(wrong));
  env.AMBERX_SHA = SHA_A;
  delete env.AMBERX_SANDBOX;
  const outside = await run('sandbox.approve');
  check('approve is refused outside the sandbox (the live Dev Console)', !outside.ok && outside.code === 'not_available' && (await rowAt('v000001-a1a1a1a1a1a1')).state === 'showing', JSON.stringify(outside));
  const outsideNo = await run('sandbox.deny', { note: 'no' });
  check('deny is refused outside the sandbox too', !outsideNo.ok && outsideNo.code === 'not_available', JSON.stringify(outsideNo));
  env.AMBERX_SANDBOX = '1';

  const denied = await shell.voice('deny it because the history button is too small; rm -rf $HOME') as any;
  const deniedRow = await rowAt('v000001-a1a1a1a1a1a1');
  check('by voice: "deny it because …" writes denied with his note', denied.ok && denied.command === 'sandbox.deny' && deniedRow.state === 'denied' && deniedRow.note === 'the history button is too small rm -rf home' && typeof deniedRow.answeredAt === 'string', JSON.stringify([denied, deniedRow]));
  check('the tick\'s own fields are kept when an answer is written', deniedRow.$axf === 'sandbox-review@1' && deniedRow.sha === SHA_A && deniedRow.pr === 1 && deniedRow.branch === 'claude/build-1' && deniedRow.url === 'https://github.com/x/y/pull/1', JSON.stringify(deniedRow));
  const twice = await run('sandbox.approve');
  check('a denied build cannot be approved afterwards (only a new version can)', !twice.ok && twice.code === 'not_available' && (await rowAt('v000001-a1a1a1a1a1a1')).state === 'denied', JSON.stringify(twice));
  check('the queued build is not answerable before it is in the sandbox', (await rowAt('v000002-b2b2b2b2b2b2')).state === 'asked');

  await sbx.set('tables/reviews/v000003-d4d4d4d4d4d4.json', review(3, 'd4'.repeat(20), 'showing', { askedAt: '2026-12-23T06:20:00.000Z' }));
  await sbx.set('tables/reviews/v000001-a1a1a1a1a1a1.json', { ...deniedRow, told: true });
  env.AMBERX_SHA = 'd4'.repeat(20);
  const tapNo = await run('sandbox.deny', { note: `too small; $(rm -rf ~) \`x\` "y"${'z'.repeat(400)}` });
  const tapRow = await rowAt('v000003-d4d4d4d4d4d4');
  check('a note keeps plain characters only, 300 at most', tapNo.ok && tapRow.state === 'denied' && /^too small; \(rm -rf \) x y ?z+$/.test(tapRow.note) && tapRow.note.length <= 300, JSON.stringify(tapRow.note));
  await sbx.set('tables/reviews/v000003-d4d4d4d4d4d4.json', review(3, 'd4'.repeat(20), 'showing', { askedAt: '2026-12-23T06:20:00.000Z' }));
  const bareNo = await shell.voice('deny') as any;
  check('by voice: "deny" alone denies with no note', bareNo.ok && (await rowAt('v000003-d4d4d4d4d4d4')).state === 'denied' && (await rowAt('v000003-d4d4d4d4d4d4')).note === '', JSON.stringify(bareNo));

  // the next version of build 1 comes back, and is approved by a tap
  const SHA_C = `${'c3'.repeat(20)}`;
  await sbx.set('tables/reviews/v000001-c3c3c3c3c3c3.json', review(1, SHA_C, 'showing', { round: 2, after: 'the history button is too small', askedAt: '2026-12-23T06:30:00.000Z' }));
  env.AMBERX_SHA = SHA_C;
  const back = await run('sandbox.waiting');
  check('the new version says it is version 2 and what he said before', back.review?.round === 2 && /version 2, after you said: the history button is too small/.test(back.said), JSON.stringify(back));
  const yes = await run('sandbox.approve');
  const yesRow = await rowAt('v000001-c3c3c3c3c3c3');
  check('approve writes approved on that exact commit and nothing else', yes.ok && yes.approved === 'v000001-c3c3c3c3c3c3' && yesRow.state === 'approved' && yesRow.sha === SHA_C && (await rowAt('v000002-b2b2b2b2b2b2')).state === 'asked', JSON.stringify([yes, yesRow]));
  const said = await shell.voice('what did i approve') as any;
  check('by voice: the history lists every build asked and what he said, newest first', said.ok && said.reviews.length === 4 && said.reviews[0].state === 'approved' && said.reviews.some((r: any) => r.state === 'denied' && r.note), JSON.stringify(said));

  /* ---------------------------------------------------------------- the answer was taken: the page says where it is */

  const ID_C = 'v000001-c3c3c3c3c3c3';
  const pageAt = async (width = 1000) => await run('sandbox.screen', { width, height: 700 });
  const sect = (pg: any) => pg.blocks.find((b: any) => b.id === 'review');
  const blockOf = (pg: any, id: string) => sect(pg)?.blocks.find((b: any) => b.id === id);
  const stepsSaid = (pg: any) => (blockOf(pg, 'answer-steps')?.items ?? []).map((i: any) => `${i.label}: ${i.text}`).join(', ');
  const presses = (pg: any) => JSON.stringify(sect(pg)).match(/sandbox\.(approve|deny)/g) ?? [];
  const engines: any = await import('../../../../framework/core/engines/page');
  const gate = async (patch: Record<string, unknown>) => { await sbx.set(`tables/reviews/${ID_C}.json`, { ...(await rowAt(ID_C)), ...patch }); };

  for (const width of [1000, 380]) {
    const pg = await pageAt(width);
    check(`right after the press (${width} wide) the page says Approved, with no Approve or Deny left to press`, pg.ok && sect(pg).title === 'Your answer' && blockOf(pg, 'answer-line')?.title === 'Approved'
      && stepsSaid(pg) === 'Approved: Done, Sent: Now, Testing: Next, Live: Next' && presses(pg).length === 0 && !blockOf(pg, 'answer'), JSON.stringify(sect(pg)).slice(0, 600));
    check(`it reads itself again every two seconds while the answer is on its way (${width} wide), and is a page the engine takes`, pg.refresh === 2 && engines.pageProblems(pg).length === 0, `${pg.refresh} ${engines.pageProblems(pg).join('; ')}`);
  }
  check('the page says it aloud too', /Build 1: approved\. Your approval is saved/.test((await pageAt()).said), (await pageAt()).said);

  const yesAgain = await run('sandbox.approve');
  const afterAgain = await rowAt(ID_C);
  check('a second Approve writes nothing and says the first one was taken', yesAgain.ok && yesAgain.already === true && /^Already approved; nothing was sent twice/.test(yesAgain.said) && afterAgain.answeredAt === yesRow.answeredAt && JSON.stringify(afterAgain) === JSON.stringify(yesRow), JSON.stringify([yesAgain, afterAgain]));
  const noAfterYes = await run('sandbox.deny', { note: 'changed my mind' });
  check('Deny after Approve is refused: a build takes one answer', !noAfterYes.ok && noAfterYes.code === 'not_available' && /already approved/.test(noAfterYes.message ?? noAfterYes.error ?? JSON.stringify(noAfterYes)) && (await rowAt(ID_C)).state === 'approved', JSON.stringify(noAfterYes));

  // the gate moves it on (what `deploy/sandbox-gate.mjs` writes into the row); each time the page is only read again
  await gate({ state: 'merging', stage: 'sent', note: 'Sent: CI is asked for on this commit; nothing merges until it is green' });
  let pg = await pageAt();
  check('sent: the page says so without a reload', blockOf(pg, 'answer-line')?.title === 'Approved and sent' && blockOf(pg, 'answer-line').text === 'CI is asked for on this commit; nothing merges until it is green.'
    && stepsSaid(pg) === 'Approved: Done, Sent: Done, Testing: Starting, Live: Next' && pg.refresh === 2 && blockOf(pg, 'answer-facts').items[0].chip.label === 'Sent', JSON.stringify(sect(pg)).slice(0, 600));
  // an old page still showing the buttons, or two fingers: the gate's fields are not written over
  const late = await run('sandbox.approve');
  const lateRow = await rowAt(ID_C);
  check('Approve pressed again after it was sent does not put the row back', late.ok && late.already === true && lateRow.state === 'merging' && lateRow.stage === 'sent' && /nothing was sent twice\. CI is asked for/.test(late.said), JSON.stringify([late, lateRow]));

  await gate({ stage: 'testing', note: 'Testing: CI is running on this commit; it goes live when CI is green' });
  pg = await pageAt();
  check('testing: the page says so', blockOf(pg, 'answer-line')?.title === 'Approved, and being tested' && stepsSaid(pg) === 'Approved: Done, Sent: Done, Testing: Now, Live: Next' && pg.refresh === 2 && blockOf(pg, 'answer-steps').items[2].anim === 'ci', JSON.stringify(sect(pg)).slice(0, 600));
  const where2 = await shell.voice('what is waiting') as any;
  check('by voice: "what is waiting" says where the answer is', where2.ok && where2.review === null && where2.answer?.status === 'testing' && /^Build 1 is approved and being tested\. CI is running/.test(where2.said), JSON.stringify(where2).slice(0, 400));
  check('the status says it too', (await run('sandbox.open')).answer?.status === 'testing');

  await gate({ stage: 'failed', note: 'Failed: CI failed on this commit (Kernel tests). It did not merge; a fix is a new commit, which comes back to the sandbox' });
  pg = await pageAt(380);
  check('failed: the page says Failed and why, in words', blockOf(pg, 'answer-line')?.title === 'Failed: it did not go live' && blockOf(pg, 'answer-line').tone === 'danger' && /^CI failed on this commit \(Kernel tests\)\. It did not merge/.test(blockOf(pg, 'answer-line').text)
    && stepsSaid(pg) === 'Approved: Done, Failed: It stopped here' && pg.refresh !== 2 && presses(pg).length === 0 && engines.pageProblems(pg).length === 0, JSON.stringify(sect(pg)).slice(0, 700));
  check('the history says Failed and why for it, not a bare state', JSON.stringify(pg.blocks.find((b: any) => b.id === 'reviews')).includes('"label":"Failed"') && /CI failed on this commit/.test(JSON.stringify(pg.blocks.find((b: any) => b.id === 'reviews'))));
  const failedAgain = await run('sandbox.approve');
  check('Approve on a commit that failed says it failed, and writes nothing', failedAgain.ok && failedAgain.already === true && /It failed: CI failed/.test(failedAgain.said) && (await rowAt(ID_C)).stage === 'failed', JSON.stringify(failedAgain));

  await gate({ state: 'merged', stage: 'live', note: 'Live: merged into main; the live console picks it up within minutes', mergedSha: 'e5'.repeat(20), doneAt: new Date().toISOString() });
  pg = await pageAt();
  check('live: every step is done, and the page goes back to its slow refresh', blockOf(pg, 'answer-line')?.title === 'Live' && blockOf(pg, 'answer-line').tone === 'success' && stepsSaid(pg) === 'Approved: Done, Sent: Done, Testing: Done, Live: Done'
    && pg.refresh !== 2 && blockOf(pg, 'answer-facts').items[0].chip.label === 'Live', JSON.stringify(sect(pg)).slice(0, 600));
  await gate({ doneAt: '2026-12-23T07:00:00.000Z', answeredAt: '2026-12-23T06:59:00.000Z' });
  // the two denials further up were told long ago as well
  for (const id of ['v000001-a1a1a1a1a1a1', 'v000003-d4d4d4d4d4d4']) await sbx.set(`tables/reviews/${id}.json`, { ...(await rowAt(id)), told: true, answeredAt: '2026-12-23T06:40:00.000Z', doneAt: '2026-12-23T06:41:00.000Z' });
  pg = await pageAt();
  check('half an hour after it went live the page is back to "no build is waiting"', sect(pg).title === 'Build waiting for your answer' && !blockOf(pg, 'answer-steps') && !!blockOf(pg, 'no-review'), JSON.stringify(sect(pg)).slice(0, 300));

  // a denial: taken at once, told to the build by the gate; and a build waiting next to an older answer
  const SHA_F = 'f6'.repeat(20);
  await sbx.set('tables/reviews/v000005-f6f6f6f6f6f6.json', review(5, SHA_F, 'showing', { askedAt: '2026-12-23T06:50:00.000Z' }));
  env.AMBERX_SHA = SHA_F;
  const [no1, no2] = await Promise.all([run('sandbox.deny', { note: 'too loud' }), run('sandbox.deny', { note: 'second finger' })]);
  const noRowF = await rowAt('v000005-f6f6f6f6f6f6');
  check('two Deny presses at the same moment: one answer is written, the other is told it was taken', no1.ok && no2.ok && !no1.already && no2.already === true && noRowF.note === 'too loud', JSON.stringify([no1, no2, noRowF]));
  check('Approve after Deny is refused', !(await run('sandbox.approve')).ok && (await rowAt('v000005-f6f6f6f6f6f6')).state === 'denied');
  pg = await pageAt();
  check('denied: the page says Denied and that the build is being told', sect(pg).title === 'Your answer' && blockOf(pg, 'answer-line')?.title === 'Denied' && stepsSaid(pg) === 'Denied: Done, Build told: Now' && pg.refresh === 2 && presses(pg).length === 0
    && /You said: too loud/.test(JSON.stringify(blockOf(pg, 'answer-facts'))), JSON.stringify(sect(pg)).slice(0, 600));
  await sbx.set('tables/reviews/v000005-f6f6f6f6f6f6.json', { ...noRowF, told: true, doneAt: new Date().toISOString() });
  pg = await pageAt();
  check('once the gate told the build, both steps are done', stepsSaid(pg) === 'Denied: Done, Build told: Done' && pg.refresh !== 2);
  await sbx.set('tables/reviews/v000006-a7a7a7a7a7a7.json', review(6, 'a7'.repeat(20), 'showing', { askedAt: '2026-12-23T06:55:00.000Z' }));
  env.AMBERX_SHA = 'a7'.repeat(20);
  pg = await pageAt();
  check('the next build waiting: its Approve and Deny are there once each, with the last answer in one line above', sect(pg).title === 'Build waiting for your answer' && presses(pg).length === 2 && sect(pg).blocks[0].id === 'answer-line' && sect(pg).blocks[0].title === 'Build 5: denied'
    && !blockOf(pg, 'answer-steps') && engines.pageProblems(pg).length === 0, JSON.stringify(sect(pg)).slice(0, 500));
  for (const id of ['v000005-f6f6f6f6f6f6', 'v000006-a7a7a7a7a7a7']) await sbx.delete(`tables/reviews/${id}.json`);
  await gate({ ...yesRow });
  env.AMBERX_SHA = SHA_C;

  for (const c of ['waiting', 'approve', 'deny', 'reviews']) {
    check(`sandbox.${c} is a registered command with words to say`, shell.commands('sandbox').some((x: any) => x.id === `sandbox.${c}` && x.phrases.length > 0), c);
  }
  check('clearing the reset history leaves the reviews alone', (await run('sandbox.clear')).ok && (await run('sandbox.reviews')).reviews.length === 4);
  env.AMBERX_SHA = '0123456789abcdef0123';

  /* ---------------------------------------------------------------- a build that changed no screen did not wait for him */
  {
    const SHA_N = 'd4'.repeat(20);
    const ID_N = 'v000009-d4d4d4d4d4d4';
    const quiet = (state: string, more: Record<string, unknown> = {}) => review(9, SHA_N, state, { title: 'Notes only', send: 'noscreen', passedAt: new Date().toISOString(), screens: false, look: 'No screen changed: its one file is notes, tests or server code, so it did not wait for you. It merges by itself once CI is green.', askedAt: new Date().toISOString(), ...more });
    const rowOfGrid = (pg: any) => pg.blocks.find((b: any) => b.id === 'reviews').blocks[0].rows.find((r: any) => r.id === `review-${ID_N}`);
    const chipIn = (pg: any) => rowOfGrid(pg)?.cells[1].chip;
    env.AMBERX_SHA = SHA_N; // even with the sandbox running that very commit, it is not his to answer
    for (const [state, more, word, label, tone] of [
      ['approved', { stage: 'sent' }, 'sent', 'No screen changed: sent', 'accent'], ['merging', { stage: 'sent' }, 'sent', 'No screen changed: sent', 'accent'],
      ['merging', { stage: 'testing' }, 'testing', 'No screen changed: testing', 'accent'], ['merging', { stage: 'failed', note: 'Failed: CI failed on this commit (Light PR checks)' }, 'failed', 'No screen changed: failed', 'danger'],
      ['merged', { stage: 'live' }, 'live', 'No screen changed: live', 'success'], ['closed', {}, 'closed', 'No screen changed: closed', 'muted'],
    ] as Array<[string, Record<string, unknown>, string, string, string]>) {
      await sbx.set(`tables/reviews/${ID_N}.json`, quiet(state, more));
      const listed = (await run('sandbox.reviews')).reviews.find((r: any) => r.id === ID_N);
      const pg = await pageAt();
      const phone = await pageAt(390);
      check(`no screen changed, ${state}${more.stage ? ` (${more.stage})` : ''}: the history lists it as "${label}", a word as well as a tone, wide and on a phone`,
        listed?.noScreen === true && listed.passed === word && !listed.status && !listed.answer && chipIn(pg)?.label === label && chipIn(pg)?.tone === tone && chipIn(phone)?.label === label
        && /Not asked: it changed no screen/.test(rowOfGrid(pg).cells[0].sub) && engines.pageProblems(pg).length === 0 && engines.pageProblems(phone).length === 0, JSON.stringify([listed, rowOfGrid(pg)]));
      check(`no screen changed, ${state}${more.stage ? ` (${more.stage})` : ''}: it is never shown as his answer or as a build waiting for him`, !JSON.stringify(sect(pg)).includes('Notes only') && presses(pg).length === 0 && !/Notes only/.test(pg.said) && !/Notes only/.test((await run('sandbox.waiting')).said));
      if (word === 'failed') check('a no-screen build that failed says why in the history', /CI failed on this commit/.test(rowOfGrid(pg).cells[0].sub), rowOfGrid(pg).cells[0].sub);
    }
    await sbx.set(`tables/reviews/${ID_N}.json`, quiet('merging', { stage: 'testing' }));
    const [no1, no2] = [await run('sandbox.approve'), await run('sandbox.deny', { note: 'no' })];
    check('a no-screen pass cannot be approved or denied: it was never asked', !no1.ok && !no2.ok && (await rowAt(ID_N)).state === 'merging' && !(await rowAt(ID_N)).answeredAt, JSON.stringify([no1, no2]));
    const h = await run('sandbox.help');
    check('help says that only a build that changes a screen waits for him, and what happens to the others', h.ok && /Only a build that changes something you can see/.test(h.said) && /does not wait for you/.test(h.said) && /No screen changed/.test(h.said) && /when it cannot tell, the build waits for you/.test(h.said) && !/Every build runs there before it merges/.test(h.said), h.said);
    await sbx.delete(`tables/reviews/${ID_N}.json`);
    const emptyPg = JSON.stringify(await pageAt());
    check('nothing of the pass is left on the page once its row is gone', !emptyPg.includes('Notes only'));
  }
  env.AMBERX_SHA = '0123456789abcdef0123';

  // main is not protected on GitHub: the gate tick's one row is shown as one plain line, on the page and by voice
  const noRow = await run('sandbox.protected');
  check('before the gate has said anything, nothing is claimed either way', noRow.ok && noRow.protection === null && /has not said yet/.test(noRow.said) && !(await run('sandbox.screen', { width: 1000 })).blocks.some((b: any) => b.id === 'not-protected'), JSON.stringify(noRow));
  const LINE = "Main is not protected yet: the new console's pipeline waits for your approval, but the old console's pipeline still lands on green tests and a merge by hand would still go through. Once, on github.com: Settings > Developer settings > the token this server uses > Administration: Read and write > Save.";
  await sbx.set('tables/gate/main.json', { $axf: 'sandbox-gate-note@1', kind: 'gate', state: 'open', protected: false, line: LINE, why: 'GitHub answered 403', since: '2026-12-27T12:00:00.000Z', toldAt: '' });
  for (const width of [1000, 380]) {
    const pg = await run('sandbox.screen', { width, height: 700 });
    const notes = pg.blocks.filter((b: any) => b.id === 'not-protected');
    check(`the page (${width} wide) says main is not protected in one plain line, right under the head, with what he has to do`, pg.ok && notes.length === 1 && pg.blocks[1].id === 'not-protected' && notes[0].kind === 'note' && notes[0].tone === 'warning'
      && notes[0].title === 'Main is not protected yet' && notes[0].text.startsWith(LINE) && /github\.com/.test(notes[0].text) && pg.said.startsWith(LINE), JSON.stringify(notes));
  }
  const mainSaid = await shell.voice('is main protected') as any;
  check('by voice: "is main protected" says the same line', mainSaid.ok && mainSaid.said === LINE && mainSaid.protection.protected === false && mainSaid.protection.state === 'open', JSON.stringify(mainSaid));
  check('what is waiting and the status say it too', (await run('sandbox.waiting')).said.endsWith(LINE) && (await run('sandbox.open')).protection?.line === LINE);
  await sbx.set('tables/gate/main.json', { $axf: 'sandbox-gate-note@1', kind: 'gate', state: 'off', protected: false, line: 'Main is not protected: its rules are there but switched off. Turn them back on, on the server: node deploy/branch-protection.mjs apply --yes', since: '2026-12-27T13:00:00.000Z' });
  check('rules switched off by hand: the page says that instead', (await run('sandbox.screen', { width: 1000 })).blocks.find((b: any) => b.id === 'not-protected')?.title === 'Main is not protected: its rules are switched off');
  await sbx.set('tables/gate/main.json', { $axf: 'sandbox-gate-note@1', kind: 'gate', state: 'protected', protected: true, line: 'Main is protected: nothing merges without your approval in the sandbox.', since: '2026-12-27T14:00:00.000Z' });
  const safe = await run('sandbox.screen', { width: 1000 });
  check('once the gate has protected main the line is gone from the page, and asking says it is protected', !safe.blocks.some((b: any) => b.id === 'not-protected') && !/not protected/.test(safe.said) && /^Main is protected/.test((await run('sandbox.protected')).said) && !/not protected/.test((await run('sandbox.waiting')).said));
  await sbx.set('tables/gate/main.json', { state: 'open', line: 'made up' });
  check('a row that is not the gate\'s is not shown', (await run('sandbox.protected')).protection === null);
  check('sandbox.protected is a registered command with words to say', shell.commands('sandbox').some((x: any) => x.id === 'sandbox.protected' && x.phrases.length > 0));

  /* ---------------------------------------------------------------- the shared pieces (the polish pass) */

  {
    const { polishFindingsInText } = await import('../../../../framework/libs/polish/check');
    const grids = (bs: any[]): any[] => (bs ?? []).flatMap((b: any) => (b.kind === 'grid' ? [b] : b.kind === 'section' ? grids(b.blocks) : []));
    for (const width of [1000, 400]) {
      const pg = await run('sandbox.screen', { width });
      check(`header (${width}): the shared page head comes first, with its title and what this console is`, pg.blocks[0]?.kind === 'head' && pg.blocks[0].title === 'Sandbox' && pg.blocks[0].eyebrow && pg.blocks[0].text && pg.blocks.filter((b: any) => b.kind === 'head').length === 1);
      check(`cards (${width}): every grid sits in a section card, none bare on the page`, !pg.blocks.some((b: any) => b.kind === 'grid') && grids(pg.blocks).length === 2 && pg.blocks.filter((b: any) => b.kind === 'section').every((b: any) => b.title && b.blocks.length), pg.blocks.map((b: any) => `${b.kind}:${b.id}`).join(' '));
      check(`loading and empty (${width}): every grid names its own empty state, never a blank grid`, grids(pg.blocks).every((g: any) => g.empty?.kind === 'state' && g.empty.state === 'empty' && g.empty.title && g.empty.text));
    }
    const files = (fs.readdirSync(here) as string[]).filter((f) => /\.(?:ts|mjs|css|html)$/.test(f) && !/\.test\.|\.clickthrough\./.test(f));
    const findings = files.flatMap((f) => polishFindingsInText(`apps/devconsole/plugins/sandbox/${f}`, fs.readFileSync(path.join(here, f), 'utf8'), 'devconsole/plugins/sandbox'));
    check('the polish check finds no keyframes, times or sounds of its own in its files (no known offenders list)', files.includes('screen.ts') && !findings.length, JSON.stringify(findings));
  }

  const bare = createAmberxShell({ store: (o) => ownerStore(createDataStore({ backend: memoryBackend(), by: 'svc:test' }), o) });
  const bareLoader = createPluginLoader({ shell: bare, source: pluginSource(folders), store: (o) => ownerStore(createDataStore({ backend: memoryBackend(), by: 'svc:test' }), o) });
  await createAppRegistry({ shell: bare, catalog: [appManifest], loader: bareLoader }).restore();
  const unknown = await bare.run('sandbox.where') as any;
  check('a host without amberx.host gets "unknown", not an error', unknown.ok && unknown.here === 'unknown', JSON.stringify(unknown));

  /* ---------------------------------------------------------------- nothing left behind */

  await run('sandbox.reset');
  check('before the uninstall it has rows on axHub', (await keysOf('plugins/sandbox')).length > 0);
  const gone = await apps.uninstall('devconsole');
  await apps.idle();
  check('the app uninstalls', gone.ok, JSON.stringify(gone));
  const left = await loader.leftovers('sandbox');
  check('nothing of the sandbox plugin is left (commands, nav, data)', left.clean, JSON.stringify(left));
  check('no sandbox command is left', shell.commands('sandbox').length === 0);
  check('its part of the store is empty', (await keysOf('plugins/sandbox')).length === 0, JSON.stringify(await keysOf('plugins/sandbox')));
  // every plugin the Dev Console app ships is loaded with it, and each is handed its own part
  const shipped = (appManifest.plugins as string[]).map((p) => `plugins/${p}`);
  check('the store was asked only for the shell\'s part and the own part of each plugin the app ships', [...asked].every((o) => o === 'plugins/amberx-shell' || shipped.includes(o) || o.startsWith('apps/')), [...asked].join(', '));

  console.log(`sandbox plugin: ${passed} passed, ${failed} failed`);
  if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); proc.exit(1); });
