/**
 * Demo fixture (index.html?fixture=demo, local host only): a stand-in plugin that registers the kinds of things
 * real builder plugins do, so the shell can be reviewed and tested on its own. Never loaded in a real build.
 */
export function register(host) {
  const note = (text) => () => host.shell?.setStatus(text, { kind: 'success' });
  const A = (id, def) => host.actions.add(id, def);
  A('project.new', { title: 'New app', icon: 'plus', shortcut: 'Mod+Alt+N', voice: ['make me an Android app', 'new app'], toolbar: { order: 10, group: 'project', label: true }, run: note('Wizard started') });
  A('project.open', { title: 'Open project', icon: 'folder', shortcut: 'Mod+O', run: note('Projects listed') });
  A('project.save', { title: 'Save', icon: 'save', shortcut: 'Mod+S', toolbar: { order: 20, group: 'project' }, run: note('Saved') });
  A('project.rename', { title: 'Rename app', icon: 'edit', params: { name: { type: 'string', label: 'App name', required: true }, packageName: { type: 'string', label: 'Package name' } }, run: (p) => { host.project.patch(p); } });
  A('edit.undo', { title: 'Undo', icon: 'undo', shortcut: 'Mod+Z', toolbar: { order: 30, group: 'edit' }, run: note('Undone') });
  A('edit.redo', { title: 'Redo', icon: 'redo', shortcut: 'Mod+Shift+Z', toolbar: { order: 31, group: 'edit' }, run: note('Redone') });
  A('build.generate', { title: 'Generate project', icon: 'hammer', shortcut: 'Mod+Enter', toolbar: { order: 40, group: 'build', label: true }, run: note('Project generated') });
  A('build.apk', { title: 'Build APK', icon: 'package', toolbar: { order: 41, group: 'build' }, run: () => { throw new Error('No Android SDK is connected in the demo.'); } });
  A('roll.all', { title: 'Roll everything', icon: 'shuffle', shortcut: 'Mod+R', voice: ['roll everything'], toolbar: { order: 50, group: 'roll' }, run: note('Rolled a new look') });
  A('roll.part', { title: 'Roll one part', icon: 'shuffle', params: { part: { type: 'string', label: 'Part', required: true, options: ['colors', 'fonts', 'animations', 'layout', 'logo'] }, wildness: { type: 'number', label: 'Wildness (0 to 100)', default: 50 } }, run: (p) => host.shell?.setStatus(`Rolled ${p.part}`, { kind: 'success' }) });
  A('layout.set', { title: 'Change IDE layout', icon: 'layout', params: { layout: { type: 'string', required: true, options: ['floating', 'columns', 'focus', 'phone'] } }, run: (p) => host.settings.set('layout.current', p.layout) });
  A('pane.hide', { title: 'Hide window', icon: 'eye', params: { paneId: { type: 'string', required: true } }, run: (p) => host.shell?.setStatus(`Hid ${p.paneId}`) });

  const M = (menu, item) => host.menus.add(menu, item);
  M('app', { id: 'file.new', parent: 'file', action: 'project.new', group: 'new', order: 10 });
  M('app', { id: 'file.open', parent: 'file', action: 'project.open', group: 'new', order: 20 });
  M('app', { id: 'file.recent', parent: 'file', title: 'Open recent', icon: 'clock', group: 'new', order: 30, children: [
    { id: 'file.recent.1', title: 'Family Group Tracker', action: 'project.open' }, { id: 'file.recent.2', title: 'Field Notes', action: 'project.open' } ] });
  M('app', { id: 'file.save', parent: 'file', action: 'project.save', group: 'save', order: 40 });
  M('app', { id: 'file.rename', parent: 'file', action: 'project.rename', group: 'save', order: 50 });
  M('app', { id: 'edit.undo', parent: 'edit', action: 'edit.undo', order: 10 });
  M('app', { id: 'edit.redo', parent: 'edit', action: 'edit.redo', order: 20 });
  M('app', { id: 'project.generate', parent: 'project', action: 'build.generate', group: 'build', order: 10 });
  M('app', { id: 'project.apk', parent: 'project', action: 'build.apk', group: 'build', order: 20 });
  M('app', { id: 'project.roll', parent: 'project', action: 'roll.all', group: 'roll', order: 30 });
  M('app', { id: 'project.rollpart', parent: 'project', action: 'roll.part', group: 'roll', order: 31 });
  M('app', { id: 'view.layout', parent: 'view', title: 'IDE layout', icon: 'layout', group: 'layout', order: 40, children: ['floating', 'columns', 'focus', 'phone'].map((l) => (
    { id: `view.layout.${l}`, title: l.charAt(0).toUpperCase() + l.slice(1), action: 'layout.set', params: { layout: l }, checked: () => host.settings.get('layout.current', 'columns') === l })) });

  M('nav', { id: 'nav.projects', title: 'Projects', icon: 'folder', action: 'project.open', group: 'main', order: 10 });
  M('nav', { id: 'nav.wizard', title: 'Wizard', icon: 'sparkles', action: 'project.new', group: 'main', order: 20 });
  M('nav', { id: 'nav.editor', title: 'Editor', icon: 'code', action: 'project.save', group: 'main', order: 30, active: true });
  M('nav', { id: 'nav.roll', title: 'Roll', icon: 'shuffle', action: 'roll.all', group: 'main', order: 40, badge: 3 });
  M('nav', { id: 'nav.build', title: 'Build', icon: 'hammer', action: 'build.generate', group: 'main', order: 50 });

  M('context', { id: 'ctx.pane.hide', title: 'Hide this window', icon: 'eye', action: 'pane.hide', when: 'pane', group: 'pane', order: 10 });
  M('context', { id: 'ctx.roll', title: 'Roll', icon: 'shuffle', group: 'roll', order: 20, children: [
    { id: 'ctx.roll.all', action: 'roll.all' }, { id: 'ctx.roll.colors', title: 'Roll colours', action: 'roll.part', params: { part: 'colors' } } ] });

  const pane = (id, title, icon, lines) => host.panes.add(id, { title, icon, defaultDock: 'left', render: (root) => {
    const list = document.createElement('div'); list.className = 'fx-stack fx-stack--xs';
    for (const l of lines) { const row = document.createElement('div'); row.className = 'fx-muted'; row.textContent = l; list.append(row); }
    root.append(list);
  } });
  pane('tree', 'Project files', 'folder', ['app/', '  src/main/', '    MainActivity.kt', '    ui/theme/Theme.kt', '  build.gradle.kts', 'settings.gradle.kts']);
  pane('preview', 'Phone preview', 'smartphone', ['Family Group Tracker', 'Map · Chat · Alerts']);
  pane('properties', 'Properties', 'sliders', ['Theme: Fresh', 'Navigation: Bottom bar', 'Animations: Shared axis']);
  host.project.patch({ name: 'Family Group Tracker', packageName: 'com.example.familytracker' });
}
