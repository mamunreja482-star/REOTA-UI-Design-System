import React, { useMemo } from 'react';
import { Printer } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/Button';
import { PaymentQrBox } from '../../components/PaymentQrBox';
import { formatCompanyAddressLine, useCompanyBranding } from '../../services/companyBranding';
import { BRAND } from '../../assets/brand';
import { buildLpgReceiptData, type LpgReceiptInput } from './LpgSharedComponents';

interface LpgReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  receipt: LpgReceiptInput | null;
  modalTitle?: string;
  subtitle?: string;
}

function formatInr(amount: number): string {
  return `₹${Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatIst(iso?: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return `${dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })} IST`;
}

/**
 * Reusable 2-Copy A4 MUN COMPUTER ERP Receipt Modal.
 * - Uses .mun-print-sheet-container / .mun-print-sheet so global theme.css hides modal chrome
 *   and removes scroll clipping during printing.
 * - Wraps long names & addresses safely ([overflow-wrap:anywhere]) so neither copy cuts off.
 * - Shows UPI QR strictly when amountDue > 0 using settings UPI ID (never marks paid).
 * - Never prints App Password, Aadhaar number, OTP, or biometrics.
 */
export const LpgReceiptModal: React.FC<LpgReceiptModalProps> = ({
  isOpen,
  onClose,
  receipt,
  modalTitle = 'MUN COMPUTER ERP Receipt (2-Copy A4)',
  subtitle,
}) => {
  const { companyProfile, paymentQrSettings } = useCompanyBranding();

  const vm = useMemo(() => (receipt ? buildLpgReceiptData(receipt) : null), [receipt]);
  const addressLine = formatCompanyAddressLine(companyProfile);
  const logoSrc = companyProfile.logoUrl || BRAND.logoPath;
  const vleId = String((companyProfile as { vleId?: string }).vleId || '').trim();
  const printedAt = useMemo(
    () => formatIst(receipt?.printedAtIso || new Date().toISOString()),
    [receipt?.printedAtIso]
  );

  const renderCopy = (copyLabel: 'Customer Copy' | 'Office Copy', signLabel: string) => {
    if (!vm) return null;
    const showTotalsRow =
      vm.totalAmount > 0 || vm.paidAmount > 0 || vm.amountDue > 0;
    const hasLpgMeta = Boolean(vm.consumerNumber || vm.lpgId || vm.svNumber || vm.distributorLabel);

    return (
      <section
        aria-label={copyLabel}
        className="print-avoid-break bg-white text-[#0B132B] border border-slate-400 rounded-md p-3 print:p-2.5 space-y-2 text-[10.5px] leading-snug"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-2.5 border-b border-slate-300 pb-2">
          <div className="flex items-start gap-2 min-w-0">
            <img
              src={logoSrc}
              alt={`${companyProfile.companyName || BRAND.name} logo`}
              className="h-10 w-10 object-contain rounded border border-slate-200 bg-white shrink-0"
            />
            <div className="min-w-0">
              <div className="text-[13px] font-extrabold tracking-tight text-[#0D2A6C] leading-tight">
                {companyProfile.companyName || BRAND.name} ERP
              </div>
              <div className="text-[9.5px] text-slate-700 break-words [overflow-wrap:anywhere]">
                {addressLine}
              </div>
              <div className="text-[9.5px] text-slate-600 font-mono break-words [overflow-wrap:anywhere]">
                {[
                  vleId ? `VLE ID: ${vleId}` : '',
                  companyProfile.mobile ? `Mob: ${companyProfile.mobile}` : '',
                  companyProfile.email || '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          </div>
          <div className="text-right shrink-0 max-w-[165px]">
            <div className="inline-block px-2 py-0.5 border border-[#0D2A6C] text-[#0D2A6C] text-[9.5px] font-bold uppercase tracking-wider rounded">
              {copyLabel}
            </div>
            <div className="mt-1 text-[9.5px] font-mono text-slate-800 break-all">
              Ref: <strong>{vm.receiptRef}</strong>
            </div>
            <div className="text-[8.5px] text-slate-500">{printedAt}</div>
          </div>
        </div>

        {/* Prominent CANCELLED banner */}
        {vm.isCancelled && (
          <div className="border-2 border-red-700 bg-red-50 text-red-800 rounded px-2.5 py-1.5 text-center font-extrabold uppercase tracking-[0.2em] text-xs">
            CANCELLED — No Payment Due
          </div>
        )}

        {/* Title & Booking Reference Strip */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-slate-50 border border-slate-200 rounded px-2 py-1">
          <span className="font-bold text-[#0B132B] uppercase tracking-wide text-[9.5px]">
            {vm.title}
          </span>
          <span className="text-[9.5px] font-mono text-slate-700 break-words [overflow-wrap:anywhere]">
            Booking: <strong>{vm.linkedBookingDisplay}</strong>
            {vm.officialBookingRef ? ` · Official Ref: ${vm.officialBookingRef}` : ''}
            {vm.statusLabel ? ` · Status: ${vm.statusLabel}` : ''}
          </span>
        </div>

        {/* Customer & LPG Details */}
        {(vm.customerLabel || hasLpgMeta) && (
          <div className="border border-slate-200 rounded p-2 space-y-1 bg-white">
            {vm.customerLabel && (
              <div className="text-[10px] text-[#0B132B] break-words [overflow-wrap:anywhere]">
                <span className="text-[8.5px] uppercase tracking-wider text-slate-500 font-semibold mr-1.5">
                  Customer:
                </span>
                <span className="font-medium">{vm.customerLabel}</span>
              </div>
            )}
            {hasLpgMeta && (
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[9.5px] font-mono text-slate-700 break-words [overflow-wrap:anywhere]">
                {vm.consumerNumber && <span>Consumer No: <strong>{vm.consumerNumber}</strong></span>}
                {vm.lpgId && <span>LPG ID: <strong>{vm.lpgId}</strong></span>}
                {vm.svNumber && <span>SV No: <strong>{vm.svNumber}</strong></span>}
                {vm.distributorLabel && <span>Distributor: <strong>{vm.distributorLabel}</strong></span>}
              </div>
            )}
          </div>
        )}

        {/* Structured Details Grid */}
        {vm.fields.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1.5 border border-slate-200 rounded p-2">
            {vm.fields.map((field) => (
              <div
                key={`${field.label}-${field.value}`}
                className={`min-w-0 ${field.fullWidth ? 'col-span-2 sm:col-span-3' : ''}`.trim()}
              >
                <div className="text-[8.5px] uppercase tracking-wider text-slate-500 font-semibold">
                  {field.label}
                </div>
                <div
                  className={`text-[10px] text-[#0B132B] break-words [overflow-wrap:anywhere] ${
                    field.mono ? 'font-mono' : 'font-medium'
                  }`}
                >
                  {field.value}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Optional Summary Stats */}
        {vm.stats.length > 0 && (
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 text-center">
            {vm.stats.map((stat) => (
              <div
                key={stat.label}
                className="border border-slate-200 rounded py-1 px-1.5 bg-slate-50 min-w-0"
              >
                <div className="text-[8px] text-slate-500 uppercase font-semibold truncate">
                  {stat.label}
                </div>
                <div
                  className={`font-mono font-bold text-[10px] break-words ${
                    stat.tone === 'paid'
                      ? 'text-emerald-700'
                      : stat.tone === 'due'
                        ? 'text-red-700'
                        : 'text-[#0B132B]'
                  }`}
                >
                  {stat.value}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Totals Strip */}
        {showTotalsRow && (
          <div className="flex flex-wrap items-center justify-between gap-2 border border-slate-200 rounded px-2.5 py-1 bg-slate-50 font-mono text-[10px]">
            <span>Total: <strong>{formatInr(vm.totalAmount)}</strong></span>
            <span className="text-emerald-700">Paid: <strong>{formatInr(vm.paidAmount)}</strong></span>
            <span className={vm.amountDue > 0 ? 'text-red-700' : 'text-slate-700'}>
              Due: <strong>{formatInr(vm.amountDue)}</strong>
            </span>
          </div>
        )}

        {/* Dates & Notes */}
        {(vm.dates.length > 0 || vm.notes) && (
          <div className="text-[9.5px] text-slate-600 space-y-0.5 break-words [overflow-wrap:anywhere]">
            {vm.dates.length > 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
                {vm.dates.map((d) => (
                  <span key={d.label}>
                    {d.label}: <strong>{d.value}</strong>
                  </span>
                ))}
              </div>
            )}
            {vm.notes && <div>Note: {vm.notes}</div>}
          </div>
        )}

        {/* Conditional UPI QR (strictly ONLY when !isCancelled && amountDue > 0) + Signature */}
        <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
          <div className="min-w-0 flex-1">
            {vm.showUpiQr ? (
              <PaymentQrBox
                settings={{ ...paymentQrSettings, hideQrWhenZeroDue: true }}
                context="receipt"
                balanceDue={vm.amountDue}
                totalFee={vm.totalAmount}
                referenceNo={vm.receiptRef}
                customerName={vm.customerLabel || vm.receiptRef}
                compact
              />
            ) : (
              <div className="text-[9px] text-slate-500 italic">
                {vm.isCancelled
                  ? 'Booking cancelled — UPI QR hidden.'
                  : 'No amount due. UPI QR is shown only when a balance is payable.'}
              </div>
            )}
          </div>
          <div className="text-right shrink-0 pt-4">
            <div className="border-t border-slate-400 pt-1 text-[9.5px] font-semibold text-[#0B132B] min-w-[155px] text-center">
              {signLabel}
            </div>
          </div>
        </div>
      </section>
    );
  };

  return (
    <Modal
      isOpen={isOpen && Boolean(vm)}
      onClose={onClose}
      title={modalTitle}
      subtitle={subtitle || (vm ? `${vm.receiptRef} · ${vm.title}` : undefined)}
      maxWidthClass="max-w-4xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="primary"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5"
          >
            <Printer className="h-3.5 w-3.5" /> Print / Save PDF
          </Button>
        </>
      }
    >
      <div className="mun-print-sheet-container">
        <div className="mun-print-sheet space-y-2.5 print:space-y-2">
          {renderCopy('Customer Copy', 'Customer Copy · Authorised Signatory')}
          <div className="flex items-center gap-2 text-[8.5px] uppercase tracking-widest text-slate-400 select-none">
            <div className="flex-1 border-t border-dashed border-slate-400" />
            <span>Cut Here · Customer Copy Above / Office Copy Below</span>
            <div className="flex-1 border-t border-dashed border-slate-400" />
          </div>
          {renderCopy('Office Copy', 'Office Copy · Counter Signature')}
        </div>
      </div>
    </Modal>
  );
};
