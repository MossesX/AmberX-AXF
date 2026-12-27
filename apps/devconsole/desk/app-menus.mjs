/* ------------------------------------------------------------------ an app's own menu and nav */

/** The submenu that is open (`<app>/<submenu>`), and the press that waits for its second tap. Gone at the next command. */
let openMenu = '';
let armed = '';
let disarm = 0;
/** The list row whose menu is open (its ⋯ button, a right-click or a hold-down): `{ app, id, up, sub }` (`up`: no room for it below its row, so it opens upward). Gone at the next command. */
let rowMenu = null;
/** A row under the finger: the page is not drawn again until it is let go (a draw would pull the row away mid-drag). */
let dragging = false;
let paintLater = false;
/** The control that gets the keyboard after the next draw (a menu just opened, or closed back onto its button). */
let focusNext = '';
let focusWant = '';
let focusSince = 0;
const FOCUS_KEEP_MS = 1500;
/** The question last put on a screen (`<app>/<kind>/<ids>`): a new one takes the keyboard once, not on every draw. */
let askedFor = '';
/** A hold-down just opened a row menu: the tap the finger lifts into is not a press. */
let swallowUntil = 0;

/**
 * A press on a menu item. One that removes something (`item.confirm`) asks first: the first press says what it does
 * and arms it, a second press on it sends the command with `confirm`.
 */
function pressItem(item) {
  if (item.confirm && armed !== item.address) {
    armed = item.address;
    clearTimeout(disarm);
    disarm = setTimeout(() => { armed = ''; paint(); }, 6000);
    toast(`${item.confirm} Press it again to go ahead.`, 'warning');
    paint();
    return;
  }
  clearTimeout(disarm);
  armed = '';
  openMenu = '';
  rowMenu = null;
  // `item.say`: what the shell said back is shown too (a move, a copy: the list alone does not say it)
  void run(item.command, item.confirm ? { ...item.args, confirm: true } : item.args, false, Boolean(item.say), item.after ?? null);
}

/**
 * Edit this (amberx-edit@1): the item a hold or a right-click on a piece of an app's screen offers, when that piece can
 * be edited. One press turns edit mode on with the piece picked, so the edit bar shows what can be changed on it.
 */
function editThis(app, piece, what) {
  if (!piece) return [];
  return [{ id: 'edit-this', label: 'Edit this', hint: `Edit mode, with ${what} picked: move it, rename it, hide it`, command: 'amberx.edit.this', args: { app, piece } }];
}

