import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { ErpStore } from '../server/erpStore.js';
import { setFirestoreTestAdapter } from '../server/firebaseAdminDb.js';
import { registerLpgRoutes } from '../server/lpgRoutes.js';
import { LpgStore } from '../server/lpgStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { createFirestoreReferenceAdapter } from '../server/referenceFirestoreAdapter.js';
import { SecurityStore } from '../server/securityStore.js';
import {
  LEGACY_PREFIX_SET,
  REF_PREFIX_REGISTRY,
  parseUniversalRef,
} from '../shared/referenceRegistry.js';
import {
  THERMAL_PAGE_HEIGHT_MM,
  THERMAL_PAGE_WIDTH_MM,
  planThermalSlipPages,
} from '../shared/thermalSlipPlanner.js';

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
    delete: async () => {
      store.delete(path);
    },
  });
  const makeColRef = (colPath: string) => {
    const q: any = {
      path: colPath,
      doc: (id?: string) =>
        makeDocRef(`${colPath}/${id || `auto_${Math.random().toString(36).slice(2, 10)}`}`),
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      get: async () => ({ empty: true, size: 0, docs: [], forEach: () => {} }),
    };
    return q;
  };
  const db = {
    collection: (name: string) => makeColRef(name),
    doc: (path: string) => makeDocRef(path),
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

test('Thermal 58x100mm — 8 services fit via compact spacing + smaller QR (zero dropped items, partial payment preserved)', () => {
  const items = [
    { key: '1', label: 'Aadhaar Update', amount: 100 },
    { key: '2', label: 'PAN Card Print', amount: 150 },
    { key: '3', label: 'Voter ID Form', amount: 80 },
    { key: '4', label: 'Income Certificate', amount: 120 },
    { key: '5', label: 'Ration Card Link', amount: 60 },
    { key: '6', label: 'Passport Photo', amount: 50 },
    { key: '7', label: 'Lamination A4', amount: 40 },
    { key: '8', label: 'Color Printout', amount: 30 },
  ];

  const plan = planThermalSlipPages({
    items,
    customerName: 'Rahul Das',
    hasDiscount: false,
  });

  assert.equal(plan.pageWidthMm, THERMAL_PAGE_WIDTH_MM);
  assert.equal(plan.pageHeightMm, THERMAL_PAGE_HEIGHT_MM);
  assert.equal(plan.density, 'compact', 'Expected 8 services to trigger compact spacing first');
  assert.equal(plan.qrSizeMm, 13, 'Expected smaller 13mm QR in compact mode');
  const flatItems = plan.pages.flatMap((p) => p.items);
  assert.equal(flatItems.length, 8, 'ALL 8 services must print with zero silent cut-off');
  const last = plan.pages[plan.pages.length - 1];
  assert.equal(last.showTotals, true);
  assert.equal(last.showQr, true);
  assert.ok(last.estimatedHeightMm <= plan.printableHeightMm);
});

test('Thermal 58x100mm — 8 long Bengali services + partial payment paginate cleanly across multiple 100mm slips', () => {
  const bengaliItems = [
    { key: 'b1', label: 'আধার কার্ড ঠিকানা ও মোবাইল নম্বর সংশোধন সেবা', qty: 1, amount: 100 },
    { key: 'b2', label: 'প্যান কার্ড নতুন আবেদন ও পিভিসি কার্ড প্রিন্ট', qty: 2, amount: 300 },
    { key: 'b3', label: 'ভোটার পরিচয়পত্র সংশোধন ও ডিজিটাল ডাউনলোড', qty: 1, amount: 80 },
    { key: 'b4', label: 'আয় ও স্থায়ী বাসিন্দার সরকারি শংসাপত্র আবেদন', qty: 1, amount: 120 },
    { key: 'b5', label: 'রেশন কার্ড পরিবারের সদস্য সংযোজন ও আধার লিংক', qty: 1, amount: 90 },
    { key: 'b6', label: 'কৃষক বন্ধু ও পিএম কিষান ই-কেওয়াইসি নবায়ন', qty: 1, amount: 100 },
    { key: 'b7', label: 'পাসপোর্ট সাইজ ছবি ও জরুরি লেমিনেশন কাজ', qty: 1, amount: 60 },
    { key: 'b8', label: 'অন্নপূর্ণা যোজনা অভিযোগ নিবন্ধন ও আরটিআই ফাইলিং', qty: 1, amount: 150 },
  ];

  const plan = planThermalSlipPages({
    items: bengaliItems,
    customerName: 'মোহাম্মদ মিজানুর রহমান চৌধুরী (মামুদপুর, ডোমকল)',
    secondaryRef: 'App: MC-AP-000000042 · Rcpt: MC-RC-000000019',
    extraMetaLines: ['Token: T-014'],
    hasDiscount: true,
  });

  assert.equal(plan.density, 'compact');
  assert.ok(
    plan.pages.length >= 2,
    `Expected long Bengali 8-service invoice to span >=2 slips (got ${plan.pages.length})`
  );
  const flatItems = plan.pages.flatMap((p) => p.items);
  assert.deepEqual(
    flatItems.map((i) => i.key),
    bengaliItems.map((i) => i.key),
    'Every single Bengali service must be preserved across slips'
  );
  for (const page of plan.pages) {
    assert.ok(
      page.estimatedHeightMm <= plan.printableHeightMm,
      `Slip ${page.pageIndex}/${page.totalPages} exceeds 96mm printable height (${page.estimatedHeightMm}mm)`
    );
  }
  const finalSlip = plan.pages[plan.pages.length - 1];
  assert.equal(finalSlip.showTotals, true, 'Total, Paid, and Balance Due must print on final slip');
  assert.equal(finalSlip.showQr, true, 'QR must always print on final slip');
  assert.equal(finalSlip.qrSizeMm, 13);
});

test('Thermal 58x100mm — 4-member family booking with long Bengali names preserves every member, Token, Totals & QR', () => {
  const familyMembers = [
    {
      key: 'MC-AN-000000001-M1',
      label: 'M1: শ্রীমতি ফাতেমা খাতুন মণ্ডল (Self)',
      sublabel: 'MC-AN-000000001-M1 · Annapurna Yojana Case Registration · 10:00 AM - 10:10 AM',
    },
    {
      key: 'MC-AN-000000001-M2',
      label: 'M2: মোহাম্মদ আব্দুর রহিম মণ্ডল (Spouse)',
      sublabel: 'MC-AN-000000001-M2 · Annapurna Yojana Case Registration · 10:10 AM - 10:20 AM',
    },
    {
      key: 'MC-AN-000000001-M3',
      label: 'M3: তাসলিমা সুলতানা খাতুন (Daughter)',
      sublabel: 'MC-AN-000000001-M3 · Annapurna Yojana Case Registration · 10:20 AM - 10:30 AM',
    },
    {
      key: 'MC-AN-000000001-M4',
      label: 'M4: রফিকুল ইসলাম মণ্ডল (Son)',
      sublabel: 'MC-AN-000000001-M4 · Annapurna Yojana Case Registration · 10:30 AM - 10:40 AM',
    },
  ];

  const plan = planThermalSlipPages({
    items: familyMembers,
    customerName: 'শ্রীমতি ফাতেমা খাতুন মণ্ডল',
    extraMetaLines: ['4 Members · 16 Tasks · 200m'],
    hasDiscount: true, // includes Paid + Balance Due rows (partial payment)
  });

  const flat = plan.pages.flatMap((p) => p.items);
  assert.deepEqual(
    flat.map((m) => m.key),
    familyMembers.map((m) => m.key),
    'All 4 family members & subCaseIds must print with zero silent cut-off'
  );
  const last = plan.pages[plan.pages.length - 1];
  assert.equal(last.showTotals, true);
  assert.equal(last.showQr, true);
  assert.ok(last.estimatedHeightMm <= plan.printableHeightMm);
});

test('LPG Universal Reference MC-LP-000000001 — prefix registry, zero wasted serials on 404, and legacy LPG- searchable', async () => {
  const lpEntry = REF_PREFIX_REGISTRY.find((e) => e.prefix === 'LP');
  assert.ok(lpEntry, 'Expected LP prefix in REF_PREFIX_REGISTRY');
  assert.equal(lpEntry!.recordType, 'LPG_BOOKING');
  assert.equal(lpEntry!.legacyPrefix, 'LPG');
  assert.equal(lpEntry!.useNewReference, true);
  assert.equal(LEGACY_PREFIX_SET.has('LPG'), true, 'Legacy LPG prefix must be frozen');
  assert.equal(parseUniversalRef('LPG-2026-27-000007'), null);
  assert.equal(parseUniversalRef('MC-LP-000000001')?.prefix, 'LP');

  const memDb = createMemoryFirestoreAdapter();
  setFirestoreTestAdapter(memDb.db);

  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  phase03Store.docSequence.universal.setFirestoreAdapter(
    createFirestoreReferenceAdapter(() => memDb.db)
  );
  const erpStore = new ErpStore(securityStore, phase03Store);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mun-lpg-ref-test-'));
  const lpgStore = new LpgStore({
    persistencePath: path.join(tmpDir, 'lpg-store.json'),
    enableFirestoreSync: false,
  });

  const app = express();
  app.use(express.json());
  const fakeAuth: express.RequestHandler = (req, _res, next) => {
    (req as any).authUser = {
      userId: 'MC2627110001',
      fullName: 'Admin Tester',
      role: 'ADMIN',
      email: 'admin@test.local',
    };
    next();
  };
  registerLpgRoutes(app, lpgStore, erpStore, fakeAuth, phase03Store);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const reqJson = async (method: string, route: string, body?: unknown) => {
      const res = await fetch(`${baseUrl}${route}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: (await res.json()) as any };
    };

    let cust = erpStore.customers[0];
    if (!cust) {
      cust = {
        customerId: 'MC-CU-000000001',
        referenceNo: 'MC-CU-000000001',
        fullName: 'Test LPG Customer',
        name: 'Test LPG Customer',
        mobile: '9830012345',
        status: 'Active',
        consents: [],
      } as any;
      erpStore.customers.push(cust);
    }
    const connRes = await reqJson('POST', '/api/v1/lpg/connections', {
      customerId: cust.customerId,
      consumerNumber: 'CONS-000123',
      lpgId: '12345678901234567',
      connectionType: 'Domestic 14.2 kg',
      category: 'General',
    });
    assert.equal(connRes.status, 201, JSON.stringify(connRes.json));
    const connectionId = connRes.json.data.connectionId;

    // 1. Seed a legacy LPG-2026-27- booking directly (without universalRef)
    const legacyBooking = lpgStore.createBooking(
      {
        connectionId,
        customerId: cust.customerId,
        cylinderType: '14.2 kg Domestic',
        bookingDate: '2026-06-15',
        status: 'Booked',
        cylinderAmount: 900,
        serviceFee: 20,
        paymentMode: 'Cash',
      },
      'Legacy Operator',
      'STAFF'
    );
    assert.match(legacyBooking.internalErpRef, /^LPG-\d{4}-\d{2}-\d{6}$/);

    // 2. Bad connectionId must return 404 WITHOUT wasting an LP serial
    const bad = await reqJson('POST', '/api/v1/lpg/bookings', {
      connectionId: 'NO-SUCH-CONNECTION',
      customerId: cust.customerId,
      cylinderAmount: 900,
    });
    assert.equal(bad.status, 404);
    assert.equal(memDb.store.get('ref_counters/LP'), undefined);

    // 3. Valid booking gets MC-LP-000000001
    const bk1 = await reqJson('POST', '/api/v1/lpg/bookings', {
      connectionId,
      customerId: cust.customerId,
      cylinderType: '14.2 kg Domestic',
      status: 'Booked',
      cylinderAmount: 900,
      serviceFee: 25,
      paymentMode: 'UPI',
    });
    assert.equal(bk1.status, 201, JSON.stringify(bk1.json));
    assert.equal(bk1.json.data.internalErpRef, 'MC-LP-000000001');
    const lpCounter = memDb.store.get('ref_counters/LP') as { lastSerial?: string } | undefined;
    assert.equal(lpCounter?.lastSerial, '1');

    // 4. Dual-format search finds BOTH legacy LPG- and new MC-LP- bookings
    const searchNew = await reqJson(
      'GET',
      `/api/v1/lpg/bookings?q=${encodeURIComponent('MC-LP-000000001')}`
    );
    assert.equal(searchNew.status, 200);
    assert.equal(searchNew.json.data.length, 1);
    assert.equal(searchNew.json.data[0].internalErpRef, 'MC-LP-000000001');

    const searchLegacy = await reqJson(
      'GET',
      `/api/v1/lpg/bookings?q=${encodeURIComponent(legacyBooking.internalErpRef)}`
    );
    assert.equal(searchLegacy.status, 200);
    assert.equal(searchLegacy.json.data.length, 1);
    assert.equal(searchLegacy.json.data[0].internalErpRef, legacyBooking.internalErpRef);
  } finally {
    setFirestoreTestAdapter(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
