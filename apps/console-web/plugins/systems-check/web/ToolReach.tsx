/**
 * Tool reach (Settings → Plugins → Systems check): can every console tool be reached through axHub, and what does each
 * plugin command get when it runs through the general door (plugin_run)?
 *
 * Top row: tools the console's MCP serves against what axHub lists for it, and the names axHub leaves out
 * (GET /api/plugins/systems-check/tool-reach → {served, listed, missing: [...], missingCount, checkedAt, since?, ok,
 * error?}; `?force=1` measures now). Below: a DataGrid of every plugin command with its effect, tags and the policy the
 * general door gives it (GET /api/command-policy → {items: [{plugin, command, title, tool, effect, tags, why, policy,
 * policyWhy, route? | action?}], policies, counts, hold, total}), filterable by plugin and by policy. Both routes only
 * read. A route that is not there yet (404) shows a plain empty state in its place.
 *
 * Policies as words: allow (a read), at once (a write that is not held), veto (a write held for the countdown),
 * approval (the route's `confirm`: a delete, an irreversible or an unreadable command).
 *
 * Layouts (UI Review choice set `tool-reach-layout`; the container assets in assets/container carry the same ids, the
 * console keeps the pick in local storage under `tool-reach-layout`):
 *   counts     count tiles on top, plugin and policy pickers, one flat list (its first 200 rows until "Show all")
 *   by-plugin  a one-line count strip, the list grouped by plugin (folded until one is opened or picked)
 *   by-policy  a one-line count strip, a policy switch with counts, the list grouped by policy, approval first
 * On a phone every layout keeps two columns (command, policy); a row opens to the rest.
 *
 * Console-control targets: panel:systems-check.tool-reach (the panel), setting:tool-reach-plugin and
 * setting:tool-reach-policy (the filters), button:check-tool-reach, button:tool-reach-show-all, grid:systems-check.tool-reach with its rows.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Chip, Note, Segmented, SelectField, useControlTarget, useIsPhone, useRuntime } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridGroup } from '@console/axf/libs/datagrid';
import * as api from '@console/api';
import './tool-reach.css';

export interface ToolReachAnswer {
  served: number | null; listed: number | null; missing: string[]; missingCount: number; checkedAt: string | null;
  since?: string; ok: boolean | null; error?: string; reported?: number; stale?: boolean; samples?: Record<string, string>;
}
export interface PolicyRow {
  plugin: string; command: string; title: string; tool: string; enabled?: boolean; route?: string; action?: string;
  effect: string; tags: string[]; why: string; policy: string; policyWhy: string;
}
export interface PolicyAnswer { ok: boolean; hold?: string; total?: number; message?: string; items: PolicyRow[] }

export const TOOL_REACH_LAYOUTS = ['counts', 'by-plugin', 'by-policy'] as const;
export type ToolReachLayout = typeof TOOL_REACH_LAYOUTS[number];
export const TOOL_REACH_LAYOUT_KEY = 'tool-reach-layout';
const LAYOUT_DEFAULT: ToolReachLayout = 'counts';
/** Rows the flat list draws before "Show all". */
const FLAT_FIRST = 200;

const T = 'Tool reach';
const PANEL = 'panel:systems-check.tool-reach';
const GRID = 'systems-check.tool-reach';
type Tone = 'accent' | 'success' | 'warning' | 'danger';
/** The four policies, the strictest first (the order the by-policy layout lists them in). */
const POLICIES: { id: string; label: string; tone: Tone; rowTone: string; what: string }[] = [
  { id: 'confirm', label: 'approval', tone: 'danger', rowTone: 'danger', what: 'asks you to approve it first' },
  { id: 'veto', label: 'veto', tone: 'warning', rowTone: 'warning', what: 'runs after the veto countdown unless you stop it' },
  { id: 'at-once', label: 'at once', tone: 'accent', rowTone: 'muted', what: 'a write that runs at once' },
  { id: 'allow', label: 'allow', tone: 'success', rowTone: 'muted', what: 'a read: runs at once' },
];
const policyOf = (id: string) => POLICIES.find((p) => p.id === id);
const policyLabel = (id: string) => policyOf(id)?.label ?? id;
const EFFECT_TONE: Record<string, Tone | undefined> = { delete: 'danger', irreversible: 'danger', unknown: 'warning', write: 'accent' };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const when = (iso: string | null | undefined) => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; };
const rowKey = (r: PolicyRow) => `${r.plugin}/${r.command}`;

/** GET a console route. `null` = the route is not there yet (404 / 405); anything else that fails throws its reason. */
async function read<T>(url: string): Promise<T | null> {
  const headers = new Headers();
  const t = api.getToken();
  if (t) headers.set('authorization', `Bearer ${t}`);
  const r = await fetch(url, { headers, cache: 'no-store' });
  if (r.status === 404 || r.status === 405) return null;
  const j = (await r.json().catch(() => null)) as (T & { detail?: unknown }) | null;
  if (!r.ok || !j || typeof j !== 'object') throw new Error(typeof j?.detail === 'string' ? j.detail : r.statusText || `HTTP ${r.status}`);
  return j;
}
type Loaded<T> = { state: 'loading' } | { state: 'absent' } | { state: 'error'; error: string } | { state: 'ok'; data: T };
const settle = <T,>(p: Promise<T | null>): Promise<Loaded<T>> => p.then(
  (data): Loaded<T> => (data === null ? { state: 'absent' } : { state: 'ok', data }),
  (e: Error): Loaded<T> => ({ state: 'error', error: e.message }),
);

function readLayout(): ToolReachLayout {
  const v = api.readLocal<string>(TOOL_REACH_LAYOUT_KEY, LAYOUT_DEFAULT);
  return (TOOL_REACH_LAYOUTS as readonly string[]).includes(v) ? (v as ToolReachLayout) : LAYOUT_DEFAULT;
}

/* ---------------------------------------------------------------- the top row: console against axHub */

function Reach({ reach, tiles, busy, onCheck }: { reach: Loaded<ToolReachAnswer>; tiles: boolean; busy: boolean; onCheck: () => void }) {
  const check = <Button id="check-tool-reach" size="sm" tone="quiet" icon="refresh" disabled={busy} title="Compare the console's tools with axHub's list now" onClick={onCheck}>{busy ? 'Checking…' : 'Check again'}</Button>;
  if (reach.state === 'loading') return <p className="fx-muted fx-small">Loading…</p>;
  if (reach.state === 'absent') return <p className="fx-muted fx-small axp-systems-check-reach__empty">No tool count yet: this console does not compare its tools with axHub's list.</p>;
  if (reach.state === 'error') return <div className="axp-systems-check-reach__head" role="toolbar" aria-label="Tool reach"><Note tone="danger" className="fx-grow">{reach.error}</Note>{check}</div>;
  const m = reach.data;
  const missing = Array.isArray(m.missing) ? m.missing : [];
  const n = Math.max(Number(m.missingCount) || 0, missing.length);
  const num = (v: number | null) => (typeof v === 'number' ? String(v) : '?');
  const tone: Tone = m.ok === null ? 'warning' : n ? 'danger' : 'success';
  const verdict = m.ok === null ? 'not compared' : n ? `${n} missing` : 'none missing';
  const stats: [string, string, string][] = [['served', 'Console serves', num(m.served)], ['listed', 'axHub lists', num(m.listed)], ['missing', 'Missing from axHub', m.ok === null ? '?' : String(n)]];
  return (
    <>
      {tiles ? (
        <div className="axp-systems-check-reach__tiles">
          {stats.map(([id, label, value]) => (
            <div key={id} className={`axp-systems-check-reach__tile${id === 'missing' ? ` is-${tone}` : ''}`}>
              <span className="fx-small fx-muted">{label}</span>
              <strong className="axp-systems-check-reach__num">{value}</strong>
            </div>
          ))}
        </div>
      ) : null}
      <div className="axp-systems-check-reach__head" role="toolbar" aria-label="Tool reach">
        {!tiles && <span className="axp-systems-check-reach__line">Console serves <strong>{num(m.served)}</strong> tools, axHub lists <strong>{num(m.listed)}</strong></span>}
        <Chip tone={tone}>{verdict}</Chip>
        <span className="fx-small fx-muted fx-grow">{m.checkedAt ? `Checked ${when(m.checkedAt)}` : 'Not checked yet'}{n && m.since ? ` · missing since ${when(m.since)}` : ''}</span>
        {check}
      </div>
      {m.error && <Note tone="warning">Couldn't compare the two lists: {m.error}</Note>}
      {m.stale && <Note tone="info">axHub answered from its saved list: it couldn't reach the console when it last looked.</Note>}
      {n > 0 && (
        <div className="axp-systems-check-reach__missing">
          <span className="fx-small fx-muted">{missing.length ? 'axHub does not list these, so they only run through the general door (plugin_run):' : 'axHub lists fewer tools than the console serves, but did not say which it left out.'}</span>
          {missing.length > 0 && <ul className="axp-systems-check-reach__names" aria-label="Tools missing from axHub">{missing.map((name) => <li key={name} className="fx-mono fx-small">{name}</li>)}</ul>}
        </div>
      )}
    </>
  );
}

/* ---------------------------------------------------------------- the panel */

export function ToolReachPanel({ layout: fixed }: { layout?: ToolReachLayout } = {}) {
  const rt = useRuntime();
  const phone = useIsPhone();
  const layout = fixed ?? readLayout();
  const [reach, setReach] = useState<Loaded<ToolReachAnswer>>({ state: 'loading' });
  const [policy, setPolicy] = useState<Loaded<PolicyAnswer>>({ state: 'loading' });
  const [busy, setBusy] = useState(false);
  const [plugin, setPlugin] = useState('');
  const [pol, setPol] = useState('');
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);

  const loadReach = useCallback(async (force = false) => {
    setBusy(true);
    setReach(await settle(read<ToolReachAnswer>(`/api/plugins/systems-check/tool-reach${force ? '?force=1' : ''}`)));
    setBusy(false);
  }, []);
  useEffect(() => {
    void loadReach();
    void settle(read<PolicyAnswer>('/api/command-policy')).then(setPolicy);
  }, [loadReach]);

  const items = useMemo(() => (policy.state === 'ok' && Array.isArray(policy.data.items) ? policy.data.items.filter((r) => r && typeof r.plugin === 'string' && typeof r.command === 'string') : []), [policy]);
  const plugins = useMemo(() => [...new Set(items.map((r) => r.plugin))].sort((a, b) => a.localeCompare(b)), [items]);
  const inPlugin = useMemo(() => (plugin ? items.filter((r) => r.plugin === plugin) : items), [items, plugin]);
  const rows = useMemo(() => (pol ? inPlugin.filter((r) => r.policy === pol) : inPlugin), [inPlugin, pol]);
  const count = (id: string) => inPlugin.filter((r) => r.policy === id).length;

  const setTarget = useControlTarget({ address: PANEL, kind: 'panel', label: T, keywords: ['tools', 'axhub', 'missing tools', 'policy', 'veto', 'approval', 'general door', 'plugin_run'],
    open: () => rt.dispatch('settings.open:systems-check'),
    get: () => ({ reach: reach.state === 'ok' ? reach.data : reach.state, commands: items.length, shown: rows.length, plugin, policy: pol, layout }) });
  const setPluginTarget = useControlTarget({ address: 'setting:tool-reach-plugin', kind: 'setting', label: 'Tool reach: plugin filter', get: () => plugin,
    set: (v) => { const id = String(v ?? ''); if (id && !plugins.includes(id)) return `no plugin ${id} in the list`; setPlugin(id); return undefined; } });
  const setPolicyTarget = useControlTarget({ address: 'setting:tool-reach-policy', kind: 'setting', label: 'Tool reach: policy filter', get: () => pol,
    set: (v) => { const w = String(v ?? '').trim().toLowerCase(); const p = POLICIES.find((x) => x.id === w || x.label === w); if (w && !p) return `policy is one of ${POLICIES.map((x) => x.label).join(', ')}`; setPol(p?.id ?? ''); return undefined; } });

  const policyChip = (r: PolicyRow) => <span title={r.policyWhy}><Chip tone={policyOf(r.policy)?.tone}>{policyLabel(r.policy)}</Chip></span>;
  const effectChip = (r: PolicyRow) => <span title={r.why}><Chip tone={EFFECT_TONE[r.effect]}>{r.effect}</Chip></span>;
  const tags = (r: PolicyRow, none: ReactNode = null) => (r.tags?.length ? <span className="axp-systems-check-reach__tags">{r.tags.map((t) => <Chip key={t} tone="warning">{t}</Chip>)}</span> : none);
  const all: GridColumn<PolicyRow>[] = [
    { id: 'command', label: 'Command', fixed: true, width: 'minmax(calc(var(--fx-font-size) * 9), 2fr)', sortValue: (r) => r.title || r.command,
      render: (r) => (
        <span className="axp-systems-check-reach__cmd" title={`${r.plugin}/${r.command}`}>
          <span className="axp-systems-check-reach__clip">{r.title || r.command}</span>
          <span className="axp-systems-check-reach__clip fx-mono fx-small fx-muted">{layout === 'by-plugin' ? r.command : `${r.plugin}/${r.command}`}</span>
        </span>
      ) },
    { id: 'plugin', label: 'Plugin', width: 'minmax(calc(var(--fx-font-size) * 7), 1fr)', sortValue: (r) => r.plugin,
      render: (r) => <span className="axp-systems-check-reach__clip fx-small" title={r.plugin}>{r.plugin}</span> },
    { id: 'effect', label: 'Effect', width: 'calc(var(--fx-font-size) * 8)', sortValue: (r) => r.effect, render: effectChip },
    { id: 'tags', label: 'Tags', width: 'calc(var(--fx-font-size) * 10)', sortValue: (r) => (r.tags ?? []).join(' '), render: (r) => tags(r) },
    { id: 'policy', label: 'Policy', fixed: true, width: 'calc(var(--fx-font-size) * 7)', sortValue: (r) => policyLabel(r.policy), render: policyChip },
  ];
  const off = phone ? ['plugin', 'effect', 'tags'] : layout === 'by-plugin' ? ['plugin'] : [];
  const cols = all.filter((c) => !off.includes(c.id));

  // The flat list draws its first rows only until the rest is asked for: every row is a control target.
  const more = layout === 'counts' && !showAll && rows.length > FLAT_FIRST;
  const group = (id: string, title: string, list: PolicyRow[], open: boolean, counts?: ReactNode): GridGroup<PolicyRow> =>
    ({ id, title, rows: list, groups: [], counts, collapsed: folded[id] ?? !open });
  const groups: GridGroup<PolicyRow>[] = layout === 'by-plugin'
    ? plugins.filter((p) => !plugin || p === plugin).map((p) => {
      const list = rows.filter((r) => r.plugin === p);
      const held = POLICIES.slice(0, 2).map((x) => ({ x, n: list.filter((r) => r.policy === x.id).length })).filter((c) => c.n);
      return group(`plugin:${p}`, p, list, !!plugin || plugins.length === 1,
        <span className="axp-systems-check-reach__tags"><span className="fx-small fx-muted">{plural(list.length, 'command')}</span>{held.map(({ x, n }) => <Chip key={x.id} tone={x.tone}>{n} {x.label}</Chip>)}</span>);
    }).filter((g) => g.rows.length)
    : layout === 'by-policy'
      ? POLICIES.map((x) => group(`policy:${x.id}`, `${x.label}: ${x.what}`, rows.filter((r) => r.policy === x.id), x.id === 'confirm' || x.id === 'veto' || !!pol,
        <span className="fx-small fx-muted">{plural(rows.filter((r) => r.policy === x.id).length, 'command')}</span>)).filter((g) => g.rows.length)
      : [{ id: 'commands', title: more ? `${FLAT_FIRST} of ${plural(rows.length, 'command')}` : plural(rows.length, 'command'), rows: more ? rows.slice(0, FLAT_FIRST) : rows, groups: [], fixed: true }];

  const pluginPick = (
    <div className="axp-systems-check-reach__pick" ref={setPluginTarget} data-axf-target="setting:tool-reach-plugin">
      <SelectField label="Plugin" value={plugin} empty={`Every plugin (${plugins.length})`} options={plugins.map((p) => ({ value: p, label: p }))} onChange={setPlugin} />
    </div>
  );
  const policyPick = layout === 'by-policy' ? (
    <div className="axp-systems-check-reach__seg" ref={setPolicyTarget} data-axf-target="setting:tool-reach-policy">
      <Segmented size="sm" label="Policy" value={pol} onChange={setPol}
        options={[{ value: '', label: `All ${inPlugin.length}` }, ...POLICIES.map((x) => ({ value: x.id, label: `${x.label} ${count(x.id)}`, title: x.what }))]} />
    </div>
  ) : (
    <div className="axp-systems-check-reach__pick" ref={setPolicyTarget} data-axf-target="setting:tool-reach-policy">
      <SelectField label="Policy" value={pol} empty={`Every policy (${inPlugin.length})`} options={POLICIES.map((x) => ({ value: x.id, label: `${x.label} (${count(x.id)})` }))} onChange={setPol} />
    </div>
  );

  return (
    <div className={`axp-systems-check-reach is-layout-${layout}`} ref={setTarget} data-axf-target={PANEL} data-layout={layout}>
      <Reach reach={reach} tiles={layout === 'counts'} busy={busy} onCheck={() => void loadReach(true)} />
      <h4 className="axp-systems-check-h">Through the general door</h4>
      {policy.state === 'loading' && <p className="fx-muted fx-small">Loading…</p>}
      {policy.state === 'absent' && <p className="fx-muted fx-small axp-systems-check-reach__empty">No command policies yet: this console does not answer what each command gets through the general door.</p>}
      {policy.state === 'error' && <Note tone="danger">{policy.error}</Note>}
      {policy.state === 'ok' && (
        <>
          {policy.data.message && <Note tone="warning">{policy.data.message}</Note>}
          <p className="fx-small fx-muted axp-systems-check-reach__say">
            What each plugin command gets when it runs through plugin_run. {policy.data.hold === 'all' ? 'Every write is held for the veto countdown.' : 'Only VPS writes and account switches are held for the veto countdown; other writes run at once.'} Deletes and irreversible commands ask for approval.
          </p>
          <div className="axp-systems-check-reach__filters" role="toolbar" aria-label="Filter commands">
            {pluginPick}
            {policyPick}
            {(plugin || pol) && <Button size="sm" tone="quiet" icon="x" onClick={() => { setPlugin(''); setPol(''); }}>Clear filters</Button>}
          </div>
          {rows.length ? (
            <div className="axp-systems-check-reach__grid">
              <DataGrid<PolicyRow> id={GRID} label="Plugin commands through the general door" dataset={false} compact={phone}
                groups={groups} columns={cols} rowId={rowKey} rowLabel={(r) => `${r.plugin}/${r.command}: ${policyLabel(r.policy)}`} hidden={[]}
                rowTone={(r) => policyOf(r.policy)?.rowTone ?? 'muted'}
                onToggleGroup={(id) => setFolded((f) => ({ ...f, [id]: !(f[id] ?? groups.find((g) => g.id === id)?.collapsed ?? false) }))}
                expanded={expanded} onToggleExpand={(id) => setExpanded((e) => (e.includes(id) ? e.filter((x) => x !== id) : [...e, id]))}
                onRowClick={(r) => setExpanded((e) => (e.includes(rowKey(r)) ? e.filter((x) => x !== rowKey(r)) : [...e, rowKey(r)]))}
                renderDetail={(r) => (
                  <dl className="axp-systems-check-reach__detail">
                    <dt>Policy</dt><dd>{policyChip(r)} <span className="fx-small">{r.policyWhy}</span></dd>
                    <dt>Effect</dt><dd>{effectChip(r)} <span className="fx-small">{r.why}</span></dd>
                    <dt>Tags</dt><dd>{tags(r, <span className="fx-small fx-muted">none</span>)}</dd>
                    <dt>Plugin</dt><dd className="fx-small">{r.plugin}{r.enabled === false ? ' (switched off)' : ''}</dd>
                    {r.tool && <><dt>Typed tool</dt><dd className="fx-mono fx-small">{r.tool}</dd></>}
                    {(r.route || r.action) && <><dt>{r.route ? 'Route' : 'Action'}</dt><dd className="fx-mono fx-small">{r.route ?? r.action}</dd></>}
                  </dl>
                )} />
            </div>
          ) : null}
          {more && <div className="axp-systems-check-reach__head" role="toolbar" aria-label="More commands"><Button id="tool-reach-show-all" size="sm" tone="quiet" icon="list" onClick={() => setShowAll(true)}>Show all {rows.length} commands</Button><span className="fx-small fx-muted">or pick a plugin or a policy above</span></div>}
          {rows.length ? null : <p className="fx-muted fx-small axp-systems-check-reach__empty">{items.length ? 'No command matches these filters.' : 'No plugin commands are registered.'}</p>}
        </>
      )}
    </div>
  );
}
