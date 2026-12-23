import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { ErpStore } from '../server/erpStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';

test('ReadOnlySlotPreviewCard enforces strict view-only safeguards and sits directly below Step 1', () => {
  const cardPath = path.join(process.cwd(), 'frontend', 'components', 'booking', 'ReadOnlySlotPreviewCard.tsx');
  const cardSrc = fs.readFileSync(cardPath, 'utf8');

  assert.match(cardSrc, /\/api\/slots\?date=/);
  assert.match(cardSrc, /disabled/);
  assert.match(cardSrc, /aria-disabled="true"/);
  assert.match(cardSrc, /pointer-events-none/);
  assert.match(cardSrc, /View-only availability\. Complete Step 1 \(OTP\)/);
  assert.match(cardSrc, /Step 3:/);
  assert.equal(/onClick\s*=/.test(cardSrc), false, 'Preview card must not attach any click handlers');
  assert.equal(/<input\b|<select\b|<form\b/i.test(cardSrc), false, 'Preview card must not render form controls');
  assert.equal(/\b(Book Now|Select Slot|Confirm)\b/i.test(cardSrc), false, 'Preview card must not show booking CTAs');
  assert.match(cardSrc, /animate-pulse/, 'Preview card must render loading skeletons');

  const pageSrc = fs.readFileSync(
    path.join(process.cwd(), 'frontend', 'pages', 'PublicAppointmentBookingPage.tsx'),
    'utf8'
  );
  const step1Idx = pageSrc.indexOf('1. Mobile No &amp; OTP Login');
  const previewIdx = pageSrc.indexOf('<ReadOnlySlotPreviewCard />');
  const step2Idx = pageSrc.indexOf('2. Select Services');
  assert.ok(step1Idx > 0 && previewIdx > step1Idx && previewIdx < step2Idx, 'Preview card must render directly below Step 1 and before Step 2');
});

test('public GET /api/slots strips appointmentId while returning live slot availability', async () => {
  const secStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(secStore, phase03Store);
  const app = createApp(secStore, { phase03Store, erpStore });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60_000).toISOString().slice(0, 10);
    erpStore.appointments.push({
      appointmentId: 'APT-SECRET-CHECK-1',
      customerName: 'Test Citizen',
      mobile: '9999999999',
      serviceId: 'SVC-TEST',
      serviceName: 'Test Service',
      appointmentDate: tomorrow,
      slotStartTime: '10:00',
      slotEndTime: '10:15',
      status: 'CONFIRMED',
      bookingSource: 'PUBLIC',
      feeAmount: 50,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as never);

    const res = await fetch(`${base}/api/slots?date=${tomorrow}`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      success: boolean;
      data: {
        slots: Array<{ slotStartTime: string; status: string; appointmentId?: string }>;
        availableCount: number;
      };
    };
    assert.equal(json.success, true);
    assert.ok(Array.isArray(json.data.slots));
    assert.ok(
      json.data.slots.every((s) => !('appointmentId' in s)),
      'Unauthenticated /api/slots must not leak appointmentId'
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
