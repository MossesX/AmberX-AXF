/**
 * Saved pod setups (runpod-setup@1): a pod Brett liked, kept under a name, so he can start it again without asking
 * Claude. One row per setup in the plugin's own `setups` table, in Postgres on axHub; nothing anywhere else.
 *
 *   const setups = createSetups({ table: () => ctx.table('setups') });
 *   await setups.save('Image model', { words, plan, reason })   // kept (the same name again = replaced)
 *   await setups.list()                                           // every setup, by name
 *   await setups.get('image model')                               // found by its name, whatever the case
 *   await setups.remove('Image model')
 *
 * A setup keeps what the pod is made of (PodPlan: the type, count, memory, disk and template) and the words it was
 * picked for, never a price: the price is read again from RunPod when it is started (picker.check), so a saved
 * setup is never started on an old price, and a type RunPod no longer has is said plainly.
 *
 * A row that is not a setup (cut off, or written by something else) is left out of the list and named in
 * `problems`, never thrown. It holds no credential.
 */
import type { PluginTable } from '../../../../../framework/core/amberx-plugin-contract';
import type { PodPlan } from './picker';

export const SETUP_SCHEMA = 'runpod-setup@1';
export const T_SETUPS = 'setups';
/** What the plugin's plugin.json names for the store. */
export const SETUP_TABLES = Object.freeze([
  Object.freeze({ id: T_SETUPS, label: 'RunPod saved pod setups: a pod kept under a name, to start again' }),
]);
/** The most setups kept, and the longest name. */
export const SETUPS_MAX = 100;
export const SETUP_NAME_MAX = 60;

export interface Setup {
  $axf: typeof SETUP_SCHEMA;
  name: string;
  /** the words it was picked for */
  words: string;
  plan: PodPlan;
  /** why it was picked (Claude's reason), shown again when it is started */
  reason: string;
  savedAt: string;
}

export interface SetupsStore {
  save(name: string, s: { words?: string; plan: PodPlan; reason?: string }): Promise<{ ok: true; setup: Setup; replaced: boolean } | { ok: false; code: 'invalid' | 'failed'; said: string }>;
  list(): Promise<{ ok: true; setups: Setup[] } | { ok: false; code: 'failed'; said: string }>;
  get(name: string): Promise<Setup | null>;
  remove(name: string): Promise<{ ok: true; removed: boolean } | { ok: false; code: 'failed'; said: string }>;
  /** rows read last that were not setups, in plain words */
  problems(): string[];
}

const str = (v: unknown, cap: number): string => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, cap);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
/** The row a name is kept under: the same name in any case or spacing is the same setup. */
export const setupRowId = (name: string): string => `setup-${str(name, SETUP_NAME_MAX).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x'}`;

/** What is wrong with a stored setup, in plain words (empty = nothing). Pure. */
export function setupProblems(v: unknown): string[] {
  if (!isObj(v)) return ['it is not a setup'];
  const out: string[] = [];
  if (v.$axf !== SETUP_SCHEMA) out.push(`it does not say it is ${SETUP_SCHEMA}`);
  if (!str(v.name, SETUP_NAME_MAX)) out.push('it has no name');
  const p = v.plan;
  if (!isObj(p)) out.push('it has no plan');
  else {
    if (p.compute !== 'gpu' && p.compute !== 'cpu') out.push('its plan says neither GPU nor CPU');
    if (!str(p.typeId, 120)) out.push('its plan names no type');
    if (!str(p.templateId, 200)) out.push('its plan names no template');
    if (!whole(p.count) || !(Number(p.count) > 0)) out.push('its plan has no count');
    if (!whole(p.diskGb) || !(Number(p.diskGb) > 0)) out.push('its plan has no disk size');
    if (!whole(p.memoryGb)) out.push('its plan has no memory size');
  }
  if (typeof v.savedAt !== 'string') out.push('it has no date');
  return out;
}

const planOf = (p: PodPlan): PodPlan => ({
  compute: p.compute, typeId: str(p.typeId, 120), count: Math.max(1, Math.round(Number(p.count) || 1)),
  memoryGb: Math.max(0, Math.round(Number(p.memoryGb) || 0)), diskGb: Math.max(1, Math.round(Number(p.diskGb) || 1)), templateId: str(p.templateId, 200),
});

export function createSetups(o: { table: () => PluginTable; now?: () => number }): SetupsStore {
  const now = o.now ?? (() => Date.now());
  let t: PluginTable | null = null;
  const table = () => (t ??= o.table());
  let problems: string[] = [];

  const read = async (row: string): Promise<Setup | null> => {
    const d = await table().get(row);
    return setupProblems(d).length ? null : (JSON.parse(JSON.stringify(d)) as Setup);
  };

  return {
    async save(name, s) {
      const n = str(name, SETUP_NAME_MAX + 1);
      if (!n) return { ok: false, code: 'invalid', said: 'Give the setup a name, like "Image model".' };
      if (n.length > SETUP_NAME_MAX) return { ok: false, code: 'invalid', said: `A setup's name is at most ${SETUP_NAME_MAX} letters.` };
      const setup: Setup = { $axf: SETUP_SCHEMA, name: n, words: str(s.words, 1000), plan: planOf(s.plan), reason: str(s.reason, 600), savedAt: new Date(now()).toISOString() };
      const p = setupProblems(setup);
      if (p.length) return { ok: false, code: 'invalid', said: `That cannot be kept: ${p.join('; ')}.` };
      try {
        const row = setupRowId(n);
        const was = await table().get(row);
        if (!was) { const rows = (await table().rows()).filter((r) => r.startsWith('setup-')); if (rows.length >= SETUPS_MAX) return { ok: false, code: 'invalid', said: `${SETUPS_MAX} setups are kept already. Remove one first.` }; }
        await table().put(row, setup);
        return { ok: true, setup, replaced: !!was };
      } catch (e) { return { ok: false, code: 'failed', said: `axHub did not keep the setup: ${str(String((e as Error)?.message ?? e), 200)}` }; }
    },
    async list() {
      try {
        const found: string[] = [];
        const out: Setup[] = [];
        for (const row of (await table().rows()).filter((r) => r.startsWith('setup-')).sort()) {
          const d = await table().get(row);
          const p = setupProblems(d);
          if (p.length) { found.push(`row ${row}: ${p.join('; ')}`); continue; }
          out.push(JSON.parse(JSON.stringify(d)) as Setup);
        }
        problems = found;
        out.sort((a, b) => a.name.localeCompare(b.name));
        return { ok: true, setups: out };
      } catch (e) { return { ok: false, code: 'failed', said: `axHub did not answer with the setups: ${str(String((e as Error)?.message ?? e), 200)}` }; }
    },
    async get(name) {
      try { return await read(setupRowId(name)); } catch { return null; }
    },
    async remove(name) {
      try {
        const row = setupRowId(name);
        const was = await table().get(row);
        if (!was) return { ok: true, removed: false };
        await table().delete(row);
        return { ok: true, removed: true };
      } catch (e) { return { ok: false, code: 'failed', said: `axHub did not remove the setup: ${str(String((e as Error)?.message ?? e), 200)}` }; }
    },
    problems: () => [...problems],
  };
}
