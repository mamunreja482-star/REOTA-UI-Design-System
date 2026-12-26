import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import {
  sanitizeAppointmentAuditHistory,
  sanitizeAppointmentForFirestore,
  sanitizeAuditHistoryEntry,
  sanitizeFirestorePayload,
} from '../shared/firestoreSanitize.js';
import {
  setFirestoreTestAdapter,
  syncAppointmentToFirebase,
} from '../server/firebaseAdminDb.js';
import type { AppointmentRecord } from '../frontend/modules/types.js';

function assertNoUndefinedAnywhere(value: unknown, fieldPath = ''): void {
  if (value === undefined) {
    throw new Error(
      `Value for argument "data" is not a valid Firestore document. Cannot use "undefined" as a Firestore value (found in field "${fieldPath}").`
    );
  }
  if (value === null || typeof value !== 'object') return;
  if (value instanceof Date || value instanceof RegExp) return;
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertNoUndefinedAnywhere(item, fieldPath ? `${fieldPath}.${idx}` : String(idx))
    );
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    assertNoUndefinedAnywhere(v, fieldPath ? `${fieldPath}.${k}` : k);
  }
}

test('sanitizeAuditHistoryEntry & sanitizeFirestorePayload eliminate all undefined values including auditHistory.1.reason', () => {
  const dirtyEntry = {
    at: '2026-12-26T02:30:00.000Z',
    actorUserId: 'U-STAFF-1',
    actorRole: 'STAFF',
    action: 'STATUS_CHANGED',
    previousValue: 'Confirmed',
    newValue: 'Checked In',
    reason: undefined,
    notes: undefined,
  };
  const cleanEntry = sanitizeAuditHistoryEntry(dirtyEntry);
  assert.equal(cleanEntry.reason, '');
  assert.equal('notes' in cleanEntry, false);
  assertNoUndefinedAnywhere(cleanEntry);

  const nested: Record<string, unknown> = {
    ok: true,
    keepNull: null,
    keepZero: 0,
    keepEmpty: '',
    nested: { a: 1, b: undefined, c: [{ d: undefined, e: 'x' }] },
  };
  nested.self = nested;
  const cleaned = sanitizeFirestorePayload(nested);
  assert.equal(cleaned.keepNull, null);
  assert.equal(cleaned.keepZero, 0);
  assert.equal(cleaned.keepEmpty, '');
  assert.equal('b' in (cleaned.nested as Record<string, unknown>), false);
  const arrItem = ((cleaned.nested as Record<string, unknown>).c as Array<Record<string, unknown>>)[0];
  assert.equal('d' in arrItem, false);
  assert.equal(arrItem.e, 'x');

  const hist = sanitizeAppointmentAuditHistory([
    { at: '2026-12-26T01:00:00.000Z', action: 'BOOKED', reason: 'Walk-in' },
    { at: '2026-12-26T02:00:00.000Z', action: 'STATUS_CHANGED', reason: undefined, notes: undefined },
  ]);
  assert.equal((hist[0] as Record<string, unknown>).reason, 'Walk-in');
  assert.equal((hist[1] as Record<string, unknown>).reason, '');
  assertNoUndefinedAnywhere(hist, 'auditHistory');
});

test('syncAppointmentToFirebase strips auditHistory.1.reason undefined before calling Firestore set()', async () => {
  const written: Array<{ col: string; id: string; data: unknown }> = [];
  const strictMockDb = {
    collection: (col: string) => ({
      doc: (id: string) => ({
        set: async (data: unknown) => {
          // Mimics Firestore rejecting any undefined value (e.g., auditHistory.1.reason)
          assertNoUndefinedAnywhere(data);
          written.push({ col, id, data: structuredClone(data) });
        },
      }),
    }),
  } as unknown as Firestore;

  setFirestoreTestAdapter(strictMockDb);
  try {
    const appt = {
      appointmentId: 'APT-2026-0001',
      status: 'Checked In',
      notes: undefined,
      auditHistory: [
        {
          at: '2026-12-26T01:00:00.000Z',
          actorUserId: 'SYSTEM',
          actorRole: 'ADMIN',
          action: 'BOOKED',
          newValue: 'Confirmed',
          reason: undefined,
        },
        {
          at: '2026-12-26T02:00:00.000Z',
          actorUserId: 'U-STAFF-1',
          actorRole: 'STAFF',
          action: 'STATUS_CHANGED',
          previousValue: 'Confirmed',
          newValue: 'Checked In',
          reason: undefined,
          notes: undefined,
        },
      ],
    } as unknown as AppointmentRecord;

    await syncAppointmentToFirebase(appt);
    assert.equal(written.length, 1);
    assert.equal(written[0].col, 'appointments');
    const saved = written[0].data as { auditHistory: Array<Record<string, unknown>> };
    assert.equal(saved.auditHistory[0].reason, '');
    assert.equal(saved.auditHistory[1].reason, '');
    assert.equal('notes' in saved.auditHistory[1], false);
    assert.equal('notes' in saved, false);
  } finally {
    setFirestoreTestAdapter(null);
  }
});

test('initializeFirestore enables ignoreUndefinedProperties while preserving explicit databaseId', () => {
  const firebaseTs = fs.readFileSync(
    path.join(process.cwd(), 'frontend/services/firebase.ts'),
    'utf8'
  );
  assert.match(firebaseTs, /initializeFirestore\(/);
  assert.match(firebaseTs, /ignoreUndefinedProperties:\s*true/);
  assert.match(firebaseTs, /dbArg/);
  assert.match(firebaseTs, /getFirestore\(app,\s*dbArg\)/);
});
