/**
 * retired-assets@1: the archive of asset types the skin replaced (build "the look is only a skin plus a colour
 * theme", Fable, Dec 2026).
 *
 * The look is a skin and the colour theme picked inside it. The bundle types that came before it (design packages,
 * style packages, trims, and the appearance package they replaced) are retired: nothing reads them any more, and
 * what they did is folded into the skin (`skin-assets.mjs`). Their code is not thrown away. It is archived first,
 * file for file, so a later build can harvest it:
 *
 *   framework/archive/retired-assets/<type>/<the file's old repo path>
 *   framework/archive/retired-assets/manifest.json     what was archived, from where, with which hash, and the
 *                                                      registry entry each type had (retired-assets@1)
 *
 * The one rule this engine holds: archive first. A file of a retired type may leave its old place only when its
 * copy is in the archive and the manifest names it (`archiveProblems`). Baked copies (an app's `src/axf/...`) are
 * copies of framework files, so the framework file is the one archived and the baked ones are simply dropped.
 *
 * Open list: a type retires by getting an entry in `RETIRED_ASSETS`. `trim` is listed although this checkout holds
 * no trim code (it was planned in the refactor and never landed here); its patterns catch it wherever it does exist.
 *
 * Pure: no file system, no clock. The caller passes the repo's file list, the hashes and the time. Plain JS so the
 * CLI, the build engine and the checks read one copy. Kotlin twin not needed (build tooling, not a runtime engine).
 */

export const RETIRED_ASSETS_CONTRACT = 'retired-assets@1';
/** Where archived files live, as repo paths. */
export const RETIRED_ARCHIVE_ROOT = 'framework/archive/retired-assets';
export const RETIRED_ARCHIVE_MANIFEST = `${RETIRED_ARCHIVE_ROOT}/manifest.json`;
/** What every retired look type folds into. */
export const RETIRED_INTO = 'skin';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `…/assets/<type>/<file>` in any app or the framework: the type's assets. */
const assetsOf = (type) => new RegExp(`(^|/)assets/${esc(type)}/[^/]+$`);
/** A generated JSON Schema of the type. */
const schemaOf = (type) => new RegExp(`(^|/)schemas/json/${esc(type)}\\.schema\\.json$`);
/** The type's default settings interface asset. */
const settingsOf = (type) => new RegExp(`(^|/)assets/settings/default-${esc(type)}\\.json$`);

/**
 * The retired types, in the order they are archived. `sources` = repo paths or patterns of the code and assets a
 * type owns (an exact string, or a RegExp tested against the whole repo path). `fold` says in plain words what the
 * skin does instead (the code is `skin-assets.mjs`).
 */
export const RETIRED_ASSETS = [
  {
    type: 'design-package',
    label: 'AmberX Design Package',
    contract: 'design-package@1',
    fold: 'becomes a skin of the same id: its four themes are the skin\'s sections, its extra slots the skin\'s assets, its spacing / hidden / settings the skin\'s extras',
    sources: [
      'framework/core/engines/designpackage.ts',
      'framework/spec/check-design-package.mts',
      /(^|\/)core\/engines\/designpackage\.(ts|mjs|d\.mts)$/,
      /(^|\/)kernel\/.*DesignPackage[A-Za-z]*\.kt$/,
      /(^|\/)spec\/fixtures\/design-package\.json$/,
      assetsOf('design-package'), schemaOf('design-package'), settingsOf('design-package'),
    ],
  },
  {
    type: 'style-package',
    label: 'Style package',
    contract: 'style-package@1',
    fold: 'its member controls (button, container, slider, dialog, popup, tab-group, gauge, meter) become assets of the skin that named it; the skin\'s own assets win',
    sources: [
      'framework/core/engines/stylepackage.ts',
      'framework/spec/check-style-packages.mts',
      /(^|\/)core\/engines\/stylepackage\.(ts|mjs|d\.mts)$/,
      /(^|\/)kernel\/.*StylePackage[A-Za-z]*\.kt$/,
      /(^|\/)spec\/fixtures\/style-packages?\.json$/,
      assetsOf('style-package'), schemaOf('style-package'), settingsOf('style-package'),
    ],
  },
  {
    type: 'trim',
    label: 'Trim',
    contract: 'trim@1',
    fold: 'its slots, style parts and settings are laid over the skin it trimmed: slots into the skin\'s assets, parts into the skin\'s parts, settings into the skin\'s extras',
    sources: [
      /(^|\/)core\/engines\/trim(-rules)?\.(ts|mjs|d\.mts)$/,
      /(^|\/)kernel\/.*\/Trim(Engine|Rules|Data)\.kt$/,
      /(^|\/)spec\/check-trims?\.(mts|mjs)$/,
      /(^|\/)spec\/fixtures\/trims?\.json$/,
      assetsOf('trim'), schemaOf('trim'), settingsOf('trim'),
    ],
  },
  {
    type: 'appearance-package',
    label: 'Appearance package',
    contract: 'appearance-package@1',
    fold: 'retired on Oct 27 2026 into the design package; whatever is left of it reads as a skin of the same id',
    sources: [
      /(^|\/)core\/engines\/appearancepackage\.(ts|mjs|d\.mts)$/,
      assetsOf('appearance-package'), schemaOf('appearance-package'), settingsOf('appearance-package'),
    ],
  },
];

/** The retired type ids, in archive order. */
export const RETIRED_ASSET_TYPES = RETIRED_ASSETS.map((r) => r.type);
export const isRetiredAssetType = (type) => RETIRED_ASSET_TYPES.includes(type);
/** The record of one retired type (null = not retired). */
export const retiredAsset = (type) => RETIRED_ASSETS.find((r) => r.type === type) ?? null;

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
const inArchive = (p) => p === RETIRED_ARCHIVE_ROOT || p.startsWith(`${RETIRED_ARCHIVE_ROOT}/`);
/** A baked copy of the framework inside an app (`axf init`, shared-assets bake, the Android asset bake). */
const BAKED = /(^|\/)(src\/axf|assets\/axf)\//;
export const isBakedCopy = (path) => BAKED.test(norm(path));

/** The retired type a repo path belongs to ('' = none of them; a file already in the archive belongs to none). */
export function retiredOwnerOf(path) {
  const p = norm(path);
  if (!p || inArchive(p)) return '';
  for (const r of RETIRED_ASSETS) for (const s of r.sources) if (typeof s === 'string' ? s === p : s.test(p)) return r.type;
  return '';
}

/** Where a retired file is archived: `<root>/<type>/<its old path>` ('' when the path belongs to no retired type). */
export function archivePathOf(path) {
  const type = retiredOwnerOf(path);
  return type ? `${RETIRED_ARCHIVE_ROOT}/${type}/${norm(path)}` : '';
}

/** The old repo path of an archived file ('' when `path` is not an archived file). */
export function archivedSourceOf(path) {
  const p = norm(path);
  if (!p.startsWith(`${RETIRED_ARCHIVE_ROOT}/`)) return '';
  const rest = p.slice(RETIRED_ARCHIVE_ROOT.length + 1);
  const cut = rest.indexOf('/');
  return cut > 0 && isRetiredAssetType(rest.slice(0, cut)) ? rest.slice(cut + 1) : '';
}

/**
 * What archiving does to a list of repo paths. `moves` = files copied into the archive and then removed from their
 * old place (sorted by type, then path); `drops` = baked copies that are removed without a copy of their own (the
 * framework file they were baked from is the archived one); `byType` counts both. Files of no retired type and files
 * already in the archive are left alone.
 */
export function archivePlan(paths) {
  const moves = [];
  const drops = [];
  const seen = new Set();
  for (const raw of paths ?? []) {
    const from = norm(raw);
    if (seen.has(from)) continue;
    seen.add(from);
    const type = retiredOwnerOf(from);
    if (!type) continue;
    if (isBakedCopy(from)) drops.push({ type, from });
    else moves.push({ type, from, to: archivePathOf(from) });
  }
  const order = (a, b) => RETIRED_ASSET_TYPES.indexOf(a.type) - RETIRED_ASSET_TYPES.indexOf(b.type) || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0);
  moves.sort(order);
  drops.sort(order);
  const byType = {};
  for (const t of RETIRED_ASSET_TYPES) byType[t] = { moves: 0, drops: 0 };
  for (const m of moves) byType[m.type].moves++;
  for (const d of drops) byType[d.type].drops++;
  return { moves, drops, byType };
}

/**
 * The registry entries of the retired types as they were (`types` = asset-types.json `types`), so the archive keeps
 * each type's contract: required fields, members, optional fields. A type the registry no longer has is left out.
 */
export function registrySnapshot(types) {
  const out = {};
  if (isObj(types)) for (const t of RETIRED_ASSET_TYPES) if (isObj(types[t])) out[t] = JSON.parse(JSON.stringify(types[t]));
  return out;
}

/**
 * The archive manifest for a plan. `opts.at` = ISO time, `opts.commit` = the commit the files were taken from,
 * `opts.hashOf(from)` = the content hash of a file at its old place, `opts.registry` = `registrySnapshot(...)`.
 * `opts.previous` = the manifest already in the archive: its files and registry entries are kept (a second run adds,
 * never forgets; a file archived again keeps its first record unless its hash changed).
 */
export function archiveManifest(plan, opts = {}) {
  const prev = normalizeManifest(opts.previous);
  const hashOf = typeof opts.hashOf === 'function' ? opts.hashOf : () => '';
  const at = String(opts.at ?? '');
  const commit = String(opts.commit ?? '');
  const types = {};
  for (const r of RETIRED_ASSETS) {
    const old = prev?.types[r.type];
    const files = new Map((old?.files ?? []).map((f) => [f.from, f]));
    for (const m of plan?.moves ?? []) {
      if (m.type !== r.type) continue;
      const sha = String(hashOf(m.from) ?? '');
      const had = files.get(m.from);
      if (!had || (sha && had.sha !== sha)) files.set(m.from, { from: m.from, to: m.to, sha, at, commit });
    }
    const registry = isObj(opts.registry?.[r.type]) ? opts.registry[r.type] : old?.registry ?? null;
    const dropped = (old?.dropped ?? 0) + (plan?.byType?.[r.type]?.drops ?? 0);
    types[r.type] = {
      label: r.label, contract: r.contract, into: RETIRED_INTO, fold: r.fold, registry,
      files: [...files.values()].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)),
      dropped,
    };
  }
  return { $axf: RETIRED_ASSETS_CONTRACT, root: RETIRED_ARCHIVE_ROOT, at: at || prev?.at || '', types };
}

/** A manifest read back: known types only, well-formed file records only; null when it is not a manifest. */
export function normalizeManifest(raw) {
  if (!isObj(raw) || raw.$axf !== RETIRED_ASSETS_CONTRACT || !isObj(raw.types)) return null;
  const types = {};
  for (const r of RETIRED_ASSETS) {
    const t = raw.types[r.type];
    if (!isObj(t)) continue;
    const files = [];
    for (const f of Array.isArray(t.files) ? t.files : []) {
      if (!isObj(f) || typeof f.from !== 'string' || typeof f.to !== 'string') continue;
      files.push({ from: norm(f.from), to: norm(f.to), sha: String(f.sha ?? ''), at: String(f.at ?? ''), commit: String(f.commit ?? '') });
    }
    types[r.type] = {
      label: String(t.label ?? r.label), contract: String(t.contract ?? r.contract), into: RETIRED_INTO, fold: String(t.fold ?? r.fold),
      registry: isObj(t.registry) ? t.registry : null, files, dropped: Number.isFinite(t.dropped) ? t.dropped : 0,
    };
  }
  return { $axf: RETIRED_ASSETS_CONTRACT, root: RETIRED_ARCHIVE_ROOT, at: String(raw.at ?? ''), types };
}

/**
 * Archive first: one plain line per problem, empty = the archive is sound.
 *
 *   `state.paths`     every file in the repo now
 *   `state.manifest`  the archive manifest (null = none yet)
 *   `state.before`    optional: the repo's files before the change (the base commit). A retired file that was there
 *                     and is gone now must be in the manifest.
 *   `state.registry`  optional: asset-types.json `types` now. A retired type that has left the registry must have
 *                     its registry entry in the manifest.
 *   `state.hashOf`    optional: content hash of a file now; an archived copy must still match its recorded hash.
 */
export function archiveProblems(state = {}) {
  const out = [];
  const now = new Set((state.paths ?? []).map(norm));
  const manifest = normalizeManifest(state.manifest);
  const archived = new Map();
  for (const [type, t] of Object.entries(manifest?.types ?? {})) for (const f of t.files) archived.set(f.from, { ...f, type });

  for (const f of archived.values()) {
    if (f.to !== `${RETIRED_ARCHIVE_ROOT}/${f.type}/${f.from}`) out.push(`${f.from}: its archive path "${f.to}" is not ${RETIRED_ARCHIVE_ROOT}/${f.type}/<old path>`);
    else if (!now.has(f.to)) out.push(`${f.from}: the manifest names its archived copy, but ${f.to} is not in the repo`);
    else if (f.sha && typeof state.hashOf === 'function') {
      const sha = String(state.hashOf(f.to) ?? '');
      if (sha && sha !== f.sha) out.push(`${f.to}: the archived copy was changed after it was archived (an archive is read-only)`);
    }
  }
  for (const p of now) {
    const src = archivedSourceOf(p);
    if (src && !archived.has(src)) out.push(`${p}: in the archive but not in the manifest (${RETIRED_ARCHIVE_MANIFEST})`);
  }
  for (const raw of state.before ?? []) {
    const p = norm(raw);
    const type = retiredOwnerOf(p);
    if (!type || now.has(p) || isBakedCopy(p)) continue;
    if (!archived.has(p)) out.push(`${p}: a ${type} file was removed without being archived first (copy it to ${archivePathOf(p)} and add it to the manifest)`);
  }
  if (isObj(state.registry)) for (const r of RETIRED_ASSETS) {
    if (state.registry[r.type]) continue;
    const had = (state.before ?? []).some((p) => retiredOwnerOf(p) === r.type) || (manifest?.types[r.type]?.files.length ?? 0) > 0;
    if (had && !manifest?.types[r.type]?.registry) out.push(`${r.type}: left the asset type registry, and the archive does not hold its registry entry`);
  }
  return out;
}

/**
 * What is still to retire: one line per retired type that is still registered or still has files outside the
 * archive (baked copies counted apart). Empty = every retired type is gone from the live tree.
 */
export function retirementLeft(state = {}) {
  const plan = archivePlan(state.paths ?? []);
  const out = [];
  for (const r of RETIRED_ASSETS) {
    const parts = [];
    if (isObj(state.registry) && state.registry[r.type]) parts.push('still a registered asset type');
    const { moves, drops } = plan.byType[r.type];
    if (moves) parts.push(`${moves} file${moves === 1 ? '' : 's'} to archive`);
    if (drops) parts.push(`${drops} baked cop${drops === 1 ? 'y' : 'ies'} to drop`);
    if (parts.length) out.push(`${r.type}: ${parts.join(', ')}`);
  }
  return out;
}

/** What a later build can harvest from the archive: one row per retired type with its archived files, by kind. */
export function harvestList(manifestRaw) {
  const manifest = normalizeManifest(manifestRaw);
  return RETIRED_ASSETS.map((r) => {
    const t = manifest?.types[r.type];
    const files = t?.files ?? [];
    const kindOf = (f) => (/\/assets\//.test(f.from) ? 'assets' : /\/spec\//.test(f.from) ? 'checks' : /\/schemas\//.test(f.from) ? 'schemas' : 'code');
    const kinds = { code: [], assets: [], checks: [], schemas: [] };
    for (const f of files) kinds[kindOf(f)].push(f.to);
    return { type: r.type, label: r.label, contract: r.contract, into: RETIRED_INTO, fold: r.fold, hasRegistryEntry: !!t?.registry, total: files.length, ...kinds };
  });
}
