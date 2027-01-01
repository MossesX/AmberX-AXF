/* ---- the tab's name and picture (desktop-tabname@1): what is in front, the app's icon, Desktop, Sandbox first ---- */

/**
 * The browser tab says what is in front: "Build Studio: Polish library", "X Gallery", "Rules: My rules", or Desktop
 * when no window is open; the sandbox's tabs start with Sandbox. The tab's picture is the app's icon (its glyph on
 * its tone). The rules are the framework's (`framework/core/desktop-tabname.ts`); this part follows them rule for rule
 * and its test runs both on the same cases.
 *
 * Two ways in: `setFront({ app, name, open, icon })` / `setFront(null)`, which the desktop calls when a window or a
 * screen is switched (this module's own name: the parts share one module), and what the page shows, followed as it is
 * drawn (the window on top, the nav entry marked current, a screen's `data-axf-open`). Each tab is a page of its own
 * and keeps its own name; nothing is stored.
 */
const TAB_NAMES = Object.freeze({ desktop: 'Desktop', sandbox: 'Sandbox', openSep: ': ', sandboxSep: ' – ', max: 120, glyph: 'grid', desktopGlyph: 'home' });
const tabSandbox = /^sandbox\./i.test(String(location.hostname ?? ''));

const tabClean = (text) => String(text ?? '').replace(/\s+/g, ' ').replace(/ · /g, TAB_NAMES.sandboxSep).trim();
const tabClip = (text) => (text.length > TAB_NAMES.max ? `${text.slice(0, TAB_NAMES.max - 1).trimEnd()}…` : text);

/** What the tab says and shows for what is in front (`null` = the Desktop). */
function tabNameOf(front) {
  const name = tabClean(front?.name);
  const app = tabClean(front?.app);
  let open = tabClean(front?.open);
  if (open && name && open.toLowerCase() === name.toLowerCase()) open = '';
  const showing = name || app;
  const what = !showing ? TAB_NAMES.desktop : open ? `${showing}${TAB_NAMES.openSep}${open}` : showing;
  const title = tabClip(tabSandbox ? `${TAB_NAMES.sandbox}${TAB_NAMES.sandboxSep}${what}` : what);
  const picture = showing ? { glyph: tabClean(front?.icon) || TAB_NAMES.glyph, tone: toneOf(app || showing) } : { glyph: TAB_NAMES.desktopGlyph, tone: 'system' };
  return { title, picture, front: Boolean(showing) };
}

const tabKey = (f) => (f ? [f.app, f.name, f.open, f.icon].map(tabClean).join('\u0000') : '');
const tabSameApp = (a, b) => tabClean(a.app || a.name) === tabClean(b.app || b.name);
let tabSaid = null;
let tabSaw = null;
let tabShown = null;
let tabFront = null;

/** Put a name and a picture on the tab, at once; nothing when it already says that (a picture not drawable yet is tried again). */
function showTabName(front) {
  tabFront = front;
  const next = tabNameOf(front);
  const href = tabPicture(next.picture);
  const key = `${next.title}\u0000${href}`;
  if (key === tabShown) return;
  tabShown = key;
  if (document.title !== next.title) document.title = next.title;
  if (!href) return;
  let link = document.getElementById('amberx-tab-icon');
  if (!link) {
    link = document.createElement('link');
    link.id = 'amberx-tab-icon';
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    document.head.append(link);
  }
  link.setAttribute('href', href);
}

/** The desktop says what is in front: `{ app, name, open, icon }`, or `null` when no window is open. */
function setFront(front) {
  tabSaid = front ? { app: front.app, name: front.name, open: front.open, icon: front.icon } : null;
  showTabName(tabSaid);
}

/** What the page shows changed: it is in front now. The desktop's own words stay while it is the same app. */
function sawFront(front) {
  if (tabKey(front) === tabKey(tabSaw)) return;
  tabSaw = front;
  if (tabSaid && (!tabSaw || !tabSameApp(tabSaid, tabSaw))) tabSaid = null;
  const said = tabSaid ? Object.fromEntries(Object.entries(tabSaid).filter(([, v]) => tabClean(v))) : null;
  showTabName(tabSaw && said ? { ...tabSaw, ...said } : tabSaw);
}

/**
 * The tab's picture: the glyph of the skin's icon pack on the app's tone, as a small image. Its two colours are the
 * look's, read from a tile of that tone (one on screen: the title bar of the window on top, the dock's Desktop
 * button; else one made for the reading): nothing is decided here.
 */
function tabPicture({ glyph, tone }) {
  const g = icons?.glyphs?.[glyph] ?? icons?.glyphs?.[DEFAULT_ICON];
  if (!g || typeof g.d !== 'string') return '';
  // (with no tile of that tone on screen, one is made for the reading and taken away again: the stylesheet says its
  // colours, the script names no token)
  const onScreen = document.querySelector(`.amberx-art[data-tone="${tone}"]`);
  const tile = onScreen ?? document.body.appendChild(el('span', 'amberx-art', { 'data-tone': tone, 'aria-hidden': 'true', hidden: '' }));
  const look = getComputedStyle(tile);
  const fill = look.backgroundColor;
  const ink = look.color;
  if (!onScreen) tile.remove();
  if (!fill || !ink) return '';
  // the glyph takes the same share of its tile as on the desktop (`.amberx-art > .fx-icon`), the tile's corners rounded like a tile's
  const grid = Number(icons.grid) || 24;
  const size = grid / 0.52;
  const at = (size - grid) / 2;
  const paint = g.fill
    ? `fill="${ink}"`
    : `fill="none" stroke="${ink}" stroke-width="${Number(icons.stroke) || 2}" stroke-linecap="${['round', 'square', 'butt'].includes(icons.linecap) ? icons.linecap : 'round'}" stroke-linejoin="round"`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${size * 0.22}" fill="${fill}"/><path transform="translate(${at} ${at})" d="${g.d.replace(/"/g, '')}" ${paint}/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** What the page shows in front: the window on top (its app, name, the screen marked current), or nothing. */
function frontOnPage() {
  const win = document.querySelector('#amberx-windows .fx-window.is-focused');
  if (!win) return null;
  const app = win.getAttribute('data-axf-window') ?? '';
  const name = win.getAttribute('aria-label') ?? '';
  // a screen may say what is open in it (a plan, a photo, a file); else the nav entry marked current, unless it is the first (the app's home)
  const marked = win.querySelector('[data-axf-open]')?.getAttribute('data-axf-open') ?? '';
  const entries = [...win.querySelectorAll('nav.fx-nav button:not([aria-expanded])')];
  const current = win.querySelector('nav.fx-nav [aria-current="page"]');
  const screen = marked || (current && entries.indexOf(current) > 0 ? current.getAttribute('title') || current.textContent : '');
  const icon = onDesktop.apps.get(app)?.icon ?? shown?.desktop?.tiles?.find?.((t) => t.id === app)?.icon ?? '';
  return { app, name, open: screen, icon };
}

// follow the page as it is drawn: a window switch or a screen switch shows on the tab at once
let tabLooking = false;
const tabLook = () => {
  if (tabLooking) return;
  tabLooking = true;
  queueMicrotask(() => {
    tabLooking = false;
    const front = frontOnPage();
    if (tabKey(front) === tabKey(tabSaw)) showTabName(tabFront); // same front: only a picture the look could not draw before
    else sawFront(front);
  });
};
const tabWatch = { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-label', 'aria-current', 'data-axf-open'] };
for (const id of ['amberx-windows', 'amberx-dock']) { const node = $(id); if (node) new MutationObserver(tabLook).observe(node, tabWatch); }
// light or dark, or another look: the picture takes the new colours
dark.addEventListener('change', () => { tabShown = null; showTabName(tabFront); });
showTabName(null);
