import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildThermalAppointmentReceiptProps,
  extractRequiredDocsFromServices,
  ThermalReceipt58,
} from '../frontend/components/print/ThermalReceipt58';
import { AppointmentConfirmationSlipCard } from '../frontend/components/AppointmentConfirmationSlipCard';
import { ANNAPURNA_REQUIRED_DOCUMENTS } from '../shared/annapurnaTypes';
import { MANDATORY_EARLY_ARRIVAL_NOTICE } from '../shared/appointmentHelpers';
import { buildThermalDynamicPageCss } from '../frontend/hooks/useThermalPrint';

test('Only one thermal receipt architecture exists under frontend/ (legacy Hoin58ThermalReceipt deleted)', () => {
  assert.equal(existsSync(resolve('frontend/components/Hoin58ThermalReceipt.tsx')), false);
  assert.equal(existsSync(resolve('frontend/components/ThermalSlip58.tsx')), false);
  assert.equal(existsSync(resolve('frontend/components/print/ThermalReceipt58.tsx')), true);
  assert.equal(existsSync(resolve('frontend/css/thermal-print.css')), true);
  assert.equal(existsSync(resolve('frontend/hooks/useThermalPrint.ts')), true);

  const indexCss = readFileSync(resolve('src/index.css'), 'utf8');
  assert.match(indexCss, /@import\s+"\.\.\/frontend\/css\/thermal-print\.css";/);
  assert.match(indexCss, /@import\s+"\.\.\/frontend\/css\/login-lock\.css";/);
});

test('Static theme.css and thermal-print.css have NO thermal @page rule and NO max-height/overflow:hidden/position:fixed on receipt', () => {
  const themeCss = readFileSync(resolve('frontend/css/theme.css'), 'utf8');
  assert.doesNotMatch(themeCss, /@page\s+munHoin58Page/);
  assert.doesNotMatch(themeCss, /@page\s+munThermal58Page/);
  assert.doesNotMatch(themeCss, /size:\s*58mm/i);
  assert.doesNotMatch(themeCss, /\.hoin-receipt/);

  const thermalCss = readFileSync(resolve('frontend/css/thermal-print.css'), 'utf8');
  const thermalRulesOnly = thermalCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(thermalRulesOnly, /@page\b/);
  assert.doesNotMatch(thermalRulesOnly, /position:\s*fixed/);
  assert.doesNotMatch(thermalRulesOnly, /overflow:\s*hidden/);
  const nonQrBlocks = thermalRulesOnly
    .split('}')
    .filter((b) => !b.includes('.thermal-logo') && !b.includes('.thermal-qr-img'))
    .join('}');
  assert.doesNotMatch(nonQrBlocks, /\bmax-height:\s*(?!none\b)\S/);
  assert.doesNotMatch(thermalRulesOnly, /height:\s*100vh|min-height:\s*100%|120mm|page-break-after|break-after/);
  assert.match(thermalCss, /body\.thermal-print-active/);
  assert.match(thermalCss, /\.printable-receipt/);
  assert.match(thermalCss, /visibility:\s*hidden/);
  assert.match(thermalCss, /visibility:\s*visible/);
  assert.match(thermalCss, /\.thermal-receipt\.thermal-tight/);
  assert.match(thermalCss, /\.thermal-divider/);
});

test('Dynamic @page CSS injects 58mm auto ONLY on print click, isolates .printable-receipt at top-left, and removes fixed heights/page breaks', () => {
  const singleCss = buildThermalDynamicPageCss(false);
  assert.match(singleCss, /@page\s*\{[\s\S]*size:\s*58mm\s+auto;[\s\S]*margin:\s*0mm;/);
  assert.match(singleCss, /html\s+body\.thermal-print-active\s*>\s*\*:not\(\.thermal-print-root\)/);
  assert.match(singleCss, /visibility:\s*hidden/);
  assert.match(singleCss, /\.printable-receipt,[\s\S]*visibility:\s*visible/);
  assert.match(singleCss, /position:\s*absolute\s*!important;[\s\S]*top:\s*0\s*!important;[\s\S]*left:\s*0\s*!important;[\s\S]*width:\s*58mm\s*!important;/);
  assert.match(singleCss, /height:\s*auto\s*!important;/);
  assert.match(singleCss, /min-height:\s*0\s*!important;/);
  assert.match(singleCss, /max-height:\s*none\s*!important;/);
  assert.match(singleCss, /margin:\s*0\s*!important;/);
  assert.match(singleCss, /padding:\s*2mm\s+3mm\s*!important;/);
  assert.match(singleCss, /display:\s*none\s*!important;/);
  assert.doesNotMatch(singleCss, /position:\s*fixed/);
  assert.doesNotMatch(singleCss, /height:\s*100vh|min-height:\s*100%|120mm|page-break-after|break-after/);
  assert.doesNotMatch(singleCss, /overflow:\s*hidden/);
  assert.match(singleCss, /overflow:\s*visible\s*!important;/);
  assert.match(singleCss, /break-inside:\s*avoid\s*!important;/);

  const multiCss = buildThermalDynamicPageCss(true);
  assert.match(multiCss, /break-inside:\s*auto\s*!important;/);
  assert.match(multiCss, /page-break-inside:\s*auto\s*!important;/);
});

test('All 5 screens use useThermalPrint with exactly 1 Print HOIN 58mm Receipt button each and zero legacy imports', () => {
  const files = [
    'frontend/components/AppointmentSlipViewer.tsx',
    'frontend/pages/csc/CscReceiptPrintModal.tsx',
    'frontend/pages/erp/AppointmentsWorkspacePage.tsx',
    'frontend/pages/erp/ApplicationProfileView.tsx',
    'frontend/pages/PublicAppointmentBookingPage.tsx',
  ];
  for (const rel of files) {
    const src = readFileSync(resolve(rel), 'utf8');
    assert.match(src, /useThermalPrint/, `Missing useThermalPrint in ${rel}`);
    assert.doesNotMatch(src, /Hoin58ThermalReceipt/, `Legacy import remaining in ${rel}`);
    assert.doesNotMatch(src, /triggerHoin58Print/, `Legacy trigger remaining in ${rel}`);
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

test('ThermalReceipt58 renders standardized SERVICE INVOICE layout with logo hook, version, service code, and conditional Due Promise Date', () => {
  const partialHtml = renderToStaticMarkup(
    React.createElement(ThermalReceipt58, {
      type: 'INVOICE',
      docTitle: 'SERVICE INVOICE',
      id: 'MINV-2026-27-000502',
      token: 'T-022',
      status: 'PARTIAL / DUE',
      date: '2026-12-23',
      customer: { name: 'Karim Mandal', mobile: '9830011223', id: 'MCC-2026-000099' },
      items: [{ name: 'PVC Smart Card Bundle', code: 'MC-SRV-020', version: 'v2', qty: 1, rate: 500 }],
      totals: {
        subtotal: 500,
        netPayable: 500,
        paid: 200,
        balanceDue: 300,
        paymentMode: 'Cash',
      },
      duePromiseDate: '2026-12-30',
      qrValue: 'MINV-2026-27-000502',
      staffId: 'STF-02',
      issuedDate: '2026-12-23',
    })
  );

  assert.match(partialHtml, /data-thermal-logo="true"/);
  assert.match(partialHtml, /MUN COMPUTER/);
  assert.match(partialHtml, /SERVICE INVOICE/);
  assert.match(partialHtml, /INV: MINV-2026-27-000502/);
  assert.match(partialHtml, /Token: T-022/);
  assert.match(partialHtml, />PARTIAL</);
  assert.match(partialHtml, /CUSTOMER: Karim Mandal/);
  assert.match(partialHtml, /\(9830011223\)/);
  assert.match(partialHtml, /CID: MCC-2026-000099/);
  assert.match(partialHtml, /MC-SRV-020 · v2/);
  assert.match(partialHtml, /GRAND TOTAL \(1 Service\):/);
  assert.match(partialHtml, /Payment Mode: Cash/);
  assert.match(partialHtml, /Paid Amount: ₹200/);
  assert.match(partialHtml, /Balance Due: ₹300/);
  assert.match(partialHtml, /Due Promise Date: 30\/12\/2026/);
  assert.match(partialHtml, /Issued by: STF-02 \(23\/12\/2026\)/);
  assert.match(partialHtml, /\*\*\* Thank You for Visiting \*\*\*/);

  // Paid invoice hides Due Promise Date
  const paidHtml = renderToStaticMarkup(
    React.createElement(ThermalReceipt58, {
      type: 'INVOICE',
      docTitle: 'SERVICE INVOICE',
      id: 'MINV-2026-27-000030',
      status: 'PAID',
      date: '2026-12-23',
      customer: { name: 'Ananya Roy', mobile: '9876500001' },
      items: [{ name: 'Birth Certificate', code: 'MC-SRV-010', qty: 1, rate: 30 }],
      totals: { subtotal: 30, netPayable: 30, paid: 30, balanceDue: 0, paymentMode: 'UPI' },
      duePromiseDate: '2026-12-30',
      qrValue: 'MINV-2026-27-000030',
      staffId: 'STF-01',
    })
  );
  assert.doesNotMatch(paidHtml, /Due Promise Date/);
});

test('Appointment slips keep schedule/slots, dynamic Required Docs, family members, zero audit history, and match invoice sizing', () => {
  const aptHtml = renderToStaticMarkup(
    React.createElement(ThermalReceipt58, {
      type: 'APPOINTMENT',
      docTitle: 'APPOINTMENT SLIP',
      id: 'MC-AT-000000123',
      token: 'T-014',
      status: 'CONFIRMED',
      date: '2026-12-23',
      customer: { name: 'Mamun Reja', mobile: '9876543210' },
      schedule: {
        date: '2026-12-25',
        timeRange: '10:00 AM - 10:30 AM',
        slots: ['10:00 AM', '10:15 AM'],
        durationLabel: '30m',
        unitsCount: 2,
      },
      items: [{ name: 'Land Record Mutation', code: 'MC-SRV-001', qty: 1, rate: 150 }],
      totals: { subtotal: 150, netPayable: 150 },
      requiredDocs: ['Land Deed', 'Khatian Copy'],
      qrValue: 'MC-AT-000000123',
      staffId: 'STF-01',
    })
  );

  assert.match(aptHtml, /APPOINTMENT SLIP/);
  assert.doesNotMatch(aptHtml, /SERVICE INVOICE/);
  assert.doesNotMatch(aptHtml, /Audit History|auditLogs/i);
  assert.match(aptHtml, /SCHEDULE \(IST\):/);
  assert.match(aptHtml, /25-12-2026 \| 10:00 AM - 10:30 AM/);
  assert.match(aptHtml, /Slots \(2\): 10:00 AM, 10:15 AM/);
  assert.match(aptHtml, /Required Docs: Land Deed, Khatian Copy\./);
  assert.doesNotMatch(aptHtml, /Aadhaar Card, Voter ID, PAN Card/);

  // Crowded 8 Bengali services + 4-member family booking auto-tighten and never truncate
  const services = [
    { name: 'আধার কার্ড ঠিকানা ও মোবাইল নম্বর সংশোধন সেবা', code: 'MC-BN-001', qty: 1, rate: 100 },
    { name: 'প্যান কার্ড নতুন আবেদন ও পিভিসি কার্ড প্রিন্ট', code: 'MC-BN-002', qty: 2, rate: 150 },
    { name: 'ভোটার পরিচয়পত্র সংশোধন ও ডিজিটাল ডাউনলোড', code: 'MC-BN-003', qty: 1, rate: 80 },
    { name: 'আয় ও স্থায়ী বাসিন্দার সরকারি শংসাপত্র আবেদন', code: 'MC-BN-004', qty: 1, rate: 120 },
    { name: 'রেশন কার্ড পরিবারের সদস্য সংযোজন ও আধার লিংক', code: 'MC-BN-005', qty: 1, rate: 90 },
    { name: 'কৃষক বন্ধু ও পিএম কিষান ই-কেওয়াইসি নবায়ন', code: 'MC-BN-006', qty: 1, rate: 100 },
    { name: 'পাসপোর্ট সাইজ ছবি ও জরুরি লেমিনেশন কাজ', code: 'MC-BN-007', qty: 1, rate: 60 },
    { name: 'অন্নপূর্ণা যোজনা অভিযোগ নিবন্ধন ও আরটিআই ফাইলিং', code: 'MC-BN-008', qty: 1, rate: 150 },
  ];
  const crowdedHtml = renderToStaticMarkup(
    React.createElement(ThermalReceipt58, {
      type: 'INVOICE',
      docTitle: 'SERVICE INVOICE',
      id: 'MINV-2026-27-000888',
      status: 'PARTIAL / DUE',
      customer: { name: 'মোহাম্মদ মিজানুর রহমান চৌধুরী' },
      items: services,
      totals: { subtotal: 1000, netPayable: 1000, paid: 400, balanceDue: 600, paymentMode: 'Cash' },
      qrValue: 'MINV-2026-27-000888',
      staffId: 'STF-02',
    })
  );
  assert.match(crowdedHtml, /data-thermal-tight="true"/);
  assert.match(crowdedHtml, /thermal-tight/);
  for (const svc of services) assert.ok(crowdedHtml.includes(svc.name), `Missing: ${svc.name}`);
  assert.match(crowdedHtml, /GRAND TOTAL \(8 Services\):/);
  assert.match(crowdedHtml, /Balance Due: ₹600/);

  const familyMembers = [
    { memberIndex: 1, subCaseId: 'MC-AN-000000001-M1', name: 'শ্রীমতি ফাতেমা খাতুন মণ্ডল', relation: 'Self', slotLabel: '10:00 AM - 10:10 AM' },
    { memberIndex: 2, subCaseId: 'MC-AN-000000001-M2', name: 'মোহাম্মদ আব্দুর রহিম মণ্ডল', relation: 'Spouse', slotLabel: '10:10 AM - 10:20 AM' },
    { memberIndex: 3, subCaseId: 'MC-AN-000000001-M3', name: 'তাসলিমা সুলতানা খাতুন', relation: 'Daughter', slotLabel: '10:20 AM - 10:30 AM' },
    { memberIndex: 4, subCaseId: 'MC-AN-000000001-M4', name: 'রফিকুল ইসলাম মণ্ডল', relation: 'Son', slotLabel: '10:30 AM - 10:40 AM' },
  ];
  const famHtml = renderToStaticMarkup(
    React.createElement(ThermalReceipt58, {
      type: 'APPOINTMENT',
      docTitle: 'FAMILY APPOINTMENT',
      id: 'MC-AN-000000001',
      status: 'CONFIRMED',
      customer: { name: 'শ্রীমতি ফাতেমা খাতুন মণ্ডল' },
      items: [{ name: 'Annapurna Yojana Case Registration', qty: 1, rate: 800 }],
      familyMembers,
      familySummaryLine: '4 Members · 16 Tasks · 40m',
      totals: { subtotal: 800, netPayable: 800, paid: 300, balanceDue: 500, paymentStatus: 'Partial' },
      qrValue: 'MC-AN-000000001',
      staffId: 'STF-02',
    })
  );
  assert.match(famHtml, /FAMILY APPOINTMENT/);
  for (const m of familyMembers) {
    assert.ok(famHtml.includes(m.subCaseId));
    assert.ok(famHtml.includes(m.name));
  }
});

test('Appointment modal printing isolates ONLY .thermal-print-root and theme.css excludes .thermal-print-active', () => {
  const themeCss = readFileSync(resolve('frontend/css/theme.css'), 'utf8');
  for (const selector of [
    '.mun-print-modal-backdrop',
    '.mun-print-modal-card',
    '.mun-print-modal-scroll',
    '.mun-print-sheet-container',
    '.mun-print-sheet',
    '.mun-preview-page-number',
  ]) {
    const escaped = selector.replace('.', '\\.');
    assert.match(
      themeCss,
      new RegExp(`body:not\\(\\.mun-printing-cr80\\):not\\(\\.thermal-print-active\\)[^{]*${escaped}`),
      `theme.css rule for ${selector} must exclude .thermal-print-active`
    );
  }

  const thermalCss = readFileSync(resolve('frontend/css/thermal-print.css'), 'utf8');
  assert.match(thermalCss, /html body\.thermal-print-active\s*>\s*\*:not\(\.thermal-print-root\)/);
  assert.match(thermalCss, /html body\.thermal-print-active\s+\.mun-print-modal-backdrop/);
  assert.match(thermalCss, /html body\.thermal-print-active\s+#print-acknowledgement/);
  assert.match(thermalCss, /html body\.thermal-print-active\s+\[role="dialog"\]/);
  assert.match(thermalCss, /html body\.thermal-print-active\s*>\s*\.thermal-print-root/);

  const mapped = buildThermalAppointmentReceiptProps({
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

test('computeApplicationPaymentState and appointment ledger never leak unrelated payments onto a Rs.30 invoice', async () => {
  const { computeApplicationPaymentState } = await import('../shared/paymentLedger');
  const st = computeApplicationPaymentState({
    application: {
      applicationNo: 'MINV-2026-27-000030',
      grossBillAmount: 30,
      discountAmount: 0,
      status: 'Submitted',
    },
    payments: [
      { transactionId: 'TXN-30', applicationNo: 'MINV-2026-27-000030', amount: 30, verificationStatus: 'Confirmed' },
      { transactionId: 'TXN-OTHER', applicationNo: 'MINV-2026-27-000999', amount: 2000, verificationStatus: 'Confirmed' },
      { transactionId: 'TXN-BLANK', applicationNo: '', amount: 950, verificationStatus: 'Confirmed' },
    ],
  });
  assert.equal(st.totalPaid, 30);
  assert.equal(st.netCollected, 30);
  assert.equal(st.balanceDue, 0);

  const aptRoutesSrc = readFileSync(resolve('server/appointmentRoutes.ts'), 'utf8');
  const fnStart = aptRoutesSrc.indexOf('const computeAppointmentLedgerSummary =');
  const fnEnd = aptRoutesSrc.indexOf('const redactPublicAuditActor =', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const fnBody = aptRoutesSrc.slice(fnStart, fnEnd);
  assert.doesNotMatch(fnBody, /appItem\.customerId\.toUpperCase\(\)\s*===\s*resolvedCid/);
  assert.doesNotMatch(fnBody, /pmt\.customerId[\s\S]{0,40}===\s*resolvedCid/);
});

test('Annapurna bundle shows itemized services/fees, all 6 required docs, and 10-min early arrival notice on 58mm thermal and A4 slip cards', () => {
  const annapurnaSlip = {
    appointmentId: 'MC-AT-000000777',
    tokenNumber: 'T-021',
    status: 'Confirmed',
    appointmentDate: '2026-12-29',
    slotStartTime: '10:00',
    slotEndTime: '10:45',
    reservedSlots: ['10:00', '10:15', '10:30'],
    customerName: 'Rina Begum',
    mobile: '9876543210',
    serviceName: 'Annapurna Yojana Application',
    serviceCode: 'ANN-01',
    totalFee: 150,
    estimatedCharge: 150,
    totalDurationMinutes: 45,
    totalCapacityUnits: 3,
    appliedServices: [
      { key: 'rti_filing', label: 'RTI Filing', minutes: 15, locked: true, fee: 50 },
      { key: 'cmo_complaint', label: 'CMO Complaint', minutes: 10, locked: true, fee: 40 },
      { key: 'mla_complaint', label: 'MLA Complaint', minutes: 10, locked: true, fee: 30 },
      { key: 'cpgrams_complaint', label: 'CPGRAMS Complaint', minutes: 10, locked: true, fee: 30 },
    ],
    company: { companyName: 'MUN COMPUTER', address: 'Mamudpur', mobile: '+91 8101352105' },
    qrPayload: '/?trackAppointment=MC-AT-000000777',
  };

  // 58mm thermal receipt
  const thermalProps = buildThermalAppointmentReceiptProps({
    slip: annapurnaSlip as never,
    paidAmount: 50,
    balanceDue: 100,
    paymentStatus: 'PARTIAL',
  });
  assert.ok(thermalProps);
  assert.equal(thermalProps.requiredDocs?.length, ANNAPURNA_REQUIRED_DOCUMENTS.length);
  for (const doc of ANNAPURNA_REQUIRED_DOCUMENTS) {
    assert.ok(thermalProps.requiredDocs?.includes(doc), `Thermal props missing doc: ${doc}`);
  }
  const thermalHtml = renderToStaticMarkup(React.createElement(ThermalReceipt58, thermalProps));
  assert.match(thermalHtml, /SERVICE \/ AMOUNT/);
  assert.match(thermalHtml, /RTI Filing/);
  assert.match(thermalHtml, /₹50\.00/);
  assert.match(thermalHtml, /₹150\.00/);
  assert.match(thermalHtml, /₹100\.00/);
  assert.ok(thermalHtml.includes(MANDATORY_EARLY_ARRIVAL_NOTICE));
  const escapeHtml = (s: string) => s.replace(/&/g, '&amp;');
  for (const doc of ANNAPURNA_REQUIRED_DOCUMENTS) {
    assert.ok(thermalHtml.includes(escapeHtml(doc)), `Thermal HTML missing doc: ${doc}`);
  }

  // A4 confirmation slip card
  const a4Html = renderToStaticMarkup(
    React.createElement(AppointmentConfirmationSlipCard, {
      slip: annapurnaSlip as never,
      paidAmount: 50,
      balanceDue: 100,
      paymentStatus: 'PARTIAL',
    })
  );
  assert.match(a4Html, /Service \/ Amount/);
  assert.match(a4Html, /Included Bundled Services/);
  assert.match(a4Html, /RTI Filing/);
  assert.match(a4Html, /₹150\.00/);
  assert.match(a4Html, /₹50\.00/);
  assert.match(a4Html, /₹100\.00/);
  assert.match(a4Html, /Paid Amount/);
  assert.match(a4Html, /Due Amount/);
  assert.ok(a4Html.includes(MANDATORY_EARLY_ARRIVAL_NOTICE));
  for (const doc of ANNAPURNA_REQUIRED_DOCUMENTS) {
    assert.ok(a4Html.includes(escapeHtml(doc)), `A4 HTML missing doc: ${doc}`);
  }

  // Non-Annapurna unknown service still shows mandatory arrival notice & NO hardcoded docs
  const genericHtml = renderToStaticMarkup(
    React.createElement(AppointmentConfirmationSlipCard, {
      slip: {
        appointmentId: 'MC-AT-000000778',
        tokenNumber: 'T-022',
        status: 'Confirmed',
        appointmentDate: '2026-12-29',
        slotStartTime: '12:00',
        slotEndTime: '12:15',
        customerName: 'Arjun Roy',
        serviceName: 'Generic Print Service',
        serviceCode: 'GEN-01',
        totalFee: 40,
        estimatedCharge: 40,
        company: { companyName: 'MUN COMPUTER', address: 'Mamudpur', mobile: '+91 8101352105' },
        qrPayload: '/?trackAppointment=MC-AT-000000778',
      } as never,
    })
  );
  assert.ok(genericHtml.includes(MANDATORY_EARLY_ARRIVAL_NOTICE));
  assert.doesNotMatch(genericHtml, /Required Documents/);
  assert.match(genericHtml, /₹40\.00/);
});

