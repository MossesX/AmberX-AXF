#!/usr/bin/env node
/**
 * Uninstaller (plugin-lifecycle@1). --data (default): data folder + state. --all: + this folder + marked doc lines.
 * --publish (with --all) commits and pushes the removal. --dry-run, --no-backup, --json.
 *
 * Everything the plugin stores is in its data folder: settings.json (the watchdog.deadLine.* values) and the
 * watchdog's cleared log. Removing the data folder removes all of it; nothing is kept anywhere else.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['uninstall', ...process.argv.slice(2)], 'watchdog');
