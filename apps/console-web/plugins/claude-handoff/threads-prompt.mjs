/**
 * The "Threads to recreate" part of the Handoff Session prompt: given the entries from threads.mjs
 * (`{id, source, title, branch?, pr?, prUrl?, firstMessage}`), the markdown block the other account reads.
 *
 *   ## Threads to recreate
 *   one instruction: one thread per entry (one chat per task, own row in _claude/THREADS.md, never several in a session)
 *   ### 1. <title>          source · branch · PR, then the first message in a fenced block, ready to paste
 *
 * Pure, no imports: the same text for the CLI, the kit file and the console.
 */
export const THREADS_HEADING = '## Threads to recreate';
export const THREADS_INSTRUCTION = 'Start one thread per entry below: one chat per task, each with its own row in `_claude/THREADS.md`, never several in one session. Title each thread as listed and send the text under it as that thread\'s first message.';
export const THREADS_EMPTY = 'No open threads to recreate.';
export const SOURCE_LABELS = { unfinished: 'unfinished changes', pr: 'open PR', handwritten: 'hand-written' };

const line = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const prNumber = (pr) => Number(pr && typeof pr === 'object' ? pr.number : pr);

/** A fence longer than any run of backticks in the text, so a first message can carry code blocks of its own. */
export function fenceFor(text) {
  const longest = Math.max(0, ...(String(text ?? '').match(/`+/g) ?? []).map((m) => m.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** One entry: heading, its facts on one line, the first message. */
export function threadBlock(entry, n) {
  const e = entry ?? {};
  const pr = prNumber(e.pr);
  const url = line(e.prUrl || (e.pr && typeof e.pr === 'object' ? e.pr.url : ''));
  const facts = [`Source: ${SOURCE_LABELS[e.source] ?? (line(e.source) || 'unknown')}`];
  if (line(e.branch)) facts.push(`Branch: \`${line(e.branch).replace(/`/g, '')}\``);
  if (Number.isFinite(pr) && pr > 0) facts.push(`PR: ${/^https:\/\/\S+$/.test(url) ? `[#${pr}](${url})` : `#${pr}`}`);
  const text = String(e.firstMessage ?? '').trim();
  const fence = fenceFor(text);
  return [`### ${n}. ${line(e.title) || `Thread ${n}`}`, '', facts.join(' · '), '', `${fence}text`, text, fence].join('\n');
}

/** The whole block, ending in one newline. No entries: the heading and one line saying so. */
export function threadsPrompt(entries) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && typeof e === 'object' && String(e.firstMessage ?? '').trim());
  if (!list.length) return `${THREADS_HEADING}\n\n${THREADS_EMPTY}\n`;
  return `${[THREADS_HEADING, '', THREADS_INSTRUCTION, '', ...list.flatMap((e, i) => [threadBlock(e, i + 1), ''])].join('\n').trimEnd()}\n`;
}

/** True when a summary carries at least one thread to recreate (the copied prompt's lead line asks for them then). */
export const hasThreads = (md) => String(md ?? '').includes(`${THREADS_HEADING}\n\n${THREADS_INSTRUCTION}`);
