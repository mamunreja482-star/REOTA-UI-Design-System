# MUN COMPUTER ERP — PERMANENT LOGIN DESIGN LOCK

The approved MUN COMPUTER Login Page design is protected. Future feature development must reuse the canonical LoginPage component. Do not recreate, replace, redesign or modify its visual structure without explicit owner approval.

---

## 1. Canonical Source Paths (Single Source of Truth)

- **Canonical Login Component:** `frontend/pages/LoginPage.tsx`
- **Canonical Login Stylesheet & Tokens:** `frontend/css/login-lock.css` (imported via `src/index.css`)
- **Canonical Branding & Assets:** `frontend/components/BrandLogo.tsx`, `frontend/assets/brand.ts`
- **Canonical Mount Points:** `frontend/App.tsx` (unauthenticated `!currentUser` and password reset `firebaseResetOobCode`)
- **Automated Regression Lock:** `tests/login_ui_lock.test.ts`

---

## 2. Scoped CSS Design Token Architecture

All login page visual geometry and colors are controlled centrally via scoped CSS custom properties inside `.mun-login-shell` in `frontend/css/login-lock.css`:

- `--mun-login-bg` (Light grey page background)
- `--mun-login-card-bg` (White card surface)
- `--mun-login-card-width` (`~470px` desktop card width)
- `--mun-login-logo-width` / `--mun-login-logo-height` (`~260px × 115px` desktop white rounded logo frame with `object-fit: contain`)
- `--mun-login-input-bg` / `--mun-login-input-border` (Light blue input fields)
- `--mun-login-text` / `--mun-login-heading` / `--mun-login-primary` (Typography, `MUN COMPUTER` + red italic `Restricted — Authorised Personnel Only` modal header, & flat crimson `Continue` CTA)
- `--mun-login-radius` / `--mun-login-shadow` / `--mun-login-spacing` / `--mun-login-footer`

Global dark mode (`html.dark`), `frontend/css/theme.css`, and unrelated Tailwind utilities must never override `.mun-login-shell`.

---

## 3. Mandatory Rules for Future AI & Developer Updates

1. **Never replace the canonical `LoginPage` (`frontend/pages/LoginPage.tsx`).**
2. **Never recreate an older login component or duplicate login layout anywhere else in `frontend/` or `src/`.**
3. **Never remove login design tokens (`--mun-login-*`) or change `frontend/css/login-lock.css` import order in `src/index.css`.**
4. **Never change approved visual styling, modal overlay design (opened via `"Official Login"` button, no subtitle, no Login/Password Reset tabs, no bottom security badge bar), logo dimensions, header copy (`MUN COMPUTER` / `Restricted — Authorised Personnel Only`), `Enter 5-character CAPTCHA` placeholder, or `Continue` CTA copy during unrelated feature updates.**
5. **Strictly preserve the 3-layer server-side authentication sequence (`User ID/Email + Password` → `Dynamic CAPTCHA` → `Fast2SMS OTP`; Google Authenticator TOTP permanently removed from Node.js/login UI while leaving legacy `users/*/private` TOTP records intact).**
6. **Run `npx tsx --test tests/login_ui_lock.test.ts` (included in `npm test`, plus `npm run lint` and `npm run build`) after every relevant source modification.**
7. **Fix any regression failures before declaring an update complete.**

