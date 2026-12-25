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
  istTodayIso,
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
      fullName: String(req.header('x-test-name') || `Test ${roleHeader}`),
    };
    next();
  };
  registerLpgRoutes(app, lpgStore, erpStore, testAuth);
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
    return { status: res.status, json, cacheControl: res.headers.get('cache-control') || '' };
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

test('LPG Connection — Phase 1 single-source CRM profile & server-only encrypted App Password', async () => {
  const { server, reqJson, lpgStore, erpStore } = await createTestServer();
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
    assert.equal(lpgStore.getConnectionById(notUsing.json.data.connectionId)?.indianOilAppPassword, undefined);
    assert.equal(lpgStore.getCredentialRecord(notUsing.json.data.connectionId), undefined);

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
    assert.equal(lpgStore.getConnectionById(pending.json.data.connectionId)?.indianOilAppPassword, undefined);
    assert.equal(lpgStore.getCredentialRecord(pending.json.data.connectionId), undefined);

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
    assert.equal(lpgStore.getCredentialRecord(regBlank.json.data.connectionId), undefined);

    // Valid password when Registered is stored encrypted ONLY in server-only lpg_connection_credentials
    const secretVal = 'TestOnly#Pass99';
    const regSaved = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-PW-REG-1',
      lpgId: '17000000000000099',
      svNumber: 'SV-9901',
      appRegistrationStatus: 'Registered',
      indianOilAppPassword: `  ${secretVal}  `,
    });
    const regId = regSaved.json.data.connectionId;
    assert.equal(regSaved.status, 201);
    assert.equal(regSaved.json.data.hasIndianOilAppPassword, true);
    assert.equal('indianOilAppPassword' in regSaved.json.data, false);

    // lpg_connections record itself MUST NOT hold password or ciphertext
    const connRecord = lpgStore.getConnectionById(regId);
    assert.equal(connRecord?.indianOilAppPassword, undefined);
    assert.equal('indianOilAppPassword' in (connRecord ?? {}), false);

    // CRM customer record gets synced non-secret lpgProfile
    const crmCustomer = erpStore.customers.find((c) => c.customerId === 'MCC-2026-27-000101');
    assert.equal(crmCustomer?.lpgProfile?.consumerNumber, 'IO-PW-REG-1');
    assert.equal(crmCustomer?.lpgProfile?.lpgId, '17000000000000099');
    assert.equal(crmCustomer?.lpgProfile?.svNumber, 'SV-9901');
    assert.equal('indianOilAppPassword' in (crmCustomer?.lpgProfile ?? {}), false);

    // Dedicated server-only credential record holds AES-256-GCM ciphertext
    const credRecord = lpgStore.getCredentialRecord(regId);
    assert.ok(credRecord?.encryptedPassword);
    assert.notEqual(credRecord.encryptedPassword, secretVal);
    assert.equal(decryptSensitiveField(credRecord.encryptedPassword), secretVal);

    // Snapshot & GET /overview & GET /connections NEVER expose credentials or ciphertext
    const snapshot = lpgStore.getSnapshot();
    assert.equal('connectionCredentials' in snapshot, false);
    assert.equal(JSON.stringify(snapshot).includes(secretVal), false);
    assert.equal(JSON.stringify(snapshot).includes(credRecord.encryptedPassword), false);

    const overview = await reqJson('GET', '/api/v1/lpg/overview', 'STAFF');
    assert.equal(overview.status, 200);
    const overviewRow = overview.json.data.connections.find((c: { connectionId: string }) => c.connectionId === regId);
    assert.equal(overviewRow.hasIndianOilAppPassword, true);
    assert.equal('indianOilAppPassword' in overviewRow, false);

    const connList = await reqJson('GET', '/api/v1/lpg/connections', 'STAFF');
    assert.equal(connList.status, 200);
    const listedRow = connList.json.data.find((c: { connectionId: string }) => c.connectionId === regId);
    assert.equal(listedRow.customerName, 'Customer One');
    assert.equal(listedRow.hasIndianOilAppPassword, true);
    assert.equal('indianOilAppPassword' in listedRow, false);

    // GET /consumers searches synced lpgProfile consumerNumber without exposing secrets
    const searchRes = await reqJson('GET', '/api/v1/lpg/consumers?q=IO-PW-REG-1', 'STAFF');
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.json.data.length, 1);
    assert.equal(searchRes.json.data[0].customerId, 'MCC-2026-27-000101');
    assert.equal(searchRes.json.data[0].lpgProfile.consumerNumber, 'IO-PW-REG-1');
    assert.equal(JSON.stringify(searchRes.json.data).includes(secretVal), false);

    // Reveal API strictly enforces ADMIN-only RBAC
    const staffReveal = await reqJson('POST', `/api/v1/lpg/connections/${regId}/reveal-password`, 'STAFF');
    assert.equal(staffReveal.status, 403);
    const audReveal = await reqJson('POST', `/api/v1/lpg/connections/${regId}/reveal-password`, 'AUDITOR');
    assert.equal(audReveal.status, 403);
    const mgrReveal = await reqJson('POST', `/api/v1/lpg/connections/${regId}/reveal-password`, 'MANAGER');
    assert.equal(mgrReveal.status, 403);

    const adminReveal = await reqJson('POST', `/api/v1/lpg/connections/${regId}/reveal-password`, 'ADMIN');
    assert.equal(adminReveal.status, 200);
    assert.equal(adminReveal.cacheControl, 'no-store');
    assert.equal(adminReveal.json.data.password, secretVal);

    // Reveal MUST be audited with ZERO secret or ciphertext text
    const audLogs = await reqJson('GET', '/api/v1/lpg/audit-logs', 'AUDITOR');
    const revealEntry = audLogs.json.data.find((e: { action: string; entity: string }) => e.action === 'APP_PASSWORD_REVEALED' && e.entity === regId);
    assert.ok(revealEntry);
    assert.equal(JSON.stringify(audLogs.json.data).includes(secretVal), false);
    assert.equal(JSON.stringify(audLogs.json.data).includes(credRecord.encryptedPassword), false);

    // Changing status away from Registered via PATCH clears credential and audits APP_PASSWORD_CLEARED
    const cleared = await reqJson('PATCH', `/api/v1/lpg/connections/${regId}`, 'STAFF', {
      appRegistrationStatus: 'Not Using App',
      clearAppPassword: true,
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.data.appRegistrationStatus, 'Not Using App');
    assert.equal(cleared.json.data.hasIndianOilAppPassword, false);
    assert.equal(lpgStore.getCredentialRecord(regId), undefined);
    assert.equal(crmCustomer?.lpgProfile?.appRegistrationStatus, 'Not Using App');

    const revealAfterClear = await reqJson('POST', `/api/v1/lpg/connections/${regId}/reveal-password`, 'ADMIN');
    assert.equal(revealAfterClear.status, 404);
    assert.equal(revealAfterClear.json.code, 'APP_PASSWORD_NOT_SET');

    const audLogsAfter = await reqJson('GET', '/api/v1/lpg/audit-logs', 'AUDITOR');
    assert.ok(
      audLogsAfter.json.data.some((e: { action: string; entity: string }) => e.action === 'APP_PASSWORD_CLEARED' && e.entity === regId)
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Phase 1 Security — Staff operational access vs Admin-only actions & closed-day locks', async () => {
  const { server, reqJson, lpgStore } = await createTestServer();
  try {
    const today = istTodayIso();
    const secretVal = 'AdminOnly#Sec42';

    // Link a connection with an encrypted IndianOil App Password
    const conn = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      consumerNumber: 'IO-SEC-9001',
      appRegistrationStatus: 'Registered',
      indianOilAppPassword: secretVal,
    });
    assert.equal(conn.status, 201);
    const connId = conn.json.data.connectionId;

    // STAFF CAN book, deliver, and follow up
    const bk = await reqJson('POST', '/api/v1/lpg/bookings', 'STAFF', {
      connectionId: connId,
      cylinderType: '14.2 kg Domestic',
      bookingDate: today,
      status: 'Booked',
      officialBookingRef: 'IOC-SEC-REF-1',
      cylinderAmount: 900,
      serviceFee: 0,
      paymentMode: 'Cash',
    });
    assert.equal(bk.status, 201);
    const bkId = bk.json.data.bookingId;

    const deliv = await reqJson('POST', '/api/v1/lpg/deliveries', 'STAFF', {
      connectionId: connId,
      bookingId: bkId,
      deliveryDate: today,
      cylinderSerialOut: 'OUT-101',
      cylinderSerialIn: 'IN-101',
      deliveryStaff: 'Counter Staff',
      status: 'Delivered',
    });
    assert.equal(deliv.status, 201);

    const fu = await reqJson('POST', '/api/v1/lpg/followups', 'STAFF', {
      connectionId: connId,
      channel: 'Phone Call',
      scheduledDate: today,
      outcome: 'Confirmed',
      note: 'Customer confirmed delivery',
    });
    assert.equal(fu.status, 201);

    // STAFF records a ₹900 cash payment & replacement record for immutability checks
    const pay = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      bookingId: bkId,
      category: 'Cylinder Value',
      amount: 900,
      mode: 'Cash',
      date: today,
      remarks: 'Cash received at counter',
    });
    assert.equal(pay.status, 201);
    const paymentId = pay.json.data.paymentId;

    const rep = await reqJson('POST', '/api/v1/lpg/replacements', 'STAFF', {
      connectionId: connId,
      itemName: 'Regulator',
      oldSerial: 'REG-OLD',
      newSerial: 'REG-NEW',
      reason: 'Leak',
      chargeAmount: 150,
    });
    assert.equal(rep.status, 201);
    const historyId = rep.json.data.historyId;

    const overviewBefore = await reqJson('GET', '/api/v1/lpg/overview', 'STAFF');
    assert.equal(overviewBefore.status, 200);
    assert.equal(overviewBefore.json.data.cashRegister.expectedClosingCash, 900);

    // MANAGER closes the day
    const closing = await reqJson('POST', '/api/v1/lpg/cash-closings', 'MANAGER', {
      date: today,
      actualCountedCash: 900,
      notes: 'Evening close',
    });
    assert.equal(closing.status, 201);
    const closingId = closing.json.data.closingId;

    const audLogsInitial = await reqJson('GET', '/api/v1/lpg/audit-logs', 'AUDITOR');
    assert.equal(audLogsInitial.status, 200);
    const auditId = audLogsInitial.json.data[0].auditId;

    // STAFF, MANAGER, and AUDITOR are ALL blocked (403) from Admin-only actions
    for (const nonAdminRole of ['STAFF', 'MANAGER', 'AUDITOR']) {
      assert.equal(
        (await reqJson('POST', `/api/v1/lpg/connections/${connId}/reveal-password`, nonAdminRole)).status,
        403,
        `${nonAdminRole} must be blocked from reveal-password`
      );
      assert.equal(
        (await reqJson('POST', `/api/v1/lpg/payments/${paymentId}/reverse`, nonAdminRole, { reason: 'Test' })).status,
        403,
        `${nonAdminRole} must be blocked from payment reversal`
      );
      assert.equal(
        (await reqJson('POST', `/api/v1/lpg/cash-closings/${closingId}/reopen`, nonAdminRole, { reason: 'Test' })).status,
        403,
        `${nonAdminRole} must be blocked from reopening a closed day`
      );
      assert.equal(
        (await reqJson('DELETE', `/api/v1/lpg/payments/${paymentId}`, nonAdminRole)).status,
        403,
        `${nonAdminRole} must be blocked from deleting payments`
      );
      assert.equal(
        (await reqJson('DELETE', `/api/v1/lpg/cash-closings/${closingId}`, nonAdminRole)).status,
        403,
        `${nonAdminRole} must be blocked from deleting cash closings`
      );
      assert.equal(
        (await reqJson('DELETE', `/api/v1/lpg/product-history/${historyId}`, nonAdminRole)).status,
        403,
        `${nonAdminRole} must be blocked from deleting product history`
      );
      assert.equal(
        (await reqJson('DELETE', `/api/v1/lpg/audit-logs/${auditId}`, nonAdminRole)).status,
        403,
        `${nonAdminRole} must be blocked from deleting audit logs`
      );
    }

    // Closed day blocks STAFF new payment, ADMIN reversal, and MANAGER cash register update (409 DAY_CLOSED)
    const blockedPay = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      category: 'Cylinder Value',
      amount: 100,
      mode: 'Cash',
      date: today,
    });
    assert.equal(blockedPay.status, 409);
    assert.equal(blockedPay.json.code, 'DAY_CLOSED');

    const blockedRev = await reqJson('POST', `/api/v1/lpg/payments/${paymentId}/reverse`, 'ADMIN', {
      reason: 'Wrong amount entered',
    });
    assert.equal(blockedRev.status, 409);
    assert.equal(blockedRev.json.code, 'DAY_CLOSED');

    const blockedReg = await reqJson('PUT', '/api/v1/lpg/cash-register', 'MANAGER', {
      date: today,
      openingBalance: 100,
    });
    assert.equal(blockedReg.status, 409);
    assert.equal(blockedReg.json.code, 'DAY_CLOSED');

    // ADMIN reopens the closed day with a reason (preserves original closing snapshot)
    const reopened = await reqJson('POST', `/api/v1/lpg/cash-closings/${closingId}/reopen`, 'ADMIN', {
      reason: 'Reverse wrong cash entry',
    });
    assert.equal(reopened.status, 200);
    assert.ok(reopened.json.data.reopenedAt);
    assert.equal(reopened.json.data.immutableLock, true);
    assert.equal(reopened.json.data.actualCountedCash, 900);

    // ADMIN reverses the ₹900 cash payment with a reason (no double-count of refunds)
    const rev = await reqJson('POST', `/api/v1/lpg/payments/${paymentId}/reverse`, 'ADMIN', {
      reason: 'Duplicate counter entry',
    });
    assert.equal(rev.status, 201);
    assert.equal(rev.json.data.isReversal, true);
    assert.equal(rev.json.data.reversalOfPaymentId, paymentId);

    const overviewAfter = await reqJson('GET', '/api/v1/lpg/overview', 'ADMIN');
    assert.equal(overviewAfter.status, 200);
    const origPayment = overviewAfter.json.data.paymentTransactions.find((p: { paymentId: string }) => p.paymentId === paymentId);
    assert.equal(origPayment.reversedByPaymentId, rev.json.data.paymentId);
    assert.equal(overviewAfter.json.data.cashRegister.refunds, 900);
    assert.equal(overviewAfter.json.data.cashRegister.expectedClosingCash, 0);

    // Audit log records both DAY_REOPENED and CASH_ENTRY_REVERSED with ZERO secrets
    const audAfter = await reqJson('GET', '/api/v1/lpg/audit-logs', 'AUDITOR');
    assert.ok(audAfter.json.data.some((e: { action: string; entity: string }) => e.action === 'DAY_REOPENED' && e.entity === closingId));
    assert.ok(audAfter.json.data.some((e: { action: string; entity: string }) => e.action === 'CASH_ENTRY_REVERSED' && e.entity === origPayment.erpReceiptNo));
    assert.equal(JSON.stringify(audAfter.json.data).includes(secretVal), false);

    // Even ADMIN cannot hard-delete immutable records (403 IMMUTABLE_*)
    const delPay = await reqJson('DELETE', `/api/v1/lpg/payments/${paymentId}`, 'ADMIN');
    assert.equal(delPay.status, 403);
    assert.equal(delPay.json.code, 'IMMUTABLE_PAYMENT');
    const delClosing = await reqJson('DELETE', `/api/v1/lpg/cash-closings/${closingId}`, 'ADMIN');
    assert.equal(delClosing.status, 403);
    assert.equal(delClosing.json.code, 'IMMUTABLE_CLOSING');
    const delHist = await reqJson('DELETE', `/api/v1/lpg/product-history/${historyId}`, 'ADMIN');
    assert.equal(delHist.status, 403);
    assert.equal(delHist.json.code, 'IMMUTABLE_RECORD');
    const delAud = await reqJson('DELETE', `/api/v1/lpg/audit-logs/${auditId}`, 'ADMIN');
    assert.equal(delAud.status, 403);
    assert.equal(delAud.json.code, 'IMMUTABLE_AUDIT_LOG');

    // Snapshot never leaks plaintext password
    const snap = lpgStore.getSnapshot();
    assert.equal(JSON.stringify(snap).includes(secretVal), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('LPG Distributors — Area Office fields, Admin/owner Edit RBAC & before/after audit diff', async () => {
  const { server, reqJson } = await createTestServer();
  try {
    // Create DIST-0001 with Area Office fields
    const created = await reqJson('POST', '/api/v1/lpg/distributors', 'ADMIN', {
      name: 'M/S MAMENPUR INDANE GRAMIN VITRAK',
      code: 'IOC-2406',
      phone: '9800001234',
      areaCovered: 'Mamudpur, Domkal',
      areaOfficeName: 'Kolkata Area Office',
      areaOfficeAddress: 'Salt Lake Sector V, Kolkata',
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.distributorId, 'DIST-0001');
    assert.equal(created.json.data.areaOfficeName, 'Kolkata Area Office');
    assert.equal(created.json.data.areaOfficeAddress, 'Salt Lake Sector V, Kolkata');

    // STAFF, AUDITOR, and non-owner MANAGER are strictly blocked (403)
    assert.equal(
      (await reqJson('PATCH', '/api/v1/lpg/distributors/DIST-0001', 'STAFF', { phone: '111' })).status,
      403
    );
    assert.equal(
      (await reqJson('PATCH', '/api/v1/lpg/distributors/DIST-0001', 'AUDITOR', { phone: '111' })).status,
      403
    );
    assert.equal(
      (
        await reqJson(
          'PATCH',
          '/api/v1/lpg/distributors/DIST-0001',
          'MANAGER',
          { phone: '111' },
          { 'x-test-name': 'OTHER MANAGER' }
        )
      ).status,
      403
    );

    // Overview exposes canEditDistributors accurately
    const staffOv = await reqJson('GET', '/api/v1/lpg/overview', 'STAFF');
    assert.equal(staffOv.json.data.canEditDistributors, false);
    const adminOv = await reqJson('GET', '/api/v1/lpg/overview', 'ADMIN', undefined, {
      'x-test-name': 'SK SARMINA KHATUN',
    });
    assert.equal(adminOv.json.data.canEditDistributors, true);
    const mamunOv = await reqJson('GET', '/api/v1/lpg/overview', 'MANAGER', undefined, {
      'x-test-name': 'MAMUN REJA',
    });
    assert.equal(mamunOv.json.data.canEditDistributors, true);

    // MAMUN REJA (owner Manager) can edit and preserve DIST-0001 ID
    const edited = await reqJson(
      'PATCH',
      '/api/v1/lpg/distributors/DIST-0001',
      'MANAGER',
      {
        phone: '9800005678',
        areaOfficeName: 'Murshidabad Area Office',
        areaOfficeAddress: 'Berhampore, Murshidabad 742101',
      },
      { 'x-test-name': 'MAMUN REJA' }
    );
    assert.equal(edited.status, 200);
    assert.equal(edited.json.data.distributorId, 'DIST-0001');
    assert.equal(edited.json.data.name, 'M/S MAMENPUR INDANE GRAMIN VITRAK');
    assert.equal(edited.json.data.phone, '9800005678');
    assert.equal(edited.json.data.areaOfficeName, 'Murshidabad Area Office');
    assert.equal(edited.json.data.areaOfficeAddress, 'Berhampore, Murshidabad 742101');

    // Audit log records before/after diff
    const audLogs = await reqJson('GET', '/api/v1/lpg/audit-logs', 'AUDITOR');
    const entry = audLogs.json.data.find(
      (e: { action: string; entity: string }) =>
        e.action === 'DISTRIBUTOR_UPDATED' && e.entity === 'DIST-0001'
    );
    assert.ok(entry);
    assert.ok(entry.summary.includes('9800001234'));
    assert.ok(entry.summary.includes('9800005678'));
    assert.ok(entry.summary.includes('Kolkata Area Office'));
    assert.ok(entry.summary.includes('Murshidabad Area Office'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Cash Register — Same-day manual refund + reversal + refund payment (no undercount or double-count)', async () => {
  const { server, reqJson } = await createTestServer();
  try {
    // Verify explicit deny-all rule exists for server-only lpg_connection_credentials
    const rulesTxt = fs.readFileSync('firestore.rules', 'utf8');
    assert.ok(
      rulesTxt.includes('match /lpg_connection_credentials/{docId} { allow read, write: if false; }'),
      'Missing explicit deny-all rule for lpg_connection_credentials'
    );

    const today = istTodayIso();

    // 1. Manager enters opening cash ₹500 and a manual cash refund adjustment of ₹200 BEFORE any reversal
    const regInit = await reqJson('PUT', '/api/v1/lpg/cash-register', 'MANAGER', {
      date: today,
      openingBalance: 500,
      otherReceipts: 0,
      expenses: 0,
      refunds: 200,
      bankDeposits: 0,
      notes: 'Manual petty refund',
    });
    assert.equal(regInit.status, 200);
    assert.equal(regInit.json.data.refunds, 200);
    assert.equal(regInit.json.data.manualRefunds, 200);
    assert.equal(regInit.json.data.expectedClosingCash, 300);

    // 2. Staff records ₹900 cash payment
    const pay = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      category: 'Cylinder Value',
      amount: 900,
      mode: 'Cash',
      date: today,
    });
    assert.equal(pay.status, 201);

    // 3. Admin reverses the ₹900 cash payment on the SAME day -> refunds MUST be 200 + 900 = 1100 (NOT max(200, 900) = 900)
    const rev = await reqJson('POST', `/api/v1/lpg/payments/${pay.json.data.paymentId}/reverse`, 'ADMIN', {
      reason: 'Entered twice',
    });
    assert.equal(rev.status, 201);

    const ovAfterRev = await reqJson('GET', '/api/v1/lpg/overview', 'ADMIN');
    assert.equal(ovAfterRev.json.data.cashRegister.cashReceived, 900);
    assert.equal(ovAfterRev.json.data.cashRegister.manualRefunds, 200);
    assert.equal(ovAfterRev.json.data.cashRegister.refunds, 1100);
    assert.equal(ovAfterRev.json.data.cashRegister.expectedClosingCash, 300);

    // 4. Staff also records a separate ₹150 manual cash Refund payment on the SAME day -> refunds = 200 + 900 + 150 = 1250
    const manualRefPay = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000101',
      category: 'Refund',
      amount: 150,
      mode: 'Cash',
      date: today,
      remarks: 'Cylinder deposit return',
    });
    assert.equal(manualRefPay.status, 201);

    const ovAfterBoth = await reqJson('GET', '/api/v1/lpg/overview', 'ADMIN');
    assert.equal(ovAfterBoth.json.data.cashRegister.manualRefunds, 200);
    assert.equal(ovAfterBoth.json.data.cashRegister.refunds, 1250);
    assert.equal(ovAfterBoth.json.data.cashRegister.expectedClosingCash, 150);

    // 5. Re-saving register form with displayed total refunds=1250 does NOT double-count
    const resaved = await reqJson('PUT', '/api/v1/lpg/cash-register', 'MANAGER', {
      date: today,
      openingBalance: 500,
      otherReceipts: 0,
      expenses: 0,
      refunds: 1250,
      bankDeposits: 0,
      notes: 'Re-saved register',
    });
    assert.equal(resaved.status, 200);
    assert.equal(resaved.json.data.manualRefunds, 200);
    assert.equal(resaved.json.data.refunds, 1250);
    assert.equal(resaved.json.data.expectedClosingCash, 150);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
