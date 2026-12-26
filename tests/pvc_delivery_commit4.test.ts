import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.js';
import { CscStore } from '../server/cscStore.js';
import { ErpStore } from '../server/erpStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';
import { performFourLayerLogin, seedLegacyTestUser } from './testAuthHelper.js';

const ROOT = process.cwd();
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
}

async function patchJson(
  baseUrl: string,
  urlPath: string,
  body: unknown,
  cookies: Record<string, string>
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookieHeader(cookies),
      'X-CSRF-Token': cookies.mun_csrf || '',
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, body: json };
}

async function startTestServer() {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAppEnv = process.env.APP_ENV;
  const prevAllowSandbox = process.env.ALLOW_SANDBOX_OTP;
  process.env.NODE_ENV = 'test';
  process.env.APP_ENV = 'test';
  process.env.ALLOW_SANDBOX_OTP = 'true';

  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store(securityStore);
  const erpStore = new ErpStore(securityStore, phase03Store);
  const cscStore = new CscStore();
  const app = createApp(securityStore, {
    enableRateLimit: false,
    phase03Store,
    erpStore,
    cscStore,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    securityStore,
    cscStore,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      process.env.NODE_ENV = prevNodeEnv;
      process.env.APP_ENV = prevAppEnv;
      process.env.ALLOW_SANDBOX_OTP = prevAllowSandbox;
    },
  };
}

function seedPvcOrder(cscStore: CscStore, overrides: Record<string, unknown> = {}) {
  const order = {
    id: 'MC-PO-000000401',
    orderId: 'MC-PO-000000401',
    invoiceNo: 'INV-MC-PO-000000401',
    orderMode: 'INDIVIDUAL' as const,
    customerId: 'MCC-401',
    customerName: 'Commit 4 Test Citizen',
    mobile: '9876543210',
    items: [
      {
        cardTypeId: 'PVC-AADHAAR',
        cardTypeName: 'Aadhaar PVC Card',
        quantity: 5,
        unitRate: 50,
        lineTotal: 250,
      },
    ],
    totalCards: 5,
    grandTotal: 250,
    advancePayment: 0,
    additionalPayments: 0,
    totalPaid: 0,
    remainingDue: 250,
    paymentStatus: 'Unpaid' as const,
    deliveryStatus: 'Pending' as const,
    orderDate: '2026-12-25',
    operatorId: 'TEST',
    operatorName: 'Test Operator',
    remarks: '',
    payments: [],
    _rev: 1,
    createdAt: '2026-12-25T10:00:00.000Z',
    updatedAt: '2026-12-25T10:00:00.000Z',
    ...overrides,
  };
  cscStore.pvcOrders.push(order as any);
  return order;
}

test('C4-1: Frontend removes fake 404 save, awaits write with spinner/disabled dropdown/error banner, sends expectedRev, and shows Due: ₹X.XX', () => {
  for (const rel of [
    'frontend/pages/csc/PvcPrintingPage.tsx',
    'frontend/components/pvc/PvcOrdersPanel.tsx',
  ]) {
    const src = readRepoFile(rel);
    assert.equal(
      src.includes("if (!apiMsg.includes('not found') && !apiMsg.includes('404'))"),
      false,
      `${rel} must not contain fake 404 save fallback`
    );
    assert.match(src, /expectedRev:\s*o\._rev/, `${rel} must send expectedRev`);
    assert.match(
      src,
      /disabled=\{Boolean\(savingDeliveryIds\[o\.orderId\]\)\}/,
      `${rel} must disable the delivery dropdown while saving`
    );
    assert.match(
      src,
      /savingDeliveryIds\[o\.orderId\] && \(\s*<Loader2/,
      `${rel} must render a spinner while saving`
    );
    assert.match(src, /role="alert"/, `${rel} must render an error banner on failure`);
    assert.match(src, /Due:\s*\{formatINR\(o\.remainingDue\)\}/, `${rel} must display Due: ₹X.XX`);
    assert.match(src, /\{o\.paymentStatus\}/, `${rel} must display paymentStatus independently`);
  }

  const routeSrc = readRepoFile('server/cscRoutes.ts');
  assert.match(
    routeSrc,
    /buildWritePayload:\s*\(\)\s*=>\s*\(\{\s*deliveryStatus:\s*targetDelivery,?\s*\}\)/,
    'PATCH /api/csc/pvc/orders/:id/delivery must write only changed deliveryStatus field'
  );
  assert.match(routeSrc, /extractExpectedRevision\(req\)/, 'Route must extract expectedRev');
  assert.match(routeSrc, /'REVISION_CONFLICT'/, 'Route must return REVISION_CONFLICT on 409');
});

test('C4-2: Reload persistence, paymentStatus independence, 404 on missing order, and two-user expectedRev conflict', async () => {
  const srv = await startTestServer();
  try {
    const order = seedPvcOrder(srv.cscStore);

    const userA = seedLegacyTestUser(srv.securityStore, {
      role: 'MANAGER',
      customPermissions: { 'csc.statusUpdate': true, 'csc.pvcOrderEntry': true },
    });
    const userB = seedLegacyTestUser(srv.securityStore, {
      role: 'STAFF',
      customPermissions: { 'csc.statusUpdate': true, 'csc.pvcOrderEntry': true },
    });

    const loginA = await performFourLayerLogin(
      srv.baseUrl,
      srv.securityStore,
      userA.userId,
      userA.password
    );
    const loginB = await performFourLayerLogin(
      srv.baseUrl,
      srv.securityStore,
      userB.userId,
      userB.password
    );

    // 1. Missing order returns real 404 (never fake success)
    const missingRes = await patchJson(
      srv.baseUrl,
      '/api/csc/pvc/orders/MC-PO-MISSING/delivery',
      { deliveryStatus: 'Printing', expectedRev: 1 },
      loginA.cookies
    );
    assert.equal(missingRes.status, 404);
    assert.equal(missingRes.body?.error?.code, 'PVC_ORDER_NOT_FOUND');

    // 2. Invalid deliveryStatus returns 422
    const badStatusRes = await patchJson(
      srv.baseUrl,
      `/api/csc/pvc/orders/${order.orderId}/delivery`,
      { deliveryStatus: 'ShippedToMars', expectedRev: 1 },
      loginA.cookies
    );
    assert.equal(badStatusRes.status, 422);

    // 3. Invalid expectedRev returns 400
    const badRevRes = await patchJson(
      srv.baseUrl,
      `/api/csc/pvc/orders/${order.orderId}/delivery`,
      { deliveryStatus: 'Printing', expectedRev: -3 },
      loginA.cookies
    );
    assert.equal(badRevRes.status, 400);

    // 4. Two users read the same order at _rev: 1
    const loadA = await fetch(`${srv.baseUrl}/api/csc/pvc/orders`, {
      headers: { Cookie: cookieHeader(loginA.cookies) },
    });
    const loadB = await fetch(`${srv.baseUrl}/api/csc/pvc/orders`, {
      headers: { Cookie: cookieHeader(loginB.cookies) },
    });
    const orderA = (await loadA.json()).data.find((o: any) => o.orderId === order.orderId);
    const orderB = (await loadB.json()).data.find((o: any) => o.orderId === order.orderId);
    assert.equal(orderA._rev, 1);
    assert.equal(orderB._rev, 1);

    // 5. User A saves first (_rev 1 -> 2)
    const saveA = await patchJson(
      srv.baseUrl,
      `/api/csc/pvc/orders/${order.orderId}/delivery`,
      { deliveryStatus: 'Ready for Delivery', expectedRev: orderA._rev },
      loginA.cookies
    );
    assert.equal(saveA.status, 200);
    assert.equal(saveA.body.data.deliveryStatus, 'Ready for Delivery');
    assert.equal(saveA.body.data._rev, 2);
    // paymentStatus & due remain independent and untouched
    assert.equal(saveA.body.data.paymentStatus, 'Unpaid');
    assert.equal(saveA.body.data.remainingDue, 250);
    assert.equal(saveA.body.data.totalPaid, 0);

    // 6. User B tries to save with stale expectedRev: 1 -> 409 REVISION_CONFLICT
    const saveB = await patchJson(
      srv.baseUrl,
      `/api/csc/pvc/orders/${order.orderId}/delivery`,
      { deliveryStatus: 'Printing', expectedRev: orderB._rev },
      loginB.cookies
    );
    assert.equal(saveB.status, 409);
    assert.equal(saveB.body?.success, false);
    assert.equal(saveB.body?.error?.code, 'REVISION_CONFLICT');

    // 7. Reload confirms User A's change persisted and User B did not overwrite it
    const reload1 = await fetch(`${srv.baseUrl}/api/csc/pvc/orders`, {
      headers: { Cookie: cookieHeader(loginB.cookies) },
    });
    const reloadedOrder1 = (await reload1.json()).data.find((o: any) => o.orderId === order.orderId);
    assert.equal(reloadedOrder1.deliveryStatus, 'Ready for Delivery');
    assert.equal(reloadedOrder1._rev, 2);
    assert.equal(reloadedOrder1.paymentStatus, 'Unpaid');
    assert.equal(reloadedOrder1.remainingDue, 250);

    // 8. User B reloads (_rev: 2) and marks Delivered while still Unpaid (independent!)
    const saveB2 = await patchJson(
      srv.baseUrl,
      `/api/csc/pvc/orders/${order.orderId}/delivery`,
      { deliveryStatus: 'Delivered', expectedRev: reloadedOrder1._rev },
      loginB.cookies
    );
    assert.equal(saveB2.status, 200);
    assert.equal(saveB2.body.data.deliveryStatus, 'Delivered');
    assert.equal(saveB2.body.data._rev, 3);
    assert.equal(saveB2.body.data.paymentStatus, 'Unpaid');
    assert.equal(saveB2.body.data.remainingDue, 250);

    // 9. Final reload verifies persistence of Delivered + Unpaid + _rev: 3
    const reload2 = await fetch(`${srv.baseUrl}/api/csc/pvc/orders`, {
      headers: { Cookie: cookieHeader(loginA.cookies) },
    });
    const reloadedOrder2 = (await reload2.json()).data.find((o: any) => o.orderId === order.orderId);
    assert.equal(reloadedOrder2.deliveryStatus, 'Delivered');
    assert.equal(reloadedOrder2._rev, 3);
    assert.equal(reloadedOrder2.paymentStatus, 'Unpaid');
    assert.equal(reloadedOrder2.remainingDue, 250);
  } finally {
    await srv.close();
  }
});
