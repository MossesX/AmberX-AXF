/**
 * The Rules tab (Brett, Dec 12 2026: "I want to build the rules in a table."): the few rules every build reads, one row
 * each in Build Studio's store (server/rules.py; axf-data table build_studio_rules). The same grid as Plans (three-line
 * rows, columns you can hide and sort, Eastern dates) and an editor beside it: title, the rule text and why (multi-line,
 * wraps), what it applies to, on / off, order, delete with undo. Only rules that are on reach a build, in this order
 * (the pipeline puts them at the top of every step's brief). Right-click or long-press a rule for what can be done to it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, IconButton, Note, PageToolbar, Switch } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { RULE_SCOPES, addRule, editRule, moveRule, patchStore, removeRule, ruleById, ruleOn, ruleScope, useStudio, type Rule } from './api';
import { GRIDS, openMenuFor } from './ctxmenu';
import { AutoText, Cell, DateCell, Draft, W, excerpt, sortBy, stamp, ts, useGridPrefs } from './parts';

export const RULES_GRID = 'build-studio.rules';

export function RulesTab() {
  const s = useStudio();
  const all = s.state?.rules ?? [];
  const prefs = useGridPrefs('rules', { hidden: ['created'] });
  const rows = useMemo(() => (s.showOff ? all : all.filter((r) => r.on)), [all, s.showOff]);
  const cols = useMemo<GridColumn<Rule>[]>(() => [
    { id: 'order', label: '#', width: W(10), sortable: true, sortValue: (r) => r.order,
      render: (r) => <Cell head={`${r.order}`} a={r.on ? 'read' : 'skipped'} b=" " /> },
    { id: 'title', label: 'Rule', width: W(80, 64), fixed: true, sortable: true, sortValue: (r) => r.title.toLowerCase(),
      render: (r) => <Cell head={r.title} a={excerpt(r.text) || 'No text yet: open it to write the rule'} b={r.why ? `Why: ${excerpt(r.why, 120)}` : 'No why yet'} /> },
    { id: 'applies', label: 'Applies to', width: W(26), sortable: true, sortValue: (r) => r.scopeLabels.join(', '),
      render: (r) => <Cell head={r.scopeLabels.join(', ')} a={r.appliesTo.includes('all') ? 'every build reads it' : `builds marked ${r.appliesTo.join(', ')}`} b=" " /> },
    { id: 'on', label: 'On', width: W(18), sortable: true, sortValue: (r) => (r.on ? 0 : 1),
      render: (r) => <Cell head={<span className="axp-bs-badge" data-tone={r.on ? 'success' : 'muted'}>{r.on ? 'On' : 'Off'}</span>} a={r.on ? 'builds read it' : 'builds skip it'} b=" " /> },
    { id: 'updated', label: 'Updated', width: W(30), sortable: true, sortValue: (r) => ts(r.updatedAt), render: (r) => <DateCell iso={r.updatedAt} extra={r.updatedBy ? `by ${r.updatedBy}` : undefined} /> },
    { id: 'created', label: 'Created', width: W(30), sortable: true, sortValue: (r) => ts(r.createdAt), render: (r) => <DateCell iso={r.createdAt} extra={r.createdBy ? `by ${r.createdBy}` : undefined} /> },
  ], []);
  GRIDS.set(RULES_GRID, { label: 'Rules', columns: cols, hidden: prefs.hidden, sort: prefs.sort });
  const sorted = useMemo(() => sortBy(rows, prefs.sort, cols.find((c) => c.id === prefs.sort?.col)?.sortValue), [rows, prefs.sort, cols]);
  const cur = ruleById(s.rule);
  const on = all.filter((r) => r.on).length;

  return (
    <div className={`axp-bs-split ${cur ? 'has-side' : ''}`}>
      <section className="axp-bs-main" data-bs-ctx="bg|rules" aria-label="Rules">
        <PageToolbar view="build-studio" slot="rules" label="Rules actions" className="axp-bs-toolbar" />
        <p className="axp-bs-muted" data-bs-ctx="bg|rules">Every build reads the rules that are on, in this order, at the top of every step's brief. A rule applies to all builds or only to builds marked UI, server or data.</p>
        <NewRule />
        {s.state && !all.length && <Note tone="info">No rules yet. Type one above; it starts on and applies to every build.</Note>}
        <div className="axp-bs-gridwrap">
          <DataGrid<Rule> id={RULES_GRID} label="Rules" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.title}
            groups={[{ id: 'rules', title: `${rows.length} of ${all.length} rule${all.length === 1 ? '' : 's'} · ${on} on${prefs.sort ? ` · sorted by ${cols.find((c) => c.id === prefs.sort!.col)?.label.toLowerCase()}` : ''}`, rows: sorted, groups: [], fixed: true }]}
            hidden={prefs.hidden} onToggleColumn={prefs.toggle} onShowAll={prefs.showAll} sort={prefs.sort} onSort={prefs.cycle}
            rowTone={(r) => (r.on ? 'success' : 'muted')} selected={s.rule} rowCtx={(r) => ({ target: 'bs-rule', payload: r.id })}
            onRowClick={(r) => patchStore({ rule: s.rule === r.id ? null : r.id })}
            onMove={prefs.sort ? undefined : (from, to, pos) => {
              if (from.kind !== 'row' || to.kind !== 'row') return;
              const ids = all.map((x) => x.id).filter((x) => x !== from.id);
              void moveRule(from.id, { index: Math.max(0, ids.indexOf(to.id) + (pos === 'after' ? 1 : 0)) });
            }}
            empty={<div className="fx-empty">{all.length ? 'Every rule is off; show the off ones from the toolbar.' : 'No rules yet.'}</div>} />
        </div>
      </section>
      {cur && <aside className="axp-bs-side" aria-label="Rule editor"><RuleEditor key={cur.id} r={cur} count={all.length} /></aside>}
    </div>
  );
}

/* ---------------------------------------------------------------- new rule */

export function NewRule() {
  const [title, setTitle] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = () => ref.current?.querySelector('textarea')?.focus();
    window.addEventListener('build-studio:new-rule', h);
    return () => window.removeEventListener('build-studio:new-rule', h);
  }, []);
  const go = () => { const t = title.trim(); if (!t) return; setTitle(''); void addRule({ title: t }); };
  return (
    <div ref={ref} className="axp-bs-new" data-bs-ctx="bg|rules">
      <AutoText value={title} onChange={setTitle} placeholder="New rule: type its title, Enter adds it (on, all builds); write the rule in the editor" aria-label="New rule title"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } }} />
      <Button icon="plus" tone="primary" disabled={!title.trim()} onClick={go}>Add rule</Button>
    </div>
  );
}

/* ---------------------------------------------------------------- the editor */

export function RuleEditor({ r, count }: { r: Rule; count: number }) {
  const known = RULE_SCOPES.map((x) => x.id);
  const extra = r.appliesTo.filter((x) => !known.includes(x));
  return (
    <div className="axp-bs-editor fx-stack" data-bs-ctx={`rule|${r.id}`}>
      <header className="axp-bs-editor__head">
        <span className="axp-bs-badge" data-tone={r.on ? 'success' : 'muted'}>{r.on ? 'On' : 'Off'}</span>
        <span className="axp-bs-muted">Rule {r.order} of {count} · {r.id}</span>
        <IconButton icon="more" label="Everything you can do to this rule" onClick={(e) => openMenuFor(e.currentTarget)} />
        <IconButton icon="x" label="Close the rule editor" onClick={() => patchStore({ rule: null })} />
      </header>
      <Switch label="On" text={r.on ? 'Builds read this rule' : 'Builds skip this rule'} checked={r.on} onChange={(v) => void ruleOn(r.id, v)} />
      <Draft label="Title" value={r.title} onSave={(v) => { if (v.trim()) void editRule(r.id, { title: v }); }} className="axp-bs-title" />
      <Draft label="Rule" hint="What every build must do, in plain words. Saved when you leave the box (or Ctrl+Enter)." value={r.text} onSave={(v) => void editRule(r.id, { text: v })} />
      <Draft label="Why" hint="Where it came from: who asked, when, what went wrong without it." value={r.why} onSave={(v) => void editRule(r.id, { why: v })} />
      <fieldset className="axp-bs-scopes">
        <legend>Applies to</legend>
        {RULE_SCOPES.map((x) => (
          <Checkbox key={x.id} label={x.label} title={x.help} checked={r.appliesTo.includes(x.id)} onChange={(v) => void ruleScope(r.id, x.id, v)} />
        ))}
        {extra.map((x) => <Checkbox key={x} label={x} checked onChange={(v) => void ruleScope(r.id, x, v)} />)}
      </fieldset>
      <div className="axp-bs-actions">
        <Button icon="chevron-up" disabled={r.order === 1} onClick={() => void moveRule(r.id, { delta: -1 })}>Earlier</Button>
        <Button icon="chevron-down" disabled={r.order === count} onClick={() => void moveRule(r.id, { delta: 1 })}>Later</Button>
        <Button icon="trash" tone="danger" onClick={() => void removeRule(r.id)}>Delete (undo brings it back)</Button>
      </div>
      <dl className="axp-bs-meta">
        <dt>Created</dt><dd>{stamp(r.createdAt)}{r.createdBy ? ` by ${r.createdBy}` : ''}</dd>
        <dt>Updated</dt><dd>{stamp(r.updatedAt)}{r.updatedBy ? ` by ${r.updatedBy}` : ''}</dd>
      </dl>
    </div>
  );
}
