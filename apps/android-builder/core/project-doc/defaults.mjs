// Defaults: a complete, valid project document for every boilerplate, so a customer can accept every
// wizard page untouched and still get a finished app. resetPart (reset.mjs) restores from these.
//
// Everything here is plain data. Colors are the generated app's palette (app content), not builder UI.

import { SCHEMA_VERSION, BOILERPLATES } from './schema.mjs';

// The boilerplate whose defaults are used when a project has none (AI full build without a boilerplate).
export const FALLBACK_BOILERPLATE = 'basic';

const clone = (value) => structuredClone(value);

// ── builders ──────────────────────────────────────────────────────────────────────────────────────────
const screen = (id, title, kind, regions = ['main']) => ({ id, title, kind, regions });
const go = (target) => ({ type: 'navigate', target });
const act = (type) => ({ type });
const menu = (id, label, icon, action) => ({ id, label, icon, action });
const nav = (id, label, icon, screenId = id) => ({ id, label, icon, screen: screenId });
const bar = (id, screenId, place, items, title) => ({ id, screen: screenId, place, ...(title ? { title } : {}), items });
const view = (id, screenId, region, kind, source, title) => ({ id, screen: screenId, region, kind, source, ...(title ? { title } : {}) });
const source = (id, name, fields) => ({
  id, name, kind: 'sample', fields: Object.entries(fields).map(([fname, type]) => ({ name: fname, type })),
});
const section = (id, title, items) => ({ id, title, items });
const toggle = (id, label, def, description) => ({ type: 'toggle', id, label, ...(description ? { description } : {}), default: def });
const choice = (id, label, options, def) => ({
  type: 'choice', id, label, options: Object.entries(options).map(([value, olabel]) => ({ value, label: olabel })), default: def,
});
const text = (id, label, placeholder, maxLength = 60) => ({ type: 'text', id, label, default: '', placeholder, maxLength });
const slider = (id, label, min, max, step, def, unit) => ({ type: 'slider', id, label, min, max, step, default: def, ...(unit ? { unit } : {}) });
const link = (id, label, action) => ({ type: 'link', id, label, action });

// ── shared pieces ─────────────────────────────────────────────────────────────────────────────────────
const SETTINGS_SCREEN = screen('settings', 'Settings', 'settings');

const MENU_SETTINGS = menu('settings', 'Settings', 'settings', act('open-settings'));
const MENU_REFRESH = menu('refresh', 'Refresh', 'refresh', act('refresh'));
const MENU_TAIL = [
  menu('share', 'Share app', 'share', act('share')),
  menu('feedback', 'Send feedback', 'feedback', act('feedback')),
  menu('about', 'About', 'info', act('about')),
];
const appMenu = (...lead) => ({ items: [...lead, MENU_SETTINGS, ...MENU_TAIL] });

const SEARCH = menu('search', 'Search', 'search', act('search'));

// Every app gets these; the generated Settings screen adds the theme picker itself when
// themeMode is 'full-changer'.
const APPEARANCE = section('appearance', 'Appearance', [
  choice('appearance-mode', 'Theme', { system: 'Follow system', light: 'Light', dark: 'Dark' }, 'system'),
  slider('text-size', 'Text size', 85, 130, 5, 100, '%'),
]);
const NOTIFICATIONS = section('notifications', 'Notifications', [
  toggle('notifications-enabled', 'Allow notifications', true),
  toggle('notifications-sound', 'Sound', true),
  toggle('notifications-vibrate', 'Vibrate', true),
]);
const ABOUT = section('about', 'About', [
  link('about-app', 'About this app', act('about')),
  link('send-feedback', 'Send feedback', act('feedback')),
]);
const settings = (...own) => ({ sections: [APPEARANCE, NOTIFICATIONS, ...own, ABOUT] });

const animations = (transition, listItems, buttons = 'ripple', speed = 'normal') => ({
  transition, listItems, buttons, speed, respectReduceMotion: true,
});

const ITEM_FIELDS = { title: 'text', subtitle: 'text', image: 'image', updatedAt: 'date' };

// ── per-boilerplate shells ────────────────────────────────────────────────────────────────────────────
// The first screen is the start screen. Each boilerplate ships screens, sample data, and a shell that
// uses them, so the preview and the generated app show real structure before the customer changes anything.
const BLUEPRINTS = {
  basic: {
    palette: ['#3F5AA9', '#575E71', '#725572'],
    screens: [screen('home', 'Home', 'content'), SETTINGS_SCREEN],
    sources: [source('items', 'Items', ITEM_FIELDS)],
    shell: {
      appMenu: appMenu(),
      nav: { kind: 'none', items: [] },
      toolbars: [bar('home-top', 'home', 'top', [SEARCH], 'Home')],
      dataViews: [view('home-items', 'home', 'main', 'list', 'items')],
      settings: settings(),
      animations: animations('fade', 'fade'),
    },
  },

  tabbed: {
    palette: ['#006A6A', '#4A6363', '#4B607C'],
    screens: [
      screen('home', 'Home', 'content', ['header', 'main']),
      screen('browse', 'Browse', 'list'),
      screen('saved', 'Saved', 'list'),
      SETTINGS_SCREEN,
    ],
    sources: [
      source('items', 'Items', { ...ITEM_FIELDS, category: 'text' }),
      source('saved', 'Saved items', ITEM_FIELDS),
    ],
    shell: {
      appMenu: appMenu(),
      nav: {
        kind: 'tabs',
        items: [nav('home', 'Home', 'home'), nav('browse', 'Browse', 'explore'), nav('saved', 'Saved', 'bookmark')],
      },
      toolbars: [
        bar('home-top', 'home', 'top', [SEARCH], 'Home'),
        bar('browse-top', 'browse', 'top', [SEARCH, menu('sort', 'Sort', 'sort', { type: 'custom', target: 'sort' })], 'Browse'),
        bar('saved-top', 'saved', 'top', [], 'Saved'),
      ],
      dataViews: [
        view('home-featured', 'home', 'header', 'cards', 'items', 'Featured'),
        view('home-recent', 'home', 'main', 'list', 'items', 'Recent'),
        view('browse-grid', 'browse', 'main', 'grid', 'items'),
        view('saved-list', 'saved', 'main', 'list', 'saved'),
      ],
      settings: settings(),
      animations: animations('shared-axis', 'fade'),
    },
  },

  drawer: {
    palette: ['#5B5892', '#5E5C71', '#7A5368'],
    screens: [
      screen('home', 'Home', 'content'),
      screen('library', 'Library', 'list'),
      screen('archive', 'Archive', 'list'),
      screen('item', 'Details', 'detail'),
      SETTINGS_SCREEN,
    ],
    sources: [
      source('items', 'Items', { ...ITEM_FIELDS, body: 'text' }),
      source('archived', 'Archived items', ITEM_FIELDS),
    ],
    shell: {
      appMenu: appMenu(),
      nav: {
        kind: 'drawer',
        items: [
          nav('home', 'Home', 'home'),
          nav('library', 'Library', 'folder'),
          nav('archive', 'Archive', 'archive'),
          nav('settings', 'Settings', 'settings'),
        ],
      },
      toolbars: [
        bar('home-top', 'home', 'top', [SEARCH], 'Home'),
        bar('library-top', 'library', 'top', [SEARCH], 'Library'),
        bar('archive-top', 'archive', 'top', [], 'Archive'),
        bar('item-top', 'item', 'top', [menu('share', 'Share', 'share', act('share'))], 'Details'),
      ],
      dataViews: [
        view('home-cards', 'home', 'main', 'cards', 'items'),
        view('library-list', 'library', 'main', 'list', 'items'),
        view('archive-list', 'archive', 'main', 'list', 'archived'),
        view('item-detail', 'item', 'main', 'detail', 'items'),
      ],
      settings: settings(),
      animations: animations('slide', 'fade'),
    },
  },

  'chat-social': {
    palette: ['#1B6C4F', '#4D6357', '#3D6373'],
    screens: [
      screen('chats', 'Chats', 'list'),
      screen('conversation', 'Conversation', 'chat', ['main', 'composer']),
      screen('contacts', 'Contacts', 'list'),
      screen('profile', 'Profile', 'profile'),
      SETTINGS_SCREEN,
    ],
    sources: [
      source('conversations', 'Conversations', { title: 'text', lastMessage: 'text', avatar: 'image', updatedAt: 'date', unread: 'number' }),
      source('messages', 'Messages', { sender: 'text', body: 'text', sentAt: 'date', mine: 'boolean' }),
      source('contacts', 'Contacts', { name: 'text', avatar: 'image', status: 'text' }),
      source('me', 'My profile', { name: 'text', avatar: 'image', status: 'text' }),
    ],
    shell: {
      appMenu: appMenu(),
      nav: {
        kind: 'bottom',
        items: [nav('chats', 'Chats', 'chat'), nav('contacts', 'Contacts', 'group'), nav('profile', 'Profile', 'person')],
      },
      toolbars: [
        bar('chats-top', 'chats', 'top', [SEARCH], 'Chats'),
        bar('chats-new', 'chats', 'floating', [menu('new-chat', 'New chat', 'add_comment', go('contacts'))]),
        bar('conversation-top', 'conversation', 'top', [menu('people', 'People', 'group', go('contacts'))], 'Conversation'),
        bar('contacts-top', 'contacts', 'top', [SEARCH], 'Contacts'),
      ],
      dataViews: [
        view('chats-list', 'chats', 'main', 'list', 'conversations'),
        view('conversation-messages', 'conversation', 'main', 'list', 'messages'),
        view('contacts-list', 'contacts', 'main', 'list', 'contacts'),
        view('profile-detail', 'profile', 'main', 'detail', 'me'),
      ],
      settings: settings(section('chat', 'Chat', [
        text('status-message', 'Status message', 'What are you up to?', 80),
        toggle('read-receipts', 'Read receipts', true, 'Let others see when you have read their messages'),
        toggle('enter-to-send', 'Enter key sends', false),
        toggle('message-previews', 'Show message previews', true),
      ])),
      animations: animations('slide', 'slide-up'),
    },
  },

  'map-centric': {
    palette: ['#2F6A3F', '#526350', '#39656B'],
    screens: [
      screen('map', 'Map', 'map', ['main', 'sheet']),
      screen('places', 'Places', 'list'),
      screen('place', 'Place', 'detail'),
      SETTINGS_SCREEN,
    ],
    sources: [
      source('places', 'Places', { name: 'text', address: 'text', location: 'location', image: 'image', distance: 'number' }),
    ],
    shell: {
      appMenu: appMenu(MENU_REFRESH),
      nav: { kind: 'bottom', items: [nav('map', 'Map', 'map'), nav('places', 'Places', 'place')] },
      toolbars: [
        bar('map-top', 'map', 'top', [SEARCH], 'Map'),
        bar('map-controls', 'map', 'floating', [
          menu('locate', 'My location', 'my_location', { type: 'custom', target: 'locate' }),
          menu('layers', 'Map layers', 'layers', { type: 'custom', target: 'layers' }),
        ]),
        bar('places-top', 'places', 'top', [SEARCH], 'Places'),
        bar('place-top', 'place', 'top', [menu('share', 'Share', 'share', act('share'))], 'Place'),
      ],
      dataViews: [
        view('map-places', 'map', 'main', 'map', 'places'),
        view('map-nearby', 'map', 'sheet', 'cards', 'places', 'Nearby'),
        view('places-list', 'places', 'main', 'list', 'places'),
        view('place-detail', 'place', 'main', 'detail', 'places'),
      ],
      settings: settings(section('map', 'Map', [
        choice('distance-units', 'Distance units', { metric: 'Kilometers', imperial: 'Miles' }, 'metric'),
        choice('map-style', 'Map style', { standard: 'Standard', satellite: 'Satellite', terrain: 'Terrain' }, 'standard'),
        toggle('keep-screen-on', 'Keep screen on while the map is open', false),
      ])),
      animations: animations('fade', 'slide-up'),
    },
  },

  'media-recorder': {
    palette: ['#B3261E', '#775651', '#705C2E'],
    screens: [
      screen('record', 'Record', 'recorder', ['main', 'recent']),
      screen('library', 'Library', 'list'),
      screen('playback', 'Playback', 'detail'),
      SETTINGS_SCREEN,
    ],
    sources: [
      source('recordings', 'Recordings', { title: 'text', audio: 'audio', duration: 'number', recordedAt: 'date' }),
    ],
    shell: {
      appMenu: appMenu(),
      nav: { kind: 'bottom', items: [nav('record', 'Record', 'mic'), nav('library', 'Library', 'library_music')] },
      toolbars: [
        bar('record-top', 'record', 'top', [], 'Record'),
        bar('record-controls', 'record', 'floating', [
          menu('record', 'Record', 'fiber_manual_record', { type: 'custom', target: 'record-toggle' }),
          menu('pause', 'Pause', 'pause', { type: 'custom', target: 'record-pause' }),
        ]),
        bar('library-top', 'library', 'top', [SEARCH], 'Library'),
        bar('playback-top', 'playback', 'top', [menu('share', 'Share', 'share', act('share'))], 'Playback'),
      ],
      dataViews: [
        view('record-recent', 'record', 'recent', 'list', 'recordings', 'Recent'),
        view('library-list', 'library', 'main', 'list', 'recordings'),
        view('playback-detail', 'playback', 'main', 'detail', 'recordings'),
      ],
      settings: settings(section('recording', 'Recording', [
        choice('recording-quality', 'Quality', { low: 'Small file', standard: 'Standard', high: 'High quality' }, 'standard'),
        toggle('pause-on-call', 'Pause when a call comes in', true),
        toggle('keep-screen-on', 'Keep screen on while recording', true),
      ])),
      animations: animations('fade', 'slide-up', 'scale'),
    },
  },

  dashboard: {
    palette: ['#00639B', '#51606F', '#67587A'],
    screens: [
      screen('overview', 'Overview', 'dashboard', ['summary', 'charts', 'main']),
      screen('reports', 'Reports', 'list'),
      screen('activity', 'Activity', 'list'),
      SETTINGS_SCREEN,
    ],
    sources: [
      source('metrics', 'Metrics', { label: 'text', value: 'number', change: 'number' }),
      source('series', 'Trend', { date: 'date', value: 'number' }),
      source('reports', 'Reports', { title: 'text', summary: 'text', updatedAt: 'date' }),
      source('activity', 'Activity', { title: 'text', detail: 'text', at: 'date' }),
    ],
    shell: {
      appMenu: appMenu(MENU_REFRESH),
      // A rail suits the wide layout; the generated app falls back to a bottom bar on narrow screens.
      nav: {
        kind: 'rail',
        items: [
          nav('overview', 'Overview', 'dashboard'),
          nav('reports', 'Reports', 'bar_chart'),
          nav('activity', 'Activity', 'history'),
        ],
      },
      toolbars: [
        bar('overview-top', 'overview', 'top', [MENU_REFRESH], 'Overview'),
        bar('reports-top', 'reports', 'top', [SEARCH], 'Reports'),
        bar('activity-top', 'activity', 'top', [], 'Activity'),
      ],
      dataViews: [
        view('overview-metrics', 'overview', 'summary', 'cards', 'metrics'),
        view('overview-trend', 'overview', 'charts', 'chart', 'series', 'Trend'),
        view('overview-activity', 'overview', 'main', 'list', 'activity', 'Latest activity'),
        view('reports-list', 'reports', 'main', 'list', 'reports'),
        view('activity-list', 'activity', 'main', 'list', 'activity'),
      ],
      settings: settings(section('dashboard', 'Dashboard', [
        slider('refresh-interval', 'Refresh every', 1, 60, 1, 5, 'min'),
        toggle('compact-cards', 'Compact cards', false),
      ])),
      animations: animations('shared-axis', 'stagger'),
    },
  },
};

const resolveBoilerplate = (boilerplate) => {
  if (boilerplate === null || boilerplate === undefined) return FALLBACK_BOILERPLATE;
  if (!BOILERPLATES.includes(boilerplate)) {
    throw new RangeError(`Unknown boilerplate "${boilerplate}". Known: ${BOILERPLATES.join(', ')}`);
  }
  return boilerplate;
};

// ── public API ────────────────────────────────────────────────────────────────────────────────────────

/** Up to two initials for the default monogram logo: "Family Tracker" → "FT". */
export function monogram(name) {
  const words = String(name ?? '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters = words.length > 1 ? words.slice(0, 2).map((w) => [...w][0]) : [...(words[0] ?? 'A')].slice(0, 2);
  return letters.join('').toUpperCase();
}

/** "Family Tracker!" → "family-tracker". Always a valid document id. */
export function slugify(name) {
  const slug = String(name ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const safe = /^[a-z]/.test(slug) ? slug : `app-${slug}`;
  return safe.replace(/-+$/, '').slice(0, 64).replace(/-+$/, '') || 'app';
}

/** A valid default Android package name for a project id: "family-tracker" → "com.example.familytracker". */
export const defaultPackageName = (id) => `com.example.${String(id).replace(/[^a-z0-9]/g, '') || 'app'}`;

export function defaultTheme(boilerplate, { name = '' } = {}) {
  const [primary, secondary, tertiary] = BLUEPRINTS[resolveBoilerplate(boilerplate)].palette;
  return {
    fonts: { heading: 'Roboto', body: 'Roboto', mono: 'Roboto Mono', scale: 'default' },
    colors: { primary, secondary, tertiary, accents: [], background: '#FCFCFF', surface: '#F3F3F8', error: '#BA1A1A' },
    fontColors: { heading: '#1A1B20', body: '#1A1B20', muted: '#5D5E66', link: primary, onPrimary: '#FFFFFF' },
    colorCount: 3,
    wildness: 20,
    contrast: 'standard',
    logo: { kind: 'monogram', text: monogram(name), icon: null, image: null, shape: 'squircle' },
  };
}

export const defaultShell = (boilerplate) => clone(BLUEPRINTS[resolveBoilerplate(boilerplate)].shell);
export const defaultScreens = (boilerplate) => clone(BLUEPRINTS[resolveBoilerplate(boilerplate)].screens);
export const defaultData = (boilerplate) => ({ sources: clone(BLUEPRINTS[resolveBoilerplate(boilerplate)].sources) });

/**
 * The default value of every resettable part for a boilerplate. `name` feeds the monogram logo.
 * A null boilerplate (AI full build without one) uses FALLBACK_BOILERPLATE.
 */
export function defaultsFor(boilerplate, { name = '' } = {}) {
  return {
    template: null,
    theme: defaultTheme(boilerplate, { name }),
    themeMode: 'light-dark',
    shell: defaultShell(boilerplate),
    screens: defaultScreens(boilerplate),
    data: defaultData(boilerplate),
  };
}

/**
 * Create a new, valid version-1 project document.
 * @param {object} [init]
 * @param {string} [init.name='My App']
 * @param {string} [init.id] defaults to a slug of the name
 * @param {string} [init.packageName] defaults to com.example.<id>
 * @param {string|null} [init.boilerplate='basic'] null for an AI build without a boilerplate
 * @param {string|null} [init.template=null]
 * @param {'full-changer'|'light-dark'} [init.themeMode='light-dark']
 * @param {{id:string,config?:object}[]} [init.features=[]]
 * @param {string|Date} [init.now] creation time; defaults to the current time
 */
export function createProjectDoc(init = {}) {
  const name = init.name ?? 'My App';
  const id = init.id ?? slugify(name);
  const boilerplate = init.boilerplate === undefined ? FALLBACK_BOILERPLATE : init.boilerplate;
  const defaults = defaultsFor(boilerplate, { name });
  const now = new Date(init.now ?? Date.now()).toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    name,
    packageName: init.packageName ?? defaultPackageName(id),
    boilerplate,
    template: init.template ?? defaults.template,
    theme: defaults.theme,
    themeMode: init.themeMode ?? defaults.themeMode,
    shell: defaults.shell,
    screens: defaults.screens,
    features: (init.features ?? []).map((f) => ({ id: f.id, config: clone(f.config ?? {}) })),
    data: defaults.data,
    overrides: { files: {} },
    locks: [],
    rollHistory: [],
    snapshots: [],
    aiUsage: { totals: { requests: 0, inputTokens: 0, outputTokens: 0 }, events: [] },
    createdAt: now,
    updatedAt: now,
  };
}

// Reset lives in reset.mjs; re-exported here so defaults and "reset to defaults" import from one place.
export { resetPart, resetParts, resetPartDetailed, partDefault, isPartDefault } from './reset.mjs';
