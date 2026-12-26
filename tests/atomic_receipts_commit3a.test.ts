/**
 * Commit 3a Verification Suite — Atomic Receipts, Live Partial Writes, Idempotency & Advance Credit
 *
 * NOTE: Runs against a strict in-process transactional Firestore double (enforcing
 * read-before-write, optimistic concurrency retries, and atomic all-or-nothing commits)
 * because `java` / Firestore Emulator is not available in this sandbox.
 *
 * Covers:
 * 1. Double-click payment (same idempotency key): 1 receipt, 1 balance deduction, 1 SMS outbox doc.
 * 2. Failure and retry: transaction throws mid-flight -> zero receipt, zero voucher, zero PVC mirror,
 *    zero follow-up, zero SMS outbox doc; retry succeeds cleanly once.
 * 3. Partial payment: due = max(0, total - paid - discount), discount NOT double-subtracted,
 *    status = Partially Paid, live balance exact.
 * 4. Full payment: due = 0, status = Fully Paid, promisedPaymentDate/nextFollowUpDate cleared,
 *    and follow-up/reminder updates commit in the same atomic transaction.
 * 5. Two users paying at once:
 *    - Stale expectedRev -> 409 REVISION_CONFLICT
 *    - Concurrent payments exceeding LIVE balance (even without expectedRev) -> 422 OVERPAYMENT_REJECTED
 *    - Final balance exact with zero overpayment.
 * 6. Flagged routes partial-write preservation:
 *    - Recovery promise/follow-up metadata patch never overwrites live paidAmount/dueAmount/paymentStatus.
 *    - Mirrored PVC payment patch never overwrites live deliveryStatus or concurrent payments.
 *    - Payment removal (VOID/Rejected) removes only matching receiptNumber and preserves deliveryStatus.
 * 7. Advance / General Credit:
 *    - Recording ADVANCE_CREDIT increments customer's separate advanceCreditBalance and does NOT reduce app DUE.
 *    - Applying ADVANCE_APPLIED atomically deducts advanceCreditBalance and reduces app DUE.
 *    - Over-applying beyond live advanceCreditBalance throws 422 INSUFFICIENT_ADVANCE_CREDIT.
 * 8. Static audit check: no premature txWriter.set(payments/...) writes remain in erpRoutes.ts
 *    or paymentRecoveryRoutes.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  buildApplicationPaymentPatchFromLive,
  buildApplicationRecoveryMetaPatch,
  buildCustomerAdvanceCreditPatch,
  buildMirroredPvcPaymentPatch,
  commitRecordRevisionsAtomic,
  evaluateLiveApplicationPaymentCheck,
} from '../server/firestoreRepo.js';
import { FirestorePersistenceError } from '../server/firebaseAdminDb.js';
import { computeApplicationPaymentState } from '../shared/paymentLedger.js';
import { SMS_OUTBOX_COLLECTION } from '../server/smsOutbox.js';

type DocMap = Map<string, { data: Record<string, unknown>; version: number }>;

function createFakeFirestore(opts?: { failOnCommitCount?: number }) {
  const store: DocMap = new Map();
  let remainingFailures = opts?.failOnCommitCount ?? 0;
  const keyOf = (col: string, id: string) => `${col}/${id}`;
  const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
  const makeSnap = (col: string, id: string, entry?: { data: Record<string, unknown>; version: number }) => ({
    id,
    exists: Boolean(entry),
    data: () => (entry ? clone(entry.data) : undefined),
  });
  const makeDocRef = (col: string, id: string) => ({ id, path: keyOf(col, id), collection: col });

  const db = {
    collection: (col: string) => ({ doc: (id: string) => makeDocRef(col, id) }),
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const readVersions = new Map<string, number>();
        const stagedWrites = new Map<string, { data: Record<string, unknown>; merge: boolean }>();
        let wroteAny = false;
        const tx = {
          async get(ref: { collection: string; id: string }) {
            if (wroteAny) throw new Error('Read after write inside transaction');
            const k = keyOf(ref.collection, ref.id);
            const cur = store.get(k);
            if (!readVersions.has(k)) readVersions.set(k, cur?.version ?? 0);
            return makeSnap(ref.collection, ref.id, cur);
          },
          set(ref: { collection: string; id: string }, data: Record<string, unknown>, setOpts?: { merge?: boolean }) {
            wroteAny = true;
            stagedWrites.set(keyOf(ref.collection, ref.id), { data: clone(data), merge: Boolean(setOpts?.merge) });
          },
        };
        const result = await fn(tx);
        if (remainingFailures > 0) {
          remainingFailures -= 1;
          throw new Error('Simulated Firestore transient commit failure');
        }
        let conflicted = false;
        for (const [k, ver] of readVersions.entries()) {
          if ((store.get(k)?.version ?? 0) !== ver) {
            conflicted = true;
            break;
          }
        }
        if (conflicted) {
          await new Promise((r) => setTimeout(r, 2));
          continue;
        }
        for (const [k, w] of stagedWrites.entries()) {
          const prev = store.get(k);
          store.set(k, {
            data: w.merge && prev ? { ...clone(prev.data), ...clone(w.data) } : clone(w.data),
            version: (prev?.version ?? 0) + 1,
          });
        }
        return result;
      }
      throw new Error('Transaction aborted after max retries');
    },
  };

  return {
    db: db as unknown as Firestore,
    store,
    seed: (col: string, id: string, data: Record<string, unknown>) =>
      store.set(keyOf(col, id), { data: clone(data), version: 1 }),
    getDoc: (col: string, id: string) => {
      const e = store.get(keyOf(col, id));
      return e ? clone(e.data) : undefined;
    },
    listCol: (col: string) =>
      Array.from(store.entries())
        .filter(([k]) => k.startsWith(`${col}/`))
        .map(([k, v]) => ({ id: k.slice(col.length + 1), data: clone(v.data) })),
  };
}

function makeReq(body: Record<string, unknown> = {}, headers: Record<string, string> = {}): Request {
  return { body, headers, app: { locals: {} } } as unknown as Request;
}

const APP_ID = 'MCA-2026-27-000301';
const CUST_ID = 'MCC-2026-27-000010';
const PVC_ID = 'PVC-2026-27-000009';

async function runAtomicPayment(params: {
  fake: ReturnType<typeof createFakeFirestore>;
  txId: string;
  receiptNo: string;
  amount: number;
  idemKey?: string;
  expectedRev?: number;
  includeExtras?: boolean;
}) {
  const { fake, txId, receiptNo, amount, idemKey, expectedRev, includeExtras = false } = params;
  const appRecord: Record<string, unknown> = {
    applicationNo: APP_ID,
    _rev: expectedRev,
    status: 'Processing',
  };
  return commitRecordRevisionsAtomic({
    req: makeReq(expectedRev !== undefined ? { expectedRev } : {}),
    actorUserId: 'staff-1',
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'applications',
        docId: APP_ID,
        record: appRecord,
        expectedRev,
        preWriteCheck: (liveData) =>
          evaluateLiveApplicationPaymentCheck({
            liveData,
            amount,
            applicationNo: APP_ID,
          }),
        buildWritePayload: ({ liveData, now }) =>
          buildApplicationPaymentPatchFromLive({
            liveData,
            paymentAmount: amount,
            verificationStatus: 'Confirmed',
            now,
          }),
      },
      {
        collection: 'payments',
        docId: txId,
        record: {
          transactionId: txId,
          receiptNo,
          applicationNo: APP_ID,
          customerId: CUST_ID,
          amount,
          verificationStatus: 'Confirmed',
          paymentPurpose: 'APPLICATION',
          ...(idemKey ? { idempotencyKey: idemKey } : {}),
        },
        requireExpectedIfExisting: false,
        uniqueRefs: [
          { namespace: 'receipt_no', key: receiptNo, message: 'Duplicate receipt' },
          ...(idemKey
            ? [{ namespace: 'payment_idem_key', key: idemKey, message: 'Duplicate payment idempotency key' }]
            : []),
        ],
      },
      ...(includeExtras
        ? [
            {
              collection: 'vouchers' as const,
              docId: `VCH-${receiptNo}`,
              record: { voucherNo: `VCH-${receiptNo}`, amount },
              requireExpectedIfExisting: false,
            },
            {
              collection: 'pvcOrders' as const,
              docId: PVC_ID,
              record: { orderId: PVC_ID, totalAmount: 900, payments: [] },
              requireExpectedIfExisting: false,
              buildWritePayload: ({ liveData, exists, now }: {
                liveData: Record<string, unknown> | undefined;
                exists: boolean;
                nextRev: number;
                now: string;
              }) =>
                buildMirroredPvcPaymentPatch({
                  liveData,
                  exists,
                  action: 'upsert',
                  receiptNumber: receiptNo,
                  paymentEntry: { receiptNumber: receiptNo, amount },
                  fallbackOrder: { orderId: PVC_ID, totalAmount: 900, payments: [] },
                  now,
                }),
            },
            {
              collection: 'masterSettings' as const,
              docId: 'recoveryFollowUp:PFU-1',
              record: { followUpId: 'PFU-1', applicationNo: APP_ID, remainingDue: 0, status: 'Payment Received' },
              requireExpectedIfExisting: false,
            },
          ]
        : []),
    ],
    outboxBuilder: ({ committedRevs }) => [
      {
        outboxId: `PAYMENT:${receiptNo}:RECEIVED`,
        mobile: '9876543210',
        purpose: 'PAYMENT_RECEIVED',
        variables: [String(amount), receiptNo, APP_ID],
        fallbackText: `Payment Rs.${amount} received (${receiptNo})`,
        sourceType: 'APPLICATION_PAYMENT',
        sourceId: APP_ID,
        revision: committedRevs[0] || 1,
        customerId: CUST_ID,
      },
    ],
  });
}

test('C3a-1. Double-click payment with same idempotency key creates 1 receipt, 1 deduction, 1 SMS outbox', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    _rev: 1,
    status: 'Processing',
    grossBillAmount: 1000,
    discountAmount: 100,
    netPayable: 900,
    paidAmount: 0,
    dueAmount: 900,
    paymentStatus: 'Unpaid',
  });

  await runAtomicPayment({
    fake,
    txId: 'TXN-DBL-1',
    receiptNo: 'MCR-DBL-1',
    amount: 400,
    idemKey: 'idem-double-click-001',
  });

  // Simulated double-click attempting a second receipt with the exact same idempotency key
  await assert.rejects(
    () =>
      runAtomicPayment({
        fake,
        txId: 'TXN-DBL-2',
        receiptNo: 'MCR-DBL-2',
        amount: 400,
        idemKey: 'idem-double-click-001',
      }),
    (err: unknown) =>
      err instanceof FirestorePersistenceError &&
      err.statusCode === 409 &&
      err.code === 'DUPLICATE_FINANCIAL_REFERENCE'
  );

  assert.equal(fake.listCol('payments').length, 1);
  assert.equal(fake.listCol(SMS_OUTBOX_COLLECTION).length, 1);
  const app = fake.getDoc('applications', APP_ID)!;
  assert.equal(app.paidAmount, 400);
  assert.equal(app.dueAmount, 500);
  assert.equal(app.paymentStatus, 'Partially Paid');
});

test('C3a-2. Failure mid-transaction leaves zero receipt/voucher/PVC/follow-up/outbox; retry commits once', async () => {
  const fake = createFakeFirestore({ failOnCommitCount: 1 });
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    _rev: 1,
    status: 'Processing',
    grossBillAmount: 1000,
    discountAmount: 100,
    netPayable: 900,
    paidAmount: 0,
    dueAmount: 900,
    paymentStatus: 'Unpaid',
  });
  fake.seed('pvcOrders', PVC_ID, {
    orderId: PVC_ID,
    totalAmount: 900,
    totalPaid: 0,
    balanceDue: 900,
    paymentStatus: 'Unpaid',
    deliveryStatus: 'Printed',
    payments: [],
    _rev: 1,
  });

  await assert.rejects(
    () =>
      runAtomicPayment({
        fake,
        txId: 'TXN-FAIL-1',
        receiptNo: 'MCR-FAIL-1',
        amount: 900,
        idemKey: 'idem-retry-001',
        includeExtras: true,
      }),
    /Simulated Firestore transient commit failure/
  );

  // Zero debris left behind
  assert.equal(fake.listCol('payments').length, 0);
  assert.equal(fake.listCol('vouchers').length, 0);
  assert.equal(fake.listCol('masterSettings').length, 0);
  assert.equal(fake.listCol(SMS_OUTBOX_COLLECTION).length, 0);
  assert.equal(fake.getDoc('applications', APP_ID)!.paidAmount, 0);
  assert.equal(fake.getDoc('applications', APP_ID)!.dueAmount, 900);
  assert.equal(fake.getDoc('pvcOrders', PVC_ID)!.totalPaid, 0);
  assert.equal(fake.getDoc('pvcOrders', PVC_ID)!.deliveryStatus, 'Printed');

  // Retry succeeds cleanly once
  await runAtomicPayment({
    fake,
    txId: 'TXN-FAIL-1',
    receiptNo: 'MCR-FAIL-1',
    amount: 900,
    idemKey: 'idem-retry-001',
    includeExtras: true,
  });

  assert.equal(fake.listCol('payments').length, 1);
  assert.equal(fake.listCol('vouchers').length, 1);
  assert.equal(fake.listCol('masterSettings').length, 1);
  assert.equal(fake.listCol(SMS_OUTBOX_COLLECTION).length, 1);
  assert.equal(fake.getDoc('applications', APP_ID)!.dueAmount, 0);
  assert.equal(fake.getDoc('applications', APP_ID)!.paymentStatus, 'Fully Paid');
  assert.equal(fake.getDoc('pvcOrders', PVC_ID)!.totalPaid, 900);
  assert.equal(fake.getDoc('pvcOrders', PVC_ID)!.balanceDue, 0);
  assert.equal(fake.getDoc('pvcOrders', PVC_ID)!.deliveryStatus, 'Printed');
});

test('C3a-3. Partial then full payment: discount NOT double-subtracted and promises cleared on full payment', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    _rev: 1,
    status: 'Processing',
    grossBillAmount: 1000,
    discountAmount: 150,
    paidAmount: 0,
    dueAmount: 850,
    paymentStatus: 'Unpaid',
    promisedPaymentDate: '2026-12-30',
    nextFollowUpDate: '2026-12-28',
  });

  // Partial payment ₹350 -> due = 1000 - 150 - 350 = 500
  await runAtomicPayment({
    fake,
    txId: 'TXN-P-1',
    receiptNo: 'MCR-P-1',
    amount: 350,
    idemKey: 'idem-partial-1',
    expectedRev: 1,
  });

  const afterPartial = fake.getDoc('applications', APP_ID)!;
  assert.equal(afterPartial.netPayable, 850);
  assert.equal(afterPartial.paidAmount, 350);
  assert.equal(afterPartial.dueAmount, 500);
  assert.equal(afterPartial.paymentStatus, 'Partially Paid');
  assert.equal(afterPartial.promisedPaymentDate, '2026-12-30');

  // Full settlement ₹500 -> due = 0, Fully Paid, promise cleared
  await runAtomicPayment({
    fake,
    txId: 'TXN-P-2',
    receiptNo: 'MCR-P-2',
    amount: 500,
    idemKey: 'idem-full-2',
    expectedRev: 2,
  });

  const afterFull = fake.getDoc('applications', APP_ID)!;
  assert.equal(afterFull.netPayable, 850);
  assert.equal(afterFull.paidAmount, 850);
  assert.equal(afterFull.dueAmount, 0);
  assert.equal(afterFull.paymentStatus, 'Fully Paid');
  assert.equal(afterFull.promisedPaymentDate, null);
  assert.equal(afterFull.nextFollowUpDate, null);

  // Verify shared ledger formula matches exactly (no double discount subtraction)
  const ledgerState = computeApplicationPaymentState({
    application: {
      applicationNo: APP_ID,
      grossBillAmount: 1000,
      discountAmount: 150,
    },
    payments: [
      { transactionId: 'TXN-P-1', amount: 350, verificationStatus: 'Confirmed', applicationNo: APP_ID },
      { transactionId: 'TXN-P-2', amount: 500, verificationStatus: 'Confirmed', applicationNo: APP_ID },
    ],
  });
  assert.equal(ledgerState.netPayable, 850);
  assert.equal(ledgerState.netCollected, 850);
  assert.equal(ledgerState.balanceDue, 0);
});

test('C3a-4. Two users paying at once: stale expectedRev gets 409, and live balance blocks overpayment', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    _rev: 1,
    status: 'Processing',
    grossBillAmount: 500,
    discountAmount: 0,
    netPayable: 500,
    paidAmount: 0,
    dueAmount: 500,
    paymentStatus: 'Unpaid',
  });

  // Case A: stale expectedRev
  const results = await Promise.allSettled([
    runAtomicPayment({
      fake,
      txId: 'TXN-U1',
      receiptNo: 'MCR-U1',
      amount: 300,
      idemKey: 'idem-u1',
      expectedRev: 1,
    }),
    runAtomicPayment({
      fake,
      txId: 'TXN-U2',
      receiptNo: 'MCR-U2',
      amount: 300,
      idemKey: 'idem-u2',
      expectedRev: 1,
    }),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal((rejected[0].reason as FirestorePersistenceError).statusCode, 409);
  assert.equal((rejected[0].reason as FirestorePersistenceError).code, 'REVISION_CONFLICT');

  // Case B: no expectedRev provided, but live remaining balance is only ₹200 -> paying ₹300 is rejected
  await assert.rejects(
    () =>
      runAtomicPayment({
        fake,
        txId: 'TXN-OVER',
        receiptNo: 'MCR-OVER',
        amount: 300,
        idemKey: 'idem-over',
      }),
    (err: unknown) =>
      err instanceof FirestorePersistenceError &&
      err.statusCode === 422 &&
      err.code === 'OVERPAYMENT_REJECTED'
  );

  const finalApp = fake.getDoc('applications', APP_ID)!;
  assert.equal(finalApp.paidAmount, 300);
  assert.equal(finalApp.dueAmount, 200);
  assert.equal(fake.listCol('payments').length, 1);
});

test('C3a-5. Recovery promise/meta patch preserves live money fields; PVC mirror preserves deliveryStatus', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    _rev: 3,
    status: 'Processing',
    paidAmount: 450,
    dueAmount: 50,
    paymentStatus: 'Partially Paid',
    promisedPaymentDate: '2026-12-27',
  });
  fake.seed('pvcOrders', PVC_ID, {
    orderId: PVC_ID,
    _rev: 2,
    totalAmount: 500,
    totalPaid: 200,
    balanceDue: 300,
    paymentStatus: 'Partial',
    deliveryStatus: 'Dispatched',
    payments: [{ receiptNumber: 'MCR-OLD', amount: 200 }],
  });

  // Stale caller passes outdated money values on record, but buildWritePayload writes ONLY dates.
  await commitRecordRevisionsAtomic({
    req: makeReq(),
    actorUserId: 'admin-1',
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'applications',
        docId: APP_ID,
        record: { applicationNo: APP_ID, paidAmount: 0, dueAmount: 500, paymentStatus: 'Unpaid' },
        requireExpectedIfExisting: false,
        buildWritePayload: ({ now }) =>
          buildApplicationRecoveryMetaPatch({
            promisedPaymentDate: '2026-12-31',
            nextFollowUpDate: '2026-12-29',
            now,
          }),
      },
      {
        collection: 'pvcOrders',
        docId: PVC_ID,
        record: { orderId: PVC_ID, deliveryStatus: 'Pending' },
        requireExpectedIfExisting: false,
        buildWritePayload: ({ liveData, exists, now }) =>
          buildMirroredPvcPaymentPatch({
            liveData,
            exists,
            action: 'upsert',
            receiptNumber: 'MCR-NEW',
            paymentEntry: { receiptNumber: 'MCR-NEW', amount: 300 },
            fallbackOrder: { orderId: PVC_ID, totalAmount: 500, payments: [] },
            now,
          }),
      },
    ],
  });

  const liveApp = fake.getDoc('applications', APP_ID)!;
  assert.equal(liveApp.paidAmount, 450);
  assert.equal(liveApp.dueAmount, 50);
  assert.equal(liveApp.paymentStatus, 'Partially Paid');
  assert.equal(liveApp.promisedPaymentDate, '2026-12-31');
  assert.equal(liveApp.nextFollowUpDate, '2026-12-29');

  const livePvc = fake.getDoc('pvcOrders', PVC_ID)!;
  assert.equal(livePvc.deliveryStatus, 'Dispatched');
  assert.equal(livePvc.totalPaid, 500);
  assert.equal(livePvc.balanceDue, 0);
  assert.equal(livePvc.paymentStatus, 'Paid');
  assert.equal((livePvc.payments as unknown[]).length, 2);

  // Removing MCR-NEW restores balance without touching deliveryStatus
  await commitRecordRevisionsAtomic({
    req: makeReq(),
    actorUserId: 'admin-1',
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'pvcOrders',
        docId: PVC_ID,
        record: { orderId: PVC_ID, deliveryStatus: 'Pending' },
        requireExpectedIfExisting: false,
        buildWritePayload: ({ liveData, exists, now }) =>
          buildMirroredPvcPaymentPatch({
            liveData,
            exists,
            action: 'remove',
            receiptNumber: 'MCR-NEW',
            fallbackOrder: { orderId: PVC_ID, totalAmount: 500, payments: [] },
            now,
          }),
      },
    ],
  });
  const afterVoid = fake.getDoc('pvcOrders', PVC_ID)!;
  assert.equal(afterVoid.deliveryStatus, 'Dispatched');
  assert.equal(afterVoid.totalPaid, 200);
  assert.equal(afterVoid.balanceDue, 300);
  assert.equal(afterVoid.paymentStatus, 'Partial');
});

test('C3a-6. Advance / General Credit stays separate from DUE until explicitly applied atomically', async () => {
  const fake = createFakeFirestore();
  fake.seed('customers', CUST_ID, {
    customerId: CUST_ID,
    fullName: 'Test Customer',
    advanceCreditBalance: 0,
    photoUrl: 'data:image/jpeg;base64,LEGACYPHOTO',
    _rev: 1,
  });
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    customerId: CUST_ID,
    status: 'Processing',
    grossBillAmount: 600,
    discountAmount: 0,
    netPayable: 600,
    paidAmount: 0,
    dueAmount: 600,
    paymentStatus: 'Unpaid',
    _rev: 1,
  });

  // Record unlinked ADVANCE_CREDIT of ₹400
  await commitRecordRevisionsAtomic({
    req: makeReq(),
    actorUserId: 'staff-1',
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'customers',
        docId: CUST_ID,
        record: { customerId: CUST_ID },
        requireExpectedIfExisting: false,
        buildWritePayload: ({ liveData, now }) =>
          buildCustomerAdvanceCreditPatch({ liveData, deltaAmount: 400, now }).patch,
      },
      {
        collection: 'payments',
        docId: 'TXN-ADV-1',
        record: {
          transactionId: 'TXN-ADV-1',
          receiptNo: 'MCR-ADV-1',
          applicationNo: '',
          customerId: CUST_ID,
          amount: 400,
          entryKind: 'ADVANCE_CREDIT',
          paymentPurpose: 'ADVANCE_CREDIT',
          verificationStatus: 'Confirmed',
        },
        requireExpectedIfExisting: false,
      },
    ],
  });

  // Customer has ₹400 credit, legacy photo untouched, app DUE still ₹600!
  assert.equal(fake.getDoc('customers', CUST_ID)!.advanceCreditBalance, 400);
  assert.equal(fake.getDoc('customers', CUST_ID)!.photoUrl, 'data:image/jpeg;base64,LEGACYPHOTO');
  assert.equal(fake.getDoc('applications', APP_ID)!.dueAmount, 600);

  // Even if an ADVANCE_CREDIT entry accidentally carried an applicationNo, shared ledger ignores it
  const unappliedCheck = computeApplicationPaymentState({
    application: { applicationNo: APP_ID, grossBillAmount: 600, discountAmount: 0 },
    payments: [
      {
        transactionId: 'TXN-ADV-1',
        applicationNo: APP_ID,
        amount: 400,
        entryKind: 'ADVANCE_CREDIT',
        verificationStatus: 'Confirmed',
      },
    ],
  });
  assert.equal(unappliedCheck.balanceDue, 600);

  // Applying ₹500 (> ₹400 available) rejects cleanly with zero side effects
  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: makeReq(),
        actorUserId: 'staff-1',
        firestoreOverride: fake.db,
        entries: [
          {
            collection: 'customers',
            docId: CUST_ID,
            record: { customerId: CUST_ID },
            requireExpectedIfExisting: false,
            buildWritePayload: ({ liveData, now }) =>
              buildCustomerAdvanceCreditPatch({ liveData, deltaAmount: -500, now }).patch,
          },
          {
            collection: 'applications',
            docId: APP_ID,
            record: { applicationNo: APP_ID },
            buildWritePayload: ({ liveData, now }) =>
              buildApplicationPaymentPatchFromLive({
                liveData,
                paymentAmount: 500,
                verificationStatus: 'Confirmed',
                now,
              }),
          },
        ],
      }),
    (err: unknown) =>
      err instanceof FirestorePersistenceError &&
      err.statusCode === 422 &&
      err.code === 'INSUFFICIENT_ADVANCE_CREDIT'
  );
  assert.equal(fake.getDoc('customers', CUST_ID)!.advanceCreditBalance, 400);
  assert.equal(fake.getDoc('applications', APP_ID)!.dueAmount, 600);

  // Applying ₹250 reduces credit to ₹150 and app DUE to ₹350 atomically
  await commitRecordRevisionsAtomic({
    req: makeReq(),
    actorUserId: 'staff-1',
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'customers',
        docId: CUST_ID,
        record: { customerId: CUST_ID },
        requireExpectedIfExisting: false,
        buildWritePayload: ({ liveData, now }) =>
          buildCustomerAdvanceCreditPatch({ liveData, deltaAmount: -250, now }).patch,
      },
      {
        collection: 'applications',
        docId: APP_ID,
        record: { applicationNo: APP_ID },
        preWriteCheck: (liveData) =>
          evaluateLiveApplicationPaymentCheck({ liveData, amount: 250, applicationNo: APP_ID }),
        buildWritePayload: ({ liveData, now }) =>
          buildApplicationPaymentPatchFromLive({
            liveData,
            paymentAmount: 250,
            verificationStatus: 'Confirmed',
            now,
          }),
      },
      {
        collection: 'payments',
        docId: 'TXN-APP-CREDIT-1',
        record: {
          transactionId: 'TXN-APP-CREDIT-1',
          receiptNo: 'MCR-APP-CREDIT-1',
          applicationNo: APP_ID,
          customerId: CUST_ID,
          amount: 250,
          entryKind: 'ADVANCE_APPLIED',
          paymentPurpose: 'ADVANCE_APPLIED',
          creditSource: 'ADVANCE_BALANCE',
          verificationStatus: 'Confirmed',
        },
        requireExpectedIfExisting: false,
      },
    ],
  });
  assert.equal(fake.getDoc('customers', CUST_ID)!.advanceCreditBalance, 150);
  assert.equal(fake.getDoc('applications', APP_ID)!.paidAmount, 250);
  assert.equal(fake.getDoc('applications', APP_ID)!.dueAmount, 350);
  assert.equal(fake.getDoc('applications', APP_ID)!.paymentStatus, 'Partially Paid');
});

test('C3a-7. Static guard: zero premature txWriter.set writes to payments collection in erpRoutes / paymentRecoveryRoutes', () => {
  const erpSrc = fs.readFileSync(path.join(process.cwd(), 'server/erpRoutes.ts'), 'utf8');
  const recSrc = fs.readFileSync(path.join(process.cwd(), 'server/paymentRecoveryRoutes.ts'), 'utf8');
  const pattern = /txWriter\.set\([^)]*collection\(['"]payments['"]\)/;
  assert.equal(pattern.test(erpSrc), false, 'Found premature txWriter.set on payments in server/erpRoutes.ts');
  assert.equal(pattern.test(recSrc), false, 'Found premature txWriter.set on payments in server/paymentRecoveryRoutes.ts');
  assert.match(erpSrc, /\/api\/erp\/payments\/advance/);
  assert.match(erpSrc, /\/api\/erp\/payments\/apply-credit/);
});
