/**
 * The public link of an album, for the owner (album screen): `xgallery.amberxai.com/<link name>`.
 *
 *   <AlbumLinkCard albumId={id} album={album} onChanged={reload} />
 *
 * - A public album shows its link in full, Copy link (one tap, also on a phone: the row opts out of tap-to-confirm)
 *   and Edit link. A public album without a link (its name was taken when it was made) says so and offers Make a link.
 * - A private album shows nothing: its link does not work while it is private (server/routes/links.py).
 * - Editing: what is typed is shown as the link it turns into (lower case, dashes for spaces, capitals do not matter;
 *   lib/linkname.ts mirrors the server), checked with the server as it is typed (GET /api/links/check) and saved with
 *   PUT /api/albums/<id>/link. A refusal is said in plain words under the field and the old link stays: another
 *   album already has it (409 link_taken), or the app itself uses the word, like login, upload, albums or api
 *   (409 link_reserved). Enter saves, Escape cancels.
 *
 * Every press is a framework Button, so it is a console-control@1 target (voice, REST, MCP) under
 * `view:album/section:public-link`: Copy link, Edit link, Save link, Cancel. Layout only, every value a theme token.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Button, ControlScope, Icon, Note, TextField, useRuntime } from '../axf/react';
import type { Album } from '../api/albums';
import { checkAlbumLink, getAlbumLink, linkErrorMessage, setAlbumLink, type AlbumLink } from '../api/links';
import { copyText } from '../lib/clipboard';
import { linkName, localRefusal } from '../lib/linkname';

export interface AlbumLinkCardProps {
  albumId: string;
  album: Album;
  /** the link was saved */
  onChanged?: (link: AlbumLink) => void;
}

const card: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 'var(--fx-dens-gap-sm)',
  padding: 'var(--fx-dens-gap-md)',
  border: 'var(--fx-border-w) solid var(--fx-border)',
  borderRadius: 'var(--fx-radius-md)',
  background: 'var(--fx-surface)',
  minInlineSize: 0,
};
const headRow: CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--fx-dens-gap-xs)', margin: 0, fontSize: 'var(--fx-type-scale-md)', color: 'var(--fx-text)' };
const urlText: CSSProperties = {
  display: 'block',
  padding: 'var(--fx-dens-gap-sm) var(--fx-dens-gap-md)',
  borderRadius: 'var(--fx-radius-sm)',
  background: 'var(--fx-surface2)',
  color: 'var(--fx-text)',
  fontFamily: 'var(--fx-font-mono)',
  fontSize: 'var(--fx-type-scale-sm)',
  overflowWrap: 'anywhere',
  userSelect: 'all',
  textDecoration: 'none',
};
const muted: CSSProperties = { margin: 0, fontSize: 'var(--fx-type-scale-sm)', color: 'var(--fx-muted)', overflowWrap: 'anywhere' };
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 'var(--fx-dens-gap-sm)' };
/* a finger needs 44 px whatever the skin's scale (the same floor as the album manager's grips): the card's buttons and field */
const CSS = `
@media (pointer: coarse) {
  .xg-link .fx-btn, .xg-link .fx-input { min-height: max(var(--fx-row-h), calc(var(--fx-font-size) * 3.2)); }
}
`;
const ONE_TAP = 'Copy link has to work with one tap on the phone (Brett, Dec 29 2026); nothing here deletes anything';

type Check = { state: 'idle' | 'checking' | 'ok' | 'refused'; message: string };

/** `https://xgallery.amberxai.com/amberx` → `xgallery.amberxai.com/` (what goes in front of the name while editing). */
function prefixOf(url: string | null): string {
  if (url) {
    try { const u = new URL(url); return `${u.host}/`; } catch { /* fall through */ }
  }
  return `${window.location.host}/`;
}

export function AlbumLinkCard({ albumId, album, onChanged }: AlbumLinkCardProps) {
  const rt = useRuntime();
  const [link, setLink] = useState<AlbumLink | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [check, setCheck] = useState<Check>({ state: 'idle', message: '' });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const seq = useRef(0);

  const load = useCallback(async () => {
    setLoadState((s) => (s === 'ready' ? s : 'loading'));
    try { setLink(await getAlbumLink(albumId)); setLoadState('ready'); }
    catch { setLoadState('error'); }
  }, [albumId]);

  // read again whenever the album changes (privacy switched, renamed, a link saved elsewhere)
  useEffect(() => { void load(); }, [load, album.private, album.updatedAt]);

  const clean = linkName(draft);

  // check the name with the server as it is typed (taken by another album?), after a short pause
  useEffect(() => {
    if (!editing) return;
    const local = localRefusal(clean);
    if (local === 'empty') { setCheck({ state: 'refused', message: 'Use at least one letter or number.' }); return; }
    if (local === 'reserved') { setCheck({ state: 'refused', message: `The app itself uses “${clean}” (like login, upload, albums or api). Pick a different one.` }); return; }
    if (clean === link?.link) { setCheck({ state: 'ok', message: 'This is the link it has now.' }); return; }
    const mine = ++seq.current;
    const ctl = new AbortController();
    setCheck({ state: 'checking', message: 'Checking…' });
    const t = window.setTimeout(() => {
      checkAlbumLink(albumId, clean, { signal: ctl.signal }).then((r) => {
        if (mine !== seq.current) return;
        setCheck(r.ok ? { state: 'ok', message: 'Free to use.' } : { state: 'refused', message: refusalText(r.reason, r.message) });
      }, () => { if (mine === seq.current) setCheck({ state: 'idle', message: '' }); });
    }, 300);
    return () => { window.clearTimeout(t); ctl.abort(); };
  }, [editing, clean, albumId, link?.link]);

  const startEdit = () => { setDraft(link?.link ?? linkName(album.title)); setSaveError(''); setCheck({ state: 'idle', message: '' }); setEditing(true); };
  const cancel = () => { setEditing(false); setSaveError(''); };

  const save = async () => {
    if (saving) return;
    setSaving(true); setSaveError('');
    try {
      const saved = await setAlbumLink(albumId, draft);
      setLink(saved);
      setEditing(false);
      rt.toast(`Link saved: ${saved.url ?? saved.link}`, 'success', 'Public link');
      onChanged?.(saved);
    } catch (e) {
      setSaveError(linkErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    if (!link?.url) return;
    if (await copyText(link.url)) rt.toast('Link copied.', 'success', 'Public link');
    else rt.toast('Could not copy. Select the link and copy it by hand.', 'warning', 'Public link');
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); void save(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  };

  if (album.private) return null;

  return (
    <ControlScope address="section:public-link">
      <style>{CSS}</style>
      <section className="xg-link" style={card} aria-label="Public link" data-xg-public-link>
        <h2 style={headRow}><Icon name="external" size={14} />Public link</h2>

        {loadState === 'loading' && <p style={muted} role="status" aria-live="polite">Loading the link…</p>}
        {loadState === 'error' && (
          <Note tone="warning">Could not load the link. <Button size="sm" tone="ghost" icon="refresh" onClick={() => void load()}>Try again</Button></Note>
        )}

        {loadState === 'ready' && !editing && (
          link?.url ? (
            <>
              <a style={urlText} href={link.url} target="_blank" rel="noopener" data-reload data-xg-link-url>{link.url}</a>
              <p style={muted}>Anyone with this link can see this album, and only this album, without signing in. Making the album private stops the link at once.</p>
              <div style={row} role="toolbar" aria-label="Public link" data-axf-toolbar="xgallery.album.link" data-axf-tap-confirm="off" data-axf-tap-confirm-reason={ONE_TAP}>
                <Button id="edit-link" icon="edit" onClick={startEdit}>Edit link</Button>
                <Button id="copy-link" tone="primary" icon="copy" onClick={() => void copy()}>Copy link</Button>
              </div>
            </>
          ) : (
            <>
              <p style={muted}>This album has no link yet, so nobody can open it from outside. Give it one to share it.</p>
              <div style={row} role="toolbar" aria-label="Public link" data-axf-toolbar="xgallery.album.link" data-axf-tap-confirm="off" data-axf-tap-confirm-reason={ONE_TAP}>
                <Button id="make-link" tone="primary" icon="plus" onClick={startEdit}>Make a link</Button>
              </div>
            </>
          )
        )}

        {loadState === 'ready' && editing && (
          <div onKeyDown={onKey} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--fx-dens-gap-sm)' }}>
            <TextField
              label="Link name"
              name="link"
              value={draft}
              onChange={(v) => { setDraft(v); setSaveError(''); }}
              autoFocus
              hint="Lower case, dashes for spaces. Capitals do not matter."
              error={saveError || (check.state === 'refused' ? check.message : undefined)}
            />
            <p style={muted} aria-live="polite" data-xg-link-preview>
              {clean ? <>The link will be <strong>{prefixOf(link?.url ?? null)}{clean}</strong>{check.state === 'ok' || check.state === 'checking' ? ` · ${check.message}` : ''}</> : 'Type a name for the link.'}
            </p>
            <div style={row} role="toolbar" aria-label="Edit public link" data-axf-toolbar="xgallery.album.link.edit" data-axf-tap-confirm="off" data-axf-tap-confirm-reason={ONE_TAP}>
              <Button id="cancel-link" tone="ghost" disabled={saving} onClick={cancel}>Cancel</Button>
              <Button id="save-link" tone="primary" icon="check" busy={saving} disabled={!clean} onClick={() => void save()}>Save link</Button>
            </div>
          </div>
        )}
      </section>
    </ControlScope>
  );
}

function refusalText(reason: string | null, fallback: string): string {
  if (reason === 'link_taken') return 'Another album already has this link. Pick a different one.';
  if (reason === 'link_reserved') return 'The app itself uses this word (like login, upload, albums or api). Pick a different one.';
  if (reason === 'link_empty') return 'Use at least one letter or number.';
  return fallback || 'This link cannot be used.';
}
