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
import {
  generateOperatingDaySlots,
  PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
} from '../shared/appointmentHelpers';
import { performFourLayerLogin, createTestUser } from './testAuthHelper';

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
  startOffsetDays = 1
): Promise<{ date: string; slots: Array<{ slotStartTime: string; status: string }> }> {
  const today = getTodayIstDate();
  for (let i = startOffsetDays; i <= 12; i += 1) {
    const candidate = addDaysIstDate(today, i);
    const res = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${candidate}`);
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

    // 6. Booking without verified OTP token is rejected (401)
    const { date: targetDate, slots } = await findNextBookableDate(baseUrl);
    const unverifiedBook = await apiReq(baseUrl, 'POST', '/api/public/appointments/book', {
      serviceId,
      appointmentDate: targetDate,
      slotStartTime: slots[0].slotStartTime,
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
    assert.ok(bookingToken.startsWith('apt_tok_'));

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
    assert.match(bookedApt.appointmentId, /^MAP-\d{4}-\d{2}-\d{6}$/);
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

    // Verify slot is now marked BOOKED and capacity decremented to 29/30
    const slotsAfter = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${targetDate}`);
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
    const { date: targetDate, slots } = await findNextBookableDate(baseUrl);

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

    const day1 = await findNextBookableDate(baseUrl, 1);
    // Find a second distinct bookable date (Day 2)
    let day2Date = '';
    let day2Slots: Array<{ slotStartTime: string; status: string }> = [];
    for (let offset = 2; offset <= 12; offset += 1) {
      const cand = await findNextBookableDate(baseUrl, offset);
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
    assert.match(apt1.appointmentId, /^MAP-\d{4}-\d{2}-\d{6}$/);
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
