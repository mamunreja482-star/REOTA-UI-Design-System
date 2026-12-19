export const DEFAULT_ALLOWED_ORIGINS = [
  'https://muncomputer.org',
  'https://www.muncomputer.org',
  'https://app.muncomputer.org',
] as const;

export const CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';

export const CORS_ALLOW_HEADERS =
  'Content-Type, Authorization, X-CSRF-Token, Idempotency-Key, X-Slot-Session-Token, X-Requested-With, Accept';

export const CORS_EXPOSE_HEADERS =
  'X-Idempotent-Replay, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After, X-Runtime-Boot-Id, X-Runtime-Revision';

export const CORS_MAX_AGE_SECONDS = '86400';

export type OriginErrorCode = 'ORIGIN_NOT_ALLOWED' | 'ORIGIN_MALFORMED';
export type OriginRejectionReason = 'ORIGIN_MISMATCH' | 'ORIGIN_OPAQUE_NULL' | 'ORIGIN_MALFORMED';

export interface OriginEvaluationResult {
  allowed: boolean;
  normalizedOrigin: string | null;
  code?: OriginErrorCode;
  rejectionReason?: OriginRejectionReason;
  reason?: string;
}

/**
 * Normalize an origin or URL string to a strict lowercase `<scheme>://<host>[:port]` origin.
 * Strips paths, trailing slashes, and query strings (e.g. `?public=booking`).
 * Returns `null` for malformed inputs, literal `'null'`, or non-http(s) schemes.
 */
export function normalizeOrigin(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;

  const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Strictly normalize an inbound HTTP `Origin` request header.
 * Unlike `normalizeOrigin`, this requires an explicit `http://` or `https://` scheme.
 */
export function normalizeOriginHeader(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return normalizeOrigin(trimmed);
}

/**
 * Build the merged, normalized origin allowlist from canonical production domains
 * plus optional environment variables (`APP_URL`, `ALLOWED_ORIGINS`, `CORS_ALLOWED_ORIGINS`,
 * `FRONTEND_URL`, `STAGING_URL`, `VERCEL_URL`).
 */
export function buildAllowedOrigins(
  env: Record<string, string | undefined> = process.env
): Set<string> {
  const allowed = new Set<string>();
  for (const origin of DEFAULT_ALLOWED_ORIGINS) {
    const norm = normalizeOrigin(origin);
    if (norm) allowed.add(norm);
  }

  const listVars = [env.ALLOWED_ORIGINS, env.CORS_ALLOWED_ORIGINS];
  for (const rawList of listVars) {
    if (!rawList) continue;
    for (const part of rawList.split(',')) {
      const norm = normalizeOrigin(part);
      if (norm) allowed.add(norm);
    }
  }

  const singleVars = [env.APP_URL, env.FRONTEND_URL, env.STAGING_URL, env.VERCEL_URL];
  for (const rawUrl of singleVars) {
    const norm = normalizeOrigin(rawUrl);
    if (norm) allowed.add(norm);
  }

  return allowed;
}

/**
 * Evaluate whether an incoming request `Origin` header is permitted.
 * - Absent `Origin` header is permitted (same-site / non-CORS / server-to-server requests).
 * - Matches against the normalized allowlist (strict full-origin match).
 * - Also allows exact same-host match against `req.headers.host` (never trusts spoofed X-Forwarded-Host).
 * - Rejects literal `null`, non-http(s) schemes, and untrusted third-party origins.
 */
export function evaluateOriginAllowed(params: {
  origin?: string | null;
  host?: string | null;
  env?: Record<string, string | undefined>;
}): OriginEvaluationResult {
  const rawOrigin = typeof params.origin === 'string' ? params.origin.trim() : '';
  if (!rawOrigin) {
    return { allowed: true, normalizedOrigin: null };
  }

  if (rawOrigin.toLowerCase() === 'null') {
    return {
      allowed: false,
      normalizedOrigin: null,
      code: 'ORIGIN_NOT_ALLOWED',
      rejectionReason: 'ORIGIN_OPAQUE_NULL',
      reason: 'Cross-origin state mutation blocked: opaque "null" Origin is not allowed.',
    };
  }

  const normalizedOrigin = normalizeOriginHeader(rawOrigin);
  if (!normalizedOrigin) {
    return {
      allowed: false,
      normalizedOrigin: null,
      code: 'ORIGIN_MALFORMED',
      rejectionReason: 'ORIGIN_MALFORMED',
      reason: 'Malformed Origin header.',
    };
  }

  const allowedOrigins = buildAllowedOrigins(params.env);
  if (allowedOrigins.has(normalizedOrigin)) {
    return { allowed: true, normalizedOrigin };
  }

  // Allow exact same-host match (supports local dev, tests, and preview sandboxes)
  const rawHost = typeof params.host === 'string' ? params.host.trim().toLowerCase() : '';
  if (rawHost && !/[\s/@\\]/.test(rawHost)) {
    try {
      const originUrl = new URL(normalizedOrigin);
      if (originUrl.host.toLowerCase() === rawHost) {
        return { allowed: true, normalizedOrigin };
      }
    } catch {
      // fall through to rejection
    }
  }

  return {
    allowed: false,
    normalizedOrigin,
    code: 'ORIGIN_NOT_ALLOWED',
    rejectionReason: 'ORIGIN_MISMATCH',
    reason: `Cross-origin request blocked by Origin policy (${normalizedOrigin}).`,
  };
}

/**
 * Determine whether a forwarded URL header points to a trusted first-party origin.
 * Used by serverless request normalization (`vercelHandler.ts`).
 */
export function isTrustedOriginUrl(
  rawUrl: string,
  baseFallback = 'https://app.muncomputer.org',
  env: Record<string, string | undefined> = process.env
): boolean {
  try {
    const parsed = new URL(rawUrl, baseFallback);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const normOrigin = parsed.origin.toLowerCase();
    const allowedOrigins = buildAllowedOrigins(env);
    if (allowedOrigins.has(normOrigin)) return true;
    if (parsed.protocol === 'https:' && parsed.hostname.toLowerCase().endsWith('.vercel.app')) {
      return true;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === '127.0.0.1' || hostname === 'localhost') return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Build standard CORS response headers for an evaluated request origin.
 * Never returns wildcard `*` when credentials are allowed.
 */
export function buildCorsHeaders(params: {
  allowed: boolean;
  normalizedOrigin: string | null;
  isPreflight?: boolean;
}): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
  };
  if (params.allowed && params.normalizedOrigin) {
    headers['Access-Control-Allow-Origin'] = params.normalizedOrigin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Expose-Headers'] = CORS_EXPOSE_HEADERS;
    if (params.isPreflight) {
      headers['Access-Control-Allow-Methods'] = CORS_ALLOW_METHODS;
      headers['Access-Control-Allow-Headers'] = CORS_ALLOW_HEADERS;
      headers['Access-Control-Max-Age'] = CORS_MAX_AGE_SECONDS;
    }
  } else if (params.isPreflight && !params.normalizedOrigin) {
    // Allow same-origin/non-browser OPTIONS probes without reflecting any untrusted origin
    headers['Access-Control-Allow-Methods'] = CORS_ALLOW_METHODS;
    headers['Access-Control-Allow-Headers'] = CORS_ALLOW_HEADERS;
  }
  return headers;
}
