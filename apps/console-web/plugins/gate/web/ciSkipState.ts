/**
 * The CI skip gate (ci-skip@1, main-hold@1, the rule set's `ciSkip` section, framework/spec/CI-SKIP.md, MAIN-HOLD.md,
 * GATE.md): one read of the hold on main, the skip records and the rule switches, shared by VPS Configuration → CI skip
 * (CiSkipTab), the console-control targets (`setting:vps.ciSkip.enabled | <rule>.on | <rule>.decide`, registered at
 * start so voice and remote callers reach them with the tab closed) and the `vps.ci-skip.*` actions.
 * REST under /api/plugins/gate/ci-skip: GET skips, hold, rules; POST decide {id, decision: approve | deny} (Brett's own
 * signed-in click only: the server refuses the console token, sessions and agents, and this client refuses a press no
 * person made); POST rules {enabled?, rules: {<id>: {on?, decide?}}, reason} for the switches.
 */
import type { AxfRuntime } from '@console/axf/core';
import { controlRegistry } from '@console/axf/react';
import { gateCall, showTab } from './api';

export type HoldState = 'clear' | 'watching' | 'red' | 'fixing' | 'patched';
export interface MainHold {
  state: HoldState; since?: string;
  skip?: { build?: string; pr?: string | number | null; mergeSha?: string } | null;
  redSha?: string; patchedSha?: string;
  fix?: { session?: string; build?: string; startedAt?: string; attempts?: number } | null;
  repull?: { requiredSince?: string; done?: string[] } | null;
}
export type SkipVerdict = 'skip' | 'no' | 'ask';
/** ci-skip-record@1 (normSkipRecord). */
export interface SkipRecord { id: string; build: string; pr: number | null; rule: string; verdict: SkipVerdict; decidedBy: string; at: string; headSha?: string; mainSha?: string; reasons?: string[] }
export type Decide = 'ask' | 'auto';
export interface CiSkipRuleSetting { on?: boolean; decide?: Decide; [k: string]: unknown }
export interface CiSkipSection { enabled: boolean; rules: Record<string, CiSkipRuleSetting>; holdMainUntilGreen?: boolean; fixForwardModel?: string; repullAfterPatch?: boolean }

/** The starting rules (gate-rules.json ciSkipRules) with their words; a rule the server adds later shows by its id. */
export const RULE_WORDS: Record<string, { title: string; line: string }> = {
  'docs-only': { title: 'Docs only', line: 'Every changed file is a document. One file of any other kind and CI decides.' },
  'last-step-only-failure': { title: 'Only the last step failed', line: 'Every earlier step passed CI and the only red checks fail on files the last step changed (the case of PR 945).' },
};
export const ruleTitle = (id: string) => RULE_WORDS[id]?.title ?? id;
export const DEFAULT_RULES = Object.keys(RULE_WORDS);

export const HOLD_WORDS: Record<HoldState, { tone?: 'success' | 'warning' | 'danger' | 'accent'; line: string }> = {
  clear: { tone: 'success', line: 'Main is green. Builds build and land.' },
  watching: { tone: 'warning', line: 'A CI skip merged and CI on main has not answered yet. Nothing new builds or lands until main is green.' },
  red: { tone: 'danger', line: 'CI on main failed after a skip. A Fable fix-forward session is wanted; nothing else builds or lands.' },
  fixing: { tone: 'accent', line: 'A fix-forward session is on main. Nothing else builds or lands until it is green.' },
  patched: { tone: 'success', line: 'Main is green again. Every open build merges main before it continues or lands.' },
};
export const VERDICT_WORDS: Record<SkipVerdict, { label: string; tone?: 'success' | 'warning' | 'danger' }> = {
  ask: { label: 'Waiting for you', tone: 'warning' },
  skip: { label: 'Landed without CI', tone: 'success' },
  no: { label: 'CI decides', tone: undefined },
};

const asList = (j: Record<string, unknown>): SkipRecord[] => {
  const v = j.items ?? j.skips ?? j.records;
  return Array.isArray(v) ? (v as SkipRecord[]) : [];
};
const asHold = (j: Record<string, unknown>): MainHold => ((j.hold && typeof j.hold === 'object' ? j.hold : j) as MainHold);
const asSection = (j: Record<string, unknown>): CiSkipSection => {
  const s = (j.ciSkip && typeof j.ciSkip === 'object' ? j.ciSkip : j) as Partial<CiSkipSection>;
  const rules: Record<string, CiSkipRuleSetting> = {};
  for (const id of [...DEFAULT_RULES, ...Object.keys(s.rules ?? {})]) rules[id] = { on: true, decide: 'ask', ...(s.rules?.[id] ?? {}) };
  return { ...s, enabled: s.enabled !== false, rules };
};

export interface CiSkip { hold: MainHold | null; skips: SkipRecord[]; rules: CiSkipSection | null; errors: string[] }
let cache: CiSkip = { hold: null, skips: [], rules: null, errors: [] };
const listeners = new Set<(c: CiSkip) => void>();
const keep = (c: CiSkip) => { cache = c; for (const l of listeners) l(c); return c; };
export const cachedCiSkip = () => cache;
export function onCiSkip(l: (c: CiSkip) => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }

const NOT_YET = 'The CI skip routes are not on this server yet.';
const why = (e: unknown) => { const m = (e as Error)?.message ?? String(e); return /not found/i.test(m) ? NOT_YET : m; };

/** Read all three; a part that fails keeps its last value and names the failure. */
export async function loadCiSkip(): Promise<CiSkip> {
  const [h, s, r] = await Promise.allSettled([gateCall('ci-skip/hold'), gateCall('ci-skip/skips'), gateCall('ci-skip/rules')]);
  const errors = [...new Set([h, s, r].filter((x): x is PromiseRejectedResult => x.status === 'rejected').map((x) => why(x.reason)))];
  return keep({
    hold: h.status === 'fulfilled' ? asHold(h.value) : cache.hold,
    skips: s.status === 'fulfilled' ? asList(s.value) : cache.skips,
    rules: r.status === 'fulfilled' ? asSection(r.value) : cache.rules,
    errors,
  });
}

/** Is a person tapping right now? A remote press (console-control, voice) has no user activation and is refused here. */
export function personTapping(): boolean {
  const a = (globalThis.navigator as { userActivation?: { isActive?: boolean } } | undefined)?.userActivation;
  return a ? a.isActive === true : true;
}
export const NOT_A_TAP = 'Approve and Deny need your own tap on the button.';

/** Approve or deny one skip waiting for a decision. Only a person's tap; the server checks it is Brett's session. */
export async function decideSkip(id: string, decision: 'approve' | 'deny'): Promise<void> {
  if (!personTapping()) throw new Error(NOT_A_TAP);
  try { await gateCall('ci-skip/decide', 'POST', { id, decision }); } catch (e) { throw new Error(why(e)); }
  await loadCiSkip();
}

/** Change the gate's switch or one rule's on/off or ask/auto. */
export async function setCiSkip(patch: { enabled?: boolean; rule?: string; on?: boolean; decide?: Decide }, by = 'the CI skip tab'): Promise<CiSkipSection | null> {
  const body: Record<string, unknown> = {};
  let what = '';
  if (patch.enabled !== undefined) { body.enabled = patch.enabled; what = `CI skip gate ${patch.enabled ? 'on' : 'off'}`; }
  if (patch.rule) {
    const one: CiSkipRuleSetting = {};
    if (patch.on !== undefined) one.on = patch.on;
    if (patch.decide) one.decide = patch.decide;
    body.rules = { [patch.rule]: one };
    what = `${ruleTitle(patch.rule)}: ${patch.on !== undefined ? (patch.on ? 'on' : 'off') : patch.decide === 'auto' ? 'decides by itself' : 'asks first'}`;
  }
  body.reason = { title: what, description: `Changed from ${by} (VPS Configuration → CI skip).` };
  try { await gateCall('ci-skip/rules', 'POST', body); } catch (e) { throw new Error(why(e)); }
  return (await loadCiSkip()).rules;
}

export const holdLine = (h: MainHold | null) => {
  if (!h) return 'The hold on main is not known yet.';
  const skip = h.skip?.build ? ` Skipped: ${h.skip.pr ? `#${h.skip.pr} ` : ''}${h.skip.build}.` : '';
  const fix = h.fix?.session ? ` Fix session: ${h.fix.session}.` : '';
  return `Main: ${h.state}. ${HOLD_WORDS[h.state]?.line ?? ''}${skip}${fix}`;
};

const onOff = (v: unknown) => v === true || v === 'on' || v === 'true' || v === 1;

export function registerCiSkip(rt: AxfRuntime): void {
  const T = 'CI skip';
  const reg = controlRegistry(rt);
  const open = () => { rt.navigate('gate'); showTab('ci-skip'); };
  reg.register({
    address: 'setting:vps.ciSkip.enabled', kind: 'setting', label: 'CI skip gate on / off', detail: 'Off: no build ever lands without CI.',
    keywords: ['vps configuration', 'ci skip', 'skip ci', 'land without ci'], get: () => cache.rules?.enabled ?? null,
    set: async (v: unknown) => (await setCiSkip({ enabled: onOff(v) }, 'a console-control call'))?.enabled ?? null, open,
  });
  for (const id of DEFAULT_RULES) {
    reg.register({
      address: `setting:vps.ciSkip.${id}.on`, kind: 'setting', label: `CI skip: ${ruleTitle(id).toLowerCase()} on / off`, detail: RULE_WORDS[id]?.line ?? id,
      keywords: ['vps configuration', 'ci skip', id], get: () => cache.rules?.rules[id]?.on ?? null,
      set: async (v: unknown) => (await setCiSkip({ rule: id, on: onOff(v) }, 'a console-control call'))?.rules[id]?.on ?? null, open,
    });
    reg.register({
      address: `setting:vps.ciSkip.${id}.decide`, kind: 'setting', label: `CI skip: ${ruleTitle(id).toLowerCase()} asks or decides`, detail: 'ask = Brett decides each case; auto = the gate decides by itself when the rule matches.',
      keywords: ['vps configuration', 'ci skip', id, 'ask', 'auto'], get: () => cache.rules?.rules[id]?.decide ?? null,
      set: async (v: unknown) => (await setCiSkip({ rule: id, decide: String(v) === 'auto' ? 'auto' : 'ask' }, 'a console-control call'))?.rules[id]?.decide ?? null, open,
    });
  }
  void loadCiSkip().catch(() => { /* the server part may be off: the targets answer null */ });
  rt.actions.register('vps.ci-skip.open', open, { label: 'Open the CI skip gate', effect: 'navigate' });
  rt.actions.register('vps.ci-skip.status', () => {
    void loadCiSkip().then((c) => {
      const waiting = c.skips.filter((s) => s.verdict === 'ask').length;
      rt.toast(`${holdLine(c.hold)}${waiting ? ` ${waiting} skip${waiting === 1 ? '' : 's'} waiting for a decision.` : ''}`, c.hold && c.hold.state !== 'clear' ? 'warning' : 'info', T);
    }, (e: Error) => rt.toast(e.message, 'danger', T));
  }, { label: 'Where the CI skip gate and main stand', effect: 'read' });
  // Approve / Deny: a person's own tap only (stays out of the console catalog, refused for remote callers)
  rt.actions.register('vps.ci-skip.decide', ([id = '', decision = '']) => {
    if (!id || (decision !== 'approve' && decision !== 'deny')) { rt.toast('Say a skip and approve or deny, for example vps.ci-skip.decide:<id>:approve.', 'warning', T); return; }
    void decideSkip(id, decision).then(() => rt.toast(`${decision === 'approve' ? 'Approved' : 'Denied'}: ${id}.`, 'success', T), (e: Error) => rt.toast(e.message, 'danger', T));
  }, { label: 'Approve or deny a CI skip', params: true, searchable: false, personOnly: true, effect: 'write' });
}
