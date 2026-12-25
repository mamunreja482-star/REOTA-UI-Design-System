import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { FirestorePersistenceError } from '../server/firebaseAdminDb.js';
import {
  applyErpWorkflowAuxQuarantineGuard,
  commitErpWorkflowAuxWithVersionCheck,
  commitRecordRevisionsAtomic,
  getCacheConsistencyState,
  getObservedAuxManifestMeta,
  isErpAuxSectionQuarantined,
  mergeAuxAndMasterRemindersForHydration,
  pushShardedBundleOps,
  reconstructShardedBundle,
  SELF_HEAL_LOG_SECTIONS,
  SELF_HEAL_TOMBSTONE_SECTIONS,
  setQuarantinedShardedSectionsForTest,
  type ShardedSectionQuarantineRecord,
} from '../server/firestoreRepo.js';

function buildAuxFixture(bundle: Record<string, unknown>) {
  const ops: Array<{
    collection: string;
    id: string;
    data?: Record<string, unknown>;
    delete?: boolean;
  }> = [];
  pushShardedBundleOps(ops, {
    manifestCollection: 'masterSettings',
    manifestId: 'erpWorkflowAux',
    shardCollection: 'masterSettingsShards',
    bundle,
  });
  const manifest = structuredClone(
    ops.find((o) => o.collection === 'masterSettings' && o.id === 'erpWorkflowAux')!.data!
  );
  const shardDocs = ops
    .filter((o) => o.collection === 'masterSettingsShards')
    .map((o) => ({ id: o.id, data: structuredClone(o.data || {}) }));
  return { manifest, shardDocs };
}

interface MockDocRef {
  collection: string;
  id: string;
}

function createMockTransactionalFirestore(initialDocs?: Record<string, Record<string, unknown>>) {
  const db = new Map<string, Record<string, unknown>>();
  for (const [k, v] of Object.entries(initialDocs ?? {})) {
    db.set(k, structuredClone(v));
  }
  const writeLog: Array<{ op: 'set' | 'delete'; path: string; data?: Record<string, unknown> }> = [];
  let txCount = 0;

  const makeKey = (col: string, id: string) => `${col}/${id}`;
  const makeRef = (col: string, id: string): MockDocRef => ({ collection: col, id });

  const firestore = {
    collection(col: string) {
      return {
        doc(id: string) {
          const ref = makeRef(col, id);
          return {
            ...ref,
            async get() {
              const found = db.get(makeKey(col, id));
              return {
                exists: found !== undefined,
                id,
                data: () => (found ? structuredClone(found) : undefined),
              };
            },
          };
        },
      };
    },
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      txCount += 1;
      const staged: Array<{ op: 'set' | 'delete'; col: string; id: string; data?: Record<string, unknown> }> = [];
      const tx = {
        async get(ref: MockDocRef) {
          const found = db.get(makeKey(ref.collection, ref.id));
          return {
            exists: found !== undefined,
            id: ref.id,
            data: () => (found ? structuredClone(found) : undefined),
          };
        },
        set(ref: MockDocRef, data: Record<string, unknown>) {
          staged.push({ op: 'set', col: ref.collection, id: ref.id, data: structuredClone(data) });
        },
        delete(ref: MockDocRef) {
          staged.push({ op: 'delete', col: ref.collection, id: ref.id });
        },
      };
      const result = await fn(tx);
      for (const s of staged) {
        const key = makeKey(s.col, s.id);
        if (s.op === 'delete') {
          db.delete(key);
          writeLog.push({ op: 'delete', path: key });
        } else {
          db.set(key, structuredClone(s.data ?? {}));
          writeLog.push({ op: 'set', path: key, data: structuredClone(s.data) });
        }
      }
      return result;
    },
  } as unknown as Firestore;

  return { firestore, db, writeLog, getTxCount: () => txCount };
}

test('Quarantines reminderEvents expected 8 / reconstructed 7 without blocking other sections', () => {
  const sevenReminders = Array.from({ length: 7 }, (_, i) => ({
    reminderId: `REM-${i + 1}`,
    applicationNo: `APP-${i + 1}`,
    createdAt: `2026-12-0${i + 1}T10:00:00.000Z`,
  }));
  const { manifest, shardDocs } = buildAuxFixture({
    reminderEvents: sevenReminders,
    activities: [{ id: 1, action: 'settings_updated' }],
    deletedServiceNames: ['old service'],
  });
  // Exact production mismatch: manifest says 8, shard holds 7
  (manifest.shardRefs as Record<string, { count: number }>).reminderEvents.count = 8;

  // Strict mode (no quarantine opt-in) still throws
  assert.throws(
    () => reconstructShardedBundle(undefined, manifest, shardDocs),
    (err: unknown) =>
      err instanceof FirestorePersistenceError &&
      err.code === 'FIRESTORE_CHUNK_CORRUPT' &&
      err.message.includes('expected 8, reconstructed 7')
  );

  // With both tombstone + log sections opted in, reminderEvents quarantines and others succeed
  const quarantined: ShardedSectionQuarantineRecord[] = [];
  const rebuilt = reconstructShardedBundle(undefined, manifest, shardDocs, {
    manifestCollection: 'masterSettings',
    manifestId: 'erpWorkflowAux',
    shardCollection: 'masterSettingsShards',
    selfHealArraySections: new Set([...SELF_HEAL_TOMBSTONE_SECTIONS, ...SELF_HEAL_LOG_SECTIONS]),
    quarantineCorruptArraySections: new Set([
      ...SELF_HEAL_TOMBSTONE_SECTIONS,
      ...SELF_HEAL_LOG_SECTIONS,
    ]),
    onArraySectionQuarantined: (info) => quarantined.push(info),
  });

  assert.equal((rebuilt.reminderEvents as unknown[]).length, 7);
  assert.deepEqual(rebuilt.activities, [{ id: 1, action: 'settings_updated' }]);
  assert.deepEqual(rebuilt.deletedServiceNames, ['old service']);
  assert.equal(quarantined.length, 1);
  assert.equal(quarantined[0].sectionKey, 'reminderEvents');
  assert.equal(quarantined[0].expectedCount, 8);
  assert.equal(quarantined[0].reconstructedCount, 7);
  assert.equal(quarantined[0].recoveredCount, 7);
});

test('Condition 1: While reminderEvents is quarantined, saves cannot overwrite its manifest ref, shards, or reminderEvent:* docs, or delete any shard/doc', async () => {
  const anchor = {};
  const originalReminderRef = {
    type: 'array',
    shardIds: ['erpWorkflowAux__reminderEvents__0000'],
    count: 8,
    chunkCount: 1,
  };
  const originalActivitiesRef = {
    type: 'array',
    shardIds: ['erpWorkflowAux__activities__0000'],
    count: 1,
    chunkCount: 1,
  };

  setQuarantinedShardedSectionsForTest(
    anchor,
    [
      {
        manifestCollection: 'masterSettings',
        manifestId: 'erpWorkflowAux',
        shardCollection: 'masterSettingsShards',
        sectionKey: 'reminderEvents',
        code: 'FIRESTORE_CHUNK_CORRUPT',
        reason: 'Array item count mismatch for section reminderEvents: expected 8, reconstructed 7.',
        expectedCount: 8,
        reconstructedCount: 7,
        recoveredCount: 7,
        shardIds: ['erpWorkflowAux__reminderEvents__0000'],
        quarantinedAt: '2026-12-25T10:00:00.000Z',
      },
    ],
    {
      reminderEvents: originalReminderRef,
      activities: originalActivitiesRef,
    },
    { version: 3, updatedAt: '2026-12-25T09:00:00.000Z', existed: true }
  );

  const mock = createMockTransactionalFirestore({
    'masterSettings/erpWorkflowAux': {
      manifestId: 'erpWorkflowAux',
      sharded: true,
      shardCollection: 'masterSettingsShards',
      manifestVersion: 3,
      updatedAt: '2026-12-25T09:00:00.000Z',
      shardRefs: {
        reminderEvents: originalReminderRef,
        activities: originalActivitiesRef,
      },
    },
    'masterSettingsShards/erpWorkflowAux__reminderEvents__0000': {
      manifestId: 'erpWorkflowAux',
      sectionKey: 'reminderEvents',
      chunkIndex: 0,
      chunkCount: 1,
      items: [{ reminderId: 'REM-1' }],
    },
    'masterSettings/reminderEvent:REM-1': {
      reminderId: 'REM-1',
      applicationNo: 'APP-1',
    },
  });

  const attemptedOps = [
    // Attempt to overwrite reminderEvents shard with 7 items
    {
      collection: 'masterSettingsShards',
      id: 'erpWorkflowAux__reminderEvents__0000',
      data: {
        manifestId: 'erpWorkflowAux',
        sectionKey: 'reminderEvents',
        chunkIndex: 0,
        chunkCount: 1,
        items: [{ reminderId: 'STALE-OVERWRITE' }],
      },
    },
    // Attempt to delete an orphan reminderEvents shard
    {
      collection: 'masterSettingsShards',
      id: 'erpWorkflowAux__reminderEvents__0001',
      delete: true,
    },
    // Attempt to write a reminderEvent:* companion doc
    {
      collection: 'masterSettings',
      id: 'reminderEvent:REM-NEW',
      data: { reminderId: 'REM-NEW', applicationNo: 'APP-2' },
    },
    // Attempt to delete an existing reminderEvent:* companion doc
    {
      collection: 'masterSettings',
      id: 'reminderEvent:REM-1',
      delete: true,
    },
    // Legitimate update to unrelated activities shard
    {
      collection: 'masterSettingsShards',
      id: 'erpWorkflowAux__activities__0000',
      data: {
        manifestId: 'erpWorkflowAux',
        sectionKey: 'activities',
        chunkIndex: 0,
        chunkCount: 1,
        items: [{ id: 1 }, { id: 2 }],
      },
    },
    // Outgoing manifest tries to shrink reminderEvents count from 8 -> 7
    {
      collection: 'masterSettings',
      id: 'erpWorkflowAux',
      data: {
        manifestId: 'erpWorkflowAux',
        sharded: true,
        shardCollection: 'masterSettingsShards',
        updatedAt: '2026-12-25T10:05:00.000Z',
        shardRefs: {
          reminderEvents: {
            type: 'array',
            shardIds: ['erpWorkflowAux__reminderEvents__0000'],
            count: 7,
            chunkCount: 1,
          },
          activities: {
            type: 'array',
            shardIds: ['erpWorkflowAux__activities__0000'],
            count: 2,
            chunkCount: 1,
          },
        },
      },
    },
  ];

  // Verify guard strips all 4 quarantined ops and preserves manifest ref verbatim
  const guard = applyErpWorkflowAuxQuarantineGuard(anchor, attemptedOps);
  assert.equal(guard.skippedOpKeys.size, 4);
  assert.ok(guard.skippedOpKeys.has('masterSettingsShards/erpWorkflowAux__reminderEvents__0000'));
  assert.ok(guard.skippedOpKeys.has('masterSettingsShards/erpWorkflowAux__reminderEvents__0001'));
  assert.ok(guard.skippedOpKeys.has('masterSettings/reminderEvent:REM-NEW'));
  assert.ok(guard.skippedOpKeys.has('masterSettings/reminderEvent:REM-1'));

  const result = await commitErpWorkflowAuxWithVersionCheck(mock.firestore, anchor, attemptedOps);
  assert.equal(result.committed, true);
  assert.equal(result.newVersion, 4);

  // Confirm zero writes/deletes touched reminderEvents shard or reminderEvent:* docs
  assert.equal(
    mock.writeLog.some((w) => w.path.includes('reminderEvents') || w.path.includes('reminderEvent:')),
    false
  );
  // Original shard and companion doc untouched
  assert.deepEqual(
    mock.db.get('masterSettingsShards/erpWorkflowAux__reminderEvents__0000')?.items,
    [{ reminderId: 'REM-1' }]
  );
  assert.ok(mock.db.has('masterSettings/reminderEvent:REM-1'));
  assert.equal(mock.db.has('masterSettings/reminderEvent:REM-NEW'), false);

  // Saved manifest keeps reminderEvents.count = 8 verbatim while allowing activities.count = 2
  const savedManifest = mock.db.get('masterSettings/erpWorkflowAux')!;
  const savedRefs = savedManifest.shardRefs as Record<string, { count: number }>;
  assert.equal(savedRefs.reminderEvents.count, 8);
  assert.equal(savedRefs.activities.count, 2);
});

test('Condition 2: Optimistic concurrency version check rejects stale/concurrent writers with 409 FIRESTORE_CONFLICT and marks erp dirty', async () => {
  const anchor = {};
  // Instance observed version 5 at hydration time
  setQuarantinedShardedSectionsForTest(
    anchor,
    [],
    {
      reminderEvents: {
        type: 'array',
        shardIds: ['erpWorkflowAux__reminderEvents__0000'],
        count: 8,
        chunkCount: 1,
      },
    },
    { version: 5, updatedAt: '2026-12-25T09:00:00.000Z', existed: true }
  );

  // Remote DB already moved to version 6 (concurrent writer won)
  const mock = createMockTransactionalFirestore({
    'masterSettings/erpWorkflowAux': {
      manifestId: 'erpWorkflowAux',
      sharded: true,
      shardCollection: 'masterSettingsShards',
      manifestVersion: 6,
      updatedAt: '2026-12-25T09:01:00.000Z',
      shardRefs: {
        reminderEvents: {
          type: 'array',
          shardIds: ['erpWorkflowAux__reminderEvents__0000'],
          count: 8,
          chunkCount: 1,
        },
      },
    },
    'masterSettingsShards/erpWorkflowAux__reminderEvents__0000': {
      manifestId: 'erpWorkflowAux',
      sectionKey: 'reminderEvents',
      chunkIndex: 0,
      chunkCount: 1,
      items: Array.from({ length: 8 }, (_, i) => ({ reminderId: `REM-${i + 1}` })),
    },
  });

  const staleOps = [
    {
      collection: 'masterSettingsShards',
      id: 'erpWorkflowAux__reminderEvents__0000',
      data: {
        manifestId: 'erpWorkflowAux',
        sectionKey: 'reminderEvents',
        chunkIndex: 0,
        chunkCount: 1,
        items: Array.from({ length: 7 }, (_, i) => ({ reminderId: `REM-${i + 1}` })),
      },
    },
    {
      collection: 'masterSettings',
      id: 'erpWorkflowAux',
      data: {
        manifestId: 'erpWorkflowAux',
        sharded: true,
        shardCollection: 'masterSettingsShards',
        updatedAt: '2026-12-25T09:02:00.000Z',
        shardRefs: {
          reminderEvents: {
            type: 'array',
            shardIds: ['erpWorkflowAux__reminderEvents__0000'],
            count: 7,
            chunkCount: 1,
          },
        },
      },
    },
  ];

  await assert.rejects(
    () => commitErpWorkflowAuxWithVersionCheck(mock.firestore, anchor, staleOps),
    (err: unknown) =>
      err instanceof FirestorePersistenceError &&
      err.statusCode === 409 &&
      err.code === 'FIRESTORE_CONFLICT'
  );

  // Zero writes happened; remote stayed at v6 with all 8 items
  assert.equal(mock.writeLog.length, 0);
  assert.equal(mock.db.get('masterSettings/erpWorkflowAux')?.manifestVersion, 6);
  assert.equal(
    (mock.db.get('masterSettingsShards/erpWorkflowAux__reminderEvents__0000')?.items as unknown[]).length,
    8
  );
  // Instance marked erp dirty so next request rehydrates
  const consistency = getCacheConsistencyState(anchor);
  assert.ok(consistency.dirtyDomains.includes('erp'));
  assert.equal(consistency.staleInstanceDetected, true);

  // Also test legacy updatedAt conflict when manifestVersion is missing (0)
  const legacyAnchor = {};
  setQuarantinedShardedSectionsForTest(
    legacyAnchor,
    [],
    {},
    { version: 0, updatedAt: '2026-12-25T08:00:00.000Z', existed: true }
  );
  const legacyMock = createMockTransactionalFirestore({
    'masterSettings/erpWorkflowAux': {
      manifestId: 'erpWorkflowAux',
      sharded: true,
      shardCollection: 'masterSettingsShards',
      updatedAt: '2026-12-25T08:05:00.000Z', // changed remotely
      shardRefs: {},
    },
  });
  await assert.rejects(
    () =>
      commitErpWorkflowAuxWithVersionCheck(legacyMock.firestore, legacyAnchor, [
        {
          collection: 'masterSettings',
          id: 'erpWorkflowAux',
          data: {
            manifestId: 'erpWorkflowAux',
            sharded: true,
            shardCollection: 'masterSettingsShards',
            updatedAt: '2026-12-25T08:06:00.000Z',
            shardRefs: {},
          },
        },
      ]),
    (err: unknown) =>
      err instanceof FirestorePersistenceError &&
      err.statusCode === 409 &&
      err.code === 'FIRESTORE_CONFLICT'
  );
  assert.equal(legacyMock.writeLog.length, 0);

  // Matching version commits atomically and bumps version
  const freshAnchor = {};
  setQuarantinedShardedSectionsForTest(
    freshAnchor,
    [],
    {},
    { version: 6, updatedAt: '2026-12-25T09:01:00.000Z', existed: true }
  );
  const freshResult = await commitErpWorkflowAuxWithVersionCheck(
    mock.firestore,
    freshAnchor,
    staleOps
  );
  assert.equal(freshResult.committed, true);
  assert.equal(freshResult.newVersion, 7);
  assert.equal(getObservedAuxManifestMeta(freshAnchor).version, 7);
  assert.equal(mock.db.get('masterSettings/erpWorkflowAux')?.manifestVersion, 7);

  // Pre-commit invariant rejects skewed manifest count vs shard items even when version matches
  await assert.rejects(
    () =>
      commitErpWorkflowAuxWithVersionCheck(mock.firestore, freshAnchor, [
        {
          collection: 'masterSettingsShards',
          id: 'erpWorkflowAux__reminderEvents__0000',
          data: {
            manifestId: 'erpWorkflowAux',
            sectionKey: 'reminderEvents',
            chunkIndex: 0,
            chunkCount: 1,
            items: [{ reminderId: 'ONLY-ONE' }],
          },
        },
        {
          collection: 'masterSettings',
          id: 'erpWorkflowAux',
          data: {
            manifestId: 'erpWorkflowAux',
            sharded: true,
            shardCollection: 'masterSettingsShards',
            shardRefs: {
              reminderEvents: {
                type: 'array',
                shardIds: ['erpWorkflowAux__reminderEvents__0000'],
                count: 5,
                chunkCount: 1,
              },
            },
          },
        },
      ]),
    (err: unknown) =>
      err instanceof FirestorePersistenceError && err.code === 'FIRESTORE_CHUNK_CORRUPT'
  );
});

test('Condition 3: Merging reminderEvent:* docs never brings back deleted reminders', () => {
  const merged = mergeAuxAndMasterRemindersForHydration({
    auxReminderEvents: [
      {
        reminderId: 'REM-LIVE-1',
        applicationNo: 'APP-LIVE',
        createdAt: '2026-12-20T10:00:00.000Z',
        updatedAt: '2026-12-20T10:00:00.000Z',
      },
      {
        reminderId: 'REM-AUX-DEL-APP',
        applicationNo: 'APP-TOMBSTONED',
        createdAt: '2026-12-19T10:00:00.000Z',
      },
    ],
    masterSettingsDocs: [
      // Deleted via deletedApplicationNos
      {
        id: 'reminderEvent:REM-DEL-APP',
        data: {
          reminderId: 'REM-DEL-APP',
          applicationNo: 'APP-TOMBSTONED',
          createdAt: '2026-12-18T10:00:00.000Z',
        },
      },
      // Deleted via phase08 deletedRecords collection (even if missing from deletedApplicationNos)
      {
        id: 'reminderEvent:REM-DEL-RECOVERY',
        data: {
          reminderId: 'REM-DEL-RECOVERY',
          applicationNo: 'APP-IN-DELETED-RECORDS',
          createdAt: '2026-12-17T10:00:00.000Z',
        },
      },
      // Deleted individually via deletedReminderIds
      {
        id: 'reminderEvent:REM-DEL-ID',
        data: {
          reminderId: 'REM-DEL-ID',
          applicationNo: 'APP-LIVE',
          createdAt: '2026-12-16T10:00:00.000Z',
        },
      },
      // Soft-deleted flag on the reminder doc itself
      {
        id: 'reminderEvent:REM-SOFT-DEL',
        data: {
          reminderId: 'REM-SOFT-DEL',
          applicationNo: 'APP-LIVE',
          isDeleted: true,
          createdAt: '2026-12-15T10:00:00.000Z',
        },
      },
      // deletedAt timestamp on the reminder doc itself
      {
        id: 'reminderEvent:REM-DEL-AT',
        data: {
          reminderId: 'REM-DEL-AT',
          applicationNo: 'APP-LIVE',
          deletedAt: '2026-12-21T00:00:00.000Z',
          createdAt: '2026-12-14T10:00:00.000Z',
        },
      },
      // Orphan doc whose applicationNo no longer exists in live applications (blocked while quarantined)
      {
        id: 'reminderEvent:REM-ORPHAN-APP',
        data: {
          reminderId: 'REM-ORPHAN-APP',
          applicationNo: 'APP-MISSING-FROM-LIVE',
          createdAt: '2026-12-13T10:00:00.000Z',
        },
      },
      // Legitimate newer revision of live reminder (should be kept & updated)
      {
        id: 'reminderEvent:REM-LIVE-1',
        data: {
          reminderId: 'REM-LIVE-1',
          applicationNo: 'APP-LIVE',
          _rev: 2,
          createdAt: '2026-12-20T10:00:00.000Z',
          updatedAt: '2026-12-22T10:00:00.000Z',
        },
      },
      // Legitimate live reminder missing from truncated shard (should be recovered)
      {
        id: 'reminderEvent:REM-LIVE-2',
        data: {
          reminderId: 'REM-LIVE-2',
          applicationNo: 'APP-LIVE',
          createdAt: '2026-12-21T10:00:00.000Z',
        },
      },
    ],
    deletedApplicationNos: ['APP-TOMBSTONED'],
    deletedReminderIds: ['REM-DEL-ID'],
    deletedRecordsDocs: [
      {
        id: 'DR-1',
        data: {
          entityType: 'APPLICATION',
          entityId: 'APP-IN-DELETED-RECORDS',
          recoveryStatus: 'PERMANENTLY_DELETED',
        },
      },
      {
        id: 'DR-RESTORED',
        data: {
          entityType: 'APPLICATION',
          entityId: 'APP-LIVE',
          recoveryStatus: 'RESTORED',
        },
      },
    ],
    liveApplicationNos: new Set(['APP-LIVE']),
    isReminderSectionQuarantined: true,
    isDeletedAppsSectionQuarantined: false,
  });

  const ids = merged.map((r) => r.reminderId);
  assert.deepEqual(ids, ['REM-LIVE-2', 'REM-LIVE-1']);
  assert.equal(merged.find((r) => r.reminderId === 'REM-LIVE-1')?._rev, 2);
});

test('Direct-write guard: commitRecordRevisionsAtomic blocks reminder-only writes with 409 SECTION_QUARANTINED and strips reminderEvent:* from mixed writes', async () => {
  const storeBundle = {};
  setQuarantinedShardedSectionsForTest(storeBundle, [
    {
      manifestCollection: 'masterSettings',
      manifestId: 'erpWorkflowAux',
      shardCollection: 'masterSettingsShards',
      sectionKey: 'reminderEvents',
      code: 'FIRESTORE_CHUNK_CORRUPT',
      reason: 'Array item count mismatch for section reminderEvents: expected 8, reconstructed 7.',
      expectedCount: 8,
      reconstructedCount: 7,
      recoveredCount: 7,
      shardIds: ['erpWorkflowAux__reminderEvents__0000'],
      quarantinedAt: '2026-12-25T10:00:00.000Z',
    },
  ]);

  assert.equal(isErpAuxSectionQuarantined(storeBundle, 'reminderEvents'), true);
  assert.equal(isErpAuxSectionQuarantined(storeBundle, 'activities'), false);

  const fakeReq = {
    app: { locals: { storeBundle } },
    headers: {},
    body: {},
  } as unknown as Parameters<typeof commitRecordRevisionsAtomic>[0]['req'];

  // Reminder-only direct write must fail closed with 409 SECTION_QUARANTINED
  await assert.rejects(
    () =>
      commitRecordRevisionsAtomic({
        req: fakeReq,
        actorUserId: 'ADMIN-1',
        entries: [
          {
            collection: 'masterSettings',
            docId: 'reminderEvent:REM-DIRECT',
            record: { reminderId: 'REM-DIRECT', applicationNo: 'APP-1' },
            requireExpectedIfExisting: false,
          },
        ],
      }),
    (err: unknown) =>
      err instanceof FirestorePersistenceError &&
      err.statusCode === 409 &&
      err.code === 'SECTION_QUARANTINED'
  );

  // Mixed application + reminder write still saves the application and strips reminderEvent:*
  const appRecord: Record<string, unknown> = { applicationNo: 'APP-1', status: 'Pending' };
  const remRecord: Record<string, unknown> = { reminderId: 'REM-MIXED', applicationNo: 'APP-1' };
  const saved = await commitRecordRevisionsAtomic({
    req: fakeReq,
    actorUserId: 'ADMIN-1',
    entries: [
      {
        collection: 'applications',
        docId: 'APP-1',
        record: appRecord,
        requireExpectedIfExisting: false,
      },
      {
        collection: 'masterSettings',
        docId: 'reminderEvent:REM-MIXED',
        record: remRecord,
        requireExpectedIfExisting: false,
      },
    ],
  });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].applicationNo, 'APP-1');
  assert.equal(remRecord._rev, undefined);
});
