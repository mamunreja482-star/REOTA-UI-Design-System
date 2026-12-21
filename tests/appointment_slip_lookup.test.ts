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
import { sha256 } from '../server/crypto';
import { issueTestCaptcha, performFourLayerLogin, seedLegacyTestUser } from './testAuthHelper';
import worker from '../cloudflare-worker/worker.js';

interface HttpResult {
  status: number;
  body: any;
  rawBuffer: Buffer;
  headers: Headers;
}

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  cookies: Record<string, string> = {},
  extraHeaders: Record<string, string> = {}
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
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const arrayBuf = await res.arrayBuffer();
  const buf = Buffer.from(arrayBuf);
  const contentType = res.headers.get('content-type') || '';
  let parsed: any = null;
  if (contentType.includes('application/pdf')) {
    parsed = buf.toString('latin1', 0, 16);
  } else {
    const txt = buf.toString('utf8');
    try {
      parsed = JSON.parse(txt);
    } catch {
      parsed = txt;
    }
  }
  return { status: res.status, body: parsed, rawBuffer: buf, headers: res.headers };
}

function startSlipTestServer(opts?: { enableRateLimit?: boolean }) {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  seedTestFixtures({ phase03Store, erpStore });
  const app = createApp(securityStore, {
    enableRateLimit: Boolean(opts?.enableRateLimit),
    phase03Store,
    erpStore,
  });
  const server = http.createServer(app);
  return { server, securityStore, phase03Store, erpStore };
}

function seedFixtureAppointment(erpStore: ErpStore, opts?: { expired?: boolean }) {
  const customer = erpStore.customers.find((c) => !c.deletedAt);
  assert.ok(customer, 'Expected seeded customer fixture');
  const service = erpStore.services.find((s) => !s.deletedAt && s.status !== 'archived');
  assert.ok(service, 'Expected seeded active service fixture');
  const appointmentDate = addDaysIstDate(getTodayIstDate(), 2);
  const trackingToken = 'tok_slip_lookup_secret_1234567890';
  const appointmentId = 'MAP-2026-27-000777';
  const nowIso = new Date().toISOString();

  erpStore.appointments.unshift({
    id: 777,
    appointmentId,
    financialYear: '2026-27',
    tokenNumber: 'T-077',
    tokenSequence: 77,
    bookingSource: 'Admin Created Booking',
    confirmationMode: 'AUTOMATIC',
    status: 'Confirmed',
    serviceId: service.serviceId,
    serviceCode: service.serviceCode,
    serviceName: service.name,
    categoryName: service.categoryName,
    estimatedCharge: 250,
    totalFee: 250,
    totalServices: 1,
    totalDurationMinutes: 15,
    totalCapacityUnits: 1,
    appointmentDate,
    slotStartTime: '10:00',
    slotEndTime: '10:15',
    slotDurationMinutes: 15,
    customerName: 'Ramesh Kumar Mandal',
    fatherOrHusbandName: 'Suresh Mandal',
    mobile: '9832112233',
    existingCustomerId: customer.customerId,
    referenceNumber: 'MCR-2026-27-000001',
    remarks: 'Internal VIP desk note — do not expose publicly',
    otpVerified: true,
    otpVerifiedAt: nowIso,
    trackingTokenHash: sha256(trackingToken),
    trackingTokenExpiresAt: opts?.expired
      ? new Date(Date.now() - 60_000).toISOString()
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    auditHistory: [
      {
        action: 'BOOKED',
        actorUserId: 'ADMIN-001',
        actorRole: 'ADMIN',
        notes: 'Created from counter desk for internal verification',
        at: nowIso,
      },
    ],
    createdBy: 'ADMIN-001',
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  // Update customer mobile so linked CID/ledger check matches cleanly
  customer.mobile = '9832112233';
  return { appointmentId, trackingToken, customer, service };
}

test('Appointment Slip Lookup: public privacy masking, mismatch/not-found/expired 404, and PDF download', async () => {
  const { server, securityStore, erpStore } = startSlipTestServer({ enableRateLimit: false });
  const { appointmentId, trackingToken, customer } = seedFixtureAppointment(erpStore);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Missing required credentials (including token-only without mobile) -> 400
    const emptyRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/slip-lookup');
    assert.equal(emptyRes.status, 400);

    const mobileOnlyRes = await apiReq(
      baseUrl,
      'GET',
      '/api/public/appointments/slip-lookup?mobile=9832112233'
    );
    assert.equal(mobileOnlyRes.status, 400);

    const idOnlyRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup?appointmentId=${encodeURIComponent(appointmentId)}`
    );
    assert.equal(idOnlyRes.status, 400);

    const tokenOnlyRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup?trackingToken=${encodeURIComponent(trackingToken)}`
    );
    assert.equal(tokenOnlyRes.status, 400);
    assert.equal(tokenOnlyRes.body.error.code, 'MOBILE_REQUIRED');

    // 2. Valid public lookup by Tracking Token + Mobile + CAPTCHA -> 200 with strict PII masking
    const capTok = issueTestCaptcha(securityStore);
    const tokenRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup?trackingToken=${encodeURIComponent(trackingToken)}&mobile=9832112233&captchaId=${capTok.id}&captchaAnswer=${capTok.answer}`
    );
    assert.equal(tokenRes.status, 200);
    assert.equal(tokenRes.body.data.mode, 'public');
    assert.equal(tokenRes.body.data.masked, true);
    assert.equal(tokenRes.body.data.matchedBy, 'trackingToken');
    assert.equal(tokenRes.body.data.slip.appointmentId, appointmentId);
    assert.equal(tokenRes.body.data.slip.mobile, '98XXXXXX33');
    assert.equal(tokenRes.body.data.slip.existingCustomerId, '');
    assert.equal(tokenRes.body.data.slip.referenceNumber, '');
    assert.ok(!tokenRes.body.data.slip.customerName.includes('Ramesh'), 'Customer name must be masked publicly');
    assert.ok(!JSON.stringify(tokenRes.body.data).includes('ADMIN-001'), 'Internal staff actor ID must be redacted');
    assert.ok(!JSON.stringify(tokenRes.body.data).includes('Internal VIP desk note'), 'Internal remarks must not leak');
    assert.ok(!JSON.stringify(tokenRes.body.data).includes(customer.customerId), 'Customer CID must not leak publicly');

    // 3. Valid public lookup by exact Appointment ID + Mobile Number + CAPTCHA -> 200 masked
    const capPair = issueTestCaptcha(securityStore);
    const pairRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup?appointmentId=${encodeURIComponent(appointmentId)}&mobile=9832112233&captchaId=${capPair.id}&captchaAnswer=${capPair.answer}`
    );
    assert.equal(pairRes.status, 200);
    assert.equal(pairRes.body.data.matchedBy, 'appointmentIdAndMobile');
    assert.equal(pairRes.body.data.slip.mobile, '98XXXXXX33');
    assert.equal(pairRes.body.data.slip.existingCustomerId, '');

    // 4. Mismatch & not-found return identical generic 404 (no enumeration)
    const capWrongMob = issueTestCaptcha(securityStore);
    const wrongMobileRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup?appointmentId=${encodeURIComponent(appointmentId)}&mobile=9999999999&captchaId=${capWrongMob.id}&captchaAnswer=${capWrongMob.answer}`
    );
    assert.equal(wrongMobileRes.status, 404);

    const capWrongTok = issueTestCaptcha(securityStore);
    const wrongTokenRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup?trackingToken=wrong_token_abc&mobile=9832112233&captchaId=${capWrongTok.id}&captchaAnswer=${capWrongTok.answer}`
    );
    assert.equal(wrongTokenRes.status, 404);

    const capMissingId = issueTestCaptcha(securityStore);
    const missingIdRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup?appointmentId=MAP-2026-27-999999&mobile=9832112233&captchaId=${capMissingId.id}&captchaAnswer=${capMissingId.answer}`
    );
    assert.equal(missingIdRes.status, 404);
    assert.deepEqual(wrongMobileRes.body.error, missingIdRes.body.error);

    // 5. Public PDF download returns valid PDF bytes & masks PII
    const capPdf = issueTestCaptcha(securityStore);
    const pdfRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup.pdf?appointmentId=${encodeURIComponent(appointmentId)}&mobile=9832112233&captchaId=${capPdf.id}&captchaAnswer=${capPdf.answer}`
    );
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/i);
    assert.equal(pdfRes.rawBuffer.subarray(0, 5).toString('latin1'), '%PDF-');

    const capBadPdf = issueTestCaptcha(securityStore);
    const badPdfRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup.pdf?appointmentId=${encodeURIComponent(appointmentId)}&mobile=9111111111&captchaId=${capBadPdf.id}&captchaAnswer=${capBadPdf.answer}`
    );
    assert.equal(badPdfRes.status, 404);

    // 6. Expired tracking token returns identical generic 404 (no existence hint)
    const apt = erpStore.appointments.find((a) => a.appointmentId === appointmentId)!;
    apt.trackingTokenExpiresAt = new Date(Date.now() - 60_000).toISOString();
    const capExp = issueTestCaptcha(securityStore);
    const expiredRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slip-lookup?trackingToken=${encodeURIComponent(trackingToken)}&mobile=9832112233&captchaId=${capExp.id}&captchaAnswer=${capExp.answer}`
    );
    assert.equal(expiredRes.status, 404);
    assert.deepEqual(expiredRes.body.error, missingIdRes.body.error);
  } finally {
    server.close();
  }
});

test('Appointment Slip Lookup: public endpoint enforces HTTP 429 rate limiting', async () => {
  const { server, securityStore, erpStore } = startSlipTestServer({ enableRateLimit: true });
  seedFixtureAppointment(erpStore);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    let saw429 = false;
    for (let i = 0; i < 45; i += 1) {
      const cap = issueTestCaptcha(securityStore);
      const r = await apiReq(
        baseUrl,
        'GET',
        `/api/public/appointments/slip-lookup?appointmentId=MAP-2026-27-000777&mobile=9999999999&captchaId=${cap.id}&captchaAnswer=${cap.answer}`
      );
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, 'Expected HTTP 429 rate limit on /api/public/appointments/slip-lookup');
  } finally {
    server.close();
  }
});

test('Appointment Slip Lookup: staff ERP lookup returns full CID/ledger/booking details & blocks unauthorized/CUSTOMER', async () => {
  const { server, securityStore, erpStore } = startSlipTestServer({ enableRateLimit: false });
  const { appointmentId, trackingToken, customer } = seedFixtureAppointment(erpStore);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Unauthenticated -> 401
    const unauthRes = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slip-lookup?q=${encodeURIComponent(appointmentId)}`
    );
    assert.equal(unauthRes.status, 401);

    // 2. CUSTOMER role -> 403
    const custUser = seedLegacyTestUser(securityStore, {
      role: 'CUSTOMER',
      fullName: 'Portal Customer',
      mobile: '9800001111',
    });
    const custLogin = await performFourLayerLogin(
      baseUrl,
      securityStore,
      custUser.userId,
      custUser.password
    );
    const custRes = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slip-lookup?q=${encodeURIComponent(appointmentId)}`,
      undefined,
      custLogin.cookies
    );
    assert.equal(custRes.status, 403);

    // 3. Authenticated ADMIN lookup by Appointment ID, Tracking Token, and Mobile Number
    const adminLogin = await performFourLayerLogin(
      baseUrl,
      securityStore,
      'MC2627110001',
      '8101352105'
    );

    const byId = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slip-lookup?q=${encodeURIComponent(appointmentId)}`,
      undefined,
      adminLogin.cookies
    );
    assert.equal(byId.status, 200);
    assert.equal(byId.body.data.mode, 'staff');
    assert.equal(byId.body.data.masked, false);
    assert.equal(byId.body.data.slip.existingCustomerId, customer.customerId);
    assert.equal(byId.body.data.slip.customerName, 'Ramesh Kumar Mandal');
    assert.equal(byId.body.data.slip.mobile, '9832112233');
    assert.ok(byId.body.data.ledger, 'Expected ledger summary for staff lookup');
    assert.ok(!JSON.stringify(byId.body.data).includes('aadhaarEncrypted'), 'Must not leak encrypted Aadhaar');

    const byToken = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slip-lookup?trackingToken=${encodeURIComponent(trackingToken)}`,
      undefined,
      adminLogin.cookies
    );
    assert.equal(byToken.status, 200);
    assert.equal(byToken.body.data.matchedBy, 'trackingToken');
    assert.equal(byToken.body.data.slip.appointmentId, appointmentId);

    const byMobile = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slip-lookup?mobile=9832112233`,
      undefined,
      adminLogin.cookies
    );
    assert.equal(byMobile.status, 200);
    assert.equal(byMobile.body.data.matchedBy, 'mobile');
    assert.ok(byMobile.body.data.count >= 1);

    const notFound = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slip-lookup?q=MAP-2099-00-000000`,
      undefined,
      adminLogin.cookies
    );
    assert.equal(notFound.status, 404);
  } finally {
    server.close();
  }
});

test('Appointment Slip Lookup: Cloudflare Worker proxy forwards /api/public/appointments/slip-lookup with shared secret', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedSecret = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedSecret = headers.get('X-CF-Proxy-Secret') || '';
    return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const req = new Request(
      'https://app.muncomputer.org/api/public/appointments/slip-lookup?appointmentId=MAP-2026-27-000777&mobile=9832112233',
      { method: 'GET', headers: { Origin: 'https://app.muncomputer.org' } }
    );
    const res = await worker.fetch(req, {
      CF_PROXY_SHARED_SECRET: 'test-proxy-secret-xyz',
      BACKEND_API_ORIGIN: 'https://backend.example.com/api',
    });
    assert.equal(res.status, 200);
    assert.equal(
      capturedUrl,
      'https://backend.example.com/api/public/appointments/slip-lookup?appointmentId=MAP-2026-27-000777&mobile=9832112233'
    );
    assert.equal(capturedSecret, 'test-proxy-secret-xyz');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
