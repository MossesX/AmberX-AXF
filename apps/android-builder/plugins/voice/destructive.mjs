// Which actions need a spoken "yes" before they run. The action registry has
// no "destructive" flag of its own, so three signals are combined:
//   1. a menu item for the action is marked `danger: true`;
//   2. the action's id, title or description says it deletes, resets or
//      overwrites something (and is not itself an undo);
//   3. the plugin setting `alwaysConfirm` (comma-separated action ids) adds
//      more, `neverConfirm` takes some away.

const DESTRUCTIVE_WORDS =
  /\b(delete|deletes|deleting|remove|removes|removing|reset|resets|clear|clears|discard|discards|erase|wipe|uninstall|overwrite|overwrites|destroy|purge|revert|restore|replace all|drop)\b|cannot be undone|can't be undone/i;
const SAFE_WORDS = /^(undo|redo)\b/i;

export const idList = (value) =>
  String(value ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** True when running `action` (a description) should be confirmed. */
export function looksDestructive(action, { dangerIds = new Set(), always = [], never = [] } = {}) {
  if (!action) return false;
  if (never.includes(action.id)) return false;
  if (always.includes(action.id) || dangerIds.has(action.id)) return true;
  if (SAFE_WORDS.test(action.title || '') || /(^|\.)(undo|redo)$/.test(action.id)) return false;
  const text = [action.id.replace(/[._-]+/g, ' '), action.title, action.description].filter(Boolean).join(' ');
  return DESTRUCTIVE_WORDS.test(text);
}

/** Action ids that some menu item marks as dangerous (`menus.raw(menuId)` on the host). */
export function dangerActionIds(menus, menuIds = ['nav', 'app', 'context']) {
  const ids = new Set();
  for (const m of menuIds) {
    let items = [];
    try {
      items = menus?.raw?.(m) || [];
    } catch {
      items = [];
    }
    for (const it of items) if (it?.danger && it.action) ids.add(it.action);
  }
  return ids;
}
