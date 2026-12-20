import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import {
  fromPaiseInt,
  toPaiseInt,
  validateProbabilityTotalBps,
} from '../shared/money.js';
import {
  getDailyScratchPoolStats,
  manualAdjustCustomerWalletWithMeta,
  previewInvoiceRewards,
  redactScratchCardForClient,
  updateRewardCampaignSettings,
} from '../server/rewardsService.js';
import {
  approveRewardAdjustmentRequest,
  createFeedbackRequestToken,
  enqueueRewardSms,
  hashFeedbackToken,
  processSmsOutboxBatch,
  runRewardReconciliationJob,
  submitRewardAdjustmentRequest,
  validateFeedbackRequestToken,
} from '../server/rewardsControls.js';
import { planPaisaBackfillForCollection } from '../scripts/backfill-rewards-paisa.js';
import { mapFirestoreFeedbackDoc } from '../frontend/services/erpFirestore.js';

function createStores() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);
  const customer = {
    customerId: 'CUST-TEST-RW-1',
    fullName: 'Test Rewards Citizen',
    mobile: '9830099111',
    whatsapp: '9830099111',
    email: '',
    status: 'Active' as const,
    verificationStatus: 'Unverified' as const,
    country: 'India',
    district: 'South 24 Parganas',
    village: 'Test',
    consents: [],
    consentHistory: [],
    notesAndFollowUps: [],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    createdBy: 'MC2627110001',
  } as any;
  erp.customers.unshift(customer);
  return { sec, p3, erp, customer };
}

test('A3: sign-aware integer paisa arithmetic & 100% bps probability validator', () => {
  assert.equal(toPaiseInt(0.1) + toPaiseInt(0.2), 30);
  assert.equal(fromPaiseInt(toPaiseInt(0.1) + toPaiseInt(0.2)), 0.3);
  assert.equal(toPaiseInt(-12.345), -1235);
  assert.equal(fromPaiseInt(-1235), -12.35);

  const okProb = validateProbabilityTotalBps([30, 20], 50);
  assert.equal(okProb.valid, true);
  assert.equal(okProb.totalBps, 10000);

  const badProb = validateProbabilityTotalBps([40, 40], 10);
  assert.equal(badProb.valid, false);
  assert.equal(badProb.totalBps, 9000);
});

test('A3: dry-run paisa backfill planner reports missing fields without mutating docs', () => {
  const docs = [
    { id: 'c1', data: { prizeAmount: 25.5, remainingAmount: 10.25 } },
    { id: 'c2', data: { prizeAmount: 15, prizeAmountPaisa: 1500, remainingAmount: 15, remainingAmountPaisa: 1500 } },
  ];
  const plan = planPaisaBackfillForCollection('rewardScratchCards', docs);
  assert.equal(plan.report.scanned, 2);
  assert.equal(plan.report.toUpdate, 1);
  assert.equal(plan.updates[0].id, 'c1');
  assert.equal(plan.updates[0].patch.prizeAmountPaisa, 2550);
  assert.equal('prizeAmountPaisa' in docs[0].data, false);
});

test('FIX 1: unrevealed scratch cards redact all prize fields and revealedOnly hides pool winners', () => {
  const { erp, customer } = createStores();
  const card = {
    cardId: 'SC-REDACT-1',
    customerId: customer.customerId,
    customerName: customer.fullName,
    campaignDate: '2026-12-20',
    status: 'UNSCRATCHED' as const,
    outcome: 'WON' as const,
    prizeAmount: 50,
    prizeAmountPaisa: 5000,
    remainingAmount: 50,
    remainingAmountPaisa: 5000,
    redeemedAmount: 0,
    redeemedAmountPaisa: 0,
    redemptionStatus: 'AVAILABLE' as const,
    message: 'You won ₹50',
    issuedAt: '2026-12-20T05:00:00.000Z',
    expiresAt: '2027-01-20T05:00:00.000Z',
    idempotencyKey: 'SC-KEY-1',
  };
  const redacted = redactScratchCardForClient(card, { allowUnrevealedPrize: false });
  assert.equal(redacted.unrevealed, true);
  assert.equal(redacted.displayMessage, 'Scratch to reveal');
  assert.equal('prizeAmount' in redacted, false);
  assert.equal('prizeAmountPaisa' in redacted, false);
  assert.equal('outcome' in redacted, false);
  assert.equal('message' in redacted, false);

  erp.scratchCards.unshift(card);
  const maskedStats = getDailyScratchPoolStats(erp, '2026-12-20', { revealedOnly: true });
  assert.equal(maskedStats.winnersToday, 0);
  assert.equal(maskedStats.totalAllocatedToday, 0);
  const adminStats = getDailyScratchPoolStats(erp, '2026-12-20', { revealedOnly: false });
  assert.equal(adminStats.winnersToday, 1);
  assert.equal(adminStats.totalAllocatedToday, 50);
});

test('FIX 2: permanent application delete never hard-deletes reward collections', () => {
  const dbSrc = fs.readFileSync('server/firebaseAdminDb.ts', 'utf8');
  const start = dbSrc.indexOf('export async function deleteErpApplicationCascadeFromFirebaseAdmin');
  const end = dbSrc.indexOf('export async function hydrateErpCustomersFromFirebase');
  const fnBody = dbSrc.slice(start, end);
  assert.equal(fnBody.includes("queueDocDelete('rewardScratchCards'"), false);
  assert.equal(fnBody.includes("queueDocDelete('rewardReferralEarnings'"), false);
  assert.equal(fnBody.includes("queueDocDelete('rewardLedger'"), false);
});

test('FIX 3: manual wallet adjustments require idempotencyKey, replay cleanly, and block payload mismatch', async () => {
  const { erp, customer } = createStores();
  await assert.rejects(
    () =>
      manualAdjustCustomerWalletWithMeta(erp, {
        customerId: customer.customerId,
        walletType: 'REFERRAL',
        direction: 'CREDIT',
        amount: 25,
        reason: 'Missing key test',
        actorUserId: 'ADMIN-1',
        idempotencyKey: '',
      }),
    /idempotencyKey/
  );

  const first = await manualAdjustCustomerWalletWithMeta(erp, {
    customerId: customer.customerId,
    walletType: 'REFERRAL',
    direction: 'CREDIT',
    amount: 25.5,
    reason: 'Bonus credit',
    actorUserId: 'ADMIN-1',
    idempotencyKey: 'TEST-ADJ-001',
  });
  assert.equal(first.replayed, false);
  assert.equal(first.entry.amountPaisa, 2550);

  const second = await manualAdjustCustomerWalletWithMeta(erp, {
    customerId: customer.customerId,
    walletType: 'REFERRAL',
    direction: 'CREDIT',
    amount: 25.5,
    reason: 'Bonus credit',
    actorUserId: 'ADMIN-1',
    idempotencyKey: 'TEST-ADJ-001',
  });
  assert.equal(second.replayed, true);
  assert.equal(second.entry.ledgerId, first.entry.ledgerId);

  await assert.rejects(
    () =>
      manualAdjustCustomerWalletWithMeta(erp, {
        customerId: customer.customerId,
        walletType: 'REFERRAL',
        direction: 'CREDIT',
        amount: 99,
        reason: 'Tampered amount',
        actorUserId: 'ADMIN-1',
        idempotencyKey: 'TEST-ADJ-001',
      }),
    /different customer/
  );
});

test('A4: maker-checker blocks self-approval and reconciliation is strictly read-only', async () => {
  const { erp, customer } = createStores();
  const maker = { userId: 'MAKER-1', role: 'MANAGER' } as any;
  const checker = { userId: 'ADMIN-2', role: 'ADMIN' } as any;

  const { request } = submitRewardAdjustmentRequest(erp, {
    customerId: customer.customerId,
    walletType: 'REFERRAL',
    direction: 'CREDIT',
    amount: 150,
    reason: 'High value loyalty correction',
    idempotencyKey: 'MKCHK-001',
    actor: maker,
  });

  await assert.rejects(
    () => approveRewardAdjustmentRequest(erp, { requestId: request.requestId, actor: maker }),
    /self-approval/
  );

  const approved = await approveRewardAdjustmentRequest(erp, {
    requestId: request.requestId,
    actor: checker,
    decisionReason: 'Verified receipt',
  });
  assert.equal(approved.request.status, 'APPROVED');
  assert.equal(approved.request.approvedBy, 'ADMIN-2');

  // Inject an intentional negative balance mismatch to verify read-only detection
  erp.rewardLedger.unshift({
    ledgerId: 'LED-BAD-1',
    customerId: customer.customerId,
    walletType: 'SCRATCH',
    entryType: 'REDEEM',
    amount: 40,
    amountPaisa: 4000,
    signedAmount: -40,
    signedAmountPaisa: -4000,
    balanceAfter: -40,
    balanceAfterPaisa: -4000,
    status: 'POSTED',
    reason: 'Corrupt synthetic entry',
    actorUserId: 'SYS',
    idempotencyKey: 'BAD-KEY-1',
    createdAt: '2026-12-20T05:00:00.000Z',
  });
  const beforeLen = erp.rewardLedger.length;
  const rec = runRewardReconciliationJob(erp);
  assert.ok(rec.issuesFound >= 2);
  assert.equal(erp.rewardLedger.length, beforeLen);
});

test('B: feedback request tokens store SHA-256 hash only & Archived status maps cleanly', () => {
  const { erp, customer } = createStores();
  const { rawToken, doc } = createFeedbackRequestToken(erp, {
    invoiceRef: 'INV-1001',
    customerId: customer.customerId,
    serviceName: 'PAN Card',
    createdBy: 'STAFF-1',
    ttlHours: 72,
    nowIso: '2026-12-20T00:00:00.000Z',
  });
  assert.notEqual(doc.tokenHash, rawToken);
  assert.equal(doc.tokenHash, hashFeedbackToken(rawToken));

  const valid = validateFeedbackRequestToken(erp, rawToken, '2026-12-21T00:00:00.000Z');
  assert.equal(valid.ok, true);

  const expired = validateFeedbackRequestToken(erp, rawToken, '2026-12-25T00:00:00.000Z');
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.code, 'TOKEN_EXPIRED');

  doc.claimed = true;
  const reused = validateFeedbackRequestToken(erp, rawToken, '2026-12-21T00:00:00.000Z');
  assert.equal(reused.ok, false);
  if (!reused.ok) assert.equal(reused.code, 'TOKEN_ALREADY_USED');

  const mappedArchived = mapFirestoreFeedbackDoc('FB-1', {
    feedbackNo: 'FB-1',
    rating: 3,
    status: 'Archived',
    createdAt: '2026-12-20T00:00:00.000Z',
  });
  assert.equal(mappedArchived.status, 'Archived');
  assert.equal(mappedArchived.isNegative, true);
});

test('C: maxRedemptionPercent caps invoice discount & SMS outbox retries to DEAD_LETTER without touching wallet', async () => {
  const { erp, customer } = createStores();
  await manualAdjustCustomerWalletWithMeta(erp, {
    customerId: customer.customerId,
    walletType: 'REFERRAL',
    direction: 'CREDIT',
    amount: 200,
    reason: 'Seed balance',
    actorUserId: 'ADMIN-1',
    idempotencyKey: 'CAP-SEED-1',
  });

  await updateRewardCampaignSettings(
    erp,
    {
      maxRedemptionPercent: 20,
      minInvoiceAmount: 100,
      reason: 'Cap reward redemption at 20% of service charge',
    },
    'ADMIN-1'
  );
  const preview = previewInvoiceRewards(erp, {
    customerId: customer.customerId,
    serviceIds: [],
    serviceChargeAmount: 500,
    govtFeeAmount: 1000,
    useReferralReward: true,
    useScratchReward: false,
  });
  assert.equal(preview.totalRewardDiscountAmount, 100);

  // SMS outbox dedupe & retry -> DEAD_LETTER isolation
  const q1 = enqueueRewardSms(erp, {
    dedupeKey: 'SMS-KEY-1',
    category: 'TRANSACTIONAL',
    templateKey: 'REWARD_EARNED',
    recipientMobile: customer.mobile,
    customerId: customer.customerId,
    messagePreview: 'Your reward credit updated. Token #token=SECRET123',
    maxAttempts: 2,
    nowIso: '2026-12-20T00:00:00.000Z',
  });
  const q2 = enqueueRewardSms(erp, {
    dedupeKey: 'SMS-KEY-1',
    category: 'TRANSACTIONAL',
    templateKey: 'REWARD_EARNED',
    recipientMobile: customer.mobile,
    customerId: customer.customerId,
    messagePreview: 'Duplicate',
    maxAttempts: 2,
    nowIso: '2026-12-20T00:00:00.000Z',
  });
  assert.equal(q2.deduplicated, true);
  assert.equal(q1.doc.messagePreview.includes('SECRET123'), false);

  const failingSender = async () => ({ ok: false, error: 'Simulated gateway outage' });
  await processSmsOutboxBatch(erp, { nowIso: '2026-12-20T00:01:00.000Z', sender: failingSender });
  assert.equal(q1.doc.status, 'RETRY_WAIT');
  await processSmsOutboxBatch(erp, { nowIso: '2026-12-20T01:00:00.000Z', sender: failingSender });
  assert.equal(q1.doc.status, 'DEAD_LETTER');
});
