export const NOTIFICATION_STORE_CONTRACT: 'notification-store@1';
export const NOTIFICATIONS_DOC: 'notifications.json';
export const NOTIFICATIONS_MANIFEST_KEY: 'notifications';
export const NOTIFICATION_TYPES_MAX: number;
export const NOTIFICATION_TYPE_KEYS: readonly string[];

/** A notification type as an app's manifest lists it. */
export interface NotificationTypeSpec { id: string; label: string; hint?: string; default?: boolean }
/** A notification type, checked: `default` = on or off until it is picked. */
export interface NotificationType { id: string; label: string; hint: string; default: boolean }

/** The app's own part of the store on axHub, by path. */
export interface NotificationStoreBackend {
  value(rel: string, fallback?: unknown): Promise<unknown>;
  set(rel: string, data: unknown): Promise<unknown>;
  delete(rel: string): Promise<unknown>;
}

export interface NotificationStore {
  readonly contract: typeof NOTIFICATION_STORE_CONTRACT;
  types(): NotificationType[];
  values(): Promise<Record<string, boolean>>;
  allowed(typeId: string): Promise<boolean>;
  set(typeId: string, on: boolean): Promise<Record<string, boolean>>;
  reset(): Promise<Record<string, boolean>>;
  saved(): Promise<boolean>;
  clear(): Promise<void>;
}

export function notificationTypeProblems(raw: unknown): string[];
export function notificationTypesOf(manifest: unknown): NotificationType[];
export function notificationValues(types: readonly NotificationType[], saved: unknown): Record<string, boolean>;
export function notificationRows(types: readonly NotificationType[], values: unknown): Record<string, boolean>;
export function notificationAllowed(types: readonly NotificationType[], saved: unknown, typeId: string): boolean;
export function createNotificationStore(o: { store: NotificationStoreBackend; types: unknown | (() => unknown) }): NotificationStore;
