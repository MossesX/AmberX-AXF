/**
 * AlbumPrivacyDialog: the owner's privacy settings for one album, in the app's dialog asset.
 *
 *   <AlbumPrivacyDialog albumId={id} album={album} open={open} onClose={…} onChanged={…} />
 *
 * - Private switch: a private album leaves the public feed and every public list at once.
 * - Private link: shown in full, Copy private link, and Revoke link (asks first; the old link stops working for
 *   everyone who has it and a new one takes its place).
 * - Password: set, change or clear. People then need the link and the password. The password is never read back.
 *
 * Every change is saved as it is made; there is no Save button. Layout only below: every value is a theme token and
 * every control is the framework's.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent } from 'react';
import { Button, Icon, IconButton, Note, Switch, TextField, useAsset, useRuntime } from '../axf/react';
import {
  PASSWORD_MAX, PASSWORD_MIN, clearAlbumPassword, getAlbumPrivacy, makeShareLink, revokeShareLink, setAlbumPassword,
  setAlbumPrivate, shareErrorMessage, type AlbumPrivacy,
} from '../api/share';

export interface AlbumPrivacyDialogProps {
  albumId: string;
  /** The album as the screen has it: its title names the dialog, its `private` flag shows before the first answer. */
  album?: { id?: string; title?: string; private?: boolean } | null;
  /** Default true: a host may also mount the dialog only while it is open. */
  open?: boolean;
  onClose: () => void;
  /** Privacy, the password or the link changed: the screen reads the album again. */
  onChanged?: () => void;
}

const section: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-lg)', margin: 0, minInlineSize: 0 };
const divided: CSSProperties = { ...section, paddingBlockStart: 'var(--fx-dens-gap-2xl)', borderBlockStart: 'var(--fx-border-w) solid var(--fx-border)' };
const heading: CSSProperties = { margin: 0, fontSize: 'var(--fx-type-scale-md)' };
const plain: CSSProperties = { margin: 0 };
const linkText: CSSProperties = {
  display: 'block',
  padding: 'var(--fx-dens-gap-md) var(--fx-dens-gap-lg)',
  border: 'var(--fx-border-w) solid var(--fx-border)',
  borderRadius: 'var(--fx-radius-sm)',
  background: 'var(--fx-surface2)',
  fontFamily: 'var(--fx-font-mono)',
  fontSize: 'var(--fx-type-scale-sm)',
  overflowWrap: 'anywhere',
  userSelect: 'all',
};
const status: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 'var(--fx-dens-gap-xs)', margin: 0 };

type Busy = '' | 'private' | 'password' | 'clear' | 'revoke' | 'link';

/** Clipboard write that also works where the async clipboard is not offered (an older browser, a plain-http dev host). */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through to the selection copy */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch { return false; }
}

const postsLeft = (n: number) => `${n} ${n === 1 ? 'post' : 'posts'} left the feed because ${n === 1 ? 'it uses' : 'they use'} this album's photos or videos. ${n === 1 ? 'It comes' : 'They come'} back if the album is public again.`;

export function AlbumPrivacyDialog({ albumId, album, open = true, onClose, onChanged }: AlbumPrivacyDialogProps) {
  const rt = useRuntime();
  const dialog = useAsset('dialog').data;
  const panel = useRef<HTMLDivElement | null>(null);
  const [privacy, setPrivacy] = useState<AlbumPrivacy | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState<Busy>('');
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [hiddenPosts, setHiddenPosts] = useState(0);
  // the newest read wins, and nothing lands after the dialog is gone
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setLoadError('');
    try {
      const p = await getAlbumPrivacy(albumId);
      if (mine === seq.current) setPrivacy(p);
    } catch (e) {
      if (mine === seq.current) setLoadError(shareErrorMessage(e));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [albumId]);

  useEffect(() => {
    if (!open) return;
    setPrivacy(null);
    setPassword('');
    setPasswordError('');
    setError('');
    setConfirmRevoke(false);
    setHiddenPosts(0);
    void load();
    return () => { seq.current += 1; };
  }, [open, load]);

  // Escape closes (behaviour theme: windows.closeOnEscape); focus starts on the dialog so the key reaches it
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && rt.behavior().windows.closeOnEscape) { e.preventDefault(); onClose(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose, rt]);

  /** One change: run it, keep the answer, tell the screen. The first failure shows in the dialog. */
  const change = async (what: Busy, run: () => Promise<AlbumPrivacy>, done?: string): Promise<AlbumPrivacy | null> => {
    if (busy) return null;
    const mine = ++seq.current;
    setBusy(what);
    setError('');
    try {
      const next = await run();
      if (mine !== seq.current) return null;
      setPrivacy(next);
      if (next.hiddenPosts > 0) setHiddenPosts(next.hiddenPosts);
      if (done) rt.toast(done, 'success', 'Album privacy');
      onChanged?.();
      return next;
    } catch (e) {
      if (mine === seq.current) setError(shareErrorMessage(e));
      return null;
    } finally {
      if (mine === seq.current) setBusy('');
    }
  };

  const togglePrivate = (on: boolean) => {
    setConfirmRevoke(false);
    if (!on) setHiddenPosts(0);
    void change('private', () => setAlbumPrivate(albumId, on), on ? 'The album is private.' : 'The album is public.');
  };

  const savePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
      setPasswordError(`Use ${PASSWORD_MIN} to ${PASSWORD_MAX} characters.`);
      return;
    }
    const had = privacy?.hasPassword === true;
    const next = await change('password', () => setAlbumPassword(albumId, password), had ? 'Password changed.' : 'Password set.');
    if (next) setPassword('');
  };

  const clearPassword = () => {
    setPassword('');
    setPasswordError('');
    void change('clear', () => clearAlbumPassword(albumId), 'Password cleared. The link alone opens the album.');
  };

  const revoke = async () => {
    const next = await change('revoke', () => revokeShareLink(albumId), 'Link revoked. The old link no longer works.');
    if (next) setConfirmRevoke(false);
  };

  const copy = async () => {
    const url = privacy?.link?.url;
    if (!url) return;
    if (await copyText(url)) rt.toast('Private link copied.', 'success', 'Album privacy');
    else rt.toast('Could not copy. Select the link and copy it by hand.', 'warning', 'Album privacy');
  };

  if (!open) return null;

  const isPrivate = privacy ? privacy.private : album?.private === true;
  const link = privacy?.link ?? null;
  const hasPassword = privacy?.hasPassword === true;
  const title = album?.title ? `Privacy: ${album.title}` : 'Album privacy';
  const onBackdrop = (e: PointerEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && dialog.closeOnBackdrop && rt.behavior().windows.closeOnBackdrop) onClose();
  };

  return (
    <div className="fx-backdrop" onPointerDown={onBackdrop}>
      <div className="fx-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={panel} aria-busy={loading || !!busy || undefined}>
        <header className="fx-dialog__head">
          <Icon name="lock" size={18} />
          <h2>{title}</h2>
          <IconButton icon="x" label="Close dialog" size={16} onClick={onClose} />
        </header>
        <div className="fx-dialog__body">
          <div className="fx-stack">
            {loading && !privacy && <p className="fx-muted" style={plain} role="status" aria-live="polite">Loading…</p>}
            {loadError && (
              <div style={section}>
                <Note tone="danger">{loadError}</Note>
                <div className="fx-row fx-row--end" role="toolbar" aria-label="Album privacy">
                  <Button icon="refresh" onClick={() => void load()}>Try again</Button>
                </div>
              </div>
            )}

            {privacy && (
              <>
                <div style={section}>
                  <Switch
                    label="Private"
                    checked={isPrivate}
                    onChange={togglePrivate}
                    disabled={!!busy}
                    hint="Only people with the private link can see this album. It never shows in the public feed or the album list."
                  />
                  {hiddenPosts > 0 && isPrivate && <Note tone="warning">{postsLeft(hiddenPosts)}</Note>}
                  {error && <Note tone="danger">{error}</Note>}
                </div>

                {isPrivate && (
                  <section style={divided} aria-label="Private link">
                    <h3 style={heading}>Private link</h3>
                    {link ? (
                      <>
                        <span style={linkText} data-xg-share-link>{link.url}</span>
                        <p className="fx-muted" style={plain}>
                          {hasPassword ? 'Anyone with this link and the password can see the album.' : 'Anyone with this link can see the album.'}
                        </p>
                        {confirmRevoke ? (
                          <Note tone="warning">
                            Revoke this link? It stops working for everyone who has it, and a new link takes its place.
                          </Note>
                        ) : null}
                        <div className="fx-row fx-row--end" role="toolbar" aria-label="Private link">
                          {confirmRevoke ? (
                            <>
                              <Button tone="ghost" disabled={busy === 'revoke'} onClick={() => setConfirmRevoke(false)}>Keep link</Button>
                              <Button tone="danger" icon="trash" busy={busy === 'revoke'} onClick={() => void revoke()}>Revoke link</Button>
                            </>
                          ) : (
                            <>
                              <Button tone="danger" icon="trash" disabled={!!busy} onClick={() => setConfirmRevoke(true)}>Revoke link</Button>
                              <Button tone="primary" icon="copy" onClick={() => void copy()}>Copy private link</Button>
                            </>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="fx-muted" style={plain}>This album has no working link. Make one to share it.</p>
                        <div className="fx-row fx-row--end" role="toolbar" aria-label="Private link">
                          <Button tone="primary" icon="plus" busy={busy === 'link'} disabled={!!busy && busy !== 'link'}
                            onClick={() => void change('link', () => makeShareLink(albumId), 'New private link made.')}>
                            Make a private link
                          </Button>
                        </div>
                      </>
                    )}
                  </section>
                )}

                {isPrivate && (
                  <form style={divided} aria-label="Password" onSubmit={(e) => void savePassword(e)} noValidate>
                    <h3 style={heading}>Password</h3>
                    <p style={status} className={hasPassword ? undefined : 'fx-muted'}>
                      <Icon name={hasPassword ? 'lock' : 'key'} size={14} />
                      {hasPassword ? 'A password is set. People need the link and the password.' : 'No password. The link alone opens the album.'}
                    </p>
                    <TextField
                      label={hasPassword ? 'New password' : 'Password'}
                      name="album-password" type="password" autoComplete="new-password"
                      value={password}
                      onChange={(v) => { setPassword(v); if (passwordError) setPasswordError(''); }}
                      error={passwordError || undefined}
                      hint={`${PASSWORD_MIN} to ${PASSWORD_MAX} characters. It cannot be shown again: keep a copy to give out.`}
                      disabled={busy === 'password' || busy === 'clear'}
                    />
                    <div className="fx-row fx-row--end" role="toolbar" aria-label="Password">
                      {hasPassword && (
                        <Button tone="ghost" icon="x" busy={busy === 'clear'} disabled={!!busy && busy !== 'clear'} onClick={clearPassword}>Clear password</Button>
                      )}
                      <Button type="submit" tone="primary" icon="lock" busy={busy === 'password'} disabled={!password || (!!busy && busy !== 'password')}>
                        {hasPassword ? 'Change password' : 'Set password'}
                      </Button>
                    </div>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default AlbumPrivacyDialog;
