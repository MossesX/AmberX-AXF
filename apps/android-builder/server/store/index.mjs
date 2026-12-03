// Project storage: one JSON file per project, in a folder per user.
//
//   <dataDir>/users/<userKey>/projects/<projectId>.json     the project
//   <dataDir>/users/<userKey>/trash/<projectId>.<time>.json  deleted projects, kept for recovery
//
// Each file is an envelope `{ format, rev, owner, createdAt, updatedAt, doc }`.
// Store bookkeeping lives in the envelope so the project document stays exactly
// what core/project-doc defines. Writes are atomic, changes to one project run
// one at a time, and `rev` lets a client detect that someone else saved first.

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { createKeyedMutex, writeFileAtomic } from './atomic.mjs';
import { fallbackDocs } from './docs.mjs';

export { writeFileAtomic, createKeyedMutex } from './atomic.mjs';
export { loadDocs, fallbackDocs, coreDocs } from './docs.mjs';

export const STORE_FORMAT = 1;
export const PROJECT_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const PROJECT_ID_MAX = 64;
const SAFE_USER = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PATCH_DEPTH = 64;

export class StoreError extends Error {
  /** @param {'not_found'|'invalid_id'|'invalid_user'|'invalid_project'|'invalid_patch'|'conflict'|'too_large'|'project_limit'} code */
  constructor(code, message, extra) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
    Object.assign(this, extra);
  }
}
const fail = (code, message, extra) => {
  throw new StoreError(code, message, extra);
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Folder name for a user id: simple ids are used as they are, anything else is hashed. */
export function userKey(user) {
  const id = typeof user === 'string' ? user : user?.id;
  if (typeof id !== 'string' || id.length === 0 || id.length > 256) fail('invalid_user', 'A user id is required');
  return SAFE_USER.test(id) ? id : `u-${createHash('sha256').update(id).digest('hex').slice(0, 40)}`;
}

export function assertProjectId(id) {
  if (typeof id !== 'string' || id.length > PROJECT_ID_MAX || !PROJECT_ID.test(id)) {
    fail('invalid_id', 'A project id is lowercase letters, digits and single dashes, starting with a letter');
  }
  return id;
}

/**
 * JSON Merge Patch (RFC 7386): objects merge, null deletes, everything else
 * replaces. Returns a new value; inputs are left alone.
 */
export function mergePatch(target, patch, depth = 0) {
  if (depth > MAX_PATCH_DEPTH) fail('invalid_patch', 'The patch is nested too deeply');
  if (!isObject(patch)) return structuredClone(patch);
  const out = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(key)) fail('invalid_patch', `The key "${key}" is not allowed`);
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value, depth + 1);
  }
  return out;
}

const summarize = (envelope) => {
  const { doc } = envelope;
  return {
    id: doc.id,
    name: doc.name,
    packageName: doc.packageName,
    boilerplate: doc.boilerplate ?? null,
    template: doc.template ?? null,
    featureCount: Array.isArray(doc.features) ? doc.features.length : 0,
    rev: envelope.rev,
    createdAt: envelope.createdAt,
    updatedAt: envelope.updatedAt,
  };
};

const view = (envelope) => ({
  project: envelope.doc,
  rev: envelope.rev,
  createdAt: envelope.createdAt,
  updatedAt: envelope.updatedAt,
});

/**
 * @param {object} options
 * @param {string} options.dataDir root folder for all stored data
 * @param {object} [options.docs] project document adapter (see docs.mjs); defaults to the minimal built-in one
 * @param {number} [options.maxDocBytes=8388608] largest project file accepted
 * @param {number} [options.maxProjectsPerUser=200]
 * @param {number} [options.trashKeep=20] deleted projects kept per user
 * @param {() => number} [options.now]
 */
export function createProjectStore({ dataDir, docs = fallbackDocs(), maxDocBytes = 8 * 1024 * 1024, maxProjectsPerUser = 200, trashKeep = 20, now = Date.now } = {}) {
  if (typeof dataDir !== 'string' || dataDir === '') throw new TypeError('createProjectStore needs a dataDir');
  const root = resolve(dataDir);
  const usersRoot = join(root, 'users');
  const withLock = createKeyedMutex();
  const stamp = () => new Date(now()).toISOString();

  const userDir = (user) => {
    const dir = join(usersRoot, userKey(user));
    // userKey() only yields safe names; this guards the invariant anyway.
    if (!dir.startsWith(usersRoot + sep)) fail('invalid_user', 'A user id is required');
    return dir;
  };
  const projectsDir = (user) => join(userDir(user), 'projects');
  const fileFor = (user, id) => join(projectsDir(user), `${assertProjectId(id)}.json`);
  const lockKey = (user, id) => `${userKey(user)}/${id}`;

  const validated = (doc) => {
    try {
      return docs.assert(doc);
    } catch (e) {
      if (Array.isArray(e?.errors)) fail('invalid_project', 'The project is not valid', { errors: e.errors });
      throw e;
    }
  };

  const serialize = (envelope) => {
    const text = `${JSON.stringify(envelope, null, 1)}\n`;
    if (Buffer.byteLength(text) > maxDocBytes) fail('too_large', 'The project is too large to save');
    return text;
  };

  async function readEnvelope(user, id) {
    let text;
    try {
      text = await readFile(fileFor(user, id), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') fail('not_found', `There is no project "${id}"`);
      throw e;
    }
    let envelope;
    try {
      envelope = JSON.parse(text);
    } catch {
      fail('invalid_project', `The stored project "${id}" cannot be read`, { errors: [{ path: '', keyword: 'parse', message: 'The file is not valid JSON' }] });
    }
    if (!isObject(envelope) || !isObject(envelope.doc)) {
      fail('invalid_project', `The stored project "${id}" cannot be read`, { errors: [{ path: '', keyword: 'format', message: 'The file is not a stored project' }] });
    }
    let doc;
    try {
      doc = docs.load(envelope.doc);
    } catch (e) {
      fail('invalid_project', `The stored project "${id}" is not valid`, { errors: Array.isArray(e?.errors) ? e.errors : [{ path: '', keyword: 'load', message: String(e?.message || e) }] });
    }
    if (doc.id !== id) fail('invalid_project', `The stored project "${id}" has a different id inside`, { errors: [{ path: 'id', keyword: 'const', message: `must be "${id}"` }] });
    return { ...envelope, rev: Number.isInteger(envelope.rev) ? envelope.rev : 1, doc };
  }

  async function listIds(user) {
    try {
      return (await readdir(projectsDir(user)))
        .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
        .map((name) => name.slice(0, -5))
        .filter((id) => PROJECT_ID.test(id) && id.length <= PROJECT_ID_MAX)
        .sort();
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  }

  async function writeNew(user, doc, wantedId) {
    const taken = new Set(await listIds(user));
    if (taken.size >= maxProjectsPerUser) fail('project_limit', `You can keep up to ${maxProjectsPerUser} projects. Delete one to make room.`);
    const at = stamp();
    // Explicit id: it must be free. Derived id: add -2, -3, ... until one is.
    for (let n = 1; n <= 1000; n++) {
      const suffix = n === 1 ? '' : `-${n}`;
      const id = `${wantedId.id.slice(0, PROJECT_ID_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
      if (taken.has(id)) {
        if (wantedId.explicit) break;
        continue;
      }
      const candidate = validated(wantedId.rename(doc, id, at));
      const envelope = { format: STORE_FORMAT, rev: 1, owner: typeof user === 'string' ? user : user.id, createdAt: at, updatedAt: at, doc: candidate };
      try {
        await writeFileAtomic(fileFor(user, id), serialize(envelope), { exclusive: true });
        return envelope;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        if (wantedId.explicit) break;
        taken.add(id);
      }
    }
    return fail('conflict', `A project with the id "${wantedId.id}" already exists`);
  }

  async function update(user, id, expectedRev, change) {
    assertProjectId(id);
    return withLock(lockKey(user, id), async () => {
      const current = await readEnvelope(user, id);
      if (expectedRev !== undefined && expectedRev !== null && Number(expectedRev) !== current.rev) {
        fail('conflict', 'The project changed since you loaded it', { rev: current.rev });
      }
      const next = change(current.doc);
      if (!isObject(next)) fail('invalid_project', 'The project is not valid', { errors: [{ path: '', keyword: 'type', message: 'must be an object' }] });
      if (next.id !== id) fail('invalid_project', 'A project id cannot be changed', { errors: [{ path: 'id', keyword: 'const', message: `must stay "${id}"` }] });
      const at = stamp();
      const doc = validated({ ...next, createdAt: current.doc.createdAt ?? current.createdAt, updatedAt: at });
      const envelope = { ...current, format: STORE_FORMAT, rev: current.rev + 1, updatedAt: at, doc };
      await writeFileAtomic(fileFor(user, id), serialize(envelope));
      return envelope;
    });
  }

  async function pruneTrash(user) {
    const dir = join(userDir(user), 'trash');
    const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json')).sort((a, b) => trashTime(a) - trashTime(b));
    for (const name of names.slice(0, Math.max(0, names.length - trashKeep))) await unlink(join(dir, name)).catch(() => {});
  }
  const trashTime = (name) => Number(name.split('.').at(-2)) || 0;

  const store = {
    root,
    docs,

    /** Summaries of the user's projects, most recently changed first. Unreadable files are reported, not hidden. */
    async list(user) {
      const projects = [];
      const unreadable = [];
      for (const id of await listIds(user)) {
        try {
          projects.push(summarize(await readEnvelope(user, id)));
        } catch (e) {
          if (!(e instanceof StoreError)) throw e;
          unreadable.push({ id, code: e.code, message: e.message });
        }
      }
      projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id));
      return { projects, unreadable };
    },

    /** Create a project from `init` (name, boilerplate, ... as core/project-doc's createProjectDoc takes) or from a full document in `init.doc`. */
    async create(user, init = {}) {
      if (!isObject(init)) fail('invalid_project', 'The project is not valid', { errors: [{ path: '', keyword: 'type', message: 'must be an object' }] });
      const at = stamp();
      let doc;
      let explicit;
      if (init.doc !== undefined) {
        if (!isObject(init.doc)) fail('invalid_project', 'The project is not valid', { errors: [{ path: 'doc', keyword: 'type', message: 'must be an object' }] });
        doc = structuredClone(init.doc);
        explicit = false;
        if (typeof doc.id !== 'string' || !PROJECT_ID.test(doc.id)) doc.id = docs.slugify(doc.name);
      } else {
        explicit = init.id !== undefined;
        if (explicit) assertProjectId(init.id);
        try {
          doc = docs.create({ ...init, now: at });
        } catch (e) {
          fail('invalid_project', 'The project is not valid', { errors: Array.isArray(e?.errors) ? e.errors : [{ path: '', keyword: 'create', message: String(e?.message || e) }] });
        }
      }
      // A package name that was only derived from the id follows the id when it gets a suffix.
      const derivedPackage = init.packageName === undefined && init.doc === undefined;
      const envelope = await writeNew(user, doc, {
        id: assertProjectId(String(doc.id)),
        explicit,
        rename: (d, id, time) => ({
          ...d,
          id,
          packageName: derivedPackage && id !== d.id ? docs.defaultPackageName(id) : d.packageName,
          createdAt: time,
          updatedAt: time,
        }),
      });
      return view(envelope);
    },

    async get(user, id) {
      return view(await readEnvelope(user, assertProjectId(id)));
    },

    async has(user, id) {
      return store.get(user, id).then(() => true, (e) => (e.code === 'not_found' ? false : Promise.reject(e)));
    },

    /** Apply a JSON Merge Patch. Pass `rev` to refuse the write when the project changed since it was loaded. */
    async patch(user, id, patch, { rev } = {}) {
      if (!isObject(patch)) fail('invalid_patch', 'A patch is a JSON object');
      return view(await update(user, id, rev, (doc) => mergePatch(doc, patch)));
    },

    /** Replace the whole document. */
    async replace(user, id, doc, { rev } = {}) {
      if (!isObject(doc)) fail('invalid_project', 'The project is not valid', { errors: [{ path: '', keyword: 'type', message: 'must be an object' }] });
      return view(await update(user, id, rev, () => structuredClone(doc)));
    },

    /** Change a document with a function `(doc) => nextDoc`, serialised with every other write to this project. */
    async mutate(user, id, change, { rev } = {}) {
      return view(await update(user, id, rev, (doc) => change(structuredClone(doc))));
    },

    /** Delete a project. The file moves to the user's trash so it can be recovered by hand. */
    async remove(user, id) {
      assertProjectId(id);
      return withLock(lockKey(user, id), async () => {
        const trash = join(userDir(user), 'trash');
        await mkdir(trash, { recursive: true, mode: 0o700 });
        try {
          await rename(fileFor(user, id), join(trash, `${id}.${now()}.json`));
        } catch (e) {
          if (e.code === 'ENOENT') fail('not_found', `There is no project "${id}"`);
          throw e;
        }
        await pruneTrash(user);
        return { id, deleted: true };
      });
    },

    /** Copy a project under a new id and name. */
    async duplicate(user, id, { name, id: newId, packageName } = {}) {
      const source = await readEnvelope(user, assertProjectId(id));
      const copyName = typeof name === 'string' && name.trim() ? name.trim() : `${source.doc.name} copy`.slice(0, 60);
      if (newId !== undefined) assertProjectId(newId);
      const followsId = packageName === undefined && source.doc.packageName === docs.defaultPackageName(source.doc.id);
      const envelope = await writeNew(user, structuredClone(source.doc), {
        id: newId ?? docs.slugify(copyName),
        explicit: newId !== undefined,
        rename: (d, nextId, time) => ({
          ...d,
          id: nextId,
          name: copyName,
          packageName: packageName ?? (followsId ? docs.defaultPackageName(nextId) : d.packageName),
          createdAt: time,
          updatedAt: time,
        }),
      });
      return view(envelope);
    },

    /** The same API bound to one user, for handing to actions and plugins. */
    forUser(user) {
      userKey(user);
      return Object.freeze({
        list: () => store.list(user),
        create: (init) => store.create(user, init),
        get: (id) => store.get(user, id),
        has: (id) => store.has(user, id),
        patch: (id, patch, opts) => store.patch(user, id, patch, opts),
        replace: (id, doc, opts) => store.replace(user, id, doc, opts),
        mutate: (id, change, opts) => store.mutate(user, id, change, opts),
        remove: (id) => store.remove(user, id),
        duplicate: (id, opts) => store.duplicate(user, id, opts),
      });
    },
  };
  return store;
}
