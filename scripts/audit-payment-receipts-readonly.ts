/**
 * STRICTLY READ-ONLY reconciliation & CSV export script for MUN COMPUTER ERP
 * applications, payments, refunds, paymentCorrections, ref_counters, ref_idempotency_keys,
 * financialUniqueRefs, and mirrored pvcOrders receipts.
 *
 * SAFETY GUARANTEES:
 * - READ-ONLY: executes ONLY Firestore .get() calls. Never calls .set(), .update(),
 *   .delete(), .batch(), or .runTransaction().
 * - PRIVACY (NO RAW PII): CSV and JSON output NEVER include customer names, mobile
 *   numbers, Aadhaar/PAN, emails, addresses, tokens, or secrets.
 *
 * Usage (Windows PowerShell from project root):
 *   Set-Location "C:\Users\Mamun\Downloads\MUN-COMPUTER-ERP-GITHUB-REFERENCE"
 *   $env:FIREBASE_USE_ADC = 'true'
 *   $env:FIREBASE_PROJECT_ID = 'appmuncomputerorg'
 *   npx tsx scripts/audit-payment-receipts-readonly.ts --out tmp/payment-receipt-audit.csv
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  preloadFirebaseAdminModules,
  requireAdminFirestore,
} from '../server/firebaseAdminDb.js';
import {
  computeApplicationPaymentState,
  type LedgerApplicationLike,
  type LedgerPaymentLike,
  type LedgerRefundLike,
} from '../shared/paymentLedger.js';
import type { PaymentCorrectionRecord } from '../server/erpTypes.js';

export type AuditIssueType =
  | 'PAID_DUE_MISMATCH'
  | 'DRAFT_SUBMIT_STALE_DUE'
  | 'MISSING_PAYMENTS_FOR_PAID_APP'
  | 'DUPLICATE_RECEIPT_NO'
  | 'ORPHAN_PAYMENT'
  | 'ORPHAN_RC_REF'
  | 'ORPHAN_PVC_MIRROR_RECEIPT';

export interface AuditCsvRow {
  rowKind: 'APPLICATION' | 'PAYMENT' | 'RC_REF' | 'PVC_MIRROR';
  applicationNo: string;
  transactionId: string;
  receiptNo: string;
  appStatus: string;
  netPayable: number | '';
  storedPaidAmount: number | '';
  computedPaidAmount: number | '';
  storedDueAmount: number | '';
  computedDueAmount: number | '';
  storedPaymentStatus: string;
  computedPaymentStatus: string;
  paymentsCount: number | '';
  confirmedPaymentsCount: number | '';
  receiptNos: string;
  issueTypes: string;
  details: string;
}

export interface PaymentReceiptAuditInput {
  applications: Array<{ id: string; data: Record<string, unknown> }>;
  payments: Array<{ id: string; data: Record<string, unknown> }>;
  refunds: Array<{ id: string; data: Record<string, unknown> }>;
  corrections: Array<{ id: string; data: Record<string, unknown> }>;
  refCounters: Array<{ id: string; data: Record<string, unknown> }>;
  refIdempotencyKeys: Array<{ id: string; data: Record<string, unknown> }>;
  financialUniqueRefs: Array<{ id: string; data: Record<string, unknown> }>;
  pvcOrders: Array<{ id: string; data: Record<string, unknown> }>;
  focusApplicationNo?: string;
}

export interface PaymentReceiptAuditResult {
  generatedAt: string;
  readOnly: true;
  totals: {
    applicationsScanned: number;
    paymentsScanned: number;
    refundsScanned: number;
    correctionsScanned: number;
    refIdempotencyKeysScanned: number;
    financialUniqueRefsScanned: number;
    pvcOrdersScanned: number;
    flaggedRows: number;
    issueCounts: Record<AuditIssueType, number>;
  };
  counters: Record<string, { lastSerial: string | null; lastReferenceNo: string | null; updatedAt: string | null }>;
  focusApplication: {
    applicationNo: string;
    found: boolean;
    flagged: boolean;
    row: AuditCsvRow | null;
  } | null;
  rows: AuditCsvRow[];
}

function toPaiseInt(value: unknown): number {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100);
}

function fromPaiseInt(paise: number): number {
  if (!Number.isFinite(paise)) return 0;
  return Math.round(paise) / 100;
}

function normalizeStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeUpper(value: unknown): string {
  return normalizeStr(value).toUpperCase();
}

function csvEscape(value: string | number): string {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export const AUDIT_CSV_HEADERS: ReadonlyArray<keyof AuditCsvRow> = [
  'rowKind',
  'applicationNo',
  'transactionId',
  'receiptNo',
  'appStatus',
  'netPayable',
  'storedPaidAmount',
  'computedPaidAmount',
  'storedDueAmount',
  'computedDueAmount',
  'storedPaymentStatus',
  'computedPaymentStatus',
  'paymentsCount',
  'confirmedPaymentsCount',
  'receiptNos',
  'issueTypes',
  'details',
];

export function serializeAuditRowsToCsv(rows: AuditCsvRow[]): string {
  const lines: string[] = [AUDIT_CSV_HEADERS.join(',')];
  for (const row of rows) {
    lines.push(AUDIT_CSV_HEADERS.map((key) => csvEscape(row[key])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Pure reconciliation engine (exported for unit tests; zero I/O or Firestore calls).
 */
export function reconcilePaymentReceiptsSnapshot(
  input: PaymentReceiptAuditInput
): PaymentReceiptAuditResult {
  const issueCounts: Record<AuditIssueType, number> = {
    PAID_DUE_MISMATCH: 0,
    DRAFT_SUBMIT_STALE_DUE: 0,
    MISSING_PAYMENTS_FOR_PAID_APP: 0,
    DUPLICATE_RECEIPT_NO: 0,
    ORPHAN_PAYMENT: 0,
    ORPHAN_RC_REF: 0,
    ORPHAN_PVC_MIRROR_RECEIPT: 0,
  };

  const bumpIssue = (set: Set<AuditIssueType>, issue: AuditIssueType) => {
    if (!set.has(issue)) {
      set.add(issue);
      issueCounts[issue] += 1;
    }
  };

  const rows: AuditCsvRow[] = [];

  // Index applications by applicationNo (fallback doc ID)
  const appByNo = new Map<string, Record<string, unknown>>();
  for (const doc of input.applications) {
    const appNo = normalizeStr(doc.data.applicationNo) || doc.id;
    appByNo.set(appNo, { ...doc.data, applicationNo: appNo });
  }

  // Group payments, refunds, corrections by applicationNo & index receiptNo
  const paymentsByApp = new Map<string, Array<{ docId: string; data: Record<string, unknown> }>>();
  const paymentsByReceiptNo = new Map<string, Array<{ docId: string; data: Record<string, unknown> }>>();
  const allReceiptNosUpper = new Set<string>();

  for (const doc of input.payments) {
    const p = doc.data;
    const appNo = normalizeStr(p.applicationNo);
    const receiptNo = normalizeStr(p.receiptNo);
    const entryKind = normalizeUpper(p.entryKind);

    if (receiptNo) {
      const key = receiptNo.toUpperCase();
      allReceiptNosUpper.add(key);
      const rList = paymentsByReceiptNo.get(key) ?? [];
      rList.push({ docId: doc.id, data: p });
      paymentsByReceiptNo.set(key, rList);
    }

    if (appNo && entryKind !== 'ADVANCE_CREDIT') {
      const list = paymentsByApp.get(appNo) ?? [];
      list.push({ docId: doc.id, data: p });
      paymentsByApp.set(appNo, list);
    }
  }

  const refundsByApp = new Map<string, LedgerRefundLike[]>();
  for (const doc of input.refunds) {
    const appNo = normalizeStr(doc.data.applicationNo);
    if (!appNo) continue;
    const list = refundsByApp.get(appNo) ?? [];
    list.push(doc.data as unknown as LedgerRefundLike);
    refundsByApp.set(appNo, list);
  }

  const correctionsByApp = new Map<string, PaymentCorrectionRecord[]>();
  for (const doc of input.corrections) {
    const appNo = normalizeStr(doc.data.applicationNo);
    if (!appNo) continue;
    const list = correctionsByApp.get(appNo) ?? [];
    list.push(doc.data as unknown as PaymentCorrectionRecord);
    correctionsByApp.set(appNo, list);
  }

  // 1. Check every application for paid/due/status mismatches
  const focusAppNo = normalizeStr(input.focusApplicationNo);
  let focusRow: AuditCsvRow | null = null;
  let focusFound = false;
  let focusFlagged = false;

  for (const [appNo, appData] of Array.from(appByNo.entries()).sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    const appPayments = paymentsByApp.get(appNo) ?? [];
    const appRefunds = refundsByApp.get(appNo) ?? [];
    const appCorrections = correctionsByApp.get(appNo) ?? [];

    const state = computeApplicationPaymentState({
      application: appData as unknown as LedgerApplicationLike,
      payments: appPayments.map((x) => x.data as unknown as LedgerPaymentLike),
      refunds: appRefunds,
      corrections: appCorrections,
    });

    const appStatus = normalizeStr(appData.status);
    const hasStoredPaid = appData.paidAmount !== undefined && appData.paidAmount !== null;
    const hasStoredDue = appData.dueAmount !== undefined && appData.dueAmount !== null;
    const storedPaidPaise = hasStoredPaid ? toPaiseInt(appData.paidAmount) : 0;
    const storedDuePaise = hasStoredDue ? toPaiseInt(appData.dueAmount) : 0;
    const storedPaymentStatus = normalizeStr(appData.paymentStatus);

    const computedPaidPaise = toPaiseInt(state.netCollected);
    const computedDuePaise = toPaiseInt(state.dueAmount);
    const computedNetPaise = toPaiseInt(state.netPayable);
    const computedPaymentStatus = state.paymentStatus;

    const confirmedCount = appPayments.filter(
      (x) => normalizeStr(x.data.verificationStatus) === 'Confirmed' && !x.data.isVoided
    ).length;
    const receiptNosList = Array.from(
      new Set(appPayments.map((x) => normalizeStr(x.data.receiptNo)).filter(Boolean))
    ).sort();

    const issues = new Set<AuditIssueType>();
    const details: string[] = [];

    const paidMismatch = !hasStoredPaid || storedPaidPaise !== computedPaidPaise;
    const dueMismatch = !hasStoredDue || storedDuePaise !== computedDuePaise;
    const statusMismatch =
      Boolean(storedPaymentStatus) && storedPaymentStatus !== computedPaymentStatus;

    if (
      (paidMismatch || dueMismatch || statusMismatch) &&
      !(appPayments.length === 0 && !hasStoredPaid && !hasStoredDue && computedPaidPaise === 0)
    ) {
      bumpIssue(issues, 'PAID_DUE_MISMATCH');
      if (paidMismatch) {
        details.push(
          `paidAmount stored=${hasStoredPaid ? fromPaiseInt(storedPaidPaise) : 'MISSING'} computed=${state.netCollected}`
        );
      }
      if (dueMismatch) {
        details.push(
          `dueAmount stored=${hasStoredDue ? fromPaiseInt(storedDuePaise) : 'MISSING'} computed=${state.dueAmount}`
        );
      }
      if (statusMismatch) {
        details.push(
          `paymentStatus stored=${storedPaymentStatus} computed=${computedPaymentStatus}`
        );
      }
    }

    if (
      confirmedCount > 0 &&
      storedPaidPaise === 0 &&
      (!storedPaymentStatus || storedPaymentStatus === 'Unpaid') &&
      computedPaidPaise > 0
    ) {
      bumpIssue(issues, 'DRAFT_SUBMIT_STALE_DUE');
      details.push(
        `${confirmedCount} confirmed payment doc(s) exist while stored paidAmount=0 and status=${storedPaymentStatus || 'MISSING'}`
      );
    }

    const storedIndicatesPaid =
      storedPaidPaise > 0 ||
      (storedPaymentStatus === 'Partially Paid' || storedPaymentStatus === 'Fully Paid');
    if (
      storedIndicatesPaid &&
      appPayments.length === 0 &&
      computedNetPaise > 0 &&
      appStatus !== 'Cancelled' &&
      appStatus !== 'Rejected'
    ) {
      bumpIssue(issues, 'MISSING_PAYMENTS_FOR_PAID_APP');
      details.push(
        `Application shows paid/settled (paid=${fromPaiseInt(storedPaidPaise)}, status=${storedPaymentStatus || 'MISSING'}) with 0 payment docs`
      );
    }

    const row: AuditCsvRow = {
      rowKind: 'APPLICATION',
      applicationNo: appNo,
      transactionId: '',
      receiptNo: receiptNosList[0] ?? '',
      appStatus,
      netPayable: state.netPayable,
      storedPaidAmount: hasStoredPaid ? fromPaiseInt(storedPaidPaise) : '',
      computedPaidAmount: state.netCollected,
      storedDueAmount: hasStoredDue ? fromPaiseInt(storedDuePaise) : '',
      computedDueAmount: state.dueAmount,
      storedPaymentStatus,
      computedPaymentStatus,
      paymentsCount: appPayments.length,
      confirmedPaymentsCount: confirmedCount,
      receiptNos: receiptNosList.join(' | '),
      issueTypes: Array.from(issues).join(' | '),
      details: details.join('; '),
    };

    if (focusAppNo && appNo === focusAppNo) {
      focusFound = true;
      focusFlagged = issues.size > 0;
      focusRow = row;
    }
    if (issues.size > 0) {
      rows.push(row);
    }
  }

  // 2. Check duplicate receipt numbers across payments
  for (const [rcUpper, list] of Array.from(paymentsByReceiptNo.entries()).sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    if (list.length <= 1) continue;
    const issues = new Set<AuditIssueType>();
    bumpIssue(issues, 'DUPLICATE_RECEIPT_NO');
    for (const item of list) {
      const txId = normalizeStr(item.data.transactionId) || item.docId;
      const appNo = normalizeStr(item.data.applicationNo);
      const rcNo = normalizeStr(item.data.receiptNo) || rcUpper;
      rows.push({
        rowKind: 'PAYMENT',
        applicationNo: appNo,
        transactionId: txId,
        receiptNo: rcNo,
        appStatus: appNo ? normalizeStr(appByNo.get(appNo)?.status) : '',
        netPayable: '',
        storedPaidAmount: fromPaiseInt(toPaiseInt(item.data.amount)),
        computedPaidAmount: '',
        storedDueAmount: '',
        computedDueAmount: '',
        storedPaymentStatus: normalizeStr(item.data.verificationStatus),
        computedPaymentStatus: '',
        paymentsCount: list.length,
        confirmedPaymentsCount: '',
        receiptNos: rcNo,
        issueTypes: Array.from(issues).join(' | '),
        details: `Receipt ${rcNo} appears on ${list.length} payment docs: ${list
          .map((x) => normalizeStr(x.data.transactionId) || x.docId)
          .join(', ')}`,
      });
    }
  }

  // 3. Check orphan payments (non-empty applicationNo missing from applications)
  for (const doc of input.payments) {
    const p = doc.data;
    const entryKind = normalizeUpper(p.entryKind);
    const appNo = normalizeStr(p.applicationNo);
    if (!appNo || entryKind === 'ADVANCE_CREDIT') continue;
    if (appByNo.has(appNo)) continue;
    const issues = new Set<AuditIssueType>();
    bumpIssue(issues, 'ORPHAN_PAYMENT');
    const txId = normalizeStr(p.transactionId) || doc.id;
    const rcNo = normalizeStr(p.receiptNo);
    rows.push({
      rowKind: 'PAYMENT',
      applicationNo: appNo,
      transactionId: txId,
      receiptNo: rcNo,
      appStatus: 'MISSING_APPLICATION',
      netPayable: '',
      storedPaidAmount: fromPaiseInt(toPaiseInt(p.amount)),
      computedPaidAmount: '',
      storedDueAmount: '',
      computedDueAmount: '',
      storedPaymentStatus: normalizeStr(p.verificationStatus),
      computedPaymentStatus: '',
      paymentsCount: '',
      confirmedPaymentsCount: '',
      receiptNos: rcNo,
      issueTypes: Array.from(issues).join(' | '),
      details: `Payment doc ${txId} references missing applicationNo=${appNo}`,
    });
  }

  // 4. Check orphan RC references in ref_idempotency_keys and financialUniqueRefs
  const reportedOrphanRc = new Set<string>();
  for (const doc of input.refIdempotencyKeys) {
    const prefix = normalizeUpper(doc.data.prefix);
    if (prefix !== 'RC') continue;
    const refNo = normalizeStr(doc.data.referenceNo);
    if (!refNo) continue;
    const refUpper = refNo.toUpperCase();
    if (allReceiptNosUpper.has(refUpper) || reportedOrphanRc.has(`IDEM:${refUpper}`)) continue;
    reportedOrphanRc.add(`IDEM:${refUpper}`);
    const issues = new Set<AuditIssueType>();
    bumpIssue(issues, 'ORPHAN_RC_REF');
    rows.push({
      rowKind: 'RC_REF',
      applicationNo: '',
      transactionId: '',
      receiptNo: refNo,
      appStatus: '',
      netPayable: '',
      storedPaidAmount: '',
      computedPaidAmount: '',
      storedDueAmount: '',
      computedDueAmount: '',
      storedPaymentStatus: '',
      computedPaymentStatus: 'NO_MATCHING_PAYMENT_DOC',
      paymentsCount: 0,
      confirmedPaymentsCount: 0,
      receiptNos: refNo,
      issueTypes: Array.from(issues).join(' | '),
      details: `ref_idempotency_keys/${doc.id} issued RC ref ${refNo} with no matching payments doc (likely aborted tx #2)`,
    });
  }

  for (const doc of input.financialUniqueRefs) {
    const ns = normalizeStr(doc.data.namespace).toLowerCase();
    const status = normalizeUpper(doc.data.status);
    if (ns !== 'receipt_no' || status === 'RELEASED') continue;
    const rawKey = normalizeStr(doc.data.rawKey);
    if (!rawKey) continue;
    const refUpper = rawKey.toUpperCase();
    if (allReceiptNosUpper.has(refUpper) || reportedOrphanRc.has(`UNIQ:${refUpper}`)) continue;
    reportedOrphanRc.add(`UNIQ:${refUpper}`);
    const issues = new Set<AuditIssueType>();
    bumpIssue(issues, 'ORPHAN_RC_REF');
    rows.push({
      rowKind: 'RC_REF',
      applicationNo: '',
      transactionId: normalizeStr(doc.data.targetDocId),
      receiptNo: rawKey,
      appStatus: '',
      netPayable: '',
      storedPaidAmount: '',
      computedPaidAmount: '',
      storedDueAmount: '',
      computedDueAmount: '',
      storedPaymentStatus: status || 'ACTIVE',
      computedPaymentStatus: 'NO_MATCHING_PAYMENT_DOC',
      paymentsCount: 0,
      confirmedPaymentsCount: 0,
      receiptNos: rawKey,
      issueTypes: Array.from(issues).join(' | '),
      details: `financialUniqueRefs/${doc.id} locks receipt_no ${rawKey} -> ${normalizeStr(doc.data.targetCollection)}/${normalizeStr(doc.data.targetDocId)} with no matching payments doc`,
    });
  }

  // 5. Check mirrored receipts inside pvcOrders with no matching payments doc
  for (const doc of input.pvcOrders) {
    const ord = doc.data;
    const parentAppNo = normalizeStr(ord.parentApplicationNo);
    const pvcPays = Array.isArray(ord.payments) ? ord.payments : [];
    for (const rawPay of pvcPays) {
      if (!rawPay || typeof rawPay !== 'object') continue;
      const p = rawPay as Record<string, unknown>;
      const rcNo = normalizeStr(p.receiptNumber);
      if (!rcNo) continue;
      if (allReceiptNosUpper.has(rcNo.toUpperCase())) continue;
      const issues = new Set<AuditIssueType>();
      bumpIssue(issues, 'ORPHAN_PVC_MIRROR_RECEIPT');
      rows.push({
        rowKind: 'PVC_MIRROR',
        applicationNo: parentAppNo,
        transactionId: normalizeStr(ord.orderId) || doc.id,
        receiptNo: rcNo,
        appStatus: parentAppNo ? normalizeStr(appByNo.get(parentAppNo)?.status) : '',
        netPayable: '',
        storedPaidAmount: fromPaiseInt(toPaiseInt(p.amount)),
        computedPaidAmount: '',
        storedDueAmount: '',
        computedDueAmount: '',
        storedPaymentStatus: normalizeStr(ord.paymentStatus),
        computedPaymentStatus: 'NO_MATCHING_PAYMENT_DOC',
        paymentsCount: 0,
        confirmedPaymentsCount: 0,
        receiptNos: rcNo,
        issueTypes: Array.from(issues).join(' | '),
        details: `pvcOrders/${doc.id} mirrors receipt ${rcNo} with no matching payments doc`,
      });
    }
  }

  const counters: PaymentReceiptAuditResult['counters'] = {};
  for (const doc of input.refCounters) {
    counters[doc.id] = {
      lastSerial:
        doc.data.lastSerial !== undefined && doc.data.lastSerial !== null
          ? String(doc.data.lastSerial)
          : null,
      lastReferenceNo: normalizeStr(doc.data.lastReferenceNo) || null,
      updatedAt: normalizeStr(doc.data.updatedAt) || null,
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    totals: {
      applicationsScanned: input.applications.length,
      paymentsScanned: input.payments.length,
      refundsScanned: input.refunds.length,
      correctionsScanned: input.corrections.length,
      refIdempotencyKeysScanned: input.refIdempotencyKeys.length,
      financialUniqueRefsScanned: input.financialUniqueRefs.length,
      pvcOrdersScanned: input.pvcOrders.length,
      flaggedRows: rows.length,
      issueCounts,
    },
    counters,
    focusApplication: focusAppNo
      ? {
          applicationNo: focusAppNo,
          found: focusFound,
          flagged: focusFlagged,
          row: focusRow,
        }
      : null,
    rows,
  };
}

function parseArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

async function readAllCollectionDocs(
  db: Awaited<ReturnType<typeof requireAdminFirestore>>,
  name: string
): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const snap = await db.collection(name).get();
  return snap.docs.map((d) => ({
    id: d.id,
    data: (d.data() ?? {}) as Record<string, unknown>,
  }));
}

async function main(): Promise<void> {
  const defaultStamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outArg = parseArgValue('--out') || path.join('tmp', `payment-receipt-audit-${defaultStamp}.csv`);
  const focusAppNo = parseArgValue('--focus') || 'MCA-2026-27-000054';

  await preloadFirebaseAdminModules();
  const db = await requireAdminFirestore('audit-payment-receipts-readonly');

  // Strictly READ-ONLY .get() queries — ZERO write calls anywhere in this script.
  const [
    applications,
    payments,
    refunds,
    masterSettingsDocs,
    refCounters,
    refIdempotencyKeys,
    financialUniqueRefs,
    pvcOrders,
  ] = await Promise.all([
    readAllCollectionDocs(db, 'applications'),
    readAllCollectionDocs(db, 'payments'),
    readAllCollectionDocs(db, 'refunds'),
    readAllCollectionDocs(db, 'masterSettings'),
    readAllCollectionDocs(db, 'ref_counters'),
    readAllCollectionDocs(db, 'ref_idempotency_keys'),
    readAllCollectionDocs(db, 'financialUniqueRefs'),
    readAllCollectionDocs(db, 'pvcOrders'),
  ]);

  // Extract paymentCorrection:* docs from masterSettings (plus fallback shards if present)
  const corrections: Array<{ id: string; data: Record<string, unknown> }> = [];
  const seenCorrectionIds = new Set<string>();
  for (const doc of masterSettingsDocs) {
    if (!doc.id.startsWith('paymentCorrection:')) continue;
    const data = doc.data;
    const cid = normalizeStr(data.correctionId) || doc.id.slice('paymentCorrection:'.length);
    if (seenCorrectionIds.has(cid)) continue;
    seenCorrectionIds.add(cid);
    corrections.push({ id: cid, data });
  }

  // Fallback check on erpWorkflowAux__paymentCorrections shards (read-only)
  const auxManifest = masterSettingsDocs.find((d) => d.id === 'erpWorkflowAux')?.data;
  const shardRefs =
    auxManifest && typeof auxManifest.shardRefs === 'object' && auxManifest.shardRefs
      ? (auxManifest.shardRefs as Record<string, { shardIds?: unknown }>)
      : null;
  const corrShardIds = Array.isArray(shardRefs?.paymentCorrections?.shardIds)
    ? (shardRefs!.paymentCorrections.shardIds as unknown[]).filter(
        (s): s is string => typeof s === 'string' && s.trim().length > 0
      )
    : [];
  if (corrShardIds.length > 0) {
    const shardSnaps = await Promise.all(
      corrShardIds.map((sid) => db.collection('masterSettingsShards').doc(sid).get())
    );
    for (const sSnap of shardSnaps) {
      if (!sSnap.exists) continue;
      const items = (sSnap.data() as { items?: unknown } | undefined)?.items;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const cid = normalizeStr(rec.correctionId);
        if (!cid || seenCorrectionIds.has(cid)) continue;
        seenCorrectionIds.add(cid);
        corrections.push({ id: cid, data: rec });
      }
    }
  }

  const result = reconcilePaymentReceiptsSnapshot({
    applications,
    payments,
    refunds,
    corrections,
    refCounters: refCounters.filter((d) => d.id === 'RC' || d.id === 'TX'),
    refIdempotencyKeys,
    financialUniqueRefs,
    pvcOrders,
    focusApplicationNo: focusAppNo,
  });

  const resolvedOutPath = path.resolve(process.cwd(), outArg);
  fs.mkdirSync(path.dirname(resolvedOutPath), { recursive: true });
  fs.writeFileSync(resolvedOutPath, serializeAuditRowsToCsv(result.rows), 'utf8');

  console.log(
    JSON.stringify(
      {
        readOnly: true,
        csvPath: resolvedOutPath,
        totals: result.totals,
        counters: result.counters,
        focusApplication: result.focusApplication,
      },
      null,
      2
    )
  );
}

const isMainModule =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMainModule) {
  main().catch((err) => {
    console.error(
      'Read-only payment/receipt audit failed:',
      err instanceof Error ? err.message : String(err)
    );
    process.exit(1);
  });
}
