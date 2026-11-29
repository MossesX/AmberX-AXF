/**
 * Builds → Fixer Watch (`view:fixer-watch`): watch the autonomous VPS fixer live, with no refresh.
 *
 * Top to bottom: the header (the run picker, the run's state and how the page is being kept current), the strips
 * (timer, cost meter, health with the kill switch), then one framework TabGroup (settings id `fixer-watch.tabs`,
 * on the tab-group asset): Terminal, Plain English, Plan tree. All of it is one folded document (fixer-run@1) fed by
 * one stream (useFixerStream), so the tabs and the strips cannot disagree.
 *
 * Layouts (setting `fixer-watch.layout`, UI Review choice set `fixer-watch-layout`): `strips` puts the strips in a row
 * above the tabs; `rail` stacks them in a rail beside the tabs, which get the full height; `split` keeps the Plan tree
 * in view on the left with Terminal and Plain English in tabs on the right. On a phone all three stack the same way.
 *
 * console-control@1: `view:fixer-watch` (console_show / console_open), `tab:fixer-watch.tabs=terminal | plain | tree`,
 * the page toolbar `view:fixer-watch` (Expand all, Collapse all, Go to running), `button:kill-switch | kill-confirm |
 * kill-cancel | follow`, `pane:fixer-watch.terminal | plain | tree`, `row:fixer-watch.<node id>`,
 * `stat:fixer-watch.runtime | action-time | time-left | usd | tokens | cpu | memory | disk`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Chip, Icon, SelectField, SkinScope, TabGroup, useIsPhone, type TabDef } from '@console/axf/react';
import { CostMeter } from './CostMeter';
import { tree, useTree, VIEW_ID, type Tab } from './contextMenu';
import { healthOf, totals as totalsOf, type Outcome, type Run } from './fixerRun';
import { formatUsd, formatWhen } from './format';
import { HealthStrip } from './HealthStrip';
import { PlainTab } from './PlainTab';
import { PlanTree } from './PlanTree';
import { useFixerSettings, useHealthInterval } from './Settings';
import { TerminalTab } from './TerminalTab';
import { TimerStrip } from './TimerStrip';
import { LIVE, useFixerStream, useTick, type Feed, type RunSummary } from './useFixerStream';
import './fixer-watch.css';

export const PLUGIN_ID = 'ai.amberx.axf.console.fixer-watch';
export const TABS_ID = 'fixer-watch.tabs';
export { VIEW_ID };

type ChipTone = 'accent' | 'success' | 'warning' | 'danger' | undefined;

const OUTCOME: Record<Exclude<Outcome, ''>, { label: string; tone: ChipTone; icon: string }> = {
  passed: { label: 'Finished: passed', tone: 'success', icon: 'check-circle' },
  failed: { label: 'Finished: failed', tone: 'danger', icon: 'x-circle' },
  killed: { label: 'Stopped with the kill switch', tone: 'warning', icon: 'x-circle' },
  capped: { label: 'Stopped: cap ran out', tone: 'warning', icon: 'clock' },
  stopped: { label: 'Stopped', tone: undefined, icon: 'pause' },
};

/** The chip that says where the run is. */
export function runChip(run: Run, seq: number): { label: string; tone: ChipTone; icon: string } {
  if (!run.id || seq === 0) return { label: 'No run', tone: undefined, icon: 'pause' };
  if (run.state === 'ended') return OUTCOME[run.outcome || 'stopped'];
  if (run.state === 'stopping') return { label: 'Stopping', tone: 'warning', icon: 'pause' };
  if (run.state === 'starting') return { label: 'Starting', tone: 'accent', icon: 'rocket' };
  return { label: 'Running', tone: 'accent', icon: 'zap' };
}

const FEED_LABEL: Record<Feed, string> = { connecting: 'Connecting…', live: 'Live', reconnecting: 'Reconnecting…', ended: 'Run ended', none: 'Waiting for a run.' };

function runLabel(r: RunSummary): string {
  const when = formatWhen(r.startedAt);
  const how = r.state === 'ended' ? r.outcome || 'ended' : r.state;
  return `${r.title || r.id}${when ? ` · ${when}` : ''} · ${how} · ${formatUsd(r.usd)}`;
}

export function FixerWatchView() {
  const settings = useFixerSettings();
  const [pick, setPick] = useState<string>(LIVE);
  const fx = useFixerStream(pick, settings.buffer);
  const ui = useTree();
  useHealthInterval(settings.healthInterval);

  // The tab the page opens on is the setting's; after that the tab is whatever was last shown.
  const opened = useRef(false);
  useEffect(() => { if (!opened.current) { opened.current = true; tree.setTab(settings.defaultTab); } }, [settings.defaultTab]);
  useEffect(() => { tree.setDoc(fx.state); }, [fx.state]);

  const live = fx.state.seq > 0 && fx.state.run.state !== 'ended';
  const now = useTick(live);
  const sinceMs = Math.max(0, now - fx.syncedAt);
  const t = useMemo(() => totalsOf(fx.state, { sinceMs }), [fx.state, sinceMs]);
  const health = useMemo(() => healthOf(fx.state), [fx.state]);
  const chip = runChip(fx.state.run, fx.state.seq);

  const options = useMemo(() => [
    { value: LIVE, label: fx.currentId ? 'Live: follow the current run' : 'Live: no run yet' },
    ...fx.runs.map((r) => ({ value: r.id, label: runLabel(r) })),
  ], [fx.runs, fx.currentId]);
  // A picked run that is gone from the list (uninstalled data, another console) falls back to the live one.
  useEffect(() => { if (pick !== LIVE && fx.runs.length && !fx.runs.some((r) => r.id === pick)) setPick(LIVE); }, [pick, fx.runs]);

  // `split` needs the width for two panes: on a phone it is the three tabs like every other layout
  const phone = useIsPhone();
  const split = settings.layout === 'split' && !phone;
  const allTabs: TabDef<Tab>[] = [
    { value: 'terminal', label: 'Terminal', icon: 'terminal' },
    { value: 'plain', label: 'Plain English', icon: 'info' },
    { value: 'tree', label: 'Plan tree', icon: 'branch', badge: t.counts.action.running || undefined },
  ];
  const tabs = split ? allTabs.filter((x) => x.value !== 'tree') : allTabs;
  // beside an always-open tree, asking for the tree tab shows the terminal
  const tab: Tab = split && ui.tab === 'tree' ? 'terminal' : ui.tab;
  const planTree = <PlanTree state={fx.state} totals={t} sinceMs={sinceMs} feed={fx.feed} />;
  const run = fx.state.run;

  return (
    <SkinScope kind="plugin" id={PLUGIN_ID} className={`axp-fixer-watch is-layout-${settings.layout}`} attrs={{ 'data-axf-target': `view:${VIEW_ID}`, 'data-layout': settings.layout }}>
      <header className="fx-pagehead axp-fixer-watch__pagehead">
        <div className="axp-fixer-watch__heading">
          <p className="fx-eyebrow">Builds</p>
          <h1>Fixer Watch</h1>
          <p className="fx-muted">Follow the autonomous fixer live: what it is doing, what it has cost and how the host is holding up.</p>
        </div>
        <SelectField className="axp-fixer-watch__picker" label="Run" value={pick} options={options} onChange={setPick} />
      </header>

      <div className="axp-fixer-watch__status" role="status" data-axf-target="status:fixer-watch.run" data-state={run.state} data-feed={fx.feed}>
        <Chip tone={chip.tone}><Icon name={chip.icon} size={12} /> {chip.label}</Chip>
        <span className={`axp-fixer-watch__feed-dot is-${fx.feed}`} aria-hidden="true" />
        <span className="fx-small fx-muted">{FEED_LABEL[fx.feed]}</span>
        <span className="axp-fixer-watch__runline fx-small fx-muted">
          {run.id && fx.state.seq > 0
            ? <>{run.title && <b className="axp-fixer-watch__runtitle">{run.title}</b>} <code className="axp-fixer-watch__runid">{run.id}</code>{run.startedAt && ` · started ${formatWhen(run.startedAt)}`}{run.model && ` · ${run.model}`}</>
            : fx.error || 'The page starts following the fixer the moment it runs.'}
        </span>
        {run.state === 'ended' && run.why && <span className="axp-fixer-watch__why fx-small">{run.why}</span>}
      </div>

      <div className="axp-fixer-watch__main">
        <div className="axp-fixer-watch__strips">
          <TimerStrip totals={t} />
          <CostMeter totals={t} />
          <HealthStrip health={health} totals={t} kill={fx.state.kill} busy={fx.killing} onKill={fx.kill} />
        </div>

        <div className="axp-fixer-watch__work">
          {split && <div className="axp-fixer-watch__side">{planTree}</div>}
          <TabGroup<Tab> id="fixer-watch.tabs" label="Fixer Watch" className="axp-fixer-watch__tabs" value={tab} onChange={(v) => tree.setTab(v)} tabs={tabs}>
            {tab === 'terminal' && <TerminalTab chunks={fx.chunks} hasOlder={fx.hasOlder} feed={fx.feed} selected={ui.selected} jump={ui.jump} onLoadOlder={fx.loadOlder} />}
            {tab === 'plain' && <PlainTab says={fx.state.says} feed={fx.feed} onShowRow={(id) => tree.select(id)} />}
            {tab === 'tree' && planTree}
          </TabGroup>
        </div>
      </div>
    </SkinScope>
  );
}
