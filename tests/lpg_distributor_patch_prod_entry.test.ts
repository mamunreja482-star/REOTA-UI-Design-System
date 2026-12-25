import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { SecurityStore } from '../server/securityStore';
import { performFourLayerLogin, seedLegacyTestUser } from './testAuthHelper';

function cookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
}

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

test('Production Vercel entry (api/index.js) handles PATCH /api/v1/lpg/distributors/DIST-0001 with RBAC, validation, and audit log', async () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedPersistPath = process.env.MUN_LPG_PERSISTENCE_PATH;
  const savedAllowSandbox = process.env.ALLOW_SANDBOX_OTP;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mun-lpg-prod-entry-'));
  const tmpLpgPath = path.join(tmpDir, 'lpg-store.json');

  // Seed DIST-0001 in an isolated temp store file so the real .runtime/lpg-store.json is never modified
  const g = globalThis as typeof globalThis & {
    __munStore?: SecurityStore;
    __munApp?: unknown;
  };
  const prevStore = g.__munStore;
  const prevApp = g.__munApp;

  process.env.NODE_ENV = 'test';
  process.env.MUN_LPG_PERSISTENCE_PATH = tmpLpgPath;
  process.env.ALLOW_SANDBOX_OTP = 'true';

  const store = new SecurityStore();
  g.__munStore = store;
  g.__munApp = undefined;

  const { default: serverlessHandler } = await import('../api/index.js');
  const srv = http.createServer((req, res) => {
    void serverlessHandler(req, res);
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  try {
    // 1. Control check: a genuinely missing LPG endpoint still returns 404 "API endpoint not found"
    const missingRes = await reqJson(
      baseUrl,
      'PATCH',
      '/api/index?__path=/api/v1/lpg/does-not-exist',
      { name: 'Test' }
    );
    assert.equal(missingRes.status, 404);
    assert.match(String(missingRes.json?.message || ''), /API endpoint not found: PATCH \/api\/v1\/lpg\/does-not-exist/);

    // 2. Unauthenticated probes through all production URL shapes MUST match the route (401, NOT 404)
    for (const urlPath of [
      '/api/v1/lpg/distributors/DIST-0001',
      '/api/index?__path=/api/v1/lpg/distributors/DIST-0001',
      '/api/index?__path=%2Fapi%2Fv1%2Flpg%2Fdistributors%2FDIST-0001',
      '/v1/lpg/distributors/DIST-0001',
    ]) {
      const unauth = await reqJson(baseUrl, 'PATCH', urlPath, { phone: '9800001111' });
      assert.notEqual(
        unauth.status,
        404,
        `Expected route to be registered for ${urlPath}, got 404: ${JSON.stringify(unauth.json)}`
      );
      assert.equal(unauth.status, 401, `Expected 401 for unauthenticated ${urlPath}`);
    }

    // 3. Log in as seeded owner MANAGER (MAMUN REJA) via full 4-layer flow, and create DIST-0001 in the isolated temp store
    const ownerSeed = seedLegacyTestUser(store, { role: 'MANAGER', fullName: 'MAMUN REJA' });
    const ownerLogin = await performFourLayerLogin(baseUrl, store, ownerSeed.userId, ownerSeed.password);
    const adminHeaders = {
      Cookie: cookieHeader(ownerLogin.cookies),
      'X-CSRF-Token': ownerLogin.cookies.mun_csrf,
    };

    const created = await reqJson(
      baseUrl,
      'POST',
      '/api/index?__path=/api/v1/lpg/distributors',
      {
        name: 'M/S TEST INDANE GRAMIN VITRAK',
        code: 'IOC-TEST',
        phone: '9800001234',
        areaCovered: 'Domkal',
        areaOfficeName: 'Kolkata Area Office',
        areaOfficeAddress: 'Salt Lake Sector V',
      },
      adminHeaders
    );
    assert.equal(created.status, 201, `Create distributor failed: ${JSON.stringify(created.json)}`);
    assert.equal(created.json.data.distributorId, 'DIST-0001');

    // 4. Role enforcement: STAFF and non-owner MANAGER must receive 403 LPG_FORBIDDEN (not 404)
    const staffSeed = seedLegacyTestUser(store, { role: 'STAFF', fullName: 'TEST STAFF' });
    const staffLogin = await performFourLayerLogin(baseUrl, store, staffSeed.userId, staffSeed.password);
    const staffPatch = await reqJson(
      baseUrl,
      'PATCH',
      '/api/index?__path=/api/v1/lpg/distributors/DIST-0001',
      { phone: '9999999999' },
      {
        Cookie: cookieHeader(staffLogin.cookies),
        'X-CSRF-Token': staffLogin.cookies.mun_csrf,
      }
    );
    assert.equal(staffPatch.status, 403);
    assert.equal(staffPatch.json?.code, 'LPG_FORBIDDEN');

    const otherMgrSeed = seedLegacyTestUser(store, { role: 'MANAGER', fullName: 'OTHER MANAGER' });
    const otherMgrLogin = await performFourLayerLogin(baseUrl, store, otherMgrSeed.userId, otherMgrSeed.password);
    const otherMgrPatch = await reqJson(
      baseUrl,
      'PATCH',
      '/api/index?__path=/api/v1/lpg/distributors/DIST-0001',
      { phone: '9999999999' },
      {
        Cookie: cookieHeader(otherMgrLogin.cookies),
        'X-CSRF-Token': otherMgrLogin.cookies.mun_csrf,
      }
    );
    assert.equal(otherMgrPatch.status, 403);
    assert.equal(otherMgrPatch.json?.code, 'LPG_FORBIDDEN');

    // 5. Validation: blank name and forbidden credential fields rejected with 400
    const blankName = await reqJson(
      baseUrl,
      'PATCH',
      '/api/index?__path=/api/v1/lpg/distributors/DIST-0001',
      { name: '   ' },
      adminHeaders
    );
    assert.equal(blankName.status, 400);
    assert.equal(blankName.json?.code, 'NAME_REQUIRED');

    const forbiddenCred = await reqJson(
      baseUrl,
      'PATCH',
      '/api/index?__path=/api/v1/lpg/distributors/DIST-0001',
      { phone: '9800005678', password: 'should-be-rejected' },
      adminHeaders
    );
    assert.equal(forbiddenCred.status, 400);

    // 6. Successful PATCH via Vercel rewrite URL preserves DIST-0001 ID (no duplicate) and writes audit log
    const updated = await reqJson(
      baseUrl,
      'PATCH',
      '/api/index?__path=/api/v1/lpg/distributors/DIST-0001',
      {
        phone: '9800005678',
        areaOfficeName: 'Murshidabad Area Office',
        areaOfficeAddress: 'Berhampore, Murshidabad 742101',
      },
      adminHeaders
    );
    assert.equal(updated.status, 200);
    assert.equal(updated.json.data.distributorId, 'DIST-0001');
    assert.equal(updated.json.data.phone, '9800005678');
    assert.equal(updated.json.data.areaOfficeName, 'Murshidabad Area Office');

    const overview = await reqJson(
      baseUrl,
      'GET',
      '/api/index?__path=/api/v1/lpg/overview',
      undefined,
      adminHeaders
    );
    assert.equal(overview.status, 200);
    assert.equal(overview.json.data.distributors.length, 1);
    assert.equal(overview.json.data.distributors[0].distributorId, 'DIST-0001');

    const auditEntry = (overview.json.data.auditLogs as Array<any>).find(
      (a) => a.action === 'DISTRIBUTOR_UPDATED' && a.entity === 'DIST-0001'
    );
    assert.ok(auditEntry, 'Expected DISTRIBUTOR_UPDATED audit log for DIST-0001');
    assert.match(String(auditEntry.summary || ''), /9800001234.*9800005678/);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    g.__munStore = prevStore;
    g.__munApp = prevApp;
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    if (savedPersistPath === undefined) delete process.env.MUN_LPG_PERSISTENCE_PATH;
    else process.env.MUN_LPG_PERSISTENCE_PATH = savedPersistPath;
    if (savedAllowSandbox === undefined) delete process.env.ALLOW_SANDBOX_OTP;
    else process.env.ALLOW_SANDBOX_OTP = savedAllowSandbox;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
