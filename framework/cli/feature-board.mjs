#!/usr/bin/env node
/**
 * feature-board — the read-only feature board (tracker@1 shape): the feature catalog × the status map, built in
 * memory for the screens and routes that show what is built. Nothing is written: the generated tracker.json and its
 * generator are gone (rule 30), and the features themselves are rows of the features table
 * (`node framework/cli/features.mjs list | get | summary`, features@1, framework/spec/FEATURES.md).
 *
 *   node framework/cli/feature-board.mjs            print the per-tab coverage
 *   node framework/cli/feature-board.mjs --json     the whole board
 *   node framework/cli/feature-board.mjs --check    exit 1 if a catalog item has no status
 *
 * Inputs (read only)
 *   framework/catalog/catalog.json  every feature (tabs → groups → items)
 *   framework/catalog/status.json   id → { status, wave, module?, notes? }  (the framework's own copy, never a profile's)
 *
 * status: built | partial | placeholder | planned     wave: 1 | 2 | 3
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { baseDataPath } from './persist.mjs';

const FRAMEWORK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BOARD_STATUSES = ['built', 'partial', 'placeholder', 'planned'];
const readJson = (f, fallback) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fallback; } };

/**
 * The board: { $axf: 'tracker@1', frameworkVersion, generatedAt, summary, items, missing }. `missing` = catalog ids
 * with no entry in the status map (shown as planned). Pass `catalog` / `status` to build it from other documents.
 */
export function featureBoard({ catalog, status, now = new Date().toISOString() } = {}) {
  const cat = catalog ?? readJson(join(FRAMEWORK_DIR, 'catalog/catalog.json'), { tabs: [] });
  const statusFile = baseDataPath('framework/catalog/status.json');
  const map = status ?? (existsSync(statusFile) ? readJson(statusFile, {}) : {});
  const items = []; const missing = [];
  for (const tab of cat.tabs ?? []) {
    for (const group of tab.groups ?? []) {
      for (const it of group.items ?? []) {
        const s = map[it.id];
        if (!s) missing.push(it.id);
        items.push({ id: it.id, tab: tab.id, group: group.id, title: it.title, tag: it.tag, status: s?.status ?? 'planned', wave: s?.wave ?? (it.recommended ? 1 : 3), module: s?.module ?? null, notes: s?.notes ?? '' });
        for (const sug of it.suggests ?? []) {
          const ss = map[sug.id];
          items.push({ id: sug.id, tab: tab.id, group: group.id, parent: it.id, title: sug.title, tag: 'suggested', status: ss?.status ?? 'planned', wave: ss?.wave ?? 3, module: ss?.module ?? null, notes: ss?.notes ?? '' });
        }
      }
    }
  }
  for (const it of items) if (!BOARD_STATUSES.includes(it.status)) throw new Error(`${it.id}: unknown status "${it.status}"`);
  const summary = {};
  for (const tab of cat.tabs ?? []) {
    const rows = items.filter((i) => i.tab === tab.id && !i.parent);
    summary[tab.id] = Object.fromEntries(BOARD_STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
    summary[tab.id].total = rows.length;
    summary[tab.id].coverage = rows.length ? Math.round((rows.filter((r) => r.status === 'built').length / rows.length) * 100) : 0;
  }
  return { $axf: 'tracker@1', frameworkVersion: cat.frameworkVersion, generatedAt: now, summary, items, missing };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const board = featureBoard();
  const check = process.argv.includes('--check');
  if (process.argv.includes('--json')) console.log(JSON.stringify(board, null, 2));
  else {
    for (const [tab, s] of Object.entries(board.summary)) console.log(`${tab.padEnd(12)} built ${String(s.built).padStart(3)}  partial ${String(s.partial).padStart(3)}  placeholder ${String(s.placeholder).padStart(3)}  planned ${String(s.planned).padStart(3)}   ${s.coverage}% built`);
    if (board.missing.length) console.log(`${board.missing.length} item(s) without a status in status.json${check ? '' : ' (shown as planned)'}`);
  }
  if (check && board.missing.length) process.exit(1);
}
