# PHASE E — Migration & Compatibility Note

> **Environment Scope:** Analysis based on `LOCAL` codebase (`server/erpTypes.ts`, `shared/rewardsTypes.ts`, `server/firestoreRepo.ts`, `frontend/services/erpFirestore.ts`, `firestore.rules`). Production data in `appmuncomputerorg` is **NOT VERIFIED** from this sandbox.
> **Release Gate Status:** No migration script executed; no data rewrite required.

---

## 1. Existing Records Compatibility Confirmation

| Collection | Existing Records Behavior | Verified Mechanism |
| --- | --- | --- |
| `feedbacks` | Legacy records (including `FB-FB-` doc ID formula and legacy `status: 'Hidden'`) still read and render cleanly. | `frontend/services/erpFirestore.ts:1021-1068` maps missing optional fields safely and normalizes `'Hidden'` → `'Archived'` **at display/filter time only**. Stored documents are **never** mutated. |
| `rewardSettings` | Existing settings doc (`rewardSettings/default`) continues to load; new optional fields fall back safely in `server/rewardsService.ts`. | `shared/rewardsTypes.ts:33-67` |
| `rewardScratchCards` | Existing cards without `*Paisa` or `unrevealed` fields continue to calculate via `readPaisaField(amountPaisa, amount)`. | `shared/rewardsTypes.ts:69-102`, `server/rewardsService.ts` |
| `rewardReferralEarnings` | Existing earnings without `*Paisa` / `sourceDeleted` / `voidedAt` continue to read accurately. | `shared/rewardsTypes.ts:162-192` |
| `rewardLedger` | Existing entries without `*Paisa` or `cardAllocations` remain readable; reconciliation uses safe fallback checks and flags legacy reversals (`LEGACY_REVERSAL_FALLBACK`) instead of guessing. | `shared/rewardsTypes.ts:133-160` |
| `rewardAuditLogs` | Existing audit records remain readable; new `changeType` values (`WALLET_ADJUSTMENT`, `EXCEPTION_RESOLUTION`) are additive only. | `shared/rewardsTypes.ts:194-210` |
| Legacy Base64 Photos & Financial Ledgers | **Untouched.** Zero reads/writes altered on customer photo fields or core financial collections. | Immutable preservation lock (`AGENTS.md`) |

---

## 2. New Optional Fields (Additive Only — Zero Backfill Required)

### `feedbacks` (`server/erpTypes.ts:832-868`)
- `ratingBreakdown?: { service?: number; speed?: number; behavior?: number; value?: number }` (1–5 scale, optional alongside existing 1–10 `rating`)
- `isNegative?: boolean` (`rating <= 4` of 10)
- `rewardStatus?: 'NOT_ELIGIBLE' | 'INELIGIBLE' | 'PENDING' | 'ISSUED' | 'ALREADY_ISSUED' | 'CREDITED' | 'REVOKED' | 'BLOCKED_SELF_REWARD'`
- `scratchCardId?: string`
- `requestTokenId?: string`
- `invoiceNo?: string`, `invoiceId?: string`, `applicationNo?: string`, `cscOrderId?: string`, `serviceCompletionDate?: string`
- `isPrivate?: boolean`, `allowAdminEdit?: boolean`, `internalRemarks?: string`, `updatedAt?: string`
- `status` display mapping: stored `'Hidden'` stays `'Hidden'`; UI/filter displays it as `'Archived'`.

### `rewardSettings` (`shared/rewardsTypes.ts:33-67`)
- `settingId?: string`
- `campaignStartDate?: string | null`, `campaignEndDate?: string | null`
- `dailyPoolAmountPaisa?: number`, `minInvoiceAmountPaisa?: number`, `maxDiscountPerInvoicePaisa?: number | null`, `referralFixedValuePaisa?: number`
- `consolationProbabilityPercent?: number`, `prizeTiers[].amountPaisa?: number`, `prizeTiers[].probabilityPercent?: number`
- `maxRedemptionPercent?: number | null`
- `manualAdjustApprovalThreshold?: number`, `requireApprovalBelowThreshold?: boolean`, `allowManagerSubmitAdjustment?: boolean`

### `rewardScratchCards` (`shared/rewardsTypes.ts:69-102`)
- `prizeAmountPaisa?: number`, `remainingAmountPaisa?: number`, `redeemedAmountPaisa?: number`
- `unrevealed?: boolean`, `displayMessage?: string` (API redaction metadata — unrevealed prize fields stripped for **all** roles)
- `issuedBy?: string`, `createdAt?: string`, `updatedAt?: string`, `customerUid?: string`
- `sourceDeleted?: boolean`, `voidedAt?: string`, `voidReason?: string`

### `rewardReferralEarnings` (`shared/rewardsTypes.ts:162-192`)
- `invoiceNetAmountPaisa?: number`, `earnedAmountPaisa?: number`
- `originalEarnedAmount?: number`, `originalRateType?: ReferralRateType`, `originalRateValue?: number`
- `createdBy?: string`, `updatedAt?: string`, `referrerUid?: string`, `customerUid?: string`
- `sourceDeleted?: boolean`, `voidedAt?: string`, `voidReason?: string`

### `rewardLedger` (`shared/rewardsTypes.ts:133-160`)
- `amountPaisa?: number`, `signedAmountPaisa?: number`, `balanceAfterPaisa?: number`, `remainingAmountPaisa?: number`
- `cardAllocations?: Array<{ cardId: string; amount: number; amountPaisa: number }>` (tracks exact source card(s) for refund restoration)
- `sourceRef?: string`, `invoiceNo?: string`, `applicationNo?: string`, `cardId?: string`, `relatedCustomerId?: string`, `expiresAt?: string | null`, `approvedBy?: string | null`, `customerUid?: string`
- New `entryType` value: `'RECOVERY_DUE'` (additive; existing entries unaffected)

### `rewardAuditLogs` (`shared/rewardsTypes.ts:194-210`)
- `adjustmentTotalPaisa?: number`, `targetCustomerId?: string`, `walletType?: RewardWalletType`, `approvedBy?: string | null`
- Additive `changeType` values: `'WALLET_ADJUSTMENT'`, `'EXCEPTION_RESOLUTION'`

---

## 3. Data Rewrite Confirmation
- **No data rewrite is required.**
- **No backfill is required before release.** Optional `*Paisa` fields are computed on read via `readPaisaField()` when absent (`shared/money.ts`). If an optional dry-run backfill audit is ever requested later, run the planner only after explicit owner approval.
- **No document IDs are renamed.** Legacy `FB-FB-` feedback document IDs and existing ledger/card IDs remain intact.

---

## 4. Devil's Advocate Persistence Finding (Verify Before Production Release)
The following 6 new collections are **defined** in `shared/rewardsTypes.ts`, **locked** in `firestore.rules:549-554` (`allow read, write: if false;`), and held on `ErpStore` (`server/erpStore.ts:428-433`):
- `rewardDailyPools`
- `rewardWalletGuards`
- `rewardAdjustmentRequests`
- `rewardExceptions`
- `feedbackRequestTokens`
- `smsOutbox`

**Observed LOCAL gap:** In `server/firestoreRepo.ts` (`4299-4315` and `5302-5310`), only the 6 core collections (`feedbacks`, `rewardSettings`, `rewardScratchCards`, `rewardReferralEarnings`, `rewardLedger`, `rewardAuditLogs`) are currently included in the snapshot push/hydrate array. Verify and decide prior to production launch (especially for multi-instance Vercel serverless deployments) whether these 6 operational collections should be wired into `firestoreRepo.ts` / transactional Admin SDK writes so pending maker-checker requests, open exceptions, token hashes, SMS outbox retries, daily pool guards, and wallet guards survive cold starts and cross-instance requests.
