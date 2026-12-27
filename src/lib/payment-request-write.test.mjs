import test from 'node:test';
import assert from 'node:assert/strict';
import { releasedDraftApprovalStatus, isRetryablePaymentWriteError, paymentWriteErrorMessage } from './payment-request-write-policy.ts';

test('released draft status follows the saved approval route', () => {
  assert.equal(releasedDraftApprovalStatus({ total_steps: 3, current_step_order: 3, current_approver_user_id: 'u1' }), 'PENDING');
  assert.equal(releasedDraftApprovalStatus({ total_steps: 3, current_approver_role_ids: [] }), 'NO_APPROVER_CONFIGURED');
  assert.equal(releasedDraftApprovalStatus({ current_step_order: 2, current_approver_role_id: 'r1' }), 'APPROVED');
  assert.equal(releasedDraftApprovalStatus({ current_step_order: 1, current_approver_role_id: 'r1' }), 'PENDING');
});

test('timeout errors are rewritten as a retryable save failure', () => {
  assert.equal(isRetryablePaymentWriteError(new Error('canceling statement due to statement timeout')), true);
  assert.match(paymentWriteErrorMessage(new Error('canceling statement due to statement timeout'), 'fallback'), /timed out/);
  assert.equal(paymentWriteErrorMessage(new Error('Select a supported payment method.'), 'fallback'), 'Select a supported payment method.');
});
