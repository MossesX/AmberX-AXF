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
  /** a build reached the queue (or was re-sent as an emergency) */
  accept(item: QueuedBuild): { ok: boolean; state: string; note: string };
  /** a person pulled it back before it started */
  recall(item: QueuedBuild): { ok: boolean; state: string; note: string };
}

/** One build as the pipeline takes it from the queue (`GET pipeline/next`). */
export interface QueuedBuild {
  id: string; title: string; notes: string; priority: string; model: string; emergency: boolean; queueRank: number;
  steps: { id: string; title: string; text: string; model: string; files: string[] }[];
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
  steps?: { id: string; status: 'todo' | 'running' | 'done' | 'failed' | 'skipped'; result?: string; files?: string[] }[];
  /** a fix goes out as its own PR; Build Studio works out which steps it retests (those whose files it touches) */
  fixPr?: { number: number; url: string; touches: string[]; state?: string };
  merged?: { sha?: string; at?: string };
}
