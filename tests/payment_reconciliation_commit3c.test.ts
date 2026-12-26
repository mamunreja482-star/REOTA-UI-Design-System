import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.js';
import { ErpStore } from '../server/erpStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';
import { hashPassword } from '../server/crypto.js';
import { buildPaymentReconciliationReport } from '../shared/paymentReconciliation.js';
import { performFourLayerLogin, seedLegacyTestUser } from './testAuthHelper.js';

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
}

function stableSnapshot(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (v instanceof Set) return { __set: Array.from(v).sort() };
    if (v instanceof Map) return { __map: Array.from(v.entries()) };
    return v;
  });
}

async function startTestServer() {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAppEnv = process.env.APP_ENV;
  const prevAllowSandbox = process.env.ALLOW_SANDBOX_OTP;
  process.env.NODE_ENV = 'test';
  process.env.APP_ENV = 'test';
  process.env.ALLOW_SANDBOX_OTP = 'true';

  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store(securityStore);
  const erpStore = new ErpStore(securityStore, phase03Store);
  const app = createApp(securityStore, {
    enableRateLimit: false,
    phase03Store,
    erpStore,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    securityStore,
    erpStore,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      process.env.NODE_ENV = prevNodeEnv;
      process.env.APP_ENV = prevAppEnv;
      process.env.ALLOW_SANDBOX_OTP = prevAllowSandbox;
    },
  };
}

test('C3c-1: buildPaymentReconciliationReport detects top-level paidAmount/dueAmount mismatches and mutates nothing', () => {
  const applications = [
    // Exact match using top-level Firestore fields
    {
      applicationNo: 'MCA-2026-27-000001',
      customerId: 'MCC-1',
      status: 'In Progress',
      subtotalAmount: 500,
      grossBillAmount: 500,
      discountAmount: 0,
      netPayable: 500,
      paidAmount: 300,
      dueAmount: 200,
      paymentStatus: 'Partially Paid',
      customerSnapshot: { fullName: 'Matched Top-Level' },
    },
    // Mismatched top-level paidAmount & dueAmount vs confirmed receipts
    {
      applicationNo: 'MCA-2026-27-000002',
      customerId: 'MCC-2',
      status: 'In Progress',
      subtotalAmount: 1000,
      grossBillAmount: 1000,
      discountAmount: 100,
      netPayable: 900,
      paidAmount: 200, // stale: confirmed receipts total 500
      dueAmount: 700, // stale: should be 400
      paymentStatus: 'Partially Paid',
      customerSnapshot: { fullName: 'Stale Paid/Due' },
    },
    // Refunded app: top-level paidAmount compares against netCollected (600 - 250 = 350)
    {
      applicationNo: 'MCA-2026-27-000003',
      customerId: 'MCC-3',
      status: 'In Progress',
      subtotalAmount: 600,
      grossBillAmount: 600,
      discountAmount: 0,
      netPayable: 600,
      paidAmount: 600, // stale: refund of 250 was not deducted
      dueAmount: 0, // stale: should be 250
      paymentStatus: 'Fully Paid',
      customerSnapshot: { fullName: 'Refund Drift' },
    },
    // Legacy financialSummary-only app (no refund false positive on gross totalPaid)
    {
      applicationNo: 'MCA-2026-27-000004',
      customerId: 'MCC-4',
      status: 'Completed',
      subtotalAmount: 400,
      grossBillAmount: 400,
      discountAmount: 0,
      customerSnapshot: { fullName: 'Summary Only Match' },
      financialSummary: {
        netPayable: 400,
        totalPaid: 400,
        balanceDue: 100, // should be 0 when refunded 100 -> netCollected 300? Wait: no netCollected, so gross 400 matches, due 100 matches!
        paymentStatus: 'Partially Paid',
      },
    },
    // Cancelled app with non-zero stored due
    {
      applicationNo: 'MCA-2026-27-000005',
      customerId: 'MCC-5',
      status: 'Cancelled',
      subtotalAmount: 300,
      grossBillAmount: 300,
      discountAmount: 0,
      netPayable: 300,
      paidAmount: 0,
      dueAmount: 300, // should be 0 because Cancelled
      paymentStatus: 'Unpaid',
      customerSnapshot: { fullName: 'Cancelled With Due' },
    },
    // Missing stored paidAmount/dueAmount and missing financialSummary
    {
      applicationNo: 'MCA-2026-27-000006',
      customerId: 'MCC-6',
      status: 'Submitted',
      subtotalAmount: 250,
      grossBillAmount: 250,
      discountAmount: 0,
      customerSnapshot: { fullName: 'Missing Stored Fields' },
    },
  ];

  const payments = [
    {
      transactionId: 'TXN-1',
      receiptNo: 'MCR-1',
      applicationNo: 'MCA-2026-27-000001',
      customerId: 'MCC-1',
      amount: 300,
      verificationStatus: 'Confirmed' as const,
      recordedAt: '2026-12-25T10:00:00Z',
    },
    {
      transactionId: 'TXN-2A',
      receiptNo: 'MCR-2A',
      applicationNo: 'MCA-2026-27-000002',
      customerId: 'MCC-2',
      amount: 200,
      verificationStatus: 'Confirmed' as const,
      recordedAt: '2026-12-25T10:05:00Z',
    },
    {
      transactionId: 'TXN-2B',
      receiptNo: 'MCR-2B',
      applicationNo: 'MCA-2026-27-000002',
      customerId: 'MCC-2',
      amount: 300,
      verificationStatus: 'Confirmed' as const,
      recordedAt: '2026-12-25T10:10:00Z',
    },
    // Unconfirmed/pending payment must be ignored
    {
      transactionId: 'TXN-2P',
      receiptNo: 'MCR-2P',
      applicationNo: 'MCA-2026-27-000002',
      customerId: 'MCC-2',
      amount: 999,
      verificationStatus: 'Pending' as const,
      recordedAt: '2026-12-25T10:12:00Z',
    },
    {
      transactionId: 'TXN-3',
      receiptNo: 'MCR-3',
      applicationNo: 'MCA-2026-27-000003',
      customerId: 'MCC-3',
      amount: 600,
      verificationStatus: 'Confirmed' as const,
      recordedAt: '2026-12-25T10:15:00Z',
    },
    {
      transactionId: 'TXN-4',
      receiptNo: 'MCR-4',
      applicationNo: 'MCA-2026-27-000004',
      customerId: 'MCC-4',
      amount: 400,
      verificationStatus: 'Confirmed' as const,
      recordedAt: '2026-12-25T10:20:00Z',
    },
    {
      transactionId: 'TXN-6',
      receiptNo: 'MCR-6',
      applicationNo: 'MCA-2026-27-000006',
      customerId: 'MCC-6',
      amount: 150,
      verificationStatus: 'Confirmed' as const,
      recordedAt: '2026-12-25T10:25:00Z',
    },
    // Orphan receipt pointing to unknown application
    {
      transactionId: 'TXN-ORPHAN',
      receiptNo: 'MCR-ORPHAN',
      applicationNo: 'MCA-UNKNOWN-999',
      customerId: 'MCC-X',
      customerName: 'Orphan Customer',
      amount: 75,
      verificationStatus: 'Confirmed' as const,
      recordedAt: '2026-12-25T10:30:00Z',
    },
    // Advance credit is separate, not an orphan receipt
    {
      transactionId: 'TXN-ADV',
      receiptNo: 'MCR-ADV',
      applicationNo: '',
      customerId: 'MCC-1',
      entryKind: 'ADVANCE_CREDIT',
      amount: 120,
      verificationStatus: 'Confirmed' as const,
      recordedAt: '2026-12-25T10:35:00Z',
    },
  ];

  const refunds = [
    {
      refundId: 'REF-3',
      applicationNo: 'MCA-2026-27-000003',
      refundAmount: 250,
      status: 'Processed' as const,
      processedAt: '2026-12-25T11:00:00Z',
    },
    {
      refundId: 'REF-4',
      applicationNo: 'MCA-2026-27-000004',
      refundAmount: 100,
      status: 'Processed' as const,
      processedAt: '2026-12-25T11:05:00Z',
    },
  ];

  const corrections: any[] = [];
  const pvcOrders: any[] = [];
  const deletedApplicationNos = new Set<string>(['MCA-DELETED-001']);

  const beforeSnap = stableSnapshot({
    applications,
    payments,
    refunds,
    corrections,
    pvcOrders,
    deletedApplicationNos,
  });

  const report = buildPaymentReconciliationReport({
    applications,
    payments,
    refunds,
    corrections,
    pvcOrders,
    deletedApplicationNos,
    asOfDateKolkata: '2026-12-25',
  });

  const afterSnap = stableSnapshot({
    applications,
    payments,
    refunds,
    corrections,
    pvcOrders,
    deletedApplicationNos,
  });
  assert.equal(afterSnap, beforeSnap, 'Reconciliation report must not mutate any input data');

  assert.equal(report.readOnly, true);
  assert.equal(report.dryRun, true);
  assert.equal(report.totals.scannedApplications, 6);
  assert.equal(report.totals.matchedApplications, 2); // App 1 and App 4
  assert.equal(report.totals.mismatchedApplications, 4); // Apps 2, 3, 5, 6
  assert.equal(report.totals.orphanReceiptsCount, 1);
  assert.equal(report.totals.orphanReceiptsAmount, 75);
  assert.equal(report.totals.totalAdvanceCredit, 120);

  const byApp = new Map(report.mismatches.map((r) => [r.applicationNo, r]));
  assert.equal(byApp.has('MCA-2026-27-000001'), false);
  assert.equal(byApp.has('MCA-2026-27-000004'), false);

  const m2 = byApp.get('MCA-2026-27-000002')!;
  assert.equal(m2.storedSource, 'top-level');
  assert.equal(m2.paidComparisonBasis, 'netCollected');
  assert.equal(m2.storedPaidAmount, 200);
  assert.equal(m2.calculatedPaidAmount, 500);
  assert.equal(m2.calculatedNetCollected, 500);
  assert.equal(m2.paidDiff, 300);
  assert.equal(m2.storedDueAmount, 700);
  assert.equal(m2.calculatedDueAmount, 400);
  assert.equal(m2.dueDiff, -300);
  assert.ok(m2.issues.includes('PAID_MISMATCH'));
  assert.ok(m2.issues.includes('DUE_MISMATCH'));

  const m3 = byApp.get('MCA-2026-27-000003')!;
  assert.equal(m3.storedSource, 'top-level');
  assert.equal(m3.paidComparisonBasis, 'netCollected');
  assert.equal(m3.storedPaidAmount, 600);
  assert.equal(m3.calculatedNetCollected, 350);
  assert.equal(m3.paidDiff, -250);
  assert.equal(m3.storedDueAmount, 0);
  assert.equal(m3.calculatedDueAmount, 250);
  assert.equal(m3.dueDiff, 250);
  assert.ok(m3.issues.includes('PAID_MISMATCH'));
  assert.ok(m3.issues.includes('DUE_MISMATCH'));

  const m5 = byApp.get('MCA-2026-27-000005')!;
  assert.ok(m5.issues.includes('CANCELLED_WITH_STORED_DUE'));
  assert.equal(m5.storedDueAmount, 300);
  assert.equal(m5.calculatedDueAmount, 0);
  assert.equal(m5.dueDiff, -300);

  const m6 = byApp.get('MCA-2026-27-000006')!;
  assert.equal(m6.storedSource, 'missing');
  assert.ok(m6.issues.includes('MISSING_STORED_SUMMARY'));
  assert.equal(m6.storedPaidAmount, null);
  assert.equal(m6.calculatedPaidAmount, 150);
  assert.equal(m6.storedDueAmount, null);
  assert.equal(m6.calculatedDueAmount, 100);

  assert.equal(
    report.totals.totalPaidDiff,
    Math.round((report.totals.totalCalculatedPaid - report.totals.totalStoredPaid) * 100) / 100
  );
  assert.equal(
    report.totals.totalDueDiff,
    Math.round((report.totals.totalCalculatedDue - report.totals.totalStoredDue) * 100) / 100
  );
});

test('C3c-2: GET /api/erp/admin/reconciliation-report blocks unauthenticated & non-admin roles, allows ADMIN, and writes nothing', async () => {
  const srv = await startTestServer();
  try {
    // 1. Unauthenticated request -> 401
    const unauthRes = await fetch(`${srv.baseUrl}/api/erp/admin/reconciliation-report`);
    assert.equal(unauthRes.status, 401, 'Unauthenticated request must be blocked with 401');

    // Seed one matched and one mismatched application directly on erpStore
    const appMatched = {
      id: 1,
      applicationNo: 'MCA-2026-27-900001',
      financialYear: '2026-27',
      customerId: 'MCC-901',
      customerSnapshot: {
        customerId: 'MCC-901',
        fullName: 'Matched Citizen',
        fatherOrHusbandName: '',
        dob: '',
        gender: '',
        mobile: '9876543210',
        whatsapp: '',
        village: '',
        presentAddress: '',
      },
      serviceId: 'SVC-1',
      serviceSnapshot: {
        serviceId: 'SVC-1',
        serviceCode: 'SC-1',
        name: 'Test Service',
        categoryName: 'CSC',
        appliedFormVersion: 1,
        formFieldsSnapshot: [],
        requiredDocsSnapshot: [],
        customerChargeSnapshot: 500,
        serviceCostSnapshot: 100,
        profitSnapshot: 400,
        termsSnapshot: '',
      },
      formData: {},
      status: 'In Progress',
      assignedStaffId: null,
      assignedCounterCode: null,
      submissionDate: null,
      expectedCompletionDate: '2026-12-30',
      actualCompletionDate: null,
      slaPausedMinutes: 0,
      subtotalAmount: 500,
      grossBillAmount: 500,
      discountAmount: 0,
      netPayable: 500,
      paidAmount: 500,
      dueAmount: 0,
      paymentStatus: 'Fully Paid',
      references: [],
      statusHistory: [],
      assignmentHistory: [],
      archivedAt: null,
      createdAt: '2026-12-25T09:00:00Z',
      updatedAt: '2026-12-25T09:00:00Z',
      createdBy: 'TEST',
    };

    const appMismatched = {
      ...appMatched,
      id: 2,
      applicationNo: 'MCA-2026-27-900002',
      customerId: 'MCC-902',
      customerSnapshot: {
        ...appMatched.customerSnapshot,
        customerId: 'MCC-902',
        fullName: 'Mismatch Citizen',
      },
      netPayable: 500,
      paidAmount: 100, // stale: confirmed receipt is 350
      dueAmount: 400, // stale: calculated due is 150
      paymentStatus: 'Partially Paid',
    };

    srv.erpStore.applications.push(appMatched as any, appMismatched as any);
    srv.erpStore.payments.push(
      {
        id: 1,
        transactionId: 'TXN-901',
        receiptNo: 'MCR-901',
        applicationNo: 'MCA-2026-27-900001',
        customerId: 'MCC-901',
        amount: 500,
        verificationStatus: 'Confirmed',
        recordedAt: '2026-12-25T09:05:00Z',
      } as any,
      {
        id: 2,
        transactionId: 'TXN-902',
        receiptNo: 'MCR-902',
        applicationNo: 'MCA-2026-27-900002',
        customerId: 'MCC-902',
        amount: 350,
        verificationStatus: 'Confirmed',
        recordedAt: '2026-12-25T09:10:00Z',
      } as any
    );

    // 2. Non-admin roles (MANAGER, STAFF, AUDITOR) -> 403 ADMIN_REQUIRED
    for (const role of ['MANAGER', 'STAFF', 'AUDITOR'] as const) {
      const nonAdmin = seedLegacyTestUser(srv.securityStore, { role });
      const login = await performFourLayerLogin(
        srv.baseUrl,
        srv.securityStore,
        nonAdmin.userId,
        nonAdmin.password
      );
      const res = await fetch(`${srv.baseUrl}/api/erp/admin/reconciliation-report`, {
        headers: { Cookie: cookieHeader(login.cookies) },
      });
      const body = await res.json();
      assert.equal(res.status, 403, `${role} must be blocked with 403`);
      assert.equal(body?.success, false);
      assert.equal(body?.error?.code, 'ADMIN_REQUIRED');
      assert.equal(body?.data?.code, 'ADMIN_REQUIRED');
    }

    // 2b. Non-root ADMIN must also be blocked (single designated Root ADMIN policy)
    const rogueAdmin = seedLegacyTestUser(srv.securityStore, { role: 'ADMIN' });
    const rogueAdminLogin = await performFourLayerLogin(
      srv.baseUrl,
      srv.securityStore,
      rogueAdmin.userId,
      rogueAdmin.password
    );
    const rogueRes = await fetch(`${srv.baseUrl}/api/erp/admin/reconciliation-report`, {
      headers: { Cookie: cookieHeader(rogueAdminLogin.cookies) },
    });
    assert.equal(rogueRes.status, 403, 'Non-root ADMIN must be blocked with 403');

    // 3. Designated Root ADMIN login + full before/after zero-write check
    const rootAdmin = srv.securityStore.users.find((u) => u.role === 'ADMIN' && u.isMasterAdmin);
    assert.ok(rootAdmin, 'Expected designated Root ADMIN user in SecurityStore');
    const testAdminPwd = 'ReconcileTest@2026!';
    rootAdmin.passwordHash = hashPassword(testAdminPwd);
    rootAdmin.mustChangePassword = false;
    rootAdmin.isFirstLogin = false;
    rootAdmin.passwordChanged = true;
    const adminLogin = await performFourLayerLogin(
      srv.baseUrl,
      srv.securityStore,
      rootAdmin.userId,
      testAdminPwd
    );

    const erpBefore = stableSnapshot({
      applications: srv.erpStore.applications,
      payments: srv.erpStore.payments,
      refunds: srv.erpStore.refunds,
      paymentCorrections: srv.erpStore.paymentCorrections,
      notifications: srv.erpStore.notifications,
      deletedApplicationNos: srv.erpStore.deletedApplicationNos,
    });
    const auditBeforeCount = srv.securityStore.auditLogs.length;
    const auditBeforeSnap = stableSnapshot(srv.securityStore.auditLogs);

    const adminRes = await fetch(`${srv.baseUrl}/api/erp/admin/reconciliation-report`, {
      headers: { Cookie: cookieHeader(adminLogin.cookies) },
    });
    const adminBody = await adminRes.json();

    assert.equal(adminRes.status, 200, `ADMIN must be allowed (got ${adminRes.status})`);
    assert.equal(adminBody.success, true);
    assert.equal(adminBody.data.readOnly, true);
    assert.equal(adminBody.data.dryRun, true);

    const row = adminBody.data.mismatches.find(
      (r: any) => r.applicationNo === 'MCA-2026-27-900002'
    );
    assert.ok(row, 'Mismatched application must appear in report');
    assert.equal(row.storedPaidAmount, 100);
    assert.equal(row.calculatedNetCollected, 350);
    assert.equal(row.paidDiff, 250);
    assert.equal(row.storedDueAmount, 400);
    assert.equal(row.calculatedDueAmount, 150);
    assert.equal(row.dueDiff, -250);

    const erpAfter = stableSnapshot({
      applications: srv.erpStore.applications,
      payments: srv.erpStore.payments,
      refunds: srv.erpStore.refunds,
      paymentCorrections: srv.erpStore.paymentCorrections,
      notifications: srv.erpStore.notifications,
      deletedApplicationNos: srv.erpStore.deletedApplicationNos,
    });
    const auditAfterCount = srv.securityStore.auditLogs.length;
    const auditAfterSnap = stableSnapshot(srv.securityStore.auditLogs);

    assert.equal(erpAfter, erpBefore, 'Report endpoint must write/mutate zero ERP records');
    assert.equal(auditAfterCount, auditBeforeCount, 'Report endpoint must write zero audit logs');
    assert.equal(auditAfterSnap, auditBeforeSnap, 'Report endpoint must not alter existing audit logs');
  } finally {
    await srv.close();
  }
});

test('C3c-3: BillsReceiptsPage gates AdminReconciliationPanel to ADMIN role only', () => {
  const pageSrc = fs.readFileSync(
    path.join(process.cwd(), 'frontend/pages/erp/BillsReceiptsPage.tsx'),
    'utf8'
  );
  assert.match(
    pageSrc,
    /currentUser\.role === 'ADMIN' &&[\s\S]*?<AdminReconciliationPanel/,
    'AdminReconciliationPanel must be rendered only for ADMIN users'
  );
});
