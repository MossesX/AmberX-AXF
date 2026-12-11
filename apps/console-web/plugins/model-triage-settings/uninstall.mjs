#!/usr/bin/env node
/**
 * Uninstaller (plugin-lifecycle@1). --data (default): the data folder (the mode and the picks) + the enabled flag.
 * --all: + this folder + marked doc lines. --publish (with --all) commits and pushes the removal. --dry-run,
 * --no-backup, --json. Run `node apps/console-web/plugins/model-triage-settings/triage.mjs mode automatic` first: it takes
 * back the pins this plugin set, so the gate decides every step again.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['uninstall', ...process.argv.slice(2)], 'model-triage-settings');
