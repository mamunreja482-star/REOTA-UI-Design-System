import { fromPaise, toPaise } from './billingDiscount.js';

export const WBSEDCL_SERVICE_ID = 'MCS-2026-27-000328';
export const WBSEDCL_SERVICE_CODE = 'MC2627SRV-328';
export const WBSEDCL_SERVICE_NAME = 'WBSEDCL Bill Payment';
export const WBSEDCL_RECEIPT_CHARGE_DEFAULT = 5;
export const WBSEDCL_DEFAULT_BILL_DATE = '2026-12-21';
export const WBSEDCL_PAYMENT_FIELD_KEYS = [
  'consumerId',
  'installationNo',
  'billDate',
  'installmentId',
] as const;

export function sanitizeWbsedclConsumerId(raw: unknown): string {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 9);
}

export function sanitizeWbsedclInstallationNo(raw: unknown): string {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 8);
}

export function applyWbsedclPaymentDefaults(
  formData: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  const safe = formData && typeof formData === 'object' ? { ...formData } : {};
  const cleanConsumerId = sanitizeWbsedclConsumerId(safe.consumerId);
  const cleanInstallationNo = String(safe.installationNo ?? '').replace(/\s+/g, '');
  const cleanBillDate = String(safe.billDate ?? '').trim();
  const cleanInstallmentId = String(safe.installmentId ?? '').trim();

  return {
    ...safe,
    consumerId: cleanConsumerId,
    installationNo: cleanInstallationNo || cleanConsumerId,
    billDate: cleanBillDate || WBSEDCL_DEFAULT_BILL_DATE,
    installmentId: cleanInstallmentId,
  };
}

export interface WbsedclChargeSlab {
  slabId: string;
  fromAmount: number;
  toAmount: number;
  charge: number;
  status: 'active' | 'inactive';
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface WbsedclOverflowRule {
  stepAmount: number;
  chargePerStep: number;
  description: string;
}

export interface WbsedclSlabConfigVersion {
  version: number;
  effectiveDate: string;
  slabs: WbsedclChargeSlab[];
  overflowRule: WbsedclOverflowRule;
  receiptCharge: number;
  changedBy: string;
  changedAt: string;
  reason: string;
}

export interface WbsedclSlabConfig {
  configId: 'WBSEDCL_SLAB_CONFIG';
  serviceId: string;
  currentVersion: number;
  effectiveDate: string;
  slabs: WbsedclChargeSlab[];
  overflowRule: WbsedclOverflowRule;
  receiptCharge: number;
  updatedAt: string;
  updatedBy: string;
  history: WbsedclSlabConfigVersion[];
}

export interface WbsedclPricingBreakdown {
  billAmount: number;
  serviceCharge: number;
  receiptCharge: number;
  netPayable: number;
  totalAmount: number;
  slabId: string;
  slabVersion: number;
  slabConfigVersion: number;
  effectiveDate: string;
  overflowApplied: boolean;
  overflowSteps: number;
  overflowAmount: number;
  overflowRule: WbsedclOverflowRule;
}

export interface WbsedclApplicationSnapshot {
  serviceId: string;
  consumerId: string;
  installationNo?: string;
  erpCustomerId?: string;
  billDate: string;
  installmentId: string;
  billAmount: number;
  serviceCharge: number;
  receiptCharge: number;
  netPayable: number;
  slabId: string;
  slabVersion: number;
  slabConfigVersion: number;
  effectiveDate: string;
  overflowApplied: boolean;
  overflowSteps: number;
  overflowAmount: number;
  overflowRule: WbsedclOverflowRule;
  locked: boolean;
  lockedAt?: string | null;
  receiptNo?: string | null;
  computedAt: string;
}

export interface WbsedclFormFieldSchema {
  fieldKey: string;
  label: string;
  fieldType: 'short_text' | 'number' | 'date' | 'mobile' | 'long_text';
  required: boolean;
  enabled: boolean;
  displayOrder: number;
  colSpan: 1 | 2;
  placeholder: string;
  helpText: string;
  validationRule: string;
  minValue?: number;
  maxValue?: number;
}

export const WBSEDCL_DEFAULT_OVERFLOW_RULE: WbsedclOverflowRule = {
  stepAmount: 1000,
  chargePerStep: 10,
  description: '₹10 per ₹1,000 or part thereof above highest active slab',
};

export const WBSEDCL_SERVICE_FORM_FIELDS: WbsedclFormFieldSchema[] = [
  {
    fieldKey: 'consumerId',
    label: 'Consumer ID (9-digit)',
    fieldType: 'short_text',
    required: true,
    enabled: true,
    displayOrder: 1,
    colSpan: 1,
    placeholder: 'e.g. 123456789',
    helpText: 'Enter exact 9-digit WBSEDCL Consumer ID.',
    validationRule: '^\\d{9}$',
  },
  {
    fieldKey: 'installationNo',
    label: 'Installation No (8-digit, Optional)',
    fieldType: 'short_text',
    required: false,
    enabled: true,
    displayOrder: 2,
    colSpan: 1,
    placeholder: 'e.g. 12345678',
    helpText: 'Optional 8-digit Installation Number.',
    validationRule: '^\\d{8}$',
  },
  {
    fieldKey: 'erpCustomerId',
    label: 'ERP Customer ID (Optional)',
    fieldType: 'short_text',
    required: false,
    enabled: true,
    displayOrder: 3,
    colSpan: 1,
    placeholder: 'Auto-linked MCC-... ID',
    helpText: 'Optional link to the active MCC-... ERP customer record.',
    validationRule: 'NONE',
  },
  {
    fieldKey: 'billDate',
    label: 'Bill Date',
    fieldType: 'date',
    required: true,
    enabled: true,
    displayOrder: 4,
    colSpan: 1,
    placeholder: 'YYYY-MM-DD',
    helpText: 'Electricity bill issue date.',
    validationRule: '^\\d{4}-\\d{2}-\\d{2}$',
  },
  {
    fieldKey: 'installmentId',
    label: 'Installment / Bill ID',
    fieldType: 'short_text',
    required: true,
    enabled: true,
    displayOrder: 5,
    colSpan: 1,
    placeholder: 'Enter WBSEDCL Installment or Bill ID',
    helpText: 'Unique WBSEDCL bill/installment reference printed on the bill.',
    validationRule: 'NONE',
  },
  {
    fieldKey: 'billAmount',
    label: 'Bill Amount (₹)',
    fieldType: 'number',
    required: true,
    enabled: true,
    displayOrder: 6,
    colSpan: 1,
    placeholder: '0.00',
    helpText: 'Actual electricity bill amount before service & receipt charges.',
    validationRule: 'NUMERIC_NON_NEGATIVE',
    minValue: 0,
  },
  {
    fieldKey: 'applicant_name',
    label: 'Customer / Applicant Name',
    fieldType: 'short_text',
    required: true,
    enabled: true,
    displayOrder: 7,
    colSpan: 1,
    placeholder: 'Full name',
    helpText: 'Auto-populated from selected customer.',
    validationRule: 'NONE',
  },
  {
    fieldKey: 'applicant_mobile',
    label: 'Mobile Number',
    fieldType: 'mobile',
    required: true,
    enabled: true,
    displayOrder: 8,
    colSpan: 1,
    placeholder: '10-digit mobile number',
    helpText: 'Auto-populated from selected customer.',
    validationRule: 'MOBILE_10',
  },
  {
    fieldKey: 'service_notes',
    label: 'Additional Notes',
    fieldType: 'long_text',
    required: false,
    enabled: true,
    displayOrder: 9,
    colSpan: 2,
    placeholder: 'Optional remarks or reference notes',
    helpText: 'Any counter notes for this WBSEDCL bill payment.',
    validationRule: 'NONE',
  },
];

export function isWbsedclService(serviceId?: string | null): boolean {
  return String(serviceId || '').trim() === WBSEDCL_SERVICE_ID;
}

export function isWbsedclServiceCodeOrId(value?: string | null): boolean {
  const clean = String(value || '').trim();
  return clean === WBSEDCL_SERVICE_ID || clean === WBSEDCL_SERVICE_CODE || clean === 'WBSEDCL-BILL';
}

export function buildDefaultWbsedclSlabs(now = new Date().toISOString()): WbsedclChargeSlab[] {
  return [
    {
      slabId: 'SLAB-1',
      fromAmount: 0,
      toAmount: 1000,
      charge: 10,
      status: 'active',
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: 'SYSTEM',
    },
    {
      slabId: 'SLAB-2',
      fromAmount: 1001,
      toAmount: 2000,
      charge: 20,
      status: 'active',
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: 'SYSTEM',
    },
    {
      slabId: 'SLAB-3',
      fromAmount: 2001,
      toAmount: 3499,
      charge: 30,
      status: 'active',
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: 'SYSTEM',
    },
    {
      slabId: 'SLAB-4',
      fromAmount: 3500,
      toAmount: 10000,
      charge: 40,
      status: 'active',
      version: 1,
      createdAt: now,
      updatedAt: now,
      updatedBy: 'SYSTEM',
    },
  ];
}

export function cloneWbsedclSlabs(slabs: WbsedclChargeSlab[]): WbsedclChargeSlab[] {
  return slabs.map((s) => ({ ...s }));
}

export function createDefaultWbsedclSlabConfig(now = new Date().toISOString()): WbsedclSlabConfig {
  const slabs = buildDefaultWbsedclSlabs(now);
  const effectiveDate = now.slice(0, 10);
  const overflowRule: WbsedclOverflowRule = { ...WBSEDCL_DEFAULT_OVERFLOW_RULE };
  return {
    configId: 'WBSEDCL_SLAB_CONFIG',
    serviceId: WBSEDCL_SERVICE_ID,
    currentVersion: 1,
    effectiveDate,
    slabs,
    overflowRule,
    receiptCharge: WBSEDCL_RECEIPT_CHARGE_DEFAULT,
    updatedAt: now,
    updatedBy: 'SYSTEM',
    history: [
      {
        version: 1,
        effectiveDate,
        slabs: cloneWbsedclSlabs(slabs),
        overflowRule: { ...overflowRule },
        receiptCharge: WBSEDCL_RECEIPT_CHARGE_DEFAULT,
        changedBy: 'SYSTEM',
        changedAt: now,
        reason: 'Initial WBSEDCL slab configuration seeded',
      },
    ],
  };
}

export function normalizeWbsedclOverflowRule(raw: unknown): WbsedclOverflowRule {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const stepAmount = Number(obj.stepAmount);
  const chargePerStep = Number(obj.chargePerStep);
  const safeStep =
    Number.isFinite(stepAmount) && stepAmount > 0
      ? Math.round(stepAmount)
      : WBSEDCL_DEFAULT_OVERFLOW_RULE.stepAmount;
  const safeCharge =
    Number.isFinite(chargePerStep) && chargePerStep >= 0
      ? fromPaise(toPaise(chargePerStep))
      : WBSEDCL_DEFAULT_OVERFLOW_RULE.chargePerStep;
  const description =
    typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim().slice(0, 240)
      : `₹${safeCharge} per ₹${safeStep.toLocaleString('en-IN')} or part thereof above highest active slab`;
  return { stepAmount: safeStep, chargePerStep: safeCharge, description };
}

export function normalizeWbsedclSlab(raw: unknown, fallbackIndex = 1, now = new Date().toISOString()): WbsedclChargeSlab | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const fromAmount = Number(obj.fromAmount);
  const toAmount = Number(obj.toAmount);
  const charge = Number(obj.charge);
  if (!Number.isFinite(fromAmount) || !Number.isFinite(toAmount) || !Number.isFinite(charge)) {
    return null;
  }
  if (fromAmount < 0 || toAmount < fromAmount || charge < 0) return null;
  const slabId = String(obj.slabId || `SLAB-${fallbackIndex}`).trim().slice(0, 40) || `SLAB-${fallbackIndex}`;
  const version = Number(obj.version);
  return {
    slabId,
    fromAmount: fromPaise(toPaise(fromAmount)),
    toAmount: fromPaise(toPaise(toAmount)),
    charge: fromPaise(toPaise(charge)),
    status: obj.status === 'inactive' ? 'inactive' : 'active',
    version: Number.isFinite(version) && version >= 1 ? Math.floor(version) : 1,
    createdAt: typeof obj.createdAt === 'string' && obj.createdAt ? obj.createdAt : now,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : now,
    updatedBy: typeof obj.updatedBy === 'string' && obj.updatedBy ? obj.updatedBy : 'SYSTEM',
  };
}

export function normalizeWbsedclConfig(raw: unknown, now = new Date().toISOString()): WbsedclSlabConfig {
  const defaults = createDefaultWbsedclSlabConfig(now);
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;
  const rawSlabs = Array.isArray(obj.slabs)
    ? obj.slabs
        .map((s, idx) => normalizeWbsedclSlab(s, idx + 1, now))
        .filter((s): s is WbsedclChargeSlab => s !== null)
    : defaults.slabs;
  const slabs = rawSlabs.length > 0 ? rawSlabs : defaults.slabs;
  const overflowRule = normalizeWbsedclOverflowRule(obj.overflowRule);
  const rawReceipt = Number(obj.receiptCharge);
  const receiptCharge =
    Number.isFinite(rawReceipt) && rawReceipt >= 0
      ? fromPaise(toPaise(rawReceipt))
      : WBSEDCL_RECEIPT_CHARGE_DEFAULT;
  const rawVersion = Number(obj.currentVersion);
  const currentVersion =
    Number.isFinite(rawVersion) && rawVersion >= 1 ? Math.floor(rawVersion) : 1;
  const effectiveDate =
    typeof obj.effectiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.effectiveDate.trim())
      ? obj.effectiveDate.trim()
      : now.slice(0, 10);
  const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : now;
  const updatedBy = typeof obj.updatedBy === 'string' && obj.updatedBy ? obj.updatedBy : 'SYSTEM';
  const rawHistory = Array.isArray(obj.history) ? obj.history : [];
  const history: WbsedclSlabConfigVersion[] = rawHistory
    .map((entry): WbsedclSlabConfigVersion | null => {
      if (!entry || typeof entry !== 'object') return null;
      const e = entry as Record<string, unknown>;
      const ver = Number(e.version);
      if (!Number.isFinite(ver) || ver < 1) return null;
      const entrySlabs = Array.isArray(e.slabs)
        ? e.slabs
            .map((s, idx) => normalizeWbsedclSlab(s, idx + 1, now))
            .filter((s): s is WbsedclChargeSlab => s !== null)
        : [];
      const entryReceipt = Number(e.receiptCharge);
      return {
        version: Math.floor(ver),
        effectiveDate:
          typeof e.effectiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.effectiveDate.trim())
            ? e.effectiveDate.trim()
            : effectiveDate,
        slabs: entrySlabs.length > 0 ? entrySlabs : cloneWbsedclSlabs(slabs),
        overflowRule: normalizeWbsedclOverflowRule(e.overflowRule ?? overflowRule),
        receiptCharge:
          Number.isFinite(entryReceipt) && entryReceipt >= 0
            ? fromPaise(toPaise(entryReceipt))
            : receiptCharge,
        changedBy: typeof e.changedBy === 'string' && e.changedBy ? e.changedBy : 'SYSTEM',
        changedAt: typeof e.changedAt === 'string' && e.changedAt ? e.changedAt : updatedAt,
        reason: typeof e.reason === 'string' && e.reason ? e.reason.slice(0, 300) : 'Configuration update',
      };
    })
    .filter((entry): entry is WbsedclSlabConfigVersion => entry !== null);

  return {
    configId: 'WBSEDCL_SLAB_CONFIG',
    serviceId: WBSEDCL_SERVICE_ID,
    currentVersion,
    effectiveDate,
    slabs,
    overflowRule,
    receiptCharge,
    updatedAt,
    updatedBy,
    history:
      history.length > 0
        ? history
        : [
            {
              version: currentVersion,
              effectiveDate,
              slabs: cloneWbsedclSlabs(slabs),
              overflowRule: { ...overflowRule },
              receiptCharge,
              changedBy: updatedBy,
              changedAt: updatedAt,
              reason: 'Initial configuration snapshot',
            },
          ],
  };
}

export function computeWbsedclPricing(
  configInput: Pick<
    WbsedclSlabConfig,
    'slabs' | 'overflowRule' | 'receiptCharge' | 'currentVersion' | 'effectiveDate'
  >,
  rawBillAmount: number
): WbsedclPricingBreakdown {
  const billPaise =
    Number.isFinite(rawBillAmount) && rawBillAmount >= 0
      ? Math.max(0, toPaise(rawBillAmount))
      : 0;
  const billAmount = fromPaise(billPaise);
  const receiptChargePaise = Math.max(
    0,
    toPaise(
      Number.isFinite(configInput.receiptCharge) && configInput.receiptCharge >= 0
        ? configInput.receiptCharge
        : WBSEDCL_RECEIPT_CHARGE_DEFAULT
    )
  );
  const receiptCharge = fromPaise(receiptChargePaise);
  const overflowRule = normalizeWbsedclOverflowRule(configInput.overflowRule);
  const slabConfigVersion =
    Number.isFinite(configInput.currentVersion) && configInput.currentVersion >= 1
      ? Math.floor(configInput.currentVersion)
      : 1;
  const effectiveDate = configInput.effectiveDate || new Date().toISOString().slice(0, 10);

  const activeSlabs = (Array.isArray(configInput.slabs) ? configInput.slabs : [])
    .filter((s) => s && s.status === 'active')
    .slice()
    .sort((a, b) => a.fromAmount - b.fromAmount);

  const matched = activeSlabs.find(
    (s) => billPaise >= toPaise(s.fromAmount) && billPaise <= toPaise(s.toAmount)
  );
  if (matched) {
    const serviceChargePaise = Math.max(0, toPaise(matched.charge));
    const netPayablePaise = billPaise + serviceChargePaise + receiptChargePaise;
    return {
      billAmount,
      serviceCharge: fromPaise(serviceChargePaise),
      receiptCharge,
      netPayable: fromPaise(netPayablePaise),
      totalAmount: fromPaise(netPayablePaise),
      slabId: matched.slabId,
      slabVersion: matched.version,
      slabConfigVersion,
      effectiveDate,
      overflowApplied: false,
      overflowSteps: 0,
      overflowAmount: 0,
      overflowRule,
    };
  }

  const lastSlab = activeSlabs[activeSlabs.length - 1];
  if (lastSlab && billPaise > toPaise(lastSlab.toAmount)) {
    const extraPaise = billPaise - toPaise(lastSlab.toAmount);
    const stepPaise = Math.max(100, toPaise(overflowRule.stepAmount));
    const overflowSteps = Math.ceil(extraPaise / stepPaise);
    const overflowAmountPaise = overflowSteps * Math.max(0, toPaise(overflowRule.chargePerStep));
    const serviceChargePaise = Math.max(0, toPaise(lastSlab.charge)) + overflowAmountPaise;
    const netPayablePaise = billPaise + serviceChargePaise + receiptChargePaise;
    return {
      billAmount,
      serviceCharge: fromPaise(serviceChargePaise),
      receiptCharge,
      netPayable: fromPaise(netPayablePaise),
      totalAmount: fromPaise(netPayablePaise),
      slabId: lastSlab.slabId,
      slabVersion: lastSlab.version,
      slabConfigVersion,
      effectiveDate,
      overflowApplied: overflowSteps > 0,
      overflowSteps,
      overflowAmount: fromPaise(overflowAmountPaise),
      overflowRule,
    };
  }

  const stepPaise = Math.max(100, toPaise(overflowRule.stepAmount));
  const fallbackSteps = billPaise > 0 ? Math.ceil(billPaise / stepPaise) : 1;
  const fallbackServicePaise = Math.max(
    toPaise(overflowRule.chargePerStep),
    fallbackSteps * toPaise(overflowRule.chargePerStep)
  );
  const netPayablePaise = billPaise + fallbackServicePaise + receiptChargePaise;
  return {
    billAmount,
    serviceCharge: fromPaise(fallbackServicePaise),
    receiptCharge,
    netPayable: fromPaise(netPayablePaise),
    totalAmount: fromPaise(netPayablePaise),
    slabId: 'DEFAULT',
    slabVersion: slabConfigVersion,
    slabConfigVersion,
    effectiveDate,
    overflowApplied: billPaise > 0,
    overflowSteps: fallbackSteps,
    overflowAmount: fromPaise(fallbackServicePaise),
    overflowRule,
  };
}

export interface WbsedclFormValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  cleaned: {
    consumerId: string;
    installationNo: string;
    erpCustomerId: string;
    billDate: string;
    installmentId: string;
    billAmount: number | null;
  };
}

export function validateWbsedclFormFields(
  formData: Record<string, unknown> | null | undefined,
  requireComplete: boolean
): WbsedclFormValidationResult {
  const safe = formData && typeof formData === 'object' ? formData : {};
  const errors: Record<string, string> = {};

  const rawConsumerId = String(safe.consumerId ?? '').replace(/\s+/g, '');
  if (!rawConsumerId) {
    if (requireComplete) {
      errors.consumerId = 'Consumer ID (9-digit) is required.';
    }
  } else if (!/^\d{9}$/.test(rawConsumerId)) {
    errors.consumerId = 'Consumer ID must be exactly 9 digits.';
  }

  const rawInstallationNo = String(safe.installationNo ?? '').replace(/\s+/g, '');
  const matchesValidConsumerId =
    Boolean(rawInstallationNo) &&
    /^\d{9}$/.test(rawConsumerId) &&
    rawInstallationNo === rawConsumerId;
  if (rawInstallationNo && !/^\d{8}$/.test(rawInstallationNo) && !matchesValidConsumerId) {
    errors.installationNo = 'Installation No must be exactly 8 digits when provided (or leave blank to default to Consumer ID).';
  }
  const effectiveInstallationNo = rawInstallationNo || rawConsumerId;

  const rawErpCustomerId = String(safe.erpCustomerId ?? '').trim().slice(0, 64);

  const rawBillDate = String(safe.billDate ?? '').trim();
  if (!rawBillDate) {
    if (requireComplete) {
      errors.billDate = 'Bill Date is required.';
    }
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(rawBillDate)) {
    errors.billDate = 'Bill Date must be in YYYY-MM-DD format.';
  }

  const rawInstallmentId = String(safe.installmentId ?? '').trim().slice(0, 80);
  if (!rawInstallmentId && requireComplete) {
    errors.installmentId = 'Installment / Bill ID is required.';
  }

  const rawBillAmountStr = String(safe.billAmount ?? '').trim();
  let billAmount: number | null = null;
  if (!rawBillAmountStr) {
    if (requireComplete) {
      errors.billAmount = 'Bill Amount (₹) is required.';
    }
  } else {
    const parsed = Number(rawBillAmountStr);
    if (!Number.isFinite(parsed) || parsed < 0) {
      errors.billAmount = 'Bill Amount (₹) must be a valid non-negative number.';
    } else if (parsed > 10_00_00_000) {
      errors.billAmount = 'Bill Amount (₹) exceeds maximum allowed limit.';
    } else {
      billAmount = fromPaise(toPaise(parsed));
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    cleaned: {
      consumerId: rawConsumerId,
      installationNo: effectiveInstallationNo,
      erpCustomerId: rawErpCustomerId,
      billDate: rawBillDate,
      installmentId: rawInstallmentId,
      billAmount,
    },
  };
}

export function buildWbsedclApplicationSnapshot(params: {
  cleaned: WbsedclFormValidationResult['cleaned'];
  pricing: WbsedclPricingBreakdown;
  locked: boolean;
  receiptNo?: string | null;
  now?: string;
}): WbsedclApplicationSnapshot {
  const now = params.now ?? new Date().toISOString();
  return {
    serviceId: WBSEDCL_SERVICE_ID,
    consumerId: params.cleaned.consumerId,
    ...(params.cleaned.installationNo ? { installationNo: params.cleaned.installationNo } : {}),
    ...(params.cleaned.erpCustomerId ? { erpCustomerId: params.cleaned.erpCustomerId } : {}),
    billDate: params.cleaned.billDate,
    installmentId: params.cleaned.installmentId,
    billAmount: params.pricing.billAmount,
    serviceCharge: params.pricing.serviceCharge,
    receiptCharge: params.pricing.receiptCharge,
    netPayable: params.pricing.netPayable,
    slabId: params.pricing.slabId,
    slabVersion: params.pricing.slabVersion,
    slabConfigVersion: params.pricing.slabConfigVersion,
    effectiveDate: params.pricing.effectiveDate,
    overflowApplied: params.pricing.overflowApplied,
    overflowSteps: params.pricing.overflowSteps,
    overflowAmount: params.pricing.overflowAmount,
    overflowRule: { ...params.pricing.overflowRule },
    locked: params.locked,
    lockedAt: params.locked ? now : null,
    receiptNo: params.receiptNo ?? null,
    computedAt: now,
  };
}
