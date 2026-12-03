/**
 * The Pipeline screen's detail drawer: what one thing on the map is and how it got there.
 *
 * Tapping a chip, a lane, a gate or a stage opens it:
 *   a build (a chip, or the build working in a lane)   where it is and for how long, why it is failed / held / stuck,
 *                                                      its PR (a link), its session, its steps, its status history
 *                                                      (who moved it and why), its last notes and the tail of its log
 *   a gate                                             what it checks, its state, what it holds back, its last trip
 *   a stage                                            what the stage means and the builds on it
 * A build's detail is read from GET /api/pipeline/build/<id> (the same answer as the MCP tool pipeline_build and
 * `axf pipeline build <id>`) and re-read while the drawer is open and the data is live.
 * Under a build's state sit its actions: Hold, Stop, Release, Retry, Archive, only the ones that fit where the build
 * is (the detail's `actions`). Each is the orchestrator's POST /pipeline/act (MCP command pipeline-act, `axf pipeline
 * act <build> <action>`, voice "stop the … build"); Stop and Archive ask first. Queueing is not here: it stays Brett's
 * own tap on the Builds screen. Their addresses: view:pipeline/button:pipeline-act-<action> (the open build).
 * Deep link: `row:<build>/detail`, i.e. view:pipeline/grid:pipeline.map/row:<build>/button:detail, or the action
 * pipeline.detail:<build>.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Chip, IconButton, ModelBadge, Note, Section, safeHref, useRuntime } from '@console/axf/react';
import { BUILD_ACTIONS, actOnBuild, ageText, clockText, fixMergeOf, loadBuild, loadFixMerge, type BuildActionId, type BuildDetail, type Gate, type RowFixMerge, type Snapshot } from './api';
import { focusBuild } from '../focus';
import { GATE_STATE, chipTrouble } from './MapView';
import { POLL_MS } from './usePipelineStatus';

export type DetailTarget = { kind: 'build' | 'lane' | 'checkpoint' | 'stage'; id: string };
export const DRAWER_ID = 'axp-pipeline-drawer';

/** What a target is called in the drawer's title. */
export function detailTitle(t: DetailTarget, s: Snapshot): string {
  if (t.kind === 'checkpoint') return s.gates.find((g) => g.id === t.id)?.label ?? t.id;
  if (t.kind === 'stage') return s.stages.find((st) => st.id === t.id)?.label ?? t.id;
  const build = t.kind === 'lane' ? s.slots?.lanes.find((l) => String(l.slot) === t.id)?.build ?? '' : t.id;
  return s.stages.flatMap((st) => st.builds).find((b) => b.id === build)?.title ?? build ?? t.id;
}

export function DetailDrawer({ target, s, live, onClose, onOpen, onActed }: { target: DetailTarget; s: Snapshot; live: boolean; onClose: () => void; onOpen: (t: DetailTarget) => void; onActed?: () => void }) {
  const lane = target.kind === 'lane' ? s.slots?.lanes.find((l) => String(l.slot) === target.id) ?? null : null;
  const buildId = target.kind === 'build' ? target.id : lane?.build ?? '';
  return (
    <aside id={DRAWER_ID} className="axp-pipeline-drawer" aria-label={`Detail: ${detailTitle(target, s)}`} data-detail-kind={target.kind} data-detail-id={target.id}>
      <header className="axp-pipeline-drawer__head">
        <div className="axp-pipeline-drawer__title">
          <p className="fx-eyebrow">{target.kind === 'lane' ? `Slot ${target.id}` : target.kind === 'checkpoint' ? 'Gate' : target.kind === 'stage' ? 'Stage' : 'Build'}</p>
          <h2>{detailTitle(target, s)}</h2>
        </div>
        <IconButton icon="x" label="Close the detail" onClick={onClose} />
      </header>
      <div className="axp-pipeline-drawer__body">
        {lane && <p className="fx-muted">Slot {lane.slot}{lane.step ? ` · step ${lane.step}` : ''}{lane.account ? ` · account ${lane.account}` : ''}{lane.stepText ? `: ${lane.stepText}` : ''}</p>}
        {buildId ? <BuildDetailView id={buildId} live={live} onActed={onActed} />
          : target.kind === 'checkpoint' ? <GateDetail g={s.gates.find((g) => g.id === target.id) ?? null} s={s} onOpen={onOpen} />
            : target.kind === 'stage' ? <StageDetail s={s} id={target.id} onOpen={onOpen} />
              : <p className="fx-muted">This slot is free.</p>}
      </div>
    </aside>
  );
}

/**
 * builds@1 fix-merge-failed: which smoke checks failed after the merge, the revert on main and the Fable fix build.
 * From the build's own read when it carries `fixMergeFailure`, else from the builds table. The block is the
 * console-control target panel:fix-merge (in the screen's scope), its link button:open-fix-build, which opens the fix
 * build's row in the Build orchestrator.
 */
function FixMergeNote({ b }: { b: BuildDetail }) {
  const rt = useRuntime();
  const own = b.fixMergeFailure ? fixMergeOf({ id: b.id, status: b.status, fixMergeFailure: b.fixMergeFailure }) : null;
  const [read, setRead] = useState<RowFixMerge | null>(null);
  useEffect(() => { let off = false; if (!own) void loadFixMerge(b.id).then((x) => { if (!off) setRead(x); }, () => undefined); return () => { off = true; }; }, [b.id, !!own]);
  const fm = own ?? read;
  return (
    <div className="axp-pipeline-detail__fixmerge" data-axf-target="panel:fix-merge" data-fix-merge-card={b.id}>
      <Note tone="danger">{fm?.line ?? 'Merged right after its fix PR, then the smoke test on main failed. The merge was reverted and a Fable fix build is on it.'}</Note>
      {fm && (
        <dl className="axp-pipeline-detail__facts">
          <dt>Failed checks</dt><dd>{fm.failed.length ? fm.failed.map((c) => <Chip key={c} tone="danger">{c}</Chip>) : 'not named'}</dd>
          <dt>Revert on main</dt><dd><code>{fm.revertSha ? fm.revertSha.slice(0, 12) : 'none'}</code></dd>
          <dt>Fable fix build</dt><dd>{fm.fixBuild ? <a href={`#/build-orchestrator/${encodeURIComponent(fm.fixBuild)}`} data-axf-target="button:open-fix-build" onClick={(e) => { e.preventDefault(); focusBuild(fm.fixBuild); rt.navigate('build-orchestrator'); }}>{fm.fixTitle || fm.fixBuild}</a> : 'being filed'}</dd>
        </dl>
      )}
    </div>
  );
}

/** A build, read live while the drawer is open. The last answer stays while a re-read is under way or fails. */
function BuildDetailView({ id, live, onActed }: { id: string; live: boolean; onActed?: () => void }) {
  const rt = useRuntime();
  const [b, setB] = useState<BuildDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<BuildActionId | ''>('');
  const [again, setAgain] = useState(0);
  useEffect(() => { setB(null); setError(''); setBusy(''); }, [id]);
  useEffect(() => {
    let off = false;
    const read = () => { void loadBuild(id).then((r) => { if (!off) { setB(r.build); setError(''); } }, (e: unknown) => { if (!off) setError(e instanceof Error ? e.message : String(e)); }); };
    read();
    const timer = live ? window.setInterval(() => { if (document.visibilityState === 'visible') read(); }, POLL_MS * 2) : 0;
    return () => { off = true; if (timer) window.clearInterval(timer); };
  }, [id, live, again]);
  const act = useCallback((action: BuildActionId) => {
    setBusy(action);
    void actOnBuild(id, action, 'from the Pipeline screen').then(
      (r) => { rt.toast(r.say || `${id}: ${r.label}`, 'success', 'Pipeline'); setAgain((n) => n + 1); onActed?.(); },
      (e: unknown) => { rt.toast(e instanceof Error ? e.message : String(e), 'warning', 'Pipeline'); setAgain((n) => n + 1); },
    ).finally(() => setBusy(''));
  }, [id, rt, onActed]);
  if (!b) return error ? <Note tone="warning">{error}</Note> : <p className="fx-muted">Reading {id}…</p>;
  const trouble = chipTrouble(b);
  const age = ageText(b.ageSec);
  const pr = b.prUrl ? safeHref(b.prUrl) : '';
  return (
    <div className="axp-pipeline-detail">
      {error && <Note tone="warning">Could not re-read it: {error} This is the last answer.</Note>}
      <p className="axp-pipeline-detail__state">
        <Chip tone={b.tone === 'muted' || b.tone === 'info' ? undefined : b.tone}>{b.label}</Chip>
        {trouble && trouble.word !== b.label && <Chip tone={trouble.tone}>{trouble.word}</Chip>}
        {b.flags.active && live && <Chip tone="accent">Active</Chip>}
        {b.flags.emergency && <Chip tone="danger">Emergency</Chip>}
        <span className="fx-muted">{[b.number, age ? `for ${age}` : '', `${b.steps.done}/${b.steps.total} steps`, b.priority].filter(Boolean).join(' · ')}</span>
      </p>
      <BuildActions b={b} busy={busy} onAct={act} />
      {b.why && <Note tone={b.flags.failed ? 'danger' : 'warning'}>{b.why}{b.heldBy ? ` (held by ${b.heldBy})` : ''}</Note>}
      {b.status === 'fix-merge-failed' && <FixMergeNote b={b} />}
      {b.fixOnBranch && <Note tone="info">The fix went on this build's own branch: {b.fixOnBranch.reason}</Note>}
      <dl className="axp-pipeline-detail__facts">
        <dt>Build</dt><dd><code>{b.id}</code></dd>
        <dt>PR</dt><dd>{pr ? <a href={pr} target="_blank" rel="noreferrer">{b.pr} on GitHub</a> : b.pr || 'none yet'}</dd>
        <dt>Session</dt><dd>{b.sessions.length ? b.sessions.map((x) => <code key={x}>{x}</code>) : 'none'}</dd>
        {b.branch && <><dt>Branch</dt><dd><code>{b.branch}</code></dd></>}
        {b.failure && <><dt>Failure</dt><dd>{b.failure.kind}{b.failure.retry ? ` · next: ${b.failure.retry}` : ''}{b.failure.notBefore ? ` at ${clockText(b.failure.notBefore)}` : ''}</dd></>}
      </dl>
      <Section title={`Steps (${b.steps.done}/${b.steps.total})`}>
        {b.stepList.length ? (
          <ol className="axp-pipeline-detail__steps">
            {b.stepList.map((st) => (
              <li key={st.id} className={st.done ? 'is-done' : st.status === 'failed' ? 'is-failed' : ''}>
                <span className="axp-pipeline-detail__step-id">{st.id}</span>
                <span className="axp-pipeline-detail__step-text">{st.text}</span>
                <span className="axp-pipeline-detail__step-meta">{st.status}{st.model ? <> <ModelBadge model={st.model} compact /></> : null}{st.account ? ` · ${st.account}` : ''}</span>
              </li>
            ))}
          </ol>
        ) : <p className="fx-muted">It has no steps yet.</p>}
      </Section>
      <Section title="Status history">
        {b.history.length ? (
          <ol className="axp-pipeline-detail__history">
            {[...b.history].reverse().map((h, i) => (
              <li key={`${h.at}-${i}`}><strong>{h.label}</strong> <span className="fx-muted">{clockText(h.at)} · {h.at.slice(0, 10)} · {h.by}</span>{h.why ? <div className="axp-pipeline-detail__why">{h.why}</div> : null}</li>
            ))}
          </ol>
        ) : <p className="fx-muted">No status history on record.</p>}
      </Section>
      {b.notes.length > 0 && (
        <Section title="Last notes">
          <ul className="axp-pipeline-detail__history">
            {[...b.notes].reverse().map((n, i) => <li key={`${n.at}-${i}`}><span className="fx-muted">{clockText(n.at)}{n.by ? ` · ${n.by}` : ''}</span><div className="axp-pipeline-detail__why">{n.text}</div></li>)}
          </ul>
        </Section>
      )}
      <Section title="Log tail">
        {b.log.lines.length ? <pre className="axp-pipeline-detail__log" tabIndex={0} aria-label={`The last lines of ${b.id}'s session log`}>{b.log.lines.join('\n')}</pre>
          : <p className="fx-muted">No session log can be read for this build here.</p>}
      </Section>
    </div>
  );
}

/** The actions that fit this build, as buttons. Stop and Archive ask first; one in flight locks the row. */
function BuildActions({ b, busy, onAct }: { b: BuildDetail; busy: BuildActionId | ''; onAct: (a: BuildActionId) => void }) {
  const fit = BUILD_ACTIONS.filter((a) => (b.actions ?? []).includes(a.id));
  if (!fit.length) return null;
  return (
    <div className="axp-pipeline-detail__actions" role="group" aria-label={`Actions on ${b.title}`}>
      {fit.map((a) => (
        <Button key={a.id} id={`pipeline-act-${a.id}`} size="sm" icon={a.icon} tone={a.id === 'archive' ? 'danger' : a.id === 'retry' || a.id === 'release' ? 'primary' : 'neutral'} title={a.about}
          confirm={a.confirm ? `${a.label} ${b.title}? ${a.about}` : undefined} busy={busy === a.id} disabled={!!busy && busy !== a.id} onClick={() => onAct(a.id)}>{a.label}</Button>
      ))}
    </div>
  );
}

function GateDetail({ g, s, onOpen }: { g: Gate | null; s: Snapshot; onOpen: (t: DetailTarget) => void }) {
  if (!g) return <p className="fx-muted">That gate is not in the snapshot.</p>;
  const st = GATE_STATE[g.state];
  const titleOf = (id: string) => s.stages.flatMap((x) => x.builds).find((b) => b.id === id)?.title ?? id;
  return (
    <div className="axp-pipeline-detail">
      <p className="axp-pipeline-detail__state"><Chip tone={st.tone}>{st.word}</Chip></p>
      <p>{g.about}</p>
      <Section title="Holding back now">
        {g.holding && g.holding.length ? <ul className="axp-pipeline-detail__links">{g.holding.map((id) => <li key={id}><Button tone="quiet" onClick={() => onOpen({ kind: 'build', id })}>{titleOf(id)}</Button></li>)}</ul> : <p className="fx-muted">Nothing.</p>}
      </Section>
      <Section title="Last trip">
        {g.lastTrip ? (
          <div>
            <p><strong>{ageText(g.lastTripAgeSec) ? `${ageText(g.lastTripAgeSec)} ago` : clockText(g.lastTrip.at)}</strong> <span className="fx-muted">{g.lastTrip.at.slice(0, 16).replace('T', ' ')}</span></p>
            {g.lastTrip.build && <p><Button tone="quiet" onClick={() => onOpen({ kind: 'build', id: g.lastTrip!.build })}>{titleOf(g.lastTrip.build)}</Button></p>}
            <p className="axp-pipeline-detail__why">{g.lastTrip.why}</p>
          </div>
        ) : <p className="fx-muted">It has not tripped on record.</p>}
      </Section>
    </div>
  );
}

function StageDetail({ s, id, onOpen }: { s: Snapshot; id: string; onOpen: (t: DetailTarget) => void }) {
  const st = s.stages.find((x) => x.id === id);
  if (!st) return <p className="fx-muted">That stage is not in the snapshot.</p>;
  return (
    <div className="axp-pipeline-detail">
      <p>{st.about}</p>
      <Section title={`Builds here (${st.count})`}>
        {st.builds.length ? (
          <ul className="axp-pipeline-detail__links">
            {st.builds.map((b) => <li key={b.id}><Button tone="quiet" onClick={() => onOpen({ kind: 'build', id: b.id })}>{b.title}</Button> <span className="fx-muted">{b.label}{ageText(b.ageSec) ? ` · ${ageText(b.ageSec)}` : ''}</span></li>)}
          </ul>
        ) : <p className="fx-muted">Nothing is on this stage.</p>}
      </Section>
    </div>
  );
}
