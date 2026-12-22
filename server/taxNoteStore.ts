import {
  EligibleInvoiceSummary,
  getCreditNoteDeadlineForInvoiceDate,
  isCreditNoteWithinTimeLimit,
  roundMoney,
  TaxNotesGstSummary,
  TaxNoteRecord,
} from '../shared/taxNoteTypes.js';
import { ErpStore } from './erpStore.js';
import { FinanceStore } from './finance/financeStore.js';
import { Phase03Store } from './phase03Store.js';
import { stripUndefinedForFirestore } from './referenceFirestoreAdapter.js';

export const TAX_NOTES_COLLECTION = 'taxNotes';

/**
 * Modular store for CGST Section 34 / Rule 53(1A) Credit Notes (CM) & Debit Notes (DN).
 * - Never mutates or deletes original invoices or payments.
 * - Issued notes are strictly immutable (only Draft -> Issued or Draft -> Rejected).
 * - Atomic gapless MC-CM-######### / MC-DN-######### + MC-JV-######### writes happen
 *   inside Phase03Store.docSequence.createRecordWithTransaction in server/taxNoteRoutes.ts.
 */
export class TaxNoteStore {
  public notes: TaxNoteRecord[] = [];
  private hydratedFromFirestore = false;

  constructor(
    private readonly erpStore: ErpStore,
    private readonly financeStore: FinanceStore,
    private readonly phase03Store: Phase03Store
  ) {}

  public getByIdOrNo(idOrNo: string): TaxNoteRecord | undefined {
    const clean = String(idOrNo || '').trim().toUpperCase();
    if (!clean) return undefined;
    return this.notes.find(
      (n) =>
        n.recordId.toUpperCase() === clean ||
        (n.noteNo && n.noteNo.toUpperCase() === clean) ||
        (n.referenceNo && n.referenceNo.toUpperCase() === clean)
    );
  }

  public getByIdempotencyKey(key: string): TaxNoteRecord | undefined {
    const clean = String(key || '').trim();
    if (!clean) return undefined;
    return this.notes.find((n) => n.idempotencyKey === clean);
  }

  public upsert(record: TaxNoteRecord): void {
    const idx = this.notes.findIndex(
      (n) =>
        n.recordId === record.recordId ||
        (record.noteNo && n.noteNo === record.noteNo)
    );
    if (idx >= 0) {
      this.notes[idx] = record;
    } else {
      this.notes.unshift(record);
    }
  }

  public getSupplierSnapshot(entityCode = 'ENT-MAIN'): {
    name: string;
    address: string;
    gstin: string;
    stateCode: string;
    stateName: string;
  } {
    const profile = this.phase03Store?.companyProfile;
    const entity = this.financeStore?.entities?.find((e) => e.entityCode === entityCode);
    const gstin = String(profile?.gstNumber || entity?.gstin || '19EGRPR1825R1Z8').trim().toUpperCase();
    const stateCode = /^[0-9]{2}/.test(gstin) ? gstin.slice(0, 2) : '19';
    const addressParts = [
      profile?.addressLine,
      profile?.postOffice ? `PO: ${profile.postOffice}` : '',
      profile?.policeStation ? `PS: ${profile.policeStation}` : '',
      profile?.district,
      profile?.stateName,
      profile?.pinCode,
    ].filter(Boolean);
    return {
      name: String(profile?.companyName || entity?.entityName || 'MUN COMPUTER').trim(),
      address: addressParts.join(', ') || 'West Bengal, India',
      gstin,
      stateCode,
      stateName: String(profile?.stateName || 'West Bengal').trim(),
    };
  }

  public getIssuedTotalsForInvoice(originalInvoiceNo: string): {
    issuedCreditNoteTotal: number;
    issuedDebitNoteTotal: number;
  } {
    const cleanInv = String(originalInvoiceNo || '').trim().toUpperCase();
    let cm = 0;
    let dn = 0;
    for (const note of this.notes) {
      if (note.status !== 'Issued') continue;
      if (note.originalInvoiceNo.trim().toUpperCase() !== cleanInv) continue;
      if (note.noteType === 'CM') cm = roundMoney(cm + note.totalAmount);
      if (note.noteType === 'DN') dn = roundMoney(dn + note.totalAmount);
    }
    return { issuedCreditNoteTotal: cm, issuedDebitNoteTotal: dn };
  }

  /**
   * Read-only view of existing ERP invoices eligible for Credit Note / Debit Note linking.
   * Mirrors GET /api/erp/invoices calculation without mutating any invoice or payment.
   */
  public listEligibleInvoices(todayIso = new Date().toISOString().slice(0, 10)): EligibleInvoiceSummary[] {
    const customerById = new Map(this.erpStore.customers.map((c) => [c.customerId, c]));
    const paidByApp = new Map<string, { paidAmount: number; invoiceNo?: string }>();
    for (const p of this.erpStore.payments) {
      if (p.applicationNo && this.erpStore.deletedApplicationNos.has(p.applicationNo)) continue;
      if (p.verificationStatus !== 'Confirmed' || p.isVoided) continue;
      const existing = paidByApp.get(p.applicationNo);
      if (existing) {
        existing.paidAmount = roundMoney(existing.paidAmount + p.amount);
        if (!existing.invoiceNo && p.invoiceNo) existing.invoiceNo = p.invoiceNo;
      } else {
        paidByApp.set(p.applicationNo, { paidAmount: roundMoney(p.amount), invoiceNo: p.invoiceNo });
      }
    }

    const items: EligibleInvoiceSummary[] = [];
    for (const appItem of this.erpStore.applications) {
      if (
        appItem.archivedAt ||
        (appItem as { deletedAt?: string | null }).deletedAt ||
        this.erpStore.deletedApplicationNos.has(appItem.applicationNo)
      ) {
        continue;
      }
      const paySummary = paidByApp.get(appItem.applicationNo);
      const paidAmount = roundMoney(paySummary?.paidAmount ?? 0);
      const subtotal = roundMoney(appItem.subtotalAmount ?? appItem.serviceSnapshot?.customerChargeSnapshot ?? 0);
      const discountAmount = roundMoney(Math.max(0, Number(appItem.discountAmount ?? 0) || 0));
      const originalAmount = roundMoney(Math.max(0, subtotal - discountAmount));
      const balanceDue = roundMoney(Math.max(0, originalAmount - paidAmount));
      const invoiceNo = paySummary?.invoiceNo || `INV-${appItem.applicationNo}`;
      const issuedDate = String(appItem.createdAt || new Date().toISOString()).slice(0, 10);
      const cust = customerById.get(appItem.customerId);
      const { issuedCreditNoteTotal, issuedDebitNoteTotal } = this.getIssuedTotalsForInvoice(invoiceNo);
      const remainingCreditableAmount = roundMoney(Math.max(0, originalAmount - issuedCreditNoteTotal));
      const timeCheck = isCreditNoteWithinTimeLimit(issuedDate, todayIso);
      const status =
        appItem.status === 'Cancelled'
          ? 'Cancelled'
          : balanceDue <= 0
            ? 'Paid'
            : paidAmount > 0
              ? 'Partial'
              : 'Unpaid';

      const custAddress =
        [cust?.village, cust?.postOffice, cust?.policeStation, cust?.district, cust?.pinCode]
          .filter(Boolean)
          .join(', ') ||
        String(cust?.presentAddress || appItem.customerSnapshot?.presentAddress || '').trim();

      items.push({
        invoiceNo,
        applicationNo: appItem.applicationNo,
        customerId: appItem.customerId,
        customerName: appItem.customerSnapshot?.fullName || cust?.fullName || 'Customer',
        customerMobile: String(appItem.customerSnapshot?.mobile || cust?.mobile || ''),
        customerAddress: custAddress,
        customerGstin: String((cust as { gstin?: string } | undefined)?.gstin || '').trim().toUpperCase(),
        serviceName: appItem.serviceSnapshot?.name || 'CSC Service',
        issuedDate,
        originalAmount,
        paidAmount,
        balanceDue,
        status,
        issuedCreditNoteTotal,
        issuedDebitNoteTotal,
        remainingCreditableAmount,
        creditNoteDeadline: timeCheck.deadline || getCreditNoteDeadlineForInvoiceDate(issuedDate),
        creditNoteAllowedByTimeLimit: timeCheck.allowed,
      });
    }

    return items.sort((a, b) => b.issuedDate.localeCompare(a.issuedDate) || b.invoiceNo.localeCompare(a.invoiceNo));
  }

  public findEligibleInvoice(invoiceNo: string, todayIso?: string): EligibleInvoiceSummary | undefined {
    const clean = String(invoiceNo || '').trim().toUpperCase();
    if (!clean) return undefined;
    return this.listEligibleInvoices(todayIso).find(
      (inv) => inv.invoiceNo.toUpperCase() === clean || inv.applicationNo.toUpperCase() === clean
    );
  }

  public getGstSummary(entityCode = 'ENT-MAIN', fyCode: string | null = null): TaxNotesGstSummary {
    const summary: TaxNotesGstSummary = {
      entityCode,
      fyCode: fyCode || null,
      issuedCreditNoteCount: 0,
      issuedDebitNoteCount: 0,
      draftCount: 0,
      rejectedCount: 0,
      creditNotes: { taxableValue: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0, totalAmount: 0 },
      debitNotes: { taxableValue: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0, totalAmount: 0 },
      netAdjustment: { taxableValue: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0, totalAmount: 0 },
    };

    for (const n of this.notes) {
      if (entityCode && n.entityCode !== entityCode) continue;
      if (fyCode && n.refFy !== fyCode) continue;
      if (n.status === 'Draft') {
        summary.draftCount += 1;
        continue;
      }
      if (n.status === 'Rejected') {
        summary.rejectedCount += 1;
        continue;
      }
      if (n.noteType === 'CM') {
        summary.issuedCreditNoteCount += 1;
        summary.creditNotes.taxableValue = roundMoney(summary.creditNotes.taxableValue + n.taxableValue);
        summary.creditNotes.cgst = roundMoney(summary.creditNotes.cgst + n.cgstTotal);
        summary.creditNotes.sgst = roundMoney(summary.creditNotes.sgst + n.sgstTotal);
        summary.creditNotes.igst = roundMoney(summary.creditNotes.igst + n.igstTotal);
        summary.creditNotes.totalTax = roundMoney(summary.creditNotes.totalTax + n.totalTax);
        summary.creditNotes.totalAmount = roundMoney(summary.creditNotes.totalAmount + n.totalAmount);
      } else {
        summary.issuedDebitNoteCount += 1;
        summary.debitNotes.taxableValue = roundMoney(summary.debitNotes.taxableValue + n.taxableValue);
        summary.debitNotes.cgst = roundMoney(summary.debitNotes.cgst + n.cgstTotal);
        summary.debitNotes.sgst = roundMoney(summary.debitNotes.sgst + n.sgstTotal);
        summary.debitNotes.igst = roundMoney(summary.debitNotes.igst + n.igstTotal);
        summary.debitNotes.totalTax = roundMoney(summary.debitNotes.totalTax + n.totalTax);
        summary.debitNotes.totalAmount = roundMoney(summary.debitNotes.totalAmount + n.totalAmount);
      }
    }

    summary.netAdjustment = {
      taxableValue: roundMoney(summary.debitNotes.taxableValue - summary.creditNotes.taxableValue),
      cgst: roundMoney(summary.debitNotes.cgst - summary.creditNotes.cgst),
      sgst: roundMoney(summary.debitNotes.sgst - summary.creditNotes.sgst),
      igst: roundMoney(summary.debitNotes.igst - summary.creditNotes.igst),
      totalTax: roundMoney(summary.debitNotes.totalTax - summary.creditNotes.totalTax),
      totalAmount: roundMoney(summary.debitNotes.totalAmount - summary.creditNotes.totalAmount),
    };

    return summary;
  }

  /** Best-effort hydrate from Firestore if an adapter DB is attached and not yet hydrated. */
  public async ensureHydratedFromFirestore(): Promise<void> {
    if (this.hydratedFromFirestore) return;
    const db = this.phase03Store?.docSequence?.universal?.getFirestore() as {
      collection: (name: string) => { get?: () => Promise<{ docs: Array<{ data: () => Record<string, unknown> }> }> };
    } | null;
    if (!db) return;
    const col = db.collection(TAX_NOTES_COLLECTION);
    if (!col || typeof col.get !== 'function') return;
    try {
      const snap = await col.get();
      for (const doc of snap.docs) {
        const data = doc.data() as unknown as TaxNoteRecord;
        if (data && data.recordId) {
          this.upsert(data);
        }
      }
      this.hydratedFromFirestore = true;
    } catch {
      // Keep running with in-memory view if Firestore read is unavailable in test/cold env.
    }
  }

  /** Best-effort write for non-issued Draft/Rejected notes (Issued notes write atomically inside tx). */
  public async persistNonIssuedDoc(record: TaxNoteRecord): Promise<void> {
    const db = this.phase03Store?.docSequence?.universal?.getFirestore() as {
      collection: (name: string) => { doc: (id: string) => { set?: (data: Record<string, unknown>) => Promise<unknown> } };
    } | null;
    if (!db) return;
    const docRef = db.collection(TAX_NOTES_COLLECTION).doc(record.recordId);
    if (!docRef || typeof docRef.set !== 'function') return;
    await docRef.set(stripUndefinedForFirestore(record) as unknown as Record<string, unknown>);
  }
}
