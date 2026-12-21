import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifySyncQueueError,
  enqueueApplicationSubmission,
  isOfflineOrTransientSyncError,
  loadApplicationSyncQueue,
  replayApplicationSyncQueue,
} from '../frontend/services/wbsedclSyncQueue.js';
import {
  formatCapacityConflictMessage,
  resolveDailyCapSlotPlan,
  validateAppointmentSlotSelection,
} from '../shared/appointmentHelpers.js';
import {
  canonicalizeCategoryName,
  matchesServiceIdentifier,
  mergeDuplicateServiceCategories,
} from '../shared/serviceDedupe.js';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

test('offline queue treats 404/not-found as non-transient and classifies 409 as conflict without data loss', async () => {
  assert.equal(isOfflineOrTransientSyncError(Object.assign(new Error('Service not found'), { status: 404 })), false);
  assert.equal(isOfflineOrTransientSyncError(new Error('Record not found')), false);
  assert.equal(isOfflineOrTransientSyncError(Object.assign(new Error('Service Unavailable'), { status: 503 })), true);
  assert.equal(isOfflineOrTransientSyncError(new Error('Failed to fetch')), true);

  assert.equal(
    classifySyncQueueError(Object.assign(new Error('Duplicate application already exists'), { status: 409 })).status,
    'conflict'
  );
  assert.equal(
    classifySyncQueueError(Object.assign(new Error('Validation error'), { status: 422 })).status,
    'failed'
  );

  const storage = createMemoryStorage();
  const payload = { customerId: 'CUS-1', billMonth: '2026-12', amount: 420 };
  const q1 = enqueueApplicationSubmission(
    {
      idempotencyKey: 'idem-1',
      customerId: 'CUS-1',
      customerName: 'Amina Begum',
      serviceId: 'SRV-WBSEDCL',
      submitMode: 'Submitted',
      payload,
    },
    storage
  );
  // Different idempotencyKey with identical content must deduplicate cleanly
  const q2 = enqueueApplicationSubmission(
    {
      idempotencyKey: 'idem-2',
      customerId: 'CUS-1',
      customerName: 'Amina Begum',
      serviceId: 'SRV-WBSEDCL',
      submitMode: 'Submitted',
      payload: { amount: 420, billMonth: '2026-12', customerId: 'CUS-1' },
    },
    storage
  );
  assert.equal(q1.queueId, q2.queueId);
  assert.equal(loadApplicationSyncQueue(storage).length, 1);

  // First replay hits a 409 conflict: item must be kept as 'conflict'
  const conflictReplay = await replayApplicationSyncQueue(async () => {
    throw Object.assign(new Error('Duplicate application conflict'), { status: 409 });
  }, storage);
  assert.equal(conflictReplay.synced.length, 0);
  assert.equal(conflictReplay.conflicts.length, 1);
  assert.equal(conflictReplay.remaining.length, 1);
  assert.equal(conflictReplay.remaining[0].status, 'conflict');

  // Automatic batch replay skips paused conflicts rather than dropping or hammering them
  let calls = 0;
  const pausedReplay = await replayApplicationSyncQueue(async () => {
    calls += 1;
    throw new Error('Should not run');
  }, storage);
  assert.equal(calls, 0);
  assert.equal(pausedReplay.remaining.length, 1);

  // Targeted retry resolves the conflict item cleanly
  const targeted = await replayApplicationSyncQueue(
    async () => ({ applicationNo: 'APP-2026-001' } as never),
    storage,
    { targetQueueId: q1.queueId }
  );
  assert.equal(targeted.synced.length, 1);
  assert.equal(targeted.remaining.length, 0);
});

test('multi-service consecutive slots lock 3 x 15min units, decouple daily cap from slot grid, and enforce portal separation', () => {
  const plan = resolveDailyCapSlotPlan({
    startTime: '09:30',
    endTime: '16:00',
    slotDurationMinutes: 15,
    lunchBreakEnabled: true,
    lunchStartTime: '13:00',
    lunchEndTime: '14:00',
    maxCustomersPerSlot: 1,
    dailyCapacity: 80,
    slotCapMode: 'FIXED_HOURS',
  });
  // Fixed 15-min grid stays intact (09:30-13:00 = 14 slots, 14:00-16:00 = 8 slots => 22 slots)
  assert.equal(plan.baseSlotCount, 22);
  assert.equal(plan.totalSlotCount, 22);
  assert.equal(plan.slotUnitCapacity, 22);
  assert.equal(plan.shortfallUnits, 58);

  const slots = plan.rawSlots.map((raw) => ({
    slotStartTime: raw.slotStartTime,
    slotEndTime: raw.slotEndTime,
    status: raw.slotStartTime === '09:30' ? ('PAST' as const) : ('AVAILABLE' as const),
    bookedCount: 0,
    maxCustomersPerSlot: 1,
    remainingSlotCapacity: 1,
  }));

  // 3 services = 45 min = 3 consecutive 15-minute slots starting 10:00 -> 10:00, 10:15, 10:30 (end 10:45)
  const multiOk = validateAppointmentSlotSelection({
    dayInfo: {
      date: '2026-12-22',
      bookingEnabled: true,
      isPastDate: false,
      isWorkingDay: true,
      isClosed: false,
      isWithinWindow: true,
      dailyCapacity: 80,
      bookedCount: 0,
      remainingCapacity: 80,
      slotDurationMinutes: 15,
      maxCustomersPerSlot: 1,
      slots,
    },
    slotStartTime: '10:00',
    requiredUnits: 3,
    requiredDurationMinutes: 45,
    baseSlotMinutes: 15,
    allowPastSlotOverride: false,
  });
  assert.equal(multiOk.ok, true);
  if (multiOk.ok) {
    assert.equal(multiOk.bookingEndTime, '10:45');
    assert.deepEqual(
      multiOk.slotAllocations.map((a) => a.slotStartTime),
      ['10:00', '10:15', '10:30']
    );
  }

  // Day cap reached while selected slot is 0/1 must return DAY_FULL, never "(0/1) is full"
  const dayFull = validateAppointmentSlotSelection({
    dayInfo: {
      date: '2026-12-22',
      bookingEnabled: true,
      isPastDate: false,
      isWorkingDay: true,
      isClosed: false,
      isWithinWindow: true,
      dailyCapacity: 2,
      bookedCount: 2,
      remainingCapacity: 0,
      slotDurationMinutes: 15,
      maxCustomersPerSlot: 1,
      slots,
    },
    slotStartTime: '10:00',
    requiredUnits: 1,
    requiredDurationMinutes: 15,
    baseSlotMinutes: 15,
    allowPastSlotOverride: false,
  });
  assert.equal(dayFull.ok, false);
  if (!dayFull.ok) {
    assert.equal(dayFull.code, 'DAY_FULL');
    assert.equal(dayFull.message.includes('(0/1)'), false);
  }

  // Public portal blocks past slot; Admin/Staff portal allows with explicit override flag
  const publicPast = validateAppointmentSlotSelection({
    dayInfo: {
      date: '2026-12-22',
      bookingEnabled: true,
      isPastDate: false,
      isWorkingDay: true,
      isClosed: false,
      isWithinWindow: true,
      dailyCapacity: 80,
      bookedCount: 0,
      remainingCapacity: 80,
      slotDurationMinutes: 15,
      maxCustomersPerSlot: 1,
      slots,
    },
    slotStartTime: '09:30',
    requiredUnits: 1,
    requiredDurationMinutes: 15,
    baseSlotMinutes: 15,
    allowPastSlotOverride: false,
  });
  assert.equal(publicPast.ok, false);
  if (!publicPast.ok) assert.equal(publicPast.code, 'SLOT_PAST');

  const adminPast = validateAppointmentSlotSelection({
    dayInfo: {
      date: '2026-12-22',
      bookingEnabled: true,
      isPastDate: false,
      isWorkingDay: true,
      isClosed: false,
      isWithinWindow: true,
      dailyCapacity: 80,
      bookedCount: 0,
      remainingCapacity: 80,
      slotDurationMinutes: 15,
      maxCustomersPerSlot: 1,
      slots,
    },
    slotStartTime: '09:30',
    requiredUnits: 1,
    requiredDurationMinutes: 15,
    baseSlotMinutes: 15,
    allowPastSlotOverride: true,
  });
  assert.equal(adminPast.ok, true);
  if (adminPast.ok) assert.equal(adminPast.usedPastSlotOverride, true);

  assert.equal(
    formatCapacityConflictMessage({ scopeLabel: 'Selected slot', used: 0, max: 2, required: 3 }).includes('is full'),
    false
  );
});

test('service identifier matching and duplicate category merge preserve MCS IDs', () => {
  const affidavit = {
    id: 659,
    serviceId: 'SRV-659',
    serviceCode: 'MC2627SRV-659',
    name: 'Berhampore First Court Magistrate Affidavit',
    categoryId: 14,
  };
  assert.equal(matchesServiceIdentifier(affidavit, 'MC2627SRV-659'), true);
  assert.equal(matchesServiceIdentifier(affidavit, 'mc2627srv-659'), true);
  assert.equal(matchesServiceIdentifier(affidavit, 'MC2627SRV 659'), true);
  assert.equal(matchesServiceIdentifier(affidavit, 'berhampore-first-court-magistrate-affidavit'), true);
  assert.equal(matchesServiceIdentifier(affidavit, '659'), true);
  assert.equal(matchesServiceIdentifier(affidavit, 'NONEXISTENT-999'), false);

  assert.equal(
    canonicalizeCategoryName('Police, Legal & Safety'),
    canonicalizeCategoryName('Police, Legal & Safety Services')
  );

  const cats = [
    { id: 14, code: 'CAT-14', name: 'Police, Legal & Safety Services', displayOrder: 14, status: 'active' },
    { id: 99, code: 'CAT-99', name: 'Police, Legal & Safety', displayOrder: 99, status: 'active' },
  ];
  const svcs = [
    ...Array.from({ length: 18 }, (_, i) => ({ categoryId: 14, serviceId: `MCS-${i + 1}` })),
    { categoryId: 99, serviceId: 'MCS-19' },
    { categoryId: 99, serviceId: 'MCS-20' },
  ];
  const merged = mergeDuplicateServiceCategories(cats, svcs);
  assert.equal(merged.categories.length, 1);
  assert.equal(merged.categories[0].id, 14);
  assert.equal(merged.redirectMap.get(99)?.id, 14);
  assert.equal(merged.mergedGroups[0].reassignedServiceCount, 2);
  // Original service MCS IDs are never altered
  assert.equal(svcs[18].serviceId, 'MCS-19');
  assert.equal(svcs[19].serviceId, 'MCS-20');
});

test('slip print surfaces use dedicated #print-acknowledgement portal via createPortal instead of raw window.print()', () => {
  const files = [
    'frontend/components/AppointmentSlipViewer.tsx',
    'frontend/pages/PublicAppointmentBookingPage.tsx',
    'frontend/pages/erp/AppointmentsWorkspacePage.tsx',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.match(src, /createPortal\(/, `${rel} must mount #print-acknowledgement via createPortal`);
    assert.match(src, /id="print-acknowledgement"/, `${rel} must render #print-acknowledgement`);
    assert.match(src, /triggerIsolatedA4Print\(/, `${rel} must invoke triggerIsolatedA4Print`);
    assert.doesNotMatch(src, /window\.print\(\)/, `${rel} must not call raw window.print()`);
  }
});
