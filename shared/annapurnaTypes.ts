export type LegacyAnnapurnaCaseStatus =
  | 'Draft'
  | 'Submitted'
  | 'Document Verification'
  | 'Verified'
  | 'Approved'
  | 'Disbursed'
  | 'Completed'
  | 'On Hold'
  | 'Rejected';

export type CaseManagementAnnapurnaStatus =
  | 'New Application'
  | 'Under Process'
  | 'Under Further Verification'
  | 'Document Verification Pending'
  | 'Sent to Higher Authority'
  | 'Approved'
  | 'Rejected'
  | 'Payment Pending'
  | 'Payment Released'
  | 'Disposed / Closed';

export type AnnapurnaCaseStatus = LegacyAnnapurnaCaseStatus | CaseManagementAnnapurnaStatus;

export const CASE_MANAGEMENT_DEFAULT_STATUSES: CaseManagementAnnapurnaStatus[] = [
  'New Application',
  'Under Process',
  'Under Further Verification',
  'Document Verification Pending',
  'Sent to Higher Authority',
  'Approved',
  'Rejected',
  'Payment Pending',
  'Payment Released',
  'Disposed / Closed',
];

export const ALL_ANNAPURNA_CASE_STATUSES: AnnapurnaCaseStatus[] = [
  ...CASE_MANAGEMENT_DEFAULT_STATUSES,
  'Draft',
  'Submitted',
  'Document Verification',
  'Verified',
  'Disbursed',
  'Completed',
  'On Hold',
];

export const ALLOWED_ANNAPURNA_TRANSITIONS: Record<string, AnnapurnaCaseStatus[]> = {
  // Legacy transitions preserved for existing test suites
  Draft: ['Submitted', 'Document Verification', 'On Hold', 'Rejected'],
  Submitted: ['Document Verification', 'Verified', 'On Hold', 'Rejected'],
  'Document Verification': ['Verified', 'Approved', 'On Hold', 'Rejected'],
  Verified: ['Approved', 'On Hold', 'Rejected'],
  Approved: [
    'Payment Pending',
    'Payment Released',
    'Disposed / Closed',
    'Disbursed',
    'Completed',
    'On Hold',
    'Rejected',
  ],
  Disbursed: ['Disbursed', 'Completed', 'Disposed / Closed', 'On Hold'],
  'On Hold': ['Submitted', 'Document Verification', 'Verified', 'Approved', 'Rejected'],
  Completed: [],
  Rejected: [],
  // Case Management workflow transitions
  'New Application': [
    'Under Process',
    'Under Further Verification',
    'Document Verification Pending',
    'Sent to Higher Authority',
    'Approved',
    'Rejected',
    'Disposed / Closed',
  ],
  'Under Process': [
    'Under Further Verification',
    'Document Verification Pending',
    'Sent to Higher Authority',
    'Approved',
    'Rejected',
    'Payment Pending',
    'Disposed / Closed',
  ],
  'Under Further Verification': [
    'Under Process',
    'Document Verification Pending',
    'Sent to Higher Authority',
    'Approved',
    'Rejected',
    'Disposed / Closed',
  ],
  'Document Verification Pending': [
    'Under Process',
    'Under Further Verification',
    'Sent to Higher Authority',
    'Approved',
    'Rejected',
    'Disposed / Closed',
  ],
  'Sent to Higher Authority': [
    'Under Further Verification',
    'Document Verification Pending',
    'Approved',
    'Rejected',
    'Payment Pending',
    'Disposed / Closed',
  ],
  'Payment Pending': ['Payment Released', 'Disposed / Closed'],
  'Payment Released': ['Disposed / Closed'],
  'Disposed / Closed': [],
};

export const ADMIN_MANAGER_ONLY_ANNAPURNA_STATUSES = new Set<AnnapurnaCaseStatus>([
  'Approved',
  'Payment Released',
  'Disbursed',
  'Completed',
  'Disposed / Closed',
  'Rejected',
]);

export type RationCardCategory =
  | 'PHH'
  | 'AAY'
  | 'SPHH'
  | 'RKSY-I'
  | 'RKSY-II'
  | 'Annapurna'
  | 'BPL';

export type CaseManagementRationCategory =
  | 'PHH'
  | 'AAY'
  | 'SPHH'
  | 'RKSY-I'
  | 'RKSY-II';

export const CASE_MANAGEMENT_RATION_CATEGORIES: CaseManagementRationCategory[] = [
  'PHH',
  'AAY',
  'SPHH',
  'RKSY-I',
  'RKSY-II',
];

export const CASE_MANAGEMENT_RATION_CATEGORY_LABELS: Record<CaseManagementRationCategory, string> = {
  PHH: 'PHH (Priority Household)',
  AAY: 'AAY (Antyodaya Anna Yojana)',
  SPHH: 'SPHH (Special Priority Household)',
  'RKSY-I': 'RKSY-I (Rajya Khadya Suraksha Yojana I)',
  'RKSY-II': 'RKSY-II (Rajya Khadya Suraksha Yojana II)',
};

export const RATION_CARD_CATEGORIES: RationCardCategory[] = [
  'PHH',
  'AAY',
  'SPHH',
  'RKSY-I',
  'RKSY-II',
  'Annapurna',
  'BPL',
];

export type RationCardFieldMode = 'MANDATORY' | 'OPTIONAL' | 'HIDDEN';

export type AnnapurnaRoleKey = 'ADMIN' | 'MANAGER' | 'STAFF' | 'AUDITOR' | 'EMPLOYEE' | 'CUSTOMER';

export interface AnnapurnaDocumentCheckItem {
  key: string;
  label: string;
  required: boolean;
  verified: boolean;
  referenceNo?: string;
  verifiedBy?: string;
  verifiedAt?: string;
  note?: string;
}

export interface AnnapurnaTrancheRecord {
  trancheId: string;
  trancheNo: number;
  amount: number;
  entitlementKg?: number;
  installmentMonth: string;
  paymentMode: 'DBT' | 'Bank Transfer' | 'Cash' | 'Food Grain Voucher';
  referenceNo: string;
  disbursedBy: string;
  disbursedAt: string;
  remarks?: string;
}

export interface AnnapurnaCaseAuditEntry {
  auditId?: string;
  timestamp: string;
  actorUserId: string;
  actorRole: string;
  action: string;
  caseId?: string;
  fromStatus?: string;
  toStatus?: string;
  reason?: string;
  beforeValues?: Record<string, unknown> | null;
  afterValues?: Record<string, unknown> | null;
  note?: string;
  customerId?: string;
  date?: string;
  slot?: string;
  window?: number;
}

export interface AnnapurnaStatusHistoryEntry {
  id: string;
  oldStatus: string;
  newStatus: string;
  changedBy: string;
  changedByRole: string;
  timestamp: string;
  reason?: string;
  confirmed?: boolean;
}

export interface AnnapurnaRemarksHistoryEntry {
  id: string;
  previousRemarks: string;
  newRemarks: string;
  changedBy: string;
  changedByRole: string;
  timestamp: string;
}

export interface AnnapurnaCustomerSnapshot {
  temporaryApplicationId?: string;
  customerId: string;
  customerDocId: string;
  fullName: string;
  fatherOrHusbandName: string;
  mobile: string;
  whatsapp?: string;
  whatsappSameAsMobile?: boolean;
  aadhaarMasked?: string;
  panMasked?: string;
  village: string;
  areaType?: 'Rural' | 'Urban';
  blockMunicipalityId?: string;
  blockMunicipality: string;
  wardId?: string;
  wardNo?: string;
  district: string;
  pinCode: string;
  country?: string;
  smsConsent?: boolean;
  whatsappConsent?: boolean;
  customerUpdatedAt?: string;
  capturedAt: string;
  snapshotAt?: string;
}

export type AnnapurnaReferenceStatus =
  | 'Open'
  | 'In Progress'
  | 'Pending Response'
  | 'Re-appeal'
  | 'Closed';

export interface AnnapurnaReferenceHistoryEntry {
  timestamp: string;
  actorUserId: string;
  actorRole: string;
  oldStatus?: string;
  newStatus?: string;
  oldRemarks?: string;
  newRemarks?: string;
  note?: string;
}

export interface AnnapurnaCaseReference {
  referenceId: string;
  caseId: string;
  departmentCode: string;
  departmentName: string;
  otherOptionName?: string;
  contactMethod: string;
  referenceNumber: string;
  filingDate: string; // YYYY-MM-DD (IST)
  status: AnnapurnaReferenceStatus;
  remarks: string;
  followUpIntervalDays: number | null;
  nextFollowUpDate: string | null; // YYYY-MM-DD (IST working day)
  isReappeal?: boolean;
  parentReferenceId?: string | null;
  statusHistory: AnnapurnaReferenceHistoryEntry[];
  remarksHistory: AnnapurnaReferenceHistoryEntry[];
  isArchived?: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type AnnapurnaFollowUpStatus = 'Open' | 'Completed' | 'Auto-Closed' | 'Rescheduled';

export interface AnnapurnaFollowUpTask {
  followUpId: string;
  caseId: string;
  customerId?: string;
  beneficiaryName: string;
  mobile: string;
  referenceId?: string | null;
  departmentCode?: string;
  departmentName?: string;
  referenceNumber?: string;
  startingDate: string; // YYYY-MM-DD
  intervalDays: number;
  scheduledDate: string; // YYYY-MM-DD (shifted to working day)
  originalComputedDate: string; // YYYY-MM-DD before holiday shift
  shiftReason?: string | null;
  status: AnnapurnaFollowUpStatus;
  notes: string;
  linkedAppointmentId?: string | null;
  completedBy?: string | null;
  completedAt?: string | null;
  completionNotes?: string | null;
  rescheduleHistory?: Array<{
    fromDate: string;
    toDate: string;
    reason: string;
    changedBy: string;
    changedAt: string;
  }>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnnapurnaDepartmentConfig {
  code: string;
  name: string;
  contactMethods: string[];
  defaultFollowUpIntervalDays: number | null;
  defaultRecipientEmail?: string;
  isOtherType?: boolean;
  otherSubOptions?: string[];
  active: boolean;
  archivedAt?: string | null;
  displayOrder: number;
  updatedBy?: string;
  updatedAt?: string;
}

export interface AnnapurnaStatusConfig {
  code: string;
  label: string;
  displayOrder: number;
  isDefault?: boolean;
  isTerminal?: boolean;
  isRejected?: boolean;
  allowsReappeal?: boolean;
  requiresConfirmation?: boolean;
  requiresApprovalPermission?: boolean;
  active: boolean;
  archivedAt?: string | null;
  updatedBy?: string;
  updatedAt?: string;
}

export interface AnnapurnaHalfDayRule {
  enabled: boolean;
  startTime: string; // 24h HH:mm e.g. '09:00'
  endTime: string; // 24h HH:mm e.g. '13:00'
  tiffinEnabled: boolean; // Friday default false
}

export type AnnapurnaHolidayCategory =
  | 'GOVERNMENT_HOLIDAY'
  | 'LOCAL_HOLIDAY'
  | 'SPECIAL_SHOP_CLOSURE'
  | 'SPECIAL_WORKING_DAY';

export interface AnnapurnaHolidayEntry {
  holidayId: string;
  date: string; // YYYY-MM-DD
  name: string;
  category: AnnapurnaHolidayCategory;
  closureType: 'FULL_DAY' | 'HALF_DAY';
  startTime?: string; // for SPECIAL_WORKING_DAY or HALF_DAY closure open window
  endTime?: string;
  tiffinEnabled?: boolean;
  active: boolean;
  archivedAt?: string | null;
  notes?: string;
  history: Array<{
    action: 'CREATED' | 'UPDATED' | 'ARCHIVED' | 'RESTORED';
    actorUserId: string;
    timestamp: string;
    note?: string;
  }>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnnapurnaCalendarSettings {
  weeklyOffDays: number[]; // 0=Sun..6=Sat (default [0] Sunday off)
  halfDayRules: Record<number, AnnapurnaHalfDayRule>; // default { 5: { enabled: true, startTime: '09:00', endTime: '13:00', tiffinEnabled: false } }
  holidays: AnnapurnaHolidayEntry[];
  updatedAt: string;
  updatedBy: string;
}

export interface AnnapurnaPermissionMatrix {
  manageSettings: AnnapurnaRoleKey[];
  createCase: AnnapurnaRoleKey[];
  editCase: AnnapurnaRoleKey[];
  archiveCase: AnnapurnaRoleKey[];
  createReference: AnnapurnaRoleKey[];
  createFollowUp: AnnapurnaRoleKey[];
  approveStatus: AnnapurnaRoleKey[];
  duplicateOverride: AnnapurnaRoleKey[];
  viewFullRationCard: AnnapurnaRoleKey[];
  viewFamilyDetails: AnnapurnaRoleKey[];
  bookAppointment: AnnapurnaRoleKey[];
  advanceBooking?: AnnapurnaRoleKey[];
  viewAuditLogs: AnnapurnaRoleKey[];
}

export type AnnapurnaFollowUpSlotStatus =
  | 'CONFIRMED'
  | 'PENDING_SLOT_ALLOCATION'
  | 'CANCELLED'
  | 'COMPLETED'
  | 'NONE';

export interface AnnapurnaPortalReference {
  scope: string;
  refNo: string;
  recipientEmail?: string;
  mailSubject?: string;
  mailStatus?: 'SENT' | 'LOGGED' | 'DRAFT';
  mailSentAt?: string;
  mailLoggedBy?: string;
  mailDeliveryMethod?: 'MAILTO' | 'EMAIL_SERVICE' | 'MANUAL_LOG';
}

export interface AnnapurnaModuleSettings {
  rationCardMode: RationCardFieldMode;
  defaultServiceCharge: number | null;
  defaultGovtFee: number | null;
  departments: AnnapurnaDepartmentConfig[];
  wbsedclDepartmentMigrated?: boolean;
  wbsedclRemovedFromDefaults?: boolean;
  wcdSocialWelfareMerged?: boolean;
  statuses: AnnapurnaStatusConfig[];
  calendar: AnnapurnaCalendarSettings;
  permissionMatrix: AnnapurnaPermissionMatrix;
  updatedAt: string;
  updatedBy: string;
}

export interface AnnapurnaCaseRecord {
  id: number;
  caseId: string; // ANN-YYYY-YY-NNNNNN (temporaryApplicationId)
  temporaryApplicationId?: string;
  financialYear?: string;
  beneficiaryName: string;
  guardianName: string;
  mobile: string;
  whatsapp?: string;
  whatsappSameAsMobile?: boolean;
  altMobile?: string;
  customerId?: string;
  customerDocId?: string;
  customerUid?: string;
  customerSnapshot?: AnnapurnaCustomerSnapshot;
  headOfFamilyName?: string;
  rationCardNumber: string;
  rationCardMasked?: string;
  rationCardRedacted?: boolean;
  rationCardCategory: RationCardCategory;
  aadhaarMasked?: string;
  aadhaarLast4?: string;
  panMasked?: string;
  familyMembersCount: number;
  headOfFamilyAge?: number;
  village: string;
  areaType?: 'Rural' | 'Urban';
  blockMunicipalityId?: string;
  blockMunicipality: string;
  wardId?: string;
  wardNo?: string;
  district: string;
  pinCode: string;
  country?: string;
  bankAccountMasked?: string;
  ifscCode?: string;
  schemeSubType?: 'Annapurna Anna Yojana' | 'Antyodaya Senior Support' | 'State Food Subsidy Assistance';
  entitlementKgPerMonth: number;
  monthlySubsidyAmount: number;
  serviceCharge: number | null;
  govtFee: number | null;
  totalFee: number;
  paidAmount: number;
  portalClaimRefNo?: string;
  portalClaimDepartmentCode?: string;
  portalReferences?: AnnapurnaPortalReference[];
  followUpIntervalDays?: number | null;
  nextFollowUpDate?: string | null;
  followUpDate?: string | null;
  scheduledDate?: string | null;
  followUpSlot?: 'Morning' | 'Afternoon' | 'Evening' | null;
  followUpSlotId?: string | null;
  followUpSlotLabel?: string | null;
  followUpSlotTimeRange?: string | null;
  followUpSlotOverrideUsed?: boolean;
  followUpSlotOverrideReason?: string | null;
  followUpAppointmentId?: string | null;
  followUpSlotStatus?: AnnapurnaFollowUpSlotStatus | null;
  followUpOriginalComputedDate?: string | null;
  followUpShiftReason?: string | null;
  slotAutoSyncedAt?: string | null;
  advanceBookingOverrideUsed?: boolean;
  advanceBookingReason?: string | null;
  smsConsentGranted?: boolean;
  whatsappConsentGranted?: boolean;
  status: AnnapurnaCaseStatus;
  references?: AnnapurnaCaseReference[];
  statusHistory?: AnnapurnaStatusHistoryEntry[];
  remarksHistory?: AnnapurnaRemarksHistoryEntry[];
  linkedAppointmentIds?: string[];
  duplicateOverrideUsed?: boolean;
  duplicateOverrideReason?: string | null;
  duplicateMatchedCaseIds?: string[];
  trancheHistory: AnnapurnaTrancheRecord[];
  documentsChecklist: AnnapurnaDocumentCheckItem[];
  assignedStaffId?: string;
  createdBy: string;
  createdByUid: string;
  remarks?: string;
  rejectionReason?: string;
  holdReason?: string;
  isArchived?: boolean;
  archivedAt?: string | null;
  archivedBy?: string | null;
  archiveReason?: string | null;
  createdAt: string;
  updatedAt: string;
  auditTrail: AnnapurnaCaseAuditEntry[];
  // Dynamic UI fields computed at read time
  profileSyncAvailable?: boolean;
  profileDiffFields?: string[];
}

export const DEFAULT_ANNAPURNA_CHECKLIST: AnnapurnaDocumentCheckItem[] = [
  { key: 'ration_card', label: 'Valid Digital Ration Card', required: true, verified: false },
  { key: 'aadhaar_ekyc', label: 'Aadhaar e-KYC Verification (Last 4 Only)', required: true, verified: false },
  { key: 'age_proof', label: 'Eligibility & Identity Document Check', required: true, verified: false },
  { key: 'income_cert', label: 'Head of Family / Address Verification', required: false, verified: false },
  { key: 'bank_passbook', label: 'Supporting Portal Receipt / Acknowledgement', required: false, verified: false },
];

export function maskRationCardNumber(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.length <= 4) return clean;
  return `${'X'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

export const MERGED_WCD_SWM_DEPT_CODE = 'WCD_SOCIAL_WELFARE_MAIL';
export const MERGED_WCD_SWM_DEPT_NAME = 'Women & Child Department / Social Welfare Mail';

export function isWcdSocialWelfareDepartment(value?: string | null): boolean {
  const clean = String(value || '').trim();
  if (!clean) return false;
  const upper = clean.toUpperCase();
  const normalizedCode = upper.replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (
    normalizedCode === 'WCD' ||
    normalizedCode === 'SOCIAL_WELFARE_MAIL' ||
    normalizedCode === MERGED_WCD_SWM_DEPT_CODE
  ) {
    return true;
  }
  const lower = clean.toLowerCase().replace(/\s+/g, ' ');
  return (
    lower === 'women & child development' ||
    lower === 'women and child development' ||
    lower === 'social welfare mail' ||
    lower === 'women & child department / social welfare mail' ||
    lower === 'women and child department / social welfare mail'
  );
}

export function isWbsedclDepartment(value?: string | null): boolean {
  const clean = String(value || '').trim();
  if (!clean) return false;
  const upper = clean.toUpperCase();
  const normalizedCode = upper.replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (normalizedCode === 'WBSEDCL') return true;
  const lower = clean.toLowerCase().replace(/\s+/g, ' ');
  return lower.includes('wbsedcl') || lower.includes('electricity office');
}

export function filterSelectableAnnapurnaPortalDepartments(
  departments: AnnapurnaDepartmentConfig[]
): AnnapurnaDepartmentConfig[] {
  const list = Array.isArray(departments) ? departments : [];
  return list.filter(
    (d) =>
      d &&
      d.active !== false &&
      !d.archivedAt &&
      !isWbsedclDepartment(d.code) &&
      !isWbsedclDepartment(d.name)
  );
}

export function normalizePortalDepartmentScope(scope?: string | null): string {
  const upper = String(scope || '').trim().toUpperCase();
  if (!upper) return '';
  if (isWcdSocialWelfareDepartment(upper)) {
    return MERGED_WCD_SWM_DEPT_CODE;
  }
  return upper;
}

export function formatPortalScopeLabel(
  scope?: string | null,
  departments?: AnnapurnaDepartmentConfig[]
): string {
  const raw = String(scope || '').trim();
  if (!raw) return 'CITIZEN_PORTAL';
  const upper = raw.toUpperCase();
  if (upper === 'CITIZEN_PORTAL') return 'Citizen Portal';
  if (isWcdSocialWelfareDepartment(raw)) {
    const configured = (departments || []).find(
      (d) => normalizePortalDepartmentScope(d.code) === MERGED_WCD_SWM_DEPT_CODE
    );
    return configured?.name || MERGED_WCD_SWM_DEPT_NAME;
  }
  const matched = (departments || []).find(
    (d) => String(d.code || '').trim().toUpperCase() === upper
  );
  return matched?.name || raw;
}

export function mergeWcdAndSocialWelfareDepartments(
  departments: AnnapurnaDepartmentConfig[],
  nowIso: string = new Date().toISOString()
): { departments: AnnapurnaDepartmentConfig[]; changed: boolean } {
  const list = Array.isArray(departments) ? departments : [];
  const matching = list.filter(
    (d) => isWcdSocialWelfareDepartment(d.code) || isWcdSocialWelfareDepartment(d.name)
  );
  if (matching.length === 0) {
    return { departments: [...list], changed: false };
  }

  const alreadySingleCanonical =
    matching.length === 1 &&
    String(matching[0].code || '').trim().toUpperCase() === MERGED_WCD_SWM_DEPT_CODE &&
    String(matching[0].name || '').trim() === MERGED_WCD_SWM_DEPT_NAME;

  if (alreadySingleCanonical) {
    return { departments: [...list], changed: false };
  }

  const contactMethods: string[] = [];
  const seenMethods = new Set<string>();
  for (const d of matching) {
    for (const m of d.contactMethods || []) {
      const cleanM = String(m || '').trim();
      if (cleanM && !seenMethods.has(cleanM.toLowerCase())) {
        seenMethods.add(cleanM.toLowerCase());
        contactMethods.push(cleanM);
      }
    }
  }
  for (const defM of [
    'Official Email',
    'Department Portal',
    'District Office Mail',
    'Block Office Submission',
  ]) {
    if (!seenMethods.has(defM.toLowerCase())) {
      seenMethods.add(defM.toLowerCase());
      contactMethods.push(defM);
    }
  }

  const existingCanonical = matching.find(
    (d) => String(d.code || '').trim().toUpperCase() === MERGED_WCD_SWM_DEPT_CODE
  );
  const firstInterval =
    matching.find(
      (d) =>
        d.defaultFollowUpIntervalDays !== null &&
        d.defaultFollowUpIntervalDays !== undefined
    )?.defaultFollowUpIntervalDays ?? 10;
  const firstEmail =
    matching.map((d) => String(d.defaultRecipientEmail || '').trim()).find(Boolean) || '';
  const anyActive = matching.some((d) => d.active !== false && !d.archivedAt);
  const minDisplayOrder = matching.reduce(
    (min, d) => Math.min(min, Number(d.displayOrder) || 999),
    999
  );

  const mergedEntry: AnnapurnaDepartmentConfig = {
    ...(existingCanonical || matching[0]),
    code: MERGED_WCD_SWM_DEPT_CODE,
    name: MERGED_WCD_SWM_DEPT_NAME,
    contactMethods,
    defaultFollowUpIntervalDays: firstInterval,
    ...(firstEmail ? { defaultRecipientEmail: firstEmail } : {}),
    active: anyActive,
    archivedAt: anyActive ? null : matching[0]?.archivedAt || nowIso,
    displayOrder: minDisplayOrder === 999 ? 5 : minDisplayOrder,
    updatedAt: nowIso,
  };

  let inserted = false;
  const nextList: AnnapurnaDepartmentConfig[] = [];
  for (const d of list) {
    if (isWcdSocialWelfareDepartment(d.code) || isWcdSocialWelfareDepartment(d.name)) {
      if (!inserted) {
        nextList.push(mergedEntry);
        inserted = true;
      }
    } else {
      nextList.push(d);
    }
  }

  return { departments: nextList, changed: true };
}

export function createDefaultAnnapurnaDepartments(): AnnapurnaDepartmentConfig[] {
  const now = '2026-04-01T00:00:00.000Z';
  return [
    {
      code: 'CMO',
      name: 'CMO',
      contactMethods: ['CMO Portal', 'Official Email', 'Physical Grievance'],
      defaultFollowUpIntervalDays: 7,
      active: true,
      displayOrder: 1,
      updatedAt: now,
    },
    {
      code: 'MLA',
      name: 'MLA',
      contactMethods: ['MLA Office Letter', 'In Person', 'Email'],
      defaultFollowUpIntervalDays: 7,
      active: true,
      displayOrder: 2,
      updatedAt: now,
    },
    {
      code: 'CPGRAMS',
      name: 'CPGRAMS',
      contactMethods: ['CPGRAMS Online Portal'],
      defaultFollowUpIntervalDays: 15,
      active: true,
      displayOrder: 3,
      updatedAt: now,
    },
    {
      code: 'RTI_FILE',
      name: 'RTI File',
      contactMethods: ['RTI Online Portal', 'Registered Post / Speed Post'],
      defaultFollowUpIntervalDays: 30,
      active: true,
      displayOrder: 4,
      updatedAt: now,
    },
    {
      code: MERGED_WCD_SWM_DEPT_CODE,
      name: MERGED_WCD_SWM_DEPT_NAME,
      contactMethods: [
        'Official Email',
        'Department Portal',
        'District Office Mail',
        'Block Office Submission',
      ],
      defaultFollowUpIntervalDays: 10,
      defaultRecipientEmail: '',
      active: true,
      displayOrder: 5,
      updatedAt: now,
    },
    {
      code: 'OTHER',
      name: 'Other',
      contactMethods: ['Admin Listed Channel', 'Official Portal', 'Written Application'],
      defaultFollowUpIntervalDays: 7,
      isOtherType: true,
      otherSubOptions: ['BDO Office Desk', 'SDO Office Desk', 'DM Grievance Cell', 'Food & Supplies Inspector'],
      active: true,
      displayOrder: 6,
      updatedAt: now,
    },
  ];
}

export function createDefaultAnnapurnaStatuses(): AnnapurnaStatusConfig[] {
  const now = '2026-04-01T00:00:00.000Z';
  return CASE_MANAGEMENT_DEFAULT_STATUSES.map((label, index) => ({
    code: label.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, ''),
    label,
    displayOrder: index + 1,
    isDefault: label === 'New Application',
    isTerminal: label === 'Disposed / Closed',
    isRejected: label === 'Rejected',
    allowsReappeal: label === 'Rejected',
    requiresConfirmation: label === 'Approved' || label === 'Payment Released',
    requiresApprovalPermission:
      label === 'Approved' || label === 'Payment Released' || label === 'Disposed / Closed' || label === 'Rejected',
    active: true,
    updatedAt: now,
  }));
}

export function createDefaultAnnapurnaSettings(): AnnapurnaModuleSettings {
  const now = '2026-04-01T00:00:00.000Z';
  return {
    rationCardMode: 'OPTIONAL',
    defaultServiceCharge: null,
    defaultGovtFee: null,
    departments: createDefaultAnnapurnaDepartments(),
    statuses: createDefaultAnnapurnaStatuses(),
    calendar: {
      weeklyOffDays: [0], // Sunday full-day off
      halfDayRules: {
        5: {
          enabled: true,
          startTime: '09:00',
          endTime: '13:00',
          tiffinEnabled: false,
        },
      },
      holidays: [],
      updatedAt: now,
      updatedBy: 'SYSTEM',
    },
    permissionMatrix: {
      manageSettings: ['ADMIN'],
      createCase: ['ADMIN', 'MANAGER', 'STAFF'],
      editCase: ['ADMIN', 'MANAGER', 'STAFF'],
      archiveCase: ['ADMIN', 'MANAGER'],
      createReference: ['ADMIN', 'MANAGER', 'STAFF'],
      createFollowUp: ['ADMIN', 'MANAGER', 'STAFF'],
      approveStatus: ['ADMIN', 'MANAGER'],
      duplicateOverride: ['ADMIN', 'MANAGER'],
      viewFullRationCard: ['ADMIN', 'MANAGER'],
      viewFamilyDetails: ['ADMIN', 'MANAGER', 'STAFF'],
      bookAppointment: ['ADMIN', 'MANAGER', 'STAFF'],
      viewAuditLogs: ['ADMIN', 'MANAGER', 'AUDITOR'],
    },
    updatedAt: now,
    updatedBy: 'SYSTEM',
  };
}

// ============================================================================
// DYNAMIC BUNDLED SERVICES CONFIG (SINGLE SOURCE OF TRUTH)
// Firestore path: serviceConfigs/annapurna_yojana_case_registration
// ============================================================================

export const SERVICE_CONFIGS_COLLECTION = 'serviceConfigs';
export const ANNAPURNA_SERVICE_CONFIG_ID = 'annapurna_yojana_case_registration';
export const ANNAPURNA_SERVICE_CONFIG_NAME = 'Annapurna Yojana Case Registration';
export const MAX_BUNDLED_SERVICES = 30;
export const MAX_FAMILY_MEMBER_COUNT = 25;
export const DEFAULT_BUNDLED_SLOT_UNIT_MINUTES = 15;

export const ANNAPURNA_REQUIRED_DOCUMENTS = [
  'Self & Family Head Aadhaar Card',
  'Ration Card',
  'Voter Card',
  'Latest Voter Slip',
  'Registered Mobile Number',
  'Valid Gmail ID',
] as const;

export interface BundledServiceItem {
  key: string;
  label: string;
  minutes: number;
  fee?: number;
  locked: boolean;
  active: boolean;
  order: number;
}

export interface AnnapurnaServiceConfigDoc {
  id: string;
  name: string;
  departmentEmail: string;
  linkedCaseTrackingRefs?: string[];
  version: number;
  updatedAt: string;
  updatedBy?: string;
  bundledServices: BundledServiceItem[];
}

export interface AppliedBundledServiceSnapshot {
  key: string;
  label: string;
  minutes: number;
  fee?: number;
  locked: boolean;
  order: number;
}

export interface AnnapurnaBundleAuditEntry {
  auditId: string;
  timestamp: string;
  who: string;
  actorRole: string;
  action: 'BUNDLE_CONFIG_UPDATED';
  version: number;
  before: AnnapurnaServiceConfigDoc;
  after: AnnapurnaServiceConfigDoc;
  note?: string;
}

export interface AnnapurnaBundleComputation {
  configId: string;
  configVersion: number;
  familyMemberCount: number;
  activeServices: BundledServiceItem[];
  lockedServices: BundledServiceItem[];
  optionalServices: BundledServiceItem[];
  appliedServices: AppliedBundledServiceSnapshot[];
  minutesPerPerson: number;
  totalMinutes: number;
  totalSlots: number;
  totalTasks: number;
  slotUnitMinutes: number;
  configuredFeeSum: number;
  perPersonBundleFee: number;
  totalBundleFee: number;
  hasItemFees: boolean;
  hasConfiguredZeroFees: boolean;
}

export function createDefaultAnnapurnaBundledServices(): BundledServiceItem[] {
  return [
    { key: 'rti_filing', label: 'RTI Filing', minutes: 15, locked: true, active: true, order: 1 },
    { key: 'cmo_complaint', label: 'CMO Complaint', minutes: 10, locked: true, active: true, order: 2 },
    { key: 'mla_complaint', label: 'MLA Complaint', minutes: 10, locked: true, active: true, order: 3 },
    {
      key: 'cpgrams_complaint',
      label: 'CPGRAMS / Citizen Portal Complaint',
      minutes: 15,
      locked: true,
      active: true,
      order: 4,
    },
  ];
}

export function createDefaultAnnapurnaServiceConfig(
  overrides?: Partial<AnnapurnaServiceConfigDoc>
): AnnapurnaServiceConfigDoc {
  return {
    id: ANNAPURNA_SERVICE_CONFIG_ID,
    name: ANNAPURNA_SERVICE_CONFIG_NAME,
    departmentEmail: '',
    linkedCaseTrackingRefs: [],
    version: 1,
    updatedAt: '2026-04-01T00:00:00.000Z',
    updatedBy: 'SYSTEM',
    bundledServices: createDefaultAnnapurnaBundledServices(),
    ...(overrides || {}),
  };
}

export function isValidBundledServiceKey(raw: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{1,47}$/.test(String(raw || '').trim());
}

export function slugifyBundledServiceKey(label: string): string {
  const slug = String(label || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return slug || 'service_item';
}

export function isAnnapurnaServiceCandidate(
  service?: { serviceId?: string | null; serviceCode?: string | null; name?: string | null } | null
): boolean {
  if (!service) return false;
  const id = String(service.serviceId || '').trim().toLowerCase();
  const code = String(service.serviceCode || '').trim().toUpperCase();
  const name = String(service.name || '').trim().toLowerCase();
  if (id === ANNAPURNA_SERVICE_CONFIG_ID) return true;
  if (code === 'MC2627SRV-001' || id === 'mc2627srv-001') return true;
  return name.includes('annapurna yojana') || name.includes('annapurna case');
}

export function normalizeBundledServices(items: unknown): BundledServiceItem[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const normalized: BundledServiceItem[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const raw = (items[i] ?? {}) as Record<string, unknown>;
    const key = String(raw.key || '').trim().toLowerCase();
    const label = String(raw.label || '').trim();
    const minutes = Math.round(Number(raw.minutes));
    if (!isValidBundledServiceKey(key) || seen.has(key) || !label || !Number.isFinite(minutes) || minutes < 1) {
      continue;
    }
    const rawFee = raw.fee !== undefined && raw.fee !== null && raw.fee !== '' ? Number(raw.fee) : NaN;
    const fee = Number.isFinite(rawFee) && rawFee >= 0 ? Math.round(rawFee * 100) / 100 : undefined;
    seen.add(key);
    normalized.push({
      key,
      label: label.slice(0, 120),
      minutes: Math.min(480, Math.max(1, minutes)),
      ...(fee !== undefined ? { fee } : {}),
      locked: Boolean(raw.locked),
      active: raw.active !== false,
      order: Number.isFinite(Number(raw.order)) ? Math.round(Number(raw.order)) : i + 1,
    });
  }
  return normalized
    .sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))
    .map((item, idx) => ({ ...item, order: idx + 1 }));
}

export function normalizeAnnapurnaServiceConfig(
  raw: unknown,
  fallback = createDefaultAnnapurnaServiceConfig()
): AnnapurnaServiceConfigDoc {
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;
  const rawBundled = Array.isArray(obj.bundledServices) ? obj.bundledServices : null;
  const bundledServices = rawBundled ? normalizeBundledServices(rawBundled) : fallback.bundledServices;
  const versionRaw = Number(obj.version);
  const version = Number.isFinite(versionRaw) && versionRaw >= 1 ? Math.trunc(versionRaw) : fallback.version;
  const rawUpdatedAt = obj.updatedAt;
  let updatedAt = fallback.updatedAt;
  if (typeof rawUpdatedAt === 'string' && rawUpdatedAt.trim()) {
    updatedAt = rawUpdatedAt.trim();
  } else if (
    rawUpdatedAt &&
    typeof rawUpdatedAt === 'object' &&
    'toDate' in rawUpdatedAt &&
    typeof (rawUpdatedAt as { toDate?: () => Date }).toDate === 'function'
  ) {
    updatedAt = (rawUpdatedAt as { toDate: () => Date }).toDate().toISOString();
  }
  const refs = Array.isArray(obj.linkedCaseTrackingRefs)
    ? Array.from(
        new Set(
          obj.linkedCaseTrackingRefs
            .map((r) => String(r || '').trim().slice(0, 120))
            .filter(Boolean)
        )
      ).slice(0, 30)
    : fallback.linkedCaseTrackingRefs || [];
  return {
    id: ANNAPURNA_SERVICE_CONFIG_ID,
    name:
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim().slice(0, 120)
        : ANNAPURNA_SERVICE_CONFIG_NAME,
    departmentEmail:
      typeof obj.departmentEmail === 'string'
        ? obj.departmentEmail.trim().slice(0, 160)
        : fallback.departmentEmail || '',
    linkedCaseTrackingRefs: refs,
    version,
    updatedAt,
    updatedBy:
      typeof obj.updatedBy === 'string' && obj.updatedBy.trim()
        ? obj.updatedBy.trim().slice(0, 80)
        : fallback.updatedBy,
    bundledServices,
  };
}

export function clampFamilyMemberCount(raw: unknown): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_FAMILY_MEMBER_COUNT, n);
}

/**
 * Pure calculation for Annapurna Yojana bundled services during booking and slot lookup.
 * - All active `locked: true` items are ALWAYS included (cannot be unchecked or removed).
 * - Active `locked: false` items are included if `selectedOptionalKeys` is undefined (auto-attach all active)
 *   OR if explicitly included in `selectedOptionalKeys`.
 */
export function computeAnnapurnaBundleTotals(params: {
  config: AnnapurnaServiceConfigDoc;
  familyMemberCount?: number;
  selectedOptionalKeys?: string[];
  baseSlotMinutes?: number;
}): AnnapurnaBundleComputation {
  const familyMemberCount = clampFamilyMemberCount(params.familyMemberCount ?? 1);
  const slotUnitMinutes = Math.max(
    1,
    Math.round(Number(params.baseSlotMinutes || DEFAULT_BUNDLED_SLOT_UNIT_MINUTES))
  );
  const sortedActive = [...(params.config.bundledServices || [])]
    .filter((item) => item && item.active !== false)
    .sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
  const lockedServices = sortedActive.filter((item) => Boolean(item.locked));
  const optionalServices = sortedActive.filter((item) => !item.locked);
  const optionalSet = Array.isArray(params.selectedOptionalKeys)
    ? new Set(params.selectedOptionalKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean))
    : null;

  const appliedSource = sortedActive.filter((item) => {
    if (item.locked) return true;
    if (optionalSet === null) return true;
    return optionalSet.has(item.key.toLowerCase());
  });

  const appliedServices: AppliedBundledServiceSnapshot[] = appliedSource.map((item) => {
    const rawFee =
      item.fee !== undefined && item.fee !== null ? Number(item.fee) : NaN;
    const fee = Number.isFinite(rawFee) && rawFee >= 0 ? Math.round(rawFee * 100) / 100 : undefined;
    return {
      key: item.key,
      label: item.label,
      minutes: Math.max(1, Math.round(Number(item.minutes || 1))),
      ...(fee !== undefined ? { fee } : {}),
      locked: Boolean(item.locked),
      order: item.order,
    };
  });

  const hasItemFees = appliedServices.some((item) => typeof item.fee === 'number' && item.fee > 0);
  const hasConfiguredZeroFees = appliedServices.some((item) => item.fee === undefined || item.fee === 0);
  const configuredFeePaise = appliedServices.reduce(
    (sum, item) => sum + (typeof item.fee === 'number' ? Math.round(item.fee * 100) : 0),
    0
  );
  const configuredFeeSum = configuredFeePaise / 100;
  const perPersonBundleFee = configuredFeeSum;
  const totalBundleFee = (configuredFeePaise * familyMemberCount) / 100;
  const minutesPerPerson = appliedServices.reduce((sum, item) => sum + item.minutes, 0);
  const totalMinutes = minutesPerPerson * familyMemberCount;
  const totalTasks = appliedServices.length * familyMemberCount;
  const totalSlots = totalMinutes > 0 ? Math.max(1, Math.ceil(totalMinutes / slotUnitMinutes)) : 0;

  return {
    configId: params.config.id || ANNAPURNA_SERVICE_CONFIG_ID,
    configVersion: Math.max(1, Math.trunc(Number(params.config.version || 1))),
    familyMemberCount,
    activeServices: sortedActive,
    lockedServices,
    optionalServices,
    appliedServices,
    minutesPerPerson,
    totalMinutes,
    totalSlots,
    totalTasks,
    slotUnitMinutes,
    configuredFeeSum,
    perPersonBundleFee,
    totalBundleFee,
    hasItemFees,
    hasConfiguredZeroFees,
  };
}

export interface BookingFeeItemInput {
  serviceId?: string | null;
  serviceCode?: string | null;
  name?: string | null;
  unitServiceFee: number;
  isAnnapurna?: boolean;
}

export interface BookingFeeItemBreakdown {
  unitServiceFee: number;
  memberMultiplier: number;
  serviceFee: number;
  bundleFeePerPerson: number;
  bundleFee: number;
  totalFee: number;
  isZeroServiceFee: boolean;
  isZeroBundleFee: boolean;
  isZeroTotal: boolean;
}

export interface BookingFeeBreakdownResult {
  serviceFee: number;
  bundleFee: number;
  totalFee: number;
  grandTotal: number;
  isZeroServiceFee: boolean;
  isZeroBundleFee: boolean;
  isZeroTotal: boolean;
  items: BookingFeeItemBreakdown[];
}

function toPaiseFee(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

/**
 * Single source of truth for booking service fee, bundle fee, and grand total.
 * Zero-fee services are preserved explicitly without hiding or breaking calculation.
 */
export function computeBookingFeeBreakdown(params: {
  items: BookingFeeItemInput[];
  annapurnaBundle?: Pick<AnnapurnaBundleComputation, 'perPersonBundleFee' | 'totalBundleFee' | 'familyMemberCount'> | null;
  multiplyAllServicesByMembers?: number;
}): BookingFeeBreakdownResult {
  const bundleMemberCount = clampFamilyMemberCount(
    params.annapurnaBundle?.familyMemberCount ?? 1
  );
  const globalMultiplier = clampFamilyMemberCount(
    params.multiplyAllServicesByMembers ?? 1
  );
  let totalServicePaise = 0;
  let totalBundlePaise = 0;
  let bundleApplied = false;

  const items: BookingFeeItemBreakdown[] = params.items.map((item) => {
    const isAnn =
      typeof item.isAnnapurna === 'boolean'
        ? item.isAnnapurna
        : isAnnapurnaServiceCandidate({
            serviceId: item.serviceId,
            serviceCode: item.serviceCode,
            name: item.name,
          });
    const unitPaise = toPaiseFee(item.unitServiceFee);
    const memberMultiplier = isAnn
      ? Math.max(bundleMemberCount, globalMultiplier)
      : globalMultiplier;
    const servicePaise = unitPaise * memberMultiplier;

    let itemBundlePerPersonPaise = 0;
    let itemBundlePaise = 0;
    if (isAnn && !bundleApplied && params.annapurnaBundle) {
      bundleApplied = true;
      itemBundlePerPersonPaise = toPaiseFee(params.annapurnaBundle.perPersonBundleFee);
      itemBundlePaise = toPaiseFee(params.annapurnaBundle.totalBundleFee);
    }

    const itemTotalPaise = servicePaise + itemBundlePaise;
    totalServicePaise += servicePaise;
    totalBundlePaise += itemBundlePaise;

    return {
      unitServiceFee: unitPaise / 100,
      memberMultiplier,
      serviceFee: servicePaise / 100,
      bundleFeePerPerson: itemBundlePerPersonPaise / 100,
      bundleFee: itemBundlePaise / 100,
      totalFee: itemTotalPaise / 100,
      isZeroServiceFee: servicePaise === 0,
      isZeroBundleFee: itemBundlePaise === 0,
      isZeroTotal: itemTotalPaise === 0,
    };
  });

  const grandTotalPaise = totalServicePaise + totalBundlePaise;
  return {
    serviceFee: totalServicePaise / 100,
    bundleFee: totalBundlePaise / 100,
    totalFee: grandTotalPaise / 100,
    grandTotal: grandTotalPaise / 100,
    isZeroServiceFee: totalServicePaise === 0,
    isZeroBundleFee: totalBundlePaise === 0,
    isZeroTotal: grandTotalPaise === 0,
    items,
  };
}

export function validateAnnapurnaBookingTotals(params: {
  config: AnnapurnaServiceConfigDoc;
  familyMemberCount?: number;
  selectedOptionalKeys?: string[];
  clientTotalMinutes?: unknown;
  clientTotalTasks?: unknown;
  clientMinutesPerPerson?: unknown;
  clientConfigVersion?: unknown;
  clientAppliedServiceKeys?: unknown;
  baseSlotMinutes?: number;
  extraServiceMinutes?: number;
  extraTaskCount?: number;
}): {
  ok: boolean;
  errors: string[];
  expected: AnnapurnaBundleComputation;
} {
  const expected = computeAnnapurnaBundleTotals({
    config: params.config,
    familyMemberCount: params.familyMemberCount,
    selectedOptionalKeys: params.selectedOptionalKeys,
    baseSlotMinutes: params.baseSlotMinutes,
  });
  const errors: string[] = [];
  const extraMinutes = Math.max(0, Math.round(Number(params.extraServiceMinutes || 0)));
  const extraTasks = Math.max(0, Math.trunc(Number(params.extraTaskCount || 0)));
  const expectedTotalMinutes = expected.totalMinutes + extraMinutes;
  const expectedTotalTasks = expected.totalTasks + extraTasks;

  if (
    params.clientTotalMinutes !== undefined &&
    params.clientTotalMinutes !== null &&
    params.clientTotalMinutes !== ''
  ) {
    const val = Number(params.clientTotalMinutes);
    if (!Number.isFinite(val) || Math.round(val) !== expectedTotalMinutes) {
      errors.push(
        `totalMinutes mismatch: received ${String(params.clientTotalMinutes)}, expected ${expectedTotalMinutes} for config v${expected.configVersion}.`
      );
    }
  }
  if (
    params.clientTotalTasks !== undefined &&
    params.clientTotalTasks !== null &&
    params.clientTotalTasks !== ''
  ) {
    const val = Number(params.clientTotalTasks);
    if (!Number.isFinite(val) || Math.trunc(val) !== expectedTotalTasks) {
      errors.push(
        `totalTasks mismatch: received ${String(params.clientTotalTasks)}, expected ${expectedTotalTasks} for config v${expected.configVersion}.`
      );
    }
  }
  if (
    params.clientMinutesPerPerson !== undefined &&
    params.clientMinutesPerPerson !== null &&
    params.clientMinutesPerPerson !== ''
  ) {
    const val = Number(params.clientMinutesPerPerson);
    if (!Number.isFinite(val) || Math.round(val) !== expected.minutesPerPerson) {
      errors.push(
        `appliedMinutesPerPerson mismatch: received ${String(params.clientMinutesPerPerson)}, expected ${expected.minutesPerPerson}.`
      );
    }
  }
  if (
    params.clientConfigVersion !== undefined &&
    params.clientConfigVersion !== null &&
    params.clientConfigVersion !== ''
  ) {
    const val = Number(params.clientConfigVersion);
    if (!Number.isFinite(val) || Math.trunc(val) !== expected.configVersion) {
      errors.push(
        `configVersion mismatch: received ${String(params.clientConfigVersion)}, current live version is ${expected.configVersion}.`
      );
    }
  }
  if (Array.isArray(params.clientAppliedServiceKeys)) {
    const submitted = new Set(
      params.clientAppliedServiceKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
    );
    for (const reqItem of expected.lockedServices) {
      if (!submitted.has(reqItem.key.toLowerCase())) {
        errors.push(`Missing locked bundled service "${reqItem.label}" (${reqItem.key}).`);
      }
    }
  }
  return { ok: errors.length === 0, errors, expected };
}

export function validateAnnapurnaServiceConfigInput(input: unknown): {
  ok: boolean;
  error?: string;
  departmentEmail?: string;
  linkedCaseTrackingRefs?: string[];
  name?: string;
  bundledServices?: BundledServiceItem[];
} {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Request payload must be an object.' };
  }
  const obj = input as Record<string, unknown>;
  const name =
    typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim().slice(0, 120)
      : ANNAPURNA_SERVICE_CONFIG_NAME;
  const departmentEmail = String(obj.departmentEmail ?? '').trim().slice(0, 160);
  if (departmentEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(departmentEmail)) {
    return { ok: false, error: 'Please provide a valid Annapurna Yojana Department email address.' };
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

  if (!Array.isArray(obj.bundledServices)) {
    return { ok: false, error: 'bundledServices array is required.' };
  }
  if (obj.bundledServices.length > MAX_BUNDLED_SERVICES) {
    return { ok: false, error: `Maximum ${MAX_BUNDLED_SERVICES} bundled services are allowed.` };
  }
  const seenKeys = new Set<string>();
  const cleaned: BundledServiceItem[] = [];
  for (let i = 0; i < obj.bundledServices.length; i += 1) {
    const raw = (obj.bundledServices[i] ?? {}) as Record<string, unknown>;
    const key = String(raw.key || '').trim().toLowerCase();
    const label = String(raw.label || '').trim();
    const minutes = Math.round(Number(raw.minutes));
    if (!isValidBundledServiceKey(key)) {
      return {
        ok: false,
        error: `Service #${i + 1} key "${key}" must use lowercase letters, numbers, underscores, or hyphens (2-48 chars).`,
      };
    }
    if (seenKeys.has(key)) {
      return { ok: false, error: `Duplicate bundled service key "${key}". Each key must be unique.` };
    }
    if (!label || label.length < 2 || label.length > 120) {
      return { ok: false, error: `Service "${key}" label must be between 2 and 120 characters.` };
    }
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 480) {
      return { ok: false, error: `Service "${label}" minutes must be a whole number between 1 and 480.` };
    }
    const rawFee = raw.fee !== undefined && raw.fee !== null && raw.fee !== '' ? Number(raw.fee) : NaN;
    if (raw.fee !== undefined && raw.fee !== null && raw.fee !== '' && (!Number.isFinite(rawFee) || rawFee < 0 || rawFee > 1_000_000)) {
      return { ok: false, error: `Service "${label}" fee must be a non-negative number.` };
    }
    const fee = Number.isFinite(rawFee) && rawFee >= 0 ? Math.round(rawFee * 100) / 100 : undefined;
    const order = Number.isFinite(Number(raw.order)) ? Math.round(Number(raw.order)) : i + 1;
    seenKeys.add(key);
    cleaned.push({
      key,
      label,
      minutes,
      ...(fee !== undefined ? { fee } : {}),
      locked: Boolean(raw.locked),
      active: raw.active !== false,
      order,
    });
  }
  cleaned.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
  const reordered = cleaned.map((item, idx) => ({ ...item, order: idx + 1 }));
  return {
    ok: true,
    name,
    departmentEmail,
    linkedCaseTrackingRefs,
    bundledServices: reordered,
  };
}

