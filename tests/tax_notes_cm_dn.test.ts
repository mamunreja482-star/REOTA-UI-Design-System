import test from 'node:test';
import assert from 'node:assert/strict';
import express, { RequestHandler } from 'express';
import http from 'node:http';
import {
  computeTaxNoteTotals,
  getCreditNoteDeadlineForInvoiceDate,
  isCreditNoteWithinTimeLimit,
} from '../shared/taxNoteTypes.js';
import { isAnyTaxNoteNo, matchesAnyReference } from '../shared/referenceRegistry.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { FinanceStore } from '../server/finance/financeStore.js';
import { TaxNoteStore, TAX_NOTES_COLLECTION } from '../server/taxNoteStore.js';
import { registerTaxNoteRoutes } from '../server/taxNoteRoutes.js';
import { REF_COUNTERS_COLLECTION } from '../server/referenceFirestoreAdapter.js';
import { attachMockReferenceAdapter } from './mockReferenceFirestore.js';

async function createTaxNoteTestEnv() {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const mockDb = attachMockReferenceAdapter(phase03Store);
  const erpStore = new ErpStore(securityStore, phase03Store);
  const financeStore = new FinanceStore(securityStore, phase03Store, erpStore);
  const taxNoteStore = new TaxNoteStore(erpStore, financeStore, phase03Store);

  // Seed one customer & two invoices (one recent in FY 2026-27, one old in FY 2024-25 past Sec 34(2) deadline)
  erpStore.customers.push({
    id: 1,
    customerId: 'MC-CU-000000001',
    referenceNo: 'MC-CU-000000001',
    fullName: 'Test Buyer Enterprises',
    name: 'Test Buyer Enterprises',
    mobile: '9800000111',
    village: 'Domkal',
    postOffice: 'Juginda',
    policeStation: 'Domkal',
    district: 'Murshidabad',
    pinCode: '742406',
    status: 'Active',
  } as any);

  erpStore.applications.push(
    {
      applicationNo: 'MC-AP-000000001',
      customerId: 'MC-CU-000000001',
      customerSnapshot: { fullName: 'Test Buyer Enterprises', mobile: '9800000111', presentAddress: 'Domkal' },
      serviceId: 'SRV-1',
      serviceSnapshot: { name: 'GST Consultancy & Filing', customerChargeSnapshot: 1000 },
      subtotalAmount: 1000,
      discountAmount: 0,
      status: 'Completed',
      createdAt: '2026-06-15T10:00:00Z',
    } as any,
    {
      applicationNo: 'MC-AP-000000002',
      customerId: 'MC-CU-000000001',
      customerSnapshot: { fullName: 'Test Buyer Enterprises', mobile: '9800000111', presentAddress: 'Domkal' },
      serviceId: 'SRV-2',
      serviceSnapshot: { name: 'Old FY Service', customerChargeSnapshot: 500 },
      subtotalAmount: 500,
      discountAmount: 0,
      status: 'Completed',
      createdAt: '2024-08-10T10:00:00Z',
    } as any
  );

  erpStore.payments.push(
    {
      transactionId: 'MC-TX-000000001',
      receiptNo: 'MC-RC-000000001',
      invoiceNo: 'MC-IN-000000001',
      applicationNo: 'MC-AP-000000001',
      customerId: 'MC-CU-000000001',
      amount: 1000,
      verificationStatus: 'Confirmed',
      isVoided: false,
      recordedAt: '2026-06-15T10:05:00Z',
    } as any,
    {
      transactionId: 'MC-TX-000000002',
      receiptNo: 'MC-RC-000000002',
      invoiceNo: 'MC-IN-000000002',
      applicationNo: 'MC-AP-000000002',
      customerId: 'MC-CU-000000001',
      amount: 500,
      verificationStatus: 'Confirmed',
      isVoided: false,
      recordedAt: '2024-08-10T10:05:00Z',
    } as any
  );

  const app = express();
  app.use(express.json());
  const testAuth: RequestHandler = (req, res, next) => {
    const role = String(req.header('x-test-role') || '');
    if (!role) {
      res.status(401).json({ success: false, message: 'UNAUTHENTICATED' });
      return;
    }
    (req as any).authUser = {
      userId: `USR-${role}`,
      username: role.toLowerCase(),
      fullName: `Test ${role}`,
      role: role.toUpperCase(),
    };
    next();
  };

  registerTaxNoteRoutes(app, taxNoteStore, financeStore, phase03Store, testAuth);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const reqJson = async (
    method: string,
    path: string,
    role?: string,
    body?: unknown,
    extraHeaders?: Record<string, string>
  ) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
    if (role) headers['x-test-role'] = role;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as Record<string, any>;
    return { status: res.status, json };
  };

  return { server, reqJson, mockDb, erpStore, financeStore, taxNoteStore, phase03Store };
}

test('CGST Sec 34(2) pure helpers — deadline calculation and intra/inter-state GST math', () => {
  assert.equal(getCreditNoteDeadlineForInvoiceDate('2025-10-15'), '2026-11-30');
  assert.equal(getCreditNoteDeadlineForInvoiceDate('2026-04-01'), '2027-11-30');
  assert.equal(getCreditNoteDeadlineForInvoiceDate('2026-02-15'), '2026-11-30');
  // Earlier annual return filing date overrides 30 Nov
  assert.equal(getCreditNoteDeadlineForInvoiceDate('2025-10-15', '2026-09-20'), '2026-09-20');

  assert.equal(isCreditNoteWithinTimeLimit('2025-10-15', '2026-11-30').allowed, true);
  assert.equal(isCreditNoteWithinTimeLimit('2025-10-15', '2026-12-01').allowed, false);

  const intra = computeTaxNoteTotals([{ description: 'Service', quantity: 1, taxableValue: 100, gstRatePct: 18 }], false);
  assert.equal(intra.cgstTotal, 9);
  assert.equal(intra.sgstTotal, 9);
  assert.equal(intra.igstTotal, 0);
  assert.equal(intra.totalAmount, 118);

  const inter = computeTaxNoteTotals([{ description: 'Service', quantity: 1, taxableValue: 100, gstRatePct: 18 }], true);
  assert.equal(inter.cgstTotal, 0);
  assert.equal(inter.sgstTotal, 0);
  assert.equal(inter.igstTotal, 18);
  assert.equal(inter.totalAmount, 118);
});

test('CM & DN end-to-end — gapless atomic tx, companion JV voucher, Sec 34(2), over-credit guard, RBAC, immutability', async () => {
  const { server, reqJson, mockDb, erpStore, financeStore } = await createTaxNoteTestEnv();
  try {
    // 1. Unauthenticated blocked; CUSTOMER blocked
    assert.equal((await reqJson('GET', '/api/finance/tax-notes')).status, 401);
    assert.equal((await reqJson('GET', '/api/finance/tax-notes', 'CUSTOMER')).status, 403);

    // 2. Eligible invoices list
    const elig = await reqJson('GET', '/api/finance/tax-notes/eligible-invoices', 'STAFF');
    assert.equal(elig.status, 200);
    assert.equal(elig.json.data.length, 2);

    // 3. STAFF creates Draft Credit Note (zero gapless serial consumed while Draft!)
    const cmDraftRes = await reqJson('POST', '/api/finance/tax-notes', 'STAFF', {
      noteType: 'CM',
      originalInvoiceNo: 'MC-IN-000000001',
      issueDate: '2026-12-22',
      placeOfSupplyStateCode: '19',
      reason: 'DEFICIENCY_IN_SERVICE',
      reasonDetails: 'Partial service deficiency agreed with customer',
      lines: [{ description: 'GST Filing fee adj', hsnSac: '9983', quantity: 1, unitPrice: 200, gstRatePct: 18 }],
    });
    assert.equal(cmDraftRes.status, 201);
    assert.equal(cmDraftRes.json.data.status, 'Draft');
    assert.equal(cmDraftRes.json.data.noteNo, null);
    assert.equal(mockDb.getDoc(REF_COUNTERS_COLLECTION, 'CM'), undefined);

    const draftId = cmDraftRes.json.data.recordId;

    // 4. STAFF cannot approve/issue (403)
    const staffApprove = await reqJson('POST', `/api/finance/tax-notes/${draftId}/approve`, 'STAFF');
    assert.equal(staffApprove.status, 403);

    // 5. ADMIN approves & issues -> allocates MC-CM-000000001 + balanced MC-JV-000000001 in SAME Firestore tx
    const approveRes = await reqJson(
      'POST',
      `/api/finance/tax-notes/${draftId}/approve`,
      'ADMIN',
      {},
      { 'Idempotency-Key': 'cm-approve-1' }
    );
    assert.equal(approveRes.status, 200);
    const cm = approveRes.json.data;
    assert.equal(cm.noteNo, 'MC-CM-000000001');
    assert.equal(isAnyTaxNoteNo(cm.noteNo, 'CM'), true);
    assert.equal(matchesAnyReference({ noteNo: cm.noteNo }, 'MC-CM-000000001'), true);
    assert.match(cm.voucherNo, /^MC-JV-\d{9}$/);
    assert.equal(cm.supplier.gstin, '19EGRPR1825R1Z8');
    assert.equal(cm.taxableValue, 200);
    assert.equal(cm.cgstTotal, 18);
    assert.equal(cm.sgstTotal, 18);
    assert.equal(cm.totalAmount, 236);

    // Verify balanced GL Journal Voucher (Dr 4090 200 + Dr 2110 36 == Cr 1100 236)
    const cmVoucher = financeStore.vouchers.find((v) => v.voucherNo === cm.voucherNo);
    assert.ok(cmVoucher);
    const cmDr = cmVoucher!.lines.reduce((s, l) => s + l.debitAmount, 0);
    const cmCr = cmVoucher!.lines.reduce((s, l) => s + l.creditAmount, 0);
    assert.equal(cmDr, 236);
    assert.equal(cmCr, 236);
    assert.ok(mockDb.getDoc(TAX_NOTES_COLLECTION, 'MC-CM-000000001'));
    assert.ok(mockDb.getDoc('financeVouchers', cm.voucherNo));

    // 6. Idempotent replay returns identical MC-CM-000000001 & counter stays at 1
    const replay = await reqJson(
      'POST',
      `/api/finance/tax-notes/${cm.noteNo}/approve`,
      'ADMIN',
      {},
      { 'Idempotency-Key': 'cm-approve-1' }
    );
    assert.equal(replay.status, 200);
    assert.equal(replay.json.data.noteNo, 'MC-CM-000000001');
    assert.equal(String(mockDb.getDoc(REF_COUNTERS_COLLECTION, 'CM')?.lastSerial), '1');

    // 7. Original invoice strictly immutable (never modified or deleted)
    const origApp = erpStore.applications.find((a) => a.applicationNo === 'MC-AP-000000001');
    const origPay = erpStore.payments.find((p) => p.invoiceNo === 'MC-IN-000000001');
    assert.equal(origApp?.subtotalAmount, 1000);
    assert.equal(origPay?.amount, 1000);

    // 8. Issued note cannot be rejected or hard-deleted (409 / 403)
    assert.equal((await reqJson('POST', `/api/finance/tax-notes/${cm.noteNo}/reject`, 'ADMIN')).status, 409);
    assert.equal((await reqJson('DELETE', `/api/finance/tax-notes/${cm.noteNo}`, 'ADMIN')).status, 403);

    // 9. CGST Sec 34(2) time-limit blocks late Credit Note on FY 2024-25 invoice (deadline 2025-11-30)
    const lateCm = await reqJson('POST', '/api/finance/tax-notes', 'ADMIN', {
      noteType: 'CM',
      originalInvoiceNo: 'MC-IN-000000002',
      issueDate: '2026-12-22',
      reason: 'SALES_RETURN',
      reasonDetails: 'Too late per Sec 34(2)',
      issueImmediately: true,
      lines: [{ description: 'Old service', quantity: 1, unitPrice: 100, gstRatePct: 18 }],
    });
    assert.equal(lateCm.status, 422);
    assert.equal(lateCm.json.code, 'CREDIT_NOTE_TIME_LIMIT_EXCEEDED');

    // 10. Over-credit guard blocks Credit Note exceeding remaining creditable balance (1000 - 236 = 764)
    const excessCm = await reqJson('POST', '/api/finance/tax-notes', 'ADMIN', {
      noteType: 'CM',
      originalInvoiceNo: 'MC-IN-000000001',
      issueDate: '2026-12-22',
      reason: 'TAX_CHARGED_EXCESS',
      reasonDetails: 'Exceeds original invoice',
      issueImmediately: true,
      lines: [{ description: 'Excess', quantity: 1, unitPrice: 800, gstRatePct: 18 }],
    });
    assert.equal(excessCm.status, 422);
    assert.equal(excessCm.json.code, 'CREDIT_NOTE_EXCEEDS_INVOICE');

    // 11. Debit Note IS allowed after Sec 34(2) credit note deadline (no statutory cap on DN!)
    const dnRes = await reqJson(
      'POST',
      '/api/finance/tax-notes',
      'MANAGER',
      {
        noteType: 'DN',
        originalInvoiceNo: 'MC-IN-000000002',
        issueDate: '2026-12-22',
        placeOfSupplyStateCode: '27', // Inter-state (IGST)
        reason: 'ADDITIONAL_SERVICE_FEE',
        reasonDetails: 'Additional filing fee billed later',
        revenueAccountCode: '4001',
        issueImmediately: true,
        lines: [{ description: 'Extra filing fee', hsnSac: '9983', quantity: 1, unitPrice: 100, gstRatePct: 18 }],
      },
      { 'Idempotency-Key': 'dn-issue-1' }
    );
    assert.equal(dnRes.status, 201);
    const dn = dnRes.json.data;
    assert.equal(dn.noteNo, 'MC-DN-000000001');
    assert.equal(dn.isInterState, true);
    assert.equal(dn.igstTotal, 18);
    assert.equal(dn.cgstTotal, 0);
    assert.equal(dn.sgstTotal, 0);
    assert.equal(dn.totalAmount, 118);

    // 12. Draft reject consumes zero CM serials
    const rejDraft = await reqJson('POST', '/api/finance/tax-notes', 'STAFF', {
      noteType: 'CM',
      originalInvoiceNo: 'MC-IN-000000001',
      issueDate: '2026-12-22',
      reason: 'POST_SALE_DISCOUNT',
      reasonDetails: 'Wrong discount draft',
      lines: [{ description: 'Draft item', quantity: 1, unitPrice: 50, gstRatePct: 0 }],
    });
    assert.equal(rejDraft.status, 201);
    assert.equal((await reqJson('POST', `/api/finance/tax-notes/${rejDraft.json.data.recordId}/reject`, 'MANAGER')).status, 200);
    assert.equal(String(mockDb.getDoc(REF_COUNTERS_COLLECTION, 'CM')?.lastSerial), '1');

    // 13. GST summary (GSTR-1 Table 9B): DN (118, tax 18) - CM (236, tax 36) = net (-118, tax -18)
    const sumRes = await reqJson('GET', '/api/finance/tax-notes/gst-summary', 'AUDITOR');
    assert.equal(sumRes.status, 200);
    assert.equal(sumRes.json.data.issuedCreditNoteCount, 1);
    assert.equal(sumRes.json.data.issuedDebitNoteCount, 1);
    assert.equal(sumRes.json.data.rejectedCount, 1);
    assert.equal(sumRes.json.data.netAdjustment.totalTax, -18);
    assert.equal(sumRes.json.data.netAdjustment.totalAmount, -118);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
