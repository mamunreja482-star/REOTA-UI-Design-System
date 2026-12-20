/**
 * Single source of truth for Public Appointment Booking OTP verification state.
 * Shared between Step 2 ("Applicant & OTP"), Step 3 ("Date & Slot"), sessionStorage
 * persistence, backend proof validation helpers, and automated tests.
 *
 * SECURITY: Never bypasses OTP. A proof is valid only when:
 *   1. It contains a server-issued bookingToken or slotSessionToken,
 *   2. Its normalized 10-digit Indian mobile matches the current applicant mobile,
 *   3. Its bookingSessionId matches the active booking session, and
 *   4. It has not expired (expiresAtMs > nowMs).
 */

export const PUBLIC_BOOKING_SESSION_KEY = 'mun_pub_apt_session_id';
export const PUBLIC_BOOKING_OTP_PROOF_PREFIX = 'mun_pub_apt_otp_proof:';
export const PUBLIC_BOOKING_DRAFT_PREFIX = 'mun_pub_apt_draft:';

export type PublicOtpGateReason =
  | 'OTP_NOT_REQUIRED'
  | 'VALID'
  | 'NOT_VERIFIED'
  | 'PHONE_CHANGED'
  | 'EXPIRED'
  | 'MISSING_PROOF';

export interface PublicOtpProof {
  bookingSessionId: string;
  mobileVerified: boolean;
  verifiedPhone: string; // normalized 10-digit Indian mobile
  bookingToken: string | null;
  slotSessionToken: string | null;
  verifiedAtMs: number;
  expiresAtMs: number;
  slotSessionExpiresAtMs: number | null;
}

export interface PublicOtpGateEvaluation {
  unlocked: boolean;
  reason: PublicOtpGateReason;
  hasBookingToken: boolean;
  hasSlotSessionToken: boolean;
  normalizedMobile: string;
  normalizedVerifiedPhone: string | null;
  remainingSeconds: number;
  proofExpired: boolean;
  phoneMismatch: boolean;
}

export interface PublicBookingDraft {
  mobile: string;
  customerName?: string;
  fatherOrHusbandName?: string;
  existingCustomerId?: string;
  referenceNumber?: string;
  remarks?: string;
  selectedServiceIds: string[];
  selectedDate: string;
  currentStep?: 1 | 2 | 3 | 4 | 5;
  savedAtMs: number;
}

export function normalizeIndianMobile10(value: unknown): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function isValidIndianMobile10(value: unknown): boolean {
  return /^[6-9]\d{9}$/.test(normalizeIndianMobile10(value));
}

export function evaluatePublicOtpGate(params: {
  otpRequired: boolean;
  slotsRequireOtp: boolean;
  currentMobile: string;
  bookingSessionId: string;
  proof: PublicOtpProof | null;
  lastInvalidationReason?: 'PHONE_CHANGED' | 'EXPIRED' | null;
  nowMs?: number;
}): PublicOtpGateEvaluation {
  const nowMs = params.nowMs ?? Date.now();
  const normalizedMobile = normalizeIndianMobile10(params.currentMobile);
  const needsOtp = Boolean(params.otpRequired || params.slotsRequireOtp);
  const proof = params.proof;

  const hasBookingToken = Boolean(proof?.bookingToken && proof.bookingToken.trim().length >= 16);
  const hasSlotSessionToken = Boolean(
    proof?.slotSessionToken && proof.slotSessionToken.trim().length >= 16
  );
  const normalizedVerifiedPhone = proof?.verifiedPhone
    ? normalizeIndianMobile10(proof.verifiedPhone)
    : null;

  if (!needsOtp) {
    return {
      unlocked: true,
      reason: 'OTP_NOT_REQUIRED',
      hasBookingToken,
      hasSlotSessionToken,
      normalizedMobile,
      normalizedVerifiedPhone,
      remainingSeconds: 0,
      proofExpired: false,
      phoneMismatch: false,
    };
  }

  if (!proof || !proof.mobileVerified) {
    const fallbackReason: PublicOtpGateReason =
      params.lastInvalidationReason === 'EXPIRED'
        ? 'EXPIRED'
        : params.lastInvalidationReason === 'PHONE_CHANGED'
          ? 'PHONE_CHANGED'
          : 'NOT_VERIFIED';
    return {
      unlocked: false,
      reason: fallbackReason,
      hasBookingToken: false,
      hasSlotSessionToken: false,
      normalizedMobile,
      normalizedVerifiedPhone: null,
      remainingSeconds: 0,
      proofExpired: fallbackReason === 'EXPIRED',
      phoneMismatch: fallbackReason === 'PHONE_CHANGED',
    };
  }

  // Must match active booking session
  if (proof.bookingSessionId && params.bookingSessionId && proof.bookingSessionId !== params.bookingSessionId) {
    return {
      unlocked: false,
      reason: 'NOT_VERIFIED',
      hasBookingToken: false,
      hasSlotSessionToken: false,
      normalizedMobile,
      normalizedVerifiedPhone,
      remainingSeconds: 0,
      proofExpired: false,
      phoneMismatch: false,
    };
  }

  // Effective TTL: prefer highest unexpired server-issued token TTL
  const bookingTokenAlive = hasBookingToken && proof.expiresAtMs > nowMs;
  const slotSessionAlive =
    hasSlotSessionToken &&
    (proof.slotSessionExpiresAtMs ? proof.slotSessionExpiresAtMs > nowMs : proof.expiresAtMs > nowMs);

  const hasValidToken = Boolean(
    (params.slotsRequireOtp && (slotSessionAlive || bookingTokenAlive)) ||
      (!params.slotsRequireOtp && bookingTokenAlive)
  );

  const effectiveExpiresAtMs = Math.max(
    bookingTokenAlive ? proof.expiresAtMs : 0,
    slotSessionAlive ? (proof.slotSessionExpiresAtMs ?? proof.expiresAtMs) : 0
  );

  if (!hasBookingToken && !hasSlotSessionToken) {
    return {
      unlocked: false,
      reason: 'MISSING_PROOF',
      hasBookingToken,
      hasSlotSessionToken,
      normalizedMobile,
      normalizedVerifiedPhone,
      remainingSeconds: 0,
      proofExpired: false,
      phoneMismatch: false,
    };
  }

  // Phone check (normalized 10-digit Indian mobile)
  if (!normalizedVerifiedPhone || !normalizedMobile || normalizedVerifiedPhone !== normalizedMobile) {
    return {
      unlocked: false,
      reason: 'PHONE_CHANGED',
      hasBookingToken,
      hasSlotSessionToken,
      normalizedMobile,
      normalizedVerifiedPhone,
      remainingSeconds: 0,
      proofExpired: false,
      phoneMismatch: true,
    };
  }

  if (!hasValidToken || effectiveExpiresAtMs <= nowMs) {
    return {
      unlocked: false,
      reason: 'EXPIRED',
      hasBookingToken,
      hasSlotSessionToken,
      normalizedMobile,
      normalizedVerifiedPhone,
      remainingSeconds: 0,
      proofExpired: true,
      phoneMismatch: false,
    };
  }

  return {
    unlocked: true,
    reason: 'VALID',
    hasBookingToken: bookingTokenAlive,
    hasSlotSessionToken: slotSessionAlive,
    normalizedMobile,
    normalizedVerifiedPhone,
    remainingSeconds: Math.max(1, Math.round((effectiveExpiresAtMs - nowMs) / 1000)),
    proofExpired: false,
    phoneMismatch: false,
  };
}

function getSafeSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore storage access errors (private mode / restricted iframe)
  }
  return null;
}

export function createPublicBookingSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pub_${crypto.randomUUID()}`;
  }
  return `pub_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function loadOrCreatePublicBookingSessionId(storage?: Storage | null): string {
  const store = storage ?? getSafeSessionStorage();
  if (store) {
    try {
      const existing = store.getItem(PUBLIC_BOOKING_SESSION_KEY);
      if (existing && existing.startsWith('pub_') && existing.length >= 12) {
        return existing;
      }
      const created = createPublicBookingSessionId();
      store.setItem(PUBLIC_BOOKING_SESSION_KEY, created);
      return created;
    } catch {
      // Fallback to in-memory session id
    }
  }
  return createPublicBookingSessionId();
}

export function resetPublicBookingSessionId(storage?: Storage | null): string {
  const store = storage ?? getSafeSessionStorage();
  const nextId = createPublicBookingSessionId();
  if (store) {
    try {
      store.setItem(PUBLIC_BOOKING_SESSION_KEY, nextId);
    } catch {
      // Ignore
    }
  }
  return nextId;
}

export function savePublicOtpProof(proof: PublicOtpProof, storage?: Storage | null): void {
  const store = storage ?? getSafeSessionStorage();
  if (!store || !proof.bookingSessionId) return;
  try {
    const normalized: PublicOtpProof = {
      ...proof,
      verifiedPhone: normalizeIndianMobile10(proof.verifiedPhone),
    };
    store.setItem(
      `${PUBLIC_BOOKING_OTP_PROOF_PREFIX}${proof.bookingSessionId}`,
      JSON.stringify(normalized)
    );
  } catch {
    // Ignore quota/access errors
  }
}

export function loadPublicOtpProof(
  bookingSessionId: string,
  nowMs: number = Date.now(),
  storage?: Storage | null
): { proof: PublicOtpProof | null; expired: boolean } {
  const store = storage ?? getSafeSessionStorage();
  if (!store || !bookingSessionId) return { proof: null, expired: false };
  try {
    const raw = store.getItem(`${PUBLIC_BOOKING_OTP_PROOF_PREFIX}${bookingSessionId}`);
    if (!raw) return { proof: null, expired: false };
    const parsed = JSON.parse(raw) as Partial<PublicOtpProof>;
    if (!parsed || typeof parsed !== 'object') {
      return { proof: null, expired: false };
    }
    const verifiedPhone = normalizeIndianMobile10(parsed.verifiedPhone);
    const expiresAtMs = Number(parsed.expiresAtMs || 0);
    const slotSessionExpiresAtMs =
      parsed.slotSessionExpiresAtMs !== null && parsed.slotSessionExpiresAtMs !== undefined
        ? Number(parsed.slotSessionExpiresAtMs)
        : null;
    const maxExpiry = Math.max(expiresAtMs, slotSessionExpiresAtMs || 0);
    if (!verifiedPhone || !parsed.mobileVerified || parsed.bookingSessionId !== bookingSessionId) {
      return { proof: null, expired: false };
    }
    if (!Number.isFinite(maxExpiry) || maxExpiry <= nowMs) {
      store.removeItem(`${PUBLIC_BOOKING_OTP_PROOF_PREFIX}${bookingSessionId}`);
      return { proof: null, expired: true };
    }
    return {
      proof: {
        bookingSessionId,
        mobileVerified: true,
        verifiedPhone,
        bookingToken: typeof parsed.bookingToken === 'string' && parsed.bookingToken.trim() ? parsed.bookingToken.trim() : null,
        slotSessionToken:
          typeof parsed.slotSessionToken === 'string' && parsed.slotSessionToken.trim()
            ? parsed.slotSessionToken.trim()
            : null,
        verifiedAtMs: Number(parsed.verifiedAtMs || nowMs),
        expiresAtMs,
        slotSessionExpiresAtMs,
      },
      expired: false,
    };
  } catch {
    return { proof: null, expired: false };
  }
}

export function clearPublicOtpProof(bookingSessionId: string, storage?: Storage | null): void {
  const store = storage ?? getSafeSessionStorage();
  if (!store || !bookingSessionId) return;
  try {
    store.removeItem(`${PUBLIC_BOOKING_OTP_PROOF_PREFIX}${bookingSessionId}`);
  } catch {
    // Ignore
  }
}

function sanitizeDraftText(value: unknown, maxLen: number): string {
  return typeof value === 'string' ? value.slice(0, maxLen) : '';
}

export function savePublicBookingDraft(
  bookingSessionId: string,
  draft: PublicBookingDraft,
  storage?: Storage | null
): void {
  const store = storage ?? getSafeSessionStorage();
  if (!store || !bookingSessionId) return;
  try {
    // Strictly allowlist draft fields — never persist OTP codes or verification tokens here.
    const cleanDraft: PublicBookingDraft = {
      mobile: normalizeIndianMobile10(draft.mobile),
      customerName: sanitizeDraftText(draft.customerName, 120),
      fatherOrHusbandName: sanitizeDraftText(draft.fatherOrHusbandName, 120),
      existingCustomerId: sanitizeDraftText(draft.existingCustomerId, 64),
      referenceNumber: sanitizeDraftText(draft.referenceNumber, 80),
      remarks: sanitizeDraftText(draft.remarks, 400),
      selectedServiceIds: Array.isArray(draft.selectedServiceIds)
        ? draft.selectedServiceIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        : [],
      selectedDate: typeof draft.selectedDate === 'string' ? draft.selectedDate : '',
      ...(draft.currentStep && [1, 2, 3, 4, 5].includes(draft.currentStep)
        ? { currentStep: draft.currentStep }
        : {}),
      savedAtMs: typeof draft.savedAtMs === 'number' ? draft.savedAtMs : Date.now(),
    };
    store.setItem(
      `${PUBLIC_BOOKING_DRAFT_PREFIX}${bookingSessionId}`,
      JSON.stringify(cleanDraft)
    );
  } catch {
    // Ignore
  }
}

export function loadPublicBookingDraft(
  bookingSessionId: string,
  storage?: Storage | null
): PublicBookingDraft | null {
  const store = storage ?? getSafeSessionStorage();
  if (!store || !bookingSessionId) return null;
  try {
    const raw = store.getItem(`${PUBLIC_BOOKING_DRAFT_PREFIX}${bookingSessionId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PublicBookingDraft>;
    if (!parsed || typeof parsed !== 'object') return null;
    // Drop stale drafts older than 2 hours
    if (typeof parsed.savedAtMs === 'number' && Date.now() - parsed.savedAtMs > 2 * 60 * 60 * 1000) {
      store.removeItem(`${PUBLIC_BOOKING_DRAFT_PREFIX}${bookingSessionId}`);
      return null;
    }
    return {
      mobile: normalizeIndianMobile10(parsed.mobile),
      customerName: sanitizeDraftText(parsed.customerName, 120),
      fatherOrHusbandName: sanitizeDraftText(parsed.fatherOrHusbandName, 120),
      existingCustomerId: sanitizeDraftText(parsed.existingCustomerId, 64),
      referenceNumber: sanitizeDraftText(parsed.referenceNumber, 80),
      remarks: sanitizeDraftText(parsed.remarks, 400),
      selectedServiceIds: Array.isArray(parsed.selectedServiceIds)
        ? parsed.selectedServiceIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        : [],
      selectedDate: typeof parsed.selectedDate === 'string' ? parsed.selectedDate : '',
      ...(parsed.currentStep && [1, 2, 3, 4, 5].includes(parsed.currentStep)
        ? { currentStep: parsed.currentStep }
        : {}),
      savedAtMs: typeof parsed.savedAtMs === 'number' ? parsed.savedAtMs : Date.now(),
    };
  } catch {
    return null;
  }
}

export function clearPublicBookingDraft(bookingSessionId: string, storage?: Storage | null): void {
  const store = storage ?? getSafeSessionStorage();
  if (!store || !bookingSessionId) return;
  try {
    store.removeItem(`${PUBLIC_BOOKING_DRAFT_PREFIX}${bookingSessionId}`);
  } catch {
    // Ignore
  }
}
