import test from 'node:test';
import assert from 'node:assert/strict';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import {
  expireDueScratchCardsForCustomer,
  getWalletBalanceFromLedger,
} from '../server/rewardsService.js';
import { runRewardReconciliationJob } from '../server/rewardsControls.js';

function createStores() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);
  const customer = {
    customerId: 'CUST-R1-1',
    fullName: 'R1-1 Test Citizen',
    mobile: '9830099201',
    whatsapp: '9830099201',
    email: '',
    status: 'Active' as const,
    verificationStatus: 'Unverified' as const,
    country: 'India',
    district: 'South 24 Parganas',
    village: 'Test',
    consents: [],
    consentHistory: [],
    notesAndFollowUps: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    createdBy: 'MC2627110001',
  } as any;
  erp.customers.unshift(customer);
  return { sec, p3, erp, customer };
}

test('R1-1: expired UNSCRATCHED won card marks EXPIRED with NO ledger debit and keeps balance & reconciliation clean', () => {
  const { erp, customer } = createStores();

  // Seed an active revealed card (₹40) with its EARN ledger entry
  erp.scratchCards.unshift({
    cardId: 'SC-ACTIVE-40',
    customerId: customer.customerId,
    customerName: customer.fullName,
    campaignDate: '2026-12-10',
    status: 'SCRATCHED',
    outcome: 'WON',
    prizeAmount: 40,
    prizeAmountPaisa: 4000,
    remainingAmount: 40,
    remainingAmountPaisa: 4000,
    redeemedAmount: 0,
    redeemedAmountPaisa: 0,
    redemptionStatus: 'AVAILABLE',
    message: 'Won ₹40',
    issuedAt: '2026-12-10T05:00:00.000Z',
    scratchedAt: '2026-12-10T06:00:00.000Z',
    expiresAt: '2027-01-10T05:00:00.000Z',
    idempotencyKey: 'SC-ACTIVE-40',
  });
  erp.rewardLedger.unshift({
    ledgerId: 'LED-EARN-ACTIVE-40',
    customerId: customer.customerId,
    walletType: 'SCRATCH',
    entryType: 'EARN',
    amount: 40,
    amountPaisa: 4000,
    signedAmount: 40,
    signedAmountPaisa: 4000,
    balanceAfter: 40,
    balanceAfterPaisa: 4000,
    remainingAmount: 40,
    remainingAmountPaisa: 4000,
    cardId: 'SC-ACTIVE-40',
    sourceRef: 'INV-ACTIVE-40',
    status: 'ACTIVE',
    expiresAt: '2027-01-10T05:00:00.000Z',
    reason: 'Scratch card revealed',
    actorUserId: customer.customerId,
    idempotencyKey: 'EARN-SCRATCH:SC-ACTIVE-40',
    createdAt: '2026-12-10T06:00:00.000Z',
  });

  // Add an UNSCRATCHED won card (₹50) that is now past expiry
  const unscratched = {
    cardId: 'SC-UNSCRATCHED-EXP-50',
    customerId: customer.customerId,
    customerName: customer.fullName,
    campaignDate: '2026-11-01',
    status: 'UNSCRATCHED' as const,
    outcome: 'WON' as const,
    prizeAmount: 50,
    prizeAmountPaisa: 5000,
    remainingAmount: 50,
    remainingAmountPaisa: 5000,
    redeemedAmount: 0,
    redeemedAmountPaisa: 0,
    redemptionStatus: 'AVAILABLE' as const,
    message: 'Won ₹50',
    issuedAt: '2026-11-01T05:00:00.000Z',
    expiresAt: '2026-12-01T05:00:00.000Z',
    idempotencyKey: 'SC-UNSCRATCHED-EXP-50',
  };
  erp.scratchCards.unshift(unscratched);

  expireDueScratchCardsForCustomer(erp, customer.customerId, '2026-12-20T08:00:00.000Z', 'SYSTEM_CRON');

  assert.equal(unscratched.status, 'EXPIRED');
  assert.equal(unscratched.redemptionStatus, 'EXPIRED');

  // MUST NOT create any EXPIRY ledger debit for an unscratched card
  const expiryEntries = erp.rewardLedger.filter(
    (e) => e.entryType === 'EXPIRY' && e.cardId === 'SC-UNSCRATCHED-EXP-50'
  );
  assert.equal(expiryEntries.length, 0);

  // Active revealed card balance (₹40) must remain intact
  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 40);

  // Reconciliation must be completely clean
  const rec = runRewardReconciliationJob(erp, { nowIso: '2026-12-20T08:00:00.000Z' });
  assert.equal(rec.issuesFound, 0);
  assert.equal(rec.byType.NEGATIVE_BALANCE || 0, 0);
  assert.equal(rec.byType.LEDGER_CARD_MISMATCH || 0, 0);
  assert.equal(rec.byType.EXPIRY_WITHOUT_EARN || 0, 0);
});

test('R1-1: expired SCRATCHED won card with matching EARN writes EXPIRY debit; without EARN skips debit', () => {
  const { erp, customer } = createStores();

  const scratchedWithEarn = {
    cardId: 'SC-SCR-EARN-30',
    customerId: customer.customerId,
    customerName: customer.fullName,
    campaignDate: '2026-11-01',
    status: 'SCRATCHED' as const,
    outcome: 'WON' as const,
    prizeAmount: 50,
    prizeAmountPaisa: 5000,
    remainingAmount: 30,
    remainingAmountPaisa: 3000,
    redeemedAmount: 20,
    redeemedAmountPaisa: 2000,
    redemptionStatus: 'PARTIALLY_REDEEMED' as const,
    message: 'Won ₹50',
    issuedAt: '2026-11-01T05:00:00.000Z',
    scratchedAt: '2026-11-01T06:00:00.000Z',
    expiresAt: '2026-12-01T05:00:00.000Z',
    idempotencyKey: 'SC-SCR-EARN-30',
  };
  const scratchedWithoutEarn = {
    cardId: 'SC-SCR-NO-EARN-20',
    customerId: customer.customerId,
    customerName: customer.fullName,
    campaignDate: '2026-11-01',
    status: 'SCRATCHED' as const,
    outcome: 'WON' as const,
    prizeAmount: 20,
    prizeAmountPaisa: 2000,
    remainingAmount: 20,
    remainingAmountPaisa: 2000,
    redeemedAmount: 0,
    redeemedAmountPaisa: 0,
    redemptionStatus: 'AVAILABLE' as const,
    message: 'Won ₹20',
    issuedAt: '2026-11-01T05:00:00.000Z',
    scratchedAt: '2026-11-01T06:00:00.000Z',
    expiresAt: '2026-12-01T05:00:00.000Z',
    idempotencyKey: 'SC-SCR-NO-EARN-20',
  };
  erp.scratchCards.unshift(scratchedWithEarn, scratchedWithoutEarn);
  erp.rewardLedger.unshift(
    {
      ledgerId: 'LED-EARN-30',
      customerId: customer.customerId,
      walletType: 'SCRATCH',
      entryType: 'EARN',
      amount: 50,
      amountPaisa: 5000,
      signedAmount: 50,
      signedAmountPaisa: 5000,
      balanceAfter: 50,
      balanceAfterPaisa: 5000,
      cardId: 'SC-SCR-EARN-30',
      sourceRef: 'INV-30',
      status: 'ACTIVE',
      expiresAt: '2026-12-01T05:00:00.000Z',
      reason: 'Scratch revealed',
      actorUserId: customer.customerId,
      idempotencyKey: 'EARN-SCRATCH:SC-SCR-EARN-30',
      createdAt: '2026-11-01T06:00:00.000Z',
    },
    {
      ledgerId: 'LED-RED-20',
      customerId: customer.customerId,
      walletType: 'SCRATCH',
      entryType: 'REDEEM',
      amount: 20,
      amountPaisa: 2000,
      signedAmount: -20,
      signedAmountPaisa: -2000,
      balanceAfter: 30,
      balanceAfterPaisa: 3000,
      invoiceNo: 'INV-RED-1',
      sourceRef: 'INV-RED-1',
      status: 'POSTED',
      reason: 'Redeemed ₹20',
      actorUserId: 'STAFF-1',
      idempotencyKey: 'REDEEM-SCRATCH:INV-RED-1',
      createdAt: '2026-11-05T06:00:00.000Z',
    }
  );

  expireDueScratchCardsForCustomer(erp, customer.customerId, '2026-12-20T08:00:00.000Z', 'SYSTEM_CRON');

  const exp1 = erp.rewardLedger.filter((e) => e.entryType === 'EXPIRY' && e.cardId === 'SC-SCR-EARN-30');
  assert.equal(exp1.length, 1);
  assert.equal(exp1[0].signedAmountPaisa, -3000);

  const exp2 = erp.rewardLedger.filter((e) => e.entryType === 'EXPIRY' && e.cardId === 'SC-SCR-NO-EARN-20');
  assert.equal(exp2.length, 0);

  assert.equal(getWalletBalanceFromLedger(erp, customer.customerId, 'SCRATCH'), 0);
  const rec = runRewardReconciliationJob(erp, { nowIso: '2026-12-20T08:00:00.000Z' });
  assert.equal(rec.issuesFound, 0);
});

test('R1-1: reconciliation flags any EXPIRY ledger entry with no matching EARN', () => {
  const { erp, customer } = createStores();
  erp.rewardLedger.unshift({
    ledgerId: 'LED-ORPHAN-EXP',
    customerId: customer.customerId,
    walletType: 'SCRATCH',
    entryType: 'EXPIRY',
    amount: 25,
    amountPaisa: 2500,
    signedAmount: -25,
    signedAmountPaisa: -2500,
    balanceAfter: 0,
    balanceAfterPaisa: 0,
    cardId: 'SC-GHOST-1',
    sourceRef: 'SC-GHOST-1',
    status: 'EXPIRED',
    expiresAt: '2026-12-01T00:00:00.000Z',
    reason: 'Legacy orphan expiry without EARN',
    actorUserId: 'SYSTEM',
    idempotencyKey: 'EXPIRY:SC-GHOST-1',
    createdAt: '2026-12-02T00:00:00.000Z',
  });

  const rec = runRewardReconciliationJob(erp, { nowIso: '2026-12-20T08:00:00.000Z' });
  assert.ok((rec.byType.EXPIRY_WITHOUT_EARN || 0) >= 1);
  const ex = erp.rewardExceptions.find((e) => e.type === 'EXPIRY_WITHOUT_EARN' && e.ledgerId === 'LED-ORPHAN-EXP');
  assert.ok(ex);
});
