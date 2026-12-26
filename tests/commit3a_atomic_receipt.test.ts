import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  buildApplicationPaymentPatchFromLive,
  buildApplicationStatusWritePatch,
  commitRecordRevisionsAtomic,
  evaluateLiveApplicationPaymentCheck,
} from '../server/firestoreRepo.js';
import { UniversalReferenceEngine } from '../server/referenceEngine.js';
import {
  REF_COUNTERS_COLLECTION,
  REF_IDEMPOTENCY_COLLECTION,
  buildRefIdempotencyDocId,
  createFirestoreReferenceAdapter,
} from '../server/referenceFirestoreAdapter.js';
import {
  reconcilePaymentReceiptsSnapshot,
  serializeAuditRowsToCsv,
} from '../scripts/audit-payment-receipts-readonly.js';

function createMergeAwareMockFirestore() {
  const store = new Map<string, { version: number; data: Record<string, unknown> }>();
  let txAttempts = 0;

  const keyOf = (col: string, id: string) => `${col}/${id}`;
  const refOf = (col: string, id: string) => ({ col, id, path: keyOf(col, id) });

  const db = {
    collection(col: string) {
      return {
        doc(id: string) {
          return refOf(col, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      txAttempts += 1;
      const writes: Array<{ path: string; data: Record<string, unknown>; merge: boolean }> = [];
      let wrote = false;

      const tx = {
        async get(ref: { col: string; id: string; path: string }) {
          if (wrote) {
            throw new Error(
              'Firestore transactions require all reads to be executed before all writes.'
            );
          }
          const cur = store.get(ref.path);
          return {
            id: ref.id,
            exists: Boolean(cur),
            data: () => (cur ? structuredClone(cur.data) : undefined),
          };
        },
        set(
          ref: { col: string; id: string; path: string },
          data: Record<string, unknown>,
          opts?: { merge?: boolean }
        ) {
          wrote = true;
          writes.push({ path: ref.path, data: structuredClone(data), merge: Boolean(opts?.merge) });
        },
      };

      const result = await fn(tx);
      for (const w of writes) {
        const prev = store.get(w.path);
        const nextData = w.merge && prev ? { ...prev.data, ...w.data } : w.data;
        store.set(w.path, { version: (prev?.version ?? 0) + 1, data: nextData });
      }
      return result;
    },
  };

  return {
    db: db as unknown as Firestore,
    getDoc: (col: string, id: string) => store.get(keyOf(col, id))?.data,
    setDoc: (col: string, id: string, data: Record<string, unknown>) => {
      const p = keyOf(col, id);
      const prev = store.get(p);
      store.set(p, { version: (prev?.version ?? 0) + 1, data: structuredClone(data) });
    },
    getCollectionDocs: (col: string) => {
      const prefix = `${col}/`;
      const out: Array<{ id: string; data: Record<string, unknown> }> = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix)) {
          out.push({ id: k.slice(prefix.length), data: structuredClone(v.data) });
        }
      }
      return out;
    },
    getTxAttempts: () => txAttempts,
  };
}

function makeFakeReq(body: Record<string, unknown> = {}): Request {
  return { body, headers: {} } as unknown as Request;
}

test('Commit 3a: RC counter, idempotency key, payment, uniqueRef, and application update commit atomically in ONE transaction', async () => {
  const mock = createMergeAwareMockFirestore();
  const engine = new UniversalReferenceEngine();
  engine.setFirestoreAdapter(createFirestoreReferenceAdapter(() => mock.db));

  mock.setDoc('applications', 'MCA-2026-27-000054', {
    applicationNo: 'MCA-2026-27-000054',
    status: 'Submitted',
    grossBillAmount: 500,
    discountAmount: 0,
    netPayable: 500,
    paidAmount: 0,
    dueAmount: 500,
    paymentStatus: 'Unpaid',
    _rev: 1,
  });

  const appMem: Record<string, unknown> = {
    applicationNo: 'MCA-2026-27-000054',
    status: 'Submitted',
    _rev: 1,
  };
  const payMem: Record<string, unknown> = {
    transactionId: 'MC-TX-000000001',
    receiptNo: '__PENDING_RC__',
    applicationNo: 'MCA-2026-27-000054',
    amount: 500,
    verificationStatus: 'Confirmed',
  };

  const res = await commitRecordRevisionsAtomic({
    req: makeFakeReq(),
    actorUserId: 'ADMIN-1',
    firestoreOverride: mock.db,
    universalRefReservations: [
      {
        slot: 'RC',
        prefix: 'RC',
        idempotencyKey: 'pay-idem-54:rc',
        actorUserId: 'ADMIN-1',
        engine,
      },
    ],
    entries: [
      {
        collection: 'applications',
        docId: 'MCA-2026-27-000054',
        record: appMem,
        preWriteCheck: (liveData) =>
          evaluateLiveApplicationPaymentCheck({
            liveData,
            amount: 500,
            applicationNo: 'MCA-2026-27-000054',
          }),
        buildWritePayload: ({ liveData, now }) =>
          buildApplicationPaymentPatchFromLive({
            liveData,
            paymentAmount: 500,
            verificationStatus: 'Confirmed',
            now,
          }),
      },
      {
        collection: 'payments',
        docId: 'MC-TX-000000001',
        record: payMem,
        requireExpectedIfExisting: false,
        buildWritePayload: ({ allocatedRefs }) => ({
          ...payMem,
          receiptNo: allocatedRefs.RC.referenceNo,
        }),
        buildUniqueRefs: ({ allocatedRefs }) => [
          {
            namespace: 'receipt_no',
            key: allocatedRefs.RC.referenceNo,
          },
        ],
      },
    ],
  });

  assert.equal(mock.getTxAttempts(), 1, 'Must commit everything inside a SINGLE Firestore transaction');
  assert.equal(res.__noOp, false);
  const rc = res.__allocatedRefs?.RC?.referenceNo;
  assert.equal(rc, 'MC-RC-000000001');

  const counterDoc = mock.getDoc(REF_COUNTERS_COLLECTION, 'RC');
  assert.equal(counterDoc?.lastSerial, '1');
  assert.equal(counterDoc?.lastReferenceNo, rc);

  const idempDocId = buildRefIdempotencyDocId('RC', 'pay-idem-54:rc');
  assert.equal(mock.getDoc(REF_IDEMPOTENCY_COLLECTION, idempDocId)?.referenceNo, rc);

  const livePay = mock.getDoc('payments', 'MC-TX-000000001');
  assert.equal(livePay?.receiptNo, rc);
  assert.equal(livePay?.amount, 500);

  const liveApp = mock.getDoc('applications', 'MCA-2026-27-000054');
  assert.equal(liveApp?.paidAmount, 500);
  assert.equal(liveApp?.dueAmount, 0);
  assert.equal(liveApp?.paymentStatus, 'Fully Paid');
  assert.equal(liveApp?._rev, 2);

  const uniqueRefs = mock.getCollectionDocs('financialUniqueRefs');
  assert.equal(uniqueRefs.length, 1);
  assert.equal(uniqueRefs[0].data.rawKey, rc);
});

test('Commit 3a: OVERPAYMENT_REJECTED inside tx burns ZERO receipts and writes ZERO docs', async () => {
  const mock = createMergeAwareMockFirestore();
  const engine = new UniversalReferenceEngine();
  engine.setFirestoreAdapter(createFirestoreReferenceAdapter(() => mock.db));

  mock.setDoc('applications', 'MCA-2026-27-000055', {
    applicationNo: 'MCA-2026-27-000055',
    status: 'Submitted',
    grossBillAmount: 500,
    discountAmount: 0,
    netPayable: 500,
    paidAmount: 400,
    dueAmount: 100,
    paymentStatus: 'Partially Paid',
    _rev: 2,
  });

  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: makeFakeReq(),
        actorUserId: 'STAFF-1',
        firestoreOverride: mock.db,
        universalRefReservations: [
          {
            slot: 'RC',
            prefix: 'RC',
            idempotencyKey: 'overpay-55:rc',
            actorUserId: 'STAFF-1',
            engine,
          },
        ],
        entries: [
          {
            collection: 'applications',
            docId: 'MCA-2026-27-000055',
            record: { applicationNo: 'MCA-2026-27-000055', _rev: 2 },
            preWriteCheck: (liveData) =>
              evaluateLiveApplicationPaymentCheck({
                liveData,
                amount: 200,
                applicationNo: 'MCA-2026-27-000055',
              }),
            buildWritePayload: ({ liveData, now }) =>
              buildApplicationPaymentPatchFromLive({
                liveData,
                paymentAmount: 200,
                verificationStatus: 'Confirmed',
                now,
              }),
          },
          {
            collection: 'payments',
            docId: 'MC-TX-000000002',
            record: { transactionId: 'MC-TX-000000002', receiptNo: '__PENDING_RC__', amount: 200 },
            requireExpectedIfExisting: false,
            buildWritePayload: ({ allocatedRefs }) => ({
              transactionId: 'MC-TX-000000002',
              receiptNo: allocatedRefs.RC.referenceNo,
              amount: 200,
            }),
          },
        ],
      }),
    (err: { code?: string; statusCode?: number }) =>
      err.code === 'OVERPAYMENT_REJECTED' && err.statusCode === 422
  );

  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'RC'), undefined, 'Counter must NOT advance');
  assert.equal(mock.getCollectionDocs(REF_IDEMPOTENCY_COLLECTION).length, 0);
  assert.equal(mock.getCollectionDocs('payments').length, 0);
  assert.equal(mock.getCollectionDocs('financialUniqueRefs').length, 0);
  assert.equal(mock.getDoc('applications', 'MCA-2026-27-000055')?.paidAmount, 400);
  assert.equal(engine.getCurrentSerialWatermark('RC'), 0n, 'In-memory watermark must stay 0');
});

test('Commit 3a: REVISION_CONFLICT aborts atomically with ZERO burned receipts', async () => {
  const mock = createMergeAwareMockFirestore();
  const engine = new UniversalReferenceEngine();
  engine.setFirestoreAdapter(createFirestoreReferenceAdapter(() => mock.db));

  mock.setDoc('applications', 'MCA-2026-27-000056', {
    applicationNo: 'MCA-2026-27-000056',
    status: 'Submitted',
    grossBillAmount: 500,
    netPayable: 500,
    paidAmount: 0,
    dueAmount: 500,
    paymentStatus: 'Unpaid',
    _rev: 5,
  });

  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: makeFakeReq({ expectedRev: 4 }),
        actorUserId: 'STAFF-1',
        firestoreOverride: mock.db,
        universalRefReservations: [
          {
            slot: 'RC',
            prefix: 'RC',
            idempotencyKey: 'conflict-56:rc',
            actorUserId: 'STAFF-1',
            engine,
          },
        ],
        entries: [
          {
            collection: 'applications',
            docId: 'MCA-2026-27-000056',
            record: { applicationNo: 'MCA-2026-27-000056', _rev: 4 },
            expectedRev: 4,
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
            docId: 'MC-TX-000000003',
            record: { transactionId: 'MC-TX-000000003', receiptNo: '__PENDING_RC__', amount: 250 },
            requireExpectedIfExisting: false,
          },
        ],
      }),
    (err: { code?: string; statusCode?: number }) => err.code === 'REVISION_CONFLICT' && err.statusCode === 409
  );

  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'RC'), undefined);
  assert.equal(mock.getCollectionDocs(REF_IDEMPOTENCY_COLLECTION).length, 0);
  assert.equal(mock.getCollectionDocs('payments').length, 0);
});

test('Commit 3a: Draft -> Submitted noOp burns ZERO receipts; success updates paidAmount/dueAmount/paymentStatus', async () => {
  const mock = createMergeAwareMockFirestore();
  const engine = new UniversalReferenceEngine();
  engine.setFirestoreAdapter(createFirestoreReferenceAdapter(() => mock.db));

  // Case 1: Live doc is already Submitted -> noOp, zero RC burned
  mock.setDoc('applications', 'MCA-2026-27-000057', {
    applicationNo: 'MCA-2026-27-000057',
    status: 'Submitted',
    grossBillAmount: 300,
    netPayable: 300,
    paidAmount: 0,
    dueAmount: 300,
    paymentStatus: 'Unpaid',
    _rev: 2,
  });

  const noOpRes = await commitRecordRevisionsAtomic({
    req: makeFakeReq(),
    actorUserId: 'STAFF-1',
    firestoreOverride: mock.db,
    universalRefReservations: [
      { slot: 'RC', prefix: 'RC', idempotencyKey: 'draft-57:rc', engine },
    ],
    entries: [
      {
        collection: 'applications',
        docId: 'MCA-2026-27-000057',
        record: { applicationNo: 'MCA-2026-27-000057', status: 'Draft', _rev: 1 },
        preWriteCheck: (liveData) => {
          if (liveData?.status === 'Submitted') return { noOp: true };
        },
        buildWritePayload: ({ liveData, now }) =>
          buildApplicationStatusWritePatch({
            liveData,
            targetStatus: 'Submitted',
            statusEvent: { previousStatus: 'Draft', newStatus: 'Submitted' },
            now,
          }),
      },
      {
        collection: 'payments',
        docId: 'MC-TX-000000057',
        record: { transactionId: 'MC-TX-000000057', receiptNo: '__PENDING_RC__', amount: 300 },
        requireExpectedIfExisting: false,
      },
    ],
  });

  assert.equal(noOpRes.__noOp, true);
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'RC'), undefined);
  assert.equal(mock.getCollectionDocs('payments').length, 0);

  // Case 2: Live doc is Draft -> Submitted with confirmed initial payment updates paidAmount/dueAmount/paymentStatus
  mock.setDoc('applications', 'MCA-2026-27-000058', {
    applicationNo: 'MCA-2026-27-000058',
    status: 'Draft',
    grossBillAmount: 300,
    discountAmount: 0,
    netPayable: 300,
    paidAmount: 0,
    dueAmount: 300,
    paymentStatus: 'Unpaid',
    _rev: 1,
  });

  const submitRes = await commitRecordRevisionsAtomic({
    req: makeFakeReq(),
    actorUserId: 'STAFF-1',
    firestoreOverride: mock.db,
    universalRefReservations: [
      { slot: 'RC', prefix: 'RC', idempotencyKey: 'draft-58:rc', engine },
    ],
    entries: [
      {
        collection: 'applications',
        docId: 'MCA-2026-27-000058',
        record: { applicationNo: 'MCA-2026-27-000058', status: 'Draft', _rev: 1 },
        preWriteCheck: (liveData) => {
          if (liveData?.status === 'Submitted') return { noOp: true };
        },
        buildWritePayload: ({ liveData, now }) => {
          const base = buildApplicationStatusWritePatch({
            liveData,
            targetStatus: 'Submitted',
            statusEvent: { previousStatus: 'Draft', newStatus: 'Submitted' },
            now,
          });
          Object.assign(
            base,
            buildApplicationPaymentPatchFromLive({
              liveData,
              paymentAmount: 150,
              verificationStatus: 'Confirmed',
              now,
            })
          );
          return base;
        },
      },
      {
        collection: 'payments',
        docId: 'MC-TX-000000058',
        record: { transactionId: 'MC-TX-000000058', receiptNo: '__PENDING_RC__', amount: 150 },
        requireExpectedIfExisting: false,
        buildWritePayload: ({ allocatedRefs }) => ({
          transactionId: 'MC-TX-000000058',
          receiptNo: allocatedRefs.RC.referenceNo,
          applicationNo: 'MCA-2026-27-000058',
          amount: 150,
          verificationStatus: 'Confirmed',
        }),
      },
    ],
  });

  assert.equal(submitRes.__noOp, false);
  assert.equal(submitRes.__allocatedRefs?.RC?.referenceNo, 'MC-RC-000000001');
  const updatedApp = mock.getDoc('applications', 'MCA-2026-27-000058');
  assert.equal(updatedApp?.status, 'Submitted');
  assert.equal(updatedApp?.paidAmount, 150);
  assert.equal(updatedApp?.dueAmount, 150);
  assert.equal(updatedApp?.paymentStatus, 'Partially Paid');
  assert.equal(mock.getDoc('payments', 'MC-TX-000000058')?.receiptNo, 'MC-RC-000000001');
});

test('Commit 3a: Idempotent replay on existing payment doc returns noOp without double-charging', async () => {
  const mock = createMergeAwareMockFirestore();
  const engine = new UniversalReferenceEngine();
  engine.setFirestoreAdapter(createFirestoreReferenceAdapter(() => mock.db));

  mock.setDoc('applications', 'MCA-2026-27-000059', {
    applicationNo: 'MCA-2026-27-000059',
    status: 'Submitted',
    grossBillAmount: 500,
    netPayable: 500,
    paidAmount: 0,
    dueAmount: 500,
    paymentStatus: 'Unpaid',
    _rev: 1,
  });

  const runOnce = () =>
    commitRecordRevisionsAtomic({
      req: makeFakeReq(),
      actorUserId: 'STAFF-1',
      firestoreOverride: mock.db,
      universalRefReservations: [
        { slot: 'RC', prefix: 'RC', idempotencyKey: 'replay-59:rc', engine },
      ],
      entries: [
        {
          collection: 'applications',
          docId: 'MCA-2026-27-000059',
          record: { applicationNo: 'MCA-2026-27-000059', _rev: 1 },
          preWriteCheck: (liveData, ctx) => {
            if (ctx?.docExistsByKey?.['payments/MC-TX-000000059']) {
              return { noOp: true };
            }
            return evaluateLiveApplicationPaymentCheck({
              liveData,
              amount: 500,
              applicationNo: 'MCA-2026-27-000059',
            });
          },
          buildWritePayload: ({ liveData, now }) =>
            buildApplicationPaymentPatchFromLive({
              liveData,
              paymentAmount: 500,
              verificationStatus: 'Confirmed',
              now,
            }),
        },
        {
          collection: 'payments',
          docId: 'MC-TX-000000059',
          record: { transactionId: 'MC-TX-000000059', receiptNo: '__PENDING_RC__', amount: 500 },
          requireExpectedIfExisting: false,
          preWriteCheck: (_live, ctx) => {
            if (ctx?.docExists) return { noOp: true };
          },
          buildWritePayload: ({ allocatedRefs }) => ({
            transactionId: 'MC-TX-000000059',
            receiptNo: allocatedRefs.RC.referenceNo,
            applicationNo: 'MCA-2026-27-000059',
            amount: 500,
          }),
        },
      ],
    });

  const first = await runOnce();
  assert.equal(first.__noOp, false);
  assert.equal(first.__allocatedRefs?.RC?.referenceNo, 'MC-RC-000000001');

  const second = await runOnce();
  assert.equal(second.__noOp, true);
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'RC')?.lastSerial, '1');
  assert.equal(mock.getDoc('applications', 'MCA-2026-27-000059')?.paidAmount, 500);
});

test('Commit 3a: In-memory mode rolls back engine counter when buildWritePayload throws', async () => {
  const engine = new UniversalReferenceEngine();
  assert.equal(engine.getCurrentSerialWatermark('RC'), 0n);

  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: makeFakeReq(),
        actorUserId: 'STAFF-1',
        universalRefReservations: [
          { slot: 'RC', prefix: 'RC', idempotencyKey: 'mem-fail:rc', engine },
        ],
        entries: [
          {
            collection: 'applications',
            docId: 'MCA-2026-27-000060',
            record: { applicationNo: 'MCA-2026-27-000060', _rev: 1 },
            buildWritePayload: () => {
              throw new Error('boom inside buildWritePayload');
            },
          },
        ],
      }),
    /boom inside buildWritePayload/
  );

  assert.equal(engine.getCurrentSerialWatermark('RC'), 0n, 'Counter must roll back cleanly');
});

test('Read-only audit script detects all mismatch types, flags MCA-2026-27-000054, and omits raw PII', () => {
  const result = reconcilePaymentReceiptsSnapshot({
    focusApplicationNo: 'MCA-2026-27-000054',
    applications: [
      {
        id: 'MCA-2026-27-000054',
        data: {
          applicationNo: 'MCA-2026-27-000054',
          status: 'Submitted',
          grossBillAmount: 500,
          discountAmount: 0,
          netPayable: 500,
          paidAmount: 0,
          dueAmount: 500,
          paymentStatus: 'Unpaid',
          customerSnapshot: { fullName: 'SECRET NAME', mobile: '9999999999' },
        },
      },
      {
        id: 'MCA-2026-27-000061',
        data: {
          applicationNo: 'MCA-2026-27-000061',
          status: 'Submitted',
          grossBillAmount: 400,
          netPayable: 400,
          paidAmount: 400,
          dueAmount: 0,
          paymentStatus: 'Fully Paid',
        },
      },
    ],
    payments: [
      {
        id: 'TX-1',
        data: {
          transactionId: 'TX-1',
          receiptNo: 'MC-RC-000000001',
          applicationNo: 'MCA-2026-27-000054',
          amount: 500,
          verificationStatus: 'Confirmed',
          customerName: 'SECRET NAME',
        },
      },
      {
        id: 'TX-DUP-1',
        data: {
          transactionId: 'TX-DUP-1',
          receiptNo: 'MC-RC-000000099',
          applicationNo: 'MISSING-APP-1',
          amount: 100,
          verificationStatus: 'Confirmed',
        },
      },
      {
        id: 'TX-DUP-2',
        data: {
          transactionId: 'TX-DUP-2',
          receiptNo: 'MC-RC-000000099',
          applicationNo: 'MISSING-APP-1',
          amount: 100,
          verificationStatus: 'Confirmed',
        },
      },
    ],
    refunds: [],
    corrections: [],
    refCounters: [{ id: 'RC', data: { lastSerial: '105', lastReferenceNo: 'MC-RC-000000105' } }],
    refIdempotencyKeys: [
      { id: 'h1', data: { prefix: 'RC', referenceNo: 'MC-RC-000000100' } },
    ],
    financialUniqueRefs: [
      {
        id: 'receipt_no__mc-rc-000000101',
        data: {
          namespace: 'receipt_no',
          rawKey: 'MC-RC-000000101',
          targetCollection: 'payments',
          targetDocId: 'TX-GHOST',
          status: 'ACTIVE',
        },
      },
    ],
    pvcOrders: [
      {
        id: 'PVC-1',
        data: {
          orderId: 'PVC-1',
          parentApplicationNo: 'MCA-2026-27-000054',
          paymentStatus: 'Paid',
          payments: [{ receiptNumber: 'MC-RC-000000102', amount: 150 }],
        },
      },
    ],
  });

  assert.equal(result.readOnly, true);
  assert.equal(result.focusApplication?.found, true);
  assert.equal(result.focusApplication?.flagged, true);
  assert.ok(result.totals.issueCounts.PAID_DUE_MISMATCH >= 1);
  assert.ok(result.totals.issueCounts.DRAFT_SUBMIT_STALE_DUE >= 1);
  assert.ok(result.totals.issueCounts.MISSING_PAYMENTS_FOR_PAID_APP >= 1);
  assert.ok(result.totals.issueCounts.DUPLICATE_RECEIPT_NO >= 1);
  assert.ok(result.totals.issueCounts.ORPHAN_PAYMENT >= 1);
  assert.ok(result.totals.issueCounts.ORPHAN_RC_REF >= 2);
  assert.ok(result.totals.issueCounts.ORPHAN_PVC_MIRROR_RECEIPT >= 1);

  const csv = serializeAuditRowsToCsv(result.rows);
  assert.ok(csv.includes('MCA-2026-27-000054'));
  assert.ok(!csv.includes('SECRET NAME'), 'CSV must NOT leak customer names');
  assert.ok(!csv.includes('9999999999'), 'CSV must NOT leak mobile numbers');
});
