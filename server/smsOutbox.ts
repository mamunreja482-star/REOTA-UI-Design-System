import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  isFirebaseAdminActive,
  requireAdminFirestore,
  sanitizeKey,
  stripUndefinedDeep,
} from './firebaseAdminDb.js';
import {
  sendFast2SmsTemplateMessage,
  type Fast2SmsRuntimeConfig,
  type Fast2SmsSendResult,
  type Fast2SmsTemplatePurpose,
} from './fast2smsService.js';

export const SMS_OUTBOX_COLLECTION = 'smsOutbox';
export const DEFAULT_STUCK_SENDING_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_QUEUED_AGE_MS = 24 * 60 * 60 * 1000;

export type TransactionalSmsOutboxStatus =
  | 'QUEUED'
  | 'SENDING'
  | 'SENT'
  | 'FAILED'
  | 'NEEDS_MANUAL_REVIEW';

export interface SmsOutboxEnqueueInput {
  outboxId: string;
  mobile: string;
  purpose: Fast2SmsTemplatePurpose;
  variables?: Array<string | number>;
  fallbackText: string;
  sourceType:
    | 'APPLICATION_STATUS'
    | 'APPLICATION_CREATE'
    | 'APPLICATION_PAYMENT'
    | 'CSC_ORDER_CREATE'
    | 'CSC_ORDER_STATUS'
    | 'CSC_ORDER_PAYMENT'
    | 'APPOINTMENT_NOTICE'
    | 'PAYMENT_RECOVERY'
    | 'AUTH_PASSWORD_CHANGED'
    | 'USER_ACCOUNT';
  sourceId: string;
  targetStatus?: string;
  revision?: number;
  customerId?: string;
  runtimeConfig?: Fast2SmsRuntimeConfig;
}

export interface SmsOutboxRecord {
  outboxId: string;
  dedupeKey: string;
  status: TransactionalSmsOutboxStatus;
  mobile: string;
  purpose: Fast2SmsTemplatePurpose;
  variables: string[];
  fallbackText: string;
  sourceType: SmsOutboxEnqueueInput['sourceType'];
  sourceId: string;
  targetStatus?: string | null;
  revision?: number | null;
  customerId?: string | null;
  attempts: number;
  claimToken?: string | null;
  sendingStartedAt?: string | null;
  sentAt?: string | null;
  lastError?: string | null;
  reviewReason?:
    | 'FAST2SMS_TIMEOUT_UNKNOWN'
    | 'STUCK_IN_SENDING'
    | 'TRANSPORT_EXCEPTION_UNKNOWN'
    | 'EXPIRED_STALE_QUEUED'
    | null;
  providerRequestId?: string | null;
  providerDetail?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SmsOutboxDispatchSummary {
  executedAt: string;
  sweptToManualReview: number;
  expiredStaleQueued: number;
  claimed: number;
  sent: number;
  failed: number;
  needsManualReview: number;
  skippedAlreadyClaimed: number;
}

export type TransactionalSmsSender = (
  doc: SmsOutboxRecord
) => Promise<Fast2SmsSendResult>;

/**
 * In-memory fallback outbox used ONLY when Firebase Admin SDK is inactive
 * (e.g., local unit tests without Firestore emulator).
 */
const inMemoryOutbox = new Map<string, SmsOutboxRecord>();

export function clearInMemorySmsOutboxForTests(): void {
  inMemoryOutbox.clear();
}

export function listInMemorySmsOutboxForTests(): SmsOutboxRecord[] {
  return Array.from(inMemoryOutbox.values()).map((r) => ({ ...r, variables: [...r.variables] }));
}

export function buildStatusSmsOutboxId(
  applicationId: string,
  toStatus: string,
  revision: number
): string {
  const cleanAppId = sanitizeKey(String(applicationId || '').trim());
  const cleanStatus = sanitizeKey(String(toStatus || '').trim());
  const cleanRev = Math.max(1, Math.trunc(Number(revision) || 1));
  return `${cleanAppId}:${cleanStatus}:${cleanRev}`;
}

export function normalizeOutboxDocId(rawId: string): string {
  const cleaned = sanitizeKey(String(rawId || '').trim());
  if (!cleaned) {
    throw new Error('SMS outbox document ID cannot be empty.');
  }
  return cleaned;
}

function normalizeMobileDigits(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length > 10) return digits.slice(-10);
  return digits;
}

export function buildSmsOutboxRecord(
  input: SmsOutboxEnqueueInput,
  nowIso: string = new Date().toISOString()
): SmsOutboxRecord {
  const outboxId = normalizeOutboxDocId(input.outboxId);
  const mobile = normalizeMobileDigits(input.mobile);
  const variables = (input.variables ?? []).map((v) => String(v ?? '').trim());
  return {
    outboxId,
    dedupeKey: outboxId,
    status: 'QUEUED',
    mobile,
    purpose: input.purpose,
    variables,
    fallbackText: String(input.fallbackText || '').trim().slice(0, 500),
    sourceType: input.sourceType,
    sourceId: String(input.sourceId || '').trim(),
    targetStatus: input.targetStatus ?? null,
    revision: typeof input.revision === 'number' && Number.isFinite(input.revision) ? input.revision : null,
    customerId: input.customerId ?? null,
    attempts: 0,
    claimToken: null,
    sendingStartedAt: null,
    sentAt: null,
    lastError: null,
    reviewReason: null,
    providerRequestId: null,
    providerDetail: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Enqueue a single outbox doc idempotently in Firestore (or in-memory fallback when Admin SDK is off).
 * Never calls Fast2SMS and never overwrites an existing doc with the same outboxId.
 */
export async function enqueueSmsOutboxRecord(
  input: SmsOutboxEnqueueInput,
  options?: { firestore?: Firestore; nowIso?: string }
): Promise<{ outboxId: string; created: boolean; record: SmsOutboxRecord }> {
  const nowIso = options?.nowIso || new Date().toISOString();
  const record = buildSmsOutboxRecord(input, nowIso);
  const outboxId = record.outboxId;

  const db = options?.firestore ?? (isFirebaseAdminActive() ? await requireAdminFirestore(`smsOutbox/${outboxId}`) : null);
  if (!db) {
    const existing = inMemoryOutbox.get(outboxId);
    if (existing) {
      return { outboxId, created: false, record: { ...existing, variables: [...existing.variables] } };
    }
    inMemoryOutbox.set(outboxId, { ...record, variables: [...record.variables] });
    return { outboxId, created: true, record };
  }

  let created = false;
  let stored = record;
  await db.runTransaction(async (tx) => {
    const ref = db.collection(SMS_OUTBOX_COLLECTION).doc(outboxId);
    const snap = await tx.get(ref);
    if (snap.exists) {
      stored = snap.data() as SmsOutboxRecord;
      created = false;
      return;
    }
    tx.set(ref, stripUndefinedDeep(record as unknown as Record<string, unknown>));
    created = true;
  });
  return { outboxId, created, record: stored };
}

/**
 * Record an enqueue inside the in-memory fallback map after a non-Firestore local write commits.
 */
export function enqueueInMemorySmsOutboxRecord(
  input: SmsOutboxEnqueueInput,
  nowIso: string = new Date().toISOString()
): { outboxId: string; created: boolean; record: SmsOutboxRecord } {
  const record = buildSmsOutboxRecord(input, nowIso);
  const existing = inMemoryOutbox.get(record.outboxId);
  if (existing) {
    return {
      outboxId: record.outboxId,
      created: false,
      record: { ...existing, variables: [...existing.variables] },
    };
  }
  inMemoryOutbox.set(record.outboxId, { ...record, variables: [...record.variables] });
  return { outboxId: record.outboxId, created: true, record };
}

/**
 * Minimal Firestore interface satisfied by both firebase-admin Firestore and our transactional unit-test fake.
 */
function isStaleSending(doc: Partial<SmsOutboxRecord>, nowMs: number, stuckSendingMs: number): boolean {
  if (doc.status !== 'SENDING') return false;
  const startedMs = Date.parse(String(doc.sendingStartedAt || doc.updatedAt || ''));
  if (!Number.isFinite(startedMs)) return true;
  return nowMs - startedMs >= stuckSendingMs;
}

function isStaleQueued(doc: Partial<SmsOutboxRecord>, nowMs: number, maxQueuedAgeMs: number): boolean {
  if (doc.status !== 'QUEUED') return false;
  const createdMs = Date.parse(String(doc.createdAt || doc.updatedAt || ''));
  if (!Number.isFinite(createdMs)) return true;
  return nowMs - createdMs >= maxQueuedAgeMs;
}

/**
 * Atomically sweeps stuck SENDING docs to NEEDS_MANUAL_REVIEW (never auto-resends),
 * expires stale QUEUED docs past maxQueuedAgeMs to NEEDS_MANUAL_REVIEW,
 * claims fresh QUEUED docs (QUEUED -> SENDING in a transaction), sends AFTER claim commits,
 * and transitions each record to SENT, FAILED, or NEEDS_MANUAL_REVIEW.
 */
export async function dispatchSmsOutboxBatch(options?: {
  firestore?: Firestore;
  batchSize?: number;
  nowIso?: string;
  stuckSendingMs?: number;
  maxQueuedAgeMs?: number;
  runtimeConfig?: Fast2SmsRuntimeConfig;
  sender?: TransactionalSmsSender;
}): Promise<SmsOutboxDispatchSummary> {
  const nowIso = options?.nowIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const batchSize = Math.max(1, Math.min(50, Math.trunc(options?.batchSize ?? 20)));
  const stuckSendingMs = Math.max(1_000, Math.trunc(options?.stuckSendingMs ?? DEFAULT_STUCK_SENDING_MS));
  const maxQueuedAgeMs = Math.max(1_000, Math.trunc(options?.maxQueuedAgeMs ?? DEFAULT_MAX_QUEUED_AGE_MS));

  const sendFn: TransactionalSmsSender =
    options?.sender ??
    ((doc) =>
      sendFast2SmsTemplateMessage({
        mobile: doc.mobile,
        purpose: doc.purpose,
        variables: doc.variables,
        fallbackText: doc.fallbackText,
        runtimeConfig: options?.runtimeConfig,
      }));

  const summary: SmsOutboxDispatchSummary = {
    executedAt: nowIso,
    sweptToManualReview: 0,
    expiredStaleQueued: 0,
    claimed: 0,
    sent: 0,
    failed: 0,
    needsManualReview: 0,
    skippedAlreadyClaimed: 0,
  };

  const db =
    options?.firestore ??
    (isFirebaseAdminActive() ? await requireAdminFirestore('smsOutbox/dispatch') : null);

  if (!db) {
    // In-memory fallback (unit tests without Firestore)
    const sendingDocs = Array.from(inMemoryOutbox.values()).filter((d) => d.status === 'SENDING');
    for (const d of sendingDocs) {
      if (isStaleSending(d, nowMs, stuckSendingMs)) {
        d.status = 'NEEDS_MANUAL_REVIEW';
        d.reviewReason = 'STUCK_IN_SENDING';
        d.lastError = 'Claim remained in SENDING past lease timeout; manual review required (auto-resend blocked).';
        d.claimToken = null;
        d.updatedAt = nowIso;
        summary.sweptToManualReview += 1;
        summary.needsManualReview += 1;
      }
    }

    const queuedDocs = Array.from(inMemoryOutbox.values())
      .filter((d) => d.status === 'QUEUED')
      .slice(0, batchSize);
    for (const d of queuedDocs) {
      if (isStaleQueued(d, nowMs, maxQueuedAgeMs)) {
        d.status = 'NEEDS_MANUAL_REVIEW';
        d.reviewReason = 'EXPIRED_STALE_QUEUED';
        d.lastError =
          'Queued SMS exceeded max age TTL before dispatch; manual review required (auto-send blocked).';
        d.claimToken = null;
        d.updatedAt = nowIso;
        summary.expiredStaleQueued += 1;
        summary.needsManualReview += 1;
        continue;
      }
      const claimToken = crypto.randomUUID();
      d.status = 'SENDING';
      d.attempts = (d.attempts || 0) + 1;
      d.claimToken = claimToken;
      d.sendingStartedAt = nowIso;
      d.updatedAt = nowIso;
      summary.claimed += 1;

      try {
        const res = await sendFn({ ...d, variables: [...d.variables] });
        if (d.status !== 'SENDING' || d.claimToken !== claimToken) continue;
        if (res.sent) {
          d.status = 'SENT';
          d.sentAt = new Date().toISOString();
          d.providerRequestId = res.requestId ?? null;
          d.providerDetail = res.detail;
          d.lastError = null;
          d.reviewReason = null;
          summary.sent += 1;
        } else if (res.ambiguousTimeout) {
          d.status = 'NEEDS_MANUAL_REVIEW';
          d.reviewReason = 'FAST2SMS_TIMEOUT_UNKNOWN';
          d.lastError = res.detail || 'Fast2SMS timed out; delivery outcome unknown.';
          d.providerDetail = res.detail;
          summary.needsManualReview += 1;
        } else {
          d.status = 'FAILED';
          d.lastError = res.detail || 'Fast2SMS rejected the message.';
          d.providerDetail = res.detail;
          summary.failed += 1;
        }
      } catch (err) {
        if (d.status !== 'SENDING' || d.claimToken !== claimToken) continue;
        d.status = 'NEEDS_MANUAL_REVIEW';
        d.reviewReason = 'TRANSPORT_EXCEPTION_UNKNOWN';
        d.lastError =
          err instanceof Error
            ? `Unknown transport exception during SMS send: ${err.message}`
            : 'Unknown transport exception during SMS send.';
        summary.needsManualReview += 1;
      } finally {
        if (d.claimToken === claimToken) {
          d.claimToken = null;
          d.updatedAt = new Date().toISOString();
        }
      }
    }
    return summary;
  }

  // Step A: Sweep stuck SENDING docs -> NEEDS_MANUAL_REVIEW (never auto-resend!)
  const sendingSnap = await db
    .collection(SMS_OUTBOX_COLLECTION)
    .where('status', '==', 'SENDING')
    .limit(batchSize)
    .get();

  for (const docSnap of sendingSnap.docs) {
    const data = docSnap.data() as SmsOutboxRecord;
    if (!isStaleSending(data, nowMs, stuckSendingMs)) continue;

    const swept = await db.runTransaction(async (tx) => {
      const ref = db.collection(SMS_OUTBOX_COLLECTION).doc(docSnap.id);
      const fresh = await tx.get(ref);
      if (!fresh.exists) return false;
      const freshData = fresh.data() as SmsOutboxRecord;
      if (!isStaleSending(freshData, nowMs, stuckSendingMs)) return false;
      tx.set(
        ref,
        stripUndefinedDeep({
          status: 'NEEDS_MANUAL_REVIEW',
          reviewReason: 'STUCK_IN_SENDING',
          lastError:
            'Claim remained in SENDING past lease timeout; manual review required (auto-resend blocked).',
          claimToken: null,
          updatedAt: nowIso,
        }),
        { merge: true }
      );
      return true;
    });
    if (swept) {
      summary.sweptToManualReview += 1;
      summary.needsManualReview += 1;
    }
  }

  // Step B: Find QUEUED candidates
  const queuedSnap = await db
    .collection(SMS_OUTBOX_COLLECTION)
    .where('status', '==', 'QUEUED')
    .limit(batchSize)
    .get();

  for (const docSnap of queuedSnap.docs) {
    const claimToken = crypto.randomUUID();
    const claimTime = options?.nowIso || new Date().toISOString();

    // Atomic claim: QUEUED -> SENDING (or NEEDS_MANUAL_REVIEW if stale) inside a Firestore transaction
    let expiredInTx = false;
    const claimedDoc = await db.runTransaction(async (tx) => {
      const ref = db.collection(SMS_OUTBOX_COLLECTION).doc(docSnap.id);
      const fresh = await tx.get(ref);
      if (!fresh.exists) return null;
      const data = fresh.data() as SmsOutboxRecord;
      if (data.status !== 'QUEUED') return null;

      if (isStaleQueued(data, nowMs, maxQueuedAgeMs)) {
        expiredInTx = true;
        tx.set(
          ref,
          stripUndefinedDeep({
            status: 'NEEDS_MANUAL_REVIEW',
            reviewReason: 'EXPIRED_STALE_QUEUED',
            lastError:
              'Queued SMS exceeded max age TTL before dispatch; manual review required (auto-send blocked).',
            claimToken: null,
            updatedAt: claimTime,
          }),
          { merge: true }
        );
        return null;
      }

      const updated: SmsOutboxRecord = {
        ...data,
        status: 'SENDING',
        attempts: (Number(data.attempts) || 0) + 1,
        claimToken,
        sendingStartedAt: claimTime,
        updatedAt: claimTime,
      };
      tx.set(ref, stripUndefinedDeep(updated as unknown as Record<string, unknown>), { merge: true });
      return updated;
    });

    if (expiredInTx) {
      summary.expiredStaleQueued += 1;
      summary.needsManualReview += 1;
      continue;
    }
    if (!claimedDoc) {
      summary.skippedAlreadyClaimed += 1;
      continue;
    }
    summary.claimed += 1;

    // Step C: Dispatch OUTSIDE the transaction
    let nextStatus: TransactionalSmsOutboxStatus;
    let nextPatch: Record<string, unknown>;
    try {
      const res = await sendFn(claimedDoc);
      const doneIso = new Date().toISOString();
      if (res.sent) {
        nextStatus = 'SENT';
        nextPatch = {
          status: 'SENT',
          sentAt: doneIso,
          providerRequestId: res.requestId ?? null,
          providerDetail: res.detail,
          lastError: null,
          reviewReason: null,
          claimToken: null,
          updatedAt: doneIso,
        };
        summary.sent += 1;
      } else if (res.ambiguousTimeout) {
        nextStatus = 'NEEDS_MANUAL_REVIEW';
        nextPatch = {
          status: 'NEEDS_MANUAL_REVIEW',
          reviewReason: 'FAST2SMS_TIMEOUT_UNKNOWN',
          lastError: res.detail || 'Fast2SMS timed out; delivery outcome unknown.',
          providerDetail: res.detail,
          claimToken: null,
          updatedAt: doneIso,
        };
        summary.needsManualReview += 1;
      } else {
        nextStatus = 'FAILED';
        nextPatch = {
          status: 'FAILED',
          lastError: res.detail || 'Fast2SMS rejected the message.',
          providerDetail: res.detail,
          claimToken: null,
          updatedAt: doneIso,
        };
        summary.failed += 1;
      }
    } catch (err) {
      const doneIso = new Date().toISOString();
      nextStatus = 'NEEDS_MANUAL_REVIEW';
      nextPatch = {
        status: 'NEEDS_MANUAL_REVIEW',
        reviewReason: 'TRANSPORT_EXCEPTION_UNKNOWN',
        lastError:
          err instanceof Error
            ? `Unknown transport exception during SMS send: ${err.message}`
            : 'Unknown transport exception during SMS send.',
        claimToken: null,
        updatedAt: doneIso,
      };
      summary.needsManualReview += 1;
    }

    // Finalize only if this worker still holds the claimToken (prevents clobbering manual intervention)
    await db.runTransaction(async (tx) => {
      const ref = db.collection(SMS_OUTBOX_COLLECTION).doc(docSnap.id);
      const fresh = await tx.get(ref);
      if (!fresh.exists) return;
      const data = fresh.data() as SmsOutboxRecord;
      if (data.status !== 'SENDING' || data.claimToken !== claimToken) {
        // Claim already superseded or swept to NEEDS_MANUAL_REVIEW; keep terminal state
        if (nextStatus === 'SENT') {
          tx.set(
            ref,
            stripUndefinedDeep({
              providerRequestId: nextPatch.providerRequestId ?? null,
              providerDetail: `Late confirmation after claim change: ${String(nextPatch.providerDetail || '')}`,
              updatedAt: new Date().toISOString(),
            }),
            { merge: true }
          );
        }
        return;
      }
      tx.set(ref, stripUndefinedDeep(nextPatch), { merge: true });
    });
  }

  return summary;
}
