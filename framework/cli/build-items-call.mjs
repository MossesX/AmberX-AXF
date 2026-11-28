#!/usr/bin/env node
/**
 * build-items-call — one batch of data-store@1 calls for the one table (framework/cli/build-items.mjs runs this as a
 * child process with the request on stdin and reads one JSON line back; the builds store is synchronous code).
 *
 *   { op: 'snapshot', ns, prefix | prefixes, cache }   every key under the prefix(es) with its body → { items: [{ key, etag, data }] }
 *   { op: 'get', keys, fresh?, cache }           some keys → { items: [{ key, etag, data } | null] }
 *   { op: 'write', ops, stop?, cache }           puts and deletes, in order → { results: [{ key, ok, etag?, code?, message? }] }
 *
 * `cache` is a folder of bodies by key and etag: a snapshot lists the keys (one call per 1000) and fetches only the
 * bodies whose etag it has not kept, so reading a profile that did not change costs the list alone. A cache entry is
 * only ever used when the list names the same etag, and a damaged one is simply fetched again.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataStoreError } from '../core/data-store.mjs';
import { remoteConfig, remoteStore } from '../core/data-files.mjs';
import { readText } from '../core/clip.mjs';

const input = await readText(process.stdin);
let req; try { req = JSON.parse(input); } catch { req = {}; }
const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);
const sha = (s) => createHash('sha256').update(s).digest('hex');

const dir = req.cache ? join(req.cache, sha(String(remoteConfig()?.url || '')).slice(0, 12)) : '';
const fileOf = (key) => join(dir, sha(key).slice(0, 2), `${sha(key).slice(2, 34)}.json`);
function cached(key, etag) {
  if (!dir || !etag) return undefined;
  try { const c = JSON.parse(readFileSync(fileOf(key), 'utf8')); return c.key === key && c.etag === etag ? c.data : undefined; } catch { return undefined; }
}
function keep(key, etag, data) {
  if (!dir || !etag) return;
  // axf-data: not data (a per-machine cache of row bodies by etag; the rows are in axf-data)
  try { const f = fileOf(key); mkdirSync(join(f, '..'), { recursive: true, mode: 0o700 }); const tmp = `${f}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ key, etag, data }), { mode: 0o600 }); renameSync(tmp, f); } catch { /* a cache: the next read fetches it */ }
}
/** Run `fn` over `list`, `n` at a time, results in order. */
async function pool(list, n, fn) {
  const res = new Array(list.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { for (;;) { const i = next; next += 1; if (i >= list.length) return; res[i] = await fn(list[i], i); } }));
  return res;
}

try {
  const s = remoteStore();
  if (!s) throw new DataStoreError('unavailable', 'AXF_DATA_URL is unset');
  const fetchOne = async (key, etag = '') => {
    const hit = cached(key, etag); if (hit !== undefined) return { key, etag, data: hit };
    const r = await s.get(key); if (!r) return null;
    keep(key, r.etag, r.data);
    return { key, etag: r.etag, data: r.data };
  };
  let result;
  if (req.op === 'snapshot') {
    const frames = [];
    for (const prefix of req.prefixes ?? [req.prefix]) {
      let after = '';
      for (;;) { const page = await s.list(req.ns, { prefix, after, limit: 1000 }); frames.push(...page.items.filter((i) => i.kind === 'record' && !i.deleted)); if (!page.next) break; after = page.next; }
    }
    const items = await pool(frames, 12, (f) => fetchOne(`${f.ns}/${f.path}`, f.etag));
    result = { items: items.filter(Boolean) };
  } else if (req.op === 'get') {
    result = { items: await pool(req.keys ?? [], 8, (k) => fetchOne(k)) };
  } else if (req.op === 'write') {
    const results = [];
    const one = async (o) => {
      try {
        if (o.op === 'delete') { await s.delete(o.key, { ifMatch: o.ifMatch }); return { key: o.key, ok: true, etag: '' }; }
        const r = await s.put(o.key, o.data, { ifMatch: o.ifMatch, create: !!o.create });
        keep(o.key, r.etag, o.data);
        return { key: o.key, ok: true, etag: r.etag };
      } catch (e) { return { key: o.key, ok: false, code: e.code || 'internal', message: e.message }; }
    };
    if (req.stop === false) results.push(...await pool(req.ops ?? [], 8, one));
    else for (const o of req.ops ?? []) { const r = await one(o); results.push(r); if (!r.ok) break; }
    result = { results };
  } else throw new DataStoreError('invalid_body', `unknown op "${req.op}"`);
  out({ ok: true, result });
} catch (e) {
  out({ ok: false, code: e.code || 'internal', message: e.message });
}
