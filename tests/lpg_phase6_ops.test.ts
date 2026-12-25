import test from 'node:test';
import assert from 'node:assert/strict';
import express, { RequestHandler } from 'express';
import http from 'node:http';
import fs from 'node:fs';
import {
  LPG_PAYMENT_MODES,
  computeLpgCollectionSettlement,
  computeLpgPaymentSummary,
  computeLpgRunningBalanceMap,
  istTodayIso,
} from '../shared/lpgTypes.js';
import { ErpStore } from '../server/erpStore.js';
import { LpgStore } from '../server/lpgStore.js';
import { registerLpgRoutes } from '../server/lpgRoutes.js';
import type { ErpCustomer } from '../server/erpTypes.js';
import {
  buildComplaintReceiptInput,
  buildLpgReceiptData,
  buildPaymentReceiptInput,
  buildReplacementReceiptInput,
  buildServiceOrProductReceiptInput,
} from '../frontend/pages/lpg/LpgSharedComponents.js';

function makeCustomer(id: string, fullName: string, mobile: string): ErpCustomer {
  return {
    id: Number(id.slice(-3)),
    customerId: id,
    referenceNo: id.replace(/^MCC-/, 'MCR-'),
    fullName,
    name: fullName,
    fatherOrHusbandName: 'Test Parent',
    dob: '1990-01-01',
    gender: 'Male',
    mobile,
    whatsapp: mobile,
    email: '',
    village: 'Haripal',
    postOffice: 'Haripal',
    policeStation: 'Haripal',
    district: 'Hooghly',
    pinCode: '712405',
    presentAddress: 'Ward 4, Haripal',
    permanentAddress: 'Ward 4, Haripal',
    sameAsPresent: true,
    segment: 'Regular',
    crmTag: 'Active',
    status: 'Active',
    verificationStatus: 'Verified',
    consents: [],
    consentHistory: [],
    contactHistory: [],
    notesAndFollowUps: [],
    statusHistory: [],
    createdBy: 'test',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  } as ErpCustomer;
}

async function createPhase6Server() {
  const erpStore = {
    customers: [
      makeCustomer('MCC-2026-27-000201', 'Rina Das', '9800000201'),
      makeCustomer('MCC-2026-27-000202', 'Suman Roy', '9800000202'),
    ],
  } as unknown as ErpStore;
  const lpgStore = new LpgStore({ persistencePath: null, enableFirestoreSync: false });
  const app = express();
  app.use(express.json());
  const testAuth: RequestHandler = (req, res, next) => {
    const roleHeader = String(req.header('x-test-role') || '');
    if (!roleHeader) {
      res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      return;
    }
    (req as express.Request & { authUser?: { role: string; fullName: string } }).authUser = {
      role: roleHeader.toUpperCase(),
      fullName: String(req.header('x-test-name') || `Test ${roleHeader}`),
    };
    next();
  };
  registerLpgRoutes(app, lpgStore, erpStore, testAuth);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const reqJson = async (method: string, path: string, role: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': role,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as Record<string, any>;
    return { status: res.status, json };
  };
  return { server, reqJson, lpgStore };
}

test('Phase 6 — Services & Products: create, edit with audit diff, Admin-only archive preserving history', async () => {
  const { server, reqJson, lpgStore } = await createPhase6Server();
  try {
    const dist = await reqJson('POST', '/api/v1/lpg/distributors', 'ADMIN', {
      name: 'Haripal Indane Agency',
      code: 'IOCL-H01',
      phone: '9000000001',
      areaCovered: 'Haripal',
    });
    assert.equal(dist.status, 201);
    const distId = dist.json.data.distributorId;

    // Create Service & Product
    const svc = await reqJson('POST', '/api/v1/lpg/services', 'MANAGER', {
      name: 'e-KYC Assistance',
      category: 'LPG Service',
      unitPrice: 50,
      distributorId: distId,
    });
    assert.equal(svc.status, 201);
    assert.equal(svc.json.data.distributorId, distId);

    const prd = await reqJson('POST', '/api/v1/lpg/products', 'MANAGER', {
      name: 'Suraksha Hose 1.5m',
      category: 'Accessory',
      unitPrice: 250,
      stockQty: 5,
      reorderLevel: 2,
      sku: 'HOSE-15',
      distributorId: distId,
    });
    assert.equal(prd.status, 201);
    assert.equal(prd.json.data.stockQty, 5);

    // Edit Service & Product with audit log
    const svcEdit = await reqJson('PATCH', `/api/v1/lpg/services/${svc.json.data.serviceId}`, 'MANAGER', {
      unitPrice: 75,
    });
    assert.equal(svcEdit.status, 200);
    assert.equal(svcEdit.json.data.unitPrice, 75);

    const prdEdit = await reqJson('PATCH', `/api/v1/lpg/products/${prd.json.data.productId}`, 'MANAGER', {
      unitPrice: 280,
      name: 'Suraksha Hose 1.5m ISI',
    });
    assert.equal(prdEdit.status, 200);
    assert.equal(prdEdit.json.data.unitPrice, 280);

    // Create stock adjustment history before archiving
    const adj = await reqJson('POST', `/api/v1/lpg/products/${prd.json.data.productId}/stock`, 'STAFF', {
      delta: -1,
      reason: 'Counter sale',
    });
    assert.equal(adj.status, 200);
    assert.equal(adj.json.data.stockQty, 4);

    // Non-Admin delete must fail (403)
    for (const role of ['STAFF', 'MANAGER', 'AUDITOR']) {
      const deniedSvc = await reqJson('DELETE', `/api/v1/lpg/services/${svc.json.data.serviceId}`, role, {
        reason: 'Not allowed',
      });
      assert.equal(deniedSvc.status, 403, `Expected 403 for ${role} deleting service`);
      const deniedPrd = await reqJson('DELETE', `/api/v1/lpg/products/${prd.json.data.productId}`, role, {
        reason: 'Not allowed',
      });
      assert.equal(deniedPrd.status, 403, `Expected 403 for ${role} deleting product`);
    }

    // Admin delete archives (never hard-deletes) and preserves history
    const archSvc = await reqJson('DELETE', `/api/v1/lpg/services/${svc.json.data.serviceId}`, 'ADMIN', {
      reason: 'Seasonal pause',
    });
    assert.equal(archSvc.status, 200);
    assert.equal(archSvc.json.data.archived, true);
    assert.equal(archSvc.json.data.item.active, false);
    assert.equal(archSvc.json.data.item.archiveReason, 'Seasonal pause');

    const archPrd = await reqJson('DELETE', `/api/v1/lpg/products/${prd.json.data.productId}`, 'ADMIN', {
      reason: 'Replaced by new batch',
    });
    assert.equal(archPrd.status, 200);
    assert.equal(archPrd.json.data.archived, true);
    assert.equal(archPrd.json.data.hasHistory, true);
    assert.equal(archPrd.json.data.item.active, false);
    assert.equal(archPrd.json.data.item.stockQty, 4);

    // Still present in snapshot + audit entries recorded
    const snap = lpgStore.getSnapshot();
    assert.equal(snap.services.length, 1);
    assert.equal(snap.products.length, 1);
    assert.equal(snap.productHistory.length, 1);
    const actions = snap.auditLogs.map((a) => a.action);
    assert.ok(actions.includes('SERVICE_UPDATED'));
    assert.ok(actions.includes('PRODUCT_UPDATED'));
    assert.ok(actions.includes('SERVICE_ARCHIVED'));
    assert.ok(actions.includes('PRODUCT_ARCHIVED'));
  } finally {
    server.close();
  }
});

test('Phase 6 — Replacement: serial tracking, stock adjustment, insufficient stock guard & auto due', async () => {
  const { server, reqJson, lpgStore } = await createPhase6Server();
  try {
    const dist = await reqJson('POST', '/api/v1/lpg/distributors', 'ADMIN', { name: 'Agency One' });
    const conn = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000201',
      consumerNumber: '880000101',
      distributorId: dist.json.data.distributorId,
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
    });
    assert.equal(conn.status, 201);

    const prd = await reqJson('POST', '/api/v1/lpg/products', 'MANAGER', {
      name: 'Pressure Regulator',
      category: 'Accessory',
      unitPrice: 350,
      stockQty: 1,
      reorderLevel: 1,
      distributorId: dist.json.data.distributorId,
    });
    assert.equal(prd.status, 201);

    // Excessive stock deduction rejected
    const badRep = await reqJson('POST', '/api/v1/lpg/replacements', 'STAFF', {
      connectionId: conn.json.data.connectionId,
      productId: prd.json.data.productId,
      itemName: 'Pressure Regulator',
      oldSerial: 'OLD-1',
      newSerial: 'NEW-1',
      reason: 'Defective',
      chargeAmount: 350,
      stockDelta: -5,
    });
    assert.equal(badRep.status, 400);
    assert.equal(badRep.json.error?.code, 'INSUFFICIENT_STOCK');

    // Valid replacement adjusts stock 1 -> 0 and creates due collection for 350
    const rep = await reqJson('POST', '/api/v1/lpg/replacements', 'STAFF', {
      connectionId: conn.json.data.connectionId,
      productId: prd.json.data.productId,
      itemName: 'Pressure Regulator',
      oldSerial: 'REG-OLD-009',
      newSerial: 'REG-NEW-104',
      reason: 'Gas leakage observed',
      chargeAmount: 350,
      stockDelta: -1,
    });
    assert.equal(rep.status, 201);
    assert.equal(rep.json.data.stockDelta, -1);

    // Hard delete blocked
    const delRep = await reqJson('DELETE', `/api/v1/lpg/product-history/${rep.json.data.historyId}`, 'ADMIN');
    assert.equal(delRep.status, 403);
    assert.equal(delRep.json.error?.code, 'IMMUTABLE_RECORD');

    const snap = lpgStore.getSnapshot();
    assert.equal(snap.products[0].stockQty, 0);
    const col = snap.collections.find(
      (c) => c.itemKind === 'Replacement' && c.itemId === rep.json.data.historyId
    );
    assert.ok(col, 'Expected automatic due collection for paid replacement');
    assert.equal(col?.amountDue, 350);
    assert.equal(col?.status, 'Pending');
  } finally {
    server.close();
  }
});

test('Phase 6 — Dues & Cash: partial payment, full payment, overpayment guard, reversal, modes & cash balance', async () => {
  const { server, reqJson, lpgStore } = await createPhase6Server();
  const today = istTodayIso();
  try {
    // Set opening cash 500 and manual refund 150
    const openReg = await reqJson('PUT', '/api/v1/lpg/cash-register', 'MANAGER', {
      date: today,
      openingBalance: 500,
      otherReceipts: 0,
      expenses: 0,
      refunds: 150,
      bankDeposits: 0,
      notes: 'Opening float',
    });
    assert.equal(openReg.status, 200);

    // Create a ₹1000 due collection
    const colRes = await reqJson('POST', '/api/v1/lpg/collections', 'STAFF', {
      customerId: 'MCC-2026-27-000201',
      category: 'Product Sale',
      amountDue: 1000,
      itemKind: 'Product',
      itemId: 'PRD-TEST-1',
      itemName: 'Gas Stove 2-Burner',
      date: today,
    });
    assert.equal(colRes.status, 201);
    const collectionId = colRes.json.data.collectionId;
    assert.equal(colRes.json.data.status, 'Pending');

    // Partial payment ₹400 in Cash
    const p1 = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000201',
      collectionId,
      category: 'Product Sale',
      amount: 400,
      mode: 'Cash',
      date: today,
      remarks: 'Advance cash',
    });
    assert.equal(p1.status, 201);

    let snap = lpgStore.getSnapshot();
    let col = snap.collections.find((c) => c.collectionId === collectionId)!;
    assert.equal(col.amountCollected, 400);
    assert.equal(col.status, 'Partial');
    assert.equal(col.settlementStatus, 'Unsettled');

    // Overpayment ₹700 blocked
    const over = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000201',
      collectionId,
      category: 'Product Sale',
      amount: 700,
      mode: 'UPI',
      date: today,
    });
    assert.equal(over.status, 400);
    assert.equal(over.json.error?.code, 'OVERPAYMENT_NOT_ALLOWED');

    // Full settlement of remaining ₹600 via QR
    const p2 = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000201',
      collectionId,
      category: 'Product Sale',
      amount: 600,
      mode: 'QR',
      date: today,
      remarks: 'Final QR payment',
    });
    assert.equal(p2.status, 201);

    snap = lpgStore.getSnapshot();
    col = snap.collections.find((c) => c.collectionId === collectionId)!;
    assert.equal(col.amountCollected, 1000);
    assert.equal(col.status, 'Settled');
    assert.equal(col.settlementStatus, 'Settled');

    // Payments cannot be edited or deleted (PATCH, PUT, DELETE -> 403)
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      const blocked = await reqJson(method, `/api/v1/lpg/payments/${p2.json.data.paymentId}`, 'ADMIN', {
        amount: 100,
      });
      assert.equal(blocked.status, 403, `Expected 403 for ${method} on payment`);
      assert.equal(blocked.json.error?.code, 'IMMUTABLE_PAYMENT');
    }

    // Non-Admin cannot reverse
    const nonAdminRev = await reqJson('POST', `/api/v1/lpg/payments/${p2.json.data.paymentId}/reverse`, 'MANAGER', {
      reason: 'Manager attempt',
    });
    assert.equal(nonAdminRev.status, 403);

    // Admin reverses ₹600 QR payment -> reopens collection to Partial (₹400 paid, ₹600 balance)
    const revQr = await reqJson('POST', `/api/v1/lpg/payments/${p2.json.data.paymentId}/reverse`, 'ADMIN', {
      reason: 'QR settlement failed at bank',
    });
    assert.equal(revQr.status, 201);
    assert.equal(revQr.json.data.isReversal, true);

    snap = lpgStore.getSnapshot();
    col = snap.collections.find((c) => c.collectionId === collectionId)!;
    assert.equal(col.amountCollected, 400);
    assert.equal(col.status, 'Partial');
    assert.equal(col.settlementStatus, 'Unsettled');
    const settlementView = computeLpgCollectionSettlement(col, snap.paymentTransactions);
    assert.equal(settlementView.balanceDue, 600);
    assert.equal(settlementView.paymentStatus, 'Partial');
    assert.equal(settlementView.settlement, 'Unsettled');
    assert.equal(settlementView.hasReversal, true);

    // Test remaining payment modes: Card, UPI, Bank Transfer, plus a Cash payment + Cash reversal
    const pCard = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000202',
      category: 'Local Service Fee',
      amount: 120,
      mode: 'Card',
      date: today,
    });
    const pUpi = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000202',
      category: 'Local Service Fee',
      amount: 80,
      mode: 'UPI',
      date: today,
    });
    const pBank = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000202',
      category: 'Cylinder Value',
      amount: 950,
      mode: 'Bank Transfer',
      date: today,
    });
    const pCash2 = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000202',
      category: 'Cylinder Value',
      amount: 900,
      mode: 'Cash',
      date: today,
    });
    assert.equal(pCard.status, 201);
    assert.equal(pUpi.status, 201);
    assert.equal(pBank.status, 201);
    assert.equal(pCash2.status, 201);

    const revCash = await reqJson('POST', `/api/v1/lpg/payments/${pCash2.json.data.paymentId}/reverse`, 'ADMIN', {
      reason: 'Duplicate cash entry',
    });
    assert.equal(revCash.status, 201);

    // Verify exact summary across all 5 payment modes
    const summaryRes = await reqJson('GET', `/api/v1/lpg/payments/summary?date=${today}`, 'AUDITOR');
    assert.equal(summaryRes.status, 200);
    const sum = summaryRes.json.data;
    assert.deepEqual(Object.keys(sum.byMode).sort(), [...LPG_PAYMENT_MODES].sort());
    assert.equal(sum.byMode.Cash.received, 1300); // 400 + 900
    assert.equal(sum.byMode.Cash.reversed, 900);
    assert.equal(sum.byMode.Cash.net, 400);
    assert.equal(sum.byMode.QR.received, 600);
    assert.equal(sum.byMode.QR.reversed, 600);
    assert.equal(sum.byMode.QR.net, 0);
    assert.equal(sum.byMode.Card.net, 120);
    assert.equal(sum.byMode.UPI.net, 80);
    assert.equal(sum.byMode['Bank Transfer'].net, 950);
    assert.equal(sum.netTotal, 400 + 0 + 120 + 80 + 950);

    // Verify Cash Register expected closing balance:
    // Opening (500) + Cash Received (1300) - Refunds (manual 150 + cash reversal 900 = 1050) = 750
    const reg = lpgStore.getOrBuildCashRegister(today);
    assert.equal(reg.openingBalance, 500);
    assert.equal(reg.cashReceived, 1300);
    assert.equal(reg.manualRefunds, 150);
    assert.equal(reg.refunds, 1050);
    assert.equal(reg.expectedClosingCash, 750);

    // Verify chronological running balance helper matches final net balance
    snap = lpgStore.getSnapshot();
    const cashRun = computeLpgRunningBalanceMap(snap.paymentTransactions, 500, 'Cash');
    const finalCashRun = cashRun.get(revCash.json.data.paymentId);
    assert.equal(finalCashRun?.runningBalance, 500 + 400 + 900 - 900);

    // Verify computeLpgPaymentSummary matches server endpoint
    const localSummary = computeLpgPaymentSummary(snap.paymentTransactions, today);
    assert.deepEqual(localSummary, sum);
  } finally {
    server.close();
  }
});

test('Phase 6 — Complaints: create, escalate, resolve, audit & hard-delete blocked', async () => {
  const { server, reqJson, lpgStore } = await createPhase6Server();
  try {
    const dist = await reqJson('POST', '/api/v1/lpg/distributors', 'ADMIN', { name: 'Tarakeswar Indane' });
    const conn = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000201',
      consumerNumber: '990000101',
      distributorId: dist.json.data.distributorId,
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
    });

    const cmp = await reqJson('POST', '/api/v1/lpg/complaints', 'STAFF', {
      connectionId: conn.json.data.connectionId,
      type: 'Delayed Delivery',
      priority: 'High',
      summary: 'Refill delayed by 6 days',
    });
    assert.equal(cmp.status, 201);
    assert.equal(cmp.json.data.distributorId, dist.json.data.distributorId);

    const esc = await reqJson('PATCH', `/api/v1/lpg/complaints/${cmp.json.data.complaintId}`, 'STAFF', {
      status: 'Escalated to Distributor',
      escalationNote: 'Ticket #IND-4412 raised with agency desk',
    });
    assert.equal(esc.status, 200);
    assert.equal(esc.json.data.status, 'Escalated to Distributor');
    assert.equal(esc.json.data.escalationNote, 'Ticket #IND-4412 raised with agency desk');
    assert.ok(esc.json.data.escalatedAt);

    const res = await reqJson('PATCH', `/api/v1/lpg/complaints/${cmp.json.data.complaintId}`, 'STAFF', {
      status: 'Resolved',
      resolutionNote: 'Cylinder delivered on priority',
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.status, 'Resolved');
    assert.ok(res.json.data.resolvedAt);

    const del = await reqJson('DELETE', `/api/v1/lpg/complaints/${cmp.json.data.complaintId}`, 'ADMIN');
    assert.equal(del.status, 403);
    assert.equal(del.json.error?.code, 'IMMUTABLE_RECORD');

    const actions = lpgStore.getSnapshot().auditLogs.map((a) => a.action);
    assert.ok(actions.includes('COMPLAINT_ESCALATED'));
    assert.ok(actions.includes('COMPLAINT_RESOLVED'));
  } finally {
    server.close();
  }
});

test('Phase 6 — Receipt builders sanitize secrets & enforce strict UPI QR rules', () => {
  const sp = buildServiceOrProductReceiptInput({
    itemId: 'PRD-001',
    kind: 'Product',
    name: 'Suraksha Hose',
    unitPrice: 250,
    stockQty: 4,
    totalAmount: 250,
    paidAmount: 100,
    amountDue: 150,
    paymentStatus: 'Partial',
    settlementStatus: 'Unsettled',
  });
  sp.fields?.push({ label: 'IndianOil OTP', value: '123456' });
  const spVm = buildLpgReceiptData(sp);
  assert.equal(spVm.showUpiQr, true);
  assert.equal(spVm.amountDue, 150);
  assert.equal(JSON.stringify(spVm).includes('123456'), false);

  const repVm = buildLpgReceiptData(
    buildReplacementReceiptInput({
      historyId: 'HIS-001',
      itemName: 'Regulator',
      oldSerial: 'A1',
      newSerial: 'B2',
      stockDelta: -1,
      chargeAmount: 350,
      paidAmount: 350,
      amountDue: 0,
    })
  );
  assert.equal(repVm.showUpiQr, false);
  assert.equal(repVm.amountDue, 0);

  const revPayVm = buildLpgReceiptData(
    buildPaymentReceiptInput({
      paymentId: 'PAY-002',
      erpReceiptNo: 'MCR-REV-002',
      category: 'Product Sale',
      mode: 'QR',
      amount: 600,
      isReversal: true,
      reversalReason: 'Bank failed',
      remainingDue: 600,
    })
  );
  assert.equal(revPayVm.showUpiQr, false);
  assert.equal(revPayVm.amountDue, 0);

  const cmpVm = buildLpgReceiptData(
    buildComplaintReceiptInput({
      complaintId: 'CMP-001',
      type: 'Delayed Delivery',
      priority: 'High',
      status: 'Escalated to Distributor',
      summary: 'Delayed 5 days',
      escalationNote: 'Raised ticket',
    })
  );
  assert.equal(cmpVm.showUpiQr, false);
  assert.equal(cmpVm.linkedBookingDisplay, 'No linked booking');
});

test('Phase 6 — UI preserves Phase 5 markers and exposes required Phase 6 columns, filters & immutability', () => {
  const panelB = fs.readFileSync('frontend/pages/lpg/LpgSubPanelsB.tsx', 'utf8');
  // Unified Services/Products toolbar, Kind filter, 9 columns
  assert.ok(panelB.includes('idPrefix="lpg-services-products"'));
  assert.ok(panelB.includes('id="sp-kind-filter"'));
  assert.ok(panelB.includes('<option value="Service">Service</option>'));
  assert.ok(panelB.includes('<option value="Product">Product</option>'));
  assert.ok(panelB.includes('<option value="Replacement">Replacement</option>'));
  assert.ok(panelB.includes('<option value="Complaint">Complaint</option>'));
  for (const col of ['Name', 'Kind', 'Rate', 'Stock', 'Distributor', 'Due', 'Payment status', 'Settlement', 'Action']) {
    assert.ok(panelB.includes(`>${col}</th>`), `Missing column header ${col}`);
  }
  // Toolbars & receipt builders
  assert.ok(panelB.includes('idPrefix="lpg-replacements"'));
  assert.ok(panelB.includes('idPrefix="lpg-payments"'));
  assert.ok(panelB.includes('idPrefix="lpg-complaints"'));
  assert.ok(panelB.includes('buildServiceOrProductReceiptInput'));
  assert.ok(panelB.includes('buildReplacementReceiptInput'));
  assert.ok(panelB.includes('buildPaymentReceiptInput'));
  assert.ok(panelB.includes('buildComplaintReceiptInput'));
  // Ensure payment rows only offer Receipt & Admin Reverse (never Edit/Delete)
  const paymentsSection = panelB.slice(panelB.indexOf("tab === 'payments'"), panelB.indexOf("tab === 'cash-register'"));
  assert.ok(paymentsSection.includes('Reverse'));
  assert.ok(paymentsSection.includes('Receipt'));
  assert.equal(paymentsSection.includes('Delete'), false);
  assert.equal(paymentsSection.includes('<Pencil'), false);
  // Preserve Phase 5 markers
  assert.ok(panelB.includes('idPrefix="lpg-followups"'));
  assert.ok(panelB.includes('id="fu-cust-search"'));
  assert.ok(panelB.includes('<LpgCustomerSelector'));
  assert.ok(panelB.includes('buildFollowUpReceiptInput'));
  assert.ok(panelB.includes('<LpgReceiptModal'));
});
