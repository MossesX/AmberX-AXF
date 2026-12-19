/**
 * Screenshot checks (console-command@1 op `screenshot`): pure functions, no DOM, shared by web/capture.ts and the
 * plugin's Node tests.
 *
 * A screenshot must never come back blank where the screen shows something: the parts the page says hold content
 * (the main pane, an open dialog) are looked at in the captured pixels, and a part that is one flat colour there is a
 * failed capture, answered with why instead of the image.
 */

/** How far (per channel, 0–255) a pixel may be from the part's main colour and still count as that colour. */
export const SHOT_TOLERANCE = 10;
/** A part with fewer pixels than this off its main colour is blank (one short word of text is hundreds). */
export const SHOT_MIN_INK = 24;
/** Inset (image pixels) from each edge of a part, so its own border or shadow doesn't count as content. */
export const SHOT_INSET = 6;

/**
 * Which capture this console uses: on the phone shell always the native one (the shell's real pixels); a desktop
 * browser can't read its own pixels and re-renders the page. → { kind, error? }: a phone shell with no screenshot
 * call can't capture for real, and says so instead of sending a re-render.
 */
export function shotPlan({ shell = false, native = false } = {}) {
  if (native) return { kind: 'native' };
  if (shell) return { kind: 'native', error: 'the phone app has no screenshot call (update the console app)' };
  return { kind: 'page' };
}

/** The error a failed native capture answers with: why, and that no image was sent. */
export function nativeFailure(why) {
  return `the phone's real screen capture failed (${String(why || 'no reason given')}); no image was sent`;
}

/** `rect` clipped to the image and inset by SHOT_INSET, or null when nothing is left of it. */
function inner(rect, w, h) {
  const x0 = Math.max(0, Math.round(rect.x) + SHOT_INSET), y0 = Math.max(0, Math.round(rect.y) + SHOT_INSET);
  const x1 = Math.min(w, Math.round(rect.x + rect.w) - SHOT_INSET), y1 = Math.min(h, Math.round(rect.y + rect.h) - SHOT_INSET);
  return x1 - x0 >= 2 && y1 - y0 >= 2 ? { x0, y0, x1, y1 } : null;
}

/**
 * How many pixels of `rect` in an RGBA image (`data`, `w`×`h`) differ from its main colour. The main colour is the
 * most common one on a coarse sample; every pixel is then counted. → { ink, area, color: [r, g, b] }.
 */
export function inkOf(data, w, h, rect = { x: 0, y: 0, w, h }) {
  const r = inner(rect, w, h);
  if (!r) return { ink: 0, area: 0, color: [0, 0, 0] };
  const counts = new Map();
  const sx = Math.max(1, Math.floor((r.x1 - r.x0) / 48)), sy = Math.max(1, Math.floor((r.y1 - r.y0) / 48));
  for (let y = r.y0; y < r.y1; y += sy) for (let x = r.x0; x < r.x1; x += sx) {
    const i = (y * w + x) * 4;
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = 0, bestN = -1;
  for (const [k, n] of counts) if (n > bestN) { best = k; bestN = n; }
  // the sampled pixel nearest the bucket's middle stands for the main colour
  const color = [((best >> 10) & 31) * 8 + 4, ((best >> 5) & 31) * 8 + 4, (best & 31) * 8 + 4];
  let ink = 0;
  for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) {
    const i = (y * w + x) * 4;
    if (Math.abs(data[i] - color[0]) > SHOT_TOLERANCE || Math.abs(data[i + 1] - color[1]) > SHOT_TOLERANCE || Math.abs(data[i + 2] - color[2]) > SHOT_TOLERANCE) ink++;
  }
  return { ink, area: (r.x1 - r.x0) * (r.y1 - r.y0), color };
}

/**
 * What is wrong with a captured image, or '' when it is fine. `parts`: what the page shows, in image pixels,
 * `{ name, x, y, w, h, content }` (`content`: the page says it holds text or pictures). A part with content that is
 * one flat colour in the image is blank; the whole image one flat colour is blank too.
 */
export function shotProblem(data, w, h, parts = []) {
  if (!w || !h || !data || data.length < w * h * 4) return 'the capture returned no pixels';
  const blank = [];
  for (const p of parts) {
    if (!p || !p.content) continue;
    const { ink, area } = inkOf(data, w, h, p);
    if (area > 0 && ink < SHOT_MIN_INK) blank.push(p.name);
  }
  if (blank.length) return `the capture came back blank in ${blank.join(' and ')}, which shows content on screen`;
  const all = inkOf(data, w, h, { x: -SHOT_INSET, y: -SHOT_INSET, w: w + 2 * SHOT_INSET, h: h + 2 * SHOT_INSET });
  if (all.area > 0 && all.ink < SHOT_MIN_INK) return 'the capture came back as one flat colour (nothing drawn)';
  return '';
}

/** The ack line for a capture: what was captured, its size and which kind of capture made it. */
export function shotLine(what, shot) {
  const kind = shot.capture === 'native' ? 'native capture' : 're-render of the page';
  return `captured ${what || 'the screen'} (${shot.width}×${shot.height}, ${kind})${shot.note ? `: ${shot.note}` : ''}`;
}
