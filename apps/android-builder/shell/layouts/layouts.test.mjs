// Unit tests for the IDE layout engine: node --test apps/android-builder/shell/layouts/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LAYOUT, DOCK_SIZE, FOCUS_SPLIT, LAYOUT_IDS, STATE_VERSION,
  computeView, createState, defaultFloatRect, dockPane, floatPane, hidePane, movePane, normalizeDock, normalizePaneDefs,
  raisePane, reconcile, resetState, restore, serialize, setActive, setCollapsed, setDockSize, setFocusSplit, setLayout,
  setPhoneActive, showPane, togglePane,
} from './state.mjs';
import { createLayoutController, readPanes } from './controller.mjs';
import { createLayoutStore, userIdOf } from './store.mjs';
import { paneMenuItems } from './menu.mjs';

const PANES = [
  { id: 'tree', title: 'Project files', defaultDock: 'left' },
  { id: 'editor', title: 'Editor', defaultDock: 'center' },
  { id: 'preview', title: 'Phone preview', defaultDock: 'right' },
  { id: 'properties', title: 'Properties', defaultDock: 'right' },
  { id: 'problems', title: 'Problems', defaultDock: 'bottom' },
  { id: 'roll', title: 'Roll', defaultDock: 'float', defaultVisible: false },
];

function memoryStorage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k), data };
}

/** A plugin host with the contract the layout uses: panes.add/list, actions.add, menus.add, settings, events. */
function fakeHost({ panes = PANES, user, settings = new Map(), listable = true } = {}) {
  const reg = new Map(panes.map((p) => [p.id, p]));
  const handlers = new Map();
  const host = {
    user,
    actionsById: new Map(),
    menuItems: [],
    emitted: [],
    panes: { add(id, def) { reg.set(id, { ...def, id }); }, ...(listable ? { list: () => [...reg.values()] } : {}) },
    actions: { add(id, def) { host.actionsById.set(id, def); } },
    menus: { add(menuId, item) { host.menuItems.push({ menuId, item }); } },
    settings: { get: (k) => settings.get(k), set: (k, v) => { if (v === undefined) settings.delete(k); else settings.set(k, v); } },
    events: {
      on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); return () => {}; },
      emit(name, payload) { host.emitted.push({ name, payload }); for (const fn of handlers.get(name) ?? []) fn(payload); },
    },
    settingsStore: settings,
  };
  return host;
}

// ---- defaults --------------------------------------------------------------------------------------------------------

test('default state: every pane has a dock, hidden-by-default panes start hidden', () => {
  const s = createState(PANES);
  assert.equal(s.version, STATE_VERSION);
  assert.equal(s.layout, DEFAULT_LAYOUT);
  assert.deepEqual(Object.keys(s.panes), PANES.map((p) => p.id));
  assert.equal(s.panes.tree.dock, 'left');
  assert.equal(s.panes.editor.dock, 'center');
  assert.equal(s.panes.editor.floating, false, 'the workspace does not float by default');
  assert.equal(s.panes.tree.floating, true, 'side panes are windows in the floating layout');
  assert.equal(s.panes.roll.visible, false);
  assert.equal(s.panes.roll.floating, true);
});

test('pane definitions: dock aliases, unknown docks, duplicates and unsafe ids', () => {
  assert.equal(normalizeDock(' Main '), 'center');
  assert.equal(normalizeDock('inspector'), 'right');
  assert.equal(normalizeDock('nowhere'), undefined);
  const defs = normalizePaneDefs([{ id: 'a', defaultDock: 'WEST' }, { id: 'a' }, { id: '__proto__' }, { id: 'b', defaultDock: 'nowhere' }, null, { title: 'no id' }]);
  assert.deepEqual(defs.map((d) => [d.id, d.dock]), [['a', 'left'], ['b', 'right']]);
});

test('default window positions stay inside the workspace and do not stack on one spot', () => {
  for (const dock of ['left', 'right', 'bottom', 'center']) {
    for (const count of [1, 2, 3, 5]) {
      const rects = Array.from({ length: count }, (_, i) => defaultFloatRect(dock, i, count));
      for (const r of rects) {
        assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001, `${dock} ${count}: ${JSON.stringify(r)}`);
      }
      assert.equal(new Set(rects.map((r) => `${r.x},${r.y}`)).size, count);
    }
  }
});

// ---- show / hide -----------------------------------------------------------------------------------------------------

test('hide then show: the pane leaves and returns to the same dock, in front', () => {
  let s = createState(PANES);
  assert.deepEqual(computeView(s, PANES).docks.right.panes, ['preview', 'properties']);

  s = hidePane(s, 'preview');
  let v = computeView(s, PANES);
  assert.deepEqual(v.docks.right.panes, ['properties']);
  assert.equal(v.docks.right.active, 'properties');
  assert.ok(v.hidden.includes('preview'));
  assert.ok(!v.visible.includes('preview'));

  s = showPane(s, 'preview');
  v = computeView(s, PANES);
  assert.deepEqual(v.docks.right.panes, ['preview', 'properties']);
  assert.equal(v.docks.right.active, 'preview', 'a shown pane comes to the front of its dock');
});

test('show and hide are idempotent and ignore unknown panes', () => {
  const s = createState(PANES);
  const hidden = hidePane(s, 'tree');
  assert.equal(hidePane(hidden, 'tree'), hidden);
  const shown = showPane(hidden, 'tree');
  assert.equal(showPane(shown, 'tree'), shown);
  assert.equal(showPane(s, 'nope'), s);
  assert.equal(hidePane(s, 'nope'), s);
  assert.equal(togglePane(s, 'nope'), s);
});

test('toggle flips visibility both ways', () => {
  let s = createState(PANES);
  s = togglePane(s, 'roll');
  assert.equal(s.panes.roll.visible, true);
  s = togglePane(s, 'roll');
  assert.equal(s.panes.roll.visible, false);
});

test('showing a pane opens its collapsed column', () => {
  let s = setCollapsed(createState(PANES), 'left', true);
  assert.equal(computeView(s, PANES).docks.left.collapsed, true);
  s = showPane(hidePane(s, 'tree'), 'tree');
  assert.equal(computeView(s, PANES).docks.left.collapsed, false);
});

test('hiding every pane of a dock empties it; hiding everything leaves empty views in every layout', () => {
  let s = createState(PANES);
  for (const p of PANES) s = hidePane(s, p.id);
  for (const layout of LAYOUT_IDS) {
    const v = computeView(setLayout(s, layout), PANES);
    assert.deepEqual(v.visible, []);
    if (layout === 'phone') assert.equal(v.active, null);
    else if (layout === 'focus') assert.equal(v.primary, null);
    else assert.deepEqual([v.docks.left.panes, v.docks.center.panes, v.floats], [[], [], []]);
  }
});

test('show / hide in the phone layout moves the switcher', () => {
  let s = setLayout(createState(PANES), 'phone');
  let v = computeView(s, PANES);
  assert.deepEqual(v.panes, ['tree', 'editor', 'preview', 'properties', 'problems']);
  assert.equal(v.active, 'editor', 'the workspace is first on a phone');
  s = showPane(s, 'roll');
  v = computeView(s, PANES);
  assert.equal(v.active, 'roll');
  assert.ok(v.panes.includes('roll'));
  s = hidePane(s, 'roll');
  v = computeView(s, PANES);
  assert.equal(v.active, 'editor');
  s = setPhoneActive(s, 'preview');
  assert.equal(computeView(s, PANES).active, 'preview');
  assert.equal(setPhoneActive(s, 'roll'), s, 'a hidden pane cannot be switched to');
});

test('focus layout: editor and preview, with show / hide filling and clearing the two slots', () => {
  let s = setLayout(createState(PANES), 'focus');
  let v = computeView(s, PANES);
  assert.deepEqual([v.primary, v.secondary], ['editor', 'preview']);
  s = hidePane(s, 'preview');
  v = computeView(s, PANES);
  assert.deepEqual([v.primary, v.secondary], ['editor', 'properties'], 'the next right-hand pane takes the side slot');
  s = showPane(s, 'problems');
  assert.equal(computeView(s, PANES).secondary, 'problems');
  s = hidePane(s, 'editor');
  v = computeView(s, PANES);
  assert.equal(v.primary, 'problems');
  assert.equal(v.secondary, null);
  s = setFocusSplit(s, 5);
  assert.equal(s.focus.split, FOCUS_SPLIT.max);
});

// ---- float / dock ----------------------------------------------------------------------------------------------------

test('floating layout: side panes are windows, the workspace is docked, stacking follows raise', () => {
  let s = setLayout(createState(PANES), 'floating');
  let v = computeView(s, PANES);
  assert.deepEqual(v.docks.center.panes, ['editor']);
  assert.deepEqual(v.floats.map((f) => f.id), ['tree', 'preview', 'properties', 'problems']);
  s = raisePane(s, 'tree');
  v = computeView(s, PANES);
  assert.equal(v.floats.at(-1).id, 'tree');
  assert.equal(raisePane(s, 'tree'), s, 'raising the top window changes nothing');
});

test('float from another layout switches to floating; dock puts the pane back', () => {
  let s = createState(PANES);
  assert.equal(computeView(s, PANES).floats.length, 0, 'columns never shows windows');
  s = floatPane(s, 'editor', { x: 0.3, y: 0.2 });
  assert.equal(s.layout, 'floating');
  let v = computeView(s, PANES);
  assert.equal(v.floats.at(-1).id, 'editor');
  assert.deepEqual([v.floats.at(-1).rect.x, v.floats.at(-1).rect.y], [0.3, 0.2]);
  assert.deepEqual(v.docks.center.panes, []);

  s = dockPane(s, 'editor');
  v = computeView(s, PANES);
  assert.deepEqual(v.docks.center.panes, ['editor']);
  assert.ok(!v.floats.some((f) => f.id === 'editor'));

  s = dockPane(s, 'tree', 'bottom');
  v = computeView(s, PANES);
  assert.deepEqual(v.docks.bottom.panes, ['tree']);
  assert.equal(v.docks.bottom.active, 'tree');
  assert.equal(dockPane(s, 'tree', 'sideways').panes.tree.dock, 'bottom', 'an unknown dock keeps the pane where it is');
});

test('float and dock both show a hidden pane', () => {
  const s = createState(PANES);
  assert.equal(floatPane(s, 'roll').panes.roll.visible, true);
  assert.equal(dockPane(s, 'roll', 'left').panes.roll.visible, true);
});

test('moving and resizing a window is clamped to the workspace', () => {
  let s = movePane(createState(PANES), 'tree', { x: 5, y: -3, w: 0.5, h: 0.5 });
  assert.deepEqual(s.panes.tree.rect, { x: 0.5, y: 0, w: 0.5, h: 0.5 });
  s = movePane(s, 'tree', { w: 0.0001, h: 9 });
  assert.ok(s.panes.tree.rect.w >= 0.1 && s.panes.tree.rect.h <= 1);
  assert.equal(movePane(s, 'tree', { x: Number.NaN }).panes.tree.rect.x, s.panes.tree.rect.x);
});

test('columns: sizes clamp, columns collapse, the workspace never does, tabs switch', () => {
  let s = createState(PANES);
  s = setDockSize(s, 'left', 0.9);
  assert.equal(s.docks.left.size, DOCK_SIZE.left.max);
  s = setDockSize(s, 'left', 0);
  assert.equal(s.docks.left.size, DOCK_SIZE.left.min);
  assert.equal(setDockSize(s, 'center', 0.5), s);
  assert.equal(setCollapsed(s, 'center', true), s);
  s = setCollapsed(s, 'right');
  assert.equal(s.docks.right.collapsed, true);
  s = setCollapsed(s, 'right');
  assert.equal(s.docks.right.collapsed, false);
  s = setActive(s, 'right', 'properties');
  assert.equal(computeView(s, PANES).docks.right.active, 'properties');
  assert.equal(setActive(s, 'left', 'properties'), s, 'a pane is only a tab of its own dock');
});

// ---- serialize / restore ---------------------------------------------------------------------------------------------

test('serialize → JSON → restore gives back the same layout', () => {
  let s = createState(PANES);
  s = setLayout(s, 'floating');
  s = hidePane(s, 'problems');
  s = showPane(s, 'roll');
  s = movePane(s, 'tree', { x: 0.4, y: 0.3, w: 0.33, h: 0.44 });
  s = raisePane(s, 'preview');
  s = dockPane(s, 'properties', 'left');
  s = setDockSize(s, 'left', 0.31);
  s = setCollapsed(s, 'bottom', true);
  s = setFocusSplit(s, 0.45);

  const text = JSON.stringify(serialize(s));
  const back = restore(text, PANES);
  assert.deepEqual(serialize(back), JSON.parse(text));
  const drawn = (state) => { const v = computeView(state, PANES); return { ...v, floats: v.floats.map(({ id, rect }) => ({ id, rect })) }; };
  assert.deepEqual(drawn(back), drawn(s), 'same panes, docks, sizes, windows and stacking order');
  assert.deepEqual(restore(JSON.parse(text), PANES), back, 'an object restores like its JSON text');
});

test('serialize renumbers window stacking so it never grows', () => {
  let s = setLayout(createState(PANES), 'floating');
  for (let i = 0; i < 50; i++) s = raisePane(s, i % 2 ? 'tree' : 'preview');
  const zs = Object.values(serialize(s).panes).map((p) => p.z).sort((a, b) => a - b);
  assert.deepEqual(zs, [1, 2, 3, 4, 5, 6]);
  assert.equal(computeView(restore(serialize(s), PANES), PANES).floats.at(-1).id, 'tree');
});

test('restore survives rubbish: bad JSON, wrong version, wrong types, out-of-range numbers', () => {
  const fresh = createState(PANES);
  for (const bad of [null, undefined, '', '{nope', 42, [], { version: 99, layout: 'phone' }, { layout: 'phone' }]) {
    assert.deepEqual(restore(bad, PANES), fresh, `bad input ${JSON.stringify(bad)}`);
  }
  const s = restore({
    version: STATE_VERSION, layout: 'sideways',
    panes: {
      tree: { visible: 'yes', dock: 'ceiling', floating: 1, rect: { x: 'a', y: 99, w: -4, h: 0.5 }, z: 'top' },
      editor: 'nope',
      __proto__: { visible: false },
    },
    docks: { left: { size: 400, collapsed: 'no', active: 'editor' }, right: { active: 'properties' }, bottom: null },
    focus: { primary: 'ghost', secondary: 'preview', split: -1 },
    phone: { active: 7 },
  }, PANES);
  assert.equal(s.layout, DEFAULT_LAYOUT);
  assert.equal(s.panes.tree.visible, true);
  assert.equal(s.panes.tree.dock, 'left');
  assert.equal(s.panes.tree.floating, true);
  assert.ok(s.panes.tree.rect.y + s.panes.tree.rect.h <= 1.0001 && s.panes.tree.rect.w >= 0.1);
  assert.deepEqual(s.panes.editor, { ...fresh.panes.editor, z: s.panes.editor.z });
  assert.equal(s.docks.left.size, DOCK_SIZE.left.max);
  assert.equal(s.docks.left.collapsed, false);
  assert.equal(s.docks.left.active, null, 'the front tab must be a pane of that dock');
  assert.equal(s.docks.right.active, 'properties');
  assert.deepEqual(s.focus, { primary: null, secondary: 'preview', split: FOCUS_SPLIT.min });
  assert.equal(s.phone.active, null);
  assert.equal(Object.getPrototypeOf(s.panes), Object.prototype);
  assert.doesNotThrow(() => computeView(s, PANES));
});

test('restore reconciles with the panes registered now: new panes get defaults, missing ones are kept for later', () => {
  const saved = serialize(hidePane(createState(PANES.slice(0, 3)), 'tree'));
  const more = [...PANES.slice(1, 3), { id: 'ai', title: 'AI', defaultDock: 'bottom' }];
  const s = restore(saved, more);
  assert.equal(s.panes.ai.dock, 'bottom');
  assert.equal(s.panes.ai.visible, true);
  assert.equal(s.panes.tree.visible, false, 'a pane whose plugin is off keeps its saved state');
  const v = computeView(s, more);
  assert.ok(!v.visible.includes('tree') && !v.hidden.includes('tree'), 'but is not drawn or listed');
  assert.equal(computeView(s, PANES.slice(0, 3)).hidden[0], 'tree', 'and comes back as it was left');

  const late = reconcile(s, [...more, { id: 'snapshots', defaultDock: 'left' }]);
  assert.equal(late.panes.snapshots.dock, 'left');
  assert.equal(reconcile(late, more), late);
});

test('reset puts everything back and keeps the picked layout', () => {
  let s = setLayout(createState(PANES), 'floating');
  s = dockPane(hidePane(setDockSize(s, 'left', 0.4), 'editor'), 'tree', 'right');
  const r = resetState(s, PANES);
  assert.deepEqual(r, createState(PANES, { layout: 'floating' }));
  assert.equal(resetState(s, PANES, { keepLayout: false }).layout, DEFAULT_LAYOUT);
});

// ---- persistence -----------------------------------------------------------------------------------------------------

test('store: saved per user, in settings and in local storage', () => {
  const storage = memoryStorage();
  const ann = fakeHost({ user: { id: 'ann' } });
  const bob = fakeHost({ user: { id: 'bob' }, settings: ann.settingsStore });
  const a = createLayoutStore(ann, { storage });
  const b = createLayoutStore(bob, { storage });
  assert.notEqual(a.key, b.key);
  a.save({ version: 1, layout: 'focus' });
  assert.equal(b.load(), null, "one user's layout is never another's");
  assert.deepEqual(a.load(), { version: 1, layout: 'focus' });
  assert.equal(storage.data.size, 1);
  assert.deepEqual(createLayoutStore({}, { storage, userId: 'ann' }).load(), { version: 1, layout: 'focus' }, 'local copy works without host settings');
  a.clear();
  assert.equal(a.load(), null);
  assert.equal(storage.data.size, 0);
});

test('store: user id comes from the host, falls back to "default", and failures are swallowed', () => {
  assert.equal(userIdOf({ user: { id: 'u/1' } }), 'u_1');
  assert.equal(userIdOf({ session: { user: { id: 7 } } }), '7');
  assert.equal(userIdOf({}), 'default');
  assert.equal(userIdOf(undefined), 'default');
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); }, removeItem() { throw new Error('denied'); } };
  const store = createLayoutStore({ settings: { get() { throw new Error('down'); }, set() { throw new Error('down'); } } }, { storage: broken });
  assert.equal(store.load(), null);
  assert.doesNotThrow(() => { store.save({ a: 1 }); store.clear(); });
});

test('store: asynchronous host settings are awaited by loadAsync', async () => {
  const saved = { version: 1, layout: 'phone' };
  const store = createLayoutStore({ settings: { get: async () => saved, set: async () => {} } }, { storage: null });
  assert.equal(store.load(), null);
  assert.deepEqual(await store.loadAsync(), saved);
});

// ---- controller: actions, menus, persistence wiring --------------------------------------------------------------------

test('controller registers layout.set, pane.show, pane.hide, pane.float, pane.dock and layout.reset', () => {
  const host = fakeHost();
  const c = createLayoutController(host, { storage: memoryStorage(), saveDelay: 0 });
  for (const id of ['layout.set', 'layout.reset', 'pane.show', 'pane.hide', 'pane.toggle', 'pane.float', 'pane.dock']) {
    const def = host.actionsById.get(id);
    assert.ok(def, id);
    assert.equal(typeof def.run, 'function');
    assert.ok(typeof def.title === 'string' && Array.isArray(def.voice) && def.voice.length > 0);
  }
  const run = (id, params) => host.actionsById.get(id).run(params);

  run('layout.set', { layout: 'focus' });
  assert.equal(c.getView().layout, 'focus');
  run('pane.hide', { pane: 'preview' });
  assert.ok(c.getView().hidden.includes('preview'));
  run('pane.show', { pane: 'Phone preview' });
  assert.ok(c.getView().visible.includes('preview'), 'panes can be named by title');
  run('pane.float', { params: { pane: 'tree' } });
  assert.equal(c.getView().layout, 'floating');
  assert.ok(c.getView().floats.some((f) => f.id === 'tree'));
  assert.deepEqual(run('pane.dock', { pane: 'tree', dock: 'bottom' }), { pane: 'tree', floating: false, dock: 'bottom' });
  assert.deepEqual(c.getView().docks.bottom.panes, ['tree']);
  run('layout.reset');
  assert.deepEqual(c.getState(), createState(PANES, { layout: 'floating' }));

  assert.throws(() => run('layout.set', { layout: 'spiral' }), /Unknown layout/);
  assert.throws(() => run('pane.show', { pane: 'ghost' }), /No pane called "ghost"/);
  assert.throws(() => run('pane.show', {}), /Say which pane/);
  assert.throws(() => run('pane.dock', { pane: 'tree', dock: 'ceiling' }), /Unknown dock/);
  c.destroy();
});

test('controller saves every change for the user and restores it on the next start', () => {
  const storage = memoryStorage();
  const host = fakeHost({ user: { id: 'ann' } });
  const first = createLayoutController(host, { storage, saveDelay: 0 });
  first.setLayout('floating');
  first.hide('problems');
  first.dock('preview', 'left');
  first.resizeDock('left', 0.33);
  const view = first.getView();
  first.destroy();

  const again = createLayoutController(fakeHost({ user: { id: 'ann' }, settings: host.settingsStore }), { storage, saveDelay: 0 });
  assert.deepEqual(again.getView(), view);
  again.destroy();

  const other = createLayoutController(fakeHost({ user: { id: 'bob' }, settings: host.settingsStore }), { storage, saveDelay: 0 });
  assert.equal(other.getView().layout, DEFAULT_LAYOUT, 'another user starts from defaults');
  other.destroy();

  const local = createLayoutController(fakeHost({ user: { id: 'ann' } }), { storage, saveDelay: 0 });
  assert.deepEqual(local.getView(), view, 'the browser copy restores when settings are empty');
  local.reset();
  assert.deepEqual(local.getState(), createState(PANES, { layout: 'floating' }));
  local.destroy();
});

test('controller: a debounced save is flushed on destroy', () => {
  const storage = memoryStorage();
  const c = createLayoutController(fakeHost(), { storage, saveDelay: 60000 });
  c.setLayout('phone');
  assert.equal(storage.data.size, 0);
  c.destroy();
  assert.equal(JSON.parse([...storage.data.values()][0]).layout, 'phone');
});

test('controller: a saved layout that arrives late is applied unless the user already changed something', async () => {
  const saved = serialize(setLayout(createState(PANES), 'focus'));
  const asyncHost = () => ({ ...fakeHost(), settings: { get: async () => saved, set: async () => {} } });
  const a = createLayoutController(asyncHost(), { storage: null, saveDelay: 0 });
  assert.equal(a.getView().layout, DEFAULT_LAYOUT);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(a.getView().layout, 'focus');
  a.destroy();

  const b = createLayoutController(asyncHost(), { storage: null, saveDelay: 0 });
  b.setLayout('phone');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(b.getView().layout, 'phone');
  b.destroy();
});

test('controller: panes added after start appear, on hosts with and without a pane list', async () => {
  for (const listable of [true, false]) {
    const host = fakeHost({ panes: listable ? PANES.slice(0, 2) : [], listable });
    const c = createLayoutController(host, { storage: memoryStorage(), saveDelay: 0 });
    let draws = 0;
    c.subscribe(() => { draws += 1; });
    host.panes.add('ai', { title: 'AI', defaultDock: 'bottom', render() {} });
    await Promise.resolve();
    assert.ok(c.getView().visible.includes('ai'), `listable=${listable}`);
    assert.deepEqual(c.getView().docks.bottom.panes, ['ai']);
    assert.ok(draws >= 1);
    assert.ok(host.menuItems.some((m) => m.menuId === 'context' && m.item.id === 'layout.pane.ai'));
    c.destroy();
    const before = c.getView().visible.length;
    host.panes.add('late', { title: 'Late', defaultDock: 'left' });
    await Promise.resolve();
    assert.equal(c.getView().visible.length, before, 'a destroyed controller no longer follows the host');
  }
});

test('controller: menus get a live show/hide entry per pane, the layouts and reset', () => {
  const host = fakeHost();
  const c = createLayoutController(host, { storage: memoryStorage(), saveDelay: 0 });
  const context = host.menuItems.filter((m) => m.menuId === 'context').map((m) => m.item);
  for (const p of PANES) assert.ok(context.some((i) => i.id === `layout.pane.${p.id}`), p.id);
  for (const l of LAYOUT_IDS) assert.ok(context.some((i) => i.id === `layout.set.${l}`), l);
  assert.ok(context.some((i) => i.id === 'layout.reset'));
  assert.ok(host.menuItems.some((m) => m.menuId === 'app' && m.item.id === 'layout.set.floating'));

  const tree = context.find((i) => i.id === 'layout.pane.tree');
  assert.equal(tree.checked, true);
  tree.run();
  assert.equal(tree.checked, false, 'the tick follows the state');
  assert.deepEqual([tree.action, tree.params], ['pane.toggle', { pane: 'tree' }]);
  const focus = context.find((i) => i.id === 'layout.set.focus');
  focus.run();
  assert.equal(focus.checked, true);
  c.refresh();
  assert.equal(host.menuItems.filter((m) => m.item.id === 'layout.pane.tree').length, 1, 'entries are contributed once');
  c.destroy();
});

test('controller: a phone-width screen forces the phone layout without changing the saved pick', () => {
  const storage = memoryStorage();
  const host = fakeHost();
  const c = createLayoutController(host, { storage, saveDelay: 0 });
  c.setLayout('floating');
  c.force('phone');
  assert.equal(c.getView().layout, 'phone');
  assert.equal(c.getState().layout, 'floating');
  assert.equal(c.serialize().layout, 'floating');
  c.force(null);
  assert.equal(c.getView().layout, 'floating');
  assert.ok(host.emitted.some((e) => e.name === 'layout:changed' && e.payload.layout === 'phone'));
  c.destroy();
});

test('controller works on a bare host and with persistence off', () => {
  const c = createLayoutController({}, { persist: false });
  assert.deepEqual(c.getView().visible, []);
  assert.throws(() => c.show('tree'), /none registered/);
  c.setLayout('phone');
  assert.equal(c.getView().active, null);
  c.destroy();
  assert.deepEqual(readPanes({ panes: new Map([['a', { title: 'A' }]]) }).map((p) => p.id), ['a']);
  assert.deepEqual(readPanes({ panes: { all: () => ({ b: { title: 'B' } }) } }).map((p) => p.id), ['b']);
  assert.deepEqual(readPanes({ panes: { items: [{ id: 'c' }] } }).map((p) => p.id), ['c']);
});

// ---- the pane context menu -------------------------------------------------------------------------------------------

test('context menu lists every pane with a live tick, the layouts and reset; target entries follow the layout', () => {
  const c = createLayoutController(fakeHost(), { storage: memoryStorage(), saveDelay: 0 });
  let items = paneMenuItems(c, null);
  const checks = items.filter((i) => i.kind === 'check');
  assert.deepEqual(checks.map((i) => i.pane.id), PANES.map((p) => p.id), 'every pane type is listed, shown or not');
  assert.deepEqual(checks.map((i) => i.checked), [true, true, true, true, true, false]);
  assert.deepEqual(items.filter((i) => i.kind === 'radio').map((i) => [i.id, i.checked]), [['layout.floating', false], ['layout.columns', true], ['layout.focus', false], ['layout.phone', false]]);

  checks.find((i) => i.pane.id === 'roll').run();
  checks.find((i) => i.pane.id === 'tree').run();
  items = paneMenuItems(c, 'preview');
  assert.deepEqual(items.filter((i) => i.kind === 'check').map((i) => i.checked), [false, true, true, true, true, true]);
  assert.deepEqual(items.filter((i) => i.kind === 'item').map((i) => i.id), ['float', 'dock.left', 'dock.center', 'dock.bottom', 'hide', 'reset']);

  items.find((i) => i.id === 'float').run();
  items = paneMenuItems(c, 'preview');
  assert.deepEqual(items.filter((i) => i.kind === 'item').map((i) => i.id), ['dock.left', 'dock.center', 'dock.right', 'dock.bottom', 'hide', 'reset'], 'a window can dock anywhere');
  items.find((i) => i.id === 'hide').run();
  assert.ok(c.getView().hidden.includes('preview'));
  items.find((i) => i.id === 'reset').run();
  assert.deepEqual(c.getView().hidden, ['roll']);
  items.find((i) => i.id === 'layout.phone').run();
  assert.ok(!paneMenuItems(c, 'tree').some((i) => i.id === 'float' || String(i.id).startsWith('dock.')), 'no docking on a phone');
  c.destroy();
});
