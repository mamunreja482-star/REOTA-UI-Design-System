import test from 'node:test';
import assert from 'node:assert/strict';
import express, { RequestHandler } from 'express';
import http from 'node:http';
import fs from 'node:fs';
import { istTodayIso } from '../shared/lpgTypes.js';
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

async function createPhase7Server() {
  const erpStore = {
    customers: [makeCustomer('MCC-2026-27-000301', 'Anita Sen', '9800000301')],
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

test('Phase 7 — Asia/Kolkata date boundary matches IST (+05:30)', () => {
  // 2026-12-24T18:29:00Z is 2026-12-24 23:59 IST
  assert.equal(istTodayIso(new Date('2026-12-24T18:29:00Z')), '2026-12-24');
  // 2026-12-24T18:30:00Z is 2026-12-25 00:00 IST
  assert.equal(istTodayIso(new Date('2026-12-24T18:30:00Z')), '2026-12-25');
});

test('Phase 7 — Day Closing: system Cash/UPI/Card totals, mismatch note enforcement, locked-day entry guard & Admin reopen + reversal correction', async () => {
  const { server, reqJson, lpgStore } = await createPhase7Server();
  const istDate = istTodayIso(new Date('2026-12-24T19:00:00Z')); // 2026-12-25 IST
  assert.equal(istDate, '2026-12-25');
  try {
    // Reject invalid date format
    const badDate = await reqJson('GET', '/api/v1/lpg/cash-closings/preview?date=25-12-2026', 'MANAGER');
    assert.equal(badDate.status, 400);
    assert.equal(badDate.json.error?.code, 'INVALID_DATE');

    // Set opening float ₹500 for IST date
    const reg = await reqJson('PUT', '/api/v1/lpg/cash-register', 'MANAGER', {
      date: istDate,
      openingBalance: 500,
      otherReceipts: 0,
      expenses: 100,
      refunds: 0,
      bankDeposits: 0,
      notes: 'Morning float',
    });
    assert.equal(reg.status, 200);

    // Record Cash ₹900, UPI ₹450, Card ₹300, QR ₹150 on IST date
    const pCash = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000301',
      category: 'Cylinder Value',
      amount: 900,
      mode: 'Cash',
      date: istDate,
    });
    const pUpi = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000301',
      category: 'Local Service Fee',
      amount: 450,
      mode: 'UPI',
      date: istDate,
    });
    const pCard = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000301',
      category: 'Product Sale',
      amount: 300,
      mode: 'Card',
      date: istDate,
    });
    const pQr = await reqJson('POST', '/api/v1/lpg/payments', 'STAFF', {
      customerId: 'MCC-2026-27-000301',
      category: 'Product Sale',
      amount: 150,
      mode: 'QR',
      date: istDate,
    });
    assert.equal(pCash.status, 201);
    assert.equal(pUpi.status, 201);
    assert.equal(pCard.status, 201);
    assert.equal(pQr.status, 201);

    // Preview confirms Asia/Kolkata timezone and system totals
    // Expected Closing Cash = 500 + 900 - 100 = 1300
    const preview = await reqJson('GET', `/api/v1/lpg/cash-closings/preview?date=${istDate}`, 'MANAGER');
    assert.equal(preview.status, 200);
    assert.equal(preview.json.data.timezone, 'Asia/Kolkata');
    assert.equal(preview.json.data.isLocked, false);
    assert.equal(preview.json.data.cashRegister.expectedClosingCash, 1300);
    assert.equal(preview.json.data.paymentSummary.byMode.Cash.net, 900);
    assert.equal(preview.json.data.paymentSummary.byMode.UPI.net, 450);
    assert.equal(preview.json.data.paymentSummary.byMode.Card.net, 300);
    assert.equal(preview.json.data.paymentSummary.byMode.QR.net, 150);

    // Mismatch WITHOUT note MUST be rejected (400 MISMATCH_NOTE_REQUIRED)
    const missingNote = await reqJson('POST', '/api/v1/lpg/cash-closings', 'MANAGER', {
      date: istDate,
      actualCountedCash: 1250,
      notes: '',
      mismatchNote: '',
    });
    assert.equal(missingNote.status, 400);
    assert.equal(missingNote.json.error?.code, 'MISMATCH_NOTE_REQUIRED');

    // Mismatch WITH required note succeeds and locks the day
    const closed = await reqJson('POST', '/api/v1/lpg/cash-closings', 'MANAGER', {
      date: istDate,
      actualCountedCash: 1250,
      mismatchNote: '₹50 short; one small coin bundle misplaced during rush hour',
    });
    assert.equal(closed.status, 201);
    const closingId = closed.json.data.closingId;
    assert.equal(closed.json.data.date, istDate);
    assert.equal(closed.json.data.timezone, 'Asia/Kolkata');
    assert.equal(closed.json.data.systemCashTotal, 900);
    assert.equal(closed.json.data.systemUpiTotal, 450);
    assert.equal(closed.json.data.systemCardTotal, 300);
    assert.equal(closed.json.data.systemQrTotal, 150);
    assert.equal(closed.json.data.expectedClosingCash, 1300);
    assert.equal(closed.json.data.actualCountedCash, 1250);
    assert.equal(closed.json.data.variance, -50);
    assert.equal(
      closed.json.data.mismatchNote,
      '₹50 short; one small coin bundle misplaced during rush hour'
    );

    // LOCKED-DAY ENTRY TESTS: all mutations for istDate must be rejected with 409 DAY_CLOSED
    const lockedPay = await reqJson('POST', '/api/v1/lpg/payments', 'ADMIN', {
      customerId: 'MCC-2026-27-000301',
      category: 'Local Service Fee',
      amount: 100,
      mode: 'Cash',
      date: istDate,
    });
    assert.equal(lockedPay.status, 409);
    assert.equal(lockedPay.json.error?.code, 'DAY_CLOSED');

    const lockedRev = await reqJson('POST', `/api/v1/lpg/payments/${pCash.json.data.paymentId}/reverse`, 'ADMIN', {
      reason: 'Attempt while locked',
    });
    assert.equal(lockedRev.status, 409);
    assert.equal(lockedRev.json.error?.code, 'DAY_CLOSED');

    const lockedReg = await reqJson('PUT', '/api/v1/lpg/cash-register', 'ADMIN', {
      date: istDate,
      openingBalance: 600,
      otherReceipts: 0,
      expenses: 100,
      refunds: 0,
      bankDeposits: 0,
    });
    assert.equal(lockedReg.status, 409);
    assert.equal(lockedReg.json.error?.code, 'DAY_CLOSED');

    const doubleClose = await reqJson('POST', '/api/v1/lpg/cash-closings', 'ADMIN', {
      date: istDate,
      actualCountedCash: 1300,
    });
    assert.equal(doubleClose.status, 409);
    assert.equal(doubleClose.json.error?.code, 'DAY_CLOSED');

    // Direct PATCH / PUT / DELETE on closing record blocked
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      const immut = await reqJson(method, `/api/v1/lpg/cash-closings/${closingId}`, 'ADMIN', {
        actualCountedCash: 1300,
      });
      assert.equal(immut.status, 403, `Expected 403 for ${method} on cash closing`);
      assert.equal(immut.json.error?.code, 'IMMUTABLE_CLOSING');
    }

    // REOPEN: non-Admin blocked (403)
    for (const role of ['STAFF', 'MANAGER', 'AUDITOR']) {
      const denied = await reqJson('POST', `/api/v1/lpg/cash-closings/${closingId}/reopen`, role, {
        reason: 'Want to adjust',
      });
      assert.equal(denied.status, 403, `Expected 403 for ${role} reopening day`);
    }

    // REOPEN: Admin without reason rejected (400 REASON_REQUIRED)
    const noReason = await reqJson('POST', `/api/v1/lpg/cash-closings/${closingId}/reopen`, 'ADMIN', {
      reason: '   ',
    });
    assert.equal(noReason.status, 400);
    assert.equal(noReason.json.error?.code, 'REASON_REQUIRED');

    // REOPEN: Admin with reason succeeds and preserves original snapshot
    const reopened = await reqJson('POST', `/api/v1/lpg/cash-closings/${closingId}/reopen`, 'ADMIN', {
      reason: 'Reverse duplicate Card entry ₹300',
    });
    assert.equal(reopened.status, 200);
    assert.ok(reopened.json.data.reopenedAt);
    assert.equal(reopened.json.data.reopenReason, 'Reverse duplicate Card entry ₹300');
    assert.equal(reopened.json.data.variance, -50); // original snapshot untouched

    // Even after reopen, direct edits/deletes on payments stay forbidden (corrections only by reversal)
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      const blockEdit = await reqJson(method, `/api/v1/lpg/payments/${pCard.json.data.paymentId}`, 'ADMIN', {
        amount: 0,
      });
      assert.equal(blockEdit.status, 403);
      assert.equal(blockEdit.json.error?.code, 'IMMUTABLE_PAYMENT');
    }

    // Admin appends reversal for Card ₹300
    const cardRev = await reqJson('POST', `/api/v1/lpg/payments/${pCard.json.data.paymentId}/reverse`, 'ADMIN', {
      reason: 'Duplicate card swipe reversed',
    });
    assert.equal(cardRev.status, 201);

    // Re-close day with matched cash ₹1300 (no note required when variance === 0)
    const reclosed = await reqJson('POST', '/api/v1/lpg/cash-closings', 'MANAGER', {
      date: istDate,
      actualCountedCash: 1300,
    });
    assert.equal(reclosed.status, 201);
    assert.notEqual(reclosed.json.data.closingId, closingId);
    assert.equal(reclosed.json.data.systemCashTotal, 900);
    assert.equal(reclosed.json.data.systemUpiTotal, 450);
    assert.equal(reclosed.json.data.systemCardTotal, 0); // 300 - 300 reversal
    assert.equal(reclosed.json.data.variance, 0);

    // Both closing snapshots exist (history preserved) + audit trail intact
    const snap = lpgStore.getSnapshot();
    assert.equal(snap.cashClosings.length, 2);
    const actions = snap.auditLogs.map((a) => a.action);
    assert.ok(actions.includes('CASH_CLOSED'));
    assert.ok(actions.includes('DAY_REOPENED'));
    assert.ok(actions.includes('CASH_ENTRY_REVERSED'));
  } finally {
    server.close();
  }
});

test('Phase 7 — Day Closing UI markers exist in LpgSubPanelsB.tsx', () => {
  const panelB = fs.readFileSync('frontend/pages/lpg/LpgSubPanelsB.tsx', 'utf8');
  assert.ok(panelB.includes('Asia/Kolkata'));
  assert.ok(panelB.includes('closing-sys-'));
  assert.ok(panelB.includes('id="cash-variance"'));
  assert.ok(panelB.includes('id="cash-close-note"'));
  assert.ok(panelB.includes('Mismatch Note (Required)'));
  assert.ok(panelB.includes('Close &amp; Lock Day'));
  assert.ok(panelB.includes('idPrefix="lpg-cash-closings"'));
  assert.ok(panelB.includes('Reopen Day'));
});
