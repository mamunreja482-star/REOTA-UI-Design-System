export type LpgRole = 'ADMIN' | 'MANAGER' | 'STAFF' | 'AUDITOR';

export type LpgConnectionType = 'Domestic 14.2 kg' | 'Domestic 5 kg' | 'Commercial 19 kg';
export type LpgCategory = 'General' | 'Ujjwala' | 'Commercial';
export type LpgKycStatus = 'Verified' | 'Pending' | 'Incomplete';
export type LpgEkycStatus = 'Done' | 'Pending' | 'Not checked';
export type LpgCylinderState = 'Filled' | 'Empty';
export type LpgCylinderHolderType = 'Godown' | 'Staff' | 'Customer' | 'Distributor';
export type LpgCylinderVariant = '14.2 kg Domestic' | '5 kg Domestic' | '19 kg Commercial';
export const LPG_CYLINDER_VARIANTS: readonly LpgCylinderVariant[] = [
  '14.2 kg Domestic',
  '5 kg Domestic',
  '19 kg Commercial',
] as const;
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
export type LpgPaymentMode = 'Cash' | 'UPI' | 'Card' | 'QR' | 'Bank Transfer';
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
  ekycStatus?: LpgEkycStatus;
  ekycDate?: string | null;
  surakshaHoseReplacedDate?: string | null;
  whatsappOptOut?: boolean;
  whatsappOptOutDate?: string | null;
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
  ekycStatus?: LpgEkycStatus; // Done / Pending / Not checked (never stores Aadhaar, OTP, or biometrics)
  ekycDate?: string | null; // Asia/Kolkata YYYY-MM-DD
  surakshaHoseReplacedDate?: string | null; // Asia/Kolkata YYYY-MM-DD
  appRegistrationStatus: LpgAppRegStatus;
  appRegistrationNote: string; // Never contains passwords, OTPs, MPIN, PIN, or tokens
  /** @deprecated Read-only legacy compatibility field; new writes go strictly to server-only lpg_connection_credentials. */
  indianOilAppPassword?: string | null;
  hasIndianOilAppPassword?: boolean; // Safe read-only indicator returned to clients
  activeStatus: 'Active' | 'Suspended' | 'Transferred';
  lastDeliveredDate: string | null;
  whatsappOptOut?: boolean;
  whatsappOptOutDate?: string | null;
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
  cylinderVariant?: LpgCylinderVariant;
  emptyReturned?: boolean;
  cylinderStockApplied?: boolean;
  cylinderMovementId?: string | null;
  deliveryStaff: string;
  status: LpgDeliveryStatus;
  receiverNote: string;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgCylinderStockRow {
  variant: LpgCylinderVariant;
  filled: number;
  empty: number;
  updatedAt: string;
}

export interface LpgCylinderMovementRecord {
  movementId: string;
  date: string; // Asia/Kolkata YYYY-MM-DD
  variant: LpgCylinderVariant;
  filledDelta: number;
  emptyDelta: number;
  holderType: LpgCylinderHolderType;
  holderName: string;
  holderId?: string | null;
  sourceType: 'DELIVERY' | 'MANUAL_ADJUSTMENT';
  deliveryId?: string | null;
  bookingId?: string | null;
  connectionId?: string | null;
  serialOut?: string;
  serialIn?: string;
  reason: string;
  actor: string;
  role: string;
  immutableLock: true;
  createdAt: string;
}

export interface LpgHoseDueItem {
  connectionId: string;
  customerId: string;
  consumerNumber: string;
  customerName: string;
  lastReplacedDate: string;
  intervalMonths: number;
  nextDueDate: string;
  daysUntilDue: number;
  status: 'Overdue' | 'Due Soon' | 'Upcoming';
}

export interface LpgServiceRecord {
  serviceId: string;
  name: string;
  category: string;
  unitPrice: number; // Configurable local shop fee
  priceDisclaimer: string;
  distributorId?: string;
  active: boolean;
  archivedAt?: string | null;
  archivedBy?: string | null;
  archiveReason?: string | null;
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
  distributorId?: string;
  active: boolean;
  archivedAt?: string | null;
  archivedBy?: string | null;
  archiveReason?: string | null;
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
  itemKind?: 'Service' | 'Product' | 'Replacement' | 'Booking';
  itemId?: string | null;
  itemName?: string;
  distributorId?: string | null;
  settlementStatus?: 'Settled' | 'Unsettled';
  updatedAt: string;
}

export interface LpgPaymentTransactionRecord {
  paymentId: string;
  erpReceiptNo: string; // Uses existing MCR-YYYY-YY-NNNNNN formula
  customerId: string;
  customerName: string;
  bookingId: string | null;
  collectionId?: string | null;
  itemKind?: 'Service' | 'Product' | 'Replacement' | 'Booking';
  itemId?: string | null;
  itemName?: string;
  distributorId?: string | null;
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
  date: string; // Asia/Kolkata YYYY-MM-DD
  openingBalance: number;
  cashReceived: number;
  otherReceipts: number;
  expenses: number;
  refunds: number;
  bankDeposits: number;
  expectedClosingCash: number;
  actualCountedCash: number;
  variance: number;
  systemCashTotal?: number;
  systemUpiTotal?: number;
  systemCardTotal?: number;
  systemQrTotal?: number;
  systemBankTransferTotal?: number;
  mismatchNote?: string;
  timezone?: 'Asia/Kolkata';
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
  distributorId?: string | null;
  type: 'Delayed Delivery' | 'Ref Verification' | 'Defective Regulator/Hose' | 'Billing Query' | 'Feedback';
  priority: 'Low' | 'Medium' | 'High';
  status: 'Open' | 'Escalated to Distributor' | 'Resolved' | 'Closed';
  summary: string;
  escalationNote?: string;
  escalatedAt?: string | null;
  escalatedBy?: string | null;
  resolutionNote: string;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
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
  surakshaHoseIntervalMonths?: number | null; // Strictly configured in Settings — NEVER invented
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
  cylinderStock?: LpgCylinderStockRow[];
  cylinderMovements?: LpgCylinderMovementRecord[];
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
    cylinderMovement?: number;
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

const FORBIDDEN_EKYC_KEY_REGEX =
  /^(?:aadhaar|aadhaarno|aadhaarnumber|aadhaarlast4|aadhaarmasked|aadhar|aadharno|aadharnumber|uid|uidai|vid|virtualid|ekycaadhaar|biometric|biometrics|fingerprint|iris|retina|facescan|facedata|piddata|pidxml|rdservice|ekycotp|aadhaarotp|ekyctoken)$/i;

const RAW_AADHAAR_DIGIT_REGEX = /(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/;

/**
 * Privacy guard: Recursively rejects payloads attempting to store Aadhaar numbers,
 * VID, OTP, or biometric data for e-KYC.
 */
export function assertNoEkycSensitiveData(input: unknown): void {
  if (!input || typeof input !== 'object') return;
  if (Array.isArray(input)) {
    for (const item of input) assertNoEkycSensitiveData(item);
    return;
  }
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const normalized = key.replace(/[_\-\s]/g, '');
    if (FORBIDDEN_EKYC_KEY_REGEX.test(normalized)) {
      const err = new Error(
        `Forbidden e-KYC field "${key}" rejected: Aadhaar numbers, OTPs, and biometrics must never be stored.`
      );
      (err as Error & { statusCode?: number; code?: string }).statusCode = 400;
      (err as Error & { statusCode?: number; code?: string }).code = 'FORBIDDEN_EKYC_FIELD';
      throw err;
    }
    if (
      typeof value === 'string' &&
      /ekyc|aadhaar|aadhar|kyc/i.test(normalized) &&
      RAW_AADHAAR_DIGIT_REGEX.test(value)
    ) {
      const err = new Error(
        `Value for "${key}" appears to contain a 12-digit Aadhaar number and was rejected.`
      );
      (err as Error & { statusCode?: number; code?: string }).statusCode = 400;
      (err as Error & { statusCode?: number; code?: string }).code = 'FORBIDDEN_EKYC_VALUE';
      throw err;
    }
    if (value && typeof value === 'object') {
      assertNoEkycSensitiveData(value);
    }
  }
}

export function addIsoDays(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return '';
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function addIsoMonths(dateStr: string, months: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !Number.isFinite(months)) return '';
  const [y, m, d] = dateStr.split('-').map((n) => Number.parseInt(n, 10));
  const totalMonths = y * 12 + (m - 1) + Math.trunc(months);
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const safeDay = Math.min(d, maxDay);
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

export function diffIsoDays(fromStr: string, toStr: string): number {
  const a = new Date(`${fromStr}T00:00:00Z`).getTime();
  const b = new Date(`${toStr}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86400000);
}

export function resolveCylinderVariant(
  connectionType?: LpgConnectionType | string | null,
  bookingCylinderType?: LpgCylinderVariant | string | null
): LpgCylinderVariant {
  if (
    bookingCylinderType === '14.2 kg Domestic' ||
    bookingCylinderType === '5 kg Domestic' ||
    bookingCylinderType === '19 kg Commercial'
  ) {
    return bookingCylinderType;
  }
  if (connectionType === 'Commercial 19 kg') return '19 kg Commercial';
  if (connectionType === 'Domestic 5 kg') return '5 kg Domestic';
  return '14.2 kg Domestic';
}

/**
 * Deterministic Suraksha hose due list calculator.
 * Strictly requires intervalMonths to come from Settings — NEVER invents a default.
 */
export function calculateSurakshaHoseDueList(params: {
  connections: readonly LpgConnectionRecord[];
  customerNamesById: Map<string, string>;
  intervalMonths: number | null | undefined;
  todayIso?: string;
  dueSoonDays?: number;
}): {
  asOfDate: string;
  intervalConfigured: boolean;
  intervalMonths: number | null;
  items: LpgHoseDueItem[];
  missingDateCount: number;
} {
  const asOfDate = params.todayIso || istTodayIso();
  const rawInterval = Number(params.intervalMonths);
  const validInterval =
    params.intervalMonths !== null &&
    params.intervalMonths !== undefined &&
    Number.isFinite(rawInterval) &&
    rawInterval >= 1
      ? Math.trunc(rawInterval)
      : null;

  const missingDateCount = params.connections.filter(
    (c) => !c.surakshaHoseReplacedDate || !/^\d{4}-\d{2}-\d{2}$/.test(c.surakshaHoseReplacedDate)
  ).length;

  if (validInterval === null) {
    return {
      asOfDate,
      intervalConfigured: false,
      intervalMonths: null,
      items: [],
      missingDateCount,
    };
  }

  const dueSoonWindow = Number.isFinite(params.dueSoonDays) ? Math.max(0, Math.trunc(params.dueSoonDays!)) : 30;
  const items: LpgHoseDueItem[] = [];
  for (const conn of params.connections) {
    const replacedDate = String(conn.surakshaHoseReplacedDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(replacedDate)) continue;
    const nextDueDate = addIsoMonths(replacedDate, validInterval);
    if (!nextDueDate) continue;
    const daysUntilDue = diffIsoDays(asOfDate, nextDueDate);
    const status: LpgHoseDueItem['status'] =
      daysUntilDue < 0 ? 'Overdue' : daysUntilDue <= dueSoonWindow ? 'Due Soon' : 'Upcoming';
    items.push({
      connectionId: conn.connectionId,
      customerId: conn.customerId,
      consumerNumber: conn.consumerNumber,
      customerName: params.customerNamesById.get(conn.customerId) ?? conn.customerId,
      lastReplacedDate: replacedDate,
      intervalMonths: validInterval,
      nextDueDate,
      daysUntilDue,
      status,
    });
  }

  items.sort((a, b) => a.daysUntilDue - b.daysUntilDue || a.consumerNumber.localeCompare(b.consumerNumber));
  return {
    asOfDate,
    intervalConfigured: true,
    intervalMonths: validInterval,
    items,
    missingDateCount,
  };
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

export const LPG_PAYMENT_MODES: readonly LpgPaymentMode[] = [
  'Cash',
  'UPI',
  'Card',
  'QR',
  'Bank Transfer',
] as const;

export interface LpgPaymentModeTotals {
  received: number;
  reversed: number;
  net: number;
  count: number;
}

export interface LpgPaymentSummary {
  byMode: Record<LpgPaymentMode, LpgPaymentModeTotals>;
  totalReceived: number;
  totalReversed: number;
  netTotal: number;
  transactionCount: number;
}

function emptyModeTotals(): LpgPaymentModeTotals {
  return { received: 0, reversed: 0, net: 0, count: 0 };
}

/**
 * Deterministic payment summary across Cash, UPI, Card, QR, and Bank Transfer.
 * Reversals and Refund entries subtract from their mode's net total; original
 * records are never mutated or dropped.
 */
export function computeLpgPaymentSummary(
  transactions: readonly LpgPaymentTransactionRecord[],
  dateFilter?: string
): LpgPaymentSummary {
  const byMode: Record<LpgPaymentMode, LpgPaymentModeTotals> = {
    Cash: emptyModeTotals(),
    UPI: emptyModeTotals(),
    Card: emptyModeTotals(),
    QR: emptyModeTotals(),
    'Bank Transfer': emptyModeTotals(),
  };
  let totalReceived = 0;
  let totalReversed = 0;
  let transactionCount = 0;

  for (const tx of transactions) {
    if (dateFilter && tx.date !== dateFilter) continue;
    const mode: LpgPaymentMode =
      tx.mode in byMode ? tx.mode : 'Cash';
    const amt = Math.max(0, Number(tx.amount) || 0);
    const isOutflow = Boolean(tx.isReversal || tx.category === 'Refund');
    byMode[mode].count += 1;
    transactionCount += 1;
    if (isOutflow) {
      byMode[mode].reversed += amt;
      byMode[mode].net -= amt;
      totalReversed += amt;
    } else {
      byMode[mode].received += amt;
      byMode[mode].net += amt;
      totalReceived += amt;
    }
  }

  return {
    byMode,
    totalReceived,
    totalReversed,
    netTotal: totalReceived - totalReversed,
    transactionCount,
  };
}

export interface LpgRunningBalanceEntry {
  paymentId: string;
  signedAmount: number;
  runningBalance: number;
}

/**
 * Computes chronological running balance from oldest to newest transaction.
 * Reversals and Refund entries reduce the running balance cleanly.
 */
export function computeLpgRunningBalanceMap(
  transactions: readonly LpgPaymentTransactionRecord[],
  openingBalance = 0,
  modeFilter: 'ALL' | LpgPaymentMode = 'ALL'
): Map<string, LpgRunningBalanceEntry> {
  const filtered = transactions
    .filter((tx) => modeFilter === 'ALL' || tx.mode === modeFilter)
    .slice()
    .sort((a, b) => {
      const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (dateCmp !== 0) return dateCmp;
      const createdCmp = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      if (createdCmp !== 0) return createdCmp;
      return String(a.paymentId || '').localeCompare(String(b.paymentId || ''));
    });

  let balance = Number(openingBalance) || 0;
  const result = new Map<string, LpgRunningBalanceEntry>();
  for (const tx of filtered) {
    const amt = Math.max(0, Number(tx.amount) || 0);
    const isOutflow = Boolean(tx.isReversal || tx.category === 'Refund');
    const signedAmount = isOutflow ? -amt : amt;
    balance += signedAmount;
    result.set(tx.paymentId, {
      paymentId: tx.paymentId,
      signedAmount,
      runningBalance: balance,
    });
  }
  return result;
}

export interface LpgCollectionSettlementView {
  amountDue: number;
  amountCollected: number;
  balanceDue: number;
  paymentStatus: 'Paid' | 'Partial' | 'Pending';
  settlement: 'Settled' | 'Unsettled';
  hasReversal: boolean;
}

export function computeLpgCollectionSettlement(
  collection: LpgCollectionRecord,
  transactions: readonly LpgPaymentTransactionRecord[]
): LpgCollectionSettlementView {
  const amountDue = Math.max(0, Number(collection.amountDue) || 0);
  const linkedTxs = transactions.filter((tx) => tx.collectionId === collection.collectionId);
  const hasReversal = linkedTxs.some((tx) => Boolean(tx.isReversal || tx.reversedByPaymentId));
  let amountCollected: number;
  if (linkedTxs.length > 0) {
    const rawNet = linkedTxs.reduce((sum, tx) => {
      const amt = Math.max(0, Number(tx.amount) || 0);
      return tx.isReversal || tx.category === 'Refund' ? sum - amt : sum + amt;
    }, 0);
    amountCollected = Math.max(0, rawNet);
  } else {
    amountCollected = Math.max(0, Number(collection.amountCollected) || 0);
  }
  const balanceDue = Math.max(0, amountDue - amountCollected);
  const paymentStatus: 'Paid' | 'Partial' | 'Pending' =
    amountDue > 0 && balanceDue === 0
      ? 'Paid'
      : amountCollected > 0
        ? 'Partial'
        : 'Pending';
  return {
    amountDue,
    amountCollected,
    balanceDue,
    paymentStatus,
    settlement: paymentStatus === 'Paid' ? 'Settled' : 'Unsettled',
    hasReversal,
  };
}

// ---------------------------------------------------------------------------
// Phase 9: Today's Work (Asia/Kolkata) & Safe Bengali WhatsApp Helpers
// ---------------------------------------------------------------------------

export type LpgTodaysWorkFilterKey =
  | 'TODAY_FOLLOWUPS'
  | 'OVERDUE_FOLLOWUPS'
  | 'PENDING_DELIVERIES'
  | 'PAYMENT_DUES'
  | 'OPEN_COMPLAINTS'
  | 'HOSE_DUE';

export function isLpgFollowUpOpen(f: Pick<LpgFollowUpRecord, 'outcome'>): boolean {
  return (
    f.outcome === 'Open' ||
    f.outcome === 'Callback Requested' ||
    f.outcome === 'No Answer'
  );
}

export function isLpgDeliveryPending(d: Pick<LpgDeliveryRecord, 'status'>): boolean {
  return d.status !== 'Delivered';
}

export function isLpgComplaintOpen(c: Pick<LpgComplaintRecord, 'status'>): boolean {
  return c.status === 'Open' || c.status === 'Escalated to Distributor';
}

export function isLpgHoseDueItem(h: Pick<LpgHoseDueItem, 'status'>): boolean {
  return h.status === 'Overdue' || h.status === 'Due Soon';
}

export interface LpgTodaysWorkSummary {
  asOfDate: string;
  timezone: 'Asia/Kolkata';
  todayFollowUps: number;
  overdueFollowUps: number;
  pendingDeliveries: number;
  paymentDues: number;
  openComplaints: number;
  hoseDueCount: number;
  hoseIntervalConfigured: boolean;
}

/**
 * Single source of truth for Today's Work counts using Asia/Kolkata dates.
 * Uses the exact same row-level predicates as the filtered list views so
 * dashboard counts always match the opened list 1:1.
 */
export function computeLpgTodaysWork(params: {
  followUps: readonly LpgFollowUpRecord[];
  deliveries: readonly LpgDeliveryRecord[];
  collections: readonly LpgCollectionRecord[];
  paymentTransactions: readonly LpgPaymentTransactionRecord[];
  complaints: readonly LpgComplaintRecord[];
  hoseDue?: {
    intervalConfigured: boolean;
    items: readonly LpgHoseDueItem[];
  };
  todayIso?: string;
}): LpgTodaysWorkSummary {
  const asOfDate = params.todayIso || istTodayIso();
  const isIsoDate = (v?: string | null) => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));

  let todayFollowUps = 0;
  let overdueFollowUps = 0;
  for (const f of params.followUps) {
    if (!isLpgFollowUpOpen(f) || !isIsoDate(f.scheduledDate)) continue;
    if (f.scheduledDate === asOfDate) todayFollowUps += 1;
    else if (f.scheduledDate < asOfDate) overdueFollowUps += 1;
  }

  let pendingDeliveries = 0;
  for (const d of params.deliveries) {
    if (isLpgDeliveryPending(d)) pendingDeliveries += 1;
  }

  let paymentDues = 0;
  for (const col of params.collections) {
    if (computeLpgCollectionSettlement(col, params.paymentTransactions).balanceDue > 0) {
      paymentDues += 1;
    }
  }

  let openComplaints = 0;
  for (const c of params.complaints) {
    if (isLpgComplaintOpen(c)) openComplaints += 1;
  }

  const hoseIntervalConfigured = Boolean(params.hoseDue?.intervalConfigured);
  const hoseDueCount = hoseIntervalConfigured
    ? (params.hoseDue?.items ?? []).filter((item) => isLpgHoseDueItem(item)).length
    : 0;

  return {
    asOfDate,
    timezone: 'Asia/Kolkata',
    todayFollowUps,
    overdueFollowUps,
    pendingDeliveries,
    paymentDues,
    openComplaints,
    hoseDueCount,
    hoseIntervalConfigured,
  };
}

/**
 * Normalizes an Indian mobile number to 91XXXXXXXXXX for wa.me links.
 * Returns null when missing or invalid (strictly 10-digit Indian mobiles starting 6-9).
 */
export function normalizeIndianWhatsAppMobile(raw?: string | null): string | null {
  const text = String(raw || '').trim();
  if (!text) return null;
  let digits = text.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return `91${digits}`;
}

/**
 * Strips sensitive identifiers/secrets from outbound WhatsApp text:
 * - 17-digit full LPG IDs
 * - 12-digit Aadhaar numbers (plain, spaced, or hyphenated)
 * - Passwords, OTPs, MPINs, PINs (English and Bengali labels)
 */
export function sanitizeWhatsAppMessage(raw: string): string {
  return String(raw || '')
    // Redact 17-digit LPG IDs
    .replace(/(?<!\d)\d{17}(?!\d)/g, '[REDACTED]')
    // Redact 12-digit Aadhaar numbers
    .replace(/(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, '[REDACTED]')
    // Redact explicit secret key/value pairs
    .replace(
      /(password|passwd|pwd|otp|mpin|pin|পাসওয়ার্ড|পাসওয়ার্ড)\s*[:=-]\s*\S+/gi,
      '$1: [REDACTED]'
    )
    .trim();
}

export type BuildWhatsAppUrlResult =
  | { ok: true; url: string; phone: string; text: string }
  | { ok: false; reason: 'OPTED_OUT' | 'MISSING_MOBILE' | 'INVALID_MOBILE' };

export function buildLpgWhatsAppUrl(params: {
  mobile?: string | null;
  optOut?: boolean;
  message: string;
}): BuildWhatsAppUrlResult {
  if (params.optOut) {
    return { ok: false, reason: 'OPTED_OUT' };
  }
  const rawMobile = String(params.mobile || '').trim();
  if (!rawMobile) {
    return { ok: false, reason: 'MISSING_MOBILE' };
  }
  const phone = normalizeIndianWhatsAppMobile(rawMobile);
  if (!phone) {
    return { ok: false, reason: 'INVALID_MOBILE' };
  }
  const text = sanitizeWhatsAppMessage(params.message);
  return {
    ok: true,
    phone,
    text,
    url: `https://wa.me/${phone}?text=${encodeURIComponent(text)}`,
  };
}

export function buildBookingReminderWhatsAppText(params: {
  customerName?: string;
  consumerNumber?: string;
  dueDate: string;
  remindOnDate?: string;
  status?: string;
}): string {
  const name = String(params.customerName || 'গ্রাহক').trim() || 'গ্রাহক';
  const consumer = String(params.consumerNumber || '').trim();
  const consumerLine = consumer ? `কনজিউমার নং: ${consumer}\n` : '';
  const dueLine = params.dueDate ? `সম্ভাব্য তারিখ: ${params.dueDate}\n` : '';
  const lines = [
    `নমস্কার ${name},`,
    `MUN COMPUTER থেকে আপনার IndianOil LPG গ্যাস বুকিংয়ের অনুস্মারক পাঠানো হচ্ছে।`,
    `${consumerLine}${dueLine}গ্যাস বুক করতে অনুগ্রহ করে যোগাযোগ করুন বা দোকানে আসুন।`,
    `ধন্যবাদ — MUN COMPUTER`,
  ];
  return sanitizeWhatsAppMessage(lines.join('\n'));
}

export function buildPaymentDueWhatsAppText(params: {
  customerName?: string;
  itemName?: string;
  balanceDue: number;
  refId?: string;
}): string {
  const name = String(params.customerName || 'গ্রাহক').trim() || 'গ্রাহক';
  const item = String(params.itemName || 'LPG সেবা').trim();
  const refLine = params.refId ? `রেফারেন্স: ${params.refId}\n` : '';
  const amount = Math.max(0, Math.round(Number(params.balanceDue) || 0)).toLocaleString('en-IN');
  const lines = [
    `নমস্কার ${name},`,
    `MUN COMPUTER থেকে জানানো হচ্ছে যে আপনার "${item}" বাবদ ₹${amount} বকেয়া রয়েছে।`,
    `${refLine}অনুগ্রহ করে সুবিধামতো সময়ে দোকানে এসে বা UPI/Cash-এ পরিশোধ করুন।`,
    `ধন্যবাদ — MUN COMPUTER`,
  ];
  return sanitizeWhatsAppMessage(lines.join('\n'));
}


