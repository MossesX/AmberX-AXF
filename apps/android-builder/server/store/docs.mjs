// Bridge to the project document rules (core/project-doc). The store never
// interprets a document itself: it creates, loads and validates through this
// adapter. When the core module is not installed next to the server, a minimal
// built-in adapter keeps the server usable on its own.

const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const PACKAGE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;

function slugify(name) {
  const slug = String(name ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const safe = /^[a-z]/.test(slug) ? slug : `app-${slug}`;
  return safe.replace(/-+$/, '').slice(0, 64).replace(/-+$/, '') || 'app';
}
const defaultPackageName = (id) => `com.example.${String(id).replace(/[^a-z0-9]/g, '') || 'app'}`;

class DocError extends Error {
  constructor(errors) {
    super(`Invalid project document: ${errors.map((e) => `${e.path || '(document)'}: ${e.message}`).join('; ')}`);
    this.name = 'ProjectDocError';
    this.errors = errors;
  }
}

/** Minimal adapter: checks only the identity fields every document has. */
export function fallbackDocs() {
  const validate = (doc) => {
    const errors = [];
    const bad = (path, message) => errors.push({ path, keyword: 'format', message });
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) bad('', 'must be an object');
    else {
      if (!Number.isInteger(doc.schemaVersion) || doc.schemaVersion < 1) bad('schemaVersion', 'must be a positive integer');
      if (typeof doc.id !== 'string' || !ID.test(doc.id) || doc.id.length > 64) bad('id', 'must be lowercase letters, digits and single dashes, starting with a letter');
      if (typeof doc.name !== 'string' || doc.name.trim().length < 1 || doc.name.length > 60) bad('name', 'must be 1 to 60 characters');
      if (typeof doc.packageName !== 'string' || !PACKAGE.test(doc.packageName)) bad('packageName', 'must be an Android application id such as com.example.app');
    }
    return { ok: errors.length === 0, errors, warnings: [] };
  };
  const assert = (doc) => {
    const result = validate(doc);
    if (!result.ok) throw new DocError(result.errors);
    return doc;
  };
  return {
    source: 'fallback',
    slugify,
    defaultPackageName,
    create(init = {}) {
      const name = init.name ?? 'My App';
      const id = init.id ?? slugify(name);
      const now = new Date(init.now ?? Date.now()).toISOString();
      const { now: _now, ...rest } = init;
      return { schemaVersion: 1, ...rest, id, name, packageName: init.packageName ?? defaultPackageName(id), createdAt: now, updatedAt: now };
    },
    load: (raw) => assert(raw),
    assert,
    validate,
  };
}

/** Adapter over a loaded core/project-doc module. */
export function coreDocs(core) {
  return {
    source: 'core',
    slugify: core.slugify ?? slugify,
    defaultPackageName: core.defaultPackageName ?? defaultPackageName,
    create: (init) => core.createProjectDoc(init),
    load: (raw) => core.loadProjectDoc(raw).doc,
    assert: (doc) => core.assertProjectDoc(doc),
    validate: (doc) => core.validateProjectDoc(doc),
  };
}

/** Use core/project-doc when it exists beside the server, else the fallback. */
export async function loadDocs(coreUrl = new URL('../../core/project-doc/index.mjs', import.meta.url)) {
  try {
    const core = await import(coreUrl.href ?? coreUrl);
    if (typeof core.createProjectDoc === 'function' && typeof core.loadProjectDoc === 'function' && typeof core.assertProjectDoc === 'function') {
      return coreDocs(core);
    }
  } catch (e) {
    if (e?.code !== 'ERR_MODULE_NOT_FOUND') throw e;
  }
  return fallbackDocs();
}
