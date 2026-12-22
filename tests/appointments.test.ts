import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { Phase03Store } from '../server/phase03Store';
import { ErpStore } from '../server/erpStore';
import { seedTestFixtures } from '../server/testFixtures';
import { addDaysIstDate, getTodayIstDate } from '../server/appointmentRoutes';
import {
  AppointmentPhase1Store,
  SlotCapacityConflictError,
} from '../server/appointmentPhase1Store';
import { sha256 } from '../server/crypto';
import {
  buildContiguousSlotAllocations,
  buildDayCounterDocId,
  buildSlotCounterDocId,
  formatCapacityConflictMessage,
  generateOperatingDaySlots,
  PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
  resolveDailyCapSlotPlan,
  validateAppointmentSlotSelection,
} from '../shared/appointmentHelpers';
import { performFourLayerLogin, createTestUser, seedLegacyTestUser } from './testAuthHelper';
import { attachMockReferenceAdapter } from './mockReferenceFirestore';

interface HttpResult {
  status: number;
  body: any;
  rawBuffer?: Buffer;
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

  return {
    status: res.status,
    body: parsed,
    rawBuffer: buf,
    headers: res.headers,
  };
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

async function findNextBookableDate(
  baseUrl: string,
  startOffsetDays = 1,
  opts?: { cookies?: Record<string, string>; slotSessionToken?: string }
): Promise<{ date: string; slots: Array<{ slotStartTime: string; status: string }> }> {
  const today = getTodayIstDate();
  for (let i = startOffsetDays; i <= 12; i += 1) {
    const candidate = addDaysIstDate(today, i);
    const endpoint = opts?.cookies
      ? `/api/appointments/slots?date=${candidate}`
      : `/api/public/appointments/slots?date=${candidate}`;
    const res = await apiReq(
      baseUrl,
      'GET',
      endpoint,
      undefined,
      opts?.cookies || {},
      opts?.slotSessionToken ? { 'X-Slot-Session-Token': opts.slotSessionToken } : {}
    );
    if (res.status === 200 && res.body.data.isWorkingDay) {
      const avail = (res.body.data.slots as Array<{ slotStartTime: string; status: string }>).filter(
        (s) => s.status === 'AVAILABLE'
      );
      if (avail.length >= 2) {
        return { date: candidate, slots: avail };
      }
    }
  }
  throw new Error('Could not find a working date with available slots in advance window.');
}

function extractPdfSearchableText(buf: Buffer): string {
  const chunks: string[] = [buf.toString('latin1')];
  const streamMarker = Buffer.from('stream');
  const endMarker = Buffer.from('endstream');
  let offset = 0;
  while (offset < buf.length) {
    const startIdx = buf.indexOf(streamMarker, offset);
    if (startIdx < 0) break;
    let dataStart = startIdx + streamMarker.length;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a || buf[dataStart] === 0x0d) dataStart += 1;
    const endIdx = buf.indexOf(endMarker, dataStart);
    if (endIdx < 0) break;
    const slice = buf.subarray(dataStart, endIdx);
    const trimmed = slice.length > 0 && slice[slice.length - 1] === 0x0a
      ? slice.subarray(0, slice[slice.length - 2] === 0x0d ? slice.length - 2 : slice.length - 1)
      : slice;
    try {
      chunks.push(zlib.inflateSync(trimmed).toString('latin1'));
    } catch {
      // Non-compressed stream (e.g., image/raw)
    }
    offset = endIdx + endMarker.length;
  }
  return chunks.join('\n');
}

test('Appointments: Fail-closed OTP gateway, real OTP verify, atomic confirm, QR slip PDF & tracking', async () => {
  const { server, phase03Store, erpStore } = startTestServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const originalFetch = globalThis.fetch;
  try {
    // 1. Public config exposes active Service Master services + default Automatic/OTP/30-day settings
    const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.body.data.publicBookingEnabled, true);
    assert.equal(cfgRes.body.data.confirmationMode, 'AUTOMATIC');
    assert.equal(cfgRes.body.data.otpRequired, true);
    assert.equal(cfgRes.body.data.dailyCapacity, 30);
    assert.equal(cfgRes.body.data.slotDurationMinutes, 15);
    assert.equal(cfgRes.body.data.timezone, 'Asia/Kolkata');
    assert.equal(cfgRes.body.data.appointmentPrefix, 'MAP');
    assert.ok(Array.isArray(cfgRes.body.data.services) && cfgRes.body.data.services.length > 0);
    const serviceId = cfgRes.body.data.services[0].serviceId as string;

    // 2. FAIL-CLOSED: When Fast2SMS gateway is unconfigured, OTP send MUST fail with 503 and NO fake OTP
    const unconfiguredSend = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/send', {
      mobile: '9832112233',
      serviceId,
      bookingSessionId: 'pub_session_fail_closed_1',
    });
    assert.equal(unconfiguredSend.status, 503);
    assert.equal(unconfiguredSend.body.success, false);
    assert.equal(unconfiguredSend.body.data, null);

    // 3. Configure Fast2SMS runtime gateway and simulate provider rejection -> MUST return 502 fail-closed
    phase03Store.saveIntegrationCredential('SMS', 'test-fast2sms-key-12345');
    const smsIntegration = phase03Store.apiIntegrations.find((i) => i.channel === 'SMS');
    if (smsIntegration) {
      smsIntegration.smsRoute = 'dlt';
      smsIntegration.senderOrFrom = 'MUNCMP';
      smsIntegration.dltTemplateId = '1707170000000000001';
      smsIntegration.dltTemplates = { PORTAL_LOGIN_OTP: '1707170000000000001' };
      smsIntegration.isConfigured = true;
      smsIntegration.hasSecret = true;
    }

    const capturedOtps: string[] = [];
    let mockFast2SmsShouldSucceed = false;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://www.fast2sms.com/')) {
        const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
        if (!mockFast2SmsShouldSucceed) {
          return new Response(
            JSON.stringify({ return: false, message: 'Fast2SMS gateway error simulation' }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (parsedBody.variables_values && /^\d{6}$/.test(String(parsedBody.variables_values))) {
          capturedOtps.push(String(parsedBody.variables_values));
        }
        return new Response(
          JSON.stringify({ return: true, request_id: 'f2s_req_test_1', message: ['SMS sent successfully.'] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const failedProviderSend = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/send', {
      mobile: '9832112233',
      serviceId,
      bookingSessionId: 'pub_session_gateway_err',
    });
    assert.equal(failedProviderSend.status, 502);
    assert.equal(failedProviderSend.body.success, false);

    // 4. Successful Fast2SMS OTP delivery: never leaks plaintext OTP in API response
    mockFast2SmsShouldSucceed = true;
    const sessionA = 'pub_session_valid_001';
    const sendOk = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/send', {
      mobile: '9832112233',
      serviceId,
      bookingSessionId: sessionA,
    });
    assert.equal(sendOk.status, 200);
    assert.equal(sendOk.body.data.provider, 'Fast2SMS');
    assert.equal(sendOk.body.data.otp, undefined);
    assert.equal(sendOk.body.data.sandboxOtpPreview, undefined);
    assert.equal(capturedOtps.length, 1);
    const challengeId = sendOk.body.data.challengeId as string;
    const issuedOtp = capturedOtps[0];
    assert.match(issuedOtp, /^\d{6}$/);

    // 5. Resend cooldown (45s) rejects immediate resend with 429
    const resendTooFast = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/send', {
      mobile: '9832112233',
      serviceId,
      bookingSessionId: sessionA,
    });
    assert.equal(resendTooFast.status, 429);

    // 6. publicSlotsRequireOtp enforced server-side: unverified GET /slots returns 401
    const unauthSlotsRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slots?date=${addDaysIstDate(getTodayIstDate(), 1)}`
    );
    assert.equal(unauthSlotsRes.status, 401);

    // Booking without verified OTP token is rejected (401)
    const unverifiedBook = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceId,
      appointmentDate: addDaysIstDate(getTodayIstDate(), 1),
      slotStartTime: '10:00',
      customerName: 'Suman Biswas',
      mobile: '9832112233',
      bookingSessionId: sessionA,
    });
    assert.equal(unverifiedBook.status, 401);

    // 7. Wrong session/mobile mismatch rejected (403), wrong OTP rejected, right OTP succeeds
    const mismatchVerify = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/verify', {
      challengeId,
      mobile: '9832112233',
      otp: issuedOtp,
      bookingSessionId: 'wrong_session_id',
    });
    assert.equal(mismatchVerify.status, 403);

    const wrongOtp = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/verify', {
      challengeId,
      mobile: '9832112233',
      otp: issuedOtp === '000000' ? '111111' : '000000',
      bookingSessionId: sessionA,
    });
    assert.equal(wrongOtp.status, 400);

    const verifyOk = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/verify', {
      challengeId,
      mobile: '9832112233',
      otp: issuedOtp,
      bookingSessionId: sessionA,
    });
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.body.data.verified, true);
    const bookingToken = verifyOk.body.data.bookingToken as string;
    const slotSessionToken = verifyOk.body.data.slotSessionToken as string;
    assert.ok(bookingToken.startsWith('apt_tok_'));
    assert.ok(slotSessionToken && slotSessionToken.length > 16);

    const { date: targetDate, slots } = await findNextBookableDate(baseUrl, 1, {
      slotSessionToken,
    });

    // 8. Complete public booking -> Instant Confirmed + MAP ID + T-001 Token + QR slip + PDF
    const bookRes = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceId,
      appointmentDate: targetDate,
      slotStartTime: slots[0].slotStartTime,
      customerName: 'Suman Biswas',
      fatherOrHusbandName: 'Subrata Biswas',
      mobile: '9832112233',
      remarks: 'Original Voter ID carried',
      bookingSessionId: sessionA,
      bookingToken,
    });
    assert.equal(bookRes.status, 201);
    const bookedApt = bookRes.body.data.appointment;
    const trackingToken = bookRes.body.data.trackingToken as string;
    assert.match(bookedApt.appointmentId, /^MC-AT-\d{9}$/);
    assert.equal(bookedApt.tokenNumber, 'T-001');
    assert.equal(bookedApt.status, 'Confirmed');
    assert.equal(bookedApt.bookingSource, 'Public Online Booking');
    assert.equal(bookedApt.confirmationMode, 'AUTOMATIC');
    assert.equal(bookedApt.otpVerified, true);
    assert.equal(bookedApt.trackingTokenHash, undefined);
    assert.ok(trackingToken.length > 10);

    // Booking token is single-use: re-submitting fails with 401
    const reuseTokenRes = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceId,
      appointmentDate: targetDate,
      slotStartTime: slots[1].slotStartTime,
      customerName: 'Suman Biswas',
      mobile: '9832112233',
      bookingSessionId: sessionA,
      bookingToken,
    });
    assert.equal(reuseTokenRes.status, 401);

    // 9. Public track + A4 PDF Slip require valid tracking token (mobile-only lookup MUST be rejected)
    const trackBad = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(bookedApt.appointmentId)}&mobile=9999999999`
    );
    assert.equal(trackBad.status, 403);

    const trackMobileOnly = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(bookedApt.appointmentId)}&mobile=9832112233`
    );
    assert.equal(trackMobileOnly.status, 403);

    const trackMobileNoId = await apiReq(
      baseUrl,
      'GET',
      '/api/public/appointments/track?mobile=9832112233'
    );
    assert.equal(trackMobileNoId.status, 403);

    const trackTokenMismatchMobile = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(bookedApt.appointmentId)}&token=${encodeURIComponent(trackingToken)}&mobile=9999999999`
    );
    assert.equal(trackTokenMismatchMobile.status, 403);

    const trackOk = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(bookedApt.appointmentId)}&token=${encodeURIComponent(trackingToken)}`
    );
    assert.equal(trackOk.status, 200);
    assert.equal(trackOk.body.data.slip.tokenNumber, 'T-001');

    const trackWithMatchingMobile = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(bookedApt.appointmentId)}&token=${encodeURIComponent(trackingToken)}&mobile=9832112233`
    );
    assert.equal(trackWithMatchingMobile.status, 200);

    const pdfMobileOnly = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/${encodeURIComponent(bookedApt.appointmentId)}/slip.pdf?mobile=9832112233`
    );
    assert.equal(pdfMobileOnly.status, 403);

    const pdfRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/${encodeURIComponent(bookedApt.appointmentId)}/slip.pdf?token=${encodeURIComponent(trackingToken)}`
    );
    assert.equal(pdfRes.status, 200);
    assert.ok(String(pdfRes.body).startsWith('%PDF-'));
    assert.ok((pdfRes.rawBuffer?.length ?? 0) > 500);

    // Verify slot is now marked BOOKED and capacity decremented to 29/30 (with valid slot session token)
    const slotsAfter = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slots?date=${targetDate}`,
      undefined,
      {},
      { 'X-Slot-Session-Token': slotSessionToken }
    );
    assert.equal(slotsAfter.status, 200);
    assert.equal(slotsAfter.body.data.bookedCount, 1);
    assert.equal(slotsAfter.body.data.remainingCapacity, 29);

    // Exhausted OTP after 3 wrong attempts
    const send2 = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/send', {
      mobile: '9832445566',
      serviceId,
      bookingSessionId: 'pub_session_exhaust',
    });
    assert.equal(send2.status, 200);
    const ch2 = send2.body.data.challengeId;
    const otp2 = capturedOtps[1];
    const badOtp = otp2 === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i += 1) {
      const r = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/verify', {
        challengeId: ch2,
        mobile: '9832445566',
        otp: badOtp,
        bookingSessionId: 'pub_session_exhaust',
      });
      assert.equal(r.status, i < 2 ? 400 : 429);
    }
    const afterExhaust = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/verify', {
      challengeId: ch2,
      mobile: '9832445566',
      otp: otp2,
      bookingSessionId: 'pub_session_exhaust',
    });
    assert.equal(afterExhaust.status, 429);

    assert.equal(erpStore.appointments.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
  }
});

test('Appointments: Concurrent double-booking lock, 30/day shared capacity, Admin override & full lifecycle', async () => {
  const { server, securityStore, phase03Store, erpStore } = startTestServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const originalFetch = globalThis.fetch;
  try {
    const adminSession = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const adminCookies = adminSession.cookies;

    const staffUser = await createTestUser(baseUrl, adminCookies, { role: 'STAFF' });
    const staffSession = await performFourLayerLogin(
      baseUrl,
      securityStore,
      staffUser.userId,
      staffUser.password
    );
    const staffCookies = staffSession.cookies;

    const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
    const serviceId = cfgRes.body.data.services[0].serviceId as string;
    const { date: targetDate, slots } = await findNextBookableDate(baseUrl, 1, {
      cookies: adminCookies,
    });

    // 1. Setup Fast2SMS for 2 concurrent public bookings competing for the SAME slot
    phase03Store.saveIntegrationCredential('SMS', 'test-fast2sms-key-concurrent');
    const smsIntegration = phase03Store.apiIntegrations.find((i) => i.channel === 'SMS');
    if (smsIntegration) {
      smsIntegration.smsRoute = 'dlt';
      smsIntegration.senderOrFrom = 'MUNCMP';
      smsIntegration.dltTemplateId = '1707170000000000001';
      smsIntegration.dltTemplates = { PORTAL_LOGIN_OTP: '1707170000000000001' };
      smsIntegration.isConfigured = true;
      smsIntegration.hasSecret = true;
    }
    const otpsByMobile = new Map<string, string>();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://www.fast2sms.com/')) {
        const parsed = init?.body ? JSON.parse(String(init.body)) : {};
        if (
          parsed.numbers &&
          parsed.variables_values &&
          /^\d{6}$/.test(String(parsed.variables_values))
        ) {
          otpsByMobile.set(String(parsed.numbers), String(parsed.variables_values));
        }
        return new Response(JSON.stringify({ return: true, message: ['OK'] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const verifyCitizen = async (mobile: string, sessionId: string) => {
      const s = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/send', {
        mobile,
        serviceId,
        bookingSessionId: sessionId,
      });
      assert.equal(s.status, 200);
      const v = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/verify', {
        challengeId: s.body.data.challengeId,
        mobile,
        otp: otpsByMobile.get(mobile),
        bookingSessionId: sessionId,
      });
      assert.equal(v.status, 200);
      return v.body.data.bookingToken as string;
    };

    const tok1 = await verifyCitizen('9832010101', 'conc_sess_1');
    const tok2 = await verifyCitizen('9832020202', 'conc_sess_2');

    // Race two concurrent bookings on slots[0]
    const [race1, race2] = await Promise.all([
      apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[0].slotStartTime,
        customerName: 'Citizen One',
        mobile: '9832010101',
        bookingSessionId: 'conc_sess_1',
        bookingToken: tok1,
      }),
      apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[0].slotStartTime,
        customerName: 'Citizen Two',
        mobile: '9832020202',
        bookingSessionId: 'conc_sess_2',
        bookingToken: tok2,
      }),
    ]);

    const statuses = [race1.status, race2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const winnerApt = race1.status === 201 ? race1.body.data.appointment : race2.body.data.appointment;
    assert.equal(winnerApt.tokenNumber, 'T-001');

    // 2. Staff creates Admin booking on slots[1], cannot pass capacityOverride (403)
    const staffOverrideAttempt = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[1].slotStartTime,
        customerName: 'Walkin Attempt',
        mobile: '9832030303',
        capacityOverride: true,
        overrideReason: 'Staff should not override',
      },
      staffCookies
    );
    assert.equal(staffOverrideAttempt.status, 403);

    const adminCreate = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[1].slotStartTime,
        customerName: 'Walkin Visitor',
        mobile: '9832030303',
      },
      adminCookies
    );
    assert.equal(adminCreate.status, 201);
    assert.equal(adminCreate.body.data.appointment.bookingSource, 'Admin Created Booking');
    assert.equal(adminCreate.body.data.appointment.tokenNumber, 'T-002');

    // 3. Test shared daily capacity cap: reduce dailyCapacity to 2 via Admin Settings
    const capRes = await apiReq(
      baseUrl,
      'PUT',
      '/api/appointments/settings',
      { dailyCapacity: 2, reason: 'Testing shared daily capacity limit' },
      adminCookies
    );
    assert.equal(capRes.status, 200);
    assert.equal(capRes.body.data.settings.dailyCapacity, 2);

    // 3rd public booking must be blocked with 409
    const tok3 = await verifyCitizen('9832040404', 'cap_sess_3');
    const blockedPublic = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceId,
      appointmentDate: targetDate,
      slotStartTime: slots[2].slotStartTime,
      customerName: 'Citizen Three',
      mobile: '9832040404',
      bookingSessionId: 'cap_sess_3',
      bookingToken: tok3,
    });
    assert.equal(blockedPublic.status, 409);

    // Admin override without reason -> 422
    const overrideNoReason = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[2].slotStartTime,
        customerName: 'Urgent Citizen',
        mobile: '9832040404',
        capacityOverride: true,
      },
      adminCookies
    );
    assert.equal(overrideNoReason.status, 422);

    // Admin override WITH reason -> 201 + audit entry
    const overrideOk = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[2].slotStartTime,
        customerName: 'Urgent Citizen',
        mobile: '9832040404',
        capacityOverride: true,
        overrideReason: 'Urgent senior citizen Aadhaar update request',
      },
      adminCookies
    );
    assert.equal(overrideOk.status, 201);
    assert.equal(overrideOk.body.data.appointment.tokenNumber, 'T-003');
    assert.equal(overrideOk.body.data.appointment.capacityOverride, true);
    assert.ok(
      overrideOk.body.data.appointment.auditHistory.some(
        (h: { action: string }) => h.action === 'CAPACITY_OVERRIDE'
      )
    );

    // 4. Status transitions, Assign counter/staff, Reschedule, Cancel (frees slot, keeps monotonic tokens)
    const urgentId = overrideOk.body.data.appointment.appointmentId as string;

    const assignRes = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${encodeURIComponent(urgentId)}/assign`,
      {
        assignedStaffId: staffUser.userId,
        assignedCounterCode: 'COUNTER-2',
        notes: 'Assigned at front desk',
      },
      adminCookies
    );
    assert.equal(assignRes.status, 200);
    assert.equal(assignRes.body.data.appointment.assignedCounterCode, 'COUNTER-2');

    for (const status of ['Checked In', 'Serving', 'Completed'] as const) {
      const stRes = await apiReq(
        baseUrl,
        'PATCH',
        `/api/appointments/${encodeURIComponent(urgentId)}/status`,
        { status },
        staffCookies
      );
      assert.equal(stRes.status, 200);
      assert.equal(stRes.body.data.appointment.status, status);
    }

    // Cancel winnerApt (slots[0]) -> frees slots[0] while next token stays T-004
    const cancelRes = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${encodeURIComponent(winnerApt.appointmentId)}/status`,
      { status: 'Cancelled', reason: 'Citizen requested cancellation over phone' },
      adminCookies
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.appointment.status, 'Cancelled');

    // Reschedule adminCreate from slots[1] back into freed slots[0]
    const reschRes = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${encodeURIComponent(adminCreate.body.data.appointment.appointmentId)}/reschedule`,
      {
        appointmentDate: targetDate,
        slotStartTime: slots[0].slotStartTime,
        reason: 'Visitor arrived early',
      },
      adminCookies
    );
    assert.equal(reschRes.status, 200);
    assert.equal(reschRes.body.data.appointment.slotStartTime, slots[0].slotStartTime);

    // Customer mobile appointment history
    const histRes = await apiReq(
      baseUrl,
      'GET',
      '/api/appointments/customers/9832040404/history',
      undefined,
      adminCookies
    );
    assert.equal(histRes.status, 200);
    assert.equal(histRes.body.data.appointments.length, 1);

    // Next token allocated on targetDate stays monotonic (T-004, never reuses T-001)
    const tokAfterCancel = erpStore.allocateNextDailyToken(targetDate);
    assert.equal(tokAfterCancel.tokenNumber, 'T-004');

    // 5. Public Booking Access Toggle disables public routes (403)
    const disablePub = await apiReq(
      baseUrl,
      'PUT',
      '/api/appointments/settings',
      { publicBookingEnabled: false, reason: 'Counter maintenance' },
      adminCookies
    );
    assert.equal(disablePub.status, 200);

    const disabledOtpSend = await apiReq(baseUrl, 'POST', '/api/public/appointments/otp/send', {
      mobile: '9832050505',
      serviceId,
      bookingSessionId: 'disabled_check',
    });
    assert.equal(disabledOtpSend.status, 403);

    // 6. Backward compatibility: hydrateSnapshot on legacy snapshot without appointments/appointmentSettings preserves defaults
    const legacySnapshot = {
      customers: [],
      categories: [],
      subcategories: [],
      services: [],
      referenceFields: [],
      applications: [],
      payments: [],
      refunds: [],
      expenses: [],
      notifications: [],
    };
    const freshSec = new SecurityStore();
    const freshP3 = new Phase03Store();
    const legacyErp = new ErpStore(freshSec, freshP3);
    legacyErp.hydrateSnapshot(legacySnapshot as any);
    assert.equal(legacyErp.appointments.length, 0);
    assert.equal(legacyErp.appointmentSettings.confirmationMode, 'AUTOMATIC');
    assert.equal(legacyErp.appointmentSettings.dailyCapacity, 30);
    assert.equal(legacyErp.appointmentSettings.slotDurationMinutes, 15);
    assert.equal(legacyErp.appointmentSettings.otpRequired, true);
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
  }
});

test('Appointments: Complete Section 4 (Edit, Customer REF NO linking, Daily Token Day 1/Day 2 reset, Duplicate prevention & RBAC)', async () => {
  const { server, securityStore, erpStore } = startTestServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminSession = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const adminCookies = adminSession.cookies;

    const readOnlyStaff = await createTestUser(baseUrl, adminCookies, { role: 'STAFF' });
    const readOnlyRec = securityStore.findUserByUserId(readOnlyStaff.userId)!;
    readOnlyRec.customPermissions['appointments.VIEW'] = true;
    readOnlyRec.customPermissions['appointments.ADD'] = false;
    readOnlyRec.customPermissions['appointments.EDIT'] = false;
    readOnlyRec.customPermissions['appointments.EXECUTE'] = false;
    const readOnlySession = await performFourLayerLogin(
      baseUrl,
      securityStore,
      readOnlyStaff.userId,
      readOnlyStaff.password
    );
    const auditorCookies = readOnlySession.cookies;

    const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
    const services = cfgRes.body.data.services as Array<{ serviceId: string; serviceCode: string }>;
    assert.ok(services.length >= 2);
    const svc1 = services[0];
    const svc2 = services[1];
    assert.match(svc1.serviceCode, /^MC\d{4}SRV-\d{3}$/);

    const day1 = await findNextBookableDate(baseUrl, 1, { cookies: adminCookies });
    // Find a second distinct bookable date (Day 2)
    let day2Date = '';
    let day2Slots: Array<{ slotStartTime: string; status: string }> = [];
    for (let offset = 2; offset <= 12; offset += 1) {
      const cand = await findNextBookableDate(baseUrl, offset, { cookies: adminCookies });
      if (cand.date !== day1.date) {
        day2Date = cand.date;
        day2Slots = cand.slots;
        break;
      }
    }
    assert.ok(day2Date, 'Expected a distinct second bookable day');

    // Link existing CRM customer and verify Customer ID + REF NO auto-linking
    const seededCust = erpStore.customers.find((c) => !c.deletedAt);
    assert.ok(seededCust, 'Expected at least one seeded CRM customer');
    const expectedRefNo =
      seededCust.referenceNo || `MCR-${seededCust.customerId.replace(/^MCC-/, '')}`;

    // 1. Create appointment via Customer REF NO link
    const createRes = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId: svc1.serviceId,
        appointmentDate: day1.date,
        slotStartTime: day1.slots[0].slotStartTime,
        customerName: seededCust.fullName,
        mobile: seededCust.mobile,
        referenceNumber: expectedRefNo,
        remarks: 'Linked via REF NO',
      },
      adminCookies
    );
    assert.equal(createRes.status, 201);
    const apt1 = createRes.body.data.appointment;
    const slip1 = createRes.body.data.slip;
    assert.match(apt1.appointmentId, /^MC-AT-\d{9}$/);
    assert.equal(apt1.tokenNumber, 'T-001');
    assert.equal(apt1.existingCustomerId, seededCust.customerId);
    assert.equal(apt1.referenceNumber, expectedRefNo);
    assert.match(slip1.appointmentDateDisplay, /^\d{2}-\d{2}-\d{4}$/);
    assert.match(slip1.appointmentTimeDisplay, /^\d{2}:\d{2} (AM|PM) IST$/);

    // 2. Duplicate prevention: same mobile + serviceId + date rejected with 409
    const dupRes = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId: svc1.serviceId,
        appointmentDate: day1.date,
        slotStartTime: day1.slots[1].slotStartTime,
        customerName: seededCust.fullName,
        mobile: seededCust.mobile,
      },
      adminCookies
    );
    assert.equal(dupRes.status, 409);

    // Different mobile on Day 1 gets T-002
    const createDay1Second = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId: svc1.serviceId,
        appointmentDate: day1.date,
        slotStartTime: day1.slots[1].slotStartTime,
        customerName: 'Second Visitor',
        mobile: '9832998877',
      },
      adminCookies
    );
    assert.equal(createDay1Second.status, 201);
    assert.equal(createDay1Second.body.data.appointment.tokenNumber, 'T-002');

    // 3. Daily Queue Token resets to T-001 on Day 2, while Appointment ID increments monotonically
    const createDay2 = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId: svc1.serviceId,
        appointmentDate: day2Date,
        slotStartTime: day2Slots[0].slotStartTime,
        customerName: 'Day Two Visitor',
        mobile: '9832110099',
      },
      adminCookies
    );
    assert.equal(createDay2.status, 201);
    assert.equal(createDay2.body.data.appointment.tokenNumber, 'T-001');
    assert.notEqual(createDay2.body.data.appointment.appointmentId, apt1.appointmentId);

    // 4. Edit Appointment (PUT /api/appointments/:id) updates service, remarks, slot, and records EDITED audit entry
    const editRes = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${encodeURIComponent(apt1.appointmentId)}`,
      {
        serviceId: svc2.serviceId,
        customerName: `${seededCust.fullName} Updated`,
        remarks: 'Updated remarks & service',
        reason: 'Customer switched service at counter',
      },
      adminCookies
    );
    assert.equal(editRes.status, 200);
    assert.equal(editRes.body.data.appointment.serviceId, svc2.serviceId);
    assert.equal(editRes.body.data.appointment.serviceCode, svc2.serviceCode);
    assert.equal(editRes.body.data.appointment.customerName, `${seededCust.fullName} Updated`);
    assert.ok(
      editRes.body.data.appointment.auditHistory.some(
        (ev: { action: string }) => ev.action === 'EDITED'
      )
    );

    // 5. History lookup works via Customer ID, REF NO, and mobile
    const histByRef = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/customers/${encodeURIComponent(expectedRefNo)}/history`,
      undefined,
      adminCookies
    );
    assert.equal(histByRef.status, 200);
    assert.equal(histByRef.body.data.customer.customerId, seededCust.customerId);
    assert.equal(histByRef.body.data.customer.referenceNo, expectedRefNo);
    assert.equal(histByRef.body.data.appointments.length, 1);

    // 6. RBAC enforcement: Read-only STAFF can VIEW, but receives 403 on ADD / EDIT / RESCHEDULE / STATUS / ASSIGN
    const audList = await apiReq(baseUrl, 'GET', '/api/appointments', undefined, auditorCookies);
    assert.equal(audList.status, 200);

    const audCreate = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId: svc1.serviceId,
        appointmentDate: day1.date,
        slotStartTime: day1.slots[2]?.slotStartTime || '16:45',
        customerName: 'Auditor Attempt',
        mobile: '9832776655',
      },
      auditorCookies
    );
    assert.equal(audCreate.status, 403);

    const audEdit = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${encodeURIComponent(apt1.appointmentId)}`,
      { remarks: 'Unauthorized edit' },
      auditorCookies
    );
    assert.equal(audEdit.status, 403);

    const audStatus = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${encodeURIComponent(apt1.appointmentId)}/status`,
      { status: 'Cancelled', reason: 'Unauthorized cancel' },
      auditorCookies
    );
    assert.equal(audStatus.status, 403);
  } finally {
    server.close();
  }
});

test('Phase 2: 14-day public cap, unrestricted staff dates, Morning/Afternoon/Evening slots, restart tracking persistence & rate limits', async () => {
  // 1. Morning / Afternoon / Evening session classification
  const sessionSlots = generateOperatingDaySlots({
    startTime: '09:00',
    endTime: '19:00',
    slotDurationMinutes: 60,
    lunchBreakEnabled: true,
    lunchStartTime: '13:00',
    lunchEndTime: '14:00',
  });
  const sessions = new Set(sessionSlots.map((s) => s.session));
  assert.ok(sessions.has('MORNING'), 'Expected MORNING slots before 12:00');
  assert.ok(sessions.has('AFTERNOON'), 'Expected AFTERNOON slots 12:00-16:59');
  assert.ok(sessions.has('EVENING'), 'Expected EVENING slots at or after 17:00');

  const { server, securityStore, phase03Store, erpStore } = startTestServer();
  erpStore.appointmentSettings.advanceBookingDays = 30;
  erpStore.appointmentSettings.otpRequired = false;
  erpStore.appointmentSettings.publicSlotsRequireOtp = false;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let restartServer: http.Server | null = null;
  let rateServer: http.Server | null = null;

  try {
    const adminSession = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const adminCookies = adminSession.cookies;

    // 2. Public config caps advanceBookingDays at 14 even when admin setting is 30
    const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.body.data.advanceBookingDays, PUBLIC_MAX_ADVANCE_BOOKING_DAYS);
    assert.equal(cfgRes.body.data.publicMaxAdvanceDays, PUBLIC_MAX_ADVANCE_BOOKING_DAYS);
    const serviceId = cfgRes.body.data.services[0].serviceId as string;

    const today = getTodayIstDate();
    const yesterday = addDaysIstDate(today, -1);
    const day14 = addDaysIstDate(today, 14);
    const day15 = addDaysIstDate(today, 15);
    const day25 = addDaysIstDate(today, 25);

    // 3. Past date and day+15 blocked for public; day+14 within window
    const pastRes = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${yesterday}`);
    assert.equal(pastRes.status, 200);
    assert.equal(pastRes.body.data.isPastDate, true);
    assert.equal(pastRes.body.data.isWithinWindow, false);

    const day14Res = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${day14}`);
    assert.equal(day14Res.status, 200);
    assert.equal(day14Res.body.data.isWithinWindow, true);

    const day15Res = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${day15}`);
    assert.equal(day15Res.status, 200);
    assert.equal(day15Res.body.data.isWithinWindow, false);

    const bookPast = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceId,
      appointmentDate: yesterday,
      slotStartTime: '10:00',
      customerName: 'Past Date Citizen',
      mobile: '9832998877',
    });
    assert.equal(bookPast.status, 400);

    const bookDay15 = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceId,
      appointmentDate: day15,
      slotStartTime: '10:00',
      customerName: 'Far Future Citizen',
      mobile: '9832998877',
    });
    assert.equal(bookDay15.status, 400);

    // 4. Admin / Staff have unrestricted future date access (no 14-day cap)
    const adminDay25 = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slots?date=${day25}`,
      undefined,
      adminCookies
    );
    assert.equal(adminDay25.status, 200);
    assert.equal(adminDay25.body.data.isWithinWindow, true);

    // 5. Book valid appointment & verify tracking token persists across simulated server restart
    const { date: validDate, slots } = await findNextBookableDate(baseUrl);
    const bookOk = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceId,
      appointmentDate: validDate,
      slotStartTime: slots[0].slotStartTime,
      customerName: 'Restart Persistence Citizen',
      mobile: '9832554433',
    });
    assert.equal(bookOk.status, 201);
    const savedApt = bookOk.body.data.appointment;
    const savedToken = bookOk.body.data.trackingToken as string;
    assert.equal(savedApt.trackingTokenHash, undefined, 'API response must strip trackingTokenHash');
    const persistedHash = erpStore.appointments[0].trackingTokenHash;
    assert.ok(persistedHash && persistedHash.length === 64, 'Store must retain SHA-256 trackingTokenHash');

    // Hydrate record (simulating Firestore cold-start load) into a brand-new server instance
    const sec2 = new SecurityStore();
    const p32 = new Phase03Store();
    attachMockReferenceAdapter(p32);
    const erp2 = new ErpStore(sec2, p32);
    seedTestFixtures({ phase03Store: p32, erpStore: erp2 });
    erp2.appointments.push(structuredClone(erpStore.appointments[0]));
    const app2 = createApp(sec2, { enableRateLimit: false, phase03Store: p32, erpStore: erp2 });
    restartServer = http.createServer(app2);
    await new Promise<void>((resolve) => restartServer!.listen(0, resolve));
    const url2 = `http://127.0.0.1:${(restartServer.address() as AddressInfo).port}`;

    const trackAfterRestart = await apiReq(
      url2,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(savedApt.appointmentId)}&trackingToken=${encodeURIComponent(savedToken)}`
    );
    assert.equal(trackAfterRestart.status, 200);
    assert.equal(trackAfterRestart.body.data.appointment.appointmentId, savedApt.appointmentId);

    const mobileOnlyAfterRestart = await apiReq(
      url2,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(savedApt.appointmentId)}&mobile=9832554433`
    );
    assert.equal(mobileOnlyAfterRestart.status, 403);

    const pdfAfterRestart = await apiReq(
      url2,
      'GET',
      `/api/public/appointments/${encodeURIComponent(savedApt.appointmentId)}/slip.pdf?trackingToken=${encodeURIComponent(savedToken)}`
    );
    assert.equal(pdfAfterRestart.status, 200);
    assert.ok(String(pdfAfterRestart.body).startsWith('%PDF-'));

    // 6. Rate limits trigger 429 on public book & track routes when enabled
    const sec3 = new SecurityStore();
    const p33 = new Phase03Store();
    attachMockReferenceAdapter(p33);
    const erp3 = new ErpStore(sec3, p33);
    seedTestFixtures({ phase03Store: p33, erpStore: erp3 });
    const app3 = createApp(sec3, { enableRateLimit: true, phase03Store: p33, erpStore: erp3 });
    rateServer = http.createServer(app3);
    await new Promise<void>((resolve) => rateServer!.listen(0, resolve));
    const url3 = `http://127.0.0.1:${(rateServer.address() as AddressInfo).port}`;

    let sawBook429 = false;
    for (let i = 0; i < 20; i += 1) {
      const r = await apiReq(url3, 'POST', '/api/public/appointments/book', {});
      if (r.status === 429) {
        sawBook429 = true;
        break;
      }
    }
    assert.equal(sawBook429, true, 'Expected HTTP 429 rate limit on /api/public/appointments/book');

    let sawTrack429 = false;
    for (let i = 0; i < 45; i += 1) {
      const r = await apiReq(url3, 'GET', '/api/public/appointments/track?appointmentId=MAP-2026-27-999999&trackingToken=bad');
      if (r.status === 429) {
        sawTrack429 = true;
        break;
      }
    }
    assert.equal(sawTrack429, true, 'Expected HTTP 429 rate limit on /api/public/appointments/track');
  } finally {
    restartServer?.close();
    rateServer?.close();
    server.close();
  }
});

test('Phase 1 (1A-1F): 25-way concurrency, transactional counters, OTP-gated slots, token expiry, PII masking, Idempotency-Key, audit logs, security flags, portal reschedule & legacy compat', async () => {
  // 1A: Transactional counter concurrency unit test (mock optimistic Firestore runTransaction)
  const mockDocs = new Map<string, Record<string, unknown>>();
  const mockDb = {
    collection: (col: string) => ({
      doc: (id: string) => ({ __key: `${col}/${id}` }),
    }),
    runTransaction: async <T,>(fn: (tx: any) => Promise<T>): Promise<T> => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const readSnapshot = new Map<string, string>();
        const stagedWrites = new Map<string, Record<string, unknown>>();
        const tx = {
          get: async (ref: { __key: string }) => {
            const exists = mockDocs.has(ref.__key);
            const raw = exists ? JSON.stringify(mockDocs.get(ref.__key)) : '__MISSING__';
            readSnapshot.set(ref.__key, raw);
            return {
              exists,
              data: () => (exists ? JSON.parse(raw) : undefined),
            };
          },
          set: (ref: { __key: string }, data: Record<string, unknown>) => {
            stagedWrites.set(ref.__key, JSON.parse(JSON.stringify(data)));
          },
        };
        const result = await fn(tx);
        await new Promise((r) => setTimeout(r, 0));
        let conflict = false;
        for (const [k, prevRaw] of readSnapshot.entries()) {
          const curRaw = mockDocs.has(k) ? JSON.stringify(mockDocs.get(k)) : '__MISSING__';
          if (curRaw !== prevRaw) {
            conflict = true;
            break;
          }
        }
        if (conflict) continue;
        for (const [k, v] of stagedWrites.entries()) {
          mockDocs.set(k, v);
        }
        return result;
      }
      throw new Error('Mock transaction contention retry limit exceeded');
    },
  } as any;

  const p1Unit = new AppointmentPhase1Store();
  const txResults = await Promise.allSettled(
    Array.from({ length: 25 }, () =>
      mockDb.runTransaction(async (tx: any) =>
        p1Unit.reserveSlotInTransaction({
          tx,
          db: mockDb,
          date: '2026-12-25',
          slotStartTime: '10:00',
          deltaUnits: 1,
          slotMaxCapacity: 1,
          dayMaxCapacity: 10,
          baselineSlotUnits: 0,
          baselineDayUnits: 0,
        })
      )
    )
  );
  const txSucceeded = txResults.filter((r) => r.status === 'fulfilled').length;
  const txConflicts = txResults.filter(
    (r) => r.status === 'rejected' && r.reason instanceof SlotCapacityConflictError
  ).length;
  assert.equal(txSucceeded, 1, 'Exactly 1 transactional reservation must win capacity-1 slot');
  assert.equal(txConflicts, 24, 'Remaining 24 transactional reservations must throw 409 SlotCapacityConflictError');

  // Same-day & cross-day moveSlotInTransaction + releaseSlotInTransaction checks
  await mockDb.runTransaction(async (tx: any) =>
    p1Unit.moveSlotInTransaction({
      tx,
      db: mockDb,
      oldDate: '2026-12-25',
      oldSlotStartTime: '10:00',
      oldUnits: 1,
      newDate: '2026-12-25',
      newSlotStartTime: '11:00',
      newUnits: 1,
      newSlotMaxCapacity: 1,
      newDayMaxCapacity: 10,
      baselineOldSlotUnits: 1,
      baselineOldDayUnits: 1,
      baselineNewSlotUnits: 0,
      baselineNewDayUnits: 1,
    })
  );
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId('2026-12-25', '10:00')}`) as any).bookedUnits, 0);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId('2026-12-25', '11:00')}`) as any).bookedUnits, 1);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildDayCounterDocId('2026-12-25')}`) as any).bookedUnits, 1);

  await mockDb.runTransaction(async (tx: any) =>
    p1Unit.releaseSlotInTransaction({
      tx,
      db: mockDb,
      date: '2026-12-25',
      slotStartTime: '11:00',
      deltaUnits: 1,
      slotMaxCapacity: 1,
      dayMaxCapacity: 10,
      baselineSlotUnits: 1,
      baselineDayUnits: 1,
    })
  );
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId('2026-12-25', '11:00')}`) as any).bookedUnits, 0);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildDayCounterDocId('2026-12-25')}`) as any).bookedUnits, 0);

  // Full end-to-end HTTP checks for 1A-1F
  const { server, securityStore, erpStore } = startTestServer();
  erpStore.appointmentSettings.otpRequired = false;
  erpStore.appointmentSettings.publicSlotsRequireOtp = false;
  erpStore.appointmentSettings.maxCustomersPerSlot = 1;
  erpStore.appointmentSettings.dailyCapacity = 30;
  erpStore.appointmentSettings.advanceBookingDays = 30;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminSession = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const adminCookies = adminSession.cookies;
    const managerUser = await createTestUser(baseUrl, adminCookies, { role: 'MANAGER' });
    const managerSession = await performFourLayerLogin(baseUrl, securityStore, managerUser.userId, managerUser.password);
    const managerCookies = managerSession.cookies;
    const staffUser = await createTestUser(baseUrl, adminCookies, { role: 'STAFF' });
    const staffSession = await performFourLayerLogin(baseUrl, securityStore, staffUser.userId, staffUser.password);
    const staffCookies = staffSession.cookies;
    const custUser = seedLegacyTestUser(securityStore, {
      role: 'CUSTOMER',
      fullName: 'Portal Customer',
      mobile: '9832778899',
    });
    const custSession = await performFourLayerLogin(baseUrl, securityStore, custUser.userId, custUser.password);
    const custCookies = custSession.cookies;

    const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
    const serviceId = cfgRes.body.data.services[0].serviceId as string;
    const { date: raceDate, slots } = await findNextBookableDate(baseUrl, 1, { cookies: adminCookies });

    // 1A + (k): 25 parallel public bookings on a capacity-1 slot => strictly 1x 201, 24x 409
    const raceResponses = await Promise.all(
      Array.from({ length: 25 }, (_, idx) =>
        apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
          serviceId,
          appointmentDate: raceDate,
          slotStartTime: slots[0].slotStartTime,
          customerName: `Parallel Citizen ${idx}`,
          fatherOrHusbandName: `Guardian ${idx}`,
          mobile: `983200${String(1000 + idx)}`,
          remarks: `PrivateRemark-${idx}`,
        })
      )
    );
    const winners = raceResponses.filter((r) => r.status === 201);
    const conflicts = raceResponses.filter((r) => r.status === 409);
    assert.equal(winners.length, 1, '25 parallel bookings on capacity-1 must produce strictly 1 winner');
    assert.equal(conflicts.length, 24, '25 parallel bookings on capacity-1 must produce strictly 24 conflicts (409)');

    const winnerRec = erpStore.appointments.find(
      (a) => a.appointmentId === winners[0].body.data.appointment.appointmentId
    )!;
    const winnerToken = winners[0].body.data.trackingToken as string;

    // 1C: trackingTokenExpiresAt set & raw token stripped from persisted qrPayload
    assert.ok(winnerRec.trackingTokenExpiresAt, 'trackingTokenExpiresAt must be persisted');
    assert.equal(
      winnerRec.qrPayload?.includes(winnerToken),
      false,
      'Raw tracking token must never be persisted inside qrPayload'
    );
    assert.equal(winnerRec.auditHistory.some((h) => (h.notes || '').includes(winnerRec.mobile)), false);

    // 1D: /track strict whitelist (sanitizePublicAppointment)
    const trackRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(winnerRec.appointmentId)}&token=${encodeURIComponent(winnerToken)}`
    );
    assert.equal(trackRes.status, 200);
    const pubApt = trackRes.body.data.appointment;
    assert.ok(pubApt.mobileMasked && pubApt.mobileMasked.includes('XXXXXX'));
    for (const forbidden of [
      'mobile',
      'fatherOrHusbandName',
      'existingCustomerId',
      'referenceNumber',
      'remarks',
      'auditHistory',
      'trackingTokenHash',
      'qrPayload',
      'id',
      'otpChallengeId',
      'createdBy',
      'capacityOverrideReason',
      'cancelReason',
    ]) {
      assert.equal(pubApt[forbidden], undefined, `/track appointment must omit ${forbidden}`);
    }
    assert.equal(trackRes.body.data.slip.qrPayload.includes(winnerToken), false);

    // 1E: Public slip.pdf masks mobile & omits private fields
    const pdfRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/${encodeURIComponent(winnerRec.appointmentId)}/slip.pdf?token=${encodeURIComponent(winnerToken)}`
    );
    assert.equal(pdfRes.status, 200);
    const pdfText = extractPdfSearchableText(pdfRes.rawBuffer!);
    assert.equal(pdfText.includes(winnerRec.mobile), false, 'Public slip.pdf must not contain raw mobile');
    assert.equal(pdfText.includes(winnerRec.fatherOrHusbandName!), false, 'Public slip.pdf must not contain father/husband name');
    assert.equal(pdfText.includes(winnerRec.remarks!), false, 'Public slip.pdf must not contain private remarks');
    assert.equal(pdfText.includes(winnerToken), false, 'Public slip.pdf must not embed raw tracking token');

    // Invalid token triggers 403 + security flag; expired token triggers 410 + security flag
    const badTrack = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(winnerRec.appointmentId)}&token=wrong_token_123`
    );
    assert.equal(badTrack.status, 403);

    const savedExpiry = winnerRec.trackingTokenExpiresAt;
    winnerRec.trackingTokenExpiresAt = new Date(Date.now() - 86_400_000).toISOString();
    const expiredTrack = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(winnerRec.appointmentId)}&token=${encodeURIComponent(winnerToken)}`
    );
    assert.equal(expiredTrack.status, 410);
    winnerRec.trackingTokenExpiresAt = savedExpiry;

    // 1B: Toggle publicSlotsRequireOtp ON -> 401 without token; OFF -> 200
    const openSlotsRes = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${raceDate}`);
    assert.equal(openSlotsRes.status, 200);
    erpStore.appointmentSettings.publicSlotsRequireOtp = true;
    const lockedSlotsRes = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${raceDate}`);
    assert.equal(lockedSlotsRes.status, 401);
    erpStore.appointmentSettings.publicSlotsRequireOtp = false;

    // 1H: Idempotency-Key on all 3 booking endpoints (replay 200 + header, mismatch 409)
    const pubIdemKey = 'idem_public_booking_001';
    const pubBody = {
      serviceId,
      appointmentDate: raceDate,
      slotStartTime: slots[1].slotStartTime,
      customerName: 'Idem Public',
      mobile: '9832441122',
    };
    const p1 = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', pubBody, {}, { 'Idempotency-Key': pubIdemKey });
    assert.equal(p1.status, 201);
    const pReplay = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', pubBody, {}, { 'Idempotency-Key': pubIdemKey });
    assert.equal(pReplay.status, 200);
    assert.equal(pReplay.headers.get('x-idempotent-replay'), 'true');
    assert.equal(pReplay.body.data.appointment.appointmentId, p1.body.data.appointment.appointmentId);
    const pMismatch = await apiReq(
      baseUrl,
      'POST',
      '/api/public/appointments/book',
      { ...pubBody, customerName: 'Different Name' },
      {},
      { 'Idempotency-Key': pubIdemKey }
    );
    assert.equal(pMismatch.status, 409);

    const adminIdemKey = 'idem_admin_booking_001';
    const adminBody = {
      serviceId,
      appointmentDate: raceDate,
      slotStartTime: slots[2]?.slotStartTime || '16:00',
      customerName: 'Idem Admin',
      mobile: '9832442233',
    };
    const a1 = await apiReq(baseUrl, 'POST', '/api/appointments', adminBody, adminCookies, { 'Idempotency-Key': adminIdemKey });
    assert.equal(a1.status, 201);
    const aRec = erpStore.appointments.find((a) => a.appointmentId === a1.body.data.appointment.appointmentId)!;
    assert.ok(aRec.trackingTokenExpiresAt);
    assert.equal(aRec.qrPayload?.includes(a1.body.data.trackingToken), false);
    const aReplay = await apiReq(baseUrl, 'POST', '/api/appointments', adminBody, adminCookies, { 'Idempotency-Key': adminIdemKey });
    assert.equal(aReplay.status, 200);
    assert.equal(aReplay.headers.get('x-idempotent-replay'), 'true');
    assert.equal(aReplay.body.data.appointment.appointmentId, a1.body.data.appointment.appointmentId);
    const aMismatch = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      { ...adminBody, mobile: '9832999900' },
      adminCookies,
      { 'Idempotency-Key': adminIdemKey }
    );
    assert.equal(aMismatch.status, 409);

    // Edit appointment -> verify raw mobile masked in auditHistory & appended to audit_logs
    const editRes = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${encodeURIComponent(aRec.appointmentId)}`,
      { customerName: 'Idem Admin Edited', reason: 'Spelling fix' },
      adminCookies
    );
    assert.equal(editRes.status, 200);
    assert.equal(
      JSON.stringify(editRes.body.data.appointment.auditHistory).includes(aRec.mobile),
      false,
      'auditHistory must not store raw mobile after edit'
    );

    const portalIdemKey = 'idem_portal_booking_001';
    const portalBody = {
      serviceId,
      appointmentDate: raceDate,
      slotStartTime: slots[3]?.slotStartTime || '16:15',
      customerName: 'Portal Customer',
      mobile: '9832778899',
    };
    const m1 = await apiReq(baseUrl, 'POST', '/api/appointments/my/book', portalBody, custCookies, { 'Idempotency-Key': portalIdemKey });
    assert.equal(m1.status, 201);
    const mRec = erpStore.appointments.find((a) => a.appointmentId === m1.body.data.appointment.appointmentId)!;
    assert.ok(mRec.trackingTokenExpiresAt);
    assert.equal(mRec.qrPayload?.includes(m1.body.data.trackingToken), false);
    assert.equal(JSON.stringify(mRec.auditHistory).includes('9832778899'), false);
    const mReplay = await apiReq(baseUrl, 'POST', '/api/appointments/my/book', portalBody, custCookies, { 'Idempotency-Key': portalIdemKey });
    assert.equal(mReplay.status, 200);
    assert.equal(mReplay.headers.get('x-idempotent-replay'), 'true');
    assert.equal(mReplay.body.data.appointment.appointmentId, m1.body.data.appointment.appointmentId);
    const mMismatch = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments/my/book',
      { ...portalBody, remarks: 'Altered' },
      custCookies,
      { 'Idempotency-Key': portalIdemKey }
    );
    assert.equal(mMismatch.status, 409);

    // 1J: Customer Portal reschedule out-of-window returns "within next 14 days"
    const reschedFar = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/my/${encodeURIComponent(mRec.appointmentId)}/reschedule`,
      { appointmentDate: addDaysIstDate(getTodayIstDate(), 20), slotStartTime: '10:00' },
      custCookies
    );
    assert.equal(reschedFar.status, 400);
    assert.match(String(reschedFar.body.message), /within next 14 days/i);

    // 1I: appointment_audit_logs append-only + CUSTOMER denied
    const logsAdmin = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/${encodeURIComponent(aRec.appointmentId)}/audit-logs`,
      undefined,
      adminCookies
    );
    assert.equal(logsAdmin.status, 200);
    assert.ok(logsAdmin.body.data.auditLogs.length >= 2);
    assert.equal(logsAdmin.body.data.auditLogs[0].action, 'BOOKED');
    assert.equal(logsAdmin.body.data.auditLogs[1].action, 'EDITED');
    assert.ok(logsAdmin.body.data.auditLogs[1].before);
    assert.ok(logsAdmin.body.data.auditLogs[1].after);
    const logsCust = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/${encodeURIComponent(aRec.appointmentId)}/audit-logs`,
      undefined,
      custCookies
    );
    assert.equal(logsCust.status, 403);

    // 1G: Security flags RBAC (Admin list+resolve, Manager list only, Staff/Customer 403)
    const flagsAdmin = await apiReq(baseUrl, 'GET', '/api/appointments/security-flags', undefined, adminCookies);
    assert.equal(flagsAdmin.status, 200);
    assert.ok(flagsAdmin.body.data.flags.length >= 2);
    assert.equal(JSON.stringify(flagsAdmin.body.data.flags).includes(winnerRec.mobile), false);
    assert.equal(JSON.stringify(flagsAdmin.body.data.flags).includes(winnerToken), false);

    const flagId = flagsAdmin.body.data.flags[0].flagId as string;
    const flagsMgr = await apiReq(baseUrl, 'GET', '/api/appointments/security-flags', undefined, managerCookies);
    assert.equal(flagsMgr.status, 200);
    const mgrResolve = await apiReq(baseUrl, 'PATCH', `/api/appointments/security-flags/${flagId}/resolve`, {}, managerCookies);
    assert.equal(mgrResolve.status, 403);
    const staffFlags = await apiReq(baseUrl, 'GET', '/api/appointments/security-flags', undefined, staffCookies);
    assert.equal(staffFlags.status, 403);
    const custFlags = await apiReq(baseUrl, 'GET', '/api/appointments/security-flags', undefined, custCookies);
    assert.equal(custFlags.status, 403);
    const adminResolve = await apiReq(baseUrl, 'PATCH', `/api/appointments/security-flags/${flagId}/resolve`, {}, adminCookies);
    assert.equal(adminResolve.status, 200);
    assert.ok(adminResolve.body.data.flag.resolvedAt);

    // Legacy backward compatibility (pre-Phase-1 record without trackingTokenExpiresAt / serviceItems / totalCapacityUnits)
    const legacyToken = 'legacy_tok_1234567890';
    erpStore.appointments.unshift({
      id: 999999,
      appointmentId: 'MAP-2025-26-000001',
      financialYear: '2025-26',
      tokenNumber: 'T-099',
      tokenSequence: 99,
      bookingSource: 'Public Online Booking',
      confirmationMode: 'AUTOMATIC',
      status: 'Confirmed',
      serviceId,
      serviceCode: 'MC2627SRV-001',
      serviceName: 'Legacy Service',
      categoryName: 'Legacy',
      estimatedCharge: 50,
      appointmentDate: raceDate,
      slotStartTime: '15:00',
      slotEndTime: '15:15',
      slotDurationMinutes: 15,
      customerName: 'Legacy Citizen',
      mobile: '9832123456',
      otpVerified: true,
      trackingTokenHash: sha256(legacyToken),
      auditHistory: [],
      createdBy: 'PUBLIC_PORTAL',
      createdAt: '2025-05-01T10:00:00.000Z',
      updatedAt: '2025-05-01T10:00:00.000Z',
    } as any);
    const legacyTrack = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=MAP-2025-26-000001&token=${legacyToken}`
    );
    assert.equal(legacyTrack.status, 200);
    assert.equal(legacyTrack.body.data.appointment.mobileMasked, '98XXXXXX56');
    assert.equal(legacyTrack.body.data.appointment.mobile, undefined);
    const legacyPdf = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/MAP-2025-26-000001/slip.pdf?token=${legacyToken}`
    );
    assert.equal(legacyPdf.status, 200);
    assert.equal(extractPdfSearchableText(legacyPdf.rawBuffer!).includes('9832123456'), false);
  } finally {
    server.close();
  }
});

test('Multi-service 3-unit (45 min) booking on capacity-1 slots uses contiguous allocations & consistent Step 3/5 validation', async () => {
  // 1. Conflict message formatter must never claim "(0/1) is full"
  const partialMsg = formatCapacityConflictMessage({
    scopeLabel: 'Selected slot (10:00 AM IST)',
    used: 0,
    max: 1,
    required: 3,
  });
  assert.ok(!partialMsg.includes('is full'), `Must not claim empty slot is full: ${partialMsg}`);
  assert.ok(partialMsg.includes('0/1 booked, 1 remaining, 3 required'), partialMsg);

  const fullMsg = formatCapacityConflictMessage({
    scopeLabel: 'Selected slot (10:00 AM IST)',
    used: 1,
    max: 1,
    required: 1,
  });
  assert.ok(fullMsg.includes('is full (1/1 booked, 0 remaining)'), fullMsg);

  // 2. Contiguous allocation expands 3 units x 15 min -> 3 consecutive slots of 1 unit each
  const allocs = buildContiguousSlotAllocations({
    startTime: '10:00',
    totalUnits: 3,
    baseSlotMinutes: 15,
  });
  assert.deepEqual(allocs, [
    { slotStartTime: '10:00', units: 1 },
    { slotStartTime: '10:15', units: 1 },
    { slotStartTime: '10:30', units: 1 },
  ]);

  // 3. Transactional reserve -> overlapping conflict -> overlapping move -> full release
  const mockDocs = new Map<string, Record<string, unknown>>();
  const mockDb = {
    collection: (col: string) => ({
      doc: (id: string) => ({
        __path: `${col}/${id}`,
      }),
    }),
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const stagedWrites = new Map<string, Record<string, unknown>>();
      const tx = {
        get: async (ref: { __path: string }) => ({
          exists: mockDocs.has(ref.__path),
          data: () => mockDocs.get(ref.__path),
        }),
        set: (ref: { __path: string }, data: Record<string, unknown>) => {
          stagedWrites.set(ref.__path, data);
        },
      };
      const result = await fn(tx);
      for (const [k, v] of stagedWrites.entries()) {
        mockDocs.set(k, v);
      }
      return result;
    },
  } as any;

  const p1 = new AppointmentPhase1Store();
  const testDate = '2026-12-26';

  await mockDb.runTransaction(async (tx: any) =>
    p1.reserveSlotInTransaction({
      tx,
      db: mockDb,
      date: testDate,
      slotStartTime: '10:00',
      deltaUnits: 3,
      slotMaxCapacity: 1,
      dayMaxCapacity: 30,
      baselineSlotUnits: 0,
      baselineDayUnits: 0,
      slotAllocations: allocs,
      baselineSlotUnitsMap: { '10:00': 0, '10:15': 0, '10:30': 0 },
    })
  );
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:00')}`) as any).bookedUnits, 1);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:15')}`) as any).bookedUnits, 1);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:30')}`) as any).bookedUnits, 1);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildDayCounterDocId(testDate)}`) as any).bookedUnits, 3);

  // Overlapping 3-unit booking starting at 09:30 (09:30, 09:45, 10:00) must fail at 10:00
  await assert.rejects(
    mockDb.runTransaction(async (tx: any) =>
      p1.reserveSlotInTransaction({
        tx,
        db: mockDb,
        date: testDate,
        slotStartTime: '09:30',
        deltaUnits: 3,
        slotMaxCapacity: 1,
        dayMaxCapacity: 30,
        baselineSlotUnits: 0,
        baselineDayUnits: 3,
        slotAllocations: [
          { slotStartTime: '09:30', units: 1 },
          { slotStartTime: '09:45', units: 1 },
          { slotStartTime: '10:00', units: 1 },
        ],
      })
    ),
    (err: unknown) => {
      assert.ok(err instanceof SlotCapacityConflictError);
      assert.equal(err.statusCode, 409);
      assert.ok(err.message.includes('10:00 AM IST'), err.message);
      assert.ok(err.message.includes('1/1 booked, 0 remaining'), err.message);
      return true;
    }
  );

  // Overlapping move from [10:00, 10:15, 10:30] -> [10:15, 10:30, 10:45] must succeed atomically
  const movedAllocs = [
    { slotStartTime: '10:15', units: 1 },
    { slotStartTime: '10:30', units: 1 },
    { slotStartTime: '10:45', units: 1 },
  ];
  await mockDb.runTransaction(async (tx: any) =>
    p1.moveSlotInTransaction({
      tx,
      db: mockDb,
      oldDate: testDate,
      oldSlotStartTime: '10:00',
      oldUnits: 3,
      newDate: testDate,
      newSlotStartTime: '10:15',
      newUnits: 3,
      newSlotMaxCapacity: 1,
      newDayMaxCapacity: 30,
      baselineOldSlotUnits: 1,
      baselineOldDayUnits: 3,
      baselineNewSlotUnits: 1,
      baselineNewDayUnits: 3,
      oldSlotAllocations: allocs,
      newSlotAllocations: movedAllocs,
      baselineOldSlotUnitsMap: { '10:00': 1, '10:15': 1, '10:30': 1 },
      baselineNewSlotUnitsMap: { '10:15': 1, '10:30': 1, '10:45': 0 },
    })
  );
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:00')}`) as any).bookedUnits, 0);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:15')}`) as any).bookedUnits, 1);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:30')}`) as any).bookedUnits, 1);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:45')}`) as any).bookedUnits, 1);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildDayCounterDocId(testDate)}`) as any).bookedUnits, 3);

  // Release must free ALL 3 occupied slots and day counter
  await mockDb.runTransaction(async (tx: any) =>
    p1.releaseSlotInTransaction({
      tx,
      db: mockDb,
      date: testDate,
      slotStartTime: '10:15',
      deltaUnits: 3,
      slotMaxCapacity: 1,
      dayMaxCapacity: 30,
      baselineSlotUnits: 1,
      baselineDayUnits: 3,
      slotAllocations: movedAllocs,
    })
  );
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:15')}`) as any).bookedUnits, 0);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:30')}`) as any).bookedUnits, 0);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildSlotCounterDocId(testDate, '10:45')}`) as any).bookedUnits, 0);
  assert.equal((mockDocs.get(`appointment_slot_counters/${buildDayCounterDocId(testDate)}`) as any).bookedUnits, 0);

  // 4. End-to-end Step 3 + Step 5 parity check with 3 services (45 mins, 3 units) on capacity-1 slots
  const { server, erpStore } = startTestServer();
  erpStore.appointmentSettings.otpRequired = false;
  erpStore.appointmentSettings.publicSlotsRequireOtp = false;
  erpStore.appointmentSettings.slotDurationMinutes = 15;
  erpStore.appointmentSettings.maxCustomersPerSlot = 1;
  erpStore.appointmentSettings.dailyCapacity = 30;
  erpStore.appointmentSettings.advanceBookingDays = 30;
  erpStore.appointmentSettings.maxServicesPerAppointment = 4;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
    assert.equal(cfgRes.status, 200);
    const serviceIds = (cfgRes.body.data.services as Array<{ serviceId: string }>)
      .slice(0, 3)
      .map((s) => s.serviceId);
    assert.equal(serviceIds.length, 3, 'Expected at least 3 bookable services');

    let targetDate = addDaysIstDate(getTodayIstDate(), 3);
    let slotsRes: HttpResult | null = null;
    for (let i = 0; i < 7; i += 1) {
      const candidate = addDaysIstDate(getTodayIstDate(), 3 + i);
      const r = await apiReq(
        baseUrl,
        'GET',
        `/api/public/appointments/slots?date=${candidate}&serviceIds=${encodeURIComponent(serviceIds.join(','))}`
      );
      if (r.status === 200 && r.body.data.isWorkingDay && !r.body.data.isClosed) {
        targetDate = candidate;
        slotsRes = r;
        break;
      }
    }
    assert.ok(slotsRes && slotsRes.status === 200, 'Expected open working day slots');
    assert.equal(slotsRes.body.data.requiredUnits, 3);
    assert.equal(slotsRes.body.data.requiredDurationMinutes, 45);

    const openSlot = (slotsRes.body.data.slots as Array<any>).find((s) => s.status === 'AVAILABLE');
    assert.ok(openSlot, 'Expected at least one open 3-unit slot');
    assert.equal(openSlot.baseSlotStatus, 'AVAILABLE');
    assert.equal(openSlot.slotAllocations.length, 3);

    // Frontend helper check must agree with Step 3 on the exact returned payload
    const frontendValidation = validateAppointmentSlotSelection({
      dayInfo: slotsRes.body.data,
      slotStartTime: openSlot.slotStartTime,
      requiredUnits: 3,
      requiredDurationMinutes: 45,
      baseSlotMinutes: 15,
    });
    assert.equal(frontendValidation.ok, true);

    // Step 5 confirm booking must succeed
    const bookRes = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceIds,
      serviceId: serviceIds[0],
      customerName: 'Multi Service Citizen',
      mobile: '9832998877',
      appointmentDate: targetDate,
      slotStartTime: openSlot.slotStartTime,
    });
    assert.equal(bookRes.status, 201, `Expected 201 booking success, got ${bookRes.status}: ${JSON.stringify(bookRes.body)}`);
    assert.equal(bookRes.body.data.slip.totalCapacityUnits, 3);
    assert.equal(bookRes.body.data.slip.totalDurationMinutes, 45);

    // Reload Step 3 slots: all 3 covered base slots must now be occupied (1/1) while the 4th stays open!
    const afterSlotsRes = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/slots?date=${targetDate}&serviceIds=${encodeURIComponent(serviceIds.join(','))}`
    );
    assert.equal(afterSlotsRes.status, 200);
    const afterSlots = afterSlotsRes.body.data.slots as Array<any>;
    for (const alloc of openSlot.slotAllocations as Array<{ slotStartTime: string }>) {
      const slotAfter = afterSlots.find((s) => s.slotStartTime === alloc.slotStartTime);
      assert.ok(slotAfter, `Expected slot ${alloc.slotStartTime}`);
      assert.equal(slotAfter.bookedCount, 1, `Slot ${alloc.slotStartTime} must show 1/1 occupied`);
      assert.equal(slotAfter.baseSlotStatus, 'BOOKED');
      assert.equal(slotAfter.status, 'BOOKED');
    }

    // Slot immediately after the 3-unit span (if not at lunch/closing) must still validate consistently
    const startIdx = afterSlots.findIndex((s) => s.slotStartTime === openSlot.slotStartTime);
    const fourthSlot = afterSlots[startIdx + 3];
    if (fourthSlot && fourthSlot.baseSlotStatus === 'AVAILABLE') {
      const checkFourth = validateAppointmentSlotSelection({
        dayInfo: afterSlotsRes.body.data,
        slotStartTime: fourthSlot.slotStartTime,
        requiredUnits: 3,
        requiredDurationMinutes: 45,
        baseSlotMinutes: 15,
      });
      assert.equal(
        checkFourth.ok,
        fourthSlot.status === 'AVAILABLE',
        'Frontend validation must match backend Step 3 availability for the slot after a 3-unit booking'
      );
    }

    // Attempting to re-book the same starting slot must fail with accurate 1/1 message
    const retryRes = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceIds,
      serviceId: serviceIds[0],
      customerName: 'Second Citizen',
      mobile: '9832998866',
      appointmentDate: targetDate,
      slotStartTime: openSlot.slotStartTime,
    });
    assert.equal(retryRes.status, 409);
    assert.ok(!String(retryRes.body.message).includes('(0/1) is full'), retryRes.body.message);
    assert.ok(String(retryRes.body.message).includes('1/1 booked, 0 remaining'), retryRes.body.message);
  } finally {
    server.close();
  }
});

test('Admin New Booking, Edit Appointment, and Reschedule allocate consecutive 15-minute IST slots for multi-service bookings', async () => {
  const { server, erpStore, securityStore } = startTestServer();
  erpStore.appointmentSettings.otpRequired = false;
  erpStore.appointmentSettings.slotDurationMinutes = 15;
  erpStore.appointmentSettings.maxCustomersPerSlot = 1;
  erpStore.appointmentSettings.dailyCapacity = 30;
  erpStore.appointmentSettings.advanceBookingDays = 30;
  erpStore.appointmentSettings.maxServicesPerAppointment = 4;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminSession = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const adminCookies = adminSession.cookies;

    const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
    assert.equal(cfgRes.status, 200);
    const liveSvcs = (cfgRes.body.data.services as Array<{ serviceId: string; price?: number; totalCustomerCharge?: number; customerCharge?: number }>).slice(0, 3);
    assert.equal(liveSvcs.length, 3, 'Expected at least 3 active services');
    const serviceIds = liveSvcs.map((s) => s.serviceId);
    const expectedTotalFee = liveSvcs.reduce(
      (sum, s) => sum + Number(s.price ?? s.totalCustomerCharge ?? s.customerCharge ?? 0),
      0
    );

    let targetDate = addDaysIstDate(getTodayIstDate(), 4);
    let initialSlotsRes: HttpResult | null = null;
    for (let i = 0; i < 7; i += 1) {
      const candidate = addDaysIstDate(getTodayIstDate(), 4 + i);
      const r = await apiReq(
        baseUrl,
        'GET',
        `/api/appointments/slots?date=${candidate}&serviceIds=${encodeURIComponent(serviceIds.join(','))}`,
        undefined,
        adminCookies
      );
      if (r.status === 200 && r.body.data.isWorkingDay && !r.body.data.isClosed) {
        targetDate = candidate;
        initialSlotsRes = r;
        break;
      }
    }
    assert.ok(initialSlotsRes && initialSlotsRes.status === 200, 'Expected open admin working day slots');
    assert.equal(initialSlotsRes.body.data.requiredUnits, 3);
    assert.equal(initialSlotsRes.body.data.requiredDurationMinutes, 45);
    const slots = initialSlotsRes.body.data.slots as Array<any>;
    const firstSlot = slots[0];
    assert.equal(firstSlot.slotStartTime, '09:30');
    assert.equal(firstSlot.bookingEndTime, '10:15');
    assert.deepEqual(
      firstSlot.slotAllocations.map((a: any) => a.slotStartTime),
      ['09:30', '09:45', '10:00']
    );

    // 1. Admin creates a 1-service booking at 09:30 (occupies 1 slot initially)
    const createSingleRes = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceIds: [serviceIds[0]],
        serviceId: serviceIds[0],
        customerName: 'Admin Multi Slot Citizen',
        mobile: '9832776655',
        appointmentDate: targetDate,
        slotStartTime: '09:30',
      },
      adminCookies
    );
    assert.equal(createSingleRes.status, 201, JSON.stringify(createSingleRes.body));
    const aptId = createSingleRes.body.data.appointment.appointmentId as string;
    assert.equal(createSingleRes.body.data.appointment.slotEndTime, '09:45');
    assert.deepEqual(createSingleRes.body.data.appointment.reservedSlots, ['09:30']);

    // 2. Another booking occupies 10:00 (09:30..10:15 must now overlap!)
    const blockerRes = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceIds: [serviceIds[0]],
        serviceId: serviceIds[0],
        customerName: 'Blocker Citizen',
        mobile: '9832776644',
        appointmentDate: targetDate,
        slotStartTime: '10:00',
      },
      adminCookies
    );
    assert.equal(blockerRes.status, 201, JSON.stringify(blockerRes.body));

    // 3. Edit slots query with excludeAppointmentId MUST disable 09:30 for 3 services (collides with 10:00)
    const editSlotsConflict = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slots?date=${targetDate}&serviceIds=${encodeURIComponent(serviceIds.join(','))}&excludeAppointmentId=${encodeURIComponent(aptId)}`,
      undefined,
      adminCookies
    );
    assert.equal(editSlotsConflict.status, 200);
    const editSlot0930 = (editSlotsConflict.body.data.slots as Array<any>).find((s) => s.slotStartTime === '09:30');
    assert.equal(editSlot0930.baseSlotStatus, 'AVAILABLE', 'Self slot 09:30 must be excluded from occupancy');
    assert.equal(editSlot0930.status, 'BOOKED', '09:30 cannot fit 3 consecutive slots because 10:00 is taken');
    assert.equal(editSlot0930.contiguousFit, false);

    // 4. PUT expanding to 3 services at 09:30 MUST fail 409 because 10:00 is occupied
    const editOverlapRes = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${encodeURIComponent(aptId)}`,
      {
        serviceIds,
        serviceId: serviceIds[0],
        customerName: 'Admin Multi Slot Citizen',
        mobile: '9832776655',
        appointmentDate: targetDate,
        slotStartTime: '09:30',
      },
      adminCookies
    );
    assert.equal(editOverlapRes.status, 409, `Expected 409 overlap conflict, got ${editOverlapRes.status}`);

    // 5. PUT expanding to 3 services at 10:15 (free window 10:15-11:00) MUST succeed and update all fields
    const editSuccessRes = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${encodeURIComponent(aptId)}`,
      {
        serviceIds,
        serviceId: serviceIds[0],
        customerName: 'Admin Multi Slot Citizen',
        mobile: '9832776655',
        appointmentDate: targetDate,
        slotStartTime: '10:15',
      },
      adminCookies
    );
    assert.equal(editSuccessRes.status, 200, JSON.stringify(editSuccessRes.body));
    const updated = editSuccessRes.body.data.appointment;
    assert.equal(updated.totalServices, 3);
    assert.equal(updated.totalDurationMinutes, 45);
    assert.equal(updated.totalCapacityUnits, 3);
    assert.equal(updated.totalFee, expectedTotalFee);
    assert.equal(updated.estimatedCharge, expectedTotalFee);
    assert.equal(updated.serviceItems.length, 3);
    assert.equal(
      updated.totalFee,
      updated.serviceItems.reduce((sum: number, item: any) => sum + Number(item.feeSnapshot || 0), 0)
    );
    assert.equal(updated.slotStartTime, '10:15');
    assert.equal(updated.slotEndTime, '11:00');
    assert.deepEqual(updated.reservedSlots, ['10:15', '10:30', '10:45']);
    assert.deepEqual(editSuccessRes.body.data.slip.reservedSlots, ['10:15', '10:30', '10:45']);

    // 6. Verify 15-min slot grid and daily cap: 09:30 freed, 10:00 occupied (1), 10:15/10:30/10:45 occupied (3) => 4/30
    const gridAfterEdit = await apiReq(
      baseUrl,
      'GET',
      `/api/appointments/slots?date=${targetDate}`,
      undefined,
      adminCookies
    );
    assert.equal(gridAfterEdit.status, 200);
    assert.equal(gridAfterEdit.body.data.bookedCount, 4, 'Daily cap must reflect blocker (1) + edited 3-slot appointment (3)');
    const gridSlots = gridAfterEdit.body.data.slots as Array<any>;
    assert.equal(gridSlots.find((s) => s.slotStartTime === '09:30').bookedCount, 0);
    assert.equal(gridSlots.find((s) => s.slotStartTime === '10:00').bookedCount, 1);
    assert.equal(gridSlots.find((s) => s.slotStartTime === '10:15').bookedCount, 1);
    assert.equal(gridSlots.find((s) => s.slotStartTime === '10:30').bookedCount, 1);
    assert.equal(gridSlots.find((s) => s.slotStartTime === '10:45').bookedCount, 1);
    assert.equal(gridSlots.find((s) => s.slotStartTime === '11:00').bookedCount, 0);

    // 7. Admin reschedule preserves full 45-min / 3-slot window
    const reschRes = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${encodeURIComponent(aptId)}/reschedule`,
      {
        appointmentDate: targetDate,
        slotStartTime: '11:00',
        reason: 'Customer requested later 3-slot window',
      },
      adminCookies
    );
    assert.equal(reschRes.status, 200, JSON.stringify(reschRes.body));
    assert.equal(reschRes.body.data.appointment.slotStartTime, '11:00');
    assert.equal(reschRes.body.data.appointment.slotEndTime, '11:45');
    assert.equal(reschRes.body.data.appointment.slotDurationMinutes, 45);
    assert.deepEqual(reschRes.body.data.appointment.reservedSlots, ['11:00', '11:15', '11:30']);
  } finally {
    server.close();
  }
});

test('Daily unit cap vs slot generation modes, unit-based summary, Admin/Staff past-slot override, and Public Portal isolation', async () => {
  // 1. Pure slot plan checks for cap=80 against default 09:30–16:00 (lunch 13:00–14:00, 15m => 22 base slots)
  const fixedPlan = resolveDailyCapSlotPlan({
    startTime: '09:30',
    endTime: '16:00',
    slotDurationMinutes: 15,
    lunchBreakEnabled: true,
    lunchStartTime: '13:00',
    lunchEndTime: '14:00',
    maxCustomersPerSlot: 1,
    dailyCapacity: 80,
    slotCapMode: 'FIXED_HOURS',
  });
  assert.equal(fixedPlan.baseSlotCount, 22);
  assert.equal(fixedPlan.totalSlotCount, 22);
  assert.equal(fixedPlan.slotUnitCapacity, 22);
  assert.equal(fixedPlan.shortfallUnits, 58);

  const parallelPlan = resolveDailyCapSlotPlan({
    startTime: '09:30',
    endTime: '16:00',
    slotDurationMinutes: 15,
    lunchBreakEnabled: true,
    lunchStartTime: '13:00',
    lunchEndTime: '14:00',
    maxCustomersPerSlot: 1,
    dailyCapacity: 80,
    slotCapMode: 'AUTO_PARALLEL_CAPACITY',
  });
  assert.equal(parallelPlan.totalSlotCount, 22);
  assert.equal(parallelPlan.effectiveMaxCustomersPerSlot, 4);
  assert.equal(parallelPlan.slotUnitCapacity, 88);
  assert.equal(parallelPlan.shortfallUnits, 0);

  const extendPlan = resolveDailyCapSlotPlan({
    startTime: '09:30',
    endTime: '16:00',
    slotDurationMinutes: 15,
    lunchBreakEnabled: true,
    lunchStartTime: '13:00',
    lunchEndTime: '14:00',
    maxCustomersPerSlot: 1,
    dailyCapacity: 80,
    slotCapMode: 'AUTO_EXTEND_HOURS',
  });
  assert.ok(extendPlan.extendedSlotsAdded > 0, 'AUTO_EXTEND_HOURS must append slots after 16:00');
  assert.equal(extendPlan.effectiveEndTime, '23:45', 'Should stop at max 23:45 IST');
  assert.ok(extendPlan.totalSlotCount > 22);
  assert.equal(extendPlan.shortfallUnits, Math.max(0, 80 - extendPlan.slotUnitCapacity));

  const { server, erpStore, securityStore } = startTestServer();
  erpStore.appointmentSettings.otpRequired = false;
  erpStore.appointmentSettings.publicSlotsRequireOtp = false;
  erpStore.appointmentSettings.slotDurationMinutes = 15;
  erpStore.appointmentSettings.maxCustomersPerSlot = 1;
  erpStore.appointmentSettings.dailyCapacity = 30;
  erpStore.appointmentSettings.advanceBookingDays = 30;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminSession = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const adminCookies = adminSession.cookies;

    const staffUser = await createTestUser(baseUrl, adminCookies, { role: 'STAFF' });
    const staffSession = await performFourLayerLogin(
      baseUrl,
      securityStore,
      staffUser.userId,
      staffUser.password
    );
    const staffCookies = staffSession.cookies;

    // Admin updates daily cap to 80 with AUTO_PARALLEL_CAPACITY
    const saveSet = await apiReq(
      baseUrl,
      'PUT',
      '/api/appointments/settings',
      {
        dailyCapacity: 80,
        maxCustomersPerSlot: 1,
        slotCapMode: 'AUTO_PARALLEL_CAPACITY',
      },
      adminCookies
    );
    assert.equal(saveSet.status, 200, JSON.stringify(saveSet.body));
    assert.equal(saveSet.body.data.settings.slotCapMode, 'AUTO_PARALLEL_CAPACITY');
    assert.equal(saveSet.body.data.settings.dailyCapacity, 80);

    const cfgRes = await apiReq(baseUrl, 'GET', '/api/public/appointments/config');
    assert.equal(cfgRes.status, 200);
    const serviceIds = (cfgRes.body.data.services as Array<{ serviceId: string }>)
      .slice(0, 2)
      .map((s) => s.serviceId);

    // Pick a future working day
    let futureDate = addDaysIstDate(getTodayIstDate(), 3);
    for (let i = 0; i < 7; i += 1) {
      const candidate = addDaysIstDate(getTodayIstDate(), 3 + i);
      const r = await apiReq(baseUrl, 'GET', `/api/appointments/slots?date=${candidate}`, undefined, adminCookies);
      if (r.status === 200 && r.body.data.isWorkingDay && !r.body.data.isClosed) {
        futureDate = candidate;
        break;
      }
    }

    // Verify Admin slots endpoint reflects scaled capacity
    const adminSlots = await apiReq(baseUrl, 'GET', `/api/appointments/slots?date=${futureDate}`, undefined, adminCookies);
    assert.equal(adminSlots.status, 200);
    assert.equal(adminSlots.body.data.dailyCapacity, 80);
    assert.equal(adminSlots.body.data.maxCustomersPerSlot, 4);
    assert.equal(adminSlots.body.data.slotUnitCapacity, 88);
    assert.equal(adminSlots.body.data.shortfallUnits, 0);
    assert.equal(adminSlots.body.data.allowPastSlotOverride, true);

    // Verify unit-based summary matches occupied units (2 units for 1 booking of 2 services)
    const twoSvcCreate = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceIds,
        customerName: 'Unit Summary Citizen',
        mobile: '9832445566',
        appointmentDate: futureDate,
        slotStartTime: '09:30',
      },
      adminCookies
    );
    assert.equal(twoSvcCreate.status, 201, JSON.stringify(twoSvcCreate.body));
    const listRes = await apiReq(baseUrl, 'GET', `/api/appointments?date=${futureDate}`, undefined, adminCookies);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.summary.occupiedUnitsForDate, 2);
    assert.equal(listRes.body.data.summary.remainingForDate, 78);
    assert.equal(listRes.body.data.summary.dailyCapacity, 80);
    assert.equal(listRes.body.data.summary.slotUnitCapacity, 88);

    // Pick a past working day
    let pastDate = addDaysIstDate(getTodayIstDate(), -1);
    for (let i = 1; i <= 7; i += 1) {
      const candidate = addDaysIstDate(getTodayIstDate(), -i);
      const r = await apiReq(baseUrl, 'GET', `/api/appointments/slots?date=${candidate}`, undefined, adminCookies);
      if (r.status === 200 && r.body.data.isWorkingDay && !r.body.data.isClosed) {
        pastDate = candidate;
        break;
      }
    }

    // Public Portal must isolate override flag and reject past date even if caller sends override booleans
    const pubSlots = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${futureDate}`);
    assert.equal(pubSlots.status, 200);
    assert.equal(pubSlots.body.data.allowPastSlotOverride, false);
    assert.equal(pubSlots.body.data.isPublicPortal, true);

    const pubPastBook = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceIds: [serviceIds[0]],
      customerName: 'Public Override Attempt',
      mobile: '9832112233',
      appointmentDate: pastDate,
      slotStartTime: '10:00',
      pastSlotOverride: true,
      capacityOverride: true,
      overrideReason: 'Should never work publicly',
    });
    assert.equal(pubPastBook.status, 400);

    // Staff attempting capacityOverride must still receive 403
    const staffCapDenied = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceIds: [serviceIds[0]],
        customerName: 'Staff Cap Attempt',
        mobile: '9832112244',
        appointmentDate: futureDate,
        slotStartTime: '10:00',
        capacityOverride: true,
        overrideReason: 'Not allowed for staff',
      },
      staffCookies
    );
    assert.equal(staffCapDenied.status, 403);

    // Staff pastSlotOverride without reason must fail validation
    const staffPastNoReason = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceIds: [serviceIds[0]],
        customerName: 'Staff Past No Reason',
        mobile: '9832112255',
        appointmentDate: pastDate,
        slotStartTime: '10:00',
        pastSlotOverride: true,
      },
      staffCookies
    );
    assert.equal(staffPastNoReason.status, 422);

    // Staff pastSlotOverride WITH reason succeeds & records audit flag
    const staffPastOk = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceIds: [serviceIds[0]],
        customerName: 'Staff Past Override Citizen',
        mobile: '9832112266',
        appointmentDate: pastDate,
        slotStartTime: '10:00',
        pastSlotOverride: true,
        overrideReason: 'Walk-in token reconciled after counter power outage',
      },
      staffCookies
    );
    assert.equal(staffPastOk.status, 201, JSON.stringify(staffPastOk.body));
    const pastApt = staffPastOk.body.data.appointment;
    const pastToken = staffPastOk.body.data.trackingToken as string;
    assert.equal(pastApt.pastSlotOverride, true);
    assert.equal(pastApt.overrideLabel, 'Admin Override / Past Slot');
    assert.ok(
      (pastApt.auditHistory as Array<{ action: string }>).some((a) => a.action === 'PAST_SLOT_OVERRIDE'),
      'Expected PAST_SLOT_OVERRIDE entry in auditHistory'
    );

    // Public tracking slip must NEVER leak pastSlotOverride / pastSlotOverrideReason / overrideLabel
    const pubTrack = await apiReq(
      baseUrl,
      'GET',
      `/api/public/appointments/track?appointmentId=${encodeURIComponent(pastApt.appointmentId)}&token=${encodeURIComponent(pastToken)}`
    );
    assert.equal(pubTrack.status, 200);
    assert.equal(pubTrack.body.data.appointment.pastSlotOverride, undefined);
    assert.equal(pubTrack.body.data.appointment.pastSlotOverrideReason, undefined);
    assert.equal(pubTrack.body.data.appointment.overrideLabel, undefined);
  } finally {
    server.close();
  }
});



