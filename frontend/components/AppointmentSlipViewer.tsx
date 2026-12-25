import React, { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Download,
  FileText,
  Printer,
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
import {
  buildThermalAppointmentReceiptProps,
} from './print/ThermalReceipt58';
import { useThermalPrint } from '../hooks/useThermalPrint';
import { triggerIsolatedA4Print } from '../services/printAcknowledgement';
import { useOptionalServicesStore } from '../services/servicesStore';
import {
  buildAppointmentSummaryMessage,
  resolveAppointmentRequiredDocuments,
} from '../../shared/requiredDocuments';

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

type PublicSearchMethod = 'token' | 'id_mobile';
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
  const [publicMethod, setPublicMethod] = useState<PublicSearchMethod>(
    initialAppointmentId && initialMobile && !initialTrackingToken ? 'id_mobile' : 'token'
  );
  const [staffField, setStaffField] = useState<StaffSearchField>('auto');
  const [staffQuery, setStaffQuery] = useState(initialQuery);
  const [appointmentId, setAppointmentId] = useState(initialAppointmentId.toUpperCase());
  const [trackingToken, setTrackingToken] = useState(initialTrackingToken);
  const [mobile, setMobile] = useState(sanitizeMobile10(initialMobile));

  const [loading, setLoading] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<AppointmentSlipLookupMatch[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [lastPublicLookupParams, setLastPublicLookupParams] = useState<{
    appointmentId?: string;
    trackingToken?: string;
    mobile?: string;
  } | null>(null);

  const activeMatch = results[selectedIndex] || null;

  const handleReset = useCallback(() => {
    setError(null);
    setResults([]);
    setSelectedIndex(0);
    setLastPublicLookupParams(null);
    setStaffQuery('');
    setAppointmentId('');
    setTrackingToken('');
    setMobile('');
  }, []);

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

      // Public mode: require Tracking Token OR exact Appointment ID + 10-digit Mobile
      const cleanAppId = appointmentId.trim().toUpperCase();
      const cleanToken = trackingToken.trim();
      const cleanMobile = sanitizeMobile10(mobile);

      if (publicMethod === 'token') {
        if (!cleanToken) {
          setError('Enter the Tracking Token from your confirmation slip.');
          return;
        }
        if (cleanMobile && !/^[6-9]\d{9}$/.test(cleanMobile)) {
          setError('Enter a valid 10-digit Indian mobile number.');
          return;
        }
      } else {
        if (!cleanAppId || !/^[6-9]\d{9}$/.test(cleanMobile)) {
          setError('Enter both your Appointment ID and registered 10-digit Mobile Number.');
          return;
        }
      }

      const params =
        publicMethod === 'token'
          ? {
              trackingToken: cleanToken,
              appointmentId: cleanAppId || undefined,
              mobile: cleanMobile || undefined,
            }
          : {
              appointmentId: cleanAppId,
              mobile: cleanMobile,
            };

      setLoading(true);
      try {
        const res = await appointmentApi.lookupPublicSlip(params);
        const list = Array.isArray(res.results) && res.results.length > 0 ? res.results : [res];
        setResults(list);
        setSelectedIndex(0);
        setLastPublicLookupParams(params);
      } catch (err) {
        setLastPublicLookupParams(null);
        setError(
          err instanceof Error ? err.message : 'No matching appointment slip found.'
        );
      } finally {
        setLoading(false);
      }
    },
    [mode, staffField, staffQuery, publicMethod, appointmentId, trackingToken, mobile]
  );

  const optionalServicesStore = useOptionalServicesStore();
  const { printThermalReceipt } = useThermalPrint();

  const handlePrint = useCallback(() => {
    void triggerIsolatedA4Print({
      containerId: 'print-acknowledgement',
      bodyClass: 'mun-printing-acknowledgement',
    });
  }, []);

  const handleHoinPrint = useCallback(() => {
    if (!activeMatch) return;
    const receiptData = buildThermalAppointmentReceiptProps({
      slip: activeMatch.slip,
      record: activeMatch.appointment,
      expectedAppUrl,
      paidAmount: activeMatch.ledger?.totalPaid,
      balanceDue: activeMatch.ledger?.totalDue,
      paymentStatus: activeMatch.ledger?.paymentStatus,
      servicesCatalog: optionalServicesStore?.services,
    });
    if (!receiptData) return;
    void printThermalReceipt(receiptData);
  }, [activeMatch, expectedAppUrl, optionalServicesStore?.services, printThermalReceipt]);

  const handleDownloadPdf = useCallback(async () => {
    if (!activeMatch) return;
    setError(null);
    setDownloadingPdf(true);
    try {
      if (mode === 'staff') {
        await appointmentApi.downloadAdminSlipPdf(activeMatch.slip.appointmentId);
      } else if (lastPublicLookupParams) {
        await appointmentApi.downloadPublicSlipLookupPdf({
          ...lastPublicLookupParams,
          appointmentId:
            lastPublicLookupParams.appointmentId || activeMatch.slip.appointmentId,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download PDF slip.');
    } finally {
      setDownloadingPdf(false);
    }
  }, [activeMatch, mode, lastPublicLookupParams]);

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
              Privacy-Protected Lookup
            </span>
          )}
        </div>

        {mode === 'public' && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setPublicMethod('token');
                setError(null);
              }}
              className={`h-9 rounded-lg text-xs font-semibold border transition-colors ${
                publicMethod === 'token'
                  ? 'bg-[#0D2A6C] text-white border-[#0D2A6C]'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              Use Tracking Token
            </button>
            <button
              type="button"
              onClick={() => {
                setPublicMethod('id_mobile');
                setError(null);
              }}
              className={`h-9 rounded-lg text-xs font-semibold border transition-colors ${
                publicMethod === 'id_mobile'
                  ? 'bg-[#0D2A6C] text-white border-[#0D2A6C]'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              Appointment ID + Mobile
            </button>
          </div>
        )}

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
              {publicMethod === 'token' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Tracking Token <span className="text-[#E61C24]">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={trackingToken}
                      onChange={(e) => setTrackingToken(e.target.value.trim())}
                      placeholder="Paste private tracking token"
                      className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Appointment ID (Optional)
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      value={appointmentId}
                      onChange={(e) => setAppointmentId(e.target.value.toUpperCase())}
                      placeholder="e.g. MAP-2026-27-000001"
                      className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Appointment ID <span className="text-[#E61C24]">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={appointmentId}
                      onChange={(e) => setAppointmentId(e.target.value.toUpperCase())}
                      placeholder="e.g. MAP-2026-27-000001"
                      className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Registered Mobile Number <span className="text-[#E61C24]">*</span>
                    </label>
                    <input
                      type="tel"
                      required
                      inputMode="numeric"
                      autoComplete="off"
                      value={mobile}
                      onChange={(e) => setMobile(sanitizeMobile10(e.target.value))}
                      placeholder="10-digit mobile number"
                      className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  variant="primary"
                  loading={loading}
                  icon={<Search className="h-3.5 w-3.5" />}
                >
                  Find Slip
                </Button>
                {onScanQrClick && (
                  <Button type="button" variant="outline" onClick={onScanQrClick}>
                    Scan QR
                  </Button>
                )}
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
              <p className="text-[11px] text-slate-500">
                For privacy protection, sensitive details such as full mobile number, customer ID, and internal remarks are masked on public lookups.
              </p>
            </div>
          )}
        </form>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-lg bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24] flex items-start gap-2"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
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
              {activeMatch.slip.appointmentId} · {activeMatch.slip.status}
              {activeMatch.masked ? ' · Masked Public Copy' : ' · Full Staff Copy'}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const msgDocs = resolveAppointmentRequiredDocuments({
                    snapshot: activeMatch.slip.requiredDocuments,
                    serviceRefs: (activeMatch.slip.serviceItems || []).map((i) => ({
                      serviceId: i.serviceId,
                      serviceCode: i.serviceCode,
                      name: i.serviceName,
                    })),
                    servicesCatalog: optionalServicesStore?.services,
                    includeAnnapurnaDocs:
                      Array.isArray(activeMatch.slip.appliedServices) &&
                      activeMatch.slip.appliedServices.length > 0,
                  });
                  const summary = buildAppointmentSummaryMessage({
                    appointmentId: activeMatch.slip.appointmentId,
                    tokenNumber: activeMatch.slip.tokenNumber,
                    customerName: activeMatch.slip.customerName,
                    serviceName: activeMatch.slip.serviceName,
                    serviceNames: (activeMatch.slip.serviceItems || []).map((i) => i.serviceName).filter(Boolean),
                    appointmentDateDisplay: formatAppointmentDateDDMMYYYY(activeMatch.slip.appointmentDate),
                    slotLabel: activeMatch.slip.slotRangeIst || formatTimeIST(activeMatch.slip.slotStartTime),
                    totalFee: Number(activeMatch.slip.totalFee ?? activeMatch.slip.estimatedCharge ?? 0),
                    requiredDocuments: msgDocs,
                    companyName: activeMatch.slip.company?.companyName,
                    companyPhone: activeMatch.slip.company?.mobile,
                  });
                  if (navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(summary);
                  }
                }}
              >
                Copy WhatsApp/SMS
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handlePrint}
                icon={<Printer className="h-3.5 w-3.5" />}
              >
                Print 2-Copy A4
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleHoinPrint}
                icon={<Printer className="h-3.5 w-3.5" />}
              >
                Print HOIN 58mm Receipt
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={downloadingPdf}
                onClick={() => void handleDownloadPdf()}
                icon={<Download className="h-3.5 w-3.5" />}
              >
                Download PDF
              </Button>
            </div>
          </div>

          {/* Concise Slip Key-Field Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 bg-white text-neutral-950 border border-slate-300 print:border-neutral-950 rounded-lg p-3 text-xs">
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
            paidAmount={activeMatch.ledger?.totalPaid}
            balanceDue={activeMatch.ledger?.totalDue}
            paymentStatus={activeMatch.ledger?.paymentStatus}
            requiredDocuments={resolveAppointmentRequiredDocuments({
              snapshot: activeMatch.slip.requiredDocuments,
              serviceRefs: (activeMatch.slip.serviceItems || []).map((i) => ({
                serviceId: i.serviceId,
                serviceCode: i.serviceCode,
                name: i.serviceName,
              })),
              servicesCatalog: optionalServicesStore?.services,
              includeAnnapurnaDocs:
                Array.isArray(activeMatch.slip.appliedServices) &&
                activeMatch.slip.appliedServices.length > 0,
            })}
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
          {typeof document !== 'undefined' &&
            createPortal(
              <div id="print-acknowledgement" aria-hidden="true">
                {(() => {
                  const slipDocs = resolveAppointmentRequiredDocuments({
                    snapshot: activeMatch.slip.requiredDocuments,
                    serviceRefs: (activeMatch.slip.serviceItems || []).map((i) => ({
                      serviceId: i.serviceId,
                      serviceCode: i.serviceCode,
                      name: i.serviceName,
                    })),
                    servicesCatalog: optionalServicesStore?.services,
                    includeAnnapurnaDocs:
                      Array.isArray(activeMatch.slip.appliedServices) &&
                      activeMatch.slip.appliedServices.length > 0,
                  });
                  return (
                    <div className="mun-print-sheet mun-dual-copy-sheet">
                      <div className="mun-dual-copy-panel rounded-lg">
                        <AppointmentConfirmationSlipCard
                          slip={activeMatch.slip}
                          expectedAppUrl={expectedAppUrl}
                          paidAmount={activeMatch.ledger?.totalPaid}
                          balanceDue={activeMatch.ledger?.totalDue}
                          paymentStatus={activeMatch.ledger?.paymentStatus}
                          requiredDocuments={slipDocs}
                          copyLabel="CUSTOMER COPY"
                          compact
                          className="border-0 shadow-none p-0"
                        />
                      </div>
                      <div className="mun-cut-divider border-t border-dashed border-neutral-500 text-center text-[8px] font-mono tracking-widest text-neutral-600 pt-0.5">
                        ✂ CUT HERE · CUSTOMER COPY ABOVE / OFFICE COPY BELOW ✂
                      </div>
                      <div className="mun-dual-copy-panel rounded-lg">
                        <AppointmentConfirmationSlipCard
                          slip={activeMatch.slip}
                          expectedAppUrl={expectedAppUrl}
                          paidAmount={activeMatch.ledger?.totalPaid}
                          balanceDue={activeMatch.ledger?.totalDue}
                          paymentStatus={activeMatch.ledger?.paymentStatus}
                          requiredDocuments={slipDocs}
                          copyLabel="OFFICE COPY"
                          compact
                          className="border-0 shadow-none p-0"
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>,
              document.body
            )}
        </div>
      )}
    </div>
  );
};
