// Project document, version 1: the single source of truth for one Android Builder project.
// Everything the wizard, the IDE, roll, the AI and the generator read or write lives in this document.
// The contract is described in README.md; this file is its machine-readable form (JSON Schema 2020-12,
// restricted to the keywords listed in SUPPORTED_KEYWORDS so validate.mjs and any stock validator agree).

export const SCHEMA_VERSION = 1;

export const BOILERPLATES = Object.freeze([
  'basic', 'tabbed', 'drawer', 'chat-social', 'map-centric', 'media-recorder', 'dashboard',
]);
export const THEME_MODES = Object.freeze(['full-changer', 'light-dark']);
export const NAV_KINDS = Object.freeze(['bottom', 'drawer', 'rail', 'tabs', 'none']);
export const TOOLBAR_PLACES = Object.freeze(['top', 'bottom', 'floating']);
export const DATA_VIEW_KINDS = Object.freeze(['list', 'grid', 'cards', 'map', 'chart', 'detail']);
export const SETTING_TYPES = Object.freeze(['toggle', 'choice', 'text', 'slider', 'link']);
export const TRANSITIONS = Object.freeze(['fade', 'slide', 'shared-axis']);
export const LIST_ITEM_ANIMATIONS = Object.freeze(['none', 'fade', 'slide-up', 'scale', 'stagger']);
export const BUTTON_ANIMATIONS = Object.freeze(['none', 'ripple', 'scale', 'bounce']);
export const ANIMATION_SPEEDS = Object.freeze(['slow', 'normal', 'fast']);
export const CONTRAST_LEVELS = Object.freeze(['standard', 'medium', 'high']);
export const FONT_SCALES = Object.freeze(['compact', 'default', 'large']);
export const LOGO_KINDS = Object.freeze(['monogram', 'icon', 'image']);
export const LOGO_SHAPES = Object.freeze(['circle', 'squircle', 'rounded', 'square']);
export const SCREEN_KINDS = Object.freeze([
  'content', 'list', 'detail', 'map', 'chat', 'recorder', 'dashboard', 'profile', 'settings', 'custom',
]);
export const ACTION_TYPES = Object.freeze([
  'navigate', 'back', 'open-settings', 'open-url', 'share', 'search', 'refresh', 'about', 'feedback',
  'sign-out', 'feature', 'custom',
]);
// Action types whose `target` is required: a screen id, a URL, "<featureId>:<action>", or a handler name.
export const ACTION_TYPES_WITH_TARGET = Object.freeze(['navigate', 'open-url', 'feature', 'custom']);
export const DATA_SOURCE_KINDS = Object.freeze(['sample', 'local', 'remote', 'feature']);
export const DATA_FIELD_TYPES = Object.freeze([
  'text', 'number', 'boolean', 'date', 'image', 'location', 'audio', 'video',
]);
export const AI_USAGE_KINDS = Object.freeze(['full-build', 'describe', 'question', 'edit']);

// A toolbar or app-menu entry whose `screen` is this value applies to every screen.
export const ALL_SCREENS = '*';

export const LIMITS = Object.freeze({
  rollHistory: 200,
  snapshots: 50,
  aiUsageEvents: 1000,
  colorCount: { min: 1, max: 5 },
  wildness: { min: 0, max: 100 },
});

// The JSON Schema keywords this schema uses. validate.mjs implements exactly these; a schema test fails
// if any other keyword appears, so the schema stays portable.
export const SUPPORTED_KEYWORDS = Object.freeze([
  '$schema', '$id', '$defs', '$ref', 'title', 'description',
  'type', 'enum', 'const',
  'properties', 'required', 'additionalProperties', 'propertyNames',
  'items', 'minItems', 'maxItems',
  'minLength', 'maxLength', 'pattern',
  'minimum', 'maximum',
  'oneOf',
]);

const ID_PATTERN = '^[a-z][a-z0-9]*(-[a-z0-9]+)*$';
const HEX_PATTERN = '^#[0-9A-Fa-f]{6}$';
const TIME_PATTERN = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$';
const PACKAGE_PATTERN = '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$';
// Relative POSIX path: no leading slash, no backslashes. ".." segments are rejected by validate.mjs.
const FILE_PATH_PATTERN = '^[^/\\\\][^\\\\]*$';
const PART_PATH_PATTERN = '^[a-zA-Z]+(\\.[a-zA-Z]+)*$';

const ref = (name) => ({ $ref: `#/$defs/${name}` });
const str = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });
const oneOfEnum = (values) => ({ type: 'string', enum: [...values] });
const obj = (properties, required = Object.keys(properties), extra = {}) => ({
  type: 'object', properties, required, additionalProperties: false, ...extra,
});
const list = (items, extra = {}) => ({ type: 'array', items, ...extra });
const nullable = (schema) => ({ ...schema, type: [schema.type, 'null'] });

const settingBase = (type, properties, required) => obj({
  type: { const: type },
  id: ref('id'),
  label: str(80),
  description: str(240, 0),
  ...properties,
}, ['type', 'id', 'label', ...required]);

const $defs = {
  id: { type: 'string', pattern: ID_PATTERN, maxLength: 64 },
  hexColor: { type: 'string', pattern: HEX_PATTERN },
  timestamp: { type: 'string', pattern: TIME_PATTERN },
  partPath: { type: 'string', pattern: PART_PATH_PATTERN, maxLength: 80 },
  icon: { type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 64 },

  action: obj({
    type: oneOfEnum(ACTION_TYPES),
    target: str(2000),
  }, ['type']),

  menuItem: obj({
    id: ref('id'),
    label: str(60),
    icon: ref('icon'),
    action: ref('action'),
  }, ['id', 'label', 'action']),

  navItem: obj({
    id: ref('id'),
    label: str(40),
    icon: ref('icon'),
    screen: ref('id'),
  }),

  toolbar: obj({
    id: ref('id'),
    screen: { type: 'string', pattern: `^(\\*|${ID_PATTERN.slice(1, -1)})$`, maxLength: 64 },
    place: oneOfEnum(TOOLBAR_PLACES),
    title: str(60, 0),
    items: list(ref('menuItem'), { maxItems: 12 }),
  }, ['id', 'screen', 'place', 'items']),

  dataView: obj({
    id: ref('id'),
    screen: ref('id'),
    region: ref('id'),
    kind: oneOfEnum(DATA_VIEW_KINDS),
    source: ref('id'),
    title: str(60, 0),
  }, ['id', 'screen', 'region', 'kind', 'source']),

  settingToggle: settingBase('toggle', { default: { type: 'boolean' } }, ['default']),
  settingChoice: settingBase('choice', {
    options: list(obj({ value: str(60), label: str(60) }), { minItems: 2, maxItems: 24 }),
    default: str(60),
  }, ['options', 'default']),
  settingText: settingBase('text', {
    default: str(500, 0),
    placeholder: str(120, 0),
    maxLength: { type: 'integer', minimum: 1, maximum: 500 },
  }, ['default']),
  settingSlider: settingBase('slider', {
    min: { type: 'number' },
    max: { type: 'number' },
    step: { type: 'number', minimum: 0.001 },
    default: { type: 'number' },
    unit: str(12, 0),
  }, ['min', 'max', 'step', 'default']),
  settingLink: settingBase('link', { action: ref('action') }, ['action']),

  settingItem: {
    oneOf: [
      ref('settingToggle'), ref('settingChoice'), ref('settingText'), ref('settingSlider'), ref('settingLink'),
    ],
  },

  settingsSection: obj({
    id: ref('id'),
    title: str(60),
    items: list(ref('settingItem'), { maxItems: 40 }),
  }),

  screen: obj({
    id: ref('id'),
    title: str(60),
    kind: oneOfEnum(SCREEN_KINDS),
    regions: list(ref('id'), { minItems: 1, maxItems: 8 }),
  }),

  feature: obj({
    id: ref('id'),
    config: { type: 'object' },
  }),

  dataSource: obj({
    id: ref('id'),
    name: str(60),
    kind: oneOfEnum(DATA_SOURCE_KINDS),
    fields: list(obj({ name: str(40), type: oneOfEnum(DATA_FIELD_TYPES) }), { maxItems: 40 }),
    featureId: ref('id'),
    url: str(2000),
  }, ['id', 'name', 'kind', 'fields']),

  overrideFile: obj({
    content: { type: 'string' },
    baseHash: nullable(str(128)),
    updatedAt: ref('timestamp'),
  }),

  rollEntry: obj({
    id: ref('id'),
    at: ref('timestamp'),
    parts: list(ref('partPath'), { minItems: 1 }),
    seed: str(64),
    before: { type: 'object', propertyNames: { pattern: PART_PATH_PATTERN } },
    after: { type: 'object', propertyNames: { pattern: PART_PATH_PATTERN } },
  }, ['id', 'at', 'parts', 'before', 'after']),

  snapshot: obj({
    id: ref('id'),
    name: str(80),
    at: ref('timestamp'),
    note: str(240, 0),
    doc: { type: 'object' },
  }, ['id', 'name', 'at', 'doc']),

  aiUsageCounters: obj({
    requests: { type: 'integer', minimum: 0 },
    inputTokens: { type: 'integer', minimum: 0 },
    outputTokens: { type: 'integer', minimum: 0 },
  }),

  aiUsageEvent: obj({
    at: ref('timestamp'),
    userId: str(120),
    kind: oneOfEnum(AI_USAGE_KINDS),
    model: str(80),
    inputTokens: { type: 'integer', minimum: 0 },
    outputTokens: { type: 'integer', minimum: 0 },
  }),
};

export const projectDocSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'android-builder/project-doc/v1',
  title: 'Android Builder project document (version 1)',
  $defs,
  ...obj({
    schemaVersion: { const: SCHEMA_VERSION },
    id: ref('id'),
    name: str(60),
    packageName: { type: 'string', pattern: PACKAGE_PATTERN, maxLength: 150 },
    boilerplate: { type: ['string', 'null'], enum: [...BOILERPLATES, null] },
    template: nullable({ type: 'string', pattern: ID_PATTERN, maxLength: 64 }),

    theme: obj({
      fonts: obj({
        heading: str(60),
        body: str(60),
        mono: str(60),
        scale: oneOfEnum(FONT_SCALES),
      }),
      colors: obj({
        primary: ref('hexColor'),
        secondary: ref('hexColor'),
        tertiary: ref('hexColor'),
        accents: list(ref('hexColor'), { maxItems: 2 }),
        background: ref('hexColor'),
        surface: ref('hexColor'),
        error: ref('hexColor'),
      }),
      fontColors: obj({
        heading: ref('hexColor'),
        body: ref('hexColor'),
        muted: ref('hexColor'),
        link: ref('hexColor'),
        onPrimary: ref('hexColor'),
      }),
      colorCount: { type: 'integer', minimum: LIMITS.colorCount.min, maximum: LIMITS.colorCount.max },
      wildness: { type: 'integer', minimum: LIMITS.wildness.min, maximum: LIMITS.wildness.max },
      contrast: oneOfEnum(CONTRAST_LEVELS),
      logo: obj({
        kind: oneOfEnum(LOGO_KINDS),
        text: str(3, 0),
        icon: nullable({ type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 64 }),
        image: nullable(str(500)),
        shape: oneOfEnum(LOGO_SHAPES),
      }),
    }),
    themeMode: oneOfEnum(THEME_MODES),

    shell: obj({
      appMenu: obj({ items: list(ref('menuItem'), { maxItems: 24 }) }),
      nav: obj({
        kind: oneOfEnum(NAV_KINDS),
        items: list(ref('navItem'), { maxItems: 12 }),
      }),
      toolbars: list(ref('toolbar'), { maxItems: 60 }),
      dataViews: list(ref('dataView'), { maxItems: 120 }),
      settings: obj({ sections: list(ref('settingsSection'), { maxItems: 24 }) }),
      animations: obj({
        transition: oneOfEnum(TRANSITIONS),
        listItems: oneOfEnum(LIST_ITEM_ANIMATIONS),
        buttons: oneOfEnum(BUTTON_ANIMATIONS),
        speed: oneOfEnum(ANIMATION_SPEEDS),
        respectReduceMotion: { type: 'boolean' },
      }),
    }),

    screens: list(ref('screen'), { minItems: 1, maxItems: 60 }),
    features: list(ref('feature'), { maxItems: 100 }),
    data: obj({ sources: list(ref('dataSource'), { maxItems: 60 }) }),
    overrides: obj({
      files: {
        type: 'object',
        propertyNames: { pattern: FILE_PATH_PATTERN, maxLength: 400 },
        additionalProperties: ref('overrideFile'),
      },
    }),
    locks: list(ref('partPath'), { maxItems: 60 }),
    rollHistory: list(ref('rollEntry'), { maxItems: LIMITS.rollHistory }),
    snapshots: list(ref('snapshot'), { maxItems: LIMITS.snapshots }),
    aiUsage: obj({
      totals: ref('aiUsageCounters'),
      events: list(ref('aiUsageEvent'), { maxItems: LIMITS.aiUsageEvents }),
    }),

    createdAt: ref('timestamp'),
    updatedAt: ref('timestamp'),
    // Free-form data owned by Android Builder plugins, keyed by plugin id. The core never reads it.
    extensions: { type: 'object', propertyNames: { pattern: ID_PATTERN }, additionalProperties: { type: 'object' } },
  }, [
    'schemaVersion', 'id', 'name', 'packageName', 'boilerplate', 'template', 'theme', 'themeMode', 'shell',
    'screens', 'features', 'data', 'overrides', 'locks', 'rollHistory', 'snapshots', 'aiUsage',
  ]),
};

export default projectDocSchema;
