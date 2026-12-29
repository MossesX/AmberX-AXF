/**
 * tips-list@1: what a tip is, as data, and the check a build fails on (desktop-tips@1 shows them, `desktop-tips.ts`).
 *
 * A tip is one plain line with an icon, what Show me does, who it is for, where it works and what it needs. The
 * desktop has its own; an app or a plugin lists its own in its manifest (`tips`, amberx-app@1 and amberx-plugin@1):
 * `shippedTips` takes them as the desktop's, `manifestTipProblems` is what a manifest's check says about them, and
 * `tipFindings` names every tip without plain words, with an icon the packs lack, that names a command that does
 * not exist, or says something can be said out loud that nothing answers to.
 *
 * Pure, and it imports nothing: the plugin contract and the app manifest check read it. Kotlin twin deferred
 * (Android on hold, spec/PORTING.md).
 */

export const TIPS_LIST_FRAME = 'tips-list@1';

export const TIP_WHERE = Object.freeze(['app', 'browser'] as const);
export type TipWhere = (typeof TIP_WHERE)[number];
export const TIP_FOR = Object.freeze(['everybody', 'owner'] as const);
export type TipFor = (typeof TIP_FOR)[number];
/** Whose desktop it is: the owner's, or a user's. */
export type TipPerson = 'owner' | 'user';
/** The desktop's menus a tip's Show me can open in place of running a command. */
export const TIP_MENUS = Object.freeze(['desktop', 'dock'] as const);
export type TipMenu = (typeof TIP_MENUS)[number];
/** The settings a tip can depend on (it shows only while that one is on). */
export const TIP_SETTINGS = Object.freeze(['tripleTap'] as const);
export type TipSetting = (typeof TIP_SETTINGS)[number];

/** What a tip needs before it may show. Everything named must be there. */
export interface TipNeeds {
  /** commands this desktop has, by full id (`amberx.dock.settings`, `notes.new`) */
  commands?: string[];
  /** features the phone app announces over the bridge (`leave`, `opens`) */
  features?: string[];
  /** apps or plugins installed on this desktop */
  apps?: string[];
  /** at least one app or plugin on this desktop, whichever (a tip about icons says nothing on an empty desktop) */
  anApp?: boolean;
  /** a touch screen (true) or a device without one (false) */
  touch?: boolean;
  /** a setting of the person's that is on */
  setting?: TipSetting;
}
/** What Show me does: runs a command, or opens one of the desktop's menus where the tip says to hold. */
export type TipShow = { label?: string; command: string; args?: Record<string, unknown> } | { label?: string; menu: TipMenu };

export interface DeskTip {
  /** lower case letters, digits and dashes; one an app or plugin ships becomes `<its id>.<id>` */
  id: string;
  /** one plain line */
  text: string;
  /** the same line for a device without a touch screen, where it is done another way (a right-click for a hold) */
  mouse?: string;
  /** a glyph of the icon pack */
  icon: string;
  show?: TipShow;
  /** who it is for; none = everybody */
  for?: TipFor;
  /** where it works; none = both */
  where?: TipWhere[];
  needs?: TipNeeds;
  /** one of the few that always come first */
  important?: boolean;
  /** what the line says can be said out loud: each must be something this desktop answers to (the check) */
  say?: string[];
  /** the app or plugin that shipped it (set by `shippedTips`; none = the desktop's own) */
  owner?: string;
  /** an app's own plugins: a tip an app ships may run their commands too (set by `shippedTips`) */
  family?: string[];
}

/** The glyphs every icon pack has (the framework's packs ship these twelve): a tip's icon is one of them. */
export const TIP_ICONS = Object.freeze(['bell', 'check', 'grid', 'home', 'layers', 'menu', 'package', 'plus', 'search', 'settings', 'star', 'x'] as const);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isWords = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);
export const TIP_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;

/* ================================================================== tips an app or plugin ships */

/**
 * The tips a manifest lists (`tips`), as the desktop takes them: each id becomes `<owner>.<id>`, it is marked as that
 * owner's (so it shows only while the owner is installed), it may run only a command of its own owner, and it is never
 * one of the few that come first. What is not a tip is left out here and named by `tipFindings`. Pure.
 */
export function shippedTips(owner: string, manifest: unknown): DeskTip[] {
  const list = isObj(manifest) && Array.isArray(manifest.tips) ? manifest.tips : [];
  const out: DeskTip[] = [];
  for (const raw of list) {
    if (!isObj(raw) || typeof raw.id !== 'string' || !TIP_ID_RE.test(raw.id) || !isWords(raw.text)) continue;
    const show = isObj(raw.show) && typeof raw.show.command === 'string' ? { command: raw.show.command, ...(isObj(raw.show.args) ? { args: raw.show.args } : {}), ...(isWords(raw.show.label) ? { label: raw.show.label } : {}) } : null;
    const needs = isObj(raw.needs) ? raw.needs : {};
    out.push({
      id: `${owner}.${raw.id}`, text: raw.text.trim(), ...(isWords(raw.mouse) ? { mouse: raw.mouse.trim() } : {}), icon: typeof raw.icon === 'string' ? raw.icon : '',
      ...(show ? { show } : {}), ...(raw.for === 'owner' ? { for: 'owner' as const } : {}),
      ...(Array.isArray(raw.where) ? { where: raw.where.filter((w): w is TipWhere => (TIP_WHERE as readonly unknown[]).includes(w)) } : {}),
      needs: {
        ...(strings(needs.commands).length ? { commands: strings(needs.commands) } : {}), ...(strings(needs.features).length ? { features: strings(needs.features) } : {}),
        ...(strings(needs.apps).length ? { apps: strings(needs.apps) } : {}), ...(typeof needs.touch === 'boolean' ? { touch: needs.touch } : {}), ...(needs.anApp === true ? { anApp: true } : {}),
      },
      ...(strings(raw.say).length ? { say: strings(raw.say) } : {}), owner,
      ...(isObj(manifest) && strings(manifest.plugins).length ? { family: strings(manifest.plugins) } : {}),
    });
  }
  return out;
}

/* ================================================================== the check */

export interface TipFinding { tip: string; problem: string }

/**
 * What is wrong with a set of tips (empty = nothing): the check a build fails on. `commands` are the full ids of
 * every command the tips may name (the owner's console has them all); `answers` says whether something answers to a
 * spoken example. A tip an app or plugin shipped may name only commands of its own. Pure.
 */
export function tipFindings(tips: readonly unknown[], o: { commands: ReadonlySet<string> | readonly string[]; answers?: (said: string) => boolean; icons?: readonly string[] }): TipFinding[] {
  const out: TipFinding[] = [];
  const has = o.commands instanceof Set ? o.commands : new Set(o.commands as readonly string[]);
  const icons = o.icons ?? TIP_ICONS;
  const ids = new Set<string>();
  tips.forEach((raw, i) => {
    const t = (isObj(raw) ? raw : {}) as Partial<DeskTip> & Record<string, unknown>;
    const name = typeof t.id === 'string' && t.id ? t.id : `#${i + 1}`;
    const add = (problem: string) => out.push({ tip: name, problem });
    const local = typeof t.id === 'string' ? (t.owner && t.id.startsWith(`${t.owner}.`) ? t.id.slice(t.owner.length + 1) : t.id) : '';
    if (!TIP_ID_RE.test(local)) add('its id must be lower case letters, digits and dashes');
    else if (ids.has(name)) add('its id is there twice');
    ids.add(name);
    for (const [key, text] of [['text', t.text], ...(t.mouse !== undefined ? [['mouse', t.mouse]] : [])] as Array<[string, unknown]>) {
      if (!isWords(text)) { add(`${key} must be one plain line`); continue; }
      if (/[\r\n]/.test(text)) add(`${key} must be one line`);
      if (text.length > 160) add(`${key} is ${text.length} characters: a tip is one short line (160 at most)`);
    }
    if (typeof t.icon !== 'string' || !icons.includes(t.icon)) add(`its icon "${String(t.icon ?? '')}" is not a glyph every icon pack has (${icons.join(', ')})`);
    if (t.for !== undefined && !(TIP_FOR as readonly unknown[]).includes(t.for)) add(`for is one of ${TIP_FOR.join(', ')}`);
    if (t.where !== undefined && (!Array.isArray(t.where) || !t.where.length || t.where.some((w) => !(TIP_WHERE as readonly unknown[]).includes(w)))) add(`where lists ${TIP_WHERE.join(' or ')}`);
    const mayName = (id: string) => !t.owner || [t.owner, ...strings(t.family)].some((own) => id.startsWith(`${own}.`));
    const named: string[] = [...(isObj(t.needs) ? strings(t.needs.commands) : [])];
    if (t.show !== undefined) {
      const s = t.show as Record<string, unknown>;
      if (typeof s?.command === 'string') {
        named.push(s.command);
        if (!mayName(s.command)) add(`Show me runs "${s.command}", which is not a command of ${t.owner}: a shipped tip runs only its owner's own`);
      } else if (!(TIP_MENUS as readonly unknown[]).includes(s?.menu) || t.owner) add(`Show me runs a command${t.owner ? '' : `, or opens one of the desktop's menus (${TIP_MENUS.join(', ')})`}`);
    }
    for (const id of new Set(named)) if (!has.has(id)) add(`it names the command "${id}", which does not exist`);
    if (isObj(t.needs) && t.needs.setting !== undefined && !(TIP_SETTINGS as readonly unknown[]).includes(t.needs.setting)) add(`needs.setting is one of ${TIP_SETTINGS.join(', ')}`);
    for (const said of strings(t.say)) {
      if (o.answers && !o.answers(said)) add(`it says "${said}" can be said out loud, and nothing answers to it`);
      if (isWords(t.text) && !t.text.toLowerCase().includes(said.toLowerCase())) add(`its example "${said}" is not in its words`);
    }
  });
  return out;
}

/**
 * What is wrong with the tips a manifest lists (empty = nothing, or it lists none): what an app's or a plugin's
 * manifest check says. `commands` are the full ids of the commands its tips may name (its own; an app's plugins').
 * With none given, only what the tips themselves say is checked. Pure.
 */
export function manifestTipProblems(owner: string, manifest: unknown, commands?: readonly string[]): string[] {
  if (!isObj(manifest) || manifest.tips === undefined) return [];
  if (!Array.isArray(manifest.tips)) return ['tips is a list'];
  const out: string[] = [];
  manifest.tips.forEach((raw, i) => {
    if (!isObj(raw) || typeof raw.id !== 'string' || !TIP_ID_RE.test(raw.id) || !isWords(raw.text)) out.push(`tip ${i + 1}: a tip has an id (lower case letters, digits and dashes), one plain line of text and an icon`);
    else if (raw.important !== undefined) out.push(`tip "${raw.id}": only the desktop's own tips come first (important is not an app's or a plugin's to say)`);
    else if (raw.show !== undefined && !(isObj(raw.show) && typeof raw.show.command === 'string')) out.push(`tip "${raw.id}": Show me runs a command of its own (show: { command })`);
  });
  const shipped = shippedTips(owner, manifest);
  const named = shipped.flatMap((t) => [...(t.needs?.commands ?? []), ...(t.show && 'command' in t.show ? [t.show.command] : [])]);
  for (const f of tipFindings(shipped, { commands: commands ?? named })) out.push(`tip "${f.tip}": ${f.problem}`);
  return out;
}
