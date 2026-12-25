import React, { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';

export interface LpgCustomerLabelInput {
  customerId?: string | null;
  fullName?: string | null;
  name?: string | null;
  careOf?: string | null;
  fatherOrHusbandName?: string | null;
  mobile?: string | null;
  village?: string | null;
  blockMunicipality?: string | null;
  district?: string | null;
  pinCode?: string | null;
  consumerNumber?: string | null;
  lpgProfile?: {
    consumerNumber?: string | null;
  } | null;
}

export const LPG_PAGE_SIZE_OPTIONS = [10, 50, 100] as const;
export type LpgPageSize = (typeof LPG_PAGE_SIZE_OPTIONS)[number];

function cleanPart(value?: string | null): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function resolveLpgConsumerNo(customer?: LpgCustomerLabelInput | null): string {
  if (!customer) return '';
  return cleanPart(customer.consumerNumber || customer.lpgProfile?.consumerNumber || '');
}

export function formatLpgCustomerAddress(customer?: LpgCustomerLabelInput | null): string {
  if (!customer) return '';
  const parts = [
    cleanPart(customer.village),
    cleanPart(customer.blockMunicipality),
    cleanPart(customer.district),
    cleanPart(customer.pinCode),
  ].filter(Boolean);
  return parts.join(', ');
}

/**
 * Formats the standard MUN COMPUTER ERP LPG customer label:
 * "{crmCustomerId} · {fullName} (C/O {careOf}) · {mobile} · {village}, {block/municipality}, {district}, {pin}"
 * Strictly omits empty parts so there are never orphan separators, empty brackets, or stray commas.
 */
export function formatLpgCustomerLabel(customer?: LpgCustomerLabelInput | null): string {
  if (!customer) return '';
  const crmId = cleanPart(customer.customerId);
  const fullName = cleanPart(customer.fullName || customer.name);
  const careOf = cleanPart(customer.careOf || customer.fatherOrHusbandName);
  const mobile = cleanPart(customer.mobile);
  const address = formatLpgCustomerAddress(customer);

  const nameSegment = fullName
    ? careOf
      ? `${fullName} (C/O ${careOf})`
      : fullName
    : careOf
      ? `C/O ${careOf}`
      : '';

  return [crmId, nameSegment, mobile, address].filter(Boolean).join(' · ');
}

/**
 * Case-insensitive search across CRM ID, name, mobile, PIN, and Consumer No.
 */
export function matchesLpgCustomerQuery(
  customer: LpgCustomerLabelInput,
  query: string,
  extraConsumerNo?: string | null
): boolean {
  const needle = cleanPart(query).toLowerCase();
  if (!needle) return true;
  const haystacks = [
    customer.customerId,
    customer.fullName,
    customer.name,
    customer.mobile,
    customer.pinCode,
    customer.consumerNumber,
    customer.lpgProfile?.consumerNumber,
    extraConsumerNo,
  ];
  return haystacks.some((val) => cleanPart(val).toLowerCase().includes(needle));
}

export function computeLpgPageSlice<T>(
  items: readonly T[],
  page: number,
  pageSize: LpgPageSize = 10
): {
  total: number;
  pageSize: LpgPageSize;
  page: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  slice: T[];
} {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.max(1, Math.min(Math.trunc(page) || 1, totalPages));
  const startIndex = (safePage - 1) * pageSize;
  const slice = items.slice(startIndex, startIndex + pageSize);
  const endIndex = total === 0 ? 0 : startIndex + slice.length;
  return { total, pageSize, page: safePage, totalPages, startIndex, endIndex, slice };
}

export function useLpgPagination<T>(items: readonly T[], defaultPageSize: LpgPageSize = 10) {
  const [pageSize, setPageSizeState] = useState<LpgPageSize>(defaultPageSize);
  const [page, setPage] = useState(1);

  const result = useMemo(
    () => computeLpgPageSlice(items, page, pageSize),
    [items, page, pageSize]
  );

  useEffect(() => {
    if (page !== result.page) {
      setPage(result.page);
    }
  }, [page, result.page]);

  const setPageSize = (next: LpgPageSize) => {
    setPageSizeState(next);
    setPage(1);
  };

  return {
    ...result,
    setPage,
    setPageSize,
    resetPage: () => setPage(1),
  };
}

interface LpgCustomerLabelProps {
  customer?: LpgCustomerLabelInput | null;
  consumerNumber?: string | null;
  compact?: boolean;
  className?: string;
}

export const LpgCustomerLabel: React.FC<LpgCustomerLabelProps> = ({
  customer,
  consumerNumber,
  compact = false,
  className = '',
}) => {
  const label = formatLpgCustomerLabel(customer);
  const badgeNo = cleanPart(consumerNumber || resolveLpgConsumerNo(customer));
  if (!label && !badgeNo) {
    return <span className={`text-slate-400 ${className}`.trim()}>—</span>;
  }
  return (
    <span
      className={`inline-flex flex-wrap items-center gap-1.5 min-w-0 max-w-full ${
        compact ? 'text-[11px] leading-snug' : 'text-xs leading-snug'
      } ${className}`.trim()}
    >
      {label && (
        <span className="break-words [overflow-wrap:anywhere] text-slate-800 dark:text-slate-100">
          {label}
        </span>
      )}
      {badgeNo && (
        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[10px] font-mono font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap shrink-0">
          Consumer: {badgeNo}
        </span>
      )}
    </span>
  );
};

interface LpgCustomerSelectorProps {
  id?: string;
  customers: LpgCustomerLabelInput[];
  value: string;
  onChange: (customerId: string) => void;
  consumerNoByCustomerId?: Map<string, string>;
  placeholder?: string;
  className?: string;
}

export const LpgCustomerSelector: React.FC<LpgCustomerSelectorProps> = ({
  id = 'lpg-shared-customer-search',
  customers,
  value,
  onChange,
  consumerNoByCustomerId,
  placeholder = 'Search by CRM ID, name, mobile, PIN, or Consumer No...',
  className = '',
}) => {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    return customers.filter((c) => {
      const cid = cleanPart(c.customerId);
      const extraConsumer = cid ? consumerNoByCustomerId?.get(cid) : undefined;
      return matchesLpgCustomerQuery(c, query, extraConsumer);
    });
  }, [customers, query, consumerNoByCustomerId]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => cleanPart(c.customerId) === cleanPart(value)) || null,
    [customers, value]
  );

  return (
    <div className={`space-y-1.5 min-w-0 ${className}`.trim()}>
      <div className="relative">
        <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          id={id}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          className="w-full h-9 pl-8 pr-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-600"
        />
      </div>
      <select
        aria-label="Select matching CRM customer"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-9 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-600"
      >
        <option value="">Select Customer ({filtered.length} matching)</option>
        {filtered.map((c) => {
          const cid = cleanPart(c.customerId);
          const extraNo = cid ? consumerNoByCustomerId?.get(cid) : undefined;
          const badge = cleanPart(extraNo || resolveLpgConsumerNo(c));
          const text = formatLpgCustomerLabel(c);
          return (
            <option key={cid || text} value={cid}>
              {badge ? `${text} [Consumer: ${badge}]` : text}
            </option>
          );
        })}
      </select>
      {selectedCustomer && (
        <div className="px-2.5 py-1.5 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
          <LpgCustomerLabel
            customer={selectedCustomer}
            consumerNumber={
              selectedCustomer.customerId
                ? consumerNoByCustomerId?.get(cleanPart(selectedCustomer.customerId))
                : undefined
            }
            compact
          />
        </div>
      )}
    </div>
  );
};

interface LpgTableToolbarProps {
  idPrefix: string;
  pageSize: LpgPageSize;
  onPageSizeChange: (next: LpgPageSize) => void;
  page: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  total: number;
  onPageChange: (next: number) => void;
  rightSlot?: React.ReactNode;
}

export const LpgTableToolbar: React.FC<LpgTableToolbarProps> = ({
  idPrefix,
  pageSize,
  onPageSizeChange,
  page,
  totalPages,
  startIndex,
  endIndex,
  total,
  onPageChange,
  rightSlot,
}) => {
  return (
    <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${idPrefix}-show-select`} className="text-slate-600 dark:text-slate-300 font-medium">
          Show
        </label>
        <select
          id={`${idPrefix}-show-select`}
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value) as LpgPageSize)}
          className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-800 dark:text-slate-100"
        >
          {LPG_PAGE_SIZE_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
        <span className="text-slate-500 dark:text-slate-400">
          entries · {total === 0 ? '0' : `${startIndex + 1}–${endIndex}`} of {total}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {rightSlot}
        {totalPages > 1 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => onPageChange(Math.max(1, page - 1))}
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 cursor-pointer"
            >
              Prev
            </button>
            <span className="px-1 font-mono text-slate-600 dark:text-slate-300">
              {page}/{totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export interface LpgReceiptField {
  label: string;
  value: string;
  mono?: boolean;
  fullWidth?: boolean;
}

export interface LpgReceiptSummaryStat {
  label: string;
  value: string;
  tone?: 'default' | 'paid' | 'due';
}

export interface LpgReceiptInput {
  title: string;
  receiptRef: string;
  statusLabel?: string;
  linkedBookingRef?: string | null;
  officialBookingRef?: string | null;
  customer?: LpgCustomerLabelInput | null;
  consumerNumber?: string | null;
  lpgId?: string | null;
  svNumber?: string | null;
  distributorLabel?: string | null;
  fields?: LpgReceiptField[];
  stats?: LpgReceiptSummaryStat[];
  dates?: Array<{ label: string; value: string }>;
  totalAmount?: number;
  paidAmount?: number;
  amountDue?: number;
  printedAtIso?: string;
  notes?: string;
}

export interface LpgReceiptViewModel {
  title: string;
  receiptRef: string;
  statusLabel: string;
  linkedBookingDisplay: string;
  hasLinkedBooking: boolean;
  officialBookingRef: string;
  customerLabel: string;
  consumerNumber: string;
  lpgId: string;
  svNumber: string;
  distributorLabel: string;
  fields: LpgReceiptField[];
  stats: LpgReceiptSummaryStat[];
  dates: Array<{ label: string; value: string }>;
  totalAmount: number;
  paidAmount: number;
  amountDue: number;
  showUpiQr: boolean;
  isCancelled: boolean;
  notes: string;
}

const FORBIDDEN_RECEIPT_LABEL_RE =
  /password|aadhaar|aadhar|\botp\b|mpin|\bpin\b|biometric|fingerprint|iris|token|secret/i;

/**
 * Builds a sanitized, print-safe receipt view model:
 * - Preserves full long names and addresses (never drops data).
 * - Omits empty C/O, PIN, and optional segments cleanly.
 * - Uses exact "No linked booking" fallback when no booking is attached.
 * - Strips any accidental password, Aadhaar, OTP, or biometric fields.
 * - Cancelled receipts NEVER show UPI QR and report isCancelled = true.
 * - Enables UPI QR strictly when !isCancelled && amountDue > 0 (never marks paid).
 */
export function buildLpgReceiptData(input: LpgReceiptInput): LpgReceiptViewModel {
  const linkedBookingRef = cleanPart(input.linkedBookingRef);
  const statusLabel = cleanPart(input.statusLabel) || 'Active';
  const isCancelled = /^cancelled$/i.test(statusLabel);
  const totalAmount = Math.max(0, Number(input.totalAmount ?? 0) || 0);
  const paidAmount = Math.max(0, Number(input.paidAmount ?? 0) || 0);
  const rawDue =
    input.amountDue !== undefined
      ? Math.max(0, Number(input.amountDue) || 0)
      : Math.max(0, totalAmount - paidAmount);
  const amountDue = isCancelled ? 0 : rawDue;

  const safeFields = (input.fields ?? []).filter(
    (f) => cleanPart(f.label) && !FORBIDDEN_RECEIPT_LABEL_RE.test(f.label)
  );

  return {
    title: cleanPart(input.title) || 'IndianOil LPG Receipt',
    receiptRef: cleanPart(input.receiptRef) || '—',
    statusLabel: isCancelled ? 'CANCELLED' : statusLabel,
    hasLinkedBooking: Boolean(linkedBookingRef),
    linkedBookingDisplay: linkedBookingRef || 'No linked booking',
    officialBookingRef: cleanPart(input.officialBookingRef),
    customerLabel: formatLpgCustomerLabel(input.customer),
    consumerNumber: cleanPart(input.consumerNumber || resolveLpgConsumerNo(input.customer)),
    lpgId: cleanPart(input.lpgId),
    svNumber: cleanPart(input.svNumber),
    distributorLabel: cleanPart(input.distributorLabel),
    fields: safeFields.map((f) => ({ ...f, label: cleanPart(f.label), value: cleanPart(f.value) || '—' })),
    stats: (input.stats ?? []).filter((s) => !FORBIDDEN_RECEIPT_LABEL_RE.test(s.label)),
    dates: (input.dates ?? []).filter((d) => cleanPart(d.label) && cleanPart(d.value)),
    totalAmount,
    paidAmount,
    amountDue,
    showUpiQr: !isCancelled && amountDue > 0,
    isCancelled,
    notes: cleanPart(input.notes),
  };
}

export interface LpgDeliveryReceiptSource {
  deliveryId: string;
  bookingId?: string;
  linkedBookingRef?: string | null;
  officialBookingRef?: string | null;
  deliveryDate?: string | null;
  cylinderSerialOut?: string | null;
  cylinderSerialIn?: string | null;
  deliveryStaff?: string | null;
  status?: string | null;
  receiverNote?: string | null;
  consumerNumber?: string | null;
  lpgId?: string | null;
  svNumber?: string | null;
  distributorLabel?: string | null;
  customer?: LpgCustomerLabelInput | null;
}

export function buildDeliveryReceiptInput(src: LpgDeliveryReceiptSource): LpgReceiptInput {
  return {
    title: 'LPG Cylinder Delivery Receipt',
    receiptRef: src.deliveryId,
    statusLabel: cleanPart(src.status) || 'Delivered',
    linkedBookingRef: src.linkedBookingRef || src.bookingId || '',
    officialBookingRef: src.officialBookingRef || '',
    customer: src.customer,
    consumerNumber: src.consumerNumber,
    lpgId: src.lpgId,
    svNumber: src.svNumber,
    distributorLabel: src.distributorLabel,
    fields: [
      { label: 'Delivery ID', value: src.deliveryId, mono: true },
      { label: 'Filled Cylinder Serial Out', value: cleanPart(src.cylinderSerialOut) || '—', mono: true },
      { label: 'Empty Cylinder Serial In', value: cleanPart(src.cylinderSerialIn) || '—', mono: true },
      { label: 'Delivery Staff', value: cleanPart(src.deliveryStaff) || '—' },
      { label: 'Status', value: cleanPart(src.status) || 'Delivered' },
    ],
    dates: src.deliveryDate ? [{ label: 'Delivery Date', value: src.deliveryDate }] : [],
    totalAmount: 0,
    paidAmount: 0,
    notes: cleanPart(src.receiverNote),
  };
}

export interface LpgReminderReceiptSource {
  connectionId: string;
  consumerNumber?: string | null;
  lpgId?: string | null;
  svNumber?: string | null;
  distributorLabel?: string | null;
  customer?: LpgCustomerLabelInput | null;
  basis?: string | null;
  basisDate?: string | null;
  remindOnDate?: string | null;
  dueDate?: string | null;
  intervalDays?: number | null;
  advanceDays?: number | null;
  ruleVersion?: number | null;
  status?: string | null;
}

export function buildReminderReceiptInput(src: LpgReminderReceiptSource): LpgReceiptInput {
  const refTag = cleanPart(src.consumerNumber || src.connectionId) || 'REM';
  return {
    title: 'LPG Refill Reminder Slip',
    receiptRef: `REM-${refTag}`,
    statusLabel: cleanPart(src.status) || 'Upcoming',
    linkedBookingRef: '',
    customer: src.customer,
    consumerNumber: src.consumerNumber,
    lpgId: src.lpgId,
    svNumber: src.svNumber,
    distributorLabel: src.distributorLabel,
    fields: [
      { label: 'Basis', value: cleanPart(src.basis) || '—' },
      { label: 'Remind On', value: cleanPart(src.remindOnDate) || '—', mono: true },
      { label: 'Due Date', value: cleanPart(src.dueDate) || '—', mono: true },
      { label: 'Status', value: cleanPart(src.status) || 'Upcoming' },
      ...(src.intervalDays != null
        ? [{ label: 'Interval Days', value: String(src.intervalDays), mono: true }]
        : []),
      ...(src.ruleVersion != null
        ? [{ label: 'Rule Version', value: `v${src.ruleVersion}`, mono: true }]
        : []),
    ],
    dates: [
      ...(src.basisDate ? [{ label: 'Basis Date', value: src.basisDate }] : []),
      ...(src.remindOnDate ? [{ label: 'Remind On', value: src.remindOnDate }] : []),
      ...(src.dueDate ? [{ label: 'Due Date', value: src.dueDate }] : []),
    ],
    totalAmount: 0,
    paidAmount: 0,
  };
}

export interface LpgFollowUpReceiptSource {
  followUpId: string;
  connectionId?: string;
  consumerNumber?: string | null;
  lpgId?: string | null;
  svNumber?: string | null;
  distributorLabel?: string | null;
  customer?: LpgCustomerLabelInput | null;
  channel?: string | null;
  outcome?: string | null;
  note?: string | null;
  scheduledDate?: string | null;
}

export function buildFollowUpReceiptInput(src: LpgFollowUpReceiptSource): LpgReceiptInput {
  return {
    title: 'LPG Customer Follow-up Slip',
    receiptRef: src.followUpId,
    statusLabel: cleanPart(src.outcome) || 'Open',
    linkedBookingRef: '',
    customer: src.customer,
    consumerNumber: src.consumerNumber,
    lpgId: src.lpgId,
    svNumber: src.svNumber,
    distributorLabel: src.distributorLabel,
    fields: [
      { label: 'Follow-up ID', value: src.followUpId, mono: true },
      { label: 'Channel', value: cleanPart(src.channel) || '—' },
      { label: 'Outcome', value: cleanPart(src.outcome) || 'Open' },
      { label: 'Note', value: cleanPart(src.note) || '—', fullWidth: true },
    ],
    dates: src.scheduledDate ? [{ label: 'Scheduled Date', value: src.scheduledDate }] : [],
    totalAmount: 0,
    paidAmount: 0,
  };
}

export interface LpgServiceOrProductReceiptSource {
  itemId: string;
  kind: 'Service' | 'Product';
  name: string;
  category?: string | null;
  sku?: string | null;
  unitPrice: number;
  stockQty?: number | null;
  distributorLabel?: string | null;
  active?: boolean;
  saleRef?: string | null;
  paymentMode?: string | null;
  paymentStatus?: string | null;
  settlementStatus?: string | null;
  linkedBookingRef?: string | null;
  customer?: LpgCustomerLabelInput | null;
  consumerNumber?: string | null;
  totalAmount?: number;
  paidAmount?: number;
  amountDue?: number;
  date?: string | null;
  notes?: string | null;
}

export function buildServiceOrProductReceiptInput(
  src: LpgServiceOrProductReceiptSource
): LpgReceiptInput {
  const isProduct = src.kind === 'Product';
  const totalAmount =
    src.totalAmount !== undefined ? Math.max(0, Number(src.totalAmount) || 0) : Math.max(0, Number(src.unitPrice) || 0);
  const paidAmount = Math.max(0, Number(src.paidAmount ?? 0) || 0);
  const amountDue =
    src.amountDue !== undefined ? Math.max(0, Number(src.amountDue) || 0) : Math.max(0, totalAmount - paidAmount);
  const statusLabel =
    cleanPart(src.paymentStatus) || (src.active === false ? 'Archived' : amountDue > 0 ? 'Pending' : 'Paid');

  return {
    title: isProduct ? 'LPG Product / Sale Receipt' : 'LPG Service / Fee Receipt',
    receiptRef: cleanPart(src.saleRef) || src.itemId,
    statusLabel,
    linkedBookingRef: src.linkedBookingRef || '',
    customer: src.customer,
    consumerNumber: src.consumerNumber,
    distributorLabel: src.distributorLabel,
    fields: [
      { label: 'Item ID', value: src.itemId, mono: true },
      { label: 'Kind', value: src.kind },
      { label: 'Item Name', value: src.name, fullWidth: true },
      { label: 'Category', value: cleanPart(src.category) || '—' },
      { label: 'Rate', value: `₹${Math.max(0, Number(src.unitPrice) || 0).toLocaleString('en-IN')}`, mono: true },
      ...(isProduct && src.sku ? [{ label: 'SKU', value: src.sku, mono: true }] : []),
      ...(isProduct && src.stockQty !== undefined && src.stockQty !== null
        ? [{ label: 'Current Stock', value: String(src.stockQty), mono: true }]
        : []),
      ...(src.paymentMode ? [{ label: 'Payment Mode', value: src.paymentMode }] : []),
      ...(src.settlementStatus ? [{ label: 'Settlement', value: src.settlementStatus }] : []),
    ],
    dates: src.date ? [{ label: 'Date', value: src.date }] : [],
    totalAmount,
    paidAmount,
    amountDue,
    notes: cleanPart(src.notes),
  };
}

export interface LpgReplacementReceiptSource {
  historyId: string;
  itemName: string;
  oldSerial?: string | null;
  newSerial?: string | null;
  stockDelta?: number | null;
  reason?: string | null;
  chargeAmount?: number;
  paidAmount?: number;
  amountDue?: number;
  distributorLabel?: string | null;
  customer?: LpgCustomerLabelInput | null;
  consumerNumber?: string | null;
  lpgId?: string | null;
  svNumber?: string | null;
  linkedBookingRef?: string | null;
  createdAt?: string | null;
  settlementStatus?: string | null;
}

export function buildReplacementReceiptInput(src: LpgReplacementReceiptSource): LpgReceiptInput {
  const totalAmount = Math.max(0, Number(src.chargeAmount ?? 0) || 0);
  const paidAmount = Math.max(0, Number(src.paidAmount ?? 0) || 0);
  const amountDue =
    src.amountDue !== undefined ? Math.max(0, Number(src.amountDue) || 0) : Math.max(0, totalAmount - paidAmount);
  const statusLabel =
    totalAmount === 0
      ? 'Recorded (No Charge)'
      : amountDue === 0
        ? 'Paid'
        : paidAmount > 0
          ? 'Partial'
          : 'Pending';

  return {
    title: 'LPG Immutable Replacement Receipt',
    receiptRef: src.historyId,
    statusLabel,
    linkedBookingRef: src.linkedBookingRef || '',
    customer: src.customer,
    consumerNumber: src.consumerNumber,
    lpgId: src.lpgId,
    svNumber: src.svNumber,
    distributorLabel: src.distributorLabel,
    fields: [
      { label: 'History ID', value: src.historyId, mono: true },
      { label: 'Item', value: src.itemName },
      { label: 'Old Serial', value: cleanPart(src.oldSerial) || '—', mono: true },
      { label: 'New Serial', value: cleanPart(src.newSerial) || '—', mono: true },
      {
        label: 'Stock Adjustment',
        value: src.stockDelta != null && src.stockDelta !== 0 ? (src.stockDelta > 0 ? `+${src.stockDelta}` : String(src.stockDelta)) : '0',
        mono: true,
      },
      ...(src.settlementStatus ? [{ label: 'Settlement', value: src.settlementStatus }] : []),
      { label: 'Reason', value: cleanPart(src.reason) || '—', fullWidth: true },
    ],
    dates: src.createdAt ? [{ label: 'Recorded On', value: src.createdAt.slice(0, 10) }] : [],
    totalAmount,
    paidAmount,
    amountDue,
  };
}

export interface LpgPaymentReceiptSource {
  paymentId: string;
  erpReceiptNo: string;
  category: string;
  mode: string;
  amount: number;
  date?: string | null;
  remarks?: string | null;
  itemKind?: string | null;
  itemName?: string | null;
  collectionId?: string | null;
  linkedBookingRef?: string | null;
  distributorLabel?: string | null;
  customer?: LpgCustomerLabelInput | null;
  consumerNumber?: string | null;
  isReversal?: boolean;
  reversedByPaymentId?: string | null;
  reversalReason?: string | null;
  totalDue?: number;
  totalPaid?: number;
  remainingDue?: number;
}

export function buildPaymentReceiptInput(src: LpgPaymentReceiptSource): LpgReceiptInput {
  const amt = Math.max(0, Number(src.amount) || 0);
  const isReversal = Boolean(src.isReversal);
  const isReversed = Boolean(src.reversedByPaymentId);
  const statusLabel = isReversal
    ? 'Reversal Entry'
    : isReversed
      ? 'Reversed'
      : (src.remainingDue ?? 0) > 0
        ? 'Partial'
        : 'Paid';

  const totalAmount = isReversal ? amt : Math.max(amt, Number(src.totalDue ?? amt) || 0);
  const paidAmount = isReversal || isReversed ? 0 : Math.max(0, Number(src.totalPaid ?? amt) || 0);
  const amountDue = isReversal || isReversed ? 0 : Math.max(0, Number(src.remainingDue ?? 0) || 0);

  return {
    title: isReversal ? 'LPG Payment Reversal Voucher' : 'LPG Cash / Payment Receipt',
    receiptRef: src.erpReceiptNo || src.paymentId,
    statusLabel,
    linkedBookingRef: src.linkedBookingRef || '',
    customer: src.customer,
    consumerNumber: src.consumerNumber,
    distributorLabel: src.distributorLabel,
    fields: [
      { label: 'Receipt No', value: src.erpReceiptNo, mono: true },
      { label: 'Payment ID', value: src.paymentId, mono: true },
      { label: 'Category', value: src.category },
      { label: 'Payment Mode', value: src.mode },
      ...(src.itemKind ? [{ label: 'Item Kind', value: src.itemKind }] : []),
      ...(src.itemName ? [{ label: 'Item / Ref', value: src.itemName }] : []),
      ...(src.collectionId ? [{ label: 'Due Ref', value: src.collectionId, mono: true }] : []),
      ...(isReversed && src.reversedByPaymentId
        ? [{ label: 'Reversed By', value: src.reversedByPaymentId, mono: true }]
        : []),
      ...(src.reversalReason
        ? [{ label: 'Reversal Reason', value: src.reversalReason, fullWidth: true }]
        : []),
      ...(src.remarks ? [{ label: 'Remarks', value: src.remarks, fullWidth: true }] : []),
    ],
    dates: src.date ? [{ label: 'Payment Date', value: src.date }] : [],
    totalAmount,
    paidAmount,
    amountDue,
  };
}

export interface LpgComplaintReceiptSource {
  complaintId: string;
  type: string;
  priority: string;
  status: string;
  summary: string;
  escalationNote?: string | null;
  resolutionNote?: string | null;
  distributorLabel?: string | null;
  customer?: LpgCustomerLabelInput | null;
  consumerNumber?: string | null;
  lpgId?: string | null;
  svNumber?: string | null;
  createdAt?: string | null;
  resolvedAt?: string | null;
}

export function buildComplaintReceiptInput(src: LpgComplaintReceiptSource): LpgReceiptInput {
  return {
    title: 'LPG Complaint / Escalation Slip',
    receiptRef: src.complaintId,
    statusLabel: cleanPart(src.status) || 'Open',
    linkedBookingRef: '',
    customer: src.customer,
    consumerNumber: src.consumerNumber,
    lpgId: src.lpgId,
    svNumber: src.svNumber,
    distributorLabel: src.distributorLabel,
    fields: [
      { label: 'Complaint ID', value: src.complaintId, mono: true },
      { label: 'Type', value: src.type },
      { label: 'Priority', value: src.priority },
      { label: 'Status', value: src.status },
      { label: 'Summary', value: src.summary, fullWidth: true },
      ...(cleanPart(src.escalationNote)
        ? [{ label: 'Escalation Note', value: cleanPart(src.escalationNote), fullWidth: true }]
        : []),
      ...(cleanPart(src.resolutionNote)
        ? [{ label: 'Resolution Note', value: cleanPart(src.resolutionNote), fullWidth: true }]
        : []),
    ],
    dates: [
      ...(src.createdAt ? [{ label: 'Logged On', value: src.createdAt.slice(0, 10) }] : []),
      ...(src.resolvedAt ? [{ label: 'Resolved On', value: src.resolvedAt.slice(0, 10) }] : []),
    ],
    totalAmount: 0,
    paidAmount: 0,
    amountDue: 0,
  };
}
