import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {
  buildBulkRescheduleNotification,
  DAILY_SERVICE_COUNTS_COLLECTION,
  DEFAULT_BULK_RESCHEDULE_REASON,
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
  const db = {
    collection: (col: string) => ({
      doc: (id: string) => ({ path: `${col}/${id}`, col, id }),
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

test('buildBulkRescheduleNotification formats DD/MM/YYYY dates and safe WhatsApp/SMS URLs', () => {
  const msg = buildBulkRescheduleNotification({
    appointmentId: 'MAP-2026-27-0001',
    customerName: 'Amina Bibi',
    mobile: '+91 98765 43210',
    serviceName: 'Annapurna Yojana',
    tokenNumber: 'T-001',
    slotStartTime: '10:00',
    slotLabel: '10:00 AM - 10:15 AM IST',
    previousDate: '2027-01-02',
    newDate: '2027-01-03',
    reason: DEFAULT_BULK_RESCHEDULE_REASON,
  });
  assert.equal(msg.previousDateDisplay, '02/01/2027');
  assert.equal(msg.newDateDisplay, '03/01/2027');
  assert.equal(msg.mobile, '9876543210');
  assert.ok(msg.whatsappUrl.startsWith('https://wa.me/919876543210?text='));
  assert.ok(msg.smsUrl.startsWith('sms:+919876543210?body='));
  assert.ok(msg.messageText.includes('02/01/2027'));
  assert.ok(msg.messageText.includes('03/01/2027'));
});

test('prepareBulkServiceDailyLimitMove enforces read-before-write, 409 conflict abort, force override, and floor-at-0', async () => {
  const store = new AppointmentPhase1Store();
  const mock = createMockFirestore({
    'services/SVC-A': { isDailyLimitEnabled: true, dailyBookingLimit: 3 },
    [`${DAILY_SERVICE_COUNTS_COLLECTION}/2027-01-02_SVC-A`]: {
      date: '2027-01-02',
      serviceId: 'SVC-A',
      count: 2,
    },
    [`${DAILY_SERVICE_COUNTS_COLLECTION}/2027-01-03_SVC-A`]: {
      date: '2027-01-03',
      serviceId: 'SVC-A',
      count: 2,
    },
  });

  // Without forceOverride: 2 + 2 = 4 > 3 -> throws 409, nothing written
  mock.resetTxPhase();
  await assert.rejects(
    () =>
      store.prepareBulkServiceDailyLimitMove({
        tx: mock.tx,
        db: mock.db,
        sourceDate: '2027-01-02',
        targetDate: '2027-01-03',
        items: [{ serviceId: 'SVC-A', serviceName: 'Annapurna Yojana', deltaCount: 2 }],
        forceOverride: false,
      }),
    (err: unknown) => {
      assert.ok(err instanceof SlotCapacityConflictError);
      assert.equal(err.statusCode, 409);
      assert.equal(err.code, 'BULK_RESCHEDULE_DAILY_LIMIT_EXCEEDED');
      assert.ok(err.message.includes('Annapurna Yojana'));
      return true;
    }
  );
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2027-01-02_SVC-A`) as { count: number }).count,
    2
  );
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2027-01-03_SVC-A`) as { count: number }).count,
    2
  );

  // With forceOverride: decrements source to 0 (clamped) and increments target to 4
  mock.resetTxPhase();
  const plan = await store.prepareBulkServiceDailyLimitMove({
    tx: mock.tx,
    db: mock.db,
    sourceDate: '2027-01-02',
    targetDate: '2027-01-03',
    items: [{ serviceId: 'SVC-A', serviceName: 'Annapurna Yojana', deltaCount: 5 }],
    forceOverride: true,
  });
  plan.commit();
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2027-01-02_SVC-A`) as { count: number }).count,
    0
  );
  assert.equal(
    (mock.docs.get(`${DAILY_SERVICE_COUNTS_COLLECTION}/2027-01-03_SVC-A`) as { count: number }).count,
    7
  );
});

test('Express bulk reschedule preview & execute enforce RBAC, conflicts, force override, and notifications', async () => {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erp = new ErpStore(securityStore, phase03Store);
  erp.appointmentSettings.otpRequired = false;
  erp.appointmentSettings.dailyCapacity = 30;
  erp.appointmentSettings.maxCustomersPerSlot = 5;
  erp.appointmentSettings.advanceBookingDays = 30;
  erp.appointmentSettings.workingDays = [0, 1, 2, 3, 4, 5, 6];

  const app = express();
  app.use(express.json());
  const adminUser = securityStore.users.find((u) => u.role === 'ADMIN')!;
  const staffNoPerm = {
    ...adminUser,
    userId: 'staff_no_bulk',
    role: 'STAFF' as const,
    customPermissions: undefined,
  };
  const fakeAuth: express.RequestHandler = (req: any, _res, next) => {
    req.authUser = req.headers['x-test-role'] === 'STAFF' ? staffNoPerm : adminUser;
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
    const d1 = new Date(`${configJson.data.todayIst}T00:00:00Z`);
    d1.setUTCDate(d1.getUTCDate() + 4);
    const sourceDate = d1.toISOString().slice(0, 10);
    d1.setUTCDate(d1.getUTCDate() + 1);
    const targetDate = d1.toISOString().slice(0, 10);

    // Create service with limit = 2/day
    const srvRes = await fetch(`${baseUrl}/api/erp/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bulk Test Annapurna',
        categoryId: erp.serviceCategories[0]?.id || 1,
        serviceCharge: 100,
        status: 'Active',
        availability: 'Available',
        isDailyLimitEnabled: true,
        dailyBookingLimit: 2,
      }),
    });
    assert.equal(srvRes.status, 201);
    const serviceId = ((await srvRes.json()) as { data: { serviceId: string } }).data.serviceId;

    // 2 active + 1 cancelled on sourceDate; 1 active on targetDate -> moving 2 would make target 3/2 (conflict!)
    const mk = async (name: string, mobile: string, date: string, slot: string, capacityOverride = false) => {
      const r = await fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: name,
          mobile,
          serviceId,
          appointmentDate: date,
          slotStartTime: slot,
          ...(capacityOverride ? { capacityOverride: true, overrideReason: 'Test seed cancelled record' } : {}),
        }),
      });
      assert.equal(r.status, 201);
      return ((await r.json()) as { data: { appointment: { appointmentId: string } } }).data.appointment.appointmentId;
    };

    const src1 = await mk('Src One', '9800000001', sourceDate, '10:00');
    await mk('Src Two', '9800000002', sourceDate, '11:00');
    const srcCancelled = await mk('Src Cancelled', '9800000003', sourceDate, '12:00', true);
    // Force cancel the 3rd booking so source has 2 active + 1 cancelled (bypassing 2/day cap)
    const cancelRec = erp.appointments.find((a) => a.appointmentId === srcCancelled)!;
    cancelRec.status = 'Cancelled';
    await mk('Target Existing', '9800000004', targetDate, '10:00');

    // Unauthorized staff rejected with 403
    const forbid = await fetch(`${baseUrl}/api/appointments/bulk-reschedule/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'STAFF' },
      body: JSON.stringify({ sourceDate, targetDate }),
    });
    assert.equal(forbid.status, 403);

    // Same date rejected with 400
    const sameRes = await fetch(`${baseUrl}/api/appointments/bulk-reschedule/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceDate, targetDate: sourceDate }),
    });
    assert.equal(sameRes.status, 400);

    // Preview detects 2 active, 1 skipped, and 1 conflict (3/2)
    const prevRes = await fetch(`${baseUrl}/api/appointments/bulk-reschedule/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceDate, targetDate }),
    });
    assert.equal(prevRes.status, 200);
    const prevJson = (await prevRes.json()) as {
      data: {
        totalCount: number;
        skippedInactiveCount: number;
        hasConflicts: boolean;
        conflicts: Array<{ serviceId: string; targetProjectedCount: number; dailyBookingLimit: number }>;
      };
    };
    assert.equal(prevJson.data.totalCount, 2);
    assert.equal(prevJson.data.skippedInactiveCount, 1);
    assert.equal(prevJson.data.hasConflicts, true);
    assert.equal(prevJson.data.conflicts[0].serviceId, serviceId);
    assert.equal(prevJson.data.conflicts[0].targetProjectedCount, 3);
    assert.equal(prevJson.data.conflicts[0].dailyBookingLimit, 2);

    // Execute without forceOverride -> 409 conflict and nothing moved
    const conflictExec = await fetch(`${baseUrl}/api/appointments/bulk-reschedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceDate, targetDate }),
    });
    assert.equal(conflictExec.status, 409);
    assert.equal(erp.appointments.find((a) => a.appointmentId === src1)!.appointmentDate, sourceDate);

    // Execute with forceOverride -> moves 2 active, leaves cancelled on sourceDate, logs audit & returns notices
    const forceExec = await fetch(`${baseUrl}/api/appointments/bulk-reschedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceDate, targetDate, forceOverride: true }),
    });
    assert.equal(forceExec.status, 200);
    const forceJson = (await forceExec.json()) as {
      data: {
        movedCount: number;
        skippedInactiveCount: number;
        notifications: Array<{ whatsappUrl: string; smsUrl: string; messageText: string }>;
        summaryText: string;
      };
    };
    assert.equal(forceJson.data.movedCount, 2);
    assert.equal(forceJson.data.skippedInactiveCount, 1);
    assert.equal(forceJson.data.notifications.length, 2);
    assert.ok(forceJson.data.notifications[0].whatsappUrl.startsWith('https://wa.me/91'));
    assert.ok(forceJson.data.summaryText.includes('Bulk Reschedule Notice'));

    const moved1 = erp.appointments.find((a) => a.appointmentId === src1)!;
    assert.equal(moved1.appointmentDate, targetDate);
    assert.equal(moved1.previousBookingDate, sourceDate);
    assert.equal(moved1.rescheduledFromDate, sourceDate);
    assert.equal(moved1.isRescheduled, true);
    assert.equal(moved1.status, 'Confirmed');
    assert.equal(moved1.rescheduleReason, DEFAULT_BULK_RESCHEDULE_REASON);
    assert.ok(moved1.auditHistory.some((h) => h.action === 'RESCHEDULED'));

    // Cancelled appointment MUST remain on sourceDate untouched
    assert.equal(
      erp.appointments.find((a) => a.appointmentId === srcCancelled)!.appointmentDate,
      sourceDate
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
