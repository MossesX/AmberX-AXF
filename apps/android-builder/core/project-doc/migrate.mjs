// Versioned migration runner. A stored project document of any earlier version is brought up to the
// current schema one step at a time; each step is a pure function from version N to version N + 1.
//
// To add version N + 1: bump SCHEMA_VERSION in schema.mjs, update the schema, defaults and README, and
// append { from: N, to: N + 1, describe, migrate } to MIGRATIONS with a test. Never edit a shipped step.

import { SCHEMA_VERSION, BOILERPLATES, THEME_MODES } from './schema.mjs';
import { createProjectDoc, slugify } from './defaults.mjs';
import { assertProjectDoc } from './validate.mjs';

export class ProjectDocMigrationError extends Error {
  constructor(message, { from, to } = {}) {
    super(message);
    this.name = 'ProjectDocMigrationError';
    this.from = from;
    this.to = to;
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Version 0 is the unversioned draft the first wizard prototypes saved: a loose bag with a name, maybe a
 * boilerplate, a template and a feature list (ids or {id, config}). Version 1 is the full document, so the
 * draft's choices are kept and every other part gets its default.
 */
function draftToV1(draft) {
  const boilerplate = BOILERPLATES.includes(draft.boilerplate) ? draft.boilerplate : draft.boilerplate === null ? null : undefined;
  const seen = new Set();
  const features = (Array.isArray(draft.features) ? draft.features : [])
    .map((f) => (typeof f === 'string' ? { id: f, config: {} } : f))
    .filter((f) => isPlainObject(f) && typeof f.id === 'string' && !seen.has(f.id) && seen.add(f.id))
    .map((f) => ({ id: f.id, config: isPlainObject(f.config) ? f.config : {} }));
  const name = typeof draft.name === 'string' && draft.name.trim() ? draft.name.trim().slice(0, 60) : undefined;
  const base = createProjectDoc({
    name,
    id: typeof draft.id === 'string' ? slugify(draft.id) : undefined,
    packageName: typeof draft.packageName === 'string' ? draft.packageName : undefined,
    boilerplate,
    template: typeof draft.template === 'string' ? draft.template : undefined,
    themeMode: THEME_MODES.includes(draft.themeMode) ? draft.themeMode : undefined,
    features,
    now: draft.createdAt,
  });
  // Parts a draft already carried in full are kept as they are; validation after the run has the last word.
  for (const key of ['theme', 'shell', 'screens', 'data', 'overrides']) {
    if (isPlainObject(draft[key]) || (key === 'screens' && Array.isArray(draft[key]))) base[key] = structuredClone(draft[key]);
  }
  if (typeof draft.updatedAt === 'string') base.updatedAt = draft.updatedAt;
  return base;
}

/** Every shipped migration, in order. Step i takes version i to version i + 1. */
export const MIGRATIONS = Object.freeze([
  Object.freeze({ from: 0, to: 1, describe: 'Unversioned wizard draft to the full project document', migrate: draftToV1 }),
]);

/** The schema version a stored document claims. A document without one is a version-0 draft. */
export function docVersion(doc) {
  if (!isPlainObject(doc)) throw new ProjectDocMigrationError('A project document must be an object');
  const version = doc.schemaVersion ?? 0;
  if (!Number.isInteger(version) || version < 0) {
    throw new ProjectDocMigrationError(`Invalid schemaVersion ${JSON.stringify(doc.schemaVersion)}`);
  }
  return version;
}

export const needsMigration = (doc, target = SCHEMA_VERSION) => docVersion(doc) < target;

function assertChain(migrations) {
  migrations.forEach((step, i) => {
    if (step.from !== i || step.to !== i + 1 || typeof step.migrate !== 'function') {
      throw new ProjectDocMigrationError(`Migration list is broken at index ${i}: expected a step from ${i} to ${i + 1}`);
    }
  });
}

/**
 * Bring a document up to `target` (the current schema version by default).
 *
 * - Pure: the input is never modified. A document already at `target` comes back as an equal copy.
 * - Steps run in order, one version at a time. Snapshots hold whole documents, so each step is applied
 *   to every snapshot's document too and a restored snapshot is always at the current version.
 * - A document newer than `target` is refused (it was written by a newer builder); nothing is downgraded.
 * - If a step throws, the error says which step, and the original document is untouched.
 *
 * @returns {{ doc: object, from: number, to: number, applied: {from:number,to:number,describe:string}[] }}
 */
export function migrate(input, { target = SCHEMA_VERSION, migrations = MIGRATIONS } = {}) {
  assertChain(migrations);
  const from = docVersion(input);
  if (from > target) {
    throw new ProjectDocMigrationError(
      `This project was saved by a newer version of the builder (schema ${from}; this builder reads up to ${target})`,
      { from, to: target },
    );
  }
  if (target > migrations.length) {
    throw new ProjectDocMigrationError(`No migration path from schema ${from} to ${target}`, { from, to: target });
  }

  const runStep = (step, doc) => {
    let next;
    try {
      next = step.migrate(structuredClone(doc));
    } catch (cause) {
      const error = new ProjectDocMigrationError(`Migration ${step.from} → ${step.to} failed: ${cause.message}`, step);
      error.cause = cause;
      throw error;
    }
    if (!isPlainObject(next)) throw new ProjectDocMigrationError(`Migration ${step.from} → ${step.to} did not return a document`, step);
    next.schemaVersion = step.to;
    return next;
  };

  let doc = structuredClone(input);
  const applied = [];
  for (const step of migrations.slice(from, target)) {
    const snapshots = Array.isArray(doc.snapshots) ? doc.snapshots : [];
    const migratedSnapshots = snapshots.map((snapshot) => (
      isPlainObject(snapshot?.doc) ? { ...snapshot, doc: { ...runStep(step, snapshot.doc), snapshots: [] } } : snapshot
    ));
    doc = runStep(step, doc);
    if (snapshots.length > 0) doc.snapshots = migratedSnapshots;
    applied.push({ from: step.from, to: step.to, describe: step.describe ?? '' });
  }
  return { doc, from, to: target, applied };
}

/**
 * The one way to read a stored project: migrate to the current version, then validate.
 * Throws ProjectDocMigrationError or ProjectDocError; returns { doc, migrated, from, applied }.
 */
export function loadProjectDoc(raw) {
  const result = migrate(raw);
  assertProjectDoc(result.doc);
  return { doc: result.doc, migrated: result.applied.length > 0, from: result.from, applied: result.applied };
}
