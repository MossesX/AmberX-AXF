/**
 * Keyboard shortcuts for the IDE shell (pure, no DOM).
 *
 * A shortcut is written once, platform-free: "Mod+Shift+P" (Mod = Cmd on Apple, Ctrl elsewhere), "Alt+1", "F1",
 * "Mod+K Mod+S" is not supported (single chords only). parseShortcut() normalises it to a combo string such as
 * "ctrl+shift+p"; eventCombo() turns a keydown into the same string, so matching is a map lookup.
 */

const MOD_ORDER = ['ctrl', 'meta', 'alt', 'shift'];
const ALIASES = {
  cmd: 'meta', command: 'meta', win: 'meta', super: 'meta', control: 'ctrl', option: 'alt', opt: 'alt',
  esc: 'escape', del: 'delete', ins: 'insert', return: 'enter', space: ' ', spacebar: ' ', plus: '+',
  up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', pgup: 'pageup', pgdn: 'pagedown',
};
const LABELS = {
  ' ': 'Space', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→', escape: 'Esc', enter: 'Enter',
  delete: 'Del', backspace: '⌫', tab: 'Tab', pageup: 'PgUp', pagedown: 'PgDn',
};

export const isApplePlatform = (platform = globalThis.navigator?.platform ?? '') => /mac|iphone|ipad|ipod/i.test(platform);

/** "Mod+Shift+P" → "ctrl+shift+p" (or "meta+shift+p" on Apple). Returns '' for anything it cannot read. */
export function parseShortcut(text, { apple = isApplePlatform() } = {}) {
  if (typeof text !== 'string') return '';
  const raw = text.trim();
  if (!raw) return '';
  // a trailing "+" is the plus key itself ("Mod++")
  const parts = raw.endsWith('++') ? [...raw.slice(0, -2).split('+'), '+'] : raw === '+' ? ['+'] : raw.split('+');
  const mods = new Set();
  let key = '';
  for (const part of parts) {
    let p = part.length === 1 ? part.toLowerCase() : part.trim().toLowerCase();
    if (!p && part !== ' ') return '';
    p = ALIASES[p] ?? p;
    if (p === 'mod') p = apple ? 'meta' : 'ctrl';
    if (MOD_ORDER.includes(p)) { mods.add(p); continue; }
    if (key) return ''; // two non-modifier keys: not a single chord
    key = p;
  }
  if (!key) return '';
  return [...MOD_ORDER.filter((m) => mods.has(m)), key].join('+');
}

/** The combo string for a keydown event (same shape parseShortcut returns), or '' for a bare modifier press. */
export function eventCombo(e) {
  const k = typeof e?.key === 'string' ? e.key : '';
  if (!k || ['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'Dead', 'Unidentified'].includes(k)) return '';
  const key = k.length === 1 ? k.toLowerCase() : k.toLowerCase();
  const mods = [];
  if (e.ctrlKey) mods.push('ctrl');
  if (e.metaKey) mods.push('meta');
  if (e.altKey) mods.push('alt');
  // Shift is part of the chord for named keys and letters; for symbols the shifted character already says it.
  if (e.shiftKey && (key.length > 1 || /[a-z0-9 ]/.test(key))) mods.push('shift');
  return [...mods, key].join('+');
}

/** Human label for a shortcut: "Ctrl+Shift+P", or "⌘⇧P" on Apple. */
export function formatShortcut(text, { apple = isApplePlatform() } = {}) {
  const combo = parseShortcut(text, { apple });
  if (!combo) return '';
  const parts = combo === '+' ? ['+'] : combo.endsWith('++') ? [...combo.slice(0, -2).split('+'), '+'] : combo.split('+');
  const key = parts.pop();
  const keyLabel = LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1));
  if (apple) {
    const sym = { ctrl: '⌃', meta: '⌘', alt: '⌥', shift: '⇧' };
    return parts.map((m) => sym[m]).join('') + keyLabel;
  }
  const name = { ctrl: 'Ctrl', meta: 'Win', alt: 'Alt', shift: 'Shift' };
  return [...parts.map((m) => name[m]), keyLabel].join('+');
}

/**
 * Builds the keymap from bindings [{ shortcut, action, params, source }].
 * Earlier bindings win; later ones that collide are reported in `conflicts` (never silently dropped).
 * User overrides ({ [actionId]: 'Mod+J' | '' }) replace an action's default; '' unbinds it.
 */
export function buildKeymap(bindings, { apple = isApplePlatform(), overrides = {} } = {}) {
  const map = new Map();
  const byAction = new Map();
  const conflicts = [];
  const seenOverride = new Set();
  for (const b of bindings ?? []) {
    if (!b || !b.action) continue;
    let shortcut = b.shortcut;
    if (Object.prototype.hasOwnProperty.call(overrides, b.action)) {
      if (seenOverride.has(b.action)) continue; // one override per action, whatever default bindings it had
      seenOverride.add(b.action);
      shortcut = overrides[b.action];
    }
    const combo = parseShortcut(shortcut, { apple });
    if (!combo) continue;
    const entry = { combo, shortcut, action: b.action, params: b.params, source: b.source ?? '' };
    const held = map.get(combo);
    if (held) {
      if (held.action !== b.action) conflicts.push({ combo, kept: held.action, dropped: b.action });
      continue;
    }
    map.set(combo, entry);
    if (!byAction.has(b.action)) byAction.set(b.action, entry);
  }
  return { map, byAction, conflicts };
}

/** True when a key event is typed into a text field: plain keys there belong to the field, not the shell. */
export function isTypingTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName ?? '').toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') return !['checkbox', 'radio', 'button', 'range', 'submit', 'reset', 'color', 'file'].includes(String(target.type ?? 'text').toLowerCase());
  return target.isContentEditable === true;
}

/** Whether a combo may fire while typing in a field: only chords with Ctrl/Meta/Alt, or function keys. */
export function firesWhileTyping(combo) {
  return /(^|\+)(ctrl|meta|alt)\+/.test(combo) || /(^|\+)f\d{1,2}$/.test(combo);
}
