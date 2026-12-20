/**
 * Approve / Deny in place (Brett, Nov 6 2026: "How come when I click approve, it's going back to axHub, not staying on
 * console?"). In the console the tap goes to this plugin's server relay, which posts it to the hub with the browser's
 * own hub session; the answer comes back here and shows where he tapped. The relay is lent through the same two seams
 * AmberX's phone uses (lib-hub's veto host, lib-approvals' host), so the banner, the menus, the review and veto dialogs
 * and Follow Amber's pop-up all decide the same way and nothing opens a window.
 *
 * Only a person's tap reaches it: a browser that reports no user activation is refused here, on top of the actions
 * being `personOnly` (a remote console command can't run them) and the server refusing anything but his browser session.
 * AmberX forwards plugin routes with the console token, so its probe answers no and its own hosts stay in charge.
 *
 * Brett's own voice (rule 27): `relayVoiceDecide` sends the same decision marked `via: 'voice'` with the words heard.
 * The server takes it only through his own signed-in hub session (never the console's owner sign-in, never the console
 * token, a session or an agent), and the answer says `via: 'voice'`.
 */
import type { VetoActionResult, VetoAction, VetoHost } from '@console/axf/libs/hub/veto';
import type { ApprovalDecision, ApprovalItem, DecideResult } from '@console/axf/libs/approvals';
import type { ApprovalsHost } from '@console/axf/libs/approvals/react';
import type { HubFetch } from '@console/axf/libs/hub/hub';

export type RelayAction = VetoAction | 'approve' | 'decline';
/** How the decision was made and carried: a tap through the browser's or the owner's hub session, or his voice. */
export type RelayVia = 'browser' | 'owner' | 'voice';
export interface RelayAnswer { ok: boolean; state?: string | null; message?: string; code?: string; via?: RelayVia; heard?: string }
/** POST <plugin>/decide; → the parsed reply (a transport failure throws). */
export type RelayPost = (body: { id: string; action: RelayAction; rev?: number; via?: 'voice'; heard?: string }) => Promise<{ status: number; json: unknown }>;

const NOT_A_TAP = 'That needs your own tap on the button.';
const FAILED = "That didn't go through. Nothing was decided.";
const NO_WORDS = 'A decision by voice needs the words you said. Nothing was decided.';
/** The server's cap on the heard words (server/__init__.py HEARD_MAX). */
export const HEARD_MAX = 200;
const VIAS: readonly string[] = ['browser', 'owner', 'voice'];

/** Is a person tapping right now? Browsers without the API rely on the server and on `personOnly`. */
export function personTapping(): boolean {
  const a = (globalThis.navigator as { userActivation?: { isActive?: boolean } } | undefined)?.userActivation;
  return a ? a.isActive === true : true;
}

/** The relay's reply → an answer that is never ok unless the hub said so. */
function answerOf(r: { status: number; json: unknown }): RelayAnswer {
  const j = (r.json && typeof r.json === 'object' ? r.json : {}) as { ok?: unknown; state?: unknown; message?: unknown; code?: unknown; detail?: unknown; via?: unknown; heard?: unknown };
  const message = typeof j.message === 'string' ? j.message : typeof j.detail === 'string' ? j.detail : '';
  const ok = r.status === 200 && j.ok === true;
  return {
    ok,
    ...(typeof j.state === 'string' ? { state: j.state } : {}),
    ...(typeof j.code === 'string' ? { code: j.code } : {}),
    ...(typeof j.via === 'string' && VIAS.includes(j.via) ? { via: j.via as RelayVia } : {}),
    ...(typeof j.heard === 'string' ? { heard: j.heard } : {}),
    message: message || (ok ? '' : FAILED),
  };
}

const unreachable = (e: unknown): RelayAnswer => ({ ok: false, code: 'unreachable', message: `Couldn't reach the console (${(e as Error)?.message ?? e}). Nothing was decided.` });

/** One decision through the relay; never throws, and never answers ok unless the hub did. */
export async function relayDecide(post: RelayPost, id: string, action: RelayAction, rev: number | null = null, tapping: boolean = personTapping()): Promise<RelayAnswer> {
  if (!tapping) return { ok: false, code: 'no_tap', message: NOT_A_TAP };
  try {
    return answerOf(await post({ id, action, ...(rev === null ? {} : { rev }) }));
  } catch (e) {
    return unreachable(e);
  }
}

/**
 * One decision by Brett's own voice (rule 27): marked `via: 'voice'` with the words heard. No words, no call. The
 * server takes it only through his signed-in hub session; the answer carries `via: 'voice'`. Never throws.
 */
export async function relayVoiceDecide(post: RelayPost, id: string, action: RelayAction, heard: string, rev: number | null = null): Promise<RelayAnswer> {
  // eslint-disable-next-line no-control-regex
  const words = String(heard ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, HEARD_MAX);
  if (!words) return { ok: false, code: 'no_words', via: 'voice', message: NO_WORDS };
  try {
    const a = answerOf(await post({ id, action, ...(rev === null ? {} : { rev }), via: 'voice', heard: words }));
    return { ...a, via: 'voice', heard: a.heard ?? words };
  } catch (e) {
    return { ...unreachable(e), via: 'voice', heard: words };
  }
}

/** How a result reads where it shows: "by voice" when he said it, nothing extra for a tap. */
export const viaLabel = (a: Pick<RelayAnswer, 'via'>): string => (a.via === 'voice' ? 'by voice' : '');

/** The action a decision on an item takes: held calls have their own (Approve = run it now), Deny = decline on an approval. */
export const relayAction = (item: Pick<ApprovalItem, 'kind'>, d: ApprovalDecision): RelayAction =>
  item.kind === 'held' ? (d === 'approve' ? 'approve-now' : 'deny') : d === 'approve' ? 'approve' : 'decline';

/** The two seams, lent by the plugin only where the probe says this browser can decide through the relay. */
export function relayHosts(post: RelayPost): { veto: VetoHost; approvals: ApprovalsHost } {
  const act = async (id: string, action: VetoAction): Promise<VetoActionResult> => {
    const r = await relayDecide(post, id, action);
    return { ok: r.ok, ...(r.state === 'approved-now' || r.state === 'denied' || r.state === 'shelved' ? { state: r.state } : {}), ...(r.ok ? {} : { error: r.message ?? FAILED }) };
  };
  const decide = async (item: ApprovalItem, d: ApprovalDecision): Promise<DecideResult> => {
    const r = await relayDecide(post, item.id, relayAction(item, d), item.revision);
    return { ok: r.ok, message: r.ok ? `${d === 'approve' ? (item.kind === 'held' ? 'Approved, running now' : 'Approved') : 'Denied'}: ${item.title}` : (r.message ?? FAILED) };
  };
  return { veto: { act }, approvals: { frame: false, decide } };
}

/** POST <plugin>/seen with the feed reply this browser just read (approvals-relay@1 `pending` reads it). */
export type SeenPost = (body: { feed: unknown }) => Promise<unknown>;
/** The server's cap on a feed reply (server/__init__.py FEED_MAX_BYTES). */
export const FEED_MAX_BYTES = 262_144;

/**
 * Brett, Dec 20 2026: every approval and veto pops in the phone's overlay. The console server can't read the hub's
 * feed without its owner sign-in, but this browser reads it every few seconds anyway, so every reply it gets is also
 * handed to the server (`seen`), which shows what waits in Phone Connect's overlay. It only shows: deciding stays the
 * tap above. A copy that fails is dropped (the next read sends again) and never changes what the banner reads.
 */
export function feedTee(seen: SeenPost, f: HubFetch = (u, i) => fetch(u, i)): HubFetch {
  return async (input, init) => {
    const r = await f(input, init);
    if (r.status === 200 && r.type !== 'opaqueredirect') {
      void r.clone().text().then((t) => {
        if (t.length > FEED_MAX_BYTES) return;
        const feed: unknown = JSON.parse(t);
        if (feed && typeof feed === 'object') return seen({ feed });
      }).catch(() => { /* the copy is extra */ });
    }
    return r;
  };
}
