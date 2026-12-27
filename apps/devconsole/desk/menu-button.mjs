// a way in for the keyboard and screen readers: the first stop of the page, shown while it has the focus
const deskMenuButton = $('amberx-deskmenu');
deskMenuButton?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (ctxMenu?.owner === shown?.desktopMenu?.address) { ctxMenu = null; paint(); return; }
  const r = deskMenuButton.getBoundingClientRect();
  if (!openDeskMenu(e, r.left, r.bottom, DESK_MENU_BUTTON)) toast('The desktop menu is not ready yet. Try again in a moment.', 'warning');
});
// the tap a hold-down lifts into opened the menu; it is not also a press on what is under the finger
document.addEventListener('click', (e) => { if (Date.now() < swallowUntil) { swallowUntil = 0; e.preventDefault(); e.stopPropagation(); } }, true);

