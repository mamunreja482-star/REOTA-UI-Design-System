import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express, { RequestHandler } from 'express';
import http from 'node:http';
import {
  addIsoDays,
  buildBookingReminderWhatsAppText,
  buildLpgWhatsAppUrl,
  buildPaymentDueWhatsAppText,
  computeLpgCollectionSettlement,
  computeLpgTodaysWork,
  isLpgComplaintOpen,
  isLpgDeliveryPending,
  isLpgFollowUpOpen,
  isLpgHoseDueItem,
  istTodayIso,
  normalizeIndianWhatsAppMobile,
  sanitizeWhatsAppMessage,
  type LpgCollectionRecord,
  type LpgComplaintRecord,
  type LpgDeliveryRecord,
  type LpgFollowUpRecord,
  type LpgHoseDueItem,
  type LpgPaymentTransactionRecord,
} from '../shared/lpgTypes.js';
import { ErpStore } from '../server/erpStore.js';
import { LpgStore } from '../server/lpgStore.js';
import { registerLpgRoutes } from '../server/lpgRoutes.js';
import type { ErpCustomer } from '../server/erpTypes.js';

function makeCustomer(id: string, fullName: string, mobile: string, whatsapp?: string): ErpCustomer {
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
    whatsapp: whatsapp ?? mobile,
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
    makeCustomer('MCC-2026-27-000901', 'Suman Ghosh', '9800000901'),
    makeCustomer('MCC-2026-27-000902', 'Anita Mondal', '', ''),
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

test('Phase 9 — WhatsApp normalization, opt-out, invalid/missing mobile, redaction & Bengali templates', () => {
  assert.equal(normalizeIndianWhatsAppMobile('9800000901'), '919800000901');
  assert.equal(normalizeIndianWhatsAppMobile('+91 98000-00901'), '919800000901');
  assert.equal(normalizeIndianWhatsAppMobile('09800000901'), '919800000901');
  assert.equal(normalizeIndianWhatsAppMobile(''), null);
  assert.equal(normalizeIndianWhatsAppMobile('12345'), null);
  assert.equal(normalizeIndianWhatsAppMobile('5123456789'), null);

  // Redacts 17-digit LPG ID, 12-digit Aadhaar, password, OTP, MPIN, Bengali password label
  const dirty =
    'LPG 12345678901234567 Aadhaar 1234 5678 9012 password: Secret! otp=123456 মপিন: 9999 পাসওয়ার্ড: Abc123';
  const cleaned = sanitizeWhatsAppMessage(dirty);
  assert.ok(!cleaned.includes('12345678901234567'));
  assert.ok(!cleaned.includes('1234 5678 9012'));
  assert.ok(!cleaned.includes('Secret!'));
  assert.ok(!cleaned.includes('123456'));
  assert.ok(!cleaned.includes('Abc123'));

  // Booking reminder Bengali template (never includes LPG ID/password/Aadhaar)
  const bookingMsg = buildBookingReminderWhatsAppText({
    customerName: 'সুমন ঘোষ',
    consumerNumber: 'IOCL-901',
    dueDate: '2026-12-30',
  });
  assert.ok(bookingMsg.includes('নমস্কার সুমন ঘোষ'));
  assert.ok(bookingMsg.includes('IOCL-901'));
  assert.ok(bookingMsg.includes('2026-12-30'));
  assert.ok(bookingMsg.includes('বুকিং'));

  // Payment due Bengali template
  const dueMsg = buildPaymentDueWhatsAppText({
    customerName: 'সুমন ঘোষ',
    itemName: 'Suraksha Hose',
    balanceDue: 450,
    refId: 'COL-0001',
  });
  assert.ok(dueMsg.includes('₹450'));
  assert.ok(dueMsg.includes('বকেয়া'));
  assert.ok(dueMsg.includes('Suraksha Hose'));

  // URL building handles ok / opt-out / missing / invalid
  const ok = buildLpgWhatsAppUrl({ mobile: '+91 9800000901', optOut: false, message: bookingMsg });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.ok(ok.url.startsWith('https://wa.me/919800000901?text='));
  }

  const optedOut = buildLpgWhatsAppUrl({ mobile: '9800000901', optOut: true, message: bookingMsg });
  assert.deepEqual(optedOut, { ok: false, reason: 'OPTED_OUT' });

  const missing = buildLpgWhatsAppUrl({ mobile: '   ', optOut: false, message: bookingMsg });
  assert.deepEqual(missing, { ok: false, reason: 'MISSING_MOBILE' });

  const invalid = buildLpgWhatsAppUrl({ mobile: '12345', optOut: false, message: bookingMsg });
  assert.deepEqual(invalid, { ok: false, reason: 'INVALID_MOBILE' });
});

test('Phase 9 — Today\'s Work counts match filtered list predicates 1:1 (Asia/Kolkata)', () => {
  const today = istTodayIso();
  const yesterday = addIsoDays(today, -1);
  const tomorrow = addIsoDays(today, 1);

  const followUps: LpgFollowUpRecord[] = [
    { followUpId: 'F1', connectionId: 'C1', customerId: 'M1', customerName: 'A', channel: 'Phone Call', scheduledDate: today, outcome: 'Open', note: '', createdBy: 't', createdAt: '' },
    { followUpId: 'F2', connectionId: 'C1', customerId: 'M1', customerName: 'A', channel: 'WhatsApp', scheduledDate: today, outcome: 'Callback Requested', note: '', createdBy: 't', createdAt: '' },
    { followUpId: 'F3', connectionId: 'C1', customerId: 'M1', customerName: 'A', channel: 'Phone Call', scheduledDate: today, outcome: 'Confirmed Booking', note: '', createdBy: 't', createdAt: '' },
    { followUpId: 'F4', connectionId: 'C1', customerId: 'M1', customerName: 'A', channel: 'SMS', scheduledDate: yesterday, outcome: 'No Answer', note: '', createdBy: 't', createdAt: '' },
    { followUpId: 'F5', connectionId: 'C1', customerId: 'M1', customerName: 'A', channel: 'Walk-in', scheduledDate: tomorrow, outcome: 'Open', note: '', createdBy: 't', createdAt: '' },
  ];

  const deliveries: LpgDeliveryRecord[] = [
    { deliveryId: 'D1', bookingId: 'B1', connectionId: 'C1', customerId: 'M1', customerName: 'A', consumerNumber: 'CN1', deliveryDate: today, cylinderSerialOut: '', cylinderSerialIn: '', deliveryStaff: '', status: 'Scheduled', receiverNote: '', updatedBy: 't', updatedAt: '' },
    { deliveryId: 'D2', bookingId: 'B2', connectionId: 'C1', customerId: 'M1', customerName: 'A', consumerNumber: 'CN1', deliveryDate: today, cylinderSerialOut: '', cylinderSerialIn: '', deliveryStaff: '', status: 'Out for Delivery', receiverNote: '', updatedBy: 't', updatedAt: '' },
    { deliveryId: 'D3', bookingId: 'B3', connectionId: 'C1', customerId: 'M1', customerName: 'A', consumerNumber: 'CN1', deliveryDate: today, cylinderSerialOut: '', cylinderSerialIn: '', deliveryStaff: '', status: 'Delivered', receiverNote: '', updatedBy: 't', updatedAt: '' },
  ];

  const collections: LpgCollectionRecord[] = [
    { collectionId: 'COL1', date: today, customerId: 'M1', bookingId: null, category: 'Product Sale', amountDue: 500, amountCollected: 200, status: 'Partial', updatedAt: '' },
    { collectionId: 'COL2', date: today, customerId: 'M1', bookingId: null, category: 'Local Service Fee', amountDue: 100, amountCollected: 100, status: 'Settled', updatedAt: '' },
  ];
  const paymentTransactions: LpgPaymentTransactionRecord[] = [
    { paymentId: 'P1', erpReceiptNo: 'MCR-1', customerId: 'M1', customerName: 'A', bookingId: null, collectionId: 'COL1', category: 'Product Sale', amount: 200, mode: 'Cash', date: today, remarks: '', recordedBy: 't', createdAt: '' },
  ];

  const complaints: LpgComplaintRecord[] = [
    { complaintId: 'CMP1', connectionId: 'C1', customerId: 'M1', customerName: 'A', type: 'Delayed Delivery', priority: 'High', status: 'Open', summary: 'Late', resolutionNote: '', createdBy: 't', createdAt: '', updatedAt: '' },
    { complaintId: 'CMP2', connectionId: 'C1', customerId: 'M1', customerName: 'A', type: 'Billing Query', priority: 'Medium', status: 'Escalated to Distributor', summary: 'Esc', resolutionNote: '', createdBy: 't', createdAt: '', updatedAt: '' },
    { complaintId: 'CMP3', connectionId: 'C1', customerId: 'M1', customerName: 'A', type: 'Feedback', priority: 'Low', status: 'Resolved', summary: 'Done', resolutionNote: 'Ok', createdBy: 't', createdAt: '', updatedAt: '' },
  ];

  const hoseItems: LpgHoseDueItem[] = [
    { connectionId: 'C1', customerId: 'M1', consumerNumber: 'CN1', customerName: 'A', lastReplacedDate: '2022-01-01', intervalMonths: 24, nextDueDate: yesterday, daysUntilDue: -1, status: 'Overdue' },
    { connectionId: 'C2', customerId: 'M1', consumerNumber: 'CN2', customerName: 'A', lastReplacedDate: '2024-12-30', intervalMonths: 24, nextDueDate: tomorrow, daysUntilDue: 1, status: 'Due Soon' },
    { connectionId: 'C3', customerId: 'M1', consumerNumber: 'CN3', customerName: 'A', lastReplacedDate: today, intervalMonths: 24, nextDueDate: '2028-12-24', daysUntilDue: 730, status: 'Upcoming' },
  ];

  const summary = computeLpgTodaysWork({
    followUps,
    deliveries,
    collections,
    paymentTransactions,
    complaints,
    hoseDue: { intervalConfigured: true, items: hoseItems },
    todayIso: today,
  });

  assert.equal(summary.timezone, 'Asia/Kolkata');
  assert.equal(summary.asOfDate, today);
  assert.equal(summary.todayFollowUps, followUps.filter((f) => isLpgFollowUpOpen(f) && f.scheduledDate === today).length);
  assert.equal(summary.todayFollowUps, 2);
  assert.equal(summary.overdueFollowUps, followUps.filter((f) => isLpgFollowUpOpen(f) && f.scheduledDate < today).length);
  assert.equal(summary.overdueFollowUps, 1);
  assert.equal(summary.pendingDeliveries, deliveries.filter(isLpgDeliveryPending).length);
  assert.equal(summary.pendingDeliveries, 2);
  assert.equal(
    summary.paymentDues,
    collections.filter((col) => computeLpgCollectionSettlement(col, paymentTransactions).balanceDue > 0).length
  );
  assert.equal(summary.paymentDues, 1);
  assert.equal(summary.openComplaints, complaints.filter(isLpgComplaintOpen).length);
  assert.equal(summary.openComplaints, 2);
  assert.equal(summary.hoseDueCount, hoseItems.filter(isLpgHoseDueItem).length);
  assert.equal(summary.hoseDueCount, 2);

  // Unconfigured hose interval never invents due items
  const unsetSummary = computeLpgTodaysWork({
    followUps,
    deliveries,
    collections,
    paymentTransactions,
    complaints,
    hoseDue: { intervalConfigured: false, items: hoseItems },
    todayIso: today,
  });
  assert.equal(unsetSummary.hoseIntervalConfigured, false);
  assert.equal(unsetSummary.hoseDueCount, 0);
});

test('Phase 9 — API: Today\'s Work endpoint, WhatsApp opt-out sync to CRM, audit & 403 block on send', async () => {
  const { server, reqJson, customers, lpgStore } = await createTestServer();
  try {
    const connRes = await reqJson('POST', '/api/v1/lpg/connections', 'STAFF', {
      customerId: 'MCC-2026-27-000901',
      consumerNumber: 'IOCL-P9-001',
      lpgId: '12345678901234567',
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
      distributorId: '',
      svNumber: 'SV-901',
      connectionDate: istTodayIso(),
      kycStatus: 'Pending',
      appRegistrationStatus: 'Not Using App',
      appRegistrationNote: '',
      whatsappOptOut: false,
    });
    assert.equal(connRes.status, 201);
    const connectionId = connRes.json.data.connectionId as string;

    // Invalid opt-out payload rejected
    const badOptOut = await reqJson(
      'PATCH',
      `/api/v1/lpg/connections/${connectionId}/whatsapp-opt-out`,
      'STAFF',
      { whatsappOptOut: 'yes' }
    );
    assert.equal(badOptOut.status, 400);

    // Enable opt-out -> syncs CRM customer lpgProfile and writes audit log
    const optOutRes = await reqJson(
      'PATCH',
      `/api/v1/lpg/connections/${connectionId}/whatsapp-opt-out`,
      'STAFF',
      { whatsappOptOut: true }
    );
    assert.equal(optOutRes.status, 200);
    assert.equal(optOutRes.json.data.whatsappOptOut, true);
    assert.equal(customers[0].lpgProfile?.whatsappOptOut, true);
    assert.ok(customers[0].lpgProfile?.whatsappOptOutDate);
    assert.ok(lpgStore.getSnapshot().auditLogs.some((a) => a.action === 'WHATSAPP_OPTOUT_UPDATED'));

    // Notification endpoint blocks WhatsApp send when opted out
    const blockedSend = await reqJson('POST', '/api/v1/lpg/notifications/send', 'STAFF', {
      customerId: 'MCC-2026-27-000901',
      channel: 'WhatsApp',
      template: 'LPG Refill Reminder',
    });
    assert.equal(blockedSend.status, 403);
    assert.equal(blockedSend.json.code, 'WHATSAPP_OPTED_OUT');

    // Today's Work endpoint matches overview.todaysWork
    const twRes = await reqJson('GET', '/api/v1/lpg/todays-work', 'STAFF');
    assert.equal(twRes.status, 200);
    const ovRes = await reqJson('GET', '/api/v1/lpg/overview', 'STAFF');
    assert.equal(ovRes.status, 200);
    assert.deepEqual(twRes.json.data, ovRes.json.data.todaysWork);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Phase 9 — UI source markers: clickable Today\'s Work cards, Bengali wa.me links (no window.open), CRM opt-out toggle', () => {
  const overviewSrc = fs.readFileSync(path.resolve(process.cwd(), 'frontend/pages/lpg/LpgOverviewDashboard.tsx'), 'utf8');
  const panelASrc = fs.readFileSync(path.resolve(process.cwd(), 'frontend/pages/lpg/LpgSubPanelsA.tsx'), 'utf8');
  const panelBSrc = fs.readFileSync(path.resolve(process.cwd(), 'frontend/pages/lpg/LpgSubPanelsB.tsx'), 'utf8');
  const crmSrc = fs.readFileSync(path.resolve(process.cwd(), 'frontend/pages/erp/CustomersCrmPage.tsx'), 'utf8');

  for (const key of [
    'TODAY_FOLLOWUPS',
    'OVERDUE_FOLLOWUPS',
    'PENDING_DELIVERIES',
    'PAYMENT_DUES',
    'OPEN_COMPLAINTS',
    'HOSE_DUE',
  ]) {
    assert.ok(overviewSrc.includes(key), `Missing Today's Work card ${key}`);
  }
  assert.ok(panelASrc.includes('id="dl-status-filter"'));
  assert.ok(panelASrc.includes('id="hose-due-filter"'));
  assert.ok(panelASrc.includes('id="conn-whatsapp-optout"'));
  assert.ok(panelASrc.includes('buildBookingReminderWhatsAppText'));
  assert.ok(panelASrc.includes('rel="noopener noreferrer"'));
  assert.ok(!panelASrc.includes('window.open('));

  assert.ok(panelBSrc.includes('id="fu-status-filter"'));
  assert.ok(panelBSrc.includes('id="due-status-filter"'));
  assert.ok(panelBSrc.includes('OPEN_ACTIVE'));
  assert.ok(panelBSrc.includes('buildPaymentDueWhatsAppText'));
  assert.ok(panelBSrc.includes('rel="noopener noreferrer"'));
  assert.ok(!panelBSrc.includes('window.open('));

  assert.ok(crmSrc.includes('updateConnectionWhatsAppOptOut'));
  assert.ok(crmSrc.includes('LPG WhatsApp Reminders'));
});
