import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  MessageCircle,
  MessageSquare,
  RefreshCw,
} from 'lucide-react';
import { Modal } from '../Modal';
import { Button } from '../Button';
import {
  appointmentApi,
  BulkReschedulePreviewResponse,
  BulkRescheduleResultResponse,
} from '../../services/appointmentApi';
import { DEFAULT_BULK_RESCHEDULE_REASON } from '../../../shared/appointmentHelpers';
import { formatAppointmentDateDDMMYYYY } from '../../services/formatters';

export interface BulkRescheduleModalProps {
  open: boolean;
  onClose: () => void;
  defaultSourceDate: string;
  canForceOverride?: boolean;
  onCompleted?: (result: BulkRescheduleResultResponse) => void;
}

function addDaysIso(iso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const BulkRescheduleModal: React.FC<BulkRescheduleModalProps> = ({
  open,
  onClose,
  defaultSourceDate,
  canForceOverride = false,
  onCompleted,
}) => {
  const [sourceDate, setSourceDate] = useState(defaultSourceDate);
  const [targetDate, setTargetDate] = useState(() => addDaysIso(defaultSourceDate, 1));
  const [reason, setReason] = useState(DEFAULT_BULK_RESCHEDULE_REASON);
  const [forceOverride, setForceOverride] = useState(false);

  const [preview, setPreview] = useState<BulkReschedulePreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkRescheduleResultResponse | null>(null);

  const [copiedSummary, setCopiedSummary] = useState(false);
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSourceDate(defaultSourceDate);
      setTargetDate(addDaysIso(defaultSourceDate, 1));
      setReason(DEFAULT_BULK_RESCHEDULE_REASON);
      setForceOverride(false);
      setPreview(null);
      setPreviewError(null);
      setSubmitError(null);
      setResult(null);
      setCopiedSummary(false);
      setCopiedItemId(null);
    }
  }, [open, defaultSourceDate]);

  const loadPreview = useCallback(async (src: string, dst: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(src) || !/^\d{4}-\d{2}-\d{2}$/.test(dst)) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    if (src === dst) {
      setPreview(null);
      setPreviewError('Source Date and Target Date must be different.');
      return;
    }
    setLoadingPreview(true);
    setPreviewError(null);
    try {
      const res = await appointmentApi.previewBulkReschedule({
        sourceDate: src,
        targetDate: dst,
      });
      setPreview(res.data);
    } catch (err) {
      setPreview(null);
      setPreviewError(
        err instanceof Error ? err.message : 'Unable to load bulk reschedule preview.'
      );
    } finally {
      setLoadingPreview(false);
    }
  }, []);

  useEffect(() => {
    if (open && !result && sourceDate && targetDate) {
      void loadPreview(sourceDate, targetDate);
    }
  }, [open, result, sourceDate, targetDate, loadPreview]);

  const canConfirm = Boolean(
    preview &&
      preview.totalCount > 0 &&
      sourceDate !== targetDate &&
      (!preview.hasConflicts || (forceOverride && canForceOverride)) &&
      !loadingPreview &&
      !submitting
  );

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canConfirm) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await appointmentApi.executeBulkReschedule({
        sourceDate,
        targetDate,
        reason: reason.trim() || DEFAULT_BULK_RESCHEDULE_REASON,
        forceOverride: canForceOverride ? forceOverride : false,
      });
      setResult(res.data);
      onCompleted?.(res.data);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Bulk reschedule failed. No bookings were moved.'
      );
      void loadPreview(sourceDate, targetDate);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyText = async (text: string, id?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (id) {
        setCopiedItemId(id);
        setTimeout(() => setCopiedItemId((curr) => (curr === id ? null : curr)), 1800);
      } else {
        setCopiedSummary(true);
        setTimeout(() => setCopiedSummary(false), 1800);
      }
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={result ? 'Bulk Reschedule Complete — Customer Notices' : 'Reschedule Entire Day'}
      size="lg"
    >
      {result ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:bg-emerald-950/30 dark:border-emerald-800 p-3 flex items-start gap-2.5 text-xs text-emerald-900 dark:text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
            <div className="space-y-0.5">
              <div className="font-bold">
                Moved {result.movedCount} booking{result.movedCount === 1 ? '' : 's'} from{' '}
                {result.sourceDateDisplay} to {result.targetDateDisplay}
              </div>
              <div>
                Reason: {result.reason}
                {result.forceOverride ? ' · Force Override applied' : ''}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
              Ready-to-Send WhatsApp / SMS Summary ({result.notifications.length})
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => handleCopyText(result.summaryText)}
              icon={
                copiedSummary ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )
              }
            >
              {copiedSummary ? 'Copied Summary' : 'Copy All Summary'}
            </Button>
          </div>

          <div className="max-h-72 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-lg divide-y divide-slate-200 dark:divide-slate-800">
            {result.notifications.map((n) => (
              <div
                key={n.appointmentId}
                className="p-3 bg-white dark:bg-[#0B132B]/70 space-y-1.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-[#0B132B] dark:text-white">
                      {n.customerName}
                    </span>{' '}
                    <span className="font-mono text-neutral-600 dark:text-neutral-400">
                      ({n.mobile}) · {n.appointmentId} · Token {n.tokenNumber}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyText(n.messageText, n.appointmentId)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-medium hover:bg-slate-100 cursor-pointer"
                    >
                      {copiedItemId === n.appointmentId ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedItemId === n.appointmentId ? 'Copied' : 'Copy'}
                    </button>
                    {n.whatsappUrl && (
                      <a
                        href={n.whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-300 bg-emerald-50 text-emerald-800 text-[11px] font-semibold hover:bg-emerald-100"
                      >
                        <MessageCircle className="h-3 w-3" />
                        WhatsApp
                      </a>
                    )}
                    {n.smsUrl && (
                      <a
                        href={n.smsUrl}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-300 bg-sky-50 text-sky-800 text-[11px] font-semibold hover:bg-sky-100"
                      >
                        <MessageSquare className="h-3 w-3" />
                        SMS
                      </a>
                    )}
                  </div>
                </div>
                <div className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-relaxed">
                  {n.messageText}
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end pt-1">
            <Button type="button" variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleConfirm} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold mb-1 text-neutral-800 dark:text-neutral-200">
                Source Date (Move From)
              </label>
              <input
                type="date"
                required
                value={sourceDate}
                onChange={(e) => setSourceDate(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1 text-neutral-800 dark:text-neutral-200">
                Target Date (Move To)
              </label>
              <input
                type="date"
                required
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-[#070D1F]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1 text-neutral-800 dark:text-neutral-200">
              Reason (Logged in Audit &amp; Customer Notice)
            </label>
            <input
              type="text"
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={DEFAULT_BULK_RESCHEDULE_REASON}
              className="w-full h-9 px-3 text-xs border border-slate-300 dark:border-slate-700 rounded-md bg-white dark:bg-[#070D1F]"
            />
          </div>

          {canForceOverride && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/20 p-3">
              <div>
                <div className="text-xs font-semibold text-amber-950 dark:text-amber-200">
                  Force move even if target service daily limit is reached
                </div>
                <div className="text-[11px] text-amber-800 dark:text-amber-300">
                  Bypasses daily service caps on the target date for emergency closures.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={forceOverride}
                aria-label="Force move even if target service daily limit is reached"
                onClick={() => setForceOverride((prev) => !prev)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#0D2A6C] ${
                  forceOverride ? 'bg-amber-600' : 'bg-neutral-300 dark:bg-neutral-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    forceOverride ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          )}

          {/* Live Preview */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[#070D1F]/70 p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#0B132B] dark:text-white">
                <CalendarClock className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
                <span>
                  Preview: {formatAppointmentDateDDMMYYYY(sourceDate)}
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-neutral-400" />
                <span>{formatAppointmentDateDDMMYYYY(targetDate)}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadPreview(sourceDate, targetDate)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${loadingPreview ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {previewError && (
              <div className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800">
                {previewError}
              </div>
            )}

            {loadingPreview && !preview && (
              <div className="text-xs text-neutral-500">Calculating bookings &amp; daily limits...</div>
            )}

            {preview && (
              <div className="space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    Total active bookings to move:{' '}
                    <strong className="font-mono text-[#0B132B] dark:text-white tabular-nums">
                      {preview.totalCount}
                    </strong>
                    {preview.skippedInactiveCount > 0 && (
                      <span className="ml-2 text-[11px] text-neutral-500">
                        ({preview.skippedInactiveCount} cancelled/completed skipped)
                      </span>
                    )}
                  </div>
                </div>

                {preview.targetIsClosed && (
                  <div className="rounded border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900 flex items-start gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600" />
                    <span>
                      Note: Target date {formatAppointmentDateDDMMYYYY(targetDate)} is marked closed/non-working (
                      {preview.targetClosedReason || 'Closed'}). Verify before moving bookings.
                    </span>
                  </div>
                )}

                {preview.hasConflicts && (
                  <div
                    role="alert"
                    className="rounded border border-red-300 bg-red-50 p-2.5 text-[11px] text-red-900 flex items-start gap-2"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
                    <div className="space-y-0.5">
                      <div className="font-bold">
                        Daily Booking Limit Conflict on {formatAppointmentDateDDMMYYYY(targetDate)}
                      </div>
                      <div>
                        {preview.conflicts.map((c) => (
                          <div key={c.serviceId} className="font-mono">
                            {c.serviceName} ({c.serviceId}): {c.targetProjectedCount}/
                            {c.dailyBookingLimit} (exceeds by {c.exceedBy})
                          </div>
                        ))}
                      </div>
                      <div className="text-red-800">
                        {forceOverride && canForceOverride
                          ? 'Force Override is ON — these bookings will still be moved.'
                          : 'Choose another date or turn on Force Override above to proceed.'}
                      </div>
                    </div>
                  </div>
                )}

                {preview.serviceBreakdown.length === 0 ? (
                  <div className="text-neutral-500 py-1">
                    No active bookings found on {formatAppointmentDateDDMMYYYY(sourceDate)}.
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-[#0B132B]">
                    <table className="w-full text-[11px] text-left">
                      <thead className="bg-slate-100 dark:bg-slate-800/70 text-neutral-600 dark:text-neutral-300 uppercase tracking-wide text-[10px]">
                        <tr>
                          <th className="py-1.5 px-2.5">Service</th>
                          <th className="py-1.5 px-2 text-right">Moving</th>
                          <th className="py-1.5 px-2 text-right">Target Now</th>
                          <th className="py-1.5 px-2 text-right">Projected</th>
                          <th className="py-1.5 px-2.5 text-right">Limit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono tabular-nums">
                        {preview.serviceBreakdown.map((item) => (
                          <tr
                            key={item.serviceId}
                            className={
                              item.wouldExceedLimit ? 'bg-red-50/70 dark:bg-red-950/20' : ''
                            }
                          >
                            <td className="py-1.5 px-2.5 font-sans">
                              <div className="font-medium text-neutral-900 dark:text-neutral-100">
                                {item.serviceName}
                              </div>
                              <div className="text-[10px] font-mono text-neutral-500">
                                {item.serviceId}
                              </div>
                            </td>
                            <td className="py-1.5 px-2 text-right font-semibold">
                              +{item.moveCount}
                            </td>
                            <td className="py-1.5 px-2 text-right">{item.targetExistingCount}</td>
                            <td
                              className={`py-1.5 px-2 text-right font-semibold ${
                                item.wouldExceedLimit ? 'text-red-700 dark:text-red-400' : ''
                              }`}
                            >
                              {item.targetProjectedCount}
                            </td>
                            <td className="py-1.5 px-2.5 text-right">
                              {item.dailyBookingLimit !== null ? (
                                <span
                                  className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                    item.wouldExceedLimit
                                      ? 'bg-red-100 text-red-800'
                                      : 'bg-amber-100 text-amber-900'
                                  }`}
                                >
                                  {item.dailyBookingLimit}/day
                                </span>
                              ) : (
                                <span className="text-neutral-500">Unlimited</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>

          {submitError && (
            <div
              role="alert"
              className="rounded border border-red-300 bg-red-50 p-2.5 text-xs text-red-800"
            >
              {submitError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              disabled={!canConfirm}
            >
              Confirm Bulk Reschedule
              {preview && preview.totalCount > 0 ? ` (${preview.totalCount})` : ''}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
};
