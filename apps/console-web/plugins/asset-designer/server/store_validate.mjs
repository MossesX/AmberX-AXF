#!/usr/bin/env node
/**
 * Asset designer store: the framework validator for the Python server part. One validator, never a copy: this is the
 * build engine's `validateAsset` (`axf validate`, framework/cli/build-engine.mjs), driven by schemas/asset-types.json.
 *
 *   node server/store_validate.mjs < {"asset": …}   → {"ok": bool, "errors": [string]}
 *
 * Reads one JSON document on stdin, prints one JSON line.
 */
import { validateAsset } from '../../../../../framework/cli/build-engine.mjs';

let text = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) text += chunk;

let result;
try {
  const payload = JSON.parse(text || '{}');
  const r = validateAsset(payload.asset);
  result = { ok: r.ok === true, errors: Array.isArray(r.errors) ? r.errors.map(String) : [] };
} catch (e) {
  result = { ok: false, errors: [`not JSON: ${e.message}`] };
}
console.log(JSON.stringify(result));
