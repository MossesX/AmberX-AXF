#!/usr/bin/env node
/**
 * Uninstaller (plugin-lifecycle@1), the exact opposite of install.mjs: hooks.mjs onUninstall removes every entry of
 * outside.mjs in reverse order. --data (default): the data folder, switched off. --all: + this folder.
 * --dry-run, --no-backup, --json.
 */
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['uninstall', ...process.argv.slice(2)], 'media-drop');
