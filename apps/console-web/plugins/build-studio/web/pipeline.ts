/**
 * The pipeline contract, typed (build-pipeline@1; the spec is ../PIPELINE.md, the Python twin server/pipeline.py).
 * Build Studio owns the queue and the one status field; a pipeline is one adapter that takes queued builds and reports.
 */
import type { Status } from './api';

/** What a pipeline adapter answers about itself (`GET pipeline/status`). */
export interface PipelineStatus { id: string; label?: string; built: boolean; state: 'waiting' | 'idle' | 'running' | 'paused' | 'error' | string; note: string }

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
  /** which lane it runs in (pipeline/next and build-studio@1.next): an emergency build runs outside the regular slots */
  lane?: 'regular' | 'emergency';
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

/** The brake (`control` in `state` and `pipeline/next`; server model.control): while paused nothing new starts (either
 *  lane). Regular lane: `cap` slots, `active` builds in them, `room` = how many more may start. Emergency lane, outside
 *  the regular slots: `emergencyCap`, `emergencyActive`, `emergencyRoom`. The counts are live settings (route `slots`,
 *  within `limits`; raising one is Brett's own click); `fixCap` = how many fix PRs one build may get. */
export interface PipelineControl {
  paused: boolean; why: string; by: string; at: string; cap: number; fixCap: number; active: number; room: number;
  emergencyCap: number; emergencyActive: number; emergencyRoom: number; running: number;
  regularSlots: number; emergencySlots: number; slotsBy: string; slotsAt: string;
  limits: Record<'regular' | 'emergency', { min: number; max: number }>; defaults: Record<'regular' | 'emergency', number>;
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
