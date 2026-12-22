import type { Firestore } from 'firebase-admin/firestore';
import { createFirestoreReferenceAdapter } from '../server/referenceFirestoreAdapter.js';
import type { Phase03Store } from '../server/phase03Store.js';

export interface MockDocEntry {
  version: number;
  data: Record<string, unknown>;
}

export interface MockTransactionalFirestore {
  db: Firestore;
  getDoc: (col: string, id: string) => Record<string, unknown> | undefined;
  setDoc: (col: string, id: string, data: Record<string, unknown>) => void;
  getCollectionDocs: (col: string) => Array<{ id: string; data: Record<string, unknown> }>;
  getTxAttempts: () => number;
  reset: () => void;
}

/**
 * Shared test-only transactional in-memory mock Firestore for UniversalReferenceEngine.
 * Strictly enforces:
 *  - read-before-write ordering (matches real Firestore SDK)
 *  - optimistic concurrency control + automatic retry on conflict (multi-instance contention)
 *  - atomic commit/rollback semantics (failed callback writes nothing)
 *
 * Test-only helper — never imported by production runtime code.
 */
export function createMockTransactionalFirestore(options?: {
  failFirstAttempt?: boolean;
  throwOnTransaction?: Error;
}): MockTransactionalFirestore {
  const store = new Map<string, MockDocEntry>();
  let txAttempts = 0;
  let injectedOnce = false;
  let queue: Promise<void> = Promise.resolve();

  const makeKey = (col: string, id: string) => `${col}/${id}`;
  const makeRef = (col: string, id: string) => ({ col, id, path: makeKey(col, id) });
  const makeSnap = (id: string, entry: MockDocEntry | undefined) => ({
    id,
    exists: Boolean(entry),
    data: () => (entry ? structuredClone(entry.data) : undefined),
  });

  const firestore = {
    collection(col: string) {
      return {
        doc(id: string) {
          return makeRef(col, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const maxAttempts = 20;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        txAttempts += 1;
        if (options?.throwOnTransaction) {
          throw options.throwOnTransaction;
        }
        if (options?.failFirstAttempt && !injectedOnce) {
          injectedOnce = true;
          throw new Error('simulated transient transaction failure');
        }

        const reads = new Map<string, number>();
        const writes: Array<{ path: string; data: Record<string, unknown> }> = [];
        let wrote = false;

        const tx = {
          async get(ref: { col: string; id: string; path: string }) {
            if (wrote) {
              throw new Error(
                'Firestore transactions require all reads to be executed before all writes.'
              );
            }
            const cur = store.get(ref.path);
            if (!reads.has(ref.path)) {
              reads.set(ref.path, cur?.version ?? 0);
            }
            await Promise.resolve();
            return makeSnap(ref.id, cur);
          },
          set(ref: { col: string; id: string; path: string }, data: Record<string, unknown>) {
            wrote = true;
            writes.push({ path: ref.path, data: structuredClone(data) });
          },
        };

        const result = await fn(tx);

        let release!: () => void;
        const prev = queue;
        queue = new Promise<void>((r) => {
          release = r;
        });
        await prev;
        let conflict = false;
        try {
          for (const [docPath, seenVersion] of reads.entries()) {
            const actualVersion = store.get(docPath)?.version ?? 0;
            if (actualVersion !== seenVersion) {
              conflict = true;
              break;
            }
          }
          if (!conflict) {
            for (const w of writes) {
              const prevVer = store.get(w.path)?.version ?? 0;
              store.set(w.path, { version: prevVer + 1, data: w.data });
            }
            return result;
          }
        } finally {
          release();
        }
      }
      throw new Error('Mock Firestore transaction exceeded max retry attempts due to contention.');
    },
  };

  return {
    db: firestore as unknown as Firestore,
    getDoc: (col: string, id: string) => store.get(makeKey(col, id))?.data,
    setDoc: (col: string, id: string, data: Record<string, unknown>) => {
      const p = makeKey(col, id);
      const prevVer = store.get(p)?.version ?? 0;
      store.set(p, { version: prevVer + 1, data: structuredClone(data) });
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
    reset: () => {
      store.clear();
      txAttempts = 0;
      injectedOnce = false;
    },
  };
}

/**
 * Attaches a fresh (or caller-provided) mock Firestore reference adapter directly to
 * `phase03Store.docSequence.universal`, so server-side tests exercise the real
 * transactional adapter path without adding any fallback in production code.
 */
export function attachMockReferenceAdapter(
  phase03Store: Phase03Store,
  mock?: MockTransactionalFirestore
): MockTransactionalFirestore {
  const instance = mock ?? createMockTransactionalFirestore();
  phase03Store.docSequence.universal.setFirestoreAdapter(
    createFirestoreReferenceAdapter(() => instance.db)
  );
  return instance;
}
