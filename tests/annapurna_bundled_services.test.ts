import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import test from 'node:test';
import { AnnapurnaStore } from '../server/annapurnaStore.js';
import { createApp } from '../server/app.js';
import { CscStore } from '../server/cscStore.js';
import { ErpStore } from '../server/erpStore.js';
import { FinanceStore } from '../server/finance/financeStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { Phase08Store } from '../server/phase08/phase08Store.js';
import { QaStore } from '../server/phase09/qaStore.js';
import { ReportStore } from '../server/reports/reportStore.js';
import { SecurityStore } from '../server/securityStore.js';
import { setFirestoreTestAdapter } from '../server/firebaseAdminDb.js';
import type { Firestore } from 'firebase-admin/firestore';
import {
  ANNAPURNA_SERVICE_CONFIG_ID,
  ANNAPURNA_SERVICE_CONFIG_NAME,
  computeAnnapurnaBundleTotals,
  createDefaultAnnapurnaBundledServices,
  createDefaultAnnapurnaServiceConfig,
  isAnnapurnaServiceCandidate,
  validateAnnapurnaBookingTotals,
  validateAnnapurnaServiceConfigInput,
} from '../shared/annapurnaTypes.js';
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

function buildTestEnvironment() {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  const financeStore = new FinanceStore(securityStore, phase03Store, erpStore);
  const reportStore = new ReportStore();
  const cscStore = new CscStore();
  const annapurnaStore = new AnnapurnaStore();
  const phase08Store = new Phase08Store(
    securityStore,
    phase03Store,
    erpStore,
    financeStore,
    reportStore
  );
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
  return { server, securityStore, phase03Store, erpStore, annapurnaStore };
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
        get: async (target: any) => {
          if (typeof target.get === 'function') return target.get();
          return { exists: false, docs: [], empty: true, size: 0, data: () => undefined };
        },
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

function findNextWorkingDateIso(startDaysAhead = 2): string {
  const dt = new Date();
  dt.setUTCDate(dt.getUTCDate() + startDaysAhead);
  while (dt.getUTCDay() === 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dt.toISOString().slice(0, 10);
}

test('Default Annapurna bundled services seed the 4 locked active items and match candidate selectors', () => {
  const defaults = createDefaultAnnapurnaBundledServices();
  assert.equal(defaults.length, 4);
  assert.deepEqual(
    defaults.map((d) => ({ key: d.key, locked: d.locked, active: d.active })),
    [
      { key: 'rti_filing', locked: true, active: true },
      { key: 'cmo_complaint', locked: true, active: true },
      { key: 'mla_complaint', locked: true, active: true },
      { key: 'cpgrams_complaint', locked: true, active: true },
    ]
  );
  assert.equal(defaults[3].label, 'CPGRAMS / Citizen Portal Complaint');

  const cfg = createDefaultAnnapurnaServiceConfig();
  assert.equal(cfg.id, ANNAPURNA_SERVICE_CONFIG_ID);
  assert.equal(cfg.name, ANNAPURNA_SERVICE_CONFIG_NAME);
  assert.equal(cfg.version, 1);

  assert.equal(isAnnapurnaServiceCandidate({ serviceCode: 'MC2627SRV-001', name: 'Annapurna Yojana' }), true);
  assert.equal(isAnnapurnaServiceCandidate({ serviceId: ANNAPURNA_SERVICE_CONFIG_ID }), true);
  assert.equal(isAnnapurnaServiceCandidate({ name: 'Annapurna Yojana Case Registration' }), true);
  assert.equal(isAnnapurnaServiceCandidate({ serviceCode: 'PAN-001', name: 'PAN Card Correction' }), false);
});

test('validateAnnapurnaServiceConfigInput enforces keys, duplicates, email, minutes, and max count', () => {
  assert.equal(
    validateAnnapurnaServiceConfigInput({
      departmentEmail: 'bad-email',
      bundledServices: createDefaultAnnapurnaBundledServices(),
    }).ok,
    false
  );

  assert.equal(
    validateAnnapurnaServiceConfigInput({
      departmentEmail: 'annapurna@example.gov.in',
      bundledServices: [
        { key: 'BAD KEY!', label: 'Invalid', minutes: 10, locked: true, active: true, order: 1 },
      ],
    }).ok,
    false
  );

  assert.equal(
    validateAnnapurnaServiceConfigInput({
      bundledServices: [
        { key: 'rti_filing', label: 'RTI 1', minutes: 10, locked: true, active: true, order: 1 },
        { key: 'rti_filing', label: 'RTI 2', minutes: 12, locked: false, active: true, order: 2 },
      ],
    }).ok,
    false
  );

  assert.equal(
    validateAnnapurnaServiceConfigInput({
      bundledServices: [
        { key: 'rti_filing', label: 'RTI', minutes: 0, locked: true, active: true, order: 1 },
      ],
    }).ok,
    false
  );

  assert.equal(
    validateAnnapurnaServiceConfigInput({
      bundledServices: [
        { key: 'rti_filing', label: 'RTI', minutes: 500, locked: true, active: true, order: 1 },
      ],
    }).ok,
    false
  );

  const tooMany = Array.from({ length: 31 }, (_, idx) => ({
    key: `svc_${idx + 1}`,
    label: `Service ${idx + 1}`,
    minutes: 5,
    locked: false,
    active: true,
    order: idx + 1,
  }));
  assert.equal(validateAnnapurnaServiceConfigInput({ bundledServices: tooMany }).ok, false);

  const valid = validateAnnapurnaServiceConfigInput({
    departmentEmail: 'dept@annapurna.gov.in',
    linkedCaseTrackingRefs: ['ACK-001', 'ACK-002', 'ACK-001'],
    bundledServices: [
      { key: 'b_item', label: 'B Item', minutes: 20, locked: false, active: true, order: 2 },
      { key: 'a_item', label: 'A Item', minutes: 10, locked: true, active: true, order: 1 },
    ],
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.linkedCaseTrackingRefs, ['ACK-001', 'ACK-002']);
  assert.deepEqual(
    valid.bundledServices?.map((i) => ({ key: i.key, order: i.order })),
    [
      { key: 'a_item', order: 1 },
      { key: 'b_item', order: 2 },
    ]
  );
});

test('computeAnnapurnaBundleTotals and validateAnnapurnaBookingTotals handle family members, optional items, and tampering', () => {
  const cfg = createDefaultAnnapurnaServiceConfig({
    version: 3,
    bundledServices: [
      { key: 'rti_filing', label: 'RTI Filing', minutes: 15, locked: true, active: true, order: 1 },
      { key: 'cmo_complaint', label: 'CMO Complaint', minutes: 10, locked: true, active: true, order: 2 },
      { key: 'optional_sms', label: 'SMS Follow-up', minutes: 5, locked: false, active: true, order: 3 },
      { key: 'retired_step', label: 'Retired Step', minutes: 20, locked: true, active: false, order: 4 },
    ],
  });

  // Auto-attach all active (15 + 10 + 5 = 30) for 1 member
  const singleAuto = computeAnnapurnaBundleTotals({
    config: cfg,
    familyMemberCount: 1,
    baseSlotMinutes: 15,
  });
  assert.equal(singleAuto.minutesPerPerson, 30);
  assert.equal(singleAuto.totalMinutes, 30);
  assert.equal(singleAuto.totalSlots, 2);
  assert.equal(singleAuto.totalTasks, 3);

  // Uncheck optional item -> locked items (15 + 10 = 25) still included, 3 family members -> 75 min, 5 slots, 6 tasks
  const familyNoOptional = computeAnnapurnaBundleTotals({
    config: cfg,
    familyMemberCount: 3,
    selectedOptionalKeys: [],
    baseSlotMinutes: 15,
  });
  assert.equal(familyNoOptional.minutesPerPerson, 25);
  assert.equal(familyNoOptional.totalMinutes, 75);
  assert.equal(familyNoOptional.totalSlots, 5);
  assert.equal(familyNoOptional.totalTasks, 6);

  // Valid submission
  const okCheck = validateAnnapurnaBookingTotals({
    config: cfg,
    familyMemberCount: 3,
    selectedOptionalKeys: [],
    clientTotalMinutes: 75,
    clientTotalTasks: 6,
    clientMinutesPerPerson: 25,
    clientConfigVersion: 3,
    clientAppliedServiceKeys: ['rti_filing', 'cmo_complaint'],
    baseSlotMinutes: 15,
  });
  assert.equal(okCheck.ok, true);

  // Tampered totalMinutes / totalTasks / stale version / missing locked item
  const badCheck = validateAnnapurnaBookingTotals({
    config: cfg,
    familyMemberCount: 3,
    selectedOptionalKeys: [],
    clientTotalMinutes: 15,
    clientTotalTasks: 1,
    clientMinutesPerPerson: 5,
    clientConfigVersion: 2,
    clientAppliedServiceKeys: ['rti_filing'],
    baseSlotMinutes: 15,
  });
  assert.equal(badCheck.ok, false);
  assert.equal(badCheck.errors.length, 5);
});

test('End-to-end API: Admin Save & Sync increments version, logs audit trail, blocks non-Admin, guards bookings, and preserves old snapshots', async () => {
  const memDb = createMemoryFirestoreAdapter();
  setFirestoreTestAdapter(memDb.db);
  const { server, securityStore, erpStore } = buildTestEnvironment();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const adminSession = await performFourLayerLogin(
      baseUrl,
      securityStore,
      'MC2627110001',
      process.env.ADMIN_DEFAULT_PASSWORD || '8101352105'
    );
    const adminCookies = adminSession.cookies;
    const adminUser = adminSession.user;

    const staffAcc = await createTestUser(baseUrl, adminCookies, {
      role: 'STAFF',
      fullName: 'Bundle Operator',
      password: 'StaffBundleUser#2026',
    });
    const staffSession = await performFourLayerLogin(
      baseUrl,
      securityStore,
      staffAcc.userId,
      'StaffBundleUser#2026'
    );
    const staffCookies = staffSession.cookies;

    // Public read returns seeded v1 with 4 locked active defaults
    const pubV1 = await apiJson(
      baseUrl,
      'GET',
      `/api/public/service-configs/${ANNAPURNA_SERVICE_CONFIG_ID}`
    );
    assert.equal(pubV1.status, 200);
    assert.equal(pubV1.body.data.version, 1);
    assert.equal(pubV1.body.data.bundledServices.length, 4);

    // Non-Admin PUT blocked with 403
    const staffDenied = await apiJson(
      baseUrl,
      'PUT',
      '/api/annapurna/service-config',
      {
        bundledServices: createDefaultAnnapurnaBundledServices(),
      },
      staffCookies
    );
    assert.equal(staffDenied.status, 403);

    // Admin adds a new optional service, removes default MLA complaint, edits RTI minutes -> v2
    const v2Res = await apiJson(
      baseUrl,
      'PUT',
      '/api/annapurna/service-config',
      {
        departmentEmail: 'wcd.annapurna@wb.gov.in',
        linkedCaseTrackingRefs: ['WB-TRACK-101'],
        bundledServices: [
          { key: 'rti_filing', label: 'RTI Filing', minutes: 20, locked: true, active: true, order: 1 },
          { key: 'cmo_complaint', label: 'CMO Complaint', minutes: 10, locked: true, active: true, order: 2 },
          {
            key: 'cpgrams_complaint',
            label: 'CPGRAMS / Citizen Portal Complaint',
            minutes: 15,
            locked: true,
            active: true,
            order: 3,
          },
          {
            key: 'sms_ack_followup',
            label: 'SMS Acknowledgement Follow-up',
            minutes: 5,
            locked: false,
            active: true,
            order: 4,
          },
        ],
      },
      adminCookies
    );
    assert.equal(v2Res.status, 200);
    assert.equal(v2Res.body.data.version, 2);
    assert.equal(v2Res.body.data.departmentEmail, 'wcd.annapurna@wb.gov.in');
    assert.equal(v2Res.body.data.bundledServices.length, 4);

    // Audit log captured who, before, after, version
    const auditRes = await apiJson(
      baseUrl,
      'GET',
      '/api/annapurna/service-config/audit-logs',
      undefined,
      adminCookies
    );
    assert.equal(auditRes.status, 200);
    assert.ok(Array.isArray(auditRes.body.data) && auditRes.body.data.length >= 1);
    const latestAudit = auditRes.body.data[0];
    assert.equal(latestAudit.action, 'BUNDLE_CONFIG_UPDATED');
    assert.equal(latestAudit.who, adminUser.userId);
    assert.equal(latestAudit.version, 2);
    assert.equal(latestAudit.before.version, 1);
    assert.equal(latestAudit.after.version, 2);

    // Find an Annapurna service ID in ERP store
    const annapurnaSvc = erpStore.services.find((s) =>
      isAnnapurnaServiceCandidate({
        serviceId: s.serviceId,
        serviceCode: s.serviceCode,
        name: s.name,
      })
    );
    assert.ok(annapurnaSvc, 'Expected an Annapurna service in ERP services catalog');

    const dateStr = findNextWorkingDateIso(2);
    const slotsRes = await apiJson(
      baseUrl,
      'GET',
      `/api/appointments/slots?date=${dateStr}&serviceIds=${encodeURIComponent(annapurnaSvc!.serviceId)}&familyMemberCount=2`,
      undefined,
      adminCookies
    );
    assert.equal(slotsRes.status, 200);
    const availableSlot = slotsRes.body.data.slots.find((s: any) => s.status === 'AVAILABLE');
    assert.ok(availableSlot, 'Expected at least one available slot');

    // Tampered booking rejected with 422 ANNAPURNA_BUNDLE_MISMATCH
    const tamperedBook = await apiJson(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        customerName: 'Test Beneficiary',
        mobile: '9830011223',
        serviceIds: [annapurnaSvc!.serviceId],
        appointmentDate: dateStr,
        slotStartTime: availableSlot.slotStartTime,
        familyMemberCount: 2,
        configVersion: 2,
        totalMinutes: 15, // Wrong! Expected (20+10+15+5)*2 = 100
        totalTasks: 8,
        appliedMinutesPerPerson: 50,
      },
      adminCookies
    );
    assert.equal(tamperedBook.status, 422);
    assert.equal(tamperedBook.body.data?.code, 'ANNAPURNA_BUNDLE_MISMATCH');

    // Valid booking with familyMemberCount=2 and optional item unchecked -> (20+10+15)*2 = 90 min, 6 tasks
    const validBook = await apiJson(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        customerName: 'Test Beneficiary',
        mobile: '9830011223',
        serviceIds: [annapurnaSvc!.serviceId],
        appointmentDate: dateStr,
        slotStartTime: availableSlot.slotStartTime,
        familyMemberCount: 2,
        selectedOptionalBundleKeys: [],
        configVersion: 2,
        appliedMinutesPerPerson: 45,
        totalMinutes: 90,
        totalTasks: 6,
        appliedServiceKeys: ['rti_filing', 'cmo_complaint', 'cpgrams_complaint'],
      },
      adminCookies
    );
    assert.equal(
      validBook.status,
      201,
      `Expected 201 for valid booking, got ${validBook.status}: ${JSON.stringify(validBook.body)}`
    );
    const booked = validBook.body.data.appointment || validBook.body.data;
    assert.equal(booked.configVersion, 2);
    assert.equal(booked.appliedMinutesPerPerson, 45);
    assert.equal(booked.totalMinutes, 90);
    assert.equal(booked.totalTasks, 6);
    assert.equal(booked.appliedServices.length, 3);

    // Admin bumps config to v3 (changes RTI minutes to 30)
    const v3Res = await apiJson(
      baseUrl,
      'PUT',
      '/api/annapurna/service-config',
      {
        departmentEmail: 'wcd.annapurna@wb.gov.in',
        bundledServices: [
          { key: 'rti_filing', label: 'RTI Filing', minutes: 30, locked: true, active: true, order: 1 },
          { key: 'cmo_complaint', label: 'CMO Complaint', minutes: 10, locked: true, active: true, order: 2 },
        ],
      },
      adminCookies
    );
    assert.equal(v3Res.status, 200);
    assert.equal(v3Res.body.data.version, 3);

    // Existing booking record snapshot must remain frozen at v2 / 45m per person / 90 total min
    const storedAppt = erpStore.appointments.find((a) => a.appointmentId === booked.appointmentId);
    assert.ok(storedAppt);
    assert.equal(storedAppt!.configVersion, 2);
    assert.equal(storedAppt!.appliedMinutesPerPerson, 45);
    assert.equal(storedAppt!.totalMinutes, 90);
    assert.equal(storedAppt!.appliedServices?.length, 3);
  } finally {
    setFirestoreTestAdapter(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
