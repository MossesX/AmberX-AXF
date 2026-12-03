// A stand-in for `host.actions.describe()`: the kind of actions the wizard,
// Roll, editor and project plugins register, with their voice phrases.

export const FEATURES = ['account-login', 'multi-user', 'gps-tracker', 'group-tracker', 'notepad', 'text-messaging', 'voice-recorder', 'group-video-conference', 'notifications', 'settings'];
export const ROLL_PARTS = ['all', 'style', 'colours', 'fonts', 'font-colours', 'contrast', 'animations', 'logo', 'layout', 'shell'];

export const actions = () => [
  { id: 'wizard.start', title: 'New app', category: 'wizard', params: {}, voice: ['make me an android app', 'new app', 'start the wizard', 'build me an app'] },
  { id: 'wizard.next', title: 'Next step', category: 'wizard', params: {}, voice: ['next step', 'next', 'continue', 'go on'] },
  { id: 'wizard.back', title: 'Previous step', category: 'wizard', params: {}, voice: ['previous step', 'go back', 'back'] },
  {
    id: 'wizard.boilerplate', title: 'Pick a boilerplate', category: 'wizard',
    params: { boilerplate: { type: 'string', required: true, enum: ['basic', 'tabbed', 'drawer', 'chat', 'map', 'media', 'dashboard'], description: 'Boilerplate' } },
    voice: ['pick the {boilerplate} boilerplate', 'use the {boilerplate} boilerplate', 'pick {boilerplate}'],
  },
  {
    id: 'features.add', title: 'Add feature', category: 'features',
    params: { feature: { type: 'string', required: true, enum: FEATURES, description: 'Feature' } },
    voice: ['add {feature}', 'add a {feature}', 'add the {feature} feature', 'i need {feature}'],
  },
  {
    id: 'features.remove', title: 'Remove feature', category: 'features',
    params: { feature: { type: 'string', required: true, enum: FEATURES, description: 'Feature' } },
    voice: ['remove {feature}', 'take out {feature}', 'drop the {feature} feature'],
  },
  {
    id: 'roll.part', title: 'Roll', category: 'roll',
    params: { part: { type: 'string', required: true, enum: ROLL_PARTS, description: 'Part' } },
    voice: ['roll the {part}', 'roll {part}', 'spin the {part}'],
  },
  { id: 'roll.all', title: 'Roll everything', category: 'roll', params: {}, voice: ['roll everything', 'roll it all', 'surprise me'] },
  {
    id: 'roll.lock', title: 'Lock a part', category: 'roll',
    params: { part: { type: 'string', required: true, enum: ROLL_PARTS } },
    voice: ['lock {part}', 'lock the {part}', 'keep the {part}'],
  },
  {
    id: 'roll.unlock', title: 'Unlock a part', category: 'roll',
    params: { part: { type: 'string', required: true, enum: ROLL_PARTS } },
    voice: ['unlock {part}', 'unlock the {part}'],
  },
  {
    id: 'shell.nav', title: 'Set navigation', category: 'shell',
    params: { kind: { type: 'string', required: true, enum: ['bottom-bar', 'drawer', 'rail', 'tabs', 'none'], description: 'Navigation kind' } },
    voice: ['set navigation to {kind}', 'use a {kind} for navigation', 'navigation {kind}'],
  },
  {
    id: 'shell.transition', title: 'Screen transition', category: 'shell',
    params: { style: { type: 'string', required: true, enum: ['fade', 'slide', 'shared-axis'] } },
    voice: ['use {style} transitions', 'transitions {style}'],
  },
  {
    id: 'theme.colorCount', title: 'Number of colours', category: 'style',
    params: { count: { type: 'integer', required: true } },
    voice: ['use {count} colors', 'set colour count to {count}'],
  },
  {
    id: 'project.rename', title: 'Rename app', category: 'project',
    params: { name: { type: 'string', required: true, description: 'New name' } },
    voice: ['call it {name}', 'rename the app to {name}', 'name the app {name}'],
  },
  { id: 'edit.undo', title: 'Undo', category: 'edit', params: {}, voice: ['undo', 'undo that', 'take that back'] },
  { id: 'edit.redo', title: 'Redo', category: 'edit', params: {}, voice: ['redo', 'redo that'] },
  {
    id: 'snapshots.restore', title: 'Restore snapshot', category: 'project',
    params: { snapshot: { type: 'string', required: true, description: 'Snapshot name' } },
    voice: ['restore snapshot {snapshot}', 'go back to snapshot {snapshot}'],
  },
  { id: 'project.delete', title: 'Delete project', category: 'project', params: {}, voice: ['delete this project', 'delete the project'] },
  {
    id: 'preview.dark', title: 'Dark preview', category: 'preview',
    params: { on: { type: 'boolean', default: true } },
    voice: ['dark mode', 'dark mode {on}'],
  },
  { id: 'build.apk', title: 'Build APK', category: 'build', params: {}, voice: [] },
];
