/**
 * VPS Configuration → CI skip: when a build may land without CI (ci-skip@1) and the hold on main that follows a skip
 * (main-hold@1). Three parts: the hold status line (clear / watching / red / fixing / patched, with the skipped PR and
 * the fix-forward session), the skip records (`grid:gate.ci-skips`, a row per record: build, PR, rule, verdict, who
 * decided, when; Approve / Deny on a row waiting for a decision) and the rule switches (the gate on / off, each rule
 * on / off and ask / auto).
 * console-control@1: `tab:gate.tabs=ci-skip`, `setting:vps.ciSkip.enabled | <rule>.on | <rule>.decide` (ciSkipState.ts),
 * buttons `button:vps-ci-skip-refresh | ci-skip-approve-<id> | ci-skip-deny-<id>`, the hold `panel:gate.ci-skip.hold`;
 * actions `vps.ci-skip.open | status | decide:<id>:<approve|deny>` (decide is personOnly: Brett's own tap).
 */
import { useEffect, useState } from 'react';
import { Button, Chip, Container, SelectField, Switch, useRuntime } from '@console/axf/react';
import type { GridColumn } from '@console/axf/libs/datagrid';
import { GateList } from './GateList';
import { useGridRows } from './rows';
import {
  HOLD_WORDS, RULE_WORDS, VERDICT_WORDS, cachedCiSkip, decideSkip, loadCiSkip, onCiSkip, ruleTitle, setCiSkip,
  type CiSkip, type Decide, type MainHold, type SkipRecord,
} from './ciSkipState';

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const short = (sha?: string) => (sha ? sha.slice(0, 9) : '');
const DECIDE_OPTIONS = [{ value: 'ask', label: 'Ask: Brett decides each case' }, { value: 'auto', label: 'Auto: the gate decides by itself' }];
const toneOf = (v: string) => (v === 'ask' ? 'warning' : v === 'skip' ? 'success' : 'muted');

function HoldLine({ hold }: { hold: MainHold | null }) {
  if (!hold) return <p className="axp-gate__sub">Loading the hold on main…</p>;
  const w = HOLD_WORDS[hold.state] ?? { line: '' };
  return (
    <div className="axp-gate__status" data-axf-target="panel:gate.ci-skip.hold" role="status" aria-label={`Main: ${hold.state}`}>
      <div className="axp-gate__stat"><span className="axp-gate__label">Main</span><span><Chip tone={w.tone}>{hold.state}</Chip></span>{hold.since && <span className="axp-gate__sub">since {when(hold.since)}</span>}</div>
      <div className="axp-gate__stat"><span className="axp-gate__label">What it means</span><span>{w.line}</span></div>
      <div className="axp-gate__stat"><span className="axp-gate__label">Skipped PR</span>
        <span>{hold.skip?.build ? `${hold.skip.pr ? `#${hold.skip.pr} ` : ''}${hold.skip.build}` : 'none on record'}</span>
        {hold.skip?.mergeSha && <span className="axp-gate__sub">merged as {short(hold.skip.mergeSha)}</span>}
      </div>
      <div className="axp-gate__stat"><span className="axp-gate__label">Fix session</span>
        <span>{hold.fix?.session || (hold.state === 'red' ? 'wanted, not started' : 'none')}</span>
        {(hold.fix?.attempts ?? 0) > 0 && <span className="axp-gate__sub">attempt {hold.fix?.attempts}{hold.fix?.startedAt ? `, started ${when(hold.fix.startedAt)}` : ''}</span>}
        {hold.redSha && (hold.state === 'red' || hold.state === 'fixing') && <span className="axp-gate__sub">red on {short(hold.redSha)}</span>}
      </div>
      {hold.repull?.requiredSince && (
        <div className="axp-gate__stat"><span className="axp-gate__label">Re-pull</span><span>{hold.repull.done?.length ?? 0} merged main</span><span className="axp-gate__sub">owed since {when(hold.repull.requiredSince)}{hold.patchedSha ? `, patched at ${short(hold.patchedSha)}` : ''}</span></div>
      )}
    </div>
  );
}

export function CiSkipTab({ refreshSec }: { refreshSec: number }) {
  const rt = useRuntime();
  const rows = useGridRows();
  const [c, setC] = useState<CiSkip>(cachedCiSkip);
  const [busy, setBusy] = useState('');
  useEffect(() => onCiSkip(setC), []);
  useEffect(() => {
    void loadCiSkip().catch(() => { /* errors are in the answer */ });
    const t = window.setInterval(() => { if (!document.hidden) void loadCiSkip().catch(() => {}); }, Math.max(5, refreshSec) * 1000);
    return () => window.clearInterval(t);
  }, [refreshSec]);

  const run = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await fn(); rt.toast(done, 'success', 'CI skip'); }
    catch (e) { rt.toast((e as Error).message, 'danger', 'CI skip'); } finally { setBusy(''); }
  };
  const decide = (s: SkipRecord, d: 'approve' | 'deny') => run(`${d}-${s.id}`, () => decideSkip(s.id, d),
    d === 'approve' ? `Approved: ${s.build} lands without CI. Main is held until CI on main is green.` : `Denied: ${s.build} waits for CI as usual.`);
  const refresh = () => run('refresh', loadCiSkip, 'CI skip read again.');

  const sec = c.rules;
  const skips = [...c.skips].sort((a, b) => (a.verdict === 'ask') === (b.verdict === 'ask') ? String(b.at).localeCompare(String(a.at)) : a.verdict === 'ask' ? -1 : 1);
  const waiting = skips.filter((s) => s.verdict === 'ask').length;

  const cols: GridColumn<SkipRecord>[] = [
    { id: 'build', label: 'Build', width: 'calc(var(--fx-space) * 72)', fixed: true, sortable: true, sortValue: (s) => s.build, render: (s) => (
      <span className="axp-gate__cell"><strong>{s.build}</strong>{rows === 2 && s.reasons?.[0] && <span className="axp-gate__sub">{s.reasons[0]}</span>}</span>
    ) },
    { id: 'pr', label: 'PR', width: 'calc(var(--fx-space) * 16)', sortable: true, sortValue: (s) => s.pr ?? 0, render: (s) => <span>{s.pr ? `#${s.pr}` : ''}</span> },
    { id: 'rule', label: 'Rule', width: 'calc(var(--fx-space) * 40)', sortable: true, sortValue: (s) => s.rule, render: (s) => <span>{ruleTitle(s.rule)}</span> },
    { id: 'verdict', label: 'Verdict', width: 'calc(var(--fx-space) * 32)', sortable: true, sortValue: (s) => s.verdict, render: (s) => { const v = VERDICT_WORDS[s.verdict] ?? VERDICT_WORDS.no; return <Chip tone={v.tone}>{v.label}</Chip>; } },
    { id: 'decidedBy', label: 'Decided by', width: 'calc(var(--fx-space) * 28)', render: (s) => <span className="axp-gate__sub">{s.verdict === 'ask' ? 'open' : s.decidedBy === 'rule' ? 'the rule' : s.decidedBy || ''}</span> },
    { id: 'at', label: 'When', width: 'calc(var(--fx-space) * 32)', sortable: true, sortValue: (s) => s.at, render: (s) => <span className="axp-gate__sub">{when(s.at)}</span> },
    { id: 'act', label: '', width: 'calc(var(--fx-space) * 48)', render: (s) => (s.verdict !== 'ask' ? null : (
      <span className="axp-gate__cell axp-gate__cell--row" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" id={`ci-skip-approve-${s.id}`} tone="success" icon="check" busy={busy === `approve-${s.id}`} disabled={!!busy} aria-label={`Approve: ${s.build} lands without CI`}
          confirm={`Let ${s.build}${s.pr ? ` (#${s.pr})` : ''} land without CI? Main is then held until CI on main is green.`} onClick={() => void decide(s, 'approve')}>Approve</Button>
        <Button size="sm" id={`ci-skip-deny-${s.id}`} tone="danger" icon="x-circle" busy={busy === `deny-${s.id}`} disabled={!!busy} aria-label={`Deny: ${s.build} waits for CI`} onClick={() => void decide(s, 'deny')}>Deny</Button>
      </span>
    )) },
  ];

  return (
    <>
      <div className="axp-gate__bar" role="toolbar" aria-label="CI skip" data-axf-toolbar="gate.ci-skip">
        <Chip tone={waiting ? 'warning' : undefined}>{waiting} waiting</Chip>
        <span className="axp-gate__sub">{c.hold ? `Main: ${c.hold.state}` : ''}</span>
        <span className="axp-gate__bar-end">
          <Button id="vps-ci-skip-refresh" icon="refresh" busy={busy === 'refresh'} onClick={() => void refresh()}>Refresh</Button>
        </span>
      </div>
      <p className="axp-gate__sub">CI stays the rule. This gate names the few cases where a build may land without it, and by default asks you first. After a skip, nothing new builds or lands until CI on main is green; if main goes red, a Fable session fixes it forward, and once main is patched every open build merges main before it continues.</p>
      {c.errors.length > 0 && <p className="axp-gate__err" role="alert">{c.errors.join(' ')}</p>}
      <Container title="Hold on main" icon="lock"><HoldLine hold={c.hold} /></Container>
      <GateList<SkipRecord>
        id="gate.ci-skips" label="CI skips" title={`Skips (${skips.length})`} rows={skips} columns={cols}
        rowId={(s) => s.id} rowLabel={(s) => `${s.build}${s.pr ? ` #${s.pr}` : ''}: ${VERDICT_WORDS[s.verdict]?.label ?? s.verdict}`}
        rowTone={(s) => toneOf(s.verdict)}
        empty={<p className="axp-gate__sub">No build has asked to land without CI.</p>}
      />
      <Container title="Rules" icon="sliders">
        {!sec ? <p className="axp-gate__sub">Loading the rules…</p> : (
          <div className="axp-gate__triage">
            <div data-axf-target="setting:vps.ciSkip.enabled">
              <Switch label="CI skip gate" checked={sec.enabled} disabled={busy === 'enabled'} hint="Off: no build ever lands without CI, whatever the rules say."
                onChange={(v) => void run('enabled', () => setCiSkip({ enabled: v }), v ? 'CI skip gate on.' : 'CI skip gate off: every build waits for CI.')} />
            </div>
            {Object.entries(sec.rules).map(([id, r]) => (
              <div key={id} className="axp-gate__fields">
                <div data-axf-target={`setting:vps.ciSkip.${id}.on`}>
                  <Switch label={ruleTitle(id)} checked={r.on !== false} disabled={!sec.enabled || busy === `${id}.on`} hint={RULE_WORDS[id]?.line ?? id}
                    onChange={(v) => void run(`${id}.on`, () => setCiSkip({ rule: id, on: v }), `${ruleTitle(id)} is ${v ? 'on' : 'off'}.`)} />
                </div>
                <div data-axf-target={`setting:vps.ciSkip.${id}.decide`}>
                  <SelectField label={`${ruleTitle(id)}: when it matches`} value={r.decide === 'auto' ? 'auto' : 'ask'} options={DECIDE_OPTIONS} disabled={!sec.enabled || r.on === false || busy === `${id}.decide`}
                    hint="Skips are decided case by case for now: ask is the default."
                    onChange={(v) => void run(`${id}.decide`, () => setCiSkip({ rule: id, decide: v as Decide }), `${ruleTitle(id)} ${v === 'auto' ? 'decides by itself' : 'asks first'}.`)} />
                </div>
              </div>
            ))}
            {(sec.fixForwardModel || sec.holdMainUntilGreen !== undefined) && (
              <p className="axp-gate__sub">Hold main until green: {sec.holdMainUntilGreen === false ? 'off' : 'on'}. Fix forward on {sec.fixForwardModel || 'Fable'}. Re-pull after a patch: {sec.repullAfterPatch === false ? 'off' : 'on'}.</p>
            )}
          </div>
        )}
      </Container>
    </>
  );
}
