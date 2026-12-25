import { securityRequest } from './securityApi';
import { API_SYNC_TOPICS, emitApiSyncTopic } from './realtimeApiSync';
import type {
  LpgAiAuditLogRecord,
  LpgAuditLogRecord,
  LpgBookingEventRecord,
  LpgBookingRecord,
  LpgBookingStatus,
  LpgCaseRecord,
  LpgCashClosingRecord,
  LpgCashRegisterRecord,
  LpgCollectionRecord,
  LpgComplaintRecord,
  LpgConnectionRecord,
  LpgCustomerProfile,
  LpgCylinderHolderType,
  LpgCylinderMovementRecord,
  LpgCylinderStockRow,
  LpgCylinderVariant,
  LpgDeliveryRecord,
  LpgDistributorRecord,
  LpgEkycStatus,
  LpgExpenseRecord,
  LpgFollowUpRecord,
  LpgHoseDueItem,
  LpgNotificationRecord,
  LpgPaymentCategory,
  LpgPaymentMode,
  LpgPaymentSummary,
  LpgPaymentTransactionRecord,
  LpgProductHistoryRecord,
  LpgProductRecord,
  LpgRefVerificationStatus,
  LpgReminderBasis,
  LpgReminderResult,
  LpgReminderRuleRecord,
  LpgReminderScope,
  LpgServiceRecord,
  LpgSettingsRecord,
  LpgTodaysWorkSummary,
} from '../../shared/lpgTypes';

export interface LpgCrmConsumerSnapshot {
  customerId: string;
  erpRefNo: string;
  fullName: string;
  fatherOrHusbandName: string;
  mobile: string;
  altMobile: string;
  whatsapp?: string;
  aadhaarLast4?: string;
  aadhaarMasked?: string;
  panMasked?: string;
  village: string;
  areaType?: '' | 'Rural' | 'Urban';
  blockMunicipalityId?: string;
  blockMunicipality?: string;
  wardId?: string;
  wardNo?: string;
  address: string;
  district: string;
  pinCode: string;
  country?: string;
  status: string;
  smsConsent: boolean;
  whatsappConsent: boolean;
  lpgProfile?: LpgCustomerProfile | null;
  hasIndianOilAppPassword?: boolean;
}

export interface LpgConnectionSearchRow extends LpgConnectionRecord {
  customerName?: string;
}

export interface LpgOverviewPayload {
  role: string;
  canEditDistributors?: boolean;
  distributors: LpgDistributorRecord[];
  connections: LpgConnectionRecord[];
  bookings: LpgBookingRecord[];
  bookingEvents: LpgBookingEventRecord[];
  reminderRules: LpgReminderRuleRecord[];
  reminders: LpgReminderResult[];
  hoseDue?: {
    asOfDate: string;
    intervalConfigured: boolean;
    intervalMonths: number | null;
    items: LpgHoseDueItem[];
    missingDateCount: number;
  };
  todaysWork?: LpgTodaysWorkSummary;
  followUps: LpgFollowUpRecord[];
  deliveries: LpgDeliveryRecord[];
  cylinderStock?: LpgCylinderStockRow[];
  cylinderMovements?: LpgCylinderMovementRecord[];
  services: LpgServiceRecord[];
  products: LpgProductRecord[];
  productHistory: LpgProductHistoryRecord[];
  collections: LpgCollectionRecord[];
  paymentTransactions: LpgPaymentTransactionRecord[];
  paymentSummary?: LpgPaymentSummary;
  cashRegister: LpgCashRegisterRecord;
  cashClosings: LpgCashClosingRecord[];
  expenses: LpgExpenseRecord[];
  notifications: LpgNotificationRecord[];
  complaints: LpgComplaintRecord[];
  aiAuditLogs: LpgAiAuditLogRecord[];
  auditLogs: LpgAuditLogRecord[];
  settings: LpgSettingsRecord;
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
  const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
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

export const lpgApi = {
  async getOverview(): Promise<LpgOverviewPayload> {
    const res = await securityRequest<LpgOverviewPayload>('/api/v1/lpg/overview');
    return unwrap(res);
  },

  async getOverviewSafe(): Promise<{
    overview: LpgOverviewPayload;
    endpointMissing404: boolean;
  }> {
    try {
      const overview = await lpgApi.getOverview();
      return { overview, endpointMissing404: false };
    } catch (err) {
      if (isLpgEndpointNotFoundError(err)) {
        return { overview: createEmptyLpgOverview(), endpointMissing404: true };
      }
      throw err;
    }
  },

  async searchConsumers(q = ''): Promise<LpgCrmConsumerSnapshot[]> {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    const res = await securityRequest<LpgCrmConsumerSnapshot[]>(`/api/v1/lpg/consumers${qs}`);
    return unwrap(res);
  },

  async createDistributor(payload: {
    name: string;
    code: string;
    contactPerson: string;
    phone: string;
    areaCovered: string;
    areaOfficeName?: string;
    areaOfficeAddress?: string;
    serviceWindow: string;
    notes: string;
  }): Promise<LpgDistributorRecord> {
    const res = await securityRequest<LpgDistributorRecord>('/api/v1/lpg/distributors', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { distributorId: saved.distributorId });
    return saved;
  },

  async updateDistributor(
    distributorId: string,
    payload: {
      name?: string;
      code?: string;
      contactPerson?: string;
      phone?: string;
      areaCovered?: string;
      areaOfficeName?: string;
      areaOfficeAddress?: string;
      serviceWindow?: string;
      notes?: string;
    }
  ): Promise<LpgDistributorRecord> {
    const res = await securityRequest<LpgDistributorRecord>(
      `/api/v1/lpg/distributors/${encodeURIComponent(distributorId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { distributorId: saved.distributorId });
    return saved;
  },

  async listConnections(): Promise<LpgConnectionSearchRow[]> {
    const res = await securityRequest<LpgConnectionSearchRow[]>('/api/v1/lpg/connections');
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
    ekycStatus?: LpgEkycStatus;
    ekycDate?: string | null;
    surakshaHoseReplacedDate?: string | null;
    whatsappOptOut?: boolean;
    whatsappOptOutDate?: string | null;
    appRegistrationStatus: LpgConnectionRecord['appRegistrationStatus'];
    appRegistrationNote: string;
    indianOilAppPassword?: string;
  }): Promise<LpgConnectionRecord> {
    const res = await securityRequest<LpgConnectionRecord>('/api/v1/lpg/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg, API_SYNC_TOPICS.customers], { connectionId: saved.connectionId });
    return saved;
  },

  async updateConnection(
    connectionId: string,
    payload: {
      customerId?: string;
      consumerNumber?: string;
      lpgId?: string;
      connectionType?: LpgConnectionRecord['connectionType'];
      category?: LpgConnectionRecord['category'];
      distributorId?: string;
      svNumber?: string;
      kycStatus?: LpgConnectionRecord['kycStatus'];
      ekycStatus?: LpgEkycStatus;
      ekycDate?: string | null;
      surakshaHoseReplacedDate?: string | null;
      whatsappOptOut?: boolean;
      whatsappOptOutDate?: string | null;
      appRegistrationStatus?: LpgConnectionRecord['appRegistrationStatus'];
      appRegistrationNote?: string;
      indianOilAppPassword?: string;
      clearAppPassword?: boolean;
    }
  ): Promise<LpgConnectionRecord> {
    const res = await securityRequest<LpgConnectionRecord>(
      `/api/v1/lpg/connections/${encodeURIComponent(connectionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg, API_SYNC_TOPICS.customers], { connectionId: saved.connectionId });
    return saved;
  },

  async updateConnectionEkyc(
    connectionId: string,
    payload: { ekycStatus: LpgEkycStatus; ekycDate?: string | null }
  ): Promise<LpgConnectionRecord> {
    const res = await securityRequest<LpgConnectionRecord>(
      `/api/v1/lpg/connections/${encodeURIComponent(connectionId)}/ekyc`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg, API_SYNC_TOPICS.customers], { connectionId: saved.connectionId });
    return saved;
  },

  async updateConnectionHoseDate(
    connectionId: string,
    surakshaHoseReplacedDate: string | null
  ): Promise<LpgConnectionRecord> {
    const res = await securityRequest<LpgConnectionRecord>(
      `/api/v1/lpg/connections/${encodeURIComponent(connectionId)}/hose`,
      {
        method: 'PATCH',
        body: JSON.stringify({ surakshaHoseReplacedDate }),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg, API_SYNC_TOPICS.customers], { connectionId: saved.connectionId });
    return saved;
  },

  async updateConnectionWhatsAppOptOut(
    connectionId: string,
    whatsappOptOut: boolean
  ): Promise<LpgConnectionRecord> {
    const res = await securityRequest<LpgConnectionRecord>(
      `/api/v1/lpg/connections/${encodeURIComponent(connectionId)}/whatsapp-opt-out`,
      {
        method: 'PATCH',
        body: JSON.stringify({ whatsappOptOut }),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg, API_SYNC_TOPICS.customers], { connectionId: saved.connectionId });
    return saved;
  },

  async getTodaysWork(): Promise<LpgTodaysWorkSummary> {
    const res = await securityRequest<LpgTodaysWorkSummary>('/api/v1/lpg/todays-work');
    return unwrap(res);
  },

  async getHoseDueList(): Promise<{
    asOfDate: string;
    intervalConfigured: boolean;
    intervalMonths: number | null;
    items: LpgHoseDueItem[];
    missingDateCount: number;
  }> {
    const res = await securityRequest<{
      asOfDate: string;
      intervalConfigured: boolean;
      intervalMonths: number | null;
      items: LpgHoseDueItem[];
      missingDateCount: number;
    }>('/api/v1/lpg/hose-due-list');
    return unwrap(res);
  },

  async revealConnectionPassword(connectionId: string): Promise<{
    connectionId: string;
    consumerNumber: string;
    password: string;
  }> {
    const res = await securityRequest<{
      connectionId: string;
      consumerNumber: string;
      password: string;
    }>(`/api/v1/lpg/connections/${encodeURIComponent(connectionId)}/reveal-password`, {
      method: 'POST',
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
    idempotencyKey?: string;
    adminOverride?: boolean;
    overrideReason?: string;
  }): Promise<LpgBookingRecord> {
    const res = await securityRequest<LpgBookingRecord>('/api/v1/lpg/bookings', {
      method: 'POST',
      headers: payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { bookingId: saved.bookingId });
    return saved;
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
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg, API_SYNC_TOPICS.customers], { bookingId: saved.bookingId });
    return saved;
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
    cylinderVariant?: LpgCylinderVariant;
    emptyReturned?: boolean;
    deliveryStaff: string;
    status: LpgDeliveryRecord['status'];
    receiverNote: string;
  }): Promise<LpgDeliveryRecord> {
    const res = await securityRequest<LpgDeliveryRecord>('/api/v1/lpg/deliveries', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { deliveryId: saved.deliveryId });
    return saved;
  },

  async getCylinderRegister(): Promise<{
    stock: LpgCylinderStockRow[];
    movements: LpgCylinderMovementRecord[];
    holderSummary: Array<{
      holderType: LpgCylinderHolderType;
      holderName: string;
      filledDeltaNet: number;
      emptyDeltaNet: number;
      movementCount: number;
    }>;
  }> {
    const res = await securityRequest<{
      stock: LpgCylinderStockRow[];
      movements: LpgCylinderMovementRecord[];
      holderSummary: Array<{
        holderType: LpgCylinderHolderType;
        holderName: string;
        filledDeltaNet: number;
        emptyDeltaNet: number;
        movementCount: number;
      }>;
    }>('/api/v1/lpg/cylinders');
    return unwrap(res);
  },

  async adjustCylinderStock(payload: {
    variant: LpgCylinderVariant;
    filledDelta: number;
    emptyDelta: number;
    holderType: LpgCylinderHolderType;
    holderName: string;
    holderId?: string | null;
    date?: string;
    reason: string;
    serialOut?: string;
    serialIn?: string;
  }): Promise<{ stock: LpgCylinderStockRow; movement: LpgCylinderMovementRecord }> {
    const res = await securityRequest<{ stock: LpgCylinderStockRow; movement: LpgCylinderMovementRecord }>(
      '/api/v1/lpg/cylinders/adjust',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { movementId: saved.movement.movementId });
    return saved;
  },

  async createService(payload: {
    name: string;
    category: string;
    unitPrice: number;
    distributorId?: string;
  }): Promise<LpgServiceRecord> {
    const res = await securityRequest<LpgServiceRecord>('/api/v1/lpg/services', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { serviceId: saved.serviceId });
    return saved;
  },

  async updateService(
    serviceId: string,
    payload: Partial<Pick<LpgServiceRecord, 'name' | 'category' | 'unitPrice' | 'distributorId' | 'priceDisclaimer' | 'active'>>
  ): Promise<LpgServiceRecord> {
    const res = await securityRequest<LpgServiceRecord>(`/api/v1/lpg/services/${encodeURIComponent(serviceId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { serviceId: saved.serviceId });
    return saved;
  },

  async archiveService(
    serviceId: string,
    reason = ''
  ): Promise<{ item: LpgServiceRecord; archived: true; hasHistory: boolean }> {
    const res = await securityRequest<{ item: LpgServiceRecord; archived: true; hasHistory: boolean }>(
      `/api/v1/lpg/services/${encodeURIComponent(serviceId)}`,
      {
        method: 'DELETE',
        body: JSON.stringify({ reason }),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { serviceId });
    return saved;
  },

  async createProduct(payload: {
    name: string;
    category: string;
    unitPrice: number;
    stockQty: number;
    reorderLevel: number;
    sku?: string;
    distributorId?: string;
  }): Promise<LpgProductRecord> {
    const res = await securityRequest<LpgProductRecord>('/api/v1/lpg/products', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { productId: saved.productId });
    return saved;
  },

  async updateProduct(
    productId: string,
    payload: Partial<Pick<LpgProductRecord, 'name' | 'category' | 'unitPrice' | 'reorderLevel' | 'sku' | 'distributorId' | 'active'>>
  ): Promise<LpgProductRecord> {
    const res = await securityRequest<LpgProductRecord>(`/api/v1/lpg/products/${encodeURIComponent(productId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { productId: saved.productId });
    return saved;
  },

  async archiveProduct(
    productId: string,
    reason = ''
  ): Promise<{ item: LpgProductRecord; archived: true; hasHistory: boolean }> {
    const res = await securityRequest<{ item: LpgProductRecord; archived: true; hasHistory: boolean }>(
      `/api/v1/lpg/products/${encodeURIComponent(productId)}`,
      {
        method: 'DELETE',
        body: JSON.stringify({ reason }),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { productId });
    return saved;
  },

  async adjustStock(productId: string, delta: number, reason: string): Promise<LpgProductRecord> {
    const res = await securityRequest<LpgProductRecord>(`/api/v1/lpg/products/${encodeURIComponent(productId)}/stock`, {
      method: 'POST',
      body: JSON.stringify({ delta, reason }),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { productId: saved.productId });
    return saved;
  },

  async recordReplacement(payload: {
    connectionId: string;
    productId?: string | null;
    itemName: string;
    oldSerial: string;
    newSerial: string;
    reason: string;
    chargeAmount: number;
    stockDelta?: number | null;
    distributorId?: string | null;
  }): Promise<LpgProductHistoryRecord> {
    const res = await securityRequest<LpgProductHistoryRecord>('/api/v1/lpg/replacements', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { historyId: saved.historyId });
    return saved;
  },

  async createCollection(payload: {
    customerId: string;
    bookingId?: string | null;
    category: LpgPaymentCategory;
    amountDue: number;
    itemKind?: LpgCollectionRecord['itemKind'];
    itemId?: string | null;
    itemName?: string;
    distributorId?: string | null;
    date?: string;
  }): Promise<LpgCollectionRecord> {
    const res = await securityRequest<LpgCollectionRecord>('/api/v1/lpg/collections', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { collectionId: saved.collectionId });
    return saved;
  },

  async getPaymentSummary(date?: string): Promise<LpgPaymentSummary> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : '';
    const res = await securityRequest<LpgPaymentSummary>(`/api/v1/lpg/payments/summary${qs}`);
    return unwrap(res);
  },

  async recordPayment(payload: {
    customerId: string;
    bookingId?: string | null;
    collectionId?: string | null;
    itemKind?: LpgPaymentTransactionRecord['itemKind'];
    itemId?: string | null;
    itemName?: string;
    distributorId?: string | null;
    category: LpgPaymentCategory;
    amount: number;
    mode: LpgPaymentMode;
    remarks: string;
    date?: string;
  }): Promise<LpgPaymentTransactionRecord> {
    const res = await securityRequest<LpgPaymentTransactionRecord>('/api/v1/lpg/payments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { paymentId: saved.paymentId });
    return saved;
  },

  async reversePayment(paymentId: string, reason: string): Promise<LpgPaymentTransactionRecord> {
    const res = await securityRequest<LpgPaymentTransactionRecord>(
      `/api/v1/lpg/payments/${encodeURIComponent(paymentId)}/reverse`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { paymentId: saved.paymentId });
    return saved;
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

  async getDayClosingPreview(date?: string): Promise<{
    date: string;
    timezone: 'Asia/Kolkata';
    isLocked: boolean;
    cashRegister: LpgCashRegisterRecord;
    paymentSummary: LpgPaymentSummary;
    activeClosing: LpgCashClosingRecord | null;
  }> {
    const qs = date ? `?date=${encodeURIComponent(date)}` : '';
    const res = await securityRequest<{
      date: string;
      timezone: 'Asia/Kolkata';
      isLocked: boolean;
      cashRegister: LpgCashRegisterRecord;
      paymentSummary: LpgPaymentSummary;
      activeClosing: LpgCashClosingRecord | null;
    }>(`/api/v1/lpg/cash-closings/preview${qs}`);
    return unwrap(res);
  },

  async closeCashRegister(payload: {
    date: string;
    actualCountedCash: number;
    notes: string;
    mismatchNote?: string;
  }): Promise<LpgCashClosingRecord> {
    const res = await securityRequest<LpgCashClosingRecord>('/api/v1/lpg/cash-closings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { closingId: saved.closingId });
    return saved;
  },

  async reopenCashClosing(closingId: string, reason: string): Promise<LpgCashClosingRecord> {
    const res = await securityRequest<LpgCashClosingRecord>(
      `/api/v1/lpg/cash-closings/${encodeURIComponent(closingId)}/reopen`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { closingId: saved.closingId });
    return saved;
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
    distributorId?: string | null;
    type: LpgComplaintRecord['type'];
    priority: LpgComplaintRecord['priority'];
    summary: string;
  }): Promise<LpgComplaintRecord> {
    const res = await securityRequest<LpgComplaintRecord>('/api/v1/lpg/complaints', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { complaintId: saved.complaintId });
    return saved;
  },

  async updateComplaint(
    complaintId: string,
    payload: {
      status: LpgComplaintRecord['status'];
      resolutionNote?: string;
      escalationNote?: string;
      priority?: LpgComplaintRecord['priority'];
      summary?: string;
    }
  ): Promise<LpgComplaintRecord> {
    const res = await securityRequest<LpgComplaintRecord>(`/api/v1/lpg/complaints/${encodeURIComponent(complaintId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    const saved = unwrap(res);
    emitApiSyncTopic([API_SYNC_TOPICS.lpg], { complaintId: saved.complaintId });
    return saved;
  },

  async updateSettings(
    payload: Partial<
      Pick<
        LpgSettingsRecord,
        | 'moduleEnabled'
        | 'officialChargeDisclaimer'
        | 'requireRefVerificationBeforeDelivery'
        | 'minBookingGapDays'
        | 'surakshaHoseIntervalMonths'
      >
    >
  ): Promise<LpgSettingsRecord> {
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

export const LPG_LOCAL_CASES_STORAGE_KEY = 'mun_lpg_local_cases_v1';

export function loadLocalLpgCases(): LpgCaseRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LPG_LOCAL_CASES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LpgCaseRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalLpgCase(record: LpgCaseRecord): LpgCaseRecord[] {
  const existing = loadLocalLpgCases();
  const next = [record, ...existing.filter((item) => item.caseId !== record.caseId)];
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(LPG_LOCAL_CASES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota / private mode failures
    }
  }
  return next;
}

export function deleteLocalLpgCase(caseId: string): LpgCaseRecord[] {
  const next = loadLocalLpgCases().filter((item) => item.caseId !== caseId);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(LPG_LOCAL_CASES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }
  return next;
}
