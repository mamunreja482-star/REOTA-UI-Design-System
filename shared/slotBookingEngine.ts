import {
  ANNAPURNA_SERVICE_CONFIG_ID,
  BundledServiceItem,
  computeAnnapurnaBundleTotals,
  createDefaultAnnapurnaServiceConfig,
  isAnnapurnaServiceCandidate,
  normalizeBundledServices,
} from './annapurnaTypes.js';
import {
  AppointmentSlotSession,
  formatSlotRange12h,
  formatTime12h,
  parseTimeToMinutes,
} from './appointmentHelpers.js';
import { formatUniversalRef } from './referenceRegistry.js';

export type ParentCaseRefPrefix = 'AT' | 'AN';

export function resolveParentCaseRefPrefix(hasAnnapurna: boolean): ParentCaseRefPrefix {
  return hasAnnapurna ? 'AN' : 'AT';
}

export const SERVICE_CONFIGS_COLLECTION = 'serviceConfigs';
export const DAILY_SLOTS_COLLECTION = 'dailySlots';
export const MAX_FAMILY_MEMBERS = 25;
export const MAX_SERVICE_DURATION_MINUTES = 480;

export type FamilyBookingMode = 'SELF_ONLY' | 'FAMILY';

/**
 * Generalized service configuration stored at `serviceConfigs/{serviceId}`.
 * Works identically for:
 * - Single / individual services (e.g. Aadhaar / Gmail Assistance): `isBundled: false`, `durationMinutes: N`
 * - Bundled services (e.g. `annapurna_yojana_case_registration`): `isBundled: true`, `bundledServices: [...]`
 */
export interface UniversalServiceConfigDoc {
  id: string;
  name: string;
  category?: string;
  isBundled: boolean;
  durationMinutes: number;
  departmentEmail?: string;
  linkedCaseTrackingRefs?: string[];
  version: number;
  updatedAt: string;
  updatedBy?: string;
  bundledServices: BundledServiceItem[];
}

export interface FamilyMemberInput {
  memberIndex: number;
  name: string;
  relation: string;
  mobile?: string;
  /** Optional per-member override; when omitted, selected primary service(s) are default-copied. */
  serviceIds?: string[];
  selectedOptionalBundleKeys?: string[];
}

export interface FamilyMemberServiceBreakdown {
  serviceId: string;
  serviceCode?: string;
  name: string;
  isBundled: boolean;
  configVersion: number;
  minutes: number;
  tasksCount: number;
  appliedBundledKeys?: string[];
  appliedBundledLabels?: string[];
}

export interface FamilyMemberBookingRecord {
  memberIndex: number;
  subCaseId: string; // e.g. MC-AT-000000001-M1 or MC-AN-000000001-M1
  name: string;
  relation: string;
  mobile?: string;
  serviceIds: string[];
  selectedOptionalBundleKeys?: string[];
  services: FamilyMemberServiceBreakdown[];
  tasksCount: number;
  durationMinutes: number;
  slotStartTime?: string;
  slotEndTime?: string;
  slotLabel?: string;
}

export interface FamilyBookingPlan {
  familyMode: FamilyBookingMode;
  familyMemberCount: number;
  /** 1 member = 1 slot; N members = N linked consecutive sub-slots */
  requiredSlots: number;
  /** Total active tasks across all members (e.g. Aadhaar 1×4=4; Annapurna 4×4=16) */
  totalSubServiceTasks: number;
  /** Sum of live minutes for all members' assigned services */
  totalDurationMinutes: number;
  /** Per-person average/primary minutes snapshot for audit-safe slips */
  appliedMinutesPerPerson: number;
  /** Map of serviceId -> live config version used */
  serviceConfigVersions: Record<string, number>;
  members: FamilyMemberBookingRecord[];
}

export interface DailySlotEntry {
  slotKey: string; // HH:mm
  slotStartTime: string; // HH:mm
  slotEndTime: string; // HH:mm
  label: string;
  session: AppointmentSlotSession;
  isBooked: boolean;
  status?: 'AVAILABLE' | 'BOOKED' | 'PAST' | 'CLOSED';
  parentCaseId?: string | null;
  subCaseId?: string | null;
  memberIndex?: number | null;
  appointmentId?: string | null;
  serviceId?: string | null;
  bookedAt?: string | null;
}

export interface DailySlotsDoc {
  date: string; // YYYY-MM-DD
  slotDurationMinutes: number;
  startTime: string;
  endTime: string;
  lunchBreakEnabled?: boolean;
  lunchStartTime?: string;
  lunchEndTime?: string;
  updatedAt: string;
  slots: DailySlotEntry[];
}

export interface ConsecutiveWindowOption {
  slotStartTime: string;
  slotEndTime: string;
  startTimeDisplay: string;
  endTimeDisplay: string;
  windowLabel: string;
  session: AppointmentSlotSession;
  requiredSlots: number;
  totalDurationMinutes: number;
  linkedSubSlots: DailySlotEntry[];
}

export interface ServiceCatalogLike {
  serviceId: string;
  serviceCode?: string;
  name: string;
  categoryName?: string;
  durationMinutes?: number;
  estimatedMinutes?: number;
}

export const FAMILY_RELATION_OPTIONS = [
  'Self',
  'Spouse',
  'Father',
  'Mother',
  'Son',
  'Daughter',
  'Brother',
  'Sister',
  'Grandfather',
  'Grandmother',
  'Other',
] as const;

export function getCurrentFinancialYearShortCodeIst(date: Date = new Date()): string {
  const istMs = date.getTime() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1; // 1..12
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;
  return `${String(startYear).slice(-2)}${String(endYear).slice(-2)}`;
}

/**
 * Formats a permanent, year-independent Universal Reference parentCaseId:
 *   - Regular appointments:  MC-AT-000000001
 *   - Annapurna Yojana case: MC-AN-000000001
 * Serial auto-expands beyond 9 digits and never resets.
 */
export function formatParentCaseId(
  sequence: number | bigint,
  prefix: ParentCaseRefPrefix = 'AT'
): string {
  return formatUniversalRef(prefix, sequence);
}

export function buildSequentialSubCaseIds(parentCaseId: string, memberCount: number): string[] {
  const count = Math.max(1, Math.min(MAX_FAMILY_MEMBERS, Math.trunc(memberCount || 1)));
  return Array.from({ length: count }, (_, idx) => `${parentCaseId}-M${idx + 1}`);
}

export function normalizeUniversalServiceConfig(
  serviceId: string,
  raw: unknown,
  fallback?: Partial<UniversalServiceConfigDoc>
): UniversalServiceConfigDoc {
  const cleanId = String(serviceId || fallback?.id || '').trim();
  const isAnnapurna =
    cleanId === ANNAPURNA_SERVICE_CONFIG_ID ||
    isAnnapurnaServiceCandidate({ serviceId: cleanId, name: fallback?.name });

  if (isAnnapurna && (!raw || typeof raw !== 'object')) {
    const def = createDefaultAnnapurnaServiceConfig();
    const activeSum = def.bundledServices
      .filter((s) => s.active !== false)
      .reduce((acc, s) => acc + s.minutes, 0);
    return {
      id: ANNAPURNA_SERVICE_CONFIG_ID,
      name: def.name,
      category: 'Annapurna Yojana',
      isBundled: true,
      durationMinutes: Math.max(1, activeSum),
      departmentEmail: def.departmentEmail,
      linkedCaseTrackingRefs: def.linkedCaseTrackingRefs || [],
      version: def.version,
      updatedAt: def.updatedAt,
      updatedBy: def.updatedBy,
      bundledServices: def.bundledServices,
    };
  }

  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawBundled = Array.isArray(obj.bundledServices) ? obj.bundledServices : undefined;
  const bundledServices = rawBundled
    ? normalizeBundledServices(rawBundled)
    : Array.isArray(fallback?.bundledServices)
      ? normalizeBundledServices(fallback!.bundledServices)
      : [];
  const isBundled =
    typeof obj.isBundled === 'boolean'
      ? obj.isBundled
      : bundledServices.length > 0 || Boolean(fallback?.isBundled) || isAnnapurna;

  const activeBundledMinutes = bundledServices
    .filter((b) => b.active !== false)
    .reduce((sum, b) => sum + Math.max(1, Math.round(b.minutes)), 0);

  const rawDuration = Number(obj.durationMinutes ?? obj.minutes ?? fallback?.durationMinutes);
  const durationMinutes = isBundled && bundledServices.length > 0
    ? Math.max(1, activeBundledMinutes || rawDuration || 10)
    : Math.max(
        1,
        Math.min(
          MAX_SERVICE_DURATION_MINUTES,
          Math.round(Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 15)
        )
      );

  const versionRaw = Number(obj.version ?? fallback?.version ?? 1);
  const version = Number.isFinite(versionRaw) && versionRaw >= 1 ? Math.trunc(versionRaw) : 1;

  let updatedAt =
    typeof fallback?.updatedAt === 'string' && fallback.updatedAt
      ? fallback.updatedAt
      : '2026-04-01T00:00:00.000Z';
  const rawUpdated = obj.updatedAt;
  if (typeof rawUpdated === 'string' && rawUpdated.trim()) {
    updatedAt = rawUpdated.trim();
  } else if (
    rawUpdated &&
    typeof rawUpdated === 'object' &&
    'toDate' in rawUpdated &&
    typeof (rawUpdated as { toDate?: () => Date }).toDate === 'function'
  ) {
    updatedAt = (rawUpdated as { toDate: () => Date }).toDate().toISOString();
  }

  return {
    id: cleanId || ANNAPURNA_SERVICE_CONFIG_ID,
    name:
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim().slice(0, 120)
        : fallback?.name || cleanId,
    category:
      typeof obj.category === 'string' && obj.category.trim()
        ? obj.category.trim().slice(0, 80)
        : fallback?.category,
    isBundled,
    durationMinutes,
    departmentEmail:
      typeof obj.departmentEmail === 'string'
        ? obj.departmentEmail.trim().slice(0, 160)
        : fallback?.departmentEmail,
    linkedCaseTrackingRefs: Array.isArray(obj.linkedCaseTrackingRefs)
      ? Array.from(
          new Set(
            obj.linkedCaseTrackingRefs
              .map((r) => String(r || '').trim().slice(0, 120))
              .filter(Boolean)
          )
        ).slice(0, 30)
      : fallback?.linkedCaseTrackingRefs,
    version,
    updatedAt,
    updatedBy:
      typeof obj.updatedBy === 'string' && obj.updatedBy.trim()
        ? obj.updatedBy.trim().slice(0, 80)
        : fallback?.updatedBy,
    bundledServices,
  };
}

export function resolveLiveServiceConfig(
  service: ServiceCatalogLike,
  configMap: Record<string, UniversalServiceConfigDoc> | Map<string, UniversalServiceConfigDoc>,
  fallbackDurationMinutes = 15
): UniversalServiceConfigDoc {
  const getDoc = (key: string): UniversalServiceConfigDoc | undefined =>
    configMap instanceof Map ? configMap.get(key) : configMap[key];

  if (isAnnapurnaServiceCandidate(service)) {
    const annDoc =
      getDoc(ANNAPURNA_SERVICE_CONFIG_ID) || getDoc(service.serviceId);
    if (annDoc) return annDoc;
    return normalizeUniversalServiceConfig(ANNAPURNA_SERVICE_CONFIG_ID, null, {
      name: service.name || 'Annapurna Yojana Case Registration',
      category: service.categoryName,
    });
  }

  const direct = getDoc(service.serviceId) || (service.serviceCode ? getDoc(service.serviceCode) : undefined);
  if (direct) return direct;

  const fallbackDur = Math.max(
    1,
    Math.min(
      MAX_SERVICE_DURATION_MINUTES,
      Math.round(
        Number(service.durationMinutes || service.estimatedMinutes || fallbackDurationMinutes || 15)
      )
    )
  );
  return {
    id: service.serviceId,
    name: service.name,
    category: service.categoryName,
    isBundled: false,
    durationMinutes: fallbackDur,
    version: 1,
    updatedAt: '2026-04-01T00:00:00.000Z',
    updatedBy: 'SYSTEM',
    bundledServices: [],
  };
}

export function sanitizeFamilyMembers(params: {
  familyMode: FamilyBookingMode;
  primaryApplicantName?: string;
  primaryMobile?: string;
  members?: FamilyMemberInput[];
}): FamilyMemberInput[] {
  const primaryName = String(params.primaryApplicantName || 'Primary Applicant').trim().slice(0, 120);
  const primaryMobile = String(params.primaryMobile || '').replace(/\D/g, '').slice(-10) || undefined;

  if (params.familyMode === 'SELF_ONLY') {
    const first = params.members?.[0];
    return [
      {
        memberIndex: 1,
        name: String(first?.name || primaryName || 'Primary Applicant').trim().slice(0, 120),
        relation: 'Self',
        mobile: first?.mobile ? String(first.mobile).replace(/\D/g, '').slice(-10) || undefined : primaryMobile,
        serviceIds: Array.isArray(first?.serviceIds) && first!.serviceIds.length > 0 ? first!.serviceIds : undefined,
        selectedOptionalBundleKeys: first?.selectedOptionalBundleKeys,
      },
    ];
  }

  const incoming = Array.isArray(params.members) ? params.members.slice(0, MAX_FAMILY_MEMBERS) : [];
  if (incoming.length === 0) {
    return [
      { memberIndex: 1, name: primaryName, relation: 'Self', mobile: primaryMobile },
      { memberIndex: 2, name: 'Family Member 2', relation: 'Spouse' },
    ];
  }
  return incoming.map((m, idx) => ({
    memberIndex: idx + 1,
    name: String(m.name || (idx === 0 ? primaryName : `Family Member ${idx + 1}`)).trim().slice(0, 120),
    relation: String(m.relation || (idx === 0 ? 'Self' : 'Other')).trim().slice(0, 40),
    mobile: m.mobile ? String(m.mobile).replace(/\D/g, '').slice(-10) || undefined : idx === 0 ? primaryMobile : undefined,
    serviceIds:
      Array.isArray(m.serviceIds) && m.serviceIds.length > 0
        ? Array.from(new Set(m.serviceIds.map((s) => String(s || '').trim()).filter(Boolean)))
        : undefined,
    selectedOptionalBundleKeys: Array.isArray(m.selectedOptionalBundleKeys)
      ? m.selectedOptionalBundleKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
      : undefined,
  }));
}

/**
 * Computes the complete family multi-slot plan from live `serviceConfigs/{serviceId}` documents.
 * Default-copies primary selected services to every member unless that member has an explicit override.
 */
export function computeFamilyBookingPlan(params: {
  familyMode: FamilyBookingMode;
  primaryApplicantName?: string;
  primaryMobile?: string;
  members?: FamilyMemberInput[];
  primaryServiceIds: string[];
  primarySelectedOptionalBundleKeys?: string[];
  servicesCatalog: ServiceCatalogLike[];
  serviceConfigs: Record<string, UniversalServiceConfigDoc> | Map<string, UniversalServiceConfigDoc>;
  fallbackDurationMinutes?: number;
  parentCaseId?: string;
}): FamilyBookingPlan {
  const sanitizedMembers = sanitizeFamilyMembers({
    familyMode: params.familyMode,
    primaryApplicantName: params.primaryApplicantName,
    primaryMobile: params.primaryMobile,
    members: params.members,
  });

  const catalogById = new Map<string, ServiceCatalogLike>();
  for (const s of params.servicesCatalog) {
    catalogById.set(s.serviceId, s);
    if (s.serviceCode) catalogById.set(s.serviceCode, s);
  }

  const subCaseIds = params.parentCaseId
    ? buildSequentialSubCaseIds(params.parentCaseId, sanitizedMembers.length)
    : sanitizedMembers.map((_, idx) => `PENDING-M${idx + 1}`);

  const serviceConfigVersions: Record<string, number> = {};
  let totalSubServiceTasks = 0;
  let totalDurationMinutes = 0;

  const memberRecords: FamilyMemberBookingRecord[] = sanitizedMembers.map((member, idx) => {
    const effectiveServiceIds =
      member.serviceIds && member.serviceIds.length > 0
        ? member.serviceIds
        : params.primaryServiceIds;

    const effectiveOptionalKeys =
      member.selectedOptionalBundleKeys !== undefined
        ? member.selectedOptionalBundleKeys
        : params.primarySelectedOptionalBundleKeys;

    const breakdowns: FamilyMemberServiceBreakdown[] = effectiveServiceIds.map((sid) => {
      const cat = catalogById.get(sid) || {
        serviceId: sid,
        name: sid === ANNAPURNA_SERVICE_CONFIG_ID ? 'Annapurna Yojana Case Registration' : sid,
      };
      const cfg = resolveLiveServiceConfig(
        cat,
        params.serviceConfigs,
        params.fallbackDurationMinutes || 15
      );
      serviceConfigVersions[cfg.id] = cfg.version;

      if (cfg.isBundled && cfg.bundledServices.length > 0) {
        const calc = computeAnnapurnaBundleTotals({
          config: {
            id: ANNAPURNA_SERVICE_CONFIG_ID,
            name: cfg.name,
            departmentEmail: '',
            version: cfg.version,
            updatedAt: cfg.updatedAt,
            bundledServices: cfg.bundledServices,
          },
          familyMemberCount: 1,
          selectedOptionalKeys: effectiveOptionalKeys,
          baseSlotMinutes: Math.max(1, params.fallbackDurationMinutes || 15),
        });
        return {
          serviceId: cat.serviceId,
          serviceCode: cat.serviceCode,
          name: cfg.name || cat.name,
          isBundled: true,
          configVersion: cfg.version,
          minutes: calc.minutesPerPerson,
          tasksCount: calc.appliedServices.length,
          appliedBundledKeys: calc.appliedServices.map((a) => a.key),
          appliedBundledLabels: calc.appliedServices.map((a) => a.label),
        };
      }

      return {
        serviceId: cat.serviceId,
        serviceCode: cat.serviceCode,
        name: cfg.name || cat.name,
        isBundled: false,
        configVersion: cfg.version,
        minutes: cfg.durationMinutes,
        tasksCount: 1,
      };
    });

    const memberTasks = breakdowns.reduce((s, b) => s + b.tasksCount, 0);
    const memberMinutes = breakdowns.reduce((s, b) => s + b.minutes, 0);
    totalSubServiceTasks += memberTasks;
    totalDurationMinutes += memberMinutes;

    return {
      memberIndex: idx + 1,
      subCaseId: subCaseIds[idx],
      name: member.name,
      relation: member.relation,
      ...(member.mobile ? { mobile: member.mobile } : {}),
      serviceIds: effectiveServiceIds,
      ...(effectiveOptionalKeys ? { selectedOptionalBundleKeys: effectiveOptionalKeys } : {}),
      services: breakdowns,
      tasksCount: memberTasks,
      durationMinutes: memberMinutes,
    };
  });

  const familyMemberCount = memberRecords.length;
  const requiredSlots = familyMemberCount; // 1 member = 1 slot; N members = N linked consecutive sub-slots
  const appliedMinutesPerPerson =
    memberRecords[0]?.durationMinutes ??
    (familyMemberCount > 0 ? Math.round(totalDurationMinutes / familyMemberCount) : 0);

  return {
    familyMode: familyMemberCount > 1 ? 'FAMILY' : params.familyMode,
    familyMemberCount,
    requiredSlots,
    totalSubServiceTasks,
    totalDurationMinutes,
    appliedMinutesPerPerson,
    serviceConfigVersions,
    members: memberRecords,
  };
}

/**
 * STRICT consecutive sub-slot filter.
 * When `requiredSlots` = N, ONLY returns start times where N back-to-back sub-slots exist,
 * have NO time gap (so it never jumps across a lunch break!), and EVERY sub-slot is `!isBooked`
 * (and status is neither 'PAST' nor 'CLOSED').
 */
export function filterConsecutiveAvailableWindows(params: {
  slots: DailySlotEntry[];
  requiredSlots: number;
  totalDurationMinutes?: number;
}): ConsecutiveWindowOption[] {
  const n = Math.max(1, Math.min(MAX_FAMILY_MEMBERS, Math.trunc(params.requiredSlots || 1)));
  const sorted = [...(params.slots || [])].sort(
    (a, b) => parseTimeToMinutes(a.slotStartTime) - parseTimeToMinutes(b.slotStartTime)
  );
  const windows: ConsecutiveWindowOption[] = [];

  for (let i = 0; i <= sorted.length - n; i += 1) {
    const slice = sorted.slice(i, i + n);
    let valid = true;

    for (let k = 0; k < slice.length; k += 1) {
      const slot = slice[k];
      if (!slot || slot.isBooked || slot.status === 'BOOKED' || slot.status === 'PAST' || slot.status === 'CLOSED') {
        valid = false;
        break;
      }
      if (k > 0) {
        const prevEnd = parseTimeToMinutes(slice[k - 1].slotEndTime);
        const curStart = parseTimeToMinutes(slot.slotStartTime);
        if (!Number.isFinite(prevEnd) || !Number.isFinite(curStart) || prevEnd !== curStart) {
          // Non-contiguous gap (e.g., lunch break boundary) -> cannot merge
          valid = false;
          break;
        }
      }
    }

    if (!valid) continue;

    const first = slice[0];
    const last = slice[slice.length - 1];
    const windowDuration = slice.reduce((sum, s) => {
      const diff = parseTimeToMinutes(s.slotEndTime) - parseTimeToMinutes(s.slotStartTime);
      return sum + (Number.isFinite(diff) && diff > 0 ? diff : 0);
    }, 0);
    const totalMinutes =
      typeof params.totalDurationMinutes === 'number' && params.totalDurationMinutes > 0
        ? Math.round(params.totalDurationMinutes)
        : windowDuration;

    windows.push({
      slotStartTime: first.slotStartTime,
      slotEndTime: last.slotEndTime,
      startTimeDisplay: formatTime12h(first.slotStartTime),
      endTimeDisplay: formatTime12h(last.slotEndTime),
      windowLabel: formatSlotRange12h(first.slotStartTime, last.slotEndTime),
      session: first.session,
      requiredSlots: n,
      totalDurationMinutes: totalMinutes,
      linkedSubSlots: slice,
    });
  }

  return windows;
}

export function validateServiceConfigUpdatePayload(
  serviceId: string,
  input: unknown
): {
  ok: boolean;
  error?: string;
  doc?: Omit<UniversalServiceConfigDoc, 'version' | 'updatedAt' | 'updatedBy'>;
} {
  if (!serviceId || !/^[A-Za-z0-9_-]{2,80}$/.test(serviceId.trim())) {
    return { ok: false, error: 'Valid serviceId is required.' };
  }
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Request payload must be an object.' };
  }
  const obj = input as Record<string, unknown>;
  const name = String(obj.name || serviceId).trim().slice(0, 120);
  if (name.length < 2) {
    return { ok: false, error: 'Service name must be at least 2 characters.' };
  }
  const isBundled = Boolean(obj.isBundled) || Array.isArray(obj.bundledServices);
  const bundledServices = Array.isArray(obj.bundledServices)
    ? normalizeBundledServices(obj.bundledServices)
    : [];
  const durationMinutes = Math.round(Number(obj.durationMinutes ?? obj.minutes));
  if (!isBundled && (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > MAX_SERVICE_DURATION_MINUTES)) {
    return {
      ok: false,
      error: `durationMinutes must be a whole number between 1 and ${MAX_SERVICE_DURATION_MINUTES}.`,
    };
  }
  const activeSum = bundledServices
    .filter((b) => b.active !== false)
    .reduce((sum, b) => sum + b.minutes, 0);
  const finalMinutes = isBundled
    ? Math.max(1, activeSum || durationMinutes || 10)
    : durationMinutes;

  const departmentEmail = String(obj.departmentEmail ?? '').trim().slice(0, 160);
  if (departmentEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(departmentEmail)) {
    return { ok: false, error: 'Please provide a valid department email address.' };
  }
  const linkedCaseTrackingRefs = Array.isArray(obj.linkedCaseTrackingRefs)
    ? Array.from(
        new Set(
          obj.linkedCaseTrackingRefs
            .map((r) => String(r || '').trim().slice(0, 120))
            .filter(Boolean)
        )
      ).slice(0, 30)
    : [];

  return {
    ok: true,
    doc: {
      id: serviceId.trim(),
      name,
      category: typeof obj.category === 'string' ? obj.category.trim().slice(0, 80) : undefined,
      isBundled,
      durationMinutes: finalMinutes,
      departmentEmail,
      linkedCaseTrackingRefs,
      bundledServices,
    },
  };
}

export function validateFamilyBookingPlanAgainstClient(params: {
  expected: FamilyBookingPlan;
  clientTotalDurationMinutes?: unknown;
  clientTotalSubServiceTasks?: unknown;
  clientRequiredSlots?: unknown;
  clientServiceConfigVersions?: unknown;
}): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (
    params.clientTotalDurationMinutes !== undefined &&
    params.clientTotalDurationMinutes !== null &&
    params.clientTotalDurationMinutes !== ''
  ) {
    const val = Math.round(Number(params.clientTotalDurationMinutes));
    if (!Number.isFinite(val) || val !== params.expected.totalDurationMinutes) {
      errors.push(
        `totalDurationMinutes mismatch: received ${String(params.clientTotalDurationMinutes)}, expected ${params.expected.totalDurationMinutes}.`
      );
    }
  }
  if (
    params.clientTotalSubServiceTasks !== undefined &&
    params.clientTotalSubServiceTasks !== null &&
    params.clientTotalSubServiceTasks !== ''
  ) {
    const val = Math.trunc(Number(params.clientTotalSubServiceTasks));
    if (!Number.isFinite(val) || val !== params.expected.totalSubServiceTasks) {
      errors.push(
        `totalSubServiceTasks mismatch: received ${String(params.clientTotalSubServiceTasks)}, expected ${params.expected.totalSubServiceTasks}.`
      );
    }
  }
  if (
    params.clientRequiredSlots !== undefined &&
    params.clientRequiredSlots !== null &&
    params.clientRequiredSlots !== ''
  ) {
    const val = Math.trunc(Number(params.clientRequiredSlots));
    if (!Number.isFinite(val) || val !== params.expected.requiredSlots) {
      errors.push(
        `requiredSlots mismatch: received ${String(params.clientRequiredSlots)}, expected ${params.expected.requiredSlots}.`
      );
    }
  }
  if (
    params.clientServiceConfigVersions &&
    typeof params.clientServiceConfigVersions === 'object'
  ) {
    const submitted = params.clientServiceConfigVersions as Record<string, unknown>;
    for (const [sid, expectedVer] of Object.entries(params.expected.serviceConfigVersions)) {
      if (submitted[sid] !== undefined && Number(submitted[sid]) !== expectedVer) {
        errors.push(
          `configVersion mismatch for ${sid}: received ${String(submitted[sid])}, live version is ${expectedVer}.`
        );
      }
    }
  }
  return { ok: errors.length === 0, errors };
}
