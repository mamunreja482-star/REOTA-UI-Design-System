import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildHoinAppointmentReceiptProps,
  extractRequiredDocsFromServices,
  Hoin58ThermalReceipt,
} from '../frontend/components/Hoin58ThermalReceipt';
import { buildHoin58DynamicPrintCss } from '../frontend/services/printAcknowledgement';

test('Static theme.css has NO thermal @page rule (A4 stays untouched) and NO max-height/overflow:hidden/position:fixed on receipt', () => {
  const css = readFileSync(resolve('frontend/css/theme.css'), 'utf8');
  assert.doesNotMatch(css, /@page\s+munHoin58Page/);
  assert.doesNotMatch(css, /@page\s+munThermal58Page/);
  assert.doesNotMatch(css, /size:\s*58mm/i);
  assert.doesNotMatch(css, /mun-printing-thermal/);
  const receiptSection = css.slice(
    css.indexOf('.hoin-receipt-stack'),
    css.indexOf('.hoin-header')
  );
  const receiptBlocks = receiptSection
    .split('}')
    .filter((b) => !b.includes('.hoin-logo'))
    .join('}');
  assert.doesNotMatch(receiptBlocks, /position:\s*fixed/);
  assert.doesNotMatch(receiptBlocks, /max-height:/);
  assert.doesNotMatch(receiptBlocks, /overflow:\s*hidden/);
  assert.match(css, /\.hoin-receipt\.hoin-tight/);
  assert.match(css, /\.thermal-divider/);
});

test('Dynamic thermal CSS injects 58mm x 120mm @page ONLY on click, without position:fixed, max-height, or overflow:hidden', () => {
  const singleCss = buildHoin58DynamicPrintCss(false);
  assert.match(singleCss, /@page\s*\{[\s\S]*size:\s*58mm\s+120mm;[\s\S]*margin:\s*0mm\s*!important;/);
  assert.match(singleCss, /body\s*>\s*\*:not\(\.thermal-print-root\)/);
  assert.match(singleCss, /display:\s*none\s*!important;/);
  assert.doesNotMatch(singleCss, /position:\s*fixed/);
  assert.doesNotMatch(singleCss, /max-height:/);
  assert.doesNotMatch(singleCss, /overflow:\s*hidden/);
  assert.match(singleCss, /overflow:\s*visible\s*!important;/);
  assert.match(singleCss, /break-inside:\s*avoid\s*!important;/);

  const multiCss = buildHoin58DynamicPrintCss(true);
  assert.match(multiCss, /break-inside:\s*auto\s*!important;/);
  assert.match(multiCss, /page-break-inside:\s*auto\s*!important;/);
});

test('All 5 screens portal directly under body inside div.thermal-print-root with 1 button each', () => {
  const files = [
    'frontend/components/AppointmentSlipViewer.tsx',
    'frontend/pages/csc/CscReceiptPrintModal.tsx',
    'frontend/pages/erp/AppointmentsWorkspacePage.tsx',
    'frontend/pages/erp/ApplicationProfileView.tsx',
    'frontend/pages/PublicAppointmentBookingPage.tsx',
  ];
  for (const rel of files) {
    const src = readFileSync(resolve(rel), 'utf8');
    assert.match(src, /className="thermal-print-root"/, `Missing thermal-print-root in ${rel}`);
    const btnCount = (src.match(/Print HOIN 58mm Receipt/g) || []).length;
    assert.equal(btnCount, 1, `Expected exactly 1 HOIN button in ${rel}, got ${btnCount}`);
  }
});

test('extractRequiredDocsFromServices deduplicates, skips disabled docs, and never hardcodes defaults', () => {
  assert.deepEqual(
    extractRequiredDocsFromServices({
      serviceRefs: [{ serviceId: 'srv-unknown' }],
      servicesCatalog: [{ serviceId: 'srv-1', requiredDocuments: ['Trade License'] }],
    }),
    []
  );
  assert.deepEqual(
    extractRequiredDocsFromServices({
      serviceRefs: [
        {
          serviceId: 'srv-1',
          requiredDocuments: [
            { label: 'Land Deed', enabled: true },
            { label: 'Disabled Old Doc', enabled: false },
            'land deed',
          ],
        },
        { serviceCode: 'MC-SRV-002' },
      ],
      servicesCatalog: [
        { serviceId: 'srv-1', requiredDocuments: [{ name: 'Birth Certificate', enabled: true }] },
        { serviceCode: 'MC-SRV-002', requiredDocuments: ['Ration Card Copy'] },
      ],
    }),
    ['Land Deed', 'Birth Certificate', 'Ration Card Copy']
  );
});

test('Hoin58ThermalReceipt renders exact SERVICE INVOICE layout with logo hook and payment rows', () => {
  const html = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'INVOICE',
      documentId: 'MINV-2026-27-000502',
      tokenNumber: 'T-022',
      statusLabel: 'PARTIAL / DUE',
      date: '2026-12-23',
      customerName: 'Karim Mandal',
      customerPhone: '9830011223',
      customerId: 'MCC-2026-000099',
      services: [{ name: 'PVC Smart Card Bundle', code: 'MC-SRV-020', amount: 500 }],
      totalAmount: 500,
      paymentMode: 'Cash',
      paidAmount: 200,
      balanceDue: 300,
      duePromiseDate: '2026-12-30',
      staffId: 'STF-02',
      issuedDate: '2026-12-23',
    })
  );

  assert.match(html, /data-hoin-logo="true"/);
  assert.match(html, /MUN COMPUTER/);
  assert.match(html, /SERVICE INVOICE/);
  assert.match(html, /INV: MINV-2026-27-000502/);
  assert.match(html, /Token: T-022/);
  assert.match(html, />PARTIAL</);
  assert.match(html, /CUSTOMER: Karim Mandal/);
  assert.match(html, /\(9830011223\)/);
  assert.match(html, /CID: MCC-2026-000099/);
  assert.match(html, /GRAND TOTAL \(1 Service\):/);
  assert.match(html, /Payment Mode: Cash/);
  assert.match(html, /Paid Amount: ₹200/);
  assert.match(html, /Balance Due: ₹300/);
  assert.match(html, /Due Promise Date: 30\/12\/2026/);
  assert.match(html, /Issued by: STF-02 \(23\/12\/2026\)/);
  assert.match(html, /\*\*\* Thank You for Visiting \*\*\*/);
});

test('Appointment slips keep their own title, SCHEDULE (IST) block, and dynamic Required Docs (never turned into invoices)', () => {
  const html = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'APPOINTMENT',
      documentId: 'MC-AT-000000123',
      tokenNumber: 'T-014',
      statusLabel: 'CONFIRMED',
      date: '2026-12-23',
      customerName: 'Mamun Reja',
      customerPhone: '9876543210',
      scheduleDate: '2026-12-25',
      scheduleTimeRange: '10:00 AM - 10:30 AM',
      slots: ['10:00 AM', '10:15 AM'],
      durationLabel: '30m',
      unitsCount: 2,
      services: [{ name: 'Land Record Mutation', code: 'MC-SRV-001', amount: 150 }],
      requiredDocs: ['Land Deed', 'Khatian Copy'],
      totalAmount: 150,
    })
  );

  assert.match(html, /APPOINTMENT SLIP/);
  assert.doesNotMatch(html, /SERVICE INVOICE/);
  assert.match(html, /SCHEDULE \(IST\):/);
  assert.match(html, /25-12-2026 \| 10:00 AM - 10:30 AM/);
  assert.match(html, /Slots \(2\): 10:00 AM, 10:15 AM/);
  assert.match(html, /Required Docs: Land Deed, Khatian Copy\./);
  assert.doesNotMatch(html, /Aadhaar Card, Voter ID, PAN Card/);
});

test('Crowded receipt auto-enables tight spacing and preserves all 8 Bengali services and 4 family members', () => {
  const services = [
    { name: 'আধার কার্ড ঠিকানা ও মোবাইল নম্বর সংশোধন সেবা', code: 'MC-BN-001', amount: 100 },
    { name: 'প্যান কার্ড নতুন আবেদন ও পিভিসি কার্ড প্রিন্ট', code: 'MC-BN-002', qty: 2, amount: 300 },
    { name: 'ভোটার পরিচয়পত্র সংশোধন ও ডিজিটাল ডাউনলোড', code: 'MC-BN-003', amount: 80 },
    { name: 'আয় ও স্থায়ী বাসিন্দার সরকারি শংসাপত্র আবেদন', code: 'MC-BN-004', amount: 120 },
    { name: 'রেশন কার্ড পরিবারের সদস্য সংযোজন ও আধার লিংক', code: 'MC-BN-005', amount: 90 },
    { name: 'কৃষক বন্ধু ও পিএম কিষান ই-কেওয়াইসি নবায়ন', code: 'MC-BN-006', amount: 100 },
    { name: 'পাসপোর্ট সাইজ ছবি ও জরুরি লেমিনেশন কাজ', code: 'MC-BN-007', amount: 60 },
    { name: 'অন্নপূর্ণা যোজনা অভিযোগ নিবন্ধন ও আরটিআই ফাইলিং', code: 'MC-BN-008', amount: 150 },
  ];
  const invHtml = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'INVOICE',
      documentId: 'MINV-2026-27-000888',
      statusLabel: 'PARTIAL / DUE',
      customerName: 'মোহাম্মদ মিজানুর রহমান চৌধুরী',
      services,
      totalAmount: 1000,
      paidAmount: 400,
      balanceDue: 600,
    })
  );
  assert.match(invHtml, /data-thermal-tight="true"/);
  assert.match(invHtml, /hoin-tight/);
  for (const svc of services) assert.ok(invHtml.includes(svc.name), `Missing: ${svc.name}`);
  assert.match(invHtml, /GRAND TOTAL \(8 Services\):/);
  assert.match(invHtml, /Balance Due: ₹600/);

  const familyMembers = [
    { memberIndex: 1, subCaseId: 'MC-AN-000000001-M1', name: 'শ্রীমতি ফাতেমা খাতুন মণ্ডল', relation: 'Self', slotLabel: '10:00 AM - 10:10 AM' },
    { memberIndex: 2, subCaseId: 'MC-AN-000000001-M2', name: 'মোহাম্মদ আব্দুর রহিম মণ্ডল', relation: 'Spouse', slotLabel: '10:10 AM - 10:20 AM' },
    { memberIndex: 3, subCaseId: 'MC-AN-000000001-M3', name: 'তাসলিমা সুলতানা খাতুন', relation: 'Daughter', slotLabel: '10:20 AM - 10:30 AM' },
    { memberIndex: 4, subCaseId: 'MC-AN-000000001-M4', name: 'রফিকুল ইসলাম মণ্ডল', relation: 'Son', slotLabel: '10:30 AM - 10:40 AM' },
  ];
  const famHtml = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'APPOINTMENT',
      documentId: 'MC-AN-000000001',
      statusLabel: 'CONFIRMED',
      customerName: 'শ্রীমতি ফাতেমা খাতুন মণ্ডল',
      services: [{ name: 'Annapurna Yojana Case Registration', amount: 800 }],
      familyMembers,
      familySummaryLine: '4 Members · 16 Tasks · 40m',
      totalAmount: 800,
      paidAmount: 300,
      balanceDue: 500,
      paymentStatus: 'Partial',
    })
  );
  assert.match(famHtml, /data-thermal-tight="true"/);
  assert.match(famHtml, /FAMILY APPOINTMENT/);
  for (const m of familyMembers) {
    assert.ok(famHtml.includes(m.subCaseId));
    assert.ok(famHtml.includes(m.name));
  }
});

test('buildHoinAppointmentReceiptProps maps live catalog Required Docs cleanly', () => {
  const mapped = buildHoinAppointmentReceiptProps({
    slip: {
      appointmentId: 'MC-AT-000000042',
      tokenNumber: 'T-007',
      status: 'Confirmed',
      appointmentDate: '2026-12-28',
      slotStartTime: '11:00',
      slotEndTime: '11:30',
      reservedSlots: ['11:00', '11:15'],
      customerName: 'Sujata Das',
      serviceName: 'Voter ID Form 8',
      serviceCode: 'MC-SRV-008',
      estimatedCharge: 120,
      company: { companyName: 'MUN COMPUTER', address: 'Mamudpur', mobile: '+91 8101352105' },
      qrPayload: '/?trackAppointment=MC-AT-000000042',
    } as never,
    servicesCatalog: [{ serviceCode: 'MC-SRV-008', requiredDocuments: ['EPIC Number', { label: 'Address Proof', enabled: true }] }],
  });
  assert.ok(mapped);
  assert.deepEqual(mapped.requiredDocs, ['EPIC Number', 'Address Proof']);
});
