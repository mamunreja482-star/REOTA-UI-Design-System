/**
 * Commit 2 Verification Suite — 409 Revision Conflict UX & Inside-Transaction Enforcement
 *
 * Covers:
 * 1. Two users editing status at once (with preWriteCheck): stale expectedRev gets 409 REVISION_CONFLICT
 *    (NOT 422 INVALID_STATUS_TRANSITION), zero overwrite, zero duplicate SMS outbox doc.
 * 2. Two users recording payment at once: stale expectedRev (body or If-Match) gets 409 REVISION_CONFLICT,
 *    zero duplicate payment written, live balance untouched.
 * 3. Same-status double-click with preWriteCheck + expectedRev remains an idempotent noOp (1 commit, 1 SMS).
 * 4. diffApplicationSnapshot & isRevisionConflictError pure helper accuracy.
 * 5. Frontend contract checks: expectedRev/If-Match sent, 404 fake-success removed from status transition,
 *    409 reloads via loadDetail(), clears idempotency keys, requires acknowledge before re-submit,
 *    and never auto-retries payment.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  buildApplicationStatusWritePatch,
  commitRecordRevisionsAtomic,
} from '../server/firestoreRepo.js';
import { FirestorePersistenceError } from '../server/firebaseAdminDb.js';
import { ALLOWED_STATUS_TRANSITIONS } from '../server/erpStore.js';
import { buildStatusSmsOutboxId, SMS_OUTBOX_COLLECTION } from '../server/smsOutbox.js';
import {
  diffApplicationSnapshot,
  isRevisionConflictError,
} from '../frontend/utils/revisionConflict.js';

type DocMap = Map<string, { data: Record<string, unknown>; version: number }>;

function createFakeFirestore() {
  const store: DocMap = new Map();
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
      for (let attempt = 0; attempt < 8; attempt += 1) {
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
          set(ref: { collection: string; id: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) {
            wroteAny = true;
            stagedWrites.set(keyOf(ref.collection, ref.id), { data: clone(data), merge: Boolean(opts?.merge) });
          },
        };
        const result = await fn(tx);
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
      throw new Error('Transaction aborted');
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
  };
}

function makeFakeReq(body: Record<string, unknown> = {}, headers: Record<string, string> = {}): Request {
  return { body, headers, app: { locals: {} } } as unknown as Request;
}

const APP_ID = 'MCA-2026-27-000046';

test('C2-1. Two users editing status at once with preWriteCheck: stale expectedRev throws 409 (not 422)', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    status: 'Processing',
    _rev: 1,
    paidAmount: 0,
    dueAmount: 500,
    paymentStatus: 'Unpaid',
    statusHistory: [],
  });

  // User A commits Processing -> Completed (_rev 1 -> 2)
  await commitRecordRevisionsAtomic({
    req: makeFakeReq({ expectedRev: 1 }),
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'applications',
        docId: APP_ID,
        record: { applicationNo: APP_ID, status: 'Processing', _rev: 1 },
        preWriteCheck: (liveData) => {
          const liveSt = String(liveData?.status || '');
          if (liveSt === 'Completed') return { noOp: true };
          if (!(ALLOWED_STATUS_TRANSITIONS[liveSt as keyof typeof ALLOWED_STATUS_TRANSITIONS] ?? []).includes('Completed')) {
            return {
              error: new FirestorePersistenceError(`Invalid transition ${liveSt} -> Completed`, 422, 'INVALID_STATUS_TRANSITION'),
            };
          }
        },
        buildWritePayload: ({ liveData, now }) =>
          buildApplicationStatusWritePatch({
            liveData,
            targetStatus: 'Completed',
            statusEvent: { id: 1, newStatus: 'Completed', changedAt: now },
            now,
          }),
      },
    ],
    outboxBuilder: ({ committedRevs }) => [
      {
        outboxId: buildStatusSmsOutboxId(APP_ID, 'Completed', committedRevs[0]),
        mobile: '9999999999',
        purpose: 'TASK_COMPLETED',
        fallbackText: 'Completed',
        sourceType: 'APPLICATION_STATUS',
        sourceId: APP_ID,
        targetStatus: 'Completed',
        revision: committedRevs[0],
      },
    ],
  });

  // User B submits Processing -> On Hold with stale expectedRev: 1 (Completed -> On Hold is invalid transition,
  // so 409 REVISION_CONFLICT MUST win over 422 INVALID_STATUS_TRANSITION)
  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: makeFakeReq({ expectedRev: 1 }),
        firestoreOverride: fake.db,
        entries: [
          {
            collection: 'applications',
            docId: APP_ID,
            record: { applicationNo: APP_ID, status: 'Processing', _rev: 1 },
            preWriteCheck: (liveData) => {
              const liveSt = String(liveData?.status || '');
              if (liveSt === 'On Hold') return { noOp: true };
              if (!(ALLOWED_STATUS_TRANSITIONS[liveSt as keyof typeof ALLOWED_STATUS_TRANSITIONS] ?? []).includes('On Hold')) {
                return {
                  error: new FirestorePersistenceError(`Invalid transition ${liveSt} -> On Hold`, 422, 'INVALID_STATUS_TRANSITION'),
                };
              }
            },
            buildWritePayload: ({ liveData, now }) =>
              buildApplicationStatusWritePatch({
                liveData,
                targetStatus: 'On Hold',
                statusEvent: { id: 2, newStatus: 'On Hold', changedAt: now },
                now,
              }),
          },
        ],
        outboxBuilder: ({ committedRevs }) => [
          {
            outboxId: buildStatusSmsOutboxId(APP_ID, 'On Hold', committedRevs[0]),
            mobile: '9999999999',
            purpose: 'TASK_COMPLETED',
            fallbackText: 'Must not queue',
            sourceType: 'APPLICATION_STATUS',
            sourceId: APP_ID,
            targetStatus: 'On Hold',
            revision: committedRevs[0],
          },
        ],
      }),
    (err: unknown) =>
      err instanceof FirestorePersistenceError && err.statusCode === 409 && err.code === 'REVISION_CONFLICT'
  );

  assert.equal(fake.getDoc('applications', APP_ID)?.status, 'Completed');
  assert.equal(fake.getDoc('applications', APP_ID)?._rev, 2);
  const outboxKeys = Array.from(fake.store.keys()).filter((k) => k.startsWith(`${SMS_OUTBOX_COLLECTION}/`));
  assert.deepEqual(outboxKeys, [`${SMS_OUTBOX_COLLECTION}/${APP_ID}:Completed:2`]);
});

test('C2-2. Concurrent payment enforced via body expectedRev and If-Match header inside transaction', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    status: 'Submitted',
    _rev: 2,
    paidAmount: 200,
    dueAmount: 300,
    paymentStatus: 'Partially Paid',
  });

  // User B sends stale expectedRev via If-Match header W/"1"
  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: makeFakeReq({}, { 'if-match': 'W/"1"' }),
        firestoreOverride: fake.db,
        entries: [
          {
            collection: 'applications',
            docId: APP_ID,
            record: { applicationNo: APP_ID, _rev: 1 },
          },
          {
            collection: 'payments',
            docId: 'TXN-STALE-USER-B',
            record: { transactionId: 'TXN-STALE-USER-B', amount: 300 },
            requireExpectedIfExisting: false,
          },
        ],
      }),
    (err: unknown) =>
      err instanceof FirestorePersistenceError && err.statusCode === 409 && err.code === 'REVISION_CONFLICT'
  );

  assert.equal(fake.getDoc('payments', 'TXN-STALE-USER-B'), undefined);
  assert.equal(fake.getDoc('applications', APP_ID)?.paidAmount, 200);
  assert.equal(fake.getDoc('applications', APP_ID)?.dueAmount, 300);
  assert.equal(fake.getDoc('applications', APP_ID)?._rev, 2);

  // Valid matching If-Match header commits cleanly
  await commitRecordRevisionsAtomic({
    req: makeFakeReq({}, { 'if-match': '"2"' }),
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'applications',
        docId: APP_ID,
        record: { applicationNo: APP_ID, _rev: 2, paidAmount: 500, dueAmount: 0, paymentStatus: 'Fully Paid' },
      },
      {
        collection: 'payments',
        docId: 'TXN-FRESH-USER-A',
        record: { transactionId: 'TXN-FRESH-USER-A', amount: 300 },
        requireExpectedIfExisting: false,
      },
    ],
  });
  assert.equal(fake.getDoc('payments', 'TXN-FRESH-USER-A')?.amount, 300);
  assert.equal(fake.getDoc('applications', APP_ID)?._rev, 3);
});

test('C2-3. Double-click same-status with preWriteCheck + expectedRev remains idempotent noOp', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, { applicationNo: APP_ID, status: 'Processing', _rev: 1 });
  const runClick = () =>
    commitRecordRevisionsAtomic({
      req: makeFakeReq({ expectedRev: 1 }),
      firestoreOverride: fake.db,
      entries: [
        {
          collection: 'applications',
          docId: APP_ID,
          record: { applicationNo: APP_ID, status: 'Processing', _rev: 1 },
          preWriteCheck: (liveData) =>
            String(liveData?.status || '') === 'Completed' ? { noOp: true } : undefined,
          buildWritePayload: ({ liveData, now }) =>
            buildApplicationStatusWritePatch({
              liveData,
              targetStatus: 'Completed',
              statusEvent: { id: 1, newStatus: 'Completed', changedAt: now },
              now,
            }),
        },
      ],
    });
  const [a, b] = await Promise.all([runClick(), runClick()]);
  assert.equal([a, b].filter((r) => r.__noOp).length, 1);
  assert.equal(fake.getDoc('applications', APP_ID)?._rev, 2);
});

test('C2-4. revisionConflict helpers detect 409 and diff changed fields accurately', () => {
  assert.equal(isRevisionConflictError({ status: 409, code: 'REVISION_CONFLICT', message: 'conflict' }), true);
  assert.equal(isRevisionConflictError({ status: 409, message: 'Concurrency conflict on applications/X' }), true);
  assert.equal(isRevisionConflictError({ status: 409, message: 'Duplicate UPI Reference' }), false);
  assert.equal(isRevisionConflictError({ status: 404, message: 'Not found' }), false);

  const changes = diffApplicationSnapshot(
    {
      _rev: 1,
      status: 'Processing',
      updatedAt: '2026-12-25T10:00:00.000Z',
      financialSummary: {
        totalPaid: 0,
        balanceDue: 500,
        paymentStatus: 'Unpaid',
        paymentStatusDisplay: 'Unpaid',
      } as unknown as NonNullable<Parameters<typeof diffApplicationSnapshot>[0]>['financialSummary'],
    },
    {
      _rev: 2,
      status: 'Submitted',
      updatedAt: '2026-12-25T10:05:00.000Z',
      financialSummary: {
        totalPaid: 300,
        balanceDue: 200,
        paymentStatus: 'Partially Paid',
        paymentStatusDisplay: 'Partially Paid',
      } as unknown as NonNullable<Parameters<typeof diffApplicationSnapshot>[1]>['financialSummary'],
    }
  );
  assert.deepEqual(
    changes.map((c) => c.field),
    ['Revision', 'Status', 'Paid Amount', 'Balance Due', 'Payment Status', 'Updated At']
  );
  assert.equal(changes.find((c) => c.field === 'Balance Due')?.before, '₹500.00');
  assert.equal(changes.find((c) => c.field === 'Balance Due')?.after, '₹200.00');
});

test('C2-5. Frontend contract: expectedRev/If-Match sent, 404 fake-success removed, 409 reloads without payment auto-retry', () => {
  const apiSrc = fs.readFileSync(path.join(process.cwd(), 'frontend', 'services', 'erpApi.ts'), 'utf8');
  assert.ok(apiSrc.includes("headers['If-Match'] = String(rev)"), 'erpApi must send If-Match header');
  assert.ok(apiSrc.includes('expectedRev: rev'), 'erpApi must send expectedRev in request body');

  const viewSrc = fs.readFileSync(
    path.join(process.cwd(), 'frontend', 'pages', 'erp', 'ApplicationProfileView.tsx'),
    'utf8'
  );
  const statusStart = viewSrc.indexOf('const handleStatusTransition = async');
  const statusEnd = viewSrc.indexOf('const handleAssignOrReassign = async');
  const statusFn = viewSrc.slice(statusStart, statusEnd);
  assert.ok(statusStart > -1 && statusEnd > statusStart);
  assert.ok(statusFn.includes('expectedRev: app._rev'), 'handleStatusTransition must pass expectedRev');
  assert.ok(!/includes\('404'\)|includes\('not found'\)/.test(statusFn), 'handleStatusTransition must NOT fake success on 404');
  assert.ok(statusFn.includes('isRevisionConflictError(err)'), 'handleStatusTransition must handle 409 conflict');
  assert.ok(statusFn.includes('await loadDetail()'), 'handleStatusTransition must reload latest on 409');
  assert.ok(statusFn.includes('transitionKeyRef.current = null'), 'handleStatusTransition must reset key on 409');

  const payStart = viewSrc.indexOf('const res = await erpApi.recordPayment(');
  const payBlock = viewSrc.slice(payStart - 100, payStart + 3800);
  assert.ok(payBlock.includes('expectedRev: app._rev'), 'recordPayment call must pass expectedRev');
  assert.ok(payBlock.includes('isRevisionConflictError(err)'), 'payment handler must handle 409 conflict');
  assert.ok(payBlock.includes('await loadDetail()'), 'payment handler must reload latest on 409');
  assert.ok(payBlock.includes('paymentKeyRef.current = null'), 'payment handler must reset key on 409');
  assert.equal(
    (payBlock.match(/erpApi\.recordPayment\(/g) || []).length,
    1,
    'payment handler must NEVER auto-retry erpApi.recordPayment'
  );
  assert.ok(viewSrc.includes("conflictState?.action === 'status'"));
  assert.ok(viewSrc.includes("conflictState?.action === 'payment'"));
});
