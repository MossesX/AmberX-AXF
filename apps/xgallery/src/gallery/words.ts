/**
 * X Gallery's commands: one list for the app menu, the nav, the context menus, the toolbar, help and voice.
 *
 * Every entry is an action the app registers (src/gallery/commands.ts) under the same id, so console-control@1 reaches
 * it as `function:<id>` and Phone Connect can say it. `phrases` are what Brett can say, in the shell's format
 * (framework/core/amberx-shell.ts): lower case, no punctuation; one `*` stands for words that name something (an album,
 * a photo's caption). `where` lists the screens a command works on (`*` = every screen); a command said where it does
 * not work answers in words instead of doing something else.
 *
 * Pure (no React, no DOM): tests/menus-voice.test.mts reads it with tsx.
 */
import { cleanPhrase } from '../axf/core/engines/console-control-voice.mjs';

export type CommandGroup = 'Go' | 'Gallery' | 'Photo or video' | 'Album' | 'Viewer' | 'Upload' | 'Select' | 'Help';

export interface GalleryCommand {
  id: string;
  label: string;
  group: CommandGroup;
  icon: string;
  phrases: string[];
  /** screens it works on: view ids, `viewer` (the full-screen viewer is open) or `*` */
  where: string[];
  /** owner only (the server would refuse a visitor anyway) */
  owner?: boolean;
  /** what the `*` of its phrases names */
  takes?: string;
}

const ANY = ['*'];
const ITEM_SCREENS = ['viewer', 'media'];
const ALBUM_SCREENS = ['album'];
const SELECT_SCREENS = ['album', 'library'];

export const COMMANDS: readonly GalleryCommand[] = Object.freeze([
  // places
  { id: 'go.feed', label: 'Feed', group: 'Go', icon: 'home', where: ANY, phrases: ['feed', 'go to the feed', 'open the feed', 'show the feed', 'home', 'go home'] },
  { id: 'go.albums', label: 'Albums', group: 'Go', icon: 'folder', where: ANY, phrases: ['albums', 'go to albums', 'open albums', 'show albums', 'show my albums', 'all albums'] },
  { id: 'go.favorites', label: 'Favorites', group: 'Go', icon: 'star', where: ANY, owner: true, phrases: ['favorites', 'go to favorites', 'open favorites', 'show favorites', 'show my favorites'] },
  { id: 'go.library', label: 'Library', group: 'Go', icon: 'grid', where: ANY, owner: true, phrases: ['library', 'media', 'go to the library', 'open the library', 'show the library', 'show all photos', 'all my photos and videos'] },
  { id: 'xgallery.album.open', label: 'Open an album', group: 'Go', icon: 'folder', where: ANY, takes: 'the album’s name', phrases: ['open album *', 'open the album *', 'open the * album', 'show album *', 'show the * album', 'go to album *', 'go to the * album'] },
  // gallery actions
  { id: 'go.upload', label: 'Upload photos and videos', group: 'Gallery', icon: 'upload', where: ANY, owner: true, phrases: ['upload', 'upload photos', 'upload videos', 'upload photos and videos', 'open upload', 'add photos'] },
  { id: 'xgallery.album.new', label: 'New album', group: 'Gallery', icon: 'plus', where: ANY, owner: true, takes: 'its name (optional)', phrases: ['new album', 'make an album', 'create an album', 'new album *', 'make an album called *', 'create an album called *'] },
  { id: 'xgallery.select', label: 'Select', group: 'Select', icon: 'check', where: ANY, owner: true, phrases: ['select', 'select items', 'select some', 'start selecting'] },
  { id: 'xgallery.select.all', label: 'Select all', group: 'Select', icon: 'check-circle', where: SELECT_SCREENS, owner: true, phrases: ['select all', 'select everything'] },
  { id: 'xgallery.select.done', label: 'Done selecting', group: 'Select', icon: 'x', where: SELECT_SCREENS, owner: true, phrases: ['done selecting', 'stop selecting', 'cancel selection', 'clear selection'] },
  { id: 'xgallery.show.all', label: 'Show everything', group: 'Gallery', icon: 'grid', where: SELECT_SCREENS, phrases: ['show everything', 'show all', 'photos and videos'] },
  { id: 'xgallery.show.photo', label: 'Show photos only', group: 'Gallery', icon: 'file', where: SELECT_SCREENS, phrases: ['show photos', 'show only photos', 'only photos', 'just photos'] },
  { id: 'xgallery.show.video', label: 'Show videos only', group: 'Gallery', icon: 'play', where: SELECT_SCREENS, phrases: ['show videos', 'show only videos', 'only videos', 'just videos'] },
  { id: 'app.settings', label: 'Settings', group: 'Gallery', icon: 'settings', where: ANY, owner: true, phrases: ['settings', 'open settings', 'gallery settings'] },
  // the photo or video on screen (viewer, item page) or the one right-clicked
  { id: 'xgallery.media.open', label: 'Open', group: 'Photo or video', icon: 'eye', where: ['media'], phrases: ['full screen', 'open full screen', 'view it'] },
  { id: 'xgallery.media.favorite', label: 'Add to favorites', group: 'Photo or video', icon: 'star', where: ITEM_SCREENS, owner: true, phrases: ['favorite', 'favorite this', 'favorite it', 'add to favorites', 'like this', 'mark as favorite'] },
  { id: 'xgallery.media.unfavorite', label: 'Remove from favorites', group: 'Photo or video', icon: 'star', where: ITEM_SCREENS, owner: true, phrases: ['unfavorite', 'unfavorite this', 'remove from favorites', 'not a favorite'] },
  { id: 'xgallery.media.move', label: 'Move to', group: 'Photo or video', icon: 'arrow-right', where: ['viewer'], owner: true, takes: 'the album’s name', phrases: ['move to *', 'move it to *', 'move this to *', 'move to the * album'] },
  { id: 'xgallery.media.copy', label: 'Copy to', group: 'Photo or video', icon: 'copy', where: ITEM_SCREENS, owner: true, takes: 'the album’s name', phrases: ['copy to *', 'copy it to *', 'copy this to *', 'add to *', 'add it to *', 'add to the * album'] },
  { id: 'xgallery.media.remove', label: 'Remove from album', group: 'Photo or video', icon: 'x', where: ['viewer'], owner: true, phrases: ['remove from album', 'remove from the album', 'take it out of the album', 'remove it'] },
  { id: 'xgallery.media.delete', label: 'Delete', group: 'Photo or video', icon: 'trash', where: ITEM_SCREENS, owner: true, phrases: ['delete', 'delete this', 'delete it', 'delete the photo', 'delete the video', 'delete this photo', 'delete this video'] },
  { id: 'xgallery.media.share', label: 'Share', group: 'Photo or video', icon: 'external', where: ITEM_SCREENS, phrases: ['share', 'share this', 'share it', 'copy link', 'copy the link'] },
  // the viewer
  { id: 'xgallery.viewer.next', label: 'Next', group: 'Viewer', icon: 'chevron-right', where: ['viewer'], phrases: ['next', 'next one', 'next photo', 'next video', 'forward'] },
  { id: 'xgallery.viewer.previous', label: 'Previous', group: 'Viewer', icon: 'chevron-left', where: ['viewer'], phrases: ['previous', 'previous one', 'previous photo', 'previous video', 'back one', 'go back one', 'last one'] },
  { id: 'xgallery.viewer.play', label: 'Play', group: 'Viewer', icon: 'play', where: ['viewer'], phrases: ['play', 'play it', 'play the video', 'resume'] },
  { id: 'xgallery.viewer.pause', label: 'Pause', group: 'Viewer', icon: 'pause', where: ['viewer'], phrases: ['pause', 'pause it', 'pause the video', 'stop the video'] },
  { id: 'xgallery.viewer.close', label: 'Close the viewer', group: 'Viewer', icon: 'x', where: ['viewer'], phrases: ['close', 'close it', 'close the viewer', 'close the photo', 'close the video', 'exit full screen'] },
  { id: 'xgallery.viewer.start', label: 'View the album full screen', group: 'Viewer', icon: 'eye', where: ALBUM_SCREENS, phrases: ['view the album', 'play the album', 'slideshow', 'start the viewer', 'view full screen'] },
  // the album on screen or the one right-clicked
  { id: 'xgallery.album.rename', label: 'Rename', group: 'Album', icon: 'edit', where: ALBUM_SCREENS, owner: true, phrases: ['rename', 'rename the album', 'rename this album', 'edit the album'] },
  { id: 'xgallery.album.cover', label: 'Pick a cover', group: 'Album', icon: 'layers', where: ALBUM_SCREENS, owner: true, phrases: ['pick a cover', 'choose a cover', 'change the cover', 'set the cover'] },
  { id: 'xgallery.album.public', label: 'Make public', group: 'Album', icon: 'eye', where: ALBUM_SCREENS, owner: true, phrases: ['make it public', 'make the album public', 'make this album public', 'make public'] },
  { id: 'xgallery.album.private', label: 'Make private', group: 'Album', icon: 'lock', where: ALBUM_SCREENS, owner: true, phrases: ['make it private', 'make the album private', 'make this album private', 'make private'] },
  { id: 'xgallery.album.link', label: 'Copy link', group: 'Album', icon: 'copy', where: ALBUM_SCREENS, owner: true, phrases: ['copy the album link', 'copy album link', 'album link', 'share the album'] },
  { id: 'xgallery.album.delete', label: 'Delete album', group: 'Album', icon: 'trash', where: ALBUM_SCREENS, owner: true, phrases: ['delete the album', 'delete this album', 'delete album'] },
  // the upload screen
  { id: 'xgallery.upload.choose', label: 'Choose files', group: 'Upload', icon: 'plus', where: ['upload'], owner: true, phrases: ['choose files', 'choose photos', 'pick photos', 'pick files', 'choose videos', 'pick videos'] },
  { id: 'xgallery.upload.album', label: 'Upload into an album', group: 'Upload', icon: 'folder', where: ['upload'], owner: true, takes: 'the album’s name, or “no album”', phrases: ['upload to *', 'upload into *', 'put them in *', 'into album *', 'choose album *', 'album *'] },
  { id: 'xgallery.upload.send', label: 'Start the upload', group: 'Upload', icon: 'upload', where: ['upload'], owner: true, phrases: ['start the upload', 'start uploading', 'send', 'send them', 'upload them', 'go'] },
  { id: 'xgallery.upload.stop', label: 'Stop the upload', group: 'Upload', icon: 'x', where: ['upload'], owner: true, phrases: ['stop the upload', 'stop uploading', 'cancel the upload'] },
  { id: 'xgallery.upload.retry', label: 'Try the failed ones again', group: 'Upload', icon: 'refresh', where: ['upload'], owner: true, phrases: ['try again', 'retry', 'retry the failed ones', 'try the failed ones again'] },
  { id: 'xgallery.upload.clear', label: 'Clear finished', group: 'Upload', icon: 'check', where: ['upload'], owner: true, phrases: ['clear finished', 'clear the finished ones', 'clear done'] },
  // help
  { id: 'xgallery.voice.help', label: 'What can I say', group: 'Help', icon: 'mic', where: ANY, phrases: ['what can i say', 'voice commands', 'gallery help', 'help'] },
  { id: 'help.about', label: 'About X Gallery', group: 'Help', icon: 'info', where: ANY, phrases: ['about', 'about the gallery', 'about x gallery'] },
] satisfies GalleryCommand[]);

export const commandById = (id: string): GalleryCommand | undefined => COMMANDS.find((c) => c.id === id);

/** Does `command` work on `screen` (a view id, or `viewer` while the viewer is open)? */
export const worksOn = (c: GalleryCommand, screen: string, viewerOpen = false): boolean =>
  c.where.includes('*') || c.where.includes(screen) || (viewerOpen && c.where.includes('viewer'));

export interface VoiceMatch { id: string; words: string }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Pattern { id: string; exact: boolean; weight: number; re: RegExp; where: string[] }

function patterns(commands: readonly GalleryCommand[]): Pattern[] {
  const out: Pattern[] = [];
  for (const c of commands) {
    for (const p of c.phrases) {
      const parts = p.split('*');
      if (parts.length === 1) { out.push({ id: c.id, exact: true, weight: p.length, re: new RegExp(`^${escapeRe(p)}$`), where: c.where }); continue; }
      if (parts.length !== 2) continue;
      const [pre = '', post = ''] = parts.map((s) => s.trim());
      out.push({ id: c.id, exact: false, weight: pre.length + post.length, re: new RegExp(`^${pre ? `${escapeRe(pre)} ` : ''}(.+?)${post ? ` ${escapeRe(post)}` : ''}$`), where: c.where });
    }
  }
  return out.sort((a, b) => Number(b.exact) - Number(a.exact) || b.weight - a.weight || a.id.localeCompare(b.id));
}

const ALL_PATTERNS = patterns(COMMANDS);

/**
 * What was said → the command and the words its `*` caught. A phrase two commands share goes to the one that works on
 * the screen in front of Brett (`screen`, and `viewer` while it is open); none fits there = the first that matched.
 */
export function matchVoice(text: unknown, screen = '*', viewerOpen = false): VoiceMatch | null {
  const said = cleanPhrase(text);
  if (!said) return null;
  let first: VoiceMatch | null = null;
  for (const p of ALL_PATTERNS) {
    const m = said.match(p.re);
    if (!m) continue;
    const hit = { id: p.id, words: p.exact ? '' : (m[1] ?? '').trim() };
    const here = p.where.includes('*') || p.where.includes(screen) || (viewerOpen && p.where.includes('viewer'));
    if (here) return hit;
    first ??= hit;
  }
  return first;
}

/** Fold for name matching: lower case, accents off, no punctuation, single spaces, no leading article. */
export function foldName(s: string): string {
  return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(the|my|a|an) /, '').replace(/ album$/, '');
}

/** The thing whose name fits the words said best: same name, then starts with them, then holds them. */
export function findByName<T>(list: readonly T[], words: string, nameOf: (t: T) => string): T | null {
  const w = foldName(words);
  if (!w) return null;
  const named = list.map((t) => ({ t, n: foldName(nameOf(t)) }));
  return named.find((x) => x.n === w)?.t
    ?? named.find((x) => x.n.startsWith(w))?.t
    ?? named.find((x) => x.n.includes(w))?.t
    ?? named.find((x) => w.includes(x.n) && x.n.length > 2)?.t
    ?? null;
}
