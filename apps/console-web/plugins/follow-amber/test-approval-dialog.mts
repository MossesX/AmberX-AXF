// @ts-nocheck: a Node test, not part of the console's build
/**
 * reconcileApprovalDialog (web/approvalDialogState.ts): the approval pop-up is open only while a live pending approval
 * backs it. The helper imports nothing, so this runs under plain node (test.mts runs it; so does CI's test.mts glob).
 *
 *   node --experimental-strip-types apps/console-web/plugins/follow-amber/test-approval-dialog.mts
 */
import assert from 'node:assert/strict';
import { approvalDialogField, reconcileApprovalDialog } from './web/approvalDialogState.ts';

let n = 0;
const t = (name: string, f: () => void) => { try { f(); n++; } catch (e) { console.error(`✗ ${name}`); throw e; } };
const A = { id: 'a-1' };
const B = { id: 'b-2' };
const C = { id: 'c-3' };

t('open with none pending → closed', () => {
  const r = reconcileApprovalDialog({ open: true, approvalId: 'a-1' }, []);
  assert.deepEqual(r, { open: false, approvalId: null, pendingCount: 0, status: 'closed', close: true, switched: false });
  assert.equal(reconcileApprovalDialog(true, []).close, true, 'a bare open flag with nothing pending closes too');
});

t('shown one resolved and another pending → switches to the other', () => {
  const r = reconcileApprovalDialog({ open: true, approvalId: 'a-1' }, [B, C]);
  assert.deepEqual(r, { open: true, approvalId: 'b-2', pendingCount: 2, status: 'open', close: false, switched: true });
});

t('shown one resolved and none left → closed', () => {
  const r = reconcileApprovalDialog({ open: true, approvalId: 'a-1' }, []);
  assert.equal(r.open, false);
  assert.equal(r.close, true);
  assert.equal(r.approvalId, null);
  assert.equal(r.status, 'closed');
});

t('still pending → stays', () => {
  const r = reconcileApprovalDialog({ open: true, approvalId: 'b-2' }, [A, B]);
  assert.deepEqual(r, { open: true, approvalId: 'b-2', pendingCount: 2, status: 'open', close: false, switched: false });
});

t('failed read → unknown, never open, and the pop-up is not closed on a guess', () => {
  for (const pending of [null, undefined]) {
    const r = reconcileApprovalDialog({ open: true, approvalId: 'a-1' }, pending);
    assert.deepEqual(r, { open: false, approvalId: null, pendingCount: 0, status: 'unknown', close: false, switched: false });
  }
  assert.equal(reconcileApprovalDialog({ open: false }, null).status, 'unknown');
});

t('not open → closed, whatever is pending (the count is still told)', () => {
  assert.deepEqual(reconcileApprovalDialog({ open: false, approvalId: 'a-1' }, [A, B]), { open: false, approvalId: null, pendingCount: 2, status: 'closed', close: false, switched: false });
  assert.equal(reconcileApprovalDialog(null, [A]).open, false);
  assert.equal(reconcileApprovalDialog(undefined, []).close, false, 'nothing was open, so nothing closes');
});

t('open without a named approval → shows the first pending one (not a switch)', () => {
  const r = reconcileApprovalDialog({ open: true, approvalId: '' }, [B, A]);
  assert.deepEqual(r, { open: true, approvalId: 'b-2', pendingCount: 2, status: 'open', close: false, switched: false });
  assert.equal(reconcileApprovalDialog(true, ['x-9']).approvalId, 'x-9', 'ids as plain strings work too');
});

t('ids are counted once and bad entries are ignored', () => {
  const r = reconcileApprovalDialog({ open: true, approvalId: 'a-1' }, [A, A, { id: '' }, {} as never, B]);
  assert.equal(r.pendingCount, 2);
  assert.equal(r.approvalId, 'a-1');
  assert.equal(reconcileApprovalDialog(true, [{ id: '' }]).close, true, 'only bad entries = nothing pending');
});

t('pure: the inputs are left alone', () => {
  const shown = Object.freeze({ open: true, approvalId: 'a-1' });
  const pending = Object.freeze([Object.freeze({ ...B })]);
  assert.equal(reconcileApprovalDialog(shown, pending).approvalId, 'b-2');
});

t('the state field carries {open, approvalId, pendingCount} and the status, nothing that decides', () => {
  assert.deepEqual(approvalDialogField(reconcileApprovalDialog({ open: true, approvalId: 'a-1' }, [A])), { open: true, approvalId: 'a-1', pendingCount: 1, status: 'open' });
  assert.deepEqual(approvalDialogField(reconcileApprovalDialog({ open: true, approvalId: 'a-1' }, null)), { open: false, approvalId: null, pendingCount: 0, status: 'unknown' });
});

console.log(`✓ follow amber approval dialog — ${n} checks`);
