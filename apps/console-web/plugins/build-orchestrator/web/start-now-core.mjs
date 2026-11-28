/**
 * Start now (start-now@1), the pure part the console shares with its tests: which build "start the X build" means,
 * which builds one tap on a row starts when several rows are marked, and the words for the answer.
 */

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
/** Words that carry no meaning in "start the icon build now please". */
const NOISE = new Set(['start', 'starts', 'launch', 'run', 'kick', 'off', 'the', 'a', 'an', 'build', 'builds', 'now', 'please', 'by', 'hand', 'right', 'away', 'on', 'for', 'of', 'my']);
const tokens = (s) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
/** The words of an ask that name the build. */
export const askWords = (said) => { const all = tokens(said); const kept = all.filter((w) => !NOISE.has(w)); return kept.length ? kept : all; };

/** Statuses with nothing left to start. */
export const START_DONE = Object.freeze(['landed', 'archived', 'complete', 'built']);
export const canStartRow = (r) => !!r && !START_DONE.includes(str(r.status));

/**
 * The build an ask names, by id, number or title: → { build, ambiguous: [rows], why }.
 * An exact id or number wins outright. Otherwise every word of the ask must be found in the id or the title (a word
 * matches a whole word, or the start of one); the best score wins, builds that can still be started first. Two builds
 * as good as each other = ambiguous (the caller asks which), never a guess.
 */
export function matchBuild(said, rows) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && r.id) : [];
  const raw = str(said).trim();
  if (!raw) return { build: null, ambiguous: [], why: 'Say which build.' };
  const low = raw.toLowerCase();
  const exact = list.find((r) => r.id === raw || r.id === low || (r.number && str(r.number).toLowerCase() === low));
  if (exact) return { build: exact, ambiguous: [], why: '' };
  const words = askWords(raw);
  const slug = words.join('-');
  const scored = [];
  for (const r of list) {
    const id = tokens(r.id); const title = tokens(r.title);
    let score = 0; let all = true;
    for (const w of words) {
      const whole = id.includes(w) || title.includes(w);
      const lead = !whole && w.length >= 3 && (id.some((t) => t.startsWith(w)) || title.some((t) => t.startsWith(w)));
      if (whole) score += 2; else if (lead) score += 1; else { all = false; break; }
    }
    if (!all || !words.length) continue;
    if (r.id === slug || tokens(r.title).join('-') === slug) score += 6; // the whole name, word for word
    if (canStartRow(r)) score += 3;
    scored.push({ r, score });
  }
  if (!scored.length) return { build: null, ambiguous: [], why: `No build matches "${raw}".` };
  scored.sort((a, b) => b.score - a.score || str(b.r.updatedAt || b.r.at).localeCompare(str(a.r.updatedAt || a.r.at)));
  const best = scored[0]; const ties = scored.filter((x) => best.score - x.score < 0.5);
  if (ties.length > 1) return { build: null, ambiguous: ties.slice(0, 5).map((x) => x.r), why: `"${raw}" could be ${ties.slice(0, 5).map((x) => x.r.id).join(', ')}: say which.` };
  return { build: best.r, ambiguous: [], why: '' };
}

/**
 * The action's argument → the asks it carries: ids or names, comma separated ("icons,skins"), or one spoken name
 * ("the icon build").
 */
export function parseStartArg(arg) {
  let s = str(arg); try { s = decodeURIComponent(s); } catch { /* as given */ }
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

/** One tap on a row: every marked row when the tapped one is among them (multi-select), else the tapped one alone. */
export function tapTargets(id, marked) {
  const m = [...(marked ?? [])];
  return id && m.length > 1 && m.includes(id) ? m : id ? [id] : m;
}

/** The menu item's words: "Start now", or "Start 3 builds now" when the row is one of several marked. */
export const startLabel = (n) => (n > 1 ? `Start ${n} builds now` : 'Start now');

/** One line for the toast / the spoken answer from the server's answer. */
export function startLine(res) {
  const rs = Array.isArray(res?.results) ? res.results : [];
  if (!rs.length) return str(res?.say) || 'Nothing was started.';
  if (rs.length === 1) return str(rs[0].say) || `${rs[0].id}: ${rs[0].state}`;
  const of = (st) => rs.filter((r) => r.state === st).map((r) => r.id);
  const started = of('started'); const waiting = [...of('queued'), ...of('requested')]; const no = rs.filter((r) => r.state === 'refused' || r.state === 'failed');
  return [started.length ? `Started ${started.join(', ')}.` : '', waiting.length ? `At the front of the line: ${waiting.join(', ')}.` : '', no.length ? `Not started: ${no.map((r) => `${r.id} (${r.why})`).join('; ')}.` : ''].filter(Boolean).join(' ');
}

/** The tone of that line: success when anything started or is in line, warning when everything was refused. */
export const startTone = (res) => { const rs = Array.isArray(res?.results) ? res.results : []; return rs.some((r) => r.state === 'started') ? 'success' : rs.some((r) => r.state === 'queued' || r.state === 'requested') ? 'info' : 'warning'; };

/** Where the menu item sits (the three looks offered in UI Review; `first` is the default). */
export const MENU_PLACES = Object.freeze(['first', 'group', 'last']);
export const normPlace = (v) => (MENU_PLACES.includes(v) ? v : 'first');
