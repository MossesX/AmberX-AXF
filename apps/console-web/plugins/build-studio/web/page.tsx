/**
 * The Build Studio page: Plans, Orchestrator, Tester, Archive and Rules in one tab row (the framework TabGroup), each with its page
 * toolbar (assets/toolbar), inside the page's own context-menu root (ctxmenu.tsx). Also the two dialogs the menu opens:
 * move a step to another plan, and delete an archive row forever.
 */
import { useState } from 'react';
import { Button, Note, SelectField, TabGroup, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { DragLayer } from '@console/axf/libs/dnd';
import { RUN_STATES, STATUS, TITLE, VIEW, archiveDelete, byId, expandRuns, moveStep, patchStore, reload, reloadArchive, setShowOff, toggleBrake, toggleFilter, toggleRunState, undo, undoRule, useStudio, type Tab } from './api';
import { ContextRoot } from './ctxmenu';
import { ArchiveTab } from './archive';
import { OrchestratorTab } from './orchestrator';
import { PlansTab } from './plans';
import { RulesTab } from './rules';
import { TesterTab } from './tester';

const PLAN_FILTERS = ['planned', 'pending', 'queued', 'tester', 'pipeline', 'done'];
const ORCH_FILTERS = ['pending', 'queued', 'tester', 'pipeline', 'done'];

export function BuildStudioPage() {
  const s = useStudio();
  const items = s.state?.items ?? [];
  const n = (f: (st: string) => boolean) => items.filter((i) => f(i.status)).length;
  const inPipe = n((st) => STATUS[st as keyof typeof STATUS]?.stage === 'pipeline');
  usePublishPageState(VIEW, {
    undo: s.state?.undo ?? 0, loaded: !!s.state,
    filter: { plans: Object.fromEntries(PLAN_FILTERS.map((f) => [f, s.filters.plans.includes(f)])), orchestrator: Object.fromEntries(ORCH_FILTERS.map((f) => [f, s.filters.orchestrator.includes(f)])) },
    archiveFiltered: !!(s.query.q || s.query.source || s.query.kind),
    ruleUndo: s.state?.ruleUndo ?? 0, rulesShowOff: s.showOff,
    pipelinePaused: !!s.state?.control?.paused,
    tester: Object.fromEntries(RUN_STATES.map((st) => [st, s.testerShow.includes(st)])), testerOpen: s.testerOpen.length,
  });
  useToolbarHandlers(VIEW, {
    'build-studio.new-plan': () => { patchStore({ tab: 'plans' }); setTimeout(() => window.dispatchEvent(new Event('build-studio:new-plan')), 0); },
    'build-studio.undo': () => void undo(),
    'build-studio.reload': () => { void reload(); if (s.tab === 'archive') void reloadArchive(); },
    'build-studio.archive-clear': () => void reloadArchive({ q: '', source: '', kind: '' }),
    'build-studio.filter-plans-planned': () => toggleFilter('plans', 'planned'),
    'build-studio.filter-plans-pending': () => toggleFilter('plans', 'pending'),
    'build-studio.filter-plans-queued': () => toggleFilter('plans', 'queued'),
    'build-studio.filter-plans-tester': () => toggleFilter('plans', 'tester'),
    'build-studio.filter-plans-pipeline': () => toggleFilter('plans', 'pipeline'),
    'build-studio.filter-plans-done': () => toggleFilter('plans', 'done'),
    'build-studio.pipeline-brake': () => void toggleBrake(),
    'build-studio.filter-orchestrator-pending': () => toggleFilter('orchestrator', 'pending'),
    'build-studio.filter-orchestrator-queued': () => toggleFilter('orchestrator', 'queued'),
    'build-studio.filter-orchestrator-tester': () => toggleFilter('orchestrator', 'tester'),
    'build-studio.filter-orchestrator-pipeline': () => toggleFilter('orchestrator', 'pipeline'),
    'build-studio.filter-orchestrator-done': () => toggleFilter('orchestrator', 'done'),
    'build-studio.new-rule': () => { patchStore({ tab: 'rules' }); setTimeout(() => window.dispatchEvent(new Event('build-studio:new-rule')), 0); },
    'build-studio.rule-undo': () => void undoRule(),
    'build-studio.rules-show-off': () => setShowOff(),
    'build-studio.tester-show-running': () => toggleRunState('running'),
    'build-studio.tester-show-passed': () => toggleRunState('passed'),
    'build-studio.tester-show-failed': () => toggleRunState('failed'),
    'build-studio.tester-show-stopped': () => toggleRunState('stopped'),
    'build-studio.tester-expand': () => expandRuns(true),
    'build-studio.tester-collapse': () => expandRuns(false),
  });
  const tabs: { value: Tab; label: string; icon: string; badge?: number }[] = [
    { value: 'plans', label: 'Plans', icon: 'branch', badge: n((st) => st === 'planned' || st === 'pending') },
    { value: 'orchestrator', label: 'Orchestrator', icon: 'layers', badge: (s.state?.queue.length ?? 0) + (s.state?.tester?.length ?? 0) + inPipe },
    { value: 'tester', label: 'Tester', icon: 'eye', badge: (s.state?.items ?? []).reduce((a, it) => a + (it.build?.testerRuns ?? []).filter((r) => r.state === 'running').length, 0) || undefined },
    { value: 'archive', label: 'Archive', icon: 'box', badge: s.archive ? Object.values(s.archive.counts.kind).reduce((a, b) => a + b, 0) : undefined },
    { value: 'rules', label: 'Rules', icon: 'shield', badge: s.state ? s.state.rules.filter((r) => r.on).length : undefined },
  ];
  return (
    <ContextRoot className="axp-bs fx-stack">
      <header className="fx-pagehead">
        <div data-bs-ctx={`bg|${s.tab}`}>
          <p className="fx-eyebrow">Build · {s.state ? `${n((st) => st === 'planned')} planned · ${n((st) => st === 'pending')} pending · ${s.state.queue.length} queued · ${s.state.tester?.length ?? 0} in the Tester lane · ${inPipe} in the pipeline` : 'loading'}</p>
          <h1>{TITLE}</h1>
          <p className="fx-muted">Plans, the orchestrator, every Tester run, the archive and the rules every build reads, in one place. A new plan is planned; send it to pending, straight to queued, or to the Tester lane (apart from the live queue). Right-click or long-press anything for what you can do to that one thing.</p>
        </div>
      </header>
      {s.error && <Note tone="danger">{s.error}</Note>}
      <div data-bs-ctx="tabs">
        <TabGroup<Tab> id="build-studio.tabs" label="Build Studio" value={s.tab} onChange={(v) => { patchStore({ tab: v }); if (v === 'archive' && !s.archive) void reloadArchive(); }} tabs={tabs} />
      </div>
      {s.tab === 'plans' && <PlansTab />}
      {s.tab === 'orchestrator' && <OrchestratorTab />}
      {s.tab === 'tester' && <TesterTab />}
      {s.tab === 'archive' && <ArchiveTab />}
      {s.tab === 'rules' && <RulesTab />}
      <DragLayer />
    </ContextRoot>
  );
}

/** Move a step to another plan (the menu's "To another plan…"). */
export function MoveStepDialog({ props, close }: { props: Record<string, unknown>; close: () => void }) {
  const plan = byId(String(props.plan ?? ''));
  const step = plan?.steps.find((x) => x.id === props.step);
  const targets = (useStudio().state?.items ?? []).filter((x) => x.id !== plan?.id && x.editable);
  const [to, setTo] = useState(targets[0]?.id ?? '');
  if (!plan || !step) return <Note tone="warning">That step is gone.</Note>;
  return (
    <div className="fx-stack">
      <p>Move <b>{step.title}</b> from <b>{plan.title}</b> to:</p>
      {targets.length ? <SelectField label="Plan" value={to} options={targets.map((t) => ({ value: t.id, label: `${t.title} (${t.label.toLowerCase()})` }))} onChange={setTo} />
        : <Note tone="info">There is no other plan that can take a step.</Note>}
      <div className="axp-bs-actions">
        <Button tone="primary" icon="move" disabled={!to} onClick={() => { void moveStep(plan.id, step.id, { to }); close(); }}>Move it</Button>
        <Button onClick={close}>Cancel</Button>
      </div>
    </div>
  );
}

/** Delete an archive row forever (the menu's "Delete … forever…"). */
export function ConfirmDeleteDialog({ props, close }: { props: Record<string, unknown>; close: () => void }) {
  const rt = useRuntime();
  const id = String(props.id ?? '');
  return (
    <div className="fx-stack">
      <Note tone="danger">This deletes <b>{String(props.title ?? id)}</b> from the archive table for good. It can't be undone or unarchived.</Note>
      <div className="axp-bs-actions">
        <Button tone="danger" icon="trash" onClick={() => { void archiveDelete(id); close(); rt.closeContext(); }}>Delete forever</Button>
        <Button onClick={close}>Keep it</Button>
      </div>
    </div>
  );
}
