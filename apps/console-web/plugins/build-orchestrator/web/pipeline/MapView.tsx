/**
 * The Pipeline screen's Map: the stages left to right, Pending through Installed on VPS.
 *
 * Each stage is a column with its name and how many builds are on it. Every stage is a console-control target
 * (`view:pipeline/panel:stage.<id>`): `state` answers its count and its builds, `open` / `focus` brings the column into
 * view. Read from the one snapshot the screen polls; nothing here asks the server itself.
 */
import { useControlTargets } from '@console/axf/react';
import type { Snapshot, Stage } from './api';
import { PIPELINE_VIEW } from './intent';

/** The control address of one stage column. */
export const stageAddress = (id: string) => `view:${PIPELINE_VIEW}/panel:stage.${id}`;
export const stageElementId = (id: string) => `axp-pipeline-stage-${id}`;

export interface MapProps { s: Snapshot; live: boolean; focus: string; onOpen?: (what: { kind: 'stage' | 'build' | 'lane' | 'gate'; id: string }) => void }

export function MapView({ s, live, onOpen }: MapProps) {
  // one control target per stage: its count and builds are its state; opening it scrolls the column into view
  useControlTargets(s.stages.map((st) => ({
    address: stageAddress(st.id), kind: 'panel' as const, label: `${st.label} (stage)`, detail: `Pipeline map · ${st.count} build${st.count === 1 ? '' : 's'}`,
    keywords: ['pipeline', 'stage', st.id, st.label], element: () => document.getElementById(stageElementId(st.id)),
    get: () => st.count, state: () => ({ stage: st.id, label: st.label, count: st.count, builds: st.builds.map((b) => b.id), live }),
    open: () => { document.getElementById(stageElementId(st.id))?.scrollIntoView({ block: 'nearest', inline: 'center' }); },
  })), s.stages.map((st) => `${st.id}:${st.count}`).join('|'));
  return (
    <div className="axp-pipeline-map">
      <ol className="axp-pipeline-map__stages" aria-label="Pipeline stages, left to right">
        {s.stages.map((st, i) => <StageColumn key={st.id} stage={st} index={i} total={s.stages.length} onOpen={onOpen} />)}
      </ol>
    </div>
  );
}

function StageColumn({ stage, index, total, onOpen }: { stage: Stage; index: number; total: number; onOpen?: MapProps['onOpen'] }) {
  const empty = stage.count === 0;
  return (
    <li id={stageElementId(stage.id)} className={`axp-pipeline-stage${empty ? ' is-empty' : ''}`} data-stage={stage.id} data-axf-target={stageAddress(stage.id)} aria-label={`${stage.label}: ${stage.count} build${stage.count === 1 ? '' : 's'} (stage ${index + 1} of ${total})`}>
      <header className="axp-pipeline-stage__head" title={stage.about}>
        <h2 className="axp-pipeline-stage__name">{stage.label}</h2>
        <span className="axp-pipeline-stage__count" aria-hidden="true">{stage.count}</span>
      </header>
      <ul className="axp-pipeline-stage__builds" aria-label={`Builds at ${stage.label}`}>
        {stage.builds.map((b) => (
          <li key={b.id} className="axp-pipeline-stage__build" data-build={b.id} onClick={onOpen ? () => onOpen({ kind: 'build', id: b.id }) : undefined}>{b.title}</li>
        ))}
        {empty && <li className="axp-pipeline-stage__none">Nothing here</li>}
      </ul>
    </li>
  );
}
