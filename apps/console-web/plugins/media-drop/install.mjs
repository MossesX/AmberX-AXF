#!/usr/bin/env node
/**
 * Installer (plugin-lifecycle@1): data folder + hooks.mjs onInstall + enable. onInstall adds every entry of
 * outside.mjs, the one list of what Media Drop puts outside this folder; uninstall.mjs takes the same list away.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['install', ...process.argv.slice(2)], 'media-drop');
