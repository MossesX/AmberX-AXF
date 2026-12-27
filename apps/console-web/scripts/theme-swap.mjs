#!/usr/bin/env node
/**
 * Live theme-swap check for the built console (`npm run build` first).
 *
 *   node scripts/theme-swap.mjs            # serves dist/ with `vite preview` on :7098 and drives Chromium
 *
 * Opens Settings (the settings library plus every installed plugin's settings panels), switches through every
 * colour theme and records each visible element's text, background and border colour. Any colour that stays the
 * same in every theme is hard-coded and fails the check. It then switches style themes and checks that the
 * transparency tokens (--fx-opacity-*) follow, then picks every typography / density / sizing asset and checks the sizes
 * on screen follow too (Angel build ui-all-assets). Needs the `playwright` package and a Chromium.
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = Number(process.env.THEME_SWAP_PORT) || 7098;
/** A slot's picker: a native <select> or the framework's drop-down field. */
const PICKER = 'select, [data-axf-dropdown]';
const lines = [];
const log = (m) => { lines.push(m); console.log(m); };
/** In CI, problems also become annotations so they're readable without downloading logs. */
const annotate = (m) => { if (process.env.GITHUB_ACTIONS) console.log(`::error title=Theme swap::${m.replace(/\n/g, '%0A')}`); };
const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { stdio: 'inherit' });
let failed = false;
let page;
const errors = [];
const consoleErrors = [];
try {
  // Bind and probe 127.0.0.1 explicitly: on CI runners "localhost" can resolve to ::1 only.
  let up = false;
  for (let i = 0; i < 60 && !up; i += 1) {
    try { up = (await fetch(`http://127.0.0.1:${PORT}/`)).ok; } catch { /* not up yet */ }
    if (!up) await sleep(500);
  }
  if (!up) throw new Error(`vite preview did not start on 127.0.0.1:${PORT} within 30 s (is dist/ built?)`);
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  page = await browser.newPage({ viewport: { width: 412, height: 900 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ECONNREFUSED/.test(m.text())) consoleErrors.push(m.text()); });
  // No console server here: answer /api/me ourselves with the appearance source off (the console is a developer app and
  // would otherwise wait for axHub); the check is about the engines, not the hub.
  await page.route('**/api/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ wall: false, hub: 'https://axhub.amberxai.com', appearanceHub: 'off', user: null, admin: true, role: 'admin', themes: true, plugins: [] }) }));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForTimeout(1500);
  // Open Settings: the side navigation is hidden by default since Oct 21 2026, so go through the application menu
  // (Console → Settings); fall back to a visible Settings button for layouts that still show the navigation.
  const navSettings = page.getByRole('button', { name: 'Settings' }).first();
  if (await navSettings.isVisible().catch(() => false)) await navSettings.click();
  else {
    await page.locator('[data-axf-menu-btn="console"]').click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).first().click();
  }
  await page.waitForTimeout(500);
  // Compact settings (Oct 30 2026): on a phone the settings open as a list of sections; tap Appearance.
  const appearanceRow = page.locator('.axf-settings__nav', { hasText: 'Appearance' }).first();
  if (await appearanceRow.isVisible().catch(() => false)) { await appearanceRow.click(); await page.waitForTimeout(400); }

  // Settings → Appearance → Assets puts each slot's picker in its own collapsible card (Oct 24 2026): open the colour
  // and style theme cards and use the picker inside each (the slot's first drop-down), not "the first select on the page".
  // Settings → Appearance keeps everything under the Design Package picker in one collapsible "Everything else"
  // container (Oct 27 2026, closed by default): open it first.
  const rest = page.locator('[data-axf-anchor="settings-panel:axf.appearance.rest"] :is(.fx-card__toggle, .axf-settings__gtoggle)').first();
  if ((await rest.count()) && (await rest.getAttribute('aria-expanded')) === 'false') { await rest.click(); await page.waitForTimeout(300); }
  // Each slot's row carries data-axf-anchor="settings-slot:<type>" (the framework's slot cards and the console's
  // "Choose from every asset" rows alike). Without one, only the two theme pickers have a fallback; a scale asset
  // must never fall back to another slot's drop-down (it used to land on the style-theme select and pass by accident).
  const slotPicker = async (type) => {
    const card = page.locator(`[data-axf-anchor="settings-slot:${type}"]`).first();
    if (!(await card.count())) {
      const probe = { 'color-theme': 'arctic-daylight', 'style-theme': 'glass-orbit' }[type];
      return probe ? page.locator('select').filter({ has: page.locator(`option[value="${probe}"]`) }).first() : card.locator(PICKER);
    }
    const toggle = card.locator('.fx-card__toggle').first();
    if ((await toggle.count()) && (await toggle.getAttribute('aria-expanded')) === 'false') { await toggle.click(); await page.waitForTimeout(300); }
    return card.locator(PICKER).first();
  };
  // A picker is a native <select> (the console's own rows) or the framework's drop-down (dropdown@1, which draws its
  // list in the page only while it is open): read its choices and pick one either way.
  const isNative = async (picker) => (await picker.evaluate((e) => e.tagName)) === 'SELECT';
  const optionValues = async (picker) => {
    if (!(await picker.count())) return [];
    if (await isNative(picker)) return picker.locator('option').evaluateAll((o) => o.map((x) => x.value));
    await picker.click();
    const list = page.locator(`#${await picker.getAttribute('aria-controls')}`);
    await list.waitFor({ state: 'attached', timeout: 2000 });
    const vals = await list.locator('[role="option"]').evaluateAll((o) => o.map((x) => x.getAttribute('data-value')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    return vals;
  };
  const selectIn = async (picker, id) => {
    if (await isNative(picker)) { await picker.selectOption(id); return; }
    if ((await picker.getAttribute('data-value')) === id) return;
    await picker.click();
    const list = page.locator(`#${await picker.getAttribute('aria-controls')}`);
    await list.locator(`[role="option"][data-value="${id}"]`).click();
  };
  // Pick an asset and make it the active one. The console's "Choose from every asset" rows stage a pick until Preview
  // (then Keep / Undo), so a bare selectOption there never swaps anything: press Keep, then Preview, when the row has them.
  const choose = async (picker, id) => {
    await selectIn(picker, id);
    const row = picker.locator('xpath=ancestor::*[starts-with(@data-axf-anchor, "settings-slot:")][1]');
    if (!(await row.count())) return;
    const keep = row.getByRole('button', { name: 'Keep', exact: true });
    if (await keep.isVisible().catch(() => false)) await keep.click();
    const preview = row.getByRole('button', { name: 'Preview', exact: true });
    if (!(await preview.count()) || !(await preview.isEnabled())) return;
    await preview.click();
    // Keep it, so every snapshot sees the row in the same shape (elements are named by their position)
    await keep.click({ timeout: 2000 }).catch(() => {});
  };
  const pickers = [await slotPicker('color-theme'), await slotPicker('style-theme')];
  const valuesOf = (i) => optionValues(pickers[i]);
  const snapshot = () => page.evaluate(() => {
    const out = {};
    [...document.querySelectorAll('body *')].forEach((e, i) => {
      const cs = getComputedStyle(e);
      if (e.offsetParent === null && cs.position !== 'fixed') return;
      // brand marks keep their brand colours in every theme (branding@1 palette; DESIGN-LANGUAGE.md §6, §9)
      if (e.closest('.fx-brand, .fx-brand-watermark, svg[role="img"]')) return;
      const name = `${typeof e.className === 'string' && e.className ? e.className.split(' ')[0] : e.tagName.toLowerCase()}#${i}`;
      // Fully transparent paints nothing, whatever form Chromium reports it in: rgba(…, 0), or color(srgb … / 0) when it
      // comes out of a color-mix() with a transparent token (e.g. the default --fx-tab-bar-bg).
      const clear = (c) => /^rgba\(.*,\s*0\)$|\/\s*0\)$|^transparent$/.test(c);
      const v = { color: cs.color };
      // the dim behind a dialog is black at the style theme's scrim opacity in every colour theme (--fx-scrim, axf.css)
      if (!clear(cs.backgroundColor) && !e.classList.contains('fx-backdrop')) v.background = cs.backgroundColor;
      if (parseFloat(cs.borderTopWidth) > 0 && !clear(cs.borderTopColor)) v.border = cs.borderTopColor;
      out[name] = v;
    });
    return out;
  });

  const colourThemes = await valuesOf(0);
  const snaps = [];
  for (const t of colourThemes) {
    await choose(pickers[0], t);
    await page.waitForTimeout(400);
    snaps.push(await snapshot());
  }
  const names = Object.keys(snaps[0]).filter((n) => snaps.every((s) => s[n]));
  const stuck = [];
  for (const n of names) {
    for (const prop of ['color', 'background', 'border']) {
      const vals = snaps.map((s) => s[n][prop]);
      if (vals[0] && vals.every((v) => v === vals[0])) stuck.push(`${n} ${prop} ${vals[0]}`);
    }
  }
  log(`colour themes ${colourThemes.join(', ')}: ${names.length} elements, ${stuck.length} colours that never changed`);
  for (const s of stuck.slice(0, 40)) log(`  ✗ ${s}`);
  if (stuck.length) failed = true;

  const styleSelect = (await pickers[1].count()) && (await valuesOf(1)).includes('glass-orbit') ? 1 : -1;
  if (styleSelect < 0) {
    log('✗ no style-theme picker found');
    failed = true;
  } else {
    const seen = new Set();
    for (const st of await valuesOf(styleSelect)) {
      await choose(pickers[styleSelect], st);
      await page.waitForTimeout(300);
      const vals = await page.evaluate(() => ['disabled', 'muted', 'hover', 'tint', 'scrim', 'glass'].map((k) => getComputedStyle(document.documentElement).getPropertyValue(`--fx-opacity-${k}`).trim()));
      log(`style theme ${st}: opacity ${vals.join(' / ')}`);
      if (vals.some((v) => v === '')) { log('  ✗ a transparency token is missing'); failed = true; }
      seen.add(vals.join('/'));
    }
    if (seen.size < 2) { log('✗ transparency tokens did not change between style themes'); failed = true; }
  }
  // Scale assets (typography@1, density@1, sizing@1; Angel build ui-all-assets): every pick must move the sizes on screen.
  const sizes = (props) => page.evaluate((props) => {
    const out = {};
    [...document.querySelectorAll('body *')].forEach((e, i) => {
      if (e.offsetParent === null) return;
      const cs = getComputedStyle(e);
      const v = props.map((p) => cs.getPropertyValue(p)).join(' ');
      if (!/[1-9]/.test(v)) return;
      out[i] = v;
    });
    return out;
  }, props);
  // [CSS properties to watch, share of sized elements that must follow]: sizing owns only some pieces (buttons, chips, tabs, tables, cards)
  const SCALE = { typography: [['font-size'], 0.2], density: [['row-gap', 'column-gap', 'padding-top', 'padding-left'], 0.5], sizing: [['padding-top', 'padding-left', 'min-height', 'font-size'], 0.1] };
  for (const [type, [props, share]] of Object.entries(SCALE)) {
    const picker = await slotPicker(type);
    const ids = await optionValues(picker);
    if (ids.length < 2) { log(`✗ no ${type} picker with two or more assets`); failed = true; continue; }
    const shots = [];
    for (const id of ids) { await choose(picker, id); await page.waitForTimeout(300); shots.push(await sizes(props)); }
    await choose(picker, ids.includes('compact') ? 'compact' : ids[0]);
    const keys = Object.keys(shots[0]).filter((k) => shots.every((s) => k in s));
    const moved = keys.filter((k) => new Set(shots.map((s) => s[k])).size > 1).length;
    log(`${type} ${ids.join(', ')}: ${moved} of ${keys.length} sized elements follow the pick`);
    if (moved < Math.max(5, keys.length * share)) { log(`  ✗ ${type}: too few sizes follow the asset (hard-coded sizes left?)`); failed = true; }
  }
  if (errors.length) { log(`✗ page errors:\n  ${errors.join('\n  ')}`); failed = true; }
  await browser.close();
} catch (err) {
  log(`✗ the check could not run: ${err instanceof Error ? err.message : String(err)}`);
  // What the page looked like when it got stuck, so a CI failure says why without downloading anything.
  if (errors.length) log(`✗ page errors:\n  ${errors.join('\n  ')}`);
  if (consoleErrors.length) log(`✗ console errors:\n  ${consoleErrors.slice(0, 15).join('\n  ')}`);
  const shown = await page?.evaluate(() => document.body?.innerText.replace(/\s+/g, ' ').slice(0, 600)).catch(() => '');
  if (shown !== undefined) log(`✗ page text: ${shown || '(empty)'}`);
  failed = true;
} finally {
  server.kill();
}
console.log(failed ? "✗ theme swap check failed" : "✓ every colour, transparency and size follows the active themes and scale assets");
if (failed) annotate(lines.filter((l) => l.includes('✗')).slice(0, 30).join('\n') || 'failed');
process.exit(failed ? 1 : 0);
