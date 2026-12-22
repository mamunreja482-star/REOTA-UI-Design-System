import crypto from 'node:crypto';
import { Express, Request, Response } from 'express';
import {
  computeTaxNoteTotals,
  CREDIT_NOTE_ALLOWED_REVENUE_CODES,
  DEBIT_NOTE_ALLOWED_REVENUE_CODES,
  extractStateCodeFromGstin,
  getCreditNoteDeadlineForInvoiceDate,
  getIndianFyFromIsoDate,
  getStateNameByCode,
  isCreditNoteWithinTimeLimit,
  isValidGstin,
  roundMoney,
  TAX_NOTE_REASONS,
  TaxNoteReason,
  TaxNoteRecord,
  TaxNoteType,
} from '../shared/taxNoteTypes.js';
import { matchesAnyReference } from '../shared/referenceRegistry.js';
import { sanitizeText } from './crypto.js';
import { validateAndBuildVoucher } from './finance/accountingEngine.js';
import { FinanceStore } from './finance/financeStore.js';
import { JournalLineInput, JournalVoucherRecord } from './finance/financeTypes.js';
import { Phase03Store } from './phase03Store.js';
import { stripUndefinedForFirestore } from './referenceFirestoreAdapter.js';
import { ServerUser } from './types.js';
import { TAX_NOTES_COLLECTION, TaxNoteStore } from './taxNoteStore.js';

interface AuthedRequest extends Request {
  authUser?: ServerUser;
}

const VIEW_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'AUDITOR', 'STAFF', 'EMPLOYEE']);
const DRAFT_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'STAFF', 'EMPLOYEE']);
const APPROVE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER']);

function ok(res: Response, data: unknown, message = 'OK', status = 200) {
  return res.status(status).json({
    success: true,
    message,
    data,
    meta: { timestamp: new Date().toISOString() },
  });
}

function fail(res: Response, message: string, status = 400, code?: string) {
  return res.status(status).json({
    success: false,
    message,
    data: null,
    ...(code ? { code } : {}),
    meta: { timestamp: new Date().toISOString() },
  });
}

function roleOf(user: ServerUser): string {
  return String(user.role || '').trim().toUpperCase();
}

function getIdempotencyKey(req: Request, bodyKey?: unknown): string | undefined {
  const fromHeader = String(req.header('Idempotency-Key') || req.header('X-Idempotency-Key') || '').trim();
  const fromBody = String(bodyKey || '').trim();
  const raw = fromHeader || fromBody;
  return raw ? raw.slice(0, 128) : undefined;
}

function handleErr(res: Response, err: unknown) {
  const e = err as { statusCode?: number; code?: string; message?: string };
  const status = typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 400;
  return fail(res, e?.message || 'Tax note operation failed.', status, e?.code);
}

/**
 * Registers CGST Section 34 & Rule 53(1A) Credit Note (CM) & Debit Note (DN) routes.
 *
 * Atomic issue guarantee:
 *  - Serial number (MC-CM-######### / MC-DN-#########)
 *  - Companion GL Journal Voucher (MC-JV-#########)
 *  - taxNotes/{noteNo} document
 *  - financeVouchers/{voucherNo} document
 *  ALL commit in ONE Firestore transaction with zero gaps on failure and exact replay on retry.
 */
export function registerTaxNoteRoutes(
  app: Express,
  taxNoteStore: TaxNoteStore,
  financeStore: FinanceStore,
  phase03Store: Phase03Store,
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => void
) {
  async function issueNoteAtomically(params: {
    draft: TaxNoteRecord;
    approver: ServerUser;
    idempotencyKey?: string;
  }): Promise<{ note: TaxNoteRecord; voucher: JournalVoucherRecord | null; replayed: boolean }> {
    const { draft, approver, idempotencyKey } = params;
    const approverLabel = approver.fullName || approver.username || approver.userId;
    const nowIso = new Date().toISOString();
    const issueDate = draft.issueDate || nowIso.slice(0, 10);

    // Re-check statutory CGST Sec 34(2) credit note time limit right before issuing
    if (draft.noteType === 'CM') {
      const limit = isCreditNoteWithinTimeLimit(draft.originalInvoiceDate, issueDate);
      if (!limit.allowed) {
        throw Object.assign(
          new Error(
            `CGST Sec 34(2) time limit exceeded: Credit Note for invoice ${draft.originalInvoiceNo} (dated ${draft.originalInvoiceDate}) cannot be issued after ${limit.deadline}.`
          ),
          { statusCode: 422, code: 'CREDIT_NOTE_TIME_LIMIT_EXCEEDED' }
        );
      }

      // Over-credit guard: sum of issued CMs must never exceed linked invoice total
      const { issuedCreditNoteTotal } = taxNoteStore.getIssuedTotalsForInvoice(draft.originalInvoiceNo);
      const remaining = roundMoney(draft.originalInvoiceAmount - issuedCreditNoteTotal);
      if (draft.totalAmount > remaining + 0.01) {
        throw Object.assign(
          new Error(
            `Credit Note total (₹${draft.totalAmount.toFixed(2)}) exceeds remaining creditable balance (₹${Math.max(0, remaining).toFixed(2)}) on invoice ${draft.originalInvoiceNo}.`
          ),
          { statusCode: 422, code: 'CREDIT_NOTE_EXCEEDS_INVOICE' }
        );
      }
    }

    const docSequence = phase03Store.docSequence;
    const universal = docSequence.universal;
    const refDb = universal.getFirestore() as {
      collection: (name: string) => { doc: (id: string) => unknown };
    } | null;

    const noteIdemKey = idempotencyKey
      ? `tax-note:${draft.noteType}:${idempotencyKey}`
      : draft.idempotencyKey
        ? `tax-note:${draft.noteType}:${draft.idempotencyKey}`
        : `tax-note-draft:${draft.recordId}`;
    const voucherIdemKey = `${noteIdemKey}:jv`;

    const buildJournalLines = (noteNo: string): JournalLineInput[] => {
      if (draft.noteType === 'CM') {
        const lines: JournalLineInput[] = [
          {
            accountCode: '4090', // Sales Returns & Customer Refunds (Contra Revenue)
            partyType: 'CUSTOMER',
            partyId: draft.recipient.customerId,
            debitAmount: draft.taxableValue,
            creditAmount: 0,
            description: `Credit Note ${noteNo} taxable reversal vs ${draft.originalInvoiceNo}`,
          },
        ];
        if (draft.totalTax > 0) {
          lines.push({
            accountCode: '2110', // Output GST Payable
            partyType: 'NONE',
            debitAmount: draft.totalTax,
            creditAmount: 0,
            description: `Credit Note ${noteNo} Output GST reversal (CGST ${draft.cgstTotal} / SGST ${draft.sgstTotal} / IGST ${draft.igstTotal})`,
          });
        }
        lines.push({
          accountCode: '1100', // Accounts Receivable (Customer Dues)
          partyType: 'CUSTOMER',
          partyId: draft.recipient.customerId,
          debitAmount: 0,
          creditAmount: draft.totalAmount,
          description: `Credit Note ${noteNo} receivable reduction vs ${draft.originalInvoiceNo}`,
        });
        return lines;
      }

      // Debit Note (DN): increases customer receivable, revenue & output GST
      const lines: JournalLineInput[] = [
        {
          accountCode: '1100', // Accounts Receivable (Customer Dues)
          partyType: 'CUSTOMER',
          partyId: draft.recipient.customerId,
          debitAmount: draft.totalAmount,
          creditAmount: 0,
          description: `Debit Note ${noteNo} receivable addition vs ${draft.originalInvoiceNo}`,
        },
        {
          accountCode: draft.revenueAccountCode || '4001',
          partyType: 'CUSTOMER',
          partyId: draft.recipient.customerId,
          debitAmount: 0,
          creditAmount: draft.taxableValue,
          description: `Debit Note ${noteNo} taxable addition vs ${draft.originalInvoiceNo}`,
        },
      ];
      if (draft.totalTax > 0) {
        lines.push({
          accountCode: '2110', // Output GST Payable
          partyType: 'NONE',
          debitAmount: 0,
          creditAmount: draft.totalTax,
          description: `Debit Note ${noteNo} Output GST addition (CGST ${draft.cgstTotal} / SGST ${draft.sgstTotal} / IGST ${draft.igstTotal})`,
        });
      }
      return lines;
    };

    const created = await docSequence.createRecordWithTransaction(
      draft.noteType,
      {
        originalInvoiceNo: draft.originalInvoiceNo,
        customerId: draft.recipient.customerId,
        totalAmount: draft.totalAmount,
        entityCode: draft.entityCode,
      },
      async (tx, payload, _ref, companionRefs) => {
        const noteNo = payload.referenceNo;
        const voucherNo = companionRefs?.JV?.referenceNo;
        if (!voucherNo) {
          throw Object.assign(
            new Error(`Failed to allocate companion JV voucher number for ${noteNo}.`),
            { statusCode: 500, code: 'TAX_NOTE_JV_ALLOCATION_FAILED' }
          );
        }

        const voucher = validateAndBuildVoucher({
          voucherNo,
          idempotencyKey: voucherIdemKey,
          entityCode: draft.entityCode,
          branchCode: 'BR-01',
          costCenter: 'GENERAL',
          voucherDate: issueDate,
          voucherType: 'Journal',
          referenceType: draft.noteType === 'CM' ? 'GST_CREDIT_NOTE' : 'GST_DEBIT_NOTE',
          referenceId: noteNo,
          narration: sanitizeText(
            `${draft.noteType === 'CM' ? 'GST Credit Note' : 'GST Debit Note'} ${noteNo} linked to ${draft.originalInvoiceNo} (${draft.reason})`
          ),
          status: 'Posted',
          createdBy: draft.createdBy,
          approvedBy: approverLabel,
          lines: buildJournalLines(noteNo),
          accounts: financeStore.chartOfAccounts,
          periods: financeStore.fiscalPeriods,
        });

        const issuedNote: TaxNoteRecord = {
          ...draft,
          recordId: noteNo,
          noteNo,
          referenceNo: noteNo,
          status: 'Issued',
          refFy: payload.refFy || getIndianFyFromIsoDate(issueDate),
          issueDate,
          voucherNo: voucher.voucherNo,
          idempotencyKey: noteIdemKey,
          approvedBy: approverLabel,
          approvedAt: nowIso,
          signatureLabel: `Authorised Signatory — ${approverLabel}`,
        };

        const txWriter = tx as {
          set?: (ref: unknown, data: Record<string, unknown>) => void;
          delete?: (ref: unknown) => void;
        } | null;
        if (refDb && txWriter && typeof txWriter.set === 'function') {
          txWriter.set(
            refDb.collection(TAX_NOTES_COLLECTION).doc(issuedNote.noteNo!),
            stripUndefinedForFirestore(issuedNote) as unknown as Record<string, unknown>
          );
          txWriter.set(
            refDb.collection('financeVouchers').doc(voucher.voucherNo),
            stripUndefinedForFirestore(voucher) as unknown as Record<string, unknown>
          );
          // Remove old draft doc atomically if promoting from a separate DRAFT-* key
          if (draft.recordId !== issuedNote.noteNo && typeof txWriter.delete === 'function') {
            txWriter.delete(refDb.collection(TAX_NOTES_COLLECTION).doc(draft.recordId));
          }
        }

        return { note: issuedNote, voucher };
      },
      {
        idempotencyKey: noteIdemKey,
        actorUserId: approver.userId,
        companionAllocations: [
          {
            prefix: 'JV',
            idempotencyKey: voucherIdemKey,
            metadata: { source: 'TAX_NOTE', noteType: draft.noteType, originalInvoiceNo: draft.originalInvoiceNo },
          },
        ],
        onReplay: (_tx, existingRef) => {
          const existingNote = taxNoteStore.getByIdOrNo(existingRef.referenceNo);
          if (!existingNote) {
            throw Object.assign(
              new Error(`Replayed tax note ${existingRef.referenceNo} was not found in store.`),
              { statusCode: 409, code: 'TAX_NOTE_REPLAY_MISSING' }
            );
          }
          const existingVoucher = existingNote.voucherNo
            ? financeStore.vouchers.find((v) => v.voucherNo === existingNote.voucherNo) || null
            : null;
          return { note: existingNote, voucher: existingVoucher };
        },
      }
    );

    const replayed = Boolean(created.ref.idempotentReplay);
    if (!replayed) {
      // Remove draft entry in memory if promoted to issued MC-CM-/MC-DN-
      if (draft.recordId !== created.record.note.recordId) {
        taxNoteStore.notes = taxNoteStore.notes.filter((n) => n.recordId !== draft.recordId);
      }
      taxNoteStore.upsert(created.record.note);
      if (created.record.voucher && !financeStore.vouchers.some((v) => v.voucherNo === created.record.voucher!.voucherNo)) {
        financeStore.vouchers.unshift(created.record.voucher);
      }
    }

    return {
      note: created.record.note,
      voucher: created.record.voucher,
      replayed,
    };
  }

  // List notes with search & filters
  app.get('/api/finance/tax-notes', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!VIEW_ROLES.has(roleOf(actor))) {
      return fail(res, 'Forbidden: Not authorised to view Credit/Debit Notes.', 403);
    }
    await taxNoteStore.ensureHydratedFromFirestore();
    const noteTypeFilter = String(req.query.noteType || '').trim().toUpperCase();
    const statusFilter = String(req.query.status || '').trim();
    const invoiceFilter = String(req.query.originalInvoiceNo || '').trim().toUpperCase();
    const q = String(req.query.q || '').trim();

    let items = taxNoteStore.notes.slice();
    if (noteTypeFilter === 'CM' || noteTypeFilter === 'DN') {
      items = items.filter((n) => n.noteType === noteTypeFilter);
    }
    if (statusFilter && statusFilter !== 'ALL') {
      items = items.filter((n) => n.status.toLowerCase() === statusFilter.toLowerCase());
    }
    if (invoiceFilter) {
      items = items.filter((n) => n.originalInvoiceNo.toUpperCase() === invoiceFilter);
    }
    if (q) {
      items = items.filter(
        (n) =>
          matchesAnyReference(
            {
              noteNo: n.noteNo,
              referenceNo: n.referenceNo,
              originalInvoiceNo: n.originalInvoiceNo,
              voucherNo: n.voucherNo,
              customerId: n.recipient.customerId,
              id: n.recordId,
            },
            q,
            'includes'
          ) ||
          n.recipient.name.toLowerCase().includes(q.toLowerCase()) ||
          n.reasonDetails.toLowerCase().includes(q.toLowerCase())
      );
    }
    return ok(res, items);
  });

  // Eligible original invoices for linking (read-only)
  app.get('/api/finance/tax-notes/eligible-invoices', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!VIEW_ROLES.has(roleOf(actor))) {
      return fail(res, 'Forbidden: Not authorised to view eligible invoices.', 403);
    }
    await taxNoteStore.ensureHydratedFromFirestore();
    const q = String(req.query.q || '').trim().toLowerCase();
    let invoices = taxNoteStore.listEligibleInvoices();
    if (q) {
      invoices = invoices.filter(
        (inv) =>
          inv.invoiceNo.toLowerCase().includes(q) ||
          inv.applicationNo.toLowerCase().includes(q) ||
          inv.customerId.toLowerCase().includes(q) ||
          inv.customerName.toLowerCase().includes(q) ||
          inv.serviceName.toLowerCase().includes(q)
      );
    }
    return ok(res, invoices);
  });

  // GST / GSTR-1 Table 9B impact summary
  app.get('/api/finance/tax-notes/gst-summary', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!VIEW_ROLES.has(roleOf(actor))) {
      return fail(res, 'Forbidden: Not authorised to view GST note summary.', 403);
    }
    await taxNoteStore.ensureHydratedFromFirestore();
    const entityCode = String(req.query.entityCode || 'ENT-MAIN').trim() || 'ENT-MAIN';
    const fyCode = req.query.fy ? String(req.query.fy).trim() : null;
    return ok(res, taxNoteStore.getGstSummary(entityCode, fyCode));
  });

  // Get single note (for print view / audit detail)
  app.get('/api/finance/tax-notes/:id', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!VIEW_ROLES.has(roleOf(actor))) {
      return fail(res, 'Forbidden: Not authorised to view Credit/Debit Notes.', 403);
    }
    await taxNoteStore.ensureHydratedFromFirestore();
    const found = taxNoteStore.getByIdOrNo(String(req.params.id || ''));
    if (!found) {
      return fail(res, 'Credit/Debit Note not found.', 404, 'TAX_NOTE_NOT_FOUND');
    }
    return ok(res, found);
  });

  // Create Draft Credit Note (CM) or Debit Note (DN); optionally issueImmediately for Approvers
  app.post('/api/finance/tax-notes', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.authUser!;
      const actorRole = roleOf(actor);
      if (!DRAFT_ROLES.has(actorRole)) {
        return fail(res, 'Forbidden: Not authorised to create Credit/Debit Notes.', 403);
      }
      await taxNoteStore.ensureHydratedFromFirestore();

      const b = req.body ?? {};
      const noteType = String(b.noteType || '').trim().toUpperCase() as TaxNoteType;
      if (noteType !== 'CM' && noteType !== 'DN') {
        return fail(res, 'noteType must be "CM" (Credit Note) or "DN" (Debit Note).', 400, 'INVALID_NOTE_TYPE');
      }

      const originalInvoiceNo = String(b.originalInvoiceNo || '').trim();
      if (!originalInvoiceNo) {
        return fail(res, 'originalInvoiceNo is required (CGST Rule 53(1A)(g)).', 400, 'ORIGINAL_INVOICE_REQUIRED');
      }

      const issueDate = String(b.issueDate || new Date().toISOString().slice(0, 10)).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) {
        return fail(res, 'issueDate must be in YYYY-MM-DD format.', 400, 'INVALID_ISSUE_DATE');
      }

      const invoice = taxNoteStore.findEligibleInvoice(originalInvoiceNo, issueDate);
      if (!invoice) {
        return fail(res, `Original invoice "${originalInvoiceNo}" not found.`, 404, 'ORIGINAL_INVOICE_NOT_FOUND');
      }

      const idemKey = getIdempotencyKey(req, b.idempotencyKey);
      if (idemKey) {
        const existingByKey = taxNoteStore.getByIdempotencyKey(`tax-note:${noteType}:${idemKey}`);
        if (existingByKey) {
          return ok(res, existingByKey, `${noteType} note already created (idempotent replay)`, 200);
        }
        const existingDraft = taxNoteStore.getByIdempotencyKey(idemKey);
        if (existingDraft) {
          return ok(res, existingDraft, `${noteType} draft already created (idempotent replay)`, 200);
        }
      }

      const reason = String(b.reason || 'OTHER_CGST_SEC34').trim().toUpperCase() as TaxNoteReason;
      if (!(TAX_NOTE_REASONS as readonly string[]).includes(reason)) {
        return fail(res, `Invalid reason "${reason}".`, 400, 'INVALID_REASON');
      }
      const reasonDetails = sanitizeText(String(b.reasonDetails || '').trim());
      if (reasonDetails.length < 3) {
        return fail(res, 'reasonDetails is required (minimum 3 characters).', 400, 'REASON_DETAILS_REQUIRED');
      }

      const entityCode = String(b.entityCode || 'ENT-MAIN').trim() || 'ENT-MAIN';
      const supplier = taxNoteStore.getSupplierSnapshot(entityCode);
      const recipientGstin = String(b.recipientGstin ?? invoice.customerGstin ?? '').trim().toUpperCase();
      if (recipientGstin && !isValidGstin(recipientGstin)) {
        return fail(res, `Invalid recipient GSTIN "${recipientGstin}".`, 400, 'INVALID_RECIPIENT_GSTIN');
      }

      const placeOfSupplyStateCode = String(
        b.placeOfSupplyStateCode || extractStateCodeFromGstin(recipientGstin, supplier.stateCode)
      )
        .trim()
        .padStart(2, '0');
      const isInterState = placeOfSupplyStateCode !== supplier.stateCode;

      const totals = computeTaxNoteTotals(Array.isArray(b.lines) ? b.lines : [], isInterState);

      const creditNoteDeadline =
        noteType === 'CM'
          ? getCreditNoteDeadlineForInvoiceDate(invoice.issuedDate, b.annualReturnFiledDate)
          : null;

      if (noteType === 'CM') {
        const limit = isCreditNoteWithinTimeLimit(invoice.issuedDate, issueDate, b.annualReturnFiledDate);
        if (!limit.allowed) {
          return fail(
            res,
            `CGST Sec 34(2) time limit exceeded: Credit Note for invoice ${invoice.invoiceNo} (dated ${invoice.issuedDate}) cannot be issued after ${limit.deadline}.`,
            422,
            'CREDIT_NOTE_TIME_LIMIT_EXCEEDED'
          );
        }
        if (totals.totalAmount > invoice.remainingCreditableAmount + 0.01) {
          return fail(
            res,
            `Credit Note total (₹${totals.totalAmount.toFixed(2)}) exceeds remaining creditable balance (₹${invoice.remainingCreditableAmount.toFixed(2)}) on invoice ${invoice.invoiceNo}.`,
            422,
            'CREDIT_NOTE_EXCEEDS_INVOICE'
          );
        }
      }

      const allowedRevCodes =
        noteType === 'CM'
          ? (CREDIT_NOTE_ALLOWED_REVENUE_CODES as readonly string[])
          : (DEBIT_NOTE_ALLOWED_REVENUE_CODES as readonly string[]);
      const requestedRev = String(b.revenueAccountCode || allowedRevCodes[0]).trim();
      const revenueAccountCode = allowedRevCodes.includes(requestedRev) ? requestedRev : allowedRevCodes[0];

      const nowIso = new Date().toISOString();
      const actorLabel = actor.fullName || actor.username || actor.userId;
      const draftId = `DRAFT-${noteType}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

      const draft: TaxNoteRecord = {
        recordId: draftId,
        noteNo: null,
        referenceNo: null,
        noteType,
        status: 'Draft',
        refFy: getIndianFyFromIsoDate(issueDate),
        issueDate,
        originalInvoiceNo: invoice.invoiceNo,
        originalInvoiceDate: invoice.issuedDate,
        originalInvoiceAmount: invoice.originalAmount,
        originalApplicationNo: invoice.applicationNo,
        creditNoteDeadline,
        isInterState,
        placeOfSupplyStateCode,
        placeOfSupplyStateName: getStateNameByCode(placeOfSupplyStateCode),
        supplier,
        recipient: {
          name: sanitizeText(String(b.recipientName || invoice.customerName)),
          address: sanitizeText(String(b.recipientAddress || invoice.customerAddress || 'West Bengal, India')),
          gstin: recipientGstin,
          stateCode: placeOfSupplyStateCode,
          stateName: getStateNameByCode(placeOfSupplyStateCode),
          mobile: invoice.customerMobile,
          customerId: invoice.customerId,
        },
        reason,
        reasonDetails,
        revenueAccountCode,
        ...totals,
        voucherNo: null,
        entityCode,
        idempotencyKey: idemKey || null,
        createdBy: actorLabel,
        createdByRole: actorRole,
        createdAt: nowIso,
      };

      const issueImmediately = Boolean(b.issueImmediately);
      if (issueImmediately) {
        if (!APPROVE_ROLES.has(actorRole)) {
          return fail(
            res,
            'Forbidden: Only ADMIN, SUPER_ADMIN, or MANAGER can issue a Credit/Debit Note immediately. Submit as Draft instead.',
            403,
            'APPROVAL_ROLE_REQUIRED'
          );
        }
        const issued = await issueNoteAtomically({
          draft,
          approver: actor,
          idempotencyKey: idemKey,
        });
        return ok(
          res,
          issued.note,
          issued.replayed
            ? `${noteType} note already issued (idempotent replay)`
            : `${noteType === 'CM' ? 'Credit Note' : 'Debit Note'} ${issued.note.noteNo} issued`,
          issued.replayed ? 200 : 201
        );
      }

      taxNoteStore.upsert(draft);
      await taxNoteStore.persistNonIssuedDoc(draft);
      return ok(res, draft, 'Draft created (no gapless serial allocated yet)', 201);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // Approve & Issue Draft (allocates gapless MC-CM-/MC-DN- + MC-JV- in ONE atomic Firestore tx)
  app.post('/api/finance/tax-notes/:id/approve', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.authUser!;
      if (!APPROVE_ROLES.has(roleOf(actor))) {
        return fail(res, 'Forbidden: Only ADMIN, SUPER_ADMIN, or MANAGER can approve and issue Credit/Debit Notes.', 403);
      }
      await taxNoteStore.ensureHydratedFromFirestore();
      const target = taxNoteStore.getByIdOrNo(String(req.params.id || ''));
      if (!target) {
        return fail(res, 'Credit/Debit Note draft not found.', 404, 'TAX_NOTE_NOT_FOUND');
      }
      if (target.status === 'Issued') {
        return ok(res, target, 'Note already issued (idempotent replay)', 200);
      }
      if (target.status === 'Rejected') {
        return fail(res, 'Rejected notes cannot be approved.', 409, 'TAX_NOTE_REJECTED');
      }

      const idemKey = getIdempotencyKey(req, req.body?.idempotencyKey);
      const issued = await issueNoteAtomically({
        draft: target,
        approver: actor,
        idempotencyKey: idemKey,
      });
      return ok(
        res,
        issued.note,
        issued.replayed
          ? `Note ${issued.note.noteNo} already issued (idempotent replay)`
          : `${issued.note.noteType === 'CM' ? 'Credit Note' : 'Debit Note'} ${issued.note.noteNo} issued`,
        200
      );
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // Reject Draft (never consumes a gapless serial, zero ledger impact)
  app.post('/api/finance/tax-notes/:id/reject', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.authUser!;
      if (!APPROVE_ROLES.has(roleOf(actor))) {
        return fail(res, 'Forbidden: Only ADMIN, SUPER_ADMIN, or MANAGER can reject Credit/Debit Notes.', 403);
      }
      await taxNoteStore.ensureHydratedFromFirestore();
      const target = taxNoteStore.getByIdOrNo(String(req.params.id || ''));
      if (!target) {
        return fail(res, 'Credit/Debit Note draft not found.', 404, 'TAX_NOTE_NOT_FOUND');
      }
      if (target.status === 'Issued') {
        return fail(res, 'Issued GST notes are immutable and cannot be rejected or deleted. Issue a counter note instead.', 409, 'TAX_NOTE_IMMUTABLE');
      }
      if (target.status === 'Rejected') {
        return ok(res, target, 'Already rejected', 200);
      }

      const updated: TaxNoteRecord = {
        ...target,
        status: 'Rejected',
        rejectedBy: actor.fullName || actor.username || actor.userId,
        rejectedAt: new Date().toISOString(),
        rejectionReason: sanitizeText(String(req.body?.reason || 'Rejected during review')),
      };
      taxNoteStore.upsert(updated);
      await taxNoteStore.persistNonIssuedDoc(updated);
      return ok(res, updated, 'Draft rejected (zero serial consumed)');
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // Block hard deletion of any issued note per CGST audit immutability
  app.delete('/api/finance/tax-notes/:id', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (!APPROVE_ROLES.has(roleOf(actor))) {
      return fail(res, 'Forbidden.', 403);
    }
    return fail(
      res,
      'Credit/Debit Notes cannot be hard-deleted (GST audit immutability). Reject drafts or issue a counter note for issued records.',
      403,
      'TAX_NOTE_DELETE_FORBIDDEN'
    );
  });
}
