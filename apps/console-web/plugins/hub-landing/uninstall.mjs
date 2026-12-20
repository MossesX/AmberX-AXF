#!/usr/bin/env node
/**
 * Uninstaller (plugin-lifecycle@1). --data (default): data folder + state. --all: + this folder + marked doc lines,
 * and James's pages container (axhub-james-web) and its image when it runs here; --james-web-data also drops its volume.
 * --publish (with --all) commits and pushes the removal. --dry-run, --no-backup, --json.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
import { removeJamesWeb } from './install.mjs';

const args = process.argv.slice(2);
if (args.includes('--all')) removeJamesWeb({ dryRun: args.includes('--dry-run'), keepData: !args.includes('--james-web-data') });
await main(['uninstall', ...args.filter((a) => a !== '--james-web-data')], 'hub-landing');
