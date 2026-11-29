#!/usr/bin/env node
/**
 * Uninstaller (plugin-lifecycle@1). --data (default): the data folder (every run's events) + the enabled flag.
 * --all: + this folder + marked doc lines, so nothing is left behind. --publish (with --all) commits and pushes the
 * removal. --dry-run, --no-backup, --json.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['uninstall', ...process.argv.slice(2)], 'fixer-watch');
