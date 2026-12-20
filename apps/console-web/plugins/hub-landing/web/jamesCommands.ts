/*
 * Everything in James's app is voice controlled (Brett, Dec 20 2026, voice: "Make sure everything is voice
 * controlled."). This is his app's own command list: none of the Dev Console's commands are in it.
 *
 * What he (or the admin, in the admin panel and while viewing as James) can say:
 *
 *   - everything clickable on the screen, by its own name: every button, tab, switch, link, field and menu item of his
 *     pages, his settings (each plugin tab, each theme pick, the launcher switch), his banner (fix / open / dismiss),
 *     his files and gallery, the admin panel's View as James and the Back to admin bar. The list is read from the page
 *     itself (pageCommands), so a new button has a command the moment it is drawn, and saying it presses that very
 *     button: the same thing as tapping it. Inside a thing (a file, a photo, an album, a desktop icon, a banner item:
 *     jamesSpots.ts) the name carries the thing: "Download report.pdf", "Dismiss Storage is almost full".
 *   - every command of his own plugins (OWN_PREFIXES) that needs nothing more, by a short name (NAMES) or its label.
 *   - commands that take words: "rename file a to b", "set title to …", "use theme Ocean" (PATTERNS), and the ones
 *     with a fixed choice: "start on the desktop", "24 hour clock off" (FIXED).
 *   - what a plugin of his declares: a plugin he builds registers `<its namespace>.voice-commands`, which posts its
 *     commands with `mcpjames.voice` (payload: { plugin, commands: [{ say, run, risky? }] }). The list asks for them at
 *     start and again when a new one shows up; a command whose action is gone (plugin off) is not in the list.
 *
 * `mcpjames.say:<words>` runs a line against the list (voice, REST, MCP, console-control). For the mic of his Follow
 * Amber, which matches spoken words against command labels, every named command that needs no words is also kept as
 * its own command (`mcpjames.say.<key>`, the label is the name) while it can be said, and taken off when it can't.
 *
 * Something that deletes, resets or disconnects asks first, in his app's own question box (jamesContextMenu.tsx); its
 * "Yes, do it" is never run by the mic (it is marked destructive), so the last word on a delete stays his own tap.
 *
 * The top half is pure (no React, no runtime, no document): test.py runs it on a page drawn with plain objects.
 */
import type { AxfRuntime } from '@console/axf/core';
import { THING_SPOTS, spotAt, type SpotNode } from './jamesSpots';

/** The command namespaces of James's own plugins: the only commands in his list. */
export const OWN_PREFIXES = ['mcplanding.', 'mcpdesktop.', 'mcpshell.', 'mcpjames.', 'mcpfiles.', 'mcpgallery.', 'mcpshare.', 'mcpchatgpt.', 'mcpaccount.', 'hubthemes.', 'hubbanner.', 'hubwidgets.', 'hubamber.'] as const;
/** The plugin API of his app, not something to say: other plugins call these, or they are the voice itself. */
export const INTERNAL = ['hubbanner.post', 'hubbanner.clear', 'hubamber.hear', 'hubamber.show', 'hubamber.hub-widget', 'mcpjames.say', 'mcpjames.press', 'mcpjames.voice'] as const;
/** The ids of the commands kept for the mic (one per name that can be said right now). */
export const SAY_PREFIX = 'mcpjames.say.';
/** What a plugin registers to declare its commands (the list runs every one it finds). */
export const DECLARE_SUFFIX = '.voice-commands';
/** The box a delete asks in (jamesContextMenu.tsx JAMES_CTX_ATTR, value `ask`). */
const ASK_BOX = 'data-axp-hub-ctx';

export const isOwn = (id: string): boolean => OWN_PREFIXES.some((p) => id.startsWith(p));

export interface VoiceNode extends SpotNode {
  readonly parentElement: VoiceNode | null;
  readonly children: ArrayLike<VoiceNode>;
  click?(): void;
  focus?(): void;
}

export interface JamesCommand {
  /** stable for as long as the name is: the key of its mic command (`mcpjames.say.<id>`) */
  id: string;
  /** what he says; the first is its name. A pattern holds `{a}` (and `{b}`) for the words it takes */
  say: string[];
  /** the command it runs (`{a}`, `{b}` filled from what he said), unless it presses something on the page */
  run?: string;
  /** the thing on the page it presses */
  node?: VoiceNode;
  /** deletes, resets or disconnects: asks first */
  risky?: boolean;
  /** the yes of the question box: pressed as it is, never by the mic */
  confirms?: boolean;
  /** `{a}` is looked up by name in this list (`theme`, `tab`) and its id is what runs */
  lookup?: 'theme' | 'tab';
  from: 'page' | 'command' | 'fixed' | 'pattern' | 'plugin';
}

/* ---------- words ---------- */

const FILLER = /\b(hey|hi|ok|okay|amber|please|can you|could you|would you|for me|my|the|a|an|now|me)\b/g;
/** A name or a spoken line as plain words. */
export const norm = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, '').replace(/[^a-z0-9{}\s]/g, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
const RISKY = /\b(delete|remove|reset|disconnect|erase|wipe)\b/;
export const isRisky = (name: string): boolean => RISKY.test(norm(name));

/** A short key for a name (names hold file names and any character; a command id can't): hex, so it never spells a word. */
export function keyOf(name: string): string {
  let h = 5381;
  for (const ch of norm(name)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `k${h.toString(16)}`;
}

/* ---------- the page: everything clickable has a name ---------- */

const ROLES = new Set(['button', 'link', 'tab', 'switch', 'checkbox', 'radio', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'option', 'combobox', 'slider', 'textbox', 'searchbox']);
const TYPED = new Set(['select', 'textarea', 'input']);
const attr = (n: VoiceNode, a: string): string => n.getAttribute(a) ?? '';
const tagOf = (n: VoiceNode): string => n.tagName.toLowerCase();
const kids = (n: VoiceNode): VoiceNode[] => Array.from(n.children ?? []);
const tidy = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
const gone = (n: VoiceNode): boolean => n.getAttribute('hidden') !== null || attr(n, 'aria-hidden') === 'true';

/** Something he can tap, click or type in. */
export function isClickable(n: VoiceNode): boolean {
  const tag = tagOf(n);
  if (ROLES.has(attr(n, 'role'))) return true;
  if (tag === 'button' || tag === 'summary' || tag === 'select' || tag === 'textarea') return true;
  if (tag === 'a') return n.getAttribute('href') !== null;
  if (tag === 'input') return attr(n, 'type') !== 'hidden';
  return false;
}

function firstNamed(n: VoiceNode): string {
  for (const k of kids(n)) {
    const own = attr(k, 'aria-label') || (tagOf(k) === 'img' ? attr(k, 'alt') : '') || firstNamed(k);
    if (own) return own;
  }
  return '';
}

/** Its own name: what a screen reader would call it (its label, its words, its tip, its picture). '' = it has none. */
export function nameOf(n: VoiceNode): string {
  const typed = TYPED.has(tagOf(n));
  let label = '';
  if (typed) for (let p = n.parentElement; p && !label; p = p.parentElement) if (tagOf(p) === 'label') label = tidy(p.textContent);
  return tidy(attr(n, 'aria-label') || (typed ? '' : n.textContent) || attr(n, 'title') || (typed ? '' : firstNamed(n)) || label || attr(n, 'placeholder') || attr(n, 'name'));
}

/** Everything clickable under a node, in page order (nothing inside something hidden). */
export function clickables(root: VoiceNode | null, out: VoiceNode[] = []): VoiceNode[] {
  if (!root || gone(root)) return out;
  if (isClickable(root)) out.push(root);
  for (const k of kids(root)) clickables(k, out);
  return out;
}

export interface PageCommands {
  commands: JamesCommand[];
  /** clickable, but with no name to say: the sweep's findings (none = everything on the page can be said) */
  unnamed: VoiceNode[];
}

/**
 * The commands of what is on the page: one for every clickable thing, named by its own name, with the thing it is in
 * (a file, a photo, an album, a desktop icon, a banner item) when it is in one. Two things with the same name get a
 * number ("Next 2"). The short name alone ("Download") is kept only while a single thing on the page has it.
 */
export function pageCommands(root: VoiceNode | null): PageCommands {
  const unnamed: VoiceNode[] = [];
  const rows: { node: VoiceNode; full: string; plain: string; confirms: boolean }[] = [];
  for (const node of clickables(root)) {
    const plain = nameOf(node);
    if (!norm(plain)) { unnamed.push(node); continue; }
    const spot = spotAt(node);
    const thing = (THING_SPOTS as readonly string[]).includes(spot.target) ? tidy(spot.vars.name) : '';
    const full = thing && !norm(plain).includes(norm(thing)) ? `${plain} ${thing}` : plain;
    let confirms = false;
    for (let p: VoiceNode | null = node; p && !confirms; p = p.parentElement) confirms = attr(p, ASK_BOX) === 'ask';
    rows.push({ node, full, plain, confirms });
  }
  const seen = new Map<string, number>();
  const plains = new Map<string, number>();
  for (const r of rows) if (r.plain !== r.full) plains.set(norm(r.plain), (plains.get(norm(r.plain)) ?? 0) + 1);
  const fulls = new Set(rows.map((r) => norm(r.full)));
  const commands = rows.map((r): JamesCommand => {
    const n = (seen.get(norm(r.full)) ?? 0) + 1;
    seen.set(norm(r.full), n);
    const name = n > 1 ? `${r.full} ${n}` : r.full;
    const alias = r.plain !== r.full && plains.get(norm(r.plain)) === 1 && !fulls.has(norm(r.plain)) ? [r.plain] : [];
    return { id: keyOf(name), say: [name, ...alias], node: r.node, from: 'page', ...(r.confirms ? { confirms: true } : isRisky(r.plain) || /\bfx-btn--danger\b/.test(attr(r.node, 'class')) ? { risky: true } : {}) };
  });
  return { commands, unnamed };
}

/* ---------- his own plugins' commands ---------- */

/** Short names for the commands that need nothing more (every other one is said by its label). */
export const NAMES: Record<string, string[]> = {
  'mcplanding.open': ['landing page', 'open the landing page'],
  'mcplanding.edit': ['edit the landing page'],
  'mcplanding.save': ['save the landing page', 'save the edits'],
  'mcplanding.discard': ['stop editing the landing page'],
  'mcplanding.reset': ['reset the landing page'],
  'mcplanding.refresh': ['refresh the landing page'],
  'mcplanding.sign-in': ['sign in'],
  'mcplanding.sign-in-again': ['sign in again'],
  'mcplanding.settings': ['settings', 'open settings'],
  'mcpjames.settings': ['hub settings'],
  'mcplanding.view-as-james': ['view as james'],
  'mcplanding.back-to-admin': ['back to admin'],
  'mcpdesktop.open': ['desktop', 'show the desktop'],
  'mcpdesktop.landing': ['show the landing page instead'],
  'mcpdesktop.toggle': ['next launcher', 'switch launcher'],
  'mcpdesktop.edit': ['edit the desktop'],
  'mcpdesktop.done': ['stop editing the desktop'],
  'mcpdesktop.reset': ['reset the desktop'],
  'mcpshell.open': ['shell', 'show the shell'],
  'mcpshell.menu': ['menu', 'open the menu'],
  'mcpshell.where': ['where am i'],
  'mcpfiles.open': ['files', 'open files'],
  'mcpfiles.upload': ['upload files', 'upload'],
  'mcpfiles.refresh': ['refresh files'],
  'mcpfiles.pause-all': ['pause uploads'],
  'mcpfiles.resume-all': ['resume uploads'],
  'mcpfiles.tidy-finished': ['clear finished uploads'],
  'mcpfiles.settings': ['file settings'],
  'mcpgallery.open': ['gallery', 'open the gallery'],
  'mcpgallery.photos': ['photos', 'show the photos'],
  'mcpgallery.videos': ['videos', 'show the videos'],
  'mcpgallery.refresh': ['refresh the gallery'],
  'mcpgallery.albums': ['albums', 'back to the albums'],
  'mcpgallery.lock-all': ['lock every album'],
  'mcpgallery.select': ['select'],
  'mcpgallery.next': ['next photo', 'next'],
  'mcpgallery.previous': ['previous photo', 'previous'],
  'mcpgallery.close-viewer': ['close the viewer'],
  'mcpgallery.links': ['share links'],
  'mcpshare.open': ['open share links'],
  'mcpshare.refresh': ['refresh share links'],
  'hubthemes.default': ['default colours', 'default theme'],
  'hubbanner.check': ['check again', 'check what needs me'],
  'hubbanner.restore': ['show dismissed items'],
  'hubwidgets.check': ['check the connections'],
  'hubamber.on': ['follow amber on'],
  'hubamber.off': ['follow amber off'],
  'hubamber.toggle': ['follow amber'],
  'hubamber.listen': ['listen'],
  'hubamber.stop': ['stop listening'],
  'mcpaccount.password': ['change my password', 'password'],
  'mcpaccount.refresh': ['refresh my account'],
  'mcpjames.commands': ['what can i say', 'commands'],
  'mcpjames.sweep': ['check voice commands'],
};

interface Named { say: string[]; run: string; risky?: boolean; lookup?: 'theme' | 'tab' }

/** Commands with a fixed choice: the launcher switch, on / off settings, his pages. */
export const FIXED: readonly Named[] = [
  { say: ['start on the landing page', 'use the landing page'], run: 'mcpdesktop.home:landing' },
  { say: ['start on the desktop', 'use the desktop'], run: 'mcpdesktop.home:desktop' },
  { say: ['start on the shell', 'use the shell'], run: 'mcpdesktop.home:shell' },
  { say: ['go to files'], run: 'mcpshell.go:files' },
  { say: ['go to photos'], run: 'mcpshell.go:photos' },
  { say: ['go to videos'], run: 'mcpshell.go:videos' },
  { say: ['go to chatgpt'], run: 'mcpshell.go:chatgpt' },
  { say: ['go to settings'], run: 'mcpshell.go:settings' },
  { say: ['dismiss everything'], run: 'hubbanner.dismiss' },
  { say: ['announce new things on'], run: 'hubbanner.show-new:on' },
  { say: ['announce new things off'], run: 'hubbanner.show-new:off' },
  { say: ['24 hour clock on'], run: 'hubwidgets.clock24:on' },
  { say: ['24 hour clock off', '12 hour clock'], run: 'hubwidgets.clock24:off' },
  { say: ['talk back on', 'amber talk out loud'], run: 'hubamber.speak:on' },
  { say: ['talk back off', 'amber stay quiet'], run: 'hubamber.speak:off' },
  { say: ['plain wallpaper', 'no wallpaper'], run: 'mcpdesktop.wallpaper:none' },
  { say: ['new album'], run: 'mcpgallery.new-album' },
  { say: ['show every file', 'clear the file search'], run: 'mcpfiles.find' },
];

/** Commands that take words: `{a}` (and `{b}`) are what he says in their place. */
export const PATTERNS: readonly Named[] = [
  { say: ['open settings {a}', 'settings {a}'], run: 'settings.open:{a}', lookup: 'tab' },
  { say: ['use theme {a}', 'theme {a}', 'use the {a} theme'], run: 'hubthemes.pick:{a}', lookup: 'theme' },
  { say: ['go to {a}'], run: 'mcpshell.go:{a}' },
  { say: ['find files {a}', 'find {a}', 'search files for {a}'], run: 'mcpfiles.find:{a}' },
  { say: ['sort files by {a}'], run: 'mcpfiles.order:{a}' },
  { say: ['download {a}', 'download file {a}'], run: 'mcpfiles.file-download:{a}' },
  { say: ['rename file {a} to {b}'], run: 'mcpfiles.file-rename:{a}:{b}' },
  { say: ['delete file {a}'], run: 'mcpfiles.file-delete:{a}', risky: true },
  { say: ['cancel upload {a}'], run: 'mcpfiles.upload-cancel:{a}' },
  { say: ['open album {a}', 'album {a}'], run: 'mcpgallery.album:{a}' },
  { say: ['new album {a}', 'make album {a}'], run: 'mcpgallery.new-album:{a}' },
  { say: ['rename album {a} to {b}'], run: 'mcpgallery.rename-album:{a}:{b}' },
  { say: ['move album {a} earlier'], run: 'mcpgallery.album-earlier:{a}' },
  { say: ['move album {a} later'], run: 'mcpgallery.album-later:{a}' },
  { say: ['delete album {a}'], run: 'mcpgallery.delete-album:{a}', risky: true },
  { say: ['unlock album {a}', 'unlock {a}'], run: 'mcpgallery.unlock:{a}' },
  { say: ['move {a} to album {b}'], run: 'mcpgallery.move:{a}:{b}' },
  { say: ['view {a}', 'show photo {a}', 'show video {a}'], run: 'mcpgallery.view:{a}' },
  { say: ['share album {a}'], run: 'mcpgallery.share-album:{a}' },
  { say: ['share {a}', 'share file {a}'], run: 'mcpgallery.share-file:{a}' },
  { say: ['copy link {a}'], run: 'mcpshare.copy:{a}' },
  { say: ['turn off link {a}', 'link {a} off'], run: 'mcpshare.off:{a}' },
  { say: ['turn on link {a}', 'link {a} on'], run: 'mcpshare.on:{a}' },
  { say: ['delete link {a}'], run: 'mcpshare.delete:{a}', risky: true },
  { say: ['dismiss {a}'], run: 'hubbanner.dismiss:{a}' },
  { say: ['fix {a}'], run: 'hubbanner.fix:{a}' },
  { say: ['show widget {a}', 'show the {a} widget'], run: 'hubwidgets.show:{a}' },
  { say: ['hide widget {a}', 'hide the {a} widget'], run: 'hubwidgets.hide:{a}' },
  { say: ['open approval {a}'], run: 'hubamber.approval:{a}' },
  { say: ['open icon {a}', 'launch {a}'], run: 'mcpdesktop.launch:{a}' },
  { say: ['edit icon {a}'], run: 'mcpdesktop.edit-icon:{a}' },
  { say: ['rename icon {a} to {b}'], run: 'mcpdesktop.rename:{a}:{b}' },
  { say: ['colour icon {a} {b}', 'color icon {a} {b}'], run: 'mcpdesktop.recolor:{a}:{b}' },
  { say: ['pin {a}', 'pin icon {a}'], run: 'mcpdesktop.pin:{a}' },
  { say: ['unpin {a}', 'unpin icon {a}'], run: 'mcpdesktop.unpin:{a}' },
  { say: ['move icon {a} to {b}'], run: 'mcpdesktop.move:{a}:{b}' },
  { say: ['add desktop link {a} to {b}'], run: 'mcpdesktop.add-link:{a}:{b}' },
  { say: ['remove icon {a}'], run: 'mcpdesktop.remove:{a}', risky: true },
  { say: ['wallpaper {a}'], run: 'mcpdesktop.wallpaper:{a}' },
  { say: ['start on {a}'], run: 'mcpdesktop.home:{a}' },
  { say: ['set title to {a}', 'title {a}'], run: 'mcplanding.set-title:{a}' },
  { say: ['set text to {a}'], run: 'mcplanding.set-text:{a}' },
  { say: ['set colour to {a}', 'set color to {a}'], run: 'mcplanding.set-colour:{a}' },
  { say: ['set background to {a}'], run: 'mcplanding.set-background:{a}' },
  { say: ['use logo {a}'], run: 'mcplanding.set-logo:{a}' },
  { say: ['use picture {a}'], run: 'mcplanding.set-picture:{a}' },
  { say: ['show section {a}', 'show link {a}'], run: 'mcplanding.show:{a}' },
  { say: ['hide section {a}', 'hide link {a}'], run: 'mcplanding.hide:{a}' },
  { say: ['add link {a} to {b}'], run: 'mcplanding.link-add:{a}:{b}' },
  { say: ['remove link {a}'], run: 'mcplanding.link-remove:{a}', risky: true },
  { say: ['announce new things {a}'], run: 'hubbanner.show-new:{a}' },
  { say: ['24 hour clock {a}'], run: 'hubwidgets.clock24:{a}' },
  { say: ['talk back {a}'], run: 'hubamber.speak:{a}' },
];

export interface ActionInfo { id: string; meta?: { label?: string; effect?: string; params?: boolean } }
/** What a plugin declares with `mcpjames.voice`. */
export interface Declared { say: string | string[]; run: string; risky?: boolean }
export interface ListContext {
  /** his colour themes, for "use theme <name>" */
  themes?: { id: string; name: string }[];
  /** his settings tabs, for "open settings <name>" */
  tabs?: { id: string; label: string }[];
  /** his widgets, for "show / hide the <name> widget" */
  widgets?: { id: string; label: string }[];
  /** plugin folder → what it declared */
  declared?: Record<string, Declared[]>;
}

const idOf = (run: string): string => run.split(':')[0] ?? '';
const takesWords = (c: { say: string[] }): boolean => c.say.some((s) => s.includes('{'));
/** The words of a label after its "Plugin: " head. */
const afterHead = (label: string): string => label.replace(/^[^:]{1,40}:\s*/, '');

/**
 * The commands of his own plugins that are registered right now: named ones, the fixed choices, the ones that take
 * words, his themes, settings tabs and widgets by name, and what his plugins declared. Never a Dev Console command.
 */
export function commandList(actions: readonly ActionInfo[], ctx: ListContext = {}): JamesCommand[] {
  const known = new Map(actions.map((a) => [a.id, a.meta ?? {}]));
  const has = (run: string): boolean => known.has(idOf(run)) && (isOwn(idOf(run)) || idOf(run) === 'settings.open');
  const out: JamesCommand[] = [];
  const add = (c: Omit<JamesCommand, 'id'>) => { if (c.say.length && c.run && has(c.run)) out.push({ ...c, id: keyOf(c.say[0]!) }); };
  for (const a of actions) {
    if (!isOwn(a.id) || a.id.startsWith(SAY_PREFIX) || a.id.endsWith(DECLARE_SUFFIX) || (INTERNAL as readonly string[]).includes(a.id) || a.meta?.params) continue;
    const label = a.meta?.label ?? '';
    const say = [...(NAMES[a.id] ?? []), ...(label ? [label, afterHead(label)] : [])].filter((s, i, all) => norm(s) && all.findIndex((x) => norm(x) === norm(s)) === i);
    add({ say, run: a.id, from: 'command', ...(a.meta?.effect === 'destructive' || /\.reset$/.test(a.id) ? { risky: true } : {}) });
  }
  for (const f of FIXED) add({ ...f, from: 'fixed' });
  for (const t of ctx.themes ?? []) add({ say: [`use the ${t.name} theme`, `${t.name} theme`], run: `hubthemes.pick:${t.id}`, from: 'fixed' });
  for (const t of ctx.tabs ?? []) add({ say: [`open ${t.label} settings`, `${t.label} settings`], run: `settings.open:${t.id}`, from: 'fixed' });
  for (const w of ctx.widgets ?? []) {
    add({ say: [`show the ${w.label} widget`], run: `hubwidgets.show:${w.id}`, from: 'fixed' });
    add({ say: [`hide the ${w.label} widget`], run: `hubwidgets.hide:${w.id}`, from: 'fixed' });
  }
  for (const list of Object.values(ctx.declared ?? {})) for (const d of list) {
    const say = (Array.isArray(d.say) ? d.say : [d.say]).filter((s) => typeof s === 'string' && norm(s));
    if (typeof d.run === 'string' && isOwn(idOf(d.run))) add({ say, run: d.run, from: 'plugin', ...(d.risky || known.get(idOf(d.run))?.effect === 'destructive' ? { risky: true } : {}) });
  }
  for (const p of PATTERNS) add({ ...p, from: 'pattern', ...(p.risky || known.get(idOf(p.run))?.effect === 'destructive' ? { risky: true } : {}) });
  return out;
}

/** His own registered commands that nothing in the list can say (none = every command has a name). */
export function unnamedCommands(actions: readonly ActionInfo[], ctx: ListContext = {}): string[] {
  const said = new Set(commandList(actions, ctx).map((c) => idOf(c.run ?? '')));
  return actions.map((a) => a.id).filter((id) => isOwn(id) && !id.startsWith(SAY_PREFIX) && !id.endsWith(DECLARE_SUFFIX) && !(INTERNAL as readonly string[]).includes(id) && !said.has(id));
}

/* ---------- what a spoken line means ---------- */

export interface Match { command: JamesCommand; args: string[] }

const LEAD = /^(?:(?:hey|hi|ok|okay)[ ,]+)?(?:amber[ ,]+)?(?:(?:please|can you|could you|would you)[ ,]+)?/i;
const VERB = /^(?:open|show(?: me)?|press|tap|click|push|hit|choose|pick|go to)\s+/i;
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function patternOf(say: string): RegExp {
  const parts = say.split(/(\{[ab]\})/).filter(Boolean);
  const last = parts.reduce((at, p, i) => (/^\{[ab]\}$/.test(p) ? i : at), -1);
  return new RegExp(`^${parts.map((p, i) => (/^\{[ab]\}$/.test(p) ? (i === last ? '(.+)' : '(.+?)') : esc(p).replace(/ /g, '\\s+'))).join('')}$`, 'i');
}

/**
 * The command a line asks for: its exact name first; then a command that takes words ("rename file a to b"); then the
 * command whose name holds every word he said (the shortest name wins); then the same without a leading "open",
 * "press" or "tap". null = nothing in the list is called that.
 */
export function match(text: string, commands: readonly JamesCommand[], ctx: ListContext = {}): Match | null {
  const raw = text.trim().replace(LEAD, '').replace(/[.!?]+$/, '').trim();
  const w = norm(raw);
  if (!w) return null;
  const plain = commands.filter((c) => !takesWords(c));
  const exact = plain.find((c) => c.say.some((s) => norm(s) === w));
  if (exact) return { command: exact, args: [] };
  for (const c of commands) for (const s of c.say) {
    if (!s.includes('{')) continue;
    const m = patternOf(s).exec(raw);
    if (!m) continue;
    const args = m.slice(1).map((x) => x.trim());
    if (c.lookup) {
      const list = c.lookup === 'theme' ? (ctx.themes ?? []).map((t) => ({ id: t.id, name: t.name })) : (ctx.tabs ?? []).map((t) => ({ id: t.id, name: t.label }));
      const hit = list.find((x) => norm(x.name) === norm(args[0]!) || x.id === args[0]) ?? list.find((x) => norm(x.name).split(' ').includes(norm(args[0]!)));
      if (!hit) continue;
      args[0] = hit.id;
    }
    return { command: c, args };
  }
  const asked = w.split(' ');
  const fits = plain
    .flatMap((c) => c.say.map((s) => ({ c, name: norm(s) })))
    .filter(({ name }) => asked.every((x) => name.split(' ').includes(x)))
    .sort((a, b) => a.name.length - b.name.length);
  if (fits[0]) return { command: fits[0].c, args: [] };
  // "open Summer", "press Save", "tap Dismiss": the thing's own name, without the word for pressing it
  const bare = raw.replace(VERB, '');
  return bare !== raw && bare.trim() ? match(bare, commands, ctx) : null;
}

/** The command string a match runs (`{a}`, `{b}` filled). */
export function runOf(m: Match): string {
  return (m.command.run ?? '').replace(/\{([ab])\}/g, (_, k: string) => m.args[k === 'a' ? 0 : 1] ?? '').replace(/:+$/, '');
}

/** Press what a page command names: a field gets the cursor, everything else the click a tap gives it. */
export function press(node: VoiceNode): boolean {
  const tag = tagOf(node);
  const type = attr(node, 'type');
  const typing = tag === 'textarea' || tag === 'select' || (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'file'].includes(type)) || ['textbox', 'searchbox', 'combobox'].includes(attr(node, 'role'));
  if (node.getAttribute('disabled') !== null || attr(node, 'aria-disabled') === 'true') return false;
  if (typing && node.focus) { node.focus(); return true; }
  if (!node.click) return false;
  node.click();
  return true;
}

/* ================================================================== in James's app only */

const MODULE = 'ai.amberx.axf.console.hub-landing';
const TITLE = 'Voice commands';
/** The most commands kept for the mic at once (a gallery of thousands never floods the command list). */
const MAX_MIC = 600;
const SYNC_MS = 250;

export interface CommandsHost {
  /** Ask before something that deletes: the app's own question box. false = it couldn't ask (then nothing runs). */
  ask(text: string, action: string): boolean;
  /** The page (the document's body), read again on every sync. */
  root?: () => VoiceNode | null;
}

let started = false;

/** James's own command list on this page (once; jamesContextMenu.tsx calls it when the page is his app). */
export function startJamesCommands(rt: AxfRuntime, host: CommandsHost): void {
  if (started) return;
  started = true;
  const root = host.root ?? (() => (typeof document === 'undefined' ? null : (document.body as unknown as VoiceNode)));
  const declared: Record<string, Declared[]> = {};
  const asked = new Set<string>();
  const warned = new Set<VoiceNode>();
  const mic = new Map<string, () => void>();

  const context = (): ListContext => {
    const acts = rt.actions.list();
    const themes = (rt.registry.list('color-theme') as { id: string; name?: string; tags?: string[] }[]).filter((t) => t.tags?.includes('james') || t.tags?.some((x) => x.startsWith('app:axhub-james'))).map((t) => ({ id: t.id, name: (t.name ?? t.id).replace(/^James's hub\s+/i, '') }));
    const tabs = rt.settings.listTabs().map((t) => ({ id: t.id, label: t.label }));
    const widgets = acts.filter((a) => a.id.endsWith('.hub-widget')).map((a) => ({ id: a.id.slice(0, -'.hub-widget'.length), label: (a.meta.label ?? '').split(':')[0]!.trim() })).filter((x) => x.label);
    return { themes, tabs, widgets, declared };
  };
  /** Plugins that declare their commands: each is asked once (and again if it comes back after being switched off). */
  const askPlugins = () => {
    const there = new Set(rt.actions.list().map((a) => a.id).filter((id) => id.endsWith(DECLARE_SUFFIX) && isOwn(id)));
    for (const id of [...asked]) if (!there.has(id)) asked.delete(id);
    for (const id of there) if (!asked.has(id)) { asked.add(id); rt.dispatch(id); }
  };
  const listNow = (): { page: PageCommands; all: JamesCommand[]; ctx: ListContext } => {
    askPlugins();
    const ctx = context();
    const page = pageCommands(root());
    return { page, all: [...page.commands, ...commandList(rt.actions.list(), ctx)], ctx };
  };

  const run = (m: Match): boolean => {
    const c = m.command;
    const name = c.say[0]!;
    if (c.node) {
      if (c.risky) return host.ask(`${name}?`, `mcpjames.press:${c.id}`) || (rt.toast(`${name} deletes something: tap it yourself.`, 'warning', TITLE), false);
      if (!press(c.node)) { rt.toast(`${name} can't be pressed right now.`, 'warning', TITLE); return false; }
      return true;
    }
    const action = runOf(m);
    if (c.risky) return host.ask(`${afterHead(name).replace(/\{a\}/g, m.args[0] ?? '').replace(/\{b\}/g, m.args[1] ?? '')}?`, action) || (rt.toast('That deletes something: do it on the page yourself.', 'warning', TITLE), false);
    return rt.dispatch(action);
  };
  const say = (text: string): boolean => {
    const { all, ctx } = listNow();
    const m = match(text, all, ctx);
    if (!m) { rt.toast(`Nothing here is called "${text.trim()}". Say "what can I say" for the list.`, 'warning', TITLE); return false; }
    return run(m);
  };

  /** One command per name that can be said right now, for the mic (it matches spoken words against labels). */
  const sync = () => {
    const { page, all } = listNow();
    for (const n of page.unnamed) if (!warned.has(n)) { warned.add(n); rt.terminal.warn('voice', `no voice command: a <${tagOf(n)}> with no name (give it a label)${n.id ? ` #${n.id}` : ''}`); }
    const want = new Map<string, JamesCommand>();
    for (const c of all) {
      if (want.size >= MAX_MIC) break;
      // a command of his plugins with only its own label is heard as it is; one that takes words can't be a fixed label
      if (takesWords(c) || (c.from === 'command' && !NAMES[c.run ?? ''])) continue;
      for (const s of c.from === 'command' ? NAMES[c.run ?? ''] ?? [] : c.say) if (!want.has(keyOf(s))) want.set(keyOf(s), { ...c, say: [s] });
    }
    for (const [key, off] of mic) if (!want.has(key)) { off(); mic.delete(key); }
    for (const [key, c] of want) {
      if (mic.has(key)) continue;
      const name = c.say[0]!;
      mic.set(key, rt.actions.register(`${SAY_PREFIX}${key}`, () => { say(name); }, { label: c.risky ? `${name} (asks first)` : name, effect: c.confirms ? 'destructive' : c.risky ? 'navigate' : 'write', searchable: false, module: MODULE }));
    }
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const soon = () => { if (timer) return; timer = setTimeout(() => { timer = null; sync(); }, SYNC_MS); };

  rt.actions.register('mcpjames.say', (parts) => { say(parts.join(':')); }, { label: "James's hub: run what he said (the words)", params: true, effect: 'write', module: MODULE });
  rt.actions.register('mcpjames.press', ([id = '']) => {
    const c = pageCommands(root()).commands.find((x) => x.id === id);
    if (!c?.node || !press(c.node)) rt.toast("That isn't on the screen any more.", 'warning', TITLE);
  }, { label: "James's hub: press something on the page without asking (its command key)", params: true, effect: 'destructive', module: MODULE });
  rt.actions.register('mcpjames.voice', (_parts, ctx) => {
    const parse = (): { plugin?: unknown; commands?: unknown } | null => { try { return JSON.parse(ctx.payload ?? 'null') as { plugin?: unknown; commands?: unknown } | null; } catch { return null; } };
    const doc = parse();
    if (!doc || typeof doc.plugin !== 'string' || !Array.isArray(doc.commands)) { rt.terminal.warn('voice', 'mcpjames.voice needs a payload: { plugin, commands: [{ say, run }] }'); return; }
    declared[doc.plugin] = (doc.commands as Declared[]).filter((d) => d && typeof d.run === 'string' && (typeof d.say === 'string' || Array.isArray(d.say)));
    soon();
  }, { label: "James's hub: a plugin declares its voice commands (payload: { plugin, commands: [{ say, run, risky? }] })", params: true, effect: 'write', module: MODULE });
  rt.actions.register('mcpjames.commands', () => {
    const names = listNow().all.map((c) => c.say[0]!);
    rt.terminal.log('voice', `${names.length} things to say: ${names.join(' · ')}`);
    rt.toast(`${names.length} things you can say here. Try: ${names.slice(0, 6).join(', ')}.`, 'info', TITLE);
  }, { label: "James's hub: what can I say", effect: 'read', module: MODULE });
  rt.actions.register('mcpjames.sweep', () => {
    const { page } = listNow();
    const missing = unnamedCommands(rt.actions.list(), context());
    for (const id of missing) rt.terminal.warn('voice', `no voice command: ${id}`);
    const n = page.unnamed.length + missing.length;
    rt.toast(n ? `${n} thing${n === 1 ? '' : 's'} here can't be said yet (listed in the log).` : 'Everything here can be said.', n ? 'warning' : 'success', TITLE);
  }, { label: "James's hub: check that everything on the page has a voice command", effect: 'read', module: MODULE });

  sync();
  // the page changes (a file comes in, a dialog opens, a plugin is switched on): the list follows it
  const doc = typeof document === 'undefined' ? null : document;
  if (doc?.body && typeof MutationObserver !== 'undefined') new MutationObserver(soon).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'hidden', 'aria-hidden', 'title'] });
  rt.settings.subscribe(soon);
  rt.terminal.log('libraries', "James's hub: its own voice commands (everything on the page by name, his plugins' commands; none of the Dev Console's)");
}
