import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_FINANCIAL_CUTOVER_DATE,
  defineRecordType,
  deriveCustomerReferenceNo,
  deriveCustomerReferralCode,
  formatUniversalRef,
  getAsiaKolkataTimestampParts,
  isAnyCustomerId,
  LEGACY_PREFIXES,
  matchesAnyReference,
  parseUniversalRef,
  REF_PREFIX_REGISTRY,
  RESERVED_PREFIXES,
  UNIVERSAL_REF_REGEX,
} from '../shared/referenceRegistry.js';
import { Phase03Store } from '../server/phase03Store.js';
import { UniversalReferenceEngine } from '../server/referenceEngine.js';
import { ErpStore } from '../server/erpStore.js';
import { SecurityStore } from '../server/securityStore.js';
import { FinanceStore } from '../server/finance/financeStore.js';
import { CscStore } from '../server/cscStore.js';
import { AnnapurnaStore } from '../server/annapurnaStore.js';
import { generateCustomerReferralCode } from '../server/rewardsService.js';

test('Universal Reference System v2 — single canonical parser rejects legacy vouchers & accepts new format', () => {
  assert.equal(UNIVERSAL_REF_REGEX.source, '^MC-([A-Z]{2,3})-(\\d{9,})$');

  // Legacy voucher / FY formats MUST NOT match
  assert.equal(parseUniversalRef('MC-RV-2026-00001'), null);
  assert.equal(parseUniversalRef('MCA-2026-27-000001'), null);
  assert.equal(parseUniversalRef('MCR-2026-27-000001'), null);
  assert.equal(parseUniversalRef('MC-AP-00000001'), null); // only 8 digits
  assert.equal(parseUniversalRef('MC-MC-000000001'), null); // reserved prefix MC
  assert.equal(parseUniversalRef('MC-FB-000000001'), null); // legacy prefix FB
  assert.equal(parseUniversalRef('MC-MCC-000000001'), null); // legacy prefix MCC
  assert.equal(parseUniversalRef('MC-AP-000000000'), null); // serial < 1

  // Valid universal references (including vouchers & GST invoice <= 16 chars)
  const pApp = parseUniversalRef('MC-AP-000000001');
  assert.ok(pApp);
  assert.equal(pApp.prefix, 'AP');
  assert.equal(pApp.raw.length, 15);
  assert.equal(parseUniversalRef('MC-IN-000000001')?.prefix, 'IN');
  assert.equal(parseUniversalRef('MC-RV-000000001')?.prefix, 'RV');
  assert.equal(parseUniversalRef('MC-CU-000000001')?.prefix, 'CU');

  // Auto-expansion beyond 9 digits
  const pBig = parseUniversalRef('MC-AP-1000000000');
  assert.ok(pBig);
  assert.equal(pBig.serial, '1000000000');
  assert.equal(pBig.serialNumber, 1000000000n);
});

test('Universal Reference System v2 — Acceptance Test 1, 2 & 10: active by default & switch-off restores legacy generator', async () => {
  const p3 = new Phase03Store();
  assert.equal(p3.docSequence.universal.isNewReferenceEnabled('APPLICATION'), true);
  assert.equal(p3.docSequence.universal.isNewReferenceEnabled('CUSTOMER'), true);

  const newApp1 = await p3.docSequence.allocateNext('APPLICATION', 'MCA', new Date('2026-11-15T10:00:00+05:30'));
  assert.equal(newApp1, 'MC-AP-000000001');
  assert.ok(newApp1.length <= 16);

  const emptyP3 = new Phase03Store();
  assert.equal('universal' in emptyP3.docSequence.exportState(), false);

  // Switch OFF -> restores legacy generator immediately
  p3.docSequence.universal.setPrefixSwitch('AP', false);
  const legacyApp1 = await p3.docSequence.allocateNext('APPLICATION', 'MCA', new Date('2026-11-15T10:00:00+05:30'));
  assert.match(legacyApp1, /^MCA-2026-27-\d{6}$/);

  // Switch back ON -> resumes universal counter without collision
  p3.docSequence.universal.setPrefixSwitch('AP', true);
  const newApp2 = await p3.docSequence.allocateNext('APPLICATION', 'MCA', new Date('2026-11-15T10:00:00+05:30'));
  assert.equal(newApp2, 'MC-AP-000000002');
  assert.notEqual(newApp2, newApp1);
});

test('Universal Reference System v2 — Acceptance Test 3 & 4: Customer CU reference, referral code & dual-format lookup', async () => {
  const p3 = new Phase03Store();

  // Legacy customer stays unchanged
  const legacyCustId = 'MCC-2026-27-000042';
  assert.equal(isAnyCustomerId(legacyCustId), true);
  assert.equal(deriveCustomerReferenceNo(legacyCustId), 'MCR-2026-27-000042');
  assert.equal(deriveCustomerReferralCode(legacyCustId), 'REF-2026-27-000042');
  assert.equal(generateCustomerReferralCode(legacyCustId), 'REF-2026-27-000042');

  // CU is ON by default -> new customers get MC-CU-000000001; reference_no = MC-CU-000000001; referral = REF-000000001
  const newCustId = await p3.docSequence.allocateNext('CUSTOMER', 'MCC');
  assert.equal(newCustId, 'MC-CU-000000001');
  assert.equal(isAnyCustomerId(newCustId), true);
  assert.equal(deriveCustomerReferenceNo(newCustId), 'MC-CU-000000001');
  assert.equal(deriveCustomerReferralCode(newCustId), 'REF-000000001');
  assert.equal(generateCustomerReferralCode(newCustId), 'REF-000000001');

  // Dual-format lookup matches both legacy and new customers/referrals/vouchers
  assert.equal(matchesAnyReference({ customerId: legacyCustId, referralCode: 'REF-2026-27-000042' }, 'REF-2026-27-000042'), true);
  assert.equal(matchesAnyReference({ customerId: newCustId, referenceNo: newCustId, referralCode: 'REF-000000001' }, 'MC-CU-000000001'), true);
  assert.equal(matchesAnyReference({ customerId: newCustId, referenceNo: newCustId, referralCode: 'REF-000000001' }, 'REF-000000001'), true);
  assert.equal(matchesAnyReference({ voucherNo: 'MC-RV-2026-00001' }, 'MC-RV-2026-00001'), true);

  // Switch OFF CU -> restores MCC-YYYY-YY-NNNNNN
  p3.docSequence.universal.setPrefixSwitch('CU', false);
  const restoredLegacy = await p3.docSequence.allocateNext('CUSTOMER', 'MCC', new Date('2026-11-15T10:00:00+05:30'));
  assert.match(restoredLegacy, /^MCC-2026-27-\d{6}$/);
});

test('Universal Reference System v2 — Acceptance Test 5: 100 concurrent gapless requests with failed saves -> 0 duplicates & 0 gaps', async () => {
  const engine = new UniversalReferenceEngine();
  assert.equal(engine.isGapless('RV'), true);
  assert.equal(engine.isGapless('IN'), true);
  assert.equal(engine.isGapless('RC'), true);
  assert.equal(engine.isGapless('RF'), true);
  assert.equal(engine.isGapless('CM'), true);
  assert.equal(engine.isGapless('DN'), true);
  assert.equal(engine.isGapless('AP'), false);

  const committed: string[] = [];
  const outcomes = await Promise.allSettled(
    Array.from({ length: 100 }, (_, i) =>
      engine.createRecord(
        'IN',
        { seq: i },
        async (payload) => {
          // Simulate 30% save failures across concurrent financial document writes
          if (i % 3 === 0) {
            throw new Error(`simulated save failure ${i}`);
          }
          committed.push(payload.referenceNo);
          return payload;
        },
        { idempotencyKey: `inv-${i}` }
      )
    )
  );

  const succeeded = outcomes.filter((o) => o.status === 'fulfilled').length;
  const failed = outcomes.filter((o) => o.status === 'rejected').length;
  assert.equal(succeeded + failed, 100);
  assert.equal(committed.length, succeeded);
  assert.equal(new Set(committed).size, succeeded, 'Zero duplicates expected');

  // Verify STRICTLY consecutive sequence 1..succeeded (ZERO gaps!)
  for (let idx = 0; idx < committed.length; idx++) {
    assert.equal(committed[idx], formatUniversalRef('IN', idx + 1));
  }

  // Cancelled document keeps its number and is NEVER reused
  const toCancel = committed[0];
  engine.markCancelled(toCancel);
  assert.equal(engine.isCancelled(toCancel), true);
  const nextAfterCancel = await engine.allocate('IN');
  assert.equal(nextAfterCancel.referenceNo, formatUniversalRef('IN', committed.length + 1));
});

test('Universal Reference System v2 — Acceptance Test 6: same idempotencyKey returns identical reference', async () => {
  const engine = new UniversalReferenceEngine();
  const first = await engine.allocate('RF', { idempotencyKey: 'refund-req-abc-123' });
  const retry = await engine.allocate('RF', { idempotencyKey: 'refund-req-abc-123' });
  assert.equal(first.idempotentReplay, false);
  assert.equal(retry.idempotentReplay, true);
  assert.equal(retry.referenceNo, first.referenceNo);
  assert.equal(retry.createdAtIst, first.createdAtIst);
  assert.equal(retry.fy, first.fy);

  // Auto-expansion beyond 9 digits
  engine.seedCounter('CM', 999_999_999n);
  const cm1 = await engine.allocate('CM');
  assert.equal(cm1.referenceNo, 'MC-CM-1000000000');
});

test('Universal Reference System v2 — Acceptance Test 7: date across 31 Mar / 1 Apr / 1 Jan & voucher cutover', async () => {
  const engine = new UniversalReferenceEngine();
  const dec31 = await engine.allocate('AP', { date: new Date('2026-12-31T23:55:00+05:30') });
  const jan01 = await engine.allocate('AP', { date: new Date('2027-01-01T00:05:00+05:30') });
  const mar31 = await engine.allocate('AP', { date: new Date('2027-03-31T23:55:00+05:30') });
  const apr01 = await engine.allocate('AP', { date: new Date('2027-04-01T00:05:00+05:30') });

  assert.equal(dec31.referenceNo, 'MC-AP-000000001');
  assert.equal(jan01.referenceNo, 'MC-AP-000000002');
  assert.equal(mar31.referenceNo, 'MC-AP-000000003');
  assert.equal(apr01.referenceNo, 'MC-AP-000000004');
  assert.equal(mar31.fy, '2026-27');
  assert.equal(apr01.fy, '2027-28');

  // Cutover date gate
  assert.equal(engine.getCutoverDate('RV'), DEFAULT_FINANCIAL_CUTOVER_DATE);
  assert.equal(engine.isCutoverActive('RV', new Date('2027-03-31T23:59:00+05:30')), false);
  assert.equal(engine.isCutoverActive('RV', new Date('2027-04-01T00:00:00+05:30')), true);

  // Finance voucher generator: universal MC-RV-000000001 active by default; switch-off restores legacy year format
  const sec = new SecurityStore();
  const p3 = new Phase03Store();
  const erp = new ErpStore(sec, p3);
  const finance = new FinanceStore(sec, p3, erp);

  const vUniv = finance.nextVoucherNo('Receipt', new Date('2027-04-01T00:05:00+05:30'));
  assert.equal(vUniv, 'MC-RV-000000001');

  p3.docSequence.universal.setPrefixSwitch('RV', false);
  const v2026 = finance.nextVoucherNo('Receipt', new Date('2026-12-31T23:55:00+05:30'));
  const v2027 = finance.nextVoucherNo('Receipt', new Date('2027-01-01T00:05:00+05:30'));
  assert.match(v2026, /^MC-RV-2026-\d{5}$/);
  assert.match(v2027, /^MC-RV-2027-\d{5}$/);

  p3.docSequence.universal.setPrefixSwitch('RV', true);
  const vUniv2 = finance.nextVoucherNo('Receipt', new Date('2027-04-02T00:05:00+05:30'));
  assert.equal(vUniv2, 'MC-RV-000000002');

  assert.equal(getAsiaKolkataTimestampParts(new Date('2027-03-31T20:00:00Z')).fy, '2027-28');
});

test('Universal Reference System v2 — Acceptance Test 8: RESERVED (MC) & LEGACY (incl. FB) strictly blocked', async () => {
  const engine = new UniversalReferenceEngine();
  for (const r of RESERVED_PREFIXES) {
    await assert.rejects(() => engine.allocate(r), /RESERVED/);
  }
  for (const l of LEGACY_PREFIXES) {
    await assert.rejects(() => engine.allocate(l), /LEGACY/);
  }
  await assert.rejects(() => engine.allocate('ZZ'), /unknown record type or prefix/i);

  assert.throws(() =>
    defineRecordType({ prefix: 'MC', recordType: 'BAD_MC', module: 't', entity: 'T', table: 't' })
  );
  assert.throws(() =>
    defineRecordType({ prefix: 'FB', recordType: 'BAD_FB', module: 't', entity: 'T', table: 't' })
  );
  assert.throws(() =>
    defineRecordType({ prefix: 'RV', recordType: 'DUP_RV', module: 't', entity: 'T', table: 't' })
  );
  const lp = defineRecordType({
    prefix: 'LP',
    recordType: 'LPG_BOOKING',
    module: 'indianoil-lpg',
    entity: 'LPG Booking',
    table: 'lpg_bookings',
    gapless: true,
  });
  assert.equal(lp.prefix, 'LP');
  assert.equal(lp.gapless, true);
  assert.equal(lp.useNewReference, false);
});

test('Universal Reference System v2 — Acceptance Test 9 & 11: auth untouched, 31 active prefixes, migration & docs committed', () => {
  const sec = new SecurityStore();
  assert.ok(sec.users.length > 0);
  assert.ok(sec.users.every((u) => !parseUniversalRef(u.userId)));

  assert.equal(REF_PREFIX_REGISTRY.length, 31);
  assert.ok(fs.existsSync('database/migrations/012_universal_reference_system.sql'));
  assert.ok(fs.existsSync('ERP_ARCHITECTURE_MASTER.md'));
  const masterDoc = fs.readFileSync('ERP_ARCHITECTURE_MASTER.md', 'utf8');
  assert.ok(masterDoc.includes('FINAL v2'));
  assert.ok(masterDoc.includes('MC-<PREFIX>-<NNNNNNNNN>'));
  assert.ok(masterDoc.includes('MC-CU-000000001'));
  assert.ok(masterDoc.includes('REF-000000001'));
  assert.ok(masterDoc.includes('2027-04-01'));

  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const draft = fs.readFileSync('DRAFT_firestore.rules', 'utf8');
  assert.equal(rules, draft);
  assert.ok(rules.includes('match /ref_prefix_registry/{docId} { allow read, write: if false; }'));
  assert.ok(rules.includes('match /ref_counters/{docId} { allow read, write: if false; }'));
  assert.ok(rules.includes('match /ref_idempotency_keys/{docId} { allow read, write: if false; }'));

  // All 31 active registry entries have useNewReference === true
  assert.ok(REF_PREFIX_REGISTRY.every((entry) => entry.useNewReference === true));
});

test('Universal Reference System v2 — CSC, Annapurna, Feedback, Reassignment & Cancellation emit MC-<PREFIX>-000000001 when attached', () => {
  const p3 = new Phase03Store();
  const csc = new CscStore();
  csc.setDocumentSequence(p3.docSequence);
  assert.equal(csc.nextOrderId(), formatUniversalRef('CO', 1));
  assert.equal(csc.nextPvcOrderId(), formatUniversalRef('PO', 1));
  assert.equal(csc.nextGrievanceId(), formatUniversalRef('GR', 1));
  assert.equal(csc.nextReceiptNo(), formatUniversalRef('CR', 1));

  const ann = new AnnapurnaStore();
  ann.setDocumentSequence(p3.docSequence);
  assert.equal(ann.isUniversalCaseRefEnabled(), true);
  assert.equal(ann.nextCaseId(), formatUniversalRef('AN', 1));

  assert.equal(p3.docSequence.universal.allocateSync('FD').referenceNo, formatUniversalRef('FD', 1));
  assert.equal(p3.docSequence.universal.allocateSync('RA').referenceNo, formatUniversalRef('RA', 1));
  assert.equal(p3.docSequence.universal.allocateSync('CN').referenceNo, formatUniversalRef('CN', 1));
});
