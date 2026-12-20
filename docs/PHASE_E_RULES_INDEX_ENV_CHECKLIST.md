# PHASE E — Firestore Rules, Index & Environment Variables Checklist

> **Environment Scope:** Checklist ONLY — **do NOT deploy** `firestore.rules`, modify IAM, or change Vercel environment variables from this step.
> **Critical Project Separation Warning:**
> - `.firebaserc` targets **`appmuncomputerorg`** (`PRODUCTION`).
> - `firebase-applet-config.json` in the AI Studio sandbox points to **`gen-lang-client-0356883637`** (`ai-studio-remixreotauidesi-ef5d1268-7926-4f66-972b-8182af192ec8`).
> - **NEVER** deploy sandbox config into production or overwrite the `VITE_FIREBASE_*` freeze on Vercel without explicit owner unlock.

---

## 1. Firestore Rules Deployment Checklist (`firestore.rules`)

All 12 Feedback & Rewards collections are locked with `allow read, write: if false;` (Admin SDK `/api/*` only):

| Collection | Rules Line | Expected Rule | Status |
| --- | --- | --- | --- |
| `rewardAuditLogs` | `firestore.rules:513` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `rewardSettings` | `firestore.rules:545` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `rewardScratchCards` | `firestore.rules:546` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `rewardReferralEarnings` | `firestore.rules:547` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `rewardLedger` | `firestore.rules:548` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `rewardDailyPools` | `firestore.rules:549` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `rewardWalletGuards` | `firestore.rules:550` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `rewardAdjustmentRequests` | `firestore.rules:551` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `rewardExceptions` | `firestore.rules:552` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `feedbackRequestTokens` | `firestore.rules:553` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `smsOutbox` | `firestore.rules:554` | `allow read, write: if false;` | VERIFIED (LOCAL file) |
| `feedbacks` | `firestore.rules:574` | `allow read, write: if false;` | VERIFIED (LOCAL file) |

Pre-deploy verification steps (owner-side, **NOT** yet executed):
- [ ] Confirm global default-deny (`match /{document=**} { allow read, write: if false; }`) remains intact (`firestore.rules:33-35`).
- [ ] Confirm pinned Master Admin UID/email and pinned Manager exclusion (`firestore.rules:86-123`) match approved governance.
- [ ] Confirm no `DRAFT_firestore.rules` changes are accidentally mixed in.
- [ ] Run rules emulator unit tests (`@firebase/rules-unit-testing`) verifying all 12 collections deny direct client reads/writes for unauthenticated, Customer, Staff, Manager, and Secondary Admin tokens.
- [ ] Dry-run syntax check before any owner-approved deploy:
  ```powershell
  Set-Location "C:\Users\Mamun\Downloads\MUN-COMPUTER-ERP-GITHUB-REFERENCE"
  npx firebase-tools deploy --only firestore:rules --project appmuncomputerorg --dry-run
  ```
- [ ] Compare currently active rules in Firebase Console (`appmuncomputerorg`) against local `firestore.rules` and save a backup copy of the active production rules before publishing.
- [ ] Wait for explicit owner written approval before running without `--dry-run`.

---

## 2. Firestore Index Deployment Checklist

- **Observed Repo State (`LOCAL`):** No `firestore.indexes.json` exists in the repo, and `firebase.json` defines only `"rules": "firestore.rules"` (lines 2–4).
- **Observed Query Pattern:** Rewards and feedback queries currently run against hydrated collections in `server/firestoreRepo.ts` / `server/erpStore.ts` rather than multi-field compound `.where(...).orderBy(...)` Firestore queries.
- **Pre-Release Checks:**
  - [ ] Confirm no `FAILED_PRECONDITION: The query requires an index` errors appear during Staging tests against Firestore Emulator or Staging DB.
  - [ ] If any new direct compound Firestore query is added later (e.g., querying `smsOutbox` by `status + nextAttemptAt` or `rewardLedger` by `customerId + createdAt`), export and version `firestore.indexes.json` and update `firebase.json` **before** releasing.
  - [ ] Verify existing production indexes in Firebase Console (`appmuncomputerorg` → Firestore → Indexes) remain untouched.

---

## 3. Environment Variables Verification Checklist (Names Only — Zero Secrets in Repo)

> **Security Rule:** Verify **presence and non-empty values** in Vercel / Secret Manager dashboards only. **Never** print, paste, commit, or screenshot actual secret values.

### Core Runtime & Security (Server-Side)
- [ ] `APP_ENV` (must be `production` on Vercel Production)
- [ ] `ALLOWED_ORIGINS` / `FRONTEND_URL` (matches live origin only)
- [ ] `ALLOW_SANDBOX_OTP` (must be `false` or unset on Production — **never** `true`!)
- [ ] `ALLOW_EPHEMERAL_DEV_AUTH` (must be `false` or unset on Production)
- [ ] `SESSION_SECRET` (strong unique value; rotate with `SESSION_SECRET_PREVIOUS` if needed)
- [ ] `JWT_SECRET` (strong unique value; `JWT_TTL_MINUTES`)
- [ ] `DATA_ENCRYPTION_KEY` (required for encrypted PII/data; keep `DATA_ENCRYPTION_KEY_PREVIOUS` if rotating)
- [ ] `TOTP_ENCRYPTION_KEY` (required — **do not alter** or existing Admin/Manager TOTP secrets become unreadable!)
- [ ] `RECOVERY_CODE_HMAC_KEY`
- [ ] `CRON_SECRET` / `CF_PROXY_SHARED_SECRET` (if Cloudflare worker / scheduled endpoints are active)
- [ ] `TRUSTED_PROXY_IPS` (if reverse-proxy IP trust is configured)

### Firebase Admin & Project Identity
- [ ] `FIREBASE_PROJECT_ID` (`appmuncomputerorg` on Production)
- [ ] `GOOGLE_CLOUD_PROJECT` (`appmuncomputerorg` on Production)
- [ ] `FIREBASE_DATABASE_ID` (`(default)`)
- [ ] `FIREBASE_STORAGE_BUCKET` (`appmuncomputerorg.firebasestorage.app`)
- [ ] `FIREBASE_SERVICE_ACCOUNT_JSON` **or** `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` (or `FIREBASE_USE_ADC=true` on Cloud Run backup worker)
- [ ] `FIRESTORE_EMULATOR_HOST` (**MUST BE UNSET** on Staging/Production!)

### Backup & Recovery Worker (`deploy/setup-cloud-backup.sh`)
- [ ] `BACKUP_GCS_BUCKET` (`appmuncomputerorg-mun-backups`)
- [ ] `BACKUP_CLOUD_RUN_URL` / `CLOUD_BACKUP_ENDPOINT`
- [ ] `BACKUP_SERVICE_AUTH_TOKEN` (stored in Secret Manager `mun-backup-service-token`)
- [ ] `BACKUP_MASTER_KEY` / `BACKUP_MASTER_KEYS_JSON`
- [ ] `CLOUD_SCHEDULER_SA_EMAIL` / `CLOUD_SCHEDULER_AUDIENCE`
- [ ] `RECOVERY_PROJECT_ID` (non-production project used for restore drills)

### SMS / Fast2SMS (Owner-Controlled — Live Keys Never in Repo)
- [ ] `FAST2SMS_API_KEY` (or `SMS_API_KEY`) — confirm DLT-approved production key
- [ ] `FAST2SMS_SENDER_ID` (or `SMS_SENDER_ID`)
- [ ] `FAST2SMS_ROUTE` (DLT route for India production)
- [ ] `FAST2SMS_ENTITY_ID`
- [ ] `FAST2SMS_TEMPLATE_ID` and specific template vars (`FAST2SMS_TEMPLATE_ID_LOGIN_OTP`, `FAST2SMS_TEMPLATE_ID_PAYMENT_RECEIVED`, `FAST2SMS_TEMPLATE_ID_SERVICE_REQUEST`, `FAST2SMS_TEMPLATE_ID_TASK_COMPLETED`, etc.)
- [ ] `FAST2SMS_ALLOW_QUICK_FALLBACK` (confirm intended setting — typically `false` in DLT production)
- [ ] `FAST2SMS_TIMEOUT_MS`
- [ ] `DISABLE_DEFAULT_FAST2SMS`

### Frontend Build Vars (`VITE_*` — **FROZEN on Vercel unless owner explicitly unlocks**)
- [ ] `VITE_FIREBASE_API_KEY`
- [ ] `VITE_FIREBASE_AUTH_DOMAIN`
- [ ] `VITE_FIREBASE_PROJECT_ID`
- [ ] `VITE_FIREBASE_STORAGE_BUCKET`
- [ ] `VITE_FIREBASE_MESSAGING_SENDER_ID`
- [ ] `VITE_FIREBASE_APP_ID`
- [ ] `VITE_FIREBASE_DATABASE_ID`
- [ ] `VITE_FIREBASE_EMULATOR_HOST` (**MUST BE UNSET** on Staging/Production!)
- [ ] `VITE_APP_ENV`, `VITE_API_BASE_URL`, `VITE_CAPTCHA_SITE_KEY`

### Owner-Side Secret-Scan Check (Windows PowerShell)
```powershell
Set-Location "C:\Users\Mamun\Downloads\MUN-COMPUTER-ERP-GITHUB-REFERENCE"
# Confirm no .env files or service-account JSON keys are tracked in Git
git ls-files | Select-String -Pattern "\.env$|service-account|private.*key|\.pem$"
```
*(Should return empty output. Never commit `.env` or downloaded credentials.)*
