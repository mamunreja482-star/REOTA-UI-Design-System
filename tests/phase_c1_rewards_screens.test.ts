import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { registerRewardsRoutes } from '../server/rewardsRoutes.js';
import { ALLOWED_TABS } from '../frontend/pages/CustomerFeedbackPage.js';
import {
  REWARDS_TAB_META,
  canAccessRewardsTab,
  classifyRequestErrorKind,
  hasClientRewardPermission,
} from '../frontend/pages/rewards/RewardsWorkspacePanels.js';
import type { ServerUser } from '../server/types.js';

function createC1Harness() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);

  const cust = {
    customerId: 'CUST-C1-01',
    fullName: '=EVIL Citizen',
    mobile: '9830066101',
    whatsapp: '9830066101',
    email: 'c1@example.com',
    status: 'Active' as const,
    verificationStatus: 'Verified' as const,
    country: 'India',
    district: 'South 24 Parganas',
    village: 'V',
    consents: [],
    consentHistory: [],
    notesAndFollowUps: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'SYSTEM',
  } as any;
  erp.customers.unshift(cust);

  // Seed one UNSCRATCHED winning card to verify NO role ever sees its prizeAmount
  const today = new Date().toISOString().slice(0, 10);
  erp.scratchCards.unshift({
    cardId: 'SC-C1-HIDDEN-1',
    customerId: cust.customerId,
    customerName: cust.fullName,
    serviceName: 'PAN Card',
    campaignDate: today,
    status: 'UNSCRATCHED',
    outcome: 'WON',
    prizeAmount: 77,
    prizeAmountPaisa: 7700,
    remainingAmount: 77,
    remainingAmountPaisa: 7700,
    redeemedAmount: 0,
    redeemedAmountPaisa: 0,
    redemptionStatus: 'AVAILABLE',
    message: 'Secret ₹77 prize',
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 86400 * 1000 * 10).toISOString(),
    idempotencyKey: 'C1-SC-HIDDEN-1',
  } as any);

  const master = sec.users.find((u) => sec.isMasterAdminUser(u))!;
  const staffNoExport = {
    userId: 'U-C1-STAFF',
    username: 'c1staff',
    fullName: 'C1 Staff',
    email: 'c1staff@example.com',
    mobile: '9830066202',
    role: 'STAFF',
    status: 'ACTIVE',
    customPermissions: {},
  } as unknown as ServerUser;
  const staffWithReportsExport = {
    userId: 'U-C1-STAFF-EXP',
    username: 'c1staffexp',
    fullName: 'C1 Staff Export',
    email: 'c1staffexp@example.com',
    mobile: '9830066303',
    role: 'STAFF',
    status: 'ACTIVE',
    customPermissions: { 'reports.EXPORT': true },
  } as unknown as ServerUser;
  const customer = {
    userId: 'U-C1-CUST',
    username: 'c1cust',
    fullName: 'C1 Cust',
    email: 'c1@example.com',
    mobile: '9830066101',
    customerId: cust.customerId,
    role: 'CUSTOMER',
    status: 'ACTIVE',
    customPermissions: {},
  } as unknown as ServerUser;
  const auditor = {
    userId: 'U-C1-AUD',
    username: 'c1aud',
    fullName: 'C1 Auditor',
    email: 'c1aud@example.com',
    mobile: '9830066404',
    role: 'AUDITOR',
    status: 'ACTIVE',
    customPermissions: {},
  } as unknown as ServerUser;

  sec.users.push(staffNoExport, staffWithReportsExport, customer, auditor);
  const userMap: Record<string, ServerUser> = {
    master,
    staffNoExport,
    staffWithReportsExport,
    customer,
    auditor,
  };

  const app = express();
  app.use(express.json());
  const fakeAuth = (req: any, res: any, next: () => void) => {
    const k = String(req.headers['x-test-user'] || '');
    if (!userMap[k]) return res.status(401).json({ success: false });
    req.authUser = userMap[k];
    next();
  };
  registerRewardsRoutes(app, sec, p3, erp, fakeAuth);

  return new Promise<{
    baseUrl: string;
    close: () => Promise<void>;
    sec: SecurityStore;
    erp: ErpStore;
    cust: any;
  }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
        sec,
        erp,
        cust,
      });
    });
  });
}

async function getJson(baseUrl: string, p: string, userKey: string) {
  const res = await fetch(`${baseUrl}${p}`, {
    headers: { 'x-test-user': userKey },
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('C1-1: all 11 required tabs exist inside the feedback page with exact labels', () => {
  assert.deepEqual(ALLOWED_TABS, [
    'feedback',
    'dashboard',
    'scratch-cards',
    'wallets',
    'pos-redemption',
    'campaigns',
    'expiry',
    'transactions',
    'reports',
    'audit',
    'settings',
  ]);
  assert.deepEqual(
    REWARDS_TAB_META.map((t) => t.label),
    [
      'Feedback',
      'Rewards Dashboard',
      'Digital Scratch Cards',
      'Customer Rewards Wallet',
      'POS Reward Redemption',
      'Reward Campaigns',
      'Expiry Management',
      'Transaction History',
      'Reports & MIS',
      'Reward Audit & Security',
      'Settings',
    ]
  );
});

test('C1-2: permission-aware tab visibility & separate export permission helper', () => {
  const cust = { role: 'CUSTOMER' as const, isMasterAdmin: false, permissions: {} };
  assert.equal(canAccessRewardsTab(cust, 'feedback'), true);
  assert.equal(canAccessRewardsTab(cust, 'dashboard'), true);
  assert.equal(canAccessRewardsTab(cust, 'campaigns'), false);
  assert.equal(canAccessRewardsTab(cust, 'audit'), false);
  assert.equal(canAccessRewardsTab(cust, 'settings'), false);
  assert.equal(canAccessRewardsTab(cust, 'reports'), false);
  assert.equal(hasClientRewardPermission(cust, 'feedback_rewards.export'), false);

  const staff = { role: 'STAFF' as const, isMasterAdmin: false, permissions: {} };
  assert.equal(canAccessRewardsTab(staff, 'scratch-cards'), true);
  assert.equal(canAccessRewardsTab(staff, 'pos-redemption'), true);
  assert.equal(canAccessRewardsTab(staff, 'campaigns'), false);
  assert.equal(canAccessRewardsTab(staff, 'audit'), false);
  assert.equal(hasClientRewardPermission(staff, 'feedback_rewards.export'), false);

  const staffWithExport = {
    role: 'STAFF' as const,
    isMasterAdmin: false,
    permissions: { 'feedback_rewards.export': true },
  };
  assert.equal(hasClientRewardPermission(staffWithExport, 'feedback_rewards.export'), true);

  const master = { role: 'ADMIN' as const, isMasterAdmin: true, permissions: {} };
  for (const t of ALLOWED_TABS) {
    assert.equal(canAccessRewardsTab(master, t), true);
  }
});

test('C1-3: unrevealed prize amounts are NEVER returned to ANY role (including Master Admin); aggregate liability only', async () => {
  const h = await createC1Harness();
  try {
    // 1. Summary endpoint as Master Admin
    const sum = await getJson(h.baseUrl, '/api/erp/rewards/summary', 'master');
    assert.equal(sum.status, 200);
    const hiddenCard = sum.json.data.recentScratchCards.find((c: any) => c.cardId === 'SC-C1-HIDDEN-1');
    assert.ok(hiddenCard);
    assert.equal(hiddenCard.unrevealed, true);
    assert.equal('prizeAmount' in hiddenCard, false);
    assert.equal('prizeAmountPaisa' in hiddenCard, false);
    assert.equal('outcome' in hiddenCard, false);
    assert.equal('message' in hiddenCard, false);
    // Individual unrevealed prize excluded from totalScratchWonAmount
    assert.equal(sum.json.data.kpis.totalScratchWonAmount, 0);
    // Aggregate liability remains available on dailyPoolStats
    assert.equal(sum.json.data.dailyPoolStats.totalAllocatedToday, 77);

    // 2. Customer overview endpoint as Master Admin
    const custOv = await getJson(h.baseUrl, `/api/erp/rewards/customer/${h.cust.customerId}`, 'master');
    assert.equal(custOv.status, 200);
    const ovCard = custOv.json.data.scratchCards.find((c: any) => c.cardId === 'SC-C1-HIDDEN-1');
    assert.equal(ovCard.unrevealed, true);
    assert.equal('prizeAmount' in ovCard, false);
    assert.equal('outcome' in ovCard, false);

    // 3. Reports endpoint as Master Admin
    const rep = await getJson(h.baseUrl, '/api/erp/rewards/reports', 'master');
    assert.equal(rep.status, 200);
    const repCard = rep.json.data.cards.find((c: any) => c.cardId === 'SC-C1-HIDDEN-1');
    assert.equal(repCard.unrevealed, true);
    assert.equal('prizeAmount' in repCard, false);
    assert.equal(rep.json.data.scratchSummary.totalWonAmount, 0);
    assert.equal(rep.json.data.dailyPoolToday.totalAllocatedToday, 77);
  } finally {
    await h.close();
  }
});

test('C1-4: dedicated CSV export endpoint enforces separate feedback_rewards.export permission with fallback to reports.EXPORT', async () => {
  const h = await createC1Harness();
  try {
    // STAFF without export key -> 403
    const deniedStaff = await getJson(h.baseUrl, '/api/erp/rewards/reports/export', 'staffNoExport');
    assert.equal(deniedStaff.status, 403);

    // CUSTOMER -> 403
    const deniedCust = await getJson(h.baseUrl, '/api/erp/rewards/reports/export', 'customer');
    assert.equal(deniedCust.status, 403);

    // STAFF with legacy reports.EXPORT fallback -> 200
    const fallbackOk = await getJson(h.baseUrl, '/api/erp/rewards/reports/export', 'staffWithReportsExport');
    assert.equal(fallbackOk.status, 200);
    assert.match(fallbackOk.json.data.csv, /Aggregate Liability/);
    assert.match(fallbackOk.json.data.csv, /Unscratched \(Prize Hidden\)/);
    assert.equal(fallbackOk.json.data.csv.includes('Secret'), false);

    // AUDITOR -> 200
    const audOk = await getJson(h.baseUrl, '/api/erp/rewards/reports/export', 'auditor');
    assert.equal(audOk.status, 200);
  } finally {
    await h.close();
  }
});

test('C1-5: error classification & Customer 360 Rewards tab states (retry, denied, empty, hidden unrevealed prize)', () => {
  assert.equal(classifyRequestErrorKind(Object.assign(new Error('Forbidden'), { status: 403 })), 'denied');
  assert.equal(classifyRequestErrorKind(new Error('Failed to fetch')), 'network');
  assert.equal(classifyRequestErrorKind(new Error('Validation error')), 'error');

  const crmSrc = fs.readFileSync(
    path.join(process.cwd(), 'frontend/pages/erp/CustomersCrmPage.tsx'),
    'utf8'
  );
  assert.match(crmSrc, /profileTab === 'rewards'/);
  assert.match(crmSrc, /Permission Denied/);
  assert.match(crmSrc, /Network Error/);
  assert.match(crmSrc, /c\.status === 'UNSCRATCHED' \|\| c\.unrevealed/);

  const panelSrc = fs.readFileSync(
    path.join(process.cwd(), 'frontend/pages/rewards/RewardsWorkspacePanels.tsx'),
    'utf8'
  );
  assert.match(panelSrc, /exportRewardsReportsCsv/);
  assert.match(panelSrc, /expiryPag/);
  assert.match(panelSrc, /adjPag/);
  assert.match(panelSrc, /excPag/);
  assert.match(panelSrc, /smsPag/);
  assert.match(panelSrc, /sharedFilterBar/);
});
