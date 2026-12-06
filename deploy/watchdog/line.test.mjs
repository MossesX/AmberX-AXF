// node --test deploy/watchdog/line.test.mjs — the line pass (every open build and the active place itself). Its tests
// live next to it, with the plugin that owns the line; this file runs them with the rest of the watchdog's tests.
import test from 'node:test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { LINE_PASS } from './layer2.mjs';

const tests = LINE_PASS ? resolve(new URL('.', import.meta.url).pathname, LINE_PASS.replace(/pipeline-watchdog\.mjs$/, 'test-pipeline-watchdog.mjs')) : '';
if (tests && existsSync(tests)) await import(tests);
else test('the line pass is not installed here: nothing to run', { skip: true }, () => {});
