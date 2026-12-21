import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Download,
  FileText,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import {
  appointmentApi,
  AppointmentSlipLookupMatch,
} from '../services/appointmentApi';
import {
  formatAppointmentDateDDMMYYYY,
  formatINR,
  formatTimeIST,
} from '../services/formatters';
import { Button } from './Button';
import { AppointmentConfirmationSlipCard } from './AppointmentConfirmationSlipCard';
import { useLanguage } from '../i18n/translations';

export interface AppointmentSlipViewerProps {
  mode: 'public' | 'staff';
  expectedAppUrl?: string;
  initialQuery?: string;
  initialAppointmentId?: string;
  initialTrackingToken?: string;
  initialMobile?: string;
  onScanQrClick?: () => void;
  className?: string;
}

type StaffSearchField = 'auto' | 'appointmentId' | 'trackingToken' | 'mobile';

function sanitizeMobile10(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits.slice(0, 10);
}

export const AppointmentSlipViewer: React.FC<AppointmentSlipViewerProps> = ({
  mode,
  expectedAppUrl,
  initialQuery = '',
  initialAppointmentId = '',
  initialTrackingToken = '',
  initialMobile = '',
  onScanQrClick,
  className = '',
}) => {
  const { t } = useLanguage();
  const ts = t.trackSlip;
  const [staffField, setStaffField] = useState<StaffSearchField>('auto');
  const [staffQuery, setStaffQuery] = useState(initialQuery);
  const [appointmentId, setAppointmentId] = useState(initialAppointmentId.toUpperCase());
  const [trackingToken, setTrackingToken] = useState(initialTrackingToken);
  const [mobile, setMobile] = useState(sanitizeMobile10(initialMobile));

  const [captchaId, setCaptchaId] = useState<string | null>(null);
  const [captchaSvg, setCaptchaSvg] = useState<string | null>(null);
  const [captchaHint, setCaptchaHint] = useState('');
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaError, setCaptchaError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<string | null>(null);
  const [results, setResults] = useState<AppointmentSlipLookupMatch[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [lastPublicLookupParams, setLastPublicLookupParams] = useState<{
    appointmentId?: string;
    trackingToken?: string;
    mobile?: string;
    slipPrintToken?: string;
  } | null>(null);

  const activeMatch = results[selectedIndex] || null;

  const loadCaptcha = useCallback(async () => {
    if (mode !== 'public') return;
    setCaptchaLoading(true);
    setCaptchaError(null);
    setCaptchaAnswer('');
    try {
      const challenge = await appointmentApi.getPublicCaptcha();
      setCaptchaId(challenge.challengeId);
      setCaptchaSvg(challenge.svg);
      setCaptchaHint(challenge.questionHint || '');
    } catch {
      setCaptchaId(null);
      setCaptchaSvg(null);
      setCaptchaError(
        ts?.captchaLoadError || 'Could not load security code. Please retry.'
      );
    } finally {
      setCaptchaLoading(false);
    }
  }, [mode, ts?.captchaLoadError]);

  useEffect(() => {
    if (mode === 'public' && !captchaId && !captchaLoading && !captchaError) {
      void loadCaptcha();
    }
  }, [mode, captchaId, captchaLoading, captchaError, loadCaptcha]);

  const handleReset = useCallback(() => {
    setError(null);
    setErrorField(null);
    setResults([]);
    setSelectedIndex(0);
    setLastPublicLookupParams(null);
    setStaffQuery('');
    setAppointmentId('');
    setTrackingToken('');
    setMobile('');
    setCaptchaAnswer('');
    if (mode === 'public') void loadCaptcha();
  }, [mode, loadCaptcha]);

  const handleSearch = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setError(null);
      setResults([]);
      setSelectedIndex(0);

      if (mode === 'staff') {
        const cleanQuery = staffQuery.trim();
        if (!cleanQuery) {
          setError('Enter an Appointment ID, Tracking Token, or 10-digit Mobile Number.');
          return;
        }
        setLoading(true);
        try {
          const res = await appointmentApi.lookupStaffSlip(
            staffField === 'appointmentId'
              ? { appointmentId: cleanQuery.toUpperCase() }
              : staffField === 'trackingToken'
                ? { trackingToken: cleanQuery }
                : staffField === 'mobile'
                  ? { mobile: sanitizeMobile10(cleanQuery) }
                  : { q: cleanQuery }
          );
          const payload = res.data;
          const list =
            Array.isArray(payload?.results) && payload.results.length > 0
              ? payload.results
              : [payload];
          setResults(list);
          setSelectedIndex(0);
        } catch (err) {
          setError(
            err instanceof Error ? err.message : 'No matching appointment slip found.'
          );
        } finally {
          setLoading(false);
        }
        return;
      }

      // Public mode: ALWAYS require Reference/ID (or Tracking Token) + registered 10-digit Mobile + CAPTCHA
      const cleanAppId = appointmentId.trim().toUpperCase();
      const cleanToken = trackingToken.trim();
      const cleanMobile = sanitizeMobile10(mobile);
      const cleanCaptcha = captchaAnswer.trim();

      if (!cleanAppId && !cleanToken) {
        setErrorField('appointmentId');
        setError(
          ts?.errRefAndMobileRequired ||
            'Enter both your Reference / Appointment ID (or Tracking Token) and registered 10-digit mobile number.'
        );
        return;
      }
      if (!/^[6-9]\d{9}$/.test(cleanMobile)) {
        setErrorField('mobile');
        setError(
          cleanMobile
            ? ts?.errInvalidMobile || 'Enter a valid 10-digit Indian mobile number starting with 6-9.'
            : ts?.errRefAndMobileRequired ||
                'Enter both your Reference / Appointment ID and registered 10-digit mobile number.'
        );
        return;
      }
      if (!captchaId || !cleanCaptcha) {
        setErrorField('captchaAnswer');
        setError(ts?.errCaptchaRequired || 'Enter the security code shown above to continue.');
        return;
      }

      const params = {
        appointmentId: cleanAppId || undefined,
        trackingToken: cleanToken || undefined,
        mobile: cleanMobile,
        captchaId,
        captchaAnswer: cleanCaptcha,
      };

      setErrorField(null);
      setLoading(true);
      try {
        const res = await appointmentApi.lookupPublicSlip(params);
        const list = Array.isArray(res.results) && res.results.length > 0 ? res.results : [res];
        setResults(list);
        setSelectedIndex(0);
        const resolvedPrintToken =
          (res as { slipPrintToken?: string }).slipPrintToken || list[0]?.slipPrintToken;
        setLastPublicLookupParams({
          appointmentId: cleanAppId || list[0]?.slip?.appointmentId,
          trackingToken: cleanToken || undefined,
          mobile: cleanMobile,
          slipPrintToken: resolvedPrintToken,
        });
        setCaptchaAnswer('');
        setCaptchaId(null);
      } catch (err) {
        setLastPublicLookupParams(null);
        const struct = err as { code?: string; field?: string | null; status?: number; message?: string };
        setErrorField(struct?.field ?? null);
        if (struct?.code === 'SLIP_NOT_FOUND' || struct?.status === 404) {
          setError(
            ts?.errNotFound ||
              'No matching appointment slip found. Please check your reference number and registered mobile number.'
          );
        } else if (struct?.status === 429 || String(struct?.code || '').startsWith('RATE_LIMITED')) {
          setError(ts?.errRateLimited || 'Too many lookup attempts. Please wait a few minutes and retry.');
        } else {
          setError(struct?.message || ts?.errGeneric || 'No matching appointment slip found.');
        }
        void loadCaptcha();
      } finally {
        setLoading(false);
      }
    },
    [mode, staffField, staffQuery, appointmentId, trackingToken, mobile, captchaId, captchaAnswer, ts, loadCaptcha]
  );

  const handlePrint = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.print();
    }
  }, []);

  const handleDownloadPdf = useCallback(async () => {
    if (!activeMatch) return;
    setError(null);
    setDownloadingPdf(true);
    try {
      if (mode === 'staff') {
        await appointmentApi.downloadAdminSlipPdf(activeMatch.slip.appointmentId);
      } else if (lastPublicLookupParams) {
        await appointmentApi.downloadPublicSlipLookupPdf({
          appointmentId:
            lastPublicLookupParams.appointmentId || activeMatch.slip.appointmentId,
          trackingToken: lastPublicLookupParams.trackingToken,
          mobile: lastPublicLookupParams.mobile,
          slipPrintToken: lastPublicLookupParams.slipPrintToken,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : ts?.errGeneric || 'Unable to download PDF slip.');
    } finally {
      setDownloadingPdf(false);
    }
  }, [activeMatch, mode, lastPublicLookupParams, ts?.errGeneric]);

  const paymentBadgeLabel =
    activeMatch?.ledger?.paymentStatus ||
    activeMatch?.payment?.status ||
    activeMatch?.slip?.paymentStatus ||
    'Pay at Counter';

  const summaryCid =
    mode === 'staff'
      ? activeMatch?.slip?.existingCustomerId || activeMatch?.customer?.customerId || 'Walk-in / Unlinked'
      : 'Protected';

  const summaryTokenDisplay =
    activeMatch?.slip?.tokenNumber || activeMatch?.appointment?.tokenNumber || '—';

  const summarySlotDisplay = activeMatch
    ? `${formatAppointmentDateDDMMYYYY(activeMatch.slip.appointmentDate)} · ${formatTimeIST(activeMatch.slip.slotStartTime)}`
    : '—';

  return (
    <div className={`space-y-4 ${className}`}>
      {/* Search Bar & Mode Controls (hidden on print) */}
      <div className="no-print print:hidden bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
            <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
              {mode === 'staff'
                ? 'Appointment Slip Lookup (Staff Desk)'
                : 'Find, Print & Download Appointment Slip'}
            </h3>
          </div>
          {mode === 'public' && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
              <ShieldCheck className="h-3.5 w-3.5" />
              {ts?.maskedBadge || 'Privacy-Protected Lookup'}
            </span>
          )}
        </div>

        <form onSubmit={handleSearch} className="space-y-3">
          {mode === 'staff' ? (
            <div className="grid grid-cols-1 sm:grid-cols-[170px_1fr_auto] gap-2">
              <select
                aria-label="Search field"
                value={staffField}
                onChange={(e) => setStaffField(e.target.value as StaffSearchField)}
                className="h-10 px-3 text-xs font-medium bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
              >
                <option value="auto">Auto-Detect</option>
                <option value="appointmentId">Appointment ID</option>
                <option value="trackingToken">Tracking Token</option>
                <option value="mobile">Mobile Number</option>
              </select>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={staffQuery}
                onChange={(e) => setStaffQuery(e.target.value)}
                placeholder="Enter Appointment ID, Tracking Token, or 10-digit Mobile..."
                className="h-10 px-3 text-sm font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
              />
              <div className="flex items-center gap-2">
                <Button
                  type="submit"
                  variant="primary"
                  loading={loading}
                  icon={<Search className="h-3.5 w-3.5" />}
                >
                  Search
                </Button>
                {results.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleReset}
                    icon={<RotateCcw className="h-3.5 w-3.5" />}
                  >
                    Clear
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-800 mb-1">
                    {ts?.referenceLabel || 'Appointment ID / Reference Number'}{' '}
                    <span className="text-[#E61C24]">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    value={appointmentId}
                    onChange={(e) => {
                      setAppointmentId(e.target.value.toUpperCase());
                      if (errorField === 'appointmentId') setErrorField(null);
                    }}
                    placeholder={ts?.referencePlaceholder || 'e.g. MAP-2026-27-000001'}
                    className={`w-full h-10 px-3 text-sm font-mono bg-white border rounded-lg focus:outline-none focus:border-[#0D2A6C] ${
                      errorField === 'appointmentId' ? 'border-[#E61C24]' : 'border-slate-300'
                    }`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-800 mb-1">
                    {ts?.mobileLabel || 'Registered Mobile Number'}{' '}
                    <span className="text-[#E61C24]">*</span>
                  </label>
                  <input
                    type="tel"
                    required
                    inputMode="numeric"
                    autoComplete="off"
                    value={mobile}
                    onChange={(e) => {
                      setMobile(sanitizeMobile10(e.target.value));
                      if (errorField === 'mobile') setErrorField(null);
                    }}
                    placeholder={ts?.mobilePlaceholder || '10-digit mobile number'}
                    className={`w-full h-10 px-3 text-sm font-mono bg-white border rounded-lg focus:outline-none focus:border-[#0D2A6C] ${
                      errorField === 'mobile' ? 'border-[#E61C24]' : 'border-slate-300'
                    }`}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  {ts?.trackingTokenLabel || 'Tracking Token (Optional)'}
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={trackingToken}
                  onChange={(e) => setTrackingToken(e.target.value.trim())}
                  placeholder={
                    ts?.trackingTokenPlaceholder || 'Optional token from your slip or QR'
                  }
                  className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                />
              </div>

              <div className="space-y-2 p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-800">
                    {ts?.captchaLabel || 'Security Code (CAPTCHA)'}{' '}
                    <span className="text-[#E61C24]">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void loadCaptcha()}
                    disabled={captchaLoading}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0D2A6C] hover:underline disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${captchaLoading ? 'animate-spin' : ''}`} />
                    {ts?.captchaRefresh || 'New code'}
                  </button>
                </div>
                {captchaLoading ? (
                  <div className="h-12 rounded-md border border-slate-200 bg-white flex items-center justify-center text-xs text-slate-500">
                    {ts?.captchaLoading || 'Loading security code...'}
                  </div>
                ) : captchaError ? (
                  <div className="p-2 rounded-md border border-[#E61C24]/25 bg-[#E61C24]/5 text-xs text-[#E61C24] flex items-center justify-between gap-2">
                    <span>{captchaError}</span>
                    <button
                      type="button"
                      onClick={() => void loadCaptcha()}
                      className="font-semibold underline shrink-0"
                    >
                      {ts?.retryBtn || 'Retry'}
                    </button>
                  </div>
                ) : captchaSvg ? (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <img
                      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(captchaSvg)}`}
                      alt={captchaHint || 'CAPTCHA challenge'}
                      className="h-12 w-[170px] rounded border border-slate-300 bg-white shrink-0 object-contain"
                    />
                    <input
                      type="text"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={captchaAnswer}
                      onChange={(e) => {
                        setCaptchaAnswer(e.target.value.toUpperCase());
                        if (errorField === 'captchaAnswer') setErrorField(null);
                      }}
                      placeholder={ts?.captchaPlaceholder || 'Enter code shown'}
                      className={`flex-1 h-10 px-3 text-sm font-mono uppercase bg-white border rounded-lg focus:outline-none focus:border-[#0D2A6C] ${
                        errorField === 'captchaAnswer' ? 'border-[#E61C24]' : 'border-slate-300'
                      }`}
                    />
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  variant="primary"
                  loading={loading}
                  icon={<Search className="h-3.5 w-3.5" />}
                >
                  {loading
                    ? ts?.lookingUp || 'Checking booking...'
                    : ts?.findSlipBtn || 'Find Slip'}
                </Button>
                {onScanQrClick && (
                  <Button type="button" variant="outline" onClick={onScanQrClick}>
                    {ts?.scanQr || 'Scan QR'}
                  </Button>
                )}
                {results.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleReset}
                    icon={<RotateCcw className="h-3.5 w-3.5" />}
                  >
                    {ts?.clearBtn || 'Clear'}
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                {ts?.privacyNote ||
                  'For privacy protection, sensitive details such as full mobile number, customer ID, and internal remarks are masked on public lookups.'}
              </p>
            </div>
          )}
        </form>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-lg bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24] flex flex-col gap-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            {mode === 'public' && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setError(null);
                    setErrorField(null);
                    void loadCaptcha();
                  }}
                  icon={<RefreshCw className="h-3.5 w-3.5" />}
                >
                  {ts?.retryBtn || 'Retry'}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Multiple Match Selector (Staff Mobile Lookup) */}
      {results.length > 1 && (
        <div className="no-print print:hidden bg-slate-50 dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-2">
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            {results.length} matching appointments found — select one to inspect:
          </div>
          <div className="flex flex-wrap gap-2">
            {results.map((item, idx) => (
              <button
                key={item.slip.appointmentId}
                type="button"
                onClick={() => setSelectedIndex(idx)}
                className={`px-3 py-1.5 rounded-md border text-[11px] font-mono transition-colors ${
                  idx === selectedIndex
                    ? 'bg-[#0D2A6C] text-white border-[#0D2A6C]'
                    : 'bg-white dark:bg-[#0B132B] text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:border-[#0D2A6C]'
                }`}
              >
                {item.slip.appointmentId} · {item.slip.tokenNumber} ·{' '}
                {formatAppointmentDateDDMMYYYY(item.slip.appointmentDate)}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Printable Slip Area */}
      {activeMatch && (
        <div className="mun-slip-viewer-print space-y-3">
          {/* Action Bar (hidden when printing) */}
          <div className="no-print print:hidden flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded-lg px-3.5 py-2.5">
            <div className="text-xs font-mono font-semibold text-slate-700 dark:text-slate-200">
              {activeMatch.slip.appointmentId} ·{' '}
              {ts?.statusLabels?.[activeMatch.slip.status.toUpperCase()] ||
                activeMatch.slip.status}
              {activeMatch.masked
                ? ` · ${ts?.maskedBadge || 'Masked Public Copy'}`
                : ` · ${ts?.staffBadge || 'Full Staff Copy'}`}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handlePrint}
                icon={<Printer className="h-3.5 w-3.5" />}
              >
                {ts?.printSlipBtn || 'Print Slip'}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={downloadingPdf}
                onClick={() => void handleDownloadPdf()}
                icon={<Download className="h-3.5 w-3.5" />}
              >
                {ts?.downloadPdfBtn || 'Download PDF'}
              </Button>
            </div>
          </div>

          {/* Concise Slip Key-Field Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 bg-white text-neutral-950 border border-slate-300 print:border-neutral-950 rounded-lg p-3 text-xs break-inside-avoid">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                CID
              </div>
              <div className="font-mono font-bold text-neutral-950 mt-0.5 truncate">
                {summaryCid}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Appointment ID
              </div>
              <div className="font-mono font-bold text-neutral-950 mt-0.5 truncate">
                {activeMatch.slip.appointmentId}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Token
              </div>
              <div className="font-mono font-bold text-[#0A2E8A] mt-0.5">
                {summaryTokenDisplay}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Service
              </div>
              <div className="font-semibold text-neutral-950 mt-0.5 truncate">
                {activeMatch.slip.serviceName}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Date / Slot
              </div>
              <div className="font-mono font-semibold text-neutral-950 mt-0.5 tabular-nums">
                {summarySlotDisplay}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                Payment / Status
              </div>
              <div className="font-mono font-bold text-neutral-950 mt-0.5">
                {paymentBadgeLabel} · {activeMatch.slip.status}
              </div>
            </div>
          </div>

          {/* Full Official Confirmation Slip Card */}
          <AppointmentConfirmationSlipCard
            slip={activeMatch.slip}
            expectedAppUrl={expectedAppUrl}
            showLegacyAuditDetail={mode === 'staff'}
          />

          {/* Staff-Only Linked Ledger Summary */}
          {mode === 'staff' && activeMatch.ledger && (
            <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs print:border-neutral-950 print:bg-white print:text-neutral-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-neutral-900 dark:text-white print:text-neutral-950">
                  Linked Customer Ledger Summary
                </div>
                <div className="font-mono font-semibold text-neutral-700 dark:text-neutral-300 print:text-neutral-950">
                  Status: {activeMatch.ledger.paymentStatus}
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono">
                <div className="p-2.5 rounded border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-neutral-500 font-sans">Estimated Fee</div>
                  <div className="font-bold mt-0.5 tabular-nums">
                    {formatINR(activeMatch.ledger.estimatedFee)}
                  </div>
                </div>
                <div className="p-2.5 rounded border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-neutral-500 font-sans">Total Billed</div>
                  <div className="font-bold mt-0.5 tabular-nums">
                    {formatINR(activeMatch.ledger.totalBilled)}
                  </div>
                </div>
                <div className="p-2.5 rounded border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-neutral-500 font-sans">Total Paid</div>
                  <div className="font-bold text-emerald-700 mt-0.5 tabular-nums">
                    {formatINR(activeMatch.ledger.totalPaid)}
                  </div>
                </div>
                <div className="p-2.5 rounded border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-neutral-500 font-sans">Balance Due</div>
                  <div className="font-bold text-[#E61C24] mt-0.5 tabular-nums">
                    {formatINR(activeMatch.ledger.totalDue)}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
