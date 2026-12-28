#!/usr/bin/env node
/**
 * The contact sheet of every skin (Brett, Dec 26 2026: a contact sheet of all of them, so he can say which stay):
 * lays the pictures `skins-gallery.clickthrough.test.ts` took out on one sheet per group and one of everything, in
 * the skins library's order, Professional then Fun, the new ones marked. Each skin is a row: its name, group and line,
 * then the computer's desktop (light, dark), Build Studio with its rows (light, dark) and the phone (light, dark).
 *
 *   node framework/cli/skins-contact-sheet.mjs <shots dir> <out dir>
 *
 * Writes `contact-sheet.jpg` (all), `contact-sheet-professional.jpg` and `contact-sheet-fun.jpg`. Playwright:
 * `PLAYWRIGHT_PKG`, or one of the usual places on this machine. A report tool: it reads pictures and writes pictures,
 * nothing else.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [shotsDir, outDir] = process.argv.slice(2).map((p) => resolve(p ?? ''));
if (!shotsDir || !outDir) { console.error('usage: node framework/cli/skins-contact-sheet.mjs <shots dir> <out dir>'); process.exit(2); }
const lib = JSON.parse(readFileSync(join(ROOT, 'framework/libs/skins/library.json'), 'utf8'));
const skinOf = (id) => JSON.parse(readFileSync(join(ROOT, 'framework/assets/skin', `${id}.json`), 'utf8'));
const pic = (name) => { const f = join(shotsDir, name); return existsSync(f) ? `data:image/jpeg;base64,${readFileSync(f).toString('base64')}` : ''; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const COLS = [
  ['desktop-home', 'light', 'Desktop, light'], ['desktop-home', 'dark', 'Desktop, dark'],
  ['desktop-desk', 'light', 'Two windows and a menu, light'], ['desktop-desk', 'dark', 'Two windows and a menu, dark'],
  ['desktop-settings', 'light', 'Settings and a dialog'], ['phone-window', 'light', 'Phone, light'], ['phone-window', 'dark', 'Phone, dark'],
];

function sheet(title, groups) {
  const rows = groups.map(([label, ids]) => `<h2>${esc(label)}</h2>${ids.map((id) => {
    const s = skinOf(id);
    const fresh = lib.skins.proposed.includes(id);
    const cells = COLS.map(([kind, side, what]) => { const src = pic(`${id}-${side}-${kind}.jpg`); return `<figure class="${kind.startsWith('phone') ? 'ph' : 'pc'}">${src ? `<img src="${src}">` : '<div class="none">not taken</div>'}<figcaption>${esc(what)}</figcaption></figure>`; }).join('');
    return `<section><div class="who"><b>${esc(s.name)}</b>${fresh ? '<span class="new">New</span>' : '<span class="ships">Ships today</span>'}<p>${esc(s.data?.preview?.caption ?? '')}</p><code>${esc(id)}</code></div><div class="pics">${cells}</div></section>`;
  }).join('')}`).join('');
  // a report picture, not a screen of the app: plain report styling, outside the framework's look on purpose
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;padding:28px;background:#f3f3f1;font:14px/1.35 system-ui,sans-serif;color:#1b1b1d}
    h1{margin:0 0 4px;font-size:26px} .sub{margin:0 0 18px;color:#555} h2{margin:26px 0 10px;font-size:19px;border-bottom:2px solid #1b1b1d;padding-bottom:4px}
    section{display:grid;grid-template-columns:190px 1fr;gap:14px;align-items:start;padding:10px 0;border-bottom:1px solid #d8d8d4}
    .who b{font-size:17px;display:block} .who p{margin:4px 0;color:#444} .who code{color:#777;font-size:12px}
    .new,.ships{display:inline-block;margin:4px 0;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:700}
    .new{background:#1b1b1d;color:#fff} .ships{background:#dcdcd6;color:#333}
    .pics{display:flex;gap:8px;align-items:flex-end} figure{margin:0} figcaption{font-size:11px;color:#555;margin-top:3px}
    .pc img,.pc .none{width:228px;height:142px;object-fit:cover;object-position:top left;border:1px solid #bbb;display:block}
    .ph img,.ph .none{width:66px;height:146px;object-fit:cover;object-position:top;border:1px solid #bbb;display:block}
    .none{display:flex;align-items:center;justify-content:center;color:#999;background:#eee}
  </style><h1>${esc(title)}</h1><p class="sub">Every skin as it really runs on the new console, light and dark, computer and phone. The starter stays the default until Brett picks. Dec 28 2026.</p>${rows}`;
}

async function main() {
  let chromium = null;
  for (const pkg of [process.env.PLAYWRIGHT_PKG, join(ROOT, 'apps/devconsole/node_modules/playwright'), '/root/expense-tracker/node_modules/playwright'].filter(Boolean)) {
    try { chromium = createRequire(join(pkg, 'package.json'))('playwright').chromium; break; } catch { /* the next place */ }
  }
  if (!chromium) { console.error('No Playwright package on this machine: set PLAYWRIGHT_PKG to the folder of one.'); process.exit(2); }
  mkdirSync(outDir, { recursive: true });
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: 1860, height: 1000 } });
  const groups = { professional: ['Professional', lib.skins.groups.professional], fun: ['Fun', lib.skins.groups.fun] };
  for (const [file, title, gs] of [
    ['contact-sheet.jpg', 'Skins: all twenty-five', [groups.professional, groups.fun]],
    ['contact-sheet-professional.jpg', 'Skins: Professional', [groups.professional]],
    ['contact-sheet-fun.jpg', 'Skins: Fun', [groups.fun]],
  ]) {
    await page.setContent(sheet(title, gs), { waitUntil: 'load' });
    await page.screenshot({ path: join(outDir, file), fullPage: true, type: 'jpeg', quality: 80 });
    console.log(`wrote ${join(outDir, file)}`);
  }
  await b.close();
}

void main();
