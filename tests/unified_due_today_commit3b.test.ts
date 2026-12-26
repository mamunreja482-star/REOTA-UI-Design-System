import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  computeApplicationPaymentState,
  computePvcOrderDue,
  computeUnifiedKpiSummary,
  extractKolkataIsoDate,
  getKolkataTodayIso,
  isStandalonePvcOrder,
} from '../shared/paymentLedger.js';
import { computeWbsedclPricing } from '../shared/wbsedclConfig.js';

const ROOT = process.cwd();
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('C3b-1: Asia/Kolkata date boundary classifies late-night UTC timestamps correctly', () => {
  // 2026-12-25T18:29:59Z -> 2026-12-25 23:59:59 IST
  assert.equal(getKolkataTodayIso('2026-12-25T18:29:59Z'), '2026-12-25');
  assert.equal(extractKolkataIsoDate('2026-12-25T18:29:59Z'), '2026-12-25');

  // 2026-12-25T18:30:00Z -> 2026-12-26 00:00:00 IST (already next day in Kolkata!)
  assert.equal(getKolkataTodayIso('2026-12-25T18:30:00Z'), '2026-12-26');
  assert.equal(extractKolkataIsoDate('2026-12-25T20:00:00Z'), '2026-12-26');

  // Plain YYYY-MM-DD is preserved without timezone shifting
  assert.equal(extractKolkataIsoDate('2026-12-25'), '2026-12-25');

  const summary25 = computeUnifiedKpiSummary({
    applications: [],
    payments: [
      {
        transactionId: 'TXN-1',
        applicationNo: 'MCA-1',
        amount: 200,
        verificationStatus: 'Confirmed',
        recordedAt: '2026-12-25T18:29:59Z',
      },
      {
        transactionId: 'TXN-2',
        applicationNo: 'MCA-2',
        amount: 350,
        verificationStatus: 'Confirmed',
        recordedAt: '2026-12-25T20:00:00Z',
      },
    ],
    asOfDateKolkata: '2026-12-25',
  });
  assert.equal(summary25.todayCollection, 200);
  assert.equal(summary25.totalCollection, 550);

  const summary26 = computeUnifiedKpiSummary({
    applications: [],
    payments: [
      {
        transactionId: 'TXN-1',
        applicationNo: 'MCA-1',
        amount: 200,
        verificationStatus: 'Confirmed',
        recordedAt: '2026-12-25T18:29:59Z',
      },
      {
        transactionId: 'TXN-2',
        applicationNo: 'MCA-2',
        amount: 350,
        verificationStatus: 'Confirmed',
        recordedAt: '2026-12-25T20:00:00Z',
      },
    ],
    asOfDateKolkata: '2026-12-26',
  });
  assert.equal(summary26.todayCollection, 350);
  assert.equal(summary26.totalCollection, 550);
});

test('C3b-2: DUE equals application due + standalone PVC due, excluding linked and cancelled PVC orders', () => {
  const linkedById = {
    orderId: 'PVC-LINK-1',
    parentApplicationId: '101',
    deliveryStatus: 'Pending',
    grandTotal: 150,
    totalPaid: 0,
    remainingDue: 150,
  };
  const linkedByNo = {
    orderId: 'PVC-LINK-2',
    parentApplicationNo: 'MCA-2026-27-000101',
    deliveryStatus: 'Printing',
    grandTotal: 100,
    totalPaid: 20,
    remainingDue: 80,
  };
  const cancelledStandalone = {
    orderId: 'PVC-CANCEL-1',
    deliveryStatus: 'Cancelled',
    grandTotal: 300,
    totalPaid: 0,
    remainingDue: 300,
  };
  const standalone = {
    orderId: 'PVC-ALONE-1',
    deliveryStatus: 'Pending',
    grandTotal: 250,
    totalPaid: 100,
    remainingDue: 150,
    payments: [
      {
        amount: 100,
        paymentDate: '2026-12-26',
        receiptNumber: 'PVCR-1',
      },
    ],
  };

  assert.equal(isStandalonePvcOrder(linkedById), false);
  assert.equal(isStandalonePvcOrder(linkedByNo), false);
  assert.equal(isStandalonePvcOrder(cancelledStandalone), false);
  assert.equal(isStandalonePvcOrder(standalone), true);
  assert.equal(computePvcOrderDue(standalone), 150);
  assert.equal(computePvcOrderDue(cancelledStandalone), 0);

  const summary = computeUnifiedKpiSummary({
    applications: [
      {
        applicationNo: 'MCA-2026-27-000101',
        status: 'Processing',
        subtotalAmount: 500,
        govtFeeAmount: 0,
        discountAmount: 0,
        serviceSnapshot: { customerChargeSnapshot: 500 },
      },
    ],
    payments: [
      {
        transactionId: 'TXN-101',
        applicationNo: 'MCA-2026-27-000101',
        receiptNo: 'MCR-101',
        amount: 100,
        verificationStatus: 'Confirmed',
        recordedAt: '2026-12-26T04:00:00Z',
      },
    ],
    pvcOrders: [linkedById, linkedByNo, cancelledStandalone, standalone],
    asOfDateKolkata: '2026-12-26',
  });

  // App due: 500 - 100 = 400. Standalone PVC due: 250 - 100 = 150. Total DUE = 550.
  assert.equal(summary.dueBreakdown.applicationDue, 400);
  assert.equal(summary.dueBreakdown.standalonePvcDue, 150);
  assert.equal(summary.totalDue, 550);
  assert.equal(summary.dueBreakdown.applicationsWithDue, 1);
  assert.equal(summary.dueBreakdown.standalonePvcWithDue, 1);
  assert.equal(summary.dueBreakdown.excludedLinkedPvcCount, 2);
  assert.equal(summary.dueBreakdown.excludedLinkedPvcDue, 230);

  // TODAY = 100 (app) + 100 (standalone PVC) = 200
  assert.equal(summary.todayBreakdown.applicationPayments, 100);
  assert.equal(summary.todayBreakdown.standalonePvcPayments, 100);
  assert.equal(summary.todayCollection, 200);
});

test('C3b-3: Discount is subtracted strictly once for regular and WBSEDCL applications', () => {
  // Regular application: 500 gross - 50 discount - 200 paid = 250 due (NOT 200)
  const regularState = computeApplicationPaymentState({
    application: {
      applicationNo: 'MCA-REG-1',
      status: 'Processing',
      grossBillAmount: 500,
      subtotalAmount: 500,
      govtFeeAmount: 0,
      discountAmount: 50,
      serviceSnapshot: { customerChargeSnapshot: 500 },
    },
    payments: [
      {
        transactionId: 'TXN-REG-1',
        applicationNo: 'MCA-REG-1',
        amount: 200,
        verificationStatus: 'Confirmed',
      },
    ],
  });
  assert.equal(regularState.netPayable, 450);
  assert.equal(regularState.balanceDue, 250);

  // WBSEDCL pricing breakdown: netPayable is pre-discount (billAmount + serviceCharge + receiptCharge)
  const wb = computeWbsedclPricing(
    {
      slabs: [
        {
          slabId: 'SLAB-1',
          fromAmount: 1,
          toAmount: 2000,
          charge: 30,
          status: 'active',
          version: 1,
          effectiveDate: '2026-04-01',
        },
      ],
      overflowRule: { stepAmount: 1000, chargePerStep: 10 },
      receiptCharge: 10,
      currentVersion: 1,
      effectiveDate: '2026-04-01',
    },
    1000
  );
  assert.equal(wb.netPayable, 1040);

  const wbState = computeApplicationPaymentState({
    application: {
      applicationNo: 'MCA-WB-1',
      status: 'Processing',
      grossBillAmount: wb.netPayable,
      subtotalAmount: wb.serviceCharge,
      govtFeeAmount: wb.billAmount,
      otherChargesAmount: wb.receiptCharge,
      discountAmount: 20,
      serviceSnapshot: { customerChargeSnapshot: wb.serviceCharge },
    },
    payments: [
      {
        transactionId: 'TXN-WB-1',
        applicationNo: 'MCA-WB-1',
        amount: 500,
        verificationStatus: 'Confirmed',
      },
    ],
  });
  // Expected: 1040 - 20 = 1020 payable; 1020 - 500 = 520 due (NOT 500!)
  assert.equal(wbState.netPayable, 1020);
  assert.equal(wbState.balanceDue, 520);
});

test('C3b-4: ADVANCE_CREDIT is ignored for app DUE; ADVANCE_APPLIED settles DUE without double-counting TODAY cash', () => {
  const summary = computeUnifiedKpiSummary({
    applications: [
      {
        applicationNo: 'MCA-ADV-1',
        status: 'Processing',
        subtotalAmount: 600,
        govtFeeAmount: 0,
        discountAmount: 0,
        serviceSnapshot: { customerChargeSnapshot: 600 },
      },
    ],
    payments: [
      {
        transactionId: 'TXN-ADV-1',
        applicationNo: '',
        receiptNo: 'MCR-ADV-1',
        amount: 400,
        verificationStatus: 'Confirmed',
        entryKind: 'ADVANCE_CREDIT',
        recordedAt: '2026-12-25T10:00:00Z',
      },
      {
        transactionId: 'TXN-APP-1',
        applicationNo: 'MCA-ADV-1',
        receiptNo: 'MCR-APP-1',
        amount: 250,
        verificationStatus: 'Confirmed',
        entryKind: 'ADVANCE_APPLIED',
        recordedAt: '2026-12-26T05:00:00Z',
      },
    ],
    asOfDateKolkata: '2026-12-26',
  });

  // App DUE reduced by applied advance: 600 - 250 = 350
  assert.equal(summary.totalDue, 350);
  assert.equal(summary.dueBreakdown.applicationDue, 350);
  // TODAY cash on 2026-12-26 must be 0 (ADVANCE_APPLIED is internal transfer, cash arrived on 2026-12-25)
  assert.equal(summary.todayCollection, 0);
  assert.equal(summary.totalCollection, 400);
});

test('C3b-5: Mirrored and duplicate-receipt PVC payments are never double-counted in TODAY cash', () => {
  const summary = computeUnifiedKpiSummary({
    applications: [],
    payments: [
      {
        transactionId: 'TXN-DUP-1',
        applicationNo: 'MCA-DUP-1',
        receiptNo: 'MCR-DUP-1',
        amount: 120,
        verificationStatus: 'Confirmed',
        recordedAt: '2026-12-26T06:00:00Z',
      },
    ],
    pvcOrders: [
      {
        orderId: 'PVC-DUP-1',
        deliveryStatus: 'Pending',
        grandTotal: 120,
        totalPaid: 120,
        remainingDue: 0,
        payments: [
          { amount: 120, paymentDate: '2026-12-26', receiptNumber: 'MCR-DUP-1' },
          { amount: 120, paymentDate: '2026-12-26', receiptNumber: 'MIRROR-99', isMirrored: true },
        ],
      },
    ],
    asOfDateKolkata: '2026-12-26',
  });

  assert.equal(summary.todayCollection, 120);
  assert.equal(summary.todayBreakdown.standalonePvcPayments, 0);
  assert.equal(summary.totalCollection, 120);
});

test('C3b-6: Backend and frontend wiring contracts for unified TODAY, DUE breakdown, and receipt refresh', () => {
  const erpRoutes = readRepoFile('server/erpRoutes.ts');
  assert.match(erpRoutes, /computeUnifiedKpiSummary\(/);
  assert.match(erpRoutes, /pvcOrders:\s*cscStore\?\.pvcOrders\s*\?\?\s*\[\]/);
  assert.match(erpRoutes, /dueBreakdown:\s*kpiSummary\.dueBreakdown/);
  assert.match(erpRoutes, /asOfDateKolkata:\s*kpiSummary\.asOfDateKolkata/);

  const cscBuilders = readRepoFile('server/reports/cscReportBuilders.ts');
  const standaloneMatches = cscBuilders.match(/isStandalonePvcOrder\(/g) ?? [];
  assert.ok(standaloneMatches.length >= 3, 'Expected isStandalonePvcOrder guard in all 3 CSC report due loops');

  const reportEngine = readRepoFile('server/reports/reportDataEngine.ts');
  assert.match(reportEngine, /getKolkataTodayIso\(\)/);

  const dashboard = readRepoFile('frontend/pages/DashboardPage.tsx');
  assert.match(dashboard, /erpApi\.getDashboardSummary\(\)/);
  assert.match(dashboard, /API_SYNC_TOPICS\.payments/);
  assert.match(dashboard, /API_SYNC_TOPICS\.receipts/);
  assert.match(dashboard, /API_SYNC_TOPICS\.applications/);
  assert.match(dashboard, /dueBreakdownLabel/);
  assert.doesNotMatch(dashboard, /Math\.max\(erpSummary\.kpis\.todayCollection/);

  const profile = readRepoFile('frontend/pages/erp/ApplicationProfileView.tsx');
  assert.doesNotMatch(profile, /serviceCharge:\s*targetNetPayable/);
  assert.match(profile, /API_SYNC_TOPICS\.payments/);

  const detailModal = readRepoFile('frontend/components/ApplicationDetailModal.tsx');
  assert.match(detailModal, /typeof application\.balanceDue === 'number'/);
});
