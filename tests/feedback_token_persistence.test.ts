import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { registerErpRoutes } from '../server/erpRoutes.js';
import { setFirestoreTestAdapter } from '../server/firebaseAdminDb.js';
import {
  FEEDBACK_REQUEST_TOKENS_COLLECTION,
  hashFeedbackToken,
} from '../server/rewardsControls.js';
import { deterministicRewardDocId } from '../server/rewardsService.js';
import { parseFeedbackTokenFromLocation } from '../frontend/pages/PublicFeedbackTokenPage.js';
import type { ServerUser } from '../server/types.js';

type DocMap = Map<string, Record<string, unknown>>;

/**
 * Minimal transactional Firestore mock that serializes runTransaction calls
 * so concurrent submissions genuinely contend on the same token document.
 */
function createTransactionalMockFirestore() {
  const store: DocMap = new Map();
  let txChain: Promise<unknown> = Promise.resolve();

  const clone = <T,>(v: T): T => (v === undefined ? v : structuredClone(v));
  const docKey = (col: string, id: string) => `${col}/${id}`;

  const makeSnap = (col: string, id: string, dataMap: DocMap) => {
    const k = docKey(col, id);
    const val = dataMap.get(k);
    return {
      exists: val !== undefined,
      id,
      data: () => (val !== undefined ? clone(val) : undefined),
    };
  };

  const applySet = (
    target: DocMap,
    col: string,
    id: string,
    data: Record<string, unknown>,
    opts?: { merge?: boolean }
  ) => {
    const k = docKey(col, id);
    const prev = target.get(k);
    if (opts?.merge && prev) {
      target.set(k, { ...clone(prev), ...clone(data) });
    } else {
      target.set(k, clone(data));
    }
  };

  const makeDocRef = (col: string, id: string) => ({
    _col: col,
    _id: id,
    id,
    path: docKey(col, id),
    get: async () => makeSnap(col, id, store),
    set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
      applySet(store, col, id, data, opts);
    },
    delete: async () => {
      store.delete(docKey(col, id));
    },
  });

  const db = {
    collection: (col: string) => ({
      doc: (id: string) => makeDocRef(col, id),
    }),
    runTransaction: async <T,>(
      fn: (tx: {
        get: (ref: ReturnType<typeof makeDocRef>) => Promise<ReturnType<typeof makeSnap>>;
        set: (
          ref: ReturnType<typeof makeDocRef>,
          data: Record<string, unknown>,
          opts?: { merge?: boolean }
        ) => void;
      }) => Promise<T>
    ): Promise<T> => {
      const run = async (): Promise<T> => {
        const pending: Array<{
          col: string;
          id: string;
          data: Record<string, unknown>;
          opts?: { merge?: boolean };
        }> = [];
        const tx = {
          get: async (ref: ReturnType<typeof makeDocRef>) => makeSnap(ref._col, ref._id, store),
          set: (
            ref: ReturnType<typeof makeDocRef>,
            data: Record<string, unknown>,
            opts?: { merge?: boolean }
          ) => {
            pending.push({ col: ref._col, id: ref._id, data: clone(data), opts });
          },
        };
        const result = await fn(tx);
        for (const op of pending) {
          applySet(store, op.col, op.id, op.data, op.opts);
        }
        return result;
      };
      const next = txChain.then(run, run);
      txChain = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
  };

  return {
    db: db as unknown as Firestore,
    store,
    listCollection: (col: string) => {
      const prefix = `${col}/`;
      const out: Array<{ id: string; data: Record<string, unknown> }> = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix)) {
          out.push({ id: k.slice(prefix.length), data: clone(v) });
        }
      }
      return out;
    },
    getDoc: (col: string, id: string) => {
      const v = store.get(docKey(col, id));
      return v ? clone(v) : null;
    },
    setDocDirect: (col: string, id: string, data: Record<string, unknown>) => {
      store.set(docKey(col, id), clone(data));
    },
  };
}

function createServerInstance() {
  const sec = new SecurityStore();
  const p3 = new Phase03Store(sec);
  const erp = new ErpStore(sec, p3);

  // Disable universal docSequence Firestore dependency inside unit test so
  // feedbackNo allocates deterministically without extra counter docs.
  p3.docSequence.universal.isNewReferenceEnabled = () => false;

  const customer = {
    customerId: 'CUST-FB-DURABLE-1',
    fullName: 'Asha Citizen',
    mobile: '9830011223',
    whatsapp: '9830011223',
    email: 'asha@example.com',
    status: 'Active' as const,
    verificationStatus: 'Verified' as const,
    country: 'India',
    district: 'South 24 Parganas',
    village: 'V',
    consents: [],
    consentHistory: [],
    notesAndFollowUps: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'SYSTEM',
  } as any;

  const completedApp = {
    id: 9910,
    applicationNo: 'APP-FB-DURABLE-1',
    customerId: customer.customerId,
    customerName: customer.fullName,
    serviceId: 'SRV-FB-1',
    serviceSnapshot: {
      serviceId: 'SRV-FB-1',
      name: 'PAN Card Correction',
      category: 'Citizen Services',
      serviceCharge: 250,
      govtFee: 0,
      otherCharges: 0,
    },
    status: 'Completed',
    grossBillAmount: 250,
    subtotalAmount: 250,
    discountAmount: 0,
    netPayableAmount: 250,
    totalPaidAmount: 250,
    dueAmount: 0,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  } as any;

  erp.customers.unshift(customer);
  erp.applications.unshift(completedApp);

  const staffUser = {
    userId: 'U-FB-STAFF-1',
    username: 'fbstaff1',
    fullName: 'Counter Staff',
    role: 'STAFF',
    status: 'ACTIVE',
    mobile: '9830099881',
    customPermissions: {},
  } as unknown as ServerUser;

  const customerUser = {
    userId: 'U-FB-CUST-1',
    username: 'fbcust1',
    fullName: 'Citizen User',
    role: 'CUSTOMER',
    status: 'ACTIVE',
    mobile: '9830011223',
    customPermissions: {},
  } as unknown as ServerUser;

  sec.users.push(staffUser, customerUser);

  const userMap: Record<string, ServerUser> = {
    staff: staffUser,
    customer: customerUser,
  };

  const app = express();
  app.use(express.json());
  const fakeAuth = (req: any, res: any, next: () => void) => {
    const key = String(req.headers['x-test-user'] || '');
    if (!userMap[key]) return res.status(401).json({ success: false });
    req.authUser = userMap[key];
    next();
  };
  registerErpRoutes(app, sec, p3, erp, fakeAuth);

  return new Promise<{
    baseUrl: string;
    erp: ErpStore;
    close: () => Promise<void>;
  }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        erp,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function reqJson(
  baseUrl: string,
  urlPath: string,
  method: string,
  userKey: string | null,
  body?: unknown
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (userKey) headers['x-test-user'] = userKey;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

test('feedbackRequestTokens persists hash-only in Firestore, survives memory clear & restarts, and enforces atomic single-use with zero SMS', async () => {
  const mockDb = createTransactionalMockFirestore();
  setFirestoreTestAdapter(mockDb.db);

  const instA = await createServerInstance();
  const instB = await createServerInstance();

  try {
    // 1. Customer role cannot create a feedback link (403)
    const denied = await reqJson(instA.baseUrl, '/api/erp/feedback/tokens', 'POST', 'customer', {
      customerId: 'CUST-FB-DURABLE-1',
      applicationNo: 'APP-FB-DURABLE-1',
    });
    assert.equal(denied.status, 403);

    // 2. Staff creates feedback link on Instance A
    const created = await reqJson(instA.baseUrl, '/api/erp/feedback/tokens', 'POST', 'staff', {
      customerId: 'CUST-FB-DURABLE-1',
      applicationNo: 'APP-FB-DURABLE-1',
      serviceName: 'PAN Card Correction',
      ttlHours: 72,
    });
    assert.equal(created.status, 201);
    const { tokenId, rawToken, feedbackUrl } = created.json.data;
    assert.ok(typeof rawToken === 'string' && rawToken.length >= 20);
    assert.equal(feedbackUrl, `#feedback-token=${rawToken}`);

    // 3. Firestore doc stores SHA-256 hash ONLY — never rawToken or feedbackUrl
    const storedDocs = mockDb.listCollection(FEEDBACK_REQUEST_TOKENS_COLLECTION);
    assert.equal(storedDocs.length, 1);
    assert.equal(storedDocs[0].id, tokenId);
    assert.equal(storedDocs[0].data.tokenHash, hashFeedbackToken(rawToken));
    assert.equal(storedDocs[0].data.claimed, false);
    const serialized = JSON.stringify(storedDocs[0].data);
    assert.equal(serialized.includes(rawToken), false, 'Raw token must NEVER be persisted in Firestore');
    assert.equal(serialized.includes('feedbackUrl'), false, 'feedbackUrl must NEVER be persisted in Firestore');
    assert.equal(serialized.includes('9830011223'), false, 'Customer mobile must NOT be persisted on token doc');

    // 4. Clear in-memory token cache on Instance A (simulating restart) and verify Instance B also has empty memory
    instA.erp.feedbackRequestTokens = [];
    instB.erp.feedbackRequestTokens = [];
    assert.equal(instA.erp.feedbackRequestTokens.length, 0);
    assert.equal(instB.erp.feedbackRequestTokens.length, 0);

    // 5. GET validation succeeds on fresh Instance B with zero PII
    const getOk = await reqJson(
      instB.baseUrl,
      `/api/public/feedback-token/${encodeURIComponent(rawToken)}`,
      'GET',
      null
    );
    assert.equal(getOk.status, 200);
    assert.equal(getOk.json.data.valid, true);
    assert.equal(getOk.json.data.serviceName, 'PAN Card Correction');
    assert.equal(getOk.json.data.invoiceRef, 'APP-FB-DURABLE-1');
    const getStr = JSON.stringify(getOk.json.data);
    assert.equal(getStr.includes('9830011223'), false);
    assert.equal(getStr.includes('Asha'), false);
    assert.equal(getStr.includes('tokenHash'), false);

    // Clear memory again before concurrent submit race across both instances
    instA.erp.feedbackRequestTokens = [];
    instB.erp.feedbackRequestTokens = [];

    // 6. Concurrent submit race: 3 simultaneous POSTs across Instance A and Instance B
    const payload = {
      rating: 9,
      comments: 'Fast service at the counter!',
      testimonialConsent: false,
      ratingBreakdown: { speed: 5, staff: 5, price: 4, quality: 5, accuracy: 5 },
    };
    const [r1, r2, r3] = await Promise.all([
      reqJson(instA.baseUrl, `/api/public/feedback-token/${encodeURIComponent(rawToken)}`, 'POST', null, payload),
      reqJson(instB.baseUrl, `/api/public/feedback-token/${encodeURIComponent(rawToken)}`, 'POST', null, payload),
      reqJson(instB.baseUrl, `/api/public/feedback-token/${encodeURIComponent(rawToken)}`, 'POST', null, payload),
    ]);
    const results = [r1, r2, r3];
    const errCode = (r: { json: any }) => r.json?.error?.code ?? r.json?.data?.code;
    const winners = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 410 && errCode(r) === 'TOKEN_ALREADY_USED');
    assert.equal(winners.length, 1, `Expected exactly 1 winner, got ${JSON.stringify(results.map((r) => ({ s: r.status, c: errCode(r) })))}`);
    assert.equal(rejected.length, 2, 'Expected both losing concurrent requests to return 410 TOKEN_ALREADY_USED');

    // Verify zero PII in winner response
    const winStr = JSON.stringify(winners[0].json.data);
    assert.equal(winStr.includes('9830011223'), false);
    assert.equal(winStr.includes('Asha'), false);

    // 7. Token doc in Firestore is durably claimed & exactly 1 feedback doc persisted
    const afterToken = mockDb.getDoc(FEEDBACK_REQUEST_TOKENS_COLLECTION, tokenId);
    assert.ok(afterToken);
    assert.equal(afterToken.claimed, true);
    assert.equal(afterToken.claimedFeedbackNo, winners[0].json.data.feedbackNo);
    const fbDocs = mockDb.listCollection('feedbacks');
    assert.equal(fbDocs.length, 1, 'Expected exactly 1 persisted feedback record');

    // 8. Clear memory again & re-try both GET and POST -> still 410 TOKEN_ALREADY_USED
    instA.erp.feedbackRequestTokens = [];
    instB.erp.feedbackRequestTokens = [];
    const retryGet = await reqJson(
      instA.baseUrl,
      `/api/public/feedback-token/${encodeURIComponent(rawToken)}`,
      'GET',
      null
    );
    assert.equal(retryGet.status, 410);
    assert.equal(errCode(retryGet), 'TOKEN_ALREADY_USED');

    const retryPost = await reqJson(
      instB.baseUrl,
      `/api/public/feedback-token/${encodeURIComponent(rawToken)}`,
      'POST',
      null,
      payload
    );
    assert.equal(retryPost.status, 410);
    assert.equal(errCode(retryPost), 'TOKEN_ALREADY_USED');

    // 9. Expired token stored in Firestore returns 410 TOKEN_EXPIRED on GET & POST
    const expiredRaw = 'expired_token_value_1234567890_abcdef';
    const expiredHash = hashFeedbackToken(expiredRaw);
    const expiredTokenId = deterministicRewardDocId('FBT', expiredHash);
    mockDb.setDocDirect(FEEDBACK_REQUEST_TOKENS_COLLECTION, expiredTokenId, {
      tokenId: expiredTokenId,
      tokenHash: expiredHash,
      invoiceRef: 'APP-FB-DURABLE-1',
      applicationNo: 'APP-FB-DURABLE-1',
      customerId: 'CUST-FB-DURABLE-1',
      serviceName: 'PAN Card Correction',
      createdBy: 'U-FB-STAFF-1',
      createdAt: '2026-12-01T00:00:00.000Z',
      expiresAt: '2026-12-02T00:00:00.000Z',
      claimed: false,
      claimedAt: null,
      claimedFeedbackNo: null,
      _rev: 1,
    });
    const expGet = await reqJson(
      instB.baseUrl,
      `/api/public/feedback-token/${encodeURIComponent(expiredRaw)}`,
      'GET',
      null
    );
    assert.equal(expGet.status, 410);
    assert.equal(errCode(expGet), 'TOKEN_EXPIRED');

    const expPost = await reqJson(
      instB.baseUrl,
      `/api/public/feedback-token/${encodeURIComponent(expiredRaw)}`,
      'POST',
      null,
      payload
    );
    assert.equal(expPost.status, 410);
    assert.equal(errCode(expPost), 'TOKEN_EXPIRED');

    // 10. Invalid token returns 404 TOKEN_NOT_FOUND
    const invalidGet = await reqJson(
      instB.baseUrl,
      '/api/public/feedback-token/nonexistent_token_1234567890',
      'GET',
      null
    );
    assert.equal(invalidGet.status, 404);
    assert.equal(errCode(invalidGet), 'TOKEN_NOT_FOUND');

    // 11. Zero SMS queued on either instance
    assert.equal((instA.erp.smsOutbox || []).length, 0);
    assert.equal((instB.erp.smsOutbox || []).length, 0);
  } finally {
    await instA.close();
    await instB.close();
    setFirestoreTestAdapter(null);
  }
});

test('PublicFeedbackTokenPage is reachable from the real app entry (index.html -> src/main.tsx -> src/App.tsx)', () => {
  const indexHtml = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  const mainTsx = fs.readFileSync(path.join(process.cwd(), 'src/main.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');

  assert.match(indexHtml, /\/src\/main\.tsx/);
  assert.match(mainTsx, /from '\.\/App\.tsx'/);
  assert.match(appTsx, /PublicFeedbackTokenPage/);
  assert.match(appTsx, /parseFeedbackTokenFromLocation/);

  assert.equal(
    parseFeedbackTokenFromLocation({ hash: '#feedback-token=abc123tokenvalue', search: '', pathname: '/' }),
    'abc123tokenvalue'
  );
  assert.equal(
    parseFeedbackTokenFromLocation({ hash: '', search: '?feedback-token=qtoken123456', pathname: '/' }),
    'qtoken123456'
  );
  assert.equal(
    parseFeedbackTokenFromLocation({ hash: '', search: '?feedbackToken=qcamel123456', pathname: '/' }),
    'qcamel123456'
  );
  assert.equal(
    parseFeedbackTokenFromLocation({ hash: '', search: '', pathname: '/feedback-token/pathtoken1234' }),
    'pathtoken1234'
  );
  assert.equal(
    parseFeedbackTokenFromLocation({ hash: '', search: '', pathname: '/track' }),
    null
  );
});
