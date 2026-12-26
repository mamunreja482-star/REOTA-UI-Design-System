import { normalizeIndianMobile10 } from '../shared/appointmentOtpState.js';
import { deriveCustomerReferenceNo } from '../shared/referenceRegistry.js';
import crypto from 'node:crypto';
import { Express, Request, Response } from 'express';
import QRCode from 'qrcode';
import { SecurityStore } from './securityStore.js';
import { Phase03Store } from './phase03Store.js';
import { ErpStore } from './erpStore.js';
import type { AnnapurnaStore } from './annapurnaStore.js';
import {
  ANNAPURNA_REQUIRED_DOCUMENTS,
  ANNAPURNA_SERVICE_CONFIG_ID,
  AnnapurnaServiceConfigDoc,
  SERVICE_CONFIGS_COLLECTION,
  clampFamilyMemberCount,
  computeAnnapurnaBundleTotals,
  computeBookingFeeBreakdown,
  createDefaultAnnapurnaServiceConfig,
  isAnnapurnaServiceCandidate,
  normalizeAnnapurnaServiceConfig,
  validateAnnapurnaBookingTotals,
} from '../shared/annapurnaTypes.js';
import {
  collectRequiredDocumentsSnapshot,
  normalizeRequiredDocuments,
  resolveAppointmentRequiredDocuments,
} from '../shared/requiredDocuments.js';
import {
  AppointmentRecord,
  AppointmentSettings,
  AppointmentSlotInfo,
  AppointmentStatus,
} from './erpTypes.js';
import { ModuleKey, PermissionType, ServerUser } from './types.js';
import {
  generateNumericOtp,
  generateToken,
  hmacOtp,
  sanitizeText,
  sha256,
  verifyTimingSafeHex,
} from './crypto.js';
import {
  isFast2SmsConfigured,
  resolveFast2SmsTemplateId,
  sendFast2SmsOtp,
} from './fast2smsService.js';
import { enqueueSmsOutboxRecord } from './smsOutbox.js';
import {
  assertRequiredAdminFirestoreWrite,
  buildAuthoritativeAuthPersistenceError,
  deleteAppointmentBlackoutFromFirebase,
  fetchAppointmentBlackoutsForDateFromFirebase,
  FirestorePersistenceError,
  getFirebaseAdminFirestore,
  hydrateAppointmentBlackoutsFromFirebase,
  hydratePhase03IntegrationsFromFirebase,
  isAuthoritativeFirestoreRequired,
  isTestRuntimeWithoutEmulator,
  sanitizeKey,
  stripUndefinedDeep,
  syncAppointmentBlackoutToFirebase,
  syncAppointmentSettingsToFirebase,
  syncAppointmentToFirebase,
  syncNotificationToFirebase,
} from './firebaseAdminDb.js';
import {
  sanitizeAppointmentForFirestore,
  sanitizeAuditHistoryEntry,
} from '../shared/firestoreSanitize.js';
import {
  commitDirectOpsAtomic,
  hasContextDurableOrUncertainWrites,
  isFirestoreTimeoutError,
  operationContextStorage,
  runCoordinatorProtectedDirectWrite,
} from './firestoreRepo.js';
import { getClientIp } from './clientIp.js';
import {
  applyRateLimitHeaders,
  evaluateRequestRateLimit,
  formatRateLimitUnavailableMessage,
  resolveRateLimitPolicies,
  type RateLimitBackend,
} from './rateLimiter.js';
import { assertValidPdfBuffer } from './reports/pdfExportService.js';
import {
  buildAppointmentQrUrl,
  resolveConfiguredAppBaseUrl,
} from '../shared/appointmentQr.js';
import {
  AppointmentBlackout,
  AppointmentHolidayRecord,
  AppointmentServiceItem,
  APPOINTMENT_BLACKOUTS_COLLECTION,
  DEFAULT_LUNCH_END_TIME,
  DEFAULT_LUNCH_START_TIME,
  DEFAULT_OFFICE_END_TIME,
  DEFAULT_OFFICE_START_TIME,
  DEFAULT_SLOT_DURATION_MINUTES,
  DEFAULT_SLOT_SESSION_TTL_MS,
  DEFAULT_TRACKING_TOKEN_TTL_DAYS,
  PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
  ServiceAppointmentSetting,
  buildBulkRescheduleNotification,
  BulkReschedulePreviewResponse,
  BulkRescheduleResultResponse,
  BulkRescheduleServiceBreakdownItem,
  DAILY_LIMIT_REACHED_MESSAGE,
  DAILY_SERVICE_COUNTS_COLLECTION,
  DEFAULT_BULK_RESCHEDULE_REASON,
  ServiceDailyLimitStatus,
  SlotAllocation,
  buildContiguousSlotAllocations,
  buildDailyServiceCountDocId,
  evaluateServiceDailyLimit,
  isValidCalendarIsoDate,
  normalizeServiceDailyLimitConfig,
  calculateCapacityUnits,
  calculateDayBookedUnits,
  deriveReservedSlots,
  filterSlotsWithBlackouts,
  formatBlackoutClosedMessage,
  formatCapacityConflictMessage,
  formatDateTime12hIST,
  formatMinutesToHHMM,
  formatSlotRange12h,
  formatTime12h,
  generateOperatingDaySlots,
  getActiveBlackoutsForDate,
  getAppointmentCapacityUnits,
  getAppointmentSlotAllocations,
  MANDATORY_EARLY_ARRIVAL_NOTICE,
  normalizeBlackoutBlockType,
  normalizeTimeTo24h,
  parseTimeToMinutes,
  resolveBaseSlotMinutes,
  sortBlackoutsChronologically,
  validateAppointmentBlackoutInput,
  resolveDailyCapSlotPlan,
  resolveMaxServicesPerAppointment,
  resolvePublicSlotsRequireOtp,
  resolveServiceDurationMinutes,
  resolveSlotCapMode,
  synthesizeAppointmentServiceItems,
  validateAppointmentSlotSelection,
} from '../shared/appointmentHelpers.js';

const MUN_SLIP_COMPANY_NAME = 'MUN COMPUTER';
const MUN_SLIP_FULL_ADDRESS =
  'Village Mamudpur (Chowmatha More), P.O. Juginda, P.S. Domkal, Murshidabad, West Bengal, India, PIN 742406';
const MUN_SLIP_MOBILE = '+91 8101352105';
const MUN_SLIP_EMAIL = 'MUNCOMPUTER2019@GMAIL.COM';
import {
  AppointmentPhase1Store,
  SlotCapacityConflictError,
  buildAuditSnapshot,
  canonicalizeBookingBodyHash,
  isValidIdempotencyKey,
  sanitizePublicAppointment,
} from './appointmentPhase1Store.js';

interface AuthedRequest extends Request {
  authUser?: ServerUser;
}

interface PublicOtpChallengeRecord {
  challengeId: string;
  mobile: string;
  bookingSessionId: string;
  otpHash: string;
  salt: string;
  attempts: number;
  maxAttempts: number;
  verified: boolean;
  consumed: boolean;
  createdAtMs: number;
  expiresAtMs: number;
}

interface VerifiedBookingTokenRecord {
  tokenHash: string;
  mobile: string;
  bookingSessionId: string;
  challengeId: string;
  verifiedAt: string;
  expiresAtMs: number;
  consumed: boolean;
}

const INACTIVE_SLOT_STATUSES = new Set<AppointmentStatus>(['Cancelled', 'Rescheduled']);
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 45 * 1000;
const OTP_MAX_ATTEMPTS = 3;
const BOOKING_TOKEN_TTL_MS = 15 * 60 * 1000;
const MOBILE_SEND_WINDOW_MS = 10 * 60 * 1000;
const MOBILE_MAX_SENDS_PER_WINDOW = 5;

function ok(res: Response, data: unknown, message = 'OK', status = 200) {
  return res.status(status).json({
    success: true,
    message,
    data,
    meta: { timestamp: new Date().toISOString() },
  });
}

function fail(
  res: Response,
  message: string,
  status = 400,
  data: unknown = null
) {
  return res.status(status).json({
    success: false,
    message,
    data,
    meta: { timestamp: new Date().toISOString() },
  });
}

function failOtp(
  res: Response,
  status: number,
  code: string,
  field: string | null,
  step: number,
  message: string,
  data: unknown = null
) {
  return res.status(status).json({
    success: false,
    message,
    data,
    error: { code, field, step, message },
    meta: { timestamp: new Date().toISOString() },
  });
}

export function normalizeAppointmentMobile(raw: unknown): {
  valid: boolean;
  mobile: string;
  message?: string;
} {
  const cleaned = String(raw ?? '').replace(/\D/g, '');
  let normalized = cleaned;
  if (normalized.length === 12 && normalized.startsWith('91')) {
    normalized = normalized.slice(2);
  } else if (normalized.length === 11 && normalized.startsWith('0')) {
    normalized = normalized.slice(1);
  }
  if (!/^[6-9]\d{9}$/.test(normalized)) {
    return {
      valid: false,
      mobile: normalized.slice(-10),
      message: 'Enter a valid 10-digit Indian mobile number starting with 6-9.',
    };
  }
  return { valid: true, mobile: normalized };
}

function maskMobile(mobile: string): string {
  if (mobile.length < 4) return '******';
  return `${mobile.slice(0, 2)}XXXXXX${mobile.slice(-2)}`;
}

function maskCustomerName(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'Applicant';
  return parts
    .map((part) => {
      if (part.length <= 1) return '*';
      if (part.length === 2) return `${part[0]}*`;
      return `${part[0]}${'*'.repeat(Math.min(4, part.length - 1))}`;
    })
    .join(' ');
}

export function getTodayIstDate(now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback below
  }
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

export function getCurrentIstMinutes(now = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    let h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    if (h === 24) h = 0;
    return h * 60 + m;
  } catch {
    const ist = new Date(now.getTime() + 330 * 60 * 1000);
    return ist.getUTCHours() * 60 + ist.getUTCMinutes();
  }
}

export function addDaysIstDate(dateStr: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return dateStr;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return d.toISOString().slice(0, 10);
}

export function getDayOfWeekIst(dateStr: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return -1;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
}

function isValidIsoDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

function parseHhMmToMinutes(hhmm: string): number {
  const normalized = normalizeTimeTo24h(hhmm);
  if (!normalized) return -1;
  const [hhStr, mmStr] = normalized.split(':');
  return Number(hhStr) * 60 + Number(mmStr);
}

function formatMinutesToHhMm(totalMins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, totalMins));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatSlotLabel(start: string, end: string): string {
  return formatSlotRange12h(start, end);
}

function resolveRecordReservedSlots(record: AppointmentRecord, fallbackBaseMinutes?: number): string[] {
  const units = Math.max(1, getAppointmentCapacityUnits(record) || Number(record.totalCapacityUnits || 1));
  if (Array.isArray(record.reservedSlots) && record.reservedSlots.length > 0) {
    const normalized = record.reservedSlots
      .map((s) => normalizeTimeTo24h(String(s || '')))
      .filter((s): s is string => Boolean(s));
    const unique = Array.from(new Set(normalized));
    if (unique.length === units) return unique;
  }
  const inferredBase =
    fallbackBaseMinutes ||
    (record.totalDurationMinutes && units > 0
      ? Math.max(5, Math.round(Number(record.totalDurationMinutes) / units))
      : DEFAULT_SLOT_DURATION_MINUTES);
  return deriveReservedSlots(getAppointmentSlotAllocations(record, inferredBase));
}

function sanitizeAppointmentForResponse(record: AppointmentRecord) {
  const { trackingTokenHash: _omit, ...safe } = record;
  const serviceItems = synthesizeAppointmentServiceItems(safe);
  const totalServices = Number(safe.totalServices ?? serviceItems.length);
  const totalFee = Number(
    safe.totalFee ??
      safe.estimatedCharge ??
      serviceItems.reduce((sum, item) => sum + Number(item.feeSnapshot || 0), 0)
  );
  const bundleFee = Number(safe.bundleFee ?? 0);
  const serviceFee = Number(
    safe.serviceFee ?? Math.max(0, Math.round((totalFee - bundleFee) * 100) / 100)
  );
  const totalDurationMinutes = Number(
    safe.totalDurationMinutes ??
      safe.slotDurationMinutes ??
      serviceItems.reduce((sum, item) => sum + Number(item.durationSnapshot || 15), 0)
  );
  const totalCapacityUnits = Number(
    safe.totalCapacityUnits ??
      Math.max(1, serviceItems.reduce((sum, item) => sum + Number(item.capacityUnits || 1), 0))
  );
  const reservedSlots = resolveRecordReservedSlots(record);
  return {
    ...safe,
    serviceItems,
    services: serviceItems,
    totalServices,
    serviceFee,
    bundleFee,
    totalFee,
    totalDurationMinutes,
    totalCapacityUnits,
    totalUnits: totalCapacityUnits,
    reservedSlots,
    slotStartTimeDisplay: formatTime12h(safe.slotStartTime),
    slotEndTimeDisplay: formatTime12h(safe.slotEndTime),
    slotLabelDisplay: formatSlotRange12h(safe.slotStartTime, safe.slotEndTime),
  };
}

function formatDateDdMmYyyy(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : isoDate;
}

function getCustomerReferenceNo(customer: { customerId: string; referenceNo?: string }): string {
  return (
    customer.referenceNo?.trim() ||
    deriveCustomerReferenceNo(customer.customerId)
  );
}

function resolveLinkedCustomer(
  erp: ErpStore,
  params: { existingCustomerId?: string; referenceNumber?: string; mobile?: string }
) {
  const cleanCid = String(params.existingCustomerId || '').trim().toUpperCase();
  const cleanRef = String(params.referenceNumber || '').trim().toUpperCase();
  const cleanMob = normalizeAppointmentMobile(params.mobile || '').mobile;

  if (cleanCid) {
    const byId = erp.customers.find(
      (c) => !c.deletedAt && c.customerId.toUpperCase() === cleanCid
    );
    if (byId) return byId;
  }
  if (cleanRef) {
    const byRef = erp.customers.find(
      (c) => !c.deletedAt && getCustomerReferenceNo(c).toUpperCase() === cleanRef
    );
    if (byRef) return byRef;
  }
  if (cleanMob && cleanMob.length === 10) {
    const byMob = erp.customers.find(
      (c) => !c.deletedAt && c.mobile.slice(-10) === cleanMob
    );
    if (byMob) return byMob;
  }
  return undefined;
}

function findDuplicateActiveAppointment(
  erp: ErpStore,
  params: {
    mobile: string;
    serviceId: string;
    appointmentDate: string;
    excludeAppointmentId?: string;
  }
) {
  return erp.appointments.find((a) => {
    if (a.appointmentId === params.excludeAppointmentId) return false;
    if (a.mobile !== params.mobile || a.appointmentDate !== params.appointmentDate) return false;
    if (INACTIVE_SLOT_STATUSES.has(a.status) || a.status === 'Completed' || a.status === 'No Show') {
      return false;
    }
    if (a.serviceId === params.serviceId) return true;
    return (
      Array.isArray(a.serviceItems) &&
      a.serviceItems.some((item) => item.serviceId === params.serviceId && item.serviceStatus !== 'Cancelled')
    );
  });
}

function formatDateSlashDdMmYyyy(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoDate || '');
}

function buildConfirmationSlip(
  record: AppointmentRecord,
  p3: Phase03Store
) {
  const cp = p3.companyProfile;
  const serviceItems = synthesizeAppointmentServiceItems(record);
  const totalServices = Number(record.totalServices ?? serviceItems.length);
  const totalFee = Number(
    record.totalFee ??
      record.estimatedCharge ??
      serviceItems.reduce((sum, item) => sum + Number(item.feeSnapshot || 0), 0)
  );
  const bundleFee = Number(record.bundleFee ?? 0);
  const serviceFee = Number(
    record.serviceFee ?? Math.max(0, Math.round((totalFee - bundleFee) * 100) / 100)
  );
  const totalDurationMinutes = Number(
    record.totalDurationMinutes ??
      record.slotDurationMinutes ??
      serviceItems.reduce((sum, item) => sum + Number(item.durationSnapshot || 15), 0)
  );
  const totalCapacityUnits = Number(
    record.totalCapacityUnits ??
      Math.max(1, serviceItems.reduce((sum, item) => sum + Number(item.capacityUnits || 1), 0))
  );
  const financialYear =
    record.financialYear || p3.docSequence.getCurrentFinancialYear();

  return {
    appointmentId: record.appointmentId,
    financialYear,
    tokenNumber: record.tokenNumber,
    status: record.status,
    completedAt: record.completedAt || null,
    completedBy: record.completedBy || null,
    confirmationMode: record.confirmationMode,
    bookingSource: record.bookingSource,
    appointmentDate: record.appointmentDate,
    appointmentDateDisplay: formatDateDdMmYyyy(record.appointmentDate),
    slotStartTime: record.slotStartTime,
    slotEndTime: record.slotEndTime,
    slotStartTimeDisplay: formatTime12h(record.slotStartTime),
    slotEndTimeDisplay: formatTime12h(record.slotEndTime),
    appointmentTimeDisplay: `${formatTime12h(record.slotStartTime)} IST`,
    slotRangeIst: `${formatSlotRange12h(record.slotStartTime, record.slotEndTime)} IST`,
    slotLabel: formatSlotRange12h(record.slotStartTime, record.slotEndTime),
    slotDurationMinutes: totalDurationMinutes,
    serviceCode: record.serviceCode,
    serviceName: record.serviceName,
    categoryName: record.categoryName,
    estimatedCharge: totalFee,
    serviceItems,
    services: serviceItems,
    totalServices,
    serviceFee,
    bundleFee,
    totalFee,
    totalDurationMinutes,
    totalCapacityUnits,
    totalUnits: totalCapacityUnits,
    reservedSlots: resolveRecordReservedSlots(record),
    ...(record.configVersion !== undefined ? { configVersion: record.configVersion } : {}),
    ...(Array.isArray(record.appliedServices) ? { appliedServices: record.appliedServices } : {}),
    ...(record.appliedMinutesPerPerson !== undefined
      ? { appliedMinutesPerPerson: record.appliedMinutesPerPerson }
      : {}),
    ...(record.familyMemberCount !== undefined
      ? { familyMemberCount: record.familyMemberCount }
      : {}),
    ...(record.totalMinutes !== undefined ? { totalMinutes: record.totalMinutes } : {}),
    ...(record.totalSlots !== undefined ? { totalSlots: record.totalSlots } : {}),
    ...(record.totalTasks !== undefined ? { totalTasks: record.totalTasks } : {}),
    ...(record.parentCaseId ? { parentCaseId: record.parentCaseId } : {}),
    ...(Array.isArray(record.subCaseIds) ? { subCaseIds: record.subCaseIds } : {}),
    ...(record.familyMode ? { familyMode: record.familyMode } : {}),
    ...(Array.isArray(record.familyMembers) ? { familyMembers: record.familyMembers } : {}),
    ...(record.requiredSlots !== undefined ? { requiredSlots: record.requiredSlots } : {}),
    ...(record.totalSubServiceTasks !== undefined
      ? { totalSubServiceTasks: record.totalSubServiceTasks }
      : {}),
    ...(record.serviceConfigVersions ? { serviceConfigVersions: record.serviceConfigVersions } : {}),
    pastSlotOverride: Boolean(record.pastSlotOverride),
    pastSlotOverrideReason: record.pastSlotOverrideReason || null,
    overrideLabel: record.overrideLabel || (record.pastSlotOverride ? 'Admin Override / Past Slot' : record.capacityOverride ? 'Admin Override' : null),
    previousBookingDate: record.previousBookingDate || record.rescheduledFromDate || null,
    rescheduledFromDate: record.rescheduledFromDate || record.previousBookingDate || null,
    rescheduledFromSlot: record.rescheduledFromSlot || null,
    isRescheduled: Boolean(record.isRescheduled || record.previousBookingDate || record.rescheduledFromDate),
    rescheduleReason: record.rescheduleReason || null,
    customerName: record.customerName,
    fatherOrHusbandName: record.fatherOrHusbandName || '',
    mobile: record.mobile,
    existingCustomerId: record.existingCustomerId || '',
    referenceNumber: record.referenceNumber || '',
    remarks: record.remarks || '',
    assignedCounterCode: record.assignedCounterCode || 'Counter Allocation at Desk',
    assignedStaffName: record.assignedStaffName || 'Assigned at Check-In',
    qrPayload: buildAppointmentQrUrl({
      appUrl: resolveConfiguredAppBaseUrl(),
      appointmentId: record.appointmentId,
    }),
    bookedAt: record.createdAt,
    auditHistory: Array.isArray(record.auditHistory)
      ? record.auditHistory.map((ev) => ({
          action: ev.action,
          actorUserId: ev.actorUserId,
          actorRole: ev.actorRole,
          reason: ev.reason,
          notes: ev.notes,
          at: ev.at,
        }))
      : [],
    company: {
      companyName: MUN_SLIP_COMPANY_NAME,
      fullAddress: MUN_SLIP_FULL_ADDRESS,
      mobile: MUN_SLIP_MOBILE,
      whatsapp: cp.whatsapp || MUN_SLIP_MOBILE,
      email: MUN_SLIP_EMAIL,
      website: cp.website,
      logoUrl: cp.logoUrl,
      stampUrl: cp.stampUrl,
      signatureUrl: cp.signatureUrl,
    },
    instructions: [
      MANDATORY_EARLY_ARRIVAL_NOTICE,
      'Carry original identity proof and supporting service documents.',
      `Present Appointment ID (${record.appointmentId}) or Token (${record.tokenNumber}) at the MUN COMPUTER counter.`,
    ],
    ...(Array.isArray(record.requiredDocuments)
      ? { requiredDocuments: normalizeRequiredDocuments(record.requiredDocuments, { skipDisabled: true }) }
      : (Array.isArray(record.appliedServices) && record.appliedServices.length > 0) ||
          serviceItems.some((item) =>
            isAnnapurnaServiceCandidate({
              serviceId: item.serviceId,
              serviceCode: item.serviceCode,
              name: item.serviceName,
            })
          )
        ? {
            requiredDocuments: resolveAppointmentRequiredDocuments({
              serviceRefs: serviceItems.map((item) => ({
                serviceId: item.serviceId,
                serviceCode: item.serviceCode,
                name: item.serviceName,
              })),
              includeAnnapurnaDocs: true,
            }),
          }
        : {}),
  };
}

function buildPublicConfirmationSlip(
  record: AppointmentRecord,
  p3: Phase03Store,
  options?: { revealVerifiedFields?: boolean }
) {
  const full = buildConfirmationSlip(record, p3);
  const reveal = Boolean(options?.revealVerifiedFields);
  return {
    appointmentId: full.appointmentId,
    financialYear: full.financialYear,
    tokenNumber: full.tokenNumber,
    status: full.status,
    completedAt: full.completedAt || null,
    confirmationMode: full.confirmationMode,
    bookingSource: full.bookingSource,
    appointmentDate: full.appointmentDate,
    appointmentDateDisplay: full.appointmentDateDisplay,
    slotStartTime: full.slotStartTime,
    slotEndTime: full.slotEndTime,
    slotStartTimeDisplay: full.slotStartTimeDisplay,
    slotEndTimeDisplay: full.slotEndTimeDisplay,
    appointmentTimeDisplay: full.appointmentTimeDisplay,
    slotRangeIst: full.slotRangeIst,
    slotLabel: full.slotLabel,
    slotDurationMinutes: full.slotDurationMinutes,
    serviceCode: full.serviceCode,
    serviceName: full.serviceName,
    categoryName: full.categoryName,
    estimatedCharge: full.estimatedCharge,
    serviceItems: full.serviceItems,
    services: full.serviceItems,
    totalServices: full.totalServices,
    serviceFee: full.serviceFee,
    bundleFee: full.bundleFee,
    totalFee: full.totalFee,
    totalDurationMinutes: full.totalDurationMinutes,
    totalCapacityUnits: full.totalCapacityUnits,
    totalUnits: full.totalCapacityUnits,
    reservedSlots: full.reservedSlots,
    ...(record.configVersion !== undefined ? { configVersion: record.configVersion } : {}),
    ...(Array.isArray(record.appliedServices) ? { appliedServices: record.appliedServices } : {}),
    ...(record.appliedMinutesPerPerson !== undefined
      ? { appliedMinutesPerPerson: record.appliedMinutesPerPerson }
      : {}),
    ...(record.familyMemberCount !== undefined
      ? { familyMemberCount: record.familyMemberCount }
      : {}),
    ...(record.totalMinutes !== undefined ? { totalMinutes: record.totalMinutes } : {}),
    ...(record.totalSlots !== undefined ? { totalSlots: record.totalSlots } : {}),
    ...(record.totalTasks !== undefined ? { totalTasks: record.totalTasks } : {}),
    ...(record.parentCaseId ? { parentCaseId: record.parentCaseId } : {}),
    ...(Array.isArray(record.subCaseIds) ? { subCaseIds: record.subCaseIds } : {}),
    ...(record.familyMode ? { familyMode: record.familyMode } : {}),
    ...(Array.isArray(record.familyMembers) ? { familyMembers: record.familyMembers } : {}),
    ...(record.requiredSlots !== undefined ? { requiredSlots: record.requiredSlots } : {}),
    ...(record.totalSubServiceTasks !== undefined
      ? { totalSubServiceTasks: record.totalSubServiceTasks }
      : {}),
    ...(record.serviceConfigVersions ? { serviceConfigVersions: record.serviceConfigVersions } : {}),
    customerName: full.customerName,
    mobile: reveal ? record.mobile : maskMobile(record.mobile),
    mobileMasked: maskMobile(record.mobile),
    existingCustomerId: reveal ? full.existingCustomerId : '',
    referenceNumber: reveal ? full.referenceNumber : '',
    assignedCounterCode: full.assignedCounterCode,
    assignedStaffName: full.assignedStaffName,
    qrPayload: buildAppointmentQrUrl({
      appUrl: resolveConfiguredAppBaseUrl(),
      appointmentId: record.appointmentId,
    }),
    bookedAt: full.bookedAt,
    trackingTokenExpiresAt: record.trackingTokenExpiresAt || null,
    auditHistory: full.auditHistory,
    company: full.company,
    instructions: full.instructions,
    ...(Array.isArray((full as { requiredDocuments?: unknown[] }).requiredDocuments)
      ? { requiredDocuments: (full as { requiredDocuments?: unknown[] }).requiredDocuments }
      : {}),
  };
}

export function resolveEffectiveDaySchedule(
  settings: AppointmentSettings,
  dateStr: string,
  serviceId?: string
) {
  const svcSetting = serviceId ? settings.perServiceSettings?.[serviceId] : undefined;
  const bookingEnabled = svcSetting ? svcSetting.bookingEnabled : true;
  let startTime = svcSetting?.startTime || settings.startTime || DEFAULT_OFFICE_START_TIME;
  let endTime = svcSetting?.endTime || settings.endTime || DEFAULT_OFFICE_END_TIME;
  const lunchBreakEnabled =
    svcSetting?.lunchBreakEnabled !== undefined
      ? svcSetting.lunchBreakEnabled
      : settings.lunchBreakEnabled !== false;
  let lunchStartTime = svcSetting?.lunchStartTime || settings.lunchStartTime || DEFAULT_LUNCH_START_TIME;
  let lunchEndTime = svcSetting?.lunchEndTime || settings.lunchEndTime || DEFAULT_LUNCH_END_TIME;
  const slotDurationMinutes = Math.max(
    5,
    Math.min(120, Math.round(Number(svcSetting?.slotDurationMinutes || settings.slotDurationMinutes || DEFAULT_SLOT_DURATION_MINUTES)))
  );
  const workingDays =
    svcSetting?.workingDays && svcSetting.workingDays.length > 0
      ? svcSetting.workingDays
      : settings.workingDays;
  const maxCustomersPerSlot = Math.max(
    1,
    Math.min(20, Math.round(Number(svcSetting?.maxCustomersPerSlot || settings.maxCustomersPerSlot || 1)))
  );
  const rawAdvanceBookingDays = Math.max(
    1,
    Math.min(90, Math.round(Number(svcSetting?.advanceBookingDays || settings.advanceBookingDays || 7)))
  );
  const advanceBookingDays = rawAdvanceBookingDays;
  const minAdvanceBookingMinutes = Math.max(
    0,
    Math.min(
      1440,
      Math.round(
        Number(
          svcSetting?.minAdvanceBookingMinutes !== undefined
            ? svcSetting.minAdvanceBookingMinutes
            : settings.minAdvanceBookingMinutes ?? 30
        )
      )
    )
  );

  const dow = getDayOfWeekIst(dateStr);
  const dateHolidays = (settings.holidays || []).filter((h) => h.date === dateStr);
  const specialWorking = dateHolidays.find((h) => h.type === 'SPECIAL_WORKING_DAY' || !h.isClosed);
  const closedHoliday =
    dateHolidays.find((h) => h.type === 'OFFICE_HOLIDAY' && h.isClosed) ||
    dateHolidays.find((h) => h.type === 'OFFICIAL_WB' && h.isClosed);

  let isWorkingDay = workingDays.includes(dow);
  let isHoliday = false;
  let isClosed = !isWorkingDay;
  let isSpecialWorkingDay = false;
  let holidayInfo: AppointmentHolidayRecord | null = null;
  let closedReason: string | null = !isWorkingDay
    ? dow === 0
      ? 'Sunday Weekly Off'
      : 'Non-Working Day'
    : null;

  if (specialWorking) {
    isWorkingDay = true;
    isHoliday = false;
    isClosed = false;
    isSpecialWorkingDay = true;
    holidayInfo = specialWorking;
    closedReason = null;
    if (specialWorking.customStartTime && parseHhMmToMinutes(specialWorking.customStartTime) >= 0) {
      startTime = specialWorking.customStartTime;
    }
    if (specialWorking.customEndTime && parseHhMmToMinutes(specialWorking.customEndTime) >= 0) {
      endTime = specialWorking.customEndTime;
    }
    if (specialWorking.customLunchStartTime && parseHhMmToMinutes(specialWorking.customLunchStartTime) >= 0) {
      lunchStartTime = specialWorking.customLunchStartTime;
    }
    if (specialWorking.customLunchEndTime && parseHhMmToMinutes(specialWorking.customLunchEndTime) >= 0) {
      lunchEndTime = specialWorking.customLunchEndTime;
    }
  } else if (closedHoliday) {
    isWorkingDay = false;
    isHoliday = true;
    isClosed = true;
    holidayInfo = closedHoliday;
    closedReason = closedHoliday.name;
  } else if (dow === 0) {
    isHoliday = false;
    isClosed = true;
  }

  const baseRawSlots = generateOperatingDaySlots({
    startTime,
    endTime,
    slotDurationMinutes,
    lunchBreakEnabled,
    lunchStartTime,
    lunchEndTime,
  });

  const hasCustomServiceDims = Boolean(
    svcSetting &&
      (svcSetting.startTime ||
        svcSetting.endTime ||
        svcSetting.slotDurationMinutes ||
        svcSetting.lunchBreakEnabled !== undefined ||
        svcSetting.maxCustomersPerSlot)
  );
  const dailyCapacity =
    svcSetting?.dailyCapacity !== undefined && Number.isFinite(Number(svcSetting.dailyCapacity))
      ? Math.max(1, Math.trunc(Number(svcSetting.dailyCapacity)))
      : hasCustomServiceDims
      ? Math.max(1, baseRawSlots.length * maxCustomersPerSlot)
      : specialWorking && (specialWorking.customStartTime || specialWorking.customEndTime)
      ? Math.max(1, baseRawSlots.length * maxCustomersPerSlot)
      : Math.max(1, settings.dailyCapacity);

  const slotCapMode = resolveSlotCapMode(settings.slotCapMode);
  const capPlan = resolveDailyCapSlotPlan({
    startTime,
    endTime,
    slotDurationMinutes,
    lunchBreakEnabled,
    lunchStartTime,
    lunchEndTime,
    maxCustomersPerSlot,
    dailyCapacity,
    slotCapMode,
  });

  return {
    bookingEnabled,
    startTime,
    endTime: capPlan.effectiveEndTime,
    baseEndTime: endTime,
    lunchBreakEnabled,
    lunchStartTime,
    lunchEndTime,
    slotDurationMinutes,
    workingDays,
    maxCustomersPerSlot: capPlan.effectiveMaxCustomersPerSlot,
    baseMaxCustomersPerSlot: maxCustomersPerSlot,
    slotCapMode: capPlan.slotCapMode,
    baseSlotCount: capPlan.baseSlotCount,
    totalSlotCount: capPlan.totalSlotCount,
    extendedSlotsAdded: capPlan.extendedSlotsAdded,
    slotUnitCapacity: capPlan.slotUnitCapacity,
    shortfallUnits: capPlan.shortfallUnits,
    advanceBookingDays,
    minAdvanceBookingMinutes,
    dailyCapacity,
    isWorkingDay,
    isHoliday,
    isClosed,
    isSpecialWorkingDay,
    holidayInfo,
    closedReason,
    rawSlots: capPlan.rawSlots,
    serviceSettingsApplied: Boolean(svcSetting),
  };
}

function groupActiveAppointmentsByDate(erp: ErpStore): Map<string, AppointmentRecord[]> {
  const byDate = new Map<string, AppointmentRecord[]>();
  for (const a of erp.appointments) {
    if (INACTIVE_SLOT_STATUSES.has(a.status)) continue;
    const arr = byDate.get(a.appointmentDate);
    if (arr) arr.push(a);
    else byDate.set(a.appointmentDate, [a]);
  }
  return byDate;
}

export interface SlotGenerationOptions {
  maxAdvanceDaysCap?: number;
  ignoreAdvanceWindow?: boolean;
  excludeAppointmentId?: string;
}

export function generateSlotsForDate(
  erp: ErpStore,
  dateStr: string,
  now = new Date(),
  serviceId?: string,
  includeNextLookup = true,
  preGroupedByDate?: Map<string, AppointmentRecord[]>,
  opts?: SlotGenerationOptions
): {
  date: string;
  isWorkingDay: boolean;
  isClosed: boolean;
  isHoliday: boolean;
  isSpecialWorkingDay: boolean;
  isBlackoutClosed?: boolean;
  closedReason: string | null;
  holidayInfo: AppointmentHolidayRecord | null;
  blackoutInfo?: AppointmentBlackout | null;
  partialBlackouts?: AppointmentBlackout[];
  bookingEnabled: boolean;
  isPastDate: boolean;
  isWithinWindow: boolean;
  dailyCapacity: number;
  bookedCount: number;
  remainingCapacity: number;
  startTime: string;
  endTime: string;
  startTimeDisplay: string;
  endTimeDisplay: string;
  lunchBreakEnabled: boolean;
  lunchStartTime: string;
  lunchEndTime: string;
  lunchStartTimeDisplay: string;
  lunchEndTimeDisplay: string;
  slotDurationMinutes: number;
  maxCustomersPerSlot: number;
  baseMaxCustomersPerSlot: number;
  slotCapMode: 'FIXED_HOURS' | 'AUTO_EXTEND_HOURS' | 'AUTO_PARALLEL_CAPACITY';
  baseSlotCount: number;
  totalSlotCount: number;
  availableSlotsCount: number;
  pastSlotsCount: number;
  extendedSlotsAdded: number;
  slotUnitCapacity: number;
  shortfallUnits: number;
  minAdvanceBookingMinutes: number;
  nextAvailableWorkingDate?: string | null;
  nextAvailableSlot?: string | null;
  slots: AppointmentSlotInfo[];
} {
  const settings = erp.appointmentSettings;
  const eff = resolveEffectiveDaySchedule(settings, dateStr, serviceId);
  const todayIst = getTodayIstDate(now);
  const nowMinutesIst = getCurrentIstMinutes(now);
  const effectiveAdvanceDays =
    opts?.maxAdvanceDaysCap !== undefined
      ? Math.max(1, Math.min(opts.maxAdvanceDaysCap, eff.advanceBookingDays))
      : Math.max(1, eff.advanceBookingDays);
  const maxDateIst = addDaysIstDate(todayIst, effectiveAdvanceDays);
  const isPastDate = dateStr < todayIst;
  const isWithinWindow = opts?.ignoreAdvanceWindow ? !isPastDate : !isPastDate && dateStr <= maxDateIst;

  const dateIndex = preGroupedByDate ?? groupActiveAppointmentsByDate(erp);
  const excludeIdUpper = String(opts?.excludeAppointmentId || '').trim().toUpperCase();
  const dayAppointments = (dateIndex.get(dateStr) ?? []).filter(
    (a) => !excludeIdUpper || a.appointmentId.toUpperCase() !== excludeIdUpper
  );
  const bookingsBySlot = new Map<string, AppointmentRecord[]>();
  const unitsBySlot = new Map<string, number>();
  for (const a of dayAppointments) {
    const startArr = bookingsBySlot.get(a.slotStartTime);
    if (startArr) startArr.push(a);
    else bookingsBySlot.set(a.slotStartTime, [a]);
    const allocations = getAppointmentSlotAllocations(a, eff.slotDurationMinutes, eff.rawSlots);
    for (const alloc of allocations) {
      unitsBySlot.set(alloc.slotStartTime, (unitsBySlot.get(alloc.slotStartTime) || 0) + alloc.units);
      if (alloc.slotStartTime !== a.slotStartTime) {
        const coveredArr = bookingsBySlot.get(alloc.slotStartTime);
        if (coveredArr) {
          if (!coveredArr.includes(a)) coveredArr.push(a);
        } else {
          bookingsBySlot.set(alloc.slotStartTime, [a]);
        }
      }
    }
  }
  const bookedCount = calculateDayBookedUnits(dayAppointments, dateStr);
  const remainingCapacity = Math.max(0, eff.dailyCapacity - bookedCount);

  const slots: AppointmentSlotInfo[] = eff.rawSlots.map((raw) => {
    const slotBookings = bookingsBySlot.get(raw.slotStartTime) ?? [];
    const slotBookedCount = unitsBySlot.get(raw.slotStartTime) ?? 0;
    const cursor = parseTimeToMinutes(raw.slotStartTime);
    const remainingSlotCap = Math.max(0, eff.maxCustomersPerSlot - slotBookedCount);

    let status: AppointmentSlotInfo['status'] = 'AVAILABLE';
    let availabilityReason: NonNullable<AppointmentSlotInfo['availabilityReason']> = 'AVAILABLE';
    if (!eff.bookingEnabled) {
      status = 'CLOSED';
      availabilityReason = 'CLOSED';
    } else if (isPastDate || (dateStr === todayIst && cursor < nowMinutesIst + eff.minAdvanceBookingMinutes)) {
      status = 'PAST';
      availabilityReason = 'PAST';
    } else if (!eff.isWorkingDay || eff.isClosed || !isWithinWindow) {
      status = 'CLOSED';
      availabilityReason = 'CLOSED';
    } else if (slotBookedCount >= eff.maxCustomersPerSlot) {
      status = 'BOOKED';
      availabilityReason = 'SLOT_FULL';
    } else if (remainingCapacity <= 0) {
      status = 'BOOKED';
      availabilityReason = 'DAY_FULL';
    }

    return {
      slotStartTime: raw.slotStartTime,
      slotEndTime: raw.slotEndTime,
      slotStartTimeDisplay: formatTime12h(raw.slotStartTime),
      slotEndTimeDisplay: formatTime12h(raw.slotEndTime),
      session: raw.session,
      label: raw.label,
      status,
      availabilityReason,
      bookedCount: slotBookedCount,
      maxCustomersPerSlot: eff.maxCustomersPerSlot,
      remainingSlotCapacity: remainingSlotCap,
      capacityRemainingForDay: remainingCapacity,
      dailyCapacity: eff.dailyCapacity,
      ...(slotBookings[0] ? { appointmentId: slotBookings[0].appointmentId } : {}),
    };
  });

  const blackoutFiltered = filterSlotsWithBlackouts(slots, dateStr, erp.appointmentBlackouts);
  const fullDayBlackout = blackoutFiltered.fullDayBlackout;
  const effectiveIsClosed = eff.isClosed || Boolean(fullDayBlackout);
  const effectiveClosedReason = fullDayBlackout
    ? formatBlackoutClosedMessage(fullDayBlackout)
    : eff.closedReason;
  const effectiveSlots = fullDayBlackout ? [] : blackoutFiltered.slots;

  let nextAvailableWorkingDate: string | null = null;
  let nextAvailableSlot: string | null = null;
  if (includeNextLookup) {
    const hasOpenToday =
      eff.bookingEnabled &&
      eff.isWorkingDay &&
      !effectiveIsClosed &&
      isWithinWindow &&
      remainingCapacity > 0 &&
      effectiveSlots.some((s) => s.status === 'AVAILABLE');
    if (hasOpenToday) {
      const firstOpen = effectiveSlots.find((s) => s.status === 'AVAILABLE');
      nextAvailableWorkingDate = dateStr;
      nextAvailableSlot = firstOpen ? firstOpen.label : null;
    } else {
      for (let i = 1; i <= Math.max(14, effectiveAdvanceDays); i += 1) {
        const candDate = addDaysIstDate(dateStr < todayIst ? todayIst : dateStr, i);
        const candInfo = generateSlotsForDate(erp, candDate, now, serviceId, false, dateIndex, opts);
        const firstOpen = candInfo.slots.find((s) => s.status === 'AVAILABLE');
        if (candInfo.bookingEnabled && candInfo.isWorkingDay && !candInfo.isClosed && candInfo.isWithinWindow && firstOpen) {
          nextAvailableWorkingDate = candDate;
          nextAvailableSlot = firstOpen.label;
          break;
        }
      }
    }
  }

  return {
    date: dateStr,
    isWorkingDay: eff.isWorkingDay,
    isClosed: effectiveIsClosed,
    isHoliday: eff.isHoliday,
    isSpecialWorkingDay: eff.isSpecialWorkingDay,
    isBlackoutClosed: Boolean(fullDayBlackout),
    closedReason: effectiveClosedReason,
    holidayInfo: eff.holidayInfo,
    blackoutInfo: fullDayBlackout,
    partialBlackouts: blackoutFiltered.partialBlackouts,
    bookingEnabled: eff.bookingEnabled,
    isPastDate,
    isWithinWindow,
    dailyCapacity: eff.dailyCapacity,
    bookedCount,
    remainingCapacity,
    startTime: eff.startTime,
    endTime: eff.endTime,
    startTimeDisplay: formatTime12h(eff.startTime),
    endTimeDisplay: formatTime12h(eff.endTime),
    lunchBreakEnabled: eff.lunchBreakEnabled,
    lunchStartTime: eff.lunchStartTime,
    lunchEndTime: eff.lunchEndTime,
    lunchStartTimeDisplay: formatTime12h(eff.lunchStartTime),
    lunchEndTimeDisplay: formatTime12h(eff.lunchEndTime),
    slotDurationMinutes: eff.slotDurationMinutes,
    maxCustomersPerSlot: eff.maxCustomersPerSlot,
    baseMaxCustomersPerSlot: eff.baseMaxCustomersPerSlot,
    slotCapMode: eff.slotCapMode,
    baseSlotCount: eff.baseSlotCount,
    totalSlotCount: eff.totalSlotCount,
    availableSlotsCount: effectiveSlots.filter((s) => s.status === 'AVAILABLE').length,
    pastSlotsCount: effectiveSlots.filter((s) => s.status === 'PAST').length,
    extendedSlotsAdded: eff.extendedSlotsAdded,
    slotUnitCapacity: eff.slotUnitCapacity,
    shortfallUnits: eff.shortfallUnits,
    minAdvanceBookingMinutes: eff.minAdvanceBookingMinutes,
    ...(includeNextLookup ? { nextAvailableWorkingDate, nextAvailableSlot } : {}),
    slots: effectiveSlots,
  };
}

function getNextAvailableDates(
  erp: ErpStore,
  startDate: string,
  now = new Date(),
  serviceId?: string,
  opts?: SlotGenerationOptions
): string[] {
  const out: string[] = [];
  const rawMax = Math.max(7, erp.appointmentSettings.advanceBookingDays);
  const maxDays = opts?.maxAdvanceDaysCap !== undefined ? Math.min(opts.maxAdvanceDaysCap, rawMax) : rawMax;
  const dateIndex = groupActiveAppointmentsByDate(erp);
  for (let i = 1; i <= maxDays; i += 1) {
    const d = addDaysIstDate(startDate, i);
    const info = generateSlotsForDate(erp, d, now, serviceId, false, dateIndex, opts);
    if (
      info.bookingEnabled &&
      info.isWorkingDay &&
      !info.isClosed &&
      info.isWithinWindow &&
      info.remainingCapacity > 0 &&
      info.slots.some((s) => s.status === 'AVAILABLE')
    ) {
      out.push(d);
      if (out.length >= 5) break;
    }
  }
  return out;
}

async function generateAppointmentSlipPdfBuffer(
  record: AppointmentRecord,
  p3: Phase03Store,
  options?: {
    publicMasked?: boolean;
    trackingToken?: string | null;
    maskCustomerName?: boolean;
    paymentStatusLabel?: string;
    paidAmount?: number;
    balanceDue?: number;
  }
): Promise<Buffer> {
  const { default: PDFDocument } = await import('pdfkit');
  const isPublicMasked = Boolean(options?.publicMasked);
  const baseSlip = isPublicMasked
    ? buildPublicConfirmationSlip(record, p3, { revealVerifiedFields: Boolean(options?.trackingToken) })
    : buildConfirmationSlip(record, p3);
  const slip = options?.maskCustomerName
    ? {
        ...baseSlip,
        customerName: maskCustomerName(baseSlip.customerName),
        mobile: maskMobile(record.mobile),
        existingCustomerId: '',
        referenceNumber: '',
        auditHistory: (baseSlip.auditHistory || []).map((ev) => ({
          ...ev,
          actorUserId: isPublicMasked ? 'MUN COMPUTER Desk' : ev.actorUserId,
          actorRole: isPublicMasked ? undefined : ev.actorRole,
          reason: isPublicMasked ? '' : ev.reason,
          notes: isPublicMasked ? 'Status recorded' : ev.notes,
        })),
      }
    : baseSlip;
  const qrContent = buildAppointmentQrUrl({
    appUrl: resolveConfiguredAppBaseUrl(),
    appointmentId: record.appointmentId,
    trackingToken: options?.trackingToken || null,
  });
  const qrBuffer = await QRCode.toBuffer(qrContent, {
    width: 150,
    margin: 1,
    errorCorrectionLevel: 'M',
  });

  const serviceItems = slip.serviceItems || synthesizeAppointmentServiceItems(record);
  const totalFee = Number(slip.totalFee ?? slip.estimatedCharge ?? 0);
  const totalDuration = Number(slip.totalDurationMinutes ?? slip.slotDurationMinutes ?? 15);
  const totalUnits = Number(slip.totalCapacityUnits ?? 1);
  const fyLabel = /^FY\s+/i.test(String(slip.financialYear || ''))
    ? String(slip.financialYear)
    : `FY ${String(slip.financialYear || p3.docSequence.getCurrentFinancialYear()).replace(/[–—]/g, '-')}`;
  const customerIdRefLine = [
    slip.existingCustomerId ? `CID: ${slip.existingCustomerId}` : '',
    slip.referenceNumber ? `REF: ${slip.referenceNumber}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const rawPdf = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Unified Official Header
    doc
      .font('Helvetica-Bold')
      .fontSize(15)
      .fillColor('#0f172a')
      .text(MUN_SLIP_COMPANY_NAME, 40, 42, { width: 295 });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor('#334155')
      .text(MUN_SLIP_FULL_ADDRESS, 40, 60, { width: 295, lineGap: 1.5 });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor('#334155')
      .text(`Mob: ${MUN_SLIP_MOBILE} · Email: ${MUN_SLIP_EMAIL}`, 40, 88, { width: 320 });

    // Title & IDs (Right)
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor('#0f172a')
      .text('APPOINTMENT CONFIRMATION SLIP', 330, 42, { width: 225, align: 'right' });
    doc
      .font('Helvetica-Bold')
      .fontSize(12)
      .fillColor('#0f172a')
      .text(slip.appointmentId, 330, 58, { width: 225, align: 'right' });
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .fillColor('#0A2E8A')
      .text(`Token ${slip.tokenNumber}`, 330, 74, { width: 225, align: 'right' });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor('#475569')
      .text(`Date: ${formatDateSlashDdMmYyyy(slip.appointmentDate)} · ${fyLabel}`, 330, 87, {
        width: 225,
        align: 'right',
      });

    // Status badge
    const statusText = options?.paymentStatusLabel
      ? `${String(slip.status || 'CONFIRMED').toUpperCase()} · ${options.paymentStatusLabel.toUpperCase()}`
      : String(slip.status || 'CONFIRMED').toUpperCase();
    const badgeW = Math.max(68, Math.min(240, statusText.length * 5.6 + 18));
    doc
      .roundedRect(555 - badgeW, 100, badgeW, 16, 3)
      .fillAndStroke('#ecfdf5', '#0f172a');
    doc
      .font('Helvetica-Bold')
      .fontSize(7.5)
      .fillColor('#0f172a')
      .text(statusText, 555 - badgeW, 104, { width: badgeW, align: 'center' });

    doc.moveTo(40, 124).lineTo(555, 124).strokeColor('#0f172a').lineWidth(1.5).stroke();

    // 2-Column Details Box
    const detailsTop = 140;
    const colW = 251;
    const boxH = customerIdRefLine ? 74 : 60;
    doc.roundedRect(40, detailsTop, colW, boxH, 5).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor('#64748b')
      .text('CUSTOMER', 52, detailsTop + 10);
    doc
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor('#0f172a')
      .text(slip.customerName || 'Applicant', 52, detailsTop + 23, { width: colW - 24 });
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#334155')
      .text(slip.mobile || '—', 52, detailsTop + 39, { width: colW - 24 });
    if (customerIdRefLine) {
      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor('#475569')
        .text(customerIdRefLine, 52, detailsTop + 54, { width: colW - 24 });
    }

    const rightColX = 40 + colW + 13;
    doc.roundedRect(rightColX, detailsTop, colW, boxH, 5).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor('#64748b')
      .text('SCHEDULE (IST)', rightColX + 12, detailsTop + 10);
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor('#0f172a')
      .text(
        `${slip.appointmentDateDisplay} · ${slip.appointmentTimeDisplay}`,
        rightColX + 12,
        detailsTop + 24,
        { width: colW - 24 }
      );
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#334155')
      .text(slip.bookingSource, rightColX + 12, detailsTop + 40, { width: colW - 24 });

    // Service / Amount Box
    const appliedBundle =
      Array.isArray(slip.appliedServices) && slip.appliedServices.length > 0
        ? slip.appliedServices
        : Array.isArray(record.appliedServices) && record.appliedServices.length > 0
          ? record.appliedServices
          : null;
    const hasAnnapurnaPdf =
      Boolean(appliedBundle && appliedBundle.length > 0) ||
      serviceItems.some((item) =>
        isAnnapurnaServiceCandidate({
          serviceId: item.serviceId,
          serviceCode: item.serviceCode,
          name: item.serviceName,
        })
      );
    const pdfPaid =
      options?.paidAmount !== undefined && Number.isFinite(options.paidAmount)
        ? Math.max(0, options.paidAmount)
        : undefined;
    const pdfDue =
      options?.balanceDue !== undefined && Number.isFinite(options.balanceDue)
        ? Math.max(0, options.balanceDue)
        : pdfPaid !== undefined
          ? Math.max(0, totalFee - pdfPaid)
          : totalFee;

    const svcTop = detailsTop + boxH + 14;
    const rowH = 19;
    const bundleRowH = 13;
    const bundleBlockH = appliedBundle ? 20 + appliedBundle.length * bundleRowH : 0;
    const totalsBlockH = pdfPaid !== undefined ? 44 : 30;
    const svcBoxH = 34 + Math.max(1, serviceItems.length) * rowH + bundleBlockH + totalsBlockH;
    doc.roundedRect(40, svcTop, 515, svcBoxH, 5).strokeColor('#cbd5e1').lineWidth(0.8).stroke();

    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor('#1e293b')
      .text(`Service / Amount (${serviceItems.length})`, 52, svcTop + 10);
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor('#0f172a')
      .text(
        `${totalDuration} min · ${totalUnits} unit${totalUnits === 1 ? '' : 's'} · Rs. ${totalFee.toFixed(2)}`,
        220,
        svcTop + 10,
        { width: 323, align: 'right' }
      );
    doc
      .moveTo(52, svcTop + 26)
      .lineTo(543, svcTop + 26)
      .strokeColor('#e2e8f0')
      .lineWidth(0.7)
      .stroke();

    let sy = svcTop + 33;
    serviceItems.forEach((item, idx) => {
      const isBundleItem =
        isAnnapurnaServiceCandidate({
          serviceId: item.serviceId,
          serviceCode: item.serviceCode,
          name: item.serviceName,
        }) || (serviceItems.length === 1 && idx === 0 && Boolean(appliedBundle));
      const codePart = item.serviceCode ? ` (${item.serviceCode})` : '';
      const bundleTag = isBundleItem ? ' [BUNDLE]' : '';
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .fillColor('#0f172a')
        .text(`${idx + 1}. ${item.serviceName}${bundleTag}${codePart}`, 52, sy, { width: 365 });
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .fillColor('#0f172a')
        .text(
          `${item.durationSnapshot}m · Rs. ${Number(item.feeSnapshot || 0).toFixed(2)}`,
          420,
          sy,
          { width: 123, align: 'right' }
        );
      sy += rowH;
    });

    if (appliedBundle && appliedBundle.length > 0) {
      doc
        .font('Helvetica-Bold')
        .fontSize(7.5)
        .fillColor('#0A2E8A')
        .text('Included Bundled Services:', 62, sy + 2, { width: 360 });
      sy += 14;
      for (const bs of appliedBundle) {
        const hasFee = typeof bs.fee === 'number' && Number.isFinite(bs.fee) && bs.fee > 0;
        doc
          .font('Helvetica')
          .fontSize(7.8)
          .fillColor('#334155')
          .text(`• ${bs.label} (${bs.minutes}m${bs.locked ? ', locked' : ''})`, 66, sy, { width: 360 });
        doc
          .font('Helvetica')
          .fontSize(7.8)
          .fillColor('#0f172a')
          .text(hasFee ? `Rs. ${Number(bs.fee).toFixed(2)}` : 'Included', 430, sy, {
            width: 113,
            align: 'right',
          });
        sy += bundleRowH;
      }
      sy += 4;
    }

    // Synced Totals Footer inside Service / Amount box
    doc.moveTo(52, sy + 2).lineTo(543, sy + 2).strokeColor('#cbd5e1').lineWidth(0.7).stroke();
    sy += 7;
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#0f172a')
      .text('Total Amount', 52, sy, { width: 300 });
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#0f172a')
      .text(`Rs. ${totalFee.toFixed(2)}`, 420, sy, { width: 123, align: 'right' });
    sy += 13;
    if (pdfPaid !== undefined) {
      doc
        .font('Helvetica')
        .fontSize(8.2)
        .fillColor('#065f46')
        .text(
          `Paid Amount${options?.paymentStatusLabel ? ` (${options.paymentStatusLabel})` : ''}`,
          52,
          sy,
          { width: 300 }
        );
      doc
        .font('Helvetica-Bold')
        .fontSize(8.2)
        .fillColor('#065f46')
        .text(`Rs. ${pdfPaid.toFixed(2)}`, 420, sy, { width: 123, align: 'right' });
      sy += 13;
    }
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#0f172a')
      .text('Due Amount', 52, sy, { width: 300 });
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#0f172a')
      .text(`Rs. ${pdfDue.toFixed(2)}`, 420, sy, { width: 123, align: 'right' });

    let nextY = svcTop + svcBoxH + 10;

    // Documents to Bring Box (All services with required documents, snapshot-first)
    const pdfRequiredDocs = resolveAppointmentRequiredDocuments({
      snapshot:
        Array.isArray(record.requiredDocuments)
          ? record.requiredDocuments
          : (slip as { requiredDocuments?: unknown }).requiredDocuments,
      serviceRefs: serviceItems.map((item) => ({
        serviceId: item.serviceId,
        serviceCode: item.serviceCode,
        name: item.serviceName,
      })),
      includeAnnapurnaDocs: hasAnnapurnaPdf,
    });
    if (pdfRequiredDocs.length > 0) {
      const colLeft = pdfRequiredDocs.filter((_, idx) => idx % 2 === 0);
      const colRight = pdfRequiredDocs.filter((_, idx) => idx % 2 === 1);
      const rowCount = Math.max(colLeft.length, colRight.length);
      const docLineH = 21;
      const docsBoxH = Math.max(46, 26 + rowCount * docLineH + 6);
      doc
        .roundedRect(40, nextY, 515, docsBoxH, 5)
        .fillAndStroke('#fffbeb', '#fcd34d');
      doc
        .font('Helvetica-Bold')
        .fontSize(8.2)
        .fillColor('#78350f')
        .text(
          hasAnnapurnaPdf
            ? 'DOCUMENTS TO BRING — ANNAPURNA YOJANA'
            : 'DOCUMENTS TO BRING',
          52,
          nextY + 8,
          { width: 490 }
        );
      let dy = nextY + 23;
      for (let i = 0; i < rowCount; i += 1) {
        const leftDoc = colLeft[i];
        if (leftDoc) {
          const badge = leftDoc.required ? 'Mandatory' : 'Optional';
          doc
            .font('Helvetica-Bold')
            .fontSize(7.6)
            .fillColor('#78350f')
            .text(`• ${leftDoc.label} (${badge})`, 52, dy, { width: 242, lineBreak: false, ellipsis: true });
          if (leftDoc.instructions) {
            doc
              .font('Helvetica')
              .fontSize(6.8)
              .fillColor('#92400e')
              .text(leftDoc.instructions, 60, dy + 9, { width: 234, lineBreak: false, ellipsis: true });
          }
        }
        const rightDoc = colRight[i];
        if (rightDoc) {
          const badge = rightDoc.required ? 'Mandatory' : 'Optional';
          doc
            .font('Helvetica-Bold')
            .fontSize(7.6)
            .fillColor('#78350f')
            .text(`• ${rightDoc.label} (${badge})`, 302, dy, { width: 242, lineBreak: false, ellipsis: true });
          if (rightDoc.instructions) {
            doc
              .font('Helvetica')
              .fontSize(6.8)
              .fillColor('#92400e')
              .text(rightDoc.instructions, 310, dy + 9, { width: 234, lineBreak: false, ellipsis: true });
          }
        }
        dy += docLineH;
      }
      nextY += docsBoxH + 10;
    }

    // Mandatory 10-Minute Early Arrival Notice (ALL Appointments)
    const noticeBoxH = 30;
    doc
      .roundedRect(40, nextY, 515, noticeBoxH, 4)
      .fillAndStroke('#f8fafc', '#0f172a');
    doc
      .font('Helvetica-Bold')
      .fontSize(7.5)
      .fillColor('#334155')
      .text('IMPORTANT INSTRUCTION:', 52, nextY + 6, { width: 490 });
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#0f172a')
      .text(MANDATORY_EARLY_ARRIVAL_NOTICE, 52, nextY + 16, { width: 490 });
    nextY += noticeBoxH + 12;

    // Centered QR Code Box
    const qrTop = nextY;
    const qrBoxW = 136;
    const qrBoxH = 122;
    const qrBoxX = (595 - qrBoxW) / 2;
    doc
      .roundedRect(qrBoxX, qrTop, qrBoxW, qrBoxH, 5)
      .fillAndStroke('#f8fafc', '#cbd5e1');
    doc.image(qrBuffer, qrBoxX + 22, qrTop + 8, { width: 92, height: 92 });
    doc
      .font('Helvetica-Bold')
      .fontSize(7.8)
      .fillColor('#334155')
      .text(slip.appointmentId, qrBoxX + 6, qrTop + 105, { width: qrBoxW - 12, align: 'center' });

    // Footer: Audit History
    const auditTop = qrTop + qrBoxH + 16;
    doc.moveTo(40, auditTop).lineTo(555, auditTop).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .fillColor('#0f172a')
      .text(`Audit History (${slip.bookingSource})`, 40, auditTop + 10);

    const auditEntries =
      Array.isArray(slip.auditHistory) && slip.auditHistory.length > 0
        ? slip.auditHistory.slice(-8)
        : [
            {
              action: 'BOOKED',
              actorUserId: slip.bookingSource,
              notes: `Confirmed via ${slip.bookingSource}`,
              at: slip.bookedAt,
            },
          ];

    let ay = auditTop + 28;
    for (const ev of auditEntries) {
      if (ay > 780) {
        doc.addPage();
        ay = 48;
      }
      const desc = `${ev.action}${ev.actorUserId ? ` by ${ev.actorUserId}` : ''}${ev.notes ? ` — ${ev.notes}` : ''}`;
      doc
        .font('Helvetica')
        .fontSize(8.2)
        .fillColor('#334155')
        .text(desc, 40, ay, { width: 380 });
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#64748b')
        .text(formatDateTime12hIST(ev.at), 425, ay, { width: 130, align: 'right' });
      ay += 18;
    }

    doc.end();
  });
  return assertValidPdfBuffer(rawPdf, 'Appointment confirmation slip PDF');
}

export function registerAppointmentRoutes(
  app: Express,
  securityStore: SecurityStore,
  p3: Phase03Store,
  erp: ErpStore,
  requireAuth: (req: AuthedRequest, res: Response, next: () => void) => void,
  onPersistRuntime?: () => void,
  rateLimitOptions?: {
    enableRateLimit?: boolean;
    enforceTrackCaptcha?: boolean;
    rateLimitBackend?: RateLimitBackend;
    annapurnaStore?: AnnapurnaStore;
  }
) {
  const annapurnaStoreRef = rateLimitOptions?.annapurnaStore;
  const loadLiveAnnapurnaBundleConfig = async (): Promise<AnnapurnaServiceConfigDoc> => {
    const db = getPhase1Firestore();
    if (db) {
      try {
        const snap = await db
          .collection(SERVICE_CONFIGS_COLLECTION)
          .doc(ANNAPURNA_SERVICE_CONFIG_ID)
          .get();
        if (snap.exists) {
          const normalized = normalizeAnnapurnaServiceConfig(
            snap.data(),
            annapurnaStoreRef?.serviceConfig || createDefaultAnnapurnaServiceConfig()
          );
          if (annapurnaStoreRef) annapurnaStoreRef.serviceConfig = normalized;
          return normalized;
        }
      } catch {
        // Fall through to in-memory / default config
      }
    }
    return annapurnaStoreRef?.serviceConfig || createDefaultAnnapurnaServiceConfig();
  };
  const refreshBlackoutsForDate = async (dateStr: string): Promise<void> => {
    const fresh = await fetchAppointmentBlackoutsForDateFromFirebase(dateStr);
    if (!fresh) return;
    const others = (erp.appointmentBlackouts || []).filter((b) => b.date !== dateStr);
    erp.appointmentBlackouts = sortBlackoutsChronologically([...others, ...fresh]);
  };

  const getAppointmentServiceIds = (a: AppointmentRecord): string[] => {
    const ids = new Set<string>();
    if (Array.isArray(a.serviceItems) && a.serviceItems.length > 0) {
      for (const item of a.serviceItems) {
        if (item?.serviceId && item.serviceStatus !== 'Cancelled') {
          ids.add(String(item.serviceId).trim());
        }
      }
    }
    if (ids.size === 0 && a.serviceId) {
      ids.add(String(a.serviceId).trim());
    }
    return Array.from(ids).filter(Boolean);
  };

  const getActiveBookedCountForServiceOnDate = (
    dateStr: string,
    serviceId: string,
    excludeAppointmentId?: string
  ): number => {
    let count = 0;
    for (const a of erp.appointments) {
      if (a.appointmentDate !== dateStr) continue;
      if (excludeAppointmentId && a.appointmentId === excludeAppointmentId) continue;
      if (INACTIVE_SLOT_STATUSES.has(a.status)) continue;
      if (getAppointmentServiceIds(a).includes(serviceId)) {
        count += 1;
      }
    }
    return count;
  };

  const getServiceLimitInputs = (serviceIds: string[]) => {
    const unique = Array.from(
      new Set(serviceIds.map((id) => String(id || '').trim()).filter(Boolean))
    );
    return unique.map((sid) => {
      const svc = erp.services.find((s) => s.serviceId === sid);
      return {
        serviceId: sid,
        name: svc?.name || sid,
        isDailyLimitEnabled: Boolean(svc?.isDailyLimitEnabled),
        dailyBookingLimit:
          typeof svc?.dailyBookingLimit === 'number' && svc.dailyBookingLimit > 0
            ? Math.floor(svc.dailyBookingLimit)
            : null,
      };
    });
  };

  const buildServiceBaselineCountsMap = (
    dateStr: string,
    serviceIds: string[],
    excludeAppointmentId?: string
  ): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const sid of serviceIds) {
      out[sid] = getActiveBookedCountForServiceOnDate(dateStr, sid, excludeAppointmentId);
    }
    return out;
  };

  const evaluateServiceDailyLimitsForDate = async (
    dateStr: string,
    serviceIds: string[],
    excludeAppointmentId?: string
  ): Promise<{
    limits: ServiceDailyLimitStatus[];
    blockedServiceLimit: ServiceDailyLimitStatus | null;
    isBlocked: boolean;
  }> => {
    const inputs = getServiceLimitInputs(serviceIds);
    if (inputs.length === 0) {
      return { limits: [], blockedServiceLimit: null, isBlocked: false };
    }
    const db = getPhase1Firestore();
    const countsById: Record<string, number> = {};
    for (const input of inputs) {
      countsById[input.serviceId] = getActiveBookedCountForServiceOnDate(
        dateStr,
        input.serviceId,
        excludeAppointmentId
      );
    }
    if (db) {
      try {
        const snaps = await Promise.all(
          inputs.map((input) =>
            db
              .collection(DAILY_SERVICE_COUNTS_COLLECTION)
              .doc(buildDailyServiceCountDocId(dateStr, input.serviceId))
              .get()
          )
        );
        snaps.forEach((snap, idx) => {
          if (snap.exists) {
            const raw = (snap.data() as { count?: unknown })?.count;
            countsById[inputs[idx].serviceId] = Math.max(0, Math.floor(Number(raw || 0)));
          }
        });
      } catch {
        // Fall back gracefully to in-memory active booking counts
      }
    }
    const limits = inputs.map((input) =>
      evaluateServiceDailyLimit({
        serviceId: input.serviceId,
        serviceName: input.name,
        date: dateStr,
        isDailyLimitEnabled: input.isDailyLimitEnabled,
        dailyBookingLimit: input.dailyBookingLimit,
        bookedCount: countsById[input.serviceId] ?? 0,
      })
    );
    const blockedServiceLimit = limits.find((l) => l.isFull) || null;
    return {
      limits,
      blockedServiceLimit,
      isBlocked: Boolean(blockedServiceLimit),
    };
  };
  const parseOptionalBundleKeys = (raw: unknown): string[] | undefined => {
    if (raw === undefined || raw === null || raw === '') return undefined;
    if (Array.isArray(raw)) {
      return raw.map((k) => sanitizeText(String(k || '')).trim().toLowerCase()).filter(Boolean);
    }
    if (typeof raw === 'string') {
      return raw
        .split(',')
        .map((k) => sanitizeText(k).trim().toLowerCase())
        .filter(Boolean);
    }
    return undefined;
  };
  const publicOtpChallenges = new Map<string, PublicOtpChallengeRecord>();
  const verifiedBookingTokens = new Map<string, VerifiedBookingTokenRecord>();
  const mobileSendTimestamps = new Map<string, number[]>();
  const phase1Store = new AppointmentPhase1Store();

  const APPOINTMENT_OTP_CHALLENGES_COL = 'appointment_otp_challenges';
  const APPOINTMENT_BOOKING_TOKENS_COL = 'appointment_booking_tokens';
  const APPOINTMENT_OTP_RATE_LIMITS_COL = 'appointment_otp_rate_limits';

  const getAppointmentOtpFirestore = () => {
    if (isTestRuntimeWithoutEmulator()) return null;
    const db = getFirebaseAdminFirestore();
    if (!db && isAuthoritativeFirestoreRequired()) {
      throw buildAuthoritativeAuthPersistenceError('appointment OTP verification');
    }
    return db;
  };

  const getPhase1Firestore = () => {
    if (isTestRuntimeWithoutEmulator()) return null;
    return getFirebaseAdminFirestore();
  };

  const readIdempotencyHeader = (req: Request): { present: boolean; valid: boolean; key: string } => {
    const raw = String(req.header('Idempotency-Key') || req.header('X-Idempotency-Key') || '').trim();
    if (!raw) return { present: false, valid: true, key: '' };
    return { present: true, valid: isValidIdempotencyKey(raw), key: raw };
  };

  const computeTrackingTokenExpiry = (appointmentDate: string): string => {
    const baseMs = Date.now() + DEFAULT_TRACKING_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
    const aptEndMs = Date.parse(`${appointmentDate}T23:59:59+05:30`);
    const floorMs = Number.isFinite(aptEndMs) ? aptEndMs + 30 * 24 * 60 * 60 * 1000 : baseMs;
    return new Date(Math.max(baseMs, floorMs)).toISOString();
  };

  const getActiveUnitsForSlot = (
    dateStr: string,
    slotStart: string,
    excludeAppointmentId?: string,
    baseSlotMinutesOverride?: number,
    rawSlotsOverride?: Array<{ slotStartTime: string; slotEndTime: string }>
  ) => {
    const targetSlot = normalizeTimeTo24h(slotStart) || String(slotStart || '').trim();
    const baseMin = baseSlotMinutesOverride || resolveBaseSlotMinutes(erp.appointmentSettings);
    let total = 0;
    for (const a of erp.appointments) {
      if (excludeAppointmentId && a.appointmentId === excludeAppointmentId) continue;
      if (a.appointmentDate !== dateStr || INACTIVE_SLOT_STATUSES.has(a.status)) continue;
      const allocations = getAppointmentSlotAllocations(a, baseMin, rawSlotsOverride);
      for (const alloc of allocations) {
        if (alloc.slotStartTime === targetSlot) {
          total += alloc.units;
        }
      }
    }
    return total;
  };

  const buildSlotBaselineMap = (
    dateStr: string,
    allocations: SlotAllocation[],
    baseSlotMinutes: number,
    excludeAppointmentId?: string,
    rawSlotsOverride?: Array<{ slotStartTime: string; slotEndTime: string }>
  ): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const alloc of allocations) {
      if (out[alloc.slotStartTime] !== undefined) continue;
      out[alloc.slotStartTime] = getActiveUnitsForSlot(
        dateStr,
        alloc.slotStartTime,
        excludeAppointmentId,
        baseSlotMinutes,
        rawSlotsOverride
      );
    }
    return out;
  };

  const syncAllocationsLocally = (
    dateStr: string,
    allocations: SlotAllocation[],
    slotMax: number,
    dayMax: number,
    baseSlotMinutes: number,
    rawSlotsOverride?: Array<{ slotStartTime: string; slotEndTime: string }>
  ) => {
    const uniqueSlots = Array.from(new Set(allocations.map((a) => a.slotStartTime)));
    phase1Store.syncLocalSlotCounters(
      dateStr,
      uniqueSlots.map((slotStartTime) => ({
        slotStartTime,
        bookedUnits: getActiveUnitsForSlot(
          dateStr,
          slotStartTime,
          undefined,
          baseSlotMinutes,
          rawSlotsOverride
        ),
      })),
      slotMax,
      getActiveUnitsForDay(dateStr),
      dayMax
    );
  };

  const getActiveUnitsForDay = (dateStr: string, excludeAppointmentId?: string) =>
    calculateDayBookedUnits(
      erp.appointments.filter((a) => !INACTIVE_SLOT_STATUSES.has(a.status)),
      dateStr,
      excludeAppointmentId
    );

  const isTrackingTokenExpired = (record: AppointmentRecord): boolean => {
    if (!record.trackingTokenExpiresAt) return false;
    const expMs = Date.parse(record.trackingTokenExpiresAt);
    return Number.isFinite(expMs) && Date.now() > expMs;
  };

  const pruneEphemMaps = () => {
    const now = Date.now();
    for (const [id, ch] of publicOtpChallenges.entries()) {
      if (now > ch.expiresAtMs + 60_000) {
        publicOtpChallenges.delete(id);
      }
    }
    for (const [tokHash, rec] of verifiedBookingTokens.entries()) {
      if (now > rec.expiresAtMs + 60_000) {
        verifiedBookingTokens.delete(tokHash);
      }
    }
    phase1Store.pruneExpiredSlotSessions(now);
  };

  const cleanupExpiredAppointmentOtpDocs = async (db: NonNullable<ReturnType<typeof getFirebaseAdminFirestore>>) => {
    const cutoff = Date.now() - 60_000;
    try {
      const [chSnap, tokSnap] = await Promise.all([
        db.collection(APPOINTMENT_OTP_CHALLENGES_COL).get(),
        db.collection(APPOINTMENT_BOOKING_TOKENS_COL).get(),
      ]);
      const batch = db.batch();
      let deletions = 0;
      chSnap.docs.forEach((d) => {
        const data = d.data() as Partial<PublicOtpChallengeRecord> | undefined;
        if (typeof data?.expiresAtMs === 'number' && data.expiresAtMs < cutoff && deletions < 200) {
          batch.delete(db.collection(APPOINTMENT_OTP_CHALLENGES_COL).doc(d.id));
          deletions += 1;
        }
      });
      tokSnap.docs.forEach((d) => {
        const data = d.data() as Partial<VerifiedBookingTokenRecord> | undefined;
        if (typeof data?.expiresAtMs === 'number' && data.expiresAtMs < cutoff && deletions < 400) {
          batch.delete(db.collection(APPOINTMENT_BOOKING_TOKENS_COL).doc(d.id));
          deletions += 1;
        }
      });
      if (deletions > 0) {
        await batch.commit();
      }
    } catch {
      // Opportunistic expired-doc cleanup must not block valid requests
    }
  };

  const requireAppointmentPerm =
    (perm: PermissionType) =>
    (req: AuthedRequest, res: Response, next: () => void) => {
      const actor = req.authUser;
      if (!actor) return fail(res, 'Unauthorized.', 401);
      if (!securityStore.hasPermission(actor, 'appointments' as ModuleKey, perm)) {
        return fail(
          res,
          `Forbidden: ${actor.role} lacks appointments.${perm} permission.`,
          403
        );
      }
      return next();
    };

  const canModifyAppointmentRecord = (actor: ServerUser, record: AppointmentRecord): boolean => {
    if (
      securityStore.isMasterAdminUser(actor) ||
      actor.role === 'ADMIN' ||
      actor.role === 'MANAGER' ||
      securityStore.hasPermission(actor, 'appointments', 'APPROVE') ||
      securityStore.hasPermission(actor, 'appointments', 'ASSIGN')
    ) {
      return true;
    }
    if (record.assignedStaffId && record.assignedStaffId !== actor.userId) {
      return false;
    }
    if (
      !record.assignedStaffId &&
      record.bookingSource === 'Admin Created Booking' &&
      record.createdBy &&
      record.createdBy !== actor.userId
    ) {
      return false;
    }
    return true;
  };

  const dispatchAppointmentNotifications = async (params: {
    record: AppointmentRecord;
    eventKey: 'APPOINTMENT_CONFIRMED' | 'APPOINTMENT_RESCHEDULED' | 'APPOINTMENT_CANCELLED';
    actorUserId: string;
    messagePreview: string;
  }) => {
    const { record, eventKey, actorUserId, messagePreview } = params;
    const matchedCust = record.existingCustomerId
      ? erp.customers.find((c) => c.customerId === record.existingCustomerId && !c.deletedAt)
      : erp.customers.find((c) => c.mobile.slice(-10) === record.mobile && !c.deletedAt);

    const addedNotifIds: string[] = [];
    const persistedOrUncertainIds = new Set<string>();
    const prevDispatched = record.notificationDispatched;
    const prevSummary = record.notificationChannelSummary;

    const rollbackAddedNotifs = () => {
      if (addedNotifIds.length > 0) {
        const addedSet = new Set(
          addedNotifIds.filter((nid) => !persistedOrUncertainIds.has(nid))
        );
        if (addedSet.size > 0) {
          for (let i = erp.notifications.length - 1; i >= 0; i -= 1) {
            const nid = erp.notifications[i].notificationId || `NOTIF-${erp.notifications[i].id}`;
            if (addedSet.has(nid)) {
              erp.notifications.splice(i, 1);
            }
          }
        }
      }
      if (persistedOrUncertainIds.size === 0) {
        record.notificationDispatched = prevDispatched;
        record.notificationChannelSummary = prevSummary;
      }
    };

    try {
      const dashNotifId = erp.nextNumericId('notif');
      const dashNotificationId = `NOTIF-${dashNotifId}`;
      const dashNotif = {
        id: dashNotifId,
        notificationId: dashNotificationId,
        applicationNo: record.appointmentId,
        customerId: matchedCust?.customerId || record.appointmentId,
        channel: 'DASHBOARD' as const,
        eventKey,
        recipient: record.mobile,
        recipientUserId: matchedCust?.portalUid || '',
        recipientUid: matchedCust?.portalUid || '',
        messagePreview: sanitizeText(messagePreview),
        consentChecked: true,
        consentGranted: true,
        status: 'Delivered (Internal)' as const,
        statusReason: `Recorded inside MUN COMPUTER Appointments desk (${record.bookingSource}).`,
        isRead: false,
        readAt: null,
        createdBy: actorUserId,
        createdAt: new Date().toISOString(),
      };
      erp.notifications.unshift(dashNotif);
      addedNotifIds.push(dashNotificationId);
      try {
        await runCoordinatorProtectedDirectWrite({
          collection: 'notifications',
          docId: dashNotificationId,
          label: `notifications/${dashNotificationId}`,
          writeFn: () => syncNotificationToFirebase(dashNotif),
        });
        persistedOrUncertainIds.add(dashNotificationId);
      } catch (err) {
        if (isFirestoreTimeoutError(err)) {
          persistedOrUncertainIds.add(dashNotificationId);
        }
        throw err;
      }

      let smsDispatched = false;
      let smsSummary = 'Dashboard alert recorded';

      const smsCfg = p3.getSmsGatewayConfig();
      if (isFast2SmsConfigured(smsCfg)) {
        const queued = await enqueueSmsOutboxRecord({
          outboxId: `APPT:${record.appointmentId}:${eventKey}:${record.appointmentDate}:${record.slotStartTime}`,
          mobile: record.mobile,
          purpose: 'SERVICE_REQUEST',
          variables: [record.customerName, record.appointmentId, record.tokenNumber],
          fallbackText: messagePreview,
          sourceType: 'APPOINTMENT_NOTICE',
          sourceId: record.appointmentId,
          customerId: matchedCust?.customerId,
        }).catch((err) => {
          console.warn(
            '[SMS Outbox Warning] appointment notification:',
            err instanceof Error ? err.message : 'SMS enqueue failed'
          );
          return null;
        });

        smsDispatched = Boolean(queued);
        smsSummary = queued
          ? `Dashboard + SMS queued in outbox (${queued.outboxId})`
          : 'Dashboard (SMS outbox enqueue failed)';
        const smsRes = {
          sent: Boolean(queued),
          sandboxMode: false,
          detail: queued ? `Queued (${queued.outboxId})` : 'SMS outbox enqueue failed',
        };
        const smsNotifId = erp.nextNumericId('notif');
        const smsNotificationId = `NOTIF-${smsNotifId}`;
        const smsNotif = {
          id: smsNotifId,
          notificationId: smsNotificationId,
          applicationNo: record.appointmentId,
          customerId: matchedCust?.customerId || record.appointmentId,
          channel: 'SMS' as const,
          eventKey,
          recipient: record.mobile,
          recipientUserId: matchedCust?.portalUid || '',
          recipientUid: matchedCust?.portalUid || '',
          messagePreview: sanitizeText(messagePreview),
          consentChecked: true,
          consentGranted: true,
          status: (smsDispatched ? 'Pending Provider' : 'Failed') as 'Pending Provider' | 'Failed',
          statusReason: smsRes.detail,
          isRead: false,
          readAt: null,
          createdBy: actorUserId,
          createdAt: new Date().toISOString(),
        };
        erp.notifications.unshift(smsNotif);
        addedNotifIds.push(smsNotificationId);
        try {
          await runCoordinatorProtectedDirectWrite({
            collection: 'notifications',
            docId: smsNotificationId,
            label: `notifications/${smsNotificationId}`,
            writeFn: () => syncNotificationToFirebase(smsNotif),
          });
          persistedOrUncertainIds.add(smsNotificationId);
        } catch (err) {
          if (isFirestoreTimeoutError(err)) {
            persistedOrUncertainIds.add(smsNotificationId);
          }
          throw err;
        }
      }

      record.notificationDispatched = true;
      record.notificationChannelSummary = smsSummary;
    } catch (err) {
      rollbackAddedNotifs();
      throw err;
    }
  };

  // =========================================================================
  // PUBLIC ONLINE APPOINTMENT BOOKING & TRACKING ROUTES
  // =========================================================================

  app.get('/api/public/appointments/config', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const cp = p3.companyProfile;
    const settings = erp.appointmentSettings;
    const perSvc = settings.perServiceSettings || {};
    const unifiedStore = req.app?.locals?.unifiedServicesStore;
    const activeServices = erp.services
      .filter((s) => s.status === 'Active' && s.availability === 'Available' && !s.deletedAt)
      .sort((a, b) => (a.displayOrder ?? 9999) - (b.displayOrder ?? 9999))
      .map((s) => {
        const override = perSvc[s.serviceId];
        const unified = unifiedStore?.getServiceById?.(s.serviceId) ?? unifiedStore?.getServiceById?.(s.serviceCode);
        const resolvedPrice = Number(
          unified?.price ??
            (Number(s.totalCustomerCharge ?? 0) > 0
              ? s.totalCustomerCharge
              : Number(s.customerCharge ?? 0) > 0
                ? s.customerCharge
                : Number(s.serviceCharge ?? 0) + Number(s.govtFee ?? 0) + Number(s.additionalCharges ?? 0))
        );
        return {
          serviceId: s.serviceId,
          serviceCode: s.serviceCode,
          name: unified?.name || s.name,
          categoryName: unified?.categoryName || s.categoryName,
          subcategoryName: unified?.subcategoryName ?? s.subcategoryName ?? null,
          description: unified?.description || s.description || '',
          price: resolvedPrice,
          customerCharge: resolvedPrice,
          totalCustomerCharge: resolvedPrice,
          serviceCharge: Number(unified?.serviceCharge ?? s.serviceCharge ?? 0),
          govtFee: Number(unified?.govtFee ?? s.govtFee ?? 0),
          slaDays: Number(unified?.slaDays ?? s.sla?.expectedDays ?? 3),
          estimatedTimeHours: (unified?.slaDays ?? s.sla?.expectedDays ?? 1) * 24,
          appointmentBookingEnabled: override ? override.bookingEnabled : true,
          isDailyLimitEnabled: Boolean(s.isDailyLimitEnabled),
          dailyBookingLimit:
            typeof s.dailyBookingLimit === 'number' && s.dailyBookingLimit > 0
              ? Math.floor(s.dailyBookingLimit)
              : null,
          requiredDocuments: normalizeRequiredDocuments(s.requiredDocuments, { skipDisabled: true }),
          appointmentSettings: override ?? null,
        };
      });

    return ok(res, {
      appUrl: resolveConfiguredAppBaseUrl(),
      publicBookingEnabled: settings.publicBookingEnabled,
      confirmationMode: settings.confirmationMode,
      otpRequired: Boolean(settings.otpRequired),
      publicSlotsRequireOtp: resolvePublicSlotsRequireOtp(settings),
      dailyCapacity: settings.dailyCapacity,
      slotDurationMinutes: settings.slotDurationMinutes,
      timezone: settings.timezone,
      workingDays: settings.workingDays,
      startTime: settings.startTime,
      endTime: settings.endTime,
      startTimeDisplay: formatTime12h(settings.startTime),
      endTimeDisplay: formatTime12h(settings.endTime),
      lunchBreakEnabled: settings.lunchBreakEnabled !== false,
      lunchStartTime: settings.lunchStartTime || DEFAULT_LUNCH_START_TIME,
      lunchEndTime: settings.lunchEndTime || DEFAULT_LUNCH_END_TIME,
      lunchStartTimeDisplay: formatTime12h(settings.lunchStartTime || DEFAULT_LUNCH_START_TIME),
      lunchEndTimeDisplay: formatTime12h(settings.lunchEndTime || DEFAULT_LUNCH_END_TIME),
      advanceBookingDays: Math.min(PUBLIC_MAX_ADVANCE_BOOKING_DAYS, Math.max(1, settings.advanceBookingDays)),
      publicMaxAdvanceDays: PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
      minAdvanceBookingMinutes: settings.minAdvanceBookingMinutes ?? 30,
      cancelCutoffMinutes: settings.cancelCutoffMinutes ?? 60,
      maxCustomersPerSlot: settings.maxCustomersPerSlot ?? 1,
      maxServicesPerAppointment: resolveMaxServicesPerAppointment(settings),
      perServiceSettings: perSvc,
      holidays: settings.holidays || [],
      appointmentPrefix: p3.globalConfig.prefixes.APPOINTMENT || 'MAP',
      todayIst: getTodayIstDate(),
      company: {
        companyName: MUN_SLIP_COMPANY_NAME,
        addressLine: MUN_SLIP_FULL_ADDRESS,
        postOffice: cp.postOffice,
        policeStation: cp.policeStation,
        district: cp.district,
        stateName: cp.stateName,
        countryName: cp.countryName,
        pinCode: cp.pinCode,
        mobile: MUN_SLIP_MOBILE,
        whatsapp: cp.whatsapp || MUN_SLIP_MOBILE,
        email: MUN_SLIP_EMAIL,
        website: cp.website,
        logoUrl: cp.logoUrl,
      },
      otpContract: {
        version: '2026-12-otp-first',
        requiresServiceBeforeOtp: false,
        sequence: ['MOBILE_OTP', 'SERVICES', 'DATE_SLOT', 'REVIEW', 'CONFIRM'],
      },
      services: activeServices,
    });
  });

  app.post('/api/public/appointments/otp/send', async (req, res) => {
    pruneEphemMaps();
    if (!erp.appointmentSettings.publicBookingEnabled) {
      return failOtp(
        res,
        403,
        'PUBLIC_BOOKING_DISABLED',
        null,
        1,
        'Public online appointment booking is currently disabled by the center.'
      );
    }

    if (rateLimitOptions?.enableRateLimit !== false) {
      const otpPolicy = resolveRateLimitPolicies().public_appointment_otp;
      const ipDecision = await evaluateRequestRateLimit({
        req,
        policy: otpPolicy,
        backend: rateLimitOptions?.rateLimitBackend,
        localBucketsMap: securityStore.rateLimitBuckets,
        dedupeKey: 'public_appointment_otp',
      });
      applyRateLimitHeaders(res, ipDecision);
      if (!ipDecision.allowed) {
        if (ipDecision.unavailable) {
          return failOtp(
            res,
            503,
            'RATE_LIMIT_UNAVAILABLE',
            null,
            1,
            'Service is temporarily unavailable. Please try again shortly.'
          );
        }
        return failOtp(res, 429, 'OTP_IP_RATE_LIMIT', 'mobile', 1, otpPolicy.message);
      }
    }

    // OTP send intentionally accepts ONLY mobile & bookingSessionId (never requires/validates services).
    const bookingSessionId = sanitizeText(String(req.body?.bookingSessionId || ''));
    const rawMobileInput = String(req.body?.mobile ?? '').trim();
    if (!rawMobileInput || !/^[+\d\s\-()]+$/.test(rawMobileInput)) {
      return failOtp(
        res,
        400,
        'INVALID_MOBILE',
        'mobile',
        1,
        'Enter a valid 10-digit Indian mobile number starting with 6-9.'
      );
    }
    const mobCheck = normalizeAppointmentMobile(rawMobileInput);

    if (!mobCheck.valid) {
      return failOtp(
        res,
        400,
        'INVALID_MOBILE',
        'mobile',
        1,
        mobCheck.message || 'Enter a valid 10-digit Indian mobile number starting with 6-9.'
      );
    }
    if (!bookingSessionId || bookingSessionId.length < 8 || bookingSessionId.length > 120) {
      return failOtp(
        res,
        400,
        'INVALID_SESSION',
        'bookingSessionId',
        1,
        'Invalid booking session identifier. Please refresh and try again.'
      );
    }

    const now = Date.now();
    const mobile = mobCheck.mobile;

    let otpDb: ReturnType<typeof getAppointmentOtpFirestore> = null;
    try {
      otpDb = getAppointmentOtpFirestore();
    } catch (err) {
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return failOtp(
        res,
        status,
        'OTP_SERVICE_UNAVAILABLE',
        null,
        1,
        'Verification service is temporarily unavailable. Please try again shortly.'
      );
    }

    let mobRecent: number[] = [];
    if (otpDb) {
      try {
        const rateSnap = await otpDb.collection(APPOINTMENT_OTP_RATE_LIMITS_COL).doc(mobile).get();
        if (rateSnap.exists) {
          const data = rateSnap.data() as {
            lastSentAtMs?: number;
            timestamps?: number[];
          };
          if (
            typeof data?.lastSentAtMs === 'number' &&
            now - data.lastSentAtMs < OTP_RESEND_COOLDOWN_MS
          ) {
            const retryAfter = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - data.lastSentAtMs)) / 1000);
            return failOtp(
              res,
              429,
              'OTP_RESEND_COOLDOWN',
              'mobile',
              1,
              `Please wait ${retryAfter} seconds before requesting another OTP.`,
              { retryAfterSeconds: retryAfter }
            );
          }
          mobRecent = Array.isArray(data?.timestamps)
            ? data.timestamps.filter((t) => typeof t === 'number' && now - t < MOBILE_SEND_WINDOW_MS)
            : [];
        }
      } catch (err) {
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        return failOtp(
          res,
          status,
          'OTP_SERVICE_UNAVAILABLE',
          null,
          1,
          'Unable to process OTP request right now. Please try again shortly.'
        );
      }
    } else {
      // 45-second resend cooldown per mobile (local/test fallback without Firestore)
      for (const ch of publicOtpChallenges.values()) {
        if (
          ch.mobile === mobile &&
          !ch.consumed &&
          now - ch.createdAtMs < OTP_RESEND_COOLDOWN_MS
        ) {
          const retryAfter = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - ch.createdAtMs)) / 1000);
          return failOtp(
            res,
            429,
            'OTP_RESEND_COOLDOWN',
            'mobile',
            1,
            `Please wait ${retryAfter} seconds before requesting another OTP.`,
            { retryAfterSeconds: retryAfter }
          );
        }
      }
      mobRecent = (mobileSendTimestamps.get(mobile) || []).filter(
        (t) => now - t < MOBILE_SEND_WINDOW_MS
      );
    }

    // Per-mobile window rate limit
    if (mobRecent.length >= MOBILE_MAX_SENDS_PER_WINDOW) {
      void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
        type: 'OTP_RATE_LIMIT',
        severity: 'MEDIUM',
        mobile,
        ip: getClientIp(req),
        bookingSessionId,
        reason: `Exceeded ${MOBILE_MAX_SENDS_PER_WINDOW} OTP sends in 10 minutes`,
        count: mobRecent.length,
      });
      return failOtp(
        res,
        429,
        'OTP_MOBILE_RATE_LIMIT',
        'mobile',
        1,
        'Too many OTP requests for this mobile number. Please wait 10 minutes before retrying.'
      );
    }

    // Strict Fail-Closed Gateway Check BEFORE claiming delivery (ensure cold-start Firestore SMS config is loaded)
    await hydratePhase03IntegrationsFromFirebase(p3);
    const smsCfg = p3.getSmsGatewayConfig();
    if (!isFast2SmsConfigured(smsCfg)) {
      return failOtp(
        res,
        503,
        'SMS_GATEWAY_UNAVAILABLE',
        null,
        1,
        'SMS OTP service is temporarily unavailable. Please try again later.'
      );
    }
    const route = String(smsCfg.route || 'dlt').trim().toLowerCase();
    if ((route === 'dlt' || route === 'dlt_manual') && !resolveFast2SmsTemplateId('PORTAL_LOGIN_OTP', smsCfg)) {
      return failOtp(
        res,
        503,
        'SMS_TEMPLATE_UNAVAILABLE',
        null,
        1,
        'SMS OTP service is temporarily unavailable. Please try again later.'
      );
    }

    const challengeId = `aptotp_${generateToken(12)}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const otp = generateNumericOtp(6);
    const otpHash = hmacOtp(otp, `${challengeId}:${salt}`);

    const challenge: PublicOtpChallengeRecord = {
      challengeId,
      mobile,
      bookingSessionId,
      otpHash,
      salt,
      attempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      verified: false,
      consumed: false,
      createdAtMs: now,
      expiresAtMs: now + OTP_TTL_MS,
    };

    const smsResult = await sendFast2SmsOtp({
      mobile,
      otp,
      purpose: 'PORTAL_LOGIN_OTP',
      runtimeConfig: smsCfg,
    });

    if (!smsResult.sent || smsResult.sandboxMode) {
      return failOtp(
        res,
        smsResult.providerConfigured ? 502 : 503,
        smsResult.providerConfigured ? 'SMS_DELIVERY_FAILED' : 'SMS_GATEWAY_UNAVAILABLE',
        null,
        1,
        'Unable to deliver SMS OTP right now. Please try again shortly.'
      );
    }

    if (otpDb) {
      try {
        await assertRequiredAdminFirestoreWrite(`${APPOINTMENT_OTP_CHALLENGES_COL}/${challengeId}`, async () => {
          const batch = otpDb!.batch();
          batch.set(
            otpDb!.collection(APPOINTMENT_OTP_CHALLENGES_COL).doc(challengeId),
            challenge as unknown as Record<string, unknown>
          );
          batch.set(
            otpDb!.collection(APPOINTMENT_OTP_RATE_LIMITS_COL).doc(mobile),
            {
              mobile,
              lastSentAtMs: now,
              timestamps: [...mobRecent, now],
              updatedAtMs: now,
            }
          );
          await batch.commit();
        });
        void cleanupExpiredAppointmentOtpDocs(otpDb);
      } catch (err) {
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        return failOtp(
          res,
          status,
          'OTP_SERVICE_UNAVAILABLE',
          null,
          1,
          'Unable to process OTP request right now. Please try again shortly.'
        );
      }
    } else {
      publicOtpChallenges.set(challengeId, challenge);
      mobileSendTimestamps.set(mobile, [...mobRecent, now]);
    }

    return ok(
      res,
      {
        challengeId,
        maskedMobile: maskMobile(mobile),
        expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
        resendAfterSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
        provider: 'Fast2SMS',
      },
      `6-digit OTP sent to ${maskMobile(mobile)}.`
    );
  });

  app.post('/api/public/appointments/otp/verify', async (req, res) => {
    pruneEphemMaps();
    if (!erp.appointmentSettings.publicBookingEnabled) {
      return failOtp(
        res,
        403,
        'PUBLIC_BOOKING_DISABLED',
        null,
        1,
        'Public online appointment booking is currently disabled.'
      );
    }

    if (rateLimitOptions?.enableRateLimit !== false) {
      const otpVerifyPolicy = resolveRateLimitPolicies().public_appointment_otp_verify;
      const ipDecision = await evaluateRequestRateLimit({
        req,
        policy: otpVerifyPolicy,
        backend: rateLimitOptions?.rateLimitBackend,
        localBucketsMap: securityStore.rateLimitBuckets,
        dedupeKey: 'public_appointment_otp_verify',
      });
      applyRateLimitHeaders(res, ipDecision);
      if (!ipDecision.allowed) {
        if (ipDecision.unavailable) {
          return failOtp(
            res,
            503,
            'RATE_LIMIT_UNAVAILABLE',
            null,
            1,
            'Service is temporarily unavailable. Please try again shortly.'
          );
        }
        return failOtp(res, 429, 'OTP_VERIFY_RATE_LIMIT', 'otp', 1, otpVerifyPolicy.message);
      }
    }

    const challengeId = sanitizeText(String(req.body?.challengeId || ''));
    const bookingSessionId = sanitizeText(String(req.body?.bookingSessionId || ''));
    const rawOtp = String(req.body?.otp || '').replace(/\D/g, '');
    const rawMobileInput = String(req.body?.mobile ?? '').trim();
    const mobCheck =
      rawMobileInput && /^[+\d\s\-()]+$/.test(rawMobileInput)
        ? normalizeAppointmentMobile(rawMobileInput)
        : { valid: false, mobile: '', message: 'Enter a valid 10-digit Indian mobile number starting with 6-9.' };

    if (!challengeId) {
      return failOtp(res, 400, 'OTP_CHALLENGE_REQUIRED', 'challengeId', 1, 'Please send an OTP to your mobile number first.');
    }
    if (!mobCheck.valid) {
      return failOtp(res, 400, 'INVALID_MOBILE', 'mobile', 1, mobCheck.message || 'Enter a valid 10-digit Indian mobile number starting with 6-9.');
    }
    if (!/^\d{6}$/.test(rawOtp)) {
      return failOtp(res, 400, 'INVALID_OTP_FORMAT', 'otp', 1, 'Enter the 6-digit OTP received via SMS.');
    }

    let otpDb: ReturnType<typeof getAppointmentOtpFirestore> = null;
    try {
      otpDb = getAppointmentOtpFirestore();
    } catch (err) {
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return failOtp(
        res,
        status,
        'OTP_SERVICE_UNAVAILABLE',
        null,
        1,
        'Verification service is temporarily unavailable. Please try again shortly.'
      );
    }

    const now = Date.now();
    if (otpDb) {
      try {
        const challengeRef = otpDb.collection(APPOINTMENT_OTP_CHALLENGES_COL).doc(challengeId);
        const txResult = await otpDb.runTransaction(async (tx) => {
          const snap = await tx.get(challengeRef);
          if (!snap.exists) {
            return {
              ok: false as const,
              status: 400,
              code: 'OTP_CHALLENGE_NOT_FOUND',
              field: 'otp',
              message: 'OTP challenge is invalid or has expired. Please request a new OTP.',
            };
          }
          const ch = snap.data() as PublicOtpChallengeRecord;
          if (now > ch.expiresAtMs) {
            tx.delete(challengeRef);
            return {
              ok: false as const,
              status: 410,
              code: 'OTP_EXPIRED',
              field: 'otp',
              message: 'OTP has expired. Please request a new 6-digit OTP.',
            };
          }
          if (ch.consumed || ch.verified) {
            return {
              ok: false as const,
              status: 400,
              code: 'OTP_ALREADY_USED',
              field: 'otp',
              message: 'This OTP has already been used. Please request a new OTP if needed.',
            };
          }
          if (ch.mobile !== mobCheck.mobile || ch.bookingSessionId !== bookingSessionId) {
            return {
              ok: false as const,
              status: 403,
              code: 'OTP_SESSION_MISMATCH',
              field: 'mobile',
              message: 'Mobile number or booking session does not match the OTP request.',
            };
          }
          if (ch.attempts >= ch.maxAttempts) {
            return {
              ok: false as const,
              status: 429,
              code: 'OTP_MAX_ATTEMPTS',
              field: 'otp',
              message: 'Maximum OTP verification attempts exceeded. Request a new OTP.',
            };
          }

          const candidateHash = hmacOtp(rawOtp, `${ch.challengeId}:${ch.salt}`);
          if (!verifyTimingSafeHex(ch.otpHash, candidateHash)) {
            const nextAttempts = ch.attempts + 1;
            tx.set(challengeRef, { ...ch, attempts: nextAttempts });
            const remaining = Math.max(0, ch.maxAttempts - nextAttempts);
            if (remaining === 0) {
              return {
                ok: false as const,
                status: 429,
                code: 'OTP_MAX_ATTEMPTS',
                field: 'otp',
                message: 'Maximum OTP verification attempts exceeded. Request a new OTP.',
              };
            }
            return {
              ok: false as const,
              status: 400,
              code: 'OTP_INVALID',
              field: 'otp',
              message: `Incorrect OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
            };
          }

          const bookingToken = `apt_tok_${generateToken(24)}`;
          const tokenHash = sha256(bookingToken);
          const tokenRecord: VerifiedBookingTokenRecord = {
            tokenHash,
            mobile: ch.mobile,
            bookingSessionId: ch.bookingSessionId,
            challengeId: ch.challengeId,
            verifiedAt: new Date(now).toISOString(),
            expiresAtMs: now + BOOKING_TOKEN_TTL_MS,
            consumed: false,
          };
          tx.set(challengeRef, { ...ch, verified: true, consumed: true });
          tx.set(
            otpDb!.collection(APPOINTMENT_BOOKING_TOKENS_COL).doc(tokenHash),
            tokenRecord as unknown as Record<string, unknown>
          );
          return { ok: true as const, bookingToken, mobile: ch.mobile };
        });

        if (!txResult.ok) {
          if (txResult.status === 429) {
            void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
              type: 'OTP_MAX_ATTEMPTS',
              severity: 'HIGH',
              mobile: mobCheck.mobile,
              ip: getClientIp(req),
              bookingSessionId,
              reason: txResult.message,
            });
          } else if (txResult.status === 403) {
            void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
              type: 'OTP_SESSION_MISMATCH',
              severity: 'MEDIUM',
              mobile: mobCheck.mobile,
              ip: getClientIp(req),
              bookingSessionId,
              reason: txResult.message,
            });
          }
          return failOtp(res, txResult.status, txResult.code, txResult.field, 1, txResult.message);
        }
        const slotSessionToken = `apt_slot_${generateToken(24)}`;
        await phase1Store.saveSlotSession(getPhase1Firestore(), {
          tokenHash: sha256(slotSessionToken),
          mobile: txResult.mobile,
          bookingSessionId,
          challengeId,
          createdAt: new Date(now).toISOString(),
          expiresAtMs: now + DEFAULT_SLOT_SESSION_TTL_MS,
        });
        return ok(
          res,
          {
            verified: true,
            bookingToken: txResult.bookingToken,
            slotSessionToken,
            verifiedAt: new Date(now).toISOString(),
            expiresAtMs: now + BOOKING_TOKEN_TTL_MS,
            slotSessionExpiresAtMs: now + DEFAULT_SLOT_SESSION_TTL_MS,
            slotSessionExpiresInSeconds: Math.round(DEFAULT_SLOT_SESSION_TTL_MS / 1000),
            expiresInSeconds: Math.round(BOOKING_TOKEN_TTL_MS / 1000),
            mobile: normalizeIndianMobile10(txResult.mobile),
          },
          'Mobile number verified. Select an available slot to confirm your appointment.'
        );
      } catch (err) {
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        return failOtp(
          res,
          status,
          'OTP_SERVICE_UNAVAILABLE',
          null,
          1,
          'Unable to verify OTP right now. Please try again shortly.'
        );
      }
    }

    const ch = publicOtpChallenges.get(challengeId);
    if (!ch) {
      return failOtp(
        res,
        400,
        'OTP_CHALLENGE_NOT_FOUND',
        'otp',
        1,
        'OTP challenge is invalid or has expired. Please request a new OTP.'
      );
    }

    if (now > ch.expiresAtMs) {
      publicOtpChallenges.delete(challengeId);
      return failOtp(
        res,
        410,
        'OTP_EXPIRED',
        'otp',
        1,
        'OTP has expired. Please request a new 6-digit OTP.'
      );
    }
    if (ch.consumed || ch.verified) {
      return failOtp(
        res,
        400,
        'OTP_ALREADY_USED',
        'otp',
        1,
        'This OTP has already been used. Please request a new OTP if needed.'
      );
    }
    if (ch.mobile !== mobCheck.mobile || ch.bookingSessionId !== bookingSessionId) {
      void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
        type: 'OTP_SESSION_MISMATCH',
        severity: 'MEDIUM',
        mobile: mobCheck.mobile,
        ip: getClientIp(req),
        bookingSessionId,
        reason: 'Mobile or session mismatch on OTP verify',
      });
      return failOtp(
        res,
        403,
        'OTP_SESSION_MISMATCH',
        'mobile',
        1,
        'Mobile number or booking session does not match the OTP request.'
      );
    }
    if (ch.attempts >= ch.maxAttempts) {
      void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
        type: 'OTP_MAX_ATTEMPTS',
        severity: 'HIGH',
        mobile: ch.mobile,
        ip: getClientIp(req),
        bookingSessionId,
        reason: 'OTP challenge attempts exhausted',
        count: ch.attempts,
      });
      return failOtp(
        res,
        429,
        'OTP_MAX_ATTEMPTS',
        'otp',
        1,
        'Maximum OTP verification attempts exceeded. Request a new OTP.'
      );
    }

    const candidateHash = hmacOtp(rawOtp, `${ch.challengeId}:${ch.salt}`);
    if (!verifyTimingSafeHex(ch.otpHash, candidateHash)) {
      ch.attempts += 1;
      const remaining = Math.max(0, ch.maxAttempts - ch.attempts);
      if (remaining === 0) {
        void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
          type: 'OTP_MAX_ATTEMPTS',
          severity: 'HIGH',
          mobile: ch.mobile,
          ip: getClientIp(req),
          bookingSessionId,
          reason: 'Maximum OTP verification attempts exceeded',
          count: ch.attempts,
        });
        return failOtp(
          res,
          429,
          'OTP_MAX_ATTEMPTS',
          'otp',
          1,
          'Maximum OTP verification attempts exceeded. Request a new OTP.'
        );
      }
      return failOtp(
        res,
        400,
        'OTP_INVALID',
        'otp',
        1,
        `Incorrect OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
      );
    }

    ch.verified = true;
    ch.consumed = true;

    const bookingToken = `apt_tok_${generateToken(24)}`;
    const tokenHash = sha256(bookingToken);
    verifiedBookingTokens.set(tokenHash, {
      tokenHash,
      mobile: ch.mobile,
      bookingSessionId: ch.bookingSessionId,
      challengeId: ch.challengeId,
      verifiedAt: new Date(now).toISOString(),
      expiresAtMs: now + BOOKING_TOKEN_TTL_MS,
      consumed: false,
    });
    const slotSessionToken = `apt_slot_${generateToken(24)}`;
    await phase1Store.saveSlotSession(getPhase1Firestore(), {
      tokenHash: sha256(slotSessionToken),
      mobile: ch.mobile,
      bookingSessionId: ch.bookingSessionId,
      challengeId: ch.challengeId,
      createdAt: new Date(now).toISOString(),
      expiresAtMs: now + DEFAULT_SLOT_SESSION_TTL_MS,
    });

    return ok(
      res,
      {
        verified: true,
        bookingToken,
        slotSessionToken,
        verifiedAt: new Date(now).toISOString(),
        expiresAtMs: now + BOOKING_TOKEN_TTL_MS,
        slotSessionExpiresAtMs: now + DEFAULT_SLOT_SESSION_TTL_MS,
        slotSessionExpiresInSeconds: Math.round(DEFAULT_SLOT_SESSION_TTL_MS / 1000),
        expiresInSeconds: Math.round(BOOKING_TOKEN_TTL_MS / 1000),
        mobile: normalizeIndianMobile10(ch.mobile),
      },
      'Mobile number verified. Select an available slot to confirm your appointment.'
    );
  });

  app.get('/api/public/appointments/slots', async (req, res) => {
    const requestedDate =
      typeof req.query.date === 'string' && req.query.date.trim()
        ? req.query.date.trim()
        : getTodayIstDate();
    const rawServiceIdsParam =
      typeof req.query.serviceIds === 'string' && req.query.serviceIds.trim()
        ? req.query.serviceIds.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    const singleServiceId =
      typeof req.query.serviceId === 'string' && req.query.serviceId.trim()
        ? req.query.serviceId.trim()
        : undefined;
    const requestedServiceIds =
      rawServiceIdsParam.length > 0
        ? rawServiceIdsParam
        : singleServiceId
          ? [singleServiceId]
          : [];

    if (!isValidIsoDate(requestedDate)) {
      return fail(res, 'Invalid date format. Use YYYY-MM-DD.', 400);
    }

    const slotsRequireOtp = resolvePublicSlotsRequireOtp(erp.appointmentSettings);
    if (slotsRequireOtp) {
      const slotSessionToken = String(req.header('X-Slot-Session-Token') || '').trim();
      const bookingToken = String(req.header('X-Booking-Token') || '').trim();
      const bookingSessionId = String(req.header('X-Booking-Session-Id') || '').trim();
      const reqMobile = normalizeIndianMobile10(String(req.query.mobile || ''));
      let authorized = false;

      if (slotSessionToken) {
        authorized = await phase1Store.verifySlotSession(
          getPhase1Firestore(),
          slotSessionToken,
          reqMobile || undefined
        );
      }

      if (!authorized && bookingToken) {
        const bHash = sha256(bookingToken);
        let bRec: VerifiedBookingTokenRecord | null = verifiedBookingTokens.get(bHash) || null;
        if (!bRec) {
          const db = getFirebaseAdminFirestore();
          if (db) {
            try {
              const snap = await db.collection(APPOINTMENT_BOOKING_TOKENS_COL).doc(bHash).get();
              if (snap.exists) {
                bRec = snap.data() as VerifiedBookingTokenRecord;
              }
            } catch {
              // Fail closed below
            }
          }
        }
        if (
          bRec &&
          !bRec.consumed &&
          Date.now() <= bRec.expiresAtMs &&
          (!bookingSessionId || bRec.bookingSessionId === bookingSessionId) &&
          (!reqMobile || normalizeIndianMobile10(bRec.mobile) === reqMobile)
        ) {
          authorized = true;
        }
      }

      if (!authorized) {
        return fail(
          res,
          'Verify your mobile number via 6-digit SMS OTP in Step 1 before viewing available time slots.',
          401
        );
      }
    }

    const baseSlotMinutes = resolveBaseSlotMinutes(erp.appointmentSettings);
    const reqFamilyMemberCount = clampFamilyMemberCount(req.query.familyMemberCount);
    const reqOptionalKeys = parseOptionalBundleKeys(req.query.selectedOptionalBundleKeys);
    const hasAnnapurnaSvc = requestedServiceIds.some((sid) => {
      const s = erp.services.find((item) => item.serviceId === sid);
      return isAnnapurnaServiceCandidate(s || { serviceId: sid });
    });
    const annapurnaBundle = hasAnnapurnaSvc
      ? computeAnnapurnaBundleTotals({
          config: await loadLiveAnnapurnaBundleConfig(),
          familyMemberCount: reqFamilyMemberCount,
          selectedOptionalKeys: reqOptionalKeys,
          baseSlotMinutes,
        })
      : null;

    const totalDurationMinutes =
      requestedServiceIds.length > 0
        ? requestedServiceIds.reduce((sum, sid) => {
            const s = erp.services.find((item) => item.serviceId === sid);
            if (annapurnaBundle && isAnnapurnaServiceCandidate(s || { serviceId: sid })) {
              return sum + annapurnaBundle.totalMinutes;
            }
            return sum + resolveServiceDurationMinutes(sid, erp.appointmentSettings);
          }, 0)
        : baseSlotMinutes;
    const requiredUnits =
      requestedServiceIds.length > 0
        ? requestedServiceIds.reduce((sum, sid) => {
            const s = erp.services.find((item) => item.serviceId === sid);
            if (annapurnaBundle && isAnnapurnaServiceCandidate(s || { serviceId: sid })) {
              return sum + Math.max(1, annapurnaBundle.totalSlots);
            }
            return (
              sum +
              calculateCapacityUnits(
                resolveServiceDurationMinutes(sid, erp.appointmentSettings),
                baseSlotMinutes
              )
            );
          }, 0)
        : 1;

    await refreshBlackoutsForDate(requestedDate);
    const serviceLimitSummary = await evaluateServiceDailyLimitsForDate(
      requestedDate,
      requestedServiceIds
    );
    const slotInfo = generateSlotsForDate(
      erp,
      requestedDate,
      new Date(),
      requestedServiceIds[0],
      true,
      undefined,
      { maxAdvanceDaysCap: PUBLIC_MAX_ADVANCE_BOOKING_DAYS }
    );
    const effectiveBaseSlotMinutes = slotInfo.slotDurationMinutes || baseSlotMinutes;
    const effectivePublicMax = Math.min(
      PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
      Math.max(1, erp.appointmentSettings.advanceBookingDays)
    );

    const enrichedSlots = slotInfo.slots.map((slot) => {
      if (serviceLimitSummary.isBlocked) {
        const startMin = parseTimeToMinutes(slot.slotStartTime);
        const endMin = startMin + requiredUnits * effectiveBaseSlotMinutes;
        const bookingEndTime = formatMinutesToHHMM(endMin);
        return {
          ...slot,
          status: 'CLOSED' as const,
          availabilityReason: 'BLOCKED' as const,
          isBlocked: true,
          blockedReason: DAILY_LIMIT_REACHED_MESSAGE,
          baseSlotStatus: slot.status,
          bookingEndTime,
          bookingEndTimeDisplay: `${formatTime12h(bookingEndTime)} IST`,
          requiredDurationMinutes: totalDurationMinutes,
          requiredUnits,
          contiguousFit: false,
          unavailableReason: DAILY_LIMIT_REACHED_MESSAGE,
        };
      }
      const validation = validateAppointmentSlotSelection({
        dayInfo: slotInfo,
        slotStartTime: slot.slotStartTime,
        requiredUnits,
        requiredDurationMinutes: totalDurationMinutes,
        baseSlotMinutes: effectiveBaseSlotMinutes,
        effectiveAdvanceDays: effectivePublicMax,
      });
      const startMin = parseTimeToMinutes(slot.slotStartTime);
      const endMin = startMin + requiredUnits * effectiveBaseSlotMinutes;
      const bookingEndTime = validation.ok
        ? validation.bookingEndTime
        : formatMinutesToHHMM(endMin);
      const bookingEndTimeDisplay = formatTime12h(bookingEndTime);
      const status =
        validation.ok
          ? 'AVAILABLE'
          : slot.status === 'PAST' || slot.status === 'CLOSED'
            ? slot.status
            : 'BOOKED';
      return {
        ...slot,
        status,
        baseSlotStatus: slot.status,
        bookingEndTime,
        bookingEndTimeDisplay: `${bookingEndTimeDisplay} IST`,
        requiredDurationMinutes: totalDurationMinutes,
        requiredUnits,
        contiguousFit: validation.ok,
        ...(validation.ok
          ? { slotAllocations: validation.slotAllocations }
          : { unavailableReason: validation.message }),
      };
    });

    return ok(res, {
      ...slotInfo,
      availableSlotsCount: serviceLimitSummary.isBlocked
        ? 0
        : enrichedSlots.filter((s) => s.status === 'AVAILABLE').length,
      serviceDailyLimits: serviceLimitSummary.limits,
      serviceDailyLimitBlocked: serviceLimitSummary.isBlocked,
      blockedServiceLimit: serviceLimitSummary.blockedServiceLimit,
      ...(serviceLimitSummary.isBlocked
        ? { closedReason: DAILY_LIMIT_REACHED_MESSAGE }
        : {}),
      requiredDurationMinutes: totalDurationMinutes,
      requiredUnits,
      slots: enrichedSlots,
      allowPastSlotOverride: false,
      isPublicPortal: true,
      publicMaxAdvanceDays: PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
      publicSlotsRequireOtp: slotsRequireOtp,
      publicBookingEnabled: erp.appointmentSettings.publicBookingEnabled,
      timezone: erp.appointmentSettings.timezone,
    });
  });

  app.post('/api/public/appointments/book', async (req, res) => {
    pruneEphemMaps();
    const settings = erp.appointmentSettings;
    if (!settings.publicBookingEnabled) {
      return fail(res, 'Public online appointment booking is currently disabled.', 403);
    }

    if (rateLimitOptions?.enableRateLimit !== false) {
      const bookPolicy = resolveRateLimitPolicies().public_appointment_book;
      const ipDecision = await evaluateRequestRateLimit({
        req,
        policy: bookPolicy,
        backend: rateLimitOptions?.rateLimitBackend,
        localBucketsMap: securityStore.rateLimitBuckets,
        dedupeKey: 'public_appointment_book',
      });
      applyRateLimitHeaders(res, ipDecision);
      if (!ipDecision.allowed) {
        if (ipDecision.unavailable) {
          return fail(res, formatRateLimitUnavailableMessage(ipDecision), 503);
        }
        return fail(res, bookPolicy.message, 429);
      }
    }

    const rawCustomerName = sanitizeText(String(req.body?.customerName || ''));
    const customerName = rawCustomerName.length >= 2 ? rawCustomerName : 'Applicant';
    const fatherOrHusbandName = sanitizeText(String(req.body?.fatherOrHusbandName || ''));
    const existingCustomerId = sanitizeText(String(req.body?.existingCustomerId || ''));
    const referenceNumber = sanitizeText(String(req.body?.referenceNumber || ''));
    const remarks = sanitizeText(String(req.body?.remarks || '')).slice(0, 400);
    const maxServicesAllowed = resolveMaxServicesPerAppointment(settings);

    const rawServiceIds: string[] = Array.isArray(req.body?.serviceIds)
      ? req.body.serviceIds.map((s: unknown) => sanitizeText(String(s || ''))).filter(Boolean)
      : [];
    const fallbackServiceId = sanitizeText(String(req.body?.serviceId || ''));
    const uniqueServiceIds = Array.from(
      new Set(rawServiceIds.length > 0 ? rawServiceIds : fallbackServiceId ? [fallbackServiceId] : [])
    );

    const appointmentDate = String(req.body?.appointmentDate || '').trim();
    const rawSlotStart = String(req.body?.slotStartTime || '').trim();
    const normalizedInputSlot = rawSlotStart ? normalizeTimeTo24h(rawSlotStart) || rawSlotStart : '';
    const bookingSessionId = sanitizeText(String(req.body?.bookingSessionId || ''));
    const bookingToken = String(req.body?.bookingToken || req.header('X-Booking-Token') || '').trim();
    const mobCheck = normalizeAppointmentMobile(req.body?.mobile);

    if (!mobCheck.valid) {
      return fail(res, mobCheck.message || 'Valid 10-digit mobile number is required.', 400);
    }

    if (rateLimitOptions?.enableRateLimit !== false) {
      const phonePolicy = {
        ...resolveRateLimitPolicies().public_appointment_book,
        maxRequests: 8,
        unverifiedFallbackMax: 8,
        message: 'Too many booking attempts for this mobile number. Please wait a few minutes and retry.',
      };
      const phoneDecision = await evaluateRequestRateLimit({
        req,
        policy: phonePolicy,
        backend: rateLimitOptions?.rateLimitBackend,
        localBucketsMap: securityStore.rateLimitBuckets,
        dedupeKey: `public_appointment_book_phone:${mobCheck.mobile}`,
      });
      if (!phoneDecision.allowed) {
        if (phoneDecision.unavailable) {
          return fail(res, formatRateLimitUnavailableMessage(phoneDecision), 503);
        }
        return fail(res, phonePolicy.message, 429);
      }
    }

    if (uniqueServiceIds.length === 0) {
      return fail(res, 'Please select at least one service.', 400);
    }
    if (uniqueServiceIds.length > maxServicesAllowed) {
      return fail(res, `Maximum ${maxServicesAllowed} services allowed per appointment.`, 400);
    }

    const selectedServices = uniqueServiceIds.map((sid) =>
      erp.services.find(
        (s) =>
          s.serviceId === sid &&
          s.status === 'Active' &&
          s.availability === 'Available' &&
          !s.deletedAt
      )
    );
    if (selectedServices.some((s) => !s)) {
      return fail(res, 'One or more selected services are inactive or unavailable.', 400);
    }
    const resolvedServices = selectedServices.filter((s): s is NonNullable<typeof s> => Boolean(s));
    const service = resolvedServices[0];

    if (!isValidIsoDate(appointmentDate)) {
      return fail(res, 'Valid appointment date (YYYY-MM-DD) is required.', 400);
    }
    if (normalizedInputSlot && parseHhMmToMinutes(normalizedInputSlot) < 0) {
      return fail(res, 'Valid appointment time (12-hour AM/PM IST) is required.', 400);
    }

    const idem = readIdempotencyHeader(req);
    if (idem.present && !idem.valid) {
      return fail(res, 'Invalid Idempotency-Key header format.', 400);
    }
    const requestHash = canonicalizeBookingBodyHash(req.body as Record<string, unknown>);
    const phase1Db = getPhase1Firestore();
    if (idem.present) {
      const lookup = await phase1Store.lookupIdempotency(phase1Db, 'public_book', idem.key, requestHash);
      if (lookup.status === 'MISMATCH') {
        return fail(res, 'Idempotency-Key already used with a different booking payload.', 409, {
          code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
        });
      }
      if (lookup.status === 'REPLAY') {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json(lookup.doc.responseBody);
      }
    }

    let otpDb: ReturnType<typeof getAppointmentOtpFirestore> = null;
    let tokenHash: string | null = null;
    let tokenRecord: VerifiedBookingTokenRecord | null = null;
    if (settings.otpRequired) {
      try {
        otpDb = getAppointmentOtpFirestore();
      } catch (err) {
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        return fail(res, err instanceof Error ? err.message : 'Appointment OTP persistence unavailable.', status);
      }
      if (!bookingToken) {
        return fail(res, 'Please complete 6-digit SMS OTP verification in Step 1 first.', 401);
      }
      tokenHash = sha256(bookingToken);
      if (otpDb) {
        try {
          const tSnap = await otpDb.collection(APPOINTMENT_BOOKING_TOKENS_COL).doc(tokenHash).get();
          if (!tSnap.exists) {
            return fail(res, 'OTP verification token is invalid or expired. Please verify your mobile number again.', 401);
          }
          tokenRecord = tSnap.data() as VerifiedBookingTokenRecord;
        } catch (err) {
          const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
          return fail(res, err instanceof Error ? err.message : 'Unable to verify OTP token.', status);
        }
      } else {
        tokenRecord = verifiedBookingTokens.get(tokenHash) || null;
      }
      if (
        !tokenRecord ||
        tokenRecord.consumed ||
        Date.now() > tokenRecord.expiresAtMs ||
        tokenRecord.mobile !== mobCheck.mobile ||
        (bookingSessionId && tokenRecord.bookingSessionId !== bookingSessionId)
      ) {
        return fail(res, 'OTP verification expired or does not match this mobile number. Please verify again in Step 1.', 401);
      }
    } else {
      otpDb = phase1Db;
    }

    const baseSlotMinutes = resolveBaseSlotMinutes(settings);
    const reqFamilyMemberCount = clampFamilyMemberCount(req.body?.familyMemberCount);
    const reqOptionalKeys = parseOptionalBundleKeys(req.body?.selectedOptionalBundleKeys);
    const includesAnnapurna = resolvedServices.some((svc) => isAnnapurnaServiceCandidate(svc));
    let annapurnaBundleSnap: ReturnType<typeof computeAnnapurnaBundleTotals> | null = null;
    if (includesAnnapurna) {
      const liveCfg = await loadLiveAnnapurnaBundleConfig();
      const nonAnnapurnaMinutes = resolvedServices
        .filter((svc) => !isAnnapurnaServiceCandidate(svc))
        .reduce((sum, svc) => sum + resolveServiceDurationMinutes(svc.serviceId, settings), 0);
      const nonAnnapurnaTasks = resolvedServices.filter((svc) => !isAnnapurnaServiceCandidate(svc)).length;
      const guard = validateAnnapurnaBookingTotals({
        config: liveCfg,
        familyMemberCount: reqFamilyMemberCount,
        selectedOptionalKeys: reqOptionalKeys,
        clientTotalMinutes: req.body?.totalMinutes,
        clientTotalTasks: req.body?.totalTasks,
        clientMinutesPerPerson: req.body?.appliedMinutesPerPerson,
        clientConfigVersion: req.body?.configVersion,
        clientAppliedServiceKeys: Array.isArray(req.body?.appliedServices)
          ? (req.body.appliedServices as Array<{ key?: unknown }>).map((a) => String(a?.key || ''))
          : req.body?.appliedServiceKeys,
        baseSlotMinutes,
        extraServiceMinutes: nonAnnapurnaMinutes,
        extraTaskCount: nonAnnapurnaTasks,
      });
      if (!guard.ok) {
        return fail(
          res,
          `Annapurna bundled services verification failed: ${guard.errors.join(' ')}`,
          422,
          { code: 'ANNAPURNA_BUNDLE_MISMATCH', expectedVersion: guard.expected.configVersion }
        );
      }
      annapurnaBundleSnap = guard.expected;
    }

    const unifiedStore = req.app?.locals?.unifiedServicesStore;
    const publicFeeBreakdown = computeBookingFeeBreakdown({
      items: resolvedServices.map((svc) => ({
        serviceId: svc.serviceId,
        serviceCode: svc.serviceCode,
        name: svc.name,
        unitServiceFee: Number(
          unifiedStore?.getServiceById?.(svc.serviceId)?.price ??
            svc.totalCustomerCharge ??
            svc.customerCharge ??
            0
        ),
        isAnnapurna: Boolean(annapurnaBundleSnap && isAnnapurnaServiceCandidate(svc)),
      })),
      annapurnaBundle: annapurnaBundleSnap,
    });
    const serviceItems: AppointmentServiceItem[] = resolvedServices.map((svc, idx) => {
      const feeSnapshot = publicFeeBreakdown.items[idx].totalFee;
      const isAnn = Boolean(annapurnaBundleSnap && isAnnapurnaServiceCandidate(svc));
      const durationSnapshot = isAnn
        ? annapurnaBundleSnap!.totalMinutes
        : resolveServiceDurationMinutes(svc.serviceId, settings);
      const capacityUnits = isAnn
        ? Math.max(1, annapurnaBundleSnap!.totalSlots)
        : calculateCapacityUnits(durationSnapshot, baseSlotMinutes);
      return {
        itemId: `item-${idx + 1}`,
        serviceId: svc.serviceId,
        serviceCode: svc.serviceCode,
        serviceName: svc.name,
        categoryName: svc.categoryName,
        feeSnapshot,
        durationSnapshot,
        capacityUnits,
        serviceStatus: 'Pending',
      };
    });
    const serviceFee = publicFeeBreakdown.serviceFee;
    const bundleFee = publicFeeBreakdown.bundleFee;
    const totalFee = publicFeeBreakdown.totalFee;
    const totalDurationMinutes = serviceItems.reduce((sum, item) => sum + item.durationSnapshot, 0);
    const totalCapacityUnits = serviceItems.reduce((sum, item) => sum + item.capacityUnits, 0);
    const computedTotalTasks = annapurnaBundleSnap
      ? annapurnaBundleSnap.totalTasks +
        resolvedServices.filter((svc) => !isAnnapurnaServiceCandidate(svc)).length
      : undefined;

    const atomicResult = await erp.runAppointmentAtomic(async () => {
      await refreshBlackoutsForDate(appointmentDate);
      const requestedLimitInputs = getServiceLimitInputs(resolvedServices.map((s) => s.serviceId));
      const requestedLimitIds = requestedLimitInputs.map((s) => s.serviceId);
      const preCheckLimits = await evaluateServiceDailyLimitsForDate(
        appointmentDate,
        requestedLimitIds
      );
      if (preCheckLimits.isBlocked) {
        return {
          errorStatus: 409,
          errorMessage: DAILY_LIMIT_REACHED_MESSAGE,
        };
      }
      const baselineServiceCounts = buildServiceBaselineCountsMap(
        appointmentDate,
        requestedLimitIds
      );
      const dayInfo = generateSlotsForDate(erp, appointmentDate, new Date(), service.serviceId, true, undefined, {
        maxAdvanceDaysCap: PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
      });
      const effectiveBaseSlotMinutes = dayInfo.slotDurationMinutes || baseSlotMinutes;
      const effectivePublicMax = Math.min(PUBLIC_MAX_ADVANCE_BOOKING_DAYS, Math.max(1, settings.advanceBookingDays));

      let slotStartTime = normalizedInputSlot;
      if (!slotStartTime) {
        const firstValid = dayInfo.slots.find((s) =>
          validateAppointmentSlotSelection({
            dayInfo,
            slotStartTime: s.slotStartTime,
            requiredUnits: totalCapacityUnits,
            requiredDurationMinutes: totalDurationMinutes,
            baseSlotMinutes: effectiveBaseSlotMinutes,
            effectiveAdvanceDays: effectivePublicMax,
            serviceLabel: service.name,
          }).ok
        );
        slotStartTime = firstValid?.slotStartTime || dayInfo.slots.find((s) => s.status === 'AVAILABLE')?.slotStartTime || '';
      }

      const validation = validateAppointmentSlotSelection({
        dayInfo,
        slotStartTime,
        requiredUnits: totalCapacityUnits,
        requiredDurationMinutes: totalDurationMinutes,
        baseSlotMinutes: effectiveBaseSlotMinutes,
        effectiveAdvanceDays: effectivePublicMax,
        serviceLabel: service.name,
        allowPastSlotOverride: false,
      });
      if (!validation.ok) {
        if (validation.code === 'DAY_CLOSED') {
          return {
            errorStatus: validation.statusCode,
            errorMessage: validation.message,
            extraData: {
              holidayInfo: dayInfo.holidayInfo,
              closedReason: dayInfo.closedReason,
              nextAvailableWorkingDate: dayInfo.nextAvailableWorkingDate,
              nextAvailableSlot: dayInfo.nextAvailableSlot,
              alternativeDates: getNextAvailableDates(erp, appointmentDate, new Date(), service.serviceId, {
                maxAdvanceDaysCap: PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
              }),
            },
          };
        }
        if (validation.code === 'DAY_FULL') {
          return {
            errorStatus: validation.statusCode,
            errorMessage: validation.message,
            extraData: {
              alternativeDates: getNextAvailableDates(erp, appointmentDate, new Date(), service.serviceId, {
                maxAdvanceDaysCap: PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
              }),
              nextAvailableWorkingDate: dayInfo.nextAvailableWorkingDate,
              nextAvailableSlot: dayInfo.nextAvailableSlot,
            },
          };
        }
        if (validation.code === 'SLOT_FULL' || validation.code === 'CONTIGUOUS_UNAVAILABLE') {
          return {
            errorStatus: validation.statusCode,
            errorMessage: validation.message,
            extraData: {
              alternativeSlots: dayInfo.slots
                .filter((s) =>
                  validateAppointmentSlotSelection({
                    dayInfo,
                    slotStartTime: s.slotStartTime,
                    requiredUnits: totalCapacityUnits,
                    requiredDurationMinutes: totalDurationMinutes,
                    baseSlotMinutes: effectiveBaseSlotMinutes,
                    effectiveAdvanceDays: effectivePublicMax,
                    serviceLabel: service.name,
                  }).ok
                )
                .slice(0, 8),
            },
          };
        }
        return { errorStatus: validation.statusCode, errorMessage: validation.message };
      }

      const requestedSlot = validation.slot;
      if (dayInfo.isPastDate || requestedSlot.status === 'PAST') {
        return {
          errorStatus: 400,
          errorMessage: 'Selected time slot has already passed in IST. Past-slot booking is not allowed on the Public Portal.',
        };
      }
      const slotAllocations = validation.slotAllocations;

      for (const svc of resolvedServices) {
        const duplicateBooking = findDuplicateActiveAppointment(erp, {
          mobile: mobCheck.mobile,
          serviceId: svc.serviceId,
          appointmentDate,
        });
        if (duplicateBooking) {
          return {
            errorStatus: 409,
            errorMessage: `Duplicate booking prevented: Mobile ${mobCheck.mobile} already has an active appointment (${duplicateBooking.appointmentId} · Token ${duplicateBooking.tokenNumber}) for ${svc.name} on ${formatDateDdMmYyyy(appointmentDate)}.`,
          };
        }
      }

      const prevDocSeq = structuredClone(p3.docSequence.exportState());
      const prefix = p3.globalConfig.prefixes.APPOINTMENT || 'MAP';
      let formattedAppointmentId: string;
      if (p3.docSequence.universal.isNewReferenceEnabled('AT')) {
        const bodyIdem = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
        const headerIdem =
          (typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key'].trim()) ||
          (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()) ||
          '';
        try {
          const allocatedAt = await p3.docSequence.universal.allocate('AT', {
            idempotencyKey: bodyIdem || headerIdem || undefined,
            actorUserId: 'PUBLIC_PORTAL',
          });
          formattedAppointmentId = allocatedAt.referenceNo;
        } catch (err) {
          const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
          const msg =
            err instanceof Error
              ? err.message
              : 'Unable to allocate Appointment ID from central reference generator. Nothing was saved.';
          return { errorStatus: status, errorMessage: msg };
        }
      } else {
        formattedAppointmentId = await p3.docSequence.allocateNext('APPOINTMENT', prefix);
      }
      const financialYear = p3.docSequence.getCurrentFinancialYear();
      const tokenAlloc = erp.allocateNextDailyToken(appointmentDate);
      const trackingToken = generateToken(18);
      const trackingTokenHash = sha256(trackingToken);
      const nowIso = new Date().toISOString();

      // Strictly preserve ONLY manually entered Customer ID / Reference No (NO auto-generation or auto-linking in CRM!)
      const resolvedCustomerId = existingCustomerId || undefined;
      const resolvedReferenceNo = referenceNumber || undefined;

      const computedSlotEndTime = validation.bookingEndTime || formatMinutesToHHMM(
        parseTimeToMinutes(requestedSlot.slotStartTime) + Math.max(totalDurationMinutes, totalCapacityUnits * effectiveBaseSlotMinutes)
      );
      const trackingTokenExpiresAt = computeTrackingTokenExpiry(appointmentDate);
      const appUrl = resolveConfiguredAppBaseUrl();
      const qrPayloadPersisted = buildAppointmentQrUrl({
        appUrl,
        appointmentId: formattedAppointmentId,
      });
      const qrPayloadEphemeral = buildAppointmentQrUrl({
        appUrl,
        appointmentId: formattedAppointmentId,
        trackingToken,
      });

      const record: AppointmentRecord = {
        id: erp.nextNumericId('appointment'),
        appointmentId: formattedAppointmentId,
        financialYear,
        tokenNumber: tokenAlloc.tokenNumber,
        tokenSequence: tokenAlloc.tokenSequence,
        bookingSource: 'Public Online Booking',
        confirmationMode: settings.confirmationMode,
        status: 'Confirmed',
        serviceId: service.serviceId,
        serviceCode: service.serviceCode,
        serviceName: service.name,
        categoryName: service.categoryName,
        estimatedCharge: totalFee,
        serviceItems,
        totalServices: serviceItems.length,
        serviceFee,
        bundleFee,
        totalFee,
        appointmentDate,
        slotStartTime: requestedSlot.slotStartTime,
        slotEndTime: computedSlotEndTime,
        slotDurationMinutes: totalDurationMinutes,
        totalDurationMinutes,
        totalCapacityUnits,
        reservedSlots: deriveReservedSlots(slotAllocations),
        requiredDocuments: collectRequiredDocumentsSnapshot({
          serviceRefs: serviceItems.map((item) => ({
            serviceId: item.serviceId,
            serviceCode: item.serviceCode,
            name: item.serviceName,
          })),
          servicesCatalog: erp.services,
          includeAnnapurnaDocs: Boolean(annapurnaBundleSnap),
        }),
        ...(annapurnaBundleSnap
          ? {
              configVersion: annapurnaBundleSnap.configVersion,
              appliedServices: annapurnaBundleSnap.appliedServices,
              appliedMinutesPerPerson: annapurnaBundleSnap.minutesPerPerson,
              familyMemberCount: annapurnaBundleSnap.familyMemberCount,
              totalMinutes: totalDurationMinutes,
              totalSlots: totalCapacityUnits,
              totalTasks: computedTotalTasks,
            }
          : {}),
        customerName,
        fatherOrHusbandName: fatherOrHusbandName || undefined,
        mobile: mobCheck.mobile,
        existingCustomerId: resolvedCustomerId,
        referenceNumber: resolvedReferenceNo,
        remarks: remarks || undefined,
        otpVerified: Boolean(settings.otpRequired && tokenRecord),
        otpVerifiedAt: settings.otpRequired && tokenRecord ? tokenRecord.verifiedAt : null,
        otpChallengeId: settings.otpRequired && tokenRecord ? tokenRecord.challengeId : null,
        assignedStaffId: null,
        assignedStaffName: null,
        assignedCounterCode: null,
        capacityOverride: false,
        capacityOverrideReason: null,
        trackingTokenHash,
        trackingTokenExpiresAt,
        qrPayload: qrPayloadPersisted,
        auditHistory: [
          {
            at: nowIso,
            actorUserId: 'PUBLIC_PORTAL',
            actorRole: 'PUBLIC',
            action: 'BOOKED',
            newValue: `${formatDateDdMmYyyy(appointmentDate)} ${formatTime12h(requestedSlot.slotStartTime)} IST (${tokenAlloc.tokenNumber})`,
            notes: `Confirmed via Public Online Booking (${maskMobile(mobCheck.mobile)}) · ${serviceItems.length} service(s)`,
          },
        ],
        createdBy: 'PUBLIC_PORTAL',
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const baselineSlotUnitsMap = buildSlotBaselineMap(
        appointmentDate,
        slotAllocations,
        effectiveBaseSlotMinutes,
        undefined,
        dayInfo.slots
      );
      const baselineSlotUnits = baselineSlotUnitsMap[requestedSlot.slotStartTime] ?? 0;
      const baselineDayUnits = getActiveUnitsForDay(appointmentDate);
      const deltaUnits = getAppointmentCapacityUnits(record);

      erp.appointments.unshift(record);
      try {
        if (otpDb) {
          const safeAppId = sanitizeKey(record.appointmentId);
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () =>
              otpDb!.runTransaction(async (tx) => {
                const dailyLimitPlan = await phase1Store.prepareServiceDailyLimitReserve({
                  tx,
                  db: otpDb!,
                  date: appointmentDate,
                  services: requestedLimitInputs,
                  baselineCountsByServiceId: baselineServiceCounts,
                  bypassLimit: false,
                });
                if (settings.otpRequired && tokenHash) {
                  const tokenRef = otpDb!.collection(APPOINTMENT_BOOKING_TOKENS_COL).doc(tokenHash);
                  const tSnap = await tx.get(tokenRef);
                  if (!tSnap.exists) {
                    throw new FirestorePersistenceError('OTP verification token is missing or expired.', 401, 'OTP_TOKEN_INVALID');
                  }
                  const liveTok = tSnap.data() as VerifiedBookingTokenRecord;
                  if (
                    liveTok.consumed ||
                    Date.now() > liveTok.expiresAtMs ||
                    liveTok.mobile !== mobCheck.mobile ||
                    (bookingSessionId && liveTok.bookingSessionId !== bookingSessionId)
                  ) {
                    throw new FirestorePersistenceError('OTP verification token was already consumed or mismatched.', 401, 'OTP_TOKEN_CONSUMED');
                  }
                  await phase1Store.reserveSlotInTransaction({
                    tx,
                    db: otpDb!,
                    date: appointmentDate,
                    slotStartTime: requestedSlot.slotStartTime,
                    deltaUnits,
                    slotMaxCapacity: dayInfo.maxCustomersPerSlot,
                    dayMaxCapacity: dayInfo.dailyCapacity,
                    baselineSlotUnits,
                    baselineDayUnits,
                    slotAllocations,
                    baselineSlotUnitsMap,
                  });
                  tx.set(tokenRef, { ...liveTok, consumed: true });
                } else {
                  await phase1Store.reserveSlotInTransaction({
                    tx,
                    db: otpDb!,
                    date: appointmentDate,
                    slotStartTime: requestedSlot.slotStartTime,
                    deltaUnits,
                    slotMaxCapacity: dayInfo.maxCustomersPerSlot,
                    dayMaxCapacity: dayInfo.dailyCapacity,
                    baselineSlotUnits,
                    baselineDayUnits,
                    slotAllocations,
                    baselineSlotUnitsMap,
                  });
                }
                dailyLimitPlan.commit();
                tx.set(
                  otpDb!.collection('appointments').doc(safeAppId),
                  sanitizeAppointmentForFirestore(record) as unknown as Record<string, unknown>
                );
              }),
          });
          if (tokenRecord) tokenRecord.consumed = true;
        } else {
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () => syncAppointmentToFirebase(record),
          });
          if (tokenRecord) tokenRecord.consumed = true;
        }
        syncAllocationsLocally(
          appointmentDate,
          slotAllocations,
          dayInfo.maxCustomersPerSlot,
          dayInfo.dailyCapacity,
          effectiveBaseSlotMinutes,
          dayInfo.slots
        );
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          const idx = erp.appointments.indexOf(record);
          if (idx >= 0) erp.appointments.splice(idx, 1);
          p3.docSequence.hydrateState(prevDocSeq);
          if (tokenRecord && !otpDb) tokenRecord.consumed = false;
        }
        if (err instanceof SlotCapacityConflictError) {
          return { errorStatus: err.statusCode, errorMessage: err.message };
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment booking to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      try {
        await dispatchAppointmentNotifications({
          record,
          eventKey: 'APPOINTMENT_CONFIRMED',
          actorUserId: 'PUBLIC_PORTAL',
          messagePreview: `Appointment ${record.appointmentId} (${record.tokenNumber}) confirmed for ${record.customerName} on ${formatDateDdMmYyyy(record.appointmentDate)} ${requestedSlot.label}.`,
        });
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          const idx = erp.appointments.indexOf(record);
          if (idx >= 0) erp.appointments.splice(idx, 1);
          p3.docSequence.hydrateState(prevDocSeq);
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment notification to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      await phase1Store.appendAuditLog(phase1Db, {
        appointmentId: record.appointmentId,
        action: 'BOOKED',
        actorUserId: 'PUBLIC_PORTAL',
        actorRole: 'PUBLIC',
        before: null,
        after: buildAuditSnapshot(record),
        notes: `Public booking confirmed (${maskMobile(mobCheck.mobile)})`,
        at: nowIso,
      }).catch(() => {});

      onPersistRuntime?.();

      return {
        record,
        trackingToken,
        qrPayloadEphemeral,
      };
    });

    if ('errorStatus' in atomicResult && atomicResult.errorStatus) {
      return fail(
        res,
        atomicResult.errorMessage,
        atomicResult.errorStatus,
        atomicResult.extraData ?? null
      );
    }

    const { record, trackingToken, qrPayloadEphemeral } = atomicResult as {
      record: AppointmentRecord;
      trackingToken: string;
      qrPayloadEphemeral: string;
    };

    const responseSlip = {
      ...buildConfirmationSlip(record, p3),
      qrPayload: qrPayloadEphemeral,
    };
    const responsePayload = {
      success: true,
      message: `Appointment ${record.appointmentId} confirmed automatically! Queue Token: ${record.tokenNumber}.`,
      data: {
        appointment: sanitizeAppointmentForResponse(record),
        trackingToken,
        slip: responseSlip,
      },
      meta: { timestamp: new Date().toISOString() },
    };
    if (idem.present) {
      await phase1Store.saveIdempotency(
        phase1Db,
        'public_book',
        idem.key,
        requestHash,
        201,
        responsePayload as unknown as Record<string, unknown>,
        record.appointmentId
      ).catch(() => {});
    }
    return res.status(201).json(responsePayload);
  });

  const findAppointmentRecordForPublicTracking = async (
    appointmentId: string
  ): Promise<AppointmentRecord | undefined> => {
    const inMem = erp.appointments.find(
      (a) => a.appointmentId.toUpperCase() === appointmentId
    );
    if (inMem && inMem.trackingTokenHash) return inMem;
    const db = getFirebaseAdminFirestore();
    if (db) {
      try {
        const snap = await db.collection('appointments').doc(sanitizeKey(appointmentId)).get();
        if (snap.exists) {
          const data = snap.data() as AppointmentRecord;
          if (data && data.appointmentId) {
            if (!inMem) {
              erp.appointments.unshift(data);
            } else if (!inMem.trackingTokenHash && data.trackingTokenHash) {
              inMem.trackingTokenHash = data.trackingTokenHash;
            }
            return inMem || data;
          }
        }
      } catch {
        // Fall back to in-memory record if Firestore lookup is temporarily unavailable
      }
    }
    return inMem;
  };

  const findAppointmentRecordByTrackingToken = async (
    trackingToken: string
  ): Promise<AppointmentRecord | undefined> => {
    const tokenHash = sha256(trackingToken);
    const inMem = erp.appointments.find(
      (a) =>
        Boolean(a.trackingTokenHash) &&
        verifyTimingSafeHex(a.trackingTokenHash!, tokenHash)
    );
    if (inMem) return inMem;
    const db = getFirebaseAdminFirestore();
    if (db) {
      try {
        const snap = await db
          .collection('appointments')
          .where('trackingTokenHash', '==', tokenHash)
          .limit(1)
          .get();
        if (!snap.empty) {
          const data = snap.docs[0].data() as AppointmentRecord;
          if (data && data.appointmentId) {
            const existsInMem = erp.appointments.find(
              (a) => a.appointmentId.toUpperCase() === data.appointmentId.toUpperCase()
            );
            if (!existsInMem) {
              erp.appointments.unshift(data);
            } else if (!existsInMem.trackingTokenHash && data.trackingTokenHash) {
              existsInMem.trackingTokenHash = data.trackingTokenHash;
            }
            return existsInMem || data;
          }
        }
      } catch {
        // Fall back to in-memory result
      }
    }
    return undefined;
  };

  const computeAppointmentLedgerSummary = (record: AppointmentRecord) => {
    const cleanRef = String(record.referenceNumber || '').trim().toUpperCase();
    const cleanCid = String(record.existingCustomerId || '').trim().toUpperCase();
    const cleanAptId = String(record.appointmentId || '').trim().toUpperCase();
    const linkedCustomer = erp.customers.find((c) => {
      if (c.deletedAt) return false;
      if (cleanCid && c.customerId.toUpperCase() === cleanCid) return true;
      if (cleanRef && getCustomerReferenceNo(c).toUpperCase() === cleanRef) return true;
      return Boolean(record.mobile && c.mobile.slice(-10) === record.mobile.slice(-10));
    });
    const linkedApps = erp.applications.filter((appItem) => {
      const appNo = String(appItem.applicationNo || '').trim().toUpperCase();
      if (!appNo) return false;
      if (cleanRef && appNo === cleanRef) return true;
      return Boolean(cleanAptId && appNo === cleanAptId);
    });
    const appNos = new Set(linkedApps.map((a) => a.applicationNo.toUpperCase()));
    if (cleanRef) appNos.add(cleanRef);
    if (cleanAptId) appNos.add(cleanAptId);
    const linkedPayments = erp.payments.filter((pmt) => {
      if (pmt.isVoided || pmt.isReversed) return false;
      if (pmt.verificationStatus === 'Rejected' || pmt.verificationStatus === 'Voided' || pmt.verificationStatus === 'Reversed') {
        return false;
      }
      const pmtAppNo = String(pmt.applicationNo || '').trim().toUpperCase();
      return Boolean(pmtAppNo && appNos.has(pmtAppNo));
    });
    const estimatedFee = Number(
      record.totalFee ?? record.estimatedCharge ?? 0
    );
    const totalBilled = linkedApps.reduce(
      (sum, a) => {
        const gross = Number(a.grossBillAmount ?? a.serviceSnapshot?.customerChargeSnapshot ?? 0);
        const discount = Number(a.discountAmount ?? 0);
        return sum + Math.max(0, gross - discount);
      },
      0
    );
    const totalPaid = linkedPayments.reduce(
      (sum, p) => sum + Number(p.signedAmount ?? p.amount ?? 0),
      0
    );
    const effectiveBase = totalBilled > 0 ? totalBilled : estimatedFee;
    const totalDue = Math.max(0, Number((effectiveBase - totalPaid).toFixed(2)));
    let paymentStatus: 'Paid' | 'Partially Paid' | 'Pay at Counter' | 'Pending' = 'Pay at Counter';
    if (effectiveBase > 0 && totalPaid >= effectiveBase) {
      paymentStatus = 'Paid';
    } else if (totalPaid > 0 && totalPaid < effectiveBase) {
      paymentStatus = 'Partially Paid';
    } else if (totalBilled > 0) {
      paymentStatus = 'Pending';
    }
    return {
      linkedCustomer: linkedCustomer
        ? {
            customerId: linkedCustomer.customerId,
            referenceNo: getCustomerReferenceNo(linkedCustomer),
            fullName: linkedCustomer.fullName,
            mobile: linkedCustomer.mobile,
            whatsapp: linkedCustomer.whatsapp || '',
            village: linkedCustomer.village || '',
            status: linkedCustomer.status,
            verificationStatus: linkedCustomer.verificationStatus,
          }
        : null,
      estimatedFee: Number(estimatedFee.toFixed(2)),
      totalBilled: Number(totalBilled.toFixed(2)),
      totalPaid: Number(totalPaid.toFixed(2)),
      totalDue,
      paymentStatus,
      linkedApplications: linkedApps.slice(0, 20).map((a) => ({
        applicationNo: a.applicationNo,
        status: a.status,
        serviceName: a.serviceSnapshot?.name || '',
        billAmount: Math.max(
          0,
          Number(a.grossBillAmount ?? a.serviceSnapshot?.customerChargeSnapshot ?? 0) -
            Number(a.discountAmount ?? 0)
        ),
        createdAt: a.createdAt,
      })),
      linkedPayments: linkedPayments.slice(0, 20).map((p) => ({
        transactionId: p.transactionId,
        receiptNo: p.receiptNo,
        applicationNo: p.applicationNo,
        amount: Number(p.signedAmount ?? p.amount ?? 0),
        paymentMethod: p.paymentMethod,
        verificationStatus: p.verificationStatus,
        recordedAt: p.recordedAt,
      })),
    };
  };

  const redactPublicAuditActor = (ev: { action: string; actorRole?: string; at: string }) => {
    const role = String(ev.actorRole || '').toUpperCase();
    const actorLabel =
      role === 'PUBLIC' || role === 'GUEST'
        ? 'Online Booking'
        : role === 'CUSTOMER'
          ? 'Customer Portal'
          : 'MUN COMPUTER Desk';
    return {
      action: ev.action,
      actorUserId: actorLabel,
      at: ev.at,
    };
  };

  const buildPublicSlipLookupMatch = (
    record: AppointmentRecord,
    matchedBy: 'trackingToken' | 'appointmentIdAndMobile',
    trackingTokenProvided: boolean
  ) => {
    const base = buildPublicConfirmationSlip(record, p3, { revealVerifiedFields: false });
    const ledger = computeAppointmentLedgerSummary(record);
    const maskedName = maskCustomerName(record.customerName);
    const maskedMobile = maskMobile(record.mobile);
    return {
      mode: 'public' as const,
      masked: true,
      matchedBy,
      trackingTokenProvided,
      appointment: {
        ...sanitizePublicAppointment(record),
        customerName: maskedName,
        customerNameMasked: maskedName,
        mobile: maskedMobile,
        mobileMasked: maskedMobile,
        existingCustomerId: '',
        referenceNumber: '',
        paymentStatus: ledger.paymentStatus,
      },
      slip: {
        ...base,
        customerName: maskedName,
        customerNameMasked: maskedName,
        mobile: maskedMobile,
        mobileMasked: maskedMobile,
        existingCustomerId: '',
        referenceNumber: '',
        paymentStatus: ledger.paymentStatus,
        auditHistory: (base.auditHistory || []).map(redactPublicAuditActor),
      },
      payment: {
        status: ledger.paymentStatus,
        estimatedFee: ledger.estimatedFee,
      },
    };
  };

  const resolvePublicSlipLookupRecord = async (
    req: Request,
    res: Response
  ): Promise<
    | {
        ok: true;
        record: AppointmentRecord;
        matchedBy: 'trackingToken' | 'appointmentIdAndMobile';
        trackingTokenProvided: boolean;
      }
    | { ok: false }
  > => {
    if (rateLimitOptions?.enableRateLimit !== false) {
      const trackPolicy = resolveRateLimitPolicies().public_appointment_track;
      const ipDecision = await evaluateRequestRateLimit({
        req,
        policy: trackPolicy,
        backend: rateLimitOptions?.rateLimitBackend,
        localBucketsMap: securityStore.rateLimitBuckets,
        dedupeKey: 'public_appointment_slip_lookup',
      });
      applyRateLimitHeaders(res, ipDecision);
      if (!ipDecision.allowed) {
        if (ipDecision.unavailable) {
          fail(res, formatRateLimitUnavailableMessage(ipDecision), 503);
          return { ok: false };
        }
        fail(res, trackPolicy.message, 429);
        return { ok: false };
      }
    }

    const appointmentId = sanitizeText(
      String(req.query.appointmentId || req.query.bookingId || req.query.trackAppointment || '')
    ).toUpperCase();
    const trackingToken = String(
      req.query.trackingToken || req.query.token || req.query.t || ''
    ).trim();
    const rawMobile = String(req.query.mobile || '').trim();

    if (!trackingToken && !(appointmentId && rawMobile)) {
      fail(
        res,
        'Provide a valid Tracking Token, or both Appointment ID and registered 10-digit Mobile Number.',
        400
      );
      return { ok: false };
    }

    let normalizedMobile = '';
    if (rawMobile) {
      const mobCheck = normalizeAppointmentMobile(rawMobile);
      if (!mobCheck.valid) {
        fail(res, mobCheck.message || 'Enter a valid 10-digit Indian mobile number.', 400);
        return { ok: false };
      }
      normalizedMobile = mobCheck.mobile;
    }

    if (trackingToken) {
      const record = appointmentId
        ? await findAppointmentRecordForPublicTracking(appointmentId)
        : await findAppointmentRecordByTrackingToken(trackingToken);

      if (!record) {
        fail(res, 'No matching appointment slip found.', 404);
        return { ok: false };
      }

      const tokenMatches =
        Boolean(record.trackingTokenHash) &&
        verifyTimingSafeHex(record.trackingTokenHash!, sha256(trackingToken));

      if (!tokenMatches) {
        void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
          type: 'TRACKING_TOKEN_INVALID',
          severity: 'MEDIUM',
          ip: getClientIp(req),
          appointmentId: appointmentId || record.appointmentId,
          reason: 'Invalid tracking token presented on public slip-lookup',
        });
        fail(res, 'No matching appointment slip found.', 404);
        return { ok: false };
      }

      if (isTrackingTokenExpired(record)) {
        void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
          type: 'TRACKING_TOKEN_EXPIRED',
          severity: 'LOW',
          ip: getClientIp(req),
          appointmentId: record.appointmentId,
          reason: 'Expired tracking token presented on public slip-lookup',
        });
        fail(
          res,
          'Tracking link has expired. Please contact MUN COMPUTER desk for assistance.',
          410
        );
        return { ok: false };
      }

      if (normalizedMobile && record.mobile !== normalizedMobile) {
        fail(res, 'No matching appointment slip found.', 404);
        return { ok: false };
      }

      return {
        ok: true,
        record,
        matchedBy: 'trackingToken',
        trackingTokenProvided: true,
      };
    }

    // Appointment ID + exact 10-digit mobile match (no enumeration on mismatch)
    const record = await findAppointmentRecordForPublicTracking(appointmentId);
    if (!record || record.mobile !== normalizedMobile) {
      fail(res, 'No matching appointment slip found.', 404);
      return { ok: false };
    }

    return {
      ok: true,
      record,
      matchedBy: 'appointmentIdAndMobile',
      trackingTokenProvided: false,
    };
  };

  app.get('/api/public/appointments/slip-lookup', async (req, res) => {
    const resolved = await resolvePublicSlipLookupRecord(req, res);
    if (!resolved.ok) return;
    const match = buildPublicSlipLookupMatch(
      resolved.record,
      resolved.matchedBy,
      resolved.trackingTokenProvided
    );
    return ok(res, {
      ...match,
      count: 1,
      results: [match],
    });
  });

  app.get('/api/public/appointments/slip-lookup.pdf', async (req, res) => {
    const resolved = await resolvePublicSlipLookupRecord(req, res);
    if (!resolved.ok) return;
    const ledger = computeAppointmentLedgerSummary(resolved.record);
    try {
      const pdfBuf = await generateAppointmentSlipPdfBuffer(resolved.record, p3, {
        publicMasked: true,
        trackingToken: null,
        maskCustomerName: true,
        paymentStatusLabel: ledger.paymentStatus,
        paidAmount: ledger.totalPaid,
        balanceDue: ledger.totalDue,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="MUN_Appointment_${resolved.record.appointmentId}.pdf"`
      );
      return res.status(200).send(pdfBuf);
    } catch (err) {
      return fail(
        res,
        err instanceof Error ? err.message : 'Unable to generate PDF slip.',
        500
      );
    }
  });

  app.get('/api/public/appointments/track', async (req, res) => {
    if (rateLimitOptions?.enableRateLimit !== false) {
      const trackPolicy = resolveRateLimitPolicies().public_appointment_track;
      const ipDecision = await evaluateRequestRateLimit({
        req,
        policy: trackPolicy,
        backend: rateLimitOptions?.rateLimitBackend,
        localBucketsMap: securityStore.rateLimitBuckets,
        dedupeKey: 'public_appointment_track',
      });
      applyRateLimitHeaders(res, ipDecision);
      if (!ipDecision.allowed) {
        if (ipDecision.unavailable) {
          return fail(res, formatRateLimitUnavailableMessage(ipDecision), 503);
        }
        return fail(res, trackPolicy.message, 429);
      }
    }

    const appointmentId = sanitizeText(
      String(req.query.appointmentId || req.query.bookingId || req.query.trackAppointment || '')
    ).toUpperCase();
    const trackingToken = String(
      req.query.trackingToken || req.query.token || req.query.t || ''
    ).trim();
    const rawMobile = String(req.query.mobile || '').trim();

    if (!trackingToken) {
      return fail(
        res,
        'Valid tracking token is required. Mobile-only appointment tracking is disabled for privacy protection.',
        403
      );
    }

    const record = appointmentId
      ? await findAppointmentRecordForPublicTracking(appointmentId)
      : await findAppointmentRecordByTrackingToken(trackingToken);
    if (!record) {
      return fail(res, 'Appointment not found.', 404);
    }

    const tokenMatches =
      Boolean(record.trackingTokenHash) &&
      verifyTimingSafeHex(record.trackingTokenHash!, sha256(trackingToken));

    if (!tokenMatches) {
      void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
        type: 'TRACKING_TOKEN_INVALID',
        severity: 'MEDIUM',
        ip: getClientIp(req),
        appointmentId: appointmentId || record.appointmentId,
        reason: 'Invalid tracking token presented on /track',
      });
      return fail(
        res,
        'Invalid tracking token for this appointment.',
        403
      );
    }

    if (isTrackingTokenExpired(record)) {
      void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
        type: 'TRACKING_TOKEN_EXPIRED',
        severity: 'LOW',
        ip: getClientIp(req),
        appointmentId,
        reason: 'Expired tracking token presented on /track',
      });
      return fail(
        res,
        'Tracking link has expired. Please contact MUN COMPUTER desk for assistance.',
        410
      );
    }

    if (rawMobile) {
      const mobCheck = normalizeAppointmentMobile(rawMobile);
      if (!mobCheck.valid || mobCheck.mobile !== record.mobile) {
        return fail(
          res,
          'Registered 10-digit mobile number does not match this appointment.',
          403
        );
      }
    }

    return ok(res, {
      appointment: sanitizePublicAppointment(record),
      slip: buildPublicConfirmationSlip(record, p3, { revealVerifiedFields: true }),
    });
  });

  app.get('/api/public/appointments/:appointmentId/slip.pdf', async (req, res) => {
    if (rateLimitOptions?.enableRateLimit !== false) {
      const trackPolicy = resolveRateLimitPolicies().public_appointment_track;
      const ipDecision = await evaluateRequestRateLimit({
        req,
        policy: trackPolicy,
        backend: rateLimitOptions?.rateLimitBackend,
        localBucketsMap: securityStore.rateLimitBuckets,
        dedupeKey: 'public_appointment_track',
      });
      applyRateLimitHeaders(res, ipDecision);
      if (!ipDecision.allowed) {
        if (ipDecision.unavailable) {
          return fail(res, formatRateLimitUnavailableMessage(ipDecision), 503);
        }
        return fail(res, trackPolicy.message, 429);
      }
    }

    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const trackingToken = String(
      req.query.trackingToken || req.query.token || req.query.t || ''
    ).trim();
    const rawMobile = String(req.query.mobile || '').trim();

    if (!trackingToken) {
      return fail(
        res,
        'Valid tracking token is required to download slip PDF. Mobile-only lookup is disabled.',
        403
      );
    }

    const record = await findAppointmentRecordForPublicTracking(appointmentId);
    if (!record) {
      return fail(res, 'Appointment not found.', 404);
    }

    const tokenMatches =
      Boolean(record.trackingTokenHash) &&
      verifyTimingSafeHex(record.trackingTokenHash!, sha256(trackingToken));

    if (!tokenMatches) {
      void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
        type: 'TRACKING_TOKEN_INVALID',
        severity: 'MEDIUM',
        ip: getClientIp(req),
        appointmentId,
        reason: 'Invalid tracking token presented on public slip.pdf',
      });
      return fail(res, 'Invalid tracking token to download slip PDF.', 403);
    }

    if (isTrackingTokenExpired(record)) {
      void phase1Store.recordSecurityFlag(getPhase1Firestore(), {
        type: 'TRACKING_TOKEN_EXPIRED',
        severity: 'LOW',
        ip: getClientIp(req),
        appointmentId,
        reason: 'Expired tracking token presented on public slip.pdf',
      });
      return fail(
        res,
        'Tracking link has expired. Please contact MUN COMPUTER desk for assistance.',
        410
      );
    }

    if (rawMobile) {
      const mobCheck = normalizeAppointmentMobile(rawMobile);
      if (!mobCheck.valid || mobCheck.mobile !== record.mobile) {
        return fail(res, 'Registered 10-digit mobile number does not match this appointment.', 403);
      }
    }

    try {
      const pdfBuf = await generateAppointmentSlipPdfBuffer(record, p3, {
        publicMasked: true,
        trackingToken,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="MUN_Appointment_${record.appointmentId}.pdf"`
      );
      return res.status(200).send(pdfBuf);
    } catch (err) {
      return fail(
        res,
        err instanceof Error ? err.message : 'Unable to generate PDF slip.',
        500
      );
    }
  });

  // =========================================================================
  // ADMIN / STAFF PROTECTED APPOINTMENT ROUTES
  // =========================================================================

  app.get('/api/appointments/slip-lookup', requireAuth, requireAppointmentPerm('VIEW'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (actor.role === 'CUSTOMER') {
      return fail(
        res,
        'Forbidden: Customers cannot run staff appointment slip lookups.',
        403
      );
    }

    const rawQ = String(req.query.q || '').trim();
    const explicitAppId = sanitizeText(
      String(req.query.appointmentId || req.query.bookingId || '')
    ).toUpperCase();
    const explicitToken = String(
      req.query.trackingToken || req.query.token || req.query.t || ''
    ).trim();
    const explicitMobile = String(req.query.mobile || '').trim();

    if (!rawQ && !explicitAppId && !explicitToken && !explicitMobile) {
      return fail(
        res,
        'Enter an Appointment ID, Tracking Token, or 10-digit Mobile Number to search.',
        400
      );
    }

    let matchedRecords: AppointmentRecord[] = [];
    let matchedBy: 'appointmentId' | 'trackingToken' | 'mobile' = 'appointmentId';

    const matchByAppointmentId = async (candidate: string) => {
      const upper = sanitizeText(candidate).toUpperCase();
      if (!upper) return [];
      const found = await findAppointmentRecordForPublicTracking(upper);
      return found ? [found] : [];
    };

    const matchByToken = async (candidate: string) => {
      const clean = candidate.trim();
      if (!clean) return [];
      const found = await findAppointmentRecordByTrackingToken(clean);
      return found ? [found] : [];
    };

    const matchByMobile = (candidate: string) => {
      const mobCheck = normalizeAppointmentMobile(candidate);
      if (!mobCheck.valid) return [];
      return erp.appointments
        .filter((a) => a.mobile === mobCheck.mobile)
        .sort((a, b) => {
          if (a.appointmentDate !== b.appointmentDate) {
            return b.appointmentDate.localeCompare(a.appointmentDate);
          }
          return (b.tokenSequence || 0) - (a.tokenSequence || 0);
        });
    };

    if (explicitAppId) {
      matchedRecords = await matchByAppointmentId(explicitAppId);
      matchedBy = 'appointmentId';
    } else if (explicitToken) {
      matchedRecords = await matchByToken(explicitToken);
      matchedBy = 'trackingToken';
    } else if (explicitMobile) {
      const mobCheck = normalizeAppointmentMobile(explicitMobile);
      if (!mobCheck.valid) {
        return fail(res, mobCheck.message || 'Enter a valid 10-digit Indian mobile number.', 400);
      }
      matchedRecords = matchByMobile(mobCheck.mobile);
      matchedBy = 'mobile';
    } else {
      // Unified smart lookup across Appointment ID -> Mobile Number -> Tracking Token
      const digitsOnly = rawQ.replace(/\D/g, '');
      const mobCheck = normalizeAppointmentMobile(rawQ);
      if (mobCheck.valid && digitsOnly.length >= 10 && digitsOnly.length <= 12) {
        matchedRecords = matchByMobile(mobCheck.mobile);
        matchedBy = 'mobile';
      }
      if (matchedRecords.length === 0) {
        matchedRecords = await matchByAppointmentId(rawQ);
        matchedBy = 'appointmentId';
      }
      if (matchedRecords.length === 0) {
        matchedRecords = await matchByToken(rawQ);
        matchedBy = 'trackingToken';
      }
    }

    if (matchedRecords.length === 0) {
      return fail(res, 'No matching appointment slip found.', 404);
    }

    const results = matchedRecords.map((record) => {
      const ledger = computeAppointmentLedgerSummary(record);
      const slip = buildConfirmationSlip(record, p3);
      return {
        mode: 'staff' as const,
        masked: false,
        matchedBy,
        appointment: {
          ...sanitizeAppointmentForResponse(record),
          existingCustomerId:
            record.existingCustomerId || ledger.linkedCustomer?.customerId || '',
          referenceNumber:
            record.referenceNumber || ledger.linkedCustomer?.referenceNo || '',
          paymentStatus: ledger.paymentStatus,
        },
        slip: {
          ...slip,
          existingCustomerId:
            slip.existingCustomerId || ledger.linkedCustomer?.customerId || '',
          referenceNumber:
            slip.referenceNumber || ledger.linkedCustomer?.referenceNo || '',
          paymentStatus: ledger.paymentStatus,
        },
        customer: ledger.linkedCustomer,
        ledger: {
          paymentStatus: ledger.paymentStatus,
          estimatedFee: ledger.estimatedFee,
          totalBilled: ledger.totalBilled,
          totalPaid: ledger.totalPaid,
          totalDue: ledger.totalDue,
          linkedApplications: ledger.linkedApplications,
          linkedPayments: ledger.linkedPayments,
        },
      };
    });

    return ok(res, {
      ...results[0],
      query: rawQ || explicitAppId || explicitMobile || '[token]',
      count: results.length,
      results,
    });
  });

  app.get('/api/appointments/settings', requireAuth, requireAppointmentPerm('VIEW'), (_req, res) => {
    return ok(res, {
      settings: erp.appointmentSettings,
      appointmentPrefix: p3.globalConfig.prefixes.APPOINTMENT || 'MAP',
      publicBookingPath: '?bookAppointment=1',
    });
  });

  app.get('/api/appointments/security-flags', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      actor.role !== 'ADMIN' &&
      actor.role !== 'MANAGER' &&
      !securityStore.isMasterAdminUser(actor)
    ) {
      return fail(res, 'Forbidden: Admin or Manager access required to view appointment security flags.', 403);
    }
    const flags = await phase1Store.listSecurityFlags(getPhase1Firestore(), 100);
    return ok(res, { flags });
  });

  app.patch('/api/appointments/security-flags/:flagId/resolve', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (actor.role !== 'ADMIN' && !securityStore.isMasterAdminUser(actor)) {
      return fail(res, 'Forbidden: Only Admin can resolve appointment security flags.', 403);
    }
    const flagId = sanitizeText(String(req.params.flagId || ''));
    const updated = await phase1Store.resolveSecurityFlag(getPhase1Firestore(), flagId, actor.userId);
    if (!updated) return fail(res, 'Security flag not found.', 404);
    return ok(res, { flag: updated }, 'Security flag marked as resolved.');
  });

  app.get('/api/appointments/:appointmentId/audit-logs', requireAuth, requireAppointmentPerm('VIEW'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (actor.role === 'CUSTOMER') {
      return fail(res, 'Forbidden: Customers cannot view internal appointment audit logs.', 403);
    }
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const record = erp.appointments.find((a) => a.appointmentId.toUpperCase() === appointmentId);
    if (!record) {
      return fail(res, 'Appointment not found.', 404);
    }
    const logs = await phase1Store.listAuditLogs(getPhase1Firestore(), record.appointmentId);
    return ok(res, {
      appointmentId: record.appointmentId,
      auditLogs: logs,
      legacyAuditCount: Array.isArray(record.auditHistory) ? record.auditHistory.length : 0,
    });
  });

  app.put('/api/appointments/settings', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      !securityStore.isMasterAdminUser(actor) &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT')
    ) {
      return fail(res, 'Forbidden: Missing settings.EDIT permission to modify appointment settings.', 403);
    }

    const cur = erp.appointmentSettings;
    const prevSnapshot = JSON.stringify(cur);

    const nextSlotDuration =
      req.body?.slotDurationMinutes !== undefined
        ? Math.trunc(Number(req.body.slotDurationMinutes))
        : cur.slotDurationMinutes;
    const nextAdvanceDays =
      req.body?.advanceBookingDays !== undefined
        ? Math.trunc(Number(req.body.advanceBookingDays))
        : cur.advanceBookingDays;
    const rawStartTime =
      typeof req.body?.startTime === 'string' && req.body.startTime.trim()
        ? req.body.startTime.trim()
        : cur.startTime;
    const rawEndTime =
      typeof req.body?.endTime === 'string' && req.body.endTime.trim()
        ? req.body.endTime.trim()
        : cur.endTime;
    const nextStartTime = normalizeTimeTo24h(rawStartTime) || '';
    const nextEndTime = normalizeTimeTo24h(rawEndTime) || '';

    const nextLunchEnabled =
      typeof req.body?.lunchBreakEnabled === 'boolean'
        ? req.body.lunchBreakEnabled
        : cur.lunchBreakEnabled !== false;
    const rawLunchStartTime =
      typeof req.body?.lunchStartTime === 'string' && req.body.lunchStartTime.trim()
        ? req.body.lunchStartTime.trim()
        : cur.lunchStartTime || DEFAULT_LUNCH_START_TIME;
    const rawLunchEndTime =
      typeof req.body?.lunchEndTime === 'string' && req.body.lunchEndTime.trim()
        ? req.body.lunchEndTime.trim()
        : cur.lunchEndTime || DEFAULT_LUNCH_END_TIME;
    const nextLunchStartTime = normalizeTimeTo24h(rawLunchStartTime) || '';
    const nextLunchEndTime = normalizeTimeTo24h(rawLunchEndTime) || '';

    const nextMinAdvance =
      req.body?.minAdvanceBookingMinutes !== undefined
        ? Math.trunc(Number(req.body.minAdvanceBookingMinutes))
        : cur.minAdvanceBookingMinutes ?? 30;
    const nextCancelCutoff =
      req.body?.cancelCutoffMinutes !== undefined
        ? Math.trunc(Number(req.body.cancelCutoffMinutes))
        : cur.cancelCutoffMinutes ?? 60;
    const nextMaxPerSlot =
      req.body?.maxCustomersPerSlot !== undefined
        ? Math.trunc(Number(req.body.maxCustomersPerSlot))
        : cur.maxCustomersPerSlot ?? 1;

    if (!Number.isFinite(nextSlotDuration) || nextSlotDuration < 5 || nextSlotDuration > 120) {
      return fail(res, 'Slot duration must be between 5 and 120 minutes.', 400);
    }
    if (!Number.isFinite(nextAdvanceDays) || nextAdvanceDays < 1 || nextAdvanceDays > 90) {
      return fail(res, 'Advance booking window must be between 1 and 90 days.', 400);
    }
    if (!Number.isFinite(nextMinAdvance) || nextMinAdvance < 0 || nextMinAdvance > 1440) {
      return fail(res, 'Minimum advance booking notice must be between 0 and 1440 minutes.', 400);
    }
    if (!Number.isFinite(nextCancelCutoff) || nextCancelCutoff < 0 || nextCancelCutoff > 1440) {
      return fail(res, 'Cancel/reschedule cutoff must be between 0 and 1440 minutes.', 400);
    }
    if (!Number.isFinite(nextMaxPerSlot) || nextMaxPerSlot < 1 || nextMaxPerSlot > 20) {
      return fail(res, 'Max customers per slot must be between 1 and 20.', 400);
    }
    const startMin = parseHhMmToMinutes(nextStartTime);
    const endMin = parseHhMmToMinutes(nextEndTime);
    if (startMin < 0 || endMin <= startMin) {
      return fail(res, 'Opening and closing times must be valid IST times with closing after opening.', 400);
    }
    if (nextLunchEnabled) {
      const lStart = parseHhMmToMinutes(nextLunchStartTime);
      const lEnd = parseHhMmToMinutes(nextLunchEndTime);
      if (lStart < 0 || lEnd <= lStart || lStart < startMin || lEnd > endMin) {
        return fail(res, 'Lunch break start/end times must be within office opening and closing hours.', 400);
      }
    }

    const computedCapacity =
      generateOperatingDaySlots({
        startTime: nextStartTime,
        endTime: nextEndTime,
        slotDurationMinutes: nextSlotDuration,
        lunchBreakEnabled: nextLunchEnabled,
        lunchStartTime: nextLunchStartTime,
        lunchEndTime: nextLunchEndTime,
      }).length * nextMaxPerSlot;

    const nextDailyCapacity =
      req.body?.dailyCapacity !== undefined
        ? Math.trunc(Number(req.body.dailyCapacity))
        : req.body?.startTime !== undefined ||
          req.body?.endTime !== undefined ||
          req.body?.slotDurationMinutes !== undefined ||
          req.body?.lunchBreakEnabled !== undefined ||
          req.body?.lunchStartTime !== undefined ||
          req.body?.lunchEndTime !== undefined ||
          req.body?.maxCustomersPerSlot !== undefined
        ? Math.max(1, computedCapacity)
        : cur.dailyCapacity;

    if (!Number.isFinite(nextDailyCapacity) || nextDailyCapacity < 1 || nextDailyCapacity > 500) {
      return fail(res, 'Daily capacity must be between 1 and 500.', 400);
    }

    const nextWorkingDays: number[] = Array.isArray(req.body?.workingDays)
      ? Array.from(
          new Set<number>(
            req.body.workingDays
              .map((n: unknown) => Number(n))
              .filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 6)
          )
        )
      : cur.workingDays;
    if (nextWorkingDays.length === 0) {
      return fail(res, 'Select at least one working day.', 400);
    }

    const updated: AppointmentSettings = {
      publicBookingEnabled:
        typeof req.body?.publicBookingEnabled === 'boolean'
          ? req.body.publicBookingEnabled
          : cur.publicBookingEnabled,
      confirmationMode:
        req.body?.confirmationMode === 'MANUAL' ? 'MANUAL' : cur.confirmationMode === 'MANUAL' && req.body?.confirmationMode === undefined ? 'MANUAL' : 'AUTOMATIC',
      otpRequired:
        typeof req.body?.otpRequired === 'boolean' ? req.body.otpRequired : cur.otpRequired,
      publicSlotsRequireOtp:
        typeof req.body?.publicSlotsRequireOtp === 'boolean'
          ? req.body.publicSlotsRequireOtp
          : cur.publicSlotsRequireOtp,
      dailyCapacity: nextDailyCapacity,
      slotDurationMinutes: nextSlotDuration,
      timezone: 'Asia/Kolkata',
      workingDays: nextWorkingDays,
      startTime: nextStartTime,
      endTime: nextEndTime,
      lunchBreakEnabled: nextLunchEnabled,
      lunchStartTime: nextLunchStartTime,
      lunchEndTime: nextLunchEndTime,
      advanceBookingDays: nextAdvanceDays,
      minAdvanceBookingMinutes: nextMinAdvance,
      cancelCutoffMinutes: nextCancelCutoff,
      maxCustomersPerSlot: nextMaxPerSlot,
      slotCapMode:
        req.body?.slotCapMode !== undefined
          ? resolveSlotCapMode(req.body.slotCapMode)
          : resolveSlotCapMode(cur.slotCapMode),
      perServiceSettings: cur.perServiceSettings || {},
      holidays: cur.holidays || [],
      updatedAt: new Date().toISOString(),
      updatedBy: actor.userId,
    };

    const prevSettingsRef = erp.appointmentSettings;
    erp.appointmentSettings = updated;

    try {
      await runCoordinatorProtectedDirectWrite({
        collection: 'appointmentSettings',
        docId: 'appointmentSettings',
        label: 'appointmentSettings/default',
        rawBody: req.body,
        writeFn: () => syncAppointmentSettingsToFirebase(erp.appointmentSettings),
      });
    } catch (err) {
      const opCtx = operationContextStorage.getStore();
      if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
        erp.appointmentSettings = prevSettingsRef;
      }
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return fail(res, err instanceof Error ? err.message : 'Unable to persist appointment settings to Cloud Firestore.', status);
    }

    p3.addHistory({
      settingModule: 'Global Configuration',
      settingName: 'Appointment Booking Settings',
      oldValue: prevSnapshot,
      newValue: JSON.stringify(updated),
      changeReason: sanitizeText(String(req.body?.reason || 'Updated appointment booking settings')),
      changedBy: actor.userId,
      approvedBy: actor.userId,
    });
    securityStore.addSecurityLog({
      actorUserId: actor.userId,
      eventType: 'SENSITIVE_ACTION',
      result: 'SUCCESS',
      ipAddress: getClientIp(req),
      deviceInfo: String(req.headers['user-agent'] || 'Web'),
      summary: `Updated Appointment Booking Settings (publicEnabled=${updated.publicBookingEnabled}, capacity=${updated.dailyCapacity}/day, otpRequired=${updated.otpRequired}).`,
    });

    onPersistRuntime?.();
    return ok(res, { settings: updated }, 'Appointment settings saved.');
  });

  // --- Date-Specific Blackout & Partial-Day Leave Blocker Routes ---

  app.get('/api/public/appointments/blackouts', async (req, res) => {
    const date = sanitizeText(String(req.query.date || '')).trim();
    if (!isValidIsoDate(date)) {
      return fail(res, 'Invalid date format. Use YYYY-MM-DD.', 400);
    }
    await refreshBlackoutsForDate(date);
    const rules = getActiveBlackoutsForDate(erp.appointmentBlackouts, date).map((b) => ({
      id: b.id,
      date: b.date,
      blockType: b.blockType,
      ...(b.startTime ? { startTime: b.startTime } : {}),
      ...(b.endTime ? { endTime: b.endTime } : {}),
      ...(b.reason ? { reason: b.reason } : {}),
      isActive: true,
      createdBy: '',
      createdAt: b.createdAt,
    }));
    return ok(res, rules);
  });

  const BULK_RESCHEDULE_EXCLUDED_STATUSES = new Set<AppointmentStatus>([
    'Cancelled',
    'Rescheduled',
    'Completed',
    'No Show',
  ]);

  const computeBulkReschedulePlan = async (
    sourceDate: string,
    targetDate: string
  ): Promise<{
    eligible: AppointmentRecord[];
    preview: BulkReschedulePreviewResponse;
    serviceDeltas: Array<{
      serviceId: string;
      serviceName: string;
      deltaCount: number;
      isDailyLimitEnabled: boolean;
      dailyBookingLimit: number | null;
    }>;
    baselineSourceCounts: Record<string, number>;
    baselineTargetCounts: Record<string, number>;
  }> => {
    const allOnSource = erp.appointments.filter((a) => a.appointmentDate === sourceDate);
    const eligible = allOnSource.filter((a) => !BULK_RESCHEDULE_EXCLUDED_STATUSES.has(a.status));
    const skippedInactiveCount = allOnSource.length - eligible.length;

    const deltaMap = new Map<string, number>();
    for (const apt of eligible) {
      for (const sid of getAppointmentServiceIds(apt)) {
        deltaMap.set(sid, (deltaMap.get(sid) || 0) + 1);
      }
    }

    const serviceIds = Array.from(deltaMap.keys());
    const db = getPhase1Firestore();
    const baselineSourceCounts: Record<string, number> = {};
    const baselineTargetCounts: Record<string, number> = {};
    const liveLimitsById: Record<string, { isDailyLimitEnabled: boolean; dailyBookingLimit: number | null }> = {};

    for (const sid of serviceIds) {
      baselineSourceCounts[sid] = getActiveBookedCountForServiceOnDate(sourceDate, sid);
      baselineTargetCounts[sid] = getActiveBookedCountForServiceOnDate(targetDate, sid);
      const svc = erp.services.find((s) => s.serviceId === sid);
      liveLimitsById[sid] = normalizeServiceDailyLimitConfig(
        svc?.isDailyLimitEnabled,
        svc?.dailyBookingLimit
      );
    }

    if (db && serviceIds.length > 0) {
      try {
        const [dstSnaps, svcSnaps] = await Promise.all([
          Promise.all(
            serviceIds.map((sid) =>
              db
                .collection(DAILY_SERVICE_COUNTS_COLLECTION)
                .doc(buildDailyServiceCountDocId(targetDate, sid))
                .get()
            )
          ),
          Promise.all(
            serviceIds.map((sid) => db.collection('services').doc(sanitizeKey(sid)).get())
          ),
        ]);
        dstSnaps.forEach((snap, idx) => {
          if (snap.exists) {
            const raw = (snap.data() as { count?: unknown })?.count;
            baselineTargetCounts[serviceIds[idx]] = Math.max(0, Math.floor(Number(raw || 0)));
          }
        });
        svcSnaps.forEach((snap, idx) => {
          if (snap.exists) {
            const data = snap.data() as Record<string, unknown>;
            liveLimitsById[serviceIds[idx]] = normalizeServiceDailyLimitConfig(
              data.isDailyLimitEnabled !== undefined
                ? data.isDailyLimitEnabled
                : liveLimitsById[serviceIds[idx]].isDailyLimitEnabled,
              data.dailyBookingLimit !== undefined
                ? data.dailyBookingLimit
                : liveLimitsById[serviceIds[idx]].dailyBookingLimit
            );
          }
        });
      } catch {
        // Fallback to in-memory baseline counts when Firestore is unavailable in local dev/test
      }
    }

    const serviceBreakdown: BulkRescheduleServiceBreakdownItem[] = [];
    const serviceDeltas: Array<{
      serviceId: string;
      serviceName: string;
      deltaCount: number;
      isDailyLimitEnabled: boolean;
      dailyBookingLimit: number | null;
    }> = [];

    for (const sid of serviceIds) {
      const moveCount = deltaMap.get(sid) || 0;
      const svc = erp.services.find((s) => s.serviceId === sid);
      const serviceName =
        svc?.name ||
        eligible.find((a) => getAppointmentServiceIds(a).includes(sid))?.serviceName ||
        sid;
      const limitCfg = liveLimitsById[sid] || { isDailyLimitEnabled: false, dailyBookingLimit: null };
      const targetExistingCount = baselineTargetCounts[sid] || 0;
      const targetProjectedCount = targetExistingCount + moveCount;
      const activeLimit =
        limitCfg.isDailyLimitEnabled && limitCfg.dailyBookingLimit !== null && limitCfg.dailyBookingLimit > 0
          ? limitCfg.dailyBookingLimit
          : null;
      const wouldExceedLimit = activeLimit !== null && targetProjectedCount > activeLimit;
      const exceedBy = activeLimit !== null && wouldExceedLimit ? targetProjectedCount - activeLimit : 0;

      serviceBreakdown.push({
        serviceId: sid,
        serviceName,
        moveCount,
        targetExistingCount,
        targetProjectedCount,
        isDailyLimitEnabled: limitCfg.isDailyLimitEnabled,
        dailyBookingLimit: activeLimit,
        wouldExceedLimit,
        exceedBy,
      });
      serviceDeltas.push({
        serviceId: sid,
        serviceName,
        deltaCount: moveCount,
        isDailyLimitEnabled: limitCfg.isDailyLimitEnabled,
        dailyBookingLimit: activeLimit,
      });
    }

    serviceBreakdown.sort(
      (a, b) => Number(b.wouldExceedLimit) - Number(a.wouldExceedLimit) || b.moveCount - a.moveCount
    );
    const conflicts = serviceBreakdown.filter((item) => item.wouldExceedLimit);

    await refreshBlackoutsForDate(targetDate);
    const targetDayInfo = generateSlotsForDate(erp, targetDate, new Date(), undefined, true, undefined, {
      ignoreAdvanceWindow: true,
    });

    return {
      eligible,
      serviceDeltas,
      baselineSourceCounts,
      baselineTargetCounts,
      preview: {
        sourceDate,
        targetDate,
        totalCount: eligible.length,
        skippedInactiveCount,
        appointmentIds: eligible.map((a) => a.appointmentId),
        serviceBreakdown,
        conflicts,
        hasConflicts: conflicts.length > 0,
        targetIsClosed: Boolean(targetDayInfo.isClosed || !targetDayInfo.isWorkingDay),
        targetClosedReason:
          targetDayInfo.closedReason || (!targetDayInfo.isWorkingDay ? 'Non-working day' : null),
      },
    };
  };

  app.post('/api/appointments/bulk-reschedule/preview', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      actor.role !== 'ADMIN' &&
      actor.role !== 'MANAGER' &&
      !securityStore.hasPermission(actor, 'appointments', 'APPROVE')
    ) {
      return fail(res, 'Forbidden: Only Admin or authorized managers can preview bulk reschedule.', 403);
    }

    const sourceDate = sanitizeText(String(req.body?.sourceDate || '')).trim();
    const targetDate = sanitizeText(String(req.body?.targetDate || '')).trim();
    if (!isValidCalendarIsoDate(sourceDate) || !isValidCalendarIsoDate(targetDate)) {
      return fail(res, 'Valid sourceDate and targetDate (YYYY-MM-DD) are required.', 400);
    }
    if (sourceDate === targetDate) {
      return fail(res, 'Source date and target date must be different.', 400);
    }

    const { preview } = await computeBulkReschedulePlan(sourceDate, targetDate);
    return ok(res, preview);
  });

  app.post('/api/appointments/bulk-reschedule', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      actor.role !== 'ADMIN' &&
      actor.role !== 'MANAGER' &&
      !securityStore.hasPermission(actor, 'appointments', 'APPROVE')
    ) {
      return fail(res, 'Forbidden: Only Admin or authorized managers can bulk reschedule appointments.', 403);
    }

    const sourceDate = sanitizeText(String(req.body?.sourceDate || '')).trim();
    const targetDate = sanitizeText(String(req.body?.targetDate || '')).trim();
    const forceOverride = Boolean(req.body?.forceOverride);
    const rawReason = sanitizeText(String(req.body?.reason || '')).trim().slice(0, 300);
    const reason = rawReason || DEFAULT_BULK_RESCHEDULE_REASON;

    if (!isValidCalendarIsoDate(sourceDate) || !isValidCalendarIsoDate(targetDate)) {
      return fail(res, 'Valid sourceDate and targetDate (YYYY-MM-DD) are required.', 400);
    }
    if (sourceDate === targetDate) {
      return fail(res, 'Source date and target date must be different.', 400);
    }
    if (
      forceOverride &&
      actor.role !== 'ADMIN' &&
      !securityStore.isMasterAdminUser(actor) &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT') &&
      !securityStore.hasPermission(actor, 'appointments', 'APPROVE')
    ) {
      return fail(res, 'Forbidden: Force override requires Admin or appointments.APPROVE permission.', 403);
    }

    const atomicResult = await erp.runAppointmentAtomic(async () => {
      const { eligible, preview, serviceDeltas, baselineSourceCounts, baselineTargetCounts } =
        await computeBulkReschedulePlan(sourceDate, targetDate);

      if (eligible.length === 0) {
        return {
          errorStatus: 400,
          errorMessage: `No active appointments found on ${formatDateDdMmYyyy(sourceDate)} to reschedule.`,
        };
      }

      if (!forceOverride && preview.hasConflicts) {
        const conflictList = preview.conflicts
          .map(
            (c) =>
              `${c.serviceName} (${c.serviceId}): ${c.targetProjectedCount}/${c.dailyBookingLimit} (exceeds by ${c.exceedBy})`
          )
          .join('; ');
        return {
          errorStatus: 409,
          errorMessage: `Bulk reschedule aborted: daily booking limit would be exceeded on ${formatDateDdMmYyyy(targetDate)} for ${conflictList}. Enable Force Override to proceed.`,
          extraData: { conflicts: preview.conflicts },
        };
      }

      const prevSnapshots = eligible.map((rec) => structuredClone(rec));
      const nowIso = new Date().toISOString();
      const sortedEligible = [...eligible].sort(
        (a, b) =>
          String(a.slotStartTime || '').localeCompare(String(b.slotStartTime || '')) ||
          Number(a.tokenSequence || 0) - Number(b.tokenSequence || 0)
      );

      for (const record of sortedEligible) {
        const prevDate = record.appointmentDate;
        const prevSlot = record.slotStartTime;
        const nextTok = erp.allocateNextDailyToken(targetDate);
        record.previousBookingDate = prevDate;
        record.rescheduledFromDate = prevDate;
        record.rescheduledFromSlot = prevSlot;
        record.rescheduleReason = reason;
        record.isRescheduled = true;
        record.appointmentDate = targetDate;
        record.tokenNumber = nextTok.tokenNumber;
        record.tokenSequence = nextTok.tokenSequence;
        record.updatedAt = nowIso;
        if (!Array.isArray(record.auditHistory)) record.auditHistory = [];
        record.auditHistory.push({
          at: nowIso,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'RESCHEDULED',
          previousValue: `${formatDateDdMmYyyy(prevDate)} ${formatTime12h(prevSlot)} IST`,
          newValue: `${formatDateDdMmYyyy(targetDate)} ${formatTime12h(prevSlot)} IST (${record.tokenNumber})`,
          reason,
          notes: forceOverride
            ? `Bulk day reschedule (Force Override enabled) by ${actor.userId}`
            : `Bulk day reschedule by ${actor.userId}`,
        });
      }

      const phase1Db = getPhase1Firestore();
      try {
        if (phase1Db) {
          const totalWrites = serviceDeltas.length * 2 + sortedEligible.length;
          if (totalWrites <= 450) {
            await runCoordinatorProtectedDirectWrite({
              collection: 'appointments',
              docId: `BULK_${sourceDate}_TO_${targetDate}`,
              label: `appointments/bulk-reschedule/${sourceDate}->${targetDate}`,
              rawBody: req.body,
              writeFn: () =>
                phase1Db.runTransaction(async (tx) => {
                  const limitPlan = await phase1Store.prepareBulkServiceDailyLimitMove({
                    tx,
                    db: phase1Db,
                    sourceDate,
                    targetDate,
                    items: serviceDeltas,
                    baselineSourceCounts,
                    baselineTargetCounts,
                    forceOverride,
                  });
                  limitPlan.commit();
                  for (const rec of sortedEligible) {
                    const ref = phase1Db.collection('appointments').doc(sanitizeKey(rec.appointmentId));
                    tx.set(ref, sanitizeAppointmentForFirestore(rec) as unknown as Record<string, unknown>);
                  }
                }),
            });
          } else {
            await runCoordinatorProtectedDirectWrite({
              collection: DAILY_SERVICE_COUNTS_COLLECTION,
              docId: `BULK_${sourceDate}_TO_${targetDate}`,
              label: `${DAILY_SERVICE_COUNTS_COLLECTION}/bulk-reschedule/${sourceDate}->${targetDate}`,
              rawBody: req.body,
              writeFn: () =>
                phase1Db.runTransaction(async (tx) => {
                  const limitPlan = await phase1Store.prepareBulkServiceDailyLimitMove({
                    tx,
                    db: phase1Db,
                    sourceDate,
                    targetDate,
                    items: serviceDeltas,
                    baselineSourceCounts,
                    baselineTargetCounts,
                    forceOverride,
                  });
                  limitPlan.commit();
                }),
            });
            for (let i = 0; i < sortedEligible.length; i += 400) {
              const chunk = sortedEligible.slice(i, i + 400);
              const batch = phase1Db.batch();
              for (const rec of chunk) {
                const ref = phase1Db.collection('appointments').doc(sanitizeKey(rec.appointmentId));
                batch.set(ref, sanitizeAppointmentForFirestore(rec) as unknown as Record<string, unknown>);
              }
              await batch.commit();
            }
          }
        }
      } catch (err) {
        for (const snap of prevSnapshots) {
          const idx = erp.appointments.findIndex((a) => a.appointmentId === snap.appointmentId);
          if (idx >= 0) erp.appointments[idx] = snap;
        }
        const status =
          err instanceof SlotCapacityConflictError
            ? err.statusCode
            : err instanceof FirestorePersistenceError
              ? err.statusCode
              : 503;
        const message =
          err instanceof Error
            ? err.message
            : 'Unable to commit bulk reschedule transaction. No appointments were changed.';
        return { errorStatus: status, errorMessage: message };
      }

      if (phase1Db) {
        const snapById = new Map(prevSnapshots.map((s) => [s.appointmentId, s]));
        await Promise.allSettled(
          sortedEligible.map((rec) => {
            const prevRec = snapById.get(rec.appointmentId);
            return phase1Store.appendAuditLog(phase1Db, {
              appointmentId: rec.appointmentId,
              action: 'RESCHEDULED',
              actorUserId: actor.userId,
              actorRole: actor.role,
              before: prevRec ? buildAuditSnapshot(prevRec) : null,
              after: buildAuditSnapshot(rec),
              reason,
              notes: forceOverride
                ? `Bulk day reschedule (${sourceDate} -> ${targetDate}, Force Override) by ${actor.userId}`
                : `Bulk day reschedule (${sourceDate} -> ${targetDate}) by ${actor.userId}`,
              at: nowIso,
            });
          })
        );
      }

      onPersistRuntime?.();

      const notifications = sortedEligible.map((rec) =>
        buildBulkRescheduleNotification({
          appointmentId: rec.appointmentId,
          customerName: rec.customerName,
          mobile: rec.mobile,
          serviceName: rec.serviceName,
          tokenNumber: rec.tokenNumber,
          slotStartTime: rec.slotStartTime,
          slotLabel: rec.slotEndTime
            ? `${formatSlotRange12h(rec.slotStartTime, rec.slotEndTime)} IST`
            : `${formatTime12h(rec.slotStartTime)} IST`,
          previousDate: sourceDate,
          newDate: targetDate,
          reason,
        })
      );

      const sourceDateDisplay = formatDateDdMmYyyy(sourceDate);
      const targetDateDisplay = formatDateDdMmYyyy(targetDate);
      const summaryLines = [
        `MUN COMPUTER — Bulk Reschedule Notice (${sourceDateDisplay} -> ${targetDateDisplay})`,
        `Reason: ${reason}`,
        `Total Shifted: ${notifications.length}`,
        '',
        ...notifications.map(
          (n, idx) =>
            `${idx + 1}. ${n.customerName} (${n.mobile}) | ${n.appointmentId} | Token ${n.tokenNumber} | ${n.serviceName} | ${n.slotLabel}`
        ),
      ];

      const data: BulkRescheduleResultResponse = {
        sourceDate,
        targetDate,
        sourceDateDisplay,
        targetDateDisplay,
        reason,
        forceOverride,
        movedCount: sortedEligible.length,
        skippedInactiveCount: preview.skippedInactiveCount,
        serviceBreakdown: preview.serviceBreakdown,
        notifications,
        summaryText: summaryLines.join('\n'),
      };

      return { data };
    });

    if ('errorStatus' in atomicResult && atomicResult.errorStatus) {
      return res.status(atomicResult.errorStatus).json({
        success: false,
        message: atomicResult.errorMessage,
        ...(atomicResult.extraData ? { data: atomicResult.extraData } : {}),
      });
    }

    return ok(
      res,
      atomicResult.data,
      `Rescheduled ${atomicResult.data!.movedCount} appointment(s) from ${atomicResult.data!.sourceDateDisplay} to ${atomicResult.data!.targetDateDisplay}.`
    );
  });

  app.get('/api/appointments/blackouts', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      !securityStore.hasPermission(actor, 'appointments', 'VIEW') &&
      !securityStore.hasPermission(actor, 'settings', 'VIEW')
    ) {
      return fail(res, 'Forbidden: Missing appointments.VIEW or settings.VIEW permission.', 403);
    }
    await hydrateAppointmentBlackoutsFromFirebase(erp);
    const fromDateRaw = sanitizeText(String(req.query.fromDate || '')).trim();
    const fromDate = isValidIsoDate(fromDateRaw) ? fromDateRaw : getTodayIstDate(new Date());
    const upcoming = sortBlackoutsChronologically(
      (erp.appointmentBlackouts || []).filter((b) => b.isActive && b.date >= fromDate)
    );
    return ok(res, upcoming);
  });

  app.post('/api/appointments/blackouts', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      actor.role !== 'ADMIN' &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT') &&
      !securityStore.hasPermission(actor, 'appointments', 'APPROVE')
    ) {
      return fail(res, 'Forbidden: Only Admin or authorized managers can add blackout rules.', 403);
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return fail(res, 'Invalid request payload. Expected a JSON object.', 400);
    }
    const rawDate = sanitizeText(String(req.body.date || '')).trim();
    if (!isValidCalendarIsoDate(rawDate)) {
      return fail(res, 'Please select a valid date (YYYY-MM-DD).', 400);
    }
    const parsedBlockType = normalizeBlackoutBlockType(req.body.blockType);
    if (!parsedBlockType) {
      return fail(
        res,
        'Invalid blockType. Use "FULL_DAY", "TIME_RANGE", or "PARTIAL_DAY".',
        400
      );
    }
    await refreshBlackoutsForDate(rawDate);
    const todayIst = getTodayIstDate(new Date());
    const validation = validateAppointmentBlackoutInput(
      {
        date: rawDate,
        blockType: parsedBlockType,
        startTime: typeof req.body.startTime === 'string' ? req.body.startTime : undefined,
        endTime: typeof req.body.endTime === 'string' ? req.body.endTime : undefined,
        reason: typeof req.body.reason === 'string' ? sanitizeText(req.body.reason) : undefined,
      },
      todayIst,
      erp.appointmentBlackouts || []
    );
    if (!validation.ok) {
      const isConflict = /duplicate or overlapping/i.test(validation.message);
      return fail(res, validation.message, isConflict ? 409 : 400);
    }

    const nowIso = new Date().toISOString();
    const blackout: AppointmentBlackout = {
      id: `blk_${crypto.randomBytes(6).toString('hex')}`,
      date: validation.normalized.date,
      blockType: validation.normalized.blockType,
      ...(validation.normalized.blockType === 'PARTIAL_DAY'
        ? {
            startTime: validation.normalized.startTime,
            endTime: validation.normalized.endTime,
          }
        : {}),
      ...(validation.normalized.reason ? { reason: validation.normalized.reason } : {}),
      isActive: true,
      createdBy: sanitizeText(actor.fullName || actor.userId || 'Admin'),
      createdAt: nowIso,
    };

    const prevList = erp.appointmentBlackouts;
    erp.appointmentBlackouts = sortBlackoutsChronologically([...(erp.appointmentBlackouts || []), blackout]);

    try {
      await runCoordinatorProtectedDirectWrite({
        collection: APPOINTMENT_BLACKOUTS_COLLECTION,
        docId: blackout.id,
        label: `${APPOINTMENT_BLACKOUTS_COLLECTION}/${blackout.id}`,
        rawBody: req.body,
        writeFn: () => syncAppointmentBlackoutToFirebase(blackout),
      });
    } catch (err) {
      const opCtx = operationContextStorage.getStore();
      if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
        erp.appointmentBlackouts = prevList;
      }
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return fail(
        res,
        err instanceof Error ? err.message : 'Unable to save blackout rule to Cloud Firestore.',
        status
      );
    }

    securityStore.addSecurityLog({
      actorUserId: actor.userId,
      eventType: 'SENSITIVE_ACTION',
      result: 'SUCCESS',
      ipAddress: getClientIp(req),
      deviceInfo: String(req.headers['user-agent'] || 'Web'),
      summary: `Added appointment blackout rule ${blackout.id} on ${blackout.date} (${blackout.blockType}${
        blackout.startTime && blackout.endTime ? ` ${blackout.startTime}-${blackout.endTime}` : ''
      }).`,
    });

    onPersistRuntime?.();
    return ok(res, blackout, 'Block rule added.', 201);
  });

  app.delete('/api/appointments/blackouts/:id', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      actor.role !== 'ADMIN' &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT') &&
      !securityStore.hasPermission(actor, 'appointments', 'APPROVE')
    ) {
      return fail(res, 'Forbidden: Only Admin or authorized managers can delete blackout rules.', 403);
    }
    const cleanId = sanitizeText(String(req.params.id || '')).trim();
    if (!cleanId) {
      return fail(res, 'Blackout rule ID is required.', 400);
    }
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(cleanId)) {
      return fail(res, 'Invalid blackout rule ID format.', 400);
    }
    const existing = (erp.appointmentBlackouts || []).find((b) => b.id === cleanId);
    const prevList = erp.appointmentBlackouts;
    erp.appointmentBlackouts = (erp.appointmentBlackouts || []).filter((b) => b.id !== cleanId);

    try {
      await runCoordinatorProtectedDirectWrite({
        collection: APPOINTMENT_BLACKOUTS_COLLECTION,
        docId: cleanId,
        label: `${APPOINTMENT_BLACKOUTS_COLLECTION}/${cleanId}`,
        rawBody: { id: cleanId },
        writeFn: () => deleteAppointmentBlackoutFromFirebase(cleanId),
      });
    } catch (err) {
      const opCtx = operationContextStorage.getStore();
      if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
        erp.appointmentBlackouts = prevList;
      }
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return fail(
        res,
        err instanceof Error ? err.message : 'Unable to delete blackout rule from Cloud Firestore.',
        status
      );
    }

    if (existing) {
      securityStore.addSecurityLog({
        actorUserId: actor.userId,
        eventType: 'SENSITIVE_ACTION',
        result: 'SUCCESS',
        ipAddress: getClientIp(req),
        deviceInfo: String(req.headers['user-agent'] || 'Web'),
        summary: `Deleted appointment blackout rule ${cleanId} (${existing.date} ${existing.blockType}).`,
      });
    }

    onPersistRuntime?.();
    return ok(res, { id: cleanId, deleted: true }, 'Block rule deleted.');
  });

  app.put('/api/appointments/services/:serviceId/settings', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      !securityStore.hasPermission(actor, 'appointments', 'APPROVE') &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT')
    ) {
      return fail(res, 'Forbidden: Missing appointments.APPROVE or settings.EDIT permission.', 403);
    }
    const service = erp.services.find((s) => s.serviceId === req.params.serviceId && !s.deletedAt);
    if (!service) {
      return fail(res, 'Service not found.', 404);
    }

    const b = req.body ?? {};
    const cur = erp.appointmentSettings;
    const prev = cur.perServiceSettings?.[service.serviceId];
    const rawStartTime =
      typeof b.startTime === 'string' && b.startTime.trim() ? b.startTime.trim() : prev?.startTime;
    const rawEndTime =
      typeof b.endTime === 'string' && b.endTime.trim() ? b.endTime.trim() : prev?.endTime;
    const startTime = rawStartTime ? normalizeTimeTo24h(rawStartTime) || '' : undefined;
    const endTime = rawEndTime ? normalizeTimeTo24h(rawEndTime) || '' : undefined;
    if (rawStartTime && (!startTime || parseHhMmToMinutes(startTime) < 0)) {
      return fail(res, 'Invalid service start time (IST).', 400);
    }
    if (rawEndTime && (!endTime || parseHhMmToMinutes(endTime) < 0)) {
      return fail(res, 'Invalid service end time (IST).', 400);
    }
    const effStart = startTime || cur.startTime;
    const effEnd = endTime || cur.endTime;
    if (parseHhMmToMinutes(effEnd) <= parseHhMmToMinutes(effStart)) {
      return fail(res, 'Service closing time must be after opening time.', 400);
    }

    const slotDurationMinutes =
      b.slotDurationMinutes !== undefined
        ? Math.max(5, Math.min(120, Math.trunc(Number(b.slotDurationMinutes))))
        : prev?.slotDurationMinutes;
    const maxCustomersPerSlot =
      b.maxCustomersPerSlot !== undefined
        ? Math.max(1, Math.min(20, Math.trunc(Number(b.maxCustomersPerSlot))))
        : prev?.maxCustomersPerSlot;
    const advanceBookingDays =
      b.advanceBookingDays !== undefined
        ? Math.max(1, Math.min(90, Math.trunc(Number(b.advanceBookingDays))))
        : prev?.advanceBookingDays;
    const minAdvanceBookingMinutes =
      b.minAdvanceBookingMinutes !== undefined
        ? Math.max(0, Math.min(1440, Math.trunc(Number(b.minAdvanceBookingMinutes))))
        : prev?.minAdvanceBookingMinutes;

    const rawLunchStart =
      typeof b.lunchStartTime === 'string' && b.lunchStartTime.trim()
        ? b.lunchStartTime.trim()
        : prev?.lunchStartTime;
    const rawLunchEnd =
      typeof b.lunchEndTime === 'string' && b.lunchEndTime.trim()
        ? b.lunchEndTime.trim()
        : prev?.lunchEndTime;
    const normalizedLunchStart = rawLunchStart ? normalizeTimeTo24h(rawLunchStart) || undefined : undefined;
    const normalizedLunchEnd = rawLunchEnd ? normalizeTimeTo24h(rawLunchEnd) || undefined : undefined;
    if ((rawLunchStart && !normalizedLunchStart) || (rawLunchEnd && !normalizedLunchEnd)) {
      return fail(res, 'Invalid service lunch break start/end time (IST).', 400);
    }

    const entry: ServiceAppointmentSetting = {
      serviceId: service.serviceId,
      bookingEnabled:
        typeof b.bookingEnabled === 'boolean'
          ? b.bookingEnabled
          : prev?.bookingEnabled ?? true,
      slotDurationMinutes,
      startTime,
      endTime,
      lunchBreakEnabled:
        typeof b.lunchBreakEnabled === 'boolean' ? b.lunchBreakEnabled : prev?.lunchBreakEnabled,
      lunchStartTime: normalizedLunchStart,
      lunchEndTime: normalizedLunchEnd,
      workingDays: Array.isArray(b.workingDays)
        ? b.workingDays.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 6)
        : prev?.workingDays,
      maxCustomersPerSlot,
      advanceBookingDays,
      minAdvanceBookingMinutes,
      dailyCapacity:
        b.dailyCapacity !== undefined && Number.isFinite(Number(b.dailyCapacity))
          ? Math.max(1, Math.trunc(Number(b.dailyCapacity)))
          : prev?.dailyCapacity,
      updatedAt: new Date().toISOString(),
      updatedBy: actor.userId,
    };

    const prevPerService = cur.perServiceSettings ? { ...cur.perServiceSettings } : undefined;
    if (!cur.perServiceSettings) cur.perServiceSettings = {};
    cur.perServiceSettings[service.serviceId] = entry;
    try {
      await runCoordinatorProtectedDirectWrite({
        collection: 'appointmentSettings',
        docId: 'appointmentSettings',
        label: `appointmentSettings/service/${service.serviceId}`,
        rawBody: req.body,
        writeFn: () => syncAppointmentSettingsToFirebase(erp.appointmentSettings),
      });
    } catch (err) {
      const opCtx = operationContextStorage.getStore();
      if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
        cur.perServiceSettings = prevPerService;
      }
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return fail(res, err instanceof Error ? err.message : 'Unable to persist service appointment settings.', status);
    }
    onPersistRuntime?.();
    return ok(
      res,
      { serviceSetting: entry, perServiceSettings: cur.perServiceSettings },
      `Service appointment settings updated for ${service.name}.`
    );
  });

  app.get('/api/appointments/holidays', requireAuth, (req: AuthedRequest, res) => {
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : '';
    const type = typeof req.query.type === 'string' ? req.query.type.trim() : '';
    let list = [...(erp.appointmentSettings.holidays || [])];
    if (year) list = list.filter((h) => h.date.startsWith(year));
    if (type && type !== 'ALL') list = list.filter((h) => h.type === type);
    list.sort((a, b) => a.date.localeCompare(b.date));
    return ok(res, list);
  });

  app.post('/api/appointments/holidays', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      !securityStore.isMasterAdminUser(actor) &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT')
    ) {
      return fail(res, 'Forbidden: Missing settings.EDIT permission to manage office holidays.', 403);
    }
    const date = String(req.body?.date || '').trim();
    const name = sanitizeText(String(req.body?.name || '')).slice(0, 140);
    const type = String(req.body?.type || 'OFFICE_HOLIDAY') as AppointmentHolidayRecord['type'];
    if (!isValidIsoDate(date)) {
      return fail(res, 'Valid holiday date (YYYY-MM-DD) is required.', 400);
    }
    if (!name || name.length < 2) {
      return fail(res, 'Holiday or Special Working Day name is required (min 2 characters).', 400);
    }
    if (!['OFFICIAL_WB', 'OFFICE_HOLIDAY', 'SPECIAL_WORKING_DAY'].includes(type)) {
      return fail(res, 'Holiday type must be OFFICIAL_WB, OFFICE_HOLIDAY, or SPECIAL_WORKING_DAY.', 400);
    }

    const nowIso = new Date().toISOString();
    const isClosed = type !== 'SPECIAL_WORKING_DAY';
    const rawCustomStart =
      !isClosed && typeof req.body?.customStartTime === 'string' && req.body.customStartTime.trim()
        ? req.body.customStartTime.trim()
        : undefined;
    const rawCustomEnd =
      !isClosed && typeof req.body?.customEndTime === 'string' && req.body.customEndTime.trim()
        ? req.body.customEndTime.trim()
        : undefined;
    const customStartTime = rawCustomStart ? normalizeTimeTo24h(rawCustomStart) || '' : undefined;
    const customEndTime = rawCustomEnd ? normalizeTimeTo24h(rawCustomEnd) || '' : undefined;
    if (
      (rawCustomStart && (!customStartTime || parseHhMmToMinutes(customStartTime) < 0)) ||
      (rawCustomEnd && (!customEndTime || parseHhMmToMinutes(customEndTime) < 0))
    ) {
      return fail(res, 'Custom start/end times must be valid IST times.', 400);
    }

    const record: AppointmentHolidayRecord = {
      holidayId: `HOL-${date}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      date,
      name,
      type,
      isClosed,
      ...(customStartTime ? { customStartTime } : {}),
      ...(customEndTime ? { customEndTime } : {}),
      notes: req.body?.notes ? sanitizeText(String(req.body.notes)).slice(0, 240) : undefined,
      createdBy: actor.userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const prevHolidays = [...(erp.appointmentSettings.holidays || [])];
    if (!erp.appointmentSettings.holidays) erp.appointmentSettings.holidays = [];
    erp.appointmentSettings.holidays = erp.appointmentSettings.holidays.filter(
      (h) => !(h.date === date && h.type === type)
    );
    erp.appointmentSettings.holidays.push(record);
    erp.appointmentSettings.holidays.sort((a, b) => a.date.localeCompare(b.date));

    // Check active appointments on this date without deleting/cancelling them!
    const affectedAppointments = erp.appointments
      .filter(
        (a) =>
          a.appointmentDate === date &&
          !INACTIVE_SLOT_STATUSES.has(a.status) &&
          a.status !== 'Completed' &&
          a.status !== 'No Show'
      )
      .map(sanitizeAppointmentForResponse);

    let holNotif:
      | {
          id: number;
          notificationId: string;
          applicationNo: string;
          customerId: string;
          channel: 'DASHBOARD';
          eventKey: string;
          recipient: string;
          recipientUserId: string;
          recipientUid: string;
          messagePreview: string;
          consentChecked: boolean;
          consentGranted: boolean;
          status: 'Delivered (Internal)';
          statusReason: string;
          isRead: boolean;
          readAt: null;
          createdBy: string;
          createdAt: string;
        }
      | null = null;

    if (isClosed && affectedAppointments.length > 0) {
      const holNotifId = erp.nextNumericId('notif');
      const holNotificationId = `NOTIF-${holNotifId}`;
      holNotif = {
        id: holNotifId,
        notificationId: holNotificationId,
        applicationNo: record.holidayId,
        customerId: 'ADMIN_ALERT',
        channel: 'DASHBOARD' as const,
        eventKey: 'HOLIDAY_CONFLICT_NOTICE',
        recipient: actor.userId,
        recipientUserId: actor.userId,
        recipientUid: actor.firebaseUid || '',
        messagePreview: `Holiday "${name}" added for ${formatDateDdMmYyyy(date)}. ${affectedAppointments.length} active appointment(s) already exist and were preserved for Admin review/reschedule.`,
        consentChecked: true,
        consentGranted: true,
        status: 'Delivered (Internal)' as const,
        statusReason: 'Non-destructive holiday notice for existing appointments.',
        isRead: false,
        readAt: null,
        createdBy: actor.userId,
        createdAt: nowIso,
      };
      erp.notifications.unshift(holNotif);
    }

    try {
      const settingsNow = erp.appointmentSettings.updatedAt || nowIso;
      const holidayOps: Array<{
        collection: string;
        docId: string;
        data: Record<string, unknown>;
      }> = [
        {
          collection: 'settings',
          docId: 'appointmentSettings',
          data: stripUndefinedDeep({
            ...erp.appointmentSettings,
            settingKey: 'appointmentSettings',
            updatedByUid: 'SYSTEM',
            createdAt: settingsNow,
            updatedAt: settingsNow,
          }) as Record<string, unknown>,
        },
      ];
      if (holNotif) {
        holidayOps.push({
          collection: 'notifications',
          docId: holNotif.notificationId,
          data: {
            notificationId: holNotif.notificationId,
            id: holNotif.id,
            applicationNo: holNotif.applicationNo,
            customerId: holNotif.customerId,
            channel: holNotif.channel,
            eventKey: holNotif.eventKey,
            recipient: holNotif.recipient,
            messagePreview: holNotif.messagePreview,
            consentChecked: holNotif.consentChecked,
            consentGranted: holNotif.consentGranted,
            status: holNotif.status,
            statusReason: holNotif.statusReason,
            recipientUid: holNotif.recipientUid,
            recipientUserId: holNotif.recipientUserId,
            isRead: false,
            readAt: null,
            createdBy: holNotif.createdBy,
            createdByUid: holNotif.createdBy,
            createdAt: holNotif.createdAt,
            updatedAt: holNotif.createdAt,
          },
        });
      }
      await commitDirectOpsAtomic({
        ops: holidayOps,
        actorUserId: actor.userId,
        label: `appointmentSettings/holiday/${record.holidayId}`,
        rawBody: req.body,
      });
    } catch (err) {
      const opCtx = operationContextStorage.getStore();
      if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
        erp.appointmentSettings.holidays = prevHolidays;
        if (holNotif) {
          const targetHolNotifId = holNotif.notificationId || `NOTIF-${holNotif.id}`;
          const notifIdx = erp.notifications.findIndex(
            (n) => (n.notificationId || `NOTIF-${n.id}`) === targetHolNotifId
          );
          if (notifIdx >= 0) erp.notifications.splice(notifIdx, 1);
        }
      }
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return fail(res, err instanceof Error ? err.message : 'Unable to persist holiday record to Cloud Firestore.', status);
    }

    onPersistRuntime?.();
    return ok(
      res,
      {
        holiday: record,
        holidays: erp.appointmentSettings.holidays,
        affectedAppointmentsCount: affectedAppointments.length,
        affectedAppointments,
      },
      isClosed && affectedAppointments.length > 0
        ? `Holiday added for ${formatDateDdMmYyyy(date)}. Note: ${affectedAppointments.length} existing active appointment(s) were preserved.`
        : `${type === 'SPECIAL_WORKING_DAY' ? 'Special Working Day' : 'Holiday'} saved for ${formatDateDdMmYyyy(date)}.`,
      201
    );
  });

  app.put('/api/appointments/holidays/:holidayId', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      !securityStore.isMasterAdminUser(actor) &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT')
    ) {
      return fail(res, 'Forbidden: Missing settings.EDIT permission to edit holidays.', 403);
    }
    const list = erp.appointmentSettings.holidays || [];
    const target = list.find((h) => h.holidayId === req.params.holidayId);
    if (!target) return fail(res, 'Holiday record not found.', 404);
    const prevHoliday = { ...target };
    if (req.body?.name !== undefined) {
      const cleaned = sanitizeText(String(req.body.name || '')).slice(0, 140);
      if (cleaned.length < 2) return fail(res, 'Holiday name is too short.', 400);
      target.name = cleaned;
    }
    if (req.body?.type && ['OFFICIAL_WB', 'OFFICE_HOLIDAY', 'SPECIAL_WORKING_DAY'].includes(String(req.body.type))) {
      target.type = req.body.type;
      target.isClosed = target.type !== 'SPECIAL_WORKING_DAY';
    }
    if (req.body?.customStartTime !== undefined) {
      const rawStart = String(req.body.customStartTime || '').trim();
      if (!rawStart) {
        target.customStartTime = undefined;
      } else {
        const normalizedStart = normalizeTimeTo24h(rawStart);
        if (!normalizedStart || parseHhMmToMinutes(normalizedStart) < 0) {
          return fail(res, 'Custom start time must be a valid IST time.', 400);
        }
        target.customStartTime = normalizedStart;
      }
    }
    if (req.body?.customEndTime !== undefined) {
      const rawEnd = String(req.body.customEndTime || '').trim();
      if (!rawEnd) {
        target.customEndTime = undefined;
      } else {
        const normalizedEnd = normalizeTimeTo24h(rawEnd);
        if (!normalizedEnd || parseHhMmToMinutes(normalizedEnd) < 0) {
          return fail(res, 'Custom end time must be a valid IST time.', 400);
        }
        target.customEndTime = normalizedEnd;
      }
    }
    if (req.body?.notes !== undefined) target.notes = sanitizeText(String(req.body.notes || '')).slice(0, 240);
    target.updatedAt = new Date().toISOString();
    try {
      await runCoordinatorProtectedDirectWrite({
        collection: 'appointmentSettings',
        docId: 'appointmentSettings',
        label: `appointmentSettings/holiday/${target.holidayId}`,
        rawBody: req.body,
        writeFn: () => syncAppointmentSettingsToFirebase(erp.appointmentSettings),
      });
    } catch (err) {
      const opCtx = operationContextStorage.getStore();
      if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
        Object.assign(target, prevHoliday);
      }
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return fail(res, err instanceof Error ? err.message : 'Unable to persist holiday update.', status);
    }
    onPersistRuntime?.();
    return ok(res, { holiday: target, holidays: list }, 'Holiday updated.');
  });

  app.delete('/api/appointments/holidays/:holidayId', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (
      !securityStore.isMasterAdminUser(actor) &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT')
    ) {
      return fail(res, 'Forbidden: Missing settings.EDIT permission to delete holidays.', 403);
    }
    const list = erp.appointmentSettings.holidays || [];
    const idx = list.findIndex((h) => h.holidayId === req.params.holidayId);
    if (idx === -1) return fail(res, 'Holiday record not found.', 404);
    const [removed] = list.splice(idx, 1);
    try {
      await runCoordinatorProtectedDirectWrite({
        collection: 'appointmentSettings',
        docId: 'appointmentSettings',
        label: `appointmentSettings/holiday/delete/${removed.holidayId}`,
        rawBody: req.body,
        writeFn: () => syncAppointmentSettingsToFirebase(erp.appointmentSettings),
      });
    } catch (err) {
      const opCtx = operationContextStorage.getStore();
      if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
        list.splice(idx, 0, removed);
      }
      const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
      return fail(res, err instanceof Error ? err.message : 'Unable to persist holiday deletion.', status);
    }
    onPersistRuntime?.();
    return ok(res, { removed, holidays: list }, 'Holiday removed from calendar.');
  });

  app.get('/api/appointments/slots', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (actor.role !== 'CUSTOMER' && !securityStore.hasPermission(actor, 'appointments' as ModuleKey, 'VIEW')) {
      return fail(res, `Forbidden: ${actor.role} lacks appointments.VIEW permission.`, 403);
    }
    const requestedDate =
      typeof req.query.date === 'string' && req.query.date.trim()
        ? req.query.date.trim()
        : getTodayIstDate();
    const excludeAppointmentId =
      typeof req.query.excludeAppointmentId === 'string' && req.query.excludeAppointmentId.trim()
        ? req.query.excludeAppointmentId.trim().toUpperCase()
        : undefined;

    const rawServiceIds: string[] = [];
    if (typeof req.query.serviceIds === 'string' && req.query.serviceIds.trim()) {
      rawServiceIds.push(
        ...req.query.serviceIds
          .split(',')
          .map((s) => sanitizeText(s))
          .filter(Boolean)
      );
    } else if (Array.isArray(req.query.serviceIds)) {
      for (const entry of req.query.serviceIds) {
        if (typeof entry === 'string') {
          rawServiceIds.push(
            ...entry
              .split(',')
              .map((s) => sanitizeText(s))
              .filter(Boolean)
          );
        }
      }
    }
    if (rawServiceIds.length === 0 && typeof req.query.serviceId === 'string' && req.query.serviceId.trim()) {
      rawServiceIds.push(sanitizeText(req.query.serviceId));
    }
    const requestedServiceIds = Array.from(new Set(rawServiceIds));
    const serviceId = requestedServiceIds[0];

    if (!isValidIsoDate(requestedDate)) {
      return fail(res, 'Invalid date format. Use YYYY-MM-DD.', 400);
    }

    const baseSlotMinutes = resolveBaseSlotMinutes(erp.appointmentSettings);
    const reqFamilyMemberCount = clampFamilyMemberCount(req.query.familyMemberCount);
    const reqOptionalKeys = parseOptionalBundleKeys(req.query.selectedOptionalBundleKeys);
    const hasAnnapurnaSvc = requestedServiceIds.some((sid) => {
      const s = erp.services.find((item) => item.serviceId === sid);
      return isAnnapurnaServiceCandidate(s || { serviceId: sid });
    });
    const annapurnaBundle = hasAnnapurnaSvc
      ? computeAnnapurnaBundleTotals({
          config: annapurnaStoreRef?.serviceConfig || createDefaultAnnapurnaServiceConfig(),
          familyMemberCount: reqFamilyMemberCount,
          selectedOptionalKeys: reqOptionalKeys,
          baseSlotMinutes,
        })
      : null;
    const totalDurationMinutes =
      requestedServiceIds.length > 0
        ? requestedServiceIds.reduce((sum, sid) => {
            const s = erp.services.find((item) => item.serviceId === sid);
            if (annapurnaBundle && isAnnapurnaServiceCandidate(s || { serviceId: sid })) {
              return sum + annapurnaBundle.totalMinutes;
            }
            return sum + resolveServiceDurationMinutes(sid, erp.appointmentSettings);
          }, 0)
        : baseSlotMinutes;
    const requiredUnits =
      requestedServiceIds.length > 0
        ? requestedServiceIds.reduce((sum, sid) => {
            const s = erp.services.find((item) => item.serviceId === sid);
            if (annapurnaBundle && isAnnapurnaServiceCandidate(s || { serviceId: sid })) {
              return sum + Math.max(1, annapurnaBundle.totalSlots);
            }
            return (
              sum +
              calculateCapacityUnits(
                resolveServiceDurationMinutes(sid, erp.appointmentSettings),
                baseSlotMinutes
              )
            );
          }, 0)
        : 1;

    await refreshBlackoutsForDate(requestedDate);
    const serviceLimitSummary = await evaluateServiceDailyLimitsForDate(
      requestedDate,
      requestedServiceIds,
      excludeAppointmentId
    );
    const slotInfo = generateSlotsForDate(
      erp,
      requestedDate,
      new Date(),
      serviceId,
      true,
      undefined,
      {
        ...(actor.role === 'CUSTOMER'
          ? { maxAdvanceDaysCap: PUBLIC_MAX_ADVANCE_BOOKING_DAYS }
          : { ignoreAdvanceWindow: true }),
        ...(excludeAppointmentId ? { excludeAppointmentId } : {}),
      }
    );
    const effectiveBaseSlotMinutes = slotInfo.slotDurationMinutes || baseSlotMinutes;
    const effectiveAdvanceDays =
      actor.role === 'CUSTOMER'
        ? Math.min(PUBLIC_MAX_ADVANCE_BOOKING_DAYS, Math.max(1, erp.appointmentSettings.advanceBookingDays))
        : Math.max(1, erp.appointmentSettings.advanceBookingDays);

    const enrichedSlots = slotInfo.slots.map((slot) => {
      const validation = validateAppointmentSlotSelection({
        dayInfo: slotInfo,
        slotStartTime: slot.slotStartTime,
        requiredUnits,
        requiredDurationMinutes: totalDurationMinutes,
        baseSlotMinutes: effectiveBaseSlotMinutes,
        effectiveAdvanceDays,
      });
      const startMin = parseTimeToMinutes(slot.slotStartTime);
      const endMin = startMin + requiredUnits * effectiveBaseSlotMinutes;
      const bookingEndTime = validation.ok
        ? validation.bookingEndTime
        : formatMinutesToHHMM(endMin);
      const bookingEndTimeDisplay = formatTime12h(bookingEndTime);
      const status = validation.ok
        ? 'AVAILABLE'
        : slot.status === 'PAST' || slot.status === 'CLOSED'
          ? slot.status
          : 'BOOKED';
      return {
        ...slot,
        status,
        baseSlotStatus: slot.status,
        bookingEndTime,
        bookingEndTimeDisplay: `${bookingEndTimeDisplay} IST`,
        requiredDurationMinutes: totalDurationMinutes,
        requiredUnits,
        contiguousFit: validation.ok,
        ...(validation.ok
          ? { slotAllocations: validation.slotAllocations }
          : { unavailableReason: validation.message }),
      };
    });

    const availableSlotsCount = enrichedSlots.filter((s) => s.status === 'AVAILABLE').length;
    const pastSlotsCount = enrichedSlots.filter((s) => (s.baseSlotStatus ?? s.status) === 'PAST').length;
    const allowPastSlotOverride = actor.role !== 'CUSTOMER';

    return ok(res, {
      ...slotInfo,
      serviceDailyLimits: serviceLimitSummary.limits,
      serviceDailyLimitBlocked: serviceLimitSummary.isBlocked,
      blockedServiceLimit: serviceLimitSummary.blockedServiceLimit,
      availableSlotsCount: serviceLimitSummary.isBlocked ? 0 : availableSlotsCount,
      pastSlotsCount,
      allowPastSlotOverride,
      requiredDurationMinutes: totalDurationMinutes,
      requiredUnits,
      slots: enrichedSlots,
      settings: erp.appointmentSettings,
    });
  });

  app.get('/api/appointments/customers/:mobile/history', requireAuth, requireAppointmentPerm('VIEW'), (req, res) => {
    const rawLookup = sanitizeText(String(req.params.mobile || '')).trim();
    const upperLookup = rawLookup.toUpperCase();

    let matchedCustomer =
      erp.customers.find(
        (c) =>
          !c.deletedAt &&
          (c.customerId.toUpperCase() === upperLookup ||
            getCustomerReferenceNo(c).toUpperCase() === upperLookup)
      ) ?? null;

    let targetMobile = '';
    if (!matchedCustomer) {
      const mobCheck = normalizeAppointmentMobile(rawLookup);
      if (!mobCheck.valid) {
        return fail(
          res,
          mobCheck.message || 'Valid 10-digit mobile number, Customer ID, or Customer REF NO required.',
          400
        );
      }
      targetMobile = mobCheck.mobile;
      matchedCustomer =
        erp.customers.find((c) => !c.deletedAt && c.mobile.slice(-10) === targetMobile) ?? null;
    } else {
      targetMobile = matchedCustomer.mobile.slice(-10);
    }

    const matchedRefNo = matchedCustomer ? getCustomerReferenceNo(matchedCustomer) : '';
    const history = erp.appointments
      .filter(
        (a) =>
          (targetMobile && a.mobile === targetMobile) ||
          (matchedCustomer && a.existingCustomerId?.toUpperCase() === matchedCustomer.customerId.toUpperCase()) ||
          (matchedRefNo && a.referenceNumber?.toUpperCase() === matchedRefNo.toUpperCase()) ||
          a.existingCustomerId?.toUpperCase() === upperLookup ||
          a.referenceNumber?.toUpperCase() === upperLookup
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(sanitizeAppointmentForResponse);

    return ok(res, {
      mobile: targetMobile,
      lookupKey: rawLookup,
      customer: matchedCustomer
        ? {
            customerId: matchedCustomer.customerId,
            referenceNo: getCustomerReferenceNo(matchedCustomer),
            fullName: matchedCustomer.fullName,
            fatherOrHusbandName: matchedCustomer.fatherOrHusbandName,
            village: matchedCustomer.village,
            mobile: matchedCustomer.mobile,
            verificationStatus: matchedCustomer.verificationStatus,
          }
        : null,
      appointments: history,
    });
  });

  app.get('/api/appointments', requireAuth, requireAppointmentPerm('VIEW'), (req, res) => {
    const dateFilter = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const sourceFilter = typeof req.query.bookingSource === 'string' ? req.query.bookingSource.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const serviceFilter = typeof req.query.serviceId === 'string' ? req.query.serviceId.trim() : '';
    const todayIst = getTodayIstDate();

    const statusFilterUpper = statusFilter.toUpperCase();
    const matchesStatusFilter = (st: AppointmentStatus): boolean => {
      if (!statusFilter || statusFilterUpper === 'ALL') return true;
      if (statusFilterUpper === 'PENDING' || statusFilterUpper === 'BOOKED') {
        return st === 'Confirmed' || st === 'Waiting' || st === 'Checked In';
      }
      if (statusFilterUpper === 'IN_PROGRESS') {
        return st === 'In Progress' || st === 'Serving';
      }
      if (statusFilterUpper === 'COMPLETED') {
        return st === 'Completed';
      }
      return st === statusFilter;
    };

    const filtered = erp.appointments
      .filter((a) => {
        if (dateFilter && dateFilter !== 'ALL' && a.appointmentDate !== dateFilter) return false;
        if (!matchesStatusFilter(a.status)) return false;
        if (sourceFilter && sourceFilter !== 'ALL' && a.bookingSource !== sourceFilter) return false;
        if (serviceFilter && serviceFilter !== 'ALL' && a.serviceId !== serviceFilter) return false;
        if (q) {
          const hay = [
            a.appointmentId,
            a.tokenNumber,
            a.customerName,
            a.mobile,
            a.serviceName,
            a.serviceCode,
            a.existingCustomerId || '',
            a.referenceNumber || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.appointmentDate !== b.appointmentDate) {
          return a.appointmentDate.localeCompare(b.appointmentDate);
        }
        return a.slotStartTime.localeCompare(b.slotStartTime);
      })
      .map(sanitizeAppointmentForResponse);

    const targetSummaryDate = dateFilter && dateFilter !== 'ALL' ? dateFilter : todayIst;
    const dateRecords = erp.appointments.filter((a) => a.appointmentDate === targetSummaryDate);
    const activeOnDate = dateRecords.filter((a) => !INACTIVE_SLOT_STATUSES.has(a.status));
    const summarySlotInfo = generateSlotsForDate(erp, targetSummaryDate, new Date(), serviceFilter && serviceFilter !== 'ALL' ? serviceFilter : undefined, false, undefined, { ignoreAdvanceWindow: true });
    const occupiedUnitsForDate = calculateDayBookedUnits(activeOnDate, targetSummaryDate);

    const toIstDateIso = (iso?: string | null): string => {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const istMs = d.getTime() + 330 * 60 * 1000;
      return new Date(istMs).toISOString().slice(0, 10);
    };
    const completedTodayCount = erp.appointments.filter((a) => {
      if (a.status !== 'Completed') return false;
      const doneIst = toIstDateIso(a.completedAt);
      return doneIst ? doneIst === todayIst : a.appointmentDate === todayIst;
    }).length;

    const staffList = securityStore.users
      .filter((u) => u.status === 'ACTIVE' && ['ADMIN', 'MANAGER', 'STAFF', 'EMPLOYEE'].includes(u.role))
      .map((u) => ({ userId: u.userId, fullName: u.fullName, role: u.role }));

    return ok(res, {
      appointments: filtered,
      todayIst,
      summaryDate: targetSummaryDate,
      summary: {
        totalActiveForDate: activeOnDate.length,
        occupiedUnitsForDate,
        remainingUnitsForDate: Math.max(0, summarySlotInfo.dailyCapacity - occupiedUnitsForDate),
        dailyCapacity: summarySlotInfo.dailyCapacity,
        remainingForDate: Math.max(0, summarySlotInfo.dailyCapacity - occupiedUnitsForDate),
        totalSlotCount: summarySlotInfo.totalSlotCount,
        baseSlotCount: summarySlotInfo.baseSlotCount,
        availableSlotsCount: summarySlotInfo.availableSlotsCount,
        pastSlotsCount: summarySlotInfo.pastSlotsCount,
        slotUnitCapacity: summarySlotInfo.slotUnitCapacity,
        shortfallUnits: summarySlotInfo.shortfallUnits,
        slotCapMode: summarySlotInfo.slotCapMode,
        maxCustomersPerSlot: summarySlotInfo.maxCustomersPerSlot,
        confirmedCount: dateRecords.filter((a) => a.status === 'Confirmed').length,
        checkedInCount: dateRecords.filter((a) => a.status === 'Checked In').length,
        waitingCount: dateRecords.filter((a) => a.status === 'Waiting').length,
        servingCount: dateRecords.filter((a) => a.status === 'Serving').length,
        inProgressCount: dateRecords.filter((a) => a.status === 'In Progress').length,
        completedCount: dateRecords.filter((a) => a.status === 'Completed').length,
        completedTodayCount,
        cancelledCount: dateRecords.filter((a) => a.status === 'Cancelled').length,
        noShowCount: dateRecords.filter((a) => a.status === 'No Show').length,
        publicCount: activeOnDate.filter((a) => a.bookingSource === 'Public Online Booking').length,
        portalCount: activeOnDate.filter((a) => a.bookingSource === 'Customer Portal Booking').length,
        adminCount: activeOnDate.filter((a) => a.bookingSource === 'Admin Created Booking').length,
      },
      settings: erp.appointmentSettings,
      staffDirectory: staffList,
      counters: p3.counters.filter((c) => c.status === 'active'),
    });
  });

  app.post('/api/appointments', requireAuth, requireAppointmentPerm('ADD'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const settings = erp.appointmentSettings;

    const customerName = sanitizeText(String(req.body?.customerName || ''));
    const fatherOrHusbandName = sanitizeText(String(req.body?.fatherOrHusbandName || ''));
    const existingCustomerId = sanitizeText(String(req.body?.existingCustomerId || ''));
    const referenceNumber = sanitizeText(String(req.body?.referenceNumber || ''));
    const remarks = sanitizeText(String(req.body?.remarks || '')).slice(0, 400);
    const rawServiceIds: string[] = Array.isArray(req.body?.serviceIds)
      ? req.body.serviceIds.map((id: unknown) => sanitizeText(String(id || ''))).filter(Boolean)
      : [];
    const fallbackServiceId = sanitizeText(String(req.body?.serviceId || ''));
    const uniqueServiceIds = Array.from(
      new Set(rawServiceIds.length > 0 ? rawServiceIds : fallbackServiceId ? [fallbackServiceId] : [])
    );
    const maxServicesAllowed = resolveMaxServicesPerAppointment(settings);
    const appointmentDate = String(req.body?.appointmentDate || '').trim();
    const rawSlotStart = String(req.body?.slotStartTime || '').trim();
    const slotStartTime = normalizeTimeTo24h(rawSlotStart) || rawSlotStart;
    const assignedStaffId = sanitizeText(String(req.body?.assignedStaffId || '')) || null;
    const assignedCounterCode = sanitizeText(String(req.body?.assignedCounterCode || '')) || null;
    const capacityOverride = Boolean(req.body?.capacityOverride);
    const pastSlotOverride = Boolean(req.body?.pastSlotOverride);
    const overrideReason = sanitizeText(String(req.body?.overrideReason || req.body?.pastSlotOverrideReason || ''));
    const mobCheck = normalizeAppointmentMobile(req.body?.mobile);

    if (!customerName || customerName.length < 2) {
      return fail(res, 'Customer full name is required (minimum 2 characters).', 400);
    }
    if (!mobCheck.valid) {
      return fail(res, mobCheck.message || 'Valid 10-digit mobile number is required.', 400);
    }
    if (uniqueServiceIds.length === 0) {
      return fail(res, 'Service selection is required.', 400);
    }
    if (uniqueServiceIds.length > maxServicesAllowed) {
      return fail(res, `Maximum ${maxServicesAllowed} services allowed per appointment.`, 400);
    }
    const selectedServices = uniqueServiceIds.map((sid) =>
      erp.services.find((s) => s.serviceId === sid && !s.deletedAt)
    );
    if (selectedServices.some((s) => !s)) {
      return fail(res, 'One or more selected services were not found.', 404);
    }
    const resolvedServices = selectedServices.filter((s): s is NonNullable<typeof s> => Boolean(s));
    const service = resolvedServices[0];
    if (!isValidIsoDate(appointmentDate)) {
      return fail(res, 'Valid appointment date (YYYY-MM-DD) is required.', 400);
    }
    const slotMins = parseHhMmToMinutes(slotStartTime);
    if (slotMins < 0) {
      return fail(res, 'Valid appointment time (12-hour AM/PM IST) is required.', 400);
    }

    if (capacityOverride) {
      if (
        !securityStore.isMasterAdminUser(actor) &&
        !securityStore.hasPermission(actor, 'settings', 'EDIT')
      ) {
        return fail(res, 'Forbidden: capacity override requires Master Admin or settings.EDIT permission.', 403);
      }
      if (!overrideReason || overrideReason.length < 5) {
        return fail(res, 'Time and capacity override requires a detailed justification reason (min 5 characters).', 422);
      }
    }
    if (pastSlotOverride) {
      if (!['ADMIN', 'MANAGER', 'STAFF'].includes(actor.role)) {
        return fail(res, 'Forbidden: Past-slot override is restricted to Admin and Staff accounts.', 403);
      }
      if (!overrideReason || overrideReason.length < 5) {
        return fail(res, 'Admin Override / Past Slot requires a justification reason (min 5 characters).', 422);
      }
    }

    const canAssignOthersOnCreate =
      securityStore.isMasterAdminUser(actor) ||
      actor.role === 'ADMIN' ||
      actor.role === 'MANAGER' ||
      securityStore.hasPermission(actor, 'appointments', 'ASSIGN');
    if (
      !canAssignOthersOnCreate &&
      assignedStaffId &&
      assignedStaffId.toUpperCase() !== actor.userId.toUpperCase()
    ) {
      return fail(
        res,
        'Forbidden: Missing appointments.ASSIGN permission to assign appointments to other staff.',
        403
      );
    }

    const idem = readIdempotencyHeader(req);
    if (idem.present && !idem.valid) {
      return fail(res, 'Invalid Idempotency-Key header format.', 400);
    }
    const requestHash = canonicalizeBookingBodyHash(req.body as Record<string, unknown>);
    const phase1Db = getPhase1Firestore();
    if (idem.present) {
      const lookup = await phase1Store.lookupIdempotency(phase1Db, 'admin_book', idem.key, requestHash);
      if (lookup.status === 'MISMATCH') {
        return fail(res, 'Idempotency-Key already used with a different booking payload.', 409, {
          code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
        });
      }
      if (lookup.status === 'REPLAY') {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json(lookup.doc.responseBody);
      }
    }

    const baseSlotMinutes = resolveBaseSlotMinutes(settings);
    const reqFamilyMemberCount = clampFamilyMemberCount(req.body?.familyMemberCount);
    const reqOptionalKeys = parseOptionalBundleKeys(req.body?.selectedOptionalBundleKeys);
    const includesAnnapurna = resolvedServices.some((svc) => isAnnapurnaServiceCandidate(svc));
    let annapurnaBundleSnap: ReturnType<typeof computeAnnapurnaBundleTotals> | null = null;
    if (includesAnnapurna) {
      const liveCfg = await loadLiveAnnapurnaBundleConfig();
      const nonAnnapurnaMinutes = resolvedServices
        .filter((svc) => !isAnnapurnaServiceCandidate(svc))
        .reduce((sum, svc) => sum + resolveServiceDurationMinutes(svc.serviceId, settings), 0);
      const nonAnnapurnaTasks = resolvedServices.filter((svc) => !isAnnapurnaServiceCandidate(svc)).length;
      const guard = validateAnnapurnaBookingTotals({
        config: liveCfg,
        familyMemberCount: reqFamilyMemberCount,
        selectedOptionalKeys: reqOptionalKeys,
        clientTotalMinutes: req.body?.totalMinutes,
        clientTotalTasks: req.body?.totalTasks,
        clientMinutesPerPerson: req.body?.appliedMinutesPerPerson,
        clientConfigVersion: req.body?.configVersion,
        clientAppliedServiceKeys: Array.isArray(req.body?.appliedServices)
          ? (req.body.appliedServices as Array<{ key?: unknown }>).map((a) => String(a?.key || ''))
          : req.body?.appliedServiceKeys,
        baseSlotMinutes,
        extraServiceMinutes: nonAnnapurnaMinutes,
        extraTaskCount: nonAnnapurnaTasks,
      });
      if (!guard.ok) {
        return fail(
          res,
          `Annapurna bundled services verification failed: ${guard.errors.join(' ')}`,
          422,
          { code: 'ANNAPURNA_BUNDLE_MISMATCH', expectedVersion: guard.expected.configVersion }
        );
      }
      annapurnaBundleSnap = guard.expected;
    }

    const unifiedStore = req.app?.locals?.unifiedServicesStore;
    const adminFeeBreakdown = computeBookingFeeBreakdown({
      items: resolvedServices.map((svc) => ({
        serviceId: svc.serviceId,
        serviceCode: svc.serviceCode,
        name: svc.name,
        unitServiceFee: Number(
          unifiedStore?.getServiceById?.(svc.serviceId)?.price ??
            svc.totalCustomerCharge ??
            svc.customerCharge ??
            0
        ),
        isAnnapurna: Boolean(annapurnaBundleSnap && isAnnapurnaServiceCandidate(svc)),
      })),
      annapurnaBundle: annapurnaBundleSnap,
    });
    const serviceItems: AppointmentServiceItem[] = resolvedServices.map((svc, idx) => {
      const feeSnapshot = adminFeeBreakdown.items[idx].totalFee;
      const isAnn = Boolean(annapurnaBundleSnap && isAnnapurnaServiceCandidate(svc));
      const durationSnapshot = isAnn
        ? annapurnaBundleSnap!.totalMinutes
        : resolveServiceDurationMinutes(svc.serviceId, settings);
      const capacityUnits = isAnn
        ? Math.max(1, annapurnaBundleSnap!.totalSlots)
        : calculateCapacityUnits(durationSnapshot, baseSlotMinutes);
      return {
        itemId: `item-${idx + 1}`,
        serviceId: svc.serviceId,
        serviceCode: svc.serviceCode,
        serviceName: svc.name,
        categoryName: svc.categoryName,
        feeSnapshot,
        durationSnapshot,
        capacityUnits,
        serviceStatus: 'Pending',
      };
    });
    const serviceFee = adminFeeBreakdown.serviceFee;
    const bundleFee = adminFeeBreakdown.bundleFee;
    const totalFee = adminFeeBreakdown.totalFee;
    const totalDurationMinutes = serviceItems.reduce((sum, item) => sum + item.durationSnapshot, 0);
    const totalCapacityUnits = serviceItems.reduce((sum, item) => sum + item.capacityUnits, 0);
    const computedTotalTasks = annapurnaBundleSnap
      ? annapurnaBundleSnap.totalTasks +
        resolvedServices.filter((svc) => !isAnnapurnaServiceCandidate(svc)).length
      : undefined;

    const atomicRes = await erp.runAppointmentAtomic(async () => {
      await refreshBlackoutsForDate(appointmentDate);
      const dayInfo = generateSlotsForDate(erp, appointmentDate, new Date(), service.serviceId, true, undefined, {
        ignoreAdvanceWindow: true,
      });
      const effectiveBaseSlotMinutes = dayInfo.slotDurationMinutes || baseSlotMinutes;
      if (dayInfo.isPastDate && !capacityOverride && !pastSlotOverride) {
        return { errorStatus: 400, errorMessage: 'Cannot create appointments on a past date without Past-Slot Override.' };
      }

      let slotAllocations: SlotAllocation[];
      let slotEndTime: string;
      let usedPastSlotOverride = false;
      const matchingSlot = dayInfo.slots.find((s) => s.slotStartTime === slotStartTime);
      const isTargetPast = Boolean(dayInfo.isPastDate || matchingSlot?.status === 'PAST');

      if (capacityOverride) {
        slotAllocations = buildContiguousSlotAllocations({
          startTime: slotStartTime,
          totalUnits: totalCapacityUnits,
          baseSlotMinutes: effectiveBaseSlotMinutes,
          slots: dayInfo.slots,
        });
        const lastAlloc = slotAllocations[slotAllocations.length - 1];
        const lastMatch = lastAlloc
          ? dayInfo.slots.find((s) => s.slotStartTime === lastAlloc.slotStartTime)
          : undefined;
        slotEndTime =
          lastMatch?.slotEndTime ||
          formatMinutesToHHMM(slotMins + Math.max(totalDurationMinutes, totalCapacityUnits * effectiveBaseSlotMinutes));
        if (isTargetPast) usedPastSlotOverride = true;
      } else {
        const validation = validateAppointmentSlotSelection({
          dayInfo,
          slotStartTime,
          requiredUnits: totalCapacityUnits,
          requiredDurationMinutes: totalDurationMinutes,
          baseSlotMinutes: effectiveBaseSlotMinutes,
          serviceLabel: service.name,
          allowPastSlotOverride: pastSlotOverride,
        });
        if (!validation.ok) {
          const message =
            validation.code === 'DAY_FULL'
              ? `${validation.message} Enable Admin Capacity Override with reason if urgent.`
              : validation.code === 'DAY_CLOSED' && dayInfo.isHoliday
                ? `Appointments are not available on this holiday (${dayInfo.closedReason || 'Closed'}). Please select another working day.`
                : validation.message;
          return {
            errorStatus: validation.statusCode,
            errorMessage: message,
            ...(validation.code === 'DAY_CLOSED'
              ? {
                  extraData: {
                    nextAvailableWorkingDate: dayInfo.nextAvailableWorkingDate || null,
                    nextAvailableSlot: dayInfo.nextAvailableSlot || null,
                  },
                }
              : {}),
          };
        }
        slotAllocations = validation.slotAllocations;
        slotEndTime = validation.bookingEndTime;
        usedPastSlotOverride = Boolean(validation.usedPastSlotOverride || (pastSlotOverride && isTargetPast));
      }
      if (isTargetPast && !capacityOverride && !pastSlotOverride) {
        return { errorStatus: 400, errorMessage: 'Selected slot has already passed in IST. Enable Past-Slot Override with a reason to book.' };
      }

      const reservedSlots = deriveReservedSlots(slotAllocations);
      const baselineSlotUnitsMap = buildSlotBaselineMap(
        appointmentDate,
        slotAllocations,
        effectiveBaseSlotMinutes,
        undefined,
        dayInfo.slots
      );
      const baselineSlotUnits = baselineSlotUnitsMap[slotStartTime] ?? 0;
      const baselineDayUnits = getActiveUnitsForDay(appointmentDate);
      const deltaUnits = totalCapacityUnits;

      for (const svc of resolvedServices) {
        const duplicateBooking = findDuplicateActiveAppointment(erp, {
          mobile: mobCheck.mobile,
          serviceId: svc.serviceId,
          appointmentDate,
        });
        if (duplicateBooking) {
          return {
            errorStatus: 409,
            errorMessage: `Duplicate booking prevented: Mobile ${mobCheck.mobile} already has an active appointment (${duplicateBooking.appointmentId} · Token ${duplicateBooking.tokenNumber}) for ${svc.name} on ${formatDateDdMmYyyy(appointmentDate)}.`,
          };
        }
      }

      const requestedLimitInputs = getServiceLimitInputs(resolvedServices.map((s) => s.serviceId));
      const requestedLimitIds = requestedLimitInputs.map((s) => s.serviceId);
      if (!capacityOverride) {
        const preCheckLimits = await evaluateServiceDailyLimitsForDate(
          appointmentDate,
          requestedLimitIds
        );
        if (preCheckLimits.isBlocked) {
          return {
            errorStatus: 409,
            errorMessage: DAILY_LIMIT_REACHED_MESSAGE,
          };
        }
      }
      const baselineServiceCounts = buildServiceBaselineCountsMap(
        appointmentDate,
        requestedLimitIds
      );

      const prefix = p3.globalConfig.prefixes.APPOINTMENT || 'MAP';
      const prevDocSeq = structuredClone(p3.docSequence.exportState());
      let formattedAppointmentId: string;
      if (p3.docSequence.universal.isNewReferenceEnabled('AT')) {
        const bodyIdem = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
        const headerIdem =
          (typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key'].trim()) ||
          (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()) ||
          '';
        try {
          const allocatedAt = await p3.docSequence.universal.allocate('AT', {
            idempotencyKey: bodyIdem || headerIdem || undefined,
            actorUserId: actor.userId,
          });
          formattedAppointmentId = allocatedAt.referenceNo;
        } catch (err) {
          const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
          const msg =
            err instanceof Error
              ? err.message
              : 'Unable to allocate Appointment ID from central reference generator. Nothing was saved.';
          return { errorStatus: status, errorMessage: msg };
        }
      } else {
        formattedAppointmentId = await p3.docSequence.allocateNext('APPOINTMENT', prefix);
      }
      const financialYear = p3.docSequence.getCurrentFinancialYear();
      const tokenAlloc = erp.allocateNextDailyToken(appointmentDate);
      const trackingToken = generateToken(18);
      const trackingTokenHash = sha256(trackingToken);
      const trackingTokenExpiresAt = computeTrackingTokenExpiry(appointmentDate);
      const appUrl = resolveConfiguredAppBaseUrl();
      const qrPayloadPersisted = buildAppointmentQrUrl({
        appUrl,
        appointmentId: formattedAppointmentId,
      });
      const qrPayloadEphemeral = buildAppointmentQrUrl({
        appUrl,
        appointmentId: formattedAppointmentId,
        trackingToken,
      });
      const nowIso = new Date().toISOString();

      const matchedCustomer = resolveLinkedCustomer(erp, {
        existingCustomerId,
        referenceNumber,
        mobile: mobCheck.mobile,
      });
      const resolvedCustomerId = matchedCustomer?.customerId || (existingCustomerId || undefined);
      const resolvedReferenceNo =
        referenceNumber || (matchedCustomer ? getCustomerReferenceNo(matchedCustomer) : undefined);

      const staffUser = assignedStaffId
        ? securityStore.findUserByUserId(assignedStaffId)
        : undefined;

      const auditHistory: AppointmentRecord['auditHistory'] = [
        {
          at: nowIso,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'BOOKED',
          newValue: `${formatDateDdMmYyyy(appointmentDate)} ${formatSlotRange12h(slotStartTime, slotEndTime)} IST (${tokenAlloc.tokenNumber})`,
          notes: `Admin Created Booking by ${actor.userId} · ${serviceItems.length} service(s) · ${deltaUnits} slot(s)`,
        },
      ];

      if (capacityOverride) {
        auditHistory.push({
          at: nowIso,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'CAPACITY_OVERRIDE',
          previousValue: `${baselineDayUnits}/${dayInfo.dailyCapacity}`,
          newValue: `${baselineDayUnits + deltaUnits}/${dayInfo.dailyCapacity}`,
          reason: overrideReason,
          notes: `Admin capacity/schedule override applied on ${formatDateDdMmYyyy(appointmentDate)} ${formatSlotRange12h(slotStartTime, slotEndTime)} IST`,
        });
        securityStore.addSecurityLog({
          actorUserId: actor.userId,
          eventType: 'SENSITIVE_ACTION',
          result: 'SUCCESS',
          ipAddress: getClientIp(req),
          deviceInfo: String(req.headers['user-agent'] || 'Web'),
          summary: `Admin Capacity Override on Appointment ${formattedAppointmentId} (${formatDateDdMmYyyy(appointmentDate)} ${formatSlotRange12h(slotStartTime, slotEndTime)} IST): ${overrideReason}`,
        });
      }

      if (usedPastSlotOverride) {
        auditHistory.push({
          at: nowIso,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'PAST_SLOT_OVERRIDE',
          previousValue: 'EXPIRED_IST_SLOT',
          newValue: `${formatDateDdMmYyyy(appointmentDate)} ${formatSlotRange12h(slotStartTime, slotEndTime)} IST`,
          reason: overrideReason,
          notes: `Admin Override / Past Slot applied by ${actor.userId} (${actor.role})`,
        });
        securityStore.addSecurityLog({
          actorUserId: actor.userId,
          eventType: 'SENSITIVE_ACTION',
          result: 'SUCCESS',
          ipAddress: getClientIp(req),
          deviceInfo: String(req.headers['user-agent'] || 'Web'),
          summary: `Admin Override / Past Slot on Appointment ${formattedAppointmentId} (${formatDateDdMmYyyy(appointmentDate)} ${formatSlotRange12h(slotStartTime, slotEndTime)} IST): ${overrideReason}`,
        });
      }

      const record: AppointmentRecord = {
        id: erp.nextNumericId('appointment'),
        appointmentId: formattedAppointmentId,
        financialYear,
        tokenNumber: tokenAlloc.tokenNumber,
        tokenSequence: tokenAlloc.tokenSequence,
        bookingSource: 'Admin Created Booking',
        confirmationMode: settings.confirmationMode,
        status: 'Confirmed',
        serviceId: service.serviceId,
        serviceCode: service.serviceCode,
        serviceName: service.name,
        categoryName: service.categoryName,
        estimatedCharge: totalFee,
        serviceItems,
        totalServices: serviceItems.length,
        serviceFee,
        bundleFee,
        totalFee,
        appointmentDate,
        slotStartTime,
        slotEndTime,
        slotDurationMinutes: totalDurationMinutes,
        totalDurationMinutes,
        totalCapacityUnits: deltaUnits,
        reservedSlots,
        requiredDocuments: collectRequiredDocumentsSnapshot({
          serviceRefs: serviceItems.map((item) => ({
            serviceId: item.serviceId,
            serviceCode: item.serviceCode,
            name: item.serviceName,
          })),
          servicesCatalog: erp.services,
          includeAnnapurnaDocs: Boolean(annapurnaBundleSnap),
        }),
        ...(annapurnaBundleSnap
          ? {
              configVersion: annapurnaBundleSnap.configVersion,
              appliedServices: annapurnaBundleSnap.appliedServices,
              appliedMinutesPerPerson: annapurnaBundleSnap.minutesPerPerson,
              familyMemberCount: annapurnaBundleSnap.familyMemberCount,
              totalMinutes: totalDurationMinutes,
              totalSlots: deltaUnits,
              totalTasks: computedTotalTasks,
            }
          : {}),
        customerName,
        fatherOrHusbandName: fatherOrHusbandName || undefined,
        mobile: mobCheck.mobile,
        existingCustomerId: resolvedCustomerId,
        referenceNumber: resolvedReferenceNo,
        remarks: remarks || undefined,
        otpVerified: false,
        otpVerifiedAt: null,
        otpChallengeId: null,
        assignedStaffId: staffUser?.userId || assignedStaffId,
        assignedStaffName: staffUser?.fullName || null,
        assignedCounterCode,
        capacityOverride,
        capacityOverrideReason: capacityOverride ? overrideReason : null,
        pastSlotOverride: usedPastSlotOverride,
        pastSlotOverrideReason: usedPastSlotOverride ? overrideReason : null,
        overrideLabel: usedPastSlotOverride
          ? 'Admin Override / Past Slot'
          : capacityOverride
            ? 'Admin Override'
            : null,
        trackingTokenHash,
        trackingTokenExpiresAt,
        qrPayload: qrPayloadPersisted,
        auditHistory,
        createdBy: actor.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      erp.appointments.unshift(record);
      try {
        if (phase1Db) {
          const safeAppId = sanitizeKey(record.appointmentId);
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () =>
              phase1Db.runTransaction(async (tx) => {
                const dailyLimitPlan = await phase1Store.prepareServiceDailyLimitReserve({
                  tx,
                  db: phase1Db,
                  date: appointmentDate,
                  services: requestedLimitInputs,
                  baselineCountsByServiceId: baselineServiceCounts,
                  bypassLimit: capacityOverride,
                });
                await phase1Store.reserveSlotInTransaction({
                  tx,
                  db: phase1Db,
                  date: appointmentDate,
                  slotStartTime,
                  deltaUnits,
                  slotMaxCapacity: dayInfo.maxCustomersPerSlot,
                  dayMaxCapacity: dayInfo.dailyCapacity,
                  capacityOverride,
                  baselineSlotUnits,
                  baselineDayUnits,
                  slotAllocations,
                  baselineSlotUnitsMap,
                });
                dailyLimitPlan.commit();
                tx.set(
                  phase1Db.collection('appointments').doc(safeAppId),
                  sanitizeAppointmentForFirestore(record) as unknown as Record<string, unknown>
                );
              }),
          });
        } else {
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () => syncAppointmentToFirebase(record),
          });
        }
        syncAllocationsLocally(
          appointmentDate,
          slotAllocations,
          dayInfo.maxCustomersPerSlot,
          dayInfo.dailyCapacity,
          effectiveBaseSlotMinutes,
          dayInfo.slots
        );
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          const idx = erp.appointments.indexOf(record);
          if (idx >= 0) erp.appointments.splice(idx, 1);
          p3.docSequence.hydrateState(prevDocSeq);
        }
        if (err instanceof SlotCapacityConflictError) {
          return { errorStatus: err.statusCode, errorMessage: err.message };
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      try {
        await dispatchAppointmentNotifications({
          record,
          eventKey: 'APPOINTMENT_CONFIRMED',
          actorUserId: actor.userId,
          messagePreview: `Appointment ${record.appointmentId} (${record.tokenNumber}) confirmed for ${record.customerName} on ${formatDateDdMmYyyy(record.appointmentDate)} ${formatSlotLabel(record.slotStartTime, record.slotEndTime)}.`,
        });
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          const idx = erp.appointments.indexOf(record);
          if (idx >= 0) erp.appointments.splice(idx, 1);
          p3.docSequence.hydrateState(prevDocSeq);
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment notification to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      await phase1Store.appendAuditLog(phase1Db, {
        appointmentId: record.appointmentId,
        action: capacityOverride ? 'CAPACITY_OVERRIDE' : 'BOOKED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        before: null,
        after: buildAuditSnapshot(record),
        reason: capacityOverride ? overrideReason : undefined,
        notes: `Admin Created Booking by ${actor.userId}`,
        at: nowIso,
      }).catch(() => {});

      onPersistRuntime?.();

      return { record, trackingToken, qrPayloadEphemeral };
    });

    if ('errorStatus' in atomicRes && atomicRes.errorStatus) {
      return fail(res, atomicRes.errorMessage, atomicRes.errorStatus, (atomicRes as { extraData?: unknown }).extraData ?? null);
    }

    const { record, trackingToken, qrPayloadEphemeral } = atomicRes as {
      record: AppointmentRecord;
      trackingToken: string;
      qrPayloadEphemeral: string;
    };

    const responseSlip = {
      ...buildConfirmationSlip(record, p3),
      qrPayload: qrPayloadEphemeral,
    };
    const responsePayload = {
      success: true,
      message: `Appointment ${record.appointmentId} created & confirmed (${record.tokenNumber}).`,
      data: {
        appointmentId: record.appointmentId,
        appointment: sanitizeAppointmentForResponse(record),
        trackingToken,
        slip: responseSlip,
      },
      meta: { timestamp: new Date().toISOString() },
    };
    if (idem.present) {
      await phase1Store.saveIdempotency(
        phase1Db,
        'admin_book',
        idem.key,
        requestHash,
        201,
        responsePayload as unknown as Record<string, unknown>,
        record.appointmentId
      ).catch(() => {});
    }
    return res.status(201).json(responsePayload);
  });

  app.put('/api/appointments/:appointmentId', requireAuth, requireAppointmentPerm('EDIT'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const capacityOverride = Boolean(req.body?.capacityOverride);
    const pastSlotOverride = Boolean(req.body?.pastSlotOverride);
    const editOverrideReason = sanitizeText(
      String(req.body?.overrideReason || req.body?.pastSlotOverrideReason || req.body?.reason || '')
    );
    if (
      capacityOverride &&
      !securityStore.isMasterAdminUser(actor) &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT')
    ) {
      return fail(res, 'Forbidden: capacity override requires Master Admin or settings.EDIT permission.', 403);
    }
    if (pastSlotOverride) {
      if (!['ADMIN', 'MANAGER', 'STAFF'].includes(actor.role)) {
        return fail(res, 'Forbidden: Past-slot override is restricted to Admin and Staff accounts.', 403);
      }
      if (!editOverrideReason || editOverrideReason.length < 5) {
        return fail(res, 'Admin Override / Past Slot requires a justification reason (min 5 characters).', 422);
      }
    }

    const result = await erp.runAppointmentAtomic(async () => {
      const record = erp.appointments.find(
        (a) => a.appointmentId.toUpperCase() === appointmentId
      );
      if (!record) {
        return { errorStatus: 404, errorMessage: 'Appointment not found.' };
      }
      if (!canModifyAppointmentRecord(actor, record)) {
        return { errorStatus: 403, errorMessage: 'Forbidden: Appointment is assigned to another staff member.' };
      }
      const prevRecordSnapshot = {
        ...record,
        auditHistory: [...record.auditHistory],
        ...(Array.isArray(record.serviceItems) ? { serviceItems: record.serviceItems.map((i) => ({ ...i })) } : {}),
        ...(Array.isArray(record.reservedSlots) ? { reservedSlots: [...record.reservedSlots] } : {}),
      };
      if (record.status === 'Completed' || record.status === 'Cancelled') {
        return {
          errorStatus: 400,
          errorMessage: `Cannot edit a ${record.status} appointment.`,
        };
      }

      const nextCustomerName =
        req.body?.customerName !== undefined
          ? sanitizeText(String(req.body.customerName || ''))
          : record.customerName;
      if (!nextCustomerName || nextCustomerName.length < 2) {
        return { errorStatus: 400, errorMessage: 'Customer full name is required (minimum 2 characters).' };
      }

      const nextMobileCheck =
        req.body?.mobile !== undefined
          ? normalizeAppointmentMobile(req.body.mobile)
          : { valid: true, mobile: record.mobile, message: undefined };
      if (!nextMobileCheck.valid) {
        return {
          errorStatus: 400,
          errorMessage: nextMobileCheck.message || 'Valid 10-digit mobile number is required.',
        };
      }

      const settings = erp.appointmentSettings;
      const baseSlotMinutes = resolveBaseSlotMinutes(settings);
      const maxServicesAllowed = resolveMaxServicesPerAppointment(settings);
      const existingServiceIds =
        Array.isArray(record.serviceItems) && record.serviceItems.length > 0
          ? record.serviceItems
              .filter((item) => item && item.serviceStatus !== 'Cancelled')
              .map((item) => item.serviceId)
              .filter(Boolean)
          : record.serviceId
            ? [record.serviceId]
            : [];
      const rawEditServiceIds: string[] = Array.isArray(req.body?.serviceIds)
        ? req.body.serviceIds.map((id: unknown) => sanitizeText(String(id || ''))).filter(Boolean)
        : [];
      const hasExplicitServiceIds = Array.isArray(req.body?.serviceIds);
      const nextServiceIds = Array.from(
        new Set(
          hasExplicitServiceIds
            ? rawEditServiceIds
            : req.body?.serviceId !== undefined
              ? [sanitizeText(String(req.body.serviceId || ''))].filter(Boolean)
              : existingServiceIds
        )
      );
      if (nextServiceIds.length === 0) {
        return { errorStatus: 400, errorMessage: 'Select at least 1 service for this appointment.' };
      }
      if (nextServiceIds.length > maxServicesAllowed) {
        return { errorStatus: 400, errorMessage: `Maximum ${maxServicesAllowed} services allowed per appointment.` };
      }
      const nextServicesResolved = nextServiceIds.map((sid) =>
        erp.services.find((s) => s.serviceId === sid && !s.deletedAt)
      );
      if (nextServicesResolved.some((s) => !s)) {
        return { errorStatus: 404, errorMessage: 'One or more selected services were not found.' };
      }
      const resolvedNextServices = nextServicesResolved.filter(
        (s): s is NonNullable<typeof s> => Boolean(s)
      );
      const nextService = resolvedNextServices[0];

      const unifiedStore = req.app?.locals?.unifiedServicesStore;
      const existingItemByServiceId = new Map(
        (record.serviceItems || []).map((item) => [item.serviceId, item])
      );
      const nextServiceItems: AppointmentServiceItem[] = resolvedNextServices.map((svc, idx) => {
        const existingItem = existingItemByServiceId.get(svc.serviceId);
        const feeSnapshot = Number(
          unifiedStore?.getServiceById?.(svc.serviceId)?.price ??
            existingItem?.feeSnapshot ??
            svc.totalCustomerCharge ??
            svc.customerCharge ??
            0
        );
        const durationSnapshot = resolveServiceDurationMinutes(svc.serviceId, settings);
        const capacityUnits = calculateCapacityUnits(durationSnapshot, baseSlotMinutes);
        return {
          itemId: existingItem?.itemId || `item-${idx + 1}`,
          serviceId: svc.serviceId,
          serviceCode: svc.serviceCode,
          serviceName: svc.name,
          categoryName: svc.categoryName,
          feeSnapshot,
          durationSnapshot,
          capacityUnits,
          serviceStatus: existingItem?.serviceStatus || 'Pending',
          ...(existingItem?.assignedStaffId ? { assignedStaffId: existingItem.assignedStaffId } : {}),
          ...(existingItem?.assignedStaffName ? { assignedStaffName: existingItem.assignedStaffName } : {}),
          ...(existingItem?.notes ? { notes: existingItem.notes } : {}),
        };
      });
      const nextTotalFee = nextServiceItems.reduce((sum, item) => sum + item.feeSnapshot, 0);
      let nextAnnapurnaBundleSnap: ReturnType<typeof computeAnnapurnaBundleTotals> | null = null;
      const nextIncludesAnnapurna = resolvedNextServices.some((svc) => isAnnapurnaServiceCandidate(svc));
      if (nextIncludesAnnapurna) {
        const liveCfg = await loadLiveAnnapurnaBundleConfig();
        const nextFamCount =
          req.body?.familyMemberCount !== undefined
            ? clampFamilyMemberCount(req.body.familyMemberCount)
            : clampFamilyMemberCount(record.familyMemberCount ?? 1);
        const nextOptKeys = parseOptionalBundleKeys(req.body?.selectedOptionalBundleKeys);
        const nonAnnMins = resolvedNextServices
          .filter((svc) => !isAnnapurnaServiceCandidate(svc))
          .reduce((sum, svc) => sum + resolveServiceDurationMinutes(svc.serviceId, settings), 0);
        const nonAnnTasks = resolvedNextServices.filter((svc) => !isAnnapurnaServiceCandidate(svc)).length;
        const guard = validateAnnapurnaBookingTotals({
          config: liveCfg,
          familyMemberCount: nextFamCount,
          selectedOptionalKeys: nextOptKeys,
          clientTotalMinutes: req.body?.totalMinutes,
          clientTotalTasks: req.body?.totalTasks,
          clientMinutesPerPerson: req.body?.appliedMinutesPerPerson,
          clientConfigVersion: req.body?.configVersion,
          baseSlotMinutes,
          extraServiceMinutes: nonAnnMins,
          extraTaskCount: nonAnnTasks,
        });
        if (!guard.ok) {
          return {
            errorStatus: 422,
            errorMessage: `Annapurna bundled services verification failed: ${guard.errors.join(' ')}`,
          };
        }
        nextAnnapurnaBundleSnap = guard.expected;
        for (let idx = 0; idx < nextServiceItems.length; idx += 1) {
          if (isAnnapurnaServiceCandidate(resolvedNextServices[idx])) {
            nextServiceItems[idx].durationSnapshot = nextAnnapurnaBundleSnap.totalMinutes;
            nextServiceItems[idx].capacityUnits = Math.max(1, nextAnnapurnaBundleSnap.totalSlots);
          }
        }
      }
      const nextTotalDurationMinutes = nextServiceItems.reduce((sum, item) => sum + item.durationSnapshot, 0);
      const nextTotalUnits = nextServiceItems.reduce((sum, item) => sum + item.capacityUnits, 0);

      const nextDate =
        req.body?.appointmentDate !== undefined
          ? String(req.body.appointmentDate || '').trim()
          : record.appointmentDate;
      const rawNextSlot =
        req.body?.slotStartTime !== undefined
          ? String(req.body.slotStartTime || '').trim()
          : record.slotStartTime;
      const nextSlotStart = normalizeTimeTo24h(rawNextSlot) || '';

      if (!isValidIsoDate(nextDate)) {
        return { errorStatus: 400, errorMessage: 'Valid appointment date (YYYY-MM-DD) is required.' };
      }
      const slotMins = parseHhMmToMinutes(nextSlotStart);
      if (slotMins < 0) {
        return { errorStatus: 400, errorMessage: 'Valid appointment time (12-hour AM/PM IST) is required.' };
      }

      const servicesChanged =
        existingServiceIds.length !== nextServiceIds.length ||
        nextServiceIds.some((id, idx) => existingServiceIds[idx] !== id);
      const oldDate = record.appointmentDate;
      const oldSlotStart = record.slotStartTime;
      const oldUnits = getAppointmentCapacityUnits(record);
      const scheduleChanged = nextDate !== oldDate || nextSlotStart !== oldSlotStart;
      const allocationChanged = scheduleChanged || nextTotalUnits !== oldUnits || servicesChanged;
      const dateChanged = nextDate !== oldDate;
      const wasActive = !INACTIVE_SLOT_STATUSES.has(record.status);
      const defaultBaseMinutes = baseSlotMinutes;
      let moveBaseMinutes = defaultBaseMinutes;
      let moveSlotsRef: Array<{ slotStartTime: string; slotEndTime: string }> | undefined;
      const oldSlotAllocations = getAppointmentSlotAllocations(record, defaultBaseMinutes);
      let newSlotAllocations = buildContiguousSlotAllocations({
        startTime: nextSlotStart,
        totalUnits: nextTotalUnits,
        baseSlotMinutes: defaultBaseMinutes,
      });
      let baselineOldSlotUnitsMap = buildSlotBaselineMap(oldDate, oldSlotAllocations, defaultBaseMinutes);
      let baselineNewSlotUnitsMap = buildSlotBaselineMap(nextDate, newSlotAllocations, defaultBaseMinutes);
      const baselineOldSlotUnits = baselineOldSlotUnitsMap[oldSlotStart] ?? 0;
      const baselineOldDayUnits = getActiveUnitsForDay(oldDate);
      const baselineNewSlotUnits = baselineNewSlotUnitsMap[nextSlotStart] ?? 0;
      const baselineNewDayUnits = getActiveUnitsForDay(nextDate);
      let resolvedSlotEnd = formatMinutesToHHMM(slotMins + Math.max(nextTotalDurationMinutes, nextTotalUnits * defaultBaseMinutes));
      let nextReservedSlots = deriveReservedSlots(newSlotAllocations);
      let moveSlotMaxCap = Math.max(1, Number(settings.maxCustomersPerSlot || 2));
      let moveDayMaxCap = Math.max(1, Number(settings.dailyCapacity || 30));

      let usedPastSlotOverrideOnEdit = false;
      if (allocationChanged) {
        const dayInfo = generateSlotsForDate(
          erp,
          nextDate,
          new Date(),
          nextService.serviceId,
          true,
          undefined,
          { ignoreAdvanceWindow: true, excludeAppointmentId: record.appointmentId }
        );
        moveBaseMinutes = dayInfo.slotDurationMinutes || defaultBaseMinutes;
        moveSlotsRef = dayInfo.slots;
        moveSlotMaxCap = dayInfo.maxCustomersPerSlot;
        moveDayMaxCap = dayInfo.dailyCapacity;
        if (dayInfo.isPastDate && scheduleChanged && !capacityOverride && !pastSlotOverride) {
          return { errorStatus: 400, errorMessage: 'Cannot move appointment to a past date without Past-Slot Override.' };
        }
        const matchingSlot = dayInfo.slots.find((s) => s.slotStartTime === nextSlotStart);
        const isTargetPast = Boolean(dayInfo.isPastDate || matchingSlot?.status === 'PAST');
        if (capacityOverride) {
          newSlotAllocations = buildContiguousSlotAllocations({
            startTime: nextSlotStart,
            totalUnits: nextTotalUnits,
            baseSlotMinutes: moveBaseMinutes,
            slots: dayInfo.slots,
          });
          const lastAlloc = newSlotAllocations[newSlotAllocations.length - 1];
          const lastMatch = lastAlloc
            ? dayInfo.slots.find((s) => s.slotStartTime === lastAlloc.slotStartTime)
            : undefined;
          resolvedSlotEnd =
            lastMatch?.slotEndTime ||
            formatMinutesToHHMM(slotMins + Math.max(nextTotalDurationMinutes, nextTotalUnits * moveBaseMinutes));
          if (isTargetPast) usedPastSlotOverrideOnEdit = true;
        } else {
          const validation = validateAppointmentSlotSelection({
            dayInfo,
            slotStartTime: nextSlotStart,
            requiredUnits: nextTotalUnits,
            requiredDurationMinutes: nextTotalDurationMinutes,
            baseSlotMinutes: moveBaseMinutes,
            serviceLabel: nextService.name,
            allowPastSlotOverride: pastSlotOverride || (!scheduleChanged && Boolean(record.pastSlotOverride)),
          });
          if (!validation.ok) {
            const message =
              validation.code === 'DAY_CLOSED' && dayInfo.isHoliday
                ? `Appointments are not available on this holiday (${dayInfo.closedReason || 'Closed'}). Please select another working day.`
                : validation.message;
            return { errorStatus: validation.statusCode, errorMessage: message };
          }
          newSlotAllocations = validation.slotAllocations;
          resolvedSlotEnd = validation.bookingEndTime;
          usedPastSlotOverrideOnEdit = Boolean(
            (pastSlotOverride && isTargetPast) ||
              (scheduleChanged && validation.usedPastSlotOverride)
          );
        }
        if (isTargetPast && scheduleChanged && !capacityOverride && !pastSlotOverride) {
          return { errorStatus: 400, errorMessage: 'Target time slot has already passed in IST. Enable Past-Slot Override with reason.' };
        }
        nextReservedSlots = deriveReservedSlots(newSlotAllocations);
        baselineOldSlotUnitsMap = buildSlotBaselineMap(oldDate, oldSlotAllocations, moveBaseMinutes);
        baselineNewSlotUnitsMap = buildSlotBaselineMap(nextDate, newSlotAllocations, moveBaseMinutes, undefined, dayInfo.slots);
      }

      for (const svc of resolvedNextServices) {
        const duplicateBooking = findDuplicateActiveAppointment(erp, {
          mobile: nextMobileCheck.mobile,
          serviceId: svc.serviceId,
          appointmentDate: nextDate,
          excludeAppointmentId: record.appointmentId,
        });
        if (duplicateBooking) {
          return {
            errorStatus: 409,
            errorMessage: `Duplicate booking prevented: Mobile ${nextMobileCheck.mobile} already has ${duplicateBooking.appointmentId} for ${svc.name} on ${formatDateDdMmYyyy(nextDate)}.`,
          };
        }
      }

      const editOldServiceIds = existingServiceIds.slice();
      const editNewLimitInputs = getServiceLimitInputs(resolvedNextServices.map((s) => s.serviceId));
      const editNewServiceIds = editNewLimitInputs.map((s) => s.serviceId);
      const editDailyLimitRelevant = wasActive && (dateChanged || servicesChanged);
      const editAddedServiceIds = editDailyLimitRelevant
        ? editNewServiceIds.filter((id) => dateChanged || !editOldServiceIds.includes(id))
        : [];
      if (editAddedServiceIds.length > 0 && !capacityOverride) {
        const preCheckLimits = await evaluateServiceDailyLimitsForDate(
          nextDate,
          editAddedServiceIds,
          record.appointmentId
        );
        if (preCheckLimits.isBlocked) {
          return {
            errorStatus: 409,
            errorMessage: DAILY_LIMIT_REACHED_MESSAGE,
          };
        }
      }
      const editBaselineOldServiceCounts = buildServiceBaselineCountsMap(oldDate, editOldServiceIds);
      const editBaselineNewServiceCounts = buildServiceBaselineCountsMap(
        nextDate,
        editNewServiceIds,
        record.appointmentId
      );

      const nextExistingCustomerId =
        req.body?.existingCustomerId !== undefined
          ? sanitizeText(String(req.body.existingCustomerId || ''))
          : record.existingCustomerId || '';
      const nextReferenceNumber =
        req.body?.referenceNumber !== undefined
          ? sanitizeText(String(req.body.referenceNumber || ''))
          : record.referenceNumber || '';

      const matchedCustomer = resolveLinkedCustomer(erp, {
        existingCustomerId: nextExistingCustomerId,
        referenceNumber: nextReferenceNumber,
        mobile: nextMobileCheck.mobile,
      });
      const resolvedCustomerId =
        matchedCustomer?.customerId || (nextExistingCustomerId || undefined);
      const resolvedRefNo =
        nextReferenceNumber ||
        (matchedCustomer ? getCustomerReferenceNo(matchedCustomer) : undefined);

      const nextFatherOrHusband =
        req.body?.fatherOrHusbandName !== undefined
          ? sanitizeText(String(req.body.fatherOrHusbandName || '')) || undefined
          : record.fatherOrHusbandName;
      const nextRemarks =
        req.body?.remarks !== undefined
          ? sanitizeText(String(req.body.remarks || '')).slice(0, 400) || undefined
          : record.remarks;

      const canAssignOthers =
        securityStore.isMasterAdminUser(actor) ||
        actor.role === 'ADMIN' ||
        actor.role === 'MANAGER' ||
        securityStore.hasPermission(actor, 'appointments', 'ASSIGN');

      let nextStaffId = record.assignedStaffId ?? null;
      let nextStaffName = record.assignedStaffName ?? null;
      if (req.body?.assignedStaffId !== undefined) {
        const cleanStaff = sanitizeText(String(req.body.assignedStaffId || '')) || null;
        if (!canAssignOthers && cleanStaff !== (record.assignedStaffId ?? null)) {
          const isSelfClaimOfUnassigned =
            !record.assignedStaffId &&
            Boolean(cleanStaff && cleanStaff.toUpperCase() === actor.userId.toUpperCase());
          if (!isSelfClaimOfUnassigned) {
            return {
              errorStatus: 403,
              errorMessage: 'Forbidden: Missing appointments.ASSIGN permission to reassign appointments.',
            };
          }
        }
        if (cleanStaff) {
          const staffUser = securityStore.findUserByUserId(cleanStaff);
          if (!staffUser) {
            return { errorStatus: 404, errorMessage: 'Selected staff user not found.' };
          }
          nextStaffId = staffUser.userId;
          nextStaffName = staffUser.fullName;
        } else {
          nextStaffId = null;
          nextStaffName = null;
        }
      }
      const nextCounterCode =
        req.body?.assignedCounterCode !== undefined
          ? sanitizeText(String(req.body.assignedCounterCode || '')) || null
          : record.assignedCounterCode ?? null;
      if (!canAssignOthers && nextCounterCode !== (record.assignedCounterCode ?? null)) {
        return {
          errorStatus: 403,
          errorMessage: 'Forbidden: Missing appointments.ASSIGN permission to change counter assignment.',
        };
      }

      const changedFields: string[] = [];
      if (nextCustomerName !== record.customerName) changedFields.push('customerName');
      if (nextMobileCheck.mobile !== record.mobile) changedFields.push('mobile');
      if (servicesChanged || nextService.serviceId !== record.serviceId) changedFields.push('services');
      if ((resolvedCustomerId || '') !== (record.existingCustomerId || '')) changedFields.push('customerId');
      if ((resolvedRefNo || '') !== (record.referenceNumber || '')) changedFields.push('referenceNumber');
      if (scheduleChanged || allocationChanged) changedFields.push('schedule');
      if ((nextCounterCode || '') !== (record.assignedCounterCode || '')) changedFields.push('counter');
      if ((nextStaffId || '') !== (record.assignedStaffId || '')) changedFields.push('staff');

      const prevAuditSnapshot = buildAuditSnapshot(record);
      const prevSummary = `${record.customerName} (${maskMobile(record.mobile)}) · ${existingServiceIds.length} service(s) · ${formatDateDdMmYyyy(record.appointmentDate)} ${formatSlotRange12h(record.slotStartTime, record.slotEndTime)} IST`;

      if (dateChanged) {
        const nextTok = erp.allocateNextDailyToken(nextDate);
        record.tokenNumber = nextTok.tokenNumber;
        record.tokenSequence = nextTok.tokenSequence;
      }

      const nowIso = new Date().toISOString();
      record.customerName = nextCustomerName;
      record.fatherOrHusbandName = nextFatherOrHusband;
      record.mobile = nextMobileCheck.mobile;
      record.existingCustomerId = resolvedCustomerId;
      record.referenceNumber = resolvedRefNo;
      record.serviceId = nextService.serviceId;
      record.serviceCode = nextService.serviceCode;
      record.serviceName = nextService.name;
      record.categoryName = nextService.categoryName;
      record.estimatedCharge = nextTotalFee;
      record.serviceItems = nextServiceItems;
      record.totalServices = nextServiceItems.length;
      record.totalFee = nextTotalFee;
      record.totalDurationMinutes = nextTotalDurationMinutes;
      record.slotDurationMinutes = nextTotalDurationMinutes;
      record.totalCapacityUnits = nextTotalUnits;
      record.appointmentDate = nextDate;
      record.slotStartTime = nextSlotStart;
      record.slotEndTime = resolvedSlotEnd;
      record.reservedSlots = nextReservedSlots;
      if (nextAnnapurnaBundleSnap) {
        record.configVersion = nextAnnapurnaBundleSnap.configVersion;
        record.appliedServices = nextAnnapurnaBundleSnap.appliedServices;
        record.appliedMinutesPerPerson = nextAnnapurnaBundleSnap.minutesPerPerson;
        record.familyMemberCount = nextAnnapurnaBundleSnap.familyMemberCount;
        record.totalMinutes = nextTotalDurationMinutes;
        record.totalSlots = nextTotalUnits;
        record.totalTasks =
          nextAnnapurnaBundleSnap.totalTasks +
          resolvedNextServices.filter((svc) => !isAnnapurnaServiceCandidate(svc)).length;
      }
      record.remarks = nextRemarks;
      record.assignedStaffId = nextStaffId;
      record.assignedStaffName = nextStaffName;
      record.assignedCounterCode = nextCounterCode;
      if (capacityOverride) {
        record.capacityOverride = true;
        record.capacityOverrideReason = editOverrideReason || record.capacityOverrideReason || null;
      }
      if (usedPastSlotOverrideOnEdit) {
        record.pastSlotOverride = true;
        record.pastSlotOverrideReason = editOverrideReason || record.pastSlotOverrideReason || null;
        record.overrideLabel = 'Admin Override / Past Slot';
      } else if (record.capacityOverride && !record.overrideLabel) {
        record.overrideLabel = 'Admin Override';
      }
      record.updatedAt = nowIso;

      const newSummary = `${record.customerName} (${maskMobile(record.mobile)}) · ${nextServiceItems.length} service(s) · ${formatDateDdMmYyyy(record.appointmentDate)} ${formatSlotRange12h(record.slotStartTime, record.slotEndTime)} IST (${nextTotalUnits} slot(s) · ${record.tokenNumber})`;
      const reason = sanitizeText(String(req.body?.reason || ''));
      record.auditHistory.push(
        sanitizeAuditHistoryEntry({
          at: nowIso,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'EDITED',
          previousValue: prevSummary,
          newValue: newSummary,
          reason: reason || editOverrideReason || '',
          notes:
            changedFields.length > 0
              ? `Updated fields: ${changedFields.join(', ')}`
              : 'Appointment details saved',
        })
      );
      if (usedPastSlotOverrideOnEdit) {
        record.auditHistory.push(
          sanitizeAuditHistoryEntry({
            at: nowIso,
            actorUserId: actor.userId,
            actorRole: actor.role,
            action: 'PAST_SLOT_OVERRIDE',
            previousValue: prevSummary,
            newValue: `${formatDateDdMmYyyy(record.appointmentDate)} ${formatSlotRange12h(record.slotStartTime, record.slotEndTime)} IST`,
            reason: editOverrideReason || '',
            notes: `Admin Override / Past Slot applied during edit by ${actor.userId} (${actor.role})`,
          })
        );
        securityStore.addSecurityLog({
          actorUserId: actor.userId,
          eventType: 'SENSITIVE_ACTION',
          result: 'SUCCESS',
          ipAddress: getClientIp(req),
          deviceInfo: String(req.headers['user-agent'] || 'Web'),
          summary: `Admin Override / Past Slot on Edited Appointment ${record.appointmentId}: ${editOverrideReason || 'Desk override'}`,
        });
      }

      const phase1Db = getPhase1Firestore();
      try {
        if (phase1Db && wasActive && (allocationChanged || editDailyLimitRelevant)) {
          const safeAppId = sanitizeKey(record.appointmentId);
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () =>
              phase1Db.runTransaction(async (tx) => {
                const dailyLimitPlan = editDailyLimitRelevant
                  ? await phase1Store.prepareServiceDailyLimitMove({
                      tx,
                      db: phase1Db,
                      oldDate,
                      oldServiceIds: editOldServiceIds,
                      newDate: nextDate,
                      newServices: editNewLimitInputs,
                      baselineOldCounts: editBaselineOldServiceCounts,
                      baselineNewCounts: editBaselineNewServiceCounts,
                      bypassLimit: capacityOverride,
                    })
                  : { commit: () => {} };
                if (allocationChanged) {
                  await phase1Store.moveSlotInTransaction({
                    tx,
                    db: phase1Db,
                    oldDate,
                    oldSlotStartTime: oldSlotStart,
                    oldUnits,
                    newDate: nextDate,
                    newSlotStartTime: nextSlotStart,
                    newUnits: nextTotalUnits,
                    newSlotMaxCapacity: moveSlotMaxCap,
                    newDayMaxCapacity: moveDayMaxCap,
                    capacityOverride,
                    baselineNewSlotUnits,
                    baselineNewDayUnits,
                    baselineOldSlotUnits,
                    baselineOldDayUnits,
                    oldSlotAllocations,
                    newSlotAllocations,
                    baselineOldSlotUnitsMap,
                    baselineNewSlotUnitsMap,
                  });
                }
                dailyLimitPlan.commit();
                tx.set(
                  phase1Db.collection('appointments').doc(safeAppId),
                  sanitizeAppointmentForFirestore(record) as unknown as Record<string, unknown>
                );
              }),
          });
        } else {
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () => syncAppointmentToFirebase(record),
          });
        }
        if (allocationChanged && wasActive) {
          syncAllocationsLocally(
            oldDate,
            oldSlotAllocations,
            moveSlotMaxCap,
            moveDayMaxCap,
            moveBaseMinutes
          );
          syncAllocationsLocally(
            nextDate,
            newSlotAllocations,
            moveSlotMaxCap,
            moveDayMaxCap,
            moveBaseMinutes,
            moveSlotsRef
          );
        }
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          Object.assign(record, prevRecordSnapshot);
        }
        if (err instanceof SlotCapacityConflictError) {
          return { errorStatus: err.statusCode, errorMessage: err.message };
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment edit to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      await phase1Store.appendAuditLog(phase1Db, {
        appointmentId: record.appointmentId,
        action: 'EDITED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        before: prevAuditSnapshot,
        after: buildAuditSnapshot(record),
        reason: reason || undefined,
        notes:
          changedFields.length > 0
            ? `Updated fields: ${changedFields.join(', ')}`
            : 'Appointment details saved',
        at: nowIso,
      }).catch(() => {});

      onPersistRuntime?.();

      return { record };
    });

    if ('errorStatus' in result && result.errorStatus) {
      return fail(res, result.errorMessage, result.errorStatus);
    }

    const { record } = result as { record: AppointmentRecord };
    return ok(
      res,
      {
        appointment: sanitizeAppointmentForResponse(record),
        slip: buildConfirmationSlip(record, p3),
      },
      `Appointment ${record.appointmentId} updated successfully.`
    );
  });

  app.patch('/api/appointments/:appointmentId/reschedule', requireAuth, requireAppointmentPerm('EDIT'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const newDate = String(req.body?.appointmentDate || '').trim();
    const rawNewSlotStart = String(req.body?.slotStartTime || '').trim();
    const newSlotStart = normalizeTimeTo24h(rawNewSlotStart) || rawNewSlotStart;
    const reason = sanitizeText(String(req.body?.reason || ''));
    const capacityOverride = Boolean(req.body?.capacityOverride);
    const pastSlotOverride = Boolean(req.body?.pastSlotOverride);

    if (!isValidIsoDate(newDate) || parseHhMmToMinutes(newSlotStart) < 0) {
      return fail(res, 'Valid target appointmentDate (YYYY-MM-DD) and appointment time (12-hour AM/PM IST) are required.', 400);
    }
    if (!reason || reason.length < 3) {
      return fail(res, 'Reschedule reason is required.', 422);
    }
    if (
      capacityOverride &&
      !securityStore.isMasterAdminUser(actor) &&
      !securityStore.hasPermission(actor, 'settings', 'EDIT')
    ) {
      return fail(res, 'Forbidden: capacity override requires Master Admin or settings.EDIT permission.', 403);
    }
    if (pastSlotOverride && !['ADMIN', 'MANAGER', 'STAFF'].includes(actor.role)) {
      return fail(res, 'Forbidden: Past-slot override is restricted to Admin and Staff accounts.', 403);
    }

    const result = await erp.runAppointmentAtomic(async () => {
      const record = erp.appointments.find(
        (a) => a.appointmentId.toUpperCase() === appointmentId
      );
      if (!record) {
        return { errorStatus: 404, errorMessage: 'Appointment not found.' };
      }
      if (!canModifyAppointmentRecord(actor, record)) {
        return { errorStatus: 403, errorMessage: 'Forbidden: Appointment is assigned to another staff member.' };
      }
      if (record.status === 'Completed' || record.status === 'Cancelled') {
        return {
          errorStatus: 400,
          errorMessage: `Cannot reschedule a ${record.status} appointment.`,
        };
      }

      await refreshBlackoutsForDate(newDate);
      const dayInfo = generateSlotsForDate(erp, newDate, new Date(), record.serviceId, true, undefined, {
        ignoreAdvanceWindow: true,
        excludeAppointmentId: record.appointmentId,
      });
      if (dayInfo.isPastDate && !capacityOverride && !pastSlotOverride) {
        return { errorStatus: 400, errorMessage: 'Cannot reschedule into a past date without Past-Slot Override.' };
      }
      if ((dayInfo.isClosed || !dayInfo.isWorkingDay) && !capacityOverride) {
        return {
          errorStatus: 400,
          errorMessage: dayInfo.isBlackoutClosed
            ? dayInfo.closedReason || 'Online booking is closed on this date.'
            : dayInfo.isHoliday
              ? `Appointments are not available on this holiday (${dayInfo.closedReason || 'Closed'}). Please select another working day.`
              : 'Target date is outside center working days.',
        };
      }

      const matchingSlot = dayInfo.slots.find((s) => s.slotStartTime === newSlotStart);
      if (!matchingSlot && !capacityOverride) {
        return { errorStatus: 400, errorMessage: 'Target slot is outside configured working hours or falls during the Lunch Break.' };
      }
      const isReschPast = Boolean(dayInfo.isPastDate || matchingSlot?.status === 'PAST');
      if (isReschPast && !capacityOverride && !pastSlotOverride) {
        return { errorStatus: 400, errorMessage: 'Target time slot has already passed in IST. Enable Past-Slot Override to move into a past slot.' };
      }

      const recordUnits = getAppointmentCapacityUnits(record);
      const wasActive = !INACTIVE_SLOT_STATUSES.has(record.status);
      const reschBaseMinutes = dayInfo.slotDurationMinutes || resolveBaseSlotMinutes(erp.appointmentSettings);
      const oldSlotAllocations = getAppointmentSlotAllocations(record, reschBaseMinutes);
      const newSlotAllocations = buildContiguousSlotAllocations({
        startTime: newSlotStart,
        totalUnits: recordUnits,
        baseSlotMinutes: reschBaseMinutes,
        slots: dayInfo.slots,
      });
      const baselineOldSlotUnitsMap = buildSlotBaselineMap(record.appointmentDate, oldSlotAllocations, reschBaseMinutes);
      const baselineNewSlotUnitsMap = buildSlotBaselineMap(newDate, newSlotAllocations, reschBaseMinutes, undefined, dayInfo.slots);
      const baselineOldSlotUnits = baselineOldSlotUnitsMap[record.slotStartTime] ?? 0;
      const baselineOldDayUnits = getActiveUnitsForDay(record.appointmentDate);
      const baselineNewSlotUnits = baselineNewSlotUnitsMap[newSlotStart] ?? 0;
      const baselineNewDayUnits = getActiveUnitsForDay(newDate);

      if (!capacityOverride) {
        for (const alloc of newSlotAllocations) {
          const otherSlotUnits = getActiveUnitsForSlot(newDate, alloc.slotStartTime, record.appointmentId, reschBaseMinutes, dayInfo.slots);
          if (otherSlotUnits + alloc.units > dayInfo.maxCustomersPerSlot) {
            return {
              errorStatus: 409,
              errorMessage: formatCapacityConflictMessage({
                scopeLabel: `Target slot ${formatTime12h(alloc.slotStartTime)} on ${formatDateDdMmYyyy(newDate)}`,
                used: otherSlotUnits,
                max: dayInfo.maxCustomersPerSlot,
                required: alloc.units,
              }),
            };
          }
        }
      }

      const sameDayMove = record.appointmentDate === newDate;
      const otherDayUnits = getActiveUnitsForDay(newDate, record.appointmentId);
      if (
        !sameDayMove &&
        otherDayUnits + recordUnits > dayInfo.dailyCapacity &&
        !capacityOverride
      ) {
        return {
          errorStatus: 409,
          errorMessage: formatCapacityConflictMessage({
            scopeLabel: `Daily capacity on ${formatDateDdMmYyyy(newDate)}`,
            used: otherDayUnits,
            max: dayInfo.dailyCapacity,
            required: recordUnits,
          }),
        };
      }

      const reschServiceIds = getAppointmentServiceIds(record);
      const reschLimitInputs = getServiceLimitInputs(reschServiceIds);
      if ((!sameDayMove || !wasActive) && !capacityOverride) {
        const preCheckLimits = await evaluateServiceDailyLimitsForDate(
          newDate,
          reschServiceIds,
          record.appointmentId
        );
        if (preCheckLimits.isBlocked) {
          return {
            errorStatus: 409,
            errorMessage: DAILY_LIMIT_REACHED_MESSAGE,
          };
        }
      }
      const reschBaselineOldServiceCounts = buildServiceBaselineCountsMap(
        record.appointmentDate,
        reschServiceIds
      );
      const reschBaselineNewServiceCounts = buildServiceBaselineCountsMap(
        newDate,
        reschServiceIds,
        record.appointmentId
      );

      const prevAuditSnapshot = buildAuditSnapshot(record);
      const prevDateVal = record.appointmentDate;
      const prevSlotVal = record.slotStartTime;
      const prevEndVal = record.slotEndTime;
      const prevDurVal = record.slotDurationMinutes;
      const prevTokenNum = record.tokenNumber;
      const prevTokenSeq = record.tokenSequence;
      const prevReschDate = record.rescheduledFromDate;
      const prevReschSlot = record.rescheduledFromSlot;
      const prevStatusVal = record.status;
      const prevUpdatedVal = record.updatedAt;
      const prevAuditLen = record.auditHistory.length;

      const prevDate = record.appointmentDate;
      const prevSlot = record.slotStartTime;
      const nowIso = new Date().toISOString();

      if (!sameDayMove) {
        const nextTok = erp.allocateNextDailyToken(newDate);
        record.tokenNumber = nextTok.tokenNumber;
        record.tokenSequence = nextTok.tokenSequence;
      }

      const lastReschAlloc = newSlotAllocations[newSlotAllocations.length - 1];
      const lastReschMatch = lastReschAlloc
        ? dayInfo.slots.find((s) => s.slotStartTime === lastReschAlloc.slotStartTime)
        : undefined;
      const totalReschDur = Number(
        record.totalDurationMinutes ||
          record.slotDurationMinutes ||
          recordUnits * reschBaseMinutes
      );
      record.rescheduledFromDate = prevDate;
      record.rescheduledFromSlot = prevSlot;
      record.appointmentDate = newDate;
      record.slotStartTime = newSlotStart;
      record.slotEndTime =
        lastReschMatch?.slotEndTime ||
        formatMinutesToHhMm(parseHhMmToMinutes(newSlotStart) + Math.max(totalReschDur, recordUnits * reschBaseMinutes));
      record.slotDurationMinutes = Math.max(totalReschDur, recordUnits * reschBaseMinutes);
      record.reservedSlots = deriveReservedSlots(newSlotAllocations);
      record.status = 'Confirmed';
      if (isReschPast && (pastSlotOverride || capacityOverride)) {
        record.pastSlotOverride = true;
        record.pastSlotOverrideReason = reason;
        record.overrideLabel = 'Admin Override / Past Slot';
      }
      record.updatedAt = nowIso;
      record.auditHistory.push({
        at: nowIso,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'RESCHEDULED',
        previousValue: `${formatDateDdMmYyyy(prevDate)} ${formatTime12h(prevSlot)} IST`,
        newValue: `${formatDateDdMmYyyy(newDate)} ${formatTime12h(newSlotStart)} IST (${record.tokenNumber})`,
        reason,
      });
      if (isReschPast && (pastSlotOverride || capacityOverride)) {
        record.auditHistory.push({
          at: nowIso,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'PAST_SLOT_OVERRIDE',
          previousValue: `${formatDateDdMmYyyy(prevDate)} ${formatTime12h(prevSlot)} IST`,
          newValue: `${formatDateDdMmYyyy(newDate)} ${formatTime12h(newSlotStart)} IST`,
          reason,
          notes: `Admin Override / Past Slot applied during reschedule by ${actor.userId} (${actor.role})`,
        });
      }

      const phase1Db = getPhase1Firestore();
      try {
        if (phase1Db) {
          const safeAppId = sanitizeKey(record.appointmentId);
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () =>
              phase1Db.runTransaction(async (tx) => {
                const dailyLimitPlan = wasActive
                  ? await phase1Store.prepareServiceDailyLimitMove({
                      tx,
                      db: phase1Db,
                      oldDate: prevDate,
                      oldServiceIds: reschServiceIds,
                      newDate,
                      newServices: reschLimitInputs,
                      baselineOldCounts: reschBaselineOldServiceCounts,
                      baselineNewCounts: reschBaselineNewServiceCounts,
                      bypassLimit: capacityOverride,
                    })
                  : await phase1Store.prepareServiceDailyLimitReserve({
                      tx,
                      db: phase1Db,
                      date: newDate,
                      services: reschLimitInputs,
                      baselineCountsByServiceId: reschBaselineNewServiceCounts,
                      bypassLimit: capacityOverride,
                    });
                if (wasActive) {
                  await phase1Store.moveSlotInTransaction({
                    tx,
                    db: phase1Db,
                    oldDate: prevDate,
                    oldSlotStartTime: prevSlot,
                    oldUnits: recordUnits,
                    newDate,
                    newSlotStartTime: newSlotStart,
                    newUnits: recordUnits,
                    newSlotMaxCapacity: dayInfo.maxCustomersPerSlot,
                    newDayMaxCapacity: dayInfo.dailyCapacity,
                    capacityOverride,
                    baselineNewSlotUnits,
                    baselineNewDayUnits,
                    baselineOldSlotUnits,
                    baselineOldDayUnits,
                    oldSlotAllocations,
                    newSlotAllocations,
                    baselineOldSlotUnitsMap,
                    baselineNewSlotUnitsMap,
                  });
                } else {
                  await phase1Store.reserveSlotInTransaction({
                    tx,
                    db: phase1Db,
                    date: newDate,
                    slotStartTime: newSlotStart,
                    deltaUnits: recordUnits,
                    slotMaxCapacity: dayInfo.maxCustomersPerSlot,
                    dayMaxCapacity: dayInfo.dailyCapacity,
                    capacityOverride,
                    baselineSlotUnits: baselineNewSlotUnits,
                    baselineDayUnits: baselineNewDayUnits,
                    slotAllocations: newSlotAllocations,
                    baselineSlotUnitsMap: baselineNewSlotUnitsMap,
                  });
                }
                dailyLimitPlan.commit();
                tx.set(
                  phase1Db.collection('appointments').doc(safeAppId),
                  sanitizeAppointmentForFirestore(record) as unknown as Record<string, unknown>
                );
              }),
          });
        } else {
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () => syncAppointmentToFirebase(record),
          });
        }
        syncAllocationsLocally(
          prevDate,
          oldSlotAllocations,
          dayInfo.maxCustomersPerSlot,
          dayInfo.dailyCapacity,
          reschBaseMinutes
        );
        syncAllocationsLocally(
          newDate,
          newSlotAllocations,
          dayInfo.maxCustomersPerSlot,
          dayInfo.dailyCapacity,
          reschBaseMinutes,
          dayInfo.slots
        );
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          record.appointmentDate = prevDateVal;
          record.slotStartTime = prevSlotVal;
          record.slotEndTime = prevEndVal;
          record.slotDurationMinutes = prevDurVal;
          record.tokenNumber = prevTokenNum;
          record.tokenSequence = prevTokenSeq;
          record.rescheduledFromDate = prevReschDate;
          record.rescheduledFromSlot = prevReschSlot;
          record.status = prevStatusVal;
          record.updatedAt = prevUpdatedVal;
          record.auditHistory.length = prevAuditLen;
        }
        if (err instanceof SlotCapacityConflictError) {
          return { errorStatus: err.statusCode, errorMessage: err.message };
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist reschedule to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      try {
        await dispatchAppointmentNotifications({
          record,
          eventKey: 'APPOINTMENT_RESCHEDULED',
          actorUserId: actor.userId,
          messagePreview: `Appointment ${record.appointmentId} rescheduled to ${formatDateDdMmYyyy(record.appointmentDate)} ${formatSlotLabel(record.slotStartTime, record.slotEndTime)} (Token ${record.tokenNumber}).`,
        });
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          record.appointmentDate = prevDateVal;
          record.slotStartTime = prevSlotVal;
          record.slotEndTime = prevEndVal;
          record.slotDurationMinutes = prevDurVal;
          record.tokenNumber = prevTokenNum;
          record.tokenSequence = prevTokenSeq;
          record.rescheduledFromDate = prevReschDate;
          record.rescheduledFromSlot = prevReschSlot;
          record.status = prevStatusVal;
          record.updatedAt = prevUpdatedVal;
          record.auditHistory.length = prevAuditLen;
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist reschedule notification to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      await phase1Store.appendAuditLog(phase1Db, {
        appointmentId: record.appointmentId,
        action: 'RESCHEDULED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        before: prevAuditSnapshot,
        after: buildAuditSnapshot(record),
        reason,
        at: nowIso,
      }).catch(() => {});

      onPersistRuntime?.();

      return { record };
    });

    if ('errorStatus' in result && result.errorStatus) {
      return fail(res, result.errorMessage, result.errorStatus);
    }

    const { record } = result as { record: AppointmentRecord };
    return ok(
      res,
      {
        appointment: sanitizeAppointmentForResponse(record),
        slip: buildConfirmationSlip(record, p3),
      },
      `Appointment ${record.appointmentId} rescheduled to ${formatDateDdMmYyyy(record.appointmentDate)} · ${formatTime12h(record.slotStartTime)} IST (${record.tokenNumber}).`
    );
  });

  app.patch('/api/appointments/:appointmentId/status', requireAuth, requireAppointmentPerm('EDIT'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const targetStatus = String(req.body?.status || '').trim() as AppointmentStatus;
    const reason = sanitizeText(String(req.body?.reason || ''));
    const notes = sanitizeText(String(req.body?.notes || ''));

    const allowedTargets: AppointmentStatus[] = [
      'Confirmed',
      'Checked In',
      'Waiting',
      'Serving',
      'In Progress',
      'Completed',
      'Cancelled',
      'No Show',
      'Rescheduled',
    ];
    if (!allowedTargets.includes(targetStatus)) {
      return fail(res, 'Invalid target appointment status.', 400);
    }
    if (targetStatus === 'Cancelled' && (!reason || reason.length < 3)) {
      return fail(res, 'Cancellation requires a reason (minimum 3 characters).', 422);
    }

    const result = await erp.runAppointmentAtomic(async () => {
      const record = erp.appointments.find(
        (a) => a.appointmentId.toUpperCase() === appointmentId
      );
      if (!record) {
        return { errorStatus: 404, errorMessage: 'Appointment not found.' };
      }
      if (!canModifyAppointmentRecord(actor, record)) {
        return { errorStatus: 403, errorMessage: 'Forbidden: Appointment is assigned to another staff member.' };
      }
      if (record.status === 'Cancelled' && targetStatus !== 'Cancelled') {
        return { errorStatus: 400, errorMessage: 'Cancelled appointments cannot be reopened. Create a new booking instead.' };
      }

      const rawExpectedRev = req.body?.expectedRev ?? req.body?._rev;
      if (rawExpectedRev !== undefined && rawExpectedRev !== null && rawExpectedRev !== '') {
        const expectedRev = Number(rawExpectedRev);
        const currentRev = Number(record._rev ?? 0);
        if (Number.isFinite(expectedRev) && expectedRev !== currentRev) {
          return {
            errorStatus: 409,
            errorMessage:
              'Revision conflict: This appointment was updated by another operator. Please refresh and try again.',
            errorData: {
              code: 'REVISION_CONFLICT',
              expectedRev,
              currentRev,
              appointment: sanitizeAppointmentForResponse(record),
            },
          };
        }
      }

      // Idempotent duplicate-click protection: preserve original completion timestamp & operator
      if (record.status === 'Completed' && targetStatus === 'Completed') {
        return { record, alreadyCompleted: true };
      }

      const prevAuditSnapshot = buildAuditSnapshot(record);
      const prevStatus = record.status;
      const prevCancelReason = record.cancelReason;
      const prevCompletedAt = record.completedAt;
      const prevCompletedBy = record.completedBy;
      const prevCompletedByUserId = record.completedByUserId;
      const prevRev = record._rev;
      const prevServiceItems = Array.isArray(record.serviceItems)
        ? record.serviceItems.map((si) => ({ ...si }))
        : undefined;
      const prevUpdatedAt = record.updatedAt;
      const prevAuditLen = record.auditHistory.length;
      const wasActive = !INACTIVE_SLOT_STATUSES.has(prevStatus);
      const nextActive = !INACTIVE_SLOT_STATUSES.has(targetStatus);
      const statusBaseMinutes = resolveBaseSlotMinutes(erp.appointmentSettings);
      const deltaUnits = getAppointmentCapacityUnits(record);
      const statusSlotAllocations = getAppointmentSlotAllocations(
        { ...record, status: wasActive ? prevStatus : targetStatus },
        statusBaseMinutes
      );
      const baselineSlotUnitsMap = buildSlotBaselineMap(
        record.appointmentDate,
        statusSlotAllocations,
        statusBaseMinutes
      );
      const baselineSlotUnits = baselineSlotUnitsMap[record.slotStartTime] ?? 0;
      const baselineDayUnits = getActiveUnitsForDay(record.appointmentDate);
      const slotMaxCap = Math.max(1, Number(erp.appointmentSettings.maxCustomersPerSlot || 2));
      const dayMaxCap = Math.max(1, Number(erp.appointmentSettings.dailyCapacity || 30));
      const statusServiceIds = getAppointmentServiceIds(record);
      const statusLimitInputs = getServiceLimitInputs(statusServiceIds);
      const statusBaselineServiceCounts = buildServiceBaselineCountsMap(
        record.appointmentDate,
        statusServiceIds
      );

      const nowIso = new Date().toISOString();
      record.status = targetStatus;
      record._rev = (Number(record._rev) || 0) + 1;
      if (targetStatus === 'Cancelled') {
        record.cancelReason = reason;
      }
      if (targetStatus === 'Completed') {
        record.completedAt = nowIso;
        record.completedBy = actor.fullName || actor.userId;
        record.completedByUserId = actor.userId;
        if (Array.isArray(record.serviceItems)) {
          record.serviceItems = record.serviceItems.map((si) =>
            si.serviceStatus === 'Cancelled' ? si : { ...si, serviceStatus: 'Completed' }
          );
        }
      } else if (prevStatus === 'Completed') {
        record.completedAt = null;
        record.completedBy = null;
        record.completedByUserId = null;
      }
      record.updatedAt = nowIso;
      const statusNote =
        targetStatus === 'Completed'
          ? notes || `Marked completed by ${actor.fullName || actor.userId}`
          : notes || '';
      record.auditHistory.push(
        sanitizeAuditHistoryEntry({
          at: nowIso,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: targetStatus === 'Cancelled' ? 'CANCELLED' : 'STATUS_CHANGED',
          previousValue: prevStatus,
          newValue: targetStatus,
          reason: reason || '',
          ...(statusNote ? { notes: statusNote } : {}),
        })
      );

      const phase1Db = getPhase1Firestore();
      try {
        if (phase1Db && wasActive !== nextActive) {
          const safeAppId = sanitizeKey(record.appointmentId);
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () =>
              phase1Db.runTransaction(async (tx) => {
                const dailyLimitPlan =
                  wasActive && !nextActive
                    ? await phase1Store.prepareServiceDailyLimitRelease({
                        tx,
                        db: phase1Db,
                        date: record.appointmentDate,
                        serviceIds: statusServiceIds,
                        baselineCountsByServiceId: statusBaselineServiceCounts,
                      })
                    : await phase1Store.prepareServiceDailyLimitReserve({
                        tx,
                        db: phase1Db,
                        date: record.appointmentDate,
                        services: statusLimitInputs,
                        baselineCountsByServiceId: statusBaselineServiceCounts,
                        bypassLimit: true,
                      });
                if (wasActive && !nextActive) {
                  await phase1Store.releaseSlotInTransaction({
                    tx,
                    db: phase1Db,
                    date: record.appointmentDate,
                    slotStartTime: record.slotStartTime,
                    deltaUnits,
                    slotMaxCapacity: slotMaxCap,
                    dayMaxCapacity: dayMaxCap,
                    baselineSlotUnits,
                    baselineDayUnits,
                    slotAllocations: statusSlotAllocations,
                    baselineSlotUnitsMap,
                  });
                } else {
                  await phase1Store.reserveSlotInTransaction({
                    tx,
                    db: phase1Db,
                    date: record.appointmentDate,
                    slotStartTime: record.slotStartTime,
                    deltaUnits,
                    slotMaxCapacity: slotMaxCap,
                    dayMaxCapacity: dayMaxCap,
                    capacityOverride: true,
                    baselineSlotUnits,
                    baselineDayUnits,
                    slotAllocations: statusSlotAllocations,
                    baselineSlotUnitsMap,
                  });
                }
                dailyLimitPlan.commit();
                tx.set(
                  phase1Db.collection('appointments').doc(safeAppId),
                  sanitizeAppointmentForFirestore(record) as unknown as Record<string, unknown>
                );
              }),
          });
        } else {
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () => syncAppointmentToFirebase(record),
          });
        }
        if (wasActive !== nextActive) {
          syncAllocationsLocally(
            record.appointmentDate,
            statusSlotAllocations,
            slotMaxCap,
            dayMaxCap,
            statusBaseMinutes
          );
        }
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          record.status = prevStatus;
          record.cancelReason = prevCancelReason;
          record.completedAt = prevCompletedAt;
          record.completedBy = prevCompletedBy;
          record.completedByUserId = prevCompletedByUserId;
          record._rev = prevRev;
          if (prevServiceItems) record.serviceItems = prevServiceItems;
          record.updatedAt = prevUpdatedAt;
          record.auditHistory.length = prevAuditLen;
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment status to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      if (targetStatus === 'Cancelled') {
        try {
          await dispatchAppointmentNotifications({
            record,
            eventKey: 'APPOINTMENT_CANCELLED',
            actorUserId: actor.userId,
            messagePreview: `Appointment ${record.appointmentId} for ${formatDateDdMmYyyy(record.appointmentDate)} at ${formatTime12h(record.slotStartTime)} IST has been cancelled. Reason: ${reason}.`,
          });
        } catch (err) {
          const opCtx = operationContextStorage.getStore();
          if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
            record.status = prevStatus;
            record.cancelReason = prevCancelReason;
            record.completedAt = prevCompletedAt;
            record.completedBy = prevCompletedBy;
            record.completedByUserId = prevCompletedByUserId;
            record._rev = prevRev;
            if (prevServiceItems) record.serviceItems = prevServiceItems;
            record.updatedAt = prevUpdatedAt;
            record.auditHistory.length = prevAuditLen;
          }
          const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
          const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist cancellation notification to Cloud Firestore.';
          return { errorStatus: status, errorMessage: msg };
        }
      }

      await phase1Store.appendAuditLog(phase1Db, {
        appointmentId: record.appointmentId,
        action: targetStatus === 'Cancelled' ? 'CANCELLED' : 'STATUS_CHANGED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        before: prevAuditSnapshot,
        after: buildAuditSnapshot(record),
        reason: reason || undefined,
        notes:
          targetStatus === 'Completed'
            ? notes || `Marked completed by ${actor.fullName || actor.userId}`
            : notes || undefined,
        at: nowIso,
      }).catch(() => {});

      onPersistRuntime?.();
      return { record };
    });

    if ('errorStatus' in result && result.errorStatus) {
      const errorData = 'errorData' in result ? result.errorData : null;
      return fail(res, result.errorMessage, result.errorStatus, errorData);
    }

    const { record } = result as { record: AppointmentRecord };
    return ok(
      res,
      { appointment: sanitizeAppointmentForResponse(record) },
      `Appointment ${record.appointmentId} marked as ${record.status}.`
    );
  });

  app.patch('/api/appointments/:appointmentId/assign', requireAuth, requireAppointmentPerm('EDIT'), async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const assignedStaffId = sanitizeText(String(req.body?.assignedStaffId || '')) || null;
    const assignedCounterCode = sanitizeText(String(req.body?.assignedCounterCode || '')) || null;
    const notes = sanitizeText(String(req.body?.notes || ''));

    const result = await erp.runAppointmentAtomic(async () => {
      const record = erp.appointments.find(
        (a) => a.appointmentId.toUpperCase() === appointmentId
      );
      if (!record) {
        return { errorStatus: 404, errorMessage: 'Appointment not found.' };
      }
      if (!canModifyAppointmentRecord(actor, record)) {
        return { errorStatus: 403, errorMessage: 'Forbidden: Appointment is assigned to another staff member.' };
      }
      const canAssignOthers =
        securityStore.isMasterAdminUser(actor) ||
        actor.role === 'ADMIN' ||
        actor.role === 'MANAGER' ||
        securityStore.hasPermission(actor, 'appointments', 'ASSIGN');
      if (!canAssignOthers && assignedStaffId && assignedStaffId.toUpperCase() !== actor.userId.toUpperCase()) {
        return {
          errorStatus: 403,
          errorMessage: 'Forbidden: Missing appointments.ASSIGN permission to assign appointments to other staff.',
        };
      }

      const staffUser = assignedStaffId ? securityStore.findUserByUserId(assignedStaffId) : undefined;
      if (assignedStaffId && !staffUser) {
        return { errorStatus: 404, errorMessage: 'Selected staff user not found.' };
      }

      const prevAuditSnapshot = buildAuditSnapshot(record);
      const prevStaffId = record.assignedStaffId;
      const prevStaffName = record.assignedStaffName;
      const prevCounter = record.assignedCounterCode;
      const prevUpdatedAt = record.updatedAt;
      const prevAuditLen = record.auditHistory.length;

      const prevAssign = `${record.assignedStaffId || 'Unassigned'} / ${record.assignedCounterCode || 'No Counter'}`;
      record.assignedStaffId = staffUser?.userId || null;
      record.assignedStaffName = staffUser?.fullName || null;
      record.assignedCounterCode = assignedCounterCode;
      record.updatedAt = new Date().toISOString();
      record.auditHistory.push(
        sanitizeAuditHistoryEntry({
          at: record.updatedAt,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'STAFF_ASSIGNED',
          previousValue: prevAssign,
          newValue: `${record.assignedStaffId || 'Unassigned'} / ${record.assignedCounterCode || 'No Counter'}`,
          reason: '',
          ...(notes ? { notes } : {}),
        })
      );

      try {
        await runCoordinatorProtectedDirectWrite({
          collection: 'appointments',
          docId: record.appointmentId,
          label: `appointments/${record.appointmentId}`,
          rawBody: req.body,
          writeFn: () => syncAppointmentToFirebase(record),
        });
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          record.assignedStaffId = prevStaffId;
          record.assignedStaffName = prevStaffName;
          record.assignedCounterCode = prevCounter;
          record.updatedAt = prevUpdatedAt;
          record.auditHistory.length = prevAuditLen;
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        return {
          errorStatus: status,
          errorMessage: err instanceof Error ? err.message : 'Unable to persist assignment to Cloud Firestore.',
        };
      }

      await phase1Store.appendAuditLog(getPhase1Firestore(), {
        appointmentId: record.appointmentId,
        action: 'STAFF_ASSIGNED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        before: prevAuditSnapshot,
        after: buildAuditSnapshot(record),
        notes: notes || undefined,
        at: record.updatedAt,
      }).catch(() => {});

      onPersistRuntime?.();
      return { record };
    });

    if ('errorStatus' in result && result.errorStatus) {
      return fail(res, result.errorMessage, result.errorStatus);
    }

    const { record } = result as { record: AppointmentRecord };
    return ok(
      res,
      { appointment: sanitizeAppointmentForResponse(record) },
      `Updated counter/staff assignment for ${record.appointmentId}.`
    );
  });

  app.get('/api/appointments/:appointmentId/slip.pdf', requireAuth, requireAppointmentPerm('VIEW'), async (req, res) => {
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const record = erp.appointments.find(
      (a) => a.appointmentId.toUpperCase() === appointmentId
    );
    if (!record) {
      return fail(res, 'Appointment not found.', 404);
    }
    try {
      const ledger = computeAppointmentLedgerSummary(record);
      const pdfBuf = await generateAppointmentSlipPdfBuffer(record, p3, {
        paymentStatusLabel: ledger.paymentStatus,
        paidAmount: ledger.totalPaid,
        balanceDue: ledger.totalDue,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="MUN_Appointment_${record.appointmentId}.pdf"`
      );
      return res.status(200).send(pdfBuf);
    } catch (err) {
      return fail(
        res,
        err instanceof Error ? err.message : 'Unable to generate PDF slip.',
        500
      );
    }
  });

  // =========================================================================
  // APPOINTMENT ANALYTICS & REPORTS (RBAC PROTECTED)
  // =========================================================================

  app.get('/api/appointments/reports', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    if (actor.role === 'CUSTOMER') {
      return fail(res, 'Forbidden: Customers cannot view center-wide appointment reports.', 403);
    }
    if (!securityStore.hasPermission(actor, 'appointments' as ModuleKey, 'VIEW')) {
      return fail(res, `Forbidden: ${actor.role} lacks appointments.VIEW permission.`, 403);
    }

    const todayIst = getTodayIstDate();
    const dateFrom = typeof req.query.dateFrom === 'string' && isValidIsoDate(req.query.dateFrom.trim()) ? req.query.dateFrom.trim() : '';
    const dateTo = typeof req.query.dateTo === 'string' && isValidIsoDate(req.query.dateTo.trim()) ? req.query.dateTo.trim() : '';
    const serviceFilter = typeof req.query.serviceId === 'string' ? req.query.serviceId.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';

    const matched = erp.appointments.filter((a) => {
      if (dateFrom && a.appointmentDate < dateFrom) return false;
      if (dateTo && a.appointmentDate > dateTo) return false;
      if (serviceFilter && serviceFilter !== 'ALL' && a.serviceId !== serviceFilter) return false;
      if (statusFilter && statusFilter !== 'ALL' && a.status !== statusFilter) return false;
      return true;
    });

    const serviceMap = new Map<string, {
      serviceId: string;
      serviceName: string;
      total: number;
      completed: number;
      cancelled: number;
      noShow: number;
      upcoming: number;
      estimatedRevenue: number;
    }>();

    const dateMap = new Map<string, {
      date: string;
      dateDisplay: string;
      totalBooked: number;
      activeCount: number;
      dailyCapacity: number;
      remainingCapacity: number;
      completed: number;
      cancelled: number;
      noShow: number;
      waitingOrQueue: number;
    }>();

    const scheduleCache = new Map<string, ReturnType<typeof resolveEffectiveDaySchedule>>();
    const counts = {
      total: matched.length,
      today: 0,
      upcoming: 0,
      confirmed: 0,
      checkedIn: 0,
      waiting: 0,
      serving: 0,
      inProgress: 0,
      completed: 0,
      cancelled: 0,
      noShow: 0,
    };
    const sourceBreakdown = {
      publicOnline: 0,
      customerPortal: 0,
      adminDesk: 0,
    };

    for (const a of matched) {
      if (a.appointmentDate === todayIst) counts.today += 1;
      if (
        a.appointmentDate >= todayIst &&
        !INACTIVE_SLOT_STATUSES.has(a.status) &&
        a.status !== 'Completed' &&
        a.status !== 'No Show'
      ) {
        counts.upcoming += 1;
      }
      if (a.status === 'Confirmed') counts.confirmed += 1;
      else if (a.status === 'Checked In') counts.checkedIn += 1;
      else if (a.status === 'Waiting') counts.waiting += 1;
      else if (a.status === 'Serving') counts.serving += 1;
      else if (a.status === 'In Progress') counts.inProgress += 1;
      else if (a.status === 'Completed') counts.completed += 1;
      else if (a.status === 'Cancelled') counts.cancelled += 1;
      else if (a.status === 'No Show') counts.noShow += 1;

      if (a.bookingSource === 'Public Online Booking') sourceBreakdown.publicOnline += 1;
      else if (a.bookingSource === 'Customer Portal Booking') sourceBreakdown.customerPortal += 1;
      else if (a.bookingSource === 'Admin Created Booking') sourceBreakdown.adminDesk += 1;

      const sEntry = serviceMap.get(a.serviceId) ?? {
        serviceId: a.serviceId,
        serviceName: a.serviceName,
        total: 0,
        completed: 0,
        cancelled: 0,
        noShow: 0,
        upcoming: 0,
        estimatedRevenue: 0,
      };
      sEntry.total += 1;
      if (a.status === 'Completed') sEntry.completed += 1;
      if (a.status === 'Cancelled') sEntry.cancelled += 1;
      if (a.status === 'No Show') sEntry.noShow += 1;
      if (a.appointmentDate >= todayIst && !INACTIVE_SLOT_STATUSES.has(a.status) && a.status !== 'Completed' && a.status !== 'No Show') {
        sEntry.upcoming += 1;
      }
      if (!INACTIVE_SLOT_STATUSES.has(a.status) && a.status !== 'No Show') {
        sEntry.estimatedRevenue += Number(a.estimatedCharge || 0);
      }
      serviceMap.set(a.serviceId, sEntry);

      let dEntry = dateMap.get(a.appointmentDate);
      if (!dEntry) {
        const cacheKey = `${a.appointmentDate}|${a.serviceId || ''}`;
        let dInfo = scheduleCache.get(cacheKey);
        if (!dInfo) {
          dInfo = resolveEffectiveDaySchedule(erp.appointmentSettings, a.appointmentDate, a.serviceId);
          scheduleCache.set(cacheKey, dInfo);
        }
        dEntry = {
          date: a.appointmentDate,
          dateDisplay: formatDateDdMmYyyy(a.appointmentDate),
          totalBooked: 0,
          activeCount: 0,
          dailyCapacity: dInfo.dailyCapacity,
          remainingCapacity: dInfo.dailyCapacity,
          completed: 0,
          cancelled: 0,
          noShow: 0,
          waitingOrQueue: 0,
        };
        dateMap.set(a.appointmentDate, dEntry);
      }
      dEntry.totalBooked += 1;
      if (!INACTIVE_SLOT_STATUSES.has(a.status)) dEntry.activeCount += 1;
      if (a.status === 'Completed') dEntry.completed += 1;
      if (a.status === 'Cancelled') dEntry.cancelled += 1;
      if (a.status === 'No Show') dEntry.noShow += 1;
      if (a.status === 'Confirmed' || a.status === 'Checked In' || a.status === 'Waiting' || a.status === 'Serving' || a.status === 'In Progress') {
        dEntry.waitingOrQueue += 1;
      }
      dEntry.remainingCapacity = Math.max(0, dEntry.dailyCapacity - dEntry.activeCount);
    }

    const todaySummary = generateSlotsForDate(erp, todayIst, new Date(), serviceFilter && serviceFilter !== 'ALL' ? serviceFilter : undefined, false);

    return ok(res, {
      todayIst,
      filters: { dateFrom: dateFrom || null, dateTo: dateTo || null, serviceId: serviceFilter || null, status: statusFilter || null },
      counts,
      sourceBreakdown,
      serviceBreakdown: Array.from(serviceMap.values()).sort((a, b) => b.total - a.total),
      dailyQueueSummary: Array.from(dateMap.values()).sort((a, b) => b.date.localeCompare(a.date)),
      slotCapacitySummary: {
        date: todayIst,
        dailyCapacity: todaySummary.dailyCapacity,
        bookedCount: todaySummary.bookedCount,
        remainingCapacity: todaySummary.remainingCapacity,
        totalSlotCount: todaySummary.slots.length,
        availableSlotsCount: todaySummary.slots.filter((s) => s.status === 'AVAILABLE').length,
        startTimeDisplay: todaySummary.startTimeDisplay,
        endTimeDisplay: todaySummary.endTimeDisplay,
        lunchStartTimeDisplay: todaySummary.lunchStartTimeDisplay,
        lunchEndTimeDisplay: todaySummary.lunchEndTimeDisplay,
      },
    });
  });

  // =========================================================================
  // LOGGED-IN CUSTOMER PORTAL APPOINTMENT ROUTES
  // =========================================================================

  const resolvePortalActorProfile = (actor: ServerUser) => {
    const actorMobile = normalizeAppointmentMobile(actor.mobile || '').mobile;
    const matchedCust = erp.customers.find(
      (c) =>
        !c.deletedAt &&
        ((actor.customerId && c.customerId.toUpperCase() === actor.customerId.toUpperCase()) ||
          (actorMobile && c.mobile.slice(-10) === actorMobile) ||
          (actor.email && c.email && c.email.toLowerCase() === actor.email.toLowerCase()))
    );
    return {
      actorMobile,
      matchedCust,
      resolvedMobile: actorMobile || (matchedCust ? matchedCust.mobile.slice(-10) : ''),
      resolvedName: matchedCust?.fullName || actor.fullName || actor.username,
      resolvedCustomerId: matchedCust?.customerId || actor.customerId || undefined,
      resolvedReferenceNo: matchedCust ? getCustomerReferenceNo(matchedCust) : undefined,
    };
  };

  const isPortalAppointmentOwner = (record: AppointmentRecord, actor: ServerUser): boolean => {
    const prof = resolvePortalActorProfile(actor);
    if (record.createdBy === actor.userId) return true;
    if (prof.resolvedMobile && record.mobile === prof.resolvedMobile) return true;
    if (prof.resolvedCustomerId && record.existingCustomerId?.toUpperCase() === prof.resolvedCustomerId.toUpperCase()) return true;
    if (
      actor.role !== 'CUSTOMER' &&
      (securityStore.isMasterAdminUser(actor) ||
        actor.role === 'MANAGER' ||
        securityStore.hasPermission(actor, 'appointments', 'APPROVE'))
    ) {
      return true;
    }
    return false;
  };

  const checkCustomerPortalCutoff = (record: AppointmentRecord): { allowed: boolean; message?: string } => {
    const cutoffMinutes = Math.max(0, Number(erp.appointmentSettings.cancelCutoffMinutes ?? 60));
    const todayIst = getTodayIstDate();
    if (record.appointmentDate < todayIst) {
      return { allowed: false, message: 'Cannot cancel or reschedule a past appointment.' };
    }
    if (record.appointmentDate === todayIst && cutoffMinutes > 0) {
      const nowMins = getCurrentIstMinutes();
      const slotMins = parseHhMmToMinutes(record.slotStartTime);
      if (slotMins - nowMins < cutoffMinutes) {
        return {
          allowed: false,
          message: `Changes must be requested at least ${cutoffMinutes} minutes before your scheduled slot (${formatTime12h(record.slotStartTime)} IST). Please contact MUN COMPUTER helpdesk.`,
        };
      }
    }
    return { allowed: true };
  };

  app.get('/api/appointments/my', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const prof = resolvePortalActorProfile(actor);
    const mine = erp.appointments
      .filter((a) => isPortalAppointmentOwner(a, actor) && (actor.role === 'CUSTOMER' ? true : a.createdBy === actor.userId || (prof.resolvedMobile && a.mobile === prof.resolvedMobile)))
      .sort((a, b) => {
        if (a.appointmentDate !== b.appointmentDate) return b.appointmentDate.localeCompare(a.appointmentDate);
        return b.slotStartTime.localeCompare(a.slotStartTime);
      })
      .map(sanitizeAppointmentForResponse);

    return ok(res, {
      appointments: mine,
      customerProfile: {
        fullName: prof.resolvedName,
        mobile: prof.resolvedMobile,
        existingCustomerId: prof.resolvedCustomerId || '',
        referenceNumber: prof.resolvedReferenceNo || '',
        fatherOrHusbandName: prof.matchedCust?.fatherOrHusbandName || '',
      },
      settings: erp.appointmentSettings,
      todayIst: getTodayIstDate(),
    });
  });

  app.post('/api/appointments/my/book', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const prof = resolvePortalActorProfile(actor);
    const settings = erp.appointmentSettings;

    const serviceId = sanitizeText(String(req.body?.serviceId || ''));
    const appointmentDate = String(req.body?.appointmentDate || '').trim();
    const rawSlotStart = String(req.body?.slotStartTime || '').trim();
    const slotStartTime = normalizeTimeTo24h(rawSlotStart) || rawSlotStart;
    const remarks = sanitizeText(String(req.body?.remarks || '')).slice(0, 400);
    const customerName = sanitizeText(String(req.body?.customerName || prof.resolvedName || ''));
    const fatherOrHusbandName = sanitizeText(String(req.body?.fatherOrHusbandName || prof.matchedCust?.fatherOrHusbandName || ''));
    const mobCheck = normalizeAppointmentMobile(req.body?.mobile || prof.resolvedMobile);

    if (!customerName || customerName.length < 2) {
      return fail(res, 'Customer full name is required (minimum 2 characters).', 400);
    }
    if (!mobCheck.valid) {
      return fail(res, mobCheck.message || 'Valid 10-digit mobile number is required on your profile.', 400);
    }
    if (!serviceId) {
      return fail(res, 'Please select a service.', 400);
    }
    const service = erp.services.find(
      (s) => s.serviceId === serviceId && s.status === 'Active' && s.availability === 'Available' && !s.deletedAt
    );
    if (!service) {
      return fail(res, 'Selected service is unavailable for booking.', 404);
    }
    if (!isValidIsoDate(appointmentDate)) {
      return fail(res, 'Valid appointment date (YYYY-MM-DD) is required.', 400);
    }
    if (parseHhMmToMinutes(slotStartTime) < 0) {
      return fail(res, 'Valid appointment time (12-hour AM/PM IST) is required.', 400);
    }

    const idem = readIdempotencyHeader(req);
    if (idem.present && !idem.valid) {
      return fail(res, 'Invalid Idempotency-Key header format.', 400);
    }
    const requestHash = canonicalizeBookingBodyHash(req.body as Record<string, unknown>);
    const phase1Db = getPhase1Firestore();
    if (idem.present) {
      const lookup = await phase1Store.lookupIdempotency(phase1Db, 'portal_book', idem.key, requestHash);
      if (lookup.status === 'MISMATCH') {
        return fail(res, 'Idempotency-Key already used with a different booking payload.', 409, {
          code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
        });
      }
      if (lookup.status === 'REPLAY') {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json(lookup.doc.responseBody);
      }
    }

    const atomicRes = await erp.runAppointmentAtomic(async () => {
      await refreshBlackoutsForDate(appointmentDate);
      const isCustomer = actor.role === 'CUSTOMER';
      const dayInfo = generateSlotsForDate(
        erp,
        appointmentDate,
        new Date(),
        service.serviceId,
        true,
        undefined,
        isCustomer
          ? { maxAdvanceDaysCap: PUBLIC_MAX_ADVANCE_BOOKING_DAYS }
          : { ignoreAdvanceWindow: true }
      );
      if (dayInfo.isPastDate) {
        return { errorStatus: 400, errorMessage: 'Past dates cannot be booked.' };
      }
      if (!dayInfo.bookingEnabled) {
        return { errorStatus: 400, errorMessage: `Online appointment booking is disabled for ${service.name}.` };
      }
      if (!dayInfo.isWithinWindow) {
        const effectivePublicMax = Math.min(PUBLIC_MAX_ADVANCE_BOOKING_DAYS, Math.max(1, settings.advanceBookingDays));
        return {
          errorStatus: 400,
          errorMessage: `Appointments can only be booked up to ${effectivePublicMax} days in advance.`,
        };
      }
      if (dayInfo.isClosed || !dayInfo.isWorkingDay) {
        return {
          errorStatus: 400,
          errorMessage: 'Appointments are not available on this holiday. Please select another working day.',
          extraData: {
            closedReason: dayInfo.closedReason,
            nextAvailableWorkingDate: dayInfo.nextAvailableWorkingDate || null,
            nextAvailableSlot: dayInfo.nextAvailableSlot || null,
          },
        };
      }

      const requestedSlot = dayInfo.slots.find((s) => s.slotStartTime === slotStartTime);
      if (!requestedSlot) {
        return {
          errorStatus: 400,
          errorMessage: 'Selected time slot is invalid or falls during the Lunch Break.',
        };
      }
      if (requestedSlot.status === 'PAST') {
        return { errorStatus: 400, errorMessage: 'Selected slot has already passed in IST or is within minimum advance notice.' };
      }
      const baselineSlotUnits = getActiveUnitsForSlot(appointmentDate, requestedSlot.slotStartTime);
      const baselineDayUnits = getActiveUnitsForDay(appointmentDate);
      const portalBaseSlotMinutes = Math.max(1, Number(dayInfo.slotDurationMinutes || resolveBaseSlotMinutes(settings)));
      const portalIncludesAnnapurna = isAnnapurnaServiceCandidate(service);
      let portalBundleSnap: ReturnType<typeof computeAnnapurnaBundleTotals> | null = null;
      if (portalIncludesAnnapurna) {
        const liveCfg = await loadLiveAnnapurnaBundleConfig();
        const guard = validateAnnapurnaBookingTotals({
          config: liveCfg,
          familyMemberCount: clampFamilyMemberCount(req.body?.familyMemberCount),
          selectedOptionalKeys: parseOptionalBundleKeys(req.body?.selectedOptionalBundleKeys),
          clientTotalMinutes: req.body?.totalMinutes,
          clientTotalTasks: req.body?.totalTasks,
          clientMinutesPerPerson: req.body?.appliedMinutesPerPerson,
          clientConfigVersion: req.body?.configVersion,
          clientAppliedServiceKeys: Array.isArray(req.body?.appliedServices)
            ? (req.body.appliedServices as Array<{ key?: unknown }>).map((a) => String(a?.key || ''))
            : req.body?.appliedServiceKeys,
          baseSlotMinutes: portalBaseSlotMinutes,
        });
        if (!guard.ok) {
          return {
            errorStatus: 422,
            errorMessage: `Annapurna bundled services verification failed: ${guard.errors.join(' ')}`,
          };
        }
        portalBundleSnap = guard.expected;
      }
      const deltaUnits = portalBundleSnap ? Math.max(1, portalBundleSnap.totalSlots) : 1;
      const portalTotalDurationMinutes = portalBundleSnap
        ? portalBundleSnap.totalMinutes
        : dayInfo.slotDurationMinutes;

      if (baselineDayUnits + deltaUnits > dayInfo.dailyCapacity || dayInfo.remainingCapacity <= 0) {
        return {
          errorStatus: 409,
          errorMessage: `All ${dayInfo.dailyCapacity} appointment slots for ${formatDateDdMmYyyy(appointmentDate)} are booked.`,
          extraData: {
            nextAvailableWorkingDate: dayInfo.nextAvailableWorkingDate || null,
            nextAvailableSlot: dayInfo.nextAvailableSlot || null,
          },
        };
      }
      if (baselineSlotUnits + deltaUnits > dayInfo.maxCustomersPerSlot || requestedSlot.status !== 'AVAILABLE') {
        return {
          errorStatus: 409,
          errorMessage: `Slot ${requestedSlot.label} on ${formatDateDdMmYyyy(appointmentDate)} is already full. Please select another slot.`,
        };
      }

      const duplicateBooking = findDuplicateActiveAppointment(erp, {
        mobile: mobCheck.mobile,
        serviceId: service.serviceId,
        appointmentDate,
      });
      if (duplicateBooking) {
        return {
          errorStatus: 409,
          errorMessage: `Duplicate booking prevented: You already have an active appointment (${duplicateBooking.appointmentId} · Token ${duplicateBooking.tokenNumber}) for ${service.name} on ${formatDateDdMmYyyy(appointmentDate)}.`,
        };
      }

      const portalLimitInputs = getServiceLimitInputs([service.serviceId]);
      const portalLimitIds = portalLimitInputs.map((s) => s.serviceId);
      const portalPreCheckLimits = await evaluateServiceDailyLimitsForDate(
        appointmentDate,
        portalLimitIds
      );
      if (portalPreCheckLimits.isBlocked) {
        return {
          errorStatus: 409,
          errorMessage: DAILY_LIMIT_REACHED_MESSAGE,
        };
      }
      const portalBaselineServiceCounts = buildServiceBaselineCountsMap(
        appointmentDate,
        portalLimitIds
      );

      const prefix = p3.globalConfig.prefixes.APPOINTMENT || 'MAP';
      const prevDocSeq = structuredClone(p3.docSequence.exportState());
      let formattedAppointmentId: string;
      if (p3.docSequence.universal.isNewReferenceEnabled('AT')) {
        const bodyIdem = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
        const headerIdem =
          (typeof req.headers['idempotency-key'] === 'string' && req.headers['idempotency-key'].trim()) ||
          (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key'].trim()) ||
          '';
        try {
          const allocatedAt = await p3.docSequence.universal.allocate('AT', {
            idempotencyKey: bodyIdem || headerIdem || undefined,
            actorUserId: actor.userId,
          });
          formattedAppointmentId = allocatedAt.referenceNo;
        } catch (err) {
          const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
          const msg =
            err instanceof Error
              ? err.message
              : 'Unable to allocate Appointment ID from central reference generator. Nothing was saved.';
          return { errorStatus: status, errorMessage: msg };
        }
      } else {
        formattedAppointmentId = await p3.docSequence.allocateNext('APPOINTMENT', prefix);
      }
      const financialYear = p3.docSequence.getCurrentFinancialYear();
      const tokenAlloc = erp.allocateNextDailyToken(appointmentDate);
      const trackingToken = generateToken(18);
      const trackingTokenHash = sha256(trackingToken);
      const trackingTokenExpiresAt = computeTrackingTokenExpiry(appointmentDate);
      const appUrl = resolveConfiguredAppBaseUrl();
      const qrPayloadPersisted = buildAppointmentQrUrl({
        appUrl,
        appointmentId: formattedAppointmentId,
      });
      const qrPayloadEphemeral = buildAppointmentQrUrl({
        appUrl,
        appointmentId: formattedAppointmentId,
        trackingToken,
      });
      const nowIso = new Date().toISOString();

      const record: AppointmentRecord = {
        id: erp.nextNumericId('appointment'),
        appointmentId: formattedAppointmentId,
        financialYear,
        tokenNumber: tokenAlloc.tokenNumber,
        tokenSequence: tokenAlloc.tokenSequence,
        bookingSource: 'Customer Portal Booking',
        confirmationMode: 'AUTOMATIC',
        status: 'Confirmed',
        serviceId: service.serviceId,
        serviceCode: service.serviceCode,
        serviceName: service.name,
        categoryName: service.categoryName,
        estimatedCharge: Number(
          req.app?.locals?.unifiedServicesStore?.getServiceById?.(service.serviceId)?.price ??
            service.totalCustomerCharge ??
            service.customerCharge ??
            0
        ),
        appointmentDate,
        slotStartTime: requestedSlot.slotStartTime,
        slotEndTime: requestedSlot.slotEndTime,
        slotDurationMinutes: portalTotalDurationMinutes,
        totalDurationMinutes: portalTotalDurationMinutes,
        totalCapacityUnits: deltaUnits,
        requiredDocuments: collectRequiredDocumentsSnapshot({
          serviceRefs: [
            {
              serviceId: service.serviceId,
              serviceCode: service.serviceCode,
              name: service.name,
            },
          ],
          servicesCatalog: erp.services,
          includeAnnapurnaDocs: Boolean(portalBundleSnap),
        }),
        ...(portalBundleSnap
          ? {
              configVersion: portalBundleSnap.configVersion,
              appliedServices: portalBundleSnap.appliedServices,
              appliedMinutesPerPerson: portalBundleSnap.minutesPerPerson,
              familyMemberCount: portalBundleSnap.familyMemberCount,
              totalMinutes: portalTotalDurationMinutes,
              totalSlots: deltaUnits,
              totalTasks: portalBundleSnap.totalTasks,
            }
          : {}),
        customerName,
        fatherOrHusbandName: fatherOrHusbandName || undefined,
        mobile: mobCheck.mobile,
        existingCustomerId: prof.resolvedCustomerId,
        referenceNumber: prof.resolvedReferenceNo,
        remarks: remarks || undefined,
        otpVerified: true,
        otpVerifiedAt: nowIso,
        otpChallengeId: null,
        assignedStaffId: null,
        assignedStaffName: null,
        assignedCounterCode: null,
        capacityOverride: false,
        capacityOverrideReason: null,
        trackingTokenHash,
        trackingTokenExpiresAt,
        qrPayload: qrPayloadPersisted,
        auditHistory: [
          {
            at: nowIso,
            actorUserId: actor.userId,
            actorRole: actor.role,
            action: 'BOOKED',
            newValue: `${formatDateDdMmYyyy(appointmentDate)} ${formatTime12h(requestedSlot.slotStartTime)} IST (${tokenAlloc.tokenNumber})`,
            notes: `Booked via logged-in Customer Portal (${maskMobile(mobCheck.mobile)})`,
          },
        ],
        createdBy: actor.userId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      erp.appointments.unshift(record);
      try {
        if (phase1Db) {
          const safeAppId = sanitizeKey(record.appointmentId);
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () =>
              phase1Db.runTransaction(async (tx) => {
                const dailyLimitPlan = await phase1Store.prepareServiceDailyLimitReserve({
                  tx,
                  db: phase1Db,
                  date: appointmentDate,
                  services: portalLimitInputs,
                  baselineCountsByServiceId: portalBaselineServiceCounts,
                  bypassLimit: false,
                });
                await phase1Store.reserveSlotInTransaction({
                  tx,
                  db: phase1Db,
                  date: appointmentDate,
                  slotStartTime: requestedSlot.slotStartTime,
                  deltaUnits,
                  slotMaxCapacity: dayInfo.maxCustomersPerSlot,
                  dayMaxCapacity: dayInfo.dailyCapacity,
                  baselineSlotUnits,
                  baselineDayUnits,
                });
                dailyLimitPlan.commit();
                tx.set(
                  phase1Db.collection('appointments').doc(safeAppId),
                  sanitizeAppointmentForFirestore(record) as unknown as Record<string, unknown>
                );
              }),
          });
        } else {
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () => syncAppointmentToFirebase(record),
          });
        }
        phase1Store.syncLocalCounter(
          appointmentDate,
          requestedSlot.slotStartTime,
          baselineSlotUnits + deltaUnits,
          dayInfo.maxCustomersPerSlot,
          baselineDayUnits + deltaUnits,
          dayInfo.dailyCapacity
        );
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          const idx = erp.appointments.indexOf(record);
          if (idx >= 0) erp.appointments.splice(idx, 1);
          p3.docSequence.hydrateState(prevDocSeq);
        }
        if (err instanceof SlotCapacityConflictError) {
          return { errorStatus: err.statusCode, errorMessage: err.message };
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      try {
        await dispatchAppointmentNotifications({
          record,
          eventKey: 'APPOINTMENT_CONFIRMED',
          actorUserId: actor.userId,
          messagePreview: `Appointment ${record.appointmentId} (${record.tokenNumber}) confirmed via Customer Portal for ${formatDateDdMmYyyy(record.appointmentDate)} ${requestedSlot.label}.`,
        });
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          const idx = erp.appointments.indexOf(record);
          if (idx >= 0) erp.appointments.splice(idx, 1);
          p3.docSequence.hydrateState(prevDocSeq);
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment notification to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      await phase1Store.appendAuditLog(phase1Db, {
        appointmentId: record.appointmentId,
        action: 'BOOKED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        before: null,
        after: buildAuditSnapshot(record),
        notes: `Booked via logged-in Customer Portal (${maskMobile(mobCheck.mobile)})`,
        at: nowIso,
      }).catch(() => {});

      onPersistRuntime?.();

      return { record, trackingToken, qrPayloadEphemeral };
    });

    if ('errorStatus' in atomicRes && atomicRes.errorStatus) {
      return fail(res, atomicRes.errorMessage, atomicRes.errorStatus, (atomicRes as { extraData?: unknown }).extraData ?? null);
    }

    const { record, trackingToken, qrPayloadEphemeral } = atomicRes as {
      record: AppointmentRecord;
      trackingToken: string;
      qrPayloadEphemeral: string;
    };
    const responseSlip = {
      ...buildConfirmationSlip(record, p3),
      qrPayload: qrPayloadEphemeral,
    };
    const responsePayload = {
      success: true,
      message: `Appointment ${record.appointmentId} confirmed! Token: ${record.tokenNumber}.`,
      data: {
        appointment: sanitizeAppointmentForResponse(record),
        trackingToken,
        slip: responseSlip,
      },
      meta: { timestamp: new Date().toISOString() },
    };
    if (idem.present) {
      await phase1Store.saveIdempotency(
        phase1Db,
        'portal_book',
        idem.key,
        requestHash,
        201,
        responsePayload as unknown as Record<string, unknown>,
        record.appointmentId
      ).catch(() => {});
    }
    return res.status(201).json(responsePayload);
  });

  app.patch('/api/appointments/my/:appointmentId/cancel', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const reason = sanitizeText(String(req.body?.reason || '')) || 'Cancelled by customer from portal';

    const result = await erp.runAppointmentAtomic(async () => {
      const record = erp.appointments.find((a) => a.appointmentId.toUpperCase() === appointmentId);
      if (!record) return { errorStatus: 404, errorMessage: 'Appointment not found.' };
      if (!isPortalAppointmentOwner(record, actor)) {
        return { errorStatus: 403, errorMessage: 'Forbidden: You can only cancel your own appointments.' };
      }
      if (record.status === 'Completed' || record.status === 'Cancelled' || record.status === 'No Show') {
        return { errorStatus: 400, errorMessage: `Cannot cancel a ${record.status} appointment.` };
      }
      const cutoff = checkCustomerPortalCutoff(record);
      if (!cutoff.allowed) {
        return { errorStatus: 400, errorMessage: cutoff.message! };
      }

      const prevAuditSnapshot = buildAuditSnapshot(record);
      const prevStatus = record.status;
      const prevCancelReason = record.cancelReason;
      const prevUpdatedAt = record.updatedAt;
      const prevAuditLen = record.auditHistory.length;
      const wasActive = !INACTIVE_SLOT_STATUSES.has(prevStatus);
      const cancelBaseMinutes = resolveBaseSlotMinutes(erp.appointmentSettings);
      const deltaUnits = getAppointmentCapacityUnits(record);
      const cancelSlotAllocations = getAppointmentSlotAllocations(record, cancelBaseMinutes);
      const baselineSlotUnitsMap = buildSlotBaselineMap(
        record.appointmentDate,
        cancelSlotAllocations,
        cancelBaseMinutes
      );
      const baselineSlotUnits = baselineSlotUnitsMap[record.slotStartTime] ?? 0;
      const baselineDayUnits = getActiveUnitsForDay(record.appointmentDate);
      const slotMaxCap = Math.max(1, Number(erp.appointmentSettings.maxCustomersPerSlot || 2));
      const dayMaxCap = Math.max(1, Number(erp.appointmentSettings.dailyCapacity || 30));
      const cancelServiceIds = getAppointmentServiceIds(record);
      const cancelBaselineServiceCounts = buildServiceBaselineCountsMap(
        record.appointmentDate,
        cancelServiceIds
      );

      const nowIso = new Date().toISOString();
      record.status = 'Cancelled';
      record.cancelReason = reason;
      record.updatedAt = nowIso;
      record.auditHistory.push({
        at: nowIso,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'CANCELLED',
        previousValue: prevStatus,
        newValue: 'Cancelled',
        reason,
        notes: 'Cancelled via Customer Portal',
      });

      const phase1Db = getPhase1Firestore();
      try {
        if (phase1Db && wasActive) {
          const safeAppId = sanitizeKey(record.appointmentId);
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () =>
              phase1Db.runTransaction(async (tx) => {
                const dailyLimitPlan = await phase1Store.prepareServiceDailyLimitRelease({
                  tx,
                  db: phase1Db,
                  date: record.appointmentDate,
                  serviceIds: cancelServiceIds,
                  baselineCountsByServiceId: cancelBaselineServiceCounts,
                });
                await phase1Store.releaseSlotInTransaction({
                  tx,
                  db: phase1Db,
                  date: record.appointmentDate,
                  slotStartTime: record.slotStartTime,
                  deltaUnits,
                  slotMaxCapacity: slotMaxCap,
                  dayMaxCapacity: dayMaxCap,
                  baselineSlotUnits,
                  baselineDayUnits,
                  slotAllocations: cancelSlotAllocations,
                  baselineSlotUnitsMap,
                });
                dailyLimitPlan.commit();
                tx.set(
                  phase1Db.collection('appointments').doc(safeAppId),
                  sanitizeAppointmentForFirestore(record) as unknown as Record<string, unknown>
                );
              }),
          });
        } else {
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () => syncAppointmentToFirebase(record),
          });
        }
        if (wasActive) {
          syncAllocationsLocally(
            record.appointmentDate,
            cancelSlotAllocations,
            slotMaxCap,
            dayMaxCap,
            cancelBaseMinutes
          );
        }
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          record.status = prevStatus;
          record.cancelReason = prevCancelReason;
          record.updatedAt = prevUpdatedAt;
          record.auditHistory.length = prevAuditLen;
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist appointment cancellation to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      try {
        await dispatchAppointmentNotifications({
          record,
          eventKey: 'APPOINTMENT_CANCELLED',
          actorUserId: actor.userId,
          messagePreview: `Appointment ${record.appointmentId} for ${formatDateDdMmYyyy(record.appointmentDate)} at ${formatTime12h(record.slotStartTime)} IST cancelled by customer.`,
        });
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          record.status = prevStatus;
          record.cancelReason = prevCancelReason;
          record.updatedAt = prevUpdatedAt;
          record.auditHistory.length = prevAuditLen;
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist cancellation notification to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      await phase1Store.appendAuditLog(phase1Db, {
        appointmentId: record.appointmentId,
        action: 'CANCELLED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        before: prevAuditSnapshot,
        after: buildAuditSnapshot(record),
        reason,
        notes: 'Cancelled via Customer Portal',
        at: nowIso,
      }).catch(() => {});

      onPersistRuntime?.();
      return { record };
    });

    if ('errorStatus' in result && result.errorStatus) {
      return fail(res, result.errorMessage, result.errorStatus);
    }
    const { record } = result as { record: AppointmentRecord };
    return ok(res, { appointment: sanitizeAppointmentForResponse(record) }, `Appointment ${record.appointmentId} cancelled.`);
  });

  app.patch('/api/appointments/my/:appointmentId/reschedule', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const newDate = String(req.body?.appointmentDate || '').trim();
    const rawNewSlotStart = String(req.body?.slotStartTime || '').trim();
    const newSlotStart = normalizeTimeTo24h(rawNewSlotStart) || rawNewSlotStart;
    const reason = sanitizeText(String(req.body?.reason || '')) || 'Rescheduled by customer from portal';

    if (!isValidIsoDate(newDate) || parseHhMmToMinutes(newSlotStart) < 0) {
      return fail(res, 'Valid target appointmentDate (YYYY-MM-DD) and appointment time (12-hour AM/PM IST) are required.', 400);
    }

    const result = await erp.runAppointmentAtomic(async () => {
      const record = erp.appointments.find((a) => a.appointmentId.toUpperCase() === appointmentId);
      if (!record) return { errorStatus: 404, errorMessage: 'Appointment not found.' };
      if (!isPortalAppointmentOwner(record, actor)) {
        return { errorStatus: 403, errorMessage: 'Forbidden: You can only reschedule your own appointments.' };
      }
      if (record.status === 'Completed' || record.status === 'Cancelled' || record.status === 'No Show') {
        return { errorStatus: 400, errorMessage: `Cannot reschedule a ${record.status} appointment.` };
      }
      const cutoff = checkCustomerPortalCutoff(record);
      if (!cutoff.allowed) {
        return { errorStatus: 400, errorMessage: cutoff.message! };
      }

      const isCustomer = actor.role === 'CUSTOMER';
      const dayInfo = generateSlotsForDate(
        erp,
        newDate,
        new Date(),
        record.serviceId,
        true,
        undefined,
        isCustomer
          ? { maxAdvanceDaysCap: PUBLIC_MAX_ADVANCE_BOOKING_DAYS }
          : { ignoreAdvanceWindow: true }
      );
      if (dayInfo.isPastDate) {
        return { errorStatus: 400, errorMessage: 'Cannot reschedule into a past date.' };
      }
      if (!dayInfo.isWithinWindow) {
        const effectivePublicMax = Math.min(PUBLIC_MAX_ADVANCE_BOOKING_DAYS, Math.max(1, erp.appointmentSettings.advanceBookingDays));
        return {
          errorStatus: 400,
          errorMessage: `Appointments can only be rescheduled within next ${effectivePublicMax} days.`,
        };
      }
      if (dayInfo.isClosed || !dayInfo.isWorkingDay) {
        return {
          errorStatus: 400,
          errorMessage: 'Appointments are not available on this holiday. Please select another working day.',
        };
      }
      const matchingSlot = dayInfo.slots.find((s) => s.slotStartTime === newSlotStart);
      if (!matchingSlot) {
        return { errorStatus: 400, errorMessage: 'Target slot is outside operating hours or falls during Lunch Break.' };
      }
      if (matchingSlot.status === 'PAST') {
        return { errorStatus: 400, errorMessage: 'Target time slot has already passed in IST.' };
      }
      const recordUnits = getAppointmentCapacityUnits(record);
      const wasActive = !INACTIVE_SLOT_STATUSES.has(record.status);
      const sameSlotMove = record.appointmentDate === newDate && record.slotStartTime === newSlotStart;
      const portalBaseMinutes = dayInfo.slotDurationMinutes || resolveBaseSlotMinutes(erp.appointmentSettings);
      const oldSlotAllocations = getAppointmentSlotAllocations(record, portalBaseMinutes);
      const newSlotAllocations = buildContiguousSlotAllocations({
        startTime: newSlotStart,
        totalUnits: recordUnits,
        baseSlotMinutes: portalBaseMinutes,
        slots: dayInfo.slots,
      });
      const baselineOldSlotUnitsMap = buildSlotBaselineMap(record.appointmentDate, oldSlotAllocations, portalBaseMinutes);
      const baselineNewSlotUnitsMap = buildSlotBaselineMap(newDate, newSlotAllocations, portalBaseMinutes, undefined, dayInfo.slots);
      const baselineOldSlotUnits = baselineOldSlotUnitsMap[record.slotStartTime] ?? 0;
      const baselineOldDayUnits = getActiveUnitsForDay(record.appointmentDate);
      const baselineNewSlotUnits = baselineNewSlotUnitsMap[newSlotStart] ?? 0;
      const baselineNewDayUnits = getActiveUnitsForDay(newDate);
      for (const alloc of newSlotAllocations) {
        const otherSlotUnits = getActiveUnitsForSlot(newDate, alloc.slotStartTime, record.appointmentId, portalBaseMinutes, dayInfo.slots);
        if (otherSlotUnits + alloc.units > dayInfo.maxCustomersPerSlot) {
          return {
            errorStatus: 409,
            errorMessage: formatCapacityConflictMessage({
              scopeLabel: `Target slot (${formatTime12h(alloc.slotStartTime)} IST) on ${formatDateDdMmYyyy(newDate)}`,
              used: otherSlotUnits,
              max: dayInfo.maxCustomersPerSlot,
              required: alloc.units,
            }),
          };
        }
      }
      if (!sameSlotMove && recordUnits === 1 && matchingSlot.status !== 'AVAILABLE') {
        return {
          errorStatus: 409,
          errorMessage: formatCapacityConflictMessage({
            scopeLabel: `Target slot ${matchingSlot.label} on ${formatDateDdMmYyyy(newDate)}`,
            used: matchingSlot.bookedCount,
            max: dayInfo.maxCustomersPerSlot,
            required: 1,
          }),
        };
      }

      const sameDayMove = record.appointmentDate === newDate;
      const otherDayUnits = getActiveUnitsForDay(newDate, record.appointmentId);
      if (!sameDayMove && otherDayUnits + recordUnits > dayInfo.dailyCapacity) {
        return {
          errorStatus: 409,
          errorMessage: formatCapacityConflictMessage({
            scopeLabel: `Daily capacity on ${formatDateDdMmYyyy(newDate)}`,
            used: otherDayUnits,
            max: dayInfo.dailyCapacity,
            required: recordUnits,
          }),
        };
      }

      const portalReschServiceIds = getAppointmentServiceIds(record);
      const portalReschLimitInputs = getServiceLimitInputs(portalReschServiceIds);
      if (!sameDayMove || !wasActive) {
        const preCheckLimits = await evaluateServiceDailyLimitsForDate(
          newDate,
          portalReschServiceIds,
          record.appointmentId
        );
        if (preCheckLimits.isBlocked) {
          return {
            errorStatus: 409,
            errorMessage: DAILY_LIMIT_REACHED_MESSAGE,
          };
        }
      }
      const portalReschBaselineOldCounts = buildServiceBaselineCountsMap(
        record.appointmentDate,
        portalReschServiceIds
      );
      const portalReschBaselineNewCounts = buildServiceBaselineCountsMap(
        newDate,
        portalReschServiceIds,
        record.appointmentId
      );

      const prevAuditSnapshot = buildAuditSnapshot(record);
      const prevReschDate = record.rescheduledFromDate;
      const prevReschSlot = record.rescheduledFromSlot;
      const prevEndTime = record.slotEndTime;
      const prevDuration = record.slotDurationMinutes;
      const prevStatusVal = record.status;
      const prevTokenNum = record.tokenNumber;
      const prevTokenSeq = record.tokenSequence;
      const prevUpdatedVal = record.updatedAt;
      const prevAuditLen = record.auditHistory.length;

      const prevDate = record.appointmentDate;
      const prevSlot = record.slotStartTime;
      const nowIso = new Date().toISOString();
      if (!sameDayMove) {
        const nextTok = erp.allocateNextDailyToken(newDate);
        record.tokenNumber = nextTok.tokenNumber;
        record.tokenSequence = nextTok.tokenSequence;
      }

      const lastPortalAlloc = newSlotAllocations[newSlotAllocations.length - 1];
      const lastPortalMatch = lastPortalAlloc
        ? dayInfo.slots.find((s) => s.slotStartTime === lastPortalAlloc.slotStartTime)
        : undefined;
      const totalPortalDur = Number(
        record.totalDurationMinutes ||
          record.slotDurationMinutes ||
          recordUnits * portalBaseMinutes
      );
      record.rescheduledFromDate = prevDate;
      record.rescheduledFromSlot = prevSlot;
      record.appointmentDate = newDate;
      record.slotStartTime = newSlotStart;
      record.slotEndTime =
        lastPortalMatch?.slotEndTime ||
        formatMinutesToHhMm(parseHhMmToMinutes(newSlotStart) + Math.max(totalPortalDur, recordUnits * portalBaseMinutes));
      record.slotDurationMinutes = Math.max(totalPortalDur, recordUnits * portalBaseMinutes);
      record.reservedSlots = deriveReservedSlots(newSlotAllocations);
      record.status = 'Confirmed';
      record.updatedAt = nowIso;
      record.auditHistory.push({
        at: nowIso,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'RESCHEDULED',
        previousValue: `${formatDateDdMmYyyy(prevDate)} ${formatTime12h(prevSlot)} IST`,
        newValue: `${formatDateDdMmYyyy(newDate)} ${formatTime12h(newSlotStart)} IST (${record.tokenNumber})`,
        reason,
        notes: 'Rescheduled via Customer Portal',
      });

      const phase1Db = getPhase1Firestore();
      try {
        if (phase1Db) {
          const safeAppId = sanitizeKey(record.appointmentId);
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () =>
              phase1Db.runTransaction(async (tx) => {
                const dailyLimitPlan = wasActive
                  ? await phase1Store.prepareServiceDailyLimitMove({
                      tx,
                      db: phase1Db,
                      oldDate: prevDate,
                      oldServiceIds: portalReschServiceIds,
                      newDate,
                      newServices: portalReschLimitInputs,
                      baselineOldCounts: portalReschBaselineOldCounts,
                      baselineNewCounts: portalReschBaselineNewCounts,
                      bypassLimit: false,
                    })
                  : await phase1Store.prepareServiceDailyLimitReserve({
                      tx,
                      db: phase1Db,
                      date: newDate,
                      services: portalReschLimitInputs,
                      baselineCountsByServiceId: portalReschBaselineNewCounts,
                      bypassLimit: false,
                    });
                if (wasActive) {
                  await phase1Store.moveSlotInTransaction({
                    tx,
                    db: phase1Db,
                    oldDate: prevDate,
                    oldSlotStartTime: prevSlot,
                    oldUnits: recordUnits,
                    newDate,
                    newSlotStartTime: newSlotStart,
                    newUnits: recordUnits,
                    newSlotMaxCapacity: dayInfo.maxCustomersPerSlot,
                    newDayMaxCapacity: dayInfo.dailyCapacity,
                    baselineNewSlotUnits,
                    baselineNewDayUnits,
                    baselineOldSlotUnits,
                    baselineOldDayUnits,
                    oldSlotAllocations,
                    newSlotAllocations,
                    baselineOldSlotUnitsMap,
                    baselineNewSlotUnitsMap,
                  });
                } else {
                  await phase1Store.reserveSlotInTransaction({
                    tx,
                    db: phase1Db,
                    date: newDate,
                    slotStartTime: newSlotStart,
                    deltaUnits: recordUnits,
                    slotMaxCapacity: dayInfo.maxCustomersPerSlot,
                    dayMaxCapacity: dayInfo.dailyCapacity,
                    baselineSlotUnits: baselineNewSlotUnits,
                    baselineDayUnits: baselineNewDayUnits,
                    slotAllocations: newSlotAllocations,
                    baselineSlotUnitsMap: baselineNewSlotUnitsMap,
                  });
                }
                dailyLimitPlan.commit();
                tx.set(
                  phase1Db.collection('appointments').doc(safeAppId),
                  sanitizeAppointmentForFirestore(record) as unknown as Record<string, unknown>
                );
              }),
          });
        } else {
          await runCoordinatorProtectedDirectWrite({
            collection: 'appointments',
            docId: record.appointmentId,
            label: `appointments/${record.appointmentId}`,
            rawBody: req.body,
            writeFn: () => syncAppointmentToFirebase(record),
          });
        }
        syncAllocationsLocally(
          prevDate,
          oldSlotAllocations,
          dayInfo.maxCustomersPerSlot,
          dayInfo.dailyCapacity,
          portalBaseMinutes
        );
        syncAllocationsLocally(
          newDate,
          newSlotAllocations,
          dayInfo.maxCustomersPerSlot,
          dayInfo.dailyCapacity,
          portalBaseMinutes,
          dayInfo.slots
        );
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          record.rescheduledFromDate = prevReschDate;
          record.rescheduledFromSlot = prevReschSlot;
          record.appointmentDate = prevDate;
          record.slotStartTime = prevSlot;
          record.slotEndTime = prevEndTime;
          record.slotDurationMinutes = prevDuration;
          record.status = prevStatusVal;
          record.tokenNumber = prevTokenNum;
          record.tokenSequence = prevTokenSeq;
          record.updatedAt = prevUpdatedVal;
          record.auditHistory.length = prevAuditLen;
        }
        if (err instanceof SlotCapacityConflictError) {
          return { errorStatus: err.statusCode, errorMessage: err.message };
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist reschedule to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      try {
        await dispatchAppointmentNotifications({
          record,
          eventKey: 'APPOINTMENT_RESCHEDULED',
          actorUserId: actor.userId,
          messagePreview: `Appointment ${record.appointmentId} rescheduled via Customer Portal to ${formatDateDdMmYyyy(record.appointmentDate)} ${matchingSlot.label}.`,
        });
      } catch (err) {
        const opCtx = operationContextStorage.getStore();
        if (!hasContextDurableOrUncertainWrites(opCtx) && !isFirestoreTimeoutError(err)) {
          record.rescheduledFromDate = prevReschDate;
          record.rescheduledFromSlot = prevReschSlot;
          record.appointmentDate = prevDate;
          record.slotStartTime = prevSlot;
          record.slotEndTime = prevEndTime;
          record.slotDurationMinutes = prevDuration;
          record.status = prevStatusVal;
          record.tokenNumber = prevTokenNum;
          record.tokenSequence = prevTokenSeq;
          record.updatedAt = prevUpdatedVal;
          record.auditHistory.length = prevAuditLen;
        }
        const status = err instanceof FirestorePersistenceError ? err.statusCode : 503;
        const msg = err instanceof FirestorePersistenceError ? err.message : 'Unable to persist reschedule notification to Cloud Firestore.';
        return { errorStatus: status, errorMessage: msg };
      }

      await phase1Store.appendAuditLog(phase1Db, {
        appointmentId: record.appointmentId,
        action: 'RESCHEDULED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        before: prevAuditSnapshot,
        after: buildAuditSnapshot(record),
        reason,
        notes: 'Rescheduled via Customer Portal',
        at: nowIso,
      }).catch(() => {});

      onPersistRuntime?.();
      return { record };
    });

    if ('errorStatus' in result && result.errorStatus) {
      return fail(res, result.errorMessage, result.errorStatus);
    }
    const { record } = result as { record: AppointmentRecord };
    return ok(
      res,
      {
        appointment: sanitizeAppointmentForResponse(record),
        slip: buildConfirmationSlip(record, p3),
      },
      `Appointment ${record.appointmentId} rescheduled to ${formatDateDdMmYyyy(record.appointmentDate)}.`
    );
  });

  app.get('/api/appointments/my/:appointmentId/slip.pdf', requireAuth, async (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const appointmentId = sanitizeText(String(req.params.appointmentId || '')).toUpperCase();
    const record = erp.appointments.find((a) => a.appointmentId.toUpperCase() === appointmentId);
    if (!record) return fail(res, 'Appointment not found.', 404);
    if (!isPortalAppointmentOwner(record, actor)) {
      return fail(res, 'Forbidden: You can only download slips for your own appointments.', 403);
    }
    try {
      const ledger = computeAppointmentLedgerSummary(record);
      const pdfBuf = await generateAppointmentSlipPdfBuffer(record, p3, {
        paymentStatusLabel: ledger.paymentStatus,
        paidAmount: ledger.totalPaid,
        balanceDue: ledger.totalDue,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="MUN_Appointment_${record.appointmentId}.pdf"`);
      return res.status(200).send(pdfBuf);
    } catch (err) {
      return fail(res, err instanceof Error ? err.message : 'Unable to generate PDF slip.', 500);
    }
  });
}
