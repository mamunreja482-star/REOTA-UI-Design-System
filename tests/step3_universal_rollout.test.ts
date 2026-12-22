import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import type { Firestore } from 'firebase-admin/firestore';
import {
  deriveCustomerReferenceNo,
  deriveCustomerReferralCode,
  getFeedbackFirestoreDocId,
  isAnyCustomerId,
  matchesAnyReference,
  matchesFeedbackIdentifier,
  REF_PREFIX_REGISTRY,
} from '../shared/referenceRegistry.js';
import { parseAndValidateAppointmentQrUrl } from '../shared/appointmentQr.js';
import {
  getCustomerIdCardFilename,
  getCustomerIdCardPdfFilename,
} from '../frontend/components/CustomerIdCard.js';
import { mapFirestoreFeedbackDoc } from '../frontend/services/erpFirestore.js';
import { createFirestoreReferenceAdapter } from '../server/referenceFirestoreAdapter.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';
import { ErpStore } from '../server/erpStore.js';
import { CscStore } from '../server/cscStore.js';
import { createApp } from '../server/app.js';
import { seedTestFixtures } from '../server/testFixtures.js';
import { performFourLayerLogin } from './testAuthHelper.js';
import { attachMockReferenceAdapter } from './mockReferenceFirestore.js';

async function withServer(
  options: {
    attachMockDb?: boolean;
    failRefDb?: boolean;
  },
  fn: (ctx: {
    baseUrl: string;
    authHeaders: Record<string, string>;
    erpStore: ErpStore;
    cscStore: CscStore;
    phase03Store: Phase03Store;
  }) => Promise<void>
) {
  const sec = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(sec, phase03Store);
  const cscStore = new CscStore();
  seedTestFixtures({ securityStore: sec, erpStore, cscStore, phase03Store });

  if (options.failRefDb) {
    phase03Store.docSequence.universal.setFirestoreAdapter(
      createFirestoreReferenceAdapter(() => null)
    );
  } else if (options.attachMockDb) {
    attachMockReferenceAdapter(phase03Store);
  }

  const app = createApp(sec, {
    phase03Store,
    erpStore,
    cscStore,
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
      ...(login.cookies.mun_csrf ? { 'X-CSRF-Token': login.cookies.mun_csrf } : {}),
    };
    await fn({ baseUrl, authHeaders, erpStore, cscStore, phase03Store });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('Step 3 — all 32 active prefixes (incl. CU, AP, AT, GR, FD, CM, DN) are enabled', () => {
  const off = REF_PREFIX_REGISTRY.filter((e) => !e.useNewReference).map((e) => e.prefix).sort();
  assert.deepEqual(off, []);
  for (const p of ['CU', 'AP', 'AT', 'GR', 'FD', 'CM', 'DN']) {
    assert.equal(REF_PREFIX_REGISTRY.find((e) => e.prefix === p)?.useNewReference, true, `${p} must stay enabled`);
  }
  assert.equal(REF_PREFIX_REGISTRY.length, 32);
});

test('Step 3 — old-number and new-number dual-format search, customer helpers, and ID card filenames', () => {
  assert.equal(isAnyCustomerId('MCC-2026-27-000042'), true);
  assert.equal(isAnyCustomerId('MC-CU-000000001'), true);
  assert.equal(isAnyCustomerId('INVALID-123'), false);

  assert.equal(deriveCustomerReferenceNo('MCC-2026-27-000042'), 'MCR-2026-27-000042');
  assert.equal(deriveCustomerReferenceNo('MC-CU-000000001'), 'MC-CU-000000001');
  assert.equal(deriveCustomerReferralCode('MCC-2026-27-000042'), 'REF-2026-27-000042');
  assert.equal(deriveCustomerReferralCode('MC-CU-000000001'), 'REF-000000001');

  assert.equal(getCustomerIdCardFilename('MCC-2026-27-000042'), 'MCC-Card-MCC-2026-27-000042.png');
  assert.equal(getCustomerIdCardPdfFilename('MCC-2026-27-000042'), 'MCC-Card-MCC-2026-27-000042.pdf');
  assert.equal(getCustomerIdCardFilename('MC-CU-000000001'), 'MC-Card-MC-CU-000000001.png');
  assert.equal(getCustomerIdCardPdfFilename('MC-CU-000000001'), 'MC-Card-MC-CU-000000001.pdf');

  // Search works for old AND new formats across all 5 modules
  assert.equal(matchesAnyReference({ customerId: 'MCC-2026-27-000042' }, 'MCC-2026-27-000042'), true);
  assert.equal(matchesAnyReference({ customerId: 'MC-CU-000000001', referenceNo: 'MC-CU-000000001' }, 'MC-CU-000000001'), true);
  assert.equal(matchesAnyReference({ applicationNo: 'MCA-2026-27-000009' }, 'MCA-2026-27-000009'), true);
  assert.equal(matchesAnyReference({ applicationNo: 'MC-AP-000000001' }, 'MC-AP-000000001'), true);
  assert.equal(matchesAnyReference({ appointmentId: 'MAP-2026-27-000005' }, 'MAP-2026-27-000005'), true);
  assert.equal(matchesAnyReference({ appointmentId: 'MC-AT-000000001' }, 'MC-AT-000000001'), true);
  assert.equal(matchesAnyReference({ trackingId: 'GRV-2026-0001' }, 'GRV-2026-0001'), true);
  assert.equal(matchesAnyReference({ trackingId: 'MC-GR-000000001' }, 'MC-GR-000000001'), true);
  assert.equal(matchesAnyReference({ feedbackNo: 'FB-2026-00001', id: 'FB-2026-00001' }, 'FB-2026-00001'), true);
  assert.equal(matchesAnyReference({ feedbackNo: 'MC-FD-000000001', id: 'MC-FD-000000001' }, 'MC-FD-000000001'), true);
});

test('Step 3 — appointment QR parser accepts both legacy MAP- and new MC-AT- payloads', () => {
  const legacyPipe = parseAndValidateAppointmentQrUrl('MAP-2026-27-000001|tok_old|9876543210');
  assert.equal(legacyPipe.ok, true);
  if (legacyPipe.ok) {
    assert.equal(legacyPipe.appointmentId, 'MAP-2026-27-000001');
    assert.equal(legacyPipe.trackingToken, 'tok_old');
    assert.equal(legacyPipe.mobile, '9876543210');
  }

  const newPipe = parseAndValidateAppointmentQrUrl('MC-AT-000000001|tok_new|9876543210');
  assert.equal(newPipe.ok, true);
  if (newPipe.ok) {
    assert.equal(newPipe.appointmentId, 'MC-AT-000000001');
    assert.equal(newPipe.trackingToken, 'tok_new');
    assert.equal(newPipe.mobile, '9876543210');
  }

  // Order reversed (token first, ID second)
  const reversedNewPipe = parseAndValidateAppointmentQrUrl('tok_rev|MC-AT-000000042|9876543210');
  assert.equal(reversedNewPipe.ok, true);
  if (reversedNewPipe.ok) {
    assert.equal(reversedNewPipe.appointmentId, 'MC-AT-000000042');
    assert.equal(reversedNewPipe.trackingToken, 'tok_rev');
  }

  // URL format
  const newUrl = parseAndValidateAppointmentQrUrl(
    'https://muncomputer.org/?appointmentId=MC-AT-000000009&token=tok_url',
    'https://muncomputer.org'
  );
  assert.equal(newUrl.ok, true);
  if (newUrl.ok) {
    assert.equal(newUrl.appointmentId, 'MC-AT-000000009');
    assert.equal(newUrl.trackingToken, 'tok_url');
  }
});

test('Step 3 — Feedback doc IDs, mapping, edit matching, and delete work for BOTH legacy FB-FB- and new MC-FD-', () => {
  // New FD: Firestore doc ID EQUALS reference number (no FB- prefix!)
  assert.equal(getFeedbackFirestoreDocId('MC-FD-000000001'), 'MC-FD-000000001');
  // Legacy FB- and FB-FB- preserved without renaming/migrating
  assert.equal(getFeedbackFirestoreDocId('FB-2026-00001'), 'FB-FB-2026-00001');
  assert.equal(getFeedbackFirestoreDocId('FB-FB-2026-00001'), 'FB-FB-2026-00001');

  // Matcher works for edit/lookup across all three representations
  const legacyFb = { id: 'FB-2026-00001', feedbackNo: 'FB-2026-00001' };
  assert.equal(matchesFeedbackIdentifier(legacyFb, 'FB-2026-00001'), true);
  assert.equal(matchesFeedbackIdentifier(legacyFb, 'FB-FB-2026-00001'), true);
  assert.equal(matchesFeedbackIdentifier(legacyFb, 'MC-FD-000000001'), false);

  const newFd = { id: 'MC-FD-000000001', feedbackNo: 'MC-FD-000000001' };
  assert.equal(matchesFeedbackIdentifier(newFd, 'MC-FD-000000001'), true);
  assert.equal(matchesFeedbackIdentifier(newFd, 'FB-MC-FD-000000001'), false);

  // Frontend Firestore mapper keeps legacy FB-FB- normalized cleanly and MC-FD- verbatim
  const mappedLegacy = mapFirestoreFeedbackDoc('FB-FB-2026-00007', { customerName: 'Test Old' });
  assert.equal(mappedLegacy.feedbackNo, 'FB-2026-00007');
  assert.equal(mappedLegacy.id, 'FB-2026-00007');

  const mappedNew = mapFirestoreFeedbackDoc('MC-FD-000000001', {
    id: 'MC-FD-000000001',
    feedbackNo: 'MC-FD-000000001',
    customerName: 'Test New',
  });
  assert.equal(mappedNew.feedbackNo, 'MC-FD-000000001');
  assert.equal(mappedNew.id, 'MC-FD-000000001');

  // Cascade delete candidate list matches both legacy FB-FB-/FB- and new MC-FD-
  const removedFeedbacks = [legacyFb, newFd];
  const deleteIds = removedFeedbacks.flatMap((f) => {
    const rawId = String(f.id);
    const canonicalDocId = getFeedbackFirestoreDocId(rawId);
    return canonicalDocId === rawId ? [rawId] : [canonicalDocId, rawId];
  });
  assert.deepEqual(deleteIds, ['FB-FB-2026-00001', 'FB-2026-00001', 'MC-FD-000000001']);
});

test('Step 3 — storage path ownership check accepts BOTH MCC- and MC-CU- customer folders and rejects mismatches', async () => {
  await withServer({ attachMockDb: true }, async ({ baseUrl, authHeaders, erpStore }) => {
    const legacyApp = erpStore.applications.find((a) => /^MCC-/i.test(a.customerId));
    assert.ok(legacyApp, 'Fixture should contain a legacy MCC- customer application');

    // Add a new universal MC-CU- customer application
    erpStore.applications.push({
      ...legacyApp,
      id: 999901,
      applicationNo: 'MC-AP-000000901',
      customerId: 'MC-CU-000000901',
    });

    // Legacy MCC- path mismatch must be rejected with 403 folder mismatch
    const legacyMismatchRes = await fetch(`${baseUrl}/api/erp/storage/upload`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        folder: `applications/MCC-2099-00-999999/${legacyApp.applicationNo}`,
        fileName: 'doc.png',
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      }),
    });
    assert.equal(legacyMismatchRes.status, 403);
    const legacyMismatchJson = await legacyMismatchRes.json();
    assert.match(String(legacyMismatchJson.message || ''), /customer folder mismatch/i);

    // New MC-CU- path mismatch must ALSO be rejected with 403 folder mismatch
    const newMismatchRes = await fetch(`${baseUrl}/api/erp/storage/upload`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        folder: 'applications/MC-CU-000000999/MC-AP-000000901',
        fileName: 'doc.png',
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      }),
    });
    assert.equal(newMismatchRes.status, 403);
    const newMismatchJson = await newMismatchRes.json();
    assert.match(String(newMismatchJson.message || ''), /customer folder mismatch/i);
  });
});

test('Step 3 — CU, GR, FD endpoints use central Firestore generator with idempotency and fail closed saving nothing on failure', async () => {
  // 1. Healthy mock Firestore reference adapter
  await withServer({ attachMockDb: true }, async ({ baseUrl, authHeaders, cscStore, erpStore }) => {
    const prevGrievancesLen = cscStore.grievances.length;
    const prevFeedbacksLen = erpStore.feedbacks.length;

    // Customer reserve-id -> MC-CU-000000001 + idempotent replay
    const resCu1 = await fetch(`${baseUrl}/api/erp/customers/reserve-id`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'cu-step3-key-1',
      },
      body: JSON.stringify({ fullName: 'Test Citizen' }),
    });
    assert.equal(resCu1.status, 200);
    const cuJson1 = await resCu1.json();
    assert.equal(cuJson1.data.customerId, 'MC-CU-000000001');
    assert.equal(cuJson1.data.referenceNo, 'MC-CU-000000001');

    const resCuReplay = await fetch(`${baseUrl}/api/erp/customers/reserve-id`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'cu-step3-key-1',
      },
      body: JSON.stringify({ fullName: 'Test Citizen' }),
    });
    assert.equal(resCuReplay.status, 200);
    const cuReplayJson = await resCuReplay.json();
    assert.equal(cuReplayJson.data.customerId, 'MC-CU-000000001');

    // Grievance -> MC-GR-000000001 (does NOT increment in-memory grievanceSeq)
    const beforeSeq = (cscStore as unknown as { grievanceSeq: number }).grievanceSeq;
    const resGr = await fetch(`${baseUrl}/api/csc/grievances`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'gr-step3-key-1',
      },
      body: JSON.stringify({
        customerName: 'Test Citizen',
        mobile: '9876543210',
        complaintCategory: 'General',
        serviceType: 'Application Drafting',
        complaintSubject: 'Delayed certificate',
        complaintDetails: 'Please resolve.',
      }),
    });
    assert.equal(resGr.status, 201);
    const grJson = await resGr.json();
    assert.equal(grJson.data.id, 'MC-GR-000000001');
    assert.equal(grJson.data.internalTrackingId, 'MC-GR-000000001');
    assert.equal((cscStore as unknown as { grievanceSeq: number }).grievanceSeq, beforeSeq);
    assert.equal(cscStore.grievances.length, prevGrievancesLen + 1);

    // Repeating same Idempotency-Key must replay MC-GR-000000001 with ZERO duplicate rows
    const resGrReplay = await fetch(`${baseUrl}/api/csc/grievances`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'gr-step3-key-1',
      },
      body: JSON.stringify({
        customerName: 'Test Citizen',
        mobile: '9876543210',
        complaintCategory: 'General',
        serviceType: 'Application Drafting',
        complaintSubject: 'Delayed certificate',
        complaintDetails: 'Please resolve.',
      }),
    });
    assert.equal(resGrReplay.status, 200);
    const grReplayJson = await resGrReplay.json();
    assert.equal(grReplayJson.data.internalTrackingId, 'MC-GR-000000001');
    assert.equal(cscStore.grievances.length, prevGrievancesLen + 1);

    // Feedback -> MC-FD-000000001 (and old FB-FB- PATCH still works)
    erpStore.feedbacks.push({
      id: 'FB-2026-00099',
      feedbackNo: 'FB-2026-00099',
      customerName: 'Legacy User',
      mobile: '9000000099',
      whatsapp: '9000000099',
      serviceName: 'Legacy Service',
      rating: 8,
      isNegative: false,
      comments: 'Old review',
      testimonialConsent: false,
      isPrivate: true,
      allowAdminEdit: false,
      status: 'Submitted',
      reviewed: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const resFd = await fetch(`${baseUrl}/api/erp/feedback`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'fd-step3-key-1',
      },
      body: JSON.stringify({
        customerName: 'New User',
        mobile: '9876500001',
        rating: 9,
        comments: 'Fast service',
      }),
    });
    assert.equal(resFd.status, 201);
    const fdJson = await resFd.json();
    assert.equal(fdJson.data.id, 'MC-FD-000000001');
    assert.equal(fdJson.data.feedbackNo, 'MC-FD-000000001');
    assert.equal(erpStore.feedbacks.length, prevFeedbacksLen + 2);

    // Repeating same Idempotency-Key must replay MC-FD-000000001 with ZERO duplicate rows
    const resFdReplay = await fetch(`${baseUrl}/api/erp/feedback`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'fd-step3-key-1',
      },
      body: JSON.stringify({
        customerName: 'New User',
        mobile: '9876500001',
        rating: 9,
        comments: 'Fast service',
      }),
    });
    assert.equal(resFdReplay.status, 200);
    const fdReplayJson = await resFdReplay.json();
    assert.equal(fdReplayJson.data.id, 'MC-FD-000000001');
    assert.equal(erpStore.feedbacks.length, prevFeedbacksLen + 2);

    // Edit legacy feedback using FB-FB- doc ID AND edit new MC-FD- feedback
    const patchLegacy = await fetch(`${baseUrl}/api/erp/feedback/FB-FB-2026-00099`, {
      method: 'PATCH',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ internalRemarks: 'Legacy editable' }),
    });
    assert.equal(patchLegacy.status, 200);

    const patchNew = await fetch(`${baseUrl}/api/erp/feedback/MC-FD-000000001`, {
      method: 'PATCH',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ internalRemarks: 'New editable' }),
    });
    assert.equal(patchNew.status, 200);
  });

  // 2. Failing Firestore reference adapter -> strictly 503 and ZERO records saved
  await withServer({ failRefDb: true }, async ({ baseUrl, authHeaders, cscStore, erpStore }) => {
    const startGrievances = cscStore.grievances.length;
    const startFeedbacks = erpStore.feedbacks.length;
    const startCustomers = erpStore.customers.length;

    const failCu = await fetch(`${baseUrl}/api/erp/customers/reserve-id`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Fail Customer' }),
    });
    assert.equal(failCu.status, 503);
    assert.equal(erpStore.customers.length, startCustomers);

    const failGr = await fetch(`${baseUrl}/api/csc/grievances`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Fail Grievance',
        mobile: '9876543210',
        complaintCategory: 'General',
        serviceType: 'Application Drafting',
        complaintSubject: 'Should fail cleanly',
        complaintDetails: 'No fallback allowed.',
      }),
    });
    assert.equal(failGr.status, 503);
    assert.equal(cscStore.grievances.length, startGrievances);

    const failFd = await fetch(`${baseUrl}/api/erp/feedback`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Fail Feedback',
        mobile: '9876500002',
        rating: 8,
        comments: 'Should fail cleanly',
      }),
    });
    assert.equal(failFd.status, 503);
    assert.equal(erpStore.feedbacks.length, startFeedbacks);
  });
});
