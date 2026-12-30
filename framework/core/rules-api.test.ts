/**
 * rules-api@1: GET /framework/rules (`handleFrameworkRules`) answers what the real rules store holds, and nothing else.
 *
 *   npx -y tsx framework/core/rules-api.test.ts
 *
 * The store runs on the stand-in walls of amberx-db@1, set up as in rules-store.test.ts (no Postgres needed).
 *
 * Fails when:
 *   - the handler does not answer 200 with the rules the store holds, in the shape the readers read
 *   - a rule added to the store is not in the next answer
 *   - the answer is the rules the framework ships while the store holds something else
 *   - the store cannot be reached (or holds nothing yet) and the handler still answers rules, or answers 200
 *   - the readers (createRulesClient, framework-rules.mjs rulesThroughDoor) do not read the handler's answer as the store's
 */
import { createAmberxDb } from './amberx-db';
import { standInData, standInWalls } from './amberx-db-standin';
import { RULES_API_PATH, createRulesClient, handleFrameworkRules } from './rules-api';
import { RULES_FRAME, createRulesStore, defaultSlice, rulesDefaults, type RuleRow, type RulesBy, type RulesDb } from './rules-store';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = (name: string): Promise<any> => import(/* @vite-ignore */ `node:${name}`);
const mjs = (file: string): Promise<any> => import(/* @vite-ignore */ file);

async function main() {
  const { readFileSync } = await node('fs');
  const { fileURLToPath } = await node('url');
  const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
  const FR = await mjs('./framework-rules.mjs');

  let failed = 0;
  let passed = 0;
  function check(name: string, ok: unknown, detail: unknown = '') {
    if (ok) { passed++; return; }
    failed++;
    console.error(`FAIL ${name}${detail !== '' ? `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  }
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  const doc = JSON.parse(readFileSync(here('../schemas/framework-rules.json'), 'utf8'));
  const defaults = rulesDefaults(doc);
  const BRETT: RulesBy = { name: 'Brett', person: true };
  const builtIn = defaultSlice(defaults, { owner: 'framework' });

  // the same test store as rules-store.test.ts
  const data = standInData();
  let down = false;
  const sql = standInWalls({ query: async (text: string, params?: unknown[]) => { if (down) throw new Error('connection refused'); return data.query(text, params); } });
  const db: RulesDb = createAmberxDb({ sql });
  let clock = Date.parse('2026-12-30T12:00:00.000Z');
  const store = createRulesStore({ db, defaults, now: () => new Date((clock += 1000)), cacheMs: 0 });

  const get = async (url: string, method = 'GET') => {
    const r = await handleFrameworkRules({ method, url, headers: {} }, { store });
    return { ...r, json: JSON.parse(r.body) as Record<string, any> };
  };

  /* ------------------------------------------------------------------ nothing in the store yet */

  const empty = await get(RULES_API_PATH);
  check('the store holds nothing yet: 503, and no rules sent', empty.status === 503 && empty.json.ok === false && empty.json.code === 'not_available' && !('rules' in empty.json), empty.json);
  check('it says why in plain words', /holds nothing yet/.test(String(empty.json.error)), empty.json.error);

  /* ------------------------------------------------------------------ what the store holds */

  await store.seed();
  const a1 = await get(`${RULES_API_PATH}?owner=framework`);
  const inStore = await store.slice({ owner: 'framework' });
  check('200 with the rules that are in the store', a1.status === 200 && a1.json.ok === true && a1.json.source === 'store' && eq(a1.json.rules, inStore.rules), { status: a1.status, source: a1.json.source });
  check('in the shape the readers read: frame, source, version, rules', a1.json.frame === RULES_FRAME && typeof a1.json.version === 'string' && a1.json.version === inStore.version && Array.isArray(a1.json.rules));
  check('answered as JSON and never cached', /application\/json/.test(a1.headers['content-type'] ?? '') && a1.headers['cache-control'] === 'no-store');
  check('a trailing slash is the same route', (await get(`${RULES_API_PATH}/?owner=framework`)).json.version === a1.json.version);
  check('a slice per reader', (await get(`${RULES_API_PATH}?owner=pipeline&kind=gate`)).json.rules.every((r: RuleRow) => r.owner === 'pipeline' && r.kind === 'gate'));
  const same = await get(`${RULES_API_PATH}?owner=framework&version=${encodeURIComponent(a1.json.version)}`);
  check('a reader that holds the version is told nothing changed', same.status === 200 && same.json.same === true && !('rules' in same.json));

  // an added rule shows in the next answer
  await store.add(BRETT, { id: 'r-api-test-added', title: 'Added in the store', text: 'Only the store has this rule.', appliesTo: ['all'] });
  const a2 = await get(`${RULES_API_PATH}?owner=framework`);
  check('a rule added to the store is in the next answer', a2.status === 200 && a2.json.rules.some((r: RuleRow) => r.id === 'r-api-test-added' && r.title === 'Added in the store'));
  check('and the version moved with it', a2.json.version !== a1.json.version);

  // not the built-in rules when the store holds something else
  await store.change(BRETT, 'framework-engines-only', { text: 'Brett\'s own words, only in the store.' });
  await store.change(BRETT, 'light-and-dark-themes', { state: 'off' });
  const a3 = await get(`${RULES_API_PATH}?owner=framework`);
  const ids = a3.json.rules.map((r: RuleRow) => r.id);
  check('the answer is not the built-in rules', a3.json.source === 'store' && !eq(a3.json.rules, builtIn.rules) && a3.json.version !== builtIn.version);
  check('it carries what only the store holds', a3.json.rules.find((r: RuleRow) => r.id === 'framework-engines-only')?.text === 'Brett\'s own words, only in the store.' && ids.includes('r-api-test-added') && !ids.includes('light-and-dark-themes'));
  check('the built-in list would not have them', !builtIn.rules.some((r) => r.id === 'r-api-test-added') && builtIn.rules.some((r) => r.id === 'light-and-dark-themes'));

  /* ------------------------------------------------------------------ the readers take it as the store's */

  const fetchHandler = async (url: string) => {
    const u = new URL(url);
    const r = await handleFrameworkRules({ method: 'GET', url: `${u.pathname}${u.search}` }, { store });
    return { ok: r.status < 400, status: r.status, json: async () => JSON.parse(r.body) };
  };
  const c1 = await createRulesClient({ url: `https://hub.test${RULES_API_PATH}`, fetch: fetchHandler, defaults }).slice({ owner: 'framework' });
  check('createRulesClient reads the handler as the store', c1.source === 'store' && c1.rules.some((r) => r.id === 'r-api-test-added'));
  const n1 = await FR.rulesThroughDoor({ owner: 'framework' }, { url: `https://hub.test${RULES_API_PATH}`, fetch: fetchHandler, doc, env: {} });
  check('framework-rules.mjs reads the handler as the store', n1.source === 'store' && n1.rules.some((r: RuleRow) => r.id === 'r-api-test-added'), n1.reason);

  /* ------------------------------------------------------------------ the store cannot be reached */

  down = true;
  const d1 = await get(`${RULES_API_PATH}?owner=framework`);
  check('the store down: an error status, never the built-in rules', d1.status === 503 && d1.json.ok === false && d1.json.code === 'not_available' && !('rules' in d1.json) && !('source' in d1.json), d1.json);
  check('with a plain message', /could not be reached|did not answer/.test(String(d1.json.error)) && /connection refused/.test(String(d1.json.error)), d1.json.error);
  const throwing = await handleFrameworkRules({ method: 'GET', url: RULES_API_PATH }, { store: { ...store, slice: async () => { throw new Error('no route to host'); } } });
  check('a store that throws: 503 as well', throwing.status === 503 && /no route to host/.test(JSON.parse(throwing.body).error));
  const c2 = await createRulesClient({ url: `https://hub.test${RULES_API_PATH}`, fetch: fetchHandler, defaults }).slice({ owner: 'framework' });
  check('a reader behind it falls back itself and says so (source defaults, the status in its reason)', c2.source === 'defaults' && /503/.test(c2.reason ?? ''), c2.reason);
  down = false;
  check('back up: the store again', (await get(RULES_API_PATH)).status === 200);

  /* ------------------------------------------------------------------ only GET on its own path */

  check('another method is 405', (await get(RULES_API_PATH, 'POST')).status === 405 && (await get(RULES_API_PATH, 'POST')).headers.allow === 'GET, HEAD');
  check('another path is 404', (await get('/framework/rulesx')).status === 404 && (await get('/framework/rules/pipeline-fix-cap')).status === 404);

  console.log(`rules-api: ${passed} passed, ${failed} failed`);
  if (failed) (globalThis as any).process.exit(1);
}
main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
