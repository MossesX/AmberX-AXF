/**
 * What the Pipeline plugin's commands (`index.ts`) and its page (`screen.ts`) both read: its names, the words of its
 * states and the shapes they pass each other. Pure: no I/O.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rec = Record<string, any>;

export const PLUGIN = 'pipeline';
export const BS = 'build-studio';
/** How long the first ask of a switch stays armed. */
export const ARM_MS = 30_000;
/** A pass older than this means the host is not making passes. */
export const SILENT_MS = 10 * 60 * 1000;

const s = (n: number) => (n === 1 ? '' : 's');
export const ago = (ms: number): string => {
  const min = Math.max(0, Math.round(ms / 60000));
  return min < 1 ? 'just now' : min < 60 ? `${min} minute${s(min)} ago` : min < 48 * 60 ? `${Math.round(min / 60)} hour${s(Math.round(min / 60))} ago` : `${Math.round(min / 1440)} days ago`;
};

export interface Switch { on: boolean; at: string; by: string; why: string; log: Rec[] }
export interface Studio { there: boolean; driverOn: boolean; epoch: number | null; pipeline: Rec; active: number; queued: number; paused: boolean; message: string }
export interface Status { state: string; label: string; on: boolean; sw: Switch; studio: Studio; passes: Record<string, Rec | null>; alerts: Rec[]; said: string }

export const STATE_LABELS: Record<string, string> = Object.freeze({
  off: 'Off', starting: 'Starting', silent: 'Not answering', blocked: 'Held back', waiting: 'Waiting for the driver', stuck: 'Stuck', paused: 'Paused', working: 'Working', ready: 'Ready',
});
