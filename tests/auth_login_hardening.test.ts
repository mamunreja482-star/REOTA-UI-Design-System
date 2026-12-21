import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { encryptSensitiveField, redactSensitiveErrorText } from '../server/crypto';
import { DEVICE_BINDING_COOKIE, signDeviceBindingToken } from '../server/phase08/phase08Crypto';
import { SecurityStore } from '../server/securityStore';
import { issueTestCaptcha, performFourLayerLogin } from './testAuthHelper';

interface HttpResult {
  status: number;
  body: any;
  cookies: Record<string, string>;
}

function extractSetCookies(headers: http.IncomingHttpHeaders): Record<string, string> {
  const raw = headers['set-cookie'];
  const jar: Record<string, string> = {};
  if (!raw) return jar;
  const list = Array.isArray(raw) ? raw : [raw];
  for (const entry of list) {
    const firstPart = entry.split(';')[0];
    const idx = firstPart.indexOf('=');
    if (idx > -1) {
      jar[firstPart.slice(0, idx).trim()] = decodeURIComponent(
        firstPart.slice(idx + 1).trim()
      );
    }
  }
  return jar;
}

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: unknown,
  cookies: Record<string, string> = {},
  extraHeaders: Record<string, string> = {}
): Promise<HttpResult> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'HardeningTestAgent/1.0',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(cookies.mun_csrf ? { 'X-CSRF-Token': cookies.mun_csrf } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const parsed = await res.json();
  const setCookies =
    typeof (res.headers as any).getSetCookie === 'function'
      ? (res.headers as any).getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];
  return {
    status: res.status,
    body: parsed,
    cookies: extractSetCookies({ 'set-cookie': setCookies }),
  };
}

async function withTestServer(
  fn: (baseUrl: string, store: SecurityStore) => Promise<void>
): Promise<void> {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAllow = process.env.ALLOW_EPHEMERAL_DEV_AUTH;
  process.env.NODE_ENV = 'test';
  process.env.ALLOW_EPHEMERAL_DEV_AUTH = 'true';
  const store = new SecurityStore();
  const app = createApp(store, { enableRateLimit: false });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl, store);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.env.NODE_ENV = prevNodeEnv;
    if (prevAllow === undefined) delete process.env.ALLOW_EPHEMERAL_DEV_AUTH;
    else process.env.ALLOW_EPHEMERAL_DEV_AUTH = prevAllow;
  }
}

test('Staff Login Hardening: step-order enforcement, structured codes, and user/device binding', async () => {
  await withTestServer(async (baseUrl, store) => {
    // 1. Missing challenge ID returns structured required-step code
    const missCap = await reqJson(baseUrl, 'POST', '/api/auth/verify-captcha', {
      captchaId: 'cap1.missing',
      captchaAnswer: 'ABCDE',
    });
    assert.equal(missCap.status, 422);
    assert.equal(missCap.body.code, 'CAPTCHA_REQUIRED');

    const missOtp = await reqJson(baseUrl, 'POST', '/api/auth/verify-sms-otp', {
      otp: '123456',
    });
    assert.equal(missOtp.status, 422);
    assert.equal(missOtp.body.code, 'OTP_REQUIRED');

    // 2. Step 1 bound to signed device cookie A
    const devACookie = { [DEVICE_BINDING_COOKIE]: signDeviceBindingToken('DEV-AABBCCDDEE01') };
    const devBCookie = { [DEVICE_BINDING_COOKIE]: signDeviceBindingToken('DEV-AABBCCDDEE02') };
    const credRes = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/login-credentials',
      { userId: 'MC2627110002', password: 'Manager@2026!' },
      devACookie
    );
    assert.equal(credRes.status, 200);
    const ch1Id: string = credRes.body.data.challengeId;
    assert.ok(ch1Id.startsWith('ch1.'));

    // Skipping CAPTCHA -> verify-sms-otp with ch1 token fails with CAPTCHA_REQUIRED
    const skipCap = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-sms-otp',
      { challengeId: ch1Id, otp: '123456' },
      devACookie
    );
    assert.equal(skipCap.status, 403);
    assert.equal(skipCap.body.code, 'CAPTCHA_REQUIRED');

    // Prefix swapping ch1 ciphertext as ch2 fails with STEP_OUT_OF_ORDER
    const swappedPrefix = `ch2.${ch1Id.slice(4)}`;
    const swapRes = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-sms-otp',
      { challengeId: swappedPrefix, otp: '123456' },
      devACookie
    );
    assert.equal(swapRes.status, 401);
    assert.equal(swapRes.body.code, 'STEP_OUT_OF_ORDER');

    // Mismatched User-Agent rejected with STEP_OUT_OF_ORDER
    const capUa = issueTestCaptcha(store);
    const uaMismatch = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-captcha',
      { challengeId: ch1Id, captchaId: capUa.id, captchaAnswer: capUa.answer },
      devACookie,
      { 'User-Agent': 'DifferentBrowser/9.9' }
    );
    assert.equal(uaMismatch.status, 403);
    assert.equal(uaMismatch.body.code, 'STEP_OUT_OF_ORDER');

    // Mismatched signed device binding cookie rejected with STEP_OUT_OF_ORDER
    const capDev = issueTestCaptcha(store);
    const devMismatch = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-captcha',
      { challengeId: ch1Id, captchaId: capDev.id, captchaAnswer: capDev.answer },
      devBCookie
    );
    assert.equal(devMismatch.status, 403);
    assert.equal(devMismatch.body.code, 'STEP_OUT_OF_ORDER');

    // Advance legitimately to Step 3 (SMS_OTP)
    const capOk = issueTestCaptcha(store);
    const step2 = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-captcha',
      { challengeId: ch1Id, captchaId: capOk.id, captchaAnswer: capOk.answer },
      devACookie
    );
    assert.equal(step2.status, 200);
    const ch2Id: string = step2.body.data.challengeId;
    const otp: string = step2.body.data.sandboxOtpPreview;
    assert.ok(ch2Id.startsWith('ch2.') && /^\d{6}$/.test(otp));

    // Out-of-order replay of Step 2 with ch2 token fails with OTP_REQUIRED
    const capBack = issueTestCaptcha(store);
    const backToCap = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-captcha',
      { challengeId: ch2Id, captchaId: capBack.id, captchaAnswer: capBack.answer },
      devACookie
    );
    assert.equal(backToCap.status, 403);
    assert.equal(backToCap.body.code, 'OTP_REQUIRED');

    // Legacy ch3 (TOTP stage) presented out-of-order fails with TOTP_REQUIRED
    const ch3Sealed = Buffer.from(
      encryptSensitiveField(
        JSON.stringify({
          u: 'MC2627110002',
          s: 'TOTP',
          rm: false,
          ua: store.authChallenges.get(ch2Id)?.userAgentHash,
          c: Date.now(),
          e: Date.now() + 60_000,
        })
      )
    ).toString('base64url');
    const totpStageMismatch = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-sms-otp',
      { challengeId: `ch3.${ch3Sealed}`, otp },
      devACookie
    );
    assert.equal(totpStageMismatch.status, 403);
    assert.equal(totpStageMismatch.body.code, 'TOTP_REQUIRED');

    // Complete Step 3 cleanly, then replay ch2 -> 403 STEP_OUT_OF_ORDER
    const step3 = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-sms-otp',
      { challengeId: ch2Id, otp },
      devACookie
    );
    assert.equal(step3.status, 200);

    const replayCh2 = await reqJson(
      baseUrl,
      'POST',
      '/api/auth/verify-sms-otp',
      { challengeId: ch2Id, otp },
      devACookie
    );
    assert.equal(replayCh2.status, 403);
    assert.equal(replayCh2.body.code, 'STEP_OUT_OF_ORDER');
  });
});

test('Staff Login Hardening: equal credential errors, lockout cooldown, missing passwordHash guard, CAPTCHA replay', async () => {
  await withTestServer(async (baseUrl, store) => {
    const unknownRes = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC9999999999',
      password: 'WrongPassword#1',
    });
    const wrongPwRes = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'WrongPassword#1',
    });
    assert.equal(unknownRes.status, 401);
    assert.equal(wrongPwRes.status, 401);
    assert.equal(unknownRes.body.code, 'INVALID_CREDENTIALS');
    assert.equal(wrongPwRes.body.code, 'INVALID_CREDENTIALS');
    assert.equal(unknownRes.body.message, wrongPwRes.body.message);

    // Missing passwordHash must return generic 401 (never leak 500 account config error)
    const mgr = store.findUserByUserId('MC2627110002')!;
    const origHash = mgr.passwordHash;
    mgr.passwordHash = '';
    const missingHashRes = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'WrongPassword#1',
    });
    mgr.passwordHash = origHash;
    assert.equal(missingHashRes.status, 401);
    assert.equal(missingHashRes.body.code, 'INVALID_CREDENTIALS');
    assert.equal(missingHashRes.body.message, unknownRes.body.message);

    // Lockout after 5 failures with identical message on attempt 5 and locked follow-ups
    mgr.failedLoginAttempts = 0;
    mgr.lockedUntil = null;
    for (let i = 0; i < 4; i += 1) {
      const r = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
        userId: 'MC2627110002',
        password: 'WrongPassword#1',
      });
      assert.equal(r.status, 401);
      assert.equal(r.body.code, 'INVALID_CREDENTIALS');
    }
    const fifth = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'WrongPassword#1',
    });
    assert.equal(fifth.status, 423);
    assert.equal(fifth.body.code, 'ACCOUNT_LOCKED');

    const lockedValid = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'Manager@2026!',
    });
    assert.equal(lockedValid.status, 423);
    assert.equal(lockedValid.body.code, 'ACCOUNT_LOCKED');
    assert.equal(fifth.body.message, lockedValid.body.message);

    // After cooldown expires, valid login proceeds again
    mgr.lockedUntil = Date.now() - 1000;
    const afterCooldown = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'Manager@2026!',
    });
    assert.equal(afterCooldown.status, 200);
    const ch1Id: string = afterCooldown.body.data.challengeId;

    // Invalid CAPTCHA -> 422 CAPTCHA_REQUIRED + replay rejected
    const cap = issueTestCaptcha(store);
    const badCap = await reqJson(baseUrl, 'POST', '/api/auth/verify-captcha', {
      challengeId: ch1Id,
      captchaId: cap.id,
      captchaAnswer: 'ZZZZZ',
    });
    assert.equal(badCap.status, 422);
    assert.equal(badCap.body.code, 'CAPTCHA_REQUIRED');
    assert.ok(badCap.body.data?.captcha?.challengeId);

    const replayCap = await reqJson(baseUrl, 'POST', '/api/auth/verify-captcha', {
      challengeId: ch1Id,
      captchaId: cap.id,
      captchaAnswer: cap.answer,
    });
    assert.equal(replayCap.status, 422);
    assert.equal(replayCap.body.code, 'CAPTCHA_REQUIRED');
  });
});

test('Staff Login Hardening: OTP expiry/attempt limits, TOTP one-time-use & 410, redaction, customPermissions guard, and valid role logins', async () => {
  await withTestServer(async (baseUrl, store) => {
    // 1. Valid OTP flow setup
    const cred = await reqJson(baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627110002',
      password: 'Manager@2026!',
    });
    assert.equal(cred.status, 200);
    const cap = issueTestCaptcha(store);
    const step2 = await reqJson(baseUrl, 'POST', '/api/auth/verify-captcha', {
      challengeId: cred.body.data.challengeId,
      captchaId: cap.id,
      captchaAnswer: cap.answer,
    });
    assert.equal(step2.status, 200);
    const ch2Id: string = step2.body.data.challengeId;

    // Malformed OTP format -> 422 OTP_REQUIRED
    const badFmt = await reqJson(baseUrl, 'POST', '/api/auth/verify-sms-otp', {
      challengeId: ch2Id,
      otp: '12AB',
    });
    assert.equal(badFmt.status, 422);
    assert.equal(badFmt.body.code, 'OTP_REQUIRED');

    // Attempt limits -> 401 OTP_INVALID x5, then 429 OTP_MAX_ATTEMPTS
    for (let i = 0; i < 5; i += 1) {
      const r = await reqJson(baseUrl, 'POST', '/api/auth/verify-sms-otp', {
        challengeId: ch2Id,
        otp: '000000',
      });
      assert.equal(r.status, 401);
      assert.equal(r.body.code, 'OTP_INVALID');
    }
    const maxRes = await reqJson(baseUrl, 'POST', '/api/auth/verify-sms-otp', {
      challengeId: ch2Id,
      otp: step2.body.data.sandboxOtpPreview,
    });
    assert.equal(maxRes.status, 429);
    assert.equal(maxRes.body.code, 'OTP_MAX_ATTEMPTS');

    // Expired OTP -> 400 OTP_EXPIRED
    const chRec = store.authChallenges.get(ch2Id)!;
    chRec.otpAttempts = 0;
    chRec.otpExpiresAt = Date.now() - 1000;
    const expRes = await reqJson(baseUrl, 'POST', '/api/auth/verify-sms-otp', {
      challengeId: ch2Id,
      otp: step2.body.data.sandboxOtpPreview,
    });
    assert.equal(expRes.status, 400);
    assert.equal(expRes.body.code, 'OTP_EXPIRED');

    // Sealed ch2 fallback preserves encoded otpAttempts (oa) instead of resetting to 0
    const ch2WithAttempts = Buffer.from(
      encryptSensitiveField(
        JSON.stringify({
          r: 'nonce1',
          u: 'MC2627110002',
          rm: false,
          ua: chRec.userAgentHash,
          c: Date.now(),
          e: Date.now() + 60_000,
          s: 'SMS_OTP',
          oid: 'salt1',
          oh: 'deadbeef'.repeat(8),
          oa: 5,
          oe: Date.now() + 60_000,
          or: Date.now() + 30_000,
          ds: 'SANDBOX',
        })
      )
    ).toString('base64url');
    const preservedAttemptsRes = await reqJson(baseUrl, 'POST', '/api/auth/verify-sms-otp', {
      challengeId: `ch2.${ch2WithAttempts}`,
      otp: '123456',
    });
    assert.equal(preservedAttemptsRes.status, 429);
    assert.equal(preservedAttemptsRes.body.code, 'OTP_MAX_ATTEMPTS');

    // TOTP endpoint stays permanently removed (410, code TOTP_REMOVED)
    const totpGone = await reqJson(baseUrl, 'POST', '/api/auth/verify-totp', {
      challengeId: 'ch3.legacy',
      code: '123456',
    });
    assert.equal(totpGone.status, 410);
    assert.equal(totpGone.body.code, 'TOTP_REMOVED');

    // TOTP one-time-use step guard rejects replay
    const mgr = store.findUserByUserId('MC2627110002')!;
    const origStep = mgr.lastTotpStepUsed;
    mgr.lastTotpStepUsed = undefined;
    assert.equal(store.recordTotpStepIfUnused(mgr, 59000000), true);
    assert.equal(store.recordTotpStepIfUnused(mgr, 59000000), false);
    assert.equal(store.recordTotpStepIfUnused(mgr, 58999999), false);
    assert.equal(store.recordTotpStepIfUnused(mgr, 59000001), true);
    mgr.lastTotpStepUsed = origStep;

    // Redaction guard removes passwords, OTPs, TOTP codes, tokens, and cookies
    const redacted = redactSensitiveErrorText(
      'err password=MySecret123 otp=654321 totpCode=112233 token=abc ch1.secretdata sess1.tokendata mun_session=xyz999 Bearer supersecret'
    );
    for (const leaked of ['MySecret123', '654321', '112233', 'ch1.secretdata', 'sess1.tokendata', 'xyz999', 'supersecret']) {
      assert.equal(redacted.includes(leaked), false, `Expected "${leaked}" to be redacted from: ${redacted}`);
    }

    // Defensive customPermissions null/undefined guard
    const origCustom = mgr.customPermissions;
    (mgr as any).customPermissions = undefined;
    const perms = store.getEffectivePermissions(mgr);
    assert.equal(typeof perms, 'object');
    mgr.customPermissions = origCustom;

    // Existing valid Manager and Admin 3-layer logins keep working cleanly
    const mgrLogin = await performFourLayerLogin(baseUrl, store, 'MC2627110002', 'Manager@2026!');
    assert.equal(mgrLogin.user.userId, 'MC2627110002');
    assert.ok(mgrLogin.cookies.mun_session);

    const adminLogin = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105');
    assert.equal(adminLogin.user.userId, 'MC2627110001');
    assert.ok(adminLogin.cookies.mun_session);
  });
});
