#!/usr/bin/env node
/** Installer (plugin-lifecycle@1): data folder + enable. The Apps page keeps no data of its own (it reads the console's app catalog). */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['install', ...process.argv.slice(2)], 'axhub-apps');
