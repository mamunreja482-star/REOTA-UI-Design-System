import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  AppointmentAuditLogEntry,
  AppointmentConfirmationSlip,
  AppointmentRecord,
} from '../services/appointmentApi';
import {
  AppointmentServiceItem,
  synthesizeAppointmentServiceItems,
} from '../../shared/appointmentHelpers';
import { ShopLogoContainer } from './PrintLayout';
import {
  formatAppointmentDateDDMMYYYY,
  formatDateIST,
  formatDateTimeIST,
  formatINR,
  formatTimeIST,
  getCurrentFyLabelIST,
} from '../services/formatters';
import { useLanguage } from '../i18n/translations';

export const MUN_OFFICIAL_SLIP_COMPANY = {
  companyName: 'MUN COMPUTER',
  fullAddress:
    'Village Mamudpur (Chowmatha More), P.O. Juginda, P.S. Domkal, Murshidabad, West Bengal, India, PIN 742406',
  mobile: '+91 8101352105',
  email: 'MUNCOMPUTER2019@GMAIL.COM',
} as const;

export interface UnifiedSlipAuditEntry {
  key?: string;
  action: string;
  actorUserId?: string;
  actorRole?: string;
  reason?: string;
  notes?: string;
  at: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

export interface AppointmentConfirmationSlipCardProps {
  slip?: AppointmentConfirmationSlip | null;
  record?: AppointmentRecord | null;
  auditLogs?: AppointmentAuditLogEntry[] | null;
  auditLoading?: boolean;
  expectedAppUrl?: string;
  qrPayloadOverride?: string | null;
  showLegacyAuditDetail?: boolean;
  className?: string;
}

function getStatusBadgeClass(rawStatus: string): string {
  const status = rawStatus.trim().toUpperCase();
  if (status === 'CANCELLED' || status === 'NO SHOW' || status === 'NO-SHOW') {
    return 'border-red-700 bg-red-50 text-red-900';
  }
  if (status === 'COMPLETED') {
    return 'border-emerald-700 bg-emerald-50 text-emerald-900';
  }
  if (status === 'PENDING' || status === 'PENDING APPROVAL' || status === 'RESCHEDULED') {
    return 'border-amber-700 bg-amber-50 text-amber-900';
  }
  if (
    status === 'CHECKED IN' ||
    status === 'CHECKED-IN' ||
    status === 'IN PROGRESS' ||
    status === 'IN-PROGRESS' ||
    status === 'SERVING'
  ) {
    return 'border-indigo-700 bg-indigo-50 text-indigo-900';
  }
  return 'border-blue-800 bg-blue-50 text-blue-900';
}

function normalizeFyDisplay(rawFy?: string | null): string {
  const clean = String(rawFy || '').trim();
  if (!clean) {
    return getCurrentFyLabelIST().replace(/[–—]/g, '-');
  }
  const normalized = clean.replace(/[–—]/g, '-');
  return /^FY\s+/i.test(normalized) ? normalized : `FY ${normalized}`;
}

function resolveQrTargetUrl(
  rawPayload: string,
  appointmentId: string,
  expectedAppUrl?: string
): string {
  const fallbackOrigin =
    (expectedAppUrl || '').trim() ||
    (typeof window !== 'undefined' ? window.location.origin : '');
  const cleanOrigin = fallbackOrigin.replace(/\/+$/, '');
  const raw = String(rawPayload || '').trim();
  if (!raw) {
    return cleanOrigin
      ? `${cleanOrigin}/?trackAppointment=${encodeURIComponent(appointmentId)}`
      : `/?trackAppointment=${encodeURIComponent(appointmentId)}`;
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw;
  }
  const suffix = raw.startsWith('/') ? raw : `/${raw}`;
  return cleanOrigin ? `${cleanOrigin}${suffix}` : suffix;
}

export const AppointmentConfirmationSlipCard: React.FC<AppointmentConfirmationSlipCardProps> = ({
  slip,
  record,
  auditLogs,
  auditLoading = false,
  expectedAppUrl,
  qrPayloadOverride,
  showLegacyAuditDetail = false,
  className = '',
}) => {
  const { t } = useLanguage();
  const ts = t.trackSlip;
  const appointmentId = slip?.appointmentId || record?.appointmentId || '';
  const tokenNumber = slip?.tokenNumber || record?.tokenNumber || '';
  const rawStatus = (slip?.status || record?.status || 'Confirmed').toUpperCase();
  const statusLabel = ts?.statusLabels?.[rawStatus] || rawStatus;
  const statusGuidance =
    ts?.statusGuidance?.[rawStatus] ||
    (rawStatus === 'CANCELLED'
      ? 'This appointment has been cancelled. Please book a new slot if you still need service.'
      : rawStatus === 'COMPLETED'
        ? 'Service completed. Thank you for visiting MUN COMPUTER.'
        : 'Please arrive 10 minutes before your scheduled slot with original documents.');
  const appointmentDate = slip?.appointmentDate || record?.appointmentDate || '';
  const slotStartTime = slip?.slotStartTime || record?.slotStartTime || '';
  const bookingSource = slip?.bookingSource || record?.bookingSource || 'Public Online Booking';
  const customerName = slip?.customerName || record?.customerName || 'Applicant';
  const mobile = slip?.mobile || slip?.mobileMasked || record?.mobile || '';
  const existingCustomerId = showLegacyAuditDetail
    ? slip?.existingCustomerId || record?.existingCustomerId || ''
    : '';
  const referenceNumber = showLegacyAuditDetail
    ? slip?.referenceNumber || record?.referenceNumber || ''
    : '';
  const bookedAt = slip?.bookedAt || record?.createdAt || '';
  const financialYear = normalizeFyDisplay(slip?.financialYear || record?.financialYear);
  const logoUrl = slip?.company?.logoUrl || null;

  const serviceItems: AppointmentServiceItem[] = (() => {
    if (Array.isArray(slip?.serviceItems) && slip.serviceItems.length > 0) {
      return slip.serviceItems;
    }
    if (record) {
      return synthesizeAppointmentServiceItems(record);
    }
    if (slip) {
      return [
        {
          itemId: 'item-1',
          serviceId: '',
          serviceCode: slip.serviceCode || '',
          serviceName: slip.serviceName || '',
          categoryName: slip.categoryName || '',
          feeSnapshot: Number(slip.totalFee ?? slip.estimatedCharge ?? 0),
          durationSnapshot: Number(slip.totalDurationMinutes ?? slip.slotDurationMinutes ?? 15),
          capacityUnits: Number(slip.totalCapacityUnits ?? 1),
          serviceStatus: 'Pending',
        },
      ];
    }
    return [];
  })();

  const totalServices = Number(slip?.totalServices ?? serviceItems.length);
  const totalFee = Number(
    slip?.totalFee ??
      record?.totalFee ??
      slip?.estimatedCharge ??
      record?.estimatedCharge ??
      serviceItems.reduce((sum, item) => sum + Number(item.feeSnapshot || 0), 0)
  );
  const totalDurationMinutes = Number(
    slip?.totalDurationMinutes ??
      record?.totalDurationMinutes ??
      slip?.slotDurationMinutes ??
      record?.slotDurationMinutes ??
      serviceItems.reduce((sum, item) => sum + Number(item.durationSnapshot || 15), 0)
  );
  const totalCapacityUnits = Number(
    slip?.totalCapacityUnits ??
      record?.totalCapacityUnits ??
      Math.max(1, serviceItems.reduce((sum, item) => sum + Number(item.capacityUnits || 1), 0))
  );

  const effectiveQrRaw = qrPayloadOverride || slip?.qrPayload || record?.qrPayload || '';
  const [qrDataUrl, setQrDataUrl] = useState('');

  useEffect(() => {
    if (!appointmentId) {
      setQrDataUrl('');
      return;
    }
    let active = true;
    const qrTarget = resolveQrTargetUrl(effectiveQrRaw, appointmentId, expectedAppUrl);
    void QRCode.toDataURL(qrTarget, { width: 180, margin: 1, errorCorrectionLevel: 'M' })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [appointmentId, effectiveQrRaw, expectedAppUrl]);

  const resolvedAuditEntries: UnifiedSlipAuditEntry[] = (() => {
    if (Array.isArray(auditLogs) && auditLogs.length > 0) {
      return auditLogs.map((ev) => ({
        key: ev.logId,
        action: ev.action,
        actorUserId: ev.actorUserId,
        actorRole: ev.actorRole,
        reason: ev.reason,
        notes: ev.notes,
        at: ev.at,
        before: ev.before,
        after: ev.after,
      }));
    }
    if (Array.isArray(record?.auditHistory) && record.auditHistory.length > 0) {
      return record.auditHistory.map((ev, idx) => ({
        key: `rec-${idx}`,
        action: ev.action,
        actorUserId: ev.actorUserId,
        actorRole: ev.actorRole,
        reason: ev.reason,
        notes: ev.notes,
        at: ev.at,
      }));
    }
    if (Array.isArray(slip?.auditHistory) && slip.auditHistory.length > 0) {
      return slip.auditHistory.map((ev, idx) => ({
        key: `slip-${idx}`,
        action: ev.action,
        actorUserId: ev.actorUserId,
        actorRole: ev.actorRole,
        reason: ev.reason,
        notes: ev.notes,
        at: ev.at,
      }));
    }
    return [
      {
        key: 'fallback-booked',
        action: 'BOOKED',
        actorUserId: showLegacyAuditDetail ? bookingSource : undefined,
        notes: showLegacyAuditDetail ? `Appointment confirmed via ${bookingSource}` : undefined,
        at: bookedAt || new Date().toISOString(),
      },
    ];
  })();

  const statusBadgeClass = getStatusBadgeClass(rawStatus);
  const unitWord =
    totalCapacityUnits === 1 ? ts?.unitSingular || 'unit' : ts?.unitPlural || 'units';
  const minWord = ts?.minutesShort || 'min';

  return (
    <section
      className={`bg-white text-neutral-950 border border-slate-300 rounded-xl p-5 sm:p-7 shadow-sm print:p-4 print:text-[11px] print:shadow-none print:border-neutral-950 print:rounded-none print:overflow-visible space-y-5 print:space-y-3 text-xs ${className}`}
    >
      {/* Official Unified Header */}
      <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b-2 border-neutral-950 pb-4 print:pb-3 break-inside-avoid">
        <div className="flex items-start gap-3.5 min-w-0">
          <ShopLogoContainer
            logoUrl={logoUrl}
            alt="MUN COMPUTER Logo"
            sizeClass="h-12 w-[88px] sm:h-14 sm:w-[100px]"
          />
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-tight text-neutral-950 uppercase">
              {MUN_OFFICIAL_SLIP_COMPANY.companyName}
            </h1>
            <p className="text-[11px] leading-snug text-neutral-700 mt-0.5">
              {MUN_OFFICIAL_SLIP_COMPANY.fullAddress}
            </p>
            <p className="text-[11px] font-mono text-neutral-700 mt-0.5">
              Mob: {MUN_OFFICIAL_SLIP_COMPANY.mobile} · Email: {MUN_OFFICIAL_SLIP_COMPANY.email}
            </p>
          </div>
        </div>

        <div className="text-left sm:text-right shrink-0">
          <div className="text-xs font-bold uppercase tracking-wider text-neutral-950">
            {ts?.slipTitle || 'APPOINTMENT CONFIRMATION SLIP'}
          </div>
          <div className="text-sm sm:text-base font-bold font-mono text-neutral-950 mt-1">
            {appointmentId}
          </div>
          <div className="text-[11px] font-mono font-semibold text-[#0A2E8A]">
            {ts?.tokenLabel || 'Token'} {tokenNumber}
          </div>
          <div className="text-[11px] font-mono text-neutral-600 mt-0.5 tabular-nums">
            {ts?.dateLabel || 'Date'}: {formatDateIST(appointmentDate || new Date())} · {financialYear}
          </div>
          <div
            className={`mt-1 inline-block px-2.5 py-0.5 border text-[10px] font-mono font-bold uppercase rounded [print-color-adjust:exact] ${statusBadgeClass}`}
          >
            {statusLabel}
          </div>
        </div>
      </header>

      {/* Main 2-Column Details + Services + Centered QR */}
      <div className="space-y-4 print:space-y-3">
        {/* 2-Column Details Box */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 break-inside-avoid">
          <div className="p-3 rounded-lg border border-slate-200 print:border-neutral-400 bg-white">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              {ts?.customerHeading || 'Customer'}
            </div>
            <div className="text-sm font-bold text-neutral-950 mt-0.5">{customerName}</div>
            <div className="font-mono text-neutral-700 mt-0.5">{mobile || '—'}</div>
            {(existingCustomerId || referenceNumber) && (
              <div className="text-[11px] font-mono text-neutral-600 mt-1">
                {existingCustomerId ? `CID: ${existingCustomerId}` : ''}
                {existingCustomerId && referenceNumber ? ' · ' : ''}
                {referenceNumber ? `REF: ${referenceNumber}` : ''}
              </div>
            )}
          </div>

          <div className="p-3 rounded-lg border border-slate-200 print:border-neutral-400 bg-white">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              {ts?.scheduleHeading || 'Schedule (IST)'}
            </div>
            <div className="text-sm font-mono font-bold text-neutral-950 mt-0.5 tabular-nums">
              {formatAppointmentDateDDMMYYYY(appointmentDate)} · {formatTimeIST(slotStartTime)}
            </div>
            <div className="text-neutral-700 mt-0.5">{bookingSource}</div>
          </div>
        </div>

        {/* Services Box */}
        <div className="p-3 rounded-lg border border-slate-200 print:border-neutral-400 bg-white space-y-2 break-inside-avoid">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
            <span className="font-bold text-neutral-800">
              {ts?.servicesHeading || 'Services'} ({totalServices})
            </span>
            <span className="font-mono font-bold text-neutral-950 tabular-nums">
              {totalDurationMinutes} {minWord} · {totalCapacityUnits} {unitWord} ·{' '}
              {formatINR(totalFee)}
            </span>
          </div>
          <div className="divide-y divide-neutral-100">
            {serviceItems.map((item, idx) => (
              <div
                key={item.itemId || `${item.serviceId || item.serviceCode}-${idx}`}
                className="py-1.5 flex items-center justify-between gap-3"
              >
                <span className="font-semibold text-neutral-900 min-w-0">
                  {idx + 1}. {item.serviceName}{' '}
                  {item.serviceCode && (
                    <span className="font-mono text-[10px] font-normal text-neutral-500">
                      ({item.serviceCode})
                    </span>
                  )}
                </span>
                <span className="font-mono text-[11px] text-neutral-700 tabular-nums shrink-0">
                  {item.durationSnapshot}m · {formatINR(Number(item.feeSnapshot || 0))}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Centered QR Code Box */}
        <div className="flex justify-center break-inside-avoid">
          <div className="text-center p-4 print:p-3 border border-slate-200 print:border-neutral-400 rounded-lg bg-slate-50/40 print:bg-white min-w-[200px]">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR code for ${appointmentId}`}
                className="h-32 w-32 print:h-28 print:w-28 mx-auto bg-white p-1 border border-slate-200 rounded"
              />
            ) : (
              <div className="h-32 w-32 print:h-28 print:w-28 mx-auto bg-slate-100 border border-slate-200 rounded flex items-center justify-center text-[11px] text-slate-400">
                QR...
              </div>
            )}
            <div className="text-[11px] font-mono font-semibold text-neutral-700 mt-2">
              {appointmentId}
            </div>
          </div>
        </div>

        {/* Visitor Status Guidance Banner */}
        <div
          className={`px-3.5 py-2.5 rounded-lg border text-center text-[11px] font-semibold break-inside-avoid [print-color-adjust:exact] ${statusBadgeClass}`}
        >
          {statusGuidance}
        </div>
      </div>

      {/* Footer: Visitor-Only Status Timeline (public) or Full Audit History (staff) */}
      <footer className="pt-3 border-t border-slate-200 print:border-neutral-400 space-y-2 break-inside-avoid">
        <div className="flex items-center justify-between gap-2">
          <div className="font-bold text-neutral-900">
            {showLegacyAuditDetail
              ? ts?.auditHeading || 'Audit History'
              : ts?.timelineHeading || 'Booking Status Timeline'}{' '}
            {showLegacyAuditDetail && (
              <span className="text-[11px] font-normal text-neutral-500">
                ({bookingSource})
              </span>
            )}
          </div>
          {auditLoading && (
            <span className="text-[11px] text-neutral-500">
              {ts?.loadingAudit || 'Loading audit logs...'}
            </span>
          )}
        </div>
        <div className="max-h-52 overflow-y-auto print:max-h-none print:overflow-visible divide-y divide-neutral-100 border border-slate-200 print:border-neutral-400 rounded-md">
          {resolvedAuditEntries.map((ev, idx) => (
            <div
              key={ev.key || `${ev.action}-${idx}`}
              className="p-2.5 print:p-2 flex items-start justify-between gap-3 break-inside-avoid"
            >
              <div className="min-w-0">
                <span className="font-mono font-bold text-neutral-900">{ev.action}</span>
                {showLegacyAuditDetail && ev.actorUserId && (
                  <>
                    {' '}
                    by <span className="font-mono text-neutral-700">{ev.actorUserId}</span>
                  </>
                )}
                {showLegacyAuditDetail && ev.actorRole && (
                  <span className="text-[10px] text-neutral-500"> ({ev.actorRole})</span>
                )}
                {showLegacyAuditDetail && ev.reason && (
                  <div className="text-neutral-700 mt-0.5">Reason: {ev.reason}</div>
                )}
                {showLegacyAuditDetail && ev.notes && (
                  <div className="text-neutral-600 mt-0.5">{ev.notes}</div>
                )}
                {showLegacyAuditDetail && (ev.before || ev.after) && (
                  <div className="mt-1 text-[10px] font-mono text-neutral-500 break-words">
                    {ev.before
                      ? `Before: ${String(ev.before.status || '')} ${String(ev.before.appointmentDate || '')} ${String(ev.before.slotStartTime || '')}`.trim()
                      : 'Before: (new)'}
                    {' -> '}
                    {ev.after
                      ? `After: ${String(ev.after.status || '')} ${String(ev.after.appointmentDate || '')} ${String(ev.after.slotStartTime || '')}`.trim()
                      : 'After: (none)'}
                  </div>
                )}
              </div>
              <div className="text-[11px] font-mono text-neutral-500 tabular-nums shrink-0">
                {formatDateTimeIST(ev.at)}
              </div>
            </div>
          ))}
        </div>
      </footer>
    </section>
  );
};
