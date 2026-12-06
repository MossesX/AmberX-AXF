/**
 * standing-sessions@1: the one true list of standing sessions and its reader.
 *
 * A standing session is a tmux session the pipeline keeps on the VPS that belongs to no build on purpose: the overnight
 * check-in (axf-claude-loop--<agent>), the Pipeline Autofixer and its own runs, the always-on tmux server's session.
 * The list is framework/schemas/standing-sessions.json; this module is the only reader. The build ID session gate
 * (deploy/expected-state/expected-state.mjs `check`, asked by deploy/claude-headless.sh) and the 20-minute session
 * watchdog (deploy/expected-state/watchdog-core.mjs) both ask here, so what the gate lets start is what the watchdog
 * leaves alone.
 *
 * Dec 5 2026 (Brett: "You're not addressing the underlying problems."): the watchdog had the check-in on a list of its
 * own and the gate had none, so the launcher refused every check-in ("no build has the ID claude-loop", exit 3) and the
 * session that repairs the pipeline did not run for a day. One list, read by both, is the fix.
 *
 *   list()                      every entry: { id, pattern, for, owner, ignoreCase, commands, buildPattern }
 *   standingOf(name)            the entry a session name belongs to, or null
 *   isStandingSession(name)     is this session name a standing session's?
 *   standingOfCommand(args)     the entry a claude command line belongs to (entries with `commands`), or null
 *   standingOfBuild(id)         the entry whose own runs make this build (`buildPattern`), or null
 *   compile(pattern, opts)      a pattern → its RegExp (the grammar is `patternHelp` in the list)
 *   validate(doc)               → { ok, errors: [..] }: what is wrong with a list document
 *
 * Pure but for one read of the list when the module loads. Open: a new standing session is one more entry in the list.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'standing-sessions@1';
export const LIST_FILE = fileURLToPath(new URL('../schemas/standing-sessions.json', import.meta.url));
/** What the launcher adds to a session name: --<agent>, and -HHMMSS when the name was taken (deploy/claude-headless.sh). */
export const AGENT_TOKEN = '--<agent>';
const LAUNCHER_SUFFIX = '(?:--[A-Za-z0-9._-]+|-[0-9]{6})*';
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

const str = (v) => (typeof v === 'string' ? v : '');
const escape = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const glob = (s) => s.split('*').map(escape).join('.*');

/** A pattern → its RegExp. `*` = any text; a trailing `--<agent>` = the launcher's suffixes (none, --agent, -HHMMSS). */
export function compile(pattern, { ignoreCase = false } = {}) {
  const p = str(pattern);
  const body = p.endsWith(AGENT_TOKEN) ? `${glob(p.slice(0, -AGENT_TOKEN.length))}${LAUNCHER_SUFFIX}` : glob(p);
  return new RegExp(`^${body}$`, ignoreCase ? 'i' : '');
}

/** What is wrong with a list document ([] = nothing). Every entry says what it is for and who owns it. */
export function validate(doc) {
  const errors = [];
  if (doc?.$axf !== SCHEMA) errors.push(`$axf must be ${SCHEMA}`);
  const rows = Array.isArray(doc?.sessions) ? doc.sessions : null;
  if (!rows) return { ok: false, errors: [...errors, 'sessions must be a list'] };
  const seen = new Set();
  rows.forEach((e, i) => {
    const at = `sessions[${i}]${str(e?.id) ? ` (${e.id})` : ''}`;
    if (!ID_RE.test(str(e?.id))) errors.push(`${at}: id must be lower-case letters, digits and dashes`);
    else if (seen.has(e.id)) errors.push(`${at}: the id is used twice`);
    seen.add(str(e?.id));
    const p = str(e?.pattern);
    if (!p.trim()) errors.push(`${at}: pattern is missing`);
    else if (/^\**$/.test(p)) errors.push(`${at}: the pattern matches every session`);
    else if (p.includes('<') && !(p.endsWith(AGENT_TOKEN) && !p.slice(0, -AGENT_TOKEN.length).includes('<'))) errors.push(`${at}: ${AGENT_TOKEN} is the only placeholder, and only at the end`);
    if (!str(e?.for).trim()) errors.push(`${at}: "for" must say what the session is for`);
    if (!str(e?.owner).trim()) errors.push(`${at}: "owner" must say who owns it`);
    if (e?.buildPattern !== undefined && (!str(e.buildPattern).trim() || /^\**$/.test(e.buildPattern))) errors.push(`${at}: buildPattern must name its builds, not every build`);
  });
  return { ok: errors.length === 0, errors };
}

/** A list document → its entries, each with its matchers. Throws on a document that is not a valid list. */
export function load(doc) {
  const v = validate(doc);
  if (!v.ok) throw new Error(`standing sessions list: ${v.errors.join('; ')}`);
  return Object.freeze(doc.sessions.map((e) => {
    const ignoreCase = e.ignoreCase === true;
    return Object.freeze({
      id: e.id, pattern: e.pattern, for: e.for, owner: e.owner, ignoreCase, commands: e.commands === true, buildPattern: str(e.buildPattern),
      re: compile(e.pattern, { ignoreCase }),
      // a command line is matched anywhere in it, never anchored: the pattern's own text without its outer `*`
      commandRe: e.commands === true ? new RegExp(glob(e.pattern.replace(/^\*+|\*+$/g, '')), ignoreCase ? 'i' : '') : null,
      buildRe: str(e.buildPattern) ? compile(e.buildPattern, { ignoreCase }) : null,
    });
  }));
}

const ENTRIES = load(JSON.parse(readFileSync(LIST_FILE, 'utf8')));
const pub = ({ re, commandRe, buildRe, ...e }) => ({ ...e });

/** Every standing session: { id, pattern, for, owner, ignoreCase, commands, buildPattern }. */
export const list = () => ENTRIES.map(pub);
const find = (rows, test) => { const e = rows.find(test); return e ? pub(e) : null; };
/** The entry a session name belongs to, or null. `rows` = another loaded list (tests). */
export const standingOf = (name, rows = ENTRIES) => { const n = str(name); return n ? find(rows, (e) => e.re.test(n)) : null; };
export const isStandingSession = (name, rows = ENTRIES) => standingOf(name, rows) !== null;
/** The entry a claude command line belongs to (only entries with `commands`), or null. */
export const standingOfCommand = (args, rows = ENTRIES) => { const a = str(args); return a ? find(rows, (e) => e.commandRe?.test(a)) : null; };
/** The entry whose own runs make this build, or null. */
export const standingOfBuild = (id, rows = ENTRIES) => { const n = str(id); return n ? find(rows, (e) => e.buildRe?.test(n)) : null; };
