/**
 * Agent cap console plugin (ai.amberx.axf.console.agent-slots): the console's view of agent-slots@1
 * (framework/cli/agent-slots.mjs), the VPS-wide cap on headless Claude sessions and builds running at once.
 *
 * - Settings → Plugins → Agent cap, and the same panel in the Breakroom's settings (Settings → Plugins → Agent swarm):
 *   max running agents, max heavy test/build steps, memory floor, close-after, priority rules. Saved to the shared
 *   store and read fresh by every launch (hot reload: nothing to restart).
 * - Activity banner summary (slot `activity.summary`): "slots 4/6 · 2 queued".
 * - Builds page (slot `builds.top`) and Build queue screen (slot `build.queue.top`): the slot view (status `view`): every
 *   slot, ordinary then emergency, with what holds it (build, step, account, since); the queue with why each entry waits
 *   (clash with a named build, no account for its model, main hold, pipeline stopped, cap); the pipeline's stop and
 *   main hold; Move up and Cancel.
 * - Swarm cards (slot `swarm.agent.status`): on-duty agents past the free slots show "Waiting for a desk".
 *
 * - Builds at once (build-limit@1, framework/cli/build-limit.mjs; settings-sources@1 `builds.atOnce`): one setting, one
 *   count, one wording on every screen (buildsNow). Settings → Plugins → Agent cap shows
 *   the limit with live usage (what really runs on the host), what counts and the axf-builds.slice CPU /
 *   memory caps; only Brett's own signed-in console can change it (the server answers canEdit). The banner chip and the
 *   queue title show "builds 7/8" next to the slots.
 *
 * Polls GET /api/plugins/agent-slots/status every 5 s while a consumer is on screen.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Chip, Container, Icon, PriorityTag, SelectField, TextField, useRuntime } from '@console/axf/react';
import type { AxfWebLibrary } from '@console/axf/react/library';
import { pluginApi } from '@console/plugins';
import { PluginLifecyclePanel } from '@console/pluginLifecycle';
import { appMenu } from './menu';
import './slots.css';

const FOLDER = 'agent-slots';
const POLL_MS = 5_000;
const LEVELS = ['boss', 'urgent', 'high', 'normal', 'low'] as const;
type Level = (typeof LEVELS)[number];
const LEVEL_LABEL: Record<Level, string> = { boss: 'Boss', urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };
const LEVEL_TONE: Record<Level, 'danger' | 'warning' | undefined> = { boss: 'danger', urgent: 'danger', high: 'warning', normal: undefined, low: undefined };

interface Rule { match: string; level: Level }
interface Settings { hardMax?: number; /** read-only here: Builds at once (the one stored key is the VPS limit's maxBuilds) */ maxAgents: number; maxHeavy: number; minFreeGb: number; closeFinishedAfterSec: number; pollSec: number; priorityRules: Rule[]; guardWarnTrips: number; swapWarnMb: number; swapWarnMin: number }
interface Entry { id: string; name: string; kind: 'headless' | 'swarm' | 'legacy'; priority: Level; build?: string; state: string; session?: string; agent?: string; by?: string; enqueuedAt: string; startedAt?: string; finishedAt?: string; position?: number; /** 'emergency' = it waits for, or holds, an emergency slot (counted apart from the cap) */ pool?: 'emergency' }
interface Hard { max: number; live: number | null; free: number | null; source?: string; at?: string | null; error?: string }
interface HardItem { kind: 'session' | 'claude' | 'setup' | 'reserved'; pool?: 'builds' | 'emergency'; name: string; pid?: number; since?: string }
interface HardLimit { max: number; live: number | null; free: number | null; source: string; at: string | null; items: HardItem[]; canEdit: boolean; error?: string
  /** The emergency pool (builds Brett sent to emergency): counted apart from `max`. */
  emergency?: { live: number | null; max: number; free: number | null; builds: { id: string; by: string; at: string }[] }
  limit: { maxBuilds: number; emergencySlots?: number; cpuQuotaPct: number; memoryMaxGb: number; memoryHighGb: number; tasksMax: number; dockerCpus: number; dockerMemoryGb: number; dockerImages: string; setBy?: string; setAt?: string }
  slice: { name: string; memoryGb?: number; memoryMaxGb?: number | null; cpuQuotaPct?: number | null; tasks?: number; active?: boolean } }
/** The server's `view` (GET status): every slot, the queue with why each entry waits, the pipeline's stop and main hold. */
type WaitKind = 'stopped' | 'main-hold' | 'clash' | 'account' | 'cap' | 'memory' | 'other';
interface Slot { key: string; pool: 'builds' | 'emergency'; n: number; emergency: boolean; over: boolean; state: string; id?: string; name?: string; build?: string; step?: string; account?: string; model?: string; session?: string; kind?: string; since?: string; priority?: string }
interface ViewItem { id: string; name: string; build: string; step: string; model: string; kind: string; by: string; priority: string; position: number; pool: 'builds' | 'emergency'; emergency: boolean; since: string; wait: { kind: WaitKind; label: string; detail: string; clashWith?: string; model?: string } }
interface View { slots: Slot[]; queue: ViewItem[]; pipeline: { stopped: boolean; by: string; at: string; reason: string; mainHold: { held: boolean; reason: string; since: string; builds: string[] } | null }; counts: Record<'builds' | 'emergency', { cap: number; used: number; free: number }>; error?: string }
interface Status { used: number; cap: number; free: number; queued: number; hard?: Hard; running: Entry[]; queue: Entry[]; heavy: { used: number; cap: number }; memory: { availGb: number | null; swapMb: number | null; floorGb: number }; guard: { tripsLastHour: number }; settings: Settings; view?: View; error?: string }

const api = pluginApi(FOLDER, 'Agent cap', { unavailable: 'The Agent cap plugin is switched off or its server part is not running.' });

/* ---------------- one shared poll ---------------- */

let st: { status: Status | null; error: string } = { status: null, error: '' };
const subs = new Set<() => void>();
const set = (p: Partial<typeof st>) => { st = { ...st, ...p }; subs.forEach((f) => f()); };
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let again = false;
async function load(): Promise<void> {
  if (inFlight) { again = true; return; } // one request at a time; a call made meanwhile (after an action) runs once after it
  inFlight = true;
  try { const s = await api.call<Status>('status'); set(s.error ? { error: s.error } : { status: s, error: '' }); } catch (e) { set({ error: (e as Error).message }); } finally { inFlight = false; }
  if (again) { again = false; await load(); }
}
/* Module-level on purpose: an inline subscribe is a new function every render, so React re-subscribes after every
   emit; with one consumer that stopped the timer and loaded again at once (a request storm, ~45 calls/s). */
function subscribe(f: () => void) {
  subs.add(f);
  if (!timer) { void load(); timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS); }
  return () => { subs.delete(f); if (!subs.size && timer) { clearInterval(timer); timer = null; } };
}
const snapshot = () => st;
function useStatus() {
  return useSyncExternalStore(subscribe, snapshot);
}

/**
 * The one count every screen shows for Builds at once: what really runs on the VPS when the host reports it, else what
 * the queue has booked; over the one cap. `known` is false while the host's count is not available.
 */
export function buildsNow(status: Status): { running: number; cap: number; known: boolean } {
  const live = status.hard?.max && status.hard.live != null ? status.hard.live : null;
  return { running: live ?? status.used, cap: status.cap, known: live != null };
}
const WORDING = 'Builds at once';

const ago = (iso?: string) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
};

/* ---------------- activity banner: "slots 4/6 · 2 queued" ---------------- */

function SummaryChip() {
  const { status } = useStatus();
  if (!status) return null;
  const b = buildsNow(status);
  const full = status.used >= status.cap || b.running >= b.cap;
  return (
    <span className={`axp-slots__summary${full ? ' is-full' : ''}`} title={`${WORDING}: ${b.running} of ${b.cap} running${b.known ? '' : ' (booked; the VPS is not reporting its live count)'}${status.queued ? `, ${status.queued} waiting` : ''} (Settings → Plugins → Agent cap)`}>
      · builds {b.running}/{b.cap}{status.queued ? ` · ${status.queued} queued` : ''}
    </span>
  );
}

/* ---------------- Builds page: the slot view ---------------- */

const WAIT_TONE: Record<WaitKind, 'danger' | 'warning' | undefined> = { stopped: 'danger', 'main-hold': 'danger', clash: 'warning', account: 'warning', cap: undefined, memory: 'warning', other: undefined };
const lvl = (p?: string): Level => (LEVELS as readonly string[]).includes(p ?? '') ? (p as Level) : 'normal';

function SlotRow({ s }: { s: Slot }) {
  const label = `${s.emergency ? 'Emergency slot' : 'Slot'} ${s.n}`;
  if (s.state === 'free') {
    return (
      <li data-axf-target={`row:slot-${s.key}`} className="axp-slots__row is-free">
        <span className="axp-slots__pos">{s.emergency ? `E${s.n}` : `#${s.n}`}</span>
        <span className="axp-slots__name"><span className="fx-muted">{label}: free</span></span>
        {s.emergency && <Chip tone="accent">Emergency</Chip>}
      </li>
    );
  }
  const what = [s.step && `step ${s.step}`, s.account && `account ${s.account}`, s.model, s.since && `since ${ago(s.since)}`].filter(Boolean).join(' · ');
  return (
    <li data-axf-target={`row:slot-${s.key}`} className="axp-slots__row">
      <span className="axp-slots__pos">{s.emergency ? `E${s.n}` : `#${s.n}`}</span>
      <span className="axp-slots__name">
        <b>{s.build || s.name || s.id || 'unknown'}</b>
        <span className="fx-small fx-muted">{label} · {s.kind === 'legacy' ? 'started before the cap' : s.state}{what ? ` · ${what}` : ''}{s.session ? ` · ${s.session}` : ''}</span>
      </span>
      {s.emergency && <Chip tone="accent">Emergency</Chip>}
      {s.over && <Chip tone="warning">Over the cap</Chip>}
      <PriorityTag build={s.build || s.name || ''} fallback={<Chip tone={LEVEL_TONE[lvl(s.priority)]}>{LEVEL_LABEL[lvl(s.priority)]}</Chip>} />
    </li>
  );
}

function QueuePanel() {
  const rt = useRuntime();
  const { status, error } = useStatus();
  const [busy, setBusy] = useState('');
  if (!status && !error) return null;
  const act = async (id: string, what: 'up' | 'cancel') => {
    setBusy(id);
    try { await api.post(`queue/${encodeURIComponent(id)}/${what}`, {}); await load(); rt.toast(what === 'up' ? 'Moved up' : 'Cancelled: it won\'t start', 'success'); }
    catch (e) { rt.toast((e as Error).message, 'danger'); }
    finally { setBusy(''); }
  };
  const view = status?.view && !status.view.error ? status.view : null;
  const b = status ? buildsNow(status) : null;
  const em = view?.counts?.emergency;
  const title = b ? `${WORDING} ${b.running}/${b.cap}${em?.cap ? ` · emergency ${em.used}/${em.cap}` : ''}${status?.queue?.length ? ` · ${status.queue.length} waiting` : ''}` : WORDING;
  const pipe = view?.pipeline;
  const slots = view?.slots ?? [];
  const queue = view?.queue ?? [];
  return (
    <Container title={title} icon="layers" className="axp-slots">
      {error && <p className="fx-small" role="alert"><Icon name="alert" size={14} /> {error}</p>}
      {status?.view?.error && <p className="fx-small" role="alert"><Icon name="alert" size={14} /> Slot view unavailable: {status.view.error}</p>}
      {pipe?.stopped && (
        <p className="axp-slots__state" role="status" data-axf-target="row:pipeline-stopped">
          <Chip tone="danger">Pipeline stopped</Chip>
          <span className="fx-small fx-muted">Nothing new starts{pipe.by ? ` · by ${pipe.by}` : ''}{pipe.at ? ` · ${ago(pipe.at)} ago` : ''}{pipe.reason ? ` · ${pipe.reason}` : ''}</span>
        </p>
      )}
      {pipe?.mainHold && (
        <p className="axp-slots__state" role="status" data-axf-target="row:main-hold">
          <Chip tone="danger">Main hold</Chip>
          <span className="fx-small fx-muted">Main is red: no build starts until it is green{pipe.mainHold.reason ? ` · ${pipe.mainHold.reason}` : ''}{pipe.mainHold.since ? ` · since ${ago(pipe.mainHold.since)}` : ''}</span>
        </p>
      )}
      {status && (
        <>
          <p className="fx-small fx-muted axp-slots__meta">
            {pipe && !pipe.stopped ? 'Pipeline running · ' : ''}Heavy steps {status.heavy?.used ?? '?'}/{status.heavy?.cap ?? '?'} · memory {status.memory?.availGb ?? '?'} GB free (floor {status.memory?.floorGb ?? '?'} GB){status.memory?.swapMb ? ` · swap ${status.memory.swapMb} MB` : ''}
          </p>
          {slots.length > 0 && (
            <ul className="axp-slots__list" aria-label="Slots">
              {slots.map((s) => <SlotRow key={s.key} s={s} />)}
            </ul>
          )}
          {queue.length ? (
            <>
              <p className="fx-small axp-slots__head"><b>Waiting ({queue.length})</b></p>
              <ol className="axp-slots__list" aria-label="Waiting for a slot">
                {queue.map((q) => (
                  <li key={q.id} data-axf-target={`row:queued-${q.id}`} className="axp-slots__row">
                    <span className="axp-slots__pos" aria-label={`Position ${q.position}`}>{q.emergency ? `E${q.position}` : `#${q.position}`}</span>
                    <span className="axp-slots__name">
                      <b>{q.build || q.name}</b>
                      <span className="fx-small fx-muted">{q.emergency ? 'emergency slot · ' : ''}{q.step ? `step ${q.step} · ` : ''}{q.model ? `${q.model} · ` : ''}{q.kind === 'swarm' ? 'swarm job' : 'headless session'}{q.by ? ` · ${q.by}` : ''} · waiting {ago(q.since)}{q.wait.detail ? ` · ${q.wait.detail}` : ''}</span>
                    </span>
                    <Chip tone={WAIT_TONE[q.wait.kind]}>{q.wait.label}</Chip>
                    <PriorityTag build={q.build || q.name} fallback={<Chip tone={LEVEL_TONE[lvl(q.priority)]}>{LEVEL_LABEL[lvl(q.priority)]}</Chip>} />
                    <span className="axp-slots__acts">
                      <Button size="sm" icon="chevron-up" disabled={busy === q.id || q.position === 1} onClick={() => void act(q.id, 'up')}>Move up</Button>
                      <Button size="sm" icon="close" tone="quiet" disabled={busy === q.id} onClick={() => void act(q.id, 'cancel')}>Cancel</Button>
                    </span>
                  </li>
                ))}
              </ol>
            </>
          ) : <p className="fx-small fx-muted">Nothing waiting{pipe?.stopped ? '.' : ': new sessions start at once while slots are free.'}</p>}
        </>
      )}
    </Container>
  );
}

/* ---------------- swarm cards: waiting for a desk ---------------- */

/** On-duty agents past the free slots wait for a desk; an agent with a running swarm job has one. */
export function deskState(status: Status, agentId: string, onDuty: string[]): 'desk' | 'waiting' | 'queued' | '' {
  if (!onDuty.includes(agentId)) return '';
  const working = new Set(status.running.filter((r) => r.kind === 'swarm' && r.state !== 'finished' && r.agent).map((r) => r.agent!));
  if (working.has(agentId)) return 'desk';
  if (status.queue.some((q) => q.kind === 'swarm' && q.agent === agentId)) return 'queued';
  const idle = onDuty.filter((id) => !working.has(id));
  return idle.indexOf(agentId) < status.free ? 'desk' : 'waiting';
}

function DeskChip({ agentId, onDuty }: { agentId: string; onDuty: string[] }) {
  const { status } = useStatus();
  if (!status) return null;
  const d = deskState(status, agentId, onDuty);
  if (d !== 'waiting' && d !== 'queued') return null;
  const pos = status.queue.find((q) => q.agent === agentId)?.position;
  return <Chip tone="warning">{d === 'queued' && pos ? `Waiting for a desk · #${pos}` : 'Waiting for a desk'}</Chip>;
}

/* ---------------- VPS build limits: Builds at once, emergency slots, the slice ---------------- */

const KIND_LABEL: Record<HardItem['kind'], string> = { session: 'running', claude: 'claude -p (no tmux)', setup: 'starting up', reserved: 'just admitted' };

function HardLimitPanel() {
  const rt = useRuntime();
  const [h, setH] = useState<HardLimit | null>(null);
  const [err, setErr] = useState('');
  const reload = () => api.call<HardLimit>('hard-limit').then((x) => { if (x.error) setErr(x.error); else { setH(x); setErr(''); } }, (e: Error) => setErr(e.message));
  useEffect(() => { void reload(); const t = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, POLL_MS); return () => clearInterval(t); }, []);
  const save = async (patch: Partial<HardLimit['limit']>) => {
    try { setH(await api.put<HardLimit>('hard-limit', patch)); void load(); rt.toast('Saved: the VPS applies it to the next launch (slice caps within 30 s)', 'success'); } catch (e) { rt.toast((e as Error).message, 'danger'); }
  };
  if (err) return <p className="fx-small" role="alert"><Icon name="alert" size={14} /> {err}</p>;
  if (!h) return <p className="fx-small fx-muted">Loading…</p>;
  const l = h.limit;
  const full = h.live != null && h.live >= h.max;
  const stale = h.source !== 'host' && h.source !== 'snapshot';
  return (
    <div className="fx-stack axp-slots__hard">
      <p className="axp-slots__hard-now" aria-live="polite">
        <Chip tone={full ? 'danger' : undefined}>{h.live ?? '?'}/{h.max} builds running</Chip>{' '}
        {h.emergency && h.emergency.max > 0 && <><Chip tone={(h.emergency.live ?? 0) >= h.emergency.max ? 'danger' : undefined}>{h.emergency.live ?? '?'}/{h.emergency.max} emergency</Chip>{' '}</>}
        <span className="fx-small fx-muted">{full ? 'Full: the VPS refuses new builds until one finishes.' : `${h.free ?? '?'} free.`}{stale ? ' Live count unavailable (the enforcer timer on the VPS is not reporting).' : h.at ? ` Counted ${ago(h.at)} ago.` : ''}</span>
      </p>
      <p className="fx-small fx-muted" style={{ margin: 0 }}>Enforced by the VPS itself: every launcher (dispatcher, axHub build_start, swarm, any claude -p) asks it, and it counts what really runs, not the queue. All builds share one systemd slice: CPU {h.slice.cpuQuotaPct ?? l.cpuQuotaPct}%{h.slice.memoryGb != null ? ` · memory ${h.slice.memoryGb}/${h.slice.memoryMaxGb ?? l.memoryMaxGb} GB · ${h.slice.tasks} tasks` : ` · memory max ${l.memoryMaxGb} GB`}. Docker test runs get {l.dockerCpus} CPUs / {l.dockerMemoryGb} GB each.</p>
      {h.items.length > 0 && (
        <details className="axp-slots__running">
          <summary className="fx-small">What counts ({h.items.length})</summary>
          <ul className="axp-slots__list">
            {h.items.map((i) => <li key={`${i.kind}-${i.name}`} className="axp-slots__row"><span className="axp-slots__name"><b>{i.name}</b><span className="fx-small fx-muted">{KIND_LABEL[i.kind] ?? i.kind}{i.pool === 'emergency' ? ' · emergency slot' : ''}{i.pid ? ` · pid ${i.pid}` : ''}{i.since ? ` · ${ago(i.since)}` : ''}</span></span></li>)}
          </ul>
        </details>
      )}
      {h.canEdit ? (
        <>
          <NumberSetting label={WORDING} hint="Sessions and swarm jobs running at once. The VPS refuses the next one past this and the queue holds it until a place frees (default 8)" value={l.maxBuilds} min={1} max={64} onSave={(v) => void save({ maxBuilds: v })} />
          <NumberSetting label="Emergency slots" hint="Places beside Builds at once for builds you send to emergency; counted apart, never used by the orchestrator (default 2, 0 = off)" value={l.emergencySlots ?? 2} min={0} max={8} onSave={(v) => void save({ emergencySlots: v })} />
          <NumberSetting label="CPU for all builds (%)" hint="100 = one core; the slice's CPUQuota" value={l.cpuQuotaPct} min={50} max={25600} onSave={(v) => void save({ cpuQuotaPct: v })} />
          <NumberSetting label="Memory for all builds (GB)" hint="The slice's MemoryMax; builds slow down near it and are stopped past it" value={l.memoryMaxGb} min={1} max={1024} onSave={(v) => void save({ memoryMaxGb: v })} />
          <NumberSetting label="Docker test run CPUs" hint="--cpus on node:* / Playwright containers" value={l.dockerCpus} min={0.25} max={64} step={0.25} onSave={(v) => void save({ dockerCpus: v })} />
          <NumberSetting label="Docker test run memory (GB)" hint="--memory on node:* / Playwright containers" value={l.dockerMemoryGb} min={0.25} max={256} step={0.25} onSave={(v) => void save({ dockerMemoryGb: v })} />
        </>
      ) : <p className="fx-small fx-muted" style={{ margin: 0 }}><Icon name="lock" size={14} /> Only Brett changes these, from his own signed-in console.</p>}
      {l.setBy && <p className="fx-small fx-muted" style={{ margin: 0 }}>Last set by {l.setBy}{l.setAt ? `, ${ago(l.setAt)} ago` : ''}.</p>}
    </div>
  );
}

/* ---------------- settings ---------------- */

function NumberSetting({ label, hint, value, min, max, step = 1, onSave }: { label: string; hint: string; value: number; min: number; max: number; step?: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => { setV(String(value)); }, [value]);
  const n = Number(v);
  const bad = v === '' || !Number.isFinite(n) || n < min || n > max;
  return (
    <div className="axp-slots__num">
      <TextField label={label} type="number" value={v} onChange={setV} hint={hint} error={bad ? `${min}–${max}` : undefined} />
      <Button size="sm" disabled={bad || n === value} onClick={() => onSave(Math.round(n / step) * step)}>Save</Button>
    </div>
  );
}

function SettingsPanel() {
  const rt = useRuntime();
  const [s, setS] = useState<Settings | null>(null);
  const [err, setErr] = useState('');
  const [rule, setRule] = useState<Rule>({ match: '', level: 'urgent' });
  const reload = () => api.call<Settings>('settings').then((x) => { setS(x); setErr(''); }, (e: Error) => setErr(e.message));
  useEffect(() => { void reload(); const f = () => { if (document.visibilityState === 'visible') void reload(); }; window.addEventListener('focus', f); return () => window.removeEventListener('focus', f); }, []);
  const save = async (patch: Partial<Settings>) => {
    try { setS(await api.put<Settings>('settings', patch)); void load(); rt.toast('Saved: the next launch uses it', 'success'); } catch (e) { rt.toast((e as Error).message, 'danger'); }
  };
  if (err) return <p className="fx-small" role="alert"><Icon name="alert" size={14} /> {err}</p>;
  if (!s) return <p className="fx-small fx-muted">Loading…</p>;
  const addRule = () => {
    try { new RegExp(rule.match, 'i'); } catch { rt.toast('That pattern is not a valid regular expression', 'danger'); return; }
    void save({ priorityRules: [...s.priorityRules, rule] }); setRule({ match: '', level: 'urgent' });
  };
  return (
    <div className="fx-stack">
      <p className="fx-small fx-muted" style={{ margin: 0 }}>{WORDING}: <b>{s.maxAgents}</b>. One cap for every headless Claude session on the VPS (console launches, axHub build_start, orchestrator runs, swarm agents); extras wait in line and start by themselves. It is one setting, changed in Settings → Plugins → Agent cap → {WORDING} (Brett only).</p>
      <NumberSetting label="Max heavy steps at once" hint="pnpm/vite builds, docker node:22 test runs, Playwright (default 3)" value={s.maxHeavy} min={1} max={32} onSave={(v) => void save({ maxHeavy: v })} />
      <NumberSetting label="Memory floor (GB)" hint="Don't start a new one while less memory than this is free (default 2; 0 = off)" value={s.minFreeGb} min={0} max={64} step={0.5} onSave={(v) => void save({ minFreeGb: v })} />
      <NumberSetting label="Close finished sessions after (s)" hint="The result stays on screen this long, then the window closes; the log stays (default 120)" value={s.closeFinishedAfterSec} min={0} max={86400} onSave={(v) => void save({ closeFinishedAfterSec: v })} />
      <div>
        <p className="fx-small" style={{ margin: 0 }}><b>Priority rules</b> <span className="fx-muted">· first match on the session name wins; Boss, then Urgent, start first; same priority = first come, first served</span></p>
        <ul className="axp-slots__list">
          {s.priorityRules.map((r, i) => (
            <li key={`${r.match}-${i}`} className="axp-slots__row">
              <span className="axp-slots__name fx-mono">{r.match}</span>
              <Chip tone={LEVEL_TONE[r.level]}>{LEVEL_LABEL[r.level]}</Chip>
              <Button size="sm" icon="close" tone="quiet" onClick={() => void save({ priorityRules: s.priorityRules.filter((_, j) => j !== i) })}>Remove</Button>
            </li>
          ))}
        </ul>
        <div className="axp-slots__num">
          <TextField label="Name matches (regex)" value={rule.match} onChange={(m) => setRule({ ...rule, match: m })} mono placeholder="^hotfix" />
          <SelectField label="Priority" value={rule.level} options={LEVELS.map((l) => ({ value: l, label: LEVEL_LABEL[l] }))} onChange={(l) => setRule({ ...rule, level: l as Level })} />
          <Button size="sm" icon="plus" disabled={!rule.match.trim()} onClick={addRule}>Add rule</Button>
        </div>
      </div>
      <p className="fx-small fx-muted" style={{ margin: 0 }}>Systems check warns when the memory guard holds starts {s.guardWarnTrips}+ times in an hour, or swap stays over {s.swapWarnMb} MB for {s.swapWarnMin} min.</p>
    </div>
  );
}

export const plugin: AxfWebLibrary = {
  id: 'ai.amberx.axf.console.agent-slots',
  label: 'Agent cap',
  version: '0.1.0',
  builtWith: { model: 'opus', builtAt: '2026-11-01' },
  appMenu,
  settingsTabs: [{ id: FOLDER, label: 'Agent cap', icon: 'layers', order: 46, parent: 'plugins' }],
  settingsPanels: [
    { id: 'agent-slots.hard-limit', tab: FOLDER, title: 'VPS build limits', icon: 'lock', order: 5, render: () => <HardLimitPanel /> },
    { id: 'agent-slots.settings', tab: FOLDER, title: 'Agent cap', icon: 'layers', order: 10, render: () => <SettingsPanel /> },
    { id: 'agent-slots.queue', tab: FOLDER, title: 'Queue', icon: 'list', order: 20, render: () => <QueuePanel /> },
    { id: 'agent-slots.lifecycle', tab: FOLDER, title: 'Install & uninstall', icon: 'package', order: 90, render: () => <PluginLifecyclePanel folder={FOLDER} /> },
  ],
  slots: {
    'activity.summary': [{ id: 'agent-slots.summary', render: () => <SummaryChip /> }],
    'builds.top': [{ id: 'agent-slots.queue', render: () => <QueuePanel /> }],
    'build.queue.top': [{ id: 'agent-slots.build-queue', render: () => <QueuePanel /> }], // the real queue, on the Build queue screen
    // the Breakroom (agent swarm) settings show the same panel: one store, so a change in either place is the same change
    'swarm.settings.desks': [{ id: 'agent-slots.desks', render: () => <SettingsPanel /> }],
    'swarm.agent.status': [{ id: 'agent-slots.desk', render: (p) => <DeskChip agentId={String(p.agentId ?? '')} onDuty={Array.isArray(p.onDuty) ? (p.onDuty as string[]) : []} /> }],
  },
};
