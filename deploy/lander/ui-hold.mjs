/**
 * The lander's side of the UI Review hold (gate-rules@1 rule `ui-review`, capability ui-review@1).
 *
 * Brett (Dec 7 2026, build watchdog-support-opus-builds): an on/off switch for the UI Review gate rule, on the rule's
 * row in VPS Configuration. On: a PR with UI waits for his approval in UI Review. Off: it lands without waiting. Either
 * way every UI change reaches his phone: the UI Review plugin raises that alert on every submit (its notify.py), so
 * nothing here depends on the switch for the notification.
 *
 *   readUiReviewRule   the `ui-review` rule from the gate rule set (the gate plugin's rules.json, the same file the
 *                      CI skip gate reads): { enabled, holdOn }. No file or no rule = the default rule (on).
 *   worstState         several ui-review@1 answers (the PR, its branch, each step's branch) → the one that counts
 *   uiHoldVerdict      the rule and a state → { hold, state, why } through the gate's own evaluateRule
 *   reviewFolder       the console plugin that provides ui-review@1 (found by capability, never by folder name)
 *   makeUiHold         → { check({ b, pr, branch, steps }) }: asks the console's UI Review (that plugin's
 *                      `GET /state`) for the PR and every branch the build used. A state that cannot
 *                      be read is `unknown`, which holds while the rule says so (its default `holdOn` does).
 *
 * A hold is never a failure: the build keeps its place, no fix session starts, and it lands on the first pass after
 * the items are approved or the switch is turned off. Changes asked or rejected hold the same way (the build session
 * answers them with a new submission). Environment: AXF_LANDER_UI_HOLD=off (no hold, whatever the rule says).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as DF from '../../framework/core/data-files.mjs';
import { DEFAULT_RULES, evaluateRule } from '../../framework/core/gate-rules.mjs';

export const RULE_ID = 'ui-review';
/** Most holding first: what one PR's several answers add up to. */
export const STATE_ORDER = Object.freeze(['unknown', 'rejected', 'changes', 'waiting', 'approved', 'none']);
const FETCH_TIMEOUT_MS = 15_000;

const str = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : v == null ? '' : String(v).slice(0, n));
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const DEFAULT_RULE = DEFAULT_RULES.find((r) => r.id === RULE_ID);

const PLUGINS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../apps/console-web/plugins');
const REVIEW_SERVICE = 'service:ui-review@1';

/** The folder of the console plugin that provides ui-review@1: its folder names its routes. '' when none does. */
export function reviewFolder(dir = PLUGINS_DIR) {
  for (const f of existsSync(dir) ? readdirSync(dir).sort() : []) {
    try { if (JSON.parse(readFileSync(join(dir, f, 'plugin.json'), 'utf8')).provides?.includes(REVIEW_SERVICE)) return f; } catch { /* not a plugin */ }
  }
  return '';
}

/** Where the gate plugin keeps its rule set (gate-store.mjs: <console root>/.axf-console/plugins/gate/rules.json). */ // axf-plugin:gate
export const gateRulesFile = (s, env = process.env) => join(env.AXF_GATE_DIR || join(dirname(s.dataDir), 'plugins', 'gate'), 'rules.json');

/** The rule from a rule set document: its switch and the states that hold. Pure; a missing rule is the default. */
export function uiReviewRuleFrom(doc) {
  const r = (Array.isArray(obj(doc).rules) ? doc.rules : []).find((x) => obj(x).id === RULE_ID) || DEFAULT_RULE;
  const holdOn = Array.isArray(obj(r.settings).holdOn) ? r.settings.holdOn.filter((x) => typeof x === 'string') : [...DEFAULT_RULE.settings.holdOn];
  return { enabled: r.enabled !== false, holdOn };
}

/** The rule in force. Never throws: a file that cannot be read is the default rule (on). */
export function readUiReviewRule(s, { env = process.env } = {}) {
  let doc = null;
  try { doc = DF.readJsonSync(gateRulesFile(s, env), null); } catch { doc = null; }
  return uiReviewRuleFrom(doc);
}

/** Several ui-review@1 states → the one that holds most ('none' when there are none). */
export function worstState(states) {
  const known = (Array.isArray(states) ? states : []).map((x) => (STATE_ORDER.includes(x) ? x : 'unknown'));
  return STATE_ORDER.find((x) => known.includes(x)) || 'none';
}

/** The rule against one state → { hold, state, why }. Off = never holds. Pure. */
export function uiHoldVerdict(rule, state) {
  const r = obj(rule);
  if (r.enabled === false) return { hold: false, state, why: 'the UI Review rule is switched off' };
  const ui = state === 'none' || state === 'approved' ? '' : state;
  const v = evaluateRule({ ...DEFAULT_RULE, enabled: true, settings: { holdOn: Array.isArray(r.holdOn) ? r.holdOn : DEFAULT_RULE.settings.holdOn } }, { ui });
  return { hold: v.verdict !== 'pass', state, why: str(v.reason, 300) };
}

/** Every branch and PR whose UI Review items count for this landing: the PR, its branch and each step's branch. */
export function queriesOf({ pr, branch, steps } = {}) {
  const n = Math.floor(Number(pr)) || 0;
  const branches = [...new Set([str(branch, 200), ...(Array.isArray(steps) ? steps : []).map((x) => str(obj(x).branch, 200))].filter(Boolean))];
  const out = branches.map((br, i) => ({ branch: br, pr: i === 0 ? n : 0 }));
  if (!out.length && n) out.push({ branch: '', pr: n });
  return out;
}

/**
 * The hold the lander calls before a merge. `consoleTarget()` → { base, token } (run.mjs consoleTarget).
 * check() → { hold, state, why, rule: { enabled, holdOn } }; it never throws.
 */
export function makeUiHold({ s, consoleTarget, fetch: f = globalThis.fetch, env = process.env, pluginsDir = PLUGINS_DIR, readRule = () => readUiReviewRule(s, { env }) } = {}) {
  if (env.AXF_LANDER_UI_HOLD === 'off') return null;
  let target = null;
  let folder = null;
  const stateOf = async ({ branch, pr }) => {
    target ??= consoleTarget();
    if (!target?.base || !/^https?:\/\//.test(target.base)) return 'unknown';
    folder ??= reviewFolder(pluginsDir);
    if (!folder) return 'unknown'; // no plugin answers for ui-review@1 here: the state cannot be read
    try {
      const q = `branch=${encodeURIComponent(branch)}&pr=${pr ? encodeURIComponent(String(pr)) : ''}`;
      const r = await f(`${target.base}/api/plugins/${folder}/state?${q}`, { redirect: 'error', headers: { 'User-Agent': 'axf-lander', ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!r.ok) return 'unknown';
      const j = await r.json();
      return STATE_ORDER.includes(j?.state) ? j.state : 'unknown';
    } catch { return 'unknown'; }
  };
  return {
    async check({ pr, branch, steps } = {}) {
      let rule; try { rule = readRule(); } catch { rule = uiReviewRuleFrom(null); }
      if (!rule.enabled) return { ...uiHoldVerdict(rule, 'none'), rule };
      const qs = queriesOf({ pr, branch, steps });
      const states = [];
      for (const q of qs) states.push(await stateOf(q));
      return { ...uiHoldVerdict(rule, worstState(states)), rule };
    },
  };
}
