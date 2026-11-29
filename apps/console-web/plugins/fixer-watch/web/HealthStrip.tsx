/**
 * Fixer watch: the health strip. CPU load, memory, disk free on the host the fixer runs on, and the kill switch.
 *
 * The figures are the newest `health` event on the stream (`healthOf`). The kill switch is a request made out of
 * band (POST kill, confirm and a reason required); the stream is the receipt: the switch stays disabled from
 * `requested` until `done` or `refused`, and the page never assumes a kill worked before the stream says so.
 */
import { useEffect, useState } from 'react';
import { Button, Chip, Icon, Meter, Note, TextField, useRuntime } from '@console/axf/react';
import { formatBytes } from './format';
import type { FixerState, HealthView, Totals } from './fixerRun';
import type { ActionResult } from './useFixerStream';

const WARN_PCT = 80;
const BAD_PCT = 92;
const REASON_MIN = 3;
const TITLE = 'Fixer Watch';

type Tone = 'success' | 'warning' | 'danger';
const toneOf = (pct: number): Tone => (pct >= BAD_PCT ? 'danger' : pct >= WARN_PCT ? 'warning' : 'success');
const TONE_WORD: Record<Tone, string> = { success: 'fine', warning: 'high', danger: 'very high' };

function Load({ id, label, pct, sub }: { id: string; label: string; pct: number; sub: string }) {
  const tone = toneOf(pct);
  return (
    <div className="axp-fixer-watch__figure" data-axf-target={`stat:fixer-watch.${id}`}>
      <dt className="fx-small fx-muted">{label}</dt>
      <dd className="axp-fixer-watch__value axp-fixer-watch__value--chip"><Chip tone={tone}>{Math.round(pct)}%</Chip></dd>
      <dd className="axp-fixer-watch__sub"><Meter value={Math.round(pct)} small label={`${label}: ${Math.round(pct)}%, ${TONE_WORD[tone]}`} /></dd>
      <dd className="axp-fixer-watch__sub fx-small fx-muted">{sub}</dd>
    </div>
  );
}

function killNote(kill: FixerState['kill'], t: Totals): { tone: 'warning' | 'danger' | 'info'; text: string } | null {
  if (kill.phase === 'requested' || kill.phase === 'stopping') return { tone: 'warning', text: `Stopping the fixer${kill.by ? ` (asked by ${kill.by})` : ''}…` };
  if (kill.phase === 'refused' && t.live) return { tone: 'danger', text: `The fixer could not be stopped${kill.why ? `: ${kill.why}` : '.'} It is still running.` };
  if (kill.phase === 'done') return { tone: 'info', text: `Stopped${kill.by ? ` by ${kill.by}` : ''}${kill.why ? `: ${kill.why}` : '.'}` };
  return null;
}

export function HealthStrip({ health: h, totals: t, kill, busy, onKill }: { health: HealthView | null; totals: Totals; kill: FixerState['kill']; busy: boolean; onKill: (reason: string) => Promise<ActionResult> }) {
  const rt = useRuntime();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  // The run ended or a kill is under way: the question no longer applies.
  useEffect(() => { if (!t.canKill) setAsking(false); }, [t.canKill]);

  const confirm = async () => {
    const why = reason.trim();
    if (why.length < REASON_MIN) return;
    const r = await onKill(why);
    rt.toast(r.message, r.ok ? 'success' : 'danger', TITLE);
    if (r.ok) { setAsking(false); setReason(''); }
  };
  const note = killNote(kill, t);
  const diskFreePct = h && h.diskTotalBytes > 0 ? 100 - h.diskUsedPct : 0;

  return (
    <section className="axp-fixer-watch__strip axp-fixer-watch__strip--health" aria-label="Health" data-axf-target="section:fixer-watch.health">
      <h2 className="axp-fixer-watch__striphead fx-small fx-muted"><Icon name="monitor" size={12} /> Health</h2>
      <div className="axp-fixer-watch__healthrow">
        {h ? (
          <dl className="axp-fixer-watch__figures">
            <Load id="cpu" label="CPU" pct={h.cpuPct} sub={h.load1 != null ? `Load ${h.load1.toFixed(2)}${h.cores ? ` on ${h.cores} cores` : ''}` : 'All cores'} />
            <Load id="memory" label="Memory" pct={h.memPct} sub={`${formatBytes(h.memUsedBytes)} of ${formatBytes(h.memTotalBytes)}`} />
            <div className="axp-fixer-watch__figure" data-axf-target="stat:fixer-watch.disk">
              <dt className="fx-small fx-muted">Disk free</dt>
              <dd className="axp-fixer-watch__value axp-fixer-watch__value--chip"><Chip tone={toneOf(h.diskUsedPct)}>{formatBytes(h.diskFreeBytes)}</Chip></dd>
              <dd className="axp-fixer-watch__sub"><Meter value={Math.round(h.diskUsedPct)} small label={`Disk used: ${Math.round(h.diskUsedPct)}%`} /></dd>
              <dd className="axp-fixer-watch__sub fx-small fx-muted">{Math.round(diskFreePct)}% free of {formatBytes(h.diskTotalBytes)} on {h.mount}</dd>
            </div>
          </dl>
        ) : <p className="axp-fixer-watch__empty fx-small fx-muted">{t.live ? 'Waiting for the first health sample…' : 'No health sample for this run.'}</p>}
        <div className="axp-fixer-watch__kill" role="group" aria-label="Kill switch" data-axf-target="group:fixer-watch.kill">
          <Button tone="danger" icon="x-circle" disabled={!t.canKill || asking || busy} busy={busy || t.killing} id="kill-switch"
            title={t.canKill ? 'Stop the fixer now (asks for a reason first)' : t.killing ? 'A kill is under way' : 'Nothing is running'} onClick={() => setAsking(true)}>
            Kill switch
          </Button>
        </div>
      </div>
      {asking && (
        <form className="axp-fixer-watch__killask" aria-label="Confirm the kill" data-axf-target="form:fixer-watch.kill-confirm" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
          <TextField label="Why are you stopping it?" value={reason} onChange={setReason} required autoFocus placeholder="A few words: it goes in the run's record and the alert"
            hint="Stopping ends the run. Whatever it has not finished stays unfinished." />
          <div className="axp-fixer-watch__killbtns fx-row fx-row--tight">
            <Button type="submit" tone="danger" icon="x-circle" busy={busy} disabled={reason.trim().length < REASON_MIN} id="kill-confirm">Stop the fixer</Button>
            <Button type="button" tone="quiet" icon="x" disabled={busy} id="kill-cancel" onClick={() => setAsking(false)}>Keep running</Button>
          </div>
        </form>
      )}
      {note && <Note tone={note.tone} className="axp-fixer-watch__killnote">{note.text}</Note>}
    </section>
  );
}
