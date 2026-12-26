import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MAX_QUEUED_AGE_MS,
  clearInMemorySmsOutboxForTests,
  dispatchSmsOutboxBatch,
  enqueueInMemorySmsOutboxRecord,
  listInMemorySmsOutboxForTests,
} from '../server/smsOutbox.js';

const ROOT = process.cwd();

test('dispatchSmsOutboxBatch expires stale QUEUED docs and invalid timestamps instead of auto-sending', async () => {
  clearInMemorySmsOutboxForTests();
  const baseNowIso = '2026-12-26T12:00:00.000Z';
  const staleCreatedAt = new Date(Date.parse(baseNowIso) - DEFAULT_MAX_QUEUED_AGE_MS - 60_000).toISOString();
  const freshCreatedAt = new Date(Date.parse(baseNowIso) - 5 * 60_000).toISOString();

  enqueueInMemorySmsOutboxRecord(
    {
      outboxId: 'STALE-1',
      mobile: '9832000001',
      purpose: 'APPLICATION_SUBMITTED',
      fallbackText: 'Old queued message',
      sourceType: 'APPLICATION_CREATE',
      sourceId: 'MCA-OLD-1',
    },
    staleCreatedAt
  );
  enqueueInMemorySmsOutboxRecord(
    {
      outboxId: 'BADTS-1',
      mobile: '9832000002',
      purpose: 'APPLICATION_SUBMITTED',
      fallbackText: 'Corrupt timestamp message',
      sourceType: 'APPLICATION_CREATE',
      sourceId: 'MCA-BAD-1',
    },
    'not-a-valid-timestamp'
  );
  enqueueInMemorySmsOutboxRecord(
    {
      outboxId: 'FRESH-1',
      mobile: '9832000003',
      purpose: 'APPLICATION_SUBMITTED',
      fallbackText: 'Fresh queued message',
      sourceType: 'APPLICATION_CREATE',
      sourceId: 'MCA-NEW-1',
    },
    freshCreatedAt
  );

  const sentIds: string[] = [];
  const summary = await dispatchSmsOutboxBatch({
    nowIso: baseNowIso,
    maxQueuedAgeMs: DEFAULT_MAX_QUEUED_AGE_MS,
    sender: async (doc) => {
      sentIds.push(doc.outboxId);
      return { sent: true, requestId: 'req-ok', detail: 'ok' };
    },
  });

  assert.deepEqual(sentIds, ['FRESH-1']);
  assert.equal(summary.expiredStaleQueued, 2);
  assert.equal(summary.claimed, 1);
  assert.equal(summary.sent, 1);
  assert.equal(summary.needsManualReview, 2);

  const after = listInMemorySmsOutboxForTests();
  const staleAfter = after.find((r) => r.outboxId === 'STALE-1')!;
  assert.equal(staleAfter.status, 'NEEDS_MANUAL_REVIEW');
  assert.equal(staleAfter.reviewReason, 'EXPIRED_STALE_QUEUED');

  const badTsAfter = after.find((r) => r.outboxId === 'BADTS-1')!;
  assert.equal(badTsAfter.status, 'NEEDS_MANUAL_REVIEW');
  assert.equal(badTsAfter.reviewReason, 'EXPIRED_STALE_QUEUED');

  const freshAfter = after.find((r) => r.outboxId === 'FRESH-1')!;
  assert.equal(freshAfter.status, 'SENT');
  clearInMemorySmsOutboxForTests();
});

test('/api/public/appointments/track strips raw mobile/customer/ref from appointment object and exposes slip fees', () => {
  const apptRoutes = fs.readFileSync(path.join(ROOT, 'server/appointmentRoutes.ts'), 'utf8');
  assert.match(apptRoutes, /appointment:\s*sanitizePublicAppointment\(record\),/);
  assert.match(apptRoutes, /serviceFee:\s*full\.serviceFee,/);
  assert.match(apptRoutes, /bundleFee:\s*full\.bundleFee,/);
});
