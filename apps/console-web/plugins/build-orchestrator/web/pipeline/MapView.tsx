/**
 * The Pipeline screen's Map: the stages left to right, Pending through Installed on VPS.
 *
 * Each stage is a column with its name and how many builds are on it. Every stage is a console-control target
 * (`view:pipeline/panel:stage.<id>`): `state` answers its count and its builds, `open` / `focus` brings the column into
 * view. Read from the one snapshot the screen polls; nothing here asks the server itself.
 *
 * Every build is a chip on its stage. The active build is highlighted (only while the data is live). A build that is
 * stuck, failed, held or stopped says so with a badge, a tone from the theme and how long it has been that way. Each
 * chip is deep-linkable as `row:<build>` (full address `view:pipeline/grid:pipeline.map/row:<build>`): `focus` scrolls
 * to it and flashes it, `open` opens its detail, `state` answers the chip.
 *
 * Under the stages, the Building lanes: one lane per agent slot with the build and step working in it, its model, its
 * account and how long it has been running. The time ticks every second while the data is live; on stale data it is
 * the time the last snapshot saw, marked as such. Each lane is a target, `view:pipeline/panel:lane.<n>`.
 *
 * Between the two, the gates: the checkpoints a build passes (build ID gate, one active build, stopped stays stopped,
 * main hold, model triage, CI gate, fix PR, merge), in order, each with its state (clear, holding something back, or
 * not readable) and the last time it tripped: when, which build, why. Each is a target, `view:pipeline/panel:gate.<id>`.
 */
import { Button, Chip, Icon, ModelBadge, PriorityTag, useControlTargets } from '@console/axf/react';
import { ageText, runningText, type BuildChip, type Gate, type Lane, type Slots, type Snapshot, type Stage } from './api';
import { useNow } from './usePipelineStatus';
import { PIPELINE_VIEW } from './intent';

/** The control address of the map's builds (a grid in console-control's terms) and of one build chip. */
export const MAP_GRID = `view:${PIPELINE_VIEW}/grid:pipeline.map`;
export const chipAddress = (build: string) => `${MAP_GRID}/row:${build.replace(/%/g, '%25').replace(/\//g, '%2F')}`;
export const chipElementId = (build: string) => `axp-pipeline-chip-${build}`;
/** What is wrong with a build, in one word, worst first (the chip's badge). */
export function chipTrouble(b: BuildChip): { word: string; tone: 'danger' | 'warning' } | null {
  if (b.flags.failed) return { word: 'Failed', tone: 'danger' };
  if (b.flags.stopped) return { word: 'Stopped', tone: 'warning' };
  if (b.flags.held) return { word: 'On hold', tone: 'warning' };
  if (b.flags.stuck) return { word: 'Stuck', tone: 'warning' };
  return null;
}

/** The control address of one gate. */
export const gateAddress = (id: string) => `view:${PIPELINE_VIEW}/panel:gate.${id}`;
export const gateElementId = (id: string) => `axp-pipeline-gate-${id}`;
/** A gate's state in words, and the tone that goes with it. */
export const GATE_STATE: Record<Gate['state'], { word: string; tone?: 'success' | 'warning' | 'danger' }> = {
  ok: { word: 'Clear', tone: 'success' }, holding: { word: 'Holding', tone: 'warning' }, off: { word: 'Off' }, unknown: { word: 'Not readable' },
};

/** The control address of one slot lane. */
export const laneAddress = (slot: number) => `view:${PIPELINE_VIEW}/panel:lane.${slot}`;
export const laneElementId = (slot: number) => `axp-pipeline-lane-${slot}`;

/** The control address of one stage column. */
export const stageAddress = (id: string) => `view:${PIPELINE_VIEW}/panel:stage.${id}`;
export const stageElementId = (id: string) => `axp-pipeline-stage-${id}`;

export interface MapProps { s: Snapshot; live: boolean; focus: string; onOpen?: (what: { kind: 'stage' | 'build' | 'lane' | 'gate'; id: string }) => void }

export function MapView({ s, live, focus, onOpen }: MapProps) {
  // one control target per stage: its count and builds are its state; opening it scrolls the column into view
  useControlTargets(s.stages.map((st) => ({
    address: stageAddress(st.id), kind: 'panel' as const, label: `${st.label} (stage)`, detail: `Pipeline map · ${st.count} build${st.count === 1 ? '' : 's'}`,
    keywords: ['pipeline', 'stage', st.id, st.label], element: () => document.getElementById(stageElementId(st.id)),
    get: () => st.count, state: () => ({ stage: st.id, label: st.label, count: st.count, builds: st.builds.map((b) => b.id), live }),
    open: () => { document.getElementById(stageElementId(st.id))?.scrollIntoView({ block: 'nearest', inline: 'center' }); },
  })), s.stages.map((st) => `${st.id}:${st.count}`).join('|'));
  // every chip is a row of the map: row:<build>
  const chips = s.stages.flatMap((st) => st.builds);
  useControlTargets([
    { address: MAP_GRID, kind: 'grid' as const, label: 'Pipeline map: builds', detail: `${chips.length} build${chips.length === 1 ? '' : 's'} on the map`, keywords: ['pipeline', 'map', 'builds', 'chips'],
      get: () => chips.map((b) => b.id), state: () => ({ rows: chips.length, active: s.active?.id ?? '', live }) },
    ...chips.map((b) => ({
      address: chipAddress(b.id), kind: 'row' as const, label: b.title, detail: `${b.label} · ${s.stages.find((st) => st.id === b.stage)?.label ?? b.stage}`,
      keywords: [b.id, b.number, b.status, b.stage, ...(chipTrouble(b) ? [chipTrouble(b)!.word] : [])].filter(Boolean),
      element: () => document.getElementById(chipElementId(b.id)),
      state: () => ({ build: b.id, number: b.number, status: b.status, label: b.label, stage: b.stage, ageSec: b.ageSec, flags: b.flags, why: b.why ?? '', pr: b.pr, steps: b.steps, live }),
      open: () => { document.getElementById(chipElementId(b.id))?.scrollIntoView({ block: 'nearest', inline: 'center' }); onOpen?.({ kind: 'build', id: b.id }); },
      expand: () => onOpen?.({ kind: 'build', id: b.id }),
    })),
    // row:<build>/detail: the chip's detail drawer as a button under the row
    ...chips.map((b) => ({
      address: `${chipAddress(b.id)}/button:detail`, kind: 'button' as const, label: `Detail of ${b.title}`, detail: 'Status history, session, PR link and log tail', keywords: [b.id, 'detail', 'drawer', 'history', 'log'],
      element: () => document.getElementById(chipElementId(b.id)), invoke: () => { onOpen?.({ kind: 'build', id: b.id }); return { build: b.id, detail: 'open' }; }, open: () => onOpen?.({ kind: 'build', id: b.id }),
    })),
  ], chips.map((b) => `${b.id}:${b.status}:${b.stage}`).join('|'));
  return (
    <div className="axp-pipeline-map">
      <ol className="axp-pipeline-map__stages" aria-label="Pipeline stages, left to right">
        {s.stages.map((st, i) => <StageColumn key={st.id} stage={st} index={i} total={s.stages.length} live={live} focus={focus} onOpen={onOpen} />)}
      </ol>
      <Gates gates={s.gates} live={live} onOpen={onOpen} />
      <Lanes slots={s.slots} live={live} onOpen={onOpen} />
    </div>
  );
}

function StageColumn({ stage, index, total, live, focus, onOpen }: { stage: Stage; index: number; total: number; live: boolean; focus: string; onOpen?: MapProps['onOpen'] }) {
  const empty = stage.count === 0;
  return (
    <li id={stageElementId(stage.id)} className={`axp-pipeline-stage${empty ? ' is-empty' : ''}`} data-stage={stage.id} data-axf-target={stageAddress(stage.id)} aria-label={`${stage.label}: ${stage.count} build${stage.count === 1 ? '' : 's'} (stage ${index + 1} of ${total})`}>
      <header className="axp-pipeline-stage__head" title={stage.about}>
        <Button tone="quiet" className="axp-pipeline-stage__open" aria-label={`${stage.label}: ${stage.count} build${stage.count === 1 ? '' : 's'}. Open the stage's detail.`} onClick={() => onOpen?.({ kind: 'stage', id: stage.id })}>
          <span className="axp-pipeline-stage__name">{stage.label}</span>
          <span className="axp-pipeline-stage__count" aria-hidden="true">{stage.count}</span>
        </Button>
      </header>
      <ul className="axp-pipeline-stage__builds" aria-label={`Builds at ${stage.label}`}>
        {stage.builds.map((b) => <li key={b.id} className="axp-pipeline-stage__build"><BuildChipView b={b} live={live} focused={focus === b.id || focus === `row:${b.id}`} onOpen={onOpen} /></li>)}
        {empty && <li className="axp-pipeline-stage__none">Nothing here</li>}
      </ul>
    </li>
  );
}

/**
 * One build on the map. The whole chip is one button (it opens the build's detail). Tone and badge come from the
 * snapshot's flags; the active highlight and the age are shown only while the data is live.
 */
export function BuildChipView({ b, live, focused = false, onOpen }: { b: BuildChip; live: boolean; focused?: boolean; onOpen?: MapProps['onOpen'] }) {
  const trouble = chipTrouble(b);
  const active = b.flags.active && live;
  const age = ageText(b.ageSec);
  const cls = ['axp-pipeline-chip', `tone-${live ? b.tone : 'muted'}`, active ? 'is-active' : '', trouble ? `is-${trouble.word.toLowerCase().replace(/ /g, '-')}` : '', focused ? 'is-focused' : ''].filter(Boolean).join(' ');
  const said = [b.title, b.label, trouble ? `${trouble.word}${age ? ` for ${age}` : ''}` : age ? `for ${age}` : '', active ? 'the active build' : '', b.why ?? ''].filter(Boolean).join(', ');
  // the look (tone, border, tint) is the wrapper's; the framework Button inside keeps the app's own button style and is
  // only laid out by its class
  return (
    <div id={chipElementId(b.id)} className={cls} data-build={b.id} data-axf-target={chipAddress(b.id)}>
    <Button tone="quiet" className="axp-pipeline-chip__btn" aria-label={said} title={b.why || b.title} onClick={() => onOpen?.({ kind: 'build', id: b.id })}>
      <span className="axp-pipeline-chip__top">
        {b.number && <span className="axp-pipeline-chip__number">{b.number}</span>}
        <PriorityTag build={b.id} />
        {active && <Chip tone="accent">Active</Chip>}
        {trouble && <Chip tone={trouble.tone}>{trouble.word}</Chip>}
        {b.flags.emergency && <Chip tone="danger">Emergency</Chip>}
        {b.flags.fix && <Chip>Fix</Chip>}
      </span>
      <span className="axp-pipeline-chip__title">{b.title}</span>
      <span className="axp-pipeline-chip__meta">
        <span className="axp-pipeline-chip__status">{b.label}</span>
        {age && <span className="axp-pipeline-chip__age"><Icon name="clock" size={12} />{age}</span>}
        {b.steps.total > 0 && <span className="axp-pipeline-chip__steps">{b.steps.done}/{b.steps.total}</span>}
        {b.pr && <span className="axp-pipeline-chip__pr">{b.pr}</span>}
      </span>
      {trouble && b.why && <span className="axp-pipeline-chip__why">{b.why}</span>}
    </Button>
    </div>
  );
}

/**
 * The Building lanes: one lane per agent slot. A busy lane shows the build, its step, the model, the account and the
 * running time; a free one says so. The clock ticks here, once a second, and only while the data is live.
 */
export function Lanes({ slots, live, onOpen }: { slots: Slots | null; live: boolean; onOpen?: MapProps['onOpen'] }) {
  const now = useNow(1000);
  const lanes = slots?.lanes ?? [];
  useControlTargets(lanes.map((l) => ({
    address: laneAddress(l.slot), kind: 'panel' as const, label: `Slot ${l.slot}${l.build ? `: ${l.title || l.build}` : ' (free)'}`, detail: l.state === 'busy' ? `Building lane · ${l.step ? `step ${l.step} · ` : ''}${l.model || 'model ?'} · ${l.account || 'account ?'}` : 'Building lane · free',
    keywords: ['pipeline', 'slot', 'lane', 'building', String(l.slot), l.build, l.step, l.model, l.account].filter(Boolean), element: () => document.getElementById(laneElementId(l.slot)),
    get: () => l.build, state: () => ({ slot: l.slot, state: l.state, build: l.build, step: l.step, model: l.model, account: l.account, session: l.session, startedAt: l.startedAt, runningSec: live && l.startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(l.startedAt)) / 1000)) : l.runningSec, live }),
    open: () => { document.getElementById(laneElementId(l.slot))?.scrollIntoView({ block: 'nearest' }); if (l.build) onOpen?.({ kind: 'lane', id: String(l.slot) }); },
  })), lanes.map((l) => `${l.slot}:${l.build}:${l.step}`).join('|'));
  if (!slots) return <p className="fx-muted axp-pipeline-lanes__none">The agent slots could not be read on the VPS.</p>;
  return (
    <section className="axp-pipeline-lanes" aria-label={`Building lanes: ${slots.used} of ${slots.cap} slots busy`}>
      <header className="axp-pipeline-lanes__head">
        <h2 className="axp-pipeline-lanes__title">Building lanes</h2>
        <span className="axp-pipeline-lanes__count">{slots.used} of {slots.cap} slots busy{slots.queued ? ` · ${slots.queued} waiting for a slot` : ''}</span>
      </header>
      <ol className="axp-pipeline-lanes__list">
        {lanes.map((l) => <LaneRow key={l.slot} lane={l} live={live} now={now} onOpen={onOpen} />)}
      </ol>
    </section>
  );
}

function LaneRow({ lane: l, live, now, onOpen }: { lane: Lane; live: boolean; now: number; onOpen?: MapProps['onOpen'] }) {
  if (l.state !== 'busy') {
    return <li id={laneElementId(l.slot)} className="axp-pipeline-lane is-free" data-axf-target={laneAddress(l.slot)} aria-label={`Slot ${l.slot}: free`}><span className="axp-pipeline-lane__slot">Slot {l.slot}</span><span className="axp-pipeline-lane__free">Free</span></li>;
  }
  // live: counted from when it started, ticking; not live: what the last snapshot saw, said as past
  const time = live ? runningText(l.startedAt, now) : ageText(l.runningSec);
  const said = `Slot ${l.slot}: ${l.title || l.build}${l.step ? `, step ${l.step}` : ''}${l.model ? `, ${l.model}` : ''}${l.account ? `, account ${l.account}` : ''}${time ? `, ${live ? 'running' : 'was running'} ${time}` : ''}`;
  return (
    <li id={laneElementId(l.slot)} className={`axp-pipeline-lane is-busy${live ? ' is-live' : ''}`} data-axf-target={laneAddress(l.slot)} data-build={l.build}>
      <Button tone="quiet" className="axp-pipeline-lane__row" aria-label={said} title={l.stepText || l.title} onClick={() => onOpen?.({ kind: 'lane', id: String(l.slot) })}>
        <span className="axp-pipeline-lane__slot">Slot {l.slot}</span>
        <span className="axp-pipeline-lane__build">{l.number && <span className="axp-pipeline-chip__number">{l.number}</span>}<span className="axp-pipeline-lane__title">{l.title || l.build}</span></span>
        <span className="axp-pipeline-lane__step">{l.step ? `Step ${l.step}` : 'No step'}</span>
        <span className="axp-pipeline-lane__model">{l.model ? <ModelBadge model={l.model} /> : <span className="axp-pipeline-lane__unknown">model ?</span>}</span>
        <span className="axp-pipeline-lane__account"><Icon name="user" size={12} />{l.account || '?'}</span>
        <span className="axp-pipeline-lane__time" aria-live="off"><Icon name="clock" size={12} />{time || '?'}{!live && time ? ' (last seen)' : ''}</span>
      </Button>
    </li>
  );
}

/**
 * The gates, in the order a build passes them. Holding = it is stopping something right now (the builds are named);
 * the last trip says when it last stopped something, which build and why.
 */
export function Gates({ gates, live, onOpen }: { gates: Gate[]; live: boolean; onOpen?: MapProps['onOpen'] }) {
  useControlTargets(gates.map((g) => ({
    address: gateAddress(g.id), kind: 'panel' as const, label: `${g.label} (gate)`, detail: `Pipeline gate · ${GATE_STATE[g.state].word}${g.holding?.length ? `: ${g.holding.join(', ')}` : ''}`,
    keywords: ['pipeline', 'gate', 'checkpoint', g.id, g.label, g.state], element: () => document.getElementById(gateElementId(g.id)),
    get: () => g.state, state: () => ({ gate: g.id, label: g.label, state: g.state, holding: g.holding ?? [], lastTrip: g.lastTrip, lastTripAgeSec: g.lastTripAgeSec, about: g.about, live }),
    open: () => { document.getElementById(gateElementId(g.id))?.scrollIntoView({ block: 'nearest', inline: 'center' }); onOpen?.({ kind: 'gate', id: g.id }); },
  })), gates.map((g) => `${g.id}:${g.state}:${g.lastTrip?.at ?? ''}`).join('|'));
  const holding = gates.filter((g) => g.state === 'holding').length;
  return (
    <section className="axp-pipeline-gates" aria-label={`Gates: ${holding ? `${holding} holding something back` : 'nothing is being held back'}`}>
      <header className="axp-pipeline-lanes__head">
        <h2 className="axp-pipeline-lanes__title">Gates</h2>
        <span className="axp-pipeline-lanes__count">{holding ? `${holding} holding something back` : 'Nothing is being held back'}</span>
      </header>
      <ol className="axp-pipeline-gates__list">
        {gates.map((g) => <GateCard key={g.id} g={g} live={live} onOpen={onOpen} />)}
      </ol>
    </section>
  );
}

function GateCard({ g, live, onOpen }: { g: Gate; live: boolean; onOpen?: MapProps['onOpen'] }) {
  const st = GATE_STATE[g.state];
  const trip = g.lastTrip;
  const tripAge = trip ? ageText(g.lastTripAgeSec) : '';
  const said = `${g.label}: ${st.word}${g.holding?.length ? ` (${g.holding.join(', ')})` : ''}. ${trip ? `Last trip ${tripAge ? `${tripAge} ago` : ''}${trip.build ? `, ${trip.build}` : ''}: ${trip.why}` : 'It has not tripped.'}`;
  return (
    <li id={gateElementId(g.id)} className={`axp-pipeline-gate is-${g.state}${live ? '' : ' is-stale'}`} data-gate={g.id} data-axf-target={gateAddress(g.id)}>
      <Button tone="quiet" className="axp-pipeline-gate__btn" aria-label={said} title={g.about} onClick={() => onOpen?.({ kind: 'gate', id: g.id })}>
        <span className="axp-pipeline-gate__top"><span className="axp-pipeline-gate__name">{g.label}</span><Chip tone={live ? st.tone : undefined}>{st.word}</Chip></span>
        {g.holding && g.holding.length > 0 && <span className="axp-pipeline-gate__holding">{g.holding.slice(0, 3).join(', ')}{g.holding.length > 3 ? ` +${g.holding.length - 3}` : ''}</span>}
        <span className="axp-pipeline-gate__trip">{trip ? <><Icon name="clock" size={12} />{tripAge ? `${tripAge} ago` : 'last trip'}{trip.build ? ` · ${trip.build}` : ''}</> : 'No trip on record'}</span>
        {trip && <span className="axp-pipeline-gate__why">{trip.why}</span>}
      </Button>
    </li>
  );
}
