/**
 * claude-limit-detect — did a Claude CLI run stop because its account ran out of credit or hit a usage limit?
 * Pure: no IO, no network; the clock is passed in. Spec framework/spec/ACCOUNT-SWITCH.md, section 1.
 *
 *   classify(exitCode, stdoutTail, stderrTail, { now })
 *       → { kind: 'credits' | 'usage-limit' | 'none', resetAt, model, match }
 *   parseReset(text, now)   → ms when a limit ends, from the message (0 = it does not say)
 *   rateLimitOf(text)       → the last stream-json rate_limit_event, or null
 *
 * kind     `credits` wins over `usage-limit` when both appear. A dead login, a short rate limit (429), an overloaded
 *          API (529), a crash or a signal are `none`: they keep their own handling.
 * resetAt  ISO time the limit ends when the message says so, else ''.
 * model    the model the limit names when it is for one model only (`fable`, `opus`), else '' = the whole account.
 * match    the message line that matched, cut to 300 characters.
 *
 * The caller passes the tail of the run. In a stream-json run, a tool result or the assistant's own text is never
 * read (a build may print these words); the CLI's own lines are: `result`, `system`, a synthetic assistant message
 * and `rate_limit_event`. The exit code does not veto: the CLI can end a turn on a limit and exit 0, and a session
 * killed mid-run still shows its limit in the log.
 */

export const KINDS = Object.freeze(['credits', 'usage-limit', 'none']);

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Minutes `tz` is ahead of UTC at `utcMs` (0 for UTC or a zone this runtime does not know). */
export function tzOffsetMin(tz, utcMs) {
  if (!tz || /^(utc|gmt|z)$/i.test(tz)) return 0;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
    return Math.round((asUtc - utcMs) / 60e3);
  } catch { return 0; }
}
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** A wall-clock time in `tz` → UTC ms (the offset is taken at that moment, so a DST edge lands right). */
const wallToUtc = (y, mo, d, h, mi, tz) => { const guess = Date.UTC(y, mo, d, h, mi); return guess - tzOffsetMin(tz, guess - tzOffsetMin(tz, guess) * 60e3) * 60e3; };

/**
 * When a usage limit ends, from the message (ms; 0 when the text doesn't say). Every shape Claude Code prints:
 *   "resets Nov 21, 3am (UTC)" · "resets 3pm (America/New_York)" · "resets Mon 9:30am" · "resets Thursday at 9am"
 *   "resets in 3 days" · "resets in 4h 30m" · "resets 2026-11-21T03:00:00Z" · "limit reached|1795503600" (epoch s)
 *   "resetsAt":1795503600 (a stream-json rate_limit_event). A time without a zone is UTC.
 */
export function parseReset(text, now = Date.now()) {
  const t = String(text ?? '');
  let m = /"resetsAt"\s*:\s*(\d{9,13})/.exec(t) || /limit reached\|(\d{9,13})/i.exec(t);
  if (m) { const n = Number(m[1]); const at = n < 1e12 ? n * 1000 : n; return at > now ? at : 0; }
  m = /resets?\s+(?:at\s+)?(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)/i.exec(t);
  if (m) { const at = Date.parse(/Z|[+-]\d{2}:?\d{2}$/.test(m[1]) ? m[1] : `${m[1]}Z`); return Number.isFinite(at) && at > now ? at : 0; }
  m = /resets?\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m)\b[\s,and]*)+)/i.exec(t);
  if (m) {
    let ms = 0; for (const [, n, u] of m[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m)\b/gi)) ms += Number(n) * (/^d/i.test(u) ? DAY : /^h/i.test(u) ? HOUR : 60e3);
    return ms ? now + ms : 0;
  }
  const tz = /\(([A-Za-z_]+(?:\/[A-Za-z_+-]+)*)\)/.exec(t.slice(t.search(/resets?/i)))?.[1] || 'UTC';
  m = /resets?\s+(?:at\s+|on\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:at\s+)?)?(?:(\d{1,2})(?::(\d{2}))?\s*(am|pm))?/i.exec(t);
  if (m && (m[1] || m[3])) {
    const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
    if (m[1] && month >= 0 && m[2]) {
      const hour = m[3] ? (Number(m[3]) % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0) : 0;
      const y = new Date(now).getUTCFullYear();
      let at = wallToUtc(y, month, Number(m[2]), hour, Number(m[4] ?? 0), tz);
      if (at <= now) at = wallToUtc(y + 1, month, Number(m[2]), hour, Number(m[4] ?? 0), tz);
      return at;
    }
    if (!m[1] && m[3]) {
      const hour = (Number(m[3]) % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0);
      const local = new Date(now + tzOffsetMin(tz, now) * 60e3);
      let at = wallToUtc(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, Number(m[4] ?? 0), tz);
      if (at <= now) at += DAY;
      return at;
    }
  }
  m = /resets?\s+(?:at\s+|on\s+)?(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?,?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(t);
  if (m) {
    const want = DAYS.indexOf(m[1].toLowerCase());
    const hour = (Number(m[2]) % 12) + (m[4].toLowerCase() === 'pm' ? 12 : 0);
    const local = new Date(now + tzOffsetMin(tz, now) * 60e3);
    const ahead = (want - local.getUTCDay() + 7) % 7;
    let at = wallToUtc(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + ahead, hour, Number(m[3] ?? 0), tz);
    if (at <= now) at += 7 * DAY;
    return at;
  }
  return 0;
}

/** The last rate_limit_event of a stream-json run ({ status, resetsAt (ms), window, utilization 0..1 }) or null. */
export function rateLimitOf(text) {
  let last = null;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('rate_limit_event')) continue;
    try {
      const i = JSON.parse(line).rate_limit_info; if (!i || typeof i !== 'object') continue;
      const wins = i.unifiedWindows && typeof i.unifiedWindows === 'object' ? Object.entries(i.unifiedWindows) : [];
      const worst = wins.map(([w, v]) => ({ window: w, utilization: Number(v?.utilization) || 0, resetsAt: Number(v?.resetsAt) || 0, status: String(v?.status || '') })).sort((a, b) => b.utilization - a.utilization)[0];
      const resetsAt = Number(i.resetsAt) || worst?.resetsAt || 0;
      last = { status: String(i.status || worst?.status || ''), window: String(i.rateLimitType || worst?.window || ''), utilization: Math.max(0, Math.min(1, worst?.utilization ?? (i.status === 'rejected' ? 1 : 0))), resetsAt: resetsAt ? (resetsAt < 1e12 ? resetsAt * 1000 : resetsAt) : 0 };
    } catch { /* not JSON */ }
  }
  return last;
}

const CREDIT_RES = [/credit balance is too low/i, /\bout of credits?\b/i, /insufficient credits?/i, /\bbilling_error\b/i, /your credit balance/i];
const USAGE_RES = [
  /you(?:'|\u2019)?ve (?:hit|reached) your (?:[\w-]+ ){0,3}limit/i,
  /usage limit reached/i,
  /\b(?:weekly|daily|session|5-hour|five-hour|opus|fable|sonnet|haiku) (?:usage )?limit reached/i,
  /limit reached\s*[\u2219\u00b7\u2022|]\s*resets?/i,
  /limit reached\|\d{9,13}/i,
  /out of extra usage/i,
];
const MODEL_RES = [
  /your (?:(?:weekly|daily|session|5-hour) )?(fable|opus|sonnet|haiku)\b[^.\n]{0,20}limit/i,
  /\b(fable|opus|sonnet|haiku) (?:(?:weekly|daily|usage) )?limit reached/i,
  /limit (?:reached )?for (?:claude )?(fable|opus|sonnet|haiku)\b/i,
  /(?:seven_day|weekly|five_hour|daily)_(fable|opus|sonnet|haiku)\b/i,
];
const modelWord = (w) => { const s = String(w || '').toLowerCase(); return s === 'fable' ? 'fable' : s ? 'opus' : ''; };
const modelIn = (text) => { for (const re of MODEL_RES) { const m = re.exec(text); if (m) return modelWord(m[1]); } return ''; };
/** The one model a limit text or a rate-limit window name is about (`seven_day_fable`, "your Fable limit"), else '' = the whole account. */
export const limitModelOf = (text) => modelIn(String(text ?? ''));
const clip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);

/** The text of a content field: a string, or the text blocks of a content array. */
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n') : '');

/**
 * The lines of a tail that are the CLI's own words. A stream-json line: the result, a system or error line and a
 * synthetic assistant message are read; a rejected rate_limit_event becomes one line; a tool result (`user`) and the
 * model's own text (`assistant`) are dropped. A result that is no error and repeats the model's last message is the
 * model's own closing words (a build's summary may say these words), so it is dropped too; a turn a limit ended has a
 * synthetic last message or an error result, and is read. Anything that is not JSON is read as it is.
 */
export function cliLines(text) {
  const out = [];
  let own = null; // the model's last own message in this tail (null: none seen, or a synthetic one came after it)
  for (const line of String(text ?? '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    if (t[0] !== '{') { out.push(line); continue; }
    let o; try { o = JSON.parse(t); } catch { out.push(line); continue; }
    if (!o || typeof o !== 'object') continue;
    if (o.type === 'user') continue;
    if (o.type === 'assistant') {
      const said = textOf(o.message?.content);
      if (o.message?.model === '<synthetic>') { out.push(said); own = null; } else if (said.trim()) own = said.trim();
      continue;
    }
    if (o.type === 'rate_limit_event') {
      const i = rateLimitOf(t);
      if (i && i.status === 'rejected') out.push(`usage limit reached (${i.window || 'window'})${i.resetsAt ? ` "resetsAt":${i.resetsAt}` : ''}`);
      continue;
    }
    if (o.type === 'result') {
      const said = textOf(o.result);
      if (!(o.is_error === false && own !== null && said.trim() === own)) out.push(said);
      if (typeof o.error === 'string') out.push(o.error);
      continue;
    }
    if (o.type === 'system' || o.type === 'error') { out.push([o.message, o.error?.message, o.error?.type, typeof o.error === 'string' ? o.error : '', o.text].filter((x) => typeof x === 'string').join(' ')); continue; }
    if (o.type === undefined && (o.error || o.message)) out.push([o.error?.message, o.error?.type, typeof o.error === 'string' ? o.error : '', typeof o.message === 'string' ? o.message : ''].filter((x) => typeof x === 'string').join(' '));
  }
  return out.flatMap((l) => String(l).split('\n')).filter((l) => l.trim());
}

/**
 * What stopped the run. `exitCode` is part of the contract (a port gets the same three inputs) and never vetoes a
 * limit: see the header. The last matching line wins, so the newest message gives the reset time.
 */
export function classify(exitCode, stdoutTail = '', stderrTail = '', { now = Date.now() } = {}) {
  const lines = [...cliLines(stdoutTail), ...cliLines(stderrTail)];
  const last = (res) => { for (let i = lines.length - 1; i >= 0; i--) if (res.some((re) => re.test(lines[i]))) return lines[i]; return ''; };
  const credit = last(CREDIT_RES);
  const usage = credit ? '' : last(USAGE_RES);
  const hit = credit || usage;
  if (!hit) return { kind: 'none', resetAt: '', model: '', match: '' };
  const all = lines.join('\n');
  const at = parseReset(hit, now) || (usage ? parseReset(lines.filter((l) => USAGE_RES.some((re) => re.test(l)) || /resets?\b|resetsAt/i.test(l)).join('\n'), now) : 0);
  return { kind: credit ? 'credits' : 'usage-limit', resetAt: at > now ? new Date(at).toISOString() : '', model: credit ? '' : (modelIn(hit) || modelIn(all.split('\n').filter((l) => USAGE_RES.some((re) => re.test(l))).join('\n'))), match: clip(hit) };
}
