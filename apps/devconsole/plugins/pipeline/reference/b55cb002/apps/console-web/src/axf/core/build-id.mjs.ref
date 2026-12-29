/**
 * build-id@1 — internal build names.
 *
 * A build's id names its worktree folder (<worktrees>/<id>), its branch (claude/<id>), its tmux session and log, and is
 * what axHub's vps.build_start / build_land / build_stop / build_clean take. Those tools accept only
 * ^[a-z0-9][a-z0-9-]{0,39}$, so every new id is at most 40 characters of lowercase letters, digits and dashes, starting
 * with a letter or digit. The title is the display name and is kept separately, with no length limit.
 *
 * Shortening keeps the key words: filler words are dropped first (only when the slug is too long), then the slug is cut
 * at the last dash that fits. A collision gets a numeric suffix (-2, -3, …) inside the same 40 characters.
 *
 * Builds made before this rule may have longer ids. They keep them (branches with open PRs are not renamed) and get a
 * short `alias` that satisfies the pattern; lookups accept either.
 *
 * One build ID, made on the VPS (Brett, Nov 30 2026; framework/spec/BUILD-ID.md): `makeBuildId` below is the ONLY
 * function that names a new build. It runs on the VPS when a plan is created in Plan Studio (framework/cli/build-id.mjs
 * `createBuildId` reads the taken names, calls it and writes the provenance record); the plan and its build share the
 * id. `gateBuildId` is the intake gate: no id, a bad id, an id the maker never made, or an id whose build already
 * landed is refused with a reason, and nothing invents an id to get past it. No other file may call `shortBuildId` /
 * `uniqueBuildId` to name a build (framework/spec/check-build-id-makers.mjs).
 */

export const SCHEMA = 'build-id@1';
export const BUILD_ID_MAX = 40;
export const BUILD_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const FALLBACK_ID = 'build';

/** Words dropped from an over-long slug. "to" and "out" stay: they carry meaning ("to-do", "take-it-out"). */
export const FILLER = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'into', 'by', 'it', 'its', 'is', 'be', 'so', 'that', 'this', 'as']);

/** True when `id` is a valid internal build name. */
export const isBuildId = (id) => typeof id === 'string' && BUILD_ID_RE.test(id);

/** Lowercase, non-alphanumerics to single dashes, no leading or trailing dash. No length limit. */
export const slugWords = (text) => String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Cut a slug to at most `max` characters at a dash (mid-word only when its first word alone is longer). */
export function cutAtDash(s, max = BUILD_ID_MAX) {
  if (s.length <= max) return s;
  const head = s.slice(0, max + 1);
  const at = head.lastIndexOf('-');
  return (at > 0 ? head.slice(0, at) : s.slice(0, max)).replace(/-+$/, '');
}

/** The short id for a title or a long id: at most `max` characters, the key words kept. */
export function shortBuildId(text, max = BUILD_ID_MAX) {
  const full = slugWords(text);
  if (!full) return FALLBACK_ID;
  if (full.length <= max) return full;
  const words = full.split('-');
  const kept = words.filter((w, i) => i === 0 || !FILLER.has(w));
  return cutAtDash(kept.join('-'), max) || FALLBACK_ID;
}

/**
 * A new id that is not in `taken` (a Set, an array or a predicate): the short id, else the short id cut to leave room
 * for "-2", "-3", ….
 */
export function uniqueBuildId(text, taken = new Set()) {
  const has = typeof taken === 'function' ? taken : taken instanceof Set ? (x) => taken.has(x) : (x) => [...taken].includes(x);
  const base = shortBuildId(text);
  if (!has(base)) return base;
  for (let n = 2; n < 100000; n++) {
    const sfx = `-${n}`;
    const id = `${cutAtDash(base, BUILD_ID_MAX - sfx.length) || base.slice(0, BUILD_ID_MAX - sfx.length)}${sfx}`;
    if (!has(id)) return id;
  }
  throw new Error('no free build id');
}

/** Every name a build answers to: its id and, for a legacy long id, its alias. */
export const namesOf = (b) => [b?.id, b?.alias].filter((x) => typeof x === 'string' && x);

/**
 * Aliases for builds whose id is not a valid build name and that have none yet. Returns [{ id, alias }]; an alias never
 * collides with another build's id or alias, nor with one handed out earlier in the same call.
 */
export function planAliases(builds) {
  const list = Array.isArray(builds) ? builds : [];
  const taken = new Set(list.flatMap(namesOf));
  const out = [];
  for (const b of list) {
    if (!b?.id || isBuildId(b.id) || isBuildId(b.alias ?? '')) continue;
    const alias = uniqueBuildId(b.id, taken);
    taken.add(alias); out.push({ id: b.id, alias });
  }
  return out;
}

// ------------------------------------------------------------------ the one maker, provenance, the gate

export const RECORD = 'build-id-record@1';
export const REJECTION = 'build-rejection@1';
/**
 * Where an id came from: made by the maker for a Plan Studio plan; a build that existed before the rule (the migration);
 * or an id the maker did not make that a person let through by hand (un-reject, personOnly).
 */
export const ORIGINS = Object.freeze(['plan-studio', 'legacy', 'approved']);
/** The surface that asked the VPS for the id. `migration` only ever writes `legacy` records. */
export const VIAS = Object.freeze(['button', 'console', 'cli', 'claude', 'mcp', 'voice', 'migration']);
/** Why the gate refuses a build, with the plain line shown to Brett. */
export const REJECT_REASONS = Object.freeze({
  'missing-id': 'It has no build ID.',
  'bad-format': 'Its build ID is not a valid build ID.',
  'not-from-plan-studio': 'Its build ID was not made by Plan Studio.',
  repeat: 'A build with this ID was already built.',
});
/** Statuses of a build whose work is already done: running it again is a repeat. */
export const LANDED_STATUSES = Object.freeze(['built', 'landing', 'landed', 'complete']);
/** The builds@1 status of a build the gate refused. */
export const REJECTED_STATUS = 'rejected';

const text = (v, max = 300) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const takenFn = (taken) => (typeof taken === 'function' ? taken : taken instanceof Set ? (x) => taken.has(x) : (x) => [...(taken ?? [])].includes(x));

/**
 * THE maker. → { id, record }: a new build id for `title` (or `adopt`, see below) that is not in `taken` (a Set, an array or a predicate over
 * every name in use: builds store ids and aliases, every provenance record), and its provenance record. Pure: the
 * caller (framework/cli/build-id.mjs createBuildId, on the VPS) reads `taken` and stores the record.
 */
export function makeBuildId({ title = '', taken = new Set(), via = 'console', by = '', at = '', host = '', plan = '', adopt = '' } = {}) {
  const t = text(title).trim();
  if (!slugWords(t)) throw new Error('a build ID needs a title');
  const has = takenFn(taken);
  // adopt: a Plan Studio item that is sent as a plan without having been created as one (a section, an imported or
  // duplicated plan) keeps its item id as its build ID, when that id is a valid, free build ID. Still made here only.
  // demo-build@1 keeps the `demo-` prefix for the live demo's throwaway builds, which the gate lets through: never a real id
  if (/^demo-/.test(adopt || shortBuildId(t))) throw new Error('a build ID cannot start with "demo-": that prefix is the live demo\'s (demo-build@1)');
  if (adopt && !isBuildId(adopt)) throw new Error(`"${text(adopt, 80)}" cannot be a build ID (1 to ${BUILD_ID_MAX} lowercase letters, digits and dashes)`);
  if (adopt && has(adopt)) throw new Error(`"${adopt}" is already a build ID`);
  const id = adopt || uniqueBuildId(t, has);
  return { id, record: normRecord({ id, title: t, origin: 'plan-studio', via, by, at: at || new Date().toISOString(), host, plan: plan || id }) };
}

/** The provenance record of a build that existed before the rule (the migration only; never a request). */
export const legacyRecord = ({ id, title = '', at = '', by = 'migration', host = '', plan = '' } = {}) => normRecord({ id, title, origin: 'legacy', via: 'migration', by, at: at || new Date().toISOString(), host, plan });

/** The record a person's un-reject writes for an id the maker did not make: it passes the gate from then on. */
export const approvedRecord = ({ id, title = '', at = '', by = '', host = '', plan = '', via = 'console' } = {}) => normRecord({ id, title, origin: 'approved', via: via === 'migration' ? 'console' : via, by, at: at || new Date().toISOString(), host, plan });

/** A provenance record in canonical form, or null when it names no id. A legacy record may carry a legacy long id. */
export function normRecord(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const id = text(r.id, 200);
  const origin = ORIGINS.includes(r.origin) ? r.origin : 'legacy';
  if (!id || (origin === 'plan-studio' && !isBuildId(id))) return null;
  return { $axf: RECORD, id, title: text(r.title), origin, via: VIAS.includes(r.via) ? r.via : origin === 'legacy' ? 'migration' : 'console', by: text(r.by, 80), at: text(r.at, 40), host: text(r.host, 120), plan: text(r.plan, 200) };
}

/** True when `record` is the provenance of `id`. */
export const isProvenanceOf = (record, id) => !!record && typeof record === 'object' && record.$axf === RECORD && record.id === id && ORIGINS.includes(record.origin);

/** True when the build's work is already done (built, landing, landed, complete, or shipped): the same id again is a repeat. */
export const isLanded = (build) => !!build && typeof build === 'object' && !build.deleted && (LANDED_STATUSES.includes(build.status) || !!build.shipped || !!build.landed?.at || !!build.landedAt || !!build.mergedAt);

/** Format only: { ok } or { ok: false, reason, detail }. A legacy long id is valid when `legacy` says its record allows it. */
export function validateBuildId(id, { legacy = false } = {}) {
  const v = typeof id === 'string' ? id.trim() : '';
  if (!v) return refusal('missing-id');
  if (!isBuildId(v) && !(legacy && /^[a-z0-9][a-z0-9-]{0,199}$/.test(v))) return refusal('bad-format', `"${text(v, 80)}" is not 1 to ${BUILD_ID_MAX} lowercase letters, digits and dashes.`);
  return { ok: true, id: v };
}

/**
 * The intake gate. `record` = the id's provenance record (or null), `build` = the builds store record with that id
 * (or null). → { ok: true, id } or { ok: false, reason, detail }. Never repairs, never invents. `allowRepeat`: a person
 * un-rejected this repeat (builds store meta.rejected), so the id may run once more.
 */
export function gateBuildId(id, { record = null, build = null, allowRepeat = false } = {}) {
  const legacy = isProvenanceOf(record, typeof id === 'string' ? id.trim() : '') && record.origin !== 'plan-studio';
  const v = validateBuildId(id, { legacy });
  if (!v.ok) return v;
  if (!isProvenanceOf(record, v.id)) return refusal('not-from-plan-studio', `No Plan Studio record for "${v.id}": the ID was not made on the VPS.`);
  if (!allowRepeat && isLanded(build)) return refusal('repeat', `"${v.id}" is already ${build.status || 'built'}${build.pr ? ` (PR ${build.pr})` : ''}.`);
  return { ok: true, id: v.id };
}

function refusal(reason, detail = '') { return { ok: false, reason, detail: detail || REJECT_REASONS[reason] }; }

/** A build-rejection@1 in canonical form, or null. `from` = the status the build had before it was refused. */
export function normRejection(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || !Object.hasOwn(REJECT_REASONS, r.reason)) return null;
  const out = { reason: r.reason, detail: text(r.detail, 600) || REJECT_REASONS[r.reason], at: text(r.at, 40), by: text(r.by, 80), from: text(r.from, 40) };
  for (const k of ['ref', 'id', 'title', 'source']) if (text(r[k])) out[k] = text(r[k], k === 'title' ? 300 : 200);
  if (r.alerted) out.alerted = text(r.alerted, 40);
  if (r.unrejected && typeof r.unrejected === 'object' && text(r.unrejected.at)) out.unrejected = { at: text(r.unrejected.at, 40), by: text(r.unrejected.by, 80), ...(text(r.unrejected.as) ? { as: text(r.unrejected.as, 80) } : {}) };
  return out;
}
/** The plain line for a rejection: what it is and why. */
export const rejectionLine = (r) => (r ? `Rejected: ${REJECT_REASONS[r.reason] ?? r.reason}${r.detail && r.detail !== REJECT_REASONS[r.reason] ? ` ${r.detail}` : ''}` : '');

/** The record of `ref` in `builds`: by id, then by alias (legacy long ids), then by a stored planRef (old builds only). */
export function resolveBuild(builds, ref) {
  const list = Array.isArray(builds) ? builds : [];
  const r = text(ref, 200);
  if (!r) return null;
  return list.find((b) => b?.id === r) ?? list.find((b) => b?.alias === r) ?? list.find((b) => b?.planRef === r && !b.deleted) ?? list.find((b) => b?.planRef === r) ?? null;
}

/** The source of a build sent from Plan Studio (the plugin folder; apps/console-web/plugins/plan-studio-2). */
export const PLAN_SOURCE = 'plan-studio-2';
/**
 * The Plan Studio item a build was sent from, '' when none: the stored `planRef` on a record made before one id (a read
 * alias), else the build's own id when Plan Studio sent it (plan and build share the id).
 */
export const planRefOf = (b) => (b && typeof b === 'object' ? text(b.planRef, 200) || (b.source === PLAN_SOURCE ? text(b.id, 200) : '') : '');

export const REGISTRY = Object.freeze({ schema: SCHEMA, record: RECORD, rejection: REJECTION, pattern: BUILD_ID_RE.source, max: BUILD_ID_MAX, origins: ORIGINS, vias: VIAS, rejectReasons: REJECT_REASONS, landedStatuses: LANDED_STATUSES, rejectedStatus: REJECTED_STATUS });

/** The JSON Schema (framework/schemas/build-id.json): the id, the provenance record, the gate's answer, the rejection. */
export function jsonSchema() {
  const id = { type: 'string', pattern: BUILD_ID_RE.source };
  const reason = { enum: Object.keys(REJECT_REASONS) };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://amberx.ai/axf/schemas/build-id.json',
    title: `${SCHEMA}: one build ID, made on the VPS (record ${RECORD}, rejection ${REJECTION})`,
    description: 'A plan and its build share one id, made by the one maker on the VPS when the plan is created in Plan Studio. The provenance record proves where an id came from; the intake gate refuses a build with no id, a bad id, an id the maker never made, or an id that was already built. Spec: framework/spec/BUILD-ID.md.',
    $ref: '#/$defs/record',
    $defs: {
      id,
      record: {
        type: 'object', additionalProperties: false, required: ['$axf', 'id', 'origin', 'via', 'at'],
        properties: {
          $axf: { const: RECORD },
          id: { type: 'string', minLength: 1, maxLength: 200, description: `${BUILD_ID_RE.source} for origin plan-studio; a legacy or approved record may name a legacy long id` },
          title: { type: 'string', maxLength: 300 },
          origin: { enum: [...ORIGINS] },
          via: { enum: [...VIAS] },
          by: { type: 'string', maxLength: 80 },
          at: { type: 'string', format: 'date-time' },
          host: { type: 'string', maxLength: 120 },
          plan: { type: 'string', maxLength: 200, description: 'the Plan Studio item the id was made for' },
        },
      },
      create: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string', minLength: 1, maxLength: 300 }, via: { enum: VIAS.filter((v) => v !== 'migration') }, by: { type: 'string', maxLength: 80 }, plan: { type: 'string', maxLength: 200 } } },
      gate: {
        oneOf: [
          { type: 'object', additionalProperties: false, required: ['ok', 'id'], properties: { ok: { const: true }, id } },
          { type: 'object', additionalProperties: false, required: ['ok', 'reason', 'detail'], properties: { ok: { const: false }, reason, detail: { type: 'string' } } },
        ],
      },
      rejection: {
        type: 'object', additionalProperties: false, required: ['reason', 'detail', 'at'],
        properties: {
          reason, detail: { type: 'string', maxLength: 600 }, at: { type: 'string' }, by: { type: 'string', maxLength: 80 }, from: { type: 'string', maxLength: 40, description: 'the status before the refusal' },
          ref: { type: 'string', description: 'meta.rejected only: the key of a request that has no usable id (never a build id)' },
          id: { type: 'string', description: 'meta.rejected only: the id as it was given' }, title: { type: 'string' }, source: { type: 'string' }, alerted: { type: 'string', description: 'when the phone alert went out' },
          unrejected: { type: 'object', description: 'meta.rejected only: the person who put it back, when, and (for a request that had no id) the id the maker gave it', required: ['at'], properties: { at: { type: 'string' }, by: { type: 'string' }, as: { type: 'string' } } },
        },
      },
      state: {
        type: 'object', required: ['id', 'valid', 'made', 'landed'],
        properties: { id: { type: 'string' }, valid: { type: 'boolean' }, made: { type: 'boolean', description: 'a provenance record exists' }, landed: { type: 'boolean' }, status: { type: 'string', description: 'the builds store status, "" when there is no build yet' }, record: { oneOf: [{ $ref: '#/$defs/record' }, { type: 'null' }] }, gate: { $ref: '#/$defs/gate' }, rejection: { oneOf: [{ $ref: '#/$defs/rejection' }, { type: 'null' }] } },
      },
    },
    registry: { ...REGISTRY, rejectReasons: { ...REJECT_REASONS } },
  };
}
