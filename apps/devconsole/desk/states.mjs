/* ------------------------------------------------------------------ states that are not the usual content */

/**
 * Nothing here, nothing found, an error, away, not allowed: what happened as a word (with its dot, never the dot
 * alone), what it means in a sentence, then what to do next (`acts`: buttons or links, already made). An error can
 * carry what the screen said, word for word, under the sentence.
 */
function stateBlock(kind, title, text, acts = [], o = {}) {
  const presses = acts.filter(Boolean);
  return el('div', 'fx-state', { role: kind === 'error' || kind === 'denied' ? 'alert' : 'status', 'data-state': kind, 'data-axf-target': o.address },
    el('p', 'fx-state__title', {}, title), el('p', 'fx-state__text', {}, text),
    ...(o.detail ? [el('pre', 'fx-state__detail', { 'aria-label': 'What it said' }, o.detail)] : []),
    ...(presses.length ? [el('div', 'fx-state__acts', {}, ...presses)] : []));
}
/** A grey shape where something will be (`w`: 1 to 6, how much of its place it fills; `kind`: title, block, dot, pill). */
const skel = (w, kind = '') => el('span', `fx-skel${kind ? ` fx-skel--${kind}` : ''}`, { 'data-w': w ? String(w) : undefined, 'aria-hidden': 'true' });

/**
 * A press that is waiting for its answer, and the part of a screen it will fill: after a moment that part shows grey
 * shapes where the real things will be (a quick answer never flashes them). Gone with the answer.
 */
let loading = null;
let loadTimer = 0;
let focusAfterLoad = '';
/** How long a press waits for its answer before the grey shapes show: the look's own blink (the polish library's loading delay). */
const loadAfterMs = () => polishDelay(root);
/** What a command of a panes screen fills: the opened item (`show`, `next`, `previous`) or the list (`open`). */
function fills(command, args) {
  const dot = command.indexOf('.');
  const app = command.slice(0, dot); const id = command.slice(dot + 1);
  const screen = shown?.ok ? shown.appScreens?.[app] : null;
  if (!screen?.ok || screen.kind !== 'panes') return null;
  if (id === 'show' || id === 'next' || id === 'previous') return screen.layoutOpen ? { app, part: 'detail', id: typeof args?.id === 'string' ? args.id : '' } : null;
  return id === 'open' || id === 'filter.clear' ? { app, part: 'list' } : null;
}
/**
 * A long list is drawn a stretch at a time: the first rows at once, the next stretch when the end of what is drawn
 * comes near (or its "Show more" is pressed), added under the rows that are there without drawing anything again. So a
 * list of 500 opens, and answers a press, as fast as a list of 50. Per app: the list it is about (its filters) and
 * how many rows are drawn; another list starts at the first stretch again.
 */
const ROWS_AT_ONCE = 60;
const rowsDrawn = new Map();
let rowsWatch = null;

/** The answer is here (or the shell is away): the grey shapes go. True when they were on screen. */
function endLoading() {
  clearTimeout(loadTimer);
  const was = Boolean(loading);
  if (was && focusAfterLoad) focusNext = focusNext || focusAfterLoad;
  loading = null; focusAfterLoad = '';
  return was;
}

