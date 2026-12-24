import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {
  buildDailyServiceCountDocId,
  DAILY_LIMIT_REACHED_MESSAGE,
  DAILY_SERVICE_COUNTS_COLLECTION,
  evaluateServiceDailyLimit,
  normalizeServiceDailyLimitConfig,
} from '../shared/appointmentHelpers.js';
import {
  AppointmentPhase1Store,
  SlotCapacityConflictError,
} from '../server/appointmentPhase1Store.js';
import { ErpStore } from '../server/erpStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';
import { registerErpRoutes } from '../server/erpRoutes.js';
import { registerAppointmentRoutes } from '../server/appointmentRoutes.js';

function createMockFirestore(initialDocs: Record<string, Record<string, unknown>> = {}) {
  const docs = new Map<string, Record<string, unknown>>();
  for (const [key, val] of Object.entries(initialDocs)) {
    docs.set(key, { ...val });
  }

  let wroteInTx = false;
  const makeRef = (col: string, id: string) => ({
    path: `${col}/${id}`,
    col,
    id,
  });

  const db = {
    collection: (col: string) => ({
      doc: (id: string) => makeRef(col, id),
    }),
  };

  const tx = {
    get: async (ref: { path: string }) => {
      if (wroteInTx) {
        throw new Error('Firestore violation: tx.get() called after tx.set()!');
      }
      const data = docs.get(ref.path);
      return {
        exists: data !== undefined,
        data: () => (data ? { ...data } : undefined),
      };
    },
    set: (ref: { path: string }, data: Record<string, unknown>) => {
      wroteInTx = true;
      docs.set(ref.path, { ...data });
    },
  };

  return {
    db: db as unknown as FirebaseFirestore.Firestore,
    tx: tx as unknown as FirebaseFirestore.Transaction,
    docs,
    resetTxPhase: () => {
      wroteInTx = false;
    },
  };
}

test('daily service limit helpers normalize configs, build doc IDs, and classify statuses', () => {
  assert.equal(buildDailyServiceCountDocId('2026-12-28', 'SVC-ANN'), '2026-12-28_SVC-ANN');
  assert.deepEqual(normalizeServiceDailyLimitConfig(false, 10), {
    isDailyLimitEnabled: false,
    dailyBookingLimit: 10,
  });
  assert.deepEqual(normalizeServiceDailyLimitConfig(true, 0), {
    isDailyLimitEnabled: true,
    dailyBookingLimit: null,
  });
  assert.deepEqual(normalizeServiceDailyLimitConfig(true, 10.9), {
    isDailyLimitEnabled: true,
    dailyBookingLimit: 10,
  });

  // Disabled / unlimited
  const unlimited = evaluateServiceDailyLimit({
    serviceId: 'SVC-1',
    serviceName: 'PAN Card',
    date: '2026-12-28',
    isDailyLimitEnabled: false,
    dailyBookingLimit: 5,
    bookedCount: 5,
  });
  assert.equal(unlimited.isLimitActive, false);
  assert.equal(unlimited.isFull, false);
  assert.equal(unlimited.isLow, false);
  assert.equal(unlimited.remaining, null);

  // Normal (> 3 left)
  const normal = evaluateServiceDailyLimit({
    serviceId: 'SVC-2',
    serviceName: 'Annapurna Yojana',
    date: '2026-12-28',
    isDailyLimitEnabled: true,
    dailyBookingLimit: 10,
    bookedCount: 6,
  });
  assert.equal(normal.isLimitActive, true);
  assert.equal(normal.remaining, 4);
  assert.equal(normal.isLow, false);
  assert.equal(normal.isFull, false);

  // Low (1..3 left)
  const low = evaluateServiceDailyLimit({
    serviceId: 'SVC-2',
    serviceName: 'Annapurna Yojana',
    date: '2026-12-28',
    isDailyLimitEnabled: true,
    dailyBookingLimit: 10,
    bookedCount: 8,
  });
  assert.equal(low.remaining, 2);
  assert.equal(low.isLow, true);
  assert.equal(low.isFull, false);

  // Full (0 left)
  const full = evaluateServiceDailyLimit({
    serviceId: 'SVC-2',
    serviceName: 'Annapurna Yojana',
    date: '2026-12-28',
    isDailyLimitEnabled: true,
    dailyBookingLimit: 10,
    bookedCount: 10,
  });
  assert.equal(full.remaining, 0);
  assert.equal(full.isFull, true);
  assert.equal(full.isLow, false);
});

test('AppointmentPhase1Store daily limit transactions enforce read-before-write, 409 limit, and floor-at-0 cancel', async () => {
  const store = new AppointmentPhase1Store();
  const mock = createMockFirestore({
    'services/SVC-ANN': {
      isDailyLimitEnabled: true,
      dailyBookingLimit: 2,
    },
    [`${DAILY_SERVICE_COUNTS_COLLECTION}/2026-12-28_SVC-ANN`]: {
      date: '2026-12-28',
      serviceId: 'SVC-ANN',
      count: 1,
    },
  });

  // 1. Reserve 1 -> count becomes 2
  mock.resetTxPhase();
  const plan1 = await store.prepareServiceDailyLimitReserve({
    tx: mock.tx,
    db: mock.db,
    date: '2026-12-28',
    services: [{ serviceId: 'SVC-ANN', isDailyLimitEnabled: true, dailyBookingLimit: 2 }],
  });
  plan1.commit();
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2026-12-28_SVC-ANN`) as { count: number }).count,
    2
  );

  // 2. Reserve again -> throws 409 with exact message
  mock.resetTxPhase();
  await assert.rejects(
    () =>
      store.prepareServiceDailyLimitReserve({
        tx: mock.tx,
        db: mock.db,
        date: '2026-12-28',
        services: [{ serviceId: 'SVC-ANN', isDailyLimitEnabled: true, dailyBookingLimit: 10 }],
      }),
    (err: unknown) => {
      assert.ok(err instanceof SlotCapacityConflictError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.code, 'SERVICE_DAILY_LIMIT_REACHED');
      assert.equal(err.message, DAILY_LIMIT_REACHED_MESSAGE);
      return true;
    }
  );

  // 3. Move from 2026-12-28 -> 2026-12-29 decrements old and increments new
  mock.resetTxPhase();
  const movePlan = await store.prepareServiceDailyLimitMove({
    tx: mock.tx,
    db: mock.db,
    oldDate: '2026-12-28',
    oldServiceIds: ['SVC-ANN'],
    newDate: '2026-12-29',
    newServices: [{ serviceId: 'SVC-ANN', isDailyLimitEnabled: true, dailyBookingLimit: 2 }],
  });
  movePlan.commit();
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2026-12-28_SVC-ANN`) as { count: number }).count,
    1
  );
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2026-12-29_SVC-ANN`) as { count: number }).count,
    1
  );

  // 4. Release twice on 2026-12-29 -> never goes below 0
  mock.resetTxPhase();
  const rel1 = await store.prepareServiceDailyLimitRelease({
    tx: mock.tx,
    db: mock.db,
    date: '2026-12-29',
    serviceIds: ['SVC-ANN'],
  });
  rel1.commit();
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2026-12-29_SVC-ANN`) as { count: number }).count,
    0
  );
  mock.resetTxPhase();
  const rel2 = await store.prepareServiceDailyLimitRelease({
    tx: mock.tx,
    db: mock.db,
    date: '2026-12-29',
    serviceIds: ['SVC-ANN'],
  });
  rel2.commit();
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2026-12-29_SVC-ANN`) as { count: number }).count,
    0
  );
});

test('ERP services & appointment routes persist daily limit, block slots when full, return 409, and release on cancel', async () => {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erp = new ErpStore(securityStore, phase03Store);
  erp.appointmentSettings.otpRequired = false;
  erp.appointmentSettings.publicSlotsRequireOtp = false;
  erp.appointmentSettings.dailyCapacity = 30;
  erp.appointmentSettings.maxCustomersPerSlot = 5;
  erp.appointmentSettings.advanceBookingDays = 30;
  erp.appointmentSettings.workingDays = [0, 1, 2, 3, 4, 5, 6];

  const app = express();
  app.use(express.json());
  const adminUser = securityStore.users.find((u) => u.role === 'ADMIN')!;
  const fakeAuth: express.RequestHandler = (req: any, _res, next) => {
    req.authUser = adminUser;
    next();
  };
  registerErpRoutes(app, securityStore, phase03Store, erp, fakeAuth);
  registerAppointmentRoutes(app, securityStore, phase03Store, erp, fakeAuth);

  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const configRes = await fetch(`${baseUrl}/api/public/appointments/config`);
    const configJson = (await configRes.json()) as { data: { todayIst: string } };
    const baseDate = new Date(`${configJson.data.todayIst}T00:00:00Z`);
    baseDate.setUTCDate(baseDate.getUTCDate() + 2);
    const targetDate = baseDate.toISOString().slice(0, 10);

    // Reject negative limit with 422
    const badSrv = await fetch(`${baseUrl}/api/erp/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Limit Service',
        categoryId: erp.serviceCategories[0]?.id || 1,
        serviceCharge: 50,
        isDailyLimitEnabled: true,
        dailyBookingLimit: -3,
      }),
    });
    assert.equal(badSrv.status, 422);

    // Create service with dailyBookingLimit = 2
    const createSrv = await fetch(`${baseUrl}/api/erp/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Daily Limit Test Service',
        categoryId: erp.serviceCategories[0]?.id || 1,
        serviceCharge: 100,
        status: 'Active',
        availability: 'Available',
        isDailyLimitEnabled: true,
        dailyBookingLimit: 2,
      }),
    });
    assert.equal(createSrv.status, 201);
    const srvJson = (await createSrv.json()) as {
      data: { serviceId: string; isDailyLimitEnabled: boolean; dailyBookingLimit: number | null };
    };
    assert.equal(srvJson.data.isDailyLimitEnabled, true);
    assert.equal(srvJson.data.dailyBookingLimit, 2);
    const serviceId = srvJson.data.serviceId;

    // Booking #1 (Admin desk) -> remaining becomes 1 (low warning!)
    const book1 = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Test One',
        mobile: '9876500001',
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: '10:00',
      }),
    });
    assert.equal(book1.status, 201);
    const book1Json = (await book1.json()) as { data: { appointmentId: string } };

    // Public slots show 1 left (isLow: true, not blocked)
    const slotsAfter1 = await fetch(
      `${baseUrl}/api/public/appointments/slots?date=${targetDate}&serviceId=${encodeURIComponent(serviceId)}`
    );
    assert.equal(slotsAfter1.status, 200);
    const s1Json = (await slotsAfter1.json()) as {
      data: {
        serviceDailyLimitBlocked?: boolean;
        serviceDailyLimits?: Array<{ remaining: number; isLow: boolean; isFull: boolean }>;
      };
    };
    assert.equal(Boolean(s1Json.data.serviceDailyLimitBlocked), false);
    assert.equal(s1Json.data.serviceDailyLimits?.[0]?.remaining, 1);
    assert.equal(s1Json.data.serviceDailyLimits?.[0]?.isLow, true);

    // Booking #2 -> hits limit (2/2)
    const book2 = await fetch(`${baseUrl}/api/appointments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Test Two',
        mobile: '9876500002',
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: '11:00',
      }),
    });
    assert.equal(book2.status, 201);

    // Public slots MUST now be blocked even though shop has 28+ units free!
    const slotsAfter2 = await fetch(
      `${baseUrl}/api/public/appointments/slots?date=${targetDate}&serviceId=${encodeURIComponent(serviceId)}`
    );
    assert.equal(slotsAfter2.status, 200);
    const s2Json = (await slotsAfter2.json()) as {
      data: {
        remainingCapacity: number;
        availableSlotsCount: number;
        serviceDailyLimitBlocked: boolean;
        blockedServiceLimit: { bookedCount: number; dailyBookingLimit: number; remaining: number };
      };
    };
    assert.ok(s2Json.data.remainingCapacity > 0);
    assert.equal(s2Json.data.serviceDailyLimitBlocked, true);
    assert.equal(s2Json.data.availableSlotsCount, 0);
    assert.equal(s2Json.data.blockedServiceLimit.bookedCount, 2);
    assert.equal(s2Json.data.blockedServiceLimit.dailyBookingLimit, 2);
    assert.equal(s2Json.data.blockedServiceLimit.remaining, 0);

    // Public booking #3 rejected with 409 and exact message
    const pubBook3 = await fetch(`${baseUrl}/api/public/appointments/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Test Three',
        mobile: '9876500003',
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: '12:00',
      }),
    });
    assert.equal(pubBook3.status, 409);
    const pubBook3Json = (await pubBook3.json()) as { message: string };
    assert.equal(pubBook3Json.message, DAILY_LIMIT_REACHED_MESSAGE);

    // Cancel booking #1 -> frees a slot so booking #3 now succeeds
    const cancelRes = await fetch(
      `${baseUrl}/api/appointments/${encodeURIComponent(book1Json.data.appointmentId)}/status`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Cancelled', reason: 'Customer request' }),
      }
    );
    assert.equal(cancelRes.status, 200);

    const pubBook3Retry = await fetch(`${baseUrl}/api/public/appointments/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Test Three',
        mobile: '9876500003',
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: '12:00',
      }),
    });
    assert.equal(pubBook3Retry.status, 201);

    // Admin updates service to disable limit -> unlimited
    const updSrv = await fetch(`${baseUrl}/api/erp/services/${encodeURIComponent(serviceId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isDailyLimitEnabled: false, dailyBookingLimit: null }),
    });
    assert.equal(updSrv.status, 200);
    const updJson = (await updSrv.json()) as {
      data: { isDailyLimitEnabled: boolean; dailyBookingLimit: number | null };
    };
    assert.equal(updJson.data.isDailyLimitEnabled, false);
    assert.equal(updJson.data.dailyBookingLimit, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
