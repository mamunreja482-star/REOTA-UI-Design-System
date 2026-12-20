import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  clearPublicOtpProof,
  evaluatePublicOtpGate,
  loadOrCreatePublicBookingSessionId,
  loadPublicOtpProof,
  normalizeIndianMobile10,
  PublicOtpProof,
  savePublicOtpProof,
} from '../shared/appointmentOtpState.js';
import { createApp } from '../server/app.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { seedTestFixtures } from '../server/testFixtures.js';
import { addDaysIstDate, getTodayIstDate } from '../server/appointmentRoutes.js';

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

test('Public booking OTP gate — phone normalization & single Step 2/Step 3 evaluation', () => {
  assert.equal(normalizeIndianMobile10('+91 98765-43210'), '9876543210');
  assert.equal(normalizeIndianMobile10('09876543210'), '9876543210');
  assert.equal(normalizeIndianMobile10('9876543210'), '9876543210');

  const now = 1_760_000_000_000;
  const sessionId = 'pub_session_test_12345';

  // Not verified yet
  const unverified = evaluatePublicOtpGate({
    otpRequired: true,
    slotsRequireOtp: true,
    currentMobile: '9876543210',
    bookingSessionId: sessionId,
    proof: null,
    nowMs: now,
  });
  assert.equal(unverified.unlocked, false);
  assert.equal(unverified.reason, 'NOT_VERIFIED');

  // Verified with bookingToken ONLY (e.g. cold slotSessionToken) unlocks Step 3 cleanly
  const bookingOnlyProof: PublicOtpProof = {
    bookingSessionId: sessionId,
    mobileVerified: true,
    verifiedPhone: '+91 98765-43210',
    bookingToken: 'apt_tok_1234567890abcdef1234',
    slotSessionToken: null,
    verifiedAtMs: now,
    expiresAtMs: now + 15 * 60_000,
    slotSessionExpiresAtMs: null,
  };
  const validBookingOnly = evaluatePublicOtpGate({
    otpRequired: true,
    slotsRequireOtp: true,
    currentMobile: '9876543210',
    bookingSessionId: sessionId,
    proof: bookingOnlyProof,
    nowMs: now + 1000,
  });
  assert.equal(validBookingOnly.unlocked, true);
  assert.equal(validBookingOnly.reason, 'VALID');
  assert.equal(validBookingOnly.hasBookingToken, true);
  assert.equal(validBookingOnly.hasSlotSessionToken, false);

  // Phone changed after verification -> locked with PHONE_CHANGED
  const phoneChanged = evaluatePublicOtpGate({
    otpRequired: true,
    slotsRequireOtp: true,
    currentMobile: '9123456789',
    bookingSessionId: sessionId,
    proof: bookingOnlyProof,
    nowMs: now + 1000,
  });
  assert.equal(phoneChanged.unlocked, false);
  assert.equal(phoneChanged.reason, 'PHONE_CHANGED');

  // Expired TTL -> locked with EXPIRED
  const expired = evaluatePublicOtpGate({
    otpRequired: true,
    slotsRequireOtp: true,
    currentMobile: '9876543210',
    bookingSessionId: sessionId,
    proof: bookingOnlyProof,
    nowMs: now + 16 * 60_000,
  });
  assert.equal(expired.unlocked, false);
  assert.equal(expired.reason, 'EXPIRED');

  // Mismatched booking session -> locked
  const wrongSession = evaluatePublicOtpGate({
    otpRequired: true,
    slotsRequireOtp: true,
    currentMobile: '9876543210',
    bookingSessionId: 'pub_other_session_999',
    proof: bookingOnlyProof,
    nowMs: now + 1000,
  });
  assert.equal(wrongSession.unlocked, false);
  assert.equal(wrongSession.reason, 'NOT_VERIFIED');
});

test('Public booking OTP gate — sessionStorage persistence scoped by bookingSessionId', () => {
  const storage = createMemoryStorage();
  const sid1 = loadOrCreatePublicBookingSessionId(storage);
  const sid2 = loadOrCreatePublicBookingSessionId(storage);
  assert.equal(sid1, sid2, 'Reload should reuse same booking session ID');

  const now = Date.now();
  savePublicOtpProof(
    {
      bookingSessionId: sid1,
      mobileVerified: true,
      verifiedPhone: '+919876543210',
      bookingToken: 'apt_tok_persist_1234567890',
      slotSessionToken: 'apt_slot_persist_1234567890',
      verifiedAtMs: now,
      expiresAtMs: now + 15 * 60_000,
      slotSessionExpiresAtMs: now + 30 * 60_000,
    },
    storage
  );

  const loaded = loadPublicOtpProof(sid1, now + 5000, storage);
  assert.equal(loaded.expired, false);
  assert.equal(loaded.proof?.verifiedPhone, '9876543210');
  assert.equal(loaded.proof?.bookingToken, 'apt_tok_persist_1234567890');

  // Expired load clears storage automatically
  const afterExpiry = loadPublicOtpProof(sid1, now + 31 * 60_000, storage);
  assert.equal(afterExpiry.expired, true);
  assert.equal(afterExpiry.proof, null);

  // Explicit clear works
  clearPublicOtpProof(sid1, storage);
  assert.equal(loadPublicOtpProof(sid1, now, storage).proof, null);
});

test('Public booking OTP gate — backend /slots accepts slotSessionToken OR valid bookingToken & blocks unverified', async () => {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  seedTestFixtures({ phase03Store, erpStore });

  phase03Store.saveIntegrationCredential('SMS', 'test-fast2sms-key-12345');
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

  let capturedOtp = '';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.includes('fast2sms.com')) {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      if (parsedBody.variables_values && /^\d{6}$/.test(String(parsedBody.variables_values))) {
        capturedOtp = String(parsedBody.variables_values);
      }
      return new Response(JSON.stringify({ return: true, request_id: 'mock_sms_1', message: ['OK'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const app = createApp(securityStore, { enableRateLimit: false, phase03Store, erpStore });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    erpStore.appointmentSettings.publicSlotsRequireOtp = true;
    const targetDate = addDaysIstDate(getTodayIstDate(), 1);
    const sessionId = 'pub_backend_gate_test_01';

    // 1. No proof -> 401
    const noProof = await originalFetch(`${baseUrl}/api/public/appointments/slots?date=${targetDate}`);
    assert.equal(noProof.status, 401);

    // 2. Send & verify OTP using real endpoints
    const svc = erpStore.services[0];
    const sendRes = await originalFetch(`${baseUrl}/api/public/appointments/otp/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mobile: '9876543210',
        serviceId: svc.serviceId,
        bookingSessionId: sessionId,
      }),
    });
    const sendBody = (await sendRes.json()) as {
      success: boolean;
      data: { challengeId: string };
    };
    assert.equal(sendBody.success, true);
    assert.match(capturedOtp, /^\d{6}$/);

    const verifyRes = await originalFetch(`${baseUrl}/api/public/appointments/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeId: sendBody.data.challengeId,
        mobile: '9876543210',
        otp: capturedOtp,
        bookingSessionId: sessionId,
      }),
    });
    const verifyBody = (await verifyRes.json()) as {
      success: boolean;
      data: {
        verified: boolean;
        bookingToken: string;
        slotSessionToken: string;
        verifiedAt?: string;
        expiresAtMs?: number;
        slotSessionExpiresAtMs?: number;
        mobile: string;
      };
    };
    assert.equal(verifyBody.success, true);
    assert.equal(verifyBody.data.mobile, '9876543210');
    assert.ok(verifyBody.data.verifiedAt);
    assert.ok(typeof verifyBody.data.expiresAtMs === 'number');
    assert.ok(typeof verifyBody.data.slotSessionExpiresAtMs === 'number');

    // 3. Valid X-Slot-Session-Token -> 200
    const withSlotTok = await originalFetch(
      `${baseUrl}/api/public/appointments/slots?date=${targetDate}&mobile=9876543210`,
      { headers: { 'X-Slot-Session-Token': verifyBody.data.slotSessionToken } }
    );
    assert.equal(withSlotTok.status, 200);

    // 4. Valid X-Booking-Token fallback (NO X-Slot-Session-Token!) -> 200
    const withBookingTok = await originalFetch(
      `${baseUrl}/api/public/appointments/slots?date=${targetDate}&mobile=9876543210`,
      {
        headers: {
          'X-Booking-Token': verifyBody.data.bookingToken,
          'X-Booking-Session-Id': sessionId,
        },
      }
    );
    assert.equal(withBookingTok.status, 200);

    // 5. Wrong mobile with valid bookingToken -> 401 (OTP security preserved!)
    const wrongMob = await originalFetch(
      `${baseUrl}/api/public/appointments/slots?date=${targetDate}&mobile=9123456789`,
      {
        headers: {
          'X-Booking-Token': verifyBody.data.bookingToken,
          'X-Booking-Session-Id': sessionId,
        },
      }
    );
    assert.equal(wrongMob.status, 401);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
