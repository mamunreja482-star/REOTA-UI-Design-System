import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function collectFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

test('Phase 2 & 3: Canonical LoginPage UI, branding, single-screen 4-layer layout, and legacy regression lock', () => {
  const loginTsx = fs.readFileSync(path.join(ROOT, 'frontend/pages/LoginPage.tsx'), 'utf8');
  const brandLogoTsx = fs.readFileSync(path.join(ROOT, 'frontend/components/BrandLogo.tsx'), 'utf8');
  const brandTs = fs.readFileSync(path.join(ROOT, 'frontend/assets/brand.ts'), 'utf8');
  const appTsx = fs.readFileSync(path.join(ROOT, 'frontend/App.tsx'), 'utf8');

  // Official branding & logo asset
  const newLogoRelPath = '/assets/aistudio/Gemini_Generated_Image_lz83fxlz83fxlz83_0da92117.png';
  assert.ok(brandTs.includes("name: 'MUN COMPUTER'"));
  assert.ok(brandTs.includes("portalSubtitle: 'Business Management System'"));
  assert.ok(brandTs.includes("portalRestrictedNotice: 'Restricted — Authorised Personnel Only'"));
  assert.equal(
    brandTs.includes('SECURE LOGIN PORTAL'),
    false,
    'Legacy "SECURE LOGIN PORTAL" subtitle must remain replaced by "Business Management System"'
  );
  assert.ok(brandTs.includes("copyrightNotice: '© 2026 MUN COMPUTER. All Rights Reserved.'"));
  assert.ok(brandTs.includes(`logoPath: '${newLogoRelPath}'`));
  assert.ok(brandTs.includes(`loginLogoPath: '${newLogoRelPath}'`));
  assert.ok(
    fs.existsSync(path.join(ROOT, 'public', newLogoRelPath.replace(/^\//, ''))),
    'Permanent official logo file must exist in public/assets/aistudio/'
  );
  assert.ok(brandLogoTsx.includes("variant === 'login'"));
  assert.ok(brandLogoTsx.includes('mun-login-logo-frame'));
  assert.ok(loginTsx.includes('<BrandLogo variant="login" />'));

  // Required approved screenshot copy & UI elements (Official Login Modal)
  assert.ok(loginTsx.includes('Official Login'));
  assert.ok(loginTsx.includes('mun-login-modal-backdrop'));
  assert.ok(loginTsx.includes('Close login modal'));
  assert.ok(loginTsx.includes('{BRAND.name}'));
  assert.equal(
    loginTsx.includes('{BRAND.portalSubtitle}'),
    false,
    'Approved Official Login modal must omit the "Business Management System" subtitle'
  );
  assert.equal(
    loginTsx.includes('mun-login-tabs'),
    false,
    'Approved Official Login modal must omit the Login / Password Reset tab strip'
  );
  assert.equal(
    loginTsx.includes('mun-login-trust-row'),
    false,
    'Approved Official Login modal must omit the bottom security badge bar'
  );
  assert.ok(loginTsx.includes('{BRAND.portalRestrictedNotice}'));
  assert.ok(loginTsx.includes('User ID'));
  assert.equal(
    loginTsx.includes('User ID or Registered Email'),
    false,
    'LoginPage must use concise "User ID" label rather than "User ID or Registered Email"'
  );
  assert.ok(loginTsx.includes('Password'));
  assert.ok(loginTsx.includes('Show password') && loginTsx.includes('Hide password'));
  assert.ok(loginTsx.includes('Security CAPTCHA'));
  assert.ok(loginTsx.includes('Refresh'));
  assert.ok(loginTsx.includes('Enter 5-character CAPTCHA'));
  assert.ok(loginTsx.includes('SMS OTP'));
  assert.ok(loginTsx.includes('Send OTP'));
  assert.ok(loginTsx.includes('Enter 6-digit OTP'));
  assert.ok(loginTsx.includes('Keep session active (up to 4 hrs)'));
  assert.ok(loginTsx.includes('Forgot Password?'));
  assert.ok(loginTsx.includes("'Continue'"));
  assert.ok(loginTsx.includes('Version v{BRAND.baseVersion}'));
  assert.ok(loginTsx.includes('{BRAND.copyrightNotice}'));

  // Exact ordering inside the Official Login modal JSX render
  const modalStart = loginTsx.indexOf('id="official-login-card"');
  assert.ok(modalStart > 0);
  const idxHeading = loginTsx.indexOf('mun-login-heading', modalStart);
  const idxRestricted = loginTsx.indexOf('{BRAND.portalRestrictedNotice}', modalStart);
  const idxUser = loginTsx.indexOf('id="erp-user-id"', modalStart);
  const idxPwd = loginTsx.indexOf('id="erp-password"', modalStart);
  const idxCap = loginTsx.indexOf('Security CAPTCHA', modalStart);
  const idxOtp = loginTsx.indexOf('SMS OTP', modalStart);
  const idxSendOtp = loginTsx.indexOf('<span>Send OTP</span>', modalStart);
  const idxEnterOtp = loginTsx.indexOf('Enter 6-digit OTP', modalStart);
  const idxKeep = loginTsx.indexOf('Keep session active (up to 4 hrs)', modalStart);
  const idxCta = loginTsx.indexOf("'Continue'", modalStart);
  assert.ok(
    idxHeading > modalStart &&
      idxRestricted > idxHeading &&
      idxUser > idxRestricted &&
      idxPwd > idxUser &&
      idxCap > idxPwd &&
      idxOtp > idxCap &&
      idxSendOtp > idxOtp &&
      idxEnterOtp > idxSendOtp &&
      idxKeep > idxEnterOtp &&
      idxCta > idxKeep,
    'Approved Official Login modal elements must appear in exact visual order (Send OTP before Enter 6-digit OTP)'
  );

  // Forbidden legacy login copy (must fail if older designs ever return)
  for (const legacyText of [
    'Sign in to your account',
    '4-Layer Enterprise Security Portal',
    'Remember Session (4h)',
    'Continue to Security CAPTCHA',
    'Verify CAPTCHA & Send SMS OTP',
    'Step 2: Security CAPTCHA',
    'SECURE LOGIN PORTAL',
    '→ Send OTP & Login',
  ]) {
    assert.equal(
      loginTsx.includes(legacyText),
      false,
      `Forbidden legacy login phrasing "${legacyText}" detected in LoginPage.tsx`
    );
  }

  // Canonical single-source routing & absence of duplicate LoginPage implementations
  assert.ok(appTsx.includes("import { LoginPage } from './pages/LoginPage';"));
  assert.ok(appTsx.includes('<LoginPage'));
  const frontendAndSrcFiles = [
    ...collectFiles(path.join(ROOT, 'frontend')),
    ...collectFiles(path.join(ROOT, 'src')),
  ].map((p) => path.relative(ROOT, p).replace(/\\/g, '/'));
  const loginFiles = frontendAndSrcFiles.filter((rel) => /login/i.test(path.basename(rel)));
  assert.deepEqual(
    loginFiles.sort(),
    ['frontend/css/login-lock.css', 'frontend/pages/LoginPage.tsx'],
    `Unexpected duplicate login files found: ${loginFiles.join(', ')}`
  );
});

test('Phase 4: Permanent CSS Design Token Lock, dark-mode immunity, and responsive desktop/mobile rules', () => {
  const lockCss = fs.readFileSync(path.join(ROOT, 'frontend/css/login-lock.css'), 'utf8');
  const indexCss = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  const loginTsx = fs.readFileSync(path.join(ROOT, 'frontend/pages/LoginPage.tsx'), 'utf8');

  assert.ok(
    indexCss.includes('../frontend/css/login-lock.css'),
    'src/index.css must import canonical ../frontend/css/login-lock.css after Tailwind'
  );

  const requiredTokens = [
    '--mun-login-bg',
    '--mun-login-card-bg',
    '--mun-login-card-width',
    '--mun-login-logo-width',
    '--mun-login-logo-height',
    '--mun-login-input-bg',
    '--mun-login-input-border',
    '--mun-login-text',
    '--mun-login-heading',
    '--mun-login-primary',
    '--mun-login-radius',
    '--mun-login-shadow',
    '--mun-login-spacing',
    '--mun-login-footer',
  ];
  for (const token of requiredTokens) {
    assert.ok(lockCss.includes(`${token}:`), `login-lock.css must define scoped CSS token ${token}`);
  }

  // Scoped shell isolation, modal backdrop, logo box sizing, desktop/mobile breakpoints
  assert.ok(lockCss.includes('.mun-login-shell'));
  assert.ok(lockCss.includes('.mun-login-modal-backdrop'));
  assert.ok(lockCss.includes('.mun-login-restricted'));
  assert.ok(lockCss.includes('color-scheme: light'));
  assert.ok(lockCss.includes('29.375rem') || lockCss.includes('470px'));
  assert.ok(lockCss.includes('16.25rem') || lockCss.includes('260px'));
  assert.ok(lockCss.includes('7.1875rem') || lockCss.includes('115px'));
  assert.ok(lockCss.includes('object-fit: contain'));
  assert.ok(lockCss.includes('@media (min-width: 640px)'));
  assert.ok(lockCss.includes('@media (max-width: 479px)'));
  assert.equal(
    lockCss.includes('!important'),
    false,
    'login-lock.css should enforce specificity cleanly without !important hacks'
  );
  assert.equal(
    /\bdark:/i.test(loginTsx),
    false,
    'Canonical LoginPage.tsx must not contain Tailwind dark: overrides that alter the approved design'
  );
});

test('Phase 5 & 6: 3-Layer Server Authentication preserved, Auto-Updater guarded, and Lock Doc intact', () => {
  const loginTsx = fs.readFileSync(path.join(ROOT, 'frontend/pages/LoginPage.tsx'), 'utf8');
  const autoUpdaterTs = fs.readFileSync(path.join(ROOT, 'frontend/services/autoUpdater.ts'), 'utf8');
  const lockDoc = fs.readFileSync(path.join(ROOT, 'docs/LOGIN-DESIGN-LOCK.md'), 'utf8');

  for (const endpoint of [
    '/api/auth/captcha',
    '/api/auth/login-credentials',
    '/api/auth/verify-captcha',
    '/api/auth/resend-otp',
    '/api/auth/verify-sms-otp',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
  ]) {
    assert.ok(loginTsx.includes(endpoint), `LoginPage must invoke real backend endpoint ${endpoint}`);
  }

  for (const forbidden of [
    '/api/auth/verify-totp',
    '/api/auth/login-step1-send-otp',
    'sendStep1ClientOtp',
    'verifyUserCredentialsInFirestore',
    'signInFirebaseWithEmailPassword',
    'Continue with Google',
    'GoogleAuthProvider',
    'signInWithPopup',
  ]) {
    assert.equal(loginTsx.includes(forbidden), false, `Forbidden legacy bypass "${forbidden}" found in LoginPage`);
  }

  assert.ok(loginTsx.includes('resolveCaptchaImageSrc') && loginTsx.includes('data:image/svg+xml;utf8,'), 'LoginPage must convert raw SVG CAPTCHA into a valid data:image/svg+xml URI');

  // Auto-updater dev & downgrade protection
  assert.ok(autoUpdaterTs.includes('env?.DEV'), 'autoUpdater must skip reload polling during dev runtime');
  assert.ok(autoUpdaterTs.includes('remoteBuiltMs <= currentBuiltMs'), 'autoUpdater must prevent stale manifest downgrade reloads');
  assert.ok(autoUpdaterTs.includes('data-mun-login-active-challenge'), 'autoUpdater must defer reloads during active 4-layer login challenge');

  // Lock doc verification
  assert.ok(
    lockDoc.includes(
      'The approved MUN COMPUTER Login Page design is protected. Future feature development must reuse the canonical LoginPage component. Do not recreate, replace, redesign or modify its visual structure without explicit owner approval.'
    )
  );
  assert.ok(lockDoc.includes('frontend/pages/LoginPage.tsx'));
  assert.ok(lockDoc.includes('frontend/css/login-lock.css'));
  assert.ok(lockDoc.includes('MUN COMPUTER'));
  assert.ok(lockDoc.includes('Restricted — Authorised Personnel Only'));

  // Package test script & gitignore lock verification so GitHub clones keep the lock enforced
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    scripts?: { test?: string };
  };
  assert.ok(
    pkgJson.scripts?.test?.includes('tests/login_ui_lock.test.ts'),
    'package.json test script must include tests/login_ui_lock.test.ts'
  );
});
