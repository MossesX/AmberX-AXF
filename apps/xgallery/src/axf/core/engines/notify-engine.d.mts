/** Types for notify-engine.mjs (notify-engine@1): the one notification engine. Each app says what happened; the engine shows it. */

import type { AssetMaps } from './asset-map.mjs';
import type { NotificationStoreBackend } from './notification-store.mjs';

export const NOTIFY_ENGINE_CONTRACT: 'notify-engine@1';

export type NotifyChannel = 'banner' | 'badge' | 'flag' | 'push' | 'sound' | 'vibrate';
export type NotifyKind = 'fyi' | 'fix' | 'alert';
export type NotifyWhy = 'shown' | 'off' | 'not_available' | 'invalid' | 'store_away' | 'no_channel' | 'failed';
export type NotifyChannelState = 'shown' | 'failed' | 'held';

export const NOTIFY_CHANNELS: readonly NotifyChannel[];
export const NOTIFY_KINDS: readonly NotifyKind[];
export const NOTIFY_KIND_CHANNELS: Readonly<Record<NotifyKind, readonly NotifyChannel[]>>;
export const NOTIFY_QUIET_CHANNELS: readonly NotifyChannel[];
export const NOTIFY_LIMITS: Readonly<{ title: number; body: number; url: number; ref: number; key: number }>;
export const NOTIFY_OPEN_MAX: number;
export const NOTIFY_WHY: readonly NotifyWhy[];
export const NOTIFY_WHY_TEXT: Readonly<Record<NotifyWhy, string>>;

/** One part of a look as the table lists it. */
export interface NotifyLookPartSpec { id: string; label: string; control?: string; element?: string; part?: string }
/** One look asset: the row registered in its map, and the channel that draws with it. */
export interface NotifyLookAsset {
  channel: 'banner' | 'badge' | 'flag'; map: string; id: string; label: string; owner: 'framework';
  control?: string; element?: string; parts: readonly NotifyLookPartSpec[]; holds: readonly string[];
}
export const NOTIFY_LOOK_ASSETS: readonly NotifyLookAsset[];
export const NOTIFY_LOOK_REFS: Readonly<Record<'banner' | 'badge' | 'flag', string>>;

/** The look a notice is drawn with, as the maps say now. */
export interface NotifyLook {
  /** `<map>:<id>`: what a skin names to change it */
  ref: string;
  /** false = the look is in no map (or the engine was given none) */
  mapped: boolean;
  tokens: readonly string[];
  parts: readonly { id: string; ref: string; label: string; tokens: readonly string[] }[];
  holds: readonly string[];
}

export function notifyLookEntries(): Array<Omit<NotifyLookAsset, 'channel'>>;
export function registerNotifyLooks(maps: AssetMaps): { ok: boolean; problems: string[]; refs: string[] };
export function notifyLook(maps: AssetMaps | null | undefined, channel: string): NotifyLook | null;
export function notifyLookProblems(maps: AssetMaps | null | undefined): string[];

/** What an app hands the engine: the type and the words. */
export interface NotifySend {
  app: string;
  /** a type id from the app's manifest (`notifications`) */
  type: string;
  title: string;
  body?: string;
  /** fyi (default, silent), fix (with sound), alert (sound, vibration, through quiet hours) */
  kind?: NotifyKind;
  /** an https link to open */
  url?: string;
  /** what it is about, in words the host can open ("plan p-123") */
  ref?: string;
  /** the thing it is about: a second notice with the same app, type and key takes the place of the first */
  key?: string;
}

/** A notification as shown. */
export interface Notice {
  id: string; app: string; appName: string; type: string; typeLabel: string; kind: NotifyKind;
  title: string; body: string; url: string; ref: string;
  /** ISO time it was shown */
  at: string;
  look: NotifyLook | null;
}
/** A notice as one channel gets it. */
export interface ChannelNotice extends Notice { channel: NotifyChannel }
export interface NotifyCounts { count: number; byApp: Record<string, number> }

export interface NotifyResult {
  shown: boolean;
  why: NotifyWhy;
  /** plain words for `why` */
  text: string;
  notice: Notice | null;
  channels: Readonly<Partial<Record<NotifyChannel, NotifyChannelState>>>;
}

export type NotifyEvent =
  | ({ event: 'shown'; notice: Notice } & NotifyCounts)
  | ({ event: 'dismissed' | 'cleared'; gone: string[] } & NotifyCounts);

export interface NotifyChannels {
  banner?(notice: ChannelNotice): unknown;
  flag?(notice: ChannelNotice): unknown;
  push?(notice: ChannelNotice): unknown;
  sound?(notice: ChannelNotice): unknown;
  vibrate?(notice: ChannelNotice): unknown;
  badge?(state: NotifyCounts & { look: NotifyLook | null }): unknown;
}

export interface NotifyCommand { id: string; label: string; phrases: string[]; run(args?: Record<string, unknown>): Promise<Record<string, unknown>> }

export interface NotifyEngine {
  readonly contract: typeof NOTIFY_ENGINE_CONTRACT;
  send(input: NotifySend): Promise<NotifyResult>;
  open(appId?: string): Notice[];
  count(): NotifyCounts;
  dismiss(id: string): Promise<boolean>;
  clear(appId?: string): Promise<number>;
  looks(): Record<'banner' | 'badge' | 'flag', NotifyLook | null>;
  problems(): string[];
  subscribe(fn: (event: NotifyEvent) => void): () => void;
  commands(): NotifyCommand[];
}

export function phoneNotifyArgs(notice: Notice): { kind: NotifyKind; title: string; notifyId: string; priority: 'normal' | 'high'; body?: string; url?: string };

export function createNotifyEngine(o: {
  apps: ((appId: string) => unknown) | Record<string, unknown>;
  store: (appId: string) => NotificationStoreBackend;
  channels?: NotifyChannels;
  maps?: AssetMaps | null;
  quiet?: () => boolean;
  now?: () => number;
}): NotifyEngine;
