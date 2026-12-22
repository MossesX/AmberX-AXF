/**
 * Overlay settings in the real console (the built dist/, in a headless browser, the plugin's routes mocked):
 *
 *   node apps/console-web/plugins/phone-connect/overlay-settings.ui.test.mjs      (build the console first: npm run build)
 *   PLAYWRIGHT_DIR=<folder with node_modules/playwright> · PC_UI_SHOTS=<folder> keeps screenshots
 *
 * Desktop (mouse) and phone (touch), each: a short press on the overlay drops its menu down and does not open the
 * settings; holding it opens the Overlay settings dialog (and is not a tap) with its collapsible sections; every kind
 * of setting (choice, slider, switch, theme colour, a colour of his own) redraws the overlay at once and is saved by its
 * key; a preset saves under a name, a built-in one loads the whole look, the saved one loads back; Reset to default.
 * The Overlay menu screen reads the server's own answer (server/overlay_menu.py `menu` and `capabilities`): the Record
 * call note is the server's statement, read from overlay-menu/capabilities; "menu open" shows while the phone's
 * drop-down is down; a phone whose app has no overlay menu yet is said plainly and its buttons are off; a phone that has
 * not reported its menu yet shows "Not reported", never a made-up "Off".
 * The mocked server keeps the settings the way server/overlay_menu.py does (its own test covers the real one).
 * Skips, saying so, where the built console or Playwright is not there.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../..'); // apps/console-web
const ROOT = join(APP, '../..');
const OUT = process.env.PC_UI_SHOTS || '';
let playwright;
for (const base of [APP, ROOT, process.env.PLAYWRIGHT_DIR, '/tmp/sc-pw'].filter(Boolean)) { try { playwright = createRequire(join(base, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright || !existsSync(join(APP, 'dist/index.html'))) {
  console.log(`overlay settings ui: SKIPPED, ${playwright ? 'the console is not built (npm run build in apps/console-web)' : 'Playwright is not installed here (PLAYWRIGHT_DIR)'}`);
  process.exit(0);
}
const { chromium } = playwright;
const PORT = Number(process.env.PC_UI_PORT) || await new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

/** A cut of GET overlay-menu/look: a few settings of every kind in every group, three presets. The dialog draws from it. */
const base = {"ok": true, "$axf": "overlay-look@1", "prefix": "phoneConnect.overlay", "catalog": {"phoneConnect.overlay.look.shape": {"type": "enum", "label": "Shape", "values": ["bubble", "bar", "pill"], "default": "bubble", "level": "simple", "hint": "A round bubble, a bar along an edge, or a pill.", "path": "look.shape", "group": "look", "key": "phoneConnect.overlay.look.shape"}, "phoneConnect.overlay.look.size": {"type": "enum", "label": "Size", "values": ["small", "medium", "large", "huge"], "default": "medium", "level": "simple", "hint": "", "path": "look.size", "group": "look", "key": "phoneConnect.overlay.look.size"}, "phoneConnect.overlay.look.background": {"type": "enum", "label": "Background style", "values": ["solid", "glass", "gradient", "outline"], "default": "solid", "level": "simple", "hint": "", "path": "look.background", "group": "look", "key": "phoneConnect.overlay.look.background"}, "phoneConnect.overlay.look.opacity": {"type": "number", "label": "Opacity", "min": 20, "max": 100, "step": 5, "default": 90, "unit": "%", "level": "simple", "hint": "", "path": "look.opacity", "group": "look", "key": "phoneConnect.overlay.look.opacity"}, "phoneConnect.overlay.look.icon": {"type": "enum", "label": "Icon", "values": ["smartphone", "bell", "mic", "eye", "play", "layers", "list", "star", "zap", "circle"], "default": "smartphone", "level": "simple", "hint": "", "path": "look.icon", "group": "look", "key": "phoneConnect.overlay.look.icon"}, "phoneConnect.overlay.look.showLabel": {"type": "boolean", "label": "Show a label next to the icon", "default": false, "level": "simple", "hint": "On a bar or a pill.", "path": "look.showLabel", "group": "look", "key": "phoneConnect.overlay.look.showLabel"}, "phoneConnect.overlay.colors.background": {"type": "color", "label": "Overlay background", "tokens": ["bg", "surface", "text", "muted", "border", "accent", "accent-soft", "accent-text", "success", "warning", "danger", "info"], "default": "accent", "level": "simple", "hint": "", "path": "colors.background", "group": "colors", "key": "phoneConnect.overlay.colors.background"}, "phoneConnect.overlay.colors.badge": {"type": "color", "label": "Badge", "tokens": ["bg", "surface", "text", "muted", "border", "accent", "accent-soft", "accent-text", "success", "warning", "danger", "info"], "default": "danger", "level": "simple", "hint": "", "path": "colors.badge", "group": "colors", "key": "phoneConnect.overlay.colors.badge"}, "phoneConnect.overlay.colors.icon": {"type": "color", "label": "Overlay icon and text", "tokens": ["bg", "surface", "text", "muted", "border", "accent", "accent-soft", "accent-text", "success", "warning", "danger", "info"], "default": "accent-text", "level": "simple", "hint": "", "path": "colors.icon", "group": "colors", "key": "phoneConnect.overlay.colors.icon"}, "phoneConnect.overlay.position.anchor": {"type": "enum", "label": "Where it sits", "values": ["top-left", "top", "top-right", "left", "right", "bottom-left", "bottom", "bottom-right"], "default": "right", "level": "simple", "hint": "", "path": "position.anchor", "group": "position", "key": "phoneConnect.overlay.position.anchor"}, "phoneConnect.overlay.position.menuSide": {"type": "enum", "label": "Side the drop-down opens", "values": ["auto", "below", "above", "left", "right"], "default": "auto", "level": "simple", "hint": "", "path": "position.menuSide", "group": "position", "key": "phoneConnect.overlay.position.menuSide"}, "phoneConnect.overlay.animations.enabled": {"type": "boolean", "label": "Animations", "default": true, "level": "simple", "hint": "Off: everything appears at once.", "path": "animations.enabled", "group": "animations", "key": "phoneConnect.overlay.animations.enabled"}, "phoneConnect.overlay.animations.open": {"type": "enum", "label": "Opening", "values": ["slide", "fade", "scale", "bounce", "none"], "default": "slide", "level": "simple", "hint": "", "path": "animations.open", "group": "animations", "key": "phoneConnect.overlay.animations.open"}, "phoneConnect.overlay.animations.speed": {"type": "enum", "label": "Speed", "values": ["slow", "normal", "fast"], "default": "normal", "level": "simple", "hint": "", "path": "animations.speed", "group": "animations", "key": "phoneConnect.overlay.animations.speed"}, "phoneConnect.overlay.animations.badgePulse": {"type": "boolean", "label": "Pulse the badge on a new notification", "default": true, "level": "simple", "hint": "", "path": "animations.badgePulse", "group": "animations", "key": "phoneConnect.overlay.animations.badgePulse"}, "phoneConnect.overlay.behavior.startAs": {"type": "enum", "label": "Starts", "values": ["collapsed", "expanded"], "default": "collapsed", "level": "simple", "hint": "", "path": "behavior.startAs", "group": "behavior", "key": "phoneConnect.overlay.behavior.startAs"}, "phoneConnect.overlay.behavior.showNotifications": {"type": "boolean", "label": "Notifications row in the drop-down", "default": true, "level": "simple", "hint": "", "path": "behavior.showNotifications", "group": "behavior", "key": "phoneConnect.overlay.behavior.showNotifications"}, "phoneConnect.overlay.behavior.recordingDot": {"type": "boolean", "label": "Show the recording dot", "default": true, "level": "simple", "hint": "", "path": "behavior.recordingDot", "group": "behavior", "key": "phoneConnect.overlay.behavior.recordingDot"}, "phoneConnect.overlay.behavior.longPressMs": {"type": "number", "label": "Hold for", "min": 300, "max": 1500, "step": 50, "default": 500, "unit": " ms", "level": "simple", "hint": "", "path": "behavior.longPressMs", "group": "behavior", "key": "phoneConnect.overlay.behavior.longPressMs"}, "phoneConnect.overlay.behavior.longPressAction": {"type": "enum", "label": "A long press", "values": ["settings", "menu", "mute-mic", "none"], "default": "settings", "level": "simple", "hint": "settings = this dialog.", "path": "behavior.longPressAction", "group": "behavior", "key": "phoneConnect.overlay.behavior.longPressAction"}}, "groups": [{"id": "look", "label": "Look", "icon": "eye"}, {"id": "colors", "label": "Colors", "icon": "palette"}, {"id": "position", "label": "Position", "icon": "move"}, {"id": "animations", "label": "Animations", "icon": "zap"}, {"id": "behavior", "label": "Behavior", "icon": "sliders"}], "presets": [{"id": "default", "label": "Default", "scope": "all", "values": {}, "savedAt": "", "builtin": true}, {"id": "edge-bar", "label": "Edge bar", "scope": "all", "values": {"look.shape": "bar", "look.size": "small", "position.anchor": "top", "position.menuSide": "below"}, "savedAt": "", "builtin": true}, {"id": "colors-mono", "label": "Mono", "scope": "colors", "values": {"colors.background": "surface", "colors.icon": "text", "colors.badge": "text"}, "savedAt": "", "builtin": true}], "preset": ""};
const tool = (id, label, onLabel, icon, kind) => ({ id, kind, icon, label, name: label, onLabel, shown: true, state: 'off', since: '', file: '', reason: '', reasonLabel: '', enabled: true, commands: {}, excludes: [] });
const MENU = { ok: true, phone: { paired: true, online: true, presence: 'online', capable: true, name: 'samsung SM-S948U' }, online: true, reported: true, stale: false, open: false,
  items: [tool('mic-mute', 'Mute mic', 'Mic muted', 'mic', 'switch'), tool('call-record', 'Record call', 'Recording call', 'smartphone', 'recorder'),
    tool('bg-video', 'Background video', 'Recording video', 'eye', 'recorder'), tool('bg-audio', 'Background audio', 'Recording audio', 'play', 'recorder')] };
const SETTINGS = { ok: true, settings: { items: MENU.items.map((i) => ({ id: i.id, shown: true })) }, catalog: {}, callRecord: { modes: {} } };
const ME = { wall: false, hub: '', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] };
if (OUT) mkdirSync(OUT, { recursive: true });
const shot = (page, name) => (OUT ? page.screenshot({ path: join(OUT, name) }) : undefined);
const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: APP, stdio: 'ignore' });
process.on('exit', () => { try { server.kill('SIGTERM'); } catch { /* gone */ } });
const STATEMENT = 'Record call captures both sides with our own call-capture helper.';
const OWN = `#${'12ab9f'}`; // a colour of his own, as the picker gives it
let checks = 0; const yes = (c, m) => { assert.ok(c, m); checks++; }; const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
let browser;
try {
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch {} if (!up) await sleep(400); }
  assert.ok(up, 'preview up');
  browser = await chromium.launch();
  for (const [device, viewport, mobile] of [['desktop', { width: 1440, height: 1000 }, false], ['phone', { width: 412, height: 915 }, true]]) {
    // the mocked server: the look as one flat map, presets, reset (as server/overlay_menu.py answers)
    const defaults = Object.fromEntries(Object.values(base.catalog).map((d) => [d.key, d.default]));
    let flat = { ...defaults }; let preset = ''; const saved = {}; const puts = [];
    // what the phone link says, as server/overlay_menu.py `menu` answers it (no top-level `online`, no `state`)
    let link = { capable: true, reported: true, open: false }; const paths = [];
    const view = (more = {}) => ({ ...base, flat, preset, presets: [...base.presets, ...Object.values(saved)], ...more });
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('pageerror', e.message));
    await page.route('**/api/**', async (r) => {
      const u = new URL(r.request().url()); const m = r.request().method();
      const json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const P = '/api/plugins/phone-connect/'; const L = `${P}overlay-menu/look`;
      const body = () => { try { return r.request().postDataJSON() ?? {}; } catch { return {}; } };
      if (u.pathname === '/api/me') return json(ME);
      if (u.pathname.startsWith(P)) paths.push(u.pathname.slice(P.length));
      if (u.pathname === `${P}overlay-menu`) { const { online: _top, ...menu } = MENU; return json({ ...menu, phone: { ...MENU.phone, paired: true, online: true, presence: 'online', capable: link.capable, name: 'samsung SM-S948U' }, reported: link.reported, open: link.open, stateAt: link.reported ? '2026-12-22T15:00:00.000Z' : '', notifications: { count: 3, unseen: 2 } }); }
      if (u.pathname === `${P}overlay-menu/notifications`) return json({ ok: true, count: 0, unseen: 2, waiting: 0, items: [] });
      if (u.pathname === `${P}overlay-menu/settings`) return json(SETTINGS);
      if (u.pathname === `${P}overlay-menu/capabilities`) return json({ ok: true, callRecord: { statement: STATEMENT, mode: 'both-sides', records: 'Both sides.', cannot: 'The helper must be on.', modes: {}, never: [] } });
      if (u.pathname === `${P}capabilities`) return r.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"Not Found"}' }); // no such route on the server
      if (u.pathname === L && m === 'GET') return json(view());
      if (u.pathname === L && m === 'PUT') { const b = body(); puts.push(b); for (const [k, v] of Object.entries(b)) flat[`${base.prefix}.${k}`] = v; preset = ''; return json(view()); }
      if (u.pathname === `${L}/reset`) { const g = body().group; for (const d of Object.values(base.catalog)) if (!g || d.group === g) flat[d.key] = d.default; preset = g ? '' : 'default'; return json(view({ reset: g || 'all' })); }
      if (u.pathname === `${L}/presets` && m === 'POST') { const name = body().name; const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-'); saved[id] = { id, label: name, scope: 'all', builtin: false, values: Object.fromEntries(Object.values(base.catalog).map((d) => [d.path, flat[d.key]])) }; preset = id; return json(view({ saved: id })); }
      const ap = u.pathname.match(/\/look\/presets\/([^/]+)\/(apply|delete)$/);
      if (ap) {
        const p = view().presets.find((x) => x.id === ap[1]);
        if (ap[2] === 'delete') { delete saved[ap[1]]; if (preset === ap[1]) preset = ''; return json(view({ deleted: ap[1] })); }
        if (p.scope !== 'colors') flat = { ...defaults };
        for (const [k, v] of Object.entries(p.values)) flat[`${base.prefix}.${k}`] = v;
        preset = p.id; return json(view({ applied: p.id }));
      }
      if (m === 'GET' && u.pathname === '/api/events') return r.abort();
      return json({ ok: false, error: 'offline (test)' }, 503);
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => typeof window.axfConsoleControl === 'function', null, { timeout: 30000 });
    await page.evaluate(() => window.axfConsoleControl({ verb: 'open', address: 'view:phone-connect-overlay-menu' }));
    const bubble = page.locator('.axp-phone-connect-overlay__bubble');
    await bubble.waitFor({ timeout: 15000 });
    const dialog = page.locator('.fx-dialog[aria-label="Overlay settings"]');
    const attr = (n) => bubble.getAttribute(n);
    const cssVar = (n) => page.locator('.axp-phone-connect-overlay__stage').evaluate((el, name) => el.style.getPropertyValue(name), n);
    await shot(page, `overlay-preview-${device}.png`);

    // the screen reads the server's own answer
    const screen = page.locator('[data-axf-target="view:phone-connect-overlay-menu"]');
    const item = (id) => screen.locator(`[id="overlay.${id}.toggle"]`).first();
    const refresh = async () => { await page.evaluate(() => window.axfConsoleControl({ verb: 'open', address: 'view:phone-connect-overlay-menu' })); await screen.locator('[role="toolbar"] button[aria-label="Refresh"]').first().click(); if (mobile) await screen.locator('[role="toolbar"] button[aria-label="Refresh"]').first().click().catch(() => undefined); await sleep(700); };
    await page.waitForFunction((t) => document.querySelector('[data-axf-target="row:overlay/call-record-note"]')?.textContent?.includes(t), STATEMENT, { timeout: 8000 }).catch(() => undefined);
    yes((await screen.locator('[data-axf-target="row:overlay/call-record-note"]').textContent()).includes(STATEMENT), `${device}: the Record call note is the server's statement`);
    yes(paths.includes('overlay-menu/capabilities') && !paths.includes('capabilities'), `${device}: capabilities is read from overlay-menu/capabilities`);
    eq([await screen.locator('[data-axf-target="row:overlay/phone"]').textContent().then((t) => t.includes('menu open')), await item('mic').isDisabled(), await screen.locator('[data-axf-target="row:overlay/mic-mute"]').getAttribute('data-state')], [false, false, 'off'], `${device}: a phone with the menu: buttons on, states as reported`);
    link = { capable: true, reported: true, open: true }; await refresh();
    yes((await screen.locator('[data-axf-target="row:overlay/phone"]').textContent()).includes('menu open'), `${device}: "menu open" shows while the phone's drop-down is down`);
    link = { capable: true, reported: false, open: false }; await refresh();
    eq([await screen.locator('[data-axf-target="row:overlay/mic-mute"]').getAttribute('data-state'), await item('mic').isDisabled(), /has not reported its overlay menu yet/.test(await screen.textContent())], ['unknown', false, true], `${device}: nothing reported yet is said, never shown as Off`);
    link = { capable: false, reported: false, open: false }; await refresh();
    yes(/does not have the overlay menu yet/.test(await screen.textContent()) && /Update the Phone Connect app/.test(await screen.textContent()), `${device}: an older phone app is said plainly`);
    eq(await Promise.all(['mic', 'call-record', 'bg-video', 'bg-audio'].map((id) => item(id).isDisabled())), [true, true, true, true], `${device}: its item buttons are off`);
    yes(await screen.locator('[role="toolbar"] button[aria-label="Open phone menu"]').first().isDisabled(), `${device}: Open phone menu is off too`);
    await shot(page, `overlay-old-app-${device}.png`);
    link = { capable: true, reported: true, open: false }; await refresh();
    eq(await item('mic').isDisabled(), false, `${device}: back on a phone with the menu the buttons are on`);

    // a short press drops the menu down (and does not open the settings)
    eq(await page.locator('.axp-phone-connect-overlay__drop').count(), 0, `${device}: starts collapsed`);
    if (mobile) await bubble.tap(); else await bubble.click();
    eq(await page.locator('.axp-phone-connect-overlay__drop').count(), 1, `${device}: a short press drops the menu down`);
    eq(await dialog.count(), 0, `${device}: a short press does not open the settings`);
    const tools = await page.locator('.axp-phone-connect-overlay__toolname').allTextContents();
    eq(tools[0], 'Notifications', `${device}: Notifications is the first quick tool`);
    yes(tools.length === 5, `${device}: the five quick tools (${tools.join(', ')})`);
    await shot(page, `overlay-dropdown-${device}.png`);

    // a long press opens the Overlay settings dialog and is not a tap
    const box = await bubble.boundingBox(); const x = box.x + box.width / 2; const y = box.y + box.height / 2;
    if (mobile) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await sleep(250); eq(await dialog.count(), 0, `${device}: not yet at 250 ms`);
      await sleep(500); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await page.mouse.move(x, y); await page.mouse.down();
      await sleep(250); eq(await dialog.count(), 0, `${device}: not yet at 250 ms`);
      await sleep(500); await page.mouse.up();
    }
    await dialog.waitFor({ timeout: 3000 });
    yes(true, `${device}: holding the overlay opens Overlay settings`);
    eq(await page.locator('.axp-phone-connect-overlay__drop').count(), 1, `${device}: the hold was not a tap (the drop-down stayed as it was)`);
    const heads = await dialog.locator('.fx-card__head h3').allTextContents();
    eq(heads, ['Presets', 'Look', 'Colors', 'Position', 'Animations', 'Behavior'], `${device}: the collapsible sections`);
    await page.evaluate(() => window.AXF?.settings?.set?.('axf.settings.level', 'administrator'));
    for (let n = 0; n < 9 && await dialog.locator('.fx-card__toggle[aria-expanded="false"]').count(); n++) await dialog.locator('.fx-card__toggle[aria-expanded="false"]').first().click();
    await sleep(200);
    const rows = await dialog.locator('[data-axf-setting^="phoneConnect.overlay."]').count();
    yes(rows >= Object.keys(base.catalog).length, `${device}: every setting has its control and address (${rows})`);
    await shot(page, `overlay-settings-${device}.png`);

    // each kind of setting changes the overlay at once
    const row = (rel) => dialog.locator(`[data-axf-setting="phoneConnect.overlay.${rel}"]`);
    await row('look.shape').locator('select').selectOption('pill');
    eq(await attr('data-shape'), 'pill', `${device}: shape → the overlay is a pill at once`);
    await row('look.size').locator('select').selectOption('huge');
    eq(await attr('data-size'), 'huge', `${device}: size`);
    await row('look.background').locator('select').selectOption('glass');
    eq(await attr('data-background'), 'glass', `${device}: background style`);
    await row('colors.background').locator('select').selectOption('danger');
    eq(await cssVar('--axp-ov-bg'), 'var(--fx-danger)', `${device}: a colour is a theme token`);
    await row('look.opacity').locator('input[type=range]').fill('55');
    eq(await cssVar('--axp-ov-alpha'), '0.55', `${device}: opacity slider`);
    await row('position.anchor').locator('select').selectOption('bottom-left');
    eq(await page.locator('.axp-phone-connect-overlay__stage').getAttribute('data-anchor'), 'bottom-left', `${device}: position`);
    await row('animations.open').locator('select').selectOption('bounce');
    eq(await page.locator('.axp-phone-connect-overlay__drop').getAttribute('data-anim'), 'bounce', `${device}: open animation`);
    await row('behavior.showNotifications').locator('.fx-switch__track').first().click();
    eq((await page.locator('.axp-phone-connect-overlay__toolname').allTextContents())[0] !== 'Notifications', true, `${device}: a switch (Notifications row off)`);
    await row('colors.badge').locator('select').selectOption('custom');
    await row('colors.badge').locator('input.fx-field__input').fill(OWN);
    eq(await cssVar('--axp-ov-badge'), OWN, `${device}: a colour of his own`);
    await sleep(500);
    const sent = Object.assign({}, ...puts);
    eq(sent, { 'look.shape': 'pill', 'look.size': 'huge', 'look.background': 'glass', 'colors.background': 'danger', 'look.opacity': 55, 'position.anchor': 'bottom-left', 'animations.open': 'bounce',
      'behavior.showNotifications': false, 'colors.badge': OWN }, `${device}: every change was saved by its key`);
    await shot(page, `overlay-settings-changed-${device}.png`);

    // presets: save, load another, load the saved one back; reset
    await dialog.getByLabel('Save this look as').fill('My pill');
    await dialog.locator('[data-axf-target="button:overlay.settings.preset.save"], #overlay\\.settings\\.preset\\.save').first().click();
    await sleep(300);
    eq(Object.keys(saved), ['my-pill'], `${device}: the preset was saved`);
    const presetSel = dialog.locator('[data-axf-setting="phoneConnect.overlay.preset"] select');
    eq(await presetSel.inputValue(), 'my-pill', `${device}: the saved preset is the loaded one`);
    await presetSel.selectOption('edge-bar'); await sleep(300);
    eq([await attr('data-shape'), await attr('data-size'), await cssVar('--axp-ov-bg')], ['bar', 'small', 'var(--fx-accent)'], `${device}: a built-in preset loads the whole look`);
    await presetSel.selectOption('my-pill'); await sleep(300);
    eq([await attr('data-shape'), await attr('data-size'), await cssVar('--axp-ov-bg'), await cssVar('--axp-ov-alpha')], ['pill', 'huge', 'var(--fx-danger)', '0.55'], `${device}: the saved preset loads back`);
    page.once('dialog', (d) => d.accept());
    await dialog.locator('#overlay\\.settings\\.reset').click(); await sleep(200);
    const confirm = page.getByRole('button', { name: /^(Reset|Yes|OK|Confirm)/ }).last();
    if (await attr('data-shape') !== 'bubble' && await confirm.count()) { await confirm.click(); await sleep(300); }
    if (await attr('data-shape') !== 'bubble') { await dialog.locator('#overlay\\.settings\\.reset').click(); await sleep(300); }
    eq([await attr('data-shape'), await cssVar('--axp-ov-bg')], ['bubble', 'var(--fx-accent)'], `${device}: Reset to default`);
    await ctx.close();
  }
  console.log(`overlay settings ui: ${checks} checks passed`);
} finally { await browser?.close(); server.kill('SIGTERM'); }
process.exit(0);
