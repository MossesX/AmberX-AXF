/**
 * The Passes dialog (Brett, Dec 12 2026: "just make a little dialogue for it"): axHub's approval rules and the passes,
 * in two tabs, with its own toolbar.
 *
 *   Approval rules  per axHub service an ordered list: which tools (a name or a pattern with *), the decision (allow,
 *                   veto, confirm, deny) and how long a veto holds; add, edit, reorder, turn on / off, remove (asks
 *                   first). Every edit is a draft; Save sends it from this browser on Brett's own hub session, only
 *                   from his own click.
 *   Passes          the console's veto passes (control-pass@1) and axHub's timed passes: what each covers, who started
 *                   it, when, time left; start one, end one (asks first). A link to axHub's Go pass page.
 *
 * Right-click (or long-press) on a rule or a pass shows only that row's actions (ctx.tsx). Text wraps; on a phone the
 * rows stack. Every button is a framework control, so each is a console-control@1 target too.
 */
import { useEffect, useState, type MouseEvent } from 'react';
import { Button, Chip, Note, PageToolbar, SelectField, Switch, TabGroup, TextField, useRuntime } from '@console/axf/react';
import { ContextRoot } from './ctx';
import { GO_PASS_URL, clampMinutes, countdown, hubCovers, patternList, rel, type Tab } from './core';
import { ruleProblem, type ApprovalRules, type Decision, type RuleView, type ServiceView, type StageOp } from './rules-core.mjs';
import { SaveError, hubGrant, hubRevoke, hubSignInUrl, refreshAll, saveRules, setTab, setUi, stageRule, usePasses, vetoGrant, vetoRevoke } from './state';

const T = 'Passes';
const DECISION_LABEL: Record<Decision, string> = { allow: 'Allow: runs at once', veto: 'Veto: runs after the hold unless denied', confirm: 'Confirm: waits for Brett', deny: 'Deny: never runs' };
const RULE_OPTIONS = [...(Object.keys(DECISION_LABEL) as Decision[]).map((value) => ({ value, label: DECISION_LABEL[value] })), { value: '', label: 'Hold length only' }];
const TONE: Record<Decision, 'success' | 'warning' | 'accent' | 'danger'> = { allow: 'success', veto: 'warning', confirm: 'accent', deny: 'danger' };

function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!on) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [on]);
  return now;
}

/** The rule a form describes, as the hub takes it, and what is wrong with it in plain words. */
function formRule(match: string, policy: string, seconds: string) {
  const s = seconds.trim();
  const rule = { match: match.trim(), ...(policy ? { policy } : {}), ...(s ? { vetoSeconds: /^\d+$/.test(s) ? Number(s) : s } : {}) };
  return { rule, problem: ruleProblem(rule) };
}

/* ---------------------------------------------------------------- the toolbar */

function Toolbar({ busy, onRefresh }: { busy: boolean; onRefresh: () => void }) {
  // the toolbar is the page-scoped asset assets/toolbar/passes-dialog.json (page-toolbar@1); this bar is drawn only
  // while that asset can't be read
  const fallback = (
    <div className="axp-passes-dialog__bar" role="toolbar" aria-label="Passes" data-axf-toolbar="passes.dialog">
      <Button id="passes-refresh" size="sm" icon="refresh" busy={busy} onClick={onRefresh}>Refresh</Button>
      <Button id="passes-grant" size="sm" icon="key" onClick={() => { setTab('passes'); setUi({ granting: true }); }}>Grant pass</Button>
      <Button id="passes-add-rule" size="sm" icon="plus" onClick={() => { setTab('rules'); setUi({ adding: true, editing: null }); }}>Add rule</Button>
      <Button id="passes-go-pass" size="sm" tone="ghost" icon="external" onClick={() => window.open(GO_PASS_URL, '_blank', 'noopener,noreferrer')}>Go pass on axHub</Button>
    </div>
  );
  return <PageToolbar view="passes" slot="dialog" label="Passes" className="axp-passes-dialog__bar" fallback={fallback} />;
}

/** The question before a delete or a revoke, answered in the dialog. */
function AskBox({ onYes }: { onYes: () => void }) {
  const { ask } = usePasses();
  if (!ask) return null;
  return (
    <Note tone="warning">
      <div className="axp-passes-dialog__ask" data-ask={ask.kind}>
        <span>{ask.label}</span>
        <span className="axp-passes-dialog__row-actions">
          <Button id="passes-ask-yes" size="sm" tone="danger" icon="check" onClick={onYes}>Yes</Button>
          <Button id="passes-ask-cancel" size="sm" icon="x" onClick={() => setUi({ ask: null })}>Cancel</Button>
        </span>
      </div>
    </Note>
  );
}

/* ---------------------------------------------------------------- approval rules */

function RuleFields({ prefix, hold, match, setMatch, policy, setPolicy, seconds, setSeconds, problem }: {
  prefix: string; hold: ApprovalRules['hold']; match: string; setMatch: (v: string) => void; policy: string; setPolicy: (v: string) => void; seconds: string; setSeconds: (v: string) => void; problem: string;
}) {
  return (
    <div className="axp-passes-dialog__fields">
      <TextField label={`${prefix}: tools`} mono value={match} onChange={setMatch} placeholder="build_*" hint="A tool name, or a pattern: * is anything." error={match && problem ? problem : undefined} />
      <SelectField label={`${prefix}: decision`} value={policy} options={RULE_OPTIONS} onChange={setPolicy} />
      <TextField label={`${prefix}: hold (seconds)`} type="number" value={seconds} onChange={setSeconds} placeholder={String(hold.default)} hint={`${hold.min} to ${hold.max}. Empty: ${hold.default}.`} />
    </div>
  );
}

function RuleEditor({ service, rule, index, hold, busy, run }: { service: ServiceView; rule: RuleView; index: number; hold: ApprovalRules['hold']; busy: boolean; run: (op: StageOp, done: string) => void }) {
  const [match, setMatch] = useState(rule.match);
  const [policy, setPolicy] = useState<string>(rule.policy ?? '');
  const [seconds, setSeconds] = useState(rule.vetoSeconds ? String(rule.vetoSeconds) : '');
  const { problem } = formRule(match, policy, seconds);
  const n = index + 1;
  return (
    <div className="axp-passes-dialog__edit" data-axf-target={`setting:passes.rules.${service.service}.${n}`}>
      <RuleFields prefix={`Rule ${n}`} hold={hold} match={match} setMatch={setMatch} policy={policy} setPolicy={setPolicy} seconds={seconds} setSeconds={setSeconds} problem={problem} />
      <div className="axp-passes-dialog__row-actions">
        <Button id={`passes-rule-${service.service}-${n}-update`} size="sm" tone="primary" icon="check" disabled={busy || !!problem}
          onClick={() => { run({ op: 'edit', service: service.service, index, rule: { match: match.trim(), policy: policy || null, vetoSeconds: seconds.trim() || null } }, `Rule ${n} changed in the draft.`); setUi({ editing: null }); }}>Update rule {n}</Button>
        <Button id={`passes-rule-${service.service}-${n}-cancel`} size="sm" icon="x" onClick={() => setUi({ editing: null })}>Cancel</Button>
      </div>
    </div>
  );
}

function RuleRow({ service, rule, index, last, hold, busy, editing, run }: { service: ServiceView; rule: RuleView; index: number; last: boolean; hold: ApprovalRules['hold']; busy: boolean; editing: boolean; run: (op: StageOp, done: string) => void }) {
  const n = index + 1;
  const id = `passes-rule-${service.service}-${n}`;
  const s = service.service;
  return (
    <li className={`axp-passes-dialog__rule${rule.off ? ' is-off' : ''}`} data-axp-passes-dialog-row={`rule|${s}|${n}|${rule.off ? 1 : 0}|${last ? 1 : 0}`}>
      <div className="axp-passes-dialog__rule-head">
        <span className="axp-passes-dialog__num" aria-hidden="true">{n}</span>
        <code className="axp-passes-dialog__match">{rule.match}</code>
        <Chip tone={rule.off ? undefined : rule.policy ? TONE[rule.policy] : undefined}>{rule.off ? 'Off' : rule.policy ?? 'Hold only'}</Chip>
        {rule.vetoSeconds ? <Chip>{rule.vetoSeconds} s hold</Chip> : null}
        <span className="axp-passes-dialog__grow" />
        <Switch label={`Rule ${n} on`} checked={!rule.off} disabled={busy} onChange={(on) => run({ op: 'toggle', service: s, index, on }, `Rule ${n} ${on ? 'on' : 'off'} in the draft.`)} />
      </div>
      <p className="axp-passes-dialog__sub">
        {rule.off ? 'Off: kept here, left out when you save.' : rule.policy ? (rule.decides ? `Decides ${rule.decides} tool${rule.decides === 1 ? '' : 's'}: ${rule.sample.join(', ')}${rule.decides > rule.sample.length ? ` and ${rule.decides - rule.sample.length} more` : ''}.` : 'Decides no tool right now: nothing matches, an earlier rule wins, or the tools have their own entry.') : 'Sets how long a veto holds.'}
      </p>
      {editing ? <RuleEditor service={service} rule={rule} index={index} hold={hold} busy={busy} run={run} /> : (
        <div className="axp-passes-dialog__row-actions">
          <Button id={`${id}-edit`} size="sm" tone="ghost" icon="edit" disabled={busy} onClick={() => setUi({ editing: { service: s, index }, adding: false })}>Edit</Button>
          <Button id={`${id}-up`} size="sm" tone="ghost" icon="chevron-up" disabled={busy || index === 0} onClick={() => run({ op: 'move', service: s, index, to: index - 1 }, `Rule ${n} moved up in the draft.`)}>Up</Button>
          <Button id={`${id}-down`} size="sm" tone="ghost" icon="chevron-down" disabled={busy || last} onClick={() => run({ op: 'move', service: s, index, to: index + 1 }, `Rule ${n} moved down in the draft.`)}>Down</Button>
          <Button id={`${id}-remove`} size="sm" tone="ghost" icon="trash" disabled={busy} onClick={() => setUi({ ask: { kind: 'remove-rule', service: s, index, label: `Remove rule ${n} (${rule.match}) of ${service.displayName}?` } })}>Remove</Button>
        </div>
      )}
    </li>
  );
}

function AddRule({ services, hold, busy, run }: { services: ServiceView[]; hold: ApprovalRules['hold']; busy: boolean; run: (op: StageOp, done: string) => void }) {
  const [service, setService] = useState(services[0]?.service ?? '');
  const [match, setMatch] = useState('');
  const [policy, setPolicy] = useState<string>('veto');
  const [seconds, setSeconds] = useState('');
  const { rule, problem } = formRule(match, policy, seconds);
  const name = services.find((s) => s.service === service)?.displayName ?? service;
  return (
    <div className="axp-passes-dialog__card axp-passes-dialog__add" data-axf-target="setting:passes.rules.new">
      <strong>New rule</strong>
      <SelectField label="Service" value={service} options={services.map((s) => ({ value: s.service, label: s.displayName }))} onChange={setService} />
      <RuleFields prefix="New rule" hold={hold} match={match} setMatch={setMatch} policy={policy} setPolicy={setPolicy} seconds={seconds} setSeconds={setSeconds} problem={problem} />
      <div className="axp-passes-dialog__row-actions">
        <Button id="passes-rule-add" size="sm" tone="primary" icon="plus" disabled={busy || !service || !match.trim() || !!problem}
          onClick={() => { run({ op: 'add', service, rule: rule as never }, `Rule added to the ${name} draft.`); setMatch(''); setSeconds(''); setUi({ adding: false }); }}>Add to {name}</Button>
        <Button id="passes-rule-add-cancel" size="sm" icon="x" onClick={() => setUi({ adding: false })}>Cancel</Button>
      </div>
    </div>
  );
}

function RulesTab({ busy, run }: { busy: boolean; run: (op: StageOp, done: string) => void }) {
  const rt = useRuntime();
  const { rules: cur, rulesError, editing, adding } = usePasses();
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<{ message: string; signin: boolean } | null>(null);
  const save = (e: MouseEvent<HTMLButtonElement>) => {
    setSaving(true); setSaveErr(null);
    saveRules(e).then(() => rt.toast('Approval rules saved on axHub.', 'success', T), (err: Error) => {
      setSaveErr({ message: err.message, signin: err instanceof SaveError && err.code === 'signin' });
      rt.toast(err.message, 'danger', T);
    }).finally(() => setSaving(false));
  };
  if (!cur) return rulesError ? <Note tone="danger">{rulesError}</Note> : <p className="axp-passes-dialog__sub">Reading the approval rules from axHub…</p>;
  if (!cur.available) return <Note tone="warning">Approval rules can't be shown: {cur.message}</Note>;
  const shown = cur.services.filter((s) => s.rules.length || s.changed || s.own);
  return (
    <div className="axp-passes-dialog__stack">
      {cur.pending > 0 && (
        <Note tone="warning">
          <div className="axp-passes-dialog__ask">
            <span>{cur.pending} service{cur.pending === 1 ? ' has' : 's have'} unsaved changes{cur.draft?.by ? `, last staged by ${cur.draft.by}` : ''}. Nothing changes on axHub until you save.</span>
            <span className="axp-passes-dialog__row-actions">
              <Button id="passes-rules-save" size="sm" tone="primary" icon="save" busy={saving} disabled={!cur.canSave || saving || !cur.save} title={cur.canSave ? undefined : 'Only Brett saves, from his own signed-in console.'} onClick={save}>Save on axHub</Button>
              <Button id="passes-rules-discard" size="sm" icon="undo" disabled={busy} onClick={() => run({ op: 'discard' }, 'Draft dropped. axHub was never changed.')}>Discard</Button>
            </span>
          </div>
        </Note>
      )}
      {!cur.canSave && cur.pending > 0 && <p className="axp-passes-dialog__sub">Save is Brett's own click in his signed-in console; sessions, MCP and voice only stage edits.</p>}
      {saveErr && (
        <Note tone="danger">
          <div className="axp-passes-dialog__ask">
            <span>{saveErr.message}</span>
            {saveErr.signin && cur.hub && <Button id="passes-signin" size="sm" tone="primary" icon="key" onClick={() => globalThis.location?.assign(hubSignInUrl(cur.hub))}>Sign in to axHub</Button>}
          </div>
        </Note>
      )}
      {adding && <AddRule services={cur.services} hold={cur.hold} busy={busy} run={run} />}
      {shown.length === 0 && !adding && <p className="axp-passes-dialog__sub">No rules yet: every tool follows its own entry or its service. Add rule starts one.</p>}
      {shown.map((s) => (
        <section key={s.service} className="axp-passes-dialog__card" data-service={s.service}>
          <div className="axp-passes-dialog__rule-head">
            <strong>{s.displayName}</strong>
            {s.changed && <Chip tone="warning">Unsaved</Chip>}
            {s.stale && <Chip tone="danger">axHub changed since</Chip>}
            <Chip>{s.rules.length} rule{s.rules.length === 1 ? '' : 's'}{s.off ? `, ${s.off} off` : ''}</Chip>
          </div>
          <p className="axp-passes-dialog__sub">{s.tools} tools now: {s.counts.allow} run at once, {s.counts.veto} on a veto, {s.counts.confirm} wait for a confirm, {s.counts.deny} denied.{s.enabled ? '' : ' The service is off.'} The first rule that matches a tool decides it.</p>
          {s.rules.length > 0 && (
            <ol className="axp-passes-dialog__list">
              {s.rules.map((r, i) => <RuleRow key={`${i}:${r.match}:${r.off ? 1 : 0}`} service={s} rule={r} index={i} last={i === s.rules.length - 1} hold={cur.hold} busy={busy} editing={editing?.service === s.service && editing.index === i} run={run} />)}
            </ol>
          )}
          {(s.own > 0 || s.clearOwn) && (
            <div data-axf-target={`setting:passes.rules.${s.service}.clearOwn`}>
              <Switch label={`Let the rules decide for ${s.displayName}`} checked={s.clearOwn} disabled={busy}
                hint={`${s.own} tool${s.own === 1 ? ' has' : 's have'} an entry of ${s.own === 1 ? 'its' : 'their'} own, which beats every rule. On: Save clears them. Denied tools and deletes keep theirs.`}
                onChange={(on) => run({ op: 'clear-own', service: s.service, on }, `${s.displayName}: let the rules decide ${on ? 'on' : 'off'} in the draft.`)} />
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- passes */

function GrantForm({ busy, setBusy }: { busy: boolean; setBusy: (b: boolean) => void }) {
  const rt = useRuntime();
  const { veto, hub } = usePasses();
  const [kind, setKind] = useState<'veto' | 'hub'>('veto');
  const [scope, setScope] = useState('all');
  const [minutes, setMinutes] = useState('30');
  const [reason, setReason] = useState('');
  const [service, setService] = useState('axf-console');
  const [hubScope, setHubScope] = useState('');
  const [tools, setTools] = useState('');
  const max = kind === 'veto' ? veto?.maxMinutes ?? 240 : hub?.minutes.max ?? 240;
  const n = Number(minutes);
  const minutesError = minutes && (!Number.isInteger(n) || n < 1 || n > max) ? `A whole number from 1 to ${max}.` : '';
  const hubReady = kind === 'hub' ? service.trim() !== '' && reason.trim() !== '' && (!!patternList(hubScope) || !!patternList(tools)) : true;
  const go = async () => {
    setBusy(true);
    try {
      if (kind === 'veto') {
        const a = await vetoGrant(scope, clampMinutes(minutes, max), reason, true);
        rt.toast(a.ok ? (a.text ?? 'Pass on.') : `${a.code ?? 'failed'}: ${a.message ?? ''}`, a.ok ? (a.approval?.required ? 'warning' : 'success') : 'danger', T);
        if (a.ok) setUi({ granting: false });
      } else {
        const sc = patternList(hubScope); const tl = patternList(tools);
        rt.toast(await hubGrant({ service: service.trim(), ...(sc ? { scope: sc } : {}), ...(tl ? { tools: tl } : {}), minutes: clampMinutes(minutes, max), reason: reason.trim() }), 'success', T);
        setUi({ granting: false });
      }
    } catch (e) { rt.toast((e as Error).message, 'danger', T); } finally { setBusy(false); }
  };
  return (
    <div className="axp-passes-dialog__card" data-axf-target="setting:passes.grant">
      <strong>Grant a pass</strong>
      <SelectField label="Kind" value={kind} onChange={(v) => setKind(v as 'veto' | 'hub')} options={[{ value: 'veto', label: 'Console veto pass: console commands skip the veto' }, { value: 'hub', label: 'axHub pass: calls to one axHub service skip the veto' }]} />
      {kind === 'veto' ? (
        <SelectField label="Scope" value={scope} onChange={setScope} options={(veto?.items ?? []).length ? (veto?.items ?? []).map((s) => ({ value: s.id, label: s.label })) : [{ value: 'all', label: 'Everything' }]} />
      ) : (
        <>
          <TextField label="Service" value={service} onChange={setService} placeholder="axf-console" />
          <TextField label="Scope (control@1 target; * matches anything)" value={hubScope} onChange={setHubScope} placeholder="tokens.theme, tokens.*" />
          <TextField label="Tools (empty = every tool in the scope)" value={tools} onChange={setTools} placeholder="control_set, control_reset" />
        </>
      )}
      <div className="axp-passes-dialog__fields">
        <TextField label="Minutes" type="number" value={minutes} onChange={setMinutes} error={minutesError || undefined} hint={`1 to ${max}.`} />
        <TextField label={kind === 'hub' ? 'What for' : 'Reason (optional)'} value={reason} onChange={setReason} placeholder="Theme changes with Claude" />
      </div>
      <p className="axp-passes-dialog__sub">Destructive tools and irreversible deletes are never covered. A pass you start here starts at once; one asked for by a session waits for you.</p>
      <div className="axp-passes-dialog__row-actions">
        <Button id="passes-grant-start" size="sm" tone="primary" icon="check" busy={busy} disabled={busy || !!minutesError || !hubReady} onClick={() => void go()}>Start pass</Button>
        <Button id="passes-grant-cancel" size="sm" icon="x" onClick={() => setUi({ granting: false })}>Cancel</Button>
      </div>
    </div>
  );
}

function PassesTab({ busy, setBusy }: { busy: boolean; setBusy: (b: boolean) => void }) {
  const { veto, vetoError, hub, hubError, granting } = usePasses();
  const vetoOn = (veto?.items ?? []).filter((s) => s.active || s.pending);
  const hubOn = hub?.active ?? [];
  const now = useNow(vetoOn.length + hubOn.length > 0);
  return (
    <div className="axp-passes-dialog__stack">
      {granting && <GrantForm busy={busy} setBusy={setBusy} />}
      <section className="axp-passes-dialog__card">
        <div className="axp-passes-dialog__rule-head"><strong>Console veto passes</strong><Chip>{vetoOn.filter((s) => s.active).length} on</Chip></div>
        {vetoError && <Note tone="danger">{vetoError}</Note>}
        {!vetoError && !veto && <p className="axp-passes-dialog__sub">Reading the console's passes…</p>}
        {veto && vetoOn.length === 0 && <p className="axp-passes-dialog__sub">None on. Console commands wait on the veto countdown.</p>}
        {vetoOn.length > 0 && (
          <ul className="axp-passes-dialog__list">
            {vetoOn.map((s) => {
              const p = s.active ?? s.pending!;
              return (
                <li key={s.id} className="axp-passes-dialog__rule" data-axp-passes-dialog-row={`veto|${s.id}`}>
                  <div className="axp-passes-dialog__rule-head">
                    <strong>{s.label}</strong>
                    {s.active ? <Chip tone="success">{countdown(s.active.expiresAt, now)} left</Chip> : <Chip tone="warning">Waiting for Brett</Chip>}
                    <span className="axp-passes-dialog__grow" />
                    <Button id={`passes-veto-${s.id.replace(/[^a-z0-9]+/gi, '-')}-revoke`} size="sm" tone="ghost" icon="x" disabled={busy} onClick={() => setUi({ ask: { kind: 'revoke-veto', scope: s.id, label: `End the console veto pass for ${s.label} now?` } })}>End</Button>
                  </div>
                  <p className="axp-passes-dialog__sub">{s.text}</p>
                  <p className="axp-passes-dialog__sub">
                    {s.active ? `Approved by ${p.approvedBy ?? '?'} ${rel(p.grantedAt, now)}` : `Asked by ${p.requestedBy} ${rel(p.requestedAt, now)} for ${p.minutes} min`}
                    {p.reason ? ` · ${p.reason}` : ''}{s.active ? ` · ${p.changes} change${p.changes === 1 ? '' : 's'} under it` : ''}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="axp-passes-dialog__card">
        <div className="axp-passes-dialog__rule-head"><strong>axHub passes</strong><Chip>{hubOn.length} on</Chip></div>
        {hubError && <Note tone="warning">axHub passes can't be read here: {hubError}</Note>}
        {!hubError && !hub && <p className="axp-passes-dialog__sub">Reading axHub's passes…</p>}
        {hub && hubOn.length === 0 && <p className="axp-passes-dialog__sub">None on. Calls through axHub wait on the veto countdown.</p>}
        {hubOn.length > 0 && (
          <ul className="axp-passes-dialog__list">
            {hubOn.map((p) => {
              const left = Math.max(0, p.secondsLeft - Math.round((now - Date.parse(hub?.now ?? new Date(now).toISOString())) / 1000));
              return (
                <li key={p.id} className="axp-passes-dialog__rule" data-axp-passes-dialog-row={`hub|${p.id}|${p.canRevoke ? 1 : 0}`}>
                  <div className="axp-passes-dialog__rule-head">
                    <strong>{p.title}</strong>
                    <Chip tone={left > 120 ? 'success' : 'warning'}>{countdown(new Date(now + left * 1000).toISOString(), now)} left</Chip>
                    <span className="axp-passes-dialog__grow" />
                    {p.canRevoke && <Button id={`passes-hub-${p.id}-revoke`} size="sm" tone="ghost" icon="x" disabled={busy} onClick={() => setUi({ ask: { kind: 'revoke-hub', id: p.id, label: `End the axHub pass ${p.title} now?` } })}>End</Button>}
                  </div>
                  <p className="axp-passes-dialog__sub"><code>{hubCovers(p)}</code></p>
                  <p className="axp-passes-dialog__sub">Started by {p.grantedBy} ({p.grantedVia}) {rel(p.createdAt, now)}{p.source ? ` · asked from ${p.source.label}` : ''} · {p.uses} call{p.uses === 1 ? '' : 's'} ran under it{p.lastUsedAt ? `, last ${rel(p.lastUsedAt, now)}` : ''}</p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <p className="axp-passes-dialog__sub">Claude sessions that can't reach axHub wait for a Go pass: <Button id="passes-go-pass-link" size="sm" tone="ghost" icon="external" onClick={() => window.open(GO_PASS_URL, '_blank', 'noopener,noreferrer')}>Open the Go pass on axHub</Button></p>
    </div>
  );
}

/* ---------------------------------------------------------------- the dialog */

export function PassesDialog() {
  const rt = useRuntime();
  const { tab, rules, veto, hub, ask } = usePasses();
  const [busy, setBusy] = useState(false);
  useEffect(() => { void refreshAll(); }, []);
  const run = (op: StageOp, done: string) => {
    setBusy(true);
    stageRule(op).then(() => rt.toast(done, 'success', T), (e: Error) => rt.toast(e.message, 'danger', T)).finally(() => setBusy(false));
  };
  const answer = async () => {
    const a = ask;
    setUi({ ask: null });
    if (!a) return;
    setBusy(true);
    try {
      if (a.kind === 'remove-rule') { await stageRule({ op: 'remove', service: a.service, index: a.index }); rt.toast(`Rule ${a.index + 1} removed from the draft.`, 'success', T); }
      if (a.kind === 'revoke-veto') { const r = await vetoRevoke(a.scope); rt.toast(r.ok ? (r.text ?? 'Pass ended.') : `${r.code ?? 'failed'}: ${r.message ?? ''}`, r.ok ? 'success' : 'danger', T); }
      if (a.kind === 'revoke-hub') rt.toast(await hubRevoke(a.id), 'success', T);
    } catch (e) { rt.toast((e as Error).message, 'danger', T); } finally { setBusy(false); }
  };
  const ruleCount = rules?.services.reduce((n, s) => n + s.rules.length, 0) ?? 0;
  const passCount = (veto?.items ?? []).filter((s) => s.active).length + (hub?.active.length ?? 0);
  return (
    <div className="axp-passes-dialog">
      <Toolbar busy={busy} onRefresh={() => { setBusy(true); void refreshAll().finally(() => setBusy(false)); }} />
      <AskBox onYes={() => void answer()} />
      <ContextRoot className="axp-passes-dialog__body">
        <TabGroup<Tab> id="passes.tabs" label="Passes" value={tab} onChange={setTab}
          tabs={[{ value: 'rules', label: 'Approval rules', icon: 'shield', badge: ruleCount || undefined }, { value: 'passes', label: 'Passes', icon: 'key', badge: passCount || undefined }]}>
          <div className="axp-passes-dialog__panel">
            {tab === 'rules' ? <RulesTab busy={busy} run={run} /> : <PassesTab busy={busy} setBusy={setBusy} />}
          </div>
        </TabGroup>
      </ContextRoot>
    </div>
  );
}
