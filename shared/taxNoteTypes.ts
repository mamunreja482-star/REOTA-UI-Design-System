/**
 * Shared CGST Section 34 & Rule 53(1A) Credit Note (CM) and Debit Note (DN) Types & Pure Helpers.
 *
 * - Numbering: MC-CM-000000001 (gapless) / MC-DN-000000001 (gapless) via Universal Reference Engine.
 * - Original invoice is strictly immutable (never edited or deleted).
 * - Draft notes consume zero gapless serials and have zero tax/ledger impact.
 * - Serial number, taxNotes document, and balanced GL Journal Voucher (MC-JV-#########)
 *   are committed together on approval/issuance inside the same Firestore transaction.
 */

export type TaxNoteType = 'CM' | 'DN';
export type TaxNoteStatus = 'Draft' | 'Issued' | 'Rejected';

export const TAX_NOTE_REASONS = [
  'SALES_RETURN',
  'POST_SALE_DISCOUNT',
  'DEFICIENCY_IN_SERVICE',
  'TAX_CHARGED_EXCESS',
  'PRICE_REVISION_UP',
  'TAX_UNDERCHARGED',
  'ADDITIONAL_SERVICE_FEE',
  'RATE_OR_QUANTITY_DIFFERENCE',
  'OTHER_CGST_SEC34',
] as const;

export type TaxNoteReason = (typeof TAX_NOTE_REASONS)[number];

export const TAX_NOTE_REASON_LABELS: Record<TaxNoteReason, string> = {
  SALES_RETURN: 'Sales Return / Goods Returned (Sec 34(1))',
  POST_SALE_DISCOUNT: 'Post-Sale Discount Agreed in Advance (Sec 15(3)(b))',
  DEFICIENCY_IN_SERVICE: 'Deficiency in Service (Sec 34(1))',
  TAX_CHARGED_EXCESS: 'Excess Tax / Value Charged in Original Invoice (Sec 34(1))',
  PRICE_REVISION_UP: 'Upward Price / Taxable Value Revision (Sec 34(3))',
  TAX_UNDERCHARGED: 'Tax Undercharged in Original Invoice (Sec 34(3))',
  ADDITIONAL_SERVICE_FEE: 'Additional Chargeable Service / Supply (Sec 34(3))',
  RATE_OR_QUANTITY_DIFFERENCE: 'Rate / Quantity Difference (Sec 34)',
  OTHER_CGST_SEC34: 'Other Statutory Adjustment (CGST Sec 34)',
};

export const CREDIT_NOTE_ALLOWED_REVENUE_CODES = ['4090'] as const;
export const DEBIT_NOTE_ALLOWED_REVENUE_CODES = ['4001', '4002', '4010', '4120'] as const;

export interface TaxNoteLineItem {
  description: string;
  hsnSac: string;
  quantity: number;
  unitPrice: number;
  taxableValue: number;
  gstRatePct: number; // e.g. 0, 5, 12, 18, 28
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
}

export interface TaxNoteLineInput {
  description: string;
  hsnSac?: string;
  quantity?: number;
  unitPrice?: number;
  taxableValue?: number;
  gstRatePct?: number;
}

export interface TaxNotePartySnapshot {
  name: string;
  address: string;
  gstin: string;
  stateCode: string;
  stateName: string;
  mobile?: string;
  customerId?: string;
}

export interface TaxNoteRecord {
  /** Immutable draft key (e.g. DRAFT-CM-<uuid>) or issued universal ref (MC-CM-000000001). */
  recordId: string;
  /** Blank while Draft; gapless universal MC-CM-######### / MC-DN-######### once Issued. */
  noteNo: string | null;
  referenceNo: string | null;
  noteType: TaxNoteType;
  status: TaxNoteStatus;
  /** Financial year of note issue date (e.g. '2026-27'). Stored separately per universal ref rules. */
  refFy: string;
  issueDate: string; // YYYY-MM-DD (Rule 53(1A)(f))
  /** Serial/date of corresponding original tax invoice (Rule 53(1A)(g) — immutable link). */
  originalInvoiceNo: string;
  originalInvoiceDate: string; // YYYY-MM-DD
  originalInvoiceAmount: number;
  originalApplicationNo?: string | null;
  /** Statutory CGST Sec 34(2) deadline for Credit Note (YYYY-11-30 following FY end). */
  creditNoteDeadline: string | null;
  isInterState: boolean;
  placeOfSupplyStateCode: string;
  placeOfSupplyStateName: string;
  supplier: TaxNotePartySnapshot;
  recipient: TaxNotePartySnapshot;
  reason: TaxNoteReason;
  reasonDetails: string;
  /** Optional linked GL revenue code for DN (defaults to '4001'); CM always debits contra-revenue '4090'. */
  revenueAccountCode: string;
  lines: TaxNoteLineItem[];
  taxableValue: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  totalTax: number;
  totalAmount: number;
  /** Balanced GL Journal Voucher created on Issue (MC-JV-#########). */
  voucherNo: string | null;
  entityCode: string;
  idempotencyKey?: string | null;
  createdBy: string;
  createdByRole: string;
  createdAt: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  rejectedBy?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  signatureLabel?: string | null;
}

export interface EligibleInvoiceSummary {
  invoiceNo: string;
  applicationNo: string;
  customerId: string;
  customerName: string;
  customerMobile: string;
  customerAddress: string;
  customerGstin: string;
  serviceName: string;
  issuedDate: string;
  originalAmount: number;
  paidAmount: number;
  balanceDue: number;
  status: string;
  issuedCreditNoteTotal: number;
  issuedDebitNoteTotal: number;
  remainingCreditableAmount: number;
  creditNoteDeadline: string;
  creditNoteAllowedByTimeLimit: boolean;
}

export interface TaxNotesGstSummary {
  entityCode: string;
  fyCode: string | null;
  issuedCreditNoteCount: number;
  issuedDebitNoteCount: number;
  draftCount: number;
  rejectedCount: number;
  creditNotes: {
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
    totalAmount: number;
  };
  debitNotes: {
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
    totalAmount: number;
  };
  /** Net adjustment to Output Liability = Debit Notes − Credit Notes (positive adds tax, negative reduces tax). */
  netAdjustment: {
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
    totalAmount: number;
  };
}

export const GST_STATE_CODE_NAMES: Record<string, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
};

export function roundMoney(val: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function isValidGstin(gstin: string | null | undefined): boolean {
  const clean = String(gstin || '').trim().toUpperCase();
  if (!clean) return false;
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(clean);
}

export function extractStateCodeFromGstin(gstin: string | null | undefined, fallback = '19'): string {
  const clean = String(gstin || '').trim().toUpperCase();
  if (/^[0-9]{2}/.test(clean)) {
    const code = clean.slice(0, 2);
    if (GST_STATE_CODE_NAMES[code]) return code;
  }
  return fallback;
}

export function getStateNameByCode(stateCode: string): string {
  const clean = String(stateCode || '').trim().padStart(2, '0');
  return GST_STATE_CODE_NAMES[clean] || 'West Bengal';
}

/**
 * Indian Financial Year label (Apr 1 - Mar 31) from YYYY-MM-DD date string.
 * Example: '2026-12-22' -> '2026-27', '2027-02-10' -> '2026-27'.
 */
export function getIndianFyFromIsoDate(dateIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateIso || '').trim());
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : new Date();
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

/**
 * CGST Section 34(2) Credit Note statutory time limit:
 * Earlier of:
 *  - 30th November following the end of the financial year in which the supply was made, OR
 *  - Actual date of furnishing the relevant annual return (if supplied).
 *
 * Example: Invoice dated 2025-10-15 (FY 2025-26, ends 2026-03-31) -> deadline 2026-11-30.
 * Example: Invoice dated 2026-04-05 (FY 2026-27, ends 2027-03-31) -> deadline 2027-11-30.
 */
export function getCreditNoteDeadlineForInvoiceDate(
  originalInvoiceDateIso: string,
  annualReturnFiledDateIso?: string | null
): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(originalInvoiceDateIso || '').trim());
  if (!m) {
    throw new Error('Invalid originalInvoiceDate format. Expected YYYY-MM-DD.');
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const fyEndYear = month >= 4 ? year + 1 : year;
  const statutoryDeadline = `${fyEndYear}-11-30`;
  const filed = String(annualReturnFiledDateIso || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(filed) && filed < statutoryDeadline) {
    return filed;
  }
  return statutoryDeadline;
}

export function isCreditNoteWithinTimeLimit(
  originalInvoiceDateIso: string,
  noteIssueDateIso: string,
  annualReturnFiledDateIso?: string | null
): { allowed: boolean; deadline: string } {
  const deadline = getCreditNoteDeadlineForInvoiceDate(originalInvoiceDateIso, annualReturnFiledDateIso);
  const issueDate = String(noteIssueDateIso || '').trim().slice(0, 10);
  return {
    allowed: /^\d{4}-\d{2}-\d{2}$/.test(issueDate) && issueDate <= deadline,
    deadline,
  };
}

export const ALLOWED_GST_SLABS = new Set([0, 0.25, 3, 5, 12, 18, 28]);

/**
 * Computes CGST/SGST (intra-state) or IGST (inter-state) line totals cleanly.
 */
export function computeTaxNoteTotals(
  rawLines: ReadonlyArray<TaxNoteLineInput>,
  isInterState: boolean
): {
  lines: TaxNoteLineItem[];
  taxableValue: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  totalTax: number;
  totalAmount: number;
} {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new Error('At least one line item is required.');
  }

  let taxableValue = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;

  const lines: TaxNoteLineItem[] = rawLines.map((raw, idx) => {
    const description = String(raw.description || '').trim();
    if (!description) {
      throw new Error(`Line ${idx + 1}: description is required.`);
    }
    const hsnSac = String(raw.hsnSac || '').trim() || '9983';
    const quantity = Math.max(0, Number(raw.quantity ?? 1) || 0);
    const hasExplicitTaxable = raw.taxableValue !== undefined && raw.taxableValue !== null;
    const rawUnitPrice = hasExplicitTaxable
      ? Number(raw.unitPrice ?? raw.taxableValue) || 0
      : Number(raw.unitPrice ?? 0) || 0;
    const lineTaxable = roundMoney(
      hasExplicitTaxable ? Number(raw.taxableValue) : quantity * rawUnitPrice
    );
    if (!Number.isFinite(lineTaxable) || lineTaxable <= 0) {
      throw new Error(`Line ${idx + 1}: taxable value must be greater than zero.`);
    }
    const effectiveQty = quantity > 0 ? quantity : 1;
    const effectiveUnitPrice = roundMoney(hasExplicitTaxable ? lineTaxable / effectiveQty : rawUnitPrice);
    const gstRatePct = Number(raw.gstRatePct ?? 0);
    if (!ALLOWED_GST_SLABS.has(gstRatePct)) {
      throw new Error(`Line ${idx + 1}: GST rate ${gstRatePct}% is invalid. Allowed slabs: 0, 0.25, 3, 5, 12, 18, 28.`);
    }

    const lineTax = roundMoney((lineTaxable * gstRatePct) / 100);
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;
    if (isInterState) {
      igstAmount = lineTax;
    } else {
      cgstAmount = roundMoney(lineTax / 2);
      sgstAmount = roundMoney(lineTax - cgstAmount);
    }
    const lineTotal = roundMoney(lineTaxable + cgstAmount + sgstAmount + igstAmount);

    taxableValue = roundMoney(taxableValue + lineTaxable);
    cgstTotal = roundMoney(cgstTotal + cgstAmount);
    sgstTotal = roundMoney(sgstTotal + sgstAmount);
    igstTotal = roundMoney(igstTotal + igstAmount);

    return {
      description,
      hsnSac,
      quantity: effectiveQty,
      unitPrice: effectiveUnitPrice,
      taxableValue: lineTaxable,
      gstRatePct,
      cgstAmount,
      sgstAmount,
      igstAmount,
      lineTotal,
    };
  });

  const totalTax = roundMoney(cgstTotal + sgstTotal + igstTotal);
  const totalAmount = roundMoney(taxableValue + totalTax);
  return { lines, taxableValue, cgstTotal, sgstTotal, igstTotal, totalTax, totalAmount };
}
