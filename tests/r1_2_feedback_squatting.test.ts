import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { CscStore } from '../server/cscStore.js';
import { registerErpRoutes } from '../server/erpRoutes.js';
import type { ServerUser } from '../server/types.js';

function setupTestServer() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);
  const csc = new CscStore();

  const custA = {
    customerId: 'CUST-A',
    fullName: 'Customer Alpha',
    mobile: '9830011101',
    whatsapp: '9830011101',
    email: 'alpha@example.com',
    status: 'Active' as const,
    verificationStatus: 'Verified' as const,
    country: 'India',
    district: 'South 24 Parganas',
    village: 'Alpha',
    consents: [],
    consentHistory: [],
    notesAndFollowUps: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'SYSTEM',
  } as any;
  const custB = {
    ...custA,
    customerId: 'CUST-B',
    fullName: 'Customer Beta',
    mobile: '9830011102',
    whatsapp: '9830011102',
    email: 'beta@example.com',
  };
  erp.customers.unshift(custA, custB);

  const mkApp = (applicationNo: string, customerId: string, customerName: string, status: string) =>
    ({
      id: 9000 + erp.applications.length,
      applicationNo,
      customerId,
      customerName,
      serviceId: 'SRV-1',
      serviceSnapshot: {
        serviceId: 'SRV-1',
        name: 'Test Service',
        category: 'General',
        serviceCharge: 100,
        govtFee: 0,
        otherCharges: 0,
      },
      status,
      grossBillAmount: 100,
      subtotalAmount: 100,
      discountAmount: 0,
      netPayableAmount: 100,
      totalPaidAmount: 100,
      dueAmount: 0,
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
    }) as any;

  erp.applications.unshift(
    mkApp('APP-A-DONE', 'CUST-A', 'Customer Alpha', 'Completed'),
    mkApp('APP-A-OPEN', 'CUST-A', 'Customer Alpha', 'Processing'),
    mkApp('APP-B-DONE', 'CUST-B', 'Customer Beta', 'Completed')
  );

  erp.payments.unshift(
    {
      id: 1,
      transactionId: 'TXN-A-DONE',
      receiptNo: 'MCR-2026-27-000101',
      invoiceNo: 'MCI-2026-27-000101',
      applicationNo: 'APP-A-DONE',
      customerId: 'CUST-A',
      customerName: 'Customer Alpha',
      serviceId: 'SRV-1',
      serviceName: 'Test Service',
      counterCode: 'C1',
      collectedBy: 'STAFF-1',
      paymentType: 'Full',
      paymentMethod: 'Cash',
      amount: 100,
      verificationStatus: 'Confirmed',
      verifiedBy: 'STAFF-1',
      verifiedAt: '2026-12-10T00:00:00.000Z',
      recordedAt: '2026-12-10T00:00:00.000Z',
      notes: '',
    } as any,
    {
      id: 2,
      transactionId: 'TXN-A-OPEN',
      receiptNo: 'MCR-2026-27-000102',
      invoiceNo: 'MCI-2026-27-000102',
      applicationNo: 'APP-A-OPEN',
      customerId: 'CUST-A',
      customerName: 'Customer Alpha',
      serviceId: 'SRV-1',
      serviceName: 'Test Service',
      counterCode: 'C1',
      collectedBy: 'STAFF-1',
      paymentType: 'Full',
      paymentMethod: 'Cash',
      amount: 100,
      verificationStatus: 'Confirmed',
      verifiedBy: 'STAFF-1',
      verifiedAt: '2026-12-10T00:00:00.000Z',
      recordedAt: '2026-12-10T00:00:00.000Z',
      notes: '',
    } as any,
    {
      id: 3,
      transactionId: 'TXN-B-DONE',
      receiptNo: 'MCR-2026-27-000103',
      invoiceNo: 'MCI-2026-27-000103',
      applicationNo: 'APP-B-DONE',
      customerId: 'CUST-B',
      customerName: 'Customer Beta',
      serviceId: 'SRV-1',
      serviceName: 'Test Service',
      counterCode: 'C1',
      collectedBy: 'STAFF-1',
      paymentType: 'Full',
      paymentMethod: 'Cash',
      amount: 100,
      verificationStatus: 'Confirmed',
      verifiedBy: 'STAFF-1',
      verifiedAt: '2026-12-10T00:00:00.000Z',
      recordedAt: '2026-12-10T00:00:00.000Z',
      notes: '',
    } as any
  );

  csc.orders.unshift(
    {
      id: 'CSC-A-DONE',
      orderId: 'CSC-A-DONE',
      customerId: 'CUST-A',
      customerName: 'Customer Alpha',
      mobile: '9830011101',
      applicationStatus: 'Completed',
      selectedServiceName: 'CSC Service A',
    } as any,
    {
      id: 'CSC-A-OPEN',
      orderId: 'CSC-A-OPEN',
      customerId: 'CUST-A',
      customerName: 'Customer Alpha',
      mobile: '9830011101',
      applicationStatus: 'Processing',
      selectedServiceName: 'CSC Service Open',
    } as any,
    {
      id: 'CSC-B-DONE',
      orderId: 'CSC-B-DONE',
      customerId: 'CUST-B',
      customerName: 'Customer Beta',
      mobile: '9830011102',
      applicationStatus: 'Completed',
      selectedServiceName: 'CSC Service B',
    } as any
  );

  const users: Record<string, ServerUser> = {
    custA: {
      userId: 'U-CUST-A',
      username: 'custa',
      fullName: 'Customer Alpha',
      email: 'alpha@example.com',
      mobile: '9830011101',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      customerId: 'CUST-A',
    } as any,
    unlinked: {
      userId: 'U-UNLINKED',
      username: 'unlinked',
      fullName: 'Unlinked User',
      email: 'unlinked@example.com',
      mobile: '9830099999',
      role: 'CUSTOMER',
      status: 'ACTIVE',
    } as any,
  };

  const app = express();
  app.use(express.json());
  app.locals.cscStore = csc;
  const fakeAuth = (req: any, res: any, next: () => void) => {
    const key = String(req.headers['x-test-user'] || '');
    if (!users[key]) return res.status(401).json({ ok: false });
    req.authUser = users[key];
    next();
  };
  registerErpRoutes(app, sec, p3, erp, fakeAuth, undefined, csc);

  return new Promise<{ baseUrl: string; close: () => Promise<void>; erp: ErpStore }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
        erp,
      });
    });
  });
}

async function postFeedback(baseUrl: string, user: string, body: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/api/erp/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': user },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, body: json };
}

test('R1-2: blocks non-existent references (404), other-customer references (403), unlinked accounts (403), and incomplete records (422)', async () => {
  const ctx = await setupTestServer();
  try {
    // Repro 1: Non-existent invoiceNo, applicationNo, cscOrderId -> 404
    const missingInv = await postFeedback(ctx.baseUrl, 'custA', {
      invoiceNo: 'MCI-DOES-NOT-EXIST',
      rating: 8,
      comments: 'Fake invoice',
    });
    assert.equal(missingInv.status, 404);

    const missingApp = await postFeedback(ctx.baseUrl, 'custA', {
      applicationNo: 'APP-DOES-NOT-EXIST',
      rating: 8,
      comments: 'Fake app',
    });
    assert.equal(missingApp.status, 404);

    const missingCsc = await postFeedback(ctx.baseUrl, 'custA', {
      cscOrderId: 'CSC-DOES-NOT-EXIST',
      rating: 8,
      comments: 'Fake CSC order',
    });
    assert.equal(missingCsc.status, 404);

    // Repro 2: Squatting another customer's completed invoiceNo, applicationNo, cscOrderId -> 403
    const squatInv = await postFeedback(ctx.baseUrl, 'custA', {
      invoiceNo: 'MCI-2026-27-000103',
      rating: 9,
      comments: 'Trying to squat Beta invoice',
    });
    assert.equal(squatInv.status, 403);

    const squatApp = await postFeedback(ctx.baseUrl, 'custA', {
      applicationNo: 'APP-B-DONE',
      rating: 9,
      comments: 'Trying to squat Beta app',
    });
    assert.equal(squatApp.status, 403);

    const squatCsc = await postFeedback(ctx.baseUrl, 'custA', {
      cscOrderId: 'CSC-B-DONE',
      rating: 9,
      comments: 'Trying to squat Beta CSC order',
    });
    assert.equal(squatCsc.status, 403);

    // Repro 3: Unlinked customer account cannot submit for ANY reference -> 403
    const unlinkedInv = await postFeedback(ctx.baseUrl, 'unlinked', {
      invoiceNo: 'MCI-2026-27-000101',
      rating: 7,
      comments: 'Unlinked attempt',
    });
    assert.equal(unlinkedInv.status, 403);

    const unlinkedApp = await postFeedback(ctx.baseUrl, 'unlinked', {
      applicationNo: 'APP-A-DONE',
      rating: 7,
      comments: 'Unlinked attempt',
    });
    assert.equal(unlinkedApp.status, 403);

    const unlinkedCsc = await postFeedback(ctx.baseUrl, 'unlinked', {
      cscOrderId: 'CSC-A-DONE',
      rating: 7,
      comments: 'Unlinked attempt',
    });
    assert.equal(unlinkedCsc.status, 403);

    // Repro 4: Incomplete record (Processing) -> 422
    const openInv = await postFeedback(ctx.baseUrl, 'custA', {
      invoiceNo: 'MCI-2026-27-000102',
      rating: 6,
      comments: 'Not completed yet',
    });
    assert.equal(openInv.status, 422);

    const openApp = await postFeedback(ctx.baseUrl, 'custA', {
      applicationNo: 'APP-A-OPEN',
      rating: 6,
      comments: 'Not completed yet',
    });
    assert.equal(openApp.status, 422);

    const openCsc = await postFeedback(ctx.baseUrl, 'custA', {
      cscOrderId: 'CSC-A-OPEN',
      rating: 6,
      comments: 'Not completed yet',
    });
    assert.equal(openCsc.status, 422);

    // Legitimate submissions for own Completed records still succeed (201)
    const okApp = await postFeedback(ctx.baseUrl, 'custA', {
      applicationNo: 'APP-A-DONE',
      invoiceNo: 'MCI-2026-27-000101',
      rating: 9,
      comments: 'Great completed service',
    });
    assert.equal(okApp.status, 201);

    const okCsc = await postFeedback(ctx.baseUrl, 'custA', {
      cscOrderId: 'CSC-A-DONE',
      rating: 10,
      comments: 'Smooth CSC order',
    });
    assert.equal(okCsc.status, 201);
  } finally {
    await ctx.close();
  }
});
