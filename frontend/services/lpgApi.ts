import { securityRequest } from './securityApi';
import type {
  LpgAgencyType,
  LpgAiAuditLogRecord,
  LpgAuditLogRecord,
  LpgBookingEventRecord,
  LpgBookingRecord,
  LpgBookingStatus,
  LpgCashClosingRecord,
  LpgCashRegisterRecord,
  LpgCollectionRecord,
  LpgComplaintRecord,
  LpgConnectionRecord,
  LpgCylinderVariant,
  LpgDeliveryRecord,
  LpgDistributorRecord,
  LpgDistributorStatus,
  LpgExpenseRecord,
  LpgFollowUpRecord,
  LpgNotificationRecord,
  LpgPaymentCategory,
  LpgPaymentMode,
  LpgPaymentTransactionRecord,
  LpgPortalReference,
  LpgProductHistoryRecord,
  LpgProductRecord,
  LpgRefVerificationStatus,
  LpgReminderBasis,
  LpgReminderResult,
  LpgReminderRuleRecord,
  LpgReminderScope,
  LpgServiceRecord,
  LpgSettingsRecord,
  LpgStockBucket,
  LpgStockMovementRecord,
  LpgStockMovementType,
  LpgStockSummaryPayload,
  LpgStockVerificationRecord,
} from '../../shared/lpgTypes';
import { istTodayIso } from '../../shared/lpgTypes';

export interface LpgCrmConsumerSnapshot {
  customerId: string;
  erpRefNo: string;
  fullName: string;
  fatherOrHusbandName: string;
  mobile: string;
  altMobile: string;
  village: string;
  address: string;
  district: string;
  pinCode: string;
  status: string;
  smsConsent: boolean;
  whatsappConsent: boolean;
}

export interface LpgOverviewPayload {
  role: string;
  distributors: LpgDistributorRecord[];
  connections: LpgConnectionRecord[];
  bookings: LpgBookingRecord[];
  bookingEvents: LpgBookingEventRecord[];
  reminderRules: LpgReminderRuleRecord[];
  reminders: LpgReminderResult[];
  followUps: LpgFollowUpRecord[];
  deliveries: LpgDeliveryRecord[];
  services: LpgServiceRecord[];
  products: LpgProductRecord[];
  productHistory: LpgProductHistoryRecord[];
  collections: LpgCollectionRecord[];
  paymentTransactions: LpgPaymentTransactionRecord[];
  cashRegister: LpgCashRegisterRecord;
  cashClosings: LpgCashClosingRecord[];
  stock: LpgStockSummaryPayload;
  expenses: LpgExpenseRecord[];
  notifications: LpgNotificationRecord[];
  complaints: LpgComplaintRecord[];
  aiAuditLogs: LpgAiAuditLogRecord[];
  auditLogs: LpgAuditLogRecord[];
  settings: LpgSettingsRecord;
}

export type LpgErrorCategory = 'NOT_FOUND_404' | 'OFFLINE' | 'SERVER_5XX' | 'CLIENT_ERROR';
export type LpgFallbackMode = 'none' | 'offline-draft' | 'server-error';

export function classifyLpgError(err: unknown): LpgErrorCategory {
  if (!err || typeof err !== 'object') {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'OFFLINE';
    return 'CLIENT_ERROR';
  }
  const e = err as { status?: number; name?: string; code?: string; message?: string };
  const status = typeof e.status === 'number' ? e.status : undefined;
  const msg = String(e.message ?? '');

  // HTTP 404 must ALWAYS be surfaced as a real error — never swallowed into a local draft.
  if (status === 404 || /\bHTTP\s*404\b/i.test(msg) || /\b404\b.*not found/i.test(msg)) {
    return 'NOT_FOUND_404';
  }

  // Server 5xx errors may fall back to a clearly badged draft snapshot.
  if (status !== undefined && status >= 500 && status < 600) {
    return 'SERVER_5XX';
  }
  if (/\bHTTP\s*5\d{2}\b/i.test(msg) || /\b5\d{2}\b.*(?:internal server|bad gateway|service unavailable|gateway timeout)/i.test(msg)) {
    return 'SERVER_5XX';
  }

  // Other explicit HTTP 4xx errors must be shown as real errors.
  if (status !== undefined && status >= 400 && status < 500) {
    return 'CLIENT_ERROR';
  }

  // Network offline errors (status 0, fetch TypeError, or browser offline).
  if (
    status === 0 ||
    (typeof navigator !== 'undefined' && navigator.onLine === false) ||
    e.name === 'TypeError' ||
    /failed to fetch|networkerror|network request failed|load failed|offline|econnrefused|enotfound/i.test(msg)
  ) {
    return 'OFFLINE';
  }

  return 'CLIENT_ERROR';
}

function unwrap<T>(res: { success?: boolean; data?: T; message?: string; error?: unknown }): T {
  if (!res.success) {
    throw new Error(res.message || 'LPG request failed.');
  }
  return res.data as T;
}

export function isLpgEndpointNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number; code?: string; message?: string };
  if (e.status === 404) return true;
  const msg = String(e.message ?? '');
  return /\bHTTP\s*404\b/i.test(msg) || /\b404\b.*not found/i.test(msg);
}

export function createEmptyLpgOverview(role = 'STAFF'): LpgOverviewPayload {
  const todayIst = istTodayIso();
  return {
    role,
    distributors: [],
    connections: [],
    bookings: [],
    bookingEvents: [],
    reminderRules: [],
    reminders: [],
    followUps: [],
    deliveries: [],
    services: [],
    products: [],
    productHistory: [],
    collections: [],
    paymentTransactions: [],
    cashRegister: {
      date: todayIst,
      openingBalance: 0,
      cashReceived: 0,
      otherReceipts: 0,
      expenses: 0,
      refunds: 0,
      bankDeposits: 0,
      expectedClosingCash: 0,
      notes: '',
      updatedBy: '',
      updatedAt: '',
    },
    cashClosings: [],
    stock: {
      asOfDate: todayIst,
      variants: [
        { variant: '14.2 kg', filled: 0, empty: 0, total: 0, receivedFilledToday: 0, deliveredFilledToday: 0, emptiesInToday: 0, emptiesReturnedToday: 0, lastVerification: null, varianceStatus: 'Not verified' },
        { variant: '5.0 kg', filled: 0, empty: 0, total: 0, receivedFilledToday: 0, deliveredFilledToday: 0, emptiesInToday: 0, emptiesReturnedToday: 0, lastVerification: null, varianceStatus: 'Not verified' },
        { variant: '19 kg', filled: 0, empty: 0, total: 0, receivedFilledToday: 0, deliveredFilledToday: 0, emptiesInToday: 0, emptiesReturnedToday: 0, lastVerification: null, varianceStatus: 'Not verified' },
      ],
      totals: { filled: 0, empty: 0, total: 0 },
      overallStatus: 'Not verified',
      movements: [],
      verifications: [],
    },
    expenses: [],
    notifications: [],
    complaints: [],
    aiAuditLogs: [],
    auditLogs: [],
    settings: {
      moduleEnabled: false,
      officialChargeDisclaimer: '',
      smsProviderConfigured: false,
      whatsappProviderConfigured: false,
      requireRefVerificationBeforeDelivery: false,
      updatedBy: '',
      updatedAt: '',
    },
  };
}

export function resolveOverviewFallback(err: unknown): {
  overview: LpgOverviewPayload;
  fallbackMode: LpgFallbackMode;
  statusMessage: string;
  /** @deprecated Always false — HTTP 404 now throws as a real error instead of returning a draft fallback. */
  readonly endpointMissing404: false;
} | null {
  const category = classifyLpgError(err);
  if (category === 'OFFLINE') {
    return {
      overview: createEmptyLpgOverview(),
      fallbackMode: 'offline-draft',
      statusMessage: 'Offline draft — network unavailable. Showing local draft shell until connection returns.',
      endpointMissing404: false,
    };
  }
  if (category === 'SERVER_5XX') {
    return {
      overview: createEmptyLpgOverview(),
      fallbackMode: 'server-error',
      statusMessage: 'Server error (5xx) — showing temporary local draft view while the server recovers.',
      endpointMissing404: false,
    };
  }
  // 404 and other 4xx errors MUST throw as real errors.
  return null;
}

export const lpgApi = {
  async getOverview(): Promise<LpgOverviewPayload> {
    const res = await securityRequest<LpgOverviewPayload>('/api/v1/lpg/overview');
    return unwrap(res);
  },

  async getOverviewSafe(loader: () => Promise<LpgOverviewPayload> = () => lpgApi.getOverview()): Promise<{
    overview: LpgOverviewPayload;
    fallbackMode: LpgFallbackMode;
    statusMessage: string;
    /** @deprecated Always false — HTTP 404 now throws as a real error instead of returning a draft fallback. */
    readonly endpointMissing404: false;
  }> {
    try {
      const overview = await loader();
      return { overview, fallbackMode: 'none', statusMessage: '', endpointMissing404: false };
    } catch (err) {
      const fallback = resolveOverviewFallback(err);
      if (fallback) return fallback;
      throw err;
    }
  },

  async getDistributors(): Promise<LpgDistributorRecord[]> {
    const res = await securityRequest<LpgDistributorRecord[]>('/api/v1/lpg/distributors');
    return unwrap(res);
  },

  async getStock(date?: string): Promise<LpgStockSummaryPayload> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : '';
    const res = await securityRequest<LpgStockSummaryPayload>(`/api/v1/lpg/stock${qs}`);
    return unwrap(res);
  },

  async recordStockMovement(payload: {
    date?: string;
    variant: LpgCylinderVariant;
    bucket: LpgStockBucket;
    movementType: LpgStockMovementType;
    quantity: number;
    referenceId?: string;
    reason: string;
  }): Promise<LpgStockMovementRecord> {
    const res = await securityRequest<LpgStockMovementRecord>('/api/v1/lpg/stock/movements', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async verifyStock(payload: {
    date?: string;
    variant: LpgCylinderVariant;
    countedFilled: number;
    countedEmpty: number;
    notes?: string;
  }): Promise<LpgStockVerificationRecord> {
    const res = await securityRequest<LpgStockVerificationRecord>('/api/v1/lpg/stock/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async reverseStockMovement(movementId: string, reason: string): Promise<LpgStockMovementRecord> {
    const res = await securityRequest<LpgStockMovementRecord>(
      `/api/v1/lpg/stock/movements/${encodeURIComponent(movementId)}/reverse`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
    return unwrap(res);
  },

  async getAuditLogs(): Promise<LpgAuditLogRecord[]> {
    const res = await securityRequest<LpgAuditLogRecord[]>('/api/v1/lpg/audit-logs');
    return unwrap(res);
  },

  async searchConsumers(q = ''): Promise<LpgCrmConsumerSnapshot[]> {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    const res = await securityRequest<LpgCrmConsumerSnapshot[]>(`/api/v1/lpg/consumers${qs}`);
    return unwrap(res);
  },

  async createDistributor(payload: {
    name: string;
    code: string;
    agencyType?: LpgAgencyType;
    status?: LpgDistributorStatus;
    contactPerson: string;
    phone: string;
    areaCovered: string;
    serviceWindow: string;
    notes: string;
  }): Promise<LpgDistributorRecord> {
    const res = await securityRequest<LpgDistributorRecord>('/api/v1/lpg/distributors', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async createConnection(payload: {
    customerId: string;
    consumerNumber: string;
    lpgId: string;
    connectionType: LpgConnectionRecord['connectionType'];
    category: LpgConnectionRecord['category'];
    distributorId: string;
    svNumber: string;
    connectionDate: string;
    kycStatus: LpgConnectionRecord['kycStatus'];
    appRegistrationStatus: LpgConnectionRecord['appRegistrationStatus'];
    appRegistrationNote: string;
    cscFee?: number;
    govtFee?: number;
    portalReferences?: LpgPortalReference[];
    followUpSlot?: string;
    nextRefillDueDate?: string | null;
    aadhaarLast4?: string;
    remarks?: string;
    smsConsent?: boolean;
    whatsappConsent?: boolean;
  }): Promise<LpgConnectionRecord> {
    const res = await securityRequest<LpgConnectionRecord>('/api/v1/lpg/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async createBooking(payload: {
    connectionId: string;
    customerId: string;
    cylinderType: LpgBookingRecord['cylinderType'];
    bookingDate: string;
    status: LpgBookingStatus;
    officialBookingRef: string;
    cylinderAmount: number;
    serviceFee: number;
    paymentMode: LpgBookingRecord['paymentMode'];
    notes: string;
  }): Promise<LpgBookingRecord> {
    const res = await securityRequest<LpgBookingRecord>('/api/v1/lpg/bookings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async updateBookingRef(
    bookingId: string,
    payload: { officialBookingRef: string; refVerificationStatus: LpgRefVerificationStatus; note?: string }
  ): Promise<LpgBookingRecord> {
    const res = await securityRequest<LpgBookingRecord>(`/api/v1/lpg/bookings/${encodeURIComponent(bookingId)}/reference`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async updateBookingStatus(
    bookingId: string,
    payload: { status: LpgBookingStatus; deliveryDate?: string | null }
  ): Promise<LpgBookingRecord> {
    const res = await securityRequest<LpgBookingRecord>(`/api/v1/lpg/bookings/${encodeURIComponent(bookingId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async saveReminderRule(payload: {
    basis: LpgReminderBasis;
    intervalDays: number;
    advanceDays: number;
    scope: LpgReminderScope;
    effectiveDate: string;
    reason: string;
  }): Promise<LpgReminderRuleRecord> {
    const res = await securityRequest<LpgReminderRuleRecord>('/api/v1/lpg/reminder-rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async previewReminders(params: { basis: LpgReminderBasis; intervalDays: number; advanceDays: number }): Promise<LpgReminderResult[]> {
    const qs = `?basis=${encodeURIComponent(params.basis)}&intervalDays=${params.intervalDays}&advanceDays=${params.advanceDays}`;
    const res = await securityRequest<LpgReminderResult[]>(`/api/v1/lpg/reminders${qs}`);
    return unwrap(res);
  },

  async createFollowUp(payload: {
    connectionId: string;
    channel: LpgFollowUpRecord['channel'];
    scheduledDate: string;
    outcome: LpgFollowUpRecord['outcome'];
    note: string;
  }): Promise<LpgFollowUpRecord> {
    const res = await securityRequest<LpgFollowUpRecord>('/api/v1/lpg/followups', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async saveDelivery(payload: {
    deliveryId?: string;
    bookingId: string;
    connectionId: string;
    deliveryDate: string;
    cylinderSerialOut: string;
    cylinderSerialIn: string;
    deliveryStaff: string;
    status: LpgDeliveryRecord['status'];
    receiverNote: string;
  }): Promise<LpgDeliveryRecord> {
    const res = await securityRequest<LpgDeliveryRecord>('/api/v1/lpg/deliveries', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async createService(payload: { name: string; category: string; unitPrice: number }): Promise<LpgServiceRecord> {
    const res = await securityRequest<LpgServiceRecord>('/api/v1/lpg/services', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async createProduct(payload: {
    name: string;
    category: string;
    unitPrice: number;
    stockQty: number;
    reorderLevel: number;
    sku?: string;
  }): Promise<LpgProductRecord> {
    const res = await securityRequest<LpgProductRecord>('/api/v1/lpg/products', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async adjustStock(productId: string, delta: number, reason: string): Promise<LpgProductRecord> {
    const res = await securityRequest<LpgProductRecord>(`/api/v1/lpg/products/${encodeURIComponent(productId)}/stock`, {
      method: 'POST',
      body: JSON.stringify({ delta, reason }),
    });
    return unwrap(res);
  },

  async recordReplacement(payload: {
    connectionId: string;
    productId?: string | null;
    itemName: string;
    oldSerial: string;
    newSerial: string;
    reason: string;
    chargeAmount: number;
  }): Promise<LpgProductHistoryRecord> {
    const res = await securityRequest<LpgProductHistoryRecord>('/api/v1/lpg/replacements', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async recordPayment(payload: {
    customerId: string;
    bookingId?: string | null;
    category: LpgPaymentCategory;
    amount: number;
    mode: LpgPaymentMode;
    remarks: string;
  }): Promise<LpgPaymentTransactionRecord> {
    const res = await securityRequest<LpgPaymentTransactionRecord>('/api/v1/lpg/payments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async updateCashRegister(payload: {
    date: string;
    openingBalance: number;
    otherReceipts: number;
    expenses: number;
    refunds: number;
    bankDeposits: number;
    notes: string;
  }): Promise<LpgCashRegisterRecord> {
    const res = await securityRequest<LpgCashRegisterRecord>('/api/v1/lpg/cash-register', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async closeCashRegister(payload: { date: string; actualCountedCash: number; notes: string }): Promise<LpgCashClosingRecord> {
    const res = await securityRequest<LpgCashClosingRecord>('/api/v1/lpg/cash-closings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async sendNotification(payload: { customerId: string; channel: 'SMS' | 'WhatsApp'; template: string }): Promise<LpgNotificationRecord> {
    const res = await securityRequest<LpgNotificationRecord>('/api/v1/lpg/notifications/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async createComplaint(payload: {
    connectionId: string;
    type: LpgComplaintRecord['type'];
    priority: LpgComplaintRecord['priority'];
    summary: string;
  }): Promise<LpgComplaintRecord> {
    const res = await securityRequest<LpgComplaintRecord>('/api/v1/lpg/complaints', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async updateComplaint(complaintId: string, payload: { status: LpgComplaintRecord['status']; resolutionNote?: string }): Promise<LpgComplaintRecord> {
    const res = await securityRequest<LpgComplaintRecord>(`/api/v1/lpg/complaints/${encodeURIComponent(complaintId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async updateSettings(payload: Partial<Pick<LpgSettingsRecord, 'moduleEnabled' | 'officialChargeDisclaimer' | 'requireRefVerificationBeforeDelivery'>>): Promise<LpgSettingsRecord> {
    const res = await securityRequest<LpgSettingsRecord>('/api/v1/lpg/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return unwrap(res);
  },

  async askAi(query: string): Promise<{ mode: string; providerConfigured: boolean; answer: string; citations: string[] }> {
    const res = await securityRequest<{ mode: string; providerConfigured: boolean; answer: string; citations: string[] }>('/api/v1/lpg/ai-assistant', {
      method: 'POST',
      body: JSON.stringify({ query }),
    });
    return unwrap(res);
  },
};
