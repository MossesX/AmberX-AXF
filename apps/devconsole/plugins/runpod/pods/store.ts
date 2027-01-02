/**
 * Which pod belongs to which tab plugin, kept in Postgres on axHub, and nowhere else (runpod-pods@1).
 *
 * The pod manager (`manager.ts`) is the only code that uses this store, and this file is the only one that reads or
 * writes the pod table. It writes no file, keeps nothing in a browser and holds no credential: the RunPod key stays
 * in the key store (`service/keystore.ts`). It is handed the plugin's own tables by the shell (`ctx.table`).
 *
 *   table `pods`   one row per pod of an open tab (`pod-<mark of tab and pod>`): the plugin and tab it belongs to, its
 *                  id in the plugin's manifest, its name, what it is for, what it needs, its RunPod id once it was
 *                  made, where it stands, when it started and was last used, what it cost before this run, its
 *                  price per hour, the ask waiting for Brett's yes, and its last lines of what happened to it
 *
 * The plugin's `plugin.json` names the table (`POD_TABLES`); the shell refuses any other.
 *
 * One row per pod, written whole: a write cut off half way leaves the row as it was before. A row that is not a pod
 * record (written by something else, or cut off) is left out of what is read and named in `problems`, never thrown.
 * Writing the same record twice gives the same row. A row's id is made from its tab and pod, so the same pod is
 * always the same row, and the row holds its tab and pod too, so two that ever gave the same mark are told apart.
 */
import type { PluginContext, PluginTable } from '../../../../../framework/core/amberx-plugin-contract';
import { POD_COMPUTE, POD_STATES, type PodState, type TabPodNeeds } from '../tabs/contract';

export const PODS_SCHEMA = 'runpod-pod@1';
export const T_PODS = 'pods';

/** What the plugin's `plugin.json` names for the store. */
export const POD_TABLES = Object.freeze([
  Object.freeze({ id: T_PODS, label: 'RunPod pods: which tab plugin each belongs to, what it is for, and what it cost' }),
]);

/** How many lines of what happened to a pod are kept on its row. */
export const POD_LOG_KEEP = 100;
const TEXT_CAP = 400;

/** What is waiting for Brett's yes on a pod: the guarded call, asked once, made again with the yes. */
export type PendingOp = 'create' | 'start' | 'restart' | 'change' | 'delete';
export const PENDING_OPS: readonly PendingOp[] = Object.freeze(['create', 'start', 'restart', 'change', 'delete']);

export interface PendingAsk {
  /** the guard's ask id: the yes is given for it */
  id: string;
  op: PendingOp;
  /** what the guarded call is made with again (the same arguments, or the guard refuses the yes) */
  args: Record<string, unknown>;
  /** what Brett is asked, in plain words */
  what: string;
  /** US dollars an hour it costs (what it adds, for a bigger size) */
  pricePerHour?: number;
  /** what will be lost */
  loses?: string;
  expiresAt: string;
}

/** One pod of one open tab, as it is kept. */
export interface PodRecord {
  $axf: typeof PODS_SCHEMA;
  plugin: string;
  tab: string;
  /** its id in the plugin's tab manifest */
  pod: string;
  /** its plain name */
  label: string;
  /** what it is for, in plain words */
  purpose: string;
  /** what it needs, from the plugin's tab manifest (normalized: it has its own idle minutes) */
  needs: TabPodNeeds;
  /** its id on RunPod, once it was made; null before, and after it was deleted */
  runpodId: string | null;
  state: PodState;
  /** when this run started (ISO); null while it is not running */
  startedAt: string | null;
  /** when it was last used (ISO); null while it is not running */
  usedAt: string | null;
  /** US dollars it cost in its runs before this one */
  spentBefore: number;
  /** US dollars an hour it costs while it runs (0 until its price is known) */
  pricePerHour: number;
  /** the ask waiting for Brett's yes */
  ask: PendingAsk | null;
  /** why it stopped or failed, in plain words */
  reason?: string;
  /** what happened to it, newest last, at most `POD_LOG_KEEP` lines */
  log: string[];
  openedAt: string;
  updatedAt: string;
  /** when its tab was closed while the pod was still on RunPod (its disk kept): only the app sees it then */
  closedAt?: string;
}

export type PodContext = Pick<PluginContext, 'table'>;

export interface PodStore {
  /** every pod record kept */
  all(): Promise<PodRecord[]>;
  get(tab: string, pod: string): Promise<PodRecord | null>;
  /** write one record whole; refused (`PodStoreError`) when it is not a pod record */
  put(rec: PodRecord): Promise<void>;
  remove(tab: string, pod: string): Promise<void>;
  /** rows read that were not pod records, in plain words, from the last `all()` */
  problems(): string[];
}

export class PodStoreError extends Error {
  code: 'invalid' | 'failed';
  constructor(code: PodStoreError['code'], message: string) { super(message); this.name = 'PodStoreError'; this.code = code; }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isMoney = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const PLUGIN_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * The row of a pod: `pod-` and a mark of its tab and pod (two 32-bit FNV-1a marks, 16 hex digits), so any tab id
 * gives a row id the database takes. Pure.
 */
export function podRowId(tab: string, pod: string): string {
  const text = `${tab}\u0000${pod}`;
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c ^ (i & 0xff), 0x01000193) >>> 0;
  }
  return `pod-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

/** What is wrong with a value as a pod record (empty = nothing). Pure. */
export function podRecordProblems(v: unknown): string[] {
  if (!isObj(v)) return ['it is not a pod record'];
  const out: string[] = [];
  if (v.$axf !== PODS_SCHEMA) out.push(`it does not say it is a pod record ("$axf" is "${PODS_SCHEMA}")`);
  if (typeof v.plugin !== 'string' || !PLUGIN_RE.test(v.plugin)) out.push('it names no plugin');
  for (const k of ['tab', 'pod', 'label', 'purpose'] as const) if (!isText(v[k])) out.push(`it has no "${k}"`);
  const n = v.needs;
  if (!isObj(n) || n.id !== v.pod || !(POD_COMPUTE as readonly unknown[]).includes(n.compute) || typeof n.idleMinutes !== 'number' || !isText(n.template)) out.push('it does not say what the pod needs');
  if (v.runpodId !== null && !(typeof v.runpodId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(v.runpodId))) out.push('its RunPod id is not one');
  if (!(POD_STATES as readonly unknown[]).includes(v.state)) out.push('it does not say where it stands');
  for (const k of ['startedAt', 'usedAt'] as const) if (v[k] !== null && !isIso(v[k])) out.push(`"${k}" is not a time`);
  for (const k of ['openedAt', 'updatedAt'] as const) if (!isIso(v[k])) out.push(`"${k}" is not a time`);
  if (v.closedAt !== undefined && !isIso(v.closedAt)) out.push('"closedAt" is not a time');
  if (!isMoney(v.spentBefore) || !isMoney(v.pricePerHour)) out.push('what it cost is not an amount');
  if (v.ask !== null) {
    const a = v.ask;
    if (!isObj(a) || !isText(a.id) || !(PENDING_OPS as readonly unknown[]).includes(a.op) || !isObj(a.args) || !isText(a.what) || !isIso(a.expiresAt)) out.push('its ask is not one');
  }
  if (v.reason !== undefined && typeof v.reason !== 'string') out.push('its reason is not words');
  if (!Array.isArray(v.log) || v.log.some((l) => typeof l !== 'string')) out.push('its log is not lines');
  return out;
}

/** A record as it is kept: text cut to size, the log to its last lines. Pure. */
export function keptRecord(rec: PodRecord): PodRecord {
  const cut = (s: string) => s.slice(0, TEXT_CAP);
  return {
    ...rec,
    label: cut(rec.label), purpose: cut(rec.purpose),
    ...(rec.reason !== undefined ? { reason: cut(rec.reason) } : {}),
    spentBefore: Math.round(rec.spentBefore * 1e6) / 1e6,
    log: rec.log.slice(-POD_LOG_KEEP).map(cut),
  };
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function createPodStore(ctx: PodContext): PodStore {
  let t: PluginTable | null = null;
  const table = (): PluginTable => (t ??= ctx.table(T_PODS));
  let problems: string[] = [];

  const read = async (row: string): Promise<PodRecord | null> => {
    const d = await table().get(row);
    return podRecordProblems(d).length ? null : clone(d as PodRecord);
  };

  return {
    async all() {
      const rows = (await table().rows()).filter((r) => r.startsWith('pod-')).sort();
      const found: string[] = [];
      const out: PodRecord[] = [];
      for (const row of rows) {
        const d = await table().get(row);
        const p = podRecordProblems(d);
        if (p.length) { found.push(`row ${row}: ${p.join('; ')}`); continue; }
        const rec = d as PodRecord;
        if (podRowId(rec.tab, rec.pod) !== row) { found.push(`row ${row}: it is kept under another pod's row`); continue; }
        out.push(clone(rec));
      }
      problems = found;
      return out;
    },
    async get(tab, pod) {
      const rec = await read(podRowId(tab, pod));
      return rec && rec.tab === tab && rec.pod === pod ? rec : null;
    },
    async put(rec) {
      const p = podRecordProblems(rec);
      if (p.length) throw new PodStoreError('invalid', `That is not a pod record: ${p.join('; ')}.`);
      try { await table().put(podRowId(rec.tab, rec.pod), keptRecord(rec)); } catch (e) {
        throw new PodStoreError('failed', `axHub did not keep the pod: ${String((e as Error)?.message ?? e)}`);
      }
    },
    async remove(tab, pod) {
      try { await table().delete(podRowId(tab, pod)); } catch (e) {
        throw new PodStoreError('failed', `axHub did not remove the pod: ${String((e as Error)?.message ?? e)}`);
      }
    },
    problems: () => [...problems],
  };
}
