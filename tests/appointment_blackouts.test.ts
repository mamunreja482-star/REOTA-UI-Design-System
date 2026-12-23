import assert from 'node:assert/strict';
import test from 'node:test';
import {
  doTimeRangesOverlap,
  filterSlotsWithBlackouts,
  formatBlackoutClosedMessage,
  validateAppointmentBlackoutInput,
  validateAppointmentSlotSelection,
  type AppointmentBlackout,
} from '../shared/appointmentHelpers.js';
import { ErpStore } from '../server/erpStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { SecurityStore } from '../server/securityStore.js';
import { generateSlotsForDate } from '../server/appointmentRoutes.js';

test('doTimeRangesOverlap enforces exact half-open IST interval overlap math', () => {
  // Overlapping / partial / contained
  assert.equal(doTimeRangesOverlap('09:30', '13:00', '09:30', '09:45'), true);
  assert.equal(doTimeRangesOverlap('09:30', '13:00', '12:45', '13:00'), true);
  assert.equal(doTimeRangesOverlap('09:30', '13:00', '10:00', '10:15'), true);
  assert.equal(doTimeRangesOverlap('09:30', '13:00', '09:00', '10:00'), true);
  assert.equal(doTimeRangesOverlap('09:30', '13:00', '12:30', '14:00'), true);

  // Back-to-back boundaries must NOT overlap
  assert.equal(doTimeRangesOverlap('09:30', '13:00', '09:15', '09:30'), false);
  assert.equal(doTimeRangesOverlap('09:30', '13:00', '13:00', '13:15'), false);
  assert.equal(doTimeRangesOverlap('09:30', '13:00', '14:00', '15:00'), false);
});

test('validateAppointmentBlackoutInput enforces date, time ordering, and overlap rules', () => {
  const today = '2026-12-23';
  const existing: AppointmentBlackout[] = [
    {
      id: 'blk_1',
      date: '2026-12-28',
      blockType: 'PARTIAL_DAY',
      startTime: '09:30',
      endTime: '13:00',
      reason: 'Bank visit',
      isActive: true,
      createdBy: 'MAMUN REJA',
      createdAt: '2026-12-23T06:00:00.000Z',
    },
    {
      id: 'blk_2',
      date: '2026-12-29',
      blockType: 'FULL_DAY',
      reason: 'Personal holiday',
      isActive: true,
      createdBy: 'MAMUN REJA',
      createdAt: '2026-12-23T06:00:00.000Z',
    },
  ];

  // Empty & past dates
  assert.equal(validateAppointmentBlackoutInput({ date: '', blockType: 'FULL_DAY' }, today, existing).ok, false);
  assert.equal(
    validateAppointmentBlackoutInput({ date: '2026-12-22', blockType: 'FULL_DAY' }, today, existing).ok,
    false
  );

  // Invalid time range
  assert.equal(
    validateAppointmentBlackoutInput(
      { date: '2026-12-30', blockType: 'PARTIAL_DAY', startTime: '13:00', endTime: '09:30' },
      today,
      existing
    ).ok,
    false
  );
  assert.equal(
    validateAppointmentBlackoutInput(
      { date: '2026-12-30', blockType: 'PARTIAL_DAY', startTime: '11:00', endTime: '11:00' },
      today,
      existing
    ).ok,
    false
  );

  // Overlap with existing partial block
  const overlapRes = validateAppointmentBlackoutInput(
    { date: '2026-12-28', blockType: 'PARTIAL_DAY', startTime: '12:00', endTime: '14:00' },
    today,
    existing
  );
  assert.equal(overlapRes.ok, false);
  if (!overlapRes.ok) assert.match(overlapRes.message, /overlapping/i);

  // Full day on date that already has partial block
  assert.equal(
    validateAppointmentBlackoutInput({ date: '2026-12-28', blockType: 'FULL_DAY' }, today, existing).ok,
    false
  );

  // Any block on date that already has full-day block
  assert.equal(
    validateAppointmentBlackoutInput(
      { date: '2026-12-29', blockType: 'PARTIAL_DAY', startTime: '10:00', endTime: '11:00' },
      today,
      existing
    ).ok,
    false
  );

  // Back-to-back window on same date is valid
  const adjRes = validateAppointmentBlackoutInput(
    { date: '2026-12-28', blockType: 'PARTIAL_DAY', startTime: '13:00', endTime: '15:00', reason: 'Meeting' },
    today,
    existing
  );
  assert.equal(adjRes.ok, true);
});

test('filterSlotsWithBlackouts and validateAppointmentSlotSelection enforce FULL_DAY and PARTIAL_DAY blocks', () => {
  const sampleSlots = [
    { slotStartTime: '09:15', slotEndTime: '09:30', status: 'AVAILABLE' as const, bookedCount: 0, maxCustomersPerSlot: 2 },
    { slotStartTime: '09:30', slotEndTime: '09:45', status: 'AVAILABLE' as const, bookedCount: 0, maxCustomersPerSlot: 2 },
    { slotStartTime: '12:45', slotEndTime: '13:00', status: 'AVAILABLE' as const, bookedCount: 0, maxCustomersPerSlot: 2 },
    { slotStartTime: '13:00', slotEndTime: '13:15', status: 'AVAILABLE' as const, bookedCount: 0, maxCustomersPerSlot: 2 },
  ];

  // FULL_DAY blackout
  const fullDay: AppointmentBlackout = {
    id: 'blk_full',
    date: '2026-12-29',
    blockType: 'FULL_DAY',
    reason: 'Operator Leave',
    isActive: true,
    createdBy: 'MAMUN REJA',
    createdAt: '2026-12-23T06:00:00.000Z',
  };
  const fullFiltered = filterSlotsWithBlackouts(sampleSlots, '2026-12-29', [fullDay]);
  assert.ok(fullFiltered.fullDayBlackout);
  assert.equal(fullFiltered.slots.length, 0);
  assert.equal(
    formatBlackoutClosedMessage(fullDay),
    'Online booking is closed on this date. Operator Leave'
  );

  // PARTIAL_DAY blackout
  const partial: AppointmentBlackout = {
    id: 'blk_part',
    date: '2026-12-28',
    blockType: 'PARTIAL_DAY',
    startTime: '09:30',
    endTime: '13:00',
    reason: 'Bank visit',
    isActive: true,
    createdBy: 'MAMUN REJA',
    createdAt: '2026-12-23T06:00:00.000Z',
  };
  const partialFiltered = filterSlotsWithBlackouts(sampleSlots, '2026-12-28', [partial]);
  assert.equal(partialFiltered.fullDayBlackout, null);
  assert.equal(partialFiltered.slots[0].status, 'AVAILABLE');
  assert.equal(Boolean(partialFiltered.slots[0].isBlocked), false);
  assert.equal(partialFiltered.slots[1].status, 'CLOSED');
  assert.equal(partialFiltered.slots[1].isBlocked, true);
  assert.equal(partialFiltered.slots[1].availabilityReason, 'BLOCKED');
  assert.equal(partialFiltered.slots[1].blockedReason, 'Bank visit');
  assert.equal(partialFiltered.slots[2].isBlocked, true);
  assert.equal(partialFiltered.slots[3].status, 'AVAILABLE');
  assert.equal(Boolean(partialFiltered.slots[3].isBlocked), false);

  // validateAppointmentSlotSelection rejects direct blocked slot and multi-unit span crossing block
  const dayInfo = {
    date: '2026-12-28',
    bookingEnabled: true,
    isPastDate: false,
    isWorkingDay: true,
    isClosed: false,
    isWithinWindow: true,
    dailyCapacity: 30,
    bookedCount: 0,
    remainingCapacity: 30,
    slotDurationMinutes: 15,
    maxCustomersPerSlot: 2,
    slots: partialFiltered.slots,
  };
  const blockedPick = validateAppointmentSlotSelection({
    dayInfo,
    slotStartTime: '09:30',
    requiredUnits: 1,
  });
  assert.equal(blockedPick.ok, false);
  if (!blockedPick.ok) assert.match(blockedPick.message, /Bank visit/);

  const spanCrossing = validateAppointmentSlotSelection({
    dayInfo,
    slotStartTime: '09:15',
    requiredUnits: 2,
  });
  assert.equal(spanCrossing.ok, false);
  if (!spanCrossing.ok) assert.match(spanCrossing.message, /blocked/i);

  const openPick = validateAppointmentSlotSelection({
    dayInfo,
    slotStartTime: '13:00',
    requiredUnits: 1,
  });
  assert.equal(openPick.ok, true);
});

test('generateSlotsForDate honors FULL_DAY and PARTIAL_DAY blackouts and skips FULL_DAY in next-available lookup', () => {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erp = new ErpStore(securityStore, phase03Store);
  erp.appointmentSettings = {
    ...erp.appointmentSettings,
    workingDays: [1, 2, 3, 4, 5, 6],
    startTime: '09:00',
    endTime: '15:00',
    lunchBreakEnabled: false,
    slotDurationMinutes: 15,
    dailyCapacity: 30,
    maxCustomersPerSlot: 2,
  };
  erp.appointmentBlackouts = [
    {
      id: 'blk_full_28',
      date: '2026-12-28',
      blockType: 'FULL_DAY',
      reason: 'Personal work',
      isActive: true,
      createdBy: 'MAMUN REJA',
      createdAt: '2026-12-23T06:00:00.000Z',
    },
    {
      id: 'blk_part_29',
      date: '2026-12-29',
      blockType: 'PARTIAL_DAY',
      startTime: '09:30',
      endTime: '13:00',
      reason: 'Bank visit',
      isActive: true,
      createdBy: 'MAMUN REJA',
      createdAt: '2026-12-23T06:00:00.000Z',
    },
  ];

  const now = new Date('2026-12-23T04:00:00.000Z');
  const closedDay = generateSlotsForDate(erp, '2026-12-28', now, undefined, true);
  assert.equal(closedDay.isClosed, true);
  assert.equal(closedDay.isBlackoutClosed, true);
  assert.equal(closedDay.slots.length, 0);
  assert.equal(closedDay.availableSlotsCount, 0);
  assert.equal(closedDay.closedReason, 'Online booking is closed on this date. Personal work');
  assert.equal(closedDay.nextAvailableWorkingDate, '2026-12-29');

  const partialDay = generateSlotsForDate(erp, '2026-12-29', now, undefined, true);
  assert.equal(partialDay.isClosed, false);
  const slot0915 = partialDay.slots.find((s) => s.slotStartTime === '09:15');
  const slot0930 = partialDay.slots.find((s) => s.slotStartTime === '09:30');
  const slot1245 = partialDay.slots.find((s) => s.slotStartTime === '12:45');
  const slot1300 = partialDay.slots.find((s) => s.slotStartTime === '13:00');
  assert.equal(slot0915?.status, 'AVAILABLE');
  assert.equal(slot0930?.isBlocked, true);
  assert.equal(slot0930?.status, 'CLOSED');
  assert.equal(slot1245?.isBlocked, true);
  assert.equal(slot1300?.status, 'AVAILABLE');
});
