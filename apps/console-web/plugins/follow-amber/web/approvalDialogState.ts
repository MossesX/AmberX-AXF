/**
 * Follow Amber (web): what the approval pop-up should be, given what is pending on axHub right now. Pure: no React, no
 * fetch, no imports, so the pop-up, the console-control state hook and the unit test (test-approval-dialog.mts) all
 * run the same rule.
 *
 * The pop-up is open only while a live pending approval backs it. Once the shown approval is approved, denied, expired
 * or run, it moves to the next pending one, or closes when none is left. A pending read that failed says nothing about
 * what is pending: the state is `unknown`, which is never reported as open.
 */

/** The pop-up as it is now: is it open, and which approval does it show ('' or null = none named). */
export interface ApprovalDialogShown { open: boolean; approvalId?: string | null }

/** A pending approval: only its id matters here. */
export type PendingApproval = string | { id: string };

export type ApprovalDialogStatus = 'open' | 'closed' | 'unknown';

export interface ApprovalDialogState {
  /** open and backed by a live pending approval */
  open: boolean;
  /** the pending approval the pop-up shows; null when closed or unknown */
  approvalId: string | null;
  /** how many approvals are pending (0 when unknown) */
  pendingCount: number;
  status: ApprovalDialogStatus;
  /** the pop-up was open and must close now (nothing pending backs it) */
  close: boolean;
  /** the shown approval was resolved and the pop-up moved to another pending one */
  switched: boolean;
}

const idOf = (p: PendingApproval): string => (typeof p === 'string' ? p : p && typeof p.id === 'string' ? p.id : '');

/**
 * Reconcile the pop-up with the pending approvals, in the order the pop-up shows them. `pending` is null when the read
 * failed.
 */
export function reconcileApprovalDialog(open: ApprovalDialogShown | boolean | null | undefined, pending: readonly PendingApproval[] | null | undefined): ApprovalDialogState {
  const shown: ApprovalDialogShown = typeof open === 'boolean' ? { open } : open ?? { open: false };
  if (!pending) return { open: false, approvalId: null, pendingCount: 0, status: 'unknown', close: false, switched: false };
  const ids = [...new Set(pending.map(idOf).filter(Boolean))];
  const pendingCount = ids.length;
  if (!shown.open) return { open: false, approvalId: null, pendingCount, status: 'closed', close: false, switched: false };
  if (!pendingCount) return { open: false, approvalId: null, pendingCount: 0, status: 'closed', close: true, switched: false };
  const current = shown.approvalId || '';
  if (current && ids.includes(current)) return { open: true, approvalId: current, pendingCount, status: 'open', close: false, switched: false };
  return { open: true, approvalId: ids[0]!, pendingCount, status: 'open', close: false, switched: current !== '' };
}

/** The read-only `approvalDialog` field of the plugin's state: {open, approvalId, pendingCount}. */
export const approvalDialogField = (s: ApprovalDialogState): { open: boolean; approvalId: string | null; pendingCount: number; status: ApprovalDialogStatus } =>
  ({ open: s.open, approvalId: s.approvalId, pendingCount: s.pendingCount, status: s.status });
