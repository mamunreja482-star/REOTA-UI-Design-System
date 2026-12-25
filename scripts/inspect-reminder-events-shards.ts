/**
 * Read-only diagnostic script for masterSettings/erpWorkflowAux.reminderEvents
 * and its shards in masterSettingsShards.
 *
 * STRICTLY READ-ONLY: performs only Firestore get() calls.
 * PRIVACY: prints ONLY manifest metadata, shard IDs, counts, and reminderId values.
 *          Never prints customer names, mobiles, messages, amounts, or secrets.
 *
 * Usage (Windows PowerShell from repo root):
 *   $env:FIREBASE_USE_ADC = 'true'
 *   $env:FIREBASE_PROJECT_ID = 'appmuncomputerorg'
 *   npx tsx scripts/inspect-reminder-events-shards.ts
 */
import {
  preloadFirebaseAdminModules,
  requireAdminFirestore,
} from '../server/firebaseAdminDb.js';

interface ShardReport {
  id: string;
  exists: boolean;
  isReferencedByManifest: boolean;
  chunkIndex: number | null;
  chunkCount: number | null;
  itemCount: number;
  reminderIds: string[];
  duplicateReminderIdsInShard: string[];
}

function extractReminderIds(items: unknown): {
  itemCount: number;
  reminderIds: string[];
  duplicates: string[];
} {
  if (!Array.isArray(items)) {
    return { itemCount: 0, reminderIds: [], duplicates: [] };
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const reminderIds: string[] = [];
  for (const raw of items) {
    const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
    const id =
      rec && typeof rec.reminderId === 'string' && rec.reminderId.trim()
        ? rec.reminderId.trim()
        : '<missing-reminderId>';
    reminderIds.push(id);
    if (id !== '<missing-reminderId>') {
      if (seen.has(id)) duplicates.add(id);
      seen.add(id);
    }
  }
  return {
    itemCount: items.length,
    reminderIds,
    duplicates: Array.from(duplicates).sort(),
  };
}

async function main(): Promise<void> {
  await preloadFirebaseAdminModules();
  const db = await requireAdminFirestore('inspect-reminder-events-shards (read-only)');

  // 1. Read manifest doc (read-only)
  const manifestSnap = await db.collection('masterSettings').doc('erpWorkflowAux').get();
  const manifestData = manifestSnap.exists
    ? ((manifestSnap.data() ?? {}) as Record<string, unknown>)
    : null;
  const shardRefs =
    manifestData && typeof manifestData.shardRefs === 'object' && manifestData.shardRefs
      ? (manifestData.shardRefs as Record<string, Record<string, unknown>>)
      : {};
  const remRef = shardRefs.reminderEvents ?? null;
  const manifestCount = typeof remRef?.count === 'number' ? remRef.count : null;
  const manifestChunkCount =
    typeof remRef?.chunkCount === 'number' ? remRef.chunkCount : null;
  const manifestShardIds = Array.isArray(remRef?.shardIds)
    ? remRef!.shardIds.filter((s): s is string => typeof s === 'string')
    : [];
  const referencedSet = new Set(manifestShardIds);

  // 2. Read all masterSettingsShards docs related to reminderEvents (read-only)
  const allShardsSnap = await db.collection('masterSettingsShards').get();
  const seenShardIds = new Set<string>();
  const shards: ShardReport[] = [];

  const shardDocMap = new Map<string, Record<string, unknown>>();
  for (const doc of allShardsSnap.docs) {
    const data = (doc.data() ?? {}) as Record<string, unknown>;
    const matchesSection =
      referencedSet.has(doc.id) ||
      doc.id.startsWith('erpWorkflowAux__reminderEvents__') ||
      (data.manifestId === 'erpWorkflowAux' && data.sectionKey === 'reminderEvents');
    if (matchesSection) {
      shardDocMap.set(doc.id, data);
    }
  }

  for (const sid of manifestShardIds) {
    seenShardIds.add(sid);
    const data = shardDocMap.get(sid);
    if (!data) {
      shards.push({
        id: sid,
        exists: false,
        isReferencedByManifest: true,
        chunkIndex: null,
        chunkCount: null,
        itemCount: 0,
        reminderIds: [],
        duplicateReminderIdsInShard: [],
      });
      continue;
    }
    const extracted = extractReminderIds(data.items);
    shards.push({
      id: sid,
      exists: true,
      isReferencedByManifest: true,
      chunkIndex: typeof data.chunkIndex === 'number' ? data.chunkIndex : null,
      chunkCount: typeof data.chunkCount === 'number' ? data.chunkCount : null,
      itemCount: extracted.itemCount,
      reminderIds: extracted.reminderIds,
      duplicateReminderIdsInShard: extracted.duplicates,
    });
  }

  for (const [sid, data] of shardDocMap.entries()) {
    if (seenShardIds.has(sid)) continue;
    const extracted = extractReminderIds(data.items);
    shards.push({
      id: sid,
      exists: true,
      isReferencedByManifest: false,
      chunkIndex: typeof data.chunkIndex === 'number' ? data.chunkIndex : null,
      chunkCount: typeof data.chunkCount === 'number' ? data.chunkCount : null,
      itemCount: extracted.itemCount,
      reminderIds: extracted.reminderIds,
      duplicateReminderIdsInShard: extracted.duplicates,
    });
  }

  // 3. Cross-check dual-written masterSettings/reminderEvent:* IDs (read-only, IDs only)
  const masterPrefix = 'reminderEvent:';
  const masterSnap = await db
    .collection('masterSettings')
    .where('__name__', '>=', masterPrefix)
    .where('__name__', '<', `${masterPrefix}\uf8ff`)
    .get()
    .catch(async () => db.collection('masterSettings').get());
  const individualReminderIds: string[] = [];
  for (const doc of masterSnap.docs) {
    if (!doc.id.startsWith(masterPrefix)) continue;
    const data = (doc.data() ?? {}) as Record<string, unknown>;
    const rid =
      typeof data.reminderId === 'string' && data.reminderId.trim()
        ? data.reminderId.trim()
        : doc.id.slice(masterPrefix.length);
    individualReminderIds.push(rid);
  }
  individualReminderIds.sort();

  const referencedShards = shards.filter((s) => s.isReferencedByManifest);
  const totalReconstructedItems = referencedShards.reduce((sum, s) => sum + s.itemCount, 0);
  const globalSeen = new Set<string>();
  const globalDupes = new Set<string>();
  for (const s of referencedShards) {
    for (const id of s.reminderIds) {
      if (id === '<missing-reminderId>') continue;
      if (globalSeen.has(id)) globalDupes.add(id);
      globalSeen.add(id);
    }
  }
  const individualSet = new Set(individualReminderIds);

  const report = {
    readOnly: true,
    checkedAt: new Date().toISOString(),
    manifest: {
      path: 'masterSettings/erpWorkflowAux',
      exists: manifestSnap.exists,
      updatedAt: typeof manifestData?.updatedAt === 'string' ? manifestData.updatedAt : null,
      reminderEvents: {
        type: typeof remRef?.type === 'string' ? remRef.type : null,
        count: manifestCount,
        chunkCount: manifestChunkCount,
        shardIds: manifestShardIds,
      },
    },
    referencedShards,
    orphanShards: shards.filter((s) => !s.isReferencedByManifest),
    summary: {
      totalReconstructedItems,
      manifestCount,
      delta: manifestCount === null ? null : totalReconstructedItems - manifestCount,
      uniqueReminderIdsInShards: globalSeen.size,
      duplicateReminderIdsAcrossShards: Array.from(globalDupes).sort(),
      individualMasterDocsCount: individualReminderIds.length,
      individualReminderIds,
      onlyInIndividualDocs: individualReminderIds.filter((id) => !globalSeen.has(id)),
      onlyInShards: Array.from(globalSeen).filter((id) => !individualSet.has(id)).sort(),
    },
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(
    'Inspection failed:',
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
});
