import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import {
  FEEDBACK_REWARDS_PERMISSION_KEYS,
  SecurityStore,
} from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { registerErpRoutes } from '../server/erpRoutes.js';
import { registerRewardsRoutes } from '../server/rewardsRoutes.js';
import { filterFeedbacksForActor } from '../server/rewardsService.js';
import {
  createFeedbackRequestToken,
  isCustomerMatchingStaffAccount,
  isStaffSelfFeedback,
} from '../server/rewardsControls.js';
import {
  mapFirestoreFeedbackDoc,
  normalizeFeedbackDisplayStatus,
} from '../frontend/services/erpFirestore.js';
import {
  isNegativeFeedbackRecord,
  resolveRatingFilterBounds,
} from '../frontend/pages/CustomerFeedbackPage.js';
import type { ServerUser } from '../server/types.js';

function createHarness() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);

  const custRegular = {
    customerId: 'CUST-SB-REG',
    fullName: 'Regular Citizen',
    mobile: '9830099101',
    whatsapp: '9830099101',
    email: 'reg@example.com',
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

  const custStaffMobile = {
    ...custRegular,
    customerId: 'CUST-SB-STAFF-MOB',
    fullName: 'Staff Mobile Match',
    mobile: '9830099202',
    whatsapp: '9830099202',
  };

  const custStaffPortalUid = {
    ...custRegular,
    customerId: 'CUST-SB-STAFF-UID',
    fullName: 'Staff PortalUid Match',
    mobile: '9830099303',
    whatsapp: '9830099303',
    portalUid: 'U-SB-MGR-PORTAL',
  };

  const custAdminLinkedId = {
    ...custRegular,
    customerId: 'CUST-SB-ADMIN-LINK',
    fullName: 'Admin Linked CustomerId',
    mobile: '9830099404',
    whatsapp: '9830099404',
  };

  erp.customers.unshift(custRegular, custStaffMobile, custStaffPortalUid, custAdminLinkedId);

  const mkApp = (applicationNo: string, customerId: string) =>
    ({
      id: 9500 + erp.applications.length,
      applicationNo,
      customerId,
      customerName: 'Citizen',
      serviceId: 'SRV-1',
      serviceSnapshot: {
        serviceId: 'SRV-1',
        name: 'Test Service',
        category: 'General',
        serviceCharge: 200,
        govtFee: 0,
        otherCharges: 0,
      },
      status: 'Completed',
      grossBillAmount: 200,
      subtotalAmount: 200,
      discountAmount: 0,
      netPayableAmount: 200,
      totalPaidAmount: 200,
      dueAmount: 0,
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
    }) as any;

  erp.applications.unshift(
    mkApp('APP-SB-REG-1', custRegular.customerId),
    mkApp('APP-SB-REG-10', custRegular.customerId),
    mkApp('APP-SB-STAFF-MOB', custStaffMobile.customerId),
    mkApp('APP-SB-STAFF-UID', custStaffPortalUid.customerId),
    mkApp('APP-SB-ADMIN-LINK', custAdminLinkedId.customerId)
  );

  // Add realistic staff/manager/admin users into securityStore.users
  const staffUser = {
    userId: 'U-SB-STAFF',
    username: 'sbstaff',
    fullName: 'SB Staff',
    email: 'sbstaff@example.com',
    mobile: '9830099202',
    role: 'STAFF',
    status: 'ACTIVE',
    customPermissions: {},
  } as unknown as ServerUser;

  const managerPortalUser = {
    userId: 'U-SB-MGR-PORTAL',
    username: 'sbmgr',
    fullName: 'SB Manager',
    email: 'sbmgr@example.com',
    mobile: '9830088800',
    role: 'MANAGER',
    status: 'ACTIVE',
    customPermissions: {},
  } as unknown as ServerUser;

  const adminLinkedUser = {
    userId: 'U-SB-ADMIN-LINK',
    username: 'sbadmin',
    fullName: 'SB Admin',
    email: 'sbadmin@example.com',
    mobile: '9830077700',
    customerId: 'CUST-SB-ADMIN-LINK',
    role: 'ADMIN',
    status: 'ACTIVE',
    customPermissions: {},
  } as unknown as ServerUser;

  const customerUser = {
    userId: 'U-SB-CUST',
    username: 'sbcust',
    fullName: 'Regular Citizen',
    email: 'reg@example.com',
    mobile: '9830099101',
    customerId: 'CUST-SB-REG',
    role: 'CUSTOMER',
    status: 'ACTIVE',
    customPermissions: {},
  } as unknown as ServerUser;

  const masterAdmin = sec.users.find((u) => sec.isMasterAdminUser(u))!;
  sec.users.push(staffUser, managerPortalUser, adminLinkedUser, customerUser);

  const userMap: Record<string, ServerUser> = {
    master: masterAdmin,
    staff: staffUser,
    manager: managerPortalUser,
    adminLinked: adminLinkedUser,
    customer: customerUser,
  };

  const app = express();
  app.use(express.json());
  const fakeAuth = (req: any, res: any, next: () => void) => {
    const key = String(req.headers['x-test-user'] || '');
    if (!userMap[key]) return res.status(401).json({ success: false });
    req.authUser = userMap[key];
    next();
  };
  registerErpRoutes(app, sec, p3, erp, fakeAuth);
  registerRewardsRoutes(app, sec, p3, erp, fakeAuth);

  return new Promise<{
    baseUrl: string;
    close: () => Promise<void>;
    sec: SecurityStore;
    erp: ErpStore;
    users: typeof userMap;
    customers: {
      custRegular: any;
      custStaffMobile: any;
      custStaffPortalUid: any;
      custAdminLinkedId: any;
    };
  }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
        sec,
        erp,
        users: userMap,
        customers: { custRegular, custStaffMobile, custStaffPortalUid, custAdminLinkedId },
      });
    });
  });
}

async function reqJson(
  baseUrl: string,
  urlPath: string,
  method: string,
  userKey: string | null,
  body?: unknown
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (userKey) headers['x-test-user'] = userKey;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

test('STEP B-1: old legacy feedback records map & render cleanly (FB-FB- ID preserved)', () => {
  const legacy = mapFirestoreFeedbackDoc('FB-FB-2025-00001', {
    id: 'FB-FB-2025-00001',
    feedbackNo: 'FB-FB-2025-00001',
    customerName: 'Legacy Citizen',
    mobile: '9830012345',
    rating: 3,
    comments: 'Old record without breakdown or rewardStatus',
    status: 'Hidden',
    createdAt: '2025-06-01T10:00:00.000Z',
  });
  assert.equal(legacy.id, 'FB-FB-2025-00001');
  assert.equal(legacy.feedbackNo, 'FB-FB-2025-00001');
  assert.equal(legacy.rating, 3);
  assert.equal(legacy.ratingBreakdown, undefined);
  assert.equal(legacy.rewardStatus, undefined);
  assert.equal(legacy.isNegative, true);
  assert.equal(legacy.status, 'Archived');

  // Verify FB- prefix formula in firestoreRepo.ts is untouched (do NOT fix FB-FB-)
  const repoSrc = fs.readFileSync(path.join(process.cwd(), 'server/firestoreRepo.ts'), 'utf8');
  assert.match(repoSrc, /`FB-\$\{String\(f\.id\)\}`/);
});

test('STEP B-2: feedback_rewards.* permission keys with backward-compatible fallback & separate Redeem/Adjust keys', async () => {
  const h = await createHarness();
  try {
    assert.deepEqual(FEEDBACK_REWARDS_PERMISSION_KEYS, [
      'feedback_rewards.view',
      'feedback_rewards.moderate',
      'feedback_rewards.redeem',
      'feedback_rewards.adjust',
      'feedback_rewards.export',
    ]);

    // Existing roles must NOT lose access
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.master, 'feedback_rewards.moderate'), true);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.master, 'feedback_rewards.adjust'), true);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.manager, 'feedback_rewards.moderate'), true);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.manager, 'feedback_rewards.redeem'), true);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.manager, 'feedback_rewards.adjust'), false);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.staff, 'feedback_rewards.view'), true);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.staff, 'feedback_rewards.redeem'), true);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.staff, 'feedback_rewards.moderate'), false);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.staff, 'feedback_rewards.adjust'), false);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.customer, 'feedback_rewards.view'), false);
    assert.equal(h.sec.hasFeedbackRewardsPermission(h.users.customer, 'feedback_rewards.moderate'), false);

    // Fallback: STAFF with legacy customers.EDIT or applications.APPROVE still gets moderate access
    const legacyStaff = {
      ...h.users.staff,
      userId: 'U-SB-LEGACY-STAFF',
      customPermissions: { 'customers.EDIT': true },
    } as ServerUser;
    assert.equal(h.sec.hasFeedbackRewardsPermission(legacyStaff, 'feedback_rewards.moderate'), true);

    const legacyApprover = {
      ...h.users.staff,
      userId: 'U-SB-LEGACY-APPROVER',
      customPermissions: { 'applications.APPROVE': true },
    } as ServerUser;
    assert.equal(h.sec.hasFeedbackRewardsPermission(legacyApprover, 'feedback_rewards.moderate'), true);

    // Explicit feedback_rewards.moderate=false overrides fallback
    const revokedStaff = {
      ...h.users.staff,
      userId: 'U-SB-REVOKED',
      customPermissions: { 'customers.EDIT': true, 'feedback_rewards.moderate': false },
    } as ServerUser;
    assert.equal(h.sec.hasFeedbackRewardsPermission(revokedStaff, 'feedback_rewards.moderate'), false);

    // Explicit feedback_rewards.adjust=true allows non-master to queue maker-checker (202), NOT bypass Master Admin!
    const adjustUser = {
      ...h.users.staff,
      userId: 'U-SB-ADJUSTER',
      customPermissions: { 'feedback_rewards.adjust': true },
    } as ServerUser;
    assert.equal(h.sec.hasFeedbackRewardsPermission(adjustUser, 'feedback_rewards.adjust'), true);
    assert.equal(h.sec.hasFeedbackRewardsPermission(adjustUser, 'feedback_rewards.redeem'), true);
  } finally {
    await h.close();
  }
});

test('STEP B-3: rating filter option "1" includes ratings 1-4 and excludes 5-10', async () => {
  const h = await createHarness();
  try {
    assert.deepEqual(resolveRatingFilterBounds('1'), { minRating: 1, maxRating: 4 });
    assert.deepEqual(resolveRatingFilterBounds('ALL'), {});
    assert.deepEqual(resolveRatingFilterBounds('9'), { minRating: 9, maxRating: 10 });

    const now = '2026-12-15T10:00:00.000Z';
    h.erp.feedbacks.length = 0;
    for (let r = 1; r <= 10; r += 1) {
      h.erp.feedbacks.push({
        id: `FB-2026-0000${r}`,
        feedbackNo: `FB-2026-0000${r}`,
        customerName: `Citizen ${r}`,
        mobile: '9830011100',
        whatsapp: '9830011100',
        serviceName: 'PAN',
        rating: r,
        comments: `Rating ${r}`,
        testimonialConsent: false,
        reviewed: false,
        status: 'Submitted',
        isPrivate: true,
        allowAdminEdit: false,
        createdAt: now,
        updatedAt: now,
      } as any);
    }

    const bounds = resolveRatingFilterBounds('1');
    const res = filterFeedbacksForActor(h.erp, h.users.master, {
      minRating: bounds.minRating,
      maxRating: bounds.maxRating,
    });
    assert.deepEqual(
      res.feedbacks.map((f) => f.rating).sort((a, b) => a - b),
      [1, 2, 3, 4]
    );
  } finally {
    await h.close();
  }
});

test('STEP B-4: Hidden normalizes to Archived at display/filter time while stored status stays untouched', async () => {
  const h = await createHarness();
  try {
    assert.equal(normalizeFeedbackDisplayStatus('Hidden', false), 'Archived');
    assert.equal(normalizeFeedbackDisplayStatus('Archived', false), 'Archived');
    assert.equal(normalizeFeedbackDisplayStatus('Reviewed', false), 'Reviewed');
    assert.equal(normalizeFeedbackDisplayStatus('Submitted', true), 'Reviewed');
    assert.equal(normalizeFeedbackDisplayStatus('Submitted', false), 'Submitted');

    h.erp.feedbacks.length = 0;
    const storedHidden = {
      id: 'FB-HID-1',
      feedbackNo: 'FB-HID-1',
      customerName: 'Hidden Row',
      mobile: '9830011101',
      whatsapp: '9830011101',
      serviceName: 'PAN',
      rating: 6,
      comments: 'Hidden test',
      testimonialConsent: false,
      reviewed: false,
      status: 'Hidden' as const,
      isPrivate: true,
      allowAdminEdit: false,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    };
    const storedPending = {
      ...storedHidden,
      id: 'FB-PEN-1',
      feedbackNo: 'FB-PEN-1',
      status: 'Submitted' as const,
    };
    h.erp.feedbacks.push(storedHidden as any, storedPending as any);

    const archivedRes = filterFeedbacksForActor(h.erp, h.users.master, { status: 'Archived' });
    assert.deepEqual(archivedRes.feedbacks.map((f) => f.feedbackNo), ['FB-HID-1']);

    const pendingRes = filterFeedbacksForActor(h.erp, h.users.master, { status: 'Pending' });
    assert.deepEqual(pendingRes.feedbacks.map((f) => f.feedbackNo), ['FB-PEN-1']);

    // Stored record MUST remain untouched
    assert.equal(h.erp.feedbacks[0].status, 'Hidden');
  } finally {
    await h.close();
  }
});

test('STEP B-5: negative panel isolates rating <= 4 and rating 1-star stays equally eligible for public token rewards', async () => {
  const h = await createHarness();
  try {
    assert.equal(isNegativeFeedbackRecord({ rating: 1 }), true);
    assert.equal(isNegativeFeedbackRecord({ rating: 4 }), true);
    assert.equal(isNegativeFeedbackRecord({ rating: 5 }), false);
    assert.equal(isNegativeFeedbackRecord({ rating: 10 }), false);

    // Enable feedback + scratch rewards
    h.erp.rewardCampaignSettings.feedbackEnabled = true;
    h.erp.rewardCampaignSettings.scratchEnabled = true;
    h.erp.rewardCampaignSettings.paused = false;
    h.erp.rewardCampaignSettings.minInvoiceAmount = 50;

    // 1-star public token submission for regular customer MUST still receive ISSUED scratch card
    const t1 = createFeedbackRequestToken(h.erp, {
      invoiceRef: 'APP-SB-REG-1',
      applicationNo: 'APP-SB-REG-1',
      customerId: h.customers.custRegular.customerId,
      serviceName: 'Test Service',
      createdBy: h.users.master.userId,
    });
    const r1 = await reqJson(h.baseUrl, `/api/public/feedback-token/${t1.rawToken}`, 'POST', null, {
      rating: 1,
      comments: 'Very slow',
      ratingBreakdown: { speed: 1, staff: 2, price: 3, quality: 2, accuracy: 1 },
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.json?.data?.isNegative, true);
    assert.equal(r1.json?.data?.rewardStatus, 'ISSUED');
    assert.ok(r1.json?.data?.scratchCard?.cardId);

    // CustomerFeedbackPage hides negative admin panel from CUSTOMER role and keeps pagination wired
    const pageSrc = fs.readFileSync(
      path.join(process.cwd(), 'frontend/pages/CustomerFeedbackPage.tsx'),
      'utf8'
    );
    assert.match(pageSrc, /Negative Feedback Admin Panel/);
    assert.match(pageSrc, /isAdminPanelVisible = currentUser\.role !== 'CUSTOMER'/);
    assert.match(pageSrc, /DataTablePagination/);
    assert.match(pageSrc, /usePagination/);
    assert.equal(pageSrc.includes('type="file"'), false);
    assert.equal(pageSrc.includes('value="Hidden"'), false);
  } finally {
    await h.close();
  }
});

test('STEP B-6: staff/manager/admin self-reward blocked by mobile, portalUid, and linked customerId (direct & public token)', async () => {
  const h = await createHarness();
  try {
    h.erp.rewardCampaignSettings.feedbackEnabled = true;
    h.erp.rewardCampaignSettings.scratchEnabled = true;
    h.erp.rewardCampaignSettings.paused = false;
    h.erp.rewardCampaignSettings.minInvoiceAmount = 50;

    // Direct helper checks
    assert.equal(
      isStaffSelfFeedback(h.erp, h.users.staff, h.customers.custStaffMobile.mobile, undefined),
      true
    );
    assert.equal(
      isStaffSelfFeedback(h.erp, h.users.manager, undefined, h.customers.custStaffPortalUid.customerId),
      true
    );
    assert.equal(
      isStaffSelfFeedback(h.erp, h.users.adminLinked, undefined, h.customers.custAdminLinkedId.customerId),
      true
    );
    assert.equal(
      isCustomerMatchingStaffAccount(h.erp, h.sec.users, h.customers.custRegular.mobile, h.customers.custRegular.customerId),
      false
    );

    // Public token submissions matching ANY staff/manager/admin MUST be BLOCKED_SELF_REWARD
    for (const [cust, appNo] of [
      [h.customers.custStaffMobile, 'APP-SB-STAFF-MOB'],
      [h.customers.custStaffPortalUid, 'APP-SB-STAFF-UID'],
      [h.customers.custAdminLinkedId, 'APP-SB-ADMIN-LINK'],
    ] as const) {
      const tok = createFeedbackRequestToken(h.erp, {
        invoiceRef: appNo,
        applicationNo: appNo,
        customerId: cust.customerId,
        serviceName: 'Test Service',
        createdBy: h.users.master.userId,
      });
      const res = await reqJson(h.baseUrl, `/api/public/feedback-token/${tok.rawToken}`, 'POST', null, {
        rating: 10,
        comments: 'Self test',
      });
      assert.equal(res.status, 201, `expected 201 for ${appNo}`);
      assert.equal(res.json?.data?.rewardStatus, 'BLOCKED_SELF_REWARD', `expected BLOCKED_SELF_REWARD for ${appNo}`);
      assert.equal(res.json?.data?.scratchCard, null, `expected no scratchCard for ${appNo}`);
    }
  } finally {
    await h.close();
  }
});

test('STEP B-7: 3 empty reward listeners removed from rewardsFirestore.ts & photo upload stays disabled', () => {
  const rfSrc = fs.readFileSync(
    path.join(process.cwd(), 'frontend/services/rewardsFirestore.ts'),
    'utf8'
  );
  assert.equal(rfSrc.includes('subscribeRewardScratchCardsFromFirestore'), false);
  assert.equal(rfSrc.includes('subscribeRewardReferralEarningsFromFirestore'), false);
  assert.equal(rfSrc.includes('subscribeRewardLedgerFromFirestore'), false);
});
