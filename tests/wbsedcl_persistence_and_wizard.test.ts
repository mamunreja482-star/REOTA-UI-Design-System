import assert from 'node:assert/strict';
import test from 'node:test';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { createApp } from '../server/app.js';
import { resolveDomainsForApiPath } from '../server/firestoreRepo.js';
import {
  WBSEDCL_SERVICE_ID,
  computeWbsedclPricing,
  validateWbsedclFormFields,
} from '../shared/wbsedclConfig.js';
import {
  enqueueApplicationSubmission,
  isOfflineOrTransientSyncError,
  loadApplicationSyncQueue,
  replayApplicationSyncQueue,
} from '../frontend/services/wbsedclSyncQueue.js';
import { performFourLayerLogin } from './testAuthHelper.js';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
  };
}

async function reqJson(
  baseUrl: string,
  path: string,
  opts: {
    method?: string;
    cookies?: Record<string, string>;
    csrfToken?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
) {
  const cookieHeader = opts.cookies
    ? Object.entries(opts.cookies)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ')
    : '';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(opts.csrfToken ? { 'X-CSRF-Token': opts.csrfToken } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, body: json };
}

test('WBSEDCL schema is permanently attached to MCS-2026-27-000328 across snapshot export & hydrate', () => {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);

  const svc = erp.services.find((s) => s.serviceId === WBSEDCL_SERVICE_ID);
  assert.ok(svc, 'MCS-2026-27-000328 should exist in catalog');
  const activeVer = svc.formVersions.find((v) => v.versionNo === svc.currentFormVersion);
  assert.ok(activeVer, 'Active form version must exist');
  const keys = activeVer.fields.map((f) => f.fieldKey);
  for (const requiredKey of [
    'consumerId',
    'installationNo',
    'erpCustomerId',
    'billDate',
    'installmentId',
    'billAmount',
  ]) {
    assert.ok(keys.includes(requiredKey), `Missing WBSEDCL field ${requiredKey}`);
  }

  // Export and re-hydrate into fresh store (simulates reload/cold start)
  const erpSnap = erp.exportSnapshot();
  const p3Snap = p3.exportSnapshot();
  const sec2 = new SecurityStore();
  const p3b = new Phase03Store(sec2);
  p3b.hydrateSnapshot(p3Snap);
  const erpb = new ErpStore(sec2, p3b);
  erpb.hydrateSnapshot(erpSnap);

  const svc2 = erpb.services.find((s) => s.serviceId === WBSEDCL_SERVICE_ID);
  assert.ok(svc2);
  const ver2 = svc2.formVersions.find((v) => v.versionNo === svc2.currentFormVersion);
  assert.ok(ver2);
  assert.deepEqual(
    ver2.fields.map((f) => f.fieldKey),
    keys
  );
});

test('WBSEDCL overflow rule (₹10 per ₹1,000 or part thereof) & validation rules', () => {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const cfg = p3.wbsedclSlabConfig;

  // Within SLAB-4 (3500-10000 -> ₹40)
  const inside = computeWbsedclPricing(cfg, 10000);
  assert.equal(inside.serviceCharge, 40);
  assert.equal(inside.receiptCharge, 5);
  assert.equal(inside.netPayable, 10045);
  assert.equal(inside.overflowApplied, false);

  // ₹10,001 -> 1 extra step (+₹10) -> ₹50 service + ₹5 receipt = ₹10,056
  const over1 = computeWbsedclPricing(cfg, 10001);
  assert.equal(over1.overflowApplied, true);
  assert.equal(over1.overflowSteps, 1);
  assert.equal(over1.overflowAmount, 10);
  assert.equal(over1.serviceCharge, 50);
  assert.equal(over1.netPayable, 10056);

  // ₹12,500 -> ceil(2500/1000)=3 steps (+₹30) -> ₹70 service + ₹5 receipt = ₹12,575
  const over3 = computeWbsedclPricing(cfg, 12500);
  assert.equal(over3.overflowSteps, 3);
  assert.equal(over3.serviceCharge, 70);
  assert.equal(over3.netPayable, 12575);

  // Validation: 9-digit consumerId required on submit, optional 8-digit installationNo
  const bad = validateWbsedclFormFields(
    { consumerId: '12345', installationNo: '123', billDate: '2026-12-20', installmentId: 'B1', billAmount: '500' },
    true
  );
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.consumerId);
  assert.ok(bad.errors.installationNo);

  const okDraft = validateWbsedclFormFields({ consumerId: '123456789' }, false);
  assert.equal(okDraft.valid, true);
});

test('Master Settings slab updates persist version history & never alter locked submitted snapshots', async () => {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);
  const app = createApp(sec, { phase03Store: p3, erpStore: erp, enableRateLimit: false });
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminLogin = await performFourLayerLogin(baseUrl, sec, 'MC2627110001', '8101352105');
    const cookies = adminLogin.cookies;
    const csrfToken = adminLogin.cookies.mun_csrf || adminLogin.verifyData?.csrfToken || '';

    // Firestore domain mapping check
    assert.deepEqual(resolveDomainsForApiPath('PUT', '/api/wbsedcl/config'), [
      'phase03',
      'erp',
      'phase08',
    ]);

    // Ensure a valid MCC customer exists
    const custRes = await reqJson(baseUrl, '/api/erp/customers', {
      method: 'POST',
      cookies,
      csrfToken,
      body: {
        fullName: 'WBSEDCL Test Customer',
        fatherOrHusbandName: 'Test Father',
        dob: '1990-01-01',
        gender: 'Male',
        mobile: '9876543210',
        village: 'Domkal',
        postOffice: 'Domkal',
        policeStation: 'Domkal',
        district: 'Murshidabad',
        pinCode: '742303',
        presentAddress: 'Domkal, Murshidabad',
      },
    });
    assert.ok(custRes.status === 200 || custRes.status === 201, `Customer create failed: ${JSON.stringify(custRes.body)}`);
    const customerId = custRes.body.data.customerId as string;
    assert.ok(customerId.startsWith('MCC-') || customerId.startsWith('MC-CU-'));

    // Submit a WBSEDCL application under v1 slabs (bill ₹12,500 -> svc ₹70 + rcpt ₹5 = ₹12,575)
    const submitRes = await reqJson(baseUrl, '/api/erp/applications', {
      method: 'POST',
      cookies,
      csrfToken,
      headers: { 'Idempotency-Key': 'wb-test-submit-1' },
      body: {
        customerId,
        serviceId: WBSEDCL_SERVICE_ID,
        submitMode: 'Submitted',
        formData: {
          consumerId: '123456789',
          installationNo: '12345678',
          erpCustomerId: customerId,
          billDate: '2026-12-20',
          installmentId: 'INST-2026-001',
          billAmount: 12500,
          applicant_name: 'WBSEDCL Test Customer',
          applicant_mobile: '9876543210',
          service_notes: 'First bill test',
        },
        initialPayment: {
          amount: 12575,
          paymentMethod: 'Cash',
        },
      },
    });
    assert.equal(submitRes.status, 201, `App submit failed: ${JSON.stringify(submitRes.body)}`);
    const createdApp = submitRes.body.data;
    assert.equal(createdApp.wbsedclSnapshot.locked, true);
    assert.equal(createdApp.wbsedclSnapshot.slabConfigVersion, 1);
    assert.equal(createdApp.wbsedclSnapshot.serviceCharge, 70);
    assert.equal(createdApp.wbsedclSnapshot.receiptCharge, 5);
    assert.equal(createdApp.wbsedclSnapshot.netPayable, 12575);
    assert.ok(String(createdApp.wbsedclSnapshot.receiptNo || '').startsWith('MCR-'));

    const originalSnapshot = { ...createdApp.wbsedclSnapshot };

    // Now edit Master Settings slabs to v2 with higher charges & ₹20/₹1000 overflow + ₹10 receipt charge
    const updateRes = await reqJson(baseUrl, '/api/wbsedcl/config', {
      method: 'PUT',
      cookies,
      csrfToken,
      body: {
        slabs: p3.wbsedclSlabConfig.slabs.map((s) => ({ ...s, charge: s.charge + 15 })),
        overflowRule: { stepAmount: 1000, chargePerStep: 20 },
        receiptCharge: 10,
        effectiveDate: '2027-01-01',
        reason: 'Revised WBSEDCL tariff FY 2027',
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.data.config.currentVersion, 2);
    assert.equal(updateRes.body.data.history.length, 2);
    assert.equal(updateRes.body.data.history[0].effectiveDate, '2027-01-01');

    // Fetch past submitted application -> snapshot MUST be unchanged!
    const getAppRes = await reqJson(baseUrl, `/api/erp/applications/${createdApp.applicationNo}`, { cookies, csrfToken });
    assert.equal(getAppRes.status, 200);
    const reloadedSnap =
      getAppRes.body.data.wbsedclSnapshot ??
      getAppRes.body.data.application?.wbsedclSnapshot;
    assert.ok(reloadedSnap, `Missing wbsedclSnapshot in response: ${JSON.stringify(Object.keys(getAppRes.body.data || {}))}`);
    assert.equal(reloadedSnap.slabConfigVersion, originalSnapshot.slabConfigVersion);
    assert.equal(reloadedSnap.serviceCharge, originalSnapshot.serviceCharge);
    assert.equal(reloadedSnap.receiptCharge, originalSnapshot.receiptCharge);
    assert.equal(reloadedSnap.netPayable, originalSnapshot.netPayable);
    assert.equal(reloadedSnap.receiptNo, originalSnapshot.receiptNo);

    // Attempt to mutate billAmount after submission -> rejected with 409
    const tamperRes = await reqJson(baseUrl, `/api/erp/applications/${createdApp.applicationNo}/form-data`, {
      method: 'PUT',
      cookies,
      csrfToken,
      body: {
        formData: {
          ...createdApp.formData,
          billAmount: 500,
        },
      },
    });
    assert.equal(tamperRes.status, 409);

    // Verify audit logs written in both erp.activities & phase03.settingsHistory
    assert.ok(erp.activities.some((a) => a.action === 'WBSEDCL_APPLICATION_SUBMITTED'));
    assert.ok(erp.activities.some((a) => a.action === 'WBSEDCL_SLAB_CONFIG_UPDATE'));
    assert.ok(p3.settingsHistory.some((h) => h.settingModule === 'WBSEDCL Bill Payment'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Safe offline/404 sync queue strips secrets and replays idempotently FIFO', async () => {
  const storage = createMemoryStorage();
  assert.equal(isOfflineOrTransientSyncError(Object.assign(new Error('Not Found'), { status: 404 })), true);
  assert.equal(isOfflineOrTransientSyncError(new Error('Failed to fetch')), true);
  assert.equal(isOfflineOrTransientSyncError(Object.assign(new Error('Validation failed'), { status: 422 })), false);

  enqueueApplicationSubmission(
    {
      idempotencyKey: 'idem-wb-1',
      customerId: 'MCC-2026-27-000001',
      customerName: 'Offline Customer',
      serviceId: WBSEDCL_SERVICE_ID,
      submitMode: 'Draft',
      payload: {
        customerId: 'MCC-2026-27-000001',
        serviceId: WBSEDCL_SERVICE_ID,
        token: 'SECRET-MUST-BE-STRIPPED',
        aadhaar: '123456789012',
        formData: { consumerId: '123456789' },
      },
    },
    storage
  );

  const loaded = loadApplicationSyncQueue(storage);
  assert.equal(loaded.length, 1);
  assert.equal('token' in loaded[0].payload, false);
  assert.equal('aadhaar' in loaded[0].payload, false);

  const seenKeys: string[] = [];
  const replay = await replayApplicationSyncQueue(async (item) => {
    seenKeys.push(item.idempotencyKey);
    return { applicationNo: 'MCA-2026-27-000099' } as any;
  }, storage);

  assert.deepEqual(seenKeys, ['idem-wb-1']);
  assert.equal(replay.synced.length, 1);
  assert.equal(replay.remaining.length, 0);
  assert.equal(loadApplicationSyncQueue(storage).length, 0);
});
