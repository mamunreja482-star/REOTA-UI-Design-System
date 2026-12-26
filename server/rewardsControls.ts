import crypto from 'node:crypto';
import type { ErpStore } from './erpStore.js';
import type { ServerUser } from './types.js';
import type {
  FeedbackRequestTokenDoc,
  RewardAdjustmentRequest,
  RewardExceptionRecord,
  RewardExceptionType,
  RewardWalletType,
  SmsOutboxDoc,
} from '../shared/rewardsTypes.js';
import { fromPaiseInt, readPaisaField, toPaiseInt } from '../shared/money.js';
import {
  deterministicRewardDocId,
  expireDueScratchCardsForCustomer,
  flushPendingRewardExpiryWrites,
  getCustomerAvailableReferralBalance,
  getCustomerAvailableScratchBalance,
  getDailyScratchPoolStats,
  getTodayIstDateStr,
  manualAdjustCustomerWalletWithMeta,
} from './rewardsService.js';
import {
  assertRequiredAdminFirestoreWrite,
  buildAuthoritativeAuthPersistenceError,
  isAuthoritativeFirestoreRequired,
  isFirebaseAdminActive,
  requireAdminFirestore,
  sanitizeKey,
  stripUndefinedDeep,
} from './firebaseAdminDb.js';

function maskMobile(mobile: string): string {
  const digits = String(mobile || '').replace(/\D/g, '').slice(-10);
  if (digits.length < 4) return '******';
  return `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}

export function maskSmsOutboxDoc(doc: SmsOutboxDoc): SmsOutboxDoc {
  return {
    ...doc,
    recipientMobile: maskMobile(doc.recipientMobile),
  };
}

export function recordRewardException(
  erp: ErpStore,
  input: {
    type: RewardExceptionType;
    severity: RewardExceptionRecord['severity'];
    message: string;
    customerId?: string;
    cardId?: string;
    ledgerId?: string;
    invoiceRef?: string;
    campaignDate?: string;
    expectedValue?: number | string;
    actualValue?: number | string;
    delta?: number;
    nowIso?: string;
  }
): RewardExceptionRecord {
  const nowIso = input.nowIso || new Date().toISOString();
  const dedupeKey = [
    input.type,
    input.customerId || '',
    input.cardId || '',
    input.ledgerId || '',
    input.invoiceRef || '',
    input.campaignDate || '',
  ].join('|');
  const exceptionId = deterministicRewardDocId('REX', dedupeKey);

  const existing = erp.rewardExceptions.find((e) => e.exceptionId === exceptionId);
  if (existing) {
    existing.lastSeenAt = nowIso;
    existing.occurrenceCount = (existing.occurrenceCount || 1) + 1;
    existing.severity = input.severity;
    existing.message = input.message;
    if (input.expectedValue !== undefined) existing.expectedValue = input.expectedValue;
    if (input.actualValue !== undefined) existing.actualValue = input.actualValue;
    if (input.delta !== undefined) existing.delta = input.delta;
    if (existing.status === 'RESOLVED') {
      existing.status = 'OPEN';
      existing.resolvedAt = null;
      existing.resolvedBy = null;
    }
    return existing;
  }

  const record: RewardExceptionRecord = {
    exceptionId,
    type: input.type,
    severity: input.severity,
    status: 'OPEN',
    customerId: input.customerId,
    cardId: input.cardId,
    ledgerId: input.ledgerId,
    invoiceRef: input.invoiceRef,
    campaignDate: input.campaignDate,
    expectedValue: input.expectedValue,
    actualValue: input.actualValue,
    delta: input.delta,
    message: input.message,
    detectedAt: nowIso,
    lastSeenAt: nowIso,
    occurrenceCount: 1,
    resolvedBy: null,
    resolvedAt: null,
    resolutionNotes: null,
  };
  erp.rewardExceptions.unshift(record);
  if (erp.rewardExceptions.length > 500) {
    erp.rewardExceptions.length = 500;
  }
  return record;
}

export async function runRewardExpiryJob(
  erp: ErpStore,
  options?: { nowIso?: string; actorUserId?: string }
): Promise<{
  executedAt: string;
  expiredCardsCount: number;
  flushed: boolean;
  error?: string;
}> {
  const nowIso = options?.nowIso || new Date().toISOString();
  const actorUserId = options?.actorUserId || 'SYSTEM_CRON';
  const expiredCardsCount = expireDueScratchCardsForCustomer(erp, undefined, nowIso, actorUserId);

  try {
    await flushPendingRewardExpiryWrites(erp);
    return {
      executedAt: nowIso,
      expiredCardsCount,
      flushed: true,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[rewards/expiry-job] Failed to flush expiry writes:', msg);
    recordRewardException(erp, {
      type: 'EXPIRY_WRITE_FAILED',
      severity: 'HIGH',
      campaignDate: getTodayIstDateStr(new Date(nowIso)),
      message: `Reward expiry persistence flush failed: ${msg}`,
      nowIso,
    });
    return {
      executedAt: nowIso,
      expiredCardsCount,
      flushed: false,
      error: msg,
    };
  }
}

export function runRewardReconciliationJob(
  erp: ErpStore,
  options?: { nowIso?: string }
): {
  executedAt: string;
  checksRun: number;
  issuesFound: number;
  openExceptionsCount: number;
  byType: Record<string, number>;
} {
  const nowIso = options?.nowIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const byType: Record<string, number> = {};
  const record = (
    type: RewardExceptionType,
    severity: RewardExceptionRecord['severity'],
    message: string,
    extra: Partial<Omit<RewardExceptionRecord, 'exceptionId' | 'type' | 'severity' | 'message'>>
  ) => {
    byType[type] = (byType[type] || 0) + 1;
    recordRewardException(erp, {
      type,
      severity,
      message,
      nowIso,
      customerId: extra.customerId,
      cardId: extra.cardId,
      ledgerId: extra.ledgerId,
      invoiceRef: extra.invoiceRef,
      campaignDate: extra.campaignDate,
      expectedValue: extra.expectedValue,
      actualValue: extra.actualValue,
      delta: extra.delta,
    });
  };

  let issuesFound = 0;

  // Strictly READ-ONLY detection — NEVER mutates balances, cards, or ledger entries.
  const customerIds = new Set<string>();
  for (const c of erp.customers) {
    if (!c.deletedAt && c.customerId) customerIds.add(c.customerId);
  }
  for (const card of erp.scratchCards) {
    if (card.customerId) customerIds.add(card.customerId);
  }
  for (const entry of erp.rewardLedger) {
    if (entry.customerId) customerIds.add(entry.customerId);
  }

  // 1 & 2. LEDGER_CARD_MISMATCH & NEGATIVE_BALANCE (raw unclamped signed sums)
  const rawLedgerPaisa = (customerId: string, walletType: RewardWalletType): number =>
    erp.rewardLedger
      .filter(
        (e) =>
          e.customerId === customerId &&
          e.walletType === walletType &&
          e.status !== 'PENDING'
      )
      .reduce((acc, e) => acc + readPaisaField(e.signedAmountPaisa, e.signedAmount), 0);

  for (const customerId of customerIds) {
    const scratchLedgerPaisa = rawLedgerPaisa(customerId, 'SCRATCH');
    const scratchLedgerBal = fromPaiseInt(scratchLedgerPaisa);
    const referralLedgerPaisa = rawLedgerPaisa(customerId, 'REFERRAL');
    const referralLedgerBal = fromPaiseInt(referralLedgerPaisa);

    if (scratchLedgerPaisa < 0) {
      issuesFound += 1;
      record('NEGATIVE_BALANCE', 'CRITICAL', `Scratch wallet ledger balance is negative for ${customerId}.`, {
        customerId,
        expectedValue: 0,
        actualValue: scratchLedgerBal,
        delta: scratchLedgerBal,
      });
    }
    if (referralLedgerPaisa < 0) {
      issuesFound += 1;
      record('NEGATIVE_BALANCE', 'CRITICAL', `Referral wallet ledger balance is negative for ${customerId}.`, {
        customerId,
        expectedValue: 0,
        actualValue: referralLedgerBal,
        delta: referralLedgerBal,
      });
    }

    const activeCardsPaisa = erp.scratchCards
      .filter(
        (c) =>
          c.customerId === customerId &&
          c.status === 'SCRATCHED' &&
          c.outcome === 'WON' &&
          !c.sourceDeleted &&
          readPaisaField(c.remainingAmountPaisa, c.remainingAmount) > 0 &&
          Date.parse(c.expiresAt) > nowMs
      )
      .reduce((acc, c) => acc + readPaisaField(c.remainingAmountPaisa, c.remainingAmount), 0);

    if (scratchLedgerPaisa !== activeCardsPaisa) {
      const delta = fromPaiseInt(scratchLedgerPaisa - activeCardsPaisa);
      issuesFound += 1;
      record(
        'LEDGER_CARD_MISMATCH',
        'HIGH',
        `Scratch ledger balance (₹${fromPaiseInt(scratchLedgerPaisa)}) differs from active scratch card remaining sum (₹${fromPaiseInt(activeCardsPaisa)}) for ${customerId}.`,
        {
          customerId,
          expectedValue: fromPaiseInt(activeCardsPaisa),
          actualValue: fromPaiseInt(scratchLedgerPaisa),
          delta,
        }
      );
    }
  }

  // 3. DUPLICATE_IDEMPOTENCY_KEY
  const seenLedgerKeys = new Map<string, string>();
  for (const entry of erp.rewardLedger) {
    const key = String(entry.idempotencyKey || '').trim();
    if (!key) continue;
    const prevId = seenLedgerKeys.get(key);
    if (prevId && prevId !== entry.ledgerId) {
      issuesFound += 1;
      record(
        'DUPLICATE_IDEMPOTENCY_KEY',
        'HIGH',
        `Duplicate reward ledger idempotency key "${key}" detected (${prevId} and ${entry.ledgerId}).`,
        {
          customerId: entry.customerId,
          ledgerId: entry.ledgerId,
          expectedValue: prevId,
          actualValue: entry.ledgerId,
        }
      );
    } else {
      seenLedgerKeys.set(key, entry.ledgerId);
    }
  }

  // 4. EXPIRED_BUT_ACTIVE_CARD
  for (const card of erp.scratchCards) {
    if (
      (card.status === 'UNSCRATCHED' || card.status === 'SCRATCHED') &&
      card.expiresAt &&
      Date.parse(card.expiresAt) <= nowMs &&
      (card.status === 'UNSCRATCHED' || readPaisaField(card.remainingAmountPaisa, card.remainingAmount) > 0)
    ) {
      issuesFound += 1;
      record(
        'EXPIRED_BUT_ACTIVE_CARD',
        'MEDIUM',
        `Scratch card ${card.cardId} passed expiry (${card.expiresAt}) but remains ${card.status}.`,
        {
          customerId: card.customerId,
          cardId: card.cardId,
          expectedValue: 'EXPIRED',
          actualValue: card.status,
        }
      );
    }
  }

  // 5. REDEMPTION_WITHOUT_INVOICE
  for (const entry of erp.rewardLedger) {
    if (entry.entryType !== 'REDEEM' || entry.status === 'REVERSED') continue;
    const ref = String(entry.invoiceNo || entry.applicationNo || entry.sourceRef || '').trim();
    if (!ref) {
      issuesFound += 1;
      record(
        'REDEMPTION_WITHOUT_INVOICE',
        'HIGH',
        `Redemption ledger entry ${entry.ledgerId} has no invoice/application reference.`,
        {
          customerId: entry.customerId,
          ledgerId: entry.ledgerId,
          expectedValue: 'non-empty invoiceRef',
          actualValue: '(missing)',
        }
      );
    }
  }

  // 6. BUDGET_OVERRUN
  const campaignDates = new Set<string>(erp.scratchCards.map((c) => c.campaignDate).filter(Boolean));
  campaignDates.add(getTodayIstDateStr(new Date(nowIso)));
  for (const campaignDate of campaignDates) {
    const stats = getDailyScratchPoolStats(erp, campaignDate);
    const poolPaisa = toPaiseInt(stats.dailyPoolAmount);
    const allocatedPaisa = toPaiseInt(stats.totalAllocatedToday);
    if (poolPaisa > 0 && allocatedPaisa > poolPaisa) {
      issuesFound += 1;
      record(
        'BUDGET_OVERRUN',
        'CRITICAL',
        `Daily scratch pool overrun on ${campaignDate}: allocated ₹${stats.totalAllocatedToday} exceeds pool ₹${stats.dailyPoolAmount}.`,
        {
          campaignDate,
          expectedValue: stats.dailyPoolAmount,
          actualValue: stats.totalAllocatedToday,
          delta: fromPaiseInt(allocatedPaisa - poolPaisa),
        }
      );
    }
  }

  // 7. EXPIRY_WITHOUT_EARN
  for (const entry of erp.rewardLedger) {
    if (entry.entryType !== 'EXPIRY' || entry.status === 'REVERSED') continue;
    const hasEarn = erp.rewardLedger.some(
      (e) =>
        e.entryType === 'EARN' &&
        e.customerId === entry.customerId &&
        e.walletType === entry.walletType &&
        e.status !== 'PENDING' &&
        (entry.cardId
          ? e.cardId === entry.cardId || e.idempotencyKey === `EARN-SCRATCH:${entry.cardId}`
          : Boolean(entry.sourceRef && e.sourceRef === entry.sourceRef))
    );
    if (!hasEarn) {
      issuesFound += 1;
      record(
        'EXPIRY_WITHOUT_EARN',
        'HIGH',
        `Expiry ledger entry ${entry.ledgerId} has no matching EARN entry${entry.cardId ? ` for card ${entry.cardId}` : ''}.`,
        {
          customerId: entry.customerId,
          cardId: entry.cardId,
          ledgerId: entry.ledgerId,
          invoiceRef: entry.sourceRef,
          expectedValue: 'matching EARN ledger entry',
          actualValue: '(missing)',
        }
      );
    }
  }

  return {
    executedAt: nowIso,
    checksRun: 7,
    issuesFound,
    openExceptionsCount: erp.rewardExceptions.filter((e) => e.status === 'OPEN').length,
    byType,
  };
}

export function shouldRequireAdjustmentApproval(
  erp: ErpStore,
  amount: number
): boolean {
  const s = erp.rewardCampaignSettings;
  const threshold = Number.isFinite(Number(s.manualAdjustApprovalThreshold))
    ? Number(s.manualAdjustApprovalThreshold)
    : 100;
  if (s.requireApprovalBelowThreshold === true) return true;
  return toPaiseInt(amount) > toPaiseInt(threshold);
}

export function submitRewardAdjustmentRequest(
  erp: ErpStore,
  params: {
    customerId: string;
    walletType: RewardWalletType;
    direction: 'CREDIT' | 'DEBIT';
    amount: number;
    reason: string;
    idempotencyKey: string;
    actor: ServerUser;
    nowIso?: string;
  }
): { request: RewardAdjustmentRequest; replayed: boolean } {
  const nowIso = params.nowIso || new Date().toISOString();
  const cleanIdem = String(params.idempotencyKey || '').trim();
  if (cleanIdem.length < 3) {
    throw new Error('idempotencyKey (minimum 3 characters) is required for adjustment requests.');
  }
  const amountPaisa = toPaiseInt(Number(params.amount));
  if (amountPaisa <= 0) {
    throw new Error('Adjustment amount must be greater than zero.');
  }
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    throw new Error('A clear reason (minimum 3 characters) is required.');
  }

  const requestId = deterministicRewardDocId('RADJ', cleanIdem);
  const existing = erp.rewardAdjustmentRequests.find(
    (r) => r.requestId === requestId || r.idempotencyKey === cleanIdem
  );
  if (existing) {
    if (
      existing.customerId !== params.customerId ||
      existing.walletType !== params.walletType ||
      existing.direction !== params.direction ||
      existing.amountPaisa !== amountPaisa
    ) {
      throw new Error('Idempotency key was already used for a different adjustment request.');
    }
    return { request: existing, replayed: true };
  }

  const customer = erp.customers.find((c) => c.customerId === params.customerId && !c.deletedAt);
  if (!customer) throw new Error('Customer not found.');

  const balanceBefore =
    params.walletType === 'SCRATCH'
      ? getCustomerAvailableScratchBalance(erp, customer.customerId, nowIso)
      : getCustomerAvailableReferralBalance(erp, customer.customerId);
  const signedPaisa = params.direction === 'CREDIT' ? amountPaisa : -amountPaisa;
  const balanceAfterProjected = fromPaiseInt(toPaiseInt(balanceBefore) + signedPaisa);
  if (params.direction === 'DEBIT' && toPaiseInt(balanceAfterProjected) < 0) {
    throw new Error(`Insufficient ${params.walletType} wallet balance (available ₹${balanceBefore}).`);
  }

  const request: RewardAdjustmentRequest = {
    requestId,
    customerId: customer.customerId,
    customerName: customer.fullName,
    walletType: params.walletType,
    direction: params.direction,
    amount: fromPaiseInt(amountPaisa),
    amountPaisa,
    reason,
    status: 'PENDING',
    balanceBeforeSnapshot: balanceBefore,
    balanceAfterProjected,
    createdBy: params.actor.userId,
    createdByRole: params.actor.role,
    createdAt: nowIso,
    approvedBy: null,
    approvedByRole: null,
    approvedAt: null,
    rejectedBy: null,
    rejectedAt: null,
    decisionReason: null,
    executedLedgerId: null,
    auditBefore: null,
    auditAfter: null,
    idempotencyKey: cleanIdem,
  };
  erp.rewardAdjustmentRequests.unshift(request);
  return { request, replayed: false };
}

export async function approveRewardAdjustmentRequest(
  erp: ErpStore,
  params: {
    requestId: string;
    actor: ServerUser;
    decisionReason?: string;
    nowIso?: string;
  }
): Promise<{ request: RewardAdjustmentRequest; ledgerEntryId: string }> {
  const nowIso = params.nowIso || new Date().toISOString();
  const reqDoc = erp.rewardAdjustmentRequests.find((r) => r.requestId === params.requestId);
  if (!reqDoc) {
    const err = new Error('Adjustment request not found.') as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }
  if (reqDoc.status !== 'PENDING') {
    const err = new Error(`Adjustment request is already ${reqDoc.status}.`) as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }
  if (reqDoc.createdBy === params.actor.userId) {
    const err = new Error(
      'Forbidden: Maker-checker policy blocks self-approval of your own adjustment request.'
    ) as Error & { statusCode?: number };
    err.statusCode = 403;
    throw err;
  }

  const auditBefore = {
    scratchBalance: getCustomerAvailableScratchBalance(erp, reqDoc.customerId, nowIso),
    referralBalance: getCustomerAvailableReferralBalance(erp, reqDoc.customerId),
  };

  const { entry } = await manualAdjustCustomerWalletWithMeta(erp, {
    customerId: reqDoc.customerId,
    walletType: reqDoc.walletType,
    direction: reqDoc.direction,
    amount: reqDoc.amount,
    reason: reqDoc.reason,
    actorUserId: reqDoc.createdBy,
    approvedBy: params.actor.userId,
    idempotencyKey: reqDoc.idempotencyKey,
  });

  const auditAfter = {
    scratchBalance: getCustomerAvailableScratchBalance(erp, reqDoc.customerId, nowIso),
    referralBalance: getCustomerAvailableReferralBalance(erp, reqDoc.customerId),
  };

  reqDoc.status = 'APPROVED';
  reqDoc.approvedBy = params.actor.userId;
  reqDoc.approvedByRole = params.actor.role;
  reqDoc.approvedAt = nowIso;
  reqDoc.decisionReason = String(params.decisionReason || 'Approved by Master Admin').trim();
  reqDoc.executedLedgerId = entry.ledgerId;
  reqDoc.auditBefore = auditBefore;
  reqDoc.auditAfter = auditAfter;

  return { request: reqDoc, ledgerEntryId: entry.ledgerId };
}

export function rejectRewardAdjustmentRequest(
  erp: ErpStore,
  params: {
    requestId: string;
    actor: ServerUser;
    reason: string;
    nowIso?: string;
  }
): RewardAdjustmentRequest {
  const nowIso = params.nowIso || new Date().toISOString();
  const reason = String(params.reason || '').trim();
  if (reason.length < 3) {
    const err = new Error('A rejection reason (minimum 3 characters) is required.') as Error & { statusCode?: number };
    err.statusCode = 422;
    throw err;
  }
  const reqDoc = erp.rewardAdjustmentRequests.find((r) => r.requestId === params.requestId);
  if (!reqDoc) {
    const err = new Error('Adjustment request not found.') as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }
  if (reqDoc.status !== 'PENDING') {
    const err = new Error(`Adjustment request is already ${reqDoc.status}.`) as Error & { statusCode?: number };
    err.statusCode = 409;
    throw err;
  }

  reqDoc.status = 'REJECTED';
  reqDoc.rejectedBy = params.actor.userId;
  reqDoc.rejectedAt = nowIso;
  reqDoc.decisionReason = reason;
  return reqDoc;
}

// ============================================================================
// SMS OUTBOX (Consent-gated, Deduplicated, Bounded Retry -> DEAD_LETTER)
// ============================================================================

function sanitizeSmsPreview(raw: string): string {
  // Never store raw tokens, OTP digits, or unrevealed prize hints inside outbox previews.
  return String(raw || '')
    .replace(/(token=|#token=)[^\s&]+/gi, '$1[REDACTED]')
    .replace(/\b\d{4,8}\b/g, '[CODE]')
    .slice(0, 180);
}

export function hasCustomerSmsConsent(
  erp: ErpStore,
  customerId: string | undefined,
  category: 'TRANSACTIONAL' | 'MARKETING'
): boolean {
  if (!customerId) return category === 'TRANSACTIONAL';
  const customer = erp.customers.find((c) => c.customerId === customerId && !c.deletedAt);
  if (!customer) return false;
  const consents = Array.isArray(customer.consents) ? customer.consents : [];
  if (category === 'MARKETING') {
    return Boolean(
      consents.find((c) => c.category === 'PROMOTIONAL_CONSENT')?.granted &&
        consents.find((c) => c.category === 'SMS_CONSENT')?.granted
    );
  }
  const sms = consents.find((c) => c.category === 'SMS_CONSENT');
  if (sms) return Boolean(sms.granted);
  return true;
}

export function enqueueRewardSms(
  erp: ErpStore,
  params: {
    dedupeKey: string;
    category: 'TRANSACTIONAL' | 'MARKETING';
    templateKey: string;
    recipientMobile: string;
    customerId?: string;
    sourceRef?: string;
    messagePreview: string;
    maxAttempts?: number;
    nowIso?: string;
  }
): { doc: SmsOutboxDoc; deduplicated: boolean } {
  const nowIso = params.nowIso || new Date().toISOString();
  const cleanKey = String(params.dedupeKey || '').trim();
  const outboxId = deterministicRewardDocId('SMS', cleanKey);

  const existing = erp.smsOutbox.find((d) => d.outboxId === outboxId || d.dedupeKey === cleanKey);
  if (existing) {
    return { doc: existing, deduplicated: true };
  }

  const allowed = hasCustomerSmsConsent(erp, params.customerId, params.category);
  const mobile = String(params.recipientMobile || '').replace(/\D/g, '').slice(-10);

  const doc: SmsOutboxDoc = {
    outboxId,
    dedupeKey: cleanKey,
    category: params.category,
    templateKey: params.templateKey,
    recipientMobile: mobile,
    customerId: params.customerId,
    sourceRef: params.sourceRef,
    messagePreview: sanitizeSmsPreview(params.messagePreview),
    status: allowed && mobile.length === 10 ? 'QUEUED' : 'SUPPRESSED',
    attempts: 0,
    maxAttempts: Math.max(1, Math.min(5, Math.round(params.maxAttempts ?? 3))),
    nextAttemptAt: allowed && mobile.length === 10 ? nowIso : null,
    lastError: !allowed
      ? `Suppressed: missing ${params.category} SMS consent.`
      : mobile.length !== 10
        ? 'Suppressed: invalid 10-digit mobile number.'
        : null,
    providerMessageId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    sentAt: null,
  };
  erp.smsOutbox.unshift(doc);
  if (erp.smsOutbox.length > 500) {
    erp.smsOutbox.length = 500;
  }
  return { doc, deduplicated: false };
}

export type SmsOutboxSender = (doc: SmsOutboxDoc) => Promise<{ ok: boolean; providerMessageId?: string; error?: string }>;

export async function processSmsOutboxBatch(
  erp: ErpStore,
  options?: {
    batchSize?: number;
    nowIso?: string;
    sender?: SmsOutboxSender;
    retryBackoffMinutes?: number;
  }
): Promise<{
  executedAt: string;
  processed: number;
  sent: number;
  retried: number;
  deadLettered: number;
  needsManualReview: number;
}> {
  const nowIso = options?.nowIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const batchSize = Math.max(1, Math.min(50, Math.round(options?.batchSize ?? 20)));
  const retryBackoffMs = Math.max(1, options?.retryBackoffMinutes ?? 5) * 60 * 1000;

  const sender: SmsOutboxSender =
    options?.sender ??
    (async () => ({
      ok: false,
      error: 'SMS transport not configured in this environment.',
    }));

  const candidates = erp.smsOutbox
    .filter(
      (d) =>
        (d.status === 'QUEUED' || d.status === 'RETRY_WAIT') &&
        (!d.nextAttemptAt || Date.parse(d.nextAttemptAt) <= nowMs)
    )
    .slice(0, batchSize);

  let sent = 0;
  let retried = 0;
  let deadLettered = 0;
  let needsManualReview = 0;
  const stuckSendingMs = 5 * 60 * 1000;

  // Sweep records stuck in SENDING past lease timeout -> NEEDS_MANUAL_REVIEW (never auto-resend)
  for (const doc of erp.smsOutbox) {
    if (doc.status === 'SENDING') {
      const updatedMs = Date.parse(doc.updatedAt || doc.createdAt || '');
      if (!Number.isFinite(updatedMs) || nowMs - updatedMs >= stuckSendingMs) {
        doc.status = 'NEEDS_MANUAL_REVIEW';
        doc.nextAttemptAt = null;
        doc.lastError = 'Claim remained in SENDING past lease timeout; manual review required (auto-resend blocked).';
        doc.updatedAt = nowIso;
        needsManualReview += 1;
      }
    }
  }

  for (const doc of candidates) {
    doc.status = 'SENDING';
    doc.attempts += 1;
    doc.updatedAt = nowIso;
    try {
      const res = await sender(doc);
      if (res.ok) {
        doc.status = 'SENT';
        doc.providerMessageId = res.providerMessageId || `MSG-${Date.now()}`;
        doc.sentAt = nowIso;
        doc.nextAttemptAt = null;
        doc.lastError = null;
        sent += 1;
      } else {
        throw new Error(res.error || 'SMS provider rejected delivery.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      doc.lastError = msg.slice(0, 240);
      if (/timeout|timed out|abort/i.test(msg)) {
        doc.status = 'NEEDS_MANUAL_REVIEW';
        doc.nextAttemptAt = null;
        needsManualReview += 1;
      } else if (doc.attempts >= doc.maxAttempts) {
        doc.status = 'DEAD_LETTER';
        doc.nextAttemptAt = null;
        deadLettered += 1;
      } else {
        doc.status = 'RETRY_WAIT';
        doc.nextAttemptAt = new Date(nowMs + retryBackoffMs * doc.attempts).toISOString();
        retried += 1;
      }
    }
    doc.updatedAt = nowIso;
  }

  return {
    executedAt: nowIso,
    processed: candidates.length,
    sent,
    retried,
    deadLettered,
    needsManualReview,
  };
}

// ============================================================================
// FEEDBACK REQUEST TOKENS (SHA-256 hash stored only, 72h TTL, single-use)
// ============================================================================

export function hashFeedbackToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '').trim(), 'utf8').digest('hex');
}

export function isStaffSelfFeedback(
  erp: ErpStore,
  actor: { userId?: string; mobile?: string; customerId?: string } | undefined,
  customerMobile: string | undefined,
  customerId: string | undefined
): boolean {
  if (!actor) return false;
  const actorMob = String(actor.mobile || '').replace(/\D/g, '').slice(-10);
  const custMob = String(customerMobile || '').replace(/\D/g, '').slice(-10);
  if (actorMob.length === 10 && custMob.length === 10 && actorMob === custMob) {
    return true;
  }
  if (actor.customerId && customerId && actor.customerId === customerId) {
    return true;
  }
  if (customerId) {
    const cust = erp.customers.find((c) => c.customerId === customerId);
    const linkedMob = String(cust?.mobile || '').replace(/\D/g, '').slice(-10);
    if (actorMob.length === 10 && linkedMob.length === 10 && actorMob === linkedMob) {
      return true;
    }
    if (cust?.portalUid && actor.userId && cust.portalUid === actor.userId) {
      return true;
    }
    if (cust?.customerId && actor.userId && cust.customerId === actor.userId) {
      return true;
    }
  }
  return false;
}

export function isCustomerMatchingStaffAccount(
  erp: ErpStore,
  users: ReadonlyArray<{ userId?: string; mobile?: string; role?: string; customerId?: string; status?: string }>,
  customerMobile: string | undefined,
  customerId: string | undefined
): boolean {
  for (const u of users) {
    if (!u || !u.role || u.role === 'CUSTOMER') continue;
    if (isStaffSelfFeedback(erp, u, customerMobile, customerId)) {
      return true;
    }
  }
  return false;
}

export function createFeedbackRequestToken(
  erp: ErpStore,
  params: {
    invoiceRef: string;
    applicationNo?: string;
    invoiceNo?: string;
    cscOrderId?: string;
    customerId: string;
    serviceId?: string;
    serviceName: string;
    createdBy: string;
    ttlHours?: number;
    nowIso?: string;
  }
): { rawToken: string; doc: FeedbackRequestTokenDoc } {
  const nowIso = params.nowIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const ttlHours = Math.max(1, Math.min(720, Math.round(params.ttlHours ?? 72)));
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashFeedbackToken(rawToken);
  const tokenId = deterministicRewardDocId('FBT', tokenHash);

  const doc: FeedbackRequestTokenDoc = {
    tokenId,
    tokenHash,
    invoiceRef: params.invoiceRef,
    applicationNo: params.applicationNo,
    invoiceNo: params.invoiceNo,
    cscOrderId: params.cscOrderId,
    customerId: params.customerId,
    serviceId: params.serviceId,
    serviceName: params.serviceName || 'General Service',
    createdBy: params.createdBy,
    createdAt: nowIso,
    expiresAt: new Date(nowMs + ttlHours * 3600 * 1000).toISOString(),
    claimed: false,
    claimedAt: null,
    claimedFeedbackNo: null,
  };
  erp.feedbackRequestTokens.unshift(doc);
  return { rawToken, doc };
}

export function validateFeedbackRequestToken(
  erp: ErpStore,
  rawToken: string,
  nowIso?: string
): {
  ok: true;
  doc: FeedbackRequestTokenDoc;
} | {
  ok: false;
  status: 404 | 410;
  code: 'TOKEN_NOT_FOUND' | 'TOKEN_EXPIRED' | 'TOKEN_ALREADY_USED';
  message: string;
} {
  const clean = String(rawToken || '').trim();
  if (clean.length < 16) {
    return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'Invalid feedback link.' };
  }
  const hash = hashFeedbackToken(clean);
  const doc = erp.feedbackRequestTokens.find((t) => t.tokenHash === hash);
  if (!doc) {
    return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'Feedback link not found.' };
  }
  if (doc.claimed) {
    return {
      ok: false,
      status: 410,
      code: 'TOKEN_ALREADY_USED',
      message: 'This feedback link has already been used.',
    };
  }
  const nowMs = Date.parse(nowIso || new Date().toISOString()) || Date.now();
  if (Date.parse(doc.expiresAt) <= nowMs) {
    return {
      ok: false,
      status: 410,
      code: 'TOKEN_EXPIRED',
      message: 'This feedback link has expired.',
    };
  }
  return { ok: true, doc };
}

export const FEEDBACK_REQUEST_TOKENS_COLLECTION = 'feedbackRequestTokens';

function hashesMatchConstantTime(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Explicit allowlist serializer for Firestore persistence.
 * Guarantees rawToken, feedbackUrl, mobile, and customer name are NEVER persisted.
 */
export function toStoredFeedbackRequestTokenDoc(
  doc: FeedbackRequestTokenDoc,
  overrides?: {
    claimed?: boolean;
    claimedAt?: string | null;
    claimedFeedbackNo?: string | null;
    _rev?: number;
    updatedAt?: string;
  }
): Record<string, unknown> {
  return stripUndefinedDeep({
    tokenId: sanitizeKey(doc.tokenId),
    tokenHash: String(doc.tokenHash),
    invoiceRef: String(doc.invoiceRef),
    applicationNo: doc.applicationNo,
    invoiceNo: doc.invoiceNo,
    cscOrderId: doc.cscOrderId,
    customerId: String(doc.customerId),
    serviceId: doc.serviceId,
    serviceName: String(doc.serviceName || 'General Service'),
    createdBy: String(doc.createdBy),
    createdAt: String(doc.createdAt),
    expiresAt: String(doc.expiresAt),
    claimed: overrides?.claimed ?? Boolean(doc.claimed),
    claimedAt: overrides?.claimedAt !== undefined ? overrides.claimedAt : (doc.claimedAt ?? null),
    claimedFeedbackNo:
      overrides?.claimedFeedbackNo !== undefined
        ? overrides.claimedFeedbackNo
        : (doc.claimedFeedbackNo ?? null),
    _rev: overrides?._rev ?? (Number.isFinite(Number(doc._rev)) ? Number(doc._rev) : 1),
    updatedAt: overrides?.updatedAt ?? doc.updatedAt ?? doc.createdAt,
  }) as Record<string, unknown>;
}

function hydrateFeedbackTokenDoc(raw: Record<string, unknown>, fallbackId: string): FeedbackRequestTokenDoc {
  return {
    tokenId: String(raw.tokenId || fallbackId),
    tokenHash: String(raw.tokenHash || ''),
    invoiceRef: String(raw.invoiceRef || ''),
    applicationNo: typeof raw.applicationNo === 'string' ? raw.applicationNo : undefined,
    invoiceNo: typeof raw.invoiceNo === 'string' ? raw.invoiceNo : undefined,
    cscOrderId: typeof raw.cscOrderId === 'string' ? raw.cscOrderId : undefined,
    customerId: String(raw.customerId || ''),
    serviceId: typeof raw.serviceId === 'string' ? raw.serviceId : undefined,
    serviceName: String(raw.serviceName || 'General Service'),
    createdBy: String(raw.createdBy || ''),
    createdAt: String(raw.createdAt || ''),
    expiresAt: String(raw.expiresAt || ''),
    claimed: Boolean(raw.claimed),
    claimedAt: typeof raw.claimedAt === 'string' ? raw.claimedAt : null,
    claimedFeedbackNo: typeof raw.claimedFeedbackNo === 'string' ? raw.claimedFeedbackNo : null,
    _rev: Number.isFinite(Number(raw._rev)) ? Number(raw._rev) : 1,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

function upsertFeedbackTokenInMemory(erp: ErpStore, doc: FeedbackRequestTokenDoc): void {
  const idx = erp.feedbackRequestTokens.findIndex((t) => t.tokenId === doc.tokenId);
  if (idx >= 0) {
    erp.feedbackRequestTokens[idx] = { ...doc };
  } else {
    erp.feedbackRequestTokens.unshift({ ...doc });
  }
}

export async function persistFeedbackRequestToken(doc: FeedbackRequestTokenDoc): Promise<void> {
  const cleanId = sanitizeKey(doc.tokenId);
  if (!isFirebaseAdminActive()) {
    if (isAuthoritativeFirestoreRequired()) {
      throw buildAuthoritativeAuthPersistenceError(
        `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${cleanId}`
      );
    }
    return;
  }

  const firestore = await requireAdminFirestore(
    `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${cleanId}`
  );
  const stored = toStoredFeedbackRequestTokenDoc(doc, {
    claimed: false,
    claimedAt: null,
    claimedFeedbackNo: null,
    _rev: 1,
    updatedAt: doc.createdAt,
  });

  await assertRequiredAdminFirestoreWrite(
    `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${cleanId}`,
    async () => {
      await firestore
        .collection(FEEDBACK_REQUEST_TOKENS_COLLECTION)
        .doc(cleanId)
        .set(stored);
    }
  );
}

export async function validateFeedbackRequestTokenDurable(
  erp: ErpStore,
  rawToken: string,
  nowIso?: string
): Promise<
  | {
      ok: true;
      doc: FeedbackRequestTokenDoc;
    }
  | {
      ok: false;
      status: 404 | 410;
      code: 'TOKEN_NOT_FOUND' | 'TOKEN_EXPIRED' | 'TOKEN_ALREADY_USED';
      message: string;
    }
> {
  const clean = String(rawToken || '').trim();
  if (clean.length < 16) {
    return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'Invalid feedback link.' };
  }

  if (!isFirebaseAdminActive()) {
    if (isAuthoritativeFirestoreRequired()) {
      throw buildAuthoritativeAuthPersistenceError(FEEDBACK_REQUEST_TOKENS_COLLECTION);
    }
    return validateFeedbackRequestToken(erp, clean, nowIso);
  }

  const hash = hashFeedbackToken(clean);
  const tokenId = sanitizeKey(deterministicRewardDocId('FBT', hash));
  const firestore = await requireAdminFirestore(
    `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${tokenId}`
  );
  const snap = await firestore
    .collection(FEEDBACK_REQUEST_TOKENS_COLLECTION)
    .doc(tokenId)
    .get();

  if (!snap.exists) {
    return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'Feedback link not found.' };
  }

  const data = (snap.data() ?? {}) as Record<string, unknown>;
  const doc = hydrateFeedbackTokenDoc(data, tokenId);
  if (!hashesMatchConstantTime(doc.tokenHash, hash)) {
    return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'Feedback link not found.' };
  }

  if (doc.claimed) {
    upsertFeedbackTokenInMemory(erp, doc);
    return {
      ok: false,
      status: 410,
      code: 'TOKEN_ALREADY_USED',
      message: 'This feedback link has already been used.',
    };
  }

  const nowMs = Date.parse(nowIso || new Date().toISOString()) || Date.now();
  if (Date.parse(doc.expiresAt) <= nowMs) {
    upsertFeedbackTokenInMemory(erp, doc);
    return {
      ok: false,
      status: 410,
      code: 'TOKEN_EXPIRED',
      message: 'This feedback link has expired.',
    };
  }

  upsertFeedbackTokenInMemory(erp, doc);
  return { ok: true, doc };
}

type TokenFailure = {
  ok: false;
  status: 404 | 410;
  code: 'TOKEN_NOT_FOUND' | 'TOKEN_EXPIRED' | 'TOKEN_ALREADY_USED';
  message: string;
};

/**
 * Atomically claims a feedback token (single-use) and optionally writes the
 * submitted feedback record inside the same Firestore transaction.
 */
export async function claimFeedbackRequestTokenAtomic(
  erp: ErpStore,
  params: {
    rawToken: string;
    feedbackNo: string;
    nowIso: string;
    feedbackDocId?: string;
    feedbackRecord?: Record<string, unknown>;
  }
): Promise<{ ok: true; doc: FeedbackRequestTokenDoc } | TokenFailure> {
  const clean = String(params.rawToken || '').trim();
  if (clean.length < 16) {
    return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: 'Invalid feedback link.' };
  }

  if (!isFirebaseAdminActive()) {
    if (isAuthoritativeFirestoreRequired()) {
      throw buildAuthoritativeAuthPersistenceError(FEEDBACK_REQUEST_TOKENS_COLLECTION);
    }
    const check = validateFeedbackRequestToken(erp, clean, params.nowIso);
    if (!check.ok) return check;
    check.doc.claimed = true;
    check.doc.claimedAt = params.nowIso;
    check.doc.claimedFeedbackNo = params.feedbackNo;
    check.doc.updatedAt = params.nowIso;
    check.doc._rev = (Number(check.doc._rev) || 1) + 1;
    return { ok: true, doc: check.doc };
  }

  const hash = hashFeedbackToken(clean);
  const tokenId = sanitizeKey(deterministicRewardDocId('FBT', hash));
  const firestore = await requireAdminFirestore(
    `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${tokenId}`
  );
  const nowMs = Date.parse(params.nowIso) || Date.now();
  const cleanFeedbackDocId = params.feedbackDocId ? sanitizeKey(params.feedbackDocId) : null;

  const txResult: { value: { ok: true; doc: FeedbackRequestTokenDoc } | TokenFailure } = {
    value: {
      ok: false,
      status: 404,
      code: 'TOKEN_NOT_FOUND',
      message: 'Feedback link not found.',
    },
  };

  await assertRequiredAdminFirestoreWrite(
    `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${tokenId}`,
    async () => {
      await firestore.runTransaction(async (tx) => {
        const tokenRef = firestore
          .collection(FEEDBACK_REQUEST_TOKENS_COLLECTION)
          .doc(tokenId);
        const snap = await tx.get(tokenRef);

        if (!snap.exists) {
          txResult.value = {
            ok: false,
            status: 404,
            code: 'TOKEN_NOT_FOUND',
            message: 'Feedback link not found.',
          };
          return;
        }

        const data = (snap.data() ?? {}) as Record<string, unknown>;
        const doc = hydrateFeedbackTokenDoc(data, tokenId);
        if (!hashesMatchConstantTime(doc.tokenHash, hash)) {
          txResult.value = {
            ok: false,
            status: 404,
            code: 'TOKEN_NOT_FOUND',
            message: 'Feedback link not found.',
          };
          return;
        }

        if (doc.claimed) {
          txResult.value = {
            ok: false,
            status: 410,
            code: 'TOKEN_ALREADY_USED',
            message: 'This feedback link has already been used.',
          };
          return;
        }

        if (Date.parse(doc.expiresAt) <= nowMs) {
          txResult.value = {
            ok: false,
            status: 410,
            code: 'TOKEN_EXPIRED',
            message: 'This feedback link has expired.',
          };
          return;
        }

        const nextRev = (Number.isFinite(Number(data._rev)) ? Number(data._rev) : 1) + 1;
        const claimedDoc: FeedbackRequestTokenDoc = {
          ...doc,
          claimed: true,
          claimedAt: params.nowIso,
          claimedFeedbackNo: params.feedbackNo,
          _rev: nextRev,
          updatedAt: params.nowIso,
        };

        tx.set(
          tokenRef,
          toStoredFeedbackRequestTokenDoc(claimedDoc, {
            claimed: true,
            claimedAt: params.nowIso,
            claimedFeedbackNo: params.feedbackNo,
            _rev: nextRev,
            updatedAt: params.nowIso,
          }),
          { merge: true }
        );

        if (cleanFeedbackDocId && params.feedbackRecord) {
          const feedbackRef = firestore.collection('feedbacks').doc(cleanFeedbackDocId);
          tx.set(
            feedbackRef,
            stripUndefinedDeep({
              ...params.feedbackRecord,
              _rev: 1,
              updatedAt: params.nowIso,
            }) as Record<string, unknown>
          );
        }

        txResult.value = { ok: true, doc: claimedDoc };
      });
    }
  );

  const outcome = txResult.value;
  if (outcome.ok) {
    upsertFeedbackTokenInMemory(erp, outcome.doc);
  }
  return outcome;
}

export async function markFeedbackRequestTokenClaimedDurable(
  erp: ErpStore,
  params: {
    tokenId: string;
    claimedFeedbackNo: string;
    nowIso: string;
  }
): Promise<void> {
  const existing = erp.feedbackRequestTokens.find((t) => t.tokenId === params.tokenId);
  if (existing) {
    existing.claimed = true;
    existing.claimedAt = params.nowIso;
    existing.claimedFeedbackNo = params.claimedFeedbackNo;
    existing.updatedAt = params.nowIso;
  }
  if (!isFirebaseAdminActive()) {
    if (isAuthoritativeFirestoreRequired()) {
      throw buildAuthoritativeAuthPersistenceError(
        `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${sanitizeKey(params.tokenId)}`
      );
    }
    return;
  }
  const cleanId = sanitizeKey(params.tokenId);
  const firestore = await requireAdminFirestore(
    `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${cleanId}`
  );
  await assertRequiredAdminFirestoreWrite(
    `${FEEDBACK_REQUEST_TOKENS_COLLECTION}/${cleanId}`,
    async () => {
      await firestore.runTransaction(async (tx) => {
        const ref = firestore.collection(FEEDBACK_REQUEST_TOKENS_COLLECTION).doc(cleanId);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const data = (snap.data() ?? {}) as Record<string, unknown>;
        if (data.claimed === true) return;
        const nextRev = (Number.isFinite(Number(data._rev)) ? Number(data._rev) : 1) + 1;
        tx.set(
          ref,
          stripUndefinedDeep({
            claimed: true,
            claimedAt: params.nowIso,
            claimedFeedbackNo: params.claimedFeedbackNo,
            _rev: nextRev,
            updatedAt: params.nowIso,
          }) as Record<string, unknown>,
          { merge: true }
        );
      });
    }
  );
}

export async function updateFeedbackRecordDurable(
  feedbackDocId: string,
  patch: Record<string, unknown>
): Promise<void> {
  if (!isFirebaseAdminActive()) return;
  const cleanId = sanitizeKey(feedbackDocId);
  const firestore = await requireAdminFirestore(`feedbacks/${cleanId}`);
  await firestore
    .collection('feedbacks')
    .doc(cleanId)
    .set(stripUndefinedDeep(patch) as Record<string, unknown>, { merge: true });
}
