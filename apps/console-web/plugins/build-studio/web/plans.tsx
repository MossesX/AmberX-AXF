/**
 * The Plans tab: every plan in one framework DataGrid (three-line rows, columns you can hide and sort, Eastern dates),
 * and the plan editor beside it (under it on a phone): title, notes, priority, model, and the steps with full control
 * (add above / below / at the end, edit inline, done, reorder by drag or Alt+↑ / Alt+↓, move to another plan, remove
 * with undo). Right-click or long-press anything for what can be done to that one thing (ctxmenu.tsx). The toolbar's
 * By app toggle swaps the grid for the apps, each opening to its plans and builds (byapp.tsx).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Icon, IconButton, Note, PageToolbar, SelectField, TextField, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { registerZone, startDrag } from '@console/axf/libs/dnd';
import {
  ID, MODELS, NONE, PRIORITIES, RULE_SCOPES, STUDIO_MOVES, TYPES, addPlan, appLabel, appOptions, appSlug, passesPlanFilter, typeLabel, addStep, archivePlan, byId, editPlan, editStep, moveStep, movePlan, patchStore, recall, removeStep, send, toggleStep, useStudio,
  type Item, type PlanFilter, type Status, type Step,
} from './api';
import { GRIDS, act, openMenuFor } from './ctxmenu';
import { ByApp } from './byapp';
import { buildKey, paintGridRows } from './anim';
import { useAnimations } from './slots';
import { AutoText, Cell, DateCell, Draft, StatusBadge, W, excerpt, sortBy, stamp, ts, useGridPrefs } from './parts';

export const PLANS_GRID = 'build-studio.plans';
const STEP_ZONE = 'axp-build-studio-steps';
const STAGE_FILTER: Record<string, (it: Item) => boolean> = {
  planned: (it) => it.status === 'planned', pending: (it) => it.status === 'pending', queued: (it) => it.status === 'queued',
  pipeline: (it) => it.stage === 'pipeline', done: (it) => it.stage === 'done',
};
const PRIORITY_AT: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3, '': 9 };
const cap = (m: string) => (m ? m[0]!.toUpperCase() + m.slice(1) : 'Any model');

/** The live list behind the Plans toolbar's App group (assets/toolbar/build-studio-plans.json → groups[].provider). */
export const APPS_PROVIDER = 'build-studio.apps';

/** The plans the grid shows: a picked status group, and the Type and App filters when given (all three narrow together). */
export function shownPlans(items: Item[], filters: string[], by?: PlanFilter): Item[] {
  return items.filter((it) => filters.some((f) => STAGE_FILTER[f]?.(it)) && (!by || passesPlanFilter(it, by)));
}

/** The Type and App filters in words ("fix · Media Drop"), '' when neither narrows the grid. */
export function filterText(f: PlanFilter): string {
  const say = (ids: string[], label: (id: string) => string, none: string) => ids.map((x) => (x === NONE ? none : label(x))).join(' or ');
  return [say(f.type, typeLabel, 'no type'), say(f.app, appLabel, 'no app')].filter(Boolean).join(' · ');
}

export function PlansTab() {
  const s = useStudio();
  const rt = useRuntime();
  const items = s.state?.items ?? [];
  const prefs = useGridPrefs('plans', { hidden: ['sent'] });
  const rows = useMemo(() => shownPlans(items, s.filters.plans, s.planFilter), [items, s.filters.plans, s.planFilter]);
  // the toolbar's App group is a live list: one toggle per app in the app list (re-registered when the list changes)
  const appsKey = appOptions(s.state).map((a) => `${a.id}=${a.label}`).join('|');
  useEffect(() => rt.registerAppMenuProvider(APPS_PROVIDER, {
    module: ID,
    items: () => appOptions().map((a) => ({ id: `app-${a.id}`, label: a.label, icon: 'box', action: act('filter-app', a.id), checked: `state:filter.app.${a.id}` })),
  }), [rt, appsKey]);
  const narrowed = filterText(s.planFilter);
  const cols = useMemo<GridColumn<Item>[]>(() => [
    { id: 'title', label: 'Plan', width: W(78, 64), fixed: true, sortable: true, sortValue: (r) => r.title.toLowerCase(),
      render: (r) => <Cell head={r.title} a={`${r.stepsDone}/${r.steps.length} steps done${r.priority ? ` · ${r.priority}` : ''}${r.model ? ` · ${cap(r.model)}` : ''}`} b={excerpt(r.notes) || 'No notes yet'} /> },
    { id: 'status', label: 'Status', width: W(30), sortable: true, sortValue: (r) => r.status,
      render: (r) => <Cell head={<StatusBadge status={r.status} emergency={r.emergency} />} a={`since ${stamp(r.statusAt)}`} b={r.next.length ? `can go to ${r.next.join(' or ')}` : 'the pipeline moves it'} /> },
    { id: 'type', label: 'Type', width: W(24), sortable: true, sortValue: (r) => `${r.type || '~'} ${r.app || '~'}`,
      render: (r) => <Cell head={r.type ? typeLabel(r.type) : '—'} a={r.app ? appLabel(r.app) : 'No app yet'} /> },
    { id: 'steps', label: 'Steps', width: W(22), sortable: true, sortValue: (r) => r.steps.length,
      render: (r) => <Cell head={`${r.steps.length}`} a={`${r.stepsDone} done`} b={r.steps.length ? `next: ${r.steps.find((x) => !x.done)?.title ?? 'all done'}` : 'add one to queue it'} /> },
    { id: 'priority', label: 'Priority', width: W(20), sortable: true, sortValue: (r) => PRIORITY_AT[r.priority] ?? 9,
      render: (r) => <Cell head={r.priority || '—'} a={cap(r.model)} b={r.tags.join(', ') || ' '} /> },
    { id: 'created', label: 'Created', width: W(30), sortable: true, sortValue: (r) => ts(r.createdAt), render: (r) => <DateCell iso={r.createdAt} extra={r.by ? `by ${r.by}` : undefined} /> },
    { id: 'updated', label: 'Updated', width: W(30), sortable: true, sortValue: (r) => ts(r.updatedAt), render: (r) => <DateCell iso={r.updatedAt} /> },
    { id: 'sent', label: 'Sent', width: W(30), sortable: true, sortValue: (r) => ts(r.sentAt), render: (r) => (r.sentAt ? <DateCell iso={r.sentAt} /> : <Cell head="Not sent" a="planned" />) },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [appsKey]);
  GRIDS.set(PLANS_GRID, { label: 'Plans', columns: cols, hidden: prefs.hidden, sort: prefs.sort });
  const sorted = useMemo(() => sortBy(rows, prefs.sort, cols.find((c) => c.id === prefs.sort?.col)?.sortValue), [rows, prefs.sort, cols]);
  const cur = s.selected ? byId(s.selected) : null;
  // every row animates as its status (anim.ts; plain rows when no status-animations provider answers)
  const gridRef = useRef<HTMLDivElement>(null);
  useAnimations();
  useLayoutEffect(() => paintGridRows(gridRef.current, PLANS_GRID, (id) => { const it = byId(id); return it ? buildKey(it.status) : null; }));

  return (
    <div className={`axp-bs-split ${cur ? 'has-side' : ''}`}>
      <section className="axp-bs-main" data-bs-ctx="bg|plans" aria-label="Plans">
        <PageToolbar view="build-studio" slot="plans" label="Plans actions" className="axp-bs-toolbar" />
        <NewPlan />
        {s.state && !items.length && <Note tone="info">Plans is empty: everything from before lives in the Archive tab. Type a title above to start a plan (it starts as planned).</Note>}
        <div className="axp-bs-gridwrap" ref={gridRef}>
          {s.byApp ? <ByApp narrowed={narrowed} /> : <DataGrid<Item> id={PLANS_GRID} label="Plans" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.title}
            groups={[{ id: 'plans', title: `${rows.length} of ${items.length} plan${items.length === 1 ? '' : 's'}${narrowed ? ` · only ${narrowed}` : ''}${prefs.sort ? ` · sorted by ${cols.find((c) => c.id === prefs.sort!.col)?.label.toLowerCase()}` : ''}`, rows: sorted, groups: [], fixed: true }]}
            hidden={prefs.hidden} onToggleColumn={prefs.toggle} onShowAll={prefs.showAll} sort={prefs.sort} onSort={prefs.cycle}
            rowTone={(r) => r.tone} selected={s.selected} rowCtx={(r) => ({ target: 'bs-plan', payload: r.id })}
            onRowClick={(r) => patchStore({ selected: s.selected === r.id ? null : r.id })}
            onMove={prefs.sort ? undefined : (from, to, pos) => {
              if (from.kind !== 'row' || to.kind !== 'row') return;
              const all = items.map((x) => x.id).filter((x) => x !== from.id);
              const at = all.indexOf(to.id) + (pos === 'after' ? 1 : 0);
              void movePlan(from.id, { index: Math.max(0, at) });
            }}
            empty={<div className="fx-empty">{!items.length ? 'No plans yet.' : narrowed ? `No plan with the statuses picked on the toolbar is ${narrowed}.` : 'No plan has the statuses picked on the toolbar.'}</div>} />}
        </div>
      </section>
      {cur && <aside className="axp-bs-side" aria-label="Plan editor"><PlanEditor key={cur.id} it={cur} /></aside>}
    </div>
  );
}

/* ---------------------------------------------------------------- new plan */

export function NewPlan() {
  const [title, setTitle] = useState('');
  const [type, setType] = useState('');
  const [app, setApp] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Add feature on an app row sends the type and the app to start with (api.ts addFeature)
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ type?: string; app?: string } | null>).detail;
      if (d) { setType(d.type ?? ''); setApp(d.app ?? ''); }
      ref.current?.querySelector('textarea')?.focus();
      ref.current?.scrollIntoView({ block: 'nearest' });
    };
    window.addEventListener('build-studio:new-plan', h);
    return () => window.removeEventListener('build-studio:new-plan', h);
  }, []);
  const go = () => { const t = title.trim(); if (!t) return; setTitle(''); setType(''); setApp(''); void addPlan({ title: t, ...(type ? { type } : {}), ...(app ? { app } : {}) }); };
  return (
    <div ref={ref} className="axp-bs-newplan" data-bs-ctx="bg|plans">
      <div className="axp-bs-new">
        <AutoText value={title} onChange={setTitle} placeholder="New plan: type a title, Enter adds it (Shift+Enter for a new line)" aria-label="New plan title"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } }} />
        <Button icon="plus" tone="primary" disabled={!title.trim()} onClick={go}>Add plan</Button>
      </div>
      <div className="axp-bs-row2">
        <TypePicker value={type} onChange={setType} empty="Work it out from the title" />
        <AppPicker value={app} onChange={setApp} empty="Work it out from the title" />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- the Type and App pickers (new plan, the editor) */

/** A plan's Type: fix, feature or new app (contract.json → types). */
export function TypePicker({ value, onChange, empty = 'Not set' }: { value: string; onChange: (v: string) => void; empty?: string }) {
  return <SelectField label="Type" value={value} empty={empty} options={TYPES.map((t) => ({ value: t.id, label: t.label }))} onChange={onChange} />;
}

const OTHER_APP = '+';
/** A plan's App: one from the app list, or "Another app…" to name one that isn't on it yet (the field is open). */
export function AppPicker({ value, onChange, empty = 'Not set' }: { value: string; onChange: (v: string) => void; empty?: string }) {
  const s = useStudio();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const options = appOptions(s.state).map((a) => ({ value: a.id, label: a.label }));
  if (value && !options.some((o) => o.value === value)) options.push({ value, label: value });
  const use = () => { const v = appSlug(name); if (!v) return; setNaming(false); setName(''); onChange(v); };
  return (
    <div className="axp-bs-apppick">
      <SelectField label="App" value={naming ? OTHER_APP : value} empty={empty} options={[...options, { value: OTHER_APP, label: 'Another app…' }]}
        onChange={(v) => { if (v === OTHER_APP) setNaming(true); else { setNaming(false); onChange(v); } }} />
      {naming && (
        <div className="axp-bs-new">
          <TextField label="Its name" value={name} onChange={setName} placeholder="Media Drop" hint={name && !appSlug(name) ? 'Letters and numbers, please.' : name ? `Saved as ${appSlug(name)}` : undefined} autoFocus />
          <Button icon="check" disabled={!appSlug(name)} onClick={use}>Use it</Button>
        </div>
      )}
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
      {ed ? <Draft label="Notes" hint="Why, what done looks like, links. Saved when you leave the box (or Ctrl+Enter)." value={it.notes} onSave={(v) => void editPlan(it.id, { notes: v })} />
        : <div className="axp-bs-prose">{it.notes || 'No notes.'}</div>}
      {ed && (
        <div className="axp-bs-row2">
          <TypePicker value={it.type} onChange={(v) => void editPlan(it.id, { type: v })} />
          <AppPicker value={it.app} onChange={(v) => void editPlan(it.id, { app: v })} />
        </div>
      )}
      {ed && (
        <div className="axp-bs-row2">
          <SelectField label="Priority" value={it.priority} options={PRIORITIES.map((p) => ({ value: p, label: p || 'None' }))} onChange={(v) => void editPlan(it.id, { priority: v })} />
          <SelectField label="Model" value={it.model} options={MODELS.map((m) => ({ value: m, label: cap(m) }))} onChange={(v) => void editPlan(it.id, { model: v })} />
        </div>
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
      <div className="axp-bs-actions">
        {next.includes('pending') && <Button icon="clock" onClick={() => void send(it.id, 'pending')}>Send to pending</Button>}
        {next.includes('queued') && <Button icon="list" tone="primary" disabled={!it.steps.length} onClick={() => void send(it.id, 'queued')}>Send to queued</Button>}
        {next.includes('queued') && <Button icon="zap" disabled={!it.steps.length} onClick={() => void send(it.id, 'queued', true)}>Queue as emergency</Button>}
        {next.includes('planned') && <Button icon="undo" onClick={() => void recall(it.id)}>{it.status === 'failed' ? 'Re-plan' : 'Recall to planned'}</Button>}
        {['planned', 'pending', 'queued', 'failed', 'landed'].includes(it.status) && <Button icon="box" onClick={() => void archivePlan(it.id)}>Archive</Button>}
      </div>
      {next.includes('queued') && !it.steps.length && <p className="axp-bs-muted">Add a step before queueing it.</p>}
      <Steps it={it} />
      <dl className="axp-bs-meta">
        {!ed && <><dt>Type</dt><dd>{it.type ? typeLabel(it.type) : 'Not set'}</dd><dt>App</dt><dd>{it.app ? appLabel(it.app) : 'Not set'}</dd></>}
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
      <h3 className="axp-bs-h3">Steps <span className="axp-bs-muted">{it.stepsDone}/{it.steps.length} done{ed ? ' · drag the grip or Alt+↑ / Alt+↓ to reorder' : ''}</span></h3>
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
