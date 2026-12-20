import test from 'node:test';
import assert from 'node:assert/strict';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import {
  getWalletBalanceFromLedger,
  redeemRewardsForInvoice,
  reverseRewardsForInvoice,
} from '../server/rewardsService.js';
import {
  approveRewardAdjustmentRequest,
  runRewardReconciliationJob,
  submitRewardAdjustmentRequest,
} from '../server/rewardsControls.js';

function createStores() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);
  const customer = {
    customerId: 'CUST-R1-5',
    fullName: 'R1-5 Test Citizen',
    mobile: '9830044401',
    whatsapp: '9830044401',
    email: '',
    status: 'Active' as const,
    verificationStatus: 'Verified' as const,
    country: 'India',
    district: 'South 24 Parganas',
    village: 'Test',
    consents: [],
    consentHistory: [],
    notesAndFollowUps: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'SYSTEM',
  } as any;
  erp.customers.unshift(customer);
  return { erp, customer };
}

function seedWonCardForInvoice(
  erp: ErpStore,
  customerId: string,
  customerName: string,
  cardId: string,
  invoiceNo: string,
  amount: number
) {
  const paisa = Math.round(amount * 100);
  const card = {
    cardId,
    customerId,
    customerName,
    invoiceNo,
    applicationNo: invoiceNo,
    campaignDate: '2026-12-10',
    status: 'SCRATCHED' as const,
    outcome: 'WON' as const,
    prizeAmount: amount,
    prizeAmountPaisa: paisa,
    remainingAmount: amount,
    remainingAmountPaisa: paisa,
    redeemedAmount: 0,
    redeemedAmountPaisa: 0,
    redemptionStatus: 'AVAILABLE' as const,
    message: `Won ₹${amount}`,
    issuedAt: '2026-12-10T05:00:00.000Z',
    scratchedAt: '2026-12-10T06:00:00.000Z',
    expiresAt: '2027-06-01T00:00:00.000Z',
    idempotencyKey: `SCRATCH-CARD:${invoiceNo}`,
  };
  erp.scratchCards.unshift(card);
  erp.rewardLedger.unshift({
    ledgerId: `LED-EARN-${cardId}`,
    customerId,
    walletType: 'SCRATCH',
    entryType: 'EARN',
    amount,
    amountPaisa: paisa,
    signedAmount: amount,
    signedAmountPaisa: paisa,
    balanceAfter: getWalletBalanceFromLedger(erp, customerId, 'SCRATCH') + amount,
    balanceAfterPaisa: Math.round((getWalletBalanceFromLedger(erp, customerId, 'SCRATCH') + amount) * 100),
    remainingAmount: amount,
    remainingAmountPaisa: paisa,
    cardId,
    sourceRef: invoiceNo,
    invoiceNo,
    applicationNo: invoiceNo,
    status: 'ACTIVE',
    expiresAt: '2027-06-01T00:00:00.000Z',
    reason: 'Won scratch card',
    actorUserId: customerId,
    idempotencyKey: `EARN-SCRATCH:${cardId}`,
    createdAt: '2026-12-10T06:00:00.000Z',
  });
  return card;
}

test('R1-5 (D1): refund after prize fully spent creates RECOVERY_DUE + exception, does not block refund, wallet never negative', async () => {
  const { erp, customer } = createStores();
  const card = seedWonCardForInvoice(erp, customer.customerId, customer.fullName, 'SC-SPENT-50', 'INV-SRC-50', 50);

  // Spend the full ₹50 prize on a second invoice
  await redeemRewardsForInvoice(erp, {
    customerId: customer.customerId,
    invoiceRef: 'INV-SPEND-50',
    invoiceNo: 'INV-SPEND-50',
    scratchDiscountAmount: 50,
    referralDiscountAmount: 0,
    actorUserId: 'STAFF-1',
  });
  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 0);

  // Refund original invoice INV-SRC-50 -> must NOT block, wallet stays 0 (never negative)
  const res = await reverseRewardsForInvoice(erp, {
    invoiceRef: 'INV-SRC-50',
    reason: 'Customer requested refund after spending prize',
    actorUserId: 'ADMIN-1',
  });
  assert.equal(res.reversedCards, 1);
  assert.equal(card.status, 'REVERSED');
  assert.equal(card.remainingAmount, 0);
  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 0);

  // Raw ledger signed sum must NEVER be negative either
  const rawSignedPaisa = erp.rewardLedger
    .filter((e) => e.customerId === customer.customerId && e.walletType === 'SCRATCH')
    .reduce((acc, e) => acc + (e.signedAmountPaisa ?? Math.round(e.signedAmount * 100)), 0);
  assert.equal(rawSignedPaisa, 0);

  // Must produce RECOVERY_DUE ledger entry (PENDING, signedAmount 0, amount 50)
  const recoveryEntry = erp.rewardLedger.find(
    (e) => e.entryType === 'RECOVERY_DUE' && e.cardId === 'SC-SPENT-50'
  );
  assert.ok(recoveryEntry, 'Expected RECOVERY_DUE ledger entry');
  assert.equal(recoveryEntry.status, 'PENDING');
  assert.equal(recoveryEntry.amount, 50);
  assert.equal(recoveryEntry.amountPaisa, 5000);
  assert.equal(recoveryEntry.signedAmount, 0);
  assert.equal(recoveryEntry.signedAmountPaisa, 0);

  // Must produce SPENT_PRIZE_RECOVERY_DUE exception for admin review
  const ex = erp.rewardExceptions.find(
    (e) => e.type === 'SPENT_PRIZE_RECOVERY_DUE' && e.cardId === 'SC-SPENT-50' && e.status === 'OPEN'
  );
  assert.ok(ex, 'Expected OPEN SPENT_PRIZE_RECOVERY_DUE exception');
  assert.equal(ex.delta, 50);

  // Reconciliation stays clean on balance/card mismatch (no NEGATIVE_BALANCE, no LEDGER_CARD_MISMATCH)
  const rec = runRewardReconciliationJob(erp, { nowIso: '2026-12-20T08:00:00.000Z' });
  assert.equal(rec.byType.NEGATIVE_BALANCE || 0, 0);
  assert.equal(rec.byType.LEDGER_CARD_MISMATCH || 0, 0);
});

test('R1-5 (D1): refund after prize partially spent reverses unspent remainder, creates RECOVERY_DUE for spent portion, and recovery works via maker-checker', async () => {
  const { erp, customer } = createStores();
  seedWonCardForInvoice(erp, customer.customerId, customer.fullName, 'SC-PART-50', 'INV-SRC-PART', 50);
  // Seed another ₹30 active card so later maker-checker recovery can debit cleanly
  seedWonCardForInvoice(erp, customer.customerId, customer.fullName, 'SC-OTHER-30', 'INV-OTHER-30', 30);

  // Spend ₹20 from SC-PART-50 (expires same date, deterministic order: SC-PART-50 is unshifted second/older)
  erp.scratchCards.find((c) => c.cardId === 'SC-PART-50')!.expiresAt = '2027-02-01T00:00:00.000Z';
  await redeemRewardsForInvoice(erp, {
    customerId: customer.customerId,
    invoiceRef: 'INV-SPEND-20',
    invoiceNo: 'INV-SPEND-20',
    scratchDiscountAmount: 20,
    referralDiscountAmount: 0,
    actorUserId: 'STAFF-1',
  });
  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 60);

  // Refund INV-SRC-PART -> reverses ₹30 unspent, creates RECOVERY_DUE for ₹20 spent
  await reverseRewardsForInvoice(erp, {
    invoiceRef: 'INV-SRC-PART',
    reason: 'Partial spent prize refund',
    actorUserId: 'ADMIN-1',
  });
  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 30);

  const recoveryEntry = erp.rewardLedger.find(
    (e) => e.entryType === 'RECOVERY_DUE' && e.cardId === 'SC-PART-50'
  );
  assert.ok(recoveryEntry);
  assert.equal(recoveryEntry.amount, 20);
  assert.equal(recoveryEntry.signedAmount, 0);

  // Recovery happens only via approved maker-checker action
  const maker = { userId: 'MAKER-R15', role: 'MANAGER' } as any;
  const checker = { userId: 'ADMIN-R15', role: 'MASTER_ADMIN' } as any;
  const { request } = submitRewardAdjustmentRequest(erp, {
    customerId: customer.customerId,
    walletType: 'SCRATCH',
    direction: 'DEBIT',
    amount: 20,
    reason: 'Approved recovery for spent prize SC-PART-50',
    idempotencyKey: 'RECOVER-R15-001',
    actor: maker,
  });

  await assert.rejects(
    () => approveRewardAdjustmentRequest(erp, { requestId: request.requestId, actor: maker }),
    /self-approval/
  );
  const approved = await approveRewardAdjustmentRequest(erp, {
    requestId: request.requestId,
    actor: checker,
    decisionReason: 'Verified RECOVERY_DUE exception',
  });
  assert.equal(approved.request.status, 'APPROVED');
  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 10);
});
