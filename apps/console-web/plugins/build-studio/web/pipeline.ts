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
}

/** The step statuses (contract.json → stepStatuses; test.py fails if they drift). */
export type StepStatus = 'todo' | 'running' | 'done' | 'failed' | 'skipped';

/** One step as the pipeline takes it: every field the server sends (test.py fails if a field is sent and not declared here,
 *  or declared and not sent). */
export interface PipelineStep {
  id: string; title: string; text: string; model: string; files: string[];
  /** the step's own "done means" lines (set with step-edit), listed before the contract's defaults */
  checks: string[];
  status: StepStatus; done: boolean; result: string; createdAt: string; updatedAt: string;
  doneMeans: string[]; brief: string;
}

/** The brake (`control` in `state` and `pipeline/next`; server model.control): while paused nothing new starts, and at
 *  most `cap` builds (contract.json → pipelineControl.cap) are in the pipeline at once; `room` = how many more may start;
 *  `fixCap` = how many fix PRs one build may get; `tester` = the Tester lane's own slots (contract.json →
 *  pipelineControl.testerCap), counted apart from `cap`: live builds and Tester runs never share a queue or a slot. */
export interface PipelineControl { paused: boolean; why: string; by: string; at: string; cap: number; fixCap: number; active: number; room: number; tester?: TesterSlots; testerAgent?: TesterAgent }

/** The Tester lane's slots (`control.tester`, `GET tester` → `slots`; server model.tester_slots). */
export interface TesterSlots { cap: number; active: number; room: number }

/** Who runs the Tester's runs (`control.testerAgent`, `GET tester` → `agent`; server model.tester_agent): `agent` empty =
 *  none assigned yet, `model` empty = the default (`default`, contract.json → pipelineControl.testerModel, opus). */
export interface TesterAgent { agent: string; model: string; by: string; at: string; default: string; runsAs: string; runsModel: string }

/** The statuses only the pipeline may set (contract.json → pipeline). */
export type PipelineStatusId = Exclude<Status, 'planned' | 'pending' | 'tester'>;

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
