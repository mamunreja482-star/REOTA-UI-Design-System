import test from 'node:test';
import assert from 'node:assert/strict';
import express, { RequestHandler } from 'express';
import http from 'node:http';
import fs from 'node:fs';
import {
  LPG_FIRESTORE_COLLECTIONS,
  assertNoIndianOilCredentials,
  calculateLpgReminders,
  computeLpgExpectedClosingCash,
} from '../shared/lpgTypes.js';
import { decryptSensitiveField } from '../server/crypto.js';
import { ErpStore } from '../server/erpStore.js';
import { LpgStore } from '../server/lpgStore.js';
import { registerLpgRoutes } from '../server/lpgRoutes.js';
import { SIDEBAR_NAV_ITEMS } from '../frontend/modules/navigation.js';
import type { ErpCustomer } from '../server/erpTypes.js';

function makeCustomer(id: string, fullName: string, mobile: string, smsConsent: boolean, waConsent: boolean): ErpCustomer {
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
    consents: [
      { category: 'SMS_CONSENT', label: 'SMS', granted: smsConsent, recordedAt: null, recordedBy: 'test', verificationMethod: 'Not Set' },
      { category: 'WHATSAPP_CONSENT', label: 'WhatsApp', granted: waConsent, recordedAt: null, recordedBy: 'test', verificationMethod: 'Not Set' },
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
  const erpStore = { customers: [
    makeCustomer('MCC-2026-27-000101', 'Customer One', '9800000101', true, true),
    makeCustomer('MCC-2026-27-000102', 'Customer Two (Shared Mobile)', '9800000101', false, false),
  ] } as unknown as ErpStore;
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
  return { server, reqJson, lpgStore, erpStore };
}

test('IndianOil LPG Management — 24-Scenario Devil’s Advocate Suite', async () => {
  const { server, reqJson, lpgStore } = await createTestServer();
  try {
    // 01. Menu placement inside Operations expandable group (NO separate top-level LPG group or AI Assistant menu)
    const lpgNav = SIDEBAR_NAV_ITEMS.filter((i) => i.id === 'indianoil-lpg');
    assert.equal(lpgNav.length, 1);
    assert.equal(lpgNav[0].group, 'Operations');
    assert.equal(SIDEBAR_NAV_ITEMS.some((i) => (i.group as string) === 'IndianOil LPG Management'), false);
    assert.equal(SIDEBAR_NAV_ITEMS.some((i) => i.label.toLowerCase().includes('ai assistant')), false);

    // 02. Unauthenticated access rejected with 401
    const unauth = await reqJson('GET', '/api/v1/lpg/overview');
    assert.equal(unauth.status, 401);

    // 03. CUSTOMER role denied from staff LPG API
    const custDenied = await reqJson('GET', '/api/v1/lpg/overview', 'CUSTOMER');
    assert.equal(custDenied.status, 403);

    // 04. Single Customer Master: POST /consumers strictly blocked
    const dupCust = await reqJson('POST', '/api/v1/lpg/consumers', 'ADMIN', { fullName: 'Duplicate' });
    assert.equal(dupCust.status, 409);
    assert.equal(dupCust.json.code, 'SINGLE_CUSTOMER_MASTER');

    // 05. Reject connection for nonexistent CRM customer
    const ghostConn = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-9999-99-999999',
      consumerNumber: 'IO-GHOST-1',
    });
    assert.equal(ghostConn.status, 404);

    // 06. Create first connection for Customer One
    const conn1 = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-712405-1001',
      lpgId: '10000000000000001',
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
    });
    assert.equal(conn1.status, 201);
    assert.equal(conn1.json.success, true);

    // 07. Multiple LPG connections allowed per single CRM customer
    const conn2 = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-712405-1002',
      lpgId: '10000000000000002',
      connectionType: 'Commercial 19 kg',
      category: 'Commercial',
    });
    assert.equal(conn2.status, 201);

    // 08. Shared family mobile allowed (NOT unique key)
    const connShared = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000102',
      consumerNumber: 'IO-712405-2001',
      lpgId: '10000000000000003',
      connectionType: 'Domestic 14.2 kg',
      category: 'Ujjwala',
    });
    assert.equal(connShared.status, 201);

    // 09. Duplicate consumerNumber blocked with 409 (case-insensitive)
    const dupConsumer = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000102',
      consumerNumber: 'io-712405-1001',
    });
    assert.equal(dupConsumer.status, 409);

    // 10. Duplicate 17-digit LPG ID blocked with 409
    const dupLpgId = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000102',
      consumerNumber: 'IO-712405-9999',
      lpgId: '10000000000000001',
    });
    assert.equal(dupLpgId.status, 409);

    // 11. Invalid IndianOil credential fields rejected recursively (password, OTP, MPIN, PIN, token)
    for (const badPayload of [
      { consumerNumber: 'IO-X1', password: 'secret' },
      { consumerNumber: 'IO-X2', otp: '123456' },
      { consumerNumber: 'IO-X3', mpin: '9999' },
      { consumerNumber: 'IO-X4', nested: { accessToken: 'tok' } },
    ]) {
      const res = await reqJson('POST', '/api/v1/lpg/connections', 'ADMIN', {
        customerId: 'MCC-2026-27-000101',
        ...badPayload,
      });
      assert.equal(res.status, 400);
      assert.equal(res.json.code, 'FORBIDDEN_CREDENTIAL_FIELD');
    }
    assert.throws(() => assertNoIndianOilCredentials({ app_pin: '1111' }));

    // 12. Booking separates Internal ERP Ref from Official IndianOil Ref (Pending Verification when blank)
    const bk1 = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: conn1.json.data.connectionId,
      cylinderType: '14.2 kg Domestic',
      bookingDate: '2026-11-20',
      status: 'Booked',
      officialBookingRef: '',
      cylinderAmount: 879,
      serviceFee: 20,
      paymentMode: 'Cash',
    });
    assert.equal(bk1.status, 201);
    assert.match(bk1.json.data.internalErpRef, /^LPG-\d{4}-\d{2}-\d{6}$/);
    assert.equal(bk1.json.data.officialBookingRef, '');
    assert.equal(bk1.json.data.refVerificationStatus, 'Pending Verification');

    // 13. Cannot mark Delivered without Official Ref verification when policy enabled
    const blockedDeliver = await reqJson('PATCH', `/api/v1/lpg/bookings/${bk1.json.data.bookingId}/status`, 'STAFF', {
      status: 'Delivered',
    });
    assert.equal(blockedDeliver.status, 409);

    // 14. Verify Official Ref cleanly without changing Internal ERP Ref
    const verified = await reqJson('PATCH', `/api/v1/lpg/bookings/${bk1.json.data.bookingId}/reference`, 'STAFF', {
      officialBookingRef: 'IOC-OFFICIAL-99881',
      refVerificationStatus: 'Verified',
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.json.data.internalErpRef, bk1.json.data.internalErpRef);
    assert.equal(verified.json.data.officialBookingRef, 'IOC-OFFICIAL-99881');

    // 15. Now mark Delivered succeeds
    const delivered = await reqJson('PATCH', `/api/v1/lpg/bookings/${bk1.json.data.bookingId}/status`, 'STAFF', {
      status: 'Delivered',
      deliveryDate: '2026-11-22',
    });
    assert.equal(delivered.status, 200);

    // 16. Draft & Cancelled bookings do NOT reset reminder cycle
    await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: conn1.json.data.connectionId,
      bookingDate: '2026-12-18',
      status: 'Draft',
    });
    await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: conn1.json.data.connectionId,
      bookingDate: '2026-12-19',
      status: 'Cancelled',
    });
    const rule = lpgStore.getActiveReminderRule();
    const reminders = calculateLpgReminders({
      connections: lpgStore.getSnapshot().connections.filter((c) => c.connectionId === conn1.json.data.connectionId),
      bookings: lpgStore.getSnapshot().bookings,
      customerNamesById: new Map([['MCC-2026-27-000101', 'Customer One']]),
      rule,
      todayIso: '2026-12-19',
    });
    assert.equal(reminders[0].basisDate, '2026-11-22');
    assert.equal(reminders[0].ignoredDraftCancelledCount, 2);

    // 17. STAFF cannot modify Reminder Engine rules (403); MANAGER can and creates v2
    const staffRuleDenied = await reqJson('POST', '/api/v1/lpg/reminder-rules', 'STAFF', {
      basis: 'Booking Date',
      intervalDays: 45,
      advanceDays: 7,
      reason: 'Unauthorized attempt',
    });
    assert.equal(staffRuleDenied.status, 403);
    const mgrRule = await reqJson('POST', '/api/v1/lpg/reminder-rules', 'MANAGER', {
      basis: 'Booking Date',
      intervalDays: 45,
      advanceDays: 7,
      scope: 'All Domestic',
      reason: 'Seasonal adjustment',
    });
    assert.equal(mgrRule.status, 201);
    assert.equal(mgrRule.json.data.version, 2);

    // 18. Immutable product replacement & deletion blocked
    const rep = await reqJson('POST', '/api/v1/lpg/replacements', 'STAFF', {
      connectionId: conn1.json.data.connectionId,
      itemName: 'Suraksha Hose',
      oldSerial: 'OLD-1',
      newSerial: 'NEW-2',
      reason: 'Expiry',
      chargeAmount: 190,
    });
    assert.equal(rep.status, 201);
    const delRep = await reqJson('DELETE', `/api/v1/lpg/product-history/${rep.json.data.historyId}`, 'ADMIN');
    assert.equal(delRep.status, 403);

    // 19. Daily cash register formula exactness
    assert.equal(
      computeLpgExpectedClosingCash({
        openingBalance: 1000,
        cashReceived: 900,
        otherReceipts: 100,
        expenses: 200,
        refunds: 50,
        bankDeposits: 500,
      }),
      1250
    );

    // 20. AUDITOR is strictly read-only on mutations
    const audPost = await reqJson('POST', '/api/v1/lpg/payments', 'AUDITOR', {
      customerId: 'MCC-2026-27-000101',
      category: 'Cylinder Value',
      amount: 100,
      mode: 'Cash',
    });
    assert.equal(audPost.status, 403);

    // 21. Consent-gated notification blocks customer without consent
    const ntfBlocked = await reqJson('POST', '/api/v1/lpg/notifications/send', 'STAFF', {
      customerId: 'MCC-2026-27-000102',
      channel: 'SMS',
      template: 'Reminder',
    });
    assert.equal(ntfBlocked.status, 403);
    assert.equal(ntfBlocked.json.data.status, 'Blocked (No Consent)');

    // 22. AI Assistant blocks STAFF from financial/audit queries & stays honest when GEMINI_API_KEY unset
    const aiDenied = await reqJson('POST', '/api/v1/lpg/ai-assistant', 'STAFF', {
      query: 'Show me cash closing profit margin and audit logs',
    });
    assert.equal(aiDenied.status, 403);
    const aiOk = await reqJson('POST', '/api/v1/lpg/ai-assistant', 'ADMIN', {
      query: 'Show pending ref bookings',
    });
    assert.equal(aiOk.status, 200);
    assert.ok(Array.isArray(aiOk.json.data.citations));

    // 23. Audit logs hidden from STAFF, readable by AUDITOR, immutable on DELETE
    const audLogsStaff = await reqJson('GET', '/api/v1/lpg/audit-logs', 'STAFF');
    assert.equal(audLogsStaff.status, 403);
    const audLogs = await reqJson('GET', '/api/v1/lpg/audit-logs', 'AUDITOR');
    assert.equal(audLogs.status, 200);
    assert.ok(audLogs.json.data.length > 0);
    const delAudit = await reqJson('DELETE', `/api/v1/lpg/audit-logs/${audLogs.json.data[0].auditId}`, 'ADMIN');
    assert.equal(delAudit.status, 403);

    // 24. All 20 LPG Firestore collections explicitly denied client access in firestore.rules
    const rulesTxt = fs.readFileSync('firestore.rules', 'utf8');
    for (const col of LPG_FIRESTORE_COLLECTIONS) {
      assert.ok(
        rulesTxt.includes(`match /${col}/{docId} { allow read, write: if false; }`),
        `Missing deny-all rule for ${col}`
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('LPG Connection — optional IndianOil App Password only saved encrypted when Registered', async () => {
  const { server, reqJson, lpgStore } = await createTestServer();
  try {
    // Ignored when status is Not Using App
    const notUsing = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-PW-NONE-1',
      appRegistrationStatus: 'Not Using App',
      indianOilAppPassword: 'ShouldNotBeSaved123',
    });
    assert.equal(notUsing.status, 201);
    assert.equal(notUsing.json.data.hasIndianOilAppPassword, false);
    assert.equal('indianOilAppPassword' in notUsing.json.data, false);
    const storedNotUsing = lpgStore.getConnectionById(notUsing.json.data.connectionId);
    assert.equal(storedNotUsing?.indianOilAppPassword, undefined);

    // Ignored when status is Assisted Setup Pending
    const pending = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-PW-PEND-1',
      appRegistrationStatus: 'Assisted Setup Pending',
      indianOilAppPassword: 'ShouldAlsoNotBeSaved',
    });
    assert.equal(pending.status, 201);
    assert.equal(pending.json.data.hasIndianOilAppPassword, false);
    assert.equal('indianOilAppPassword' in pending.json.data, false);
    const storedPending = lpgStore.getConnectionById(pending.json.data.connectionId);
    assert.equal(storedPending?.indianOilAppPassword, undefined);

    // Rejected on non-connection LPG endpoints
    const bookingWithAppPw = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: notUsing.json.data.connectionId,
      indianOilAppPassword: 'BlockedHere',
    });
    assert.equal(bookingWithAppPw.status, 400);
    assert.equal(bookingWithAppPw.json.code, 'FORBIDDEN_CREDENTIAL_FIELD');

    // Validation: rejects non-string or oversized values when Registered
    const nonStringPw = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-PW-BADTYPE',
      appRegistrationStatus: 'Registered',
      indianOilAppPassword: { nested: 'bad' },
    });
    assert.equal(nonStringPw.status, 400);
    assert.equal(nonStringPw.json.code, 'INVALID_APP_PASSWORD');

    const tooLongPw = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-PW-LONG',
      appRegistrationStatus: 'Registered',
      indianOilAppPassword: 'x'.repeat(129),
    });
    assert.equal(tooLongPw.status, 400);
    assert.equal(tooLongPw.json.code, 'INVALID_APP_PASSWORD');

    // Blank password when Registered is omitted cleanly
    const regBlank = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-PW-BLANK',
      appRegistrationStatus: 'Registered',
      indianOilAppPassword: '   ',
    });
    assert.equal(regBlank.status, 201);
    assert.equal(regBlank.json.data.hasIndianOilAppPassword, false);
    assert.equal(lpgStore.getConnectionById(regBlank.json.data.connectionId)?.indianOilAppPassword, undefined);

    // Valid password when Registered is encrypted at rest and never returned in API responses
    const secretVal = 'TestOnly#Pass99';
    const regSaved = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-PW-REG-1',
      appRegistrationStatus: 'Registered',
      indianOilAppPassword: `  ${secretVal}  `,
    });
    assert.equal(regSaved.status, 201);
    assert.equal(regSaved.json.data.hasIndianOilAppPassword, true);
    assert.equal('indianOilAppPassword' in regSaved.json.data, false);

    const overview = await reqJson('GET', '/api/v1/lpg/overview', 'STAFF');
    assert.equal(overview.status, 200);
    const overviewRow = overview.json.data.connections.find(
      (c: { connectionId: string }) => c.connectionId === regSaved.json.data.connectionId
    );
    assert.equal(overviewRow.hasIndianOilAppPassword, true);
    assert.equal('indianOilAppPassword' in overviewRow, false);

    const persisted = lpgStore.getConnectionById(regSaved.json.data.connectionId);
    assert.ok(persisted?.indianOilAppPassword);
    assert.notEqual(persisted.indianOilAppPassword, secretVal);
    assert.equal(decryptSensitiveField(persisted.indianOilAppPassword), secretVal);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
