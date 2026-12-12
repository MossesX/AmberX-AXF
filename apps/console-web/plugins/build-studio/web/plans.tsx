/**
 * The Plans tab: every plan in one framework DataGrid (three-line rows, columns you can hide and sort, Eastern dates),
 * and the plan editor beside it (under it on a phone): the title, then three collapsible sections (Notes, Options = priority,
 * model, kind of build and tags, Steps; open / closed remembered per section), the steps with full control
 * (add above / below / at the end, edit inline, done, reorder by drag or Alt+↑ / Alt+↓, move to another plan, remove
 * with undo). Right-click or long-press anything for what can be done to that one thing (ctxmenu.tsx).
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Checkbox, Icon, IconButton, Note, PageToolbar, SelectField, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { registerZone, startDrag } from '@console/axf/libs/dnd';
import {
  MODELS, PRIORITIES, RULE_SCOPES, SECTION_LABELS, STUDIO_MOVES, setSection, addPlan, addStep, archivePlan, byId, editPlan, editStep, moveStep, movePlan, patchStore, recall, removeStep, send, toggleStep, useStudio,
  type Item, type Section, type Status, type Step,
} from './api';
import { GRIDS, openMenuFor } from './ctxmenu';
import { AutoText, Cell, DateCell, Draft, StatusBadge, W, excerpt, sortBy, stamp, ts, useGridPrefs } from './parts';

export const PLANS_GRID = 'build-studio.plans';
const STEP_ZONE = 'axp-build-studio-steps';
const STAGE_FILTER: Record<string, (it: Item) => boolean> = {
  planned: (it) => it.status === 'planned', pending: (it) => it.status === 'pending', queued: (it) => it.status === 'queued',
  pipeline: (it) => it.stage === 'pipeline', done: (it) => it.stage === 'done',
};
const PRIORITY_AT: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3, '': 9 };
const cap = (m: string) => (m ? m[0]!.toUpperCase() + m.slice(1) : 'Any model');

export function shownPlans(items: Item[], filters: string[]): Item[] {
  return items.filter((it) => filters.some((f) => STAGE_FILTER[f]?.(it)));
}

export function PlansTab() {
  const s = useStudio();
  const items = s.state?.items ?? [];
  const prefs = useGridPrefs('plans', { hidden: ['sent'] });
  const rows = useMemo(() => shownPlans(items, s.filters.plans), [items, s.filters.plans]);
  const cols = useMemo<GridColumn<Item>[]>(() => [
    { id: 'title', label: 'Plan', width: W(78, 64), fixed: true, sortable: true, sortValue: (r) => r.title.toLowerCase(),
      render: (r) => <Cell head={r.title} a={`${r.stepsDone}/${r.steps.length} steps done${r.priority ? ` · ${r.priority}` : ''}${r.model ? ` · ${cap(r.model)}` : ''}`} b={excerpt(r.notes) || 'No notes yet'} /> },
    { id: 'status', label: 'Status', width: W(30), sortable: true, sortValue: (r) => r.status,
      render: (r) => <Cell head={<StatusBadge status={r.status} emergency={r.emergency} />} a={`since ${stamp(r.statusAt)}`} b={r.next.length ? `can go to ${r.next.join(' or ')}` : 'the pipeline moves it'} /> },
    { id: 'steps', label: 'Steps', width: W(22), sortable: true, sortValue: (r) => r.steps.length,
      render: (r) => <Cell head={`${r.steps.length}`} a={`${r.stepsDone} done`} b={r.steps.length ? `next: ${r.steps.find((x) => !x.done)?.title ?? 'all done'}` : 'add one to queue it'} /> },
    { id: 'priority', label: 'Priority', width: W(20), sortable: true, sortValue: (r) => PRIORITY_AT[r.priority] ?? 9,
      render: (r) => <Cell head={r.priority || '—'} a={cap(r.model)} b={r.tags.join(', ') || ' '} /> },
    { id: 'created', label: 'Created', width: W(30), sortable: true, sortValue: (r) => ts(r.createdAt), render: (r) => <DateCell iso={r.createdAt} extra={r.by ? `by ${r.by}` : undefined} /> },
    { id: 'updated', label: 'Updated', width: W(30), sortable: true, sortValue: (r) => ts(r.updatedAt), render: (r) => <DateCell iso={r.updatedAt} /> },
    { id: 'sent', label: 'Sent', width: W(30), sortable: true, sortValue: (r) => ts(r.sentAt), render: (r) => (r.sentAt ? <DateCell iso={r.sentAt} /> : <Cell head="Not sent" a="planned" />) },
  ], []);
  GRIDS.set(PLANS_GRID, { label: 'Plans', columns: cols, hidden: prefs.hidden, sort: prefs.sort });
  const sorted = useMemo(() => sortBy(rows, prefs.sort, cols.find((c) => c.id === prefs.sort?.col)?.sortValue), [rows, prefs.sort, cols]);
  const cur = s.selected ? byId(s.selected) : null;

  return (
    <div className={`axp-bs-split ${cur ? 'has-side' : ''}`}>
      <section className="axp-bs-main" data-bs-ctx="bg|plans" aria-label="Plans">
        <PageToolbar view="build-studio" slot="plans" label="Plans actions" className="axp-bs-toolbar" />
        <NewPlan />
        {s.state && !items.length && <Note tone="info">Plans is empty: everything from before lives in the Archive tab. Type a title above to start a plan (it starts as planned).</Note>}
        <div className="axp-bs-gridwrap">
          <DataGrid<Item> id={PLANS_GRID} label="Plans" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.title}
            groups={[{ id: 'plans', title: `${rows.length} of ${items.length} plan${items.length === 1 ? '' : 's'}${prefs.sort ? ` · sorted by ${cols.find((c) => c.id === prefs.sort!.col)?.label.toLowerCase()}` : ''}`, rows: sorted, groups: [], fixed: true }]}
            hidden={prefs.hidden} onToggleColumn={prefs.toggle} onShowAll={prefs.showAll} sort={prefs.sort} onSort={prefs.cycle}
            rowTone={(r) => r.tone} selected={s.selected} rowCtx={(r) => ({ target: 'bs-plan', payload: r.id })}
            onRowClick={(r) => patchStore({ selected: s.selected === r.id ? null : r.id })}
            onMove={prefs.sort ? undefined : (from, to, pos) => {
              if (from.kind !== 'row' || to.kind !== 'row') return;
              const all = items.map((x) => x.id).filter((x) => x !== from.id);
              const at = all.indexOf(to.id) + (pos === 'after' ? 1 : 0);
              void movePlan(from.id, { index: Math.max(0, at) });
            }}
            empty={<div className="fx-empty">{items.length ? 'No plan has the statuses picked on the toolbar.' : 'No plans yet.'}</div>} />
        </div>
      </section>
      {cur && <aside className="axp-bs-side" aria-label="Plan editor"><PlanEditor key={cur.id} it={cur} /></aside>}
    </div>
  );
}

/* ---------------------------------------------------------------- new plan */

export function NewPlan() {
  const [title, setTitle] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = () => ref.current?.querySelector('textarea')?.focus();
    window.addEventListener('build-studio:new-plan', h);
    return () => window.removeEventListener('build-studio:new-plan', h);
  }, []);
  const go = () => { const t = title.trim(); if (!t) return; setTitle(''); void addPlan({ title: t }); };
  return (
    <div ref={ref} className="axp-bs-new" data-bs-ctx="bg|plans">
      <AutoText value={title} onChange={setTitle} placeholder="New plan: type a title, Enter adds it (Shift+Enter for a new line)" aria-label="New plan title"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } }} />
      <Button icon="plus" tone="primary" disabled={!title.trim()} onClick={go}>Add plan</Button>
    </div>
  );
}

/* ---------------------------------------------------------------- the editor */

export function PlanEditor({ it }: { it: Item }) {
  const ed = it.editable;
  const next = STUDIO_MOVES[it.status as Status] ?? [];
  return (
    <div className="axp-bs-editor fx-stack" data-bs-ctx={`plan|${it.id}`}>
      <header className="axp-bs-editor__head">
        <StatusBadge status={it.status} emergency={it.emergency} />
        <span className="axp-bs-muted">{it.id}</span>
        <IconButton icon="more" label="Everything you can do to this plan" onClick={(e) => openMenuFor(e.currentTarget)} />
        <IconButton icon="x" label="Close the editor" onClick={() => patchStore({ selected: null })} />
      </header>
      {!ed && <Note tone="info">{it.label}: the pipeline has this one, so its plan can't change now.{next.includes('planned') ? ' Recall it to edit.' : ''}</Note>}
      {ed ? <Draft label="Title" value={it.title} onSave={(v) => { if (v.trim()) void editPlan(it.id, { title: v }); }} className="axp-bs-title" />
        : <h2 className="axp-bs-title-ro">{it.title}</h2>}
      <PlanSection k="notes" summary={it.notes ? excerpt(it.notes, 60) : 'No notes yet'}>
        {ed ? <Draft placeholder="Notes: why, what done looks like, links. Saved when you leave the box (or Ctrl+Enter)." value={it.notes} onSave={(v) => void editPlan(it.id, { notes: v })} />
          : <div className="axp-bs-prose">{it.notes || 'No notes.'}</div>}
      </PlanSection>
      <PlanSection k="options" summary={optionsSummary(it)}>
        {ed ? (
          <div className="axp-bs-row2">
            <SelectField label="Priority" value={it.priority} options={PRIORITIES.map((p) => ({ value: p, label: p || 'None' }))} onChange={(v) => void editPlan(it.id, { priority: v })} />
            <SelectField label="Model" value={it.model} options={MODELS.map((m) => ({ value: m, label: cap(m) }))} onChange={(v) => void editPlan(it.id, { model: v })} />
          </div>
        ) : (
          <dl className="axp-bs-meta">
            <dt>Priority</dt><dd>{it.priority || 'None'}</dd>
            <dt>Model</dt><dd>{cap(it.model)}</dd>
            <dt>Kind of build</dt><dd>{scopeText(it.scopes)}</dd>
            {it.tags.length > 0 && <><dt>Tags</dt><dd>{it.tags.join(', ')}</dd></>}
          </dl>
        )}
        {ed && (
          <fieldset className="axp-bs-scopes">
            <legend>Kind of build (picks the rules it reads)</legend>
            {RULE_SCOPES.filter((x) => x.id !== 'all').map((x) => (
              <Checkbox key={x.id} label={x.label} title={x.help} checked={it.scopes.includes(x.id)}
                onChange={(v) => void editPlan(it.id, { scopes: v ? [...it.scopes, x.id] : it.scopes.filter((y) => y !== x.id) })} />
            ))}
            <p className="axp-bs-muted">{it.scopes.length ? 'It reads the rules for all builds and for these.' : 'None picked: it reads every rule that is on.'}</p>
          </fieldset>
        )}
        {ed && it.tags.length > 0 && <p className="axp-bs-muted">Tags: {it.tags.join(', ')}</p>}
      </PlanSection>
      <div className="axp-bs-actions">
        {next.includes('pending') && <Button icon="clock" onClick={() => void send(it.id, 'pending')}>Send to pending</Button>}
        {next.includes('queued') && <Button icon="list" tone="primary" disabled={!it.steps.length} onClick={() => void send(it.id, 'queued')}>Send to queued</Button>}
        {next.includes('queued') && <Button icon="zap" disabled={!it.steps.length} onClick={() => void send(it.id, 'queued', true)}>Queue as emergency</Button>}
        {next.includes('planned') && <Button icon="undo" onClick={() => void recall(it.id)}>{it.status === 'failed' ? 'Re-plan' : 'Recall to planned'}</Button>}
        {['planned', 'pending', 'queued', 'failed', 'landed'].includes(it.status) && <Button icon="box" onClick={() => void archivePlan(it.id)}>Archive</Button>}
      </div>
      {next.includes('queued') && !it.steps.length && <p className="axp-bs-muted">Add a step before queueing it.</p>}
      <PlanSection k="steps"
        aside={<span className="axp-bs-muted">{it.stepsDone}/{it.steps.length} done</span>}>
        <Steps it={it} />
      </PlanSection>
      <dl className="axp-bs-meta">
        <dt>Created</dt><dd>{stamp(it.createdAt)}{it.by ? ` by ${it.by}` : ''}</dd>
        <dt>Updated</dt><dd>{stamp(it.updatedAt)}</dd>
        {it.sentAt && <><dt>Sent</dt><dd>{stamp(it.sentAt)}</dd></>}
        <dt>Status since</dt><dd>{stamp(it.statusAt)}</dd>
      </dl>
      {it.history.length > 0 && (
        <details className="axp-bs-history">
          <summary>History ({it.history.length})</summary>
          <ol>{[...it.history].reverse().map((h, i) => <li key={i}><b>{h.from || 'new'} → {h.to}</b> · {stamp(h.at)}{h.by ? ` · ${h.by}` : ''}{h.why ? <div className="axp-bs-muted">{h.why}</div> : null}</li>)}</ol>
        </details>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- collapsible sections */

const scopeText = (scopes: string[]) => (scopes.length ? scopes.map((x) => RULE_SCOPES.find((r) => r.id === x)?.label ?? x).join(', ') : 'Any (reads every rule that is on)');
const optionsSummary = (it: Item) => [it.priority || 'No priority', cap(it.model), it.scopes.length ? scopeText(it.scopes) : '', it.tags.join(', ')].filter(Boolean).join(' · ');

/**
 * One collapsible section of the plan editor (Notes, Options, Steps). The header (a framework Button, so it is also
 * `button:<label>` for console-control@1) stays showing when collapsed, with the chevron and a one-line summary, and a
 * tap anywhere on it opens or collapses the body. Open / closed is remembered per section (`setSection`); voice and
 * the console reach it through `build-studio.collapse-<section>` / `build-studio.open-<section>`.
 */
export function PlanSection({ k, summary, aside, children }: { k: Section; summary?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  const open = useStudio().sections[k];
  const bodyId = useId();
  const label = SECTION_LABELS[k];
  return (
    <section className="axp-bs-sect" data-open={open ? 'true' : 'false'} data-bs-section={k} aria-label={label}>
      <div className="axp-bs-sect__head">
        <Button tone="ghost" icon={open ? 'chevron-down' : 'chevron-right'} id={`build-studio-section-${k}`} className="axp-bs-sect__toggle"
          aria-expanded={open} aria-controls={bodyId} title={`${open ? 'Collapse' : 'Open'} ${label}`} onClick={() => setSection(k)}>{label}</Button>
        {aside}
      </div>
      {!open && summary ? <p className="axp-bs-muted axp-bs-sect__summary">{summary}</p> : null}
      {open && <div className="axp-bs-sect__body" id={bodyId}>{children}</div>}
    </section>
  );
}

/* ---------------------------------------------------------------- steps */

export function Steps({ it }: { it: Item }) {
  const s = useStudio();
  const ed = it.editable;
  const [title, setTitle] = useState('');
  useEffect(() => registerZone(STEP_ZONE, {
    accepts: (d, t) => d.kind === 'build-studio-step' && d.id !== t,
    positions: () => ['before', 'after'],
    drop: (d, t, pos) => {
      const [fromPlan, step] = d.id.split('|') as [string, string];
      const [toPlan, onto] = t.split('|') as [string, string];
      const dest = byId(toPlan); if (!dest) return;
      const list = dest.steps.map((x) => x.id).filter((x) => x !== step);
      const at = Math.max(0, list.indexOf(onto) + (pos === 'after' ? 1 : 0));
      void moveStep(fromPlan, step, fromPlan === toPlan ? { index: at } : { to: toPlan, index: at });
    },
  }), []);
  const go = () => { const t = title.trim(); if (!t) return; setTitle(''); void addStep(it.id, { title: t, at: 'end' }); };
  return (
    <section className="axp-bs-steps" aria-label="Steps">
      {ed && it.steps.length > 1 && <p className="axp-bs-muted">Drag the grip or Alt+↑ / Alt+↓ to reorder.</p>}
      {!it.steps.length && <p className="axp-bs-muted">No steps yet.</p>}
      <ol className="axp-bs-steplist">
        {it.steps.map((st, i) => <StepRow key={st.id} it={it} st={st} n={i} editing={s.editStep === st.id} />)}
      </ol>
      {ed && (
        <div className="axp-bs-new axp-bs-new--step">
          <AutoText value={title} onChange={setTitle} placeholder="Add a step at the end: type it, Enter adds it" aria-label="New step"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } }} />
          <Button icon="plus" disabled={!title.trim()} onClick={go}>Add step</Button>
        </div>
      )}
    </section>
  );
}

function StepRow({ it, st, n, editing }: { it: Item; st: Step; n: number; editing: boolean }) {
  const rt = useRuntime();
  const ed = it.editable;
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!editing) return;
    ref.current?.querySelector('textarea')?.focus();
    ref.current?.scrollIntoView({ block: 'nearest' });
    patchStore({ editStep: null });
  }, [editing]);
  return (
    <li ref={ref} className={`axp-bs-step ${st.done ? 'is-done' : ''}`} data-bs-ctx={`step|${it.id}|${st.id}`} data-axf-drop={ed ? STEP_ZONE : undefined} data-axf-drop-id={`${it.id}|${st.id}`}
      onKeyDown={(e) => {
        if (!ed || !e.altKey) return;
        if (e.key === 'ArrowUp' && n > 0) { e.preventDefault(); void moveStep(it.id, st.id, { delta: -1 }).then(() => patchStore({ editStep: st.id })); }
        if (e.key === 'ArrowDown' && n < it.steps.length - 1) { e.preventDefault(); void moveStep(it.id, st.id, { delta: 1 }).then(() => patchStore({ editStep: st.id })); }
        if (e.key === 'Enter') { e.preventDefault(); void addStep(it.id, { title: 'New step', after: st.id }); }
      }}>
      {ed && <span className="axf-dnd-grip axp-bs-grip" aria-hidden="true" onPointerDown={(e) => startDrag(e, { kind: 'build-studio-step', id: `${it.id}|${st.id}`, label: st.title, icon: 'list' })}><Icon name="grip" size={14} /></span>}
      <span className="axp-bs-step__n">{n + 1}</span>
      <Checkbox label="" title={st.done ? 'Done (tap for not done)' : 'Mark done'} checked={st.done} disabled={!ed} onChange={() => void toggleStep(it.id, st.id)} />
      <div className="axp-bs-step__body">
        {ed ? <Draft value={st.title} placeholder="Step title" onSave={(v) => { if (v.trim()) void editStep(it.id, st.id, { title: v }); }} className="axp-bs-step__title" />
          : <div className="axp-bs-step__title-ro">{st.title}</div>}
        {ed ? <Draft value={st.text} placeholder="Details (optional): what to change, files, how to check it" onSave={(v) => void editStep(it.id, st.id, { text: v })} className="axp-bs-step__text" />
          : st.text && <div className="axp-bs-prose">{st.text}</div>}
        <div className="axp-bs-step__meta">
          {st.model && <span>{cap(st.model)}</span>}
          {st.status !== 'todo' && st.status !== 'done' && <span>{st.status}</span>}
          {st.files.length > 0 && <span>{st.files.length} file{st.files.length === 1 ? '' : 's'}</span>}
          {st.result && <span className="axp-bs-prose">{st.result}</span>}
        </div>
      </div>
      {ed && (
        <span className="axp-bs-step__tools" data-axf-not-toolbar="one step row's own inline controls (the row is the target; its menu has the rest)">
          <IconButton icon="chevron-up" label="Move up" disabled={n === 0} onClick={() => void moveStep(it.id, st.id, { delta: -1 })} />
          <IconButton icon="chevron-down" label="Move down" disabled={n === it.steps.length - 1} onClick={() => void moveStep(it.id, st.id, { delta: 1 })} />
          <IconButton icon="trash" label="Remove (undo brings it back)" onClick={() => { void removeStep(it.id, st.id); rt.closeContext(); }} />
          <IconButton icon="more" label="More for this step" onClick={(e) => openMenuFor(e.currentTarget)} />
        </span>
      )}
    </li>
  );
}
