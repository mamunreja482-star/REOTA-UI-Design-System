import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { registerErpRoutes } from '../server/erpRoutes.js';
import type { ServerUser } from '../server/types.js';

function setupTestServer() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);

  const custA = {
    customerId: 'CUST-R13-A',
    fullName: 'R13 Citizen A',
    mobile: '9830022201',
    whatsapp: '9830022201',
    email: 'r13a@example.com',
    status: 'Active' as const,
    verificationStatus: 'Verified' as const,
    country: 'India',
    district: 'South 24 Parganas',
    village: 'V',
    consents: [],
    consentHistory: [],
    notesAndFollowUps: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'SYSTEM',
  } as any;
  erp.customers.unshift(custA);

  erp.applications.unshift({
    id: 9101,
    applicationNo: 'APP-R13-DONE',
    customerId: 'CUST-R13-A',
    customerName: 'R13 Citizen A',
    serviceId: 'SRV-1',
    serviceSnapshot: {
      serviceId: 'SRV-1',
      name: 'R13 Service',
      category: 'General',
      serviceCharge: 100,
      govtFee: 0,
      otherCharges: 0,
    },
    status: 'Completed',
    grossBillAmount: 100,
    subtotalAmount: 100,
    discountAmount: 0,
    netPayableAmount: 100,
    totalPaidAmount: 100,
    dueAmount: 0,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  } as any);

  const adminUser = sec.users.find((u) => u.role === 'MASTER_ADMIN' || u.role === 'ADMIN')!;
  const users: Record<string, ServerUser> = {
    admin: adminUser,
    custA: {
      userId: 'U-R13-CUST',
      username: 'r13custa',
      fullName: 'R13 Citizen A',
      email: 'r13a@example.com',
      mobile: '9830022201',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      customerId: 'CUST-R13-A',
    } as any,
    custOther: {
      userId: 'U-R13-OTHER',
      username: 'r13other',
      fullName: 'R13 Other',
      email: 'other@example.com',
      mobile: '9830022201', // same phone but DIFFERENT customerId!
      role: 'CUSTOMER',
      status: 'ACTIVE',
      customerId: 'CUST-R13-DIFFERENT',
    } as any,
  };

  const app = express();
  app.use(express.json());
  const fakeAuth = (req: any, res: any, next: () => void) => {
    const key = String(req.headers['x-test-user'] || '');
    if (!users[key]) return res.status(401).json({ ok: false });
    req.authUser = users[key];
    next();
  };
  registerErpRoutes(app, sec, p3, erp, fakeAuth);

  return new Promise<{
    baseUrl: string;
    close: () => Promise<void>;
    erp: ErpStore;
    sec: SecurityStore;
  }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
        erp,
        sec,
      });
    });
  });
}

async function reqJson(baseUrl: string, path: string, method: string, user: string, body: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': user },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('R1-3: duplicate POST always returns 409 even for Master Admin; edits only via PATCH with identity validation and before/after audit', async () => {
  const ctx = await setupTestServer();
  try {
    // 1. Initial legitimate POST succeeds
    const first = await reqJson(ctx.baseUrl, '/api/erp/feedback', 'POST', 'custA', {
      applicationNo: 'APP-R13-DONE',
      rating: 4,
      comments: 'Original honest review',
    });
    assert.equal(first.status, 201);
    const fbNo = first.body.data.feedbackNo;

    // 2. Duplicate POST by Master Admin MUST return 409 and NOT overwrite
    const dupAdmin = await reqJson(ctx.baseUrl, '/api/erp/feedback', 'POST', 'admin', {
      applicationNo: 'APP-R13-DONE',
      customerId: 'CUST-R13-A',
      rating: 10,
      comments: 'Admin trying to overwrite via POST',
    });
    assert.equal(dupAdmin.status, 409);

    const saved = ctx.erp.feedbacks.find((f) => f.feedbackNo === fbNo)!;
    assert.equal(saved.rating, 4);
    assert.equal(saved.comments, 'Original honest review');

    // 3. Even if allowAdminEdit is true, duplicate POST still returns 409
    saved.allowAdminEdit = true;
    const dupAllowed = await reqJson(ctx.baseUrl, '/api/erp/feedback', 'POST', 'custA', {
      applicationNo: 'APP-R13-DONE',
      rating: 9,
      comments: 'Trying to overwrite via POST with allowAdminEdit',
    });
    assert.equal(dupAllowed.status, 409);
    assert.equal(saved.rating, 4);

    // 4. PATCH by different customerId sharing same phone number MUST be rejected (403)
    const spoofingPatch = await reqJson(ctx.baseUrl, `/api/erp/feedback/${fbNo}`, 'PATCH', 'custOther', {
      rating: 10,
      comments: 'Spoofed phone owner',
    });
    assert.equal(spoofingPatch.status, 403);

    // 5. PATCH trying to tamper identity field (customerId / applicationNo) MUST be rejected (422)
    const tamperIdentity = await reqJson(ctx.baseUrl, `/api/erp/feedback/${fbNo}`, 'PATCH', 'admin', {
      customerId: 'CUST-SOMEONE-ELSE',
      rating: 8,
    });
    assert.equal(tamperIdentity.status, 422);

    // 6. Invalid rating in PATCH MUST be rejected (422)
    const badRating = await reqJson(ctx.baseUrl, `/api/erp/feedback/${fbNo}`, 'PATCH', 'admin', {
      rating: 99,
    });
    assert.equal(badRating.status, 422);

    // 7. Legitimate Admin PATCH succeeds and records before/after audit log + ERP activity
    const patchOk = await reqJson(ctx.baseUrl, `/api/erp/feedback/${fbNo}`, 'PATCH', 'admin', {
      rating: 8,
      comments: 'Updated after resolution call',
      internalRemarks: 'Customer satisfied after callback',
    });
    assert.equal(patchOk.status, 200);
    assert.equal(saved.rating, 8);
    assert.equal(saved.comments, 'Updated after resolution call');

    const auditEntry = ctx.sec.auditLogs.find(
      (a) => a.action === 'UPDATE_CUSTOMER_FEEDBACK' && a.targetId === fbNo
    );
    assert.ok(auditEntry, 'Security audit log entry must exist');
    assert.ok(auditEntry.details.includes('Original honest review'));
    assert.ok(auditEntry.details.includes('Updated after resolution call'));

    const activityEntry = ctx.erp.activities.find(
      (a) => a.action === 'UPDATE_CUSTOMER_FEEDBACK' && (a.previousValue || '').includes('Original honest review')
    );
    assert.ok(activityEntry, 'ERP activity before/after entry must exist');
    assert.ok((activityEntry.newValue || '').includes('Updated after resolution call'));
  } finally {
    await ctx.close();
  }
});
