export type LpgRole = 'ADMIN' | 'MANAGER' | 'STAFF' | 'AUDITOR';

export type LpgConnectionType = 'Domestic 14.2 kg' | 'Domestic 5 kg' | 'Commercial 19 kg';
export type LpgCategory = 'General' | 'Ujjwala' | 'Commercial';
export type LpgKycStatus = 'Verified' | 'Pending' | 'Incomplete';
export type LpgAppRegStatus = 'Registered' | 'Assisted Setup Pending' | 'Not Using App';
export type LpgBookingStatus = 'Draft' | 'Booked' | 'Pending Verification' | 'Delivered' | 'Cancelled';
export type LpgRefVerificationStatus = 'Verified' | 'Pending Verification' | 'Mismatch' | 'Not Issued';
export type LpgDeliveryStatus = 'Scheduled' | 'Out for Delivery' | 'Delivered' | 'Failed Attempt';
export type LpgReminderBasis = 'Booking Date' | 'Delivery Date';
export type LpgReminderScope = 'All Domestic' | 'All Connections' | 'Ujjwala Only' | 'Commercial Only';
export type LpgPaymentCategory =
  | 'Cylinder Value'
  | 'Delivery / Handling Charge'
  | 'Local Service Fee'
  | 'Product Sale'
  | 'Replacement Charge'
  | 'Refund';
export type LpgPaymentMode = 'Cash' | 'UPI' | 'Bank Transfer';
export type LpgAgencyType = 'IOCL' | 'BPCL' | 'HPCL' | 'OTHER';
export type LpgDistributorStatus = 'Active' | 'Inactive';
export type LpgFollowUpSlot = 'Morning' | 'Afternoon' | 'Evening';

export interface LpgPortalReference {
  scope: string;
  refNo: string;
}

export interface LpgCaseRecord {
  caseId: string; // FY Atomic ID: LPG-YYYY-YY-######
  customerId: string; // Single CRM Master FK: MCC-YYYY-YY-NNNNNN
  beneficiaryName: string;
  guardianName: string;
  mobile: string;
  whatsapp: string;
  whatsappSameAsMobile: boolean;
  aadhaarLast4: string;
  village: string;
  areaType: '' | 'Rural' | 'Urban';
  blockMunicipalityId: string;
  blockMunicipality: string;
  wardId: string;
  wardNo: string;
  district: string;
  pinCode: string;
  country: string;
  serviceCharge: number | null;
  govtFee: number | null;
  consumerId: string; // 9-digit LPG Consumer ID
  installationNo: string; // Optional 8-digit Installation No (defaults to consumerId)
  distributorId: string;
  distributorName: string;
  batchCylinderRef: string;
  portalReferences: LpgPortalReference[];
  status: string;
  followUpSlot: '' | LpgFollowUpSlot;
  followUpIntervalDays: number | null;
  nextFollowUpDate: string;
  remarks: string;
  smsConsent: boolean;
  whatsappConsent: boolean;
  syncState: 'synced' | 'local-draft';
  linkedConnectionId?: string;
  linkedBookingId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LpgDistributorRecord {
  distributorId: string;
  name: string;
  code: string;
  contactPerson: string;
  phone: string;
  areaCovered: string;
  areaOfficeName?: string;
  areaOfficeAddress?: string;
  serviceWindow: string;
  notes: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LpgCustomerProfile {
  connectionId: string;
  consumerNumber: string;
  lpgId: string;
  svNumber: string;
  connectionType: LpgConnectionType;
  category: LpgCategory;
  distributorId: string;
  appRegistrationStatus: LpgAppRegStatus;
  activeStatus: 'Active' | 'Suspended' | 'Transferred';
  lastDeliveredDate: string | null;
  updatedAt: string;
}

export interface LpgConnectionCredentialRecord {
  connectionId: string;
  customerId: string;
  consumerNumber: string;
  encryptedPassword: string;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgConnectionRecord {
  connectionId: string;
  customerId: string; // Foreign key to EXISTING CRM ErpCustomer.customerId (MCC-YYYY-YY-NNNNNN)
  consumerNumber: string; // Unique key (case-insensitive) — NEVER mobile!
  lpgId: string; // Optional 17-digit LPG ID (unique when non-empty)
  connectionType: LpgConnectionType;
  category: LpgCategory;
  distributorId: string;
  svNumber: string;
  connectionDate: string;
  kycStatus: LpgKycStatus;
  appRegistrationStatus: LpgAppRegStatus;
  appRegistrationNote: string; // Never contains passwords, OTPs, MPIN, PIN, or tokens
  /** @deprecated Read-only legacy compatibility field; new writes go strictly to server-only lpg_connection_credentials. */
  indianOilAppPassword?: string | null;
  hasIndianOilAppPassword?: boolean; // Safe read-only indicator returned to clients
  activeStatus: 'Active' | 'Suspended' | 'Transferred';
  lastDeliveredDate: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface LpgBookingRecord {
  bookingId: string;
  internalErpRef: string; // LPG-YYYY-YY-NNNNNN (strictly separate from Official Ref)
  officialBookingRef: string; // Empty string if unverified
  refVerificationStatus: LpgRefVerificationStatus;
  connectionId: string;
  customerId: string;
  cylinderType: '14.2 kg Domestic' | '5 kg Domestic' | '19 kg Commercial';
  bookingDate: string;
  deliveryDate: string | null;
  status: LpgBookingStatus;
  cylinderAmount: number;
  serviceFee: number; // Configurable local shop fee (NOT an official IndianOil charge)
  paidAmount: number;
  paymentMode: 'Cash' | 'UPI' | 'Bank Transfer' | 'Due';
  notes: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface LpgBookingEventRecord {
  eventId: string;
  bookingId: string;
  internalErpRef: string;
  eventType:
    | 'CREATED'
    | 'STATUS_CHANGED'
    | 'OFFICIAL_REF_UPDATED'
    | 'REF_VERIFIED'
    | 'REF_MISMATCH';
  previousValue: string;
  newValue: string;
  actor: string;
  role: string;
  note: string;
  createdAt: string;
}

export interface LpgReminderRuleRecord {
  ruleId: string;
  version: number;
  basis: LpgReminderBasis;
  intervalDays: number;
  advanceDays: number;
  scope: LpgReminderScope;
  effectiveDate: string;
  reason: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgReminderResult {
  connectionId: string;
  customerId: string;
  consumerNumber: string;
  customerName: string;
  basis: LpgReminderBasis;
  basisDate: string;
  intervalDays: number;
  advanceDays: number;
  dueDate: string;
  remindOnDate: string;
  daysUntilDue: number;
  status: 'Overdue' | 'Due Soon' | 'Upcoming';
  ignoredDraftCancelledCount: number;
  ruleVersion: number;
}

export interface LpgFollowUpRecord {
  followUpId: string;
  connectionId: string;
  customerId: string;
  customerName: string;
  channel: 'Phone Call' | 'SMS' | 'WhatsApp' | 'Walk-in';
  scheduledDate: string;
  outcome: 'Open' | 'Confirmed Booking' | 'Callback Requested' | 'No Answer' | 'Opted Out';
  note: string;
  createdBy: string;
  createdAt: string;
}

export interface LpgDeliveryRecord {
  deliveryId: string;
  bookingId: string;
  connectionId: string;
  customerId: string;
  customerName: string;
  consumerNumber: string;
  deliveryDate: string;
  cylinderSerialOut: string;
  cylinderSerialIn: string;
  deliveryStaff: string;
  status: LpgDeliveryStatus;
  receiverNote: string;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgServiceRecord {
  serviceId: string;
  name: string;
  category: string;
  unitPrice: number; // Configurable local shop fee
  priceDisclaimer: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgProductRecord {
  productId: string;
  name: string;
  category: string;
  unitPrice: number;
  stockQty: number;
  reorderLevel: number;
  sku: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgProductHistoryRecord {
  historyId: string;
  recordType: 'STOCK_ADJUSTMENT' | 'REPLACEMENT';
  productId: string | null;
  itemName: string;
  connectionId: string | null;
  customerId: string | null;
  customerName: string;
  stockDelta: number | null;
  oldSerial: string;
  newSerial: string;
  reason: string;
  chargeAmount: number;
  actor: string;
  approvedBy: string;
  immutableLock: true;
  createdAt: string;
}

export interface LpgCollectionRecord {
  collectionId: string;
  date: string;
  customerId: string;
  bookingId: string | null;
  category: LpgPaymentCategory;
  amountDue: number;
  amountCollected: number;
  status: 'Settled' | 'Partial' | 'Pending';
  updatedAt: string;
}

export interface LpgPaymentTransactionRecord {
  paymentId: string;
  erpReceiptNo: string; // Uses existing MCR-YYYY-YY-NNNNNN formula
  customerId: string;
  customerName: string;
  bookingId: string | null;
  category: LpgPaymentCategory;
  amount: number;
  mode: LpgPaymentMode;
  date: string;
  remarks: string;
  recordedBy: string;
  createdAt: string;
  reversalOfPaymentId?: string | null;
  isReversal?: boolean;
  reversedByPaymentId?: string | null;
  reversalReason?: string;
}

export interface LpgCashRegisterRecord {
  date: string;
  openingBalance: number;
  cashReceived: number;
  otherReceipts: number;
  expenses: number;
  refunds: number;
  manualRefunds?: number;
  bankDeposits: number;
  expectedClosingCash: number;
  notes: string;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgCashClosingRecord {
  closingId: string;
  date: string;
  openingBalance: number;
  cashReceived: number;
  otherReceipts: number;
  expenses: number;
  refunds: number;
  bankDeposits: number;
  expectedClosingCash: number;
  actualCountedCash: number;
  variance: number;
  closedBy: string;
  closedAt: string;
  notes: string;
  immutableLock: true;
  reopenedAt?: string | null;
  reopenedBy?: string | null;
  reopenReason?: string | null;
}

export interface LpgExpenseRecord {
  expenseId: string;
  date: string;
  category: string;
  description: string;
  amount: number;
  mode: LpgPaymentMode;
  recordedBy: string;
  createdAt: string;
}

export interface LpgNotificationRecord {
  notificationId: string;
  customerId: string;
  customerName: string;
  mobile: string;
  channel: 'SMS' | 'WhatsApp';
  template: string;
  consentStatus: 'Granted' | 'Missing';
  status: 'Blocked (No Consent)' | 'Provider Not Configured' | 'Queued';
  reason: string;
  createdBy: string;
  createdAt: string;
}

export interface LpgComplaintRecord {
  complaintId: string;
  connectionId: string;
  customerId: string;
  customerName: string;
  type: 'Delayed Delivery' | 'Ref Verification' | 'Defective Regulator/Hose' | 'Billing Query' | 'Feedback';
  priority: 'Low' | 'Medium' | 'High';
  status: 'Open' | 'Escalated to Distributor' | 'Resolved' | 'Closed';
  summary: string;
  resolutionNote: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface LpgAiAuditLogRecord {
  aiLogId: string;
  actor: string;
  role: string;
  promptSummary: string;
  responseMode: 'LIVE_GEMINI' | 'UNCONFIGURED_LOCAL_SUMMARY' | 'RBAC_DENIED';
  citations: string[];
  createdAt: string;
}

export interface LpgAuditLogRecord {
  auditId: string;
  timestamp: string;
  actor: string;
  role: string;
  action: string;
  entity: string;
  summary: string;
  immutableLock: true;
}

export interface LpgSettingsRecord {
  moduleEnabled: boolean;
  officialChargeDisclaimer: string;
  smsProviderConfigured: boolean;
  whatsappProviderConfigured: boolean;
  requireRefVerificationBeforeDelivery: boolean;
  minBookingGapDays?: number | null;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgStateSnapshot {
  distributors: LpgDistributorRecord[];
  connections: LpgConnectionRecord[];
  bookings: LpgBookingRecord[];
  bookingEvents: LpgBookingEventRecord[];
  reminderRules: LpgReminderRuleRecord[];
  followUps: LpgFollowUpRecord[];
  deliveries: LpgDeliveryRecord[];
  services: LpgServiceRecord[];
  products: LpgProductRecord[];
  productHistory: LpgProductHistoryRecord[];
  collections: LpgCollectionRecord[];
  paymentTransactions: LpgPaymentTransactionRecord[];
  cashRegisters: LpgCashRegisterRecord[];
  cashClosings: LpgCashClosingRecord[];
  expenses: LpgExpenseRecord[];
  notifications: LpgNotificationRecord[];
  complaints: LpgComplaintRecord[];
  aiAuditLogs: LpgAiAuditLogRecord[];
  auditLogs: LpgAuditLogRecord[];
  settings: LpgSettingsRecord;
  /** Server-internal encrypted credentials map; always stripped from API snapshots/responses. */
  connectionCredentials?: Record<string, LpgConnectionCredentialRecord>;
  sequences: {
    connection: number;
    booking: number;
    event: number;
    followUp: number;
    delivery: number;
    service: number;
    product: number;
    history: number;
    collection: number;
    payment: number;
    closing: number;
    expense: number;
    notification: number;
    complaint: number;
    aiLog: number;
    audit: number;
    distributor: number;
  };
}

// Explicit list of Firestore collection names for all LPG data (server-only access via rules).
export const LPG_FIRESTORE_COLLECTIONS = [
  'lpg_distributors',
  'lpg_connections',
  'lpg_bookings',
  'lpg_booking_events',
  'lpg_reminder_rules',
  'lpg_followups',
  'lpg_deliveries',
  'lpg_services',
  'lpg_products',
  'lpg_product_history',
  'lpg_collections',
  'lpg_payment_transactions',
  'lpg_cash_register',
  'lpg_cash_closings',
  'lpg_expenses',
  'lpg_notifications',
  'lpg_complaints',
  'lpg_ai_audit_logs',
  'lpg_audit_logs',
  'lpg_settings',
] as const;

// Dedicated server-only collection for AES-256-GCM encrypted IndianOil app passwords.
// Intentionally kept outside LPG_FIRESTORE_COLLECTIONS so existing rules-lock checks stay intact;
// unmatched paths in Firestore Rules v2 are denied to clients by default.
export const LPG_CREDENTIALS_COLLECTION = 'lpg_connection_credentials' as const;

const FORBIDDEN_CREDENTIAL_KEY_REGEX =
  /^(?:password|indianoilpassword|apppassword|otp|indianoilotp|mpin|pin|apppin|accesstoken|refreshtoken|bearertoken|sessiontoken|indianoiltoken|apikey|secret|credential)$/i;

/**
 * Security guard: Recursively rejects payloads attempting to store IndianOil
 * app passwords, OTPs, MPINs, PINs, or authentication tokens.
 */
export function assertNoIndianOilCredentials(input: unknown): void {
  if (!input || typeof input !== 'object') return;
  if (Array.isArray(input)) {
    for (const item of input) assertNoIndianOilCredentials(item);
    return;
  }
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const normalized = key.replace(/[_\-\s]/g, '');
    if (FORBIDDEN_CREDENTIAL_KEY_REGEX.test(normalized)) {
      const err = new Error(`Forbidden credential field "${key}" rejected: IndianOil passwords, OTPs, MPINs, PINs, and tokens must never be stored.`);
      (err as Error & { statusCode?: number; code?: string }).statusCode = 400;
      (err as Error & { statusCode?: number; code?: string }).code = 'FORBIDDEN_CREDENTIAL_FIELD';
      throw err;
    }
    if (value && typeof value === 'object') {
      assertNoIndianOilCredentials(value);
    }
  }
}

export function addIsoDays(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return '';
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function diffIsoDays(fromStr: string, toStr: string): number {
  const a = new Date(`${fromStr}T00:00:00Z`).getTime();
  const b = new Date(`${toStr}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86400000);
}

/**
 * Daily Cash Register formula:
 * Closing Cash = Opening + Cash Received + Other Receipts - Expenses - Refunds - Bank Deposits
 */
export function computeLpgExpectedClosingCash(params: {
  openingBalance: number;
  cashReceived: number;
  otherReceipts: number;
  expenses: number;
  refunds: number;
  bankDeposits: number;
}): number {
  return (
    Number(params.openingBalance || 0) +
    Number(params.cashReceived || 0) +
    Number(params.otherReceipts || 0) -
    Number(params.expenses || 0) -
    Number(params.refunds || 0) -
    Number(params.bankDeposits || 0)
  );
}

/**
 * Deterministic Reminder Calculation Engine:
 * Strictly excludes Draft and Cancelled bookings so they NEVER reset a customer's cycle.
 */
export function calculateLpgReminders(params: {
  connections: LpgConnectionRecord[];
  bookings: LpgBookingRecord[];
  customerNamesById: Map<string, string>;
  rule: LpgReminderRuleRecord;
  todayIso?: string;
}): LpgReminderResult[] {
  const today = params.todayIso || new Date().toISOString().slice(0, 10);
  return params.connections.map((conn) => {
    const connBookings = params.bookings.filter((b) => b.connectionId === conn.connectionId);
    const validBookings = connBookings
      .filter((b) => b.status !== 'Draft' && b.status !== 'Cancelled')
      .sort((a, b) => (b.deliveryDate ?? b.bookingDate).localeCompare(a.deliveryDate ?? a.bookingDate));
    const latestValid = validBookings[0];
    const ignoredDraftCancelledCount = connBookings.filter(
      (b) => b.status === 'Draft' || b.status === 'Cancelled'
    ).length;

    const basisDate =
      params.rule.basis === 'Delivery Date'
        ? latestValid?.deliveryDate ?? conn.lastDeliveredDate ?? latestValid?.bookingDate ?? conn.connectionDate
        : latestValid?.bookingDate ?? conn.lastDeliveredDate ?? conn.connectionDate;

    const dueDate = addIsoDays(basisDate, params.rule.intervalDays);
    const remindOnDate = addIsoDays(dueDate, -params.rule.advanceDays);
    const daysUntilDue = diffIsoDays(today, dueDate);
    const status: LpgReminderResult['status'] =
      daysUntilDue < 0 ? 'Overdue' : daysUntilDue <= params.rule.advanceDays ? 'Due Soon' : 'Upcoming';

    return {
      connectionId: conn.connectionId,
      customerId: conn.customerId,
      consumerNumber: conn.consumerNumber,
      customerName: params.customerNamesById.get(conn.customerId) ?? conn.customerId,
      basis: params.rule.basis,
      basisDate,
      intervalDays: params.rule.intervalDays,
      advanceDays: params.rule.advanceDays,
      dueDate,
      remindOnDate,
      daysUntilDue,
      status,
      ignoredDraftCancelledCount,
      ruleVersion: params.rule.version,
    };
  });
}

export function getFinancialYearLabel(date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function istTodayIso(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function generateLpgCaseId(existingIds: string[], now = new Date()): string {
  const fy = getFinancialYearLabel(new Date(now.getTime() + 330 * 60_000));
  const prefix = `LPG-${fy}-`;
  let maxSeq = 0;
  for (const id of existingIds) {
    if (typeof id === 'string' && id.startsWith(prefix)) {
      const n = Number.parseInt(id.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(6, '0')}`;
}
