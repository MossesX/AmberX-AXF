/**
 * Tips (mockup). A Venmo and a PayPal button; each opens a dialog with amount presets, a custom amount and Send. Send
 * shuts the dialog and hands the amount to `onTip`. Nothing leaves the page: no links, no calls, no money moves.
 *
 * The dialog is drawn on the framework's dialog surface (fx-backdrop / fx-dialog, the dialog asset's look) rather than
 * registered in the app's dialog map, so the tip bar works wherever it is dropped and can hand `onTip` straight through.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button, IconButton, TextField } from '../axf/react';
import './tips.css';

export type TipVia = 'venmo' | 'paypal';

const PRESETS = [2, 5, 10, 20] as const;
const MAX = 500;

const NAME: Record<TipVia, string> = { venmo: 'Venmo', paypal: 'PayPal' };

/** Brand marks, drawn locally (no remote images). They take the text colour of the control they sit in. */
function VenmoMark() {
  return (
    <svg className="xg-tip__mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M19.6 3c.7 1.1 1 2.3 1 3.8 0 4.7-4 10.8-7.3 15.2H5.8L2.8 4.1l6.6-.6 1.6 12.8c1.5-2.4 3.3-6.2 3.3-8.8 0-1.4-.2-2.4-.6-3.2L19.6 3z" />
    </svg>
  );
}

function PayPalMark() {
  return (
    <svg className="xg-tip__mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M8.3 21.5H4.6c-.3 0-.5-.3-.5-.6L6.8 3.5c.1-.4.4-.7.8-.7h6.3c3.6 0 5.7 1.8 5.1 5.2-.6 3.8-3.1 5.8-6.6 5.8h-2c-.4 0-.7.3-.8.7l-1.3 7z" />
      <path fill="currentColor" opacity="0.6" d="M20.3 8.4c.6 3.6-1.7 6.9-5.9 6.9h-1.6c-.4 0-.7.3-.8.7l-1 6.4c0 .2-.2.4-.5.4H8l.2-1.1 1.2-6.9c.1-.4.4-.7.8-.7h2c3.5 0 6-2 6.6-5.8.3-.1 1 .4 1.5 1.1z" />
    </svg>
  );
}

const Mark = ({ via }: { via: TipVia }) => (via === 'venmo' ? <VenmoMark /> : <PayPalMark />);

const money = (n: number) => `$${n.toFixed(n % 1 ? 2 : 0)}`;

/** A typed amount as dollars, or null when it isn't one we would send. */
function parseAmount(text: string): number | null {
  const t = text.trim().replace(/^\$/, '');
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 && n <= MAX ? Math.round(n * 100) / 100 : null;
}

/* ---------------- dialog ---------------- */

function TipDialog({ via, onSend, onClose }: { via: TipVia; onSend: (amount: number) => void; onClose: () => void }) {
  const [preset, setPreset] = useState<number | null>(5);
  const [custom, setCustom] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => { panel.current?.focus(); }, []);

  const typed = custom.trim() !== '';
  const parsed = parseAmount(custom);
  const amount = typed ? parsed : preset;
  const error = typed && parsed === null ? `Enter an amount from $1 to ${money(MAX)}, cents optional.` : undefined;

  const send = () => { if (amount) onSend(amount); };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
  };

  return createPortal(
    <div className="fx-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fx-dialog xg-tip__dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={panel} onKeyDown={onKey}>
        <header className="fx-dialog__head">
          <Mark via={via} />
          <h2 id={titleId}>Tip with {NAME[via]}</h2>
          <IconButton icon="x" size={16} label="Close" onClick={onClose} />
        </header>
        <div className="fx-dialog__body xg-tip__body">
          <p className="xg-tip__mock" role="note">Mockup: no money moves. Nothing is sent to {NAME[via]}.</p>
          <div className="xg-tip__presets" role="group" aria-label="Amount">
            {PRESETS.map((p) => (
              <Button
                key={p}
                tone={!typed && preset === p ? 'primary' : 'neutral'}
                aria-pressed={!typed && preset === p}
                onClick={() => { setPreset(p); setCustom(''); }}
              >
                {money(p)}
              </Button>
            ))}
          </div>
          <TextField label="Custom amount" type="text" value={custom} onChange={setCustom} placeholder="$ 0.00" error={error} />
          <div className="xg-tip__actions">
            <Button tone="ghost" onClick={onClose}>Cancel</Button>
            <Button tone="primary" icon="arrow-right" disabled={!amount} onClick={send}>
              {amount ? `Send ${money(amount)}` : 'Send'}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------------- tip bar ---------------- */

export interface TipBarProps {
  onTip: (amount: number, via: TipVia) => void;
}

/** Two tip buttons, Venmo and PayPal. Each opens the tip dialog; Send closes it and calls `onTip`. */
export function TipBar({ onTip }: TipBarProps) {
  const [open, setOpen] = useState<TipVia | null>(null);
  return (
    <div className="xg-tip" role="toolbar" aria-label="Send a tip">
      {(['venmo', 'paypal'] as const).map((via) => (
        <Button key={via} className="xg-tip__btn" aria-label={`Tip with ${NAME[via]}`} onClick={() => setOpen(via)}>
          <Mark via={via} />
          {NAME[via]}
        </Button>
      ))}
      {open && (
        <TipDialog
          via={open}
          onClose={() => setOpen(null)}
          onSend={(amount) => { setOpen(null); onTip(amount, open); }}
        />
      )}
    </div>
  );
}

/* ---------------- tip line (chat) ---------------- */

export interface TipLineProps {
  name: string;
  amount: number;
  via: TipVia;
}

/** One tip as a chat line: "<name> tipped $5 with Venmo". */
export function TipLine({ name, amount, via }: TipLineProps) {
  return (
    <div className="xg-tipline" role="status">
      <span className="xg-tipline__badge"><Mark via={via} /></span>
      <span className="xg-tipline__text">
        <strong>{name}</strong> tipped <strong className="xg-tipline__amount">{money(amount)}</strong> with {NAME[via]}
      </span>
    </div>
  );
}
