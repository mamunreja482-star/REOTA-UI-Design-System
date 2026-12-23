import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  formatSlotRange12h,
  formatTime12h,
  synthesizeAppointmentServiceItems,
} from '../../shared/appointmentHelpers';
import {
  ThermalLineItemInput,
  planThermalSlipPages,
} from '../../shared/thermalSlipPlanner';
import { BRAND, resolveBrandLogoUrl } from '../assets/brand';
import type {
  AppointmentConfirmationSlip,
  AppointmentRecord,
} from '../services/appointmentApi';
import {
  formatAppointmentDateDDMMYYYY,
  formatDateIST,
} from '../services/formatters';
import { resolveQrTargetUrl } from './AppointmentConfirmationSlipCard';

export const HOIN_RECEIPT_COMPANY = {
  name: 'MUN COMPUTER',
  address:
    'Village Mamudpur (Chowmatha More), P.O. Juginda, P.S. Domkal, Murshidabad, WB - 742406',
  mobile: '+91 8101352105',
} as const;

export const HOIN_APPOINTMENT_ARRIVAL_NOTE =
  'Please arrive 10 minutes before your scheduled time.';

export const HOIN_INVOICE_FOOTER_NOTE =
  'Please verify your receipt details before leaving the counter. Digital service charges are non-refundable once processed.';

export interface HoinRequiredDocLike {
  name?: string;
  label?: string;
  docKey?: string;
  enabled?: boolean;
}

export interface HoinServiceCatalogEntry {
  serviceId?: string;
  id?: string | number;
  serviceCode?: string;
  service_code?: string;
  name?: string;
  requiredDocuments?: Array<string | HoinRequiredDocLike> | null;
}

export interface Hoin58ServiceLine {
  serviceId?: string;
  name: string;
  code?: string;
  qty?: number;
  amount?: number;
  sublabel?: string;
  requiredDocuments?: Array<string | HoinRequiredDocLike>;
}

export interface Hoin58FamilyMemberRow {
  memberIndex: number;
  subCaseId?: string;
  name: string;
  relation?: string;
  slotLabel?: string;
  servicesSummary?: string;
}

export interface Hoin58ThermalReceiptProps {
  /** Document type controls title box, schedule block, totals label, and footer note. */
  type: 'APPOINTMENT' | 'INVOICE';
  /** Primary document ID: MAP-... / MC-AT-... for appointments, MINV-... / MCR-... for invoices. */
  documentId: string;
  /** Optional queue token (e.g. T-001). */
  tokenNumber?: string;
  /** Status badge text (e.g. CONFIRMED, PAID, PARTIAL / DUE). */
  statusLabel: string;
  /** Formatted or raw date string; rendered as DD/MM/YYYY. */
  date?: string | Date | null;
  /** Customer display name. */
  customerName: string;
  /** Customer mobile number. */
  customerPhone?: string;
  /** Customer ID (MCC-... / MC-CU-...). */
  customerId?: string;
  /** Reference number (MCR-... / MC-RC-...). */
  referenceNo?: string;
  /** Appointment schedule date (rendered as DD-MM-YYYY). */
  scheduleDate?: string | Date | null;
  /** Appointment start - end range (e.g. 10:00 AM - 10:30 AM). */
  scheduleTimeRange?: string;
  /** Slot start times (used when type === 'APPOINTMENT'). */
  slots?: string[];
  /** Duration text (e.g. "30m"). */
  durationLabel?: string;
  /** Total slot/service capacity units. */
  unitsCount?: number;
  /** Service line items — every item is printed cleanly without silent truncation. */
  services: Hoin58ServiceLine[];
  /** Optional family member rows (all members preserved with -M1..-MN subCaseIds and slots). */
  familyMembers?: Hoin58FamilyMemberRow[];
  /** Optional family summary line (e.g. "4 Members · 16 Tasks · 200m"). */
  familySummaryLine?: string;
  /**
   * Required documents strictly derived from booked services.
   * When omitted or empty, no hardcoded document list is printed.
   */
  requiredDocs?: string[];
  /** Total / Grand Total amount in INR. */
  totalAmount: number;
  /** Optional discount amount (shown if > 0). */
  discountAmount?: number;
  /** Payment mode (e.g. Cash, UPI, Card). */
  paymentMode?: string;
  /** Amount already paid (invoices or linked appointment ledger). */
  paidAmount?: number;
  /** Remaining balance due (invoices or linked appointment ledger). */
  balanceDue?: number;
  /** Optional payment status label for appointment slips with linked ledger payments. */
  paymentStatus?: string;
  /** Promised payment date for partial/due invoices. */
  duePromiseDate?: string | Date | null;
  /** Staff ID who booked/issued the document. */
  staffId?: string;
  /** Date string for Booked by / Issued by footer line. */
  issuedDate?: string | Date | null;
  /** Optional custom QR payload (URL or document ID). */
  qrValue?: string;
  /** Optional shop logo URL (defaults to canonical MUN COMPUTER logo). */
  logoUrl?: string | null;
  /** Optional shop header overrides (defaults to official MUN COMPUTER address & mobile). */
  companyName?: string;
  companyAddress?: string;
  companyMobile?: string;
}

type QrState = 'loading' | 'ready' | 'error';

function formatSlashDate(input?: string | Date | null): string {
  if (!input) return formatDateIST(new Date());
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (isoDateOnly) return `${isoDateOnly[3]}/${isoDateOnly[2]}/${isoDateOnly[1]}`;
    const dashDate = /^(\d{2})-(\d{2})-(\d{4})$/.exec(trimmed);
    if (dashDate) return `${dashDate[1]}/${dashDate[2]}/${dashDate[3]}`;
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
  }
  return formatDateIST(input);
}

function formatINRCompact(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const isWhole = Math.abs(safe - Math.round(safe)) < 0.005;
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function normalizeDocEntry(entry: string | HoinRequiredDocLike | null | undefined): string {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  if (entry.enabled === false) return '';
  return String(entry.label || entry.name || '').trim();
}

/**
 * Extracts a unique, ordered Required Docs list strictly from the booked services
 * and optional catalog entries. Never invents or hardcodes default documents.
 */
export function extractRequiredDocsFromServices(params: {
  serviceRefs: Array<{
    serviceId?: string;
    serviceCode?: string;
    requiredDocuments?: Array<string | HoinRequiredDocLike> | null;
  }>;
  servicesCatalog?: HoinServiceCatalogEntry[] | null;
}): string[] {
  const { serviceRefs, servicesCatalog } = params;
  const byKey = new Map<string, HoinServiceCatalogEntry>();
  if (Array.isArray(servicesCatalog)) {
    for (const svc of servicesCatalog) {
      for (const rawKey of [svc.serviceId, svc.id, svc.serviceCode, svc.service_code]) {
        const k = String(rawKey || '').trim().toLowerCase();
        if (k) byKey.set(k, svc);
      }
    }
  }

  const seen = new Set<string>();
  const docs: string[] = [];
  const pushDoc = (raw: string | HoinRequiredDocLike | null | undefined) => {
    const label = normalizeDocEntry(raw);
    if (!label) return;
    const norm = label.toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    docs.push(label);
  };

  for (const ref of serviceRefs || []) {
    if (Array.isArray(ref.requiredDocuments)) {
      for (const d of ref.requiredDocuments) pushDoc(d);
    }
    const idKey = String(ref.serviceId || '').trim().toLowerCase();
    const codeKey = String(ref.serviceCode || '').trim().toLowerCase();
    const catalogMatch = (idKey && byKey.get(idKey)) || (codeKey && byKey.get(codeKey)) || undefined;
    if (catalogMatch && Array.isArray(catalogMatch.requiredDocuments)) {
      for (const d of catalogMatch.requiredDocuments) pushDoc(d);
    }
  }

  return docs;
}

function useHoinQr(qrText: string): { qr: string; state: QrState } {
  const [qr, setQr] = useState('');
  const [state, setState] = useState<QrState>(qrText ? 'loading' : 'error');

  useEffect(() => {
    let active = true;
    const text = String(qrText || '').trim();
    if (!text) {
      setQr('');
      setState('error');
      return () => {
        active = false;
      };
    }
    setState('loading');
    QRCode.toDataURL(text, { width: 208, margin: 0, errorCorrectionLevel: 'M' })
      .then((url) => {
        if (!active) return;
        setQr(url);
        setState('ready');
      })
      .catch(() => {
        if (!active) return;
        setQr('');
        setState('error');
      });
    return () => {
      active = false;
    };
  }, [qrText]);

  return { qr, state };
}

/**
 * Pure helper to map an AppointmentConfirmationSlip / AppointmentRecord
 * into props for the unified <Hoin58ThermalReceipt /> (including family
 * booking rows, linked ledger balances, and dynamic Required Docs).
 */
export function buildHoinAppointmentReceiptProps(params: {
  slip?: AppointmentConfirmationSlip | null;
  record?: AppointmentRecord | null;
  expectedAppUrl?: string;
  staffId?: string;
  paidAmount?: number;
  balanceDue?: number;
  paymentStatus?: string;
  servicesCatalog?: HoinServiceCatalogEntry[] | null;
}): Hoin58ThermalReceiptProps | null {
  const {
    slip,
    record,
    expectedAppUrl,
    staffId,
    paidAmount,
    balanceDue,
    paymentStatus,
    servicesCatalog,
  } = params;
  const src = slip || record;
  if (!src) return null;

  const documentId = src.parentCaseId || src.appointmentId || '';
  const serviceItems =
    Array.isArray(slip?.serviceItems) && slip.serviceItems.length > 0
      ? slip.serviceItems
      : record
        ? synthesizeAppointmentServiceItems(record)
        : [
            {
              serviceId: (src as { serviceId?: string }).serviceId || '',
              serviceName: src.serviceName || 'Service',
              serviceCode: src.serviceCode || '',
              feeSnapshot: Number(src.totalFee ?? src.estimatedCharge ?? 0),
              durationSnapshot: Number(src.totalDurationMinutes ?? src.slotDurationMinutes ?? 15),
              capacityUnits: Number(src.totalCapacityUnits ?? 1),
            },
          ];

  const services: Hoin58ServiceLine[] = serviceItems.map((item) => ({
    serviceId: item.serviceId || undefined,
    name: item.serviceName || 'Service',
    code: item.serviceCode || undefined,
    amount: Number(item.feeSnapshot || 0),
  }));

  const rawSlots =
    Array.isArray(slip?.reservedSlots) && slip.reservedSlots.length > 0
      ? slip.reservedSlots
      : Array.isArray(record?.reservedSlots) && record.reservedSlots.length > 0
        ? record.reservedSlots
        : src.slotStartTime
          ? [src.slotStartTime]
          : [];

  const formattedSlots = rawSlots.map((slot) => formatTime12h(slot));
  const timeRange =
    src.slotStartTime && src.slotEndTime
      ? formatSlotRange12h(src.slotStartTime, src.slotEndTime)
      : slip?.slotRangeIst
        ? slip.slotRangeIst.replace(/\s*IST$/i, '').trim()
        : formatTime12h(src.slotStartTime || '');

  const durationMinutes = Number(
    src.totalDurationMinutes ??
      src.slotDurationMinutes ??
      serviceItems.reduce((sum, i) => sum + Number(i.durationSnapshot || 15), 0)
  );
  const unitsCount = Number(
    src.totalCapacityUnits ??
      src.requiredSlots ??
      Math.max(1, serviceItems.reduce((sum, i) => sum + Number(i.capacityUnits || 1), 0))
  );
  const totalAmount = Number(
    src.totalFee ??
      src.estimatedCharge ??
      services.reduce((sum, s) => sum + Number(s.amount || 0), 0)
  );

  const rawFamily = Array.isArray(src.familyMembers) ? src.familyMembers : [];
  const isFamily = src.familyMode === 'FAMILY' || rawFamily.length > 1;
  const familyMembers: Hoin58FamilyMemberRow[] | undefined =
    isFamily && rawFamily.length > 0
      ? rawFamily.map((m) => ({
          memberIndex: m.memberIndex,
          subCaseId: m.subCaseId,
          name: m.name,
          relation: m.relation,
          slotLabel:
            m.slotStartTime && m.slotEndTime
              ? formatSlotRange12h(m.slotStartTime, m.slotEndTime)
              : m.slotLabel,
          servicesSummary: (m.services || []).map((s) => s.name).join(', '),
        }))
      : undefined;

  const familySummaryLine =
    isFamily && rawFamily.length > 0
      ? `${rawFamily.length || src.familyMemberCount || 1} Members · ${
          src.totalSubServiceTasks ?? src.requiredSlots ?? 1
        } Tasks · ${src.totalDurationMinutes ?? src.slotDurationMinutes ?? durationMinutes}m`
      : undefined;

  // Collect Required Docs strictly from ALL booked services (single + family member services)
  const docRefs: Array<{
    serviceId?: string;
    serviceCode?: string;
    requiredDocuments?: Array<string | HoinRequiredDocLike> | null;
  }> = serviceItems.map((i) => ({
    serviceId: i.serviceId,
    serviceCode: i.serviceCode,
    requiredDocuments: (i as { requiredDocuments?: Array<string | HoinRequiredDocLike> })
      .requiredDocuments,
  }));
  for (const m of rawFamily) {
    for (const s of m.services || []) {
      docRefs.push({
        serviceId: s.serviceId,
        serviceCode: s.serviceCode,
      });
    }
  }
  const requiredDocs = extractRequiredDocsFromServices({
    serviceRefs: docRefs,
    servicesCatalog,
  });

  const bookedAt = slip?.bookedAt || record?.createdAt || src.appointmentDate || new Date();
  const resolvedStaff =
    staffId ||
    record?.assignedStaffId ||
    slip?.bookingSource ||
    record?.bookingSource ||
    'Online';

  const qrValue = resolveQrTargetUrl(src.qrPayload || '', documentId, expectedAppUrl);

  return {
    type: 'APPOINTMENT',
    documentId,
    tokenNumber: src.tokenNumber || undefined,
    statusLabel: String(src.status || 'CONFIRMED').toUpperCase(),
    date: bookedAt,
    customerName: src.customerName || 'Applicant',
    customerPhone: src.mobile || undefined,
    customerId: src.existingCustomerId || undefined,
    referenceNo: src.referenceNumber || undefined,
    scheduleDate: src.appointmentDate,
    scheduleTimeRange: timeRange,
    slots: formattedSlots,
    durationLabel: `${durationMinutes}m`,
    unitsCount,
    services,
    familyMembers,
    familySummaryLine,
    requiredDocs,
    totalAmount,
    paidAmount,
    balanceDue,
    paymentStatus,
    staffId: resolvedStaff,
    issuedDate: bookedAt,
    qrValue,
    logoUrl: slip?.company?.logoUrl || null,
  };
}

/**
 * Single unified HOIN POS 58 (58mm × 100mm max per page, 48mm printable width)
 * monochrome thermal receipt & appointment slip component.
 *
 * Guarantees:
 * - Zero silent cut-off: never drops services, family members, Bengali text,
 *   Token, Total, Paid, Balance Due, Required Docs, or QR.
 * - Adaptive layout via planThermalSlipPages: normal -> compact (smaller QR)
 *   -> clean multi-page 100mm slips (`1/K`..`K/K`) with Totals, Token & QR on the final slip.
 * - Dynamic Required Docs derived strictly from booked services (never hardcoded).
 */
export const Hoin58ThermalReceipt: React.FC<Hoin58ThermalReceiptProps> = ({
  type,
  documentId,
  tokenNumber,
  statusLabel,
  date,
  customerName,
  customerPhone,
  customerId,
  referenceNo,
  scheduleDate,
  scheduleTimeRange,
  slots,
  durationLabel,
  unitsCount,
  services,
  familyMembers,
  familySummaryLine,
  requiredDocs,
  totalAmount,
  discountAmount = 0,
  paymentMode = 'Cash',
  paidAmount,
  balanceDue,
  paymentStatus,
  duePromiseDate,
  staffId,
  issuedDate,
  qrValue,
  logoUrl,
  companyName = HOIN_RECEIPT_COMPANY.name,
  companyAddress = HOIN_RECEIPT_COMPANY.address,
  companyMobile = HOIN_RECEIPT_COMPANY.mobile,
}) => {
  const effectiveQr = String(qrValue || documentId || '').trim();
  const { qr, state: qrState } = useHoinQr(effectiveQr);
  const [logoError, setLogoError] = useState(false);

  const effectiveLogo = resolveBrandLogoUrl(logoUrl, BRAND.logoPath);
  useEffect(() => {
    setLogoError(false);
  }, [effectiveLogo]);

  const dateSlash = formatSlashDate(date);
  const issuedDateSlash = formatSlashDate(issuedDate || date);
  const scheduleDateDash = scheduleDate ? formatAppointmentDateDDMMYYYY(scheduleDate) : '';
  const normalizedStatus = String(statusLabel || (type === 'APPOINTMENT' ? 'CONFIRMED' : 'PAID'))
    .trim()
    .toUpperCase();

  const resolvedPaid =
    paidAmount !== undefined && Number.isFinite(paidAmount) ? Math.max(0, paidAmount) : undefined;
  const resolvedDue =
    balanceDue !== undefined && Number.isFinite(balanceDue)
      ? Math.max(0, balanceDue)
      : resolvedPaid !== undefined
        ? Math.max(0, totalAmount - resolvedPaid)
        : type === 'INVOICE'
          ? 0
          : undefined;

  const isPaidInvoice =
    type === 'INVOICE' &&
    (resolvedDue ?? 0) <= 0.005 &&
    !normalizedStatus.includes('PARTIAL') &&
    !normalizedStatus.includes('DUE') &&
    !normalizedStatus.includes('UNPAID');

  const displayBadge =
    type === 'INVOICE'
      ? isPaidInvoice
        ? 'PAID'
        : normalizedStatus.includes('PARTIAL') || (resolvedPaid ?? 0) > 0
          ? 'PARTIAL / DUE'
          : 'DUE'
      : normalizedStatus;

  const isFamily = Array.isArray(familyMembers) && familyMembers.length > 1;
  const cleanRequiredDocs = useMemo(
    () =>
      Array.from(
        new Set(
          (requiredDocs || [])
            .map((d) => String(d || '').trim())
            .filter(Boolean)
        )
      ),
    [requiredDocs]
  );

  // Convert family member rows or service line items into planner rows without dropping anything.
  const plannerItems = useMemo<ThermalLineItemInput[]>(() => {
    if (type === 'APPOINTMENT' && isFamily && familyMembers) {
      return familyMembers.map((m) => ({
        key: m.subCaseId || `M${m.memberIndex}`,
        label: `M${m.memberIndex}: ${m.name}${m.relation ? ` (${m.relation})` : ''}`,
        sublabel: [m.subCaseId, m.servicesSummary, m.slotLabel].filter(Boolean).join(' | '),
      }));
    }
    return services.map((svc, idx) => ({
      key: `${svc.code || svc.name}-${idx}`,
      label: `${idx + 1}. ${svc.qty && svc.qty > 1 ? `${svc.qty}x ` : ''}${svc.name}`,
      sublabel: svc.code ? `(${svc.code})` : svc.sublabel,
      amount: svc.amount !== undefined ? Number(svc.amount || 0) : undefined,
    }));
  }, [type, isFamily, familyMembers, services]);

  const extraMetaLines = useMemo(() => {
    const lines: string[] = [];
    if (customerId) lines.push(`CID: ${customerId}`);
    if (referenceNo) lines.push(`REF: ${referenceNo}`);
    if (type === 'APPOINTMENT') {
      if (scheduleDateDash || scheduleTimeRange) {
        lines.push(`SCHEDULE (IST): ${scheduleDateDash}${scheduleDateDash && scheduleTimeRange ? ' | ' : ''}${scheduleTimeRange || ''}`);
      }
      if (slots && slots.length > 0) {
        lines.push(`Slots (${slots.length}): ${slots.join(', ')}`);
      }
      if (familySummaryLine) lines.push(familySummaryLine);
    }
    return lines;
  }, [customerId, referenceNo, type, scheduleDateDash, scheduleTimeRange, slots, familySummaryLine]);

  const footerNoteLines = useMemo(() => {
    const lines: string[] = [];
    if (type === 'APPOINTMENT') {
      lines.push(HOIN_APPOINTMENT_ARRIVAL_NOTE);
      if (cleanRequiredDocs.length > 0) {
        lines.push(`Required Docs: ${cleanRequiredDocs.join(', ')}.`);
      }
    } else {
      if (!isPaidInvoice) {
        lines.push(`Payment Mode: ${paymentMode}`);
        lines.push(`Due Promise Date: ${duePromiseDate ? formatSlashDate(duePromiseDate) : '—'}`);
      }
      lines.push(HOIN_INVOICE_FOOTER_NOTE);
    }
    return lines;
  }, [type, cleanRequiredDocs, isPaidInvoice, paymentMode, duePromiseDate]);

  const plan = useMemo(
    () =>
      planThermalSlipPages({
        items: plannerItems,
        customerName: `${customerName}${customerPhone ? ` (${customerPhone})` : ''}`,
        extraMetaLines,
        footerNoteLines,
        hasDiscount: discountAmount > 0 || (resolvedPaid !== undefined && type === 'APPOINTMENT'),
      }),
    [
      plannerItems,
      customerName,
      customerPhone,
      extraMetaLines,
      footerNoteLines,
      discountAmount,
      resolvedPaid,
      type,
    ]
  );

  const serviceCount = services.length;
  const serviceUnitLabel = serviceCount === 1 ? '1 Service' : `${serviceCount} Services`;
  const effectiveUnits = unitsCount ?? Math.max(1, serviceCount);
  const footerActorLabel = type === 'APPOINTMENT' ? 'Booked by' : 'Issued by';
  const idPrefix = type === 'APPOINTMENT' ? 'ID' : 'INV';

  return (
    <div
      className="hoin-receipt-stack"
      data-hoin-receipt="true"
      data-hoin-type={type}
      data-thermal-max-length="100mm"
      data-thermal-density={plan.density}
      data-thermal-pages={plan.pages.length}
      data-qr-box="true"
      data-qr-state={qrState}
    >
      {plan.pages.map((page) => {
        const isCompact = page.density === 'compact';
        const qrPx = page.qrSizeMm <= 14 ? 44 : 52;
        return (
          <div
            key={page.pageIndex}
            className={`hoin-receipt hoin-receipt-page${isCompact ? ' hoin-compact' : ''}`}
            data-thermal-page={page.pageIndex}
            data-thermal-total-pages={page.totalPages}
          >
            {page.showHeaderMeta ? (
              <>
                {/* 1. Centered Monochrome Header */}
                <div className="hoin-header">
                  {!logoError && effectiveLogo ? (
                    <img
                      src={effectiveLogo}
                      alt="MUN COMPUTER Logo"
                      className="hoin-logo"
                      referrerPolicy="no-referrer"
                      onError={() => setLogoError(true)}
                    />
                  ) : (
                    <svg viewBox="0 0 36 36" className="hoin-logo" aria-hidden="true">
                      <rect x="2" y="2" width="32" height="32" rx="4" fill="#000000" />
                      <path
                        d="M8 25V11h4.2l5.8 8.2L23.8 11H28v14h-4v-7.5L18 25l-6-7.5V25H8z"
                        fill="#FFFFFF"
                      />
                    </svg>
                  )}
                  <div className="hoin-brand-name">{companyName}</div>
                  <div className="hoin-address">{companyAddress}</div>
                  <div className="hoin-mobile">Mob: {companyMobile}</div>
                </div>

                <div className="hoin-dashed-sep" />

                {/* 2. Title Box */}
                <div className="hoin-title-box">
                  {type === 'APPOINTMENT'
                    ? isFamily
                      ? 'FAMILY APPOINTMENT'
                      : 'APPOINTMENT SLIP'
                    : 'SERVICE INVOICE'}
                  {page.totalPages > 1 ? ` (${page.pageIndex}/${page.totalPages})` : ''}
                </div>

                {/* 3. Metadata Rows */}
                <div className="hoin-meta-block">
                  <div className="hoin-break-all">
                    {idPrefix}: {documentId}
                  </div>
                  <div className="hoin-flex-row">
                    <span>Token: {tokenNumber || '—'}</span>
                    <span className="hoin-status-badge">{displayBadge}</span>
                  </div>
                  <div>Date: {dateSlash}</div>
                </div>

                <div className="hoin-dashed-sep" />

                {/* 4. Customer Block */}
                <div className="hoin-customer-block">
                  <div className="hoin-wrap-text">
                    CUSTOMER: {customerName}
                    {customerPhone ? ` (${customerPhone})` : ''}
                  </div>
                  {customerId && <div className="hoin-break-all">CID: {customerId}</div>}
                  {referenceNo && <div className="hoin-break-all">REF: {referenceNo}</div>}
                </div>

                {/* 5. Conditional Schedule Block (Appointment Slip only) */}
                {type === 'APPOINTMENT' &&
                  (scheduleDateDash || scheduleTimeRange || (slots && slots.length > 0)) && (
                    <>
                      <div className="hoin-dashed-sep" />
                      <div className="hoin-schedule-block">
                        <div className="hoin-bold">SCHEDULE (IST):</div>
                        <div>
                          {scheduleDateDash}
                          {scheduleDateDash && scheduleTimeRange ? ' | ' : ''}
                          {scheduleTimeRange || ''}
                        </div>
                        {slots && slots.length > 0 && (
                          <div className="hoin-wrap-text">
                            Slots ({slots.length}): {slots.join(', ')}
                          </div>
                        )}
                        {familySummaryLine && (
                          <div className="hoin-bold hoin-wrap-text">{familySummaryLine}</div>
                        )}
                      </div>
                    </>
                  )}
              </>
            ) : (
              <div className="hoin-cont-header">
                <span className="hoin-bold hoin-break-all">
                  {companyName} · {documentId}
                </span>
                <span className="hoin-bold hoin-nowrap">
                  {page.pageIndex}/{page.totalPages}
                </span>
              </div>
            )}

            {/* 6. Service / Family Member Table */}
            {page.items.length > 0 && (
              <>
                <div className="hoin-table-header">
                  <span>{type === 'APPOINTMENT' && isFamily ? 'MEMBER / SLOT' : 'SERVICE'}</span>
                  <span className="hoin-nowrap">
                    {type === 'APPOINTMENT' && isFamily ? '' : 'AMT'}
                  </span>
                </div>

                <div className="hoin-table-body">
                  {page.items.map((item, idx) => (
                    <div key={item.key || idx} className="hoin-service-row">
                      <div className="hoin-flex-between-top">
                        <span className="hoin-service-name">{item.label}</span>
                        {item.amount !== undefined && (
                          <span className="hoin-service-amt">
                            {formatINRCompact(item.amount)}
                          </span>
                        )}
                      </div>
                      {item.sublabel && <div className="hoin-service-code">{item.sublabel}</div>}
                    </div>
                  ))}
                </div>
              </>
            )}

            {!page.isLastPage && (
              <div className="hoin-cont-footer">
                Cont. on slip {page.pageIndex + 1}/{page.totalPages} →
              </div>
            )}

            {/* 7. Totals & Payment Summary (always on final slip) */}
            {page.showTotals && (
              <>
                <div className="hoin-solid-sep" />
                {page.totalPages > 1 && (
                  <div className="hoin-flex-row hoin-bold hoin-meta-block">
                    <span>Token: {tokenNumber || '—'}</span>
                    <span>{dateSlash}</span>
                  </div>
                )}

                {type === 'APPOINTMENT' ? (
                  <div className="hoin-totals-block">
                    <div className="hoin-flex-between-top hoin-bold hoin-total-row">
                      <span>
                        TOTAL ({durationLabel || `${effectiveUnits * 15}m`} | {effectiveUnits}{' '}
                        {effectiveUnits === 1 ? 'unit' : 'units'}):
                      </span>
                      <span className="hoin-nowrap">{formatINRCompact(totalAmount)}</span>
                    </div>
                    {resolvedPaid !== undefined && (
                      <div className="hoin-flex-row">
                        <span>Paid{paymentStatus ? ` (${paymentStatus})` : ''}</span>
                        <span className="hoin-nowrap">{formatINRCompact(resolvedPaid)}</span>
                      </div>
                    )}
                    {resolvedDue !== undefined && (
                      <div className="hoin-flex-row hoin-bold">
                        <span>Balance Due</span>
                        <span className="hoin-nowrap">{formatINRCompact(resolvedDue)}</span>
                      </div>
                    )}
                    <div className="hoin-dashed-sep" />
                    <div className="hoin-instructions">
                      <div className="hoin-bold hoin-center">IMPORTANT INSTRUCTIONS</div>
                      <div>{HOIN_APPOINTMENT_ARRIVAL_NOTE}</div>
                      {cleanRequiredDocs.length > 0 && (
                        <div>Required Docs: {cleanRequiredDocs.join(', ')}.</div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="hoin-totals-block">
                    {discountAmount > 0 && (
                      <div className="hoin-flex-row">
                        <span>Discount:</span>
                        <span className="hoin-nowrap">-{formatINRCompact(discountAmount)}</span>
                      </div>
                    )}
                    <div className="hoin-flex-between-top hoin-bold hoin-total-row">
                      <span>GRAND TOTAL ({serviceUnitLabel}):</span>
                      <span className="hoin-nowrap">{formatINRCompact(totalAmount)}</span>
                    </div>

                    {isPaidInvoice ? (
                      <div className="hoin-payment-line">
                        Payment: {paymentMode} | Status: PAID
                      </div>
                    ) : (
                      <div className="hoin-partial-rows">
                        <div className="hoin-flex-row">
                          <span>Payment Mode</span>
                          <span className="hoin-nowrap">{paymentMode}</span>
                        </div>
                        <div className="hoin-flex-row">
                          <span>Paid Amount</span>
                          <span className="hoin-nowrap">{formatINRCompact(resolvedPaid ?? 0)}</span>
                        </div>
                        <div className="hoin-flex-row hoin-bold">
                          <span>Balance Due</span>
                          <span className="hoin-nowrap">{formatINRCompact(resolvedDue ?? 0)}</span>
                        </div>
                        <div className="hoin-flex-row">
                          <span>Due Promise Date</span>
                          <span className="hoin-nowrap">
                            {duePromiseDate ? formatSlashDate(duePromiseDate) : '—'}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="hoin-dashed-sep" />
                    <div className="hoin-note">{HOIN_INVOICE_FOOTER_NOTE}</div>
                  </div>
                )}
              </>
            )}

            {/* 8. Footer & Scannable QR Code (always on final slip) */}
            {page.showQr && (
              <>
                <div className="hoin-dashed-sep" />
                <div className="hoin-footer">
                  {qrState === 'ready' && qr && (
                    <img
                      src={qr}
                      alt="Verification QR"
                      className={qrPx <= 44 ? 'hoin-qr-img hoin-qr-compact' : 'hoin-qr-img'}
                      width={qrPx}
                      height={qrPx}
                    />
                  )}
                  <div className="hoin-qr-id">{documentId}</div>
                  <div className="hoin-issued-by">
                    {footerActorLabel}: {staffId || 'Counter'} ({issuedDateSlash})
                  </div>
                  <div className="hoin-thanks">*** Thank You for Visiting ***</div>
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
};
