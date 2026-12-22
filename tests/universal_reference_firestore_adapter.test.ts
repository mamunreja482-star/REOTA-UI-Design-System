import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import {
  formatUniversalRef,
  REF_PREFIX_REGISTRY,
} from '../shared/referenceRegistry.js';
import { UniversalReferenceEngine } from '../server/referenceEngine.js';
import {
  buildRefIdempotencyDocId,
  createFirestoreReferenceAdapter,
  REF_COUNTERS_COLLECTION,
  REF_IDEMPOTENCY_COLLECTION,
} from '../server/referenceFirestoreAdapter.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';
import { createApp } from '../server/app.js';
import { createMockTransactionalFirestore } from './mockReferenceFirestore.js';

test('Firestore ref adapter — multi-instance concurrency produces zero duplicates, zero gaps, and independent per-prefix counters', async () => {
  const mock = createMockTransactionalFirestore();
  const adapter = createFirestoreReferenceAdapter(() => mock.db);

  // Three separate server instances sharing the same Firestore database
  const engines = [new UniversalReferenceEngine(), new UniversalReferenceEngine(), new UniversalReferenceEngine()];
  for (const e of engines) e.setFirestoreAdapter(adapter);

  const totalCu = 60;
  const cuAllocations = await Promise.all(
    Array.from({ length: totalCu }, (_, i) => engines[i % engines.length].allocate('CU'))
  );
  const cuRefs = cuAllocations.map((r) => r.referenceNo).sort();
  assert.equal(new Set(cuRefs).size, totalCu, 'Zero duplicate CU refs across 3 instances');
  for (let i = 0; i < totalCu; i += 1) {
    assert.equal(cuRefs[i], formatUniversalRef('CU', i + 1));
  }

  // Independent counter for AP starts at 000000001
  const ap1 = await engines[1].allocate('AP');
  assert.equal(ap1.referenceNo, 'MC-AP-000000001');
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'CU')?.lastSerial, String(totalCu));
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'AP')?.lastSerial, '1');
});

test('Firestore ref adapter — repeated idempotencyKey returns identical number across instances & concurrent duplicates', async () => {
  const mock = createMockTransactionalFirestore();
  const adapter = createFirestoreReferenceAdapter(() => mock.db);

  const instanceA = new UniversalReferenceEngine();
  const instanceB = new UniversalReferenceEngine();
  instanceA.setFirestoreAdapter(adapter);
  instanceB.setFirestoreAdapter(adapter);

  // 1. Concurrent identical requests across two instances -> all get the SAME number & counter increments ONCE
  const dupResults = await Promise.all([
    instanceA.allocate('AT', { idempotencyKey: 'booking-req-xyz-001' }),
    instanceB.allocate('AT', { idempotencyKey: 'booking-req-xyz-001' }),
    instanceA.allocate('AT', { idempotencyKey: 'booking-req-xyz-001' }),
    instanceB.allocate('AT', { idempotencyKey: 'booking-req-xyz-001' }),
  ]);
  const firstRef = dupResults[0].referenceNo;
  assert.equal(firstRef, 'MC-AT-000000001');
  for (const r of dupResults) {
    assert.equal(r.referenceNo, firstRef);
  }
  assert.equal(dupResults.filter((r) => !r.idempotentReplay).length, 1);
  assert.equal(dupResults.filter((r) => r.idempotentReplay).length, 3);
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'AT')?.lastSerial, '1');

  // 2. Subsequent retry on instanceB returns exact same ref as replay
  const retry = await instanceB.allocate('AT', { idempotencyKey: 'booking-req-xyz-001' });
  assert.equal(retry.referenceNo, 'MC-AT-000000001');
  assert.equal(retry.idempotentReplay, true);
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'AT')?.lastSerial, '1');

  // 3. Same key string on a DIFFERENT prefix gets its own independent namespace
  const cuSameKey = await instanceA.allocate('CU', { idempotencyKey: 'booking-req-xyz-001' });
  assert.equal(cuSameKey.referenceNo, 'MC-CU-000000001');
  assert.equal(cuSameKey.idempotentReplay, false);

  // 4. Raw idempotencyKey is NOT stored verbatim in Firestore doc ID or fields
  const expectedDocId = buildRefIdempotencyDocId('AT', 'booking-req-xyz-001');
  const idempDoc = mock.getDoc(REF_IDEMPOTENCY_COLLECTION, expectedDocId);
  assert.ok(idempDoc);
  assert.equal(idempDoc.referenceNo, 'MC-AT-000000001');
  assert.equal('idempotencyKey' in idempDoc, false);
});

test('Firestore ref adapter — gapless createRecordWithTransaction rolls back counter & idempotency doc on save failure (zero gaps)', async () => {
  const mock = createMockTransactionalFirestore();
  const adapter = createFirestoreReferenceAdapter(() => mock.db);
  const engine = new UniversalReferenceEngine();
  engine.setFirestoreAdapter(adapter);

  const savedDocs: Array<{ id: string; amount: number }> = [];
  const createInvoice = async (idx: number, shouldFail: boolean, key: string) => {
    return engine.createRecordWithTransaction(
      'IN',
      { amount: 100 + idx },
      async (tx, payload, ref) => {
        const typedTx = tx as {
          get: (r: unknown) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
          set: (r: unknown, d: Record<string, unknown>) => void;
        };
        const targetRef = mock.db.collection('test_invoices').doc(ref.referenceNo);
        // Perform a read inside persistInTx BEFORE writing to verify read-before-write ordering
        const existing = await typedTx.get(targetRef);
        assert.equal(existing.exists, false);
        if (shouldFail) {
          throw new Error(`invoice save failed #${idx}`);
        }
        typedTx.set(targetRef, { referenceNo: payload.referenceNo, amount: payload.amount });
        savedDocs.push({ id: payload.referenceNo, amount: payload.amount });
        return payload;
      },
      {
        idempotencyKey: key,
        onReplay: async (tx, existingRef) => {
          const typedTx = tx as {
            get: (r: unknown) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
          };
          const snap = await typedTx.get(mock.db.collection('test_invoices').doc(existingRef.referenceNo));
          return snap.data() as { referenceNo: string; refFy: string; refCreatedAtIst: string; amount: number };
        },
      }
    );
  };

  // First succeeds -> MC-IN-000000001
  const ok1 = await createInvoice(1, false, 'inv-key-1');
  assert.equal(ok1.ref.referenceNo, 'MC-IN-000000001');

  // Second fails -> counter MUST remain 1 and idempotency key inv-key-2 MUST NOT exist
  await assert.rejects(() => createInvoice(2, true, 'inv-key-2'), /invoice save failed #2/);
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'IN')?.lastSerial, '1');
  assert.equal(mock.getDoc(REF_IDEMPOTENCY_COLLECTION, buildRefIdempotencyDocId('IN', 'inv-key-2')), undefined);
  assert.equal(mock.getDoc('test_invoices', 'MC-IN-000000002'), undefined);

  // Third succeeds (and retrying inv-key-2 succeeds) -> strictly MC-IN-000000002 (ZERO gaps!)
  const ok2Retry = await createInvoice(2, false, 'inv-key-2');
  assert.equal(ok2Retry.ref.referenceNo, 'MC-IN-000000002');
  assert.equal(ok2Retry.ref.idempotentReplay, false);

  // Replaying inv-key-2 returns MC-IN-000000002 and invokes onReplay WITHOUT incrementing counter
  const replay2 = await createInvoice(2, false, 'inv-key-2');
  assert.equal(replay2.ref.referenceNo, 'MC-IN-000000002');
  assert.equal(replay2.ref.idempotentReplay, true);
  assert.equal(replay2.record.amount, 102);
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'IN')?.lastSerial, '2');
  assert.equal(mock.getCollectionDocs('test_invoices').length, 2);
});

test('Firestore ref adapter — strictly fails closed when Firestore is unavailable, fails, or counter is corrupt (never falls back)', async () => {
  // 1. Firestore unavailable (null)
  const nullAdapter = createFirestoreReferenceAdapter(() => null);
  const offlineEngine = new UniversalReferenceEngine();
  offlineEngine.setFirestoreAdapter(nullAdapter);

  await assert.rejects(() => offlineEngine.allocate('CU'), /REFERENCE_STORE_UNAVAILABLE|unavailable/i);
  assert.equal(offlineEngine.getLastSerial('CU'), 0n, 'Must not mutate in-memory counter on failure');

  // 2. Sync allocation forbidden when adapter is attached
  assert.throws(() => offlineEngine.allocateSync('CU'), /synchronous in-memory allocation is forbidden/i);

  // 3. Non-transactional createRecord forbidden for gapless prefix when adapter is attached
  await assert.rejects(
    () => offlineEngine.createRecord('RC', { amount: 50 }, async (p) => p),
    /requires createRecordWithTransaction/i
  );

  // 4. Firestore throws error -> rethrown, never falls back to in-memory or Date.now()
  const errMock = createMockTransactionalFirestore({
    throwOnTransaction: new Error('FIRESTORE_DOWN'),
  });
  const errEngine = new UniversalReferenceEngine();
  errEngine.setFirestoreAdapter(createFirestoreReferenceAdapter(() => errMock.db));
  await assert.rejects(() => errEngine.allocate('AP'), /FIRESTORE_DOWN/);
  assert.equal(errEngine.getLastSerial('AP'), 0n);

  // 5. Corrupt counter -> strictly fails closed, NEVER resets to 0
  const corruptMock = createMockTransactionalFirestore();
  corruptMock.setDoc(REF_COUNTERS_COLLECTION, 'CU', { lastSerial: 'CORRUPT_VALUE' });
  const corruptEngine = new UniversalReferenceEngine();
  corruptEngine.setFirestoreAdapter(createFirestoreReferenceAdapter(() => corruptMock.db));
  await assert.rejects(() => corruptEngine.allocate('CU'), /counter will NOT reset|Corrupt/i);
  assert.equal(corruptMock.getDoc(REF_COUNTERS_COLLECTION, 'CU')?.lastSerial, 'CORRUPT_VALUE');

  // 6. Auto-expansion beyond 9 digits persisted as string BigInt
  const bigMock = createMockTransactionalFirestore();
  bigMock.setDoc(REF_COUNTERS_COLLECTION, 'CM', { lastSerial: '999999999' });
  const bigEngine = new UniversalReferenceEngine();
  bigEngine.setFirestoreAdapter(createFirestoreReferenceAdapter(() => bigMock.db));
  const expanded = await bigEngine.allocate('CM');
  assert.equal(expanded.referenceNo, 'MC-CM-1000000000');
  assert.equal(bigMock.getDoc(REF_COUNTERS_COLLECTION, 'CM')?.lastSerial, '1000000000');
});

test('Server wiring — createApp attaches Firestore adapter with all 32 active prefixes enabled (incl. CM, DN)', async () => {
  for (const entry of REF_PREFIX_REGISTRY) {
    assert.equal(
      entry.useNewReference,
      true,
      `Prefix ${entry.prefix} expected useNewReference=true`
    );
  }

  const p3 = new Phase03Store();
  createApp(new SecurityStore(), { phase03Store: p3, enableRateLimit: false });
  assert.equal(p3.docSequence.universal.hasFirestoreAdapter(), true);

  // Enabled prefixes strictly refuse synchronous fallback when Firestore adapter is attached
  assert.throws(
    () => p3.docSequence.allocateNextSync('CUSTOMER', 'MCC', new Date('2026-11-15T10:00:00+05:30')),
    /synchronous in-memory allocation is forbidden/i
  );
  // Enabled async allocateNext fails closed (503 REFERENCE_STORE_UNAVAILABLE) when Firestore db is unavailable
  await assert.rejects(
    () => p3.docSequence.allocateNext('CUSTOMER', 'MCC', new Date('2026-11-15T10:00:00+05:30')),
    /transaction store is unavailable/i
  );
  await assert.rejects(
    () => p3.docSequence.allocateNext('APPLICATION', 'MCA', new Date('2026-11-15T10:00:00+05:30')),
    /transaction store is unavailable/i
  );
  await assert.rejects(
    () => p3.docSequence.allocateNext('INVOICE', 'MCI', new Date('2026-11-15T10:00:00+05:30')),
    /transaction store is unavailable/i
  );
  await assert.rejects(
    () => p3.docSequence.allocateAtomicTransactionId(new Date('2026-11-15T10:00:00+05:30')),
    /transaction store is unavailable/i
  );

  // Switching IN/RC/CU/AP back off immediately restores legacy MCI/MCR/MCC/MCA without touching their counters
  p3.docSequence.universal.setPrefixSwitch('IN', false);
  p3.docSequence.universal.setPrefixSwitch('RC', false);
  p3.docSequence.universal.setPrefixSwitch('CU', false);
  p3.docSequence.universal.setPrefixSwitch('AP', false);
  const legacyInv = await p3.docSequence.allocateNext('INVOICE', 'MCI', new Date('2026-11-15T10:00:00+05:30'));
  const legacyRcpt = await p3.docSequence.allocateNext('RECEIPT', 'MCR', new Date('2026-11-15T10:00:00+05:30'));
  const legacyCust = await p3.docSequence.allocateNext('CUSTOMER', 'MCC', new Date('2026-11-15T10:00:00+05:30'));
  const legacyApp = await p3.docSequence.allocateNext('APPLICATION', 'MCA', new Date('2026-11-15T10:00:00+05:30'));
  assert.match(legacyInv, /^MCI-2026-27-\d{6}$/);
  assert.match(legacyRcpt, /^MCR-2026-27-\d{6}$/);
  assert.match(legacyCust, /^MCC-2026-27-\d{6}$/);
  assert.match(legacyApp, /^MCA-2026-27-\d{6}$/);
});

test('Firestore ref adapter — companion RC + IN allocate in the SAME transaction, roll back together with zero gaps, and replay both without incrementing', async () => {
  const mock = createMockTransactionalFirestore();
  const adapter = createFirestoreReferenceAdapter(() => mock.db);
  const engine = new UniversalReferenceEngine();
  engine.setFirestoreAdapter(adapter);

  const runFullPayment = (key: string, shouldFail: boolean) =>
    engine.createRecordWithTransaction(
      'RC',
      { amount: 500 },
      (tx, payload, _ref, companionRefs) => {
        if (shouldFail) {
          throw new Error('simulated payment write failure');
        }
        const txW = tx as { set: (r: unknown, d: Record<string, unknown>) => void };
        const rec = {
          receiptNo: payload.referenceNo,
          invoiceNo: companionRefs?.IN?.referenceNo,
          amount: 500,
        };
        txW.set(mock.db.collection('payments').doc(payload.referenceNo), rec);
        return rec;
      },
      {
        idempotencyKey: `${key}:rc`,
        companionAllocations: [
          {
            prefix: 'IN',
            idempotencyKey: `${key}:in`,
            metadata: { amount: 500 },
          },
        ],
        onReplay: (_tx, existingRef, companionRefs) => ({
          receiptNo: existingRef.referenceNo,
          invoiceNo: companionRefs?.IN?.referenceNo,
          amount: 500,
        }),
      }
    );

  // Failure rolls back BOTH RC and IN counters & idempotency docs
  await assert.rejects(() => runFullPayment('pay-fail', true), /simulated payment write failure/);
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'RC'), undefined);
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'IN'), undefined);

  // Retry succeeds with strictly 000000001 for BOTH RC and IN
  const ok1 = await runFullPayment('pay-fail', false);
  assert.equal(ok1.ref.referenceNo, 'MC-RC-000000001');
  assert.equal(ok1.companionRefs?.IN?.referenceNo, 'MC-IN-000000001');
  assert.equal(ok1.record.invoiceNo, 'MC-IN-000000001');
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'RC')?.lastSerial, '1');
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'IN')?.lastSerial, '1');

  // Replay returns BOTH existing numbers WITHOUT incrementing either counter
  const replay1 = await runFullPayment('pay-fail', false);
  assert.equal(replay1.ref.idempotentReplay, true);
  assert.equal(replay1.record.receiptNo, 'MC-RC-000000001');
  assert.equal(replay1.record.invoiceNo, 'MC-IN-000000001');
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'RC')?.lastSerial, '1');
  assert.equal(mock.getDoc(REF_COUNTERS_COLLECTION, 'IN')?.lastSerial, '1');
});
