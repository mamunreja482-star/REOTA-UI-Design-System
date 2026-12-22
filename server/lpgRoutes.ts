import { deriveCustomerReferenceNo } from '../shared/referenceRegistry.js';
import { Express, Request, RequestHandler, Response } from 'express';
import {
  LpgBookingStatus,
  LpgCategory,
  LpgComplaintRecord,
  LpgConnectionType,
  LpgDeliveryRecord,
  LpgFollowUpRecord,
  LpgPaymentCategory,
  LpgPaymentMode,
  LpgRefVerificationStatus,
  LpgReminderBasis,
  LpgReminderScope,
  assertNoIndianOilCredentials,
  calculateLpgReminders,
} from '../shared/lpgTypes.js';
import { ErpStore } from './erpStore.js';
import { ErpCustomer } from './erpTypes.js';
import { LpgStore } from './lpgStore.js';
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
  const e = err as { statusCode?: number; code?: string; message?: string };
  const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
  sendErr(
    res,
    status,
    e.code || 'LPG_ERROR',
    status === 500 ? 'Internal LPG service error.' : e.message || 'Request failed.'
  );
}

function getIdempotencyKey(req: Request): string {
  const raw =
    (req.body && typeof req.body.idempotencyKey === 'string' && req.body.idempotencyKey) ||
    (typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key']) ||
    (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key']) ||
    '';
  return String(raw || '').trim();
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

function buildCustomerSnapshot(c: ErpCustomer) {
  return {
    customerId: c.customerId,
    erpRefNo: deriveCustomerReferenceNo(c.customerId, c.referenceNo),
    fullName: c.fullName || c.name || '',
    fatherOrHusbandName: c.fatherOrHusbandName || '',
    mobile: c.mobile || '',
    altMobile: '',
    village: c.village || '',
    address: c.presentAddress || c.permanentAddress || '',
    district: c.district || '',
    pinCode: c.pinCode || '',
    status: c.status,
    smsConsent: Boolean(c.consents?.find((x) => x.category === 'SMS_CONSENT')?.granted),
    whatsappConsent: Boolean(c.consents?.find((x) => x.category === 'WHATSAPP_CONSENT')?.granted),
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
  requireAuth: RequestHandler
): void {
  const canRead = requireRoles(['ADMIN', 'MANAGER', 'STAFF', 'AUDITOR']);
  const canOperate = requireRoles(['ADMIN', 'MANAGER', 'STAFF']);
  const canManage = requireRoles(['ADMIN', 'MANAGER']);
  const canReadAudit = requireRoles(['ADMIN', 'MANAGER', 'AUDITOR']);

  // Credential ban middleware across ALL LPG mutating endpoints
  const rejectCredentials: RequestHandler = (req, res, next) => {
    try {
      assertNoIndianOilCredentials(req.body);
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
    const reminders = calculateLpgReminders({
      connections: snap.connections,
      bookings: snap.bookings,
      customerNamesById: nameMap,
      rule: activeRule,
    });
    const today = new Date().toISOString().slice(0, 10);
    const cashRegister = lpgStore.getOrBuildCashRegister(today);

    sendOk(res, {
      role,
      distributors: snap.distributors,
      connections: snap.connections,
      bookings: snap.bookings,
      bookingEvents: snap.bookingEvents.slice(0, 200),
      reminderRules: snap.reminderRules,
      reminders,
      followUps: snap.followUps,
      deliveries: snap.deliveries,
      services: snap.services,
      products: snap.products,
      productHistory: snap.productHistory,
      collections: snap.collections,
      paymentTransactions: snap.paymentTransactions,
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

  // Read-only search against EXISTING Customer CRM Master (NO second registration!)
  app.get('/api/v1/lpg/consumers', requireAuth, canRead, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const all = erpStore.customers;
    const matched = q
      ? all.filter((c) =>
          [
            c.customerId,
            c.referenceNo || '',
            c.fullName || c.name || '',
            c.mobile || '',
            c.village || '',
            c.presentAddress || '',
          ].some((val) => val.toLowerCase().includes(q))
        )
      : all;
    sendOk(res, matched.slice(0, 50).map(buildCustomerSnapshot));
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
      const { name, code, contactPerson, phone, areaCovered, serviceWindow, notes } = req.body ?? {};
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

  // LPG Connections (multiple per CRM customer allowed; unique on consumerNumber & optional lpgId)
  app.post('/api/v1/lpg/connections', requireAuth, canOperate, rejectCredentials, (req: AuthedRequest, res) => {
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
      const record = lpgStore.createConnection(
        {
          customerId: customer.customerId,
          consumerNumber: String(b.consumerNumber || ''),
          lpgId: String(b.lpgId || ''),
          connectionType: (b.connectionType as LpgConnectionType) || 'Domestic 14.2 kg',
          category: (b.category as LpgCategory) || 'General',
          distributorId: String(b.distributorId || ''),
          svNumber: String(b.svNumber || '').trim(),
          connectionDate: String(b.connectionDate || new Date().toISOString().slice(0, 10)),
          kycStatus: b.kycStatus === 'Verified' || b.kycStatus === 'Incomplete' ? b.kycStatus : 'Pending',
          appRegistrationStatus:
            b.appRegistrationStatus === 'Registered' || b.appRegistrationStatus === 'Assisted Setup Pending'
              ? b.appRegistrationStatus
              : 'Not Using App',
          appRegistrationNote: String(b.appRegistrationNote || '').trim(),
        },
        actor,
        role
      );
      sendOk(res, record, 'Connection created', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Bookings (strict separation between internalErpRef and officialBookingRef)
  app.post('/api/v1/lpg/bookings', requireAuth, canOperate, rejectCredentials, async (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const allowedStatuses: LpgBookingStatus[] = ['Draft', 'Booked', 'Pending Verification', 'Delivered', 'Cancelled'];
      const status: LpgBookingStatus = allowedStatuses.includes(b.status) ? b.status : 'Pending Verification';
      const connectionId = String(b.connectionId || '');
      if (!lpgStore.getConnectionById(connectionId)) {
        sendErr(res, 404, 'CONNECTION_NOT_FOUND', 'LPG connection not found.');
        return;
      }
      const idemKey = getIdempotencyKey(req);
      let internalErpRef: string | undefined;
      const universal = erpStore.phase03Store?.docSequence?.universal;
      if (universal?.isNewReferenceEnabled('LP')) {
        const allocated = await universal.allocate('LP', {
          idempotencyKey: idemKey ? `lpg-booking:${idemKey}` : undefined,
          actorUserId: req.authUser?.userId || actor,
        });
        if (allocated.idempotentReplay) {
          const existing = lpgStore
            .getSnapshot()
            .bookings.find((bk) => bk.internalErpRef === allocated.referenceNo);
          if (existing) {
            sendOk(res, existing, 'Booking already created (idempotent replay)', 200);
            return;
          }
        }
        internalErpRef = allocated.referenceNo;
      }
      const booking = lpgStore.createBooking(
        {
          connectionId,
          customerId: String(b.customerId || ''),
          cylinderType: b.cylinderType || '14.2 kg Domestic',
          bookingDate: String(b.bookingDate || new Date().toISOString().slice(0, 10)),
          status,
          officialBookingRef: String(b.officialBookingRef || ''),
          cylinderAmount: Number(b.cylinderAmount) || 0,
          serviceFee: Number(b.serviceFee) || 0,
          paymentMode: b.paymentMode || 'Due',
          notes: String(b.notes || ''),
          ...(internalErpRef ? { internalErpRef } : {}),
        },
        actor,
        role
      );
      sendOk(res, booking, 'Booking created', 201);
    } catch (err) {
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
      const updated = lpgStore.updateBookingStatus(
        String(req.params.bookingId),
        b.status,
        b.deliveryDate === undefined ? undefined : b.deliveryDate ? String(b.deliveryDate) : null,
        actor,
        role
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
          deliveryDate: String(b.deliveryDate || new Date().toISOString().slice(0, 10)),
          cylinderSerialOut: String(b.cylinderSerialOut || '').trim(),
          cylinderSerialIn: String(b.cylinderSerialIn || '').trim(),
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

  // Services & Products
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
        },
        actor,
        role
      );
      sendOk(res, rec, 'Service created', 201);
    } catch (err) {
      handleErr(res, err);
    }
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
        },
        actor,
        role
      );
      sendOk(res, rec, 'Product created', 201);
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
        },
        actor,
        role
      );
      sendOk(res, rec, 'Replacement locked', 201);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/v1/lpg/product-history/:historyId', requireAuth, canRead, (_req, res) => {
    sendErr(
      res,
      403,
      'IMMUTABLE_RECORD',
      'Product replacement and stock history records are immutable and cannot be deleted.'
    );
  });

  // Payments & Expenses
  app.post('/api/v1/lpg/payments', requireAuth, canOperate, rejectCredentials, async (req: AuthedRequest, res) => {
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
      const amount = Number(b.amount) || 0;
      if (amount <= 0) {
        sendErr(res, 400, 'INVALID_AMOUNT', 'Payment amount must be greater than zero.');
        return;
      }
      const idemKey = getIdempotencyKey(req);
      const docSequence = erpStore.phase03Store?.docSequence;
      if (docSequence?.universal?.isNewReferenceEnabled('RC')) {
        const refDb = docSequence.universal.getFirestore() as {
          collection: (name: string) => { doc: (id: string) => unknown };
        } | null;
        const created = await docSequence.createRecordWithTransaction(
          'RC',
          { customerId: customer.customerId, bookingId, amount, module: 'lpg' },
          (tx, payload) => {
            const payRec = lpgStore.recordPayment(
              {
                customerId: customer.customerId,
                customerName: customer.fullName || customer.name || customer.customerId,
                bookingId,
                category: (b.category as LpgPaymentCategory) || 'Cylinder Value',
                amount,
                mode: (b.mode as LpgPaymentMode) || 'Cash',
                remarks: String(b.remarks || ''),
                date: b.date ? String(b.date) : undefined,
                erpReceiptNo: payload.referenceNo,
              },
              actor,
              role
            );
            const txWriter = tx as { set?: (ref: unknown, data: Record<string, unknown>) => void } | null;
            if (refDb && txWriter && typeof txWriter.set === 'function') {
              txWriter.set(refDb.collection('lpg_payment_transactions').doc(payRec.paymentId), payRec as unknown as Record<string, unknown>);
            }
            return payRec;
          },
          {
            idempotencyKey: idemKey ? `lpg-payment:${idemKey}` : undefined,
            actorUserId: req.authUser?.userId || actor,
            onReplay: (_tx, existingRef) => {
              const existing = lpgStore
                .getSnapshot()
                .paymentTransactions.find((p) => p.erpReceiptNo === existingRef.referenceNo);
              if (!existing) {
                throw Object.assign(
                  new Error(`Replayed LPG receipt ${existingRef.referenceNo} was not found in store.`),
                  { statusCode: 409, code: 'LPG_REPLAY_MISSING' }
                );
              }
              return existing;
            },
          }
        );
        sendOk(
          res,
          created.record,
          created.ref.idempotentReplay ? 'Payment already recorded (idempotent replay)' : 'Payment recorded',
          created.ref.idempotentReplay ? 200 : 201
        );
        return;
      }
      const rec = lpgStore.recordPayment(
        {
          customerId: customer.customerId,
          customerName: customer.fullName || customer.name || customer.customerId,
          bookingId,
          category: (b.category as LpgPaymentCategory) || 'Cylinder Value',
          amount,
          mode: (b.mode as LpgPaymentMode) || 'Cash',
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
      const date = String(b.date || new Date().toISOString().slice(0, 10));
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

  app.post('/api/v1/lpg/cash-closings', requireAuth, canManage, rejectCredentials, (req: AuthedRequest, res) => {
    try {
      const { actor, role } = actorOf(req);
      const b = req.body ?? {};
      const date = String(b.date || new Date().toISOString().slice(0, 10));
      const closing = lpgStore.closeCashRegister(
        date,
        Number(b.actualCountedCash) || 0,
        String(b.notes || ''),
        actor,
        role
      );
      sendOk(res, closing, 'Day closed', 201);
    } catch (err) {
      handleErr(res, err);
    }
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
        role
      );
      sendOk(res, rec, 'Complaint updated');
    } catch (err) {
      handleErr(res, err);
    }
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

  app.delete('/api/v1/lpg/audit-logs/:auditId', requireAuth, canRead, (_req, res) => {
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
