/** Media Drop: ids and setting keys (pure data, no React or CSS imports). */
export const FOLDER = 'media-drop';
export const ID = 'ai.amberx.axf.console.media-drop';

/** Voice Cut defaults (Settings → Plugins → Media Drop); each run starts from these. */
export const KEYS = {
  buffer: 'media-drop.voicecut.buffer',
  mergeGap: 'media-drop.voicecut.gap',
  sensitivity: 'media-drop.voicecut.sensitivity',
} as const;

export const DEFAULTS = { buffer: 10, mergeGap: 10, sensitivity: 50 } as const;
