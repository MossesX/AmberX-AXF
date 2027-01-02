/**
 * The lessons' store (runpod-lessons-store@1): where each person is in the lessons, and the steps that were edited
 * because RunPod changed its site. Kept in Postgres on axHub, in the plugin's own table, and nowhere else.
 *
 *   table `lessons`   `place-<mark of the person>`   { person, step, at }: the step a person is on
 *                     `step-<step id>`               the fields of a shipped step that were changed, and when
 *
 * The plugin's `plugin.json` names the table (`LESSON_TABLES`); the shell refuses any other. It is handed the plugin's
 * own tables by the shell (`ctx.table`). It writes no file, keeps nothing in a browser and never holds a credential:
 * an edit that looks like a key, a password or a card number is refused, so none can be kept as a lesson's words.
 *
 * Nothing is cached: every read asks the table, so a step edited anywhere shows at the next draw, with no rebuild.
 * A row that is not what it should be (written by something else, or cut off) is left out and named in `problems`,
 * never thrown. One row per place and per edited step, written whole.
 */
import type { PluginContext, PluginTable } from '../../../../../framework/core/amberx-plugin-contract';

export const PLACE_SCHEMA = 'runpod-lesson-place@1';
export const EDIT_SCHEMA = 'runpod-lesson-step@1';
export const T_LESSONS = 'lessons';

/** What the plugin's `plugin.json` names for the store. */
export const LESSON_TABLES = Object.freeze([
  Object.freeze({ id: T_LESSONS, label: 'RunPod lessons: the step each person is on, and the steps changed since RunPod changed its site' }),
]);

/** The fields of a step that can be changed, and the most each may hold. */
export const EDITABLE_FIELDS = Object.freeze({ title: 120, what: 1200, why: 800, cost: 600, yours: 400 } as const);
export type EditableField = keyof typeof EDITABLE_FIELDS;
/** A go-there target as it can be changed (the engine checks where it may point). */
export interface GoEdit { kind: 'website' | 'tab' | 'connect'; label: string; address?: string; tab?: string }

export interface PlaceRecord { $axf: typeof PLACE_SCHEMA; person: string; step: string; at: string }
export interface EditRecord {
  $axf: typeof EDIT_SCHEMA;
  step: string;
  fields: Partial<Record<EditableField, string>>;
  go?: GoEdit[];
  by: string;
  editedAt: string;
}

export type LessonContext = Pick<PluginContext, 'table'>;

export interface LessonStore {
  /** the step id a person is on, or null (never started) */
  place(person: string): Promise<string | null>;
  setPlace(person: string, step: string): Promise<void>;
  /** every edited step, by step id (read fresh every time) */
  edits(): Promise<Record<string, EditRecord>>;
  putEdit(rec: EditRecord): Promise<void>;
  removeEdit(step: string): Promise<void>;
  /** rows read that were not what they should be, from the last `edits()` */
  problems(): string[];
  /** true: kept on axHub. A store with `kept: false` lives only while the app runs. */
  readonly kept: boolean;
}

export class LessonStoreError extends Error {
  code: 'invalid' | 'secret';
  constructor(code: LessonStoreError['code'], message: string) { super(message); this.name = 'LessonStoreError'; this.code = code; }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const STEP_RE = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * Words that look like a credential: a RunPod key, a long token, a card number, or a password given as one. Pure.
 * The lessons never hold one, so an edit carrying one is refused, and the refusal never repeats it.
 */
export function looksSecret(text: string): boolean {
  if (/\brpa?_[A-Za-z0-9]{12,}/.test(text)) return true;
  if (/\b(?:sk|pk|ghp|gho|xox[abp])[-_][A-Za-z0-9]{12,}/.test(text)) return true;
  if ((text.match(/[A-Za-z0-9+_-]{32,}/g) ?? []).some((m) => /\d/.test(m) && /[A-Za-z]/.test(m))) return true;
  const digits = (text.match(/(?:\d[ -]?){13,19}/g) ?? []).map((s) => s.replace(/\D/g, '')).filter((d) => d.length >= 13 && d.length <= 19);
  if (digits.some(luhn)) return true;
  if (/\b(?:password|passcode|pin)\s*(?:is|=|:)\s*\S{4,}/i.test(text)) return true;
  return false;
}
function luhn(d: string): boolean {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

/** The row of a person's place: `place-` and a mark of who it is (FNV-1a, 8 hex digits per half). Pure. */
export function placeRowId(person: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ person.length;
  for (let i = 0; i < person.length; i++) {
    const c = person.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c ^ (i & 0xff), 0x01000193) >>> 0;
  }
  return `place-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}
export const editRowId = (step: string): string => `step-${step}`;

/** What is wrong with a value as an edited step (empty = nothing). Pure. */
export function editRecordProblems(v: unknown): string[] {
  if (!isObj(v)) return ['it is not an edited step'];
  const out: string[] = [];
  if (v.$axf !== EDIT_SCHEMA) out.push(`it does not say it is an edited step ("$axf" is "${EDIT_SCHEMA}")`);
  if (typeof v.step !== 'string' || !STEP_RE.test(v.step)) out.push('it names no step');
  if (!isObj(v.fields)) out.push('"fields" is what was changed');
  else for (const [k, val] of Object.entries(v.fields)) {
    if (!(k in EDITABLE_FIELDS)) out.push(`"${k}" is not a field of a step that can be changed`);
    else if (!isText(val) || val.length > EDITABLE_FIELDS[k as EditableField]) out.push(`"${k}" is words of at most ${EDITABLE_FIELDS[k as EditableField]} characters`);
  }
  if (v.go !== undefined) {
    if (!Array.isArray(v.go) || !v.go.length || v.go.length > 3) out.push('"go" is one to three places to go');
    else for (const g of v.go) if (!isObj(g) || !['website', 'tab', 'connect'].includes(g.kind as string) || !isText(g.label)) out.push('a place to go needs its kind and its label');
  }
  if (!isText(v.by)) out.push('it does not say who changed it');
  if (!isIso(v.editedAt)) out.push('"editedAt" is not a time');
  return out;
}

const texts = (rec: EditRecord): string[] => [...Object.values(rec.fields), ...(rec.go ?? []).flatMap((g) => [g.label, g.address ?? '', g.tab ?? ''])].filter((s): s is string => typeof s === 'string');
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function checkEdit(rec: EditRecord): void {
  const p = editRecordProblems(rec);
  if (p.length) throw new LessonStoreError('invalid', `That is not a step that can be kept: ${p.join('; ')}.`);
  if (texts(rec).some(looksSecret)) throw new LessonStoreError('secret', 'That looks like a key, a password or a card number. A lesson never holds one: keys go in Connect, straight into axHub\'s secret store.');
}

/** The store on the plugin's `lessons` table on axHub. */
export function createLessonStore(ctx: LessonContext): LessonStore {
  let t: PluginTable | null = null;
  const table = (): PluginTable => (t ??= ctx.table(T_LESSONS));
  let problems: string[] = [];
  return {
    kept: true,
    async place(person) {
      const d = await table().get(placeRowId(person));
      if (!isObj(d) || d.$axf !== PLACE_SCHEMA || d.person !== person || typeof d.step !== 'string' || !STEP_RE.test(d.step)) return null;
      return d.step;
    },
    async setPlace(person, step) {
      if (!isText(person) || !STEP_RE.test(step)) throw new LessonStoreError('invalid', 'A place needs a person and a step.');
      const rec: PlaceRecord = { $axf: PLACE_SCHEMA, person, step, at: new Date().toISOString() };
      await table().put(placeRowId(person), rec);
    },
    async edits() {
      const found: string[] = [];
      const out: Record<string, EditRecord> = {};
      for (const row of (await table().rows()).filter((r) => r.startsWith('step-')).sort()) {
        const d = await table().get(row);
        const p = editRecordProblems(d);
        if (p.length) { found.push(`row ${row}: ${p.join('; ')}`); continue; }
        const rec = d as EditRecord;
        if (editRowId(rec.step) !== row) { found.push(`row ${row}: it is kept under another step's row`); continue; }
        out[rec.step] = clone(rec);
      }
      problems = found;
      return out;
    },
    async putEdit(rec) { checkEdit(rec); await table().put(editRowId(rec.step), clone(rec)); },
    async removeEdit(step) { await table().delete(editRowId(step)); },
    problems: () => [...problems],
  };
}

/**
 * A store that lives only while the app runs: for when the app has no table from the shell yet. It keeps nothing
 * anywhere (`kept: false`), and the Lessons tab says so.
 */
export function passingLessonStore(): LessonStore {
  const places = new Map<string, string>();
  const edits = new Map<string, EditRecord>();
  return {
    kept: false,
    place: async (person) => places.get(person) ?? null,
    setPlace: async (person, step) => { places.set(person, step); },
    edits: async () => Object.fromEntries([...edits].map(([k, v]) => [k, clone(v)])),
    putEdit: async (rec) => { checkEdit(rec); edits.set(rec.step, clone(rec)); },
    removeEdit: async (step) => { edits.delete(step); },
    problems: () => [],
  };
}
