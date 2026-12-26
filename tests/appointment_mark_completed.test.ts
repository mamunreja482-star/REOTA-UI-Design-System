import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { Phase03Store } from '../server/phase03Store';
import { ErpStore } from '../server/erpStore';
import { seedTestFixtures } from '../server/testFixtures';
import { addDaysIstDate, getTodayIstDate } from '../server/appointmentRoutes';
import { performFourLayerLogin } from './testAuthHelper';
import { attachMockReferenceAdapter } from './mockReferenceFirestore';

interface HttpResult {
  status: number;
  body: any;
  headers: Headers;
}

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  cookies: Record<string, string> = {}
): Promise<HttpResult> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(cookies.mun_csrf ? { 'X-CSRF-Token': cookies.mun_csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const txt = await res.text();
  let parsed: any = txt;
  try {
    parsed = JSON.parse(txt);
  } catch {
    // keep raw text
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

function startTestServer() {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  attachMockReferenceAdapter(phase03Store);
  const erpStore = new ErpStore(securityStore, phase03Store);
  seedTestFixtures({ phase03Store, erpStore });
  const app = createApp(securityStore, {
    enableRateLimit: false,
    phase03Store,
    erpStore,
  });
  const server = http.createServer(app);
  return { server, securityStore, phase03Store, erpStore };
}

async function findBookableDate(baseUrl: string, cookies: Record<string, string>) {
  const today = getTodayIstDate();
  for (let i = 1; i <= 10; i += 1) {
    const candidate = addDaysIstDate(today, i);
    const res = await apiReq(baseUrl, 'GET', `/api/appointments/slots?date=${candidate}`, undefined, cookies);
    if (res.status === 200 && res.body?.data?.isWorkingDay) {
      const avail = (res.body.data.slots as Array<{ slotStartTime: string; status: string }>).filter(
        (s) => s.status === 'AVAILABLE'
      );
      if (avail.length >= 2) {
        return { date: candidate, slots: avail };
      }
    }
  }
  throw new Error('Could not find a bookable working date.');
}

test('Appointment Mark Completed: metadata, idempotency, _rev conflict, grouped filters, Completed Today counter, and /track PII sync', async (t) => {
  const { server, securityStore, erpStore } = startTestServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(() => server.close());

  const adminSession = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
  const adminCookies = adminSession.cookies;
  const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
  assert.equal(cfgRes.status, 200);
  const serviceId = cfgRes.body.data.services[0].serviceId as string;
  assert.ok(serviceId, 'Expected an active published service');

  const day = await findBookableDate(baseUrl, adminCookies);

  // Create two appointments
  const create1 = await apiReq(
    baseUrl,
    'POST',
    '/api/appointments',
    {
      serviceId,
      appointmentDate: day.date,
      slotStartTime: day.slots[0].slotStartTime,
      customerName: 'Asha Devi',
      mobile: '9832111222',
    },
    adminCookies
  );
  assert.equal(create1.status, 201);
  const apt1 = create1.body.data.appointment;
  const trackingToken1 = create1.body.data.trackingToken;
  assert.ok(trackingToken1, 'Expected trackingToken for created appointment');

  const create2 = await apiReq(
    baseUrl,
    'POST',
    '/api/appointments',
    {
      serviceId,
      appointmentDate: day.date,
      slotStartTime: day.slots[Math.min(6, day.slots.length - 1)].slotStartTime,
      customerName: 'Raju Mondal',
      mobile: '9832333444',
    },
    adminCookies
  );
  assert.equal(create2.status, 201, JSON.stringify(create2.body));
  const apt2 = create2.body.data.appointment;

  // Move apt2 to In Progress
  const inProgRes = await apiReq(
    baseUrl,
    'PATCH',
    `/api/appointments/${encodeURIComponent(apt2.appointmentId)}/status`,
    { status: 'In Progress', expectedRev: apt2._rev ?? 0 },
    adminCookies
  );
  assert.equal(inProgRes.status, 200);
  assert.equal(inProgRes.body.data.appointment.status, 'In Progress');

  // Mark apt1 Completed
  const initialRev = Number(apt1._rev ?? 0);
  const completeRes = await apiReq(
    baseUrl,
    'PATCH',
    `/api/appointments/${encodeURIComponent(apt1.appointmentId)}/status`,
    { status: 'Completed', expectedRev: initialRev },
    adminCookies
  );
  assert.equal(completeRes.status, 200);
  const completed1 = completeRes.body.data.appointment;
  assert.equal(completed1.status, 'Completed');
  assert.ok(completed1.completedAt, 'Expected completedAt timestamp');
  assert.ok(completed1.completedBy, 'Expected completedBy operator name');
  assert.ok(completed1.completedByUserId, 'Expected completedByUserId');
  assert.equal(completed1._rev, initialRev + 1);

  // Stale _rev returns 409 REVISION_CONFLICT
  const conflictRes = await apiReq(
    baseUrl,
    'PATCH',
    `/api/appointments/${encodeURIComponent(apt1.appointmentId)}/status`,
    { status: 'Confirmed', expectedRev: initialRev },
    adminCookies
  );
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.body.data?.code, 'REVISION_CONFLICT');

  // Duplicate click Completed -> Completed is idempotent and preserves original completedAt/completedBy/_rev
  const dupCompleteRes = await apiReq(
    baseUrl,
    'PATCH',
    `/api/appointments/${encodeURIComponent(apt1.appointmentId)}/status`,
    { status: 'Completed', expectedRev: completed1._rev },
    adminCookies
  );
  assert.equal(dupCompleteRes.status, 200);
  assert.equal(dupCompleteRes.body.data.appointment.completedAt, completed1.completedAt);
  assert.equal(dupCompleteRes.body.data.appointment.completedBy, completed1.completedBy);
  assert.equal(dupCompleteRes.body.data.appointment._rev, completed1._rev);

  // Grouped filter queries + summary.completedTodayCount
  const listCompleted = await apiReq(baseUrl, 'GET', '/api/appointments?status=COMPLETED', undefined, adminCookies);
  assert.equal(listCompleted.status, 200);
  assert.equal(listCompleted.body.data.summary.completedTodayCount, 1);
  assert.ok(
    (listCompleted.body.data.appointments as any[]).some((a) => a.appointmentId === apt1.appointmentId)
  );
  assert.ok(
    !(listCompleted.body.data.appointments as any[]).some((a) => a.appointmentId === apt2.appointmentId)
  );

  const listInProgress = await apiReq(baseUrl, 'GET', '/api/appointments?status=IN_PROGRESS', undefined, adminCookies);
  assert.equal(listInProgress.status, 200);
  assert.ok(
    (listInProgress.body.data.appointments as any[]).some((a) => a.appointmentId === apt2.appointmentId)
  );

  const listPending = await apiReq(baseUrl, 'GET', '/api/appointments?status=PENDING', undefined, adminCookies);
  assert.equal(listPending.status, 200);
  assert.equal(
    (listPending.body.data.appointments as any[]).some(
      (a) => a.appointmentId === apt1.appointmentId || a.appointmentId === apt2.appointmentId
    ),
    false
  );

  // Public /track sync without raw mobile or completedBy
  const trackRes = await apiReq(
    baseUrl,
    'GET',
    `/api/public/appointments/track?appointmentId=${encodeURIComponent(apt1.appointmentId)}&token=${encodeURIComponent(trackingToken1)}`
  );
  assert.equal(trackRes.status, 200);
  const trackedApt = trackRes.body.data.appointment;
  assert.equal(trackedApt.status, 'Completed');
  assert.equal(trackedApt.completedAt, completed1.completedAt);
  assert.equal(trackedApt.mobile, undefined, 'Raw mobile must not be exposed on /track appointment');
  assert.equal(trackedApt.completedBy, undefined, 'Staff completedBy must not be exposed on /track appointment');
  assert.equal(trackedApt.completedByUserId, undefined, 'Staff userId must not be exposed on /track appointment');
  assert.ok(trackedApt.mobileMasked, 'Expected masked mobile on /track appointment');
  assert.notEqual(trackedApt.mobileMasked, '9832111222', 'Masked mobile must not equal raw mobile');
  assert.ok(!String(trackedApt.mobileMasked).includes('9832111222'), 'Raw mobile must not appear in mobileMasked');
  assert.equal(trackRes.body.data.slip.status, 'Completed');
  assert.equal(trackRes.body.data.slip.completedAt, completed1.completedAt);
  assert.equal(trackRes.body.data.slip.completedBy, undefined, 'Staff completedBy must not be exposed on /track slip');
});
