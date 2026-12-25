import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  formatSlotRange12h,
  formatTime12h,
  MANDATORY_EARLY_ARRIVAL_NOTICE,
  synthesizeAppointmentServiceItems,
} from '../../../shared/appointmentHelpers';
import {
  ANNAPURNA_REQUIRED_DOCUMENTS,
  isAnnapurnaServiceCandidate,
} from '../../../shared/annapurnaTypes';
import { BRAND, resolveBrandLogoUrl } from '../../assets/brand';
import type {
  AppointmentConfirmationSlip,
  AppointmentRecord,
} from '../../services/appointmentApi';
import {
  formatAppointmentDateDDMMYYYY,
  formatDateIST,
} from '../../services/formatters';
import { resolveQrTargetUrl } from '../AppointmentConfirmationSlipCard';

export const THERMAL_RECEIPT_COMPANY = {
  name: 'MUN COMPUTER',
  addressLines: [
    'Village Mamudpur (Chowmatha More),',
    'P.O. Juginda, P.S. Domkal,',
    'Murshidabad, WB - 742406',
  ],
  address:
    'Village Mamudpur (Chowmatha More), P.O. Juginda, P.S. Domkal, Murshidabad, WB - 742406',
  phone: '+91 8101352105',
} as const;

export const THERMAL_APPOINTMENT_ARRIVAL_NOTE = MANDATORY_EARLY_ARRIVAL_NOTICE;

export const THERMAL_INVOICE_FOOTER_NOTE =
  'Please verify your receipt details before leaving the counter. Digital service charges are non-refundable once processed.';

export interface ThermalRequiredDocLike {
  name?: string;
  label?: string;
  docKey?: string;
  enabled?: boolean;
}

export interface ThermalServiceCatalogEntry {
  serviceId?: string;
  id?: string | number;
  serviceCode?: string;
  service_code?: string;
  name?: string;
  requiredDocuments?: Array<string | ThermalRequiredDocLike> | null;
}

export interface ThermalReceiptHeader {
  logoUrl?: string | null;
  name: string;
  address: string;
  addressLines?: readonly string[];
  phone: string;
}

export interface ThermalReceiptCustomer {
  name: string;
  mobile?: string;
  id?: string;
  referenceNo?: string;
}

export interface ThermalReceiptBundleItem {
  label: string;
  minutes?: number;
  fee?: number;
  locked?: boolean;
}

export interface ThermalReceiptItem {
  serviceId?: string;
  name: string;
  code?: string;
  version?: string;
  qty: number;
  rate: number;
  sublabel?: string;
  bundleItems?: ThermalReceiptBundleItem[];
  requiredDocuments?: Array<string | ThermalRequiredDocLike>;
}

export interface ThermalReceiptTotals {
  subtotal: number;
  discount?: number;
  netPayable: number;
  paid?: number;
  balanceDue?: number;
  paymentMode?: string;
  paymentStatus?: string;
}

export interface ThermalReceiptSchedule {
  date?: string | Date | null;
  timeRange?: string;
  slots?: string[];
  durationLabel?: string;
  unitsCount?: number;
}

export interface ThermalReceiptFamilyMember {
  memberIndex: number;
  subCaseId?: string;
  name: string;
  relation?: string;
  slotLabel?: string;
  servicesSummary?: string;
}

export interface ThermalReceipt58Props {
  /** Optional explicit document kind; otherwise inferred from docTitle/schedule. */
  type?: 'APPOINTMENT' | 'INVOICE' | 'ACKNOWLEDGEMENT';
  /** Header overrides (defaults to official MUN COMPUTER logo, address & mobile). */
  header?: Partial<ThermalReceiptHeader>;
  /** Boxed receipt title (e.g., "SERVICE INVOICE", "APPOINTMENT SLIP", "APPLICATION ACKNOWLEDGEMENT"). */
  docTitle: string;
  /** Primary document ID: MINV-..., MCR-..., MAP-..., MC-AT-..., etc. */
  id: string;
  /** Optional receipt number shown alongside ID. */
  receiptNo?: string;
  /** Optional queue token number (e.g. T-001). */
  token?: string;
  /** Formatted or raw date string; rendered as DD/MM/YYYY. */
  date?: string | Date | null;
  /** Status badge label (e.g. CONFIRMED, PAID, PARTIAL / DUE, DUE). */
  status: string;
  /** Customer identity block. */
  customer: ThermalReceiptCustomer;
  /** Service / bill line items — every item is printed cleanly without truncation. */
  items: ThermalReceiptItem[];
  /** Monetary totals and payment summary. */
  totals: ThermalReceiptTotals;
  /** Optional appointment schedule and slot details. */
  schedule?: ThermalReceiptSchedule;
  /** Optional family booking rows (-M1..-MN subCaseIds and slots). */
  familyMembers?: ThermalReceiptFamilyMember[];
  /** Optional family summary line (e.g. "4 Members · 16 Tasks · 40m"). */
  familySummaryLine?: string;
  /** Required documents strictly derived from booked services (never hardcoded). */
  requiredDocs?: string[];
  /** Promised payment date — rendered ONLY when balanceDue > 0.005. */
  duePromiseDate?: string | Date | null;
  /** Optional footer note override. */
  note?: string;
  /** QR code payload (URL or document ID). */
  qrValue: string;
  /** Staff ID / actor who booked or issued the document. */
  staffId: string;
  /** Optional issued date override for the footer actor line. */
  issuedDate?: string | Date | null;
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
  return `₹${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function normalizeDocEntry(entry: string | ThermalRequiredDocLike | null | undefined): string {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  if (entry.enabled === false) return '';
  return String(entry.label || entry.name || '').trim();
}

/**
 * Extracts a unique, ordered Required Docs list strictly from booked services
 * and optional catalog entries. Never invents or hardcodes default documents.
 */
export function extractRequiredDocsFromServices(params: {
  serviceRefs: Array<{
    serviceId?: string;
    serviceCode?: string;
    name?: string;
    requiredDocuments?: Array<string | ThermalRequiredDocLike> | null;
  }>;
  servicesCatalog?: ThermalServiceCatalogEntry[] | null;
  includeAnnapurnaDocs?: boolean;
}): string[] {
  const { serviceRefs, servicesCatalog, includeAnnapurnaDocs } = params;
  const byKey = new Map<string, ThermalServiceCatalogEntry>();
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
  const pushDoc = (raw: string | ThermalRequiredDocLike | null | undefined) => {
    const label = normalizeDocEntry(raw);
    if (!label) return;
    const norm = label.toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    docs.push(label);
  };

  let isAnnapurnaBundle = Boolean(includeAnnapurnaDocs);
  for (const ref of serviceRefs || []) {
    if (
      !isAnnapurnaBundle &&
      isAnnapurnaServiceCandidate({
        serviceId: ref.serviceId,
        serviceCode: ref.serviceCode,
        name: ref.name,
      })
    ) {
      isAnnapurnaBundle = true;
    }
    if (Array.isArray(ref.requiredDocuments)) {
      for (const d of ref.requiredDocuments) pushDoc(d);
    }
    const idKey = String(ref.serviceId || '').trim().toLowerCase();
    const codeKey = String(ref.serviceCode || '').trim().toLowerCase();
    const catalogMatch = (idKey && byKey.get(idKey)) || (codeKey && byKey.get(codeKey)) || undefined;
    if (catalogMatch) {
      if (
        !isAnnapurnaBundle &&
        isAnnapurnaServiceCandidate({
          serviceId: catalogMatch.serviceId || (catalogMatch.id !== undefined ? String(catalogMatch.id) : undefined),
          serviceCode: catalogMatch.serviceCode || catalogMatch.service_code,
          name: catalogMatch.name,
        })
      ) {
        isAnnapurnaBundle = true;
      }
      if (Array.isArray(catalogMatch.requiredDocuments)) {
        for (const d of catalogMatch.requiredDocuments) pushDoc(d);
      }
    }
  }

  if (isAnnapurnaBundle) {
    for (const d of ANNAPURNA_REQUIRED_DOCUMENTS) pushDoc(d);
  }

  return docs;
}

function useThermalQr(qrText: string): { qr: string; state: QrState } {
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
 * Pure helper mapping an AppointmentConfirmationSlip / AppointmentRecord into
 * standardized ThermalReceipt58Props (preserving schedule, slots, family booking
 * rows, dynamic Required Docs, service codes, and scoped linked ledger totals).
 */
export function buildThermalAppointmentReceiptProps(params: {
  slip?: AppointmentConfirmationSlip | null;
  record?: AppointmentRecord | null;
  expectedAppUrl?: string;
  staffId?: string;
  paidAmount?: number;
  balanceDue?: number;
  paymentStatus?: string;
  servicesCatalog?: ThermalServiceCatalogEntry[] | null;
}): ThermalReceipt58Props | null {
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

  const appliedBundleServices =
    Array.isArray(slip?.appliedServices) && slip.appliedServices.length > 0
      ? slip.appliedServices
      : Array.isArray(record?.appliedServices) && record.appliedServices.length > 0
        ? record.appliedServices
        : [];
  const hasAnnapurnaBundle =
    appliedBundleServices.length > 0 ||
    serviceItems.some((item) =>
      isAnnapurnaServiceCandidate({
        serviceId: item.serviceId,
        serviceCode: item.serviceCode,
        name: item.serviceName,
      })
    );

  const mappedBundleItems: ThermalReceiptBundleItem[] | undefined =
    appliedBundleServices.length > 0
      ? appliedBundleServices.map((bs) => ({
          label: bs.label,
          minutes: bs.minutes,
          fee: bs.fee,
          locked: bs.locked,
        }))
      : undefined;

  const items: ThermalReceiptItem[] = serviceItems.map((item, idx) => {
    const isAnnItem =
      isAnnapurnaServiceCandidate({
        serviceId: item.serviceId,
        serviceCode: item.serviceCode,
        name: item.serviceName,
      }) || (serviceItems.length === 1 && idx === 0 && Boolean(mappedBundleItems));
    return {
      serviceId: item.serviceId || undefined,
      name: item.serviceName || 'Service',
      code: item.serviceCode || undefined,
      qty: 1,
      rate: Number(item.feeSnapshot || 0),
      ...(isAnnItem && mappedBundleItems ? { bundleItems: mappedBundleItems } : {}),
    };
  });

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
      items.reduce((sum, s) => sum + Number(s.rate || 0) * Math.max(1, s.qty || 1), 0)
  );

  const rawFamily = Array.isArray(src.familyMembers) ? src.familyMembers : [];
  const isFamily = src.familyMode === 'FAMILY' || rawFamily.length > 1;
  const familyMembers: ThermalReceiptFamilyMember[] | undefined =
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

  const docRefs: Array<{
    serviceId?: string;
    serviceCode?: string;
    name?: string;
    requiredDocuments?: Array<string | ThermalRequiredDocLike> | null;
  }> = serviceItems.map((i) => ({
    serviceId: i.serviceId,
    serviceCode: i.serviceCode,
    name: i.serviceName,
    requiredDocuments: (i as { requiredDocuments?: Array<string | ThermalRequiredDocLike> })
      .requiredDocuments,
  }));
  for (const m of rawFamily) {
    for (const s of m.services || []) {
      docRefs.push({
        serviceId: s.serviceId,
        serviceCode: s.serviceCode,
        name: s.name,
      });
    }
  }
  const snapDocs = Array.isArray(record?.requiredDocuments)
    ? record.requiredDocuments
    : Array.isArray(slip?.requiredDocuments)
      ? slip.requiredDocuments
      : null;
  const requiredDocs =
    snapDocs && snapDocs.length > 0
      ? snapDocs
          .map((d) => (typeof d === 'string' ? d.trim() : d && d.enabled !== false ? String(d.label || '').trim() : ''))
          .filter(Boolean)
      : extractRequiredDocsFromServices({
          serviceRefs: docRefs,
          servicesCatalog,
          includeAnnapurnaDocs: hasAnnapurnaBundle,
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
    header: {
      logoUrl: slip?.company?.logoUrl || null,
      name: THERMAL_RECEIPT_COMPANY.name,
      address: THERMAL_RECEIPT_COMPANY.address,
      phone: THERMAL_RECEIPT_COMPANY.phone,
    },
    docTitle: isFamily ? 'FAMILY APPOINTMENT' : 'APPOINTMENT SLIP',
    id: documentId,
    token: src.tokenNumber || undefined,
    date: bookedAt,
    status: String(src.status || 'CONFIRMED').toUpperCase(),
    customer: {
      name: src.customerName || 'Applicant',
      mobile: src.mobile || undefined,
      id: src.existingCustomerId || undefined,
      referenceNo: src.referenceNumber || undefined,
    },
    items,
    totals: {
      subtotal: totalAmount,
      netPayable: totalAmount,
      paid: paidAmount,
      balanceDue,
      paymentStatus,
    },
    schedule: {
      date: src.appointmentDate,
      timeRange,
      slots: formattedSlots,
      durationLabel: `${durationMinutes}m`,
      unitsCount,
    },
    familyMembers,
    familySummaryLine,
    requiredDocs,
    qrValue,
    staffId: resolvedStaff,
    issuedDate: bookedAt,
  };
}

/**
 * Unified, reusable HOIN POS 58 (58mm roll / 48mm printable width, 120mm target height)
 * monochrome thermal receipt component across all MUN COMPUTER ERP modules.
 *
 * Guarantees:
 * - Zero silent truncation: never drops services, family members, Bengali text,
 *   Token, Totals, Paid, Balance Due, Required Docs, or QR.
 * - No position: fixed, no max-height, and no overflow: hidden.
 * - Dynamic Required Docs derived strictly from booked services (never hardcoded).
 * - Due Promise Date renders ONLY when balanceDue > 0.
 * - Shared width, font sizes, and logo size across Appointment Slips, Invoices,
 *   and Application Acknowledgements.
 */
export const ThermalReceipt58: React.FC<ThermalReceipt58Props> = ({
  type,
  header,
  docTitle,
  id,
  receiptNo,
  token,
  date,
  status,
  customer,
  items,
  totals,
  schedule,
  familyMembers,
  familySummaryLine,
  requiredDocs,
  duePromiseDate,
  note,
  qrValue,
  staffId,
  issuedDate,
}) => {
  const effectiveType: 'APPOINTMENT' | 'INVOICE' | 'ACKNOWLEDGEMENT' =
    type ||
    (/APPOINTMENT/i.test(docTitle)
      ? 'APPOINTMENT'
      : /ACKNOWLEDGEMENT/i.test(docTitle)
        ? 'ACKNOWLEDGEMENT'
        : 'INVOICE');
  const isAppointment = effectiveType === 'APPOINTMENT';

  const effectiveQr = String(qrValue || id || '').trim();
  const { qr, state: qrState } = useThermalQr(effectiveQr);
  const [logoError, setLogoError] = useState(false);
  const effectiveLogo = resolveBrandLogoUrl(header?.logoUrl, BRAND.logoPath);
  useEffect(() => {
    setLogoError(false);
  }, [effectiveLogo]);

  const companyName = header?.name || THERMAL_RECEIPT_COMPANY.name;
  const companyAddress = header?.address || THERMAL_RECEIPT_COMPANY.address;
  const companyAddressLines = header?.addressLines || (
    companyAddress === THERMAL_RECEIPT_COMPANY.address
      ? THERMAL_RECEIPT_COMPANY.addressLines
      : undefined
  );
  const companyPhone = header?.phone || THERMAL_RECEIPT_COMPANY.phone;

  const dateSlash = formatSlashDate(date);
  const issuedDateSlash = formatSlashDate(issuedDate || date);
  const scheduleDateDash = schedule?.date ? formatAppointmentDateDDMMYYYY(schedule.date) : '';
  const normalizedStatus = String(status || (isAppointment ? 'CONFIRMED' : 'PAID'))
    .trim()
    .toUpperCase();

  const discountAmount = Number(totals.discount || 0);
  const netPayable = Number(totals.netPayable ?? totals.subtotal ?? 0);
  const subtotalAmount = Number(totals.subtotal ?? netPayable + discountAmount);
  const resolvedPaid =
    totals.paid !== undefined && Number.isFinite(totals.paid) ? Math.max(0, totals.paid) : undefined;
  const resolvedDue =
    totals.balanceDue !== undefined && Number.isFinite(totals.balanceDue)
      ? Math.max(0, totals.balanceDue)
      : resolvedPaid !== undefined
        ? Math.max(0, netPayable - resolvedPaid)
        : !isAppointment
          ? 0
          : undefined;

  const isPaidDoc =
    !isAppointment &&
    (resolvedDue ?? 0) <= 0.005 &&
    !normalizedStatus.includes('PARTIAL') &&
    !normalizedStatus.includes('DUE') &&
    !normalizedStatus.includes('UNPAID');

  const displayStatusBadge = isAppointment
    ? normalizedStatus
    : isPaidDoc
      ? 'PAID'
      : normalizedStatus.includes('PARTIAL') || (resolvedPaid ?? 0) > 0
        ? 'PARTIAL'
        : 'DUE';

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

  const displayItems = useMemo(() => {
    if (isAppointment && isFamily && familyMembers) {
      return familyMembers.map((m) => ({
        key: m.subCaseId || `M${m.memberIndex}`,
        label: `M${m.memberIndex}: ${m.name}${m.relation ? ` (${m.relation})` : ''}`,
        sublabel: [m.subCaseId, m.servicesSummary, m.slotLabel].filter(Boolean).join(' | '),
        amount: undefined as number | undefined,
        bundleItems: undefined as ThermalReceiptBundleItem[] | undefined,
      }));
    }
    return items.map((item, idx) => {
      const qty = Math.max(1, Number(item.qty || 1));
      const lineTotal = Number(item.rate || 0) * qty;
      const metaParts: string[] = [];
      if (item.code) metaParts.push(item.code);
      if (item.version) metaParts.push(item.version);
      const sublabel = metaParts.length > 0 ? `(${metaParts.join(' · ')})` : item.sublabel;
      return {
        key: `${item.code || item.name}-${idx}`,
        label: `${idx + 1}. ${qty > 1 ? `${qty}x ` : ''}${item.name}`,
        sublabel,
        amount: Number.isFinite(lineTotal) ? lineTotal : undefined,
        bundleItems: item.bundleItems,
      };
    });
  }, [isAppointment, isFamily, familyMembers, items]);

  const estimatedTextChars = useMemo(() => {
    let chars = (customer.name || '').length;
    for (const item of displayItems) {
      chars += (item.label || '').length + (item.sublabel || '').length;
    }
    return chars;
  }, [customer.name, displayItems]);

  const useTightSpacing =
    displayItems.length > 5 ||
    (isFamily && (familyMembers?.length || 0) > 2) ||
    cleanRequiredDocs.length > 3 ||
    estimatedTextChars > 240;

  const qrPx = useTightSpacing ? 40 : 56;
  const serviceCount = items.length;
  const serviceUnitLabel = serviceCount === 1 ? '1 Service' : `${serviceCount} Services`;
  const effectiveUnits = schedule?.unitsCount ?? Math.max(1, serviceCount);
  const footerActorLabel = isAppointment ? 'Booked by' : 'Issued by';
  const idPrefix = isAppointment ? 'ID' : 'INV';
  const resolvedNote =
    note !== undefined
      ? note
      : isAppointment
        ? THERMAL_APPOINTMENT_ARRIVAL_NOTE
        : THERMAL_INVOICE_FOOTER_NOTE;

  return (
    <div
      className="thermal-receipt-stack"
      data-thermal-receipt="true"
      data-thermal-type={effectiveType}
      data-thermal-size="58mmxauto"
      data-thermal-tight={useTightSpacing ? 'true' : 'false'}
      data-qr-box="true"
      data-qr-state={qrState}
    >
      <div
        className={`printable-receipt print-thermal-58 thermal-receipt${useTightSpacing ? ' thermal-tight' : ''}`}
      >
        <hr className="thermal-divider" />

        {/* 1. Centered Monochrome Header (Logo + Address + Mobile) */}
        <div className="thermal-header">
          {!logoError && effectiveLogo ? (
            <img
              src={effectiveLogo}
              alt={`${companyName} Logo`}
              className="thermal-logo"
              data-thermal-logo="true"
              referrerPolicy="no-referrer"
              onError={() => setLogoError(true)}
            />
          ) : (
            <svg viewBox="0 0 36 36" className="thermal-logo" data-thermal-logo="true" aria-hidden="true">
              <rect x="2" y="2" width="32" height="32" rx="4" fill="#000000" />
              <path
                d="M8 25V11h4.2l5.8 8.2L23.8 11H28v14h-4v-7.5L18 25l-6-7.5V25H8z"
                fill="#FFFFFF"
              />
            </svg>
          )}
          <div className="thermal-brand-name">{companyName}</div>
          <div className="thermal-address">
            {companyAddressLines
              ? companyAddressLines.map((line, i) => <div key={i}>{line}</div>)
              : companyAddress}
          </div>
          <div className="thermal-mobile">Mob: {companyPhone}</div>
        </div>

        <hr className="thermal-divider" />

        {/* 2. Boxed Title & Metadata */}
        <div className="thermal-title-box">{docTitle}</div>

        <div className="thermal-meta-block">
          <div className="thermal-break-all">
            {idPrefix}: {id}
          </div>
          {receiptNo && receiptNo !== id && (
            <div className="thermal-break-all">RCP: {receiptNo}</div>
          )}
          <div className="thermal-flex-row">
            <span>Token: {token || '—'}</span>
            <span className="thermal-status-badge">{displayStatusBadge}</span>
          </div>
          <div>Date: {dateSlash}</div>
        </div>

        <hr className="thermal-divider" />

        {/* 3. Customer Block */}
        <div className="thermal-customer-block">
          <div className="thermal-wrap-text">CUSTOMER: {customer.name}</div>
          {customer.mobile && <div>({customer.mobile})</div>}
          {customer.id && <div className="thermal-break-all">CID: {customer.id}</div>}
          {customer.referenceNo && (
            <div className="thermal-break-all">REF: {customer.referenceNo}</div>
          )}
        </div>

        {/* 4. Conditional Schedule Block (Appointment Slip only) */}
        {isAppointment &&
          (scheduleDateDash ||
            schedule?.timeRange ||
            (schedule?.slots && schedule.slots.length > 0)) && (
            <>
              <hr className="thermal-divider" />
              <div className="thermal-schedule-block">
                <div className="thermal-bold">SCHEDULE (IST):</div>
                <div>
                  {scheduleDateDash}
                  {scheduleDateDash && schedule?.timeRange ? ' | ' : ''}
                  {schedule?.timeRange || ''}
                </div>
                {schedule?.slots && schedule.slots.length > 0 && (
                  <div className="thermal-wrap-text">
                    Slots ({schedule.slots.length}): {schedule.slots.join(', ')}
                  </div>
                )}
                {familySummaryLine && (
                  <div className="thermal-bold thermal-wrap-text">{familySummaryLine}</div>
                )}
              </div>
            </>
          )}

        {/* 5. Service / Family Member Table */}
        {displayItems.length > 0 && (
          <>
            <hr className="thermal-divider" />
            <div className="thermal-flex-row thermal-bold thermal-col-header">
              <span>{isAppointment && isFamily ? 'MEMBER / SLOT' : 'SERVICE / AMOUNT'}</span>
              <span className="thermal-nowrap">{isAppointment && isFamily ? '' : 'AMT'}</span>
            </div>

            <div className="thermal-table-body">
              {displayItems.map((item, idx) => (
                <div key={item.key || idx} className="thermal-service-row">
                  <div className="thermal-flex-between-top">
                    <span className="thermal-service-name">{item.label}</span>
                    {item.amount !== undefined && (
                      <span className="thermal-service-amt">{formatINRCompact(item.amount)}</span>
                    )}
                  </div>
                  {item.sublabel && <div className="thermal-service-code">{item.sublabel}</div>}
                  {item.bundleItems && item.bundleItems.length > 0 && (
                    <div className="thermal-service-code thermal-bundle-items">
                      {item.bundleItems.map((bi, bIdx) => {
                        const hasFee =
                          typeof bi.fee === 'number' && Number.isFinite(bi.fee) && bi.fee > 0;
                        return (
                          <div key={`${bi.label}-${bIdx}`} className="thermal-flex-between-top">
                            <span className="thermal-wrap-text">
                              • {bi.label}
                              {bi.minutes ? ` (${bi.minutes}m)` : ''}
                            </span>
                            {hasFee && (
                              <span className="thermal-nowrap">{formatINRCompact(bi.fee!)}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {/* 6. Totals & Payment Summary */}
        <hr className="thermal-divider" />

        {isAppointment ? (
          <div className="thermal-totals-block">
            <div className="thermal-flex-between-top thermal-bold thermal-total-row">
              <span>
                TOTAL ({schedule?.durationLabel || `${effectiveUnits * 15}m`} | {effectiveUnits}{' '}
                {effectiveUnits === 1 ? 'unit' : 'units'}):
              </span>
              <span className="thermal-nowrap">{formatINRCompact(netPayable)}</span>
            </div>
            {resolvedPaid !== undefined && (
              <div className="thermal-flex-row">
                <span>Paid{totals.paymentStatus ? ` (${totals.paymentStatus})` : ''}</span>
                <span className="thermal-nowrap">{formatINRCompact(resolvedPaid)}</span>
              </div>
            )}
            {resolvedDue !== undefined && (
              <div className="thermal-flex-row thermal-bold">
                <span>Balance Due</span>
                <span className="thermal-nowrap">{formatINRCompact(resolvedDue)}</span>
              </div>
            )}
            <hr className="thermal-divider" />
            <div className="thermal-instructions">
              <div className="thermal-bold thermal-center">IMPORTANT INSTRUCTIONS</div>
              {resolvedNote && <div>{resolvedNote}</div>}
              {cleanRequiredDocs.length > 0 && (
                <div>Required Docs: {cleanRequiredDocs.join(', ')}.</div>
              )}
            </div>
          </div>
        ) : (
          <div className="thermal-totals-block">
            {discountAmount > 0 && (
              <>
                <div className="thermal-flex-row">
                  <span>Subtotal:</span>
                  <span className="thermal-nowrap">{formatINRCompact(subtotalAmount)}</span>
                </div>
                <div className="thermal-flex-row">
                  <span>Discount:</span>
                  <span className="thermal-nowrap">-{formatINRCompact(discountAmount)}</span>
                </div>
              </>
            )}
            <div className="thermal-flex-between-top thermal-bold thermal-total-row">
              <span>GRAND TOTAL ({serviceUnitLabel}):</span>
              <span className="thermal-nowrap">{formatINRCompact(netPayable)}</span>
            </div>
            <div className="thermal-partial-rows">
              <div>Payment Mode: {totals.paymentMode || 'Cash'}</div>
              <div>
                Paid Amount: {formatINRCompact(resolvedPaid ?? (isPaidDoc ? netPayable : 0))}
              </div>
              <div className="thermal-bold">Balance Due: {formatINRCompact(resolvedDue ?? 0)}</div>
              {(resolvedDue ?? 0) > 0.005 && (
                <div>Due Promise Date: {duePromiseDate ? formatSlashDate(duePromiseDate) : '—'}</div>
              )}
            </div>

            {resolvedNote && (
              <>
                <hr className="thermal-divider" />
                <div className="thermal-note">{resolvedNote}</div>
              </>
            )}
          </div>
        )}

        {/* 7. Footer (QR + ID + Actor + Thank You) */}
        <hr className="thermal-divider" />
        <div className="thermal-footer">
          {qrState === 'ready' && qr && (
            <img
              src={qr}
              alt="Verification QR"
              className="thermal-qr-img"
              data-thermal-qr="true"
              width={qrPx}
              height={qrPx}
            />
          )}
          <div className="thermal-qr-id">{id}</div>
          <div className="thermal-issued-by">
            {footerActorLabel}: {staffId || 'Counter'} ({issuedDateSlash})
          </div>
          <div className="thermal-thanks">*** Thank You for Visiting ***</div>
        </div>
        <hr className="thermal-divider" />
      </div>
    </div>
  );
};
