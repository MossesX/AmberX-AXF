/**
 * Tweaks clean up after they land, and are never lost (amberx-edit@1 `settle`, amberx-edit-landing@1 `landedLive`).
 *
 *   npx -y tsx deploy/sandbox-tweaks-survive.test.mjs
 *
 * The sandbox is played the way it runs: one database that is kept (the sandbox's own, `amberx_sandbox`; a reset
 * never drops it) and a Dev Console started again for every build it is rebuilt to show, each with the landed tweak
 * assets its image ships. The real edit mode, the real selection matrix and the host's own rule for "live" are used.
 *
 * Fails when:
 *   - a tweak not sent yet is gone, changed or no longer on screen after the sandbox is rebuilt to show another build
 *     (the landing's own branch still in CI, a build that predates the landing, main after it merged)
 *   - the sandbox drops its own copy of landed tweaks before they are live (merged), or keeps it once they are
 *   - the change log loses a row, or the matrix no longer offers the tweak not sent yet
 *   - a piece a landing hid and that went live cannot be shown again from edit mode, or showing it is not saved
 *   - the sandbox's reset could drop or empty its database
 */
import { APP_FRAME, createAppRegistry } from '../framework/core/amberx-apps';
import { AMBERX_DB_SCHEMA, AMBERX_SQL, DB_FRAME, createAmberxDb } from '../framework/core/amberx-db';
import { standInWalls } from '../framework/core/amberx-db-standin';
import { windowAddress } from '../framework/core/amberx-desktop';
import { EDIT_COMMANDS, EDIT_DOC, createAppEdit, pieceIds } from '../framework/core/amberx-edit';
import { LAND_COMMANDS, LAND_TABLE, createEditLand, landAssets, landedLive } from '../framework/core/amberx-edit-land';
import { appSettingsOwner, createAppSettings } from '../framework/core/amberx-settings';
import { createAmberxShell } from '../framework/core/amberx-shell';

async function main() {
  let failed = 0;
  let passed = 0;
  const check = (name, ok, detail = '') => { if (ok) { passed++; return; } failed++; console.error(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /* ---------------------------------------------------------------- the sandbox's database: kept across rebuilds */

  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sorted(v[key])])) : v);
  const settings = new Map();
  const docs = new Map();
  const rows = new Map();
  const names = new Map(Object.entries(AMBERX_SQL).map(([k, v]) => [v, k]));
  const k = (...parts) => parts.map(String).join('\u0000');
  const of = (m, owner) => [...m.keys()].filter((x) => x.split('\u0000')[0] === owner).sort();
  const sql = standInWalls({
    async query(text, params = []) {
      if (AMBERX_DB_SCHEMA.includes(text)) return { rows: [] };
      const name = names.get(text);
      if (!name) throw new Error(`not a statement of ${DB_FRAME}: ${text}`);
      const [owner = '', a = '', b = ''] = params;
      switch (name) {
        case 'settingsAll': return { rows: of(settings, owner).map((x) => ({ key: x.split('\u0000')[1], value: settings.get(x) })) };
        case 'settingsReplace': { for (const x of of(settings, owner)) settings.delete(x); for (const [key, v] of Object.entries(JSON.parse(a))) settings.set(k(owner, key), v); return { rows: [] }; }
        case 'settingsClear': for (const x of of(settings, owner)) settings.delete(x); return { rows: [] };
        case 'docGet': return { rows: docs.has(k(owner, a)) ? [{ data: docs.get(k(owner, a)) }] : [] };
        case 'docPut': docs.set(k(owner, a), JSON.parse(b)); return { rows: [] };
        case 'docDelete': docs.delete(k(owner, a)); return { rows: [] };
        case 'docNames': return { rows: of(docs, owner).map((x) => ({ name: x.split('\u0000')[1] })) };
        case 'rowGet': return { rows: rows.has(k(owner, a, b)) ? [{ data: rows.get(k(owner, a, b)) }] : [] };
        // like jsonb, it keeps no key order
        case 'rowPut': rows.set(k(owner, a, b), sorted(JSON.parse(params[3]))); return { rows: [] };
        case 'rowDelete': rows.delete(k(owner, a, b)); return { rows: [] };
        case 'rowsOf': return { rows: of(rows, owner).map((x) => ({ tbl: x.split('\u0000')[1], id: x.split('\u0000')[2] })) };
        default: throw new Error(`a rebuild has no business sending ${name}`);
      }
    },
  });
  const OWNER = appSettingsOwner('todo');
  const saved = () => docs.get(k(OWNER, EDIT_DOC))?.assets ?? [];
  const logRows = () => [...rows.keys()].filter((x) => x.startsWith(`${OWNER}\u0000changes\u0000`)).sort();
  const landingRow = (id) => rows.get(k(OWNER, LAND_TABLE, id));
  /** what the VPS's landing tick writes back */
  const mark = (id, patch) => rows.set(k(OWNER, LAND_TABLE, id), sorted({ ...landingRow(id), ...patch }));

  /* ---------------------------------------------------------------- one Dev Console start: the host's wiring */

  const NAV = [
    { plugin: 'todo-list', app: 'todo', label: 'Lists', command: 'todo-list.open', address: `${windowAddress('todo')}/button:nav-lists` },
    { plugin: 'todo-list', app: 'todo', label: 'Archive', group: 'Tools', command: 'todo-list.archive', address: `${windowAddress('todo')}/button:nav-archive` },
    { plugin: 'todo-tags', app: 'todo', label: 'Export', group: 'Share', command: 'todo-tags.export', address: `${windowAddress('todo')}/button:nav-export` },
  ];
  const loaderFor = (shell) => {
    const loaded = new Set();
    const specs = { 'todo-list': [{ id: 'open', label: 'Show the lists' }, { id: 'archive', label: 'Show the archive', group: 'Tools' }], 'todo-tags': [{ id: 'export', label: 'Export everything', group: 'Share' }] };
    return {
      frame: 'amberx-plugin-loader@1', scan: async () => [],
      load: async (folder) => { const r = shell.install({ id: folder, label: folder, kind: 'plugin', app: 'todo', commands: (specs[folder] ?? []).map((c) => ({ ...c, run: () => ({}) })) }); if (r.ok) loaded.add(folder); return r; },
      unload: async (id) => { loaded.delete(id); return shell.uninstall(id); },
      uninstall: async (id) => { loaded.delete(id); return shell.uninstall(id); },
      plugins: () => [...loaded].map((id) => ({ id, folder: id, label: id, version: '1.0.0', app: 'todo' })),
      nav: (app) => NAV.filter((n) => loaded.has(n.plugin) && (app === undefined || n.app === app)),
      leftovers: async (id) => ({ id, clean: true, loaded: false, installed: false, commands: [], nav: false, data: null }),
      idle: async () => {}, dispose: () => {},
    };
  };
  const TODO = { $axf: APP_FRAME, id: 'todo', name: 'To Do', plugins: ['todo-list', 'todo-tags'] };
  let tick = Date.UTC(2026, 11, 25, 9, 0, 0);
  const now = () => new Date((tick += 1000));
  const consoles = [];

  /** The sandbox rebuilt to show a build whose image ships these landed tweak assets; the database is the same one. */
  async function rebuild(image) {
    for (const c of consoles.splice(0)) { c.land.dispose(); c.edit.dispose(); }
    const shell = createAmberxShell({ db: createAmberxDb({ sql }) });
    const registry = createAppRegistry({ shell, catalog: [TODO], loader: loaderFor(shell) });
    // as apps/devconsole/server/main.ts wires it: live = a merged landing of this console's is what the image ships
    let landings = null;
    const edit = createAppEdit({ shell, apps: registry, settings: createAppSettings({ shell }), now, landed: () => image, live: async (id) => !!landings && !!landedLive(edit.landed(id), await landings(id)) });
    const land = createEditLand({ shell, edit, dir: 'apps/devconsole/assets', host: () => 'sandbox.amberxai.com', now });
    landings = (id) => land.landings(id);
    await registry.restore();
    if (!registry.apps().some((a) => a.id === 'todo')) await registry.install(TODO);
    const settled = await edit.settle('todo');
    await shell.run('amberx.open', { app: 'todo' });
    const c = { shell, edit, land, settled, run: (id, args = {}) => shell.run(`amberx.${id}`, { app: 'todo', ...args }), view: async () => edit.view('todo') };
    consoles.push(c);
    return c;
  }
  const looks = (v) => ({
    share: v.menu.menus.some((m) => m.id === 'share'),
    tools: v.nav.sections.find((s) => s.id === 'tools')?.label,
    nav: v.layout.nav,
  });

  /* ---------------------------------------------------------------- tweaks made in the sandbox, two of them sent */

  let c = await rebuild([]);
  await c.run(EDIT_COMMANDS.on);
  check('a menu is hidden', (await c.run(EDIT_COMMANDS.hide, { piece: pieceIds.menu('share') })).ok);
  check('a section is renamed', (await c.run(EDIT_COMMANDS.rename, { piece: pieceIds.navSection('tools'), label: 'Utilities' })).ok);
  check('the navigation is moved (this one is not sent)', (await c.run(EDIT_COMMANDS.nav, { side: 'right' })).ok);
  const tweaks = await c.edit.changes('todo');
  const [unsent, renamed, hidden] = tweaks;
  check('three tweaks are logged', tweaks.length === 3 && unsent.change === 'nav' && renamed.change === 'rename' && hidden.change === 'hide', JSON.stringify(tweaks.map((t) => t.change)));
  const mine = JSON.stringify(saved());
  const rowsBefore = logRows();
  const tweaked = { share: false, tools: 'Utilities', nav: 'right' };
  check('all three are on screen', same(looks(await c.view()), tweaked), JSON.stringify(looks(await c.view())));

  for (const t of [hidden, renamed]) await c.run(LAND_COMMANDS.check, { change: t.id });
  const asked = await c.run(LAND_COMMANDS.land);
  check('the two checked tweaks are asked to land', asked.ok && asked.landing.changes.length === 2, JSON.stringify(asked).slice(0, 300));
  const L = landingRow(asked.landing.id);
  const shipped = landAssets(L.landed);
  check('the landing holds the hidden menu and the new name, not the navigation', shipped.some((a) => a.type === 'app-menu') && shipped.some((a) => a.type === 'nav-menu') && !shipped.some((a) => a.type === 'layout'));

  /* ---------------------------------------------------------------- rebuilt to show other builds before it is live */

  mark(L.id, { state: 'ci', pr: 901, branch: 'land/todo-x' });
  c = await rebuild(shipped);
  check('shown on the landing\'s own branch (still in CI): nothing is dropped', c.settled.live === false && !c.settled.dropped && JSON.stringify(saved()) === mine);
  check('and every tweak is on screen', same(looks(await c.view()), tweaked));

  c = await rebuild([]);
  check('shown on a build that predates the landing: nothing is dropped', c.settled.live === false && !c.settled.dropped && JSON.stringify(saved()) === mine);
  check('and every tweak is still on screen', same(looks(await c.view()), tweaked));

  /* ---------------------------------------------------------------- it merged: the sandbox drops its own copy by itself */

  mark(L.id, { state: 'merged', sha: 'a'.repeat(40) });
  c = await rebuild(shipped);
  const left = saved();
  check('once live, the sandbox drops its own copy of what landed by itself', c.settled.live === true && c.settled.dropped === true && left.length === 1 && left[0].type === 'layout' && left[0].data.nav === 'right', JSON.stringify(left));
  check('the screen reads the same: the landed tweaks come from the image, the one not sent from the sandbox', same(looks(await c.view()), tweaked), JSON.stringify(looks(await c.view())));
  check('the tweak not sent is still a change of the sandbox\'s', (await c.edit.edits('todo')).layout.nav === 'right' && (await c.view()).changed === true);
  check('the change log keeps every row', same(logRows(), rowsBefore));
  const matrix = (await c.run(LAND_COMMANDS.matrix)).matrix;
  const row = (id) => matrix.rows.find((r) => r.id === id);
  check('the matrix still offers the tweak not sent, and says the others are landed', row(unsent.id)?.landable === true && row(hidden.id)?.landable === false && row(renamed.id)?.landable === false, JSON.stringify(matrix.rows.map((r) => [r.summary, r.landable, r.state])));

  c = await rebuild(shipped);
  check('a second start settles nothing more (idempotent)', c.settled.live === true && c.settled.dropped === false && saved().length === 1);

  /* ---------------------------------------------------------------- what a landing hid can be shown again */

  await c.run(EDIT_COMMANDS.on);
  let v = await c.view();
  const share = v.pieces.find((p) => p.id === pieceIds.menu('share'));
  check('the menu the landing hid is still a piece, hidden', share?.hidden === true && !share.changed && share.actions.some((a) => a.id === 'show'), JSON.stringify(share));
  check('the edit bar offers to show it', v.bar.hidden.some((a) => a.label === 'Show Share menu' && a.command === `amberx.${EDIT_COMMANDS.show}`), JSON.stringify(v.bar.hidden.map((a) => a.label)));
  const shown = await c.run(EDIT_COMMANDS.show, { piece: pieceIds.menu('share') });
  v = await c.view();
  check('shown again from edit mode, it is on screen and saved as an edit', shown.ok && looks(v).share === true && saved().some((a) => a.type === 'app-menu' && a.data.menus.some((m) => m.id === 'share' && m.hidden === false)), JSON.stringify(saved()));
  c = await rebuild(shipped);
  check('showing it is kept across a rebuild (not taken for a copy of what landed)', looks(await c.view()).share === true && c.settled.dropped === false);
  await c.run(EDIT_COMMANDS.on);
  await c.run(EDIT_COMMANDS.hide, { piece: pieceIds.menu('share') });
  check('hidden again it is as it ships: no edit left for it', looks(await c.view()).share === false && !saved().some((a) => a.type === 'app-menu'));
  await c.run(EDIT_COMMANDS.show, { piece: pieceIds.menu('share') });
  await c.run(EDIT_COMMANDS.reset, { piece: pieceIds.menu('share') });
  check('put back, it is as it ships (hidden)', looks(await c.view()).share === false && !saved().some((a) => a.type === 'app-menu'));
  const order = (x) => x.menu.menus.map((m) => m.id).join(',');
  const before = (await c.view()).pieces.filter((p) => p.kind === 'menu').map((p) => p.id.slice(5));
  const after = before.indexOf('share') + 1;
  const mover = before[after];
  if (mover && before.indexOf('share') > 0) {
    await c.run(EDIT_COMMANDS.earlier, { piece: pieceIds.menu(mover) });
    const want = [...before.slice(0, before.indexOf('share') - 1), mover, before[before.indexOf('share') - 1], 'share', ...before.slice(after + 1)].filter((id) => id !== 'share').join(',');
    check('a move steps over the menu that ships hidden, like one hidden by an edit', order(await c.view()) === want, `${before.join(',')} → ${order(await c.view())}`);
  } else check('the hidden menu has neighbours on both sides to step over', false, before.join(','));

  /* ---------------------------------------------------------------- the reset keeps the database */

  const { readFileSync } = await import(['node', 'fs'].join(':'));
  const lines = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l));
  const wipes = [...lines('./install-sandbox.sh'), ...lines('./install-devconsole.sh')].filter((l) => /\b(DROP\s+(DATABASE|TABLE|SCHEMA|OWNED)|dropdb|TRUNCATE|DELETE\s+FROM\s+amberx_rows)\b/i.test(l));
  check('a sandbox reset never drops or empties its database', wipes.length === 0, wipes.join(' | '));

  for (const x of consoles) { x.land.dispose(); x.edit.dispose(); }
  console.log(`${failed ? 'FAILED' : 'ok'}: sandbox-tweaks-survive ${passed} passed, ${failed} failed`);
  if (failed) throw new Error(`${failed} check(s) failed`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exitCode = 1; });
