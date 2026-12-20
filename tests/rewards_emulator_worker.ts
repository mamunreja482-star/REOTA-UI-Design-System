/**
 * Isolated OS-process worker for STEP R2 real-Firestore emulator concurrency tests.
 *
 * SAFETY:
 * - Refuses to start unless FIRESTORE_EMULATOR_HOST is explicitly set.
 * - Refuses to target production project "appmuncomputerorg".
 * - Mounts the real createApp() Express server with its own ErpStore / rewardMutex
 *   and calls the real server/rewardsService.ts functions backed by commitDirectOpsAtomic().
 * - Test control endpoints (/__test/*) exist ONLY in this test worker, never in server/app.ts.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createApp } from '../server/app.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { FinanceStore } from '../server/finance/financeStore.js';
import { ReportStore } from '../server/reports/reportStore.js';
import { Phase08Store } from '../server/phase08/phase08Store.js';
import { CscStore } from '../server/cscStore.js';
import { AnnapurnaStore } from '../server/annapurnaStore.js';
import { QaStore } from '../server/phase09/qaStore.js';
import {
  getFirebaseAdminFirestore,
  preloadFirebaseAdminModules,
} from '../server/firebaseAdminDb.js';
import { hydrateAllStoresFromFirestore, type StoreBundle } from '../server/firestoreRepo.js';
import {
  issueScratchCardForInvoice,
  manualAdjustCustomerWalletWithMeta,
  redeemRewardsForInvoice,
  revealScratchCard,
  reverseRewardsForInvoice,
} from '../server/rewardsService.js';
import { runRewardReconciliationJob } from '../server/rewardsControls.js';

const EMU_HOST = String(process.env.FIRESTORE_EMULATOR_HOST || '').trim();
const PROJECT_ID = String(process.env.FIREBASE_PROJECT_ID || '').trim();

if (!EMU_HOST) {
  console.error('[rewards_emulator_worker] FATAL: FIRESTORE_EMULATOR_HOST is required.');
  process.exit(2);
}
if (!PROJECT_ID || PROJECT_ID === 'appmuncomputerorg') {
  console.error(`[rewards_emulator_worker] FATAL: unsafe FIREBASE_PROJECT_ID "${PROJECT_ID}".`);
  process.exit(2);
}

async function hydrateRewardsStateOnly(bundle: StoreBundle): Promise<void> {
  const erp = bundle.erpStore;
  erp.scratchCards = [];
  erp.rewardLedger = [];
  erp.referralEarnings = [];
  erp.campaignAuditLogs = [];
  erp.rewardExceptions = [];
  erp.rewardAdjustmentRequests = [];
  erp.rewardDailyPools.clear();
  erp.rewardWalletGuards.clear();
  erp.customers = erp.customers.filter((c) => !c.customerId.startsWith('CUST-R2-'));

  await hydrateAllStoresFromFirestore(bundle, {
    includeDeferredArchives: false,
    authoritativeCloudOverwrite: true,
  });

  // Also ensure the emulator-seeded rewardSettings/default & test customers are explicitly synced
  const firestore = getFirebaseAdminFirestore();
  if (!firestore) {
    throw new Error('Firebase Admin Firestore instance unavailable inside emulator worker.');
  }
  const [settingsSnap, custSnap, cardSnap, ledgerSnap, refSnap] = await Promise.all([
    firestore.collection('rewardSettings').doc('default').get(),
    firestore.collection('customers').get(),
    firestore.collection('rewardScratchCards').get(),
    firestore.collection('rewardLedger').get(),
    firestore.collection('rewardReferralEarnings').get(),
  ]);
  if (settingsSnap.exists) {
    erp.rewardCampaignSettings = settingsSnap.data() as typeof erp.rewardCampaignSettings;
  }
  const loadedCustomers = custSnap.docs.map((d) => d.data() as (typeof erp.customers)[number]);
  if (loadedCustomers.length > 0) {
    const existingIds = new Set(erp.customers.map((c) => c.customerId));
    for (const c of loadedCustomers) {
      if (existingIds.has(c.customerId)) {
        const idx = erp.customers.findIndex((x) => x.customerId === c.customerId);
        if (idx >= 0) erp.customers[idx] = c;
      } else {
        erp.customers.push(c);
      }
    }
  }
  erp.scratchCards = cardSnap.docs.map((d) => d.data() as (typeof erp.scratchCards)[number]);
  erp.rewardLedger = ledgerSnap.docs.map((d) => d.data() as (typeof erp.rewardLedger)[number]);
  erp.referralEarnings = refSnap.docs.map((d) => d.data() as (typeof erp.referralEarnings)[number]);
}

async function main() {
  const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mun-r2-worker-'));
  const store = new SecurityStore();
  const phase03Store = new Phase03Store(store);
  const erpStore = new ErpStore(store, phase03Store);
  const financeStore = new FinanceStore(store, phase03Store, erpStore);
  const reportStore = new ReportStore();
  const cscStore = new CscStore();
  const annapurnaStore = new AnnapurnaStore();
  const qaStore = new QaStore();
  const phase08Store = new Phase08Store(store, phase03Store, erpStore, financeStore, reportStore, {
    cscStore,
    annapurnaStore,
    primaryBackupDir: path.join(tmpBackupDir, 'primary'),
    secondaryBackupDir: path.join(tmpBackupDir, 'secondary'),
    offsiteBackupDir: path.join(tmpBackupDir, 'offsite'),
  });

  const bundle: StoreBundle = {
    securityStore: store,
    phase03Store,
    erpStore,
    cscStore,
    annapurnaStore,
    financeStore,
    reportStore,
    phase08Store,
    qaStore,
  };

  await preloadFirebaseAdminModules();
  await hydrateRewardsStateOnly(bundle);

  const realApp = createApp(store, {
    enableRateLimit: false,
    enableBackupScheduler: false,
    enableReportScheduler: false,
    phase03Store,
    erpStore,
    financeStore,
    reportStore,
    phase08Store,
    cscStore,
    annapurnaStore,
    qaStore,
  });

  // Wrap realApp with test-only local RPC endpoints so tests hit real rewardsService code
  // without modifying server/app.ts or bypassing authentication in production routes.
  const hostApp = express();
  hostApp.use(express.json({ limit: '2mb' }));

  hostApp.post('/__test/hydrate', async (_req, res) => {
    try {
      await hydrateRewardsStateOnly(bundle);
      return res.json({
        ok: true,
        pid: process.pid,
        cards: erpStore.scratchCards.length,
        ledger: erpStore.rewardLedger.length,
        referrals: erpStore.referralEarnings.length,
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  hostApp.post('/__test/reveal', async (req, res) => {
    try {
      const result = await revealScratchCard(
        erpStore,
        String(req.body?.cardId || ''),
        String(req.body?.actorUserId || 'R2_ACTOR')
      );
      return res.json({ ok: true, pid: process.pid, result });
    } catch (err) {
      return res.status(422).json({ ok: false, pid: process.pid, error: err instanceof Error ? err.message : String(err) });
    }
  });

  hostApp.post('/__test/redeem', async (req, res) => {
    try {
      const result = await redeemRewardsForInvoice(erpStore, req.body);
      return res.json({ ok: true, pid: process.pid, result });
    } catch (err) {
      return res.status(422).json({ ok: false, pid: process.pid, error: err instanceof Error ? err.message : String(err) });
    }
  });

  hostApp.post('/__test/issue', async (req, res) => {
    try {
      const result = await issueScratchCardForInvoice(erpStore, req.body);
      return res.json({ ok: true, pid: process.pid, result });
    } catch (err) {
      return res.status(422).json({ ok: false, pid: process.pid, error: err instanceof Error ? err.message : String(err) });
    }
  });

  hostApp.post('/__test/adjust', async (req, res) => {
    try {
      const result = await manualAdjustCustomerWalletWithMeta(erpStore, req.body);
      return res.json({ ok: true, pid: process.pid, result });
    } catch (err) {
      return res.status(422).json({ ok: false, pid: process.pid, error: err instanceof Error ? err.message : String(err) });
    }
  });

  hostApp.post('/__test/reverse', async (req, res) => {
    try {
      const result = await reverseRewardsForInvoice(erpStore, req.body);
      return res.json({ ok: true, pid: process.pid, result });
    } catch (err) {
      return res.status(422).json({ ok: false, pid: process.pid, error: err instanceof Error ? err.message : String(err) });
    }
  });

  hostApp.post('/__test/reconcile', async (req, res) => {
    try {
      await hydrateRewardsStateOnly(bundle);
      const summary = runRewardReconciliationJob(erpStore, {
        nowIso: typeof req.body?.nowIso === 'string' ? req.body.nowIso : undefined,
      });
      return res.json({
        ok: true,
        pid: process.pid,
        summary,
        exceptions: erpStore.rewardExceptions.filter((e) => e.status === 'OPEN'),
      });
    } catch (err) {
      return res.status(500).json({ ok: false, pid: process.pid, error: err instanceof Error ? err.message : String(err) });
    }
  });

  hostApp.use(realApp);

  const server = http.createServer(hostApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  process.stdout.write(`R2_WORKER_READY ${JSON.stringify({ baseUrl, pid: process.pid })}\n`);

  const shutdown = () => {
    server.close(() => {
      try {
        fs.rmSync(tmpBackupDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup errors
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('[rewards_emulator_worker] fatal error:', err);
  process.exit(1);
});
