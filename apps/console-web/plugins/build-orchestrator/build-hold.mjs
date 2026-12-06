/**
 * build-hold@1: the one true source for "is this build on hold".
 *
 * The hold is ONE field of the build record: `pipeline.heldAt` (with `pipeline.heldBy` / `pipeline.heldWhy` beside
 * it). A build is on hold exactly when that field is set, whatever its status and whatever flow it is on. Nothing else
 * says so: not the status, not a second flag, not a list somewhere else.
 *
 * Why this file exists (Dec 4-5 2026): B-0003 was stopped while Building. Retry answered "on hold: release it first"
 * (it read `pipeline.heldAt`), release answered "not on hold" (it read `status === 'queued' && pipeline.heldAt`), so
 * the build could be neither retried nor released. Two readers, two answers. Every reader and writer goes through
 * isOnHold / setHold / clearHold here instead.
 *
 * Legacy marks: any other place a hold was ever written (LEGACY_MARKS). They are never read as the answer. On read
 * they are folded into the one field (foldLegacy: migration on read; the caller journals the write), and a release
 * always clears every one of them (clearHold), so a leftover mark can never outlive a release.
 *
 * Pure: no I/O. The store writes (journalled) are in orchestrator.mjs (holdState / holdBuild / releaseBuild).
 */

const str = (v, max = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** An ISO time out of whatever a mark holds ('' when it holds none). */
const iso = (v) => { const s = str(v, 40).trim(); return s && Number.isFinite(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : ''; };

/** The one field (and the two that describe it), inside `build.pipeline`. */
export const HOLD_FIELD = 'pipeline.heldAt';
export const HOLD_FIELDS = Object.freeze(['heldAt', 'heldBy', 'heldWhy']);

/**
 * Every other place a hold mark may sit: [container path ('' = the build itself), key]. `heldAt` / `heldBy` / `heldWhy`
 * are legacy everywhere except inside `pipeline`.
 */
const FLAG_KEYS = ['held', 'hold', 'onHold', 'isHeld'];
const CONTAINERS = ['', 'pipeline', 'queue', 'pending', 'landing'];
export const LEGACY_MARKS = Object.freeze(CONTAINERS.flatMap((c) => [...FLAG_KEYS, ...(c === 'pipeline' ? [] : HOLD_FIELDS)].map((k) => Object.freeze([c, k]))));

const containerOf = (b, c) => (c === '' ? b : isObj(b?.[c]) ? b[c] : null);
const pathOf = (c, k) => (c ? `${c}.${k}` : k);

/** What one legacy mark says: { held, at, by, why }. A flag says held or not; an object or a time says since when. */
function readMark(key, v) {
  if (isObj(v)) {
    const at = iso(v.at ?? v.heldAt ?? v.since);
    const off = v.held === false || v.on === false || v.released === true;
    return { held: !off && (!!at || v.held === true || v.on === true), at, by: str(v.by ?? v.heldBy, 80), why: str(v.why ?? v.heldWhy ?? v.reason, 300) };
  }
  if (key === 'heldAt') return { held: !!iso(v), at: iso(v), by: '', why: '' };
  if (key === 'heldBy') return { held: false, at: '', by: str(v, 80), why: '' };
  if (key === 'heldWhy') return { held: false, at: '', by: '', why: str(v, 300) };
  if (typeof v === 'string') { const at = iso(v); const t = v.trim().toLowerCase(); return { held: !!at || (!!t && !['false', 'no', 'off', '0', 'released'].includes(t)), at, by: '', why: at ? '' : str(v, 300) }; }
  return { held: v === true || (typeof v === 'number' && v > 0), at: '', by: '', why: '' };
}

/** The legacy marks a build carries: [{ path, value, held, at, by, why }] (present ones only, empty values skipped). */
export function legacyMarks(b) {
  if (!isObj(b)) return [];
  const out = [];
  for (const [c, k] of LEGACY_MARKS) {
    const box = containerOf(b, c);
    if (!box || !(k in box)) continue;
    const v = box[k];
    if (v == null || v === '') continue;
    out.push({ path: pathOf(c, k), value: v, ...readMark(k, v) });
  }
  return out;
}

/** The hold as the one field has it: { at, by, why }, or null when the build is not on hold. Legacy marks never count. */
export function holdOf(b) {
  const p = isObj(b?.pipeline) ? b.pipeline : null;
  const at = p ? str(p.heldAt, 40).trim() : '';
  return at ? { at, by: str(p.heldBy, 80), why: str(p.heldWhy, 300) } : null;
}

/** THE question. On hold = the one field is set. Status, flow and legacy marks play no part. */
export const isOnHold = (b) => holdOf(b) !== null;

/** Remove every legacy mark from the record. Mutates; returns the paths removed. */
function dropLegacy(b) {
  const gone = [];
  for (const [c, k] of LEGACY_MARKS) {
    const box = containerOf(b, c);
    if (box && k in box) { delete box[k]; gone.push(pathOf(c, k)); }
  }
  return gone;
}

/**
 * Migration on read: fold the legacy marks into the one field, then remove them. A legacy mark that says "held" puts
 * the build on hold in the one field (its time, who and why carried over; `at` when it gives no time) unless the field
 * is set already, which then stands. Marks that say "not held" are only removed. Mutates the record.
 * → { changed, folded: [paths], held, was, note } (`note` is the line for the journal; '' when nothing changed)
 */
export function foldLegacy(b, { at = new Date().toISOString() } = {}) {
  const marks = legacyMarks(b);
  const was = isOnHold(b);
  const present = isObj(b) ? LEGACY_MARKS.some(([c, k]) => { const box = containerOf(b, c); return !!box && k in box; }) : false;
  if (!present) return { changed: false, folded: [], held: was, was, note: '' };
  const says = marks.filter((m) => m.held);
  if (!was && says.length) {
    const pick = (f) => marks.map((m) => m[f]).find(Boolean) || '';
    b.pipeline = { ...(isObj(b.pipeline) ? b.pipeline : {}), heldAt: says.map((m) => m.at).filter(Boolean).sort()[0] || iso(pick('at')) || at, heldBy: pick('by') || 'legacy mark', heldWhy: pick('why') || `carried over from ${says.map((m) => m.path).join(', ')}` };
  }
  const folded = dropLegacy(b);
  const held = isOnHold(b);
  const note = `hold: folded ${folded.join(', ')} into ${HOLD_FIELD} (${held ? `on hold since ${holdOf(b).at}` : 'not on hold'})`;
  return { changed: true, folded, held, was, note };
}

/**
 * Put the build on hold: the one field, and nothing else (legacy marks are folded away first). Mutates.
 * → { hold: { at, by, why }, folded: [paths] }
 */
export function setHold(b, { at = new Date().toISOString(), by = 'orchestrator', why = '' } = {}) {
  if (!isObj(b)) throw new TypeError('setHold: no build');
  const folded = dropLegacy(b);
  b.pipeline = { ...(isObj(b.pipeline) ? b.pipeline : {}), heldAt: iso(at) || new Date().toISOString(), heldBy: str(by, 80) || 'orchestrator', heldWhy: str(why, 300) };
  return { hold: holdOf(b), folded };
}

/**
 * Release: clear the one field AND every legacy mark, always, whether or not the build read as held. Mutates.
 * → { was: { at, by, why } | null, cleared: [paths] } (`cleared` names what was there: the field and each legacy mark)
 */
export function clearHold(b) {
  if (!isObj(b)) throw new TypeError('clearHold: no build');
  const was = holdOf(b);
  const cleared = dropLegacy(b);
  if (isObj(b.pipeline)) {
    if (HOLD_FIELDS.some((k) => str(b.pipeline[k]))) cleared.unshift(HOLD_FIELD);
    b.pipeline = { ...b.pipeline, heldAt: '', heldBy: '', heldWhy: '' };
  }
  return { was, cleared };
}

/** One plain line for a person: is it on hold, since when, by whom, why. */
export function holdLine(b) {
  const h = holdOf(b);
  return h ? `${b.id} is on hold since ${h.at}${h.by ? ` (${h.by})` : ''}${h.why ? `: ${h.why}` : ''}` : `${b?.id ?? 'the build'} is not on hold`;
}
