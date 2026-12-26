import {
  AppointmentConfirmationSlip as BaseAppointmentConfirmationSlip,
  AppointmentHolidayRecord,
  AppointmentRecord as BaseAppointmentRecord,
  AppointmentSettings as BaseAppointmentSettings,
  AppointmentSlotInfo as BaseAppointmentSlotInfo,
  AppointmentStatus,
  ServiceAppointmentSetting,
} from '../modules/types';
import type {
  AppointmentServiceItem,
  AppointmentServiceItemStatus,
  BulkRescheduleMessageItem,
  BulkReschedulePreviewResponse,
  BulkRescheduleResultResponse,
  BulkRescheduleServiceBreakdownItem,
  ServiceDailyLimitStatus,
  SlotCapMode,
} from '../../shared/appointmentHelpers';
import type { NormalizedRequiredDocument } from '../../shared/requiredDocuments';

export type {
  BulkRescheduleMessageItem,
  BulkReschedulePreviewResponse,
  BulkRescheduleResultResponse,
  BulkRescheduleServiceBreakdownItem,
};
import { apiRequest } from './apiClient';
import { resolveApiUrl } from './authTokenStorage';
import { buildApiHeaders, extractApiErrorDetails } from './httpHeaders';

export type { AppointmentServiceItem, AppointmentServiceItemStatus };

export interface AppointmentSettings extends BaseAppointmentSettings {
  maxServicesPerAppointment?: number;
  publicSlotsRequireOtp?: boolean;
}

export interface AppointmentRecord extends BaseAppointmentRecord {
  serviceItems?: AppointmentServiceItem[];
  totalServices?: number;
  serviceFee?: number;
  bundleFee?: number;
  totalFee?: number;
  totalDurationMinutes?: number;
  totalCapacityUnits?: number;
  trackingTokenExpiresAt?: string;
  configVersion?: number;
  appliedServices?: Array<{
    key: string;
    label: string;
    minutes: number;
    fee?: number;
    locked: boolean;
    order: number;
  }>;
  appliedMinutesPerPerson?: number;
  familyMemberCount?: number;
  totalMinutes?: number;
  totalSlots?: number;
  totalTasks?: number;
  parentCaseId?: string;
  subCaseIds?: string[];
  familyMode?: 'SELF_ONLY' | 'FAMILY';
  familyMembers?: Array<{
    memberIndex: number;
    subCaseId: string;
    name: string;
    relation: string;
    mobile?: string;
    serviceIds: string[];
    services: Array<{
      serviceId: string;
      serviceCode?: string;
      name: string;
      isBundled: boolean;
      configVersion: number;
      minutes: number;
      tasksCount: number;
      appliedBundledKeys?: string[];
      appliedBundledLabels?: string[];
    }>;
    tasksCount: number;
    durationMinutes: number;
    slotStartTime?: string;
    slotEndTime?: string;
    slotLabel?: string;
  }>;
  requiredSlots?: number;
  totalSubServiceTasks?: number;
  serviceConfigVersions?: Record<string, number>;
}

export interface AppointmentSecurityFlag {
  flagId: string;
  type:
    | 'OTP_RATE_LIMIT'
    | 'OTP_MAX_ATTEMPTS'
    | 'OTP_SESSION_MISMATCH'
    | 'TRACKING_TOKEN_INVALID'
    | 'TRACKING_TOKEN_EXPIRED';
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  mobileMasked?: string;
  ipHash?: string;
  bookingSessionId?: string;
  appointmentId?: string;
  reason: string;
  count: number;
  createdAt: string;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
}

export interface AppointmentAuditLogEntry {
  logId: string;
  appointmentId: string;
  action: string;
  actorUserId: string;
  actorRole: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason?: string;
  notes?: string;
  at: string;
}

export interface AppointmentSlotInfo extends BaseAppointmentSlotInfo {
  bookingEndTime?: string;
  bookingEndTimeDisplay?: string;
  requiredDurationMinutes?: number;
  requiredUnits?: number;
  contiguousFit?: boolean;
  baseSlotStatus?: 'AVAILABLE' | 'BOOKED' | 'PAST' | 'CLOSED';
  availabilityReason?: 'AVAILABLE' | 'SLOT_FULL' | 'DAY_FULL' | 'PAST' | 'CLOSED' | 'BLOCKED';
  isBlocked?: boolean;
  blockedReason?: string;
  unavailableReason?: string;
  slotAllocations?: Array<{ slotStartTime: string; units: number }>;
}

export interface AppointmentConfirmationSlip extends BaseAppointmentConfirmationSlip {
  serviceItems?: AppointmentServiceItem[];
  totalServices?: number;
  serviceFee?: number;
  bundleFee?: number;
  totalFee?: number;
  totalDurationMinutes?: number;
  totalCapacityUnits?: number;
  configVersion?: number;
  appliedServices?: Array<{
    key: string;
    label: string;
    minutes: number;
    fee?: number;
    locked: boolean;
    order: number;
  }>;
  requiredDocuments?: Array<string | NormalizedRequiredDocument>;
  appliedMinutesPerPerson?: number;
  familyMemberCount?: number;
  totalMinutes?: number;
  totalSlots?: number;
  totalTasks?: number;
  parentCaseId?: string;
  subCaseIds?: string[];
  familyMode?: 'SELF_ONLY' | 'FAMILY';
  familyMembers?: Array<{
    memberIndex: number;
    subCaseId: string;
    name: string;
    relation: string;
    mobile?: string;
    serviceIds: string[];
    services: Array<{
      serviceId: string;
      serviceCode?: string;
      name: string;
      isBundled: boolean;
      configVersion: number;
      minutes: number;
      tasksCount: number;
      appliedBundledKeys?: string[];
      appliedBundledLabels?: string[];
    }>;
    tasksCount: number;
    durationMinutes: number;
    slotStartTime?: string;
    slotEndTime?: string;
    slotLabel?: string;
  }>;
  requiredSlots?: number;
  totalSubServiceTasks?: number;
  serviceConfigVersions?: Record<string, number>;
  paymentStatus?: string;
  customerNameMasked?: string;
  mobileMasked?: string;
}

export interface AppointmentSlipLedgerSummary {
  paymentStatus: 'Paid' | 'Partially Paid' | 'Pay at Counter' | 'Pending';
  estimatedFee: number;
  totalBilled: number;
  totalPaid: number;
  totalDue: number;
  linkedApplications: Array<{
    applicationNo: string;
    status: string;
    serviceName: string;
    billAmount: number;
    createdAt: string;
  }>;
  linkedPayments: Array<{
    transactionId: string;
    receiptNo: string;
    applicationNo: string;
    amount: number;
    paymentMethod: string;
    verificationStatus: string;
    recordedAt: string;
  }>;
}

export interface AppointmentSlipLookupMatch {
  mode: 'public' | 'staff';
  masked: boolean;
  matchedBy: 'trackingToken' | 'appointmentIdAndMobile' | 'appointmentId' | 'mobile';
  trackingTokenProvided?: boolean;
  appointment: AppointmentRecord & {
    paymentStatus?: string;
    customerNameMasked?: string;
    mobileMasked?: string;
  };
  slip: AppointmentConfirmationSlip;
  payment?: {
    status: string;
    estimatedFee: number;
  };
  customer?: {
    customerId: string;
    referenceNo: string;
    fullName: string;
    mobile: string;
    whatsapp: string;
    village: string;
    status: string;
    verificationStatus: string;
  } | null;
  ledger?: AppointmentSlipLedgerSummary;
}

export interface AppointmentSlipLookupResponse extends AppointmentSlipLookupMatch {
  query?: string;
  count: number;
  results: AppointmentSlipLookupMatch[];
}

export interface PublicAppointmentServiceItem {
  serviceId: string;
  serviceCode: string;
  name: string;
  categoryName: string;
  subcategoryName: string | null;
  description: string;
  price?: number;
  serviceCharge?: number;
  govtFee?: number;
  totalCustomerCharge?: number;
  customerCharge: number;
  estimatedTimeHours: number;
  durationMinutes?: number;
  capacityUnits?: number;
  appointmentBookingEnabled?: boolean;
  appointmentSettings?: ServiceAppointmentSetting | null;
  isDailyLimitEnabled?: boolean;
  dailyBookingLimit?: number | null;
  requiredDocuments?: NormalizedRequiredDocument[];
}

export interface PublicAppointmentConfig {
  appUrl?: string;
  publicBookingEnabled: boolean;
  confirmationMode: 'AUTOMATIC' | 'MANUAL';
  otpRequired: boolean;
  publicSlotsRequireOtp?: boolean;
  dailyCapacity: number;
  slotDurationMinutes: number;
  timezone: 'Asia/Kolkata';
  workingDays: number[];
  startTime: string;
  endTime: string;
  startTimeDisplay?: string;
  endTimeDisplay?: string;
  lunchBreakEnabled?: boolean;
  lunchStartTime?: string;
  lunchEndTime?: string;
  lunchStartTimeDisplay?: string;
  lunchEndTimeDisplay?: string;
  advanceBookingDays: number;
  minAdvanceBookingMinutes?: number;
  cancelCutoffMinutes?: number;
  maxCustomersPerSlot?: number;
  slotCapMode?: SlotCapMode;
  maxServicesPerAppointment?: number;
  perServiceSettings?: Record<string, ServiceAppointmentSetting>;
  holidays?: AppointmentHolidayRecord[];
  appointmentPrefix: string;
  todayIst: string;
  company: {
    companyName: string;
    addressLine: string;
    postOffice: string;
    policeStation: string;
    district: string;
    stateName: string;
    countryName: string;
    pinCode: string;
    mobile: string;
    whatsapp: string;
    email: string;
    website: string;
    logoUrl: string;
  };
  otpContract?: {
    version: string;
    requiresServiceBeforeOtp: boolean;
    sequence: string[];
  };
  services: PublicAppointmentServiceItem[];
}

export interface AppointmentSlotsResponse {
  date: string;
  isWorkingDay: boolean;
  isClosed?: boolean;
  isHoliday?: boolean;
  isSpecialWorkingDay?: boolean;
  closedReason?: string | null;
  holidayInfo?: AppointmentHolidayRecord | null;
  bookingEnabled?: boolean;
  isPastDate: boolean;
  isWithinWindow: boolean;
  dailyCapacity: number;
  bookedCount: number;
  remainingCapacity: number;
  publicBookingEnabled?: boolean;
  timezone?: string;
  startTime?: string;
  endTime?: string;
  baseEndTime?: string;
  startTimeDisplay?: string;
  endTimeDisplay?: string;
  lunchBreakEnabled?: boolean;
  lunchStartTime?: string;
  lunchEndTime?: string;
  lunchStartTimeDisplay?: string;
  lunchEndTimeDisplay?: string;
  slotDurationMinutes?: number;
  requiredDurationMinutes?: number;
  requiredUnits?: number;
  maxCustomersPerSlot?: number;
  baseMaxCustomersPerSlot?: number;
  slotCapMode?: SlotCapMode;
  baseSlotCount?: number;
  totalSlotCount?: number;
  availableSlotsCount?: number;
  pastSlotsCount?: number;
  extendedSlotsAdded?: number;
  slotUnitCapacity?: number;
  shortfallUnits?: number;
  allowPastSlotOverride?: boolean;
  isPublicPortal?: boolean;
  minAdvanceBookingMinutes?: number;
  nextAvailableWorkingDate?: string | null;
  nextAvailableSlot?: string | null;
  serviceDailyLimits?: ServiceDailyLimitStatus[];
  serviceDailyLimitBlocked?: boolean;
  blockedServiceLimit?: ServiceDailyLimitStatus | null;
  slots: AppointmentSlotInfo[];
}

export interface AdminAppointmentsListResponse {
  appointments: AppointmentRecord[];
  todayIst: string;
  summaryDate: string;
  summary: {
    totalActiveForDate: number;
    occupiedUnitsForDate?: number;
    remainingUnitsForDate?: number;
    dailyCapacity: number;
    remainingForDate: number;
    totalSlotCount?: number;
    baseSlotCount?: number;
    availableSlotsCount?: number;
    pastSlotsCount?: number;
    slotUnitCapacity?: number;
    shortfallUnits?: number;
    slotCapMode?: SlotCapMode;
    maxCustomersPerSlot?: number;
    confirmedCount: number;
    checkedInCount: number;
    waitingCount?: number;
    servingCount: number;
    inProgressCount?: number;
    completedCount: number;
    completedTodayCount?: number;
    cancelledCount: number;
    noShowCount: number;
    publicCount: number;
    portalCount?: number;
    adminCount: number;
  };
  settings: AppointmentSettings;
  staffDirectory: Array<{ userId: string; fullName: string; role: string }>;
  counters: Array<{ id: number; counterCode: string; name: string; assignedUserId: string }>;
}

export interface AppointmentReportsResponse {
  todayIst: string;
  filters: {
    dateFrom: string | null;
    dateTo: string | null;
    serviceId: string | null;
    status: string | null;
  };
  counts: {
    total: number;
    today: number;
    upcoming: number;
    confirmed: number;
    checkedIn: number;
    waiting: number;
    serving: number;
    inProgress: number;
    completed: number;
    cancelled: number;
    noShow: number;
  };
  sourceBreakdown: {
    publicOnline: number;
    customerPortal: number;
    adminDesk: number;
  };
  serviceBreakdown: Array<{
    serviceId: string;
    serviceName: string;
    total: number;
    completed: number;
    cancelled: number;
    noShow: number;
    upcoming: number;
    estimatedRevenue: number;
  }>;
  dailyQueueSummary: Array<{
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
  }>;
  slotCapacitySummary: {
    date: string;
    dailyCapacity: number;
    bookedCount: number;
    remainingCapacity: number;
    totalSlotCount: number;
    availableSlotsCount: number;
    startTimeDisplay: string;
    endTimeDisplay: string;
    lunchStartTimeDisplay: string;
    lunchEndTimeDisplay: string;
  };
}

async function parsePublicJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveApiUrl(url), {
    cache: 'no-store',
    credentials: 'include',
    ...init,
    headers: buildApiHeaders({
      contentType: 'application/json',
      includeAuth: false,
      includeCsrf: false,
      extra: init?.headers,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.success === false) {
    const details = extractApiErrorDetails(
      res.status,
      json,
      `Request failed (${res.status})`
    );
    const structErr =
      json && typeof json === 'object' && json.error && typeof json.error === 'object'
        ? (json.error as { code?: string; field?: string | null; step?: number; message?: string })
        : null;
    const err = new Error(structErr?.message || details.message) as Error & {
      status?: number;
      code?: string;
      field?: string | null;
      step?: number;
      data?: unknown;
    };
    err.status = details.status;
    err.code = structErr?.code || details.code;
    err.field = structErr?.field ?? null;
    err.step = structErr?.step;
    err.data = details.data;
    throw err;
  }
  return json.data as T;
}

export const appointmentApi = {
  // Public routes
  getPublicConfig: () => parsePublicJson<PublicAppointmentConfig>('/api/public/appointments/config'),

  sendPublicOtp: (payload: {
    mobile: string;
    bookingSessionId: string;
  }) =>
    parsePublicJson<{
      challengeId: string;
      maskedMobile: string;
      expiresInSeconds: number;
      resendAfterSeconds: number;
      provider: string;
    }>('/api/public/appointments/otp/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  verifyPublicOtp: (payload: {
    challengeId: string;
    mobile: string;
    otp: string;
    bookingSessionId: string;
  }) =>
    parsePublicJson<{
      verified: boolean;
      bookingToken: string;
      slotSessionToken?: string;
      verifiedAt?: string;
      expiresAtMs?: number;
      slotSessionExpiresAtMs?: number;
      slotSessionExpiresInSeconds?: number;
      expiresInSeconds: number;
      mobile: string;
    }>('/api/public/appointments/otp/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getPublicSlots: (
    date: string,
    serviceIdOrIds?: string | string[],
    opts?: {
      mobile?: string;
      slotSessionToken?: string;
      bookingToken?: string;
      bookingSessionId?: string;
      familyMemberCount?: number;
      selectedOptionalBundleKeys?: string[];
    }
  ) => {
    const q = new URLSearchParams({ date });
    if (Array.isArray(serviceIdOrIds)) {
      const cleanIds = serviceIdOrIds.map((s) => s.trim()).filter(Boolean);
      if (cleanIds.length > 0) q.set('serviceIds', cleanIds.join(','));
    } else if (serviceIdOrIds && serviceIdOrIds.trim()) {
      q.set('serviceId', serviceIdOrIds.trim());
    }
    if (opts?.familyMemberCount && opts.familyMemberCount > 0) {
      q.set('familyMemberCount', String(Math.trunc(opts.familyMemberCount)));
    }
    if (Array.isArray(opts?.selectedOptionalBundleKeys)) {
      q.set('selectedOptionalBundleKeys', opts.selectedOptionalBundleKeys.join(','));
    }
    if (opts?.mobile && opts.mobile.trim()) {
      const digits = opts.mobile.replace(/\D/g, '');
      q.set('mobile', digits.length > 10 ? digits.slice(-10) : digits);
    }
    const headers: Record<string, string> = {};
    if (opts?.slotSessionToken && opts.slotSessionToken.trim()) {
      headers['X-Slot-Session-Token'] = opts.slotSessionToken.trim();
    }
    if (opts?.bookingToken && opts.bookingToken.trim()) {
      headers['X-Booking-Token'] = opts.bookingToken.trim();
    }
    if (opts?.bookingSessionId && opts.bookingSessionId.trim()) {
      headers['X-Booking-Session-Id'] = opts.bookingSessionId.trim();
    }
    return parsePublicJson<AppointmentSlotsResponse>(
      `/api/public/appointments/slots?${q.toString()}`,
      { headers }
    );
  },

  bookPublicAppointment: (
    payload: {
      serviceId?: string;
      serviceIds?: string[];
      customerName: string;
      fatherOrHusbandName?: string;
      mobile: string;
      existingCustomerId?: string;
      referenceNumber?: string;
      remarks?: string;
      appointmentDate: string;
      slotStartTime?: string;
      bookingSessionId?: string;
      bookingToken?: string;
      familyMemberCount?: number;
      selectedOptionalBundleKeys?: string[];
      configVersion?: number;
      appliedMinutesPerPerson?: number;
      totalMinutes?: number;
      totalTasks?: number;
      appliedServiceKeys?: string[];
      serviceFee?: number;
      bundleFee?: number;
      totalFee?: number;
    },
    opts?: { idempotencyKey?: string }
  ) =>
    parsePublicJson<{
      appointment: AppointmentRecord;
      trackingToken: string;
      slip: AppointmentConfirmationSlip;
    }>('/api/public/appointments/book', {
      method: 'POST',
      headers: opts?.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    }),

  trackPublicAppointment: (params: {
    appointmentId?: string;
    mobile?: string;
    trackingToken?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.appointmentId) q.set('appointmentId', params.appointmentId);
    if (params.mobile) q.set('mobile', params.mobile);
    if (params.trackingToken) q.set('trackingToken', params.trackingToken);
    return parsePublicJson<{
      appointment: AppointmentRecord;
      slip: AppointmentConfirmationSlip;
    }>(`/api/public/appointments/track?${q.toString()}`);
  },

  lookupPublicSlip: (params: {
    appointmentId?: string;
    mobile?: string;
    trackingToken?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.appointmentId) q.set('appointmentId', params.appointmentId);
    if (params.mobile) q.set('mobile', params.mobile);
    if (params.trackingToken) q.set('trackingToken', params.trackingToken);
    return parsePublicJson<AppointmentSlipLookupResponse>(
      `/api/public/appointments/slip-lookup?${q.toString()}`
    );
  },

  downloadPublicSlipLookupPdf: async (params: {
    appointmentId?: string;
    mobile?: string;
    trackingToken?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.appointmentId) q.set('appointmentId', params.appointmentId);
    if (params.mobile) q.set('mobile', params.mobile);
    if (params.trackingToken) q.set('trackingToken', params.trackingToken);
    const res = await fetch(
      resolveApiUrl(`/api/public/appointments/slip-lookup.pdf?${q.toString()}`),
      {
        credentials: 'include',
        headers: buildApiHeaders({
          contentType: null,
          accept: 'application/pdf, application/json',
          includeAuth: false,
          includeCsrf: false,
        }),
      }
    );
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      const details = extractApiErrorDetails(
        res.status,
        json,
        'Unable to download PDF slip.'
      );
      const err = new Error(details.message) as Error & { status?: number; code?: string };
      err.status = details.status;
      err.code = details.code;
      throw err;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MUN_Appointment_${params.appointmentId || 'Slip'}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  downloadPublicSlipPdf: async (params: {
    appointmentId: string;
    mobile?: string;
    trackingToken?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.mobile) q.set('mobile', params.mobile);
    if (params.trackingToken) q.set('trackingToken', params.trackingToken);
    const res = await fetch(
      resolveApiUrl(
        `/api/public/appointments/${encodeURIComponent(params.appointmentId)}/slip.pdf?${q.toString()}`
      ),
      {
        credentials: 'include',
        headers: buildApiHeaders({
          contentType: null,
          accept: 'application/pdf, application/json',
          includeAuth: false,
          includeCsrf: false,
        }),
      }
    );
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      const details = extractApiErrorDetails(
        res.status,
        json,
        'Unable to download PDF slip.'
      );
      const err = new Error(details.message) as Error & { status?: number; code?: string };
      err.status = details.status;
      err.code = details.code;
      throw err;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MUN_Appointment_${params.appointmentId}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  // Logged-in Customer Portal Routes
  getMyAppointments: () =>
    apiRequest<{
      appointments: AppointmentRecord[];
      customerProfile: {
        fullName: string;
        mobile: string;
        existingCustomerId: string;
        referenceNumber: string;
        fatherOrHusbandName: string;
      };
      settings: AppointmentSettings;
      services?: PublicAppointmentServiceItem[];
      todayIst: string;
    }>('/api/appointments/my'),

  bookMyAppointment: (
    payload: {
      serviceId?: string;
      serviceIds?: string[];
      appointmentDate: string;
      slotStartTime: string;
      customerName?: string;
      fatherOrHusbandName?: string;
      mobile?: string;
      remarks?: string;
      familyMemberCount?: number;
      selectedOptionalBundleKeys?: string[];
      configVersion?: number;
      appliedMinutesPerPerson?: number;
      totalMinutes?: number;
      totalTasks?: number;
      appliedServiceKeys?: string[];
    },
    opts?: { idempotencyKey?: string }
  ) =>
    apiRequest<{
      appointment: AppointmentRecord;
      trackingToken: string;
      slip: AppointmentConfirmationSlip;
    }>('/api/appointments/my/book', {
      method: 'POST',
      headers: opts?.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    }),

  cancelMyAppointment: (appointmentId: string, reason?: string) =>
    apiRequest<{ appointment: AppointmentRecord }>(
      `/api/appointments/my/${encodeURIComponent(appointmentId)}/cancel`,
      {
        method: 'PATCH',
        body: JSON.stringify({ reason }),
      }
    ),

  rescheduleMyAppointment: (
    appointmentId: string,
    payload: { appointmentDate: string; slotStartTime: string; reason?: string }
  ) =>
    apiRequest<{
      appointment: AppointmentRecord;
      slip: AppointmentConfirmationSlip;
    }>(`/api/appointments/my/${encodeURIComponent(appointmentId)}/reschedule`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  lookupStaffSlip: (params: {
    q?: string;
    appointmentId?: string;
    trackingToken?: string;
    mobile?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.q) q.set('q', params.q);
    if (params.appointmentId) q.set('appointmentId', params.appointmentId);
    if (params.trackingToken) q.set('trackingToken', params.trackingToken);
    if (params.mobile) q.set('mobile', params.mobile);
    return apiRequest<AppointmentSlipLookupResponse>(
      `/api/appointments/slip-lookup?${q.toString()}`
    );
  },

  // Admin / Staff Protected Routes
  listAppointments: (params?: {
    date?: string;
    status?: string;
    bookingSource?: string;
    serviceId?: string;
    q?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.date) q.set('date', params.date);
    if (params?.status) q.set('status', params.status);
    if (params?.bookingSource) q.set('bookingSource', params.bookingSource);
    if (params?.serviceId) q.set('serviceId', params.serviceId);
    if (params?.q) q.set('q', params.q);
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return apiRequest<AdminAppointmentsListResponse>(`/api/appointments${suffix}`);
  },

  getAdminSlots: (
    date: string,
    serviceIdOrIds?: string | string[],
    excludeAppointmentId?: string,
    opts?: { familyMemberCount?: number; selectedOptionalBundleKeys?: string[] }
  ) => {
    const q = new URLSearchParams({ date });
    if (Array.isArray(serviceIdOrIds)) {
      const cleanIds = serviceIdOrIds.map((s) => s.trim()).filter(Boolean);
      if (cleanIds.length > 0) q.set('serviceIds', cleanIds.join(','));
    } else if (serviceIdOrIds && serviceIdOrIds.trim()) {
      q.set('serviceId', serviceIdOrIds.trim());
    }
    if (excludeAppointmentId && excludeAppointmentId.trim()) {
      q.set('excludeAppointmentId', excludeAppointmentId.trim());
    }
    if (opts?.familyMemberCount && opts.familyMemberCount > 0) {
      q.set('familyMemberCount', String(Math.trunc(opts.familyMemberCount)));
    }
    if (Array.isArray(opts?.selectedOptionalBundleKeys)) {
      q.set('selectedOptionalBundleKeys', opts.selectedOptionalBundleKeys.join(','));
    }
    return apiRequest<AppointmentSlotsResponse & { settings: AppointmentSettings }>(
      `/api/appointments/slots?${q.toString()}`
    );
  },

  createAdminAppointment: (
    payload: {
      serviceId?: string;
      serviceIds?: string[];
      customerName: string;
      fatherOrHusbandName?: string;
      mobile: string;
      existingCustomerId?: string;
      referenceNumber?: string;
      remarks?: string;
      appointmentDate: string;
      slotStartTime: string;
      assignedStaffId?: string;
      assignedCounterCode?: string;
      capacityOverride?: boolean;
      pastSlotOverride?: boolean;
      overrideReason?: string;
      familyMemberCount?: number;
      selectedOptionalBundleKeys?: string[];
      configVersion?: number;
      appliedMinutesPerPerson?: number;
      totalMinutes?: number;
      totalTasks?: number;
      appliedServiceKeys?: string[];
    },
    opts?: { idempotencyKey?: string }
  ) =>
    apiRequest<{
      appointment: AppointmentRecord;
      trackingToken: string;
      slip: AppointmentConfirmationSlip;
    }>('/api/appointments', {
      method: 'POST',
      headers: opts?.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    }),

  updateAppointment: (
    appointmentId: string,
    payload: {
      serviceId?: string;
      serviceIds?: string[];
      customerName?: string;
      fatherOrHusbandName?: string;
      mobile?: string;
      existingCustomerId?: string;
      referenceNumber?: string;
      remarks?: string;
      appointmentDate?: string;
      slotStartTime?: string;
      assignedStaffId?: string | null;
      assignedCounterCode?: string | null;
      reason?: string;
      capacityOverride?: boolean;
      pastSlotOverride?: boolean;
      overrideReason?: string;
      familyMemberCount?: number;
      selectedOptionalBundleKeys?: string[];
      configVersion?: number;
      appliedMinutesPerPerson?: number;
      totalMinutes?: number;
      totalTasks?: number;
    }
  ) =>
    apiRequest<{
      appointment: AppointmentRecord;
      slip: AppointmentConfirmationSlip;
    }>(`/api/appointments/${encodeURIComponent(appointmentId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  rescheduleAppointment: (
    appointmentId: string,
    payload: {
      appointmentDate: string;
      slotStartTime: string;
      reason: string;
      capacityOverride?: boolean;
      pastSlotOverride?: boolean;
    }
  ) =>
    apiRequest<{
      appointment: AppointmentRecord;
      slip: AppointmentConfirmationSlip;
    }>(`/api/appointments/${encodeURIComponent(appointmentId)}/reschedule`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  previewBulkReschedule: (payload: { sourceDate: string; targetDate: string }) =>
    apiRequest<BulkReschedulePreviewResponse>('/api/appointments/bulk-reschedule/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  executeBulkReschedule: (payload: {
    sourceDate: string;
    targetDate: string;
    reason?: string;
    forceOverride?: boolean;
  }) =>
    apiRequest<BulkRescheduleResultResponse>('/api/appointments/bulk-reschedule', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateStatus: (
    appointmentId: string,
    payload: {
      status: AppointmentStatus;
      reason?: string;
      notes?: string;
      expectedRev?: number;
      _rev?: number;
    }
  ) =>
    apiRequest<{ appointment: AppointmentRecord }>(
      `/api/appointments/${encodeURIComponent(appointmentId)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  assignAppointment: (
    appointmentId: string,
    payload: { assignedStaffId?: string; assignedCounterCode?: string; notes?: string }
  ) =>
    apiRequest<{ appointment: AppointmentRecord }>(
      `/api/appointments/${encodeURIComponent(appointmentId)}/assign`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  getCustomerHistory: (lookupKey: string) =>
    apiRequest<{
      mobile: string;
      lookupKey?: string;
      customer: {
        customerId: string;
        referenceNo?: string;
        fullName: string;
        fatherOrHusbandName?: string;
        village?: string;
        mobile: string;
        verificationStatus?: string;
      } | null;
      appointments: AppointmentRecord[];
    }>(`/api/appointments/customers/${encodeURIComponent(lookupKey)}/history`),

  getSettings: () =>
    apiRequest<{
      settings: AppointmentSettings;
      appointmentPrefix: string;
      publicBookingPath: string;
    }>('/api/appointments/settings'),

  listSecurityFlags: () =>
    apiRequest<{ flags: AppointmentSecurityFlag[] }>('/api/appointments/security-flags'),

  resolveSecurityFlag: (flagId: string) =>
    apiRequest<{ flag: AppointmentSecurityFlag }>(
      `/api/appointments/security-flags/${encodeURIComponent(flagId)}/resolve`,
      { method: 'PATCH' }
    ),

  getAppointmentAuditLogs: (appointmentId: string) =>
    apiRequest<{
      appointmentId: string;
      auditLogs: AppointmentAuditLogEntry[];
      legacyAuditCount: number;
    }>(`/api/appointments/${encodeURIComponent(appointmentId)}/audit-logs`),

  saveSettings: (payload: Partial<AppointmentSettings> & { reason?: string }) =>
    apiRequest<{ settings: AppointmentSettings }>('/api/appointments/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  saveServiceAppointmentSettings: (
    serviceId: string,
    payload: Partial<ServiceAppointmentSetting> & { clearOverride?: boolean }
  ) =>
    apiRequest<{
      serviceSetting: ServiceAppointmentSetting | null;
      perServiceSettings: Record<string, ServiceAppointmentSetting>;
    }>(`/api/appointments/services/${encodeURIComponent(serviceId)}/settings`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  listHolidays: (params?: { year?: string; type?: string }) => {
    const q = new URLSearchParams();
    if (params?.year) q.set('year', params.year);
    if (params?.type) q.set('type', params.type);
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return apiRequest<{ holidays: AppointmentHolidayRecord[] }>(
      `/api/appointments/holidays${suffix}`
    );
  },

  createHoliday: (payload: {
    date: string;
    name: string;
    type: 'OFFICIAL_WB' | 'OFFICE_HOLIDAY' | 'SPECIAL_WORKING_DAY';
    customStartTime?: string;
    customEndTime?: string;
    customLunchStartTime?: string;
    customLunchEndTime?: string;
    notes?: string;
  }) =>
    apiRequest<{
      holiday: AppointmentHolidayRecord;
      holidays: AppointmentHolidayRecord[];
      affectedAppointmentsCount: number;
      affectedAppointments: Array<{
        appointmentId: string;
        tokenNumber: string;
        customerName: string;
        mobile: string;
        slotStartTime: string;
        serviceName: string;
      }>;
    }>('/api/appointments/holidays', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateHoliday: (
    holidayId: string,
    payload: Partial<AppointmentHolidayRecord>
  ) =>
    apiRequest<{
      holiday: AppointmentHolidayRecord;
      holidays: AppointmentHolidayRecord[];
    }>(`/api/appointments/holidays/${encodeURIComponent(holidayId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteHoliday: (holidayId: string) =>
    apiRequest<{
      removed: AppointmentHolidayRecord;
      holidays: AppointmentHolidayRecord[];
    }>(`/api/appointments/holidays/${encodeURIComponent(holidayId)}`, {
      method: 'DELETE',
    }),

  getReports: (params?: {
    dateFrom?: string;
    dateTo?: string;
    serviceId?: string;
    status?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.dateFrom) q.set('dateFrom', params.dateFrom);
    if (params?.dateTo) q.set('dateTo', params.dateTo);
    if (params?.serviceId) q.set('serviceId', params.serviceId);
    if (params?.status) q.set('status', params.status);
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return apiRequest<AppointmentReportsResponse>(`/api/appointments/reports${suffix}`);
  },

  downloadAdminSlipPdf: async (appointmentId: string) => {
    const res = await fetch(
      resolveApiUrl(`/api/appointments/${encodeURIComponent(appointmentId)}/slip.pdf`),
      {
        credentials: 'include',
        headers: buildApiHeaders({
          contentType: null,
          accept: 'application/pdf, application/json',
          includeAuth: true,
          includeCsrf: false,
        }),
      }
    );
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      const details = extractApiErrorDetails(
        res.status,
        json,
        'Unable to download confirmation slip PDF.'
      );
      const err = new Error(details.message) as Error & { status?: number; code?: string };
      err.status = details.status;
      err.code = details.code;
      throw err;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MUN_Appointment_${appointmentId}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  downloadMySlipPdf: async (appointmentId: string) => {
    const res = await fetch(
      resolveApiUrl(`/api/appointments/my/${encodeURIComponent(appointmentId)}/slip.pdf`),
      {
        credentials: 'include',
        headers: buildApiHeaders({
          contentType: null,
          accept: 'application/pdf, application/json',
          includeAuth: true,
          includeCsrf: false,
        }),
      }
    );
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      const details = extractApiErrorDetails(
        res.status,
        json,
        'Unable to download confirmation slip PDF.'
      );
      const err = new Error(details.message) as Error & { status?: number; code?: string };
      err.status = details.status;
      err.code = details.code;
      throw err;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MUN_Appointment_${appointmentId}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};

