import crypto from 'node:crypto';
import { Express, NextFunction, Request, Response } from 'express';
import {
  decryptSensitiveField,
  encryptSensitiveField,
  generateNumericOtp,
  generateToken,
  hashPassword,
  hmacOtp,
  parseCookies,
  redactSensitiveErrorText,
  sanitizeText,
  sha256,
  verifyCsrfTokenPair,
  verifyPassword,
  verifyTimingSafeHex,
} from './crypto.js';
import { getCaptchaConfig, issueSvgCaptcha, verifyServerCaptcha } from './captchaService.js';
import {
  isFast2SmsConfigured,
  isSandboxOtpAllowed,
  sendFast2SmsOtp,
} from './fast2smsService.js';
import { enqueueSmsOutboxRecord } from './smsOutbox.js';
import {
  assertAuthoritativeAuthPersistenceAsync,
  assertRequiredAdminFirestoreWrite,
  consumeAuthChallengeInFirebase,
  consumeOtpChallengeInFirebase,
  findAndRefreshUserByIdentifierFromFirebase,
  FirestorePersistenceError,
  type GlobalDeviceQuotaRecordLike,
  hydratePhase03IntegrationsFromFirebase,
  inspectAuthChallengeInFirebase,
  inspectOtpChallengeInFirebase,
  isAuthoritativeAuthPersistenceAvailable,
  isAuthoritativeFirestoreRequired,
  isFirebaseAdminActive,
  logSafeFirestoreSyncError,
  refreshUserRecordFromFirebase,
  removeAuthChallengeFromFirebase,
  runGlobalDeviceQuotaTransaction,
  syncAuthChallengeToFirebase,
  syncOtpChallengeToFirebase,
  syncSessionRecordToFirebase,
  syncUserRecordToFirebase,
  type VerifiedFirestoreUserProfile,
  verifyActiveSessionInFirebase,
} from './firebaseAdminDb.js';
import {
  getRuntimeEnvironment,
  isEphemeralDevAuthAllowed,
} from './runtimeEnv.js';
import {
  commitDomainToFirestore,
  recordDirectWriteInActiveContext,
  type StoreBundle,
  withOperationLock,
} from './firestoreRepo.js';
import { MAX_REMEMBER_ME_MS, SecurityStore } from './securityStore.js';
import { Phase03Store } from './phase03Store.js';
import { Phase08Store } from './phase08/phase08Store.js';
import {
  DEVICE_BINDING_COOKIE,
  generateRandomDeviceId,
  parsePrivacyDeviceMetadata,
  resolveBoundDeviceMetadata,
  signDeviceBindingToken,
  verifyDeviceBindingToken,
} from './phase08/phase08Crypto.js';
import {
  AuthChallenge,
  AuthChallengeStage,
  ModuleKey,
  OtpChallenge,
  PermissionType,
  ServerSession,
  ServerUser,
} from './types.js';
import {
  isPredictableDefaultPasswordFormat,
  validateStrongPassword,
} from '../shared/passwordPolicy.js';
import type { RateLimitPolicyScope } from './rateLimiter.js';

export interface AuthedRequest extends Request {
  authUser?: ServerUser;
  authSession?: ServerSession;
}

export type ResolvedSessionResult =
  | {
      ok: true;
      user: ServerUser;
      session: ServerSession;
      rawToken: string;
      source: 'bearer' | 'cookie';
      cookies: Record<string, string>;
    }
  | {
      ok: false;
      status: number;
      message: string;
      hasCookieToken: boolean;
      hasBearerToken: boolean;
    };

export interface AuthRoutesDeps {
  app: Express;
  store: SecurityStore;
  phase03Store: Phase03Store;
  phase08Store: Phase08Store;
  authRateLimiter: (req: Request, res: Response, next: NextFunction) => void;
  authRateLimitFor?: (
    scope: RateLimitPolicyScope
  ) => (req: Request, res: Response, next: NextFunction) => void;
  requireAuth: (req: AuthedRequest, res: Response, next: NextFunction) => void;
  resolveSessionFromRequest: (req: Request) => ResolvedSessionResult;
  requirePermission: (
    mod: ModuleKey,
    perm: PermissionType
  ) => (req: AuthedRequest, res: Response, next: NextFunction) => void;
  evaluateMutationOrigin?: (req: Request) => {
    allowed: boolean;
    code?: string;
    rejectionReason?: string;
    reason?: string;
  };
  validateMutationOrigin?: (req: Request) => string | null;
  setSessionCookies: (res: Response, rawToken: string, csrfToken: string, maxAgeMs: number) => void;
  clearSessionCookies: (res: Response) => void;
  getClientIp: (req: Request) => string;
  getDeviceInfo: (req: Request) => string;
  apiSuccess: (res: Response, data: unknown, message?: string, status?: number) => Response;
  apiError: (
    res: Response,
    message: string,
    status?: number,
    errors?: Record<string, string[]>
  ) => Response;
  validateStrongPassword: (password: unknown) => string | null;
  persistSecurityState?: () => void;
  persistRuntimeState?: () => void;
  getRuntimeMeta?: () => {
    bootId: string;
    revision: number;
    cold: boolean;
    purgedAt: string | null;
    savedAt: string | null;
  };
  verifyFirebaseToken?: (
    idToken: string
  ) => Promise<{ uid: string; email?: string; emailVerified: boolean; authTime?: number } | null>;
  fetchFirestoreUserDoc?: (
    uid: string,
    idToken: string
  ) => Promise<VerifiedFirestoreUserProfile | null>;
  verifyRemoteSession?: (
    tokenHash: string,
    userId: string
  ) => Promise<{
    checked: boolean;
    valid: boolean;
    reason?: string;
    remoteRole?: ServerUser['role'];
    remoteStatus?: ServerUser['status'];
    remotePasswordChangedAt?: string;
    remoteUpdatedAt?: string;
    remoteMustChangePassword?: boolean;
    remotePasswordMigrationRequired?: boolean;
    remoteIsFirstLogin?: boolean;
    remotePasswordChanged?: boolean;
    remotePasswordHash?: string;
    remotePasswordAlgo?: string;
    remotePasswordHistory?: string[];
    remoteActiveSessionId?: string;
    remoteSessionVersion?: number;
  }>;
  syncUserPasswordHistory?: (user: ServerUser) => void;
}

const CHALLENGE_TTL_MS = 15 * 60_000;
const DUMMY_BCRYPT_HASH = hashPassword('MunDummyTimingGuard#2026!');

function maskMobileNumber(mobile?: string | null): string {
  const clean = typeof mobile === 'string' ? mobile.trim() : '';
  if (!clean) return 'Not configured';
  return clean.replace(/.(?=.{4})/g, '*');
}

function formatSafeAuthErrorDetail(err: unknown): string {
  if (!(err instanceof Error)) return 'Unexpected runtime error';
  const msg = redactSensitiveErrorText(err).replace(/[\r\n]+/g, ' ').trim();
  const code =
    'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const raw = code ? `${code}: ${msg}` : msg || err.name;
  // Never expose filesystem paths, env secrets, or long stack fragments to clients
  return raw.replace(/\/[^\s]+/g, '[path]').slice(0, 140) || 'Unexpected runtime error';
}

export function registerAuthRoutes(deps: AuthRoutesDeps): void {
  const {
    app,
    store,
    phase03Store,
    phase08Store,
    authRateLimiter,
    authRateLimitFor,
    requireAuth,
    resolveSessionFromRequest,
    requirePermission,
    evaluateMutationOrigin,
    validateMutationOrigin,
    setSessionCookies,
    clearSessionCookies,
    getClientIp,
    getDeviceInfo,
    apiSuccess,
    apiError,
    validateStrongPassword,
    persistSecurityState,
    persistRuntimeState,
    getRuntimeMeta,
    verifyRemoteSession: customVerifyRemoteSession,
    syncUserPasswordHistory,
  } = deps;
  const verifyRemoteSess = customVerifyRemoteSession ?? verifyActiveSessionInFirebase;
  const mergeUserHistoryLocal = (u: ServerUser, remoteHist?: string[]) => {
    const existingList = phase08Store.passwordHistory.get(u.userId) ?? [];
    const userHist = Array.isArray(u.passwordHistory) ? u.passwordHistory : [];
    const merged: string[] = [];
    for (const h of [...(Array.isArray(remoteHist) ? remoteHist : []), ...userHist, ...existingList]) {
      if (typeof h === 'string' && h.trim() && !merged.includes(h)) {
        merged.push(h);
      }
    }
    if (u.passwordHash && !merged.includes(u.passwordHash)) {
      merged.unshift(u.passwordHash);
    }
    if (merged.length > 0) {
      const capped = merged.slice(0, phase08Store.settings.passwordHistoryCount);
      phase08Store.passwordHistory.set(u.userId, capped);
      u.passwordHistory = [...capped];
    }
    syncUserPasswordHistory?.(u);
  };
  const rateLimit = (scope: RateLimitPolicyScope) =>
    authRateLimitFor ? authRateLimitFor(scope) : authRateLimiter;

  const respondWithAuthServerError = (
    req: Request,
    res: Response,
    context: string,
    fallbackMessage: string,
    err: unknown
  ) => {
    const errorName = err instanceof Error ? err.name : 'UnknownError';
    const errorCode =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    const errorMessage = redactSensitiveErrorText(err);
    const safeStack = err instanceof Error && err.stack ? redactSensitiveErrorText(err.stack) : undefined;
    const safeUrl = redactSensitiveErrorText(req.originalUrl);
    console.error(`[${context}] ${req.method} ${safeUrl}`, {
      errorName,
      errorCode: errorCode || undefined,
      errorMessage,
      stack: safeStack,
    });
    if (!res.headersSent) {
      if (err instanceof FirestorePersistenceError) {
        return apiError(res, `${fallbackMessage}. Please retry shortly.`, err.statusCode, {
          code: [err.code],
        });
      }
      const safeDetail = formatSafeAuthErrorDetail(err);
      return apiError(res, `${fallbackMessage} (${safeDetail})`, 500);
    }
    return undefined;
  };

  const respondWithPersistenceError = (
    res: Response,
    context: string,
    err: unknown,
    fallbackMessage: string
  ) => {
    console.error(`[${context}]`, redactSensitiveErrorText(err));
    const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
    const code =
      err instanceof FirestorePersistenceError && err.code
        ? err.code
        : 'AUTH_PERSISTENCE_UNAVAILABLE';
    return apiError(res, fallbackMessage, status, { code: [code] });
  };

  const resolveRequiredStageCode = (
    stage: AuthChallengeStage
  ): 'CAPTCHA_REQUIRED' | 'OTP_REQUIRED' | 'TOTP_REQUIRED' | 'STEP_OUT_OF_ORDER' => {
    if (stage === 'CAPTCHA') return 'CAPTCHA_REQUIRED';
    if (stage === 'SMS_OTP') return 'OTP_REQUIRED';
    if (stage === 'TOTP') return 'TOTP_REQUIRED';
    return 'STEP_OUT_OF_ORDER';
  };

  const getVerifiedDeviceCookieHash = (req: Request): string | undefined => {
    const reqCookies = parseCookies(req.headers.cookie);
    const verified = verifyDeviceBindingToken(reqCookies[DEVICE_BINDING_COOKIE]);
    if (!verified) return undefined;
    return sha256(typeof verified === 'string' ? verified : String(reqCookies[DEVICE_BINDING_COOKIE] || ''));
  };

  const sealChallengeToken = (prefix: 'ch1' | 'ch2' | 'ch3', payload: Record<string, unknown>): string => {
    const sealed = Buffer.from(encryptSensitiveField(JSON.stringify(payload))).toString('base64url');
    return `${prefix}.${sealed}`;
  };

  const appendDeviceBindingCookie = (req: Request, res: Response, deviceId: string): void => {
    const xfProto = req.headers['x-forwarded-proto'];
    const forwardedHttps =
      typeof xfProto === 'string' && xfProto.split(',')[0].trim().toLowerCase() === 'https';
    const isHttps = Boolean(req.secure || forwardedHttps || process.env.NODE_ENV === 'production');
    const sameSite = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
    const signed = signDeviceBindingToken(deviceId);
    const cookieStr = `${DEVICE_BINDING_COOKIE}=${encodeURIComponent(signed)}; HttpOnly; ${sameSite}; Path=/; Max-Age=31536000`;
    res.append('Set-Cookie', cookieStr);
  };

  const loadValidChallenge = async (
    challengeId: unknown,
    expectedStage: AuthChallengeStage,
    req: Request,
    res: Response
  ): Promise<AuthChallenge | null> => {
    const id = String(challengeId || '').trim();
    if (!id) {
      apiError(res, 'Authentication challenge ID is required.', 422, {
        code: [resolveRequiredStageCode(expectedStage)],
      });
      return null;
    }
    if (
      store.revokedTokenHashes.has(sha256(`ch1-used:${id}`)) ||
      store.revokedTokenHashes.has(sha256(`ch2-used:${id}`)) ||
      store.revokedTokenHashes.has(sha256(`ch3-used:${id}`))
    ) {
      apiError(
        res,
        'Authentication challenge has already been verified or superseded. Restart login from Step 1.',
        403,
        { code: ['STEP_OUT_OF_ORDER'] }
      );
      return null;
    }
    const cloudChallenge = await inspectAuthChallengeInFirebase(id);
    if (cloudChallenge.checked && cloudChallenge.consumed) {
      store.revokedTokenHashes.add(sha256(`ch1-used:${id}`));
      store.revokedTokenHashes.add(sha256(`ch2-used:${id}`));
      store.revokedTokenHashes.add(sha256(`ch3-used:${id}`));
      store.authChallenges.delete(id);
      apiError(
        res,
        'Authentication challenge has already been verified or superseded. Restart login from Step 1.',
        403,
        { code: ['STEP_OUT_OF_ORDER'] }
      );
      return null;
    }

    let challenge = store.authChallenges.get(id);
    if (cloudChallenge.checked && cloudChallenge.challenge) {
      if (!challenge) {
        challenge = { ...cloudChallenge.challenge };
        store.authChallenges.set(id, challenge);
      } else {
        challenge.otpAttempts = Math.max(
          challenge.otpAttempts,
          Number(cloudChallenge.challenge.otpAttempts || 0)
        );
        challenge.totpAttempts = Math.max(
          challenge.totpAttempts,
          Number(cloudChallenge.challenge.totpAttempts || 0)
        );
      }
    }
    if (!challenge && (id.startsWith('ch1.') || id.startsWith('ch2.') || id.startsWith('ch3.'))) {
      // Fail closed when authoritative Firestore persistence is required for OTP challenges
      // so attempt counters cannot reset to 0 on fallback reconstruction.
      if (id.startsWith('ch2.') && isAuthoritativeFirestoreRequired() && !cloudChallenge.checked) {
        apiError(
          res,
          'Authentication verification service is temporarily unavailable. Please retry.',
          503,
          { code: ['AUTH_PERSISTENCE_UNAVAILABLE'] }
        );
        return null;
      }
      try {
        const rawEnc = Buffer.from(id.slice(4), 'base64url').toString('utf8');
        const parsed = JSON.parse(decryptSensitiveField(rawEnc)) as {
          u?: string;
          rm?: boolean;
          ua?: string;
          db?: string;
          c?: number;
          e?: number;
          s?: AuthChallengeStage;
          cv?: number;
          ov?: number;
          oid?: string;
          oh?: string;
          oa?: number;
          oe?: number;
          or?: number;
          ds?: 'DELIVERED' | 'SANDBOX' | 'FAILED';
          ts?: string;
        };
        const derivedStage: AuthChallengeStage = id.startsWith('ch1.')
          ? 'CAPTCHA'
          : id.startsWith('ch2.')
            ? 'SMS_OTP'
            : 'TOTP';
        // Reject prefix-swapped challenge tokens
        if (parsed.s && parsed.s !== derivedStage) {
          apiError(res, 'Authentication session expired or invalid. Restart login from Step 1.', 401, {
            code: ['STEP_OUT_OF_ORDER'],
          });
          return null;
        }
        const stage = parsed.s || derivedStage;
        if (parsed.u && parsed.ua && parsed.c && parsed.e && parsed.e > Date.now()) {
          challenge = {
            id,
            userId: parsed.u,
            stage,
            rememberMe: Boolean(parsed.rm),
            ipAddress: getClientIp(req),
            userAgentHash: parsed.ua,
            deviceCookieHash: typeof parsed.db === 'string' && parsed.db ? parsed.db : undefined,
            captchaVerifiedAt: parsed.cv,
            otpSaltId: parsed.oid,
            otpHash: parsed.oh,
            otpExpiresAt: parsed.oe,
            otpResendAvailableAt: parsed.or,
            otpDeliveryStatus: parsed.ds,
            otpVerifiedAt: parsed.ov,
            otpAttempts:
              typeof parsed.oa === 'number' && Number.isFinite(parsed.oa)
                ? Math.max(0, Math.trunc(parsed.oa))
                : 0,
            otpMaxAttempts: 5,
            totpAttempts: 0,
            totpMaxAttempts: 5,
            createdAt: parsed.c,
            expiresAt: parsed.e,
          };
          // Restore pending first-time TOTP setup secret across serverless cold starts if not yet enrolled
          if (parsed.ts) {
            const targetUser = store.findUserByUserId(parsed.u);
            if (targetUser && !targetUser.totpEnabled && !targetUser.totpSecretEncrypted) {
              targetUser.totpSecretEncrypted = parsed.ts;
            }
          }
          store.authChallenges.set(id, challenge);
        }
      } catch {
        challenge = undefined;
      }
    }
    if (!challenge) {
      apiError(res, 'Authentication session expired or invalid. Restart login from Step 1.', 401, {
        code: ['STEP_OUT_OF_ORDER'],
      });
      return null;
    }
    if (challenge.expiresAt <= Date.now()) {
      store.authChallenges.delete(id);
      await removeAuthChallengeFromFirebase(id).catch((err) => {
        logSafeFirestoreSyncError(`auth_challenges delete ${id}`, err);
      });
      apiError(res, 'Authentication challenge timed out. Restart login from Step 1.', 401, {
        code: ['STEP_OUT_OF_ORDER'],
      });
      return null;
    }
    if (challenge.stage !== expectedStage) {
      store.addSecurityLog({
        actorUserId: challenge.userId,
        eventType: 'UNAUTHORIZED_ACCESS',
        result: 'BLOCKED',
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        summary: `Blocked out-of-order auth step attempt: expected ${challenge.stage}, tried ${expectedStage}.`,
      });
      apiError(
        res,
        `Sequential security violation: current required step is ${challenge.stage}.`,
        403,
        { code: [resolveRequiredStageCode(challenge.stage)] }
      );
      return null;
    }
    const uaHash = sha256(getDeviceInfo(req));
    if (challenge.userAgentHash !== uaHash) {
      store.addSecurityLog({
        actorUserId: challenge.userId,
        eventType: 'UNAUTHORIZED_ACCESS',
        result: 'BLOCKED',
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        summary: 'Blocked auth challenge reuse from mismatched browser/client User-Agent.',
      });
      apiError(res, 'Client device signature mismatch. Restart sign-in.', 403, {
        code: ['STEP_OUT_OF_ORDER'],
      });
      return null;
    }
    const currentDeviceCookieHash = getVerifiedDeviceCookieHash(req);
    if (
      challenge.deviceCookieHash &&
      currentDeviceCookieHash &&
      challenge.deviceCookieHash !== currentDeviceCookieHash
    ) {
      store.addSecurityLog({
        actorUserId: challenge.userId,
        eventType: 'UNAUTHORIZED_ACCESS',
        result: 'BLOCKED',
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        summary: 'Blocked auth challenge reuse from mismatched bound device cookie.',
      });
      apiError(res, 'Client device signature mismatch. Restart sign-in.', 403, {
        code: ['STEP_OUT_OF_ORDER'],
      });
      return null;
    }
    return challenge;
  };

  // Auth Capabilities Config
  app.get('/api/auth/config', async (_req, res) => {
    await hydratePhase03IntegrationsFromFirebase(phase03Store);
    const captcha = getCaptchaConfig();
    const smsCfg = phase03Store.getSmsGatewayConfig();
    return apiSuccess(res, {
      authMode: '4-layer-sequential',
      runtimeEnvironment: getRuntimeEnvironment(),
      ephemeralDevAuthAllowed: isEphemeralDevAuthAllowed(),
      authPersistenceRequired: isAuthoritativeFirestoreRequired(),
      authPersistenceAvailable: isAuthoritativeAuthPersistenceAvailable(),
      firebaseAuthRemoved: true,
      totpRemoved: true,
      step1RouteRemoved: true,
      captchaProvider: captcha.provider,
      captchaSiteKey: captcha.siteKey,
      fast2smsConfigured: isFast2SmsConfigured(smsCfg),
      fast2smsRoute: smsCfg.route,
      fast2smsTemplateConfigured: Boolean(smsCfg.dltTemplateId),
      sandboxOtpAllowed: isSandboxOtpAllowed(),
      firebasePersistenceActive: isFirebaseAdminActive(),
    });
  });

  // CAPTCHA Challenge Generator
  app.get('/api/auth/captcha', rateLimit('captcha_fetch'), (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      const captchaConfig = getCaptchaConfig();
      if (captchaConfig.misconfigured) {
        return apiError(
          res,
          captchaConfig.configError || 'CAPTCHA provider configuration is incomplete.',
          503
        );
      }
      const svgChallenge = captchaConfig.provider === 'svg' ? issueSvgCaptcha(store) : null;
      return apiSuccess(res, {
        provider: captchaConfig.provider,
        siteKey: captchaConfig.siteKey,
        challengeId: svgChallenge?.captchaId ?? null,
        svg: svgChallenge?.svg ?? null,
        questionHint:
          svgChallenge?.questionHint ??
          (captchaConfig.provider === 'turnstile'
            ? 'Complete Cloudflare Turnstile verification'
            : 'Complete Google reCAPTCHA verification'),
      });
    } catch (err) {
      return respondWithAuthServerError(_req, res, 'captcha', 'Failed to generate CAPTCHA challenge', err);
    }
  });

  // Disable legacy shortcut login endpoint cleanly
  app.post('/api/auth/login', rateLimit('auth_login'), (_req, res) => {
    return apiError(
      res,
      'Legacy single-step login endpoint is disabled. Use sequential 4-layer authentication.',
      410
    );
  });

  // =========================================================================
  // LAYER 1: USER ID + PASSWORD VERIFICATION
  // =========================================================================
  app.post('/api/auth/login-credentials', rateLimit('auth_login_credentials'), async (req, res) => {
    try {
      await assertAuthoritativeAuthPersistenceAsync('login credentials');
      const { userId, password, rememberMe } = req.body ?? {};
      const rawIdentifier = typeof userId === 'string' ? sanitizeText(userId) : '';
      const cleanPassword = typeof password === 'string' ? password.trim() : '';

      if (!rawIdentifier || !cleanPassword) {
        return apiError(res, 'User ID and Password are required.', 422, {
          ...(!rawIdentifier ? { userId: ['User ID is required.'] } : {}),
          ...(!cleanPassword ? { password: ['Password is required.'] } : {}),
        });
      }

      const user = await findAndRefreshUserByIdentifierFromFirebase(store, rawIdentifier);

      store.pruneExpiredSecurityState();

      // Prevent User ID enumeration while still applying constant-time bcrypt work
      if (!user) {
        verifyPassword(cleanPassword, DUMMY_BCRYPT_HASH);
        store.addSecurityLog({
          actorUserId: rawIdentifier,
          eventType: 'LOGIN_FAILED',
          result: 'FAILURE',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: 'Step 1 credentials failed for unknown User ID.',
        });
        return apiError(res, 'Invalid User ID or password.', 401, {
          code: ['INVALID_CREDENTIALS'],
        });
      }

      if (store.clearExpiredLock(user)) {
        persistSecurityState?.();
      }

      if (user.lockedUntil && user.lockedUntil > Date.now()) {
        // Perform constant-time bcrypt work to prevent lock timing oracle (SL-30)
        verifyPassword(cleanPassword, user.passwordHash || DUMMY_BCRYPT_HASH);
        const remainingMin = Math.ceil((user.lockedUntil - Date.now()) / 60_000);
        store.addSecurityLog({
          actorUserId: user.userId,
          eventType: 'LOGIN_FAILED',
          result: 'BLOCKED',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: `Blocked Step 1 attempt while account locked (${remainingMin}m remaining).`,
        });
        return apiError(
          res,
          'Account is temporarily locked due to failed login attempts. Try again later or use password reset.',
          423,
          { code: ['ACCOUNT_LOCKED'] }
        );
      }

      if (
        phase03Store.maintenanceSettings.maintenanceMode &&
        !store.isMasterAdminUser(user) &&
        !store.hasPermission(user, 'settings', 'EDIT')
      ) {
        return apiError(
          res,
          phase03Store.maintenanceSettings.maintenanceMessage ||
            'System is in Maintenance Mode. Only Admin sign-in is permitted.',
          503
        );
      }

      if (user.status !== 'ACTIVE') {
        // Always run constant-time password verification BEFORE revealing account status (SL-30)
        const nonActivePwdMatches =
          typeof user.passwordHash === 'string' && user.passwordHash.trim().length > 0
            ? verifyPassword(cleanPassword, user.passwordHash)
            : (verifyPassword(cleanPassword, DUMMY_BCRYPT_HASH), false);
        store.addSecurityLog({
          actorUserId: user.userId,
          eventType: 'LOGIN_FAILED',
          result: 'BLOCKED',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: `Blocked Step 1 login attempt for account status: ${user.status}.`,
        });
        if (!nonActivePwdMatches) {
          return apiError(res, 'Invalid User ID or password.', 401, {
            code: ['INVALID_CREDENTIALS'],
          });
        }
        return apiError(
          res,
          'Unable to sign in to this account. Contact an Administrator if assistance is needed.',
          403,
          { code: ['ACCOUNT_UNAVAILABLE'] }
        );
      }

      if (typeof user.passwordHash !== 'string' || user.passwordHash.trim().length === 0) {
        verifyPassword(cleanPassword, DUMMY_BCRYPT_HASH);
        console.error('[Auth Step 1 Error] Missing or invalid passwordHash on user record:', user.userId);
        return apiError(res, 'Invalid User ID or password.', 401, {
          code: ['INVALID_CREDENTIALS'],
        });
      }

      const localPasswordMatches = verifyPassword(cleanPassword, user.passwordHash);
      const prevUserBeforeStep1 = structuredClone(user);

      if (!localPasswordMatches) {
        const currentFailed =
          typeof user.failedLoginAttempts === 'number' && Number.isFinite(user.failedLoginAttempts)
            ? user.failedLoginAttempts
            : 0;
        user.failedLoginAttempts = currentFailed + 1;
        user.lastFailedLoginAt = new Date().toISOString();
        const shouldLock = user.failedLoginAttempts >= store.maxFailedAttempts;
        if (shouldLock) {
          user.lockedUntil = Date.now() + store.lockDurationMs;
          store.addSecurityLog({
            actorUserId: user.userId,
            eventType: 'ACCOUNT_LOCKED',
            result: 'BLOCKED',
            ipAddress: getClientIp(req),
            deviceInfo: getDeviceInfo(req),
            summary: `Account automatically locked after ${user.failedLoginAttempts} consecutive failed attempts.`,
          });
          phase08Store.raiseSecurityAlert({
            category: 'ACCOUNT_LOCKOUT',
            severity: 'HIGH',
            title: `Account Locked: ${user.userId}`,
            description: `Account ${user.userId} locked automatically after ${user.failedLoginAttempts} failed logins from ${getClientIp(req)}.`,
            relatedUserId: user.userId,
          });
        } else {
          store.addSecurityLog({
            actorUserId: user.userId,
            eventType: 'LOGIN_FAILED',
            result: 'FAILURE',
            ipAddress: getClientIp(req),
            deviceInfo: getDeviceInfo(req),
            summary: `Step 1 invalid password (${user.failedLoginAttempts}/${store.maxFailedAttempts}).`,
          });
          if (user.failedLoginAttempts >= 3) {
            phase08Store.raiseSecurityAlert({
              category: 'MULTIPLE_FAILED_LOGINS',
              severity: 'MEDIUM',
              title: `Multiple Failed Logins (${user.failedLoginAttempts}): ${user.userId}`,
              description: `${user.failedLoginAttempts} failed password attempts detected for ${user.userId} (${getClientIp(req)}).`,
              relatedUserId: user.userId,
            });
          }
        }
        try {
          await assertRequiredAdminFirestoreWrite(`auth_users/${user.userId} failed-attempt`, () =>
            syncUserRecordToFirebase(user)
          );
        } catch (err) {
          Object.assign(user, prevUserBeforeStep1);
          return respondWithPersistenceError(
            res,
            'Auth Step 1 Persistence Error',
            err,
            'Authentication service is temporarily unavailable. Please retry shortly.'
          );
        }
        persistSecurityState?.();
        return apiError(
          res,
          shouldLock
            ? 'Account is temporarily locked due to failed login attempts. Try again later or use password reset.'
            : 'Invalid User ID or password.',
          shouldLock ? 423 : 401,
          { code: [shouldLock ? 'ACCOUNT_LOCKED' : 'INVALID_CREDENTIALS'] }
        );
      }

      // Valid Step 1 credentials -> reset failed counters & upgrade legacy scrypt hashes cleanly
      const prevPwdHistory = [...(phase08Store.passwordHistory.get(user.userId) ?? [])];
      user.failedLoginAttempts = 0;
      user.lockedUntil = null;
      user.lastFailedLoginAt = null;
      if (user.passwordHash.startsWith('scrypt$')) {
        try {
          user.passwordHash = hashPassword(cleanPassword);
          user.passwordAlgo = 'bcrypt-12';
          user.updatedAt = new Date().toISOString();
        } catch (rehashErr) {
          console.error('[Auth Step 1 Rehash Warning]', redactSensitiveErrorText(rehashErr));
        }
      }

      const now = Date.now();
      const userAgentHash = sha256(getDeviceInfo(req));
      const deviceCookieHash = getVerifiedDeviceCookieHash(req);
      const sealedStep1 = Buffer.from(
        encryptSensitiveField(
          JSON.stringify({
            r: generateToken(8),
            u: user.userId,
            s: 'CAPTCHA',
            rm: Boolean(rememberMe),
            ua: userAgentHash,
            ...(deviceCookieHash ? { db: deviceCookieHash } : {}),
            c: now,
            e: now + CHALLENGE_TTL_MS,
          })
        )
      ).toString('base64url');
      const challengeId = `ch1.${sealedStep1}`;
      const challenge: AuthChallenge = {
        id: challengeId,
        userId: user.userId,
        stage: 'CAPTCHA',
        rememberMe: Boolean(rememberMe),
        ipAddress: getClientIp(req),
        userAgentHash,
        ...(deviceCookieHash ? { deviceCookieHash } : {}),
        otpAttempts: 0,
        otpMaxAttempts: 5,
        totpAttempts: 0,
        totpMaxAttempts: 5,
        createdAt: now,
        expiresAt: now + CHALLENGE_TTL_MS,
      };
      store.authChallenges.set(challengeId, challenge);
      try {
        await assertRequiredAdminFirestoreWrite(`login-credentials ${user.userId}`, () =>
          Promise.all([syncUserRecordToFirebase(user), syncAuthChallengeToFirebase(challenge)])
        );
        recordDirectWriteInActiveContext('auth_users', user.userId);
      } catch (err) {
        Object.assign(user, prevUserBeforeStep1);
        if (prevPwdHistory.length > 0) {
          phase08Store.passwordHistory.set(user.userId, prevPwdHistory);
        } else {
          phase08Store.passwordHistory.delete(user.userId);
        }
        store.authChallenges.delete(challengeId);
        return respondWithPersistenceError(
          res,
          'Auth Step 1 Challenge Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
      }
      persistSecurityState?.();

      const captchaCfg = getCaptchaConfig();
      const svgChallenge = issueSvgCaptcha(store);

      return apiSuccess(
        res,
        {
          challengeId,
          nextStep: 'CAPTCHA',
          userId: user.userId,
          captcha: {
            provider: captchaCfg.provider,
            siteKey: captchaCfg.siteKey,
            challengeId: svgChallenge.captchaId,
            svg: svgChallenge.svg,
            questionHint: svgChallenge.questionHint,
          },
        },
        'Step 1 verified. Complete Step 2 CAPTCHA verification.'
      );
    } catch (err) {
      console.error('[Auth Step 1 Error]', redactSensitiveErrorText(err));
      if (!res.headersSent) {
        if (err instanceof FirestorePersistenceError) {
          return apiError(
            res,
            'Authentication service is temporarily unavailable. Please retry shortly.',
            err.statusCode,
            { code: [err.code] }
          );
        }
        return apiError(
          res,
          'Internal server error while verifying account credentials. Please retry.',
          500
        );
      }
    }
  });

  // =========================================================================
  // LAYER 2: CAPTCHA VERIFICATION -> TRIGGERS STEP 3 FAST2SMS OTP
  // =========================================================================
  app.post('/api/auth/verify-captcha', rateLimit('auth_captcha_verify'), async (req, res) => {
    try {
      const { challengeId, captchaId, captchaAnswer, captchaToken } = req.body ?? {};
      const challenge = await loadValidChallenge(challengeId, 'CAPTCHA', req, res);
      if (!challenge) return;

      const user =
        (await refreshUserRecordFromFirebase(store, challenge.userId)) ||
        store.findUserByUserId(challenge.userId);
      if (!user || user.status !== 'ACTIVE') {
        return apiError(res, 'User account is unavailable.', 403);
      }

      const captchaCheck = await verifyServerCaptcha({
        store,
        captchaId,
        captchaAnswer,
        captchaToken,
        remoteIp: getClientIp(req),
      });

      if (!captchaCheck.valid) {
        store.addSecurityLog({
          actorUserId: user.userId,
          eventType: 'CAPTCHA_FAILED',
          result: 'FAILURE',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: `Step 2 CAPTCHA failed: ${captchaCheck.reason}`,
        });
        const freshCaptcha = issueSvgCaptcha(store);
        const captchaMsg = captchaCheck.reason || 'Invalid or expired CAPTCHA.';
        return res.status(422).json({
          success: false,
          code: 'CAPTCHA_REQUIRED',
          error: { code: 'CAPTCHA_REQUIRED', message: captchaMsg },
          message: captchaMsg,
          data: {
            captcha: {
              provider: getCaptchaConfig().provider,
              siteKey: getCaptchaConfig().siteKey,
              challengeId: freshCaptcha.captchaId,
              svg: freshCaptcha.svg,
              questionHint: freshCaptcha.questionHint,
            },
          },
          meta: { timestamp: new Date().toISOString() },
        });
      }

      // Hourly OTP send rate enforcement
      const oneHourAgo = Date.now() - 3600_000;
      const recentSends = (phase08Store.otpResendWindows.get(user.userId) ?? []).filter(
        (ts) => ts > oneHourAgo
      );
      if (recentSends.length >= phase08Store.settings.otpMaxResendsPerHour) {
        const freshCaptcha = issueSvgCaptcha(store);
        const limitMsg = 'Hourly OTP dispatch limit reached. Try again later.';
        return res.status(429).json({
          success: false,
          code: 'OTP_RATE_LIMITED',
          error: { code: 'OTP_RATE_LIMITED', message: limitMsg },
          message: limitMsg,
          data: {
            captcha: {
              provider: getCaptchaConfig().provider,
              siteKey: getCaptchaConfig().siteKey,
              challengeId: freshCaptcha.captchaId,
              svg: freshCaptcha.svg,
              questionHint: freshCaptcha.questionHint,
            },
          },
          meta: { timestamp: new Date().toISOString() },
        });
      }

      const cleanMobile = String(user.mobile || '').trim();
      if (!cleanMobile) {
        return apiError(
          res,
          'No registered mobile number is configured on this account. Contact an Administrator.',
          422
        );
      }

      await hydratePhase03IntegrationsFromFirebase(phase03Store);
      const otp = generateNumericOtp(6);
      const smsResult = await sendFast2SmsOtp({
        mobile: cleanMobile,
        otp,
        userId: user.userId,
        purpose: user.role === 'CUSTOMER' ? 'PORTAL_LOGIN_OTP' : 'LOGIN_OTP',
        runtimeConfig: phase03Store.getSmsGatewayConfig(),
      });

      const devMeta = parsePrivacyDeviceMetadata(
        req.headers['user-agent'],
        req.headers['x-device-name'] as string | undefined
      );

      if (!smsResult.sent) {
        phase08Store.recordOtpLog({
          challengeId: challenge.id,
          userId: user.userId,
          purpose: 'LOGIN_OTP',
          channel: 'SMS',
          maskedTarget: maskMobileNumber(cleanMobile),
          providerConfigured: smsResult.providerConfigured,
          deliveryStatus: 'FAILED',
          deliveryDetail: smsResult.detail,
          attemptsUsed: 0,
          outcome: 'PENDING',
          ipAddress: getClientIp(req),
          deviceId: devMeta.deviceId,
          verifiedAt: null,
        });
        const freshCaptcha = issueSvgCaptcha(store);
        return res.status(424).json({
          success: false,
          message: smsResult.detail || 'Failed to send Fast2SMS OTP.',
          data: {
            captcha: {
              provider: getCaptchaConfig().provider,
              siteKey: getCaptchaConfig().siteKey,
              challengeId: freshCaptcha.captchaId,
              svg: freshCaptcha.svg,
              questionHint: freshCaptcha.questionHint,
            },
          },
          meta: { timestamp: new Date().toISOString() },
        });
      }

      recentSends.push(Date.now());
      phase08Store.otpResendWindows.set(user.userId, recentSends);

      const now = Date.now();
      const otpSaltId = challenge.otpSaltId || challenge.id;
      challenge.captchaVerifiedAt = now;
      challenge.stage = 'SMS_OTP';
      challenge.otpSaltId = otpSaltId;
      challenge.otpHash = hmacOtp(otp, otpSaltId);
      challenge.otpAttempts = 0;
      challenge.otpExpiresAt = now + store.otpTtlMs;
      challenge.otpResendAvailableAt = now + store.otpResendCooldownMs;
      challenge.otpDeliveryStatus = smsResult.sandboxMode ? 'SANDBOX' : 'DELIVERED';

      const ch2Id = sealChallengeToken('ch2', {
        r: generateToken(6),
        u: challenge.userId,
        rm: challenge.rememberMe,
        ua: challenge.userAgentHash,
        ...(challenge.deviceCookieHash ? { db: challenge.deviceCookieHash } : {}),
        c: challenge.createdAt,
        e: challenge.expiresAt,
        s: 'SMS_OTP',
        cv: now,
        oid: otpSaltId,
        oh: challenge.otpHash,
        oa: 0,
        oe: challenge.otpExpiresAt,
        or: challenge.otpResendAvailableAt,
        ds: challenge.otpDeliveryStatus,
      });
      const prevChallengeSnap = structuredClone(challenge);
      const ch1UsedHash = sha256(`ch1-used:${prevChallengeSnap.id}`);
      const prevHadCh1Used = store.revokedTokenHashes.has(ch1UsedHash);
      const nextChallenge: AuthChallenge = { ...challenge, id: ch2Id };

      store.revokedTokenHashes.add(ch1UsedHash);
      store.authChallenges.delete(prevChallengeSnap.id);
      store.authChallenges.set(ch2Id, nextChallenge);
      try {
        await assertRequiredAdminFirestoreWrite(`auth_challenges/${ch2Id}`, async () => {
          await consumeAuthChallengeInFirebase(prevChallengeSnap.id);
          await syncAuthChallengeToFirebase(nextChallenge);
        });
      } catch (err) {
        store.authChallenges.delete(ch2Id);
        store.authChallenges.set(prevChallengeSnap.id, prevChallengeSnap);
        if (!prevHadCh1Used) store.revokedTokenHashes.delete(ch1UsedHash);
        Object.assign(challenge, prevChallengeSnap);
        return respondWithPersistenceError(
          res,
          'Auth Step 2 Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
      }

      phase08Store.recordOtpLog({
        challengeId: ch2Id,
        userId: user.userId,
        purpose: 'LOGIN_OTP',
        channel: 'SMS',
        maskedTarget: maskMobileNumber(user.mobile),
        providerConfigured: smsResult.providerConfigured,
        deliveryStatus:
          !smsResult.sandboxMode && smsResult.providerConfigured ? 'DELIVERED' : 'NOT_CONFIGURED',
        deliveryDetail: smsResult.detail,
        attemptsUsed: 0,
        outcome: 'PENDING',
        ipAddress: getClientIp(req),
        deviceId: devMeta.deviceId,
        verifiedAt: null,
      });

      // Never log OTP plaintext
      store.addSecurityLog({
        actorUserId: user.userId,
        eventType: 'OTP_SENT',
        result: 'SUCCESS',
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        summary: `Step 2 CAPTCHA passed; Step 3 Fast2SMS OTP dispatched to ${maskMobileNumber(user.mobile)}.`,
      });

      return apiSuccess(
        res,
        {
          challengeId: ch2Id,
          nextStep: 'SMS_OTP',
          maskedMobile: maskMobileNumber(user.mobile),
          expiresInSeconds: Math.floor(store.otpTtlMs / 1000),
          resendCooldownSeconds: Math.floor(store.otpResendCooldownMs / 1000),
          providerConfigured: smsResult.providerConfigured,
          deliveryStatus: nextChallenge.otpDeliveryStatus,
          deliveryDetail: smsResult.detail,
          ...(smsResult.sandboxMode && isSandboxOtpAllowed()
            ? { sandboxOtpPreview: smsResult.sandboxOtpPreview }
            : {}),
        },
        'OTP sent to your registered mobile number'
      );
    } catch (err) {
      respondWithAuthServerError(
        req,
        res,
        'Auth Step 2 Error',
        'Server error during CAPTCHA & OTP dispatch. Please retry',
        err
      );
    }
  });

  // =========================================================================
  // LAYER 3: RESEND & VERIFY FAST2SMS OTP -> ADVANCES TO STEP 4 TOTP
  // =========================================================================
  const handleResendChallengeOtp = async (req: Request, res: Response) => {
    try {
      const { challengeId, channel } = req.body ?? {};
      const rawId = String(challengeId ?? '');
      const isLoginChallenge =
        store.authChallenges.has(rawId) || rawId.startsWith('ch2.');

      if (isLoginChallenge) {
        const authChallenge = await loadValidChallenge(rawId, 'SMS_OTP', req, res);
        if (!authChallenge) return;
        if (authChallenge.otpResendAvailableAt && authChallenge.otpResendAvailableAt > Date.now()) {
          const waitSec = Math.ceil((authChallenge.otpResendAvailableAt - Date.now()) / 1000);
          return apiError(res, `Please wait ${waitSec}s before requesting another OTP.`, 429);
        }
        const user =
          (await refreshUserRecordFromFirebase(store, authChallenge.userId)) ||
          store.findUserByUserId(authChallenge.userId);
        if (!user) return apiError(res, 'User account not found.', 404);
        const cleanMobile = String(user.mobile || '').trim();
        if (!cleanMobile) {
          return apiError(
            res,
            'No registered mobile number is configured on this account. Contact an Administrator.',
            422
          );
        }

        const oneHourAgo = Date.now() - 3600_000;
        const recentSends = (phase08Store.otpResendWindows.get(user.userId) ?? []).filter(
          (ts) => ts > oneHourAgo
        );
        if (recentSends.length >= phase08Store.settings.otpMaxResendsPerHour) {
          return apiError(res, 'Hourly OTP resend limit reached. Try again later.', 429);
        }

        await hydratePhase03IntegrationsFromFirebase(phase03Store);
        const newOtp = generateNumericOtp(6);
        const smsResult = await sendFast2SmsOtp({
          mobile: cleanMobile,
          otp: newOtp,
          userId: user.userId,
          purpose: user.role === 'CUSTOMER' ? 'PORTAL_LOGIN_OTP' : 'LOGIN_OTP',
          runtimeConfig: phase03Store.getSmsGatewayConfig(),
        });
        if (!smsResult.sent) {
          return apiError(res, smsResult.detail || 'Fast2SMS failed to resend OTP.', 502);
        }

        const prevChallengeSnap = structuredClone(authChallenge);
        const prevRevokedHash = sha256(`ch2-used:${authChallenge.id}`);
        const prevHadRevoked = store.revokedTokenHashes.has(prevRevokedHash);
        const prevCooldown = store.otpStep1Cooldowns.get(user.userId);

        const otpSentAt = Date.now();
        recentSends.push(otpSentAt);
        phase08Store.otpResendWindows.set(user.userId, recentSends);
        if (store.otpResendCooldownMs > 0) {
          store.otpStep1Cooldowns.set(user.userId, otpSentAt + store.otpResendCooldownMs);
        }

        // Burn superseded challenge token to prevent old OTP replay across workers
        store.revokedTokenHashes.add(prevRevokedHash);
        store.authChallenges.delete(authChallenge.id);

        const now = otpSentAt;
        const otpSaltId = authChallenge.otpSaltId || authChallenge.id;
        authChallenge.otpSaltId = otpSaltId;
        authChallenge.otpHash = hmacOtp(newOtp, otpSaltId);
        authChallenge.otpAttempts = 0;
        authChallenge.otpExpiresAt = now + store.otpTtlMs;
        authChallenge.otpResendAvailableAt = now + store.otpResendCooldownMs;
        authChallenge.otpDeliveryStatus = smsResult.sandboxMode ? 'SANDBOX' : 'DELIVERED';

        const updatedCh2Id = sealChallengeToken('ch2', {
          r: generateToken(6),
          u: authChallenge.userId,
          rm: authChallenge.rememberMe,
          ua: authChallenge.userAgentHash,
          ...(authChallenge.deviceCookieHash ? { db: authChallenge.deviceCookieHash } : {}),
          c: authChallenge.createdAt,
          e: authChallenge.expiresAt,
          s: 'SMS_OTP',
          cv: authChallenge.captchaVerifiedAt || now,
          oid: otpSaltId,
          oh: authChallenge.otpHash,
          oa: 0,
          oe: authChallenge.otpExpiresAt,
          or: authChallenge.otpResendAvailableAt,
          ds: authChallenge.otpDeliveryStatus,
        });
        const updatedChallenge: AuthChallenge = { ...authChallenge, id: updatedCh2Id };
        store.authChallenges.set(updatedCh2Id, updatedChallenge);
        try {
          await assertRequiredAdminFirestoreWrite(`auth_challenges resend ${updatedCh2Id}`, async () => {
            await consumeAuthChallengeInFirebase(prevChallengeSnap.id);
            await syncAuthChallengeToFirebase(updatedChallenge);
          });
        } catch (err) {
          store.authChallenges.delete(updatedCh2Id);
          store.authChallenges.set(prevChallengeSnap.id, prevChallengeSnap);
          if (!prevHadRevoked) store.revokedTokenHashes.delete(prevRevokedHash);
          if (prevCooldown !== undefined) {
            store.otpStep1Cooldowns.set(user.userId, prevCooldown);
          } else {
            store.otpStep1Cooldowns.delete(user.userId);
          }
          return respondWithPersistenceError(
            res,
            'Auth Resend OTP Persistence Error',
            err,
            'Authentication service is temporarily unavailable. Please retry shortly.'
          );
        }

        store.addSecurityLog({
          actorUserId: user.userId,
          eventType: 'OTP_SENT',
          result: 'SUCCESS',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: 'Step 3 Fast2SMS OTP resent cleanly.',
        });

        return apiSuccess(
          res,
          {
            challengeId: updatedCh2Id,
            maskedMobile: maskMobileNumber(cleanMobile),
            expiresInSeconds: Math.floor(store.otpTtlMs / 1000),
            resendCooldownSeconds: Math.floor(store.otpResendCooldownMs / 1000),
            providerConfigured: smsResult.providerConfigured,
            deliveryStatus: updatedChallenge.otpDeliveryStatus,
            deliveryDetail: smsResult.detail,
            ...(smsResult.sandboxMode && isSandboxOtpAllowed()
              ? { sandboxOtpPreview: smsResult.sandboxOtpPreview }
              : {}),
          },
          'New SMS OTP dispatched.'
        );
      }

      // Support non-login OTP challenges (MOBILE_VERIFICATION / PASSWORD_RESET)
      const rawNonLoginId = String(challengeId ?? '').trim();
      const cloudNonLoginOtp = await inspectOtpChallengeInFirebase(rawNonLoginId);
      if (cloudNonLoginOtp.checked && cloudNonLoginOtp.consumed) {
        store.revokedTokenHashes.add(sha256(`fp-used:${rawNonLoginId}`));
        store.otpChallenges.delete(rawNonLoginId);
        return apiError(res, 'Password reset challenge has already been used. Request a new OTP.', 400);
      }
      let existing = store.otpChallenges.get(rawNonLoginId);
      if (!existing && cloudNonLoginOtp.checked && cloudNonLoginOtp.challenge) {
        existing = { ...cloudNonLoginOtp.challenge };
        store.otpChallenges.set(rawNonLoginId, existing);
      }
      if (!existing && rawNonLoginId.startsWith('fp1.')) {
        if (store.revokedTokenHashes.has(sha256(`fp-used:${rawNonLoginId}`))) {
          return apiError(res, 'Password reset challenge has already been used. Request a new OTP.', 400);
        }
        try {
          const rawEnc = Buffer.from(rawNonLoginId.slice(4), 'base64url').toString('utf8');
          const parsed = JSON.parse(decryptSensitiveField(rawEnc)) as {
            d?: number;
            k?: string;
            u?: string;
            t?: string;
            oh?: string;
            r?: number;
            e?: number;
          };
          if (parsed.d === 1) {
            return apiError(res, 'OTP challenge expired or invalid.', 400);
          }
          if (parsed.k && parsed.u && parsed.t && parsed.oh && parsed.e && parsed.e > Date.now()) {
            existing = {
              id: rawNonLoginId,
              target: parsed.t,
              purpose: 'PASSWORD_RESET',
              otpHash: parsed.oh,
              attempts: 0,
              maxAttempts: 5,
              resendAvailableAt: parsed.r ?? 0,
              expiresAt: parsed.e,
              verified: false,
              userId: parsed.u,
            };
            store.otpChallenges.set(rawNonLoginId, existing);
          }
        } catch {
          existing = undefined;
        }
      }
      if (!existing) {
        return apiError(res, 'OTP challenge expired or invalid.', 400);
      }
      if (existing.expiresAt <= Date.now()) {
        store.otpChallenges.delete(existing.id);
        return apiError(res, 'OTP challenge expired. Request a fresh OTP.', 400);
      }
      if (existing.resendAvailableAt > Date.now()) {
        const waitSec = Math.ceil((existing.resendAvailableAt - Date.now()) / 1000);
        return apiError(res, `Please wait ${waitSec}s before requesting another OTP.`, 429);
      }

      const windowKey = existing.userId || existing.target;
      const oneHourAgo = Date.now() - 3600_000;
      const recentSends = (phase08Store.otpResendWindows.get(windowKey) ?? []).filter(
        (ts) => ts > oneHourAgo
      );
      if (recentSends.length >= phase08Store.settings.otpMaxResendsPerHour) {
        return apiError(res, 'Hourly OTP resend limit reached. Try again later.', 429);
      }

      await hydratePhase03IntegrationsFromFirebase(phase03Store);
      const newOtp = generateNumericOtp(6);
      const smsResult = await sendFast2SmsOtp({
        mobile: existing.target,
        otp: newOtp,
        userId: existing.userId,
        purpose: 'LOGIN_OTP',
        runtimeConfig: phase03Store.getSmsGatewayConfig(),
      });
      if (!smsResult.sent) {
        return apiError(res, smsResult.detail || 'Fast2SMS failed to resend OTP.', 502);
      }

      recentSends.push(Date.now());
      phase08Store.otpResendWindows.set(windowKey, recentSends);

      const now = Date.now();
      let nextChallengeId = existing.id;
      const prevExistingSnap = structuredClone(existing);
      const fpUsedHash = sha256(`fp-used:${existing.id}`);
      const prevHadFpUsed = store.revokedTokenHashes.has(fpUsedHash);

      if (existing.purpose === 'PASSWORD_RESET' && existing.id.startsWith('fp1.')) {
        const otpSaltKey = generateToken(16);
        const expiresAt = now + store.otpTtlMs;
        const resendAvailableAt = now + store.otpResendCooldownMs;
        const nextHash = hmacOtp(newOtp, otpSaltKey);
        const sealedReset = Buffer.from(
          encryptSensitiveField(
            JSON.stringify({
              k: otpSaltKey,
              u: existing.userId,
              t: existing.target,
              oh: nextHash,
              r: resendAvailableAt,
              e: expiresAt,
            })
          )
        ).toString('base64url');
        nextChallengeId = `fp1.${sealedReset}`;
        const rotatedRecord: OtpChallenge = {
          ...existing,
          id: nextChallengeId,
          otpHash: nextHash,
          attempts: 0,
          expiresAt,
          resendAvailableAt,
          channel: (channel ? String(channel).toUpperCase() : existing.channel || 'SMS') as 'SMS',
        };
        store.revokedTokenHashes.add(fpUsedHash);
        store.otpChallenges.delete(existing.id);
        store.otpChallenges.set(nextChallengeId, rotatedRecord);
        try {
          await assertRequiredAdminFirestoreWrite(`otp_challenges resend ${nextChallengeId}`, async () => {
            await consumeOtpChallengeInFirebase(prevExistingSnap.id, 400);
            await syncOtpChallengeToFirebase(rotatedRecord);
          });
        } catch (err) {
          store.otpChallenges.delete(nextChallengeId);
          store.otpChallenges.set(prevExistingSnap.id, prevExistingSnap);
          if (!prevHadFpUsed) store.revokedTokenHashes.delete(fpUsedHash);
          return respondWithPersistenceError(
            res,
            'Auth Resend OTP Persistence Error',
            err,
            'Authentication service is temporarily unavailable. Please retry shortly.'
          );
        }
        persistSecurityState?.();
      } else {
        existing.otpHash = hmacOtp(newOtp, existing.id);
        existing.attempts = 0;
        existing.expiresAt = now + store.otpTtlMs;
        existing.resendAvailableAt = now + store.otpResendCooldownMs;
        existing.channel = (channel ? String(channel).toUpperCase() : existing.channel || 'SMS') as 'SMS';
        try {
          await assertRequiredAdminFirestoreWrite(`otp_challenges/${existing.id}`, () =>
            syncOtpChallengeToFirebase(existing)
          );
        } catch (err) {
          Object.assign(existing, prevExistingSnap);
          return respondWithPersistenceError(
            res,
            'Auth Resend OTP Persistence Error',
            err,
            'Authentication service is temporarily unavailable. Please retry shortly.'
          );
        }
      }

      store.addSecurityLog({
        actorUserId: existing.userId ?? existing.target,
        eventType: 'OTP_SENT',
        result: 'SUCCESS',
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        summary: `Resent ${existing.purpose} OTP challenge via Fast2SMS.`,
      });

      return apiSuccess(
        res,
        {
          challengeId: nextChallengeId,
          maskedMobile: maskMobileNumber(existing.target),
          channel: existing.channel || 'SMS',
          deliveryStatus: smsResult.sandboxMode ? 'SANDBOX' : 'DELIVERED',
          deliveryDetail: smsResult.detail,
          resendCooldownSeconds: Math.floor(store.otpResendCooldownMs / 1000),
          providerConfigured: smsResult.providerConfigured,
          ...(smsResult.sandboxMode && isSandboxOtpAllowed()
            ? { sandboxOtpPreview: smsResult.sandboxOtpPreview }
            : {}),
        },
        'New OTP dispatched.'
      );
    } catch (err) {
      respondWithAuthServerError(
        req,
        res,
        'Auth Resend OTP Error',
        'Server error while resending OTP. Please retry',
        err
      );
    }
  };

  app.post('/api/auth/send-otp', rateLimit('auth_otp_send'), handleResendChallengeOtp);
  app.post('/api/auth/resend-otp', rateLimit('auth_otp_send'), handleResendChallengeOtp);

  app.post('/api/auth/verify-sms-otp', rateLimit('auth_otp_verify'), async (req, res) => {
    try {
      const { challengeId, otp } = req.body ?? {};
      const challenge = await loadValidChallenge(challengeId, 'SMS_OTP', req, res);
      if (!challenge) return;

      const cleanOtp = String(otp || '').replace(/\s+/g, '');
      if (!/^\d{6}$/.test(cleanOtp)) {
        return apiError(res, 'Enter the valid 6-digit SMS OTP.', 422, {
          code: ['OTP_REQUIRED'],
        });
      }

      const otpLog = phase08Store.otpLogs.find((l) => l.challengeId === challenge.id);
      if (challenge.otpVerifiedAt) {
        return apiError(res, 'SMS OTP has already been verified.', 400, {
          code: ['STEP_OUT_OF_ORDER'],
        });
      }
      if (!challenge.otpExpiresAt || challenge.otpExpiresAt <= Date.now()) {
        if (otpLog) otpLog.outcome = 'EXPIRED';
        return apiError(res, 'SMS OTP has expired. Request a new code.', 400, {
          code: ['OTP_EXPIRED'],
        });
      }
      if (challenge.otpAttempts >= challenge.otpMaxAttempts) {
        if (otpLog) otpLog.outcome = 'LOCKED';
        return apiError(res, 'Maximum OTP verification attempts exceeded.', 429, {
          code: ['OTP_MAX_ATTEMPTS'],
        });
      }

      const prevChallengeSnap = structuredClone(challenge);
      challenge.otpAttempts += 1;
      if (otpLog) otpLog.attemptsUsed = challenge.otpAttempts;

      const expectedHash = challenge.otpHash || '';
      const candidateHash = hmacOtp(cleanOtp, challenge.otpSaltId || challenge.id);
      if (!verifyTimingSafeHex(candidateHash, expectedHash)) {
        if (otpLog) {
          otpLog.outcome =
            challenge.otpAttempts >= challenge.otpMaxAttempts ? 'LOCKED' : 'FAILED';
        }
        try {
          await assertRequiredAdminFirestoreWrite(`auth_challenges/${challenge.id}`, () =>
            syncAuthChallengeToFirebase(challenge)
          );
        } catch (err) {
          Object.assign(challenge, prevChallengeSnap);
          return respondWithPersistenceError(
            res,
            'Auth Step 3 OTP Attempt Persistence Error',
            err,
            'Authentication service is temporarily unavailable. Please retry shortly.'
          );
        }
        store.addSecurityLog({
          actorUserId: challenge.userId,
          eventType: 'OTP_FAILED',
          result: 'FAILURE',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: `Step 3 SMS OTP failed (${challenge.otpAttempts}/${challenge.otpMaxAttempts}).`,
        });
        return apiError(
          res,
          `Invalid SMS OTP. ${Math.max(0, challenge.otpMaxAttempts - challenge.otpAttempts)} attempt(s) remaining.`,
          401,
          { code: ['OTP_INVALID'] }
        );
      }

      const user =
        (await refreshUserRecordFromFirebase(store, challenge.userId)) ||
        store.findUserByUserId(challenge.userId);
      if (!user || user.status !== 'ACTIVE') {
        return apiError(res, 'User account is unavailable.', 403);
      }

      const prevUserSnap = structuredClone(user);
      const ch2UsedHash = sha256(`ch2-used:${challenge.id}`);

      challenge.otpVerifiedAt = Date.now();
      challenge.otpHash = undefined; // Replay protection: burn OTP hash immediately
      challenge.stage = 'SMS_OTP';
      store.revokedTokenHashes.add(ch2UsedHash);
      store.authChallenges.delete(challenge.id);
      if (otpLog) {
        otpLog.outcome = 'VERIFIED';
        otpLog.verifiedAt = new Date().toISOString();
      }

      // Atomic device tracking, global 3-device quota & Master Admin approval policy
      const reqCookies = parseCookies(req.headers.cookie);
      const rawDeviceCookie = reqCookies[DEVICE_BINDING_COOKIE];
      const devMeta = resolveBoundDeviceMetadata(
        req.headers['user-agent'],
        req.headers['x-device-name'] as string | undefined,
        rawDeviceCookie
      );
      const prevDevicesSnap = Array.from(phase08Store.registeredDevices.entries()).map(
        ([k, d]) => [k, structuredClone(d)] as const
      );
      const prevAuditAlertsSnap = phase08Store.snapshotAuditAndAlerts();
      const prevSecurityLogsSnap = structuredClone(store.securityLogs);
      const clientIpForDevice = getClientIp(req);
      const deviceInfoForLog = getDeviceInfo(req);

      const regOutcome = await withOperationLock('phase08_global_device_quota', async () => {
        const txOutcome = await runGlobalDeviceQuotaTransaction({
          label: `verify-sms-otp device quota (${devMeta.deviceId})`,
          registeredDevicesMap: phase08Store.registeredDevices as unknown as Map<
            string,
            GlobalDeviceQuotaRecordLike
          >,
          mutate: () => {
            phase08Store.restoreAuditAndAlerts(prevAuditAlertsSnap);
            store.securityLogs.splice(
              0,
              store.securityLogs.length,
              ...structuredClone(prevSecurityLogsSnap)
            );
            const result = phase08Store.registerOrTouchDevice({
              userId: user.userId,
              userRole: user.role,
              deviceId: devMeta.deviceId,
              deviceName: devMeta.deviceName,
              browserInfo: devMeta.browserInfo,
              osInfo: devMeta.osInfo,
              ipAddress: clientIpForDevice,
              trustIfFirst: true,
            });
            const blockedRevoked =
              result.device.verificationStatus === 'REVOKED' ||
              result.device.verificationStatus === 'SUSPICIOUS';
            if (blockedRevoked) {
              return { result, shouldPersist: false };
            }
            return {
              result,
              shouldPersist: true,
              securityLogs: [],
            };
          },
        });
        const bundle = app.locals.storeBundle as StoreBundle | undefined;
        if (
          !txOutcome.usedFirestoreTx &&
          bundle &&
          isFirebaseAdminActive() &&
          txOutcome.result.device.verificationStatus !== 'REVOKED' &&
          txOutcome.result.device.verificationStatus !== 'SUSPICIOUS'
        ) {
          await assertRequiredAdminFirestoreWrite(
            `verify-sms-otp device quota (${txOutcome.result.device.deviceId})`,
            () => commitDomainToFirestore('phase08', bundle)
          );
        }
        return txOutcome.result;
      }).catch((err: unknown) => {
        phase08Store.registeredDevices.clear();
        prevDevicesSnap.forEach(([k, d]) => phase08Store.registeredDevices.set(k, structuredClone(d)));
        phase08Store.restoreAuditAndAlerts(prevAuditAlertsSnap);
        store.securityLogs.splice(
          0,
          store.securityLogs.length,
          ...structuredClone(prevSecurityLogsSnap)
        );
        Object.assign(user, prevUserSnap);
        Object.assign(challenge, prevChallengeSnap);
        respondWithPersistenceError(
          res,
          'Auth Step 3 Device Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
        return null;
      });
      if (!regOutcome) return;
      const { device } = regOutcome;

      if (device.verificationStatus === 'REVOKED' || device.verificationStatus === 'SUSPICIOUS') {
        phase08Store.registeredDevices.clear();
        prevDevicesSnap.forEach(([k, d]) => phase08Store.registeredDevices.set(k, structuredClone(d)));
        phase08Store.restoreAuditAndAlerts(prevAuditAlertsSnap);
        store.securityLogs.splice(
          0,
          store.securityLogs.length,
          ...structuredClone(prevSecurityLogsSnap)
        );
        Object.assign(user, prevUserSnap);
        Object.assign(challenge, prevChallengeSnap);
        return apiError(
          res,
          `Device ${device.deviceId} is marked ${device.verificationStatus}. Contact Master Admin to restore device access.`,
          403
        );
      }

      const prevSessionsSnap = new Map(
        Array.from(store.sessions.entries()).map(([k, s]) => [k, structuredClone(s)])
      );
      const prevCooldown = store.otpStep1Cooldowns.get(user.userId);

      // Enforce strict single-session login per user (including ADMIN / MC2627110001):
      // revoke ALL previous active sessions and token hashes before issuing the new session.
      const prevRevokedTokenHashes = new Set(store.revokedTokenHashes);
      const evictedSessions: ServerSession[] = [];
      const activeUserSessions = Array.from(store.sessions.values())
        .filter((s) => s.userId === user.userId && s.status === 'ACTIVE')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const oldSession of activeUserSessions) {
        oldSession.status = 'REVOKED';
        oldSession.revokedReason = 'LOGGED_IN_ELSEWHERE';
        store.revokedTokenHashes.add(oldSession.tokenHash);
        evictedSessions.push(oldSession);
      }

      // Issue brand-new cryptographically secure Session ID + self-hydrating sealed token
      const sessionId = generateToken(12);
      const csrfToken = generateToken(24);
      const nextSessionVersion = (typeof user.sessionVersion === 'number' ? user.sessionVersion : 0) + 1;
      user.sessionVersion = nextSessionVersion;
      user.activeSessionId = sessionId;
      const ttl = challenge.rememberMe
        ? Math.min(store.rememberMeTtlMs, MAX_REMEMBER_ME_MS)
        : store.sessionTtlMs;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = nowMs + ttl;
      const reauthenticatedUntil = nowMs + 10 * 60_000;
      const rawToken = sealChallengeToken('sess1' as never, {
        r: generateToken(6),
        sid: sessionId,
        sv: nextSessionVersion,
        u: user.userId,
        role: user.role,
        rm: Boolean(challenge.rememberMe),
        di: device.deviceId,
        ca: nowIso,
        ea: expiresAt,
        mea: expiresAt,
        ra: reauthenticatedUntil,
        mcp: Boolean(user.mustChangePassword || user.passwordMigrationRequired),
        pca: user.passwordChangedAt,
      }).replace(/^ch3\.|^ch2\.|^ch1\./, 'sess1.');

      const session: ServerSession = {
        id: sessionId,
        tokenHash: sha256(rawToken),
        userId: user.userId,
        role: user.role,
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        deviceId: device.deviceId,
        lastActiveAt: nowIso,
        rememberMe: Boolean(challenge.rememberMe),
        maxAllowedExpiresAt: expiresAt,
        reauthenticatedUntil,
        status: 'ACTIVE',
        createdAt: nowIso,
        expiresAt,
      };

      store.sessions.set(session.tokenHash, session);
      store.otpStep1Cooldowns.delete(user.userId);

      try {
        await assertRequiredAdminFirestoreWrite(`verify-sms-otp session ${session.id}`, async () => {
          await consumeAuthChallengeInFirebase(prevChallengeSnap.id);
          await Promise.all([
            syncUserRecordToFirebase(user, { syncSessionState: true }),
            syncSessionRecordToFirebase(session),
            ...evictedSessions.map((s) => syncSessionRecordToFirebase(s)),
          ]);
        });
      } catch (err) {
        Object.assign(user, prevUserSnap);
        store.sessions.clear();
        prevSessionsSnap.forEach((s, k) => store.sessions.set(k, s));
        store.revokedTokenHashes.clear();
        prevRevokedTokenHashes.forEach((h) => store.revokedTokenHashes.add(h));
        if (prevCooldown !== undefined) store.otpStep1Cooldowns.set(user.userId, prevCooldown);
        return respondWithPersistenceError(
          res,
          'Auth Step 3 Session Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
      }

      persistSecurityState?.();
      setSessionCookies(res, rawToken, csrfToken, ttl);
      appendDeviceBindingCookie(req, res, device.deviceId);

      for (const oldSession of evictedSessions) {
        store.addSecurityLog({
          actorUserId: user.userId,
          eventType: 'SESSION_REVOKED',
          result: 'SUCCESS',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: `Session ${oldSession.id} revoked automatically because user logged in on another device/session (${session.id}).`,
        });
      }

      store.addSecurityLog({
        actorUserId: user.userId,
        eventType: 'LOGIN_SUCCESS',
        result: 'SUCCESS',
        ipAddress: session.ipAddress,
        deviceInfo: session.deviceInfo,
        summary: `3-Layer authenticated ${user.role} session started (${session.id}, SMS OTP) on ${device.deviceId}.`,
      });
      store.addSecurityLog({
        actorUserId: user.userId,
        eventType: 'SESSION_CREATED',
        result: 'SUCCESS',
        ipAddress: session.ipAddress,
        deviceInfo: session.deviceInfo,
        summary: `HTTP-only session ${session.id} created (Remember Me: ${session.rememberMe ? 'Yes' : 'No'}).`,
      });
      phase08Store.recordBeforeAfterAudit({
        userId: user.userId,
        userRole: user.role,
        actionType: 'LOGIN_3LAYER_SESSION_STARTED',
        module: 'authentication',
        recordId: session.id,
        beforeValues: null,
        afterValues: {
          sessionId: session.id,
          deviceId: device.deviceId,
          deviceStatus: device.verificationStatus,
          authLayers: ['CREDENTIALS', 'CAPTCHA', 'FAST2SMS_SMS_OTP'],
          rememberMe: session.rememberMe,
        },
        ipAddress: session.ipAddress,
        deviceInfo: session.deviceInfo,
        actionResult: 'SUCCESS',
      });

      return apiSuccess(
        res,
        {
          user: store.sanitizePublicUser(user, true),
          permissions: store.getEffectivePermissions(user),
          csrfToken,
          accessToken: rawToken,
          passwordExpired: phase08Store.isPasswordExpired(user),
          device: {
            deviceId: device.deviceId,
            deviceName: device.deviceName,
            browserInfo: device.browserInfo,
            osInfo: device.osInfo,
            verificationStatus: device.verificationStatus,
          },
          session: {
            id: session.id,
            createdAt: session.createdAt,
            expiresAt: new Date(expiresAt).toISOString(),
            maxAllowedExpiresAt: new Date(session.maxAllowedExpiresAt).toISOString(),
            rememberMe: Boolean(challenge.rememberMe),
            rememberMeMaxMinutes: 240,
            reauthenticated: Boolean(
              session.reauthenticatedUntil && session.reauthenticatedUntil > Date.now()
            ),
          },
        },
        'Sign-in successful'
      );
    } catch (err) {
      respondWithAuthServerError(
        req,
        res,
        'Auth Step 3 Error',
        'Server error during SMS OTP verification. Please retry',
        err
      );
    }
  });

  // =========================================================================
  // LEGACY LAYER 4 GOOGLE AUTHENTICATOR (TOTP) PERMANENTLY REMOVED (410 Gone)
  // =========================================================================
  app.post('/api/auth/verify-totp', rateLimit('auth_totp_verify'), (_req, res) => {
    return apiError(
      res,
      'Google Authenticator (TOTP) verification has been permanently removed. Sign in using 3-layer authentication (Password -> CAPTCHA -> Fast2SMS OTP).',
      410,
      { code: ['TOTP_REMOVED'] }
    );
  });

  // =========================================================================
  // NON-LOGIN OTP VERIFICATION (MOBILE_VERIFICATION / SENSITIVE_ACTION ONLY)
  // =========================================================================
  app.post('/api/auth/verify-otp', rateLimit('auth_otp_verify'), async (req, res) => {
    const { challengeId, otp } = req.body ?? {};
    if (!challengeId || !otp) {
      return apiError(res, 'Challenge ID and verification code are required.', 422);
    }

    const rawChallengeId = String(challengeId).trim();
    const cloudOtp = await inspectOtpChallengeInFirebase(rawChallengeId).catch(() => null);
    if (cloudOtp?.checked && cloudOtp.consumed) {
      store.otpChallenges.delete(rawChallengeId);
      return apiError(res, 'OTP challenge already used.', 400);
    }

    let challenge = store.otpChallenges.get(rawChallengeId);
    if (cloudOtp?.checked && cloudOtp.challenge) {
      if (!challenge) {
        challenge = { ...cloudOtp.challenge };
        store.otpChallenges.set(rawChallengeId, challenge);
      } else {
        challenge.attempts = Math.max(
          challenge.attempts,
          Number(cloudOtp.challenge.attempts || 0)
        );
        if (cloudOtp.challenge.verified) {
          challenge.verified = true;
        }
      }
    }
    if (!challenge) {
      return apiError(res, 'OTP challenge not found or expired.', 400);
    }

    if (challenge.purpose === 'LOGIN_OTP') {
      return apiError(
        res,
        'SMS OTP alone cannot start a login session. Use sequential 4-layer routes.',
        403
      );
    }

    if (challenge.verified) {
      return apiError(res, 'OTP challenge already used.', 400);
    }
    if (challenge.expiresAt <= Date.now()) {
      return apiError(res, 'Verification challenge has expired. Request a new code.', 400);
    }
    if (challenge.attempts >= challenge.maxAttempts) {
      return apiError(res, 'Maximum verification attempts exceeded.', 429);
    }

    const prevChallengeSnap = structuredClone(challenge);
    challenge.attempts += 1;
    const expected = hmacOtp(String(otp).trim(), challenge.id);
    if (!verifyTimingSafeHex(expected, challenge.otpHash)) {
      try {
        await assertRequiredAdminFirestoreWrite(`otp_challenges/${challenge.id}`, () =>
          syncOtpChallengeToFirebase(challenge)
        );
      } catch (err) {
        Object.assign(challenge, prevChallengeSnap);
        return respondWithPersistenceError(
          res,
          'Auth OTP Attempt Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
      }
      return apiError(
        res,
        `Invalid OTP. ${challenge.maxAttempts - challenge.attempts} attempt(s) remaining.`,
        401
      );
    }

    challenge.verified = true;
    if (challenge.purpose === 'SENSITIVE_ACTION') {
      store.otpChallenges.delete(challenge.id);
      try {
        await assertRequiredAdminFirestoreWrite(`otp_challenges consume ${challenge.id}`, () =>
          consumeOtpChallengeInFirebase(challenge.id, 400)
        );
      } catch (err) {
        store.otpChallenges.set(prevChallengeSnap.id, prevChallengeSnap);
        return respondWithPersistenceError(
          res,
          'Auth OTP Verification Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
      }
      return apiSuccess(
        res,
        { verified: true, purpose: 'SENSITIVE_ACTION' },
        'Sensitive action step-up OTP verified.'
      );
    }

    try {
      await assertRequiredAdminFirestoreWrite(`otp_challenges/${challenge.id}`, () =>
        syncOtpChallengeToFirebase(challenge)
      );
    } catch (err) {
      Object.assign(challenge, prevChallengeSnap);
      return respondWithPersistenceError(
        res,
        'Auth OTP Verification Persistence Error',
        err,
        'Authentication service is temporarily unavailable. Please retry shortly.'
      );
    }

    if (challenge.purpose === 'MOBILE_VERIFICATION') {
      return apiSuccess(
        res,
        {
          mobileVerified: true,
          verificationToken: challenge.id,
        },
        'Mobile number verified via OTP.'
      );
    }

    return apiSuccess(res, { verified: true }, 'OTP verified.');
  });

  const mobileOtpCooldowns = new Map<string, number>();

  app.post('/api/auth/mobile-otp/send', rateLimit('auth_otp_send'), requireAuth, async (req: AuthedRequest, res) => {
    try {
      const actor = req.authUser!;
      if (actor.role === 'CUSTOMER') {
        return apiError(
          res,
          'Forbidden: Customer portal accounts cannot trigger internal mobile OTP verification.',
          403
        );
      }

      const { mobile } = req.body ?? {};
      const rawMobile = typeof mobile === 'string' ? mobile.trim() : '';
      const compactMobile = rawMobile.replace(/[\s()-]+/g, '');
      const mobileDigits = compactMobile.replace(/\D/g, '');
      if (!/^\+?\d{10,15}$/.test(compactMobile) || mobileDigits.length < 10) {
        return apiError(res, 'Valid mobile number is required.', 422, {
          mobile: ['Enter a valid 10-15 digit mobile number.'],
        });
      }
      const normalizedMobile =
        (mobileDigits.length === 12 && mobileDigits.startsWith('91')) ||
        (mobileDigits.length === 11 && mobileDigits.startsWith('0'))
          ? mobileDigits.slice(-10)
          : compactMobile.startsWith('+')
            ? `+${mobileDigits}`
            : mobileDigits;

      const now = Date.now();
      const cooldownUntil = mobileOtpCooldowns.get(normalizedMobile) ?? 0;
      const activeTargetChallenge = Array.from(store.otpChallenges.values()).find(
        (c) =>
          c.purpose === 'MOBILE_VERIFICATION' &&
          c.target === normalizedMobile &&
          c.resendAvailableAt > now &&
          c.expiresAt > now
      );
      const effectiveCooldownUntil = Math.max(
        cooldownUntil,
        activeTargetChallenge?.resendAvailableAt ?? 0
      );
      if (effectiveCooldownUntil > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((effectiveCooldownUntil - now) / 1000)
        );
        return apiError(
          res,
          `Please wait ${retryAfterSeconds}s before requesting another OTP for this mobile number.`,
          429
        );
      }

      const challengeId = generateToken(16);
      const otp = generateNumericOtp(6);
      const smsRes = await sendFast2SmsOtp({
        mobile: normalizedMobile,
        otp,
        purpose: req.body?.portal === true ? 'PORTAL_LOGIN_OTP' : 'LOGIN_OTP',
        runtimeConfig: phase03Store.getSmsGatewayConfig(),
      });
      if (!smsRes.sent) {
        return apiError(
          res,
          smsRes.detail || 'Unable to dispatch verification OTP at this time. Please retry shortly.',
          smsRes.providerConfigured ? 502 : 503
        );
      }

      const otpRecord: OtpChallenge = {
        id: challengeId,
        target: normalizedMobile,
        purpose: 'MOBILE_VERIFICATION',
        otpHash: hmacOtp(otp, challengeId),
        attempts: 0,
        maxAttempts: 5,
        resendAvailableAt: now + store.otpResendCooldownMs,
        expiresAt: now + store.otpTtlMs,
        verified: false,
      };
      store.otpChallenges.set(challengeId, otpRecord);
      mobileOtpCooldowns.set(normalizedMobile, now + store.otpResendCooldownMs);
      try {
        await assertRequiredAdminFirestoreWrite(`otp_challenges/${challengeId}`, () =>
          syncOtpChallengeToFirebase(otpRecord)
        );
      } catch (err) {
        store.otpChallenges.delete(challengeId);
        mobileOtpCooldowns.delete(normalizedMobile);
        return respondWithPersistenceError(
          res,
          'Auth Mobile OTP Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
      }

      return apiSuccess(
        res,
        {
          challengeId,
          expiresInSeconds: Math.floor(store.otpTtlMs / 1000),
          resendCooldownSeconds: Math.floor(store.otpResendCooldownMs / 1000),
          providerConfigured: smsRes.providerConfigured,
          ...(smsRes.sandboxMode && isSandboxOtpAllowed()
            ? { sandboxOtpPreview: smsRes.sandboxOtpPreview }
            : {}),
        },
        'Mobile verification OTP dispatched.'
      );
    } catch (err) {
      console.error('[Auth Mobile OTP Send Error]', redactSensitiveErrorText(err));
      if (!res.headersSent) {
        return apiError(res, 'Internal server error while sending mobile OTP.', 500);
      }
    }
  });

  // =========================================================================
  // PASSWORD RESET & MIGRATION FLOW (FAST2SMS OTP + TOTP CHECK)
  // =========================================================================
  app.post('/api/auth/forgot-password', rateLimit('auth_password_reset'), async (req, res) => {
    try {
      await assertAuthoritativeAuthPersistenceAsync('password reset');
      const { userId } = req.body ?? {};
      const cleanIdentifier = typeof userId === 'string' ? sanitizeText(userId) : '';
      if (!cleanIdentifier) {
        return apiError(res, 'User ID is required.', 422, {
          userId: ['Enter your assigned MUN COMPUTER User ID.'],
        });
      }

      const genericResetMessage =
        'If an eligible account matches the provided identifier, a password reset OTP has been dispatched.';
      const user = await findAndRefreshUserByIdentifierFromFirebase(store, cleanIdentifier);
      const cleanMobile = user ? String(user.mobile || '').trim() : '';

      // Prevent account/mobile/status enumeration via uniform 200 + decoy sealed challenge (SL-30)
      if (!user || !cleanMobile || user.status !== 'ACTIVE') {
        verifyPassword(cleanIdentifier, DUMMY_BCRYPT_HASH);
        const now = Date.now();
        const decoySealed = Buffer.from(
          encryptSensitiveField(
            JSON.stringify({
              d: 1,
              n: generateToken(16),
              e: now + store.otpTtlMs,
            })
          )
        ).toString('base64url');
        store.addSecurityLog({
          actorUserId: user ? user.userId : cleanIdentifier,
          eventType: 'OTP_SENT',
          result: 'BLOCKED',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: !user
            ? 'Password reset requested for unknown identifier (decoy response issued).'
            : !cleanMobile
              ? 'Password reset requested for account without mobile number (decoy response issued).'
              : `Password reset requested for non-ACTIVE account status '${user.status}' (decoy response issued).`,
        });
        return apiSuccess(
          res,
          {
            challengeId: `fp1.${decoySealed}`,
            maskedMobile: '******0000',
            totpRequired: false,
            expiresInSeconds: Math.floor(store.otpTtlMs / 1000),
            providerConfigured: isFast2SmsConfigured(phase03Store.getSmsGatewayConfig()),
          },
          genericResetMessage
        );
      }

      const otp = generateNumericOtp(6);
      const smsRes = await sendFast2SmsOtp({
        mobile: cleanMobile,
        otp,
        userId: user.userId,
        purpose: user.role === 'CUSTOMER' ? 'PORTAL_LOGIN_OTP' : 'LOGIN_OTP',
        runtimeConfig: phase03Store.getSmsGatewayConfig(),
      });
      if (!smsRes.sent) {
        const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL_ENV);
        return apiError(
          res,
          isProd ? 'Unable to dispatch verification OTP at this time. Please retry shortly.' : smsRes.detail || 'Fast2SMS failed to send reset OTP.',
          502
        );
      }

      const now = Date.now();
      const otpSaltKey = generateToken(16);
      const expiresAt = now + store.otpTtlMs;
      const resendAvailableAt = now + store.otpResendCooldownMs;
      const otpHash = hmacOtp(otp, otpSaltKey);
      const sealedReset = Buffer.from(
        encryptSensitiveField(
          JSON.stringify({
            k: otpSaltKey,
            u: user.userId,
            t: cleanMobile,
            oh: otpHash,
            r: resendAvailableAt,
            e: expiresAt,
          })
        )
      ).toString('base64url');
      const challengeId = `fp1.${sealedReset}`;

      const resetOtpRecord: OtpChallenge = {
        id: challengeId,
        target: cleanMobile,
        purpose: 'PASSWORD_RESET',
        otpHash,
        attempts: 0,
        maxAttempts: 5,
        resendAvailableAt,
        expiresAt,
        verified: false,
        userId: user.userId,
      };
      store.otpChallenges.set(challengeId, resetOtpRecord);
      try {
        await assertRequiredAdminFirestoreWrite(`otp_challenges/${challengeId}`, () =>
          syncOtpChallengeToFirebase(resetOtpRecord)
        );
      } catch (err) {
        store.otpChallenges.delete(challengeId);
        return respondWithPersistenceError(
          res,
          'Auth Password Reset OTP Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
      }

      store.addSecurityLog({
        actorUserId: user.userId,
        eventType: 'OTP_SENT',
        result: 'SUCCESS',
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        summary: 'Password reset Fast2SMS OTP challenge issued.',
      });
      persistSecurityState?.();

      return apiSuccess(
        res,
        {
          challengeId,
          userId: user.userId,
          maskedMobile: maskMobileNumber(cleanMobile),
          totpRequired: false,
          expiresInSeconds: Math.floor(store.otpTtlMs / 1000),
          providerConfigured: smsRes.providerConfigured,
          ...(smsRes.sandboxMode && isSandboxOtpAllowed()
            ? { sandboxOtpPreview: smsRes.sandboxOtpPreview }
            : {}),
        },
        genericResetMessage
      );
    } catch (err) {
      return respondWithAuthServerError(
        req,
        res,
        'Auth Forgot Password Error',
        'Failed to process password reset request',
        err
      );
    }
  });

  app.post('/api/auth/reset-password', rateLimit('auth_password_reset'), async (req, res) => {
    try {
      store.pruneExpiredSecurityState();
      const { challengeId, otp, newPassword, confirmPassword } = req.body ?? {};
      const cleanOtp = typeof otp === 'string' ? otp.trim() : '';
      const cleanNewPassword = typeof newPassword === 'string' ? newPassword.trim() : '';
      const cleanConfirmPassword = typeof confirmPassword === 'string' ? confirmPassword.trim() : '';
      const errors: Record<string, string[]> = {};
      if (!challengeId) errors.challengeId = ['Reset challenge is missing.'];
      if (!cleanOtp) errors.otp = ['OTP is required.'];
      const pwdErr = validateStrongPassword(cleanNewPassword);
      if (pwdErr) errors.newPassword = [pwdErr];
      if (cleanNewPassword !== cleanConfirmPassword) {
        errors.confirmPassword = ['Passwords do not match.'];
      }
      if (Object.keys(errors).length > 0) {
        return apiError(res, 'Validation failed.', 422, errors);
      }

      const rawChallengeId = String(challengeId).trim();
      if (store.revokedTokenHashes.has(sha256(`fp-used:${rawChallengeId}`))) {
        return apiError(res, 'Password reset OTP has already been used. Request a new OTP.', 400);
      }

      const cloudResetOtp = await inspectOtpChallengeInFirebase(rawChallengeId);
      if (cloudResetOtp.checked && cloudResetOtp.consumed) {
        store.revokedTokenHashes.add(sha256(`fp-used:${rawChallengeId}`));
        store.otpChallenges.delete(rawChallengeId);
        return apiError(res, 'Password reset OTP has already been used. Request a new OTP.', 400);
      }

      let challenge = store.otpChallenges.get(rawChallengeId);
      if (cloudResetOtp.checked && cloudResetOtp.challenge) {
        if (!challenge) {
          challenge = { ...cloudResetOtp.challenge };
          store.otpChallenges.set(rawChallengeId, challenge);
        } else {
          challenge.attempts = Math.max(
            challenge.attempts,
            Number(cloudResetOtp.challenge.attempts || 0)
          );
        }
      }
      let otpVerifySalt = rawChallengeId;
      if (!challenge && rawChallengeId.startsWith('fp1.')) {
        try {
          const rawEnc = Buffer.from(rawChallengeId.slice(4), 'base64url').toString('utf8');
          const parsed = JSON.parse(decryptSensitiveField(rawEnc)) as {
            d?: number;
            k?: string;
            u?: string;
            t?: string;
            oh?: string;
            r?: number;
            e?: number;
          };
          if (parsed.d === 1) {
            return apiError(res, 'Password reset OTP expired or invalid.', 400);
          }
          if (parsed.k && parsed.u && parsed.t && parsed.oh && parsed.e && parsed.e > Date.now()) {
            otpVerifySalt = parsed.k;
            challenge = {
              id: rawChallengeId,
              target: parsed.t,
              purpose: 'PASSWORD_RESET',
              otpHash: parsed.oh,
              attempts: cloudResetOtp.challenge ? Number(cloudResetOtp.challenge.attempts || 0) : 0,
              maxAttempts: 5,
              resendAvailableAt: parsed.r ?? Date.now(),
              expiresAt: parsed.e,
              verified: false,
              userId: parsed.u,
            };
            store.otpChallenges.set(rawChallengeId, challenge);
          }
        } catch {
          challenge = undefined;
        }
      } else if (challenge && rawChallengeId.startsWith('fp1.')) {
        try {
          const rawEnc = Buffer.from(rawChallengeId.slice(4), 'base64url').toString('utf8');
          const parsed = JSON.parse(decryptSensitiveField(rawEnc)) as { k?: string };
          if (parsed.k) otpVerifySalt = parsed.k;
        } catch {
          // Fallback to rawChallengeId
        }
      }

      if (
        !challenge ||
        challenge.purpose !== 'PASSWORD_RESET' ||
        challenge.expiresAt <= Date.now()
      ) {
        return apiError(res, 'Password reset OTP expired or invalid.', 400);
      }

      if (challenge.attempts >= challenge.maxAttempts) {
        return apiError(res, 'Maximum OTP attempts exceeded.', 429);
      }
      const prevChallengeForAttempt = structuredClone(challenge);
      challenge.attempts += 1;

      if (!verifyTimingSafeHex(hmacOtp(cleanOtp, otpVerifySalt), challenge.otpHash)) {
        try {
          await assertRequiredAdminFirestoreWrite(`otp_challenges/${challenge.id}`, () =>
            syncOtpChallengeToFirebase(challenge)
          );
        } catch (err) {
          Object.assign(challenge, prevChallengeForAttempt);
          return respondWithPersistenceError(
            res,
            'Auth Password Reset Attempt Persistence Error',
            err,
            'Authentication service is temporarily unavailable. Please retry shortly.'
          );
        }
        return apiError(res, 'Invalid password reset OTP.', 401);
      }

      const user = challenge.userId
        ? (await refreshUserRecordFromFirebase(store, challenge.userId)) ||
          store.findUserByUserId(challenge.userId)
        : undefined;
      if (!user) {
        return apiError(res, 'User account not found.', 404);
      }
      mergeUserHistoryLocal(user);
      if (user.status !== 'ACTIVE') {
        return apiError(
          res,
          `Account status is '${user.status}'. Contact Master Administrator before resetting password.`,
          403
        );
      }

      if (isPredictableDefaultPasswordFormat(cleanNewPassword, user.userId, user.mobile)) {
        return apiError(
          res,
          'Temporary default password format (Mc#XXXX@XXXX#YY) cannot be used as a permanent password. Choose a unique personal password.',
          422,
          { newPassword: ['Choose a unique permanent password instead of the predictable temporary format.'] }
        );
      }
      if (verifyPassword(cleanNewPassword, user.passwordHash)) {
        return apiError(
          res,
          'New password must be different from your current password.',
          422,
          { newPassword: ['New password cannot match your current password.'] }
        );
      }
      const prevHistory = [...(phase08Store.passwordHistory.get(user.userId) ?? [])];
      if (user.passwordHash && !prevHistory.includes(user.passwordHash)) {
        phase08Store.pushPasswordHistory(user.userId, user.passwordHash);
      }
      if (phase08Store.checkPasswordAgainstHistory(user.userId, cleanNewPassword)) {
        phase08Store.passwordHistory.set(user.userId, prevHistory);
        return apiError(
          res,
          `Password policy prohibits reusing any of your last ${phase08Store.settings.passwordHistoryCount} password(s).`,
          422,
          { newPassword: ['Choose a password not previously used.'] }
        );
      }

      const prevUserSnap = structuredClone(user);
      const prevChallengeSnap = structuredClone(challenge);
      const prevRevoked = new Set(store.revokedTokenHashes);
      const prevSessionsSnap = new Map(
        Array.from(store.sessions.entries()).map(([k, s]) => [k, structuredClone(s)])
      );
      const prevCooldown = store.otpStep1Cooldowns.get(user.userId);

      const nextHash = hashPassword(cleanNewPassword);
      user.passwordHash = nextHash;
      user.passwordAlgo = 'bcrypt-12';
      user.mustChangePassword = false;
      user.passwordMigrationRequired = false;
      user.isFirstLogin = false;
      user.passwordChanged = true;
      phase08Store.pushPasswordHistory(user.userId, nextHash);
      user.passwordHistory = [...(phase08Store.passwordHistory.get(user.userId) ?? [])];
      user.passwordChangedAt = new Date().toISOString();
      user.updatedAt = user.passwordChangedAt;
      user.failedLoginAttempts = 0;
      user.lockedUntil = null;
      store.otpChallenges.delete(challenge.id);
      store.revokedTokenHashes.add(sha256(`fp-used:${challenge.id}`));
      store.otpStep1Cooldowns.delete(user.userId);

      const revokedSessionsToSync: ServerSession[] = [];
      for (const [tokenHashKey, session] of store.sessions.entries()) {
        if (session.userId === user.userId && session.status === 'ACTIVE') {
          session.status = 'REVOKED';
          store.revokedTokenHashes.add(tokenHashKey);
          if (session.tokenHash) store.revokedTokenHashes.add(session.tokenHash);
          revokedSessionsToSync.push(session);
        }
      }

      try {
        await assertRequiredAdminFirestoreWrite(`reset-password ${user.userId}`, async () => {
          await consumeOtpChallengeInFirebase(prevChallengeSnap.id, 400);
          await Promise.all([
            syncUserRecordToFirebase(user),
            ...revokedSessionsToSync.map((s) => syncSessionRecordToFirebase(s)),
          ]);
        });
        recordDirectWriteInActiveContext('auth_users', user.userId);
        for (const s of revokedSessionsToSync) {
          if (s.tokenHash) recordDirectWriteInActiveContext('auth_sessions', s.tokenHash);
        }
      } catch (err) {
        Object.assign(user, prevUserSnap);
        store.otpChallenges.set(prevChallengeSnap.id, prevChallengeSnap);
        phase08Store.passwordHistory.set(user.userId, prevHistory);
        store.revokedTokenHashes.clear();
        prevRevoked.forEach((h) => store.revokedTokenHashes.add(h));
        store.sessions.clear();
        prevSessionsSnap.forEach((s, k) => store.sessions.set(k, s));
        if (prevCooldown !== undefined) store.otpStep1Cooldowns.set(user.userId, prevCooldown);
        return respondWithPersistenceError(
          res,
          'Auth Password Reset Persistence Error',
          err,
          'Authentication service is temporarily unavailable. Please retry shortly.'
        );
      }

      store.saveSnapshot();
      store.addSecurityLog({
        actorUserId: user.userId,
        eventType: 'PASSWORD_RESET',
        result: 'SUCCESS',
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        summary: 'Password reset completed via Fast2SMS OTP; prior sessions invalidated.',
      });
      store.addPhase02Notification({
        triggerType: 'PASSWORD_CHANGED',
        recipientUserId: user.userId,
        title: 'Password Reset Completed',
        message: 'Your MUN COMPUTER password was reset with bcrypt-12 hashing and previous sessions were revoked.',
        severity: 'INFO',
      });
      phase08Store.recordBeforeAfterAudit({
        userId: user.userId,
        userRole: user.role,
        actionType: 'RESET_PASSWORD',
        module: 'users',
        recordId: user.userId,
        beforeValues: null,
        afterValues: { passwordChangedAt: user.passwordChangedAt },
        ipAddress: getClientIp(req),
        deviceInfo: getDeviceInfo(req),
        actionResult: 'SUCCESS',
      });
      persistSecurityState?.();
      persistRuntimeState?.();
      try {
        await enqueueSmsOutboxRecord({
          outboxId: `USER:${user.userId}:PASSWORD_RESET:${prevChallengeSnap.id}`,
          mobile: user.mobile,
          purpose: 'PASSWORD_CHANGED',
          variables: [user.userId],
          fallbackText: `MUN COMPUTER: Password changed for User ID ${user.userId}. If this was not you, contact Admin immediately.`,
          sourceType: 'AUTH_PASSWORD_CHANGED',
          sourceId: user.userId,
        });
      } catch (err) {
        console.warn(
          '[Auth Password Change SMS Outbox Warning]',
          redactSensitiveErrorText(err)
        );
      }

      return apiSuccess(res, { reset: true }, 'Password has been reset. Please sign in.');
    } catch (err) {
      return respondWithAuthServerError(
        req,
        res,
        'Auth Reset Password Error',
        'Server error during password reset. Please retry',
        err
      );
    }
  });

  app.post('/api/auth/sync-firebase-password-reset', rateLimit('auth_password_reset'), (_req, res) => {
    return apiError(
      res,
      'Firebase email password reset sync is disabled. Use OTP password reset (/api/auth/forgot-password & /api/auth/reset-password).',
      410
    );
  });

  // =========================================================================
  // GOOGLE AUTHENTICATOR (TOTP) PERMANENTLY REMOVED FROM NODE.JS (410 Gone)
  // Existing Firestore users/*/private TOTP records remain intact untouched.
  // =========================================================================
  app.get('/api/auth/totp/status', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    return apiSuccess(res, {
      totpEnabled: false,
      totpRemoved: true,
      totpEnrolledAt: null,
      recoveryCodesRemaining: 0,
      userId: actor.userId,
    });
  });

  const handleTotpRemoved = (_req: Request, res: Response) =>
    apiError(
      res,
      'Google Authenticator (TOTP) has been permanently removed from Node.js authentication.',
      410,
      { code: ['TOTP_REMOVED'] }
    );

  app.post('/api/auth/totp/setup', rateLimit('auth_sensitive'), requireAuth, handleTotpRemoved);
  app.post('/api/auth/totp/confirm-setup', rateLimit('auth_totp_verify'), requireAuth, handleTotpRemoved);
  app.post('/api/auth/totp/enable', rateLimit('auth_totp_verify'), requireAuth, handleTotpRemoved);
  app.post('/api/auth/totp/verify-code', rateLimit('auth_totp_verify'), requireAuth, handleTotpRemoved);
  app.post('/api/auth/totp/disable', rateLimit('auth_sensitive'), requireAuth, handleTotpRemoved);
  app.post('/api/auth/recovery-codes/regenerate', rateLimit('auth_sensitive'), requireAuth, handleTotpRemoved);

  app.post(
    '/api/auth/admin/reset-authenticator/:userId',
    rateLimit('auth_admin_mutation'),
    requireAuth,
    handleTotpRemoved
  );

  // =========================================================================
  // SESSION LIFECYCLE, RE-AUTHENTICATION & AUTH AUDIT LOGS
  // =========================================================================
  app.post('/api/auth/reauthenticate', rateLimit('auth_sensitive'), requireAuth, async (req: AuthedRequest, res) => {
    try {
      const actor =
        (await refreshUserRecordFromFirebase(store, req.authUser!.userId)) || req.authUser!;
      const currentSession = req.authSession!;
      const { password } = req.body ?? {};
      const cleanPassword = typeof password === 'string' ? password.trim() : '';

      if (!cleanPassword || !verifyPassword(cleanPassword, actor.passwordHash)) {
        store.addSecurityLog({
          actorUserId: actor.userId,
          eventType: 'REAUTH_FAILED',
          result: 'FAILURE',
          ipAddress: getClientIp(req),
          deviceInfo: getDeviceInfo(req),
          summary: `Sensitive-operation re-authentication failed for ${actor.userId}.`,
        });
        return apiError(res, 'Re-authentication failed: invalid password.', 401);
      }

    const prevRevoked = new Set(store.revokedTokenHashes);
    const prevSessionsSnap = new Map(
      Array.from(store.sessions.entries()).map(([k, s]) => [k, structuredClone(s)])
    );

    const prevActiveSessionId = actor.activeSessionId;
    const prevSessionVersion = actor.sessionVersion;
    const nowMs = Date.now();
    const remainingTtlMs = Math.max(1000, currentSession.maxAllowedExpiresAt - nowMs);
    const rotatedSessionId = generateToken(12);
    const rotatedSessionVersion =
      (typeof actor.sessionVersion === 'number' && Number.isFinite(actor.sessionVersion)
        ? Math.floor(actor.sessionVersion)
        : 0) + 1;
    actor.activeSessionId = rotatedSessionId;
    actor.sessionVersion = rotatedSessionVersion;
    const reauthenticatedUntil = nowMs + 10 * 60_000;
    const rotatedRawToken = sealChallengeToken('sess1' as never, {
      r: generateToken(6),
      sid: rotatedSessionId,
      sv: rotatedSessionVersion,
      u: actor.userId,
      role: actor.role,
      rm: Boolean(currentSession.rememberMe),
      di: currentSession.deviceId,
      ca: currentSession.createdAt,
      ea: currentSession.expiresAt,
      mea: currentSession.maxAllowedExpiresAt,
      ra: reauthenticatedUntil,
      mcp: Boolean(actor.mustChangePassword || actor.passwordMigrationRequired),
      pca: actor.passwordChangedAt,
    }).replace(/^ch3\.|^ch2\.|^ch1\./, 'sess1.');
    const rotatedCsrf = generateToken(24);

    currentSession.status = 'REVOKED';
    store.revokedTokenHashes.add(currentSession.tokenHash);
    store.sessions.delete(currentSession.tokenHash);

    const rotatedSession: ServerSession = {
      ...currentSession,
      status: 'ACTIVE',
      id: rotatedSessionId,
      tokenHash: sha256(rotatedRawToken),
      rotatedFromSessionId: currentSession.id,
      lastActiveAt: new Date(nowMs).toISOString(),
      reauthenticatedUntil,
    };
    store.sessions.set(rotatedSession.tokenHash, rotatedSession);

    try {
      await assertRequiredAdminFirestoreWrite(`reauthenticate ${rotatedSession.id}`, () =>
        Promise.all([
          syncUserRecordToFirebase(actor, { syncSessionState: true }),
          syncSessionRecordToFirebase(currentSession),
          syncSessionRecordToFirebase(rotatedSession),
        ])
      );
      recordDirectWriteInActiveContext('auth_sessions', currentSession.tokenHash);
      recordDirectWriteInActiveContext('auth_sessions', rotatedSession.tokenHash);
    } catch (err) {
      actor.activeSessionId = prevActiveSessionId;
      actor.sessionVersion = prevSessionVersion;
      store.revokedTokenHashes.clear();
      prevRevoked.forEach((h) => store.revokedTokenHashes.add(h));
      store.sessions.clear();
      prevSessionsSnap.forEach((s, k) => store.sessions.set(k, s));
      return respondWithPersistenceError(
        res,
        'Auth Reauthenticate Persistence Error',
        err,
        'Authentication service is temporarily unavailable. Please retry shortly.'
      );
    }

    persistSecurityState?.();
    setSessionCookies(res, rotatedRawToken, rotatedCsrf, remainingTtlMs);

    store.addSecurityLog({
      actorUserId: actor.userId,
      eventType: 'REAUTH_SUCCESS',
      result: 'SUCCESS',
      ipAddress: getClientIp(req),
      deviceInfo: getDeviceInfo(req),
      summary: `Re-authenticated ${actor.userId} and rotated session token (${currentSession.id} -> ${rotatedSession.id}).`,
    });

    return apiSuccess(
      res,
      {
        reauthenticated: true,
        reauthenticatedUntil: new Date(rotatedSession.reauthenticatedUntil!).toISOString(),
        csrfToken: rotatedCsrf,
        accessToken: rotatedRawToken,
        session: {
          id: rotatedSession.id,
          createdAt: rotatedSession.createdAt,
          expiresAt: new Date(rotatedSession.expiresAt).toISOString(),
          maxAllowedExpiresAt: new Date(rotatedSession.maxAllowedExpiresAt).toISOString(),
          rememberMe: rotatedSession.rememberMe,
        },
      },
      'Re-authentication confirmed and session token rotated.'
    );
    } catch (err) {
      return respondWithAuthServerError(req, res, 'auth-reauthenticate', 'Failed to re-authenticate session', err);
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req: AuthedRequest, res) => {
    const session = req.authSession!;
    const user = req.authUser!;
    const prevStatus = session.status;
    const prevRevoked = new Set(store.revokedTokenHashes);
    const prevCooldown = store.otpStep1Cooldowns.get(user.userId);

    session.status = 'REVOKED';
    for (const [tokenHashKey, s] of store.sessions.entries()) {
      if (s.id === session.id) {
        store.revokedTokenHashes.add(tokenHashKey);
      }
    }
    if (session.tokenHash) {
      store.revokedTokenHashes.add(session.tokenHash);
    }
    try {
      await assertRequiredAdminFirestoreWrite(`auth_sessions/${session.id} logout`, () =>
        syncSessionRecordToFirebase(session)
      );
      recordDirectWriteInActiveContext('auth_sessions', session.tokenHash);
    } catch (err) {
      session.status = prevStatus;
      store.revokedTokenHashes.clear();
      prevRevoked.forEach((h) => store.revokedTokenHashes.add(h));
      if (prevCooldown !== undefined) store.otpStep1Cooldowns.set(user.userId, prevCooldown);
      return respondWithPersistenceError(
        res,
        'Auth Logout Persistence Error',
        err,
        'Unable to complete logout right now. Please retry.'
      );
    }
    clearSessionCookies(res);

    store.otpStep1Cooldowns.delete(user.userId);
    store.addSecurityLog({
      actorUserId: user.userId,
      eventType: 'LOGOUT',
      result: 'SUCCESS',
      ipAddress: getClientIp(req),
      deviceInfo: getDeviceInfo(req),
      summary: `User ${user.userId} logged out and invalidated session ${session.id}.`,
    });
    persistSecurityState?.();

    return apiSuccess(res, { loggedOut: true }, 'Session invalidated.');
  });

  const extractSealedSessionVersion = (rawToken: string): number | undefined => {
    if (!rawToken.startsWith('sess1.')) return undefined;
    try {
      const enc = Buffer.from(rawToken.slice(6), 'base64url').toString('utf8');
      const parsed = JSON.parse(decryptSensitiveField(enc)) as { sv?: number };
      return typeof parsed.sv === 'number' && Number.isFinite(parsed.sv)
        ? Math.floor(parsed.sv)
        : undefined;
    } catch {
      return undefined;
    }
  };

  // Non-failing bootstrap probe for initial SPA hydration (never emits 401 on unauthenticated boot)
  app.get('/api/auth/session-status', async (req, res) => {
    try {
      const probeCookies = parseCookies(req.headers.cookie);
      const hasBearerHeader =
        typeof req.headers.authorization === 'string' &&
        req.headers.authorization.startsWith('Bearer ') &&
        req.headers.authorization.slice(7).trim().length > 0;
      const hasSessionCookieToken = Boolean(probeCookies['mun_session']?.trim());
      if (hasBearerHeader || hasSessionCookieToken) {
        await assertAuthoritativeAuthPersistenceAsync('session-status probe');
      }

      const runtimeMeta = getRuntimeMeta?.();
      const unauthenticatedPayload = (
        reason: 'UNAUTHENTICATED' | 'EXPIRED' | 'REVOKED_SESSION' | 'REVOKED_DEVICE' | 'PASSWORD_CHANGED' = 'UNAUTHENTICATED'
      ) => ({
        authenticated: false,
        reason,
        user: null,
        permissions: {},
        csrfToken: null,
        accessToken: null,
        device: null,
        session: null,
        ...(runtimeMeta
          ? {
              runtimeBootId: runtimeMeta.bootId,
              runtimeRevision: runtimeMeta.revision,
              runtimeCold: runtimeMeta.cold,
              runtimePurgedAt: runtimeMeta.purgedAt,
            }
          : {}),
      });

      const resolved = resolveSessionFromRequest(req);
      if (!verifyDeviceBindingToken(probeCookies[DEVICE_BINDING_COOKIE])) {
        const boundId =
          resolved.ok && resolved.session.deviceId
            ? resolved.session.deviceId
            : generateRandomDeviceId();
        appendDeviceBindingCookie(req, res, boundId);
      }
      if (!resolved.ok) {
        if (resolved.hasCookieToken) {
          clearSessionCookies(res);
        }
        const msgLower = (resolved.message || '').toLowerCase();
        const reason = msgLower.includes('device')
          ? 'REVOKED_DEVICE'
          : msgLower.includes('expired')
            ? 'EXPIRED'
            : msgLower.includes('revoked')
              ? 'REVOKED_SESSION'
              : 'UNAUTHENTICATED';
        return apiSuccess(res, unauthenticatedPayload(reason), 'No active session.');
      }

      const { user, session, rawToken, cookies } = resolved;

      // Local device revocation enforcement even when remote Firestore check is unavailable (SL-21)
      const localDeviceRec = session.deviceId
        ? phase08Store.registeredDevices.get(`${user.userId}:${session.deviceId}`)
        : undefined;
      if (
        localDeviceRec &&
        (localDeviceRec.verificationStatus === 'REVOKED' ||
          localDeviceRec.verificationStatus === 'SUSPICIOUS')
      ) {
        session.status = 'REVOKED';
        store.revokedTokenHashes.add(session.tokenHash);
        store.revokedTokenHashes.add(sha256(rawToken));
        if (resolved.source === 'cookie' || cookies['mun_session']) {
          clearSessionCookies(res);
        }
        return apiSuccess(
          res,
          unauthenticatedPayload('REVOKED_DEVICE'),
          `Device ${localDeviceRec.deviceId} is ${localDeviceRec.verificationStatus}. Sign in again after Master Admin restores device access.`
        );
      }

      try {
        const sealedSv = extractSealedSessionVersion(rawToken);
        const remote =
          verifyRemoteSess === verifyActiveSessionInFirebase
            ? await verifyActiveSessionInFirebase(
                session.tokenHash,
                user.userId,
                session.deviceId,
                { sessionId: session.id, sessionVersion: sealedSv }
              )
            : await verifyRemoteSess(session.tokenHash, user.userId);
        if (remote.checked) {
          let invalidated = !remote.valid;
          let invalidReason = remote.reason || 'Session has been invalidated.';
          let reasonCode: 'REVOKED_SESSION' | 'REVOKED_DEVICE' | 'PASSWORD_CHANGED' | 'EXPIRED' =
            invalidReason.toLowerCase().includes('device')
              ? 'REVOKED_DEVICE'
              : invalidReason.toLowerCase().includes('expired')
                ? 'EXPIRED'
                : 'REVOKED_SESSION';
          if (!invalidated && remote.remotePasswordChangedAt) {
            const remotePwdMs = Date.parse(remote.remotePasswordChangedAt);
            const sessCreatedMs = Date.parse(session.createdAt || '');
            if (Number.isFinite(remotePwdMs) && Number.isFinite(sessCreatedMs) && remotePwdMs > sessCreatedMs + 1000) {
              invalidated = true;
              invalidReason = 'Session invalidated after password change.';
              reasonCode = 'PASSWORD_CHANGED';
            }
          }
          if (invalidated) {
            session.status = 'REVOKED';
            if (/logged in elsewhere/i.test(invalidReason)) {
              session.revokedReason = 'LOGGED_IN_ELSEWHERE';
            }
            store.revokedTokenHashes.add(session.tokenHash);
            store.revokedTokenHashes.add(sha256(rawToken));
            if (resolved.source === 'cookie' || cookies['mun_session']) {
              clearSessionCookies(res);
            }
            return apiSuccess(res, unauthenticatedPayload(reasonCode), invalidReason);
          }
          if (
            typeof remote.remoteSessionVersion === 'number' &&
            Number.isFinite(remote.remoteSessionVersion) &&
            (typeof user.sessionVersion !== 'number' ||
              remote.remoteSessionVersion > user.sessionVersion)
          ) {
            user.sessionVersion = Math.floor(remote.remoteSessionVersion);
            if (typeof remote.remoteActiveSessionId === 'string' && remote.remoteActiveSessionId.trim()) {
              user.activeSessionId = remote.remoteActiveSessionId.trim();
            }
          }
          if (remote.remoteRole && !store.isProtectedCoreUser(user)) {
            user.role = remote.remoteRole;
            session.role = remote.remoteRole;
          }
          if (Array.isArray(remote.remotePasswordHistory) && remote.remotePasswordHistory.length > 0) {
            mergeUserHistoryLocal(user, remote.remotePasswordHistory);
          }
          const remotePwdMs = remote.remotePasswordChangedAt
            ? Date.parse(remote.remotePasswordChangedAt)
            : NaN;
          const localPwdMs = Date.parse(user.passwordChangedAt || '1970-01-01T00:00:00.000Z');
          const remoteUpdMs = remote.remoteUpdatedAt ? Date.parse(remote.remoteUpdatedAt) : NaN;
          const localUpdMs = Date.parse(user.updatedAt || '1970-01-01T00:00:00.000Z');
          const shouldSyncRemoteFlags =
            (Number.isFinite(remotePwdMs) && (!Number.isFinite(localPwdMs) || remotePwdMs > localPwdMs)) ||
            (Number.isFinite(remotePwdMs) &&
              remotePwdMs === localPwdMs &&
              ((remote.remotePasswordHash && remote.remotePasswordHash !== user.passwordHash) ||
                (remote.remotePasswordChanged === true && user.passwordChanged !== true) ||
                (remote.remoteMustChangePassword === false &&
                  Boolean(user.mustChangePassword || user.passwordMigrationRequired || user.isFirstLogin)))) ||
            (!Number.isFinite(remotePwdMs) &&
              Number.isFinite(remoteUpdMs) &&
              (!Number.isFinite(localUpdMs) || remoteUpdMs > localUpdMs) &&
              remote.remoteMustChangePassword === false);
          if (shouldSyncRemoteFlags) {
            if (remote.remotePasswordHash) user.passwordHash = remote.remotePasswordHash;
            if (remote.remotePasswordAlgo) user.passwordAlgo = remote.remotePasswordAlgo;
            if (remote.remotePasswordChangedAt) user.passwordChangedAt = remote.remotePasswordChangedAt;
            if (remote.remoteUpdatedAt) user.updatedAt = remote.remoteUpdatedAt;
            const explicitClear =
              remote.remoteMustChangePassword === false &&
              remote.remotePasswordMigrationRequired !== true &&
              (remote.remotePasswordChanged === true || remote.remoteIsFirstLogin !== true);
            if (explicitClear) {
              user.mustChangePassword = false;
              user.passwordMigrationRequired = false;
              user.isFirstLogin = false;
              user.passwordChanged = true;
            } else {
              if (typeof remote.remoteMustChangePassword === 'boolean') {
                user.mustChangePassword = remote.remoteMustChangePassword;
              }
              if (typeof remote.remotePasswordMigrationRequired === 'boolean') {
                user.passwordMigrationRequired = remote.remotePasswordMigrationRequired;
              }
              if (typeof remote.remoteIsFirstLogin === 'boolean') {
                user.isFirstLogin = remote.remoteIsFirstLogin;
              }
              if (typeof remote.remotePasswordChanged === 'boolean') {
                user.passwordChanged = remote.remotePasswordChanged;
              }
            }
          }
        }
      } catch (remoteErr) {
        logSafeFirestoreSyncError('session-status remote verification', remoteErr);
        return apiError(res, 'Unable to verify active session state with Firestore.', 503);
      }

      session.lastActiveAt = new Date().toISOString();
      let csrfToken = cookies['mun_csrf'] ? cookies['mun_csrf'].trim() || null : null;
      if (resolved.source === 'cookie' && !csrfToken) {
        csrfToken = generateToken(24);
        const remainingMs = Math.max(60_000, session.expiresAt - Date.now());
        setSessionCookies(res, rawToken, csrfToken, remainingMs);
      }

      return apiSuccess(res, {
        authenticated: true,
        user: store?.sanitizePublicUser ? store.sanitizePublicUser(user, true) : user,
        permissions: store?.getEffectivePermissions ? store.getEffectivePermissions(user) : {},
        passwordExpired: phase08Store?.isPasswordExpired ? phase08Store.isPasswordExpired(user) : false,
        csrfToken,
        // Never leak HttpOnly session token into JSON body on session-status probes (SL-27)
        accessToken: null,
        device: session.deviceId
          ? {
              deviceId: session.deviceId,
              verificationStatus: localDeviceRec ? localDeviceRec.verificationStatus : 'TRUSTED',
            }
          : null,
        ...(runtimeMeta
          ? {
              runtimeBootId: runtimeMeta.bootId,
              runtimeRevision: runtimeMeta.revision,
              runtimeCold: runtimeMeta.cold,
              runtimePurgedAt: runtimeMeta.purgedAt,
            }
          : {}),
        session: {
          id: session.id,
          expiresAt: new Date(session.expiresAt).toISOString(),
          maxAllowedExpiresAt: new Date(session.maxAllowedExpiresAt).toISOString(),
          rememberMe: session.rememberMe,
          rememberMeMaxMinutes: 240,
          reauthenticated: Boolean(
            session.reauthenticatedUntil && session.reauthenticatedUntil > Date.now()
          ),
        },
      });
    } catch (err) {
      return respondWithAuthServerError(req, res, 'session-status', 'Failed to retrieve session status', err);
    }
  });

  // Silent session refresh endpoint bounded strictly by session.maxAllowedExpiresAt
  app.post('/api/auth/refresh', rateLimit('auth_refresh'), async (req, res) => {
    try {
      await assertAuthoritativeAuthPersistenceAsync('session refresh');
      const resolved = resolveSessionFromRequest(req);
      if (!resolved.ok) {
        if (resolved.hasCookieToken) {
          clearSessionCookies(res);
        }
        if (resolved.status === 401) {
          return apiError(res, resolved.message, resolved.status, {
            code: ['SESSION_INVALID'],
            rejectionReason: ['SESSION_INVALID'],
          });
        }
        return apiError(res, resolved.message, resolved.status);
      }

      const { user, session, rawToken, source, cookies } = resolved;
      if (source === 'cookie') {
        if (evaluateMutationOrigin) {
          const originCheck = evaluateMutationOrigin(req);
          if (!originCheck.allowed) {
            const code = originCheck.code || 'ORIGIN_NOT_ALLOWED';
            const rejectionReason = originCheck.rejectionReason || 'ORIGIN_MISMATCH';
            return apiError(
              res,
              originCheck.reason || 'Cross-origin state mutation blocked by Origin policy.',
              403,
              { code: [code], rejectionReason: [rejectionReason] }
            );
          }
        } else {
          const originErr = validateMutationOrigin?.(req);
          if (originErr) {
            const isMalformed = /malformed/i.test(originErr);
            const isNull = /opaque "null"/i.test(originErr);
            const code = isMalformed ? 'ORIGIN_MALFORMED' : 'ORIGIN_NOT_ALLOWED';
            const rejectionReason = isMalformed
              ? 'ORIGIN_MALFORMED'
              : isNull
                ? 'ORIGIN_OPAQUE_NULL'
                : 'ORIGIN_MISMATCH';
            return apiError(res, originErr, 403, {
              code: [code],
              rejectionReason: [rejectionReason],
            });
          }
        }
        const csrfCheck = verifyCsrfTokenPair(cookies['mun_csrf'], req.headers['x-csrf-token']);
        if (!csrfCheck.valid) {
          return apiError(
            res,
            `Invalid or missing CSRF token for session refresh: ${csrfCheck.message}`,
            403,
            {
              code: ['CSRF_TOKEN_INVALID'],
              rejectionReason: [csrfCheck.rejectionReason],
            }
          );
        }
      }

      try {
        const sealedSv = extractSealedSessionVersion(rawToken);
        const remote =
          verifyRemoteSess === verifyActiveSessionInFirebase
            ? await verifyActiveSessionInFirebase(
                session.tokenHash,
                user.userId,
                session.deviceId,
                { sessionId: session.id, sessionVersion: sealedSv }
              )
            : await verifyRemoteSess(session.tokenHash, user.userId);
        if (remote.checked) {
          let invalidated = !remote.valid;
          let invalidReason = remote.reason || 'Session has been invalidated.';
          if (!invalidated && remote.remotePasswordChangedAt) {
            const remotePwdMs = Date.parse(remote.remotePasswordChangedAt);
            const sessCreatedMs = Date.parse(session.createdAt || '');
            if (Number.isFinite(remotePwdMs) && Number.isFinite(sessCreatedMs) && remotePwdMs > sessCreatedMs + 1000) {
              invalidated = true;
              invalidReason = 'Session invalidated after password change.';
            }
          }
          if (invalidated) {
            session.status = 'REVOKED';
            if (/logged in elsewhere/i.test(invalidReason)) {
              session.revokedReason = 'LOGGED_IN_ELSEWHERE';
            }
            store.revokedTokenHashes.add(session.tokenHash);
            store.revokedTokenHashes.add(sha256(rawToken));
            clearSessionCookies(res);
            return apiError(res, invalidReason, 401);
          }
          if (
            typeof remote.remoteSessionVersion === 'number' &&
            Number.isFinite(remote.remoteSessionVersion) &&
            (typeof user.sessionVersion !== 'number' ||
              remote.remoteSessionVersion > user.sessionVersion)
          ) {
            user.sessionVersion = Math.floor(remote.remoteSessionVersion);
            if (typeof remote.remoteActiveSessionId === 'string' && remote.remoteActiveSessionId.trim()) {
              user.activeSessionId = remote.remoteActiveSessionId.trim();
            }
          }
          if (remote.remoteRole && !store.isProtectedCoreUser(user)) {
            user.role = remote.remoteRole;
            session.role = remote.remoteRole;
          }
          if (Array.isArray(remote.remotePasswordHistory) && remote.remotePasswordHistory.length > 0) {
            mergeUserHistoryLocal(user, remote.remotePasswordHistory);
          }
          const remotePwdMs = remote.remotePasswordChangedAt
            ? Date.parse(remote.remotePasswordChangedAt)
            : NaN;
          const localPwdMs = Date.parse(user.passwordChangedAt || '1970-01-01T00:00:00.000Z');
          const remoteUpdMs = remote.remoteUpdatedAt ? Date.parse(remote.remoteUpdatedAt) : NaN;
          const localUpdMs = Date.parse(user.updatedAt || '1970-01-01T00:00:00.000Z');
          const shouldSyncRemoteFlags =
            (Number.isFinite(remotePwdMs) && (!Number.isFinite(localPwdMs) || remotePwdMs > localPwdMs)) ||
            (Number.isFinite(remotePwdMs) &&
              remotePwdMs === localPwdMs &&
              ((remote.remotePasswordHash && remote.remotePasswordHash !== user.passwordHash) ||
                (remote.remotePasswordChanged === true && user.passwordChanged !== true) ||
                (remote.remoteMustChangePassword === false &&
                  Boolean(user.mustChangePassword || user.passwordMigrationRequired || user.isFirstLogin)))) ||
            (!Number.isFinite(remotePwdMs) &&
              Number.isFinite(remoteUpdMs) &&
              (!Number.isFinite(localUpdMs) || remoteUpdMs > localUpdMs) &&
              remote.remoteMustChangePassword === false);
          if (shouldSyncRemoteFlags) {
            if (remote.remotePasswordHash) user.passwordHash = remote.remotePasswordHash;
            if (remote.remotePasswordAlgo) user.passwordAlgo = remote.remotePasswordAlgo;
            if (remote.remotePasswordChangedAt) user.passwordChangedAt = remote.remotePasswordChangedAt;
            if (remote.remoteUpdatedAt) user.updatedAt = remote.remoteUpdatedAt;
            const explicitClear =
              remote.remoteMustChangePassword === false &&
              remote.remotePasswordMigrationRequired !== true &&
              (remote.remotePasswordChanged === true || remote.remoteIsFirstLogin !== true);
            if (explicitClear) {
              user.mustChangePassword = false;
              user.passwordMigrationRequired = false;
              user.isFirstLogin = false;
              user.passwordChanged = true;
            } else {
              if (typeof remote.remoteMustChangePassword === 'boolean') {
                user.mustChangePassword = remote.remoteMustChangePassword;
              }
              if (typeof remote.remotePasswordMigrationRequired === 'boolean') {
                user.passwordMigrationRequired = remote.remotePasswordMigrationRequired;
              }
              if (typeof remote.remoteIsFirstLogin === 'boolean') {
                user.isFirstLogin = remote.remoteIsFirstLogin;
              }
              if (typeof remote.remotePasswordChanged === 'boolean') {
                user.passwordChanged = remote.remotePasswordChanged;
              }
            }
          }
        }
      } catch (err) {
        logSafeFirestoreSyncError('auth refresh remote check', err);
        return apiError(res, 'Unable to verify active session state with Firestore.', 503);
      }

      if (session.deviceId) {
        const devRec = phase08Store.registeredDevices.get(`${user.userId}:${session.deviceId}`);
        if (
          devRec &&
          (devRec.verificationStatus === 'REVOKED' ||
            devRec.verificationStatus === 'SUSPICIOUS')
        ) {
          session.status = 'REVOKED';
          store.revokedTokenHashes.add(session.tokenHash);
          store.revokedTokenHashes.add(sha256(rawToken));
          clearSessionCookies(res);
          return apiError(
            res,
            `Device ${devRec.deviceId} is ${devRec.verificationStatus}; session terminated.`,
            401
          );
        }
      }

      const nowMs = Date.now();
      const ttl = session.rememberMe
        ? Math.min(store.rememberMeTtlMs, MAX_REMEMBER_ME_MS)
        : store.sessionTtlMs;
      const nextExpiresAt = Math.min(nowMs + ttl, session.maxAllowedExpiresAt);
      if (nextExpiresAt <= nowMs) {
        session.status = 'EXPIRED';
        clearSessionCookies(res);
        return apiError(res, 'Maximum session lifetime reached. Please sign in again.', 401);
      }

      const prevLastActiveAt = session.lastActiveAt;
      const prevExpiresAt = session.expiresAt;
      session.lastActiveAt = new Date(nowMs).toISOString();
      session.expiresAt = nextExpiresAt;
      try {
        await assertRequiredAdminFirestoreWrite(`auth_sessions/${session.id} refresh`, () =>
          syncSessionRecordToFirebase(session)
        );
        recordDirectWriteInActiveContext('auth_sessions', session.tokenHash);
      } catch (err) {
        session.lastActiveAt = prevLastActiveAt;
        session.expiresAt = prevExpiresAt;
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        return apiError(
          res,
          err instanceof Error
            ? err.message
            : 'Unable to persist refreshed session expiry to Cloud Firestore.',
          status
        );
      }
      const remainingMs = Math.max(1000, nextExpiresAt - nowMs);
      const nextCsrf = (cookies['mun_csrf'] ? cookies['mun_csrf'].trim() : '') || generateToken(24);
      setSessionCookies(res, rawToken, nextCsrf, remainingMs);
      if (session.deviceId) {
        appendDeviceBindingCookie(req, res, session.deviceId);
      }
      persistSecurityState?.();

      return apiSuccess(
        res,
        {
          refreshed: true,
          user: store.sanitizePublicUser(user, true),
          permissions: store.getEffectivePermissions(user),
          csrfToken: nextCsrf,
          session: {
            id: session.id,
            expiresAt: new Date(session.expiresAt).toISOString(),
            maxAllowedExpiresAt: new Date(session.maxAllowedExpiresAt).toISOString(),
            rememberMe: session.rememberMe,
            rememberMeMaxMinutes: 240,
            reauthenticated: Boolean(
              session.reauthenticatedUntil && session.reauthenticatedUntil > nowMs
            ),
          },
        },
        'Session refreshed.'
      );
    } catch (err) {
      return respondWithAuthServerError(req, res, 'auth-refresh', 'Failed to refresh session', err);
    }
  });

  // Legacy Firebase Email/Password session bridge disabled (410 Gone)
  app.post('/api/auth/firebase-session', rateLimit('auth_firebase_session'), (_req, res) => {
    return apiError(
      res,
      'Firebase email/password session bridge is disabled. Use sequential 3-layer authentication (/api/auth/login-credentials -> /verify-captcha -> /verify-sms-otp).',
      410
    );
  });

  // Legacy client-relayed SMS OTP endpoint disabled (410 Gone)
  app.post('/api/sms/send-login-otp', rateLimit('auth_otp_send'), (_req, res) => {
    return apiError(
      res,
      'Client-relayed SMS OTP is disabled; OTP is generated and dispatched server-side after CAPTCHA verification (/api/auth/verify-captcha).',
      410
    );
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const session = req.authSession!;
    const cookieHeader = req.headers.cookie || '';
    const csrfMatch = cookieHeader.match(/(?:^|;\s*)mun_csrf=([^;]+)/);
    let csrfToken: string | null = null;
    if (csrfMatch) {
      try {
        csrfToken = decodeURIComponent(csrfMatch[1]);
      } catch {
        csrfToken = csrfMatch[1];
      }
    }
    return apiSuccess(res, {
      user: store.sanitizePublicUser(user, true),
      permissions: store.getEffectivePermissions(user),
      passwordExpired: phase08Store.isPasswordExpired(user),
      csrfToken,
      session: {
        id: session.id,
        expiresAt: new Date(session.expiresAt).toISOString(),
        maxAllowedExpiresAt: new Date(session.maxAllowedExpiresAt).toISOString(),
        rememberMe: session.rememberMe,
        rememberMeMaxMinutes: 240,
        reauthenticated: Boolean(
          session.reauthenticatedUntil && session.reauthenticatedUntil > Date.now()
        ),
      },
    });
  });

  app.get('/api/auth/sessions', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const currentSessionId = req.authSession!.id;
    const canViewAllSessions =
      store.isMasterAdminUser(actor) || store.hasPermission(actor, 'security_logs', 'MANAGE');
    const list = Array.from(store.sessions.values())
      .filter((s) => (canViewAllSessions ? true : s.userId === actor.userId))
      .map((s) => ({
        id: s.id,
        userId: s.userId,
        role: s.role,
        ipAddress: s.ipAddress,
        deviceInfo: s.deviceInfo,
        rememberMe: s.rememberMe,
        status: s.expiresAt <= Date.now() && s.status === 'ACTIVE' ? 'EXPIRED' : s.status,
        createdAt: s.createdAt,
        expiresAt: new Date(s.expiresAt).toISOString(),
        isCurrent: s.id === currentSessionId,
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return apiSuccess(res, list);
  });

  app.post(
    '/api/auth/sessions/:id/revoke',
    rateLimit('auth_session_revoke'),
    requireAuth,
    async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const targetSession = Array.from(store.sessions.values()).find(
      (s) => s.id === req.params.id
    );
    if (!targetSession) return apiError(res, 'Session not found.', 404);
    const canRevokeAnySession =
      store.isMasterAdminUser(actor) || store.hasPermission(actor, 'security_logs', 'MANAGE');
    if (!canRevokeAnySession && targetSession.userId !== actor.userId) {
      return apiError(res, 'Forbidden: cannot revoke another user session.', 403);
    }

    const prevStatus = targetSession.status;
    const prevRevoked = new Set(store.revokedTokenHashes);
    targetSession.status = 'REVOKED';
    store.revokedTokenHashes.add(targetSession.tokenHash);
    try {
      await assertRequiredAdminFirestoreWrite(`auth_sessions/${targetSession.id} revoke`, () =>
        syncSessionRecordToFirebase(targetSession)
      );
      recordDirectWriteInActiveContext('auth_sessions', targetSession.tokenHash);
    } catch (err) {
      targetSession.status = prevStatus;
      store.revokedTokenHashes.clear();
      prevRevoked.forEach((h) => store.revokedTokenHashes.add(h));
      return respondWithPersistenceError(
        res,
        'Auth Session Revocation Persistence Error',
        err,
        'Authentication service is temporarily unavailable. Please retry shortly.'
      );
    }
    persistSecurityState?.();
    if (targetSession.id === req.authSession!.id) {
      clearSessionCookies(res);
    }

    store.addSecurityLog({
      actorUserId: actor.userId,
      targetUserId: targetSession.userId,
      eventType: 'SESSION_REVOKED',
      result: 'SUCCESS',
      ipAddress: getClientIp(req),
      deviceInfo: getDeviceInfo(req),
      summary: `Revoked session ${targetSession.id} for ${targetSession.userId}.`,
    });

    return apiSuccess(res, { revoked: true, id: targetSession.id }, 'Session revoked.');
  });

  app.get(
    '/api/auth/audit-logs',
    requireAuth,
    requirePermission('security_logs', 'VIEW'),
    (req: AuthedRequest, res) => {
      const actor = req.authUser!;
      const canViewAllLogs =
        store.isMasterAdminUser(actor) ||
        store.hasPermission(actor, 'security_logs', 'MANAGE') ||
        store.hasPermission(actor, 'security_logs', 'EXPORT');
      const logs = canViewAllLogs
        ? store.securityLogs
        : store.securityLogs.filter(
            (l) => l.actorUserId === actor.userId || l.targetUserId === actor.userId
          );
      return apiSuccess(res, logs);
    }
  );
}
