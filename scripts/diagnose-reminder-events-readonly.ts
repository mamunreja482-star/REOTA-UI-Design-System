/**
 * STRICTLY READ-ONLY diagnostic script for masterSettings/erpWorkflowAux.reminderEvents,
 * its chunks in masterSettingsShards, dual-written masterSettings/reminderEvent:* docs,
 * and tombstone sections (deletedApplicationNos, deletedServiceNames, deletedCategoryCodes,
 * deletedSubcategoryCodes, plus counts of deleted_services & erp_customer_tombstones).
 *
 * SAFETY GUARANTEES:
 * - READ-ONLY: executes ONLY Firestore .get() calls. Never writes, updates, or deletes.
 * - PRIVACY: prints ONLY document IDs, counts, timestamps, reminderId, applicationNo,
 *   kind, and deliveryStatus. Never prints customer names, mobiles, messages, amounts, or secrets.
 *
 * Usage (Windows PowerShell from project root):
 *   Set-Location "C:\Users\Mamun\OneDrive\Desktop\MUN COMPUTER ERP\reota-ui-design-system"
 *   $env:FIREBASE_USE_ADC = 'true'
 *   $env:FIREBASE_PROJECT_ID = 'appmuncomputerorg'
 *   npx tsx scripts/diagnose-reminder-events-readonly.ts
 */
import {
  preloadFirebaseAdminModules,
  requireAdminFirestore,
} from '../server/firebaseAdminDb.js';

const TOMBSTONE_SECTIONS = [
  'deletedServiceNames',
  'deletedCategoryCodes',
  'deletedSubcategoryCodes',
  'deletedApplicationNos',
] as const;

interface SafeReminderSummary {
  reminderId: string;
  applicationNo: string | null;
  kind: string | null;
  deliveryStatus: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  applicationTombstoned: boolean;
}

interface ShardManifestRef {
  type?: string;
  count?: number;
  chunkCount?: number;
  shardIds?: string[];
  totalBytes?: number;
}

function toIsoTimestamp(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const fn = (value as { toDate?: () => Date }).toDate;
    if (typeof fn === 'function') {
      try {
        return fn.call(value).toISOString();
      } catch {
        return null;
      }
    }
  }
  return null;
}

function toSafeReminder(
  raw: unknown,
  fallbackId: string,
  deletedAppSet: Set<string>
): SafeReminderSummary {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const reminderId =
    typeof rec.reminderId === 'string' && rec.reminderId.trim()
      ? rec.reminderId.trim()
      : fallbackId;
  const applicationNo =
    typeof rec.applicationNo === 'string' && rec.applicationNo.trim()
      ? rec.applicationNo.trim()
      : null;
  return {
    reminderId,
    applicationNo,
    kind: typeof rec.kind === 'string' ? rec.kind : null,
    deliveryStatus: typeof rec.deliveryStatus === 'string' ? rec.deliveryStatus : null,
    createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : null,
    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : null,
    applicationTombstoned: applicationNo ? deletedAppSet.has(applicationNo) : false,
  };
}

async function main(): Promise<void> {
  await preloadFirebaseAdminModules();
  const db = await requireAdminFirestore('diagnose-reminder-events-readonly');

  // 1. Read manifest doc (read-only)
  const manifestSnap = await db.collection('masterSettings').doc('erpWorkflowAux').get();
  const manifestData = manifestSnap.exists
    ? ((manifestSnap.data() ?? {}) as Record<string, unknown>)
    : null;
  const shardRefs =
    manifestData && typeof manifestData.shardRefs === 'object' && manifestData.shardRefs
      ? (manifestData.shardRefs as Record<string, ShardManifestRef>)
      : {};

  // 2. Read all masterSettingsShards (read-only)
  const allShardsSnap = await db.collection('masterSettingsShards').get();
  const shardMap = new Map<
    string,
    { id: string; data: Record<string, unknown>; firestoreUpdateTime: string | null }
  >();
  for (const doc of allShardsSnap.docs) {
    shardMap.set(doc.id, {
      id: doc.id,
      data: (doc.data() ?? {}) as Record<string, unknown>,
      firestoreUpdateTime: toIsoTimestamp(
        (doc as unknown as { updateTime?: unknown }).updateTime
      ),
    });
  }

  // 3. Inspect all 4 tombstone sections first so deletedApplicationNos is available for cross-checking
  const tombstones: Record<
    string,
    {
      manifestExpected: number | null;
      manifestChunkCount: number | null;
      manifestShardIds: string[];
      referencedItemsCount: number;
      orphanShardIds: string[];
      delta: number | null;
      sampleItems: string[];
    }
  > = {};
  const deletedAppSet = new Set<string>();

  for (const sectionKey of TOMBSTONE_SECTIONS) {
    const ref = shardRefs[sectionKey] ?? {};
    const manifestShardIds = Array.isArray(ref.shardIds)
      ? ref.shardIds.filter((s): s is string => typeof s === 'string')
      : [];
    const refSet = new Set(manifestShardIds);
    const items: string[] = [];

    for (const sid of manifestShardIds) {
      const sDoc = shardMap.get(sid);
      if (sDoc && Array.isArray(sDoc.data.items)) {
        for (const v of sDoc.data.items) {
          if (typeof v === 'string') items.push(v);
        }
      }
    }

    const orphanShardIds: string[] = [];
    for (const [sid, sDoc] of shardMap.entries()) {
      const belongs =
        sid.startsWith(`erpWorkflowAux__${sectionKey}__`) ||
        (sDoc.data.manifestId === 'erpWorkflowAux' && sDoc.data.sectionKey === sectionKey);
      if (belongs && !refSet.has(sid)) {
        orphanShardIds.push(sid);
      }
    }

    if (sectionKey === 'deletedApplicationNos') {
      for (const appNo of items) deletedAppSet.add(appNo);
    }

    const manifestExpected = typeof ref.count === 'number' ? ref.count : null;
    tombstones[sectionKey] = {
      manifestExpected,
      manifestChunkCount: typeof ref.chunkCount === 'number' ? ref.chunkCount : null,
      manifestShardIds,
      referencedItemsCount: items.length,
      orphanShardIds: orphanShardIds.sort(),
      delta: manifestExpected === null ? null : items.length - manifestExpected,
      sampleItems: sectionKey === 'deletedApplicationNos' ? items.sort() : items.slice(0, 20),
    };
  }

  // 4. Inspect reminderEvents shards (referenced + orphan)
  const remRef = shardRefs.reminderEvents ?? {};
  const remShardIds = Array.isArray(remRef.shardIds)
    ? remRef.shardIds.filter((s): s is string => typeof s === 'string')
    : [];
  const remRefSet = new Set(remShardIds);

  const referencedShards: Array<{
    id: string;
    exists: boolean;
    chunkIndex: number | null;
    chunkCount: number | null;
    firestoreUpdateTime: string | null;
    itemCount: number;
    items: SafeReminderSummary[];
  }> = [];
  const shardRemindersById = new Map<string, SafeReminderSummary[]>();
  const duplicateShardIds: string[] = [];

  for (const sid of remShardIds) {
    const sDoc = shardMap.get(sid);
    if (!sDoc) {
      referencedShards.push({
        id: sid,
        exists: false,
        chunkIndex: null,
        chunkCount: null,
        firestoreUpdateTime: null,
        itemCount: 0,
        items: [],
      });
      continue;
    }
    const rawItems = Array.isArray(sDoc.data.items) ? sDoc.data.items : [];
    const safeItems = rawItems.map((it, idx) =>
      toSafeReminder(it, `<missing-id-${idx}>`, deletedAppSet)
    );
    for (const item of safeItems) {
      const list = shardRemindersById.get(item.reminderId) ?? [];
      list.push(item);
      shardRemindersById.set(item.reminderId, list);
      if (list.length > 1 && !duplicateShardIds.includes(item.reminderId)) {
        duplicateShardIds.push(item.reminderId);
      }
    }
    referencedShards.push({
      id: sid,
      exists: true,
      chunkIndex: typeof sDoc.data.chunkIndex === 'number' ? sDoc.data.chunkIndex : null,
      chunkCount: typeof sDoc.data.chunkCount === 'number' ? sDoc.data.chunkCount : null,
      firestoreUpdateTime: sDoc.firestoreUpdateTime,
      itemCount: safeItems.length,
      items: safeItems,
    });
  }

  const orphanReminderShards: Array<{
    id: string;
    chunkIndex: number | null;
    chunkCount: number | null;
    firestoreUpdateTime: string | null;
    itemCount: number;
    items: SafeReminderSummary[];
  }> = [];
  for (const [sid, sDoc] of shardMap.entries()) {
    const belongs =
      sid.startsWith('erpWorkflowAux__reminderEvents__') ||
      (sDoc.data.manifestId === 'erpWorkflowAux' && sDoc.data.sectionKey === 'reminderEvents');
    if (!belongs || remRefSet.has(sid)) continue;
    const rawItems = Array.isArray(sDoc.data.items) ? sDoc.data.items : [];
    orphanReminderShards.push({
      id: sid,
      chunkIndex: typeof sDoc.data.chunkIndex === 'number' ? sDoc.data.chunkIndex : null,
      chunkCount: typeof sDoc.data.chunkCount === 'number' ? sDoc.data.chunkCount : null,
      firestoreUpdateTime: sDoc.firestoreUpdateTime,
      itemCount: rawItems.length,
      items: rawItems.map((it, idx) => toSafeReminder(it, `<missing-id-${idx}>`, deletedAppSet)),
    });
  }

  // 5. Read dual-written masterSettings/reminderEvent:* docs (read-only)
  const masterPrefix = 'reminderEvent:';
  const masterRemSnap = await db
    .collection('masterSettings')
    .where('__name__', '>=', masterPrefix)
    .where('__name__', '<', `${masterPrefix}\uf8ff`)
    .get()
    .catch(async () => db.collection('masterSettings').get());

  const individualDocs: Array<{
    docId: string;
    firestoreUpdateTime: string | null;
    summary: SafeReminderSummary;
  }> = [];
  const individualById = new Map<string, SafeReminderSummary>();

  for (const doc of masterRemSnap.docs) {
    if (!doc.id.startsWith(masterPrefix)) continue;
    const summary = toSafeReminder(
      doc.data(),
      doc.id.slice(masterPrefix.length),
      deletedAppSet
    );
    individualById.set(summary.reminderId, summary);
    individualDocs.push({
      docId: doc.id,
      firestoreUpdateTime: toIsoTimestamp(
        (doc as unknown as { updateTime?: unknown }).updateTime
      ),
      summary,
    });
  }

  // 6. Check which missing reminder's applicationNo still exists in applications (read-only)
  const missingFromShards = Array.from(individualById.values()).filter(
    (rec) => !shardRemindersById.has(rec.reminderId)
  );
  const onlyInShards = Array.from(shardRemindersById.keys())
    .filter((id) => !individualById.has(id))
    .sort();

  const missingItemAppCheck: Record<string, { applicationExistsInFirestore: boolean; tombstoned: boolean }> = {};
  for (const missing of missingFromShards) {
    if (!missing.applicationNo) continue;
    const appSnap = await db.collection('applications').doc(missing.applicationNo).get();
    missingItemAppCheck[missing.applicationNo] = {
      applicationExistsInFirestore: appSnap.exists,
      tombstoned: deletedAppSet.has(missing.applicationNo),
    };
  }

  // 7. Read-only counts of auxiliary tombstone collections
  const [deletedServicesSnap, customerTombstonesSnap] = await Promise.all([
    db.collection('deleted_services').get(),
    db.collection('erp_customer_tombstones').get(),
  ]);

  // 8. Check all other erpWorkflowAux section counts for hidden mismatches
  const allSectionChecks: Array<{
    sectionKey: string;
    type: string | null;
    expectedCount: number | null;
    reconstructedCount: number | null;
    mismatch: boolean;
  }> = [];
  for (const [key, ref] of Object.entries(shardRefs)) {
    if (ref?.type !== 'array') {
      allSectionChecks.push({
        sectionKey: key,
        type: ref?.type ?? null,
        expectedCount: null,
        reconstructedCount: null,
        mismatch: false,
      });
      continue;
    }
    const ids = Array.isArray(ref.shardIds) ? ref.shardIds : [];
    const total = ids.reduce((sum, sid) => {
      const sDoc = shardMap.get(sid);
      return sum + (sDoc && Array.isArray(sDoc.data.items) ? sDoc.data.items.length : 0);
    }, 0);
    const exp = typeof ref.count === 'number' ? ref.count : null;
    allSectionChecks.push({
      sectionKey: key,
      type: 'array',
      expectedCount: exp,
      reconstructedCount: total,
      mismatch: exp !== null && total !== exp,
    });
  }

  const totalReconstructed = referencedShards.reduce((sum, s) => sum + s.itemCount, 0);
  const manifestExpected = typeof remRef.count === 'number' ? remRef.count : null;

  const report = {
    readOnly: true,
    checkedAt: new Date().toISOString(),
    manifest: {
      path: 'masterSettings/erpWorkflowAux',
      exists: manifestSnap.exists,
      updatedAt: typeof manifestData?.updatedAt === 'string' ? manifestData.updatedAt : null,
      repairedAt: typeof manifestData?.repairedAt === 'string' ? manifestData.repairedAt : null,
      repairedBy: typeof manifestData?.repairedBy === 'string' ? manifestData.repairedBy : null,
      firestoreUpdateTime: toIsoTimestamp(
        (manifestSnap as unknown as { updateTime?: unknown }).updateTime
      ),
      reminderEventsRef: {
        type: typeof remRef.type === 'string' ? remRef.type : null,
        count: manifestExpected,
        chunkCount: typeof remRef.chunkCount === 'number' ? remRef.chunkCount : null,
        shardIds: remShardIds,
      },
    },
    reminderEvents: {
      manifestExpected,
      reconstructedFromReferencedShards: totalReconstructed,
      delta: manifestExpected === null ? null : totalReconstructed - manifestExpected,
      uniqueIdsInReferencedShards: shardRemindersById.size,
      duplicateReminderIdsInShards: duplicateShardIds.sort(),
      referencedShards,
      orphanReminderShards,
      individualMasterDocsCount: individualDocs.length,
      individualMasterDocs: individualDocs.sort((a, b) => a.docId.localeCompare(b.docId)),
      missingFromShards,
      onlyInShards,
      missingItemApplicationCheck: missingItemAppCheck,
    },
    tombstones: {
      auxSections: tombstones,
      deletedServicesCollectionCount: deletedServicesSnap.size,
      erpCustomerTombstonesCollectionCount: customerTombstonesSnap.size,
    },
    allErpWorkflowAuxSectionHealth: allSectionChecks,
    mismatchSections: allSectionChecks.filter((s) => s.mismatch),
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(
    'Read-only diagnosis failed:',
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
});
