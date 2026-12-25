/**
 * The Rules tab (Brett, Dec 12 2026: "I want to build the rules in a table."): the rules every build reads, one row
 * each in Build Studio's store (server/rules.py; axf-data table build_studio_rules). One list: the framework's own rules
 * (framework/schemas/framework-rules.json) are brought in and managed here beside Brett's own; a framework rule's fields
 * follow the file until edited here, and it shows the CI checks that enforce it. The same grid as Plans (three-line
 * rows, columns you can hide and sort, Eastern dates) and an editor beside it: title, the rule text and why (multi-line,
 * wraps), what it applies to, on / off, order, delete with undo. Only rules that are on reach a build, in this order
 * (the pipeline puts them at the top of every step's brief). Right-click or long-press a rule for what can be done to it.
 *
 * Every control here is a console-control@1 command too (voice, REST /api/console-control, MCP, `axf console`): the
 * buttons register themselves, the actions in index.tsx do the same by name (`build-studio.rule-*`, `new-rule`,
 * `rule-add`, `rule-close`, `rule-menu`), and the boxes, the On switch and the Applies to checkboxes are targets
 * registered below (`view:build-studio/setting:build-studio.new-rule`, `…rule-title`, `rule-text`, `rule-why`,
 * `rule-on`, `rule-applies-<scope>`: state reads them, set changes them, focus shows them).
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Button, Checkbox, IconButton, Note, PageToolbar, Switch, useControlTargets, type ControlTargetDef } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { RULE_SCOPES, addRule, editRule, moveRule, patchStore, removeRule, ruleById, ruleOn, ruleScope, useStudio, type Rule } from './api';
import { GRIDS, openMenuFor } from './ctxmenu';
import { AutoText, Cell, DateCell, Draft, W, excerpt, sortBy, stamp, ts, useGridPrefs } from './parts';

export const RULES_GRID = 'build-studio.rules';

/** Which list builds read (server/rules.py `source_info`): the Rules plugin's door once it is up, else this table. */
export interface RulesSource { id: 'rules-plugin' | 'build-studio-table'; label: string; readOnly: boolean; count: number }
export const rulesSource = (st: unknown): RulesSource | undefined => (st as { rulesSource?: RulesSource } | null)?.rulesSource;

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
    { id: 'from', label: 'From', width: W(24), sortable: true, sortValue: (r) => r.source,
      render: (r) => <Cell head={r.source === 'framework' ? 'Framework' : 'Build Studio'} a={r.checks.length ? `${r.checks.length} CI check${r.checks.length === 1 ? '' : 's'}` : 'no CI check'}
        b={r.source === 'framework' ? (r.edited.length ? `edited here: ${r.edited.join(', ')}` : 'as the framework file says') : 'added here'} /> },
    { id: 'on', label: 'On', width: W(18), sortable: true, sortValue: (r) => (r.on ? 0 : 1),
      render: (r) => <Cell head={<span className="axp-bs-badge" data-tone={r.on ? 'success' : 'muted'}>{r.on ? 'On' : 'Off'}</span>} a={r.on ? 'builds read it' : 'builds skip it'} b=" " /> },
    { id: 'updated', label: 'Updated', width: W(30), sortable: true, sortValue: (r) => ts(r.updatedAt), render: (r) => <DateCell iso={r.updatedAt} extra={r.updatedBy ? `by ${r.updatedBy}` : undefined} /> },
    { id: 'created', label: 'Created', width: W(30), sortable: true, sortValue: (r) => ts(r.createdAt), render: (r) => <DateCell iso={r.createdAt} extra={r.createdBy ? `by ${r.createdBy}` : undefined} /> },
  ], []);
  GRIDS.set(RULES_GRID, { label: 'Rules', columns: cols, hidden: prefs.hidden, sort: prefs.sort });
  const sorted = useMemo(() => sortBy(rows, prefs.sort, cols.find((c) => c.id === prefs.sort?.col)?.sortValue), [rows, prefs.sort, cols]);
  const cur = ruleById(s.rule);
  const on = all.filter((r) => r.on).length;
  const src = rulesSource(s.state);
  const locked = !!src?.readOnly;

  return (
    <div className={`axp-bs-split ${cur ? 'has-side' : ''}`}>
      <section className="axp-bs-main" data-bs-ctx="bg|rules" aria-label="Rules">
        <PageToolbar view="build-studio" slot="rules" label="Rules actions" className="axp-bs-toolbar" />
        <p className="axp-bs-muted" data-bs-ctx="bg|rules">Every build reads the rules that are on, in this order, at the top of every step's brief: the framework's own rules and the ones added here, one list. A rule applies to all builds or only to builds marked UI, app, plugin, server or data.</p>
        {locked
          ? <Note tone="info">{`Builds read the ${src!.count} rule${src!.count === 1 ? '' : 's'} in the ${src!.label}; change them there. This list is the old table, shown read only.`}</Note>
          : <NewRule />}
        {s.state && !locked && !all.length && <Note tone="info">No rules yet. Type one above; it starts on and applies to every build.</Note>}
        {s.state && !locked && all.length > 0 && !on && <Note tone="warning">Every rule is off: builds won't run until at least one is on.</Note>}
        <div className="axp-bs-gridwrap">
          <DataGrid<Rule> id={RULES_GRID} label="Rules" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.title}
            groups={[{ id: 'rules', title: `${rows.length} of ${all.length} rule${all.length === 1 ? '' : 's'} · ${on} on${prefs.sort ? ` · sorted by ${cols.find((c) => c.id === prefs.sort!.col)?.label.toLowerCase()}` : ''}`, rows: sorted, groups: [], fixed: true }]}
            hidden={prefs.hidden} onToggleColumn={prefs.toggle} onShowAll={prefs.showAll} sort={prefs.sort} onSort={prefs.cycle}
            rowTone={(r) => (r.on ? 'success' : 'muted')} selected={s.rule} rowCtx={(r) => ({ target: 'bs-rule', payload: r.id })}
            onRowClick={(r) => patchStore({ rule: s.rule === r.id ? null : r.id })}
            onMove={prefs.sort || locked ? undefined : (from, to, pos) => {
              if (from.kind !== 'row' || to.kind !== 'row') return;
              const ids = all.map((x) => x.id).filter((x) => x !== from.id);
              void moveRule(from.id, { index: Math.max(0, ids.indexOf(to.id) + (pos === 'after' ? 1 : 0)) });
            }}
            empty={<div className="fx-empty">{all.length ? 'Every rule is off; show the off ones from the toolbar.' : 'No rules yet.'}</div>} />
        </div>
      </section>
      {cur && !locked && <aside className="axp-bs-side" aria-label="Rule editor"><RuleEditor key={cur.id} r={cur} count={all.length} /></aside>}
    </div>
  );
}

/* ---------------------------------------------------------------- new rule */

/** The new-rule box's text, shared by the box, its target and the `build-studio.rule-add` action. */
export const ruleDraft = (() => {
  let v = '';
  const subs = new Set<() => void>();
  return {
    get: () => v,
    set: (x: string) => { v = x; subs.forEach((f) => f()); },
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
  };
})();

const isOn = (v: unknown) => /^(on|true|yes|1|checked)$/i.test(String(v ?? '').trim());
const isBool = (v: unknown) => /^(on|off|true|false|yes|no|1|0|checked|unchecked)$/i.test(String(v ?? '').trim());

/** One Rules-tab control as a console-control target (relative: the view's scope puts `view:build-studio/` in front). */
function fieldTarget(id: string, label: string, type: 'text' | 'switch', sel: string, get: () => unknown, set: (v: string) => void, keywords: string[] = []): ControlTargetDef {
  return {
    address: `setting:build-studio.${id}`, kind: 'setting', label, detail: `Build Studio · Rules · ${type === 'switch' ? 'Switch' : 'Field'}`,
    icon: type === 'switch' ? 'toggle' : 'edit', keywords: ['build studio', 'rule', 'rules', id, ...keywords], can: ['state', 'set', 'focus', 'open'],
    element: () => (typeof document === 'undefined' ? null : document.querySelector(sel)),
    get,
    set: (value) => {
      if (type === 'switch' && !isBool(value)) return `${label} takes on or off`;
      set(type === 'switch' ? (isOn(value) ? 'on' : 'off') : String(value ?? ''));
      return undefined;
    },
    state: () => ({ type: type === 'switch' ? 'choice' : 'text', ...(type === 'switch' ? { options: ['on', 'off'] } : {}) }),
  };
}

export function NewRule() {
  const title = useSyncExternalStore(ruleDraft.subscribe, ruleDraft.get);
  const setTitle = ruleDraft.set;
  const ref = useRef<HTMLDivElement>(null);
  useControlTargets([fieldTarget('new-rule', 'New rule title', 'text', '.axp-bs-new textarea', ruleDraft.get, ruleDraft.set, ['new rule', 'add rule'])], 'new-rule');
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
  const box = (i: number) => `[data-bs-ctx="rule|${CSS.escape(r.id)}"] textarea.axp-bs-editor-f${i}`;
  const scopes = [...RULE_SCOPES.map((x) => ({ id: x.id, label: x.label })), ...extra.map((x) => ({ id: x, label: x }))];
  useControlTargets([
    fieldTarget('rule-on', `Rule ${r.order}: On`, 'switch', `[data-bs-ctx="rule|${CSS.escape(r.id)}"] .axp-bs-editor-on input`, () => (r.on ? 'on' : 'off'), (v) => void ruleOn(r.id, v === 'on'), ['turn on', 'turn off', r.title]),
    fieldTarget('rule-title', `Rule ${r.order}: Title`, 'text', box(1), () => r.title, (v) => { if (v.trim()) void editRule(r.id, { title: v }); }, [r.title]),
    fieldTarget('rule-text', `Rule ${r.order}: Rule`, 'text', box(2), () => r.text, (v) => void editRule(r.id, { text: v }), [r.title]),
    fieldTarget('rule-why', `Rule ${r.order}: Why`, 'text', box(3), () => r.why, (v) => void editRule(r.id, { why: v }), [r.title]),
    ...scopes.map((x) => fieldTarget(`rule-applies-${x.id}`, `Rule ${r.order}: Applies to ${x.label}`, 'switch', `[data-bs-ctx="rule|${CSS.escape(r.id)}"] .axp-bs-scopes`,
      () => (r.appliesTo.includes(x.id) ? 'on' : 'off'), (v) => void ruleScope(r.id, x.id, v === 'on'), ['applies to', x.id, r.title])),
  ], `${r.id}:${scopes.map((x) => x.id).join('|')}`);
  return (
    <div className="axp-bs-editor fx-stack" data-bs-ctx={`rule|${r.id}`}>
      <header className="axp-bs-editor__head">
        <span className="axp-bs-badge" data-tone={r.on ? 'success' : 'muted'}>{r.on ? 'On' : 'Off'}</span>
        <span className="axp-bs-muted">Rule {r.order} of {count} · {r.id}</span>
        <IconButton icon="more" label="Everything you can do to this rule" onClick={(e) => openMenuFor(e.currentTarget)} />
        <IconButton icon="x" label="Close the rule editor" onClick={() => patchStore({ rule: null })} />
      </header>
      <Switch label="On" className="axp-bs-editor-on" text={r.on ? 'Builds read this rule' : 'Builds skip this rule'} checked={r.on} onChange={(v) => void ruleOn(r.id, v)} />
      <Draft label="Title" value={r.title} onSave={(v) => { if (v.trim()) void editRule(r.id, { title: v }); }} className="axp-bs-title axp-bs-editor-f1" />
      <Draft label="Rule" hint="What every build must do, in plain words. Saved when you leave the box (or Ctrl+Enter)." value={r.text} onSave={(v) => void editRule(r.id, { text: v })} className="axp-bs-editor-f2" />
      <Draft label="Why" hint="Where it came from: who asked, when, what went wrong without it." value={r.why} onSave={(v) => void editRule(r.id, { why: v })} className="axp-bs-editor-f3" />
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
        <dt>From</dt><dd>{r.source === 'framework' ? `Framework rules file${r.edited.length ? ` (edited here: ${r.edited.join(', ')}; the rest follows the file)` : ' (follows the file)'}` : 'Added in Build Studio'}</dd>
        <dt>Enforced by</dt><dd>{r.checks.length ? r.checks.join(', ') : 'No CI check: the brief carries it'}</dd>
        <dt>Created</dt><dd>{stamp(r.createdAt)}{r.createdBy ? ` by ${r.createdBy}` : ''}</dd>
        <dt>Updated</dt><dd>{stamp(r.updatedAt)}{r.updatedBy ? ` by ${r.updatedBy}` : ''}</dd>
      </dl>
    </div>
  );
}
