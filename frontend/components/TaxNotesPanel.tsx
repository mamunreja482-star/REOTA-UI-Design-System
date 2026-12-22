import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileMinus2,
  FilePlus2,
  Plus,
  Printer,
  RefreshCw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import {
  EligibleInvoiceSummary,
  GST_STATE_CODE_NAMES,
  TAX_NOTE_REASON_LABELS,
  TAX_NOTE_REASONS,
  TaxNoteReason,
  TaxNoteRecord,
  TaxNotesGstSummary,
  TaxNoteType,
} from '../../shared/taxNoteTypes';
import { UserProfile } from '../modules/types';
import { apiRequest } from '../services/apiClient';
import { formatCurrency } from '../services/apiClient';
import { formatDateIST } from '../services/formatters';
import { extractFriendlyErrorMessage } from '../services/firebase';
import { Button } from './Button';

interface TaxNotesPanelProps {
  currentUser: UserProfile;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const APPROVER_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER']);
const DRAFT_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'STAFF', 'EMPLOYEE']);

interface DraftLineState {
  description: string;
  hsnSac: string;
  quantity: string;
  unitPrice: string;
  gstRatePct: string;
}

const emptyLine = (desc = '', price = ''): DraftLineState => ({
  description: desc,
  hsnSac: '9983',
  quantity: '1',
  unitPrice: price,
  gstRatePct: '18',
});

export const TaxNotesPanel: React.FC<TaxNotesPanelProps> = ({ currentUser, onShowToast }) => {
  const role = String(currentUser.role || '').toUpperCase();
  const canApprove = APPROVER_ROLES.has(role);
  const canDraft = DRAFT_ROLES.has(role);

  const [notes, setNotes] = useState<TaxNoteRecord[]>([]);
  const [invoices, setInvoices] = useState<EligibleInvoiceSummary[]>([]);
  const [summary, setSummary] = useState<TaxNotesGstSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'CM' | 'DN'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'Draft' | 'Issued' | 'Rejected'>('ALL');

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [printNote, setPrintNote] = useState<TaxNoteRecord | null>(null);

  // Create form state
  const [noteType, setNoteType] = useState<TaxNoteType>('CM');
  const [selectedInvoiceNo, setSelectedInvoiceNo] = useState('');
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [recipientGstin, setRecipientGstin] = useState('');
  const [placeOfSupplyStateCode, setPlaceOfSupplyStateCode] = useState('19');
  const [reason, setReason] = useState<TaxNoteReason>('SALES_RETURN');
  const [reasonDetails, setReasonDetails] = useState('');
  const [revenueAccountCode, setRevenueAccountCode] = useState('4001');
  const [issueImmediately, setIssueImmediately] = useState(false);
  const [lines, setLines] = useState<DraftLineState[]>([emptyLine()]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [notesRes, invRes, sumRes] = await Promise.all([
        apiRequest<TaxNoteRecord[]>('/finance/tax-notes'),
        apiRequest<EligibleInvoiceSummary[]>('/finance/tax-notes/eligible-invoices'),
        apiRequest<TaxNotesGstSummary>('/finance/tax-notes/gst-summary'),
      ]);
      setNotes(notesRes.data || []);
      setInvoices(invRes.data || []);
      setSummary(sumRes.data || null);
    } catch (err) {
      onShowToast('error', 'Failed to load Credit/Debit Notes', extractFriendlyErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectedInvoice = useMemo(
    () => invoices.find((i) => i.invoiceNo === selectedInvoiceNo) || null,
    [invoices, selectedInvoiceNo]
  );

  const openCreateModal = (presetType: TaxNoteType) => {
    setNoteType(presetType);
    setSelectedInvoiceNo('');
    setIssueDate(new Date().toISOString().slice(0, 10));
    setRecipientGstin('');
    setPlaceOfSupplyStateCode('19');
    setReason(presetType === 'CM' ? 'SALES_RETURN' : 'ADDITIONAL_SERVICE_FEE');
    setReasonDetails('');
    setRevenueAccountCode('4001');
    setIssueImmediately(false);
    setLines([emptyLine()]);
    setShowCreateModal(true);
  };

  const handleSelectInvoice = (invNo: string) => {
    setSelectedInvoiceNo(invNo);
    const inv = invoices.find((i) => i.invoiceNo === invNo);
    if (!inv) return;
    setRecipientGstin(inv.customerGstin || '');
    setPlaceOfSupplyStateCode(
      inv.customerGstin && /^[0-9]{2}/.test(inv.customerGstin) ? inv.customerGstin.slice(0, 2) : '19'
    );
    setLines([
      emptyLine(
        `${inv.serviceName} (Ref: ${inv.invoiceNo})`,
        inv.remainingCreditableAmount > 0 && noteType === 'CM'
          ? String(inv.remainingCreditableAmount)
          : String(inv.originalAmount)
      ),
    ]);
  };

  const previewTotals = useMemo(() => {
    const isInterState = placeOfSupplyStateCode !== '19';
    let taxable = 0;
    let totalTax = 0;
    for (const l of lines) {
      const qty = Math.max(0, Number(l.quantity) || 0);
      const price = Math.max(0, Number(l.unitPrice) || 0);
      const rate = Math.max(0, Number(l.gstRatePct) || 0);
      const lt = qty * price;
      taxable += lt;
      totalTax += (lt * rate) / 100;
    }
    return {
      isInterState,
      taxable: Math.round(taxable * 100) / 100,
      totalTax: Math.round(totalTax * 100) / 100,
      grandTotal: Math.round((taxable + totalTax) * 100) / 100,
    };
  }, [lines, placeOfSupplyStateCode]);

  const handleSubmitNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInvoiceNo) {
      onShowToast('error', 'Select an original invoice', 'CGST Rule 53(1A) requires linking to an existing invoice.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        noteType,
        originalInvoiceNo: selectedInvoiceNo,
        issueDate,
        recipientGstin: recipientGstin.trim().toUpperCase(),
        placeOfSupplyStateCode,
        reason,
        reasonDetails: reasonDetails.trim(),
        revenueAccountCode,
        issueImmediately: canApprove ? issueImmediately : false,
        idempotencyKey: `${noteType}-${selectedInvoiceNo}-${Date.now()}`,
        lines: lines.map((l) => ({
          description: l.description.trim(),
          hsnSac: l.hsnSac.trim() || '9983',
          quantity: Number(l.quantity) || 1,
          unitPrice: Number(l.unitPrice) || 0,
          gstRatePct: Number(l.gstRatePct) || 0,
        })),
      };
      const res = await apiRequest<TaxNoteRecord>('/finance/tax-notes', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onShowToast(
        'success',
        res.data.noteNo ? `${res.data.noteNo} Issued` : 'Draft Created',
        res.message
      );
      setShowCreateModal(false);
      await loadAll();
      if (res.data.status === 'Issued') {
        setPrintNote(res.data);
      }
    } catch (err) {
      onShowToast('error', 'Could not save note', extractFriendlyErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleApprove = async (note: TaxNoteRecord) => {
    setSaving(true);
    try {
      const res = await apiRequest<TaxNoteRecord>(
        `/finance/tax-notes/${encodeURIComponent(note.recordId)}/approve`,
        { method: 'POST', body: JSON.stringify({ idempotencyKey: `approve-${note.recordId}` }) }
      );
      onShowToast('success', `${res.data.noteNo} Issued`, `Posted GL Voucher ${res.data.voucherNo || ''}`);
      await loadAll();
      setPrintNote(res.data);
    } catch (err) {
      onShowToast('error', 'Approval failed', extractFriendlyErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReject = async (note: TaxNoteRecord) => {
    setSaving(true);
    try {
      await apiRequest<TaxNoteRecord>(
        `/finance/tax-notes/${encodeURIComponent(note.recordId)}/reject`,
        { method: 'POST', body: JSON.stringify({ reason: 'Rejected during review' }) }
      );
      onShowToast('info', 'Draft Rejected', 'No gapless serial number was consumed.');
      await loadAll();
    } catch (err) {
      onShowToast('error', 'Reject failed', extractFriendlyErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const filteredNotes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes.filter((n) => {
      if (typeFilter !== 'ALL' && n.noteType !== typeFilter) return false;
      if (statusFilter !== 'ALL' && n.status !== statusFilter) return false;
      if (!q) return true;
      return (
        (n.noteNo || '').toLowerCase().includes(q) ||
        n.recordId.toLowerCase().includes(q) ||
        n.originalInvoiceNo.toLowerCase().includes(q) ||
        (n.voucherNo || '').toLowerCase().includes(q) ||
        n.recipient.name.toLowerCase().includes(q) ||
        (n.recipient.customerId || '').toLowerCase().includes(q)
      );
    });
  }, [notes, query, typeFilter, statusFilter]);

  return (
    <div className="space-y-4">
      {/* Top Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="text-xs text-neutral-600 dark:text-neutral-400">
          CGST Section 34 &amp; Rule 53(1A) — Gapless <span className="font-mono font-semibold">MC-CM-#########</span> &amp;{' '}
          <span className="font-mono font-semibold">MC-DN-#########</span> linked to immutable original invoices.
        </div>
        <div className="flex flex-wrap gap-2">
          {canDraft && (
            <>
              <Button
                size="sm"
                variant="primary"
                icon={<FileMinus2 className="h-3.5 w-3.5" />}
                onClick={() => openCreateModal('CM')}
              >
                New Credit Note (CM)
              </Button>
              <Button
                size="sm"
                variant="outline"
                icon={<FilePlus2 className="h-3.5 w-3.5" />}
                onClick={() => openCreateModal('DN')}
              >
                New Debit Note (DN)
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="outline"
            loading={loading}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadAll()}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* KPI Summary (GSTR-1 Table 9B impact) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
          <div className="text-neutral-500">Issued Credit Notes (CM)</div>
          <div className="mt-1 text-lg font-bold font-mono text-rose-700 dark:text-rose-400">
            {formatCurrency(summary?.creditNotes.totalAmount || 0)}
          </div>
          <div className="text-[11px] text-neutral-500 font-mono">
            {summary?.issuedCreditNoteCount || 0} notes · Tax −{formatCurrency(summary?.creditNotes.totalTax || 0)}
          </div>
        </div>
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
          <div className="text-neutral-500">Issued Debit Notes (DN)</div>
          <div className="mt-1 text-lg font-bold font-mono text-emerald-700 dark:text-emerald-400">
            {formatCurrency(summary?.debitNotes.totalAmount || 0)}
          </div>
          <div className="text-[11px] text-neutral-500 font-mono">
            {summary?.issuedDebitNoteCount || 0} notes · Tax +{formatCurrency(summary?.debitNotes.totalTax || 0)}
          </div>
        </div>
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
          <div className="text-neutral-500">Net Output GST Adj (DN − CM)</div>
          <div className="mt-1 text-lg font-bold font-mono text-[#0B132B] dark:text-white">
            {formatCurrency(summary?.netAdjustment.totalTax || 0)}
          </div>
          <div className="text-[11px] text-neutral-500">GSTR-1 Table 9B adjustment</div>
        </div>
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
          <div className="text-neutral-500">Pending Drafts</div>
          <div className="mt-1 text-lg font-bold font-mono text-amber-700 dark:text-amber-400">
            {summary?.draftCount || 0}
          </div>
          <div className="text-[11px] text-neutral-500">Zero serials used while Draft</div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search MC-CM-, MC-DN-, original invoice, JV voucher, or customer..."
            className="w-full h-9 pl-9 pr-3 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md focus:outline-none focus:border-[#0B132B]"
          />
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {(['ALL', 'CM', 'DN'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTypeFilter(t)}
              className={`px-2.5 py-1.5 rounded border font-medium cursor-pointer ${
                typeFilter === t
                  ? 'bg-[#0B132B] text-white border-[#0B132B] dark:bg-[#0D2A6C]'
                  : 'bg-white dark:bg-[#070D1F] border-slate-200 dark:border-slate-800'
              }`}
            >
              {t === 'ALL' ? 'All Types' : t === 'CM' ? 'Credit (CM)' : 'Debit (DN)'}
            </button>
          ))}
          {(['ALL', 'Draft', 'Issued', 'Rejected'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`px-2.5 py-1.5 rounded border font-medium cursor-pointer ${
                statusFilter === s
                  ? 'bg-[#0D2A6C] text-white border-[#0D2A6C]'
                  : 'bg-white dark:bg-[#070D1F] border-slate-200 dark:border-slate-800'
              }`}
            >
              {s === 'ALL' ? 'All Status' : s}
            </button>
          ))}
        </div>
      </div>

      {/* Notes Table */}
      <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {loading && filteredNotes.length === 0 ? (
          <div className="p-8 text-center text-xs text-neutral-500">Loading Credit &amp; Debit Notes...</div>
        ) : filteredNotes.length === 0 ? (
          <div className="p-8 text-center text-xs text-neutral-500">
            No Credit Notes (CM) or Debit Notes (DN) recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {filteredNotes.map((n) => (
              <div
                key={n.recordId}
                className="p-3.5 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-[#F4F6FA] dark:hover:bg-neutral-800/40"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={`px-2 py-0.5 rounded font-semibold text-[11px] ${
                        n.noteType === 'CM'
                          ? 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                          : 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      }`}
                    >
                      {n.noteType === 'CM' ? 'Credit Note (CM)' : 'Debit Note (DN)'}
                    </span>
                    <span className="font-mono font-bold text-[#0B132B] dark:text-white">
                      {n.noteNo || n.recordId}
                    </span>
                    <span className="font-mono text-[11px] text-neutral-500">
                      · Inv: {n.originalInvoiceNo} ({n.originalInvoiceDate})
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${
                        n.status === 'Issued'
                          ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                          : n.status === 'Rejected'
                            ? 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400'
                            : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
                      }`}
                    >
                      {n.status}
                    </span>
                    {n.voucherNo && (
                      <span className="font-mono text-[11px] text-neutral-500">· GL: {n.voucherNo}</span>
                    )}
                  </div>
                  <div className="text-xs text-neutral-800 dark:text-neutral-200">
                    <span className="font-semibold">{n.recipient.name}</span>{' '}
                    {n.recipient.customerId && (
                      <span className="font-mono text-neutral-500">({n.recipient.customerId})</span>
                    )}
                    <span className="ml-2 text-neutral-500">· Issued {formatDateIST(n.issueDate)}</span>
                  </div>
                  <div className="text-[11px] text-neutral-500">
                    {TAX_NOTE_REASON_LABELS[n.reason]} — {n.reasonDetails}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <div className="text-left lg:text-right font-mono text-xs tabular-nums">
                    <div className="font-bold text-[#0B132B] dark:text-white">
                      {formatCurrency(n.totalAmount)}
                    </div>
                    <div className="text-[11px] text-neutral-500">
                      Taxable {formatCurrency(n.taxableValue)} + Tax {formatCurrency(n.totalTax)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {n.status === 'Draft' && canApprove && (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          loading={saving}
                          icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                          onClick={() => void handleApprove(n)}
                        >
                          Approve &amp; Issue
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={saving}
                          icon={<XCircle className="h-3.5 w-3.5" />}
                          onClick={() => void handleReject(n)}
                        >
                          Reject
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      icon={<Printer className="h-3.5 w-3.5" />}
                      onClick={() => setPrintNote(n)}
                    >
                      Print
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-xl w-full max-w-3xl shadow-xl my-8">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                {noteType === 'CM' ? 'Create GST Credit Note (MC-CM-)' : 'Create GST Debit Note (MC-DN-)'}
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-neutral-500 hover:text-neutral-800 dark:hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitNote} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium mb-1">Note Type</label>
                  <select
                    value={noteType}
                    onChange={(e) => {
                      const next = e.target.value as TaxNoteType;
                      setNoteType(next);
                      setReason(next === 'CM' ? 'SALES_RETURN' : 'ADDITIONAL_SERVICE_FEE');
                    }}
                    className="w-full h-9 px-2.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F]"
                  >
                    <option value="CM">Credit Note (CM) — Reduce Invoice</option>
                    <option value="DN">Debit Note (DN) — Add Charge</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-medium mb-1">Original Invoice (Immutable Link) *</label>
                  <select
                    required
                    value={selectedInvoiceNo}
                    onChange={(e) => handleSelectInvoice(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                  >
                    <option value="">-- Select existing invoice --</option>
                    {invoices.map((inv) => (
                      <option key={inv.invoiceNo} value={inv.invoiceNo}>
                        {inv.invoiceNo} | {inv.customerName} | ₹{inv.originalAmount.toFixed(2)} | {inv.issuedDate}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {selectedInvoice && noteType === 'CM' && (
                <div
                  className={`p-3 rounded-lg border flex items-start gap-2 ${
                    selectedInvoice.creditNoteAllowedByTimeLimit
                      ? 'bg-blue-50/70 border-blue-200 text-blue-900 dark:bg-blue-950/30 dark:border-blue-800 dark:text-blue-200'
                      : 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/30 dark:border-rose-800 dark:text-rose-200'
                  }`}
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    CGST Sec 34(2) Credit Note deadline: <strong className="font-mono">{selectedInvoice.creditNoteDeadline}</strong>.
                    Remaining creditable balance: <strong className="font-mono">{formatCurrency(selectedInvoice.remainingCreditableAmount)}</strong>{' '}
                    (Original: {formatCurrency(selectedInvoice.originalAmount)}).
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium mb-1">Issue Date *</label>
                  <input
                    type="date"
                    required
                    value={issueDate}
                    onChange={(e) => setIssueDate(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Recipient GSTIN (Optional)</label>
                  <input
                    type="text"
                    value={recipientGstin}
                    onChange={(e) => setRecipientGstin(e.target.value.toUpperCase())}
                    placeholder="19XXXXX0000X1Z5"
                    className="w-full h-9 px-2.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Place of Supply *</label>
                  <select
                    value={placeOfSupplyStateCode}
                    onChange={(e) => setPlaceOfSupplyStateCode(e.target.value)}
                    className="w-full h-9 px-2.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F]"
                  >
                    {Object.entries(GST_STATE_CODE_NAMES).map(([code, name]) => (
                      <option key={code} value={code}>
                        {code} — {name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">CGST Sec 34 Reason *</label>
                  <select
                    value={reason}
                    onChange={(e) => setReason(e.target.value as TaxNoteReason)}
                    className="w-full h-9 px-2.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F]"
                  >
                    {TAX_NOTE_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {TAX_NOTE_REASON_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
                {noteType === 'DN' && (
                  <div>
                    <label className="block font-medium mb-1">Revenue GL Account</label>
                    <select
                      value={revenueAccountCode}
                      onChange={(e) => setRevenueAccountCode(e.target.value)}
                      className="w-full h-9 px-2.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F]"
                    >
                      <option value="4001">4001 — CSC &amp; Cyber Cafe Service Fees</option>
                      <option value="4002">4002 — PVC Card Printing Income</option>
                      <option value="4010">4010 — Hardware &amp; POS Product Sales</option>
                      <option value="4120">4120 — Subscription &amp; AMC Revenue</option>
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label className="block font-medium mb-1">Reason Details *</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={reasonDetails}
                  onChange={(e) => setReasonDetails(e.target.value)}
                  placeholder="Describe adjustment reason clearly for audit & GST compliance..."
                  className="w-full h-9 px-2.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F]"
                />
              </div>

              {/* Line Items */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">Line Items (HSN/SAC &amp; Tax)</span>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => [...prev, emptyLine()])}
                    className="inline-flex items-center gap-1 text-[#0D2A6C] dark:text-blue-400 font-medium cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Line
                  </button>
                </div>
                {lines.map((line, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      required
                      placeholder="Description"
                      value={line.description}
                      onChange={(e) =>
                        setLines((p) => p.map((item, i) => (i === idx ? { ...item, description: e.target.value } : item)))
                      }
                      className="col-span-4 h-8 px-2 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F]"
                    />
                    <input
                      placeholder="HSN/SAC"
                      value={line.hsnSac}
                      onChange={(e) =>
                        setLines((p) => p.map((item, i) => (i === idx ? { ...item, hsnSac: e.target.value } : item)))
                      }
                      className="col-span-2 h-8 px-2 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                    />
                    <input
                      type="number"
                      min="0.01"
                      step="any"
                      placeholder="Qty"
                      value={line.quantity}
                      onChange={(e) =>
                        setLines((p) => p.map((item, i) => (i === idx ? { ...item, quantity: e.target.value } : item)))
                      }
                      className="col-span-1 h-8 px-2 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                    />
                    <input
                      required
                      type="number"
                      min="0.01"
                      step="0.01"
                      placeholder="Unit Price"
                      value={line.unitPrice}
                      onChange={(e) =>
                        setLines((p) => p.map((item, i) => (i === idx ? { ...item, unitPrice: e.target.value } : item)))
                      }
                      className="col-span-2 h-8 px-2 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                    />
                    <select
                      value={line.gstRatePct}
                      onChange={(e) =>
                        setLines((p) => p.map((item, i) => (i === idx ? { ...item, gstRatePct: e.target.value } : item)))
                      }
                      className="col-span-2 h-8 px-1.5 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                    >
                      <option value="0">0%</option>
                      <option value="5">5%</option>
                      <option value="12">12%</option>
                      <option value="18">18%</option>
                      <option value="28">28%</option>
                    </select>
                    <button
                      type="button"
                      disabled={lines.length === 1}
                      onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}
                      className="col-span-1 text-center text-rose-500 disabled:opacity-30 cursor-pointer"
                    >
                      <X className="h-4 w-4 inline" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Totals Preview */}
              <div className="bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 font-mono">
                <div className="text-[11px] text-neutral-600 dark:text-neutral-400">
                  {previewTotals.isInterState ? 'Inter-state supply (IGST)' : 'Intra-state supply (CGST + SGST)'}
                </div>
                <div className="text-right space-x-3">
                  <span>Taxable: {formatCurrency(previewTotals.taxable)}</span>
                  <span>Tax: {formatCurrency(previewTotals.totalTax)}</span>
                  <strong className="text-[#0B132B] dark:text-white">
                    Total: {formatCurrency(previewTotals.grandTotal)}
                  </strong>
                </div>
              </div>

              {canApprove && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={issueImmediately}
                    onChange={(e) => setIssueImmediately(e.target.checked)}
                  />
                  <span>
                    Issue immediately (allocates gapless <span className="font-mono">MC-{noteType}-#########</span> &amp; GL voucher now)
                  </span>
                </label>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <Button type="button" variant="outline" size="sm" onClick={() => setShowCreateModal(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" loading={saving}>
                  {issueImmediately && canApprove ? `Issue ${noteType} Now` : 'Save as Draft'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CGST Rule 53(1A) Print View Modal */}
      {printNote && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-y-auto print:static print:bg-white print:p-0">
          <div className="bg-white text-black w-full max-w-2xl rounded-lg shadow-xl p-6 space-y-4 print:shadow-none print:max-w-none">
            <div className="flex items-start justify-between border-b-2 border-[#0B132B] pb-3">
              <div>
                <div className="text-lg font-bold tracking-tight">{printNote.supplier.name}</div>
                <div className="text-xs text-neutral-600">{printNote.supplier.address}</div>
                <div className="text-xs font-mono font-semibold mt-0.5">
                  GSTIN: {printNote.supplier.gstin} · State: {printNote.supplier.stateCode} ({printNote.supplier.stateName})
                </div>
              </div>
              <div className="text-right">
                <div className="text-base font-extrabold uppercase tracking-wide">
                  {printNote.noteType === 'CM' ? 'CREDIT NOTE' : 'DEBIT NOTE'}
                </div>
                <div className="text-xs font-mono font-bold mt-1">
                  {printNote.noteNo || printNote.recordId}
                </div>
                <div className="text-[11px] font-mono text-neutral-600">
                  Date: {printNote.issueDate} · FY: {printNote.refFy}
                </div>
                {printNote.status !== 'Issued' && (
                  <div className="text-[11px] font-bold text-amber-700 mt-0.5">[{printNote.status.toUpperCase()}]</div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <div className="font-bold uppercase text-[10px] text-neutral-500">Recipient Details</div>
                <div className="font-semibold mt-0.5">{printNote.recipient.name}</div>
                <div>{printNote.recipient.address}</div>
                <div className="font-mono mt-0.5">
                  GSTIN/UIN: {printNote.recipient.gstin || 'Unregistered (B2C)'}
                </div>
                <div className="font-mono">
                  Place of Supply: {printNote.placeOfSupplyStateCode} — {printNote.placeOfSupplyStateName}
                </div>
              </div>
              <div className="text-right">
                <div className="font-bold uppercase text-[10px] text-neutral-500">Original Tax Invoice Reference</div>
                <div className="font-mono font-bold mt-0.5">{printNote.originalInvoiceNo}</div>
                <div className="font-mono">Date: {printNote.originalInvoiceDate}</div>
                {printNote.voucherNo && <div className="font-mono">GL Voucher: {printNote.voucherNo}</div>}
                {printNote.creditNoteDeadline && (
                  <div className="font-mono text-[11px] text-neutral-600">
                    Sec 34(2) Limit: {printNote.creditNoteDeadline}
                  </div>
                )}
              </div>
            </div>

            <table className="w-full text-xs border border-neutral-300 border-collapse">
              <thead>
                <tr className="bg-neutral-100 text-left">
                  <th className="border border-neutral-300 p-2">Description</th>
                  <th className="border border-neutral-300 p-2 font-mono">HSN/SAC</th>
                  <th className="border border-neutral-300 p-2 text-right font-mono">Qty</th>
                  <th className="border border-neutral-300 p-2 text-right font-mono">Taxable</th>
                  <th className="border border-neutral-300 p-2 text-right font-mono">GST %</th>
                  <th className="border border-neutral-300 p-2 text-right font-mono">Total</th>
                </tr>
              </thead>
              <tbody>
                {printNote.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="border border-neutral-300 p-2">{l.description}</td>
                    <td className="border border-neutral-300 p-2 font-mono">{l.hsnSac}</td>
                    <td className="border border-neutral-300 p-2 text-right font-mono">{l.quantity}</td>
                    <td className="border border-neutral-300 p-2 text-right font-mono">{formatCurrency(l.taxableValue)}</td>
                    <td className="border border-neutral-300 p-2 text-right font-mono">{l.gstRatePct}%</td>
                    <td className="border border-neutral-300 p-2 text-right font-mono">{formatCurrency(l.lineTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex justify-between items-start text-xs pt-1">
              <div className="max-w-sm">
                <div className="font-bold">Reason (CGST Sec 34):</div>
                <div>{TAX_NOTE_REASON_LABELS[printNote.reason]}</div>
                <div className="text-neutral-600 mt-0.5">{printNote.reasonDetails}</div>
              </div>
              <div className="font-mono text-right space-y-0.5 min-w-[200px]">
                <div>Taxable Value: {formatCurrency(printNote.taxableValue)}</div>
                {printNote.isInterState ? (
                  <div>IGST: {formatCurrency(printNote.igstTotal)}</div>
                ) : (
                  <>
                    <div>CGST: {formatCurrency(printNote.cgstTotal)}</div>
                    <div>SGST: {formatCurrency(printNote.sgstTotal)}</div>
                  </>
                )}
                <div className="border-t border-neutral-400 pt-1 text-sm font-bold">
                  Total: {formatCurrency(printNote.totalAmount)}
                </div>
              </div>
            </div>

            <div className="flex justify-between items-end pt-6 border-t border-neutral-200 text-xs">
              <div className="text-neutral-500">Computer-generated document per CGST Rule 53(1A).</div>
              <div className="text-right">
                <div className="font-semibold">For {printNote.supplier.name}</div>
                <div className="mt-6 border-t border-neutral-400 pt-1 font-medium">
                  {printNote.signatureLabel || 'Authorised Signatory'}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 print:hidden">
              <Button size="sm" variant="outline" onClick={() => setPrintNote(null)}>
                Close
              </Button>
              <Button size="sm" variant="primary" icon={<Printer className="h-3.5 w-3.5" />} onClick={() => window.print()}>
                Print Note
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
