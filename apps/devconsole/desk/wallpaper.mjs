/* ------------------------------------------------------------------ the wallpaper (desktop-look@1) */

/** The wallpapers as the shell last said them, so a switch of the device to dark shows the dark one with no new draw. */
let walls = null;
/**
 * Stamp one wallpaper on an element: what kind it is and which of the look's colours, as data attributes desktop.css
 * paints from the look's tokens; a picture is an image behind the rest, from its link on axHub.
 */
function stampWall(node, wall) {
  const w = wall ?? { kind: 'look' };
  node.setAttribute('data-amberx-wall', w.kind === 'picture' && !w.url ? 'look' : w.kind);
  for (const k of ['color', 'gradient', 'fit', 'dim']) {
    if (w[k] && w.kind !== 'look') node.setAttribute(`data-amberx-wall-${k}`, String(w[k])); else node.removeAttribute(`data-amberx-wall-${k}`);
  }
  // a picture is an image of its own behind everything (the stylesheet fits it); its link changes only when it runs out
  let pic = [...node.children].find((c) => c.classList.contains('amberx-wallpic')) ?? null;
  if (w.kind === 'picture' && w.url) {
    if (!pic) { pic = el('img', 'amberx-wallpic', { alt: '', 'aria-hidden': 'true', decoding: 'async', draggable: 'false' }); node.prepend(pic); }
    if (pic.getAttribute('src') !== w.url) pic.setAttribute('src', w.url);
  } else pic?.remove();
}
/** The side the desktop wears now: light or dark (the look's pick, else the device). */
const sideNow = () => (root.getAttribute('data-fx-scheme') === 'dark' ? 'dark' : 'light');
function applyWall() {
  const desk = $('root');
  if (desk) stampWall(desk, walls?.[sideNow()] ?? null);
}
dark.addEventListener('change', applyWall);

/** The wallpaper's preview in Desktop settings: the side worn now, with a sample icon on it, as the desktop will show it. */
function drawWallPreview(item) {
  const side = sideNow();
  const box = el('div', 'amberx-wallpreview', { role: 'img', 'aria-label': `The wallpaper for ${side}, with an icon on it`, 'data-axf-target': item.address },
    el('span', 'amberx-tile', { 'data-fx-row': '', 'aria-hidden': 'true' }, art('grid', 'info'), words('An app', 'amberx-tile__label')));
  stampWall(box, walls?.[side] ?? null);
  return el('div', 'fx-field', {},
    el('span', 'fx-field__label', {}, `${item.label}: ${side === 'dark' ? 'dark' : 'light'}, as it shows now`),
    box,
    el('p', 'fx-field__hint', {}, item.hint));
}

