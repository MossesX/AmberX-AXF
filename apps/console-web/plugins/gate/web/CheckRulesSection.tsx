/**
 * CI conventions (read-only) under the Build rules tab: every rule the CI checks enforce (check-rules@1, generated from the
 * axf-check@1 header of each check script, so it cannot drift from CI), from GET /api/plugins/build-orchestrator/check-rules.
 * A row per rule: the rule text, the path or pattern it is about, the check id and the command CI runs; rows are grouped
 * by path or pattern in the framework DataGrid (`grid:gate.check-rules`, rows `grid:gate.check-rules/row:<id>`).
 * Search narrows the rows; the Path box asks the server what a step touching that path must pass (`?paths=<path>`, the
 * same selection the pre-flight makes) and lists those checks and the generators whose output the step commits.
 * console-control@1 (under `view:gate/tab:gate.tabs=build-rules`): the section `panel:gate.check-rules`
 * (data-axf-target), its boxes `panel:gate.check-rules/setting:check-rules.q | path`, and each row (the DataGrid's own
 * row target; in the cards view each card carries data-axf-target="row:<id>" under data-axf-scope="grid:gate.check-rules").
 * The rules live with the build orchestrator (the check-rules route); this section only reads them.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Chip, Container, ControlScope, TextField, useControlTargets, type ControlTargetDef } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { pluginFetch } from '@console/plugins';
import type { CheckRuleRow, CheckRulesDoc } from './check-rules-core.mjs';
import { cleanPath, groupRows, mustPass, ruleRows, runCommand, searchRows } from './check-rules-core.mjs';
import { useGateLayout } from './rows';

const RULES_PLUGIN = 'build-orchestrator'; // axf-plugin:build-orchestrator
const GRID = 'gate.check-rules';

async function loadCheckRules(path: string): Promise<CheckRulesDoc> {
  const r = await pluginFetch(RULES_PLUGIN, path ? `check-rules?paths=${encodeURIComponent(path)}` : 'check-rules');
  let j: CheckRulesDoc;
  try { j = (await r.json()) as CheckRulesDoc; } catch { throw new Error(r.status === 404 ? 'The Build orchestrator plugin is off or its check-rules route is not running.' : `check-rules answered ${r.status}.`); }
  if (!r.ok || j.ok === false) throw new Error(String(j.message ?? (j as { detail?: string }).detail ?? `check-rules answered ${r.status}.`));
  return j;
}

export function CheckRulesSection() {
  const { view, rows: lines } = useGateLayout();
  const [q, setQ] = useState('');
  const [pathBox, setPathBox] = useState('');
  const path = cleanPath(pathBox);
  const [asked, setAsked] = useState(path);
  const [doc, setDoc] = useState<CheckRulesDoc | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [folded, setFolded] = useState<string[]>([]);

  // the Path box asks once typing stops (each ask runs the checks' header reader on the VPS)
  useEffect(() => { const t = window.setTimeout(() => setAsked(path), 400); return () => window.clearTimeout(t); }, [path]);
  const reload = useCallback(async () => {
    setBusy(true);
    try { setDoc(await loadCheckRules(asked)); setError(''); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }, [asked]);
  useEffect(() => { void reload(); }, [reload]);

  const all = useMemo(() => ruleRows(doc), [doc]);
  const shown = useMemo(() => searchRows(all, q), [all, q]);
  const groups = useMemo(() => groupRows(shown), [shown]);
  const must = useMemo(() => (asked && doc?.paths?.length ? mustPass(doc) : null), [asked, doc]);
  const checkCount = new Set(all.map((r) => r.check)).size;

  const targets = useMemo<ControlTargetDef[]>(() => [
    { address: 'setting:check-rules.q', kind: 'setting', label: 'CI conventions: search', keywords: ['ci conventions', 'check rules', 'search'], get: () => q, set: (v: unknown) => setQ(String(v ?? '')) },
    { address: 'setting:check-rules.path', kind: 'setting', label: 'CI conventions: what a path must pass', keywords: ['ci conventions', 'check rules', 'path', 'pre-flight'], get: () => pathBox, set: (v: unknown) => setPathBox(String(v ?? '')), state: () => ({ path: asked, checks: must?.checks ?? null, generators: must?.generators ?? null }) },
  ], [q, pathBox, asked, must]);
  useControlTargets(targets, `${q}|${pathBox}|${asked}|${must?.checks.length ?? ''}`);

  const columns: GridColumn<CheckRuleRow>[] = [
    { id: 'text', label: 'Rule', width: 'calc(var(--fx-space) * 90)', fixed: true, sortable: true, sortValue: (r) => r.text, render: (r) => (
      <span className="axp-gate__cell"><span>{r.text}</span>{lines === 2 && r.file && <span className="axp-gate__sub">{r.file}</span>}</span>
    ) },
    { id: 'pattern', label: 'Path or pattern', width: 'calc(var(--fx-space) * 40)', sortable: true, sortValue: (r) => r.pattern, render: (r) => (
      <span className="axp-gate__cell axp-gate__cell--row"><span className="axp-gate__pre">{r.pattern || 'every change'}</span>{r.direct && <Chip tone="accent">this path</Chip>}</span>
    ) },
    { id: 'check', label: 'Check', width: 'calc(var(--fx-space) * 28)', sortable: true, sortValue: (r) => r.check, render: (r) => <Chip>{r.check}</Chip> },
    { id: 'command', label: 'Command', width: 'calc(var(--fx-space) * 70)', render: (r) => <span className="axp-gate__pre">{runCommand(r)}</span> },
  ];
  const label = (r: CheckRuleRow) => `${r.check}: ${r.text}`;
  const empty = <p className="axp-gate__sub">{error ? 'The CI conventions could not be read.' : doc ? (asked ? `No CI check applies to ${asked}.` : 'No CI conventions match.') : 'Loading the CI conventions…'}</p>;

  return (
    <section className="axp-gate__panel" aria-label="CI conventions" data-axf-target="panel:gate.check-rules">
      <Container title={`CI conventions (${shown.length}${shown.length !== all.length ? ` of ${all.length}` : ''})`} icon="shield"
        actions={<Button tone="ghost" icon="refresh" busy={busy} onClick={() => void reload()}>Reload</Button>}>
        <ControlScope address="panel:gate.check-rules">
          <div className="axp-gate__fields">
            <p className="axp-gate__sub">Read from the CI checks themselves ({checkCount} checks): a step that touches a path must pass every check listed for it before it finishes.</p>
            <div className="axp-gate__bar" role="toolbar" aria-label="CI conventions" data-axf-toolbar="gate.check-rules">
              <TextField label="Search" value={q} onChange={setQ} placeholder="web/ page" />
              <TextField label="Path" value={pathBox} onChange={setPathBox} placeholder="apps/console-web/plugins/x/web/Page.tsx" mono error={pathBox.trim() && !path ? 'Type a repo path.' : undefined} />
              {pathBox && <Button icon="x" onClick={() => setPathBox('')}>Clear path</Button>}
            </div>
            {error && <p className="axp-gate__err" role="alert">{error}</p>}
            {must && (
              <div className="axp-gate__fields" aria-label={`What a step touching ${asked} must pass`}>
                <p className="axp-gate__label">A step touching {asked} must pass {must.checks.length} {must.checks.length === 1 ? 'check' : 'checks'}{must.generators.length ? ` and commit what ${must.generators.length} ${must.generators.length === 1 ? 'generator writes' : 'generators write'}` : ''}:</p>
                <ul className="axp-gate__list">
                  {must.checks.map((c) => <li key={c.id}><Chip>{c.id}</Chip> <span className="axp-gate__pre">{c.command}</span></li>)}
                  {must.generators.map((g) => <li key={g.command}><Chip tone="warning">commit</Chip> <span className="axp-gate__pre">{g.command}</span> <span className="axp-gate__sub">→ {g.outputs.join(', ')}</span></li>)}
                </ul>
              </div>
            )}
            {view === 'cards' ? (
              <div className="axp-gate__fields" aria-label="CI conventions" data-axf-scope={`grid:${GRID}`}>
                {!shown.length && empty}
                {groups.map((g) => (
                  <section key={g.id} className="axp-gate__cards" aria-label={g.title}>
                    <p className="axp-gate__label">{g.title} ({g.rows.length})</p>
                    {g.rows.map((r) => (
                      <article key={r.id} className="axp-gate__card fx-surface" data-tone={r.direct ? 'accent' : 'info'} data-axf-target={`row:${r.id}`} aria-label={label(r)}>
                        <div className="axp-gate__card-head">{r.text}</div>
                        <dl className="axp-gate__card-body">
                          {columns.slice(1).map((c) => <div key={c.id} className="axp-gate__card-field"><dt className="axp-gate__label">{c.label}</dt><dd>{c.render(r)}</dd></div>)}
                        </dl>
                      </article>
                    ))}
                  </section>
                ))}
              </div>
            ) : (
              <DataGrid<CheckRuleRow>
                id={GRID} label="CI conventions" columns={columns} rowId={(r) => r.id} rowLabel={label} hidden={[]} compact={view === 'compact'}
                groups={groups.map((g) => ({ id: g.id, title: g.title, rows: g.rows, groups: [], collapsed: folded.includes(g.id), counts: <span className="axp-gate__sub">{g.rows.length}</span> }))}
                onToggleGroup={(id) => setFolded((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]))}
                rowTone={(r) => (r.direct ? 'accent' : 'info')} selected={null} empty={empty}
              />
            )}
          </div>
        </ControlScope>
      </Container>
    </section>
  );
}
