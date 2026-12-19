export type AppointmentQrParseErrorReason =
  | 'EMPTY'
  | 'INVALID_APP_URL'
  | 'INVALID_URL'
  | 'INVALID_PROTOCOL'
  | 'ORIGIN_MISMATCH'
  | 'MISSING_APPOINTMENT_ID'
  | 'TOKEN_IN_QUERY';

export type ParsedAppointmentQrResult =
  | {
      ok: true;
      appointmentId: string;
      trackingToken: string | null;
      origin: string;
      isLegacy: boolean;
    }
  | {
      ok: false;
      reason: AppointmentQrParseErrorReason;
      message: string;
    };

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
 * Security invariants:
 * - Tracking token is placed ONLY in the URL fragment (`#token=...`), never in the query string.
 * - When `trackingToken` is omitted (persisted Firestore `qrPayload` or legacy/post-booking slip
 *   downloads where only the hash exists), no token fragment is included.
 * - When `appUrl` is empty/unconfigured, no domain is hardcoded.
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
 * Extracts the tracking token strictly from a URL fragment (`#token=...`).
 * Never reads from query string.
 */
export function parseTrackingLocationHash(hash?: string | null): string | null {
  if (typeof hash !== 'string') return null;
  const raw = hash.trim().replace(/^#/, '');
  if (!raw) return null;
  try {
    const params = new URLSearchParams(raw);
    const token = params.get('token')?.trim();
    return token || null;
  } catch {
    return null;
  }
}

/**
 * Checks whether a persisted `qrPayload` string contains any tracking token parameter
 * in either the query string or the fragment.
 */
export function qrPayloadContainsToken(payload?: string | null): boolean {
  if (typeof payload !== 'string' || !payload.trim()) return false;
  const raw = payload.trim();
  if (/[?#&](?:token|trackingToken)=/i.test(raw)) return true;
  try {
    const parsed = new URL(raw.startsWith('http') ? raw : `https://placeholder.invalid/${raw.replace(/^\/+/, '')}`);
    if (parsed.searchParams.has('token') || parsed.searchParams.has('trackingToken')) return true;
    const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
    return hashParams.has('token') || hashParams.has('trackingToken');
  } catch {
    return false;
  }
}

/**
 * Strictly validates a scanned QR text against the configured `APP_URL` origin.
 * - Rejects empty/malformed/non-http(s) strings.
 * - Rejects any URL whose origin does not equal the configured `APP_URL` origin.
 * - Rejects URLs that place `token` or `trackingToken` in the query string.
 * - Reads `trackAppointment` from the query string and `token` strictly from `#` fragment.
 * - Supports legacy appointment QRs without a token (`trackingToken: null, isLegacy: true`).
 */
export function parseAndValidateAppointmentQrUrl(
  rawText: string,
  expectedAppUrl: string | null | undefined
): ParsedAppointmentQrResult {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) {
    return {
      ok: false,
      reason: 'EMPTY',
      message: 'The scanned QR code is empty. Please scan a valid appointment slip QR code.',
    };
  }

  const expectedOrigin = resolveConfiguredAppOrigin(expectedAppUrl);
  if (!expectedOrigin) {
    return {
      ok: false,
      reason: 'INVALID_APP_URL',
      message:
        'Application URL is not configured, so the QR code cannot be verified. Enter your Appointment ID and Tracking Token manually.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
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

  if (parsed.origin.toLowerCase() !== expectedOrigin) {
    return {
      ok: false,
      reason: 'ORIGIN_MISMATCH',
      message:
        'This QR code belongs to a different website and was rejected for your security. Please scan an official appointment slip QR code.',
    };
  }

  if (parsed.searchParams.has('token') || parsed.searchParams.has('trackingToken')) {
    return {
      ok: false,
      reason: 'TOKEN_IN_QUERY',
      message:
        'This QR code uses an unsupported link format with the token in the URL query. Please enter your Appointment ID and Tracking Token manually.',
    };
  }

  const appointmentId = String(parsed.searchParams.get('trackAppointment') || '')
    .trim()
    .toUpperCase();
  if (!appointmentId) {
    return {
      ok: false,
      reason: 'MISSING_APPOINTMENT_ID',
      message:
        'No Appointment ID was found in this QR code. Please scan an appointment slip QR or enter details manually.',
    };
  }

  const trackingToken = parseTrackingLocationHash(parsed.hash);
  return {
    ok: true,
    appointmentId,
    trackingToken,
    origin: parsed.origin.toLowerCase(),
    isLegacy: !trackingToken,
  };
}
