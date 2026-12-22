import { parseUniversalRef } from './referenceRegistry.js';

export type AppointmentQrParseErrorReason =
  | 'EMPTY'
  | 'INVALID_APP_URL'
  | 'INVALID_URL'
  | 'INVALID_PROTOCOL'
  | 'ORIGIN_MISMATCH'
  | 'MISSING_APPOINTMENT_ID';

export type ParsedAppointmentQrResult =
  | {
      ok: true;
      appointmentId: string;
      trackingToken: string | null;
      mobile: string | null;
      origin: string;
      isLegacy: boolean;
      format: 'url' | 'json' | 'pipe';
    }
  | {
      ok: false;
      reason: AppointmentQrParseErrorReason;
      message: string;
    };

const OFFICIAL_PORTAL_HOSTS = new Set([
  'muncomputer.org',
  'www.muncomputer.org',
  'app.muncomputer.org',
]);

function normalizeMobile10OrNull(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  const last10 = digits.length > 10 ? digits.slice(-10) : digits;
  return /^[6-9]\d{9}$/.test(last10) ? last10 : null;
}

function pickFirstParam(paramsList: URLSearchParams[], keys: string[]): string {
  for (const params of paramsList) {
    for (const key of keys) {
      const val = params.get(key);
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
  }
  return '';
}

function extractParamsFromFragment(hash: string): URLSearchParams {
  const clean = hash.replace(/^#/, '').trim();
  if (!clean) return new URLSearchParams();
  // Support hash routes like #/track?token=abc&appointmentId=MAP-...
  const qIdx = clean.indexOf('?');
  if (qIdx >= 0) {
    return new URLSearchParams(clean.slice(qIdx + 1));
  }
  return new URLSearchParams(clean);
}

function isOriginAllowedForQr(parsedOrigin: string, parsedHost: string, expectedOrigin: string | null): boolean {
  const lowerOrigin = parsedOrigin.toLowerCase();
  const lowerHost = parsedHost.toLowerCase();
  if (expectedOrigin && lowerOrigin === expectedOrigin) {
    return true;
  }
  // Allow official MUN COMPUTER HTTPS portal domains interchangeably (apex, www, app)
  if (lowerOrigin.startsWith('https://') && OFFICIAL_PORTAL_HOSTS.has(lowerHost)) {
    if (!expectedOrigin || expectedOrigin.includes('muncomputer.org')) {
      return true;
    }
  }
  return false;
}

/**
 * Reads the configured base application URL strictly from env/config.
 * Never hardcodes a domain. Returns an empty string if unset or invalid.
 */
export function resolveConfiguredAppBaseUrl(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): string {
  const raw = String(env?.APP_URL || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const cleanPath =
      parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

/**
 * Returns the strict lowercase `<scheme>://<host>[:port]` origin for an http(s) URL,
 * or `null` if missing, relative, malformed, or non-http(s).
 */
export function resolveConfiguredAppOrigin(rawUrl?: string | null): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Builds the canonical appointment tracking QR URL:
 *   {APP_URL}/?trackAppointment=<appointmentId>#token=<trackingToken>
 *
 * Outbound QR links continue placing the token in the fragment (`#token=...`).
 */
export function buildAppointmentQrUrl(params: {
  appUrl?: string | null;
  appointmentId: string;
  trackingToken?: string | null;
}): string {
  const encodedId = encodeURIComponent(String(params.appointmentId || '').trim());
  const cleanToken = typeof params.trackingToken === 'string' ? params.trackingToken.trim() : '';
  const fragment = cleanToken ? `#token=${encodeURIComponent(cleanToken)}` : '';

  const rawAppUrl = typeof params.appUrl === 'string' ? params.appUrl.trim() : '';
  if (rawAppUrl) {
    try {
      const parsed = new URL(rawAppUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const cleanPath =
          parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
        return `${parsed.origin}${cleanPath}/?trackAppointment=${encodedId}${fragment}`;
      }
    } catch {
      // Fall through to relative path when APP_URL is malformed; never hardcode a domain.
    }
  }

  return cleanToken
    ? `/?trackAppointment=${encodedId}${fragment}`
    : `?trackAppointment=${encodedId}`;
}

/**
 * Extracts the tracking token from a URL fragment (`#token=...`, `#trackingToken=...`, `#t=...`).
 */
export function parseTrackingLocationHash(hash?: string | null): string | null {
  if (typeof hash !== 'string') return null;
  const raw = hash.trim();
  if (!raw) return null;
  try {
    const params = extractParamsFromFragment(raw);
    const token = pickFirstParam([params], ['trackingToken', 'token', 't']);
    return token || null;
  } catch {
    return null;
  }
}

/**
 * Extracts appointmentId, trackingToken, and mobile from URL search and hash strings.
 */
export function parseAppointmentTrackingFromLocation(
  search?: string | null,
  hash?: string | null
): {
  appointmentId: string;
  trackingToken: string | null;
  mobile: string | null;
} {
  const searchParams = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const hashParams = extractParamsFromFragment(String(hash || ''));

  const appointmentId = pickFirstParam(
    [searchParams, hashParams],
    ['trackAppointment', 'appointmentId', 'bookingId', 'appId', 'id']
  ).toUpperCase();

  // Prefer hash token if both exist, and accept query ?trackingToken=, ?token=, ?t=
  const trackingToken =
    pickFirstParam([hashParams, searchParams], ['trackingToken', 'token', 't']) || null;

  const mobile = normalizeMobile10OrNull(
    pickFirstParam([searchParams, hashParams], ['mobile', 'phone', 'registeredMobile'])
  );

  return { appointmentId, trackingToken, mobile };
}

/**
 * Checks whether a persisted `qrPayload` string contains any tracking token parameter
 * in either the query string or the fragment.
 */
export function qrPayloadContainsToken(payload?: string | null): boolean {
  if (typeof payload !== 'string' || !payload.trim()) return false;
  const raw = payload.trim();
  if (/[?#&](?:token|trackingToken|t)=/i.test(raw)) return true;
  try {
    const parsed = new URL(
      raw.startsWith('http') ? raw : `https://placeholder.invalid/${raw.replace(/^\/+/, '')}`
    );
    if (
      parsed.searchParams.has('token') ||
      parsed.searchParams.has('trackingToken') ||
      parsed.searchParams.has('t')
    ) {
      return true;
    }
    const hashParams = extractParamsFromFragment(parsed.hash);
    return hashParams.has('token') || hashParams.has('trackingToken') || hashParams.has('t');
  } catch {
    return false;
  }
}

/**
 * Parses and validates scanned appointment QR content across:
 * 1. Full or relative URLs (search AND hash params: trackAppointment, appointmentId, bookingId, trackingToken, token, t, mobile)
 * 2. JSON payloads ({"appointmentId": ..., "trackingToken": ..., "mobile": ...})
 * 3. Pipe-delimited payloads ("MAP-2026-27-000001|token|9876543210")
 *
 * Accepts payloads with appointmentId + token, token-only (backend resolves by token), or legacy appointmentId-only.
 * Rejects dangerous protocols (javascript:, data:, etc.) and untrusted foreign origins.
 */
export function parseAndValidateAppointmentQrUrl(
  rawText: string,
  expectedAppUrl?: string | null
): ParsedAppointmentQrResult {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) {
    return {
      ok: false,
      reason: 'EMPTY',
      message: 'The scanned QR code is empty. Please scan a valid appointment slip QR code.',
    };
  }

  // Reject unsafe URI schemes immediately
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return {
      ok: false,
      reason: 'INVALID_PROTOCOL',
      message: 'Unsupported QR link protocol. Only valid portal links are accepted.',
    };
  }

  // 1. JSON payload support
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const appointmentId = String(
          obj.appointmentId ?? obj.trackAppointment ?? obj.bookingId ?? obj.appId ?? obj.id ?? ''
        )
          .trim()
          .toUpperCase();
        const rawTok = String(obj.trackingToken ?? obj.token ?? obj.t ?? '').trim();
        const trackingToken = rawTok || null;
        const mobile = normalizeMobile10OrNull(obj.mobile ?? obj.phone ?? obj.registeredMobile);

        if (!appointmentId && !trackingToken) {
          return {
            ok: false,
            reason: 'MISSING_APPOINTMENT_ID',
            message:
              'No Appointment ID or Tracking Token was found in this QR code. Please enter your details manually.',
          };
        }
        return {
          ok: true,
          appointmentId,
          trackingToken,
          mobile,
          origin: resolveConfiguredAppOrigin(expectedAppUrl) || '',
          isLegacy: !trackingToken,
          format: 'json',
        };
      }
    } catch {
      // Fall through to URL/pipe checks if not valid JSON
    }
  }

  // 2. Pipe-delimited string support (e.g. "MAP-2026-27-000001|tok_abc|9876543210")
  if (trimmed.includes('|') && !/^https?:\/\//i.test(trimmed)) {
    const parts = trimmed
      .split('|')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      let appointmentId = '';
      let trackingToken: string | null = null;
      let mobile: string | null = null;

      for (const part of parts) {
        const maybeMob = normalizeMobile10OrNull(part);
        if (!mobile && maybeMob && /^\+?\d[\d\s-]{8,14}$/.test(part)) {
          mobile = maybeMob;
        } else if (
          !appointmentId &&
          (/^MAP[-_]/i.test(part) || parseUniversalRef(part)?.prefix === 'AT')
        ) {
          appointmentId = part.toUpperCase();
        } else if (!trackingToken) {
          trackingToken = part;
        } else if (!appointmentId) {
          appointmentId = part.toUpperCase();
        }
      }

      if (appointmentId || trackingToken) {
        return {
          ok: true,
          appointmentId,
          trackingToken,
          mobile,
          origin: resolveConfiguredAppOrigin(expectedAppUrl) || '',
          isLegacy: !trackingToken,
          format: 'pipe',
        };
      }
    }
  }

  // 3. URL (full http/https, relative path /?..., or bare query/hash ?... / #...)
  const expectedOrigin = resolveConfiguredAppOrigin(expectedAppUrl);
  const isRelativeLike =
    trimmed.startsWith('/') || trimmed.startsWith('?') || trimmed.startsWith('#');

  let parsed: URL;
  try {
    if (isRelativeLike) {
      const baseForRelative = expectedOrigin || 'https://muncomputer.org';
      parsed = new URL(trimmed, baseForRelative);
    } else {
      parsed = new URL(trimmed);
    }
  } catch {
    return {
      ok: false,
      reason: 'INVALID_URL',
      message:
        'This QR code does not contain a valid appointment tracking link. Please scan your appointment slip QR or enter details manually.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: 'INVALID_PROTOCOL',
      message: 'Unsupported QR link protocol. Only valid portal links are accepted.',
    };
  }

  if (!isRelativeLike && expectedOrigin) {
    if (!isOriginAllowedForQr(parsed.origin, parsed.hostname, expectedOrigin)) {
      return {
        ok: false,
        reason: 'ORIGIN_MISMATCH',
        message:
          'This QR code belongs to a different website and was rejected for your security. Please scan an official appointment slip QR code.',
      };
    }
  }

  const extracted = parseAppointmentTrackingFromLocation(parsed.search, parsed.hash);
  if (!extracted.appointmentId && !extracted.trackingToken) {
    return {
      ok: false,
      reason: 'MISSING_APPOINTMENT_ID',
      message:
        'No Appointment ID or Tracking Token was found in this QR code. Please scan an appointment slip QR or enter details manually.',
    };
  }

  return {
    ok: true,
    appointmentId: extracted.appointmentId,
    trackingToken: extracted.trackingToken,
    mobile: extracted.mobile,
    origin: isRelativeLike ? expectedOrigin || '' : parsed.origin.toLowerCase(),
    isLegacy: !extracted.trackingToken,
    format: 'url',
  };
}
