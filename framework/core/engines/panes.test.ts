/**
 * panes@1: the shape of a list screen with filters and an opened item, on a computer and on a phone.
 *
 *   npx -y tsx framework/core/engines/panes.test.ts
 *
 * Fails when:
 *   - opening an item covers the list instead of narrowing it, or the list goes under its least width beside it
 *   - a width goes outside its limits, or a fold or width is lost on its way to being saved and read back
 *   - what is open, or the sheet being up, is kept between visits
 *   - a short window does not give up room in the order: opened item, filters, filters folded for now (never saved)
 *   - a phone is not pages: the list full width, an opened item its own page with a way back, the filters in a sheet
 *   - the list can be folded with nothing open, or folding the opened item leaves nothing on screen
 *   - a function changes the state it was given
 */
import {
  DEFAULT_PANES_RULES, PANES_CONTRACT, defaultPanes, foldPane, normalizePanes, normalizePanesRules, nudgePane, openPaneItem, paneSheet,
  panesLayout, panesPagesBelow, resetPanes, resizePane, savedPanes, togglePane,
} from './panes';

let passed = 0;
let failed = 0;
function check(name: string, ok: unknown, detail = '') {
  if (ok) { passed++; return; }
  failed++;
  console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const R = DEFAULT_PANES_RULES;
const laptop = 1440;
const phone = 390;

/* ------------------------------------------------------------------ the computer: three parts side by side */

const start = defaultPanes();
let l = panesLayout(start, laptop);
check('a laptop draws columns', l.mode === 'columns');
check('nothing open: filters and the list, no opened item', l.side.shown && l.list.shown && !l.detail.shown && l.side.width === R.side.width && l.list.width === null);

const opened = openPaneItem(start, 'rule-13');
l = panesLayout(opened, laptop);
check('opening an item adds it on the right beside the list', l.detail.shown && l.list.shown && l.side.shown && l.detail.width === R.detail.width && l.open === 'rule-13');
check('the list keeps at least its least width beside it', laptop - (l.side.width ?? 0) - (l.detail.width ?? 0) >= R.listMin);
check('opening one does not change what is saved', JSON.stringify(savedPanes(opened)) === JSON.stringify(savedPanes(start)));

// narrower windows give up room: the opened item first, then the filters, then the filters fold for now
const tight = R.side.width + R.listMin + R.detail.width - 40;
l = panesLayout(opened, tight);
check('short room: the opened item narrows first', l.detail.width === R.detail.width - 40 && l.side.width === R.side.width);
const tighter = R.side.min + R.listMin + R.detail.min - 10;
l = panesLayout(opened, tighter);
check('then the filters narrow and fold for now', l.detail.width === R.detail.min && !l.side.shown && l.side.squeezed && !l.side.folded, JSON.stringify(l.side));
check('folding for now is never saved', !savedPanes(opened).side.folded);
l = panesLayout(opened, R.side.min + R.listMin + R.detail.min + 20);
check('in between: both at least their least, and the list too', l.detail.width === R.detail.min && (l.side.width ?? 0) >= R.side.min && (l.side.width ?? 0) + R.listMin + R.detail.min <= R.side.min + R.listMin + R.detail.min + 20);

/* ------------------------------------------------------------------ wider, narrower, folded away, and kept */

let s = resizePane(opened, 'side', 9999);
check('a width stays under its most', s.side.width === R.side.max);
s = resizePane(s, 'side', 1);
check('and over its least', s.side.width === R.side.min);
s = nudgePane(s, 'detail', R.step);
check('a step makes a part wider by one step', s.detail.width === R.detail.width + R.step);
check('a width that is not a number changes nothing', resizePane(s, 'detail', Number.NaN) === s);
s = foldPane(s, 'side');
l = panesLayout(s, laptop);
check('a folded part is not drawn and says it is folded', !l.side.shown && l.side.folded && !l.side.squeezed);
check('resizing a folded part brings it back', !resizePane(s, 'side', 250).side.folded);
const kept = normalizePanes(JSON.parse(JSON.stringify(savedPanes(s))));
check('widths and folds survive being saved and read back', kept.side.folded && kept.side.width === s.side.width && kept.detail.width === s.detail.width);
check('what is open is not kept between visits', kept.open === null && !kept.sheet && !('open' in savedPanes(s)));
check('a stored state that is nonsense comes back whole', JSON.stringify(normalizePanes({ side: { width: 'x', folded: 'yes' }, detail: null, junk: 1 })) === JSON.stringify(defaultPanes()));
check('a stored width outside the limits is brought inside', normalizePanes({ detail: { width: 5 } }).detail.width === R.detail.min);
check('the saved state names its contract', savedPanes(s).$axf === PANES_CONTRACT);

// the list folded: the opened item takes the room; folding the item too brings the list back
const wide = foldPane(opened, 'list');
l = panesLayout(wide, laptop);
check('the list folded: the opened item fills what the filters leave', !l.list.shown && l.detail.shown && l.detail.width === laptop - R.side.width);
check('folding the opened item while the list is folded brings the list back', !foldPane(wide, 'detail').list.folded);
check('with nothing open the list is always drawn', panesLayout(foldPane(start, 'list'), laptop).list.shown);
check('closing the item brings a folded list back', !openPaneItem(wide, null).list.folded && openPaneItem(wide, null).open === null);
check('opening an item unfolds a folded opened part', !openPaneItem(foldPane(start, 'detail'), 'x').detail.folded);
check('toggle folds and unfolds', togglePane(togglePane(start, 'side'), 'side').side.folded === false && togglePane(start, 'side').side.folded);
const reset = resetPanes(foldPane(resizePane(opened, 'detail', 700), 'side'));
check('reset puts the widths and folds back and keeps what is open', reset.detail.width === R.detail.width && !reset.side.folded && reset.open === 'rule-13');

/* ------------------------------------------------------------------ the phone: pages */

l = panesLayout(start, phone);
check('a phone draws pages', l.mode === 'pages' && l.page === 'list');
check('the list fills the window, the filters are not beside it', l.list.shown && !l.side.shown && !l.detail.shown && l.list.width === null);
l = panesLayout(paneSheet(start, true), phone);
check('the filters come up in a sheet over the list', l.sheet && l.side.shown && l.list.shown);
l = panesLayout(paneSheet(opened, true), phone);
check('an opened item is its own page with a way back, no sheet over it', l.page === 'detail' && l.back && l.detail.shown && !l.list.shown && !l.sheet);
check('opening an item puts the sheet down', !openPaneItem(paneSheet(start, true), 'a').sheet);
l = panesLayout(openPaneItem(opened, null), phone);
check('back goes to the list', l.page === 'list' && !l.back);
check('pages start where the list cannot sit beside the smallest opened item', panesLayout(start, panesPagesBelow() - 1).mode === 'pages' && panesLayout(start, panesPagesBelow()).mode === 'columns');
check('the sheet is a page thing: columns never draw it', !panesLayout(paneSheet(start, true), laptop).sheet);

/* ------------------------------------------------------------------ rules, and nothing changed in place */

const rules = normalizePanesRules({ side: { min: 300, max: 200, width: 10 }, listMin: -5, step: 0 });
check('rules come out the right way round', rules.side.max >= rules.side.min && rules.side.width === rules.side.min && rules.listMin === 0 && rules.step === 1);
check('rules missing come back as the defaults', JSON.stringify(normalizePanesRules(null)) === JSON.stringify(R));
const before = JSON.stringify(opened);
resizePane(opened, 'detail', 600); foldPane(opened, 'side'); openPaneItem(opened, null); paneSheet(opened, true); panesLayout(opened, 500); resetPanes(opened);
check('no function changes the state it was given', JSON.stringify(opened) === before);

console.log(`panes@1: ${passed} passed, ${failed} failed`);
if (failed) (globalThis as any).process.exit(1);
