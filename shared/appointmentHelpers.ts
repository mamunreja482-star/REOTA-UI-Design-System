export type HolidayType = 'OFFICIAL_WB' | 'OFFICE_HOLIDAY' | 'SPECIAL_WORKING_DAY';

export interface AppointmentHolidayRecord {
  holidayId: string;
  date: string; // YYYY-MM-DD
  name: string;
  type: HolidayType;
  isClosed: boolean; // true for holidays, false for Special Working Days
  customStartTime?: string; // HH:mm optional for SPECIAL_WORKING_DAY
  customEndTime?: string; // HH:mm optional for SPECIAL_WORKING_DAY
  customLunchStartTime?: string;
  customLunchEndTime?: string;
  notes?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceAppointmentSetting {
  serviceId: string;
  bookingEnabled: boolean;
  slotDurationMinutes?: number;
  startTime?: string;
  endTime?: string;
  lunchBreakEnabled?: boolean;
  lunchStartTime?: string;
  lunchEndTime?: string;
  workingDays?: number[];
  maxCustomersPerSlot?: number;
  advanceBookingDays?: number;
  minAdvanceBookingMinutes?: number;
  dailyCapacity?: number;
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_OFFICE_START_TIME = '09:30';
export const DEFAULT_OFFICE_END_TIME = '16:00';
export const DEFAULT_LUNCH_START_TIME = '13:00';
export const DEFAULT_LUNCH_END_TIME = '14:00';
export const DEFAULT_SLOT_DURATION_MINUTES = 15;
export const DEFAULT_MIN_ADVANCE_MINUTES = 30;
export const DEFAULT_MAX_CUSTOMERS_PER_SLOT = 1;
export const PUBLIC_MAX_ADVANCE_BOOKING_DAYS = 14;
export const DEFAULT_TRACKING_TOKEN_TTL_DAYS = 90;
export const DEFAULT_SLOT_SESSION_TTL_MS = 30 * 60 * 1000;
export const APPOINTMENT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const MANDATORY_EARLY_ARRIVAL_NOTICE =
  'Please arrive at least 10 minutes before your scheduled appointment time.' as const;
export type AppointmentSlotSession = 'MORNING' | 'AFTERNOON' | 'EVENING';

export function buildSlotCounterDocId(dateStr: string, slotStartTime: string): string {
  const cleanDate = String(dateStr || '').trim();
  const cleanTime = String(normalizeTimeTo24h(slotStartTime) || slotStartTime || '')
    .trim()
    .replace(':', '');
  return `${cleanDate}__${cleanTime}`;
}

export function buildDayCounterDocId(dateStr: string): string {
  return `${String(dateStr || '').trim()}__DAY`;
}

export function parse12hTimeTo24h(input: string): string | null {
  const clean = String(input || '').trim().replace(/\s*IST$/i, '').trim();
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(clean);
  if (!m) return null;
  const hh12 = Number(m[1]);
  const mm = Number(m[2]);
  const meridiem = m[3].toUpperCase() as 'AM' | 'PM';
  if (!Number.isInteger(hh12) || hh12 < 1 || hh12 > 12) return null;
  if (!Number.isInteger(mm) || mm < 0 || mm > 59) return null;

  let hh24 = hh12;
  if (meridiem === 'AM') {
    hh24 = hh12 === 12 ? 0 : hh12;
  } else {
    hh24 = hh12 === 12 ? 12 : hh12 + 12;
  }
  return `${String(hh24).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function isValid12hTime(input: string): boolean {
  return parse12hTimeTo24h(input) !== null;
}

export function normalizeTimeTo24h(input: string): string | null {
  const clean = String(input || '').trim().replace(/\s*IST$/i, '').trim();
  if (!clean) return null;
  if (/\b(AM|PM)\b/i.test(clean)) {
    return parse12hTimeTo24h(clean);
  }
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(clean);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function parseTimeToMinutes(hhmm: string): number {
  const normalized = normalizeTimeTo24h(hhmm);
  if (!normalized) return NaN;
  const [hhStr, mmStr] = normalized.split(':');
  return Number(hhStr) * 60 + Number(mmStr);
}

export function formatMinutesToHHMM(totalMinutes: number): string {
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function formatTime12h(hhmm: string): string {
  const total = parseTimeToMinutes(hhmm);
  if (!Number.isFinite(total)) return hhmm;
  const hh24 = Math.floor(total / 60) % 24;
  const mm = total % 60;
  const meridiem = hh24 >= 12 ? 'PM' : 'AM';
  const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
  return `${String(hh12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${meridiem}`;
}

export function formatSlotRange12h(startHHMM: string, endHHMM: string): string {
  return `${formatTime12h(startHHMM)} - ${formatTime12h(endHHMM)}`;
}

export function formatDateTime12hIST(input: string | Date | null | undefined): string {
  if (!input) return '—';
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const preformatted = /^(\d{2}\/\d{2}\/\d{4}\s+\d{1,2}:\d{2}\s+(?:AM|PM))(?:\s+IST)?$/i.exec(
      trimmed
    );
    if (preformatted) {
      return `${preformatted[1].replace(/\b(am|pm)\b/i, (m) => m.toUpperCase())} IST`;
    }
  }
  const date = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) return String(input);

  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const day = parts.find((p) => p.type === 'day')?.value ?? '01';
    const month = parts.find((p) => p.type === 'month')?.value ?? '01';
    const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
    let hh = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    if (hh === 24) hh = 0;
    const time12 = formatTime12h(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
    return `${day}/${month}/${year} ${time12} IST`;
  } catch {
    const ist = new Date(date.getTime() + 330 * 60 * 1000);
    const day = String(ist.getUTCDate()).padStart(2, '0');
    const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
    const year = ist.getUTCFullYear();
    const time12 = formatTime12h(
      `${String(ist.getUTCHours()).padStart(2, '0')}:${String(ist.getUTCMinutes()).padStart(2, '0')}`
    );
    return `${day}/${month}/${year} ${time12} IST`;
  }
}

export function createSeededWbOfficialHolidays(actor = 'SYSTEM'): AppointmentHolidayRecord[] {
  const now = '2026-01-01T00:00:00.000Z';
  const list: Array<[string, string]> = [
    // 2026 West Bengal Official Holidays
    ['2026-01-12', 'Swami Vivekananda Jayanti (WB)'],
    ['2026-01-23', 'Netaji Subhas Chandra Bose Jayanti & Saraswati Puja (WB)'],
    ['2026-01-26', 'Republic Day'],
    ['2026-03-03', 'Doljatra (Holi - WB)'],
    ['2026-03-21', 'Eid-ul-Fitr'],
    ['2026-04-03', 'Good Friday'],
    ['2026-04-14', 'Dr. B.R. Ambedkar Jayanti'],
    ['2026-04-15', 'Bengali New Year (Poila Boishakh - WB)'],
    ['2026-05-01', 'May Day & Buddha Purnima'],
    ['2026-05-09', 'Rabindra Jayanti (WB)'],
    ['2026-05-28', 'Eid-uz-Zoha (Bakrid)'],
    ['2026-06-26', 'Muharram'],
    ['2026-08-15', 'Independence Day'],
    ['2026-10-02', 'Mahatma Gandhi Jayanti'],
    ['2026-10-18', 'Durga Puja - Maha Saptami (WB)'],
    ['2026-10-19', 'Durga Puja - Maha Ashtami (WB)'],
    ['2026-10-20', 'Durga Puja - Maha Navami (WB)'],
    ['2026-10-21', 'Durga Puja - Vijaya Dashami (WB)'],
    ['2026-10-25', 'Lakshmi Puja (WB)'],
    ['2026-11-08', 'Kali Puja / Diwali (WB)'],
    ['2026-11-15', 'Chhath Puja & Birsa Munda Jayanti (WB)'],
    ['2026-11-24', 'Guru Nanak Jayanti'],
    ['2026-12-25', 'Christmas Day'],
    // 2027 West Bengal Official Holidays
    ['2027-01-12', 'Swami Vivekananda Jayanti (WB)'],
    ['2027-01-23', 'Netaji Subhas Chandra Bose Jayanti (WB)'],
    ['2027-01-26', 'Republic Day'],
    ['2027-02-11', 'Saraswati Puja (WB)'],
    ['2027-03-10', 'Eid-ul-Fitr'],
    ['2027-03-22', 'Doljatra (Holi - WB)'],
    ['2027-03-26', 'Good Friday'],
    ['2027-04-14', 'Dr. B.R. Ambedkar Jayanti'],
    ['2027-04-15', 'Bengali New Year (Poila Boishakh - WB)'],
    ['2027-05-01', 'May Day'],
    ['2027-05-09', 'Rabindra Jayanti (WB)'],
    ['2027-05-17', 'Eid-uz-Zoha (Bakrid)'],
    ['2027-08-15', 'Independence Day'],
    ['2027-10-02', 'Mahatma Gandhi Jayanti'],
    ['2027-10-07', 'Durga Puja - Maha Saptami (WB)'],
    ['2027-10-08', 'Durga Puja - Maha Ashtami (WB)'],
    ['2027-10-09', 'Durga Puja - Maha Navami (WB)'],
    ['2027-10-10', 'Durga Puja - Vijaya Dashami (WB)'],
    ['2027-10-29', 'Kali Puja / Diwali (WB)'],
    ['2027-12-25', 'Christmas Day'],
  ];
  return list.map(([date, name]) => ({
    holidayId: `HOL-WB-${date}`,
    date,
    name,
    type: 'OFFICIAL_WB',
    isClosed: true,
    createdBy: actor,
    createdAt: now,
    updatedAt: now,
  }));
}

export interface RawGeneratedSlot {
  slotStartTime: string;
  slotEndTime: string;
  label: string;
  session: AppointmentSlotSession;
}

export function generateOperatingDaySlots(params: {
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  lunchBreakEnabled?: boolean;
  lunchStartTime?: string;
  lunchEndTime?: string;
}): RawGeneratedSlot[] {
  const startMin = parseTimeToMinutes(params.startTime);
  const endMin = parseTimeToMinutes(params.endTime);
  const dur = Math.max(5, Math.min(240, Math.round(Number(params.slotDurationMinutes) || 10)));
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
    return [];
  }

  const lunchEnabled = params.lunchBreakEnabled !== false;
  const lunchStart = lunchEnabled ? parseTimeToMinutes(params.lunchStartTime || DEFAULT_LUNCH_START_TIME) : NaN;
  const lunchEnd = lunchEnabled ? parseTimeToMinutes(params.lunchEndTime || DEFAULT_LUNCH_END_TIME) : NaN;
  const hasValidLunch =
    lunchEnabled && Number.isFinite(lunchStart) && Number.isFinite(lunchEnd) && lunchEnd > lunchStart;

  const slots: RawGeneratedSlot[] = [];
  let cursor = startMin;
  while (cursor + dur <= endMin) {
    const slotEnd = cursor + dur;
    if (hasValidLunch && cursor < lunchEnd && slotEnd > lunchStart) {
      // Jump cleanly to end of lunch break so no slot overlaps lunch!
      cursor = Math.max(cursor + 1, lunchEnd);
      continue;
    }
    const sStr = formatMinutesToHHMM(cursor);
    const eStr = formatMinutesToHHMM(slotEnd);
    const session: AppointmentSlotSession =
      cursor < 12 * 60
        ? 'MORNING'
        : cursor >= 17 * 60
          ? 'EVENING'
          : 'AFTERNOON';
    slots.push({
      slotStartTime: sStr,
      slotEndTime: eStr,
      label: formatSlotRange12h(sStr, eStr),
      session,
    });
    cursor = slotEnd;
  }
  return slots;
}

export type SlotCapMode = 'FIXED_HOURS' | 'AUTO_EXTEND_HOURS' | 'AUTO_PARALLEL_CAPACITY';

export const MAX_AUTO_EXTEND_END_MINUTES = 23 * 60 + 45; // 11:45 PM IST
export const MAX_CUSTOMERS_PER_SLOT = 20;

export function resolveSlotCapMode(raw: unknown): SlotCapMode {
  if (raw === 'AUTO_EXTEND_HOURS' || raw === 'AUTO_PARALLEL_CAPACITY') {
    return raw;
  }
  return 'FIXED_HOURS';
}

export interface DailyCapSlotPlan {
  slotCapMode: SlotCapMode;
  baseSlots: RawGeneratedSlot[];
  rawSlots: RawGeneratedSlot[];
  baseSlotCount: number;
  totalSlotCount: number;
  extendedSlotsAdded: number;
  effectiveEndTime: string;
  effectiveMaxCustomersPerSlot: number;
  slotUnitCapacity: number;
  shortfallUnits: number;
}

/**
 * Computes the effective operating slot list and per-slot parallel unit capacity
 * from dailyCapacity and slotCapMode:
 * - FIXED_HOURS: preserves exact start/end times and maxCustomersPerSlot.
 * - AUTO_PARALLEL_CAPACITY: scales per-slot unit capacity (up to 20/slot) to meet dailyCapacity.
 * - AUTO_EXTEND_HOURS: extends closing time (up to 23:45 IST) to generate additional slots.
 */
export function resolveDailyCapSlotPlan(params: {
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  lunchBreakEnabled?: boolean;
  lunchStartTime?: string;
  lunchEndTime?: string;
  maxCustomersPerSlot: number;
  dailyCapacity: number;
  slotCapMode?: SlotCapMode;
}): DailyCapSlotPlan {
  const mode = resolveSlotCapMode(params.slotCapMode);
  const baseMaxPerSlot = Math.max(
    1,
    Math.min(MAX_CUSTOMERS_PER_SLOT, Math.round(Number(params.maxCustomersPerSlot) || 1))
  );
  const targetDailyCap = Math.max(1, Math.trunc(Number(params.dailyCapacity) || 1));
  const dur = Math.max(5, Math.min(240, Math.round(Number(params.slotDurationMinutes) || DEFAULT_SLOT_DURATION_MINUTES)));

  const baseSlots = generateOperatingDaySlots({
    startTime: params.startTime,
    endTime: params.endTime,
    slotDurationMinutes: dur,
    lunchBreakEnabled: params.lunchBreakEnabled,
    lunchStartTime: params.lunchStartTime,
    lunchEndTime: params.lunchEndTime,
  });

  let rawSlots = baseSlots;
  let effectiveEndTime = normalizeTimeTo24h(params.endTime) || params.endTime;
  let effectiveMaxCustomersPerSlot = baseMaxPerSlot;

  const baseSupply = baseSlots.length * baseMaxPerSlot;

  if (mode === 'AUTO_PARALLEL_CAPACITY' && baseSlots.length > 0 && targetDailyCap > baseSupply) {
    effectiveMaxCustomersPerSlot = Math.max(
      baseMaxPerSlot,
      Math.min(MAX_CUSTOMERS_PER_SLOT, Math.ceil(targetDailyCap / baseSlots.length))
    );
  } else if (mode === 'AUTO_EXTEND_HOURS' && targetDailyCap > baseSupply) {
    const startMin = parseTimeToMinutes(params.startTime);
    const baseEndMin = parseTimeToMinutes(params.endTime);
    if (Number.isFinite(startMin) && Number.isFinite(baseEndMin) && baseEndMin > startMin) {
      const lunchEnabled = params.lunchBreakEnabled !== false;
      const lunchStart = lunchEnabled
        ? parseTimeToMinutes(params.lunchStartTime || DEFAULT_LUNCH_START_TIME)
        : NaN;
      const lunchEnd = lunchEnabled
        ? parseTimeToMinutes(params.lunchEndTime || DEFAULT_LUNCH_END_TIME)
        : NaN;
      const hasValidLunch =
        lunchEnabled && Number.isFinite(lunchStart) && Number.isFinite(lunchEnd) && lunchEnd > lunchStart;

      const extended: RawGeneratedSlot[] = [...baseSlots];
      const lastBaseEnd =
        baseSlots.length > 0 ? parseTimeToMinutes(baseSlots[baseSlots.length - 1].slotEndTime) : baseEndMin;
      let cursor = Number.isFinite(lastBaseEnd) ? Math.max(lastBaseEnd, baseEndMin) : baseEndMin;
      while (extended.length * baseMaxPerSlot < targetDailyCap && cursor + dur <= MAX_AUTO_EXTEND_END_MINUTES) {
        const slotEnd = cursor + dur;
        if (hasValidLunch && cursor < lunchEnd && slotEnd > lunchStart) {
          cursor = Math.max(cursor + 1, lunchEnd);
          continue;
        }
        const sStr = formatMinutesToHHMM(cursor);
        const eStr = formatMinutesToHHMM(slotEnd);
        const session: AppointmentSlotSession =
          cursor < 12 * 60 ? 'MORNING' : cursor >= 17 * 60 ? 'EVENING' : 'AFTERNOON';
        extended.push({
          slotStartTime: sStr,
          slotEndTime: eStr,
          label: formatSlotRange12h(sStr, eStr),
          session,
        });
        cursor = slotEnd;
      }
      rawSlots = extended;
      if (extended.length > baseSlots.length) {
        effectiveEndTime = extended[extended.length - 1].slotEndTime;
      }
    }
  }

  const slotUnitCapacity = rawSlots.length * effectiveMaxCustomersPerSlot;
  return {
    slotCapMode: mode,
    baseSlots,
    rawSlots,
    baseSlotCount: baseSlots.length,
    totalSlotCount: rawSlots.length,
    extendedSlotsAdded: Math.max(0, rawSlots.length - baseSlots.length),
    effectiveEndTime,
    effectiveMaxCustomersPerSlot,
    slotUnitCapacity,
    shortfallUnits: Math.max(0, targetDailyCap - slotUnitCapacity),
  };
}

export function formatIsoDateDdMmYyyy(isoDate?: string | null): string {
  const raw = String(isoDate || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return raw || '—';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function buildFollowUpSlotKey(dateIso: string, slotStartTime: string): string {
  const cleanDate = String(dateIso || '').trim();
  const normalized = normalizeTimeTo24h(slotStartTime) || String(slotStartTime || '').trim();
  return `${cleanDate}::${normalized}`;
}

export function parseFollowUpSlotKey(
  rawKey?: string | null
): { date: string; slotStartTime: string } | null {
  const raw = String(rawKey || '').trim();
  if (!raw) return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:::|\||_)(\d{1,2}:\d{2}(?:\s*(?:AM|PM))?)$/i.exec(raw);
  if (!match) return null;
  const normalized = normalizeTimeTo24h(match[2]);
  if (!normalized) return null;
  return {
    date: match[1],
    slotStartTime: normalized,
  };
}

export type AppointmentServiceItemStatus =
  | 'Pending'
  | 'In Progress'
  | 'Completed'
  | 'Cancelled';

export interface AppointmentServiceItem {
  itemId: string;
  serviceId: string;
  serviceCode: string;
  serviceName: string;
  categoryName: string;
  feeSnapshot: number;
  durationSnapshot: number;
  capacityUnits: number;
  serviceStatus: AppointmentServiceItemStatus;
  assignedStaffId?: string;
  assignedStaffName?: string;
  notes?: string;
}

export const DEFAULT_MAX_SERVICES_PER_APPOINTMENT = 4;
export const MIN_SERVICES_PER_APPOINTMENT = 1;
export const MAX_SERVICES_PER_APPOINTMENT = 20;

const INACTIVE_APPOINTMENT_STATUSES = new Set(['Cancelled', 'Rescheduled']);

export function clampMaxServicesPerAppointment(
  raw: unknown,
  fallback = DEFAULT_MAX_SERVICES_PER_APPOINTMENT
): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(
    MIN_SERVICES_PER_APPOINTMENT,
    Math.min(MAX_SERVICES_PER_APPOINTMENT, Math.trunc(num))
  );
}

export function resolveMaxServicesPerAppointment(
  settings?: { maxServicesPerAppointment?: number } | null
): number {
  return clampMaxServicesPerAppointment(
    settings?.maxServicesPerAppointment,
    DEFAULT_MAX_SERVICES_PER_APPOINTMENT
  );
}

export function resolvePublicSlotsRequireOtp(
  settings?: { publicSlotsRequireOtp?: boolean } | null
): boolean {
  return settings?.publicSlotsRequireOtp !== false;
}

export function resolveBaseSlotMinutes(
  settings?: { slotDurationMinutes?: number } | null
): number {
  return Math.max(
    5,
    Math.min(120, Math.round(Number(settings?.slotDurationMinutes) || DEFAULT_SLOT_DURATION_MINUTES))
  );
}

export function resolveServiceDurationMinutes(
  serviceId?: string | null,
  settings?: {
    slotDurationMinutes?: number;
    perServiceSettings?: Record<string, ServiceAppointmentSetting>;
  } | null
): number {
  const baseSlotMinutes = resolveBaseSlotMinutes(settings);
  if (!serviceId) return baseSlotMinutes;
  const perSvc = settings?.perServiceSettings?.[serviceId];
  const rawDur = Number(perSvc?.slotDurationMinutes);
  if (Number.isFinite(rawDur) && rawDur > 0) {
    return Math.max(5, Math.min(240, Math.round(rawDur)));
  }
  return baseSlotMinutes;
}

export function calculateCapacityUnits(durationMinutes: number, baseSlotMinutes: number): number {
  const base = Math.max(5, Math.round(Number(baseSlotMinutes) || DEFAULT_SLOT_DURATION_MINUTES));
  const dur = Math.max(1, Math.round(Number(durationMinutes) || base));
  return Math.max(1, Math.ceil(dur / base));
}

export function mapParentStatusToServiceItemStatus(
  parentStatus?: string
): AppointmentServiceItemStatus {
  if (parentStatus === 'Cancelled') return 'Cancelled';
  if (parentStatus === 'Completed') return 'Completed';
  if (parentStatus === 'In Progress' || parentStatus === 'Serving') return 'In Progress';
  return 'Pending';
}

export interface AppointmentLikeRecord {
  appointmentId?: string;
  appointmentDate?: string;
  slotStartTime?: string;
  slotEndTime?: string;
  status?: string;
  serviceId?: string;
  serviceCode?: string;
  serviceName?: string;
  categoryName?: string;
  estimatedCharge?: number;
  slotDurationMinutes?: number;
  totalDurationMinutes?: number;
  totalCapacityUnits?: number;
  reservedSlots?: string[];
  serviceItems?: AppointmentServiceItem[];
}

export function synthesizeAppointmentServiceItems(
  record: AppointmentLikeRecord,
  settings?: {
    slotDurationMinutes?: number;
    perServiceSettings?: Record<string, ServiceAppointmentSetting>;
  } | null
): AppointmentServiceItem[] {
  if (Array.isArray(record.serviceItems) && record.serviceItems.length > 0) {
    return record.serviceItems;
  }
  const durationSnapshot =
    typeof record.totalDurationMinutes === 'number' &&
    Number.isFinite(record.totalDurationMinutes) &&
    record.totalDurationMinutes > 0
      ? Math.round(record.totalDurationMinutes)
      : typeof record.slotDurationMinutes === 'number' &&
          Number.isFinite(record.slotDurationMinutes) &&
          record.slotDurationMinutes > 0
        ? Math.round(record.slotDurationMinutes)
        : resolveServiceDurationMinutes(record.serviceId, settings);
  return [
    {
      itemId: 'item-1',
      serviceId: String(record.serviceId || ''),
      serviceCode: String(record.serviceCode || ''),
      serviceName: String(record.serviceName || ''),
      categoryName: String(record.categoryName || ''),
      feeSnapshot: Number(record.estimatedCharge || 0),
      durationSnapshot,
      capacityUnits: 1,
      serviceStatus: mapParentStatusToServiceItemStatus(record.status),
    },
  ];
}

export function getAppointmentCapacityUnits(record: AppointmentLikeRecord): number {
  if (record.status && INACTIVE_APPOINTMENT_STATUSES.has(record.status)) {
    return 0;
  }
  if (Array.isArray(record.serviceItems) && record.serviceItems.length > 0) {
    const activeItems = record.serviceItems.filter(
      (item) => item && item.serviceStatus !== 'Cancelled'
    );
    if (activeItems.length === 0) return 0;
    return activeItems.reduce(
      (sum, item) => sum + Math.max(1, Math.trunc(Number(item.capacityUnits) || 1)),
      0
    );
  }
  if (
    typeof record.totalCapacityUnits === 'number' &&
    Number.isFinite(record.totalCapacityUnits) &&
    record.totalCapacityUnits > 0
  ) {
    return Math.trunc(record.totalCapacityUnits);
  }
  return 1;
}

export function getAppointmentEffectiveDurationMinutes(
  record: AppointmentLikeRecord,
  baseSlotMinutes: number
): number {
  if (
    typeof record.totalDurationMinutes === 'number' &&
    Number.isFinite(record.totalDurationMinutes) &&
    record.totalDurationMinutes > 0
  ) {
    return Math.round(record.totalDurationMinutes);
  }
  if (Array.isArray(record.serviceItems) && record.serviceItems.length > 0) {
    const activeSum = record.serviceItems
      .filter((item) => item && item.serviceStatus !== 'Cancelled')
      .reduce(
        (sum, item) => sum + Math.max(5, Math.round(Number(item.durationSnapshot) || baseSlotMinutes)),
        0
      );
    if (activeSum > 0) return activeSum;
  }
  if (
    typeof record.slotDurationMinutes === 'number' &&
    Number.isFinite(record.slotDurationMinutes) &&
    record.slotDurationMinutes > 0
  ) {
    return Math.round(record.slotDurationMinutes);
  }
  return Math.max(5, Math.round(baseSlotMinutes || DEFAULT_SLOT_DURATION_MINUTES));
}

export function getAppointmentOccupiedIntervalMinutes(
  record: AppointmentLikeRecord,
  baseSlotMinutes: number
): { startMin: number; endMin: number; units: number } | null {
  const units = getAppointmentCapacityUnits(record);
  if (units <= 0) return null;
  const startMin = parseTimeToMinutes(String(record.slotStartTime || ''));
  if (!Number.isFinite(startMin)) return null;
  const endMinRaw = parseTimeToMinutes(String(record.slotEndTime || ''));
  const durMin = getAppointmentEffectiveDurationMinutes(record, baseSlotMinutes);
  const endMin =
    Number.isFinite(endMinRaw) && endMinRaw > startMin
      ? Math.max(endMinRaw, startMin + durMin)
      : startMin + durMin;
  return { startMin, endMin, units };
}

export function calculateDayBookedUnits(
  appointments: AppointmentLikeRecord[],
  dateStr: string,
  excludeAppointmentId?: string
): number {
  let total = 0;
  for (const a of appointments) {
    if (!a || a.appointmentDate !== dateStr) continue;
    if (excludeAppointmentId && a.appointmentId === excludeAppointmentId) continue;
    total += getAppointmentCapacityUnits(a);
  }
  return total;
}

export interface SlotAllocation {
  slotStartTime: string;
  units: number;
}

export interface SlotLikeForValidation {
  slotStartTime: string;
  slotEndTime: string;
  label?: string;
  status: 'AVAILABLE' | 'BOOKED' | 'PAST' | 'CLOSED';
  baseSlotStatus?: 'AVAILABLE' | 'BOOKED' | 'PAST' | 'CLOSED';
  bookedCount: number;
  maxCustomersPerSlot?: number;
  remainingSlotCapacity?: number;
  isBlocked?: boolean;
  blockedReason?: string;
  availabilityReason?: 'AVAILABLE' | 'SLOT_FULL' | 'DAY_FULL' | 'PAST' | 'CLOSED' | 'BLOCKED';
}

export interface DayScheduleLikeForValidation {
  date: string;
  bookingEnabled?: boolean;
  isPastDate?: boolean;
  isWorkingDay?: boolean;
  isClosed?: boolean;
  closedReason?: string | null;
  isWithinWindow?: boolean;
  dailyCapacity: number;
  bookedCount: number;
  remainingCapacity: number;
  slotDurationMinutes?: number;
  maxCustomersPerSlot?: number;
  lunchBreakEnabled?: boolean;
  lunchStartTime?: string;
  lunchEndTime?: string;
  lunchStartTimeDisplay?: string;
  lunchEndTimeDisplay?: string;
  slots: SlotLikeForValidation[];
}

export type SlotSelectionValidationCode =
  | 'BOOKING_DISABLED'
  | 'PAST_DATE'
  | 'DAY_CLOSED'
  | 'OUTSIDE_WINDOW'
  | 'SLOT_NOT_FOUND'
  | 'LUNCH_BREAK'
  | 'SLOT_PAST'
  | 'DAY_FULL'
  | 'SLOT_FULL'
  | 'CONTIGUOUS_UNAVAILABLE';

export type SlotSelectionValidationResult =
  | {
      ok: true;
      slotIndex: number;
      slot: SlotLikeForValidation;
      bookingEndTime: string;
      requiredDurationMinutes: number;
      requiredUnits: number;
      slotAllocations: SlotAllocation[];
      usedPastSlotOverride?: boolean;
    }
  | {
      ok: false;
      code: SlotSelectionValidationCode;
      statusCode: number;
      message: string;
    };

/**
 * Formats capacity conflicts with accurate used/max and remaining/required counts.
 * Never reports "(0/1) is full" when the slot still has open capacity for fewer units.
 */
export function formatCapacityConflictMessage(params: {
  scopeLabel: string;
  used: number;
  max: number;
  required: number;
}): string {
  const used = Math.max(0, Math.trunc(Number(params.used) || 0));
  const max = Math.max(1, Math.trunc(Number(params.max) || 1));
  const required = Math.max(1, Math.trunc(Number(params.required) || 1));
  const remaining = Math.max(0, max - used);
  if (used >= max) {
    return `${params.scopeLabel} is full (${used}/${max} booked, 0 remaining).`;
  }
  return `${params.scopeLabel} does not have enough capacity (${used}/${max} booked, ${remaining} remaining, ${required} required).`;
}

/**
 * Expands a multi-unit booking into contiguous base slot allocations of 1 unit per slot
 * (e.g. 3 units of 15 min starting at 10:00 => 10:00 (+1), 10:15 (+1), 10:30 (+1)).
 */
export function buildContiguousSlotAllocations(params: {
  startTime: string;
  totalUnits: number;
  baseSlotMinutes: number;
  slots?: Array<{ slotStartTime: string; slotEndTime: string }>;
}): SlotAllocation[] {
  const normalizedStart =
    normalizeTimeTo24h(params.startTime) || String(params.startTime || '').trim();
  const units = Math.max(0, Math.trunc(Number(params.totalUnits) || 0));
  if (!normalizedStart || units <= 0) return [];
  if (units === 1) {
    return [{ slotStartTime: normalizedStart, units: 1 }];
  }

  const slotList = Array.isArray(params.slots) ? params.slots : [];
  if (slotList.length > 0) {
    const startIdx = slotList.findIndex(
      (s) => (normalizeTimeTo24h(s.slotStartTime) || s.slotStartTime) === normalizedStart
    );
    if (startIdx >= 0) {
      let contiguous = true;
      const matched: SlotAllocation[] = [];
      for (let offset = 0; offset < units; offset += 1) {
        const current = slotList[startIdx + offset];
        if (!current) {
          contiguous = false;
          break;
        }
        if (offset > 0) {
          const prev = slotList[startIdx + offset - 1];
          if (prev.slotEndTime !== current.slotStartTime) {
            contiguous = false;
            break;
          }
        }
        matched.push({
          slotStartTime: normalizeTimeTo24h(current.slotStartTime) || current.slotStartTime,
          units: 1,
        });
      }
      if (contiguous && matched.length === units) {
        return matched;
      }
    }
  }

  const startMin = parseTimeToMinutes(normalizedStart);
  const stepMin = Math.max(
    5,
    Math.round(Number(params.baseSlotMinutes) || DEFAULT_SLOT_DURATION_MINUTES)
  );
  if (!Number.isFinite(startMin)) {
    return [{ slotStartTime: normalizedStart, units }];
  }
  const allocations: SlotAllocation[] = [];
  for (let offset = 0; offset < units; offset += 1) {
    allocations.push({
      slotStartTime: formatMinutesToHHMM(startMin + offset * stepMin),
      units: 1,
    });
  }
  return allocations;
}

/**
 * Returns normalized unique HH:mm slot keys from slot allocations in order.
 */
export function deriveReservedSlots(allocations: SlotAllocation[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const alloc of allocations) {
    const key = normalizeTimeTo24h(alloc.slotStartTime) || String(alloc.slotStartTime || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/**
 * Returns the per-base-slot capacity occupancy for an active appointment record.
 * Inactive records (Cancelled / Rescheduled) occupy 0 units.
 */
export function getAppointmentSlotAllocations(
  record: AppointmentLikeRecord,
  baseSlotMinutes: number,
  slots?: Array<{ slotStartTime: string; slotEndTime: string }>
): SlotAllocation[] {
  const units = getAppointmentCapacityUnits(record);
  if (units <= 0) return [];
  if (Array.isArray(record.reservedSlots) && record.reservedSlots.length === units) {
    const normalized = record.reservedSlots
      .map((s) => normalizeTimeTo24h(String(s || '')))
      .filter((s): s is string => Boolean(s));
    const unique = Array.from(new Set(normalized));
    if (unique.length === units) {
      return unique.map((slotStartTime) => ({ slotStartTime, units: 1 }));
    }
  }
  const startTime = String(record.slotStartTime || '').trim();
  if (!startTime) return [];
  return buildContiguousSlotAllocations({
    startTime,
    totalUnits: units,
    baseSlotMinutes,
    slots,
  });
}

/**
 * Single source of truth for slot availability & booking validation across Step 3, Step 5,
 * and backend booking endpoints. Enforces per-unit contiguous slot capacity:
 * - Day check: bookedDayUnits + requiredUnits <= dailyCapacity
 * - Slot check: each of the `requiredUnits` contiguous base slots has bookedCount + 1 <= maxCustomersPerSlot
 */
export function validateAppointmentSlotSelection(params: {
  dayInfo: DayScheduleLikeForValidation;
  slotStartTime: string;
  requiredUnits: number;
  requiredDurationMinutes?: number;
  baseSlotMinutes?: number;
  effectiveAdvanceDays?: number;
  serviceLabel?: string;
  allowPastSlotOverride?: boolean;
}): SlotSelectionValidationResult {
  const { dayInfo } = params;
  const allowPastSlotOverride = Boolean(params.allowPastSlotOverride);
  let usedPastSlotOverride = false;
  const requiredUnits = Math.max(1, Math.trunc(Number(params.requiredUnits) || 1));
  const baseSlotMinutes = Math.max(
    5,
    Math.round(Number(params.baseSlotMinutes || dayInfo.slotDurationMinutes) || DEFAULT_SLOT_DURATION_MINUTES)
  );
  const requiredDurationMinutes = Math.max(
    5,
    Math.round(Number(params.requiredDurationMinutes) || requiredUnits * baseSlotMinutes)
  );
  const normalizedSlot = normalizeTimeTo24h(params.slotStartTime) || String(params.slotStartTime || '').trim();
  const formattedDate = formatIsoDateDdMmYyyy(dayInfo.date);

  if (dayInfo.bookingEnabled === false) {
    return {
      ok: false,
      code: 'BOOKING_DISABLED',
      statusCode: 400,
      message: params.serviceLabel
        ? `Appointment booking is currently disabled for ${params.serviceLabel}.`
        : 'Appointment booking is currently disabled.',
    };
  }
  if (dayInfo.isPastDate) {
    if (!allowPastSlotOverride) {
      return {
        ok: false,
        code: 'PAST_DATE',
        statusCode: 400,
        message: 'Cannot book appointments for past dates.',
      };
    }
    usedPastSlotOverride = true;
  }
  if (dayInfo.isWorkingDay === false || dayInfo.isClosed) {
    const customClosedMsg =
      typeof dayInfo.closedReason === 'string' &&
      dayInfo.closedReason.startsWith('Online booking is closed on this date.')
        ? dayInfo.closedReason
        : 'Appointments are not available on this holiday. Please select another working day.';
    return {
      ok: false,
      code: 'DAY_CLOSED',
      statusCode: 400,
      message: customClosedMsg,
    };
  }
  if (dayInfo.isWithinWindow === false && !(allowPastSlotOverride && dayInfo.isPastDate)) {
    const maxDays = Math.max(1, Math.trunc(Number(params.effectiveAdvanceDays) || 14));
    return {
      ok: false,
      code: 'OUTSIDE_WINDOW',
      statusCode: 400,
      message: `Appointments can only be booked up to ${maxDays} days in advance.`,
    };
  }

  const slotIndex = dayInfo.slots.findIndex(
    (s) => (normalizeTimeTo24h(s.slotStartTime) || s.slotStartTime) === normalizedSlot
  );
  if (slotIndex < 0) {
    const slotMinVal = parseTimeToMinutes(normalizedSlot);
    const lStart = parseTimeToMinutes(String(dayInfo.lunchStartTime || ''));
    const lEnd = parseTimeToMinutes(String(dayInfo.lunchEndTime || ''));
    if (
      dayInfo.lunchBreakEnabled &&
      Number.isFinite(slotMinVal) &&
      Number.isFinite(lStart) &&
      Number.isFinite(lEnd) &&
      slotMinVal >= lStart &&
      slotMinVal < lEnd
    ) {
      return {
        ok: false,
        code: 'LUNCH_BREAK',
        statusCode: 400,
        message: `Appointments cannot be booked during the lunch break (${dayInfo.lunchStartTimeDisplay || dayInfo.lunchStartTime} - ${dayInfo.lunchEndTimeDisplay || dayInfo.lunchEndTime}).`,
      };
    }
    return {
      ok: false,
      code: 'SLOT_NOT_FOUND',
      statusCode: 400,
      message: 'Selected time slot does not exist on center schedule.',
    };
  }

  const startSlot = dayInfo.slots[slotIndex];
  if (startSlot.status === 'PAST') {
    if (!allowPastSlotOverride) {
      return {
        ok: false,
        code: 'SLOT_PAST',
        statusCode: 400,
        message:
          'Selected time slot has already passed or is within the minimum advance booking cutoff. Choose an upcoming slot.',
      };
    }
    usedPastSlotOverride = true;
  }
  if (startSlot.isBlocked || startSlot.availabilityReason === 'BLOCKED') {
    const reasonSuffix = startSlot.blockedReason ? ` (${startSlot.blockedReason})` : '';
    return {
      ok: false,
      code: 'DAY_CLOSED',
      statusCode: 400,
      message: `Selected time slot is blocked and unavailable for booking${reasonSuffix}.`,
    };
  }
  if (startSlot.status === 'CLOSED') {
    return {
      ok: false,
      code: 'DAY_CLOSED',
      statusCode: 400,
      message: 'Selected time slot is closed for booking.',
    };
  }

  const dayMax = Math.max(1, Math.trunc(Number(dayInfo.dailyCapacity) || 1));
  const dayUsed = Math.max(
    0,
    Math.trunc(
      Number.isFinite(Number(dayInfo.bookedCount))
        ? Number(dayInfo.bookedCount)
        : dayMax - Number(dayInfo.remainingCapacity || 0)
    )
  );
  const dayRemaining = Math.max(0, dayMax - dayUsed);
  if (dayRemaining < requiredUnits) {
    return {
      ok: false,
      code: 'DAY_FULL',
      statusCode: 409,
      message: formatCapacityConflictMessage({
        scopeLabel: `Daily capacity for ${formattedDate}`,
        used: dayUsed,
        max: dayMax,
        required: requiredUnits,
      }),
    };
  }

  const defaultSlotMax = Math.max(1, Math.trunc(Number(dayInfo.maxCustomersPerSlot) || 1));
  const slotAllocations: SlotAllocation[] = [];
  for (let offset = 0; offset < requiredUnits; offset += 1) {
    const check = dayInfo.slots[slotIndex + offset];
    if (!check) {
      return {
        ok: false,
        code: 'CONTIGUOUS_UNAVAILABLE',
        statusCode: 409,
        message: `Selected time slot cannot fit ${requiredDurationMinutes} continuous minutes (${requiredUnits} unit${requiredUnits === 1 ? '' : 's'}) before closing time. Please pick an earlier slot.`,
      };
    }
    if (offset > 0) {
      const prev = dayInfo.slots[slotIndex + offset - 1];
      if (prev.slotEndTime !== check.slotStartTime) {
        return {
          ok: false,
          code: 'CONTIGUOUS_UNAVAILABLE',
          statusCode: 409,
          message: `Selected time slot cannot fit ${requiredDurationMinutes} continuous minutes (${requiredUnits} unit${requiredUnits === 1 ? '' : 's'}) without crossing a break. Please pick another slot.`,
        };
      }
    }
    if (check.isBlocked || check.availabilityReason === 'BLOCKED') {
      const reasonSuffix = check.blockedReason ? ` (${check.blockedReason})` : '';
      return {
        ok: false,
        code: 'CONTIGUOUS_UNAVAILABLE',
        statusCode: 409,
        message: `Selected time slot cannot fit ${requiredDurationMinutes} continuous minutes (${requiredUnits} unit${requiredUnits === 1 ? '' : 's'}) because ${formatTime12h(check.slotStartTime)} IST is blocked${reasonSuffix}.`,
      };
    }
    const rawStatus = check.baseSlotStatus ?? check.status;
    if (rawStatus === 'CLOSED') {
      return {
        ok: false,
        code: 'CONTIGUOUS_UNAVAILABLE',
        statusCode: 409,
        message: `Selected time slot cannot fit ${requiredDurationMinutes} continuous minutes (${requiredUnits} unit${requiredUnits === 1 ? '' : 's'}) because ${formatTime12h(check.slotStartTime)} IST is closed.`,
      };
    }
    if (rawStatus === 'PAST') {
      if (!allowPastSlotOverride) {
        return {
          ok: false,
          code: 'CONTIGUOUS_UNAVAILABLE',
          statusCode: 409,
          message: `Selected time slot cannot fit ${requiredDurationMinutes} continuous minutes (${requiredUnits} unit${requiredUnits === 1 ? '' : 's'}) because ${formatTime12h(check.slotStartTime)} IST is unavailable.`,
        };
      }
      usedPastSlotOverride = true;
    }
    const slotMax = Math.max(1, Math.trunc(Number(check.maxCustomersPerSlot || defaultSlotMax)));
    const slotUsed = Math.max(0, Math.trunc(Number(check.bookedCount || 0)));
    if (slotUsed + 1 > slotMax) {
      const label = formatTime12h(check.slotStartTime);
      return {
        ok: false,
        code: 'SLOT_FULL',
        statusCode: 409,
        message: formatCapacityConflictMessage({
          scopeLabel:
            offset === 0
              ? `Selected slot (${label} IST)`
              : `Required consecutive slot (${label} IST)`,
          used: slotUsed,
          max: slotMax,
          required: 1,
        }),
      };
    }
    slotAllocations.push({
      slotStartTime: normalizeTimeTo24h(check.slotStartTime) || check.slotStartTime,
      units: 1,
    });
  }

  const startMin = parseTimeToMinutes(startSlot.slotStartTime);
  const lastAllocSlot = dayInfo.slots[slotIndex + requiredUnits - 1];
  const bookingEndTime =
    lastAllocSlot?.slotEndTime ||
    (Number.isFinite(startMin)
      ? formatMinutesToHHMM(startMin + requiredUnits * baseSlotMinutes)
      : startSlot.slotEndTime);

  return {
    ok: true,
    slotIndex,
    slot: startSlot,
    bookingEndTime,
    requiredDurationMinutes,
    requiredUnits,
    slotAllocations,
    ...(usedPastSlotOverride ? { usedPastSlotOverride: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// Date-Specific Blackout & Partial-Day Leave Blocker (IST)
// ---------------------------------------------------------------------------

export const APPOINTMENT_BLACKOUTS_COLLECTION = 'appointment_blackouts';

export type AppointmentBlackoutBlockType = 'FULL_DAY' | 'PARTIAL_DAY';
export type AppointmentBlackoutBlockTypeInput = AppointmentBlackoutBlockType | 'TIME_RANGE';

export function isValidCalendarIsoDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

/**
 * Normalizes API/UI blackout block types to the canonical stored enum.
 * Accepts "TIME_RANGE" as an alias for "PARTIAL_DAY" and returns null for invalid values.
 */
export function normalizeBlackoutBlockType(raw: unknown): AppointmentBlackoutBlockType | null {
  const normalized = String(raw || '').trim().toUpperCase();
  if (normalized === 'FULL_DAY') return 'FULL_DAY';
  if (normalized === 'PARTIAL_DAY' || normalized === 'TIME_RANGE') return 'PARTIAL_DAY';
  return null;
}

export interface AppointmentBlackout {
  id: string;
  /** Calendar date in IST formatted as YYYY-MM-DD */
  date: string;
  blockType: AppointmentBlackoutBlockType;
  /** 24-hour HH:mm (IST), required when blockType === 'PARTIAL_DAY' */
  startTime?: string;
  /** 24-hour HH:mm (IST), required when blockType === 'PARTIAL_DAY' */
  endTime?: string;
  /** Optional operator/admin reason (e.g., "Personal work", "Bank visit", "Holiday") */
  reason?: string;
  isActive: boolean;
  /** Name or user ID of the admin who created the rule */
  createdBy: string;
  /** ISO-8601 timestamp string (Firestore persists native Timestamp and converts on read) */
  createdAt: string;
}

export interface CreateAppointmentBlackoutInput {
  date: string;
  blockType: AppointmentBlackoutBlockTypeInput;
  startTime?: string;
  endTime?: string;
  reason?: string;
}

/**
 * Exact half-open interval overlap check in minutes since midnight (IST):
 * `[startA, endA)` overlaps `[startB, endB)` iff `startA < endB && endA > startB`.
 * Back-to-back windows (e.g., 10:00–11:00 and 11:00–12:00) do NOT overlap.
 */
export function doTimeRangesOverlap(
  startA: string,
  endA: string,
  startB: string,
  endB: string
): boolean {
  const aStart = parseTimeToMinutes(startA);
  const aEnd = parseTimeToMinutes(endA);
  const bStart = parseTimeToMinutes(startB);
  const bEnd = parseTimeToMinutes(endB);
  if (
    !Number.isFinite(aStart) ||
    !Number.isFinite(aEnd) ||
    !Number.isFinite(bStart) ||
    !Number.isFinite(bEnd)
  ) {
    return false;
  }
  return aStart < bEnd && aEnd > bStart;
}

export function sortBlackoutsChronologically(
  blackouts: AppointmentBlackout[]
): AppointmentBlackout[] {
  return [...blackouts].sort((a, b) => {
    const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
    if (dateCmp !== 0) return dateCmp;
    if (a.blockType !== b.blockType) {
      return a.blockType === 'FULL_DAY' ? -1 : 1;
    }
    return String(a.startTime || '').localeCompare(String(b.startTime || ''));
  });
}

export function getActiveBlackoutsForDate(
  blackouts: AppointmentBlackout[] | undefined | null,
  dateStr: string
): AppointmentBlackout[] {
  if (!Array.isArray(blackouts) || !dateStr) return [];
  return sortBlackoutsChronologically(
    blackouts.filter((b) => b && b.isActive === true && b.date === dateStr)
  );
}

export function findFullDayBlackout(
  blackouts: AppointmentBlackout[] | undefined | null,
  dateStr: string
): AppointmentBlackout | null {
  const dayRules = getActiveBlackoutsForDate(blackouts, dateStr);
  return dayRules.find((b) => b.blockType === 'FULL_DAY') || null;
}

export function formatBlackoutClosedMessage(blackout: AppointmentBlackout): string {
  const cleanReason = String(blackout.reason || '').trim();
  return cleanReason
    ? `Online booking is closed on this date. ${cleanReason}`
    : 'Online booking is closed on this date.';
}

export function formatBlackoutTimeRangeDisplay(blackout: AppointmentBlackout): string {
  if (blackout.blockType === 'FULL_DAY') return 'Full Day Closed';
  const s = blackout.startTime ? formatTime12h(blackout.startTime) : '';
  const e = blackout.endTime ? formatTime12h(blackout.endTime) : '';
  return s && e ? `${s} – ${e} IST` : 'Specific Time Range';
}

export function findOverlappingBlackout(
  existingBlackouts: AppointmentBlackout[],
  candidate: CreateAppointmentBlackoutInput
): AppointmentBlackout | null {
  const sameDay = getActiveBlackoutsForDate(existingBlackouts, candidate.date);
  for (const existing of sameDay) {
    if (existing.blockType === 'FULL_DAY' || candidate.blockType === 'FULL_DAY') {
      return existing;
    }
    if (
      existing.startTime &&
      existing.endTime &&
      candidate.startTime &&
      candidate.endTime &&
      doTimeRangesOverlap(
        candidate.startTime,
        candidate.endTime,
        existing.startTime,
        existing.endTime
      )
    ) {
      return existing;
    }
  }
  return null;
}

export function validateAppointmentBlackoutInput(
  input: CreateAppointmentBlackoutInput,
  todayIst: string,
  existingBlackouts: AppointmentBlackout[] = []
):
  | {
      ok: true;
      normalized: Omit<CreateAppointmentBlackoutInput, 'blockType'> & {
        blockType: AppointmentBlackoutBlockType;
      };
    }
  | { ok: false; message: string } {
  const date = String(input.date || '').trim();
  if (!isValidCalendarIsoDate(date)) {
    return { ok: false, message: 'Please select a valid date (YYYY-MM-DD).' };
  }
  if (todayIst && date < todayIst) {
    return { ok: false, message: 'Cannot add a block rule for a past date.' };
  }

  const blockType = normalizeBlackoutBlockType(input.blockType);
  if (!blockType) {
    return {
      ok: false,
      message: 'Invalid block type. Use "FULL_DAY", "TIME_RANGE", or "PARTIAL_DAY".',
    };
  }
  const reason = String(input.reason || '').trim().slice(0, 200);

  let startTime: string | undefined;
  let endTime: string | undefined;
  if (blockType === 'PARTIAL_DAY') {
    const normStart = normalizeTimeTo24h(String(input.startTime || '').trim());
    const normEnd = normalizeTimeTo24h(String(input.endTime || '').trim());
    if (!normStart || !normEnd) {
      return {
        ok: false,
        message: 'Start Time and End Time (HH:mm IST) are required for a specific time range block.',
      };
    }
    const startMin = parseTimeToMinutes(normStart);
    const endMin = parseTimeToMinutes(normEnd);
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
      return { ok: false, message: 'End Time must be later than Start Time (IST).' };
    }
    startTime = normStart;
    endTime = normEnd;
  }

  const normalized: Omit<CreateAppointmentBlackoutInput, 'blockType'> & {
    blockType: AppointmentBlackoutBlockType;
  } = {
    date,
    blockType,
    ...(blockType === 'PARTIAL_DAY' ? { startTime, endTime } : {}),
    ...(reason ? { reason } : {}),
  };

  const overlap = findOverlappingBlackout(existingBlackouts, normalized);
  if (overlap) {
    const conflictDesc =
      overlap.blockType === 'FULL_DAY'
        ? 'a Full Day block already exists'
        : `it overlaps with an existing block (${formatBlackoutTimeRangeDisplay(overlap)})`;
    return {
      ok: false,
      message: `Duplicate or overlapping block on ${formatIsoDateDdMmYyyy(date)}: ${conflictDesc}.`,
    };
  }

  return { ok: true, normalized };
}

/**
 * Applies active date-specific blackout rules to generated slots using exact IST
 * interval overlap math (`slotStart < blockEnd && slotEnd > blockStart`).
 * - If an active FULL_DAY blackout exists, returns `fullDayBlackout` and marks `slots` empty.
 * - Otherwise marks every overlapping slot with `isBlocked: true`, `blockedReason`,
 *   `status: 'CLOSED'`, and `availabilityReason: 'BLOCKED'`.
 */
export function filterSlotsWithBlackouts<
  T extends {
    slotStartTime: string;
    slotEndTime: string;
    status: 'AVAILABLE' | 'BOOKED' | 'PAST' | 'CLOSED';
    availabilityReason?: 'AVAILABLE' | 'SLOT_FULL' | 'DAY_FULL' | 'PAST' | 'CLOSED' | 'BLOCKED';
    isBlocked?: boolean;
    blockedReason?: string;
    unavailableReason?: string;
  },
>(
  slots: T[],
  dateStr: string,
  blackouts: AppointmentBlackout[] | undefined | null
): {
  fullDayBlackout: AppointmentBlackout | null;
  partialBlackouts: AppointmentBlackout[];
  slots: T[];
} {
  const dayRules = getActiveBlackoutsForDate(blackouts, dateStr);
  const fullDayBlackout = dayRules.find((b) => b.blockType === 'FULL_DAY') || null;
  if (fullDayBlackout) {
    return {
      fullDayBlackout,
      partialBlackouts: [],
      slots: [],
    };
  }

  const partialBlackouts = dayRules.filter(
    (b) => b.blockType === 'PARTIAL_DAY' && Boolean(b.startTime) && Boolean(b.endTime)
  );
  if (partialBlackouts.length === 0) {
    return { fullDayBlackout: null, partialBlackouts: [], slots };
  }

  const mapped = slots.map((slot) => {
    const matchingRule = partialBlackouts.find((rule) =>
      doTimeRangesOverlap(
        slot.slotStartTime,
        slot.slotEndTime,
        rule.startTime!,
        rule.endTime!
      )
    );
    if (!matchingRule) return slot;
    const reasonText = matchingRule.reason?.trim()
      ? matchingRule.reason.trim()
      : `Blocked ${formatBlackoutTimeRangeDisplay(matchingRule)}`;
    return {
      ...slot,
      status: 'CLOSED' as const,
      availabilityReason: 'BLOCKED' as const,
      isBlocked: true,
      blockedReason: reasonText,
      unavailableReason: `Blocked (${formatBlackoutTimeRangeDisplay(matchingRule)})${
        matchingRule.reason?.trim() ? ` — ${matchingRule.reason.trim()}` : ''
      }`,
    };
  });

  return {
    fullDayBlackout: null,
    partialBlackouts,
    slots: mapped,
  };
}

// ---------------------------------------------------------------------------
// Per-Service Daily Booking Limit (Atomic Counter: daily_service_counts)
// ---------------------------------------------------------------------------

export const DAILY_SERVICE_COUNTS_COLLECTION = 'daily_service_counts';
export const DAILY_LIMIT_REACHED_MESSAGE =
  'Daily booking limit reached for this service on this date.';

export interface DailyServiceCountDoc {
  date: string;
  serviceId: string;
  count: number;
  updatedAt?: string;
}

export interface ServiceDailyLimitConfig {
  isDailyLimitEnabled: boolean;
  dailyBookingLimit: number | null;
}

export interface ServiceDailyLimitStatus {
  serviceId: string;
  serviceName: string;
  date: string;
  isDailyLimitEnabled: boolean;
  isLimitActive: boolean;
  dailyBookingLimit: number | null;
  bookedCount: number;
  remaining: number | null;
  isFull: boolean;
  isLow: boolean;
}

/**
 * Builds the canonical Firestore document ID for `daily_service_counts`:
 * `${bookingDate}_${serviceId}` (sanitizing path separators if present).
 */
export function buildDailyServiceCountDocId(bookingDate: string, serviceId: string): string {
  const cleanDate = String(bookingDate || '').trim();
  const cleanSvc = String(serviceId || '').trim().replace(/[\/\s]+/g, '_');
  return `${cleanDate}_${cleanSvc}`;
}

/**
 * Normalizes a service's daily limit settings.
 * `null` or `0` means Unlimited even if the toggle is switched on.
 */
export function normalizeServiceDailyLimitConfig(
  rawEnabled: unknown,
  rawLimit: unknown
): ServiceDailyLimitConfig {
  const isDailyLimitEnabled = Boolean(rawEnabled);
  if (rawLimit === null || rawLimit === undefined || String(rawLimit).trim() === '') {
    return { isDailyLimitEnabled, dailyBookingLimit: null };
  }
  const num = Number(rawLimit);
  if (!Number.isFinite(num) || num <= 0) {
    return { isDailyLimitEnabled, dailyBookingLimit: null };
  }
  return {
    isDailyLimitEnabled,
    dailyBookingLimit: Math.max(1, Math.floor(num)),
  };
}

/**
 * Evaluates a service's remaining daily booking quota for a specific IST date.
 */
export function evaluateServiceDailyLimit(params: {
  serviceId: string;
  serviceName?: string;
  date: string;
  isDailyLimitEnabled?: boolean;
  dailyBookingLimit?: number | null;
  bookedCount: number;
}): ServiceDailyLimitStatus {
  const norm = normalizeServiceDailyLimitConfig(
    params.isDailyLimitEnabled,
    params.dailyBookingLimit
  );
  const bookedCount = Math.max(0, Math.floor(Number(params.bookedCount || 0)));
  const activeLimit =
    norm.isDailyLimitEnabled && norm.dailyBookingLimit !== null && norm.dailyBookingLimit > 0
      ? norm.dailyBookingLimit
      : null;
  if (activeLimit === null) {
    return {
      serviceId: params.serviceId,
      serviceName: String(params.serviceName || params.serviceId),
      date: params.date,
      isDailyLimitEnabled: norm.isDailyLimitEnabled,
      isLimitActive: false,
      dailyBookingLimit: null,
      bookedCount,
      remaining: null,
      isFull: false,
      isLow: false,
    };
  }
  const remaining = Math.max(0, activeLimit - bookedCount);
  return {
    serviceId: params.serviceId,
    serviceName: String(params.serviceName || params.serviceId),
    date: params.date,
    isDailyLimitEnabled: true,
    isLimitActive: true,
    dailyBookingLimit: activeLimit,
    bookedCount,
    remaining,
    isFull: remaining === 0,
    isLow: remaining >= 1 && remaining <= 3,
  };
}

export const DEFAULT_BULK_RESCHEDULE_REASON = 'Emergency closure - shifted by Admin';

export interface BulkRescheduleServiceBreakdownItem {
  serviceId: string;
  serviceName: string;
  moveCount: number;
  targetExistingCount: number;
  targetProjectedCount: number;
  isDailyLimitEnabled: boolean;
  dailyBookingLimit: number | null;
  wouldExceedLimit: boolean;
  exceedBy: number;
}

export interface BulkReschedulePreviewResponse {
  sourceDate: string;
  targetDate: string;
  totalCount: number;
  skippedInactiveCount: number;
  appointmentIds: string[];
  serviceBreakdown: BulkRescheduleServiceBreakdownItem[];
  conflicts: BulkRescheduleServiceBreakdownItem[];
  hasConflicts: boolean;
  targetIsClosed: boolean;
  targetClosedReason: string | null;
}

export interface BulkRescheduleMessageItem {
  appointmentId: string;
  customerName: string;
  mobile: string;
  serviceName: string;
  tokenNumber: string;
  slotStartTime: string;
  slotLabel: string;
  previousDate: string;
  newDate: string;
  previousDateDisplay: string;
  newDateDisplay: string;
  messageText: string;
  whatsappUrl: string;
  smsUrl: string;
}

export interface BulkRescheduleResultResponse {
  sourceDate: string;
  targetDate: string;
  sourceDateDisplay: string;
  targetDateDisplay: string;
  reason: string;
  forceOverride: boolean;
  movedCount: number;
  skippedInactiveCount: number;
  serviceBreakdown: BulkRescheduleServiceBreakdownItem[];
  notifications: BulkRescheduleMessageItem[];
  summaryText: string;
}

function formatIsoDateDdMmYyyySafe(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
}

/**
 * Formats a clean customer WhatsApp/SMS notice and safe deep-link URLs for a bulk-rescheduled booking.
 */
export function buildBulkRescheduleNotification(params: {
  appointmentId: string;
  customerName: string;
  mobile: string;
  serviceName: string;
  tokenNumber: string;
  slotStartTime: string;
  slotLabel: string;
  previousDate: string;
  newDate: string;
  reason: string;
}): BulkRescheduleMessageItem {
  const previousDateDisplay = formatIsoDateDdMmYyyySafe(params.previousDate);
  const newDateDisplay = formatIsoDateDdMmYyyySafe(params.newDate);
  const digits = String(params.mobile || '').replace(/\D/g, '');
  const clean10 = digits.length >= 10 ? digits.slice(-10) : digits;
  const cleanName = String(params.customerName || 'Customer').trim();
  const cleanReason = String(params.reason || DEFAULT_BULK_RESCHEDULE_REASON).trim();
  const messageText =
    `Dear ${cleanName}, your MUN COMPUTER appointment (${params.appointmentId}, Token ${params.tokenNumber}) ` +
    `for ${params.serviceName} scheduled on ${previousDateDisplay} (${params.slotLabel}) has been rescheduled ` +
    `to ${newDateDisplay} (${params.slotLabel}). Reason: ${cleanReason}. Thank you for your cooperation.`;
  const encoded = encodeURIComponent(messageText);
  return {
    appointmentId: params.appointmentId,
    customerName: cleanName,
    mobile: clean10 || params.mobile,
    serviceName: params.serviceName,
    tokenNumber: params.tokenNumber,
    slotStartTime: params.slotStartTime,
    slotLabel: params.slotLabel,
    previousDate: params.previousDate,
    newDate: params.newDate,
    previousDateDisplay,
    newDateDisplay,
    messageText,
    whatsappUrl: clean10.length === 10 ? `https://wa.me/91${clean10}?text=${encoded}` : '',
    smsUrl: clean10.length === 10 ? `sms:+91${clean10}?body=${encoded}` : '',
  };
}
