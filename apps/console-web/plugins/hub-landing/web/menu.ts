/**
 * Application-menu entries this plugin adds (pure data: also read by apps/console-web/scripts/menu-reach.mts).
 * Brett's console only: in James's pages container the app config (assets/james-app.json, app.ts) takes every
 * application-menu contribution off, these included, so nothing there opens a menu of the Dev Console.
 */
import type { AxfWebLibrary } from '@console/axf/react/library';

export const appMenu: NonNullable<AxfWebLibrary['appMenu']> = [
  { id: 'hub-landing.menu', menu: 'plugins', menuLabel: 'Plugins', menuOrder: 40, order: 51, items: [{
    id: 'landing', label: 'Landing page', icon: 'home',
    items: [
      { id: 'landing-open', label: 'Landing page', icon: 'home', action: 'nav:mcp-landing' },
      { id: 'landing-edit', label: 'Edit the landing page', icon: 'edit', action: 'mcplanding.edit' },
      { id: 'desktop', label: 'Desktop', icon: 'grid', items: [
        { id: 'desktop-toggle', label: 'Next launcher (landing page, desktop, shell)', icon: 'shuffle', action: 'mcpdesktop.toggle' },
        { id: 'desktop-edit', label: 'Edit the desktop', icon: 'edit', action: 'mcpdesktop.edit' },
      ] },
      { id: 'shell', label: 'Shell', icon: 'layers', items: [
        { id: 'shell-open', label: 'Show the shell', icon: 'layers', action: 'mcpshell.open' },
        { id: 'shell-files', label: 'Files in the shell', icon: 'folder', action: 'mcpshell.go:files' },
        { id: 'shell-photos', label: 'Photos in the shell', icon: 'grid', action: 'mcpshell.go:photos' },
        { id: 'shell-videos', label: 'Videos in the shell', icon: 'play', action: 'mcpshell.go:videos' },
        { id: 'shell-chatgpt', label: 'ChatGPT setup in the shell', icon: 'sparkles', action: 'mcpshell.go:chatgpt' },
      ] },
      { id: 'landing-admin', label: 'Admin login and access log', icon: 'shield', action: 'settings.open:hub-landing' },
      { id: 'landing-backups', label: "James's backups", icon: 'download', action: 'settings.open:hub-landing' },
      { id: 'landing-settings', label: 'Landing page settings', icon: 'settings', action: 'settings.open:hub-landing' },
    ],
  }] },
];
