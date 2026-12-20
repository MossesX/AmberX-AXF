/**
 * Phone pop-up (popup@1): the console's own page for one pop-up a feature raised on Brett's phone (server/popups.py).
 * The phone's notification opens it (`?axf-open=phone.popup:<id>`); a framework dialog, phone first, tokens only.
 * His tap here, with his own signed-in browser, is the answer (personOnly on the server).
 *
 * Approvals and vetoes pop here too (Brett, Dec 20 2026), in the phone's overlay: Approve / Deny, and for a veto its
 * countdown with Deny (and Approve now / Shelve when the hub offers them). The tap is decided by the hub through the
 * console's own deciding seams (lib-hub's veto host, lib-approvals' host: the approvals relay lends them where this
 * browser can decide), never by this plugin; the page then records the tap and the hub's answer on the pop-up. A page
 * with no seam says so and offers the approval's page on axHub. The phone's approval prompt keeps working as always.
 *
 * Every notification the console sends the phone is a pop-up too (kind `alert`): the phone's overlay opens this page
 * on it with its title, body and buttons (the notification type's own commands, Open for its link, OK). A button
 * with a target opens it after the tap is recorded; with more alert pop-ups waiting, the next one shows.
 *
 * The floating card (Brett, Dec 20 2026): the Phone Connect app shows the same pop-up as a web card over whatever is
 * on the phone's screen (PopupOverlay.kt, "display over other apps"). It loads the console in page mode on the view
 * `POPUP_CARD_VIEW` with the pop-up's id in the address (`cardUrl`), and `PopupCard` draws the pop-up there with no
 * dialog around it. The card talks to the app through `window.AxfPhonePopup` (`PhonePopupBridge`): `ready` once the
 * pop-up is on the page (only then does the app put the card on screen), `size` for the card's height, `close` when it
 * is hidden or done, `failed` when the pop-up can't be read (the app then falls back to its native prompt and the
 * notification). Approve / Deny / the veto's Deny go the same way as in the dialog: the hub decides.
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Note, useRuntime } from '@console/axf/react';
import type { AxfRuntime } from '@console/axf/core';
import { formatCountdown, vetoHost, type VetoAction } from '@console/axf/libs/hub/veto';
import { approvalsHost } from '@console/axf/libs/approvals/react';
import type { ApprovalItem } from '@console/axf/libs/approvals';
import { phone, type WireError } from './client';
import './phone-connect.css';

export const POPUP_DIALOG = 'phone-connect.popup';
/** The console view the phone's floating card shows in page mode (PopupOverlay.kt `CARD_VIEW`). */
export const POPUP_CARD_VIEW = 'phone-connect-popup-card';
/** The address parameter that names the card's pop-up (PopupOverlay.kt `CARD_QUERY`; server/popups.py `card`). */
export const POPUP_CARD_QUERY = 'axf-popup';
/** How long a finished card keeps showing what happened before it leaves (LinkRules.kt `OUTCOME_SHOWN_MS`). */
export const CARD_OUTCOME_MS = 4000;

export type PopupStyle = 'primary' | 'neutral' | 'danger' | 'success' | 'ghost' | 'quiet';
export interface PopupButton { id: string; label: string; style: PopupStyle; target?: string }
/** What an alert pop-up shows of its notification: its type, and the priority the Notifications panel gave it. */
export interface PopupAlert { notifyId: string; kind: string; priority: 'normal' | 'high' | 'urgent' }
/** What the hub answered a tap on an approval or veto pop-up (kept with the answer, or with the last try when it failed). */
export interface PopupRelay { ok: boolean; state?: string; code?: string; message?: string }
export interface PopupAnswer { button: string; how: 'tap' | 'timeout'; at: string; by: { kind: string; who?: string }; relay?: PopupRelay }
/** The approval an approval / veto pop-up shows: which one on the hub, its revision, and its page there. */
export interface PopupApproval { approvalId: string; tool?: string; rev?: number; hubPage: string }
export interface Popup {
  id: string; kind: 'custom' | 'approval' | 'veto' | 'alert'; title: string; message?: string; details?: string; buttons: PopupButton[];
  default: string; timeoutSeconds: number; expiresAt: string; state: 'open' | 'answered' | 'expired' | 'cancelled';
  answer: PopupAnswer | null; source?: string; at: string; alert?: PopupAlert; approval?: PopupApproval; gone?: boolean;
  lastTry?: { button: string; at: string; relay: PopupRelay };
}

/** A veto pop-up's button → the hub's veto action. */
export const VETO_OF: Record<string, VetoAction> = { deny: 'deny', approve: 'approve-now', shelve: 'shelve' };
const NO_SEAM = "This page can't sign that for you: the console's approvals relay isn't reachable from here. Open it on axHub, or use the phone's approval prompt.";

/** The pop-up as the item lib-approvals' host decides on (only what a host reads: id, kind, title, revision, its hub page). */
export function approvalItem(p: Popup): ApprovalItem {
  const veto = p.kind === 'veto';
  return {
    kind: veto ? 'held' : 'approval', id: p.approval?.approvalId ?? '', tool: p.approval?.tool ?? '', title: p.title, description: '', summary: p.message ?? '',
    command: '', createdAt: p.at, expiresAt: p.expiresAt, url: p.approval?.hubPage ?? '', decisions: veto ? ['deny', 'approve'] : ['approve', 'decline'],
    revision: p.approval?.rev ?? null, veto: null, source: null,
  };
}

export interface DecideSeams { vetoAct?: (id: string, action: VetoAction) => Promise<{ ok: boolean; state?: string; error?: string }>; approvalDecide?: (item: ApprovalItem, d: 'approve' | 'decline') => Promise<{ ok: boolean; message: string }> }

/**
 * One tap on an approval / veto pop-up → the hub's answer, through the seam for its kind. Never ok unless the hub
 * (through the host) said so; no seam = nothing decided, and it says where to decide instead.
 */
export async function decide(p: Popup, button: string, seams: DecideSeams): Promise<PopupRelay> {
  if (!p.approval?.approvalId) return { ok: false, code: 'invalid', message: 'This pop-up carries no approval.' };
  try {
    if (p.kind === 'veto') {
      const action = VETO_OF[button];
      if (!action || !seams.vetoAct) return { ok: false, code: action ? 'no_seam' : 'invalid', message: action ? NO_SEAM : `${button} is not a veto action.` };
      const r = await seams.vetoAct(p.approval.approvalId, action);
      return { ok: r.ok === true, ...(r.state ? { state: r.state } : {}), ...(r.ok ? {} : { code: 'refused', message: r.error || 'axHub did not take it. Nothing was decided.' }) };
    }
    if (button !== 'approve' && button !== 'deny') return { ok: false, code: 'invalid', message: `${button} is not an approval action.` };
    if (!seams.approvalDecide) return { ok: false, code: 'no_seam', message: NO_SEAM };
    const r = await seams.approvalDecide(approvalItem(p), button === 'approve' ? 'approve' : 'decline');
    return { ok: r.ok === true, ...(r.ok ? { state: button === 'approve' ? 'approved' : 'declined' } : { code: 'refused', message: r.message || 'axHub did not take it. Nothing was decided.' }) };
  } catch (e) {
    return { ok: false, code: 'unreachable', message: `Couldn't reach axHub (${(e as Error)?.message ?? e}). Nothing was decided.` };
  }
}

/** Where a button's target goes: a console screen or action stays in the app, an own-site page loads here, any other link opens beside it. */
export function openTarget(rt: AxfRuntime, target: string): void {
  if (target.startsWith('view:')) rt.navigate(target.slice(5));
  else if (target.startsWith('settings:')) rt.dispatch(`settings.open:${target.slice(9)}`);
  else if (!/^https?:\/\//.test(target)) rt.dispatch(target);
  else if (new URL(target).origin === globalThis.location.origin) globalThis.location.assign(target);
  else globalThis.open(target, '_blank', 'noopener,noreferrer');
}

/**
 * The Phone Connect app's side of the floating card (PopupOverlay.kt `Bridge`), found on `window` only inside it.
 * `ready`: the pop-up is on the page (its kind, and the approval it shows, if any). `size`: the card's height in CSS
 * pixels. `close`: take the card off the screen. `failed`: the pop-up could not be read; the app falls back.
 */
export interface PhonePopupBridge { ready(kind: string, approvalId: string): void; size(height: number): void; close(): void; failed(why: string): void }
export function phonePopup(): PhonePopupBridge | null {
  const b = (globalThis as { AxfPhonePopup?: PhonePopupBridge }).AxfPhonePopup;
  return b && typeof b.ready === 'function' && typeof b.close === 'function' ? b : null;
}

/** The floating card's page for one pop-up: the console in page mode, that one view, the pop-up's id in the address. */
export function cardUrl(origin: string, id: string, host = 'phone-connect'): string {
  return `${origin.replace(/\/+$/, '')}/?axf-embed=${host}&axf-embed-page=view:${POPUP_CARD_VIEW}&${POPUP_CARD_QUERY}=${encodeURIComponent(id)}`;
}
/** The pop-up a card page is for (its address' `axf-popup`); '' when the address names none. */
export function cardPopupId(search: string): string {
  const id = new URLSearchParams(search).get(POPUP_CARD_QUERY) ?? '';
  return /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : '';
}
/** A button's target as a page the phone opens in its browser: a link as it is, else the console's deep link for it. */
export function targetPage(target: string, origin: string): string {
  if (/^https?:\/\//.test(target)) return target;
  return `${origin}/?axf-open=${encodeURIComponent(target.startsWith('settings:') ? `settings.open:${target.slice(9)}` : target)}`;
}

/**
 * Where a pop-up is shown, when that is not the console's dialog: the phone's floating card passes one, so the pop-up
 * tells it when it is on the page (`shown`, again on every change), when it can't be read (`failed`), opens a button's
 * target its own way (`open`) and gets a Hide button while it still waits (`hide`).
 */
export interface PopupHost { shown?: (p: Popup) => void; failed?: (why: string) => void; open?: (target: string) => void; hide?: () => void }

/** The other alert pop-ups still open, oldest first (the one to show next is the first). */
export function waiting(all: Popup[], current: string): Popup[] {
  return all.filter((x) => x.kind === 'alert' && x.state === 'open' && x.id !== current).sort((a, b) => a.at.localeCompare(b.at));
}

function left(expiresAt: string, now: number): string {
  const s = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`;
}

/** What happened, in one line, once it is no longer open. */
export function outcome(p: Popup): string {
  const label = (id: string) => p.buttons.find((b) => b.id === id)?.label ?? id;
  if (p.state === 'cancelled') return p.gone ? 'No longer waiting on axHub: it was decided somewhere else, or its countdown ran.' : 'Taken back: nothing to answer any more.';
  if (p.kind === 'veto' && p.state === 'expired') return 'The countdown ended: axHub ran it.';
  if (p.answer?.relay) return `${label(p.answer.button)}: axHub took it.`;
  if (p.state === 'expired') return 'No answer in time, and it had no default.';
  if (p.answer?.how === 'timeout') return `No answer in time: "${label(p.answer.button)}" was used.`;
  return p.answer ? `Answered: ${label(p.answer.button)}.` : '';
}

export function PopupDialog({ id: first, close, host }: { id: string; close: () => void; host?: PopupHost }) {
  const rt = useRuntime();
  const [id, setId] = useState(first);
  const [p, setP] = useState<Popup | null>(null);
  const [more, setMore] = useState<Popup[]>([]);
  const [err, setErr] = useState<WireError | null>(null);
  const [busy, setBusy] = useState('');
  const [tried, setTried] = useState<PopupRelay | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const hostRef = useRef(host);
  hostRef.current = host;
  const seen = useRef(false);
  useEffect(() => { setId(first); }, [first]);
  // the host hears of the pop-up once it is on the page and on every change; of a pop-up that can't be read, once
  useEffect(() => { if (p) { seen.current = true; hostRef.current?.shown?.(p); } }, [p]);
  useEffect(() => { if (err && !seen.current) hostRef.current?.failed?.(err.message); }, [err]);
  useEffect(() => {
    let live = true;
    const load = async () => {
      const r = await phone<{ popup?: Popup }>(`popups/${encodeURIComponent(id)}`);
      if (!live) return;
      if (r.popup) { setP(r.popup); setErr(null); } else if (r.error) setErr(r.error);
      if (r.popup?.kind !== 'alert') { setMore([]); return; }
      const all = await phone<{ popups?: Popup[] }>('popups?state=open&limit=200');
      if (live && all.popups) setMore(waiting(all.popups, id));
    };
    void load();
    const t = setInterval(() => { setNow(Date.now()); void load(); }, 3000);
    return () => { live = false; clearInterval(t); };
  }, [id]);
  // a veto's countdown moves every second (the reads above stay on their slower beat)
  const counting = p?.kind === 'veto' && p.state === 'open';
  useEffect(() => {
    if (!counting) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [counting]);
  const next = () => { const n = more[0]; if (n) { setP(null); setMore([]); setTried(null); setId(n.id); } else close(); };
  const tap = async (b: PopupButton) => {
    setBusy(b.id);
    let relay: PopupRelay | undefined;
    if (p && (p.kind === 'approval' || p.kind === 'veto')) {
      // the hub decides, with his tap still live (the seam checks it); this page only records what the hub said
      relay = await decide(p, b.id, { vetoAct: vetoHost().act, approvalDecide: approvalsHost().decide });
      setTried(relay.ok ? null : relay);
    }
    const r = await phone<{ popup?: Popup }>(`popups/${encodeURIComponent(id)}/answer`, { button: b.id, ...(relay ? { relay } : {}) });
    setBusy('');
    if (r.error) { setErr(r.error); return; }
    if (r.popup) setP(r.popup);
    if (r.popup?.kind !== 'alert') return;
    // an alert's button does what it says once the tap is recorded; the rest stay in their notifications
    if (b.target && host?.open) { host.open(b.target); close(); } else if (b.target) { close(); openTarget(rt, b.target); } else next();
  };
  if (!p) return <div className="axp-popup"><p className="axp-popup__muted">{err ? err.message : 'Loading…'}</p></div>;
  const open = p.state === 'open';
  const alert = p.kind === 'alert';
  const deciding = p.kind === 'approval' || p.kind === 'veto';
  const veto = p.kind === 'veto';
  const answerable = open; // every kind is answered here: approvals and vetoes through the hub (see decide)
  const secs = Math.max(0, Math.round((Date.parse(p.expiresAt) - now) / 1000));
  const openHub = () => { const u = p.approval?.hubPage; if (!u) return; const h = vetoHost(); if (h.open) h.open(u); else globalThis.open(u, '_blank', 'noopener,noreferrer'); };
  const fallback = p.buttons.find((b) => b.id === p.default)?.label;
  const stays = veto ? `Runs by itself in ${formatCountdown(secs)} unless you deny it.` : p.kind === 'approval' ? `Waits for you on axHub (this pop-up for ${left(p.expiresAt, now)}).` : fallback ? `No answer in ${left(p.expiresAt, now)} = "${fallback}".` : alert ? `Closes by itself in ${left(p.expiresAt, now)}.` : `Open for ${left(p.expiresAt, now)}.`;
  return (
    <div className="axp-popup" data-axf-target={`dialog:${POPUP_DIALOG}`} data-kind={p.kind} data-priority={p.alert?.priority}>
      {deciding ? <p className="fx-eyebrow">{veto ? (open ? `Held call · ${formatCountdown(secs)}` : 'Held call') : 'Approval waiting'}{p.approval?.tool ? ` · ${p.approval.tool}` : ''}</p> : null}
      {alert ? <p className="fx-eyebrow">{p.alert?.priority && p.alert.priority !== 'normal' ? `${p.alert.priority} priority alert` : 'Alert'}{more.length ? ` · ${more.length} more waiting` : ''}</p> : null}
      <h2 className="axp-popup__title">{p.title}</h2>
      {p.message ? <p className="axp-popup__message">{p.message}</p> : null}
      {p.details ? <p className="axp-popup__details">{p.details}</p> : null}
      {open ? (
        <p className="axp-popup__muted" role={veto ? 'timer' : undefined}>{stays}{p.source && !alert && !deciding ? ` · from ${p.source}` : ''}</p>
      ) : <p className="axp-popup__outcome">{alert && p.state === 'expired' ? 'Closed by itself: nobody tapped it in time.' : outcome(p)}</p>}
      {deciding && open && tried ? <Note tone="warning">{tried.message || 'Nothing was decided.'}</Note> : null}
      {err ? <p className="axp-popup__muted">{err.message}</p> : null}
      <div className="axp-popup__buttons">
        {answerable ? p.buttons.map((b) => (
          <Button key={b.id} tone={b.style} busy={busy === b.id} disabled={!!busy} onClick={() => void tap(b)}>{b.label}</Button>
        )) : <Button tone="neutral" onClick={next}>{more.length ? 'Next alert' : 'Close'}</Button>}
        {deciding && open && tried && p.approval?.hubPage ? <Button tone="ghost" icon="external" onClick={openHub}>Open on axHub</Button> : null}
        {open && host?.hide ? <Button id="phone.popup.hide" tone="quiet" disabled={!!busy} title="Takes the card off the screen. It still waits in your notifications." onClick={host.hide}>Hide</Button> : null}
      </div>
    </div>
  );
}

/**
 * The phone's floating card: one pop-up on a page of its own (page mode, `cardUrl`), drawn over whatever is on the
 * phone's screen by the Phone Connect app. Inside the app it reports to `window.AxfPhonePopup`; opened anywhere else
 * (a browser tab) it is the same pop-up with nothing to report to.
 */
export function PopupCard() {
  const id = cardPopupId(globalThis.location.search);
  const box = useRef<HTMLDivElement | null>(null);
  const told = useRef(false);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const close = () => { try { phonePopup()?.close(); } catch { /* not in the app */ } };
  useEffect(() => {
    if (!id) { try { phonePopup()?.failed('This card names no pop-up.'); } catch { /* not in the app */ } }
    return () => { if (leave.current) clearTimeout(leave.current); };
  }, [id]);
  // the app sizes the card to what the pop-up needs
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const tell = () => { const r = el.getBoundingClientRect(); try { phonePopup()?.size(Math.ceil(r.bottom + r.top)); } catch { /* not in the app */ } };
    const ro = new ResizeObserver(tell);
    ro.observe(el);
    tell();
    return () => ro.disconnect();
  }, [id]);
  const host: PopupHost = {
    shown: (p) => {
      try { phonePopup()?.ready(p.kind, p.approval?.approvalId ?? ''); } catch { /* not in the app */ }
      told.current = true;
      // answered, expired or taken back: it says what happened, then leaves by itself
      if (p.state !== 'open' && !leave.current) leave.current = setTimeout(close, CARD_OUTCOME_MS);
      if (p.state === 'open' && leave.current) { clearTimeout(leave.current); leave.current = null; } // the next alert took its place
    },
    failed: (why) => { if (!told.current) { try { phonePopup()?.failed(why); } catch { /* not in the app */ } } },
    // a target is a page: the app opens it in the browser, in front (the card never turns into another page)
    open: (target) => globalThis.location.assign(targetPage(target, globalThis.location.origin)),
    hide: close,
  };
  return (
    <div ref={box} className="axp-popup" data-axf-target={`view:${POPUP_CARD_VIEW}`}>
      {id ? <PopupDialog id={id} close={close} host={host} /> : <Note tone="warning">This card names no pop-up.</Note>}
    </div>
  );
}
