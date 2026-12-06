#!/usr/bin/env node
/**
 * Uninstaller (plugin-lifecycle@1). --data (default): the data folder + the enabled flag. --all: + this folder + marked
 * doc lines, so nothing is left behind. --publish (with --all) commits and pushes the removal. --dry-run, --no-backup,
 * --json. The watchers themselves are not this plugin's: removing it only removes the view of them.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['uninstall', ...process.argv.slice(2)], 'watchdog-status');
