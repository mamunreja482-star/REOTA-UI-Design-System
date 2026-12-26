import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeApplicationPaymentState,
  computeSignedDue,
  getDueBadgePresentation,
} from '../shared/paymentLedger.js';
import { buildPaymentReconciliationReport } from '../shared/paymentReconciliation.js';
import {
  buildApplicationPaymentPatchFromLive,
  buildApplicationPaymentReconcilePatch,
} from '../server/firestoreRepo.js';

const ROOT = process.cwd();

test('computeSignedDue handles MCA-2026-27-000054 due, settled, overpaid, and decimal paise exactly', () => {
  const unpaid = computeSignedDue(70, 0);
  assert.deepEqual(unpaid, { fee: 70, paid: 0, dueAmount: 70, isOverpaid: false });

  const settled = computeSignedDue(70, 70);
  assert.deepEqual(settled, { fee: 70, paid: 70, dueAmount: 0, isOverpaid: false });

  const overpaid = computeSignedDue(70, 270);
  assert.deepEqual(overpaid, { fee: 70, paid: 270, dueAmount: -200, isOverpaid: true });

  const fractional = computeSignedDue(70.5, 20.25);
  assert.deepEqual(fractional, { fee: 70.5, paid: 20.25, dueAmount: 50.25, isOverpaid: false });
});

test('getDueBadgePresentation returns exact permanent red/emerald/amber Tailwind classes and labels', () => {
  const due = getDueBadgePresentation(70);
  assert.equal(due.tone, 'due');
  assert.equal(due.label, 'Due ₹70');
  assert.equal(due.className, 'bg-red-100 text-red-800 border-red-300 font-semibold');

  const settled = getDueBadgePresentation(0);
  assert.equal(settled.tone, 'settled');
  assert.equal(settled.label, 'Settled');
  assert.equal(settled.className, 'bg-emerald-100 text-emerald-800 border-emerald-300 font-medium');

  const overpaid = getDueBadgePresentation(-200);
  assert.equal(overpaid.tone, 'overpaid');
  assert.equal(overpaid.label, 'Due -200');
  assert.equal(overpaid.isOverpaid, true);
  assert.equal(overpaid.className, 'bg-amber-100 text-amber-900 border-amber-300 font-semibold');
});

test('computeApplicationPaymentState preserves non-negative balanceDue while exposing signed dueAmount and isOverpaid', () => {
  const app = {
    applicationNo: 'MCA-2026-27-000054',
    status: 'Submitted',
    serviceSnapshot: { customerChargeSnapshot: 70, serviceCostSnapshot: 20 },
  };
  const unpaidState = computeApplicationPaymentState({ application: app, payments: [], refunds: [], corrections: [] });
  assert.equal(unpaidState.balanceDue, 70);
  assert.equal(unpaidState.dueAmount, 70);
  assert.equal(unpaidState.isOverpaid, false);

  const overpaidState = computeApplicationPaymentState({
    application: app,
    payments: [{ transactionId: 'T1', applicationNo: app.applicationNo, amount: 270, verificationStatus: 'Confirmed' }],
    refunds: [],
    corrections: [],
  });
  assert.equal(overpaidState.balanceDue, 0);
  assert.equal(overpaidState.dueAmount, -200);
  assert.equal(overpaidState.isOverpaid, true);
});

test('Firestore payment patches persist signed dueAmount and isOverpaid', () => {
  const now = '2026-12-25T10:00:00.000Z';
  const unpaidPatch = buildApplicationPaymentPatchFromLive({
    liveData: { status: 'Submitted', grossBillAmount: 70, paidAmount: 0 },
    paymentAmount: 0,
    verificationStatus: 'Pending Verification',
    now,
  });
  assert.equal(unpaidPatch.dueAmount, 70);
  assert.equal(unpaidPatch.isOverpaid, false);

  const overpaidPatch = buildApplicationPaymentPatchFromLive({
    liveData: { status: 'Submitted', grossBillAmount: 70, paidAmount: 0 },
    paymentAmount: 270,
    verificationStatus: 'Confirmed',
    now,
  });
  assert.equal(overpaidPatch.dueAmount, -200);
  assert.equal(overpaidPatch.isOverpaid, true);

  const reconcileOverpaid = buildApplicationPaymentReconcilePatch({
    netPayable: 70,
    paidAmount: 270,
    balanceDue: 0,
    dueAmount: -200,
    isOverpaid: true,
    paymentStatus: 'Fully Paid',
    clearPromisesWhenPaid: true,
    now,
  });
  assert.equal(reconcileOverpaid.dueAmount, -200);
  assert.equal(reconcileOverpaid.isOverpaid, true);
  assert.equal(reconcileOverpaid.promisedPaymentDate, null);
});

test('Commit 3c payment reconciliation accepts persisted negative dueAmount for overpaid app without false mismatch', () => {
  const app = {
    applicationNo: 'MCA-2026-27-000099',
    customerId: 'MC-2026-001',
    status: 'Submitted',
    serviceSnapshot: { customerChargeSnapshot: 70, serviceCostSnapshot: 10 },
    netPayable: 70,
    paidAmount: 270,
    dueAmount: -200,
    isOverpaid: true,
    paymentStatus: 'Fully Paid',
  };
  const report = buildPaymentReconciliationReport({
    applications: [app],
    payments: [{ transactionId: 'T1', applicationNo: app.applicationNo, amount: 270, verificationStatus: 'Confirmed' }],
    refunds: [],
    corrections: [],
  });
  assert.equal(report.totals.mismatchedApplications, 0);
  assert.equal(report.totals.matchedApplications, 1);
  assert.equal(report.totals.totalStoredDue, -200);
  assert.equal(report.totals.totalCalculatedDue, -200);
});

test('UI components permanently wire PaymentDueBadge without hover-only state or negative clamp', () => {
  const workspaceSrc = fs.readFileSync(
    path.join(ROOT, 'frontend/pages/erp/ApplicationsWorkspacePage.tsx'),
    'utf8'
  );
  assert.match(workspaceSrc, /status-due-badge-/);
  assert.match(workspaceSrc, /paid-fee-due-badge-/);
  assert.match(workspaceSrc, /PaymentDueBadge/);

  const modalSrc = fs.readFileSync(
    path.join(ROOT, 'frontend/components/ApplicationDetailModal.tsx'),
    'utf8'
  );
  assert.match(modalSrc, /PaymentDueBadge/);
  assert.doesNotMatch(modalSrc, /Math\.max\(0,\s*application\.balanceDue\)/);
  assert.doesNotMatch(modalSrc, /Math\.max\(0,\s*application\.feeAmount - application\.paidAmount\)/);

  const profileSrc = fs.readFileSync(
    path.join(ROOT, 'frontend/pages/erp/ApplicationProfileView.tsx'),
    'utf8'
  );
  assert.match(profileSrc, /profile-due-badge-/);
});
