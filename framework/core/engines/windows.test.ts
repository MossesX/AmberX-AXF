/**
 * window-float@1: windows float, at a size that fits the screen, and are never lost (Brett, Dec 31 2026: "right now
 * they just fill up the whole screen … I want them to be resizable and floating." "Just go full screen with a window.").
 *
 *   npx -y tsx framework/core/engines/windows.test.ts      (also run by framework/spec/check-windows.mts, in CI)
 *
 * Fails when:
 *   - a window opens maximized, or bigger than the screen, or with no desktop showing around it, on a phone or a wide screen
 *   - a second or third window opens on top of the last instead of a little to its side, or a tap does not bring one to the front
 *   - full screen leaves the dock showing, or leaving it does not give the window back the size and place it had
 *   - size, place or full screen is not restored for the same app, person and screen size, or leaks to another of them
 *   - turning the screen or a smaller screen leaves any part of a window out of view
 *   - a resize from any edge or corner, or "smaller" by voice, takes a window under its app's smallest size
 *   - the voice moves (bigger, smaller, left, right, full screen, put it back) do not do what they say
 */
// @ts-nocheck -- node built-ins are typed by tsx at run time; the framework has no @types/node
import assert from 'node:assert/strict';
import {
  CASCADE_STEP, FLOAT_GAP_MAX, FLOAT_GAP_MIN, NUDGE_SIDES, RESIZE_EDGES, WINDOW_FLOAT_CONTRACT, WINDOW_MIN, WindowManager,
  cascadePlace, cascadeStep, enterFullScreen, floatGap, floatRect, growRect, isFullScreen, isMaximized, keepInView, keepReachable, leaveFullScreen,
  limitsOn, nudgeRect, openingSize, planOpen, putBack, readPlace, refitWindow, restorePlace, savePlace, screenClass, toggleFullScreen, windowPlaceKey,
  type Rect, type WindowSpec,
} from './windows';
import { WINDOW_MIN_SIZE, WINDOW_MIN_SIZE_MOST, WINDOW_MOVES, WINDOW_PLACES_DOC, WINDOW_SIZE, DESKTOP_COMMANDS, windowFieldProblems, windowMinSize } from '../amberx-desktop';

let checks = 0;
const ok = (c: unknown, msg: string) => { assert.ok(c, msg); checks++; };
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); checks++; };
const inside = (r: Rect, a: Rect) => r.x >= a.x && r.y >= a.y && r.x + r.width <= a.x + a.width && r.y + r.height <= a.y + a.height;
const rect = (w: Rect): Rect => ({ x: w.x, y: w.y, width: w.width, height: w.height });
const tab = (id: string) => [{ id, title: id, kind: 'app' }];

/** The screens a window is opened on: the whole screen, and the room left above the dock. */
const SCREENS = {
  phone: { screen: { width: 360, height: 740 }, area: { x: 0, y: 0, width: 360, height: 676 } },
  phoneTurned: { screen: { width: 740, height: 360 }, area: { x: 0, y: 0, width: 740, height: 296 } },
  laptop: { screen: { width: 1366, height: 768 }, area: { x: 0, y: 0, width: 1366, height: 704 } },
  wide: { screen: { width: 2560, height: 1080 }, area: { x: 0, y: 0, width: 2560, height: 1016 } },
} as const;
const LIMITS = windowMinSize(null);
const on = (name: keyof typeof SCREENS) => { const wm = new WindowManager(); const s = SCREENS[name]; wm.viewport = { width: s.area.width, height: s.area.height }; wm.workArea = { ...s.area }; wm.screen = { ...s.screen }; return wm; };
const use = (wm: WindowManager, name: keyof typeof SCREENS) => { const s = SCREENS[name]; wm.viewport = { width: s.area.width, height: s.area.height }; wm.workArea = { ...s.area }; wm.screen = { ...s.screen }; wm.refit(); };
const W = (wm: WindowManager, id: string): WindowSpec => wm.state.windows.find((x) => x.id === id)!;
const open = (wm: WindowManager, id: string, o: { place?: unknown; minWidth?: number; minHeight?: number } = {}) => wm.openFloat(tab(id), id, { preferred: WINDOW_SIZE, ...LIMITS, ...o });

// ---- 1. opening size: floating, fits the screen, the desktop showing around it, never maximized by itself ----
for (const name of ['phone', 'phoneTurned', 'laptop', 'wide'] as const) {
  const { area } = SCREENS[name];
  const size = openingSize(area, WINDOW_SIZE, LIMITS), gap = floatGap(area);
  ok(gap >= FLOAT_GAP_MIN && gap <= FLOAT_GAP_MAX, `${name}: the gap is between its bounds`);
  ok(size.width <= WINDOW_SIZE.width && size.height <= WINDOW_SIZE.height, `${name}: never bigger than the size it would like`);
  const wm = on(name); const id = open(wm, 'notes'); const w = W(wm, id);
  ok(!isMaximized(w) && !isFullScreen(w) && w.minimized === null && !w.restore, `${name}: opens floating, not maximized, not full screen`);
  eq([w.width, w.height], [size.width, size.height], `${name}: opens at the size that fits`);
  ok(inside(rect(w), area), `${name}: wholly on the screen`);
  // the desktop shows on every side unless the app's smallest size leaves no room for it (a phone on its side)
  const roomy = area.width - gap * 2 >= LIMITS.minWidth && area.height - gap * 2 >= LIMITS.minHeight;
  if (roomy) ok(w.x >= gap && w.y >= gap && area.width - (w.x + w.width) >= gap && area.height - (w.y + w.height) >= gap, `${name}: the desktop shows on every side`);
  else ok(w.width < area.width || w.height < area.height, `${name}: no room for a gap, still not filling the screen`);
  ok(w.width >= Math.min(LIMITS.minWidth, area.width) && w.height >= Math.min(LIMITS.minHeight, area.height), `${name}: not under its smallest size`);
  eq(wm.state.focused, id, `${name}: the new window is the one in front`);
}
{
  const p = on('phone'); const w = W(p, open(p, 'notes'));
  eq([w.width, w.height], [316, 632], 'a phone: 316 by 632 on a 360 by 676 desktop (22 px showing on every side)'); eq([w.x, w.y], [22, 22], 'a phone: in the middle');
  const d = on('wide'); const v = W(d, open(d, 'notes'));
  eq([v.width, v.height, v.x, v.y], [960, 640, 800, 188], 'a wide screen: the size it would like, in the middle');
  const l = on('laptop'); const u = W(l, open(l, 'notes'));
  eq([u.width, u.height], [960, 620], 'a laptop: as wide as it likes, a little shorter so the desktop shows above and below');
  // a screen far smaller than any window: it still fits and still floats
  const tiny = { width: 200, height: 150 }; const s = openingSize(tiny, WINDOW_SIZE, LIMITS);
  ok(s.width <= tiny.width && s.height <= tiny.height, 'a tiny screen: the window still fits');
  eq(limitsOn(LIMITS, tiny), { minWidth: 200, minHeight: 150 }, 'a tiny screen: the smallest size comes down to the screen');
  eq(planOpen({ area: tiny, preferred: WINDOW_SIZE, limits: LIMITS }).fullScreen, false, 'a tiny screen: still not full screen by itself');
}

// ---- 2. three windows at once: each a little to the side of the last, a tap brings one to the front ----
for (const name of ['phone', 'wide', 'laptop'] as const) {
  const wm = on(name); const { area } = SCREENS[name];
  const ids = ['notes', 'mail', 'files'].map((a) => open(wm, a));
  const [a, b, c] = ids.map((id) => W(wm, id)) as [WindowSpec, WindowSpec, WindowSpec];
  const step = cascadeStep(area, { width: a.width, height: a.height });
  ok(step >= 8 && step <= CASCADE_STEP, `${name}: the step is a little`);
  eq([b.x - a.x, b.y - a.y], [step, step], `${name}: the second is a step down and to the side of the first`);
  ok((c.x !== b.x || c.y !== b.y) && (c.x !== a.x || c.y !== a.y), `${name}: the third is on top of neither`);
  ok([a, b, c].every((w) => inside(rect(w), area) && !isMaximized(w) && !isFullScreen(w)), `${name}: all three float, wholly on screen`);
  ok([a, b, c].every((w) => w.width === a.width && w.height === a.height), `${name}: all three at the opening size`);
  ok(a.z < b.z && b.z < c.z && wm.state.focused === ids[2], `${name}: the newest is in front`);
  wm.focus(ids[0]!);
  const z = ids.map((id) => W(wm, id).z);
  ok(z[0]! > z[1]! && z[0]! > z[2]! && wm.state.focused === ids[0], `${name}: a tap brings the first to the front`);
  eq(rect(W(wm, ids[0]!)), rect(a), `${name}: coming to the front does not move it`);
  wm.focus(ids[1]!); ok(W(wm, ids[1]!).z > W(wm, ids[0]!).z && wm.state.focused === ids[1], `${name}: and the next tap, the second`);
}
{
  // on a wide screen the third keeps stepping; where the room runs out the cascade starts again and never lands on a window
  const area = SCREENS.wide.area; const size = { width: 960, height: 640 };
  const first = cascadePlace(area, size); eq(first, { x: 800, y: 188 }, 'the first is in the middle');
  const placed: Rect[] = [];
  for (let i = 0; i < 12; i++) { const at = cascadePlace(area, size, placed); ok(inside({ ...at, ...size }, area), `cascade ${i} in view`); ok(!placed.some((p) => p.x === at.x && p.y === at.y), `cascade ${i} not on another`); placed.push({ ...at, ...size }); }
  eq([placed[2]!.x - placed[1]!.x, placed[2]!.y - placed[1]!.y], [CASCADE_STEP, CASCADE_STEP], 'the third steps on from the second');
  // a full-screen last window: the next steps from where that one floats, not from the screen's corner
  const wm = on('wide'); const a = open(wm, 'notes'); const at = rect(W(wm, a)); wm.enterFullScreen(a);
  const b = W(wm, open(wm, 'mail')); eq([b.x - at.x, b.y - at.y], [CASCADE_STEP, CASCADE_STEP], 'beside where a full-screen window floats');
}

// ---- 3. full screen covers the whole screen, dock included; leaving it gives back the size and place ----
for (const name of ['phone', 'wide'] as const) {
  const wm = on(name); const { screen, area } = SCREENS[name];
  const id = open(wm, 'notes'); open(wm, 'mail');
  wm.moveTo(id, 10, 30); wm.resize(id, 300, 260);
  const before = rect(W(wm, id));
  wm.enterFullScreen(id);
  eq(rect(W(wm, id)), { x: 0, y: 0, ...screen }, `${name}: full screen covers the whole screen`);
  ok(W(wm, id).height > area.height, `${name}: the dock is under it`);
  ok(isFullScreen(W(wm, id)) && !isMaximized(W(wm, id)) && wm.state.focused === id, `${name}: it is full screen, and in front`);
  eq(W(wm, id).restore, before, `${name}: it remembers where it floated`);
  wm.enterFullScreen(id); eq(W(wm, id).restore, before, `${name}: full screen twice keeps that`);
  wm.leaveFullScreen(id);
  eq(rect(W(wm, id)), before, `${name}: back to the size and place it had`); ok(!isFullScreen(W(wm, id)) && !W(wm, id).restore, `${name}: floating again`);
  wm.toggleFullScreen(id); ok(isFullScreen(W(wm, id)), `${name}: toggle goes in`); wm.toggleFullScreen(id); eq(rect(W(wm, id)), before, `${name}: toggle comes back`);
  // from maximized: full screen, and back to where it floated (not to maximized)
  wm.maximize(id); eq(rect(W(wm, id)), area, `${name}: maximize fills the room above the dock`);
  wm.enterFullScreen(id); eq(rect(W(wm, id)), { x: 0, y: 0, ...screen }, `${name}: full screen from maximized`);
  wm.putBack(id); eq(rect(W(wm, id)), before, `${name}: put it back, from full screen over maximized`); ok(!isMaximized(W(wm, id)), `${name}: and not maximized`);
  wm.maximize(id); wm.putBack(id); eq(rect(W(wm, id)), before, `${name}: put it back, from maximized`);
  wm.putBack(id); eq(rect(W(wm, id)), before, `${name}: put it back on a floating window changes nothing`);
  // maximize from full screen leaves full screen first: one fill at a time
  wm.enterFullScreen(id); wm.maximize(id); ok(isMaximized(W(wm, id)) && !isFullScreen(W(wm, id)), `${name}: maximize from full screen`); eq(W(wm, id).restore, before, `${name}: still remembers`); wm.putBack(id);
  // a resize from full screen leaves it
  wm.enterFullScreen(id); wm.resizeFrom(id, 'se', before, 10, 10); ok(!isFullScreen(W(wm, id)), `${name}: a resize leaves full screen`);
}
{
  const wm = on('wide'); const w = W(wm, open(wm, 'notes'));
  eq(leaveFullScreen(w), w, 'leaving full screen when not in it: unchanged'); eq(putBack(w), w, 'put back when floating: unchanged');
  eq(rect(leaveFullScreen(toggleFullScreen(w, SCREENS.wide.screen))), rect(w), 'pure: in and out');
  eq(floatRect(enterFullScreen(w, SCREENS.wide.screen)), rect(w), 'floatRect of a full-screen window is where it floats');
  wm.toggleFullScreen('nope'); wm.enterFullScreen('nope'); wm.putBack('nope'); wm.grow('nope'); wm.nudge('nope', 'left'); eq(wm.placeOf('nope'), null, 'a window that is gone: nothing happens');
}

// ---- 4. size, place and full screen restored per app, per person and per screen size ----
{
  // the host's store (axHub in the shell): a map by the engine's key
  const store = new Map<string, unknown>();
  const save = (wm: WindowManager, id: string, person: string, app: string) => store.set(windowPlaceKey({ person, app, screen: wm.screen! }), JSON.parse(JSON.stringify(wm.placeOf(id))));
  const load = (wm: WindowManager, person: string, app: string) => store.get(windowPlaceKey({ person, app, screen: wm.screen! }));

  eq(windowPlaceKey({ person: 'brett', app: 'notes', screen: SCREENS.phone.screen }), 'brett/notes/phone-tall', 'the key: person, app, screen size');
  eq([screenClass(SCREENS.phone.screen), screenClass(SCREENS.phoneTurned.screen), screenClass({ width: 800, height: 1280 }), screenClass(SCREENS.laptop.screen), screenClass(SCREENS.wide.screen)], ['phone-tall', 'phone-wide', 'tablet-tall', 'laptop-wide', 'wide-wide'], 'screen-size classes');
  eq(screenClass({ width: 360, height: 700 }), screenClass({ width: 360, height: 756 }), 'a phone whose address bar hid is the same screen size');
  ok(windowPlaceKey({ person: 'Brett M', app: 'notes--2', screen: SCREENS.wide.screen }) === 'brett-m/notes--2/wide-wide', 'a second window of an app has its own key');

  // Brett, on the wide screen: moves and sizes Notes, puts Mail in full screen
  let wm = on('wide'); let notes = open(wm, 'notes', { place: load(wm, 'brett', 'notes') }); let mail = open(wm, 'mail', { place: load(wm, 'brett', 'mail') });
  wm.moveTo(notes, 1200, 300); wm.resize(notes, 700, 500); wm.moveTo(mail, 90, 70); wm.resize(mail, 640, 480); wm.enterFullScreen(mail);
  save(wm, notes, 'brett', 'notes'); save(wm, mail, 'brett', 'mail');
  eq(store.get('brett/notes/wide-wide'), { $axf: WINDOW_FLOAT_CONTRACT, x: 1200, y: 300, width: 700, height: 500, fullScreen: false, screen: SCREENS.wide.screen }, 'what is saved for a floating window');
  eq(store.get('brett/mail/wide-wide'), { $axf: WINDOW_FLOAT_CONTRACT, x: 90, y: 70, width: 640, height: 480, fullScreen: true, screen: SCREENS.wide.screen }, 'what is saved for a full-screen window: where it floats, and full screen');

  // a reload on the same screen: both come back as they were
  wm = on('wide'); notes = open(wm, 'notes', { place: load(wm, 'brett', 'notes') }); mail = open(wm, 'mail', { place: load(wm, 'brett', 'mail') });
  eq(rect(W(wm, notes)), { x: 1200, y: 300, width: 700, height: 500 }, 'after a reload: the size and place it had'); ok(!isMaximized(W(wm, notes)) && !isFullScreen(W(wm, notes)), 'after a reload: floating');
  ok(isFullScreen(W(wm, mail)), 'after a reload: full screen again'); eq(rect(W(wm, mail)), { x: 0, y: 0, ...SCREENS.wide.screen }, 'covering the screen');
  wm.leaveFullScreen(mail); eq(rect(W(wm, mail)), { x: 90, y: 70, width: 640, height: 480 }, 'and leaving it: the place it had before the reload');

  // per screen size: the phone has nothing saved yet, so Notes opens there the phone's way; then it keeps its own
  let ph = on('phone'); let pn = open(ph, 'notes', { place: load(ph, 'brett', 'notes') });
  eq([W(ph, pn).width, W(ph, pn).height], [316, 632], 'the phone does not take the wide screen\'s place');
  ph.resizeFrom(pn, 's', rect(W(ph, pn)), 0, -300); ph.moveTo(pn, 30, 200); save(ph, pn, 'brett', 'notes');
  ph = on('phone'); pn = open(ph, 'notes', { place: load(ph, 'brett', 'notes') }); eq(rect(W(ph, pn)), { x: 30, y: 200, width: 316, height: 332 }, 'the phone keeps its own');
  eq((store.get('brett/notes/wide-wide') as Rect).width, 700, 'and the wide screen\'s is untouched');

  // per person: Dana has nothing saved, and saving hers does not touch Brett's
  wm = on('wide'); const dn = open(wm, 'notes', { place: load(wm, 'dana', 'notes') });
  eq(rect(W(wm, dn)), { x: 800, y: 188, width: 960, height: 640 }, 'another person opens it fresh'); wm.moveTo(dn, 5, 5); save(wm, dn, 'dana', 'notes');
  eq([(store.get('dana/notes/wide-wide') as Rect).x, (store.get('brett/notes/wide-wide') as Rect).x], [5, 1200], 'each person has their own');
  // per app: Files has nothing saved and opens beside the last window
  const fl = W(wm, open(wm, 'files', { place: load(wm, 'brett', 'files') })); ok(fl.width === 960 && fl.x !== 5, 'another app opens fresh');

  // what was saved is checked before it is used
  for (const [name, bad] of Object.entries({ nothing: undefined, 'null': null, text: 'x', 'no frame': { x: 1, y: 1, width: 300, height: 300, screen: SCREENS.wide.screen }, 'no size': { $axf: WINDOW_FLOAT_CONTRACT, x: 1, y: 1, width: 0, height: 300, screen: SCREENS.wide.screen }, 'not a number': { $axf: WINDOW_FLOAT_CONTRACT, x: NaN, y: 1, width: 300, height: 300, screen: SCREENS.wide.screen }, 'no screen': { $axf: WINDOW_FLOAT_CONTRACT, x: 1, y: 1, width: 300, height: 300 } })) {
    eq(readPlace(bad), null, `a saved place that is ${name} is no place`); eq(restorePlace(bad, SCREENS.wide.area), null, `${name}: nothing to restore`);
    ok(planOpen({ area: SCREENS.wide.area, preferred: WINDOW_SIZE, limits: LIMITS, place: bad }).restored === false, `${name}: opens fresh`);
  }
  // a place kept on a bigger screen of the same class, or one that is off the screen now, comes back in view and never under the smallest size
  const far = { $axf: WINDOW_FLOAT_CONTRACT, x: 2300, y: 900, width: 900, height: 700, fullScreen: false, screen: { width: 3440, height: 1440 } };
  const back = restorePlace(far, SCREENS.wide.area, LIMITS)!; ok(back.restored && inside(back.rect, SCREENS.wide.area), 'a place off the screen is restored in view'); eq([back.rect.width, back.rect.height], [900, 700], 'at the size it had');
  const small = restorePlace({ ...far, x: 10, y: 10, width: 50, height: 40 }, SCREENS.wide.area, LIMITS)!; eq([small.rect.width, small.rect.height], [LIMITS.minWidth, LIMITS.minHeight], 'a saved size under the smallest comes back at the smallest');
  eq(WINDOW_PLACES_DOC, 'window-places.json', 'where the shell keeps them');
}

// ---- 5. turning the screen and a smaller screen bring a window back into view ----
{
  const wm = on('phone');
  const a = open(wm, 'notes'), b = open(wm, 'mail'), c = open(wm, 'files');
  wm.moveTo(a, 40, 420); wm.resize(a, 300, 240);          // low on the tall screen: off the turned one
  wm.enterFullScreen(b);
  wm.moveTo(c, -250, 600);                                  // dragged mostly off the screen (a plain drag may)
  wm.minimize(c, 'corner-titlebar');
  use(wm, 'phoneTurned');
  const area = SCREENS.phoneTurned.area;
  ok(inside(rect(W(wm, a)), area), 'turned: the low window is back in view'); eq([W(wm, a).width, W(wm, a).height], [300, 240], 'turned: at the size it had, since it fits');
  eq(rect(W(wm, b)), { x: 0, y: 0, ...SCREENS.phoneTurned.screen }, 'turned: the full-screen window covers the turned screen'); ok(inside(W(wm, b).restore!, area), 'turned: and where it goes back to is in view');
  ok(inside(rect(W(wm, c)), area) && W(wm, c).minimized !== null, 'turned: a minimized window is brought into view too, still minimized');
  ok(wm.state.windows.filter((w) => w.type === 'floating').every((w) => !isMaximized(w)), 'turned: nothing got maximized');
  wm.leaveFullScreen(b); ok(inside(rect(W(wm, b)), area), 'turned: leaving full screen lands in view');
  use(wm, 'phone'); ok(wm.state.windows.filter((w) => w.type === 'floating').every((w) => inside(rect(w), SCREENS.phone.area)), 'turned back: all in view');

  // a smaller screen: a window that filled most of a wide screen, far right, on a laptop
  const d = on('wide'); const big = open(d, 'notes'); d.moveTo(big, 1500, 300); d.resize(big, 1000, 700);
  const mx = open(d, 'mail'); d.maximize(mx);
  use(d, 'laptop');
  ok(inside(rect(W(d, big)), SCREENS.laptop.area), 'smaller screen: back in view'); eq([W(d, big).width, W(d, big).height], [1000, 700], 'smaller screen: it fits, so it keeps its size');
  eq(rect(W(d, mx)), SCREENS.laptop.area, 'smaller screen: a maximized window fills the new room'); ok(inside(W(d, mx).restore!, SCREENS.laptop.area), 'and goes back to a place in view');
  use(d, 'phone');
  ok(inside(rect(W(d, big)), SCREENS.phone.area) && W(d, big).width <= 360, 'a much smaller screen: brought down to the screen, in view'); ok(!isMaximized(W(d, big)) && !isFullScreen(W(d, big)), 'and still floating');
  ok(W(d, big).width >= Math.min(LIMITS.minWidth, 360), 'never under its smallest size while it fits');
  // a window already in view is left exactly as it was (no jitter, no extra renders)
  const calm = on('wide'); const cid = open(calm, 'notes'); const was = calm.state; calm.refit(); ok(calm.state === was, 'refit with nothing to do changes nothing'); eq(refitWindow(W(calm, cid), SCREENS.wide.area), W(calm, cid), 'pure: the same object back');
  // pure pieces
  eq(keepInView({ x: -500, y: 9000, width: 300, height: 200 }, SCREENS.laptop.area), { x: 0, y: 504, width: 300, height: 200 }, 'keepInView moves the least it takes');
  eq(keepInView({ x: 10, y: 10, width: 5000, height: 5000 }, { x: 0, y: 40, width: 800, height: 500 }), { x: 0, y: 40, width: 800, height: 500 }, 'keepInView brings a bigger rect down to the area, below the chrome');
  const hang = keepReachable({ x: -900, y: -300, width: 400, height: 300 }, SCREENS.laptop.area); eq(hang, { x: -352, y: 0, width: 400, height: 300 }, 'keepReachable: the title bar stays on screen, 48 px of it reachable');
  eq(keepReachable({ x: 5000, y: 5000, width: 400, height: 300 }, SCREENS.laptop.area), { x: 1318, y: 656, width: 400, height: 300 }, 'keepReachable: at the far corner too');
  const r = on('laptop'); const rid = open(r, 'notes'); r.moveTo(rid, -5000, -5000); r.keepReachable(rid); ok(W(r, rid).y === 0 && W(r, rid).x + W(r, rid).width >= 48, 'a drag ended off screen: reachable again');
}

// ---- 6. the smallest size per app holds from every edge and corner ----
{
  eq(WINDOW_MIN_SIZE, { w: 280, h: 200 }, 'the framework\'s smallest size'); eq(windowMinSize(null), { minWidth: 280, minHeight: 200 }, 'an app that names none gets it'); eq(windowMinSize({}), { minWidth: 280, minHeight: 200 }, 'so does one with no window field');
  eq(windowMinSize({ window: { minSize: { w: 420, h: 360 } } }), { minWidth: 420, minHeight: 360 }, 'an app\'s own smallest size');
  eq(windowMinSize({ window: { minSize: { w: 420 } } }), { minWidth: 420, minHeight: 200 }, 'one side named');
  eq(windowMinSize({ window: { minSize: { w: 10, h: 99999 } } }), { minWidth: 280, minHeight: WINDOW_MIN_SIZE_MOST.h }, 'held between the framework\'s floor and the most');
  eq(windowMinSize({ window: { minSize: { w: 'wide' as never, h: NaN } } }), { minWidth: 280, minHeight: 200 }, 'junk is the default');
  eq(windowFieldProblems(undefined), [], 'manifest: left out is fine'); eq(windowFieldProblems({ minSize: { w: 420, h: 360 } }), [], 'manifest: a good one');
  eq(windowFieldProblems({}), [], 'manifest: empty is fine'); eq(windowFieldProblems({ minSize: { w: 420 } }), [], 'manifest: one side');
  ok(windowFieldProblems('big').length === 1 && windowFieldProblems({ minSize: 5 }).length === 1 && windowFieldProblems({ size: 1 }).length === 1 && windowFieldProblems({ minSize: { w: 1.5 } }).length === 1 && windowFieldProblems({ minSize: { w: 50 } }).length === 1 && windowFieldProblems({ minSize: { h: 5000, d: 1 } }).length === 2, 'manifest: each mistake is named');
  ok(WINDOW_MIN_SIZE.w >= WINDOW_MIN.minWidth && WINDOW_MIN_SIZE.h >= WINDOW_MIN.minHeight, 'an app window is never under the engine\'s own floor');

  for (const [name, app] of [['the default', null], ['an app\'s own', { window: { minSize: { w: 420, h: 360 } } }]] as const) {
    const min = windowMinSize(app);
    const wm = on('wide'); const id = wm.openFloat(tab('notes'), 'Notes', { preferred: WINDOW_SIZE, ...min });
    eq([W(wm, id).minWidth, W(wm, id).minHeight], [min.minWidth, min.minHeight], `${name}: the window carries its smallest size`);
    for (const edge of RESIZE_EDGES) for (const [dx, dy] of [[-5000, -5000], [5000, 5000], [-5000, 5000], [5000, -5000], [-3, 4]] as const) {
      const start = { x: 600, y: 200, width: 700, height: 500 };
      wm.moveTo(id, start.x, start.y); wm.resize(id, start.width, start.height);
      wm.resizeFrom(id, edge, start, dx, dy);
      const w = W(wm, id);
      ok(w.width >= min.minWidth && w.height >= min.minHeight, `${name}: ${edge} by ${dx},${dy} never under the smallest size (${w.width} by ${w.height})`);
      if (edge.includes('w')) eq(w.x + w.width, start.x + start.width, `${name}: ${edge} keeps the right edge`); else eq(w.x, start.x, `${name}: ${edge} keeps the left edge`);
      if (edge.includes('n')) eq(w.y + w.height, start.y + start.height, `${name}: ${edge} keeps the bottom edge`); else eq(w.y, start.y, `${name}: ${edge} keeps the top edge`);
    }
    // dragged all the way in from each corner it stops exactly at the smallest size
    for (const edge of ['nw', 'ne', 'sw', 'se'] as const) { const start = { x: 600, y: 200, width: 700, height: 500 }; wm.resizeFrom(id, edge, start, edge.includes('w') ? 5000 : -5000, edge.includes('n') ? 5000 : -5000); eq([W(wm, id).width, W(wm, id).height], [min.minWidth, min.minHeight], `${name}: ${edge} stops at the smallest size`); }
    wm.resize(id, 1, 1); eq([W(wm, id).width, W(wm, id).height], [min.minWidth, min.minHeight], `${name}: a plain resize stops there too`);
    for (let i = 0; i < 30; i++) wm.grow(id, -0.2); eq([W(wm, id).width, W(wm, id).height], [min.minWidth, min.minHeight], `${name}: "smaller" by voice stops there too`);
    // opening on a phone: at least its smallest size while the phone has room for it
    const ph = on('phone'); const pw = W(ph, ph.openFloat(tab('notes'), 'Notes', { preferred: WINDOW_SIZE, ...min }));
    ok(pw.width >= Math.min(min.minWidth, 360) && pw.width <= 360 && pw.height >= min.minHeight && inside(rect(pw), SCREENS.phone.area), `${name}: on a phone it opens usable and on screen`);
  }
}

// ---- 7. moves and sizes for voice: bigger, smaller, left, right, up, down, full screen, put it back ----
{
  const wm = on('wide'); const area = SCREENS.wide.area; const id = open(wm, 'notes');
  const at = rect(W(wm, id));                                   // 960 by 640 at 800, 188
  wm.grow(id); eq(rect(W(wm, id)), { x: 704, y: 124, width: 1152, height: 768 }, 'bigger: a fifth, about its middle');
  wm.grow(id, -0.2); ok(W(wm, id).width < 1152 && W(wm, id).height < 768, 'smaller');
  for (let i = 0; i < 30; i++) wm.grow(id); eq(rect(W(wm, id)), area, 'bigger and bigger stops at the room above the dock'); ok(!isMaximized(W(wm, id)) && !isFullScreen(W(wm, id)), 'and is still a floating window');
  wm.moveTo(id, at.x, at.y); wm.resize(id, at.width, at.height);
  wm.nudge(id, 'left'); eq(rect(W(wm, id)), { ...at, x: 160 }, 'left: a quarter of the screen');
  wm.nudge(id, 'left'); eq(W(wm, id).x, 0, 'left again: stops at the edge'); wm.nudge(id, 'left'); eq(W(wm, id).x, 0, 'and stays');
  wm.nudge(id, 'right'); eq(W(wm, id).x, 640, 'right'); for (let i = 0; i < 5; i++) wm.nudge(id, 'right'); eq(W(wm, id).x, area.width - at.width, 'right stops at the edge');
  wm.nudge(id, 'up'); eq(W(wm, id).y, 0, 'up stops at the top'); wm.nudge(id, 'down'); eq(W(wm, id).y, 254, 'down'); wm.nudge(id, 'down'); eq(W(wm, id).y, area.height - at.height, 'down stops above the dock');
  eq([...NUDGE_SIDES], ['left', 'right', 'up', 'down'], 'the sides a window moves to');
  const here = rect(W(wm, id));
  wm.enterFullScreen(id); wm.grow(id); ok(!isFullScreen(W(wm, id)) && W(wm, id).width > here.width, 'bigger on a full-screen window puts it back first');
  wm.moveTo(id, here.x, here.y); wm.resize(id, here.width, here.height); wm.enterFullScreen(id); wm.nudge(id, 'left'); ok(!isFullScreen(W(wm, id)) && W(wm, id).x === here.x - 640, 'so does a move');
  eq(growRect({ x: 0, y: 0, width: 300, height: 200 }, { width: 1000, height: 800 }, 0.2), { x: 0, y: 0, width: 360, height: 240 }, 'pure: growing at a corner stays on screen');
  eq(nudgeRect({ x: 100, y: 100, width: 300, height: 200 }, { x: 0, y: 40, width: 1000, height: 600 }, 'up'), { x: 100, y: 40, width: 300, height: 200 }, 'pure: up stops under the chrome');

  // the commands the library registers: one per move, each naming an engine method the manager has, spoken, addressed, no clash
  const ids = WINDOW_MOVES.map((m) => m.id);
  eq(ids, ['amberx.window.bigger', 'amberx.window.smaller', 'amberx.window.left', 'amberx.window.right', 'amberx.window.up', 'amberx.window.down', 'amberx.window.fullscreen', 'amberx.window.back'], 'the moves');
  for (const m of WINDOW_MOVES) {
    ok(typeof (wm as unknown as Record<string, unknown>)[m.run.method] === 'function', `${m.id}: the manager has ${m.run.method}`);
    ok(m.label && m.phrases.length >= 2 && m.phrases.every((p) => p === p.toLowerCase() && p.includes('*')) && m.arg === 'app' && m.group === 'Windows', `${m.id}: spoken, about a window`);
    ok(m.address.startsWith('view:amberx-desktop/function:window-') && !DESKTOP_COMMANDS.some((c) => c.id === m.id || c.address === m.address), `${m.id}: its own address`);
    const before = rect(W(wm, id)); (wm as unknown as Record<string, (id: string, arg?: unknown) => void>)[m.run.method]!(id, m.run.arg);
    if (m.id.endsWith('fullscreen')) ok(isFullScreen(W(wm, id)), 'full screen by its command'); else if (m.id.endsWith('back')) ok(!isFullScreen(W(wm, id)), 'put back by its command'); else ok(JSON.stringify(rect(W(wm, id))) !== JSON.stringify(before) || /up|right/.test(m.id), `${m.id} moved it`);
  }
  const phrases = WINDOW_MOVES.flatMap((m) => m.phrases); eq(new Set(phrases).size, phrases.length, 'no phrase said for two moves');
  const mine = new Set(phrases); eq(DESKTOP_COMMANDS.filter((c) => c.id !== 'amberx.window.maximize').flatMap((c) => c.phrases).filter((p) => mine.has(p)), [], 'no phrase of another desktop command');
}

console.log(`windows.test: ${checks} checks passed`);
