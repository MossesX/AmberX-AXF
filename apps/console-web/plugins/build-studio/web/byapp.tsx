/**
 * The Plans tab's By app view (the toolbar's By app toggle): every app as a row of one framework DataGrid, with how many
 * plans and builds it has by status. A row opens the way a build's row does in the Orchestrator (click it, or its
 * chevron) to show its plans and its builds underneath; Add feature on the row starts a new plan with that app set.
 * The App filter narrows the apps and the Type filter what is under them; every status is counted.
 */
import { useMemo } from 'react';
import { Button, IconButton } from '@console/axf/react';
import { DataGrid, type GridColumn } from '@console/axf/libs/datagrid';
import { NONE, addFeature, appGroups, countText, patchStore, toggleAppOpen, typeLabel, useStudio, type AppGroup, type Item } from './api';
import { GRIDS } from './ctxmenu';
import { Cell, StatusBadge, W, sortBy, useGridPrefs } from './parts';

export const APPS_GRID = 'build-studio.apps';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function ByApp({ narrowed }: { narrowed: string }) {
  const s = useStudio();
  const prefs = useGridPrefs('apps');
  const apps = useMemo(() => appGroups(s.state, s.planFilter), [s.state, s.planFilter]);
  const cols = useMemo<GridColumn<AppGroup>[]>(() => [
    { id: 'app', label: 'App', width: W(64, 56), fixed: true, sortable: true, sortValue: (r) => r.name.toLowerCase(),
      render: (r) => <Cell head={r.name} a={r.description || (r.id === r.name ? 'Not on the app list yet' : r.id)} b={countText(r.counts) || 'Nothing planned or built yet'} /> },
    { id: 'plans', label: 'Plans', width: W(30), sortable: true, sortValue: (r) => r.plans.length,
      render: (r) => <Cell head={`${r.plans.length}`} a={countText(r.counts, (st) => st.stage === 'plan') || 'none'} /> },
    { id: 'builds', label: 'Builds', width: W(36), sortable: true, sortValue: (r) => r.builds.length,
      render: (r) => <Cell head={`${r.builds.length}`} a={countText(r.counts, (st) => st.stage === 'queue' || st.stage === 'pipeline') || 'none running'} b={countText(r.counts, (st) => st.stage === 'done') || ' '} /> },
    { id: 'add', label: 'Add', width: W(34),
      render: (r) => (r.id === NONE ? <Cell head="—" a="Give these plans an app" />
        : <Button icon="plus" title={`A new plan for ${r.name}`} onClick={(e) => { e.stopPropagation(); addFeature(r.id); }}>Add feature</Button>) },
  ], []);
  GRIDS.set(APPS_GRID, { label: 'Plans by app', columns: cols, hidden: prefs.hidden, sort: prefs.sort });
  const sorted = useMemo(() => sortBy(apps, prefs.sort, cols.find((c) => c.id === prefs.sort?.col)?.sortValue), [apps, prefs.sort, cols]);
  const total = apps.reduce((n, a) => n + a.plans.length + a.builds.length, 0);
  return (
    <DataGrid<AppGroup> id={APPS_GRID} label="Plans by app" columns={cols} rowId={(r) => r.id} rowLabel={(r) => r.name}
      groups={[{ id: 'apps', title: `${plural(apps.length, 'app')} · ${total} plan${total === 1 ? '' : 's'} and builds of every status${narrowed ? ` · only ${narrowed}` : ''}`, rows: sorted, groups: [], fixed: true }]}
      hidden={prefs.hidden} onToggleColumn={prefs.toggle} onShowAll={prefs.showAll} sort={prefs.sort} onSort={prefs.cycle}
      rowCtx={(r) => ({ target: 'bs-app', payload: r.id })} onRowClick={(r) => toggleAppOpen(r.id)}
      expanded={s.appsOpen} onToggleExpand={(id) => toggleAppOpen(id)} renderDetail={(r) => <AppDetail app={r} />}
      empty={<div className="fx-empty">{narrowed ? `No app is ${narrowed}.` : 'No apps yet.'}</div>} />
  );
}

/** Under an app's row: its plans, then its builds. */
function AppDetail({ app }: { app: AppGroup }) {
  return (
    <div className="axp-bs-appdetail">
      {app.id !== NONE && <div className="axp-bs-actions"><Button icon="plus" title={`A new plan for ${app.name}`} onClick={() => addFeature(app.id)}>Add feature</Button></div>}
      <AppItems title="Plans" items={app.plans} none="No plans for it yet." />
      <AppItems title="Builds" items={app.builds} none="No builds for it yet." build />
    </div>
  );
}

function AppItems({ title, items, none, build }: { title: string; items: Item[]; none: string; build?: boolean }) {
  return (
    <section aria-label={title}>
      <h3 className="axp-bs-h3">{title} <span className="axp-bs-muted">{items.length}</span></h3>
      {!items.length ? <p className="axp-bs-muted">{none}</p> : (
        <ol className="axp-bs-buildsteps">
          {items.map((it, i) => (
            <li key={it.id} className="axp-bs-buildstep" data-bs-ctx={`${build ? 'build' : 'plan'}|${it.id}`}>
              <span className="axp-bs-step__n">{i + 1}</span>
              <div className="axp-bs-step__body">
                <div className="axp-bs-step__title-ro">{it.title}</div>
                <div className="axp-bs-muted">{[it.type ? typeLabel(it.type) : '', `${it.stepsDone}/${it.steps.length} steps done`, it.priority].filter(Boolean).join(' · ')}</div>
              </div>
              <StatusBadge status={it.status} emergency={it.emergency} />
              {build ? <IconButton icon="info" label="Build details" onClick={() => patchStore({ tab: 'orchestrator', build: it.id })} />
                : <IconButton icon="edit" label="Open in the editor" onClick={() => patchStore({ selected: it.id })} />}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
