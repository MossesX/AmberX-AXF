/**
 * What this plugin knows about James's Files (the Files plugin) without importing it: the Files page's view id (a
 * console address, reached through rt.navigate) and how sizes are written. Buttons that lead to Files show only while
 * that page is there, so turning Files off leaves no dead button behind.
 */
import type { AxfRuntime } from '@console/axf/core';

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
