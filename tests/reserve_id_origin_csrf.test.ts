import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  buildAllowedOrigins,
  evaluateOriginAllowed,
} from '../shared/originPolicy';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { seedTestFixtures } from '../server/testFixtures';
import { verifyCsrfTokenPair } from '../server/crypto';
import { getCsrfToken, setCsrfToken } from '../frontend/services/authTokenStorage';
import { performFourLayerLogin } from './testAuthHelper';
// @ts-expect-error cloudflare worker is plain ESM JS
import worker from '../cloudflare-worker/worker.js';

function startTestServer() {
  const store = new SecurityStore();
  seedTestFixtures(store);
  const app = createApp(store, {
    enableRateLimit: false,
  });
  const server = http.createServer(app);
  return new Promise<{
    app: ReturnType<typeof createApp>;
    server: http.Server;
    baseUrl: string;
    port: number;
    store: SecurityStore;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        app,
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        port: addr.port,
        store,
      });
    });
  });
}

function rawHttpRequest(params: {
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: params.port,
        method: params.method,
        path: params.path,
        headers: params.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (params.body !== undefined) req.write(params.body);
    req.end();
  });
}

test('APP_URL is included in allowed origins and Origin rejection reasons are cleanly separated', () => {
  const merged = buildAllowedOrigins({
    APP_URL: 'https://custom-portal.muncomputer.org/dashboard?foo=bar',
  });
  assert.ok(merged.has('https://muncomputer.org'));
  assert.ok(merged.has('https://www.muncomputer.org'));
  assert.ok(merged.has('https://app.muncomputer.org'));
  assert.ok(merged.has('https://custom-portal.muncomputer.org'));

  const appUrlAllowed = evaluateOriginAllowed({
    origin: 'https://custom-portal.muncomputer.org',
    host: 'asia-south1-appmuncomputerorg.cloudfunctions.net',
    env: { APP_URL: 'https://custom-portal.muncomputer.org/' },
  });
  assert.equal(appUrlAllowed.allowed, true);

  const mismatch = evaluateOriginAllowed({
    origin: 'https://attacker.example',
    host: 'muncomputer.org',
  });
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.code, 'ORIGIN_NOT_ALLOWED');
  assert.equal(mismatch.rejectionReason, 'ORIGIN_MISMATCH');

  const opaqueNull = evaluateOriginAllowed({
    origin: 'null',
    host: 'muncomputer.org',
  });
  assert.equal(opaqueNull.allowed, false);
  assert.equal(opaqueNull.code, 'ORIGIN_NOT_ALLOWED');
  assert.equal(opaqueNull.rejectionReason, 'ORIGIN_OPAQUE_NULL');

  const malformed = evaluateOriginAllowed({
    origin: 'muncomputer.org',
    host: 'muncomputer.org',
  });
  assert.equal(malformed.allowed, false);
  assert.equal(malformed.code, 'ORIGIN_MALFORMED');
  assert.equal(malformed.rejectionReason, 'ORIGIN_MALFORMED');
});

test('verifyCsrfTokenPair separates missing cookie, missing header, and mismatch without leaking tokens', () => {
  const secretToken = 'csrf-tok+abc/def=123%45';
  assert.deepEqual(verifyCsrfTokenPair(secretToken, secretToken), {
    valid: true,
    hasCsrfCookie: true,
    hasCsrfHeader: true,
  });

  const missingCookie = verifyCsrfTokenPair(undefined, secretToken);
  assert.equal(missingCookie.valid, false);
  if (!missingCookie.valid) {
    assert.equal(missingCookie.rejectionReason, 'CSRF_COOKIE_MISSING');
    assert.equal(missingCookie.message.includes(secretToken), false);
  }

  const missingHeader = verifyCsrfTokenPair(secretToken, undefined);
  assert.equal(missingHeader.valid, false);
  if (!missingHeader.valid) {
    assert.equal(missingHeader.rejectionReason, 'CSRF_HEADER_MISSING');
    assert.equal(missingHeader.message.includes(secretToken), false);
  }

  const mismatch = verifyCsrfTokenPair(secretToken, 'different-value');
  assert.equal(mismatch.valid, false);
  if (!mismatch.valid) {
    assert.equal(mismatch.rejectionReason, 'CSRF_MISMATCH');
    assert.equal(mismatch.message.includes(secretToken), false);
    assert.equal(mismatch.message.includes('different-value'), false);
  }
});

test('POST /api/erp/customers/reserve-id allows same-origin muncomputer.org and separates ORIGIN/CSRF/SESSION rejections', async () => {
  const { app, server, baseUrl, port, store } = await startTestServer();
  const originalWarn = console.warn;
  const capturedWarns: string[] = [];
  console.warn = (...args: unknown[]) => {
    capturedWarns.push(
      args
        .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
        .join(' ')
    );
  };

  try {
    // trust proxy must remain false (IP extraction handled by server/clientIp.ts)
    assert.equal(app.get('trust proxy'), false);

    const admin = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/126.0',
      deviceName: 'Reserve ID Origin Test',
    });
    const sessionToken = admin.cookies.mun_session;
    const csrfToken = admin.cookies.mun_csrf;
    const cookieHeader = `mun_session=${encodeURIComponent(sessionToken)}; mun_csrf=${encodeURIComponent(csrfToken)}`;
    const payload = JSON.stringify({
      fullName: 'Origin Test Citizen',
      mobile: '9123456780',
      village: 'Rampurhat',
    });

    // 1. Exact production-like same-origin headers MUST succeed (never 403 Origin policy)
    const okRes = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/erp/customers/reserve-id',
      headers: {
        Host: 'muncomputer.org',
        Origin: 'https://muncomputer.org',
        'Sec-Fetch-Site': 'same-origin',
        Cookie: cookieHeader,
        'x-csrf-token': csrfToken,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
    });
    assert.equal(okRes.status, 200, `Expected 200, got ${okRes.status}: ${okRes.body}`);
    assert.equal(okRes.headers['access-control-allow-origin'], 'https://muncomputer.org');
    assert.equal(okRes.headers['access-control-allow-credentials'], 'true');

    // 2. Spoofed X-Forwarded-Host + foreign Origin -> 403 ORIGIN_NOT_ALLOWED / ORIGIN_MISMATCH
    const originRes = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/erp/customers/reserve-id',
      headers: {
        Host: 'muncomputer.org',
        Origin: 'https://evil.example',
        'X-Forwarded-Host': 'evil.example',
        Cookie: cookieHeader,
        'x-csrf-token': csrfToken,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
    });
    assert.equal(originRes.status, 403);
    const originBody = JSON.parse(originRes.body) as {
      code?: string;
      rejectionReason?: string;
      error?: { code?: string; reason?: string };
    };
    assert.equal(originBody.code, 'ORIGIN_NOT_ALLOWED');
    assert.equal(originBody.rejectionReason, 'ORIGIN_MISMATCH');
    assert.equal(originBody.error?.reason, 'ORIGIN_MISMATCH');

    // 3. Missing CSRF header -> 403 CSRF_TOKEN_INVALID / CSRF_HEADER_MISSING
    const missingHdrRes = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/erp/customers/reserve-id',
      headers: {
        Host: 'muncomputer.org',
        Origin: 'https://muncomputer.org',
        'Sec-Fetch-Site': 'same-origin',
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
    });
    assert.equal(missingHdrRes.status, 403);
    const missingHdrBody = JSON.parse(missingHdrRes.body) as {
      code?: string;
      rejectionReason?: string;
    };
    assert.equal(missingHdrBody.code, 'CSRF_TOKEN_INVALID');
    assert.equal(missingHdrBody.rejectionReason, 'CSRF_HEADER_MISSING');

    // 4. Mismatched CSRF token -> 403 CSRF_TOKEN_INVALID / CSRF_MISMATCH (no token leaked)
    const wrongCsrf = 'wrong-csrf-sentinel-value';
    const mismatchRes = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/erp/customers/reserve-id',
      headers: {
        Host: 'muncomputer.org',
        Origin: 'https://muncomputer.org',
        'Sec-Fetch-Site': 'same-origin',
        Cookie: cookieHeader,
        'x-csrf-token': wrongCsrf,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
    });
    assert.equal(mismatchRes.status, 403);
    assert.equal(mismatchRes.body.includes(csrfToken), false);
    assert.equal(mismatchRes.body.includes(wrongCsrf), false);
    const mismatchBody = JSON.parse(mismatchRes.body) as {
      code?: string;
      rejectionReason?: string;
    };
    assert.equal(mismatchBody.code, 'CSRF_TOKEN_INVALID');
    assert.equal(mismatchBody.rejectionReason, 'CSRF_MISMATCH');

    // 5. Invalid/missing session -> 401 SESSION_INVALID
    const noSessRes = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/erp/customers/reserve-id',
      headers: {
        Host: 'muncomputer.org',
        Origin: 'https://muncomputer.org',
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
    });
    assert.equal(noSessRes.status, 401);
    const noSessBody = JSON.parse(noSessRes.body) as {
      code?: string;
      rejectionReason?: string;
    };
    assert.equal(noSessBody.code, 'SESSION_INVALID');
    assert.equal(noSessBody.rejectionReason, 'SESSION_INVALID');

    // 6. Public booking route does NOT fail due to stale/mismatched mun_csrf cookie
    const pubPayload = JSON.stringify({ mobile: '9876543210', bookingSessionId: 'pub-csrf-test' });
    const pubRes = await rawHttpRequest({
      port,
      method: 'POST',
      path: '/api/public/appointments/otp/send?public=booking',
      headers: {
        Host: 'muncomputer.org',
        Origin: 'https://muncomputer.org',
        Cookie: 'mun_csrf=stale-cookie-value',
        'x-csrf-token': 'different-stale-header',
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(pubPayload)),
      },
      body: pubPayload,
    });
    const pubBody = JSON.parse(pubRes.body) as { code?: string };
    assert.notEqual(pubBody.code, 'ORIGIN_NOT_ALLOWED');
    assert.notEqual(pubBody.code, 'CSRF_TOKEN_INVALID');

    // 7. Diagnostic warnings must NEVER contain raw session or CSRF tokens
    const allLogs = capturedWarns.join('\n');
    assert.equal(allLogs.includes(sessionToken), false, 'Session token leaked in logs');
    assert.equal(allLogs.includes(csrfToken), false, 'CSRF token leaked in logs');
    assert.equal(allLogs.includes(wrongCsrf), false, 'Submitted CSRF token leaked in logs');
  } finally {
    console.warn = originalWarn;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('frontend getCsrfToken prefers live mun_csrf cookie over stale in-memory token', () => {
  const prevDoc = (globalThis as { document?: { cookie: string } }).document;
  try {
    setCsrfToken('stale-in-memory-csrf');
    (globalThis as { document?: { cookie: string } }).document = {
      cookie: 'other=1; mun_csrf=fresh%2Bcookie%3Dtoken',
    };
    assert.equal(getCsrfToken(), 'fresh+cookie=token');
  } finally {
    setCsrfToken(null);
    if (prevDoc === undefined) {
      delete (globalThis as { document?: { cookie: string } }).document;
    } else {
      (globalThis as { document?: { cookie: string } }).document = prevDoc;
    }
  }
});

test('Cloudflare Worker honors APP_URL and emits rejectionReason for blocked origins', async () => {
  const env = {
    APP_URL: 'https://custom.muncomputer.org/',
    CF_PROXY_SHARED_SECRET: 'test-secret',
    BACKEND_API_ORIGIN: 'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api',
  };

  const allowedPreflight = await worker.fetch(
    new Request('https://www.muncomputer.org/api/erp/customers/reserve-id', {
      method: 'OPTIONS',
      headers: { Origin: 'https://custom.muncomputer.org' },
    }),
    env
  );
  assert.equal(allowedPreflight.status, 204);
  assert.equal(
    allowedPreflight.headers.get('access-control-allow-origin'),
    'https://custom.muncomputer.org'
  );

  const blockedPost = await worker.fetch(
    new Request('https://www.muncomputer.org/api/erp/customers/reserve-id', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: '{}',
    }),
    env
  );
  assert.equal(blockedPost.status, 403);
  const blockedBody = (await blockedPost.json()) as {
    code?: string;
    data?: { rejectionReason?: string };
  };
  assert.equal(blockedBody.code, 'ORIGIN_NOT_ALLOWED');
  assert.equal(blockedBody.data?.rejectionReason, 'ORIGIN_MISMATCH');
});
