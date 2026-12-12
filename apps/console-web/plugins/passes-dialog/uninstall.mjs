#!/usr/bin/env node
/**
 * Passes uninstaller (plugin-lifecycle@1). --data (default): the approval rules draft + state. --all: + this folder +
 * marked doc lines. --publish (with --all) commits and pushes the removal. --dry-run, --no-backup, --json.
 * axHub's rules and passes are axHub's: nothing on the hub is touched.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['uninstall', ...process.argv.slice(2)], 'passes-dialog');
