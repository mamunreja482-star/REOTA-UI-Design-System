import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import type { Firestore } from 'firebase-admin/firestore';
import { createApp } from '../server/app.js';
import { encryptSensitiveField, sha256 } from '../server/crypto.js';
import {
  resetFirebaseAdminInitStateForTests,
  setFirestoreTestAdapter,
  syncSessionRecordToFirebase,
  syncUserRecordToFirebase,
  verifyActiveSessionInFirebase,
} from '../server/firebaseAdminDb.js';
import { SecurityStore } from '../server/securityStore.js';
import type { ServerSession } from '../server/types.js';

function createSealedToken(payload: Record<string, unknown>): string {
  const enc = Buffer.from(encryptSensitiveField(JSON.stringify(payload))).toString('base64url');
  return `sess1.${enc}`;
}

function createFakeFirestore() {
  const cols = new Map<string, Map<string, Record<string, unknown>>>();
  const ensureCol = (name: string) => {
    let m = cols.get(name);
    if (!m) {
      m = new Map();
      cols.set(name, m);
    }
    return m;
  };
  const db = {
    collection: (name: string) => {
      const col = ensureCol(name);
      return {
        doc: (id: string) => ({
          id,
          get: async () => {
            const data = col.get(id);
            return {
              exists: Boolean(data),
              id,
              data: () => (data ? structuredClone(data) : undefined),
            };
          },
          set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
            const existing = col.get(id);
            col.set(
              id,
              opts?.merge && existing
                ? { ...structuredClone(existing), ...structuredClone(data) }
                : structuredClone(data)
            );
          },
        }),
      };
    },
  };
  return { cols, db: db as unknown as Firestore };
}

test('admin active session with missing sealedSv is NOT falsely signed out', async () => {
  const store = new SecurityStore();
  const app = createApp(store);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const admin = store.findUserByUserId('MC2627110001')!;
    admin.activeSessionId = 'SES-ADMIN-ACTIVE';
    admin.sessionVersion = 3;

    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256(rawToken);
    const now = Date.now();
    store.sessions.set(tokenHash, {
      id: 'SES-ADMIN-ACTIVE',
      tokenHash,
      userId: admin.userId,
      role: 'ADMIN',
      ipAddress: '127.0.0.1',
      deviceInfo: 'test',
      lastActiveAt: new Date(now).toISOString(),
      rememberMe: true,
      status: 'ACTIVE',
      createdAt: new Date(now).toISOString(),
      expiresAt: now + 60 * 60_000,
      maxAllowedExpiresAt: now + 60 * 60_000,
    });

    const res = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${rawToken}` },
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as { success: boolean; data?: { user?: { userId: string } } };
    assert.equal(json.success, true);
    assert.equal(json.data?.user?.userId, 'MC2627110001');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('newer sealed admin session promotes stale instance instead of falsely revoking; older session is rejected', async () => {
  const store = new SecurityStore();
  const app = createApp(store);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const admin = store.findUserByUserId('MC2627110001')!;
    const now = Date.now();

    // Warm instance holds older active session (sv=1)
    admin.activeSessionId = 'SES-OLD-1';
    admin.sessionVersion = 1;
    const oldToken = createSealedToken({
      r: 'old',
      sid: 'SES-OLD-1',
      sv: 1,
      u: admin.userId,
      role: 'ADMIN',
      rm: true,
      ca: new Date(now - 10_000).toISOString(),
      ea: now + 60 * 60_000,
      mea: now + 60 * 60_000,
      pca: admin.passwordChangedAt,
    });
    store.sessions.set(sha256(oldToken), {
      id: 'SES-OLD-1',
      tokenHash: sha256(oldToken),
      userId: admin.userId,
      role: 'ADMIN',
      ipAddress: '127.0.0.1',
      deviceInfo: 'old',
      rememberMe: true,
      status: 'ACTIVE',
      createdAt: new Date(now - 10_000).toISOString(),
      expiresAt: now + 60 * 60_000,
      maxAllowedExpiresAt: now + 60 * 60_000,
    });

    // Newer session created on another instance (sv=2) arrives at this warm instance
    const newToken = createSealedToken({
      r: 'new',
      sid: 'SES-NEW-2',
      sv: 2,
      u: admin.userId,
      role: 'ADMIN',
      rm: true,
      ca: new Date(now).toISOString(),
      ea: now + 60 * 60_000,
      mea: now + 60 * 60_000,
      pca: admin.passwordChangedAt,
    });

    const newRes = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${newToken}` },
    });
    assert.equal(newRes.status, 200, 'Newer session sv=2 must NOT be falsely rejected as logged in elsewhere');
    assert.equal(admin.activeSessionId, 'SES-NEW-2');
    assert.equal(admin.sessionVersion, 2);

    // Subsequent call with the older displaced session (sv=1) MUST be rejected with LOGGED_IN_ELSEWHERE
    const oldRes = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${oldToken}` },
    });
    assert.equal(oldRes.status, 401);
    const oldBody = (await oldRes.json()) as { message?: string };
    assert.match(oldBody.message || '', /logged in elsewhere/i);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('Firestore sync preserves activeSessionId/sessionVersion safely across non-session writes and verifies revokedReason', async () => {
  const { cols, db } = createFakeFirestore();
  setFirestoreTestAdapter(db);

  try {
    const store = new SecurityStore();
    const admin = store.findUserByUserId('MC2627110001')!;
    admin.activeSessionId = 'SES-FS-2';
    admin.sessionVersion = 5;
    await syncUserRecordToFirebase(admin, { syncSessionState: true });

    // Simulate a stale non-session update (e.g. failed login / profile edit)
    const staleClone = structuredClone(admin);
    staleClone.activeSessionId = 'SES-STALE-1';
    staleClone.sessionVersion = 1;
    await syncUserRecordToFirebase(staleClone);

    const savedUser = cols.get('auth_users')?.get('MC2627110001');
    assert.equal(savedUser?.activeSessionId, 'SES-FS-2');
    assert.equal(savedUser?.sessionVersion, 5);

    const now = Date.now();
    const activeSess: ServerSession = {
      id: 'SES-FS-2',
      tokenHash: sha256('tok-fs-2'),
      userId: admin.userId,
      role: 'ADMIN',
      ipAddress: '127.0.0.1',
      deviceInfo: 'test',
      rememberMe: true,
      status: 'ACTIVE',
      createdAt: new Date(now).toISOString(),
      expiresAt: now + 60 * 60_000,
      maxAllowedExpiresAt: now + 60 * 60_000,
    };
    await syncSessionRecordToFirebase(activeSess);

    // Equal or missing version on ACTIVE session remains valid
    const checkMissingSv = await verifyActiveSessionInFirebase(activeSess.tokenHash, admin.userId);
    assert.equal(checkMissingSv.checked, true);
    assert.equal(checkMissingSv.valid, true);
    assert.equal(checkMissingSv.remoteActiveSessionId, 'SES-FS-2');
    assert.equal(checkMissingSv.remoteSessionVersion, 5);

    const checkSameSv = await verifyActiveSessionInFirebase(activeSess.tokenHash, admin.userId, undefined, {
      sessionId: activeSess.id,
      sessionVersion: 5,
    });
    assert.equal(checkSameSv.valid, true);

    // Strictly older version is rejected with LOGGED_IN_ELSEWHERE
    const checkOldSv = await verifyActiveSessionInFirebase(activeSess.tokenHash, admin.userId, undefined, {
      sessionId: 'SES-OLD',
      sessionVersion: 4,
    });
    assert.equal(checkOldSv.valid, false);
    assert.match(checkOldSv.reason || '', /logged in elsewhere/i);

    // Explicitly revoked session preserves LOGGED_IN_ELSEWHERE reason
    const revokedSess: ServerSession = {
      ...activeSess,
      id: 'SES-FS-1',
      tokenHash: sha256('tok-fs-1'),
      status: 'REVOKED',
      revokedReason: 'LOGGED_IN_ELSEWHERE',
    };
    await syncSessionRecordToFirebase(revokedSess);
    const checkRevoked = await verifyActiveSessionInFirebase(revokedSess.tokenHash, admin.userId);
    assert.equal(checkRevoked.valid, false);
    assert.match(checkRevoked.reason || '', /logged in elsewhere/i);
  } finally {
    setFirestoreTestAdapter(null);
    resetFirebaseAdminInitStateForTests();
  }
});

test('frontend guards prevent displaced tab from broadcasting LOGOUT and prevent stale requests from expiring new sessions', () => {
  const appSrc = fs.readFileSync(path.join(process.cwd(), 'frontend', 'App.tsx'), 'utf8');
  assert.match(appSrc, /if \(!loggedInElsewhere\) \{\s*authChannelRef\.current\?\.postMessage\(\{ type: 'LOGOUT' \}\);/);
  assert.match(appSrc, /if \(!currentUserRef\.current\) return;/);

  const secApiSrc = fs.readFileSync(path.join(process.cwd(), 'frontend', 'services', 'securityApi.ts'), 'utf8');
  assert.match(secApiSrc, /const requestAuthToken = getAuthToken\(\);/);
  assert.match(secApiSrc, /isStaleRequestToken/);
});
