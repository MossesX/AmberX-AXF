/* ------------------------------------------------------------------ the desktop: an icon per app */

function drawIcons(view, commands) {
  const open = commands.get('amberx.open');
  const { tiles, hidden } = view.desktop;
  // an app the host ships that is not installed: one press (or "install <name>") puts it on the desktop
  const install = commands.get('amberx.app.install');
  const offers = view.available ?? [];
  if (!tiles.length && !offers.length) {
    // a user's own desktop (amberx-users@1) says what is theirs and where apps come from, in the host's words
    const said = hidden.length ? 'Every app is hidden from the desktop.' : view.desk?.empty || 'No apps are installed yet. Apps and plugins show up here when they plug into the shell.';
    return [el('div', 'amberx-empty', {}, el('div', 'fx-card', {}, el('div', 'fx-card__body', {}, el('p', 'fx-empty', { role: 'status', 'data-axf-target': 'view:amberx-desktop/part:empty' }, said))))];
  }
  // one even grid: the installed apps, then the ones on offer (each list lays its tiles straight into the grid)
  const apps = el('div', 'amberx-icons__list', { role: 'list', 'aria-label': 'Apps' });
  for (const t of tiles) {
    const tile = rowButton(open, { app: t.id }, 'amberx-tile', { address: t.address, title: `Open ${t.label}`, label: t.label }, art(t.icon, toneOf(t.id)), words(t.label, 'amberx-tile__label'));
    // right-click (or hold down): open it, its settings page, every settings page; a plugin's icon can come off
    const plugin = onDesktop.apps.get(t.id)?.kind === 'plugin';
    tile.addEventListener('contextmenu', (e) => openCtx(e, t.label, t.address, [
      { id: 'open', label: `Open ${t.label}`, command: 'amberx.open', args: { app: t.id } },
      plugin
        ? { id: 'settings', label: `${t.label} settings`, command: 'amberx.settings.show', args: { owner: t.id } }
        : { id: 'settings', label: `${t.label} settings`, command: 'amberx.settings.open', args: { app: t.id } },
      { id: 'all-settings', label: 'All settings', command: 'amberx.settings.all', args: {} },
      ...(plugin ? [{ separator: true }, ...desktopItem(t.id, t.label)] : []),
    ], commands));
    apps.append(el('div', 'amberx-icons__cell', { role: 'listitem' }, tile));
  }
  const offered = el('div', 'amberx-icons__list', { role: 'list', 'aria-label': 'Apps to install' });
  for (const a of offers) {
    offered.append(el('div', 'amberx-icons__cell', { role: 'listitem' },
      rowButton(install, { app: a.id }, 'amberx-tile is-offer', { address: a.address, title: a.description ?? `Install ${a.name}`, label: `Install ${a.name}` }, art('plus', 'offer'), words(a.name, 'amberx-tile__label'))));
  }
  // how big the icons are and whether their names show (desktop-look@1): desktop.css sizes the grid from these
  const looks = view.deskLook?.prefs;
  return [el('div', 'amberx-icons', { 'data-amberx-icons': looks?.icons ?? 'medium', 'data-amberx-names': looks?.names === false ? 'off' : 'on' }, ...(tiles.length ? [apps] : []), ...(offers.length ? [offered] : []))];
}

