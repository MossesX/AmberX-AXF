/* ------------------------------------------------------------------ polish: lists, grids, cards, tiles and pictures */

// (the library is the page's one copy of it, `/polish.mjs`: it puts its pieces' stylesheet on the page itself, and
// every skin sets the tokens the pieces read, so nothing here says how anything looks)

/**
 * The page's lists (lists.ts): a list seen for the first time comes in one row after another, only its first
 * screenful, and never again; a row that is added pops in, rows that moved glide, the rows under one that is removed
 * glide up. Rows are named by the drawing code (`polishRows`); a draw is told to the watcher around `paint`.
 */
// (a draw is looked at with the page's next frame: the rows are measured when the page lays itself out anyway)
const deskLists = polishLists({ frame: (fn) => requestAnimationFrame(fn) });
// a tile of a page (`polishWear(node, 'tile')`) presses in under the finger and springs back; buttons, icons and
// switches are pressed by the controls' own listeners (desk/polish.mjs)
polishStartLists(document);

/** Name a list and its rows for the watcher: `scope` is what the list is, `keyOf` a row's own id in it. */
function polishRows(host, scope, rows, keyOf, wearOf) {
  polishMarkList(host, scope);
  rows.forEach((row, i) => { const key = keyOf(row, i); if (key) polishMarkRow(row, String(key), wearOf ? wearOf(row, i) : undefined); });
  return host;
}

// the row he last pressed, or whose menu he opened: if it is gone after the draw his next press causes, he removed it
function polishTouched(e) {
  const row = e.target?.closest?.('[data-axf-polish-row]');
  const list = row?.closest('[data-axf-polish-list]');
  if (list) deskLists.touched(list.getAttribute('data-axf-polish-list'), row.getAttribute('data-axf-polish-row'));
}
document.addEventListener('click', polishTouched, true);
document.addEventListener('contextmenu', polishTouched, true);
// he scrolled, or the page changed size: the rows are somewhere else than the last frame showed them
document.addEventListener('scroll', () => deskLists.scrolled(), { capture: true, passive: true });
window.addEventListener('resize', () => deskLists.scrolled(), { passive: true });

/**
 * What a card wears of the polish library, put on as the page makes it (`el`, desk/shell.mjs): a card is its own
 * layer (a worn skin's card stands out and glows as picked). Put on as it is made and never afterwards: a layer's
 * class put on a card the page has already styled makes the browser style everything inside the card a second time
 * (a 600-row grid drew twice as slowly that way). The desktop's icons are not dressed here: their lift and press are
 * the controls' (desk/polish.mjs), so nothing is lifted or pressed twice.
 */
function polishMade(node, tag, className, attrs) {
  if (className === 'fx-card' || className.startsWith('fx-card ')) { const on = attrs['data-on'] !== undefined && attrs['data-on'] !== null; polishWear(node, 'card', on ? { raised: true, picked: true } : undefined); }
}

/** Before a draw: where the rows on the screen are. */
function polishBefore() {
  try { deskLists.before(document); } catch (e) { pageErrors.report('polish', e); }
}
/** After a draw: the lists move. `byHim`: his own press caused this draw. */
function polishAfter() {
  try { deskLists.after(document, { byHim: busy && !busyQuiet }); } catch (e) { pageErrors.report('polish', e); }
}

/** A list that has nothing, or could not be read, in the library's look: the page's own state block wears it. */
function polishState(node) {
  const kind = node.getAttribute('data-state');
  if (kind !== 'empty' && kind !== 'error') return node;
  return polishSayIn(node, kind, { title: node.querySelector('.fx-state__title'), text: node.querySelector('.fx-state__text') });
}

/** A loading row drawn in the exact shape of the real one: one light sweeps over it, its grey shapes are the library's. */
function polishOwnShape(node) {
  return polishLoadingIn(node, [...node.querySelectorAll('.fx-skel')]);
}
