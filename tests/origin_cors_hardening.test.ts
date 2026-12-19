import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  DEFAULT_ALLOWED_ORIGINS,
  buildAllowedOrigins,
  buildCorsHeaders,
  evaluateOriginAllowed,
  isTrustedOriginUrl,
  normalizeOrigin,
  normalizeOriginHeader,
} from '../shared/originPolicy';
import { extractApiErrorDetails } from '../frontend/services/httpHeaders';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { seedTestFixtures } from '../server/testFixtures';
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
  return new Promise<{ server: http.Server; baseUrl: string; store: SecurityStore }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, store });
    });
  });
}

test('shared/originPolicy normalizes canonical origins, env allowlist, and rejects untrusted/malformed inputs', () => {
  assert.deepEqual(Array.from(DEFAULT_ALLOWED_ORIGINS), [
    'https://muncomputer.org',
    'https://www.muncomputer.org',
    'https://app.muncomputer.org',
  ]);

  assert.equal(normalizeOrigin('HTTPS://WWW.MUNCOMPUTER.ORG/'), 'https://www.muncomputer.org');
  assert.equal(
    normalizeOrigin('https://muncomputer.org/?public=booking'),
    'https://muncomputer.org'
  );
  assert.equal(
    normalizeOrigin('https://app.muncomputer.org/api/erp/customers'),
    'https://app.muncomputer.org'
  );
  assert.equal(normalizeOrigin('null'), null);
  assert.equal(normalizeOrigin('javascript:alert(1)'), null);
  assert.equal(normalizeOriginHeader('muncomputer.org'), null);
  assert.equal(normalizeOriginHeader('https://MUNCOMPUTER.ORG/'), 'https://muncomputer.org');

  const merged = buildAllowedOrigins({
    ALLOWED_ORIGINS: ' https://staging.muncomputer.org/ , https://extra.example:8443/path ',
    CORS_ALLOWED_ORIGINS: 'https://portal.muncomputer.org/',
    FRONTEND_URL: 'https://muncomputer.org/?public=booking',
    STAGING_URL: 'https://qa.muncomputer.org',
    VERCEL_URL: 'preview-mun.vercel.app',
  });
  assert.ok(merged.has('https://muncomputer.org'));
  assert.ok(merged.has('https://www.muncomputer.org'));
  assert.ok(merged.has('https://app.muncomputer.org'));
  assert.ok(merged.has('https://staging.muncomputer.org'));
  assert.ok(merged.has('https://extra.example:8443'));
  assert.ok(merged.has('https://portal.muncomputer.org'));
  assert.ok(merged.has('https://qa.muncomputer.org'));
  assert.ok(merged.has('https://preview-mun.vercel.app'));

  // isTrustedOriginUrl covers all 3 canonical production origins + Vercel + localhost
  assert.equal(isTrustedOriginUrl('https://muncomputer.org/api/appointments?public=booking'), true);
  assert.equal(isTrustedOriginUrl('https://www.muncomputer.org/api/erp/customers'), true);
  assert.equal(isTrustedOriginUrl('https://app.muncomputer.org/api/auth/me'), true);
  assert.equal(isTrustedOriginUrl('https://mun-preview.vercel.app/api/health'), true);
  assert.equal(isTrustedOriginUrl('http://localhost:3000/api/health'), true);
  assert.equal(isTrustedOriginUrl('https://evil.example/api/health'), false);
  assert.equal(isTrustedOriginUrl('https://muncomputer.org.evil.example/api/health'), false);

  // evaluateOriginAllowed strictly blocks third-party & lookalike & opaque null origins
  assert.equal(
    evaluateOriginAllowed({
      origin: 'https://www.muncomputer.org/',
      host: 'asia-south1-appmuncomputerorg.cloudfunctions.net',
    }).allowed,
    true
  );
  assert.equal(
    evaluateOriginAllowed({
      origin: 'https://muncomputer.org.evil.example',
      host: 'asia-south1-appmuncomputerorg.cloudfunctions.net',
    }).code,
    'ORIGIN_NOT_ALLOWED'
  );
  assert.equal(
    evaluateOriginAllowed({
      origin: 'null',
      host: 'asia-south1-appmuncomputerorg.cloudfunctions.net',
    }).code,
    'ORIGIN_NOT_ALLOWED'
  );
  assert.equal(
    evaluateOriginAllowed({
      origin: 'not-a-valid-origin',
      host: 'asia-south1-appmuncomputerorg.cloudfunctions.net',
    }).code,
    'ORIGIN_MALFORMED'
  );

  // CORS header builder never emits wildcard '*' with credentials
  const corsOk = buildCorsHeaders({
    allowed: true,
    normalizedOrigin: 'https://www.muncomputer.org',
    isPreflight: true,
  });
  assert.equal(corsOk['Access-Control-Allow-Origin'], 'https://www.muncomputer.org');
  assert.equal(corsOk['Access-Control-Allow-Credentials'], 'true');
  assert.equal(corsOk.Vary, 'Origin');
  assert.match(corsOk['Access-Control-Allow-Methods'], /POST/);
  assert.match(corsOk['Access-Control-Allow-Headers'], /X-CSRF-Token/);
  assert.match(corsOk['Access-Control-Allow-Headers'], /Authorization/);

  const corsBlocked = buildCorsHeaders({
    allowed: false,
    normalizedOrigin: 'https://evil.example',
    isPreflight: true,
  });
  assert.equal(corsBlocked['Access-Control-Allow-Origin'], undefined);
  assert.equal(corsBlocked['Access-Control-Allow-Credentials'], undefined);
  assert.equal(corsBlocked.Vary, 'Origin');
});

test('Express CORS preflight, canonical production origins, ?public=booking, Bearer vs cookie+CSRF, and untrusted origin rejection', async () => {
  const { server, baseUrl, store } = await startTestServer();
  try {
    // 1. OPTIONS preflight for all 3 canonical origins (including case/trailing-slash variants & ?public=booking)
    const allowedOrigins = [
      { sent: 'https://muncomputer.org', expected: 'https://muncomputer.org' },
      { sent: 'HTTPS://WWW.MUNCOMPUTER.ORG/', expected: 'https://www.muncomputer.org' },
      { sent: 'https://app.muncomputer.org/', expected: 'https://app.muncomputer.org' },
    ];
    for (const { sent, expected } of allowedOrigins) {
      const res = await fetch(`${baseUrl}/api/public/appointments/book?public=booking`, {
        method: 'OPTIONS',
        headers: {
          Origin: sent,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, Authorization, X-CSRF-Token, Idempotency-Key',
        },
      });
      assert.equal(res.status, 204, `Preflight should return 204 for ${sent}`);
      assert.equal(res.headers.get('access-control-allow-origin'), expected);
      assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
      assert.match(res.headers.get('access-control-allow-methods') || '', /POST/);
      assert.match(res.headers.get('access-control-allow-headers') || '', /Idempotency-Key/);
      assert.match(res.headers.get('vary') || '', /Origin/i);
    }

    // 2. OPTIONS preflight for untrusted third-party & opaque null origins -> 403 ORIGIN_NOT_ALLOWED, no ACAO reflection
    for (const evilOrigin of [
      'https://evil.example',
      'https://muncomputer.org.evil.example',
      'null',
    ]) {
      const res = await fetch(`${baseUrl}/api/erp/customers`, {
        method: 'OPTIONS',
        headers: {
          Origin: evilOrigin,
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(res.status, 403, `Evil preflight must be blocked for ${evilOrigin}`);
      assert.equal(res.headers.get('access-control-allow-origin'), null);
      assert.match(res.headers.get('vary') || '', /Origin/i);
      const body = (await res.json()) as { code?: string; error?: { code?: string } };
      assert.equal(body.code || body.error?.code, 'ORIGIN_NOT_ALLOWED');
    }

    // 3. State-mutating POST/PUT/PATCH/DELETE from untrusted origin blocked even on public routes
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await fetch(`${baseUrl}/api/public/appointments/book?public=booking`, {
        method,
        headers: {
          Origin: 'https://evil-thirdparty.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 403, `${method} from untrusted origin must be 403`);
      assert.equal(res.headers.get('access-control-allow-origin'), null);
      const body = (await res.json()) as { code?: string; error?: { code?: string } };
      assert.equal(body.code || body.error?.code, 'ORIGIN_NOT_ALLOWED');
    }

    // 4. Spoofed X-Forwarded-Host must NOT bypass Origin validation
    const spoofRes = await fetch(`${baseUrl}/api/public/appointments/book?public=booking`, {
      method: 'POST',
      headers: {
        Origin: 'https://spoofed.example',
        'X-Forwarded-Host': 'spoofed.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get('access-control-allow-origin'), null);

    // 5. Public booking route from canonical origin without Referer is NOT blocked by Origin policy
    const pubRes = await fetch(`${baseUrl}/api/public/appointments/otp/send?public=booking`, {
      method: 'POST',
      headers: {
        Origin: 'https://www.muncomputer.org',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ mobile: '9876543210', bookingSessionId: 'sess-origin-test' }),
    });
    const pubBody = (await pubRes.json().catch(() => ({}))) as { code?: string };
    assert.notEqual(pubBody.code, 'ORIGIN_NOT_ALLOWED');
    assert.equal(pubRes.headers.get('access-control-allow-origin'), 'https://www.muncomputer.org');
    assert.match(pubRes.headers.get('vary') || '', /Origin/i);

    // 6. Authenticated Bearer & Cookie+CSRF requests from canonical origins without Referer succeed cleanly
    const admin = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/126.0',
      deviceName: 'Origin Test Workstation',
    });
    const cookieHeader = Object.entries(admin.cookies)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('; ');

    // Cookie + CSRF + canonical Origin (no Referer) + ?public=booking query -> allowed
    for (const origin of DEFAULT_ALLOWED_ORIGINS) {
      const refreshRes = await fetch(`${baseUrl}/api/auth/refresh?public=booking`, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: cookieHeader,
          'X-CSRF-Token': admin.cookies.mun_csrf,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      assert.equal(refreshRes.status, 200, `Cookie refresh should pass for ${origin}`);
      assert.equal(refreshRes.headers.get('access-control-allow-origin'), origin);
      assert.equal(refreshRes.headers.get('access-control-allow-credentials'), 'true');
    }

    // Cookie mutation with missing CSRF token -> 403 CSRF_TOKEN_INVALID
    const missingCsrfRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: 'https://muncomputer.org',
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(missingCsrfRes.status, 403);
    const missingCsrfBody = (await missingCsrfRes.json()) as {
      code?: string;
      error?: { code?: string };
    };
    assert.equal(missingCsrfBody.code || missingCsrfBody.error?.code, 'CSRF_TOKEN_INVALID');

    // Bearer token without Origin or Referer -> allowed (no cookie CSRF required)
    const bearerRes = await fetch(`${baseUrl}/api/auth/refresh?public=booking`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${admin.cookies.mun_session}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(bearerRes.status, 200);

    // Bearer token with canonical Origin (no Referer, no CSRF) -> allowed with CORS headers
    const bearerCorsRes = await fetch(`${baseUrl}/api/auth/refresh?public=booking`, {
      method: 'POST',
      headers: {
        Origin: 'https://app.muncomputer.org',
        Authorization: `Bearer ${admin.cookies.mun_session}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(bearerCorsRes.status, 200);
    assert.equal(
      bearerCorsRes.headers.get('access-control-allow-origin'),
      'https://app.muncomputer.org'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Cloudflare Worker proxy handles OPTIONS preflight, canonical CORS headers, ?public=booking forwarding, and untrusted origin rejection', async () => {
  const originalFetch = globalThis.fetch;
  const captured: Array<{ url: string; headers: Headers; method: string }> = [];
  const env = {
    CF_PROXY_SHARED_SECRET: 'test-proxy-secret-value',
    BACKEND_API_ORIGIN: 'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api',
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({
      url: String(input),
      headers: new Headers(init?.headers),
      method: String(init?.method || 'GET'),
    });
    return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    // 1. Allowed OPTIONS preflight handled at edge without calling upstream
    for (const origin of DEFAULT_ALLOWED_ORIGINS) {
      const req = new Request('https://www.muncomputer.org/api/public/appointments/book?public=booking', {
        method: 'OPTIONS',
        headers: {
          Origin: `${origin}/`,
          'Access-Control-Request-Method': 'POST',
        },
      });
      const res = await worker.fetch(req, env);
      assert.equal(res.status, 204);
      assert.equal(res.headers.get('access-control-allow-origin'), origin);
      assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
      assert.match(res.headers.get('vary') || '', /Origin/i);
    }
    assert.equal(captured.length, 0, 'OPTIONS preflight must not hit upstream origin');

    // 2. Untrusted OPTIONS & POST blocked at edge with 403 ORIGIN_NOT_ALLOWED
    const evilOpt = new Request('https://www.muncomputer.org/api/erp/customers', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    const evilOptRes = await worker.fetch(evilOpt, env);
    assert.equal(evilOptRes.status, 403);
    assert.equal(evilOptRes.headers.get('access-control-allow-origin'), null);
    assert.equal(((await evilOptRes.json()) as { code: string }).code, 'ORIGIN_NOT_ALLOWED');

    const evilPost = new Request('https://www.muncomputer.org/api/erp/customers', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'bad' }),
    });
    const evilPostRes = await worker.fetch(evilPost, env);
    assert.equal(evilPostRes.status, 403);
    assert.equal(evilPostRes.headers.get('access-control-allow-origin'), null);
    assert.equal(((await evilPostRes.json()) as { code: string }).code, 'ORIGIN_NOT_ALLOWED');
    assert.equal(captured.length, 0, 'Untrusted origin must not be forwarded upstream');

    // 3. Allowed proxied POST preserves Origin, Authorization, X-CSRF-Token, Cookie, and ?public=booking query
    const goodPost = new Request(
      'https://www.muncomputer.org/api/public/appointments/book?public=booking',
      {
        method: 'POST',
        headers: {
          Origin: 'https://muncomputer.org',
          Authorization: 'Bearer test-token-123',
          'X-CSRF-Token': 'csrf-123',
          Cookie: 'mun_session=abc; mun_csrf=csrf-123',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fullName: 'Test Citizen' }),
      }
    );
    const goodPostRes = await worker.fetch(goodPost, env);
    assert.equal(goodPostRes.status, 200);
    assert.equal(goodPostRes.headers.get('access-control-allow-origin'), 'https://muncomputer.org');
    assert.equal(goodPostRes.headers.get('access-control-allow-credentials'), 'true');
    assert.match(goodPostRes.headers.get('vary') || '', /Origin/i);
    assert.equal(captured.length, 1);
    assert.equal(
      captured[0].url,
      'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api/public/appointments/book?public=booking'
    );
    assert.equal(captured[0].headers.get('origin'), 'https://muncomputer.org');
    assert.equal(captured[0].headers.get('authorization'), 'Bearer test-token-123');
    assert.equal(captured[0].headers.get('x-csrf-token'), 'csrf-123');
    assert.equal(captured[0].headers.get('x-forwarded-host'), 'www.muncomputer.org');
    assert.equal(captured[0].headers.get('host'), null);

    // 4. Error responses preserve CORS headers for allowlisted origins
    const missingSecretRes = await worker.fetch(
      new Request('https://app.muncomputer.org/api/health', {
        method: 'GET',
        headers: { Origin: 'https://app.muncomputer.org' },
      }),
      { BACKEND_API_ORIGIN: env.BACKEND_API_ORIGIN }
    );
    assert.equal(missingSecretRes.status, 500);
    assert.equal(
      missingSecretRes.headers.get('access-control-allow-origin'),
      'https://app.muncomputer.org'
    );
    assert.equal(
      ((await missingSecretRes.json()) as { code: string }).code,
      'PROXY_CONFIG_MISSING'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('frontend httpHeaders extracts structured Origin and CSRF error codes cleanly', () => {
  const originErr = extractApiErrorDetails(
    403,
    {
      success: false,
      code: 'ORIGIN_NOT_ALLOWED',
      error: {
        code: 'ORIGIN_NOT_ALLOWED',
        message: 'Cross-origin request blocked by Origin policy (https://evil.example).',
      },
      message: 'Cross-origin request blocked by Origin policy (https://evil.example).',
    },
    'Forbidden'
  );
  assert.equal(originErr.code, 'ORIGIN_NOT_ALLOWED');
  assert.match(originErr.message, /\[ORIGIN_NOT_ALLOWED\]/);

  const legacyOriginErr = extractApiErrorDetails(
    403,
    { success: false, message: 'Cross-origin state mutation blocked by Origin policy.' },
    'Forbidden'
  );
  assert.equal(legacyOriginErr.code, 'ORIGIN_NOT_ALLOWED');
  assert.match(legacyOriginErr.message, /\[ORIGIN_NOT_ALLOWED\]/);

  const csrfErr = extractApiErrorDetails(
    403,
    { success: false, message: 'Invalid or missing CSRF token.' },
    'Forbidden'
  );
  assert.equal(csrfErr.code, 'CSRF_TOKEN_INVALID');
  assert.match(csrfErr.message, /\[CSRF_TOKEN_INVALID\]/);
});
