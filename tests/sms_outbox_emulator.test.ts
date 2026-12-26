/**
 * Commit 1 Real Firestore Emulator Test Suite — Transactional SMS Outbox
 *
 * Requires FIRESTORE_EMULATOR_HOST to be set (uses synthetic project "demo-mun-erp"
 * and mock SMS sender; NEVER production credentials or real customer numbers).
 *
 * Example (Windows PowerShell):
 *   firebase emulators:exec --only firestore --project demo-mun-erp "npx tsx --test tests/sms_outbox_emulator.test.ts"
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  buildStatusSmsOutboxId,
  dispatchSmsOutboxBatch,
  SMS_OUTBOX_COLLECTION,
} from '../server/smsOutbox.js';
import { commitRecordRevisionsAtomic } from '../server/firestoreRepo.js';
import { FirestorePersistenceError } from '../server/firebaseAdminDb.js';
import { ALLOWED_STATUS_TRANSITIONS } from '../server/erpStore.js';

const EMU_HOST = String(process.env.FIRESTORE_EMULATOR_HOST || '').trim();
const PROJECT_ID = 'demo-mun-erp';
const APP_ID = 'MCA-2026-27-000046';

let adminApp: App | null = null;
let db: Firestore | null = null;

function makeFakeReq(body: Record<string, unknown> = {}): Request {
  return { body, headers: {}, app: { locals: {} } } as unknown as Request;
}

before(async () => {
  if (!EMU_HOST) return;
  process.env.FIRESTORE_EMULATOR_HOST = EMU_HOST;
  process.env.FIREBASE_PROJECT_ID = PROJECT_ID;
  process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID;
  adminApp = initializeApp({ projectId: PROJECT_ID }, `sms-outbox-emu-${Date.now()}`);
  db = getFirestore(adminApp);
});

after(async () => {
  if (adminApp) {
    await deleteApp(adminApp).catch(() => undefined);
  }
});

test(
  'EMU: MCA-2026-27-000046 double-click + atomic outbox + concurrent dispatch sends exactly once',
  { skip: !EMU_HOST ? 'FIRESTORE_EMULATOR_HOST not set (Java Firestore emulator required).' : false },
  async () => {
    assert.ok(db);
    const appRef = db.collection('applications').doc(APP_ID);
    await appRef.set({
      applicationNo: APP_ID,
      status: 'Processing',
      _rev: 1,
      customerId: 'CUST-EMU-1',
    });

    const transition = () =>
      commitRecordRevisionsAtomic({
        req: makeFakeReq({ expectedRev: 1 }),
        firestoreOverride: db!,
        actorUserId: 'ADMIN-EMU',
        entries: [
          {
            collection: 'applications',
            docId: APP_ID,
            record: { applicationNo: APP_ID, status: 'Completed', _rev: 1 },
            preWriteCheck: (liveData) => {
              const liveStatus = String(liveData?.status || '');
              if (liveStatus === 'Completed') return { noOp: true };
              const allowed =
                ALLOWED_STATUS_TRANSITIONS[liveStatus as keyof typeof ALLOWED_STATUS_TRANSITIONS] ?? [];
              if (!allowed.includes('Completed')) {
                return {
                  error: new FirestorePersistenceError(`Invalid transition ${liveStatus} -> Completed`, 422, 'INVALID_STATUS_TRANSITION'),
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
            variables: [APP_ID, 'Emulator Service'],
            fallbackText: `EMU ${APP_ID} Completed`,
            sourceType: 'APPLICATION_STATUS',
            sourceId: APP_ID,
            targetStatus: 'Completed',
            revision: committedRevs[0],
          },
        ],
      });

    const [a, b] = await Promise.all([transition(), transition()]);
    assert.equal([a, b].filter((r) => r.__noOp).length, 1);

    const outboxSnap = await db.collection(SMS_OUTBOX_COLLECTION).doc(`${APP_ID}:Completed:2`).get();
    assert.equal(outboxSnap.exists, true);
    assert.equal(outboxSnap.data()?.status, 'QUEUED');

    let sendCount = 0;
    const sender = async () => {
      sendCount += 1;
      return {
        sent: true,
        providerConfigured: true,
        sandboxMode: true,
        requestId: 'EMU-MOCK-1',
        detail: 'Mock SMS OK',
      };
    };

    await Promise.all([
      dispatchSmsOutboxBatch({ firestore: db, sender }),
      dispatchSmsOutboxBatch({ firestore: db, sender }),
    ]);

    assert.equal(sendCount, 1);
    const afterSnap = await db.collection(SMS_OUTBOX_COLLECTION).doc(`${APP_ID}:Completed:2`).get();
    assert.equal(afterSnap.data()?.status, 'SENT');
  }
);
