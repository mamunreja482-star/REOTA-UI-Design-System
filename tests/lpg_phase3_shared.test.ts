import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decryptSensitiveField, encryptSensitiveField } from '../server/crypto.js';
import {
  buildLpgReceiptData,
  computeLpgPageSlice,
  formatLpgCustomerLabel,
  matchesLpgCustomerQuery,
} from '../frontend/pages/lpg/LpgSharedComponents.js';

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    prev[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(vars)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  }
}

test('Crypto key migration — SESSION_SECRET fallback remains decryptable after adding DATA_ENCRYPTION_KEY', () => {
  const sampleSecret = 'Test-Only-LPG-App-Value';
  const sessionSecretA = 'test-session-secret-alpha-only-for-unit-test';
  const dataKeyNew = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  let legacyCipher = '';
  let newCipher = '';

  // 1. Encrypt while NO DATA_ENCRYPTION_KEY is configured (SESSION_SECRET fallback)
  withEnv(
    {
      DATA_ENCRYPTION_KEY: undefined,
      DATA_ENCRYPTION_KEY_PREVIOUS: undefined,
      SESSION_SECRET: sessionSecretA,
      SESSION_SECRET_PREVIOUS: undefined,
      JWT_SECRET: undefined,
    },
    () => {
      legacyCipher = encryptSensitiveField(sampleSecret);
      assert.equal(decryptSensitiveField(legacyCipher), sampleSecret);
    }
  );

  // 2. Add DATA_ENCRYPTION_KEY while keeping SESSION_SECRET intact -> BOTH legacy & new decrypt cleanly
  withEnv(
    {
      DATA_ENCRYPTION_KEY: dataKeyNew,
      DATA_ENCRYPTION_KEY_PREVIOUS: undefined,
      SESSION_SECRET: sessionSecretA,
      SESSION_SECRET_PREVIOUS: undefined,
      JWT_SECRET: undefined,
    },
    () => {
      assert.equal(decryptSensitiveField(legacyCipher), sampleSecret);
      newCipher = encryptSensitiveField(sampleSecret);
      assert.notEqual(newCipher, legacyCipher);
      assert.equal(decryptSensitiveField(newCipher), sampleSecret);
    }
  );

  // 3. New ciphertext genuinely requires DATA_ENCRYPTION_KEY (cannot decrypt with SESSION_SECRET alone)
  withEnv(
    {
      DATA_ENCRYPTION_KEY: undefined,
      DATA_ENCRYPTION_KEY_PREVIOUS: undefined,
      SESSION_SECRET: sessionSecretA,
      SESSION_SECRET_PREVIOUS: undefined,
      JWT_SECRET: undefined,
    },
    () => {
      assert.throws(() => decryptSensitiveField(newCipher));
    }
  );

  // 4. Changing SESSION_SECRET without SESSION_SECRET_PREVIOUS breaks legacy decryption
  withEnv(
    {
      DATA_ENCRYPTION_KEY: dataKeyNew,
      DATA_ENCRYPTION_KEY_PREVIOUS: undefined,
      SESSION_SECRET: 'different-rotated-session-secret',
      SESSION_SECRET_PREVIOUS: undefined,
      JWT_SECRET: undefined,
    },
    () => {
      assert.throws(() => decryptSensitiveField(legacyCipher));
      assert.equal(decryptSensitiveField(newCipher), sampleSecret);
    }
  );

  // 5. Preserving old SESSION_SECRET in SESSION_SECRET_PREVIOUS restores legacy decryption
  withEnv(
    {
      DATA_ENCRYPTION_KEY: dataKeyNew,
      DATA_ENCRYPTION_KEY_PREVIOUS: undefined,
      SESSION_SECRET: 'different-rotated-session-secret',
      SESSION_SECRET_PREVIOUS: sessionSecretA,
      JWT_SECRET: undefined,
    },
    () => {
      assert.equal(decryptSensitiveField(legacyCipher), sampleSecret);
      assert.equal(decryptSensitiveField(newCipher), sampleSecret);
    }
  );
});

test('Phase 3 Shared — Customer label, search, and Show 10/50/100 pagination helper', () => {
  // Full record
  const fullLabel = formatLpgCustomerLabel({
    customerId: 'MCC-2026-27-000101',
    fullName: 'Amina Begum',
    careOf: 'Rahim Sk',
    mobile: '9800001111',
    village: 'Mamudpur',
    blockMunicipality: 'Domkal',
    district: 'Murshidabad',
    pinCode: '742406',
  });
  assert.equal(
    fullLabel,
    'MCC-2026-27-000101 · Amina Begum (C/O Rahim Sk) · 9800001111 · Mamudpur, Domkal, Murshidabad, 742406'
  );

  // Missing C/O and PIN — zero empty brackets, orphan separators, or trailing commas
  const sparseLabel = formatLpgCustomerLabel({
    customerId: 'MCC-2026-27-000102',
    fullName: 'Kabir Hossain',
    careOf: '',
    mobile: '9800002222',
    village: 'Juginda',
    blockMunicipality: '',
    district: 'Murshidabad',
    pinCode: '',
  });
  assert.equal(sparseLabel, 'MCC-2026-27-000102 · Kabir Hossain · 9800002222 · Juginda, Murshidabad');
  assert.equal(sparseLabel.includes('(C/O'), false);
  assert.equal(sparseLabel.includes(', ,'), false);
  assert.equal(sparseLabel.endsWith(','), false);

  // Search matches CRM ID, name, mobile, PIN, and Consumer No
  const searchable = {
    customerId: 'MCC-2026-27-000109',
    fullName: 'Nasima Khatun',
    mobile: '9123456789',
    pinCode: '742406',
    lpgProfile: { consumerNumber: '7208216534' },
  };
  assert.equal(matchesLpgCustomerQuery(searchable, '000109'), true);
  assert.equal(matchesLpgCustomerQuery(searchable, 'nasima'), true);
  assert.equal(matchesLpgCustomerQuery(searchable, '912345'), true);
  assert.equal(matchesLpgCustomerQuery(searchable, '742406'), true);
  assert.equal(matchesLpgCustomerQuery(searchable, '7208216534'), true);
  assert.equal(matchesLpgCustomerQuery(searchable, '9999999999'), false);

  // Pagination: default 10, switch to 50 / 100, clamp out-of-range page
  const rows = Array.from({ length: 65 }, (_, i) => i + 1);
  const p10 = computeLpgPageSlice(rows, 1, 10);
  assert.equal(p10.slice.length, 10);
  assert.equal(p10.totalPages, 7);
  const pClamped = computeLpgPageSlice(rows, 99, 10);
  assert.equal(pClamped.page, 7);
  assert.equal(pClamped.slice.length, 5);
  const p50 = computeLpgPageSlice(rows, 1, 50);
  assert.equal(p50.slice.length, 50);
  assert.equal(p50.totalPages, 2);
  const p100 = computeLpgPageSlice(rows, 1, 100);
  assert.equal(p100.slice.length, 65);
  assert.equal(p100.totalPages, 1);
});

test('Phase 3 Shared — 2-Copy A4 Receipt handles long name/address, missing C/O or PIN, no linked booking & print safety', () => {
  const longName =
    'MOHAMMAD ABDUR RAHMAN SIDDIQUI CHOWDHURY MONDAL OF MAMUDPUR CHOWMATHA MORE DOMKAL';
  const longVillage =
    'Village Mamudpur North Para Near Old Primary School Chowmatha More Road Lane Number Four';

  const receipt = buildLpgReceiptData({
    title: 'LPG Counter Service Receipt',
    receiptRef: 'LPG-TEST-0001',
    linkedBookingRef: '', // No linked booking
    customer: {
      customerId: 'MCC-2026-27-000777',
      fullName: longName,
      careOf: '', // Missing C/O
      mobile: '9800009999',
      village: longVillage,
      blockMunicipality: 'Domkal Municipality Extended Zone',
      district: 'Murshidabad',
      pinCode: '', // Missing PIN
      consumerNumber: '708958168',
    },
    fields: [
      { label: 'Service Item', value: 'Suraksha Hose Check' },
      { label: 'IndianOil App Password', value: 'MUST_BE_STRIPPED' },
      { label: 'Aadhaar Number', value: 'MUST_BE_STRIPPED' },
      { label: 'OTP Code', value: 'MUST_BE_STRIPPED' },
      { label: 'Biometric Data', value: 'MUST_BE_STRIPPED' },
    ],
    totalAmount: 250,
    paidAmount: 100,
  });

  // Exact fallback for no linked booking
  assert.equal(receipt.hasLinkedBooking, false);
  assert.equal(receipt.linkedBookingDisplay, 'No linked booking');

  // Long name & address preserved without truncation or empty C/O / PIN artifacts
  assert.ok(receipt.customerLabel.includes(longName));
  assert.ok(receipt.customerLabel.includes(longVillage));
  assert.equal(receipt.customerLabel.includes('(C/O'), false);
  assert.equal(receipt.customerLabel.endsWith(','), false);
  assert.equal(receipt.consumerNumber, '708958168');

  // Forbidden sensitive fields stripped cleanly
  assert.equal(JSON.stringify(receipt).includes('MUST_BE_STRIPPED'), false);

  // UPI QR enabled strictly because amountDue (150) > 0
  assert.equal(receipt.amountDue, 150);
  assert.equal(receipt.showUpiQr, true);

  // Zero-due receipt suppresses UPI QR
  const paidReceipt = buildLpgReceiptData({
    title: 'Paid Receipt',
    receiptRef: 'LPG-TEST-0002',
    totalAmount: 250,
    paidAmount: 250,
  });
  assert.equal(paidReceipt.amountDue, 0);
  assert.equal(paidReceipt.showUpiQr, false);

  // Structural print-safety checks on LpgReceiptModal & theme.css
  const modalSrc = fs.readFileSync('frontend/pages/lpg/LpgReceiptModal.tsx', 'utf8');
  assert.ok(modalSrc.includes('mun-print-sheet-container'));
  assert.ok(modalSrc.includes('mun-print-sheet'));
  assert.ok(modalSrc.includes('print-avoid-break'));
  assert.ok(modalSrc.includes('[overflow-wrap:anywhere]'));
  assert.ok(modalSrc.includes("renderCopy('Customer Copy'"));
  assert.ok(modalSrc.includes("renderCopy('Office Copy'"));

  const themeSrc = fs.readFileSync('frontend/css/theme.css', 'utf8');
  assert.ok(themeSrc.includes('.mun-print-modal-scroll'));
  assert.ok(themeSrc.includes('max-height: none !important'));
  assert.ok(themeSrc.includes('.mun-print-modal-card:has(.mun-print-sheet) .mun-modal-chrome-header'));
});
