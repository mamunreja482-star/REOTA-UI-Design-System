import { deriveCustomerReferenceNo } from '../shared/referenceRegistry.js';
import { Express, Request, RequestHandler, Response } from 'express';
import {
  LpgBookingStatus,
  LpgCategory,
  LpgComplaintRecord,
  LpgConnectionType,
  LpgCylinderHolderType,
  LpgCylinderVariant,
  LpgDeliveryRecord,
  LpgEkycStatus,
  LpgFollowUpRecord,
  LpgPaymentCategory,
  LpgPaymentMode,
  LpgRefVerificationStatus,
  LpgReminderBasis,
  LpgReminderScope,
  LPG_PAYMENT_MODES,
  assertNoEkycSensitiveData,
  assertNoIndianOilCredentials,
  calculateLpgReminders,
  calculateSurakshaHoseDueList,
  computeLpgPaymentSummary,
  computeLpgTodaysWork,
  istTodayIso,
} from '../shared/lpgTypes.js';
import { decryptSensitiveField, encryptSensitiveField } from './crypto.js';
import { ErpStore } from './erpStore.js';
import { ErpCustomer } from './erpTypes.js';
import { LpgStore } from './lpgStore.js';
import type { Phase03Store } from './phase03Store.js';
import { ServerUser } from './types.js';

interface AuthedRequest extends Request {
  authUser?: ServerUser;
}

function actorOf(req: AuthedRequest): { actor: string; role: string } {
  const u = req.authUser;
  return {
    actor: String(u?.fullName || u?.userId || u?.email || 'Authenticated User'),
    role: String(u?.role || '').toUpperCase(),
  };
}

function sendOk(res: Response, data: unknown, message = 'OK', status = 200): void {
  res.status(status).json({
    success: true,
    message,
    data,
    meta: { timestamp: new Date().toISOString() },
  });
}

function sendErr(res: Response, status: number, code: string, message: string, extra?: Record<string, unknown>): void {
  res.status(status).json({
    success: false,
    code,
    error: { code, message },
    message,
    data: extra ?? null,
    meta: { timestamp: new Date().toISOString() },
    errors: { code: [code] },
  });
}

function handleErr(res: Response, err: unknown): void {
  const e = err as { statusCode?: number; code?: string; message?: string; details?: Record<string, unknown> };
  const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
  sendErr(
    res,
    status,
    e.code || 'LPG_ERROR',
    status === 500 ? 'Internal LPG service error.' : e.message || 'Request failed.',
    e.details
  );
}

function requireRoles(allowed: string[]): RequestHandler {
  return (req: Request, res: Response, next) => {
    const role = String((req as AuthedRequest).authUser?.role || '').toUpperCase();
    if (!allowed.includes(role)) {
      sendErr(
        res,
        403,
        'LPG_FORBIDDEN',
        `Role "${role || 'UNKNOWN'}" is not permitted for this LPG action.`
      );
      return;
    }
    next();
  };
}

function buildCustomerSnapshot(c: ErpCustomer, lpgStore: LpgStore) {
  const primaryConn = lpgStore.getPrimaryConnectionByCustomerId(c.customerId);
  const lpgProfile = c.lpgProfile ?? (primaryConn ? lpgStore.toLpgCustomerProfile(primaryConn) : null);
  return {
    customerId: c.customerId,
    erpRefNo: deriveCustomerReferenceNo(c.customerId, c.referenceNo),
    fullName: c.fullName || c.name || '',
    fatherOrHusbandName: c.fatherOrHusbandName || '',
    mobile: c.mobile || '',
    altMobile: '',
    whatsapp: c.whatsapp || '',
    village: c.village || '',
    address: c.presentAddress || c.permanentAddress || '',
    district: c.district || '',
    pinCode: c.pinCode || '',
    status: c.status,
    smsConsent: Boolean(c.consents?.find((x) => x.category === 'SMS_CONSENT')?.granted),
    whatsappConsent: Boolean(c.consents?.find((x) => x.category === 'WHATSAPP_CONSENT')?.granted),
    lpgProfile,
    hasIndianOilAppPassword: primaryConn ? lpgStore.hasAppPassword(primaryConn.connectionId) : false,
  };
}

function findCrmCustomer(erpStore: ErpStore, customerId: string): ErpCustomer | undefined {
  const id = String(customerId || '').trim();
  if (!id) return undefined;
  return erpStore.customers.find((c) => c.customerId === id);
}

export function registerLpgRoutes(
  app: Express,
  lpgStore: LpgStore,
  erpStore: ErpStore,
  requireAuth: RequestHandler,
  phase03Store?: Phase03Store
): void {
  const canRead = requireRoles(['ADMIN', 'MANAGER', 'STAFF', 'AUDITOR']);
  const canOperate = requireRoles(['ADMIN', 'MANAGER', 'STAFF']);
  const canManage = requireRoles(['ADMIN', 'MANAGER']);
  const canAdmin = requireRoles(['ADMIN']);
  const canReadAudit = requireRoles(['ADMIN', 'MANAGER', 'AUDITOR']);
  const DISTRIBUTOR_ADMIN_NAMES = new Set(['SK SARMINA KHATUN', 'SARMINA KHATUN', 'MAMUN REJA']);
  const isDistributorAdmin = (req: AuthedRequest): boolean => {
    const { role, actor } = actorOf(req);
    if (role === 'ADMIN') return true;
    if (role === 'MANAGER' && DISTRIBUTOR_ADMIN_NAMES.has(actor.trim().toUpperCase())) return true;
    return false;
  };
  const canEditDistributor: RequestHandler = (req, res, next) => {
    if (!isDistributorAdmin(req as AuthedRequest)) {
      const { role } = actorOf(req as AuthedRequest);
      sendErr(
        res,
        403,
        'LPG_FORBIDDEN',
        `Role "${role || 'UNKNOWN'}" is not permitted to edit LPG distributors. Admin access required.`
      );
      return;
    }
    next();
  };

  const assertNoIndianOilAppPasswordKey = (input: unknown): void => {
    if (!input || typeof input !== 'object') return;
    if (Array.isArray(input)) {
      for (const item of input) assertNoIndianOilAppPasswordKey(item);
      return;
    }
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (key.replace(/[_\-\s]/g, '').toLowerCase() === 'indianoilapppassword') {
        const err = new Error(`Forbidden credential field "${key}" rejected on this endpoint.`);
        (err as Error & { statusCode?: number; code?: string }).statusCode = 400;
        (err as Error & { statusCode?: number; code?: string }).code = 'FORBIDDEN_CREDENTIAL_FIELD';
        throw err;
      }
      if (value && typeof value === 'object') {
        assertNoIndianOilAppPasswordKey(value);
      }
    }
  };

  // Credential ban middleware across ALL LPG mutating endpoints
  const rejectCredentials: RequestHandler = (req, res, next) => {
    try {
      assertNoIndianOilCredentials(req.body);
      assertNoIndianOilAppPasswordKey(req.body);
      next();
    } catch (err) {
      handleErr(res, err);
    }
  };

  // Connection endpoint still rejects password/OTP/MPIN/PIN/tokens, while allowing
  // narrow handling of optional indianOilAppPassword when status === 'Registered'.
  // Also rejects any Aadhaar/OTP/biometric fields for e-KYC privacy compliance.
  const rejectDisallowedConnectionCredentials: RequestHandler = (req, res, next) => {
    try {
      assertNoIndianOilCredentials(req.body);
      assertNoEkycSensitiveData(req.body);
      next();
    } catch (err) {
      handleErr(res, err);
    }
  };

  const rejectEkycSensitive: RequestHandler = (req, res, next) => {
    try {
      assertNoIndianOilCredentials(req.body);
      assertNoEkycSensitiveData(req.body);
      next();
    } catch (err) {
      handleErr(res, err);
    }
  };

  // Single hydration check per read
  const ensureHydrated: RequestHandler = async (_req, _res, next) => {
    try {
      await lpgStore.hydrateFromFirestoreIfAvailable();
      next();
    } catch {
      next();
    }
  };

  // Overview snapshot (role-filtered: omits full audit logs for STAFF)
  app.get('/api/v1/lpg/overview', requireAuth, canRead, ensureHydrated, (req: AuthedRequest, res) => {
    const { role } = actorOf(req);
    const snap = lpgStore.getSnapshot();
    const customers = erpStore.customers;
    const nameMap = new Map(customers.map((c) => [c.customerId, c.fullName || c.name || c.customerId]));
    const activeRule = lpgStore.getActiveReminderRule();
    const today = istTodayIso();
    const reminders = calculateLpgReminders({
      connections: snap.connections,
      bookings: snap.bookings,
      customerNamesById: nameMap,
      rule: activeRule,
      todayIso: today,
    });
    const hoseDue = calculateSurakshaHoseDueList({
      connections: snap.connections,
      customerNamesById: nameMap,
      intervalMonths: snap.settings.surakshaHoseIntervalMonths ?? null,
      todayIso: today,
    });
    const cylinderRegister = lpgStore.getCylinderRegister();
    const cashRegister = lpgStore.getOrBuildCashRegister(today);
    const todaysWork = computeLpgTodaysWork({
      followUps: snap.followUps,
      deliveries: snap.deliveries,
      collections: snap.collections,
      paymentTransactions: snap.paymentTransactions,
      complaints: snap.complaints,
      hoseDue,
      todayIso: today,
    });

    sendOk(res, {
      role,
      canEditDistributors: isDistributorAdmin(req),
      distributors: snap.distributors,
      connections: snap.connections,
      bookings: snap.bookings,
      bookingEvents: snap.bookingEvents.slice(0, 200),
      reminderRules: snap.reminderRules,
      reminders,
      hoseDue,
      todaysWork,
      followUps: snap.followUps,
      deliveries: snap.deliveries,
      cylinderStock: cylinderRegister.stock,
      cylinderMovements: cylinderRegister.movements,
      services: snap.services,
      products: snap.products,
      productHistory: snap.productHistory,
      collections: snap.collections,
      paymentTransactions: snap.paymentTransactions,
      paymentSummary: computeLpgPaymentSummary(snap.paymentTransactions),
      cashRegister,
      cashClosings: snap.cashClosings,
      expenses: snap.expenses,
      notifications: snap.notifications,
      complaints: snap.complaints,
      aiAuditLogs: role === 'STAFF' ? [] : snap.aiAuditLogs.slice(0, 200),
      auditLogs: role === 'STAFF' ? [] : snap.auditLogs.slice(0, 300),
      settings: snap.settings,
    });
  });

  // Today's Work counts (strictly Asia/Kolkata, matching filtered list predicates 1:1)
  app.get('/api/v1/lpg/todays-work', requireAuth, canRead, ensureHydrated, (_req, res) => {
    const snap = lpgStore.getSnapshot();
    const nameMap = new Map(erpStore.customers.map((c) => [c.customerId, c.fullName || c.name || c.customerId]));
    const today = istTodayIso();
    const hoseDue = calculateSurakshaHoseDueList({
      connections: snap.connections,
      customerNamesById: nameMap,
      intervalMonths: snap.settings.surakshaHoseIntervalMonths ?? null,
      todayIso: today,
    });
    const summary = computeLpgTodaysWork({
      followUps: snap.followUps,
      deliveries: snap.deliveries,
      collections: snap.collections,
      paymentTransactions: snap.paymentTransactions,
      complaints: snap.complaints,
      hoseDue,
      todayIso: today,
    });
    sendOk(res, summary);
  });

  // Read-only search against EXISTING Customer CRM Master (NO second registration!)
  app.get('/api/v1/lpg/consumers', requireAuth, canRead, ensureHydrated, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const ekycFilter = String(req.query.ekycStatus || '').trim();
    const all = erpStore.customers;
    const matched = all.filter((c) => {
      const primaryConn = lpgStore.getPrimaryConnectionByCustomerId(c.customerId);
      const profile = c.lpgProfile ?? (primaryConn ? lpgStore.toLpgCustomerProfile(primaryConn) : null);
      if (ekycFilter && ekycFilter !== 'ALL') {
        const currentEkyc = profile?.ekycStatus ?? 'Not checked';
        if (currentEkyc !== ekycFilter) return false;
      }
      if (!q) return true;
      return [
        c.customerId,
        c.referenceNo || '',
        c.fullName || c.name || '',
        c.mobile || '',
        c.village || '',
        c.presentAddress || '',
        profile?.consumerNumber || '',
        profile?.lpgId || '',
        profile?.svNumber || '',
      ].some((val) => val.toLowerCase().includes(q));
    });
    sendOk(res, matched.slice(0, 50).map((c) => buildCustomerSnapshot(c, lpgStore)));
  });

  // Explicit guard: prevent any attempt to create duplicate CRM customers through LPG API
  app.post('/api/v1/lpg/consumers', requireAuth, canRead, (_req, res) => {
    sendErr(
      res,
      409,
      'SINGLE_CUSTOMER_MASTER',
      'Register new customers inside Existing Customer CRM. LPG never creates duplicate customer records.'
    );
  });

  // Distributors
  app.post('/api/v1/lpg/distributors', requireAuth, canManage, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const { name, code, contactPerson, phone, areaCovered, areaOfficeName, areaOfficeAddress, serviceWindow, notes } =
        req.body ?? {};
      if (!String(name || '').trim()) {
        sendErr(res, 400, 'NAME_REQUIRED', 'Distributor name is required.');
        return;
      }
      const record = lpgStore.createDistributor(
        {
          name: String(name).trim(),
          code: String(code || '').trim(),
          contactPerson: String(contactPerson || '').trim(),
          phone: String(phone || '').trim(),
          areaCovered: String(areaCovered || '').trim(),
          areaOfficeName: String(areaOfficeName || '').trim(),
          areaOfficeAddress: String(areaOfficeAddress || '').trim(),
          serviceWindow: String(serviceWindow || '').trim(),
          notes: String(notes || '').trim(),
        },
        actor,
        role
      );
      sendOk(res, record, 'Distributor created', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.patch('/api/v1/lpg/distributors/:distributorId', requireAuth, canEditDistributor, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const distributorId = String(req.params.distributorId || '').trim();
      const b = req.body ?? {};
      const updated = lpgStore.updateDistributor(
        distributorId,
        {
          ...(b.name !== undefined ? { name: String(b.name) } : {}),
          ...(b.code !== undefined ? { code: String(b.code) } : {}),
          ...(b.contactPerson !== undefined ? { contactPerson: String(b.contactPerson) } : {}),
          ...(b.phone !== undefined ? { phone: String(b.phone) } : {}),
          ...(b.areaCovered !== undefined ? { areaCovered: String(b.areaCovered) } : {}),
          ...(b.areaOfficeName !== undefined ? { areaOfficeName: String(b.areaOfficeName) } : {}),
          ...(b.areaOfficeAddress !== undefined ? { areaOfficeAddress: String(b.areaOfficeAddress) } : {}),
          ...(b.serviceWindow !== undefined ? { serviceWindow: String(b.serviceWindow) } : {}),
          ...(b.notes !== undefined ? { notes: String(b.notes) } : {}),
        },
        actor,
        role
      );
      sendOk(res, updated, 'Distributor updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Sanitized connections list for Global Search and live sync (NEVER includes password ciphertext or plaintext)
  app.get('/api/v1/lpg/connections', requireAuth, canRead, ensureHydrated, (req, res) => {
    const ekycFilter = String(req.query.ekycStatus || '').trim();
    const snap = lpgStore.getSnapshot();
    const nameMap = new Map(erpStore.customers.map((c) => [c.customerId, c.fullName || c.name || c.customerId]));
    const rows = snap.connections
      .filter((conn) => {
        if (!ekycFilter || ekycFilter === 'ALL') return true;
        return (conn.ekycStatus ?? 'Not checked') === ekycFilter;
      })
      .map((conn) => ({
        ...conn,
        customerName: nameMap.get(conn.customerId) || conn.customerId,
      }));
    sendOk(res, rows);
  });

  // LPG Connections (multiple per CRM customer allowed; unique on consumerNumber & optional lpgId)
  app.post('/api/v1/lpg/connections', requireAuth, canOperate, rejectDisallowedConnectionCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const customer = findCrmCustomer(erpStore, String(b.customerId || ''));
      if (!customer) {
        sendErr(
          res,
          404,
          'CRM_CUSTOMER_NOT_FOUND',
          'Select a valid customer from Existing Customer CRM first.'
        );
        return;
      }
      const appRegistrationStatus =
        b.appRegistrationStatus === 'Registered' || b.appRegistrationStatus === 'Assisted Setup Pending'
          ? b.appRegistrationStatus
          : 'Not Using App';

      let encryptedAppPassword: string | undefined;
      if (
        appRegistrationStatus === 'Registered' &&
        b.indianOilAppPassword !== undefined &&
        b.indianOilAppPassword !== null
      ) {
        if (typeof b.indianOilAppPassword !== 'string') {
          sendErr(res, 400, 'INVALID_APP_PASSWORD', 'IndianOil App Password must be text.');
          return;
        }
        const trimmedPassword = b.indianOilAppPassword.trim();
        if (trimmedPassword.length > 128) {
          sendErr(res, 400, 'INVALID_APP_PASSWORD', 'IndianOil App Password cannot exceed 128 characters.');
          return;
        }
        if (trimmedPassword) {
          encryptedAppPassword = encryptSensitiveField(trimmedPassword);
        }
      }

      const record = lpgStore.createConnection(
        {
          customerId: customer.customerId,
          consumerNumber: String(b.consumerNumber || ''),
          lpgId: String(b.lpgId || ''),
          connectionType: (b.connectionType as LpgConnectionType) || 'Domestic 14.2 kg',
          category: (b.category as LpgCategory) || 'General',
          distributorId: String(b.distributorId || ''),
          svNumber: String(b.svNumber || '').trim(),
          connectionDate: String(b.connectionDate || istTodayIso()),
          kycStatus: b.kycStatus === 'Verified' || b.kycStatus === 'Incomplete' ? b.kycStatus : 'Pending',
          ekycStatus:
            b.ekycStatus === 'Done' || b.ekycStatus === 'Pending' || b.ekycStatus === 'Not checked'
              ? (b.ekycStatus as LpgEkycStatus)
              : 'Not checked',
          ekycDate: b.ekycDate ? String(b.ekycDate).trim() : null,
          surakshaHoseReplacedDate: b.surakshaHoseReplacedDate ? String(b.surakshaHoseReplacedDate).trim() : null,
          ...(b.whatsappOptOut !== undefined ? { whatsappOptOut: Boolean(b.whatsappOptOut) } : {}),
          ...(b.whatsappOptOutDate !== undefined
            ? { whatsappOptOutDate: b.whatsappOptOutDate ? String(b.whatsappOptOutDate).trim() : null }
            : {}),
          appRegistrationStatus,
          appRegistrationNote: String(b.appRegistrationNote || '').trim(),
          ...(encryptedAppPassword ? { indianOilAppPassword: encryptedAppPassword } : {}),
        },
        actor,
        role,
        customer
      );
      sendOk(res, record, 'Connection created', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Update LPG Connection atomically (syncs CRM customer lpgProfile + server-only credential doc)
  app.patch('/api/v1/lpg/connections/:connectionId', requireAuth, canOperate, rejectDisallowedConnectionCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const connectionId = String(req.params.connectionId || '').trim();
      const existing = lpgStore.getConnectionById(connectionId);
      if (!existing) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
        return;
      }
      const b = req.body ?? {};
      const targetCustomerId = String(b.customerId || existing.customerId);
      const customer = findCrmCustomer(erpStore, targetCustomerId);
      if (!customer) {
        sendErr(res, 404, 'CRM_CUSTOMER_NOT_FOUND', 'Select a valid customer from Existing Customer CRM first.');
        return;
      }
      const nextStatus =
        b.appRegistrationStatus === 'Registered' ||
        b.appRegistrationStatus === 'Assisted Setup Pending' ||
        b.appRegistrationStatus === 'Not Using App'
          ? b.appRegistrationStatus
          : existing.appRegistrationStatus;

      let encryptedAppPassword: string | undefined;
      if (
        nextStatus === 'Registered' &&
        b.indianOilAppPassword !== undefined &&
        b.indianOilAppPassword !== null
      ) {
        if (typeof b.indianOilAppPassword !== 'string') {
          sendErr(res, 400, 'INVALID_APP_PASSWORD', 'IndianOil App Password must be text.');
          return;
        }
        const trimmedPassword = b.indianOilAppPassword.trim();
        if (trimmedPassword.length > 128) {
          sendErr(res, 400, 'INVALID_APP_PASSWORD', 'IndianOil App Password cannot exceed 128 characters.');
          return;
        }
        if (trimmedPassword) {
          encryptedAppPassword = encryptSensitiveField(trimmedPassword);
        }
      }

      const updated = lpgStore.updateConnection(
        connectionId,
        {
          customerId: customer.customerId,
          ...(b.consumerNumber !== undefined ? { consumerNumber: String(b.consumerNumber) } : {}),
          ...(b.lpgId !== undefined ? { lpgId: String(b.lpgId) } : {}),
          ...(b.connectionType !== undefined ? { connectionType: b.connectionType as LpgConnectionType } : {}),
          ...(b.category !== undefined ? { category: b.category as LpgCategory } : {}),
          ...(b.distributorId !== undefined ? { distributorId: String(b.distributorId) } : {}),
          ...(b.svNumber !== undefined ? { svNumber: String(b.svNumber) } : {}),
          ...(b.kycStatus !== undefined
            ? {
                kycStatus:
                  b.kycStatus === 'Verified' || b.kycStatus === 'Incomplete' ? b.kycStatus : 'Pending',
              }
            : {}),
          ...(b.ekycStatus !== undefined ? { ekycStatus: b.ekycStatus as LpgEkycStatus } : {}),
          ...(b.ekycDate !== undefined ? { ekycDate: b.ekycDate ? String(b.ekycDate).trim() : null } : {}),
          ...(b.surakshaHoseReplacedDate !== undefined
            ? {
                surakshaHoseReplacedDate: b.surakshaHoseReplacedDate
                  ? String(b.surakshaHoseReplacedDate).trim()
                  : null,
              }
            : {}),
          ...(b.whatsappOptOut !== undefined ? { whatsappOptOut: Boolean(b.whatsappOptOut) } : {}),
          ...(b.whatsappOptOutDate !== undefined
            ? { whatsappOptOutDate: b.whatsappOptOutDate ? String(b.whatsappOptOutDate).trim() : null }
            : {}),
          appRegistrationStatus: nextStatus,
          ...(b.appRegistrationNote !== undefined ? { appRegistrationNote: String(b.appRegistrationNote) } : {}),
          ...(encryptedAppPassword ? { indianOilAppPassword: encryptedAppPassword } : {}),
          clearAppPassword: Boolean(b.clearAppPassword),
        },
        customer,
        actor,
        role
      );
      sendOk(res, updated, 'Connection updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Dedicated e-KYC status/date endpoint (NEVER stores Aadhaar number, OTP, or biometrics)
  app.patch('/api/v1/lpg/connections/:connectionId/ekyc', requireAuth, canOperate, rejectEkycSensitive, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const connectionId = String(req.params.connectionId || '').trim();
      const existing = lpgStore.getConnectionById(connectionId);
      if (!existing) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
        return;
      }
      const customer = findCrmCustomer(erpStore, existing.customerId);
      const b = req.body ?? {};
      const updated = lpgStore.updateConnectionEkyc(
        connectionId,
        b.ekycStatus as LpgEkycStatus,
        b.ekycDate === undefined ? undefined : b.ekycDate ? String(b.ekycDate).trim() : null,
        customer,
        actor,
        role
      );
      sendOk(res, updated, 'e-KYC status updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Dedicated Suraksha hose replacement date endpoint
  app.patch('/api/v1/lpg/connections/:connectionId/hose', requireAuth, canOperate, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const connectionId = String(req.params.connectionId || '').trim();
      const existing = lpgStore.getConnectionById(connectionId);
      if (!existing) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
        return;
      }
      const customer = findCrmCustomer(erpStore, existing.customerId);
      const replacedDate =
        req.body?.surakshaHoseReplacedDate === null || req.body?.surakshaHoseReplacedDate === ''
          ? null
          : String(req.body?.surakshaHoseReplacedDate || '').trim();
      const updated = lpgStore.updateConnectionHoseDate(connectionId, replacedDate, customer, actor, role);
      sendOk(res, updated, 'Suraksha hose replacement date updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Dedicated WhatsApp opt-out endpoint (synced to CRM customer lpgProfile)
  app.patch('/api/v1/lpg/connections/:connectionId/whatsapp-opt-out', requireAuth, canOperate, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const connectionId = String(req.params.connectionId || '').trim();
      const existing = lpgStore.getConnectionById(connectionId);
      if (!existing) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
        return;
      }
      if (typeof req.body?.whatsappOptOut !== 'boolean') {
        sendErr(res, 400, 'INVALID_OPTOUT', 'whatsappOptOut must be a boolean.');
        return;
      }
      const customer = findCrmCustomer(erpStore, existing.customerId);
      const updated = lpgStore.updateConnectionWhatsAppOptOut(
        connectionId,
        req.body.whatsappOptOut,
        customer,
        actor,
        role
      );
      sendOk(res, updated, 'WhatsApp opt-out preference updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Suraksha hose due list (interval strictly from Settings — NEVER invented)
  app.get('/api/v1/lpg/hose-due-list', requireAuth, canRead, ensureHydrated, (_req, res) => {
    const snap = lpgStore.getSnapshot();
    const nameMap = new Map(erpStore.customers.map((c) => [c.customerId, c.fullName || c.name || c.customerId]));
    const result = calculateSurakshaHoseDueList({
      connections: snap.connections,
      customerNamesById: nameMap,
      intervalMonths: snap.settings.surakshaHoseIntervalMonths ?? null,
      todayIso: istTodayIso(),
    });
    sendOk(res, result);
  });

  // Authorised-only (ADMIN ONLY) IndianOil App Password reveal — strictly audited & never cached
  app.post('/api/v1/lpg/connections/:connectionId/reveal-password', requireAuth, canAdmin, ensureHydrated, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { actor, role } = actorOf(req);
      const connectionId = String(req.params.connectionId || '').trim();
      const conn = lpgStore.getConnectionById(connectionId);
      if (!conn) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
        return;
      }
      const encrypted = lpgStore.getEncryptedAppPassword(connectionId);
      if (!encrypted) {
        sendErr(res, 404, 'APP_PASSWORD_NOT_SET', 'No IndianOil app password is stored for this connection.');
        return;
      }
      const password = decryptSensitiveField(encrypted);
      lpgStore.appendAudit(
        actor,
        role,
        'APP_PASSWORD_REVEALED',
        conn.connectionId,
        `Admin reveal of IndianOil app password for consumer ${conn.consumerNumber} (CRM ${conn.customerId}).`
      );
      sendOk(res, {
        connectionId: conn.connectionId,
        consumerNumber: conn.consumerNumber,
        password,
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Dual-format booking search: matches BOTH new MC-LP-000000001 and legacy LPG-YYYY-YY-NNNNNN refs
  app.get('/api/v1/lpg/bookings', requireAuth, canRead, ensureHydrated, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const all = lpgStore.getSnapshot().bookings || [];
    const matched = q
      ? all.filter((bk) =>
          [
            bk.internalErpRef || '',
            bk.bookingId || '',
            bk.officialBookingRef || '',
            bk.connectionId || '',
            bk.customerId || '',
            bk.notes || '',
          ].some((val) => String(val).toLowerCase().includes(q))
        )
      : all;
    sendOk(res, matched);
  });

  // Idempotency store so two rapid clicks on Save NEVER create two bookings or allocate two MC-LP numbers
  const bookingIdempotencyCache = new Map<
    string,
    { expiresAt: number; promise: Promise<unknown> }
  >();
  const IDEMPOTENCY_TTL_MS = 10 * 60_000;

  // Bookings (strict separation between internalErpRef and officialBookingRef)
  app.post('/api/v1/lpg/bookings', requireAuth, canOperate, rejectCredentials, async (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    const rawIdemKey = String(req.header('idempotency-key') || b.idempotencyKey || '').trim();
    const idemKey = rawIdemKey ? rawIdemKey.slice(0, 128) : '';

    if (idemKey) {
      const nowMs = Date.now();
      for (const [k, entry] of bookingIdempotencyCache.entries()) {
        if (entry.expiresAt <= nowMs) bookingIdempotencyCache.delete(k);
      }
      const existing = bookingIdempotencyCache.get(idemKey);
      if (existing) {
        try {
          const cached = await existing.promise;
          sendOk(res, cached, 'Booking already created (idempotent replay)', 200);
          return;
        } catch (err) {
          bookingIdempotencyCache.delete(idemKey);
          handleErr(res, err);
          return;
        }
      }
    }

    const workPromise = (async () => {
      const { actor, role } = actorOf(req);
      const allowedStatuses: LpgBookingStatus[] = ['Draft', 'Booked', 'Pending Verification', 'Delivered', 'Cancelled'];
      const status: LpgBookingStatus = allowedStatuses.includes(b.status) ? b.status : 'Pending Verification';
      const connectionId = String(b.connectionId || '');
      const targetConn = lpgStore.getConnectionById(connectionId);
      const effectiveDate = String(b.bookingDate || istTodayIso());

      // Validate duplicate / min-gap guard BEFORE allocating MC-LP so blocked requests NEVER waste a serial!
      if (targetConn && status !== 'Cancelled') {
        const { warnings } = lpgStore.checkBookingDuplicateWarnings(targetConn.connectionId, effectiveDate);
        if (warnings.length > 0) {
          if (!b.adminOverride) {
            const err = new Error(warnings.map((w) => w.message).join(' | ')) as Error & {
              statusCode?: number;
              code?: string;
              details?: Record<string, unknown>;
            };
            err.statusCode = 409;
            err.code = 'DUPLICATE_BOOKING_WARNING';
            err.details = { warnings, requiresAdminOverride: true };
            throw err;
          }
          if (role.toUpperCase() !== 'ADMIN') {
            const err = new Error(
              'Only an Admin can override a duplicate or minimum-gap booking warning.'
            ) as Error & { statusCode?: number; code?: string };
            err.statusCode = 403;
            err.code = 'OVERRIDE_ADMIN_ONLY';
            throw err;
          }
          if (!String(b.overrideReason || '').trim()) {
            const err = new Error(
              'An override reason is required when Admin bypasses a booking warning.'
            ) as Error & { statusCode?: number; code?: string };
            err.statusCode = 400;
            err.code = 'OVERRIDE_REASON_REQUIRED';
            throw err;
          }
        }
      }

      let universalRef: string | undefined;
      const refs = phase03Store?.docSequence;
      if (refs?.universal.isNewReferenceEnabled('LP') && targetConn) {
        universalRef = (await refs.allocateUniversal('LP', { actorUserId: req.authUser?.userId })).referenceNo;
      }
      const bookingCustomer = targetConn ? findCrmCustomer(erpStore, targetConn.customerId) : undefined;
      return lpgStore.createBooking(
        {
          connectionId,
          customerId: String(b.customerId || ''),
          cylinderType: b.cylinderType || '14.2 kg Domestic',
          bookingDate: effectiveDate,
          status,
          officialBookingRef: String(b.officialBookingRef || ''),
          cylinderAmount: Number(b.cylinderAmount) || 0,
          serviceFee: Number(b.serviceFee) || 0,
          paymentMode: b.paymentMode || 'Due',
          notes: String(b.notes || ''),
          adminOverride: Boolean(b.adminOverride),
          overrideReason: String(b.overrideReason || ''),
        },
        actor,
        role,
        universalRef,
        bookingCustomer
      );
    })();

    if (idemKey) {
      bookingIdempotencyCache.set(idemKey, {
        expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
        promise: workPromise,
      });
    }

    try {
      const booking = await workPromise;
      sendOk(res, booking, 'Booking created', 201);
    } catch (err) {
      if (idemKey) bookingIdempotencyCache.delete(idemKey);
      handleErr(res, err);
    }
  });

  // Booking Reference verification (never overwrites internalErpRef)
  app.patch('/api/v1/lpg/bookings/:bookingId/reference', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const allowed: LpgRefVerificationStatus[] = ['Verified', 'Pending Verification', 'Mismatch', 'Not Issued'];
      const status: LpgRefVerificationStatus = allowed.includes(b.refVerificationStatus)
        ? b.refVerificationStatus
        : 'Pending Verification';
      const updated = lpgStore.updateBookingRef(
        String(req.params.bookingId),
        String(b.officialBookingRef || ''),
        status,
        String(b.note || ''),
        actor,
        role
      );
      sendOk(res, updated, 'Booking reference updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Booking status transitions
  app.patch('/api/v1/lpg/bookings/:bookingId/status', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const allowed: LpgBookingStatus[] = ['Draft', 'Booked', 'Pending Verification', 'Delivered', 'Cancelled'];
      if (!allowed.includes(b.status)) {
        sendErr(res, 400, 'INVALID_STATUS', 'Invalid booking status.');
        return;
      }
      const existingBooking = lpgStore.getBookingById(String(req.params.bookingId));
      const bookingCustomer = existingBooking
        ? findCrmCustomer(erpStore, existingBooking.customerId)
        : undefined;
      const updated = lpgStore.updateBookingStatus(
        String(req.params.bookingId),
        b.status,
        b.deliveryDate === undefined ? undefined : b.deliveryDate ? String(b.deliveryDate) : null,
        actor,
        role,
        bookingCustomer
      );
      sendOk(res, updated, 'Booking status updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Reminder Rule Engine (Admin/Manager only; versioned history)
  app.post('/api/v1/lpg/reminder-rules', requireAuth, canManage, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const rule = lpgStore.saveReminderRule(
        {
          basis: (b.basis === 'Booking Date' ? 'Booking Date' : 'Delivery Date') as LpgReminderBasis,
          intervalDays: Number(b.intervalDays),
          advanceDays: Number(b.advanceDays),
          scope: (b.scope as LpgReminderScope) || 'All Domestic',
          effectiveDate: String(b.effectiveDate || new Date().toISOString().slice(0, 10)),
          reason: String(b.reason || ''),
        },
        actor,
        role
      );
      sendOk(res, rule, 'Reminder rule saved', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Recalculate preview (read-only)
  app.get('/api/v1/lpg/reminders', requireAuth, canRead, (req, res) => {
    const snap = lpgStore.getSnapshot();
    const customers = erpStore.customers;
    const nameMap = new Map(customers.map((c) => [c.customerId, c.fullName || c.name || c.customerId]));
    const activeRule = lpgStore.getActiveReminderRule();
    const overrideBasis =
      req.query.basis === 'Booking Date' || req.query.basis === 'Delivery Date'
        ? req.query.basis
        : activeRule.basis;
    const overrideInterval =
      Number(req.query.intervalDays) > 0 ? Number(req.query.intervalDays) : activeRule.intervalDays;
    const overrideAdvance =
      req.query.advanceDays !== undefined && Number(req.query.advanceDays) >= 0
        ? Number(req.query.advanceDays)
        : activeRule.advanceDays;
    const list = calculateLpgReminders({
      connections: snap.connections,
      bookings: snap.bookings,
      customerNamesById: nameMap,
      rule: { ...activeRule, basis: overrideBasis, intervalDays: overrideInterval, advanceDays: overrideAdvance },
      todayIso: istTodayIso(),
    });
    sendOk(res, list);
  });

  // Follow-ups
  app.post('/api/v1/lpg/followups', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const conn = lpgStore.getConnectionById(String(b.connectionId || ''));
      if (!conn) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'Connection not found.');
        return;
      }
      const customer = findCrmCustomer(erpStore, conn.customerId);
      const rec = lpgStore.createFollowUp(
        {
          connectionId: conn.connectionId,
          customerId: conn.customerId,
          customerName: customer?.fullName || customer?.name || conn.customerId,
          channel: (b.channel as LpgFollowUpRecord['channel']) || 'Phone Call',
          scheduledDate: String(b.scheduledDate || new Date().toISOString().slice(0, 10)),
          outcome: (b.outcome as LpgFollowUpRecord['outcome']) || 'Open',
          note: String(b.note || '').trim(),
        },
        actor,
        role
      );
      sendOk(res, rec, 'Follow-up saved', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Deliveries
  app.post('/api/v1/lpg/deliveries', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const conn = lpgStore.getConnectionById(String(b.connectionId || ''));
      if (!conn) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'Connection not found.');
        return;
      }
      const bookingId = String(b.bookingId || '').trim();
      if (bookingId && !lpgStore.getBookingById(bookingId)) {
        sendErr(res, 404, 'BOOKING_NOT_FOUND', 'Referenced LPG booking not found.');
        return;
      }
      const customer = findCrmCustomer(erpStore, conn.customerId);
      const rec = lpgStore.createOrUpdateDelivery(
        {
          deliveryId: b.deliveryId ? String(b.deliveryId) : undefined,
          bookingId,
          connectionId: conn.connectionId,
          customerId: conn.customerId,
          customerName: customer?.fullName || customer?.name || conn.customerId,
          consumerNumber: conn.consumerNumber,
          deliveryDate: String(b.deliveryDate || istTodayIso()),
          cylinderSerialOut: String(b.cylinderSerialOut || '').trim(),
          cylinderSerialIn: String(b.cylinderSerialIn || '').trim(),
          cylinderVariant:
            b.cylinderVariant === '14.2 kg Domestic' ||
            b.cylinderVariant === '5 kg Domestic' ||
            b.cylinderVariant === '19 kg Commercial'
              ? (b.cylinderVariant as LpgCylinderVariant)
              : undefined,
          emptyReturned: b.emptyReturned === undefined ? undefined : Boolean(b.emptyReturned),
          deliveryStaff: String(b.deliveryStaff || '').trim(),
          status: (b.status as LpgDeliveryRecord['status']) || 'Scheduled',
          receiverNote: String(b.receiverNote || '').trim(),
        },
        actor,
        role
      );
      sendOk(res, rec, 'Delivery saved', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Filled / Empty Cylinder Register & Holder Ledger
  app.get('/api/v1/lpg/cylinders', requireAuth, canRead, ensureHydrated, (_req, res) => {
    sendOk(res, lpgStore.getCylinderRegister());
  });

  app.post('/api/v1/lpg/cylinders/adjust', requireAuth, canOperate, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const result = lpgStore.adjustCylinderStock(
        {
          variant: String(b.variant || '14.2 kg Domestic') as LpgCylinderVariant,
          filledDelta: Number(b.filledDelta ?? 0),
          emptyDelta: Number(b.emptyDelta ?? 0),
          holderType: String(b.holderType || 'Godown') as LpgCylinderHolderType,
          holderName: String(b.holderName || '').trim(),
          holderId: b.holderId ? String(b.holderId).trim() : null,
          date: b.date ? String(b.date).trim() : undefined,
          reason: String(b.reason || ''),
          serialOut: b.serialOut ? String(b.serialOut).trim() : '',
          serialIn: b.serialIn ? String(b.serialIn).trim() : '',
        },
        actor,
        role
      );
      sendOk(res, result, 'Cylinder stock adjusted', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.patch('/api/v1/lpg/cylinders/movements/:movementId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_RECORD',
      'Cylinder register movements are immutable and cannot be edited. Record a manual adjustment with reason instead.'
    );
  });

  app.put('/api/v1/lpg/cylinders/movements/:movementId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_RECORD',
      'Cylinder register movements are immutable and cannot be replaced. Record a manual adjustment with reason instead.'
    );
  });

  app.delete('/api/v1/lpg/cylinders/movements/:movementId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_RECORD',
      'Cylinder register movements are immutable and cannot be deleted. Record a manual adjustment with reason instead.'
    );
  });

  // Services & Products
  app.get('/api/v1/lpg/services', requireAuth, canRead, ensureHydrated, (_req, res) => {
    sendOk(res, lpgStore.getSnapshot().services);
  });

  app.post('/api/v1/lpg/services', requireAuth, canManage, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      if (!String(b.name || '').trim()) {
        sendErr(res, 400, 'NAME_REQUIRED', 'Service name is required.');
        return;
      }
      const rec = lpgStore.createService(
        {
          name: String(b.name),
          category: String(b.category || 'General'),
          unitPrice: Number(b.unitPrice) || 0,
          priceDisclaimer: b.priceDisclaimer ? String(b.priceDisclaimer) : undefined,
          distributorId: b.distributorId ? String(b.distributorId) : '',
        },
        actor,
        role
      );
      sendOk(res, rec, 'Service created', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.patch('/api/v1/lpg/services/:serviceId', requireAuth, canManage, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const updated = lpgStore.updateService(
        String(req.params.serviceId),
        {
          ...(b.name !== undefined ? { name: String(b.name) } : {}),
          ...(b.category !== undefined ? { category: String(b.category) } : {}),
          ...(b.unitPrice !== undefined ? { unitPrice: Number(b.unitPrice) || 0 } : {}),
          ...(b.priceDisclaimer !== undefined ? { priceDisclaimer: String(b.priceDisclaimer) } : {}),
          ...(b.distributorId !== undefined ? { distributorId: String(b.distributorId) } : {}),
          ...(typeof b.active === 'boolean' ? { active: b.active } : {}),
        },
        actor,
        role
      );
      sendOk(res, updated, 'Service updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/v1/lpg/services/:serviceId', requireAuth, canAdmin, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const reason = String(req.body?.reason || req.query?.reason || '').trim();
      const result = lpgStore.archiveService(String(req.params.serviceId), reason, actor, role);
      sendOk(
        res,
        result,
        result.hasHistory
          ? 'Service has history and was archived (preserved).'
          : 'Service archived (history preserved).'
      );
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/v1/lpg/products', requireAuth, canRead, ensureHydrated, (_req, res) => {
    sendOk(res, lpgStore.getSnapshot().products);
  });

  app.post('/api/v1/lpg/products', requireAuth, canManage, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      if (!String(b.name || '').trim()) {
        sendErr(res, 400, 'NAME_REQUIRED', 'Product name is required.');
        return;
      }
      const rec = lpgStore.createProduct(
        {
          name: String(b.name),
          category: String(b.category || 'Accessory'),
          unitPrice: Number(b.unitPrice) || 0,
          stockQty: Number(b.stockQty) || 0,
          reorderLevel: Number(b.reorderLevel) || 0,
          sku: b.sku ? String(b.sku) : undefined,
          distributorId: b.distributorId ? String(b.distributorId) : '',
        },
        actor,
        role
      );
      sendOk(res, rec, 'Product created', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.patch('/api/v1/lpg/products/:productId', requireAuth, canManage, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const updated = lpgStore.updateProduct(
        String(req.params.productId),
        {
          ...(b.name !== undefined ? { name: String(b.name) } : {}),
          ...(b.category !== undefined ? { category: String(b.category) } : {}),
          ...(b.unitPrice !== undefined ? { unitPrice: Number(b.unitPrice) || 0 } : {}),
          ...(b.reorderLevel !== undefined ? { reorderLevel: Number(b.reorderLevel) || 0 } : {}),
          ...(b.sku !== undefined ? { sku: String(b.sku) } : {}),
          ...(b.distributorId !== undefined ? { distributorId: String(b.distributorId) } : {}),
          ...(typeof b.active === 'boolean' ? { active: b.active } : {}),
        },
        actor,
        role
      );
      sendOk(res, updated, 'Product updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/v1/lpg/products/:productId', requireAuth, canAdmin, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const reason = String(req.body?.reason || req.query?.reason || '').trim();
      const result = lpgStore.archiveProduct(String(req.params.productId), reason, actor, role);
      sendOk(
        res,
        result,
        result.hasHistory
          ? 'Product has history and was archived (preserved).'
          : 'Product archived (history preserved).'
      );
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/v1/lpg/products/:productId/stock', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const updated = lpgStore.adjustProductStock(
        String(req.params.productId),
        Number(b.delta) || 0,
        String(b.reason || ''),
        actor,
        role
      );
      sendOk(res, updated, 'Stock updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Immutable Product Replacements (append-only; NO PUT/DELETE routes!)
  app.post('/api/v1/lpg/replacements', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const conn = lpgStore.getConnectionById(String(b.connectionId || ''));
      if (!conn) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'Connection not found.');
        return;
      }
      const customer = findCrmCustomer(erpStore, conn.customerId);
      const stockDelta =
        b.stockDelta !== undefined && b.stockDelta !== null && b.stockDelta !== ''
          ? Number(b.stockDelta)
          : null;
      const rec = lpgStore.recordImmutableReplacement(
        {
          connectionId: conn.connectionId,
          customerId: conn.customerId,
          customerName: customer?.fullName || customer?.name || conn.customerId,
          productId: b.productId ? String(b.productId) : null,
          itemName: String(b.itemName || '').trim(),
          oldSerial: String(b.oldSerial || ''),
          newSerial: String(b.newSerial || ''),
          reason: String(b.reason || ''),
          chargeAmount: Number(b.chargeAmount) || 0,
          stockDelta,
          distributorId: b.distributorId ? String(b.distributorId) : null,
        },
        actor,
        role
      );
      sendOk(res, rec, 'Replacement locked', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/v1/lpg/product-history/:historyId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_RECORD',
      'Product replacement and stock history records are immutable and cannot be deleted.'
    );
  });

  // Collections / Dues (Service, Product, Replacement, Booking sales)
  app.get('/api/v1/lpg/collections', requireAuth, canRead, ensureHydrated, (_req, res) => {
    sendOk(res, lpgStore.getSnapshot().collections);
  });

  app.post('/api/v1/lpg/collections', requireAuth, canOperate, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const customer = findCrmCustomer(erpStore, String(b.customerId || ''));
      if (!customer) {
        sendErr(res, 404, 'CRM_CUSTOMER_NOT_FOUND', 'Valid CRM customer required.');
        return;
      }
      const allowedKinds = ['Service', 'Product', 'Replacement', 'Booking'] as const;
      const itemKind = allowedKinds.includes(b.itemKind) ? b.itemKind : undefined;
      const rec = lpgStore.createCollection(
        {
          customerId: customer.customerId,
          bookingId: b.bookingId ? String(b.bookingId).trim() : null,
          category: (b.category as LpgPaymentCategory) || 'Product Sale',
          amountDue: Number(b.amountDue) || 0,
          itemKind,
          itemId: b.itemId ? String(b.itemId).trim() : null,
          itemName: b.itemName ? String(b.itemName).trim() : undefined,
          distributorId: b.distributorId ? String(b.distributorId).trim() : null,
          date: b.date ? String(b.date) : undefined,
        },
        actor,
        role
      );
      sendOk(res, rec, 'Due recorded', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Payments & Expenses
  app.get('/api/v1/lpg/payments/summary', requireAuth, canRead, ensureHydrated, (req, res) => {
    const dateFilter = req.query.date ? String(req.query.date).trim() : undefined;
    const snap = lpgStore.getSnapshot();
    sendOk(res, computeLpgPaymentSummary(snap.paymentTransactions, dateFilter || undefined));
  });

  app.post('/api/v1/lpg/payments', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const customer = findCrmCustomer(erpStore, String(b.customerId || ''));
      if (!customer) {
        sendErr(res, 404, 'CRM_CUSTOMER_NOT_FOUND', 'Valid CRM customer required.');
        return;
      }
      const bookingId = b.bookingId ? String(b.bookingId).trim() : null;
      if (bookingId && !lpgStore.getBookingById(bookingId)) {
        sendErr(res, 404, 'BOOKING_NOT_FOUND', 'Referenced LPG booking not found.');
        return;
      }
      const rawMode = String(b.mode || 'Cash') as LpgPaymentMode;
      const mode: LpgPaymentMode = LPG_PAYMENT_MODES.includes(rawMode) ? rawMode : 'Cash';
      const allowedKinds = ['Service', 'Product', 'Replacement', 'Booking'] as const;
      const itemKind = allowedKinds.includes(b.itemKind) ? b.itemKind : undefined;
      const rec = lpgStore.recordPayment(
        {
          customerId: customer.customerId,
          customerName: customer.fullName || customer.name || customer.customerId,
          bookingId,
          collectionId: b.collectionId ? String(b.collectionId).trim() : null,
          itemKind,
          itemId: b.itemId ? String(b.itemId).trim() : null,
          itemName: b.itemName ? String(b.itemName).trim() : undefined,
          distributorId: b.distributorId ? String(b.distributorId).trim() : null,
          category: (b.category as LpgPaymentCategory) || 'Cylinder Value',
          amount: Number(b.amount) || 0,
          mode,
          remarks: String(b.remarks || ''),
          date: b.date ? String(b.date) : undefined,
        },
        actor,
        role
      );
      sendOk(res, rec, 'Payment recorded', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Admin-only payment reversal (never deletes or edits original payment)
  app.post('/api/v1/lpg/payments/:paymentId/reverse', requireAuth, canAdmin, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const paymentId = String(req.params.paymentId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      const rev = lpgStore.reversePayment(paymentId, reason, actor, role);
      sendOk(res, rev, 'Payment reversed', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.patch('/api/v1/lpg/payments/:paymentId', requireAuth, canRead, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_PAYMENT',
      'Payment entries cannot be edited. Use Admin reversal instead.'
    );
  });

  app.put('/api/v1/lpg/payments/:paymentId', requireAuth, canRead, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_PAYMENT',
      'Payment entries cannot be edited. Use Admin reversal instead.'
    );
  });

  app.delete('/api/v1/lpg/payments/:paymentId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_PAYMENT',
      'Payment entries cannot be deleted. Use Admin reversal instead.'
    );
  });

  app.post('/api/v1/lpg/expenses', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const rec = lpgStore.recordExpense(
        {
          date: b.date ? String(b.date) : undefined,
          category: String(b.category || 'General'),
          description: String(b.description || ''),
          amount: Number(b.amount) || 0,
          mode: (b.mode as LpgPaymentMode) || 'Cash',
        },
        actor,
        role
      );
      sendOk(res, rec, 'Expense recorded', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Daily Cash Register
  app.put('/api/v1/lpg/cash-register', requireAuth, canManage, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const date = String(b.date || istTodayIso());
      const updated = lpgStore.updateCashRegister(
        {
          date,
          openingBalance: Number(b.openingBalance) || 0,
          otherReceipts: Number(b.otherReceipts) || 0,
          expenses: Number(b.expenses) || 0,
          refunds: Number(b.refunds) || 0,
          bankDeposits: Number(b.bankDeposits) || 0,
          notes: String(b.notes || ''),
        },
        actor,
        role
      );
      sendOk(res, updated, 'Cash register updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/v1/lpg/cash-closings/preview', requireAuth, canRead, (req, res) => {
    try {
      const date = String(req.query.date || istTodayIso()).trim();
      sendOk(res, lpgStore.getDayClosingPreview(date));
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/v1/lpg/cash-closings', requireAuth, canRead, (_req, res) => {
    try {
      sendOk(res, lpgStore.getSnapshot().cashClosings);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/v1/lpg/cash-closings', requireAuth, canManage, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const date = String(b.date || istTodayIso()).trim();
      const counted =
        b.actualCountedCash === undefined || b.actualCountedCash === null || b.actualCountedCash === ''
          ? NaN
          : Number(b.actualCountedCash);
      const closing = lpgStore.closeCashRegister(
        date,
        counted,
        String(b.notes || ''),
        actor,
        role,
        String(b.mismatchNote || '')
      );
      sendOk(res, closing, 'Day closed', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Admin-only reopen closed cash day (preserves original closing snapshot as immutable history)
  app.post('/api/v1/lpg/cash-closings/:closingId/reopen', requireAuth, canAdmin, rejectCredentials, ensureHydrated, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const closingId = String(req.params.closingId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      const reopened = lpgStore.reopenClosedDay(closingId, reason, actor, role);
      sendOk(res, reopened, 'Closed day reopened');
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.patch('/api/v1/lpg/cash-closings/:closingId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_CLOSING',
      'Cash closing records cannot be edited. Only Admin can reopen a closed day with a reason, and corrections are made by reversal.'
    );
  });

  app.put('/api/v1/lpg/cash-closings/:closingId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_CLOSING',
      'Cash closing records cannot be replaced. Only Admin can reopen a closed day with a reason, and corrections are made by reversal.'
    );
  });

  app.delete('/api/v1/lpg/cash-closings/:closingId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_CLOSING',
      'Cash closing records cannot be deleted. Only Admin can reopen a closed day with a reason.'
    );
  });

  // Consent-gated notifications (never fakes SMS/WhatsApp delivery)
  app.post('/api/v1/lpg/notifications/send', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const customer = findCrmCustomer(erpStore, String(b.customerId || ''));
      if (!customer) {
        sendErr(res, 404, 'CRM_CUSTOMER_NOT_FOUND', 'Valid CRM customer required.');
        return;
      }
      const channel: 'SMS' | 'WhatsApp' = b.channel === 'WhatsApp' ? 'WhatsApp' : 'SMS';
      const primaryConn = lpgStore.getPrimaryConnectionByCustomerId(customer.customerId);
      const isWhatsappOptedOut =
        channel === 'WhatsApp' &&
        Boolean(customer.lpgProfile?.whatsappOptOut || primaryConn?.whatsappOptOut);
      if (isWhatsappOptedOut) {
        const reason = 'Customer has opted out of WhatsApp reminders in CRM/LPG profile.';
        const rec = lpgStore.logNotification(
          {
            customerId: customer.customerId,
            customerName: customer.fullName || customer.name || customer.customerId,
            mobile: customer.mobile || '',
            channel,
            template: String(b.template || 'LPG Refill Reminder'),
            consentStatus: 'Missing',
            status: 'Blocked (No Consent)',
            reason,
          },
          actor,
          role
        );
        sendErr(res, 403, 'WHATSAPP_OPTED_OUT', reason, rec as unknown as Record<string, unknown>);
        return;
      }

      const consentKey = channel === 'SMS' ? 'SMS_CONSENT' : 'WHATSAPP_CONSENT';
      const consentGranted = Boolean(customer.consents?.find((x) => x.category === consentKey)?.granted);

      const providerConfigured =
        channel === 'SMS'
          ? Boolean(process.env.FAST2SMS_API_KEY || process.env.SMS_API_KEY)
          : Boolean(process.env.WHATSAPP_API_KEY && process.env.WHATSAPP_API_KEY !== 'MY_WHATSAPP_API_KEY');

      let status: 'Blocked (No Consent)' | 'Provider Not Configured' | 'Queued';
      let reason: string;
      if (!consentGranted) {
        status = 'Blocked (No Consent)';
        reason = `Customer ${channel} consent is not granted in Existing Customer CRM.`;
      } else if (!providerConfigured) {
        status = 'Provider Not Configured';
        reason = `${channel} gateway credentials are not configured on this server. No message was sent.`;
      } else {
        status = 'Queued';
        reason = 'Ready for provider dispatch.';
      }

      const rec = lpgStore.logNotification(
        {
          customerId: customer.customerId,
          customerName: customer.fullName || customer.name || customer.customerId,
          mobile: customer.mobile || '',
          channel,
          template: String(b.template || 'LPG Refill Reminder'),
          consentStatus: consentGranted ? 'Granted' : 'Missing',
          status,
          reason,
        },
        actor,
        role
      );
      if (!consentGranted) {
        sendErr(res, 403, 'CONSENT_REQUIRED', reason, rec as unknown as Record<string, unknown>);
        return;
      }
      sendOk(res, rec, reason);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Complaints
  app.get('/api/v1/lpg/complaints', requireAuth, canRead, ensureHydrated, (_req, res) => {
    sendOk(res, lpgStore.getSnapshot().complaints);
  });

  app.post('/api/v1/lpg/complaints', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const conn = lpgStore.getConnectionById(String(b.connectionId || ''));
      if (!conn) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'Connection not found.');
        return;
      }
      const customer = findCrmCustomer(erpStore, conn.customerId);
      const rec = lpgStore.createComplaint(
        {
          connectionId: conn.connectionId,
          customerId: conn.customerId,
          customerName: customer?.fullName || customer?.name || conn.customerId,
          distributorId: b.distributorId ? String(b.distributorId) : conn.distributorId || null,
          type: (b.type as LpgComplaintRecord['type']) || 'Ref Verification',
          priority: b.priority === 'High' || b.priority === 'Low' ? b.priority : 'Medium',
          summary: String(b.summary || '').trim(),
        },
        actor,
        role
      );
      sendOk(res, rec, 'Complaint created', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.patch('/api/v1/lpg/complaints/:complaintId', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const rec = lpgStore.updateComplaintStatus(
        String(req.params.complaintId),
        (b.status as LpgComplaintRecord['status']) || 'Resolved',
        String(b.resolutionNote || ''),
        actor,
        role,
        {
          ...(b.escalationNote !== undefined ? { escalationNote: String(b.escalationNote) } : {}),
          ...(b.priority === 'Low' || b.priority === 'Medium' || b.priority === 'High'
            ? { priority: b.priority }
            : {}),
          ...(b.summary !== undefined ? { summary: String(b.summary) } : {}),
        }
      );
      sendOk(res, rec, 'Complaint updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/v1/lpg/complaints/:complaintId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_RECORD',
      'Complaint records cannot be deleted; update status to Closed or Resolved to preserve audit history.'
    );
  });

  // Settings (Admin/Manager)
  app.patch('/api/v1/lpg/settings', requireAuth, canManage, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const updated = lpgStore.updateSettings(
        {
          ...(typeof b.moduleEnabled === 'boolean' ? { moduleEnabled: b.moduleEnabled } : {}),
          ...(typeof b.requireRefVerificationBeforeDelivery === 'boolean'
            ? { requireRefVerificationBeforeDelivery: b.requireRefVerificationBeforeDelivery }
            : {}),
          ...(typeof b.officialChargeDisclaimer === 'string'
            ? { officialChargeDisclaimer: b.officialChargeDisclaimer.trim() }
            : {}),
          ...(b.minBookingGapDays !== undefined
            ? { minBookingGapDays: b.minBookingGapDays === null || b.minBookingGapDays === '' ? null : Number(b.minBookingGapDays) }
            : {}),
          ...(b.surakshaHoseIntervalMonths !== undefined
            ? {
                surakshaHoseIntervalMonths:
                  b.surakshaHoseIntervalMonths === null || b.surakshaHoseIntervalMonths === ''
                    ? null
                    : Number(b.surakshaHoseIntervalMonths),
              }
            : {}),
        },
        actor,
        role
      );
      sendOk(res, updated, 'Settings updated');
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Audit logs (Admin/Manager/Auditor only; immutable)
  app.get('/api/v1/lpg/audit-logs', requireAuth, canReadAudit, (_req, res) => {
    sendOk(res, lpgStore.getSnapshot().auditLogs);
  });

  app.delete('/api/v1/lpg/audit-logs/:auditId', requireAuth, canAdmin, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_AUDIT_LOG',
      'LPG audit logs are immutable and cannot be deleted.'
    );
  });

  // Permission-aware AI Assistant (Sub-Tab 16 — honest unavailable state when GEMINI_API_KEY is absent)
  app.post('/api/v1/lpg/ai-assistant', requireAuth, canRead, rejectCredentials, async (req: AuthedRequest, res) => {
    const { actor, role } = actorOf(req);
    const query = String(req.body?.query || '').trim();
    if (!query) {
      sendErr(res, 400, 'QUERY_REQUIRED', 'Enter a question for the LPG assistant.');
      return;
    }

    if (role === 'STAFF' && /cash|revenue|profit|margin|expense|audit|closing|salary/i.test(query)) {
      const msg =
        'Access restricted for STAFF role. Financial margin, cash closing, and audit questions require ADMIN, MANAGER, or AUDITOR access.';
      lpgStore.appendAiAudit({
        actor,
        role,
        promptSummary: query.slice(0, 120),
        responseMode: 'RBAC_DENIED',
        citations: ['RBAC-POLICY'],
      });
      sendErr(res, 403, 'AI_RBAC_DENIED', msg, { citations: ['RBAC-POLICY'] });
      return;
    }

    const snap = lpgStore.getSnapshot();
    const pendingRefs = snap.bookings.filter((b) => b.refVerificationStatus === 'Pending Verification');
    const citations: string[] = [];
    let summary = '';

    if (/pending|ref|verify/i.test(query)) {
      citations.push(...pendingRefs.slice(0, 5).map((b) => b.internalErpRef));
      summary = `${pendingRefs.length} booking(s) currently have Official IndianOil Booking Reference marked Pending Verification.`;
    } else if (/connection|duplicate|multiple/i.test(query)) {
      citations.push(...snap.connections.slice(0, 5).map((c) => c.connectionId));
      const uniqueCusts = new Set(snap.connections.map((c) => c.customerId)).size;
      summary = `${snap.connections.length} LPG connection(s) are linked to ${uniqueCusts} existing CRM customer record(s).`;
    } else {
      citations.push('LPG-LIVE-STORE');
      summary = `Current persisted LPG state has ${snap.connections.length} connection(s), ${snap.bookings.length} booking(s), and ${pendingRefs.length} pending reference verification(s).`;
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    const geminiConfigured = Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY');

    if (!geminiConfigured) {
      lpgStore.appendAiAudit({
        actor,
        role,
        promptSummary: query.slice(0, 120),
        responseMode: 'UNCONFIGURED_LOCAL_SUMMARY',
        citations,
      });
      sendOk(res, {
        mode: 'UNCONFIGURED_LOCAL_SUMMARY',
        providerConfigured: false,
        answer: `${summary} (Note: Live AI provider GEMINI_API_KEY is not configured on this server; showing verified deterministic lookup only.)`,
        citations,
      });
      return;
    }

    try {
      const { GoogleGenAI } = await import('@google/genai');
      const ai = new GoogleGenAI({ apiKey: geminiKey });
      const result = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `You are a concise, read-only assistant for an IndianOil LPG counter module. Answer ONLY using this verified context and never invent prices or claim IndianOil live sync.\nContext: ${summary}\nUser role: ${role}\nCitations: ${citations.join(', ')}\nQuestion: ${query}`,
      });
      lpgStore.appendAiAudit({
        actor,
        role,
        promptSummary: query.slice(0, 120),
        responseMode: 'LIVE_GEMINI',
        citations,
      });
      sendOk(res, {
        mode: 'LIVE_GEMINI',
        providerConfigured: true,
        answer: result.text || summary,
        citations,
      });
    } catch {
      lpgStore.appendAiAudit({
        actor,
        role,
        promptSummary: query.slice(0, 120),
        responseMode: 'UNCONFIGURED_LOCAL_SUMMARY',
        citations,
      });
      sendOk(res, {
        mode: 'UNCONFIGURED_LOCAL_SUMMARY',
        providerConfigured: false,
        answer: `${summary} (Live AI request failed; showing deterministic verified lookup.)`,
        citations,
      });
    }
  });
}
