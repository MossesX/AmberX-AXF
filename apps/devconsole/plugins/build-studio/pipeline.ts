/**
 * The pipeline hook (build-pipeline@1; the contract is PIPELINE.md).
 *
 * Build Studio owns the plans, the queue and the one status field. A pipeline is whatever takes builds from the queue
 * and reports back. It never reads Build Studio's rows: it asks through the shell (`build-studio.pipeline.next`,
 * `.running`, `.groups`, `.slots`, `.waits`, `.kills`) and reports through `build-studio.pipeline.report`; Build
 * Studio checks every move against the contract. Whoever drives a pipeline says it is there with
 * `build-studio.pipeline.hello` (its name, its state, a note); with nobody saying so, the status is `off`, queued
 * builds keep "Waiting for pipeline" and nothing starts. There is no stub.
 *
 * Every step the pipeline takes carries the model it runs on (never a blank), what "done" means for it, and its
 * brief: the rules the build follows (handed in by the caller: this plugin keeps no rules of its own), the step, the
 * files it may touch, then "Done means". A step's sub-steps are part of it: its text, as sent, holds every one of them
 * (number, title, full text) after the step's own, so the splitter and the brief get them all (`withSubSteps`).
 *
 * Where it runs: every step slot the pipeline is told of says where its step runs, RunPod or the VPS (`slotsReport`:
 * the place written on the step when it started), and a free slot says where the next step goes (the switch).
 *
 * How many at once: the number of step slots is the slot limit worked out from the power (`slotlimit.ts`, put on the
 * document with `model.withSlotLimit`), and the report says the number and where it came from (`limitReport`): the
 * power and what runs out first, or his own number. With no limit handed over it is the number set by hand.
 *
 * Brought over from the old console's Build Studio (`server/pipeline.py`, `web/pipeline.ts`). Pure: no I/O.
 */
import { CONTRACT } from './contract';
import {
  RUNS_OUT_SAID, SLOTS_SIDE_DEFAULT, SLOTS_SIDE_SAID, SLOT_MODE_LABEL, designed, now, runSteps, stepModel, stepTextWithSubSteps, subStepCount,
  type Doc, type Item, type Rec, type SlotLimit, type SlotsSide, type Step,
} from './model';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const CAPABILITY = 'build-pipeline@1';
export const WAITING = 'Waiting for pipeline';
export const NONE_ID = 'none';
/** A pipeline that has not said hello for this long is not there. */
export const HELLO_MAX_MS = 10 * 60 * 1000;
const DONE_MEANS: readonly string[] = CONTRACT.stepBrief.doneMeans;

export interface PipelineStatus { id: string; label: string; built: boolean; state: string; note: string; at?: string }
/** One rule a build follows, as the rules' owner hands it over. */
export interface BuildRule { id: string; n?: number; title: string; text: string; why?: string; appliesTo?: string[] }

/** What a pipeline says of itself, cleaned (`pipeline.hello`). */
export function hello(args: Rec): PipelineStatus {
  const t = (v: unknown, cap: number) => String(v ?? '').trim().slice(0, cap);
  return { id: t(args.adapter ?? args.id, 60) || 'pipeline', label: t(args.label, 80) || 'Pipeline', built: args.built !== false, state: t(args.state, 30) || 'ready', note: t(args.note, 400), at: now() };
}

/** The pipeline as Build Studio sees it now: the last hello when it is fresh, else nobody. */
export function status(last: unknown, atMs = Date.now()): PipelineStatus {
  const p = last && typeof last === 'object' ? (last as Rec) : null;
  const at = p && typeof p.at === 'string' ? Date.parse(p.at) : NaN;
  if (p && !Number.isNaN(at) && atMs - at <= HELLO_MAX_MS) return { id: String(p.id), label: String(p.label), built: p.built !== false, state: String(p.state), note: String(p.note ?? ''), at: p.at };
  return {
    id: NONE_ID, label: 'No pipeline', built: false, state: 'off',
    note: p ? `The pipeline (${String(p.label)}) has not been heard from since ${String(p.at)}: queued builds wait in queue order.` : 'No pipeline is running: queued builds wait in queue order.',
  };
}

/** What "done" means for a step: its own checks first, then the contract's defaults. */
export function doneMeans(step: Step): string[] {
  const out: string[] = [];
  for (const c of [...(step.checks ?? []), ...DONE_MEANS]) if (c && !out.includes(c)) out.push(c);
  return out;
}

/** The rules as the text at the top of a step's brief ("" when there are none). */
export function rulesBrief(rules: readonly BuildRule[]): string {
  if (!rules.length) return '';
  return ['Rules every build follows (only rules that are on):', ...rules.map((r, i) => `${i + 1}. ${r.title}: ${r.text}`.replace(/[: ]+$/, ''))].join('\n');
}

/** The one step brief: the rules, `Step: <title>` and its text, the files it may touch, then `Done means:` (numbered). */
export function stepBrief(rulesText: string, step: Step): string {
  const files: string[] = step.files ?? [];
  const head = step.filesFrom === 'splitter'
    ? "Where the splitter expects this step to work (worked out from the step's text; it runs side by side with steps that work elsewhere, so stay inside these where you can):\n"
    : 'Files this step may touch:\n';
  return [
    rulesText, `Step: ${step.title ?? ''}`, step.text || '',
    files.length ? head + files.map((f) => `- ${f}`).join('\n') : '',
    `Done means:\n${doneMeans(step).map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
  ].filter(Boolean).join('\n\n');
}

/**
 * A step as it is sent: its `text` with every sub-step under it (3.1, 3.2: numbered from the step), `subSteps` still
 * there as the same list in parts. A step with none is the step itself, untouched.
 */
export function withSubSteps(step: Step, stepNumber: number): Step {
  return subStepCount(step) ? { ...step, text: stepTextWithSubSteps(step, stepNumber) } : step;
}

/**
 * A build as the pipeline takes it: a copy with `rules` and, on every step, the model it runs on (`model`,
 * `modelFrom`, `modelWhy`, `modelPick` = what was picked by hand), `doneMeans` and `brief`. `steps` are the steps that
 * run: the build steps the splitter made when there are some (the plan's own then go along as `planSteps`), else the
 * plan's own. Every step sent, run or not, has its sub-steps in its text (`withSubSteps`). The item is never changed.
 */
export function forPipeline(item: Item, rules: readonly BuildRule[] = []): Item {
  const head = rulesBrief(rules);
  const out: Item = JSON.parse(JSON.stringify(item));
  out.rules = rules.map((r, i) => ({ id: r.id, n: r.n ?? i + 1, title: r.title, text: r.text, why: r.why ?? '', appliesTo: r.appliesTo ?? [] }));
  // what runs: the build steps the splitter made from the plan when there are some (then the plan's own steps go along
  // as `planSteps`, as they were written: never run, never reported on), else the plan's own steps
  const made = designed(item);
  const run: Step[] = runSteps(item);
  if (made) { out.planSteps = (out.steps as Step[]).map((st, i) => withSubSteps(st, i + 1)); delete out.buildSteps; }
  out.steps = (JSON.parse(JSON.stringify(run)) as Step[]).map((st, i) => {
    const m = stepModel(item, run[i]!);
    const next: Step = { ...withSubSteps(st, i + 1), modelPick: st.model || '', model: m.model, modelFrom: m.source, modelWhy: m.why };
    next.doneMeans = doneMeans(next);
    next.brief = stepBrief(head, next);
    return next;
  });
  return out;
}

/** What is kept on a build when it reaches the queue or is pulled back before it starts (`build.pipeline`). */
export function handOver(item: Item, op: 'accept' | 'recall', pipe: PipelineStatus, rules = 0): Rec {
  const s = rules === 1 ? '' : 's';
  const r = op === 'recall' ? { state: 'recalled', note: 'Recalled before it started' }
    : pipe.state === 'off' ? { state: 'waiting', note: WAITING + (rules ? ` · ${rules} rule${s} in every step's brief` : '') }
      : { state: 'queued', note: `In ${pipe.label}'s queue` + (rules ? ` · ${rules} rule${s} in every step's brief` : '') };
  item.build = { ...(item.build ?? {}), pipeline: { adapter: pipe.id, ...r, at: now() } };
  return r;
}

/** Where a step runs, as it was written on it when it started (`step.place`); a step from before places were kept ran on the VPS. */
export function stepWhere(step: Step | null | undefined): { where: SlotsSide; whereSaid: string; pod: string } {
  const p: Rec = step && typeof step.place === 'object' && step.place ? step.place : {};
  const where: SlotsSide = p.where === 'runpod' ? 'runpod' : 'vps';
  const t = (v: unknown) => (typeof v === 'string' ? v : '').slice(0, 120);
  return { where, whereSaid: SLOTS_SIDE_SAID[where], pod: where === 'runpod' ? t(p.podName) || t(p.pod) : '' };
}

/**
 * The number of steps that run at once and where it came from, as the pipeline reports it (from `model.stepSlots`):
 * `limit` (the number), `limitFrom` (`power`: worked out, or `setting`: the number set by hand), `limitMode`
 * (automatic | own) with its word, what runs out first with its word, `limitWhy` (one line), `limitTop` (the fixed
 * top: null on RunPod, where there is none), `waiting` (true when running steps are at or past it: new ones wait)
 * and `limitLine`, all of it in one plain line.
 */
export function limitReport(slots: Rec): Rec {
  const lim: SlotLimit | null = slots?.limit && typeof slots.limit === 'object' ? slots.limit : null;
  const total = Number(slots?.total) || 0;
  const used = Number(slots?.used) || 0;
  const s = total === 1 ? '' : 's';
  const over = Math.max(0, used - total);
  const tail = over ? ` ${over} running step${over === 1 ? '' : 's'} past it ${over === 1 ? 'finishes' : 'finish'}; none is stopped, new steps wait.` : used >= total && used ? ' Every slot is taken: new steps wait.' : '';
  return {
    limit: total, limitFrom: lim ? 'power' : 'setting', limitMode: lim ? lim.mode : 'own', limitModeSaid: lim ? SLOT_MODE_LABEL[lim.mode] : 'Set by hand',
    runsOutFirst: lim ? lim.runsOutFirst : '', runsOutFirstSaid: lim ? RUNS_OUT_SAID[lim.runsOutFirst] ?? '' : '',
    limitWhy: String(slots?.why ?? ''), limitTop: slots?.max ?? null, limitAutomatic: lim ? lim.automatic : null, limitGuess: lim ? lim.guess : false,
    waiting: used >= total, over,
    limitLine: `${total} step slot${s}. ${String(slots?.why ?? '')}`.trim() + tail,
  };
}

/**
 * The step slots as the pipeline reports them (`model.stepSlots`), each with where it runs: a slot in use says where
 * its step runs (`where`, `whereSaid`: RunPod | VPS, and `pod`), a free one where the next step goes (`next`: the
 * side the switch is on). With it: how many run on each side, which side is on, and one plain line. A step that
 * runs keeps its place when the switch changes, so both sides can show at once in the middle of a build. And how
 * many run at once, with where that number came from (`limitReport`).
 */
export function slotsReport(doc: Doc, slots: Rec, on: SlotsSide = SLOTS_SIDE_DEFAULT): Rec {
  const side: SlotsSide = on === 'runpod' ? 'runpod' : 'vps';
  const rows: Rec[] = Array.isArray(slots?.slots) ? slots.slots : [];
  const count: Record<SlotsSide, number> = { vps: 0, runpod: 0 };
  const out = rows.map((row) => {
    if (row.empty) return { ...row, next: side, nextSaid: SLOTS_SIDE_SAID[side] };
    const it = doc.items.find((x) => x.id === row.id);
    const w = stepWhere(it ? runSteps(it).find((st) => st.id === row.step) : null);
    count[w.where] += 1;
    return { ...row, ...w };
  });
  const used = count.vps + count.runpod;
  const parts = (['runpod', 'vps'] as const).filter((k) => count[k]).map((k) => `${count[k]} on ${SLOTS_SIDE_SAID[k]}`);
  return {
    ...slots, slots: out, where: side, whereSaid: SLOTS_SIDE_SAID[side], running: count, ...limitReport(slots),
    whereLine: used ? `${parts.join(', ')}. New steps go to ${SLOTS_SIDE_SAID[side]}.` : `No step is running. New steps go to ${SLOTS_SIDE_SAID[side]}.`,
  };
}
