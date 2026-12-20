# PHASE E — Rollback Plan (Feedback & Rewards Release)

> **Environment Scope:** Execute production rollback steps **only** with explicit owner approval. Never run destructive deletes on `/rewardLedger`, `/rewardScratchCards`, `/rewardReferralEarnings`, `/rewardAuditLogs`, or `/feedbacks`.

---

## 1. Fastest Emergency Stop — Settings Kill Switch (No Redeploy Needed)

Use this **first** to stop all new reward issuance, feedback rewards, referrals, and scratch-card activity in seconds while keeping historical records and the rest of the ERP online.

### Option A: Authenticated Admin API (Preferred)
Call `PUT /api/erp/rewards/settings` (as Master Admin) setting:
- `paused: true` (blocks campaign activity; verified at `server/rewardsService.ts:590`)
- `feedbackEnabled: false`
- `scratchEnabled: false`
- `referralEnabled: false`

### Option B: Firebase Console Fallback (if Admin UI/API unavailable)
In Firebase Console → `appmuncomputerorg` → Firestore `(default)` → `rewardSettings/default`, update **only** these 4 booleans:
- `paused`: `true`
- `feedbackEnabled`: `false`
- `scratchEnabled`: `false`
- `referralEnabled`: `false`
- `updatedAt`: current ISO timestamp
- `updatedBy`: `"OWNER_EMERGENCY_KILL_SWITCH"`

*(Verify that existing customer records, balances, `FB-` docs, and ERP login/billing remain completely unaffected.)*

### Option C: Stop SMS Dispatch Separately
If only SMS sending is misbehaving, leave the ERP/rewards kill switch off or on as needed, clear/disable SMS provider credentials in Vercel environment (owner-only), and confirm `smsOutbox` entries move to `RETRY_WAIT`/`DEAD_LETTER` without touching wallet balances (`server/rewardsControls.ts`).

---

## 2. Code Rollback (Vercel Production & Git)

### Fast Production Traffic Revert (Vercel Dashboard — Preferred)
1. Open Vercel Project → **Deployments**.
2. Locate the last known-good production deployment **prior** to Phase D/E.
3. Click **… → Promote to Production** (instant rollback without rewriting Git history).
4. Verify `GET /api/health` returns HTTP `200`, LoginPage matches `docs/LOGIN-DESIGN-LOCK.md`, and core billing/CRM pages load.

### Git Revert (Owner-Side Windows PowerShell — No Force Push)
```powershell
Set-Location "C:\Users\Mamun\Downloads\MUN-COMPUTER-ERP-GITHUB-REFERENCE"

# Inspect recent release commits
git log -n 10 --oneline

# Create a safe revert commit (do NOT rewrite history or force push)
git revert <RELEASE_COMMIT_SHA> --no-edit

# Re-run mandatory verification before pushing (owner approval required to push)
npm run lint
npm run build
npx tsx --test tests/login_ui_lock.test.ts
```

### Firestore Rules Rollback (Only if rules were changed)
If a rules release caused client errors, re-deploy the previous known-good `firestore.rules` version via Firebase Console → Firestore → Rules → History (restore prior release) or owner-approved CLI deploy. **Never** weaken default-deny (`allow read, write: if false;`) on reward/financial collections.

---

## 3. Handling Ledger Entries Created After Release

**Core Rule: `/rewardLedger` is strictly append-only. NEVER delete, truncate, or overwrite post-release ledger entries.**

1. **Freeze First:** Activate the settings kill switch (`paused: true`) before reconciling.
2. **Inventory Post-Release Activity:** Export/inspect all `rewardLedger`, `rewardScratchCards`, `rewardReferralEarnings`, `rewardAdjustmentRequests`, and `rewardExceptions` docs where `createdAt >= <RELEASE_ISO_TIMESTAMP>`.
3. **Classify Every Entry:**
   - **Valid earned/redeemed entries** (legitimate customer activity during live window): **KEEP** as-is.
   - **Erroneous credit/debit** (bug-induced duplicate, mispriced tier, etc.): **DO NOT DELETE.** Post a compensating **reversal/adjustment** entry via the maker-checker flow (`POST /api/erp/rewards/adjust` → approval by a **different** Admin) with a deterministic `idempotencyKey` (e.g., `ROLLBACK-ADJ-<ledgerId>`) and clear `reason` referencing the incident ID.
   - **Spent prize on a rolled-back/refunded invoice:** Keep the `RECOVERY_DUE` ledger entry and `SPENT_PRIZE_RECOVERY_DUE` exception open until reviewed and approved by Master Admin via maker-checker (never silently force a negative balance).
   - **Pending adjustment requests:** Reject cleanly with `decisionReason: "Phase E rollback — pending review"` rather than deleting.
4. **Re-Verify Integrity:** Run `POST /api/erp/rewards/exceptions/reconcile` (`runRewardReconciliationJob()`). Confirm every customer's ledger sum matches their wallet/card projection with **0** unexplained mismatches.
5. **Audit Trail:** Preserve all `rewardAuditLogs` entries and export a post-incident snapshot to `gs://appmuncomputerorg-mun-backups/rollback-audit/<TIMESTAMP>/`.

---

## 4. Communication & Recovery Record
- Document incident start time, kill-switch activation time, promoted rollback deployment ID, count of post-release ledger entries reviewed, count of compensating adjustments posted, and owner sign-off before re-enabling `paused: false`.
