/**
 * polish@1: motion, depth, glow, loading looks and little sounds for every app (Brett, Dec 31 2026, voice: "Why did
 * they look so bland ... Everything looks very bland." Told what a polish library is: "Whoa. Yo, I need that right
 * now.").
 *
 * This engine is the ONE token contract of the polish library (framework/libs/polish) and the one set of keyframes
 * the framework draws its entrances with. Everything is a token: how long, how springy, how far, how deep a shadow,
 * how strong a glow, which sound. A skin sets its own in `data.polish`; a skin that says nothing gets the middle
 * setting, so Terminal can stay sharp and quick while a loud skin bounces and glows.
 *
 *   data.polish = {
 *     level: 'calm' | 'soft' | 'middle' | 'lively' | 'loud',      the skin's overall loudness
 *     motion:  { short, medium, long, spring, travel, press, scale, hoverScale, stagger },
 *     depth:   { pageShadow, pageEdge, pageBg, cardShadow, … windowBg, lift, sink },
 *     glow:    { size, focus, picked, running, fresh, focusColor, pickedColor, runningColor, freshColor },
 *     loading: { bg, shine, radius, speed, angle, delay, blur },
 *     sound:   { set, volume },
 *     light:   { <group>: { … } },   dark: { <group>: { … } }      a value for one side only
 *   }
 *
 * No value is a colour, a size or a font of the skin's own: a length is a number of `--fx-space`, a colour, a shadow
 * and a background are choices that name the look's own tokens, a time is a number of milliseconds (a one-off motion
 * never longer than POLISH_MAX_MS, about a third of a second). A value off its list or out of its range is the middle.
 *
 * What a piece ends up with is worked out in this order:
 *
 *   1. the skin's value, or the middle                     `polishVars(skin, scheme)`  → joins the look's variables
 *   2. the app's manifest turning a piece up or down       `manifestPolish(manifest)`  → `polishScope` on the app's root
 *   3. the person's level and switches                     `polishRoot({ level, motion, glow, sounds })` → the root
 *
 * Each group has one amount a piece multiplies its effect by (`--fx-motion-amount`, `--fx-depth-amount`,
 * `--fx-glow-amount`, `--fx-skeleton-amount`, `--fx-sound-amount`): the skin's loudness times the app's turn times the
 * person's level, and 0 where the person switched the group off. An app may only turn a piece that exists up or
 * down (`manifestPolishProblems`); it never writes its own.
 *
 * Pure: no DOM, no file system. Part of the polish library (framework/libs/polish/library.json). Kotlin twin deferred
 * (Android on hold, spec/PORTING.md).
 */

export const POLISH_FRAME = 'polish@1';
/** The groups of pieces the library holds. */
export const POLISH_GROUPS = Object.freeze(['motion', 'depth', 'glow', 'loading', 'sound']);
/** No one-off motion is longer than this (about a third of a second). */
export const POLISH_MAX_MS = 320;
/** The sound set a skin that names none plays. */
export const POLISH_SOUND_SET = 'middle';

/** Calm to loud: what every amount is multiplied by at each level. `middle` is as the skin says. */
export const POLISH_LEVELS = Object.freeze([
  Object.freeze({ id: 'calm', label: 'Calm', k: 0.4 }),
  Object.freeze({ id: 'soft', label: 'Soft', k: 0.7 }),
  Object.freeze({ id: 'middle', label: 'Middle', k: 1 }),
  Object.freeze({ id: 'lively', label: 'Lively', k: 1.3 }),
  Object.freeze({ id: 'loud', label: 'Loud', k: 1.6 }),
]);
export const POLISH_LEVEL_IDS = Object.freeze(POLISH_LEVELS.map((l) => l.id));
export const POLISH_MIDDLE = 'middle';

/** What an app's manifest may turn a piece or a whole group: off, down, as it is, or up. */
export const POLISH_TURNS = Object.freeze({ off: 0, down: 0.5, normal: 1, up: 1.5 });
export const POLISH_TURN_IDS = Object.freeze(Object.keys(POLISH_TURNS));

/** The person's switches (`polishRoot`): each turns a whole group off. */
export const POLISH_SWITCHES = Object.freeze(['motion', 'glow', 'sounds']);

/* ================================================================== the one keyframe set */

/**
 * The framework's keyframes, once. The customize engine (`axf-cu-*`, customize.ts) and the look tokens engine
 * (`axf-look-*`, looktokens.ts) build their sheets from these, and the polish library's motions use the same names:
 * one set, not a third. The text of each is exactly what those engines wrote before, so nothing drawn with them
 * looks different.
 */
export const POLISH_KEYFRAMES = Object.freeze({
  'axf-cu-fade': '@keyframes axf-cu-fade{from{opacity:0}}',
  'axf-cu-slide-down': '@keyframes axf-cu-slide-down{from{opacity:0;transform:translateY(-12px)}}',
  'axf-cu-slide-up': '@keyframes axf-cu-slide-up{from{opacity:0;transform:translateY(12px)}}',
  'axf-cu-slide-start': '@keyframes axf-cu-slide-start{from{opacity:0;transform:translateX(-16px)}}',
  'axf-cu-scale': '@keyframes axf-cu-scale{from{opacity:0;transform:scale(.92)}}',
  'axf-cu-bounce': '@keyframes axf-cu-bounce{0%{opacity:0;transform:scale(.8)}60%{opacity:1;transform:scale(1.05)}100%{transform:scale(1)}}',
  'axf-cu-flip': '@keyframes axf-cu-flip{from{opacity:0;transform:perspective(400px) rotateX(-70deg)}}',
  'axf-cu-blur': '@keyframes axf-cu-blur{from{opacity:0;filter:blur(6px)}}',
  'axf-cu-pulse': '@keyframes axf-cu-pulse{50%{transform:scale(1.06)}}',
  'axf-cu-flash': '@keyframes axf-cu-flash{from{background:var(--axf-cu-click)}}',
  'axf-look-fade': '@keyframes axf-look-fade{from{opacity:0}to{opacity:1}}',
  'axf-look-slide': '@keyframes axf-look-slide{from{opacity:0;transform:translateY(calc(var(--fx-space) * -2))}to{opacity:1;transform:none}}',
  'axf-look-pop': '@keyframes axf-look-pop{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:none}}',
});
export const POLISH_KEYFRAME_NAMES = Object.freeze(Object.keys(POLISH_KEYFRAMES));

/** The keyframes of these names (all of them when none is given), each once, one per line. An unknown name is left out. */
export function keyframesCss(names = POLISH_KEYFRAME_NAMES) {
  const seen = new Set();
  const out = [];
  for (const n of names) if (POLISH_KEYFRAMES[n] && !seen.has(n)) { seen.add(n); out.push(POLISH_KEYFRAMES[n]); }
  return out.join('\n');
}
/** The keyframes whose names start with a prefix (`axf-cu-`, `axf-look-`), in order. */
export const keyframesOf = (prefix) => POLISH_KEYFRAME_NAMES.filter((n) => n.startsWith(prefix));

/* ================================================================== choices (what a value may name) */

const NO_SHADOW = '0 0 0 0 transparent';
const mix = (token, opacity) => `color-mix(in srgb, var(--fx-${token}) calc(var(--fx-opacity-${opacity}) * 100%), transparent)`;
const edge = (token, opacity) => `inset 0 var(--fx-border-w) 0 ${mix(token, opacity)}`;

/**
 * The lists a skin picks from. Each choice comes to the look's own tokens, so it follows the skin's colour and style
 * themes, light and dark. A shadow and an edge light are written so the two can share one `box-shadow` (an edge
 * first, then the shadow): "none" is a shadow that draws nothing, never the word `none`.
 */
export const POLISH_CHOICES = Object.freeze({
  shadow: Object.freeze({ none: NO_SHADOW, sm: 'var(--fx-shadow-sm)', md: 'var(--fx-shadow-md)', lg: 'var(--fx-shadow-lg)' }),
  edge: Object.freeze({ none: NO_SHADOW, soft: edge('text', 'hover'), bright: edge('text', 'tint'), paper: edge('surface', 'glass') }),
  bg: Object.freeze({ bg: 'var(--fx-bg)', surface: 'var(--fx-surface)', surface2: 'var(--fx-surface2)', surface3: 'var(--fx-surface3)' }),
  color: Object.freeze({ accent: 'var(--fx-accent)', text: 'var(--fx-text)', success: 'var(--fx-success)', warning: 'var(--fx-warning)', danger: 'var(--fx-danger)', info: 'var(--fx-info)' }),
  fill: Object.freeze({ hover: mix('text', 'hover'), tint: mix('text', 'tint'), surface2: 'var(--fx-surface2)', surface3: 'var(--fx-surface3)' }),
  shine: Object.freeze({ tint: mix('text', 'tint'), hover: mix('text', 'hover'), surface: mix('surface', 'glass'), accent: mix('accent', 'tint') }),
  radius: Object.freeze({ sm: 'var(--fx-radius-sm)', md: 'var(--fx-radius-md)', lg: 'var(--fx-radius-lg)', none: '0' }),
});

/* ================================================================== the token contract */

const both = (v) => Object.freeze({ light: v, dark: v });
const sides = (light, dark) => Object.freeze({ light, dark });
const t = (id, group, key, kind, middle, label, extra = {}) => Object.freeze({ id, group, key, kind, middle: typeof middle === 'object' ? middle : both(middle), label, ...extra });
/** One layer: its shadow, edge light and background (the names are written out so the token registry finds them). */
const layer = (ids, name, word, shadow, edgeL, edgeD, bg) => [
  t(ids[0], 'depth', `${name}Shadow`, 'choice', shadow, `${word}: shadow`, { choices: 'shadow' }),
  t(ids[1], 'depth', `${name}Edge`, 'choice', sides(edgeL, edgeD), `${word}: edge light`, { choices: 'edge' }),
  t(ids[2], 'depth', `${name}Bg`, 'choice', bg, `${word}: background`, { choices: 'bg' }),
];

/**
 * Every token of the polish library: its name, the group it belongs to, the field of `data.polish.<group>` a skin
 * sets it with, its kind, and its middle value for light and for dark. Complete on purpose: the pieces (motions,
 * depth and glow, loading looks, sounds) use these and never add one.
 *
 * Kinds: `ms` a time in milliseconds (min … max) · `space` a number of `--fx-space` · `number` a plain number ·
 * `spring` how springy, 0 (none) … 1 (very), written as an easing curve · `deg` an angle · `choice` a name on one of
 * POLISH_CHOICES · `word` a name (the sound set).
 */
export const POLISH_TOKENS = Object.freeze([
  // ---- motion: how long, how springy, how far
  t('--fx-motion-short', 'motion', 'short', 'ms', 120, 'Short motion (a press, a hover)', { min: 0, max: POLISH_MAX_MS }),
  t('--fx-motion-medium', 'motion', 'medium', 'ms', 200, 'Medium motion (a menu, a card)', { min: 0, max: POLISH_MAX_MS }),
  t('--fx-motion-long', 'motion', 'long', 'ms', 300, 'Long motion (a window, a page)', { min: 0, max: POLISH_MAX_MS }),
  t('--fx-motion-spring', 'motion', 'spring', 'spring', 0.5, 'How springy', { min: 0, max: 1 }),
  t('--fx-motion-travel', 'motion', 'travel', 'space', 2, 'How far a thing slides in', { min: 0, max: 8 }),
  t('--fx-motion-press', 'motion', 'press', 'number', 0.03, 'How deep a press shrinks', { min: 0, max: 0.12 }),
  t('--fx-motion-scale', 'motion', 'scale', 'number', 0.04, 'How much a thing grows as it opens', { min: 0, max: 0.2 }),
  t('--fx-motion-scale-hover', 'motion', 'hoverScale', 'number', 0.02, 'How much a thing grows under the pointer', { min: 0, max: 0.1 }),
  t('--fx-motion-stagger', 'motion', 'stagger', 'ms', 24, 'The gap between the rows of a list coming in', { min: 0, max: 80 }),
  // ---- depth: one shadow, edge light and background per layer; hover lift and press sink
  ...layer(['--fx-depth-page-shadow', '--fx-depth-page-edge', '--fx-depth-page-bg'], 'page', 'Page', 'none', 'none', 'none', 'bg'),
  ...layer(['--fx-depth-card-shadow', '--fx-depth-card-edge', '--fx-depth-card-bg'], 'card', 'Card', 'sm', 'paper', 'soft', 'surface'),
  ...layer(['--fx-depth-raised-shadow', '--fx-depth-raised-edge', '--fx-depth-raised-bg'], 'raised', 'Raised card', 'md', 'paper', 'bright', 'surface2'),
  ...layer(['--fx-depth-menu-shadow', '--fx-depth-menu-edge', '--fx-depth-menu-bg'], 'menu', 'Menu', 'md', 'paper', 'bright', 'surface'),
  ...layer(['--fx-depth-window-shadow', '--fx-depth-window-edge', '--fx-depth-window-bg'], 'window', 'Window', 'lg', 'paper', 'bright', 'surface'),
  t('--fx-depth-lift', 'depth', 'lift', 'space', 0.25, 'How far a card lifts under the pointer', { min: 0, max: 1 }),
  t('--fx-depth-sink', 'depth', 'sink', 'space', 0.125, 'How far a card sinks when pressed', { min: 0, max: 0.5 }),
  // ---- glow: how strong, for focused, picked, running and new
  t('--fx-glow-size', 'glow', 'size', 'space', 1.5, 'How wide a glow spreads', { min: 0, max: 4 }),
  t('--fx-glow-focus', 'glow', 'focus', 'number', 0.45, 'Glow of what has the focus', { min: 0, max: 1 }),
  t('--fx-glow-picked', 'glow', 'picked', 'number', 0.3, 'Glow of what is picked', { min: 0, max: 1 }),
  t('--fx-glow-running', 'glow', 'running', 'number', 0.4, 'Glow of what is running', { min: 0, max: 1 }),
  t('--fx-glow-new', 'glow', 'fresh', 'number', 0.5, 'Glow of what is new', { min: 0, max: 1 }),
  t('--fx-glow-focus-color', 'glow', 'focusColor', 'choice', 'accent', 'Colour of the focus glow', { choices: 'color' }),
  t('--fx-glow-picked-color', 'glow', 'pickedColor', 'choice', 'accent', 'Colour of the picked glow', { choices: 'color' }),
  t('--fx-glow-running-color', 'glow', 'runningColor', 'choice', 'info', 'Colour of the running glow', { choices: 'color' }),
  t('--fx-glow-new-color', 'glow', 'freshColor', 'choice', 'success', 'Colour of the glow of something new', { choices: 'color' }),
  // ---- loading: the loading placeholder's own tokens (token-map@1 `skeleton`), and what a shimmer needs besides
  t('--fx-skeleton-bg', 'loading', 'bg', 'choice', 'tint', 'Loading placeholder: its fill', { choices: 'fill' }),
  t('--fx-skeleton-shine-color', 'loading', 'shine', 'choice', sides('surface', 'tint'), 'Loading placeholder: the light that sweeps over it', { choices: 'shine' }),
  t('--fx-skeleton-radius', 'loading', 'radius', 'choice', 'sm', 'Loading placeholder: corners', { choices: 'radius' }),
  t('--fx-skeleton-motion', 'loading', 'speed', 'ms', 1400, 'Loading placeholder: the time of one sweep', { min: 600, max: 4000, loop: true }),
  t('--fx-skeleton-angle', 'loading', 'angle', 'deg', 100, 'Loading placeholder: the angle of the sweep', { min: 0, max: 360 }),
  t('--fx-skeleton-delay', 'loading', 'delay', 'ms', 150, 'How long a wait is before a shimmer shows', { min: 0, max: 1000, loop: true }),
  t('--fx-skeleton-blur', 'loading', 'blur', 'space', 1.5, 'How blurred a picture starts before it sharpens in', { min: 0, max: 4 }),
  // ---- sound: which set, and the skin's own loudness
  t('--fx-sound-set', 'sound', 'set', 'word', POLISH_SOUND_SET, 'The skin\'s sound set'),
  t('--fx-sound-volume', 'sound', 'volume', 'number', 0.5, 'How loud the skin\'s sounds are', { min: 0, max: 1 }),
]);
export const POLISH_TOKEN_IDS = Object.freeze(POLISH_TOKENS.map((x) => x.id));

/** The skin's overall loudness, as the number every amount is multiplied by. */
export const POLISH_LEVEL_VAR = '--fx-polish-level';
/** The person's level (a number, 1 = as the skin says) and switches (1 on, 0 off): `polishRoot` sets them on the root. */
export const POLISH_PERSON_VARS = Object.freeze({ level: '--fx-polish-person', motion: '--fx-polish-motion-on', glow: '--fx-polish-glow-on', sounds: '--fx-polish-sound-on' });
/** The app's turn of each whole group (a number, 1 = as it is): `polishScope` sets them on the app's root. */
export const POLISH_APP_VARS = Object.freeze({ motion: '--fx-polish-app-motion', depth: '--fx-polish-app-depth', glow: '--fx-polish-app-glow', loading: '--fx-polish-app-loading', sound: '--fx-polish-app-sound' });
/** The one amount of each group: what a piece multiplies its effect by. */
export const POLISH_AMOUNT_VARS = Object.freeze({ motion: '--fx-motion-amount', depth: '--fx-depth-amount', glow: '--fx-glow-amount', loading: '--fx-skeleton-amount', sound: '--fx-sound-amount' });

const times = (...names) => `calc(${names.map((n) => `var(${n})`).join(' * ')})`;
/** How each amount is worked out: skin × app × person, and the switch of the group where it has one. */
export const POLISH_AMOUNTS = Object.freeze({
  '--fx-motion-amount': times('--fx-polish-level', '--fx-polish-app-motion', '--fx-polish-person', '--fx-polish-motion-on'),
  '--fx-depth-amount': times('--fx-polish-level', '--fx-polish-app-depth', '--fx-polish-person'),
  '--fx-glow-amount': times('--fx-polish-level', '--fx-polish-app-glow', '--fx-polish-person', '--fx-polish-glow-on'),
  '--fx-skeleton-amount': times('--fx-polish-level', '--fx-polish-app-loading', '--fx-polish-person'),
  '--fx-sound-amount': `min(1, ${times('--fx-sound-volume', '--fx-polish-level', '--fx-polish-app-sound', '--fx-polish-person', '--fx-polish-sound-on')})`,
});

/** Every variable the library puts on a page: the tokens, the loudness, the person's, the app's and the amounts. */
export const POLISH_VARS = Object.freeze([...POLISH_TOKEN_IDS, POLISH_LEVEL_VAR, ...Object.values(POLISH_PERSON_VARS), ...Object.values(POLISH_APP_VARS), ...Object.keys(POLISH_AMOUNTS)]);

/**
 * The root attributes the pieces obey (`polishRoot`), and the ones an app's root carries (`polishScope`):
 *
 *   data-fx-polish-level   calm | soft | middle | lively | loud      the person's level
 *   data-fx-polish-motion  on | off                                   off = nothing moves
 *   data-fx-polish-glow    on | off                                   off = nothing glows
 *   data-fx-polish-sounds  on | off                                   off = nothing plays
 *   data-fx-polish-off | -down | -up   the names of the pieces the app turned, separated by spaces
 */
export const POLISH_ATTRS = Object.freeze({ level: 'data-fx-polish-level', motion: 'data-fx-polish-motion', glow: 'data-fx-polish-glow', sounds: 'data-fx-polish-sounds' });
export const POLISH_TURN_ATTRS = Object.freeze({ off: 'data-fx-polish-off', down: 'data-fx-polish-down', up: 'data-fx-polish-up' });

/* ================================================================== 1. the skin's value, or the middle */

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const WORD = /^[a-z][a-z0-9-]{0,31}$/;
const round = (n) => String(Math.round(n * 10000) / 10000);
const inRange = (tok, v) => typeof v === 'number' && Number.isFinite(v) && v >= tok.min && v <= tok.max;

/** Whether a value is one a skin may give this token. */
export function polishValueOk(tok, v) {
  switch (tok.kind) {
    case 'choice': return typeof v === 'string' && Object.hasOwn(POLISH_CHOICES[tok.choices], v);
    case 'word': return typeof v === 'string' && WORD.test(v);
    default: return inRange(tok, v);
  }
}

/** A token's value as CSS. */
export function polishCss(tok, v) {
  switch (tok.kind) {
    case 'ms': return `${round(v)}ms`;
    case 'space': return `calc(var(--fx-space) * ${round(v)})`;
    case 'deg': return `${round(v)}deg`;
    case 'spring': return `cubic-bezier(.34, ${round(1 + 1.12 * v)}, .64, 1)`;
    case 'choice': return POLISH_CHOICES[tok.choices][v];
    case 'word': return `"${v}"`;
    default: return round(v);
  }
}

const polishOf = (skin) => (isObj(skin?.data?.polish) ? skin.data.polish : isObj(skin?.polish) ? skin.polish : {});
const levelOf = (v) => POLISH_LEVELS.find((l) => l.id === v) ?? null;

/** The level a number from 0 (calm) to 1 (loud) is nearest to. */
export function levelAt(n) {
  const x = Math.min(1, Math.max(0, Number(n)));
  return POLISH_LEVELS[Math.round((Number.isFinite(x) ? x : 0.5) * (POLISH_LEVELS.length - 1))];
}

/**
 * What a skin's pieces are set to on one side: every token's value (the skin's where it gives a good one, else the
 * middle), where each came from, and the skin's loudness.
 */
export function polishValues(skin, scheme = 'dark') {
  const side = scheme === 'light' ? 'light' : 'dark';
  const p = polishOf(skin);
  const values = {};
  const from = {};
  for (const tok of POLISH_TOKENS) {
    const own = isObj(p[side]) && isObj(p[side][tok.group]) ? p[side][tok.group][tok.key] : undefined;
    const shared = isObj(p[tok.group]) ? p[tok.group][tok.key] : undefined;
    const v = polishValueOk(tok, own) ? own : polishValueOk(tok, shared) ? shared : undefined;
    values[tok.id] = v === undefined ? tok.middle[side] : v;
    from[tok.id] = v === undefined ? 'middle' : 'skin';
  }
  const level = levelOf(p.level) ?? levelOf(POLISH_MIDDLE);
  return { scheme: side, level: level.id, k: level.k, values, from };
}

/**
 * A skin's polish as the variables of one side: every token, the skin's loudness, the person's and the app's numbers
 * at "as it is", and the amounts. They join the look's compiled variables (amberx-look.ts), so every app and plugin
 * has them with nothing to add.
 */
export function polishVars(skin, scheme = 'dark') {
  const { values, k } = polishValues(skin, scheme);
  const vars = {};
  for (const tok of POLISH_TOKENS) vars[tok.id] = polishCss(tok, values[tok.id]);
  vars[POLISH_LEVEL_VAR] = round(k);
  for (const v of Object.values(POLISH_PERSON_VARS)) vars[v] = '1';
  for (const v of Object.values(POLISH_APP_VARS)) vars[v] = '1';
  Object.assign(vars, POLISH_AMOUNTS);
  return vars;
}

/**
 * A skin's polish put on: the variables both sides share (`base`) and the ones that differ by side (`light`, `dark`),
 * the way a look is compiled.
 */
export function polishSkin(skin) {
  const light = polishVars(skin, 'light');
  const dark = polishVars(skin, 'dark');
  const base = {};
  const l = {};
  const d = {};
  for (const k of Object.keys(dark)) if (light[k] === dark[k]) base[k] = dark[k]; else { l[k] = light[k]; d[k] = dark[k]; }
  const at = polishValues(skin, 'dark');
  return { $axf: POLISH_FRAME, level: at.level, base, light: l, dark: d };
}

/** What is wrong with a skin's `polish` (empty = sound): a group or field the contract does not have, a value off its list or range. */
export function polishProblems(skin) {
  const p = skin?.data?.polish ?? skin?.polish;
  if (p === undefined) return [];
  if (!isObj(p)) return ['polish is an object: { level, motion, depth, glow, loading, sound, light, dark }'];
  const out = [];
  if (p.level !== undefined && !levelOf(p.level)) out.push(`polish.level is one of ${POLISH_LEVEL_IDS.join(', ')}`);
  const group = (at, g, name) => {
    if (!isObj(g)) { out.push(`${at} is an object of the ${name} values`); return; }
    for (const [key, v] of Object.entries(g)) {
      const tok = POLISH_TOKENS.find((x) => x.group === name && x.key === key);
      if (!tok) out.push(`${at}.${key} is not a polish value (${POLISH_TOKENS.filter((x) => x.group === name).map((x) => x.key).join(', ')})`);
      else if (!polishValueOk(tok, v)) out.push(`${at}.${key} ${tok.kind === 'choice' ? `is one of ${Object.keys(POLISH_CHOICES[tok.choices]).join(', ')}` : tok.kind === 'word' ? 'is a name in lower case letters, digits and dashes' : `is a number from ${tok.min} to ${tok.max}`}`);
    }
  };
  const block = (at, b, sidesToo) => {
    for (const [k, v] of Object.entries(b)) {
      if (k === 'level' && sidesToo) continue;
      if (POLISH_GROUPS.includes(k)) group(`${at}.${k}`, v, k);
      else if (sidesToo && (k === 'light' || k === 'dark')) { if (isObj(v)) block(`${at}.${k}`, v, false); else out.push(`${at}.${k} is an object of groups`); }
      else out.push(`${at}.${k} is not a polish group (${POLISH_GROUPS.join(', ')})`);
    }
  };
  block('polish', p, true);
  return out;
}

/* ================================================================== 2. the app's manifest: up or down */

/** The key of an app manifest that turns pieces up or down. */
export const POLISH_MANIFEST_KEY = 'polish';
/** The name of a piece: its group, a dot, its own name (`motion.window-open`). */
export const POLISH_PIECE_NAME = /^(motion|depth|glow|loading|sound)\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const pieceGroup = (name) => (POLISH_PIECE_NAME.test(String(name)) ? String(name).split('.')[0] : null);

/**
 * What is wrong with a manifest's `polish` (empty = sound). It is a list of turns and nothing else:
 * `{ "motion": "down", "glow.new": "off", "sound.done": "up" }`. A key is a group or the name of a piece; a value is
 * off, down, normal or up. Anything else (a time, a curve, keyframes, a colour, a sound file) is a piece of its own,
 * which an app never writes. With `pieces` (the names that are registered) a piece nobody registered is refused too.
 */
export function manifestPolishProblems(raw, pieces = null) {
  if (raw === undefined) return [];
  if (!isObj(raw)) return ['polish is a list of pieces turned up or down: { "motion": "down", "glow.new": "off" }'];
  const out = [];
  for (const [key, v] of Object.entries(raw)) {
    const known = POLISH_GROUPS.includes(key) || POLISH_PIECE_NAME.test(key);
    if (!known) out.push(`polish.${key} is not a group (${POLISH_GROUPS.join(', ')}) or the name of a piece (group.name)`);
    else if (pieces && !POLISH_GROUPS.includes(key) && !pieces.includes(key)) out.push(`polish.${key} is not a piece the polish library has; an app turns a piece up or down, it never writes its own`);
    if (typeof v !== 'string' || !Object.hasOwn(POLISH_TURNS, v)) out.push(`polish.${key} is ${POLISH_TURN_IDS.join(', ')}; an app turns a piece up or down, it never writes its own`);
  }
  return out;
}

/**
 * An app's turns, read from its manifest (or from the `polish` block itself): the number of each whole group and of
 * each named piece. Whatever is not a sound turn is left out, so a manifest can never bring a piece of its own;
 * with `pieces` a name nobody registered is left out too.
 */
export function manifestPolish(manifest, pieces = null) {
  const raw = isObj(manifest) && isObj(manifest[POLISH_MANIFEST_KEY]) ? manifest[POLISH_MANIFEST_KEY] : isObj(manifest) && !('$axf' in manifest) ? manifest : {};
  const groups = Object.fromEntries(POLISH_GROUPS.map((g) => [g, 1]));
  const named = {};
  for (const [key, v] of Object.entries(raw)) {
    if (typeof v !== 'string' || !Object.hasOwn(POLISH_TURNS, v)) continue;
    if (POLISH_GROUPS.includes(key)) groups[key] = POLISH_TURNS[v];
    else if (POLISH_PIECE_NAME.test(key) && (!pieces || pieces.includes(key))) named[key] = v;
  }
  return { groups, pieces: named };
}

/** How much of one piece an app shows: its group's turn times its own (1 = as the skin says, 0 = off). */
export function pieceTurn(turns, name) {
  const g = pieceGroup(name);
  if (!g) return 1;
  const own = turns?.pieces?.[name];
  return (turns?.groups?.[g] ?? 1) * (own === undefined ? 1 : POLISH_TURNS[own]);
}

/**
 * What goes on an app's root for its turns: the group numbers and the amounts worked out again with them (a variable
 * is worked out where it is set, so the amounts are set again here), and the names of the pieces it turned off, down
 * or up as attributes the pieces obey. An app that turns nothing gets nothing.
 */
export function polishScope(manifest, pieces = null) {
  const turns = manifestPolish(manifest, pieces);
  const vars = {};
  const attrs = {};
  let any = false;
  for (const g of POLISH_GROUPS) if (turns.groups[g] !== 1) { vars[POLISH_APP_VARS[g]] = round(turns.groups[g]); any = true; }
  if (any) Object.assign(vars, POLISH_AMOUNTS);
  for (const how of ['off', 'down', 'up']) {
    const names = Object.keys(turns.pieces).filter((n) => turns.pieces[n] === how).sort();
    if (names.length) attrs[POLISH_TURN_ATTRS[how]] = names.join(' ');
  }
  return { turns, vars, attrs };
}

/* ================================================================== 3. the person's level and switches */

/**
 * The person's own: a level from calm to loud (its name, or a number from 0 = calm to 1 = loud) and three switches.
 * What is left out is the middle and on. Returns what goes on the document root: the attributes the pieces obey and
 * the variables the amounts are worked out from.
 */
export function polishRoot(o = {}) {
  const level = typeof o.level === 'number' ? levelAt(o.level) : levelOf(o.level) ?? levelOf(POLISH_MIDDLE);
  const on = (v) => v !== false && v !== 'off';
  const motion = on(o.motion);
  const glow = on(o.glow);
  const sounds = on(o.sounds);
  return {
    level: level.id, motion, glow, sounds,
    attrs: { [POLISH_ATTRS.level]: level.id, [POLISH_ATTRS.motion]: motion ? 'on' : 'off', [POLISH_ATTRS.glow]: glow ? 'on' : 'off', [POLISH_ATTRS.sounds]: sounds ? 'on' : 'off' },
    vars: { [POLISH_PERSON_VARS.level]: round(level.k), [POLISH_PERSON_VARS.motion]: motion ? '1' : '0', [POLISH_PERSON_VARS.glow]: glow ? '1' : '0', [POLISH_PERSON_VARS.sounds]: sounds ? '1' : '0' },
  };
}

/**
 * The whole order in numbers, for one piece: the skin's loudness, then the app's turn, then the person's level and
 * switch. What a port without CSS (or a sound, which has no stylesheet) multiplies a piece's effect by.
 */
export function pieceAmount(name, { skin = null, manifest = null, person = {}, pieces = null } = {}) {
  const g = pieceGroup(name);
  if (!g) return 0;
  const root = polishRoot(person);
  const sw = g === 'motion' ? root.motion : g === 'glow' ? root.glow : g === 'sound' ? root.sounds : true;
  if (!sw) return 0;
  const k = polishValues(skin).k * pieceTurn(manifestPolish(manifest ?? {}, pieces), name) * levelOf(root.level).k;
  return Math.round(k * 10000) / 10000;
}
