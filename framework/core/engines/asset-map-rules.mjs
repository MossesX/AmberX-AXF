/**
 * asset-map-rules@1: the check behind the Build Studio rule "Every interface is an asset, in the skins' asset map"
 * (Dec 2026). Two things fail a build:
 *
 *   1. drawn in code   an app, page, settings page, dialog, pop-up, menu, navigation menu, logo, icon, banner or
 *                      badge that the drawing code makes but no asset map lists. `drawnInCode()` reads the source of
 *                      the drawing files, finds every place one of these is drawn (`DRAWN_KINDS`: the class of the
 *                      framework control that draws it, its raw tag, its role, its component) and asks the maps
 *                      (asset-map@1) whether a mapped asset answers for it.
 *   2. no map          an asset type in the asset@1 registry that has no map in the map of maps, or a map of maps
 *                      that lost one of the maps the rule names (`mapOfMapsErrors`, asset-maps.mjs).
 *
 * When a drawn piece counts as mapped:
 *   - an asset in the map of its kind names it, by the last step of the entry's `meta.selector`: its class is the
 *     class of the control drawn (`.fx-dialog`), or its id or attribute is stamped on the drawing line
 *     (`#amberx-view`, `[data-axf-window]`); a piece with no control class of its own may be named by any class on
 *     the line;
 *   - or the line (or the line above it) says which asset it is: `data-axf-asset="<map>:<id>"` on the element, or a
 *     comment `axf-asset: <map>:<id>`; the ref has to be in the maps, and in the map of that kind;
 *   - a menu or a navigation menu may also be a named part of the asset it sits in (it is an asset of its own only
 *     where it is changed on its own): some asset drawn in the same file lists a part drawn by that control.
 * Dialogs, pop-ups, logos, icons, banners and badges are always assets of their own: only the first two count.
 *
 * Nothing is listed here that a registry already says: the classes, tags and roles of a control come from
 * control-registry@1 (control-registry.mjs), the maps and their entries from asset-map@1, the map-of-maps rules from
 * asset-maps.mjs. Pure: no IO; the caller reads the files and passes their text. Kotlin twin deferred (Android on
 * hold, spec/PORTING.md).
 */

import { parseAssetRef } from './asset-map.mjs';
import { mapOfMapsErrors } from './asset-maps.mjs';
import { controlElement } from './control-registry.mjs';

export const ASSET_MAP_RULES_CONTRACT = 'asset-map-rules@1';

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const uniq = (a) => [...new Set(a)];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `name` as a whole class / id / attribute word: not inside a longer one (`fx-dialog__head`), not a CSS selector (`.fx-dialog`). */
const word = (name) => new RegExp(`(?<![\\w.#-])${esc(name)}(?![\\w-])`);

/**
 * What counts as drawing each kind, and the maps an asset of it may be in.
 *   controls    control-registry@1 kinds that draw it: their class, raw tags, roles and component are the signals
 *   classes     further classes; `attrs` attributes; `tags` raw tags; `roles` ARIA roles; `named` = a class or id word
 *               holding this (a logo has no control of its own)
 *   skipTags    raw tags of the controls that say nothing on their own (`ul`, `header`)
 *   asPart      may be a named part of the asset it sits in instead of an asset of its own
 */
const k = (kind, label, maps, o = {}) => Object.freeze({
  kind, label, maps: Object.freeze(maps), controls: Object.freeze(o.controls ?? []), classes: Object.freeze(o.classes ?? []),
  attrs: Object.freeze(o.attrs ?? []), tags: Object.freeze(o.tags ?? []), roles: Object.freeze(o.roles ?? []),
  skipTags: Object.freeze(o.skipTags ?? []), named: o.named ?? '', asPart: o.asPart === true,
});
export const DRAWN_KINDS = Object.freeze([
  k('app', 'an app', ['app'], { attrs: ['data-axf-app'], classes: ['fx-app'] }),
  k('page', 'a page', ['page', 'app'], { attrs: ['data-axf-page', 'data-axf-screen', 'data-axf-window'], classes: ['fx-page', 'fx-window'] }),
  k('settings-page', 'a settings page', ['settings-page'], { attrs: ['data-axf-settings'], classes: ['fx-settings'] }),
  k('dialog', 'a dialog', ['dialog'], { controls: ['dialog'], roles: ['alertdialog'] }),
  k('popup', 'a pop-up', ['popup'], { controls: ['popup', 'toast'], skipTags: ['role=alert'] }),
  k('menu', 'a menu', ['menu'], { controls: ['menu', 'menubar'], skipTags: ['ul', 'ol', 'li', 'role=menuitem'], asPart: true }),
  k('nav-menu', 'a navigation menu', ['nav-menu'], { controls: ['nav-menu'], asPart: true }),
  k('logo', 'a logo', ['logo'], { classes: ['fx-logo'], attrs: ['data-axf-logo'], named: 'logo' }),
  k('icon', 'an icon', ['icon'], { controls: ['icon'] }),
  k('banner', 'a banner', ['banner'], { controls: ['banner'], skipTags: ['header'] }),
  k('badge', 'a badge', ['badge'], { controls: ['badge'] }),
]);

/** One kind's signals, worked out once: `[{ what, re, hooks, classed }]` (hooks = the class names the piece is known by; classed = it was found by its class). */
function signalsOf(kind) {
  const out = [];
  const cls = (name, hooks = [name]) => out.push({ what: `class ${name}`, re: word(name), hooks, classed: true });
  const tag = (name, hooks) => out.push({
    what: `<${name}>`, hooks,
    re: new RegExp(`<${esc(name)}(?=[\\s>/])|\\b(?:el|h|createElement|createElementNS)\\((?:[^()'"\`]*,\\s*)?['"\`]${esc(name)}['"\`]`),
  });
  const role = (name, hooks) => out.push({ what: `role ${name}`, hooks, re: new RegExp(`\\brole['"]?\\s*[=:]\\s*\\{?\\s*['"\`]${esc(name)}['"\`]`) });
  for (const c of kind.controls) {
    const el = controlElement(c);
    if (!el) continue;
    const own = el.web?.className ? [el.web.className] : [];
    if (el.web?.className) cls(el.web.className, own);
    if (el.web?.component) out.push({ what: `<${el.web.component}>`, hooks: own, re: new RegExp(`<${esc(el.web.component)}(?=[\\s>/])`) });
    for (const r of el.replaces ?? []) {
      if (kind.skipTags.includes(r) || r.includes('[')) continue;
      if (r.startsWith('role=')) role(r.slice(5), own); else tag(r, own);
    }
  }
  for (const name of kind.classes) cls(name);
  for (const name of kind.attrs) out.push({ what: `attribute ${name}`, hooks: [name], re: word(name) });
  for (const name of kind.tags) tag(name, []);
  for (const name of kind.roles) role(name, []);
  if (kind.named) {
    // a class or id word holding the name: `class="brand-logo"`, `id: 'logo'`, or the class handed to a drawing call (`el('img', 'notes-logo')`)
    const held = `[^'"\`]*(?<![\\w-])[\\w-]*${esc(kind.named)}[\\w-]*`;
    out.push({ what: `a class or id named ${kind.named}`, hooks: [], re: new RegExp(`\\b(?:class(?:Name)?|id)['"]?\\s*[=:]\\s*\\{?\\s*['"\`]${held}|\\b(?:el|h)\\(\\s*['"\`][\\w-]+['"\`]\\s*,\\s*['"\`]${held}`) });
  }
  return out;
}
const SIGNALS = new Map(DRAWN_KINDS.map((kind) => [kind.kind, signalsOf(kind)]));

/** The source files a drawing can be in: script and page files, never a test, a type file or a stylesheet. */
export const isDrawingFile = (path) => /\.(?:m?[jt]s|[jt]sx|html?|kt)$/.test(String(path)) && !/\.(?:test|spec)\.|\.d\.m?ts$/.test(String(path));

/**
 * The hooks of a selector's last step, the element itself, as `{ classes, ids, attrs }`:
 * `'#amberx-toasts .fx-toast'` → classes ['fx-toast']; `'[data-axf-plugin="sandbox"] [data-axf-review]'` → attrs
 * ['data-axf-review'].
 */
export function selectorHooks(selector) {
  const s = typeof selector === 'string' ? selector.trim() : '';
  const steps = s.replace(/\[[^\]]*\]/g, (m) => m.replace(/\s/g, '')).split(/[\s>+~]+/).filter(Boolean);
  const last = steps[steps.length - 1] ?? '';
  const pick = (re) => uniq([...last.matchAll(re)].map((m) => m[1]));
  return { classes: pick(/\.([\w-]+)/g), ids: pick(/#([\w-]+)/g), attrs: pick(/\[([\w-]+)/g) };
}

/** Is an id stamped on this line (`id="x"`, `id: 'x'`, `'#x'` never counts)? */
const stampsId = (text, id) => new RegExp(`\\bid['"]?\\s*[=:]\\s*\\{?\\s*['"\`]${esc(id)}['"\`]`).test(text);

/** Does a mapped asset (its selector hooks) answer for a signal found on a line? */
function answers(hooks, hit, text) {
  if (hooks.classes.some((c) => hit.hooks.includes(c))) return true;
  if (hooks.attrs.some((a) => word(a).test(text)) || hooks.ids.some((id) => stampsId(text, id))) return true;
  return !hit.classed && hooks.classes.some((c) => word(c).test(text));
}

/** Every registered asset of a set of maps (generated maps left out), each with the hooks of its selector. */
function mappedAssets(maps) {
  const out = [];
  for (const row of maps.mapOfMaps().maps) {
    if (row.source === 'generated') continue;
    for (const e of maps.map(row.id).entries) out.push({ map: row.id, entry: e, hooks: selectorHooks(e.meta?.selector) });
  }
  return out;
}

const COMMENT = /^\s*(?:\/\/|\/\*|\*|<!--)/;
const MARKER = /(?:data-axf-asset['"]?\s*[=:]\s*\{?\s*['"`]|axf-asset:\s*)([a-z][a-z0-9-]*:[^\s'"`<>*]+)/g;

/** The asset refs a line names (`data-axf-asset="…"`, `axf-asset: …`). */
export const namedAssets = (line) => [...String(line).matchAll(MARKER)].map((m) => m[1]);

/**
 * Every piece drawn in code that no map answers for. `files` = `[{ path, text }]` (drawing files; others are skipped),
 * `maps` = an asset-map@1 engine with everything registered (createFrameworkMaps, then each app's and plugin's
 * registrations). Answers a list, in file and line order:
 *   `{ kind, label, maps, file, line, signal, text, problem }`
 * Empty = everything drawn is a mapped asset.
 */
export function drawnInCode({ files, maps } = {}) {
  const findings = [];
  if (!maps || typeof maps.mapOfMaps !== 'function') return findings;
  const assets = mappedAssets(maps);
  for (const file of Array.isArray(files) ? files : []) {
    if (!isObj(file) || typeof file.text !== 'string' || !isDrawingFile(file.path)) continue;
    const lines = file.text.split(/\r?\n/);
    // the mapped assets this file draws: one of their hooks is stamped somewhere in it
    const drawnHere = assets.filter((a) => [...a.hooks.classes, ...a.hooks.ids, ...a.hooks.attrs].some((h) => word(h).test(file.text)));
    lines.forEach((text, i) => {
      if (COMMENT.test(text)) return;
      for (const kind of DRAWN_KINDS) {
        const hit = SIGNALS.get(kind.kind).find((s) => s.re.test(text));
        if (!hit) continue;
        // 1. an asset in the map of its kind names it
        const inMap = assets.some((a) => kind.maps.includes(a.map) && answers(a.hooks, hit, text));
        if (inMap) continue;
        // 2. the line, or the one above, says which asset it is
        const named = [...namedAssets(text), ...namedAssets(lines[i - 1] ?? '')];
        const refs = named.map((ref) => ({ ref, found: parseAssetRef(ref) ? maps.resolve(ref) : null }));
        const good = refs.some((r) => r.found && (kind.maps.includes(r.found.entry.map) || (kind.asPart && r.found.part && kind.controls.includes(r.found.part.control))));
        if (good) continue;
        // 3. a menu that is a named part of an asset this file draws
        if (kind.asPart && drawnHere.some((a) => a.entry.parts.some((p) => kind.controls.includes(p.control)))) continue;
        const where = `${file.path}:${i + 1}`;
        const mapName = kind.maps[0];
        const bad = refs.find((r) => !r.found);
        const wrong = refs.find((r) => r.found);
        const why = bad ? `it names ${bad.ref}, which is in no map`
          : wrong ? `it names ${wrong.ref}, which is not ${kind.label}`
            : `no asset in the ${mapName} map answers for it`;
        const fix = kind.asPart
          ? `register it in the ${mapName} map, or list it as a part of the asset it sits in`
          : `register it in the ${mapName} map (asset-map@1: { map: '${mapName}', id, label, owner, meta: { selector } }) and hold it from the asset it sits in`;
        findings.push({
          kind: kind.kind, label: kind.label, maps: [...kind.maps], file: file.path, line: i + 1, signal: hit.what, text: text.trim().slice(0, 160),
          problem: `${where}: ${kind.label} is drawn in code (${hit.what}) and ${why}: ${fix}`,
        });
      }
    });
  }
  return findings;
}

/**
 * The map side of the rule (empty = sound): every asset type of the registry has its map in the map of maps, the
 * maps the rule names are all there, and adopting the registry raised nothing. `mapOfMaps` = the one a build ships
 * (defaults to `maps.mapOfMaps()`), `assetTypes` = asset-types.json → `types`, `tokens` = token-registry.json →
 * `tokens`.
 */
export function assetTypeMapErrors({ maps, mapOfMaps, assetTypes, tokens } = {}) {
  const mom = mapOfMaps ?? maps?.mapOfMaps?.();
  const out = mapOfMapsErrors(mom, { assetTypes, tokens });
  if (maps && typeof maps.check === 'function') out.push(...maps.check());
  return uniq(out);
}

/**
 * The whole check, as CI runs it. Answers `{ ok, problems, findings, maps }`: `findings` = what is drawn in code,
 * `maps` = what is wrong with the map of maps, `problems` = both as plain lines, each naming the file and line or the
 * asset type and what to do.
 */
export function checkAssetMapRules({ files, maps, mapOfMaps, assetTypes, tokens } = {}) {
  if (!maps || typeof maps.mapOfMaps !== 'function') return { ok: false, problems: ['asset-map-rules: no maps to check against (createFrameworkMaps)'], findings: [], maps: [] };
  const findings = drawnInCode({ files, maps });
  const mapErrors = assetTypeMapErrors({ maps, mapOfMaps, assetTypes, tokens });
  const problems = [...findings.map((f) => f.problem), ...mapErrors];
  return { ok: !problems.length, problems, findings, maps: mapErrors };
}
