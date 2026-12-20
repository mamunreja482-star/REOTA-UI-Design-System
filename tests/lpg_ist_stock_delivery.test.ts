import test from 'node:test';
import assert from 'node:assert/strict';
import express, { RequestHandler } from 'express';
import http from 'node:http';
import {
  buildLpgWhatsAppUrl,
  formatLpgConsumerId,
  getFinancialYearLabel,
  istTimestamp,
  istTodayIso,
  validateAadhaarLast4,
} from '../shared/lpgTypes.js';
import { classifyLpgError, lpgApi, resolveOverviewFallback } from '../frontend/services/lpgApi.js';
import { LPG_TABS, normalizeLpgTabKey } from '../frontend/pages/lpg/IndianOilLpgPage.js';
import { ErpStore } from '../server/erpStore.js';
import { LpgStore } from '../server/lpgStore.js';
import { registerLpgRoutes } from '../server/lpgRoutes.js';
import type { ErpCustomer } from '../server/erpTypes.js';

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
    presentAddress: 'Ward 2, Haripal',
    permanentAddress: 'Ward 2, Haripal',
    sameAsPresent: true,
    segment: 'Regular',
    crmTag: 'Active',
    status: 'Active',
    verificationStatus: 'Verified',
    consents: [
      { category: 'SMS_CONSENT', label: 'SMS', granted: true, recordedAt: null, recordedBy: 'test', verificationMethod: 'Not Set' },
      { category: 'WHATSAPP_CONSENT', label: 'WhatsApp', granted: true, recordedAt: null, recordedBy: 'test', verificationMethod: 'Not Set' },
    ],
    consentHistory: [],
    contactHistory: [],
    notesAndFollowUps: [],
    statusHistory: [],
    createdBy: 'test',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  } as ErpCustomer;
}

async function createTestServer() {
  const erpStore = {
    customers: [makeCustomer('MCC-2026-27-000501', 'Arup Mondal', '9800000501')],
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
      fullName: `Test ${roleHeader}`,
    };
    next();
  };
  registerLpgRoutes(app, lpgStore, erpStore, testAuth);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const reqJson = async (method: string, path: string, role?: string, body?: unknown) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (role) headers['x-test-role'] = role;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as Record<string, any>;
    return { status: res.status, json };
  };
  return { server, reqJson, lpgStore };
}

test('LPG IST helpers, FY rollover, consumer ID format, Aadhaar last-4 & WhatsApp URL', () => {
  // 2027-03-31T20:00:00Z == 2027-04-01T01:30:00+05:30 (IST financial year rollover!)
  const fyBoundary = new Date('2027-03-31T20:00:00.000Z');
  assert.equal(istTodayIso(fyBoundary), '2027-04-01');
  assert.equal(istTimestamp(fyBoundary), '2027-04-01T01:30:00+05:30');
  assert.equal(getFinancialYearLabel(fyBoundary), '2027-28');
  assert.equal(formatLpgConsumerId(1, fyBoundary), 'LPG-2027-28-000001');
  assert.equal(formatLpgConsumerId(42, fyBoundary), 'LPG-2027-28-000042');

  // Aadhaar last-4 validation
  assert.equal(validateAadhaarLast4(''), '');
  assert.equal(validateAadhaarLast4('4829'), '4829');
  assert.throws(
    () => validateAadhaarLast4('123456789012'),
    (err: any) => err.code === 'FULL_AADHAAR_FORBIDDEN' && err.statusCode === 400
  );
  assert.throws(
    () => validateAadhaarLast4('1234 5678 9012'),
    (err: any) => err.code === 'FULL_AADHAAR_FORBIDDEN' && err.statusCode === 400
  );
  assert.throws(
    () => validateAadhaarLast4('12ab'),
    (err: any) => err.code === 'INVALID_AADHAAR_LAST4' && err.statusCode === 400
  );

  // WhatsApp wa.me builder
  assert.equal(
    buildLpgWhatsAppUrl('9800000501', 'Refill due on 2027-01-10'),
    'https://wa.me/919800000501?text=Refill%20due%20on%202027-01-10'
  );
  assert.equal(buildLpgWhatsAppUrl('12345', 'Hi'), '');
});

test('LPG offline fallback rule: 404 throws real error; ONLY offline/5xx falls back', async () => {
  const err404 = Object.assign(new Error('HTTP 404: Endpoint not found'), { status: 404 });
  const err403 = Object.assign(new Error('Forbidden'), { status: 403 });
  const err401 = Object.assign(new Error('Unauthorized'), { status: 401 });
  const err500 = Object.assign(new Error('HTTP 500: Internal Server Error'), { status: 500 });
  const err503 = Object.assign(new Error('Service Unavailable'), { status: 503 });
  const errNet = new TypeError('Failed to fetch');

  assert.equal(classifyLpgError(err404), 'NOT_FOUND_404');
  assert.equal(classifyLpgError(err403), 'CLIENT_ERROR');
  assert.equal(classifyLpgError(err401), 'CLIENT_ERROR');
  assert.equal(classifyLpgError(err500), 'SERVER_5XX');
  assert.equal(classifyLpgError(err503), 'SERVER_5XX');
  assert.equal(classifyLpgError(errNet), 'OFFLINE');

  assert.equal(resolveOverviewFallback(err404), null);
  assert.equal(resolveOverviewFallback(err403), null);
  assert.equal(resolveOverviewFallback(err401), null);
  assert.equal(resolveOverviewFallback(err500)?.fallbackMode, 'server-error');
  assert.equal(resolveOverviewFallback(errNet)?.fallbackMode, 'offline-draft');

  // Verify getOverviewSafe rejects 404 instead of swallowing it into an empty draft
  await assert.rejects(
    () => lpgApi.getOverviewSafe(async () => { throw err404; }),
    (err: any) => err.status === 404
  );

  // Verify getOverviewSafe falls back ONLY on offline / 5xx
  const offRes = await lpgApi.getOverviewSafe(async () => { throw errNet; });
  assert.equal(offRes.fallbackMode, 'offline-draft');
  assert.match(offRes.statusMessage, /Offline draft/i);

  const srvRes = await lpgApi.getOverviewSafe(async () => { throw err503; });
  assert.equal(srvRes.fallbackMode, 'server-error');
  assert.match(srvRes.statusMessage, /Server error/i);
});

test('LPG sidebar tab keys normalize cleanly including Daily Cash & Stock and Audit Logs', () => {
  const ids = new Set(LPG_TABS.map((t) => t.id));
  for (const required of [
    'overview',
    'consumers',
    'connections',
    'bookings',
    'booking-ref',
    'deliveries',
    'reminders',
    'followups',
    'services',
    'replacement',
    'payments',
    'cash-register',
    'passbook',
    'distributors',
    'complaints',
    'audit-logs',
  ]) {
    assert.ok(ids.has(required as any), `Missing LPG tab: ${required}`);
    assert.equal(normalizeLpgTabKey(required), required);
  }
});

test('LPG end-to-end: distributor unique code, consumer A-F ID/Aadhaar, GET routes, stock ledger/verify/reverse, delivery auto-effects, audit before/after & hard-delete blocks', async () => {
  const { server, reqJson } = await createTestServer();
  try {
    // 1. Add distributor & reject duplicate code (case-insensitive)
    const d1 = await reqJson('POST', '/api/v1/lpg/distributors', 'MANAGER', {
      code: 'iocl-001',
      name: 'Haripal Indane Agency',
      phone: '9800001111',
      areaCovered: 'Haripal Block',
      agencyType: 'Indane',
      status: 'Active',
      notes: 'Main godown',
    });
    assert.equal(d1.status, 201);
    assert.equal(d1.json.data.code, 'IOCL-001');
    assert.equal(d1.json.data.agencyType, 'Indane');
    assert.equal(d1.json.data.status, 'Active');

    const dDup = await reqJson('POST', '/api/v1/lpg/distributors', 'ADMIN', {
      code: 'IOCL-001',
      name: 'Duplicate Agency',
    });
    assert.equal(dDup.status, 409);
    assert.equal(dDup.json.code, 'DUPLICATE_DISTRIBUTOR_CODE');

    // 2. Consumer A-F creation: reject full Aadhaar aliases & >4 digits, accept last 4 digits
    const badFullAlias = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000501',
      consumerNumber: 'IO-BAD-1',
      aadhaarNumber: '123456789012',
    });
    assert.equal(badFullAlias.status, 400);
    assert.equal(badFullAlias.json.code, 'FULL_AADHAAR_FORBIDDEN');

    const badFullLast4 = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000501',
      consumerNumber: 'IO-BAD-2',
      aadhaarLast4: '123456789012',
    });
    assert.equal(badFullLast4.status, 400);
    assert.equal(badFullLast4.json.code, 'FULL_AADHAAR_FORBIDDEN');

    const conn = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000501',
      consumerNumber: 'IO-712405-5001',
      lpgId: '20000000000000001',
      svNumber: 'SV-5001',
      connectionType: 'Domestic 14.2 kg',
      category: 'Ujjwala',
      distributorId: d1.json.data.distributorId,
      kycStatus: 'Verified',
      appRegistrationStatus: 'Assisted Setup Pending',
      cscFee: 30,
      govtFee: 0,
      portalReferences: [
        { id: 'r1', label: 'Primary Portal', referenceValue: 'PORTAL-5001', refType: 'PRIMARY' },
        { id: 'r2', label: 'Backup Ref', referenceValue: 'PORTAL-5001B', refType: 'SECONDARY' },
      ],
      followUpSlot: 'Morning (10 AM - 1 PM)',
      aadhaarLast4: '4829',
      remarks: 'Linked existing CRM customer',
      smsConsent: true,
      whatsappConsent: true,
    });
    assert.equal(conn.status, 201);
    assert.match(conn.json.data.lpgConsumerId, /^LPG-\d{4}-\d{2}-\d{6}$/);
    assert.equal(conn.json.data.aadhaarLast4, '4829');
    assert.equal(conn.json.data.portalReferences.length, 2);

    // 3. All required GET endpoints respond 200
    for (const ep of [
      '/api/v1/lpg/connections',
      '/api/v1/lpg/bookings',
      '/api/v1/lpg/booking-ref',
      '/api/v1/lpg/deliveries',
      '/api/v1/lpg/cash-register',
      '/api/v1/lpg/stock',
      '/api/v1/lpg/distributors',
      '/api/v1/lpg/complaints',
    ]) {
      const r = await reqJson('GET', ep, 'STAFF');
      assert.equal(r.status, 200, `Expected 200 for GET ${ep}, got ${r.status}`);
    }

    // 4. Stock movement: receive 10 filled 14.2 kg, return 0 empties
    const recv = await reqJson('POST', '/api/v1/lpg/stock/movements', 'STAFF', {
      variant: '14.2 kg',
      bucket: 'FILLED',
      movementType: 'RECEIVED_FILLED',
      quantity: 10,
      referenceId: 'CH-100',
      reason: 'Opening lot',
    });
    assert.equal(recv.status, 201);

    // 5. Delivery auto-effect: filled -1, empty +1, nextRefillDueDate = delivery + 25 days (idempotent)
    const deliv = await reqJson('POST', '/api/v1/lpg/deliveries', 'STAFF', {
      bookingId: '',
      connectionId: conn.json.data.connectionId,
      deliveryDate: '2026-12-01',
      cylinderSerialOut: 'F-01',
      cylinderSerialIn: 'E-01',
      deliveryStaff: 'Ravi',
      status: 'Delivered',
      receiverNote: 'Handed over',
    });
    assert.equal(deliv.status, 201);
    assert.equal(deliv.json.data.stockApplied, true);

    // Updating the same delivered record must NOT double-decrement stock
    const delivUpdate = await reqJson('POST', '/api/v1/lpg/deliveries', 'STAFF', {
      deliveryId: deliv.json.data.deliveryId,
      bookingId: '',
      connectionId: conn.json.data.connectionId,
      deliveryDate: '2026-12-01',
      cylinderSerialOut: 'F-01',
      cylinderSerialIn: 'E-01',
      deliveryStaff: 'Ravi Kumar',
      status: 'Delivered',
      receiverNote: 'Updated staff name',
    });
    assert.equal(delivUpdate.status, 201);

    const stockAfterDeliv = await reqJson('GET', '/api/v1/lpg/stock', 'STAFF');
    const v14 = stockAfterDeliv.json.data.variants.find((v: any) => v.variant === '14.2 kg');
    assert.equal(v14.filled, 9);
    assert.equal(v14.empty, 1);

    const connsAfter = await reqJson('GET', '/api/v1/lpg/connections', 'STAFF');
    assert.equal(connsAfter.json.data[0].nextRefillDueDate, '2026-12-26');

    // 6. Physical verification: Balanced vs Variance Alert
    const verOk = await reqJson('POST', '/api/v1/lpg/stock/verify', 'STAFF', {
      variant: '14.2 kg',
      countedFilled: 9,
      countedEmpty: 1,
      notes: 'Matches godown count',
    });
    assert.equal(verOk.status, 201);
    assert.equal(verOk.json.data.status, 'Balanced');

    const verVar = await reqJson('POST', '/api/v1/lpg/stock/verify', 'STAFF', {
      variant: '14.2 kg',
      countedFilled: 8,
      countedEmpty: 1,
      notes: '1 short',
    });
    assert.equal(verVar.status, 201);
    assert.equal(verVar.json.data.status, 'Variance Alert');
    assert.equal(verVar.json.data.varianceFilled, -1);

    // 7. Reversal requires mandatory reason and blocks double-reversal
    const revNoReason = await reqJson('POST', `/api/v1/lpg/stock/movements/${recv.json.data.movementId}/reverse`, 'STAFF', {
      reason: '   ',
    });
    assert.equal(revNoReason.status, 400);
    assert.equal(revNoReason.json.code, 'REASON_REQUIRED');

    const revOk = await reqJson('POST', `/api/v1/lpg/stock/movements/${recv.json.data.movementId}/reverse`, 'STAFF', {
      reason: 'Entered wrong challan qty',
    });
    assert.equal(revOk.status, 201);

    const revTwice = await reqJson('POST', `/api/v1/lpg/stock/movements/${recv.json.data.movementId}/reverse`, 'STAFF', {
      reason: 'Second attempt',
    });
    assert.equal(revTwice.status, 409);
    assert.equal(revTwice.json.code, 'ALREADY_REVERSED');

    // 8. Hard-delete blocks return 403 IMMUTABLE_RECORD
    for (const delPath of [
      `/api/v1/lpg/distributors/${d1.json.data.distributorId}`,
      `/api/v1/lpg/connections/${conn.json.data.connectionId}`,
      `/api/v1/lpg/deliveries/${deliv.json.data.deliveryId}`,
      `/api/v1/lpg/stock/movements/${recv.json.data.movementId}`,
    ]) {
      const dr = await reqJson('DELETE', delPath, 'ADMIN');
      assert.equal(dr.status, 403, `Expected 403 for DELETE ${delPath}`);
      assert.equal(dr.json.code, 'IMMUTABLE_RECORD');
    }

    // 9. Audit logs include IST timestamp + before/after diff
    const aud = await reqJson('GET', '/api/v1/lpg/audit-logs', 'AUDITOR');
    assert.equal(aud.status, 200);
    const revAudit = aud.json.data.find((a: any) => a.action === 'STOCK_MOVEMENT_REVERSED');
    assert.ok(revAudit, 'Expected STOCK_MOVEMENT_REVERSED audit log');
    assert.match(revAudit.istTimestamp, /\+05:30$/);
    assert.ok(revAudit.before && revAudit.after, 'Expected before/after diff in audit log');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
