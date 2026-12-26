export type RewardWalletType = 'SCRATCH' | 'REFERRAL';

export type RewardLedgerEntryType =
  | 'EARN'
  | 'REDEEM'
  | 'ADJUSTMENT'
  | 'REVERSAL'
  | 'EXPIRY'
  | 'RECOVERY_DUE';

export type RewardLedgerStatus =
  | 'ACTIVE'
  | 'PENDING'
  | 'POSTED'
  | 'REVERSED'
  | 'EXPIRED';

export type ReferralRateType = 'FIXED' | 'PERCENT';

export type ReferralRatePolicy = 'FUTURE_ONLY' | 'LIFETIME_RECALCULATION';

export type RewardApplyMode = 'AUTO' | 'CONSENT';

export interface ScratchPrizeTier {
  id: string;
  label: string;
  amount: number;
  amountPaisa?: number;
  count: number;
  probabilityPercent?: number;
}

export interface RewardCampaignSettings {
  settingId?: string;
  feedbackEnabled: boolean;
  scratchEnabled: boolean;
  referralEnabled: boolean;
  paused: boolean;
  campaignStartDate?: string | null;
  campaignEndDate?: string | null;
  dailyPoolAmount: number;
  dailyPoolAmountPaisa?: number;
  prizeTiers: ScratchPrizeTier[];
  consolationPoolSlots: number;
  consolationProbabilityPercent?: number;
  consolationMessage: string;
  scratchExpiryDays: number;
  allowPartialRedemption: boolean;
  eligibleServiceIds: 'ALL' | string[];
  minInvoiceAmount: number;
  minInvoiceAmountPaisa?: number;
  maxDiscountPerInvoice: number | null;
  maxDiscountPerInvoicePaisa?: number | null;
  maxRedemptionPercent?: number | null;
  allowStacking: boolean;
  applyMode: RewardApplyMode;
  referralRateType: ReferralRateType;
  referralRateValue: number;
  referralFixedValuePaisa?: number;
  referralRateEffectiveDate: string;
  referralRatePolicy: ReferralRatePolicy;
  manualAdjustApprovalThreshold?: number;
  requireApprovalBelowThreshold?: boolean;
  allowManagerSubmitAdjustment?: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface ScratchCardRecord {
  cardId: string;
  customerId: string;
  customerName: string;
  invoiceNo?: string;
  applicationNo?: string;
  cscOrderId?: string;
  sourceTxnId?: string;
  serviceName?: string;
  campaignDate: string; // YYYY-MM-DD IST
  status: 'UNSCRATCHED' | 'SCRATCHED' | 'EXPIRED' | 'REVERSED';
  outcome: 'WON' | 'CONSOLATION';
  prizeAmount: number;
  prizeAmountPaisa?: number;
  remainingAmount: number;
  remainingAmountPaisa?: number;
  redeemedAmount: number;
  redeemedAmountPaisa?: number;
  redemptionStatus: 'AVAILABLE' | 'PARTIALLY_REDEEMED' | 'REDEEMED' | 'EXPIRED' | 'REVERSED' | 'NONE';
  message: string;
  unrevealed?: boolean;
  displayMessage?: string;
  issuedAt: string;
  issuedBy?: string;
  createdAt?: string;
  updatedAt?: string;
  scratchedAt?: string | null;
  expiresAt: string;
  idempotencyKey: string;
  customerUid?: string;
  sourceDeleted?: boolean;
  voidedAt?: string;
  voidReason?: string;
}

export type ClientScratchCardRecord = Omit<
  ScratchCardRecord,
  | 'outcome'
  | 'prizeAmount'
  | 'prizeAmountPaisa'
  | 'remainingAmount'
  | 'remainingAmountPaisa'
  | 'redeemedAmount'
  | 'redeemedAmountPaisa'
  | 'redemptionStatus'
  | 'message'
> & {
  outcome?: ScratchCardRecord['outcome'];
  prizeAmount?: number;
  prizeAmountPaisa?: number;
  remainingAmount?: number;
  remainingAmountPaisa?: number;
  redeemedAmount?: number;
  redeemedAmountPaisa?: number;
  redemptionStatus?: ScratchCardRecord['redemptionStatus'];
  message?: string;
};

export interface RewardLedgerCardAllocation {
  cardId: string;
  amount: number;
  amountPaisa: number;
}

export interface RewardLedgerEntry {
  ledgerId: string;
  customerId: string;
  walletType: RewardWalletType;
  entryType: RewardLedgerEntryType;
  amount: number;
  amountPaisa?: number;
  signedAmount: number;
  signedAmountPaisa?: number;
  balanceAfter: number;
  balanceAfterPaisa?: number;
  remainingAmount?: number;
  remainingAmountPaisa?: number;
  sourceRef?: string;
  invoiceNo?: string;
  applicationNo?: string;
  cardId?: string;
  cardAllocations?: RewardLedgerCardAllocation[];
  relatedCustomerId?: string;
  status: RewardLedgerStatus;
  expiresAt?: string | null;
  reason: string;
  actorUserId: string;
  approvedBy?: string | null;
  idempotencyKey: string;
  createdAt: string;
  customerUid?: string;
}

export interface ReferralEarningRecord {
  earningId: string;
  referrerCustomerId: string;
  referredCustomerId: string;
  referredCustomerName?: string;
  applicationNo?: string;
  cscOrderId?: string;
  invoiceNo?: string;
  paymentTxnId: string;
  serviceId?: string;
  serviceName?: string;
  invoiceNetAmount: number;
  invoiceNetAmountPaisa?: number;
  rateType: ReferralRateType;
  rateValue: number;
  earnedAmount: number;
  earnedAmountPaisa?: number;
  originalEarnedAmount?: number;
  originalRateType?: ReferralRateType;
  originalRateValue?: number;
  status: 'CREDITED' | 'PENDING' | 'REVERSED';
  idempotencyKey: string;
  createdAt: string;
  createdBy?: string;
  updatedAt?: string;
  referrerUid?: string;
  customerUid?: string;
  sourceDeleted?: boolean;
  voidedAt?: string;
  voidReason?: string;
}

export interface CampaignRateAuditRecord {
  auditId: string;
  changeType: 'CAMPAIGN_SETTINGS' | 'REFERRAL_RATE' | 'WALLET_ADJUSTMENT' | 'EXCEPTION_RESOLUTION';
  previousRate?: string;
  newRate?: string;
  effectiveDate?: string;
  policy?: ReferralRatePolicy;
  adjustmentTotal?: number;
  adjustmentTotalPaisa?: number;
  affectedCustomersCount?: number;
  targetCustomerId?: string;
  walletType?: RewardWalletType;
  reason: string;
  actorUserId: string;
  approvedBy?: string | null;
  createdAt: string;
}

export interface RewardDailyPoolDoc {
  campaignDate: string;
  version: number;
  dailyPoolAmount: number;
  dailyPoolAmountPaisa: number;
  allocatedAmount: number;
  allocatedAmountPaisa: number;
  cardsIssuedCount: number;
  winnersCount: number;
  consolationsCount: number;
  tierUsedCounts: Record<string, number>;
  updatedAt: string;
}

export interface RewardWalletGuardDoc {
  customerId: string;
  version: number;
  scratchBalanceCached: number;
  scratchBalanceCachedPaisa: number;
  referralBalanceCached: number;
  referralBalanceCachedPaisa: number;
  lastLedgerId: string | null;
  lastOpType: 'REVEAL' | 'REDEEM' | 'CREDIT_REFERRAL' | 'REVERSE' | 'ADJUST' | 'EXPIRY';
  updatedAt: string;
}

export type RewardAdjustmentRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface RewardAdjustmentRequest {
  requestId: string;
  customerId: string;
  customerName: string;
  walletType: RewardWalletType;
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  amountPaisa: number;
  reason: string;
  status: RewardAdjustmentRequestStatus;
  balanceBeforeSnapshot: number;
  balanceAfterProjected: number;
  createdBy: string;
  createdByRole: string;
  createdAt: string;
  approvedBy?: string | null;
  approvedByRole?: string | null;
  approvedAt?: string | null;
  rejectedBy?: string | null;
  rejectedAt?: string | null;
  decisionReason?: string | null;
  executedLedgerId?: string | null;
  auditBefore?: { scratchBalance: number; referralBalance: number } | null;
  auditAfter?: { scratchBalance: number; referralBalance: number } | null;
  idempotencyKey: string;
}

export type RewardExceptionType =
  | 'LEDGER_CARD_MISMATCH'
  | 'NEGATIVE_BALANCE'
  | 'DUPLICATE_IDEMPOTENCY_KEY'
  | 'EXPIRED_BUT_ACTIVE_CARD'
  | 'REDEMPTION_WITHOUT_INVOICE'
  | 'BUDGET_OVERRUN'
  | 'EXPIRY_WRITE_FAILED'
  | 'EXPIRY_WITHOUT_EARN'
  | 'REVERSAL_CARD_EXPIRED'
  | 'LEGACY_REVERSAL_FALLBACK'
  | 'SPENT_PRIZE_RECOVERY_DUE'
  | 'RECONCILIATION_ERROR';

export interface RewardExceptionRecord {
  exceptionId: string;
  type: RewardExceptionType;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  customerId?: string;
  cardId?: string;
  ledgerId?: string;
  invoiceRef?: string;
  campaignDate?: string;
  expectedValue?: number | string;
  actualValue?: number | string;
  delta?: number;
  message: string;
  detectedAt: string;
  lastSeenAt: string;
  occurrenceCount: number;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  resolutionNotes?: string | null;
}

export interface FeedbackRequestTokenDoc {
  tokenId: string;
  tokenHash: string;
  invoiceRef: string;
  applicationNo?: string;
  invoiceNo?: string;
  cscOrderId?: string;
  customerId: string;
  serviceId?: string;
  serviceName: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  claimed: boolean;
  claimedAt?: string | null;
  claimedFeedbackNo?: string | null;
  _rev?: number;
  updatedAt?: string;
}

export type SmsOutboxStatus =
  | 'QUEUED'
  | 'SENDING'
  | 'SENT'
  | 'FAILED'
  | 'NEEDS_MANUAL_REVIEW'
  | 'RETRY_WAIT'
  | 'DEAD_LETTER'
  | 'SUPPRESSED';

export interface SmsOutboxDoc {
  outboxId: string;
  dedupeKey: string;
  category: 'TRANSACTIONAL' | 'MARKETING';
  templateKey: string;
  recipientMobile: string;
  customerId?: string;
  sourceRef?: string;
  messagePreview: string;
  status: SmsOutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt?: string | null;
  lastError?: string | null;
  providerMessageId?: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt?: string | null;
}

export interface CustomerWalletSummary {
  walletType: RewardWalletType;
  totalEarned: number;
  availableBalance: number;
  pendingBalance: number;
  totalRedeemed: number;
  expiredAmount: number;
  reversedAmount: number;
  nextExpiryAt: string | null;
}

export interface CustomerRewardsOverview {
  customerId: string;
  customerName: string;
  referralCode: string;
  referredByCustomerId: string | null;
  referralCodeUsed: string | null;
  referredAt: string | null;
  referralLocked: boolean;
  referredCustomersCount: number;
  scratchWallet: CustomerWalletSummary;
  referralWallet: CustomerWalletSummary;
  combinedAvailableBalance: number;
  scratchCards: ScratchCardRecord[];
  referralEarnings: ReferralEarningRecord[];
  ledgerEntries: RewardLedgerEntry[];
}

export interface InvoiceRewardsBreakdown {
  serviceChargeAmount: number;
  govtFeeAmount: number;
  otherChargesAmount: number;
  grossBillAmount: number;
  manualDiscountAmount: number;
  scratchDiscountAmount: number;
  referralDiscountAmount: number;
  totalRewardDiscountAmount: number;
  totalDiscountAmount: number;
  finalPayableAmount: number;
  availableScratchBalance: number;
  availableReferralBalance: number;
  applyMode: RewardApplyMode;
  eligibleForRewards: boolean;
  ineligibleReason?: string;
  allocations: Array<{
    walletType: RewardWalletType;
    sourceId: string;
    amount: number;
  }>;
}

export type CampaignAuditLogEntry = CampaignRateAuditRecord;

export interface DailyScratchPoolStats {
  campaignDate: string;
  dailyPoolAmount: number;
  totalAllocatedToday?: number;
  remainingBudget?: number;
  totalDistributedAmount?: number;
  remainingPoolAmount?: number;
  totalCardsIssued?: number;
  totalCardsIssuedToday?: number;
  scratchedCardsCount?: number;
  wonCardsCount?: number;
  winnersToday?: number;
  consolationCardsCount?: number;
  consolationsToday?: number;
  poolExhausted?: boolean;
  tierStats?: Array<ScratchPrizeTier & { usedCount: number; remainingCount: number }>;
}

export type InvoiceDiscountPreview = InvoiceRewardsBreakdown;


