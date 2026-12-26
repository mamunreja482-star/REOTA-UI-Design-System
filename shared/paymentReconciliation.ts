import {
  computeApplicationPaymentState,
  computeUnifiedKpiSummary,
  formatPaymentStatusLabel,
  getKolkataTodayIso,
  isPaymentVoided,
  roundCurrency2,
  type LedgerApplicationLike,
  type LedgerPaymentLike,
  type LedgerRefundLike,
  type PaymentCorrectionRecord,
  type PvcOrderDueLike,
  type UnifiedKpiSummary,
} from './paymentLedger.js';

export type PaymentReconciliationIssue =
  | 'MISSING_STORED_SUMMARY'
  | 'PAID_MISMATCH'
  | 'DUE_MISMATCH'
  | 'NET_PAYABLE_MISMATCH'
  | 'STATUS_MISMATCH'
  | 'CANCELLED_WITH_STORED_DUE';

export interface ReconciliationApplicationInput extends LedgerApplicationLike {
  archivedAt?: string | null;
  deletedAt?: string | null;
  paidAmount?: number | null;
  dueAmount?: number | null;
  netPayable?: number | null;
  paymentStatus?: string | null;
  customerSnapshot?: {
    fullName?: string;
    mobile?: string;
  };
  financialSummary?: {
    netPayable?: number;
    totalPaid?: number;
    netCollected?: number;
    balanceDue?: number;
    paymentStatus?: string;
    paymentStatusDisplay?: string;
  } | null;
}

export interface ReconciliationPaymentInput extends LedgerPaymentLike {
  recordedAt?: string | null;
  paymentMethod?: string | null;
  customerName?: string | null;
}

export interface ReconciliationRefundInput extends LedgerRefundLike {
  processedAt?: string | null;
  createdAt?: string | null;
}

export interface ReconciliationCorrectionInput extends PaymentCorrectionRecord {
  approvedAt?: string | null;
}

export interface PaymentReconciliationMismatchRow {
  applicationNo: string;
  customerId: string;
  customerName: string;
  applicationStatus: string;
  receiptCount: number;
  storedNetPayable: number | null;
  calculatedNetPayable: number;
  netPayableDiff: number;
  storedPaidAmount: number | null;
  calculatedPaidAmount: number;
  paidDiff: number;
  storedNetCollected: number | null;
  calculatedNetCollected: number;
  storedDueAmount: number | null;
  calculatedDueAmount: number;
  dueDiff: number;
  storedPaymentStatus: string | null;
  calculatedPaymentStatus: string;
  storedSource?: 'top-level' | 'financialSummary' | 'missing';
  paidComparisonBasis?: 'netCollected' | 'totalPaid';
  issues: PaymentReconciliationIssue[];
}

export interface OrphanReceiptRow {
  transactionId: string;
  receiptNo: string;
  applicationNo: string;
  customerId: string;
  customerName: string;
  amount: number;
  entryKind: string;
  recordedAt: string;
  reason: 'MISSING_APPLICATION_NO' | 'APPLICATION_NOT_FOUND';
}

export interface PaymentReconciliationReport {
  readOnly: true;
  dryRun: true;
  generatedAt: string;
  asOfDateKolkata: string;
  dataSource: 'erp-memory-snapshot' | 'firestore-live';
  totals: {
    scannedApplications: number;
    matchedApplications: number;
    mismatchedApplications: number;
    totalStoredPaid: number;
    totalCalculatedPaid: number;
    totalPaidDiff: number;
    totalStoredDue: number;
    totalCalculatedDue: number;
    totalDueDiff: number;
    orphanReceiptsCount: number;
    orphanReceiptsAmount: number;
    totalAdvanceCredit: number;
  };
  kpiSummary: UnifiedKpiSummary;
  mismatches: PaymentReconciliationMismatchRow[];
  orphanReceipts: OrphanReceiptRow[];
}

function toPaise(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((Number(n) + Number.EPSILON) * 100);
}

function fromPaise(p: number): number {
  if (!Number.isFinite(p)) return 0;
  return Math.round(p) / 100;
}

/**
 * Pure, read-only (dry-run) reconciliation audit comparing stored application
 * paidAmount/dueAmount (or financialSummary) values against authoritative
 * receipts/refunds/corrections. Mutates nothing.
 */
export function buildPaymentReconciliationReport(params: {
  applications: ReconciliationApplicationInput[];
  payments: ReconciliationPaymentInput[];
  refunds?: ReconciliationRefundInput[];
  corrections?: ReconciliationCorrectionInput[];
  pvcOrders?: PvcOrderDueLike[];
  deletedApplicationNos?: Set<string> | string[];
  generatedAt?: string;
  asOfDateKolkata?: string;
  dataSource?: 'erp-memory-snapshot' | 'firestore-live';
}): PaymentReconciliationReport {
  const {
    applications = [],
    payments = [],
    refunds = [],
    corrections = [],
    pvcOrders = [],
    dataSource = 'erp-memory-snapshot',
  } = params;

  const deletedSet =
    params.deletedApplicationNos instanceof Set
      ? params.deletedApplicationNos
      : new Set(params.deletedApplicationNos ?? []);

  const generatedAt = params.generatedAt || new Date().toISOString();
  const asOfDateKolkata = params.asOfDateKolkata || getKolkataTodayIso(generatedAt);

  const activeApps = applications.filter((a) => {
    if (!a || !a.applicationNo) return false;
    if (a.archivedAt || a.deletedAt) return false;
    if (deletedSet.has(a.applicationNo)) return false;
    return true;
  });

  const activeAppNos = new Set(activeApps.map((a) => String(a.applicationNo).trim()));
  const approvedCorrections = corrections.filter((c) => c.status === 'Approved');

  const paymentsByApp = new Map<string, ReconciliationPaymentInput[]>();
  const refundsByApp = new Map<string, ReconciliationRefundInput[]>();
  const correctionsByApp = new Map<string, ReconciliationCorrectionInput[]>();

  let totalAdvanceCreditPaise = 0;
  const orphanReceipts: OrphanReceiptRow[] = [];
  let orphanReceiptsAmountPaise = 0;

  for (const p of payments) {
    const appNo = String(p.applicationNo || '').trim();
    const entryKind = String(p.entryKind || '').trim().toUpperCase();
    const confirmedAndActive =
      p.verificationStatus === 'Confirmed' && !isPaymentVoided(p, approvedCorrections);

    if (entryKind === 'ADVANCE_CREDIT') {
      if (confirmedAndActive) {
        totalAdvanceCreditPaise += Math.max(0, toPaise(Number(p.amount || 0)));
      }
      continue;
    }

    if (appNo) {
      const list = paymentsByApp.get(appNo);
      if (list) list.push(p);
      else paymentsByApp.set(appNo, [p]);
    }

    if (confirmedAndActive && (!appNo || !activeAppNos.has(appNo))) {
      const amt = roundCurrency2(Math.max(0, Number(p.amount || 0)));
      if (amt > 0) {
        orphanReceiptsAmountPaise += toPaise(amt);
        orphanReceipts.push({
          transactionId: String(p.transactionId || ''),
          receiptNo: String(p.receiptNo || ''),
          applicationNo: appNo,
          customerId: String(p.customerId || ''),
          customerName: String(p.customerName || ''),
          amount: amt,
          entryKind: entryKind || 'RECEIPT',
          recordedAt: String(p.recordedAt || ''),
          reason: appNo ? 'APPLICATION_NOT_FOUND' : 'MISSING_APPLICATION_NO',
        });
      }
    }
  }

  for (const r of refunds) {
    const appNo = String(r.applicationNo || '').trim();
    if (!appNo) continue;
    const list = refundsByApp.get(appNo);
    if (list) list.push(r);
    else refundsByApp.set(appNo, [r]);
  }

  for (const c of corrections) {
    const appNo = String(c.applicationNo || '').trim();
    if (!appNo) continue;
    const list = correctionsByApp.get(appNo);
    if (list) list.push(c);
    else correctionsByApp.set(appNo, [c]);
  }

  const mismatches: PaymentReconciliationMismatchRow[] = [];
  let matchedApplications = 0;
  let totalStoredPaidPaise = 0;
  let totalCalculatedPaidPaise = 0;
  let totalStoredDuePaise = 0;
  let totalCalculatedDuePaise = 0;

  for (const app of activeApps) {
    const appNo = String(app.applicationNo).trim();
    const appPays = paymentsByApp.get(appNo) ?? [];
    const appRefs = refundsByApp.get(appNo) ?? [];
    const appCorrs = correctionsByApp.get(appNo) ?? [];

    const state = computeApplicationPaymentState({
      application: app,
      payments: appPays,
      refunds: appRefs,
      corrections: appCorrs,
    });

    const fs = app.financialSummary ?? null;
    const hasTopLevelPaid =
      typeof app.paidAmount === 'number' && Number.isFinite(app.paidAmount);
    const hasTopLevelDue =
      typeof app.dueAmount === 'number' && Number.isFinite(app.dueAmount);
    const hasTopLevelNetPayable =
      typeof app.netPayable === 'number' && Number.isFinite(app.netPayable);
    const hasTopLevelStatus =
      typeof app.paymentStatus === 'string' && app.paymentStatus.trim().length > 0;

    const hasSummaryNetCollected =
      typeof fs?.netCollected === 'number' && Number.isFinite(fs.netCollected);
    const hasSummaryPaid =
      typeof fs?.totalPaid === 'number' && Number.isFinite(fs.totalPaid);
    const hasSummaryDue =
      typeof fs?.balanceDue === 'number' && Number.isFinite(fs.balanceDue);

    const paidComparisonBasis: 'netCollected' | 'totalPaid' =
      hasTopLevelPaid || hasSummaryNetCollected ? 'netCollected' : 'totalPaid';
    const storedSource: 'top-level' | 'financialSummary' | 'missing' =
      hasTopLevelPaid || hasTopLevelDue
        ? 'top-level'
        : hasSummaryNetCollected || hasSummaryPaid || hasSummaryDue
          ? 'financialSummary'
          : 'missing';

    // Top-level Firestore paidAmount stores netCollected (confirmed receipts minus approved refunds/voids).
    const storedPaidAmount = hasTopLevelPaid
      ? roundCurrency2(app.paidAmount!)
      : hasSummaryNetCollected
        ? roundCurrency2(fs!.netCollected!)
        : hasSummaryPaid
          ? roundCurrency2(fs!.totalPaid!)
          : null;
    const storedNetCollected = hasSummaryNetCollected
      ? roundCurrency2(fs!.netCollected!)
      : hasTopLevelPaid
        ? roundCurrency2(app.paidAmount!)
        : null;
    const storedDueAmount = hasTopLevelDue
      ? roundCurrency2(app.dueAmount!)
      : hasSummaryDue
        ? roundCurrency2(fs!.balanceDue!)
        : null;
    const storedNetPayable = hasTopLevelNetPayable
      ? roundCurrency2(app.netPayable!)
      : typeof fs?.netPayable === 'number' && Number.isFinite(fs.netPayable)
        ? roundCurrency2(fs.netPayable)
        : null;
    const storedPaymentStatus = hasTopLevelStatus
      ? app.paymentStatus!.trim()
      : typeof fs?.paymentStatus === 'string' && fs.paymentStatus.trim()
        ? fs.paymentStatus.trim()
        : null;

    const calculatedPaidAmount = roundCurrency2(state.totalPaid);
    const calculatedNetCollected = roundCurrency2(state.netCollected);
    const calculatedDueAmount = roundCurrency2(
      hasTopLevelDue && state.isOverpaid ? state.dueAmount : state.balanceDue
    );
    const calculatedNetPayable = roundCurrency2(state.netPayable);
    const comparedCalculatedPaid =
      paidComparisonBasis === 'netCollected' ? calculatedNetCollected : calculatedPaidAmount;

    const storedPaidPaise = toPaise(storedPaidAmount ?? 0);
    const calcPaidPaise = toPaise(comparedCalculatedPaid);
    const storedDuePaise = toPaise(storedDueAmount ?? 0);
    const calcDuePaise = toPaise(calculatedDueAmount);
    const paidDiffPaise = calcPaidPaise - storedPaidPaise;
    const dueDiffPaise = calcDuePaise - storedDuePaise;
    const netPayableDiffPaise =
      storedNetPayable === null ? 0 : toPaise(calculatedNetPayable) - toPaise(storedNetPayable);

    totalStoredPaidPaise += storedPaidPaise;
    totalCalculatedPaidPaise += calcPaidPaise;
    totalStoredDuePaise += storedDuePaise;
    totalCalculatedDuePaise += calcDuePaise;

    const issues: PaymentReconciliationIssue[] = [];
    if (storedPaidAmount === null || storedDueAmount === null) {
      issues.push('MISSING_STORED_SUMMARY');
    }
    if (Math.abs(paidDiffPaise) >= 1) {
      issues.push('PAID_MISMATCH');
    }
    if (Math.abs(dueDiffPaise) >= 1) {
      issues.push('DUE_MISMATCH');
    }
    if (storedNetPayable !== null && Math.abs(netPayableDiffPaise) >= 1) {
      issues.push('NET_PAYABLE_MISMATCH');
    }
    if (
      storedPaymentStatus &&
      formatPaymentStatusLabel(storedPaymentStatus) !== state.paymentStatusDisplay
    ) {
      issues.push('STATUS_MISMATCH');
    }
    if (state.isCancelledOrRejected && storedDuePaise >= 1) {
      issues.push('CANCELLED_WITH_STORED_DUE');
    }

    if (issues.length === 0) {
      matchedApplications += 1;
      continue;
    }

    mismatches.push({
      applicationNo: appNo,
      customerId: String(app.customerId || ''),
      customerName: String(app.customerSnapshot?.fullName || ''),
      applicationStatus: String(app.status || ''),
      receiptCount: appPays.filter(
        (p) => p.verificationStatus === 'Confirmed' && !isPaymentVoided(p, approvedCorrections)
      ).length,
      storedNetPayable,
      calculatedNetPayable,
      netPayableDiff: fromPaise(netPayableDiffPaise),
      storedPaidAmount,
      calculatedPaidAmount,
      paidDiff: fromPaise(paidDiffPaise),
      storedNetCollected,
      calculatedNetCollected,
      storedDueAmount,
      calculatedDueAmount,
      dueDiff: fromPaise(dueDiffPaise),
      storedPaymentStatus,
      calculatedPaymentStatus: state.paymentStatus,
      storedSource,
      paidComparisonBasis,
      issues,
    });
  }

  // Largest absolute mismatch first for fastest Admin review
  mismatches.sort((a, b) => {
    const magA = Math.max(Math.abs(a.dueDiff), Math.abs(a.paidDiff), Math.abs(a.netPayableDiff));
    const magB = Math.max(Math.abs(b.dueDiff), Math.abs(b.paidDiff), Math.abs(b.netPayableDiff));
    if (magB !== magA) return magB - magA;
    return a.applicationNo.localeCompare(b.applicationNo);
  });

  const kpiSummary = computeUnifiedKpiSummary({
    applications: activeApps,
    payments,
    refunds,
    corrections,
    pvcOrders,
    asOfDateKolkata,
  });

  return {
    readOnly: true,
    dryRun: true,
    generatedAt,
    asOfDateKolkata,
    dataSource,
    totals: {
      scannedApplications: activeApps.length,
      matchedApplications,
      mismatchedApplications: mismatches.length,
      totalStoredPaid: fromPaise(totalStoredPaidPaise),
      totalCalculatedPaid: fromPaise(totalCalculatedPaidPaise),
      totalPaidDiff: fromPaise(totalCalculatedPaidPaise - totalStoredPaidPaise),
      totalStoredDue: fromPaise(totalStoredDuePaise),
      totalCalculatedDue: fromPaise(totalCalculatedDuePaise),
      totalDueDiff: fromPaise(totalCalculatedDuePaise - totalStoredDuePaise),
      orphanReceiptsCount: orphanReceipts.length,
      orphanReceiptsAmount: fromPaise(orphanReceiptsAmountPaise),
      totalAdvanceCredit: fromPaise(totalAdvanceCreditPaise),
    },
    kpiSummary,
    mismatches,
    orphanReceipts,
  };
}
