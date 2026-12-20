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
import { runRewardReconciliationJob } from '../server/rewardsControls.js';

function createStores() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);
  const customer = {
    customerId: 'CUST-R1-4',
    fullName: 'R1-4 Test Citizen',
    mobile: '9830033301',
    whatsapp: '9830033301',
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

function seedRevealedCard(
  erp: ErpStore,
  customerId: string,
  customerName: string,
  cardId: string,
  amount: number,
  expiresAt: string
) {
  const paisa = Math.round(amount * 100);
  const card = {
    cardId,
    customerId,
    customerName,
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
    expiresAt,
    idempotencyKey: cardId,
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
    sourceRef: `INV-SRC-${cardId}`,
    status: 'ACTIVE',
    expiresAt,
    reason: 'Revealed scratch card',
    actorUserId: customerId,
    idempotencyKey: `EARN-SCRATCH:${cardId}`,
    createdAt: '2026-12-10T06:00:00.000Z',
  });
  return card;
}

test('R1-4: REDEEM stores per-card allocations and refund restores exact c1/c2 cards', async () => {
  const { erp, customer } = createStores();
  const c1 = seedRevealedCard(erp, customer.customerId, customer.fullName, 'C1', 30, '2027-02-01T00:00:00.000Z');
  const c2 = seedRevealedCard(erp, customer.customerId, customer.fullName, 'C2', 50, '2027-06-01T00:00:00.000Z');

  // Invoice 1 redeems ₹20 -> drains ₹20 from c1 (earliest expiry)
  await redeemRewardsForInvoice(erp, {
    customerId: customer.customerId,
    invoiceRef: 'INV-R14-1',
    invoiceNo: 'INV-R14-1',
    scratchDiscountAmount: 20,
    referralDiscountAmount: 0,
    actorUserId: 'STAFF-1',
  });
  const redeem1 = erp.rewardLedger.find((e) => e.idempotencyKey === 'REDEEM-SCRATCH:INV-R14-1')!;
  assert.deepEqual(redeem1.cardAllocations, [{ cardId: 'C1', amount: 20, amountPaisa: 2000 }]);

  // Invoice 2 redeems ₹40 -> drains ₹10 from c1 + ₹30 from c2
  await redeemRewardsForInvoice(erp, {
    customerId: customer.customerId,
    invoiceRef: 'INV-R14-2',
    invoiceNo: 'INV-R14-2',
    scratchDiscountAmount: 40,
    referralDiscountAmount: 0,
    actorUserId: 'STAFF-1',
  });
  const redeem2 = erp.rewardLedger.find((e) => e.idempotencyKey === 'REDEEM-SCRATCH:INV-R14-2')!;
  assert.deepEqual(redeem2.cardAllocations, [
    { cardId: 'C1', amount: 10, amountPaisa: 1000 },
    { cardId: 'C2', amount: 30, amountPaisa: 3000 },
  ]);

  assert.equal(c1.remainingAmount, 0);
  assert.equal(c1.redeemedAmount, 30);
  assert.equal(c2.remainingAmount, 20);
  assert.equal(c2.redeemedAmount, 30);

  // Refund Invoice 1 -> MUST restore ₹20 back to C1 (NOT C2!)
  await reverseRewardsForInvoice(erp, {
    invoiceRef: 'INV-R14-1',
    reason: 'Invoice 1 refunded',
    actorUserId: 'ADMIN-1',
  });

  assert.equal(c1.remainingAmount, 20);
  assert.equal(c1.redeemedAmount, 10);
  assert.equal(c1.redemptionStatus, 'PARTIALLY_REDEEMED');
  assert.equal(c2.remainingAmount, 20);
  assert.equal(c2.redeemedAmount, 30);
  assert.equal(c2.redemptionStatus, 'PARTIALLY_REDEEMED');
  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 40);

  const rec = runRewardReconciliationJob(erp, { nowIso: '2026-12-20T08:00:00.000Z' });
  assert.equal(rec.issuesFound, 0);
});

test('R1-4: refund does NOT reactivate an expired allocated card and creates an exception instead', async () => {
  const { erp, customer } = createStores();
  const c1 = seedRevealedCard(erp, customer.customerId, customer.fullName, 'C1-EXP', 25, '2027-01-01T00:00:00.000Z');

  await redeemRewardsForInvoice(erp, {
    customerId: customer.customerId,
    invoiceRef: 'INV-R14-EXP',
    invoiceNo: 'INV-R14-EXP',
    scratchDiscountAmount: 25,
    referralDiscountAmount: 0,
    actorUserId: 'STAFF-1',
  });

  // Simulate card expiring before refund happens
  c1.expiresAt = '2026-12-01T00:00:00.000Z';
  c1.status = 'EXPIRED';
  c1.redemptionStatus = 'EXPIRED';

  await reverseRewardsForInvoice(erp, {
    invoiceRef: 'INV-R14-EXP',
    reason: 'Late refund after card expiry',
    actorUserId: 'ADMIN-1',
  });

  assert.equal(c1.status, 'EXPIRED');
  assert.equal(c1.redemptionStatus, 'EXPIRED');
  assert.equal(c1.remainingAmount, 0);
  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 0);

  const ex = erp.rewardExceptions.find((e) => e.type === 'REVERSAL_CARD_EXPIRED' && e.cardId === 'C1-EXP');
  assert.ok(ex, 'Expected REVERSAL_CARD_EXPIRED exception');
  const rec = runRewardReconciliationJob(erp, { nowIso: '2026-12-20T08:00:00.000Z' });
  assert.equal(rec.byType.LEDGER_CARD_MISMATCH || 0, 0);
});

test('R1-4: legacy REDEEM entry without cardAllocations uses old fallback and flags LEGACY_REVERSAL_FALLBACK exception', async () => {
  const { erp, customer } = createStores();
  const c1 = seedRevealedCard(erp, customer.customerId, customer.fullName, 'LEG-C1', 30, '2027-02-01T00:00:00.000Z');
  c1.remainingAmount = 10;
  c1.remainingAmountPaisa = 1000;
  c1.redeemedAmount = 20;
  c1.redeemedAmountPaisa = 2000;
  c1.redemptionStatus = 'PARTIALLY_REDEEMED';

  erp.rewardLedger.unshift({
    ledgerId: 'LED-LEG-RED',
    customerId: customer.customerId,
    walletType: 'SCRATCH',
    entryType: 'REDEEM',
    amount: 20,
    amountPaisa: 2000,
    signedAmount: -20,
    signedAmountPaisa: -2000,
    balanceAfter: 10,
    balanceAfterPaisa: 1000,
    sourceRef: 'INV-LEGACY-1',
    invoiceNo: 'INV-LEGACY-1',
    status: 'POSTED',
    reason: 'Legacy redemption without cardAllocations',
    actorUserId: 'STAFF-1',
    idempotencyKey: 'REDEEM-SCRATCH:INV-LEGACY-1',
    createdAt: '2026-12-12T00:00:00.000Z',
  });

  await reverseRewardsForInvoice(erp, {
    invoiceRef: 'INV-LEGACY-1',
    reason: 'Refund legacy invoice',
    actorUserId: 'ADMIN-1',
  });

  // Fallback restored ₹20 to c1
  assert.equal(c1.remainingAmount, 30);
  assert.equal(c1.redeemedAmount, 0);
  // AND flagged an exception for admin review
  const ex = erp.rewardExceptions.find(
    (e) => e.type === 'LEGACY_REVERSAL_FALLBACK' && e.ledgerId === 'LED-LEG-RED'
  );
  assert.ok(ex, 'Expected LEGACY_REVERSAL_FALLBACK exception');
});
