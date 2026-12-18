#!/usr/bin/env node
/** Installer (plugin-lifecycle@1): the data folder (hooks.mjs onInstall; nothing saved until Brett changes something) + enable. */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['install', ...process.argv.slice(2)], 'status-animations');
