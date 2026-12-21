import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isFarmerLandServiceCandidate,
  isValidJlNoValue,
  isValidKhatianValue,
  sanitizeJlNoInput,
  sanitizeKhatianInput,
  sanitizeMouzaInput,
  shouldExpandDagDetails,
  shouldShowFarmerLandDetails,
} from '../shared/farmerFormHelpers';

const landFields = [
  { fieldKey: 'mouza', enabled: true },
  { fieldKey: 'jlNo', enabled: true },
  { fieldKey: 'khatian', enabled: true },
  { fieldKey: 'dagDetails', enabled: true },
];

test('Land/Farmer section visibility allows farmer/land/khatian services and blocks unrelated services', () => {
  const allowedServices = [
    { serviceId: 'MCS-2026-27-000641', name: 'Farmer ID Card Creation', categoryCode: 'CAT-22' },
    { serviceId: 'MCS-2026-27-000101', name: 'Krishak Bandhu', categoryName: 'Agriculture & Farmer Services' },
    { serviceId: 'MCS-2026-27-000102', name: 'Bangla Shasya Bima', categoryName: 'West Bengal Government Schemes' },
    { serviceId: 'MCS-2026-27-000103', name: 'PM-KISAN Registration', categoryName: 'Central Government Schemes' },
    { serviceId: 'MCS-2026-27-000104', name: 'Agricultural Land & Khatian Record Support', categoryName: 'Land Support' },
  ];

  for (const svc of allowedServices) {
    assert.equal(isFarmerLandServiceCandidate(svc), true, `${svc.name} must be eligible`);
    assert.equal(
      shouldShowFarmerLandDetails({ selectedServices: [svc], activeFields: landFields }),
      true,
      `${svc.name} must show Land/Farmer section when land fields exist`
    );
  }

  const unrelatedServices = [
    { serviceId: 'MCS-2026-27-000010', name: 'PAN Card New Application', categoryName: 'Identity Cards' },
    { serviceId: 'MCS-2026-27-000011', name: 'WBSEDCL Bill Payment', categoryName: 'Utility Payments' },
    { serviceId: 'MCS-2026-27-000012', name: 'Passport Renewal', categoryName: 'Travel & Passport' },
    { serviceId: 'MCS-2026-27-000013', name: 'PVC Card Print', categoryName: 'Printing Services' },
  ];

  for (const svc of unrelatedServices) {
    assert.equal(isFarmerLandServiceCandidate(svc), false, `${svc.name} must NOT be eligible`);
    assert.equal(
      shouldShowFarmerLandDetails({ selectedServices: [svc], activeFields: landFields }),
      false,
      `${svc.name} must NOT show Land/Farmer section even if stray land keys appear`
    );
  }

  assert.equal(
    shouldShowFarmerLandDetails({
      selectedServices: [allowedServices[0]],
      activeFields: [{ fieldKey: 'applicant_name', enabled: true }],
    }),
    false,
    'Must not show when no enabled land fields exist'
  );
});

test('Mouza, J.L. No, Khatian sanitization & validation enforce exact format rules', () => {
  assert.equal(sanitizeMouzaInput('Bishnupur North'), 'BISHNUPUR NORTH');

  assert.equal(sanitizeJlNoInput('48ab999'), '4899');
  assert.equal(sanitizeJlNoInput('012345'), '0123');
  assert.equal(isValidJlNoValue(''), true);
  assert.equal(isValidJlNoValue('48'), true);
  assert.equal(isValidJlNoValue('1234'), true);
  assert.equal(isValidJlNoValue('12345'), false);
  assert.equal(isValidJlNoValue('48A'), false);

  assert.equal(sanitizeKhatianInput('1045abc6789', false), '1045678');
  assert.equal(sanitizeKhatianInput('1045/12', false), '104512');
  assert.equal(sanitizeKhatianInput('1045/12', true), '1045/12');
  assert.equal(sanitizeKhatianInput('///12345678//99999', true), '1234567/9999');
  assert.equal(isValidKhatianValue(''), true);
  assert.equal(isValidKhatianValue('1045', false), true);
  assert.equal(isValidKhatianValue('12345678', false), false);
  assert.equal(isValidKhatianValue('1045/1', true), true);
  assert.equal(isValidKhatianValue('1045/1', false), false);
  assert.equal(isValidKhatianValue('1045/12345', true), false);
});

test('Dag Details auto-expands only for multi-plot/newline/long text', () => {
  assert.equal(shouldExpandDagDetails(''), false);
  assert.equal(shouldExpandDagDetails('Dag 211'), false);
  assert.equal(shouldExpandDagDetails('Plot 211, 212'), true);
  assert.equal(shouldExpandDagDetails('211; 212'), true);
  assert.equal(shouldExpandDagDetails('211\n212'), true);
  assert.equal(shouldExpandDagDetails('A'.repeat(37)), true);
});

test('FarmerLandDetailsSection keeps 12-column responsive grid, min-w-0, and exact field names', () => {
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'frontend/components/FarmerLandDetailsSection.tsx'),
    'utf8'
  );
  assert.ok(src.includes('grid grid-cols-12'), 'must use 12-column grid');
  assert.ok(src.includes('col-span-12 min-w-0'), 'Mouza and Dag Details must span 12 cols with min-w-0');
  assert.ok(src.includes('col-span-4 min-w-0'), 'J.L. No must span 4 cols with min-w-0');
  assert.ok(src.includes('col-span-8'), 'Khatian must span 8 cols');
  assert.ok(src.includes('name="mouza"'));
  assert.ok(src.includes('name="jlNo"'));
  assert.ok(src.includes('name="khatian"'));
  assert.ok(src.includes('name="dagDetails"'));
  assert.ok(src.includes('maxLength={4}'));
  assert.ok(src.includes('rows={2}'));
});
