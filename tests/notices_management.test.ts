import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { seedTestFixtures } from '../server/testFixtures.js';
import {
  type FirebaseStorageBucketLike,
  type FirebaseStorageFileLike,
  type FirebaseStorageTestAdapter,
  resetFirebaseStorageHealthCache,
  setStorageTestAdapter,
} from '../server/firebaseAdminDb.js';
import { createFirestoreReferenceAdapter } from '../server/referenceFirestoreAdapter.js';
import { createMockTransactionalFirestore } from './mockReferenceFirestore.js';
import { performFourLayerLogin, seedLegacyTestUser } from './testAuthHelper.js';

const VALID_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');
const VALID_PDF_B64 = VALID_PDF_BYTES.toString('base64');
const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);
const VALID_PNG_B64 = VALID_PNG_BYTES.toString('base64');

function createInMemoryBucketAdapter(): {
  adapter: FirebaseStorageTestAdapter;
  objects: Map<string, { buffer: Buffer; contentType: string }>;
} {
  const objects = new Map<string, { buffer: Buffer; contentType: string }>();
  const makeFile = (objectPath: string): FirebaseStorageFileLike => ({
    name: objectPath,
    async save(data, options = {}) {
      const buf = Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(data);
      objects.set(objectPath, {
        buffer: buf,
        contentType: options.contentType || 'application/pdf',
      });
    },
    async download() {
      const entry = objects.get(objectPath);
      if (!entry) throw new Error('404 No such object: ' + objectPath);
      return [Buffer.from(entry.buffer)];
    },
    async exists() {
      return [objects.has(objectPath)];
    },
    async getMetadata() {
      const entry = objects.get(objectPath);
      if (!entry) throw new Error('404 No such object: ' + objectPath);
      return [
        {
          contentType: entry.contentType,
          size: entry.buffer.length,
          updated: new Date().toISOString(),
        },
      ];
    },
    async delete() {
      objects.delete(objectPath);
      return [];
    },
  });

  const bucketObj: FirebaseStorageBucketLike = {
    name: 'appmuncomputerorg.firebasestorage.app',
    async exists() {
      return [true];
    },
    file(objectPath: string) {
      return makeFile(objectPath);
    },
    async getFiles(opts) {
      const prefix = opts?.prefix || '';
      const matched = Array.from(objects.entries())
        .filter(([k]) => !prefix || k.startsWith(prefix))
        .map(([k, v]) => ({ name: k, metadata: { contentType: v.contentType } }));
      return [matched];
    },
  };

  return {
    adapter: {
      bucket() {
        return bucketObj;
      },
    },
    objects,
  };
}

async function apiJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  body?: unknown,
  cookies: Record<string, string> = {},
  extraHeaders: Record<string, string> = {}
): Promise<{ status: number; body: any; rawText: string; headers: Headers }> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(cookies.mun_csrf ? { 'X-CSRF-Token': cookies.mun_csrf } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const rawText = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = rawText;
  }
  return { status: res.status, body: parsed, rawText, headers: res.headers };
}

test('Notice Board End-to-End: RBAC, PDF-only Storage (notices/), Universal NT Ref No, and Public PDF Display', async () => {
  const prevEnableEnv = process.env.ENABLE_FIREBASE_STORAGE;
  const prevProjEnv = process.env.FIREBASE_PROJECT_ID;
  const prevBucketEnv = process.env.FIREBASE_STORAGE_BUCKET;
  process.env.ENABLE_FIREBASE_STORAGE = 'true';
  process.env.FIREBASE_PROJECT_ID = 'appmuncomputerorg';
  process.env.FIREBASE_STORAGE_BUCKET = 'appmuncomputerorg.firebasestorage.app';
  resetFirebaseStorageHealthCache();

  const memBucket = createInMemoryBucketAdapter();
  setStorageTestAdapter(memBucket.adapter);

  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  seedTestFixtures({ securityStore, phase03Store, erpStore });

  const mockRefDb = createMockTransactionalFirestore();
  phase03Store.docSequence.universal.setFirestoreAdapter(
    createFirestoreReferenceAdapter(() => mockRefDb.db)
  );

  const staffUser = seedLegacyTestUser(securityStore, {
    role: 'STAFF',
    email: 'notice_staff@muncomputer.test',
    mobile: '9830009901',
    fullName: 'Notice Staff Test',
  });
  const customerUser = seedLegacyTestUser(securityStore, {
    role: 'CUSTOMER',
    email: 'notice_cust@muncomputer.test',
    mobile: '9830009902',
    fullName: 'Notice Customer Test',
  });

  const app = createApp(securityStore, { phase03Store, erpStore, enableRateLimit: false });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Unauthenticated access must fail closed
    const unauthRes = await apiJson(baseUrl, 'GET', '/api/erp/notices');
    assert.equal(unauthRes.status, 401);

    // Login users
    const adminLogin = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const managerLogin = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110002', 'Manager@2026!');
    const staffLogin = await performFourLayerLogin(baseUrl, securityStore, staffUser.userId, staffUser.password);
    const custLogin = await performFourLayerLogin(baseUrl, securityStore, customerUser.userId, customerUser.password);

    // 2. Staff & Customer without settings.EDIT/notifications.ADD are blocked (403)
    const staffListRes = await apiJson(baseUrl, 'GET', '/api/erp/notices', undefined, staffLogin.cookies);
    assert.equal(staffListRes.status, 403);
    const custListRes = await apiJson(baseUrl, 'GET', '/api/erp/notices', undefined, custLogin.cookies);
    assert.equal(custListRes.status, 403);

    // 3. Admin & Manager can preview next Notice Ref No (starts at MC-NT-000000001)
    const previewRes = await apiJson(
      baseUrl,
      'GET',
      '/api/erp/notices/next-ref-preview',
      undefined,
      managerLogin.cookies
    );
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.body?.data?.nextRefNo, 'MC-NT-000000001');

    // 4. Reject non-PDF upload into notices/ storage
    const badMimeUpload = await apiJson(
      baseUrl,
      'POST',
      '/api/erp/storage/upload',
      {
        folder: 'notices',
        fileName: 'bad_image.png',
        contentType: 'image/png',
        base64: VALID_PNG_B64,
      },
      adminLogin.cookies
    );
    assert.equal(badMimeUpload.status, 422);

    const forgedPdfUpload = await apiJson(
      baseUrl,
      'POST',
      '/api/erp/storage/upload',
      {
        folder: 'notices',
        fileName: 'forged.pdf',
        contentType: 'application/pdf',
        base64: VALID_PNG_B64,
      },
      adminLogin.cookies
    );
    assert.equal(forgedPdfUpload.status, 422);

    // 5. Valid PDF upload into notices/ succeeds
    const validUpload = await apiJson(
      baseUrl,
      'POST',
      '/api/erp/storage/upload',
      {
        folder: 'notices',
        fileName: 'domkal_holiday_notice.pdf',
        contentType: 'application/pdf',
        base64: VALID_PDF_B64,
      },
      adminLogin.cookies
    );
    assert.equal(validUpload.status, 201);
    const storagePath = String(validUpload.body?.data?.storagePath || '');
    assert.ok(storagePath.startsWith('notices/'));
    assert.ok(memBucket.objects.has(storagePath));

    // 6. Publish active notice -> atomic MC-NT-000000001 + idempotency replay
    const idemKey = 'notice-idem-001';
    const createRes = await apiJson(
      baseUrl,
      'POST',
      '/api/erp/notices',
      {
        title: 'Domkal Counter Holiday Notice',
        category: 'Holiday',
        date: '2026-12-25',
        isActive: true,
        storagePath,
        fileName: 'domkal_holiday_notice.pdf',
        fileSizeBytes: VALID_PDF_BYTES.length,
        idempotencyKey: idemKey,
      },
      adminLogin.cookies
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body?.data?.notice?.refNo, 'MC-NT-000000001');
    assert.equal(createRes.body?.data?.nextRefNo, 'MC-NT-000000002');
    assert.equal(
      createRes.body?.data?.notice?.pdfUrl,
      '/api/public/portal/notices/MC-NT-000000001/pdf'
    );

    const replayRes = await apiJson(
      baseUrl,
      'POST',
      '/api/erp/notices',
      {
        title: 'Domkal Counter Holiday Notice',
        category: 'Holiday',
        date: '2026-12-25',
        isActive: true,
        storagePath,
        fileName: 'domkal_holiday_notice.pdf',
        idempotencyKey: idemKey,
      },
      adminLogin.cookies
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.body?.data?.notice?.refNo, 'MC-NT-000000001');

    // 7. Create a second notice as Draft -> allocates MC-NT-000000002, hidden from public portal
    const draftUpload = await apiJson(
      baseUrl,
      'POST',
      '/api/erp/storage/upload',
      {
        folder: 'notices',
        fileName: 'internal_draft.pdf',
        contentType: 'application/pdf',
        base64: VALID_PDF_B64,
      },
      managerLogin.cookies
    );
    assert.equal(draftUpload.status, 201);
    const draftStoragePath = String(draftUpload.body?.data?.storagePath || '');

    const createDraftRes = await apiJson(
      baseUrl,
      'POST',
      '/api/erp/notices',
      {
        title: 'Upcoming Counter Timing Draft',
        category: 'Counter Update',
        date: '2026-12-28',
        isActive: false,
        storagePath: draftStoragePath,
        fileName: 'internal_draft.pdf',
      },
      managerLogin.cookies
    );
    assert.equal(createDraftRes.status, 201);
    assert.equal(createDraftRes.body?.data?.notice?.refNo, 'MC-NT-000000002');
    assert.equal(createDraftRes.body?.data?.nextRefNo, 'MC-NT-000000003');

    // 8. Public Notice Board shows Active notice with Ref No + PDF URL, and hides Draft
    const publicListRes = await apiJson(baseUrl, 'GET', '/api/public/portal/notices');
    assert.equal(publicListRes.status, 200);
    const publicNotices = publicListRes.body?.data?.notices as Array<Record<string, unknown>>;
    const activePub = publicNotices.find((n) => n.refNo === 'MC-NT-000000001');
    const draftPub = publicNotices.find((n) => n.refNo === 'MC-NT-000000002');
    assert.ok(activePub, 'Active notice must appear on public Notice Board');
    assert.equal(draftPub, undefined, 'Draft notice must NOT appear on public Notice Board');
    assert.equal(activePub?.title, 'Domkal Counter Holiday Notice');
    assert.equal(activePub?.noticeCategory, 'Holiday');
    assert.equal(activePub?.pdfUrl, '/api/public/portal/notices/MC-NT-000000001/pdf');

    // 9. Public PDF streaming serves Active notice PDF with nosniff and blocks Draft PDF (404)
    const activePdfRes = await fetch(`${baseUrl}/api/public/portal/notices/MC-NT-000000001/pdf`);
    assert.equal(activePdfRes.status, 200);
    assert.equal(activePdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(activePdfRes.headers.get('x-content-type-options'), 'nosniff');
    const pdfBuf = Buffer.from(await activePdfRes.arrayBuffer());
    assert.deepEqual(pdfBuf, VALID_PDF_BYTES);

    const draftPdfRes = await fetch(`${baseUrl}/api/public/portal/notices/MC-NT-000000002/pdf`);
    assert.equal(draftPdfRes.status, 404);

    // 10. Publish Draft via PATCH -> now visible publicly
    const publishDraftRes = await apiJson(
      baseUrl,
      'PATCH',
      '/api/erp/notices/MC-NT-000000002',
      { isActive: true },
      adminLogin.cookies
    );
    assert.equal(publishDraftRes.status, 200);
    assert.equal(publishDraftRes.body?.data?.notice?.isActive, true);

    const publicAfterPublish = await apiJson(baseUrl, 'GET', '/api/public/portal/notices');
    assert.ok(
      publicAfterPublish.body?.data?.notices?.some((n: any) => n.refNo === 'MC-NT-000000002'),
      'Newly activated notice should appear on public Notice Board'
    );

    // 11. Delete notice removes record & cleans up PDF from notices/
    const deleteRes = await apiJson(
      baseUrl,
      'DELETE',
      '/api/erp/notices/MC-NT-000000001',
      undefined,
      adminLogin.cookies
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(memBucket.objects.has(storagePath), false);

    // 12. When Storage is disabled, notices/ upload fails closed with 503 STORAGE_NOT_ENABLED
    setStorageTestAdapter(null);
    process.env.ENABLE_FIREBASE_STORAGE = 'false';
    resetFirebaseStorageHealthCache();
    const disabledUpload = await apiJson(
      baseUrl,
      'POST',
      '/api/erp/storage/upload',
      {
        folder: 'notices',
        fileName: 'disabled_test.pdf',
        contentType: 'application/pdf',
        base64: VALID_PDF_B64,
      },
      adminLogin.cookies
    );
    assert.equal(disabledUpload.status, 503);
    assert.equal(disabledUpload.body?.data?.code, 'STORAGE_NOT_ENABLED');
  } finally {
    phase03Store.docSequence.universal.setFirestoreAdapter(null);
    setStorageTestAdapter(null);
    if (prevEnableEnv === undefined) delete process.env.ENABLE_FIREBASE_STORAGE;
    else process.env.ENABLE_FIREBASE_STORAGE = prevEnableEnv;
    if (prevProjEnv === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = prevProjEnv;
    if (prevBucketEnv === undefined) delete process.env.FIREBASE_STORAGE_BUCKET;
    else process.env.FIREBASE_STORAGE_BUCKET = prevBucketEnv;
    resetFirebaseStorageHealthCache();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
