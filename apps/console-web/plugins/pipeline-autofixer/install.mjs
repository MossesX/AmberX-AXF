#!/usr/bin/env node
/** Installer (plugin-lifecycle@1): creates the data folder (.axf-console/plugins/pipeline-autofixer) and enables the plugin. --no-state, --json. */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['install', ...process.argv.slice(2)], 'pipeline-autofixer');
