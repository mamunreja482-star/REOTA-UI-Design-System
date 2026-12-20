import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Auth } from 'firebase/auth';
import { createApp } from '../server/app.js';
import { MAX_REMEMBER_ME_MS, SecurityStore } from '../server/securityStore.js';
import { clearClientAuthSessionStorage } from '../frontend/services/clientAuth.js';
import { signOutFirebase } from '../frontend/services/firebase.js';

const ROOT = process.cwd();

function createMockStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  } as Storage;
}

function withMockWindow<T>(local: Storage, session: Storage, fn: () => T): T {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: local,
    sessionStorage: session,
  };
  try {
    return fn();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
}

test('F1-1a: clearClientAuthSessionStorage removes cached profile & auth keys in same tab while keeping UI prefs and public booking drafts', () => {
  const local = createMockStorage({
    mun_cached_user_profile: JSON.stringify({ userId: 'MC2627110001', role: 'ADMIN' }),
    mun_wbsedcl_config_cache_v1: JSON.stringify({ slabs: [] }),
    mun_ui_prefs_v1: JSON.stringify({ theme: 'dark', language: 'bn' }),
    mun_theme: 'dark',
    mun_screen_brightness: '90',
    mc_page_size: '25',
    mun_sidebar_expanded_parent: 'operations',
    mun_auth_sync_event: JSON.stringify({ type: 'LOGOUT', ts: 1 }),
  });
  const session = createMockStorage({
    mun_step1_otp_challenge_v1: 'c1',
    mun_step2_totp_challenge_v1: 'c2',
    mun_client_verified_session_v1: 's1',
    mun_pub_apt_session_id: 'pub_test123456',
    'mun_pub_apt_draft:pub_test123456': JSON.stringify({ mobile: '9876543210', selectedServiceIds: [] }),
    'mun_pub_apt_otp_proof:pub_test123456': JSON.stringify({ verifiedPhone: '9876543210' }),
  });

  withMockWindow(local, session, () => {
    clearClientAuthSessionStorage();
  });

  // Auth/profile caches cleared in same tab
  assert.equal(local.getItem('mun_cached_user_profile'), null);
  assert.equal(local.getItem('mun_wbsedcl_config_cache_v1'), null);
  assert.equal(session.getItem('mun_step1_otp_challenge_v1'), null);
  assert.equal(session.getItem('mun_step2_totp_challenge_v1'), null);
  assert.equal(session.getItem('mun_client_verified_session_v1'), null);

  // Pure UI prefs preserved
  assert.equal(local.getItem('mun_ui_prefs_v1'), JSON.stringify({ theme: 'dark', language: 'bn' }));
  assert.equal(local.getItem('mun_theme'), 'dark');
  assert.equal(local.getItem('mun_screen_brightness'), '90');
  assert.equal(local.getItem('mc_page_size'), '25');
  assert.equal(local.getItem('mun_sidebar_expanded_parent'), 'operations');
  assert.ok(local.getItem('mun_auth_sync_event'));

  // Public booking keys untouched and contain no staff data
  assert.equal(session.getItem('mun_pub_apt_session_id'), 'pub_test123456');
  const draft = session.getItem('mun_pub_apt_draft:pub_test123456') || '';
  assert.ok(draft.includes('9876543210'));
  assert.equal(draft.includes('MC2627110001'), false);
  assert.equal(draft.includes('ADMIN'), false);
});

test('F1-1b/c: App.tsx never renders admin shell from cached profile and redirects revoked/missing session to /login', () => {
  const appTsx = fs.readFileSync(path.join(ROOT, 'frontend/App.tsx'), 'utf8');

  // initialBootstrap must not read mun_cached_user_profile or start readyForData=true
  const bootStart = appTsx.indexOf('const [initialBootstrap] = useState(() => {');
  const bootEnd = appTsx.indexOf('const [authChecking, setAuthChecking]', bootStart);
  assert.ok(bootStart > 0 && bootEnd > bootStart);
  const bootBlock = appTsx.slice(bootStart, bootEnd);
  assert.equal(
    bootBlock.includes("localStorage.getItem('mun_cached_user_profile')"),
    false,
    'initialBootstrap must not hydrate currentUser from localStorage mun_cached_user_profile'
  );
  assert.ok(bootBlock.includes('initialUser: null'), 'initialBootstrap must start with initialUser: null');
  assert.ok(bootBlock.includes('readyForData: false'), 'initialBootstrap must start with readyForData: false');
  assert.ok(bootBlock.includes('authChecking: true'), 'initialBootstrap must start with authChecking: true');

  // Neutral loading screen must guard whenever authChecking or unconfirmed session
  assert.match(
    appTsx,
    /if\s*\(\s*authChecking\s*\|\|\s*\(currentUser\s*&&\s*!authReadyForData/,
    'Render gate must block authenticated shell until server confirms session'
  );

  // Revoked/missing session and logout must redirect to /login (for non-public routes)
  assert.ok(
    appTsx.includes("window.history.replaceState({}, '', '/login')"),
    'Revoked/missing session and logout must redirect path to /login'
  );

  // performLogout must invoke clearClientAuthSessionStorage() (same-tab mun_cached_user_profile wipe)
  const logoutStart = appTsx.indexOf('const performLogout = useCallback(');
  const logoutEnd = appTsx.indexOf('const [sessionExpiryWatcher', logoutStart);
  const logoutSlice = appTsx.slice(logoutStart, logoutEnd > logoutStart ? logoutEnd : logoutStart + 1400);
  assert.ok(logoutSlice.includes('clearClientAuthSessionStorage()'));
  assert.ok(logoutSlice.includes('redirectToLoginPath()'));
});

test('F1-2: signOutFirebase initializes auth if null, calls signOut, and swallows errors so logout finishes locally', async () => {
  const fakeAuth = { currentUser: { uid: 'u-1' } } as unknown as Auth;
  let initCalled = 0;
  let signOutCalledWith: Auth | null = null;

  // Case 1: authInstance is null -> initAuthInstance is called -> signOut executes
  await signOutFirebase({
    getAuthInstance: () => null,
    initAuthInstance: () => {
      initCalled += 1;
      return fakeAuth;
    },
    signOutFn: async (a) => {
      signOutCalledWith = a;
    },
  });
  assert.equal(initCalled, 1, 'signOutFirebase must initialize auth when authInstance is null');
  assert.equal(signOutCalledWith, fakeAuth, 'signOut must be called with the initialized auth instance');

  // Case 2: Firebase signOut rejects -> error is swallowed and logout continues locally
  let threw = false;
  try {
    await signOutFirebase({
      getAuthInstance: () => fakeAuth,
      signOutFn: async () => {
        throw new Error('simulated firebase outage');
      },
    });
  } catch {
    threw = true;
  }
  assert.equal(threw, false, 'signOutFirebase must not throw if Firebase signOut fails');
});

test('F1-3 & replay: logout clears BOTH Secure/SameSite=None/Partitioned and Lax cookie variants; old cookie and Bearer token return 401', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevEphemeral = process.env.ALLOW_EPHEMERAL_DEV_AUTH;
  process.env.NODE_ENV = 'test';
  process.env.ALLOW_EPHEMERAL_DEV_AUTH = 'true';

  const store = new SecurityStore();
  const app = createApp(store);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const admin = Array.from(store.users.values()).find((u) => u.status === 'ACTIVE' && u.role === 'ADMIN')!;
    const rawToken = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const nowMs = Date.now();
    store.sessions.set(tokenHash, {
      id: 'SES-F1-TEST',
      userId: admin.userId,
      tokenHash,
      csrfToken,
      deviceId: 'DEV-F1-1',
      deviceInfo: 'f1-test',
      ipAddress: '127.0.0.1',
      createdAt: nowMs,
      lastActiveAt: nowMs,
      expiresAt: nowMs + MAX_REMEMBER_ME_MS,
      maxAllowedExpiresAt: nowMs + MAX_REMEMBER_ME_MS,
      rememberMe: true,
      status: 'ACTIVE',
      roleAtIssue: admin.role,
      permissionsVersion: admin.permissionsVersion ?? 1,
      sessionVersion: (admin as { sessionVersion?: number }).sessionVersion ?? 1,
      mfaVerified: true,
    } as never);

    const cookieHeader = `mun_session=${encodeURIComponent(rawToken)}; mun_csrf=${encodeURIComponent(csrfToken)}; mun_device_id=DEV-F1-1`;

    // Logout must succeed and emit BOTH cookie flag variants for mun_session and mun_csrf
    const logoutRes = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'x-csrf-token': csrfToken,
        'Content-Type': 'application/json',
      },
    });
    assert.equal(logoutRes.status, 200);
    const setCookies = logoutRes.headers.getSetCookie?.() ?? [];

    assert.ok(
      setCookies.some((c) => c === 'mun_session=; HttpOnly; SameSite=None; Secure; Partitioned; Path=/; Max-Age=0'),
      `Missing Secure/None/Partitioned clear for mun_session: ${JSON.stringify(setCookies)}`
    );
    assert.ok(
      setCookies.some((c) => c === 'mun_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'),
      `Missing Lax clear for mun_session: ${JSON.stringify(setCookies)}`
    );
    assert.ok(
      setCookies.some((c) => c === 'mun_csrf=; SameSite=None; Secure; Partitioned; Path=/; Max-Age=0'),
      `Missing Secure/None/Partitioned clear for mun_csrf: ${JSON.stringify(setCookies)}`
    );
    assert.ok(
      setCookies.some((c) => c === 'mun_csrf=; SameSite=Lax; Path=/; Max-Age=0'),
      `Missing Lax clear for mun_csrf: ${JSON.stringify(setCookies)}`
    );
    assert.equal(
      setCookies.some((c) => c.startsWith('mun_device_id=')),
      false,
      'mun_device_id must remain untouched on logout'
    );

    // Replay old cookie -> 401
    const replayCookieCustomers = await fetch(`${base}/api/erp/customers`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(replayCookieCustomers.status, 401);

    const replayCookieUsers = await fetch(`${base}/api/users`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(replayCookieUsers.status, 401);

    // Replay old Bearer token -> 401
    const replayBearer = await fetch(`${base}/api/erp/customers`, {
      headers: { Authorization: `Bearer ${rawToken}` },
    });
    assert.equal(replayBearer.status, 401);

    // session-status with old cookie -> unauthenticated AND clears both cookie variants
    const statusAfter = await fetch(`${base}/api/auth/session-status`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(statusAfter.status, 200);
    const statusJson = (await statusAfter.json()) as { data?: { authenticated?: boolean } };
    assert.equal(statusJson.data?.authenticated, false);
    const statusSetCookies = statusAfter.headers.getSetCookie?.() ?? [];
    assert.ok(
      statusSetCookies.some((c) => c === 'mun_session=; HttpOnly; SameSite=None; Secure; Partitioned; Path=/; Max-Age=0') &&
        statusSetCookies.some((c) => c === 'mun_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
    );
  } finally {
    server.close();
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevEphemeral === undefined) delete process.env.ALLOW_EPHEMERAL_DEV_AUTH;
    else process.env.ALLOW_EPHEMERAL_DEV_AUTH = prevEphemeral;
  }
});
