/**
 * The Throttle tab (build-throttle@1; Brett, Dec 12 2026): the load governor for build slots, phone first.
 *
 * - Slots: how many regular builds and how many emergency builds run at once. An emergency build runs in its own lane,
 *   outside the regular slots, and starts even when every regular slot is full.
 * - Load: every build runs in one parent cgroup on the VPS (the console, axHub and Postgres are outside it) with a CPU
 *   cap and a memory cap; while an emergency build runs it gets the emergency share of the power. Nothing is killed for
 *   load: when the box is tight everything slows down evenly.
 * - Live: each lane and slot with its CPU and memory use now, its share, and whether throttling is kicking in.
 *
 * Every control is the server route of the same name (slots, throttle-set) and a registered action
 * (`build-studio.slots`, `build-studio.throttle-*`), so a click, voice, REST and MCP go through one set of rules.
 * Raising anything is Brett's own click; a command can only tighten.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Container, Meter, Note, PageToolbar, Slider, Switch } from '@console/axf/react';
import { setLoad, setSlots, useStudio, useThrottle, type GroupUse, type LoadSettings, type SlotUse } from './api';

const GB = 2 ** 30;
const gb = (b?: number | null) => (b == null ? '—' : b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB`);

/** A slider that saves when the finger lets go (a short pause after the last move), not on every step of a drag. */
function LoadSlider({ k, label, value, min, max, unit }: { k: keyof LoadSettings; label: string; value: number; min: number; max: number; unit: string }) {
  const [v, setV] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setV(value), [value]);
  const change = (n: number) => {
    setV(n);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { if (n !== value) void setLoad({ [k]: n }); }, 700);
  };
  return <Slider label={label} value={v} min={min} max={max} step={5} unit={unit} onChange={change} />;
}

function Stepper({ lane, value, min, max, running }: { lane: 'regular' | 'emergency'; value: number; min: number; max: number; running: number }) {
  const label = lane === 'regular' ? 'Regular slots' : 'Emergency slots';
  return (
    <div className="axp-bs-tstep" data-axf-target={`build-studio.slots:${lane}`}>
      <div className="axp-bs-tstep__text">
        <span className="axp-bs-tstep__label">{label}</span>
        <span className="axp-bs-muted">{running} running · {Math.max(0, value - running)} free</span>
      </div>
      <div className="axp-bs-tstep__ctl" role="group" aria-label={`${label} count`}>
        <Button size="sm" icon="minus" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => void setSlots({ [lane]: value - 1 })}>Fewer</Button>
        <span className="axp-bs-tstep__n" aria-live="polite">{value}</span>
        <Button size="sm" icon="plus" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => void setSlots({ [lane]: value + 1 })}>More</Button>
      </div>
    </div>
  );
}

function Throttling({ on, why }: { on: boolean; why: string[] }) {
  return <span className="axp-bs-badge" data-tone={on ? 'warning' : 'success'}>{on ? `Throttling${why.length ? `: ${why.join(', ')}` : ''}` : 'Full speed'}</span>;
}

function UseRow({ title, sub, u, share }: { title: string; sub: string; u: GroupUse; share?: number }) {
  return (
    <li className="axp-bs-use">
      <div className="axp-bs-use__head">
        <span className="axp-bs-use__title">{title}</span>
        <Throttling on={u.throttling} why={u.why} />
      </div>
      <span className="axp-bs-muted">{sub}</span>
      <div className="axp-bs-use__bars">
        <span className="axp-bs-muted">CPU {u.cpuPct}% of the box{u.cpuQuotaPct != null ? ` · cap ${u.cpuQuotaPct}%` : ''}</span>
        <Meter value={u.cpuQuotaPct ? (u.cpuPct / u.cpuQuotaPct) * 100 : u.cpuPct} label={`${title} CPU`} small active={u.throttling} />
        <span className="axp-bs-muted">Memory {gb(u.memBytes)}{u.memHighBytes != null ? ` of ${gb(u.memHighBytes)}` : ''}{share != null ? ` · share ${share}%` : ''}</span>
        {u.memHighBytes ? <Meter value={(u.memBytes / u.memHighBytes) * 100} label={`${title} memory`} small /> : null}
      </div>
    </li>
  );
}

export function ThrottleTab() {
  const s = useStudio();
  const { t, error } = useThrottle();
  const slots = t?.slots ?? s.state?.control;
  const load = t?.load;
  const live = t?.live;
  const d = load?.declared;
  const runs = new Map((t?.running ?? []).map((r) => [r.id, r]));
  const titleFor = (u: SlotUse) => {
    const m = /pv1-(p-[0-9a-f]+)-/.exec(u.run);
    return (m?.[1] && runs.get(m[1])?.title) || u.run;
  };
  return (
    <div className="axp-bs-throttle" data-bs-ctx="bg|throttle">
      <PageToolbar view="build-studio" slot="throttle" label="Throttle actions" className="axp-bs-toolbar" />
      <p className="axp-bs-muted">Every build runs in one box of its own on the VPS, apart from the console, axHub and the databases. Set how much of the server builds may use; an emergency build runs in its own lane and gets most of the power until it finishes. Nothing is killed for load: when the box is tight everything slows down evenly. Raising a limit is your own click; voice and agents can only tighten.</p>
      {error && <Note tone="danger">{error}</Note>}
      {load && !load.reachable && <Note tone="warning">The VPS host service can't be reached ({load.error}). The slot counts still work; the load limits change once it answers.</Note>}

      <Container title="Slots" icon="layers">
        {slots ? (
          <div className="axp-bs-tgrid">
            <Stepper lane="regular" value={slots.cap} min={slots.limits?.regular.min ?? 1} max={slots.limits?.regular.max ?? 12} running={slots.active} />
            <Stepper lane="emergency" value={slots.emergencyCap ?? 3} min={slots.limits?.emergency.min ?? 0} max={slots.limits?.emergency.max ?? 10} running={slots.emergencyActive ?? 0} />
          </div>
        ) : <p className="axp-bs-muted">Loading…</p>}
        {slots?.paused && <Note tone="warning">The pipeline is paused{slots.why ? `: ${slots.why}` : ''}. Nothing new starts in either lane.</Note>}
        {slots?.slotsBy && <p className="axp-bs-muted">Last changed by {slots.slotsBy}.</p>}
      </Container>

      <Container title="Load limits" icon="sliders">
        {load ? (
          <div className="axp-bs-tstack">
            <Switch label="Throttle on" hint="Off lifts the CPU and memory caps; builds still run in their slots so you can see them." checked={load.settings.enabled} disabled={!load.reachable} onChange={(on) => void setLoad({ enabled: on })} />
            <LoadSlider k="cpuPct" label={d?.cpuPct.title ?? 'CPU cap'} value={load.settings.cpuPct} min={d?.cpuPct.min ?? 10} max={d?.cpuPct.max ?? 100} unit="%" />
            <LoadSlider k="memoryPct" label={d?.memoryPct.title ?? 'Memory cap'} value={load.settings.memoryPct} min={d?.memoryPct.min ?? 10} max={d?.memoryPct.max ?? 95} unit="%" />
            <LoadSlider k="emergencyShare" label={d?.emergencyShare.title ?? 'Emergency share'} value={load.settings.emergencyShare} min={d?.emergencyShare.min ?? 50} max={d?.emergencyShare.max ?? 95} unit="%" />
            {live?.facts && <p className="axp-bs-muted">The box: {live.facts.cpus} CPUs, {gb(live.facts.memBytes)} RAM. Builds may use {load.settings.enabled ? `${load.settings.cpuPct}% of the CPU and ${gb((live.facts.memBytes * load.settings.memoryPct) / 100)} of memory` : 'everything (throttle off)'}.</p>}
          </div>
        ) : <p className="axp-bs-muted">Loading…</p>}
      </Container>

      <Container title="Live" icon="chart">
        {!live ? <p className="axp-bs-muted">Reading the VPS…</p>
          : !live.ok ? <Note tone="warning">No live view: {live.error}</Note>
          : !live.ready ? <Note tone="info">{live.note ?? 'No build has run in a slot yet.'}</Note>
          : (
            <ul className="axp-bs-uses">
              {live.parent && <UseRow title="All build slots" sub={`${(live.busy?.regular ?? 0) + (live.busy?.emergency ?? 0)} running · ${live.busy?.emergency ? 'emergency lane busy: regular builds throttled down' : 'shares even'}`} u={live.parent} />}
              {(['emergency', 'regular'] as const).map((ln) => live.lanes?.[ln] && (live.busy?.[ln] ?? 0) > 0 ? (
                <UseRow key={ln} title={ln === 'emergency' ? 'Emergency lane' : 'Regular lane'} sub={`${live.busy?.[ln]} slot${live.busy?.[ln] === 1 ? '' : 's'}`} u={live.lanes[ln]!} />
              ) : null)}
              {(live.slots ?? []).map((u) => (
                <UseRow key={u.unit} title={titleFor(u)} sub={`${u.lane === 'emergency' ? 'Emergency' : 'Regular'} slot · ${u.procs} process${u.procs === 1 ? '' : 'es'}`} u={u} share={u.sharePct} />
              ))}
              {!live.slots?.length && <li className="axp-bs-muted">No build is running in a slot right now.</li>}
            </ul>
          )}
      </Container>
    </div>
  );
}
