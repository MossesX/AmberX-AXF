// The parts of a project document: the named, addressable pieces a customer can reset to defaults,
// lock, and (where marked) roll. One registry so the wizard, the roll tree, the properties panel and the
// API all speak the same part paths.

const part = (path, label, category, rollable = false) => Object.freeze({ path, label, category, rollable });

export const PARTS = Object.freeze([
  part('template', 'Layout template', 'layout', true),

  part('theme', 'Theme', 'style', true),
  part('theme.fonts', 'Fonts', 'style', true),
  part('theme.colors', 'Colors', 'style', true),
  part('theme.fontColors', 'Font colors', 'style', true),
  part('theme.colorCount', 'Number of colors', 'style', true),
  part('theme.wildness', 'Color wildness', 'style', true),
  part('theme.contrast', 'Contrast', 'style', true),
  part('theme.logo', 'Logo', 'logo', true),
  part('themeMode', 'In-app theme switching', 'style'),

  part('shell', 'App shell', 'shell', true),
  part('shell.appMenu', 'App menu', 'shell'),
  part('shell.nav', 'Navigation', 'shell', true),
  part('shell.nav.kind', 'Navigation kind', 'shell', true),
  part('shell.nav.items', 'Navigation items', 'shell'),
  part('shell.toolbars', 'Toolbars', 'shell'),
  part('shell.dataViews', 'Data views', 'shell'),
  part('shell.settings', 'Settings screen', 'shell'),
  part('shell.animations', 'Animations', 'animations', true),
  part('shell.animations.transition', 'Screen transition', 'animations', true),
  part('shell.animations.listItems', 'List item animation', 'animations', true),
  part('shell.animations.buttons', 'Button animation', 'animations', true),
  part('shell.animations.speed', 'Animation speed', 'animations', true),
  // Accessibility is never rolled: it can be reset or locked, not randomized.
  part('shell.animations.respectReduceMotion', 'Respect reduce-motion', 'animations'),

  part('screens', 'Screens', 'layout'),
  part('data', 'Data sources', 'data'),
]);

export const PART_PATHS = Object.freeze(PARTS.map((p) => p.path));
export const ROLLABLE_PART_PATHS = Object.freeze(PARTS.filter((p) => p.rollable).map((p) => p.path));
export const PART_CATEGORIES = Object.freeze(['style', 'logo', 'layout', 'shell', 'animations', 'data']);

const byPath = new Map(PARTS.map((p) => [p.path, p]));

export const getPart = (path) => byPath.get(path) ?? null;
export const isPartPath = (path) => byPath.has(path);

const isUnder = (path, ancestor) => path.startsWith(`${ancestor}.`);

/** Registered parts directly or indirectly inside `path` (not including `path` itself). */
export const descendantParts = (path) => PARTS.filter((p) => isUnder(p.path, path));

/** Registered parts that contain `path` (not including `path` itself), outermost first. */
export const ancestorParts = (path) => PARTS.filter((p) => isUnder(path, p.path));

/**
 * The parts as a tree, for the roll tree and the reset menus. A part's parent is its nearest registered
 * ancestor. Pass { rollableOnly: true } for the tree of everything rollable.
 */
export function partTree({ rollableOnly = false } = {}) {
  const pool = rollableOnly ? PARTS.filter((p) => p.rollable) : PARTS;
  const nodes = new Map(pool.map((p) => [p.path, { ...p, children: [] }]));
  const roots = [];
  for (const node of nodes.values()) {
    const parent = pool.filter((p) => isUnder(node.path, p.path)).pop();
    (parent ? nodes.get(parent.path).children : roots).push(node);
  }
  return roots;
}

/** A part is locked when it, or any part containing it, is in doc.locks. */
export function isLocked(doc, path) {
  const locks = doc?.locks ?? [];
  return locks.some((lock) => lock === path || isUnder(path, lock));
}

/** Read the value at a dot path of plain-object keys. Returns undefined when any step is missing. */
export function getAt(obj, path) {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Write `value` at a dot path in place, creating intermediate objects. Returns `obj`. */
export function setAt(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  for (const key of keys.slice(0, -1)) {
    if (cur[key] === null || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  cur[keys.at(-1)] = value;
  return obj;
}
