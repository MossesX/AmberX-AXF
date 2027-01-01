/**
 * lib-polish: the depth and glow pieces' test (depth.ts).
 *
 *   npx -y tsx framework/libs/polish/depth.test.ts
 *
 *   registered     every piece by name, under the depth and glow groups, held to the contract (no token or keyframes of its own)
 *   layers         page, card, raised card, menu and window each get their own shadow, edge light and background from
 *                  the tokens, and a plain edge that is always there (a skin with no shadow still reads as layers)
 *   level, turns   calm steps a layer's shadow down, loud up; an app's turn of a piece wins; glow and lift scale by the amount
 *   glow off       every glow piece draws nothing, the layers keep their edge; the glow amount is 0
 *   motion off     lift and sink stand still with motion off and reduced motion; only transform and opacity move
 *   readable       text on every accent and status colour of every shipped skin, light and dark, solid and soft, reaches WCAG AA
 *   cheap          no filters, no blur of the backdrop, no will-change; the stylesheet is small and made at once
 *
 * Node is reached through computed imports, so this file type-checks inside an app that bakes the framework.
 */
import {
  POLISH_TURNS, getPiece, registerPiece, hasPiece, listPieces, pieceNames, pieceProblems, polishCss, setPolish, amountOf, polishVars,
  type PolishElement,
} from './index';
import {
  DEPTH_LAYERS, DEPTH_PIECES, DEPTH_PIECE_NAMES, GLOW_STATES, INK_BACKGROUNDS, READABLE_MIN, colorOf, contrastRatio, inkStyle, readableInk, readableInks,
} from './depth';
import { shellLook, type LookAssets } from '../../core/amberx-look';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
const fs = await import('node:' + 'fs');
const path = await import('node:' + 'path');
const url = await import('node:' + 'url');
const proc = (globalThis as any).process;

const here = path.dirname(url.fileURLToPath(import.meta.url));
const fw = path.join(here, '..', '..');

let failed = 0;
let passed = 0;
function check(what: string, ok: boolean, detail?: unknown) {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`FAIL ${what}${detail === undefined ? '' : `\n     ${Array.isArray(detail) ? detail.join('\n     ') : String(detail)}`}`);
}
const cssOf = (name: string): string => String(getPiece(name)?.css ?? '');
/** The declarations of the first rule whose selector is exactly this. */
const ruleOf = (css: string, start: string): string => { const i = css.split('\n').find((l) => l.startsWith(start)); return i ?? ''; };

/* ================================================================== registered */

const EXPECTED = [
  'depth.page', 'depth.card', 'depth.raised', 'depth.menu', 'depth.window', 'depth.lift', 'depth.sink',
  'glow.focus', 'glow.picked', 'glow.running', 'glow.new', 'depth.header', 'depth.divider', 'depth.accent', 'depth.readable',
];
check('every piece is registered by name', EXPECTED.every(hasPiece), EXPECTED.filter((n) => !hasPiece(n)));
check('the file lists exactly those pieces, in order', JSON.stringify(DEPTH_PIECE_NAMES) === JSON.stringify(EXPECTED), DEPTH_PIECE_NAMES);
check('the depth pieces are in the depth group and the glows in the glow group', listPieces('glow').map((p) => p.name).join() === 'glow.focus,glow.picked,glow.running,glow.new' && EXPECTED.filter((n) => n.startsWith('depth.')).every((n) => pieceNames('depth').includes(n)));
check('every piece is held to the contract (no token or keyframes of its own, a plain label)', DEPTH_PIECES.every((p) => pieceProblems(p).length === 0), DEPTH_PIECES.flatMap(pieceProblems));
check('every piece says what it does in plain words', DEPTH_PIECES.every((p) => p.label.length > 12 && !/\b(TODO|lorem|coming soon)\b/i.test(p.label)));
check('registering a piece again leaves the registry as it was', (() => { const before = pieceNames().length; try { for (const p of DEPTH_PIECES) registerPiece(p); } catch { return false; } return pieceNames().length === before; })());
check('the top of depth.ts documents every piece for the steps that use it', (() => { const head = fs.readFileSync(path.join(here, 'depth.ts'), 'utf8').split('*/')[0]!; return EXPECTED.every((n) => head.includes(n)); })());

/* ================================================================== the five layers */

for (const l of DEPTH_LAYERS) {
  const css = cssOf(`depth.${l}`);
  const base = ruleOf(css, `:is(.axf-depth-${l}, [data-fx-depth='${l}']) {`);
  check(`${l}: its background is its own token`, base.includes(`background-color: var(--fx-depth-${l}-bg)`), base);
  check(`${l}: its edge light and shadow are its own tokens, in one box-shadow (glow, edge, shadow)`, base.includes(`box-shadow: var(--axf-glow-ring), var(--fx-depth-${l}-edge), var(--fx-depth-${l}-shadow)`), base);
  const others = DEPTH_LAYERS.filter((o) => o !== l);
  check(`${l}: its resting rule names no other layer's tokens`, others.every((o) => !base.includes(`--fx-depth-${o}-`)), base);
  check(`${l}: it keeps a plain readable edge (an outline drawn inside, in the border colour)`, /:where\([^)]*\)\)? \{[^}]*outline: var\(--fx-border-w\) solid var\(--axf-glow-edge\); outline-offset: calc\(var\(--fx-border-w\) \* -1\)/.test(css) && css.includes('--axf-glow-edge: var(--fx-border)'));
  check(`${l}: it answers the data attribute as well as the class`, css.includes(`[data-fx-depth='${l}']`));
}
check('the five layers are five pieces with five different stylesheets', new Set(DEPTH_LAYERS.map((l) => cssOf(`depth.${l}`))).size === 5);
{
  // the tokens behind the five layers differ, so each reads as its own layer (the middle of the contract)
  const v = polishVars(null, 'light');
  const bgOf = DEPTH_LAYERS.map((l) => v[`--fx-depth-${l}-bg`]);
  const shadowOf = DEPTH_LAYERS.map((l) => v[`--fx-depth-${l}-shadow`]);
  check('the middle: the page has no shadow, the card the small one, the window the large one', shadowOf[0] === '0 0 0 0 transparent' && shadowOf[1] === 'var(--fx-shadow-sm)' && shadowOf[4] === 'var(--fx-shadow-lg)', shadowOf);
  check('the middle: the page sits on the page background, the raised card on the raised surface', bgOf[0] === 'var(--fx-bg)' && bgOf[2] === 'var(--fx-surface2)', bgOf);
}

/* ================================================================== level and turns */

{
  const card = cssOf('depth.card');
  check('calm steps a card\'s shadow one layer down (to the page\'s)', card.includes(":root[data-fx-polish-level='calm'] :is(.axf-depth-card, [data-fx-depth='card']) { box-shadow: var(--axf-glow-ring), var(--fx-depth-card-edge), var(--fx-depth-page-shadow);"));
  check('loud steps a card\'s shadow one layer up (to the raised card\'s)', card.includes(":root[data-fx-polish-level='loud'] :is(.axf-depth-card, [data-fx-depth='card']) { box-shadow: var(--axf-glow-ring), var(--fx-depth-card-edge), var(--fx-depth-raised-shadow);"));
  check('the window stays the top layer when turned up, the page the lowest when turned down', cssOf('depth.window').includes("level='loud'] :is(.axf-depth-window, [data-fx-depth='window']) { box-shadow: var(--axf-glow-ring), var(--fx-depth-window-edge), var(--fx-depth-window-shadow)") && cssOf('depth.page').includes("level='calm'] :is(.axf-depth-page, [data-fx-depth='page']) { box-shadow: var(--axf-glow-ring), var(--fx-depth-page-edge), var(--fx-depth-page-shadow)"));
  const lines = card.split('\n');
  const at = (s: string) => lines.findIndex((x) => x.includes(s));
  check('an app\'s turn of a piece comes after the level, so it wins', at("data-fx-polish-down~='depth.card'") > at("level='loud'") && at("data-fx-polish-off~='depth.card'") > at("level='loud'"));
  check('turned off, a card keeps only its edge and background', ruleOf(card, ":is(:root[data-fx-polish-off~='depth.card']").endsWith('{ box-shadow: var(--axf-glow-ring); }'));
  const picked = cssOf('glow.picked');
  check('a glow scales with the group\'s amount and the app\'s turn of it', picked.includes('calc(var(--fx-glow-picked) * var(--fx-glow-amount) * var(--axf-glow-k) * 100%)') && picked.includes(`data-fx-polish-up~='glow.picked'`) && picked.includes(`--axf-glow-k: ${POLISH_TURNS.up}`) && picked.includes(`--axf-glow-k: ${POLISH_TURNS.down}`));
  check('the glow\'s spread scales with the amount', picked.includes('0 0 calc(var(--fx-glow-size) * var(--fx-glow-amount) * var(--axf-glow-k)) calc(var(--fx-border-w) * var(--fx-glow-amount) * var(--axf-glow-k))'));
  check('the lift goes as far as the token times the amount', cssOf('depth.lift').includes('translateY(calc(var(--fx-depth-lift) * var(--fx-depth-amount) * var(--axf-depth-k) * -1))'));
  check('the sink goes as far as the token times the amount', cssOf('depth.sink').includes('translateY(calc(var(--fx-depth-sink) * var(--fx-depth-amount) * var(--axf-sink-k)))'));
  check('the header wash follows the amount, its bar does not', cssOf('depth.header').includes('calc(var(--fx-opacity-tint) * min(1, var(--fx-depth-amount)) * 100%)') && cssOf('depth.header').includes('linear-gradient(var(--fx-accent), var(--fx-accent))'));
}

/* ================================================================== glow off */

class El implements PolishElement {
  attrs = new Map<string, string>();
  vars = new Map<string, string>();
  setAttribute(n: string, v: string) { this.attrs.set(n, v); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  style = { setProperty: (n: string, v: string) => { this.vars.set(n, v); }, removeProperty: (n: string) => this.vars.delete(n) };
}
{
  const root = new El();
  setPolish({ glow: false }, root);
  check('glow off goes on the root', root.attrs.get('data-fx-polish-glow') === 'off' && root.vars.get('--fx-polish-glow-on') === '0');
  check('with glow off every glow piece\'s amount is 0', GLOW_STATES.every((s) => amountOf(`glow.${s}`) === 0), GLOW_STATES.map((s) => amountOf(`glow.${s}`)));
  check('with glow off the depth pieces are as they were', amountOf('depth.card') === 1);
  for (const s of GLOW_STATES) {
    const css = cssOf(`glow.${s}`);
    check(`glow off: ${s} draws nothing and gives a layer back its plain edge`, css.split('\n').some((l) => l.startsWith("[data-fx-polish-glow='off']") && l.includes('--axf-glow-ring: 0 0 0 0 transparent') && l.includes('--axf-glow-edge: var(--fx-border)')));
    check(`turned off by the app: ${s} draws nothing`, css.includes(`data-fx-polish-off~='glow.${s}'`));
  }
  check('the layers\' outline does not depend on the glow switch', DEPTH_LAYERS.every((l) => !cssOf(`depth.${l}`).includes('data-fx-polish-glow')));
  setPolish({ glow: true, motion: false }, root);
  check('motion off does not switch the glow off', GLOW_STATES.every((s) => amountOf(`glow.${s}`) > 0));
  setPolish({ motion: true, level: 'middle' }, root);
}

/* ================================================================== motion off, less motion, cheap */

for (const n of ['depth.lift', 'depth.sink']) {
  const css = cssOf(n);
  check(`${n}: stands still with motion off`, css.includes("[data-fx-polish-motion='off']") && /transform: none/.test(css));
  check(`${n}: stands still with reduced motion (the framework's and the device's)`, css.includes("[data-fx-motion='reduced']") && css.includes('@media (prefers-reduced-motion: reduce)'));
  const moved = [...css.matchAll(/transition: ([a-z-]+) /g)].map((m) => m[1]);
  check(`${n}: only transform and opacity move (cheap on a phone)`, moved.length > 0 && moved.every((p) => p === 'transform' || p === 'opacity'), moved);
}
check('the lift only lifts for a pointer that hovers (a finger does not leave it lifted)', cssOf('depth.lift').includes('@media (hover: hover)'));
check('the lift\'s ready shadow is drawn once and fades (opacity), never a shadow that changes', /::after \{[^}]*box-shadow: var\(--fx-depth-raised-shadow\); opacity: 0; transition: opacity/.test(cssOf('depth.lift')));
{
  const all = DEPTH_PIECES.map((p) => String(p.css ?? '')).join('\n');
  check('no filter, backdrop blur or will-change anywhere (they cost on a phone)', !/\b(filter|backdrop-filter|will-change)\s*:/.test(all));
  check('times are the tokens only', [...all.matchAll(/transition: [a-z-]+ ([^;]+);/g)].every((m) => m[1] === 'var(--fx-motion-short) var(--fx-motion-spring)'));
  check('no literal colours, px, rem or em sizes', !/#[0-9a-f]{3,8}\b|\b\d+(?:\.\d+)?(px|rem|em)\b|rgba?\(/i.test(all));
  check('no var() fallbacks', !/var\(--[a-z0-9-]+\s*,/.test(all));
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) polishCss();
  const ms = (performance.now() - t0) / 200;
  check('the stylesheet is small and made at once (opening is not slower)', all.length < 40000 && ms < 5, `${all.length} characters, ${ms.toFixed(2)} ms`);
}

/* ================================================================== readable text on accent and status colours */

{
  check('a colour is read from hex, short hex, rgb() and a var() of another', JSON.stringify(colorOf('#fff')) === '[255,255,255]' && JSON.stringify(colorOf('rgba(0, 128, 255, 0.5)')) === '[0,128,255]' && JSON.stringify(colorOf('var(--fx-x)', { '--fx-x': '#000000' })) === '[0,0,0]' && colorOf('color-mix(in srgb, red, blue)') === null); // theme-ok: contrast fixtures, not a look
  check('black on white is 21 to 1', Math.abs(contrastRatio([0, 0, 0], [255, 255, 255]) - 21) < 1e-9);
  const V = { '--fx-accent': '#ffd400', '--fx-accent-text': '#ffffff', '--fx-text': '#111111', '--fx-bg': '#ffffff', '--fx-surface': '#ffffff', '--fx-opacity-tint': '0.18' }; // theme-ok: contrast fixtures, not a look
  check('white on yellow does not read, so the dark text is picked', readableInk('accent', V).token === '--fx-text' && readableInk('accent', V).ok);
  check('the skin\'s own text-on-accent is kept when it reads', readableInk('accent', { ...V, '--fx-accent': '#1a4fd0' }).token === '--fx-accent-text'); // theme-ok: contrast fixtures, not a look
  check('a background that cannot be read says so', readableInk('accent', { '--fx-accent': 'color-mix(in srgb, red, blue)' }).ok === false); // theme-ok: contrast fixtures, not a look
  check('inkStyle gives the background and the text as tokens', JSON.stringify(inkStyle('accent', V)) === JSON.stringify({ background: 'var(--fx-accent)', color: 'var(--fx-text)' }) && inkStyle('success', V, { tint: true }).background.includes('var(--fx-opacity-tint)'));

  const skinsLib = JSON.parse(fs.readFileSync(path.join(fw, 'libs', 'skins', 'library.json'), 'utf8'));
  const assetFile = (type: string, id: string) => path.join(fw, 'assets', type, `${id}.json`);
  const assets: LookAssets = (type, id) => (id && fs.existsSync(assetFile(type, id)) ? JSON.parse(fs.readFileSync(assetFile(type, id), 'utf8')) : null);
  const presets: string[] = ['amberx-starter', ...skinsLib.skins.presets];
  const bad: string[] = [];
  let pairs = 0;
  for (const id of presets) {
    const look = shellLook(assets, null, id);
    if (look.skin.id !== id) { bad.push(`${id}: not worn`); continue; }
    for (const side of ['light', 'dark'] as const) {
      const vars = { ...look.vars.base, ...look.vars[side] } as Record<string, string>;
      const inks = readableInks(vars);
      for (const b of INK_BACKGROUNDS) for (const form of ['solid', 'tint'] as const) {
        pairs += 1;
        const ink = inks[b][form];
        if (!ink.ok) bad.push(`${id} ${side} ${b} ${form}: ${ink.token} at ${ink.ratio.toFixed(2)} to 1`);
      }
    }
    // a skin that says no shadow (Terminal's small one is "none") still reads as layers: card and page backgrounds differ or the edge is drawn
    const d = { ...look.vars.base, ...look.vars.dark } as Record<string, string>;
    if (!d['--fx-border'] || !d['--fx-border-w']) bad.push(`${id}: no border colour or width for the plain edge`);
  }
  check(`text on every accent and status colour of every shipped skin (${presets.length}), light and dark, solid and soft, reaches ${READABLE_MIN} to 1 (${pairs} pairs)`, bad.length === 0, bad);
}

console.log(`depth and glow: ${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
}

main().catch((e) => { console.error(e); (globalThis as any).process.exit(1); });
