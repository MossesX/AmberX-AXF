/* ------------------------------------------------------------------ skin cards: a page's `skins` block (page@1, amberx-skin-library@1) */

/**
 * The stylesheet the cards' pictures wear: the host's `/skins.css`, every skin in the person's list on each side,
 * scoped to its card. Loaded once a page shows cards, and again only when its key changes (a copy was changed).
 */
function ensureSkinSheet(sheet) {
  const href = viaPass(sheet);
  let link = $('amberx-skin-cards');
  if (!link) { link = el('link', '', { rel: 'stylesheet', id: 'amberx-skin-cards', href }); document.head.append(link); return; }
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}

/** The side a picture is drawn in: the one asked, or the device's when it follows the device. */
const skinSideNow = (side) => (side === 'light' || side === 'dark' ? side : window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

/**
 * A small picture of a desktop in one skin, drawn from that skin's own tokens: its wallpaper, three icons, a window
 * with its title bar and window buttons, a few lines and a button in it, and the dock. It is a picture: nothing in it
 * can be pressed or reached by the keyboard.
 */
function skinPicture(id, side) {
  const dot = () => el('span', 'amberx-skinpic__dot', {});
  const line = (size) => el('span', `amberx-skinpic__line${size ? ` amberx-skinpic__line--${size}` : ''}`, {});
  return el('div', 'amberx-skinpic', { 'data-axf-skin-card': id, 'data-axf-skin-side': side, 'aria-hidden': 'true' },
    el('div', 'amberx-skinpic__icons', {}, el('span', 'amberx-skinpic__icon', {}), el('span', 'amberx-skinpic__icon', {}), el('span', 'amberx-skinpic__icon', {})),
    el('div', 'amberx-skinpic__win', {},
      el('div', 'amberx-skinpic__bar', {}, dot(), dot(), dot(), line('title')),
      el('div', 'amberx-skinpic__body', {}, line('head'), line(), line('short'), el('div', 'amberx-skinpic__row', {}, el('span', 'amberx-skinpic__btn', {}), el('span', 'amberx-skinpic__btn amberx-skinpic__btn--plain', {})))),
    el('div', 'amberx-skinpic__dock', {}, el('span', 'amberx-skinpic__icon', {}), el('span', 'amberx-skinpic__icon', {}), el('span', 'amberx-skinpic__icon', {}), el('span', 'amberx-skinpic__icon', {})));
}

/**
 * The bigger look of one skin on one side, with the framework's own controls in it so it is exactly what the skin
 * draws: a window with its title bar, a table with its rows (every other one shaded where the skin shades them), a
 * menu, a dialog, fields and icons. A picture too: `inert`, so nothing in it takes a press or the keyboard.
 */
// axf-asset: page:amberx.plugin-page#skin-look
function skinBigPicture(id, side, name) {
  const glyph = (n) => el('span', 'amberx-skinbig__glyph', {}, icon(n));
  const rows = [['Skins in the sandbox', 'Passed', 'success'], ['Edit mode', 'Waiting', 'warning'], ['Selection matrix', 'Failed', 'danger'], ['Phone Connect', 'Queued', '']];
  return el('div', 'amberx-skinbig', { 'data-axf-skin-card': id, 'data-axf-skin-side': side, 'aria-hidden': 'true', inert: '' },
    el('p', 'fx-eyebrow amberx-skinbig__side', {}, side === 'dark' ? 'Dark' : 'Light'),
    el('div', 'amberx-skinbig__desk', {},
      el('div', 'amberx-skinbig__icons', {}, glyph('home'), glyph('layers'), glyph('package'), glyph('settings')),
      el('div', 'amberx-skinpic__win amberx-skinbig__win', {},
        el('div', 'amberx-skinpic__bar', {}, el('span', 'amberx-skinpic__dot', {}), el('span', 'amberx-skinpic__dot', {}), el('span', 'amberx-skinpic__dot', {}), el('span', 'amberx-skinbig__title', {}, name)),
        el('div', 'amberx-skinbig__body fx-stack fx-stack--sm', {},
          el('div', 'fx-row fx-row--wrap', {}, el('span', 'fx-btn fx-btn--primary', {}, 'Save'), el('span', 'fx-btn', {}, 'Cancel'), el('span', 'fx-chip', { 'data-tone': 'accent' }, 'Accent')),
          el('div', 'fx-field', {}, el('span', 'fx-field__label', {}, 'Name'), el('span', 'fx-input amberx-skinbig__input', {}, 'Dev Console')),
          el('div', 'fx-tablewrap', {}, el('table', 'fx-table', {},
            el('thead', '', {}, el('tr', '', {}, el('th', '', {}, 'Build'), el('th', '', {}, 'Status'))),
            el('tbody', '', {}, ...rows.map(([b, s, t]) => el('tr', '', {}, el('td', '', {}, b), el('td', '', {}, el('span', 'fx-chip', { 'data-tone': t || undefined }, s))))))))),
      // axf-asset: page:amberx.plugin-page#skin-menu
      el('div', 'fx-card amberx-skinbig__menu', {}, el('ul', 'fx-menu', {}, el('li', 'fx-menu__item', {}, 'New build'), el('li', 'fx-menu__item', {}, 'Open…'), el('li', 'fx-menu__sep', {}), el('li', 'fx-menu__item', {}, 'Export'))),
      el('div', 'amberx-skinbig__dialog fx-dialog', {},
        el('div', 'fx-dialog__head', {}, el('span', 'fx-heading', {}, 'Delete this build?')),
        el('div', 'fx-dialog__body', {}, el('div', 'fx-row fx-row--end', {}, el('span', 'fx-btn', {}, 'Keep it'), el('span', 'fx-btn fx-btn--danger', {}, 'Delete')))),
      el('div', 'amberx-skinpic__dock amberx-skinbig__dock', {}, glyph('home'), glyph('grid'), glyph('star'), glyph('settings'))));
}

/** One card: the picture (a press on it opens the bigger look), the name, the line, the marks, the presses and the menu. */
function skinCard(c, b, P) {
  const cardAt = `${P.base}/grid:${b.id}/row:${c.id}`;
  const menu = c.menu?.length ? pageMenuItems(c.menu) : null;
  const pic = skinPicture(c.id, skinSideNow(c.side));
  const open = c.action ? pageButton(c.action, P, 'amberx-skincard__open', { address: `${cardAt}/button:open`, children: [pic], label: `${c.name}. ${c.action.label}` }) : pic;
  const more = menu ? el('button', 'fx-iconbtn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': String(ctxMenu?.owner === cardAt), 'aria-label': `More for ${c.name}`, title: 'More', 'data-axf-target': `${cardAt}/button:menu`, 'data-axf-menu-for': cardAt }, '⋯') : null;
  if (more) more.addEventListener('click', (e) => {
    e.stopPropagation();
    if (ctxMenu?.owner === cardAt) { ctxMenu = null; paint(); return; }
    const box = more.getBoundingClientRect();
    openCtx(e, c.name, cardAt, menu, P.commands, { x: box.right, y: box.bottom, back: `${cardAt}/button:menu`, owner: cardAt });
  });
  // axf-asset: page:amberx.plugin-page#skin-card
  const card = el('article', 'fx-card amberx-skincard', { 'aria-label': c.name, 'data-axf-target': cardAt, 'data-axf-skin': c.id, 'data-on': c.on ? '' : undefined },
    open,
    el('div', 'fx-card__body fx-stack fx-stack--sm', {},
      el('div', 'fx-row fx-row--between', {}, el('h4', 'fx-heading amberx-skincard__name', {}, c.name), ...parts(more)),
      ...(c.line ? [el('p', 'fx-text fx-text--sm fx-muted', {}, c.line)] : []),
      ...(c.chips?.length ? [el('div', 'fx-row fx-row--wrap', { role: 'list', 'aria-label': `${c.name}: what it is` }, ...c.chips.map((x) => { const n = pageChip(x); n.setAttribute('role', 'listitem'); return n; }))] : []),
      ...(c.actions?.length ? [el('div', 'fx-row fx-row--wrap', {}, ...c.actions.map((a) => pageButton(a, P, pageButtonClass(a, 'fx-btn fx-btn--sm'), { address: `${cardAt}/button:${a.id}` })))] : [])));
  if (menu) card.addEventListener('contextmenu', (e) => openCtx(e, c.name, cardAt, menu, P.commands, { x: e.clientX, y: e.clientY, back: `${cardAt}/button:${c.action ? 'open' : 'menu'}`, owner: cardAt }));
  return card;
}

/** A page's `skins` block: the cards in their groups, or one skin's bigger look (light and dark side by side). */
function pageSkins(b, P) {
  ensureSkinSheet(b.sheet);
  const at = `${P.base}/grid:${b.id}`;
  const cards = b.groups.flatMap((g) => g.cards);
  if (!cards.length) return b.empty ? pageState(b.empty, P, `${at}/button:empty`) : el('p', 'fx-empty', {}, 'No skins.');
  if (b.size === 'large') {
    const c = cards[0];
    return el('div', 'amberx-skinlook', { 'aria-label': b.label, 'data-axf-target': at, 'data-axf-skin': c.id }, skinBigPicture(c.id, 'light', c.name), skinBigPicture(c.id, 'dark', c.name));
  }
  return el('div', 'fx-stack fx-stack--lg', { 'aria-label': b.label, 'data-axf-target': at, 'data-axf-grid': b.id },
    ...b.groups.filter((g) => g.cards.length).map((g) => el('section', 'fx-stack', { 'aria-label': g.label, 'data-axf-skin-group': g.id },
      el('div', 'fx-row fx-row--between', {}, el('h3', 'fx-heading', {}, g.label), ...(g.hint ? [el('span', 'fx-text fx-text--sm fx-muted', {}, g.hint)] : [])),
      el('div', 'amberx-skingrid', { role: 'list' }, ...g.cards.map((c) => { const n = skinCard(c, b, P); n.setAttribute('role', 'listitem'); return n; })))));
}
