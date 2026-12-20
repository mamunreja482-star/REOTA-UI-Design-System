# PHASE E — Owner-Only Action Items (Cannot Be Executed by Agent)

> These decisions, credentials, filings, and approvals can **only** be completed by the business owner / authorized signatories before live production rollout on `appmuncomputerorg` / Vercel Production.

---

## 1. Legal Review — Scratch-and-Win / Promotional Rewards Rules
- [ ] Confirm with qualified legal counsel that the digital scratch-card & referral reward program complies with applicable **Indian and West Bengal** laws governing promotional schemes, lotteries, prize competitions, and consumer protection (e.g., Prize Competitions Act, Consumer Protection Act, state lottery restrictions).
- [ ] Verify written Terms & Conditions covering:
  - Non-cash / non-transferable store-discount nature (cannot be withdrawn as cash)
  - Equal eligibility regardless of star rating (`1` through `10`) — **no incentivizing only positive reviews**
  - Maximum redemption percentage (`maxRedemptionPercent`), minimum invoice amount, and card expiry window (`scratchExpiryDays`)
  - Treatment of refunds and `RECOVERY_DUE` policy (transparent disclosure to customers)
  - Staff/Manager/Admin exclusion from self-rewards
- [ ] Confirm public display of T&Cs before customers redeem or submit feedback via public token links.

## 2. GST & Accounting Treatment
- [ ] Confirm with your CA / GST practitioner how reward redemptions should appear on **tax invoices and receipts**:
  - Pre-supply / trade discount vs post-supply discount vs promotional voucher treatment under CGST/SGST rules
  - Whether GST is calculated on gross service charge or net post-reward service charge (note: government fees remain separate non-discountable pass-through amounts)
  - Accounting entry mapping in Finance Hub (`rewardLedger` liability / promotional expense accounts) and reversal treatment on refunded invoices
- [ ] Approve invoice print/receipt wording for reward discounts.

## 3. SMS Consent, Privacy & DLT Compliance
- [ ] Review and approve separate **Transactional** (`SMS_CONSENT`) vs **Marketing/Promotional** (`PROMOTIONAL_CONSENT`) consent wording shown to customers at onboarding/verification.
- [ ] Confirm customer opt-out process (honor opt-outs immediately; verify `MARKETING` SMS stays `SUPPRESSED` without consent).
- [ ] Complete/verify **TRAI DLT** entity registration, sender ID (header), and approved message templates for any reward/expiry reminder SMS before enabling live sending.
- [ ] Decide whether to implement **Phase C2** (full EN/BN/HI interior screen translations in `CustomerFeedbackPage.tsx` & `RewardsWorkspacePanels.tsx`) and **Phase C3** (live SMS provider adapter wired to `smsOutbox`) prior to launch or in a fast-follow release.

## 4. Real SMS Provider Credentials & Infrastructure Secrets
- [ ] Provision/rotate live **Fast2SMS** credentials directly in **Vercel Production Environment Variables** (never send them in chat or commit to Git):
  - `FAST2SMS_API_KEY` (or `SMS_API_KEY`)
  - `FAST2SMS_SENDER_ID` (or `SMS_SENDER_ID`)
  - `FAST2SMS_ROUTE`, `FAST2SMS_ENTITY_ID`, and all DLT template IDs
- [ ] Verify `ALLOW_SANDBOX_OTP` is `false` (or unset) on Vercel Production.
- [ ] Confirm `VITE_FIREBASE_*` freeze remains untouched unless you explicitly unlock a change.
- [ ] Run the live secret-scan and env-var verification steps in `docs/PHASE_E_RULES_INDEX_ENV_CHECKLIST.md` on your Windows machine (`C:\Users\Mamun\Downloads\MUN-COMPUTER-ERP-GITHUB-REFERENCE`).

## 5. Pre-Production Operational Drills & Decisions
- [ ] Execute the local Firestore Emulator multi-process concurrency suite (`npm run test:emulator`) on your Windows machine (requires Java + `firebase-tools`).
- [ ] Review the observed `server/firestoreRepo.ts` persistence gap for the 6 operational collections (`rewardDailyPools`, `rewardWalletGuards`, `rewardAdjustmentRequests`, `rewardExceptions`, `feedbackRequestTokens`, `smsOutbox`) noted in `docs/PHASE_E_MIGRATION_COMPATIBILITY.md` Section 4 and explicitly approve either fixing it before launch or accepting the risk.
- [ ] Review the unrelated pre-existing test failure (`tests/erp.test.ts:2301` — `GET /api/users` returned `401` with `adminFreshCookies`) and decide whether to investigate before launch.
- [ ] Execute the pre-release backup export and isolated restore drill (`docs/PHASE_E_BACKUP_RESTORE_DRILL.md`) and verify 0 reconciliation exceptions.
- [ ] Confirm you can trigger the emergency kill switch (`paused: true` on `rewardSettings/default`) and promote the previous Vercel deployment if rollback is needed.

## 6. Explicit Written Production Approvals (Separate Gates)
- [ ] **Gate A — Git Push:** Explicit approval to push the approved release commit(s) to remote.
- [ ] **Gate B — Firestore Rules (`appmuncomputerorg`):** Explicit approval after dry-run & backup of existing rules (only if deploying rules changes).
- [ ] **Gate C — Backup Export (`appmuncomputerorg`):** Explicit approval to run the pre-release `gcloud firestore export`.
- [ ] **Gate D — Vercel Production Deploy & Go-Live:** Explicit written approval after all 18 items in `docs/PHASE_E_ACCEPTANCE_CHECKLIST.md` are marked verified `PASS`.

**Sign-Off Record (Owner fills in after review):**
- Approved by: `______________________________`
- Date (IST): `______________________________`
- Release commit SHA: `______________________________`
- Backup export URI: `______________________________`
- Scope approved (check gates): `[ ] A  [ ] B  [ ] C  [ ] D`
