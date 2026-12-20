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

test('HR Phase 1: leave types, apply/overlap/limits, approval writes attendance, employee never deleted', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mun-hr-'));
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
  try {
    const admin = (await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105')).cookies;

    const emp = await api(baseUrl, 'POST', '/api/v1/employees',
      { fullName: 'Leave Tester', designation: 'Operator', mobile: '9000000001', basicSalary: 12000 }, admin);
    assert.equal(emp.status, 201);
    const empId = emp.body.data.empId;

    // default leave types exist
    const types = await api(baseUrl, 'GET', '/api/v1/leave/types', undefined, admin);
    assert.equal(types.status, 200);
    assert.ok(types.body.data.some((t: any) => t.leaveTypeId === 'LT-CASUAL'));

    // custom type, duplicate blocked
    const custom = await api(baseUrl, 'POST', '/api/v1/leave/types',
      { name: 'Marriage Leave', paid: true, yearlyLimit: 3, documentRequired: true }, admin);
    assert.equal(custom.status, 201);
    const dup = await api(baseUrl, 'POST', '/api/v1/leave/types', { name: 'marriage leave' }, admin);
    assert.equal(dup.status, 409);

    // document required
    const noDoc = await api(baseUrl, 'POST', '/api/v1/leave/requests', {
      empId, leaveTypeId: custom.body.data.leaveTypeId, fromDate: '2027-03-01', toDate: '2027-03-01', reason: 'wedding',
    }, admin);
    assert.equal(noDoc.status, 422);

    // apply casual leave 3 days
    const apply = await api(baseUrl, 'POST', '/api/v1/leave/requests', {
      empId, leaveTypeId: 'LT-CASUAL', fromDate: '2027-03-10', toDate: '2027-03-12', reason: 'family',
    }, admin);
    assert.equal(apply.status, 201);
    assert.equal(apply.body.data.days, 3);
    assert.equal(apply.body.data.status, 'Pending');

    // overlap blocked
    const overlap = await api(baseUrl, 'POST', '/api/v1/leave/requests', {
      empId, leaveTypeId: 'LT-SICK', fromDate: '2027-03-12', toDate: '2027-03-13', reason: 'fever',
    }, admin);
    assert.equal(overlap.status, 409);

    // yearly limit blocked
    const tooMany = await api(baseUrl, 'POST', '/api/v1/leave/requests', {
      empId, leaveTypeId: 'LT-CASUAL', fromDate: '2027-05-01', toDate: '2027-05-12', reason: 'long',
    }, admin);
    assert.equal(tooMany.status, 422);

    // reject needs note
    const rejNoNote = await api(baseUrl, 'POST', `/api/v1/leave/requests/${apply.body.data.leaveId}/decision`, { decision: 'reject' }, admin);
    assert.equal(rejNoNote.status, 422);

    // approve -> attendance Leave on 3 dates
    const approve = await api(baseUrl, 'POST', `/api/v1/leave/requests/${apply.body.data.leaveId}/decision`, { decision: 'approve' }, admin);
    assert.equal(approve.status, 200);
    assert.equal(approve.body.data.status, 'Approved');
    const att = await api(baseUrl, 'GET', '/api/v1/attendance?date=2027-03-11', undefined, admin);
    assert.ok(att.body.data.some((a: any) => a.empId === empId && a.status === 'Leave'));

    // cannot decide twice
    const again = await api(baseUrl, 'POST', `/api/v1/leave/requests/${apply.body.data.leaveId}/decision`, { decision: 'reject', note: 'x' }, admin);
    assert.equal(again.status, 409);

    // balance
    const bal = await api(baseUrl, 'GET', `/api/v1/leave/balance/${empId}?year=2027`, undefined, admin);
    const casual = bal.body.data.balance.find((b: any) => b.leaveTypeId === 'LT-CASUAL');
    assert.equal(casual.approved, 3);
    assert.equal(casual.remaining, 9);

    // disabling a type keeps old records
    const dis = await api(baseUrl, 'PATCH', '/api/v1/leave/types/LT-CASUAL', { active: false }, admin);
    assert.equal(dis.status, 200);
    const list = await api(baseUrl, 'GET', '/api/v1/leave/requests', undefined, admin);
    assert.ok(list.body.data.some((l: any) => l.leaveTypeName === 'Casual Leave'));

    // resign keeps employee + history; no leave after resignation
    const resign = await api(baseUrl, 'PATCH', `/api/v1/employees/${empId}`, { status: 'Resigned', statusReason: 'left' }, admin);
    assert.equal(resign.status, 200);
    assert.equal(resign.body.data.status, 'Resigned');
    assert.ok(resign.body.data.resignedDate);
    const afterResign = await api(baseUrl, 'POST', '/api/v1/leave/requests', {
      empId, leaveTypeId: 'LT-SICK', fromDate: '2027-06-01', toDate: '2027-06-01', reason: 'x',
    }, admin);
    assert.equal(afterResign.status, 422);
    const empList = await api(baseUrl, 'GET', '/api/v1/employees', undefined, admin);
    assert.ok(empList.body.data.employees.some((e: any) => e.empId === empId));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    if (prevPersist === undefined) delete process.env.MUN_PERSISTENCE_PATH;
    else process.env.MUN_PERSISTENCE_PATH = prevPersist;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
