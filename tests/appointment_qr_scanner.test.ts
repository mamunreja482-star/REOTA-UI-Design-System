import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { Phase03Store } from '../server/phase03Store';
import { ErpStore } from '../server/erpStore';
import { seedTestFixtures } from '../server/testFixtures';
import { addDaysIstDate, getTodayIstDate } from '../server/appointmentRoutes';
import {
  buildAppointmentQrUrl,
  parseAndValidateAppointmentQrUrl,
  parseTrackingLocationHash,
  qrPayloadContainsToken,
  resolveConfiguredAppBaseUrl,
} from '../shared/appointmentQr';
import { issueTestCaptcha } from './testAuthHelper';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function startQrTestServer() {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  seedTestFixtures({ phase03Store, erpStore });
  erpStore.appointmentSettings.publicBookingEnabled = true;
  erpStore.appointmentSettings.otpRequired = false;
  erpStore.appointmentSettings.publicSlotsRequireOtp = false;
  erpStore.appointmentSettings.workingDays = [0, 1, 2, 3, 4, 5, 6];
  erpStore.appointmentSettings.dailyCapacity = 50;
  erpStore.appointmentSettings.maxCustomersPerSlot = 5;

  const app = createApp(securityStore, {
    enableRateLimit: false,
    phase03Store,
    erpStore,
    enableReportScheduler: false,
    enableBackupScheduler: false,
  });
  const server = http.createServer(app);
  return { server, securityStore, phase03Store, erpStore };
}

test('QR URL places token ONLY in the URL fragment (#token=), never in the query string', () => {
  const appUrl = 'https://portal.example.org';
  const appointmentId = 'MAP-2026-27-000042';
  const rawToken = 'tok_secret_9876543210';

  const built = buildAppointmentQrUrl({
    appUrl,
    appointmentId,
    trackingToken: rawToken,
  });

  assert.equal(built, `${appUrl}/?trackAppointment=${encodeURIComponent(appointmentId)}#token=${encodeURIComponent(rawToken)}`);

  const parsed = new URL(built);
  assert.equal(parsed.origin, appUrl);
  assert.equal(parsed.searchParams.get('trackAppointment'), appointmentId);
  assert.equal(parsed.searchParams.has('token'), false, 'token must never appear in query string');
  assert.equal(parsed.searchParams.has('trackingToken'), false, 'trackingToken must never appear in query string');
  assert.equal(parseTrackingLocationHash(parsed.hash), rawToken);
  assert.equal(qrPayloadContainsToken(built), true);

  // Trailing slash in APP_URL is normalized cleanly without double slash
  const withTrailingSlash = buildAppointmentQrUrl({
    appUrl: `${appUrl}/`,
    appointmentId,
    trackingToken: rawToken,
  });
  assert.equal(withTrailingSlash, built);

  // Unset APP_URL never hardcodes a domain
  assert.equal(resolveConfiguredAppBaseUrl({}), '');
  const relativeWithToken = buildAppointmentQrUrl({
    appUrl: '',
    appointmentId,
    trackingToken: rawToken,
  });
  assert.equal(relativeWithToken, `/?trackAppointment=${encodeURIComponent(appointmentId)}#token=${encodeURIComponent(rawToken)}`);
  assert.equal(relativeWithToken.includes('muncomputer.org'), false, 'must never hardcode a domain');
});

test('QR scanner validator rejects foreign-origin URLs, query tokens, invalid schemes, and malformed input', () => {
  const expectedAppUrl = 'https://portal.example.org';

  const valid = parseAndValidateAppointmentQrUrl(
    'https://portal.example.org/?trackAppointment=MAP-2026-27-000101#token=tok_abc123',
    expectedAppUrl
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.appointmentId, 'MAP-2026-27-000101');
    assert.equal(valid.trackingToken, 'tok_abc123');
    assert.equal(valid.isLegacy, false);
  }

  // Foreign origin rejected
  const foreignOrigin = parseAndValidateAppointmentQrUrl(
    'https://evil.example.net/?trackAppointment=MAP-2026-27-000101#token=tok_abc123',
    expectedAppUrl
  );
  assert.equal(foreignOrigin.ok, false);
  if (!foreignOrigin.ok) {
    assert.equal(foreignOrigin.reason, 'ORIGIN_MISMATCH');
  }

  // Subdomain lookalike / different scheme / different port rejected
  const lookalike = parseAndValidateAppointmentQrUrl(
    'https://portal.example.org.evil.test/?trackAppointment=MAP-2026-27-000101#token=tok_abc123',
    expectedAppUrl
  );
  assert.equal(lookalike.ok, false);
  if (!lookalike.ok) assert.equal(lookalike.reason, 'ORIGIN_MISMATCH');

  const httpDowngrade = parseAndValidateAppointmentQrUrl(
    'http://portal.example.org/?trackAppointment=MAP-2026-27-000101#token=tok_abc123',
    expectedAppUrl
  );
  assert.equal(httpDowngrade.ok, false);
  if (!httpDowngrade.ok) assert.equal(httpDowngrade.reason, 'ORIGIN_MISMATCH');

  // Token in query string accepted (parsed & normalized cleanly)
  const queryToken = parseAndValidateAppointmentQrUrl(
    'https://portal.example.org/?trackAppointment=MAP-2026-27-000101&token=tok_abc123&mobile=9876543210',
    expectedAppUrl
  );
  assert.equal(queryToken.ok, true);
  if (queryToken.ok) {
    assert.equal(queryToken.appointmentId, 'MAP-2026-27-000101');
    assert.equal(queryToken.trackingToken, 'tok_abc123');
    assert.equal(queryToken.mobile, '9876543210');
  }

  // Non-http(s) protocol rejected
  const jsScheme = parseAndValidateAppointmentQrUrl('javascript:alert(1)', expectedAppUrl);
  assert.equal(jsScheme.ok, false);
  if (!jsScheme.ok) assert.equal(jsScheme.reason, 'INVALID_PROTOCOL');

  // Relative URL accepted
  const relative = parseAndValidateAppointmentQrUrl(
    '/?trackAppointment=MAP-2026-27-000101#token=tok_abc123',
    expectedAppUrl
  );
  assert.equal(relative.ok, true);
  if (relative.ok) {
    assert.equal(relative.appointmentId, 'MAP-2026-27-000101');
    assert.equal(relative.trackingToken, 'tok_abc123');
  }

  // Token-only URL accepted (backend resolves appointmentId from token)
  const tokenOnly = parseAndValidateAppointmentQrUrl(
    'https://portal.example.org/#token=tok_abc123',
    expectedAppUrl
  );
  assert.equal(tokenOnly.ok, true);
  if (tokenOnly.ok) {
    assert.equal(tokenOnly.appointmentId, '');
    assert.equal(tokenOnly.trackingToken, 'tok_abc123');
  }

  // JSON payload accepted
  const jsonPayload = parseAndValidateAppointmentQrUrl(
    JSON.stringify({ appointmentId: 'MAP-2026-27-000102', trackingToken: 'tok_json_1', mobile: '9876543210' }),
    expectedAppUrl
  );
  assert.equal(jsonPayload.ok, true);
  if (jsonPayload.ok) {
    assert.equal(jsonPayload.appointmentId, 'MAP-2026-27-000102');
    assert.equal(jsonPayload.trackingToken, 'tok_json_1');
    assert.equal(jsonPayload.mobile, '9876543210');
  }

  // Pipe-delimited payload accepted
  const pipePayload = parseAndValidateAppointmentQrUrl(
    'MAP-2026-27-000103|tok_pipe_1|9876543210',
    expectedAppUrl
  );
  assert.equal(pipePayload.ok, true);
  if (pipePayload.ok) {
    assert.equal(pipePayload.appointmentId, 'MAP-2026-27-000103');
    assert.equal(pipePayload.trackingToken, 'tok_pipe_1');
    assert.equal(pipePayload.mobile, '9876543210');
  }
});

test('Legacy appointment QR contains no token and still parses so the ID pre-fills for manual token entry', () => {
  const appUrl = 'https://portal.example.org';
  const legacyId = 'MAP-2025-26-000009';

  const legacyQr = buildAppointmentQrUrl({
    appUrl,
    appointmentId: legacyId,
  });

  assert.equal(legacyQr, `${appUrl}/?trackAppointment=${encodeURIComponent(legacyId)}`);
  assert.equal(legacyQr.includes('#'), false);
  assert.equal(qrPayloadContainsToken(legacyQr), false);

  const parsedLegacy = parseAndValidateAppointmentQrUrl(legacyQr, appUrl);
  assert.equal(parsedLegacy.ok, true);
  if (parsedLegacy.ok) {
    assert.equal(parsedLegacy.appointmentId, legacyId);
    assert.equal(parsedLegacy.trackingToken, null);
    assert.equal(parsedLegacy.isLegacy, true);
  }
});

test('Persisted Firestore qrPayload stays token-free while booking response QR uses APP_URL and #token= fragment', async () => {
  const previousAppUrl = process.env.APP_URL;
  const configuredAppUrl = 'https://booking-test.example.org';
  process.env.APP_URL = configuredAppUrl;

  const { server, securityStore, erpStore } = startQrTestServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Public config exposes APP_URL from env without hardcoding
    const cfgRes = await fetch(`${baseUrl}/api/public/appointments/config`);
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as { data: { appUrl: string; services: Array<{ serviceId: string }> } };
    assert.equal(cfgJson.data.appUrl, configuredAppUrl);

    const serviceId = cfgJson.data.services[0].serviceId;
    const targetDate = addDaysIstDate(getTodayIstDate(), 2);

    const slotsRes = await fetch(
      `${baseUrl}/api/public/appointments/slots?date=${encodeURIComponent(targetDate)}&serviceId=${encodeURIComponent(serviceId)}`
    );
    assert.equal(slotsRes.status, 200);
    const slotsJson = (await slotsRes.json()) as {
      data: { slots: Array<{ slotStartTime: string; status: string }> };
    };
    const openSlot = slotsJson.data.slots.find((s) => s.status === 'AVAILABLE');
    assert.ok(openSlot, 'Expected an available test slot');

    const bookRes = await fetch(`${baseUrl}/api/public/appointments/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: openSlot.slotStartTime,
        customerName: 'QR Test Applicant',
        mobile: '9832551100',
        bookingSessionId: 'pub_qr_test_session_01',
      }),
    });
    assert.equal(bookRes.status, 201);
    const bookJson = (await bookRes.json()) as {
      data: {
        trackingToken: string;
        appointment: { appointmentId: string; qrPayload?: string };
        slip: { qrPayload: string };
      };
    };

    const rawToken = bookJson.data.trackingToken;
    const appointmentId = bookJson.data.appointment.appointmentId;
    assert.ok(rawToken && rawToken.length >= 16);

    // Ephemeral booking response slip QR uses APP_URL and fragment-only #token=
    const ephemeralQr = bookJson.data.slip.qrPayload;
    assert.equal(
      ephemeralQr,
      `${configuredAppUrl}/?trackAppointment=${encodeURIComponent(appointmentId)}#token=${encodeURIComponent(rawToken)}`
    );
    assert.equal(new URL(ephemeralQr).searchParams.has('token'), false);
    assert.equal(parseTrackingLocationHash(new URL(ephemeralQr).hash), rawToken);

    // Persisted record (written to Firestore) MUST NOT contain the raw token
    const storedRecord = erpStore.appointments.find((a) => a.appointmentId === appointmentId);
    assert.ok(storedRecord, 'Appointment record must exist');
    assert.equal(storedRecord.qrPayload, `${configuredAppUrl}/?trackAppointment=${encodeURIComponent(appointmentId)}`);
    assert.equal(storedRecord.qrPayload?.includes(rawToken), false);
    assert.equal(qrPayloadContainsToken(storedRecord.qrPayload), false);

    // Track endpoint returns token-free qrPayload (with required mobile + CAPTCHA)
    const cap = issueTestCaptcha(securityStore);
    const trackRes = await fetch(
      `${baseUrl}/api/public/appointments/track?appointmentId=${encodeURIComponent(appointmentId)}&token=${encodeURIComponent(rawToken)}&mobile=9832551100&captchaId=${cap.id}&captchaAnswer=${cap.answer}`
    );
    assert.equal(trackRes.status, 200);
    const trackJson = (await trackRes.json()) as { data: { slip: { qrPayload: string } } };
    assert.equal(trackJson.data.slip.qrPayload, `${configuredAppUrl}/?trackAppointment=${encodeURIComponent(appointmentId)}`);
    assert.equal(qrPayloadContainsToken(trackJson.data.slip.qrPayload), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previousAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = previousAppUrl;
    }
  }
});

test('Tracking page and Annapurna route preserve lazy scanner, memory-only token handling, and token-free Firestore qrPayload', () => {
  const bookingPage = readProjectFile('frontend/pages/PublicAppointmentBookingPage.tsx');
  const scannerModal = readProjectFile('frontend/components/AppointmentQrScannerModal.tsx');
  const annapurnaRoutes = readProjectFile('server/annapurnaRoutes.ts');

  // Lazy loaded modal so main bundle does not grow
  assert.ok(bookingPage.includes("import('../components/AppointmentQrScannerModal')"));
  assert.ok(bookingPage.includes('Scan QR'));
  assert.ok(bookingPage.includes('history.replaceState'));
  assert.ok(bookingPage.includes('autoComplete="off"'));
  assert.ok(bookingPage.includes('parseTrackingLocationHash'));
  assert.equal(bookingPage.includes('localStorage.setItem'), false);
  assert.equal(bookingPage.includes('sessionStorage.setItem'), false);

  // Scanner modal safety checks
  assert.ok(scannerModal.includes("from 'html5-qrcode'"));
  assert.ok(scannerModal.includes('isSecureContext'));
  assert.ok(scannerModal.includes("facingMode: 'environment'"));
  assert.ok(scannerModal.includes('Upload QR Image'));
  assert.ok(scannerModal.includes('parseAndValidateAppointmentQrUrl'));
  assert.equal(scannerModal.includes('localStorage'), false);
  assert.equal(scannerModal.includes('sessionStorage'), false);
  assert.equal(scannerModal.includes('console.'), false);

  // Annapurna persisted qrPayload must never concatenate trackingToken
  assert.equal(
    annapurnaRoutes.includes('qrPayload: `?trackAppointment=${encodeURIComponent(formattedAppointmentId)}&token='),
    false
  );
  assert.ok(annapurnaRoutes.includes('buildAppointmentQrUrl'));
});
