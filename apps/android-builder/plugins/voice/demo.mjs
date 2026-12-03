// Stand-alone demo of the Voice pane for UI Review: a minimal host with the
// kind of actions the wizard and Roll plugins register, the toolbar mic, and a
// scripted conversation. Open demo.html through any static server.
//   demo.html              transcript with a pending confirmation
//   demo.html?view=help    the "what can I say" list

import { register } from './index.mjs';
import { actions as sampleActions } from './test/fixtures.mjs';

const actions = new Map();
const subs = new Set();
const menus = { nav: [], app: [], context: [] };
const panes = new Map();
const services = new Map();
const listeners = new Map();
const host = {
  actions: {
    add(id, def) {
      actions.set(id, { id, ...def });
      for (const fn of subs) fn();
      return () => actions.delete(id);
    },
    describe: () => [...actions.values()].map(({ run, ...rest }) => rest),
    isEnabled: (id) => actions.has(id),
    subscribe: (fn) => (subs.add(fn), () => subs.delete(fn)),
    run: async (id, params, ctx) => actions.get(id).run(params ?? {}, ctx ?? {}),
  },
  menus: { add: (m, item) => menus[m].push(item), raw: (m) => menus[m] },
  panes: { add: (id, def) => panes.set(id, def) },
  services: { provide: (n, v) => services.set(n, v), has: (n) => services.has(n), get: (n) => services.get(n) },
  events: {
    emit: (n, p) => (listeners.get(n) || []).forEach((fn) => fn(p)),
    on: (n, fn) => (listeners.set(n, [...(listeners.get(n) || []), fn]), () => {}),
  },
  settings: { get: () => undefined },
};

const replies = {
  'wizard.start': () => ({ say: 'Started a new app. Pick a boilerplate.' }),
  'wizard.boilerplate': (p) => ({ say: `Using the ${p.boilerplate} boilerplate.` }),
  'features.add': (p) => ({ say: `Added ${p.feature.replace(/-/g, ' ')}.` }),
  'roll.part': (p) => ({ say: `Rolled the ${p.part}.` }),
  'roll.lock': (p) => ({ say: `Locked ${p.part}.` }),
};
for (const a of sampleActions()) host.actions.add(a.id, { ...a, run: (p) => (replies[a.id] ? replies[a.id](p) : undefined) });
register(host);

// toolbar: the shell draws flagged actions; the demo draws the same framework toolbar
const toolbar = document.querySelector('[data-demo="toolbar"]');
for (const item of menus.app.filter((m) => m.toolbar)) {
  const a = actions.get(item.action);
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'fx-toolbtn';
  b.setAttribute('aria-label', a.title);
  b.setAttribute('aria-pressed', 'false');
  const label = document.createElement('span');
  label.className = 'fx-toolbtn__label';
  label.textContent = a.title;
  b.append(label);
  b.addEventListener('click', () => host.actions.run(item.action, {}, { source: 'ui' }));
  toolbar.append(b);
}

panes.get('voice').render(document.querySelector('[data-demo="pane"]'));
const voice = services.get('voice');
const view = new URLSearchParams(location.search).get('view');
if (view === 'help') {
  host.actions.run('voice.help', {}, { source: 'ui' });
} else {
  for (const line of ['make me an Android app', 'pick the map boilerplate', 'add', 'GPS tracker', 'roll the colors', 'lock fonts', 'delete this project']) {
    await voice.handle(line);
  }
}
