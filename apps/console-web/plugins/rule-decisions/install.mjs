#!/usr/bin/env node
/**
 * Installer (plugin-lifecycle@1): data folder + enable, then the seed. When the data folder has no decisions.json yet,
 * seed/decisions.json (the Tighten Up Watchdog review, rule-decisions@1) is copied in and one `seed` line is added to
 * log.jsonl. An existing record is never overwritten. --json and the lifecycle's other flags pass through.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, ROOT } from '../../../../framework/cli/plugin-lifecycle.mjs';

const FOLDER = 'rule-decisions';
const HERE = dirname(fileURLToPath(import.meta.url));

await main(['install', ...process.argv.slice(2)], FOLDER);

if (!process.exitCode) {
  const manifest = JSON.parse(readFileSync(join(HERE, 'plugin.json'), 'utf8'));
  const base = process.env.AXF_PLUGINS_DATA_DIR ? join(resolve(process.env.AXF_PLUGINS_DATA_DIR), FOLDER) : resolve(ROOT, manifest.lifecycle.dataDir);
  const data = join(base, 'decisions.json');
  if (!existsSync(data)) {
    const seed = JSON.parse(readFileSync(join(HERE, 'seed', 'decisions.json'), 'utf8'));
    mkdirSync(base, { recursive: true, mode: 0o700 });
    copyFileSync(join(HERE, 'seed', 'decisions.json'), data);
    const line = { $axf: 'rule-decisions-log@1', at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), op: 'seed', by: 'install.mjs', detail: `filled from seed/decisions.json (${seed.seededFrom})`, count: seed.entries.length };
    appendFileSync(join(base, 'log.jsonl'), `${JSON.stringify(line)}\n`, { mode: 0o600 });
    if (!process.argv.includes('--json')) console.log(`seeded ${seed.entries.length} rule decisions`);
  }
}
