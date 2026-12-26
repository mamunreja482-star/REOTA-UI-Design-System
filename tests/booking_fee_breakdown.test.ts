import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ANNAPURNA_SERVICE_CONFIG_ID,
  computeAnnapurnaBundleTotals,
  computeBookingFeeBreakdown,
  createDefaultAnnapurnaServiceConfig,
} from '../shared/annapurnaTypes.js';

const ROOT = process.cwd();

test('zero-fee Annapurna Yojana + Krishak Bandhu bundle preserves explicit ₹0.00 totals and all 4 locked tasks', () => {
  const cfg = createDefaultAnnapurnaServiceConfig();
  const bundle = computeAnnapurnaBundleTotals({
    config: cfg,
    familyMemberCount: 2,
    baseSlotMinutes: 15,
  });
  assert.equal(bundle.appliedServices.length, 4);
  assert.equal(bundle.perPersonBundleFee, 0);
  assert.equal(bundle.totalBundleFee, 0);
  assert.equal(bundle.hasConfiguredZeroFees, true);
  assert.equal(bundle.totalTasks, 8);
  assert.equal(bundle.totalMinutes, 100);

  const breakdown = computeBookingFeeBreakdown({
    items: [
      {
        serviceId: ANNAPURNA_SERVICE_CONFIG_ID,
        serviceCode: 'MC2627SRV-001',
        name: 'Annapurna Yojana',
        unitServiceFee: 0,
      },
      {
        serviceId: 'krishak_bandhu',
        serviceCode: 'MC2627SRV-003',
        name: 'Krishak Bandhu',
        unitServiceFee: 0,
      },
    ],
    annapurnaBundle: bundle,
  });
  assert.equal(breakdown.serviceFee, 0);
  assert.equal(breakdown.bundleFee, 0);
  assert.equal(breakdown.totalFee, 0);
  assert.equal(breakdown.grandTotal, 0);
  assert.equal(breakdown.isZeroTotal, true);
  assert.equal(breakdown.items.length, 2);
});

test('configured bundle fees and service fees multiply by member count without double counting', () => {
  const cfg = createDefaultAnnapurnaServiceConfig({
    bundledServices: [
      { key: 'rti_filing', label: 'RTI Filing', minutes: 15, fee: 50, locked: true, active: true, order: 1 },
      { key: 'cmo_complaint', label: 'CMO Complaint', minutes: 10, fee: 25, locked: true, active: true, order: 2 },
      { key: 'mla_complaint', label: 'MLA Complaint', minutes: 10, fee: 0, locked: true, active: true, order: 3 },
      { key: 'cpgrams_complaint', label: 'CPGRAMS / Citizen Portal Complaint', minutes: 15, fee: 25, locked: true, active: true, order: 4 },
    ],
  });
  const bundle = computeAnnapurnaBundleTotals({
    config: cfg,
    familyMemberCount: 3,
    baseSlotMinutes: 15,
  });
  assert.equal(bundle.perPersonBundleFee, 100);
  assert.equal(bundle.totalBundleFee, 300);
  assert.equal(bundle.hasItemFees, true);
  assert.equal(bundle.hasConfiguredZeroFees, true);

  const breakdown = computeBookingFeeBreakdown({
    items: [
      {
        serviceId: ANNAPURNA_SERVICE_CONFIG_ID,
        serviceCode: 'MC2627SRV-001',
        name: 'Annapurna Yojana',
        unitServiceFee: 20,
      },
      {
        serviceId: 'krishak_bandhu',
        serviceCode: 'MC2627SRV-003',
        name: 'Krishak Bandhu',
        unitServiceFee: 40,
      },
    ],
    annapurnaBundle: bundle,
  });
  // Annapurna serviceFee = 20 * 3 = 60, Krishak Bandhu = 40 * 1 = 40 => serviceFee = 100
  // Bundle fee = 100 * 3 = 300
  // Total = 400
  assert.equal(breakdown.serviceFee, 100);
  assert.equal(breakdown.bundleFee, 300);
  assert.equal(breakdown.totalFee, 400);
  assert.equal(breakdown.grandTotal, 400);
  assert.equal(breakdown.items[0].serviceFee, 60);
  assert.equal(breakdown.items[0].bundleFee, 300);
  assert.equal(breakdown.items[0].totalFee, 360);
  assert.equal(breakdown.items[1].serviceFee, 40);
  assert.equal(breakdown.items[1].bundleFee, 0);
  assert.equal(breakdown.items[1].totalFee, 40);
});

test('public booking UI, bundle card, slip card, and backend routes wire serviceFee/bundleFee/totalFee', () => {
  const bookingPage = fs.readFileSync(
    path.join(ROOT, 'frontend/pages/PublicAppointmentBookingPage.tsx'),
    'utf8'
  );
  assert.match(bookingPage, /step2-fee-summary/);
  assert.match(bookingPage, /Service Fee \(₹\)/);
  assert.match(bookingPage, /Bundle Fee \(₹\)/);
  assert.match(bookingPage, /Total Fee \/ Payable \(₹\)/);
  assert.match(bookingPage, /₹0\.00 \/ Free/);
  assert.match(bookingPage, /serviceFee: selectionTotals\.serviceFee/);
  assert.match(bookingPage, /bundleFee: selectionTotals\.bundleFee/);
  assert.match(bookingPage, /totalFee: selectionTotals\.totalFee/);

  const bundleCard = fs.readFileSync(
    path.join(ROOT, 'frontend/components/annapurna/AnnapurnaBookingBundleCard.tsx'),
    'utf8'
  );
  assert.match(bundleCard, /bundle-fee-pill/);
  assert.match(bundleCard, /Service Fee \(₹\)/);
  assert.match(bundleCard, /Bundle Fee \(₹\)/);
  assert.match(bundleCard, /Total Fee \/ Payable \(₹\)/);
  assert.match(bundleCard, /₹0\.00 \/ Free/);

  const slipCard = fs.readFileSync(
    path.join(ROOT, 'frontend/components/AppointmentConfirmationSlipCard.tsx'),
    'utf8'
  );
  assert.match(slipCard, /Service Fee/);
  assert.match(slipCard, /Bundle Fee/);
  assert.match(slipCard, /₹0\.00 \/ Free/);

  const apptRoutes = fs.readFileSync(
    path.join(ROOT, 'server/appointmentRoutes.ts'),
    'utf8'
  );
  assert.match(apptRoutes, /computeBookingFeeBreakdown/);
  assert.match(apptRoutes, /serviceFee,/);
  assert.match(apptRoutes, /bundleFee,/);

  const slotRoutes = fs.readFileSync(
    path.join(ROOT, 'server/slotBookingRoutes.ts'),
    'utf8'
  );
  assert.match(slotRoutes, /computeBookingFeeBreakdown/);
  assert.match(slotRoutes, /serviceFee,/);
  assert.match(slotRoutes, /bundleFee,/);
});
