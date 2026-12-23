import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  isAnyAnnapurnaCaseId,
  isAnyCscOrderId,
  isAnyPvcOrderId,
  matchesAnyReference,
  REF_PREFIX_REGISTRY,
} from '../shared/referenceRegistry.js';
import { createFirestoreReferenceAdapter } from '../server/referenceFirestoreAdapter.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';
import { ErpStore } from '../server/erpStore.js';
import { CscStore } from '../server/cscStore.js';
import { AnnapurnaStore } from '../server/annapurnaStore.js';
import { createApp } from '../server/app.js';
import { seedTestFixtures } from '../server/testFixtures.js';
import { performFourLayerLogin } from './testAuthHelper.js';
import { attachMockReferenceAdapter } from './mockReferenceFirestore.js';

async function withServer(
  options: { failRefDb?: boolean },
  fn: (ctx: {
    baseUrl: string;
    authHeaders: Record<string, string>;
    erpStore: ErpStore;
    cscStore: CscStore;
    annapurnaStore: AnnapurnaStore;
    phase03Store: Phase03Store;
  }) => Promise<void>
) {
  const sec = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(sec, phase03Store);
  const cscStore = new CscStore();
  const annapurnaStore = new AnnapurnaStore();
  seedTestFixtures({ securityStore: sec, erpStore, cscStore, phase03Store });

  if (options.failRefDb) {
    phase03Store.docSequence.universal.setFirestoreAdapter(
      createFirestoreReferenceAdapter(() => null)
    );
  } else {
    attachMockReferenceAdapter(phase03Store);
  }

  const app = createApp(sec, {
    phase03Store,
    erpStore,
    cscStore,
    annapurnaStore,
    enableRateLimit: false,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    const login = await performFourLayerLogin(baseUrl, sec, 'MC2627110001', '8101352105');
    const cookieHeader = Object.entries(login.cookies)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('; ');
    const authHeaders: Record<string, string> = {
      Cookie: cookieHeader,
      'Content-Type': 'application/json',
      ...(login.cookies.mun_csrf ? { 'X-CSRF-Token': login.cookies.mun_csrf } : {}),
    };
    await fn({ baseUrl, authHeaders, erpStore, cscStore, annapurnaStore, phase03Store });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('Step 4 — registry enables ONLY Step 3 + Step 4 + Step 5 (RC,RF,CR); future prefixes stay false', () => {
  const enabled = REF_PREFIX_REGISTRY.filter((e) => e.useNewReference).map((e) => e.prefix).sort();
  assert.deepEqual(enabled, ['AN', 'AP', 'AT', 'CN', 'CO', 'CR', 'CU', 'FD', 'GR', 'LP', 'PC', 'PO', 'RA', 'RC', 'RF', 'TX']);
  for (const offPrefix of ['IN', 'CM', 'DN', 'RV', 'PV', 'JV']) {
    const entry = REF_PREFIX_REGISTRY.find((e) => e.prefix === offPrefix);
    assert.equal(entry?.useNewReference, false, `${offPrefix} must remain false`);
  }
});

test('Step 4 — dual-format helpers and search accept both legacy and universal IDs', () => {
  assert.equal(isAnyAnnapurnaCaseId('ANN-2026-27-000012'), true);
  assert.equal(isAnyAnnapurnaCaseId('MC-AN-000000001'), true);
  assert.equal(isAnyAnnapurnaCaseId('INVALID-AN'), false);

  assert.equal(isAnyPvcOrderId('PVC-2026-000045'), true);
  assert.equal(isAnyPvcOrderId('MC-PO-000000001'), true);
  assert.equal(isAnyPvcOrderId('PVC-01'), false);

  assert.equal(isAnyCscOrderId('CSC-ORD-2026-0009'), true);
  assert.equal(isAnyCscOrderId('MC-CO-000000001'), true);
  assert.equal(isAnyCscOrderId('CSCO-123'), false);

  assert.equal(matchesAnyReference({ requestCode: 'REASS-0001' }, 'REASS-0001'), true);
  assert.equal(matchesAnyReference({ requestCode: 'MC-RA-000000001' }, 'MC-RA-000000001'), true);
  assert.equal(matchesAnyReference({ requestCode: 'CANC-0002' }, 'CANC-0002'), true);
  assert.equal(matchesAnyReference({ requestCode: 'MC-CN-000000002' }, 'MC-CN-000000002'), true);
  assert.equal(matchesAnyReference({ caseId: 'ANN-2026-27-000001' }, 'ANN-2026-27-000001'), true);
  assert.equal(matchesAnyReference({ caseId: 'MC-AN-000000001' }, 'MC-AN-000000001'), true);
  assert.equal(matchesAnyReference({ orderId: 'PVC-2026-000001' }, 'PVC-2026-000001'), true);
  assert.equal(matchesAnyReference({ orderId: 'MC-PO-000000001' }, 'MC-PO-000000001'), true);
  assert.equal(matchesAnyReference({ orderId: 'CSC-ORD-2026-0001' }, 'CSC-ORD-2026-0001'), true);
  assert.equal(matchesAnyReference({ orderId: 'MC-CO-000000001' }, 'MC-CO-000000001'), true);
});

test('Step 4 — AnnapurnaStore preserves legacy ANN- counter seeding while ignoring MC-AN-', () => {
  const store = new AnnapurnaStore();
  store.hydrateSnapshot({
    cases: [
      { caseId: 'ANN-2026-27-000015' } as never,
      { caseId: 'MC-AN-000000999' } as never,
    ],
    caseCounter: 15,
    fyCounters: {},
    references: [],
    followUps: [],
    settings: store.settings,
    auditLogs: [],
  });
  assert.equal(store.getFyCounter('2026-27'), 15);
  assert.equal(store.cases.length, 2);
});

test('Step 4 — RA, CN, AN, CO, PO, TX, PC generate MC-<PREFIX>-<9-digit> with idempotency and legacy compatibility', async () => {
  await withServer({ failRefDb: false }, async ({ baseUrl, authHeaders, erpStore, cscStore, annapurnaStore }) => {
    const appRec = erpStore.applications[0];
    assert.ok(appRec, 'Fixture application must exist');
    const cust = erpStore.customers.find((c) => c.customerId === appRec.customerId) || erpStore.customers[0];
    assert.ok(cust, 'Fixture customer must exist');

    // 1. RA — Reassignment Request + idempotent replay
    const raKey = 'step4-ra-idem-1';
    const raRes1 = await fetch(`${baseUrl}/api/erp/applications/${encodeURIComponent(appRec.applicationNo)}/reassignment-requests`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': raKey },
      body: JSON.stringify({ proposedCounterCode: 'C2', reason: 'Shift balancing request' }),
    });
    const raJson1 = await raRes1.json() as { success: boolean; data: { requestCode: string } };
    assert.equal(raRes1.status, 201, JSON.stringify(raJson1));
    assert.match(raJson1.data.requestCode, /^MC-RA-\d{9}$/);

    const raRes2 = await fetch(`${baseUrl}/api/erp/applications/${encodeURIComponent(appRec.applicationNo)}/reassignment-requests`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': raKey },
      body: JSON.stringify({ proposedCounterCode: 'C2', reason: 'Shift balancing request' }),
    });
    const raJson2 = await raRes2.json() as { data: { requestCode: string } };
    assert.equal(raRes2.status, 200);
    assert.equal(raJson2.data.requestCode, raJson1.data.requestCode);
    assert.equal(erpStore.reassignmentRequests.filter((r) => r.requestCode === raJson1.data.requestCode).length, 1);

    // 2. CN — Cancellation Request + idempotent replay
    const cnKey = 'step4-cn-idem-1';
    const cnRes1 = await fetch(`${baseUrl}/api/erp/applications/${encodeURIComponent(appRec.applicationNo)}/cancellation-requests`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': cnKey },
      body: JSON.stringify({ reason: 'Customer withdrew request' }),
    });
    const cnJson1 = await cnRes1.json() as { data: { requestCode: string } };
    assert.equal(cnRes1.status, 201, JSON.stringify(cnJson1));
    assert.match(cnJson1.data.requestCode, /^MC-CN-\d{9}$/);

    const cnRes2 = await fetch(`${baseUrl}/api/erp/applications/${encodeURIComponent(appRec.applicationNo)}/cancellation-requests`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': cnKey },
      body: JSON.stringify({ reason: 'Customer withdrew request' }),
    });
    const cnJson2 = await cnRes2.json() as { data: { requestCode: string } };
    assert.equal(cnRes2.status, 200);
    assert.equal(cnJson2.data.requestCode, cnJson1.data.requestCode);
    assert.equal(erpStore.cancellationRequests.filter((c) => c.requestCode === cnJson1.data.requestCode).length, 1);

    // 3. AN — Annapurna Case + idempotent replay + legacy coexistence
    const anKey = 'step4-an-idem-1';
    const anPayload = {
      caseFormMode: 'CASE_MANAGEMENT',
      customerId: cust.customerId,
      beneficiaryName: cust.fullName,
      mobile: '9876543210',
      village: 'Test Village',
      district: 'Malda',
      pinCode: '732101',
      serviceCharge: 100,
      govtFee: 0,
      idempotencyKey: anKey,
    };
    const anRes1 = await fetch(`${baseUrl}/api/annapurna/cases`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': anKey },
      body: JSON.stringify(anPayload),
    });
    const anJson1 = await anRes1.json() as { data: { caseId: string } };
    assert.equal(anRes1.status, 201, JSON.stringify(anJson1));
    assert.match(anJson1.data.caseId, /^MC-AN-\d{9}$/);

    const anRes2 = await fetch(`${baseUrl}/api/annapurna/cases`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': anKey },
      body: JSON.stringify(anPayload),
    });
    const anJson2 = await anRes2.json() as { data: { caseId: string } };
    assert.equal(anRes2.status, 200);
    assert.equal(anJson2.data.caseId, anJson1.data.caseId);
    assert.equal(annapurnaStore.cases.filter((c) => c.caseId === anJson1.data.caseId).length, 1);

    // 4. CO — CSC Order + idempotent replay
    const svc = cscStore.services.find((s) => s.active);
    assert.ok(svc, 'Active CSC service required');
    svc.rateConfigured = true;
    svc.serviceCharge = 50;
    svc.govtFee = 20;
    svc.totalAmount = 70;
    svc.unitType = 'Per Application';
    const coKey = 'step4-co-idem-1';
    const coPayload = {
      customerName: 'Step4 Citizen',
      mobile: '9876500112',
      items: [{ serviceId: svc.id, quantity: 1 }],
      advancePayment: 0,
      idempotencyKey: coKey,
    };
    const coRes1 = await fetch(`${baseUrl}/api/csc/orders`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': coKey },
      body: JSON.stringify(coPayload),
    });
    const coJson1 = await coRes1.json() as { data: { orderId: string } };
    assert.equal(coRes1.status, 201, JSON.stringify(coJson1));
    assert.match(coJson1.data.orderId, /^MC-CO-\d{9}$/);

    const coRes2 = await fetch(`${baseUrl}/api/csc/orders`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': coKey },
      body: JSON.stringify(coPayload),
    });
    const coJson2 = await coRes2.json() as { data: { orderId: string } };
    assert.equal(coRes2.status, 200);
    assert.equal(coJson2.data.orderId, coJson1.data.orderId);
    assert.equal(cscStore.orders.filter((o) => o.orderId === coJson1.data.orderId).length, 1);

    // 5. PO — PVC Order + idempotent replay + invoice lookup (both legacy & new)
    const pvcType = cscStore.pvcCardTypes.find((t) => t.active);
    assert.ok(pvcType, 'Active PVC card type required');
    const poKey = 'step4-po-idem-1';
    const poPayload = {
      orderMode: 'INDIVIDUAL',
      customerId: appRec.customerId,
      parentApplicationNo: appRec.applicationNo,
      items: [{ cardTypeId: pvcType.id, quantity: 1 }],
      advancePayment: 0,
      idempotencyKey: poKey,
    };
    const poRes1 = await fetch(`${baseUrl}/api/csc/pvc/orders`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': poKey },
      body: JSON.stringify(poPayload),
    });
    const poJson1 = await poRes1.json() as { data: { orderId: string } };
    assert.equal(poRes1.status, 201, JSON.stringify(poJson1));
    assert.match(poJson1.data.orderId, /^MC-PO-\d{9}$/);

    const poRes2 = await fetch(`${baseUrl}/api/csc/pvc/orders`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': poKey },
      body: JSON.stringify(poPayload),
    });
    const poJson2 = await poRes2.json() as { data: { orderId: string } };
    assert.equal(poRes2.status, 200);
    assert.equal(poJson2.data.orderId, poJson1.data.orderId);
    assert.equal(cscStore.pvcOrders.filter((o) => o.orderId === poJson1.data.orderId).length, 1);

    // Invoice works for new MC-PO- order
    const invResNew = await fetch(`${baseUrl}/api/csc/pvc/orders/${encodeURIComponent(poJson1.data.orderId)}/invoice`, {
      headers: authHeaders,
    });
    assert.equal(invResNew.status, 200);

    // 6. TX — WBSEDCL Payment creates MC-TX-... while receipt stays legacy MCR-...
    const wbsRes = await fetch(`${baseUrl}/api/wbsedcl/pay`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: cust.customerId,
        consumerId: '123456789',
        installmentId: 'INST-STEP4-1',
        billAmount: 500,
        paymentMethod: 'Cash',
        idempotencyKey: 'step4-wbs-tx-1',
      }),
    });
    const wbsJson = await wbsRes.json() as { data: { transactionId: string; receiptNo: string } };
    assert.equal(wbsRes.status, 201, JSON.stringify(wbsJson));
    assert.match(wbsJson.data.transactionId, /^MC-TX-\d{9}$/);
    // 6. TX — WBSEDCL Payment creates MC-TX-... and gapless MC-RC-...
    assert.match(wbsJson.data.receiptNo, /^MC-RC-\d{9}$/);

    // 7. PC — Payment Correction on confirmed payment creates MC-PC-... + idempotent replay
    const confirmedPay = erpStore.payments.find(
      (p) =>
        p.verificationStatus === 'Confirmed' &&
        !p.isVoided &&
        p.amount >= 20 &&
        erpStore.applications.some((a) => a.applicationNo === p.applicationNo)
    );
    assert.ok(confirmedPay, 'Confirmed fixture payment required');
    const pcKey = 'step4-pc-idem-1';
    const pcPayload = {
      linkedTransactionId: confirmedPay.transactionId,
      correctionType: 'ADJUSTMENT',
      adjustmentDirection: 'DECREASE',
      amount: 10,
      reason: 'Step 4 idempotent adjustment test',
      idempotencyKey: pcKey,
    };
    const pcRes1 = await fetch(`${baseUrl}/api/erp/payments/corrections`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': pcKey },
      body: JSON.stringify(pcPayload),
    });
    const pcJson1 = await pcRes1.json() as { data: { correction: { correctionId: string } } };
    assert.equal(pcRes1.status, 201, JSON.stringify(pcJson1));
    assert.match(pcJson1.data.correction.correctionId, /^MC-PC-\d{9}$/);

    const pcRes2 = await fetch(`${baseUrl}/api/erp/payments/corrections`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': pcKey },
      body: JSON.stringify(pcPayload),
    });
    const pcJson2 = await pcRes2.json() as { data: { correction: { correctionId: string } } };
    assert.equal(pcRes2.status, 200);
    assert.equal(pcJson2.data.correction.correctionId, pcJson1.data.correction.correctionId);
    assert.equal(
      erpStore.paymentCorrections.filter((c) => c.correctionId === pcJson1.data.correction.correctionId).length,
      1
    );

    // 8. Payment Recovery — record-payment & correct-payment use MC-TX- and MC-PC- (NO Date.now() / PCOR-)
    const dueApp = erpStore.applications.find((a) => (a.financialSummary?.balanceDue ?? 0) >= 30);
    if (dueApp) {
      const recPayRes = await fetch(
        `${baseUrl}/api/erp/recovery/applications/${encodeURIComponent(dueApp.applicationNo)}/payments`,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            amount: 10,
            paymentMethod: 'Cash',
            notes: 'Step 4 recovery TX test',
            idempotencyKey: 'step4-rec-pay-1',
          }),
        }
      );
      const recPayJson = await recPayRes.json() as { data: { payment: { transactionId: string; receiptNo: string } } };
      assert.equal(recPayRes.status, 200, JSON.stringify(recPayJson));
      assert.match(recPayJson.data.payment.transactionId, /^MC-TX-\d{9}$/);
      assert.match(recPayJson.data.payment.receiptNo, /^MC-RC-\d{9}$/);

      const dossierBefore = await fetch(
        `${baseUrl}/api/erp/recovery/applications/${encodeURIComponent(dueApp.applicationNo)}`,
        { headers: authHeaders }
      );
      const dossierJson = await dossierBefore.json() as { data: { financialState: { cumulativePaid: number; netPayable: number } } };
      const prevPaid = dossierJson.data.financialState.cumulativePaid;
      const netPayable = dossierJson.data.financialState.netPayable;
      if (prevPaid + 5 <= netPayable) {
        const corRes = await fetch(
          `${baseUrl}/api/erp/recovery/applications/${encodeURIComponent(dueApp.applicationNo)}/correct-payment`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              correctedPaidAmount: prevPaid + 5,
              expectedPaidAmount: prevPaid,
              paymentMethod: 'Cash',
              reason: 'Step 4 recovery PC/TX test',
              confirmed: true,
              idempotencyKey: 'step4-rec-cor-1',
            }),
          }
        );
        const corJson = await corRes.json() as {
          data: { correction: { correctionId: string; linkedTransactionIds: string[] }; financialState: { cumulativePaid: number } };
        };
        assert.equal(corRes.status, 200, JSON.stringify(corJson));
        assert.match(corJson.data.correction.correctionId, /^MC-PC-\d{9}$/);
        assert.ok(corJson.data.correction.linkedTransactionIds.every((id) => /^MC-TX-\d{9}$/.test(id)));
        assert.equal(corJson.data.financialState.cumulativePaid, prevPaid + 5);
      }
    }
  });
});

test('Step 4 — fail closed (503, zero saved records, no Date.now()/array-length fallback) when Firestore is unavailable', async () => {
  await withServer({ failRefDb: true }, async ({ baseUrl, authHeaders, erpStore, cscStore, annapurnaStore }) => {
    const appRec = erpStore.applications[0];
    const cust = erpStore.customers.find((c) => c.customerId === appRec.customerId) || erpStore.customers[0];
    const svc = cscStore.services.find((s) => s.active)!;
    const pvcType = cscStore.pvcCardTypes.find((t) => t.active)!;

    const beforeRa = erpStore.reassignmentRequests.length;
    const beforeCn = erpStore.cancellationRequests.length;
    const beforeAn = annapurnaStore.cases.length;
    const beforeCo = cscStore.orders.length;
    const beforePo = cscStore.pvcOrders.length;
    const beforeWbs = erpStore.wbsedclTransactions.length;

    const raRes = await fetch(`${baseUrl}/api/erp/applications/${encodeURIComponent(appRec.applicationNo)}/reassignment-requests`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ proposedCounterCode: 'C2', reason: 'Should fail closed' }),
    });
    assert.equal(raRes.status, 503);
    assert.equal(erpStore.reassignmentRequests.length, beforeRa);

    const cnRes = await fetch(`${baseUrl}/api/erp/applications/${encodeURIComponent(appRec.applicationNo)}/cancellation-requests`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reason: 'Should fail closed' }),
    });
    assert.equal(cnRes.status, 503);
    assert.equal(erpStore.cancellationRequests.length, beforeCn);

    const anRes = await fetch(`${baseUrl}/api/annapurna/cases`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        caseFormMode: 'CASE_MANAGEMENT',
        customerId: cust.customerId,
        beneficiaryName: cust.fullName,
        mobile: '9876543211',
        village: 'Fail Village',
        district: 'Malda',
        pinCode: '732101',
        serviceCharge: 100,
        govtFee: 0,
      }),
    });
    assert.equal(anRes.status, 503);
    assert.equal(annapurnaStore.cases.length, beforeAn);

    const coRes = await fetch(`${baseUrl}/api/csc/orders`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerName: 'Fail Citizen',
        mobile: '9876500113',
        items: [{ serviceId: svc.id, quantity: 1 }],
      }),
    });
    assert.equal(coRes.status, 503);
    assert.equal(cscStore.orders.length, beforeCo);

    const poRes = await fetch(`${baseUrl}/api/csc/pvc/orders`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        orderMode: 'INDIVIDUAL',
        customerId: appRec.customerId,
        parentApplicationNo: appRec.applicationNo,
        items: [{ cardTypeId: pvcType.id, quantity: 1 }],
      }),
    });
    assert.equal(poRes.status, 503);
    assert.equal(cscStore.pvcOrders.length, beforePo);

    const wbsRes = await fetch(`${baseUrl}/api/wbsedcl/pay`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: cust.customerId,
        consumerId: '123456789',
        installmentId: 'INST-FAIL-1',
        billAmount: 500,
        paymentMethod: 'Cash',
      }),
    });
    assert.equal(wbsRes.status, 503);
    assert.equal(erpStore.wbsedclTransactions.length, beforeWbs);
  });
});
