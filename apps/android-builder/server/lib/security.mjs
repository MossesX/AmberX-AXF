// Security for the standalone server: response headers, who the caller is,
// cross-site request checks and rate limiting.

import { createHash, timingSafeEqual } from 'node:crypto';
import { httpError } from './http.mjs';

export const DEFAULT_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/** Headers set on every response. */
export function securityHeaders({ csp = DEFAULT_CSP, frameAncestors = "'self'", hsts = false } = {}) {
  const headers = {
    'content-security-policy': `${csp}; frame-ancestors ${frameAncestors}`,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)',
    'x-dns-prefetch-control': 'off',
  };
  if (frameAncestors === "'self'") headers['x-frame-options'] = 'SAMEORIGIN';
  else if (frameAncestors === "'none'") headers['x-frame-options'] = 'DENY';
  if (hsts) headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
  return headers;
}

const digest = (s) => createHash('sha256').update(String(s)).digest();
/** Constant-time string comparison (lengths are hidden by hashing first). */
export const safeEqual = (a, b) => timingSafeEqual(digest(a), digest(b));

const USER_ID = /^[\x21-\x7e]{1,128}$/;

function bearer(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  if (m) return m[1];
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === 'ab_token') {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Build the function that names the caller of an API request.
 *
 *  - `authenticate(req)` given: it decides (return `{ id }`, or null for 401).
 *  - `tokens` (token → user id) given: `Authorization: Bearer <token>` or an `ab_token` cookie.
 *  - `trustUserHeader`: an authenticating reverse proxy sets `x-ab-user`.
 *  - none of these: single-user mode, everything belongs to `defaultUser`.
 */
export function createAuthenticator({ authenticate, tokens, trustUserHeader = false, defaultUser = 'local' } = {}) {
  const table = tokens instanceof Map ? [...tokens] : Object.entries(tokens || {});
  return async function identify(req) {
    if (typeof authenticate === 'function') {
      const user = await authenticate(req);
      if (!user) throw httpError(401, 'unauthorized', 'Sign in to use the Android Builder');
      return typeof user === 'string' ? { id: user } : user;
    }
    if (table.length > 0) {
      const given = bearer(req);
      let found;
      // Check every token so timing does not reveal which one matched.
      if (given) for (const [token, id] of table) if (safeEqual(given, token)) found = id;
      if (found) return { id: found };
    }
    if (trustUserHeader) {
      const id = String(req.headers['x-ab-user'] || '').trim();
      if (USER_ID.test(id)) return { id };
    }
    if (table.length > 0 || trustUserHeader) throw httpError(401, 'unauthorized', 'Sign in to use the Android Builder');
    return { id: defaultUser };
  };
}

/** Parse "token:user,token2:user2" (AB_TOKENS). A bare token maps to `defaultUser`. */
export function parseTokens(text, defaultUser = 'local') {
  const map = new Map();
  for (const item of String(text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const i = item.indexOf(':');
    const token = i === -1 ? item : item.slice(0, i);
    const user = i === -1 ? defaultUser : item.slice(i + 1);
    if (token.length < 16) throw new Error('AB_TOKENS: every token must be at least 16 characters');
    if (!USER_ID.test(user)) throw new Error('AB_TOKENS: invalid user id');
    map.set(token, user);
  }
  return map;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Refuse state-changing requests that a third-party page could have triggered:
 * a browser always sends Origin on cross-site writes, so an Origin that is not
 * ours (or allow-listed) is rejected. Non-browser clients send no Origin.
 */
export function checkOrigin(req, { allowedOrigins = [] } = {}) {
  if (SAFE_METHODS.has(req.method)) return;
  const site = req.headers['sec-fetch-site'];
  const origin = req.headers.origin;
  if (!origin) {
    if (site === 'cross-site') throw httpError(403, 'forbidden', 'Cross-site requests are not allowed');
    return;
  }
  if (allowedOrigins.includes(origin)) return;
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    host = null;
  }
  if (!host || host !== req.headers.host) throw httpError(403, 'forbidden', 'Cross-site requests are not allowed');
}

/** CORS headers for an allow-listed origin; nothing for everyone else. */
export function corsHeaders(req, { allowedOrigins = [] } = {}) {
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, if-match, x-project-id',
    'access-control-expose-headers': 'etag, ratelimit-limit, ratelimit-remaining, ratelimit-reset, retry-after',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
}

/** The caller's address. X-Forwarded-For is believed only behind a trusted proxy. */
export function clientAddress(req, { trustProxy = false } = {}) {
  if (trustProxy) {
    const first = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * Fixed-window rate limiter held in memory.
 * `take(key)` → `{ ok, limit, remaining, resetSeconds }`.
 */
export function createRateLimiter({ limit = 600, windowMs = 60_000, maxKeys = 50_000, now = Date.now } = {}) {
  const hits = new Map();
  const prune = (t) => {
    for (const [key, entry] of hits) if (entry.reset <= t) hits.delete(key);
    // Still full of live windows: drop the oldest so memory stays bounded.
    for (const key of hits.keys()) {
      if (hits.size < maxKeys) break;
      hits.delete(key);
    }
  };
  return {
    limit,
    windowMs,
    take(key) {
      const t = now();
      let entry = hits.get(key);
      if (!entry || entry.reset <= t) {
        if (!entry && hits.size >= maxKeys) prune(t);
        entry = { count: 0, reset: t + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      const resetSeconds = Math.max(1, Math.ceil((entry.reset - t) / 1000));
      return { ok: limit <= 0 || entry.count <= limit, limit, remaining: Math.max(0, limit - entry.count), resetSeconds };
    },
    reset: () => hits.clear(),
    get size() {
      return hits.size;
    },
  };
}

export const rateHeaders = (verdict) => ({
  'ratelimit-limit': String(verdict.limit),
  'ratelimit-remaining': String(verdict.remaining),
  'ratelimit-reset': String(verdict.resetSeconds),
  ...(verdict.ok ? {} : { 'retry-after': String(verdict.resetSeconds) }),
});
