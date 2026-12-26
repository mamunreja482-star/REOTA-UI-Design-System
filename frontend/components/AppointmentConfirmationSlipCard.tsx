import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  AppointmentAuditLogEntry,
  AppointmentConfirmationSlip,
  AppointmentRecord,
} from '../services/appointmentApi';
import {
  AppointmentServiceItem,
  formatDateTime12hIST,
  formatSlotRange12h,
  formatTime12h,
  MANDATORY_EARLY_ARRIVAL_NOTICE,
  synthesizeAppointmentServiceItems,
} from '../../shared/appointmentHelpers';
import {
  isAnnapurnaServiceCandidate,
} from '../../shared/annapurnaTypes';
import {
  NormalizedRequiredDocument,
  normalizeRequiredDocuments,
  resolveAppointmentRequiredDocuments,
} from '../../shared/requiredDocuments';
import { ShopLogoContainer } from './PrintLayout';
import {
  formatAppointmentDateDDMMYYYY,
  formatDateIST,
  formatDateTimeIST,
  formatINR,
  formatTimeIST,
  getCurrentFyLabelIST,
} from '../services/formatters';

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
  paidAmount?: number;
  balanceDue?: number;
  paymentStatus?: string;
  requiredDocuments?: Array<string | NormalizedRequiredDocument>;
  copyLabel?: 'CUSTOMER COPY' | 'OFFICE COPY';
  compact?: boolean;
  className?: string;
}

function normalizeFyDisplay(rawFy?: string | null): string {
  const clean = String(rawFy || '').trim();
  if (!clean) {
    return getCurrentFyLabelIST().replace(/[–—]/g, '-');
  }
  const normalized = clean.replace(/[–—]/g, '-');
  return /^FY\s+/i.test(normalized) ? normalized : `FY ${normalized}`;
}

export function resolveQrTargetUrl(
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
  paidAmount,
  balanceDue,
  paymentStatus,
  requiredDocuments,
  copyLabel,
  compact = false,
  className = '',
}) => {
  const appointmentId = slip?.appointmentId || record?.appointmentId || '';
  const tokenNumber = slip?.tokenNumber || record?.tokenNumber || '';
  const status = (slip?.status || record?.status || 'Confirmed').toUpperCase();
  const completedAt = slip?.completedAt || record?.completedAt || null;
  const completedBy = showLegacyAuditDetail ? slip?.completedBy || record?.completedBy || null : null;
  const appointmentDate = slip?.appointmentDate || record?.appointmentDate || '';
  const slotStartTime = slip?.slotStartTime || record?.slotStartTime || '';
  const slotEndTime = slip?.slotEndTime || record?.slotEndTime || '';
  const reservedSlots = Array.isArray(slip?.reservedSlots) && slip.reservedSlots.length > 0
    ? slip.reservedSlots
    : Array.isArray(record?.reservedSlots) && record.reservedSlots.length > 0
      ? record.reservedSlots
      : [];
  const bookingSource = slip?.bookingSource || record?.bookingSource || 'Public Online Booking';
  const customerName = slip?.customerName || record?.customerName || 'Applicant';
  const mobile = slip?.mobile || record?.mobile || '';
  const existingCustomerId = slip?.existingCustomerId || record?.existingCustomerId || '';
  const referenceNumber = slip?.referenceNumber || record?.referenceNumber || '';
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
  const overrideLabel =
    record?.overrideLabel ||
    (slip as { overrideLabel?: string | null } | null | undefined)?.overrideLabel ||
    (record?.pastSlotOverride ? 'Admin Override / Past Slot' : record?.capacityOverride ? 'Admin Override' : '');
  const overrideReason =
    record?.pastSlotOverrideReason ||
    record?.capacityOverrideReason ||
    (slip as { pastSlotOverrideReason?: string | null } | null | undefined)?.pastSlotOverrideReason ||
    '';

  const snapServices =
    Array.isArray(slip?.appliedServices) && slip.appliedServices.length > 0
      ? slip.appliedServices
      : Array.isArray(record?.appliedServices) && record.appliedServices.length > 0
        ? record.appliedServices
        : null;

  const hasAnnapurnaBundle =
    Boolean(snapServices && snapServices.length > 0) ||
    serviceItems.some((item) =>
      isAnnapurnaServiceCandidate({
        serviceId: item.serviceId,
        serviceCode: item.serviceCode,
        name: item.serviceName,
      })
    ) ||
    (Array.isArray(slip?.familyMembers)
      ? slip.familyMembers.some((m) =>
          (m.services || []).some((s) =>
            isAnnapurnaServiceCandidate({
              serviceId: s.serviceId,
              serviceCode: s.serviceCode,
              name: s.name,
            })
          )
        )
      : false);

  const resolvedRequiredDocs: NormalizedRequiredDocument[] = (() => {
    const snap = Array.isArray(record?.requiredDocuments)
      ? record.requiredDocuments
      : Array.isArray(slip?.requiredDocuments)
        ? slip.requiredDocuments
        : undefined;
    if (Array.isArray(snap)) {
      const normalizedSnap = normalizeRequiredDocuments(snap, { skipDisabled: true });
      if (normalizedSnap.length > 0) return normalizedSnap;
      if (!hasAnnapurnaBundle) return [];
    }
    if (Array.isArray(requiredDocuments) && requiredDocuments.length > 0) {
      return normalizeRequiredDocuments(requiredDocuments, { skipDisabled: true });
    }
    return resolveAppointmentRequiredDocuments({
      serviceRefs: serviceItems.map((item) => ({
        serviceId: item.serviceId,
        serviceCode: item.serviceCode,
        name: item.serviceName,
      })),
      includeAnnapurnaDocs: hasAnnapurnaBundle,
    });
  })();

  const resolvedPaidAmount =
    paidAmount !== undefined && Number.isFinite(paidAmount) ? Math.max(0, paidAmount) : undefined;
  const resolvedBalanceDue =
    balanceDue !== undefined && Number.isFinite(balanceDue)
      ? Math.max(0, balanceDue)
      : resolvedPaidAmount !== undefined
        ? Math.max(0, totalFee - resolvedPaidAmount)
        : undefined;
  const resolvedPaymentStatus = paymentStatus || slip?.paymentStatus || undefined;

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
        actorUserId: bookingSource,
        notes: `Appointment confirmed via ${bookingSource}`,
        at: bookedAt || new Date().toISOString(),
      },
    ];
  })();

  const statusBadgeClass =
    status === 'CANCELLED' || status === 'NO SHOW'
      ? 'border-red-700 bg-red-50 text-red-900'
      : status === 'COMPLETED'
        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
        : status === 'IN PROGRESS' || status === 'SERVING'
          ? 'border-blue-700 bg-blue-50 text-blue-900'
          : 'border-amber-600 bg-amber-50 text-amber-900';

  return (
    <section
      className={`bg-white text-neutral-950 border border-slate-300 rounded-xl ${
        compact ? 'p-3 space-y-2 text-[10px]' : 'p-5 sm:p-7 space-y-5 text-xs'
      } shadow-sm print:shadow-none print:border-neutral-950 print:rounded-none ${className}`}
    >
      {/* Official Unified Header */}
      <header
        className={`flex flex-col sm:flex-row sm:items-start justify-between ${
          compact ? 'gap-2 pb-2' : 'gap-4 pb-4'
        } border-b-2 border-neutral-950`}
      >
        <div className="flex items-start gap-3 min-w-0">
          <ShopLogoContainer
            logoUrl={logoUrl}
            alt="MUN COMPUTER Logo"
            sizeClass={compact ? 'h-9 w-[66px]' : 'h-12 w-[88px] sm:h-14 sm:w-[100px]'}
          />
          <div className="min-w-0">
            <h1
              className={`${
                compact ? 'text-xs' : 'text-base sm:text-lg'
              } font-bold tracking-tight text-neutral-950 uppercase`}
            >
              {MUN_OFFICIAL_SLIP_COMPANY.companyName}
            </h1>
            <p className={`${compact ? 'text-[9px]' : 'text-[11px]'} leading-snug text-neutral-700 mt-0.5`}>
              {MUN_OFFICIAL_SLIP_COMPANY.fullAddress}
            </p>
            <p className={`${compact ? 'text-[9px]' : 'text-[11px]'} font-mono text-neutral-700 mt-0.5`}>
              Mob: {MUN_OFFICIAL_SLIP_COMPANY.mobile} · Email: {MUN_OFFICIAL_SLIP_COMPANY.email}
            </p>
          </div>
        </div>

        <div className="text-left sm:text-right shrink-0">
          <div className="flex sm:justify-end items-center gap-1.5 flex-wrap">
            <span className={`${compact ? 'text-[10px]' : 'text-xs'} font-bold uppercase tracking-wider text-neutral-950`}>
              APPOINTMENT SLIP
            </span>
            {copyLabel && (
              <span className="px-1.5 py-0.5 border border-neutral-950 bg-neutral-100 text-[9px] font-mono font-bold uppercase rounded-sm text-neutral-950">
                {copyLabel}
              </span>
            )}
          </div>
          <div className={`${compact ? 'text-xs mt-0.5' : 'text-sm sm:text-base mt-1'} font-bold font-mono text-neutral-950`}>
            {appointmentId}
          </div>
          <div className={`${compact ? 'text-[9.5px]' : 'text-[11px]'} font-mono font-semibold text-[#0A2E8A]`}>
            Token {tokenNumber}
          </div>
          <div className={`${compact ? 'text-[9px]' : 'text-[11px]'} font-mono text-neutral-600 mt-0.5 tabular-nums`}>
            Date: {formatDateIST(appointmentDate || new Date())} · {financialYear}
          </div>
          <div
            className={`mt-1 inline-block px-2 py-0.5 border ${
              compact ? 'text-[8.5px]' : 'text-[10px]'
            } font-mono font-bold uppercase rounded ${statusBadgeClass}`}
          >
            {status === 'COMPLETED' ? 'COMPLETED ✓' : status}
          </div>
          {status === 'COMPLETED' && completedAt && (
            <div className={`${compact ? 'text-[8px]' : 'text-[9.5px]'} font-mono text-emerald-800 mt-0.5 tabular-nums`}>
              {formatDateTime12hIST(completedAt)}
              {completedBy ? ` · ${completedBy}` : ''}
            </div>
          )}
        </div>
      </header>

      {/* Main 2-Column Details + Services + Centered QR */}
      <div className="space-y-4">
        {/* 2-Column Details Box */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="p-3 rounded-lg border border-slate-200 bg-white">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              Customer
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

          <div className="p-3 rounded-lg border border-slate-200 bg-white">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              Schedule (IST)
            </div>
            <div className="text-sm font-mono font-bold text-neutral-950 mt-0.5 tabular-nums">
              {formatAppointmentDateDDMMYYYY(appointmentDate)} ·{' '}
              {slotEndTime
                ? `${formatSlotRange12h(slotStartTime, slotEndTime)} IST`
                : formatTimeIST(slotStartTime)}
            </div>
            <div className="text-[11px] font-mono text-neutral-600 mt-0.5 tabular-nums">
              {totalDurationMinutes} min · {totalCapacityUnits} slot
              {totalCapacityUnits === 1 ? '' : 's'}
            </div>
            {(record?.previousBookingDate ||
              record?.rescheduledFromDate ||
              slip?.previousBookingDate ||
              slip?.rescheduledFromDate) && (
              <div className="mt-1.5 inline-block px-2 py-0.5 rounded border border-purple-300 bg-purple-50 text-purple-900 font-semibold text-[10px]">
                Rescheduled from{' '}
                {formatAppointmentDateDDMMYYYY(
                  record?.previousBookingDate ||
                    record?.rescheduledFromDate ||
                    slip?.previousBookingDate ||
                    slip?.rescheduledFromDate ||
                    ''
                )}
              </div>
            )}
            {reservedSlots.length > 1 && (
              <div className="flex flex-wrap gap-1 mt-1.5">
                {reservedSlots.map((slot) => (
                  <span
                    key={slot}
                    className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-300 font-mono text-[10px] text-neutral-800"
                  >
                    {formatTime12h(slot)}
                  </span>
                ))}
              </div>
            )}
            {overrideLabel && (
              <div className="mt-1.5 inline-block px-2 py-0.5 rounded border border-amber-500 bg-amber-50 text-amber-900 font-semibold text-[10px]">
                {overrideLabel}
                {showLegacyAuditDetail && overrideReason ? ` — ${overrideReason}` : ''}
              </div>
            )}
            <div className="text-neutral-700 mt-1">{bookingSource}</div>
          </div>
        </div>

        {/* Service / Amount Box */}
        <div className="p-3 rounded-lg border border-slate-200 bg-white space-y-2 print-avoid-break">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
            <span className="font-bold uppercase tracking-wide text-neutral-900">
              Service / Amount ({totalServices})
            </span>
            <span className="font-mono font-bold text-neutral-950 tabular-nums">
              {totalDurationMinutes} min · {totalCapacityUnits} unit
              {totalCapacityUnits === 1 ? '' : 's'} · {formatINR(totalFee)}
            </span>
          </div>
          <div className="divide-y divide-neutral-100">
            {serviceItems.map((item, idx) => {
              const isAnnItem =
                isAnnapurnaServiceCandidate({
                  serviceId: item.serviceId,
                  serviceCode: item.serviceCode,
                  name: item.serviceName,
                }) || (serviceItems.length === 1 && idx === 0 && Boolean(snapServices));
              return (
                <div
                  key={item.itemId || `${item.serviceId || item.serviceCode}-${idx}`}
                  className="py-1.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-neutral-900">
                      {idx + 1}. {item.serviceName}{' '}
                      {isAnnItem && (
                        <span className="ml-1 inline-block px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 font-mono text-[9px] font-bold uppercase text-[#0A2E8A]">
                          Bundle
                        </span>
                      )}{' '}
                      {item.serviceCode && (
                        <span className="font-mono text-[10px] font-normal text-neutral-500">
                          ({item.serviceCode})
                        </span>
                      )}
                    </span>
                    <div className="font-mono text-[10px] text-neutral-500 mt-0.5">
                      Duration: {item.durationSnapshot}m
                    </div>
                  </div>
                  <span className="font-mono font-bold text-[11px] text-neutral-950 tabular-nums shrink-0">
                    {formatINR(Number(item.feeSnapshot || 0))}
                  </span>
                </div>
              );
            })}
          </div>
          {(() => {
            if (!snapServices) return null;
            const snapVer = slip?.configVersion ?? record?.configVersion;
            const snapMinPerPerson = slip?.appliedMinutesPerPerson ?? record?.appliedMinutesPerPerson;
            const snapMembers = slip?.familyMemberCount ?? record?.familyMemberCount ?? 1;
            const snapTasks = slip?.totalTasks ?? record?.totalTasks ?? snapServices.length * snapMembers;
            return (
              <div className="mt-2 pt-2 border-t border-slate-200 bg-slate-50/70 rounded-md p-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-neutral-700">
                  <span className="font-bold uppercase tracking-wide text-[#0A2E8A]">
                    Included Bundled Services{snapVer ? ` · v${snapVer}` : ''}
                  </span>
                  <span>
                    {snapMinPerPerson ? `${snapMinPerPerson}m/person · ` : ''}
                    {snapMembers} member{snapMembers === 1 ? '' : 's'} · {snapTasks} task
                    {snapTasks === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="divide-y divide-slate-200/70 border border-slate-200 rounded bg-white">
                  {snapServices.map((bs) => {
                    const bsFee = typeof bs.fee === 'number' && Number.isFinite(bs.fee) ? bs.fee : 0;
                    return (
                      <div
                        key={bs.key}
                        className="px-2.5 py-1 flex items-center justify-between gap-2 text-[10px] text-neutral-800"
                      >
                        <span className="font-medium min-w-0">
                          • {bs.label}{' '}
                          <span className="font-mono text-neutral-500">
                            ({bs.minutes}m{bs.locked ? ', locked' : ''})
                          </span>
                        </span>
                        <span className="font-mono font-semibold text-neutral-900 tabular-nums shrink-0">
                          {bsFee > 0 ? formatINR(bsFee) : '₹0.00 / Free'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Synced Totals Summary */}
          <div className="mt-2 pt-2 border-t border-slate-300 space-y-1 text-xs font-mono">
            {(hasAnnapurnaBundle ||
              typeof (slip?.serviceFee ?? record?.serviceFee) === 'number' ||
              typeof (slip?.bundleFee ?? record?.bundleFee) === 'number') && (
              <>
                <div className="flex items-center justify-between text-neutral-700">
                  <span className="font-sans">Service Fee</span>
                  <span className="tabular-nums">
                    {Number(slip?.serviceFee ?? record?.serviceFee ?? totalFee) > 0
                      ? formatINR(Number(slip?.serviceFee ?? record?.serviceFee ?? totalFee))
                      : '₹0.00 / Free'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[#0A2E8A]">
                  <span className="font-sans">Bundle Fee</span>
                  <span className="tabular-nums">
                    {Number(slip?.bundleFee ?? record?.bundleFee ?? 0) > 0
                      ? formatINR(Number(slip?.bundleFee ?? record?.bundleFee ?? 0))
                      : '₹0.00 / Free'}
                  </span>
                </div>
              </>
            )}
            <div className="flex items-center justify-between font-bold text-neutral-950">
              <span className="font-sans">Total Amount</span>
              <span className="tabular-nums">
                {totalFee > 0 ? formatINR(totalFee) : '₹0.00 / Free'}
              </span>
            </div>
            {resolvedPaidAmount !== undefined && (
              <div className="flex items-center justify-between text-emerald-800">
                <span className="font-sans">
                  Paid Amount{resolvedPaymentStatus ? ` (${resolvedPaymentStatus})` : ''}
                </span>
                <span className="tabular-nums">{formatINR(resolvedPaidAmount)}</span>
              </div>
            )}
            <div className="flex items-center justify-between font-bold text-neutral-950">
              <span className="font-sans">Due Amount</span>
              <span className="tabular-nums">
                {formatINR(resolvedBalanceDue ?? totalFee)}
              </span>
            </div>
          </div>
          {(() => {
            const members =
              Array.isArray(slip?.familyMembers) && slip.familyMembers.length > 0
                ? slip.familyMembers
                : Array.isArray(record?.familyMembers) && record.familyMembers.length > 0
                  ? record.familyMembers
                  : null;
            if (!members) return null;
            const parentCaseId = slip?.parentCaseId || record?.parentCaseId || appointmentId;
            const memberCount = slip?.familyMemberCount ?? record?.familyMemberCount ?? members.length;
            const totalSubTasks =
              slip?.totalSubServiceTasks ??
              record?.totalSubServiceTasks ??
              members.reduce((sum, m) => sum + Number(m.tasksCount || 0), 0);
            const totalDur =
              slip?.totalDurationMinutes ??
              record?.totalDurationMinutes ??
              members.reduce((sum, m) => sum + Number(m.durationMinutes || 0), 0);
            return (
              <div className="mt-2 pt-2 border-t border-slate-200 bg-blue-50/50 rounded-md p-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-neutral-800">
                  <span className="font-bold uppercase tracking-wide text-[#0A2E8A]">
                    Family Multi-Slot Breakdown · {parentCaseId}
                  </span>
                  <span>
                    {memberCount} member{memberCount === 1 ? '' : 's'} · {totalSubTasks} task
                    {totalSubTasks === 1 ? '' : 's'} · {totalDur} min
                  </span>
                </div>
                <div className="text-[10px] text-neutral-700">
                  Primary Applicant: <strong>{customerName}</strong>
                </div>
                <div className="divide-y divide-slate-200/80 border border-slate-200 rounded bg-white">
                  {members.map((m) => (
                    <div
                      key={m.subCaseId}
                      className="px-2 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px]"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-bold text-[#0A2E8A]">{m.subCaseId}</span>{' '}
                        <span className="font-semibold text-neutral-900">{m.name}</span>{' '}
                        <span className="text-neutral-500">({m.relation})</span>
                        <div className="text-neutral-600">
                          {m.services.map((s) => `${s.name} (v${s.configVersion}, ${s.minutes}m)`).join(', ')}
                        </div>
                      </div>
                      <div className="font-mono text-right text-neutral-700 shrink-0">
                        {m.slotLabel || (m.slotStartTime ? formatTime12h(m.slotStartTime) : '—')}
                        <div>
                          {m.tasksCount} task{m.tasksCount === 1 ? '' : 's'} · {m.durationMinutes}m
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>

        {/* Documents to Bring (Snapshot-first, Info-Only, All Services) */}
        {resolvedRequiredDocs.length > 0 && (
          <div
            className={`${compact ? 'p-2 space-y-1' : 'p-3 space-y-1.5'} rounded-lg border border-amber-300 bg-amber-50/75 print-avoid-break`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <div className={`font-bold uppercase tracking-wide ${compact ? 'text-[9.5px]' : 'text-[11px]'} text-amber-950`}>
                Documents to Bring{hasAnnapurnaBundle ? ' — Annapurna Yojana' : ''}
              </div>
              <div className={`${compact ? 'text-[8.5px]' : 'text-[10px]'} font-medium text-amber-900`}>
                অ্যাপয়েন্টমেন্টের সময় নিয়ে আসবেন
              </div>
            </div>
            <ul className={`grid grid-cols-1 sm:grid-cols-2 ${compact ? 'gap-x-3 gap-y-0.5 text-[9px]' : 'gap-x-4 gap-y-1.5 text-[11px]'} text-amber-950`}>
              {resolvedRequiredDocs.map((docItem, idx) => (
                <li
                  key={`${docItem.docKey || docItem.label}-${idx}`}
                  className="flex flex-col leading-snug"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold">• {docItem.label}</span>
                    <span
                      className={`font-mono font-bold uppercase px-1 py-0 rounded border ${
                        compact ? 'text-[7.5px]' : 'text-[9px]'
                      } ${
                        docItem.required
                          ? 'border-[#0D2A6C]/40 bg-[#0D2A6C]/10 text-[#0D2A6C]'
                          : 'border-slate-300 bg-white text-slate-700'
                      }`}
                    >
                      {docItem.required ? 'Mandatory' : 'Optional'}
                    </span>
                  </div>
                  {docItem.instructions && (
                    <span className={`${compact ? 'text-[8px]' : 'text-[10px]'} text-amber-900/90 pl-2.5`}>
                      {docItem.instructions}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Mandatory 10-Minute Early Arrival Notice (ALL Appointments) */}
        <div className="p-3 rounded-lg border border-neutral-900 bg-slate-50 text-xs text-neutral-950 print-avoid-break">
          <div className="font-bold uppercase tracking-wide text-[10px] text-neutral-700 mb-0.5">
            Important Instruction
          </div>
          <p className="font-semibold">{MANDATORY_EARLY_ARRIVAL_NOTICE}</p>
        </div>

        {/* Centered QR Code Box */}
        <div className="flex justify-center print-avoid-break">
          <div
            data-qr-box="true"
            data-qr-state={qrDataUrl ? 'ready' : 'loading'}
            className={`text-center ${
              compact ? 'p-2 min-w-[120px]' : 'p-4 min-w-[200px]'
            } border border-slate-200 rounded-lg bg-slate-50/40 print-avoid-break`}
          >
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR code for ${appointmentId}`}
                data-qr-ready="true"
                className={`${
                  compact ? 'h-16 w-16' : 'h-32 w-32'
                } mx-auto bg-white p-1 border border-slate-200 rounded`}
              />
            ) : (
              <div
                className={`${
                  compact ? 'h-16 w-16 text-[9px]' : 'h-32 w-32 text-[11px]'
                } mx-auto bg-slate-100 border border-slate-200 rounded flex items-center justify-center text-slate-400`}
              >
                QR Loading...
              </div>
            )}
            <div className={`${compact ? 'text-[9px] mt-1' : 'text-[11px] mt-2'} font-mono font-semibold text-neutral-700`}>
              {appointmentId}
            </div>
          </div>
        </div>
      </div>

      {/* Footer: Audit History (omitted in compact 2-copy A4 mode so both copies fit on 1 page) */}
      {compact ? (
        <div className="pt-1.5 border-t border-slate-300 flex items-center justify-between text-[9px] text-neutral-600">
          <span>{bookingSource}</span>
          <span className="font-semibold text-neutral-900">
            {copyLabel === 'OFFICE COPY' ? 'Office Copy · Counter Signature' : 'Customer Copy · Authorised Signatory'}
          </span>
        </div>
      ) : (
        <footer className="pt-3 border-t border-slate-200 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="font-bold text-neutral-900">
              Audit History{' '}
              <span className="text-[11px] font-normal text-neutral-500">
                ({bookingSource})
              </span>
            </div>
            {auditLoading && (
              <span className="text-[11px] text-neutral-500">Loading audit logs...</span>
            )}
          </div>
          <div className="max-h-52 overflow-y-auto print:max-h-none print:overflow-visible divide-y divide-neutral-100 border border-slate-200 rounded-md">
            {resolvedAuditEntries.map((ev, idx) => (
              <div
                key={ev.key || `${ev.action}-${idx}`}
                className="p-2.5 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <span className="font-mono font-bold text-neutral-900">{ev.action}</span>
                  {ev.actorUserId && (
                    <>
                      {' '}
                      by <span className="font-mono text-neutral-700">{ev.actorUserId}</span>
                    </>
                  )}
                  {ev.actorRole && (
                    <span className="text-[10px] text-neutral-500"> ({ev.actorRole})</span>
                  )}
                  {ev.reason && <div className="text-neutral-700 mt-0.5">Reason: {ev.reason}</div>}
                  {ev.notes && <div className="text-neutral-600 mt-0.5">{ev.notes}</div>}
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
      )}
    </section>
  );
};
