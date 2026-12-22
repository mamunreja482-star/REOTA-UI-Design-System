import crypto from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import {
  formatUniversalRef,
  getAsiaKolkataTimestampParts,
  parseUniversalRef,
  type RefPrefixEntry,
} from '../shared/referenceRegistry.js';
import {
  FirestorePersistenceError,
  getFirebaseAdminFirestore,
} from './firebaseAdminDb.js';
import type {
  AllocatedUniversalRef,
  FirestoreRefCreateRecordOptions,
  FirestoreRefStoreAdapter,
  UniversalRefAllocationOptions,
} from './referenceEngine.js';

export const REF_COUNTERS_COLLECTION = 'ref_counters';
export const REF_IDEMPOTENCY_COLLECTION = 'ref_idempotency_keys';

export interface RefCounterDoc {
  prefix: string;
  recordType: string;
  /** Decimal BigInt string so serials auto-expand past 9 digits without JS Number precision loss. */
  lastSerial: string;
  lastReferenceNo: string;
  gapless: boolean;
  updatedAtIst: string;
  updatedAt: string;
  actorUserId?: string;
}

export interface RefIdempotencyDoc {
  prefix: string;
  recordType: string;
  keyHash: string;
  referenceNo: string;
  serial: string;
  fy: string;
  createdAtIst: string;
  gapless: boolean;
  actorUserId?: string;
  createdAt: string;
}

export type FirestoreProvider = () => Firestore | null;

/**
 * Deterministic, collision-safe, Firestore-ID-safe document key scoped by prefix + idempotencyKey.
 * Raw idempotencyKey is hashed so arbitrary characters/lengths or sensitive tokens never hit Firestore.
 */
export function buildRefIdempotencyDocId(prefix: string, idempotencyKey: string): string {
  const cleanPrefix = String(prefix || '').trim().toUpperCase();
  const cleanKey = String(idempotencyKey || '').trim();
  return crypto.createHash('sha256').update(`${cleanPrefix}::${cleanKey}`, 'utf8').digest('hex');
}

/**
 * Deeply strips undefined properties before writing documents inside a Firestore transaction,
 * since Firestore Admin SDK rejects undefined field values.
 */
export function stripUndefinedForFirestore<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedForFirestore(item)) as unknown as T;
  }
  if (typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedForFirestore(v);
      }
    }
    return out as T;
  }
  return value;
}

function parseCounterSerialFailClosed(prefix: string, raw: unknown): bigint {
  if (raw === undefined || raw === null) {
    return 0n;
  }
  const str = typeof raw === 'bigint' ? raw.toString() : String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new FirestorePersistenceError(
      `Corrupt universal reference counter for prefix "${prefix}". Allocation aborted (fail-closed; counter will NOT reset).`,
      500,
      'REFERENCE_COUNTER_CORRUPT'
    );
  }
  return BigInt(str);
}

function requireTransactionalFirestore(getDb: FirestoreProvider, prefix: string): Firestore {
  const db = getDb();
  if (!db || typeof (db as { runTransaction?: unknown }).runTransaction !== 'function') {
    throw new FirestorePersistenceError(
      `Authoritative Firestore transaction store is unavailable for universal reference prefix "${prefix}". In-memory and Date.now() fallbacks are disabled.`,
      503,
      'REFERENCE_STORE_UNAVAILABLE'
    );
  }
  return db;
}

function parseReplayDoc(
  entry: RefPrefixEntry,
  docId: string,
  data: Record<string, unknown> | undefined
): AllocatedUniversalRef {
  const refNo = typeof data?.referenceNo === 'string' ? data.referenceNo.trim() : '';
  const parsed = parseUniversalRef(refNo);
  if (!parsed || parsed.prefix !== entry.prefix) {
    throw new FirestorePersistenceError(
      `Corrupt universal reference idempotency record "${docId}" for prefix "${entry.prefix}".`,
      500,
      'REFERENCE_IDEMPOTENCY_CORRUPT'
    );
  }
  return {
    referenceNo: parsed.raw,
    prefix: entry.prefix,
    recordType: entry.recordType,
    serial: parsed.serial,
    fy: typeof data?.fy === 'string' && data.fy ? data.fy : getAsiaKolkataTimestampParts().fy,
    createdAtIst:
      typeof data?.createdAtIst === 'string' && data.createdAtIst
        ? data.createdAtIst
        : getAsiaKolkataTimestampParts().isoIst,
    gapless: entry.gapless,
    idempotentReplay: true,
  };
}

function buildNextAllocation(
  entry: RefPrefixEntry,
  currentSerial: bigint,
  date: Date,
  idempotencyKey?: string,
  actorUserId?: string
): {
  ref: AllocatedUniversalRef;
  counterDoc: RefCounterDoc;
  idempDoc: RefIdempotencyDoc | null;
} {
  const nextSerial = currentSerial + 1n;
  const referenceNo = formatUniversalRef(entry.prefix, nextSerial);
  const parsed = parseUniversalRef(referenceNo);
  if (!parsed || parsed.prefix !== entry.prefix) {
    throw new FirestorePersistenceError(
      `Generated invalid universal reference "${referenceNo}" for prefix "${entry.prefix}".`,
      500,
      'REFERENCE_GENERATION_INVALID'
    );
  }
  const parts = getAsiaKolkataTimestampParts(date);
  const nowUtc = date.toISOString();
  const cleanKey = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
  const actor = typeof actorUserId === 'string' && actorUserId.trim() ? actorUserId.trim() : undefined;

  const ref: AllocatedUniversalRef = {
    referenceNo: parsed.raw,
    prefix: entry.prefix,
    recordType: entry.recordType,
    serial: parsed.serial,
    fy: parts.fy,
    createdAtIst: parts.isoIst,
    gapless: entry.gapless,
    ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
    idempotentReplay: false,
  };

  const counterDoc: RefCounterDoc = {
    prefix: entry.prefix,
    recordType: entry.recordType,
    lastSerial: nextSerial.toString(),
    lastReferenceNo: parsed.raw,
    gapless: entry.gapless,
    updatedAtIst: parts.isoIst,
    updatedAt: nowUtc,
    ...(actor ? { actorUserId: actor } : {}),
  };

  const idempDoc: RefIdempotencyDoc | null = cleanKey
    ? {
        prefix: entry.prefix,
        recordType: entry.recordType,
        keyHash: buildRefIdempotencyDocId(entry.prefix, cleanKey),
        referenceNo: parsed.raw,
        serial: parsed.serial,
        fy: parts.fy,
        createdAtIst: parts.isoIst,
        gapless: entry.gapless,
        ...(actor ? { actorUserId: actor } : {}),
        createdAt: nowUtc,
      }
    : null;

  return { ref, counterDoc, idempDoc };
}

/**
 * Multi-instance-safe, fail-closed Firestore transaction adapter for UniversalReferenceEngine.
 *
 * Collections used (isolated from legacy sequences/docSequence MCC/MCA/MCR counters):
 *   - ref_counters/{PREFIX}
 *   - ref_idempotency_keys/{sha256(PREFIX::idempotencyKey)}
 *
 * Both collections already have `allow read, write: if false;` in firestore.rules
 * (server-side Admin SDK only; direct client access denied).
 */
export function createFirestoreReferenceAdapter(
  getDb: FirestoreProvider = () => getFirebaseAdminFirestore()
): FirestoreRefStoreAdapter {
  return {
    getFirestore: () => getDb(),
    async allocateInTransaction(
      entry: RefPrefixEntry,
      opts: Required<Pick<UniversalRefAllocationOptions, 'date'>> &
        Pick<UniversalRefAllocationOptions, 'idempotencyKey' | 'actorUserId' | 'minSerial'>
    ): Promise<AllocatedUniversalRef> {
      const db = requireTransactionalFirestore(getDb, entry.prefix);
      const cleanKey = typeof opts.idempotencyKey === 'string' ? opts.idempotencyKey.trim() : '';
      const counterRef = db.collection(REF_COUNTERS_COLLECTION).doc(entry.prefix);
      const idempRef = cleanKey
        ? db
            .collection(REF_IDEMPOTENCY_COLLECTION)
            .doc(buildRefIdempotencyDocId(entry.prefix, cleanKey))
        : null;

      return db.runTransaction(async (tx: Transaction) => {
        const [idempSnap, counterSnap] = await Promise.all([
          idempRef ? tx.get(idempRef) : Promise.resolve(null),
          tx.get(counterRef),
        ]);

        if (idempSnap?.exists) {
          const replay = parseReplayDoc(
            entry,
            idempRef!.id,
            idempSnap.data() as Record<string, unknown> | undefined
          );
          return cleanKey ? { ...replay, idempotencyKey: cleanKey } : replay;
        }

        const currentSerial = counterSnap.exists
          ? parseCounterSerialFailClosed(
              entry.prefix,
              (counterSnap.data() as Record<string, unknown> | undefined)?.lastSerial
            )
          : 0n;
        const baseSerial =
          opts.minSerial && opts.minSerial > currentSerial ? opts.minSerial : currentSerial;

        const { ref, counterDoc, idempDoc } = buildNextAllocation(
          entry,
          baseSerial,
          opts.date,
          cleanKey || undefined,
          opts.actorUserId
        );

        tx.set(counterRef, counterDoc);
        if (idempRef && idempDoc) {
          tx.set(idempRef, idempDoc);
        }
        return ref;
      });
    },

    async createRecordInTransaction<TData extends Record<string, unknown>, TResult>(
      entry: RefPrefixEntry,
      data: TData,
      persistInTx: (
        tx: unknown,
        payload: TData & {
          referenceNo: string;
          refFy: string;
          refCreatedAtIst: string;
          companionRefs?: Record<string, AllocatedUniversalRef>;
        },
        ref: AllocatedUniversalRef,
        companionRefs?: Record<string, AllocatedUniversalRef>
      ) => Promise<TResult> | TResult,
      opts: FirestoreRefCreateRecordOptions<TResult>
    ): Promise<{
      ref: AllocatedUniversalRef;
      companionRefs?: Record<string, AllocatedUniversalRef>;
      record: TResult;
    }> {
      const db = requireTransactionalFirestore(getDb, entry.prefix);
      const cleanKey = typeof opts.idempotencyKey === 'string' ? opts.idempotencyKey.trim() : '';
      const counterRef = db.collection(REF_COUNTERS_COLLECTION).doc(entry.prefix);
      const idempRef = cleanKey
        ? db
            .collection(REF_IDEMPOTENCY_COLLECTION)
            .doc(buildRefIdempotencyDocId(entry.prefix, cleanKey))
        : null;

      const companions = (opts.companionAllocations ?? []).map((comp) => {
        const compKey = typeof comp.idempotencyKey === 'string' ? comp.idempotencyKey.trim() : '';
        return {
          entry: comp.entry,
          cleanKey: compKey,
          counterRef: db.collection(REF_COUNTERS_COLLECTION).doc(comp.entry.prefix),
          idempRef: compKey
            ? db
                .collection(REF_IDEMPOTENCY_COLLECTION)
                .doc(buildRefIdempotencyDocId(comp.entry.prefix, compKey))
            : null,
        };
      });

      return db.runTransaction(async (tx: Transaction) => {
        // 1. Always read primary + companion idempotency & counter docs BEFORE any writes.
        const [idempSnap, counterSnap, ...companionSnaps] = await Promise.all([
          idempRef ? tx.get(idempRef) : Promise.resolve(null),
          tx.get(counterRef),
          ...companions.flatMap((c) => [
            c.idempRef ? tx.get(c.idempRef) : Promise.resolve(null),
            tx.get(c.counterRef),
          ]),
        ]);

        // 2. Repeated request with same idempotencyKey -> return exact existing reference(s) without incrementing.
        if (idempSnap?.exists) {
          const replayBase = parseReplayDoc(
            entry,
            idempRef!.id,
            idempSnap.data() as Record<string, unknown> | undefined
          );
          const replayRef = cleanKey ? { ...replayBase, idempotencyKey: cleanKey } : replayBase;
          let replayCompanions: Record<string, AllocatedUniversalRef> | undefined;
          if (companions.length > 0) {
            replayCompanions = {};
            for (let i = 0; i < companions.length; i += 1) {
              const comp = companions[i];
              const compIdempSnap = companionSnaps[i * 2];
              if (compIdempSnap?.exists && comp.idempRef) {
                const cBase = parseReplayDoc(
                  comp.entry,
                  comp.idempRef.id,
                  compIdempSnap.data() as Record<string, unknown> | undefined
                );
                replayCompanions[comp.entry.prefix] = comp.cleanKey
                  ? { ...cBase, idempotencyKey: comp.cleanKey }
                  : cBase;
              }
            }
          }
          const record = opts.onReplay
            ? await opts.onReplay(tx, replayRef, replayCompanions)
            : (undefined as unknown as TResult);
          return {
            ref: replayRef,
            ...(replayCompanions ? { companionRefs: replayCompanions } : {}),
            record,
          };
        }

        // 3. Monotonic BigInt serial increment (fail-closed if corrupt) for primary + companions.
        const currentSerial = counterSnap.exists
          ? parseCounterSerialFailClosed(
              entry.prefix,
              (counterSnap.data() as Record<string, unknown> | undefined)?.lastSerial
            )
          : 0n;

        const { ref, counterDoc, idempDoc } = buildNextAllocation(
          entry,
          currentSerial,
          opts.date,
          cleanKey || undefined,
          opts.actorUserId
        );

        const companionRefs: Record<string, AllocatedUniversalRef> = {};
        const companionWrites: Array<{
          counterRef: typeof counterRef;
          counterDoc: RefCounterDoc;
          idempRef: typeof idempRef;
          idempDoc: RefIdempotencyDoc | null;
        }> = [];
        for (let i = 0; i < companions.length; i += 1) {
          const comp = companions[i];
          const compIdempSnap = companionSnaps[i * 2];
          const compCounterSnap = companionSnaps[i * 2 + 1];
          if (compIdempSnap?.exists && comp.idempRef) {
            const cBase = parseReplayDoc(
              comp.entry,
              comp.idempRef.id,
              compIdempSnap.data() as Record<string, unknown> | undefined
            );
            companionRefs[comp.entry.prefix] = comp.cleanKey
              ? { ...cBase, idempotencyKey: comp.cleanKey }
              : cBase;
            continue;
          }
          const cSerial = compCounterSnap?.exists
            ? parseCounterSerialFailClosed(
                comp.entry.prefix,
                (compCounterSnap.data() as Record<string, unknown> | undefined)?.lastSerial
              )
            : 0n;
          const built = buildNextAllocation(
            comp.entry,
            cSerial,
            opts.date,
            comp.cleanKey || undefined,
            opts.actorUserId
          );
          companionRefs[comp.entry.prefix] = built.ref;
          companionWrites.push({
            counterRef: comp.counterRef,
            counterDoc: built.counterDoc,
            idempRef: comp.idempRef,
            idempDoc: built.idempDoc,
          });
        }
        const hasCompanions = companions.length > 0;

        // 4. Execute caller persistence INSIDE the same transaction BEFORE committing counter/idemp writes.
        //    If persistInTx throws, Firestore rolls back everything -> ZERO gaps, ZERO orphan numbers.
        const record = await persistInTx(
          tx,
          {
            ...data,
            referenceNo: ref.referenceNo,
            refFy: ref.fy,
            refCreatedAtIst: ref.createdAtIst,
            ...(hasCompanions ? { companionRefs } : {}),
          },
          ref,
          hasCompanions ? companionRefs : undefined
        );

        // 5. Commit primary + companion counters and idempotency keys atomically with the caller's record.
        tx.set(counterRef, counterDoc);
        if (idempRef && idempDoc) {
          tx.set(idempRef, idempDoc);
        }
        for (const cw of companionWrites) {
          tx.set(cw.counterRef, cw.counterDoc);
          if (cw.idempRef && cw.idempDoc) {
            tx.set(cw.idempRef, cw.idempDoc);
          }
        }

        return {
          ref,
          ...(hasCompanions ? { companionRefs } : {}),
          record,
        };
      });
    },
  };
}
