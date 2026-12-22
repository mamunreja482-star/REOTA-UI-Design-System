/**
 * MUN COMPUTER ERP — Universal Reference System Registry (FINAL v2 — Committed Source of Truth)
 *
 * Permanent, year-independent reference format:
 *   MC-<PREFIX>-<NNNNNNNNN>   (e.g. MC-AP-000000001)
 *
 * - PREFIX: 2 uppercase letters (3 only if the 2-letter space is exhausted). Total length <= 16.
 * - Serial: 9 digits minimum, starts at 1, auto-expands beyond 9 digits, never wraps, never resets.
 * - Counter key = PREFIX only (NO year/FY/date inside the reference number).
 * - created_at (Asia/Kolkata) and fy are stored in separate metadata columns.
 * - SINGLE canonical parser regex: ^MC-([A-Z]{2,3})-(\d{9,})$
 *   Old references such as "MC-RV-2026-00001" MUST NOT match.
 * - Never split references on '-'.
 * - Prefixes are committed here and in database/migrations/012_universal_reference_system.sql
 *   so dev, staging, and production are identical. Never derive prefixes dynamically at runtime.
 */

export const UNIVERSAL_REF_REGEX = /^MC-([A-Z]{2,3})-(\d{9,})$/;
export const UNIVERSAL_REF_PREFIX_REGEX = /^[A-Z]{2,3}$/;
export const UNIVERSAL_REF_MIN_DIGITS = 9;
export const UNIVERSAL_REF_MAX_STANDARD_LENGTH = 16;
export const DEFAULT_FINANCIAL_CUTOVER_DATE = '2027-04-01'; // FY 2027-28 start (Asia/Kolkata)

export type RefPrefixStatus = 'active' | 'inactive' | 'reserved' | 'legacy';

export type RefGeneratorType =
  | 'universal_sequence'
  | 'legacy_fy_sequence'
  | 'legacy_master_code'
  | 'external_frozen';

export interface RefPrefixEntry {
  readonly prefix: string;
  readonly recordType: string;
  readonly entity: string;
  readonly table: string;
  readonly module: string;
  readonly generatorType: RefGeneratorType;
  readonly status: RefPrefixStatus;
  /** Per-type rollout / rollback switch. Default false until verified & promoted. */
  readonly useNewReference: boolean;
  /** True for financial documents requiring transactional gapless numbering (no pre-allocation). */
  readonly gapless: boolean;
  /** Optional ISO date (YYYY-MM-DD, Asia/Kolkata) for cutover (e.g. '2027-04-01' for vouchers/GST). */
  readonly cutoverDate: string | null;
  /** Legacy prefix documented for dual-format lookup & rollback restoration. */
  readonly legacyPrefix?: string;
  readonly notes?: string;
}

export interface ParsedUniversalRef {
  readonly raw: string;
  readonly prefix: string;
  readonly serial: string;
  readonly serialNumber: bigint;
}

export interface AsiaKolkataDateParts {
  readonly isoIst: string;
  readonly dateIst: string;
  readonly fy: string;
  readonly fyCompact: string;
  readonly calendarYear: number;
  readonly month: number;
  readonly day: number;
}

/**
 * Computes Asia/Kolkata (UTC+5:30) timestamp components and Indian Financial Year (Apr–Mar).
 */
export function getAsiaKolkataTimestampParts(date: Date = new Date()): AsiaKolkataDateParts {
  const istOffsetMs = 330 * 60_000;
  const ist = new Date(date.getTime() + istOffsetMs);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const day = ist.getUTCDate();
  const hours = ist.getUTCHours();
  const minutes = ist.getUTCMinutes();
  const seconds = ist.getUTCSeconds();
  const ms = ist.getUTCMilliseconds();

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  const dateIst = `${year}-${pad2(month)}-${pad2(day)}`;
  const isoIst = `${dateIst}T${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${pad3(ms)}+05:30`;

  const startYear = month >= 4 ? year : year - 1;
  const endShort = String(startYear + 1).slice(-2);
  const fy = `${startYear}-${endShort}`;
  const fyCompact = `${String(startYear).slice(-2)}${endShort}`;

  return {
    isoIst,
    dateIst,
    fy,
    fyCompact,
    calendarYear: year,
    month,
    day,
  };
}

/**
 * Returns true if the Asia/Kolkata date has reached or passed the entry's cutoverDate.
 * Entries without a cutoverDate return true.
 */
export function isCutoverReached(
  entry: Pick<RefPrefixEntry, 'cutoverDate'>,
  date: Date = new Date()
): boolean {
  if (!entry.cutoverDate) return true;
  return getAsiaKolkataTimestampParts(date).dateIst >= entry.cutoverDate;
}

/**
 * RESERVED FOREVER — root namespace identifier.
 * Never assignable via ref.allocate() or defineRecordType().
 */
export const RESERVED_PREFIXES = ['MC'] as const;

/**
 * LEGACY (documented, untouched, frozen forever).
 * Never reused by new modules or allocated via ref.allocate().
 */
export const LEGACY_PREFIXES = [
  'MCC',
  'MCA',
  'MCR',
  'MCI',
  'MAP',
  'MCRF',
  'MCPC',
  'MCD',
  'MCS',
  'ANN',
  'CSC',
  'CSCRCP',
  'CSCDOC',
  'PVC',
  'EXP',
  'INC',
  'TXN',
  'CAT',
  'SUB',
  'WSHP',
  'GRV',
  'SRV',
  'FB',
  'BKP',
  'SLAB',
  'PAUD',
  'DADJ',
  'PRM',
  'PFU',
  'FHE',
  'REM',
  'AUD',
  'ANNAUD',
  'CERT',
  'REF',
  'LPG',
] as const;

export const RESERVED_PREFIX_SET: ReadonlySet<string> = new Set(RESERVED_PREFIXES);
export const LEGACY_PREFIX_SET: ReadonlySet<string> = new Set(LEGACY_PREFIXES);

export function isReservedPrefix(prefix: string): boolean {
  return RESERVED_PREFIX_SET.has(String(prefix || '').trim().toUpperCase());
}

export function isLegacyPrefix(prefix: string): boolean {
  return LEGACY_PREFIX_SET.has(String(prefix || '').trim().toUpperCase());
}

export function isLegacyOrReservedPrefix(prefix: string): boolean {
  const clean = String(prefix || '').trim().toUpperCase();
  return RESERVED_PREFIX_SET.has(clean) || LEGACY_PREFIX_SET.has(clean);
}

/**
 * THE ONE AND ONLY canonical parser for Universal Reference Numbers.
 * Never split reference numbers on '-'.
 * Legacy strings like "MC-RV-2026-00001" return null.
 */
export function parseUniversalRef(value: unknown): ParsedUniversalRef | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = UNIVERSAL_REF_REGEX.exec(trimmed);
  if (!match) return null;
  const [, prefix, serial] = match;
  if (RESERVED_PREFIX_SET.has(prefix) || LEGACY_PREFIX_SET.has(prefix)) {
    return null;
  }
  const serialNumber = BigInt(serial);
  if (serialNumber < 1n) return null;
  return {
    raw: trimmed,
    prefix,
    serial,
    serialNumber,
  };
}

/**
 * Format a valid non-reserved, non-legacy prefix + positive integer serial into MC-<PREFIX>-<NNNNNNNNN>.
 * Auto-expands beyond 9 digits without wrapping or resetting.
 */
export function formatUniversalRef(prefix: string, serial: number | bigint): string {
  const cleanPrefix = String(prefix || '').trim().toUpperCase();
  if (!UNIVERSAL_REF_PREFIX_REGEX.test(cleanPrefix)) {
    throw new Error(`Invalid universal reference prefix "${cleanPrefix}". Expected 2-3 uppercase letters.`);
  }
  if (RESERVED_PREFIX_SET.has(cleanPrefix)) {
    throw new Error(`Prefix "${cleanPrefix}" is RESERVED forever and cannot be used by the universal reference engine.`);
  }
  if (LEGACY_PREFIX_SET.has(cleanPrefix)) {
    throw new Error(`Prefix "${cleanPrefix}" is LEGACY (frozen) and cannot be allocated by the universal reference engine.`);
  }
  const big = typeof serial === 'bigint' ? serial : BigInt(Math.trunc(serial));
  if (big < 1n) {
    throw new Error(`Universal reference serial must be >= 1 (received ${serial}).`);
  }
  const serialStr = big.toString().padStart(UNIVERSAL_REF_MIN_DIGITS, '0');
  return `MC-${cleanPrefix}-${serialStr}`;
}

export function isUniversalRef(value: unknown): boolean {
  return parseUniversalRef(value) !== null;
}

/**
 * ONE canonical helper for Customer Reference No (supports BOTH old MCC- and new MC-CU-).
 * - If explicitReferenceNo is already stored, preserve it verbatim.
 * - New customers (MC-CU-000000001): Customer Reference = the customer's reference_no (MC-CU-000000001).
 * - Legacy customers (MCC-2026-27-000001): MCR-2026-27-000001 (unchanged).
 */
export function deriveCustomerReferenceNo(
  customerId: string | null | undefined,
  explicitReferenceNo?: string | null
): string {
  const explicit = String(explicitReferenceNo || '').trim();
  if (explicit) return explicit;
  const cleanId = String(customerId || '').trim();
  if (!cleanId) return '';
  const parsed = parseUniversalRef(cleanId);
  if (parsed && parsed.prefix === 'CU') {
    return parsed.raw;
  }
  if (/^MCC-/i.test(cleanId)) {
    return `MCR-${cleanId.slice(4)}`;
  }
  return cleanId;
}

/**
 * ONE canonical helper for Customer Referral Code (supports BOTH old MCC- and new MC-CU-).
 * - New customers (MC-CU-000000001): REF-000000001 (REF-<9-digit serial>).
 * - Legacy customers (MCC-2026-27-000001): REF-2026-27-000001 (unchanged).
 */
export function deriveCustomerReferralCode(
  customerId: string | null | undefined,
  fallback?: string
): string {
  const clean = String(customerId || '').trim().toUpperCase();
  if (!clean) return fallback ? String(fallback).trim().toUpperCase() : '';
  const parsed = parseUniversalRef(clean);
  if (parsed && parsed.prefix === 'CU') {
    return `REF-${parsed.serial}`;
  }
  if (clean.startsWith('MCC-')) {
    return `REF-${clean.slice(4)}`;
  }
  const sanitized = clean.replace(/[^A-Z0-9-]/g, '');
  return `REF-${sanitized || fallback || ''}`;
}

/**
 * Returns true if the given string is either a legacy MCC- customer ID
 * or a new universal MC-CU-NNNNNNNNN customer ID.
 */
export function isAnyCustomerId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (s.startsWith('MCC-')) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(parsed && parsed.prefix === 'CU');
}

/**
 * Returns true if the given string is either a legacy ANN-YYYY-YY-NNNNNN case ID
 * or a new universal MC-AN-NNNNNNNNN case ID.
 */
export function isAnyAnnapurnaCaseId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (/^ANN-\d{4}-\d{2}-\d+$/.test(s)) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(parsed && parsed.prefix === 'AN');
}

/**
 * Returns true if the given string is either a legacy PVC-YYYY-NNNNNN order ID
 * or a new universal MC-PO-NNNNNNNNN order ID.
 */
export function isAnyPvcOrderId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (/^PVC-\d{4}-\d+$/.test(s)) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(parsed && parsed.prefix === 'PO');
}

/**
 * Returns true if the given string is either a legacy CSC-ORD-YYYY-NNNN order ID
 * or a new universal MC-CO-NNNNNNNNN order ID.
 */
export function isAnyCscOrderId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (/^CSC-ORD-\d{4}-\d+$/.test(s)) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(parsed && parsed.prefix === 'CO');
}

/**
 * Returns true if the given string is either a legacy MCR- receipt number
 * (MCR-YYYY-YY-NNNNNN, MCR-REV-*, MCR-ADJ-*, MCR-COR-*) or a new universal MC-RC-NNNNNNNNN receipt number.
 */
export function isAnyReceiptNo(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (/^MCR-(\d{4}-\d{2}-\d+|REV-.+|ADJ-.+|COR-.+)$/.test(s)) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(parsed && parsed.prefix === 'RC');
}

/**
 * Returns true if the given string is either a legacy MCRF-YYYY-YY-NNNNNN refund ID
 * or a new universal MC-RF-NNNNNNNNN refund ID.
 */
export function isAnyRefundId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (/^MCRF-\d{4}-\d{2}-\d+$/.test(s)) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(parsed && parsed.prefix === 'RF');
}

/**
 * Returns true if the given string is either a legacy CSCRCP-YYYY-NNNNN receipt number
 * or a new universal MC-CR-NNNNNNNNN CSC receipt number.
 */
export function isAnyCscReceiptNo(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (/^CSCRCP-\d{4}-\d+$/.test(s)) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(parsed && parsed.prefix === 'CR');
}

/**
 * Returns true if the given string is either a legacy MCI-YYYY-YY-NNNNNN invoice number
 * or a new universal MC-IN-NNNNNNNNN invoice number.
 */
export function isAnyInvoiceNo(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (/^MCI-\d{4}-\d{2}-\d+$/.test(s)) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(parsed && parsed.prefix === 'IN');
}

/**
 * Returns true if the given string is either a legacy MC-<VP>-YYYY-NNNNN voucher number
 * or a new universal MC-<VP>-NNNNNNNNN voucher number (for RV..OP).
 */
export function isAnyVoucherNo(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim().toUpperCase();
  if (/^MC-(RV|PV|JV|CV|SV|PU|EV|PR|DP|FX|CL|RX|OP)-\d{4}-\d+$/.test(s)) return true;
  const parsed = parseUniversalRef(s);
  return Boolean(
    parsed &&
      ['RV', 'PV', 'JV', 'CV', 'SV', 'PU', 'EV', 'PR', 'DP', 'FX', 'CL', 'RX', 'OP'].includes(
        parsed.prefix
      )
  );
}

/**
 * Returns the Firestore document ID for a feedback record:
 * - New universal FD references (`MC-FD-000000001`): doc ID equals the reference number.
 * - Legacy double-prefixed doc IDs (`FB-FB-YYYY-NNNNN`): preserved verbatim.
 * - Legacy feedback IDs (`FB-YYYY-NNNNN`): prefixed with `FB-` to match existing `FB-FB-...` documents without renaming/migrating them.
 */
export function getFeedbackFirestoreDocId(id: string | number | null | undefined): string {
  const raw = String(id ?? '').trim();
  if (!raw) return '';
  const parsed = parseUniversalRef(raw);
  if (parsed && parsed.prefix === 'FD') {
    return parsed.raw;
  }
  if (/^FB-FB-/i.test(raw)) {
    return raw;
  }
  return `FB-${raw}`;
}

/**
 * Dual-format feedback matcher for read/edit/delete across new `MC-FD-...`,
 * legacy `FB-...`, and legacy Firestore doc ID `FB-FB-...`.
 */
export function matchesFeedbackIdentifier(
  feedback: { id?: string | number | null; feedbackNo?: string | null },
  queryId: string | null | undefined
): boolean {
  const q = String(queryId ?? '').trim();
  if (!q) return false;
  const qUpper = q.toUpperCase();
  const candidates = new Set<string>();
  const addCandidate = (v: unknown) => {
    const s = String(v ?? '').trim();
    if (!s) return;
    candidates.add(s.toUpperCase());
    const parsed = parseUniversalRef(s);
    if (!parsed || parsed.prefix !== 'FD') {
      candidates.add(getFeedbackFirestoreDocId(s).toUpperCase());
      if (/^FB-FB-/i.test(s)) {
        candidates.add(s.slice(3).toUpperCase());
      }
    }
  };
  addCandidate(feedback.id);
  addCandidate(feedback.feedbackNo);
  return candidates.has(qUpper);
}

/**
 * Committed Universal Reference Prefix Registry (FINAL v2).
 * Prefix = RECORD TYPE, NEVER service. All 600+ services share AP; service_id stores the service.
 * Line items (tranches, order lines, installments) use parent reference + sequence, NOT a new prefix.
 *
 * Rollout order:
 *   1. Feedback (FD) / Grievance (GR)
 *   2. Appointments (AT)
 *   3. Applications (AP)
 *   4. Customers (CU)
 *   5. Receipts (RC) / Refunds (RF) / Payment Corrections (PC) / Transactions (TX) / CSC Receipts (CR)
 *   6. GST Invoices (IN) and Accounting Vouchers (RV..OP) active immediately on deploy.
 *      Credit/Debit Notes (CM/DN) stay inactive until a credit/debit note feature exists.
 */
export const REF_PREFIX_REGISTRY: readonly RefPrefixEntry[] = [
  // Core business records
  {
    prefix: 'CU',
    recordType: 'CUSTOMER',
    entity: 'Customer',
    table: 'customers',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'MCC',
    notes: 'New customers get MC-CU-NNNNNNNNN; Referral Code = REF-<serial>. Old MCC- stays valid forever.',
  },
  {
    prefix: 'AP',
    recordType: 'APPLICATION',
    entity: 'Application',
    table: 'erp_applications',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'MCA',
    notes: 'All 600+ customer service applications share AP; service stored in service_id.',
  },
  {
    prefix: 'RC',
    recordType: 'RECEIPT',
    entity: 'Receipt',
    table: 'transactions',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    legacyPrefix: 'MCR',
    notes: 'Gapless payment receipts across ERP counters.',
  },
  {
    prefix: 'IN',
    recordType: 'INVOICE',
    entity: 'Invoice / GST Tax Invoice',
    table: 'transactions',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    legacyPrefix: 'MCI',
    notes: 'Gapless GST tax invoice series (max 16 chars; MC-IN-000000001 = 15). Active immediately on deploy.',
  },
  {
    prefix: 'CM',
    recordType: 'GST_CREDIT_NOTE',
    entity: 'GST Credit Note',
    table: 'taxNotes',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Separate gapless GST Credit Note series (CN is used by Cancellation Request). Active per CGST Sec 34 / Rule 53(1A).',
  },
  {
    prefix: 'DN',
    recordType: 'GST_DEBIT_NOTE',
    entity: 'GST Debit Note',
    table: 'taxNotes',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Separate gapless GST Debit Note series. Active per CGST Sec 34 / Rule 53(1A).',
  },
  {
    prefix: 'RF',
    recordType: 'REFUND',
    entity: 'Refund',
    table: 'erp_refunds',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    legacyPrefix: 'MCRF',
    notes: 'Gapless cancellation refunds linked to original payment/application.',
  },
  {
    prefix: 'PC',
    recordType: 'PAYMENT_CORRECTION',
    entity: 'Payment Correction',
    table: 'transactions',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'MCPC',
    notes: 'Void, adjustment, and reversal correction records.',
  },
  {
    prefix: 'TX',
    recordType: 'PAYMENT_TRANSACTION',
    entity: 'Payment Transaction',
    table: 'transactions',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'TXN',
    notes: 'Atomic payment transaction identifier replacing Date.now() IDs.',
  },
  {
    prefix: 'AT',
    recordType: 'APPOINTMENT',
    entity: 'Appointment',
    table: 'appointments',
    module: 'appointments',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'MAP',
    notes: 'Customer appointment bookings. Daily queue tokens T-001 remain frozen.',
  },
  {
    prefix: 'GR',
    recordType: 'GRIEVANCE',
    entity: 'Grievance',
    table: 'csc_grievances',
    module: 'csc',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'GRV',
    notes: 'Customer and CSC grievance tracking records.',
  },
  {
    prefix: 'FD',
    recordType: 'FEEDBACK',
    entity: 'Feedback',
    table: 'feedbacks',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'FB',
    notes: 'Uses FD (FB is legacy and never reused).',
  },
  {
    prefix: 'RA',
    recordType: 'REASSIGNMENT_REQUEST',
    entity: 'Reassignment Request',
    table: 'reassignment_requests',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    notes: 'Staff/application reassignment workflow requests.',
  },
  {
    prefix: 'CN',
    recordType: 'CANCELLATION_REQUEST',
    entity: 'Cancellation Request',
    table: 'cancellation_requests',
    module: 'erp',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    notes: 'Application cancellation workflow requests.',
  },
  {
    prefix: 'AN',
    recordType: 'ANNAPURNA_CASE',
    entity: 'Annapurna Case',
    table: 'annapurna_cases',
    module: 'annapurna',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'ANN',
    notes: 'Annapurna Yatra case records.',
  },
  {
    prefix: 'CO',
    recordType: 'CSC_ORDER',
    entity: 'CSC Order',
    table: 'csc_orders',
    module: 'csc',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'CSC',
    notes: 'CSC service order records. Order lines use parent reference + sequence.',
  },
  {
    prefix: 'PO',
    recordType: 'PVC_ORDER',
    entity: 'PVC Order',
    table: 'pvc_orders',
    module: 'csc',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'PVC',
    notes: 'PVC card printing order records.',
  },
  {
    prefix: 'CR',
    recordType: 'CSC_RECEIPT',
    entity: 'CSC Receipt',
    table: 'csc_receipts',
    module: 'csc',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    legacyPrefix: 'CSCRCP',
    notes: 'Gapless CSC order/PVC payment receipts.',
  },
  {
    prefix: 'LP',
    recordType: 'LPG_BOOKING',
    entity: 'LPG Booking',
    table: 'lpg_bookings',
    module: 'lpg',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: false,
    cutoverDate: null,
    legacyPrefix: 'LPG',
    notes: 'Internal ERP ref for LPG bookings (MC-LP-NNNNNNNNN). Strictly separate from Official IndianOil Booking Ref.',
  },

  // Accounting Vouchers (gapless = true, active immediately on deploy)
  {
    prefix: 'RV',
    recordType: 'VOUCHER_RECEIPT',
    entity: 'Receipt Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Receipt Voucher. Active immediately on deploy; legacy MC-RV-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'PV',
    recordType: 'VOUCHER_PAYMENT',
    entity: 'Payment Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Payment Voucher. Active immediately on deploy; legacy MC-PV-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'JV',
    recordType: 'VOUCHER_JOURNAL',
    entity: 'Journal Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Journal Voucher. Active immediately on deploy; legacy MC-JV-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'CV',
    recordType: 'VOUCHER_CONTRA',
    entity: 'Contra Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Contra Voucher. Active immediately on deploy; legacy MC-CV-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'SV',
    recordType: 'VOUCHER_SALES',
    entity: 'Sales Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Sales Voucher. Active immediately on deploy; legacy MC-SV-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'PU',
    recordType: 'VOUCHER_PURCHASE',
    entity: 'Purchase Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Purchase Voucher. Active immediately on deploy; legacy MC-PU-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'EV',
    recordType: 'VOUCHER_EXPENSE',
    entity: 'Expense Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Expense Voucher. Active immediately on deploy; legacy MC-EV-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'PR',
    recordType: 'VOUCHER_PAYROLL',
    entity: 'Payroll Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Payroll Voucher. Active immediately on deploy; legacy MC-PR-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'DP',
    recordType: 'VOUCHER_DEPRECIATION',
    entity: 'Depreciation Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Depreciation Voucher. Active immediately on deploy; legacy MC-DP-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'FX',
    recordType: 'VOUCHER_FX_REVALUATION',
    entity: 'FX Revaluation Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless FX Revaluation Voucher. Active immediately on deploy; legacy MC-FX-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'CL',
    recordType: 'VOUCHER_CLOSING',
    entity: 'Closing Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Closing Voucher. Active immediately on deploy; legacy MC-CL-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'RX',
    recordType: 'VOUCHER_REVERSAL',
    entity: 'Reversal Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Reversal Voucher. Active immediately on deploy; legacy MC-RX-YYYY-NNNNN stays searchable.',
  },
  {
    prefix: 'OP',
    recordType: 'VOUCHER_OPENING',
    entity: 'Opening Voucher',
    table: 'fin_journal_vouchers',
    module: 'finance',
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: true,
    gapless: true,
    cutoverDate: null,
    notes: 'Gapless Opening Voucher. Active immediately on deploy; legacy MC-OP-YYYY-NNNNN stays searchable.',
  },
] as const;

export const REF_REGISTRY_BY_PREFIX: ReadonlyMap<string, RefPrefixEntry> = new Map(
  REF_PREFIX_REGISTRY.map((entry) => [entry.prefix, entry])
);

export const REF_REGISTRY_BY_TYPE: ReadonlyMap<string, RefPrefixEntry> = new Map(
  REF_PREFIX_REGISTRY.map((entry) => [entry.recordType, entry])
);

export const DOCUMENT_TYPE_TO_REF_PREFIX: Readonly<Record<string, string>> = {
  CUSTOMER: 'CU',
  APPLICATION: 'AP',
  RECEIPT: 'RC',
  INVOICE: 'IN',
  REFUND: 'RF',
  PAYMENT_CORRECTION: 'PC',
  APPOINTMENT: 'AT',
};

export const VOUCHER_TYPE_TO_REF_PREFIX: Readonly<Record<string, string>> = {
  Receipt: 'RV',
  Payment: 'PV',
  Journal: 'JV',
  Contra: 'CV',
  Sales: 'SV',
  Purchase: 'PU',
  Expense: 'EV',
  Payroll: 'PR',
  Depreciation: 'DP',
  FX_Revaluation: 'FX',
  Closing: 'CL',
  Reversal: 'RX',
  Opening: 'OP',
};

export interface DefineRecordTypeInput {
  readonly prefix: string;
  readonly recordType: string;
  readonly module: string;
  readonly entity: string;
  readonly table: string;
  readonly gapless?: boolean;
  readonly cutoverDate?: string | null;
  readonly legacyPrefix?: string;
  readonly notes?: string;
}

/**
 * Helper for future modules to declare a new business-record type before committing it
 * to REF_PREFIX_REGISTRY and a SQL migration file. Validates format and blocks collisions.
 */
export function defineRecordType(
  input: DefineRecordTypeInput,
  existing: readonly RefPrefixEntry[] = REF_PREFIX_REGISTRY
): RefPrefixEntry {
  const prefix = String(input.prefix || '').trim().toUpperCase();
  const recordType = String(input.recordType || '').trim().toUpperCase();
  if (!UNIVERSAL_REF_PREFIX_REGEX.test(prefix)) {
    throw new Error(`defineRecordType: prefix "${prefix}" must match ^[A-Z]{2,3}$.`);
  }
  if (!recordType || !/^[A-Z0-9_]+$/.test(recordType)) {
    throw new Error(`defineRecordType: invalid recordType "${recordType}".`);
  }
  if (isReservedPrefix(prefix)) {
    throw new Error(`defineRecordType: prefix "${prefix}" is RESERVED forever.`);
  }
  if (isLegacyPrefix(prefix)) {
    throw new Error(`defineRecordType: prefix "${prefix}" is LEGACY (frozen).`);
  }
  const taken = existing.find((e) => e.prefix === prefix || e.recordType === recordType);
  if (taken) {
    throw new Error(
      `defineRecordType: collision with existing entry ${taken.prefix} (${taken.recordType}).`
    );
  }
  return {
    prefix,
    recordType,
    module: String(input.module || '').trim(),
    entity: String(input.entity || '').trim(),
    table: String(input.table || '').trim(),
    generatorType: 'universal_sequence',
    status: 'active',
    useNewReference: false,
    gapless: Boolean(input.gapless),
    cutoverDate: input.cutoverDate ?? null,
    ...(input.legacyPrefix ? { legacyPrefix: String(input.legacyPrefix).trim().toUpperCase() } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
  };
}

/**
 * Dual-format lookup matcher: matches either legacy ID fields OR the new universal referenceNo.
 */
export function matchesAnyReference(
  record: {
    referenceNo?: string | null;
    customerId?: string | null;
    referralCode?: string | null;
    applicationNo?: string | null;
    receiptNo?: string | null;
    receiptNumber?: string | null;
    invoiceNo?: string | null;
    voucherNo?: string | null;
    refundId?: string | null;
    correctionId?: string | null;
    transactionId?: string | null;
    appointmentId?: string | null;
    caseId?: string | null;
    orderId?: string | null;
    trackingId?: string | null;
    requestCode?: string | null;
    feedbackNo?: string | null;
    internalErpRef?: string | null;
    erpReceiptNo?: string | null;
    noteNo?: string | null;
    originalInvoiceNo?: string | null;
    id?: string | number | null;
  },
  query: string,
  mode: 'exact' | 'includes' = 'exact'
): boolean {
  const q = String(query || '').trim().toUpperCase();
  if (!q) return false;
  const candidates = [
    record.referenceNo,
    record.customerId,
    record.referralCode,
    record.applicationNo,
    record.receiptNo,
    record.receiptNumber,
    record.invoiceNo,
    record.voucherNo,
    record.refundId,
    record.correctionId,
    record.transactionId,
    record.appointmentId,
    record.caseId,
    record.orderId,
    record.trackingId,
    record.requestCode,
    record.feedbackNo,
    record.internalErpRef,
    record.erpReceiptNo,
    record.noteNo,
    record.originalInvoiceNo,
    record.id !== undefined && record.id !== null ? String(record.id) : null,
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const upper = String(raw).trim().toUpperCase();
    if (mode === 'exact' ? upper === q : upper.includes(q)) {
      return true;
    }
  }
  return false;
}

/** Accepts either new MC-LP-######### or frozen legacy LPG-YYYY-YY-###### internal ERP references. */
export function isAnyLpgRefNo(value: string): boolean {
  const s = String(value || '').trim().toUpperCase();
  if (!s) return false;
  const parsed = parseUniversalRef(s);
  if (parsed && parsed.prefix === 'LP') return true;
  return /^LPG-\d{4}-\d{2}-\d{6}$/.test(s);
}

/** Accepts valid universal GST Credit Note (MC-CM-#########) or Debit Note (MC-DN-#########) numbers. */
export function isAnyTaxNoteNo(value: unknown, expectedType?: 'CM' | 'DN'): boolean {
  const parsed = parseUniversalRef(value);
  if (!parsed) return false;
  if (expectedType) return parsed.prefix === expectedType;
  return parsed.prefix === 'CM' || parsed.prefix === 'DN';
}
