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

test('HOIN 58mm CSS calibration uses valid 58mm x 100mm @page size and removes legacy thermal CSS', () => {
  const css = readFileSync(resolve('frontend/css/theme.css'), 'utf8');
  assert.match(css, /@page\s+munHoin58Page\s*\{[\s\S]*size:\s*58mm\s+100mm;[\s\S]*margin:\s*0mm;/);
  assert.doesNotMatch(css, /size:\s*58mm\s+auto/i);
  assert.doesNotMatch(css, /@page\s+munThermal58Page/);
  assert.doesNotMatch(css, /mun-printing-thermal/);
  assert.match(css, /body\.mun-printing-hoin58\s*>\s*\*:not\(#hoin-print-portal\)\s*\{\s*display:\s*none\s*!important;/);
  assert.match(css, /\.hoin-receipt-page\s*\{[\s\S]*max-height:\s*96mm\s*!important;/);
  assert.match(css, /\.hoin-receipt\s*\{[\s\S]*width:\s*48mm;[\s\S]*max-height:\s*96mm;[\s\S]*padding:\s*2mm\s+1mm;[\s\S]*margin:\s*0\s+auto;[\s\S]*box-sizing:\s*border-box;/);
  assert.match(css, /font-family:\s*"Courier New",\s*Courier,\s*monospace;/);
  assert.match(css, /font-size:\s*9\.5px;/);
  assert.match(css, /font-weight:\s*600;/);
  assert.match(css, /\.hoin-qr-img\s*\{[\s\S]*width:\s*52px;[\s\S]*height:\s*52px;/);
  assert.match(css, /\.hoin-qr-compact\s*\{[\s\S]*width:\s*44px;[\s\S]*height:\s*44px;/);
});

test('extractRequiredDocsFromServices deduplicates, skips disabled docs, and never hardcodes defaults', () => {
  const emptyDocs = extractRequiredDocsFromServices({
    serviceRefs: [{ serviceId: 'srv-unknown', serviceCode: 'MC-SRV-999' }],
    servicesCatalog: [
      { serviceId: 'srv-1', serviceCode: 'MC-SRV-001', requiredDocuments: ['Trade License'] },
    ],
  });
  assert.deepEqual(emptyDocs, []);

  const extracted = extractRequiredDocsFromServices({
    serviceRefs: [
      {
        serviceId: 'srv-1',
        requiredDocuments: [
          { label: 'Land Deed', enabled: true },
          { label: 'Disabled Old Doc', enabled: false },
          'land deed',
        ],
      },
      {
        serviceCode: 'MC-SRV-002',
      },
    ],
    servicesCatalog: [
      {
        serviceId: 'srv-1',
        requiredDocuments: [{ name: 'Birth Certificate', enabled: true }],
      },
      {
        serviceCode: 'MC-SRV-002',
        requiredDocuments: ['Ration Card Copy', { label: 'Land Deed', enabled: true }],
      },
    ],
  });
  assert.deepEqual(extracted, ['Land Deed', 'Birth Certificate', 'Ration Card Copy']);
});

test('Hoin58ThermalReceipt renders Appointment Slip with dynamic Required Docs only (no hardcoded list)', () => {
  const withDynamicDocs = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'APPOINTMENT',
      documentId: 'MC-AT-000000123',
      tokenNumber: 'T-014',
      statusLabel: 'CONFIRMED',
      date: '2026-12-23',
      customerName: 'Mamun Reja',
      customerPhone: '9876543210',
      customerId: 'MC-CU-000000045',
      referenceNo: 'MC-RC-000000099',
      scheduleDate: '2026-12-25',
      scheduleTimeRange: '10:00 AM - 10:30 AM',
      slots: ['10:00 AM', '10:15 AM'],
      durationLabel: '30m',
      unitsCount: 2,
      services: [
        { name: 'Land Record Mutation', code: 'MC-SRV-001', amount: 150 },
        { name: 'Trade License Filing', code: 'MC-SRV-002', amount: 250 },
      ],
      requiredDocs: ['Land Deed', 'Khatian Copy'],
      totalAmount: 400,
      staffId: 'STF-01',
      issuedDate: '2026-12-23',
    })
  );

  assert.match(withDynamicDocs, /MUN COMPUTER/);
  assert.match(withDynamicDocs, /Village Mamudpur \(Chowmatha More\)/);
  assert.match(withDynamicDocs, /Mob: \+91 8101352105/);
  assert.match(withDynamicDocs, /APPOINTMENT SLIP/);
  assert.match(withDynamicDocs, /ID: MC-AT-000000123/);
  assert.match(withDynamicDocs, /Token: T-014/);
  assert.match(withDynamicDocs, /CONFIRMED/);
  assert.match(withDynamicDocs, /Date: 23\/12\/2026/);
  assert.match(withDynamicDocs, /CUSTOMER: Mamun Reja \(9876543210\)/);
  assert.match(withDynamicDocs, /CID: MC-CU-000000045/);
  assert.match(withDynamicDocs, /REF: MC-RC-000000099/);
  assert.match(withDynamicDocs, /SCHEDULE \(IST\):/);
  assert.match(withDynamicDocs, /25-12-2026 \| 10:00 AM - 10:30 AM/);
  assert.match(withDynamicDocs, /Slots \(2\): 10:00 AM, 10:15 AM/);
  assert.match(withDynamicDocs, /1\. Land Record Mutation/);
  assert.match(withDynamicDocs, /2\. Trade License Filing/);
  assert.match(withDynamicDocs, /TOTAL \(30m \| 2 units\):/);
  assert.match(withDynamicDocs, /Required Docs: Land Deed, Khatian Copy\./);
  assert.doesNotMatch(withDynamicDocs, /Aadhaar Card, Voter ID, PAN Card/);

  const withoutDocs = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'APPOINTMENT',
      documentId: 'MC-AT-000000124',
      tokenNumber: 'T-015',
      statusLabel: 'CONFIRMED',
      date: '2026-12-23',
      customerName: 'Rina Begum',
      services: [{ name: 'General Inquiry', code: 'MC-SRV-099', amount: 0 }],
      requiredDocs: [],
      totalAmount: 0,
    })
  );
  assert.doesNotMatch(withoutDocs, /Required Docs:/);
  assert.doesNotMatch(withoutDocs, /Aadhaar Card, Voter ID, PAN Card/);
});

test('Hoin58ThermalReceipt splits 8 long Bengali services across multiple <=100mm slips with zero truncation', () => {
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

  const html = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'INVOICE',
      documentId: 'MINV-2026-27-000888',
      tokenNumber: 'T-088',
      statusLabel: 'PARTIAL / DUE',
      date: '2026-12-23',
      customerName: 'মোহাম্মদ মিজানুর রহমান চৌধুরী (মামুদপুর, ডোমকল)',
      services,
      totalAmount: 1000,
      discountAmount: 50,
      paymentMode: 'UPI',
      paidAmount: 400,
      balanceDue: 550,
      duePromiseDate: '2026-12-30',
      staffId: 'ADMIN',
      issuedDate: '2026-12-23',
    })
  );

  const pageMatches = html.match(/class="hoin-receipt hoin-receipt-page/g) || [];
  assert.ok(pageMatches.length >= 2, `Expected >=2 pages for 8 long Bengali services, got ${pageMatches.length}`);
  assert.match(html, /data-thermal-max-length="100mm"/);
  assert.match(html, /Cont\. on slip 2\//);
  for (const svc of services) {
    assert.ok(html.includes(svc.name), `Missing service on thermal receipt: ${svc.name}`);
  }
  assert.match(html, /GRAND TOTAL \(8 Services\):/);
  assert.match(html, /Paid Amount/);
  assert.match(html, /₹400/);
  assert.match(html, /Balance Due/);
  assert.match(html, /₹550/);
  assert.match(html, /Token: T-088/);
});

test('Hoin58ThermalReceipt preserves all 4 family members with Bengali names, subCaseIds, and partial payment', () => {
  const familyMembers = [
    {
      memberIndex: 1,
      subCaseId: 'MC-AN-000000001-M1',
      name: 'শ্রীমতি ফাতেমা খাতুন মণ্ডল',
      relation: 'Self',
      slotLabel: '10:00 AM - 10:10 AM',
      servicesSummary: 'Annapurna Yojana Case Registration',
    },
    {
      memberIndex: 2,
      subCaseId: 'MC-AN-000000001-M2',
      name: 'মোহাম্মদ আব্দুর রহিম মণ্ডল',
      relation: 'Spouse',
      slotLabel: '10:10 AM - 10:20 AM',
      servicesSummary: 'Annapurna Yojana Case Registration',
    },
    {
      memberIndex: 3,
      subCaseId: 'MC-AN-000000001-M3',
      name: 'তাসলিমা সুলতানা খাতুন',
      relation: 'Daughter',
      slotLabel: '10:20 AM - 10:30 AM',
      servicesSummary: 'Annapurna Yojana Case Registration',
    },
    {
      memberIndex: 4,
      subCaseId: 'MC-AN-000000001-M4',
      name: 'রফিকুল ইসলাম মণ্ডল',
      relation: 'Son',
      slotLabel: '10:30 AM - 10:40 AM',
      servicesSummary: 'Annapurna Yojana Case Registration',
    },
  ];

  const html = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'APPOINTMENT',
      documentId: 'MC-AN-000000001',
      tokenNumber: 'T-040',
      statusLabel: 'CONFIRMED',
      date: '2026-12-23',
      customerName: 'শ্রীমতি ফাতেমা খাতুন মণ্ডল',
      customerPhone: '9830011223',
      scheduleDate: '2026-12-26',
      scheduleTimeRange: '10:00 AM - 10:40 AM',
      slots: ['10:00 AM', '10:10 AM', '10:20 AM', '10:30 AM'],
      durationLabel: '40m',
      unitsCount: 4,
      services: [{ name: 'Annapurna Yojana Case Registration', code: 'MC-AN-SRV', amount: 800 }],
      familyMembers,
      familySummaryLine: '4 Members · 16 Tasks · 40m',
      requiredDocs: ['Family Ration Card', 'Bank Passbook'],
      totalAmount: 800,
      paidAmount: 300,
      balanceDue: 500,
      paymentStatus: 'Partial',
    })
  );

  assert.match(html, /FAMILY APPOINTMENT/);
  assert.match(html, /4 Members · 16 Tasks · 40m/);
  for (const m of familyMembers) {
    assert.ok(html.includes(m.subCaseId), `Missing subCaseId: ${m.subCaseId}`);
    assert.ok(html.includes(m.name), `Missing member name: ${m.name}`);
  }
  assert.match(html, /Paid \(Partial\)/);
  assert.match(html, /₹300/);
  assert.match(html, /Balance Due/);
  assert.match(html, /₹500/);
  assert.match(html, /Required Docs: Family Ration Card, Bank Passbook\./);
});

test('Hoin58ThermalReceipt renders PAID and PARTIAL / DUE Invoices cleanly', () => {
  const paidHtml = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'INVOICE',
      documentId: 'MINV-2026-27-000501',
      statusLabel: 'PAID',
      date: '2026-12-23',
      customerName: 'Rahim Sk',
      customerPhone: '9123456789',
      customerId: 'MCC-2026-000088',
      referenceNo: 'MCR-2026-000210',
      services: [
        { name: 'Land Record Printout', code: 'MC-SRV-010', amount: 100 },
        { name: 'Income Certificate', code: 'MC-SRV-011', amount: 200 },
      ],
      totalAmount: 300,
      paymentMode: 'UPI',
      paidAmount: 300,
      balanceDue: 0,
      staffId: 'ADMIN',
      issuedDate: '2026-12-23',
    })
  );

  assert.match(paidHtml, /SERVICE INVOICE/);
  assert.match(paidHtml, /INV: MINV-2026-27-000501/);
  assert.match(paidHtml, />PAID</);
  assert.match(paidHtml, /GRAND TOTAL \(2 Services\):/);
  assert.match(paidHtml, /Payment: UPI \| Status: PAID/);
  assert.doesNotMatch(paidHtml, /SCHEDULE \(IST\):/);
  assert.doesNotMatch(paidHtml, /Due Promise Date/);
  assert.match(paidHtml, /Digital service charges are non-refundable once processed\./);

  const partialHtml = renderToStaticMarkup(
    React.createElement(Hoin58ThermalReceipt, {
      type: 'INVOICE',
      documentId: 'MINV-2026-27-000502',
      tokenNumber: 'T-022',
      statusLabel: 'PARTIAL / DUE',
      date: '2026-12-23',
      customerName: 'Karim Mandal',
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

  assert.match(partialHtml, /PARTIAL \/ DUE/);
  assert.match(partialHtml, /Payment Mode/);
  assert.match(partialHtml, /Paid Amount/);
  assert.match(partialHtml, /₹200/);
  assert.match(partialHtml, /Balance Due/);
  assert.match(partialHtml, /₹300/);
  assert.match(partialHtml, /Due Promise Date/);
  assert.match(partialHtml, /30\/12\/2026/);
});

test('buildHoinAppointmentReceiptProps maps reserved slots, ledger balances, and live catalog Required Docs', () => {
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
      mobile: '9988776655',
      existingCustomerId: 'MC-CU-000000012',
      referenceNumber: 'MC-RC-000000019',
      serviceName: 'Voter ID Form 8',
      serviceCode: 'MC-SRV-008',
      estimatedCharge: 120,
      slotDurationMinutes: 30,
      totalCapacityUnits: 2,
      bookingSource: 'COUNTER-1',
      bookedAt: '2026-12-23T06:00:00.000Z',
      company: {
        companyName: 'MUN COMPUTER',
        address: 'Mamudpur',
        mobile: '+91 8101352105',
      },
      qrPayload: '/?trackAppointment=MC-AT-000000042',
    } as never,
    staffId: 'STF-09',
    paidAmount: 50,
    balanceDue: 70,
    paymentStatus: 'Partial',
    servicesCatalog: [
      {
        serviceCode: 'MC-SRV-008',
        requiredDocuments: ['EPIC Number', { label: 'Address Proof', enabled: true }],
      },
    ],
  });

  assert.ok(mapped);
  assert.equal(mapped.type, 'APPOINTMENT');
  assert.equal(mapped.documentId, 'MC-AT-000000042');
  assert.equal(mapped.tokenNumber, 'T-007');
  assert.deepEqual(mapped.slots, ['11:00 AM', '11:15 AM']);
  assert.equal(mapped.unitsCount, 2);
  assert.equal(mapped.durationLabel, '30m');
  assert.equal(mapped.staffId, 'STF-09');
  assert.equal(mapped.paidAmount, 50);
  assert.equal(mapped.balanceDue, 70);
  assert.equal(mapped.paymentStatus, 'Partial');
  assert.deepEqual(mapped.requiredDocs, ['EPIC Number', 'Address Proof']);
});
