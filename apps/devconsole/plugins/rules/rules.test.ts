/**
 * The Rules plugin, end to end: the real folder loaded by the Dev Console's own host parts (the folder reader, the
 * plugin source, the loader), on the real rules store and book around the stand-in walls of amberx-db@1.
 *
 *   npx -y tsx apps/devconsole/plugins/rules/rules.test.ts
 *
 * Fails when:
 *   - the folder breaks the plugin contract (amberx-plugin@1), names an app, a nav or another plugin, or is not
 *     loaded on its own with its own icon and window
 *   - something that can be done with a rule is not a registered command with an address and spoken words
 *   - "new rule …", "watch rule 13" or "which rules have no check" do not do what they say, by voice
 *   - a spoken rule is saved before it was read back, or a rule that protects something goes off or is deleted
 *     without the question
 *   - delete, undo, copy, move, history, compare, going back to a version, results, warnings, proposals, export,
 *     import or the saved views do not do what they say
 *   - the New rule form lacks a part, loses what was typed (a restart included), does not warn while it is typed
 *     about a rule that says the same or the opposite or a parked plan that goes against it (each with its link),
 *     saves a spoken rule before it was read back, or brings a file in before what it would change was shown
 *   - the opened rule lacks a part (state and switch, what it says, why, the examples, the fix, its checks, the
 *     builds with their links, who changed what), next and previous leave the list as shown, two versions are not
 *     put side by side with what differs, or an older one cannot be restored
 *   - editing in place saves before Save, loses what was typed (a restart included), or lets him leave with
 *     changes that are not saved without asking
 *   - the store being away loses the list, or a host without the rules store breaks anything
 *   - it keeps anything anywhere but its own tables and settings on axHub, or uninstalling it leaves a command,
 *     a tile, a row or a setting behind (the framework's rules stay: they are not the plugin's)
 */
import { createAmberxDb } from '../../../../framework/core/amberx-db';
import { standInData, standInWalls } from '../../../../framework/core/amberx-db-standin';
import { createAmberxShell } from '../../../../framework/core/amberx-shell';
import { createPluginLoader } from '../../../../framework/core/amberx-plugin-loader';
import { checkPlugins } from '../../../../framework/core/amberx-plugin-contract';
import { RULES_OWNER, createRulesStore, rulesDefaults, type RulesBy } from '../../../../framework/core/rules-store';
import { createRulesBook } from '../../../../framework/core/rules-book';
import { rulesCommands } from '../../../../framework/core/rules-commands';
import { readPluginFolders } from '../../server/files';
import { pluginSource, standaloneFolders } from '../../server/plugins';
import { appScreens } from '../../server/host';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proc: any = (globalThis as any).process;

async function main() {
  const fs: any = await import('node:fs');
  const path: any = await import('node:path');
  const url: any = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const pluginsDir = path.resolve(here, '..');
  const manifest = JSON.parse(fs.readFileSync(path.resolve(here, 'plugin.json'), 'utf8'));
  const doc = JSON.parse(fs.readFileSync(path.resolve(here, '../../../../framework/schemas/framework-rules.json'), 'utf8'));

  let failed = 0;
  let passed = 0;
  const check = (name: string, ok: unknown, detail: unknown = '') => {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  };

  /* ---------------------------------------------------------------- the folder keeps the contract */

  const folders = readPluginFolders(pluginsDir);
  const folder = folders.find((f) => f.folder === 'rules');
  check('the host finds the rules folder', !!folder);
  check('its test is not shipped as its code', folder && !Object.keys(folder.files).some((f) => f.endsWith('.test.ts')), Object.keys(folder?.files ?? {}).join(', '));
  const contract = checkPlugins(folders);
  check('every Dev Console plugin folder keeps the contract', contract.ok, contract.problems.join('\n     '));
  check('it stands on its own: no app, and so its own icon and window', manifest.app === undefined && standaloneFolders(folders).includes('rules') && !standaloneFolders(folders).includes('sandbox'));
  check('it adds no navigation menu (none was asked for)', manifest.nav === undefined);
  check('its code holds no rule: it imports only the contract\'s types', Object.values(folder?.files ?? {}).every((t) => !/rules-store|rules-book|framework-rules/.test(String(t).replace(/\/\*[\s\S]*?\*\//g, ''))));

  /* ---------------------------------------------------------------- a host with the rules store */

  let down = false;
  const data = standInData();
  const sent: string[] = [];
  const sql = standInWalls({ query: async (text: string, params?: unknown[]) => { if (down) throw new Error('connection refused'); sent.push(String(params?.[0] ?? '')); return data.query(text, params); } });
  const db = createAmberxDb({ sql });
  const store = createRulesStore({ db, defaults: rulesDefaults(doc), cacheMs: 0 });
  const book = createRulesBook({ db, store });
  await store.seed();
  const who: RulesBy = { name: 'Brett', person: true };
  const shell = createAmberxShell({ db });
  check('the host adds the rules store\'s commands', shell.extend(rulesCommands({ book, by: () => who })).ok);
  const loader = createPluginLoader({ shell, source: pluginSource(folders) });
  const loaded = await loader.load('rules');
  check('the loader loads it', loaded.ok, (loaded as any).message);
  check('it is its own app in the shell, with a tile on the desktop', shell.apps().some((a) => a.id === 'rules' && a.kind === 'app' && a.label === 'Rules') && (await shell.desktop()).tiles.some((t) => t.id === 'rules'));
  const opened: any = await shell.run('amberx.open', { app: 'rules' });
  check('its icon opens it in a window of its own', opened.ok && (await shell.workspace()).windows.some((w) => w.app === 'rules'), opened.message);
  check('"open rules" by voice does the same', shell.match('open rules')?.command === 'amberx.open');

  const mine = shell.commands('rules');
  const declared: string[] = manifest.commands.map((c: any) => `rules.${c.id}`);
  check('every action is a registered command with an address and words to say', declared.every((id) => mine.some((c) => c.id === id && c.address && c.phrases.length)), declared.filter((id) => !mine.some((c) => c.id === id)));
  const NEEDED = ['open', 'find', 'show', 'add', 'change', 'copy', 'move', 'on', 'watch', 'off', 'remove', 'undo', 'import', 'export', 'history', 'compare', 'revert', 'results', 'warnings', 'propose', 'accept', 'decline'];
  check('everything the step lists can be done', NEEDED.every((c) => declared.includes(`rules.${c}`)), NEEDED.filter((c) => !declared.includes(`rules.${c}`)));
  check('its settings answer to voice too, each with a level', mine.some((c) => c.id === 'rules.settings') && manifest.settings.every((s: any) => s.label && s.level && s.default !== undefined));

  const say = async (text: string): Promise<any> => shell.voice(text);
  const run = async (command: string, args: Record<string, unknown> = {}): Promise<any> => shell.run(`rules.${command}`, args);
  const rows = async (): Promise<any[]> => (await run('open')).rows;
  const numberOf = async (re: RegExp): Promise<number> => (await rows()).find((r) => re.test(r.title)).number;

  /* ---------------------------------------------------------------- see */

  const list = await run('open');
  const fwCount = list.rows.filter((r: any) => r.owner === 'framework').length;
  check('open answers the screen: the one line, the numbers, the rows, the filters\' counts, the views', list.ok && list.screen === 'rules' && list.source === 'store' && list.rows.length === list.total && fwCount === 29 && list.summary.line === list.said
    && list.numbers.length === 5 && list.numbers.find((n: any) => n.id === 'on').count === list.rows.filter((r: any) => r.state === 'on').length && list.counts.checked.words > 0 && list.views.some((v: any) => v.id === 'broken') && list.rowHeight === 'compact' && list.undo === null, list.said);
  check('a row says its number, name, what it applies to, its state in a word, checked or words only', list.rows.every((r: any) => r.number > 0 && r.title && r.applies && ['On', 'Watch', 'Off'].includes(r.stateLabel) && ['Checked', 'Words only'].includes(r.checkedLabel)));
  check('every number of the top line opens the list behind it', (await Promise.all(list.numbers.map(async (n: any) => (await run('open', n.filter)).shown === n.count))).every(Boolean));
  check('the top line answers "are we good?": a word for it, the sentence, five numbers, and no button while nothing is broken', list.top.status === 'good' && list.top.word === 'All good' && list.top.line === list.summary.line
    && JSON.stringify(list.top.numbers.map((n: any) => n.id)) === JSON.stringify(['on', 'watch', 'off', 'broken', 'words']) && list.top.numbers.find((n: any) => n.id === 'broken').count === 0 && list.top.action === null, list.top);
  const some = await run('open', { state: 'off' });
  check('the top line counts every rule, whatever the list is filtered to', JSON.stringify(some.top) === JSON.stringify(list.top) && some.shown < list.total);
  const good = await say('are we good');
  check('"are we good" says it in one sentence', good.ok && /^\d+ rules and \d+ gates, \d+ on, \d+ checked by CI, none broken this week\.$/.test(good.said), good.said);
  const none = await say('which rules have no check');
  check('"which rules have no check" names them', none.ok && none.command === 'rules.unchecked' && none.rows.length === list.numbers.find((n: any) => n.id === 'words').count && none.rows.length < list.counts.checked.words && none.rows.every((r: any) => !r.checked && r.kind === 'rule') && none.said.startsWith(`${none.rows.length} rules have no check`), none.said);
  const found = await say('find rules about credentials');
  check('"find rules about …" searches names, texts and whys', found.ok && found.command === 'rules.find' && found.shown > 0 && found.shown < found.total && found.filter.search === 'credentials' && found.rows.some((r: any) => /credentials/i.test(r.title)));
  check('a search that finds nothing says so, and what to do', (await run('find', { search: 'zebra crossing' })).empty.startsWith('No rule matches'));
  const three = await say('show rule 3');
  check('"show rule 3" opens it: what it says, why, what a build reads, its versions and neighbours', three.ok && three.rule.number === 3 && three.reads === `${three.rule.title}: ${three.rule.text}` && three.versions.length === 1 && three.previous && three.next && three.said.startsWith('Rule 3, '), three.said);
  check('a rule is also found by its name, and a number that is not there is said', (await run('show', { rule: 'all credentials live on axhub' })).ok && (await say('show rule 99')).message.includes('no rule 99') && (await say('show rule twenty one')).rule.number === 21);

  /* ---------------------------------------------------------------- "new rule …": read back, then saved */

  const spoken = await say('new rule lists keep their place it says every list keeps its place when you come back to it');
  check('"new rule …" reads the rule back and saves nothing yet', spoken.ok && spoken.command === 'rules.add' && spoken.needsConfirm === true && spoken.draft.title === 'Lists keep their place' && /^New rule: Lists keep their place\. It says: Every list keeps its place when you come back to it\. It applies/.test(spoken.said) && /starts on Watch/.test(spoken.said) && (await rows()).length === list.total, spoken.said);
  const saved = await say('save the rule');
  check('"save the rule" saves it: last in the list, on Watch', saved.ok && saved.rule.number === fwCount + 1 && saved.rule.state === 'watch' && (await rows()).length === list.total + 1, saved.said);
  check('nothing is left to save after that', !(await say('save the rule')).ok);
  const clash = await say('new rule every app has a navigation menu it says every app always gets a navigation menu');
  check('a spoken rule that says the opposite of another is warned about before it is saved', clash.needsConfirm && clash.warnings.length === 1 && /say opposite things/.test(clash.said), clash.said);
  check('"discard the rule" drops it', (await say('discard the rule')).ok && !(await rows()).some((r) => /navigation menu$/.test(r.title) && r.number > fwCount + 1));
  const form = await run('add', { title: 'Dialogs close on escape', text: 'Every dialog closes when escape is pressed.', why: 'Keyboard use.', appliesTo: ['ui'], state: 'on' });
  check('a form\'s rule is saved as sent (tap, REST and MCP)', form.ok && form.rule.state === 'on' && form.rule.applies === 'screens' && form.rule.number === fwCount + 2);
  check('a rule with no text is refused with what to do', (await run('add', { title: 'Only a name' })).code === 'invalid');

  /* ---------------------------------------------------------------- On, Watch, Off */

  const thirteen = (await rows()).find((r) => r.owner === 'framework' && r.number === 13);
  const watched = await say('watch rule 13');
  check('"watch rule 13" puts rule 13 on Watch and says what that does', watched.ok && watched.command === 'rules.watch' && watched.rule.id === thirteen.id && watched.rule.state === 'watch' && watched.said.includes(thirteen.title) && watched.said.includes('stops nothing'), watched.said);
  check('saying it again changes nothing', (await say('watch rule 13')).changed === false);
  const quiet = await run('on', { id: thirteen.id });
  check('a rule on Watch that caught nothing goes On in one tap, and says it caught nothing', quiet.ok && quiet.changed === true && quiet.rule.state === 'on' && !quiet.needsConfirm && /Nothing checks this rule|No build has reported on it yet|would have stopped none/.test(quiet.said), quiet.said);
  check('a state change hands the screen its Undo', quiet.undo?.command === 'undo' && quiet.undo.label === 'Undo');
  await say('watch rule 13');
  await book.report('ci', [{ rule: thirteen.id, result: 'passed', build: 'p-6/s-1' }, { rule: thirteen.id, result: 'would-break', build: 'p-7/s-2', url: 'https://sandbox.amberxai.com/builds/p-7', note: 'touched apps/console-web' }]);
  const stateOf13 = async () => (await rows()).find((r) => r.id === thirteen.id).state;
  const backOn = await say('turn on rule 13');
  check('before Watch becomes On, it shows what it would have stopped and changes nothing yet', backOn.ok && backOn.needsConfirm === true && backOn.review === true && backOn.caught.length === 1 && backOn.caught[0].build === 'p-7/s-2'
    && backOn.said.includes('would have stopped 1 of the last 2 builds') && backOn.said.includes('p-7/s-2') && (await stateOf13()) === 'watch', backOn.said);
  const asking = (await run('screen', { width: 1440 })).question;
  check('the screen asks it, with each build it would have stopped and its link, and a yes and a no', asking && asking.kind === 'on' && asking.id === thirteen.id && asking.where === 'list' && asking.caught.length === 1 && asking.caught[0].url === 'https://sandbox.amberxai.com/builds/p-7'
    && asking.caught[0].note === 'touched apps/console-web' && asking.go.command === 'confirm' && asking.go.label === 'Turn it on' && asking.keep.command === 'keep' && asking.keep.label === 'Keep watching', asking);
  const leftIt = await say("leave the rule as it is");
  check('"leave the rule as it is" changes nothing and the question goes', leftIt.ok && leftIt.command === "rules.keep" && leftIt.kept === true && (await stateOf13()) === 'watch' && (await run('screen', { width: 1440 })).question === null, leftIt.said ?? leftIt.message);
  check('a no with nothing waiting says so', (await run('keep')).kept === false);
  await run('show', { id: thirteen.id });
  const open13 = await run('screen', { width: 1440 });

  /* ---------------------------------------------------------------- the app pass: shared pieces, no bare parts */
  {
    const { CONTROL_SELECTORS } = await import('../../../../framework/libs/polish/controls');
    const { polishFindingsInText } = await import('../../../../framework/libs/polish/check');
    const phone13 = await run('screen', { width: 390, height: 800 });
    // the screen is a panes@1 document: the framework's panes drawing gives it the shared header (the panes head the
    // polish library dresses), the list's loading shimmer and its empty piece, and the opened rule's cards. It writes
    // no look of its own into the document (one-off styles).
    const looks: string[] = [];
    for (const doc of [open13, phone13]) JSON.stringify(doc, (k, v) => { if (['style', 'className', 'class', 'css'].includes(k)) looks.push(k); return v; });
    check('its screen is drawn by the shared panes pieces (header, loading, empty, cards), with no look of its own', [open13, phone13].every((d: any) => d.kind === 'panes' && d.title === 'Rules' && d.layout && d.parts) && looks.length === 0, looks);
    check('its header is the shared header piece the polish library dresses', CONTROL_SELECTORS.header.split(', ').includes('.fx-panes__head'));
    // the polish check on the file that answers its screen (it has no screen.ts), with the known offenders list left out
    const found = polishFindingsInText('apps/devconsole/plugins/rules/index.ts', fs.readFileSync(path.resolve(here, 'index.ts'), 'utf8'), 'devconsole/plugins/rules');
    check('its screen writes no keyframes, times or sounds of its own (the polish check, no known offenders)', found.length === 0, found.map((f) => `${f.file}:${f.line} ${f.found}`));
  }
  const st13 = open13.rule.state;
  check('the opened rule shows the three states, each with its word and a short line on what it does', st13.options.length === 3 && st13.options.map((o: any) => o.label).join() === 'On,Watch,Off'
    && /stops a build/.test(st13.options[0].does) && /would have stopped and stops nothing/.test(st13.options[1].does) && /does nothing/.test(st13.options[2].does) && st13.options.filter((o: any) => o.on).length === 1 && st13.options[1].on, st13.options);
  check('on Watch it shows what it would have stopped in the last builds, with links, before anything is pressed', st13.watching && st13.watching.builds === 2 && st13.watching.caught.length === 1 && st13.watching.caught[0].url.startsWith('https://') && /1 of the last 2 builds/.test(st13.watching.words)
    && st13.options[0].asks && st13.since?.by === 'Brett', st13);
  await run(st13.options[0].command, st13.options[0].args);
  const besideQ = (await run("screen", { width: 1440 })).question;
  check('asked about the rule that is open, the question sits beside it', besideQ && besideQ.where === "rule" && besideQ.id === thirteen.id);
  await run('back');
  const wentOn = await say('confirm the rule change');
  check('"confirm the rule change" turns it on, and says how to take it back', wentOn.ok && wentOn.rule.state === 'on' && wentOn.undo?.command === 'undo' && /undo the rule change/.test(wentOn.said) && (await run('screen', { width: 1440 })).question === null, wentOn.said ?? wentOn.message);
  const listUndo = (await run('open')).undo;
  check('the list offers Undo for it, in words that say where the rule goes back to', listUndo && listUndo.command === 'undo' && listUndo.label === `Undo: put "${thirteen.title}" back on Watch`, listUndo);
  check('Undo puts it back on Watch; turned on again it is on', (await run('undo')).rule.state === 'watch' && (await run('on', { id: thirteen.id, confirm: true })).rule.state === 'on');
  const oldN = await numberOf(/nothing touches the old console/);
  const asked = await say(`turn off rule ${oldN}`);
  check('turning off a rule that protects something asks first and says what is no longer protected', asked.ok && asked.needsConfirm === true && asked.said.includes('protects the old console') && (await rows()).find((r) => r.number === oldN).state === 'on', asked.said);
  const yes = await say('confirm the rule change');
  check('"confirm the rule change" does it', yes.ok && yes.rule.state === 'off' && (await rows()).find((r) => r.number === oldN).state === 'off', yes.said ?? yes.message);
  check('a yes with nothing waiting does nothing', !(await say('confirm the rule change')).ok);
  const undone = await say('undo the rule change');
  check('"undo the rule change" takes it back', undone.ok && undone.command === 'rules.undo' && (await rows()).find((r) => r.number === oldN).state === 'on' && /It is on again/.test(undone.said), undone.said);
  check('a rule that protects nothing goes off in one go', (await say('turn off rule 3')).rule.state === 'off' && (await say('turn on rule 3')).rule.state === 'on');

  /* ---------------------------------------------------------------- delete with undo, copy, move, change */

  const before = await rows();
  const victim = before.find((r) => r.number === 5);
  const deleted = await say('delete rule 5');
  check('"delete rule 5" deletes it and the list closes up', deleted.ok && deleted.removed === victim.id && !(await rows()).some((r) => r.id === victim.id) && (await rows()).filter((r) => r.owner === 'framework').every((r, i) => r.number === i + 1));
  const restored = await say('undo the rule change');
  check('undo brings it back whole, in its place', restored.ok && (await rows()).find((r) => r.id === victim.id)?.number === 5 && JSON.stringify((await rows()).map((r) => r.id)) === JSON.stringify(before.map((r) => r.id)), restored.said);
  const credN = await numberOf(/All credentials live on axHub/);
  check('deleting a rule that protects something asks first', (await say(`delete rule ${credN}`)).needsConfirm === true && (await rows()).some((r) => r.number === credN && /credentials/i.test(r.title)));
  const copied = await say('copy rule 2');
  check('"copy rule 2" makes a copy right under it, off', copied.ok && copied.rule.number === 3 && copied.rule.state === 'off' && copied.rule.title.startsWith('Copy of '), copied.said);
  await say('undo the rule change');
  const movedUp = await say(`move rule ${fwCount + 2} to 2`);
  check('"move rule N to 2" moves it, and up / down / first / last work too', movedUp.ok && movedUp.to === 2 && (await say('move rule 2 down')).to === 3 && (await say('move rule 3 last')).to === fwCount + 2 && (await say(`move rule ${fwCount + 2} last`)).moved === false, movedUp.said);
  const renamed = await say(`rename rule ${fwCount + 2} to dialogs close on escape or a tap outside`);
  check('"rename rule N to …" and "change rule N to say …" change it', renamed.ok && renamed.rule.title === 'Dialogs close on escape or a tap outside' && (await say(`change rule ${fwCount + 2} to say every dialog closes on escape or a tap outside it`)).changed[0] === 'text');
  check('a change with nothing to change says what to say', (await run('change', { id: 'dialogs-close-on-escape' })).code === 'invalid');

  /* ---------------------------------------------------------------- history, versions, results */

  const hist = await say(`history of rule ${fwCount + 2}`);
  check('"history of rule N" says who changed what and when, latest first', hist.ok && hist.history.length >= 3 && hist.history[0].by === 'Brett' && hist.history[hist.history.length - 1].action === 'added' && /changes to Dialogs close/.test(hist.said), hist.said);
  check('"who changed the rules" lists every change', (await say('who changed the rules')).history.length > hist.history.length);
  const cmp = await say(`compare versions of rule ${fwCount + 2}`);
  check('"compare versions of rule N" puts the last two side by side with the words that differ', cmp.ok && cmp.fields.length === 1 && cmp.fields[0].field === 'text' && cmp.fields[0].parts.some((p: any) => p.t === 'new') && /text changed/.test(cmp.said), cmp.said);
  const went = await say(`restore rule ${fwCount + 2} to version 1`);
  check('"restore rule N to version 1" goes back to it', went.ok && went.rule.title === 'Dialogs close on escape' && went.version === 1, went.said ?? went.message);
  await book.report('ci', [{ rule: thirteen.id, result: 'passed', build: 'p-8/s-1' }, { rule: thirteen.id, result: 'broke', build: 'p-8/s-2', note: 'a write to a file' }]);
  const res = await say('which builds broke rule 13');
  check('"which builds broke rule 13" says which passed, broke or would have broken it', res.ok && res.passed === 2 && res.broke === 1 && res.wouldBreak === 1 && res.said.includes('Broke it: p-8/s-2'), res.said);
  const brokenNow = await say('which rules are broken');
  check('"which rules are broken" names it, and the top line says so with the rule\'s name', brokenNow.rows.length === 1 && brokenNow.rows[0].id === thirteen.id && (await run('open')).summary.line.includes(`1 is broken now: ${thirteen.title}`) && (await run('open', { view: 'broken' })).shown === 1);
  const bad = await run('open');
  check('with a rule broken the top line says Broken, names it, and has a button to it', bad.top.status === 'broken' && bad.top.word === 'Broken' && bad.top.line.includes(thirteen.title) && bad.top.numbers.find((n: any) => n.id === 'broken').count === 1
    && bad.top.numbers.find((n: any) => n.id === 'broken').alert === true && bad.top.action.command === 'show' && bad.top.action.args.id === thirteen.id && bad.top.action.label === 'Open the broken rule', bad.top);
  const went13 = await run(bad.top.action.command, bad.top.action.args);
  check('the button opens the broken rule on the screen', went13.ok && went13.rule.id === thirteen.id && (await run('screen', { width: 1440 })).rule?.rule?.id === thirteen.id && (await run('back')).ok);
  check('"are we good" by voice says the same line the screen shows', (await say('are we good')).said === bad.top.line);
  check('a rule put back on its default says what went back', (await run('change', { id: 'token-driven-styling', title: 'Tokens' })).ok && (await say('reset rule 2')).changed === true && (await say('reset rule 2')).changed === false);

  /* ---------------------------------------------------------------- warnings, proposals */

  check('"which rules disagree" says there is nothing, and that no plans were told', /No two rules say the same or the opposite/.test((await say('which rules disagree')).said) && /No parked plans have been told/.test((await say('which rules disagree')).said));
  await book.tellPlans('build studio', [{ id: 'p-old', title: 'Fix the Rules tab in the old console', text: 'This build changes the old console code: it fixes and redeploys the old console container so the tab loads.' }]);
  const warn = await say('which plans go against the rules');
  check('a parked plan that goes against a rule is warned about, in words', warn.ok && warn.warnings.some((w: any) => w.kind === 'plan' && /the parked plan "Fix the Rules tab in the old console" goes against/.test(w.words)) && (await run('open')).warnings.length === warn.warnings.length, warn.said);
  const total = (await rows()).length;
  const prop = await run('propose', { from: 'build p-9/s-2', rule: { title: 'Grids remember their columns', text: 'Every grid keeps the column widths he set.' }, why: 'Two grids forgot them.' });
  check('a build proposes a rule; it waits and changes nothing', prop.ok && prop.proposal.state === 'waiting' && (await rows()).length === total && (await run('open')).proposalsWaiting === 1 && /1 proposed rule waits/.test((await run('open')).said));
  const heard = await say('proposed rules');
  check('"proposed rules" reads the one that waits', heard.ok && heard.waiting === 1 && heard.said.includes('Grids remember their columns') && heard.said.includes('build p-9/s-2'), heard.said);
  const acc = await say('accept the proposal');
  check('"accept the proposal" makes it a rule, on Watch', acc.ok && acc.rule.title === 'Grids remember their columns' && acc.rule.state === 'watch' && (await rows()).length === total + 1, acc.said ?? acc.message);
  await run('propose', { from: 'build p-9/s-3', target: thirteen.id, patch: { state: 'off' }, why: 'It is in the way.' });
  const dec = await say('decline the proposal');
  check('"decline the proposal" changes nothing', dec.ok && dec.proposal.state === 'declined' && (await rows()).find((r) => r.id === thirteen.id).state === 'on' && !(await say('accept the proposal')).ok);

  /* ---------------------------------------------------------------- export, import, saved views */

  const out = await say('export the rules');
  check('"export the rules" answers the file, with a name', out.ok && out.file.rules.length === (await rows()).length && /^rules-\d{4}-\d\d-\d\d\.json$/.test(out.name));
  const file = JSON.parse(JSON.stringify(out.file));
  file.rules.push({ id: 'from-a-file', title: 'From a file', text: 'It came from a file.' });
  file.rules.find((r: any) => r.id === thirteen.id).why = 'Changed in the file.';
  const look = await run('import', { file });
  check('an import first shows what would change, and changes nothing', look.ok && look.applied === false && look.add.length === 1 && look.change.length === 1 && /would bring in 1 new rule, 1 rule changed/.test(look.said) && !(await rows()).some((r) => r.id === 'from-a-file'), look.said);
  const brought = await run('import', { file, apply: true });
  check('with apply it is brought in; nothing is deleted', brought.ok && brought.applied && (await rows()).some((r) => r.id === 'from-a-file') && (await rows()).length === out.file.rules.length + 1);
  check('a file that is not a rules file is refused with why', /cannot be brought in/.test((await run('import', { file: { rules: 1 } })).said) && (await run('import', { file: 'rules' })).ok && (await run('back')).said !== undefined);
  await run('find', { search: 'credentials' });
  const kept = await say('save this view as credentials');
  check('"save this view as …" keeps the search and filters under a name', kept.ok && kept.view.id === 'credentials' && kept.view.filter.search === 'credentials' && (await run('views')).views.some((v: any) => v.id === 'credentials'));
  const viewed = await say('show the credentials rules');
  check('"show the <view> rules" opens it; the built-in views are always there', viewed.ok && viewed.view === 'credentials' && viewed.shown === found.shown && (await say('show the words only rules')).view === 'words-only' && (await say('show the off rules')).filter.state === 'off');
  check('a saved view is deleted by name; a built-in one cannot be', (await say('delete the rule view credentials')).ok && !(await run('views')).views.some((v: any) => v.id === 'credentials') && (await run('view.delete', { id: 'broken' })).code === 'invalid');
  await run('view.save', { name: 'Screens', filter: { appliesTo: 'ui' } });

  /* ---------------------------------------------------------------- filters and search on the left */

  const every = await run('open');
  const facet = (l: any, id: string) => l.facets.find((f: any) => f.id === id);
  const option = (l: any, id: string, v: string) => facet(l, id).options.find((o: any) => o.id === v);
  check('the filters are: what it applies to, state, checked or words only, last result, who changed it', JSON.stringify(every.facets.map((f: any) => f.id)) === JSON.stringify(['appliesTo', 'state', 'checked', 'result', 'by'])
    && every.facets.every((f: any) => f.label && f.options.length && f.options.every((o: any) => o.label && typeof o.count === 'number')), every.facets.map((f: any) => `${f.id}:${f.options.length}`));
  let exact = true; const wrong: string[] = [];
  for (const base of [{}, { search: 'axhub' }, { state: 'on', search: 'the' }, { checked: 'words' }]) {
    const l = await run('open', base);
    for (const f of l.facets) for (const o of f.options.filter((x: any) => !x.on)) {
      const after = await run('open', o.args);
      if (after.shown !== o.count) { exact = false; wrong.push(`${JSON.stringify(base)} + ${f.id}=${o.id}: says ${o.count}, leaves ${after.shown}`); }
    }
  }
  check('each filter shows how many it would leave, with the search and the other filters still on', exact, wrong.slice(0, 5).join('\n     '));
  const words = await run('open', option(every, 'checked', 'words').args);
  const both = await run('open', option(words, 'state', 'on').args);
  check('a press puts a filter on, on top of what is in use; a press on it again takes it off', both.filter.checked === 'words' && both.filter.state === 'on' && option(both, 'state', 'on').on
    && both.rows.every((r: any) => r.state === 'on' && !r.checked) && JSON.stringify(option(both, 'state', 'on').args) === JSON.stringify({ checked: 'words' }), both.filter);
  check('a value that would leave nothing says so', every.facets.every((f: any) => f.options.every((o: any) => (o.count === 0 && !o.on) === (o.none === true))));
  const hit = await run('open', { ...both.filter, search: 'axhub' });
  check('filters in use stay in sight as chips, one each, the search too', JSON.stringify(hit.chips.map((c: any) => c.label)) === JSON.stringify(['Search: axhub', 'State: On', 'Words only']) && hit.clear?.label === 'Clear all', hit.chips);
  const less = await run('open', hit.chips.find((c: any) => c.key === 'state').args);
  check('a chip takes its own filter off and leaves the rest', less.filter.state === undefined && less.filter.search === 'axhub' && less.filter.checked === 'words' && less.chips.length === 2);
  const allOff = await run('open', hit.clear.args);
  check('Clear all takes them all off at once', allOff.chips.length === 0 && allOff.clear === null && allOff.shown === allOff.total);
  const typed = await run('open', { ...every.search.args, search: 'Stored On AXHUB' });
  check('search looks in names, text and why, whatever the case, and says which words to mark', typed.shown > 0 && JSON.stringify(typed.search.marks) === JSON.stringify(['stored', 'on', 'axhub']) && typed.search.value === 'Stored On AXHUB'
    && typed.rows.every((r: any) => typed.search.marks.every((w: string) => `${r.title} ${r.id}`.toLowerCase().includes(w) || r.match)), typed.shown);
  const inWhy = await run('open', { search: 'Changed in the file' });
  check('a hit outside the name shows the words around it and where it was (what it says, or why)', inWhy.shown === 1 && inWhy.rows[0].match.where === 'Why' && /Changed in the file/.test(inWhy.rows[0].match.snippet), inWhy.rows[0]?.match);
  const nothing = await run('open', { search: 'zzzz-not-there', state: 'on' });
  check('a search that finds nothing says so and what to do next', nothing.ok && nothing.shown === 0 && /No rule matches "zzzz-not-there" with these filters\. Take a filter off/.test(nothing.empty), nothing.empty);
  const brokenView = await run('open', { state: 'on', result: 'broke' });
  check('a filter that is a saved view is that view, however it was put together; views show how many they leave', brokenView.view === 'broken' && brokenView.canSave === false && brokenView.views.find((v: any) => v.id === 'broken').on
    && brokenView.views.find((v: any) => v.id === 'broken').count === brokenView.shown && every.views.find((v: any) => v.id === 'words-only').count === (await run('open', { view: 'words-only' })).shown && every.views.find((v: any) => v.id === 'screens').count > 0, brokenView.view);
  check('a list that is no saved view can be saved as one', hit.canSave === true && every.canSave === false);
  await run('open', { search: 'axhub', state: 'on' });
  const addressed = await run('screen', { width: 1440 });
  check('the screen carries the search and filters for the address', JSON.stringify(addressed.address) === JSON.stringify({ search: 'axhub', state: 'on' }));
  const linked = await run('open', { ...addressed.address });
  check('a link (the same search and filters sent again) brings the same list back', linked.shown === addressed.list.shown && JSON.stringify(linked.rows.map((r: any) => r.id)) === JSON.stringify(addressed.list.rows.map((r: any) => r.id)));
  const byVoice = await say('filter the rules by words only');
  check('"filter the rules by words only" by voice puts that filter on, on top of the others', byVoice.ok && byVoice.command === 'rules.filter.by' && byVoice.filter.checked === 'words' && byVoice.filter.state === 'on' && /Checked: Words only is on/.test(byVoice.said), byVoice.said ?? byVoice.message);
  const offVoice = await say('take off the state filter');
  check('"take off the state filter" takes that one off', offVoice.ok && offVoice.filter.state === undefined && offVoice.filter.checked === 'words' && offVoice.filter.search === 'axhub', offVoice.said ?? offVoice.message);
  check('"clear the rule search" clears the search only', (await say('clear the rule search')).filter.search === undefined && (await run('screen', { width: 1440 })).address.checked === 'words');
  const cleared = await say('clear the rule filters');
  check('"clear the rule filters" shows every rule again', cleared.ok && cleared.shown === cleared.total && Object.keys(cleared.filter).length === 0 && /Every filter is off/.test(cleared.said));
  check('a filter nobody has is said plainly, with the ones there are', (await say('filter the rules by purple')).code === 'not_available' && (await run('filter.off', { key: 'colour' })).code === 'invalid' && (await say('take off the state filter')).changed === false);

  /* ---------------------------------------------------------------- the list and its rows */

  const shown = await run('open');
  check('a row says its last result in words, carries what it says, and its drag place is its number', shown.rows.every((r: any) => typeof r.lastLabel === 'string' && r.lastLabel && typeof r.says === 'string' && r.drag?.place === r.number && r.drag.group === r.owner)
    && shown.rows.filter((r: any) => !r.checked && !r.last).every((r: any) => r.lastLabel === 'No check'), shown.rows.find((r: any) => !r.lastLabel));
  check('the switch on a row says what a press does: On turns it off, anything else turns it on', shown.rows.every((r: any) => r.toggle && r.toggle.on === (r.state === 'on') && r.toggle.command === (r.state === 'on' ? 'off' : 'on') && r.toggle.args.id === r.id));
  const guard = shown.rows.find((r: any) => r.protects && r.state === 'on');
  const plain = shown.rows.find((r: any) => !r.protects && r.state === 'on' && r.owner === 'framework');
  check('the switch says it asks first only where turning off leaves something unprotected', guard && guard.toggle.asks && guard.toggle.asks.includes(guard.protects) && plain && !plain.toggle.asks && !guard.toggle.confirm);
  const askOff = await run(guard.toggle.command, guard.toggle.args);
  const offQ = (await run('screen', { width: 1440 })).question;
  check('a press on that switch changes nothing: the screen asks, and says what is no longer protected', askOff.needsConfirm === true && offQ && offQ.kind === 'off' && offQ.tone === 'danger' && offQ.words.includes(guard.protects) && /nothing protects that any more/.test(offQ.words)
    && offQ.go.label === 'Turn it off' && offQ.keep.label === 'Keep it on' && (await rows()).find((r) => r.id === guard.id).state === 'on', offQ);
  check('Keep it on leaves it on', (await run(offQ.keep.command, offQ.keep.args)).kept === true && (await rows()).find((r) => r.id === guard.id).state === 'on' && (await run('screen', { width: 1440 })).question === null);
  const menuIds = (r: any) => r.menu.map((m: any) => m.id);
  const first = shown.rows.find((r: any) => r.owner === 'framework' && r.number === 1);
  const sub = (r: any, id: string) => r.menu.find((m: any) => m.id === id)?.items ?? [];
  check('the rare presses are in the row\'s menu, grouped into submenus: state, move, its record', JSON.stringify(menuIds(first).filter((id: string) => id !== 'reset')) === JSON.stringify(['open', 'state', 'move', 'about', 'copy', 'remove'])
    && sub(first, 'state').length === 3 && sub(first, 'move').length === 4 && sub(first, 'about').length === 2, menuIds(first));
  check('the menu shows what works on that row only: rule 1 cannot move up, its own state is ticked and not pressable', sub(first, 'move').find((m: any) => m.id === 'move-up').disabled === true && sub(first, 'move').find((m: any) => m.id === 'move-down').disabled === false
    && sub(first, 'state').filter((m: any) => m.checked).length === 1 && sub(first, 'state').find((m: any) => m.checked).disabled === true);
  check('delete in the menu asks first, and says undo brings it back', shown.rows.every((r: any) => /Undo brings it back|undo brings it back/.test(r.menu.find((m: any) => m.id === 'remove').confirm)));
  check('"Put back on its default" is only on a rule that was changed', shown.rows.every((r: any) => menuIds(r).includes('reset') === r.differs));
  const moved = await run(sub(first, 'move').find((m: any) => m.id === 'move-down').command, sub(first, 'move').find((m: any) => m.id === 'move-down').args);
  check('a menu move does what it says (and so does a drag let go: the same command)', moved.ok && moved.to === 2 && (await rows()).find((r) => r.id === first.id).number === 2, moved.said ?? moved.message);
  await run('move', { id: first.id, to: 1 });

  check('nothing is ticked at first: no bar', shown.selection === null && shown.tickAll.command === 'select.all');
  const t1 = await say(`tick rule ${guard.number}`);
  const t2 = await say(`tick rule ${plain.number}`);
  const watchOne = shown.rows.find((r: any) => r.state === 'watch' && r.owner === 'framework');
  await run('select', { id: watchOne.id });
  const withBar = await run('open');
  const bar = withBar.selection;
  const act = (id: string) => bar.actions.find((a: any) => a.id === id);
  check('"tick rule N" by voice ticks it; the bar says how many are ticked', t1.ok && t1.command === 'rules.select' && t2.ok && bar.count === 3 && bar.words === '3 rules ticked' && withBar.rows.filter((r: any) => r.ticked).length === 3, t1.said ?? t1.message);
  check('each press of the bar says how many rules it really changes', act('on').touches === 1 && act('watch').touches === 2 && act('off').touches === 3 && /asked first/.test(act('off').asks ?? '') && !act('off').confirm, bar.actions);
  check('a press on a ticked row\'s tick unticks it', (await run('select', { id: watchOne.id })).count === 2 && (await run('select', { id: watchOne.id })).count === 3);
  const watchedAll = await say('watch the ticked rules');
  check('"watch the ticked rules" puts them all on Watch and says how many changed', watchedAll.ok && watchedAll.command === 'rules.selected.watch' && watchedAll.changed === 2 && /2 rules are on Watch now \(1 already was\)/.test(watchedAll.said)
    && (await rows()).filter((r) => [guard.id, plain.id, watchOne.id].includes(r.id)).every((r) => r.state === 'watch'), watchedAll.said);
  const onAll = await run('selected.on');
  check('turning ticked rules on shows first what the ones on Watch would have stopped', onAll.needsConfirm === true && onAll.review === true && (await run('screen', { width: 1440 })).question?.kind === 'on' && (await rows()).find((r) => r.id === guard.id).state === 'watch', onAll.said);
  check('a yes turns them on', (await run('confirm')).changed === 3);
  const offAll = await say('turn off the ticked rules');
  check('turning ticked rules off asks first when one protects something, and changes nothing yet', offAll.ok && offAll.needsConfirm === true && /protects/.test(offAll.said) && (await rows()).find((r) => r.id === guard.id).state === 'on', offAll.said);
  const manyQ = (await run('screen', { width: 1440 })).question;
  check('the screen asks about them together, naming each rule that protects something', manyQ && manyQ.kind === 'off' && manyQ.title === 'Turn 3 rules off?' && manyQ.protects.length === 1 && manyQ.protects[0].id === guard.id && manyQ.go.label === 'Turn them off', manyQ);
  const yesAll = await say('confirm the rule change');
  check('"confirm the rule change" then turns them all off', yesAll.ok && yesAll.changed === 3 && (await rows()).filter((r) => [guard.id, plain.id, watchOne.id].includes(r.id)).every((r) => r.state === 'off'), yesAll.said ?? yesAll.message);
  const undoAll = (await run('open')).undo;
  const backAll = await say('undo the rule change');
  check('rules turned off together come back together with one undo', undoAll?.label === 'Undo: 3 rules turned off' && backAll.ok && backAll.rules.length === 3 && (await rows()).filter((r) => [guard.id, plain.id, watchOne.id].includes(r.id)).every((r) => r.state === 'on'), backAll.said ?? backAll.message);
  await run('selected.watch', {});
  await run('select', { id: watchOne.id, on: true });
  for (const r of [guard, plain]) await run('change', { id: r.id, patch: { state: 'on' } });
  const filteredOut = await run('open', { state: 'on' });
  check('a filter that hides a ticked rule unticks it: the bar never acts on rows out of sight', filteredOut.selection.count === 2 && !filteredOut.rows.some((r: any) => r.id === watchOne.id));
  const allTicked = await say('tick all the rules');
  check('"tick all the rules" ticks every row in the list as shown; the header press then unticks all', allTicked.ok && allTicked.count === filteredOut.shown && (await run('open', { state: 'on' })).tickAll.command === 'select.none');
  check('"untick all the rules" clears the bar', (await say('untick all the rules')).ok && (await run('open')).selection === null);

  const tall = await say('comfortable rule rows');
  check('"comfortable rule rows" picks the taller rows, kept as its setting', tall.ok && tall.command === 'rules.rows.height' && tall.rowHeight === 'comfortable' && (await run('open')).rowHeight === 'comfortable' && (await run('open')).heights.options.find((h: any) => h.on).id === 'comfortable', tall.said ?? tall.message);
  check('and back to compact; the screen gives the two heights to pick from', (await run('rows.height', { height: 'compact' })).rowHeight === 'compact' && JSON.stringify((await run('open')).heights.options.map((h: any) => h.id)) === JSON.stringify(['compact', 'comfortable']) && (await shell.run('rules.settings.reset', {})).ok);
  await run('back');
  check('how much of a row fits follows the list\'s width: wide on a laptop, narrow on a phone', (await run('screen', { width: 1440 })).fit === 'wide' && (await run('screen', { width: 390 })).fit === 'narrow');

  /* ---------------------------------------------------------------- settings; the store away */

  check('a new rule starts as its setting says', (await say('set rules a new rule starts to off')).ok && (await run('add', { title: 'Starts off', text: 'A rule that starts off.' })).rule.state === 'off' && (await shell.run('rules.settings.reset', {})).ok);
  down = true;
  const away = await run('open');
  check('with the store away the list is still there: the shipped rules, read only, and it says so', away.ok && away.source === 'defaults' && away.readOnly === true && away.rows.length > 0 && /cannot be reached/.test(away.notice));
  check('with the store away the top line does not claim to know what is broken: Not known, no number for Broken now, the other numbers still real', away.top.status === 'unknown' && away.top.word === 'Not known' && /What is broken is not known until the rules store is back\.$/.test(away.top.line) && !/broken this week/.test(away.top.line)
    && away.top.numbers.find((n: any) => n.id === 'broken').count === null && away.top.numbers.find((n: any) => n.id === 'on').count === away.rows.filter((r: any) => r.state === 'on').length && away.top.action === null && (await say('are we good')).said === away.top.line, away.top);
  check('with the store away a row has no switch, no drag and only Open in its menu: nothing there would work', away.rows.every((r: any) => r.toggle === null && !r.drag && r.menu.length === 1 && r.menu[0].command === 'show'));
  const cannot = await say('watch rule 3');
  check('a change says it cannot be done, and nothing breaks', !cannot.ok && cannot.code === 'not_available' && (await say('show rule 3')).ok);
  down = false;

  /* ---------------------------------------------------------------- the screen: filters, list, opened rule (panes@1) */

  await run('back');
  const desk: any = await run('screen', { width: 1440, height: 900 });
  check('a laptop gets three parts: filters, the list, no rule open yet', desk.ok && desk.kind === 'panes' && desk.layout.mode === 'columns' && desk.layout.side.shown && desk.layout.list.shown && !desk.layout.detail.shown && desk.list.rows.length > 12 && desk.rule === null, desk.message);
  await say('show rule 3');
  const beside: any = await run('screen', { width: 1440 });
  check('opening a rule puts it on the right and narrows the list, never covering it', beside.layout.detail.shown && beside.layout.list.shown && beside.rule?.rule?.number === 3 && 1440 - beside.layout.side.width - beside.layout.detail.width >= beside.limits.listMin);
  const wider = await say('make the filters wider');
  check('"make the filters wider" makes them one step wider', wider.ok && wider.command === 'rules.layout.wider' && wider.width === desk.layout.side.width + desk.limits.step, wider.message ?? wider.said);
  check('a drag let go sets a width, kept inside its limits', (await run('layout.resize', { part: 'detail', width: 99999 })).width === desk.limits.detail.max);
  check('the list cannot be sized: it takes what is left', (await run('layout.wider', { part: 'list' })).code === 'invalid');
  const folded = await say('fold the filters');
  check('"fold the filters" folds them away', folded.ok && !(await run('screen', { width: 1440 })).layout.side.shown);
  check('the shape is kept on axHub, so it stays that way', JSON.stringify((await db.keys('plugins/rules')).filter((k: string) => k.startsWith('tables/layout/'))) === JSON.stringify(['tables/layout/panes.json']));
  await loader.unload('rules'); await loader.load('rules');
  const again: any = await run('screen', { width: 1440 });
  check('after a restart the widths and folds are as he left them, and no rule is open', !again.layout.side.shown && again.layout.side.folded && again.layout.detail.width === null && again.rule === null && (await run('layout.unfold', { part: 'filters' })).ok, again.layout);
  const phone: any = await run('screen', { width: 390 });
  check('a phone gets the list full width, no filters beside it', phone.layout.mode === 'pages' && phone.layout.page === 'list' && phone.layout.list.shown && !phone.layout.side.shown);
  check('the filters come up in a sheet', (await say('show the filters')).ok && (await run('screen', { width: 390 })).layout.sheet);
  await run('show', { rule: 3 });
  const page: any = await run('screen', { width: 390 });
  check('a rule opens as its own page with a way back', page.layout.page === 'detail' && page.layout.back && !page.layout.list.shown && !page.layout.sheet && page.rule.rule.number === 3);
  check('"back to the rules" goes back to the list', (await say('back to the rules')).command === 'rules.back' && (await run('screen', { width: 390 })).layout.page === 'list');
  check('reset puts the first layout back', (await say('reset the rules layout')).ok && (await run('screen', { width: 1440 })).layout.side.width === desk.layout.side.width);
  await shell.run('amberx.open', { app: 'rules' });
  const screens: any = await appScreens(shell, (await shell.workspace()).windows);
  check('the host hands the open window its screen', screens.rules?.ok && screens.rules.kind === 'panes' && screens.rules.layout.mode === 'columns', screens.rules?.message);

  /* ---------------------------------------------------------------- every state: nothing found, the store away, a short window, a rule on its way */

  const nothingFound: any = await run('open', { search: 'zzzz-not-there', state: 'on' });
  check('nothing found is a state of its own: what happened, what to do, and the presses that are the way on', nothingFound.emptyState?.kind === 'nothing-found' && nothingFound.emptyState.title === 'Nothing found' && /No rule matches "zzzz-not-there" with these filters\. Take a filter off/.test(nothingFound.emptyState.text)
    && nothingFound.emptyState.actions.length === 2 && nothingFound.emptyState.actions.every((a: any) => a.command === 'open' && a.label) && Object.keys(nothingFound.emptyState.actions[0].args).length === 0 && nothingFound.emptyState.actions[0].primary === true
    && JSON.stringify(nothingFound.emptyState.actions[1].args) === JSON.stringify({ search: 'zzzz-not-there' }), nothingFound.emptyState);
  check('a search alone that finds nothing offers one way on: every rule', (await run('open', { search: 'zzzz-not-there' })).emptyState.actions.length === 1);
  const everyRule: any = await run(nothingFound.emptyState.actions[0].command, nothingFound.emptyState.actions[0].args);
  check('its first press shows every rule again, and a list with rows has no empty state', everyRule.ok && everyRule.shown === everyRule.total && everyRule.total > 0 && everyRule.emptyState === null && everyRule.empty === null);
  down = true;
  const awayOn: any = await run('open', { state: 'on' });
  check('with the store away the notice comes with the press that asks again, for the list as it is filtered', awayOn.readOnly === true && awayOn.retry?.command === 'open' && awayOn.retry.label === 'Try again' && awayOn.retry.args.state === 'on', awayOn.retry);
  down = false;
  const backAgain: any = await run(awayOn.retry.command, awayOn.retry.args);
  check('asked again once it is back: the store\'s list, and the notice and its press are gone', backAgain.source === 'store' && backAgain.readOnly === undefined && backAgain.notice === undefined && backAgain.retry === undefined && (await run('filter.clear')).ok);
  check('a short window says so (a phone held sideways), so the top line can scroll away with the rows', (await run('screen', { width: 915, height: 350 })).room === 'short' && (await run('screen', { width: 1440, height: 900 })).room === 'tall' && (await run('screen', { width: 1440 })).room === 'tall');
  const closedYet: any = await run('screen', { width: 1280 });
  await run('show', { rule: 3 });
  const openedNow: any = await run('screen', { width: 1280 });
  check('before a rule is opened the screen says how it will be laid out with one, so it can be drawn there while it is on its way and nothing moves', !closedYet.layout.detail.shown && closedYet.layoutOpen.detail.shown && closedYet.layoutOpen.detail.width > 0
    && closedYet.layoutOpen.detail.width === openedNow.layout.detail.width && closedYet.layoutOpen.side.width === openedNow.layout.side.width && closedYet.fitOpen === openedNow.fit && openedNow.layoutOpen.detail.width === openedNow.layout.detail.width, [closedYet.layoutOpen, openedNow.layout]);
  await run('back');
  const phoneThen: any = await run('screen', { width: 390 });
  check('on a phone that layout is the rule\'s own page', phoneThen.layout.page === 'list' && phoneThen.layoutOpen.mode === 'pages' && phoneThen.layoutOpen.page === 'detail' && phoneThen.fitOpen === 'narrow');

  /* ---------------------------------------------------------------- the opened rule */

  await run('filter.clear');
  await run('back');
  const wide = async (): Promise<any> => (await run('screen', { width: 1440 })).rule;
  const draftKeys = async (): Promise<string[]> => (await db.keys('plugins/rules')).filter((k: string) => k.startsWith('tables/drafts/'));
  const target: any = (await book.all()).rules.find((r: any) => r.owner === 'framework' && r.checks.length > 0 && r.order > 1)!;
  await book.report('ci', [{ rule: target.id, result: 'passed', build: 'p-11/s-1', check: target.checks[0], url: 'https://sandbox.amberxai.com/builds/p-11' }, { rule: target.id, result: 'broke', build: 'p-11/s-2', check: target.checks[0], note: 'a raw button', url: 'https://sandbox.amberxai.com/builds/p-11-2' }]);
  const o1: any = await run('show', { id: target.id });
  check('the opened rule has its parts in order: name, state and switch; what it says; why; a good and a bad example; how to fix it', o1.ok && o1.rule.title === target.title && o1.state.options.map((o: any) => o.id).join() === 'on,watch,off' && o1.state.options.find((o: any) => o.on).id === target.state && !!o1.state.does && o1.toggle?.command && o1.sections.map((x: any) => x.id).join() === 'text,why,good,bad,fix' && o1.sections[0].text === target.text, o1.sections);
  check('an example or a fix nobody wrote says so instead of showing nothing', o1.sections.filter((x: any) => x.id !== 'text').every((x: any) => x.text || x.empty) && o1.sections.find((x: any) => x.id === 'good').text === '' && /No good example/.test(o1.sections.find((x: any) => x.id === 'good').empty));
  check('its checks, each with how it did last and when', o1.checks.length === target.checks.length && o1.checks[0].id === target.checks[0] && o1.checks[0].last === 'broke' && o1.checks[0].lastLabel === 'Broke it' && o1.checks[0].build === 'p-11/s-2' && !!o1.checks[0].at && (o1.checks.length < 2 || o1.checks[1].lastLabel === 'No result yet'), o1.checks);
  check('the builds that passed or broke it, newest first, each with a link to its build', o1.timeline.items.length >= 2 && o1.timeline.items[0].result === 'broke' && o1.timeline.items[0].label === 'Broke it' && o1.timeline.items[0].url === 'https://sandbox.amberxai.com/builds/p-11-2' && o1.timeline.items[1].url === 'https://sandbox.amberxai.com/builds/p-11' && o1.timeline.broke >= 1 && /passed, .* broke it/.test(o1.timeline.words), o1.timeline);
  const wordsOnly: any = (await book.all()).rules.find((r: any) => r.kind === 'rule' && !r.checks.length)!;
  const o2: any = await run('show', { id: wordsOnly.id, keep: false });
  check('a rule with no check says what that means, and has no results to wait for', o2.checks.length === 0 && /Words only/.test(o2.checksNote) && o2.timeline.items.length === 0 && /No check reports/.test(o2.timeline.empty));
  check('who changed what and when: every version, newest first, in words', o1.changes.length === o1.versions.length && o1.changes[0].current && typeof o1.changes[0].words === 'string' && o1.changes[0].words.length > 0 && o1.changes[o1.changes.length - 1].v === 1);
  check('next and previous are there without going back to the list', o1.step.previous && o1.step.next && o1.step.previous.number === target.order - 1 && o1.step.next.number === target.order + 1 && o1.step.next.command === 'show');
  const nextOne = await say('next rule');
  check('"next rule" opens the one after, "previous rule" the one before', nextOne.ok && nextOne.command === 'rules.next' && nextOne.rule.number === target.order + 1 && (await say('previous rule')).rule.number === target.order);
  await run('open', { checked: 'checked' });
  const within: any = await wide();
  const shownIds: string[] = (await run('open', { checked: 'checked' })).rows.map((r: any) => r.id);
  check('with a filter on, next and previous go through the list as it is shown', within.step.of === shownIds.length && (within.step.next?.id ?? null) === (shownIds[shownIds.indexOf(target.id) + 1] ?? null) && /in this list/.test(within.step.words), within.step);
  await run('filter.clear');

  // editing in place
  const ed = await say(`edit rule ${target.order}`);
  const e0: any = await wide();
  check('"edit rule N" starts editing where the rule is shown, with nothing changed yet', ed.ok && ed.command === 'rules.edit' && e0.edit && !e0.edit.dirty && e0.edit.save.disabled && e0.edit.fields.text === target.text && e0.edit.reads === e0.reads);
  await run('edit.type', { good: 'A button made from the framework Button.', fix: 'Swap the raw control for the framework one.' });
  const e1: any = await wide();
  check('what is typed is kept and named, Save comes on, and a build still reads the same', e1.edit.dirty && JSON.stringify(e1.edit.changed) === JSON.stringify(['good', 'fix']) && !e1.edit.save.disabled && !!e1.edit.cancel.confirm && !e1.edit.readsChanged && e1.rule.good === '', e1.edit);
  await run('edit.type', { text: 'Every control is the framework one.' });
  const e2: any = await wide();
  check('what a build will read follows what is typed; the rule itself is not changed until Save', e2.edit.reads === `${target.title}: Every control is the framework one.` && e2.edit.readsChanged && e2.reads === `${target.title}: ${target.text}` && (await book.all()).rules.find((r: any) => r.id === target.id)!.text === target.text);
  check('changes that are not saved are kept on axHub, not in the page', JSON.stringify(await draftKeys()) === JSON.stringify([`tables/drafts/${target.id}.json`]));
  const leave = await say(`show rule ${target.order + 1}`);
  const e3: any = await wide();
  check('going to another rule with changes not saved is asked first, and nothing moves', leave.ok && leave.needsConfirm === true && leave.unsaved === target.id && /not saved/.test(leave.said) && e3.rule.id === target.id && e3.edit.leaving?.save && e3.edit.leaving.discard && e3.edit.leaving.stay);
  check('so are next, back to the list and closing', (await say('next rule')).needsConfirm === true && (await say('back to the rules')).needsConfirm === true && (await wide()).rule.id === target.id);
  check('"keep editing" stays', (await say('keep editing')).command === 'rules.edit.stay' && (await wide()).edit.leaving === null);
  await loader.unload('rules'); await loader.load('rules');
  const resumed = await say(`edit rule ${target.order}`);
  const e4: any = await wide();
  check('after a restart the changes that were not saved come back', resumed.ok && resumed.resumed === true && e4.edit.fields.text === 'Every control is the framework one.' && e4.edit.fields.good === 'A button made from the framework Button.' && e4.edit.dirty);
  await run('edit.type', { title: '   ' });
  const refused = await say('save the changes');
  check('a rule with no name is not saved, and says why', !refused.ok && /needs a name/.test(refused.message) && (await wide()).edit.problems.length === 1 && (await wide()).edit.save.disabled);
  await run('edit.type', { title: target.title });
  const spokenPart = await say("set the open rule's why to it keeps a swap honest");
  check('a part can be set by voice', spokenPart.ok && spokenPart.command === 'rules.edit.type' && (await wide()).edit.fields.why === 'It keeps a swap honest', spokenPart.message);
  await run('edit.type', { scope: 'ui' });
  check('what it applies to is picked in place: one off leaves the rest, none leaves everything', JSON.stringify((await wide()).edit.fields.appliesTo) !== JSON.stringify(target.appliesTo) && (await run('edit.type', { appliesTo: target.appliesTo })).ok && !(await wide()).edit.changed.includes('appliesTo'));
  const versionsBefore = (await book.versions(target.id)).length;
  const savedEdit = await say('save the changes');
  const afterSave: any = (await book.all()).rules.find((r: any) => r.id === target.id)!;
  const e5: any = await wide();
  check('"save the changes" saves them as one change', savedEdit.ok && savedEdit.command === 'rules.edit.save' && savedEdit.saved === true && JSON.stringify(savedEdit.changed) === JSON.stringify(['text', 'why', 'good', 'fix']) && afterSave.text === 'Every control is the framework one.' && afterSave.good === 'A button made from the framework Button.' && afterSave.fix === 'Swap the raw control for the framework one.' && (await book.versions(target.id)).length === versionsBefore + 1, savedEdit);
  check('saved, editing ends, the rule shows its new words and nothing is left waiting on axHub', e5.edit === null && e5.rule.good === afterSave.good && e5.sections.find((x: any) => x.id === 'fix').text === afterSave.fix && (await draftKeys()).length === 0 && /To fix it/.test((await run('show', { id: target.id })).said));
  check('the change is in who changed what, in words', /Brett changed what it says, why, good example and how to fix it/.test(e5.changes[0].words) && e5.changes[0].current && e5.changes[0].compare && e5.changes[1].restore?.confirm, e5.changes[0]);

  // two versions side by side
  const cmpOpen = await say('compare the versions');
  const c1: any = await wide();
  check('"compare the versions" puts the last two side by side, the differences marked word by word', cmpOpen.ok && cmpOpen.command === 'rules.compare' && c1.compare && c1.compare.a.v === versionsBefore && c1.compare.b.v === versionsBefore + 1 && c1.compare.b.current && c1.compare.fields.map((f: any) => f.field).join() === 'text,why,good,fix' && c1.compare.fields[0].parts.some((p: any) => p.t === 'gone') && c1.compare.fields[0].parts.some((p: any) => p.t === 'new') && c1.compare.fields[0].label === 'What it says', c1.compare?.fields);
  check('any two versions can be picked, the older one on the left', (await run('compare', { id: target.id, a: versionsBefore + 1, b: 1 })).ok && (await wide()).compare.a.v === 1 && (await wide()).compare.versions.length === versionsBefore + 1 && (await run('compare', { id: target.id, a: versionsBefore, b: versionsBefore + 1 })).ok);
  check('the older one can be restored from there, asked first', c1.compare.restore.length === 1 && c1.compare.restore[0].v === versionsBefore && c1.compare.restore[0].command === 'revert' && /Undo takes it back/.test(c1.compare.restore[0].confirm));
  const restoredV = await run('revert', c1.compare.restore[0].args);
  const backNow: any = (await book.all()).rules.find((r: any) => r.id === target.id)!;
  check('restoring puts the rule back as it was, and closes the comparison', restoredV.ok && backNow.text === target.text && backNow.good === '' && backNow.fix === '' && (await wide()).compare === null && (await wide()).changes[0].action === 'reverted');
  await say('compare the versions');
  check('"close the comparison" closes it', (await say('close the comparison')).command === 'rules.compare.close' && (await wide()).compare === null);

  // discard, and save and go on
  await say('edit the rule');
  await run('edit.type', { bad: 'A hand-made button.' });
  const dis = await say('discard the changes');
  check('"discard the changes" asks before anything is lost', dis.ok && dis.needsConfirm === true && (await wide()).edit.dirty);
  const yesOpen = await say('yes discard the changes');
  check('"yes discard the changes" discards them: nothing saved, nothing left on axHub', yesOpen.ok && JSON.stringify(yesOpen.discarded) === JSON.stringify(['bad']) && (await wide()).edit === null && (await draftKeys()).length === 0 && (await book.all()).rules.find((r: any) => r.id === target.id)!.bad === '');
  await say('edit the rule');
  await run('edit.type', { bad: 'A hand-made button.' });
  await say('next rule');
  const wentOpen = await run('edit.save');
  check('asked on the way to another rule, Save saves and goes on', wentOpen.ok && wentOpen.saved === true && wentOpen.rule.number === target.order + 1 && (await wide()).rule.number === target.order + 1 && (await wide()).edit === null && (await book.all()).rules.find((r: any) => r.id === target.id)!.bad === 'A hand-made button.');
  await say('undo the rule change');
  check('undo takes a saved edit back whole', (await book.all()).rules.find((r: any) => r.id === target.id)!.bad === '');
  await say('previous rule');
  await say('edit the rule');
  check('editing with nothing changed never asks: going on just ends it', (await say('next rule')).rule.number === target.order + 1 && (await wide()).edit === null);

  // the store away: read, never changed
  await run('show', { id: target.id });
  down = true;
  const ro: any = await run('show', { id: target.id });
  const noEdit = await say('edit the rule');
  down = false;
  check('with the rules store away the rule can be read and nothing can be changed', ro.ok && ro.readOnly === true && ro.toggle === null && ro.canEdit === false && ro.state.options.every((o: any) => o.disabled) && /cannot be reached/.test(ro.notice) && !noEdit.ok && /cannot be reached/.test(noEdit.message), noEdit);
  await run('back');

  /* ---------------------------------------------------------------- adding a rule: the form, the warnings, voice, import and export */

  {
  await run('filter.clear');
  await run('back');
  const before = (await book.all()).rules.length;
  const formScreen = async (width = 1440): Promise<any> => run('screen', { width });
  check('the list has the press that starts a new rule', (await run('open')).add?.command === 'new' && (await run('open')).add.label === 'New rule');
  const n0 = await say('new rule');
  check('"new rule" opens the form and saves nothing', n0.ok && n0.command === 'rules.new' && n0.adding === true && n0.resumed === false && (await book.all()).rules.length === before, n0);
  const s0 = await formScreen();
  check('the form sits where an opened rule would be: beside the list on a computer', s0.adding && s0.rule === null && s0.layout.detail.shown && s0.layout.list.shown && s0.parts.detail.label === 'New rule', s0.layout);
  check('on a phone it is its own page with a way back', (await formScreen(390)).layout.page === 'detail' && (await formScreen(390)).adding !== null);
  check('one short form: name, what it says, why, what it applies to, the state it starts in', s0.adding.parts.map((x: any) => x.id).join() === 'title,text,why' && s0.adding.scopes.map((x: any) => x.id).join() === 'all,ui,app,plugin,server,data' && s0.adding.states.map((x: any) => x.id).join() === 'on,watch,off', s0.adding.parts);
  check('it starts as its setting says (Watch), applies to everything, and says the rest comes after', s0.adding.states.find((x: any) => x.on).id === 'watch' && s0.adding.scopes.find((x: any) => x.on).id === 'all' && /added after/.test(s0.adding.later) && /Watch/.test(s0.adding.readsNote));
  check('empty, it cannot be saved, and says so without shouting', s0.adding.save.disabled === true && s0.adding.words === 'Nothing typed yet.' && s0.adding.cancel.label === 'Close' && s0.adding.cancel.confirm === undefined && !(await run('save')).ok);
  const t1 = await run('new.type', { title: 'Every app has a navigation menu' });
  check('what is typed is kept, and what is still missing is said', t1.ok && t1.fields.title === 'Every app has a navigation menu' && t1.problems.join() === 'A rule needs what it says.' && (await book.all()).rules.length === before, t1);
  const t2 = await run('new.type', { text: 'Every app always gets a navigation menu.', why: 'So nobody gets lost.' });
  const s1 = (await formScreen()).adding;
  check('what a build will read follows what is typed', t2.reads === 'Every app has a navigation menu: Every app always gets a navigation menu.' && s1.reads === t2.reads && s1.save.disabled === false);
  const navRule = (await book.all()).rules.find((r: any) => /^No navigation menu/.test(r.title))!;
  const opp = s1.warnings.find((w: any) => w.kind === 'opposite');
  check('while he types it warns about a rule that says the opposite, with what that rule says and the press that opens it', opp && opp.rule === navRule.id && opp.words === `It says the opposite of rule ${navRule.order}, ${navRule.title}.` && /^That rule says: /.test(opp.detail) && opp.link.command === 'show' && opp.link.args.id === navRule.id && t2.warnings.length === s1.warnings.length, s1.warnings);
  check('a warning does not stop a save: it says so', s1.save.disabled === false && /It can still be saved/.test(s1.words));
  const scoped = await run('new.type', { scope: 'ui' });
  const scoped2 = await run('new.type', { scope: 'plugin' });
  check('what it applies to is picked one press at a time; everything stands alone', JSON.stringify(scoped.fields.appliesTo) === '["ui"]' && JSON.stringify(scoped2.fields.appliesTo) === '["ui","plugin"]' && JSON.stringify((await run('new.type', { scope: 'all' })).fields.appliesTo) === '["all"]' && (await run('new.type', { scope: 'nonsense' })).fields.appliesTo.join() === 'all');
  check('the state it starts in is one press', (await run('new.type', { state: 'on' })).fields.state === 'on' && /starts On/.test((await formScreen()).adding.readsNote) && (await run('new.type', { state: 'watch' })).fields.state === 'watch');
  check('what is typed is kept on axHub, not in the page', (await draftKeys()).join() === 'tables/drafts/0new.json' && (await run('open')).add.label === 'New rule (not saved)');

  // a rule that says the same; a parked plan that goes against it, with its link
  await run('new.type', { title: navRule.title, text: navRule.text });
  const same = (await formScreen()).adding.warnings.find((w: any) => w.kind === 'same');
  check('it warns about a rule that says the same', same && same.rule === navRule.id && same.words.startsWith('It says the same as rule') && same.link.args.id === navRule.id, (await formScreen()).adding.warnings);
  await book.tellPlans('build studio', [{ id: 'p-old', title: 'Fix the Rules tab in the old console', text: 'This build changes the old console code: it fixes and redeploys the old console container so the tab loads.', url: 'https://devconsole.amberxai.com/plans/p-old' }]);
  await run('new.type', { title: 'The old console is frozen', text: 'No build changes the old console code. No build redeploys the old console container.' });
  const planWarn = (await formScreen()).adding.warnings.find((w: any) => w.kind === 'plan');
  check('and about a parked plan that goes against it, with the link to that plan', planWarn && planWarn.plan === 'p-old' && /goes against it/.test(planWarn.words) && /^The plan says: /.test(planWarn.detail) && planWarn.link.url === 'https://devconsole.amberxai.com/plans/p-old', (await formScreen()).adding.warnings);
  await book.tellPlans('build studio', []);

  // leaving, a restart, and coming back: nothing typed is lost
  await run('new.type', { title: 'Lists say how many', text: 'Every list says how many items it shows.', why: '' });
  const toRule = await run('show', { id: navRule.id });
  check('a warning\'s link opens that rule in the form\'s place; the form is kept', toRule.ok && (await formScreen()).adding === null && (await formScreen()).rule.rule.id === navRule.id && (await run('open')).add.waiting === true);
  await run('back');
  await loader.unload('rules'); await loader.load('rules');
  const again0 = await say('new rule');
  check('after a restart "new rule" brings back what was typed', again0.ok && again0.resumed === true && again0.fields.title === 'Lists say how many' && /is back: Lists say how many/.test(again0.said) && (await formScreen()).adding.fields.text === 'Every list says how many items it shows.', again0.said);
  const backed = await run('back');
  check('closing the form keeps it, and says so', /The new rule is kept/.test(backed.said) && (await formScreen()).adding === null && (await draftKeys()).length === 1);
  await run('new');
  const kept = (await formScreen()).adding;
  check('typed, the press that drops it asks first (press again)', kept.cancel.label === 'Discard' && /Discard the new rule\?/.test(kept.cancel.confirm));
  const savedForm = await run('save');
  const afterSave = await formScreen();
  check('Save saves it as typed, last in the list, with Undo; the saved rule opens in the form\'s place and nothing is left on axHub', savedForm.ok && savedForm.rule.title === 'Lists say how many' && savedForm.rule.state === 'watch' && savedForm.undo?.command === 'undo' && (await book.all()).rules.length === before + 1
    && afterSave.adding === null && afterSave.rule?.rule.id === savedForm.added && (await draftKeys()).length === 0 && (await run('open')).add.label === 'New rule', savedForm.said);
  check('undo takes the new rule back', (await say('undo the rule change')).ok && (await book.all()).rules.length === before);
  await run('back');

  // by voice: the same form, filled in from what is said, read back before it is saved
  const v1 = await say('new rule lists say how many it says every list says how many items it shows');
  const v1s = await formScreen();
  check('a spoken rule fills the same form in and is read back; nothing is saved yet', v1.ok && v1.needsConfirm === true && v1s.adding.fields.title === 'Lists say how many' && v1s.adding.fields.text === 'Every list says how many items it shows.' && v1s.adding.spoken === true && /^New rule: Lists say how many\. It says: /.test(v1.said) && (await book.all()).rules.length === before, v1.said);
  const v2 = await say('set the new rule\'s why to nobody should have to count');
  check('"set the new rule\'s why to …" fills that part in and reads the whole rule back', v2.ok && v2.command === 'rules.new.type' && v2.fields.why === 'Nobody should have to count.' && / Why: Nobody should have to count\. It applies to everything and starts on Watch\./.test(v2.said), v2.said ?? v2.message);
  const v3 = await say('set the new rule\'s applies to screens and plugins');
  const v4 = await say('set the new rule\'s state to on');
  check('what it applies to and the state it starts in are said the same way', v3.ok && v3.fields.appliesTo.join() === 'ui,plugin' && v4.ok && v4.fields.state === 'on' && /applies to screens, plugins and starts on\./.test(v4.said), `${v3.said ?? v3.message} | ${v4.said ?? v4.message}`);
  check('a part that is not one is refused with the parts there are', (await say('set the new rule\'s colour to blue')).code === 'invalid');
  const other = await say('new rule windows keep their size it says every window keeps its size');
  check('a second spoken rule never writes over the one being written', !other.ok && other.code === 'invalid' && /already being written \("Lists say how many"\)/.test(other.message), other.message);
  const v5 = await say('save the rule');
  check('"save the rule" saves what was read back', v5.ok && v5.rule.title === 'Lists say how many' && v5.rule.state === 'on' && v5.rule.applies === 'screens, plugins' && (await book.all()).rules.find((r: any) => r.id === v5.added)!.why === 'Nobody should have to count.', v5.said);
  await say('undo the rule change');
  await run('back');

  // going to the form with changes to a rule that are not saved is asked first
  await run('show', { id: navRule.id });
  await say('edit the rule');
  await run('edit.type', { why: 'Half typed.' });
  const heldNew = await say('new rule');
  check('the form never takes the place of a rule with changes that are not saved without asking', heldNew.needsConfirm === true && heldNew.unsaved === navRule.id && (await formScreen()).adding === null);
  const wentNew = await run('edit.cancel', { confirm: true });
  check('discarded, the form opens', wentNew.ok && wentNew.adding === true && (await formScreen()).adding !== null, wentNew);
  check('"discard the rule" with nothing typed just closes it', (await say('discard the rule')).ok && (await formScreen()).adding === null && (await formScreen()).layout.detail.shown === false);

  // import and export are with the form: a file is looked at first
  const exp = await run('export');
  check('export answers the file, its name and how many rules it holds', exp.ok && exp.count === exp.file.rules.length && /^rules-\d{4}-\d\d-\d\d\.json$/.test(exp.name));
  const viaVoice = await say('import the rules');
  check('"import the rules" by voice puts the place to pick a file on the screen', viaVoice.ok && viaVoice.pick === true && /Pick the rules file/.test(viaVoice.said) && (await formScreen()).adding.file.import.command === 'import' && (await formScreen()).adding.importing === null, viaVoice.said ?? viaVoice.message);
  const file2 = JSON.parse(JSON.stringify(exp.file));
  file2.rules[0].why = 'A new why from a file.';
  file2.rules[1].title = `${file2.rules[1].title} (from a file)`;
  file2.rules.push({ id: 'picked-on-the-page', owner: 'framework', title: 'Brought in from a file', text: 'This rule came in from a file.', state: 'watch' });
  const looked = await run('import', { file: file2, name: 'rules-test.json', show: true });
  const lookScreen = (await formScreen()).adding.importing;
  check('a picked file is looked at first: what it would add and change, on the screen, and nothing has changed', looked.ok && looked.applied === false && lookScreen && lookScreen.name === 'rules-test.json' && lookScreen.add.length === 1 && lookScreen.add[0].title === 'Brought in from a file' && lookScreen.change.length === 2
    && lookScreen.change[0].fields[0].label === 'Why' && lookScreen.change[0].fields[0].b === 'A new why from a file.' && lookScreen.change[0].link.command === 'show' && lookScreen.same === exp.count - 2 && /would add 1 new rule and change 2 rules/.test(lookScreen.words) && /nothing has changed yet/.test(lookScreen.words)
    && lookScreen.apply.label === 'Bring in 3 rules' && !lookScreen.apply.disabled && (await book.all()).rules.length === before && (await formScreen()).parts.detail.label === 'Import rules', lookScreen);
  const cancelled = await say('cancel the import');
  check('"cancel the import" drops the file: nothing was brought in', cancelled.ok && cancelled.changed === true && (await formScreen()).adding.importing === null && (await book.all()).rules.length === before && !(await say('bring the rules in')).ok);
  await run('import', { file: { rules: 1 }, name: 'not-rules.json', show: true });
  const badLook = (await formScreen()).adding.importing;
  check('a file that is not a rules file says why, and cannot be brought in', badLook.problems.length === 1 && badLook.apply.disabled === true && badLook.cancel.label === 'Close' && /cannot be brought in/.test(badLook.words) && !(await run('import.apply')).ok);
  await run('import.cancel');
  await run('import', { file: exp.file, name: 'same.json', show: true });
  check('a file that changes nothing says so', /nothing would change/.test((await formScreen()).adding.importing.words) && (await formScreen()).adding.importing.apply.disabled === true);
  await run('import', { file: file2, name: 'rules-test.json', show: true });
  const applied = await say('bring the rules in');
  check('"bring the rules in" brings them in, says what changed, and comes with Undo', applied.ok && applied.command === 'rules.import.apply' && applied.applied === true && applied.undo?.command === 'undo' && /Imported: 1 new rule, 2 rules changed/.test(applied.said) && (await book.all()).rules.some((r: any) => r.id === 'picked-on-the-page')
    && (await book.all()).rules.find((r: any) => r.id === file2.rules[0].id)!.why === 'A new why from a file.' && (await formScreen()).adding.importing === null && /^Undo: the import of 3 rules$/.test((await run('open')).undo.label), applied.said ?? applied.message);
  const unImport = await say('undo the rule change');
  check('one undo takes the whole import back', unImport.ok && unImport.undone.rules.length === 3 && /Took back the import: 3 rules/.test(unImport.said) && (await book.all()).rules.length === before && !(await book.all()).rules.some((r: any) => r.id === 'picked-on-the-page')
    && (await book.all()).rules.find((r: any) => r.id === file2.rules[0].id)!.why === exp.file.rules[0].why, unImport.said);
  await say('discard the rule').catch(() => undefined);
  await run('back');

  // the store away: nothing can be added
  down = true;
  const roList = await run('open');
  const noNew = await say('new rule');
  down = false;
  check('with the rules store away the list has no New rule press and the form says why it cannot open', roList.add === null && !noNew.ok && /cannot be reached/.test(noNew.message), noNew.message);
  }

  /* ---------------------------------------------------------------- only axHub; uninstalling leaves nothing */

  const owners = [...new Set(sent.filter(Boolean))].sort();
  check('everything is kept on axHub, under the framework\'s owner and the plugin\'s own, nowhere else', JSON.stringify(owners) === JSON.stringify([RULES_OWNER, 'plugins/amberx-shell', 'plugins/rules'].sort()) || JSON.stringify(owners) === JSON.stringify([RULES_OWNER, 'plugins/rules']), owners);
  const pluginKeys: string[] = await db.keys('plugins/rules');
  check('the plugin\'s own rows are its saved views and its screen\'s shape, nothing else', JSON.stringify([...pluginKeys].sort()) === JSON.stringify(['tables/layout/panes.json', 'tables/views/screens.json']), pluginKeys);
  const rulesBefore = (await book.all()).rules.length;
  const un = await loader.uninstall('rules');
  const left = await loader.leftovers('rules');
  check('uninstalling removes its commands, its tile, its window and everything it saved', un.ok && left.clean && !shell.commands('rules').length && !(await shell.desktop()).tiles.some((t) => t.id === 'rules') && !(await shell.workspace()).windows.some((w) => w.app === 'rules') && !(await db.keys('plugins/rules')).length, left);
  check('nothing answers to its words any more', shell.match('which rules have no check') === null && !(await shell.run('rules.open', {})).ok);
  check('the rules themselves stay in force: they are the framework\'s, not the plugin\'s', (await book.all()).rules.length === rulesBefore && (await shell.run('amberx.rules.list', {})).ok);

  /* ---------------------------------------------------------------- a host without the rules store */

  const bare = createAmberxShell({ db: createAmberxDb({ sql: standInWalls(standInData()) }) });
  const bareLoader = createPluginLoader({ shell: bare, source: pluginSource(folders) });
  check('on a host without the rules store it still loads', (await bareLoader.load('rules')).ok);
  const answers = await Promise.all(['open', 'summary', 'unchecked', 'undo', 'warnings', 'proposals', 'export'].map((c) => bare.run(`rules.${c}`, {})));
  check('and every command answers that the rules are not available, breaking nothing', answers.every((r: any) => !r.ok && r.code === 'not_available' && /not available on this host/.test(r.message)), answers.map((r: any) => r.message));
  check('its saved views still work there', (await bare.run('rules.views', {})).ok);
  await bare.run('amberx.open', { app: 'rules' });
  const bareScreens: any = await appScreens(bare, (await bare.workspace()).windows);
  check('its window says the screen could not be shown, and why (the code goes with it, so the page can say what to do next)', bareScreens.rules?.ok === false && bareScreens.rules.failed === true && bareScreens.rules.code === 'not_available' && /not available/.test(bareScreens.rules.message), bareScreens.rules);

  /* ---------------------------------------------------------------- no rules at all */

  {
    const emptyDb = createAmberxDb({ sql: standInWalls(standInData()) });
    const emptyStore = createRulesStore({ db: emptyDb, defaults: rulesDefaults(doc).slice(0, 1), cacheMs: 0 });
    const emptyBook = createRulesBook({ db: emptyDb, store: emptyStore });
    await emptyStore.seed();
    for (const r of (await emptyBook.all()).rules) await emptyBook.remove(who, r.id);
    const emptyShell = createAmberxShell({ db: emptyDb });
    emptyShell.extend(rulesCommands({ book: emptyBook, by: () => who }));
    await createPluginLoader({ shell: emptyShell, source: pluginSource(folders) }).load('rules');
    const noRules: any = await emptyShell.run('rules.open', {});
    check('with no rule at all the list says so, what a rule is, and offers the one way on: New rule', noRules.ok && noRules.total === 0 && noRules.emptyState?.kind === 'none' && noRules.emptyState.title === 'No rules yet' && noRules.emptyState.actions.length === 1
      && noRules.emptyState.actions[0].command === 'new' && noRules.emptyState.actions[0].primary === true && noRules.add?.command === 'new', noRules.emptyState);
    check('and the top line says what that means instead of repeating the word', noRules.top.status === 'none' && noRules.top.word === 'No rules yet' && !/no rules yet/i.test(noRules.top.line) && /^There are no rules yet\./.test((await emptyShell.run('rules.summary', {}) as any).said), noRules.top);
    const first: any = await emptyShell.run(`rules.${noRules.emptyState.actions[0].command}`, noRules.emptyState.actions[0].args);
    check('that press opens the New rule form', first.ok && (await emptyShell.run('rules.screen', { width: 1280 }) as any).adding !== null, first.message);
  }

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `rules plugin: ${passed} checks passed`);
  if (failed) proc.exit(1);
}

void main();
