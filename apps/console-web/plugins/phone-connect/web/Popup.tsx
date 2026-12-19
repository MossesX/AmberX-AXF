/**
 * Phone pop-up (popup@1): the console's own page for one pop-up a feature raised on Brett's phone (server/popups.py).
 * The phone's notification opens it (`?axf-open=phone.popup:<id>`); a framework dialog, phone first, tokens only.
 * His tap here, with his own signed-in browser, is the answer (personOnly on the server). Approval and veto pop-ups
 * are not answered here: they are decided on the phone's approval prompt, as always.
 */
import { useEffect, useState } from 'react';
import { Button } from '@console/axf/react';
import { phone, type WireError } from './client';
import './phone-connect.css';

export const POPUP_DIALOG = 'phone-connect.popup';

export type PopupStyle = 'primary' | 'neutral' | 'danger' | 'success' | 'ghost' | 'quiet';
export interface PopupButton { id: string; label: string; style: PopupStyle }
export interface PopupAnswer { button: string; how: 'tap' | 'timeout'; at: string; by: { kind: string; who?: string } }
export interface Popup {
  id: string; kind: 'custom' | 'approval' | 'veto'; title: string; message?: string; details?: string; buttons: PopupButton[];
  default: string; timeoutSeconds: number; expiresAt: string; state: 'open' | 'answered' | 'expired' | 'cancelled';
  answer: PopupAnswer | null; source?: string; at: string;
}

function left(expiresAt: string, now: number): string {
  const s = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`;
}

/** What happened, in one line, once it is no longer open. */
export function outcome(p: Popup): string {
  const label = (id: string) => p.buttons.find((b) => b.id === id)?.label ?? id;
  if (p.state === 'cancelled') return 'Taken back: nothing to answer any more.';
  if (p.state === 'expired') return 'No answer in time, and it had no default.';
  if (p.answer?.how === 'timeout') return `No answer in time: "${label(p.answer.button)}" was used.`;
  return p.answer ? `Answered: ${label(p.answer.button)}.` : '';
}

export function PopupDialog({ id, close }: { id: string; close: () => void }) {
  const [p, setP] = useState<Popup | null>(null);
  const [err, setErr] = useState<WireError | null>(null);
  const [busy, setBusy] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let live = true;
    const load = async () => {
      const r = await phone<{ popup?: Popup }>(`popups/${encodeURIComponent(id)}`);
      if (!live) return;
      if (r.popup) { setP(r.popup); setErr(null); } else if (r.error) setErr(r.error);
    };
    void load();
    const t = setInterval(() => { setNow(Date.now()); void load(); }, 3000);
    return () => { live = false; clearInterval(t); };
  }, [id]);
  const tap = async (button: string) => {
    setBusy(button);
    const r = await phone<{ popup?: Popup }>(`popups/${encodeURIComponent(id)}/answer`, { button });
    setBusy('');
    if (r.popup) setP(r.popup); else if (r.error) setErr(r.error);
  };
  if (!p) return <div className="axp-popup"><p className="axp-popup__muted">{err ? err.message : 'Loading…'}</p></div>;
  const open = p.state === 'open';
  const answerable = open && p.kind === 'custom';
  const fallback = p.buttons.find((b) => b.id === p.default)?.label;
  return (
    <div className="axp-popup" data-axf-target={`dialog:${POPUP_DIALOG}`}>
      <h2 className="axp-popup__title">{p.title}</h2>
      {p.message ? <p className="axp-popup__message">{p.message}</p> : null}
      {p.details ? <p className="axp-popup__details">{p.details}</p> : null}
      {open ? (
        <p className="axp-popup__muted">{fallback ? `No answer in ${left(p.expiresAt, now)} = "${fallback}".` : `Open for ${left(p.expiresAt, now)}.`}{p.source ? ` · from ${p.source}` : ''}</p>
      ) : <p className="axp-popup__outcome">{outcome(p)}</p>}
      {!answerable && open ? <p className="axp-popup__muted">Decide this one on your phone's approval prompt or on axHub.</p> : null}
      {err ? <p className="axp-popup__muted">{err.message}</p> : null}
      <div className="axp-popup__buttons">
        {answerable ? p.buttons.map((b) => (
          <Button key={b.id} tone={b.style} busy={busy === b.id} disabled={!!busy} onClick={() => void tap(b.id)}>{b.label}</Button>
        )) : <Button tone="neutral" onClick={close}>Close</Button>}
      </div>
    </div>
  );
}
