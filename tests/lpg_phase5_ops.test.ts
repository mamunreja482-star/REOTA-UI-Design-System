import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildDeliveryReceiptInput,
  buildFollowUpReceiptInput,
  buildLpgReceiptData,
  buildReminderReceiptInput,
} from '../frontend/pages/lpg/LpgSharedComponents.js';

test('Phase 5 — Delivery receipt includes Delivery ID, filled/empty serials, staff & strips secrets', () => {
  const input = buildDeliveryReceiptInput({
    deliveryId: 'DLV-2026-27-000012',
    linkedBookingRef: 'MC-LP-000000042',
    officialBookingRef: 'IOCL-998877',
    deliveryDate: '2026-12-24',
    cylinderSerialOut: 'FILL-A1029',
    cylinderSerialIn: 'EMPTY-B8841',
    deliveryStaff: 'Raju Mandal',
    status: 'Delivered',
    receiverNote: 'Handed over at gate',
    consumerNumber: '708958168',
    customer: {
      customerId: 'MCC-2026-27-000101',
      fullName: 'Amina Begum',
      mobile: '9800001111',
      village: 'Mamudpur',
      district: 'Murshidabad',
    },
  });
  // Inject forbidden fields to confirm buildLpgReceiptData always strips them
  input.fields?.push(
    { label: 'IndianOil App Password', value: 'SECRET_PWD' },
    { label: 'Aadhaar Number', value: '999988887777' }
  );

  const vm = buildLpgReceiptData(input);
  const byLabel = new Map(vm.fields.map((f) => [f.label, f.value]));
  assert.equal(vm.receiptRef, 'DLV-2026-27-000012');
  assert.equal(vm.linkedBookingDisplay, 'MC-LP-000000042');
  assert.equal(byLabel.get('Delivery ID'), 'DLV-2026-27-000012');
  assert.equal(byLabel.get('Filled Cylinder Serial Out'), 'FILL-A1029');
  assert.equal(byLabel.get('Empty Cylinder Serial In'), 'EMPTY-B8841');
  assert.equal(byLabel.get('Delivery Staff'), 'Raju Mandal');
  assert.equal(vm.amountDue, 0);
  assert.equal(vm.showUpiQr, false);
  assert.equal(JSON.stringify(vm).includes('SECRET_PWD'), false);
  assert.equal(JSON.stringify(vm).includes('999988887777'), false);
});

test('Phase 5 — Reminder receipt includes Basis, Remind On, Due Date & no linked booking fallback', () => {
  const input = buildReminderReceiptInput({
    connectionId: 'CONN-001',
    consumerNumber: '7208216534',
    basis: 'Delivery Date',
    basisDate: '2026-12-01',
    remindOnDate: '2026-12-23',
    dueDate: '2026-12-26',
    intervalDays: 25,
    ruleVersion: 3,
    status: 'Due Soon',
    customer: {
      customerId: 'MCC-2026-27-000102',
      fullName: 'Kabir Hossain',
      mobile: '9800002222',
    },
  });
  const vm = buildLpgReceiptData(input);
  const byLabel = new Map(vm.fields.map((f) => [f.label, f.value]));
  assert.equal(vm.linkedBookingDisplay, 'No linked booking');
  assert.equal(byLabel.get('Basis'), 'Delivery Date');
  assert.equal(byLabel.get('Remind On'), '2026-12-23');
  assert.equal(byLabel.get('Due Date'), '2026-12-26');
  assert.equal(vm.amountDue, 0);
  assert.equal(vm.showUpiQr, false);
});

test('Phase 5 — Follow-up receipt includes channel, outcome, note & zero secrets', () => {
  const input = buildFollowUpReceiptInput({
    followUpId: 'FUP-2026-27-000007',
    consumerNumber: '708958168',
    channel: 'WhatsApp',
    outcome: 'Callback Requested',
    note: 'Customer asked to call tomorrow morning',
    scheduledDate: '2026-12-25',
    customer: {
      customerId: 'MCC-2026-27-000101',
      fullName: 'Amina Begum',
      mobile: '9800001111',
    },
  });
  const vm = buildLpgReceiptData(input);
  const byLabel = new Map(vm.fields.map((f) => [f.label, f.value]));
  assert.equal(vm.receiptRef, 'FUP-2026-27-000007');
  assert.equal(byLabel.get('Channel'), 'WhatsApp');
  assert.equal(byLabel.get('Outcome'), 'Callback Requested');
  assert.equal(byLabel.get('Note'), 'Customer asked to call tomorrow morning');
  assert.equal(vm.linkedBookingDisplay, 'No linked booking');
  assert.equal(vm.amountDue, 0);
  assert.equal(vm.showUpiQr, false);
});

test('Phase 5 — UI reuses shared toolbar, customer selector, labels & receipt modal', () => {
  const panelA = fs.readFileSync('frontend/pages/lpg/LpgSubPanelsA.tsx', 'utf8');
  assert.ok(panelA.includes('idPrefix="lpg-deliveries"'));
  assert.ok(panelA.includes('idPrefix="lpg-reminders"'));
  assert.ok(panelA.includes('buildDeliveryReceiptInput'));
  assert.ok(panelA.includes('buildReminderReceiptInput'));

  const panelB = fs.readFileSync('frontend/pages/lpg/LpgSubPanelsB.tsx', 'utf8');
  assert.ok(panelB.includes('idPrefix="lpg-followups"'));
  assert.ok(panelB.includes('id="fu-cust-search"'));
  assert.ok(panelB.includes('<LpgCustomerSelector'));
  assert.ok(panelB.includes('buildFollowUpReceiptInput'));
  assert.ok(panelB.includes('<LpgReceiptModal'));
});
