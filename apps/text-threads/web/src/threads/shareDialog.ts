/// <reference types="vite/client" />
/**
 * The share dialog is built by another part of the app (src/share/ShareDialog.tsx). The glob finds it at build time:
 * when the file is not there the map is empty, the list hides its Share action and nothing else changes.
 */
import type { ComponentType } from 'react';
import type { ThreadShare } from './model';

export interface ShareDialogProps {
  threadId: string | number;
  threadName: string;
  share: ThreadShare | null;
  onClose: () => void;
  /** the share link was made, changed or revoked: the list reads the threads again */
  onChanged: () => void;
}
export type ShareDialogComponent = ComponentType<ShareDialogProps>;

type ShareModule = { default?: ShareDialogComponent; ShareDialog?: ShareDialogComponent };
const found = import.meta.glob('../share/ShareDialog.tsx') as Record<string, () => Promise<ShareModule>>;
const load = Object.values(found)[0];

export const hasShareDialog = !!load;

let loading: Promise<ShareDialogComponent> | null = null;
export function loadShareDialog(): Promise<ShareDialogComponent> {
  if (!load) return Promise.reject(new Error('Sharing is not part of this build.'));
  loading ??= load().then((m) => {
    const C = m.default ?? m.ShareDialog;
    if (!C) throw new Error('The share dialog has no component to show.');
    return C;
  }).catch((e) => { loading = null; throw e; });
  return loading;
}
