/**
 * Approval rules, pure part (approval-rules@1; the Passes dialog, the CLI, the server route and the tests share it).
 * Ported from the gate plugin's approval-core.mjs (removed with the old pipeline, Dec 11 2026), plus an on/off state
 * per rule.
 *
 * axHub decides every call from its policy table (policy-table@1, framework/spec/AXHUB-POLICY-API.md). A service
 * carries an ordered list of match-pattern rules `{ match, policy?, vetoSeconds? }` (axHub decision 121): `match` is a
 * tool-name pattern (`*` = any run of characters), the first match wins and a tool's own entry beats every rule.
 *
 * This file reads that table, keeps a draft of rule edits and works out the one request that saves it. It decides
 * nothing: the hub does, and only Brett's own hub session writes (his browser sends the request).
 *
 * On / off: axHub has no switch per rule, so a rule turned off stays in the console's draft (marked `off`) and is left
 * out of what Save sends. Turning it on again puts it back where it was. The draft entry keeps `base`, the hub's rules
 * when it was last staged or saved, so a draft holding only off rules follows edits made on axHub itself.
 */
export const FRAME = 'approval-rules@1';
export const DRAFT_FRAME = 'approval-rules-draft@1';
export const DECISIONS = Object.freeze(['allow', 'veto', 'confirm', 'deny']);
export const HOLD_MIN = 10;
export const HOLD_MAX = 1800;
export const HOLD_DEFAULT = 90;
export const MAX_RULES = 200;
export const OPS = Object.freeze(['add', 'edit', 'remove', 'move', 'toggle', 'set', 'clear-own', 'discard', 'saved']);

const fail = (message, code = 'invalid') => Object.assign(new Error(message), { code });
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The hub's own pattern test (axHub packages/core/src/policy.ts → matchesToolPattern): `*` only, whole name. */
export function matches(pattern, name) {
  if (typeof pattern !== 'string' || typeof name !== 'string' || !pattern) return false;
  const parts = pattern.split('*');
  if (parts.length === 1) return pattern === name;
  const first = parts[0]; const last = parts[parts.length - 1];
  if (name.length < first.length + last.length || !name.startsWith(first) || !name.endsWith(last)) return false;
  let at = first.length; const end = name.length - last.length;
  for (const mid of parts.slice(1, -1)) {
    if (!mid) continue;
    const i = name.indexOf(mid, at);
    if (i < 0 || i + mid.length > end) return false;
    at = i + mid.length;
  }
  return true;
}

/** What is wrong with a rule, in plain words, or ''. The hub checks the same things again. */
export function ruleProblem(rule) {
  if (!isObj(rule)) return 'a rule is { match, policy, vetoSeconds }';
  const m = rule.match;
  if (typeof m !== 'string' || !m) return 'say which tools: a name or a pattern like build_* or *';
  if (m.length > 128) return 'the pattern is at most 128 characters';
  if (/[\s\x00-\x1f\x7f-\x9f]/.test(m)) return 'the pattern has no spaces';
  if (m === '__proto__') return 'that pattern is not allowed';
  if (rule.policy !== undefined && !DECISIONS.includes(rule.policy)) return `the decision is one of ${DECISIONS.join(', ')}`;
  if (rule.vetoSeconds !== undefined && !(Number.isInteger(rule.vetoSeconds) && rule.vetoSeconds >= HOLD_MIN && rule.vetoSeconds <= HOLD_MAX)) return `the hold is a whole number of seconds from ${HOLD_MIN} to ${HOLD_MAX}`;
  if (rule.policy === undefined && rule.vetoSeconds === undefined) return 'a rule sets a decision, a hold, or both';
  return '';
}

/** A rule with only the fields the hub takes (plus `off`); text numbers become numbers, empty fields drop out. Throws on a bad rule. */
export function cleanRule(rule) {
  const r = isObj(rule) ? rule : {};
  const out = { match: typeof r.match === 'string' ? r.match.trim() : r.match };
  if (r.policy !== undefined && r.policy !== null && r.policy !== '') out.policy = r.policy;
  if (r.vetoSeconds !== undefined && r.vetoSeconds !== null && r.vetoSeconds !== '') out.vetoSeconds = typeof r.vetoSeconds === 'string' && /^\d+$/.test(r.vetoSeconds.trim()) ? Number(r.vetoSeconds.trim()) : r.vetoSeconds;
  const bad = ruleProblem(out);
  if (bad) throw fail(bad);
  if (r.off === true) out.off = true;
  return out;
}

export function cleanRules(rules) {
  if (!Array.isArray(rules)) throw fail('rules is a list');
  if (rules.length > MAX_RULES) throw fail(`at most ${MAX_RULES} rules a service`);
  return rules.map((r, i) => { try { return cleanRule(r); } catch (e) { throw fail(`rule ${i + 1}: ${e.message}`); } });
}

const guarded = (tool) => { const a = tool?.annotations ?? {}; return a.destructive === true || a.ownerGrant === true || a.explicitApproval === true; };
/** A rule as the hub holds it (no `off`). */
const normal = (r) => ({ match: r.match, ...(r.policy !== undefined ? { policy: r.policy } : {}), ...(r.vetoSeconds !== undefined ? { vetoSeconds: r.vetoSeconds } : {}) });
/** A rule as the draft holds it (with `off`). */
const kept = (r) => ({ ...normal(r), ...(r.off ? { off: true } : {}) });
const sameRules = (a, b) => JSON.stringify((a ?? []).map(normal)) === JSON.stringify((b ?? []).map(normal));
/** The rules that are on: what the hub gets. */
export const onRules = (rules) => (rules ?? []).filter((r) => !r.off).map(normal);

/** The rule that would decide a tool (index into `rules`, off rules skipped), as the hub picks it: -1 = none. */
export function decidingIndex(rules, tool) {
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (r.off || r.policy === undefined || !matches(r.match, tool.name)) continue;
    return r.policy === 'allow' && guarded(tool) ? -1 : i;
  }
  return -1;
}

/** A tool's own entry that 'let the rules decide' would clear: never a deny, never a guarded tool. */
const clearable = (tool) => !!tool.explicit && tool.explicit !== 'deny' && !guarded(tool);

const liveRules = (service) => (Array.isArray(service?.rules) ? service.rules.filter((r) => !ruleProblem(r)).map(normal) : []);
const draftOf = (draft, ns) => (isObj(draft?.services) && isObj(draft.services[ns]) ? draft.services[ns] : null);

/**
 * The rules a draft entry stands for against the live ones. When the entry has no edits of its own beyond off rules
 * (its on rules equal its `base`) and axHub's rules moved on, the live rules win and the off rules go back in at
 * their places: an edit made on axHub is never undone by a console draft that only parks rules.
 */
export function entryRules(entry, live) {
  if (!entry || !Array.isArray(entry.rules)) return live.map(normal);
  const rules = entry.rules.map(kept);
  const base = Array.isArray(entry.base) ? entry.base.map(normal) : null;
  if (!base || sameRules(base, live) || !sameRules(onRules(rules), base)) return rules;
  const out = live.map(normal);
  rules.forEach((r, i) => { if (r.off) out.splice(Math.min(i, out.length), 0, r); });
  return out;
}

/** One service as the dialog shows it: the rules (off ones included), and what each rule decides right now. */
export function serviceView(service, entry) {
  const live = liveRules(service);
  const rules = entryRules(entry, live);
  const clearOwn = !!entry?.clearOwn;
  const tools = Array.isArray(service.tools) ? service.tools : [];
  const own = tools.filter(clearable);
  const decides = rules.map(() => []);
  for (const t of tools) {
    if (t.explicit && !(clearOwn && clearable(t))) continue; // its own entry wins
    const i = decidingIndex(rules, t);
    if (i >= 0) decides[i].push(t.name);
  }
  const counts = { allow: 0, veto: 0, confirm: 0, deny: 0 };
  for (const t of tools) if (counts[t.policy] !== undefined) counts[t.policy]++;
  const stale = !!entry?.base && !sameRules(entry.base, live) && !sameRules(onRules(entry.rules), entry.base);
  return {
    service: service.namespace, displayName: service.displayName || service.namespace, type: service.type || '', enabled: service.enabled !== false,
    tools: tools.length, own: own.length, counts, live,
    rules: rules.map((r, i) => ({ ...r, off: !!r.off, decides: decides[i].length, sample: decides[i].slice(0, 4) })),
    off: rules.filter((r) => r.off).length,
    clearOwn, stale, changed: !sameRules(onRules(rules), live) || (clearOwn && own.length > 0),
  };
}

/** The request that saves the draft on the hub: every changed rule list (on rules only), and own entries to clear. null = nothing to save. */
export function saveBody(table, draft, reason = 'Approval rules') {
  const rules = []; const changes = [];
  for (const s of table?.services ?? []) {
    const entry = draftOf(draft, s.namespace);
    if (!entry) continue;
    const want = onRules(entryRules(entry, liveRules(s)));
    if (!sameRules(want, liveRules(s))) rules.push({ service: s.namespace, rules: want });
    if (entry.clearOwn) for (const t of s.tools ?? []) if (clearable(t)) changes.push({ service: s.namespace, tool: t.name, policy: null });
  }
  if (!rules.length && !changes.length) return null;
  return { ...(changes.length ? { changes } : {}), ...(rules.length ? { rules } : {}), reason: String(reason).slice(0, 300) };
}

/**
 * One edit to the draft → the new draft's `services`. `table` is the live table (the base for a service not yet in
 * the draft). Indexes are 0-based and count off rules too. Throws { code: 'invalid' | 'not_found' } with the plain reason.
 *   add { service, rule, index? } · edit { service, index, rule } · remove { service, index } · move { service, index, to }
 *   toggle { service, index, on? } · set { service, rules?, clearOwn? } · clear-own { service, on? } · discard { service? }
 *   saved {} (after Brett's save went through: keep only the off rules, on the new base)
 */
export function stage(draftServices, table, op) {
  const o = isObj(op) ? op : {};
  if (!OPS.includes(o.op)) throw fail(`say what to do: ${OPS.join(', ')}`);
  const out = { ...(isObj(draftServices) ? draftServices : {}) };
  if (o.op === 'discard' && !o.service) {
    // dropping the draft keeps the off rules parked: they are a choice, not an unsaved edit
    for (const [ns, e] of Object.entries(out)) {
      const svc = (table?.services ?? []).find((s) => s.namespace === ns);
      const live = svc ? liveRules(svc) : [];
      const parked = entryRules(e, live).map((r, i) => [r, i]).filter(([r]) => r.off);
      if (!parked.length) { delete out[ns]; continue; }
      const rules = live.map(normal);
      for (const [r, i] of parked) rules.splice(Math.min(i, rules.length), 0, r);
      out[ns] = { rules, clearOwn: false, base: live };
    }
    return out;
  }
  if (o.op === 'saved') {
    for (const [ns, e] of Object.entries(out)) {
      const rules = (e.rules ?? []).map(kept);
      if (!rules.some((r) => r.off)) { delete out[ns]; continue; }
      out[ns] = { rules, clearOwn: false, base: onRules(rules) };
    }
    return out;
  }
  const svc = (table?.services ?? []).find((s) => s.namespace === o.service);
  if (!svc) throw fail(`no service "${o.service ?? ''}" on axHub (${(table?.services ?? []).map((s) => s.namespace).join(', ')})`, 'not_found');
  const live = liveRules(svc);
  if (o.op === 'discard') {
    const parked = entryRules(out[svc.namespace], live).map((r, i) => [r, i]).filter(([r]) => r.off);
    if (!parked.length) { delete out[svc.namespace]; return out; }
    const rules = live.map(normal);
    for (const [r, i] of parked) rules.splice(Math.min(i, rules.length), 0, r);
    out[svc.namespace] = { rules, clearOwn: false, base: live };
    return out;
  }
  const cur = isObj(out[svc.namespace]) ? out[svc.namespace] : null;
  const rules = entryRules(cur, live);
  let clearOwn = !!cur?.clearOwn;
  const at = (v, max, what = 'index') => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > max) throw fail(`${what} is a rule number from 1 to ${max + 1}`); return n; };
  if (o.op === 'add') {
    if (rules.length >= MAX_RULES) throw fail(`at most ${MAX_RULES} rules a service`);
    const rule = cleanRule(o.rule);
    // a new rule goes above a closing catch-all, where it can still decide something
    const end = rules.length && rules.at(-1).match === '*' ? rules.length - 1 : rules.length;
    rules.splice(o.index === undefined || o.index === null ? end : at(o.index, rules.length), 0, rule);
  } else if (o.op === 'edit') {
    const i = at(o.index, rules.length - 1);
    const patch = isObj(o.rule) ? o.rule : {};
    const merged = { ...rules[i] };
    for (const k of ['match', 'policy', 'vetoSeconds']) if (k in patch) { if (patch[k] === null || patch[k] === '') delete merged[k]; else merged[k] = patch[k]; }
    rules[i] = cleanRule(merged);
  } else if (o.op === 'remove') {
    rules.splice(at(o.index, rules.length - 1), 1);
  } else if (o.op === 'move') {
    const [r] = rules.splice(at(o.index, rules.length - 1), 1);
    rules.splice(at(o.to, rules.length, 'to'), 0, r);
  } else if (o.op === 'toggle') {
    const i = at(o.index, rules.length - 1);
    const on = o.on === undefined ? !!rules[i].off : o.on === true || o.on === 'on' || o.on === 'true';
    rules[i] = on ? normal(rules[i]) : { ...normal(rules[i]), off: true };
  } else if (o.op === 'set') {
    if (o.rules !== undefined) rules.splice(0, rules.length, ...cleanRules(o.rules));
    if (o.clearOwn !== undefined) clearOwn = !!o.clearOwn;
  } else if (o.op === 'clear-own') {
    clearOwn = o.on === undefined ? true : !!o.on;
  }
  // `base` keeps the hub's rules as they were when the draft was first made; a later edit leaves it (so `stale` still says axHub moved)
  const rebased = Array.isArray(cur?.base) && !sameRules(cur.base, live) && sameRules(onRules(cur.rules), cur.base);
  out[svc.namespace] = { rules: rules.map(kept), clearOwn, base: Array.isArray(cur?.base) && !rebased ? cur.base.map(normal) : live };
  return out;
}

/** approval-rules@1: what every surface reads. `live` = { hub, available, table?, message? }. */
export function view(live, draft) {
  const hold = { default: HOLD_DEFAULT, min: HOLD_MIN, max: HOLD_MAX };
  const base = { $axf: FRAME, ok: true, at: new Date().toISOString(), hub: live?.hub ?? '', decisions: DECISIONS, ops: OPS };
  if (!live?.available || !live.table) return { ...base, available: false, message: live?.message || 'axHub did not answer.', services: [], pending: 0, off: 0, draft: null, save: null, hold };
  const table = live.table;
  if (!(table.services ?? []).every((s) => Array.isArray(s.rules))) {
    return { ...base, available: false, message: 'This axHub has the policy API but not match-pattern rules yet (axHub decision 121).', services: [], pending: 0, off: 0, draft: null, save: null, hold };
  }
  const services = (table.services ?? []).map((s) => serviceView(s, draftOf(draft, s.namespace)));
  const save = saveBody(table, draft, draft?.reason || 'Approval rules');
  return {
    ...base, available: true, services,
    hold: { default: table.veto?.defaultSeconds ?? HOLD_DEFAULT, min: table.veto?.min ?? HOLD_MIN, max: table.veto?.max ?? HOLD_MAX },
    pending: services.filter((s) => s.changed).length,
    off: services.reduce((n, s) => n + s.off, 0),
    draft: save && draft ? { by: draft.by || '', at: draft.at || '', reason: draft.reason || '' } : null,
    save,
  };
}

/** One plain line a service: for the CLI, voice and toasts. */
export function lines(v) {
  if (!v.available) return [`Approval rules can't be shown: ${v.message}`];
  const out = [];
  for (const s of v.services) {
    if (!s.rules.length && !s.changed) continue;
    out.push(`${s.service}${s.changed ? ' (unsaved)' : ''}: ${s.rules.map((r, i) => `${i + 1}. ${r.match} → ${r.policy ?? 'hold only'}${r.vetoSeconds ? ` ${r.vetoSeconds} s` : ''}${r.off ? ' (off)' : ''}`).join(' · ') || 'no rules'}${s.clearOwn ? ` · clears ${s.own} own entries` : ''}`);
  }
  if (!out.length) out.push('No approval rules yet: every tool follows its own entry or its service.');
  if (v.pending) out.push(`${v.pending} service${v.pending === 1 ? '' : 's'} with unsaved rules: Brett saves them in the Passes dialog.`);
  return out;
}

/** Send the save from this browser, on Brett's own hub session. The console server never holds this power. */
export async function putRules(hub, body, { fetch: f = globalThis.fetch } = {}) {
  if (!body) return { ok: false, message: 'Nothing to save.' };
  let r;
  try { r = await f(`${hub}/auth/api/policy`, { method: 'PUT', credentials: 'include', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { return { ok: false, message: "Can't reach axHub from this browser." }; }
  if (r.status === 404) return { ok: false, code: 'not_available', message: "axHub doesn't have the policy API yet." };
  if (r.status === 401) return { ok: false, code: 'unauthenticated', message: 'Sign in to axHub in this browser first.' };
  const j = await r.json().catch(() => ({}));
  return r.ok ? { ok: true, ...j } : { ok: false, code: j?.error?.code, message: j?.error?.message || `axHub said ${r.status}` };
}
