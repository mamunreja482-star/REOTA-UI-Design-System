import React, { useCallback, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSearch, RefreshCw, ShieldCheck } from 'lucide-react';
import type { PaymentReconciliationReport } from '../../../shared/paymentReconciliation';
import { erpApi } from '../../services/erpApi';
import { formatCurrency } from '../../services/apiClient';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { Button } from '../Button';

interface AdminReconciliationPanelProps {
  onShowToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const ISSUE_LABELS: Record<string, string> = {
  MISSING_STORED_SUMMARY: 'Missing summary',
  PAID_MISMATCH: 'Paid mismatch',
  DUE_MISMATCH: 'Due mismatch',
  NET_PAYABLE_MISMATCH: 'Payable mismatch',
  STATUS_MISMATCH: 'Status mismatch',
  CANCELLED_WITH_STORED_DUE: 'Cancelled w/ due',
};

function formatSignedCurrency(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 0.005) return formatCurrency(0);
  return `${val > 0 ? '+' : '-'}${formatCurrency(Math.abs(val))}`;
}

export const AdminReconciliationPanel: React.FC<AdminReconciliationPanelProps> = ({
  onShowToast,
}) => {
  const [report, setReport] = useState<PaymentReconciliationReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const runCheck = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await erpApi.getReconciliationReport();
      setReport(res.data);
      const count = res.data.totals.mismatchedApplications;
      onShowToast?.(
        count === 0 ? 'success' : 'info',
        'Read-Only Reconciliation Complete',
        count === 0
          ? `All ${res.data.totals.scannedApplications} applications match receipts.`
          : `Found ${count} mismatched application(s). No data was modified.`
      );
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err, 'Failed to load reconciliation report.');
      setErrorMsg(msg);
      onShowToast?.('error', 'Reconciliation Report Blocked', msg);
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  return (
    <section
      className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4"
      aria-label="Admin Payment Reconciliation Report (Read-Only)"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#0B132B] dark:text-white flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            Admin Payment Reconciliation Report (Read-Only)
          </h3>
          <p className="text-xs text-neutral-500 mt-0.5">
            Dry-run audit comparing stored paid/due totals against confirmed receipts, refunds, and corrections. Writes nothing.
          </p>
        </div>

        <Button
          size="sm"
          variant="outline"
          loading={loading}
          onClick={() => void runCheck()}
          icon={report ? <RefreshCw className="h-3.5 w-3.5" /> : <FileSearch className="h-3.5 w-3.5" />}
        >
          {report ? 'Re-run Dry Check' : 'Run Reconciliation Check'}
        </Button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded border border-rose-300 bg-rose-50 dark:border-rose-700/60 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-800 dark:text-rose-200"
        >
          {errorMsg}
        </div>
      )}

      {report && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="rounded border border-slate-200 dark:border-slate-800 p-3">
              <div className="text-neutral-500">Scanned / Matched</div>
              <div className="mt-1 text-base font-bold font-mono tabular-nums">
                {report.totals.scannedApplications} / {report.totals.matchedApplications}
              </div>
            </div>
            <div className="rounded border border-slate-200 dark:border-slate-800 p-3">
              <div className="text-neutral-500">Mismatched Apps</div>
              <div
                className={`mt-1 text-base font-bold font-mono tabular-nums ${
                  report.totals.mismatchedApplications > 0
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {report.totals.mismatchedApplications}
              </div>
            </div>
            <div className="rounded border border-slate-200 dark:border-slate-800 p-3">
              <div className="text-neutral-500">Total Paid Diff (Calc − Stored)</div>
              <div className="mt-1 text-base font-bold font-mono tabular-nums">
                {formatSignedCurrency(report.totals.totalPaidDiff)}
              </div>
            </div>
            <div className="rounded border border-slate-200 dark:border-slate-800 p-3">
              <div className="text-neutral-500">Total Due Diff (Calc − Stored)</div>
              <div className="mt-1 text-base font-bold font-mono tabular-nums">
                {formatSignedCurrency(report.totals.totalDueDiff)}
              </div>
            </div>
          </div>

          <div className="text-[11px] text-neutral-500 flex flex-wrap gap-x-4 gap-y-1">
            <span>
              Unified DUE: <strong className="font-mono">{formatCurrency(report.kpiSummary.totalDue)}</strong>{' '}
              (Apps {formatCurrency(report.kpiSummary.dueBreakdown.applicationDue)} · Standalone PVC{' '}
              {formatCurrency(report.kpiSummary.dueBreakdown.standalonePvcDue)}
              {report.kpiSummary.dueBreakdown.excludedLinkedPvcCount > 0
                ? ` · ${report.kpiSummary.dueBreakdown.excludedLinkedPvcCount} linked PVC excluded`
                : ''}
              )
            </span>
            <span>
              Separate Advance Credit:{' '}
              <strong className="font-mono">{formatCurrency(report.totals.totalAdvanceCredit)}</strong>
            </span>
            <span>
              Orphan Receipts:{' '}
              <strong className="font-mono">
                {report.totals.orphanReceiptsCount} ({formatCurrency(report.totals.orphanReceiptsAmount)})
              </strong>
            </span>
            <span>
              Date (IST): <strong className="font-mono">{report.asOfDateKolkata}</strong>
            </span>
          </div>

          {report.mismatches.length === 0 ? (
            <div className="rounded border border-emerald-200 bg-emerald-50 dark:border-emerald-800/60 dark:bg-emerald-950/20 px-3 py-2.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              No discrepancies found. All scanned applications match confirmed receipts.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-900/60 text-[11px] uppercase text-neutral-500">
                  <tr>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">Application</th>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">Issues</th>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-right">Stored Paid</th>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-right">Calc Paid</th>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-right">Paid Diff</th>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-right">Stored Due</th>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-right">Calc Due</th>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-right">Due Diff</th>
                    <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">Status (Stored → Calc)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.mismatches.map((row) => (
                    <tr key={row.applicationNo} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                      <td className="px-3 py-2 align-top">
                        <div className="font-mono font-semibold text-[#0B132B] dark:text-slate-100">
                          {row.applicationNo}
                        </div>
                        <div className="text-[11px] text-neutral-500">
                          {row.customerName || row.customerId || '—'} · {row.receiptCount} receipt(s)
                        </div>
                      </td>
                      <td className="px-3 py-2 align-top">
                        <div className="flex flex-wrap gap-1">
                          {row.issues.map((code) => (
                            <span
                              key={code}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-medium"
                            >
                              <AlertTriangle className="h-2.5 w-2.5" />
                              {ISSUE_LABELS[code] || code}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums align-top">
                        {row.storedPaidAmount === null ? '—' : formatCurrency(row.storedPaidAmount)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums align-top">
                        {formatCurrency(
                          row.paidComparisonBasis === 'netCollected'
                            ? row.calculatedNetCollected
                            : row.calculatedPaidAmount
                        )}
                        {row.paidComparisonBasis === 'netCollected' &&
                          Math.abs(row.calculatedNetCollected - row.calculatedPaidAmount) >= 0.005 && (
                            <span className="ml-1 text-[10px] text-neutral-500">(net)</span>
                          )}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono tabular-nums font-semibold align-top ${
                          Math.abs(row.paidDiff) >= 0.01 ? 'text-amber-700 dark:text-amber-400' : 'text-neutral-500'
                        }`}
                      >
                        {formatSignedCurrency(row.paidDiff)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums align-top">
                        {row.storedDueAmount === null ? '—' : formatCurrency(row.storedDueAmount)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums align-top">
                        {formatCurrency(row.calculatedDueAmount)}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono tabular-nums font-semibold align-top ${
                          Math.abs(row.dueDiff) >= 0.01 ? 'text-amber-700 dark:text-amber-400' : 'text-neutral-500'
                        }`}
                      >
                        {formatSignedCurrency(row.dueDiff)}
                      </td>
                      <td className="px-3 py-2 align-top text-[11px]">
                        <span>{row.storedPaymentStatus || '—'}</span>
                        <span className="mx-1 text-neutral-400">→</span>
                        <span className="font-semibold">{row.calculatedPaymentStatus}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {report.orphanReceipts.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-amber-800 dark:text-amber-300">
                Orphan / Unlinked Receipts ({report.orphanReceipts.length})
              </h4>
              <div className="overflow-x-auto border border-amber-200 dark:border-amber-800/60 rounded">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-amber-50 dark:bg-amber-950/30 text-[11px] uppercase text-amber-800 dark:text-amber-300">
                    <tr>
                      <th className="px-3 py-2">Receipt</th>
                      <th className="px-3 py-2">Application Ref</th>
                      <th className="px-3 py-2">Customer</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                      <th className="px-3 py-2">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-100 dark:divide-amber-900/40">
                    {report.orphanReceipts.map((r) => (
                      <tr key={r.transactionId || r.receiptNo}>
                        <td className="px-3 py-1.5 font-mono">{r.receiptNo || r.transactionId}</td>
                        <td className="px-3 py-1.5 font-mono">{r.applicationNo || '—'}</td>
                        <td className="px-3 py-1.5">{r.customerName || r.customerId || '—'}</td>
                        <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                          {formatCurrency(r.amount)}
                        </td>
                        <td className="px-3 py-1.5 text-[11px]">{r.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
