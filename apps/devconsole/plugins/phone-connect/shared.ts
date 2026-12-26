/**
 * What the Phone Connect plugin's commands (`index.ts`) and its page (`screen.ts`) both read: its names, the kinds of
 * notice, the words of a notice's states and the shapes they pass each other. Pure: no I/O.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rec = Record<string, any>;

export const PLUGIN = 'phone-connect';
/** The plugins it listens to. Each can be missing: it then hears nothing from it and carries on. */
export const BS = 'build-studio';
export const PIPELINE = 'pipeline';
export const SANDBOX = 'sandbox';
export const SHELL = 'amberx';

/** A carrier that has not asked for this long is not carrying. */
export const CARRIER_SILENT_MS = 5 * 60 * 1000;
/** A notice taken by the carrier and not reported back in this long is handed out again. */
export const TAKEN_MS = 2 * 60 * 1000;
/** A notice that could not be sent for this long is given up on: old news must not buzz the phone hours later. */
export const STALE_MS = 6 * 60 * 60 * 1000;
/** How many go out in one pass of the carrier. */
export const BATCH = 10;
/** The clock: how often the Sandbox is asked whether a build waits for an answer. */
export const TICK_MS = 60 * 1000;
export const TITLE_MAX = 120;
export const BODY_MAX = 600;

export interface Kind {
  id: string;
  /** its name in a list ("Approvals") */
  label: string;
  /** what it is, in one line */
  about: string;
  /** phone-connect@1 `notify` kind and priority */
  wire: 'fyi' | 'fix' | 'alert';
  priority: 'normal' | 'high';
  /** what is said to switch it ("approval", "landing") */
  words: string[];
}

/** Every kind of notice the console sends to the phone. Each is a setting of the plugin (on by default). */
export const KINDS: readonly Kind[] = Object.freeze([
  { id: 'approval', label: 'Approvals', about: 'A build is in the sandbox and waits for your answer before it starts to merge', wire: 'alert', priority: 'high', words: ['approval', 'approvals', 'start approval', 'start approvals'] },
  { id: 'overtime', label: 'Steps over their time cap', about: 'A step has run past its time cap and asks whether to keep going', wire: 'alert', priority: 'high', words: ['overtime', 'time cap', 'over time', 'long step', 'long steps'] },
  { id: 'stuck', label: 'Stuck steps and builds', about: 'A step was stopped because it was stuck in a loop, or a build cannot move', wire: 'alert', priority: 'high', words: ['stuck', 'stuck step', 'stuck steps', 'stuck build', 'stuck builds'] },
  { id: 'failed', label: 'Failures', about: 'A build failed or was given up on', wire: 'alert', priority: 'high', words: ['failed', 'failure', 'failures'] },
  { id: 'landed', label: 'Landings', about: 'A build landed on main', wire: 'fyi', priority: 'normal', words: ['landed', 'landing', 'landings'] },
  { id: 'note', label: 'Notes', about: 'A line Claude or another plugin asked to send', wire: 'fyi', priority: 'normal', words: ['note', 'notes'] },
] as const);

export const kindOf = (id: unknown): Kind | undefined => KINDS.find((k) => k.id === id);
/** The kind a spoken word means ("landings" → landed). */
export function kindSaid(words: unknown): Kind | undefined {
  const w = String(words ?? '').toLowerCase().replace(/\bnotices?\b|\bthe\b|\bmy\b/g, ' ').replace(/\s+/g, ' ').trim();
  return KINDS.find((k) => k.id === w || k.label.toLowerCase() === w || k.words.includes(w));
}

export const STATES = Object.freeze(['queued', 'sending', 'sent', 'failed'] as const);
export type State = (typeof STATES)[number];
export const STATE_LABELS: Record<State, string> = Object.freeze({ queued: 'Waiting', sending: 'Sending', sent: 'Sent', failed: 'Not sent' });

export interface Notice {
  id: string; key: string; kind: string; title: string; body: string; url: string; priority: string; wire: string;
  at: number; state: State; tries: number; from: string;
  takenAt?: number; sentAt?: number; how?: string; error?: string;
}

export interface Carrier { at: number; host: string; tool: string; note: string }

export interface Status {
  /** off | sandbox | silent | failing | waiting | ready */
  state: string; label: string; on: boolean; sandbox: boolean;
  kinds: Array<Kind & { on: boolean }>;
  carrier: Carrier | null;
  notices: Notice[];
  queued: number; failed: number; sentToday: number;
  said: string;
}

export const STATUS_LABELS: Record<string, string> = Object.freeze({
  off: 'Off', sandbox: 'Off in the sandbox', silent: 'Not carrying', failing: 'Not getting through', waiting: 'Sending', ready: 'Ready',
});

const s = (n: number) => (n === 1 ? '' : 's');
export const ago = (ms: number): string => {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 90) return sec < 10 ? 'just now' : `${sec} seconds ago`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} minute${s(min)} ago` : min < 48 * 60 ? `${Math.round(min / 60)} hour${s(Math.round(min / 60))} ago` : `${Math.round(min / 1440)} days ago`;
};
