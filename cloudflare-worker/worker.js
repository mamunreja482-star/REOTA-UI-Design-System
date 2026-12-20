const DEFAULT_BACKEND_ORIGIN = 'https://asia-south1-appmuncomputerorg.cloudfunctions.net/api';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://muncomputer.org',
  'https://www.muncomputer.org',
  'https://app.muncomputer.org',
];

const CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const CORS_ALLOW_HEADERS =
  'Content-Type, Authorization, X-CSRF-Token, Idempotency-Key, X-Slot-Session-Token, X-Booking-Token, X-Booking-Session-Id, X-Requested-With, Accept';
const CORS_EXPOSE_HEADERS =
  'X-Idempotent-Replay, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After, X-Runtime-Boot-Id, X-Runtime-Revision';

function normalizeBackendOrigin(raw) {
  return String(raw || DEFAULT_BACKEND_ORIGIN)
    .trim()
    .replace(/\/+$/, '');
}

function normalizeOriginValue(raw, requireScheme = false) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;
  if (requireScheme && !/^https?:\/\//i.test(trimmed)) return null;
  const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function buildAllowedOrigins(env) {
  const allowed = new Set();
  for (const origin of DEFAULT_ALLOWED_ORIGINS) {
    const norm = normalizeOriginValue(origin);
    if (norm) allowed.add(norm);
  }
  for (const rawList of [env?.ALLOWED_ORIGINS, env?.CORS_ALLOWED_ORIGINS]) {
    if (!rawList) continue;
    for (const part of String(rawList).split(',')) {
      const norm = normalizeOriginValue(part);
      if (norm) allowed.add(norm);
    }
  }
  for (const rawSingle of [env?.APP_URL, env?.FRONTEND_URL, env?.STAGING_URL, env?.VERCEL_URL]) {
    const norm = normalizeOriginValue(rawSingle);
    if (norm) allowed.add(norm);
  }
  return allowed;
}

function evaluateRequestOrigin(request, incomingUrl, env) {
  const rawOrigin = (request.headers.get('origin') || '').trim();
  if (!rawOrigin) {
    return { allowed: true, normalizedOrigin: null };
  }
  if (rawOrigin.toLowerCase() === 'null') {
    return {
      allowed: false,
      normalizedOrigin: null,
      code: 'ORIGIN_NOT_ALLOWED',
      rejectionReason: 'ORIGIN_OPAQUE_NULL',
      message: 'Cross-origin request blocked: opaque "null" Origin is not allowed.',
    };
  }
  const normalizedOrigin = normalizeOriginValue(rawOrigin, true);
  if (!normalizedOrigin) {
    return {
      allowed: false,
      normalizedOrigin: null,
      code: 'ORIGIN_MALFORMED',
      rejectionReason: 'ORIGIN_MALFORMED',
      message: 'Malformed Origin header.',
    };
  }
  const allowedOrigins = buildAllowedOrigins(env);
  if (
    allowedOrigins.has(normalizedOrigin) ||
    normalizedOrigin === incomingUrl.origin.toLowerCase()
  ) {
    return { allowed: true, normalizedOrigin };
  }
  return {
    allowed: false,
    normalizedOrigin,
    code: 'ORIGIN_NOT_ALLOWED',
    rejectionReason: 'ORIGIN_MISMATCH',
    message: `Cross-origin request blocked by Origin policy (${normalizedOrigin}).`,
  };
}

function appendVaryOrigin(headers) {
  const existing = headers.get('Vary');
  if (!existing) {
    headers.set('Vary', 'Origin');
    return;
  }
  const parts = existing
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.includes('origin')) {
    headers.set('Vary', `${existing}, Origin`);
  }
}

function applyCorsHeaders(headers, originCheck, isPreflight = false) {
  appendVaryOrigin(headers);
  if (originCheck.allowed && originCheck.normalizedOrigin) {
    headers.set('Access-Control-Allow-Origin', originCheck.normalizedOrigin);
    headers.set('Access-Control-Allow-Credentials', 'true');
    headers.set('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
    if (isPreflight) {
      headers.set('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
      headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
      headers.set('Access-Control-Max-Age', '86400');
    }
  } else if (isPreflight && !originCheck.normalizedOrigin) {
    headers.set('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
    headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
  }
}

function jsonError(status, code, message, extra = {}, originCheck = null) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'X-MUN-Edge-Proxy': 'cloudflare-worker',
  });
  if (originCheck) {
    applyCorsHeaders(headers, originCheck, false);
  }
  return new Response(
    JSON.stringify({
      success: false,
      code,
      error: { code, message },
      message,
      data: { code, ...extra },
      meta: { timestamp: new Date().toISOString() },
    }),
    { status, headers }
  );
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const incomingUrl = new URL(request.url);
    const pathname = incomingUrl.pathname || '/';
    const method = (request.method || 'GET').toUpperCase();
    const originCheck = evaluateRequestOrigin(request, incomingUrl, env);

    if (pathname !== '/api' && !pathname.startsWith('/api/')) {
      return jsonError(404, 'NOT_FOUND', 'Proxy only handles /api and /api/* routes.', {}, originCheck);
    }

    // Handle CORS preflight cleanly at the edge without forwarding upstream
    if (method === 'OPTIONS') {
      if (!originCheck.allowed) {
        return jsonError(
          403,
          originCheck.code || 'ORIGIN_NOT_ALLOWED',
          originCheck.message || 'Cross-origin preflight blocked by Origin policy.',
          { rejectionReason: originCheck.rejectionReason || 'ORIGIN_MISMATCH' },
          originCheck
        );
      }
      const preflightHeaders = new Headers({
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'X-MUN-Edge-Proxy': 'cloudflare-worker',
      });
      applyCorsHeaders(preflightHeaders, originCheck, true);
      return new Response(null, { status: 204, headers: preflightHeaders });
    }

    // Reject untrusted third-party Origin on state-mutating requests at the edge
    if (!originCheck.allowed && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return jsonError(
        403,
        originCheck.code || 'ORIGIN_NOT_ALLOWED',
        originCheck.message || 'Cross-origin state mutation blocked by Origin policy.',
        { rejectionReason: originCheck.rejectionReason || 'ORIGIN_MISMATCH' },
        originCheck
      );
    }

    const proxySecret = String(env?.CF_PROXY_SHARED_SECRET || '').trim();
    if (!proxySecret) {
      return jsonError(
        500,
        'PROXY_CONFIG_MISSING',
        'Cloudflare API proxy shared secret is not configured.',
        {},
        originCheck
      );
    }

    // Block self-loops if upstream routes back through the same worker
    const hopCount = Number(request.headers.get('x-cf-proxy-hop') || '0');
    if (hopCount >= 1) {
      return jsonError(
        508,
        'PROXY_LOOP_DETECTED',
        'Blocked recursive proxy loop on /api request.',
        {},
        originCheck
      );
    }

    const originBase = normalizeBackendOrigin(env?.BACKEND_API_ORIGIN);
    let originUrl;
    try {
      originUrl = new URL(originBase);
    } catch {
      return jsonError(
        500,
        'PROXY_ORIGIN_INVALID',
        'BACKEND_API_ORIGIN is not a valid URL.',
        {},
        originCheck
      );
    }

    if (
      originUrl.hostname.toLowerCase() === incomingUrl.hostname.toLowerCase() &&
      originUrl.pathname.replace(/\/+$/, '') === '/api'
    ) {
      return jsonError(
        508,
        'PROXY_SELF_LOOP_BLOCKED',
        'BACKEND_API_ORIGIN cannot point to the same public hostname.',
        {},
        originCheck
      );
    }

    // Enforce parity when an inbound caller asserts X-CF-Proxy-Secret
    const inboundSecret = request.headers.get('x-cf-proxy-secret');
    if (inboundSecret !== null && !timingSafeEqualString(inboundSecret.trim(), proxySecret)) {
      return jsonError(
        403,
        'PROXY_SECRET_MISMATCH',
        'Invalid proxy authentication header.',
        {},
        originCheck
      );
    }

    const apiSuffix = pathname === '/api' ? '' : pathname.slice(4);
    const upstreamTarget = `${originBase}${apiSuffix}${incomingUrl.search}`;

    const forwardHeaders = new Headers(request.headers);
    forwardHeaders.set('X-CF-Proxy-Secret', proxySecret);
    forwardHeaders.set('X-CF-Proxy-Hop', String(hopCount + 1));
    forwardHeaders.set('X-Forwarded-Host', incomingUrl.hostname);
    forwardHeaders.set('X-Forwarded-Proto', incomingUrl.protocol.replace(':', ''));
    const cfIp = request.headers.get('cf-connecting-ip');
    if (cfIp) {
      forwardHeaders.set('X-Real-IP', cfIp);
    }
    forwardHeaders.delete('host');

    const hasBody = method !== 'GET' && method !== 'HEAD';

    let upstreamRes;
    try {
      upstreamRes = await fetch(upstreamTarget, {
        method,
        headers: forwardHeaders,
        body: hasBody ? request.body : undefined,
        redirect: 'manual',
      });
    } catch (err) {
      return jsonError(
        502,
        'UPSTREAM_UNREACHABLE',
        'Unable to reach backend API service.',
        { detail: err instanceof Error ? err.message : String(err) },
        originCheck
      );
    }

    const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
    if (upstreamRes.status === 402) {
      let bodyText = '';
      try {
        bodyText = await upstreamRes.text();
      } catch {
        // ignore read error
      }
      if (/DEPLOYMENT_DISABLED/i.test(bodyText) || contentType.includes('text/html') || !bodyText.trim().startsWith('{')) {
        return jsonError(
          402,
          'DEPLOYMENT_DISABLED',
          'Upstream backend deployment is currently disabled or unavailable.',
          {},
          originCheck
        );
      }
      const errHeaders = new Headers({
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      });
      applyCorsHeaders(errHeaders, originCheck, false);
      return new Response(bodyText, {
        status: 402,
        headers: errHeaders,
      });
    }

    // Convert accidental HTML fallback pages into structured JSON errors
    if (contentType.includes('text/html')) {
      let htmlSnippet = '';
      try {
        htmlSnippet = (await upstreamRes.text()).replace(/\s+/g, ' ').slice(0, 140);
      } catch {
        // ignore read error
      }
      const isDisabled = /DEPLOYMENT_DISABLED/i.test(htmlSnippet);
      return jsonError(
        isDisabled ? 402 : upstreamRes.status >= 400 ? upstreamRes.status : 502,
        isDisabled ? 'DEPLOYMENT_DISABLED' : 'UPSTREAM_HTML_FALLBACK',
        isDisabled
          ? 'Upstream backend deployment is disabled.'
          : 'Upstream API returned HTML instead of JSON.',
        {},
        originCheck
      );
    }

    const responseHeaders = new Headers(upstreamRes.headers);
    responseHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    responseHeaders.set('Pragma', 'no-cache');
    responseHeaders.set('X-Content-Type-Options', 'nosniff');
    responseHeaders.set('X-Frame-Options', 'SAMEORIGIN');
    responseHeaders.set('X-MUN-Edge-Proxy', 'cloudflare-worker');
    applyCorsHeaders(responseHeaders, originCheck, false);

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: responseHeaders,
    });
  },
};
