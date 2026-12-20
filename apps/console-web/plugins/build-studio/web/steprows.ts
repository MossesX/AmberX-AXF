/**
 * Build Studio steps as expandable rows (Brett, Dec 18 2026: "I want the steps to be as expandable rows." … "It can be
 * two lines. One header line and then more information in smaller text. In different colors."): what the collapsed
 * row's second line says, piece by piece with a tone each (the tone is a theme token in build-studio.css, never a
 * colour here), and which rows are open (kept in the page's store while Build Studio is on screen).
 *
 * Pure data only: no React, so test.mts runs it under Node.
 */
import type { Item, Step } from './api';
import type { StepSlot } from './pipeline';

/** A piece's tone; build-studio.css maps each one to a theme token (`.axp-bs-bit[data-tone=…]`). */
export type BitTone = 'muted' | 'accent' | 'info' | 'success' | 'warning' | 'danger';
export const BIT_TONES: readonly BitTone[] = ['muted', 'accent', 'info', 'success', 'warning', 'danger'];
/** One piece of the info line: what it is (status, slot, time, model, files, checks, result), its words and tone. */
export interface StepBit { id: string; text: string; tone: BitTone }

/** A step status's tone (contract.json → stepStatuses); the status badge and the row's edge use it too. */
export const STEP_TONE: Record<string, BitTone> = { todo: 'muted', running: 'accent', done: 'success', failed: 'danger', skipped: 'warning' };
const STATUS_WORDS: Record<string, string> = { todo: 'to do', running: 'running', done: 'done', failed: 'failed', skipped: 'skipped' };

/** A step's status as shown: a step ticked done in the editor reads done even before the pipeline has run it. */
export const stepStatus = (st: Pick<Step, 'status' | 'done'>) => (st.done && (!st.status || st.status === 'todo') ? 'done' : st.status || 'todo');

const ok = (iso?: string | null) => !!iso && !Number.isNaN(Date.parse(iso));
/** "4m 30s", "2h 5m", "3d 1h". */
export function took(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}
/** The start of a text on one line, cut at a word with "…" (the row expands for the rest). */
export function lead(text: string, n = 90): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, '')}…` : t;
}
const cap = (m: string) => (m ? m[0]!.toUpperCase() + m.slice(1) : '');
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/* ---------------------------------------------------------------- model assignment */

/** What a model is called in a picker: Fable, Opus, or (no pick by hand) the splitter's pick. */
export const modelName = (m: string) => cap(m) || 'Splitter picks';
/** How a caller says "no pick by hand" (the server's MODEL_AUTO); a picker's value for it. */
export const AUTO = 'auto';
/** Who decided a step's model, in two or three words (the Model column and the Model dialog). */
export const SOURCE_WORDS: Record<string, string> = { step: 'picked for this step', build: 'the build\'s pick', auto: 'splitter\'s pick' };
/** A step's model as its row says it: the model it runs on and who decided ("Fable · splitter's pick"); a step from an
 *  older server (no `runsOn`) says its own pick, or nothing. */
export function modelText(st: Pick<Step, 'model' | 'runsOn'>): string {
  const r = st.runsOn;
  return r?.model ? `${cap(r.model)} · ${SOURCE_WORDS[r.source] ?? r.source}` : cap(st.model);
}
/** Whether a step's model can still change: not while it runs or once it has run in the pipeline (server MODEL_LOCKED). */
export const modelLocked = (it: Pick<Item, 'stage' | 'canAssign'>, st: Pick<Step, 'status'>) =>
  it.canAssign === false || (it.stage === 'pipeline' && ['running', 'done', 'skipped'].includes(st.status));

/**
 * The Model dialog's picks before they are assigned: `build` and `steps[id]` hold a pick that differs from what is saved
 * (fable, opus or auto). Staging a pick equal to what is saved drops it, so `changes` is exactly what Assign will send.
 */
export interface ModelDraft { id: string; build?: string; steps: Record<string, string> }
export function stagePick(d: ModelDraft, it: Pick<Item, 'model' | 'steps'>, target: string, model: string): ModelDraft {
  const m = model === AUTO || !model ? AUTO : model.toLowerCase();
  const same = (saved: string) => (saved || AUTO) === m;
  if (target === 'build') { const { build: _b, ...rest } = d; return same(it.model) ? rest : { ...rest, build: m }; }
  const st = findStep(it, target);
  if (!st) return d;
  const { [st.id]: _s, ...steps } = d.steps;
  return { ...d, steps: same(st.model) ? steps : { ...steps, [st.id]: m } };
}
export const draftCount = (d: ModelDraft) => (d.build !== undefined ? 1 : 0) + Object.keys(d.steps).length;
/** The model a step would run on with the dialog's picks applied (the step's pick, else the build's, else the splitter's). */
export function draftModel(d: ModelDraft, it: Pick<Item, 'model'>, st: Pick<Step, 'id' | 'model' | 'runsOn'>): { model: string; source: string } {
  const own = d.steps[st.id] ?? (st.model || AUTO);
  if (own !== AUTO) return { model: own, source: 'step' };
  const b = d.build ?? (it.model || AUTO);
  if (b !== AUTO) return { model: b, source: 'build' };
  return { model: st.runsOn?.suggested ?? '', source: 'auto' };
}

/** One model-assignment menu entry: its id, words and the registered action it runs (`build-studio.<verb>:<args…>`). */
export interface ModelEntry { id: string; label: string; icon: string; action: string }
const actOf = (verb: string, ...args: string[]) => `build-studio.${verb}:${args.map((a) => encodeURIComponent(a)).join(':')}`;
/**
 * The Model assignment submenu of a plan or build (no `st`) or of one of its steps: first the Model dialog (every step
 * with the splitter's pick and why), then the quick picks for what was clicked, without the one already set. Empty once
 * nothing is left to run (landing, landed); a step that is running or has run offers the dialog only (it keeps its model).
 */
export function modelMenu(it: Pick<Item, 'id' | 'model' | 'stage' | 'canAssign'>, st?: Pick<Step, 'id' | 'model' | 'status'>, models: readonly string[] = ['fable', 'opus']): ModelEntry[] {
  if (it.canAssign === false) return [];
  const all = [AUTO, ...models.filter(Boolean)];
  const open: ModelEntry = { id: 'models-open', label: st ? 'Model dialog… (select for this step)' : 'Model dialog… (every step, suggested model and why)', icon: 'sliders', action: actOf('models', it.id, ...(st ? [st.id] : [])) };
  const picks = st
    ? (modelLocked(it, st) ? [] : all.filter((m) => m !== (st.model || AUTO)).map((m) => ({ id: `m-${m}`, label: m === AUTO ? 'This step: no pick of its own' : `This step: ${modelName(m)}`, icon: 'sparkles', action: actOf('step-model', it.id, st.id, m) })))
    : all.filter((m) => m !== (it.model || AUTO)).map((m) => ({ id: `m-${m}`, label: m === AUTO ? 'Entire build: the splitter picks for each step' : `Entire build: ${modelName(m)}`, icon: 'sparkles', action: actOf('model', it.id, m) }));
  return [open, ...picks];
}

/** The slot a step runs in right now (the pipeline's step slots), if any. */
export function slotOf(slots: readonly StepSlot[] | undefined, build: string, step: string): Extract<StepSlot, { id: string }> | null {
  for (const sl of slots ?? []) if (!sl.empty && sl.id === build && sl.step === step) return sl;
  return null;
}

/**
 * How long a running step is past the time cap (ms; null = it isn't): over `capMin` minutes since its run started, or
 * already marked over time by the server's clock. Never a reason to stop it: only the loop check stops a step.
 */
export function overTime(st: Pick<Step, 'status' | 'runAt' | 'updatedAt' | 'overtime'>, capMin: number | undefined, now = Date.now()): number | null {
  if (st.status !== 'running' || !capMin) return null;
  const from = ok(st.runAt) ? Date.parse(st.runAt!) : ok(st.updatedAt) ? Date.parse(st.updatedAt) : NaN;
  if (!Number.isFinite(from)) return st.overtime ? 0 : null;
  const ran = now - from;
  return ran >= capMin * 60000 || st.overtime ? ran : null;
}

/** The run marks as words: over time (how long of the cap, Brett's answer), being stopped, stuck in a loop. */
export function runMarks(st: Step, capMin: number | undefined, now = Date.now()): StepBit[] {
  const out: StepBit[] = [];
  const over = overTime(st, capMin, now);
  if (over !== null) out.push({ id: 'overtime', text: `Over time · ${took(over)} of ${capMin}m${st.overtime?.answer === 'keep' ? ' · keep going' : ''}`, tone: 'warning' });
  if (st.kill && st.status === 'running') out.push({ id: 'kill', text: st.kill.reason === 'loop' ? 'Stopping: stuck in a loop' : `Stopping (Kill it${st.kill.by ? `, ${st.kill.by}` : ''})`, tone: 'danger' });
  else if (st.stuck) out.push({ id: 'stuck', text: `Stuck in a loop: ${lead(st.stuck.what, 70)}`, tone: 'danger' });
  return out;
}

/**
 * The collapsed row's second line, in order: status words, the run marks (over time, stopping, stuck in a loop), the slot and lane it runs in, how long it has run (or when it
 * last changed), model, files touched, its own checks, and the start of its result. Empty pieces are left out.
 */
export function stepBits(st: Step, o: { slot?: Extract<StepSlot, { id: string }> | null; now?: number; capMin?: number } = {}): StepBit[] {
  const now = o.now ?? Date.now();
  const status = stepStatus(st);
  const out: StepBit[] = [{ id: 'status', text: STATUS_WORDS[status] ?? status, tone: STEP_TONE[status] ?? 'muted' }, ...runMarks(st, o.capMin, now)];
  if (o.slot) out.push({ id: 'slot', text: `slot ${o.slot.slot}${o.slot.lane === 'test' ? ' · test lane' : ''}`, tone: 'accent' });
  if (o.slot && ok(o.slot.since)) out.push({ id: 'time', text: `running ${took(now - Date.parse(o.slot.since))}`, tone: 'muted' });
  else if (ok(st.updatedAt) && status !== 'todo') out.push({ id: 'time', text: `${status === 'running' ? 'since' : 'changed'} ${took(now - Date.parse(st.updatedAt))} ago`, tone: 'muted' });
  const mt = modelText(st);
  if (mt) out.push({ id: 'model', text: mt, tone: st.runsOn && st.runsOn.source !== 'auto' ? 'accent' : 'info' });
  if (st.files?.length) out.push({ id: 'files', text: plural(st.files.length, 'file'), tone: 'info' });
  if (st.checks?.length) out.push({ id: 'checks', text: plural(st.checks.length, 'check'), tone: 'muted' });
  const res = lead(st.result);
  if (res) out.push({ id: 'result', text: res, tone: status === 'done' ? 'success' : status === 'failed' ? 'danger' : status === 'skipped' ? 'warning' : 'muted' });
  else if (!o.slot && status === 'todo' && st.text) out.push({ id: 'text', text: lead(st.text), tone: 'muted' });
  return out;
}

/* ---------------------------------------------------------------- open rows */

/** A row's key in the open list: `<plan or build id>|<step id>` (the same step shows in the editor, the grid and the drawer). */
export const openKey = (item: string, step: string) => `${item}|${step}`;
/** The open step ids of one plan or build. */
export const openSteps = (open: readonly string[], item: string) => open.filter((k) => k.startsWith(`${item}|`)).map((k) => k.slice(item.length + 1));

/** Open or close one row (`on` undefined = flip). */
export function setOpen(open: readonly string[], item: string, step: string, on?: boolean): string[] {
  const k = openKey(item, step);
  const has = open.includes(k);
  const want = on ?? !has;
  return want === has ? [...open] : want ? [...open, k] : open.filter((x) => x !== k);
}

/** Expand all (`on` true) or collapse all of one plan's steps; other plans' rows stay as they are. */
export function setAll(open: readonly string[], it: Pick<Item, 'id' | 'steps'>, on: boolean): string[] {
  const rest = open.filter((k) => !k.startsWith(`${it.id}|`));
  return on ? [...rest, ...it.steps.map((s) => openKey(it.id, s.id))] : rest;
}

/**
 * A tap on a row flips it; a programmatic click (console-control focus selects the row with `element.click()`, whose
 * `detail` is 0) only opens it, so focusing a step that is already open never folds it.
 */
export const rowClick = (open: readonly string[], item: string, step: string, programmatic: boolean) => setOpen(open, item, step, programmatic ? true : undefined);

/** A step by its number (1-based, "3", "step 3"), its id ("s3") or words of its title; null when none matches. */
export function findStep(it: Pick<Item, 'steps'>, ref: string): Step | null {
  const r = String(ref ?? '').trim();
  if (!r) return null;
  const byId = it.steps.find((s) => s.id === r);
  if (byId) return byId;
  const n = /^(?:step\s*)?#?(\d+)$/i.exec(r);
  if (n) return it.steps[Number(n[1]) - 1] ?? null;
  const w = r.toLowerCase().split(/\s+/).filter(Boolean);
  return it.steps.find((s) => w.every((t) => s.title.toLowerCase().includes(t))) ?? null;
}
