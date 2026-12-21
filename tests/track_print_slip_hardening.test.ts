import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { Phase03Store } from '../server/phase03Store';
import { ErpStore } from '../server/erpStore';
import { seedTestFixtures } from '../server/testFixtures';
import { addDaysIstDate, getTodayIstDate } from '../server/appointmentRoutes';
import { sha256 } from '../server/crypto';
import { issueTestCaptcha } from './testAuthHelper';
import { TRANSLATIONS } from '../frontend/i18n/translations';

interface HttpResult {
  status: number;
  body: any;
  rawBuffer: Buffer;
  headers: Headers;
}

async function getReq(
  baseUrl: string,
  path: string,
  extraHeaders: Record<string, string> = {}
): Promise<HttpResult> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'GET',
    headers: extraHeaders,
  });
  const rawBuffer = Buffer.from(await res.arrayBuffer());
  const contentType = res.headers.get('content-type') || '';
  let body: any = null;
  if (contentType.includes('application/pdf')) {
    body = rawBuffer.toString('latin1', 0, 16);
  } else {
    const txt = rawBuffer.toString('utf8');
    try {
      body = JSON.parse(txt);
    } catch {
      body = txt;
    }
  }
  return { status: res.status, body, rawBuffer, headers: res.headers };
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
    const trimmed =
      slice.length > 0 && slice[slice.length - 1] === 0x0a
        ? slice.subarray(0, slice[slice.length - 2] === 0x0d ? slice.length - 2 : slice.length - 1)
        : slice;
    try {
      const inflated = zlib.inflateSync(trimmed).toString('latin1');
      chunks.push(inflated);
      // Decode pdfkit hex-encoded TJ/Tj strings into readable text
      const decodedRuns: string[] = [];
      const hexRegex = /<([0-9A-Fa-f]{2,})>/g;
      let hm: RegExpExecArray | null;
      while ((hm = hexRegex.exec(inflated)) !== null) {
        const hex = hm[1];
        if (hex.length % 2 === 0) {
          decodedRuns.push(Buffer.from(hex, 'hex').toString('latin1'));
        }
      }
      if (decodedRuns.length > 0) chunks.push(decodedRuns.join(''));
    } catch {
      // Ignore non-deflate streams (e.g., images)
    }
    offset = endIdx + endMarker.length;
  }
  return chunks.join('\n');
}

function startServer(opts?: { enableRateLimit?: boolean }) {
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

function seedApt(
  erpStore: ErpStore,
  overrides: {
    appointmentId: string;
    mobile?: string;
    status?: string;
    trackingToken?: string | null;
    expired?: boolean;
    referenceNumber?: string;
    customerName?: string;
    legacy?: boolean;
    financialYear?: string;
  }
) {
  const service = erpStore.services.find((s) => !s.deletedAt && s.status !== 'archived');
  assert.ok(service, 'Expected active service fixture');
  const nowIso = new Date().toISOString();
  const rec: any = {
    id: Math.floor(Math.random() * 100000) + 1000,
    appointmentId: overrides.appointmentId,
    financialYear: overrides.financialYear || '2026-27',
    tokenNumber: 'T-055',
    tokenSequence: 55,
    bookingSource: 'Public Online Booking',
    confirmationMode: 'AUTOMATIC',
    status: overrides.status || 'Confirmed',
    serviceId: service.serviceId,
    serviceCode: service.serviceCode,
    serviceName: service.name,
    categoryName: service.categoryName,
    estimatedCharge: 150,
    appointmentDate: addDaysIstDate(getTodayIstDate(), 3),
    slotStartTime: '11:00',
    slotEndTime: '11:15',
    slotDurationMinutes: 15,
    customerName: overrides.customerName || 'Subrata Kumar Roy',
    fatherOrHusbandName: 'Bimal Roy',
    mobile: overrides.mobile || '9832445566',
    existingCustomerId: 'MC2627CUS-9999',
    referenceNumber: overrides.referenceNumber || 'MCR-2026-27-000999',
    remarks: 'PRIVATE_STAFF_REMARK_XYZ',
    otpVerified: true,
    otpVerifiedAt: nowIso,
    auditHistory: [
      {
        action: 'BOOKED',
        actorUserId: 'STAFF-SECRET-77',
        actorRole: 'ADMIN',
        notes: 'INTERNAL_AUDIT_NOTE_DO_NOT_PRINT',
        reason: 'INTERNAL_REASON_DO_NOT_PRINT',
        at: nowIso,
      },
    ],
    createdBy: 'STAFF-SECRET-77',
    createdAt: '2025-04-10T08:30:00.000Z',
    updatedAt: nowIso,
  };
  if (!overrides.legacy) {
    rec.totalFee = 150;
    rec.totalServices = 1;
    rec.totalDurationMinutes = 15;
    rec.totalCapacityUnits = 1;
    if (overrides.trackingToken) {
      rec.trackingTokenHash = sha256(overrides.trackingToken);
      rec.trackingTokenExpiresAt = overrides.expired
        ? new Date(Date.now() - 60_000).toISOString()
        : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    }
  }
  erpStore.appointments.unshift(rec);
  return rec;
}

test('Track & Print Slip: enforces ref+mobile+CAPTCHA, identical generic 404, masking, and visitor-only PDF', async () => {
  const { server, securityStore, erpStore } = startServer({ enableRateLimit: false });
  const rawToken = 'tok_hardened_public_track_987654321';
  const apt = seedApt(erpStore, {
    appointmentId: 'MAP-2026-27-000881',
    mobile: '9832445566',
    trackingToken: rawToken,
    referenceNumber: 'MCR-2026-27-000881',
    status: 'Confirmed',
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Missing mobile / missing ref / missing CAPTCHA -> structured 400
    const missingMobile = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=${apt.appointmentId}&token=${rawToken}`
    );
    assert.equal(missingMobile.status, 400);
    assert.equal(missingMobile.body.error.code, 'MOBILE_REQUIRED');
    assert.equal(missingMobile.body.error.field, 'mobile');
    assert.equal(missingMobile.body.error.step, 'lookup');

    const missingRef = await getReq(baseUrl, '/api/public/appointments/track?mobile=9832445566');
    assert.equal(missingRef.status, 400);
    assert.equal(missingRef.body.error.code, 'REFERENCE_REQUIRED');
    assert.equal(missingRef.body.error.field, 'appointmentId');
    assert.equal(missingRef.body.error.step, 'lookup');

    const missingCap = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=${apt.appointmentId}&mobile=9832445566`
    );
    assert.equal(missingCap.status, 400);
    assert.equal(missingCap.body.error.code, 'CAPTCHA_REQUIRED');
    assert.equal(missingCap.body.error.field, 'captchaAnswer');
    assert.equal(missingCap.body.error.step, 'lookup');

    // 2. Wrong CAPTCHA -> structured 400
    const badCap = issueTestCaptcha(securityStore);
    const badCapRes = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=${apt.appointmentId}&mobile=9832445566&captchaId=${badCap.id}&captchaAnswer=WRONG`
    );
    assert.equal(badCapRes.status, 400);
    assert.equal(badCapRes.body.error.code, 'CAPTCHA_INVALID');
    assert.equal(badCapRes.body.error.field, 'captchaAnswer');
    assert.equal(badCapRes.body.error.step, 'lookup');

    // 3. Valid lookup by Appointment ID + mobile + CAPTCHA -> 200 strictly masked
    const cap1 = issueTestCaptcha(securityStore);
    const okRes = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=${apt.appointmentId}&mobile=9832445566&captchaId=${cap1.id}&captchaAnswer=${cap1.answer}`
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.data.appointment.mobile, undefined);
    assert.equal(okRes.body.data.appointment.mobileMasked, '98XXXXXX66');
    assert.equal(okRes.body.data.appointment.existingCustomerId, undefined);
    assert.equal(okRes.body.data.appointment.referenceNumber, undefined);
    assert.equal(okRes.body.data.slip.mobile, '98XXXXXX66');
    assert.equal(okRes.body.data.slip.existingCustomerId, '');
    assert.equal(okRes.body.data.slip.referenceNumber, '');
    assert.ok(!okRes.body.data.slip.customerName.includes('Subrata'), 'Customer name must be masked');
    assert.ok(!JSON.stringify(okRes.body.data).includes('9832445566'), 'Raw mobile must never leak');
    assert.ok(!JSON.stringify(okRes.body.data).includes('STAFF-SECRET-77'), 'Staff actor ID must never leak');
    assert.ok(!JSON.stringify(okRes.body.data).includes('PRIVATE_STAFF_REMARK_XYZ'), 'Internal remarks must never leak');
    assert.ok(!JSON.stringify(okRes.body.data).includes('INTERNAL_AUDIT_NOTE_DO_NOT_PRINT'), 'Internal audit notes must never leak');
    const slipPrintToken = okRes.body.data.slipPrintToken as string;
    assert.ok(slipPrintToken.startsWith('spt1.'), 'Expected signed slipPrintToken');

    // 4. CAPTCHA replay with same challenge must fail
    const replayRes = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=${apt.appointmentId}&mobile=9832445566&captchaId=${cap1.id}&captchaAnswer=${cap1.answer}`
    );
    assert.equal(replayRes.status, 400);
    assert.equal(replayRes.body.error.code, 'CAPTCHA_INVALID');

    // 5. Valid lookup by referenceNumber (MCR-...) + mobile + CAPTCHA
    const capRef = issueTestCaptcha(securityStore);
    const byRefRes = await getReq(
      baseUrl,
      `/api/public/appointments/slip-lookup?referenceNumber=MCR-2026-27-000881&mobile=9832445566&captchaId=${capRef.id}&captchaAnswer=${capRef.answer}`
    );
    assert.equal(byRefRes.status, 200);
    assert.equal(byRefRes.body.data.slip.appointmentId, apt.appointmentId);

    // 6. Wrong mobile vs nonexistent ref vs wrong token -> IDENTICAL generic 404
    const capWrongMob = issueTestCaptcha(securityStore);
    const wrongMob = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=${apt.appointmentId}&mobile=9111111111&captchaId=${capWrongMob.id}&captchaAnswer=${capWrongMob.answer}`
    );
    const capMissing = issueTestCaptcha(securityStore);
    const missingRefRes = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=MAP-2099-00-999999&mobile=9832445566&captchaId=${capMissing.id}&captchaAnswer=${capMissing.answer}`
    );
    const capBadTok = issueTestCaptcha(securityStore);
    const badTokRes = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=${apt.appointmentId}&token=bad_tok&mobile=9832445566&captchaId=${capBadTok.id}&captchaAnswer=${capBadTok.answer}`
    );

    assert.equal(wrongMob.status, 404);
    assert.equal(missingRefRes.status, 404);
    assert.equal(badTokRes.status, 404);
    assert.deepEqual(wrongMob.body.error, missingRefRes.body.error);
    assert.deepEqual(wrongMob.body.error, badTokRes.body.error);
    assert.equal(wrongMob.body.error.code, 'SLIP_NOT_FOUND');
    assert.equal(wrongMob.body.error.field, null);
    assert.equal(wrongMob.body.error.step, 'lookup');

    // 7. PDF download via short-lived slipPrintToken is visitor-only and strictly masked
    const pdfRes = await getReq(
      baseUrl,
      `/api/public/appointments/${apt.appointmentId}/slip.pdf?mobile=9832445566&slipPrintToken=${encodeURIComponent(slipPrintToken)}`
    );
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.rawBuffer.subarray(0, 5).toString('latin1'), '%PDF-');
    const pdfText = extractPdfSearchableText(pdfRes.rawBuffer);
    assert.equal(pdfText.includes('9832445566'), false, 'PDF must not contain raw mobile');
    assert.equal(pdfText.includes('Subrata'), false, 'PDF must not contain unmasked name');
    assert.equal(pdfText.includes('Bimal Roy'), false, 'PDF must not contain father/husband name');
    assert.equal(pdfText.includes('MC2627CUS-9999'), false, 'PDF must not contain internal CID');
    assert.equal(pdfText.includes('MCR-2026-27-000881'), false, 'PDF must not contain internal REF');
    assert.equal(pdfText.includes('STAFF-SECRET-77'), false, 'PDF must not contain staff actor ID');
    assert.equal(pdfText.includes('PRIVATE_STAFF_REMARK_XYZ'), false, 'PDF must not contain remarks');
    assert.equal(pdfText.includes('INTERNAL_AUDIT_NOTE_DO_NOT_PRINT'), false, 'PDF must not contain audit notes');
    assert.equal(pdfText.includes(rawToken), false, 'PDF must not contain raw tracking token');
    assert.ok(pdfText.includes('98XXXXXX66'), 'PDF must display masked mobile');
    assert.ok(pdfText.includes('Booking Status Timeline'), 'PDF must show visitor-only timeline heading');

    // 8. Tampered slipPrintToken fails with generic 404
    const tamperedPrintToken =
      slipPrintToken.slice(0, -1) + (slipPrintToken.endsWith('0') ? '1' : '0');
    const badPrintPdf = await getReq(
      baseUrl,
      `/api/public/appointments/${apt.appointmentId}/slip.pdf?mobile=9832445566&slipPrintToken=${encodeURIComponent(tamperedPrintToken)}`
    );
    assert.equal(badPrintPdf.status, 404);
    assert.equal(badPrintPdf.body.error.code, 'SLIP_NOT_FOUND');
  } finally {
    server.close();
  }
});

test('Track & Print Slip: enforces per-reference rate limit even across rotating IPs', async () => {
  const { server, securityStore, erpStore } = startServer({ enableRateLimit: true });
  seedApt(erpStore, {
    appointmentId: 'MAP-2026-27-000700',
    mobile: '9832445566',
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    let sawRef429 = false;
    for (let i = 0; i < 15; i += 1) {
      const cap = issueTestCaptcha(securityStore);
      const r = await getReq(
        baseUrl,
        `/api/public/appointments/slip-lookup?appointmentId=MAP-2026-27-000700&mobile=9111111111&captchaId=${cap.id}&captchaAnswer=${cap.answer}`,
        { 'X-Forwarded-For': `203.0.113.${i + 1}` }
      );
      if (r.status === 429) {
        assert.equal(r.body.error.code, 'RATE_LIMITED_REF');
        assert.equal(r.body.error.step, 'lookup');
        sawRef429 = true;
        break;
      }
    }
    assert.equal(sawRef429, true, 'Expected per-reference HTTP 429 rate limit');
  } finally {
    server.close();
  }
});

test('Track & Print Slip: renders correct PDF for every booking status and legacy bookings without token hash', async () => {
  const { server, securityStore, erpStore } = startServer({ enableRateLimit: false });
  const statuses = [
    'Confirmed',
    'Booked',
    'Pending',
    'Rescheduled',
    'Checked In',
    'In Progress',
    'Completed',
    'Cancelled',
    'No Show',
  ];

  statuses.forEach((st, idx) => {
    seedApt(erpStore, {
      appointmentId: `MAP-2026-27-00050${idx}`,
      mobile: '9832000011',
      status: st,
    });
  });

  // Old/legacy booking: NO trackingTokenHash, NO serviceItems/totalFee, old FY
  seedApt(erpStore, {
    appointmentId: 'MAP-2024-25-000012',
    mobile: '9832998877',
    financialYear: '2024-25',
    legacy: true,
    status: 'Completed',
  });

  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    for (let idx = 0; idx < statuses.length; idx += 1) {
      const id = `MAP-2026-27-00050${idx}`;
      const expectedLabel = statuses[idx].toUpperCase();
      const cap = issueTestCaptcha(securityStore);
      const pdfRes = await getReq(
        baseUrl,
        `/api/public/appointments/slip-lookup.pdf?appointmentId=${id}&mobile=9832000011&captchaId=${cap.id}&captchaAnswer=${cap.answer}`
      );
      assert.equal(pdfRes.status, 200, `Expected PDF 200 for status ${statuses[idx]}`);
      const text = extractPdfSearchableText(pdfRes.rawBuffer);
      assert.ok(text.includes(expectedLabel), `PDF for ${statuses[idx]} must contain label ${expectedLabel}`);
    }

    // Legacy booking tracks and prints cleanly with appointmentId + mobile + CAPTCHA
    const capLegacy = issueTestCaptcha(securityStore);
    const legacyTrack = await getReq(
      baseUrl,
      `/api/public/appointments/track?appointmentId=MAP-2024-25-000012&mobile=9832998877&captchaId=${capLegacy.id}&captchaAnswer=${capLegacy.answer}`
    );
    assert.equal(legacyTrack.status, 200);
    assert.equal(legacyTrack.body.data.appointment.appointmentId, 'MAP-2024-25-000012');
    assert.equal(legacyTrack.body.data.appointment.mobileMasked, '98XXXXXX77');
    assert.equal(legacyTrack.body.data.appointment.mobile, undefined);

    const legacyPdf = await getReq(
      baseUrl,
      `/api/public/appointments/slip-lookup.pdf?appointmentId=MAP-2024-25-000012&mobile=9832998877&slipPrintToken=${encodeURIComponent(legacyTrack.body.data.slipPrintToken)}`
    );
    assert.equal(legacyPdf.status, 200);
    assert.equal(legacyPdf.rawBuffer.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(extractPdfSearchableText(legacyPdf.rawBuffer).includes('COMPLETED'));
  } finally {
    server.close();
  }
});

test('Track & Print Slip: English and Bengali translations cover all labels and booking statuses', () => {
  assert.ok(TRANSLATIONS.en.trackSlip, 'Missing EN trackSlip translations');
  assert.ok(TRANSLATIONS.bn.trackSlip, 'Missing BN trackSlip translations');
  assert.ok(TRANSLATIONS.hi.trackSlip, 'Missing HI trackSlip translations');
  const requiredStatuses = [
    'CONFIRMED',
    'BOOKED',
    'PENDING',
    'RESCHEDULED',
    'CHECKED IN',
    'IN PROGRESS',
    'COMPLETED',
    'CANCELLED',
    'NO SHOW',
  ];
  for (const key of requiredStatuses) {
    assert.ok(TRANSLATIONS.en.trackSlip!.statusLabels[key], `Missing EN status label: ${key}`);
    assert.ok(TRANSLATIONS.bn.trackSlip!.statusLabels[key], `Missing BN status label: ${key}`);
    assert.ok(TRANSLATIONS.en.trackSlip!.statusGuidance[key], `Missing EN guidance: ${key}`);
    assert.ok(TRANSLATIONS.bn.trackSlip!.statusGuidance[key], `Missing BN guidance: ${key}`);
  }
});
