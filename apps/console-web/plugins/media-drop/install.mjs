#!/usr/bin/env node
/**
 * Installer (plugin-lifecycle@1): data folder + hooks.mjs onInstall + enable. onInstall adds every entry of
 * outside.mjs, the one list of what Media Drop puts outside this folder; uninstall.mjs takes the same list away.
 *
 * Then, on the console itself, Voice Clean's tools: ffmpeg, a Python of its own (a venv with torch, demucs and
 * faster-whisper) and the models, all into the plugin's data folder, so nobody sets them up by hand and removing the
 * data folder removes them. That is about 2 GB and takes a few minutes, so it runs in the background
 * (server/voiceclean.py setup; its log is voiceclean/setup.log in the data folder) and only where the console runs
 * (AXF_STATE is set there) or when asked with --tools; never with --no-tools or in CI. A checkout that skips it loses
 * nothing: the first run of Voice Clean gets whatever is missing before it starts.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../../../../framework/cli/plugin-lifecycle.mjs';
await main(['install', ...process.argv.slice(2)], 'media-drop');

const flags = new Set(process.argv.slice(2));
const wanted = flags.has('--tools') || (!!process.env.AXF_STATE && !process.env.CI);
if (!process.exitCode && wanted && !flags.has('--no-tools')) {
  const dir = dirname(fileURLToPath(import.meta.url));
  const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
  const data = process.env.AXF_MEDIA_DROP_DIR || resolve(dir, '../../../..', manifest.lifecycle.dataDir);
  const py = ['python3', 'python'].find((b) => spawnSync(b, ['-c', 'import venv'], { stdio: 'ignore' }).status === 0);
  const say = (m) => { if (!flags.has('--json')) console.log(m); };
  if (!py) say('Voice Clean: no Python here to set its tools up with; its first run gets them instead');
  else {
    mkdirSync(join(data, 'voiceclean'), { recursive: true });
    const log = openSync(join(data, 'voiceclean', 'setup.log'), 'a');
    spawn(py, [join(dir, 'server', 'voiceclean.py'), 'setup', '--data', data], { detached: true, stdio: ['ignore', log, log] }).unref();
    say(`Voice Clean: getting its tools into ${join(data, 'voiceclean')} in the background (about 2 GB; log: voiceclean/setup.log)`);
  }
}
