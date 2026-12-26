/**
 * Commit 1 Verification Suite — Transactional SMS Outbox & Live Firestore Checks
 *
 * Uses:
 * - A strict in-process transactional Firestore double (read-before-write, optimistic
 *   conflict retry, atomic rollback on throw, real Map storage).
 * - A mock SMS sender (zero real Fast2SMS calls or real customer numbers).
 * - Synthetic fixture applications/MCA-2026-27-000046.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  buildStatusSmsOutboxId,
  dispatchSmsOutboxBatch,
  enqueueSmsOutboxRecord,
  SMS_OUTBOX_COLLECTION,
  type SmsOutboxRecord,
} from '../server/smsOutbox.js';
import { sendFast2SmsTemplateMessage } from '../server/fast2smsService.js';
import { commitRecordRevisionsAtomic } from '../server/firestoreRepo.js';
import { FirestorePersistenceError } from '../server/firebaseAdminDb.js';
import { ALLOWED_STATUS_TRANSITIONS } from '../server/erpStore.js';
import { createApp } from '../server/app.js';

type DocMap = Map<string, { data: Record<string, unknown>; version: number }>;

/**
 * Faithful transactional Firestore fake for deterministic concurrency testing:
 * - Enforces read-before-write inside runTransaction.
 * - Detects concurrent writes via per-doc version numbers and retries up to 5 times.
 * - Applies writes atomically ONLY if the transaction callback completes without throwing.
 */
function createFakeFirestore() {
  const store: DocMap = new Map();
  let txCount = 0;

  const keyOf = (col: string, id: string) => `${col}/${id}`;

  const clone = <T>(v: T): T =>
    v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);

  const makeSnap = (col: string, id: string, entry?: { data: Record<string, unknown>; version: number }) => ({
    id,
    exists: Boolean(entry),
    data: () => (entry ? clone(entry.data) : undefined),
    ref: makeDocRef(col, id),
  });

  const makeDocRef = (col: string, id: string) => ({
    id,
    path: keyOf(col, id),
    collection: col,
    async get() {
      return makeSnap(col, id, store.get(keyOf(col, id)));
    },
    async set(data: Record<string, unknown>, opts?: { merge?: boolean }) {
      const k = keyOf(col, id);
      const prev = store.get(k);
      const nextData = opts?.merge && prev ? { ...clone(prev.data), ...clone(data) } : clone(data);
      store.set(k, { data: nextData, version: (prev?.version ?? 0) + 1 });
    },
  });

  const makeCollectionRef = (col: string) => ({
    doc: (id: string) => makeDocRef(col, id),
    where: (field: string, op: string, value: unknown) => {
      assert.equal(op, '==');
      return {
        limit: (n: number) => ({
          async get() {
            const docs = [];
            for (const [k, entry] of store.entries()) {
              if (!k.startsWith(`${col}/`)) continue;
              const id = k.slice(col.length + 1);
              if (entry.data[field] === value) {
                docs.push(makeSnap(col, id, entry));
                if (docs.length >= n) break;
              }
            }
            return { docs };
          },
        }),
      };
    },
  });

  const db = {
    collection: (col: string) => makeCollectionRef(col),
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      txCount += 1;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const readVersions = new Map<string, number>();
        const stagedWrites = new Map<string, { data: Record<string, unknown>; merge: boolean }>();
        let wroteAny = false;

        const tx = {
          async get(ref: { collection: string; id: string }) {
            if (wroteAny) {
              throw new Error('Firestore transactions require all reads to be executed before all writes.');
            }
            const k = keyOf(ref.collection, ref.id);
            const cur = store.get(k);
            if (!readVersions.has(k)) {
              readVersions.set(k, cur?.version ?? 0);
            }
            return makeSnap(ref.collection, ref.id, cur);
          },
          set(ref: { collection: string; id: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) {
            wroteAny = true;
            stagedWrites.set(keyOf(ref.collection, ref.id), {
              data: clone(data),
              merge: Boolean(opts?.merge),
            });
          },
        };

        const result = await fn(tx);

        // Verify optimistic concurrency before committing staged writes
        let conflicted = false;
        for (const [k, ver] of readVersions.entries()) {
          const curVer = store.get(k)?.version ?? 0;
          if (curVer !== ver) {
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
          const nextData = w.merge && prev ? { ...clone(prev.data), ...clone(w.data) } : clone(w.data);
          store.set(k, { data: nextData, version: (prev?.version ?? 0) + 1 });
        }
        return result;
      }
      throw new Error('Transaction aborted due to too many conflicts.');
    },
  };

  return {
    db: db as unknown as Firestore,
    store,
    getDoc: (col: string, id: string) => {
      const e = store.get(keyOf(col, id));
      return e ? clone(e.data) : undefined;
    },
    seed: (col: string, id: string, data: Record<string, unknown>) => {
      store.set(keyOf(col, id), { data: clone(data), version: 1 });
    },
    getTxCount: () => txCount,
  };
}

function makeFakeReq(body: Record<string, unknown> = {}, headers: Record<string, string> = {}): Request {
  return {
    body,
    headers,
    app: { locals: {} },
  } as unknown as Request;
}

const APP_ID = 'MCA-2026-27-000046';

test('1. Double-click status transition commits once, creates 1 outbox doc applicationId:toStatus:rev, and sends 1 SMS', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    status: 'Processing',
    _rev: 1,
    customerId: 'CUST-TEST-1',
    createdAt: '2026-12-25T10:00:00.000Z',
    updatedAt: '2026-12-25T10:00:00.000Z',
  });

  const makeTransitionCall = () => {
    const rec: Record<string, unknown> = {
      applicationNo: APP_ID,
      status: 'Completed',
      _rev: 1,
      customerId: 'CUST-TEST-1',
    };
    return commitRecordRevisionsAtomic({
      req: makeFakeReq({ expectedRev: 1 }),
      firestoreOverride: fake.db,
      actorUserId: 'ADMIN-TEST',
      entries: [
        {
          collection: 'applications',
          docId: APP_ID,
          record: rec,
          preWriteCheck: (liveData) => {
            const liveStatus = String(liveData?.status || '');
            if (liveStatus === 'Completed') return { noOp: true };
            const allowed = ALLOWED_STATUS_TRANSITIONS[liveStatus as keyof typeof ALLOWED_STATUS_TRANSITIONS] ?? [];
            if (!allowed.includes('Completed')) {
              return {
                error: new FirestorePersistenceError(`Cannot move ${liveStatus} -> Completed`, 422, 'INVALID_STATUS_TRANSITION'),
              };
            }
          },
        },
      ],
      outboxBuilder: ({ committedRevs }) => [
        {
          outboxId: buildStatusSmsOutboxId(APP_ID, 'Completed', committedRevs[0]),
          mobile: '9999999999',
          purpose: 'TASK_COMPLETED',
          variables: [APP_ID, 'Test Service'],
          fallbackText: `Test ${APP_ID} Completed`,
          sourceType: 'APPLICATION_STATUS',
          sourceId: APP_ID,
          targetStatus: 'Completed',
          revision: committedRevs[0],
        },
      ],
    });
  };

  // Fire two clicks concurrently against the same live Firestore doc
  const [resA, resB] = await Promise.all([makeTransitionCall(), makeTransitionCall()]);
  const noOpCount = [resA, resB].filter((r) => r.__noOp).length;
  assert.equal(noOpCount, 1, 'Exactly one click must commit and the second must be a no-op');

  const appDoc = fake.getDoc('applications', APP_ID);
  assert.equal(appDoc?.status, 'Completed');
  assert.equal(appDoc?._rev, 2);

  const outboxDocs = Array.from(fake.store.keys()).filter((k) => k.startsWith(`${SMS_OUTBOX_COLLECTION}/`));
  assert.deepEqual(outboxDocs, [`${SMS_OUTBOX_COLLECTION}/${APP_ID}:Completed:2`]);

  const sentCalls: string[] = [];
  const summary = await dispatchSmsOutboxBatch({
    firestore: fake.db,
    sender: async (doc) => {
      sentCalls.push(doc.outboxId);
      return {
        sent: true,
        providerConfigured: true,
        sandboxMode: true,
        requestId: 'MOCK-REQ-1',
        detail: 'Mock SMS delivered',
      };
    },
  });
  assert.equal(summary.sent, 1);
  assert.equal(sentCalls.length, 1);
  assert.equal(fake.getDoc(SMS_OUTBOX_COLLECTION, `${APP_ID}:Completed:2`)?.status, 'SENT');
});

test('2. Same-status transition is a pure no-op (no _rev bump, no outbox doc, no SMS)', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    status: 'Processing',
    _rev: 4,
  });

  const res = await commitRecordRevisionsAtomic({
    req: makeFakeReq({ expectedRev: 4 }),
    firestoreOverride: fake.db,
    actorUserId: 'ADMIN-TEST',
    entries: [
      {
        collection: 'applications',
        docId: APP_ID,
        record: { applicationNo: APP_ID, status: 'Processing', _rev: 4 },
        preWriteCheck: (liveData) => {
          if (String(liveData?.status || '') === 'Processing') {
            return { noOp: true };
          }
        },
      },
    ],
    outboxBuilder: ({ committedRevs }) => [
      {
        outboxId: buildStatusSmsOutboxId(APP_ID, 'Processing', committedRevs[0]),
        mobile: '9999999999',
        purpose: 'TASK_COMPLETED',
        fallbackText: 'Should never enqueue',
        sourceType: 'APPLICATION_STATUS',
        sourceId: APP_ID,
        targetStatus: 'Processing',
        revision: committedRevs[0],
      },
    ],
  });

  assert.equal(res.__noOp, true);
  assert.equal(fake.getDoc('applications', APP_ID)?._rev, 4);
  assert.equal(
    Array.from(fake.store.keys()).filter((k) => k.startsWith(`${SMS_OUTBOX_COLLECTION}/`)).length,
    0
  );
});

test('3. Stale in-memory status/rev is overridden by live Firestore check inside transaction', async () => {
  const fake = createFakeFirestore();
  // Live Firestore has ALREADY moved to Rejected (_rev: 5), even though caller thinks it is Processing (_rev: 1)
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    status: 'Rejected',
    _rev: 5,
  });

  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: makeFakeReq({}),
        firestoreOverride: fake.db,
        entries: [
          {
            collection: 'applications',
            docId: APP_ID,
            record: { applicationNo: APP_ID, status: 'Completed', _rev: 1 },
            preWriteCheck: (liveData) => {
              const liveStatus = String(liveData?.status || '');
              if (liveStatus === 'Completed') return { noOp: true };
              const allowed = ALLOWED_STATUS_TRANSITIONS[liveStatus as keyof typeof ALLOWED_STATUS_TRANSITIONS] ?? [];
              if (!allowed.includes('Completed')) {
                return {
                  error: new FirestorePersistenceError(
                    `Invalid live transition ${liveStatus} -> Completed`,
                    422,
                    'INVALID_STATUS_TRANSITION'
                  ),
                };
              }
            },
          },
        ],
        outboxBuilder: ({ committedRevs }) => [
          {
            outboxId: buildStatusSmsOutboxId(APP_ID, 'Completed', committedRevs[0]),
            mobile: '9999999999',
            purpose: 'TASK_COMPLETED',
            fallbackText: 'Should not enqueue',
            sourceType: 'APPLICATION_STATUS',
            sourceId: APP_ID,
            targetStatus: 'Completed',
            revision: committedRevs[0],
          },
        ],
      }),
    /Invalid live transition Rejected -> Completed/
  );

  // Zero outbox records written and live doc untouched
  assert.equal(fake.getDoc('applications', APP_ID)?._rev, 5);
  assert.equal(
    Array.from(fake.store.keys()).filter((k) => k.startsWith(`${SMS_OUTBOX_COLLECTION}/`)).length,
    0
  );
});

test('4. Two users editing concurrently: stale expectedRev throws 409 REVISION_CONFLICT and queues 0 duplicate SMS', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    status: 'Processing',
    _rev: 2,
  });

  // User A commits Processing -> On Hold (_rev 2 -> 3)
  await commitRecordRevisionsAtomic({
    req: makeFakeReq({ expectedRev: 2 }),
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'applications',
        docId: APP_ID,
        record: { applicationNo: APP_ID, status: 'On Hold', _rev: 2 },
        preWriteCheck: (liveData) => {
          if (String(liveData?.status || '') === 'On Hold') return { noOp: true };
        },
      },
    ],
  });

  // User B submits Completed with stale expectedRev: 2 -> must get 409
  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: makeFakeReq({ expectedRev: 2 }),
        firestoreOverride: fake.db,
        entries: [
          {
            collection: 'applications',
            docId: APP_ID,
            record: { applicationNo: APP_ID, status: 'Completed', _rev: 2 },
            preWriteCheck: (liveData) => {
              if (String(liveData?.status || '') === 'Completed') return { noOp: true };
            },
          },
        ],
        outboxBuilder: ({ committedRevs }) => [
          {
            outboxId: buildStatusSmsOutboxId(APP_ID, 'Completed', committedRevs[0]),
            mobile: '9999999999',
            purpose: 'TASK_COMPLETED',
            fallbackText: 'Must not queue on 409',
            sourceType: 'APPLICATION_STATUS',
            sourceId: APP_ID,
            targetStatus: 'Completed',
            revision: committedRevs[0],
          },
        ],
      }),
    (err: unknown) =>
      err instanceof FirestorePersistenceError && err.statusCode === 409 && err.code === 'REVISION_CONFLICT'
  );

  assert.equal(fake.getDoc('applications', APP_ID)?.status, 'On Hold');
  assert.equal(fake.getDoc('applications', APP_ID)?._rev, 3);
  assert.equal(
    Array.from(fake.store.keys()).filter((k) => k.startsWith(`${SMS_OUTBOX_COLLECTION}/`)).length,
    0
  );
});

test('5. Concurrent outbox dispatchers claim atomically so each record is sent strictly ONCE', async () => {
  const fake = createFakeFirestore();
  await enqueueSmsOutboxRecord(
    {
      outboxId: `${APP_ID}:Completed:2`,
      mobile: '9999999999',
      purpose: 'TASK_COMPLETED',
      variables: [APP_ID, 'Service'],
      fallbackText: 'Completed',
      sourceType: 'APPLICATION_STATUS',
      sourceId: APP_ID,
      targetStatus: 'Completed',
      revision: 2,
    },
    { firestore: fake.db }
  );

  let sendCount = 0;
  const sender = async (doc: SmsOutboxRecord) => {
    sendCount += 1;
    await new Promise((r) => setTimeout(r, 15));
    return {
      sent: true,
      providerConfigured: true,
      sandboxMode: true,
      requestId: `MOCK-${doc.outboxId}`,
      detail: 'OK',
    };
  };

  const [w1, w2, w3] = await Promise.all([
    dispatchSmsOutboxBatch({ firestore: fake.db, sender }),
    dispatchSmsOutboxBatch({ firestore: fake.db, sender }),
    dispatchSmsOutboxBatch({ firestore: fake.db, sender }),
  ]);

  assert.equal(sendCount, 1, 'SMS sender must be called exactly once across concurrent workers');
  assert.equal(w1.sent + w2.sent + w3.sent, 1);
  assert.equal(fake.getDoc(SMS_OUTBOX_COLLECTION, `${APP_ID}:Completed:2`)?.status, 'SENT');
});

test('6. Fast2SMS timeout (AbortError) never auto-retries and marks outbox doc NEEDS_MANUAL_REVIEW', async () => {
  // 6a. Transport layer test with mocked fetch throwing AbortError
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    throw err;
  }) as typeof fetch;

  let transportResult;
  try {
    transportResult = await sendFast2SmsTemplateMessage({
      mobile: '9999999999',
      purpose: 'TASK_COMPLETED',
      variables: [APP_ID, 'Service'],
      fallbackText: 'Completed',
      runtimeConfig: {
        apiKey: 'mock-test-key-only',
        route: 'q',
      },
    });
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(fetchCalls, 1, 'Fast2SMS transport MUST NOT auto-retry on timeout');
  assert.equal(transportResult.sent, false);
  assert.equal(transportResult.ambiguousTimeout, true);

  // 6b. Outbox marks it NEEDS_MANUAL_REVIEW and subsequent ticks NEVER auto-resend
  const fake = createFakeFirestore();
  await enqueueSmsOutboxRecord(
    {
      outboxId: `${APP_ID}:Completed:3`,
      mobile: '9999999999',
      purpose: 'TASK_COMPLETED',
      fallbackText: 'Completed',
      sourceType: 'APPLICATION_STATUS',
      sourceId: APP_ID,
      targetStatus: 'Completed',
      revision: 3,
    },
    { firestore: fake.db }
  );

  let sendAttempts = 0;
  const firstTick = await dispatchSmsOutboxBatch({
    firestore: fake.db,
    sender: async () => {
      sendAttempts += 1;
      return transportResult;
    },
  });
  assert.equal(firstTick.needsManualReview, 1);
  assert.equal(sendAttempts, 1);

  const docAfter = fake.getDoc(SMS_OUTBOX_COLLECTION, `${APP_ID}:Completed:3`);
  assert.equal(docAfter?.status, 'NEEDS_MANUAL_REVIEW');
  assert.equal(docAfter?.reviewReason, 'FAST2SMS_TIMEOUT_UNKNOWN');

  // Second cron tick must NOT resend
  const secondTick = await dispatchSmsOutboxBatch({
    firestore: fake.db,
    sender: async () => {
      sendAttempts += 1;
      return { sent: true, providerConfigured: true, sandboxMode: true, detail: 'Should not happen' };
    },
  });
  assert.equal(secondTick.claimed, 0);
  assert.equal(sendAttempts, 1);
});

test('7. Record stuck in SENDING moves to NEEDS_MANUAL_REVIEW and never auto-resends', async () => {
  const fake = createFakeFirestore();
  fake.seed(SMS_OUTBOX_COLLECTION, `${APP_ID}:Completed:4`, {
    outboxId: `${APP_ID}:Completed:4`,
    dedupeKey: `${APP_ID}:Completed:4`,
    status: 'SENDING',
    mobile: '9999999999',
    purpose: 'TASK_COMPLETED',
    variables: [],
    fallbackText: 'Stuck record',
    sourceType: 'APPLICATION_STATUS',
    sourceId: APP_ID,
    attempts: 1,
    claimToken: 'dead-worker-token',
    sendingStartedAt: '2026-12-25T10:00:00.000Z',
    createdAt: '2026-12-25T10:00:00.000Z',
    updatedAt: '2026-12-25T10:00:00.000Z',
  });

  let sendAttempts = 0;
  const res = await dispatchSmsOutboxBatch({
    firestore: fake.db,
    nowIso: '2026-12-25T10:10:00.000Z', // 10 minutes later (> 5m lease)
    stuckSendingMs: 5 * 60 * 1000,
    sender: async () => {
      sendAttempts += 1;
      return { sent: true, providerConfigured: true, sandboxMode: true, detail: 'Must never run' };
    },
  });

  assert.equal(res.sweptToManualReview, 1);
  assert.equal(sendAttempts, 0);
  const doc = fake.getDoc(SMS_OUTBOX_COLLECTION, `${APP_ID}:Completed:4`);
  assert.equal(doc?.status, 'NEEDS_MANUAL_REVIEW');
  assert.equal(doc?.reviewReason, 'STUCK_IN_SENDING');
});

test('8. Retry after transaction failure: failed commit queues 0 SMS, successful retry queues 1 SMS', async () => {
  const fake = createFakeFirestore();
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    status: 'Processing',
    _rev: 1,
  });

  // Simulate transient failure inside preWriteCheck before commit
  let shouldFail = true;
  const attempt = () =>
    commitRecordRevisionsAtomic({
      req: makeFakeReq({ expectedRev: 1 }),
      firestoreOverride: fake.db,
      entries: [
        {
          collection: 'applications',
          docId: APP_ID,
          record: { applicationNo: APP_ID, status: 'Completed', _rev: 1 },
          preWriteCheck: () => {
            if (shouldFail) {
              return { error: new FirestorePersistenceError('Transient commit failure', 503, 'UNAVAILABLE') };
            }
          },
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

  await assert.rejects(() => attempt(), /Transient commit failure/);
  assert.equal(
    Array.from(fake.store.keys()).filter((k) => k.startsWith(`${SMS_OUTBOX_COLLECTION}/`)).length,
    0,
    'No outbox record may exist after a failed transaction'
  );

  // Retry succeeds
  shouldFail = false;
  await attempt();
  assert.equal(fake.getDoc('applications', APP_ID)?._rev, 2);
  assert.equal(fake.getDoc(SMS_OUTBOX_COLLECTION, `${APP_ID}:Completed:2`)?.status, 'QUEUED');
});

test('9. Protected endpoint /api/internal/sms-outbox/dispatch enforces secret header (503/401/403/200)', async () => {
  const prevSecret = process.env.SMS_OUTBOX_CRON_SECRET;
  const prevCron = process.env.CRON_SECRET;
  const app = createApp();
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const url = `http://127.0.0.1:${addr.port}/api/internal/sms-outbox/dispatch`;

  try {
    delete process.env.SMS_OUTBOX_CRON_SECRET;
    delete process.env.CRON_SECRET;
    const r503 = await fetch(url, { method: 'POST' });
    assert.equal(r503.status, 503);

    process.env.SMS_OUTBOX_CRON_SECRET = 'test-cron-secret-only';
    const r401 = await fetch(url, { method: 'POST' });
    assert.equal(r401.status, 401);

    const r403 = await fetch(url, {
      method: 'POST',
      headers: { 'X-Internal-Cron-Secret': 'wrong-secret' },
    });
    assert.equal(r403.status, 403);

    const r200 = await fetch(url, {
      method: 'POST',
      headers: { 'X-Internal-Cron-Secret': 'test-cron-secret-only', 'Content-Type': 'application/json' },
      body: JSON.stringify({ batchSize: 10 }),
    });
    assert.equal(r200.status, 200);
    const body = (await r200.json()) as { success?: boolean; data?: { claimed?: number } };
    assert.equal(body.success, true);
    assert.equal(typeof body.data?.claimed, 'number');
  } finally {
    server.close();
    if (prevSecret === undefined) delete process.env.SMS_OUTBOX_CRON_SECRET;
    else process.env.SMS_OUTBOX_CRON_SECRET = prevSecret;
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
  }
});

test('10. Zero direct sendFast2SmsTemplateMessage calls exist outside fast2smsService.ts and smsOutbox.ts', () => {
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walk(full));
      else if (ent.isFile() && /\.(ts|tsx|js|mjs|cjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  const offenders: string[] = [];
  for (const file of walk(path.join(process.cwd(), 'server'))) {
    const base = path.basename(file);
    if (base === 'fast2smsService.ts' || base === 'smsOutbox.ts') continue;
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes('sendFast2SmsTemplateMessage')) {
      offenders.push(path.relative(process.cwd(), file));
    }
  }
  assert.deepEqual(offenders, [], `Found direct sendFast2SmsTemplateMessage calls in: ${offenders.join(', ')}`);

  // Cloudflare Worker must not reference Firestore or Fast2SMS inside scheduled()
  const workerSrc = fs.readFileSync(path.join(process.cwd(), 'cloudflare-worker', 'worker.js'), 'utf8');
  const scheduledIdx = workerSrc.indexOf('async scheduled(');
  assert.ok(scheduledIdx > -1, 'Worker must export scheduled() handler');
  const scheduledBody = workerSrc.slice(scheduledIdx, scheduledIdx + 1500);
  assert.ok(
    scheduledBody.includes('buildSmsOutboxDispatchUrl') && workerSrc.includes('/internal/sms-outbox/dispatch'),
    'Worker scheduled() must call protected backend endpoint via buildSmsOutboxDispatchUrl'
  );
  assert.ok(!/firestore\.googleapis|fast2sms/i.test(scheduledBody), 'Worker scheduled() must never access Firestore or Fast2SMS directly');
});

test('11. Worker scheduled() BACKEND_API_ORIGIN URL resolves to /api/internal/sms-outbox/dispatch for all shapes', async () => {
  const workerMod = (await import('../cloudflare-worker/worker.js')) as {
    default: {
      scheduled: (
        event: unknown,
        env: Record<string, string>,
        ctx: { waitUntil: (p: Promise<unknown>) => void }
      ) => Promise<void>;
    };
    buildSmsOutboxDispatchUrl: (raw?: string) => string;
  };
  const { normalizeVercelApiUrl } = await import('../server/vercelHandler.js');

  assert.equal(
    workerMod.buildSmsOutboxDispatchUrl('https://asia-south1-appmuncomputerorg.cloudfunctions.net/api'),
    'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api/internal/sms-outbox/dispatch'
  );
  assert.equal(
    workerMod.buildSmsOutboxDispatchUrl('https://asia-south1-appmuncomputerorg.cloudfunctions.net/api/'),
    'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api/internal/sms-outbox/dispatch'
  );
  assert.equal(
    workerMod.buildSmsOutboxDispatchUrl('https://example.vercel.app'),
    'https://example.vercel.app/api/internal/sms-outbox/dispatch'
  );
  assert.equal(
    workerMod.buildSmsOutboxDispatchUrl(''),
    'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api/internal/sms-outbox/dispatch'
  );

  // Cloud Functions Gen 2 (exports.api) strips /api prefix before passing to handler;
  // normalizeVercelApiUrl must restore /api/internal/sms-outbox/dispatch.
  const cfReq = { url: '/internal/sms-outbox/dispatch', headers: {} } as unknown as import('node:http').IncomingMessage;
  normalizeVercelApiUrl(cfReq);
  assert.equal(cfReq.url, '/api/internal/sms-outbox/dispatch');

  const alreadyApiReq = { url: '/api/internal/sms-outbox/dispatch', headers: {} } as unknown as import('node:http').IncomingMessage;
  normalizeVercelApiUrl(alreadyApiReq);
  assert.equal(alreadyApiReq.url, '/api/internal/sms-outbox/dispatch');

  // Invoke real Worker scheduled() with mocked fetch
  const captured: Array<{ url: string; headers: Headers }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    let pending: Promise<unknown> | null = null;
    await workerMod.default.scheduled(
      {},
      {
        BACKEND_API_ORIGIN: 'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api',
        SMS_OUTBOX_CRON_SECRET: 'mock-cron-secret',
        CF_PROXY_SHARED_SECRET: 'mock-proxy-secret',
      },
      {
        waitUntil: (p) => {
          pending = p;
        },
      }
    );
    if (pending) await pending;
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(captured.length, 1);
  assert.equal(
    captured[0].url,
    'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api/internal/sms-outbox/dispatch'
  );
  assert.equal(captured[0].headers.get('X-Internal-Cron-Secret'), 'mock-cron-secret');
  assert.equal(captured[0].headers.get('X-CF-Proxy-Secret'), 'mock-proxy-secret');
});

test('12. No outboxId in server/ uses Date.now() or non-deterministic fallback', () => {
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walk(full));
      else if (ent.isFile() && /\.(ts|tsx|js|mjs|cjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  const bad: string[] = [];
  for (const file of walk(path.join(process.cwd(), 'server'))) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (line.includes('outboxId:') && /Date\.now\(|Math\.random\(|randomUUID\(/.test(line)) {
        bad.push(`${path.relative(process.cwd(), file)}:${idx + 1}`);
      }
    });
  }
  assert.deepEqual(bad, [], `Non-deterministic outboxId detected: ${bad.join(', ')}`);
});

test('13. Stale server cache + concurrent payment: status change preserves live paidAmount, dueAmount, paymentStatus', async () => {
  const fake = createFakeFirestore();
  // Another instance ALREADY recorded a ₹500 payment on live Firestore (_rev 1 -> 2)
  fake.seed('applications', APP_ID, {
    applicationNo: APP_ID,
    status: 'Processing',
    _rev: 2,
    totalAmount: 500,
    paidAmount: 500,
    dueAmount: 0,
    paymentStatus: 'Paid',
    statusHistory: [
      {
        id: 1,
        previousStatus: 'Submitted',
        newStatus: 'Processing',
        changedBy: 'STAFF-1',
        changedAt: '2026-12-25T10:00:00.000Z',
      },
    ],
    createdAt: '2026-12-25T09:00:00.000Z',
    updatedAt: '2026-12-25T10:05:00.000Z',
  });

  // This server instance still holds a stale in-memory application (_rev: 1, Unpaid)
  const staleCachedApp: Record<string, unknown> = {
    applicationNo: APP_ID,
    status: 'Processing',
    _rev: 1,
    totalAmount: 500,
    paidAmount: 0,
    dueAmount: 500,
    paymentStatus: 'Unpaid',
    statusHistory: [],
  };

  // Apply status change Processing -> Completed on the stale cached object
  const newStatusEvent = {
    id: 2,
    previousStatus: 'Processing',
    newStatus: 'Completed',
    changedBy: 'ADMIN-TEST',
    changedAt: '2026-12-25T10:10:00.000Z',
  };
  staleCachedApp.status = 'Completed';
  staleCachedApp.actualCompletionDate = '2026-12-25T10:10:00.000Z';
  staleCachedApp.updatedAt = '2026-12-25T10:10:00.000Z';
  staleCachedApp.statusHistory = [newStatusEvent];

  const { buildApplicationStatusWritePatch } = await import('../server/firestoreRepo.js');

  await commitRecordRevisionsAtomic({
    req: makeFakeReq({}),
    firestoreOverride: fake.db,
    actorUserId: 'ADMIN-TEST',
    entries: [
      {
        collection: 'applications',
        docId: APP_ID,
        record: staleCachedApp,
        preWriteCheck: (liveData) => {
          const liveStatus = String(liveData?.status || '');
          if (liveStatus === 'Completed') return { noOp: true };
          const allowed =
            ALLOWED_STATUS_TRANSITIONS[liveStatus as keyof typeof ALLOWED_STATUS_TRANSITIONS] ?? [];
          if (!allowed.includes('Completed')) {
            return {
              error: new FirestorePersistenceError(
                `Invalid transition ${liveStatus} -> Completed`,
                422,
                'INVALID_STATUS_TRANSITION'
              ),
            };
          }
        },
        buildWritePayload: ({ liveData, now }) =>
          buildApplicationStatusWritePatch({
            liveData,
            targetStatus: 'Completed',
            statusEvent: newStatusEvent,
            now,
          }),
      },
    ],
  });

  const liveAfter = fake.getDoc('applications', APP_ID);
  assert.equal(liveAfter?.status, 'Completed');
  assert.equal(liveAfter?._rev, 3);
  assert.equal(liveAfter?.paidAmount, 500, 'Live paidAmount MUST remain 500');
  assert.equal(liveAfter?.dueAmount, 0, 'Live dueAmount MUST remain 0');
  assert.equal(liveAfter?.paymentStatus, 'Paid', 'Live paymentStatus MUST remain Paid');
  assert.equal(
    (liveAfter?.statusHistory as unknown[]).length,
    2,
    'Live statusHistory entry from other instance must be preserved'
  );
  // In-memory cache should also reflect live payment fields after commit
  assert.equal(staleCachedApp.paidAmount, 500);
  assert.equal(staleCachedApp.dueAmount, 0);
  assert.equal(staleCachedApp.paymentStatus, 'Paid');
});

test('14. CSC stale cache preserves live payment fields & Draft-submit noOp leaves zero receipt/follow-up/outbox writes', async () => {
  const fake = createFakeFirestore();
  const orderId = 'CSC-2026-27-000046';
  fake.seed('cscOrders', orderId, {
    orderId,
    applicationStatus: 'Processing',
    _rev: 3,
    totalPaid: 300,
    balanceDue: 0,
    paymentStatus: 'Paid',
    statusHistory: [{ id: 'STH-1', previousStatus: 'Pending', newStatus: 'Processing' }],
  });

  const staleOrder: Record<string, unknown> = {
    orderId,
    applicationStatus: 'Completed',
    _rev: 1,
    totalPaid: 0,
    balanceDue: 300,
    paymentStatus: 'Unpaid',
    statusHistory: [],
  };

  const { buildCscOrderStatusWritePatch } = await import('../server/firestoreRepo.js');
  await commitRecordRevisionsAtomic({
    req: makeFakeReq({}),
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'cscOrders',
        docId: orderId,
        record: staleOrder,
        preWriteCheck: (liveData) =>
          String(liveData?.applicationStatus || '') === 'Completed' ? { noOp: true } : undefined,
        buildWritePayload: ({ liveData, now }) =>
          buildCscOrderStatusWritePatch({
            liveData,
            targetStatus: 'Completed',
            statusEvent: { id: 'STH-2', previousStatus: 'Processing', newStatus: 'Completed', changedAt: now },
            now,
          }),
      },
    ],
  });

  const liveOrder = fake.getDoc('cscOrders', orderId);
  assert.equal(liveOrder?.applicationStatus, 'Completed');
  assert.equal(liveOrder?._rev, 4);
  assert.equal(liveOrder?.totalPaid, 300);
  assert.equal(liveOrder?.balanceDue, 0);
  assert.equal(liveOrder?.paymentStatus, 'Paid');
  assert.equal((liveOrder?.statusHistory as unknown[]).length, 2);

  // Verify no-op atomic bundle with companion receipt + follow-up writes NOTHING
  const appId = 'MCA-2026-27-000099';
  fake.seed('applications', appId, { applicationNo: appId, status: 'Submitted', _rev: 2, paidAmount: 200 });
  const resNoOp = await commitRecordRevisionsAtomic({
    req: makeFakeReq({}),
    firestoreOverride: fake.db,
    entries: [
      {
        collection: 'applications',
        docId: appId,
        record: { applicationNo: appId, status: 'Submitted', _rev: 1, paidAmount: 0 },
        preWriteCheck: (liveData) =>
          String(liveData?.status || '') === 'Submitted' ? { noOp: true } : undefined,
      },
      {
        collection: 'payments',
        docId: 'TXN-SHOULD-NOT-EXIST',
        record: { transactionId: 'TXN-SHOULD-NOT-EXIST', amount: 200 },
        requireExpectedIfExisting: false,
      },
      {
        collection: 'masterSettings',
        docId: 'recoveryFollowUp:PFU-SHOULD-NOT-EXIST',
        record: { followUpId: 'PFU-SHOULD-NOT-EXIST' },
        requireExpectedIfExisting: false,
      },
    ],
    outboxBuilder: ({ committedRevs }) => [
      {
        outboxId: buildStatusSmsOutboxId(appId, 'Submitted', committedRevs[0]),
        mobile: '9999999999',
        purpose: 'TASK_COMPLETED',
        fallbackText: 'Must not enqueue',
        sourceType: 'APPLICATION_STATUS',
        sourceId: appId,
        targetStatus: 'Submitted',
        revision: committedRevs[0],
      },
    ],
  });
  assert.equal(resNoOp.__noOp, true);
  assert.equal(fake.getDoc('payments', 'TXN-SHOULD-NOT-EXIST'), undefined);
  assert.equal(fake.getDoc('masterSettings', 'recoveryFollowUp:PFU-SHOULD-NOT-EXIST'), undefined);
  assert.equal(fake.getDoc('applications', appId)?._rev, 2);
  assert.equal(fake.getDoc('applications', appId)?.paidAmount, 200);
});

test('15. Zero unawaited void enqueueSmsOutboxRecord calls & functions/index.js binds SMS_OUTBOX_CRON_SECRET', () => {
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walk(full));
      else if (ent.isFile() && /\.(ts|tsx|js|mjs|cjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  const voidCalls: string[] = [];
  for (const file of walk(path.join(process.cwd(), 'server'))) {
    const text = fs.readFileSync(file, 'utf8');
    if (/void\s+enqueueSmsOutboxRecord\s*\(/.test(text)) {
      voidCalls.push(path.relative(process.cwd(), file));
    }
  }
  assert.deepEqual(voidCalls, [], `Found unawaited void enqueueSmsOutboxRecord calls in: ${voidCalls.join(', ')}`);

  const fnSrc = fs.readFileSync(path.join(process.cwd(), 'functions', 'index.js'), 'utf8');
  assert.ok(fnSrc.includes("defineSecret('SMS_OUTBOX_CRON_SECRET')"), 'functions/index.js must declare defineSecret SMS_OUTBOX_CRON_SECRET');
  assert.ok(/secrets:\s*\[[^\]]*smsOutboxCronSecret[^\]]*\]/.test(fnSrc), 'functions/index.js must attach smsOutboxCronSecret to onRequest secrets');
  assert.ok(fnSrc.includes('process.env.SMS_OUTBOX_CRON_SECRET'), 'functions/index.js must bind process.env.SMS_OUTBOX_CRON_SECRET');
  assert.ok(!/console\.(log|warn|error)\([^)]*cronSecretValue/i.test(fnSrc), 'functions/index.js must never log secret value');
});

