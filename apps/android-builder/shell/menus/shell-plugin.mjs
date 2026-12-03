/**
 * The shell's own contributions, registered through the host exactly like a plugin's: its commands (so the
 * palette, the API, the CLI and voice can drive the shell), the top-level application menus plugins attach to
 * (parent: 'file' | 'edit' | 'view' | 'tools' | 'help'), and its entries in the context menu.
 */
import { SECTIONS, KEYS } from '../settings/model.mjs';

/** Top-level application menus. A menu shows once something is registered under it. */
export const APP_MENUS = [
  { id: 'file', title: 'File', order: 10 },
  { id: 'edit', title: 'Edit', order: 20 },
  { id: 'view', title: 'View', order: 30 },
  { id: 'project', title: 'Project', order: 40 },
  { id: 'tools', title: 'Tools', order: 50 },
  { id: 'help', title: 'Help', order: 90 },
];

export function register(host, shell) {
  const action = (id, def) => host.actions.add(id, def);
  const menu = (menuId, item) => host.menus.add(menuId, item);
  const on = (key) => shell.setting(key) !== false;

  action('shell.palette', { title: 'Command palette', category: 'View', icon: 'search', shortcut: 'Mod+Shift+P', voice: ['command palette', 'show commands', 'what can I do'], run: () => shell.openPalette() });
  action('shell.settings', {
    title: 'Settings', category: 'Tools', icon: 'settings', shortcut: 'Mod+,', voice: ['open settings', 'settings'],
    params: { section: { type: 'string', label: 'Section', options: SECTIONS.map((s) => ({ value: s.id, label: s.title })) } },
    run: (params) => shell.openSettings(params?.section),
  });
  action('shell.shortcuts', { title: 'Keyboard shortcuts', category: 'Help', icon: 'keyboard', shortcut: 'Mod+/', voice: ['keyboard shortcuts', 'show shortcuts'], run: () => shell.openSettings('keyboard') });
  action('shell.setting.set', {
    title: 'Change a builder setting', category: 'Tools', icon: 'sliders', voice: ['change setting'],
    params: { key: { type: 'string', label: 'Setting', required: true, options: shell.settingChoices() }, value: { type: 'string', label: 'Value', required: true } },
    run: (params) => shell.setSetting(params?.key, params?.value),
  });
  action('shell.setting.reset', { title: 'Reset builder settings', category: 'Tools', icon: 'undo', danger: true, voice: ['reset settings'], run: () => shell.resetSettings() });
  action('shell.nav.toggle', { title: 'Show or hide the navigation menu', category: 'View', icon: 'menu', shortcut: 'Mod+B', voice: ['toggle navigation', 'hide navigation', 'show navigation'], run: () => shell.setSetting(KEYS.navVisible, !on(KEYS.navVisible)) });
  action('shell.toolbar.toggle', { title: 'Show or hide the toolbar', category: 'View', icon: 'sliders', voice: ['toggle toolbar', 'hide toolbar', 'show toolbar'], run: () => shell.setSetting(KEYS.toolbarVisible, !on(KEYS.toolbarVisible)) });
  action('shell.status.toggle', { title: 'Show or hide the status bar', category: 'View', icon: 'minus', voice: ['toggle status bar'], run: () => shell.setSetting(KEYS.statusVisible, !on(KEYS.statusVisible)) });
  action('shell.theme.toggle', { title: 'Switch between light and dark', category: 'View', icon: 'moon', shortcut: 'Mod+Shift+L', voice: ['dark mode', 'light mode', 'switch theme'], run: () => shell.toggleScheme() });
  action('shell.fullscreen.toggle', { title: 'Full screen', category: 'View', icon: 'maximize', shortcut: 'F11', voice: ['full screen', 'exit full screen'], run: () => shell.toggleFullscreen() });
  action('shell.menu.open', { title: 'Open the application menu', category: 'View', icon: 'menu', shortcut: 'F10', run: () => shell.openAppMenu() });
  action('shell.about', { title: 'About the builder', category: 'Help', icon: 'info', voice: ['about'], run: () => shell.openSettings('about') });

  for (const m of APP_MENUS) menu('app', m);
  menu('app', { id: 'view.palette', parent: 'view', action: 'shell.palette', group: 'find', order: 10 });
  menu('app', { id: 'view.nav', parent: 'view', title: 'Navigation menu', action: 'shell.nav.toggle', group: 'bars', order: 20, checked: () => on(KEYS.navVisible) });
  menu('app', { id: 'view.toolbar', parent: 'view', title: 'Toolbar', action: 'shell.toolbar.toggle', group: 'bars', order: 21, checked: () => on(KEYS.toolbarVisible) });
  menu('app', { id: 'view.status', parent: 'view', title: 'Status bar', action: 'shell.status.toggle', group: 'bars', order: 22, checked: () => on(KEYS.statusVisible) });
  menu('app', { id: 'view.theme', parent: 'view', action: 'shell.theme.toggle', group: 'look', order: 80 });
  menu('app', { id: 'view.fullscreen', parent: 'view', action: 'shell.fullscreen.toggle', group: 'look', order: 81, checked: () => shell.isFullscreen() });
  menu('app', { id: 'tools.settings', parent: 'tools', action: 'shell.settings', group: 'settings', order: 900 });
  menu('app', { id: 'help.shortcuts', parent: 'help', action: 'shell.shortcuts', group: 'help', order: 10 });
  menu('app', { id: 'help.about', parent: 'help', action: 'shell.about', group: 'about', order: 900 });

  menu('context', { id: 'ctx.nav.hide', title: 'Hide navigation menu', icon: 'eye', action: 'shell.nav.toggle', when: 'nav', group: 'chrome', order: 800 });
  menu('context', { id: 'ctx.nav.style', title: 'Navigation style', icon: 'menu', when: 'nav', group: 'chrome', order: 801, children: [
    { id: 'ctx.nav.style.rail', title: 'Icons', action: 'shell.setting.set', params: { key: KEYS.navStyle, value: 'rail' }, checked: () => shell.setting(KEYS.navStyle) !== 'list' },
    { id: 'ctx.nav.style.list', title: 'Icons and names', action: 'shell.setting.set', params: { key: KEYS.navStyle, value: 'list' }, checked: () => shell.setting(KEYS.navStyle) === 'list' },
  ] });
  menu('context', { id: 'ctx.toolbar.hide', title: 'Hide toolbar', icon: 'eye', action: 'shell.toolbar.toggle', when: 'toolbar', group: 'chrome', order: 800 });
  menu('context', { id: 'ctx.status.hide', title: 'Hide status bar', icon: 'eye', action: 'shell.status.toggle', when: 'status', group: 'chrome', order: 800 });
  menu('context', { id: 'ctx.palette', action: 'shell.palette', group: 'shell', order: 900 });
  menu('context', { id: 'ctx.settings', action: 'shell.settings', group: 'shell', order: 901 });
}
