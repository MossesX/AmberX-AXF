/*
 * Passes: the pure part (no React, no console imports), shared by the web part and the plugin's self-test
 * (`hook-check.mts` replays it against the framework runtime).
 *
 * The on-screen hook is two framework widgets, no new asset type: an `action-button` (shield icon, action
 * `passes.open`) and a `counter` bound to `passes.active` (active veto passes + active axHub passes, hidden at zero).
 * Both are this plugin's own assets, attached to the console's banner (where app-wide buttons live: the console hides
 * its toolbar by default) with origin = the plugin id, so they move with the banner's Move and leave with the plugin.
 */

export const ID = 'ai.amberx.axf.console.passes-dialog';
export const FOLDER = 'passes-dialog';
export const DIALOG = 'passes';
export const ASSET_ID = 'passes';
/** Active passes (console veto passes + axHub timed passes), the count on the banner button. */
export const COUNTER = 'passes.active';
export const SIDES = ['right', 'left'] as const;
export type Side = (typeof SIDES)[number];
export const TABS = ['rules', 'passes'] as const;
export type Tab = (typeof TABS)[number];
export const isTab = (t: unknown): t is Tab => typeof t === 'string' && (TABS as readonly string[]).includes(t);
/** axHub's own Go pass page (Claude sessions that can't reach axHub wait for it). */
export const GO_PASS_URL = 'https://axhub.amberxai.com/#/go-pass';

export const ASSETS = [
  {
    $axf: 'asset@1', type: 'action-button', id: ASSET_ID, name: 'Passes', version: '0.1.0', author: 'Passes plugin',
    description: 'Opens the Passes dialog (approval rules and passes); attached to the banner by the Passes plugin.', tags: ['passes', 'veto', 'approval rules'],
    data: { icon: 'shield', label: 'Passes', action: 'passes.open', show: 'icon', tone: 'neutral', tooltip: 'Passes and approval rules' },
  },
  {
    $axf: 'asset@1', type: 'counter', id: ASSET_ID, name: 'Active passes', version: '0.1.0', author: 'Passes plugin',
    description: 'How many passes are on now (console veto passes + axHub timed passes), hidden at zero; attached next to the Passes button.', tags: ['passes', 'counter'],
    data: { counter: COUNTER, tone: 'warning', hideAtZero: true, max: 99, link: 'passes.open' },
  },
] as const;

export const sideOf = (v: unknown): Side => (v === 'left' ? 'left' : 'right');
export const showOf = (v: unknown) => v !== false;

/** What the runtime needs to offer (structural, so this file imports nothing). */
export interface BannerHost {
  registry: { register(raw: unknown, source: 'app', origin: string): unknown };
  attachToBanner(a: { type: string; id: string; at: 'left' | 'center' | 'right'; order?: number; origin: string; widget?: Record<string, unknown> }): unknown;
  detachFromBanner(keyOrOrigin: string): void;
}

/** Register the two assets and put them on the banner (or take them off when hidden). */
export function placeHook(rt: BannerHost, show: boolean, side: Side): void {
  for (const a of ASSETS) rt.registry.register(a, 'app', ID);
  rt.detachFromBanner(ID);
  if (!show) return;
  rt.attachToBanner({ type: 'action-button', id: ASSET_ID, at: side, order: 28, origin: ID, widget: { label: 'Passes', icon: 'shield', priority: 8, overflow: true, aliases: ['passes', 'veto passes', 'approval rules'] } });
  rt.attachToBanner({ type: 'counter', id: ASSET_ID, at: side, order: 29, origin: ID, widget: { label: 'Active passes', icon: 'shield', priority: 8, aliases: ['pass count'] } });
}

/* ---------------------------------------------------------------- passes */

/** One console veto pass (control-pass@1), as the runner lists it. */
export interface VetoPass { id: string; scope: string; label?: string; state: string; minutes: number; reason: string; requestedBy: string; requestedAt: string; approvedBy?: string; grantedAt?: string; expiresAt?: string; changes: number; text: string }
export interface VetoScope { id: string; label: string; targets: string[]; active: VetoPass | null; pending: VetoPass | null; text: string }
export interface VetoStatus { ok: boolean; items?: VetoScope[]; maxMinutes?: number; recent?: (VetoPass | null)[]; text?: string; message?: string }
export interface VetoAnswer { ok: boolean; text?: string; message?: string; code?: string; approval?: { required: boolean } }

/** One axHub timed pass (axHub decision 112, `/auth/api/passes`). */
export interface HubPass {
  id: string; service: string; tools: string[]; scope?: string[]; title: string; description: string; createdAt: string; expiresAt: string;
  active: boolean; secondsLeft: number; grantedBy: string; grantedVia: string; source?: { kind: string; label: string; session?: string };
  uses: number; lastUsedAt?: string; revokedAt?: string; revokedBy?: string; canExtend: boolean; canRevoke: boolean;
}
export interface HubPasses { active: HubPass[]; recent: HubPass[]; minutes: { min: number; max: number; presets: number[] }; now: string }

/** How many passes are on now: the count on the banner button. */
export function activeCount(veto: VetoStatus | null, hub: HubPasses | null): number {
  return (veto?.items ?? []).filter((s) => s.active).length + (hub?.active ?? []).filter((p) => p.active !== false).length;
}

/** m:ss or h:mm:ss left until `iso`. */
export function countdown(iso: string | undefined, now: number): string {
  const s = Math.max(0, Math.round(((iso ? Date.parse(iso) : now) - now) / 1000));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(sec).padStart(2, '0')}`;
}

/** What an axHub pass covers, in one line. */
export function hubCovers(p: Pick<HubPass, 'service' | 'tools' | 'scope'>): string {
  const scope = p.scope?.length ? ` · scope ${p.scope.join(', ')}` : '';
  return `${p.service}: ${p.tools?.length ? p.tools.join(', ') : 'every tool'}${scope}`;
}

/** A comma list typed by a person → its items, or null when empty. */
export function patternList(text: string): string[] | null {
  const xs = text.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
  return xs.length ? xs : null;
}

/** Minutes asked for, held to 1…max. */
export const clampMinutes = (minutes: unknown, max = 240): number => Math.min(Math.max(1, max), Math.max(1, Math.round(Number(minutes)) || 30));

/** "3 min ago" / "in 2 h". */
export function rel(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const d = Date.parse(iso) - now;
  if (!Number.isFinite(d)) return '';
  const a = Math.abs(d) / 60000;
  const t = a < 1 ? 'under a minute' : a < 60 ? `${Math.round(a)} min` : a < 48 * 60 ? `${Math.round(a / 60)} h` : `${Math.round(a / 1440)} d`;
  return d >= 0 ? `in ${t}` : `${t} ago`;
}

/* ---------------------------------------------------------------- the row menus (ctx.tsx draws them) */

/** A menu entry (structural: the framework's MenuItem, so this file imports nothing). */
export interface RowMenuItem { id: string; label?: string; icon?: string; action?: string; separator?: boolean }

const enc = encodeURIComponent;
const item = (id: string, label: string, icon: string, action: string): RowMenuItem => ({ id, label, icon, action } as RowMenuItem);
const sep = (id: string): RowMenuItem => ({ id, separator: true } as RowMenuItem);

/** The menu for a row descriptor (pure: the self-test reads it). */
export function rowMenu(row: string): RowMenuItem[] {
  const [kind = '', a = '', b = '', c = '', d = ''] = row.split('|');
  if (kind === 'rule' && a && b) {
    const n = Number(b); const off = c === '1'; const last = d === '1';
    return [
      item('edit', `Edit rule ${n}`, 'edit', `passes.rules.editor:${enc(a)}:${n}`),
      item('toggle', off ? `Turn rule ${n} on` : `Turn rule ${n} off`, off ? 'check' : 'pause', `passes.rules.${off ? 'on' : 'off'}:${enc(a)}:${n}`),
      ...(n > 1 ? [item('up', 'Move up', 'chevron-up', `passes.rules.move:${enc(a)}:${n}:${n - 1}`)] : []),
      ...(!last ? [item('down', 'Move down', 'chevron-down', `passes.rules.move:${enc(a)}:${n}:${n + 1}`)] : []),
      sep('sep-remove'),
      item('remove', `Remove rule ${n}…`, 'trash', `passes.ask:remove-rule:${enc(a)}:${n}`),
    ];
  }
  if (kind === 'veto' && a) return [item('revoke', 'End this pass…', 'x', `passes.ask:revoke-veto:${enc(a)}`)];
  if (kind === 'hub' && a) return b === '1' ? [item('revoke', 'End this pass…', 'x', `passes.ask:revoke-hub:${enc(a)}`)] : [];
  return [];
}

