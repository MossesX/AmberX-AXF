/**
 * The Build Studio page: Plans, Orchestrator, Archive and Rules in one tab row (the framework TabGroup), each with its page
 * toolbar (assets/toolbar), inside the page's own context-menu root (ctxmenu.tsx). Also the two dialogs the menu opens:
 * move a step to another plan, and delete an archive row forever.
 */
import { useEffect, useState } from 'react';
import { Button, Container, Note, SelectField, Switch, TabGroup, usePublishPageState, useRuntime, useToolbarHandlers } from '@console/axf/react';
import { DragLayer } from '@console/axf/libs/dnd';
import { NONE, STATUS, TITLE, TYPES, VIEW, appOptions, archiveDelete, byId, moveStep, patchStore, reload, reloadArchive, setQuick, setShowOff, toggleBrake, toggleFilter, undo, undoRule, useStudio, type Tab } from './api';
import { ContextRoot } from './ctxmenu';
import { QUICK, QUICK_DEFAULT } from './settingsmenu';
import { ArchiveTab } from './archive';
import { OrchestratorTab } from './orchestrator';
import { PlansTab } from './plans';
import { RulesTab } from './rules';

const PLAN_FILTERS = ['planned', 'pending', 'queued', 'pipeline', 'done'];
const ORCH_FILTERS = ['pending', 'queued', 'pipeline', 'done'];

export function BuildStudioPage() {
  const s = useStudio();
  const items = s.state?.items ?? [];
  const n = (f: (st: string) => boolean) => items.filter((i) => f(i.status)).length;
  const inPipe = n((st) => STATUS[st as keyof typeof STATUS]?.stage === 'pipeline');
  // open step rows stay open while Build Studio is on screen, and start collapsed the next time it opens
  useEffect(() => () => patchStore({ stepsOpen: [], stepFocus: null }), []);
  usePublishPageState(VIEW, {
    undo: s.state?.undo ?? 0, loaded: !!s.state,
    filter: { plans: Object.fromEntries(PLAN_FILTERS.map((f) => [f, s.filters.plans.includes(f)])), orchestrator: Object.fromEntries(ORCH_FILTERS.map((f) => [f, s.filters.orchestrator.includes(f)])),
      // the Plans grid's Type and App filters (the toolbar's toggles read these; the App toggles are a live list)
      type: Object.fromEntries([...TYPES.map((t) => t.id), NONE].map((t) => [t, s.planFilter.type.includes(t)])),
      app: Object.fromEntries([...appOptions(s.state).map((a) => a.id), NONE].map((a) => [a, s.planFilter.app.includes(a)])) },
    planFiltered: s.planFilter.type.length + s.planFilter.app.length > 0, byApp: s.byApp,
    archiveFiltered: !!(s.query.q || s.query.source || s.query.kind),
    ruleUndo: s.state?.ruleUndo ?? 0, rulesShowOff: s.showOff,
    pipelinePaused: !!s.state?.control?.paused,
  });
  useToolbarHandlers(VIEW, {
    'build-studio.new-plan': () => { patchStore({ tab: 'plans' }); setTimeout(() => window.dispatchEvent(new Event('build-studio:new-plan')), 0); },
    'build-studio.undo': () => void undo(),
    'build-studio.reload': () => { void reload(); if (s.tab === 'archive') void reloadArchive(); },
    'build-studio.archive-clear': () => void reloadArchive({ q: '', source: '', kind: '' }),
    'build-studio.filter-plans-planned': () => toggleFilter('plans', 'planned'),
    'build-studio.filter-plans-pending': () => toggleFilter('plans', 'pending'),
    'build-studio.filter-plans-queued': () => toggleFilter('plans', 'queued'),
    'build-studio.filter-plans-pipeline': () => toggleFilter('plans', 'pipeline'),
    'build-studio.filter-plans-done': () => toggleFilter('plans', 'done'),
    'build-studio.pipeline-brake': () => void toggleBrake(),
    'build-studio.filter-orchestrator-pending': () => toggleFilter('orchestrator', 'pending'),
    'build-studio.filter-orchestrator-queued': () => toggleFilter('orchestrator', 'queued'),
    'build-studio.filter-orchestrator-pipeline': () => toggleFilter('orchestrator', 'pipeline'),
    'build-studio.filter-orchestrator-done': () => toggleFilter('orchestrator', 'done'),
    'build-studio.new-rule': () => { patchStore({ tab: 'rules' }); setTimeout(() => window.dispatchEvent(new Event('build-studio:new-rule')), 0); },
    'build-studio.rule-undo': () => void undoRule(),
    'build-studio.rules-show-off': () => setShowOff(),
  });
  const tabs: { value: Tab; label: string; icon: string; badge?: number }[] = [
    { value: 'plans', label: 'Plans', icon: 'branch', badge: n((st) => st === 'planned' || st === 'pending') },
    { value: 'orchestrator', label: 'Orchestrator', icon: 'layers', badge: (s.state?.queue.length ?? 0) + inPipe },
    { value: 'archive', label: 'Archive', icon: 'box', badge: s.archive ? Object.values(s.archive.counts.kind).reduce((a, b) => a + b, 0) : undefined },
    { value: 'rules', label: 'Rules', icon: 'shield', badge: s.state ? s.state.rules.filter((r) => r.on).length : undefined },
  ];
  return (
    <ContextRoot className="axp-bs fx-stack">
      <header className="fx-pagehead">
        <div data-bs-ctx={`bg|${s.tab}`}>
          <p className="fx-eyebrow">Build · {s.state ? `${n((st) => st === 'planned')} planned · ${n((st) => st === 'pending')} pending · ${s.state.queue.length} queued · ${inPipe} in the pipeline` : 'loading'}</p>
          <h1>{TITLE}</h1>
          <p className="fx-muted">Plans, the orchestrator, the archive and the rules every build reads, in one place. A new plan is planned; send it to pending or straight to queued. Right-click or long-press anything for what you can do to that one thing.</p>
        </div>
      </header>
      {s.error && <Note tone="danger">{s.error}</Note>}
      <div data-bs-ctx="tabs">
        <TabGroup<Tab> id="build-studio.tabs" label="Build Studio" value={s.tab} onChange={(v) => { patchStore({ tab: v }); if (v === 'archive' && !s.archive) void reloadArchive(); }} tabs={tabs} />
      </div>
      {s.tab === 'plans' && <PlansTab />}
      {s.tab === 'orchestrator' && <OrchestratorTab />}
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

/**
 * Customize menu (the last item of the right-click Settings submenu): check the quick settings the menu shows at its top,
 * each changeable right there. Every switch is the command `build-studio.quick-pick:<id>:on|off`.
 */
export function QuickSettingsDialog({ close }: { close: () => void }) {
  const s = useStudio();
  const groups = [...new Set(QUICK.map((q) => q.group))];
  const isDefault = s.quick.join() === QUICK_DEFAULT.join();
  return (
    <div className="fx-stack">
      <p className="fx-muted">Checked settings show at the top of Settings on every right-click in Build Studio, in the order you check them, and change right there.</p>
      {groups.map((g) => (
        <Container key={g} title={g}>
          <div className="fx-stack">
            {QUICK.filter((q) => q.group === g).map((q) => (
              <Switch key={q.id} label={q.label} checked={s.quick.includes(q.id)} onChange={(on) => setQuick(q.id, on)} />
            ))}
          </div>
        </Container>
      ))}
      <div className="axp-bs-actions">
        <Button tone="primary" icon="check" onClick={close}>Done</Button>
        {!isDefault && <Button icon="undo" onClick={() => setQuick('reset')}>Back to the default</Button>}
      </div>
    </div>
  );
}
