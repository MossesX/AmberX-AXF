#!/usr/bin/env node
/**
 * Uninstaller (plugin-lifecycle@1). --data (default): data folder + state. --all: + this folder + marked doc lines,
 * and James's pages container (axhub-james-web) and its image when it runs here; --james-web-data also drops its volume.
 * Also James's backup cron file and sidecar (axhub-james-backup); --james-backups-data also deletes the backups.
 * --publish (with --all) commits and pushes the removal. --dry-run, --no-backup, --json.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
import { removeJamesBackups, removeJamesWeb } from './install.mjs';

const args = process.argv.slice(2);
if (args.includes('--all')) {
  removeJamesWeb({ dryRun: args.includes('--dry-run'), keepData: !args.includes('--james-web-data') });
  removeJamesBackups({ dryRun: args.includes('--dry-run'), keepData: !args.includes('--james-backups-data') });
}
await main(['uninstall', ...args.filter((a) => a !== '--james-web-data' && a !== '--james-backups-data')], 'hub-landing');
