/*
 * The pure part of James's Follow Amber (no React, no runtime): his screens, what a spoken line asks for, and which
 * commands Amber may run for him. test.py runs it with plain Node.
 *
 * Scoped to his app: Amber opens only his screens and runs only his own plugins' commands (OWN_PREFIXES), never one of
 * the Dev Console's, and never one that deletes, resets or disconnects something (those stay a tap of his own).
 */

export const APP_ID = 'axhub-james-web';
export const APP_ATTR = 'data-axp-hub-app';

export interface Screen { id: string; label: string; words: string[]; action: string }

/** James's screens: what Amber can open for him (a page that isn't installed is left out by the runtime check). */
export const SCREENS: readonly Screen[] = [
  { id: 'landing', label: 'Landing page', words: ['landing', 'landing page', 'home', 'home page', 'start'], action: 'mcplanding.open' },
  { id: 'desktop', label: 'Desktop', words: ['desktop'], action: 'mcpdesktop.open' },
  { id: 'files', label: 'Files', words: ['files', 'file', 'my files', 'documents'], action: 'mcpshell.go:files' },
  { id: 'photos', label: 'Photos', words: ['photos', 'photo', 'pictures', 'pics', 'gallery'], action: 'mcpshell.go:photos' },
  { id: 'videos', label: 'Videos', words: ['videos', 'video', 'movies'], action: 'mcpshell.go:videos' },
  { id: 'chatgpt', label: 'ChatGPT setup', words: ['chatgpt', 'chat gpt', 'chatgpt setup'], action: 'mcpshell.go:chatgpt' },
  { id: 'settings', label: 'Settings', words: ['settings', 'preferences'], action: 'mcpshell.go:settings' },
];

/** The command namespaces of James's own plugins: the only commands Amber runs in his app. */
export const OWN_PREFIXES = ['mcpshell.', 'mcpdesktop.', 'mcplanding.', 'mcpfiles.', 'mcpgallery.', 'mcpshare.', 'mcpchatgpt.', 'mcpjames.', 'hubbanner.', 'hubwidgets.', 'hubthemes.', 'hubamber.'] as const;
/** Never by voice: what deletes, resets, disconnects or locks something stays a tap of his own. */
const RISKY = /(delete|remove|reset|discard|disconnect|lock|unpin|off)\b|\.(post|clear)$/;

export const isOwnCommand = (id: string): boolean => OWN_PREFIXES.some((p) => id.startsWith(p));
export const voiceMayRun = (id: string, meta?: { effect?: string; params?: boolean }): boolean =>
  isOwnCommand(id) && !RISKY.test(id) && meta?.effect !== 'destructive' && meta?.params !== true && !id.startsWith('hubamber.');

const FILLER = /\b(hey|hi|ok|okay|amber|please|can you|could you|would you|for me|my|the|a|an|now|me|to)\b/g;
export const words = (s: string): string => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim();

/** The screen a target names ("files", "Photos", "screen:files", "open my photos"), or null. */
export function screenOf(target: string): Screen | null {
  const t = words(target.replace(/^screen:/i, '').replace(/^(open|show|go|go to|take|bring up|pull up)\b/i, ''));
  if (!t) return null;
  return SCREENS.find((s) => s.id === t || s.words.includes(t) || words(s.label) === t) ?? null;
}

export type Heard =
  | { kind: 'follow'; on: boolean }
  | { kind: 'stop' }
  | { kind: 'screen'; screen: Screen }
  | { kind: 'command'; id: string; label: string }
  | { kind: 'unknown'; text: string };

const OPEN = /^(?:hey |ok |okay )?(?:amber[, ]+)?(?:please )?(?:open|show(?: me)?|go to|go|take me to|bring up|pull up|switch to)\s+(.+)$/i;

/**
 * What a spoken line asks for. "open files" / "show me my photos" = a screen; "follow amber on|off" / "stop following" =
 * the switch; "stop" / "never mind" = stop listening; otherwise one of his own commands whose label holds every word
 * he said (the best match is the shortest label); else unknown.
 */
export function hear(text: string, commands: readonly { id: string; meta?: { label?: string; effect?: string; params?: boolean } }[]): Heard {
  const raw = text.trim();
  const w = words(raw);
  if (!w) return { kind: 'unknown', text: raw };
  const plain = raw.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(stop following|follow amber off|turn off follow amber|turn follow amber off|unfollow)\b/.test(plain)) return { kind: 'follow', on: false };
  if (/\b(follow amber( on)?|start following|turn on follow amber|turn follow amber on)\b/.test(plain)) return { kind: 'follow', on: true };
  if (/^(stop|stop listening|never mind|nevermind|cancel|quiet)$/.test(w)) return { kind: 'stop' };
  const m = OPEN.exec(raw);
  const screen = screenOf(m ? m[1]! : raw);
  if (screen) return { kind: 'screen', screen };
  const asked = w.split(' ');
  const fits = commands
    .filter((c) => voiceMayRun(c.id, c.meta) && c.meta?.label)
    .map((c) => ({ c, label: words(c.meta!.label!) }))
    .filter(({ label }) => asked.every((x) => label.split(' ').includes(x)))
    .sort((a, b) => a.label.length - b.label.length);
  const best = fits[0];
  return best ? { kind: 'command', id: best.c.id, label: best.c.meta!.label! } : { kind: 'unknown', text: raw };
}

/** What the Amber widget shows: off, on and waiting, listening to him, or talking back. */
export type Voice = 'off' | 'idle' | 'listening' | 'talking';
export const voiceLabel = (v: Voice): string =>
  v === 'listening' ? 'Amber is listening' : v === 'talking' ? 'Amber is talking' : v === 'idle' ? 'Following Amber' : 'Follow Amber off';

/** A waiting approval on his hub, as an item for his banner (decided only on the hub's own page, never here). */
export function approvalItem(a: { id: string; title?: string }): { id: string; kind: 'needs'; title: string; text: string; fix: string; fixLabel: string; plugin: string } {
  return { id: `hub-amber.approval.${a.id}`, kind: 'needs', title: a.title || 'Something is waiting for you', text: 'Waiting for your OK on your hub.', fix: `hubamber.approval:${a.id}`, fixLabel: 'Open', plugin: 'hub-amber' };
}
