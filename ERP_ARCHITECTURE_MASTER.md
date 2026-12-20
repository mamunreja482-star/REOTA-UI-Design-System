# MUN COMPUTER ERP — Master Architecture Reference (FINAL v2)

**Document Purpose:** Authoritative architecture guide for the **Universal Reference System (FINAL v2)**, gapless financial document numbering, customer ID/referral dual-format compatibility, cutover schedule, and module extension rules across `muncomputer.org`.

> **Rule 0:** Actual source code and database constraints always override documentation. See `database/schema/DATABASE_ARCHITECTURE.md` for baseline MySQL 8.0 table design and `AGENTS.md` for immutable preservation locks.

---

## 1. Universal Reference System (Permanent Standard)

All **new** business records across existing (when enabled per type) and future modules — including Customer, Applications (all 600+ services), Accounting Vouchers, GST Invoices, Credit/Debit Notes, Receipts, and Refunds — use ONE central engine (`server/referenceEngine.ts`, built directly on `DocumentSequenceGenerator` in `server/phase03Store.ts`) backed by the committed registry (`shared/referenceRegistry.ts` and `database/migrations/012_universal_reference_system.sql`).

Only **User ID and password creation/hashing/MFA/auth audit logs** remain outside the engine.

### Standard Format
```text
MC-<PREFIX>-<NNNNNNNNN>
Example: MC-AP-000000001
```
- **PREFIX**: 2 uppercase letters (`3` only if the 2-letter namespace is exhausted). Total standard length `<= 16` (e.g., `MC-IN-000000001` = 15 chars, GST-compliant).
- **Serial**: Minimum 9 digits, zero-padded, starts at `1`, auto-expands beyond 9 digits (`999999999` → `1000000000`) via `BigInt`. **Never wraps. Never resets.**
- **Counter Key**: `PREFIX` ONLY. No year, Financial Year (FY), or date appears inside the reference number.
- **Temporal Metadata**: `ref_created_at_ist` (`Asia/Kolkata`, `+05:30`) and `ref_fy` (Indian Apr–Mar FY) are stored separately.
- **Single Canonical Parser**:
  ```regex
  ^MC-([A-Z]{2,3})-(\d{9,})$
  ```
  Implemented exclusively in `parseUniversalRef()` (`shared/referenceRegistry.ts`). Never split references on `'-'`. Legacy strings such as `MC-RV-2026-00001` MUST return `null`.

---

## 2. Committed Prefix Registry (`ref_prefix_registry`, 31 Active Prefixes)

All prefixes default to `use_new_reference = false` (`0`) so existing behavior is preserved until each type is verified and promoted.

### Core Business Records
| Prefix | Record Type | Table | Module | Gapless | Cutover Date | Legacy Prefix |
|---|---|---|---|---|---|---|
| `CU` | `CUSTOMER` | `customers` | `erp` | `false` | — | `MCC` |
| `AP` | `APPLICATION` | `erp_applications` | `erp` | `false` | — | `MCA` |
| `RC` | `RECEIPT` | `transactions` | `erp` | **`true`** | — | `MCR` |
| `IN` | `INVOICE` | `transactions` | `erp` | **`true`** | `2027-04-01` | `MCI` |
| `CM` | `GST_CREDIT_NOTE` | `transactions` | `finance` | **`true`** | `2027-04-01` | — |
| `DN` | `GST_DEBIT_NOTE` | `transactions` | `finance` | **`true`** | `2027-04-01` | — |
| `RF` | `REFUND` | `erp_refunds` | `erp` | **`true`** | — | `MCRF` |
| `PC` | `PAYMENT_CORRECTION` | `transactions` | `erp` | `false` | — | `MCPC` |
| `TX` | `PAYMENT_TRANSACTION` | `transactions` | `erp` | `false` | — | `TXN` |
| `AT` | `APPOINTMENT` | `appointments` | `appointments` | `false` | — | `MAP` |
| `GR` | `GRIEVANCE` | `csc_grievances` | `csc` | `false` | — | `GRV` |
| `FD` | `FEEDBACK` | `feedbacks` | `erp` | `false` | — | `FB` |
| `RA` | `REASSIGNMENT_REQUEST` | `reassignment_requests` | `erp` | `false` | — | — |
| `CN` | `CANCELLATION_REQUEST` | `cancellation_requests` | `erp` | `false` | — | — |
| `AN` | `ANNAPURNA_CASE` | `annapurna_cases` | `annapurna` | `false` | — | `ANN` |
| `CO` | `CSC_ORDER` | `csc_orders` | `csc` | `false` | — | `CSC` |
| `PO` | `PVC_ORDER` | `pvc_orders` | `csc` | `false` | — | `PVC` |
| `CR` | `CSC_RECEIPT` | `csc_receipts` | `csc` | **`true`** | — | `CSCRCP` |

### Accounting Vouchers (`gapless = true`, `cutoverDate = 2027-04-01`)
`RV` Receipt, `PV` Payment, `JV` Journal, `CV` Contra, `SV` Sales, `PU` Purchase, `EV` Expense, `PR` Payroll, `DP` Depreciation, `FX` FX Revaluation, `CL` Closing, `RX` Reversal, `OP` Opening.
- Until cutover (or written accountant approval), `FinanceStore.nextVoucherNo()` emits legacy `MC-<P>-<YYYY>-<NNNNN>` using the dynamic `Asia/Kolkata` calendar year (no hardcoded `2026`).
- When the voucher prefix switch is enabled, `nextVoucherNo()` emits gapless `MC-<P>-<NNNNNNNNN>`.

### RESERVED Forever (Never Assignable)
`MC`

### LEGACY (Documented, Untouched, Never Reused)
`MCC`, `MCA`, `MCR`, `MCI`, `MAP`, `MCRF`, `MCPC`, `MCD`, `MCS`, `ANN`, `CSC`, `CSCRCP`, `CSCDOC`, `PVC`, `EXP`, `INC`, `TXN`, `CAT`, `SUB`, `WSHP`, `GRV`, `SRV`, `FB`, `BKP`, `SLAB`, `PAUD`, `DADJ`, `PRM`, `PFU`, `FHE`, `REM`, `AUD`, `ANNAUD`, `CERT`, `REF`

---

## 3. Gapless Mode (Financial Documents)

- `gapless = true` for all accounting vouchers (`RV`–`OP`), GST invoices (`IN`), credit/debit notes (`CM`, `DN`), receipts (`RC`, `CR`), and refunds (`RF`).
- Create records exclusively through `createRecord(type, data, persistFn, opts)`, which acquires the lock/row lock, checks `idempotencyKey` first, increments the counter inside the same transaction as the insert, and rolls back counter + issued + idempotency state on failure → **zero gaps**.
- Cancelled documents keep their immutable number via `markCancelled(referenceNo)` with status `CANCELLED` (never deleted or reused).

---

## 4. Customer ID, Reference No & Referral Code (Dual-Format)

Single canonical helpers in `shared/referenceRegistry.ts` (`deriveCustomerReferenceNo`, `deriveCustomerReferralCode`, `isAnyCustomerId`) replace all ad-hoc `replace(/^MCC-/, '')` logic across server & frontend:

| Format | Customer ID | Customer Reference No | Referral Code |
|---|---|---|---|
| **Legacy (frozen)** | `MCC-2026-27-000001` | `MCR-2026-27-000001` | `REF-2026-27-000001` |
| **New (`CU` switch ON)** | `MC-CU-000000001` | `MC-CU-000000001` | `REF-000000001` |

No existing customer row is ever touched.

---

## 5. Frozen Forever

1. Every existing record and ID of every kind (byte-for-byte unchanged).
2. User IDs (`server/sequenceService.ts`), passwords/hashes, MFA/TOTP secrets, and auth audit logs.
3. Service/catalog master codes (`MC2627SRV-003`, `MCS-`, `CAT-`, `SUB-`). FY parts derive dynamically from `Asia/Kolkata`.
4. Technical keys: Attendance IDs, rewards idempotent hash IDs, daily queue token `T-001`.

---

## 6. Hardcoded Year / FY Fixes (New Records Only)

- `server/finance/financeStore.ts`: dynamic `Asia/Kolkata` year for vouchers & audit certificates (plus voucher switch hook).
- `server/wbsedclRoutes.ts`: dynamic `docSequence.allocateNextSync('RECEIPT', ...)` + atomic `allocateAtomicTransactionIdSync()`.
- `server/erpStore.ts`, `server/servicesStore.ts`, `server/unifiedCatalogSync.ts`: dynamic `Asia/Kolkata` FY for new service codes/IDs.
- `server/erpRoutes.ts`: replaced `Date.now()` payment transaction IDs with atomic `allocateAtomicTransactionId()`.

---

## 7. Rollout Order & Future Feature Classification

**Rollout Order:**
1. Feedback (`FD`) & Grievance (`GR`)
2. Appointments (`AT`)
3. Applications (`AP`)
4. Customers (`CU`)
5. Receipts (`RC`), Refunds (`RF`), Payment Corrections (`PC`), Transactions (`TX`)
6. Vouchers (`RV`–`OP`), GST Invoices (`IN`), Credit/Debit Notes (`CM`, `DN`) at `2027-04-01` cutover (with written accountant approval; confirm GST series rules before go-live)

**Future Feature Entity Classification:**
- Business record → `defineRecordType({ prefix, recordType, module, entity, table, gapless })` (commit to `shared/referenceRegistry.ts` + SQL migration)
- Line item → `parent_reference + sequence`
- Master / lookup → short code
- Log / audit → UUID
- Idempotent ledger → special generator only if explicitly configured

**CI Check:** Run `npm run check:refs` to verify registry integrity, gapless financial flags, cutover dates, zero collisions, zero hand-built reference literals, and zero ad-hoc `replace(/^MCC-/, '')` derivations.

---

## 8. Pre-Go-Live Checklist (Staging & Production — Owner Approval Required)

1. Take a full verified database backup and test on a separate branch/staging first.
2. Run `database/migrations/012_universal_reference_system.sql` on staging and verify `ref_prefix_registry`, `ref_counters`, `ref_idempotency_keys`, and nullable `reference_no` unique indexes.
3. Verify every existing User ID in the production DB against `^MC\d{10}$` before tightening any auth ID regex (user IDs stay outside `ref.allocate()`).
4. Confirm GST invoice / credit note / debit note series compliance with the accountant before enabling `IN`, `CM`, `DN`, or `RV`–`OP` switches.
5. Deploy updated `firestore.rules` (local deny-all rules for `ref_*` collections) only with explicit owner approval.
