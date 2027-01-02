/**
 * Owner only (RunPod app, browser service walls): only the Dev Console's signed-in owner reaches the browser.
 *
 * Two things on every request, every route and the live picture alike:
 *   1. the host: `Authorization: Bearer <AXF_BROWSER_SECRET>` (the Dev Console's host is the only one on the internal
 *      network that has it);
 *   2. the person: `x-axf-pass`, a short-lived pass the host signs for the person signed in on the desktop
 *      (`signPass`): who it is, their role on axHub, who acts (Brett himself, or Claude for him) and until when.
 *      It is an HMAC-SHA256 with a key made from the shared secret, so only the host can make one.
 * The route runs only for a pass whose role is `owner` (and, with `AXF_BROWSER_OWNER` set, only for that person),
 * that has not run out and lives at most `MAX_PASS_MS`. Anyone else (a user of the console, an old pass, no pass) is
 * refused before anything is read, so another user can never see or drive the session. The live picture ends when
 * its pass runs out; the desktop asks again with a fresh one.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/** The longest a pass may live (10 minutes). */
export const MAX_PASS_MS = 10 * 60 * 1000;
export const PASS_HEADER = 'x-axf-pass';

/** Who acts: Brett himself at the window, or Claude for him (Claude stops when a site asks for a person). */
export type Actor = 'owner' | 'agent';

export interface Pass {
  person: string;
  /** The role on axHub: only `owner` gets through. */
  role: string;
  actor: Actor;
  /** Made at (ms). */
  iat: number;
  /** Runs out at (ms). */
  exp: number;
}

/** Who is asking, once let through. */
export interface Who { person: string; actor: Actor; until: number }

/** A refusal: `not_signed_in` (401: no host secret, no pass, a bad or old pass) or `not_owner` (403). */
export class AuthError extends Error { constructor(public code: 'not_signed_in' | 'not_owner', public status: number, message: string) { super(message); } }

const b64u = (b: Buffer) => b.toString('base64url');

function passKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.from('axf-browser'), Buffer.from('axf-browser-pass:v1'), 32));
}

/** Signs a pass (the Dev Console's host does this for the signed-in person; the test too). */
export function signPass(secret: string, p: Pass): string {
  const body = b64u(Buffer.from(JSON.stringify({ p: p.person, r: p.role, a: p.actor, i: p.iat, e: p.exp }), 'utf8'));
  const sig = b64u(createHmac('sha256', passKey(secret)).update(`v1.${body}`).digest());
  return `v1.${body}.${sig}`;
}

/** Reads a pass: null when it is not one this secret signed, or it is malformed. Does not judge role or time. */
export function readPass(secret: string, token: string): Pass | null {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || parts[1].length > 2048) return null;
  const want = createHmac('sha256', passKey(secret)).update(`v1.${parts[1]}`).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const j = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const person = String(j.p ?? '');
    if (!/^[A-Za-z0-9_.@-]{1,80}$/.test(person)) return null;
    const actor: Actor = j.a === 'agent' ? 'agent' : 'owner';
    return { person, role: String(j.r ?? ''), actor, iat: Number(j.i), exp: Number(j.e) };
  } catch { return null; }
}

export interface OwnerOnlyOptions {
  secret: string;
  /** The owner's person id (`AXF_BROWSER_OWNER`); empty = any pass with the owner role. */
  owner?: string;
  now?: () => number;
}

/** The `owner(request)` hook: the host's secret, then a live pass of the owner; anything else throws AuthError. */
export function ownerOnly(o: OwnerOnlyOptions) {
  const want = Buffer.from(`Bearer ${o.secret}`);
  const now = o.now ?? (() => Date.now());
  return (req: IncomingMessage): Who => {
    const got = Buffer.from(String(req.headers.authorization ?? ''));
    if (o.secret.length < 32 || got.length !== want.length || !timingSafeEqual(got, want)) throw new AuthError('not_signed_in', 401, 'only the Dev Console reaches the browser');
    const pass = readPass(o.secret, String(req.headers[PASS_HEADER] ?? ''));
    if (!pass) throw new AuthError('not_signed_in', 401, 'sign in on the desktop first');
    const t = now();
    if (!(pass.exp > t) || !(pass.iat <= t + 30_000) || pass.exp - pass.iat > MAX_PASS_MS) throw new AuthError('not_signed_in', 401, 'that sign-in has run out; open the window again');
    if (pass.role !== 'owner' || (o.owner && pass.person !== o.owner)) throw new AuthError('not_owner', 403, 'only the console\'s owner can use this browser');
    return { person: pass.person, actor: pass.actor, until: pass.exp };
  };
}
