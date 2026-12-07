/**
 * Share-link dialog for one thread.
 *
 * No live link: a form (optional expiry day, optional passcode) and Create. A live link: its state (expiry,
 * passcode) with "Create a new link" (the server revokes the old one) and Revoke (asks first). After Create the url
 * is shown once, with Copy link and a select-all field to copy by hand; it cannot be shown again because the server
 * keeps only a hash of the token.
 *
 * The threads list owns the open state: it renders this while open and gets onClose / onChanged back. The dialog
 * uses the framework dialog surface (fx-backdrop / fx-dialog) so it looks like every other dialog in the app.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, Field, Icon, Note, TextField } from '../axf/react';
import { createShare, createShareBody, formatExpiry, revokeShare, todayIn, type CreatedShare, type ShareState } from './api';
import './ShareDialog.css';

export interface ShareDialogProps {
  threadId: number | string;
  threadName: string;
  share: ShareState | null;
  onClose: () => void;
  /** Called after a link is created or revoked, so the caller can reload its share state. */
  onChanged: () => void;
}

type Mode = 'live' | 'form' | 'created';

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export default function ShareDialog({ threadId, threadName, share, onClose, onChanged }: ShareDialogProps) {
  // The dialog keeps its own copy: after a revoke or create it shows the new state without waiting for the caller.
  const [current, setCurrent] = useState<ShareState | null>(share);
  const [mode, setMode] = useState<Mode>(share ? 'live' : 'form');
  const [expiryDate, setExpiryDate] = useState('');
  const [passcode, setPasscode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [created, setCreated] = useState<CreatedShare | null>(null);
  const [copied, setCopied] = useState<'' | 'done' | 'manual'>('');
  const panelRef = useRef<HTMLDivElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  const close = () => {
    if (!busy) onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (confirmRevoke) setConfirmRevoke(false);
      else close();
    }
  };

  const today = todayIn();
  const dateError = expiryDate && expiryDate < today ? 'Pick today or a later day.' : '';

  const create = async () => {
    setError('');
    setNotice('');
    try {
      createShareBody({ expiryDate, passcode });
    } catch (e) {
      setError(message(e));
      return;
    }
    setBusy(true);
    try {
      const made = await createShare(threadId, { expiryDate, passcode });
      setCreated(made);
      setCurrent({ id: made.id, expiresAt: made.expiresAt, hasPasscode: made.hasPasscode });
      setMode('created');
      setCopied('');
      setPasscode('');
      setExpiryDate('');
      onChanged();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!current) return;
    setError('');
    setBusy(true);
    try {
      await revokeShare(current.id);
      setCurrent(null);
      setCreated(null);
      setConfirmRevoke(false);
      setMode('form');
      setNotice('The link was revoked. It stopped working at once.');
      onChanged();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const selectUrl = () => {
    const el = urlRef.current;
    if (!el) return;
    el.focus();
    el.select();
    el.setSelectionRange(0, el.value.length);
  };

  const copy = async () => {
    if (!created) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(created.url);
      setCopied('done');
    } catch {
      // No clipboard access (plain http, an old browser, a denied permission): select the field for a manual copy.
      selectUrl();
      setCopied('manual');
    }
  };

  const expiryText = (iso: string | null) => (iso ? formatExpiry(iso) : 'Never');

  return (
    <div className="fx-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="fx-dialog tt-share"
        role="dialog"
        aria-modal="true"
        aria-label={`Share ${threadName}`}
        tabIndex={-1}
        ref={panelRef}
        onKeyDown={onKeyDown}
      >
        <header className="fx-dialog__head">
          <Icon name="external" size={18} />
          <h2>Share link</h2>
          <button type="button" className="fx-iconbtn" onClick={close} aria-label="Close dialog" disabled={busy}>
            <Icon name="x" size={16} />
          </button>
        </header>
        <div className="fx-dialog__body fx-stack">
          <p className="tt-share__thread">
            <span className="fx-muted">Thread</span> <strong>{threadName || `#${threadId}`}</strong>
          </p>

          {error && <Note tone="danger" icon="x-circle">{error}</Note>}
          {notice && <Note tone="success" icon="check-circle">{notice}</Note>}

          {mode === 'created' && created && (
            <div className="fx-stack">
              <Note tone="warning" icon="alert">
                Copy this link now. It cannot be shown again: only a fingerprint of it is stored. If it is lost, create a new link.
              </Note>
              <Field label="Share link" hint={copied === 'manual' ? 'Copying is blocked here. The link is selected: copy it with your keyboard or the long-press menu.' : 'Anyone with this link can read this one thread.'}>
                {(id, describedBy) => (
                  <input
                    id={id}
                    ref={urlRef}
                    className="fx-input fx-field__input fx-mono"
                    type="text"
                    readOnly
                    value={created.url}
                    aria-describedby={describedBy}
                    onFocus={(e) => e.currentTarget.select()}
                    onClick={(e) => e.currentTarget.select()}
                    spellCheck={false}
                  />
                )}
              </Field>
              <dl className="tt-share__facts">
                <dt>Expires</dt>
                <dd>{expiryText(created.expiresAt)}</dd>
                <dt>Passcode</dt>
                <dd>{created.hasPasscode ? 'Yes' : 'No'}</dd>
              </dl>
              <div className="fx-row fx-row--end">
                <Button onClick={close}>Done</Button>
                <Button tone="primary" icon={copied === 'done' ? 'check' : 'copy'} onClick={() => void copy()}>
                  {copied === 'done' ? 'Copied' : 'Copy link'}
                </Button>
              </div>
            </div>
          )}

          {mode === 'live' && current && (
            <div className="fx-stack">
              <dl className="tt-share__facts">
                <dt>Link</dt>
                <dd>Live</dd>
                <dt>Expires</dt>
                <dd>{expiryText(current.expiresAt)}</dd>
                <dt>Passcode</dt>
                <dd>{current.hasPasscode ? 'Yes' : 'No'}</dd>
              </dl>
              <p className="fx-muted tt-share__text">The link itself was shown once when it was made and cannot be shown again. Create a new link to get one you can copy.</p>
              {confirmRevoke ? (
                <div className="fx-stack">
                  <Note tone="danger" icon="alert">Revoke this link? Anyone who has it loses access at once. This cannot be undone.</Note>
                  <div className="fx-row fx-row--end">
                    <Button onClick={() => setConfirmRevoke(false)} disabled={busy}>Keep link</Button>
                    <Button tone="danger" icon="trash" busy={busy} onClick={() => void revoke()}>Revoke link</Button>
                  </div>
                </div>
              ) : (
                <div className="fx-row fx-row--end">
                  <Button tone="danger" icon="trash" onClick={() => setConfirmRevoke(true)} disabled={busy}>Revoke</Button>
                  <Button tone="primary" icon="refresh" onClick={() => { setError(''); setMode('form'); }} disabled={busy}>Create a new link</Button>
                </div>
              )}
            </div>
          )}

          {mode === 'form' && (
            <form
              className="fx-stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (!dateError && !busy) void create();
              }}
            >
              {current && <Note tone="warning" icon="alert">The current link stops working as soon as the new one is created.</Note>}
              <TextField
                label="Expires on (optional)"
                type="date"
                value={expiryDate}
                onChange={setExpiryDate}
                error={dateError || undefined}
                hint="The link works until the end of that day, Eastern time. Leave empty for a link that never expires."
                disabled={busy}
              />
              <TextField
                label="Passcode (optional)"
                value={passcode}
                onChange={setPasscode}
                hint="Whoever opens the link must type this. Send it separately from the link."
                autoComplete="off"
                disabled={busy}
              />
              <div className="fx-row fx-row--end">
                {current ? (
                  <Button onClick={() => { setError(''); setMode('live'); }} disabled={busy}>Back</Button>
                ) : (
                  <Button onClick={close} disabled={busy}>Cancel</Button>
                )}
                <Button tone="primary" icon="plus" type="submit" busy={busy} disabled={!!dateError}>
                  {current ? 'Create new link' : 'Create link'}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
