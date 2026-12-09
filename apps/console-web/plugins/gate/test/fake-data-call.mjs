#!/usr/bin/env node
/**
 * A stand-in for framework/cli/data-call.mjs in tests (AXF_DATA_CALL_SYNC): the same request on stdin and the same one
 * JSON answer on stdout, over records kept in the file FAKE_AXF_DATA names instead of axf-data. Enough of data-store@1
 * for a record: get, put (ifMatch / create / force), delete, list. FAKE_AXF_DATA_DOWN=1 answers `unavailable`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const FILE = process.env.FAKE_AXF_DATA;
const chunks = []; for await (const c of process.stdin) chunks.push(c);
const req = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
const out = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);
const fail = (code, message) => out({ ok: false, code, message });
const db = FILE && existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { keys: {}, calls: [] };
const save = () => writeFileSync(FILE, JSON.stringify(db)); // axf-data: not data (a test's stand-in for axf-data)
db.calls.push({ op: req.op, key: req.key || req.ns });

if (process.env.FAKE_AXF_DATA_DOWN === '1') fail('unavailable', 'axf-data is down (test)');
else if (req.op === 'get') { const r = db.keys[req.key]; save(); out({ ok: true, result: r ? { key: req.key, kind: 'record', rev: r.rev, etag: `"${r.rev}"`, data: r.data } : null }); }
else if (req.op === 'put') {
  const cur = db.keys[req.key];
  if (req.create && cur) fail('exists', `${req.key} exists`);
  else if (req.ifMatch && (!cur || req.ifMatch !== `"${cur.rev}"`)) fail('conflict', `${req.key} changed`);
  else { db.keys[req.key] = { rev: (cur?.rev || 0) + 1, data: req.data }; save(); out({ ok: true, result: { key: req.key, rev: db.keys[req.key].rev, etag: `"${db.keys[req.key].rev}"` } }); }
} else if (req.op === 'delete') { if (!db.keys[req.key]) fail('not_found', req.key); else { delete db.keys[req.key]; save(); out({ ok: true, result: { key: req.key } }); } }
else if (req.op === 'list') { const p = `${req.ns}/${req.prefix || ''}`; save(); out({ ok: true, result: { items: Object.keys(db.keys).filter((k) => k.startsWith(p)).sort().map((k) => ({ path: k.slice(req.ns.length + 1), kind: 'record' })), next: '' } }); }
else fail('invalid_body', `unknown op "${req.op}"`);
