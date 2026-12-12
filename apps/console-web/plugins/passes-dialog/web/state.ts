/**
 * Passes: one shared store for the dialog, the banner count, the actions and the console-control targets.
 *
 *   approval rules   this plugin's server (`rules`, `rules/stage`): axHub's rules read with the hub token, edits staged
 *                    in a draft. Save goes from this browser straight to axHub on Brett's own hub session, only from a
 *                    real click (saveRules); no command, session or voice can save.
 *   veto passes      this plugin's server (`veto-passes`, `/grant`, `/revoke`) over the control@1 runner. A grant from
 *                    Brett's own browser starts at once; from anyone else it waits for him (the runner decides).
 *   axHub passes     the hub's `/auth/api/passes` through the console's hub-pages relay, which takes only Brett's
 *                    browser. Granting one is personOnly (his tap in the dialog); revoking is a command.
 *
 * Actions (each a console-control@1 function: REST /api/console-control, MCP console_control_*, `axf console`, voice):
 *   passes.open (voice "open passes") · passes.show:<rules|passes> · passes.status · passes.refresh
 *   passes.rules.add:<service>:<match>:<decision>[:<seconds>] · passes.rules.edit:<service>:<n>:<field>:<value>
 *   passes.rules.move:<service>:<n>:<to> · passes.rules.on|off:<service>:<n> · passes.rules.remove:<service>:<n>
 *   passes.rules.discard[:<service>] · passes.veto.grant[:<minutes>[:<scope>]] · passes.veto.revoke[:<scope>]
 *   passes.hub.revoke:<id>
 * personOnly (Brett's own tap): passes.hub.grant (the dialog's form). Saving rules is not an action at all.
 */
import { useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { ownerFetch, pluginFetch } from '@console/plugins';
import { hubGet, hubPost } from '@console/hubPages/api';
import { COUNTER, DIALOG, FOLDER, GO_PASS_URL, activeCount, clampMinutes, isTab, type HubPasses, type Tab, type VetoAnswer, type VetoStatus } from './core';
import { lines, putRules, type ApprovalRules, type StageOp } from './rules-core.mjs';

const T = 'Passes';
const POLL_MS = 30_000;

export const OWNER_ONLY = 'Only Brett saves approval rules, with his own click in his signed-in console.';
export const SIGN_IN_FIRST = 'Sign in to axHub, then press Save again. The draft is kept.';

/* ---------------------------------------------------------------- the store */

/** A question the dialog asks before a delete or a revoke (never the browser's confirm(): the phone's WebView can't draw it). */
export type Ask =
  | { kind: 'remove-rule'; service: string; index: number; label: string }
  | { kind: 'revoke-veto'; scope: string; label: string }
  | { kind: 'revoke-hub'; id: string; label: string };
export interface PassesState {
  rules: ApprovalRules | null; rulesError: string;
  veto: VetoStatus | null; vetoError: string;
  hub: HubPasses | null; hubError: string;
  tab: Tab; at: number;
  /** the dialog's own state, driven the same way by its buttons, its row menus and remote commands */
  ask: Ask | null; editing: { service: string; index: number } | null; adding: boolean; granting: boolean;
}
let st: PassesState = { rules: null, rulesError: '', veto: null, vetoError: '', hub: null, hubError: '', tab: 'rules', at: 0, ask: null, editing: null, adding: false, granting: false };
const subs = new Set<() => void>();
let runtime: AxfRuntime | null = null;
function emit(p: Partial<PassesState>) {
  st = { ...st, ...p, at: Date.now() };
  runtime?.setBadge(COUNTER, activeCount(st.veto, st.hub));
  subs.forEach((f) => f());
}
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const snapshot = () => st;
export function usePasses(): PassesState { return useSyncExternalStore(subscribe, snapshot, snapshot); }
export function setTab(tab: Tab) { if (isTab(tab) && tab !== st.tab) emit({ tab }); }
export function setUi(p: Partial<Pick<PassesState, 'ask' | 'editing' | 'adding' | 'granting'>>) { emit(p); }

/* ---------------------------------------------------------------- approval rules */

async function rulesCall(path: string, init: RequestInit = {}): Promise<ApprovalRules> {
  // Brett's own session first (so canSave is his), then the console token like every other caller
  const r = await ownerFetch(FOLDER, path, init);
  let j: ApprovalRules & { ok?: boolean; message?: string };
  try { j = await r.json(); } catch { throw new Error(r.status === 404 ? 'The Passes plugin is off or its server part is not running.' : `The console answered ${r.status}.`); }
  if (!j.ok) throw new Error(String(j.message || `The console answered ${r.status}.`));
  return j;
}
export async function loadRules(): Promise<ApprovalRules | null> {
  try { const v = await rulesCall('rules'); emit({ rules: v, rulesError: '' }); return v; }
  catch (e) { emit({ rulesError: (e as Error).message }); return null; }
}
export async function stageRule(op: StageOp): Promise<ApprovalRules> {
  const v = await rulesCall('rules/stage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(op) });
  emit({ rules: v, rulesError: '' });
  return v;
}

/** A real click by the person at this screen: a console-control press (el.click()) or a scripted event is not one. */
export const ownClick = (e: { nativeEvent?: Event; isTrusted?: boolean } | undefined): boolean => !!e && (e.nativeEvent ? e.nativeEvent.isTrusted === true : e.isTrusted === true);
export const hubSignInUrl = (hub: string, back: string = globalThis.location?.href ?? '/'): string => `${hub.replace(/\/+$/, '')}/auth/login?rd=${encodeURIComponent(back)}`;
export class SaveError extends Error {
  code: 'owner' | 'signin' | 'refused';
  constructor(message: string, code: SaveError['code']) { super(message); this.name = 'SaveError'; this.code = code; }
}

/** Save the draft on axHub: only from Brett's own click, sent from this browser on his hub session. */
export async function saveRules(click: { nativeEvent?: Event; isTrusted?: boolean } | undefined): Promise<ApprovalRules> {
  if (!ownClick(click)) throw new SaveError(OWNER_ONLY, 'owner');
  const cur = await rulesCall('rules');
  if (!cur.canSave) throw new SaveError(`Not saved: this page is not on your axHub sign-in. ${SIGN_IN_FIRST}`, 'signin');
  if (!cur.save) return cur;
  const r = await putRules(cur.hub, cur.save);
  if (!r.ok) throw r.code === 'unauthenticated' ? new SaveError(`Not saved: your axHub session is missing or has run out here. ${SIGN_IN_FIRST}`, 'signin') : new SaveError(`Not saved: ${r.message || 'axHub refused.'}`, 'refused');
  return stageRule({ op: 'saved' });
}

/* ---------------------------------------------------------------- veto passes (console) */

export async function loadVeto(): Promise<VetoStatus | null> {
  try {
    const r = await pluginFetch(FOLDER, 'veto-passes');
    const j = (await r.json().catch(() => ({ ok: false, message: `The console answered ${r.status}.` }))) as VetoStatus;
    emit(j.ok ? { veto: j, vetoError: '' } : { vetoError: j.message ?? `The console answered ${r.status}.` });
    return j.ok ? j : null;
  } catch (e) { emit({ vetoError: (e as Error).message }); return null; }
}
async function vetoPost(path: string, body: unknown, owner: boolean): Promise<VetoAnswer> {
  const f = owner ? ownerFetch : pluginFetch;
  const r = await f(FOLDER, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const a = (await r.json().catch(() => ({ ok: false, message: `The console answered ${r.status}.` }))) as VetoAnswer;
  void loadVeto();
  return a;
}
/**
 * Start a veto pass. `own` = Brett's own tap in the dialog: it goes out on his session, so it starts at once. Actions
 * (remote commands run in this browser) send the console token instead, so the runner files a request for him.
 */
export const vetoGrant = (scope: string, minutes: number, reason: string, own = false) => vetoPost('veto-passes/grant', { scope, minutes, reason }, own);
export const vetoRevoke = (scope: string) => vetoPost('veto-passes/revoke', { scope }, true);

/* ---------------------------------------------------------------- axHub passes (through the hub-pages relay) */

export async function loadHub(): Promise<HubPasses | null> {
  try { const h = await hubGet<HubPasses>('/auth/api/passes'); emit({ hub: h, hubError: '' }); return h; }
  catch (e) { emit({ hubError: (e as Error).message || 'axHub passes could not be read.' }); return null; }
}
export async function hubGrant(body: { service: string; scope?: string[]; tools?: string[]; minutes: number; reason: string }): Promise<string> {
  const r = await hubPost<{ message?: string }>('/auth/api/passes', body);
  void loadHub();
  return r.message || 'Pass on.';
}
export async function hubRevoke(id: string): Promise<string> {
  const r = await hubPost<{ message?: string }>(`/auth/api/passes/${encodeURIComponent(id)}/revoke`, {});
  void loadHub();
  return r.message || 'Pass ended.';
}

/* ---------------------------------------------------------------- refresh + the poll behind the banner count */

export async function refreshAll(): Promise<void> { await Promise.all([loadRules(), loadVeto(), loadHub()]); }
let timer: ReturnType<typeof setInterval> | null = null;
function startPoll() {
  if (timer) return;
  void loadVeto(); void loadHub();
  timer = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState === 'visible') { void loadVeto(); void loadHub(); } }, POLL_MS);
}

/** One line for voice and toasts. */
export function statusLine(s: PassesState = st): string {
  const on = (s.veto?.items ?? []).filter((x) => x.active);
  const ask = (s.veto?.items ?? []).filter((x) => x.pending);
  const hub = (s.hub?.active ?? []);
  const parts = [
    on.length ? `Console: ${on.map((x) => x.text).join(' ')}` : 'No console veto pass is on.',
    ask.length ? `${ask.length} waiting for Brett.` : '',
    hub.length ? `axHub: ${hub.length} pass${hub.length === 1 ? '' : 'es'} on (${hub.map((p) => p.title).join(', ')}).` : (s.hubError ? '' : 'No axHub pass is on.'),
    s.rules?.available ? `Approval rules: ${s.rules.services.reduce((n, x) => n + x.rules.length, 0)}${s.rules.off ? `, ${s.rules.off} off` : ''}${s.rules.pending ? `, ${s.rules.pending} service${s.rules.pending === 1 ? '' : 's'} unsaved` : ''}.` : '',
  ];
  return parts.filter(Boolean).join(' ');
}

/* ---------------------------------------------------------------- actions */

export function openPasses(rt: AxfRuntime, tab?: string) {
  if (isTab(tab)) setTab(tab);
  rt.openDialog(DIALOG);
  void refreshAll();
}

export function registerPasses(rt: AxfRuntime): void {
  runtime = rt;
  startPoll();
  const ok = (text: string) => rt.toast(text, 'success', T);
  const failed = (e: unknown) => rt.toast((e as Error)?.message ?? String(e), 'danger', T);
  const said = (a: VetoAnswer) => rt.toast(a.ok ? (a.text ?? 'Done.') : `${a.code ?? 'failed'}: ${a.message ?? ''}`, a.ok ? (a.approval?.required ? 'warning' : 'success') : 'danger', T);
  const staged = (p: Promise<ApprovalRules>, what: string) => { void p.then(() => ok(`${what} Staged: Brett saves it in the Passes dialog.`), failed); };
  const n0 = (n: string) => Number(n) - 1;
  const A = rt.actions;
  A.register('passes.open', () => openPasses(rt), { label: 'Open passes', effect: 'navigate' });
  A.register('passes.show', ([tab]) => openPasses(rt, tab), { label: 'Open the Passes dialog on a tab (rules or passes)', params: true, effect: 'navigate' });
  A.register('passes.go-pass', () => { window.open(GO_PASS_URL, '_blank', 'noopener,noreferrer'); }, { label: "Open axHub's Go pass page", effect: 'navigate' });
  A.register('passes.status', () => { void refreshAll().then(() => rt.toast(statusLine(), 'info', T)); }, { label: 'Which passes are on', effect: 'read' });
  A.register('passes.refresh', () => { void refreshAll(); }, { label: 'Refresh the passes and approval rules', effect: 'read' });
  A.register('passes.rules.new', () => { openPasses(rt, 'rules'); setUi({ adding: true, editing: null }); }, { label: 'Add a rule (opens the form)', effect: 'navigate' });
  A.register('passes.veto.new', () => { openPasses(rt, 'passes'); setUi({ granting: true }); }, { label: 'Grant a pass (opens the form)', effect: 'navigate' });
  A.register('passes.rules.editor', ([service = '', n = '']) => {
    if (!service || !n) return;
    openPasses(rt, 'rules'); setUi({ editing: { service, index: n0(n) }, adding: false });
  }, { label: 'Edit an approval rule (opens its fields)', params: true, effect: 'navigate' });
  A.register('passes.ask', ([kind = '', a = '', b = '']) => {
    // the dialog's question before a delete or a revoke; the answer is a tap on Yes in the dialog
    if (kind === 'remove-rule' && a && b) setUi({ ask: { kind, service: a, index: n0(b), label: `Remove rule ${b} of ${a}?` } });
    else if (kind === 'revoke-veto') setUi({ ask: { kind, scope: a || 'all', label: `End the console veto pass for ${a || 'all'} now?` } });
    else if (kind === 'revoke-hub' && a) setUi({ ask: { kind, id: a, label: `End the axHub pass ${st.hub?.active.find((p) => p.id === a)?.title ?? a} now?` } });
  }, { label: 'Ask before removing a rule or ending a pass', params: true, effect: 'navigate' });
  A.register('passes.rules.status', () => { void loadRules().then((v) => rt.toast(v ? lines(v).join(' ') : st.rulesError, v ? 'info' : 'danger', T)); }, { label: 'What the approval rules are', effect: 'read' });
  A.register('passes.rules.add', ([service = '', match = '', policy = '', seconds = '']) => {
    if (!service || !match || !policy) { rt.toast('Say a service, a match and a decision, for example passes.rules.add:vps:run:veto:60.', 'warning', T); return; }
    staged(stageRule({ op: 'add', service, rule: { match, ...(policy === 'hold' ? {} : { policy }), ...(seconds ? { vetoSeconds: seconds } : {}) } as never }), `${service}: ${match} → ${policy}.`);
  }, { label: 'Add an approval rule', params: true, effect: 'write' });
  A.register('passes.rules.edit', ([service = '', n = '', field = '', value = '']) => {
    if (!service || !n || !['match', 'policy', 'vetoSeconds'].includes(field)) { rt.toast('Say a service, a rule number, a field (match, policy, vetoSeconds) and a value.', 'warning', T); return; }
    staged(stageRule({ op: 'edit', service, index: n0(n), rule: { [field]: value } }), `${service} rule ${n}: ${field} ${value || 'cleared'}.`);
  }, { label: 'Change an approval rule', params: true, effect: 'write' });
  A.register('passes.rules.move', ([service = '', n = '', to = '']) => {
    if (!service || !n || !to) { rt.toast('Say a service, a rule number and its new place.', 'warning', T); return; }
    staged(stageRule({ op: 'move', service, index: n0(n), to: n0(to) }), `${service} rule ${n} moved to ${to}.`);
  }, { label: 'Move an approval rule', params: true, effect: 'write' });
  for (const on of [true, false]) {
    A.register(`passes.rules.${on ? 'on' : 'off'}`, ([service = '', n = '']) => {
      if (!service || !n) { rt.toast('Say a service and a rule number.', 'warning', T); return; }
      staged(stageRule({ op: 'toggle', service, index: n0(n), on }), `${service} rule ${n} ${on ? 'on' : 'off'}.`);
    }, { label: `Turn an approval rule ${on ? 'on' : 'off'}`, params: true, effect: 'write' });
  }
  A.register('passes.rules.remove', ([service = '', n = '']) => {
    if (!service || !n) { rt.toast('Say a service and a rule number.', 'warning', T); return; }
    staged(stageRule({ op: 'remove', service, index: n0(n) }), `${service} rule ${n} removed.`);
  }, { label: 'Remove an approval rule', params: true, effect: 'destructive' });
  A.register('passes.rules.discard', ([service = '']) => {
    void stageRule({ op: 'discard', ...(service ? { service } : {}) }).then(() => ok('Draft dropped. axHub was never changed.'), failed);
  }, { label: 'Drop the approval rules draft', params: true, effect: 'write' });
  A.register('passes.veto.grant', ([minutes = '', scope = 'all']) => {
    void vetoGrant(scope || 'all', clampMinutes(minutes || 30, st.veto?.maxMinutes), 'asked for from the Passes dialog actions').then(said, failed);
  }, { label: 'Start a veto pass (waits for Brett unless he asks)', params: true, effect: 'write' });
  A.register('passes.veto.revoke', ([scope = 'all']) => { void vetoRevoke(scope || 'all').then(said, failed); }, { label: 'End a veto pass', params: true, effect: 'write' });
  A.register('passes.hub.revoke', ([id = '']) => {
    if (!id) { rt.toast('Say which axHub pass (its id).', 'warning', T); return; }
    void hubRevoke(id).then(ok, failed);
  }, { label: 'End an axHub pass', params: true, effect: 'write' });
  // personOnly: an axHub pass skips the veto for real calls, so only Brett's own tap in the dialog starts one
  A.register('passes.hub.grant', ([minutes = '30', service = 'axf-console', scope = '']) => {
    void hubGrant({ service, ...(scope ? { scope: scope.split(',') } : {}), minutes: clampMinutes(minutes, st.hub?.minutes.max ?? 240), reason: 'Started from the Passes dialog' }).then(ok, failed);
  }, { label: 'Start an axHub pass', params: true, searchable: false, personOnly: true, effect: 'write' });
}
