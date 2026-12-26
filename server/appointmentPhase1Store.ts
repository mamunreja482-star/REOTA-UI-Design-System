import crypto from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import {
  APPOINTMENT_IDEMPOTENCY_TTL_MS,
  DAILY_LIMIT_REACHED_MESSAGE,
  DAILY_SERVICE_COUNTS_COLLECTION,
  SlotAllocation,
  buildDailyServiceCountDocId,
  buildDayCounterDocId,
  buildSlotCounterDocId,
  formatCapacityConflictMessage,
  formatTime12h,
  getAppointmentCapacityUnits,
  normalizeServiceDailyLimitConfig,
} from '../shared/appointmentHelpers.js';
import {
  AppointmentAuditEntry,
  AppointmentAuditLogRecord,
  AppointmentRecord,
  AppointmentSecurityFlagRecord,
  AppointmentSecurityFlagType,
} from './erpTypes.js';
import { sha256 } from './crypto.js';
import { sanitizeKey, stripUndefinedDeep } from './firebaseAdminDb.js';

export const APPOINTMENT_SLOT_COUNTERS_COL = 'appointment_slot_counters';
export const DAILY_SERVICE_COUNTS_COL = DAILY_SERVICE_COUNTS_COLLECTION;

export interface ServiceDailyLimitCheckInput {
  serviceId: string;
  isDailyLimitEnabled?: boolean;
  dailyBookingLimit?: number | null;
}
export const APPOINTMENT_IDEMPOTENCY_KEYS_COL = 'appointment_idempotency_keys';
export const APPOINTMENT_AUDIT_LOGS_COL = 'appointment_audit_logs';
export const APPOINTMENT_SECURITY_FLAGS_COL = 'appointment_security_flags';
export const APPOINTMENT_SLOT_SESSIONS_COL = 'appointment_slot_sessions';

export interface SlotCounterDoc {
  key: string;
  date: string;
  slotStartTime: string | null;
  bookedUnits: number;
  maxCapacity: number;
  updatedAt: string;
}

export interface AppointmentIdempotencyDoc {
  key: string;
  scope: 'public_book' | 'admin_book' | 'portal_book';
  requestHash: string;
  responseCode: number;
  responseBody: Record<string, unknown>;
  appointmentId?: string;
  createdAt: string;
  expiresAt: string;
  expiresAtMs: number;
}

export interface AppointmentSlotSessionDoc {
  tokenHash: string;
  mobile: string;
  bookingSessionId: string;
  challengeId: string;
  createdAt: string;
  expiresAtMs: number;
}

export class SlotCapacityConflictError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  constructor(message: string, statusCode = 409, code = 'SLOT_CAPACITY_CONFLICT') {
    super(message);
    this.name = 'SlotCapacityConflictError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function maskAppointmentMobile(mobile: string): string {
  const clean = String(mobile || '').replace(/\D/g, '');
  if (clean.length < 4) return '******';
  return `${clean.slice(0, 2)}XXXXXX${clean.slice(-2)}`;
}

export function canonicalizeBookingBodyHash(raw: Record<string, unknown> | undefined): string {
  const sortValue = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(sortValue);
    if (val && typeof val === 'object') {
      const entries = Object.entries(val as Record<string, unknown>)
        .filter(([k, v]) => v !== undefined && k !== 'idempotencyKey')
        .sort(([a], [b]) => a.localeCompare(b));
      return Object.fromEntries(entries.map(([k, v]) => [k, sortValue(v)]));
    }
    return val;
  };
  return sha256(JSON.stringify(sortValue(raw || {})));
}

export function isValidIdempotencyKey(key: string): boolean {
  const clean = key.trim();
  return clean.length >= 8 && clean.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(clean);
}

export function sanitizePublicAppointment(record: AppointmentRecord) {
  return {
    appointmentId: record.appointmentId,
    tokenNumber: record.tokenNumber,
    status: record.status,
    completedAt: record.completedAt || null,
    confirmationMode: record.confirmationMode,
    bookingSource: record.bookingSource,
    appointmentDate: record.appointmentDate,
    slotStartTime: record.slotStartTime,
    slotEndTime: record.slotEndTime,
    slotDurationMinutes: record.slotDurationMinutes,
    serviceCode: record.serviceCode,
    serviceName: record.serviceName,
    categoryName: record.categoryName,
    estimatedCharge: record.estimatedCharge,
    customerName: record.customerName,
    mobileMasked: maskAppointmentMobile(record.mobile),
    otpVerified: Boolean(record.otpVerified),
    assignedCounterCode: record.assignedCounterCode || null,
    assignedStaffName: record.assignedStaffName || null,
    trackingTokenExpiresAt: record.trackingTokenExpiresAt || null,
    ...(Array.isArray(record.requiredDocuments)
      ? { requiredDocuments: record.requiredDocuments }
      : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function buildAuditSnapshot(record: AppointmentRecord): Record<string, unknown> {
  return {
    appointmentId: record.appointmentId,
    status: record.status,
    completedAt: record.completedAt || null,
    completedBy: record.completedBy || null,
    appointmentDate: record.appointmentDate,
    slotStartTime: record.slotStartTime,
    slotEndTime: record.slotEndTime,
    tokenNumber: record.tokenNumber,
    serviceId: record.serviceId,
    serviceCode: record.serviceCode,
    mobileMasked: maskAppointmentMobile(record.mobile),
    assignedStaffId: record.assignedStaffId || null,
    assignedCounterCode: record.assignedCounterCode || null,
    capacityUnits: getAppointmentCapacityUnits(record),
    reservedSlots: Array.isArray(record.reservedSlots) ? record.reservedSlots : [],
    cancelReason: record.cancelReason || null,
  };
}

export class AppointmentPhase1Store {
  private readonly slotCounters = new Map<string, SlotCounterDoc>();
  private readonly idempotencyKeys = new Map<string, AppointmentIdempotencyDoc>();
  private readonly auditLogs = new Map<string, AppointmentAuditLogRecord[]>();
  private readonly securityFlags: AppointmentSecurityFlagRecord[] = [];
  private readonly slotSessions = new Map<string, AppointmentSlotSessionDoc>();

  private normalizeAllocations(
    fallbackSlotStartTime: string,
    fallbackUnits: number,
    explicit?: SlotAllocation[]
  ): SlotAllocation[] {
    const source =
      Array.isArray(explicit) && explicit.length > 0
        ? explicit
        : fallbackSlotStartTime
          ? [{ slotStartTime: fallbackSlotStartTime, units: fallbackUnits }]
          : [];
    const merged = new Map<string, number>();
    for (const entry of source) {
      const slot = String(entry?.slotStartTime || '').trim();
      const units = Math.max(0, Math.trunc(Number(entry?.units) || 0));
      if (!slot || units <= 0) continue;
      merged.set(slot, (merged.get(slot) || 0) + units);
    }
    return Array.from(merged.entries()).map(([slotStartTime, units]) => ({
      slotStartTime,
      units,
    }));
  }

  public async reserveSlotInTransaction(params: {
    tx: Transaction;
    db: Firestore;
    date: string;
    slotStartTime: string;
    deltaUnits: number;
    slotMaxCapacity: number;
    dayMaxCapacity: number;
    capacityOverride?: boolean;
    baselineSlotUnits: number;
    baselineDayUnits: number;
    slotAllocations?: SlotAllocation[];
    baselineSlotUnitsMap?: Record<string, number>;
  }): Promise<void> {
    const allocations = this.normalizeAllocations(
      params.slotStartTime,
      params.deltaUnits,
      params.slotAllocations
    );
    const totalDeltaUnits =
      allocations.length > 0
        ? allocations.reduce((sum, a) => sum + a.units, 0)
        : Math.max(0, Math.trunc(Number(params.deltaUnits) || 0));
    const dayId = buildDayCounterDocId(params.date);
    const dayRef = params.db.collection(APPOINTMENT_SLOT_COUNTERS_COL).doc(dayId);
    const slotEntries = allocations.map((alloc) => {
      const slotId = buildSlotCounterDocId(params.date, alloc.slotStartTime);
      return {
        alloc,
        slotId,
        ref: params.db.collection(APPOINTMENT_SLOT_COUNTERS_COL).doc(slotId),
      };
    });

    const [daySnap, ...slotSnaps] = await Promise.all([
      params.tx.get(dayRef),
      ...slotEntries.map((entry) => params.tx.get(entry.ref)),
    ]);
    const liveDayUnits = daySnap.exists
      ? Math.max(0, Number((daySnap.data() as SlotCounterDoc)?.bookedUnits || 0))
      : params.baselineDayUnits;

    const liveSlotCounts = slotEntries.map((entry, idx) => {
      const snap = slotSnaps[idx];
      const fallback =
        params.baselineSlotUnitsMap?.[entry.alloc.slotStartTime] !== undefined
          ? Math.max(0, Number(params.baselineSlotUnitsMap[entry.alloc.slotStartTime] || 0))
          : params.baselineSlotUnits;
      return snap.exists
        ? Math.max(0, Number((snap.data() as SlotCounterDoc)?.bookedUnits || 0))
        : fallback;
    });

    if (!params.capacityOverride) {
      for (let i = 0; i < slotEntries.length; i += 1) {
        const { alloc } = slotEntries[i];
        const liveSlotUnits = liveSlotCounts[i];
        if (liveSlotUnits + alloc.units > params.slotMaxCapacity) {
          const slotLabel = formatTime12h(alloc.slotStartTime);
          throw new SlotCapacityConflictError(
            formatCapacityConflictMessage({
              scopeLabel:
                i === 0
                  ? `Selected slot (${slotLabel} IST)`
                  : `Required consecutive slot (${slotLabel} IST)`,
              used: liveSlotUnits,
              max: params.slotMaxCapacity,
              required: alloc.units,
            }),
            409,
            'SLOT_FULL'
          );
        }
      }
      if (liveDayUnits + totalDeltaUnits > params.dayMaxCapacity) {
        throw new SlotCapacityConflictError(
          formatCapacityConflictMessage({
            scopeLabel: `Daily capacity (${params.date})`,
            used: liveDayUnits,
            max: params.dayMaxCapacity,
            required: totalDeltaUnits,
          }),
          409,
          'DAY_FULL'
        );
      }
    }

    const nowIso = new Date().toISOString();
    for (let i = 0; i < slotEntries.length; i += 1) {
      const entry = slotEntries[i];
      params.tx.set(entry.ref, {
        key: entry.slotId,
        date: params.date,
        slotStartTime: entry.alloc.slotStartTime,
        bookedUnits: liveSlotCounts[i] + entry.alloc.units,
        maxCapacity: params.slotMaxCapacity,
        updatedAt: nowIso,
      });
    }
    params.tx.set(dayRef, {
      key: dayId,
      date: params.date,
      slotStartTime: null,
      bookedUnits: liveDayUnits + totalDeltaUnits,
      maxCapacity: params.dayMaxCapacity,
      updatedAt: nowIso,
    });
  }

  public async moveSlotInTransaction(params: {
    tx: Transaction;
    db: Firestore;
    oldDate: string;
    oldSlotStartTime: string;
    oldUnits: number;
    newDate: string;
    newSlotStartTime: string;
    newUnits: number;
    newSlotMaxCapacity: number;
    newDayMaxCapacity: number;
    capacityOverride?: boolean;
    baselineNewSlotUnits: number;
    baselineNewDayUnits: number;
    baselineOldSlotUnits: number;
    baselineOldDayUnits: number;
    oldSlotAllocations?: SlotAllocation[];
    newSlotAllocations?: SlotAllocation[];
    baselineOldSlotUnitsMap?: Record<string, number>;
    baselineNewSlotUnitsMap?: Record<string, number>;
  }): Promise<void> {
    const oldAllocations = this.normalizeAllocations(
      params.oldSlotStartTime,
      params.oldUnits,
      params.oldSlotAllocations
    );
    const newAllocations = this.normalizeAllocations(
      params.newSlotStartTime,
      params.newUnits,
      params.newSlotAllocations
    );
    const totalOldUnits = oldAllocations.reduce((sum, a) => sum + a.units, 0);
    const totalNewUnits = newAllocations.reduce((sum, a) => sum + a.units, 0);

    const oldDayId = buildDayCounterDocId(params.oldDate);
    const newDayId = buildDayCounterDocId(params.newDate);
    const sameDay = oldDayId === newDayId;

    const slotDeltaMap = new Map<
      string,
      {
        date: string;
        slotStartTime: string;
        removeUnits: number;
        addUnits: number;
        fallback: number;
      }
    >();
    for (const alloc of oldAllocations) {
      const slotId = buildSlotCounterDocId(params.oldDate, alloc.slotStartTime);
      const fallback =
        params.baselineOldSlotUnitsMap?.[alloc.slotStartTime] !== undefined
          ? Math.max(0, Number(params.baselineOldSlotUnitsMap[alloc.slotStartTime] || 0))
          : params.baselineOldSlotUnits;
      const existing = slotDeltaMap.get(slotId);
      if (existing) {
        existing.removeUnits += alloc.units;
      } else {
        slotDeltaMap.set(slotId, {
          date: params.oldDate,
          slotStartTime: alloc.slotStartTime,
          removeUnits: alloc.units,
          addUnits: 0,
          fallback,
        });
      }
    }
    for (const alloc of newAllocations) {
      const slotId = buildSlotCounterDocId(params.newDate, alloc.slotStartTime);
      const fallback =
        params.baselineNewSlotUnitsMap?.[alloc.slotStartTime] !== undefined
          ? Math.max(0, Number(params.baselineNewSlotUnitsMap[alloc.slotStartTime] || 0))
          : params.baselineNewSlotUnits;
      const existing = slotDeltaMap.get(slotId);
      if (existing) {
        existing.addUnits += alloc.units;
      } else {
        slotDeltaMap.set(slotId, {
          date: params.newDate,
          slotStartTime: alloc.slotStartTime,
          removeUnits: 0,
          addUnits: alloc.units,
          fallback,
        });
      }
    }

    const refs = new Map<string, FirebaseFirestore.DocumentReference>();
    for (const id of [oldDayId, newDayId, ...slotDeltaMap.keys()]) {
      if (!refs.has(id)) {
        refs.set(id, params.db.collection(APPOINTMENT_SLOT_COUNTERS_COL).doc(id));
      }
    }

    const entries = Array.from(refs.entries());
    const snaps = await Promise.all(entries.map(([, ref]) => params.tx.get(ref)));
    const snapMap = new Map<string, FirebaseFirestore.DocumentSnapshot>();
    entries.forEach(([id], i) => snapMap.set(id, snaps[i]));

    const readCount = (id: string, fallback: number): number => {
      const snap = snapMap.get(id);
      return snap && snap.exists
        ? Math.max(0, Number((snap.data() as SlotCounterDoc)?.bookedUnits || 0))
        : fallback;
    };

    const curNewDay = readCount(newDayId, params.baselineNewDayUnits);
    const curOldDay = readCount(oldDayId, params.baselineOldDayUnits);
    const projectedNewDay = sameDay
      ? Math.max(0, curNewDay - totalOldUnits) + totalNewUnits
      : curNewDay + totalNewUnits;

    const slotCurrentMap = new Map<string, number>();
    const slotProjectedMap = new Map<string, number>();
    for (const [slotId, meta] of slotDeltaMap.entries()) {
      const cur = readCount(slotId, meta.fallback);
      const projected =
        meta.removeUnits > 0
          ? Math.max(0, cur - meta.removeUnits) + meta.addUnits
          : cur + meta.addUnits;
      slotCurrentMap.set(slotId, cur);
      slotProjectedMap.set(slotId, projected);
    }

    if (!params.capacityOverride) {
      for (const [slotId, meta] of slotDeltaMap.entries()) {
        if (meta.addUnits <= 0) continue;
        const cur = slotCurrentMap.get(slotId) ?? 0;
        const projected = slotProjectedMap.get(slotId) ?? 0;
        const effectiveUsed = Math.max(0, cur - meta.removeUnits);
        if (projected > params.newSlotMaxCapacity) {
          const slotLabel = formatTime12h(meta.slotStartTime);
          throw new SlotCapacityConflictError(
            formatCapacityConflictMessage({
              scopeLabel: `Target slot (${slotLabel} IST)`,
              used: effectiveUsed,
              max: params.newSlotMaxCapacity,
              required: meta.addUnits,
            }),
            409,
            'SLOT_FULL'
          );
        }
      }
      if (projectedNewDay > params.newDayMaxCapacity) {
        const effectiveDayUsed = sameDay ? Math.max(0, curNewDay - totalOldUnits) : curNewDay;
        throw new SlotCapacityConflictError(
          formatCapacityConflictMessage({
            scopeLabel: `Target date daily capacity (${params.newDate})`,
            used: effectiveDayUsed,
            max: params.newDayMaxCapacity,
            required: totalNewUnits,
          }),
          409,
          'DAY_FULL'
        );
      }
    }

    const nowIso = new Date().toISOString();
    for (const [slotId, meta] of slotDeltaMap.entries()) {
      params.tx.set(refs.get(slotId)!, {
        key: slotId,
        date: meta.date,
        slotStartTime: meta.slotStartTime,
        bookedUnits: slotProjectedMap.get(slotId) ?? 0,
        maxCapacity: params.newSlotMaxCapacity,
        updatedAt: nowIso,
      });
    }
    if (!sameDay) {
      params.tx.set(refs.get(oldDayId)!, {
        key: oldDayId,
        date: params.oldDate,
        slotStartTime: null,
        bookedUnits: Math.max(0, curOldDay - totalOldUnits),
        maxCapacity: params.newDayMaxCapacity,
        updatedAt: nowIso,
      });
    }
    params.tx.set(refs.get(newDayId)!, {
      key: newDayId,
      date: params.newDate,
      slotStartTime: null,
      bookedUnits: projectedNewDay,
      maxCapacity: params.newDayMaxCapacity,
      updatedAt: nowIso,
    });
  }

  public async releaseSlotInTransaction(params: {
    tx: Transaction;
    db: Firestore;
    date: string;
    slotStartTime: string;
    deltaUnits: number;
    slotMaxCapacity: number;
    dayMaxCapacity: number;
    baselineSlotUnits: number;
    baselineDayUnits: number;
    slotAllocations?: SlotAllocation[];
    baselineSlotUnitsMap?: Record<string, number>;
  }): Promise<void> {
    const allocations = this.normalizeAllocations(
      params.slotStartTime,
      params.deltaUnits,
      params.slotAllocations
    );
    const totalDeltaUnits =
      allocations.length > 0
        ? allocations.reduce((sum, a) => sum + a.units, 0)
        : Math.max(0, Math.trunc(Number(params.deltaUnits) || 0));
    const dayId = buildDayCounterDocId(params.date);
    const dayRef = params.db.collection(APPOINTMENT_SLOT_COUNTERS_COL).doc(dayId);
    const slotEntries = allocations.map((alloc) => {
      const slotId = buildSlotCounterDocId(params.date, alloc.slotStartTime);
      return {
        alloc,
        slotId,
        ref: params.db.collection(APPOINTMENT_SLOT_COUNTERS_COL).doc(slotId),
      };
    });

    const [daySnap, ...slotSnaps] = await Promise.all([
      params.tx.get(dayRef),
      ...slotEntries.map((entry) => params.tx.get(entry.ref)),
    ]);
    const curDay = daySnap.exists
      ? Math.max(0, Number((daySnap.data() as SlotCounterDoc)?.bookedUnits || 0))
      : params.baselineDayUnits;
    const nowIso = new Date().toISOString();

    for (let i = 0; i < slotEntries.length; i += 1) {
      const entry = slotEntries[i];
      const snap = slotSnaps[i];
      const fallback =
        params.baselineSlotUnitsMap?.[entry.alloc.slotStartTime] !== undefined
          ? Math.max(0, Number(params.baselineSlotUnitsMap[entry.alloc.slotStartTime] || 0))
          : params.baselineSlotUnits;
      const curSlot = snap.exists
        ? Math.max(0, Number((snap.data() as SlotCounterDoc)?.bookedUnits || 0))
        : fallback;
      params.tx.set(entry.ref, {
        key: entry.slotId,
        date: params.date,
        slotStartTime: entry.alloc.slotStartTime,
        bookedUnits: Math.max(0, curSlot - entry.alloc.units),
        maxCapacity: params.slotMaxCapacity,
        updatedAt: nowIso,
      });
    }
    params.tx.set(dayRef, {
      key: dayId,
      date: params.date,
      slotStartTime: null,
      bookedUnits: Math.max(0, curDay - totalDeltaUnits),
      maxCapacity: params.dayMaxCapacity,
      updatedAt: nowIso,
    });
  }

  public syncLocalCounter(date: string, slotStartTime: string, slotUnits: number, slotMax: number, dayUnits: number, dayMax: number) {
    const nowIso = new Date().toISOString();
    const slotId = buildSlotCounterDocId(date, slotStartTime);
    const dayId = buildDayCounterDocId(date);
    this.slotCounters.set(slotId, {
      key: slotId,
      date,
      slotStartTime,
      bookedUnits: Math.max(0, slotUnits),
      maxCapacity: slotMax,
      updatedAt: nowIso,
    });
    this.slotCounters.set(dayId, {
      key: dayId,
      date,
      slotStartTime: null,
      bookedUnits: Math.max(0, dayUnits),
      maxCapacity: dayMax,
      updatedAt: nowIso,
    });
  }

  public syncLocalSlotCounters(
    date: string,
    slotCounts: Array<{ slotStartTime: string; bookedUnits: number }>,
    slotMax: number,
    dayUnits: number,
    dayMax: number
  ) {
    const nowIso = new Date().toISOString();
    for (const item of slotCounts) {
      const slotId = buildSlotCounterDocId(date, item.slotStartTime);
      this.slotCounters.set(slotId, {
        key: slotId,
        date,
        slotStartTime: item.slotStartTime,
        bookedUnits: Math.max(0, item.bookedUnits),
        maxCapacity: slotMax,
        updatedAt: nowIso,
      });
    }
    const dayId = buildDayCounterDocId(date);
    this.slotCounters.set(dayId, {
      key: dayId,
      date,
      slotStartTime: null,
      bookedUnits: Math.max(0, dayUnits),
      maxCapacity: dayMax,
      updatedAt: nowIso,
    });
  }

  public getLocalCounter(date: string, slotStartTime?: string): SlotCounterDoc | undefined {
    return this.slotCounters.get(
      slotStartTime ? buildSlotCounterDocId(date, slotStartTime) : buildDayCounterDocId(date)
    );
  }

  public async lookupIdempotency(
    db: Firestore | null,
    scope: AppointmentIdempotencyDoc['scope'],
    rawKey: string,
    requestHash: string
  ): Promise<
    | { status: 'MISS' }
    | { status: 'REPLAY'; doc: AppointmentIdempotencyDoc }
    | { status: 'MISMATCH' }
  > {
    const docId = `${scope}__${sha256(rawKey.trim()).slice(0, 32)}`;
    const now = Date.now();
    let existing: AppointmentIdempotencyDoc | undefined;

    if (db) {
      const snap = await db.collection(APPOINTMENT_IDEMPOTENCY_KEYS_COL).doc(docId).get();
      if (snap.exists) existing = snap.data() as AppointmentIdempotencyDoc;
    } else {
      existing = this.idempotencyKeys.get(docId);
    }

    if (!existing) return { status: 'MISS' };
    if (now > existing.expiresAtMs) {
      this.idempotencyKeys.delete(docId);
      if (db) {
        await db.collection(APPOINTMENT_IDEMPOTENCY_KEYS_COL).doc(docId).delete().catch(() => {});
      }
      return { status: 'MISS' };
    }
    if (existing.requestHash !== requestHash) {
      return { status: 'MISMATCH' };
    }
    return { status: 'REPLAY', doc: existing };
  }

  public async saveIdempotency(
    db: Firestore | null,
    scope: AppointmentIdempotencyDoc['scope'],
    rawKey: string,
    requestHash: string,
    responseCode: number,
    responseBody: Record<string, unknown>,
    appointmentId?: string
  ): Promise<void> {
    const docId = `${scope}__${sha256(rawKey.trim()).slice(0, 32)}`;
    const now = Date.now();
    const doc: AppointmentIdempotencyDoc = {
      key: docId,
      scope,
      requestHash,
      responseCode,
      responseBody,
      appointmentId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + APPOINTMENT_IDEMPOTENCY_TTL_MS).toISOString(),
      expiresAtMs: now + APPOINTMENT_IDEMPOTENCY_TTL_MS,
    };
    this.idempotencyKeys.set(docId, doc);
    if (db) {
      await db
        .collection(APPOINTMENT_IDEMPOTENCY_KEYS_COL)
        .doc(docId)
        .set(stripUndefinedDeep(doc) as unknown as Record<string, unknown>);
    }
  }

  public async appendAuditLog(
    db: Firestore | null,
    params: {
      appointmentId: string;
      action: AppointmentAuditEntry['action'];
      actorUserId: string;
      actorRole: string;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
      reason?: string;
      notes?: string;
      at?: string;
    }
  ): Promise<AppointmentAuditLogRecord> {
    const at = params.at || new Date().toISOString();
    const rand = crypto.randomBytes(3).toString('hex');
    const logId = `${sanitizeKey(params.appointmentId)}__${Date.now()}_${rand}`;
    const entry: AppointmentAuditLogRecord = {
      logId,
      appointmentId: params.appointmentId,
      action: params.action,
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      before: params.before,
      after: params.after,
      reason: params.reason,
      notes: params.notes,
      at,
    };
    const list = this.auditLogs.get(params.appointmentId.toUpperCase()) || [];
    list.push(entry);
    this.auditLogs.set(params.appointmentId.toUpperCase(), list);
    if (db) {
      await db
        .collection(APPOINTMENT_AUDIT_LOGS_COL)
        .doc(logId)
        .set(stripUndefinedDeep(entry) as unknown as Record<string, unknown>);
    }
    return entry;
  }

  public async listAuditLogs(
    db: Firestore | null,
    appointmentId: string
  ): Promise<AppointmentAuditLogRecord[]> {
    const cleanId = appointmentId.toUpperCase();
    if (db) {
      const snap = await db
        .collection(APPOINTMENT_AUDIT_LOGS_COL)
        .where('appointmentId', '==', appointmentId)
        .get();
      if (!snap.empty) {
        return snap.docs
          .map((d) => d.data() as AppointmentAuditLogRecord)
          .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
      }
    }
    return [...(this.auditLogs.get(cleanId) || [])];
  }

  public async recordSecurityFlag(
    db: Firestore | null,
    params: {
      type: AppointmentSecurityFlagType;
      severity: 'LOW' | 'MEDIUM' | 'HIGH';
      mobile?: string;
      ip?: string;
      bookingSessionId?: string;
      appointmentId?: string;
      reason: string;
      count?: number;
    }
  ): Promise<AppointmentSecurityFlagRecord> {
    const rand = crypto.randomBytes(3).toString('hex');
    const flagId = `flag_${Date.now()}_${rand}`;
    const record: AppointmentSecurityFlagRecord = {
      flagId,
      type: params.type,
      severity: params.severity,
      mobileMasked: params.mobile ? maskAppointmentMobile(params.mobile) : undefined,
      ipHash: params.ip ? sha256(params.ip).slice(0, 16) : undefined,
      bookingSessionId: params.bookingSessionId || undefined,
      appointmentId: params.appointmentId || undefined,
      reason: params.reason,
      count: Math.max(1, Math.trunc(params.count || 1)),
      createdAt: new Date().toISOString(),
      resolvedAt: null,
      resolvedBy: null,
    };
    this.securityFlags.unshift(record);
    if (this.securityFlags.length > 500) {
      this.securityFlags.length = 500;
    }
    if (db) {
      await db
        .collection(APPOINTMENT_SECURITY_FLAGS_COL)
        .doc(flagId)
        .set(stripUndefinedDeep(record) as unknown as Record<string, unknown>)
        .catch(() => {});
    }
    return record;
  }

  public async listSecurityFlags(
    db: Firestore | null,
    limitCount = 100
  ): Promise<AppointmentSecurityFlagRecord[]> {
    const cap = Math.max(1, Math.min(200, limitCount));
    if (db) {
      const snap = await db
        .collection(APPOINTMENT_SECURITY_FLAGS_COL)
        .orderBy('createdAt', 'desc')
        .limit(cap)
        .get();
      if (!snap.empty) {
        return snap.docs.map((d) => d.data() as AppointmentSecurityFlagRecord);
      }
    }
    return this.securityFlags.slice(0, cap);
  }

  public async resolveSecurityFlag(
    db: Firestore | null,
    flagId: string,
    actorUserId: string
  ): Promise<AppointmentSecurityFlagRecord | null> {
    const nowIso = new Date().toISOString();
    const local = this.securityFlags.find((f) => f.flagId === flagId);
    if (local) {
      local.resolvedAt = nowIso;
      local.resolvedBy = actorUserId;
    }
    if (db) {
      const ref = db.collection(APPOINTMENT_SECURITY_FLAGS_COL).doc(flagId);
      const snap = await ref.get();
      if (!snap.exists && !local) return null;
      const updated: AppointmentSecurityFlagRecord = {
        ...((snap.exists ? snap.data() : local) as AppointmentSecurityFlagRecord),
        resolvedAt: nowIso,
        resolvedBy: actorUserId,
      };
      await ref.set(stripUndefinedDeep(updated) as unknown as Record<string, unknown>);
      return updated;
    }
    return local || null;
  }

  public async saveSlotSession(
    db: Firestore | null,
    doc: AppointmentSlotSessionDoc
  ): Promise<void> {
    this.slotSessions.set(doc.tokenHash, doc);
    if (db) {
      await db
        .collection(APPOINTMENT_SLOT_SESSIONS_COL)
        .doc(doc.tokenHash)
        .set(stripUndefinedDeep(doc) as unknown as Record<string, unknown>);
    }
  }

  public async verifySlotSession(
    db: Firestore | null,
    rawToken: string,
    expectedMobile?: string
  ): Promise<boolean> {
    const clean = String(rawToken || '').trim();
    if (!clean || clean.length < 16) return false;
    const tokenHash = sha256(clean);
    let doc: AppointmentSlotSessionDoc | undefined;
    if (db) {
      const snap = await db.collection(APPOINTMENT_SLOT_SESSIONS_COL).doc(tokenHash).get();
      if (snap.exists) doc = snap.data() as AppointmentSlotSessionDoc;
    } else {
      doc = this.slotSessions.get(tokenHash);
    }
    if (!doc) return false;
    if (Date.now() > doc.expiresAtMs) {
      this.slotSessions.delete(tokenHash);
      if (db) {
        await db.collection(APPOINTMENT_SLOT_SESSIONS_COL).doc(tokenHash).delete().catch(() => {});
      }
      return false;
    }
    if (expectedMobile && expectedMobile.replace(/\D/g, '').slice(-10) !== doc.mobile) {
      return false;
    }
    return true;
  }

  /**
   * Phase 1 of an atomic booking transaction (READS ONLY — call before any tx.set).
   * Reads each service's Firestore config (if present) and `daily_service_counts/${date}_${serviceId}`,
   * aborts with HTTP 409 if an enabled daily limit has been reached, and returns `commit()` to
   * increment each counter atomically after slot reads complete.
   */
  public async prepareServiceDailyLimitReserve(params: {
    tx: Transaction;
    db: Firestore;
    date: string;
    services: ServiceDailyLimitCheckInput[];
    baselineCountsByServiceId?: Record<string, number>;
    bypassLimit?: boolean;
  }): Promise<{ commit: () => void }> {
    const uniqueServices = new Map<string, ServiceDailyLimitCheckInput>();
    for (const s of params.services || []) {
      const id = String(s?.serviceId || '').trim();
      if (id && !uniqueServices.has(id)) uniqueServices.set(id, { ...s, serviceId: id });
    }
    const items = Array.from(uniqueServices.values());
    if (items.length === 0) return { commit: () => {} };

    const countRefs = items.map((s) =>
      params.db
        .collection(DAILY_SERVICE_COUNTS_COL)
        .doc(buildDailyServiceCountDocId(params.date, s.serviceId))
    );
    const serviceRefs = items.map((s) =>
      params.db.collection('services').doc(sanitizeKey(s.serviceId))
    );

    const [countSnaps, serviceSnaps] = await Promise.all([
      Promise.all(countRefs.map((ref) => params.tx.get(ref))),
      Promise.all(serviceRefs.map((ref) => params.tx.get(ref))),
    ]);

    const nextWrites: Array<{
      ref: FirebaseFirestore.DocumentReference;
      data: { date: string; serviceId: string; count: number; updatedAt: string };
    }> = [];
    const nowIso = new Date().toISOString();

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const countSnap = countSnaps[i];
      const serviceSnap = serviceSnaps[i];
      const liveSvcData = serviceSnap.exists
        ? (serviceSnap.data() as Record<string, unknown>)
        : null;
      const limitCfg = normalizeServiceDailyLimitConfig(
        liveSvcData && liveSvcData.isDailyLimitEnabled !== undefined
          ? liveSvcData.isDailyLimitEnabled
          : item.isDailyLimitEnabled,
        liveSvcData && liveSvcData.dailyBookingLimit !== undefined
          ? liveSvcData.dailyBookingLimit
          : item.dailyBookingLimit
      );
      const fallbackCount = Math.max(
        0,
        Math.floor(Number(params.baselineCountsByServiceId?.[item.serviceId] || 0))
      );
      const currentCount = countSnap.exists
        ? Math.max(0, Math.floor(Number((countSnap.data() as { count?: unknown })?.count || 0)))
        : fallbackCount;

      if (
        !params.bypassLimit &&
        limitCfg.isDailyLimitEnabled &&
        limitCfg.dailyBookingLimit !== null &&
        limitCfg.dailyBookingLimit > 0 &&
        currentCount >= limitCfg.dailyBookingLimit
      ) {
        throw new SlotCapacityConflictError(
          DAILY_LIMIT_REACHED_MESSAGE,
          409,
          'SERVICE_DAILY_LIMIT_REACHED'
        );
      }

      nextWrites.push({
        ref: countRefs[i],
        data: {
          date: params.date,
          serviceId: item.serviceId,
          count: currentCount + 1,
          updatedAt: nowIso,
        },
      });
    }

    return {
      commit: () => {
        for (const w of nextWrites) {
          params.tx.set(w.ref, w.data);
        }
      },
    };
  }

  /**
   * Phase 1 of an atomic cancel transaction (READS ONLY — call before any tx.set).
   * Decrements `daily_service_counts/${date}_${serviceId}` by 1, clamped so count never goes below 0.
   */
  public async prepareServiceDailyLimitRelease(params: {
    tx: Transaction;
    db: Firestore;
    date: string;
    serviceIds: string[];
    baselineCountsByServiceId?: Record<string, number>;
  }): Promise<{ commit: () => void }> {
    const uniqueIds = Array.from(
      new Set((params.serviceIds || []).map((id) => String(id || '').trim()).filter(Boolean))
    );
    if (uniqueIds.length === 0) return { commit: () => {} };

    const countRefs = uniqueIds.map((serviceId) =>
      params.db
        .collection(DAILY_SERVICE_COUNTS_COL)
        .doc(buildDailyServiceCountDocId(params.date, serviceId))
    );
    const countSnaps = await Promise.all(countRefs.map((ref) => params.tx.get(ref)));
    const nowIso = new Date().toISOString();

    const nextWrites = uniqueIds.map((serviceId, i) => {
      const snap = countSnaps[i];
      const fallback = Math.max(
        0,
        Math.floor(Number(params.baselineCountsByServiceId?.[serviceId] || 0))
      );
      const currentCount = snap.exists
        ? Math.max(0, Math.floor(Number((snap.data() as { count?: unknown })?.count || 0)))
        : fallback;
      return {
        ref: countRefs[i],
        data: {
          date: params.date,
          serviceId,
          count: Math.max(0, currentCount - 1),
          updatedAt: nowIso,
        },
      };
    });

    return {
      commit: () => {
        for (const w of nextWrites) {
          params.tx.set(w.ref, w.data);
        }
      },
    };
  }

  /**
   * Handles rescheduling or changing services atomically (READS ONLY before commit()).
   * Decrements removed `(oldDate, serviceId)` counters and validates + increments added `(newDate, serviceId)`.
   */
  public async prepareServiceDailyLimitMove(params: {
    tx: Transaction;
    db: Firestore;
    oldDate: string;
    oldServiceIds: string[];
    newDate: string;
    newServices: ServiceDailyLimitCheckInput[];
    baselineOldCounts?: Record<string, number>;
    baselineNewCounts?: Record<string, number>;
    bypassLimit?: boolean;
  }): Promise<{ commit: () => void }> {
    const oldSet = new Set(
      (params.oldServiceIds || []).map((id) => String(id || '').trim()).filter(Boolean)
    );
    const newMap = new Map<string, ServiceDailyLimitCheckInput>();
    for (const s of params.newServices || []) {
      const id = String(s?.serviceId || '').trim();
      if (id && !newMap.has(id)) newMap.set(id, { ...s, serviceId: id });
    }
    const sameDate = params.oldDate === params.newDate;
    const removedIds = Array.from(oldSet).filter((id) => !sameDate || !newMap.has(id));
    const addedServices = Array.from(newMap.values()).filter(
      (s) => !sameDate || !oldSet.has(s.serviceId)
    );

    const [releasePlan, reservePlan] = await Promise.all([
      this.prepareServiceDailyLimitRelease({
        tx: params.tx,
        db: params.db,
        date: params.oldDate,
        serviceIds: removedIds,
        baselineCountsByServiceId: params.baselineOldCounts,
      }),
      this.prepareServiceDailyLimitReserve({
        tx: params.tx,
        db: params.db,
        date: params.newDate,
        services: addedServices,
        baselineCountsByServiceId: params.baselineNewCounts,
        bypassLimit: params.bypassLimit,
      }),
    ]);

    return {
      commit: () => {
        releasePlan.commit();
        reservePlan.commit();
      },
    };
  }

  /**
   * Phase 1 of an atomic bulk day reschedule (READS ONLY before commit()).
   * Decrements `daily_service_counts/${sourceDate}_${serviceId}` (clamped >= 0) and
   * increments `daily_service_counts/${targetDate}_${serviceId}` while enforcing live
   * service daily limits unless `forceOverride` is true.
   */
  public async prepareBulkServiceDailyLimitMove(params: {
    tx: Transaction;
    db: Firestore;
    sourceDate: string;
    targetDate: string;
    items: Array<{
      serviceId: string;
      serviceName?: string;
      deltaCount: number;
      isDailyLimitEnabled?: boolean;
      dailyBookingLimit?: number | null;
    }>;
    baselineSourceCounts?: Record<string, number>;
    baselineTargetCounts?: Record<string, number>;
    forceOverride?: boolean;
  }): Promise<{
    conflicts: Array<{
      serviceId: string;
      serviceName: string;
      targetExistingCount: number;
      deltaCount: number;
      targetProjectedCount: number;
      dailyBookingLimit: number;
      exceedBy: number;
    }>;
    commit: () => void;
  }> {
    const cleanItems = (params.items || [])
      .map((item) => ({
        serviceId: String(item.serviceId || '').trim(),
        serviceName: String(item.serviceName || item.serviceId || '').trim(),
        deltaCount: Math.max(0, Math.floor(Number(item.deltaCount || 0))),
        isDailyLimitEnabled: Boolean(item.isDailyLimitEnabled),
        dailyBookingLimit: item.dailyBookingLimit ?? null,
      }))
      .filter((item) => item.serviceId && item.deltaCount > 0);

    if (cleanItems.length === 0 || params.sourceDate === params.targetDate) {
      return { conflicts: [], commit: () => {} };
    }

    const srcRefs = cleanItems.map((item) =>
      params.db
        .collection(DAILY_SERVICE_COUNTS_COL)
        .doc(buildDailyServiceCountDocId(params.sourceDate, item.serviceId))
    );
    const dstRefs = cleanItems.map((item) =>
      params.db
        .collection(DAILY_SERVICE_COUNTS_COL)
        .doc(buildDailyServiceCountDocId(params.targetDate, item.serviceId))
    );
    const svcRefs = cleanItems.map((item) =>
      params.db.collection('services').doc(sanitizeKey(item.serviceId))
    );

    // STRICT ALL-READS-BEFORE-WRITES
    const [srcSnaps, dstSnaps, svcSnaps] = await Promise.all([
      Promise.all(srcRefs.map((ref) => params.tx.get(ref))),
      Promise.all(dstRefs.map((ref) => params.tx.get(ref))),
      Promise.all(svcRefs.map((ref) => params.tx.get(ref))),
    ]);

    const nowIso = new Date().toISOString();
    const conflicts: Array<{
      serviceId: string;
      serviceName: string;
      targetExistingCount: number;
      deltaCount: number;
      targetProjectedCount: number;
      dailyBookingLimit: number;
      exceedBy: number;
    }> = [];
    const writes: Array<{
      ref: FirebaseFirestore.DocumentReference;
      data: { date: string; serviceId: string; count: number; updatedAt: string };
    }> = [];

    for (let i = 0; i < cleanItems.length; i += 1) {
      const item = cleanItems[i];
      const srcFallback = Math.max(
        0,
        Math.floor(Number(params.baselineSourceCounts?.[item.serviceId] || 0))
      );
      const dstFallback = Math.max(
        0,
        Math.floor(Number(params.baselineTargetCounts?.[item.serviceId] || 0))
      );
      const srcCurrent = srcSnaps[i].exists
        ? Math.max(0, Math.floor(Number((srcSnaps[i].data() as { count?: unknown })?.count || 0)))
        : srcFallback;
      const dstCurrent = dstSnaps[i].exists
        ? Math.max(0, Math.floor(Number((dstSnaps[i].data() as { count?: unknown })?.count || 0)))
        : dstFallback;
      const liveSvcData = svcSnaps[i].exists
        ? (svcSnaps[i].data() as Record<string, unknown>)
        : null;
      const limitCfg = normalizeServiceDailyLimitConfig(
        liveSvcData && liveSvcData.isDailyLimitEnabled !== undefined
          ? liveSvcData.isDailyLimitEnabled
          : item.isDailyLimitEnabled,
        liveSvcData && liveSvcData.dailyBookingLimit !== undefined
          ? liveSvcData.dailyBookingLimit
          : item.dailyBookingLimit
      );
      const projected = dstCurrent + item.deltaCount;
      if (
        !params.forceOverride &&
        limitCfg.isDailyLimitEnabled &&
        limitCfg.dailyBookingLimit !== null &&
        limitCfg.dailyBookingLimit > 0 &&
        projected > limitCfg.dailyBookingLimit
      ) {
        conflicts.push({
          serviceId: item.serviceId,
          serviceName: item.serviceName || item.serviceId,
          targetExistingCount: dstCurrent,
          deltaCount: item.deltaCount,
          targetProjectedCount: projected,
          dailyBookingLimit: limitCfg.dailyBookingLimit,
          exceedBy: projected - limitCfg.dailyBookingLimit,
        });
      }

      writes.push({
        ref: srcRefs[i],
        data: {
          date: params.sourceDate,
          serviceId: item.serviceId,
          count: Math.max(0, srcCurrent - item.deltaCount),
          updatedAt: nowIso,
        },
      });
      writes.push({
        ref: dstRefs[i],
        data: {
          date: params.targetDate,
          serviceId: item.serviceId,
          count: projected,
          updatedAt: nowIso,
        },
      });
    }

    if (conflicts.length > 0) {
      const summary = conflicts
        .map(
          (c) =>
            `${c.serviceName} (${c.serviceId}): ${c.targetProjectedCount}/${c.dailyBookingLimit} (exceeds by ${c.exceedBy})`
        )
        .join('; ');
      throw new SlotCapacityConflictError(
        `Bulk reschedule aborted: daily booking limit would be exceeded on ${params.targetDate} for ${summary}. Enable Force Override to proceed.`,
        409,
        'BULK_RESCHEDULE_DAILY_LIMIT_EXCEEDED'
      );
    }

    return {
      conflicts,
      commit: () => {
        for (const w of writes) {
          params.tx.set(w.ref, w.data);
        }
      },
    };
  }

  public pruneExpiredSlotSessions(nowMs = Date.now()): void {
    for (const [tokenHash, doc] of this.slotSessions.entries()) {
      if (nowMs > doc.expiresAtMs + 60_000) {
        this.slotSessions.delete(tokenHash);
      }
    }
  }
}
