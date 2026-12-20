import { Express, Request, Response } from 'express';
import { ErpStore } from './erpStore.js';
import { Phase03Store } from './phase03Store.js';
import { SecurityStore } from './securityStore.js';
import type { CscStore } from './cscStore.js';
import { ServerUser } from './types.js';
import {
  expireDueScratchCardsForCustomer,
  filterFeedbacksForActor,
  getCustomerRewardsOverview,
  getDailyScratchPoolStats,
  getTodayIstDateStr,
  manualAdjustCustomerWalletWithMeta,
  previewInvoiceRewards,
  redactScratchCardForClient,
  resolveLinkedErpCustomerForActor,
  revealScratchCard,
  updateRewardCampaignSettings,
} from './rewardsService.js';
import {
  approveRewardAdjustmentRequest,
  maskSmsOutboxDoc,
  rejectRewardAdjustmentRequest,
  runRewardExpiryJob,
  runRewardReconciliationJob,
  shouldRequireAdjustmentApproval,
  submitRewardAdjustmentRequest,
} from './rewardsControls.js';
import { fromPaiseInt, toPaiseInt } from '../shared/money.js';
import type { RewardWalletType, ScratchCardRecord } from '../shared/rewardsTypes.js';
import { FirestorePersistenceError } from './firebaseAdminDb.js';
import { getClientIp as getIp } from './clientIp.js';

interface AuthedRequest extends Request {
  authUser?: ServerUser;
}

function ok(res: Response, data: unknown, message = 'OK', status = 200) {
  return res.status(status).json({
    success: true,
    message,
    data,
    meta: { timestamp: new Date().toISOString() },
  });
}

function fail(res: Response, message: string, status = 400) {
  return res.status(status).json({
    success: false,
    message,
    data: null,
    meta: { timestamp: new Date().toISOString() },
  });
}

function round2(n: number): number {
  return fromPaiseInt(toPaiseInt(n));
}

function extractRewardIdempotencyKey(req: AuthedRequest): string {
  const bodyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
  const headerRaw = req.headers['idempotency-key'];
  const headerKey = typeof headerRaw === 'string' ? headerRaw.trim() : Array.isArray(headerRaw) ? String(headerRaw[0] || '').trim() : '';
  return bodyKey || headerKey;
}

export function registerRewardsRoutes(
  app: Express,
  securityStore: SecurityStore,
  p3: Phase03Store,
  erp: ErpStore,
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => void,
  onPersistRuntime?: () => void,
  cscStore?: CscStore
) {
  // 1. Role-Aware Rewards & Referral Summary
  app.get('/api/erp/rewards/summary', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const nowIso = new Date().toISOString();
    const isMasterAdmin = securityStore.isMasterAdminUser(actor);

    if (actor.role === 'CUSTOMER') {
      const linked = resolveLinkedErpCustomerForActor(erp, actor);
      if (linked) {
        expireDueScratchCardsForCustomer(erp, linked.customerId, nowIso, 'SYSTEM');
        await runRewardExpiryJob(erp, { nowIso, actorUserId: 'SYSTEM' });
      }
      const customerOverview = linked
        ? getCustomerRewardsOverview(erp, linked.customerId, { includeUnrevealedPrize: false })
        : null;
      const s = erp.rewardCampaignSettings;
      return ok(res, {
        roleMode: 'CUSTOMER',
        customerOverview,
        campaignConfig: {
          feedbackEnabled: s.feedbackEnabled,
          scratchEnabled: s.scratchEnabled,
          referralEnabled: s.referralEnabled,
          referralRateType: s.referralRateType,
          referralRateValue: s.referralRateValue,
          applyMode: s.applyMode,
          allowStacking: s.allowStacking,
          allowPartialRedemption: s.allowPartialRedemption,
          minInvoiceAmount: s.minInvoiceAmount,
          maxDiscountPerInvoice: s.maxDiscountPerInvoice,
          maxRedemptionPercent: s.maxRedemptionPercent ?? null,
          scratchExpiryDays: s.scratchExpiryDays,
          paused: s.paused,
        },
      });
    }

    if (
      !securityStore.hasPermission(actor, 'customers', 'VIEW') &&
      !securityStore.hasPermission(actor, 'applications', 'VIEW') &&
      !securityStore.hasPermission(actor, 'receipts', 'VIEW') &&
      !securityStore.hasPermission(actor, 'reports', 'VIEW')
    ) {
      return fail(res, 'Forbidden: insufficient permissions to view rewards summary.', 403);
    }

    await runRewardExpiryJob(erp, { nowIso, actorUserId: 'SYSTEM' });
    const today = typeof req.query.date === 'string' && req.query.date.trim()
      ? req.query.date.trim()
      : getTodayIstDateStr();
    const dailyPoolStats = getDailyScratchPoolStats(erp, today, {
      revealedOnly: !isMasterAdmin,
    });

    const visibleWonCards = erp.scratchCards.filter(
      (c) =>
        c.outcome === 'WON' &&
        c.status !== 'REVERSED' &&
        c.status !== 'UNSCRATCHED'
    );
    const totalScratchWonAmount = round2(visibleWonCards.reduce((s, c) => s + c.prizeAmount, 0));
    const totalScratchRedeemedAmount = round2(
      erp.rewardLedger
        .filter((e) => e.walletType === 'SCRATCH' && e.entryType === 'REDEEM')
        .reduce((s, e) => s + Math.abs(e.signedAmount), 0)
    );
    const totalScratchExpiredAmount = round2(
      erp.rewardLedger
        .filter((e) => e.walletType === 'SCRATCH' && e.entryType === 'EXPIRY')
        .reduce((s, e) => s + Math.abs(e.signedAmount), 0)
    );
    const totalReferralEarnedAmount = round2(
      erp.referralEarnings
        .filter((r) => r.status === 'CREDITED')
        .reduce((s, r) => s + r.earnedAmount, 0)
    );
    const totalReferralRedeemedAmount = round2(
      erp.rewardLedger
        .filter((e) => e.walletType === 'REFERRAL' && e.entryType === 'REDEEM')
        .reduce((s, e) => s + Math.abs(e.signedAmount), 0)
    );
    const totalReferredCustomers = erp.customers.filter(
      (c) => !c.deletedAt && !c.isArchived && Boolean(c.referredByCustomerId)
    ).length;

    const fbSummary = filterFeedbacksForActor(erp, actor, {});

    return ok(res, {
      roleMode: 'STAFF',
      settings: erp.rewardCampaignSettings,
      dailyPoolStats,
      campaignAuditLogs: erp.campaignAuditLogs.slice(0, 100),
      recentScratchCards: erp.scratchCards
        .slice(0, 120)
        .map((c) => redactScratchCardForClient(c, { allowUnrevealedPrize: false })),
      recentReferralEarnings: erp.referralEarnings.slice(0, 120),
      recentLedger: erp.rewardLedger.slice(0, 150),
      canExportReports: securityStore.hasFeedbackRewardsPermission(actor, 'feedback_rewards.export'),
      pendingAdjustmentRequestsCount: erp.rewardAdjustmentRequests.filter((r) => r.status === 'PENDING').length,
      openExceptionsCount: erp.rewardExceptions.filter((e) => e.status === 'OPEN').length,
      kpis: {
        totalScratchPoolToday: dailyPoolStats.dailyPoolAmount,
        totalScratchAllocatedToday: dailyPoolStats.totalAllocatedToday,
        remainingScratchBudgetToday: dailyPoolStats.remainingBudget,
        totalScratchIssuedCount: erp.scratchCards.length,
        totalScratchWonAmount,
        totalScratchRedeemedAmount,
        totalScratchExpiredAmount,
        totalReferralEarnedAmount,
        totalReferralRedeemedAmount,
        totalReferredCustomers,
        totalFeedbacks: fbSummary.analytics.totalCount,
        avgRating: fbSummary.analytics.averageRating,
      },
    });
  });

  // 2. Customer Reward Wallet & Referral Profile (isolated per customer)
  app.get('/api/erp/rewards/customer/:customerId', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const targetCustomerId = String(req.params.customerId || '').trim();
    const isMasterAdmin = securityStore.isMasterAdminUser(actor);

    if (actor.role === 'CUSTOMER') {
      const linked = resolveLinkedErpCustomerForActor(erp, actor);
      if (!linked || linked.customerId !== targetCustomerId) {
        return fail(res, 'Forbidden: customers can only inspect their own reward wallets.', 403);
      }
    } else if (
      !securityStore.hasPermission(actor, 'customers', 'VIEW') &&
      !securityStore.hasPermission(actor, 'applications', 'VIEW')
    ) {
      return fail(res, 'Forbidden: missing customers.VIEW or applications.VIEW permission.', 403);
    }

    const overview = getCustomerRewardsOverview(erp, targetCustomerId, {
      includeUnrevealedPrize: false,
    });
    if (!overview) return fail(res, 'Customer not found.', 404);
    return ok(res, overview);
  });

  // 3. Server-Side Invoice Discount Preview
  app.post('/api/erp/rewards/preview-invoice', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const b = req.body ?? {};
    const customerId = String(b.customerId || '').trim();

    if (actor.role === 'CUSTOMER') {
      const linked = resolveLinkedErpCustomerForActor(erp, actor);
      if (!linked || (customerId && linked.customerId !== customerId)) {
        return fail(res, 'Forbidden: customers can only preview discounts for their own wallet.', 403);
      }
    } else if (
      !securityStore.hasFeedbackRewardsPermission(actor, 'feedback_rewards.redeem') &&
      !securityStore.hasPermission(actor, 'customers', 'VIEW') &&
      !securityStore.hasPermission(actor, 'applications', 'VIEW') &&
      !securityStore.hasPermission(actor, 'receipts', 'VIEW') &&
      !securityStore.hasPermission(actor, 'invoices', 'VIEW')
    ) {
      return fail(res, 'Forbidden: missing customers.VIEW or applications.VIEW permission.', 403);
    }

    const breakdown = previewInvoiceRewards(erp, {
      customerId,
      serviceIds: Array.isArray(b.serviceIds) ? b.serviceIds.map(String) : [],
      serviceChargeAmount: Number(b.serviceChargeAmount ?? b.subtotalAmount ?? 0),
      govtFeeAmount: Number(b.govtFeeAmount ?? 0),
      otherChargesAmount: Number(b.otherChargesAmount ?? 0),
      manualDiscountType: b.manualDiscountType === 'PERCENT' ? 'PERCENT' : 'FLAT',
      manualDiscountValue: Number(b.manualDiscountValue ?? 0),
      useScratchReward: b.useScratchReward,
      useReferralReward: b.useReferralReward,
      applyRewards: b.applyRewards,
    });
    return ok(res, breakdown);
  });

  // 4. Server-Side Scratch Card Reveal (Idempotent, Ownership Verified)
  app.post('/api/erp/rewards/scratch/:cardId/reveal', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const cardId = String(req.params.cardId || '').trim();
    const card = erp.scratchCards.find((c) => c.cardId === cardId);
    if (!card) return fail(res, 'Scratch card not found.', 404);
    const isMasterAdmin = securityStore.isMasterAdminUser(actor);

    if (actor.role === 'CUSTOMER') {
      const linked = resolveLinkedErpCustomerForActor(erp, actor);
      if (!linked || linked.customerId !== card.customerId) {
        return fail(res, 'Forbidden: you can only scratch cards issued to your account.', 403);
      }
    } else if (
      !securityStore.hasPermission(actor, 'applications', 'VIEW') &&
      !securityStore.hasPermission(actor, 'customers', 'VIEW')
    ) {
      return fail(res, 'Forbidden: missing applications.VIEW permission.', 403);
    }

    try {
      const result = await revealScratchCard(erp, cardId, actor.userId);
      const overview = getCustomerRewardsOverview(erp, card.customerId, {
        includeUnrevealedPrize: false,
      });
      onPersistRuntime?.();
      return ok(
        res,
        {
          ...result,
          overview,
        },
        result.card.outcome === 'WON'
          ? `Congratulations! ₹${result.card.prizeAmount} credited to Scratch Reward wallet.`
          : result.card.message
      );
    } catch (err) {
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 422;
      return fail(res, err instanceof Error ? err.message : 'Unable to scratch card.', status);
    }
  });

  // 5. Admin-Only Campaign & Referral Rate Settings (Future Only vs Lifetime Recalculation)
  app.put('/api/erp/rewards/settings', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Master Admin can modify Scratch Card & Referral campaign settings.', 403);
    }

    try {
      const result = await updateRewardCampaignSettings(erp, req.body ?? {}, actor.userId);
      p3.addHistory({
        settingModule: 'Global Configuration',
        settingName: 'Scratch Card & Referral Campaign',
        oldValue: result.auditRecord.previousRate || '',
        newValue: `${result.auditRecord.newRate || ''} (${result.auditRecord.policy || ''})`,
        changeReason: result.auditRecord.reason,
        changedBy: actor.userId,
        approvedBy: actor.userId,
      });
      securityStore.addAuditLog({
        actorUserId: actor.userId,
        action: 'UPDATE_REWARD_CAMPAIGN_SETTINGS',
        targetType: 'reward_campaign',
        targetId: result.auditRecord.auditId,
        details: `${result.auditRecord.changeType}: ${result.auditRecord.previousRate} -> ${result.auditRecord.newRate} (${result.auditRecord.policy}), delta ₹${result.auditRecord.adjustmentTotal ?? 0}. Reason: ${result.auditRecord.reason}`,
        ipAddress: getIp(req),
      });
      onPersistRuntime?.();
      return ok(res, result, 'Reward campaign & referral settings saved.');
    } catch (err) {
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 422;
      return fail(res, err instanceof Error ? err.message : 'Invalid reward campaign configuration.', status);
    }
  });

  // 6. Manual Reward Wallet Adjustment (Idempotent + Maker-Checker Approval Queue)
  app.post('/api/erp/rewards/adjust', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const isMasterAdmin = securityStore.isMasterAdminUser(actor);
    const hasAdjustKey =
      actor.role !== 'CUSTOMER' &&
      securityStore.hasFeedbackRewardsPermission(actor, 'feedback_rewards.adjust');
    const allowManagerSubmit =
      actor.role === 'MANAGER' && Boolean(erp.rewardCampaignSettings.allowManagerSubmitAdjustment);

    if (!isMasterAdmin && !allowManagerSubmit && !hasAdjustKey) {
      securityStore.addSecurityLog({
        actorUserId: actor.userId,
        eventType: 'UNAUTHORIZED_ACCESS',
        result: 'BLOCKED',
        ipAddress: getIp(req),
        deviceInfo: String(req.headers['user-agent'] || 'Client').slice(0, 120),
        summary: `Blocked non-Master-Admin (${actor.role}) attempt to manually modify customer reward wallet.`,
      });
      return fail(res, 'Forbidden: Only Master Admin can perform manual reward wallet adjustments.', 403);
    }

    const b = req.body ?? {};
    const walletType: RewardWalletType = b.walletType === 'REFERRAL' ? 'REFERRAL' : 'SCRATCH';
    const direction: 'CREDIT' | 'DEBIT' = b.direction === 'DEBIT' ? 'DEBIT' : 'CREDIT';
    const idempotencyKey = extractRewardIdempotencyKey(req);

    if (idempotencyKey.length < 3) {
      return fail(
        res,
        'idempotencyKey (body field or Idempotency-Key header, minimum 3 characters) is required.',
        422
      );
    }

    const amount = Number(b.amount);
    if (!Number.isFinite(amount) || toPaiseInt(amount) <= 0) {
      return fail(res, 'Adjustment amount must be greater than zero.', 422);
    }

    const requiresApproval = !isMasterAdmin || shouldRequireAdjustmentApproval(erp, amount);
    if (requiresApproval) {
      try {
        const { request, replayed } = submitRewardAdjustmentRequest(erp, {
          customerId: String(b.customerId || '').trim(),
          walletType,
          direction,
          amount,
          reason: String(b.reason || ''),
          idempotencyKey,
          actor,
        });
        securityStore.addAuditLog({
          actorUserId: actor.userId,
          action: 'SUBMIT_REWARD_ADJUSTMENT_REQUEST',
          targetType: 'reward_adjustment_request',
          targetId: request.requestId,
          details: `${walletType} ${direction} ₹${request.amount} queued for maker-checker approval. Reason: ${request.reason}`,
          ipAddress: getIp(req),
        });
        onPersistRuntime?.();
        return ok(
          res,
          { status: 'PENDING_APPROVAL', request, replayed },
          replayed
            ? `Adjustment request ${request.requestId} already queued (replayed).`
            : `Adjustment request ${request.requestId} submitted for Master Admin approval.`,
          202
        );
      } catch (err) {
        return fail(res, err instanceof Error ? err.message : 'Unable to submit adjustment request.', 422);
      }
    }

    try {
      const { entry, replayed } = await manualAdjustCustomerWalletWithMeta(erp, {
        customerId: String(b.customerId || '').trim(),
        walletType,
        direction,
        amount,
        reason: String(b.reason || ''),
        actorUserId: actor.userId,
        approvedBy: actor.userId,
        idempotencyKey,
      });
      if (!replayed) {
        securityStore.addAuditLog({
          actorUserId: actor.userId,
          action: 'MANUAL_REWARD_WALLET_ADJUSTMENT',
          targetType: 'customer_wallet',
          targetId: entry.customerId,
          details: `${walletType} ${direction} ₹${entry.amount} -> balance ₹${entry.balanceAfter}. Reason: ${entry.reason}`,
          ipAddress: getIp(req),
        });
        erp.addActivity({
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'MANUAL_REWARD_WALLET_ADJUSTMENT',
          newValue: `${entry.customerId} ${walletType} ${direction} ₹${entry.amount}`,
          reason: entry.reason,
          ipAddress: getIp(req),
        });
        onPersistRuntime?.();
      }
      const overview = getCustomerRewardsOverview(erp, entry.customerId, {
        includeUnrevealedPrize: false,
      });
      return ok(
        res,
        { entry, overview, replayed },
        replayed
          ? `Wallet adjustment replayed (${entry.ledgerId}).`
          : `Wallet adjustment posted (${entry.ledgerId}).`,
        replayed ? 200 : 201
      );
    } catch (err) {
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 422;
      return fail(res, err instanceof Error ? err.message : 'Unable to adjust reward wallet.', status);
    }
  });

  // 6b. Maker-Checker Adjustment Requests Queue
  app.get('/api/erp/rewards/adjust-requests', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!securityStore.isMasterAdminUser(actor) && actor.role !== 'MANAGER') {
      return fail(res, 'Forbidden: Adjustment approval queue requires Master Admin or Manager role.', 403);
    }
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    const items = erp.rewardAdjustmentRequests.filter(
      (r) => !statusFilter || statusFilter === 'ALL' || r.status === statusFilter
    );
    return ok(res, items);
  });

  app.post('/api/erp/rewards/adjust-requests/:requestId/approve', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Master Admin can approve reward adjustment requests.', 403);
    }
    try {
      const { request, ledgerEntryId } = await approveRewardAdjustmentRequest(erp, {
        requestId: String(req.params.requestId || '').trim(),
        actor,
        decisionReason: typeof req.body?.decisionReason === 'string' ? req.body.decisionReason : undefined,
      });
      securityStore.addAuditLog({
        actorUserId: actor.userId,
        action: 'APPROVE_REWARD_ADJUSTMENT_REQUEST',
        targetType: 'reward_adjustment_request',
        targetId: request.requestId,
        details: `Approved ${request.walletType} ${request.direction} ₹${request.amount} for ${request.customerId} (ledger ${ledgerEntryId}).`,
        ipAddress: getIp(req),
      });
      onPersistRuntime?.();
      return ok(res, { request, ledgerEntryId }, `Adjustment request ${request.requestId} approved.`);
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode || (err instanceof FirestorePersistenceError ? err.statusCode : 422);
      return fail(res, err instanceof Error ? err.message : 'Unable to approve adjustment request.', code);
    }
  });

  app.post('/api/erp/rewards/adjust-requests/:requestId/reject', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Master Admin can reject reward adjustment requests.', 403);
    }
    try {
      const request = rejectRewardAdjustmentRequest(erp, {
        requestId: String(req.params.requestId || '').trim(),
        actor,
        reason: String(req.body?.reason || req.body?.decisionReason || ''),
      });
      securityStore.addAuditLog({
        actorUserId: actor.userId,
        action: 'REJECT_REWARD_ADJUSTMENT_REQUEST',
        targetType: 'reward_adjustment_request',
        targetId: request.requestId,
        details: `Rejected adjustment request for ${request.customerId}. Reason: ${request.decisionReason}`,
        ipAddress: getIp(req),
      });
      onPersistRuntime?.();
      return ok(res, { request }, `Adjustment request ${request.requestId} rejected.`);
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode || 422;
      return fail(res, err instanceof Error ? err.message : 'Unable to reject adjustment request.', code);
    }
  });

  // 6c. Reconciliation Exceptions (Master Admin Only, Read-Only Detection)
  app.get('/api/erp/rewards/exceptions', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Master Admin can inspect reward reconciliation exceptions.', 403);
    }
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    const items = erp.rewardExceptions.filter(
      (e) => !statusFilter || statusFilter === 'ALL' || e.status === statusFilter
    );
    return ok(res, items);
  });

  app.post('/api/erp/rewards/exceptions/reconcile', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Master Admin can run reward reconciliation.', 403);
    }
    const summary = runRewardReconciliationJob(erp);
    securityStore.addAuditLog({
      actorUserId: actor.userId,
      action: 'RUN_REWARD_RECONCILIATION',
      targetType: 'reward_exceptions',
      targetId: 'RECONCILE',
      details: `Read-only reconciliation completed: ${summary.checksRun} checks, ${summary.issuesFound} issues found, ${summary.openExceptionsCount} open.`,
      ipAddress: getIp(req),
    });
    return ok(res, { summary, exceptions: erp.rewardExceptions.slice(0, 200) }, 'Reconciliation completed.');
  });

  app.patch('/api/erp/rewards/exceptions/:exceptionId', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Master Admin can update reward exceptions.', 403);
    }
    const exceptionId = String(req.params.exceptionId || '').trim();
    const record = erp.rewardExceptions.find((e) => e.exceptionId === exceptionId);
    if (!record) return fail(res, 'Exception record not found.', 404);
    const nextStatus = String(req.body?.status || '').trim().toUpperCase();
    if (!['OPEN', 'ACKNOWLEDGED', 'RESOLVED'].includes(nextStatus)) {
      return fail(res, 'Status must be OPEN, ACKNOWLEDGED, or RESOLVED.', 422);
    }
    const resolutionNotes = String(req.body?.resolutionNotes || '').trim();
    if (nextStatus === 'RESOLVED' && resolutionNotes.length < 3) {
      return fail(res, 'Resolution notes (minimum 3 characters) are required to resolve an exception.', 422);
    }
    const nowIso = new Date().toISOString();
    record.status = nextStatus as 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
    record.resolutionNotes = resolutionNotes || record.resolutionNotes;
    if (nextStatus === 'RESOLVED') {
      record.resolvedBy = actor.userId;
      record.resolvedAt = nowIso;
    }
    erp.campaignAuditLogs.unshift({
      auditId: `CAUD-${Date.now()}`,
      changeType: 'EXCEPTION_RESOLUTION',
      targetCustomerId: record.customerId,
      reason: `[${record.exceptionId}] -> ${nextStatus}: ${resolutionNotes || 'Status updated'}`,
      actorUserId: actor.userId,
      approvedBy: actor.userId,
      createdAt: nowIso,
    });
    onPersistRuntime?.();
    return ok(res, record, `Exception ${exceptionId} updated to ${nextStatus}.`);
  });

  // 6d. SMS Outbox (Master Admin Only, Mobile Masked)
  app.get('/api/erp/rewards/sms-outbox', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Master Admin can inspect the reward SMS outbox.', 403);
    }
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    const items = erp.smsOutbox
      .filter((d) => !statusFilter || statusFilter === 'ALL' || d.status === statusFilter)
      .slice(0, 200)
      .map(maskSmsOutboxDoc);
    return ok(res, items);
  });

  // 7. Admin/Manager/Auditor Rewards, Scratch, Referral & Feedback Analytics Report
  app.get('/api/erp/rewards/reports', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (actor.role === 'CUSTOMER' || !securityStore.hasPermission(actor, 'reports', 'VIEW')) {
      return fail(res, 'Forbidden: Rewards analytics reports require reports.VIEW permission.', 403);
    }
    const isMasterAdmin = securityStore.isMasterAdminUser(actor);

    const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
    const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
    const serviceName = typeof req.query.serviceName === 'string' ? req.query.serviceName.trim() : '';
    const customerIdFilter = typeof req.query.customerId === 'string' ? req.query.customerId.trim().toLowerCase() : '';
    const staffUserIdFilter = typeof req.query.staffUserId === 'string' ? req.query.staffUserId.trim().toLowerCase() : '';

    const inDateRange = (iso?: string | null) => {
      const d = String(iso || '').slice(0, 10);
      if (!d) return true;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      return true;
    };

    const cards = erp.scratchCards.filter((c) => {
      if (!inDateRange(c.campaignDate || c.issuedAt)) return false;
      if (serviceName && serviceName !== 'ALL' && !(c.serviceName || '').toLowerCase().includes(serviceName.toLowerCase())) {
        return false;
      }
      if (customerIdFilter && !`${c.customerId} ${c.customerName}`.toLowerCase().includes(customerIdFilter)) {
        return false;
      }
      if (staffUserIdFilter && !String((c as unknown as { issuedBy?: string }).issuedBy || '').toLowerCase().includes(staffUserIdFilter)) {
        return false;
      }
      return true;
    });
    // C1 Security Rule: NEVER expose individual unrevealed prize amounts to ANY role
    const visibleCards = cards.filter((c) => c.status !== 'UNSCRATCHED');

    const referrals = erp.referralEarnings.filter((r) => {
      if (!inDateRange(r.createdAt)) return false;
      if (serviceName && serviceName !== 'ALL' && !(r.serviceName || '').toLowerCase().includes(serviceName.toLowerCase())) {
        return false;
      }
      if (customerIdFilter && !`${r.referrerCustomerId} ${r.referredCustomerId}`.toLowerCase().includes(customerIdFilter)) {
        return false;
      }
      return true;
    });

    const ledgerFiltered = erp.rewardLedger.filter((e) => {
      if (!inDateRange(e.createdAt)) return false;
      if (customerIdFilter && !e.customerId.toLowerCase().includes(customerIdFilter)) return false;
      if (staffUserIdFilter && !String(e.actorUserId || '').toLowerCase().includes(staffUserIdFilter)) return false;
      return true;
    });

    const discountedApps = erp.applications.filter((a) => {
      if (!inDateRange(a.createdAt)) return false;
      if (customerIdFilter) {
        const custName = erp.customers.find((c) => c.customerId === a.customerId)?.fullName || '';
        if (!`${a.customerId} ${custName}`.toLowerCase().includes(customerIdFilter)) return false;
      }
      if (staffUserIdFilter && !String(a.createdBy || '').toLowerCase().includes(staffUserIdFilter)) return false;
      const rewardDisc = Number(a.totalRewardDiscountAmount ?? 0);
      return rewardDisc > 0;
    });
    const discountedCscOrders = (cscStore?.orders || []).filter((o) => {
      if (!inDateRange(o.orderDate || o.createdAt)) return false;
      if (customerIdFilter && !`${o.customerId || ''} ${o.customerName || ''}`.toLowerCase().includes(customerIdFilter)) return false;
      return Number(o.totalRewardDiscountAmount ?? 0) > 0;
    });

    const feedbackRes = filterFeedbacksForActor(erp, actor, {
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      serviceName: serviceName || undefined,
    });

    // Referrer Leaderboard
    const referrerMap = new Map<
      string,
      {
        referrerCustomerId: string;
        referrerName: string;
        referredCount: number;
        totalCredited: number;
        totalReversed: number;
        earningEvents: number;
      }
    >();
    for (const c of erp.customers) {
      if (c.deletedAt || !c.referredByCustomerId) continue;
      const refCust = erp.customers.find((x) => x.customerId === c.referredByCustomerId);
      const cur = referrerMap.get(c.referredByCustomerId) || {
        referrerCustomerId: c.referredByCustomerId,
        referrerName: refCust?.fullName || c.referredByCustomerId,
        referredCount: 0,
        totalCredited: 0,
        totalReversed: 0,
        earningEvents: 0,
      };
      cur.referredCount += 1;
      referrerMap.set(c.referredByCustomerId, cur);
    }
    for (const r of referrals) {
      const refCust = erp.customers.find((x) => x.customerId === r.referrerCustomerId);
      const cur = referrerMap.get(r.referrerCustomerId) || {
        referrerCustomerId: r.referrerCustomerId,
        referrerName: refCust?.fullName || r.referrerCustomerId,
        referredCount: 0,
        totalCredited: 0,
        totalReversed: 0,
        earningEvents: 0,
      };
      if (r.status === 'CREDITED') {
        cur.totalCredited = round2(cur.totalCredited + r.earnedAmount);
        cur.earningEvents += 1;
      } else if (r.status === 'REVERSED') {
        cur.totalReversed = round2(cur.totalReversed + r.earnedAmount);
      }
      referrerMap.set(r.referrerCustomerId, cur);
    }

    const totalRewardDiscountGranted = round2(
      discountedApps.reduce((s, a) => s + Number(a.totalRewardDiscountAmount ?? 0), 0) +
        discountedCscOrders.reduce((s, o) => s + Number(o.totalRewardDiscountAmount ?? 0), 0)
    );

    return ok(res, {
      filters: { dateFrom, dateTo, serviceName },
      dailyPoolToday: getDailyScratchPoolStats(erp, undefined, { revealedOnly: !isMasterAdmin }),
      scratchSummary: {
        totalIssued: cards.length,
        winnersCount: visibleCards.filter((c) => c.outcome === 'WON' && c.status !== 'REVERSED').length,
        consolationCount: visibleCards.filter((c) => c.outcome === 'CONSOLATION').length,
        unscratchedCount: cards.filter((c) => c.status === 'UNSCRATCHED').length,
        expiredCount: cards.filter((c) => c.status === 'EXPIRED').length,
        reversedCount: cards.filter((c) => c.status === 'REVERSED').length,
        totalWonAmount: round2(
          visibleCards
            .filter((c) => c.outcome === 'WON' && c.status !== 'REVERSED')
            .reduce((s, c) => s + c.prizeAmount, 0)
        ),
        totalRedeemedAmount: round2(visibleCards.reduce((s, c) => s + c.redeemedAmount, 0)),
        totalRemainingAmount: round2(
          visibleCards
            .filter((c) => c.status === 'SCRATCHED' && c.outcome === 'WON')
            .reduce((s, c) => s + c.remainingAmount, 0)
        ),
      },
      referralSummary: {
        totalEarningEvents: referrals.length,
        totalCreditedAmount: round2(referrals.filter((r) => r.status === 'CREDITED').reduce((s, r) => s + r.earnedAmount, 0)),
        totalReversedAmount: round2(referrals.filter((r) => r.status === 'REVERSED').reduce((s, r) => s + r.earnedAmount, 0)),
        referrers: Array.from(referrerMap.values()).sort((a, b) => b.totalCredited - a.totalCredited),
      },
      discountSummary: {
        discountedInvoicesCount: discountedApps.length + discountedCscOrders.length,
        totalRewardDiscountGranted,
        totalScratchDiscountGranted: round2(
          discountedApps.reduce((s, a) => s + Number(a.scratchDiscountAmount ?? 0), 0) +
            discountedCscOrders.reduce((s, o) => s + Number(o.scratchDiscountAmount ?? 0), 0)
        ),
        totalReferralDiscountGranted: round2(
          discountedApps.reduce((s, a) => s + Number(a.referralDiscountAmount ?? 0), 0) +
            discountedCscOrders.reduce((s, o) => s + Number(o.referralDiscountAmount ?? 0), 0)
        ),
      },
      feedbackAnalytics: feedbackRes.analytics,
      anomaliesAndReversals: ledgerFiltered
        .filter((e) => e.entryType === 'REVERSAL' || e.entryType === 'ADJUSTMENT' || e.entryType === 'EXPIRY')
        .slice(0, 100),
      campaignAuditLogs: erp.campaignAuditLogs.filter((l) => inDateRange(l.createdAt)).slice(0, 100),
      cards: cards
        .slice(0, 150)
        .map((c) => redactScratchCardForClient(c, { allowUnrevealedPrize: false }) as ScratchCardRecord),
      referrals: referrals.slice(0, 150),
      canExportReports: securityStore.hasFeedbackRewardsPermission(actor, 'feedback_rewards.export'),
    });
  });

  // 8. Dedicated CSV Export Endpoint (Separate feedback_rewards.export Permission, Zero Unrevealed Prizes)
  app.get('/api/erp/rewards/reports/export', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      actor.role === 'CUSTOMER' ||
      !securityStore.hasFeedbackRewardsPermission(actor, 'feedback_rewards.export')
    ) {
      return fail(res, 'Forbidden: Exporting rewards reports requires feedback_rewards.export permission.', 403);
    }

    const csvCell = (val: unknown): string => {
      const s = String(val ?? '');
      // Formula-injection neutralization
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return `"${safe.replace(/"/g, '""')}"`;
    };

    const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
    const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
    const serviceName = typeof req.query.serviceName === 'string' ? req.query.serviceName.trim() : '';
    const customerIdFilter = typeof req.query.customerId === 'string' ? req.query.customerId.trim().toLowerCase() : '';
    const inDateRange = (iso?: string | null) => {
      const d = String(iso || '').slice(0, 10);
      if (!d) return true;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      return true;
    };

    const cards = erp.scratchCards.filter((c) => {
      if (!inDateRange(c.campaignDate || c.issuedAt)) return false;
      if (serviceName && serviceName !== 'ALL' && !(c.serviceName || '').toLowerCase().includes(serviceName.toLowerCase())) return false;
      if (customerIdFilter && !`${c.customerId} ${c.customerName}`.toLowerCase().includes(customerIdFilter)) return false;
      return true;
    });
    const revealedCards = cards.filter((c) => c.status !== 'UNSCRATCHED');
    const referrals = erp.referralEarnings.filter((r) => inDateRange(r.createdAt));
    const discountedApps = erp.applications.filter((a) => inDateRange(a.createdAt) && Number(a.totalRewardDiscountAmount ?? 0) > 0);
    const totalDiscount = round2(discountedApps.reduce((s, a) => s + Number(a.totalRewardDiscountAmount ?? 0), 0));
    const poolToday = getDailyScratchPoolStats(erp, undefined, { revealedOnly: false });

    const rows: unknown[][] = [
      ['Section', 'Metric', 'Value'],
      ['Aggregate Liability', 'Daily Pool Budget', poolToday.dailyPoolAmount],
      ['Aggregate Liability', 'Total Allocated Today (Aggregate)', poolToday.totalAllocatedToday],
      ['Aggregate Liability', 'Remaining Pool Budget', poolToday.remainingBudget],
      ['Scratch Summary', 'Total Issued', cards.length],
      ['Scratch Summary', 'Unscratched (Prize Hidden)', cards.filter((c) => c.status === 'UNSCRATCHED').length],
      ['Scratch Summary', 'Revealed Winners', revealedCards.filter((c) => c.outcome === 'WON' && c.status !== 'REVERSED').length],
      ['Scratch Summary', 'Revealed Won Amount', round2(revealedCards.filter((c) => c.outcome === 'WON' && c.status !== 'REVERSED').reduce((s, c) => s + c.prizeAmount, 0))],
      ['Scratch Summary', 'Total Redeemed Amount', round2(revealedCards.reduce((s, c) => s + c.redeemedAmount, 0))],
      ['Referral Summary', 'Total Earning Events', referrals.length],
      ['Referral Summary', 'Total Credited Amount', round2(referrals.filter((r) => r.status === 'CREDITED').reduce((s, r) => s + r.earnedAmount, 0))],
      ['Referral Summary', 'Total Reversed Amount', round2(referrals.filter((r) => r.status === 'REVERSED').reduce((s, r) => s + r.earnedAmount, 0))],
      ['Discount Summary', 'Discounted Invoices', discountedApps.length],
      ['Discount Summary', 'Total Reward Discount Granted', totalDiscount],
    ];
    const csv = rows.map((r) => r.map(csvCell).join(',')).join('\n');
    const filename = `feedback-rewards-mis-${dateFrom || 'all'}-to-${dateTo || 'all'}.csv`;

    securityStore.addAuditLog({
      actorUserId: actor.userId,
      action: 'EXPORT_REWARDS_REPORT_CSV',
      targetType: 'rewards_report',
      targetId: filename,
      details: `Exported rewards MIS CSV (${dateFrom || 'all'} to ${dateTo || 'all'}).`,
      ipAddress: getIp(req),
    });

    return ok(res, { filename, csv }, 'CSV report generated.');
  });
}
