/**
 * Builds → Model triage (`view:model-triage-settings`, rule 36): the triage gate's automatic / manual setting and its config
 * screen. Automatic = the gate decides every step's model; manual = Brett's pick per step stands (pinned on the step,
 * the gate's explicit override). Opus or Fable only.
 *
 * Top to bottom: the page toolbar (Refresh), the mode (Segmented: Automatic | Manual; Brett's own click), then the
 * config screen: a tree on the left (Builds → steps, and the gate's Rule groups → rules) and a grid on the right (the
 * selected build's steps with Brett's pick, the gate's model and rule, and what each runs on; or the selected group's
 * rules with their switch and model). Framework controls only: TreeView, DataGrid, Segmented, SelectField, Switch.
 *
 * Layouts (setting `model-triage-settings.layout`, UI Review choice set `model-triage-settings-layout`): `split` (tree beside the grid,
 * the default), `picker` (one picker over a full-width grid), `grouped` (tree beside the grid, the steps grouped by the
 * gate's rule that decided them).
 *
 * console-control@1: `view:model-triage-settings`, `setting:model-triage-settings.mode` (automatic | manual), `panel:model-triage-settings.tree`
 * (state and set: the selection, `build:<id>` or `group:<id>`), `grid:model-triage-settings.steps/row:<step>`,
 * `setting:model-triage-settings.pick.<build>.<step>` (opus | fable | auto), `grid:model-triage-settings.rules/row:<rule>`,
 * `setting:model-triage-settings.rule.<rule>.enabled` and `setting:model-triage-settings.rule.<rule>.model`.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Chip, Container, Note, PageToolbar, Segmented, SelectField, SkinScope, Switch, useControlTargets, useIsPhone, usePublishPageState, useRuntime, useToolbarHandlers, type ControlTargetDef } from '@console/axf/react';
import { DataGrid, type GridColumn, type GridGroup } from '@console/axf/libs/datagrid';
import { TreeView, type TreeBranch } from '@console/axf/libs/tree';
import { pluginApi } from '@console/plugins';
import './model-triage.css';

export const PLUGIN_ID = 'ai.amberx.axf.console.model-triage-settings';
export const FOLDER = 'model-triage-settings';
export const VIEW_ID = 'model-triage-settings';
export const LAYOUT_KEY = 'model-triage-settings.layout';
export const LAYOUTS = ['split', 'picker', 'grouped'] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_DEFAULT: Layout = 'split';
type Mode = 'automatic' | 'manual';
type Model = 'opus' | 'fable';
type Pick = Model | 'auto';
const LABEL: Record<string, string> = { opus: 'Opus', fable: 'Fable' };

interface Rule { id: string; title: string; text?: string; enabled: boolean; model: Model; lanes?: string[] }
interface Settings { ok: boolean; mode: Mode; picks: number; line: string; canChange: boolean; gate: { enabled: boolean; rules: Rule[] } | null; gateError?: string; groups: { id: string; label: string; rules: string[] }[] }
interface TreeBuild { id: string; number: string; title: string; status: string; picks: number; stepCount: number; stepsDone: number }
interface TreeDoc { ok: boolean; builds: TreeBuild[]; groups: { id: string; label: string; rules: { id: string; title: string; enabled: boolean; model: Model }[] }[] }
export interface StepRow { build: string; id: string; title: string; status: string; pick: '' | Model; pin: '' | Model; pinBy: string; ours: boolean; gate: '' | Model; rule: string; why: string; runs: '' | Model; open: boolean }
interface BuildDoc { ok: boolean; build: { id: string; number: string; title: string; status: string; closed: boolean }; rows: StepRow[] }
type Sel = { kind: 'build'; id: string; step?: string } | { kind: 'group'; id: string; rule?: string } | null;

const api = pluginApi(FOLDER, 'Model triage', { unavailable: 'The Model triage plugin is switched off or its server part is not running.' });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useLayout(): Layout {
  const rt = useRuntime();
  const [, setTick] = useState(0);
  useEffect(() => rt.settings.onChange(LAYOUT_KEY, () => setTick((t) => t + 1)), [rt]);
  let v: unknown;
  try { v = rt.settings.get(LAYOUT_KEY); } catch { v = undefined; }
  return (LAYOUTS as readonly unknown[]).includes(v) ? (v as Layout) : LAYOUT_DEFAULT;
}

function ModelChip({ model, quiet }: { model: '' | Model; quiet?: boolean }) {
  if (!model) return <span className="fx-small fx-muted">not decided</span>;
  return <Chip tone={quiet ? undefined : model === 'fable' ? 'accent' : 'success'}>{LABEL[model]}</Chip>;
}

/** The mode: Automatic (the gate decides) or Manual (Brett's pick per step stands). */
export function ModeControl({ s, onMode, busy }: { s: Settings | null; onMode: (m: Mode) => void; busy: boolean }) {
  return (
    <Container title="Who picks the model" icon="sliders" className="axp-model-triage__mode">
      <div className="axp-model-triage__moderow" data-axf-target="setting:model-triage-settings.mode" data-mode={s?.mode ?? ''}>
        <Segmented<Mode> label="Model triage mode" value={s?.mode ?? 'automatic'} disabled={!s || !s.canChange || busy} onChange={onMode}
          options={[{ value: 'automatic', label: 'Automatic', icon: 'zap', title: 'The gate decides every step\'s model' }, { value: 'manual', label: 'Manual', icon: 'user', title: 'Brett\'s pick per step stands' }]} />
        <span className="fx-small">{s?.line ?? 'Reading the setting…'}</span>
      </div>
      {s && !s.canChange && <p className="fx-small fx-muted axp-model-triage__flat">Only Brett, signed in as himself, changes the mode and the picks. Everyone can read them.</p>}
    </Container>
  );
}

function stepColumns(phone: boolean, canChange: boolean, mode: Mode, onPick: (r: StepRow, p: Pick) => void): GridColumn<StepRow>[] {
  const w = (wide: number, narrow: number) => `calc(var(--fx-font-size) * ${phone ? narrow : wide})`;
  return [
    { id: 'step', label: 'Step', width: w(15, 10), fixed: true, render: (r) => <span className="axp-model-triage__cell"><b>{r.id}</b><span className="fx-small fx-muted">{r.title || 'No title'}</span></span> },
    { id: 'gate', label: 'Gate', width: w(7, 6), sortable: true, sortValue: (r) => r.gate, render: (r) => <span className="axp-model-triage__cell"><ModelChip model={r.gate} quiet /><span className="fx-small fx-muted">{r.rule || '—'}</span></span> },
    { id: 'pick', label: 'Brett\'s pick', width: w(11, 11), render: (r) => (
      <span data-axf-target={`setting:model-triage-settings.pick.${r.build}.${r.id}`}>
        <Segmented<Pick> size="sm" label={`Brett's pick for ${r.id}`} value={r.pick || 'auto'} disabled={!canChange || !r.open} onChange={(v) => onPick(r, v)}
          options={[{ value: 'auto', label: mode === 'manual' ? 'Gate' : 'None', title: mode === 'manual' ? 'No pick: the gate decides' : 'No pick' }, { value: 'opus', label: 'Opus' }, { value: 'fable', label: 'Fable' }]} />
      </span>
    ) },
    { id: 'runs', label: 'Runs on', width: w(5, 5), sortable: true, sortValue: (r) => r.runs, render: (r) => <ModelChip model={r.runs} /> },
  ];
}

function ruleColumns(phone: boolean, onRule: (r: Rule, edit: { enabled?: boolean; model?: Model }) => void): GridColumn<Rule>[] {
  const w = (wide: number, narrow: number) => `calc(var(--fx-font-size) * ${phone ? narrow : wide})`;
  return [
    { id: 'on', label: 'On', width: w(5, 4), render: (r) => <span data-axf-target={`setting:model-triage-settings.rule.${r.id}.enabled`}><Switch label={`${r.title} on`} hideLabel checked={r.enabled} onChange={(v) => onRule(r, { enabled: v })} /></span> },
    { id: 'rule', label: 'Rule', width: w(22, 12), fixed: true, render: (r) => <span className="axp-model-triage__cell"><b>{r.title}</b>{!phone && <span className="fx-small fx-muted">{r.text}</span>}</span> },
    { id: 'model', label: 'Sends to', width: w(9, 7), render: (r) => (
      <span data-axf-target={`setting:model-triage-settings.rule.${r.id}.model`}>
        <Segmented<Model> size="sm" label={`${r.title} sends work to`} value={r.model} onChange={(v) => onRule(r, { model: v })} options={[{ value: 'opus', label: 'Opus' }, { value: 'fable', label: 'Fable' }]} />
      </span>
    ) },
  ];
}

export function ModelTriageView() {
  const layout = useLayout();
  const phone = useIsPhone();
  const [s, setS] = useState<Settings | null>(null);
  const [tree, setTree] = useState<TreeDoc | null>(null);
  const [builds, setBuilds] = useState<Record<string, BuildDoc>>({});
  const [sel, setSel] = useState<Sel>(null);
  const [open, setOpen] = useState<string[]>(['builds']);
  const [error, setError] = useState('');
  const [say, setSay] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);

  const loadBuild = useCallback(async (id: string) => {
    try { const d = await api.call<BuildDoc>(`build/${encodeURIComponent(id)}`); setBuilds((cur) => ({ ...cur, [id]: d })); } catch (e) { setError(message(e)); }
  }, []);
  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([api.call<Settings>('settings'), api.call<TreeDoc>('tree')]);
      setS(a); setTree(b); setError('');
      setSel((cur) => cur ?? (b.builds[0] ? { kind: 'build', id: b.builds[0].id } : b.groups[0] ? { kind: 'group', id: b.groups[0].id } : null));
    } catch (e) { setError(message(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (sel?.kind === 'build' && !builds[sel.id]) void loadBuild(sel.id); }, [sel, builds, loadBuild]);
  // the selected build or group opens in the tree, so its steps or rules show under it
  useEffect(() => { if (!sel) return; const id = `${sel.kind}:${sel.id}`; const top = sel.kind === 'build' ? 'builds' : 'groups'; setOpen((o) => [...new Set([...o, top, id])]); }, [sel?.kind, sel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const setMode = useCallback(async (mode: Mode) => {
    setBusy(true);
    try { const r = await api.post<{ message: string }>('settings', { mode }); setSay(r.message); setBuilds({}); await load(); } catch (e) { setSay(message(e)); } finally { setBusy(false); }
  }, [load]);
  const setPick = useCallback(async (r: StepRow, pick: Pick) => {
    try { const a = await api.post<{ message: string }>('pick', { build: r.build, step: r.id, model: pick }); setSay(a.message); await Promise.all([loadBuild(r.build), load()]); } catch (e) { setSay(message(e)); }
  }, [load, loadBuild]);
  const editRule = useCallback(async (r: Rule, edit: { enabled?: boolean; model?: Model }) => {
    try { await api.post('rule', { id: r.id, ...edit }); setSay(`${r.title}: ${edit.enabled === undefined ? `sends work to ${LABEL[edit.model ?? r.model]}` : edit.enabled ? 'on' : 'off'}.`); await load(); } catch (e) { setSay(message(e)); }
  }, [load]);

  const rules = s?.gate?.rules ?? [];
  const groupRules = (gid: string) => { const ids = s?.groups.find((g) => g.id === gid)?.rules ?? []; return rules.filter((r) => ids.includes(r.id)); };
  const cur = sel?.kind === 'build' ? builds[sel.id] : null;

  const branches = useMemo<TreeBranch[]>(() => [
    { id: 'builds', label: `Builds (${tree?.builds.length ?? 0})`, icon: 'layers', fixed: true, collapsed: !open.includes('builds'), leaves: [],
      branches: (tree?.builds ?? []).map((b) => ({ id: `build:${b.id}`, label: b.number ? `${b.number} ${b.title || b.id}` : b.title || b.id, icon: 'box', fixed: true, collapsed: !open.includes(`build:${b.id}`),
        meta: b.picks ? `${b.picks} picked` : `${b.stepCount} steps`, progress: b.stepCount ? (100 * b.stepsDone) / b.stepCount : undefined, branches: [],
        leaves: (builds[b.id]?.rows ?? []).map((r) => ({ id: `step:${b.id}:${r.id}`, label: `${r.id} ${r.title}`.trim(), icon: 'file', meta: r.runs ? LABEL[r.runs] : '' })) })) },
    { id: 'groups', label: 'Rule groups', icon: 'list', fixed: true, collapsed: !open.includes('groups'), leaves: [],
      branches: (s?.groups ?? []).map((g) => ({ id: `group:${g.id}`, label: g.label, icon: 'folder', fixed: true, collapsed: !open.includes(`group:${g.id}`), branches: [],
        leaves: groupRules(g.id).map((r) => ({ id: `rule:${g.id}:${r.id}`, label: r.title, icon: r.enabled ? 'check' : 'minus', meta: LABEL[r.model] })) })) },
  ], [tree, builds, s, open]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectId = useCallback((id: string) => {
    const [kind, a = '', b = ''] = id.split(':');
    if (kind === 'build') setSel({ kind: 'build', id: a });
    else if (kind === 'step') setSel({ kind: 'build', id: a, step: b });
    else if (kind === 'group') setSel({ kind: 'group', id: a });
    else if (kind === 'rule') setSel({ kind: 'group', id: a, rule: b });
  }, []);
  const toggle = useCallback((id: string) => { setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id])); if (id.startsWith('build:')) { const b = id.slice(6); if (!builds[b]) void loadBuild(b); } }, [builds, loadBuild]);
  const selKey = sel ? `${sel.kind}:${sel.id}` : '';

  usePublishPageState(VIEW_ID, { mode: s?.mode ?? '', picks: s?.picks ?? 0 });
  useToolbarHandlers(VIEW_ID, { 'model-triage-settings.refresh': async () => { setBuilds({}); await load(); return { mode: s?.mode ?? '' }; } });
  const targets = useMemo<ControlTargetDef[]>(() => [
    { address: 'setting:model-triage-settings.mode', kind: 'setting', label: 'Model triage mode', keywords: ['model triage', 'automatic', 'manual', 'model pick', 'rule 36'], detail: 'automatic: the gate decides; manual: Brett\'s pick per step stands',
      get: () => s?.mode ?? null, set: (v) => setMode(String(v) === 'manual' ? 'manual' : 'automatic'), isDisabled: () => !s?.canChange },
    { address: 'panel:model-triage-settings.tree', kind: 'panel', label: 'Model triage tree', can: ['open', 'state', 'focus', 'scroll', 'set'], keywords: ['builds', 'steps', 'rule groups'],
      get: () => selKey, set: (v) => selectId(String(v)), state: () => ({ builds: tree?.builds.map((b) => b.id) ?? [], groups: s?.groups.map((g) => g.id) ?? [] }) },
    ...(cur?.rows ?? []).map<ControlTargetDef>((r) => ({ address: `setting:model-triage-settings.pick.${r.build}.${r.id}`, kind: 'setting', label: `Model pick for ${r.build} ${r.id}`, get: () => r.pick || 'auto', set: (v) => setPick(r, (['opus', 'fable'].includes(String(v)) ? String(v) : 'auto') as Pick), isDisabled: () => !s?.canChange || !r.open })),
    ...rules.flatMap<ControlTargetDef>((r) => [
      { address: `setting:model-triage-settings.rule.${r.id}.enabled`, kind: 'setting', label: `${r.title} rule on`, get: () => r.enabled, set: (v) => editRule(r, { enabled: v === true || v === 'on' || v === 'true' }) },
      { address: `setting:model-triage-settings.rule.${r.id}.model`, kind: 'setting', label: `${r.title} rule model`, get: () => r.model, set: (v) => editRule(r, { model: String(v).toLowerCase() === 'opus' ? 'opus' : 'fable' }) },
    ]),
  ], [s, tree, cur, rules, selKey, setMode, setPick, editRule, selectId]);
  useControlTargets(targets, `${s?.mode}:${selKey}:${cur?.rows.length ?? 0}:${rules.map((r) => `${r.enabled}${r.model}`).join('')}`);

  const stepGroups = (d: BuildDoc): GridGroup<StepRow>[] => {
    if (layout !== 'grouped') return [{ id: d.build.id, title: `${d.build.number ? `${d.build.number} ` : ''}${d.build.title || d.build.id}`, rows: d.rows, groups: [], fixed: true }];
    const by = new Map<string, StepRow[]>();
    for (const r of d.rows) { const k = r.pick && r.pin === r.pick ? 'Brett\'s pick' : r.rule || 'Not decided yet'; by.set(k, [...(by.get(k) ?? []), r]); }
    return [...by.entries()].map(([k, rows]) => ({ id: `rule-${k}`, title: `${k} (${rows.length})`, rows, groups: [] }));
  };
  const grid = sel?.kind === 'build' ? (
    cur ? (
      <DataGrid<StepRow> id="model-triage-settings.steps" label="Steps and their models" compact={phone} groups={stepGroups(cur)} columns={phone ? stepColumns(phone, !!s?.canChange, s?.mode ?? 'automatic', setPick).filter((c) => c.id !== 'gate') : stepColumns(phone, !!s?.canChange, s?.mode ?? 'automatic', setPick)}
        rowId={(r) => r.id} rowLabel={(r) => `${r.id} ${r.title}: runs on ${r.runs || 'not decided'}`} hidden={[]} selected={sel.step ?? null} rowTone={(r) => (!r.open ? 'muted' : r.pick ? 'accent' : '')}
        expanded={expanded} onToggleExpand={(id) => setExpanded((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]))} renderDetail={(r) => <p className="fx-small axp-model-triage__detail">{r.why || 'The gate has not decided this step yet.'}{r.pin ? ` Pinned to ${LABEL[r.pin]} by ${r.pinBy || 'someone'}.` : ''}</p>}
        empty={<p className="fx-muted">This build has no steps yet.</p>} />
    ) : <p className="fx-small fx-muted">Reading the steps…</p>
  ) : sel?.kind === 'group' ? (
    <DataGrid<Rule> id="model-triage-settings.rules" label="Triage rules" compact={phone} groups={[{ id: sel.id, title: s?.groups.find((g) => g.id === sel.id)?.label ?? sel.id, rows: groupRules(sel.id), groups: [], fixed: true }]}
      columns={ruleColumns(phone, editRule)} rowId={(r) => r.id} rowLabel={(r) => `${r.title}: ${r.enabled ? 'on' : 'off'}, ${LABEL[r.model]}`} hidden={[]} selected={sel.rule ?? null} rowTone={(r) => (r.enabled ? '' : 'muted')} empty={<p className="fx-muted">No rules in this group.</p>} />
  ) : <p className="fx-small fx-muted">Pick a build or a rule group.</p>;

  const pickerOptions = [
    ...(tree?.builds ?? []).map((b) => ({ value: `build:${b.id}`, label: `${b.number ? `${b.number} ` : ''}${b.title || b.id}` })),
    ...(s?.groups ?? []).map((g) => ({ value: `group:${g.id}`, label: `Rules: ${g.label}` })),
  ];

  return (
    <SkinScope kind="plugin" id={PLUGIN_ID} className={`axp-model-triage is-layout-${layout}`} attrs={{ 'data-axf-target': `view:${VIEW_ID}`, 'data-layout': layout }}>
      <header className="fx-pagehead">
        <div>
          <p className="fx-eyebrow">Builds</p>
          <h1>Model triage</h1>
          <p className="fx-muted">Which model each step runs on: the gate decides, or Brett picks per step. Opus or Fable only.</p>
        </div>
      </header>
      <PageToolbar view={VIEW_ID} />
      {error && <Note tone="warning"><b>Model triage did not answer</b>: {error}</Note>}
      {s?.gateError && <Note tone="warning"><b>The gate's rules could not be read</b>: {s.gateError}</Note>}
      <ModeControl s={s} onMode={(m) => void setMode(m)} busy={busy} />
      {say && <p className="fx-small axp-model-triage__say" role="status">{say}</p>}
      <div className="axp-model-triage__body">
        {layout === 'picker' ? (
          <Container title="Builds and rules" icon="list" className="axp-model-triage__side">
            <SelectField label="Show" value={selKey} onChange={selectId} options={pickerOptions} empty="Pick a build or a rule group" />
          </Container>
        ) : (
          <Container title="Builds and rules" icon="list" className="axp-model-triage__side">
            <div data-axf-target="panel:model-triage-settings.tree" className="axp-model-triage__tree">
              <TreeView label="Builds and rule groups" branches={branches} selected={{ branch: selKey, leaf: sel?.kind === 'build' && sel.step ? `step:${sel.id}:${sel.step}` : sel?.kind === 'group' && sel.rule ? `rule:${sel.id}:${sel.rule}` : null }}
                onToggle={toggle} onSelectBranch={(id) => { if (id === 'builds' || id === 'groups') toggle(id); else { selectId(id); if (!open.includes(id)) toggle(id); } }} onSelectLeaf={(id) => selectId(id)} />
            </div>
          </Container>
        )}
        <Container title={sel?.kind === 'group' ? 'Triage rules' : 'Steps and picks'} icon={sel?.kind === 'group' ? 'sliders' : 'layers'} className="axp-model-triage__main">
          {grid}
        </Container>
      </div>
    </SkinScope>
  );
}
