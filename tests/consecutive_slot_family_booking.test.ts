import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Firestore } from 'firebase-admin/firestore';
import { AnnapurnaStore } from '../server/annapurnaStore.js';
import { createApp } from '../server/app.js';
import { CscStore } from '../server/cscStore.js';
import { ErpStore } from '../server/erpStore.js';
import { setFirestoreTestAdapter } from '../server/firebaseAdminDb.js';
import { FinanceStore } from '../server/finance/financeStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { Phase08Store } from '../server/phase08/phase08Store.js';
import { QaStore } from '../server/phase09/qaStore.js';
import { ReportStore } from '../server/reports/reportStore.js';
import { SecurityStore } from '../server/securityStore.js';
import {
  ANNAPURNA_SERVICE_CONFIG_ID,
  createDefaultAnnapurnaServiceConfig,
  isAnnapurnaServiceCandidate,
} from '../shared/annapurnaTypes.js';
import {
  DAILY_SLOTS_COLLECTION,
  DailySlotEntry,
  DailySlotsDoc,
  buildSequentialSubCaseIds,
  computeFamilyBookingPlan,
  filterConsecutiveAvailableWindows,
  normalizeUniversalServiceConfig,
} from '../shared/slotBookingEngine.js';
import { createTestUser, performFourLayerLogin } from './testAuthHelper.js';

async function apiJson(
  baseUrl: string,
  method: string,
  route: string,
  body?: unknown,
  cookies: Record<string, string> = {}
): Promise<{ status: number; body: any }> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(cookies.mun_csrf ? { 'X-CSRF-Token': cookies.mun_csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // non-json
  }
  return { status: res.status, body: parsed };
}

function createMemoryFirestoreAdapter() {
  const store = new Map<string, Record<string, unknown>>();
  const makeDocRef = (path: string) => ({
    id: path.split('/').pop() || '',
    path,
    collection: (sub: string) => makeColRef(`${path}/${sub}`),
    get: async () => {
      const val = store.get(path);
      return {
        exists: val !== undefined,
        id: path.split('/').pop() || '',
        ref: makeDocRef(path),
        data: () => (val ? structuredClone(val) : undefined),
      };
    },
    set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
      if (opts?.merge && store.has(path)) {
        store.set(path, { ...structuredClone(store.get(path)!), ...structuredClone(data) });
      } else {
        store.set(path, structuredClone(data));
      }
    },
    update: async (data: Record<string, unknown>) => {
      store.set(path, { ...structuredClone(store.get(path) || {}), ...structuredClone(data) });
    },
    create: async (data: Record<string, unknown>) => {
      store.set(path, structuredClone(data));
    },
    delete: async () => {
      store.delete(path);
    },
  });
  const makeColRef = (colPath: string) => {
    const listDocs = () => {
      const prefix = `${colPath}/`;
      const depth = colPath.split('/').length + 1;
      const docs: Array<{ id: string; ref: ReturnType<typeof makeDocRef>; data: () => Record<string, unknown> }> = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix) && k.split('/').length === depth) {
          const id = k.slice(prefix.length);
          docs.push({ id, ref: makeDocRef(k), data: () => structuredClone(v) });
        }
      }
      return docs;
    };
    const q: any = {
      path: colPath,
      doc: (id?: string) =>
        makeDocRef(`${colPath}/${id || `auto_${Math.random().toString(36).slice(2, 10)}`}`),
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      get: async () => {
        const docs = listDocs();
        return { empty: docs.length === 0, size: docs.length, docs, forEach: (cb: any) => docs.forEach(cb) };
      },
    };
    return q;
  };
  const db = {
    collection: (name: string) => makeColRef(name),
    doc: (path: string) => makeDocRef(path),
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: Record<string, unknown>, opts?: { merge?: boolean }) =>
          ops.push(() => {
            if (opts?.merge && store.has(ref.path)) {
              store.set(ref.path, { ...structuredClone(store.get(ref.path)!), ...structuredClone(data) });
            } else {
              store.set(ref.path, structuredClone(data));
            }
          }),
        update: (ref: any, data: Record<string, unknown>) =>
          ops.push(() => {
            store.set(ref.path, { ...structuredClone(store.get(ref.path) || {}), ...structuredClone(data) });
          }),
        create: (ref: any, data: Record<string, unknown>) =>
          ops.push(() => store.set(ref.path, structuredClone(data))),
        delete: (ref: any) => ops.push(() => store.delete(ref.path)),
        commit: async () => {
          for (const op of ops) op();
        },
      };
    },
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      const staged: Array<() => void> = [];
      const tx = {
        get: async (target: any) => target.get(),
        set: (ref: any, data: Record<string, unknown>, opts?: { merge?: boolean }) =>
          staged.push(() => {
            if (opts?.merge && store.has(ref.path)) {
              store.set(ref.path, { ...structuredClone(store.get(ref.path)!), ...structuredClone(data) });
            } else {
              store.set(ref.path, structuredClone(data));
            }
          }),
        update: (ref: any, data: Record<string, unknown>) =>
          staged.push(() => {
            store.set(ref.path, { ...structuredClone(store.get(ref.path) || {}), ...structuredClone(data) });
          }),
        create: (ref: any, data: Record<string, unknown>) =>
          staged.push(() => store.set(ref.path, structuredClone(data))),
        delete: (ref: any) => staged.push(() => store.delete(ref.path)),
      };
      const result = await fn(tx);
      for (const op of staged) op();
      return result;
    },
  };
  return { db: db as unknown as Firestore, store };
}

function findNextWorkingDateIso(
  startDaysAhead = 3,
  closedDates: Set<string> = new Set()
): string {
  const dt = new Date();
  dt.setUTCDate(dt.getUTCDate() + startDaysAhead);
  while (dt.getUTCDay() === 0 || closedDates.has(dt.toISOString().slice(0, 10))) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dt.toISOString().slice(0, 10);
}

test('Family booking plan handles single service (1×4=4 tasks), bundled Annapurna (4×4=16 tasks), and per-member overrides', () => {
  const annapurnaDef = createDefaultAnnapurnaServiceConfig(); // 4 locked items: 15+10+10+15 = 50 min
  const configs = {
    aadhaar_gmail: normalizeUniversalServiceConfig('aadhaar_gmail', {
      id: 'aadhaar_gmail',
      name: 'Aadhaar / Gmail Assistance',
      isBundled: false,
      durationMinutes: 10,
      version: 2,
      updatedAt: '2026-04-01T00:00:00.000Z',
    }),
    [ANNAPURNA_SERVICE_CONFIG_ID]: normalizeUniversalServiceConfig(
      ANNAPURNA_SERVICE_CONFIG_ID,
      annapurnaDef
    ),
  };
  const catalog = [
    { serviceId: 'aadhaar_gmail', name: 'Aadhaar / Gmail Assistance' },
    { serviceId: ANNAPURNA_SERVICE_CONFIG_ID, name: 'Annapurna Yojana Case Registration' },
  ];

  // Single service × 4 members
  const singlePlan = computeFamilyBookingPlan({
    familyMode: 'FAMILY',
    primaryApplicantName: 'Rahul Das',
    primaryMobile: '9830011223',
    members: [
      { memberIndex: 1, name: 'Rahul Das', relation: 'Self' },
      { memberIndex: 2, name: 'Puja Das', relation: 'Spouse' },
      { memberIndex: 3, name: 'Amit Das', relation: 'Father' },
      { memberIndex: 4, name: 'Mina Das', relation: 'Mother' },
    ],
    primaryServiceIds: ['aadhaar_gmail'],
    servicesCatalog: catalog,
    serviceConfigs: configs,
    parentCaseId: 'MC-AT-000000001',
  });
  assert.equal(singlePlan.familyMemberCount, 4);
  assert.equal(singlePlan.requiredSlots, 4);
  assert.equal(singlePlan.totalSubServiceTasks, 4);
  assert.equal(singlePlan.totalDurationMinutes, 40);
  assert.deepEqual(
    singlePlan.members.map((m) => m.subCaseId),
    ['MC-AT-000000001-M1', 'MC-AT-000000001-M2', 'MC-AT-000000001-M3', 'MC-AT-000000001-M4']
  );

  // Bundled Annapurna × 4 members
  const bundledPlan = computeFamilyBookingPlan({
    familyMode: 'FAMILY',
    primaryApplicantName: 'Rahul Das',
    members: [
      { memberIndex: 1, name: 'Rahul Das', relation: 'Self' },
      { memberIndex: 2, name: 'Puja Das', relation: 'Spouse' },
      { memberIndex: 3, name: 'Amit Das', relation: 'Father' },
      { memberIndex: 4, name: 'Mina Das', relation: 'Mother' },
    ],
    primaryServiceIds: [ANNAPURNA_SERVICE_CONFIG_ID],
    servicesCatalog: catalog,
    serviceConfigs: configs,
  });
  assert.equal(bundledPlan.requiredSlots, 4);
  assert.equal(bundledPlan.totalSubServiceTasks, 16);
  assert.equal(bundledPlan.totalDurationMinutes, 200);

  // Per-member override: M1-M3 Annapurna (3×4=12 tasks, 150m), M4 Aadhaar/Gmail (1 task, 10m)
  const mixedPlan = computeFamilyBookingPlan({
    familyMode: 'FAMILY',
    primaryApplicantName: 'Rahul Das',
    members: [
      { memberIndex: 1, name: 'Rahul Das', relation: 'Self' },
      { memberIndex: 2, name: 'Puja Das', relation: 'Spouse' },
      { memberIndex: 3, name: 'Amit Das', relation: 'Father' },
      { memberIndex: 4, name: 'Mina Das', relation: 'Mother', serviceIds: ['aadhaar_gmail'] },
    ],
    primaryServiceIds: [ANNAPURNA_SERVICE_CONFIG_ID],
    servicesCatalog: catalog,
    serviceConfigs: configs,
  });
  assert.equal(mixedPlan.requiredSlots, 4);
  assert.equal(mixedPlan.totalSubServiceTasks, 13);
  assert.equal(mixedPlan.totalDurationMinutes, 160);
  assert.deepEqual(buildSequentialSubCaseIds('MC-AN-000000099', 2), [
    'MC-AN-000000099-M1',
    'MC-AN-000000099-M2',
  ]);
});

test('Consecutive slot availability engine hides booked or lunch-split windows and returns only valid N-slot ranges', () => {
  const mkSlot = (start: string, end: string, isBooked = false): DailySlotEntry => ({
    slotKey: start,
    slotStartTime: start,
    slotEndTime: end,
    label: `${start} - ${end}`,
    session: 'MORNING',
    isBooked,
    status: isBooked ? 'BOOKED' : 'AVAILABLE',
  });

  // 10-min grid: 10:20 is booked, lunch break gap between 11:10 and 12:00
  const grid: DailySlotEntry[] = [
    mkSlot('10:00', '10:10'),
    mkSlot('10:10', '10:20'),
    mkSlot('10:20', '10:30', true), // BLOCKED!
    mkSlot('10:30', '10:40'),
    mkSlot('10:40', '10:50'),
    mkSlot('10:50', '11:00'),
    mkSlot('11:00', '11:10'),
    // Lunch gap! 11:10 -> 12:00
    mkSlot('12:00', '12:10'),
    mkSlot('12:10', '12:20'),
    mkSlot('12:20', '12:30'),
  ];

  const windows = filterConsecutiveAvailableWindows({
    slots: grid,
    requiredSlots: 4,
    totalDurationMinutes: 40,
  });

  assert.deepEqual(
    windows.map((w) => `${w.slotStartTime}-${w.slotEndTime}`),
    ['10:30-11:10']
  );
  assert.equal(windows[0].requiredSlots, 4);
  assert.equal(windows[0].totalDurationMinutes, 40);
  assert.equal(windows[0].linkedSubSlots.length, 4);
});

test('E2E atomic transaction: Admin duration sync, double-booking lock, sequential FY parentCaseId & subCaseIds, and immutable slip snapshot', async () => {
  const memDb = createMemoryFirestoreAdapter();
  setFirestoreTestAdapter(memDb.db);

  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  erpStore.appointmentSettings.slotDurationMinutes = 10;
  erpStore.appointmentSettings.startTime = '10:00';
  erpStore.appointmentSettings.endTime = '12:00';
  erpStore.appointmentSettings.lunchBreakEnabled = false;

  const financeStore = new FinanceStore(securityStore, phase03Store, erpStore);
  const reportStore = new ReportStore();
  const cscStore = new CscStore();
  const annapurnaStore = new AnnapurnaStore();
  const phase08Store = new Phase08Store(securityStore, phase03Store, erpStore, financeStore, reportStore);
  const qaStore = new QaStore();
  const app = createApp(securityStore, {
    phase03Store,
    erpStore,
    financeStore,
    reportStore,
    cscStore,
    annapurnaStore,
    phase08Store,
    qaStore,
    enableRateLimit: false,
    enableReportScheduler: false,
    enableBackupScheduler: false,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const admin = await performFourLayerLogin(
      baseUrl,
      securityStore,
      'MC2627110001',
      process.env.ADMIN_DEFAULT_PASSWORD || '8101352105'
    );
    const staffAcc = await createTestUser(baseUrl, admin.cookies, {
      role: 'STAFF',
      fullName: 'Counter Staff',
      password: 'StaffSlotUser#2026',
    });
    const staff = await performFourLayerLogin(
      baseUrl,
      securityStore,
      staffAcc.userId,
      'StaffSlotUser#2026'
    );

    const svc = erpStore.services.find((s) => !isAnnapurnaServiceCandidate(s));
    assert.ok(svc, 'Expected at least one non-bundled service in ERP catalog');

    // Non-Admin cannot update serviceConfigs/{serviceId}
    const denied = await apiJson(
      baseUrl,
      'PUT',
      `/api/service-configs/${encodeURIComponent(svc.serviceId)}`,
      { name: svc.name, isBundled: false, durationMinutes: 12 },
      staff.cookies
    );
    assert.equal(denied.status, 403);

    // Admin sets live duration to 10 min -> v2
    const cfgV2 = await apiJson(
      baseUrl,
      'PUT',
      `/api/service-configs/${encodeURIComponent(svc.serviceId)}`,
      { name: svc.name, isBundled: false, durationMinutes: 10 },
      admin.cookies
    );
    assert.equal(cfgV2.status, 200);
    assert.equal(cfgV2.body.data.durationMinutes, 10);
    assert.equal(cfgV2.body.data.version, 2);

    const closedDates = new Set(
      (erpStore.appointmentSettings.holidays || [])
        .filter((h) => h.isClosed)
        .map((h) => h.date)
    );
    const dateStr = findNextWorkingDateIso(3, closedDates);

    // Tampered booking rejected with 422 SERVICE_CONFIG_MISMATCH
    const tampered = await apiJson(baseUrl, 'POST', '/api/public/appointments/family-book', {
      appointmentDate: dateStr,
      slotStartTime: '10:00',
      customerName: 'Tamper Attempt',
      mobile: '9830012345',
      serviceIds: [svc.serviceId],
      familyMode: 'FAMILY',
      familyMembers: [
        { memberIndex: 1, name: 'A', relation: 'Self' },
        { memberIndex: 2, name: 'B', relation: 'Spouse' },
        { memberIndex: 3, name: 'C', relation: 'Son' },
        { memberIndex: 4, name: 'D', relation: 'Daughter' },
      ],
      totalDurationMinutes: 10, // wrong! expected 40
      totalSubServiceTasks: 4,
      requiredSlots: 4,
    });
    assert.equal(tampered.status, 422);
    assert.equal(tampered.body.data?.code, 'SERVICE_CONFIG_MISMATCH');

    // Valid 4-member consecutive booking starting at 10:00 -> locks 10:00, 10:10, 10:20, 10:30
    const booked = await apiJson(baseUrl, 'POST', '/api/public/appointments/family-book', {
      appointmentDate: dateStr,
      slotStartTime: '10:00',
      customerName: 'Suman Roy',
      mobile: '9830012345',
      serviceIds: [svc.serviceId],
      familyMode: 'FAMILY',
      familyMembers: [
        { memberIndex: 1, name: 'Suman Roy', relation: 'Self' },
        { memberIndex: 2, name: 'Rina Roy', relation: 'Spouse' },
        { memberIndex: 3, name: 'Arjun Roy', relation: 'Son' },
        { memberIndex: 4, name: 'Ananya Roy', relation: 'Daughter' },
      ],
      totalDurationMinutes: 40,
      totalSubServiceTasks: 4,
      requiredSlots: 4,
      serviceConfigVersions: { [svc.serviceId]: 2 },
    });
    assert.equal(booked.status, 201, JSON.stringify(booked.body));
    const appt = booked.body.data.appointment;
    assert.equal(appt.parentCaseId, 'MC-AT-000000001');
    assert.match(appt.parentCaseId, /^MC-AT-\d{9,}$/);
    assert.deepEqual(appt.subCaseIds, [
      'MC-AT-000000001-M1',
      'MC-AT-000000001-M2',
      'MC-AT-000000001-M3',
      'MC-AT-000000001-M4',
    ]);
    const atCounter = memDb.store.get('ref_counters/AT') as
      | { prefix?: string; lastSerial?: string; lastReferenceNo?: string }
      | undefined;
    assert.equal(atCounter?.prefix, 'AT');
    assert.equal(atCounter?.lastSerial, '1');
    assert.equal(atCounter?.lastReferenceNo, 'MC-AT-000000001');
    assert.equal(appt.requiredSlots, 4);
    assert.equal(appt.totalSubServiceTasks, 4);
    assert.equal(appt.totalDurationMinutes, 40);
    assert.equal(appt.appliedMinutesPerPerson, 10);
    assert.equal(appt.slotEndTime, '10:40');

    // Verify dailySlots/{date} in Firestore marks all 4 consecutive sub-slots isBooked: true with parentCaseId & subCaseId
    const dailyDoc = memDb.store.get(`${DAILY_SLOTS_COLLECTION}/${dateStr}`) as DailySlotsDoc | undefined;
    assert.ok(dailyDoc, 'Expected dailySlots/{date} doc to be written atomically');
    const bookedSubSlots = dailyDoc!.slots.filter((s) => s.isBooked);
    assert.equal(bookedSubSlots.length, 4);
    assert.deepEqual(
      bookedSubSlots.map((s) => s.subCaseId),
      appt.subCaseIds
    );

    // Overlapping booking attempting 10:20 (inside locked window) fails atomically with 409
    const overlap = await apiJson(baseUrl, 'POST', '/api/public/appointments/family-book', {
      appointmentDate: dateStr,
      slotStartTime: '10:20',
      customerName: 'Overlap User',
      mobile: '9830054321',
      serviceIds: [svc.serviceId],
      familyMode: 'FAMILY',
      familyMembers: [
        { memberIndex: 1, name: 'Overlap 1', relation: 'Self' },
        { memberIndex: 2, name: 'Overlap 2', relation: 'Spouse' },
      ],
    });
    assert.equal(overlap.status, 409);
    assert.equal(overlap.body.data?.code, 'CONSECUTIVE_SLOTS_UNAVAILABLE');

    // Admin updates service duration to 20 min -> v3; existing booking snapshot stays frozen at v2 / 10m / 40m
    const cfgV3 = await apiJson(
      baseUrl,
      'PUT',
      `/api/service-configs/${encodeURIComponent(svc.serviceId)}`,
      { name: svc.name, isBundled: false, durationMinutes: 20 },
      admin.cookies
    );
    assert.equal(cfgV3.status, 200);
    assert.equal(cfgV3.body.data.version, 3);

    // Annapurna Yojana family booking uses Universal Reference prefix MC-AN-000000001 (+ -M1, -M2)
    const annapurnaSvc = erpStore.services.find((s) => isAnnapurnaServiceCandidate(s));
    if (annapurnaSvc) {
      const annBooked = await apiJson(baseUrl, 'POST', '/api/public/appointments/family-book', {
        appointmentDate: dateStr,
        slotStartTime: '10:40',
        customerName: 'Annapurna Family',
        mobile: '9830099887',
        serviceIds: [annapurnaSvc.serviceId],
        familyMode: 'FAMILY',
        familyMembers: [
          { memberIndex: 1, name: 'Member One', relation: 'Self' },
          { memberIndex: 2, name: 'Member Two', relation: 'Spouse' },
        ],
      });
      assert.equal(annBooked.status, 201, JSON.stringify(annBooked.body));
      const annAppt = annBooked.body.data.appointment;
      assert.equal(annAppt.parentCaseId, 'MC-AN-000000001');
      assert.deepEqual(annAppt.subCaseIds, ['MC-AN-000000001-M1', 'MC-AN-000000001-M2']);
      const anCounter = memDb.store.get('ref_counters/AN') as
        | { prefix?: string; lastSerial?: string; lastReferenceNo?: string }
        | undefined;
      assert.equal(anCounter?.prefix, 'AN');
      assert.equal(anCounter?.lastSerial, '1');
      assert.equal(anCounter?.lastReferenceNo, 'MC-AN-000000001');
    }

    const stored = erpStore.appointments.find((a) => a.parentCaseId === appt.parentCaseId);
    assert.ok(stored);
    assert.equal(stored!.serviceConfigVersions?.[svc.serviceId], 2);
    assert.equal(stored!.appliedMinutesPerPerson, 10);
    assert.equal(stored!.totalDurationMinutes, 40);
  } finally {
    setFirestoreTestAdapter(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
