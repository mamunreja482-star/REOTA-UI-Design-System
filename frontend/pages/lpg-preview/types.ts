export type LpgPreviewRole = 'ADMIN' | 'MANAGER' | 'STAFF' | 'AUDITOR';

export type LpgMainNavId =
  | 'dashboard'
  | 'crm'
  | 'operation'
  | 'application'
  | 'lpg'
  | 'reports'
  | 'settings';

export type LpgSubTabId =
  | 'overview'
  | 'consumers'
  | 'connections'
  | 'bookings'
  | 'booking-ref'
  | 'deliveries'
  | 'reminders'
  | 'followups'
  | 'services-products'
  | 'replacements'
  | 'payments'
  | 'cash-register'
  | 'passbook'
  | 'distributors'
  | 'complaints'
  | 'ai-assistant'
  | 'reports'
  | 'settings'
  | 'audit-logs';

export interface MockCrmCustomer {
  customerId: string; // Reuses existing CRM format MCC-YYYY-YY-NNNNNN
  erpRefNo: string; // MCR-YYYY-YY-NNNNNN
  fullName: string;
  fatherOrHusbandName: string;
  mobile: string;
  altMobile: string;
  village: string;
  address: string;
  district: string;
  pinCode: string;
  status: 'Active' | 'Inactive';
  smsConsent: boolean;
  whatsappConsent: boolean;
}

export interface LpgConnection {
  connectionId: string;
  customerId: string; // Foreign key to Existing CRM Customer Master
  consumerNumber: string; // Unique non-empty identifier (never keyed on mobile)
  lpgId: string; // 17-digit LPG ID
  connectionType: 'Domestic 14.2 kg' | 'Domestic 5 kg' | 'Commercial 19 kg';
  category: 'General' | 'Ujjwala' | 'Commercial';
  distributorId: string;
  svNumber: string;
  connectionDate: string;
  kycStatus: 'Verified' | 'Pending' | 'Incomplete';
  appRegistrationStatus: 'Registered' | 'Assisted Setup Pending' | 'Not Using App';
  appRegisteredMobileNote: string; // NO password, OTP, MPIN, PIN, or token ever stored
  activeStatus: 'Active' | 'Suspended' | 'Transferred';
  lastDeliveredDate: string | null;
}

export type BookingStatus = 'Draft' | 'Booked' | 'Pending Verification' | 'Delivered' | 'Cancelled';

export interface LpgBooking {
  bookingId: string;
  internalErpRef: string; // Distinct Internal ERP Ref No.
  officialBookingRef: string; // Official IndianOil Ref No. (empty when unverified)
  refVerificationStatus: 'Verified' | 'Pending Verification' | 'Mismatch' | 'Not Issued';
  connectionId: string;
  customerId: string;
  cylinderType: '14.2 kg Domestic' | '5 kg Domestic' | '19 kg Commercial';
  bookingDate: string;
  deliveryDate: string | null;
  status: BookingStatus;
  cylinderAmount: number;
  serviceFee: number; // Configurable local shop fee (not official IndianOil charge)
  paidAmount: number;
  paymentMode: 'Cash' | 'UPI' | 'Card' | 'Due';
  notes: string;
  createdBy: string;
}

export interface LpgReminderRule {
  version: number;
  basis: 'Booking Date' | 'Delivery Date';
  intervalDays: number; // 25 / 45 / Custom
  advanceDays: number; // 3 / 7 / 10 / Custom
  scope: 'All Domestic' | 'All Connections' | 'Ujjwala Only' | 'Commercial Only';
  effectiveDate: string;
  reason: string;
  updatedBy: string;
  updatedAt: string;
}

export interface LpgDelivery {
  deliveryId: string;
  bookingId: string;
  connectionId: string;
  customerName: string;
  consumerNumber: string;
  deliveryDate: string;
  cylinderSerialOut: string;
  cylinderSerialIn: string;
  deliveryStaff: string;
  status: 'Scheduled' | 'Out for Delivery' | 'Delivered' | 'Failed Attempt';
  receiverNote: string;
}

export interface LpgFollowUp {
  followUpId: string;
  connectionId: string;
  customerName: string;
  channel: 'Phone Call' | 'SMS' | 'WhatsApp' | 'Walk-in';
  scheduledDate: string;
  outcome: 'Confirmed Booking' | 'Callback Requested' | 'No Answer' | 'Opted Out' | 'Open';
  note: string;
  createdBy: string;
}

export interface LpgCatalogItem {
  itemId: string;
  name: string;
  kind: 'Service' | 'Product';
  category: 'Booking Assistance' | 'KYC / Transfer' | 'Safety Hose' | 'Regulator' | 'Stove / Burner' | 'Accessory';
  unitPrice: number;
  stockQty: number | null; // null for services
  reorderLevel: number | null;
  priceSourceNote: string;
}

export interface LpgReplacement {
  replacementId: string;
  connectionId: string;
  customerName: string;
  itemName: string;
  oldSerial: string;
  newSerial: string;
  reason: string;
  chargeAmount: number;
  replacedDate: string;
  approvedBy: string;
  immutableLock: true;
}

export type PaymentCategory =
  | 'Cylinder Value'
  | 'Delivery / Handling Charge'
  | 'Local Service Fee'
  | 'Product Sale'
  | 'Replacement Charge'
  | 'Refund';

export interface LpgPaymentEntry {
  paymentId: string;
  erpReceiptNo: string;
  customerId: string;
  customerName: string;
  bookingId: string | null;
  category: PaymentCategory;
  amount: number;
  mode: 'Cash' | 'UPI' | 'Bank Transfer';
  date: string;
  recordedBy: string;
  remarks: string;
}

export interface LpgCashRegisterState {
  date: string;
  openingBalance: number;
  otherReceipts: number;
  expenses: number;
  refunds: number;
  bankDeposits: number;
  notes: string;
}

export interface LpgDistributor {
  distributorId: string;
  name: string;
  code: string;
  contactPerson: string;
  phone: string;
  areaCovered: string;
  serviceWindow: string;
  notes: string;
}

export interface LpgComplaint {
  complaintId: string;
  connectionId: string;
  customerName: string;
  type: 'Delayed Delivery' | 'Ref Verification' | 'Defective Regulator/Hose' | 'Billing Query' | 'Feedback';
  priority: 'Low' | 'Medium' | 'High';
  status: 'Open' | 'Escalated to Distributor' | 'Resolved' | 'Closed';
  summary: string;
  createdDate: string;
  resolutionNote: string;
}

export interface LpgAuditEntry {
  auditId: string;
  timestamp: string;
  actor: string;
  role: LpgPreviewRole;
  action: string;
  entity: string;
  summary: string;
}

export interface LpgNotificationPreview {
  id: string;
  customerName: string;
  mobile: string;
  channel: 'SMS' | 'WhatsApp';
  template: string;
  consentStatus: 'Granted' | 'Missing';
  status: 'Blocked (No Consent)' | 'Demo Preview Only (Not Sent)';
  timestamp: string;
}
