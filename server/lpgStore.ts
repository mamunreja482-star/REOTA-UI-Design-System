import fs from 'node:fs';
import path from 'node:path';
import {
  LPG_CREDENTIALS_COLLECTION,
  LPG_CYLINDER_VARIANTS,
  LpgAiAuditLogRecord,
  LpgAuditLogRecord,
  LpgBookingEventRecord,
  LpgBookingRecord,
  LpgBookingStatus,
  LpgCashClosingRecord,
  LpgCashRegisterRecord,
  LpgCollectionRecord,
  LpgComplaintRecord,
  LpgConnectionCredentialRecord,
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
  LpgNotificationRecord,
  LpgPaymentMode,
  LpgPaymentTransactionRecord,
  LpgProductHistoryRecord,
  LpgProductRecord,
  LpgRefVerificationStatus,
  LpgReminderRuleRecord,
  LpgServiceRecord,
  LpgSettingsRecord,
  LpgStateSnapshot,
  computeLpgExpectedClosingCash,
  computeLpgPaymentSummary,
  diffIsoDays,
  getFinancialYearLabel,
  istTodayIso,
  resolveCylinderVariant,
} from '../shared/lpgTypes.js';
import type { ErpCustomer } from './erpTypes.js';
import {
  getFirebaseAdminFirestore,
  isTestRuntimeWithoutEmulator,
  logSafeFirestoreSyncError,
  stripUndefinedDeep,
} from './firebaseAdminDb.js';

function createInitialState(): LpgStateSnapshot {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  return {
    distributors: [],
    connections: [],
    bookings: [],
    bookingEvents: [],
    reminderRules: [
      {
        ruleId: 'RULE-0001',
        version: 1,
        basis: 'Delivery Date',
        intervalDays: 25,
        advanceDays: 3,
        scope: 'All Domestic',
        effectiveDate: today,
        reason: 'Baseline default reminder rule (Delivery Date + 25 days, 3 days advance).',
        active: true,
        updatedBy: 'SYSTEM_DEFAULT',
        updatedAt: now,
      },
    ],
    followUps: [],
    deliveries: [],
    cylinderStock: LPG_CYLINDER_VARIANTS.map((variant) => ({
      variant,
      filled: 0,
      empty: 0,
      updatedAt: now,
    })),
    cylinderMovements: [],
    services: [],
    products: [],
    productHistory: [],
    collections: [],
    paymentTransactions: [],
    cashRegisters: [],
    cashClosings: [],
    expenses: [],
    notifications: [],
    complaints: [],
    aiAuditLogs: [],
    auditLogs: [],
    connectionCredentials: {},
    settings: {
      moduleEnabled: true,
      officialChargeDisclaimer:
        'Local shop assistance fees are configurable and separate from official IndianOil cylinder charges.',
      smsProviderConfigured: Boolean(process.env.FAST2SMS_API_KEY || process.env.SMS_API_KEY),
      whatsappProviderConfigured: Boolean(
        process.env.WHATSAPP_API_KEY && process.env.WHATSAPP_API_KEY !== 'MY_WHATSAPP_API_KEY'
      ),
      requireRefVerificationBeforeDelivery: true,
      surakshaHoseIntervalMonths: null,
      updatedBy: 'SYSTEM_DEFAULT',
      updatedAt: now,
    },
    sequences: {
      connection: 0,
      booking: 0,
      event: 0,
      followUp: 0,
      delivery: 0,
      cylinderMovement: 0,
      service: 0,
      product: 0,
      history: 0,
      collection: 0,
      payment: 0,
      closing: 0,
      expense: 0,
      notification: 0,
      complaint: 0,
      aiLog: 0,
      audit: 0,
      distributor: 0,
    },
  };
}

export interface LpgStoreOptions {
  persistencePath?: string | null;
  enableFirestoreSync?: boolean;
}

export class LpgStore {
  private state: LpgStateSnapshot;
  private readonly persistencePath: string | null;
  private readonly enableFirestoreSync: boolean;
  private hydratedFromFirestore = false;

  constructor(options: LpgStoreOptions = {}) {
    const defaultPath =
      process.env.NODE_ENV === 'test'
        ? null
        : process.env.MUN_LPG_PERSISTENCE_PATH?.trim() ||
          path.resolve(process.cwd(), '.runtime', 'lpg-store.json');
    this.persistencePath = options.persistencePath === undefined ? defaultPath : options.persistencePath;
    this.enableFirestoreSync =
      options.enableFirestoreSync ?? !isTestRuntimeWithoutEmulator();
    this.state = createInitialState();
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.persistencePath) return;
    try {
      if (!fs.existsSync(this.persistencePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.persistencePath, 'utf8')) as Partial<LpgStateSnapshot>;
      const base = createInitialState();
      this.state = {
        ...base,
        ...raw,
        cylinderStock:
          Array.isArray(raw.cylinderStock) && raw.cylinderStock.length > 0
            ? raw.cylinderStock
            : base.cylinderStock,
        cylinderMovements: Array.isArray(raw.cylinderMovements) ? raw.cylinderMovements : [],
        connectionCredentials: { ...(raw.connectionCredentials ?? {}) },
        settings: { ...base.settings, ...(raw.settings ?? {}) },
        sequences: { ...base.sequences, ...(raw.sequences ?? {}) },
      };
    } catch (err) {
      logSafeFirestoreSyncError('LPG_LOAD_DISK', err);
    }
  }

  private saveToDisk(): void {
    if (!this.persistencePath) return;
    try {
      const dir = path.dirname(this.persistencePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.persistencePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.persistencePath);
    } catch (err) {
      logSafeFirestoreSyncError('LPG_SAVE_DISK', err);
    }
  }

  private syncDoc(collection: string, docId: string, data: unknown): void {
    if (!this.enableFirestoreSync) return;
    const db = getFirebaseAdminFirestore();
    if (!db) return;
    const payload = stripUndefinedDeep(data) as Record<string, unknown>;
    void db
      .collection(collection)
      .doc(docId)
      .set(payload, { merge: false })
      .catch((err: unknown) => {
        logSafeFirestoreSyncError(`LPG_SYNC_${collection}:${docId}`, err);
      });
  }

  async hydrateFromFirestoreIfAvailable(): Promise<void> {
    if (this.hydratedFromFirestore || !this.enableFirestoreSync) return;
    const db = getFirebaseAdminFirestore();
    if (!db) return;
    try {
      const readCol = async <T>(name: string): Promise<T[]> => {
        const snap = await db.collection(name).limit(500).get();
        return snap.docs.map((d) => d.data() as T);
      };
      const [
        distributors,
        connections,
        bookings,
        bookingEvents,
        reminderRules,
        followUps,
        deliveries,
        services,
        products,
        productHistory,
        collections,
        paymentTransactions,
        cashRegisters,
        cashClosings,
        expenses,
        notifications,
        complaints,
        aiAuditLogs,
        auditLogs,
        credentialDocs,
      ] = await Promise.all([
        readCol<LpgDistributorRecord>('lpg_distributors'),
        readCol<LpgConnectionRecord>('lpg_connections'),
        readCol<LpgBookingRecord>('lpg_bookings'),
        readCol<LpgBookingEventRecord>('lpg_booking_events'),
        readCol<LpgReminderRuleRecord>('lpg_reminder_rules'),
        readCol<LpgFollowUpRecord>('lpg_followups'),
        readCol<LpgDeliveryRecord>('lpg_deliveries'),
        readCol<LpgServiceRecord>('lpg_services'),
        readCol<LpgProductRecord>('lpg_products'),
        readCol<LpgProductHistoryRecord>('lpg_product_history'),
        readCol<LpgCollectionRecord>('lpg_collections'),
        readCol<LpgPaymentTransactionRecord>('lpg_payment_transactions'),
        readCol<LpgCashRegisterRecord>('lpg_cash_register'),
        readCol<LpgCashClosingRecord>('lpg_cash_closings'),
        readCol<LpgExpenseRecord>('lpg_expenses'),
        readCol<LpgNotificationRecord>('lpg_notifications'),
        readCol<LpgComplaintRecord>('lpg_complaints'),
        readCol<LpgAiAuditLogRecord>('lpg_ai_audit_logs'),
        readCol<LpgAuditLogRecord>('lpg_audit_logs'),
        readCol<LpgConnectionCredentialRecord>(LPG_CREDENTIALS_COLLECTION),
      ]);
      const settingsSnap = await db.collection('lpg_settings').doc('default').get();

      if (connections.length > 0 || bookings.length > 0 || distributors.length > 0) {
        this.state.distributors = distributors;
        this.state.connections = connections;
        this.state.bookings = bookings;
        this.state.bookingEvents = bookingEvents;
        if (reminderRules.length > 0) {
          this.state.reminderRules = reminderRules.sort((a, b) => b.version - a.version);
        }
        this.state.followUps = followUps;
        this.state.deliveries = deliveries;
        this.state.services = services;
        this.state.products = products;
        this.state.productHistory = productHistory;
        this.state.collections = collections;
        this.state.paymentTransactions = paymentTransactions;
        this.state.cashRegisters = cashRegisters;
        this.state.cashClosings = cashClosings;
        this.state.expenses = expenses;
        this.state.notifications = notifications;
        this.state.complaints = complaints;
        this.state.aiAuditLogs = aiAuditLogs;
        this.state.auditLogs = auditLogs;
        const credMap: Record<string, LpgConnectionCredentialRecord> = {};
        for (const cred of credentialDocs) {
          if (cred && cred.connectionId) {
            credMap[cred.connectionId] = cred;
          }
        }
        this.state.connectionCredentials = credMap;
        if (settingsSnap.exists) {
          this.state.settings = { ...this.state.settings, ...(settingsSnap.data() as Partial<LpgSettingsRecord>) };
        }
        this.realignSequences();
      }
      this.hydratedFromFirestore = true;
    } catch (err) {
      logSafeFirestoreSyncError('LPG_HYDRATE', err);
    }
  }

  private realignSequences(): void {
    const s = this.state;
    s.sequences.distributor = Math.max(s.sequences.distributor, s.distributors.length);
    s.sequences.connection = Math.max(s.sequences.connection, s.connections.length);
    s.sequences.booking = Math.max(s.sequences.booking, s.bookings.length);
    s.sequences.event = Math.max(s.sequences.event, s.bookingEvents.length);
    s.sequences.followUp = Math.max(s.sequences.followUp, s.followUps.length);
    s.sequences.delivery = Math.max(s.sequences.delivery, s.deliveries.length);
    s.sequences.cylinderMovement = Math.max(s.sequences.cylinderMovement ?? 0, s.cylinderMovements?.length ?? 0);
    s.sequences.service = Math.max(s.sequences.service, s.services.length);
    s.sequences.product = Math.max(s.sequences.product, s.products.length);
    s.sequences.history = Math.max(s.sequences.history, s.productHistory.length);
    s.sequences.collection = Math.max(s.sequences.collection, s.collections.length);
    s.sequences.payment = Math.max(s.sequences.payment, s.paymentTransactions.length);
    s.sequences.closing = Math.max(s.sequences.closing, s.cashClosings.length);
    s.sequences.expense = Math.max(s.sequences.expense, s.expenses.length);
    s.sequences.notification = Math.max(s.sequences.notification, s.notifications.length);
    s.sequences.complaint = Math.max(s.sequences.complaint, s.complaints.length);
    s.sequences.aiLog = Math.max(s.sequences.aiLog, s.aiAuditLogs.length);
    s.sequences.audit = Math.max(s.sequences.audit, s.auditLogs.length);
  }

  toLpgCustomerProfile(conn: LpgConnectionRecord): LpgCustomerProfile {
    return {
      connectionId: conn.connectionId,
      consumerNumber: conn.consumerNumber,
      lpgId: conn.lpgId,
      svNumber: conn.svNumber,
      connectionType: conn.connectionType,
      category: conn.category,
      distributorId: conn.distributorId,
      appRegistrationStatus: conn.appRegistrationStatus,
      activeStatus: conn.activeStatus,
      lastDeliveredDate: conn.lastDeliveredDate,
      ekycStatus: conn.ekycStatus ?? 'Not checked',
      ekycDate: conn.ekycDate ?? null,
      surakshaHoseReplacedDate: conn.surakshaHoseReplacedDate ?? null,
      whatsappOptOut: Boolean(conn.whatsappOptOut),
      whatsappOptOutDate: conn.whatsappOptOutDate ?? null,
      updatedAt: conn.updatedAt,
    };
  }

  getPrimaryConnectionByCustomerId(customerId: string): LpgConnectionRecord | undefined {
    const id = String(customerId || '').trim();
    if (!id) return undefined;
    return this.state.connections.find((c) => c.customerId === id);
  }

  getEncryptedAppPassword(connectionId: string): string | null {
    const dedicated = this.state.connectionCredentials?.[connectionId]?.encryptedPassword;
    if (typeof dedicated === 'string' && dedicated.trim()) {
      return dedicated.trim();
    }
    // Read-only fallback for legacy documents that stored ciphertext on lpg_connections
    const legacy = this.getConnectionById(connectionId)?.indianOilAppPassword;
    if (typeof legacy === 'string' && legacy.trim()) {
      return legacy.trim();
    }
    return null;
  }

  getCredentialRecord(connectionId: string): LpgConnectionCredentialRecord | undefined {
    return this.state.connectionCredentials?.[connectionId];
  }

  hasAppPassword(connectionId: string): boolean {
    return Boolean(this.getEncryptedAppPassword(connectionId));
  }

  private syncConnectionTransaction(
    conn: LpgConnectionRecord,
    erpCustomer: ErpCustomer | undefined,
    credAction:
      | { type: 'none' }
      | { type: 'set'; record: LpgConnectionCredentialRecord }
      | { type: 'delete' }
  ): void {
    const profile = this.toLpgCustomerProfile(conn);
    if (erpCustomer) {
      erpCustomer.lpgProfile = profile;
      erpCustomer.updatedAt = conn.updatedAt;
    }
    if (!this.enableFirestoreSync) return;
    const db = getFirebaseAdminFirestore();
    if (!db) return;

    const { indianOilAppPassword: _legacyStrip, hasIndianOilAppPassword: _hasStrip, ...cleanConn } = conn;
    const connPayload = stripUndefinedDeep(cleanConn) as Record<string, unknown>;
    const connRef = db.collection('lpg_connections').doc(conn.connectionId);
    const credRef = db.collection(LPG_CREDENTIALS_COLLECTION).doc(conn.connectionId);
    const customerRef = erpCustomer ? db.collection('customers').doc(erpCustomer.customerId) : null;

    void db
      .runTransaction(async (tx) => {
        tx.set(connRef, connPayload, { merge: false });
        if (customerRef) {
          tx.set(
            customerRef,
            stripUndefinedDeep({ lpgProfile: profile, updatedAt: conn.updatedAt }) as Record<string, unknown>,
            { merge: true }
          );
        }
        if (credAction.type === 'set') {
          tx.set(credRef, stripUndefinedDeep(credAction.record) as unknown as Record<string, unknown>, { merge: false });
        } else if (credAction.type === 'delete') {
          tx.delete(credRef);
        }
      })
      .catch((err: unknown) => {
        logSafeFirestoreSyncError(`LPG_TX_CONNECTION:${conn.connectionId}`, err);
      });
  }

  sanitizeConnectionForClient(conn: LpgConnectionRecord): LpgConnectionRecord {
    const { indianOilAppPassword: _legacyStrip, ...rest } = conn;
    return {
      ...rest,
      hasIndianOilAppPassword: this.hasAppPassword(conn.connectionId),
    };
  }

  getSnapshot(): LpgStateSnapshot {
    const { connectionCredentials: _secretStrip, ...safeState } = this.state;
    const cylinderStock = this.ensureCylinderStockRows();
    return {
      ...safeState,
      cylinderStock: cylinderStock.map((r) => ({ ...r })),
      cylinderMovements: [...(this.state.cylinderMovements ?? [])],
      connections: this.state.connections.map((conn) => this.sanitizeConnectionForClient(conn)),
      settings: {
        ...this.state.settings,
        surakshaHoseIntervalMonths: this.state.settings.surakshaHoseIntervalMonths ?? null,
        smsProviderConfigured: Boolean(process.env.FAST2SMS_API_KEY || process.env.SMS_API_KEY),
        whatsappProviderConfigured: Boolean(
          process.env.WHATSAPP_API_KEY && process.env.WHATSAPP_API_KEY !== 'MY_WHATSAPP_API_KEY'
        ),
      },
    };
  }

  appendAudit(actor: string, role: string, action: string, entity: string, summary: string): LpgAuditLogRecord {
    this.state.sequences.audit += 1;
    const record: LpgAuditLogRecord = {
      auditId: `LPGAUD-${String(this.state.sequences.audit).padStart(6, '0')}`,
      timestamp: new Date().toISOString(),
      actor,
      role,
      action,
      entity,
      summary,
      immutableLock: true,
    };
    this.state.auditLogs.unshift(record);
    this.saveToDisk();
    this.syncDoc('lpg_audit_logs', record.auditId, record);
    return record;
  }

  appendAiAudit(entry: Omit<LpgAiAuditLogRecord, 'aiLogId' | 'createdAt'>): LpgAiAuditLogRecord {
    this.state.sequences.aiLog += 1;
    const record: LpgAiAuditLogRecord = {
      aiLogId: `LPGAI-${String(this.state.sequences.aiLog).padStart(6, '0')}`,
      ...entry,
      createdAt: new Date().toISOString(),
    };
    this.state.aiAuditLogs.unshift(record);
    this.saveToDisk();
    this.syncDoc('lpg_ai_audit_logs', record.aiLogId, record);
    return record;
  }

  getDistributorById(distributorId: string): LpgDistributorRecord | undefined {
    return this.state.distributors.find((d) => d.distributorId === distributorId);
  }

  createDistributor(
    input: Omit<LpgDistributorRecord, 'distributorId' | 'createdAt' | 'updatedAt' | 'active'>,
    actor: string,
    role: string
  ): LpgDistributorRecord {
    this.state.sequences.distributor += 1;
    const now = new Date().toISOString();
    const record: LpgDistributorRecord = {
      ...input,
      name: input.name.trim(),
      code: input.code.trim(),
      contactPerson: input.contactPerson.trim(),
      phone: input.phone.trim(),
      areaCovered: input.areaCovered.trim(),
      areaOfficeName: String(input.areaOfficeName || '').trim(),
      areaOfficeAddress: String(input.areaOfficeAddress || '').trim(),
      serviceWindow: input.serviceWindow.trim(),
      notes: input.notes.trim(),
      distributorId: `DIST-${String(this.state.sequences.distributor).padStart(4, '0')}`,
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    this.state.distributors.unshift(record);
    this.saveToDisk();
    this.syncDoc('lpg_distributors', record.distributorId, record);
    this.appendAudit(actor, role, 'DISTRIBUTOR_CREATED', record.distributorId, `Added distributor ${record.name}`);
    return record;
  }

  updateDistributor(
    distributorId: string,
    patch: Partial<
      Pick<
        LpgDistributorRecord,
        'name' | 'code' | 'contactPerson' | 'phone' | 'areaCovered' | 'areaOfficeName' | 'areaOfficeAddress' | 'serviceWindow' | 'notes'
      >
    >,
    actor: string,
    role: string
  ): LpgDistributorRecord {
    const existing = this.getDistributorById(distributorId);
    if (!existing) {
      throw this.httpError(404, 'DISTRIBUTOR_NOT_FOUND', 'Distributor not found.');
    }
    const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    if (!nextName) {
      throw this.httpError(400, 'NAME_REQUIRED', 'Distributor name is required.');
    }

    const fieldLabels: Array<[keyof typeof nextValues, string]> = [
      ['name', 'Name'],
      ['code', 'Code'],
      ['phone', 'Phone'],
      ['areaCovered', 'Area Covered'],
      ['areaOfficeName', 'Area Office Name'],
      ['areaOfficeAddress', 'Area Office Address'],
      ['contactPerson', 'Contact Person'],
      ['serviceWindow', 'Service Window'],
      ['notes', 'Notes'],
    ];
    const nextValues = {
      name: nextName,
      code: patch.code !== undefined ? String(patch.code).trim() : existing.code || '',
      contactPerson:
        patch.contactPerson !== undefined ? String(patch.contactPerson).trim() : existing.contactPerson || '',
      phone: patch.phone !== undefined ? String(patch.phone).trim() : existing.phone || '',
      areaCovered:
        patch.areaCovered !== undefined ? String(patch.areaCovered).trim() : existing.areaCovered || '',
      areaOfficeName:
        patch.areaOfficeName !== undefined
          ? String(patch.areaOfficeName).trim()
          : existing.areaOfficeName || '',
      areaOfficeAddress:
        patch.areaOfficeAddress !== undefined
          ? String(patch.areaOfficeAddress).trim()
          : existing.areaOfficeAddress || '',
      serviceWindow:
        patch.serviceWindow !== undefined ? String(patch.serviceWindow).trim() : existing.serviceWindow || '',
      notes: patch.notes !== undefined ? String(patch.notes).trim() : existing.notes || '',
    };

    const diffs: string[] = [];
    for (const [key, label] of fieldLabels) {
      const before = String(existing[key] || '');
      const after = String(nextValues[key] || '');
      if (before !== after) {
        diffs.push(`${label}: "${before || '—'}" → "${after || '—'}"`);
      }
    }

    const now = new Date().toISOString();
    Object.assign(existing, nextValues, { updatedAt: now });
    this.saveToDisk();
    this.syncDoc('lpg_distributors', existing.distributorId, existing);
    this.appendAudit(
      actor,
      role,
      'DISTRIBUTOR_UPDATED',
      existing.distributorId,
      diffs.length > 0
        ? `Updated ${existing.distributorId} (${existing.name}): ${diffs.join('; ')}`
        : `Updated ${existing.distributorId} (${existing.name}): no field changes`
    );
    return existing;
  }

  createConnection(
    input: Omit<LpgConnectionRecord, 'connectionId' | 'createdBy' | 'createdAt' | 'updatedAt' | 'activeStatus' | 'lastDeliveredDate'>,
    actor: string,
    role: string,
    erpCustomer?: ErpCustomer
  ): LpgConnectionRecord {
    const consumerUpper = input.consumerNumber.trim().toUpperCase();
    if (!consumerUpper) {
      throw this.httpError(400, 'CONSUMER_NUMBER_REQUIRED', 'Consumer Number is required.');
    }
    if (this.state.connections.some((c) => c.consumerNumber.trim().toUpperCase() === consumerUpper)) {
      throw this.httpError(409, 'DUPLICATE_CONSUMER_NUMBER', `Consumer Number "${consumerUpper}" is already registered.`);
    }
    const cleanLpgId = input.lpgId.trim();
    if (cleanLpgId) {
      if (!/^\d{17}$/.test(cleanLpgId)) {
        throw this.httpError(400, 'INVALID_LPG_ID', 'LPG ID must be exactly 17 digits when provided.');
      }
      if (this.state.connections.some((c) => c.lpgId === cleanLpgId)) {
        throw this.httpError(409, 'DUPLICATE_LPG_ID', `LPG ID "${cleanLpgId}" is already registered.`);
      }
    }

    this.state.sequences.connection += 1;
    const now = new Date().toISOString();
    const { indianOilAppPassword, ...baseInput } = input;
    const safeEncryptedPassword =
      baseInput.appRegistrationStatus === 'Registered' &&
      typeof indianOilAppPassword === 'string' &&
      indianOilAppPassword.trim()
        ? indianOilAppPassword.trim()
        : undefined;
    const cleanEkycStatus: LpgEkycStatus =
      baseInput.ekycStatus === 'Done' || baseInput.ekycStatus === 'Pending' || baseInput.ekycStatus === 'Not checked'
        ? baseInput.ekycStatus
        : 'Not checked';
    const rawEkycDate = baseInput.ekycDate ? String(baseInput.ekycDate).trim() : '';
    if (rawEkycDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawEkycDate)) {
      throw this.httpError(400, 'INVALID_DATE', 'e-KYC date must use YYYY-MM-DD format.');
    }
    const cleanEkycDate = rawEkycDate || (cleanEkycStatus === 'Done' ? istTodayIso() : null);

    const rawHoseDate = baseInput.surakshaHoseReplacedDate ? String(baseInput.surakshaHoseReplacedDate).trim() : '';
    if (rawHoseDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawHoseDate)) {
      throw this.httpError(400, 'INVALID_DATE', 'Suraksha hose replacement date must use YYYY-MM-DD format.');
    }

    const rawOptOutDate = baseInput.whatsappOptOutDate ? String(baseInput.whatsappOptOutDate).trim() : '';
    if (rawOptOutDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawOptOutDate)) {
      throw this.httpError(400, 'INVALID_DATE', 'WhatsApp opt-out date must use YYYY-MM-DD format.');
    }
    const cleanOptOut = Boolean(baseInput.whatsappOptOut);

    const record: LpgConnectionRecord = {
      ...baseInput,
      connectionId: `LPGC-${String(this.state.sequences.connection).padStart(6, '0')}`,
      consumerNumber: consumerUpper,
      lpgId: cleanLpgId,
      ekycStatus: cleanEkycStatus,
      ekycDate: cleanEkycDate,
      surakshaHoseReplacedDate: rawHoseDate || null,
      whatsappOptOut: cleanOptOut,
      whatsappOptOutDate: cleanOptOut ? rawOptOutDate || istTodayIso() : null,
      activeStatus: 'Active',
      lastDeliveredDate: null,
      createdBy: actor,
      createdAt: now,
      updatedAt: now,
    };
    this.state.connections.unshift(record);

    let credAction: { type: 'none' } | { type: 'set'; record: LpgConnectionCredentialRecord } = { type: 'none' };
    if (safeEncryptedPassword) {
      if (!this.state.connectionCredentials) this.state.connectionCredentials = {};
      const credRecord: LpgConnectionCredentialRecord = {
        connectionId: record.connectionId,
        customerId: record.customerId,
        consumerNumber: record.consumerNumber,
        encryptedPassword: safeEncryptedPassword,
        updatedBy: actor,
        updatedAt: now,
      };
      this.state.connectionCredentials[record.connectionId] = credRecord;
      credAction = { type: 'set', record: credRecord };
    }

    this.saveToDisk();
    this.syncConnectionTransaction(record, erpCustomer, credAction);
    this.appendAudit(
      actor,
      role,
      'CONNECTION_CREATED',
      record.connectionId,
      `Linked ${record.consumerNumber} (${record.connectionType}) to CRM customer ${record.customerId}.`
    );
    return this.sanitizeConnectionForClient(record);
  }

  updateConnection(
    connectionId: string,
    patch: {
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
    },
    erpCustomer: ErpCustomer | undefined,
    actor: string,
    role: string
  ): LpgConnectionRecord {
    const conn = this.getConnectionById(connectionId);
    if (!conn) {
      throw this.httpError(404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
    }

    const nextConsumerNumber =
      patch.consumerNumber !== undefined ? patch.consumerNumber.trim().toUpperCase() : conn.consumerNumber;
    if (!nextConsumerNumber) {
      throw this.httpError(400, 'CONSUMER_NUMBER_REQUIRED', 'Consumer Number is required.');
    }
    if (
      this.state.connections.some(
        (c) => c.connectionId !== connectionId && c.consumerNumber.trim().toUpperCase() === nextConsumerNumber
      )
    ) {
      throw this.httpError(409, 'DUPLICATE_CONSUMER_NUMBER', `Consumer Number "${nextConsumerNumber}" is already registered.`);
    }

    const nextLpgId = patch.lpgId !== undefined ? patch.lpgId.trim() : conn.lpgId;
    if (nextLpgId) {
      if (!/^\d{17}$/.test(nextLpgId)) {
        throw this.httpError(400, 'INVALID_LPG_ID', 'LPG ID must be exactly 17 digits when provided.');
      }
      if (this.state.connections.some((c) => c.connectionId !== connectionId && c.lpgId === nextLpgId)) {
        throw this.httpError(409, 'DUPLICATE_LPG_ID', `LPG ID "${nextLpgId}" is already registered.`);
      }
    }

    const now = new Date().toISOString();
    const prevStatus = conn.appRegistrationStatus;
    const nextStatus = patch.appRegistrationStatus ?? conn.appRegistrationStatus;
    const hadPassword = this.hasAppPassword(connectionId);

    conn.customerId = patch.customerId ? patch.customerId.trim() : conn.customerId;
    conn.consumerNumber = nextConsumerNumber;
    conn.lpgId = nextLpgId;
    if (patch.connectionType !== undefined) conn.connectionType = patch.connectionType;
    if (patch.category !== undefined) conn.category = patch.category;
    if (patch.distributorId !== undefined) conn.distributorId = patch.distributorId.trim();
    if (patch.svNumber !== undefined) conn.svNumber = patch.svNumber.trim();
    if (patch.kycStatus !== undefined) conn.kycStatus = patch.kycStatus;
    if (patch.ekycStatus !== undefined) {
      if (patch.ekycStatus !== 'Done' && patch.ekycStatus !== 'Pending' && patch.ekycStatus !== 'Not checked') {
        throw this.httpError(400, 'INVALID_EKYC_STATUS', 'e-KYC status must be Done, Pending, or Not checked.');
      }
      conn.ekycStatus = patch.ekycStatus;
    }
    if (patch.ekycDate !== undefined) {
      const cleanDate = patch.ekycDate ? String(patch.ekycDate).trim() : '';
      if (cleanDate && !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
        throw this.httpError(400, 'INVALID_DATE', 'e-KYC date must use YYYY-MM-DD format.');
      }
      conn.ekycDate = cleanDate || null;
    }
    if (patch.surakshaHoseReplacedDate !== undefined) {
      const cleanHoseDate = patch.surakshaHoseReplacedDate ? String(patch.surakshaHoseReplacedDate).trim() : '';
      if (cleanHoseDate && !/^\d{4}-\d{2}-\d{2}$/.test(cleanHoseDate)) {
        throw this.httpError(400, 'INVALID_DATE', 'Suraksha hose replacement date must use YYYY-MM-DD format.');
      }
      conn.surakshaHoseReplacedDate = cleanHoseDate || null;
    }
    if (patch.whatsappOptOut !== undefined) {
      const nextOptOut = Boolean(patch.whatsappOptOut);
      conn.whatsappOptOut = nextOptOut;
      if (patch.whatsappOptOutDate !== undefined) {
        const cleanOptDate = patch.whatsappOptOutDate ? String(patch.whatsappOptOutDate).trim() : '';
        if (cleanOptDate && !/^\d{4}-\d{2}-\d{2}$/.test(cleanOptDate)) {
          throw this.httpError(400, 'INVALID_DATE', 'WhatsApp opt-out date must use YYYY-MM-DD format.');
        }
        conn.whatsappOptOutDate = nextOptOut ? cleanOptDate || istTodayIso() : null;
      } else {
        conn.whatsappOptOutDate = nextOptOut ? conn.whatsappOptOutDate || istTodayIso() : null;
      }
    }
    conn.appRegistrationStatus = nextStatus;
    if (patch.appRegistrationNote !== undefined) conn.appRegistrationNote = patch.appRegistrationNote.trim();
    conn.updatedAt = now;
    // Always strip any legacy inline password field from lpg_connections on write
    delete conn.indianOilAppPassword;

    let credAction:
      | { type: 'none' }
      | { type: 'set'; record: LpgConnectionCredentialRecord }
      | { type: 'delete' } = { type: 'none' };
    let passwordCleared = false;

    if (!this.state.connectionCredentials) this.state.connectionCredentials = {};

    if (nextStatus !== 'Registered' || patch.clearAppPassword === true) {
      if (hadPassword || this.state.connectionCredentials[connectionId]) {
        delete this.state.connectionCredentials[connectionId];
        credAction = { type: 'delete' };
        passwordCleared = true;
      }
    } else if (typeof patch.indianOilAppPassword === 'string' && patch.indianOilAppPassword.trim()) {
      const credRecord: LpgConnectionCredentialRecord = {
        connectionId: conn.connectionId,
        customerId: conn.customerId,
        consumerNumber: conn.consumerNumber,
        encryptedPassword: patch.indianOilAppPassword.trim(),
        updatedBy: actor,
        updatedAt: now,
      };
      this.state.connectionCredentials[connectionId] = credRecord;
      credAction = { type: 'set', record: credRecord };
    }

    this.saveToDisk();
    this.syncConnectionTransaction(conn, erpCustomer, credAction);
    this.appendAudit(
      actor,
      role,
      'CONNECTION_UPDATED',
      conn.connectionId,
      `Updated ${conn.consumerNumber} (${prevStatus} -> ${nextStatus}) for CRM customer ${conn.customerId}.`
    );
    if (passwordCleared) {
      this.appendAudit(
        actor,
        role,
        'APP_PASSWORD_CLEARED',
        conn.connectionId,
        `Cleared stored app password for ${conn.consumerNumber} (${prevStatus} -> ${nextStatus}).`
      );
    }
    return this.sanitizeConnectionForClient(conn);
  }

  getConnectionById(connectionId: string): LpgConnectionRecord | undefined {
    return this.state.connections.find((c) => c.connectionId === connectionId);
  }

  updateConnectionEkyc(
    connectionId: string,
    ekycStatus: LpgEkycStatus,
    ekycDate: string | null | undefined,
    erpCustomer: ErpCustomer | undefined,
    actor: string,
    role: string
  ): LpgConnectionRecord {
    const conn = this.getConnectionById(connectionId);
    if (!conn) {
      throw this.httpError(404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
    }
    if (ekycStatus !== 'Done' && ekycStatus !== 'Pending' && ekycStatus !== 'Not checked') {
      throw this.httpError(400, 'INVALID_EKYC_STATUS', 'e-KYC status must be Done, Pending, or Not checked.');
    }
    const rawDate = ekycDate === undefined ? undefined : ekycDate ? String(ekycDate).trim() : '';
    if (rawDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      throw this.httpError(400, 'INVALID_DATE', 'e-KYC date must use YYYY-MM-DD format.');
    }
    const prevStatus = conn.ekycStatus ?? 'Not checked';
    const prevDate = conn.ekycDate ?? null;
    const nextDate =
      rawDate !== undefined
        ? rawDate || null
        : ekycStatus === 'Done'
          ? prevDate || istTodayIso()
          : prevDate;

    conn.ekycStatus = ekycStatus;
    conn.ekycDate = nextDate;
    conn.updatedAt = new Date().toISOString();
    delete conn.indianOilAppPassword;

    this.saveToDisk();
    this.syncConnectionTransaction(conn, erpCustomer, { type: 'none' });
    this.appendAudit(
      actor,
      role,
      'EKYC_UPDATED',
      conn.connectionId,
      `e-KYC for ${conn.consumerNumber}: ${prevStatus} (${prevDate || '—'}) -> ${ekycStatus} (${nextDate || '—'}).`
    );
    return this.sanitizeConnectionForClient(conn);
  }

  updateConnectionHoseDate(
    connectionId: string,
    replacedDate: string | null,
    erpCustomer: ErpCustomer | undefined,
    actor: string,
    role: string
  ): LpgConnectionRecord {
    const conn = this.getConnectionById(connectionId);
    if (!conn) {
      throw this.httpError(404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
    }
    const cleanDate = replacedDate ? String(replacedDate).trim() : '';
    if (cleanDate && !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw this.httpError(400, 'INVALID_DATE', 'Suraksha hose replacement date must use YYYY-MM-DD format.');
    }
    const prev = conn.surakshaHoseReplacedDate ?? null;
    conn.surakshaHoseReplacedDate = cleanDate || null;
    conn.updatedAt = new Date().toISOString();
    delete conn.indianOilAppPassword;

    this.saveToDisk();
    this.syncConnectionTransaction(conn, erpCustomer, { type: 'none' });
    this.appendAudit(
      actor,
      role,
      'HOSE_DATE_UPDATED',
      conn.connectionId,
      `Suraksha hose replacement date for ${conn.consumerNumber}: ${prev || '—'} -> ${cleanDate || 'cleared'}.`
    );
    return this.sanitizeConnectionForClient(conn);
  }

  updateConnectionWhatsAppOptOut(
    connectionId: string,
    whatsappOptOut: boolean,
    erpCustomer: ErpCustomer | undefined,
    actor: string,
    role: string
  ): LpgConnectionRecord {
    const conn = this.getConnectionById(connectionId);
    if (!conn) {
      throw this.httpError(404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
    }
    const prev = Boolean(conn.whatsappOptOut);
    const next = Boolean(whatsappOptOut);
    conn.whatsappOptOut = next;
    conn.whatsappOptOutDate = next ? istTodayIso() : null;
    conn.updatedAt = new Date().toISOString();
    delete conn.indianOilAppPassword;

    this.saveToDisk();
    this.syncConnectionTransaction(conn, erpCustomer, { type: 'none' });
    this.appendAudit(
      actor,
      role,
      'WHATSAPP_OPTOUT_UPDATED',
      conn.connectionId,
      `WhatsApp reminders for ${conn.consumerNumber}: ${prev ? 'Opted Out' : 'Allowed'} -> ${next ? 'Opted Out' : 'Allowed'}.`
    );
    return this.sanitizeConnectionForClient(conn);
  }

  getBookingById(bookingId: string): LpgBookingRecord | undefined {
    return this.state.bookings.find((b) => b.bookingId === bookingId);
  }

  private appendBookingEvent(
    booking: LpgBookingRecord,
    eventType: LpgBookingEventRecord['eventType'],
    previousValue: string,
    newValue: string,
    actor: string,
    role: string,
    note: string
  ): void {
    this.state.sequences.event += 1;
    const ev: LpgBookingEventRecord = {
      eventId: `LPGEV-${String(this.state.sequences.event).padStart(6, '0')}`,
      bookingId: booking.bookingId,
      internalErpRef: booking.internalErpRef,
      eventType,
      previousValue,
      newValue,
      actor,
      role,
      note,
      createdAt: new Date().toISOString(),
    };
    this.state.bookingEvents.unshift(ev);
    this.syncDoc('lpg_booking_events', ev.eventId, ev);
  }

  checkBookingDuplicateWarnings(connectionId: string, bookingDate: string): {
    warnings: Array<{ code: 'OPEN_BOOKING_EXISTS' | 'MIN_BOOKING_GAP'; message: string; bookingId: string; internalErpRef: string }>;
    minBookingGapDays: number | null;
  } {
    const rawGap = this.state.settings.minBookingGapDays;
    const minBookingGapDays =
      typeof rawGap === 'number' && Number.isFinite(rawGap) && rawGap > 0 ? Math.trunc(rawGap) : null;
    const warnings: Array<{
      code: 'OPEN_BOOKING_EXISTS' | 'MIN_BOOKING_GAP';
      message: string;
      bookingId: string;
      internalErpRef: string;
    }> = [];

    const connBookings = this.state.bookings.filter((b) => b.connectionId === connectionId);
    // Cancelled and Delivered bookings MUST NOT count as open
    const openBooking = connBookings.find(
      (b) => b.status === 'Draft' || b.status === 'Booked' || b.status === 'Pending Verification'
    );
    if (openBooking) {
      warnings.push({
        code: 'OPEN_BOOKING_EXISTS',
        message: `Open booking ${openBooking.internalErpRef} (${openBooking.status}) already exists for this connection.`,
        bookingId: openBooking.bookingId,
        internalErpRef: openBooking.internalErpRef,
      });
    }

    // Only enforce minimum gap when explicitly configured in Settings (never invent a value)
    if (minBookingGapDays !== null) {
      const targetDate = bookingDate || istTodayIso();
      const nonCancelled = connBookings
        .filter((b) => b.status !== 'Cancelled' && b.status !== 'Draft')
        .sort((a, b) => (b.bookingDate || '').localeCompare(a.bookingDate || ''));
      const latest = nonCancelled[0];
      if (latest && latest.bookingDate) {
        const gapDays = Math.abs(diffIsoDays(latest.bookingDate, targetDate));
        if (gapDays < minBookingGapDays) {
          warnings.push({
            code: 'MIN_BOOKING_GAP',
            message: `Only ${gapDays} day(s) since booking ${latest.internalErpRef} (${latest.bookingDate}); configured minimum gap is ${minBookingGapDays} day(s).`,
            bookingId: latest.bookingId,
            internalErpRef: latest.internalErpRef,
          });
        }
      }
    }

    return { warnings, minBookingGapDays };
  }

  createBooking(
    input: {
      connectionId: string;
      customerId: string;
      cylinderType: LpgBookingRecord['cylinderType'];
      bookingDate: string;
      status: LpgBookingStatus;
      officialBookingRef?: string;
      cylinderAmount: number;
      serviceFee: number;
      paymentMode: LpgBookingRecord['paymentMode'];
      notes?: string;
      adminOverride?: boolean;
      overrideReason?: string;
    },
    actor: string,
    role: string,
    universalRef?: string,
    erpCustomer?: ErpCustomer
  ): LpgBookingRecord {
    const conn = this.getConnectionById(input.connectionId);
    if (!conn) {
      throw this.httpError(404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
    }

    const effectiveBookingDate = input.bookingDate || istTodayIso();
    let overrideAppliedReason = '';
    let overrideWarningSummary = '';

    // Guard non-cancelled new bookings on the server (never UI-only)
    if (input.status !== 'Cancelled') {
      const { warnings } = this.checkBookingDuplicateWarnings(conn.connectionId, effectiveBookingDate);
      if (warnings.length > 0) {
        overrideWarningSummary = warnings.map((w) => w.message).join(' | ');
        if (!input.adminOverride) {
          const err = this.httpError(
            409,
            'DUPLICATE_BOOKING_WARNING',
            overrideWarningSummary
          ) as Error & { details?: Record<string, unknown> };
          err.details = { warnings, requiresAdminOverride: true };
          throw err;
        }
        if (role.toUpperCase() !== 'ADMIN') {
          throw this.httpError(
            403,
            'OVERRIDE_ADMIN_ONLY',
            'Only an Admin can override a duplicate or minimum-gap booking warning.'
          );
        }
        const cleanOverrideReason = String(input.overrideReason || '').trim();
        if (!cleanOverrideReason) {
          throw this.httpError(
            400,
            'OVERRIDE_REASON_REQUIRED',
            'An override reason is required when Admin bypasses a booking warning.'
          );
        }
        overrideAppliedReason = cleanOverrideReason;
      }
    }

    this.state.sequences.booking += 1;
    const now = new Date().toISOString();
    const fy = getFinancialYearLabel(new Date(now));
    const internalErpRef = universalRef || `LPG-${fy}-${String(this.state.sequences.booking).padStart(6, '0')}`;
    const officialRef = (input.officialBookingRef ?? '').trim();
    const refVerificationStatus: LpgRefVerificationStatus =
      input.status === 'Draft'
        ? officialRef
          ? 'Pending Verification'
          : 'Not Issued'
        : 'Pending Verification';

    const cylAmt = Math.max(0, Number(input.cylinderAmount) || 0);
    const feeAmt = Math.max(0, Number(input.serviceFee) || 0);
    const booking: LpgBookingRecord = {
      bookingId: `LPGBK-${String(this.state.sequences.booking).padStart(6, '0')}`,
      internalErpRef,
      officialBookingRef: officialRef,
      refVerificationStatus,
      connectionId: conn.connectionId,
      customerId: conn.customerId,
      cylinderType: input.cylinderType,
      bookingDate: effectiveBookingDate,
      deliveryDate: input.status === 'Delivered' ? istTodayIso(new Date(now)) : null,
      status: input.status,
      cylinderAmount: cylAmt,
      serviceFee: feeAmt,
      paidAmount: 0,
      paymentMode: input.paymentMode,
      notes: (input.notes ?? '').trim(),
      createdBy: actor,
      createdAt: now,
      updatedAt: now,
    };

    this.state.bookings.unshift(booking);
    this.appendBookingEvent(booking, 'CREATED', '', `${booking.status} (${refVerificationStatus})`, actor, role, `Created ${internalErpRef}`);

    if (overrideAppliedReason) {
      this.appendBookingEvent(
        booking,
        'CREATED',
        'WARNING',
        'ADMIN_OVERRIDE',
        actor,
        role,
        `Override reason: ${overrideAppliedReason} (${overrideWarningSummary})`
      );
      this.appendAudit(
        actor,
        role,
        'BOOKING_DUPLICATE_OVERRIDDEN',
        booking.internalErpRef,
        `Admin override for ${conn.consumerNumber}. Warning: ${overrideWarningSummary}. Reason: ${overrideAppliedReason}`
      );
    }

    if (booking.status !== 'Draft' && booking.status !== 'Cancelled' && (cylAmt + feeAmt) > 0) {
      this.recordCollection(booking.customerId, booking.bookingId, 'Cylinder Value', cylAmt);
      if (feeAmt > 0) {
        this.recordCollection(booking.customerId, booking.bookingId, 'Local Service Fee', feeAmt);
      }
    }

    if (booking.status === 'Delivered') {
      conn.lastDeliveredDate = booking.deliveryDate;
      conn.updatedAt = now;
      delete conn.indianOilAppPassword;
      this.syncConnectionTransaction(conn, erpCustomer, { type: 'none' });
    }

    this.saveToDisk();
    this.syncDoc('lpg_bookings', booking.bookingId, booking);
    this.appendAudit(actor, role, 'BOOKING_CREATED', booking.internalErpRef, `Status ${booking.status}; Official Ref: ${officialRef || 'Pending Verification'}.`);
    return booking;
  }

  updateBookingRef(
    bookingId: string,
    officialBookingRef: string,
    verificationStatus: LpgRefVerificationStatus,
    note: string,
    actor: string,
    role: string
  ): LpgBookingRecord {
    const booking = this.getBookingById(bookingId);
    if (!booking) throw this.httpError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
    const cleanRef = officialBookingRef.trim();
    if (verificationStatus === 'Verified' && !cleanRef) {
      throw this.httpError(400, 'OFFICIAL_REF_REQUIRED', 'Official IndianOil Booking Reference is required before marking Verified.');
    }
    const prev = `${booking.officialBookingRef || '(empty)'} [${booking.refVerificationStatus}]`;
    booking.officialBookingRef = cleanRef;
    booking.refVerificationStatus = verificationStatus;
    booking.updatedAt = new Date().toISOString();

    const evType =
      verificationStatus === 'Verified'
        ? 'REF_VERIFIED'
        : verificationStatus === 'Mismatch'
        ? 'REF_MISMATCH'
        : 'OFFICIAL_REF_UPDATED';
    this.appendBookingEvent(booking, evType, prev, `${cleanRef || '(empty)'} [${verificationStatus}]`, actor, role, note);
    this.saveToDisk();
    this.syncDoc('lpg_bookings', booking.bookingId, booking);
    this.appendAudit(actor, role, evType, booking.internalErpRef, `Official Ref updated to ${cleanRef || 'blank'} (${verificationStatus}).`);
    return booking;
  }

  updateBookingStatus(
    bookingId: string,
    status: LpgBookingStatus,
    deliveryDate: string | null | undefined,
    actor: string,
    role: string,
    erpCustomer?: ErpCustomer
  ): LpgBookingRecord {
    const booking = this.getBookingById(bookingId);
    if (!booking) throw this.httpError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
    const prev = booking.status;
    const now = new Date().toISOString();
    if (status === 'Delivered' && this.state.settings.requireRefVerificationBeforeDelivery && booking.refVerificationStatus !== 'Verified') {
      throw this.httpError(409, 'REF_VERIFICATION_REQUIRED', 'Verify Official IndianOil Booking Reference before marking Delivered (or disable policy in Settings).');
    }
    booking.status = status;
    if (deliveryDate !== undefined) {
      booking.deliveryDate = deliveryDate;
    } else if (status === 'Delivered' && !booking.deliveryDate) {
      booking.deliveryDate = now.slice(0, 10);
    }
    booking.updatedAt = now;

    if (status === 'Delivered' && booking.deliveryDate) {
      const conn = this.getConnectionById(booking.connectionId);
      if (conn) {
        conn.lastDeliveredDate = booking.deliveryDate;
        conn.updatedAt = now;
        delete conn.indianOilAppPassword;
        this.syncConnectionTransaction(conn, erpCustomer, { type: 'none' });
      }
    }

    this.appendBookingEvent(booking, 'STATUS_CHANGED', prev, status, actor, role, `Status updated to ${status}`);
    this.saveToDisk();
    this.syncDoc('lpg_bookings', booking.bookingId, booking);
    this.appendAudit(actor, role, 'BOOKING_STATUS_CHANGED', booking.internalErpRef, `${prev} -> ${status}`);
    return booking;
  }

  saveReminderRule(
    input: {
      basis: LpgReminderRuleRecord['basis'];
      intervalDays: number;
      advanceDays: number;
      scope: LpgReminderRuleRecord['scope'];
      effectiveDate: string;
      reason: string;
    },
    actor: string,
    role: string
  ): LpgReminderRuleRecord {
    if (!input.reason.trim()) {
      throw this.httpError(400, 'REASON_REQUIRED', 'A change reason is required for Reminder Rule version history.');
    }
    const intervalDays = Math.round(Number(input.intervalDays));
    const advanceDays = Math.round(Number(input.advanceDays));
    if (intervalDays < 1 || intervalDays > 365) {
      throw this.httpError(400, 'INVALID_INTERVAL', 'Interval days must be between 1 and 365.');
    }
    if (advanceDays < 0 || advanceDays > 90) {
      throw this.httpError(400, 'INVALID_ADVANCE', 'Advance days must be between 0 and 90.');
    }
    const nextVersion = (this.state.reminderRules[0]?.version ?? 0) + 1;
    const now = new Date().toISOString();
    for (const r of this.state.reminderRules) {
      if (r.active) {
        r.active = false;
        this.syncDoc('lpg_reminder_rules', r.ruleId, r);
      }
    }
    const rule: LpgReminderRuleRecord = {
      ruleId: `RULE-${String(nextVersion).padStart(4, '0')}`,
      version: nextVersion,
      basis: input.basis,
      intervalDays,
      advanceDays,
      scope: input.scope,
      effectiveDate: input.effectiveDate || now.slice(0, 10),
      reason: input.reason.trim(),
      active: true,
      updatedBy: actor,
      updatedAt: now,
    };
    this.state.reminderRules.unshift(rule);
    this.saveToDisk();
    this.syncDoc('lpg_reminder_rules', rule.ruleId, rule);
    this.appendAudit(actor, role, 'REMINDER_RULE_CREATED', rule.ruleId, `v${rule.version}: ${rule.basis} +${rule.intervalDays}d, advance ${rule.advanceDays}d (${rule.reason})`);
    return rule;
  }

  getActiveReminderRule(): LpgReminderRuleRecord {
    return this.state.reminderRules.find((r) => r.active) ?? this.state.reminderRules[0];
  }

  createFollowUp(
    input: Omit<LpgFollowUpRecord, 'followUpId' | 'createdBy' | 'createdAt'>,
    actor: string,
    role: string
  ): LpgFollowUpRecord {
    this.state.sequences.followUp += 1;
    const rec: LpgFollowUpRecord = {
      ...input,
      followUpId: `LPGFU-${String(this.state.sequences.followUp).padStart(6, '0')}`,
      createdBy: actor,
      createdAt: new Date().toISOString(),
    };
    this.state.followUps.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_followups', rec.followUpId, rec);
    this.appendAudit(actor, role, 'FOLLOWUP_CREATED', rec.followUpId, `${rec.channel} · ${rec.outcome}`);
    return rec;
  }

  private ensureCylinderStockRows(): LpgCylinderStockRow[] {
    if (!Array.isArray(this.state.cylinderStock)) {
      this.state.cylinderStock = [];
    }
    if (!Array.isArray(this.state.cylinderMovements)) {
      this.state.cylinderMovements = [];
    }
    const now = new Date().toISOString();
    for (const variant of LPG_CYLINDER_VARIANTS) {
      if (!this.state.cylinderStock.some((r) => r.variant === variant)) {
        this.state.cylinderStock.push({ variant, filled: 0, empty: 0, updatedAt: now });
      }
    }
    return this.state.cylinderStock;
  }

  getCylinderRegister(): {
    stock: LpgCylinderStockRow[];
    movements: LpgCylinderMovementRecord[];
    holderSummary: Array<{
      holderType: LpgCylinderHolderType;
      holderName: string;
      filledDeltaNet: number;
      emptyDeltaNet: number;
      movementCount: number;
    }>;
  } {
    const stock = this.ensureCylinderStockRows().map((r) => ({ ...r }));
    const movements = [...(this.state.cylinderMovements ?? [])];
    const holderMap = new Map<
      string,
      {
        holderType: LpgCylinderHolderType;
        holderName: string;
        filledDeltaNet: number;
        emptyDeltaNet: number;
        movementCount: number;
      }
    >();
    for (const m of movements) {
      const key = `${m.holderType}::${m.holderName}`;
      const cur = holderMap.get(key) ?? {
        holderType: m.holderType,
        holderName: m.holderName,
        filledDeltaNet: 0,
        emptyDeltaNet: 0,
        movementCount: 0,
      };
      cur.filledDeltaNet += m.filledDelta;
      cur.emptyDeltaNet += m.emptyDelta;
      cur.movementCount += 1;
      holderMap.set(key, cur);
    }
    return {
      stock,
      movements,
      holderSummary: Array.from(holderMap.values()),
    };
  }

  private applyDeliveryCylinderStockOnce(
    rec: LpgDeliveryRecord,
    actor: string,
    role: string
  ): boolean {
    if (rec.status !== 'Delivered') return false;
    this.ensureCylinderStockRows();
    const movements = this.state.cylinderMovements!;

    // Strict idempotency guard: NEVER count a delivery twice (by deliveryId or bookingId)
    if (rec.cylinderStockApplied || movements.some((m) => m.sourceType === 'DELIVERY' && m.deliveryId === rec.deliveryId)) {
      rec.cylinderStockApplied = true;
      return false;
    }
    if (
      rec.bookingId &&
      movements.some((m) => m.sourceType === 'DELIVERY' && m.bookingId && m.bookingId === rec.bookingId)
    ) {
      return false;
    }

    const booking = rec.bookingId ? this.getBookingById(rec.bookingId) : undefined;
    const conn = this.getConnectionById(rec.connectionId);
    const variant = rec.cylinderVariant ?? resolveCylinderVariant(conn?.connectionType, booking?.cylinderType);
    const emptyReturned = rec.emptyReturned !== false;
    const filledDelta = -1;
    const emptyDelta = emptyReturned ? 1 : 0;

    const stockRow = this.state.cylinderStock!.find((r) => r.variant === variant)!;
    const now = new Date().toISOString();
    stockRow.filled += filledDelta;
    stockRow.empty += emptyDelta;
    stockRow.updatedAt = now;

    this.state.sequences.cylinderMovement = (this.state.sequences.cylinderMovement ?? 0) + 1;
    const movement: LpgCylinderMovementRecord = {
      movementId: `LPGCYL-${String(this.state.sequences.cylinderMovement).padStart(6, '0')}`,
      date: rec.deliveryDate || istTodayIso(new Date(now)),
      variant,
      filledDelta,
      emptyDelta,
      holderType: 'Customer',
      holderName: rec.customerName || rec.consumerNumber || rec.customerId,
      holderId: rec.customerId || null,
      sourceType: 'DELIVERY',
      deliveryId: rec.deliveryId,
      bookingId: rec.bookingId || null,
      connectionId: rec.connectionId || null,
      serialOut: rec.cylinderSerialOut || '',
      serialIn: rec.cylinderSerialIn || '',
      reason: `Delivery ${rec.deliveryId}${rec.bookingId ? ` (Booking ${rec.bookingId})` : ''}`,
      actor,
      role,
      immutableLock: true,
      createdAt: now,
    };
    movements.unshift(movement);
    rec.cylinderVariant = variant;
    rec.emptyReturned = emptyReturned;
    rec.cylinderStockApplied = true;
    rec.cylinderMovementId = movement.movementId;

    this.appendAudit(
      actor,
      role,
      'CYLINDER_DELIVERY_APPLIED',
      movement.movementId,
      `${variant}: filled ${filledDelta}, empty +${emptyDelta} for delivery ${rec.deliveryId} (Holder: ${movement.holderName})`
    );
    return true;
  }

  adjustCylinderStock(
    input: {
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
    },
    actor: string,
    role: string
  ): { stock: LpgCylinderStockRow; movement: LpgCylinderMovementRecord } {
    if (!LPG_CYLINDER_VARIANTS.includes(input.variant)) {
      throw this.httpError(400, 'INVALID_VARIANT', 'Invalid cylinder variant.');
    }
    const cleanReason = String(input.reason || '').trim();
    if (!cleanReason) {
      throw this.httpError(400, 'REASON_REQUIRED', 'A reason is required for manual cylinder stock adjustments.');
    }
    const filledDelta = Number(input.filledDelta);
    const emptyDelta = Number(input.emptyDelta);
    if (!Number.isInteger(filledDelta) || !Number.isInteger(emptyDelta)) {
      throw this.httpError(400, 'INVALID_ADJUSTMENT', 'Filled and empty deltas must be whole numbers.');
    }
    if (filledDelta === 0 && emptyDelta === 0) {
      throw this.httpError(400, 'INVALID_ADJUSTMENT', 'At least one of filled or empty delta must be non-zero.');
    }
    const allowedHolders: LpgCylinderHolderType[] = ['Godown', 'Staff', 'Customer', 'Distributor'];
    if (!allowedHolders.includes(input.holderType)) {
      throw this.httpError(400, 'INVALID_HOLDER', 'Holder type must be Godown, Staff, Customer, or Distributor.');
    }
    const cleanHolderName = String(input.holderName || '').trim() || input.holderType;
    const date = String(input.date || '').trim() || istTodayIso();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw this.httpError(400, 'INVALID_DATE', 'Date must use YYYY-MM-DD format.');
    }

    this.ensureCylinderStockRows();
    const stockRow = this.state.cylinderStock!.find((r) => r.variant === input.variant)!;
    const now = new Date().toISOString();
    stockRow.filled += filledDelta;
    stockRow.empty += emptyDelta;
    stockRow.updatedAt = now;

    this.state.sequences.cylinderMovement = (this.state.sequences.cylinderMovement ?? 0) + 1;
    const movement: LpgCylinderMovementRecord = {
      movementId: `LPGCYL-${String(this.state.sequences.cylinderMovement).padStart(6, '0')}`,
      date,
      variant: input.variant,
      filledDelta,
      emptyDelta,
      holderType: input.holderType,
      holderName: cleanHolderName,
      holderId: input.holderId ? String(input.holderId).trim() : null,
      sourceType: 'MANUAL_ADJUSTMENT',
      serialOut: String(input.serialOut || '').trim(),
      serialIn: String(input.serialIn || '').trim(),
      reason: cleanReason,
      actor,
      role,
      immutableLock: true,
      createdAt: now,
    };
    this.state.cylinderMovements!.unshift(movement);
    this.saveToDisk();
    this.appendAudit(
      actor,
      role,
      'CYLINDER_ADJUSTED',
      movement.movementId,
      `${input.variant}: filled ${filledDelta >= 0 ? `+${filledDelta}` : filledDelta}, empty ${emptyDelta >= 0 ? `+${emptyDelta}` : emptyDelta}; Holder: ${input.holderType} (${cleanHolderName}); Reason: ${cleanReason}`
    );
    return { stock: { ...stockRow }, movement };
  }

  createOrUpdateDelivery(
    input: {
      deliveryId?: string;
      bookingId: string;
      customerName: string;
      consumerNumber: string;
      connectionId: string;
      customerId: string;
      deliveryDate: string;
      cylinderSerialOut: string;
      cylinderSerialIn: string;
      cylinderVariant?: LpgCylinderVariant;
      emptyReturned?: boolean;
      deliveryStaff: string;
      status: LpgDeliveryRecord['status'];
      receiverNote: string;
    },
    actor: string,
    role: string
  ): LpgDeliveryRecord {
    const now = new Date().toISOString();
    const existing = input.deliveryId
      ? this.state.deliveries.find((d) => d.deliveryId === input.deliveryId)
      : undefined;
    if (existing) {
      existing.deliveryDate = input.deliveryDate || existing.deliveryDate;
      existing.cylinderSerialOut = input.cylinderSerialOut;
      existing.cylinderSerialIn = input.cylinderSerialIn;
      if (input.cylinderVariant) existing.cylinderVariant = input.cylinderVariant;
      if (input.emptyReturned !== undefined) existing.emptyReturned = input.emptyReturned;
      existing.deliveryStaff = input.deliveryStaff;
      existing.status = input.status;
      existing.receiverNote = input.receiverNote;
      existing.updatedBy = actor;
      existing.updatedAt = now;
      this.applyDeliveryCylinderStockOnce(existing, actor, role);
      this.saveToDisk();
      this.syncDoc('lpg_deliveries', existing.deliveryId, existing);
      this.appendAudit(actor, role, 'DELIVERY_UPDATED', existing.deliveryId, `Status ${existing.status}`);
      return existing;
    }

    this.state.sequences.delivery += 1;
    const booking = input.bookingId ? this.getBookingById(input.bookingId) : undefined;
    const conn = this.getConnectionById(input.connectionId);
    const variant = input.cylinderVariant ?? resolveCylinderVariant(conn?.connectionType, booking?.cylinderType);
    const rec: LpgDeliveryRecord = {
      deliveryId: `LPGDL-${String(this.state.sequences.delivery).padStart(6, '0')}`,
      bookingId: input.bookingId,
      connectionId: input.connectionId,
      customerId: input.customerId,
      customerName: input.customerName,
      consumerNumber: input.consumerNumber,
      deliveryDate: input.deliveryDate || istTodayIso(new Date(now)),
      cylinderSerialOut: input.cylinderSerialOut,
      cylinderSerialIn: input.cylinderSerialIn,
      cylinderVariant: variant,
      emptyReturned: input.emptyReturned !== false,
      cylinderStockApplied: false,
      cylinderMovementId: null,
      deliveryStaff: input.deliveryStaff,
      status: input.status,
      receiverNote: input.receiverNote,
      updatedBy: actor,
      updatedAt: now,
    };
    this.state.deliveries.unshift(rec);
    this.applyDeliveryCylinderStockOnce(rec, actor, role);
    this.saveToDisk();
    this.syncDoc('lpg_deliveries', rec.deliveryId, rec);
    this.appendAudit(actor, role, 'DELIVERY_CREATED', rec.deliveryId, `Status ${rec.status} for ${rec.consumerNumber}`);
    return rec;
  }

  createService(
    input: {
      name: string;
      category: string;
      unitPrice: number;
      priceDisclaimer?: string;
      distributorId?: string;
    },
    actor: string,
    role: string
  ): LpgServiceRecord {
    this.state.sequences.service += 1;
    const rec: LpgServiceRecord = {
      serviceId: `LPGSVC-${String(this.state.sequences.service).padStart(4, '0')}`,
      name: input.name.trim(),
      category: input.category.trim(),
      unitPrice: Math.max(0, Number(input.unitPrice) || 0),
      priceDisclaimer:
        input.priceDisclaimer?.trim() || 'Configurable local shop fee (not an official IndianOil charge).',
      distributorId: String(input.distributorId || '').trim(),
      active: true,
      archivedAt: null,
      archivedBy: null,
      archiveReason: null,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    };
    this.state.services.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_services', rec.serviceId, rec);
    this.appendAudit(actor, role, 'SERVICE_CREATED', rec.serviceId, `Added service ${rec.name} (₹${rec.unitPrice})`);
    return rec;
  }

  getServiceById(serviceId: string): LpgServiceRecord | undefined {
    return this.state.services.find((s) => s.serviceId === serviceId);
  }

  serviceHasHistory(serviceId: string): boolean {
    return (
      this.state.collections.some((c) => c.itemKind === 'Service' && c.itemId === serviceId) ||
      this.state.paymentTransactions.some((p) => p.itemKind === 'Service' && p.itemId === serviceId)
    );
  }

  updateService(
    serviceId: string,
    patch: Partial<Pick<LpgServiceRecord, 'name' | 'category' | 'unitPrice' | 'priceDisclaimer' | 'distributorId' | 'active'>>,
    actor: string,
    role: string
  ): LpgServiceRecord {
    const existing = this.getServiceById(serviceId);
    if (!existing) throw this.httpError(404, 'SERVICE_NOT_FOUND', 'Service not found.');
    const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    if (!nextName) throw this.httpError(400, 'NAME_REQUIRED', 'Service name is required.');
    const nextPrice = patch.unitPrice !== undefined ? Math.max(0, Number(patch.unitPrice) || 0) : existing.unitPrice;
    const nextCategory = patch.category !== undefined ? String(patch.category).trim() || existing.category : existing.category;
    const nextDistributorId =
      patch.distributorId !== undefined ? String(patch.distributorId).trim() : existing.distributorId || '';
    const nextDisclaimer =
      patch.priceDisclaimer !== undefined ? String(patch.priceDisclaimer).trim() : existing.priceDisclaimer;
    const nextActive = patch.active !== undefined ? Boolean(patch.active) : existing.active;

    const diffs: string[] = [];
    if (existing.name !== nextName) diffs.push(`Name: "${existing.name}" → "${nextName}"`);
    if (existing.category !== nextCategory) diffs.push(`Category: "${existing.category}" → "${nextCategory}"`);
    if (existing.unitPrice !== nextPrice) diffs.push(`Rate: ₹${existing.unitPrice} → ₹${nextPrice}`);
    if ((existing.distributorId || '') !== nextDistributorId) {
      diffs.push(`Distributor: "${existing.distributorId || '—'}" → "${nextDistributorId || '—'}"`);
    }
    const wasArchived = !existing.active;
    if (existing.active !== nextActive) diffs.push(`Active: ${existing.active} → ${nextActive}`);

    existing.name = nextName;
    existing.category = nextCategory;
    existing.unitPrice = nextPrice;
    existing.distributorId = nextDistributorId;
    existing.priceDisclaimer = nextDisclaimer;
    existing.active = nextActive;
    if (wasArchived && nextActive) {
      existing.archivedAt = null;
      existing.archivedBy = null;
      existing.archiveReason = null;
    }
    existing.updatedBy = actor;
    existing.updatedAt = new Date().toISOString();

    this.saveToDisk();
    this.syncDoc('lpg_services', existing.serviceId, existing);
    this.appendAudit(
      actor,
      role,
      wasArchived && nextActive ? 'SERVICE_RESTORED' : 'SERVICE_UPDATED',
      existing.serviceId,
      diffs.length > 0 ? `Updated ${existing.serviceId}: ${diffs.join('; ')}` : `Updated ${existing.serviceId}: no field changes`
    );
    return existing;
  }

  archiveService(
    serviceId: string,
    reason: string,
    actor: string,
    role: string
  ): { item: LpgServiceRecord; archived: true; hasHistory: boolean } {
    const existing = this.getServiceById(serviceId);
    if (!existing) throw this.httpError(404, 'SERVICE_NOT_FOUND', 'Service not found.');
    const hasHistory = this.serviceHasHistory(serviceId);
    const cleanReason = String(reason || '').trim() || (hasHistory ? 'Archived to preserve transaction history' : 'Archived by Admin');
    const now = new Date().toISOString();
    existing.active = false;
    existing.archivedAt = now;
    existing.archivedBy = actor;
    existing.archiveReason = cleanReason;
    existing.updatedBy = actor;
    existing.updatedAt = now;

    this.saveToDisk();
    this.syncDoc('lpg_services', existing.serviceId, existing);
    this.appendAudit(
      actor,
      role,
      'SERVICE_ARCHIVED',
      existing.serviceId,
      `Archived service ${existing.name} (hasHistory=${hasHistory}). Reason: ${cleanReason}`
    );
    return { item: existing, archived: true, hasHistory };
  }

  createProduct(
    input: {
      name: string;
      category: string;
      unitPrice: number;
      stockQty: number;
      reorderLevel: number;
      sku?: string;
      distributorId?: string;
    },
    actor: string,
    role: string
  ): LpgProductRecord {
    this.state.sequences.product += 1;
    const rec: LpgProductRecord = {
      productId: `LPGPRD-${String(this.state.sequences.product).padStart(4, '0')}`,
      name: input.name.trim(),
      category: input.category.trim(),
      unitPrice: Math.max(0, Number(input.unitPrice) || 0),
      stockQty: Math.max(0, Math.round(Number(input.stockQty) || 0)),
      reorderLevel: Math.max(0, Math.round(Number(input.reorderLevel) || 0)),
      sku: input.sku?.trim() || `SKU-LPG-${String(this.state.sequences.product).padStart(4, '0')}`,
      distributorId: String(input.distributorId || '').trim(),
      active: true,
      archivedAt: null,
      archivedBy: null,
      archiveReason: null,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    };
    this.state.products.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_products', rec.productId, rec);
    this.appendAudit(actor, role, 'PRODUCT_CREATED', rec.productId, `Added product ${rec.name} (Stock: ${rec.stockQty})`);
    return rec;
  }

  getProductById(productId: string): LpgProductRecord | undefined {
    return this.state.products.find((p) => p.productId === productId);
  }

  productHasHistory(productId: string): boolean {
    return (
      this.state.productHistory.some((h) => h.productId === productId) ||
      this.state.collections.some((c) => c.itemKind === 'Product' && c.itemId === productId) ||
      this.state.paymentTransactions.some((p) => p.itemKind === 'Product' && p.itemId === productId)
    );
  }

  updateProduct(
    productId: string,
    patch: Partial<
      Pick<LpgProductRecord, 'name' | 'category' | 'unitPrice' | 'reorderLevel' | 'sku' | 'distributorId' | 'active'>
    >,
    actor: string,
    role: string
  ): LpgProductRecord {
    const existing = this.getProductById(productId);
    if (!existing) throw this.httpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
    const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    if (!nextName) throw this.httpError(400, 'NAME_REQUIRED', 'Product name is required.');
    const nextPrice = patch.unitPrice !== undefined ? Math.max(0, Number(patch.unitPrice) || 0) : existing.unitPrice;
    const nextCategory = patch.category !== undefined ? String(patch.category).trim() || existing.category : existing.category;
    const nextReorder =
      patch.reorderLevel !== undefined ? Math.max(0, Math.round(Number(patch.reorderLevel) || 0)) : existing.reorderLevel;
    const nextSku = patch.sku !== undefined ? String(patch.sku).trim() || existing.sku : existing.sku;
    const nextDistributorId =
      patch.distributorId !== undefined ? String(patch.distributorId).trim() : existing.distributorId || '';
    const nextActive = patch.active !== undefined ? Boolean(patch.active) : existing.active;

    const diffs: string[] = [];
    if (existing.name !== nextName) diffs.push(`Name: "${existing.name}" → "${nextName}"`);
    if (existing.category !== nextCategory) diffs.push(`Category: "${existing.category}" → "${nextCategory}"`);
    if (existing.unitPrice !== nextPrice) diffs.push(`Rate: ₹${existing.unitPrice} → ₹${nextPrice}`);
    if (existing.reorderLevel !== nextReorder) diffs.push(`Reorder: ${existing.reorderLevel} → ${nextReorder}`);
    if (existing.sku !== nextSku) diffs.push(`SKU: "${existing.sku}" → "${nextSku}"`);
    if ((existing.distributorId || '') !== nextDistributorId) {
      diffs.push(`Distributor: "${existing.distributorId || '—'}" → "${nextDistributorId || '—'}"`);
    }
    const wasArchived = !existing.active;
    if (existing.active !== nextActive) diffs.push(`Active: ${existing.active} → ${nextActive}`);

    existing.name = nextName;
    existing.category = nextCategory;
    existing.unitPrice = nextPrice;
    existing.reorderLevel = nextReorder;
    existing.sku = nextSku;
    existing.distributorId = nextDistributorId;
    existing.active = nextActive;
    if (wasArchived && nextActive) {
      existing.archivedAt = null;
      existing.archivedBy = null;
      existing.archiveReason = null;
    }
    existing.updatedBy = actor;
    existing.updatedAt = new Date().toISOString();

    this.saveToDisk();
    this.syncDoc('lpg_products', existing.productId, existing);
    this.appendAudit(
      actor,
      role,
      wasArchived && nextActive ? 'PRODUCT_RESTORED' : 'PRODUCT_UPDATED',
      existing.productId,
      diffs.length > 0 ? `Updated ${existing.productId}: ${diffs.join('; ')}` : `Updated ${existing.productId}: no field changes`
    );
    return existing;
  }

  archiveProduct(
    productId: string,
    reason: string,
    actor: string,
    role: string
  ): { item: LpgProductRecord; archived: true; hasHistory: boolean } {
    const existing = this.getProductById(productId);
    if (!existing) throw this.httpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
    const hasHistory = this.productHasHistory(productId);
    const cleanReason = String(reason || '').trim() || (hasHistory ? 'Archived to preserve stock/sales history' : 'Archived by Admin');
    const now = new Date().toISOString();
    existing.active = false;
    existing.archivedAt = now;
    existing.archivedBy = actor;
    existing.archiveReason = cleanReason;
    existing.updatedBy = actor;
    existing.updatedAt = now;

    this.saveToDisk();
    this.syncDoc('lpg_products', existing.productId, existing);
    this.appendAudit(
      actor,
      role,
      'PRODUCT_ARCHIVED',
      existing.productId,
      `Archived product ${existing.name} (hasHistory=${hasHistory}, Stock preserved: ${existing.stockQty}). Reason: ${cleanReason}`
    );
    return { item: existing, archived: true, hasHistory };
  }

  adjustProductStock(productId: string, delta: number, reason: string, actor: string, role: string): LpgProductRecord {
    const product = this.state.products.find((p) => p.productId === productId);
    if (!product) throw this.httpError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
    const nextQty = product.stockQty + Math.round(delta);
    if (nextQty < 0) {
      throw this.httpError(400, 'INSUFFICIENT_STOCK', `Stock cannot go below 0 (current ${product.stockQty}).`);
    }
    product.stockQty = nextQty;
    product.updatedBy = actor;
    product.updatedAt = new Date().toISOString();
    this.state.sequences.history += 1;
    const hist: LpgProductHistoryRecord = {
      historyId: `LPGHST-${String(this.state.sequences.history).padStart(6, '0')}`,
      recordType: 'STOCK_ADJUSTMENT',
      productId: product.productId,
      itemName: product.name,
      connectionId: null,
      customerId: null,
      customerName: '',
      stockDelta: Math.round(delta),
      oldSerial: '',
      newSerial: '',
      reason: reason.trim() || 'Stock adjustment',
      chargeAmount: 0,
      actor,
      approvedBy: actor,
      immutableLock: true,
      createdAt: product.updatedAt,
    };
    this.state.productHistory.unshift(hist);
    this.saveToDisk();
    this.syncDoc('lpg_products', product.productId, product);
    this.syncDoc('lpg_product_history', hist.historyId, hist);
    this.appendAudit(actor, role, 'STOCK_ADJUSTED', product.productId, `Delta ${delta > 0 ? `+${delta}` : delta}; New stock ${nextQty}`);
    return product;
  }

  recordImmutableReplacement(
    input: {
      connectionId: string;
      customerId: string;
      customerName: string;
      productId?: string | null;
      itemName: string;
      oldSerial: string;
      newSerial: string;
      reason: string;
      chargeAmount: number;
      stockDelta?: number | null;
      distributorId?: string | null;
    },
    actor: string,
    role: string
  ): LpgProductHistoryRecord {
    if (!input.oldSerial.trim() || !input.newSerial.trim() || !input.reason.trim()) {
      throw this.httpError(400, 'REPLACEMENT_FIELDS_REQUIRED', 'Old serial, new serial, and reason are required.');
    }

    const now = new Date().toISOString();
    const rawDelta =
      input.stockDelta !== undefined && input.stockDelta !== null && Number.isFinite(Number(input.stockDelta))
        ? Math.round(Number(input.stockDelta))
        : null;
    let linkedProduct: LpgProductRecord | undefined;
    if (input.productId) {
      linkedProduct = this.getProductById(input.productId);
      if (!linkedProduct) {
        throw this.httpError(404, 'PRODUCT_NOT_FOUND', 'Linked product not found.');
      }
      if (rawDelta !== null && rawDelta !== 0) {
        const nextQty = linkedProduct.stockQty + rawDelta;
        if (nextQty < 0) {
          throw this.httpError(
            400,
            'INSUFFICIENT_STOCK',
            `Stock cannot go below 0 for ${linkedProduct.name} (current ${linkedProduct.stockQty}).`
          );
        }
        linkedProduct.stockQty = nextQty;
        linkedProduct.updatedBy = actor;
        linkedProduct.updatedAt = now;
        this.syncDoc('lpg_products', linkedProduct.productId, linkedProduct);
      }
    }

    const chargeAmount = Math.max(0, Number(input.chargeAmount) || 0);
    const conn = this.getConnectionById(input.connectionId);
    const resolvedItemName = input.itemName.trim() || linkedProduct?.name || 'Replacement Item';
    const resolvedDistributorId =
      input.distributorId ?? linkedProduct?.distributorId ?? conn?.distributorId ?? null;

    this.state.sequences.history += 1;
    const rec: LpgProductHistoryRecord = {
      historyId: `LPGREP-${String(this.state.sequences.history).padStart(6, '0')}`,
      recordType: 'REPLACEMENT',
      productId: linkedProduct ? linkedProduct.productId : input.productId ?? null,
      itemName: resolvedItemName,
      connectionId: input.connectionId,
      customerId: input.customerId,
      customerName: input.customerName,
      stockDelta: linkedProduct && rawDelta !== null && rawDelta !== 0 ? rawDelta : null,
      oldSerial: input.oldSerial.trim(),
      newSerial: input.newSerial.trim(),
      reason: input.reason.trim(),
      chargeAmount,
      actor,
      approvedBy: actor,
      immutableLock: true,
      createdAt: now,
    };
    this.state.productHistory.unshift(rec);

    if (chargeAmount > 0) {
      this.recordCollection(
        rec.customerId || '',
        null,
        'Replacement Charge',
        chargeAmount,
        {
          itemKind: 'Replacement',
          itemId: rec.historyId,
          itemName: rec.itemName,
          distributorId: resolvedDistributorId,
        }
      );
    }

    this.saveToDisk();
    this.syncDoc('lpg_product_history', rec.historyId, rec);
    const stockNote =
      rec.stockDelta !== null && linkedProduct
        ? `; Stock ${rec.stockDelta > 0 ? `+${rec.stockDelta}` : rec.stockDelta} (now ${linkedProduct.stockQty})`
        : '';
    this.appendAudit(
      actor,
      role,
      'REPLACEMENT_LOCKED',
      rec.historyId,
      `Immutable replacement ${rec.oldSerial} -> ${rec.newSerial}${stockNote}${chargeAmount > 0 ? `; Charge ₹${chargeAmount}` : ''}`
    );
    return rec;
  }

  private recordCollection(
    customerId: string,
    bookingId: string | null,
    category: LpgCollectionRecord['category'],
    amountDue: number,
    meta?: {
      itemKind?: LpgCollectionRecord['itemKind'];
      itemId?: string | null;
      itemName?: string;
      distributorId?: string | null;
      date?: string;
    }
  ): LpgCollectionRecord {
    this.state.sequences.collection += 1;
    const now = new Date().toISOString();
    const rec: LpgCollectionRecord = {
      collectionId: `LPGCOL-${String(this.state.sequences.collection).padStart(6, '0')}`,
      date: meta?.date || istTodayIso(new Date(now)),
      customerId,
      bookingId,
      category,
      amountDue: Math.max(0, Number(amountDue) || 0),
      amountCollected: 0,
      status: 'Pending',
      ...(meta?.itemKind ? { itemKind: meta.itemKind } : {}),
      ...(meta?.itemId !== undefined ? { itemId: meta.itemId } : {}),
      ...(meta?.itemName ? { itemName: meta.itemName } : {}),
      ...(meta?.distributorId !== undefined ? { distributorId: meta.distributorId } : {}),
      settlementStatus: 'Unsettled',
      updatedAt: now,
    };
    this.state.collections.unshift(rec);
    this.syncDoc('lpg_collections', rec.collectionId, rec);
    return rec;
  }

  createCollection(
    input: {
      customerId: string;
      bookingId?: string | null;
      category: LpgCollectionRecord['category'];
      amountDue: number;
      itemKind?: LpgCollectionRecord['itemKind'];
      itemId?: string | null;
      itemName?: string;
      distributorId?: string | null;
      date?: string;
    },
    actor: string,
    role: string
  ): LpgCollectionRecord {
    const amountDue = Math.max(0, Number(input.amountDue) || 0);
    if (amountDue <= 0) {
      throw this.httpError(400, 'INVALID_AMOUNT', 'Due amount must be greater than zero.');
    }
    const rec = this.recordCollection(input.customerId, input.bookingId ?? null, input.category, amountDue, {
      itemKind: input.itemKind,
      itemId: input.itemId ?? null,
      itemName: input.itemName,
      distributorId: input.distributorId ?? null,
      date: input.date,
    });
    this.saveToDisk();
    this.appendAudit(
      actor,
      role,
      'COLLECTION_CREATED',
      rec.collectionId,
      `Created due ₹${rec.amountDue} for ${rec.itemName || rec.category} (Customer ${rec.customerId})`
    );
    return rec;
  }

  getCollectionById(collectionId: string): LpgCollectionRecord | undefined {
    return this.state.collections.find((c) => c.collectionId === collectionId);
  }

  private recalculateCollection(collectionId: string, nowIso: string): LpgCollectionRecord | undefined {
    const col = this.getCollectionById(collectionId);
    if (!col) return undefined;
    const netCollected = this.state.paymentTransactions
      .filter((tx) => tx.collectionId === collectionId)
      .reduce((sum, tx) => {
        const amt = Math.max(0, Number(tx.amount) || 0);
        return tx.isReversal || tx.category === 'Refund' ? sum - amt : sum + amt;
      }, 0);
    col.amountCollected = Math.max(0, netCollected);
    if (col.amountDue > 0 && col.amountCollected >= col.amountDue) {
      col.status = 'Settled';
      col.settlementStatus = 'Settled';
    } else if (col.amountCollected > 0) {
      col.status = 'Partial';
      col.settlementStatus = 'Unsettled';
    } else {
      col.status = 'Pending';
      col.settlementStatus = 'Unsettled';
    }
    col.updatedAt = nowIso;
    this.syncDoc('lpg_collections', col.collectionId, col);
    return col;
  }

  isDayClosed(date: string): boolean {
    const cleanDate = String(date || '').trim();
    if (!cleanDate) return false;
    return this.state.cashClosings.some((c) => c.date === cleanDate && !c.reopenedAt);
  }

  recordPayment(
    input: {
      customerId: string;
      customerName: string;
      bookingId?: string | null;
      collectionId?: string | null;
      itemKind?: LpgPaymentTransactionRecord['itemKind'];
      itemId?: string | null;
      itemName?: string;
      distributorId?: string | null;
      category: LpgPaymentTransactionRecord['category'];
      amount: number;
      mode: LpgPaymentMode;
      remarks?: string;
      date?: string;
      erpReceiptNo?: string;
    },
    actor: string,
    role: string
  ): LpgPaymentTransactionRecord {
    const amount = Math.max(0, Number(input.amount) || 0);
    if (amount <= 0) {
      throw this.httpError(400, 'INVALID_AMOUNT', 'Payment amount must be greater than zero.');
    }
    const now = new Date().toISOString();
    const entryDate = input.date || istTodayIso(new Date(now));
    if (this.isDayClosed(entryDate)) {
      throw this.httpError(409, 'DAY_CLOSED', `Cash day ${entryDate} is closed. Only Admin can reopen a closed day.`);
    }

    const linkedCollection = input.collectionId ? this.getCollectionById(input.collectionId) : undefined;
    if (input.collectionId && !linkedCollection) {
      throw this.httpError(404, 'COLLECTION_NOT_FOUND', 'Linked due / sale record not found.');
    }
    if (linkedCollection && input.category !== 'Refund') {
      const remaining = Math.max(0, linkedCollection.amountDue - linkedCollection.amountCollected);
      if (amount > remaining) {
        throw this.httpError(
          400,
          'OVERPAYMENT_NOT_ALLOWED',
          `Payment ₹${amount} exceeds remaining due ₹${remaining} for ${linkedCollection.collectionId}.`
        );
      }
    }

    this.state.sequences.payment += 1;
    const fy = getFinancialYearLabel(new Date(now));
    const rec: LpgPaymentTransactionRecord = {
      paymentId: `LPGPAY-${String(this.state.sequences.payment).padStart(6, '0')}`,
      erpReceiptNo: input.erpReceiptNo || `MCR-${fy}-L${String(this.state.sequences.payment).padStart(5, '0')}`,
      customerId: input.customerId,
      customerName: input.customerName,
      bookingId: input.bookingId ?? linkedCollection?.bookingId ?? null,
      collectionId: linkedCollection?.collectionId ?? null,
      itemKind: input.itemKind ?? linkedCollection?.itemKind,
      itemId: input.itemId ?? linkedCollection?.itemId ?? null,
      itemName: input.itemName ?? linkedCollection?.itemName,
      distributorId: input.distributorId ?? linkedCollection?.distributorId ?? null,
      category: input.category,
      amount,
      mode: input.mode,
      date: entryDate,
      remarks: (input.remarks ?? '').trim(),
      recordedBy: actor,
      createdAt: now,
    };
    this.state.paymentTransactions.unshift(rec);

    if (rec.collectionId) {
      this.recalculateCollection(rec.collectionId, now);
    }

    if (rec.bookingId && rec.category !== 'Refund') {
      const booking = this.getBookingById(rec.bookingId);
      if (booking) {
        booking.paidAmount += amount;
        booking.updatedAt = now;
        this.syncDoc('lpg_bookings', booking.bookingId, booking);
      }
    }

    // Recompute live daily cash register row for the payment date
    this.recalculateCashRegister(rec.date, actor);
    this.saveToDisk();
    this.syncDoc('lpg_payment_transactions', rec.paymentId, rec);
    const colSuffix = rec.collectionId ? ` (Due ${rec.collectionId})` : '';
    this.appendAudit(actor, role, 'PAYMENT_RECORDED', rec.erpReceiptNo, `${rec.category} ₹${rec.amount} via ${rec.mode}${colSuffix}`);
    return rec;
  }

  reversePayment(
    paymentId: string,
    reason: string,
    actor: string,
    role: string
  ): LpgPaymentTransactionRecord {
    const cleanReason = reason.trim();
    if (!cleanReason) {
      throw this.httpError(400, 'REASON_REQUIRED', 'A reversal reason is required.');
    }
    const orig = this.state.paymentTransactions.find((p) => p.paymentId === paymentId);
    if (!orig) {
      throw this.httpError(404, 'PAYMENT_NOT_FOUND', 'Payment entry not found.');
    }
    if (orig.isReversal) {
      throw this.httpError(409, 'CANNOT_REVERSE_REVERSAL', 'A reversal entry cannot be reversed.');
    }
    if (orig.reversedByPaymentId) {
      throw this.httpError(409, 'ALREADY_REVERSED', `Payment ${orig.erpReceiptNo} has already been reversed.`);
    }
    if (this.isDayClosed(orig.date)) {
      throw this.httpError(409, 'DAY_CLOSED', `Cash day ${orig.date} is closed. Reopen the day before reversing this entry.`);
    }

    const now = new Date().toISOString();
    const fy = getFinancialYearLabel(new Date(now));
    this.state.sequences.payment += 1;
    const rev: LpgPaymentTransactionRecord = {
      paymentId: `LPGPAY-${String(this.state.sequences.payment).padStart(6, '0')}`,
      erpReceiptNo: `MCR-${fy}-R${String(this.state.sequences.payment).padStart(5, '0')}`,
      customerId: orig.customerId,
      customerName: orig.customerName,
      bookingId: orig.bookingId,
      collectionId: orig.collectionId ?? null,
      itemKind: orig.itemKind,
      itemId: orig.itemId ?? null,
      itemName: orig.itemName,
      distributorId: orig.distributorId ?? null,
      category: 'Refund',
      amount: orig.amount,
      mode: orig.mode,
      date: orig.date,
      remarks: `REVERSAL of ${orig.erpReceiptNo}: ${cleanReason}`,
      recordedBy: actor,
      createdAt: now,
      reversalOfPaymentId: orig.paymentId,
      isReversal: true,
      reversalReason: cleanReason,
    };
    orig.reversedByPaymentId = rev.paymentId;
    this.state.paymentTransactions.unshift(rev);

    if (orig.collectionId) {
      this.recalculateCollection(orig.collectionId, now);
    }

    if (orig.bookingId && orig.category !== 'Refund') {
      const booking = this.getBookingById(orig.bookingId);
      if (booking) {
        booking.paidAmount = Math.max(0, booking.paidAmount - orig.amount);
        booking.updatedAt = now;
        this.syncDoc('lpg_bookings', booking.bookingId, booking);
      }
    }

    this.recalculateCashRegister(rev.date, actor);
    this.saveToDisk();
    this.syncDoc('lpg_payment_transactions', orig.paymentId, orig);
    this.syncDoc('lpg_payment_transactions', rev.paymentId, rev);
    this.appendAudit(
      actor,
      role,
      'CASH_ENTRY_REVERSED',
      orig.erpReceiptNo,
      `Reversed via ${rev.erpReceiptNo} (₹${orig.amount} ${orig.mode}). Reason: ${cleanReason}`
    );
    return rev;
  }

  recordExpense(
    input: { date?: string; category: string; description: string; amount: number; mode: LpgExpenseRecord['mode'] },
    actor: string,
    role: string
  ): LpgExpenseRecord {
    const amount = Math.max(0, Number(input.amount) || 0);
    if (amount <= 0) throw this.httpError(400, 'INVALID_AMOUNT', 'Expense amount must be greater than zero.');
    const now = new Date().toISOString();
    const entryDate = input.date || istTodayIso(new Date(now));
    if (this.isDayClosed(entryDate)) {
      throw this.httpError(409, 'DAY_CLOSED', `Cash day ${entryDate} is closed. Only Admin can reopen a closed day.`);
    }
    this.state.sequences.expense += 1;
    const rec: LpgExpenseRecord = {
      expenseId: `LPGEXP-${String(this.state.sequences.expense).padStart(6, '0')}`,
      date: entryDate,
      category: input.category.trim(),
      description: input.description.trim(),
      amount,
      mode: input.mode,
      recordedBy: actor,
      createdAt: now,
    };
    this.state.expenses.unshift(rec);
    this.recalculateCashRegister(rec.date, actor);
    this.saveToDisk();
    this.syncDoc('lpg_expenses', rec.expenseId, rec);
    this.appendAudit(actor, role, 'EXPENSE_RECORDED', rec.expenseId, `${rec.category}: ₹${rec.amount}`);
    return rec;
  }

  private computeRegisterRefunds(
    existing: LpgCashRegisterRecord | undefined,
    paymentRefunds: number
  ): { manualRefunds: number; refunds: number } {
    if (existing && typeof existing.manualRefunds === 'number' && Number.isFinite(existing.manualRefunds)) {
      const manualRefunds = Math.max(0, existing.manualRefunds);
      return { manualRefunds, refunds: manualRefunds + paymentRefunds };
    }
    const legacyTotal = Math.max(existing?.refunds ?? 0, paymentRefunds);
    return { manualRefunds: Math.max(0, legacyTotal - paymentRefunds), refunds: legacyTotal };
  }

  getOrBuildCashRegister(date: string): LpgCashRegisterRecord {
    const existing = this.state.cashRegisters.find((r) => r.date === date);
    const cashReceived = this.state.paymentTransactions
      .filter((p) => p.date === date && p.mode === 'Cash' && p.category !== 'Refund')
      .reduce((sum, p) => sum + p.amount, 0);
    const paymentRefunds = this.state.paymentTransactions
      .filter((p) => p.date === date && p.mode === 'Cash' && p.category === 'Refund')
      .reduce((sum, p) => sum + p.amount, 0);
    const expenseCash = this.state.expenses
      .filter((e) => e.date === date && e.mode === 'Cash')
      .reduce((sum, e) => sum + e.amount, 0);

    const openingBalance = existing?.openingBalance ?? 0;
    const otherReceipts = existing?.otherReceipts ?? 0;
    const expenses = Math.max(existing?.expenses ?? 0, expenseCash);
    const { manualRefunds, refunds } = this.computeRegisterRefunds(existing, paymentRefunds);
    const bankDeposits = existing?.bankDeposits ?? 0;

    return {
      date,
      openingBalance,
      cashReceived,
      otherReceipts,
      expenses,
      refunds,
      manualRefunds,
      bankDeposits,
      expectedClosingCash: computeLpgExpectedClosingCash({
        openingBalance,
        cashReceived,
        otherReceipts,
        expenses,
        refunds,
        bankDeposits,
      }),
      notes: existing?.notes ?? '',
      updatedBy: existing?.updatedBy ?? 'SYSTEM',
      updatedAt: existing?.updatedAt ?? new Date().toISOString(),
    };
  }

  private recalculateCashRegister(date: string, actor: string): LpgCashRegisterRecord {
    const cashReceived = this.state.paymentTransactions
      .filter((p) => p.date === date && p.mode === 'Cash' && p.category !== 'Refund')
      .reduce((sum, p) => sum + p.amount, 0);
    const paymentRefunds = this.state.paymentTransactions
      .filter((p) => p.date === date && p.mode === 'Cash' && p.category === 'Refund')
      .reduce((sum, p) => sum + p.amount, 0);
    const expenseCash = this.state.expenses
      .filter((e) => e.date === date && e.mode === 'Cash')
      .reduce((sum, e) => sum + e.amount, 0);

    let reg = this.state.cashRegisters.find((r) => r.date === date);
    if (!reg) {
      reg = {
        date,
        openingBalance: 0,
        cashReceived,
        otherReceipts: 0,
        expenses: expenseCash,
        refunds: paymentRefunds,
        manualRefunds: 0,
        bankDeposits: 0,
        expectedClosingCash: 0,
        notes: '',
        updatedBy: actor,
        updatedAt: new Date().toISOString(),
      };
      this.state.cashRegisters.unshift(reg);
    } else {
      const { manualRefunds, refunds } = this.computeRegisterRefunds(reg, paymentRefunds);
      reg.cashReceived = cashReceived;
      reg.expenses = Math.max(reg.expenses, expenseCash);
      reg.manualRefunds = manualRefunds;
      reg.refunds = refunds;
      reg.updatedBy = actor;
      reg.updatedAt = new Date().toISOString();
    }
    reg.expectedClosingCash = computeLpgExpectedClosingCash(reg);
    this.syncDoc('lpg_cash_register', reg.date, reg);
    return reg;
  }

  updateCashRegister(
    input: {
      date: string;
      openingBalance: number;
      otherReceipts: number;
      expenses: number;
      refunds: number;
      bankDeposits: number;
      notes?: string;
    },
    actor: string,
    role: string
  ): LpgCashRegisterRecord {
    if (this.isDayClosed(input.date)) {
      throw this.httpError(409, 'DAY_CLOSED', `Cash day ${input.date} is closed. Only Admin can reopen a closed day.`);
    }
    const cashReceived = this.state.paymentTransactions
      .filter((p) => p.date === input.date && p.mode === 'Cash' && p.category !== 'Refund')
      .reduce((sum, p) => sum + p.amount, 0);
    const paymentRefunds = this.state.paymentTransactions
      .filter((p) => p.date === input.date && p.mode === 'Cash' && p.category === 'Refund')
      .reduce((sum, p) => sum + p.amount, 0);
    const enteredRefunds = Math.max(0, Number(input.refunds) || 0);
    const manualRefunds = Math.max(0, enteredRefunds - paymentRefunds);
    const totalRefunds = manualRefunds + paymentRefunds;
    const rec: LpgCashRegisterRecord = {
      date: input.date,
      openingBalance: Math.max(0, Number(input.openingBalance) || 0),
      cashReceived,
      otherReceipts: Math.max(0, Number(input.otherReceipts) || 0),
      expenses: Math.max(0, Number(input.expenses) || 0),
      refunds: totalRefunds,
      manualRefunds,
      bankDeposits: Math.max(0, Number(input.bankDeposits) || 0),
      expectedClosingCash: 0,
      notes: (input.notes ?? '').trim(),
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    };
    rec.expectedClosingCash = computeLpgExpectedClosingCash(rec);
    const idx = this.state.cashRegisters.findIndex((r) => r.date === rec.date);
    if (idx >= 0) this.state.cashRegisters[idx] = rec;
    else this.state.cashRegisters.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_cash_register', rec.date, rec);
    this.appendAudit(actor, role, 'CASH_REGISTER_UPDATED', rec.date, `Expected closing cash ₹${rec.expectedClosingCash}`);
    return rec;
  }

  getDayClosingPreview(date?: string) {
    const cleanDate = String(date || '').trim() || istTodayIso();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw this.httpError(400, 'INVALID_DATE', 'Date must use Asia/Kolkata YYYY-MM-DD format.');
    }
    const cashRegister = this.getOrBuildCashRegister(cleanDate);
    const paymentSummary = computeLpgPaymentSummary(this.state.paymentTransactions, cleanDate);
    const activeClosing =
      this.state.cashClosings.find((c) => c.date === cleanDate && !c.reopenedAt) || null;
    return {
      date: cleanDate,
      timezone: 'Asia/Kolkata' as const,
      isLocked: Boolean(activeClosing),
      cashRegister,
      paymentSummary,
      activeClosing,
    };
  }

  closeCashRegister(
    date: string,
    actualCountedCash: number,
    notes: string,
    actor: string,
    role: string,
    mismatchNote?: string
  ): LpgCashClosingRecord {
    const cleanDate = String(date || '').trim() || istTodayIso();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw this.httpError(400, 'INVALID_DATE', 'Date must use Asia/Kolkata YYYY-MM-DD format.');
    }
    if (this.isDayClosed(cleanDate)) {
      throw this.httpError(409, 'DAY_CLOSED', `Cash day ${cleanDate} is already closed. Only Admin can reopen a closed day.`);
    }
    const rawCounted = Number(actualCountedCash);
    if (!Number.isFinite(rawCounted) || rawCounted < 0) {
      throw this.httpError(400, 'INVALID_COUNTED_CASH', 'Actual counted cash must be a non-negative number.');
    }
    const reg = this.getOrBuildCashRegister(cleanDate);
    const summary = computeLpgPaymentSummary(this.state.paymentTransactions, cleanDate);
    const counted = rawCounted;
    const variance = counted - reg.expectedClosingCash;
    const cleanNotes = String(notes || '').trim();
    const cleanMismatchNote = String(mismatchNote || '').trim() || (variance !== 0 ? cleanNotes : '');
    if (variance !== 0 && !cleanMismatchNote) {
      throw this.httpError(
        400,
        'MISMATCH_NOTE_REQUIRED',
        `A note is required when counted cash (₹${counted}) differs from expected cash (₹${reg.expectedClosingCash}, difference ₹${variance}).`
      );
    }
    this.state.sequences.closing += 1;
    const closing: LpgCashClosingRecord = {
      closingId: `LPGCLS-${String(this.state.sequences.closing).padStart(6, '0')}`,
      date: cleanDate,
      openingBalance: reg.openingBalance,
      cashReceived: reg.cashReceived,
      otherReceipts: reg.otherReceipts,
      expenses: reg.expenses,
      refunds: reg.refunds,
      bankDeposits: reg.bankDeposits,
      expectedClosingCash: reg.expectedClosingCash,
      actualCountedCash: counted,
      variance,
      systemCashTotal: summary.byMode.Cash.net,
      systemUpiTotal: summary.byMode.UPI.net,
      systemCardTotal: summary.byMode.Card.net,
      systemQrTotal: summary.byMode.QR.net,
      systemBankTransferTotal: summary.byMode['Bank Transfer'].net,
      mismatchNote: variance !== 0 ? cleanMismatchNote : '',
      timezone: 'Asia/Kolkata',
      closedBy: actor,
      closedAt: new Date().toISOString(),
      notes: cleanNotes || cleanMismatchNote,
      immutableLock: true,
    };
    this.state.cashClosings.unshift(closing);
    this.saveToDisk();
    this.syncDoc('lpg_cash_closings', closing.closingId, closing);
    const diffSuffix = variance !== 0 ? `; Mismatch note: ${cleanMismatchNote}` : '';
    this.appendAudit(
      actor,
      role,
      'CASH_CLOSED',
      closing.closingId,
      `Date ${cleanDate} (Asia/Kolkata); Cash ₹${closing.systemCashTotal}; UPI ₹${closing.systemUpiTotal}; Card ₹${closing.systemCardTotal}; Expected ₹${closing.expectedClosingCash}; Counted ₹${counted}; Diff ₹${closing.variance}${diffSuffix}`
    );
    return closing;
  }

  reopenClosedDay(
    closingId: string,
    reason: string,
    actor: string,
    role: string
  ): LpgCashClosingRecord {
    const cleanReason = reason.trim();
    if (!cleanReason) {
      throw this.httpError(400, 'REASON_REQUIRED', 'A reason is required to reopen a closed day.');
    }
    const closing = this.state.cashClosings.find((c) => c.closingId === closingId);
    if (!closing) {
      throw this.httpError(404, 'CLOSING_NOT_FOUND', 'Cash closing record not found.');
    }
    if (closing.reopenedAt) {
      throw this.httpError(409, 'ALREADY_REOPENED', `Cash closing ${closingId} has already been reopened.`);
    }
    const now = new Date().toISOString();
    closing.reopenedAt = now;
    closing.reopenedBy = actor;
    closing.reopenReason = cleanReason;
    this.saveToDisk();
    this.syncDoc('lpg_cash_closings', closing.closingId, closing);
    this.appendAudit(
      actor,
      role,
      'DAY_REOPENED',
      closing.closingId,
      `Reopened closed cash day ${closing.date}. Reason: ${cleanReason}`
    );
    return closing;
  }

  logNotification(
    input: Omit<LpgNotificationRecord, 'notificationId' | 'createdBy' | 'createdAt'>,
    actor: string,
    role: string
  ): LpgNotificationRecord {
    this.state.sequences.notification += 1;
    const rec: LpgNotificationRecord = {
      notificationId: `LPGNTF-${String(this.state.sequences.notification).padStart(6, '0')}`,
      ...input,
      createdBy: actor,
      createdAt: new Date().toISOString(),
    };
    this.state.notifications.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_notifications', rec.notificationId, rec);
    this.appendAudit(actor, role, 'NOTIFICATION_LOGGED', rec.notificationId, `${rec.channel} -> ${rec.status}`);
    return rec;
  }

  createComplaint(
    input: Omit<LpgComplaintRecord, 'complaintId' | 'createdBy' | 'createdAt' | 'updatedAt' | 'status' | 'resolutionNote'>,
    actor: string,
    role: string
  ): LpgComplaintRecord {
    this.state.sequences.complaint += 1;
    const now = new Date().toISOString();
    const conn = this.getConnectionById(input.connectionId);
    const rec: LpgComplaintRecord = {
      complaintId: `LPGCMP-${String(this.state.sequences.complaint).padStart(6, '0')}`,
      ...input,
      distributorId: input.distributorId ?? conn?.distributorId ?? null,
      status: 'Open',
      escalationNote: '',
      escalatedAt: null,
      escalatedBy: null,
      resolutionNote: '',
      resolvedAt: null,
      resolvedBy: null,
      createdBy: actor,
      createdAt: now,
      updatedAt: now,
    };
    this.state.complaints.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_complaints', rec.complaintId, rec);
    this.appendAudit(actor, role, 'COMPLAINT_CREATED', rec.complaintId, `${rec.type} (${rec.priority})`);
    return rec;
  }

  updateComplaintStatus(
    complaintId: string,
    status: LpgComplaintRecord['status'],
    resolutionNote: string,
    actor: string,
    role: string,
    extra?: { escalationNote?: string; priority?: LpgComplaintRecord['priority']; summary?: string }
  ): LpgComplaintRecord {
    const rec = this.state.complaints.find((c) => c.complaintId === complaintId);
    if (!rec) throw this.httpError(404, 'COMPLAINT_NOT_FOUND', 'Complaint not found.');
    const now = new Date().toISOString();
    const prevStatus = rec.status;
    const prevPriority = rec.priority;
    const diffs: string[] = [];

    if (prevStatus !== status) diffs.push(`Status: "${prevStatus}" → "${status}"`);
    rec.status = status;

    if (extra?.priority && extra.priority !== rec.priority) {
      diffs.push(`Priority: "${rec.priority}" → "${extra.priority}"`);
      rec.priority = extra.priority;
    }
    if (extra?.summary && extra.summary.trim() && extra.summary.trim() !== rec.summary) {
      diffs.push(`Summary updated`);
      rec.summary = extra.summary.trim();
    }

    const cleanResNote = String(resolutionNote || '').trim();
    const cleanEscNote = String(extra?.escalationNote || '').trim();

    if (status === 'Escalated to Distributor') {
      rec.escalatedAt = rec.escalatedAt || now;
      rec.escalatedBy = rec.escalatedBy || actor;
      if (cleanEscNote) {
        rec.escalationNote = cleanEscNote;
        diffs.push(`Escalation note updated`);
      } else if (cleanResNote && !rec.escalationNote) {
        rec.escalationNote = cleanResNote;
      }
    }
    if (cleanEscNote && status !== 'Escalated to Distributor') {
      rec.escalationNote = cleanEscNote;
    }
    if (cleanResNote) {
      rec.resolutionNote = cleanResNote;
      diffs.push(`Resolution note updated`);
    }
    if (status === 'Resolved' || status === 'Closed') {
      rec.resolvedAt = rec.resolvedAt || now;
      rec.resolvedBy = rec.resolvedBy || actor;
    }
    rec.updatedAt = now;

    this.saveToDisk();
    this.syncDoc('lpg_complaints', rec.complaintId, rec);
    const auditAction =
      status === 'Escalated to Distributor' && prevStatus !== status
        ? 'COMPLAINT_ESCALATED'
        : status === 'Resolved' && prevStatus !== status
          ? 'COMPLAINT_RESOLVED'
          : 'COMPLAINT_UPDATED';
    this.appendAudit(
      actor,
      role,
      auditAction,
      rec.complaintId,
      diffs.length > 0 ? `${diffs.join('; ')}` : `Status -> ${status} (no field changes)`
    );
    if (prevPriority !== rec.priority) {
      // Already captured in diffs above
    }
    return rec;
  }

  updateSettings(
    patch: Partial<
      Pick<
        LpgSettingsRecord,
        | 'moduleEnabled'
        | 'officialChargeDisclaimer'
        | 'requireRefVerificationBeforeDelivery'
        | 'minBookingGapDays'
        | 'surakshaHoseIntervalMonths'
      >
    >,
    actor: string,
    role: string
  ): LpgSettingsRecord {
    const nextPatch = { ...patch };
    const diffs: string[] = [];
    if (nextPatch.minBookingGapDays !== undefined) {
      if (nextPatch.minBookingGapDays === null || nextPatch.minBookingGapDays === ('' as unknown as null)) {
        nextPatch.minBookingGapDays = null;
      } else {
        const parsed = Math.trunc(Number(nextPatch.minBookingGapDays));
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 365) {
          throw this.httpError(
            400,
            'INVALID_MIN_BOOKING_GAP',
            'Minimum booking gap must be between 1 and 365 days, or left blank.'
          );
        }
        nextPatch.minBookingGapDays = parsed;
      }
    }
    if (nextPatch.surakshaHoseIntervalMonths !== undefined) {
      const prevHose = this.state.settings.surakshaHoseIntervalMonths ?? null;
      if (
        nextPatch.surakshaHoseIntervalMonths === null ||
        nextPatch.surakshaHoseIntervalMonths === ('' as unknown as null)
      ) {
        nextPatch.surakshaHoseIntervalMonths = null;
      } else {
        const num = Number(nextPatch.surakshaHoseIntervalMonths);
        if (!Number.isInteger(num) || num < 1 || num > 120) {
          throw this.httpError(
            400,
            'INVALID_HOSE_INTERVAL',
            'Suraksha hose replacement interval must be a whole number of months between 1 and 120, or left blank.'
          );
        }
        nextPatch.surakshaHoseIntervalMonths = num;
      }
      if (prevHose !== nextPatch.surakshaHoseIntervalMonths) {
        diffs.push(
          `Suraksha hose interval: ${prevHose ?? 'unset'} -> ${nextPatch.surakshaHoseIntervalMonths ?? 'unset'} months`
        );
      }
    }
    this.state.settings = {
      ...this.state.settings,
      ...nextPatch,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    };
    this.saveToDisk();
    this.syncDoc('lpg_settings', 'default', this.state.settings);
    this.appendAudit(
      actor,
      role,
      'SETTINGS_UPDATED',
      'lpg_settings/default',
      diffs.length > 0 ? `Updated LPG settings: ${diffs.join('; ')}` : 'Updated LPG module policy settings.'
    );
    return this.getSnapshot().settings;
  }

  private httpError(statusCode: number, code: string, message: string): Error {
    const err = new Error(message) as Error & { statusCode?: number; code?: string };
    err.statusCode = statusCode;
    err.code = code;
    return err;
  }
}
