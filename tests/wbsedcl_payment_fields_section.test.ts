import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  WBSEDCL_DEFAULT_BILL_DATE,
  applyWbsedclPaymentDefaults,
  sanitizeWbsedclConsumerId,
  sanitizeWbsedclInstallationNo,
  validateWbsedclFormFields,
} from '../shared/wbsedclConfig';

test('WBSEDCL payment field sanitizers, defaults, and installationNo fallback validation', () => {
  assert.equal(WBSEDCL_DEFAULT_BILL_DATE, '2026-12-21');
  assert.equal(sanitizeWbsedclConsumerId('12a34-567890'), '123456789');
  assert.equal(sanitizeWbsedclInstallationNo('87b65-43219'), '87654321');

  // Blank installationNo copies Consumer ID; blank billDate defaults to 2026-12-21
  const defaulted = applyWbsedclPaymentDefaults({
    consumerId: '123456789',
    installationNo: '',
    billDate: '',
    installmentId: ' BILL-77 ',
  });
  assert.equal(defaulted.consumerId, '123456789');
  assert.equal(defaulted.installationNo, '123456789');
  assert.equal(defaulted.billDate, '2026-12-21');
  assert.equal(defaulted.installmentId, 'BILL-77');

  // Validation accepts defaulted installationNo === 9-digit consumerId
  const validDefaulted = validateWbsedclFormFields(
    { ...defaulted, billAmount: '500' },
    true
  );
  assert.equal(validDefaulted.valid, true, JSON.stringify(validDefaulted.errors));
  assert.equal(validDefaulted.cleaned.installationNo, '123456789');

  // Explicit 8-digit installationNo & custom billDate are preserved
  const explicit = applyWbsedclPaymentDefaults({
    consumerId: '123456789',
    installationNo: '87654321',
    billDate: '2026-12-25',
    installmentId: 'BILL-88',
  });
  assert.equal(explicit.installationNo, '87654321');
  assert.equal(explicit.billDate, '2026-12-25');
  assert.equal(validateWbsedclFormFields({ ...explicit, billAmount: '500' }, true).valid, true);

  // Invalid short installationNo still rejected
  const invalidInst = validateWbsedclFormFields(
    {
      consumerId: '123456789',
      installationNo: '123',
      billDate: '2026-12-21',
      installmentId: 'BILL-88',
      billAmount: '500',
    },
    true
  );
  assert.equal(invalidInst.valid, false);
  assert.ok(invalidInst.errors.installationNo);
});

test('WbsedclPaymentFieldsSection layout, rules, and placement inside ApplicationCreateWizard', () => {
  const sectionSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'frontend/components/WbsedclPaymentFieldsSection.tsx'),
    'utf8'
  );
  assert.ok(sectionSrc.includes('grid grid-cols-1 sm:grid-cols-2'));
  assert.ok(sectionSrc.includes('min-w-0'));
  assert.ok(sectionSrc.includes('maxLength={9}'));
  assert.ok(sectionSrc.includes('maxLength={8}'));
  assert.ok(sectionSrc.includes('placeholder="9-digit Consumer ID"'));
  assert.ok(sectionSrc.includes('placeholder="8-digit Installation No"'));
  assert.ok(sectionSrc.includes('Defaults to Consumer ID'));
  assert.ok(sectionSrc.includes('name="consumerId"'));
  assert.ok(sectionSrc.includes('name="installationNo"'));
  assert.ok(sectionSrc.includes('name="billDate"'));
  assert.ok(sectionSrc.includes('name="installmentId"'));

  const wizardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'frontend/pages/erp/ApplicationCreateWizard.tsx'),
    'utf8'
  );
  const fieldsLoopIdx = wizardSrc.indexOf('return activeFormFields.map((field) =>');
  const wbSectionIdx = wizardSrc.indexOf('<WbsedclPaymentFieldsSection');
  const discountHeadingIdx = wizardSrc.indexOf('Final Bill Discount, Initial Payment &amp; MCR Receipt');
  assert.ok(fieldsLoopIdx > 0 && wbSectionIdx > fieldsLoopIdx, 'WBSEDCL fields must render below Service Form fields');
  assert.ok(discountHeadingIdx > wbSectionIdx, 'WBSEDCL fields must render above Final Bill Discount card');
  assert.ok(wizardSrc.includes('applyWbsedclPaymentDefaults(formData)'));
});
