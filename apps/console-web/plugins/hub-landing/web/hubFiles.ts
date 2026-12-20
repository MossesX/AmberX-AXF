/**
 * What this plugin knows about James's Files (the Files plugin) without importing it: the Files page's view id (a
 * console address, reached through rt.navigate) and how sizes are written. Buttons that lead to Files show only while
 * that page is there, so turning Files off leaves no dead button behind.
 */
import type { AxfRuntime } from '@console/axf/core';
import { pluginApi } from '@console/plugins';

export const FILES_VIEW = 'mcp-files';

/** True while the Files page is installed and on. */
export const filesOn = (rt: AxfRuntime): boolean => FILES_VIEW in rt.uiRenderers.views;

export interface FileRow { name: string; size: number; modified: string; type: string }
export interface Storage { files: number; stored: number; pending: number; used: number; quota: number; warnPercent: number; left: number | null; level: 'ok' | 'warn' | 'full'; free: number }

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(n || 0))} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/* ---------- Brett's access to James's hub, from his own console (server/hub_files.py, james_router) ---------- */

export interface JamesStatus { configured: boolean; url: string; reachable: boolean; storage?: Storage; error?: string }
export interface JamesAlbum { id: string; name: string; count?: number; photos?: number; videos?: number; private?: boolean; hasPin?: boolean; locked?: boolean }
export interface JamesGallery { albums: JamesAlbum[]; unsorted: JamesAlbum }

const james = pluginApi('hub-landing', "James's hub", { tokenHome: 'Home → Console token' });

/** Brett's console reaching James's pages container with its own token: no password or code from James. */
export const jamesApi = {
  status: () => james.call<JamesStatus>('james'),
  files: (sort = 'newest') => james.call<{ files: FileRow[]; storage: Storage }>(`james/files?sort=${encodeURIComponent(sort)}`),
  gallery: () => james.call<JamesGallery>('james/gallery'),
  landing: () => james.call<{ landing: Record<string, unknown> }>('james/landing'),
  saveLanding: (patch: Record<string, unknown>) => james.put<{ landing: Record<string, unknown> }>('james/landing', patch),
  setStorage: (patch: { quotaBytes?: number; warnPercent?: number }) => james.put<{ storage: Storage }>('james/storage', patch),
};

const GB = 1024 ** 3;
/** A cap typed in GB ("" or 0 = no cap) as bytes, or null when it isn't a number. */
export function capBytes(gb: string): number | null {
  const t = gb.trim();
  if (!t) return 0;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * GB) : null;
}
export const capGb = (bytes: number): string => (bytes > 0 ? String(Math.round((bytes / GB) * 100) / 100) : '');
