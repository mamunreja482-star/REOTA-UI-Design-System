# PHASE E — Staging Test Plan (Feedback & Rewards)

> **Environment Scope:** `STAGING` only (non-production project / emulator). **Never execute destructive or synthetic test cases against `PRODUCTION (appmuncomputerorg)`.**
> **Release Gate Status:** PREPARATION ONLY — no code deployed, no production changes made.
> **Note on Current Repo Gaps (Devil's Advocate Flag):**
> - Nav labels support EN / BN / HI (`frontend/i18n/translations.ts:110,233,356`), whereas full interior screen copy inside `CustomerFeedbackPage.tsx` and `RewardsWorkspacePanels.tsx` still contains hardcoded English strings (Phase C2 was skipped when moving to Phase D). Test what exists and record gaps for sign-off.
> - `smsOutbox` retries, dedupe, consent gating, and `DEAD_LETTER` logic exist in `server/rewardsControls.ts`, and `server/fast2smsService.ts` exists for OTP/transactional SMS; **do not** point Staging at real customer numbers or live Fast2SMS credentials during automated tests.

---

## Pre-Test Setup (Windows PowerShell)

```powershell
Set-Location "C:\Users\Mamun\Downloads\MUN-COMPUTER-ERP-GITHUB-REFERENCE"

# 1) Static checks
npm run lint
npm run build

# 2) Automated unit/integration suites (LOCAL)
npx tsx --test tests/login_ui_lock.test.ts tests/rewards_hardening.test.ts tests/r1_1_expired_unscratched.test.ts tests/r1_2_feedback_squatting.test.ts tests/r1_3_feedback_duplicate_post.test.ts tests/r1_4_refund_restores_wrong_card.test.ts tests/r1_5_spent_prize_refund.test.ts tests/step_b_feedback_complete.test.ts tests/phase_c1_rewards_screens.test.ts

# 3) Real Firestore Emulator multi-process concurrency suite (requires Java + firebase-tools)
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
# Run in Terminal A: npx firebase-tools emulators:start --only firestore --project demo-mun-erp
# Run in Terminal B:
npm run test:emulator
```

---

## Test Matrix (14 Mandatory Areas)

| # | Area | Scenario & Steps | Expected Result | Evidence to Capture |
| --- | --- | --- | --- | --- |
| 1 | **Duplicate feedback** | Submit `POST /api/erp/feedback` twice for the same invoice/customer/service. Then submit a second feedback with a different invoice. | Duplicate submission rejected or returns existing record with no second reward card issued. Rating `1` (of 10) is eligible for a reward on the public token path just like rating `10`. | HTTP responses, `/feedbacks` doc count, `/rewardScratchCards` count |
| 2 | **Public token reuse / expiry** | Generate token via `POST /api/erp/feedback/tokens`. (a) Read `GET /api/public/feedback-token/:token` (valid). (b) Submit `POST /api/public/feedback-token/:token`. (c) Re-submit same token. (d) Submit an expired token. (e) Inspect `feedbackRequestTokens` doc. | First submit succeeds and marks `claimed: true`. Reuse returns error (no second feedback/card). Expired token rejected. Stored doc contains SHA-256 `tokenHash` only (no raw token). | API responses (redacted token), Firestore doc screenshot |
| 3 | **Unrevealed prize hidden for all roles** | Issue a scratch card (`status: 'UNSCRATCHED'`). Call `GET /api/erp/rewards/summary`, `GET /api/erp/rewards/customer/:customerId`, `GET /api/erp/rewards/reports`, and `GET /api/erp/rewards/reports/export` as **Customer**, **Staff**, **Manager**, **Auditor**, and **Master Admin**. Open UI tabs `Digital Scratch Cards` and Customer 360 `Rewards`. | Zero prize fields (`prizeAmount`, `prizeAmountPaisa`, `remainingAmount`, `outcome`) leaked to **any** role including Master Admin while `UNSCRATCHED`. UI shows `"Scratch to reveal"`. Only aggregate pool liability appears in dashboard totals. | JSON payload captures (per role), CSV export snippet, UI screenshots |
| 4 | **Duplicate reveal** | Fire 20 parallel `POST /api/erp/rewards/scratch/:cardId/reveal` requests (single instance and 2 instances via `npm run test:emulator`). | Exactly **1** `EARN` ledger entry created; card transitions to `SCRATCHED` once; wallet balance credited exactly once; zero reconciliation exceptions. | Test output log + `/rewardLedger` query count |
| 5 | **Redeem (normal / above balance / twice / parallel)** | (a) Normal partial redeem respecting `maxRedemptionPercent`. (b) Redeem amount > available wallet balance. (c) Redeem same invoice twice sequentially. (d) Fire 20 parallel redeems for the same invoice and 20 parallel redeems for different invoices competing for one wallet. | (a) Succeeds; wallet and card `remainingAmount` decrease atomically. (b) Blocked/capped safely (balance never negative). (c) Exactly 1 debit. (d) Same invoice → 1 debit; competing invoices → total debited ≤ balance; zero exceptions from `runRewardReconciliationJob()`. | API responses, emulator output, ledger sum vs wallet projection |
| 6 | **Refund after redeem** | Earn scratch card → redeem part/all on Invoice B → refund Invoice B. Repeat if original card is expired. | Redeemed amount restored **only** to the exact source card(s) tracked in `cardAllocations` (or logs `REVERSAL_CARD_EXPIRED` exception if expired). Ledger sum matches card projection. | `/rewardLedger` entries (`REVERSAL`), `/rewardExceptions` |
| 7 | **Refund after prize spent (`RECOVERY_DUE`)** | Invoice A earns scratch prize (or referral earning) → customer spends prize on Invoice B → refund Invoice A. | System does **not** force wallet balance negative. Logs a `RECOVERY_DUE` ledger entry and creates a `SPENT_PRIZE_RECOVERY_DUE` exception requiring maker-checker approval before recovery. | `/rewardLedger` (`RECOVERY_DUE`), `/rewardExceptions` (`OPEN`) |
| 8 | **Expired card blocked** | Create/backdate an `UNSCRATCHED` card past `expiresAt` and an `SCRATCHED` card with remaining balance past `expiresAt`. Attempt reveal and redeem. | Reveal of expired `UNSCRATCHED` card is blocked (status `EXPIRED`, no credit). Redeem of expired card is blocked. Expiry job writes idempotent `EXPIRY` entry without duplicating. | API responses, card status, `EXPIRY` ledger entry |
| 9 | **Maker-checker adjustment** | As Manager (or permitted maker), submit `POST /api/erp/rewards/adjust` with an `idempotencyKey`. (a) Replay same key 20× in parallel. (b) Replay same key with different amount/reason. (c) Attempt self-approval (`POST /api/erp/rewards/adjust-requests/:id/approve`). (d) Approve as a **different** Admin. | (a) Exactly 1 request/adjustment created. (b) Rejected as payload mismatch. (c) Self-approval blocked. (d) Second approver executes ledger entry with `auditBefore`/`auditAfter` and `approvedBy` populated. | API responses, `/rewardAdjustmentRequests` and `/rewardAuditLogs` docs |
| 10 | **Role permissions (customer / staff / manager / admin)** | Test all 5 permission keys (`feedback_rewards.view`, `moderate`, `redeem`, `adjust`, `export`) and legacy fallback (`applications.APPROVE`, `customers.EDIT`, `reports.EXPORT`) across Customer, Staff, Manager, Auditor, and Master Admin. Also test staff/manager/admin self-reward attempt (matching userId, linked `customerId`, or `mobile`). | UI hides unauthorized tabs AND backend rejects direct API calls (`403`). Self-reward returns `BLOCKED_SELF_REWARD`. No existing permitted user loses access via fallback. Export fails (`403`) without `feedback_rewards.export` / `reports.EXPORT`. | Permission test matrix with HTTP status codes |
| 11 | **SMS retry & duplicate prevention** | Using a mock provider (no real SMS API): (a) Enqueue two expiry reminders with same `dedupeKey`. (b) Enqueue `MARKETING` SMS for customer missing `PROMOTIONAL_CONSENT` or `SMS_CONSENT`. (c) Force provider failures through `maxAttempts`. (d) Inspect `messagePreview`. | (a) Second call returns `deduplicated: true`. (b) Saved as `SUPPRESSED`. (c) Transitions `QUEUED` → `RETRY_WAIT` → `DEAD_LETTER` without mutating wallet/ledger. (d) Tokens/OTP digits redacted (`[REDACTED]`, `[CODE]`). | `smsOutbox` docs/API output from `/api/erp/rewards/sms-outbox` |
| 12 | **Bengali / English / Hindi UI** | Switch language between EN, BN, and HI on Staging. Check sidebar nav label, topbar, and feedback/rewards workspace. | Nav labels match verbatim: EN `Feedback & Rewards`, BN `মতামত ও রিওয়ার্ড`, HI `फीडबैक और रिवार्ड्स`. Note: document any remaining English-only strings inside `CustomerFeedbackPage.tsx` / `RewardsWorkspacePanels.tsx` (Phase C2 deferred) for owner sign-off. | 3 screenshots (EN, BN, HI) |
| 13 | **Mobile layout** | Test at `390×844` (phone), `768×1024` (tablet), and `1440×900` (desktop) across all 11 tabs inside `Feedback & Rewards` plus Customer 360 `Rewards` tab. | No clipped tables or overlapping buttons; tab bar scrolls/wraps cleanly; pagination controls usable; LoginPage (`390×844` & desktop) visually matches locked design (`docs/LOGIN-DESIGN-LOCK.md`). | Screenshots at all 3 viewports |
| 14 | **Firestore rules tests** | Run `@firebase/rules-unit-testing` against emulator loading `/firestore.rules` (do **not** deploy to prod). Test unauthenticated, Customer, Staff, Manager, and Secondary Admin client SDK read/write attempts on all 12 collections (`feedbacks`, `rewardSettings`, `rewardScratchCards`, `rewardReferralEarnings`, `rewardLedger`, `rewardAuditLogs`, `rewardDailyPools`, `rewardWalletGuards`, `rewardAdjustmentRequests`, `rewardExceptions`, `feedbackRequestTokens`, `smsOutbox`). | **100% denied** (`PERMISSION_DENIED`) for direct client SDK reads and writes. All legitimate access routes exclusively via authenticated `/api/*` Admin SDK endpoints. | Rules test output log |

---

## Exit Criteria for Staging Sign-Off
- Zero P0/P1 failures across all 14 areas.
- `runRewardReconciliationJob()` reports **0** unexplained mismatches after full test run.
- Owner reviews Phase C2 (interior EN/BN/HI strings) and `firestoreRepo.ts` persistence scope note (see `PHASE_E_MIGRATION_COMPATIBILITY.md`) before production approval.
- Written owner sign-off before any production action.
