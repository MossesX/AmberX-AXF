#!/usr/bin/env node
/**
 * Uninstaller (plugin-lifecycle@1). --data (default): the data folder and state (the store and archive keys on
 * axf-data stay unless --all: they are Brett's plans). --all: + this folder + marked doc lines. --publish (with --all)
 * commits and pushes the removal. --dry-run, --no-backup, --json.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['uninstall', ...process.argv.slice(2)], 'build-studio');
