/**
 * Share links for James's gallery (server/share_links.py): the Share link dialog (an album or one photo or video; open
 * or with a password; an optional expiry) and the Share links page (`view:mcp-shares`), every link he made with
 * where it stands, its address to copy, and a switch to turn it off or on again.
 *
 * Framework controls only (Button, Switch, TextField, Container, Note), token-driven, phone first. Every button is a
 * console-control@1 target by itself, every field one this file registers (`setting:mcpshare.<id>`), every action a
 * command by name (`function:mcpshare.<x>`, registerShareActions).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { AxfRuntime } from '@console/axf/core';
import { Button, Container, Note, Switch, TextField, useControlTargets, useRuntime, type ControlTargetDef } from '@console/axf/react';
import { EmptyState, LoadingSkeleton } from '@console/emptyState';
import { pluginApi } from '@console/plugins';

export const SHARES_VIEW = 'mcp-shares';
export const SHARES_TITLE = 'Share links';
export const SHARE_DIALOG = 'hub-gallery.share';
const FOLDER = 'hub-gallery';
const api = pluginApi(FOLDER, 'Share links', { tokenHome: 'Home → Console token' });
const say = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

export type ShareKind = 'album' | 'file';
export type LinkStatus = 'on' | 'off' | 'expired' | 'broken';
export interface ShareLink {
  id: string; kind: ShareKind; target: string; targetName: string; label: string; path: string; url: string;
  hasPassword: boolean; expires: string | null; active: boolean; status: LinkStatus; created: string; views: number; lastViewed?: string | null;
}
const STATUS_LABELS: Record<LinkStatus, string> = { on: 'Working', off: 'Turned off', expired: 'Expired', broken: 'Stopped: what it shared is gone or private now' };

export const shareApi = {
  list: async (filter: { kind?: ShareKind; target?: string } = {}) => (await api.call<{ links: ShareLink[] }>(`gallery/links?${new URLSearchParams({ kind: filter.kind ?? '', target: filter.target ?? '' }).toString()}`)).links,
  create: (body: { kind: ShareKind; target: string; password?: string; expires?: string; label?: string }) => api.post<{ link: ShareLink }>('gallery/links', body),
  setActive: (id: string, active: boolean) => api.patch<{ link: ShareLink }>(`gallery/links/${id}`, { active }),
  remove: (id: string) => api.del<{ deleted: string }>(`gallery/links/${id}`),
};

/* ---------- the page's store ---------- */

let tick = 0;
const listeners = new Set<() => void>();
export const sharesPage = {
  get: (): number => tick,
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  refresh: () => { tick += 1; for (const l of listeners) l(); },
};
const useTick = (): number => useSyncExternalStore(sharesPage.subscribe, sharesPage.get);

/* ---------- commands ---------- */

export async function copyLink(rt: AxfRuntime, link: Pick<ShareLink, 'url'>): Promise<void> {
  try { await navigator.clipboard.writeText(link.url); rt.toast('Link copied.', 'success', SHARES_TITLE); } catch { rt.toast(`Copy this link: ${link.url}`, 'info', SHARES_TITLE); }
}
export async function setLinkActive(rt: AxfRuntime, id: string, active: boolean): Promise<boolean> {
  try { await shareApi.setActive(id, active); rt.toast(active ? 'The link works again.' : 'The link is turned off: it stops working now.', 'success', SHARES_TITLE); sharesPage.refresh(); return true; } catch (e) { rt.toast(say(e, 'The link couldn\'t be changed.'), 'danger', SHARES_TITLE); return false; }
}
export async function deleteLink(rt: AxfRuntime, id: string): Promise<boolean> {
  try { await shareApi.remove(id); rt.toast('The link is deleted.', 'success', SHARES_TITLE); sharesPage.refresh(); return true; } catch (e) { rt.toast(say(e, 'The link couldn\'t be deleted.'), 'danger', SHARES_TITLE); return false; }
}
/** Open the Share link dialog for an album (its id) or a file (its name). */
export function openShare(rt: AxfRuntime, kind: ShareKind, target: string, name: string): void {
  rt.openDialog(SHARE_DIALOG, { kind, target, name });
}

const linkNamed = async (word: string): Promise<ShareLink | undefined> => {
  const w = word.trim().toLowerCase();
  const all = await shareApi.list();
  return all.find((l) => l.id === w) ?? all.find((l) => l.label.toLowerCase() === w) ?? all.find((l) => l.targetName.toLowerCase() === w);
};

export function registerShareActions(rt: AxfRuntime): void {
  const open = () => rt.navigate(SHARES_VIEW);
  const pick = async (parts: string[], fn: (l: ShareLink) => unknown) => {
    const l = await linkNamed(parts.join(':'));
    if (!l) { rt.toast(`No share link "${parts.join(':')}" (give its id, label or what it shares).`, 'warning', SHARES_TITLE); return; }
    await fn(l);
  };
  rt.actions.register('mcpshare.open', open, { label: 'Open Share links', effect: 'navigate' });
  rt.actions.register('mcpshare.refresh', () => sharesPage.refresh(), { label: 'Share links: read the list again', effect: 'read' });
  rt.actions.register('mcpshare.copy', ([...p]) => void pick(p, (l) => copyLink(rt, l)), { label: 'Share links: copy a link (its id, label or what it shares)', params: true, effect: 'read' });
  rt.actions.register('mcpshare.off', ([...p]) => void pick(p, (l) => setLinkActive(rt, l.id, false)), { label: 'Share links: turn a link off (its id, label or what it shares)', params: true, effect: 'write' });
  rt.actions.register('mcpshare.on', ([...p]) => void pick(p, (l) => setLinkActive(rt, l.id, true)), { label: 'Share links: turn a link back on (its id, label or what it shares)', params: true, effect: 'write' });
  rt.actions.register('mcpshare.delete', ([...p]) => void pick(p, (l) => deleteLink(rt, l.id)), { label: 'Share links: delete a link for good (its id, label or what it shares)', params: true, effect: 'destructive' });
}

/* ---------- fields as console-control targets ---------- */

function fieldTarget(id: string, label: string, get: () => unknown, set: (v: string) => string | void, kind: 'text' | 'switch' = 'text'): ControlTargetDef {
  return {
    address: `setting:mcpshare.${id}`, kind: 'setting', label, detail: `${SHARES_TITLE} · ${kind === 'switch' ? 'Switch' : 'Field'}`, icon: kind === 'switch' ? 'sliders' : 'edit',
    keywords: ['share', 'share link', 'link', id], can: ['state', 'set', 'focus'],
    get, set: (v) => set(String(v ?? '').trim()) || undefined,
    state: () => ({ type: kind === 'switch' ? 'boolean' : 'text' }),
  };
}

const when = (iso: string | null | undefined): string => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(); };
const today = (): string => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

/* ---------- one link ---------- */

function LinkRow({ link }: { link: ShareLink }) {
  const rt = useRuntime();
  const [busy, setBusy] = useState(false);
  const flip = async (on: boolean) => { setBusy(true); await setLinkActive(rt, link.id, on); setBusy(false); };
  return (
    <li className="fx-stack fx-stack--xs" data-axf-target={`row:mcpshare/${link.id}`}>
      <div className="fx-row fx-row--between fx-row--wrap">
        <strong>{link.label || link.targetName}</strong>
        <span className="fx-small fx-muted">{STATUS_LABELS[link.status]}</span>
      </div>
      <span className="fx-small fx-muted">
        {link.kind === 'album' ? `Album ${link.targetName}` : link.targetName} · {link.hasPassword ? 'Needs a password' : 'Open to anyone with the link'}
        {link.expires ? ` · Until ${when(link.expires)}` : ' · No expiry'} · Opened {link.views} time{link.views === 1 ? '' : 's'}
      </span>
      <span className="fx-small" style={{ overflowWrap: 'anywhere' }}>{link.url}</span>
      <div className="fx-row fx-row--tight fx-row--wrap">
        <Switch label={`${link.label || link.targetName}: link works`} text="Link works" checked={link.active} disabled={busy} onChange={(v) => void flip(v)} />
        <Button size="sm" icon="copy" id={`mcpshare-copy-${link.id}`} aria-label={`Copy the link to ${link.targetName}`} onClick={() => void copyLink(rt, link)}>Copy</Button>
        <Button size="sm" tone="danger" icon="trash" id={`mcpshare-delete-${link.id}`} aria-label={`Delete the link to ${link.targetName}`} confirm={`Delete this link to ${link.targetName}? It stops working, and the same address can't be made again.`} onClick={() => void deleteLink(rt, link.id)}>Delete</Button>
      </div>
    </li>
  );
}

function useLinks(filter: { kind?: ShareKind; target?: string }): { links: ShareLink[] | null; error: string } {
  const t = useTick();
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => { shareApi.list(filter).then((l) => { setLinks(l); setError(''); }, (e: unknown) => setError(say(e, 'The share links couldn\'t be read.'))); }, [filter.kind, filter.target]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load, t]);
  return { links, error };
}

/* ---------- the dialog: make a link to an album or a file ---------- */

export function ShareDialog({ kind, target, name, close }: { kind: ShareKind; target: string; name: string; close: () => void }) {
  const rt = useRuntime();
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [expires, setExpires] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<ShareLink | null>(null);
  const [error, setError] = useState('');
  const { links } = useLinks({ kind, target });
  useControlTargets([
    fieldTarget('password-on', 'Needs a password', () => needsPassword, (v) => setNeedsPassword(v === 'true' || v === 'on' || v === 'yes'), 'switch'),
    fieldTarget('password', 'Link password', () => (password ? 'set' : ''), (v) => { if (v && v.length < 4) return 'A link password has at least 4 characters'; setPassword(v); setNeedsPassword(!!v); }),
    fieldTarget('expires', 'Expires on (YYYY-MM-DD)', () => expires, (v) => { if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'The expiry is a date: YYYY-MM-DD'; setExpires(v); }),
    fieldTarget('label', 'Link name', () => label, (v) => setLabel(v)),
  ], `share:${kind}:${target}`);
  const valid = !needsPassword || password.length >= 4;
  const make = async () => {
    setBusy(true); setError('');
    try {
      const { link } = await shareApi.create({ kind, target, password: needsPassword ? password : '', expires, label });
      setMade(link); sharesPage.refresh();
      await copyLink(rt, link);
    } catch (e) { setError(say(e, 'The link couldn\'t be made.')); }
    setBusy(false);
  };
  return (
    <div className="fx-stack" data-axf-target="panel:mcpshare.dialog">
      <p className="fx-small fx-muted">{kind === 'album' ? `A link to the album ${name}: whoever has it sees the photos and videos in it, nothing else.` : `A link to ${name} only.`}</p>
      {error && <Note tone="danger">{error}</Note>}
      {made ? (
        <div className="fx-stack">
          <Note tone="success">The link is made{made.hasPassword ? ' and needs the password you set' : ''}. It's copied: paste it wherever you want to share it.</Note>
          <span className="fx-small" style={{ overflowWrap: 'anywhere' }}>{made.url}</span>
          <div className="fx-row fx-row--wrap">
            <Button icon="copy" id="mcpshare-dialog-copy" onClick={() => void copyLink(rt, made)}>Copy again</Button>
            <Button icon="plus" id="mcpshare-dialog-another" onClick={() => { setMade(null); setPassword(''); setNeedsPassword(false); }}>Make another</Button>
            <Button tone="primary" icon="check" id="mcpshare-dialog-done" onClick={close}>Done</Button>
          </div>
        </div>
      ) : (
        <div className="fx-stack">
          <Switch label="Needs a password" checked={needsPassword} onChange={setNeedsPassword} hint="Off: anyone with the link can open it. On: they also need the password you set here." />
          {needsPassword && <TextField label="Link password" type="password" value={password} onChange={setPassword} hint="At least 4 characters. Send it to them separately from the link." />}
          <TextField label="Expires on" type="date" value={expires} onChange={setExpires} hint={`Optional: the link stops working after this day. Empty = it never expires (for example ${today()}).`} />
          <TextField label="Link name" value={label} onChange={setLabel} placeholder="Who it's for (only you see this)" />
          <div className="fx-row fx-row--wrap">
            <Button tone="primary" icon="external" id="mcpshare-dialog-make" busy={busy} disabled={!valid} onClick={() => void make()}>Make the link</Button>
            <Button icon="x" id="mcpshare-dialog-cancel" onClick={close}>Cancel</Button>
          </div>
        </div>
      )}
      {links && links.length > 0 && (
        <Container title={`Links to ${name}`} icon="external">
          <ul className="fx-stack">{links.map((l) => <LinkRow key={l.id} link={l} />)}</ul>
        </Container>
      )}
    </div>
  );
}

export const shareDialogs = {
  [SHARE_DIALOG]: {
    title: 'Share link', icon: 'external', searchable: false,
    render: (props: Record<string, unknown>, close: () => void) => (
      <ShareDialog kind={props.kind === 'album' ? 'album' : 'file'} target={String(props.target ?? '')} name={String(props.name ?? props.target ?? '')} close={close} />
    ),
  },
};

/* ---------- the page: every link he made ---------- */

export function SharesPage() {
  const rt = useRuntime();
  const { links, error } = useLinks({});
  const working = links?.filter((l) => l.status === 'on').length ?? 0;
  return (
    <div className="fx-stack fx-stack--lg" data-axf-target="panel:mcpshare.page">
      <Container title={SHARES_TITLE} icon="external" actions={(
        <div className="fx-row fx-row--tight fx-row--wrap">
          <Button size="sm" icon="grid" id="mcpshare-gallery" onClick={() => rt.dispatch('mcpgallery.open')}>Gallery</Button>
          <Button size="sm" icon="refresh" id="mcpshare-refresh" onClick={() => sharesPage.refresh()}>Refresh</Button>
        </div>
      )}>
        <div className="fx-stack">
          {error && <Note tone="danger">{error}</Note>}
          {!links && !error && <LoadingSkeleton rows={3} label="Loading the share links" />}
          {links && <p className="fx-small fx-muted">{links.length} link{links.length === 1 ? '' : 's'}, {working} working. Turn one off and it stops at once; turn it on again and the same address works again.</p>}
          {links && links.length === 0 && <EmptyState icon="external">No share links yet. In the Gallery, open an album or a photo and press Share link.</EmptyState>}
          {links && links.length > 0 && <ul className="fx-stack">{links.map((l) => <LinkRow key={l.id} link={l} />)}</ul>}
        </div>
      </Container>
    </div>
  );
}
