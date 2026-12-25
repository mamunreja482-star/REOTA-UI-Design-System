import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAppointmentSummaryMessage,
  collectRequiredDocumentsSnapshot,
  formatRequiredDocumentsForMessage,
  normalizeRequiredDocument,
  normalizeRequiredDocuments,
  resolveAppointmentRequiredDocuments,
} from '../shared/requiredDocuments.js';

test('normalizeRequiredDocument strips legacy upload fields and keeps info-only fields', () => {
  const doc = normalizeRequiredDocument({
    docKey: 'aadhaar_card',
    label: 'Aadhaar Card',
    category: 'Identity / Support',
    required: true,
    allowMultiple: true,
    allowedFormats: ['PDF', 'JPG', 'JPEG', 'PNG'],
    maxSizeMb: 10,
    formats: ['PDF'],
    maxMb: 5,
    instructions: 'Original + 1 photocopy',
    enabled: true,
  });

  assert.deepEqual(doc, {
    docKey: 'aadhaar_card',
    label: 'Aadhaar Card',
    category: 'Identity / Support',
    required: true,
    instructions: 'Original + 1 photocopy',
    enabled: true,
  });
  assert.equal('allowedFormats' in (doc as object), false);
  assert.equal('maxSizeMb' in (doc as object), false);
  assert.equal('allowMultiple' in (doc as object), false);
});

test('normalizeRequiredDocument cleans legacy auto-injected upload instructions', () => {
  const doc = normalizeRequiredDocument({
    label: 'PAN Card',
    required: false,
    instructions: 'Upload clear readable scan.',
  });
  assert.ok(doc);
  assert.equal(doc.label, 'PAN Card');
  assert.equal(doc.required, false);
  assert.equal(doc.instructions, '');
});

test('normalizeRequiredDocuments supports plain strings, deduplicates, and preserves Mandatory', () => {
  const docs = normalizeRequiredDocuments([
    'Aadhaar Card',
    { label: 'aadhaar card', required: false, instructions: 'Carry original' },
    { label: 'Disabled Doc', required: true, enabled: false },
  ], { skipDisabled: true });

  assert.equal(docs.length, 1);
  assert.equal(docs[0].label, 'Aadhaar Card');
  assert.equal(docs[0].required, true);
  assert.equal(docs[0].instructions, 'Carry original');
});

test('collectRequiredDocumentsSnapshot matches by serviceId or immutable serviceCode', () => {
  const catalog = [
    {
      serviceId: 'srv-055',
      serviceCode: 'MC2627SRV-055',
      name: 'Birth Certificate',
      requiredDocuments: [
        {
          docKey: 'hospital_slip',
          label: 'Hospital Discharge Slip',
          category: 'Support',
          required: true,
          allowedFormats: ['PDF'],
          maxSizeMb: 5,
          instructions: 'Original copy required',
          enabled: true,
        },
        {
          docKey: 'parent_aadhaar',
          label: 'Parent Aadhaar Card',
          category: 'Identity',
          required: false,
          instructions: '1 photocopy',
          enabled: true,
        },
      ],
    },
    {
      serviceId: 'srv-001',
      serviceCode: 'MC2627SRV-001',
      name: 'Annapurna Yojana',
      requiredDocuments: [
        {
          docKey: 'custom_note_doc',
          label: 'Applicant Declaration Form',
          category: 'Support',
          required: true,
          instructions: 'Signed in blue ink',
          enabled: true,
        },
      ],
    },
  ];

  // Non-Annapurna service matched by immutable serviceCode returns ONLY its own docs
  const byCode = collectRequiredDocumentsSnapshot({
    serviceRefs: [{ serviceCode: 'MC2627SRV-055' }],
    servicesCatalog: catalog,
  });
  assert.equal(byCode.length, 2);
  assert.equal(byCode[0].label, 'Hospital Discharge Slip');
  assert.equal(byCode[0].required, true);
  assert.equal(byCode[0].instructions, 'Original copy required');
  assert.equal(byCode[1].required, false);

  // Annapurna service (MC2627SRV-001) merges saved docs with Annapurna bundle docs
  const annapurnaDocs = collectRequiredDocumentsSnapshot({
    serviceRefs: [{ serviceCode: 'MC2627SRV-001' }],
    servicesCatalog: catalog,
  });
  assert.ok(annapurnaDocs.length > 1);
  assert.ok(annapurnaDocs.some((d) => d.label === 'Applicant Declaration Form'));
});

test('resolveAppointmentRequiredDocuments strictly preserves booking-time snapshot after catalog edits', () => {
  const snapshot = [
    {
      docKey: 'old_doc',
      label: 'Original Snapshot Document',
      category: 'Identity',
      required: true,
      instructions: 'Original + 1 photocopy',
      enabled: true,
    },
  ];

  const editedCatalog = [
    {
      serviceId: 'srv-999',
      serviceCode: 'MC2627SRV-999',
      requiredDocuments: [
        {
          docKey: 'new_doc',
          label: 'Edited Catalog Document',
          category: 'New',
          required: false,
          instructions: 'Updated later',
          enabled: true,
        },
      ],
    },
  ];

  const resolved = resolveAppointmentRequiredDocuments({
    snapshot,
    serviceRefs: [{ serviceId: 'srv-999', serviceCode: 'MC2627SRV-999' }],
    servicesCatalog: editedCatalog,
  });

  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].label, 'Original Snapshot Document');
  assert.equal(resolved[0].instructions, 'Original + 1 photocopy');
});

test('formatRequiredDocumentsForMessage and buildAppointmentSummaryMessage include bilingual checklist details', () => {
  const docs = [
    {
      docKey: 'aadhaar',
      label: 'Aadhaar Card',
      category: 'Identity',
      required: true,
      instructions: 'Original + 1 photocopy',
      enabled: true,
    },
    {
      docKey: 'photo',
      label: 'Passport Photo',
      category: 'Support',
      required: false,
      instructions: '',
      enabled: true,
    },
  ];

  const block = formatRequiredDocumentsForMessage(docs);
  assert.match(block, /Documents to Bring/);
  assert.match(block, /প্রয়োজনীয় ডকুমেন্ট/);
  assert.match(block, /1\. Aadhaar Card \(Mandatory\) — Original \+ 1 photocopy/);
  assert.match(block, /2\. Passport Photo \(Optional\)/);

  const message = buildAppointmentSummaryMessage({
    appointmentId: 'MAP-2026-27-000010',
    tokenNumber: 'T-004',
    customerName: 'Ramesh Mondal',
    serviceNames: ['Birth Certificate'],
    appointmentDateDisplay: '26/12/2026',
    slotLabel: '10:00 AM - 10:15 AM',
    totalFee: 120,
    requiredDocuments: docs,
    companyPhone: '+91 8101352105',
  });
  assert.match(message, /MAP-2026-27-000010/);
  assert.match(message, /Token: T-004/);
  assert.match(message, /Aadhaar Card \(Mandatory\) — Original \+ 1 photocopy/);
  assert.match(message, /Passport Photo \(Optional\)/);
});
