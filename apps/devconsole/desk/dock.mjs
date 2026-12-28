/* ------------------------------------------------------------------ the dock: pinned and open apps */

/** The dock's buttons as they start, where the shell sends no dock settings. */
const DOCK_START = [{ id: 'desktop', on: true }, { id: 'edit', on: true }, { id: 'skins', on: true }, { id: 'settings', on: true }];

/**
 * The dock (desktop-dock@1): the desktop's own buttons that are on, in their order, at the end the person picked, and
 * the pinned and open apps. How big, how far apart, whether it hides and how much it moves is drawn from
 * `view.dock.prefs` (stamped on its row as data attributes; desktop.css sizes it from the look's tokens). An app open
 * in more than one window has one icon with the count; a press on it lists them. A hold or a right-click on the dock
 * opens its menu; on one app's icon, that app's menu.
 */
/** Whether an app's window is only carrying a settings page that came up by itself (settings-page@1 `alone`). */
const carriesPage = (view, app) => { const s = view.appSettings?.[app]; return Boolean(s?.open && s.alone); };
/** Such a window that was made for the page has no icon in the dock either: nobody opened that app. */
const madeForPage = (view, app) => carriesPage(view, app) && view.appSettings[app].alone.made === true;

function drawDock(view, commands) {
  const open = commands.get('amberx.open');
  const minimize = commands.get('amberx.window.minimize');
  const home = commands.get('amberx.desktop');
  const prefs = view.dock?.prefs ?? null;
  const dot = () => el('span', 'amberx-dock__dot', { 'aria-hidden': 'true' });
  const sys = {
    desktop: () => rowButton(home, {}, 'amberx-dock__item', { title: 'Show the desktop', label: 'Desktop', pressed: !view.workspace.focused }, art('home', 'system'), dot()),
    // edit mode (amberx-edit@1): one press flips it; on, every piece of an open app's screen can be tapped and changed
    edit: () => { const t = view.edit?.toggle; return t ? rowButton(commands.get(t.command), t.args, 'amberx-dock__item', { address: t.address, title: t.hint ?? t.label, label: t.on ? 'Edit mode is on: leave it' : 'Edit mode', pressed: t.on }, art('grid', 'system'), dot()) : null; },
    // the skin preview (amberx-skin-preview@1): one press opens it on the desktop, another closes it
    skins: () => { const t = view.skins?.toggle; return t ? rowButton(commands.get(t.command), t.args, 'amberx-dock__item', { address: t.address, title: t.hint ?? t.label, label: t.on ? 'The skin preview is open: close it' : 'Skins', pressed: t.on }, art('star', 'system'), dot()) : null; },
    // the Settings place (settings-page@1): one press lists every app and plugin with the way to its settings page
    settings: () => { const t = view.settingsPlace?.toggle; return t ? rowButton(commands.get(t.command), t.args, 'amberx-dock__item', { address: t.address, title: t.hint ?? t.label, label: t.on ? 'The list of settings pages is open: close it' : 'Settings', pressed: t.on }, art('settings', 'system'), dot()) : null; },
  };
  const group = el('div', 'amberx-dock__group', { role: 'group', 'aria-label': 'Desktop' });
  for (const b of prefs?.buttons ?? DOCK_START) {
    if (!b.on || !sys[b.id]) continue;
    const node = sys[b.id]();
    if (node) { node.setAttribute('data-amberx-dock-button', b.id); group.append(node); }
  }
  // the apps are the part of the dock that scrolls sideways when they do not all fit: the dock never wraps, and the
  // desktop's buttons stay where they are
  const apps = el('div', 'amberx-dock__group amberx-dock__apps', { role: 'group', 'aria-label': 'Pinned and open apps' });
  const dockApps = view.workspace.dock.filter((item) => !madeForPage(view, item.id));
  for (const item of dockApps) {
    const count = item.windows?.length ?? (item.open ? 1 : 0);
    const state = item.focused ? 'on top' : item.minimized ? 'minimized' : item.open ? 'open' : 'pinned';
    const marks = `${item.open ? ' is-open' : ''}${item.focused ? ' is-top' : ''}${item.minimized ? ' is-minimized' : ''}${count > 1 ? ' is-many' : ''}`;
    const said = count > 1 ? `${item.label} (${count} windows, ${state})` : `${item.label} (${state})`;
    // the count of its windows sits on its icon, as a badge of its own (never a colour alone: the label says it too)
    // axf-asset: badge:amberx.dock-count
    const badge = count > 1 ? [el('span', 'fx-badge amberx-dock__count', { 'aria-hidden': 'true', 'data-axf-asset': 'badge:amberx.dock-count' }, String(count))] : [];
    let node;
    if (count > 1) {
      // more than one window: a press lists them (and New window, where it can be); the one picked comes to the top
      node = el('button', `amberx-dock__item${marks}`, { type: 'button', 'data-fx-row': '', 'data-axf-target': item.address, 'aria-label': said, 'aria-haspopup': 'menu', 'aria-expanded': String(ctxMenu?.owner === `dock-list:${item.id}`), title: `${count} windows of ${item.label}: pick one` },
        el('span', 'amberx-dock__art', {}, art(item.icon, toneOf(item.id)), ...badge), dot());
      node.addEventListener('click', (e) => { e.stopPropagation(); openDockList(item, node, commands); });
    } else {
      // the app on top goes away on a second press, like any dock; every other press opens it or brings it back
      node = rowButton(item.focused ? minimize : open, { app: item.id }, `amberx-dock__item${marks}`,
        { address: item.address, label: said, title: item.focused ? `Minimize ${item.label}` : `Open ${item.label}`, pressed: item.focused }, el('span', 'amberx-dock__art', {}, art(item.icon, toneOf(item.id))), dot());
    }
    node.setAttribute('data-amberx-dock-app', item.id);
    apps.append(node);
  }
  const sep = el('span', 'amberx-dock__sep', { role: 'separator', 'aria-orientation': 'vertical' });
  // more apps than fit: the row's cut edge fades and a count on its corner says how many more there are that way
  // (the dock's count badge again: one look for every count on the dock)
  // axf-asset: badge:amberx.dock-count
  const moreAt = (side) => el('span', 'fx-badge amberx-dock__count amberx-dock__more-count', { 'aria-hidden': 'true', 'data-axf-asset': 'badge:amberx.dock-count', 'data-amberx-more-at': side });
  const more = el('div', 'amberx-dock__more', {}, apps, moreAt('start'), moreAt('end'));
  watchDockMore(more, apps);
  const parts2 = [...(group.childElementCount ? [group] : []), ...(group.childElementCount && dockApps.length ? [sep] : []), ...(dockApps.length ? [more] : [])];
  return prefs?.side === 'end' ? parts2.reverse() : parts2;
}

/** How far the dock's apps were scrolled: every draw makes the dock again, and it comes back where it was. */
let dockScrolled = 0;
let dockMoreWatch = null;
/**
 * Says on the dock's row of apps whether there are more than fit, and on which side (`data-amberx-more`: start, end or
 * both; dock.css fades that edge), and how many (the count on that corner). Kept right as the row is scrolled and as
 * its room changes (the screen turned, an app opened).
 */
function watchDockMore(more, apps) {
  const say = () => {
    const a = apps.getBoundingClientRect();
    if (!a.width) return;
    let left = 0;
    let right = 0;
    for (const it of apps.children) { const r = it.getBoundingClientRect(); if (r.left < a.left - 1) left += 1; else if (r.right > a.right + 1) right += 1; }
    const rtl = getComputedStyle(apps).direction === 'rtl';
    const [start, end] = rtl ? [right, left] : [left, right];
    const sides = [start ? 'start' : '', end ? 'end' : ''].filter(Boolean).join(' ');
    if (sides) more.setAttribute('data-amberx-more', sides); else more.removeAttribute('data-amberx-more');
    for (const badge of more.querySelectorAll('[data-amberx-more-at]')) { const n = badge.getAttribute('data-amberx-more-at') === 'start' ? start : end; const said = n ? `+${n}` : ''; if (badge.textContent !== said) badge.textContent = said; }
  };
  apps.addEventListener('scroll', () => { dockScrolled = apps.scrollLeft; say(); }, { passive: true });
  dockMoreWatch?.disconnect();
  if (typeof ResizeObserver !== 'function') return;
  dockMoreWatch = new ResizeObserver(() => { if (dockScrolled && apps.scrollLeft !== dockScrolled) apps.scrollLeft = dockScrolled; say(); });
  dockMoreWatch.observe(apps);
}

/** The list a press on an app with more than one window shows, hanging from its icon: each window, then New window. */
function openDockList(item, node, commands) {
  const owner = `dock-list:${item.id}`;
  if (ctxMenu?.owner === owner) { ctxMenu = null; paint(); return; }
  const r = node.getBoundingClientRect();
  const items = (item.windows ?? []).map((w) => ({ id: `window-${w.key.replace(/[^A-Za-z0-9]+/g, '-')}`, label: w.label, hint: w.minimized ? 'Put away: bring it back' : w.focused ? 'On top now' : 'Bring it to the top', command: 'amberx.window.show', args: { window: w.key }, on: w.focused }));
  const more = (shown?.dock?.items?.[item.id]?.items ?? []).filter((x) => x.id === 'new');
  openCtx({ preventDefault() {}, stopPropagation() {} }, `${item.label} windows`, `${item.address}/menu:windows`, [...items, ...(more.length ? [{ id: 'sep-new', separator: true }, ...more] : [])], commands, { x: r.left, y: r.top, back: item.address, owner, above: true });
}

