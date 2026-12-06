import type { AxfWebLibrary } from '@console/axf/react/library';
import type { SettingSpec } from '@console/axf/core';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import { flashWhenReady, setPriorityHost, type PriorityHost } from '@console/axf/react';
import { pluginApi } from '@console/plugins';
import * as consoleApi from '@console/api';
import { addLoadedSource } from '@console/control/search';
import { AccountsPanel, ApprovalsPanel, FOLDER, GroupsPanel, OrchestratorPage, RulesPanel, SETTINGS_TABS, TABS, WatchdogStatusPanel, openTab } from './ui';
import { FIX_MERGE_LAYOUTS, FIX_PR_LAYOUTS, StatusTable, fixMergeLayout, fixPrAnchor, fixPrLayout, setFixMergeLayout, setFixPrLayout } from './StatusTable';
import type { FixLink } from './status-table-core.mjs';
import { MERGE_QUEUE, ensureViews, statusLabel, type TableRow } from './status-table-core.mjs';
import { focusBuild } from './focus';
import { mergeTogether, mergeTogetherLine } from './mergeTogether';
import { waitingToMerge } from './pipeline-view-core.mjs';
import { FILL_HEAD, fillApi, fillSummary, parseDepsArg, parseSettingsArg } from './fill';
import { PAGE_MAX, addPage, pageOf, pageQuery, type Paged } from './paging';
import { FILL_ANCHOR, FillSettingsPanel } from './Settings';
import { SLOTS_ANCHOR } from './SlotsStrip';
import { stepsAnchor } from './StepDeps';
import { showAttempts } from './attempts';
import { STORE_PROFILES_ANCHOR, STORE_SWITCH_PHRASE, StoreProfilesPanel, StoreProfilesSlot, parseStoreSwitch, storeProfilesApi } from './StoreProfiles';
import { BUILD_ACTIONS, type BuildAction } from '@console/axf/core/build-pipeline.mjs';
import { registerWatchdogActions } from './watchdogActions';
import { WatchdogPanel, registerWatchdogTargets } from './WatchdogPanel';
import { LanderStallPanel, registerLanderStallTargets } from './LanderStallPanel';
import { LAYOUTS as LPRS_LAYOUTS, LAYOUT_KEY as LPRS_LAYOUT_KEY, LAYOUT_LABEL as LPRS_LAYOUT_LABEL, LandingPrsPanel, registerLandingPrsTargets } from './LandingPrsPanel';
import { LimitsPanel } from './limits';
import { ES_VIEW, ExpectedStatePage, registerExpectedState } from './ExpectedState';
import { WatchdogsPanel, loadWatchdogs, passLine, registerWatchdogs, runWatchdogs, statusLine } from './Watchdogs';
import landerControl from '../control-settings.json';
import { PIPELINE_VIEW, PipelinePage, registerPipeline } from './pipeline/PipelineView';
import { MAP_DESIGNS, MAP_DESIGN_KEY, MAP_DESIGN_LABEL } from './pipeline/MapView';

const ACTION_LABEL: Record<BuildAction, string> = { unqueue: 'Back to Pending', hold: 'Hold (stays in the Queue)', release: 'Release from hold', archive: 'Move to the Archive', unarchive: 'Bring back from the Archive', delete: 'Delete (kept in Deleted)', restore: 'Restore' };
const ACTION_ICON: Record<BuildAction, string> = { unqueue: 'arrow-left', hold: 'pause', release: 'play', archive: 'package', unarchive: 'undo', delete: 'trash', restore: 'undo' };

/*
 * Pipeline 2.0 (Nov 19 2026): the page is ONE table driven by status (StatusTable.tsx), no tabs. Actions (console API,
 * MCP console actions, voice): build-orchestrator.open[:<build | status | old tab id>] (a build: its row, filters
 * cleared; a status or an old tab name: that filter), build-orchestrator.merge-queue (the read-only merge queue view),
 * build-orchestrator.start:<build>. Search: every build with its status. Context menu: Open, Retry on a failed build,
 * Hold / Archive / Delete. Accounts, Watchdog, Groups, Approvals and Rules are Settings → Plugins → Build orchestrator.
 * Build watchdog (build-watchdogs@1, one panel for every watch: Watchdogs.tsx): watchdogs.status / watchdogs.run[:<watch>[:<build>]] /
 * watchdogs.scan / watchdogs.set:<key>:<value> / watchdogs.open[:caught|watches|settings]; the older watchdog.status and watchdog.run[:<build>] still work;
 * Fill every slot (Nov 13 2026): build-orchestrator.pipeline-fill-status[:<build>] (opens the Slots strip and says what
 * runs where), .pipeline-fill-run (one dispatcher round now), .pipeline-step-deps:<build>/<step>/<s1,s2|none|sequential>
 * and .pipeline-fill-settings:<fillSlots=on|off,maxParallelPerBuild=N,autoQueuePending=on|off>: the same names and REST
 * routes as the MCP plugin commands and `pipeline.mjs fill status|run|deps|set` (web/fill.ts).
 * deep link build-orchestrator.focus:watchdog (console_open "build-orchestrator" focus "watchdog", console_show
 * "build-orchestrator/watchdog"), with ?build=<id> for one build's row and fixes.
 * build-orchestrator.focus:<tab|build> (Nov 11 2026, console-commands-reliable): what a console command's `focus` runs
 * ("build-orchestrator pending", console_show "build:<id>"): a tab by id or label opens; a build opens its tab with its
 * row scrolled into view, expanded and highlighted. open / tab / focus only navigate (effect navigate), so Follow Amber's
 * navigate-only grant may run them.
 * Build actions (Brett, Nov 10 2026: hold, archive, delete, deleted builds kept forever): build-orchestrator.<unqueue|hold|
 * release|archive|unarchive|delete|restore>:<build>[,<build>…] → POST pipeline/action (the same call as the cards, the
 * bulk toolbar, the MCP command pipeline-build-action and `pipeline.mjs <action> <id…>`).
 */
const pipeApi = pluginApi(FOLDER, 'Build orchestrator', { unavailable: 'The build orchestrator is switched off or its server part is not running.' });
// search and the context menu read the same rows as the table (GET /table: the builds store, landed ones included),
// one page of them: the builds the table leads with. Never every build (Brett, Nov 25 2026: no whole-set reads).
type RowsRes = Paged & { ok: boolean; rows?: TableRow[] };
let rows: TableRow[] = []; let rowsTotal = 0; let loadedAt = 0;
const readRows = async (offset: number, status = '') => {
  const q = { status, limit: PAGE_MAX, offset };
  const r = await pipeApi.call<RowsRes>(pageQuery('table', q, { landed: 1 }));
  return pageOf(r, ensureViews(r.rows), q);
};
async function loadRows(force = false): Promise<TableRow[]> {
  if (!force && Date.now() - loadedAt < 30_000) return rows;
  const p = await readRows(0);
  rows = p.rows; rowsTotal = p.total; loadedAt = Date.now();
  return rows;
}
/** How many pages a look-up of one build reads before it gives up (the table itself reads on from there). */
const FIND_PAGES = 5;
/** Is this build in the builds store? true / false, or null when it was not found in the pages read and more remain. */
async function hasBuild(id: string): Promise<boolean | null> {
  if ((await loadRows(true)).some((x) => x.id === id)) return true;
  let offset = rows.length;
  for (let i = 1; i < FIND_PAGES && offset < rowsTotal; i += 1) {
    const p = await readRows(offset);
    if (p.rows.some((x) => x.id === id)) return true;
    if (!p.rows.length) break;
    offset += p.rows.length;
  }
  return offset >= rowsTotal ? false : null;
}
/** The builds waiting in the merge line, asked for by status (every page of that short list). */
async function mergeLineRows(): Promise<TableRow[]> {
  const status = ['build-complete', ...MERGE_QUEUE].join(',');
  let out: TableRow[] = [];
  for (let i = 0; i < FIND_PAGES; i += 1) {
    const p = await readRows(out.length, status);
    out = addPage(out, p.rows);
    if (!p.rows.length || out.length >= p.total) break;
  }
  return waitingToMerge(out);
}
/** A build's state as the table shows it (the store's pipeline view; older rows: the status label). */
const label = (r: TableRow) => r.view?.label || statusLabel(r.status, r.attempt);
const numbered = (r: TableRow) => (r.number ? `${r.number} · ` : '');

// the tags on every build screen read through this plugin; with it removed they simply draw nothing
const priorityApi = pluginApi(FOLDER, 'Build priority', { unavailable: 'The build orchestrator is switched off or its server part is not running.' });
setPriorityHost({
  load: async () => (await priorityApi.call<{ map: Awaited<ReturnType<PriorityHost['load']>> }>('priority')).map,
  waiting: (build) => priorityApi.call(`priority/${encodeURIComponent(build)}`),
  set: async (builds, priority) => { await priorityApi.post('priority', { builds, priority }); },
});

/** One "open it there" row per lander setting (control-settings.json: the same list console-control indexes). */
const LANDER_LINKS: SettingSpec[] = (landerControl.settings as { key: string; label: string; description?: string }[]).map((x) => ({
  key: `build-orchestrator.open.${x.key}`, label: x.label, kind: 'action' as const, icon: 'chevron-right', target: 'pipeline.show:services:service.lander',
  description: `${x.label}. ${x.description ?? ''} Lander card, Pipeline screen (Services).`.trim(),
}));

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.build-orchestrator',
  label: 'Build orchestrator',
  version: '0.5.0',
  appMenu,
  register(rt) {
    /** An old tab or a status by id or label ("pending", "Merge queue", "running-ci"), or ''. */
    const tabOf = (s: string) => { const low = s.trim().toLowerCase(); return TABS.find((t) => t.id === low || t.label.toLowerCase() === low)?.id ?? low.replace(/\s+/g, '-'); };
    /** Pipeline 2.0 has no tabs: the old non-build tabs are Settings → Plugins → Build orchestrator panels. */
    const settingsTab = (s: string) => (SETTINGS_TABS as readonly string[]).includes(s.trim().toLowerCase()) || /^groups?(:|$)/.test(s.trim().toLowerCase());
    const open = async (arg = '') => {
      rt.navigate('build-orchestrator');
      let id = '';
      try { id = decodeURIComponent(arg).trim(); } catch { id = arg.trim(); }
      id = id.replace(/^#?\/?build-orchestrator\/?/, '');
      if (!id) return;
      // fill every slot deep links: build-orchestrator/pipeline/slots and build-orchestrator/<build>/steps
      if (/^(pipeline\/)?slots$/i.test(id)) { openTab('active'); flashWhenReady(() => document.getElementById(SLOTS_ANCHOR), 5000); return; }
      // a build's fix PRs (fix-pr@1): build-orchestrator/<build>/fix-pr[:<n>], the address row:<build>/fix-pr:<n>
      const fx = /^(?:row:)?(.+?)\/(?:fix-prs?(?::(\d+))?|step:fix-pr-(\d+))$/i.exec(id);
      if (fx?.[1]) { void showFixPr(fx[1], Number(fx[2] ?? fx[3]) || 0); return; }
      const steps = /^(.+?)\/steps$/i.exec(id);
      if (steps?.[1]) { await open(encodeURIComponent(steps[1])); flashWhenReady(() => document.getElementById(stepsAnchor(steps[1] ?? '')), 8000); return; }
      // the Watchdog tab (deep link build-orchestrator/watchdog, optionally ?build=<id>: that build's row and its fixes)
      const wd = /^watchdog(?:(?:\?build=|\/|:)([a-z0-9][a-z0-9._-]{0,79}))?$/i.exec(id);
      if (wd) { consoleApi.writeLocal('orch-watchdog-build', wd[1] ?? ''); rt.dispatch('settings.open:build-orchestrator'); return; }
      if (settingsTab(id)) { rt.dispatch('settings.open:build-orchestrator'); return; }
      if (tabOf(id) === 'merge-queue') { rt.navigate('merge-queue'); return; }
      if (openTab(tabOf(id))) return;
      // the build: the table clears filters that hide it, then its row scrolls into view, expands and stays highlighted
      focusBuild(id);
      try { if ((await hasBuild(id)) === false) rt.toast(`No build "${id}" in the builds store.`, 'warning'); }
      catch { /* the table shows its own error */ }
    };
    /**
     * A build's fix PRs (fix-pr@1: red CI is fixed by its own PR off main): its row comes forward and expands, the
     * attempt asked for (else the newest) is highlighted, and the answer of GET fix-prs/<build> is said in one line.
     * The same record as MCP build-orchestrator_fix-prs, `orchestrator.mjs fix-prs <id>` and the voice action build.fixPrs.
     */
    type FixPrs = { ok: boolean; error?: string; build: string; title: string; state: string; label: string; count: number; needsLook: boolean; original: string; fixFor: { build: string; attempt: number } | null; fixPrs: FixLink[]; chain: FixLink[] };
    const fixPrsLine = (r: FixPrs) => (r.fixFor ? `${r.build} is fix attempt ${r.fixFor.attempt} for ${r.fixFor.build}.`
      : r.count ? `${r.title}: ${r.label}${r.needsLook ? '. The fix PRs before it were red; the chain goes on by itself' : ''}.`
        : `${r.title} has no fix PR: its CI has not been red.`);
    const showFixPr = (build: string, n = 0) => {
      const id = decodeURIComponent(build).trim();
      if (!id) { rt.toast('Name a build: build-orchestrator.fix-prs:<build>[/<attempt>]', 'warning'); return Promise.resolve(null); }
      rt.navigate('build-orchestrator'); focusBuild(id);
      return pipeApi.call<FixPrs>(`fix-prs/${encodeURIComponent(id)}`).then((r) => {
        if (!r.ok) throw new Error(r.error ?? `no build "${id}"`);
        const at = n || r.fixPrs[r.fixPrs.length - 1]?.attempt || 0;
        if (at) flashWhenReady(() => document.getElementById(fixPrAnchor(r.build, at)), 8000);
        rt.toast(fixPrsLine(r), r.needsLook ? 'warning' : 'info', 'Build orchestrator');
        return r;
      }).catch((e: Error) => { rt.toast(e.message, 'danger', 'Build orchestrator'); return null; });
    };
    const fixArg = (arg = '') => { const m = /^(?:row:)?(.+?)(?:[/|](?:fix-pr:|step:fix-pr-)?(\d+))?$/.exec(decodeURIComponent(arg).trim()); return { build: m?.[1] ?? '', n: Number(m?.[2]) || 0 }; };
    rt.actions.register('build-orchestrator.fix-prs', ([arg]) => { const a = fixArg(arg ?? ''); return showFixPr(a.build, a.n); }, { label: "Build orchestrator: a build's fix PRs (<build>[/<attempt>]): the PR, the attempt and where it stands", params: true, effect: 'navigate' });
    rt.actions.register('build-orchestrator.fix-pr-layout', ([arg]) => {
      const want = decodeURIComponent(arg ?? '').trim().toLowerCase();
      if (!want) { rt.toast(`Fix PRs show as: ${fixPrLayout()} (${FIX_PR_LAYOUTS.join(', ')})`, 'info', 'Build orchestrator'); return fixPrLayout(); }
      if (!(FIX_PR_LAYOUTS as readonly string[]).includes(want)) { rt.toast(`Pick one of: ${FIX_PR_LAYOUTS.join(', ')}`, 'warning', 'Build orchestrator'); return fixPrLayout(); }
      const v = setFixPrLayout(want); rt.toast(`Fix PRs on a build row now show as: ${v}`, 'success', 'Build orchestrator'); return v;
    }, { label: 'Build orchestrator: how a build row shows its fix PRs (chip = the newest attempt, chain = every attempt, dot = a quiet dot and count)', params: true });
    rt.actions.register('build-orchestrator.fix-merge-layout', ([arg]) => {
      const want = decodeURIComponent(arg ?? '').trim().toLowerCase();
      if (!want) { rt.toast(`A failed fix merge shows as: ${fixMergeLayout()} (${FIX_MERGE_LAYOUTS.join(', ')})`, 'info', 'Build orchestrator'); return fixMergeLayout(); }
      if (!(FIX_MERGE_LAYOUTS as readonly string[]).includes(want)) { rt.toast(`Pick one of: ${FIX_MERGE_LAYOUTS.join(', ')}`, 'warning', 'Build orchestrator'); return fixMergeLayout(); }
      const v = setFixMergeLayout(want); rt.toast(`A failed fix merge on a build row now shows as: ${v}`, 'success', 'Build orchestrator'); return v;
    }, { label: 'Build orchestrator: how a build row shows a failed fix merge (chip = one chip, checks = a chip per failed check, line = the plain line)', params: true });
    // voice (AmberX): "fix PRs of <build>", "where is the fix for <build>"
    rt.actions.register('build.fixPrs', ([arg]) => { const a = fixArg(arg ?? ''); return showFixPr(a.build, a.n); }, { label: "Fix PRs of a build: is its red CI being fixed, by which PR, which attempt (say 'fix PRs of <build>')", params: true, effect: 'navigate' });
    registerWatchdogActions(rt);
    registerWatchdogTargets(rt);
    registerLanderStallTargets(rt);
    registerLandingPrsTargets(rt);
    registerWatchdogs(rt);
    registerExpectedState(rt);
    registerPipeline(rt);
    rt.actions.register('build-orchestrator.open', ([arg]) => void open(arg ?? ''), { label: 'Open the Build orchestrator (a build or a tab)', effect: 'navigate' });
    rt.actions.register('build-orchestrator.focus', ([arg]) => void open(arg ?? ''), { label: 'Build orchestrator: bring a tab or a build forward', params: true, effect: 'navigate' });
    // the build watchdog (build-watchdogs@1) by its older action names: the same calls as watchdogs.status / watchdogs.run,
    // REST / MCP / `axf watchdog`. watchdog.run:<build> runs every watch for that one build.
    rt.actions.register('watchdog.status', async () => {
      void open('watchdog');
      try { const s = await loadWatchdogs(); rt.toast(statusLine(s), s.stale ? 'warning' : 'info'); } catch (e) { rt.toast((e as Error).message, 'danger'); }
    }, { label: 'Build watchdog: status (last pass, each watch, what it caught)' });
    rt.actions.register('watchdog.run', async ([arg]) => {
      try { const build = decodeURIComponent(arg ?? '').trim(); rt.toast(passLine(await runWatchdogs(build ? { build } : {})), 'success'); } catch (e) { rt.toast((e as Error).message, 'danger'); }
    }, { label: 'Build watchdog: run a pass now (optionally one build)' });
    rt.actions.register('build-orchestrator.tab', ([arg]) => void open(arg ?? ''), { label: 'Build orchestrator: show builds in a status (old tab names map onto status filters)', effect: 'navigate' });
    rt.actions.register('build-orchestrator.merge-queue', () => rt.navigate('merge-queue'), { label: 'Open the merge queue (read-only)', effect: 'navigate' });
    // custom groups (groups.tsx, groups.mjs): group:<id> is a custom tab; group-add / group-remove put builds in or out,
    // group-action runs queue | land | archive | priority:<P> on every build of a group (the same POST groups calls)
    const groupCall = (path: string, body: Record<string, unknown>, done: string) => void pipeApi.post<{ ok: boolean; error?: string }>(path, body)
      .then((r) => { if (!r.ok) throw new Error(r.error); rt.toast(done, 'success'); }).catch((e: Error) => rt.toast(e.message, 'danger'));
    const splitArg = (arg?: string) => { const [g = '', rest = ''] = decodeURIComponent(arg ?? '').split('|'); return { group: g.trim(), list: rest.split(',').map((x) => x.trim()).filter(Boolean) }; };
    // build store profiles (build-store-profiles@1): one store active, every builds and plans read shows it only.
    // store-profiles opens the panel in Settings (the deep link view:builds/tab:store-profiles opens the same panel on
    // the Builds page: StoreProfilesSlot); store-profile-switch:<name> switches,
    // and takes the spoken sentence too ("switch build store to old"): the same POST store-profiles/active as REST and MCP.
    const openStoreProfiles = () => { rt.dispatch('settings.open:build-orchestrator'); flashWhenReady(() => document.getElementById(STORE_PROFILES_ANCHOR), 5000); };
    rt.actions.register('build-orchestrator.store-profiles', () => openStoreProfiles(), { label: 'Build orchestrator: build store profiles (which store is active, switch, create)', effect: 'navigate' });
    rt.actions.register('build-orchestrator.store-profile-switch', ([arg]) => {
      let said = ''; try { said = decodeURIComponent(arg ?? '').trim(); } catch { said = (arg ?? '').trim(); }
      const name = parseStoreSwitch(said) || said;
      if (!name) { openStoreProfiles(); return; }
      void storeProfilesApi.switchTo(name)
        .then((r) => { rt.toast(r.say || `Build store: ${r.active}`, 'success'); void loadRows().catch(() => undefined); })
        .catch((e: Error) => rt.toast(e.message, 'danger'));
    }, { label: `Build orchestrator: ${STORE_SWITCH_PHRASE}`, params: true });
    rt.search.add('build-orchestrator.store-profiles', () => [{
      id: 'orch:store-profiles', kind: 'setting', label: 'Build store profiles', icon: 'box', detail: `Which build store is active · say "${STORE_SWITCH_PHRASE}"`,
      keywords: ['build store', 'store profile', 'switch build store', 'old', 'fresh'], focus: { kind: 'action' as const, spec: 'build-orchestrator.store-profiles' },
    }]);
    // deep link (console_open / voice "open the API limits"): Settings → Plugins → Build orchestrator, this panel
    rt.actions.register('build-orchestrator.limits', () => rt.dispatch('settings.open:build-orchestrator'), { label: 'Orchestrator API limits & routing rules', effect: 'navigate' });
    rt.actions.register('build-orchestrator.groups', () => rt.dispatch('settings.open:build-orchestrator'), { label: 'Build orchestrator: the Groups board (Settings → Plugins → Build orchestrator)', effect: 'navigate' });
    rt.actions.register('build-orchestrator.group-add', ([arg]) => { const a = splitArg(arg); groupCall('groups', { op: 'assign', groups: [a.group], builds: a.list, mode: 'add' }, `${a.list.join(', ')} → ${a.group}`); }, { label: 'Build orchestrator: put builds in a group (<group>|<build>,<build>)' });
    rt.actions.register('build-orchestrator.group-remove', ([arg]) => { const a = splitArg(arg); groupCall('groups', { op: 'assign', groups: [a.group], builds: a.list, mode: 'remove' }, `${a.list.join(', ')} out of ${a.group}`); }, { label: 'Build orchestrator: take builds out of a group (<group>|<build>,<build>)' });
    rt.actions.register('build-orchestrator.group-action', ([arg]) => { const a = splitArg(arg); const [action = '', priority = ''] = (a.list[0] ?? '').split(':'); groupCall(`groups/${encodeURIComponent(a.group)}/action`, { action, priority }, `${a.group}: ${action}`); }, { label: 'Build orchestrator: a group action (<group>|queue, land, archive or priority:P0)' });
    rt.actions.register('build-orchestrator.start', ([arg]) => {
      const id = decodeURIComponent(arg ?? '');
      if (!id) { void open('pending'); return; }
      void pipeApi.post<{ ok: boolean; error?: string }>('pipeline/queue', { id })
        .then((r) => { if (!r.ok) throw new Error(r.error); rt.toast(`${id} is ready: it starts by itself when nothing else is active.`, 'success'); void open(id); })
        .catch((e: Error) => rt.toast(e.message, 'danger'));
    }, { label: 'Start a build (put it in the Queue)' });
    const fill = fillApi(pipeApi);
    const fail = (e: unknown) => rt.toast((e as Error).message, 'danger');
    rt.actions.register('build-orchestrator.pipeline-fill-status', ([arg]) => {
      const build = decodeURIComponent(arg ?? '').trim();
      void open(build || 'active');
      void fill.status(build, FILL_HEAD).then((f) => rt.toast(fillSummary(f), 'info')).catch(fail);
    }, { label: 'Fill every slot: what runs in each agent slot and what starts next (a build adds its steps)', params: true, effect: 'navigate' });
    rt.actions.register('build-orchestrator.settings', ([arg]) => {
      rt.dispatch('settings.open:build-orchestrator');
      if (decodeURIComponent(arg ?? '').replace(/^#/, '') === 'fill') flashWhenReady(() => document.getElementById(FILL_ANCHOR), 5000);
    }, { label: 'Build orchestrator settings (fill = Fill every slot)', params: true, effect: 'navigate' });
    rt.actions.register('build-orchestrator.pipeline-fill-run', () => {
      void fill.run().then((r) => rt.toast(r.ran ? `Round run: ${r.fill?.launched.length ?? 0} parallel step(s) started` : r.note ?? 'Filed: the dispatcher runs a round within a minute', 'success')).catch(fail);
    }, { label: 'Fill the slots now (one dispatcher round)' });
    rt.actions.register('build-orchestrator.pipeline-step-deps', ([arg]) => {
      const d = parseDepsArg(arg ?? '');
      if (!d) { rt.toast('Say it as build-orchestrator.pipeline-step-deps:<build>/<step>/<s1,s2 | none | sequential>', 'warning'); return; }
      void fill.deps(d.build, d.step, d.dependsOn).then((r) => rt.toast(`${r.id} ${r.step}: ${r.explicit === null ? 'sequential' : r.dependsOn.length ? `after ${r.dependsOn.join(', ')}` : 'independent'}`, 'success')).catch(fail);
    }, { label: "Set a step's dependencies (<build>/<step>/<s1,s2 | none | sequential>)", params: true });
    rt.actions.register('build-orchestrator.pipeline-fill-settings', ([arg]) => {
      const patch = parseSettingsArg(arg ?? '');
      if (!Object.keys(patch).length) { rt.toast('Say it as build-orchestrator.pipeline-fill-settings:fillSlots=on|off,maxParallelPerBuild=N,autoQueuePending=on|off', 'warning'); return; }
      void fill.settings(patch).then((r) => rt.toast(r.changed.length ? r.changed.map((c) => `${c.key}: ${String(c.to)}`).join(', ') : 'Nothing changed', 'success')).catch(fail);
    }, { label: 'Fill every slot settings (fill every slot, max parallel steps per build, auto-queue pending builds: Brett only)', params: true });
    rt.actions.register('build-orchestrator.requeue-stuck', ([arg]) => {
      const apply = decodeURIComponent(arg ?? '') === 'apply';
      void pipeApi.post<{ ok: boolean; error?: string; found?: { id: string }[]; moved?: string[] }>('pipeline/requeue-stuck', { apply })
        .then((r) => {
          if (!r.ok) throw new Error(r.error);
          const found = r.found?.length ?? 0;
          rt.toast(apply ? `${r.moved?.length ?? 0} build(s) back in the Queue: their next phase starts when a slot frees.` : found ? `${found} build(s) parked after a finished phase: build-orchestrator.requeue-stuck:apply moves them.` : 'No build is parked after a finished phase.', found || apply ? 'success' : 'info');
          void open(apply ? 'ready' : 'pending');
        })
        .catch((e: Error) => rt.toast(e.message, 'danger'));
    }, { label: 'Build orchestrator: requeue builds parked in Pending after a finished phase (":apply" moves them)', params: true });
    for (const action of BUILD_ACTIONS) {
      rt.actions.register(`build-orchestrator.${action}`, ([arg]) => {
        const ids = decodeURIComponent(arg ?? '').split(',').map((x) => x.trim()).filter(Boolean);
        if (!ids.length) { rt.toast(`Name a build: build-orchestrator.${action}:<build>`, 'warning'); return; }
        void pipeApi.post<{ ok: boolean; error?: string; done?: { id: string; tab: string }[]; refused?: { id: string; error: string }[] }>('pipeline/action', { action, ids })
          .then((r) => {
            if (!r.ok) throw new Error(r.error);
            const done = r.done ?? []; const refused = r.refused ?? [];
            if (done.length) rt.toast(`${done.map((d) => d.id).join(', ')}: ${ACTION_LABEL[action].toLowerCase()}`, 'success');
            if (refused.length) rt.toast(refused.map((x) => x.error).join('; '), 'warning');
            void loadRows(true).catch(() => undefined);
            if (done[0]?.id) void open(done[0].id);
          })
          .catch((e: Error) => rt.toast(e.message, 'danger'));
      }, { label: `Build orchestrator: ${ACTION_LABEL[action]} (one build or several, comma separated)` });
    }
    // Merge together (Brett, Nov 23 2026): the lander combines every build waiting in the merge line into one branch,
    // runs CI once and merges them in one go; the same call as the button on a build's merge line. Named builds only
    // narrow it (comma separated); with none it takes every build the table shows as waiting to merge.
    rt.actions.register('build-orchestrator.merge-together', ([arg]) => {
      const named = decodeURIComponent(arg ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      void (named.length ? Promise.resolve([]) : mergeLineRows())
        .then((waiting) => { const ids = named.length ? named : waiting.map((r) => r.id); if (ids.length < 2) throw new Error(ids.length ? 'Only one build is waiting to merge: there is nothing to combine.' : 'No build is waiting to merge.'); return mergeTogether(pipeApi, ids).then((r) => rt.toast(mergeTogetherLine(r, ids.length), 'success')); })
        .catch((e: Error) => rt.toast(e.message, 'warning'));
    }, { label: 'Build orchestrator: merge the waiting builds together (one branch, CI once, one merge)', params: true });
    // done-means-merged@1: a build's Attempts tab (deep link row:<build>/tab:attempts) and Retry, the same calls as
    // REST GET attempts/<id> + POST retry/<id>, the MCP commands attempts / retry and orchestrator.mjs attempts | retry.
    // Voice: "what's wrong with <build>", "why did <build> stop" → attempts; "retry <build> [in a fresh session]" → retry.
    const attempts = (arg = '') => { let id = ''; try { id = decodeURIComponent(arg).trim(); } catch { id = arg.trim(); } if (!id) { void open('failed'); return; } showAttempts(id); void open(id); };
    rt.actions.register('build-orchestrator.attempts', ([arg]) => attempts(arg ?? ''), { label: "Build orchestrator: a build's attempts (what failed, every try, what is next)", params: true, effect: 'navigate' });
    rt.actions.register('build-orchestrator.retry', ([arg]) => {
      const [id = '', strategy = ''] = decodeURIComponent(arg ?? '').split('|').map((x) => x.trim());
      if (!id) { rt.toast('Name a build: build-orchestrator.retry:<build>[|strategy]', 'warning'); return; }
      void pipeApi.post<{ ok: boolean; error?: string; status?: string }>(`retry/${encodeURIComponent(id)}`, strategy ? { strategy } : {})
        .then((r) => { if (!r.ok) throw new Error(r.error); rt.toast(`${id}: retrying${strategy ? ` (${strategy})` : ''}. The ladder starts over.`, 'success'); attempts(id); })
        .catch((e: Error) => rt.toast(e.message, 'danger'));
    }, { label: 'Build orchestrator: retry a build (<build>|strategy: retry, fix:targeted, fresh-session, switch-model, switch-account …)', params: true });
    // console-control@1: every loaded build is a search hit with its address (row:<id>, the orchestrator grid's row);
    // focusing one that is not drawn opens its tab and expands it first, so row:<id>/step:s3 reaches its step too
    addLoadedSource('build-orchestrator.builds', () => { if (Date.now() - loadedAt > 30_000) void loadRows().catch(() => undefined);
      // the attempts and fix-pr addresses first: loadedItemFor takes the first item an address starts with
      return [...rows.flatMap((r) => (r.fix?.chain ?? []).map((l) => ({
      address: l.address, kind: 'step' as const, label: `${r.title}: fix PR, attempt ${l.attempt}`, icon: 'branch', detail: `Fix PR${l.pr ? ` #${l.pr}` : ''} · ${l.label} · ${l.branch}`, keywords: [r.id, l.build, 'fix', 'fix pr', 'red ci', l.state, l.pr ? String(l.pr) : ''].filter(Boolean),
      open: () => rt.dispatch(`build-orchestrator.fix-prs:${encodeURIComponent(`${r.id}/${l.attempt}`)}`),
    }))), ...rows.map((r) => ({
      address: `row:${r.id}/tab:attempts`, kind: 'tab' as const, label: `${r.title}: attempts`, icon: 'refresh', detail: `Build attempts · ${label(r)}`, keywords: [r.id, 'attempts', 'retry', 'failed', r.status].filter(Boolean),
      open: () => rt.dispatch(`build-orchestrator.attempts:${encodeURIComponent(r.id)}`),
    })), ...rows.map((r) => ({
      address: `row:${r.id}`, kind: 'row' as const, label: r.title, icon: 'layers', detail: `Build · ${numbered(r)}${label(r)}`, keywords: [r.id, r.number, r.status, r.view?.state, r.model, r.account].filter(Boolean),
      open: () => rt.dispatch(`build-orchestrator.focus:${encodeURIComponent(r.id)}`),
    }))]; });
    rt.search.add('build-orchestrator.builds', () => {
      if (Date.now() - loadedAt > 30_000) void loadRows().catch(() => undefined);
      return rows.map((r) => ({
        id: `orch:${r.id}`, kind: 'build', label: r.title, icon: 'layers',
        detail: `Build orchestrator · ${numbered(r)}${label(r)} · ${r.done}/${r.total} steps${r.model ? ` · ${r.model}` : ''}${r.account ? ` · on ${r.account}` : ''}${r.prNumber ? ` · PR #${r.prNumber}` : ''}`,
        keywords: [r.id, r.number, r.status, r.view?.state, r.model, r.account].filter(Boolean), focus: { kind: 'action' as const, spec: `build-orchestrator.open:${encodeURIComponent(r.id)}` },
      }));
    });
    rt.contextExtras.set('*:build-orchestrator', (target, payload) => {
      if (!payload || !['axf-build-item', 'axf-plan-feature', 'axf-orchestrator-build'].includes(target ?? '')) return [];
      const id = String(payload).replace(/^pending:/, '');
      const out = [{ id: 'build-orchestrator.open', label: 'Open in Build orchestrator', icon: 'layers', action: `build-orchestrator.open:${encodeURIComponent(id)}` }];
      const b = rows.find((x) => x.id === id);
      if (b?.status === 'failed') out.push({ id: 'build-orchestrator.retry', label: `Retry (${label(b)})`, icon: 'refresh', action: `build-orchestrator.retry:${encodeURIComponent(id)}` });
      for (const a of ['hold', 'archive', 'delete'] as BuildAction[]) out.push({ id: `build-orchestrator.${a}`, label: ACTION_LABEL[a], icon: ACTION_ICON[a], action: `build-orchestrator.${a}:${encodeURIComponent(id)}` });
      return out;
    });
  },
  views: {
    'build-orchestrator': { title: 'Build orchestrator', icon: 'layers', keywords: ['orchestrator', 'builds', 'build manager', 'status', 'pending', 'splitting', 'pulling main', 'assigning models', 'ready', 'sending', 'building', 'build complete', 'merging', 'running ci', 'landed', 'failed', 'fix merge failed', 'smoke test', 'reverted', 'attempt', 'timer', 'account', 'slot', 'fable', 'opus', 'steps'], render: () => <OrchestratorPage /> },
    [PIPELINE_VIEW]: { title: 'Pipeline', icon: 'layout', keywords: ['pipeline', 'map', 'stages', 'pending', 'queue', 'building', 'landing', 'landed', 'installed', 'slots', 'lanes', 'gates', 'services', 'lander', 'watchdog', 'check-in', 'gate drill', 'activity', 'held', 'stopped', 'failed', 'fix merge failed', 'stuck'], render: () => <PipelinePage /> }, // axf-not-plugin:activity (the Pipeline screen's Activity view, a search word)
    [ES_VIEW]: { title: 'VPS watchdog', icon: 'shield', keywords: ['watchdog', 'expected state', 'vps', 'allowed', 'running', 'stopped', 'parked', 'killed', 'launcher', 'blocked', 'fix build', 'undo', 'unarchive', 'dry run'], render: () => <ExpectedStatePage /> },
  },
  nav: { label: 'Builds', items: [{ id: 'build-orchestrator', label: 'Build orchestrator', icon: 'layers', view: 'build-orchestrator' }, { id: PIPELINE_VIEW, label: 'Pipeline', icon: 'layout', view: PIPELINE_VIEW }, { id: ES_VIEW, label: 'VPS watchdog', icon: 'shield', view: ES_VIEW }] },
  // the read-only merge queue: the same table, filtered. The Merge queue view itself (view:merge-queue) belongs to the
  // merge-queue@2 plugin, which renders this slot when it is filled.
  slots: { 'builds.merge-queue': [{ id: 'build-orchestrator.lander-stalls', order: 5, render: () => <LanderStallPanel /> },
    { id: 'build-orchestrator.landing-prs', order: 7, render: () => <LandingPrsPanel /> },
    { id: 'build-orchestrator.merge-queue', order: 10, render: () => <StatusTable api={pipeApi} mode="queue" /> }],
    // the Builds page (its own plugin) shows other plugins' panels in `builds.top`: the build store panel, closed until
    // its deep link view:builds/tab:store-profiles is opened
    'builds.top': [{ id: 'build-orchestrator.store-profiles', order: 5, render: () => <StoreProfilesSlot /> }] },
  contextMenu: [{ id: 'build-orchestrator.pending', target: 'axf-pending-item', items: [{ id: 'build-orchestrator.open', label: 'Open in Build orchestrator', icon: 'layers', action: 'build-orchestrator.open' }] },
    { id: 'build-orchestrator.default', target: 'default', order: 91, items: [{ id: 'build-orchestrator', label: 'Build orchestrator', icon: 'layers', action: 'nav:build-orchestrator' }] }],
  settingsTabs: [{ id: 'build-orchestrator', label: 'Build orchestrator', icon: 'layers', order: 90, parent: 'plugins' }],
  // The lander's settings live on the lander card of the Pipeline screen (Services view). These rows make them findable
  // from the Settings search ('lander', 'size cap'): each one opens that card. The values themselves have one true
  // source (deploy/lander/settings.mjs) and are read and set there, or through console-control (setting:lander.<key>).
  settings: [{ id: 'build-orchestrator.pipeline-map', label: 'Pipeline map', icon: 'layout', tab: 'build-orchestrator', order: 14,
    description: 'How the Pipeline screen draws its map. The builds, gates and lanes are the same in every design.',
    settings: [{ key: MAP_DESIGN_KEY, label: 'Draw the map as', kind: 'choice', default: 'grid', scope: 'app', options: MAP_DESIGNS.map((d) => ({ value: d, label: MAP_DESIGN_LABEL[d] })) }] },
  { id: 'build-orchestrator.lander', label: 'Lander', icon: 'layers', tab: 'build-orchestrator', order: 15,
    description: 'The lander lands finished builds one at a time. Its settings are on the lander card of the Pipeline screen (Services).',
    settings: LANDER_LINKS },
  { id: 'build-orchestrator.landing-prs', label: 'Landing PRs', icon: 'git-merge', tab: 'build-orchestrator', order: 16,
    description: 'How the merge queue screen shows every PR of a build in the landing line (onFix record, fix attempt, CI hold).',
    settings: [{ key: LPRS_LAYOUT_KEY, label: 'Show each PR as', kind: 'choice', default: 'rows', scope: 'app', options: LPRS_LAYOUTS.map((d) => ({ value: d, label: LPRS_LAYOUT_LABEL[d] })) }] }],
  settingsPanels: [
    { id: 'build-orchestrator.fill', tab: 'build-orchestrator', title: 'Fill every slot', icon: 'layers', order: 5, render: () => <FillSettingsPanel api={pipeApi} /> },
    { id: 'build-orchestrator.store-profiles', tab: 'build-orchestrator', title: 'Build store', icon: 'box', order: 8, render: () => <StoreProfilesPanel /> },
    { id: 'build-orchestrator.limits', tab: 'build-orchestrator', title: 'API limits & routing rules', icon: 'key', order: 12, render: () => <LimitsPanel /> },
    { id: 'build-orchestrator.accounts', tab: 'build-orchestrator', title: 'Accounts', icon: 'user', order: 10, render: () => <AccountsPanel /> },
    { id: 'build-orchestrator.watchdogs', tab: 'build-orchestrator', title: 'Watchdog', icon: 'shield', order: 19, render: () => <WatchdogsPanel /> },
    { id: 'build-orchestrator.watchdog-status', tab: 'build-orchestrator', title: 'Watchdog: build sessions live', icon: 'shield', order: 20, render: () => <WatchdogStatusPanel /> },
    { id: 'build-orchestrator.groups', tab: 'build-orchestrator', title: 'Groups', icon: 'folder', order: 30, render: () => <GroupsPanel /> },
    { id: 'build-orchestrator.approvals', tab: 'build-orchestrator', title: 'Approvals', icon: 'check', order: 40, render: () => <ApprovalsPanel /> },
    { id: 'build-orchestrator.rules', tab: 'build-orchestrator', title: 'Rules', icon: 'settings', order: 50, render: () => <RulesPanel /> },
    { id: 'build-orchestrator.watchdog', tab: 'build-orchestrator', title: 'Watchdog: left-over rows, runs and cleanups log', icon: 'shield', order: 21, render: () => <WatchdogPanel /> },
    { id: 'build-orchestrator.lifecycle', tab: 'build-orchestrator', title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> }],
};
