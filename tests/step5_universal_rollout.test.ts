import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  REF_PREFIX_REGISTRY,
  isAnyCscReceiptNo,
  isAnyReceiptNo,
  isAnyRefundId,
  matchesAnyReference,
} from '../shared/referenceRegistry.js';
import { createApp } from '../server/app.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { CscStore } from '../server/cscStore.js';
import { LpgStore } from '../server/lpgStore.js';
import { seedTestFixtures } from '../server/testFixtures.js';
import { createFirestoreReferenceAdapter, REF_COUNTERS_COLLECTION } from '../server/referenceFirestoreAdapter.js';
import { classifyAndNormalizeCustomerDoc } from '../server/customerIntegrity.js';
import { performFourLayerLogin } from './testAuthHelper.js';
import { attachMockReferenceAdapter, createMockTransactionalFirestore } from './mockReferenceFirestore.js';

interface TestServerCtx {
  baseUrl: string;
  authHeaders: Record<string, string>;
  erpStore: ErpStore;
  cscStore: CscStore;
  phase03Store: Phase03Store;
  mockDb: ReturnType<typeof createMockTransactionalFirestore>;
}

async function withServer(
  opts: { failRefDb?: boolean },
  fn: (ctx: TestServerCtx) => Promise<void>
): Promise<void> {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  const cscStore = new CscStore();
  seedTestFixtures({ securityStore, erpStore, cscStore, phase03Store });

  const mockDb = createMockTransactionalFirestore();
  const app = createApp(securityStore, {
    phase03Store,
    erpStore,
    cscStore,
    enableRateLimit: false,
  });

  if (opts.failRefDb) {
    phase03Store.docSequence.universal.setFirestoreAdapter(
      createFirestoreReferenceAdapter(() => null)
    );
  } else {
    attachMockReferenceAdapter(phase03Store, mockDb);
  }

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const login = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const cookieHeader = Object.entries(login.cookies)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('; ');
    const authHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      ...(login.cookies.mun_csrf ? { 'X-CSRF-Token': login.cookies.mun_csrf } : {}),
    };
    await fn({ baseUrl, authHeaders, erpStore, cscStore, phase03Store, mockDb });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('Step 5 — registry enables ONLY Step 3 + Step 4 + Step 5 (RC, RF, CR); all other 16 remain false', () => {
  const enabled = REF_PREFIX_REGISTRY.filter((e) => e.useNewReference)
    .map((e) => e.prefix)
    .sort();
  assert.deepEqual(enabled, [
    'AN', 'AP', 'AT', 'CN', 'CO', 'CR', 'CU', 'FD', 'GR', 'LP', 'PC', 'PO', 'RA', 'RC', 'RF', 'TX',
  ]);
  for (const gaplessPrefix of ['RC', 'RF', 'CR']) {
    const entry = REF_PREFIX_REGISTRY.find((e) => e.prefix === gaplessPrefix);
    assert.equal(entry?.gapless, true, `${gaplessPrefix} must be gapless=true`);
  }
  const offPrefixes = REF_PREFIX_REGISTRY.filter((e) => !e.useNewReference).map((e) => e.prefix);
  assert.equal(offPrefixes.length, 16);
});

test('Step 5 — old MCR-, MCR-REV/ADJ/COR-, MCRF-, CSCRCP- and new MC-RC/RF/CR all work in search, helpers, CSC receipt lookup, and customerIntegrity', () => {
  assert.equal(isAnyReceiptNo('MCR-2026-27-000001'), true);
  assert.equal(isAnyReceiptNo('MCR-REV-123456'), true);
  assert.equal(isAnyReceiptNo('MCR-ADJ-654321'), true);
  assert.equal(isAnyReceiptNo('MCR-COR-111222'), true);
  assert.equal(isAnyReceiptNo('MC-RC-000000001'), true);
  assert.equal(isAnyReceiptNo('BAD-RC-1'), false);

  assert.equal(isAnyRefundId('MCRF-2026-27-000005'), true);
  assert.equal(isAnyRefundId('MC-RF-000000001'), true);
  assert.equal(isAnyRefundId('BAD-RF-1'), false);

  assert.equal(isAnyCscReceiptNo('CSCRCP-2026-00001'), true);
  assert.equal(isAnyCscReceiptNo('MC-CR-000000001'), true);
  assert.equal(isAnyCscReceiptNo('CSCR-1234'), false);

  // Dual-format search
  assert.equal(matchesAnyReference({ receiptNo: 'MCR-2026-27-000099' }, 'MCR-2026-27-000099'), true);
  assert.equal(matchesAnyReference({ receiptNo: 'MCR-REV-000012' }, 'REV-000012', 'includes'), true);
  assert.equal(matchesAnyReference({ receiptNo: 'MC-RC-000000042' }, 'MC-RC-000000042'), true);
  assert.equal(matchesAnyReference({ refundId: 'MCRF-2026-27-000007' }, 'MCRF-2026-27-000007'), true);
  assert.equal(matchesAnyReference({ refundId: 'MC-RF-000000007' }, 'MC-RF-000000007'), true);
  assert.equal(matchesAnyReference({ receiptNumber: 'CSCRCP-2026-00011' }, 'CSCRCP-2026-00011'), true);
  assert.equal(matchesAnyReference({ receiptNumber: 'MC-CR-000000011' }, 'MC-CR-000000011'), true);

  // server/customerIntegrity.ts preserves legacy MCR-YYYY-YY-NNNNNN -> MCC-YYYY-YY-NNNNNN mapping
  const legacyCust = classifyAndNormalizeCustomerDoc(
    {
      id: 'legacy-doc-1',
      data: {
        fullName: 'Old Customer',
        mobile: '9876543210',
        referenceNo: 'MCR-2026-27-000077',
      },
    },
    'erp_customers'
  );
  assert.equal(legacyCust.kind, 'ERP');
  if (legacyCust.kind === 'ERP') {
    assert.equal(legacyCust.customerId, 'MCC-2026-27-000077');
  }

  // LPG receipt format stays untouched (MCR-<fy>-L<5-digit>)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mun-step5-lpg-test-'));
  try {
    const lpg = new LpgStore({
      persistencePath: path.join(tmpDir, 'lpg-store.json'),
      enableFirestoreSync: false,
    });
    const lpgPay = lpg.recordPayment(
      {
        customerId: 'LPGC-TEST-1',
        customerName: 'LPG Test User',
        category: 'Refill',
        amount: 950,
        mode: 'Cash',
      },
      'ADMIN',
      'ADMIN'
    );
    assert.match(lpgPay.erpReceiptNo, /^MCR-\d{4}-\d{2}-L\d{5}$/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Step 5 — gapless createRecordWithTransaction concurrency, failed-save zero-gap rollback, and idempotency for RC, RF, CR', async () => {
  for (const prefix of ['RC', 'RF', 'CR'] as const) {
    const p3 = new Phase03Store();
    const mockDb = attachMockReferenceAdapter(p3);

    // 1. 10 concurrent gapless saves -> strictly contiguous 1..10 with zero duplicates & zero gaps
    const concurrent = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        p3.docSequence.createRecordWithTransaction(
          prefix,
          { seqHint: idx },
          (tx, payload) => {
            const txW = tx as { set: (ref: unknown, data: Record<string, unknown>) => void };
            txW.set(mockDb.db.collection(`test_${prefix}`).doc(payload.referenceNo), {
              referenceNo: payload.referenceNo,
              seqHint: idx,
            });
            return payload.referenceNo;
          },
          { idempotencyKey: `conc-${prefix}-${idx}`, actorUserId: 'ADMIN1' }
        )
      )
    );
    const refs = concurrent.map((c) => c.ref.referenceNo).sort();
    assert.deepEqual(
      refs,
      Array.from({ length: 10 }, (_, i) => `MC-${prefix}-${String(i + 1).padStart(9, '0')}`)
    );
    assert.equal(mockDb.getDoc(REF_COUNTERS_COLLECTION, prefix)?.lastSerial, '10');

    // 2. Failed save inside persistInTx MUST roll back counter & idempotency -> ZERO gap
    await assert.rejects(
      () =>
        p3.docSequence.createRecordWithTransaction(
          prefix,
          { fail: true },
          () => {
            throw new Error('Simulated Firestore write failure');
          },
          { idempotencyKey: `fail-${prefix}`, actorUserId: 'ADMIN1' }
        ),
      /Simulated Firestore write failure/
    );
    assert.equal(mockDb.getDoc(REF_COUNTERS_COLLECTION, prefix)?.lastSerial, '10');

    // Next successful save gets serial 11 (NO gap at 11!)
    const afterFail = await p3.docSequence.createRecordWithTransaction(
      prefix,
      { retryOk: true },
      (tx, payload) => {
        const txW = tx as { set: (ref: unknown, data: Record<string, unknown>) => void };
        txW.set(mockDb.db.collection(`test_${prefix}`).doc(payload.referenceNo), {
          referenceNo: payload.referenceNo,
        });
        return payload.referenceNo;
      },
      { idempotencyKey: `fail-${prefix}`, actorUserId: 'ADMIN1' }
    );
    assert.equal(afterFail.ref.referenceNo, `MC-${prefix}-000000011`);
    assert.equal(mockDb.getDoc(REF_COUNTERS_COLLECTION, prefix)?.lastSerial, '11');

    // 3. Repeated idempotency key returns identical ref without incrementing counter or re-writing
    const replay = await p3.docSequence.createRecordWithTransaction(
      prefix,
      { retryOk: true },
      () => {
        throw new Error('persistInTx MUST NOT run on idempotent replay');
      },
      { idempotencyKey: `fail-${prefix}`, actorUserId: 'ADMIN1', onReplay: (_tx, r) => r.referenceNo }
    );
    assert.equal(replay.ref.idempotentReplay, true);
    assert.equal(replay.ref.referenceNo, `MC-${prefix}-000000011`);
    assert.equal(mockDb.getDoc(REF_COUNTERS_COLLECTION, prefix)?.lastSerial, '11');
  }
});

test('Step 5 — live HTTP RC, RF, CR save atomically in Firestore tx, prevent double-add on retry, and preserve old CSCRCP- lookup', async () => {
  await withServer({}, async ({ baseUrl, authHeaders, erpStore, cscStore, mockDb }) => {
    const cust = erpStore.customers[0];

    // Seed an old CSCRCP- receipt on an existing CSC order to prove old-number reprint still works
    const legacySvc = cscStore.services.find((s) => s.active);
    assert.ok(legacySvc, 'Fixture CSC service required');
    legacySvc.rateConfigured = true;
    legacySvc.serviceCharge = 50;
    legacySvc.govtFee = 20;
    legacySvc.totalAmount = 70;
    legacySvc.unitType = 'Per Application';
    const legacyOrder = cscStore.createCscOrder(
      {
        customerId: cust.customerId,
        customerName: cust.fullName,
        mobile: cust.mobile,
        items: [{ serviceId: legacySvc.id, quantity: 1 }],
        advancePayment: 10,
        initialReceiptNumber: 'CSCRCP-2026-99001',
      },
      { userId: 'ADMIN', fullName: 'Admin' }
    );
    assert.equal(legacyOrder.payments[0].receiptNumber, 'CSCRCP-2026-99001');
    const legacyPayload = cscStore.getReceiptPayload('CSCRCP-2026-99001');
    assert.equal(legacyPayload.receipt.receiptNumber, 'CSCRCP-2026-99001');

    // 1. RC — POST /api/erp/payments creates MC-RC-... atomically with payments/{txnId}; replay does NOT double-add payment
    const dueApp = erpStore.applications.find(
      (a) =>
        (a.serviceSnapshot?.customerChargeSnapshot ?? 0) >= 50 &&
        !erpStore.payments.some((p) => p.applicationNo === a.applicationNo && !p.isVoided)
    );
    assert.ok(dueApp, 'Due fixture application required');
    const paidBefore = erpStore.payments.filter((p) => p.applicationNo === dueApp.applicationNo).length;
    const rcKey = 'step5-http-rc-1';
    const rcBody = {
      applicationNo: dueApp.applicationNo,
      amount: 20,
      paymentMethod: 'Cash',
      notes: 'Step 5 RC test',
    };
    const rcRes1 = await fetch(`${baseUrl}/api/erp/payments`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': rcKey },
      body: JSON.stringify(rcBody),
    });
    const rcJson1 = (await rcRes1.json()) as { data: { transactionId: string; receiptNo: string } };
    assert.equal(rcRes1.status, 201, JSON.stringify(rcJson1));
    assert.match(rcJson1.data.receiptNo, /^MC-RC-\d{9}$/);
    // Saved in SAME mock Firestore tx under payments/{txnId}
    assert.equal(mockDb.getDoc('payments', rcJson1.data.transactionId)?.receiptNo, rcJson1.data.receiptNo);

    const rcRes2 = await fetch(`${baseUrl}/api/erp/payments`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': rcKey },
      body: JSON.stringify(rcBody),
    });
    const rcJson2 = (await rcRes2.json()) as { data: { receiptNo: string } };
    assert.equal(rcRes2.status, 200);
    assert.equal(rcJson2.data.receiptNo, rcJson1.data.receiptNo);
    assert.equal(
      erpStore.payments.filter((p) => p.applicationNo === dueApp.applicationNo).length,
      paidBefore + 1
    );

    // 2. RF — POST /api/erp/refunds creates MC-RF-... atomically with refunds/{refundId} & no Date.now() transactionRef
    const rfKey = 'step5-http-rf-1';
    const rfBody = {
      applicationNo: dueApp.applicationNo,
      originalTransactionId: rcJson1.data.transactionId,
      refundType: 'Partial',
      refundAmount: 10,
      refundMethod: 'Cash',
      refundReason: 'Step 5 RF test',
    };
    const rfRes1 = await fetch(`${baseUrl}/api/erp/refunds`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': rfKey },
      body: JSON.stringify(rfBody),
    });
    const rfJson1 = (await rfRes1.json()) as { data: { refundId: string; transactionRef: string } };
    assert.equal(rfRes1.status, 201, JSON.stringify(rfJson1));
    assert.match(rfJson1.data.refundId, /^MC-RF-\d{9}$/);
    assert.equal(rfJson1.data.transactionRef, rfJson1.data.refundId);
    assert.equal(mockDb.getDoc('refunds', rfJson1.data.refundId)?.refundId, rfJson1.data.refundId);

    const rfRes2 = await fetch(`${baseUrl}/api/erp/refunds`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': rfKey },
      body: JSON.stringify(rfBody),
    });
    const rfJson2 = (await rfRes2.json()) as { data: { refundId: string } };
    assert.equal(rfRes2.status, 200);
    assert.equal(rfJson2.data.refundId, rfJson1.data.refundId);
    assert.equal(erpStore.refunds.filter((r) => r.refundId === rfJson1.data.refundId).length, 1);

    // 3. RC — WBSEDCL payment creates MC-RC-... atomically with wbsedclTransactions & payments
    const wbsRes = await fetch(`${baseUrl}/api/wbsedcl/pay`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: cust.customerId,
        consumerId: '123456789',
        installmentId: 'INST-STEP5-1',
        billAmount: 500,
        paymentMethod: 'Cash',
        idempotencyKey: 'step5-wbs-rc-1',
      }),
    });
    const wbsJson = (await wbsRes.json()) as { data: { transactionId: string; receiptNo: string } };
    assert.equal(wbsRes.status, 201, JSON.stringify(wbsJson));
    assert.match(wbsJson.data.receiptNo, /^MC-RC-\d{9}$/);
    assert.equal(mockDb.getDoc('wbsedclTransactions', wbsJson.data.transactionId)?.receiptNo, wbsJson.data.receiptNo);
    assert.equal(mockDb.getDoc('payments', wbsJson.data.transactionId)?.receiptNo, wbsJson.data.receiptNo);

    // 4. CR — CSC Order advance + due payment create MC-CR-... atomically with csc_receipts & cscOrders
    const coRes = await fetch(`${baseUrl}/api/csc/orders`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'step5-csc-co-1' },
      body: JSON.stringify({
        customerId: cust.customerId,
        customerName: cust.fullName,
        mobile: cust.mobile,
        items: [{ serviceId: legacySvc.id, quantity: 1 }],
        advancePayment: 10,
        paymentMethod: 'Cash',
      }),
    });
    const coJson = (await coRes.json()) as {
      data: { orderId: string; totalAmount: number; totalPaid: number; payments: Array<{ receiptNumber: string }> };
    };
    assert.equal(coRes.status, 201, JSON.stringify(coJson));
    const advCrNo = coJson.data.payments[0]?.receiptNumber;
    assert.match(advCrNo, /^MC-CR-\d{9}$/);
    assert.equal(mockDb.getDoc('csc_receipts', advCrNo)?.receiptNumber, advCrNo);
    assert.equal(cscStore.getReceiptPayload(advCrNo).receipt.receiptNumber, advCrNo);

    const coPayKey = 'step5-csc-cr-pay-1';
    const coPayRes1 = await fetch(
      `${baseUrl}/api/csc/orders/${encodeURIComponent(coJson.data.orderId)}/payments`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Idempotency-Key': coPayKey },
        body: JSON.stringify({ amount: 5, paymentMethod: 'Cash' }),
      }
    );
    const coPayJson1 = (await coPayRes1.json()) as {
      data: { order: { totalPaid: number }; receipt: { receiptNumber: string } };
    };
    assert.equal(coPayRes1.status, 201, JSON.stringify(coPayJson1));
    assert.match(coPayJson1.data.receipt.receiptNumber, /^MC-CR-\d{9}$/);
    const paidAfter1 = coPayJson1.data.order.totalPaid;

    const coPayRes2 = await fetch(
      `${baseUrl}/api/csc/orders/${encodeURIComponent(coJson.data.orderId)}/payments`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Idempotency-Key': coPayKey },
        body: JSON.stringify({ amount: 5, paymentMethod: 'Cash' }),
      }
    );
    const coPayJson2 = (await coPayRes2.json()) as {
      data: { order: { totalPaid: number }; receipt: { receiptNumber: string } };
    };
    assert.equal(coPayRes2.status, 200);
    assert.equal(coPayJson2.data.receipt.receiptNumber, coPayJson1.data.receipt.receiptNumber);
    assert.equal(coPayJson2.data.order.totalPaid, paidAfter1);

    // 5. CR — PVC Order advance + due payment create MC-CR-... atomically
    const cardType = cscStore.pvcCardTypes.find((t) => t.active);
    assert.ok(cardType, 'Fixture PVC card type required');
    const poRes = await fetch(`${baseUrl}/api/csc/pvc/orders`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'step5-pvc-po-1' },
      body: JSON.stringify({
        orderMode: 'INDIVIDUAL',
        customerId: dueApp.customerId,
        parentApplicationNo: dueApp.applicationNo,
        customerName: dueApp.customerName,
        mobile: cust.mobile,
        items: [{ cardTypeId: cardType.id, quantity: 2 }],
        advancePayment: 10,
        paymentMethod: 'Cash',
      }),
    });
    const poJson = (await poRes.json()) as {
      data: { orderId: string; payments: Array<{ receiptNumber: string }> };
    };
    assert.equal(poRes.status, 201, JSON.stringify(poJson));
    assert.match(poJson.data.payments[0]?.receiptNumber, /^MC-CR-\d{9}$/);
    assert.equal(mockDb.getDoc('csc_receipts', poJson.data.payments[0].receiptNumber)?.orderId, poJson.data.orderId);
  });
});

test('Step 5 — fail closed (503, zero saved records) for RC, RF, CR when Firestore transaction store is unavailable', async () => {
  await withServer({ failRefDb: true }, async ({ baseUrl, authHeaders, erpStore, cscStore }) => {
    const dueApp = erpStore.applications.find(
      (a) =>
        (a.serviceSnapshot?.customerChargeSnapshot ?? 0) >= 50 &&
        !erpStore.payments.some((p) => p.applicationNo === a.applicationNo && !p.isVoided)
    );
    assert.ok(dueApp);
    const confirmedPay = erpStore.payments.find(
      (p) => p.verificationStatus === 'Confirmed' && !p.isVoided && p.amount >= 20 && p.applicationNo === dueApp.applicationNo
    ) || erpStore.payments.find((p) => p.verificationStatus === 'Confirmed' && !p.isVoided && p.amount >= 20 && erpStore.applications.some((a) => a.applicationNo === p.applicationNo));
    assert.ok(confirmedPay);
    const paymentsBefore = erpStore.payments.length;
    const refundsBefore = erpStore.refunds.length;
    const wbsBefore = erpStore.wbsedclTransactions.length;
    const cscOrdersBefore = cscStore.orders.length;

    // RC fail-closed (ERP payment)
    const rcRes = await fetch(`${baseUrl}/api/erp/payments`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ applicationNo: dueApp.applicationNo, amount: 10, paymentMethod: 'Cash' }),
    });
    assert.equal(rcRes.status, 503);
    assert.equal(erpStore.payments.length, paymentsBefore);

    // RC fail-closed (WBSEDCL)
    const wbsRes = await fetch(`${baseUrl}/api/wbsedcl/pay`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: erpStore.customers[0].customerId,
        consumerId: '123456789',
        installmentId: 'INST-FAIL-5',
        billAmount: 200,
        paymentMethod: 'Cash',
      }),
    });
    assert.equal(wbsRes.status, 503);
    assert.equal(erpStore.wbsedclTransactions.length, wbsBefore);
    assert.equal(erpStore.payments.length, paymentsBefore);

    // RF fail-closed
    const rfRes = await fetch(`${baseUrl}/api/erp/refunds`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        applicationNo: confirmedPay.applicationNo,
        originalTransactionId: confirmedPay.transactionId,
        refundType: 'Partial',
        refundAmount: 5,
        refundMethod: 'Cash',
        refundReason: 'Fail closed test',
      }),
    });
    assert.equal(rfRes.status, 503);
    assert.equal(erpStore.refunds.length, refundsBefore);

    // CR fail-closed (CSC Order payment on existing order)
    const legacySvc = cscStore.services.find((s) => s.active)!;
    legacySvc.rateConfigured = true;
    legacySvc.serviceCharge = 50;
    legacySvc.govtFee = 20;
    legacySvc.totalAmount = 70;
    legacySvc.unitType = 'Per Application';
    const seededOrd = cscStore.createCscOrder(
      {
        customerId: erpStore.customers[0].customerId,
        customerName: erpStore.customers[0].fullName,
        mobile: erpStore.customers[0].mobile,
        items: [{ serviceId: legacySvc.id, quantity: 1 }],
        advancePayment: 0,
      },
      { userId: 'ADMIN', fullName: 'Admin' }
    );
    const crRes = await fetch(
      `${baseUrl}/api/csc/orders/${encodeURIComponent(seededOrd.orderId)}/payments`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ amount: 5, paymentMethod: 'Cash' }),
      }
    );
    assert.equal(crRes.status, 503);
    assert.equal(seededOrd.payments.length, 0);
    assert.equal(cscStore.orders.length, cscOrdersBefore + 1);
  });
});
