import test from 'node:test';
import assert from 'node:assert/strict';
import express, { RequestHandler } from 'express';
import http from 'node:http';
import fs from 'node:fs';
import { addIsoDays, istTodayIso } from '../shared/lpgTypes.js';
import { ErpStore } from '../server/erpStore.js';
import type { ErpCustomer } from '../server/erpTypes.js';
import { LpgStore } from '../server/lpgStore.js';
import { registerLpgRoutes } from '../server/lpgRoutes.js';
import type { Phase03Store } from '../server/phase03Store.js';
import { buildLpgReceiptData } from '../frontend/pages/lpg/LpgSharedComponents.js';

function makeCustomer(id: string, fullName: string, mobile: string): ErpCustomer {
  return {
    id: Number(id.slice(-3)),
    customerId: id,
    referenceNo: id.replace(/^MCC-/, 'MCR-'),
    fullName,
    name: fullName,
    fatherOrHusbandName: 'Test Parent',
    dob: '1990-01-01',
    gender: 'Female',
    mobile,
    whatsapp: mobile,
    email: '',
    village: 'Mamudpur',
    postOffice: 'Domkal',
    policeStation: 'Domkal',
    district: 'Murshidabad',
    pinCode: '742406',
    presentAddress: 'Mamudpur, Domkal',
    permanentAddress: 'Mamudpur, Domkal',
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

async function createPhase4TestServer() {
  const erpStore = {
    customers: [
      makeCustomer('MCC-2026-27-000201', 'Phase4 Customer One', '9800000201'),
      makeCustomer('MCC-2026-27-000202', 'Phase4 Customer Two', '9800000202'),
    ],
  } as unknown as ErpStore;

  let allocatedCount = 0;
  const mockDocSequence = {
    universal: {
      isNewReferenceEnabled: (code: string) => code === 'LP',
    },
    allocateUniversal: async (code: string) => {
      assert.equal(code, 'LP');
      // Yield once so concurrent requests overlap naturally
      await new Promise((r) => setTimeout(r, 15));
      allocatedCount += 1;
      return {
        referenceNo: `MC-LP-${String(allocatedCount).padStart(9, '0')}`,
      };
    },
  };
  const mockPhase03Store = { docSequence: mockDocSequence } as unknown as Phase03Store;

  const lpgStore = new LpgStore({ persistencePath: null, enableFirestoreSync: false });
  const app = express();
  app.use(express.json());
  const testAuth: RequestHandler = (req, res, next) => {
    const roleHeader = String(req.header('x-test-role') || '');
    if (!roleHeader) {
      res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
      return;
    }
    (req as express.Request & { authUser?: { userId: string; role: string; fullName: string } }).authUser = {
      userId: `usr-${roleHeader.toLowerCase()}`,
      role: roleHeader.toUpperCase(),
      fullName: `Test ${roleHeader.toUpperCase()}`,
    };
    next();
  };

  registerLpgRoutes(app, lpgStore, erpStore, testAuth, mockPhase03Store);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const reqJson = async (
    method: string,
    path: string,
    role: string,
    body?: unknown,
    extraHeaders?: Record<string, string>
  ) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-test-role': role,
        ...(extraHeaders || {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as Record<string, any>;
    return { status: res.status, json };
  };

  return {
    server,
    reqJson,
    lpgStore,
    getAllocatedCount: () => allocatedCount,
  };
}

test('Phase 4 — Server duplicate-booking guard, override RBAC, minBookingGapDays settings & cancelled exclusion', async () => {
  const { server, reqJson, lpgStore, getAllocatedCount } = await createPhase4TestServer();
  try {
    // 1. Seed a connection for customer 1
    const connRes = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000201',
      consumerNumber: '708958168',
      lpgId: '12345678901234567',
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
      distributorId: '',
      svNumber: 'SV-001',
      connectionDate: '2026-12-01',
      kycStatus: 'Pending',
      appRegistrationStatus: 'Not Using App',
      appRegistrationNote: '',
    });
    assert.equal(connRes.status, 201);
    const connId = connRes.json.data.connectionId;
    const today = istTodayIso();

    // 2. First open booking succeeds and consumes 1 MC-LP serial
    const firstBk = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: connId,
      customerId: 'MCC-2026-27-000201',
      cylinderType: '14.2 kg Domestic',
      bookingDate: today,
      status: 'Pending Verification',
      officialBookingRef: '',
      cylinderAmount: 900,
      serviceFee: 20,
      paymentMode: 'Due',
      notes: 'First open booking',
    });
    assert.equal(firstBk.status, 201);
    assert.equal(firstBk.json.data.internalErpRef, 'MC-LP-000000001');
    assert.equal(getAllocatedCount(), 1);

    // 3. Second booking while first is open -> 409 DUPLICATE_BOOKING_WARNING & consumes 0 serials!
    const dupBlocked = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: connId,
      customerId: 'MCC-2026-27-000201',
      cylinderType: '14.2 kg Domestic',
      bookingDate: today,
      status: 'Booked',
      officialBookingRef: '',
      cylinderAmount: 900,
      serviceFee: 20,
      paymentMode: 'Due',
      notes: 'Duplicate attempt',
    });
    assert.equal(dupBlocked.status, 409);
    assert.equal(dupBlocked.json.code, 'DUPLICATE_BOOKING_WARNING');
    assert.equal(Array.isArray(dupBlocked.json.data?.warnings), true);
    assert.equal(dupBlocked.json.data.warnings.length, 1);
    assert.equal(dupBlocked.json.data.warnings[0].code, 'OPEN_BOOKING_EXISTS');
    assert.equal(getAllocatedCount(), 1);

    // 4. Override RBAC: STAFF & MANAGER -> 403 OVERRIDE_ADMIN_ONLY (0 serials wasted)
    for (const deniedRole of ['STAFF', 'MANAGER']) {
      const deniedRes = await reqJson('POST', '/api/v1/lpg/bookings', deniedRole, {
        connectionId: connId,
        customerId: 'MCC-2026-27-000201',
        cylinderType: '14.2 kg Domestic',
        bookingDate: today,
        status: 'Booked',
        cylinderAmount: 900,
        serviceFee: 20,
        paymentMode: 'Due',
        adminOverride: true,
        overrideReason: 'Emergency refill',
      });
      assert.equal(deniedRes.status, 403);
      assert.equal(deniedRes.json.code, 'OVERRIDE_ADMIN_ONLY');
    }
    assert.equal(getAllocatedCount(), 1);

    // 5. ADMIN override without reason -> 400 OVERRIDE_REASON_REQUIRED (0 serials wasted)
    const noReasonRes = await reqJson('POST', '/api/v1/lpg/bookings', 'ADMIN', {
      connectionId: connId,
      customerId: 'MCC-2026-27-000201',
      cylinderType: '14.2 kg Domestic',
      bookingDate: today,
      status: 'Booked',
      cylinderAmount: 900,
      serviceFee: 20,
      paymentMode: 'Due',
      adminOverride: true,
      overrideReason: '   ',
    });
    assert.equal(noReasonRes.status, 400);
    assert.equal(noReasonRes.json.code, 'OVERRIDE_REASON_REQUIRED');
    assert.equal(getAllocatedCount(), 1);

    // 6. ADMIN override with reason -> 201 + BOOKING_DUPLICATE_OVERRIDDEN audit entry with reason
    const reasonText = 'Customer wedding emergency approved by owner';
    const overrideOk = await reqJson('POST', '/api/v1/lpg/bookings', 'ADMIN', {
      connectionId: connId,
      customerId: 'MCC-2026-27-000201',
      cylinderType: '14.2 kg Domestic',
      bookingDate: today,
      status: 'Booked',
      cylinderAmount: 900,
      serviceFee: 20,
      paymentMode: 'Due',
      adminOverride: true,
      overrideReason: reasonText,
    });
    assert.equal(overrideOk.status, 201);
    assert.equal(getAllocatedCount(), 2);
    const snap = lpgStore.getSnapshot();
    const audit = snap.auditLogs.find((a) => a.action === 'BOOKING_DUPLICATE_OVERRIDDEN');
    assert.ok(audit, 'Expected BOOKING_DUPLICATE_OVERRIDDEN audit log');
    assert.ok(audit!.summary.includes(reasonText), 'Expected audit summary to contain override reason');

    // 7. Cancel both open bookings -> Cancelled bookings do NOT count as open!
    const cancel1 = await reqJson('PATCH', `/api/v1/lpg/bookings/${firstBk.json.data.bookingId}/status`, 'STAFF', {
      status: 'Cancelled',
    });
    const cancel2 = await reqJson('PATCH', `/api/v1/lpg/bookings/${overrideOk.json.data.bookingId}/status`, 'STAFF', {
      status: 'Cancelled',
    });
    assert.equal(cancel1.status, 200);
    assert.equal(cancel2.status, 200);

    // New booking succeeds WITHOUT override when only Cancelled bookings exist
    const afterCancel = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: connId,
      customerId: 'MCC-2026-27-000201',
      cylinderType: '14.2 kg Domestic',
      bookingDate: today,
      status: 'Booked',
      cylinderAmount: 900,
      serviceFee: 20,
      paymentMode: 'Due',
      notes: 'After cancellation',
    });
    assert.equal(afterCancel.status, 201);
    assert.equal(getAllocatedCount(), 3);

    // 8. Settings minBookingGapDays: default unset (no invented value!)
    const initialSettings = lpgStore.getSnapshot().settings;
    assert.ok(initialSettings.minBookingGapDays === undefined || initialSettings.minBookingGapDays === null);

    // Invalid values rejected
    const badZero = await reqJson('PATCH', '/api/v1/lpg/settings', 'ADMIN', { minBookingGapDays: 0 });
    assert.equal(badZero.status, 400);
    assert.equal(badZero.json.code, 'INVALID_MIN_BOOKING_GAP');
    const badHigh = await reqJson('PATCH', '/api/v1/lpg/settings', 'ADMIN', { minBookingGapDays: 500 });
    assert.equal(badHigh.status, 400);
    assert.equal(badHigh.json.code, 'INVALID_MIN_BOOKING_GAP');

    // Verify Official Ref with remark first (respecting requireRefVerificationBeforeDelivery policy)
    const verifyRes = await reqJson('PATCH', `/api/v1/lpg/bookings/${afterCancel.json.data.bookingId}/reference`, 'STAFF', {
      officialBookingRef: 'IOCL-PHASE4-7089',
      refVerificationStatus: 'Verified',
      note: 'Matched on distributor portal',
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.json.data.refVerificationStatus, 'Verified');

    // Mark active booking Delivered 5 days ago
    const fiveDaysAgo = addIsoDays(today, -5);
    const deliverRes = await reqJson('PATCH', `/api/v1/lpg/bookings/${afterCancel.json.data.bookingId}/status`, 'STAFF', {
      status: 'Delivered',
      deliveryDate: fiveDaysAgo,
    });
    assert.equal(deliverRes.status, 200);

    // While unset, booking today (5 days after delivery) is ALLOWED (no invented gap)
    const conn2Res = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000202',
      consumerNumber: '7208216534',
      lpgId: '',
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
      distributorId: '',
      svNumber: '',
      connectionDate: '2026-12-01',
      kycStatus: 'Pending',
      appRegistrationStatus: 'Not Using App',
      appRegistrationNote: '',
    });
    assert.equal(conn2Res.status, 201);
    const conn2Id = conn2Res.json.data.connectionId;

    const bkConn2 = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: conn2Id,
      customerId: 'MCC-2026-27-000202',
      cylinderType: '14.2 kg Domestic',
      bookingDate: fiveDaysAgo,
      status: 'Delivered',
      cylinderAmount: 900,
      serviceFee: 0,
      paymentMode: 'Cash',
    });
    assert.equal(bkConn2.status, 201);

    // Set minBookingGapDays = 25 -> 5 days gap triggers 409 MIN_BOOKING_GAP
    const setGap = await reqJson('PATCH', '/api/v1/lpg/settings', 'ADMIN', { minBookingGapDays: 25 });
    assert.equal(setGap.status, 200);
    assert.equal(setGap.json.data.minBookingGapDays, 25);

    const gapBlocked = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: conn2Id,
      customerId: 'MCC-2026-27-000202',
      cylinderType: '14.2 kg Domestic',
      bookingDate: today,
      status: 'Booked',
      cylinderAmount: 900,
      serviceFee: 0,
      paymentMode: 'Due',
    });
    assert.equal(gapBlocked.status, 409);
    assert.equal(gapBlocked.json.code, 'DUPLICATE_BOOKING_WARNING');
    assert.equal(gapBlocked.json.data.warnings[0].code, 'MIN_BOOKING_GAP');

    // Clear minBookingGapDays back to null -> booking allowed again!
    const clearGap = await reqJson('PATCH', '/api/v1/lpg/settings', 'ADMIN', { minBookingGapDays: null });
    assert.equal(clearGap.status, 200);
    assert.equal(clearGap.json.data.minBookingGapDays, null);

    const afterClear = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: conn2Id,
      customerId: 'MCC-2026-27-000202',
      cylinderType: '14.2 kg Domestic',
      bookingDate: today,
      status: 'Booked',
      cylinderAmount: 900,
      serviceFee: 0,
      paymentMode: 'Due',
    });
    assert.equal(afterClear.status, 201);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Phase 4 — Rapid double-click idempotency creates 1 booking and allocates 1 MC-LP number', async () => {
  const { server, reqJson, lpgStore, getAllocatedCount } = await createPhase4TestServer();
  try {
    const connRes = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000201',
      consumerNumber: '708958168',
      lpgId: '',
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
      distributorId: '',
      svNumber: '',
      connectionDate: '2026-12-01',
      kycStatus: 'Pending',
      appRegistrationStatus: 'Not Using App',
      appRegistrationNote: '',
    });
    assert.equal(connRes.status, 201);
    const connId = connRes.json.data.connectionId;

    const payload = {
      connectionId: connId,
      customerId: 'MCC-2026-27-000201',
      cylinderType: '14.2 kg Domestic',
      bookingDate: istTodayIso(),
      status: 'Booked',
      officialBookingRef: '',
      cylinderAmount: 900,
      serviceFee: 20,
      paymentMode: 'Due',
      notes: 'Double click test',
    };
    const idemHeader = { 'Idempotency-Key': 'idem-double-click-phase4-001' };

    const [resA, resB] = await Promise.all([
      reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', payload, idemHeader),
      reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', payload, idemHeader),
    ]);

    assert.ok(resA.status === 200 || resA.status === 201);
    assert.ok(resB.status === 200 || resB.status === 201);
    assert.equal(resA.json.data.bookingId, resB.json.data.bookingId);
    assert.equal(resA.json.data.internalErpRef, resB.json.data.internalErpRef);
    assert.equal(resA.json.data.internalErpRef, 'MC-LP-000000001');
    assert.equal(getAllocatedCount(), 1);
    assert.equal(lpgStore.getSnapshot().bookings.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Phase 4 — Cancelled booking receipt shows CANCELLED with zero due and no UPI QR', () => {
  const vm = buildLpgReceiptData({
    title: 'LPG Booking Receipt',
    receiptRef: 'MC-LP-000000099',
    statusLabel: 'Cancelled',
    linkedBookingRef: 'MC-LP-000000099',
    totalAmount: 900,
    paidAmount: 0,
  });

  assert.equal(vm.isCancelled, true);
  assert.equal(vm.statusLabel, 'CANCELLED');
  assert.equal(vm.amountDue, 0);
  assert.equal(vm.showUpiQr, false);

  const modalSrc = fs.readFileSync('frontend/pages/lpg/LpgReceiptModal.tsx', 'utf8');
  assert.ok(modalSrc.includes('CANCELLED — No Payment Due'));
  assert.ok(modalSrc.includes('Booking cancelled — UPI QR hidden.'));
});
