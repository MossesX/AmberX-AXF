/**
 * Rule decisions grid (plan steps 19-24): one row per rule from the Tighten Up Watchdog review, read from the
 * rule-decisions plugin's server (GET /api/plugins/rule-decisions/decisions; the bare plugin root and `list` answer
 * the same list). Expanding a row shows the decision and everything behind it, the rules it conflicted with, the
 * conflict explained and why one was kept.
 *
 * Styling, tokens only: the row edge is the decision type (DataGrid tones: kept = success, rewritten = info, merged =
 * accent, new = warning, switched off = danger, needs a build = info, open = muted); who decided is a Chip with its own
 * icon (Brett = accent chip with the person icon, Amber = plain chip with the sparkles icon). rule-decisions-grid.css
 * only lays out.
 *
 * Layout: three settings assets in ./options (UI Review choice set rule-decisions-grid): one list, grouped by decision
 * type, grouped by who decided. The pick is the setting axf.rule-decisions.grid.layout; the Group by field overrides it
 * for the session.
 *
 * console-control@1: the grid is `grid:rule-decisions`, each rule `grid:rule-decisions/row:<rule id>` (expand opens
 * the detail), the filter fields `Search`, `Decision`, `Decided by`, `Group by`. Deep link: view:rule-decisions.
 *
 * Mounting: the plugin's web entry (web/index.tsx) adds `ruleDecisionsGridView` to its `views`; the rule screen
 * embeds <RuleDecisionsGrid embedded /> (no page head, the host screen owns it).
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button, Chip, Icon, SelectField, TextField, useIsPhone, usePublishPageState, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridSort } from '@console/axf/libs/datagrid';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';
import {
  DECIDER_ICON, DECIDER_LABEL, TYPE_CHIP, TYPE_TONE, groupRows, matches, normalize, ruleLabel, typeLabel, typeRank,
  type Decider, type GroupBy, type RuleDecision,
} from './model';
import listOption from './options/rule-decisions-grid-list.json';
import byTypeOption from './options/rule-decisions-grid-by-type.json';
import byWhoOption from './options/rule-decisions-grid-by-who.json';
import './rule-decisions-grid.css';

export const FOLDER = 'rule-decisions';
export const GRID_VIEW = 'rule-decisions';
export const GRID_ID = 'rule-decisions';
export const GRID_LAYOUT_KEY = 'axf.rule-decisions.grid.layout';
export const GRID_OPTIONS = [listOption, byTypeOption, byWhoOption] as const;
type Option = (typeof GRID_OPTIONS)[number];

const api = pluginApi(FOLDER, 'Rule decisions', { unavailable: 'The rule decisions plugin is switched off or its server part is not running.' });
/** The list route, then the plugin root and `list`, so the grid follows whichever the server answers. */
const LIST_PATHS = ['decisions', '', 'list'];

const day = (iso: string) => (iso ? iso.slice(0, 10) : '');
const W = (n: number) => `calc(var(--fx-space) * ${n})`;

type Load = { rows: RuleDecision[]; error: string; loading: boolean };

/** The decisions list, loaded once and on demand (the review's decisions change rarely; no polling). */
export function useRuleDecisions() {
  const [s, set] = useState<Load>({ rows: [], error: '', loading: true });
  const load = useCallback(async () => {
    set((x) => ({ ...x, loading: true }));
    let last = '';
    for (const path of LIST_PATHS) {
      const r = await api.fetch(path).catch((e: Error) => { last = e.message; return null; });
      if (!r) break;
      if (r.status === 404 || r.status === 405) { last = `${r.status} ${r.statusText}`; continue; }
      const body = await r.json().catch(() => null);
      if (!r.ok) { last = String((body as { detail?: string } | null)?.detail ?? r.statusText); break; }
      set({ rows: normalize(body), error: '', loading: false });
      return;
    }
    set((x) => ({ ...x, error: last || 'The rule decisions list did not answer.', loading: false }));
  }, []);
  useEffect(() => { void load(); }, [load]);
  return { ...s, load };
}

function DeciderChip({ who }: { who: Decider }) {
  return (
    <span className="axp-rule-decisions-grid__who" data-decider={who}>
      <Chip tone={who === 'brett' ? 'accent' : undefined}><Icon name={DECIDER_ICON[who]} size={12} /> {DECIDER_LABEL[who]}</Chip>
    </span>
  );
}

function TypeChip({ d }: { d: RuleDecision }) {
  return <Chip tone={TYPE_CHIP[d.type]}>{typeLabel(d.type)}</Chip>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="axp-rule-decisions-grid__section">
      <h4 className="fx-eyebrow">{title}</h4>
      {children}
    </section>
  );
}

/** The expanded row: the decision and everything behind it, then the conflicts and why one was kept. */
export function DecisionDetail({ d, byId, onJump }: { d: RuleDecision; byId: Map<string, RuleDecision>; onJump: (id: string) => void }) {
  return (
    <div className="axp-rule-decisions-grid__detail" data-axf-target={`rule-decision:${d.id}`}>
      <div className="axp-rule-decisions-grid__head">
        <TypeChip d={d} />
        <DeciderChip who={d.decidedBy} />
        {d.decidedAt && <span className="fx-small fx-muted">{day(d.decidedAt)}</span>}
        {d.mergedInto && <span className="fx-small">Merged into rule {d.mergedInto}</span>}
        {d.supportBuild && <span className="fx-small fx-muted fx-mono">{d.supportBuild}</span>}
      </div>
      <Section title="Decision">
        <p className="axp-rule-decisions-grid__text">{d.decision || 'No decision recorded yet.'}</p>
      </Section>
      {d.quote && (
        <Section title="Brett said">
          <blockquote className="axp-rule-decisions-grid__quote">{d.quote}</blockquote>
        </Section>
      )}
      {d.background.length > 0 && (
        <Section title="Behind it">
          <ul className="axp-rule-decisions-grid__list">{d.background.map((b, i) => <li key={i}>{b}</li>)}</ul>
        </Section>
      )}
      {d.text && (
        <Section title={d.kept === false ? 'Rule text (switched off)' : 'Rule text'}>
          <p className="axp-rule-decisions-grid__text fx-small">{d.text}</p>
        </Section>
      )}
      <Section title={`Conflicting rules (${d.conflicts.length})`}>
        {d.conflicts.length ? (
          <div className="axp-rule-decisions-grid__conflicts" role="list">
            {d.conflicts.map((c) => {
              const other = byId.get(c.id);
              const label = other ? ruleLabel(other) : c.title ? `${c.id} · ${c.title}` : `Rule ${c.id}`;
              const kept = c.kept ?? (other ? other.kept : null);
              return (
                <span key={c.id} role="listitem" className="axp-rule-decisions-grid__conflict">
                  <Button size="sm" tone="quiet" icon="arrow-right" disabled={!other} title={other ? 'Open this rule' : 'Not in this list'} onClick={() => onJump(c.id)}>{label}</Button>
                  {kept !== null && <Chip tone={kept ? 'success' : 'danger'}>{kept ? 'Kept' : 'Not kept'}</Chip>}
                </span>
              );
            })}
          </div>
        ) : <p className="fx-small fx-muted">No conflict with another rule.</p>}
      </Section>
      {d.conflictExplained && (
        <Section title="The conflict">
          <p className="axp-rule-decisions-grid__text">{d.conflictExplained}</p>
        </Section>
      )}
      {(d.whyKept || d.conflicts.length > 0) && (
        <Section title="Why this one was kept">
          <p className="axp-rule-decisions-grid__text">{d.whyKept || 'No reason recorded.'}</p>
        </Section>
      )}
    </div>
  );
}

export interface RuleDecisionsGridProps {
  /** Inside another screen (the rule screen): no page head, the host owns it. */
  embedded?: boolean;
  /** Fix the layout option (shots, a host that wants one); otherwise the setting picks it. */
  layout?: Option['data']['view'];
  /** Rows to show instead of the server's (a host that already has them). */
  rows?: RuleDecision[];
}

export function RuleDecisionsGrid({ embedded, layout: fixed, rows: given }: RuleDecisionsGridProps) {
  const rt = useRuntime();
  const phone = useIsPhone();
  const loaded = useRuleDecisions();
  const picked = useSyncExternalStore((fn) => rt.settings.subscribe(fn), () => String(rt.settings.get(GRID_LAYOUT_KEY) ?? ''), () => '');
  // the pick is one of ./options or a UI Review choice asset of the same layout (…-list, …-by-type, …-by-who)
  const option: Option = GRID_OPTIONS.find((o) => (fixed ? o.data.view === fixed : o.id === picked))
    ?? GRID_OPTIONS.find((o) => !fixed && picked.endsWith(`-${o.data.view}`)) ?? listOption;
  const [groupBy, setGroupBy] = useState<GroupBy | ''>('');
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [who, setWho] = useState<Decider | ''>('');
  const [sort, setSort] = useState<GridSort>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>([]);

  const all = given ?? loaded.rows;
  const byId = useMemo(() => new Map(all.map((d) => [d.id, d] as const)), [all]);
  const types = useMemo(() => [...new Set(all.map((d) => d.type))].sort((a, z) => typeRank(a) - typeRank(z)), [all]);
  const by: GroupBy = groupBy || (option.data.groupBy as GroupBy);

  // DataGrid rows are at least max-content wide: on a phone the title gets a fixed track and wraps, so every row's
  // columns line up; on wider screens it takes the free space.
  const columns: GridColumn<RuleDecision>[] = useMemo(() => [
    { id: 'number', label: '#', width: W(8), sortable: true, sortValue: (d) => d.number || 1e6,
      render: (d) => <span className="fx-mono fx-small">{d.number || ''}</span> },
    { id: 'title', label: 'Rule', fixed: true, width: phone ? W(44) : `minmax(${W(20)}, 1fr)`, sortable: true, sortValue: (d) => d.title.toLowerCase(),
      render: (d) => <span className="axp-rule-decisions-grid__title" title={d.decision || d.title} data-axf-target={`rule:${d.id}`}>{d.title}</span> },
    { id: 'type', label: 'Decision', width: W(26), sortable: true, sortValue: (d) => typeRank(d.type), render: (d) => <TypeChip d={d} /> },
    { id: 'who', label: 'Decided by', width: W(26), sortable: true, sortValue: (d) => d.decidedBy, render: (d) => <DeciderChip who={d.decidedBy} /> },
    { id: 'conflicts', label: 'Conflicts', width: W(20), sortable: true, sortValue: (d) => d.conflicts.length,
      render: (d) => <span className="fx-small">{d.conflicts.length ? d.conflicts.map((c) => c.id).join(', ') : ''}</span> },
    { id: 'at', label: 'Decided', width: W(22), sortable: true, sortValue: (d) => d.decidedAt, render: (d) => <span className="fx-small fx-muted">{day(d.decidedAt)}</span> },
  ], [phone]);

  const shown = useMemo(() => {
    const hit = all.filter((d) => (!type || d.type === type) && (!who || d.decidedBy === who) && matches(d, q));
    const col = sort && columns.find((c) => c.id === sort.col);
    if (!sort || !col?.sortValue) return hit;
    const v = col.sortValue;
    return [...hit].sort((a, z) => { const x = v(a), y = v(z); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [all, type, who, q, sort, columns]);

  const groups = useMemo(() => groupRows(shown, by).map((g) => ({ ...g, groups: [], fixed: true, collapsed: collapsed.includes(g.id) })), [shown, by, collapsed]);

  usePublishPageState(GRID_VIEW, { rules: all.length, shown: shown.length, groupBy: by, layout: option.id, filtered: !!(q || type || who) });

  const toggle = (id: string) => setExpanded((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const jump = (id: string) => {
    setType(''); setWho(''); setQ('');
    setExpanded((x) => (x.includes(id) ? x : [...x, id]));
    window.setTimeout(() => document.querySelector(`[data-axf-grid="${GRID_ID}"] [data-axf-row="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
  };
  const onSort = (col: string | null) => setSort((s) => (!col ? null : s?.col === col ? (s.dir === 1 ? { col, dir: -1 } : null) : { col, dir: 1 }));
  const counts = (pred: (d: RuleDecision) => boolean) => all.filter(pred).length;

  const filters = (
    <div className="axp-rule-decisions-grid__bar">
      <div className="axp-rule-decisions-grid__filters" role="search" aria-label="Rule decisions search and filters">
        <TextField className="axp-rule-decisions-grid__search" label="Search" type="search" placeholder="Rule, decision, reason, rule number…" value={q} onChange={setQ} />
        <SelectField label="Decision" value={type} empty="Every decision" onChange={setType}
          options={types.map((t) => ({ value: t, label: `${typeLabel(t)} (${counts((d) => d.type === t)})` }))} />
        <SelectField label="Decided by" value={who} empty="Brett and Amber" onChange={(v) => setWho(v as Decider | '')}
          options={(['brett', 'amber', 'unknown'] as Decider[]).filter((w) => counts((d) => d.decidedBy === w)).map((w) => ({ value: w, label: `${DECIDER_LABEL[w]} (${counts((d) => d.decidedBy === w)})` }))} />
        <SelectField label="Group by" value={by} onChange={(v) => setGroupBy(v as GroupBy)}
          options={[{ value: 'none', label: 'No groups' }, { value: 'type', label: 'Decision' }, { value: 'who', label: 'Who decided' }]} />
        {!fixed && <SelectField label="Layout" value={option.id} onChange={(v) => { setGroupBy(''); rt.settings.set(GRID_LAYOUT_KEY, v); }}
          options={GRID_OPTIONS.map((o) => ({ value: o.id, label: o.name.replace(/^Rule decisions: /, '') }))} />}
      </div>
      <Button size="sm" tone="ghost" icon="chevron-down" disabled={!shown.length}
        onClick={() => setExpanded(expanded.length ? [] : shown.map((d) => d.id))}>{expanded.length ? 'Collapse all' : 'Expand all'}</Button>
    </div>
  );

  const body = loaded.error && !given ? <EmptyState icon="alert" action={{ label: 'Try again', icon: 'refresh', onClick: () => void loaded.load() }}>{loaded.error}</EmptyState>
    : loaded.loading && !given && !all.length ? <LoadingSkeleton label="Loading rule decisions" />
    : !all.length ? <EmptyState icon="clock">No rule decisions recorded yet. They come from the rule-decisions plugin's seed when it is installed.</EmptyState>
    : (
      <DataGrid<RuleDecision>
        id={GRID_ID} label="Rule decisions" columns={columns} rowId={(d) => d.id} rowLabel={ruleLabel} compact={option.data.dense}
        groups={groups} onToggleGroup={(id) => setCollapsed((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))}
        hidden={phone ? ['number', 'conflicts', 'at'] : []}
        sort={sort} onSort={onSort}
        expanded={expanded} onToggleExpand={toggle}
        renderDetail={(d) => <DecisionDetail d={d} byId={byId} onJump={jump} />}
        rowTone={(d) => TYPE_TONE[d.type] ?? 'muted'}
        rowRef={(d) => ({ kind: 'rule', id: d.number ? String(d.number) : d.id })}
        empty={<EmptyState icon="search" compact>No rule matches this search and these filters.</EmptyState>}
      />
    );

  return (
    <div className="fx-stack axp-rule-decisions-grid" data-layout={option.data.view} data-axf-target="panel:rule-decisions-grid">
      {!embedded && (
        <header className="fx-pagehead">
          <div>
            <p className="fx-eyebrow">Tighten Up Watchdog review · {all.length ? `${shown.length} of ${all.length} rules` : '…'}</p>
            <h1>Rule decisions</h1>
            <p className="fx-muted">Every rule from the review, one row each. Open a row for the decision, what was behind it, the rules it clashed with and why one was kept.</p>
          </div>
        </header>
      )}
      {filters}
      <div className="axp-rule-decisions-grid__grid">{body}</div>
    </div>
  );
}

/** The view the plugin's web entry registers (views: { [GRID_VIEW]: ruleDecisionsGridView }). */
export const ruleDecisionsGridView = { title: 'Rule decisions', icon: 'shield', render: () => <RuleDecisionsGrid /> };
