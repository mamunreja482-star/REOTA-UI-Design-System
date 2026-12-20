import { deriveCustomerReferralCode } from '../shared/referenceRegistry.js';
import crypto from 'node:crypto';
import { sanitizeText } from './crypto.js';
import type { ErpStore } from './erpStore.js';
import type { ErpApplication, ErpCustomer, ErpFeedbackRecord } from './erpTypes.js';
import type {
  CampaignRateAuditRecord,
  ClientScratchCardRecord,
  CustomerRewardsOverview,
  CustomerWalletSummary,
  InvoiceRewardsBreakdown,
  ReferralEarningRecord,
  ReferralRatePolicy,
  ReferralRateType,
  RewardCampaignSettings,
  RewardExceptionRecord,
  RewardExceptionType,
  RewardLedgerCardAllocation,
  RewardLedgerEntry,
  RewardWalletType,
  ScratchCardRecord,
  ScratchPrizeTier,
} from '../shared/rewardsTypes.js';
import {
  fromPaiseInt,
  readPaisaField,
  toPaiseInt,
  validateProbabilityTotalBps,
} from '../shared/money.js';

import {
  commitDirectOpsAtomic,
  hasContextDurableOrUncertainWrites,
  operationContextStorage,
} from './firestoreRepo.js';

export const MAX_CARDS_PER_REDEEM_TX = 400;

export function deterministicRewardDocId(prefix: string, idempotencyKey: string): string {
  const cleanPrefix = String(prefix || 'RW').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const hash = crypto
    .createHash('sha256')
    .update(String(idempotencyKey || ''), 'utf8')
    .digest('hex')
    .slice(0, 24)
    .toUpperCase();
  return `${cleanPrefix}-${hash}`;
}

export function redactScratchCardForClient(
  card: ScratchCardRecord,
  options?: { allowUnrevealedPrize?: boolean }
): ClientScratchCardRecord {
  if (card.status !== 'UNSCRATCHED' || options?.allowUnrevealedPrize) {
    return card;
  }
  const {
    outcome: _o,
    prizeAmount: _p,
    prizeAmountPaisa: _pp,
    remainingAmount: _r,
    remainingAmountPaisa: _rp,
    redeemedAmount: _rd,
    redeemedAmountPaisa: _rdp,
    redemptionStatus: _rs,
    message: _m,
    ...safeCard
  } = card;
  return {
    ...safeCard,
    unrevealed: true,
    displayMessage: 'Scratch to reveal',
  };
}

function updateWalletGuardInMemory(
  erp: ErpStore,
  customerId: string,
  lastLedgerId: string | null,
  lastOpType: 'REVEAL' | 'REDEEM' | 'CREDIT_REFERRAL' | 'REVERSE' | 'ADJUST' | 'EXPIRY',
  nowIso: string
): void {
  const prev = erp.rewardWalletGuards.get(customerId);
  const scratchBal = getCustomerAvailableScratchBalanceRaw(erp, customerId, nowIso);
  const referralBal = getCustomerAvailableReferralBalance(erp, customerId);
  erp.rewardWalletGuards.set(customerId, {
    customerId,
    version: (prev?.version ?? 0) + 1,
    scratchBalanceCached: scratchBal,
    scratchBalanceCachedPaisa: toPaiseInt(scratchBal),
    referralBalanceCached: referralBal,
    referralBalanceCachedPaisa: toPaiseInt(referralBal),
    lastLedgerId,
    lastOpType,
    updatedAt: nowIso,
  });
}

function getCustomerAvailableScratchBalanceRaw(
  erp: ErpStore,
  customerId: string,
  nowIso: string
): number {
  const nowMs = Date.parse(nowIso) || Date.now();
  const paisa = erp.scratchCards
    .filter(
      (c) =>
        c.customerId === customerId &&
        c.status === 'SCRATCHED' &&
        c.outcome === 'WON' &&
        readPaisaField(c.remainingAmountPaisa, c.remainingAmount) > 0 &&
        Date.parse(c.expiresAt) > nowMs
    )
    .reduce((acc, c) => acc + readPaisaField(c.remainingAmountPaisa, c.remainingAmount), 0);
  return fromPaiseInt(Math.max(0, paisa));
}

function syncDailyPoolSnapshot(erp: ErpStore, campaignDate: string, nowIso: string): void {
  const stats = getDailyScratchPoolStats(erp, campaignDate);
  const prev = erp.rewardDailyPools.get(campaignDate);
  const tierUsedCounts: Record<string, number> = {};
  for (const ts of stats.tierStats) {
    tierUsedCounts[ts.id] = ts.usedCount;
  }
  erp.rewardDailyPools.set(campaignDate, {
    campaignDate,
    version: (prev?.version ?? 0) + 1,
    dailyPoolAmount: stats.dailyPoolAmount,
    dailyPoolAmountPaisa: toPaiseInt(stats.dailyPoolAmount),
    allocatedAmount: stats.totalAllocatedToday,
    allocatedAmountPaisa: toPaiseInt(stats.totalAllocatedToday),
    cardsIssuedCount: stats.totalCardsIssuedToday,
    winnersCount: stats.winnersToday,
    consolationsCount: stats.consolationsToday,
    tierUsedCounts,
    updatedAt: nowIso,
  });
}

const pendingExpiryWrites = new WeakMap<
  ErpStore,
  { cards: Map<string, ScratchCardRecord>; ledgers: Map<string, RewardLedgerEntry> }
>();

export async function flushPendingRewardExpiryWrites(erp: ErpStore): Promise<void> {
  const bucket = pendingExpiryWrites.get(erp);
  if (!bucket || (bucket.cards.size === 0 && bucket.ledgers.size === 0)) return;
  const cardEntries = Array.from(bucket.cards.entries());
  const ledgerEntries = Array.from(bucket.ledgers.entries());
  await commitDirectOpsAtomic({
    label: 'rewards/expiry_flush',
    ops: [
      ...cardEntries.map(([, c]) => ({
        collection: 'rewardScratchCards',
        docId: c.cardId,
        data: c as unknown as Record<string, unknown>,
      })),
      ...ledgerEntries.map(([, l]) => ({
        collection: 'rewardLedger',
        docId: l.ledgerId,
        data: l as unknown as Record<string, unknown>,
      })),
    ],
  });
  // Clear only entries that actually committed cleanly; on failure items stay queued for retry.
  for (const [k] of cardEntries) bucket.cards.delete(k);
  for (const [k] of ledgerEntries) bucket.ledgers.delete(k);
}

function round2(n: number): number {
  return fromPaiseInt(toPaiseInt(n));
}

export function resolveCustomerFirebaseUid(erp: ErpStore, customerId: string): string {
  const customer = erp.customers.find((c) => c.customerId === customerId && !c.deletedAt);
  if (customer?.portalUid && customer.portalUid.trim()) {
    return customer.portalUid.trim();
  }
  const normMob = String(customer?.mobile || '').replace(/\D/g, '').slice(-10);
  const users = erp.securityStore?.users || [];
  const matchedUser = users.find((u) => {
    if (u.userId === customer?.portalUid || u.userId === customerId) return true;
    if (normMob && u.role === 'CUSTOMER') {
      return String(u.mobile || '').replace(/\D/g, '').slice(-10) === normMob;
    }
    return false;
  });
  return matchedUser?.firebaseUid?.trim() || '';
}

export function getTodayIstDateStr(date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function addDaysToIsoTimestamp(baseIso: string, days: number): string {
  const dt = new Date(baseIso);
  if (Number.isNaN(dt.getTime())) return new Date(Date.now() + days * 86_400_000).toISOString();
  dt.setUTCDate(dt.getUTCDate() + Math.max(1, Math.round(days)));
  return dt.toISOString();
}

export function generateCustomerReferralCode(customerId: string): string {
  const fallback = crypto.randomBytes(4).toString('hex').toUpperCase();
  return deriveCustomerReferralCode(customerId, fallback);
}

export function resolveCustomerByReferralInput(
  erp: ErpStore,
  rawCode: string
): ErpCustomer | undefined {
  const trimmed = String(rawCode || '').trim();
  if (!trimmed) return undefined;
  const upper = trimmed.toUpperCase();
  const digits = trimmed.replace(/\D/g, '').slice(-10);

  return erp.customers.find((c) => {
    if (c.deletedAt || c.isArchived) return false;
    const cCode = (c.referralCode || generateCustomerReferralCode(c.customerId)).toUpperCase();
    const cRef = String(c.referenceNo || '').toUpperCase();
    const cId = String(c.customerId || '').toUpperCase();
    const cMob = String(c.mobile || '').replace(/\D/g, '').slice(-10);
    return (
      cCode === upper ||
      cId === upper ||
      (cRef && cRef === upper) ||
      (digits.length === 10 && cMob === digits)
    );
  });
}

export function validateAndBindReferralForNewCustomer(params: {
  erp: ErpStore;
  referredByCode?: string;
  mobile: string;
  email?: string;
  aadhaarLast4?: string;
  candidateCustomerId?: string;
}): {
  valid: boolean;
  error?: string;
  referrer?: ErpCustomer;
  referralCodeUsed?: string;
} {
  const code = String(params.referredByCode ?? '').trim();
  if (!code) {
    return { valid: true };
  }
  const referrer = resolveCustomerByReferralInput(params.erp, code);
  if (!referrer) {
    return {
      valid: false,
      error: `Invalid referral code "${sanitizeText(code)}". Please verify the referrer code or mobile number.`,
    };
  }
  if (referrer.status !== 'Active') {
    return {
      valid: false,
      error: 'The selected referrer customer account is not active.',
    };
  }

  const normMob = String(params.mobile || '').replace(/\D/g, '').slice(-10);
  const refMob = String(referrer.mobile || '').replace(/\D/g, '').slice(-10);
  if (normMob && refMob && normMob === refMob) {
    return {
      valid: false,
      error: 'Self-referral is not allowed (mobile number matches referrer).',
    };
  }
  if (
    params.candidateCustomerId &&
    referrer.customerId.toUpperCase() === params.candidateCustomerId.toUpperCase()
  ) {
    return {
      valid: false,
      error: 'Self-referral is not allowed.',
    };
  }
  if (
    params.email &&
    referrer.email &&
    params.email.trim().toLowerCase() === referrer.email.trim().toLowerCase()
  ) {
    return {
      valid: false,
      error: 'Self-referral is not allowed (email matches referrer).',
    };
  }
  if (
    params.aadhaarLast4 &&
    referrer.aadhaarLast4 &&
    params.aadhaarLast4 === referrer.aadhaarLast4 &&
    normMob === refMob
  ) {
    return {
      valid: false,
      error: 'Self-referral is not allowed.',
    };
  }

  return {
    valid: true,
    referrer,
    referralCodeUsed: referrer.referralCode || generateCustomerReferralCode(referrer.customerId),
  };
}

export function expireDueScratchCardsForCustomer(
  erp: ErpStore,
  customerId?: string,
  nowIso = new Date().toISOString(),
  actorUserId = 'SYSTEM'
): number {
  const nowMs = Date.parse(nowIso) || Date.now();
  let expiredCount = 0;

  for (const card of erp.scratchCards) {
    if (customerId && card.customerId !== customerId) continue;
    if (card.status === 'EXPIRED' || card.status === 'REVERSED') continue;
    const expMs = Date.parse(card.expiresAt);
    if (!Number.isFinite(expMs) || expMs > nowMs) continue;

    const remainingPaisa = Math.max(0, readPaisaField(card.remainingAmountPaisa, card.remainingAmount));
    const remaining = fromPaiseInt(remainingPaisa);
    const ownerUid = card.customerUid || resolveCustomerFirebaseUid(erp, card.customerId);
    if (ownerUid && !card.customerUid) card.customerUid = ownerUid;
    const prevStatus = card.status;
    card.status = 'EXPIRED';
    let createdExpiryLedger: RewardLedgerEntry | null = null;
    if (card.outcome === 'WON' && remainingPaisa > 0) {
      card.redemptionStatus = 'EXPIRED';
      if (prevStatus === 'SCRATCHED') {
        const hasMatchingEarn = erp.rewardLedger.some(
          (e) =>
            e.entryType === 'EARN' &&
            e.walletType === 'SCRATCH' &&
            e.customerId === card.customerId &&
            e.status !== 'PENDING' &&
            (e.cardId === card.cardId || e.idempotencyKey === `EARN-SCRATCH:${card.cardId}`)
        );
        const idemKey = `EXPIRY:${card.cardId}`;
        if (hasMatchingEarn && !erp.rewardLedger.some((e) => e.idempotencyKey === idemKey)) {
          const currentBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, card.customerId, 'SCRATCH'));
          const nextBalPaisa = Math.max(0, currentBalPaisa - remainingPaisa);
          const ledgerId = deterministicRewardDocId('LED', idemKey);
          createdExpiryLedger = {
            ledgerId,
            customerId: card.customerId,
            ...(ownerUid ? { customerUid: ownerUid } : {}),
            walletType: 'SCRATCH',
            entryType: 'EXPIRY',
            amount: remaining,
            amountPaisa: remainingPaisa,
            signedAmount: -remaining,
            signedAmountPaisa: -remainingPaisa,
            balanceAfter: fromPaiseInt(nextBalPaisa),
            balanceAfterPaisa: nextBalPaisa,
            remainingAmount: 0,
            remainingAmountPaisa: 0,
            sourceRef: card.invoiceNo || card.applicationNo || card.cardId,
            invoiceNo: card.invoiceNo,
            applicationNo: card.applicationNo,
            cardId: card.cardId,
            status: 'EXPIRED',
            expiresAt: card.expiresAt,
            reason: `Scratch card ${card.cardId} expired after validity window`,
            actorUserId,
            idempotencyKey: idemKey,
            createdAt: nowIso,
          };
          erp.rewardLedger.unshift(createdExpiryLedger);
          updateWalletGuardInMemory(erp, card.customerId, ledgerId, 'EXPIRY', nowIso);
        }
      }
      expiredCount += 1;
    } else if (card.outcome === 'CONSOLATION') {
      card.redemptionStatus = 'NONE';
    }
    let bucket = pendingExpiryWrites.get(erp);
    if (!bucket) {
      bucket = { cards: new Map(), ledgers: new Map() };
      pendingExpiryWrites.set(erp, bucket);
    }
    bucket.cards.set(card.cardId, card);
    if (createdExpiryLedger) {
      bucket.ledgers.set(createdExpiryLedger.ledgerId, createdExpiryLedger);
    }
  }
  return expiredCount;
}

export function getWalletBalanceFromLedger(
  erp: ErpStore,
  customerId: string,
  walletType: RewardWalletType
): number {
  const sumPaisa = erp.rewardLedger
    .filter(
      (e) =>
        e.customerId === customerId &&
        e.walletType === walletType &&
        e.status !== 'PENDING'
    )
    .reduce((acc, e) => acc + readPaisaField(e.signedAmountPaisa, e.signedAmount), 0);
  return fromPaiseInt(Math.max(0, sumPaisa));
}

export function getCustomerAvailableScratchBalance(
  erp: ErpStore,
  customerId: string,
  nowIso = new Date().toISOString()
): number {
  expireDueScratchCardsForCustomer(erp, customerId, nowIso);
  const nowMs = Date.parse(nowIso) || Date.now();
  const cardSum = erp.scratchCards
    .filter(
      (c) =>
        c.customerId === customerId &&
        c.status === 'SCRATCHED' &&
        c.outcome === 'WON' &&
        c.remainingAmount > 0 &&
        Date.parse(c.expiresAt) > nowMs
    )
    .reduce((acc, c) => acc + round2(c.remainingAmount), 0);
  return round2(Math.max(0, cardSum));
}

export function getCustomerAvailableReferralBalance(
  erp: ErpStore,
  customerId: string
): number {
  return getWalletBalanceFromLedger(erp, customerId, 'REFERRAL');
}

export function computeWalletSummary(
  erp: ErpStore,
  customerId: string,
  walletType: RewardWalletType,
  nowIso = new Date().toISOString(),
  options?: { includeUnrevealedPrize?: boolean }
): CustomerWalletSummary {
  const allowUnrevealedPrize = options?.includeUnrevealedPrize === true;
  if (walletType === 'SCRATCH') {
    expireDueScratchCardsForCustomer(erp, customerId, nowIso);
  }
  const nowMs = Date.parse(nowIso) || Date.now();
  const entries = erp.rewardLedger.filter(
    (e) => e.customerId === customerId && e.walletType === walletType
  );

  const totalEarned = fromPaiseInt(
    entries
      .filter((e) => (e.entryType === 'EARN' || (e.entryType === 'ADJUSTMENT' && readPaisaField(e.signedAmountPaisa, e.signedAmount) > 0)) && e.status !== 'PENDING')
      .reduce((acc, e) => acc + Math.max(0, readPaisaField(e.signedAmountPaisa, e.signedAmount)), 0)
  );
  const totalRedeemed = fromPaiseInt(
    entries
      .filter((e) => e.entryType === 'REDEEM')
      .reduce((acc, e) => acc + Math.abs(readPaisaField(e.signedAmountPaisa, e.signedAmount)), 0)
  );
  const expiredAmount = fromPaiseInt(
    entries
      .filter((e) => e.entryType === 'EXPIRY')
      .reduce((acc, e) => acc + Math.abs(readPaisaField(e.signedAmountPaisa, e.signedAmount)), 0)
  );
  const reversedAmount = fromPaiseInt(
    entries
      .filter((e) => e.entryType === 'REVERSAL')
      .reduce((acc, e) => acc + Math.abs(readPaisaField(e.signedAmountPaisa, e.signedAmount)), 0)
  );

  let availableBalance = 0;
  let pendingBalance = 0;
  let nextExpiryAt: string | null = null;

  if (walletType === 'SCRATCH') {
    const activeCards = erp.scratchCards.filter(
      (c) =>
        c.customerId === customerId &&
        c.status === 'SCRATCHED' &&
        c.outcome === 'WON' &&
        readPaisaField(c.remainingAmountPaisa, c.remainingAmount) > 0 &&
        Date.parse(c.expiresAt) > nowMs
    );
    availableBalance = fromPaiseInt(
      activeCards.reduce((acc, c) => acc + readPaisaField(c.remainingAmountPaisa, c.remainingAmount), 0)
    );
    pendingBalance = allowUnrevealedPrize
      ? fromPaiseInt(
          erp.scratchCards
            .filter(
              (c) =>
                c.customerId === customerId &&
                c.status === 'UNSCRATCHED' &&
                c.outcome === 'WON' &&
                Date.parse(c.expiresAt) > nowMs
            )
            .reduce((acc, c) => acc + readPaisaField(c.prizeAmountPaisa, c.prizeAmount), 0)
        )
      : 0;
    if (activeCards.length > 0) {
      nextExpiryAt = activeCards
        .map((c) => c.expiresAt)
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    }
  } else {
    availableBalance = getCustomerAvailableReferralBalance(erp, customerId);
    pendingBalance = fromPaiseInt(
      erp.referralEarnings
        .filter((r) => r.referrerCustomerId === customerId && r.status === 'PENDING')
        .reduce((acc, r) => acc + readPaisaField(r.earnedAmountPaisa, r.earnedAmount), 0)
    );
  }

  return {
    walletType,
    totalEarned,
    availableBalance,
    pendingBalance,
    totalRedeemed,
    expiredAmount,
    reversedAmount,
    nextExpiryAt,
  };
}

export function getCustomerRewardsOverview(
  erp: ErpStore,
  customerId: string,
  options?: { includeUnrevealedPrize?: boolean }
): CustomerRewardsOverview | null {
  const allowUnrevealedPrize = options?.includeUnrevealedPrize === true;
  const customer = erp.customers.find((c) => c.customerId === customerId && !c.deletedAt);
  if (!customer) return null;
  const nowIso = new Date().toISOString();
  const scratchWallet = computeWalletSummary(erp, customerId, 'SCRATCH', nowIso, {
    includeUnrevealedPrize: allowUnrevealedPrize,
  });
  const referralWallet = computeWalletSummary(erp, customerId, 'REFERRAL', nowIso, {
    includeUnrevealedPrize: allowUnrevealedPrize,
  });
  const referredCustomersCount = erp.customers.filter(
    (c) => !c.deletedAt && c.referredByCustomerId === customerId
  ).length;

  return {
    customerId: customer.customerId,
    customerName: customer.fullName,
    referralCode: customer.referralCode || generateCustomerReferralCode(customer.customerId),
    referredByCustomerId: customer.referredByCustomerId ?? null,
    referralCodeUsed: customer.referralCodeUsed ?? null,
    referredAt: customer.referredAt ?? null,
    referralLocked: Boolean(customer.referralLocked || customer.referredByCustomerId),
    referredCustomersCount,
    scratchWallet,
    referralWallet,
    combinedAvailableBalance: fromPaiseInt(
      toPaiseInt(scratchWallet.availableBalance) + toPaiseInt(referralWallet.availableBalance)
    ),
    scratchCards: erp.scratchCards
      .filter((c) => c.customerId === customerId)
      .sort((a, b) => Date.parse(b.issuedAt) - Date.parse(a.issuedAt))
      .map((c) => redactScratchCardForClient(c, { allowUnrevealedPrize }) as ScratchCardRecord),
    referralEarnings: erp.referralEarnings
      .filter((r) => r.referrerCustomerId === customerId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    ledgerEntries: erp.rewardLedger
      .filter((e) => e.customerId === customerId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
  };
}

export function isCampaignWithinSchedule(
  settings: RewardCampaignSettings,
  dateStr = getTodayIstDateStr()
): { active: boolean; reason?: string } {
  if (settings.paused) {
    return { active: false, reason: 'Rewards campaign is currently paused by Admin.' };
  }
  if (settings.campaignStartDate && dateStr < settings.campaignStartDate) {
    return { active: false, reason: `Campaign starts on ${settings.campaignStartDate}.` };
  }
  if (settings.campaignEndDate && dateStr > settings.campaignEndDate) {
    return { active: false, reason: `Campaign ended on ${settings.campaignEndDate}.` };
  }
  return { active: true };
}

export function isServiceEligibleForRewards(
  settings: RewardCampaignSettings,
  serviceIds: string[]
): boolean {
  if (settings.eligibleServiceIds === 'ALL') return true;
  if (!Array.isArray(settings.eligibleServiceIds) || settings.eligibleServiceIds.length === 0) {
    return false;
  }
  const allowed = new Set(settings.eligibleServiceIds);
  return serviceIds.some((sid) => allowed.has(sid));
}

export function previewInvoiceRewards(
  erp: ErpStore,
  params: {
    customerId: string;
    serviceIds: string[];
    serviceChargeAmount: number;
    govtFeeAmount?: number;
    otherChargesAmount?: number;
    manualDiscountType?: 'FLAT' | 'PERCENT';
    manualDiscountValue?: number;
    useScratchReward?: boolean;
    useReferralReward?: boolean;
    applyRewards?: boolean;
  }
): InvoiceRewardsBreakdown {
  const settings = erp.rewardCampaignSettings;
  const serviceChargeAmount = round2(Math.max(0, Number(params.serviceChargeAmount || 0)));
  const govtFeeAmount = round2(Math.max(0, Number(params.govtFeeAmount || 0)));
  const otherChargesAmount = round2(Math.max(0, Number(params.otherChargesAmount || 0)));
  const grossBillAmount = round2(serviceChargeAmount + govtFeeAmount + otherChargesAmount);

  const manualRaw = Math.max(0, Number(params.manualDiscountValue || 0));
  const manualDiscountAmount = round2(
    Math.min(
      grossBillAmount,
      params.manualDiscountType === 'PERCENT'
        ? (grossBillAmount * Math.min(100, manualRaw)) / 100
        : manualRaw
    )
  );

  const nowIso = new Date().toISOString();
  const availableScratchBalance = params.customerId
    ? getCustomerAvailableScratchBalance(erp, params.customerId, nowIso)
    : 0;
  const availableReferralBalance = params.customerId
    ? getCustomerAvailableReferralBalance(erp, params.customerId)
    : 0;

  const scheduleCheck = isCampaignWithinSchedule(settings);
  let eligibleForRewards = scheduleCheck.active;
  let ineligibleReason = scheduleCheck.reason;

  if (eligibleForRewards && grossBillAmount < (settings.minInvoiceAmount || 0)) {
    eligibleForRewards = false;
    ineligibleReason = `Minimum invoice amount ₹${settings.minInvoiceAmount} required for reward redemption.`;
  }
  if (
    eligibleForRewards &&
    params.serviceIds.length > 0 &&
    !isServiceEligibleForRewards(settings, params.serviceIds)
  ) {
    eligibleForRewards = false;
    ineligibleReason = 'Selected service(s) are not included in the reward redemption rules.';
  }

  const defaultApply =
    params.applyRewards !== undefined
      ? Boolean(params.applyRewards)
      : settings.applyMode === 'AUTO';
  const wantScratch =
    params.useScratchReward !== undefined ? Boolean(params.useScratchReward) : defaultApply;
  const wantReferral =
    params.useReferralReward !== undefined ? Boolean(params.useReferralReward) : defaultApply;

  const remainingAfterManualPaisa = Math.max(0, toPaiseInt(grossBillAmount) - toPaiseInt(manualDiscountAmount));
  let maxRewardCapPaisa = remainingAfterManualPaisa;
  if (
    settings.maxDiscountPerInvoice !== null &&
    settings.maxDiscountPerInvoice !== undefined &&
    readPaisaField(settings.maxDiscountPerInvoicePaisa, settings.maxDiscountPerInvoice) > 0
  ) {
    maxRewardCapPaisa = Math.min(
      maxRewardCapPaisa,
      readPaisaField(settings.maxDiscountPerInvoicePaisa, settings.maxDiscountPerInvoice)
    );
  }
  if (
    settings.maxRedemptionPercent !== null &&
    settings.maxRedemptionPercent !== undefined &&
    Number.isFinite(Number(settings.maxRedemptionPercent)) &&
    Number(settings.maxRedemptionPercent) >= 0
  ) {
    const pct = Math.min(100, Math.max(0, Number(settings.maxRedemptionPercent)));
    const nonGovtBasePaisa = Math.max(0, toPaiseInt(serviceChargeAmount) - toPaiseInt(manualDiscountAmount));
    const pctBasePaisa = serviceChargeAmount > 0 ? nonGovtBasePaisa : remainingAfterManualPaisa;
    const pctCapPaisa = Math.round((pctBasePaisa * pct) / 100);
    maxRewardCapPaisa = Math.min(maxRewardCapPaisa, pctCapPaisa);
  }
  const maxRewardCap = fromPaiseInt(maxRewardCapPaisa);

  let scratchDiscountAmount = 0;
  let referralDiscountAmount = 0;
  const allocations: InvoiceRewardsBreakdown['allocations'] = [];

  if (eligibleForRewards && maxRewardCap > 0) {
    const potentialScratch =
      wantScratch && settings.scratchEnabled
        ? round2(Math.min(availableScratchBalance, maxRewardCap))
        : 0;
    const potentialReferral =
      wantReferral && settings.referralEnabled
        ? round2(Math.min(availableReferralBalance, maxRewardCap))
        : 0;

    if (!settings.allowStacking) {
      if (potentialScratch >= potentialReferral && potentialScratch > 0) {
        scratchDiscountAmount = potentialScratch;
      } else if (potentialReferral > 0) {
        referralDiscountAmount = potentialReferral;
      }
    } else {
      scratchDiscountAmount = potentialScratch;
      const remCap = round2(Math.max(0, maxRewardCap - scratchDiscountAmount));
      referralDiscountAmount = round2(Math.min(potentialReferral, remCap));
    }

    if (scratchDiscountAmount > 0) {
      let left = scratchDiscountAmount;
      const activeCards = erp.scratchCards
        .filter(
          (c) =>
            c.customerId === params.customerId &&
            c.status === 'SCRATCHED' &&
            c.outcome === 'WON' &&
            c.remainingAmount > 0 &&
            Date.parse(c.expiresAt) > Date.parse(nowIso)
        )
        .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
      for (const card of activeCards) {
        if (left <= 0) break;
        const take = round2(Math.min(left, card.remainingAmount));
        if (!settings.allowPartialRedemption && take < card.remainingAmount) {
          continue;
        }
        if (take > 0) {
          allocations.push({ walletType: 'SCRATCH', sourceId: card.cardId, amount: take });
          left = round2(left - take);
        }
      }
      // If partial redemption was disallowed and not all scratchDiscountAmount could be matched cleanly:
      scratchDiscountAmount = round2(
        allocations.filter((a) => a.walletType === 'SCRATCH').reduce((s, a) => s + a.amount, 0)
      );
      if (settings.allowStacking && wantReferral && settings.referralEnabled) {
        const remCap = round2(Math.max(0, maxRewardCap - scratchDiscountAmount));
        referralDiscountAmount = round2(Math.min(availableReferralBalance, remCap));
      }
    }
    if (referralDiscountAmount > 0) {
      allocations.push({
        walletType: 'REFERRAL',
        sourceId: 'REFERRAL_WALLET',
        amount: referralDiscountAmount,
      });
    }
  }

  const totalRewardDiscountAmount = round2(scratchDiscountAmount + referralDiscountAmount);
  const totalDiscountAmount = round2(
    Math.min(grossBillAmount, manualDiscountAmount + totalRewardDiscountAmount)
  );
  const finalPayableAmount = round2(Math.max(0, grossBillAmount - totalDiscountAmount));

  return {
    serviceChargeAmount,
    govtFeeAmount,
    otherChargesAmount,
    grossBillAmount,
    manualDiscountAmount,
    scratchDiscountAmount,
    referralDiscountAmount,
    totalRewardDiscountAmount,
    totalDiscountAmount,
    finalPayableAmount,
    availableScratchBalance,
    availableReferralBalance,
    applyMode: settings.applyMode,
    eligibleForRewards,
    ineligibleReason,
    allocations,
  };
}

export async function redeemRewardsForInvoice(
  erp: ErpStore,
  params: {
    customerId: string;
    invoiceRef: string; // applicationNo or cscOrderId
    invoiceNo?: string;
    applicationNo?: string;
    scratchDiscountAmount: number;
    referralDiscountAmount: number;
    actorUserId: string;
  }
): Promise<{
  alreadyRedeemed: boolean;
  scratchRedeemed: number;
  referralRedeemed: number;
}> {
  return erp.runRewardAtomic(async () => {
    const idemScratch = `REDEEM-SCRATCH:${params.invoiceRef}`;
    const idemReferral = `REDEEM-REFERRAL:${params.invoiceRef}`;
    const existingScratch = erp.rewardLedger.find((e) => e.idempotencyKey === idemScratch);
    const existingReferral = erp.rewardLedger.find((e) => e.idempotencyKey === idemReferral);
    if (existingScratch || existingReferral) {
      return {
        alreadyRedeemed: true,
        scratchRedeemed: existingScratch ? Math.abs(existingScratch.signedAmount) : 0,
        referralRedeemed: existingReferral ? Math.abs(existingReferral.signedAmount) : 0,
      };
    }

    const nowIso = new Date().toISOString();
    expireDueScratchCardsForCustomer(erp, params.customerId, nowIso, params.actorUserId);
    await flushPendingRewardExpiryWrites(erp);
    const ownerUid = resolveCustomerFirebaseUid(erp, params.customerId);

    const targetScratchPaisa = Math.max(0, toPaiseInt(params.scratchDiscountAmount));
    const targetReferralPaisa = Math.max(0, toPaiseInt(params.referralDiscountAmount));
    const targetScratch = fromPaiseInt(targetScratchPaisa);
    const targetReferral = fromPaiseInt(targetReferralPaisa);

    const touchedCards: Array<{
      card: ScratchCardRecord;
      prevRedeemed: number;
      prevRedeemedPaisa?: number;
      prevRemaining: number;
      prevRemainingPaisa?: number;
      prevRedemptionStatus: ScratchCardRecord['redemptionStatus'];
    }> = [];
    const createdLedgerEntries: RewardLedgerEntry[] = [];

    let scratchRedeemedPaisa = 0;
    if (targetScratchPaisa > 0) {
      const availableScratchPaisa = toPaiseInt(
        getCustomerAvailableScratchBalance(erp, params.customerId, nowIso)
      );
      if (targetScratchPaisa > availableScratchPaisa) {
        throw new Error(
          `Insufficient active Scratch Card reward balance (available ₹${fromPaiseInt(availableScratchPaisa)}, required ₹${targetScratch}).`
        );
      }
      let remainingNeedPaisa = targetScratchPaisa;
      const activeCards = erp.scratchCards
        .filter(
          (c) =>
            c.customerId === params.customerId &&
            c.status === 'SCRATCHED' &&
            c.outcome === 'WON' &&
            readPaisaField(c.remainingAmountPaisa, c.remainingAmount) > 0 &&
            Date.parse(c.expiresAt) > Date.parse(nowIso)
        )
        .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));

      if (activeCards.length > MAX_CARDS_PER_REDEEM_TX) {
        const coveredPaisa = activeCards
          .slice(0, MAX_CARDS_PER_REDEEM_TX)
          .reduce((acc, c) => acc + readPaisaField(c.remainingAmountPaisa, c.remainingAmount), 0);
        if (coveredPaisa < targetScratchPaisa) {
          throw new Error(
            `Redemption spans more than ${MAX_CARDS_PER_REDEEM_TX} active scratch cards; please split into smaller redemptions.`
          );
        }
      }

      const cardAllocations: RewardLedgerCardAllocation[] = [];
      for (const card of activeCards.slice(0, MAX_CARDS_PER_REDEEM_TX)) {
        if (remainingNeedPaisa <= 0) break;
        const cardRemPaisa = readPaisaField(card.remainingAmountPaisa, card.remainingAmount);
        const cardRedPaisa = readPaisaField(card.redeemedAmountPaisa, card.redeemedAmount);
        const deductPaisa = Math.min(remainingNeedPaisa, cardRemPaisa);
        if (deductPaisa <= 0) continue;
        touchedCards.push({
          card,
          prevRedeemed: card.redeemedAmount,
          prevRedeemedPaisa: card.redeemedAmountPaisa,
          prevRemaining: card.remainingAmount,
          prevRemainingPaisa: card.remainingAmountPaisa,
          prevRedemptionStatus: card.redemptionStatus,
        });
        if (ownerUid && !card.customerUid) card.customerUid = ownerUid;
        const nextRedPaisa = cardRedPaisa + deductPaisa;
        const nextRemPaisa = Math.max(0, cardRemPaisa - deductPaisa);
        card.redeemedAmountPaisa = nextRedPaisa;
        card.redeemedAmount = fromPaiseInt(nextRedPaisa);
        card.remainingAmountPaisa = nextRemPaisa;
        card.remainingAmount = fromPaiseInt(nextRemPaisa);
        card.redemptionStatus = nextRemPaisa <= 0 ? 'REDEEMED' : 'PARTIALLY_REDEEMED';
        cardAllocations.push({
          cardId: card.cardId,
          amount: fromPaiseInt(deductPaisa),
          amountPaisa: deductPaisa,
        });
        remainingNeedPaisa -= deductPaisa;
        scratchRedeemedPaisa += deductPaisa;
      }

      if (scratchRedeemedPaisa > 0) {
        const currBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, params.customerId, 'SCRATCH'));
        const balAfterPaisa = Math.max(0, currBalPaisa - scratchRedeemedPaisa);
        const scratchRedeemedAmt = fromPaiseInt(scratchRedeemedPaisa);
        const ledgerId = deterministicRewardDocId('LED', idemScratch);
        const ledgerEntry: RewardLedgerEntry = {
          ledgerId,
          customerId: params.customerId,
          ...(ownerUid ? { customerUid: ownerUid } : {}),
          walletType: 'SCRATCH',
          entryType: 'REDEEM',
          amount: scratchRedeemedAmt,
          amountPaisa: scratchRedeemedPaisa,
          signedAmount: -scratchRedeemedAmt,
          signedAmountPaisa: -scratchRedeemedPaisa,
          balanceAfter: fromPaiseInt(balAfterPaisa),
          balanceAfterPaisa: balAfterPaisa,
          sourceRef: params.invoiceRef,
          invoiceNo: params.invoiceNo,
          applicationNo: params.applicationNo,
          cardAllocations,
          status: 'POSTED',
          reason: `Redeemed Scratch Card reward on invoice ${params.invoiceNo || params.invoiceRef}`,
          actorUserId: params.actorUserId,
          idempotencyKey: idemScratch,
          createdAt: nowIso,
        };
        erp.rewardLedger.unshift(ledgerEntry);
        createdLedgerEntries.push(ledgerEntry);
      }
    }

    let referralRedeemedPaisa = 0;
    if (targetReferralPaisa > 0) {
      const availableReferralPaisa = toPaiseInt(
        getCustomerAvailableReferralBalance(erp, params.customerId)
      );
      if (targetReferralPaisa > availableReferralPaisa) {
        for (const t of touchedCards) {
          t.card.redeemedAmount = t.prevRedeemed;
          t.card.redeemedAmountPaisa = t.prevRedeemedPaisa;
          t.card.remainingAmount = t.prevRemaining;
          t.card.remainingAmountPaisa = t.prevRemainingPaisa;
          t.card.redemptionStatus = t.prevRedemptionStatus;
        }
        for (const le of createdLedgerEntries) {
          const idx = erp.rewardLedger.indexOf(le);
          if (idx >= 0) erp.rewardLedger.splice(idx, 1);
        }
        throw new Error(
          `Insufficient Referral Reward balance (available ₹${fromPaiseInt(availableReferralPaisa)}, required ₹${targetReferral}).`
        );
      }
      referralRedeemedPaisa = targetReferralPaisa;
      const balAfterPaisa = Math.max(0, availableReferralPaisa - referralRedeemedPaisa);
      const refRedeemedAmt = fromPaiseInt(referralRedeemedPaisa);
      const refLedgerId = deterministicRewardDocId('LED', idemReferral);
      const refEntry: RewardLedgerEntry = {
        ledgerId: refLedgerId,
        customerId: params.customerId,
        ...(ownerUid ? { customerUid: ownerUid } : {}),
        walletType: 'REFERRAL',
        entryType: 'REDEEM',
        amount: refRedeemedAmt,
        amountPaisa: referralRedeemedPaisa,
        signedAmount: -refRedeemedAmt,
        signedAmountPaisa: -referralRedeemedPaisa,
        balanceAfter: fromPaiseInt(balAfterPaisa),
        balanceAfterPaisa: balAfterPaisa,
        sourceRef: params.invoiceRef,
        invoiceNo: params.invoiceNo,
        applicationNo: params.applicationNo,
        status: 'POSTED',
        reason: `Redeemed Referral reward on invoice ${params.invoiceNo || params.invoiceRef}`,
        actorUserId: params.actorUserId,
        idempotencyKey: idemReferral,
        createdAt: nowIso,
      };
      erp.rewardLedger.unshift(refEntry);
      createdLedgerEntries.push(refEntry);
    }

    const scratchRedeemed = fromPaiseInt(scratchRedeemedPaisa);
    const referralRedeemed = fromPaiseInt(referralRedeemedPaisa);
    updateWalletGuardInMemory(
      erp,
      params.customerId,
      createdLedgerEntries[createdLedgerEntries.length - 1]?.ledgerId ?? null,
      'REDEEM',
      nowIso
    );

    try {
      await commitDirectOpsAtomic({
        label: 'rewards redeem invoice',
        actorUserId: params.actorUserId,
        ops: [
          ...touchedCards.map((t) => ({
            collection: 'rewardScratchCards',
            docId: t.card.cardId,
            data: t.card as unknown as Record<string, unknown>,
          })),
          ...createdLedgerEntries.map((le) => ({
            collection: 'rewardLedger',
            docId: le.ledgerId,
            data: le as unknown as Record<string, unknown>,
          })),
        ],
      });
    } catch (err) {
      if (!hasContextDurableOrUncertainWrites(operationContextStorage.getStore())) {
        for (const t of touchedCards) {
          t.card.redeemedAmount = t.prevRedeemed;
          t.card.remainingAmount = t.prevRemaining;
          t.card.redemptionStatus = t.prevRedemptionStatus;
        }
        for (const le of createdLedgerEntries) {
          const idx = erp.rewardLedger.indexOf(le);
          if (idx >= 0) erp.rewardLedger.splice(idx, 1);
        }
      }
      throw err;
    }

    return {
      alreadyRedeemed: false,
      scratchRedeemed,
      referralRedeemed,
    };
  });
}

export function getDailyScratchPoolStats(
  erp: ErpStore,
  campaignDate = getTodayIstDateStr(),
  options?: { revealedOnly?: boolean }
) {
  const settings = erp.rewardCampaignSettings;
  const revealedOnly = options?.revealedOnly === true;
  const todaysCards = erp.scratchCards.filter(
    (c) => c.campaignDate === campaignDate && c.status !== 'REVERSED'
  );
  const eligiblePoolCards = revealedOnly
    ? todaysCards.filter((c) => c.status !== 'UNSCRATCHED')
    : todaysCards;
  const wonCards = eligiblePoolCards.filter((c) => c.outcome === 'WON');
  const dailyPoolPaisa = readPaisaField(settings.dailyPoolAmountPaisa, settings.dailyPoolAmount);
  const totalAllocatedPaisa = wonCards.reduce(
    (s, c) => s + readPaisaField(c.prizeAmountPaisa, c.prizeAmount),
    0
  );
  const remainingBudgetPaisa = Math.max(0, dailyPoolPaisa - totalAllocatedPaisa);
  const totalAllocatedToday = fromPaiseInt(totalAllocatedPaisa);
  const remainingBudget = fromPaiseInt(remainingBudgetPaisa);

  const tierStats = settings.prizeTiers.map((tier) => {
    const tierPaisa = readPaisaField(tier.amountPaisa, tier.amount);
    const used = wonCards.filter((c) => readPaisaField(c.prizeAmountPaisa, c.prizeAmount) === tierPaisa).length;
    return {
      ...tier,
      usedCount: used,
      remainingCount: Math.max(0, tier.count - used),
    };
  });

  return {
    campaignDate,
    dailyPoolAmount: fromPaiseInt(dailyPoolPaisa),
    totalAllocatedToday,
    remainingBudget,
    totalCardsIssuedToday: todaysCards.length,
    winnersToday: wonCards.length,
    consolationsToday: eligiblePoolCards.filter((c) => c.outcome === 'CONSOLATION').length,
    tierStats,
  };
}

export async function issueScratchCardForInvoice(
  erp: ErpStore,
  params: {
    customerId: string;
    invoiceRef: string;
    invoiceNo?: string;
    applicationNo?: string;
    cscOrderId?: string;
    sourceTxnId?: string;
    serviceIds: string[];
    serviceName: string;
    invoiceNetAmount: number;
    actorUserId: string;
  }
): Promise<{ card: ScratchCardRecord | null; alreadyIssued: boolean; skippedReason?: string }> {
  return erp.runRewardAtomic(async () => {
    const idemKey = `SCRATCH-CARD:${params.invoiceRef}`;
    const existing = erp.scratchCards.find((c) => c.idempotencyKey === idemKey);
    if (existing) {
      return { card: existing, alreadyIssued: true };
    }

    const settings = erp.rewardCampaignSettings;
    if (!settings.scratchEnabled) {
      return { card: null, alreadyIssued: false, skippedReason: 'Scratch Card feature disabled.' };
    }
    const campaignDate = getTodayIstDateStr();
    const sched = isCampaignWithinSchedule(settings, campaignDate);
    if (!sched.active) {
      return { card: null, alreadyIssued: false, skippedReason: sched.reason };
    }
    if (params.invoiceNetAmount < (settings.minInvoiceAmount || 0)) {
      return {
        card: null,
        alreadyIssued: false,
        skippedReason: `Invoice net amount ₹${params.invoiceNetAmount} below minimum ₹${settings.minInvoiceAmount}.`,
      };
    }
    if (params.serviceIds.length > 0 && !isServiceEligibleForRewards(settings, params.serviceIds)) {
      return { card: null, alreadyIssued: false, skippedReason: 'Service not eligible for campaign.' };
    }

    const customer = erp.customers.find((c) => c.customerId === params.customerId && !c.deletedAt);
    if (!customer) {
      return { card: null, alreadyIssued: false, skippedReason: 'Customer not found.' };
    }
    const ownerUid = resolveCustomerFirebaseUid(erp, customer.customerId);

    const stats = getDailyScratchPoolStats(erp, campaignDate);
    const remainingBudgetPaisa = toPaiseInt(stats.remainingBudget);
    const remainingPrizesPaisa: number[] = [];
    for (const ts of stats.tierStats) {
      const tsAmtPaisa = readPaisaField(ts.amountPaisa, ts.amount);
      if (tsAmtPaisa > 0 && tsAmtPaisa <= remainingBudgetPaisa) {
        for (let i = 0; i < ts.remainingCount; i += 1) {
          remainingPrizesPaisa.push(tsAmtPaisa);
        }
      }
    }

    let prizeAmountPaisa = 0;
    if (remainingPrizesPaisa.length > 0 && remainingBudgetPaisa > 0) {
      const remainingConsolationSlots = Math.max(
        0,
        (settings.consolationPoolSlots ?? 10) - stats.consolationsToday
      );
      const totalTickets = remainingPrizesPaisa.length + remainingConsolationSlots;
      const pick = crypto.randomInt(0, Math.max(1, totalTickets));
      if (pick < remainingPrizesPaisa.length) {
        const candidatePaisa = remainingPrizesPaisa[pick];
        if (candidatePaisa <= remainingBudgetPaisa) {
          prizeAmountPaisa = candidatePaisa;
        }
      }
    }
    const prizeAmount = fromPaiseInt(prizeAmountPaisa);

    const nowIso = new Date().toISOString();
    const expiresAt = addDaysToIsoTimestamp(nowIso, settings.scratchExpiryDays || 30);
    const cardId = deterministicRewardDocId('SC', idemKey);
    const outcome: ScratchCardRecord['outcome'] = prizeAmountPaisa > 0 ? 'WON' : 'CONSOLATION';

    const card: ScratchCardRecord = {
      cardId,
      customerId: customer.customerId,
      ...(ownerUid ? { customerUid: ownerUid } : {}),
      customerName: customer.fullName,
      invoiceNo: params.invoiceNo,
      applicationNo: params.applicationNo,
      cscOrderId: params.cscOrderId,
      sourceTxnId: params.sourceTxnId,
      serviceName: params.serviceName,
      campaignDate,
      status: 'UNSCRATCHED',
      outcome,
      prizeAmount,
      prizeAmountPaisa,
      remainingAmount: prizeAmount,
      remainingAmountPaisa: prizeAmountPaisa,
      redeemedAmount: 0,
      redeemedAmountPaisa: 0,
      redemptionStatus: outcome === 'WON' ? 'AVAILABLE' : 'NONE',
      message:
        outcome === 'WON'
          ? `Congratulations! You won ₹${prizeAmount} Scratch Card reward!`
          : settings.consolationMessage || 'Better luck next time! Thank you for choosing MUN COMPUTER.',
      issuedAt: nowIso,
      scratchedAt: null,
      expiresAt,
      idempotencyKey: idemKey,
    };

    erp.scratchCards.unshift(card);
    syncDailyPoolSnapshot(erp, campaignDate, nowIso);
    try {
      await commitDirectOpsAtomic({
        label: `rewardScratchCards/${card.cardId}`,
        actorUserId: params.actorUserId,
        ops: [
          {
            collection: 'rewardScratchCards',
            docId: card.cardId,
            data: card as unknown as Record<string, unknown>,
          },
        ],
      });
    } catch (err) {
      if (!hasContextDurableOrUncertainWrites(operationContextStorage.getStore())) {
        const idx = erp.scratchCards.indexOf(card);
        if (idx >= 0) erp.scratchCards.splice(idx, 1);
      }
      throw err;
    }
    return { card, alreadyIssued: false };
  });
}

export async function revealScratchCard(
  erp: ErpStore,
  cardId: string,
  actorUserId: string
): Promise<{ card: ScratchCardRecord; newlyScratched: boolean }> {
  return erp.runRewardAtomic(async () => {
    const card = erp.scratchCards.find((c) => c.cardId === cardId);
    if (!card) {
      throw new Error('Scratch card not found.');
    }
    const nowIso = new Date().toISOString();
    if (card.status === 'REVERSED') {
      throw new Error('This scratch card was reversed because the underlying invoice was cancelled or refunded.');
    }
    if (Date.parse(card.expiresAt) <= Date.parse(nowIso)) {
      expireDueScratchCardsForCustomer(erp, card.customerId, nowIso, actorUserId);
      try {
        await flushPendingRewardExpiryWrites(erp);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[RewardsExpiry] flush failed during revealScratchCard:', card.cardId, msg);
        const exId = deterministicRewardDocId('REX', `EXPIRY_WRITE_FAILED:${card.cardId}:${nowIso.slice(0, 10)}`);
        const existingEx = erp.rewardExceptions.find((x) => x.exceptionId === exId);
        if (existingEx) {
          existingEx.lastSeenAt = nowIso;
          existingEx.occurrenceCount += 1;
        } else {
          erp.rewardExceptions.unshift({
            exceptionId: exId,
            type: 'EXPIRY_WRITE_FAILED',
            severity: 'HIGH',
            status: 'OPEN',
            customerId: card.customerId,
            cardId: card.cardId,
            message: `Failed to flush expiry write for card ${card.cardId}: ${msg.slice(0, 200)}`,
            detectedAt: nowIso,
            lastSeenAt: nowIso,
            occurrenceCount: 1,
          });
        }
      }
      throw new Error('This scratch card has expired and can no longer be scratched.');
    }
    if (card.status === 'SCRATCHED') {
      return { card, newlyScratched: false };
    }

    const prevStatus = card.status;
    const prevScratchedAt = card.scratchedAt;
    const ownerUid = card.customerUid || resolveCustomerFirebaseUid(erp, card.customerId);
    if (ownerUid && !card.customerUid) card.customerUid = ownerUid;

    card.status = 'SCRATCHED';
    card.scratchedAt = nowIso;

    let createdLedger: RewardLedgerEntry | null = null;
    const prizePaisa = readPaisaField(card.prizeAmountPaisa, card.prizeAmount);
    const remPaisa = readPaisaField(card.remainingAmountPaisa, card.remainingAmount);
    if (card.outcome === 'WON' && prizePaisa > 0) {
      const idemKey = `EARN-SCRATCH:${card.cardId}`;
      if (!erp.rewardLedger.some((e) => e.idempotencyKey === idemKey)) {
        const currentBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, card.customerId, 'SCRATCH'));
        const nextBalPaisa = currentBalPaisa + prizePaisa;
        const ledgerId = deterministicRewardDocId('LED', idemKey);
        createdLedger = {
          ledgerId,
          customerId: card.customerId,
          ...(ownerUid ? { customerUid: ownerUid } : {}),
          walletType: 'SCRATCH',
          entryType: 'EARN',
          amount: fromPaiseInt(prizePaisa),
          amountPaisa: prizePaisa,
          signedAmount: fromPaiseInt(prizePaisa),
          signedAmountPaisa: prizePaisa,
          balanceAfter: fromPaiseInt(nextBalPaisa),
          balanceAfterPaisa: nextBalPaisa,
          remainingAmount: fromPaiseInt(remPaisa),
          remainingAmountPaisa: remPaisa,
          sourceRef: card.invoiceNo || card.applicationNo || card.cardId,
          invoiceNo: card.invoiceNo,
          applicationNo: card.applicationNo,
          cardId: card.cardId,
          status: 'ACTIVE',
          expiresAt: card.expiresAt,
          reason: `Scratch Card reward won (₹${fromPaiseInt(prizePaisa)}) for ${card.serviceName || 'Service'}`,
          actorUserId,
          idempotencyKey: idemKey,
          createdAt: nowIso,
        };
        erp.rewardLedger.unshift(createdLedger);
        updateWalletGuardInMemory(erp, card.customerId, ledgerId, 'REVEAL', nowIso);
      }
    }

    try {
      await commitDirectOpsAtomic({
        label: `revealScratchCard/${card.cardId}`,
        actorUserId,
        ops: [
          {
            collection: 'rewardScratchCards',
            docId: card.cardId,
            data: card as unknown as Record<string, unknown>,
          },
          ...(createdLedger
            ? [
                {
                  collection: 'rewardLedger',
                  docId: createdLedger.ledgerId,
                  data: createdLedger as unknown as Record<string, unknown>,
                },
              ]
            : []),
        ],
      });
    } catch (err) {
      if (!hasContextDurableOrUncertainWrites(operationContextStorage.getStore())) {
        card.status = prevStatus;
        card.scratchedAt = prevScratchedAt;
        if (createdLedger) {
          const idx = erp.rewardLedger.indexOf(createdLedger);
          if (idx >= 0) erp.rewardLedger.splice(idx, 1);
        }
      }
      throw err;
    }

    return { card, newlyScratched: true };
  });
}

export async function creditReferralIncomeForInvoice(
  erp: ErpStore,
  params: {
    referredCustomerId: string;
    invoiceRef: string;
    invoiceNo?: string;
    applicationNo?: string;
    cscOrderId?: string;
    paymentTxnId: string;
    serviceIds: string[];
    serviceName: string;
    invoiceNetAmount: number;
    actorUserId: string;
  }
): Promise<{ earning: ReferralEarningRecord | null; alreadyCredited: boolean; skippedReason?: string }> {
  return erp.runRewardAtomic(async () => {
    const idemKey = `REFERRAL-EARN:${params.invoiceRef}`;
    const existing = erp.referralEarnings.find((r) => r.idempotencyKey === idemKey);
    if (existing) {
      return { earning: existing, alreadyCredited: true };
    }

    const settings = erp.rewardCampaignSettings;
    if (!settings.referralEnabled) {
      return { earning: null, alreadyCredited: false, skippedReason: 'Referral feature disabled.' };
    }
    const sched = isCampaignWithinSchedule(settings);
    if (!sched.active) {
      return { earning: null, alreadyCredited: false, skippedReason: sched.reason };
    }
    if (params.invoiceNetAmount <= 0 || params.invoiceNetAmount < (settings.minInvoiceAmount || 0)) {
      return {
        earning: null,
        alreadyCredited: false,
        skippedReason: 'Invoice amount is zero or below minimum referral threshold.',
      };
    }
    if (params.serviceIds.length > 0 && !isServiceEligibleForRewards(settings, params.serviceIds)) {
      return { earning: null, alreadyCredited: false, skippedReason: 'Service not eligible for referral.' };
    }

    const referredCustomer = erp.customers.find(
      (c) => c.customerId === params.referredCustomerId && !c.deletedAt
    );
    if (!referredCustomer || !referredCustomer.referredByCustomerId) {
      return { earning: null, alreadyCredited: false, skippedReason: 'Customer has no permanent referrer.' };
    }
    if (referredCustomer.referredByCustomerId === referredCustomer.customerId) {
      return { earning: null, alreadyCredited: false, skippedReason: 'Self-referral blocked.' };
    }

    const referrer = erp.customers.find(
      (c) => c.customerId === referredCustomer.referredByCustomerId && !c.deletedAt
    );
    if (!referrer || referrer.status !== 'Active') {
      return { earning: null, alreadyCredited: false, skippedReason: 'Referrer customer is inactive or missing.' };
    }

    const rateValue = Math.max(0, Number(settings.referralRateValue || 0));
    if (rateValue <= 0) {
      return { earning: null, alreadyCredited: false, skippedReason: 'Referral rate is 0.' };
    }

    const invoiceNetPaisa = toPaiseInt(params.invoiceNetAmount);
    const earnedPaisa =
      settings.referralRateType === 'PERCENT'
        ? Math.round((invoiceNetPaisa * Math.min(100, rateValue)) / 100)
        : toPaiseInt(rateValue);
    const earnedAmount = fromPaiseInt(earnedPaisa);
    if (earnedPaisa <= 0) {
      return { earning: null, alreadyCredited: false, skippedReason: 'Computed referral amount is 0.' };
    }

    const nowIso = new Date().toISOString();
    const earningId = deterministicRewardDocId('REFE', idemKey);
    const referrerUid = resolveCustomerFirebaseUid(erp, referrer.customerId);
    const earning: ReferralEarningRecord = {
      earningId,
      referrerCustomerId: referrer.customerId,
      ...(referrerUid ? { referrerUid, customerUid: referrerUid } : {}),
      referredCustomerId: referredCustomer.customerId,
      referredCustomerName: referredCustomer.fullName,
      applicationNo: params.applicationNo,
      cscOrderId: params.cscOrderId,
      invoiceNo: params.invoiceNo,
      paymentTxnId: params.paymentTxnId,
      serviceId: params.serviceIds[0],
      serviceName: params.serviceName,
      invoiceNetAmount: fromPaiseInt(invoiceNetPaisa),
      invoiceNetAmountPaisa: invoiceNetPaisa,
      rateType: settings.referralRateType,
      rateValue,
      earnedAmount,
      earnedAmountPaisa: earnedPaisa,
      status: 'CREDITED',
      idempotencyKey: idemKey,
      createdAt: nowIso,
    };
    erp.referralEarnings.unshift(earning);

    const prevBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, referrer.customerId, 'REFERRAL'));
    const nextBalPaisa = prevBalPaisa + earnedPaisa;
    const ledRefIdem = `LED-REF-EARN:${params.invoiceRef}`;
    const ledgerId = deterministicRewardDocId('LED', ledRefIdem);
    const ledgerEntry: RewardLedgerEntry = {
      ledgerId,
      customerId: referrer.customerId,
      ...(referrerUid ? { customerUid: referrerUid } : {}),
      walletType: 'REFERRAL',
      entryType: 'EARN',
      amount: earnedAmount,
      amountPaisa: earnedPaisa,
      signedAmount: earnedAmount,
      signedAmountPaisa: earnedPaisa,
      balanceAfter: fromPaiseInt(nextBalPaisa),
      balanceAfterPaisa: nextBalPaisa,
      sourceRef: params.invoiceNo || params.invoiceRef,
      invoiceNo: params.invoiceNo,
      applicationNo: params.applicationNo,
      relatedCustomerId: referredCustomer.customerId,
      status: 'POSTED',
      reason: `Referral income earned from ${referredCustomer.fullName} (${referredCustomer.customerId}) for ${params.serviceName}`,
      actorUserId: params.actorUserId,
      idempotencyKey: ledRefIdem,
      createdAt: nowIso,
    };
    erp.rewardLedger.unshift(ledgerEntry);
    updateWalletGuardInMemory(erp, referrer.customerId, ledgerId, 'CREDIT_REFERRAL', nowIso);

    try {
      await commitDirectOpsAtomic({
        label: `rewardReferralEarnings/${earning.earningId}`,
        actorUserId: params.actorUserId,
        ops: [
          {
            collection: 'rewardReferralEarnings',
            docId: earning.earningId,
            data: earning as unknown as Record<string, unknown>,
          },
          {
            collection: 'rewardLedger',
            docId: ledgerEntry.ledgerId,
            data: ledgerEntry as unknown as Record<string, unknown>,
          },
        ],
      });
    } catch (err) {
      if (!hasContextDurableOrUncertainWrites(operationContextStorage.getStore())) {
        const eIdx = erp.referralEarnings.indexOf(earning);
        if (eIdx >= 0) erp.referralEarnings.splice(eIdx, 1);
        const lIdx = erp.rewardLedger.indexOf(ledgerEntry);
        if (lIdx >= 0) erp.rewardLedger.splice(lIdx, 1);
      }
      throw err;
    }

    return { earning, alreadyCredited: false };
  });
}

export async function reverseRewardsForInvoice(
  erp: ErpStore,
  params: {
    invoiceRef: string;
    reason: string;
    actorUserId: string;
  }
): Promise<{
  reversedRedemptions: number;
  reversedReferralEarnings: number;
  reversedCards: number;
  recoveryDueCount: number;
  recoveryDueAmount: number;
}> {
  return erp.runRewardAtomic(async () => {
    const nowIso = new Date().toISOString();
    let reversedRedemptions = 0;
    let reversedReferralEarnings = 0;
    let reversedCards = 0;
    let recoveryDueCount = 0;
    let recoveryDuePaisa = 0;

    const touchedCards: ScratchCardRecord[] = [];
    const touchedEarnings: ReferralEarningRecord[] = [];
    const createdLedgerEntries: RewardLedgerEntry[] = [];

    // 1. Reverse redeemed Scratch Card & Referral discounts back to the buyer's wallet
    const redeemEntries = erp.rewardLedger.filter(
      (e) =>
        e.entryType === 'REDEEM' &&
        (e.sourceRef === params.invoiceRef || e.applicationNo === params.invoiceRef || e.invoiceNo === params.invoiceRef) &&
        e.status !== 'REVERSED'
    );
    for (const entry of redeemEntries) {
      const idemKey = `REDEEM-REV:${entry.ledgerId}`;
      if (erp.rewardLedger.some((x) => x.idempotencyKey === idemKey)) continue;
      const revAmountPaisa = Math.abs(readPaisaField(entry.signedAmountPaisa, entry.signedAmount));
      const revAmount = fromPaiseInt(revAmountPaisa);
      if (revAmountPaisa <= 0) continue;
      const ownerUid = entry.customerUid || resolveCustomerFirebaseUid(erp, entry.customerId);

      let effectiveRevPaisa = revAmountPaisa;
      if (entry.walletType === 'SCRATCH') {
        const pushEx = (
          type: RewardExceptionType,
          severity: RewardExceptionRecord['severity'],
          message: string,
          extra: { cardId?: string; expectedValue?: number | string; actualValue?: number | string; delta?: number }
        ) => {
          const dedupeKey = [type, entry.customerId, extra.cardId || '', entry.ledgerId, params.invoiceRef, ''].join('|');
          const exceptionId = deterministicRewardDocId('REX', dedupeKey);
          const existingEx = erp.rewardExceptions.find((x) => x.exceptionId === exceptionId);
          if (existingEx) {
            existingEx.lastSeenAt = nowIso;
            existingEx.occurrenceCount = (existingEx.occurrenceCount || 1) + 1;
            existingEx.message = message;
            if (existingEx.status === 'RESOLVED') {
              existingEx.status = 'OPEN';
              existingEx.resolvedAt = null;
              existingEx.resolvedBy = null;
            }
            return;
          }
          erp.rewardExceptions.unshift({
            exceptionId,
            type,
            severity,
            status: 'OPEN',
            customerId: entry.customerId,
            cardId: extra.cardId,
            ledgerId: entry.ledgerId,
            invoiceRef: params.invoiceRef,
            expectedValue: extra.expectedValue,
            actualValue: extra.actualValue,
            delta: extra.delta,
            message,
            detectedAt: nowIso,
            lastSeenAt: nowIso,
            occurrenceCount: 1,
            resolvedBy: null,
            resolvedAt: null,
            resolutionNotes: null,
          });
          if (erp.rewardExceptions.length > 500) erp.rewardExceptions.length = 500;
        };

        if (Array.isArray(entry.cardAllocations) && entry.cardAllocations.length > 0) {
          // R1-4: Restore strictly the exact cards recorded on this REDEEM entry.
          let restoredPaisa = 0;
          const nowMs = Date.parse(nowIso) || Date.now();
          for (const alloc of entry.cardAllocations) {
            const allocPaisa = Math.max(0, readPaisaField(alloc.amountPaisa, alloc.amount));
            if (allocPaisa <= 0) continue;
            const card = erp.scratchCards.find(
              (c) => c.cardId === alloc.cardId && c.customerId === entry.customerId
            );
            if (!card) {
              pushEx(
                'REVERSAL_CARD_EXPIRED',
                'HIGH',
                `Cannot restore ₹${fromPaiseInt(allocPaisa)} from invoice ${params.invoiceRef}: original card ${alloc.cardId} not found.`,
                { cardId: alloc.cardId, expectedValue: fromPaiseInt(allocPaisa), actualValue: 0, delta: fromPaiseInt(allocPaisa) }
              );
              continue;
            }
            const expMs = Date.parse(card.expiresAt);
            const isExpired = card.status === 'EXPIRED' || (Number.isFinite(expMs) && expMs <= nowMs);
            if (isExpired || card.status === 'REVERSED') {
              // Never reactivate an expired/reversed card; flag exception for admin review.
              pushEx(
                'REVERSAL_CARD_EXPIRED',
                'HIGH',
                `Refund for ${params.invoiceRef} did not reactivate ${card.status === 'REVERSED' ? 'reversed' : 'expired'} card ${card.cardId} (₹${fromPaiseInt(allocPaisa)}). Manual admin review required.`,
                { cardId: card.cardId, expectedValue: fromPaiseInt(allocPaisa), actualValue: 0, delta: fromPaiseInt(allocPaisa) }
              );
              continue;
            }
            const cardRedPaisa = readPaisaField(card.redeemedAmountPaisa, card.redeemedAmount);
            const cardRemPaisa = readPaisaField(card.remainingAmountPaisa, card.remainingAmount);
            const restorePaisa = Math.min(allocPaisa, cardRedPaisa);
            if (restorePaisa < allocPaisa) {
              const shortPaisa = allocPaisa - restorePaisa;
              pushEx(
                'RECONCILIATION_ERROR',
                'HIGH',
                `Partial restore on card ${card.cardId} for ${params.invoiceRef}: allocated ₹${fromPaiseInt(allocPaisa)} but only ₹${fromPaiseInt(cardRedPaisa)} remained marked redeemed.`,
                { cardId: card.cardId, expectedValue: fromPaiseInt(allocPaisa), actualValue: fromPaiseInt(restorePaisa), delta: fromPaiseInt(shortPaisa) }
              );
            }
            if (restorePaisa <= 0) continue;
            const nextRedPaisa = Math.max(0, cardRedPaisa - restorePaisa);
            const nextRemPaisa = cardRemPaisa + restorePaisa;
            card.redeemedAmountPaisa = nextRedPaisa;
            card.redeemedAmount = fromPaiseInt(nextRedPaisa);
            card.remainingAmountPaisa = nextRemPaisa;
            card.remainingAmount = fromPaiseInt(nextRemPaisa);
            card.redemptionStatus = nextRedPaisa > 0 ? 'PARTIALLY_REDEEMED' : 'AVAILABLE';
            if (ownerUid && !card.customerUid) card.customerUid = ownerUid;
            touchedCards.push(card);
            restoredPaisa += restorePaisa;
          }
          effectiveRevPaisa = restoredPaisa;
        } else {
          // Legacy REDEEM entry without per-card allocations: run fallback and flag exception for review.
          let leftPaisa = revAmountPaisa;
          const candidateCards = erp.scratchCards
            .filter((c) => c.customerId === entry.customerId && c.outcome === 'WON' && readPaisaField(c.redeemedAmountPaisa, c.redeemedAmount) > 0 && c.status !== 'REVERSED')
            .sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt));
          for (const card of candidateCards) {
            if (leftPaisa <= 0) break;
            const cardRedPaisa = readPaisaField(card.redeemedAmountPaisa, card.redeemedAmount);
            const cardRemPaisa = readPaisaField(card.remainingAmountPaisa, card.remainingAmount);
            const restorePaisa = Math.min(leftPaisa, cardRedPaisa);
            const nextRedPaisa = Math.max(0, cardRedPaisa - restorePaisa);
            const nextRemPaisa = cardRemPaisa + restorePaisa;
            card.redeemedAmountPaisa = nextRedPaisa;
            card.redeemedAmount = fromPaiseInt(nextRedPaisa);
            card.remainingAmountPaisa = nextRemPaisa;
            card.remainingAmount = fromPaiseInt(nextRemPaisa);
            card.redemptionStatus =
              Date.parse(card.expiresAt) <= Date.parse(nowIso)
                ? 'EXPIRED'
                : nextRedPaisa > 0
                  ? 'PARTIALLY_REDEEMED'
                  : 'AVAILABLE';
            if (ownerUid && !card.customerUid) card.customerUid = ownerUid;
            touchedCards.push(card);
            leftPaisa -= restorePaisa;
          }
          pushEx(
            'LEGACY_REVERSAL_FALLBACK',
            'MEDIUM',
            `Legacy REDEEM entry ${entry.ledgerId} on ${params.invoiceRef} had no cardAllocations; used fallback restoration of ₹${revAmount}. Please review card balances.`,
            { expectedValue: revAmount, actualValue: fromPaiseInt(revAmountPaisa - leftPaisa), delta: fromPaiseInt(leftPaisa) }
          );
        }
      }

      if (effectiveRevPaisa <= 0) continue;
      const effectiveRevAmt = fromPaiseInt(effectiveRevPaisa);
      const currBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, entry.customerId, entry.walletType));
      const revLedgerId = deterministicRewardDocId('LED', idemKey);
      const revLedger: RewardLedgerEntry = {
        ledgerId: revLedgerId,
        customerId: entry.customerId,
        ...(ownerUid ? { customerUid: ownerUid } : {}),
        walletType: entry.walletType,
        entryType: 'REVERSAL',
        amount: effectiveRevAmt,
        amountPaisa: effectiveRevPaisa,
        signedAmount: effectiveRevAmt,
        signedAmountPaisa: effectiveRevPaisa,
        balanceAfter: fromPaiseInt(currBalPaisa + effectiveRevPaisa),
        balanceAfterPaisa: currBalPaisa + effectiveRevPaisa,
        sourceRef: params.invoiceRef,
        invoiceNo: entry.invoiceNo,
        applicationNo: entry.applicationNo,
        status: 'POSTED',
        reason: `Redemption reversed (${params.reason})`,
        actorUserId: params.actorUserId,
        idempotencyKey: idemKey,
        createdAt: nowIso,
      };
      erp.rewardLedger.unshift(revLedger);
      createdLedgerEntries.push(revLedger);
      updateWalletGuardInMemory(erp, entry.customerId, revLedgerId, 'REVERSE', nowIso);
      reversedRedemptions = round2(reversedRedemptions + effectiveRevAmt);
    }

    // 2. Reverse Referral Earning credited to the referrer
    const refEarnings = erp.referralEarnings.filter(
      (r) =>
        r.status === 'CREDITED' &&
        (r.applicationNo === params.invoiceRef ||
          r.cscOrderId === params.invoiceRef ||
          r.invoiceNo === params.invoiceRef ||
          r.idempotencyKey === `REFERRAL-EARN:${params.invoiceRef}`)
    );
    for (const earning of refEarnings) {
      const idemKey = `REFERRAL-REV:${earning.earningId}`;
      if (erp.rewardLedger.some((x) => x.idempotencyKey === idemKey)) continue;
      const referrerUid = earning.referrerUid || resolveCustomerFirebaseUid(erp, earning.referrerCustomerId);
      earning.status = 'REVERSED';
      if (referrerUid && !earning.referrerUid) {
        earning.referrerUid = referrerUid;
        earning.customerUid = referrerUid;
      }
      touchedEarnings.push(earning);
      const earnedPaisa = readPaisaField(earning.earnedAmountPaisa, earning.earnedAmount);
      const currBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, earning.referrerCustomerId, 'REFERRAL'));
      const debitPaisa = Math.min(currBalPaisa, earnedPaisa);
      const shortfallPaisa = Math.max(0, earnedPaisa - debitPaisa);
      const nextBalPaisa = Math.max(0, currBalPaisa - debitPaisa);

      if (debitPaisa > 0) {
        const debitAmt = fromPaiseInt(debitPaisa);
        const revLedgerId = deterministicRewardDocId('LED', idemKey);
        const revLedger: RewardLedgerEntry = {
          ledgerId: revLedgerId,
          customerId: earning.referrerCustomerId,
          ...(referrerUid ? { customerUid: referrerUid } : {}),
          walletType: 'REFERRAL',
          entryType: 'REVERSAL',
          amount: debitAmt,
          amountPaisa: debitPaisa,
          signedAmount: -debitAmt,
          signedAmountPaisa: -debitPaisa,
          balanceAfter: fromPaiseInt(nextBalPaisa),
          balanceAfterPaisa: nextBalPaisa,
          sourceRef: params.invoiceRef,
          invoiceNo: earning.invoiceNo,
          applicationNo: earning.applicationNo,
          relatedCustomerId: earning.referredCustomerId,
          status: 'REVERSED',
          reason: `Referral income reversed due to cancellation/refund (${params.reason})`,
          actorUserId: params.actorUserId,
          idempotencyKey: idemKey,
          createdAt: nowIso,
        };
        erp.rewardLedger.unshift(revLedger);
        createdLedgerEntries.push(revLedger);
        updateWalletGuardInMemory(erp, earning.referrerCustomerId, revLedgerId, 'REVERSE', nowIso);
        reversedReferralEarnings = round2(reversedReferralEarnings + debitAmt);
      }

      if (shortfallPaisa > 0) {
        const recIdemKey = `RECOVERY-DUE-REFERRAL:${earning.earningId}`;
        if (!erp.rewardLedger.some((x) => x.idempotencyKey === recIdemKey)) {
          const recAmt = fromPaiseInt(shortfallPaisa);
          const recLedgerId = deterministicRewardDocId('LED', recIdemKey);
          const recEntry: RewardLedgerEntry = {
            ledgerId: recLedgerId,
            customerId: earning.referrerCustomerId,
            ...(referrerUid ? { customerUid: referrerUid } : {}),
            walletType: 'REFERRAL',
            entryType: 'RECOVERY_DUE',
            amount: recAmt,
            amountPaisa: shortfallPaisa,
            signedAmount: 0,
            signedAmountPaisa: 0,
            balanceAfter: fromPaiseInt(nextBalPaisa),
            balanceAfterPaisa: nextBalPaisa,
            sourceRef: params.invoiceRef,
            invoiceNo: earning.invoiceNo,
            applicationNo: earning.applicationNo,
            relatedCustomerId: earning.referredCustomerId,
            status: 'PENDING',
            reason: `Recovery due for already-spent referral earning ${earning.earningId} on refunded invoice ${params.invoiceRef} (${params.reason}). Admin maker-checker approval required.`,
            actorUserId: params.actorUserId,
            idempotencyKey: recIdemKey,
            createdAt: nowIso,
          };
          erp.rewardLedger.unshift(recEntry);
          createdLedgerEntries.push(recEntry);
          recoveryDueCount += 1;
          recoveryDuePaisa += shortfallPaisa;

          const exDedupe = ['SPENT_PRIZE_RECOVERY_DUE', earning.referrerCustomerId, '', recLedgerId, params.invoiceRef, ''].join('|');
          const exId = deterministicRewardDocId('REX', exDedupe);
          if (!erp.rewardExceptions.some((x) => x.exceptionId === exId)) {
            erp.rewardExceptions.unshift({
              exceptionId: exId,
              type: 'SPENT_PRIZE_RECOVERY_DUE',
              severity: 'HIGH',
              status: 'OPEN',
              customerId: earning.referrerCustomerId,
              ledgerId: recLedgerId,
              invoiceRef: params.invoiceRef,
              expectedValue: recAmt,
              actualValue: 0,
              delta: recAmt,
              message: `Refunded invoice ${params.invoiceRef} had ₹${recAmt} referral income already spent. RECOVERY_DUE logged; recover only via maker-checker approval.`,
              detectedAt: nowIso,
              lastSeenAt: nowIso,
              occurrenceCount: 1,
              resolvedBy: null,
              resolvedAt: null,
              resolutionNotes: null,
            });
            if (erp.rewardExceptions.length > 500) erp.rewardExceptions.length = 500;
          }
        }
      }
    }

    // 3. Reverse scratch cards issued from this cancelled/refunded invoice (D1: never allow negative wallet)
    const issuedCards = erp.scratchCards.filter(
      (c) =>
        c.status !== 'REVERSED' &&
        (c.applicationNo === params.invoiceRef ||
          c.cscOrderId === params.invoiceRef ||
          c.invoiceNo === params.invoiceRef ||
          c.idempotencyKey === `SCRATCH-CARD:${params.invoiceRef}`)
    );
    for (const card of issuedCards) {
      const prevStatus = card.status;
      const unspentPaisa = Math.max(0, readPaisaField(card.remainingAmountPaisa, card.remainingAmount));
      const spentPaisa = Math.max(0, readPaisaField(card.redeemedAmountPaisa, card.redeemedAmount));
      const ownerUid = card.customerUid || resolveCustomerFirebaseUid(erp, card.customerId);
      if (ownerUid && !card.customerUid) card.customerUid = ownerUid;
      card.status = 'REVERSED';
      card.redemptionStatus = 'REVERSED';
      card.remainingAmount = 0;
      card.remainingAmountPaisa = 0;
      touchedCards.push(card);
      if (prevStatus === 'SCRATCHED' && card.outcome === 'WON') {
        const currBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, card.customerId, 'SCRATCH'));
        const safeDebitPaisa = Math.min(currBalPaisa, unspentPaisa);
        const shortfallPaisa = Math.max(0, unspentPaisa - safeDebitPaisa);
        const totalRecoveryPaisa = spentPaisa + shortfallPaisa;
        let nextBalPaisa = currBalPaisa;

        if (safeDebitPaisa > 0) {
          const idemKey = `SCRATCH-CARD-REV:${card.cardId}`;
          if (!erp.rewardLedger.some((x) => x.idempotencyKey === idemKey)) {
            nextBalPaisa = Math.max(0, currBalPaisa - safeDebitPaisa);
            const safeDebitAmt = fromPaiseInt(safeDebitPaisa);
            const revLedgerId = deterministicRewardDocId('LED', idemKey);
            const revLedger: RewardLedgerEntry = {
              ledgerId: revLedgerId,
              customerId: card.customerId,
              ...(ownerUid ? { customerUid: ownerUid } : {}),
              walletType: 'SCRATCH',
              entryType: 'REVERSAL',
              amount: safeDebitAmt,
              amountPaisa: safeDebitPaisa,
              signedAmount: -safeDebitAmt,
              signedAmountPaisa: -safeDebitPaisa,
              balanceAfter: fromPaiseInt(nextBalPaisa),
              balanceAfterPaisa: nextBalPaisa,
              sourceRef: params.invoiceRef,
              invoiceNo: card.invoiceNo,
              applicationNo: card.applicationNo,
              cardId: card.cardId,
              status: 'REVERSED',
              reason: `Scratch card ${card.cardId} unspent balance reversed due to cancellation/refund (${params.reason})`,
              actorUserId: params.actorUserId,
              idempotencyKey: idemKey,
              createdAt: nowIso,
            };
            erp.rewardLedger.unshift(revLedger);
            createdLedgerEntries.push(revLedger);
            updateWalletGuardInMemory(erp, card.customerId, revLedgerId, 'REVERSE', nowIso);
          }
        }

        if (totalRecoveryPaisa > 0) {
          const recIdemKey = `RECOVERY-DUE-SCRATCH:${card.cardId}`;
          if (!erp.rewardLedger.some((x) => x.idempotencyKey === recIdemKey)) {
            const recAmt = fromPaiseInt(totalRecoveryPaisa);
            const recLedgerId = deterministicRewardDocId('LED', recIdemKey);
            const recEntry: RewardLedgerEntry = {
              ledgerId: recLedgerId,
              customerId: card.customerId,
              ...(ownerUid ? { customerUid: ownerUid } : {}),
              walletType: 'SCRATCH',
              entryType: 'RECOVERY_DUE',
              amount: recAmt,
              amountPaisa: totalRecoveryPaisa,
              signedAmount: 0,
              signedAmountPaisa: 0,
              balanceAfter: fromPaiseInt(nextBalPaisa),
              balanceAfterPaisa: nextBalPaisa,
              sourceRef: params.invoiceRef,
              invoiceNo: card.invoiceNo,
              applicationNo: card.applicationNo,
              cardId: card.cardId,
              status: 'PENDING',
              reason: `Recovery due for already-spent scratch prize on card ${card.cardId} (${params.reason}). Admin maker-checker approval required.`,
              actorUserId: params.actorUserId,
              idempotencyKey: recIdemKey,
              createdAt: nowIso,
            };
            erp.rewardLedger.unshift(recEntry);
            createdLedgerEntries.push(recEntry);
            recoveryDueCount += 1;
            recoveryDuePaisa += totalRecoveryPaisa;

            const exDedupe = ['SPENT_PRIZE_RECOVERY_DUE', card.customerId, card.cardId, recLedgerId, params.invoiceRef, ''].join('|');
            const exId = deterministicRewardDocId('REX', exDedupe);
            if (!erp.rewardExceptions.some((x) => x.exceptionId === exId)) {
              erp.rewardExceptions.unshift({
                exceptionId: exId,
                type: 'SPENT_PRIZE_RECOVERY_DUE',
                severity: 'HIGH',
                status: 'OPEN',
                customerId: card.customerId,
                cardId: card.cardId,
                ledgerId: recLedgerId,
                invoiceRef: params.invoiceRef,
                expectedValue: recAmt,
                actualValue: 0,
                delta: recAmt,
                message: `Refunded invoice ${params.invoiceRef} had ₹${recAmt} scratch prize already spent (card ${card.cardId}). RECOVERY_DUE logged; recover only via maker-checker approval.`,
                detectedAt: nowIso,
                lastSeenAt: nowIso,
                occurrenceCount: 1,
                resolvedBy: null,
                resolvedAt: null,
                resolutionNotes: null,
              });
              if (erp.rewardExceptions.length > 500) erp.rewardExceptions.length = 500;
            }
          }
        }
      }
      reversedCards += 1;
    }

    const prevCardsMap = new Map(touchedCards.map((c) => [c, structuredClone(c)]));
    const prevEarningsMap = new Map(touchedEarnings.map((e) => [e, structuredClone(e)]));
    try {
      await commitDirectOpsAtomic({
        label: `rewards reversal ${params.invoiceRef}`,
        actorUserId: params.actorUserId,
        ops: [
          ...touchedCards.map((c) => ({
            collection: 'rewardScratchCards',
            docId: c.cardId,
            data: c as unknown as Record<string, unknown>,
          })),
          ...touchedEarnings.map((e) => ({
            collection: 'rewardReferralEarnings',
            docId: e.earningId,
            data: e as unknown as Record<string, unknown>,
          })),
          ...createdLedgerEntries.map((l) => ({
            collection: 'rewardLedger',
            docId: l.ledgerId,
            data: l as unknown as Record<string, unknown>,
          })),
        ],
      });
    } catch (err) {
      if (!hasContextDurableOrUncertainWrites(operationContextStorage.getStore())) {
        for (const [card, snap] of prevCardsMap.entries()) {
          Object.assign(card, snap);
        }
        for (const [earning, snap] of prevEarningsMap.entries()) {
          Object.assign(earning, snap);
        }
        for (const le of createdLedgerEntries) {
          const idx = erp.rewardLedger.indexOf(le);
          if (idx >= 0) erp.rewardLedger.splice(idx, 1);
        }
      }
      throw err;
    }

    return {
      reversedRedemptions,
      reversedReferralEarnings,
      reversedCards,
      recoveryDueCount,
      recoveryDueAmount: fromPaiseInt(recoveryDuePaisa),
    };
  });
}

export async function updateRewardCampaignSettings(
  erp: ErpStore,
  input: Partial<RewardCampaignSettings> & { reason?: string },
  actorUserId: string
): Promise<{
  settings: RewardCampaignSettings;
  auditRecord: CampaignRateAuditRecord;
  lifetimeAdjustmentSummary?: {
    affectedEarnings: number;
    affectedReferrers: number;
    totalAdjustmentDelta: number;
  };
}> {
  return erp.runRewardAtomic(async () => {
    const prev = erp.rewardCampaignSettings;
    const nowIso = new Date().toISOString();

    const dailyPoolPaisa =
      input.dailyPoolAmount !== undefined
        ? toPaiseInt(input.dailyPoolAmount)
        : readPaisaField(prev.dailyPoolAmountPaisa, prev.dailyPoolAmount);
    const dailyPoolAmount = fromPaiseInt(dailyPoolPaisa);
    if (!Number.isFinite(dailyPoolAmount) || dailyPoolPaisa < 0) {
      throw new Error('Daily reward pool budget cannot be negative.');
    }

    const prizeTiers: ScratchPrizeTier[] = Array.isArray(input.prizeTiers)
      ? input.prizeTiers.map((t, idx) => {
          const tPaisa = Math.max(0, toPaiseInt(t.amount || 0));
          return {
            id: sanitizeText(String(t.id || `TIER-${idx + 1}`)),
            label: sanitizeText(String(t.label || `₹${fromPaiseInt(tPaisa)} Prize`)),
            amount: fromPaiseInt(tPaisa),
            amountPaisa: tPaisa,
            count: Math.max(0, Math.floor(Number(t.count || 0))),
            ...(t.probabilityPercent !== undefined && t.probabilityPercent !== null
              ? { probabilityPercent: Number(t.probabilityPercent) }
              : {}),
          };
        })
      : prev.prizeTiers;

    // Validate exact 100% probability (10,000 bps) whenever probability weights are configured.
    const hasProbabilities =
      prizeTiers.some((t) => t.probabilityPercent !== undefined && t.probabilityPercent !== null) ||
      (input.consolationProbabilityPercent !== undefined && input.consolationProbabilityPercent !== null);
    if (hasProbabilities) {
      const consolationPct =
        input.consolationProbabilityPercent !== undefined
          ? input.consolationProbabilityPercent
          : prev.consolationProbabilityPercent ?? 0;
      const probCheck = validateProbabilityTotalBps(
        prizeTiers.map((t) => t.probabilityPercent),
        consolationPct
      );
      if (!probCheck.valid) {
        throw new Error(
          `Prize tier probabilities (including consolation) must total exactly 100% (got ${Number.isFinite(probCheck.totalPercent) ? `${probCheck.totalPercent}%` : 'invalid'}).`
        );
      }
    }

    const scheduledWinnerSumPaisa = prizeTiers.reduce(
      (sum, tier) => sum + readPaisaField(tier.amountPaisa, tier.amount) * tier.count,
      0
    );
    const scheduledWinnerSum = fromPaiseInt(scheduledWinnerSumPaisa);
    if (scheduledWinnerSumPaisa > dailyPoolPaisa) {
      throw new Error(
        `Configured prize tier allocation (₹${scheduledWinnerSum}) exceeds daily campaign budget (₹${dailyPoolAmount}).`
      );
    }

    const maxRedemptionPercent =
      input.maxRedemptionPercent === null
        ? null
        : input.maxRedemptionPercent !== undefined
          ? Number(input.maxRedemptionPercent)
          : prev.maxRedemptionPercent ?? null;
    if (
      maxRedemptionPercent !== null &&
      (!Number.isFinite(maxRedemptionPercent) || maxRedemptionPercent < 0 || maxRedemptionPercent > 100)
    ) {
      throw new Error('Maximum redemption percentage must be between 0 and 100.');
    }

    const scratchExpiryDays =
      input.scratchExpiryDays !== undefined
        ? Math.max(1, Math.min(3650, Math.round(Number(input.scratchExpiryDays))))
        : prev.scratchExpiryDays;

    const referralRateType: ReferralRateType =
      input.referralRateType === 'PERCENT' || input.referralRateType === 'FIXED'
        ? input.referralRateType
        : prev.referralRateType;
    const referralRateValue =
      input.referralRateValue !== undefined
        ? round2(Math.max(0, Number(input.referralRateValue)))
        : prev.referralRateValue;
    if (referralRateType === 'PERCENT' && referralRateValue > 100) {
      throw new Error('Percentage referral rate cannot exceed 100%.');
    }

    const referralRatePolicy: ReferralRatePolicy =
      input.referralRatePolicy === 'LIFETIME_RECALCULATION' || input.referralRatePolicy === 'FUTURE_ONLY'
        ? input.referralRatePolicy
        : prev.referralRatePolicy;

    const referralRateEffectiveDate =
      typeof input.referralRateEffectiveDate === 'string' && input.referralRateEffectiveDate.trim()
        ? sanitizeText(input.referralRateEffectiveDate.trim()).slice(0, 10)
        : getTodayIstDateStr();

    const maxDiscountPerInvoicePaisa =
      input.maxDiscountPerInvoice === null
        ? null
        : input.maxDiscountPerInvoice !== undefined
          ? Math.max(0, toPaiseInt(input.maxDiscountPerInvoice))
          : prev.maxDiscountPerInvoice !== null && prev.maxDiscountPerInvoice !== undefined
            ? readPaisaField(prev.maxDiscountPerInvoicePaisa, prev.maxDiscountPerInvoice)
            : null;
    const maxDiscountPerInvoice =
      maxDiscountPerInvoicePaisa === null ? null : fromPaiseInt(maxDiscountPerInvoicePaisa);

    const minInvoiceAmountPaisa =
      input.minInvoiceAmount !== undefined
        ? Math.max(0, toPaiseInt(input.minInvoiceAmount))
        : readPaisaField(prev.minInvoiceAmountPaisa, prev.minInvoiceAmount);

    const manualAdjustApprovalThreshold =
      input.manualAdjustApprovalThreshold !== undefined
        ? round2(Math.max(0, Number(input.manualAdjustApprovalThreshold)))
        : prev.manualAdjustApprovalThreshold ?? 100;

    const updated: RewardCampaignSettings = {
      ...prev,
      ...input,
      dailyPoolAmount,
      dailyPoolAmountPaisa: dailyPoolPaisa,
      prizeTiers,
      consolationPoolSlots:
        input.consolationPoolSlots !== undefined
          ? Math.max(0, Math.round(Number(input.consolationPoolSlots)))
          : prev.consolationPoolSlots,
      consolationMessage:
        input.consolationMessage !== undefined
          ? sanitizeText(String(input.consolationMessage))
          : prev.consolationMessage,
      scratchExpiryDays,
      minInvoiceAmount: fromPaiseInt(minInvoiceAmountPaisa),
      minInvoiceAmountPaisa,
      maxDiscountPerInvoice,
      maxDiscountPerInvoicePaisa,
      maxRedemptionPercent,
      referralRateType,
      referralRateValue,
      ...(referralRateType === 'FIXED' ? { referralFixedValuePaisa: toPaiseInt(referralRateValue) } : {}),
      referralRateEffectiveDate,
      referralRatePolicy,
      manualAdjustApprovalThreshold,
      requireApprovalBelowThreshold:
        input.requireApprovalBelowThreshold !== undefined
          ? Boolean(input.requireApprovalBelowThreshold)
          : prev.requireApprovalBelowThreshold ?? false,
      allowManagerSubmitAdjustment:
        input.allowManagerSubmitAdjustment !== undefined
          ? Boolean(input.allowManagerSubmitAdjustment)
          : prev.allowManagerSubmitAdjustment ?? false,
      updatedAt: nowIso,
      updatedBy: actorUserId,
    };

    const rateChanged =
      prev.referralRateType !== updated.referralRateType ||
      round2(prev.referralRateValue) !== round2(updated.referralRateValue);
    const reason = sanitizeText(
      String(input.reason || (rateChanged ? 'Referral rate configuration updated' : 'Campaign settings updated'))
    );

    const auditId = `AUD-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    let lifetimeAdjustmentSummary:
      | { affectedEarnings: number; affectedReferrers: number; totalAdjustmentDelta: number }
      | undefined;

    const touchedEarnings: Array<{
      earning: ReferralEarningRecord;
      prevAmt: number;
      prevType: ReferralRateType;
      prevVal: number;
    }> = [];
    const createdAdjLedger: RewardLedgerEntry[] = [];

    if (rateChanged && referralRatePolicy === 'LIFETIME_RECALCULATION') {
      let affectedEarnings = 0;
      let totalAdjustmentDelta = 0;
      const affectedReferrers = new Set<string>();

      for (const earning of erp.referralEarnings) {
        if (earning.status !== 'CREDITED') continue;
        if (earning.applicationNo) {
          const appObj = erp.applications.find((a) => a.applicationNo === earning.applicationNo);
          if (appObj && (appObj.status === 'Cancelled' || appObj.status === 'Rejected')) {
            continue;
          }
        }
        const invoiceNetPaisa = readPaisaField(earning.invoiceNetAmountPaisa, earning.invoiceNetAmount);
        const newAmtPaisa =
          updated.referralRateType === 'PERCENT'
            ? Math.round((invoiceNetPaisa * Math.min(100, updated.referralRateValue)) / 100)
            : toPaiseInt(updated.referralRateValue);
        const prevEarnedPaisa = readPaisaField(earning.earnedAmountPaisa, earning.earnedAmount);
        const deltaPaisa = newAmtPaisa - prevEarnedPaisa;
        if (deltaPaisa === 0) continue;
        const newAmt = fromPaiseInt(newAmtPaisa);
        const delta = fromPaiseInt(deltaPaisa);

        const referrerUid = earning.referrerUid || resolveCustomerFirebaseUid(erp, earning.referrerCustomerId);
        if (referrerUid && !earning.referrerUid) {
          earning.referrerUid = referrerUid;
          earning.customerUid = referrerUid;
        }
        // Preserve original snapshot before first lifetime recalculation.
        if (earning.originalEarnedAmount === undefined) {
          earning.originalEarnedAmount = earning.earnedAmount;
          earning.originalRateType = earning.rateType;
          earning.originalRateValue = earning.rateValue;
        }
        touchedEarnings.push({
          earning,
          prevAmt: earning.earnedAmount,
          prevType: earning.rateType,
          prevVal: earning.rateValue,
        });

        const currBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, earning.referrerCustomerId, 'REFERRAL'));
        const nextBalPaisa = Math.max(0, currBalPaisa + deltaPaisa);
        const adjIdem = `LIFETIME-ADJ:${auditId}:${earning.earningId}`;
        const adjLedgerId = deterministicRewardDocId('LED', adjIdem);
        const adjEntry: RewardLedgerEntry = {
          ledgerId: adjLedgerId,
          customerId: earning.referrerCustomerId,
          ...(referrerUid ? { customerUid: referrerUid } : {}),
          walletType: 'REFERRAL',
          entryType: 'ADJUSTMENT',
          amount: fromPaiseInt(Math.abs(deltaPaisa)),
          amountPaisa: Math.abs(deltaPaisa),
          signedAmount: delta,
          signedAmountPaisa: deltaPaisa,
          balanceAfter: fromPaiseInt(nextBalPaisa),
          balanceAfterPaisa: nextBalPaisa,
          sourceRef: earning.invoiceNo || earning.applicationNo || earning.earningId,
          invoiceNo: earning.invoiceNo,
          applicationNo: earning.applicationNo,
          relatedCustomerId: earning.referredCustomerId,
          status: 'POSTED',
          reason: `Lifetime referral recalculation (${prev.referralRateType} ${prev.referralRateValue} -> ${updated.referralRateType} ${updated.referralRateValue}): ${reason}`,
          actorUserId,
          idempotencyKey: adjIdem,
          createdAt: nowIso,
        };
        erp.rewardLedger.unshift(adjEntry);
        createdAdjLedger.push(adjEntry);
        earning.earnedAmount = newAmt;
        earning.earnedAmountPaisa = newAmtPaisa;
        earning.rateType = updated.referralRateType;
        earning.rateValue = updated.referralRateValue;
        affectedEarnings += 1;
        totalAdjustmentDelta = round2(totalAdjustmentDelta + delta);
        affectedReferrers.add(earning.referrerCustomerId);
      }

      lifetimeAdjustmentSummary = {
        affectedEarnings,
        affectedReferrers: affectedReferrers.size,
        totalAdjustmentDelta,
      };
    }

    erp.rewardCampaignSettings = updated;

    const auditRecord: CampaignRateAuditRecord = {
      auditId,
      changeType: rateChanged ? 'REFERRAL_RATE' : 'CAMPAIGN_SETTINGS',
      previousRate: `${prev.referralRateType} ${prev.referralRateValue}`,
      newRate: `${updated.referralRateType} ${updated.referralRateValue}`,
      effectiveDate: updated.referralRateEffectiveDate,
      policy: updated.referralRatePolicy,
      adjustmentTotal: lifetimeAdjustmentSummary?.totalAdjustmentDelta ?? 0,
      affectedCustomersCount: lifetimeAdjustmentSummary?.affectedReferrers ?? 0,
      reason,
      actorUserId,
      createdAt: nowIso,
    };
    erp.campaignAuditLogs.unshift(auditRecord);

    try {
      await commitDirectOpsAtomic({
        label: 'rewardSettings/default',
        actorUserId,
        ops: [
          {
            collection: 'rewardSettings',
            docId: updated.settingId || 'default',
            data: updated as unknown as Record<string, unknown>,
          },
          {
            collection: 'rewardAuditLogs',
            docId: auditRecord.auditId,
            data: auditRecord as unknown as Record<string, unknown>,
          },
          ...touchedEarnings.map((t) => ({
            collection: 'rewardReferralEarnings',
            docId: t.earning.earningId,
            data: t.earning as unknown as Record<string, unknown>,
          })),
          ...createdAdjLedger.map((l) => ({
            collection: 'rewardLedger',
            docId: l.ledgerId,
            data: l as unknown as Record<string, unknown>,
          })),
        ],
      });
    } catch (err) {
      if (!hasContextDurableOrUncertainWrites(operationContextStorage.getStore())) {
        erp.rewardCampaignSettings = prev;
        const aIdx = erp.campaignAuditLogs.indexOf(auditRecord);
        if (aIdx >= 0) erp.campaignAuditLogs.splice(aIdx, 1);
        for (const t of touchedEarnings) {
          t.earning.earnedAmount = t.prevAmt;
          t.earning.rateType = t.prevType;
          t.earning.rateValue = t.prevVal;
        }
        for (const l of createdAdjLedger) {
          const lIdx = erp.rewardLedger.indexOf(l);
          if (lIdx >= 0) erp.rewardLedger.splice(lIdx, 1);
        }
      }
      throw err;
    }

    return {
      settings: updated,
      auditRecord,
      lifetimeAdjustmentSummary,
    };
  });
}

export async function manualAdjustCustomerWalletWithMeta(
  erp: ErpStore,
  params: {
    customerId: string;
    walletType: RewardWalletType;
    direction: 'CREDIT' | 'DEBIT';
    amount: number;
    reason: string;
    actorUserId: string;
    approvedBy?: string | null;
    idempotencyKey: string;
  }
): Promise<{ entry: RewardLedgerEntry; replayed: boolean }> {
  return erp.runRewardAtomic(async () => {
    const cleanIdemKey = String(params.idempotencyKey || '').trim();
    if (cleanIdemKey.length < 3) {
      throw new Error('idempotencyKey (minimum 3 characters) is required for manual wallet adjustments.');
    }
    const ledgerIdemKey = `MANUAL-ADJ:${cleanIdemKey}`;
    const ledgerId = deterministicRewardDocId('LED', ledgerIdemKey);
    const amountPaisa = toPaiseInt(Number(params.amount));
    const amount = fromPaiseInt(amountPaisa);
    if (!Number.isFinite(amount) || amountPaisa <= 0) {
      throw new Error('Adjustment amount must be greater than zero.');
    }
    const signedAmountPaisa = params.direction === 'CREDIT' ? amountPaisa : -amountPaisa;
    const signedAmount = fromPaiseInt(signedAmountPaisa);

    const existing = erp.rewardLedger.find(
      (e) => e.ledgerId === ledgerId || e.idempotencyKey === ledgerIdemKey
    );
    if (existing) {
      const existingSignedPaisa = readPaisaField(existing.signedAmountPaisa, existing.signedAmount);
      if (
        existing.customerId !== params.customerId ||
        existing.walletType !== params.walletType ||
        existingSignedPaisa !== signedAmountPaisa
      ) {
        throw new Error(
          'Idempotency key was already used with a different customer, wallet type, or adjustment amount.'
        );
      }
      return { entry: existing, replayed: true };
    }

    const customer = erp.customers.find((c) => c.customerId === params.customerId && !c.deletedAt);
    if (!customer) throw new Error('Customer not found.');
    const ownerUid = resolveCustomerFirebaseUid(erp, customer.customerId);
    const reason = sanitizeText(String(params.reason || ''));
    if (reason.length < 3) {
      throw new Error('Mandatory audit reason (minimum 3 characters) is required for wallet adjustments.');
    }

    const nowIso = new Date().toISOString();

    let createdCard: ScratchCardRecord | null = null;
    const touchedCards: Array<{
      card: ScratchCardRecord;
      prevRem: number;
      prevRemPaisa?: number;
      prevRed: number;
      prevRedPaisa?: number;
      prevSt: ScratchCardRecord['redemptionStatus'];
    }> = [];

    if (params.walletType === 'SCRATCH') {
      const currScratchPaisa = toPaiseInt(
        getCustomerAvailableScratchBalance(erp, customer.customerId, nowIso)
      );
      if (params.direction === 'DEBIT' && amountPaisa > currScratchPaisa) {
        throw new Error(
          `Cannot debit ₹${amount}: available scratch balance is ₹${fromPaiseInt(currScratchPaisa)}.`
        );
      }
      if (params.direction === 'CREDIT') {
        const expAt = addDaysToIsoTimestamp(nowIso, erp.rewardCampaignSettings.scratchExpiryDays || 30);
        const cardIdem = `SC-ADJ:${cleanIdemKey}`;
        createdCard = {
          cardId: deterministicRewardDocId('SC-ADJ', cardIdem),
          customerId: customer.customerId,
          ...(ownerUid ? { customerUid: ownerUid } : {}),
          customerName: customer.fullName,
          serviceName: 'Admin Reward Adjustment',
          campaignDate: getTodayIstDateStr(),
          status: 'SCRATCHED',
          outcome: 'WON',
          prizeAmount: amount,
          prizeAmountPaisa: amountPaisa,
          remainingAmount: amount,
          remainingAmountPaisa: amountPaisa,
          redeemedAmount: 0,
          redeemedAmountPaisa: 0,
          redemptionStatus: 'AVAILABLE',
          message: `Admin adjustment credit: ${reason}`,
          issuedAt: nowIso,
          scratchedAt: nowIso,
          expiresAt: expAt,
          idempotencyKey: cardIdem,
        };
        erp.scratchCards.unshift(createdCard);
      } else {
        let leftPaisa = amountPaisa;
        const activeCards = erp.scratchCards
          .filter(
            (c) =>
              c.customerId === customer.customerId &&
              c.status === 'SCRATCHED' &&
              c.outcome === 'WON' &&
              readPaisaField(c.remainingAmountPaisa, c.remainingAmount) > 0 &&
              Date.parse(c.expiresAt) > Date.parse(nowIso)
          )
          .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
        for (const card of activeCards) {
          if (leftPaisa <= 0) break;
          const cardRemPaisa = readPaisaField(card.remainingAmountPaisa, card.remainingAmount);
          const cardRedPaisa = readPaisaField(card.redeemedAmountPaisa, card.redeemedAmount);
          const takePaisa = Math.min(leftPaisa, cardRemPaisa);
          touchedCards.push({
            card,
            prevRem: card.remainingAmount,
            prevRemPaisa: card.remainingAmountPaisa,
            prevRed: card.redeemedAmount,
            prevRedPaisa: card.redeemedAmountPaisa,
            prevSt: card.redemptionStatus,
          });
          if (ownerUid && !card.customerUid) card.customerUid = ownerUid;
          const nextRemPaisa = cardRemPaisa - takePaisa;
          const nextRedPaisa = cardRedPaisa + takePaisa;
          card.remainingAmountPaisa = nextRemPaisa;
          card.remainingAmount = fromPaiseInt(nextRemPaisa);
          card.redeemedAmountPaisa = nextRedPaisa;
          card.redeemedAmount = fromPaiseInt(nextRedPaisa);
          card.redemptionStatus = nextRemPaisa <= 0 ? 'REDEEMED' : 'PARTIALLY_REDEEMED';
          leftPaisa -= takePaisa;
        }
      }
    } else {
      const currRefPaisa = toPaiseInt(
        getCustomerAvailableReferralBalance(erp, customer.customerId)
      );
      if (params.direction === 'DEBIT' && amountPaisa > currRefPaisa) {
        throw new Error(
          `Cannot debit ₹${amount}: available referral balance is ₹${fromPaiseInt(currRefPaisa)}.`
        );
      }
    }

    const currBalPaisa = toPaiseInt(getWalletBalanceFromLedger(erp, customer.customerId, params.walletType));
    const nextBalPaisa = Math.max(0, currBalPaisa + signedAmountPaisa);
    const entry: RewardLedgerEntry = {
      ledgerId,
      customerId: customer.customerId,
      ...(ownerUid ? { customerUid: ownerUid } : {}),
      walletType: params.walletType,
      entryType: 'ADJUSTMENT',
      amount,
      amountPaisa,
      signedAmount,
      signedAmountPaisa,
      balanceAfter: fromPaiseInt(nextBalPaisa),
      balanceAfterPaisa: nextBalPaisa,
      status: 'POSTED',
      reason: `Admin ${params.direction}: ${reason}`,
      actorUserId: params.actorUserId,
      ...(params.approvedBy ? { approvedBy: params.approvedBy } : {}),
      idempotencyKey: ledgerIdemKey,
      createdAt: nowIso,
    };
    erp.rewardLedger.unshift(entry);
    updateWalletGuardInMemory(erp, customer.customerId, ledgerId, 'ADJUST', nowIso);

    const auditLog: CampaignRateAuditRecord = {
      auditId: deterministicRewardDocId('AUD', `AUD-ADJ:${cleanIdemKey}`),
      changeType: 'WALLET_ADJUSTMENT',
      targetCustomerId: customer.customerId,
      walletType: params.walletType,
      adjustmentTotal: signedAmount,
      adjustmentTotalPaisa: signedAmountPaisa,
      reason,
      actorUserId: params.actorUserId,
      ...(params.approvedBy ? { approvedBy: params.approvedBy } : {}),
      createdAt: nowIso,
    };
    erp.campaignAuditLogs.unshift(auditLog);

    try {
      await commitDirectOpsAtomic({
        label: `manualRewardAdjust/${entry.ledgerId}`,
        actorUserId: params.actorUserId,
        ops: [
          ...(createdCard
            ? [
                {
                  collection: 'rewardScratchCards',
                  docId: createdCard.cardId,
                  data: createdCard as unknown as Record<string, unknown>,
                },
              ]
            : []),
          ...touchedCards.map((t) => ({
            collection: 'rewardScratchCards',
            docId: t.card.cardId,
            data: t.card as unknown as Record<string, unknown>,
          })),
          {
            collection: 'rewardLedger',
            docId: entry.ledgerId,
            data: entry as unknown as Record<string, unknown>,
          },
          {
            collection: 'rewardAuditLogs',
            docId: auditLog.auditId,
            data: auditLog as unknown as Record<string, unknown>,
          },
        ],
      });
    } catch (err) {
      if (!hasContextDurableOrUncertainWrites(operationContextStorage.getStore())) {
        if (createdCard) {
          const cIdx = erp.scratchCards.indexOf(createdCard);
          if (cIdx >= 0) erp.scratchCards.splice(cIdx, 1);
        }
        for (const t of touchedCards) {
          t.card.remainingAmount = t.prevRem;
          t.card.remainingAmountPaisa = t.prevRemPaisa;
          t.card.redeemedAmount = t.prevRed;
          t.card.redeemedAmountPaisa = t.prevRedPaisa;
          t.card.redemptionStatus = t.prevSt;
        }
        const lIdx = erp.rewardLedger.indexOf(entry);
        if (lIdx >= 0) erp.rewardLedger.splice(lIdx, 1);
        const aIdx = erp.campaignAuditLogs.indexOf(auditLog);
        if (aIdx >= 0) erp.campaignAuditLogs.splice(aIdx, 1);
      }
      throw err;
    }

    return { entry, replayed: false };
  });
}

export async function manualAdjustCustomerWallet(
  erp: ErpStore,
  params: {
    customerId: string;
    walletType: RewardWalletType;
    direction: 'CREDIT' | 'DEBIT';
    amount: number;
    reason: string;
    actorUserId: string;
    idempotencyKey?: string;
    approvedBy?: string | null;
  }
): Promise<RewardLedgerEntry> {
  const res = await manualAdjustCustomerWalletWithMeta(erp, {
    ...params,
    idempotencyKey:
      params.idempotencyKey ||
      `LEGACY-${params.customerId}-${params.walletType}-${params.direction}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
  });
  return res.entry;
}

export function resolveApplicationPaymentAndRewardsHooks(params: {
  erp: ErpStore;
  application: ErpApplication;
  actorUserId: string;
  paymentTxnId: string;
  invoiceNo?: string;
}): Promise<void> {
  const { erp, application, actorUserId, paymentTxnId, invoiceNo } = params;
  return (async () => {
    if (application.status === 'Cancelled' || application.status === 'Rejected') return;

    const confirmedPaid = round2(
      erp.payments
        .filter((p) => p.applicationNo === application.applicationNo && p.verificationStatus === 'Confirmed')
        .reduce((s, p) => s + p.amount, 0)
    );
    const gross = round2(
      application.grossBillAmount ??
        application.subtotalAmount ??
        application.serviceSnapshot.customerChargeSnapshot
    );
    const totalDisc = round2(Math.min(gross, Number(application.discountAmount ?? 0)));
    const finalPayable = round2(Math.max(0, gross - totalDisc));

    const isPaidEnough = confirmedPaid > 0 && confirmedPaid >= finalPayable;
    if (!isPaidEnough && !(finalPayable === 0 && totalDisc > 0 && application.status !== 'Draft')) {
      return;
    }

    const scratchDisc = round2(Math.max(0, Number(application.scratchDiscountAmount ?? 0)));
    const referralDisc = round2(Math.max(0, Number(application.referralDiscountAmount ?? 0)));

    const resolvedInv =
      invoiceNo ||
      erp.payments.find((p) => p.applicationNo === application.applicationNo && p.invoiceNo)?.invoiceNo ||
      application.applicationNo;

    if ((scratchDisc > 0 || referralDisc > 0) && !application.rewardsRedeemedApplied) {
      await redeemRewardsForInvoice(erp, {
        customerId: application.customerId,
        invoiceRef: application.applicationNo,
        invoiceNo: resolvedInv,
        applicationNo: application.applicationNo,
        scratchDiscountAmount: scratchDisc,
        referralDiscountAmount: referralDisc,
        actorUserId,
      });
      application.rewardsRedeemedApplied = true;
    }

    const serviceIds = (application.serviceSnapshot.serviceItems || []).map((i) => i.serviceId);
    if (serviceIds.length === 0 && application.serviceId) serviceIds.push(application.serviceId);

    await issueScratchCardForInvoice(erp, {
      customerId: application.customerId,
      invoiceRef: application.applicationNo,
      invoiceNo: resolvedInv,
      applicationNo: application.applicationNo,
      sourceTxnId: paymentTxnId,
      serviceIds,
      serviceName: application.serviceSnapshot.name,
      invoiceNetAmount: finalPayable,
      actorUserId,
    });

    await creditReferralIncomeForInvoice(erp, {
      referredCustomerId: application.customerId,
      invoiceRef: application.applicationNo,
      invoiceNo: resolvedInv,
      applicationNo: application.applicationNo,
      paymentTxnId,
      serviceIds,
      serviceName: application.serviceSnapshot.name,
      invoiceNetAmount: finalPayable,
      actorUserId,
    });
  })();
}

export function resolveLinkedErpCustomerForActor(
  erp: ErpStore,
  actor: { userId: string; mobile?: string; role: string; customerId?: string }
): ErpCustomer | undefined {
  const explicitCustomerId = String(actor.customerId || '').trim();
  if (explicitCustomerId) {
    return erp.customers.find(
      (c) => !c.deletedAt && !c.isArchived && c.customerId === explicitCustomerId
    );
  }
  const normActorMob = String(actor.mobile || '').replace(/\D/g, '').slice(-10);
  return erp.customers.find((c) => {
    if (c.deletedAt || c.isArchived) return false;
    if (c.portalUid && c.portalUid === actor.userId) return true;
    if (c.customerId === actor.userId) return true;
    if (normActorMob && String(c.mobile || '').replace(/\D/g, '').slice(-10) === normActorMob) {
      return true;
    }
    return false;
  });
}

export function filterFeedbacksForActor(
  erp: ErpStore,
  actor: { userId: string; mobile?: string; role: string },
  query: {
    dateFrom?: string;
    dateTo?: string;
    serviceName?: string;
    minRating?: number;
    maxRating?: number;
    status?: string;
    q?: string;
  } = {}
): {
  feedbacks: ErpFeedbackRecord[];
  analytics: {
    totalCount: number;
    averageRating: number;
    reviewedCount: number;
    pendingCount: number;
    ratingDistribution: Record<number, number>;
  };
} {
  let list = [...erp.feedbacks];

  if (actor.role === 'CUSTOMER') {
    const linked = resolveLinkedErpCustomerForActor(erp, actor);
    const normMob = String(actor.mobile || '').replace(/\D/g, '').slice(-10);
    list = list.filter((f) => {
      if (linked && f.customerId && f.customerId === linked.customerId) return true;
      if (f.submittedBy && f.submittedBy === actor.userId) return true;
      if (normMob && String(f.mobile || '').replace(/\D/g, '').slice(-10) === normMob) return true;
      return false;
    });
  }

  if (query.dateFrom) {
    list = list.filter((f) => (f.createdAt || '').slice(0, 10) >= query.dateFrom!);
  }
  if (query.dateTo) {
    list = list.filter((f) => (f.createdAt || '').slice(0, 10) <= query.dateTo!);
  }
  if (query.serviceName && query.serviceName !== 'ALL') {
    const svcNeedle = query.serviceName.toLowerCase();
    list = list.filter(
      (f) =>
        f.serviceName.toLowerCase().includes(svcNeedle) ||
        (f.serviceId && f.serviceId === query.serviceName)
    );
  }
  if (query.minRating !== undefined && Number.isFinite(query.minRating)) {
    list = list.filter((f) => f.rating >= query.minRating!);
  }
  if (query.maxRating !== undefined && Number.isFinite(query.maxRating)) {
    list = list.filter((f) => f.rating <= query.maxRating!);
  }
  if (query.status && query.status !== 'ALL') {
    const normalizeFilterStatus = (f: ErpFeedbackRecord): 'Submitted' | 'Reviewed' | 'Archived' => {
      const raw = String(f.status || (f.reviewed ? 'Reviewed' : 'Submitted'));
      if (raw === 'Hidden' || raw === 'Archived') return 'Archived';
      if (raw === 'Reviewed' || f.reviewed) return 'Reviewed';
      return 'Submitted';
    };
    const requestedStatus = query.status === 'Hidden' ? 'Archived' : query.status;
    if (requestedStatus === 'Reviewed') {
      list = list.filter((f) => normalizeFilterStatus(f) === 'Reviewed');
    } else if (requestedStatus === 'Pending') {
      list = list.filter((f) => {
        const s = normalizeFilterStatus(f);
        return !f.reviewed && s !== 'Archived';
      });
    } else {
      list = list.filter((f) => normalizeFilterStatus(f) === requestedStatus);
    }
  }
  if (query.q && query.q.trim()) {
    const needle = query.q.trim().toLowerCase();
    list = list.filter(
      (f) =>
        f.feedbackNo.toLowerCase().includes(needle) ||
        f.customerName.toLowerCase().includes(needle) ||
        f.serviceName.toLowerCase().includes(needle) ||
        (f.invoiceNo || '').toLowerCase().includes(needle) ||
        (f.applicationNo || '').toLowerCase().includes(needle) ||
        (f.comments || '').toLowerCase().includes(needle)
    );
  }

  const dist: Record<number, number> = {};
  for (let i = 1; i <= 10; i += 1) dist[i] = 0;
  let sum = 0;
  let reviewedCount = 0;
  for (const f of list) {
    sum += f.rating;
    if (dist[f.rating] !== undefined) dist[f.rating] += 1;
    if (f.reviewed) reviewedCount += 1;
  }

  return {
    feedbacks: list,
    analytics: {
      totalCount: list.length,
      averageRating: list.length > 0 ? round2(sum / list.length) : 0,
      reviewedCount,
      pendingCount: Math.max(0, list.length - reviewedCount),
      ratingDistribution: dist,
    },
  };
}
