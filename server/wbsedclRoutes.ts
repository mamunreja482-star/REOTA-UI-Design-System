import { Application, Request, Response } from 'express';
import { ErpStore } from './erpStore.js';
import { fromPaise, toPaise } from '../shared/billingDiscount.js';
import {
  WBSEDCL_SERVICE_FORM_FIELDS,
  WBSEDCL_SERVICE_ID,
  WBSEDCL_SERVICE_NAME,
  computeWbsedclPricing,
  normalizeWbsedclOverflowRule,
  normalizeWbsedclSlab,
  type WbsedclChargeSlab,
} from '../shared/wbsedclConfig.js';

import { stripUndefinedForFirestore } from './referenceFirestoreAdapter.js';

const round2 = (n: number): number => fromPaise(toPaise(n));

export function registerWbsedclRoutes(
  app: Application,
  erpStore: ErpStore,
  requireAuth: any
): void {

  const requireAdmin = (req: any, res: Response, next: () => void) => {
    const role = String(req.authUser?.role ?? '').toUpperCase();
    if (role !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        message: 'Access denied: Admin role required for WBSEDCL slab management.',
        data: null,
      });
    }
    return next();
  };

  const recordSettingsHistory = (params: {
    settingName: string;
    oldValue: string;
    newValue: string;
    reason: string;
    actorUserId: string;
    now: string;
  }) => {
    const p3 = erpStore.phase03Store;
    const nextId =
      p3.settingsHistory.length > 0
        ? Math.max(...p3.settingsHistory.map((h) => Number(h.id) || 0)) + 1
        : 1;
    p3.settingsHistory.unshift({
      id: nextId,
      settingModule: 'WBSEDCL Bill Payment',
      settingName: params.settingName,
      oldValue: params.oldValue,
      newValue: params.newValue,
      changeReason: params.reason,
      changedBy: params.actorUserId,
      approvedBy: params.actorUserId,
      createdAt: params.now,
    });
  };

  const buildConfigPayload = () => {
    erpStore.ensureWbsedclSlabsSeeded();
    const cfg = erpStore.phase03Store.wbsedclSlabConfig;
    const svc = erpStore.services.find((s) => !s.deletedAt && s.serviceId === WBSEDCL_SERVICE_ID);
    const activeVer = svc
      ? svc.formVersions.find((v) => v.versionNo === svc.currentFormVersion) ??
        svc.formVersions[svc.formVersions.length - 1]
      : undefined;
    return {
      serviceId: WBSEDCL_SERVICE_ID,
      serviceName: svc?.name || WBSEDCL_SERVICE_NAME,
      formVersion: svc?.currentFormVersion ?? 1,
      formSchema: activeVer?.fields ?? WBSEDCL_SERVICE_FORM_FIELDS,
      config: {
        configId: cfg.configId,
        serviceId: cfg.serviceId,
        currentVersion: cfg.currentVersion,
        effectiveDate: cfg.effectiveDate,
        slabs: cfg.slabs,
        overflowRule: cfg.overflowRule,
        receiptCharge: cfg.receiptCharge,
        updatedAt: cfg.updatedAt,
        updatedBy: cfg.updatedBy,
      },
      history: cfg.history || [],
    };
  };

  app.get('/api/wbsedcl/config', requireAuth, (_req: Request, res: Response) => {
    return res.json({
      success: true,
      data: buildConfigPayload(),
    });
  });

  app.put('/api/wbsedcl/config', requireAuth, requireAdmin, (req: any, res: Response) => {
    erpStore.ensureWbsedclSlabsSeeded();
    const p3 = erpStore.phase03Store;
    const prev = p3.wbsedclSlabConfig;
    const body = req.body || {};
    const now = new Date().toISOString();
    const actor = req.authUser?.userId || 'ADMIN';

    const rawSlabs = Array.isArray(body.slabs) ? body.slabs : prev.slabs;
    const normalizedSlabs: WbsedclChargeSlab[] = [];
    for (let i = 0; i < rawSlabs.length; i++) {
      const normalized = normalizeWbsedclSlab(rawSlabs[i], i + 1, now);
      if (!normalized) {
        return res.status(422).json({
          success: false,
          message: `Invalid slab at index ${i + 1}: check fromAmount, toAmount (>= fromAmount), and charge (>= 0).`,
          data: null,
        });
      }
      normalizedSlabs.push({ ...normalized, updatedAt: now, updatedBy: actor });
    }
    if (normalizedSlabs.length === 0) {
      return res.status(422).json({
        success: false,
        message: 'At least one valid WBSEDCL slab is required.',
        data: null,
      });
    }

    const overflowInput = body.overflowRule !== undefined ? body.overflowRule : prev.overflowRule;
    if (overflowInput && typeof overflowInput === 'object') {
      const step = Number((overflowInput as any).stepAmount);
      const chg = Number((overflowInput as any).chargePerStep);
      if (
        (overflowInput as any).stepAmount !== undefined &&
        (!Number.isFinite(step) || step <= 0)
      ) {
        return res.status(422).json({
          success: false,
          message: 'Overflow step amount must be a positive number.',
          data: null,
        });
      }
      if (
        (overflowInput as any).chargePerStep !== undefined &&
        (!Number.isFinite(chg) || chg < 0)
      ) {
        return res.status(422).json({
          success: false,
          message: 'Overflow charge per step must be a non-negative number.',
          data: null,
        });
      }
    }
    const overflowRule = normalizeWbsedclOverflowRule(overflowInput);

    const receiptCharge =
      body.receiptCharge !== undefined && body.receiptCharge !== null && String(body.receiptCharge) !== ''
        ? Number(body.receiptCharge)
        : prev.receiptCharge;
    if (!Number.isFinite(receiptCharge) || receiptCharge < 0) {
      return res.status(422).json({
        success: false,
        message: 'Receipt charge must be a valid non-negative number.',
        data: null,
      });
    }

    const effectiveDate =
      typeof body.effectiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.effectiveDate.trim())
        ? body.effectiveDate.trim()
        : now.slice(0, 10);
    const reason = String(body.reason || 'Master Settings WBSEDCL slab update').trim().slice(0, 300);

    const updated = p3.updateWbsedclSlabConfig({
      slabs: normalizedSlabs,
      overflowRule,
      receiptCharge: round2(receiptCharge),
      effectiveDate,
      reason,
      actorUserId: actor,
      now,
    });

    recordSettingsHistory({
      settingName: `Slab Rules & Overflow (v${updated.currentVersion})`,
      oldValue: `v${prev.currentVersion} · ${prev.slabs.length} slabs · Overflow ₹${prev.overflowRule.chargePerStep}/₹${prev.overflowRule.stepAmount} · Rcpt ₹${prev.receiptCharge}`,
      newValue: `v${updated.currentVersion} · ${updated.slabs.length} slabs · Overflow ₹${updated.overflowRule.chargePerStep}/₹${updated.overflowRule.stepAmount} · Rcpt ₹${updated.receiptCharge} (Eff. ${updated.effectiveDate})`,
      reason,
      actorUserId: actor,
      now,
    });

    erpStore.activities.unshift({
      id: erpStore.nextNumericId('activity'),
      actorUserId: actor,
      actorRole: req.authUser?.role || 'ADMIN',
      action: 'WBSEDCL_SLAB_CONFIG_UPDATE',
      newValue: `Updated WBSEDCL slab config to v${updated.currentVersion} (effective ${updated.effectiveDate}) · ${updated.slabs.length} slabs · Overflow ₹${updated.overflowRule.chargePerStep}/₹${updated.overflowRule.stepAmount} · Rcpt ₹${updated.receiptCharge}`,
      ipAddress: req.ip || '127.0.0.1',
      createdAt: now,
    });

    return res.json({
      success: true,
      message: `WBSEDCL slab configuration saved as v${updated.currentVersion} (effective ${updated.effectiveDate}).`,
      data: buildConfigPayload(),
    });
  });

  app.get('/api/wbsedcl/slabs', requireAuth, (_req: Request, res: Response) => {
    erpStore.ensureWbsedclSlabsSeeded();
    return res.json({
      success: true,
      data: erpStore.phase03Store.wbsedclSlabConfig.slabs,
    });
  });

  app.post('/api/wbsedcl/slabs', requireAuth, requireAdmin, (req: any, res: Response) => {
    erpStore.ensureWbsedclSlabsSeeded();
    const p3 = erpStore.phase03Store;
    const prev = p3.wbsedclSlabConfig;
    const { fromAmount, toAmount, charge, effectiveDate, reason } = req.body || {};
    const from = Number(fromAmount);
    const to = Number(toAmount);
    const chg = Number(charge);

    if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(chg)) {
      return res.status(422).json({ success: false, message: 'fromAmount, toAmount, and charge must be valid numbers.', data: null });
    }
    if (from < 0 || to < from || chg < 0) {
      return res.status(422).json({ success: false, message: 'Invalid slab bounds or charge amount.', data: null });
    }

    const now = new Date().toISOString();
    const actor = req.authUser?.userId || 'ADMIN';
    const nextNum = prev.slabs.length + 1;
    let slabId = `SLAB-${nextNum}`;
    let suffix = nextNum;
    while (prev.slabs.some((s) => s.slabId === slabId)) {
      suffix += 1;
      slabId = `SLAB-${suffix}`;
    }
    const newSlab: WbsedclChargeSlab = {
      slabId,
      fromAmount: round2(from),
      toAmount: round2(to),
      charge: round2(chg),
      status: 'active',
      version: prev.currentVersion + 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: actor,
    };

    const updated = p3.updateWbsedclSlabConfig({
      slabs: [...prev.slabs, newSlab],
      effectiveDate: typeof effectiveDate === 'string' ? effectiveDate : undefined,
      reason: String(reason || `Added slab ${newSlab.slabId} (${from}-${to} -> ₹${chg})`),
      actorUserId: actor,
      now,
    });

    recordSettingsHistory({
      settingName: `Slab Added (${newSlab.slabId})`,
      oldValue: `v${prev.currentVersion} (${prev.slabs.length} slabs)`,
      newValue: `v${updated.currentVersion} · ${newSlab.slabId}: ₹${from}–₹${to} -> ₹${chg}`,
      reason: String(reason || 'WBSEDCL slab added'),
      actorUserId: actor,
      now,
    });

    erpStore.activities.unshift({
      id: erpStore.nextNumericId('activity'),
      actorUserId: actor,
      actorRole: req.authUser?.role || 'ADMIN',
      action: 'WBSEDCL_SLAB_ADD',
      newValue: `Added WBSEDCL slab ${newSlab.slabId} (${from}-${to} -> ₹${chg}) · Config v${updated.currentVersion}`,
      ipAddress: req.ip || '127.0.0.1',
      createdAt: now,
    });

    return res.status(201).json({
      success: true,
      message: 'WBSEDCL slab created successfully.',
      data: newSlab,
    });
  });

  app.put('/api/wbsedcl/slabs/:slabId', requireAuth, requireAdmin, (req: any, res: Response) => {
    erpStore.ensureWbsedclSlabsSeeded();
    const p3 = erpStore.phase03Store;
    const prev = p3.wbsedclSlabConfig;
    const { slabId } = req.params;
    const existing = prev.slabs.find((s) => s.slabId === slabId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Slab not found.', data: null });
    }

    const { fromAmount, toAmount, charge, status, effectiveDate, reason } = req.body || {};
    const now = new Date().toISOString();
    const actor = req.authUser?.userId || 'ADMIN';

    const nextFrom = fromAmount !== undefined ? Number(fromAmount) : existing.fromAmount;
    const nextTo = toAmount !== undefined ? Number(toAmount) : existing.toAmount;
    const nextCharge = charge !== undefined ? Number(charge) : existing.charge;
    if (!Number.isFinite(nextFrom) || !Number.isFinite(nextTo) || !Number.isFinite(nextCharge) || nextFrom < 0 || nextTo < nextFrom || nextCharge < 0) {
      return res.status(422).json({ success: false, message: 'Invalid slab bounds or charge amount.', data: null });
    }

    const updatedSlab: WbsedclChargeSlab = {
      ...existing,
      fromAmount: round2(nextFrom),
      toAmount: round2(nextTo),
      charge: round2(nextCharge),
      status: status === 'active' || status === 'inactive' ? status : existing.status,
      version: existing.version + 1,
      updatedAt: now,
      updatedBy: actor,
    };

    const nextSlabs = prev.slabs.map((s) => (s.slabId === slabId ? updatedSlab : s));
    const updatedCfg = p3.updateWbsedclSlabConfig({
      slabs: nextSlabs,
      effectiveDate: typeof effectiveDate === 'string' ? effectiveDate : undefined,
      reason: String(reason || `Edited slab ${slabId} (slab v${updatedSlab.version})`),
      actorUserId: actor,
      now,
    });

    recordSettingsHistory({
      settingName: `Slab Edited (${slabId})`,
      oldValue: `₹${existing.fromAmount}–₹${existing.toAmount} -> ₹${existing.charge} (${existing.status})`,
      newValue: `v${updatedCfg.currentVersion} · ₹${updatedSlab.fromAmount}–₹${updatedSlab.toAmount} -> ₹${updatedSlab.charge} (${updatedSlab.status})`,
      reason: String(reason || 'WBSEDCL slab edited'),
      actorUserId: actor,
      now,
    });

    erpStore.activities.unshift({
      id: erpStore.nextNumericId('activity'),
      actorUserId: actor,
      actorRole: req.authUser?.role || 'ADMIN',
      action: 'WBSEDCL_SLAB_EDIT',
      newValue: `Edited WBSEDCL slab ${updatedSlab.slabId} (v${updatedSlab.version}) · Config v${updatedCfg.currentVersion}`,
      ipAddress: req.ip || '127.0.0.1',
      createdAt: now,
    });

    return res.json({
      success: true,
      message: 'WBSEDCL slab updated successfully.',
      data: updatedSlab,
    });
  });

  app.patch('/api/wbsedcl/slabs/:slabId/disable', requireAuth, requireAdmin, (req: any, res: Response) => {
    erpStore.ensureWbsedclSlabsSeeded();
    const p3 = erpStore.phase03Store;
    const prev = p3.wbsedclSlabConfig;
    const { slabId } = req.params;
    const existing = prev.slabs.find((s) => s.slabId === slabId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Slab not found.', data: null });
    }

    const now = new Date().toISOString();
    const actor = req.authUser?.userId || 'ADMIN';
    const disabledSlab: WbsedclChargeSlab = {
      ...existing,
      status: 'inactive',
      version: existing.version + 1,
      updatedAt: now,
      updatedBy: actor,
    };

    const nextSlabs = prev.slabs.map((s) => (s.slabId === slabId ? disabledSlab : s));
    const updatedCfg = p3.updateWbsedclSlabConfig({
      slabs: nextSlabs,
      reason: `Disabled slab ${slabId}`,
      actorUserId: actor,
      now,
    });

    recordSettingsHistory({
      settingName: `Slab Disabled (${slabId})`,
      oldValue: `active (v${existing.version})`,
      newValue: `inactive (v${disabledSlab.version}) · Config v${updatedCfg.currentVersion}`,
      reason: `Disabled WBSEDCL slab ${slabId}`,
      actorUserId: actor,
      now,
    });

    erpStore.activities.unshift({
      id: erpStore.nextNumericId('activity'),
      actorUserId: actor,
      actorRole: req.authUser?.role || 'ADMIN',
      action: 'WBSEDCL_SLAB_DISABLE',
      newValue: `Disabled WBSEDCL slab ${disabledSlab.slabId} · Config v${updatedCfg.currentVersion}`,
      ipAddress: req.ip || '127.0.0.1',
      createdAt: now,
    });

    return res.json({
      success: true,
      message: 'WBSEDCL slab disabled successfully.',
      data: disabledSlab,
    });
  });

  app.post('/api/wbsedcl/pay', requireAuth, async (req: any, res: Response) => {
    erpStore.ensureWbsedclSlabsSeeded();
    const {
      customerId,
      consumerId,
      installationNo,
      billDate,
      installmentId,
      billAmount,
      paymentMethod,
      idempotencyKey,
    } = req.body || {};

    const cleanCustId = String(customerId ?? consumerId ?? '').trim();
    const cleanConsumerId = String(consumerId ?? '').replace(/\D/g, '').trim();
    const cleanInstallationNo = String(installationNo ?? '').replace(/\D/g, '').trim();
    const cleanBillDate =
      typeof billDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(billDate.trim())
        ? billDate.trim()
        : '';
    const cleanInstId = String(installmentId ?? '').trim();
    const bill = Number(billAmount);

    if (!cleanCustId) {
      return res.status(422).json({ success: false, message: 'Customer / Consumer ID is required and cannot be empty.', data: null });
    }
    if (cleanConsumerId && !/^\d{9}$/.test(cleanConsumerId)) {
      return res.status(422).json({ success: false, message: 'Consumer ID must be exactly 9 digits.', data: null });
    }
    if (cleanInstallationNo && !/^\d{8}$/.test(cleanInstallationNo)) {
      return res.status(422).json({ success: false, message: 'Installation No must be exactly 8 digits when provided.', data: null });
    }
    if (!cleanInstId) {
      return res.status(422).json({ success: false, message: 'Installment ID is required and cannot be empty.', data: null });
    }
    if (!Number.isFinite(bill) || bill < 0) {
      return res.status(422).json({ success: false, message: 'Valid bill amount >= 0 is required.', data: null });
    }

    const cleanKey = String(idempotencyKey ?? '').trim();
    if (cleanKey) {
      const existing = erpStore.wbsedclTransactions.find((t) => t.idempotencyKey === cleanKey);
      if (existing) {
        return res.json({
          success: true,
          message: 'Idempotent replay: transaction already processed.',
          data: existing,
        });
      }
    }

    const nowMs = Date.now();
    const recentDup = erpStore.wbsedclTransactions.find(
      (t) =>
        t.customerId === cleanCustId &&
        t.installmentId === cleanInstId &&
        t.billAmount === round2(bill) &&
        nowMs - new Date(t.createdAt).getTime() < 10000
    );
    if (recentDup) {
      return res.json({
        success: true,
        message: 'Duplicate submit prevented.',
        data: recentDup,
      });
    }

    const pricing = computeWbsedclPricing(erpStore.phase03Store.wbsedclSlabConfig, bill);
    const now = new Date().toISOString();
    const p3Seq = erpStore.phase03Store.docSequence;
    const actor = req.authUser?.userId || 'SYSTEM';
    const headerIdemKey = String(req.headers?.['idempotency-key'] || '').trim();
    const effectiveIdemKey = cleanKey || headerIdemKey || undefined;
    let transactionId: string;
    try {
      transactionId = await p3Seq.allocateAtomicTransactionId(new Date(), {
        idempotencyKey: effectiveIdemKey,
        actorUserId: actor,
      });
    } catch (err) {
      const status =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 503;
      const message =
        err instanceof Error
          ? err.message
          : 'Central reference generator is unavailable for transaction allocation. Nothing was saved.';
      return res.status(status).json({
        success: false,
        message,
        data: null,
        code: 'REFERENCE_STORE_UNAVAILABLE',
      });
    }
    if (effectiveIdemKey) {
      const replay = erpStore.wbsedclTransactions.find((t) => t.transactionId === transactionId);
      if (replay) {
        return res.json({
          success: true,
          message: 'Idempotent replay: transaction already processed.',
          data: replay,
        });
      }
    }
    const resolvedPaymentMethod =
      paymentMethod === 'UPI' || paymentMethod === 'Card' || paymentMethod === 'Bank Transfer'
        ? paymentMethod
        : 'Cash';
    const wbsNotes = `WBSEDCL Bill Payment · Customer ID: ${cleanCustId}${cleanConsumerId ? ` · Consumer: ${cleanConsumerId}` : ''}${cleanInstallationNo ? ` · InstNo: ${cleanInstallationNo}` : ''}${cleanBillDate ? ` · Bill Date: ${cleanBillDate}` : ''} · Installment ID: ${cleanInstId} · Bill: ₹${pricing.billAmount} + Svc: ₹${pricing.serviceCharge} + Rcpt: ₹${pricing.receiptCharge} (Slab v${pricing.slabConfigVersion})`;

    let txRecord: Record<string, unknown>;
    let paymentRecord: Record<string, unknown>;
    let receiptNo = '';
    try {
      if (p3Seq.universal.isNewReferenceEnabled('RC')) {
        const refDb = p3Seq.universal.getFirestore() as {
          collection: (name: string) => { doc: (id: string) => unknown };
        } | null;
        const created = await p3Seq.createRecordWithTransaction(
          'RC',
          { transactionId, customerId: cleanCustId, installmentId: cleanInstId, amount: pricing.netPayable },
          async (tx, payload) => {
            const candidateTx = {
              transactionId,
              receiptNo: payload.referenceNo,
              customerId: cleanCustId,
              ...(cleanConsumerId ? { consumerId: cleanConsumerId } : {}),
              ...(cleanInstallationNo ? { installationNo: cleanInstallationNo } : {}),
              ...(cleanBillDate ? { billDate: cleanBillDate } : {}),
              installmentId: cleanInstId,
              billAmount: pricing.billAmount,
              serviceCharge: pricing.serviceCharge,
              receiptCharge: pricing.receiptCharge,
              amount: pricing.netPayable,
              slabId: pricing.slabId,
              slabVersion: pricing.slabVersion,
              slabConfigVersion: pricing.slabConfigVersion,
              effectiveDate: pricing.effectiveDate,
              overflowApplied: pricing.overflowApplied,
              overflowSteps: pricing.overflowSteps,
              overflowAmount: pricing.overflowAmount,
              paymentMethod: resolvedPaymentMethod,
              verificationStatus: 'Confirmed',
              serviceId: WBSEDCL_SERVICE_ID,
              serviceName: WBSEDCL_SERVICE_NAME,
              customerName: `Customer ${cleanCustId}`,
              recordedBy: actor,
              createdAt: now,
              idempotencyKey: cleanKey || undefined,
            };
            const candidatePayment = {
              id: erpStore.payments.length + 1,
              transactionId,
              receiptNo: payload.referenceNo,
              applicationNo: `WBSEDCL-${cleanInstId}`,
              customerId: cleanCustId,
              customerName: `Customer ${cleanCustId}`,
              serviceId: WBSEDCL_SERVICE_ID,
              serviceName: WBSEDCL_SERVICE_NAME,
              counterCode: 'COUNTER-1',
              collectedBy: actor,
              paymentType: 'Full' as const,
              paymentMethod: resolvedPaymentMethod as any,
              amount: pricing.netPayable,
              verificationStatus: 'Confirmed' as const,
              verifiedBy: actor,
              verifiedAt: now,
              recordedAt: now,
              notes: wbsNotes,
            };
            const txWriter = tx as { set?: (ref: unknown, data: Record<string, unknown>) => void } | null;
            if (refDb && txWriter && typeof txWriter.set === 'function') {
              txWriter.set(refDb.collection('wbsedclTransactions').doc(transactionId), stripUndefinedForFirestore(candidateTx));
              txWriter.set(refDb.collection('payments').doc(transactionId), stripUndefinedForFirestore(candidatePayment));
            }
            return { txRecord: candidateTx, paymentRecord: candidatePayment };
          },
          {
            idempotencyKey: effectiveIdemKey ? `${effectiveIdemKey}:rc` : undefined,
            actorUserId: actor,
            onReplay: (_tx, existingRef) => {
              const foundTx = erpStore.wbsedclTransactions.find(
                (t) => t.receiptNo === existingRef.referenceNo || t.transactionId === transactionId
              );
              const foundPay = erpStore.payments.find(
                (p) => p.receiptNo === existingRef.referenceNo || p.transactionId === transactionId
              );
              return foundTx
                ? { txRecord: foundTx as unknown as Record<string, unknown>, paymentRecord: (foundPay ?? {}) as unknown as Record<string, unknown> }
                : (undefined as unknown as { txRecord: Record<string, unknown>; paymentRecord: Record<string, unknown> });
            },
          }
        );
        if (created.ref.idempotentReplay && created.record?.txRecord) {
          return res.json({
            success: true,
            message: 'Idempotent replay: transaction already processed.',
            data: created.record.txRecord,
          });
        }
        receiptNo = created.ref.referenceNo;
        txRecord = created.record.txRecord;
        paymentRecord = created.record.paymentRecord;
      } else {
        receiptNo = p3Seq.allocateNextSync('RECEIPT', erpStore.phase03Store.globalConfig.prefixes.RECEIPT);
        txRecord = {
          transactionId,
          receiptNo,
          customerId: cleanCustId,
          ...(cleanConsumerId ? { consumerId: cleanConsumerId } : {}),
          ...(cleanInstallationNo ? { installationNo: cleanInstallationNo } : {}),
          ...(cleanBillDate ? { billDate: cleanBillDate } : {}),
          installmentId: cleanInstId,
          billAmount: pricing.billAmount,
          serviceCharge: pricing.serviceCharge,
          receiptCharge: pricing.receiptCharge,
          amount: pricing.netPayable,
          slabId: pricing.slabId,
          slabVersion: pricing.slabVersion,
          slabConfigVersion: pricing.slabConfigVersion,
          effectiveDate: pricing.effectiveDate,
          overflowApplied: pricing.overflowApplied,
          overflowSteps: pricing.overflowSteps,
          overflowAmount: pricing.overflowAmount,
          paymentMethod: resolvedPaymentMethod,
          verificationStatus: 'Confirmed',
          serviceId: WBSEDCL_SERVICE_ID,
          serviceName: WBSEDCL_SERVICE_NAME,
          customerName: `Customer ${cleanCustId}`,
          recordedBy: actor,
          createdAt: now,
          idempotencyKey: cleanKey || undefined,
        };
        paymentRecord = {
          id: erpStore.payments.length + 1,
          transactionId,
          receiptNo,
          applicationNo: `WBSEDCL-${cleanInstId}`,
          customerId: cleanCustId,
          customerName: `Customer ${cleanCustId}`,
          serviceId: WBSEDCL_SERVICE_ID,
          serviceName: WBSEDCL_SERVICE_NAME,
          counterCode: 'COUNTER-1',
          collectedBy: actor,
          paymentType: 'Full' as const,
          paymentMethod: resolvedPaymentMethod as any,
          amount: pricing.netPayable,
          verificationStatus: 'Confirmed' as const,
          verifiedBy: actor,
          verifiedAt: now,
          recordedAt: now,
          notes: wbsNotes,
        };
      }
    } catch (err) {
      const status =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 503;
      const message =
        err instanceof Error
          ? err.message
          : 'Central reference generator is unavailable for receipt allocation. Nothing was saved.';
      return res.status(status).json({
        success: false,
        message,
        data: null,
        code: 'REFERENCE_STORE_UNAVAILABLE',
      });
    }

    erpStore.wbsedclTransactions.unshift(txRecord as unknown as (typeof erpStore.wbsedclTransactions)[number]);

    erpStore.payments.unshift(paymentRecord as unknown as (typeof erpStore.payments)[number]);

    erpStore.activities.unshift({
      id: erpStore.nextNumericId('activity'),
      actorUserId: actor,
      actorRole: req.authUser?.role || 'STAFF',
      action: 'WBSEDCL_BILL_PAYMENT',
      newValue: `Collected WBSEDCL bill ${receiptNo} for ${cleanCustId} · Installment ${cleanInstId} · Bill ₹${pricing.billAmount} + Svc ₹${pricing.serviceCharge} + Rcpt ₹${pricing.receiptCharge} = ₹${pricing.netPayable} (Slab v${pricing.slabConfigVersion})`,
      ipAddress: req.ip || '127.0.0.1',
      createdAt: now,
    });

    return res.status(201).json({
      success: true,
      message: 'WBSEDCL bill payment processed successfully.',
      data: txRecord,
    });
  });
}
