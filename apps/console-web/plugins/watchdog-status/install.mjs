#!/usr/bin/env node
/** Installer (plugin-lifecycle@1): creates the data folder (.axf-console/plugins/watchdog-status) and enables the plugin. --no-state, --json. */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['install', ...process.argv.slice(2)], 'watchdog-status');
