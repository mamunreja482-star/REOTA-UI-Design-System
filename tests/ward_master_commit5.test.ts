import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.js';
import { hashPassword } from '../server/crypto.js';
import { ErpStore } from '../server/erpStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';
import { getWardDropdownOptions } from '../frontend/services/blockMunicipalityApi.js';
import { performFourLayerLogin, seedLegacyTestUser } from './testAuthHelper.js';

const ROOT = process.cwd();
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
}

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  cookies: Record<string, string>,
  body?: unknown
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      Cookie: cookieHeader(cookies),
      'X-CSRF-Token': cookies.mun_csrf || '',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

async function startTestServer() {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAppEnv = process.env.APP_ENV;
  const prevAllowSandbox = process.env.ALLOW_SANDBOX_OTP;
  process.env.NODE_ENV = 'test';
  process.env.APP_ENV = 'test';
  process.env.ALLOW_SANDBOX_OTP = 'true';

  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store(securityStore);
  const erpStore = new ErpStore(securityStore, phase03Store);
  const app = createApp(securityStore, {
    enableRateLimit: false,
    phase03Store,
    erpStore,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    securityStore,
    phase03Store,
    erpStore,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      process.env.NODE_ENV = prevNodeEnv;
      process.env.APP_ENV = prevAppEnv;
      process.env.ALLOW_SANDBOX_OTP = prevAllowSandbox;
    },
  };
}

test('C5-1: GET /api/master-settings/wards does not inject hardcoded 1..21 wards and seed-domkal returns 410', async () => {
  const srv = await startTestServer();
  try {
    const rootAdmin = srv.securityStore.users.find((u) => u.role === 'ADMIN' && u.isMasterAdmin);
    assert.ok(rootAdmin, 'Expected designated Root ADMIN user');
    const adminPwd = 'WardMasterTest@2026!';
    rootAdmin.passwordHash = hashPassword(adminPwd);
    const adminLogin = await performFourLayerLogin(
      srv.baseUrl,
      srv.securityStore,
      rootAdmin.userId,
      adminPwd
    );

    // Ensure store starts empty (no hardcoded list)
    assert.equal(srv.phase03Store.wardMaster.length, 0);
    srv.phase03Store.ensureDomkalWardsSeeded();
    assert.equal(srv.phase03Store.wardMaster.length, 0);

    const listRes = await reqJson(srv.baseUrl, 'GET', '/api/master-settings/wards', adminLogin.cookies);
    assert.equal(listRes.status, 200);
    assert.deepEqual(listRes.body?.data, []);

    const seedRes = await reqJson(
      srv.baseUrl,
      'POST',
      '/api/master-settings/block-municipalities/BM-0005/wards/seed-domkal',
      adminLogin.cookies,
      {}
    );
    assert.equal(seedRes.status, 410);
    assert.equal(srv.phase03Store.wardMaster.length, 0);
  } finally {
    await srv.close();
  }
});

test('C5-2: Active/Inactive Ward Master lifecycle, audit logs, RBAC, and old customer preservation', async () => {
  const srv = await startTestServer();
  try {
    // Seed an existing legacy ward and linked customer to verify old data is preserved
    const legacyWard = {
      wardId: 'WARD-BM-0005-07-LEGACY',
      municipalityId: 'BM-0005',
      wardNo: 7,
      wardName: 'Station Para',
      status: 'Active' as const,
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
      updatedBy: 'SYSTEM',
    };
    srv.phase03Store.wardMaster.push(legacyWard);
    srv.phase03Store.wardMasterSeeded = true;

    const legacyCustomer = {
      customerId: 'MCC-LEGACY-01',
      fullName: 'Existing Citizen',
      careOf: 'Test Guardian',
      mobile: '9876543201',
      village: 'Domkal',
      areaType: 'Urban',
      blockMunicipalityId: 'BM-0005',
      blockMunicipality: 'Domkal Municipality',
      wardId: legacyWard.wardId,
      wardNo: 'Ward 7 (Station Para)',
      district: 'Murshidabad',
      pinCode: '742303',
      status: 'Active',
      contactHistory: [],
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
    };
    srv.erpStore.customers.push(legacyCustomer as any);

    // Unauthenticated blocked
    const unauthRes = await fetch(`${srv.baseUrl}/api/master-settings/wards`);
    assert.equal(unauthRes.status, 401);

    // Non-admin blocked from write & audit endpoints
    const staff = seedLegacyTestUser(srv.securityStore, { role: 'STAFF' });
    const staffLogin = await performFourLayerLogin(
      srv.baseUrl,
      srv.securityStore,
      staff.userId,
      staff.password
    );
    assert.equal(
      (await reqJson(srv.baseUrl, 'POST', '/api/master-settings/wards', staffLogin.cookies, {
        municipalityId: 'BM-0005',
        wardNo: 9,
        wardName: 'Market Road',
        status: 'Active',
      })).status,
      403
    );
    assert.equal(
      (await reqJson(
        srv.baseUrl,
        'PATCH',
        `/api/master-settings/wards/${legacyWard.wardId}/status`,
        staffLogin.cookies,
        { status: 'Inactive' }
      )).status,
      403
    );
    assert.equal(
      (await reqJson(srv.baseUrl, 'GET', '/api/master-settings/wards/audit-logs', staffLogin.cookies))
        .status,
      403
    );

    // Root ADMIN login
    const rootAdmin = srv.securityStore.users.find((u) => u.role === 'ADMIN' && u.isMasterAdmin);
    assert.ok(rootAdmin);
    const adminPwd = 'WardAdminTest@2026!';
    rootAdmin.passwordHash = hashPassword(adminPwd);
    const adminLogin = await performFourLayerLogin(
      srv.baseUrl,
      srv.securityStore,
      rootAdmin.userId,
      adminPwd
    );

    // Create active ward via POST /api/master-settings/wards
    const createActive = await reqJson(srv.baseUrl, 'POST', '/api/master-settings/wards', adminLogin.cookies, {
      municipalityId: 'BM-0005',
      wardNo: 12,
      wardName: 'College Road',
      status: 'Active',
    });
    assert.equal(createActive.status, 201);
    assert.equal(createActive.body?.data?.status, 'Active');

    // Create inactive ward directly
    const createInactive = await reqJson(srv.baseUrl, 'POST', '/api/master-settings/wards', adminLogin.cookies, {
      municipalityId: 'BM-0005',
      wardNo: 15,
      wardName: 'Old Bazar',
      status: 'Inactive',
    });
    assert.equal(createInactive.status, 201);
    assert.equal(createInactive.body?.data?.status, 'Inactive');

    // Deactivate referenced legacy ward via PATCH /status (must succeed, NOT 422, and NOT delete)
    const deactivateRes = await reqJson(
      srv.baseUrl,
      'PATCH',
      `/api/master-settings/wards/${legacyWard.wardId}/status`,
      adminLogin.cookies,
      { status: 'Inactive' }
    );
    assert.equal(deactivateRes.status, 200);
    assert.equal(deactivateRes.body?.data?.status, 'Inactive');

    // Old customer record remains intact and unchanged
    const preservedCustomer = srv.erpStore.customers.find((c) => c.customerId === 'MCC-LEGACY-01');
    assert.ok(preservedCustomer);
    assert.equal(preservedCustomer.wardId, legacyWard.wardId);
    assert.equal(preservedCustomer.wardNo, 'Ward 7 (Station Para)');

    // Old ward still exists in master list (no deletion) and status query filter works
    const activeOnly = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/master-settings/wards?municipalityId=BM-0005&status=Active',
      adminLogin.cookies
    );
    assert.equal(activeOnly.status, 200);
    assert.deepEqual(
      activeOnly.body?.data?.map((w: any) => w.wardNo),
      [12]
    );

    const inactiveOnly = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/master-settings/wards?municipalityId=BM-0005&status=Inactive',
      adminLogin.cookies
    );
    assert.equal(inactiveOnly.status, 200);
    assert.deepEqual(
      inactiveOnly.body?.data?.map((w: any) => w.wardNo),
      [7, 15]
    );

    // Dropdown helper: new customer sees only Active wards; existing customer keeps inactive ward labeled (inactive)
    const allWards = srv.phase03Store.wardMaster;
    const newCustOpts = getWardDropdownOptions(allWards, 'BM-0005', null);
    assert.deepEqual(
      newCustOpts.map((o) => o.wardNo),
      ['12']
    );
    const oldCustOpts = getWardDropdownOptions(allWards, 'BM-0005', {
      wardId: legacyWard.wardId,
      wardNo: 'Ward 7 (Station Para)',
    });
    assert.deepEqual(
      oldCustOpts.map((o) => o.wardNo),
      ['12', '7']
    );
    assert.match(oldCustOpts[1].label, /\(inactive\)/i);

    // Audit log endpoint exists and records WARD_ADD + WARD_DEACTIVATE
    const auditRes = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/master-settings/wards/audit-logs',
      adminLogin.cookies
    );
    assert.equal(auditRes.status, 200);
    const actions = (auditRes.body?.data || []).map((a: any) => a.action);
    assert.ok(actions.includes('WARD_ADD'));
    assert.ok(actions.includes('WARD_DEACTIVATE'));

    // Customer create rejects inactive ward even when passed as formatted string "Ward 7"
    const badCreateByLabel = await reqJson(srv.baseUrl, 'POST', '/api/erp/customers', adminLogin.cookies, {
      fullName: 'New Citizen',
      careOf: 'Guardian',
      mobile: '9876543299',
      areaType: 'Urban',
      blockMunicipalityId: 'BM-0005',
      wardNo: 'Ward 7 (Station Para)',
      village: 'Domkal',
      district: 'Murshidabad',
      pinCode: '742303',
    });
    assert.equal(badCreateByLabel.status, 422);
    assert.ok(badCreateByLabel.body?.data?.ward || badCreateByLabel.body?.error?.details?.ward || JSON.stringify(badCreateByLabel.body).includes('inactive'));

    // PUT ward allows editing wardName/status without blocking on existing customer references
    const editRes = await reqJson(
      srv.baseUrl,
      'PUT',
      `/api/master-settings/wards/${legacyWard.wardId}`,
      adminLogin.cookies,
      {
        municipalityId: 'BM-0005',
        wardNo: 7,
        wardName: 'Station Para East',
        status: 'Inactive',
      }
    );
    assert.equal(editRes.status, 200);
    assert.equal(editRes.body?.data?.wardName, 'Station Para East');
    assert.equal(editRes.body?.data?.status, 'Inactive');

    // No DELETE endpoint for wards
    const delRes = await reqJson(
      srv.baseUrl,
      'DELETE',
      `/api/master-settings/wards/${legacyWard.wardId}`,
      adminLogin.cookies
    );
    assert.equal(delRes.status, 404);
    assert.ok(srv.phase03Store.wardMaster.some((w) => w.wardId === legacyWard.wardId));
  } finally {
    await srv.close();
  }
});

test('C5-3: wardMaster and wardMasterSeeded are wired into Firestore persistence and round-trip cleanly', () => {
  const repoSrc = readRepoFile('server/firestoreRepo.ts');
  assert.match(repoSrc, /'wardMaster',/);
  assert.match(repoSrc, /items:\s*p3\.wardMaster/);
  assert.match(repoSrc, /seeded:\s*p3\.wardMasterSeeded/);
  assert.match(repoSrc, /masterMap\.get\('wardMaster'\)/);
  assert.match(repoSrc, /clean\.startsWith\('\/api\/master-settings\/wards'\)/);

  const s1 = new Phase03Store(new SecurityStore());
  s1.wardMaster = [
    {
      wardId: 'WARD-BM-0005-01',
      municipalityId: 'BM-0005',
      wardNo: 1,
      wardName: 'Ward 1',
      status: 'Active',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    },
    {
      wardId: 'WARD-BM-0005-02',
      municipalityId: 'BM-0005',
      wardNo: 2,
      wardName: 'Old Hospital Para',
      status: 'Inactive',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-12-25T00:00:00.000Z',
    },
  ];
  s1.wardMasterSeeded = true;

  const snap = s1.exportSnapshot();
  const s2 = new Phase03Store(new SecurityStore());
  s2.hydrateSnapshot({
    wardMaster: snap.wardMaster,
    wardMasterSeeded: snap.wardMasterSeeded,
  });

  assert.equal(s2.wardMaster.length, 2);
  assert.equal(s2.wardMasterSeeded, true);
  assert.equal(s2.wardMaster[0].status, 'Active');
  assert.equal(s2.wardMaster[1].status, 'Inactive');
  assert.equal(s2.wardMaster[1].wardName, 'Old Hospital Para');
});
