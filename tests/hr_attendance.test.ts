import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { Phase03Store } from '../server/phase03Store';
import { ErpStore } from '../server/erpStore';
import { FinanceStore } from '../server/finance/financeStore';
import { seedTestFixtures } from '../server/testFixtures';
import { performFourLayerLogin } from './testAuthHelper';

async function api(
  baseUrl: string,
  method: string,
  url: string,
  body: unknown,
  cookies: Record<string, string>
) {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader,
      ...(cookies.mun_csrf ? { 'X-CSRF-Token': cookies.mun_csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: res.status, body: parsed };
}

test('HR Phase 2: office GPS geofence, check-in/out, late/overtime, review, shifts, user link', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mun-hr2-'));
  const prevPersist = process.env.MUN_PERSISTENCE_PATH;
  process.env.MUN_PERSISTENCE_PATH = path.join(tempDir, 'erp-state.json');
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  const financeStore = new FinanceStore(securityStore, phase03Store, erpStore);
  seedTestFixtures({ phase03Store, erpStore });
  const app = createApp(securityStore, { enableRateLimit: false, phase03Store, erpStore, financeStore });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const OFFICE = { lat: 22.5726, lng: 88.3639 };
  const near = { lat: 22.57272, lng: 88.3639, accuracy: 12 }; // ~13 m north
  const far = { lat: 22.5736, lng: 88.3639, accuracy: 12 }; // ~111 m
  try {
    const admin = (await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105')).cookies;

    // seeded admin login is already linked to a seeded employee
    const list0 = await api(baseUrl, 'GET', '/api/v1/employees', undefined, admin);
    const linked = list0.body.data.employees.find((e: any) => e.userId === 'MC2627110001');
    assert.ok(linked, 'seed employee linked to admin login');
    const empId = linked.empId;

    // a second employee: bad user -> 404, already-linked user -> 409
    const emp2 = await api(baseUrl, 'POST', '/api/v1/employees',
      { fullName: 'Gps Tester', designation: 'Operator', mobile: '9000000002', basicSalary: 12000 }, admin);
    assert.equal(emp2.status, 201);
    const badLink = await api(baseUrl, 'PATCH', `/api/v1/employees/${emp2.body.data.empId}`, { userId: 'NOPE-USER' }, admin);
    assert.equal(badLink.status, 404);
    const dupLink = await api(baseUrl, 'PATCH', `/api/v1/employees/${emp2.body.data.empId}`, { userId: 'MC2627110001' }, admin);
    assert.equal(dupLink.status, 409);

    // office not configured
    const noOffice = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { ...near }, admin);
    assert.equal(noOffice.status, 422);

    // settings validation + save (photo off so storage is not needed)
    const badSet = await api(baseUrl, 'PUT', '/api/v1/hr/settings', { officeLat: 200, officeLng: 1 }, admin);
    assert.equal(badSet.status, 422);
    const set = await api(baseUrl, 'PUT', '/api/v1/hr/settings',
      { officeLat: OFFICE.lat, officeLng: OFFICE.lng, radiusMeters: 50, photoRequired: true }, admin);
    assert.equal(set.status, 200);
    assert.equal(set.body.data.radiusMeters, 50);

    // photo required: missing photo rejected, valid jpeg but storage disabled -> 503
    const noPhoto = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { ...near }, admin);
    assert.equal(noPhoto.status, 422);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]).toString('base64');
    const noStorage = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { ...near, photoBase64: `data:image/jpeg;base64,${jpeg}` }, admin);
    assert.equal(noStorage.status, 503);
    const notJpeg = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { ...near, photoBase64: Buffer.from('hello').toString('base64') }, admin);
    assert.equal(notJpeg.status, 422);

    await api(baseUrl, 'PUT', '/api/v1/hr/settings', { photoRequired: false }, admin);

    // geofence: far rejected, nothing recorded
    const tooFar = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { ...far }, admin);
    assert.equal(tooFar.status, 403);
    assert.match(tooFar.body.message, /m from the office/);
    const noGps = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { accuracy: 10 }, admin);
    assert.equal(noGps.status, 422);

    // check-out before check-in
    const earlyOut = await api(baseUrl, 'POST', '/api/v1/attendance/check-out', { ...near }, admin);
    assert.equal(earlyOut.status, 409);

    // check-in near office
    const inRes = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { ...near }, admin);
    assert.equal(inRes.status, 201, JSON.stringify(inRes.body.message));
    assert.equal(inRes.body.data.status, 'Present');
    assert.equal(inRes.body.data.source, 'Self');
    assert.ok(inRes.body.data.checkInDistanceM <= 50);
    assert.equal(inRes.body.data.reviewStatus, 'OK');
    assert.equal(typeof inRes.body.data.lateMinutes, 'number');

    // duplicate check-in blocked
    const dup = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { ...near }, admin);
    assert.equal(dup.status, 409);

    // me endpoint
    const me = await api(baseUrl, 'GET', '/api/v1/attendance/me', undefined, admin);
    assert.equal(me.status, 200);
    assert.equal(me.body.data.today.attendanceId, inRes.body.data.attendanceId);

    // check-out with poor GPS accuracy -> Pending Review
    const out = await api(baseUrl, 'POST', '/api/v1/attendance/check-out', { ...near, accuracy: 500 }, admin);
    assert.equal(out.status, 200);
    assert.ok(out.body.data.checkOutTime);
    assert.equal(typeof out.body.data.workingMinutes, 'number');
    assert.equal(out.body.data.reviewStatus, 'Pending Review');
    const outAgain = await api(baseUrl, 'POST', '/api/v1/attendance/check-out', { ...near }, admin);
    assert.equal(outAgain.status, 409);

    // admin correction of a self record needs a reason
    const today = inRes.body.data.date;
    const noReason = await api(baseUrl, 'POST', '/api/v1/attendance',
      { date: today, empId, status: 'Half-Day' }, admin);
    assert.ok(noReason.status >= 400, `expected rejection, got ${noReason.status}`);

    // review needs reason, then approve
    const revNoReason = await api(baseUrl, 'POST', `/api/v1/attendance/${inRes.body.data.attendanceId}/review`, { decision: 'approve' }, admin);
    assert.equal(revNoReason.status, 422);
    const rev = await api(baseUrl, 'POST', `/api/v1/attendance/${inRes.body.data.attendanceId}/review`, { decision: 'approve', reason: 'Verified in person' }, admin);
    assert.equal(rev.status, 200);
    assert.equal(rev.body.data.reviewStatus, 'Approved');
    const revAgain = await api(baseUrl, 'POST', `/api/v1/attendance/${inRes.body.data.attendanceId}/review`, { decision: 'reject', reason: 'x' }, admin);
    assert.equal(revAgain.status, 409);

    // shifts: validation, create, duplicate, disable (no delete)
    const badShift = await api(baseUrl, 'POST', '/api/v1/hr/shifts', { name: 'Bad', startTime: '25:00', endTime: '10:00' }, admin);
    assert.equal(badShift.status, 422);
    const night = await api(baseUrl, 'POST', '/api/v1/hr/shifts', { name: 'Night Shift', startTime: '22:00', endTime: '06:00', graceMinutes: 10, weeklyOff: [0] }, admin);
    assert.equal(night.status, 201);
    const dupShift = await api(baseUrl, 'POST', '/api/v1/hr/shifts', { name: 'night shift', startTime: '22:00', endTime: '06:00' }, admin);
    assert.equal(dupShift.status, 409);
    const disable = await api(baseUrl, 'PATCH', `/api/v1/hr/shifts/${night.body.data.shiftId}`, { active: false }, admin);
    assert.equal(disable.status, 200);
    const shifts = await api(baseUrl, 'GET', '/api/v1/hr/shifts', undefined, admin);
    assert.ok(shifts.body.data.some((x: any) => x.shiftId === night.body.data.shiftId && x.active === false));

    // resigned staff cannot check in
    await api(baseUrl, 'PATCH', `/api/v1/employees/${empId}`, { status: 'Resigned', statusReason: 'left' }, admin);
    const resigned = await api(baseUrl, 'POST', '/api/v1/attendance/check-in', { ...near }, admin);
    assert.equal(resigned.status, 422);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    if (prevPersist === undefined) delete process.env.MUN_PERSISTENCE_PATH;
    else process.env.MUN_PERSISTENCE_PATH = prevPersist;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
