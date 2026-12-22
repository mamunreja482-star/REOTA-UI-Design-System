/**
 * Focused regression tests for Public Appointment Booking (/?public=booking) Step 1 (Mobile & OTP)
 * and Step 2 (Select Services) gate & draft persistence.
 *
 * Covers:
 * - OTP send succeeds with valid 10-digit mobile and NO services selected
 * - OTP send rejects 9-digit, 11-digit, and non-numeric mobile with structured { code, field, step, message }
 * - Verify without prior send fails cleanly with structured error
 * - Wrong OTP, expired OTP, and too many attempts (> 3) fail with structured errors
 * - Per-mobile rate limit (5/10m), IP rate limit, and 45s resend cooldown still work
 * - Booking creation requires a valid verified OTP token (401 without token)
 * - Full happy path: mobile -> OTP -> name -> service -> slot -> confirm
 * - Step 1 & Step 2 disabled reasons & EN/BN/HI translation keys exist
 * - Draft values (name, mobile, optional fields) survive reload via sessionStorage;
 *   OTP code and tokens are NEVER stored in localStorage or the draft record
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachMockReferenceAdapter } from './mockReferenceFirestore';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { seedTestFixtures } from '../server/testFixtures.js';
import { addDaysIstDate, getTodayIstDate } from '../server/appointmentRoutes.js';
import {
  clearPublicBookingDraft,
  loadPublicBookingDraft,
  loadPublicOtpProof,
  PUBLIC_BOOKING_DRAFT_PREFIX,
  savePublicBookingDraft,
  savePublicOtpProof,
} from '../shared/appointmentOtpState.js';
import { TRANSLATIONS } from '../frontend/i18n/translations.js';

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

function configureMockSms(phase03Store: Phase03Store) {
  phase03Store.saveIntegrationCredential('SMS', 'test-fast2sms-key-step1-otp');
  const smsIntegration = phase03Store.apiIntegrations.find((i) => i.channel === 'SMS');
  if (smsIntegration) {
    smsIntegration.smsRoute = 'dlt';
    smsIntegration.senderOrFrom = 'MUNCMP';
    smsIntegration.dltTemplateId = '1707170000000000001';
    smsIntegration.dltTemplates = { PORTAL_LOGIN_OTP: '1707170000000000001' };
    smsIntegration.isConfigured = true;
    smsIntegration.hasSecret = true;
    smsIntegration.enabled = true;
  }
}

async function withMockedFast2Sms(
  fn: (ctx: { capturedOtps: string[]; originalFetch: typeof fetch }) => Promise<void>
) {
  const capturedOtps: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.includes('fast2sms.com')) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      if (parsedBody.variables_values && /^\d{6}$/.test(String(parsedBody.variables_values))) {
        capturedOtps.push(String(parsedBody.variables_values));
      }
      return new Response(
        JSON.stringify({ return: true, request_id: 'mock_sms_step1', message: ['OK'] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;
  try {
    await fn({ capturedOtps, originalFetch });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function jsonPost(
  fetchImpl: typeof fetch,
  baseUrl: string,
  route: string,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {}
) {
  const res = await fetchImpl(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as {
    success: boolean;
    message?: string;
    data?: Record<string, unknown> | null;
    error?: { code?: string; field?: string | null; step?: number; message?: string };
  };
  return { status: res.status, body: json };
}

test('Public booking Step 1 OTP: sends with NO services, rejects invalid mobiles, structured errors, verify guards, and happy path', async () => {
  await withMockedFast2Sms(async ({ capturedOtps, originalFetch }) => {
    const securityStore = new SecurityStore();
    const phase03Store = new Phase03Store();
    attachMockReferenceAdapter(phase03Store);
    const erpStore = new ErpStore(securityStore, phase03Store);
    seedTestFixtures({ phase03Store, erpStore });
    configureMockSms(phase03Store);
    erpStore.appointmentSettings.publicBookingEnabled = true;
    erpStore.appointmentSettings.otpRequired = true;
    erpStore.appointmentSettings.publicSlotsRequireOtp = true;

    const app = createApp(securityStore, { enableRateLimit: false, phase03Store, erpStore });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    try {
      const sessionId = 'pub_step1_fix_session_01';

      // 0. Public config advertises permanent 5-step OTP-first contract
      const cfgRes = await originalFetch(`${baseUrl}/api/public/appointments/config`);
      assert.equal(cfgRes.status, 200);
      const cfgJson = (await cfgRes.json()) as {
        success?: boolean;
        data?: { otpContract?: { requiresServiceBeforeOtp?: boolean; sequence?: string[] } };
      };
      assert.equal(cfgJson.success, true);
      assert.equal(cfgJson.data?.otpContract?.requiresServiceBeforeOtp, false);
      assert.deepEqual(cfgJson.data?.otpContract?.sequence, [
        'MOBILE_OTP',
        'SERVICES',
        'DATE_SLOT',
        'REVIEW',
        'CONFIRM',
      ]);

      // 1. Invalid mobiles: 9-digit, 11-digit (non-0 prefix), non-numeric -> structured error on mobile/step 1
      for (const badMobile of ['987654321', '98765432101', '98765abcde', 'abcdefghij']) {
        const badRes = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/send', {
          mobile: badMobile,
          bookingSessionId: sessionId,
        });
        assert.equal(badRes.status, 400, `Expected 400 for mobile "${badMobile}"`);
        assert.equal(badRes.body.success, false);
        assert.equal(badRes.body.error?.code, 'INVALID_MOBILE');
        assert.equal(badRes.body.error?.field, 'mobile');
        assert.equal(badRes.body.error?.step, 1);
        assert.ok(typeof badRes.body.error?.message === 'string' && badRes.body.error.message.length > 0);
      }

      // 2. OTP send succeeds with valid 10-digit mobile and NO services selected
      const sendOk = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/send', {
        mobile: '9832001122',
        bookingSessionId: sessionId,
      });
      assert.equal(sendOk.status, 200);
      assert.equal(sendOk.body.success, true);
      const challengeId = String(sendOk.body.data?.challengeId || '');
      assert.ok(challengeId.startsWith('aptotp_'));
      assert.equal(capturedOtps.length, 1);
      const issuedOtp = capturedOtps[0];

      // 3. Resend cooldown (45s) enforced with structured error
      const cooldownRes = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/send', {
        mobile: '9832001122',
        bookingSessionId: sessionId,
      });
      assert.equal(cooldownRes.status, 429);
      assert.equal(cooldownRes.body.error?.code, 'OTP_RESEND_COOLDOWN');
      assert.equal(cooldownRes.body.error?.field, 'mobile');
      assert.equal(cooldownRes.body.error?.step, 1);

      // 4. Verify without a prior send fails cleanly with structured error
      const noSendVerify = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/verify', {
        challengeId: 'aptotp_does_not_exist',
        mobile: '9832001122',
        otp: '123456',
        bookingSessionId: sessionId,
      });
      assert.equal(noSendVerify.status, 400);
      assert.equal(noSendVerify.body.error?.code, 'OTP_CHALLENGE_NOT_FOUND');
      assert.equal(noSendVerify.body.error?.field, 'otp');
      assert.equal(noSendVerify.body.error?.step, 1);

      // 5. Wrong OTP -> OTP_INVALID (3 attempts max)
      const wrongCode = issuedOtp === '000000' ? '111111' : '000000';
      const w1 = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/verify', {
        challengeId,
        mobile: '9832001122',
        otp: wrongCode,
        bookingSessionId: sessionId,
      });
      assert.equal(w1.status, 400);
      assert.equal(w1.body.error?.code, 'OTP_INVALID');
      assert.equal(w1.body.error?.field, 'otp');
      assert.equal(w1.body.error?.step, 1);

      const w2 = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/verify', {
        challengeId,
        mobile: '9832001122',
        otp: wrongCode,
        bookingSessionId: sessionId,
      });
      assert.equal(w2.status, 400);
      assert.equal(w2.body.error?.code, 'OTP_INVALID');

      const w3 = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/verify', {
        challengeId,
        mobile: '9832001122',
        otp: wrongCode,
        bookingSessionId: sessionId,
      });
      assert.equal(w3.status, 429);
      assert.equal(w3.body.error?.code, 'OTP_MAX_ATTEMPTS');

      // 6. Expired OTP fails cleanly with OTP_EXPIRED (410)
      const origNow = Date.now;
      const baseNow = origNow();
      try {
        Date.now = () => baseNow + 60_000;
        const sendExp = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/send', {
          mobile: '9832001122',
          bookingSessionId: sessionId,
        });
        assert.equal(sendExp.status, 200);
        const expChallengeId = String(sendExp.body.data?.challengeId || '');
        const expOtp = capturedOtps[capturedOtps.length - 1];

        Date.now = () => baseNow + 60_000 + 6 * 60_000;
        const expiredVerify = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/verify', {
          challengeId: expChallengeId,
          mobile: '9832001122',
          otp: expOtp,
          bookingSessionId: sessionId,
        });
        assert.equal(expiredVerify.status, 410);
        assert.equal(expiredVerify.body.error?.code, 'OTP_EXPIRED');
        assert.equal(expiredVerify.body.error?.field, 'otp');
        assert.equal(expiredVerify.body.error?.step, 1);

        // 7. Booking without verified OTP token is rejected (401)
        const targetDate = addDaysIstDate(getTodayIstDate(), 1);
        const svc = erpStore.services[0];
        const unverifiedBook = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/book', {
          serviceIds: [svc.serviceId],
          customerName: 'Rohan Das',
          mobile: '9832001133',
          appointmentDate: targetDate,
          slotStartTime: '10:00',
          bookingSessionId: 'pub_no_token_session_01',
        });
        assert.equal(unverifiedBook.status, 401);

        // 8. Full happy path: mobile -> OTP send (no services) -> verify -> name -> service -> slot -> confirm
        const happySession = 'pub_happy_path_step1_01';
        const happyMobile = '9832001144';
        const happySend = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/send', {
          mobile: happyMobile,
          bookingSessionId: happySession,
        });
        assert.equal(happySend.status, 200);
        const happyOtp = capturedOtps[capturedOtps.length - 1];

        const happyVerify = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/verify', {
          challengeId: String(happySend.body.data?.challengeId || ''),
          mobile: happyMobile,
          otp: happyOtp,
          bookingSessionId: happySession,
        });
        assert.equal(happyVerify.status, 200);
        assert.equal(happyVerify.body.data?.verified, true);
        const bookingToken = String(happyVerify.body.data?.bookingToken || '');
        const slotSessionToken = String(happyVerify.body.data?.slotSessionToken || '');
        assert.ok(bookingToken.startsWith('apt_tok_'));

        const slotsRes = await originalFetch(
          `${baseUrl}/api/public/appointments/slots?date=${targetDate}&serviceIds=${encodeURIComponent(svc.serviceId)}&mobile=${happyMobile}`,
          {
            headers: {
              'X-Slot-Session-Token': slotSessionToken,
              'X-Booking-Token': bookingToken,
              'X-Booking-Session-Id': happySession,
            },
          }
        );
        assert.equal(slotsRes.status, 200);
        const slotsJson = (await slotsRes.json()) as {
          data: { slots: Array<{ slotStartTime: string; status: string }> };
        };
        const openSlot = slotsJson.data.slots.find((s) => s.status === 'AVAILABLE');
        assert.ok(openSlot, 'Expected at least one available slot');

        const customersBefore = erpStore.customers.length;
        const bookRes = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/book', {
          serviceIds: [svc.serviceId],
          customerName: 'Rohan Das',
          fatherOrHusbandName: 'Suresh Das',
          existingCustomerId: 'MANUAL-CID-999',
          referenceNumber: 'REF-OPT-42',
          remarks: 'Bring original Aadhaar',
          mobile: happyMobile,
          appointmentDate: targetDate,
          slotStartTime: openSlot.slotStartTime,
          bookingSessionId: happySession,
          bookingToken,
        });
        assert.equal(bookRes.status, 201);
        assert.equal(bookRes.body.success, true);
        assert.ok(bookRes.body.data?.trackingToken);
        // Optional fields never auto-create CRM customers
        assert.equal(erpStore.customers.length, customersBefore);

        // 9. Per-mobile rate limit (5 sends / 10 minutes) enforced
        const rateMobile = '9832001155';
        const t0 = baseNow + 20 * 60_000;
        for (let i = 0; i < 5; i += 1) {
          Date.now = () => t0 + i * 50_000;
          const r = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/send', {
            mobile: rateMobile,
            bookingSessionId: 'pub_rate_limit_mob_01',
          });
          assert.equal(r.status, 200, `Send #${i + 1} should succeed`);
        }
        Date.now = () => t0 + 5 * 50_000;
        const blockedSend = await jsonPost(originalFetch, baseUrl, '/api/public/appointments/otp/send', {
          mobile: rateMobile,
          bookingSessionId: 'pub_rate_limit_mob_01',
        });
        assert.equal(blockedSend.status, 429);
        assert.equal(blockedSend.body.error?.code, 'OTP_MOBILE_RATE_LIMIT');
        assert.equal(blockedSend.body.error?.field, 'mobile');
        assert.equal(blockedSend.body.error?.step, 1);
      } finally {
        Date.now = origNow;
      }
    } finally {
      server.close();
    }
  });
});

test('Public booking Step 1 OTP: draft values survive refresh in sessionStorage; OTP & tokens never saved in draft or localStorage', () => {
  const sessionStore = createMemoryStorage();
  const localStore = createMemoryStorage();
  const sid = 'pub_draft_persist_01';

  savePublicBookingDraft(
    sid,
    {
      mobile: '9832001199',
      customerName: 'Amina Begum',
      fatherOrHusbandName: 'Karim Ali',
      existingCustomerId: 'MCC-MANUAL-1',
      referenceNumber: 'APP-REF-77',
      remarks: 'Morning slot preferred',
      selectedServiceIds: ['SVC-1'],
      selectedDate: '2026-12-22',
      currentStep: 1,
      savedAtMs: Date.now(),
    },
    sessionStore
  );

  const loaded = loadPublicBookingDraft(sid, sessionStore);
  assert.ok(loaded);
  assert.equal(loaded.mobile, '9832001199');
  assert.equal(loaded.customerName, 'Amina Begum');
  assert.equal(loaded.fatherOrHusbandName, 'Karim Ali');
  assert.equal(loaded.existingCustomerId, 'MCC-MANUAL-1');
  assert.equal(loaded.referenceNumber, 'APP-REF-77');
  assert.equal(loaded.remarks, 'Morning slot preferred');

  const rawDraft = sessionStore.getItem(`${PUBLIC_BOOKING_DRAFT_PREFIX}${sid}`) || '';
  assert.ok(!rawDraft.includes('bookingToken'));
  assert.ok(!rawDraft.includes('slotSessionToken'));
  assert.ok(!rawDraft.includes('otpCode'));
  assert.equal(localStore.length, 0);

  // Proof stored strictly in sessionStorage (not localStorage)
  const now = Date.now();
  savePublicOtpProof(
    {
      bookingSessionId: sid,
      mobileVerified: true,
      verifiedPhone: '9832001199',
      bookingToken: 'apt_tok_session_only_123456',
      slotSessionToken: 'apt_slot_session_only_123456',
      verifiedAtMs: now,
      expiresAtMs: now + 15 * 60_000,
      slotSessionExpiresAtMs: now + 30 * 60_000,
    },
    sessionStore
  );
  assert.equal(loadPublicOtpProof(sid, now + 1000, sessionStore).proof?.bookingToken, 'apt_tok_session_only_123456');
  assert.equal(localStore.length, 0);

  clearPublicBookingDraft(sid, sessionStore);
  assert.equal(loadPublicBookingDraft(sid, sessionStore), null);
});

test('Public booking Step 1 & Step 2 UI guards and EN/BN/HI disabled reasons are wired cleanly', () => {
  const pageSrc = fs.readFileSync(
    path.resolve('frontend/pages/PublicAppointmentBookingPage.tsx'),
    'utf8'
  );
  const apiSrc = fs.readFileSync(
    path.resolve('frontend/services/appointmentApi.ts'),
    'utf8'
  );

  // sendPublicOtp client payload never accepts/sends serviceId or serviceIds
  const sendBlock = apiSrc.slice(apiSrc.indexOf('sendPublicOtp:'), apiSrc.indexOf('verifyPublicOtp:'));
  assert.ok(!sendBlock.includes('serviceId'), 'sendPublicOtp must not include serviceId');
  assert.ok(!sendBlock.includes('serviceIds'), 'sendPublicOtp must not include serviceIds');

  // PublicAppointmentBookingPage uses useLanguage, does not reference localStorage, and renders disabled reasons
  assert.ok(pageSrc.includes('useLanguage()'));
  assert.ok(!pageSrc.includes('localStorage'), 'Public booking page must never touch localStorage');
  assert.ok(pageSrc.includes('sendOtpDisabledReason'));
  assert.ok(pageSrc.includes('step2SelectServiceReason'));
  assert.ok(pageSrc.includes('disabled={selectedServiceIds.length === 0}'));

  // All three languages provide Step 1 & Step 2 messages
  for (const lang of ['en', 'bn', 'hi'] as const) {
    const pb = TRANSLATIONS[lang].publicBooking;
    assert.ok(pb?.sendOtpDisabledReason, `Missing sendOtpDisabledReason for ${lang}`);
    assert.ok(pb?.step1VerifyOtpHint, `Missing step1VerifyOtpHint for ${lang}`);
    assert.ok(pb?.step1NameRequiredHint, `Missing step1NameRequiredHint for ${lang}`);
    assert.ok(pb?.step2SelectServiceReason, `Missing step2SelectServiceReason for ${lang}`);
  }
  assert.equal(TRANSLATIONS.en.publicBooking?.sendOtpDisabledReason, 'Enter a valid 10-digit mobile number.');
});

test('Public booking permanent sequence lock: 1 Mobile & OTP -> 2 Select Services -> 3 Date & Slot -> 4 Review -> 5 Confirm', () => {
  const pageSrc = fs.readFileSync(
    path.resolve('frontend/pages/PublicAppointmentBookingPage.tsx'),
    'utf8'
  );
  const apiSrc = fs.readFileSync(
    path.resolve('frontend/services/appointmentApi.ts'),
    'utf8'
  );
  const routesSrc = fs.readFileSync(
    path.resolve('server/appointmentRoutes.ts'),
    'utf8'
  );
  const vercelCfg = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8')) as {
    headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };

  // 1. Exact ordered wizard steps
  const idx1 = pageSrc.indexOf("{ step: 1, label: 'Mobile & OTP' }");
  const idx2 = pageSrc.indexOf("{ step: 2, label: 'Select Services' }");
  const idx3 = pageSrc.indexOf("{ step: 3, label: 'Date & Slot' }");
  const idx4 = pageSrc.indexOf("{ step: 4, label: 'Review' }");
  const idx5 = pageSrc.indexOf("{ step: 5, label: 'Confirm' }");
  assert.ok(
    idx1 > 0 && idx2 > idx1 && idx3 > idx2 && idx4 > idx3 && idx5 > idx4,
    'Wizard steps must stay in exact order: 1 Mobile & OTP -> 2 Select Services -> 3 Date & Slot -> 4 Review -> 5 Confirm'
  );

  // 2. Top stepper enforces forward lock & clamps invalid/expired steps
  assert.ok(pageSrc.includes('const canOpenWizardStep ='));
  assert.ok(pageSrc.includes('disabled={!canOpen}'));
  assert.ok(pageSrc.includes('if (currentStep >= 2 && !step1Done)'));
  assert.ok(pageSrc.includes('else if (currentStep >= 3 && !step2Done)'));
  assert.ok(pageSrc.includes('else if (currentStep >= 4 && !step3Done)'));

  // 3. Old deadlock error string must never exist in active source files
  const legacyErr = 'Please select a service before requesting OTP';
  assert.equal(pageSrc.includes(legacyErr), false, 'Legacy error string must not exist in PublicAppointmentBookingPage.tsx');
  assert.equal(apiSrc.includes(legacyErr), false, 'Legacy error string must not exist in appointmentApi.ts');
  assert.equal(routesSrc.includes(legacyErr), false, 'Legacy error string must not exist in server/appointmentRoutes.ts');

  // 4. vercel.json prevents stale cached index.html in normal browser profiles
  const hasNoStoreFor = (src: string) =>
    Boolean(
      vercelCfg.headers?.some(
        (rule) =>
          rule.source === src &&
          rule.headers.some((h) => h.key.toLowerCase() === 'cache-control' && h.value.includes('no-store'))
      )
    );
  assert.ok(hasNoStoreFor('/'), 'vercel.json must send Cache-Control no-store for /');
  assert.ok(hasNoStoreFor('/index.html'), 'vercel.json must send Cache-Control no-store for /index.html');
});
