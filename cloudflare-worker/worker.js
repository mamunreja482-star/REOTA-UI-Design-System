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

export function buildSmsOutboxDispatchUrl(rawOrigin) {
  const originBase = normalizeBackendOrigin(rawOrigin);
  const apiRoot = originBase.endsWith('/api') ? originBase : `${originBase}/api`;
  return `${apiRoot}/internal/sms-outbox/dispatch`;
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

    // Edge guard: re-validate Annapurna Yojana booking totals & locked services
    // against live Firestore serviceConfigs/annapurna_yojana_case_registration
    let forwardBody = hasBody ? request.body : undefined;
    if (
      method === 'POST' &&
      (pathname === '/api/public/appointments/book' ||
        pathname === '/api/appointments' ||
        pathname === '/api/appointments/my/book')
    ) {
      let rawText = '';
      try {
        rawText = await request.text();
        forwardBody = rawText;
        const parsed = rawText ? JSON.parse(rawText) : null;
        if (parsed && typeof parsed === 'object') {
          const guardResult = await guardAnnapurnaBookingAtEdge(parsed, env);
          if (guardResult && !guardResult.ok) {
            return jsonError(
              422,
              'ANNAPURNA_BUNDLE_MISMATCH',
              guardResult.message,
              { expectedVersion: guardResult.expectedVersion, errors: guardResult.errors },
              originCheck
            );
          }
        }
      } catch {
        // Malformed JSON or Firestore REST unreachable -> let authoritative backend validate
      }
    }

    let upstreamRes;
    try {
      upstreamRes = await fetch(upstreamTarget, {
        method,
        headers: forwardHeaders,
        body: forwardBody,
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

  async scheduled(_event, env, ctx) {
    const cronSecret = String(env?.SMS_OUTBOX_CRON_SECRET || env?.CRON_SECRET || '').trim();
    if (!cronSecret) {
      console.error('[sms-outbox-cron] SMS_OUTBOX_CRON_SECRET is not configured; skipping tick.');
      return;
    }
    const dispatchUrl = buildSmsOutboxDispatchUrl(env?.BACKEND_API_ORIGIN);
    const headers = new Headers({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Internal-Cron-Secret': cronSecret,
      'X-CF-Proxy-Hop': '1',
    });
    const proxySecret = String(env?.CF_PROXY_SHARED_SECRET || '').trim();
    if (proxySecret) {
      headers.set('X-CF-Proxy-Secret', proxySecret);
    }

    const work = fetch(dispatchUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batchSize: 20 }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          console.error(`[sms-outbox-cron] backend returned HTTP ${res.status}: ${text.slice(0, 200)}`);
        }
      })
      .catch((err) => {
        console.error(
          '[sms-outbox-cron] dispatch request failed:',
          err instanceof Error ? err.message : String(err)
        );
      });

    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(work);
    } else {
      await work;
    }
  },
};

const ANNAPURNA_SERVICE_CONFIG_ID = 'annapurna_yojana_case_registration';

function decodeFirestoreValue(v) {
  if (!v || typeof v !== 'object') return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) {
    return Array.isArray(v.arrayValue?.values)
      ? v.arrayValue.values.map(decodeFirestoreValue)
      : [];
  }
  if ('mapValue' in v) {
    const out = {};
    const fields = v.mapValue?.fields || {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(fv);
    }
    return out;
  }
  return undefined;
}

function isAnnapurnaTargetPayload(payload) {
  const candidates = [];
  if (typeof payload.serviceId === 'string') candidates.push(payload.serviceId);
  if (Array.isArray(payload.serviceIds)) {
    for (const id of payload.serviceIds) {
      if (typeof id === 'string') candidates.push(id);
    }
  }
  return candidates.some((id) => {
    const low = id.trim().toLowerCase();
    return (
      low === ANNAPURNA_SERVICE_CONFIG_ID ||
      low === 'mc2627srv-001' ||
      low.includes('annapurna')
    );
  });
}

async function guardAnnapurnaBookingAtEdge(payload, env) {
  // Only check payloads targeting Annapurna Yojana Case Registration that declare bundle fields
  const hasBundleFields =
    payload.totalMinutes !== undefined ||
    payload.totalTasks !== undefined ||
    payload.appliedMinutesPerPerson !== undefined ||
    payload.configVersion !== undefined ||
    Array.isArray(payload.appliedServiceKeys);
  if (!hasBundleFields && !isAnnapurnaTargetPayload(payload)) {
    return null;
  }
  if (!isAnnapurnaTargetPayload(payload)) {
    return null;
  }

  const projectId = String(env?.FIREBASE_PROJECT_ID || '').trim();
  const databaseId = String(env?.FIREBASE_DATABASE_ID || '(default)').trim() || '(default)';
  if (!projectId) {
    // Worker lacks Firestore REST config -> defer to authoritative backend guard
    return null;
  }

  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(
    databaseId
  )}/documents/serviceConfigs/${encodeURIComponent(ANNAPURNA_SERVICE_CONFIG_ID)}`;

  const res = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' } });
  if (!res.ok) {
    return null;
  }
  const docJson = await res.json();
  const fields = docJson?.fields || {};
  const liveVersion = Number(decodeFirestoreValue(fields.version) || 1);
  const bundled = decodeFirestoreValue(fields.bundledServices);
  if (!Array.isArray(bundled)) {
    return null;
  }

  const familyCountRaw = Math.trunc(Number(payload.familyMemberCount ?? 1));
  const familyMemberCount = Number.isFinite(familyCountRaw)
    ? Math.max(1, Math.min(25, familyCountRaw))
    : 1;
  const optSet = Array.isArray(payload.selectedOptionalBundleKeys)
    ? new Set(
        payload.selectedOptionalBundleKeys
          .map((k) => String(k || '').trim().toLowerCase())
          .filter(Boolean)
      )
    : null;

  const active = bundled.filter((item) => item && item.active !== false);
  const locked = active.filter((item) => Boolean(item.locked));
  const applied = active.filter(
    (item) => Boolean(item.locked) || optSet === null || optSet.has(String(item.key || '').toLowerCase())
  );

  const minutesPerPerson = applied.reduce(
    (sum, item) => sum + Math.max(1, Math.round(Number(item.minutes || 1))),
    0
  );
  const expectedTotalMinutes = minutesPerPerson * familyMemberCount;
  const expectedTotalTasks = applied.length * familyMemberCount;
  const hasOtherServices =
    Array.isArray(payload.serviceIds) &&
    payload.serviceIds.some((id) => {
      const low = String(id || '').trim().toLowerCase();
      return !(
        low === ANNAPURNA_SERVICE_CONFIG_ID ||
        low === 'mc2627srv-001' ||
        low.includes('annapurna')
      );
    });

  const errors = [];
  if (payload.configVersion !== undefined && Number(payload.configVersion) !== liveVersion) {
    errors.push(`configVersion ${payload.configVersion} != live v${liveVersion}`);
  }
  if (
    payload.appliedMinutesPerPerson !== undefined &&
    Math.round(Number(payload.appliedMinutesPerPerson)) !== minutesPerPerson
  ) {
    errors.push(
      `appliedMinutesPerPerson ${payload.appliedMinutesPerPerson} != expected ${minutesPerPerson}`
    );
  }
  if (!hasOtherServices) {
    if (
      payload.totalMinutes !== undefined &&
      Math.round(Number(payload.totalMinutes)) !== expectedTotalMinutes
    ) {
      errors.push(`totalMinutes ${payload.totalMinutes} != expected ${expectedTotalMinutes}`);
    }
    if (
      payload.totalTasks !== undefined &&
      Math.trunc(Number(payload.totalTasks)) !== expectedTotalTasks
    ) {
      errors.push(`totalTasks ${payload.totalTasks} != expected ${expectedTotalTasks}`);
    }
  } else {
    if (
      payload.totalMinutes !== undefined &&
      Math.round(Number(payload.totalMinutes)) < expectedTotalMinutes
    ) {
      errors.push(
        `totalMinutes ${payload.totalMinutes} is less than required bundle minimum ${expectedTotalMinutes}`
      );
    }
    if (
      payload.totalTasks !== undefined &&
      Math.trunc(Number(payload.totalTasks)) < expectedTotalTasks
    ) {
      errors.push(
        `totalTasks ${payload.totalTasks} is less than required bundle minimum ${expectedTotalTasks}`
      );
    }
  }
  if (Array.isArray(payload.appliedServiceKeys)) {
    const sent = new Set(
      payload.appliedServiceKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
    );
    for (const reqItem of locked) {
      if (!sent.has(String(reqItem.key || '').toLowerCase())) {
        errors.push(`missing locked bundled service "${reqItem.key}"`);
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      expectedVersion: liveVersion,
      errors,
      message: `Annapurna bundled services verification failed at edge: ${errors.join('; ')}.`,
    };
  }
  return { ok: true, expectedVersion: liveVersion, errors: [] };
}

