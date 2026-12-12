#!/usr/bin/env node
/** Uninstaller (plugin-lifecycle@1). --data (default): the data folder. --all: + this folder + marked doc lines. --dry-run, --json. */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['uninstall', ...process.argv.slice(2)], 'pipeline-v1');
