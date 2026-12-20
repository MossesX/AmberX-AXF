/**
 * The pipeline contract, typed (build-pipeline@1; the spec is ../PIPELINE.md, the Python twin server/pipeline.py).
 * Build Studio owns the queue and the one status field; a pipeline is one adapter that takes queued builds and reports.
 */
import type { Status } from './api';

/** What a pipeline adapter answers about itself (`GET pipeline/status`). */
export interface PipelineStatus { id: string; label?: string; built: boolean; state: 'off' | 'ready' | 'working' | 'stuck' | 'paused' | 'error' | string; note: string }

/** The adapter a pipeline plugin provides (server side, `plugin_services.provide("build-pipeline@1", …)`). */
export interface PipelineAdapter {
  id: string; label: string; built: boolean;
  status(): PipelineStatus;
  /** a build reached the queue (or was re-sent as an emergency); it carries its rules. `rules` in the answer (the ids it
   *  got) is kept on build.pipeline.rules. */
  accept(item: QueuedBuild): { ok: boolean; state: string; note: string; rules?: string[] };
  /** a person pulled it back before it started */
  recall(item: QueuedBuild): { ok: boolean; state: string; note: string };
}

/** One rule a build must follow: a row of the rules table that is on and applies to the build (server/rules.py rules_for). */
export interface BuildRule { id: string; /** its number in the table (the order every brief lists them in) */ n: number; title: string; text: string; why: string; appliesTo: string[] }

/** One build as the pipeline takes it from the queue (`GET pipeline/next`, and `accept(item)`). */
export interface QueuedBuild {
  id: string; title: string; notes: string; priority: string; model: string; emergency: boolean; queueRank: number;
  /** what kind of build it is (ui, server, data…; empty = not said): picks the rules it reads */
  scopes: string[];
  /** the rules part: the rules that are on, in order, for its scopes (the one read: rules_for) */
  rules: BuildRule[];
  /** `brief` = the one template (server/pipeline.py step_brief): the rules, the step's title and text, the files it may
   *  touch, then `Done means:` = `doneMeans` numbered (the step's own `checks` first, then contract.json → stepBrief.doneMeans).
   *  It is what whoever builds the step is given. */
  steps: PipelineStep[];
  /** the lane it is in (contract.json → lanes): 'test' = sent to the test lane (its own queue, pause and slot; over at
   *  built, never landed); '' = the live line */
  lane?: '' | 'test';
  /** while a test build runs: its row in the test log (GET test-log/{id}); testRuns = how many runs it has had */
  testRun?: string; testRuns?: number;
  /** a test build sent with land: true (contract.json → lanes.test.land): it lands like a live build, over at landed or failed */
  testLand?: boolean;
}

/** The step statuses (contract.json → stepStatuses; test.py fails if they drift). */
export type StepStatus = 'todo' | 'running' | 'done' | 'failed' | 'skipped';

/** One step as the pipeline takes it: every field the server sends (test.py fails if a field is sent and not declared here,
 *  or declared and not sent). */
export interface PipelineStep {
  id: string; title: string; text: string; model: string; files: string[];
  /** who listed `files`: 'plan' = the plan (a person or the planner; a step touching anything else fails), 'splitter' =
   *  the pipeline's splitter worked them out before the build started (actual files, or new files the step creates,
   *  from the step's text or the splitter's model pass; touching more is allowed and reported) */
  filesFrom: 'plan' | 'splitter';
  /** the steps (ids) whose work this one needs first, whatever the files: the splitter's wait-for-a-step (the fixer
   *  after the fix store); the groups put it after every group holding one of them */
  after: string[];
  /** the step's own "done means" lines (set with step-edit), listed before the contract's defaults */
  checks: string[];
  status: StepStatus; done: boolean; result: string; createdAt: string; updatedAt: string;
  doneMeans: string[]; brief: string;
  /** model assignment (Dec 19 2026): `model` above is the model the step runs on (never blank): its pick by hand, else
   *  the build's pick, else the splitter's own pick. `modelPick` = what was picked by hand for the step ('' = nothing),
   *  `modelFrom` = who decided, `modelWhy` = the reason in words; `runsOn` = the same with the splitter's suggestion. */
  modelPick: string; modelFrom: ModelSource; modelWhy: string; runsOn: StepModel;
}

/** Who decided a step's model: `step` = picked by hand for the step, `build` = the build's pick (its default), `auto` =
 *  the splitter (model-policy@1's word list over the step's title and text; server model.advise_model). */
export type ModelSource = 'step' | 'build' | 'auto';
/** The model one step runs on and why (server model.step_model). `suggested` is always the splitter's own pick. */
export interface StepModel { model: string; source: ModelSource; why: string; suggested: string; suggestedWhy: string }
/** The build's line of the Model dialog (server model.build_model): `model` = the pick by hand ('' = the splitter picks
 *  per step), `suggestedWhy` = how many steps the splitter gives Fable, `runs` = steps per model as they stand. */
export interface BuildModels { model: string; source: 'build' | 'auto'; suggested: string; suggestedWhy: string; runs: Record<string, number> }

/** The brake (`control` in `state` and `pipeline/next`; server model.control): while paused nothing new starts, and at
 *  most `cap` builds are in the pipeline at once (builds at once: a Build Studio setting, POST pipeline/cap, within
 *  contract.json's `capMin`..`capMax`, default `capDefault`; every change in `capLog`); `room` = how many more may start;
 *  `fixCap` = how many fix PRs one build may get. */
export interface CapChange { from: number; to: number; by: string; at: string; why: string }
export interface PipelineControl {
  paused: boolean; why: string; by: string; at: string; cap: number; capDefault: number; capMin: number; capMax: number; capLog: CapChange[];
  fixCap: number; active: number; room: number;
  /** how many may start now, the emergency lane included (an emergency send that finds every slot full) */
  startable?: number;
  /** live only: the emergency lane (contract.json → pipelineControl.emergency): extra slots past `cap` that only
   *  emergency sends take, how many are taken, and how many more builds may run counting them */
  emergencySlots?: number; emergencyActive?: number; emergencyRoom?: number;
  /** queued builds held because they list a file a build in the pipeline (or one held ahead of them) lists
   *  (contract.json → pipelineControl.sameFiles); each starts once what it waits on is over */
  held?: HeldBuild[];
  /** step slots (contract.json → pipelineControl.stepSlots): step runs at once in total across every build, both lanes;
   *  the same numbers on either lane's brake */
  stepSlots?: StepSlots;
  /** the step time cap (contract.json → pipelineControl.stepCap): minutes a step runs before Brett is asked about it */
  stepCap?: StepCap;
  /** the loop check's limits (contract.json → pipelineControl.loopCheck): the only time a step is stopped on its own */
  loopCheck?: LoopCheck;
  /** live only: the queue limit (contract.json → pipelineControl.queueLimit): builds that may sit in the queue at once */
  queueLimit?: QueueLimit;
  /** which lane's brake this is (pipeline/next?lane=, pipeline/running?lane=); the test lane's cap is fixed in contract.json */
  lane?: Lane;
}

/** A step running past the time cap (server model.over_time). */
export interface OverTime { id: string; title: string; step: string; n: number; stepTitle: string; runAt: string; minutes: number; cap: number; asks: number; askedAt: string; answer: '' | 'keep' | 'kill'; kill?: StepKill }
/** The step time cap (server model.step_cap): `minutes` = the setting (POST pipeline/step-cap), its range and picker choices. */
export interface StepCap { minutes: number; default: number; min: number; max: number; choices: number[]; log: CapChange[]; over: OverTime[] }
export type LoopLimit = 'repeats' | 'errors' | 'stallMinutes';
export interface LoopLimitDef { label: string; default: number; min: number; max: number; choices: number[] }
/** The loop check (server model.loop_check): its three limits (POST pipeline/loop-check), ranges, log and the steps stuck now. */
export interface LoopCheck { repeats: number; errors: number; stallMinutes: number; limits: Record<LoopLimit, LoopLimitDef>; log: (CapChange & { limit: LoopLimit })[]; stuck: { id: string; title: string; step: string; n: number; stepTitle: string; what: string; at: string }[] }
/** A step asked to stop (Kill it, or the loop check): the pipeline stops the run and reports it failed. */
export interface StepKill { reason: 'asked' | 'loop'; what: string; by: string; at: string; via: string }
/** A step over its time cap (the clock's pass): when it went over, how often Brett was asked and his last answer. */
export interface StepOverTime { since: string; asks: number; askedAt: string; nextAt: string; answer: '' | 'keep' | 'kill'; answeredBy?: string; answeredAt?: string; popup?: string }

/** One step slot: the step run in it, or empty. */
export type StepSlot = { slot: number; empty: true } | {
  slot: number; empty?: false; id: string; title: string; lane: Lane; step: string; stepTitle: string; n: number; since: string; model: string; result: string;
};
/** The step slots (server model.step_slots): `total` = the setting (POST pipeline/step-slots, `min`..`max`, default
 *  `default`), `used` of them taken, `free`, `over` = lowered under what runs (nothing new starts until enough finish),
 *  `slots` = what is in each, `log` = every change. */
export interface StepSlots { total: number; default: number; min: number; max: number; used: number; free: number; over: boolean; slots: StepSlot[]; log: CapChange[] }

/** The queue limit (server model.queue_limit): `limit` = the setting (POST pipeline/queue-limit), its range and picker
 *  choices; `count` queued now, `full` = a new send is refused (Queue full), `room`, `log` = every change. */
export interface QueueLimit { limit: number; default: number; min: number; max: number; choices: number[]; log: CapChange[]; count: number; full: boolean; room: number }

/** A queued build held off the same files as another build (PipelineControl.held). */
export interface HeldBuild {
  id: string; title: string; why: string;
  waitingOn: { id: string; title: string; status: string; files: string[] }[];
}

/** The lanes (contract.json → lanes): the live line and the test lane never share a queue, a brake or a slot. */
export type Lane = 'live' | 'test';

/** One run of a test-lane build in the test log (GET test-log/{id}; build-studio-test-run@1). */
export interface TestRunEvent { at: string; by: string; kind: string; text: string; data?: Record<string, unknown> }
export interface TestRun {
  id: string; build: string; title: string; lane: 'test'; state: 'running' | 'built' | 'failed' | 'landed' | 'recalled';
  startedBy: string; startedAt: string; finishedAt: string; updatedAt: string; steps: number; events: TestRunEvent[];
}

/** The statuses only the pipeline may set (contract.json → pipeline). */
export type PipelineStatusId = Exclude<Status, 'planned' | 'pending'>;

/** One report (`POST pipeline/report`): every field but `id` optional. */
export interface PipelineReport {
  id: string;
  status?: PipelineStatusId;
  note?: string;
  branch?: string;
  pr?: { number: number; url: string; base?: string; stackedOn?: number; state?: string };
  ci?: { state: 'pending' | 'green' | 'red' | string; url?: string };
  steps?: { id: string; status: StepStatus; result?: string; files?: string[] }[];
  /** a fix goes out as its own PR; Build Studio works out which steps it retests (those whose files it touches) */
  fixPr?: { number: number; url: string; touches: string[]; state?: string };
  merged?: { sha?: string; at?: string };
}
