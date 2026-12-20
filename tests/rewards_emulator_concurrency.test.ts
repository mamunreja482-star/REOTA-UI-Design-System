/**
 * STEP R2: Real-Firestore Emulator Concurrency Verification (Multi-Process).
 *
 * - Runs against the REAL local Firestore Emulator ONLY (FIRESTORE_EMULATOR_HOST).
 * - Uses synthetic project ID "demo-mun-erp" (never production credentials or data).
 * - Spawns TWO separate OS processes (Worker A & Worker B), each running a real
 *   createApp() + ErpStore + in-process rewardMutex against the SAME emulator.
 * - Fires N >= 20 parallel requests via Promise.all across both instances.
 * - Verifies Firestore-persisted documents directly and runs runRewardReconciliationJob()
 *   on a freshly hydrated ErpStore after every scenario.
 *
 * NOTE: No silent patches or relaxed assertions. If a race fails cross-instance,
 * the test fails loudly and prints the exact persisted Firestore state.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import * as esbuild from 'esbuild';
import { initializeApp, deleteApp, getApps, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { fromPaiseInt, readPaisaField, toPaiseInt } from '../shared/money.js';
import type {
  ReferralEarningRecord,
  RewardCampaignSettings,
  RewardLedgerEntry,
  ScratchCardRecord,
} from '../shared/rewardsTypes.js';
import { getTodayIstDateStr } from '../server/rewardsService.js';

const PROJECT_ID = 'demo-mun-erp';
const EMU_HOST = String(process.env.FIRESTORE_EMULATOR_HOST || '').trim();
const CONCURRENCY = 20;

const SHARED_ENV: Record<string, string> = {
  NODE_ENV: 'development',
  FIREBASE_PROJECT_ID: PROJECT_ID,
  GOOGLE_CLOUD_PROJECT: PROJECT_ID,
  FIREBASE_DATABASE_ID: '(default)',
  ALLOW_SANDBOX_OTP: 'true',
  SESSION_SECRET: 'r2-emu-session-secret-2026-test-only',
  DATA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  TOTP_ENCRYPTION_KEY: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  RECOVERY_CODE_HMAC_KEY: 'r2-emu-recovery-hmac-key-2026',
  BACKUP_MASTER_KEY: 'r2-emu-backup-master-key-2026',
};

interface WorkerProc {
  proc: ChildProcess;
  baseUrl: string;
  pid: number;
  stop: () => Promise<void>;
}

const CUSTOMER_ID = 'CUST-R2-001';
const REFERRER_ID = 'CUST-R2-REF-001';
const FUTURE_ISO = new Date(Date.now() + 30 * 86_400_000).toISOString();
const NOW_ISO = new Date().toISOString();
const TODAY_IST = getTodayIstDateStr();

let bundledWorkerPath: string | null = null;
let adminApp: App | null = null;
let firestore: Firestore | null = null;
let workerA: WorkerProc | null = null;
let workerB: WorkerProc | null = null;

async function ensureWorkerBundle(): Promise<string> {
  if (bundledWorkerPath && fs.existsSync(bundledWorkerPath)) {
    return bundledWorkerPath;
  }
  const outPath = path.join(os.tmpdir(), `mun-r2-worker-${process.pid}.cjs`);
  await esbuild.build({
    entryPoints: ['tests/rewards_emulator_worker.ts'],
    outfile: outPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    packages: 'external',
  });
  bundledWorkerPath = outPath;
  return outPath;
}

async function spawnWorker(): Promise<WorkerProc> {
  const workerFile = await ensureWorkerBundle();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...SHARED_ENV,
    FIRESTORE_EMULATOR_HOST: EMU_HOST,
    NODE_PATH: path.join(process.cwd(), 'node_modules'),
  };
  delete env.NODE_TEST_CONTEXT;

  const proc = spawn(process.execPath, [workerFile], {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  proc.stderr?.on('data', (chunk) => {
    stderrBuf += String(chunk);
  });

  const info = await new Promise<{ baseUrl: string; pid: number }>((resolve, reject) => {
    let stdoutBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`R2 worker boot timeout. stderr=${stderrBuf} stdout=${stdoutBuf}`));
    }, 30000);

    const onExit = (code: number | null) => {
      clearTimeout(timer);
      reject(new Error(`R2 worker exited early (${code}). stderr=${stderrBuf}`));
    };
    proc.once('exit', onExit);

    proc.stdout?.on('data', (chunk) => {
      stdoutBuf += String(chunk);
      const line = stdoutBuf.split('\n').find((l) => l.startsWith('R2_WORKER_READY '));
      if (line) {
        clearTimeout(timer);
        proc.removeListener('exit', onExit);
        resolve(JSON.parse(line.slice('R2_WORKER_READY '.length)));
      }
    });
  });

  return {
    proc,
    baseUrl: info.baseUrl,
    pid: info.pid,
    stop: async () => {
      if (proc.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            try {
              proc.kill('SIGKILL');
            } catch {
              // ignore
            }
            resolve();
          }, 2000);
          proc.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          try {
            proc.kill('SIGTERM');
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      }
      proc.stdout?.destroy();
      proc.stderr?.destroy();
    },
  };
}

async function clearEmulator(): Promise<void> {
  assert.ok(EMU_HOST, 'FIRESTORE_EMULATOR_HOST must be set');
  const res = await fetch(
    `http://${EMU_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: 'DELETE' }
  );
  assert.equal(res.ok, true, `Failed clearing emulator docs: HTTP ${res.status}`);
}

async function postWorker(worker: WorkerProc, urlPath: string, body: Record<string, unknown> = {}) {
  const res = await fetch(`${worker.baseUrl}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  return { status: res.status, body: json };
}

function makeDefaultSettings(overrides: Partial<RewardCampaignSettings> = {}): RewardCampaignSettings {
  return {
    settingId: 'default',
    feedbackEnabled: true,
    scratchEnabled: true,
    referralEnabled: true,
    dailyPoolAmount: 500,
    dailyPoolAmountPaisa: 50000,
    prizeTiers: [
      { id: 'T25', label: '₹25 Prize', amount: 25, amountPaisa: 2500, count: 4 },
      { id: 'T50', label: '₹50 Prize', amount: 50, amountPaisa: 5000, count: 2 },
    ],
    consolationPoolSlots: 0,
    consolationMessage: 'Better luck next time!',
    scratchExpiryDays: 30,
    minInvoiceAmount: 1,
    maxDiscountPerInvoice: null,
    maxDiscountPerInvoicePaisa: null,
    maxRedemptionPercent: 100,
    eligibleServiceIds: 'ALL',
    allowStacking: true,
    allowPartialRedemption: true,
    applyMode: 'MANUAL',
    referralRateType: 'FIXED',
    referralRateValue: 20,
    referralFixedValuePaisa: 2000,
    referralRateEffectiveDate: TODAY_IST,
    referralRatePolicy: 'FUTURE_ONLY',
    manualAdjustApprovalThreshold: 10000,
    requireApprovalBelowThreshold: false,
    allowManagerSubmitAdjustment: false,
    paused: false,
    updatedAt: NOW_ISO,
    updatedBy: 'MC2627110001',
    ...overrides,
  };
}

async function seedCustomersAndSettings(settingsOverrides: Partial<RewardCampaignSettings> = {}) {
  assert.ok(firestore);
  await clearEmulator();
  const baseCustomer = {
    fullName: 'R2 Concurrency Citizen',
    mobile: '9800000001',
    whatsapp: '9800000001',
    email: 'r2.citizen@example.local',
    status: 'Active',
    verificationStatus: 'Verified',
    country: 'India',
    district: 'Murshidabad',
    village: 'Domkal',
    consents: [],
    consentHistory: [],
    notesAndFollowUps: [],
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    createdBy: 'MC2627110001',
  };
  await Promise.all([
    firestore.collection('rewardSettings').doc('default').set(makeDefaultSettings(settingsOverrides)),
    firestore.collection('customers').doc(CUSTOMER_ID).set({
      ...baseCustomer,
      customerId: CUSTOMER_ID,
      referredByCustomerId: REFERRER_ID,
    }),
    firestore.collection('customers').doc(REFERRER_ID).set({
      ...baseCustomer,
      customerId: REFERRER_ID,
      fullName: 'R2 Referrer Citizen',
      mobile: '9800000002',
      whatsapp: '9800000002',
      email: 'r2.referrer@example.local',
    }),
  ]);
}

async function hydrateBothWorkers() {
  assert.ok(workerA && workerB);
  const [ha, hb] = await Promise.all([
    postWorker(workerA, '/__test/hydrate'),
    postWorker(workerB, '/__test/hydrate'),
  ]);
  assert.equal(ha.status, 200, `Worker A hydrate failed: ${JSON.stringify(ha.body)}`);
  assert.equal(hb.status, 200, `Worker B hydrate failed: ${JSON.stringify(hb.body)}`);
}

async function readFirestoreRewardState() {
  assert.ok(firestore);
  const [cardsSnap, ledgerSnap, refSnap] = await Promise.all([
    firestore.collection('rewardScratchCards').get(),
    firestore.collection('rewardLedger').get(),
    firestore.collection('rewardReferralEarnings').get(),
  ]);
  return {
    cards: cardsSnap.docs.map((d) => d.data() as ScratchCardRecord),
    ledger: ledgerSnap.docs.map((d) => d.data() as RewardLedgerEntry),
    referrals: refSnap.docs.map((d) => d.data() as ReferralEarningRecord),
  };
}

async function assertLedgerMatchesCardsAndReconcilesClean(label: string, customerId = CUSTOMER_ID) {
  assert.ok(workerA);
  const { cards, ledger } = await readFirestoreRewardState();

  const scratchLedgerPaisa = ledger
    .filter((e) => e.customerId === customerId && e.walletType === 'SCRATCH' && e.status !== 'PENDING')
    .reduce((acc, e) => acc + readPaisaField(e.signedAmountPaisa, e.signedAmount), 0);

  const nowMs = Date.now();
  const activeCardsPaisa = cards
    .filter(
      (c) =>
        c.customerId === customerId &&
        c.status === 'SCRATCHED' &&
        c.outcome === 'WON' &&
        readPaisaField(c.remainingAmountPaisa, c.remainingAmount) > 0 &&
        Date.parse(c.expiresAt) > nowMs
    )
    .reduce((acc, c) => acc + readPaisaField(c.remainingAmountPaisa, c.remainingAmount), 0);

  assert.ok(
    scratchLedgerPaisa >= 0,
    `${label}: SCRATCH ledger sum went negative (${fromPaiseInt(scratchLedgerPaisa)})`
  );
  assert.equal(
    scratchLedgerPaisa,
    activeCardsPaisa,
    `${label}: SCRATCH ledger sum (${fromPaiseInt(scratchLedgerPaisa)}) !== active card remaining sum (${fromPaiseInt(activeCardsPaisa)})`
  );

  // Run reconciliation on a freshly hydrated store loaded directly from Firestore Emulator
  const rec = await postWorker(workerA, '/__test/reconcile', {});
  assert.equal(rec.status, 200, `${label}: reconcile HTTP failed: ${JSON.stringify(rec.body)}`);
  assert.equal(
    rec.body.summary.issuesFound,
    0,
    `${label}: runRewardReconciliationJob found ${rec.body.summary.issuesFound} issue(s): ${JSON.stringify(rec.body.exceptions)}`
  );
}

function pickWorker(i: number): WorkerProc {
  assert.ok(workerA && workerB);
  return i % 2 === 0 ? workerA : workerB;
}

if (EMU_HOST) {
  before(async () => {
    adminApp = initializeApp({ projectId: PROJECT_ID }, 'r2-concurrency-verifier');
    firestore = getFirestore(adminApp);
    await clearEmulator();
    workerA = await spawnWorker();
    workerB = await spawnWorker();
    assert.notEqual(workerA.pid, workerB.pid, 'Worker A and Worker B MUST be distinct OS processes');

    // Confirm both real createApp() instances are connected to the emulator (not production)
    const [healthA, healthB] = await Promise.all([
      fetch(`${workerA.baseUrl}/api/health`).then((r) => r.json() as Promise<any>),
      fetch(`${workerB.baseUrl}/api/health`).then((r) => r.json() as Promise<any>),
    ]);
    assert.equal(healthA?.data?.firebaseProjectId, PROJECT_ID);
    assert.equal(healthB?.data?.firebaseProjectId, PROJECT_ID);
    assert.equal(healthA?.data?.firebaseAdminInitialized, true);
    assert.equal(healthB?.data?.firebaseAdminInitialized, true);
  });

  after(async () => {
    await Promise.all([workerA?.stop(), workerB?.stop()]);
    if (bundledWorkerPath) {
      fs.rmSync(bundledWorkerPath, { force: true });
    }
    for (const appInst of getApps()) {
      await deleteApp(appInst).catch(() => {});
    }
  });
}

test(
  'R2-1: Same scratch card reveal sent 20x across 2 processes -> exactly 1 EARN credit',
  { skip: !EMU_HOST },
  async () => {
    await seedCustomersAndSettings();
    const cardId = 'SC-R2-REVEAL-001';
    const card: ScratchCardRecord = {
      cardId,
      customerId: CUSTOMER_ID,
      customerName: 'R2 Concurrency Citizen',
      invoiceNo: 'INV-R2-REV-1',
      serviceName: 'PAN Card',
      campaignDate: TODAY_IST,
      status: 'UNSCRATCHED',
      outcome: 'WON',
      prizeAmount: 50,
      prizeAmountPaisa: 5000,
      remainingAmount: 50,
      remainingAmountPaisa: 5000,
      redeemedAmount: 0,
      redeemedAmountPaisa: 0,
      redemptionStatus: 'AVAILABLE',
      message: 'Won ₹50',
      issuedAt: NOW_ISO,
      scratchedAt: null,
      expiresAt: FUTURE_ISO,
      idempotencyKey: 'SCRATCH-CARD:INV-R2-REV-1',
    };
    await firestore!.collection('rewardScratchCards').doc(cardId).set(card);
    await hydrateBothWorkers();

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        postWorker(pickWorker(i), '/__test/reveal', { cardId, actorUserId: `R2-ACTOR-${i}` })
      )
    );
    const okCount = results.filter((r) => r.status === 200).length;
    assert.equal(okCount, CONCURRENCY, `Expected all 20 reveal calls to succeed idempotently, got ${okCount}`);

    const { ledger, cards } = await readFirestoreRewardState();
    const earnEntries = ledger.filter((e) => e.entryType === 'EARN' && e.cardId === cardId);
    assert.equal(earnEntries.length, 1, `Expected exactly 1 EARN credit doc, got ${earnEntries.length}`);
    assert.equal(readPaisaField(earnEntries[0].signedAmountPaisa, earnEntries[0].signedAmount), 5000);
    assert.equal(cards.find((c) => c.cardId === cardId)?.status, 'SCRATCHED');

    // Note: checks whether both processes claimed newlyScratched=true
    const newlyScratchedCount = results.filter((r) => r.body?.result?.newlyScratched === true).length;
    assert.equal(
      newlyScratchedCount,
      1,
      `Expected exactly 1 process to report newlyScratched=true, got ${newlyScratchedCount}`
    );

    await assertLedgerMatchesCardsAndReconcilesClean('R2-1');
  }
);

test(
  'R2-2: Same invoice redeemed 20x across 2 processes -> exactly 1 REDEEM debit',
  { skip: !EMU_HOST },
  async () => {
    await seedCustomersAndSettings();
    const cardId = 'SC-R2-REDEEM-SAME-001';
    await Promise.all([
      firestore!.collection('rewardScratchCards').doc(cardId).set({
        cardId,
        customerId: CUSTOMER_ID,
        customerName: 'R2 Concurrency Citizen',
        invoiceNo: 'INV-R2-SRC-1',
        serviceName: 'PAN Card',
        campaignDate: TODAY_IST,
        status: 'SCRATCHED',
        outcome: 'WON',
        prizeAmount: 100,
        prizeAmountPaisa: 10000,
        remainingAmount: 100,
        remainingAmountPaisa: 10000,
        redeemedAmount: 0,
        redeemedAmountPaisa: 0,
        redemptionStatus: 'AVAILABLE',
        message: 'Won ₹100',
        issuedAt: NOW_ISO,
        scratchedAt: NOW_ISO,
        expiresAt: FUTURE_ISO,
        idempotencyKey: 'SCRATCH-CARD:INV-R2-SRC-1',
      }),
      firestore!.collection('rewardLedger').doc('LED-R2-SEED-EARN-1').set({
        ledgerId: 'LED-R2-SEED-EARN-1',
        customerId: CUSTOMER_ID,
        walletType: 'SCRATCH',
        entryType: 'EARN',
        amount: 100,
        amountPaisa: 10000,
        signedAmount: 100,
        signedAmountPaisa: 10000,
        balanceAfter: 100,
        balanceAfterPaisa: 10000,
        sourceRef: 'INV-R2-SRC-1',
        cardId,
        status: 'ACTIVE',
        reason: 'Seed earn ₹100',
        actorUserId: 'SYSTEM',
        idempotencyKey: `EARN-SCRATCH:${cardId}`,
        createdAt: NOW_ISO,
      }),
    ]);
    await hydrateBothWorkers();

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        postWorker(pickWorker(i), '/__test/redeem', {
          customerId: CUSTOMER_ID,
          invoiceRef: 'INV-R2-REDEEM-DUP',
          invoiceNo: 'INV-R2-REDEEM-DUP',
          scratchDiscountAmount: 40,
          referralDiscountAmount: 0,
          actorUserId: `R2-ACTOR-${i}`,
        })
      )
    );
    const okCount = results.filter((r) => r.status === 200).length;
    assert.equal(okCount, CONCURRENCY, `Expected idempotent success on all 20 calls, got ${okCount}`);

    const { ledger, cards } = await readFirestoreRewardState();
    const redeemEntries = ledger.filter((e) => e.entryType === 'REDEEM' && e.sourceRef === 'INV-R2-REDEEM-DUP');
    assert.equal(redeemEntries.length, 1, `Expected exactly 1 REDEEM debit doc, got ${redeemEntries.length}`);
    assert.equal(readPaisaField(redeemEntries[0].signedAmountPaisa, redeemEntries[0].signedAmount), -4000);
    assert.equal(readPaisaField(cards[0].remainingAmountPaisa, cards[0].remainingAmount), 6000);

    await assertLedgerMatchesCardsAndReconcilesClean('R2-2');
  }
);

test(
  'R2-3: 20 different invoices competing for one ₹100 wallet across 2 processes -> total debited <= ₹100',
  { skip: !EMU_HOST },
  async () => {
    await seedCustomersAndSettings();
    const cardId = 'SC-R2-RACE-WALLET-001';
    await Promise.all([
      firestore!.collection('rewardScratchCards').doc(cardId).set({
        cardId,
        customerId: CUSTOMER_ID,
        customerName: 'R2 Concurrency Citizen',
        invoiceNo: 'INV-R2-WALLET-SRC',
        serviceName: 'Passport',
        campaignDate: TODAY_IST,
        status: 'SCRATCHED',
        outcome: 'WON',
        prizeAmount: 100,
        prizeAmountPaisa: 10000,
        remainingAmount: 100,
        remainingAmountPaisa: 10000,
        redeemedAmount: 0,
        redeemedAmountPaisa: 0,
        redemptionStatus: 'AVAILABLE',
        message: 'Won ₹100',
        issuedAt: NOW_ISO,
        scratchedAt: NOW_ISO,
        expiresAt: FUTURE_ISO,
        idempotencyKey: 'SCRATCH-CARD:INV-R2-WALLET-SRC',
      }),
      firestore!.collection('rewardLedger').doc('LED-R2-WALLET-SEED').set({
        ledgerId: 'LED-R2-WALLET-SEED',
        customerId: CUSTOMER_ID,
        walletType: 'SCRATCH',
        entryType: 'EARN',
        amount: 100,
        amountPaisa: 10000,
        signedAmount: 100,
        signedAmountPaisa: 10000,
        balanceAfter: 100,
        balanceAfterPaisa: 10000,
        sourceRef: 'INV-R2-WALLET-SRC',
        cardId,
        status: 'ACTIVE',
        reason: 'Seed earn ₹100',
        actorUserId: 'SYSTEM',
        idempotencyKey: `EARN-SCRATCH:${cardId}`,
        createdAt: NOW_ISO,
      }),
    ]);
    await hydrateBothWorkers();

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        postWorker(pickWorker(i), '/__test/redeem', {
          customerId: CUSTOMER_ID,
          invoiceRef: `INV-R2-COMPETE-${i}`,
          invoiceNo: `INV-R2-COMPETE-${i}`,
          scratchDiscountAmount: 25,
          referralDiscountAmount: 0,
          actorUserId: `R2-ACTOR-${i}`,
        })
      )
    );

    const succeeded = results.filter((r) => r.status === 200);
    const { ledger } = await readFirestoreRewardState();
    const totalDebitedPaisa = ledger
      .filter((e) => e.entryType === 'REDEEM' && e.customerId === CUSTOMER_ID)
      .reduce((acc, e) => acc + Math.abs(readPaisaField(e.signedAmountPaisa, e.signedAmount)), 0);

    assert.ok(
      totalDebitedPaisa <= 10000,
      `OVER-DEBIT DETECTED! 20 competing ₹25 invoices debited ₹${fromPaiseInt(totalDebitedPaisa)} from ₹100 wallet (succeeded=${succeeded.length})`
    );

    await assertLedgerMatchesCardsAndReconcilesClean('R2-3');
  }
);

test(
  'R2-4: Daily pool/budget allocation under 20 parallel card issues across 2 processes -> never over-allocated',
  { skip: !EMU_HOST },
  async () => {
    // Tight ₹50 pool with 2 × ₹25 prize tiers and 0 consolation slots: max 2 winners / ₹50 total.
    await seedCustomersAndSettings({
      dailyPoolAmount: 50,
      dailyPoolAmountPaisa: 5000,
      prizeTiers: [{ id: 'T25', label: '₹25 Prize', amount: 25, amountPaisa: 2500, count: 2 }],
      consolationPoolSlots: 0,
    });
    await hydrateBothWorkers();

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        postWorker(pickWorker(i), '/__test/issue', {
          customerId: CUSTOMER_ID,
          invoiceRef: `INV-R2-POOL-${i}`,
          invoiceNo: `INV-R2-POOL-${i}`,
          serviceIds: ['SRV-1'],
          serviceName: 'PAN Card',
          invoiceNetAmount: 200,
          actorUserId: `R2-ACTOR-${i}`,
        })
      )
    );
    const okCount = results.filter((r) => r.status === 200).length;
    assert.equal(okCount, CONCURRENCY, `Expected 20 card issue calls to return 200, got ${okCount}`);

    const { cards } = await readFirestoreRewardState();
    const wonCards = cards.filter((c) => c.campaignDate === TODAY_IST && c.outcome === 'WON' && c.status !== 'REVERSED');
    const allocatedPaisa = wonCards.reduce(
      (acc, c) => acc + readPaisaField(c.prizeAmountPaisa, c.prizeAmount),
      0
    );

    assert.ok(
      allocatedPaisa <= 5000,
      `POOL OVER-ALLOCATED! ${wonCards.length} winning cards allocated ₹${fromPaiseInt(allocatedPaisa)} against ₹50 daily pool`
    );

    await assertLedgerMatchesCardsAndReconcilesClean('R2-4');
  }
);

test(
  'R2-5: Same manual-adjust idempotency key sent 20x across 2 processes -> exactly 1 adjustment',
  { skip: !EMU_HOST },
  async () => {
    await seedCustomersAndSettings();
    await hydrateBothWorkers();

    const idemKey = 'R2-MANUAL-ADJ-SAME-KEY';
    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        postWorker(pickWorker(i), '/__test/adjust', {
          customerId: CUSTOMER_ID,
          walletType: 'SCRATCH',
          direction: 'CREDIT',
          amount: 35,
          reason: 'R2 idempotency concurrency test',
          actorUserId: 'MC2627110001',
          approvedBy: 'MC2627110001',
          idempotencyKey: idemKey,
        })
      )
    );
    const okCount = results.filter((r) => r.status === 200).length;
    assert.equal(okCount, CONCURRENCY, `Expected all 20 adjust calls to succeed, got ${okCount}`);

    const { ledger, cards } = await readFirestoreRewardState();
    const adjLedgers = ledger.filter((e) => e.idempotencyKey === `MANUAL-ADJ:${idemKey}`);
    const adjCards = cards.filter((c) => c.idempotencyKey === `SC-ADJ:${idemKey}`);
    assert.equal(adjLedgers.length, 1, `Expected exactly 1 adjustment ledger doc, got ${adjLedgers.length}`);
    assert.equal(adjCards.length, 1, `Expected exactly 1 adjustment scratch card doc, got ${adjCards.length}`);

    const nonReplayedCount = results.filter((r) => r.body?.result?.replayed === false).length;
    assert.equal(
      nonReplayedCount,
      1,
      `Expected exactly 1 process to report replayed=false, got ${nonReplayedCount}`
    );

    await assertLedgerMatchesCardsAndReconcilesClean('R2-5');
  }
);

test(
  'R2-6: Same refund request (reverseRewardsForInvoice) sent 20x across 2 processes -> exactly 1 reversal',
  { skip: !EMU_HOST },
  async () => {
    await seedCustomersAndSettings();
    const cardId = 'SC-R2-REFUND-SRC-001';
    const redeemLedgerId = 'LED-R2-REFUND-REDEEM-1';
    await Promise.all([
      firestore!.collection('rewardScratchCards').doc(cardId).set({
        cardId,
        customerId: CUSTOMER_ID,
        customerName: 'R2 Concurrency Citizen',
        invoiceNo: 'INV-R2-ORIG',
        serviceName: 'PAN Card',
        campaignDate: TODAY_IST,
        status: 'SCRATCHED',
        outcome: 'WON',
        prizeAmount: 80,
        prizeAmountPaisa: 8000,
        remainingAmount: 30,
        remainingAmountPaisa: 3000,
        redeemedAmount: 50,
        redeemedAmountPaisa: 5000,
        redemptionStatus: 'PARTIALLY_REDEEMED',
        message: 'Won ₹80',
        issuedAt: NOW_ISO,
        scratchedAt: NOW_ISO,
        expiresAt: FUTURE_ISO,
        idempotencyKey: 'SCRATCH-CARD:INV-R2-ORIG',
      }),
      firestore!.collection('rewardLedger').doc('LED-R2-REFUND-EARN-1').set({
        ledgerId: 'LED-R2-REFUND-EARN-1',
        customerId: CUSTOMER_ID,
        walletType: 'SCRATCH',
        entryType: 'EARN',
        amount: 80,
        amountPaisa: 8000,
        signedAmount: 80,
        signedAmountPaisa: 8000,
        balanceAfter: 80,
        balanceAfterPaisa: 8000,
        sourceRef: 'INV-R2-ORIG',
        cardId,
        status: 'ACTIVE',
        reason: 'Seed earn ₹80',
        actorUserId: 'SYSTEM',
        idempotencyKey: `EARN-SCRATCH:${cardId}`,
        createdAt: NOW_ISO,
      }),
      firestore!.collection('rewardLedger').doc(redeemLedgerId).set({
        ledgerId: redeemLedgerId,
        customerId: CUSTOMER_ID,
        walletType: 'SCRATCH',
        entryType: 'REDEEM',
        amount: 50,
        amountPaisa: 5000,
        signedAmount: -50,
        signedAmountPaisa: -5000,
        balanceAfter: 30,
        balanceAfterPaisa: 3000,
        sourceRef: 'INV-R2-TO-REFUND',
        invoiceNo: 'INV-R2-TO-REFUND',
        cardAllocations: [{ cardId, amount: 50, amountPaisa: 5000 }],
        status: 'POSTED',
        reason: 'Redeemed ₹50 on INV-R2-TO-REFUND',
        actorUserId: 'SYSTEM',
        idempotencyKey: 'REDEEM-SCRATCH:INV-R2-TO-REFUND',
        createdAt: NOW_ISO,
      }),
    ]);
    await hydrateBothWorkers();

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        postWorker(pickWorker(i), '/__test/reverse', {
          invoiceRef: 'INV-R2-TO-REFUND',
          reason: 'R2 duplicate refund stress test',
          actorUserId: `R2-ACTOR-${i}`,
        })
      )
    );
    const okCount = results.filter((r) => r.status === 200).length;
    assert.equal(okCount, CONCURRENCY, `Expected all 20 refund reversal calls to return 200, got ${okCount}`);

    const { ledger, cards } = await readFirestoreRewardState();
    const revEntries = ledger.filter((e) => e.idempotencyKey === `REDEEM-REV:${redeemLedgerId}`);
    assert.equal(revEntries.length, 1, `Expected exactly 1 reversal ledger entry, got ${revEntries.length}`);
    const restoredCard = cards.find((c) => c.cardId === cardId)!;
    assert.equal(
      readPaisaField(restoredCard.remainingAmountPaisa, restoredCard.remainingAmount),
      8000,
      `Card remainingAmount must restore to exact ₹80 (8000p), got ${restoredCard.remainingAmount}`
    );

    await assertLedgerMatchesCardsAndReconcilesClean('R2-6');
  }
);
