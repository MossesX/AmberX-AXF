#!/usr/bin/env node
/**
 * The builds a Claude session already started (session-start@1, framework/spec/SESSION-START.md → builds).
 *
 *   node builds.mjs --session <id> [--build <id>]…      one JSON line: {ok, items: [{id, number, title, status, branch,
 *                                                        pr, steps, stepsDone, updatedAt, why}]}
 *
 * A build belongs to a session when its origin names the session (`origin.session`, or `origin.by`: the session that
 * launched it), when the pipeline runs it in that session (`pipeline.session`), or when the session named it itself
 * (--build: a headless brief's build id). Read only: one read of the builds store (builds@1) through the framework's
 * own reader, never a write. Newest first, at most 20.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.AXF_ROOT || join(HERE, '..', '..', '..', '..', '..'));
const MAX = 20;
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** Why this build is the session's ('' = it is not). */
export function whyOf(build, session, named = []) {
  const o = build?.origin && typeof build.origin === 'object' ? build.origin : {};
  if (session && str(o.session) === session) return 'origin';
  if (session && str(o.by) === session) return 'launched';
  if (session && str(build?.pipeline?.session) === session) return 'running';
  if (named.includes(str(build?.id))) return 'named';
  return '';
}

export function buildsOf(builds, session, named = []) {
  return (builds ?? [])
    .filter((b) => b && typeof b === 'object' && b.deleted !== true)
    .map((b) => ({ b, why: whyOf(b, session, named) }))
    .filter((x) => x.why)
    .sort((x, y) => (str(y.b.updatedAt) < str(x.b.updatedAt) ? -1 : str(y.b.updatedAt) > str(x.b.updatedAt) ? 1 : 0))
    .slice(0, MAX)
    .map(({ b, why }) => {
      const steps = Array.isArray(b.steps) ? b.steps : [];
      return { id: str(b.id), number: str(b.number), title: str(b.title).slice(0, 200), status: str(b.status), branch: str(b.branch), pr: str(b.pr),
        steps: steps.length, stepsDone: steps.filter((s) => s?.done === true).length, updatedAt: str(b.updatedAt), why };
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let session = '';
  const named = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--session') session = args[++i] ?? '';
    else if (args[i] === '--build') named.push(args[++i] ?? '');
  }
  try {
    const store = await import(pathToFileURL(join(ROOT, 'framework', 'cli', 'builds-store.mjs')).href);
    process.stdout.write(`${JSON.stringify({ ok: true, items: buildsOf(store.readStoreNow().builds, session, named.filter(Boolean)) })}\n`);
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, message: String(e?.message ?? e).slice(0, 300) })}\n`);
    process.exitCode = 1;
  }
}
