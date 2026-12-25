import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express, { RequestHandler } from 'express';
import http from 'node:http';
import {
  addIsoMonths,
  assertNoEkycSensitiveData,
  calculateSurakshaHoseDueList,
} from '../shared/lpgTypes.js';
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
  const customers = [
    makeCustomer('MCC-2026-27-000801', 'Rina Das', '9800000801'),
    makeCustomer('MCC-2026-27-000802', 'Bikash Roy', '9800000802'),
  ];
  const erpStore = { customers } as unknown as ErpStore;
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
  const reqJson = async (method: string, urlPath: string, role?: string, body?: unknown) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (role) headers['x-test-role'] = role;
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as Record<string, any>;
    return { status: res.status, json };
  };
  return { server, reqJson, lpgStore, customers };
}

test('Phase 8 — Pure helpers: addIsoMonths clamping, never-invented hose interval & e-KYC sensitive-data guard', () => {
  // Month-end clamping (non-leap and leap year)
  assert.equal(addIsoMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addIsoMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addIsoMonths('2024-12-24', 24), '2026-12-24');

  // Sensitive e-KYC fields rejected
  assert.throws(() => assertNoEkycSensitiveData({ aadhaarNumber: '123456789012' }));
  assert.throws(() => assertNoEkycSensitiveData({ aadhaarLast4: '1234' }));
  assert.throws(() => assertNoEkycSensitiveData({ biometrics: 'base64-template' }));
  assert.throws(() => assertNoEkycSensitiveData({ fingerprint: 'raw' }));
  assert.throws(() => assertNoEkycSensitiveData({ ekycOtp: '123456' }));
  assert.throws(() => assertNoEkycSensitiveData({ ekycNote: 'Verified using 1234 5678 9012' }));
  assert.doesNotThrow(() => assertNoEkycSensitiveData({ ekycStatus: 'Done', ekycDate: '2026-12-24' }));

  // Unset interval NEVER invents a due date
  const unsetResult = calculateSurakshaHoseDueList({
    connections: [
      {
        connectionId: 'LPGC-1',
        customerId: 'MCC-1',
        consumerNumber: 'C1',
        lpgId: '',
        connectionType: 'Domestic 14.2 kg',
        category: 'General',
        distributorId: '',
        svNumber: '',
        connectionDate: '2025-01-01',
        kycStatus: 'Pending',
        ekycStatus: 'Not checked',
        ekycDate: null,
        surakshaHoseReplacedDate: '2024-01-01',
        appRegistrationStatus: 'Not Using App',
        appRegistrationNote: '',
        activeStatus: 'Active',
        lastDeliveredDate: null,
        createdBy: 'test',
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2025-01-01T00:00:00Z',
      },
    ],
    customerNamesById: new Map([['MCC-1', 'Test']]),
    intervalMonths: null,
    todayIso: '2026-12-24',
  });
  assert.equal(unsetResult.intervalConfigured, false);
  assert.equal(unsetResult.intervalMonths, null);
  assert.equal(unsetResult.items.length, 0);
});

test('Phase 8 — e-KYC status/date synced to CRM profile, filter & Aadhaar/OTP/biometric blocking', async () => {
  const { server, reqJson, customers } = await createTestServer();
  try {
    // Reject Aadhaar/OTP/biometrics on connection creation
    const badAadhaar = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: customers[0].customerId,
      consumerNumber: 'IO-P8-BAD1',
      aadhaarNumber: '123456789012',
    });
    assert.equal(badAadhaar.status, 400);
    assert.equal(badAadhaar.json.error?.code, 'FORBIDDEN_EKYC_FIELD');

    const badBio = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: customers[0].customerId,
      consumerNumber: 'IO-P8-BAD2',
      biometric: 'raw-scan',
    });
    assert.equal(badBio.status, 400);
    assert.equal(badBio.json.error?.code, 'FORBIDDEN_EKYC_FIELD');

    // Create two clean connections
    const c1 = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: customers[0].customerId,
      consumerNumber: 'IO-P8-001',
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.json.data.ekycStatus, 'Not checked');
    assert.equal(customers[0].lpgProfile?.ekycStatus, 'Not checked');

    const c2 = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: customers[1].customerId,
      consumerNumber: 'IO-P8-002',
      connectionType: 'Domestic 14.2 kg',
      category: 'Ujjwala',
      ekycStatus: 'Pending',
      ekycDate: '2026-12-20',
    });
    assert.equal(c2.status, 201);
    assert.equal(c2.json.data.ekycStatus, 'Pending');
    assert.equal(c2.json.data.ekycDate, '2026-12-20');

    // Reject OTP / Aadhaar / biometrics on dedicated e-KYC endpoint
    const ekycOtp = await reqJson('PATCH', `/api/v1/lpg/connections/${c1.json.data.connectionId}/ekyc`, 'STAFF', {
      ekycStatus: 'Done',
      otp: '998877',
    });
    assert.equal(ekycOtp.status, 400);
    assert.equal(ekycOtp.json.error?.code, 'FORBIDDEN_CREDENTIAL_FIELD');

    const ekycAadhaar = await reqJson('PATCH', `/api/v1/lpg/connections/${c1.json.data.connectionId}/ekyc`, 'STAFF', {
      ekycStatus: 'Done',
      aadhaarNumber: '222233334444',
    });
    assert.equal(ekycAadhaar.status, 400);
    assert.equal(ekycAadhaar.json.error?.code, 'FORBIDDEN_EKYC_FIELD');

    const ekycRawDigits = await reqJson('PATCH', `/api/v1/lpg/connections/${c1.json.data.connectionId}/ekyc`, 'STAFF', {
      ekycStatus: 'Done',
      ekycRemarks: 'done with 2222 3333 4444',
    });
    assert.equal(ekycRawDigits.status, 400);
    assert.equal(ekycRawDigits.json.error?.code, 'FORBIDDEN_EKYC_VALUE');

    // Invalid date rejected
    const badDate = await reqJson('PATCH', `/api/v1/lpg/connections/${c1.json.data.connectionId}/ekyc`, 'STAFF', {
      ekycStatus: 'Done',
      ekycDate: '24-12-2026',
    });
    assert.equal(badDate.status, 400);
    assert.equal(badDate.json.error?.code, 'INVALID_DATE');

    // Valid e-KYC update syncs onto CRM lpgProfile and filters cleanly
    const ekycDone = await reqJson('PATCH', `/api/v1/lpg/connections/${c1.json.data.connectionId}/ekyc`, 'STAFF', {
      ekycStatus: 'Done',
      ekycDate: '2026-12-24',
    });
    assert.equal(ekycDone.status, 200);
    assert.equal(ekycDone.json.data.ekycStatus, 'Done');
    assert.equal(ekycDone.json.data.ekycDate, '2026-12-24');
    assert.equal(customers[0].lpgProfile?.ekycStatus, 'Done');
    assert.equal(customers[0].lpgProfile?.ekycDate, '2026-12-24');

    const doneList = await reqJson('GET', '/api/v1/lpg/connections?ekycStatus=Done', 'STAFF');
    assert.equal(doneList.status, 200);
    assert.equal(doneList.json.data.length, 1);
    assert.equal(doneList.json.data[0].consumerNumber, 'IO-P8-001');

    const pendingConsumers = await reqJson('GET', '/api/v1/lpg/consumers?ekycStatus=Pending', 'STAFF');
    assert.equal(pendingConsumers.status, 200);
    assert.equal(pendingConsumers.json.data.length, 1);
    assert.equal(pendingConsumers.json.data[0].customerId, customers[1].customerId);

    const audit = await reqJson('GET', '/api/v1/lpg/audit-logs', 'ADMIN');
    assert.ok(audit.json.data.some((l: any) => l.action === 'EKYC_UPDATED'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Phase 8 — Suraksha hose replacement date, Settings interval (never invented) & due list', async () => {
  const { server, reqJson, customers } = await createTestServer();
  try {
    const c1 = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: customers[0].customerId,
      consumerNumber: 'IO-H-001',
      connectionType: 'Domestic 14.2 kg',
    });
    const c2 = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: customers[1].customerId,
      consumerNumber: 'IO-H-002',
      connectionType: 'Domestic 14.2 kg',
    });

    // Record hose replacement date on c1; leave c2 blank
    const h1 = await reqJson('PATCH', `/api/v1/lpg/connections/${c1.json.data.connectionId}/hose`, 'STAFF', {
      surakshaHoseReplacedDate: '2024-11-01',
    });
    assert.equal(h1.status, 200);
    assert.equal(h1.json.data.surakshaHoseReplacedDate, '2024-11-01');
    assert.equal(customers[0].lpgProfile?.surakshaHoseReplacedDate, '2024-11-01');

    // Before Settings interval is set, due list returns unconfigured & empty (NEVER invents default)
    const dueUnset = await reqJson('GET', '/api/v1/lpg/hose-due-list', 'STAFF');
    assert.equal(dueUnset.status, 200);
    assert.equal(dueUnset.json.data.intervalConfigured, false);
    assert.equal(dueUnset.json.data.intervalMonths, null);
    assert.equal(dueUnset.json.data.items.length, 0);
    assert.equal(dueUnset.json.data.missingDateCount, 1);

    // Reject invalid intervals
    const badZero = await reqJson('PATCH', '/api/v1/lpg/settings', 'ADMIN', { surakshaHoseIntervalMonths: 0 });
    assert.equal(badZero.status, 400);
    assert.equal(badZero.json.error?.code, 'INVALID_HOSE_INTERVAL');

    const badHigh = await reqJson('PATCH', '/api/v1/lpg/settings', 'ADMIN', { surakshaHoseIntervalMonths: 180 });
    assert.equal(badHigh.status, 400);
    assert.equal(badHigh.json.error?.code, 'INVALID_HOSE_INTERVAL');

    // Configure 24-month interval in Settings
    const setInt = await reqJson('PATCH', '/api/v1/lpg/settings', 'ADMIN', { surakshaHoseIntervalMonths: 24 });
    assert.equal(setInt.status, 200);
    assert.equal(setInt.json.data.surakshaHoseIntervalMonths, 24);

    // Add a newer hose date on c2 to check sort order
    await reqJson('PATCH', `/api/v1/lpg/connections/${c2.json.data.connectionId}/hose`, 'STAFF', {
      surakshaHoseReplacedDate: '2026-06-01',
    });

    const dueList = await reqJson('GET', '/api/v1/lpg/hose-due-list', 'STAFF');
    assert.equal(dueList.status, 200);
    assert.equal(dueList.json.data.intervalConfigured, true);
    assert.equal(dueList.json.data.intervalMonths, 24);
    assert.equal(dueList.json.data.missingDateCount, 0);
    assert.equal(dueList.json.data.items.length, 2);
    assert.equal(dueList.json.data.items[0].consumerNumber, 'IO-H-001');
    assert.equal(dueList.json.data.items[0].nextDueDate, '2026-11-01');
    assert.equal(dueList.json.data.items[1].consumerNumber, 'IO-H-002');
    assert.equal(dueList.json.data.items[1].nextDueDate, '2028-06-01');

    // Clearing interval returns to unconfigured state
    await reqJson('PATCH', '/api/v1/lpg/settings', 'ADMIN', { surakshaHoseIntervalMonths: null });
    const dueCleared = await reqJson('GET', '/api/v1/lpg/hose-due-list', 'STAFF');
    assert.equal(dueCleared.json.data.intervalConfigured, false);
    assert.equal(dueCleared.json.data.items.length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Phase 8 — Cylinder register: manual adjustment with reason, delivery auto-update, NEVER counted twice & immutable ledger', async () => {
  const { server, reqJson, customers } = await createTestServer();
  try {
    const conn = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: customers[0].customerId,
      consumerNumber: 'IO-CYL-001',
      connectionType: 'Domestic 14.2 kg',
    });
    const bk = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: conn.json.data.connectionId,
      customerId: customers[0].customerId,
      cylinderType: '14.2 kg Domestic',
      bookingDate: '2026-12-24',
      status: 'Booked',
      cylinderAmount: 900,
      serviceFee: 0,
      paymentMode: 'Due',
    });
    assert.equal(bk.status, 201);

    // Reject manual adjustment without reason
    const adjNoReason = await reqJson('POST', '/api/v1/lpg/cylinders/adjust', 'STAFF', {
      variant: '14.2 kg Domestic',
      filledDelta: 10,
      emptyDelta: 0,
      holderType: 'Godown',
      holderName: 'Main Godown',
      reason: '   ',
    });
    assert.equal(adjNoReason.status, 400);
    assert.equal(adjNoReason.json.error?.code, 'REASON_REQUIRED');

    // Reject zero delta adjustment
    const adjZero = await reqJson('POST', '/api/v1/lpg/cylinders/adjust', 'STAFF', {
      variant: '14.2 kg Domestic',
      filledDelta: 0,
      emptyDelta: 0,
      holderType: 'Godown',
      holderName: 'Main Godown',
      reason: 'Nothing changed',
    });
    assert.equal(adjZero.status, 400);
    assert.equal(adjZero.json.error?.code, 'INVALID_ADJUSTMENT');

    // Opening stock manual adjustment (+10 filled, +2 empty)
    const adjOk = await reqJson('POST', '/api/v1/lpg/cylinders/adjust', 'STAFF', {
      variant: '14.2 kg Domestic',
      filledDelta: 10,
      emptyDelta: 2,
      holderType: 'Godown',
      holderName: 'Main Godown',
      reason: 'Opening physical count',
    });
    assert.equal(adjOk.status, 201);
    assert.equal(adjOk.json.data.stock.filled, 10);
    assert.equal(adjOk.json.data.stock.empty, 2);

    // First Delivered delivery: filled 10 -> 9, empty 2 -> 3
    const dl1 = await reqJson('POST', '/api/v1/lpg/deliveries', 'STAFF', {
      bookingId: bk.json.data.bookingId,
      connectionId: conn.json.data.connectionId,
      deliveryDate: '2026-12-24',
      cylinderSerialOut: 'FILL-901',
      cylinderSerialIn: 'EMP-101',
      deliveryStaff: 'Suman',
      status: 'Delivered',
      receiverNote: 'Delivered to door',
    });
    assert.equal(dl1.status, 201);
    assert.equal(dl1.json.data.cylinderStockApplied, true);
    const mvId = dl1.json.data.cylinderMovementId;
    assert.ok(mvId);

    // Re-updating the SAME deliveryId MUST NOT double-count
    const dl1Update = await reqJson('POST', '/api/v1/lpg/deliveries', 'STAFF', {
      deliveryId: dl1.json.data.deliveryId,
      bookingId: bk.json.data.bookingId,
      connectionId: conn.json.data.connectionId,
      deliveryDate: '2026-12-24',
      cylinderSerialOut: 'FILL-901',
      cylinderSerialIn: 'EMP-101',
      deliveryStaff: 'Suman Ghosh',
      status: 'Delivered',
      receiverNote: 'Corrected staff full name',
    });
    assert.equal(dl1Update.status, 201);
    assert.equal(dl1Update.json.data.cylinderMovementId, mvId);

    // Posting a DUPLICATE delivery for the SAME bookingId MUST NOT double-count
    const dlDupBooking = await reqJson('POST', '/api/v1/lpg/deliveries', 'STAFF', {
      bookingId: bk.json.data.bookingId,
      connectionId: conn.json.data.connectionId,
      deliveryDate: '2026-12-24',
      cylinderSerialOut: 'FILL-901',
      cylinderSerialIn: 'EMP-101',
      deliveryStaff: 'Suman Ghosh',
      status: 'Delivered',
      receiverNote: 'Duplicate retry',
    });
    assert.equal(dlDupBooking.status, 201);
    assert.equal(dlDupBooking.json.data.cylinderStockApplied, false);

    // Verify exact final counts and holder tracking
    const reg = await reqJson('GET', '/api/v1/lpg/cylinders', 'STAFF');
    assert.equal(reg.status, 200);
    const row14 = reg.json.data.stock.find((r: any) => r.variant === '14.2 kg Domestic');
    assert.equal(row14.filled, 9);
    assert.equal(row14.empty, 3);
    const deliveryMovements = reg.json.data.movements.filter((m: any) => m.sourceType === 'DELIVERY');
    assert.equal(deliveryMovements.length, 1);
    assert.equal(deliveryMovements[0].holderType, 'Customer');
    assert.equal(deliveryMovements[0].holderName, 'Rina Das');

    // Movement immutability blocks (PATCH/PUT/DELETE)
    for (const method of ['PATCH', 'PUT', 'DELETE'] as const) {
      const blocked = await reqJson(method, `/api/v1/lpg/cylinders/movements/${mvId}`, 'ADMIN', {
        reason: 'Try mutate',
      });
      assert.equal(blocked.status, 403, `Expected 403 for ${method} on cylinder movement`);
      assert.equal(blocked.json.error?.code, 'IMMUTABLE_RECORD');
    }

    const audit = await reqJson('GET', '/api/v1/lpg/audit-logs', 'ADMIN');
    assert.ok(audit.json.data.some((l: any) => l.action === 'CYLINDER_ADJUSTED'));
    assert.ok(audit.json.data.some((l: any) => l.action === 'CYLINDER_DELIVERY_APPLIED'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Phase 8 — UI markers for e-KYC filter, Suraksha hose due list, Settings interval & Cylinder register', () => {
  const panelsA = fs.readFileSync(path.resolve('frontend/pages/lpg/LpgSubPanelsA.tsx'), 'utf8');
  const panelsB = fs.readFileSync(path.resolve('frontend/pages/lpg/LpgSubPanelsB.tsx'), 'utf8');

  assert.match(panelsA, /conn-ekyc-status/);
  assert.match(panelsA, /conn-ekyc-date/);
  assert.match(panelsA, /conn-ekyc-filter/);
  assert.match(panelsA, /Never store Aadhaar number, OTP, or biometrics/);
  assert.match(panelsA, /conn-hose-date/);
  assert.match(panelsA, /Suraksha Hose Replacement Due List/);
  assert.match(panelsA, /Interval not configured in Settings/);
  assert.match(panelsA, /Cylinder Register \(Filled \/ Empty &amp; Holder\)/);
  assert.match(panelsA, /Manual Cylinder Stock Adjustment/);
  assert.match(panelsA, /Stock Applied/);
  assert.match(panelsB, /lpg-hose-interval-months/);
  assert.match(panelsB, /Suraksha Hose Replacement Interval \(Months\)/);
});
