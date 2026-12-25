import fs from 'node:fs';
import path from 'node:path';
import {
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
  LpgDeliveryRecord,
  LpgDistributorRecord,
  LpgExpenseRecord,
  LpgFollowUpRecord,
  LpgNotificationRecord,
  LpgPaymentTransactionRecord,
  LpgProductHistoryRecord,
  LpgProductRecord,
  LpgRefVerificationStatus,
  LpgReminderRuleRecord,
  LpgServiceRecord,
  LpgSettingsRecord,
  LpgStateSnapshot,
  computeLpgExpectedClosingCash,
  getFinancialYearLabel,
} from '../shared/lpgTypes.js';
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
    settings: {
      moduleEnabled: true,
      officialChargeDisclaimer:
        'Local shop assistance fees are configurable and separate from official IndianOil cylinder charges.',
      smsProviderConfigured: Boolean(process.env.FAST2SMS_API_KEY || process.env.SMS_API_KEY),
      whatsappProviderConfigured: Boolean(
        process.env.WHATSAPP_API_KEY && process.env.WHATSAPP_API_KEY !== 'MY_WHATSAPP_API_KEY'
      ),
      requireRefVerificationBeforeDelivery: true,
      updatedBy: 'SYSTEM_DEFAULT',
      updatedAt: now,
    },
    sequences: {
      connection: 0,
      booking: 0,
      event: 0,
      followUp: 0,
      delivery: 0,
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

  private sanitizeConnectionForClient(conn: LpgConnectionRecord): LpgConnectionRecord {
    const { indianOilAppPassword, ...rest } = conn;
    return {
      ...rest,
      hasIndianOilAppPassword: Boolean(typeof indianOilAppPassword === 'string' && indianOilAppPassword.trim()),
    };
  }

  getSnapshot(): LpgStateSnapshot {
    return {
      ...this.state,
      connections: this.state.connections.map((conn) => this.sanitizeConnectionForClient(conn)),
      settings: {
        ...this.state.settings,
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

  createDistributor(
    input: Omit<LpgDistributorRecord, 'distributorId' | 'createdAt' | 'updatedAt' | 'active'>,
    actor: string,
    role: string
  ): LpgDistributorRecord {
    this.state.sequences.distributor += 1;
    const now = new Date().toISOString();
    const record: LpgDistributorRecord = {
      ...input,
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

  createConnection(
    input: Omit<LpgConnectionRecord, 'connectionId' | 'createdBy' | 'createdAt' | 'updatedAt' | 'activeStatus' | 'lastDeliveredDate'>,
    actor: string,
    role: string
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
    const record: LpgConnectionRecord = {
      ...baseInput,
      ...(safeEncryptedPassword ? { indianOilAppPassword: safeEncryptedPassword } : {}),
      connectionId: `LPGC-${String(this.state.sequences.connection).padStart(6, '0')}`,
      consumerNumber: consumerUpper,
      lpgId: cleanLpgId,
      activeStatus: 'Active',
      lastDeliveredDate: null,
      createdBy: actor,
      createdAt: now,
      updatedAt: now,
    };
    this.state.connections.unshift(record);
    this.saveToDisk();
    this.syncDoc('lpg_connections', record.connectionId, record);
    this.appendAudit(actor, role, 'CONNECTION_CREATED', record.connectionId, `Linked ${record.consumerNumber} (${record.connectionType}) to CRM customer ${record.customerId}.`);
    return this.sanitizeConnectionForClient(record);
  }

  getConnectionById(connectionId: string): LpgConnectionRecord | undefined {
    return this.state.connections.find((c) => c.connectionId === connectionId);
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
    },
    actor: string,
    role: string,
    universalRef?: string
  ): LpgBookingRecord {
    const conn = this.getConnectionById(input.connectionId);
    if (!conn) {
      throw this.httpError(404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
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
      bookingDate: input.bookingDate || now.slice(0, 10),
      deliveryDate: input.status === 'Delivered' ? now.slice(0, 10) : null,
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

    if (booking.status !== 'Draft' && booking.status !== 'Cancelled' && (cylAmt + feeAmt) > 0) {
      this.recordCollection(booking.customerId, booking.bookingId, 'Cylinder Value', cylAmt);
      if (feeAmt > 0) {
        this.recordCollection(booking.customerId, booking.bookingId, 'Local Service Fee', feeAmt);
      }
    }

    if (booking.status === 'Delivered') {
      conn.lastDeliveredDate = booking.deliveryDate;
      conn.updatedAt = now;
      this.syncDoc('lpg_connections', conn.connectionId, conn);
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
    role: string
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
        this.syncDoc('lpg_connections', conn.connectionId, conn);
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
      existing.deliveryStaff = input.deliveryStaff;
      existing.status = input.status;
      existing.receiverNote = input.receiverNote;
      existing.updatedBy = actor;
      existing.updatedAt = now;
      this.saveToDisk();
      this.syncDoc('lpg_deliveries', existing.deliveryId, existing);
      this.appendAudit(actor, role, 'DELIVERY_UPDATED', existing.deliveryId, `Status ${existing.status}`);
      return existing;
    }

    this.state.sequences.delivery += 1;
    const rec: LpgDeliveryRecord = {
      deliveryId: `LPGDL-${String(this.state.sequences.delivery).padStart(6, '0')}`,
      bookingId: input.bookingId,
      connectionId: input.connectionId,
      customerId: input.customerId,
      customerName: input.customerName,
      consumerNumber: input.consumerNumber,
      deliveryDate: input.deliveryDate || now.slice(0, 10),
      cylinderSerialOut: input.cylinderSerialOut,
      cylinderSerialIn: input.cylinderSerialIn,
      deliveryStaff: input.deliveryStaff,
      status: input.status,
      receiverNote: input.receiverNote,
      updatedBy: actor,
      updatedAt: now,
    };
    this.state.deliveries.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_deliveries', rec.deliveryId, rec);
    this.appendAudit(actor, role, 'DELIVERY_CREATED', rec.deliveryId, `Status ${rec.status} for ${rec.consumerNumber}`);
    return rec;
  }

  createService(
    input: { name: string; category: string; unitPrice: number; priceDisclaimer?: string },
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
      active: true,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    };
    this.state.services.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_services', rec.serviceId, rec);
    this.appendAudit(actor, role, 'SERVICE_CREATED', rec.serviceId, `Added service ${rec.name} (₹${rec.unitPrice})`);
    return rec;
  }

  createProduct(
    input: { name: string; category: string; unitPrice: number; stockQty: number; reorderLevel: number; sku?: string },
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
      active: true,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    };
    this.state.products.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_products', rec.productId, rec);
    this.appendAudit(actor, role, 'PRODUCT_CREATED', rec.productId, `Added product ${rec.name} (Stock: ${rec.stockQty})`);
    return rec;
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
    },
    actor: string,
    role: string
  ): LpgProductHistoryRecord {
    if (!input.oldSerial.trim() || !input.newSerial.trim() || !input.reason.trim()) {
      throw this.httpError(400, 'REPLACEMENT_FIELDS_REQUIRED', 'Old serial, new serial, and reason are required.');
    }
    this.state.sequences.history += 1;
    const rec: LpgProductHistoryRecord = {
      historyId: `LPGREP-${String(this.state.sequences.history).padStart(6, '0')}`,
      recordType: 'REPLACEMENT',
      productId: input.productId ?? null,
      itemName: input.itemName.trim(),
      connectionId: input.connectionId,
      customerId: input.customerId,
      customerName: input.customerName,
      stockDelta: null,
      oldSerial: input.oldSerial.trim(),
      newSerial: input.newSerial.trim(),
      reason: input.reason.trim(),
      chargeAmount: Math.max(0, Number(input.chargeAmount) || 0),
      actor,
      approvedBy: actor,
      immutableLock: true,
      createdAt: new Date().toISOString(),
    };
    this.state.productHistory.unshift(rec);
    this.saveToDisk();
    this.syncDoc('lpg_product_history', rec.historyId, rec);
    this.appendAudit(actor, role, 'REPLACEMENT_LOCKED', rec.historyId, `Immutable replacement ${rec.oldSerial} -> ${rec.newSerial}`);
    return rec;
  }

  private recordCollection(
    customerId: string,
    bookingId: string | null,
    category: LpgCollectionRecord['category'],
    amountDue: number
  ): void {
    this.state.sequences.collection += 1;
    const now = new Date().toISOString();
    const rec: LpgCollectionRecord = {
      collectionId: `LPGCOL-${String(this.state.sequences.collection).padStart(6, '0')}`,
      date: now.slice(0, 10),
      customerId,
      bookingId,
      category,
      amountDue,
      amountCollected: 0,
      status: 'Pending',
      updatedAt: now,
    };
    this.state.collections.unshift(rec);
    this.syncDoc('lpg_collections', rec.collectionId, rec);
  }

  recordPayment(
    input: {
      customerId: string;
      customerName: string;
      bookingId?: string | null;
      category: LpgPaymentTransactionRecord['category'];
      amount: number;
      mode: LpgPaymentTransactionRecord['mode'];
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
    this.state.sequences.payment += 1;
    const now = new Date().toISOString();
    const fy = getFinancialYearLabel(new Date(now));
    const rec: LpgPaymentTransactionRecord = {
      paymentId: `LPGPAY-${String(this.state.sequences.payment).padStart(6, '0')}`,
      erpReceiptNo: input.erpReceiptNo || `MCR-${fy}-L${String(this.state.sequences.payment).padStart(5, '0')}`,
      customerId: input.customerId,
      customerName: input.customerName,
      bookingId: input.bookingId ?? null,
      category: input.category,
      amount,
      mode: input.mode,
      date: input.date || now.slice(0, 10),
      remarks: (input.remarks ?? '').trim(),
      recordedBy: actor,
      createdAt: now,
    };
    this.state.paymentTransactions.unshift(rec);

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
    this.appendAudit(actor, role, 'PAYMENT_RECORDED', rec.erpReceiptNo, `${rec.category} ₹${rec.amount} via ${rec.mode}`);
    return rec;
  }

  recordExpense(
    input: { date?: string; category: string; description: string; amount: number; mode: LpgExpenseRecord['mode'] },
    actor: string,
    role: string
  ): LpgExpenseRecord {
    const amount = Math.max(0, Number(input.amount) || 0);
    if (amount <= 0) throw this.httpError(400, 'INVALID_AMOUNT', 'Expense amount must be greater than zero.');
    this.state.sequences.expense += 1;
    const now = new Date().toISOString();
    const rec: LpgExpenseRecord = {
      expenseId: `LPGEXP-${String(this.state.sequences.expense).padStart(6, '0')}`,
      date: input.date || now.slice(0, 10),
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
    const refunds = (existing?.refunds ?? 0) + paymentRefunds;
    const bankDeposits = existing?.bankDeposits ?? 0;

    return {
      date,
      openingBalance,
      cashReceived,
      otherReceipts,
      expenses,
      refunds,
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
        bankDeposits: 0,
        expectedClosingCash: 0,
        notes: '',
        updatedBy: actor,
        updatedAt: new Date().toISOString(),
      };
      this.state.cashRegisters.unshift(reg);
    } else {
      reg.cashReceived = cashReceived;
      reg.expenses = Math.max(reg.expenses, expenseCash);
      reg.refunds = paymentRefunds;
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
    const cashReceived = this.state.paymentTransactions
      .filter((p) => p.date === input.date && p.mode === 'Cash' && p.category !== 'Refund')
      .reduce((sum, p) => sum + p.amount, 0);
    const rec: LpgCashRegisterRecord = {
      date: input.date,
      openingBalance: Math.max(0, Number(input.openingBalance) || 0),
      cashReceived,
      otherReceipts: Math.max(0, Number(input.otherReceipts) || 0),
      expenses: Math.max(0, Number(input.expenses) || 0),
      refunds: Math.max(0, Number(input.refunds) || 0),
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

  closeCashRegister(
    date: string,
    actualCountedCash: number,
    notes: string,
    actor: string,
    role: string
  ): LpgCashClosingRecord {
    const reg = this.getOrBuildCashRegister(date);
    this.state.sequences.closing += 1;
    const counted = Math.max(0, Number(actualCountedCash) || 0);
    const closing: LpgCashClosingRecord = {
      closingId: `LPGCLS-${String(this.state.sequences.closing).padStart(6, '0')}`,
      date,
      openingBalance: reg.openingBalance,
      cashReceived: reg.cashReceived,
      otherReceipts: reg.otherReceipts,
      expenses: reg.expenses,
      refunds: reg.refunds,
      bankDeposits: reg.bankDeposits,
      expectedClosingCash: reg.expectedClosingCash,
      actualCountedCash: counted,
      variance: counted - reg.expectedClosingCash,
      closedBy: actor,
      closedAt: new Date().toISOString(),
      notes: notes.trim(),
      immutableLock: true,
    };
    this.state.cashClosings.unshift(closing);
    this.saveToDisk();
    this.syncDoc('lpg_cash_closings', closing.closingId, closing);
    this.appendAudit(actor, role, 'CASH_CLOSED', closing.closingId, `Date ${date}; Expected ₹${closing.expectedClosingCash}; Counted ₹${counted}; Variance ₹${closing.variance}`);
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
    const rec: LpgComplaintRecord = {
      complaintId: `LPGCMP-${String(this.state.sequences.complaint).padStart(6, '0')}`,
      ...input,
      status: 'Open',
      resolutionNote: '',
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
    role: string
  ): LpgComplaintRecord {
    const rec = this.state.complaints.find((c) => c.complaintId === complaintId);
    if (!rec) throw this.httpError(404, 'COMPLAINT_NOT_FOUND', 'Complaint not found.');
    rec.status = status;
    rec.resolutionNote = resolutionNote.trim() || rec.resolutionNote;
    rec.updatedAt = new Date().toISOString();
    this.saveToDisk();
    this.syncDoc('lpg_complaints', rec.complaintId, rec);
    this.appendAudit(actor, role, 'COMPLAINT_UPDATED', rec.complaintId, `Status -> ${status}`);
    return rec;
  }

  updateSettings(
    patch: Partial<Pick<LpgSettingsRecord, 'moduleEnabled' | 'officialChargeDisclaimer' | 'requireRefVerificationBeforeDelivery'>>,
    actor: string,
    role: string
  ): LpgSettingsRecord {
    this.state.settings = {
      ...this.state.settings,
      ...patch,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    };
    this.saveToDisk();
    this.syncDoc('lpg_settings', 'default', this.state.settings);
    this.appendAudit(actor, role, 'SETTINGS_UPDATED', 'lpg_settings/default', 'Updated LPG module policy settings.');
    return this.getSnapshot().settings;
  }

  private httpError(statusCode: number, code: string, message: string): Error {
    const err = new Error(message) as Error & { statusCode?: number; code?: string };
    err.statusCode = statusCode;
    err.code = code;
    return err;
  }
}
