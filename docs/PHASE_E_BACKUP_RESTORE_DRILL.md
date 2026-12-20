# PHASE E — Backup & Restore Drill Runbook (`appmuncomputerorg`)

> **Environment Scope:** Run **exports** against `PRODUCTION (appmuncomputerorg)` only after explicit owner approval. Run **restores** into an **isolated non-production database or staging project ONLY** during a drill — never overwrite live `(default)` during verification.
> **Target Project:** `appmuncomputerorg` | **Database:** `(default)` | **Region:** `asia-south1` (Mumbai) | **Backup Bucket (from `deploy/setup-cloud-backup.sh:14`):** `gs://appmuncomputerorg-mun-backups`
> **Release Gate Status:** PREPARATION ONLY — no backup/restore command executed from this sandbox.

---

## 1. Collections Included in Export
Core persisted collections (wired in `server/firestoreRepo.ts:5302-5310`):
- `feedbacks`
- `rewardSettings`
- `rewardScratchCards`
- `rewardReferralEarnings`
- `rewardLedger`
- `rewardAuditLogs`

New operational collections (locked in `firestore.rules:549-554`; include in export so any created docs are captured):
- `rewardDailyPools`
- `rewardWalletGuards`
- `rewardAdjustmentRequests`
- `rewardExceptions`
- `feedbackRequestTokens`
- `smsOutbox`

> *Note:* Before relying on this export for cold-start recovery, verify whether the 6 operational collections exist in production Firestore (see `docs/PHASE_E_MIGRATION_COMPATIBILITY.md` Section 4). If a collection has zero documents, Firestore export safely omits it.

---

## 2. Pre-Release Backup Export (Owner-Side Windows PowerShell)

```powershell
Set-Location "C:\Users\Mamun\Downloads\MUN-COMPUTER-ERP-GITHUB-REFERENCE"

$PROJECT_ID = "appmuncomputerorg"
$BUCKET = "gs://appmuncomputerorg-mun-backups"
$STAMP = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmssZ")
$EXPORT_URI = "$BUCKET/pre-release-phase-e/$STAMP"

# Verify active project before running anything
gcloud config get-value project

# Verify backup bucket exists and public access prevention is enforced
gcloud storage buckets describe $BUCKET --project=$PROJECT_ID --format="value(location,iamConfiguration.publicAccessPrevention,softDeletePolicy.retentionDurationSeconds)"

# Export ONLY the Feedback & Rewards collections (explicit allowlist)
gcloud firestore export $EXPORT_URI `
  --project=$PROJECT_ID `
  --database="(default)" `
  --collection-ids="feedbacks,rewardSettings,rewardScratchCards,rewardReferralEarnings,rewardLedger,rewardAuditLogs,rewardDailyPools,rewardWalletGuards,rewardAdjustmentRequests,rewardExceptions,feedbackRequestTokens,smsOutbox"

# Confirm export files were created
gcloud storage ls -r "$EXPORT_URI/**" --project=$PROJECT_ID
```

Record the exact `$EXPORT_URI` and timestamp in the release log (do not paste secrets).

---

## 3. Isolated Restore Drill (Staging / Recovery Project Only)

> **Safety Gate:** NEVER run `gcloud firestore import` into `appmuncomputerorg` `(default)` during a drill. Use a dedicated non-production recovery project (`$RECOVERY_PROJECT_ID`, matching `.env.example` `RECOVERY_PROJECT_ID`).

```powershell
$RECOVERY_PROJECT_ID = "<YOUR_NON_PROD_RECOVERY_PROJECT_ID>"
$EXPORT_URI = "gs://appmuncomputerorg-mun-backups/pre-release-phase-e/<TIMESTAMP>"

# Guardrail: refuse if recovery project accidentally matches production
if ($RECOVERY_PROJECT_ID -eq "appmuncomputerorg") {
  throw "ABORT: Drill restore must NEVER target production appmuncomputerorg!"
}

# Import the exported snapshot into the isolated recovery database
gcloud firestore import $EXPORT_URI `
  --project=$RECOVERY_PROJECT_ID `
  --database="(default)" `
  --collection-ids="feedbacks,rewardSettings,rewardScratchCards,rewardReferralEarnings,rewardLedger,rewardAuditLogs,rewardDailyPools,rewardWalletGuards,rewardAdjustmentRequests,rewardExceptions,feedbackRequestTokens,smsOutbox"
```

*(If running a local drill without cloud IAM, download the export prefix to a scratch folder and import into the Firestore emulator, ensuring zero prod credentials are loaded.)*

---

## 4. Restore Verification Checklist
Run every check against the **restored recovery database** and record actual counts:

1. **Export/Import Completion Status:** `gcloud firestore operations list --project=$RECOVERY_PROJECT_ID` reports `done: true` with zero error messages.
2. **Document Count Parity:** Compare document counts per collection between source (`appmuncomputerorg` read-only metadata) and `$RECOVERY_PROJECT_ID` for all 12 collections (exact match expected).
3. **Spot-Check Legacy Records:**
   - Open at least 3 old `feedbacks` docs (including any `FB-FB-` ID and any `'Hidden'` status doc). Confirm IDs and stored `status` fields are intact and unmutated.
   - Open `rewardSettings/default` and confirm `dailyPoolAmount`, `prizeTiers`, `scratchExpiryDays`, and `referralRateValue` match pre-export values.
4. **Ledger ↔ Wallet/Card Integrity:**
   - Verify no duplicate `idempotencyKey` values in `rewardLedger`.
   - Verify `sum(signedAmountPaisa)` per customer matches the customer's scratch/referral wallet projections.
   - Point a read-only local/staging server instance at `$RECOVERY_PROJECT_ID` and run `POST /api/erp/rewards/exceptions/reconcile` (`runRewardReconciliationJob()`). Expect **0** new unexplained exceptions.
5. **Security & Redaction Spot-Check:**
   - Confirm `feedbackRequestTokens` (if present) stores `tokenHash` only (no raw token).
   - Confirm `smsOutbox` (if present) contains redacted `messagePreview` only.
6. **Drill Cleanup:**
   - Confirm the temporary drill data in `$RECOVERY_PROJECT_ID` is locked or deleted per retention policy.
   - Confirm production `appmuncomputerorg` backup bucket retains versioning + 30-day soft delete (`deploy/setup-cloud-backup.sh:39-43`).
   - Do **not** touch existing `deploy/setup-cloud-backup.sh` daily schedules (`02:00 AM` Firestore, `02:30 AM` Storage IST).
