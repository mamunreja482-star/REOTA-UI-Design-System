import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, Plus, RefreshCw, Trash2, UserPlus, WifiOff, Zap } from 'lucide-react';
import {
  DynamicFormFieldDef,
  ErpApplicationItem,
  ErpCustomerItem,
  ErpServiceItem,
  UserProfile,
} from '../../modules/types';
import {
  FARMER_ID_AUTO_FILL_KEYS,
  FARMER_ID_SERVICE_ID,
  isFarmerIdFieldReadOnly,
  isFarmerIdService,
  isFarmerLandFieldKey,
  isValidJlNoValue,
  isValidKhatianValue,
  normalizeCustomerMaskedAadhaar,
  resolveFieldColSpan,
  resolveFarmerIdCustomerAutoFillValue,
  shouldShowFarmerLandDetails,
} from '../../../shared/farmerFormHelpers';
import { FarmerLandDetailsSection } from '../../components/FarmerLandDetailsSection';
import { dedupeServicesByNormalizedName } from '../../../shared/serviceDedupe';
import {
  DiscountType,
  StrictBillingResult,
  fromPaise,
  toPaise,
  validateAndCalculateBillingPaise,
} from '../../../shared/billingDiscount';
import {
  addKolkataDays,
  getKolkataDateStr,
  isValidIsoDateStr,
} from '../../../shared/paymentRecovery';
import type { WholesaleShop } from '../../../shared/cscTypes';
import { erpApi } from '../../services/erpApi';
import { cscApi, PvcLinesQuoteResult } from '../../services/cscApi';
import {
  WBSEDCL_DEFAULT_BILL_DATE,
  WBSEDCL_PAYMENT_FIELD_KEYS,
  WBSEDCL_SERVICE_ID,
  applyWbsedclPaymentDefaults,
  computeWbsedclPricing,
  createDefaultWbsedclSlabConfig,
  isWbsedclService,
  validateWbsedclFormFields,
  type WbsedclSlabConfig,
} from '../../../shared/wbsedclConfig';
import { WbsedclPaymentFieldsSection } from '../../components/WbsedclPaymentFieldsSection';
import { loadCachedWbsedclConfig, wbsedclApi } from '../../services/wbsedclApi';
import {
  enqueueApplicationSubmission,
  isOfflineOrTransientSyncError,
  loadApplicationSyncQueue,
  removeQueuedApplicationSubmission,
  replayApplicationSyncQueue,
  type QueuedApplicationSubmission,
} from '../../services/wbsedclSyncQueue';
import { SecurityApiError, securityRequest } from '../../services/securityApi';
import { useCompanyBranding } from '../../services/companyBranding';
import { saveRuntimeSnapshotNow } from '../../services/runtimeSync';
import {
  saveNewCustomerToFirestore,
  subscribeCustomersFromFirestore,
} from '../../services/customerFirestore';
import {
  saveApplicationToFirestore,
  savePaymentToFirestore,
} from '../../services/erpFirestore';
import { subscribeServicesModuleRealtime } from '../../services/servicesRealtime';
import { useCloudSync } from '../../services/cloudSync';
import { Button } from '../../components/Button';
import { MobileNumberInput } from '../../components/MobileNumberInput';
import { formatCurrency } from '../../services/apiClient';
import { formatIndianMobile } from '../../services/formatters';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import {
  loadCachedCustomers,
  reconcileTombstonesFromServer,
  upsertCachedCustomer,
  upsertCachedCustomers,
} from '../../services/customerLocalCache';
import { clearFormDraft, loadFormDraft, saveFormDraft } from '../../utils/formDraftStorage';

export function buildCustomerServiceNotesSummary(customer: ErpCustomerItem): string {
  const parts: string[] = [];
  if (customer.customerId) {
    parts.push(`Customer ID: ${customer.customerId}`);
  }

  const addressSegments: string[] = [];
  const primaryAddr = String(customer.presentAddress || customer.village || '').trim();
  if (primaryAddr) addressSegments.push(primaryAddr);
  const district = String(customer.district || '').trim();
  if (district && !primaryAddr.toLowerCase().includes(district.toLowerCase())) {
    addressSegments.push(district);
  }
  const pinCode = String(customer.pinCode || '').trim();
  if (pinCode && !primaryAddr.includes(pinCode)) {
    addressSegments.push(pinCode);
  }
  if (addressSegments.length > 0) {
    parts.push(`Address: ${addressSegments.join(', ')}`);
  }

  const latestNote = Array.isArray(customer.notesAndFollowUps)
    ? customer.notesAndFollowUps.find((n) => String(n?.text || '').trim().length > 0)?.text?.trim()
    : '';
  if (latestNote) {
    parts.push(`Notes: ${latestNote}`);
  }

  return parts.join(' | ');
}

export function resolveAutoPopulatedFieldValue(
  field: DynamicFormFieldDef,
  customer: ErpCustomerItem,
  options?: { serviceId?: string | null }
): unknown {
  if (isFarmerIdService(options?.serviceId)) {
    return resolveFarmerIdCustomerAutoFillValue(field.fieldKey, customer);
  }

  const key = String(field.fieldKey || '').trim().toLowerCase();
  const label = String(field.label || '').trim().toLowerCase();

  if (
    key === 'applicant_name' ||
    key === 'customer_name' ||
    key === 'full_name' ||
    /^(applicant|customer|full)[\s_-]*name$/i.test(label) ||
    /applicant.*name/i.test(key)
  ) {
    return String(customer.fullName || customer.name || '').trim();
  }

  if (
    field.fieldType === 'mobile' ||
    key === 'applicant_mobile' ||
    key === 'mobile' ||
    key === 'phone' ||
    key === 'mobile_number' ||
    /mobile|phone/i.test(key) ||
    /mobile|phone/i.test(label)
  ) {
    return String(customer.mobile || customer.phone || customer.whatsapp || '').trim();
  }

  if (
    key === 'service_notes' ||
    key === 'service_request_notes' ||
    key === 'request_notes' ||
    key === 'notes' ||
    key === 'details' ||
    key === 'remarks' ||
    /service.*(note|detail)|request.*(note|detail)/i.test(label)
  ) {
    return buildCustomerServiceNotesSummary(customer);
  }

  if (key === 'village_mouza_block') {
    const combined = [customer.village, customer.blockMunicipality].filter(Boolean).join(', ');
    return combined || String(customer.presentAddress || '').trim();
  }

  if (field.fieldType === 'address' || key === 'address' || key === 'present_address') {
    return String(customer.presentAddress || customer.village || '').trim();
  }

  if (field.fieldType === 'email' || key === 'email') {
    return String(customer.email || '').trim();
  }

  if (key === 'dob' || /date\s*of\s*birth|\bdob\b/i.test(label)) {
    return String(customer.dob || '').trim();
  }

  if (/father|husband|guardian/i.test(key) || /father|husband|guardian/i.test(label)) {
    return String(customer.fatherOrHusbandName || '').trim();
  }

  if (field.fieldType === 'aadhaar' || key === 'aadhaar_number') {
    const masked = normalizeCustomerMaskedAadhaar(customer.aadhaarMasked, customer.aadhaar);
    return masked || undefined;
  }

  return undefined;
}

export function computeFormDataForSelection(params: {
  fields: DynamicFormFieldDef[];
  customer: ErpCustomerItem | null;
  prevFormData: Record<string, unknown>;
  isServiceChange: boolean;
  isCustomerChange: boolean;
  manuallyEditedKeys: Set<string>;
  serviceId?: string | null;
}): Record<string, unknown> {
  const { fields, customer, prevFormData, isServiceChange, isCustomerChange, manuallyEditedKeys, serviceId } = params;
  const next: Record<string, unknown> = isServiceChange ? {} : { ...prevFormData };
  const farmerIdMode = isFarmerIdService(serviceId);

  for (const f of fields) {
    const baseDefault =
      f.fieldType === 'checkbox'
        ? false
        : f.fieldType === 'multi_select'
          ? []
          : f.defaultValue ?? '';

    const customerAutoVal = customer ? resolveAutoPopulatedFieldValue(f, customer, { serviceId }) : undefined;

    if (isServiceChange) {
      next[f.fieldKey] = customerAutoVal !== undefined ? customerAutoVal : baseDefault;
      continue;
    }

    if (isCustomerChange) {
      if (farmerIdMode && f.fieldKey === 'service_notes') {
        continue;
      }
      if (customer && customerAutoVal !== undefined) {
        next[f.fieldKey] = customerAutoVal;
      } else if (!customer && farmerIdMode && FARMER_ID_AUTO_FILL_KEYS.has(f.fieldKey)) {
        next[f.fieldKey] = baseDefault;
      } else if (!customer && customerAutoVal === undefined) {
        // Check if this field is a customer-mapped key even when customer is deselected
        const dummyCustomer: ErpCustomerItem = {
          id: 0,
          customerId: '',
          fullName: '',
          fatherOrHusbandName: '',
          dob: '',
          gender: 'Male',
          mobile: '',
          whatsapp: '',
          email: '',
          village: '',
          postOffice: '',
          policeStation: '',
          district: '',
          pinCode: '',
          presentAddress: '',
          permanentAddress: '',
          sameAsPresent: true,
          segment: 'Regular',
          crmTag: '',
          status: 'Active',
          verificationStatus: '',
          mobileOtpVerifiedAt: null,
          consents: [],
          consentHistory: [],
          contactHistory: [],
          notesAndFollowUps: [],
          deletedAt: null,
          createdAt: '',
        };
        if (resolveAutoPopulatedFieldValue(f, dummyCustomer, { serviceId }) !== undefined) {
          next[f.fieldKey] = baseDefault;
        }
      }
      continue;
    }

    // Same customer & same service (e.g. background Firestore refresh):
    // Always keep auto-filled Farmer ID fields synchronized; otherwise only fill unset unedited fields.
    if (farmerIdMode && FARMER_ID_AUTO_FILL_KEYS.has(f.fieldKey) && customer && customerAutoVal !== undefined) {
      if (String(customerAutoVal).trim() !== '') {
        next[f.fieldKey] = customerAutoVal;
        continue;
      }
    }

    const existingVal = next[f.fieldKey];
    const isEmpty =
      existingVal === undefined ||
      existingVal === null ||
      (typeof existingVal === 'string' && existingVal.trim() === '');
    if (customer && customerAutoVal !== undefined && isEmpty && !manuallyEditedKeys.has(f.fieldKey)) {
      next[f.fieldKey] = customerAutoVal;
    } else if (existingVal === undefined) {
      next[f.fieldKey] = baseDefault;
    }
  }

  return next;
}

export interface CustomerSubmitDiagnostic {
  valid: boolean;
  errorCode?: 'NO_CUSTOMER_ID' | 'NOT_FOUND' | 'INACTIVE' | 'ARCHIVED' | 'INVALID';
  reason?: string;
}

export function isCustomerStatusActive(status?: string | null): boolean {
  const normalized = String(status ?? '').trim().toLowerCase();
  // Preserve existing behavior where missing/blank status defaults to active, and match 'Active'/'active'/'ACTIVE'
  return normalized === '' || normalized === 'active';
}

export function diagnoseCustomerSelectionForSubmit(params: {
  selectedCustomerId?: string | null;
  customers: ErpCustomerItem[];
  selectedCustomer?: ErpCustomerItem | null;
}): CustomerSubmitDiagnostic {
  const cleanId = String(params.selectedCustomerId ?? '').trim();
  if (!cleanId) {
    return {
      valid: false,
      errorCode: 'NO_CUSTOMER_ID',
      reason: 'No Customer ID is bound. Select an active Customer or use Quick Register.',
    };
  }
  const resolved =
    params.selectedCustomer ??
    params.customers.find(
      (c) => c.customerId === cleanId || c.customerId.toUpperCase() === cleanId.toUpperCase()
    ) ??
    null;
  if (!resolved) {
    return {
      valid: false,
      errorCode: 'NOT_FOUND',
      reason: `Customer record (${cleanId}) was not found. Refresh or select an active Customer.`,
    };
  }
  if (!resolved.customerId || String(resolved.customerId).trim() === '') {
    return {
      valid: false,
      errorCode: 'INVALID',
      reason: 'Customer selection is invalid (missing Customer ID).',
    };
  }
  if (resolved.deletedAt || resolved.isArchived) {
    return {
      valid: false,
      errorCode: 'ARCHIVED',
      reason: `Customer ${resolved.customerId} is archived or deleted and cannot submit applications.`,
    };
  }
  if (!isCustomerStatusActive(resolved.status)) {
    return {
      valid: false,
      errorCode: 'INACTIVE',
      reason: `Customer status is inactive (${resolved.status}). Activate the customer before creating an application.`,
    };
  }
  return { valid: true };
}

export function isPvcServiceItem(service?: Partial<ErpServiceItem> | null): boolean {
  if (!service) return false;
  if (service.pvcCardTypeId && String(service.pvcCardTypeId).trim() !== '') {
    return true;
  }
  return String(service.subcategoryName || '').trim().toLowerCase() === 'pvc card types';
}

export interface SelectedServiceLineDraft {
  rowId: string;
  serviceId: string;
  quantity: number;
  unitCharge: number | null;
  manualRateEdited?: boolean;
}

export interface ResolvedSelectedServiceLine {
  rowId: string;
  service: ErpServiceItem;
  quantity: number;
  unitCharge: number;
  lineTotal: number;
}

export function resolveCatalogServiceRate(
  service?: Partial<ErpServiceItem> | null,
  rateOverride?: number
): number {
  const roundAmt = (val: number) => Math.round(Math.max(0, val) * 100) / 100;
  if (service) {
    const candidates = [
      Number(service.totalCustomerCharge),
      Number(service.customerCharge),
      Number(service.serviceCharge || 0) +
        Number(service.govtFee || 0) +
        Number(service.additionalCharges || 0),
    ];
    for (const candidate of candidates) {
      if (Number.isFinite(candidate) && candidate > 0) {
        return roundAmt(candidate);
      }
    }
  }
  if (typeof rateOverride === 'number' && Number.isFinite(rateOverride) && rateOverride > 0) {
    return roundAmt(rateOverride);
  }
  return 0;
}

export function mergeWizardServiceCatalog(
  prev: ErpServiceItem[],
  incoming: ErpServiceItem[],
  rateByCode?: Map<string, number>
): ErpServiceItem[] {
  const byId = new Map<string, ErpServiceItem>();

  const applyFallbackRate = (svc: ErpServiceItem): ErpServiceItem => {
    const codeKey = String(svc.serviceCode || svc.serviceId || '').trim().toUpperCase();
    const fallbackRate = codeKey ? rateByCode?.get(codeKey) : undefined;
    const directRate = resolveCatalogServiceRate(svc);
    if (directRate > 0) {
      return svc.customerCharge === directRate && svc.totalCustomerCharge === directRate
        ? svc
        : {
            ...svc,
            totalCustomerCharge: directRate,
            customerCharge: directRate,
          };
    }
    if (typeof fallbackRate === 'number' && Number.isFinite(fallbackRate) && fallbackRate > 0) {
      const rounded = Math.round(fallbackRate * 100) / 100;
      return {
        ...svc,
        serviceCharge: svc.serviceCharge > 0 ? svc.serviceCharge : rounded,
        totalCustomerCharge: rounded,
        customerCharge: rounded,
        profitAmount:
          svc.serviceCost > 0 ? Math.round((rounded - svc.serviceCost) * 100) / 100 : rounded,
      };
    }
    return svc;
  };

  for (const s of prev) {
    byId.set(s.serviceId, applyFallbackRate(s));
  }

  for (const rawInc of incoming) {
    const inc = applyFallbackRate(rawInc);
    const existing = byId.get(inc.serviceId);
    if (!existing) {
      byId.set(inc.serviceId, inc);
      continue;
    }
    const existingRate = resolveCatalogServiceRate(existing);
    const incRate = resolveCatalogServiceRate(inc);
    const existingTs = Date.parse(String(existing.updatedAt || existing.createdAt || '')) || 0;
    const incTs = Date.parse(String(inc.updatedAt || inc.createdAt || '')) || 0;

    // Never allow a cold-start SYSTEM 0-rate seed to wipe out a configured non-zero catalog rate
    if (existingRate > 0 && incRate === 0 && (inc.createdBy === 'SYSTEM' || incTs <= existingTs)) {
      byId.set(inc.serviceId, {
        ...inc,
        serviceCharge: existing.serviceCharge,
        serviceCost: existing.serviceCost,
        govtFee: existing.govtFee,
        additionalCharges: existing.additionalCharges,
        totalCustomerCharge: existing.totalCustomerCharge,
        customerCharge: existing.customerCharge,
        profitAmount: existing.profitAmount,
      });
      continue;
    }

    if (incRate > 0 && existingRate === 0) {
      byId.set(inc.serviceId, inc);
      continue;
    }

    byId.set(inc.serviceId, incTs >= existingTs ? inc : existing);
  }

  return dedupeServicesByNormalizedName(Array.from(byId.values())).masters;
}

export function mergeActiveFormFieldsForServices(
  selectedServices: Array<{ service: ErpServiceItem; quantity: number; unitCharge?: number }>
): DynamicFormFieldDef[] {
  const fieldByKey = new Map<string, DynamicFormFieldDef>();
  for (const { service } of selectedServices) {
    const ver =
      service.formVersions.find((v) => v.versionNo === service.currentFormVersion) ??
      service.formVersions[service.formVersions.length - 1];
    const enabledFields = (ver?.fields ?? []).filter((f) => f.enabled);
    for (const f of enabledFields) {
      if (!fieldByKey.has(f.fieldKey)) {
        fieldByKey.set(f.fieldKey, f);
      }
    }
  }
  return Array.from(fieldByKey.values()).sort((a, b) => a.displayOrder - b.displayOrder);
}

export function computeCombinedServiceTotal(
  selectedServices: Array<{ service: ErpServiceItem; quantity: number; unitCharge?: number }>
): number {
  const sum = selectedServices.reduce((acc, item) => {
    const rate =
      item.unitCharge !== undefined && item.unitCharge !== null && Number.isFinite(item.unitCharge)
        ? Math.max(0, Number(item.unitCharge))
        : resolveCatalogServiceRate(item.service);
    return acc + rate * Math.max(1, item.quantity || 1);
  }, 0);
  return Math.round(sum * 100) / 100;
}

interface ApplicationCreateWizardProps {
  currentUser: UserProfile;
  initialCustomerId?: string | null;
  initialServiceId?: string | null;
  onCreated: (app: ErpApplicationItem) => void;
  onCancel: () => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const ApplicationCreateWizard: React.FC<ApplicationCreateWizardProps> = ({
  currentUser,
  initialCustomerId,
  initialServiceId,
  onCreated,
  onCancel,
  onShowToast,
}) => {
  const wizardDraftKey = `app_create_wizard_${currentUser.userId || 'anon'}`;
  type WizardDraftState = {
    workflowMode?: 'CUSTOMER_FIRST' | 'SERVICE_FIRST';
    selectedCustomerId?: string;
    selectedServiceLines?: SelectedServiceLineDraft[];
    formData?: Record<string, unknown>;
    manuallyEditedKeys?: string[];
    paymentAmountInput?: string;
    paymentAmountTouched?: boolean;
    lastNetPayable?: number;
    discountType?: DiscountType;
    discountInput?: string;
    discountReason?: string;
    paymentMethod?: 'Cash' | 'UPI' | 'Card';
    upiReference?: string;
    promisedPaymentDate?: string;
    promiseQuickDays?: number | null;
    customPromiseDaysInput?: string;
    syncNextFollowUp?: boolean;
    nextFollowUpDate?: string;
    promiseNotes?: string;
    selectedWholesaleShopId?: string;
    duplicateOverrideReason?: string;
    lastServiceKey?: string;
    lastCustomerId?: string;
  };
  const initialDraftRef = useRef<WizardDraftState | null | undefined>(undefined);
  if (initialDraftRef.current === undefined) {
    initialDraftRef.current = loadFormDraft<WizardDraftState>(wizardDraftKey);
  }
  const restoredDraft = initialDraftRef.current;

  const [workflowMode, setWorkflowMode] = useState<'CUSTOMER_FIRST' | 'SERVICE_FIRST'>(() =>
    initialServiceId && !initialCustomerId
      ? 'SERVICE_FIRST'
      : restoredDraft?.workflowMode || 'CUSTOMER_FIRST'
  );
  const [customers, setCustomers] = useState<ErpCustomerItem[]>(() =>
    loadCachedCustomers().filter((c) => !c.deletedAt && !c.isArchived)
  );
  const [services, setServices] = useState<ErpServiceItem[]>([]);
  const [serviceRateByCode, setServiceRateByCode] = useState<Map<string, number>>(() => new Map());
  const serviceRateByCodeRef = useRef<Map<string, number>>(new Map());
  const [selectedCustomerId, setSelectedCustomerId] = useState(
    () => initialCustomerId || restoredDraft?.selectedCustomerId || ''
  );
  const [selectedServiceLines, setSelectedServiceLines] = useState<SelectedServiceLineDraft[]>(() => {
    if (
      !initialServiceId &&
      Array.isArray(restoredDraft?.selectedServiceLines) &&
      restoredDraft.selectedServiceLines.length > 0
    ) {
      return restoredDraft.selectedServiceLines;
    }
    return [
      {
        rowId: 'service-row-1',
        serviceId: initialServiceId || '',
        quantity: 1,
        unitCharge: null,
        manualRateEdited: false,
      },
    ];
  });
  const [customerSearch, setCustomerSearch] = useState('');
  const [serviceSearch, setServiceSearch] = useState('');

  // Inline registration in Service-First or Customer-First workflow
  const [inlineCustOpen, setInlineCustOpen] = useState(false);
  const [inlineCust, setInlineCust] = useState({ fullName: '', mobile: '', village: '', country: 'India' });
  const [inlineCreating, setInlineCreating] = useState(false);

  // Dynamic form values
  const [formData, setFormData] = useState<Record<string, unknown>>(() =>
    restoredDraft?.formData && typeof restoredDraft.formData === 'object' ? restoredDraft.formData : {}
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [duplicateWarning, setDuplicateWarning] = useState<
    Array<{ applicationNo: string; status: string }>
  >([]);
  const [duplicateOverrideReason, setDuplicateOverrideReason] = useState(
    () => restoredDraft?.duplicateOverrideReason || ''
  );
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>(
    () => restoredDraft?.paymentAmountInput ?? '0'
  );
  const [discountType, setDiscountType] = useState<DiscountType>(
    () => restoredDraft?.discountType || 'FLAT'
  );
  const [discountInput, setDiscountInput] = useState<string>(
    () => restoredDraft?.discountInput ?? '0'
  );
  const [discountReason, setDiscountReason] = useState<string>(
    () => restoredDraft?.discountReason ?? ''
  );
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'UPI' | 'Card'>(
    () => restoredDraft?.paymentMethod || 'Cash'
  );
  const [upiReference, setUpiReference] = useState(() => restoredDraft?.upiReference || '');
  const [promisedPaymentDate, setPromisedPaymentDate] = useState<string>(
    () => restoredDraft?.promisedPaymentDate || ''
  );
  const [promiseQuickDays, setPromiseQuickDays] = useState<number | null>(
    () => restoredDraft?.promiseQuickDays ?? null
  );
  const [customPromiseDaysInput, setCustomPromiseDaysInput] = useState<string>(
    () => restoredDraft?.customPromiseDaysInput || ''
  );
  const [syncNextFollowUp, setSyncNextFollowUp] = useState<boolean>(
    () => restoredDraft?.syncNextFollowUp ?? true
  );
  const [nextFollowUpDate, setNextFollowUpDate] = useState<string>(
    () => restoredDraft?.nextFollowUpDate || ''
  );
  const [promiseNotes, setPromiseNotes] = useState<string>(() => restoredDraft?.promiseNotes || '');
  const [submitting, setSubmitting] = useState(false);

  // Server-authoritative PVC combined-quantity pricing & approved wholesale shop state
  const [approvedWholesaleShops, setApprovedWholesaleShops] = useState<WholesaleShop[]>([]);
  const [selectedWholesaleShopId, setSelectedWholesaleShopId] = useState<string>(
    () => restoredDraft?.selectedWholesaleShopId || ''
  );
  const [pvcQuoteData, setPvcQuoteData] = useState<PvcLinesQuoteResult | null>(null);
  const [pvcQuoteLoading, setPvcQuoteLoading] = useState(false);
  const [pvcQuoteError, setPvcQuoteError] = useState<string | null>(null);
  const pvcQuoteSeqRef = useRef<number>(0);

  const lastServiceKeyRef = useRef<string>(
    !initialServiceId ? restoredDraft?.lastServiceKey || '' : ''
  );
  const lastCustomerIdRef = useRef<string>(
    !initialCustomerId ? restoredDraft?.lastCustomerId || '' : ''
  );
  const lastNetPayableRef = useRef<number>(restoredDraft?.lastNetPayable ?? -1);
  const paymentAmountTouchedRef = useRef<boolean>(Boolean(restoredDraft?.paymentAmountTouched));
  const submitAttemptKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const manuallyEditedKeysRef = useRef<Set<string>>(
    new Set(Array.isArray(restoredDraft?.manuallyEditedKeys) ? restoredDraft.manuallyEditedKeys : [])
  );
  const nextRowSeqRef = useRef<number>(
    Math.max(2, (restoredDraft?.selectedServiceLines?.length ?? 1) + 1)
  );
  const rowSelectRefs = useRef<Record<string, HTMLSelectElement | null>>({});
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;

  const cloudSync = useCloudSync();
  const { maxDiscountPercent } = useCompanyBranding();

  useEffect(() => {
    if (initialCustomerId) {
      setSelectedCustomerId(initialCustomerId);
    }
  }, [initialCustomerId]);

  useEffect(() => {
    if (initialServiceId) {
      setSelectedServiceLines((prev) => {
        if (prev.some((l) => l.serviceId === initialServiceId)) return prev;
        if (prev.length === 1 && !prev[0].serviceId) {
          return [{ ...prev[0], serviceId: initialServiceId, quantity: 1, unitCharge: null }];
        }
        const rowId = `service-row-${nextRowSeqRef.current++}`;
        return [{ rowId, serviceId: initialServiceId, quantity: 1, unitCharge: null }, ...prev];
      });
    }
  }, [initialServiceId]);

  useEffect(() => {
    const onCustomerCreated = (evt: Event) => {
      const detail = (evt as CustomEvent<ErpCustomerItem>).detail;
      if (!detail?.customerId || detail.deletedAt || detail.isArchived) return;
      setCustomers((prev) => [detail, ...prev.filter((c) => c.customerId !== detail.customerId)]);
    };
    window.addEventListener('mun:customer-created', onCustomerCreated);
    return () => window.removeEventListener('mun:customer-created', onCustomerCreated);
  }, []);

  useEffect(() => {
    Promise.all([
      erpApi.listCustomers({ compact: true, includeDeleted: false }),
      erpApi.listServices(),
      erpApi.getTombstones().catch(() => ({ data: { deletedCustomerIds: [] as string[] } })),
      securityRequest<{
        rates: Array<{ serviceCode: string; customerCharge: number; status?: string }>;
      }>('/api/service-rates').catch(() => null),
    ])
      .then(([cRes, sRes, tRes, ratesRes]) => {
        const tombstones = new Set(
          reconcileTombstonesFromServer(tRes.data?.deletedCustomerIds ?? [])
        );
        const combined = upsertCachedCustomers(cRes.data, {
          deletedIds: Array.from(tombstones),
        });
        setCustomers((prev) => {
          const byId = new Map<string, ErpCustomerItem>();
          for (const c of prev) {
            if (!tombstones.has(c.customerId) && !c.deletedAt && !c.isArchived) {
              byId.set(c.customerId, c);
            }
          }
          for (const c of combined) {
            if (!tombstones.has(c.customerId) && !c.deletedAt && !c.isArchived) {
              byId.set(c.customerId, c);
            }
          }
          return Array.from(byId.values());
        });

        const nextRateMap = new Map<string, number>();
        for (const r of ratesRes?.data?.rates ?? []) {
          const charge = Number(r?.customerCharge || 0);
          if (r?.serviceCode && Number.isFinite(charge) && charge > 0 && r.status !== 'inactive') {
            nextRateMap.set(String(r.serviceCode).trim().toUpperCase(), charge);
          }
        }
        serviceRateByCodeRef.current = nextRateMap;
        setServiceRateByCode(nextRateMap);

        setServices((prev) =>
          mergeWizardServiceCatalog(
            prev,
            sRes.data.filter((x) => x.status === 'Active' && x.availability === 'Available'),
            nextRateMap
          )
        );
      })
      .catch((err) =>
        onShowToastRef.current('error', 'Failed to load wizard data', extractFriendlyErrorMessage(err))
      );

    const refreshShops = () => {
      cscApi
        .getApprovedWholesaleShops()
        .then((res) => {
          const filtered = (res.data || []).filter(
            (s) => s.active && (s.approvalStatus || 'Approved') === 'Approved'
          );
          setApprovedWholesaleShops(filtered);
        })
        .catch(() => setApprovedWholesaleShops([]));
    };
    refreshShops();
    window.addEventListener('mun:wholesale-shops-changed', refreshShops);
    return () => window.removeEventListener('mun:wholesale-shops-changed', refreshShops);
  }, []);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    if (!activeSessionUid) return;
    const accessOpts = {
      role: currentUser.role,
      status: currentUser.status,
      uid: activeSessionUid,
    };
    const unsubCust = subscribeCustomersFromFirestore(
      (docs) => {
        setCustomers((prev) => {
          const byId = new Map<string, ErpCustomerItem>();
          for (const c of prev) byId.set(c.customerId, c);
          for (const c of docs.filter((x) => !x.deletedAt && !x.isArchived)) byId.set(c.customerId, c);
          return Array.from(byId.values());
        });
      },
      undefined,
      accessOpts
    );
    const unsubSvc = subscribeServicesModuleRealtime({
      onCategories: () => {},
      onSubcategories: () => {},
      onServices: (docs) => {
        setServices((prev) =>
          mergeWizardServiceCatalog(
            prev,
            docs.filter((x) => !x.deletedAt && x.status === 'Active' && x.availability === 'Available'),
            serviceRateByCodeRef.current
          )
        );
      },
      accessOptions: accessOpts,
    });
    return () => {
      unsubCust();
      unsubSvc();
    };
  }, [activeSessionUid, currentUser.role, currentUser.status]);

  // Keep non-manually-edited non-PVC service rows automatically populated with the latest configured catalog rate
  useEffect(() => {
    if (services.length === 0) return;
    setSelectedServiceLines((prev) => {
      let changed = false;
      const next = prev.map((line) => {
        if (!line.serviceId || line.manualRateEdited) return line;
        const svc = services.find((s) => s.serviceId === line.serviceId);
        if (!svc || isPvcServiceItem(svc)) return line;
        const catalogRate = resolveCatalogServiceRate(
          svc,
          serviceRateByCode.get(String(svc.serviceCode || '').trim().toUpperCase())
        );
        if (line.unitCharge === null || (catalogRate > 0 && line.unitCharge !== catalogRate)) {
          changed = true;
          return { ...line, unitCharge: catalogRate };
        }
        return line;
      });
      return changed ? next : prev;
    });
  }, [services, serviceRateByCode]);

  const selectedCustomer = useMemo(() => {
    const cleanId = selectedCustomerId.trim();
    if (!cleanId) return null;
    return (
      customers.find((c) => c.customerId === cleanId) ||
      customers.find((c) => c.customerId.toUpperCase() === cleanId.toUpperCase()) ||
      null
    );
  }, [customers, selectedCustomerId]);

  const pvcQuoteInputLines = useMemo(() => {
    const items: Array<{ serviceId: string; quantity: number }> = [];
    for (const line of selectedServiceLines) {
      if (!line.serviceId) continue;
      const svc = services.find((s) => s.serviceId === line.serviceId);
      if (!svc || !isPvcServiceItem(svc)) continue;
      const qty = Math.max(1, Math.min(9999, Math.round(Number(line.quantity || 1))));
      items.push({ serviceId: svc.serviceId, quantity: qty });
    }
    return items;
  }, [selectedServiceLines, services]);

  const isWholesaleCustomer = selectedCustomer?.customerType === 'Wholesale';
  const hasPvcSelected = pvcQuoteInputLines.length > 0;
  const totalPvcCards = useMemo(
    () => pvcQuoteInputLines.reduce((acc, item) => acc + item.quantity, 0),
    [pvcQuoteInputLines]
  );

  useEffect(() => {
    if (!hasPvcSelected || !isWholesaleCustomer) return;
    if (selectedWholesaleShopId) return;
    if (
      selectedCustomer?.wholesaleShopId &&
      approvedWholesaleShops.some((s) => s.id === selectedCustomer.wholesaleShopId)
    ) {
      setSelectedWholesaleShopId(selectedCustomer.wholesaleShopId);
    }
  }, [hasPvcSelected, isWholesaleCustomer, selectedCustomer?.wholesaleShopId, approvedWholesaleShops, selectedWholesaleShopId]);

  useEffect(() => {
    if (!hasPvcSelected) {
      pvcQuoteSeqRef.current += 1;
      if (selectedWholesaleShopId) {
        setSelectedWholesaleShopId('');
      }
      setPvcQuoteData(null);
      setPvcQuoteError(null);
      setPvcQuoteLoading(false);
      return;
    }

    const seq = ++pvcQuoteSeqRef.current;
    setPvcQuoteLoading(true);
    setPvcQuoteError(null);

    const timer = setTimeout(() => {
      cscApi
        .quotePvcLines({
          customerId: selectedCustomerId || undefined,
          lines: pvcQuoteInputLines,
          shopId: selectedWholesaleShopId || undefined,
        })
        .then((res) => {
          if (seq !== pvcQuoteSeqRef.current) return;
          setPvcQuoteData(res.data);
          setPvcQuoteError(null);
          setPvcQuoteLoading(false);
        })
        .catch((err) => {
          if (seq !== pvcQuoteSeqRef.current) return;
          const rawMsg = extractFriendlyErrorMessage(err, 'Unable to calculate PVC price.');
          const isMissingSlab = /no matching.*slab|no pvc rate slab/i.test(rawMsg);
          setPvcQuoteData(null);
          setPvcQuoteError(
            isMissingSlab
              ? `No PVC rate slab is configured for ${totalPvcCards} cards. Please ask the admin.`
              : rawMsg
          );
          setPvcQuoteLoading(false);
        });
    }, 300);

    return () => {
      clearTimeout(timer);
    };
  }, [hasPvcSelected, pvcQuoteInputLines, totalPvcCards, selectedWholesaleShopId, selectedCustomerId]);

  const selectedServicesList = useMemo<ResolvedSelectedServiceLine[]>(
    () =>
      selectedServiceLines
        .map((line) => {
          if (!line.serviceId) return null;
          const service = services.find((s) => s.serviceId === line.serviceId);
          if (!service) return null;
          const isPvc = isPvcServiceItem(service);
          if (isPvc) {
            const quantity = Math.max(1, Math.min(9999, Math.round(Number(line.quantity || 1))));
            const quotedLine = pvcQuoteData?.hasPvcLines
              ? pvcQuoteData.lines.find((q) => q.serviceId === service.serviceId)
              : undefined;
            const unitCharge =
              !pvcQuoteError && pvcQuoteData?.hasPvcLines
                ? Number(quotedLine?.unitCharge ?? pvcQuoteData.appliedRatePerCard ?? 0)
                : 0;
            return {
              rowId: line.rowId,
              service,
              quantity,
              unitCharge,
              lineTotal: Math.round(unitCharge * quantity * 100) / 100,
            };
          }
          const catalogRate = resolveCatalogServiceRate(
            service,
            serviceRateByCode.get(String(service.serviceCode || '').trim().toUpperCase())
          );
          const unitCharge = catalogRate;
          const quantity = Math.max(1, Math.min(99, Math.round(Number(line.quantity || 1))));
          return {
            rowId: line.rowId,
            service,
            quantity,
            unitCharge,
            lineTotal: Math.round(unitCharge * quantity * 100) / 100,
          };
        })
        .filter((item): item is ResolvedSelectedServiceLine => Boolean(item)),
    [services, selectedServiceLines, serviceRateByCode, pvcQuoteData, pvcQuoteError]
  );

  const primaryService = selectedServicesList[0]?.service ?? null;

  const hasWbsedclSelected = useMemo(
    () => selectedServicesList.some((item) => isWbsedclService(item.service.serviceId)),
    [selectedServicesList]
  );
  const [wbsedclConfig, setWbsedclConfig] = useState<WbsedclSlabConfig>(
    () => loadCachedWbsedclConfig() ?? createDefaultWbsedclSlabConfig()
  );
  const [wbsedclConfigSource, setWbsedclConfigSource] = useState<'live' | 'cached' | 'default'>(
    () => (loadCachedWbsedclConfig() ? 'cached' : 'default')
  );
  const [syncQueue, setSyncQueue] = useState<QueuedApplicationSubmission[]>(() =>
    loadApplicationSyncQueue()
  );
  const [syncingQueue, setSyncingQueue] = useState(false);

  const loadWbsedclConfig = useCallback(async () => {
    try {
      const res = await wbsedclApi.getConfig();
      if (res?.data?.config) {
        setWbsedclConfig({
          ...res.data.config,
          history: res.data.history || [],
        });
        setWbsedclConfigSource('live');
      }
    } catch {
      const cached = loadCachedWbsedclConfig();
      if (cached) {
        setWbsedclConfig(cached);
        setWbsedclConfigSource('cached');
      }
    }
  }, []);

  useEffect(() => {
    if (!hasWbsedclSelected) return;
    loadWbsedclConfig();
  }, [hasWbsedclSelected, loadWbsedclConfig]);

  const flushSyncQueue = useCallback(async (silent = false) => {
    const pending = loadApplicationSyncQueue();
    if (pending.length === 0) {
      setSyncQueue([]);
      return;
    }
    setSyncingQueue(true);
    try {
      const result = await replayApplicationSyncQueue(async (item) => {
        const res = await erpApi.createApplication(item.payload, {
          idempotencyKey: item.idempotencyKey,
        });
        const savedApp = await saveApplicationToFirestore(res.data, {
          isExplicitCreate: true,
        });
        for (const pay of savedApp.payments || []) {
          await savePaymentToFirestore({ ...pay, applicationNo: savedApp.applicationNo }, savedApp);
        }
        return savedApp;
      });
      setSyncQueue(result.remaining);
      if (result.synced.length > 0 && !silent) {
        onShowToast(
          'success',
          `Synced ${result.synced.length} Queued Application${result.synced.length > 1 ? 's' : ''}`,
          result.synced.map((a) => a.applicationNo).join(', ')
        );
      } else if (result.errors.length > 0 && !silent) {
        onShowToast(
          'error',
          `${result.remaining.length} Queued Item${result.remaining.length > 1 ? 's' : ''} Still Pending`,
          result.errors[0].message
        );
      }
    } finally {
      setSyncingQueue(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    const handleOnline = () => {
      flushSyncQueue(false);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
      if (loadApplicationSyncQueue().length > 0 && navigator.onLine !== false) {
        flushSyncQueue(true);
      }
      return () => window.removeEventListener('online', handleOnline);
    }
    return undefined;
  }, [flushSyncQueue]);

  useEffect(() => {
    if (!hasWbsedclSelected || !selectedCustomer?.customerId) return;
    setFormData((prev) => {
      if (String(prev.erpCustomerId ?? '').trim() === selectedCustomer.customerId) return prev;
      if (manuallyEditedKeysRef.current.has('erpCustomerId')) return prev;
      return { ...prev, erpCustomerId: selectedCustomer.customerId };
    });
  }, [hasWbsedclSelected, selectedCustomer?.customerId]);

  useEffect(() => {
    if (!hasWbsedclSelected) return;
    setFormData((prev) => {
      if (String(prev.billDate ?? '').trim()) return prev;
      if (manuallyEditedKeysRef.current.has('billDate')) return prev;
      return { ...prev, billDate: WBSEDCL_DEFAULT_BILL_DATE };
    });
  }, [hasWbsedclSelected]);

  const wbsedclBreakdown = useMemo(() => {
    if (!hasWbsedclSelected) return null;
    const rawBill = Number(String(formData.billAmount ?? '').trim());
    return computeWbsedclPricing(wbsedclConfig, Number.isFinite(rawBill) && rawBill >= 0 ? rawBill : 0);
  }, [hasWbsedclSelected, formData.billAmount, wbsedclConfig]);

  const nonWbsedclServiceTotal = useMemo(
    () =>
      computeCombinedServiceTotal(
        selectedServicesList.filter((item) => !isWbsedclService(item.service.serviceId))
      ),
    [selectedServicesList]
  );

  const combinedServiceTotal = useMemo(
    () =>
      wbsedclBreakdown
        ? Math.round((nonWbsedclServiceTotal + wbsedclBreakdown.netPayable) * 100) / 100
        : computeCombinedServiceTotal(selectedServicesList),
    [wbsedclBreakdown, nonWbsedclServiceTotal, selectedServicesList]
  );

  const totalServiceQuantity = useMemo(
    () => selectedServicesList.reduce((acc, item) => acc + item.quantity, 0),
    [selectedServicesList]
  );

  const activeFormFields: DynamicFormFieldDef[] = useMemo(
    () => mergeActiveFormFieldsForServices(selectedServicesList),
    [selectedServicesList]
  );

  const showFarmerLandSection = useMemo(
    () =>
      shouldShowFarmerLandDetails({
        selectedServices: selectedServicesList.map((item) => item.service),
        activeFields: activeFormFields,
      }),
    [selectedServicesList, activeFormFields]
  );

  const farmerLandFields = useMemo(() => {
    const byKey = new Map(activeFormFields.map((f) => [f.fieldKey, f]));
    return {
      mouza: byKey.get('mouza'),
      jlNo: byKey.get('jlNo'),
      khatian: byKey.get('khatian'),
      dagDetails: byKey.get('dagDetails'),
    };
  }, [activeFormFields]);

  const appendServiceRow = () => {
    const newRowId = `service-row-${nextRowSeqRef.current++}`;
    setSelectedServiceLines((prev) => [
      ...prev,
      { rowId: newRowId, serviceId: '', quantity: 1, unitCharge: null, manualRateEdited: false },
    ]);
    setTimeout(() => {
      rowSelectRefs.current[newRowId]?.focus();
    }, 0);
  };

  const updateServiceRowService = (rowId: string, nextServiceId: string) => {
    const cleanId = nextServiceId.trim();
    const svc = cleanId ? services.find((s) => s.serviceId === cleanId) : undefined;
    const isPvc = isPvcServiceItem(svc);
    const resolvedRate = isPvc
      ? null
      : svc
        ? resolveCatalogServiceRate(
            svc,
            serviceRateByCode.get(String(svc.serviceCode || '').trim().toUpperCase())
          )
        : null;
    setSelectedServiceLines((prev) =>
      prev.map((item) =>
        item.rowId === rowId
          ? {
              ...item,
              serviceId: cleanId,
              quantity: isPvc
                ? Math.max(1, Math.min(9999, Math.round(Number(item.quantity || 1))))
                : Math.max(1, Math.min(99, Math.round(Number(item.quantity || 1)))),
              unitCharge: resolvedRate !== null ? resolvedRate : isPvc ? null : 0,
              manualRateEdited: false,
            }
          : item
      )
    );
  };

  const updateServiceRowQuantity = (rowId: string, nextQty: number) => {
    setSelectedServiceLines((prev) =>
      prev.map((item) => {
        if (item.rowId !== rowId) return item;
        const svc = item.serviceId ? services.find((s) => s.serviceId === item.serviceId) : undefined;
        const maxQty = isPvcServiceItem(svc) ? 9999 : 99;
        const qty = Math.max(1, Math.min(maxQty, Math.round(Number(nextQty) || 1)));
        return { ...item, quantity: qty };
      })
    );
  };

  const removeServiceRow = (rowId: string) => {
    setSelectedServiceLines((prev) => {
      if (prev.length <= 1) {
        return [
          {
            rowId: prev[0]?.rowId || rowId,
            serviceId: '',
            quantity: 1,
            unitCharge: null,
            manualRateEdited: false,
          },
        ];
      }
      return prev.filter((item) => item.rowId !== rowId);
    });
  };

  const isAdmin = currentUser.role === 'ADMIN';
  const canSetPromiseDate = currentUser.role === 'ADMIN' || currentUser.role === 'MANAGER';
  const todayKolkata = useMemo(() => getKolkataDateStr(), []);
  const maxPromiseDate = useMemo(() => addKolkataDays(todayKolkata, 365), [todayKolkata]);

  const parsedDiscountInput = useMemo(() => {
    if (!isAdmin) return 0;
    const raw = discountInput.trim();
    if (raw === '') return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? n : Number.NaN;
  }, [discountInput, isAdmin]);

  const billingValidation = useMemo(
    () =>
      validateAndCalculateBillingPaise({
        subtotal: combinedServiceTotal,
        discountType: isAdmin ? discountType : 'FLAT',
        discountValue: parsedDiscountInput,
        maxDiscountPercent,
      }),
    [combinedServiceTotal, discountType, parsedDiscountInput, maxDiscountPercent, isAdmin]
  );

  const billingCalc: StrictBillingResult = useMemo(() => {
    if (billingValidation.ok) return billingValidation;
    const subtotalPaise = Math.max(0, toPaise(Number(combinedServiceTotal || 0)));
    const subtotal = fromPaise(subtotalPaise);
    return {
      ok: true,
      subtotal,
      discountType: isAdmin ? discountType : 'FLAT',
      discountValue: 0,
      discountAmount: 0,
      effectiveDiscountPercent: 0,
      netPayable: subtotal,
      exceedsMaxCap: false,
      maxAllowedPercent: maxDiscountPercent,
      maxAllowedDiscountAmount: fromPaise(Math.round((subtotalPaise * maxDiscountPercent) / 100)),
      subtotalPaise,
      discountPaise: 0,
      netPayablePaise: subtotalPaise,
    };
  }, [billingValidation, combinedServiceTotal, discountType, isAdmin, maxDiscountPercent]);

  const parsedPaymentInput = useMemo(() => {
    const raw = paymentAmountInput.trim();
    if (raw === '') return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? n : Number.NaN;
  }, [paymentAmountInput]);

  const enteredPaymentPaise = useMemo(() => {
    if (!Number.isFinite(parsedPaymentInput)) return 0;
    return toPaise(parsedPaymentInput);
  }, [parsedPaymentInput]);

  const paymentValidationError = useMemo(() => {
    if (!Number.isFinite(parsedPaymentInput)) {
      return 'Payment Collected Now must be a valid number.';
    }
    if (enteredPaymentPaise < 0) {
      return 'Payment Collected Now cannot be negative.';
    }
    if (enteredPaymentPaise > billingCalc.netPayablePaise) {
      return `Payment Collected Now (${formatCurrency(fromPaise(enteredPaymentPaise))}) cannot exceed Net Payable (${formatCurrency(billingCalc.netPayable)}).`;
    }
    if (enteredPaymentPaise > 0 && paymentMethod === 'UPI' && upiReference.trim().length < 3) {
      return 'UPI Reference ID is required when collecting UPI payment.';
    }
    return null;
  }, [parsedPaymentInput, enteredPaymentPaise, billingCalc.netPayablePaise, billingCalc.netPayable, paymentMethod, upiReference]);

  const liveBalanceDuePaise = useMemo(
    () => Math.max(0, billingCalc.netPayablePaise - Math.max(0, enteredPaymentPaise)),
    [billingCalc.netPayablePaise, enteredPaymentPaise]
  );
  const liveBalanceDue = fromPaise(liveBalanceDuePaise);

  const promiseValidationError = useMemo(() => {
    if (!canSetPromiseDate || liveBalanceDuePaise <= 0) return null;
    if (promisedPaymentDate) {
      if (!isValidIsoDateStr(promisedPaymentDate)) {
        return 'Promised payment date must be a valid YYYY-MM-DD date.';
      }
      if (promisedPaymentDate < todayKolkata) {
        return `Promised payment date cannot be before today (${todayKolkata} IST).`;
      }
      if (promisedPaymentDate > maxPromiseDate) {
        return `Promised payment date cannot exceed ${maxPromiseDate}.`;
      }
    }
    const effNext = syncNextFollowUp ? promisedPaymentDate : nextFollowUpDate;
    if (effNext) {
      if (!isValidIsoDateStr(effNext)) {
        return 'Next follow-up date must be a valid YYYY-MM-DD date.';
      }
      if (effNext < todayKolkata || effNext > maxPromiseDate) {
        return `Next follow-up date must be between ${todayKolkata} and ${maxPromiseDate}.`;
      }
    }
    return null;
  }, [canSetPromiseDate, liveBalanceDuePaise, promisedPaymentDate, syncNextFollowUp, nextFollowUpDate, todayKolkata, maxPromiseDate]);

  // Only auto-initialize payment amount while user hasn't manually edited it (fixes overwrite bug!)
  useEffect(() => {
    if (!paymentAmountTouchedRef.current && lastNetPayableRef.current !== billingCalc.netPayable) {
      setPaymentAmountInput(String(billingCalc.netPayable));
      lastNetPayableRef.current = billingCalc.netPayable;
    }
  }, [billingCalc.netPayable]);

  // Automatically clear & hide Phase 11 promise state whenever Balance Due reaches ₹0
  useEffect(() => {
    if (liveBalanceDuePaise <= 0 && (promisedPaymentDate || nextFollowUpDate || promiseQuickDays !== null)) {
      setPromisedPaymentDate('');
      setPromiseQuickDays(null);
      setCustomPromiseDaysInput('');
      setNextFollowUpDate('');
      setPromiseNotes('');
    }
  }, [liveBalanceDuePaise, promisedPaymentDate, nextFollowUpDate, promiseQuickDays]);

  // Sync default & customer auto-populated form fields on service/customer change without clobbering manual edits
  useEffect(() => {
    if (selectedServicesList.length === 0) {
      lastServiceKeyRef.current = '';
      return;
    }
    const nextServiceKey = selectedServicesList.map((item) => item.service.serviceId).join('|');
    const nextCustomerId = selectedCustomer?.customerId || '';
    const activeServiceId = selectedServicesList.some((item) =>
      isFarmerIdService(item.service.serviceId)
    )
      ? FARMER_ID_SERVICE_ID
      : primaryService?.serviceId || null;
    const isInitialServicePick = lastServiceKeyRef.current === '' && nextServiceKey !== '';
    const isServiceChanged = lastServiceKeyRef.current !== nextServiceKey;
    const isCustomerChange = lastCustomerIdRef.current !== nextCustomerId;
    const switchingIntoFarmerId = isServiceChanged && isFarmerIdService(activeServiceId);

    if (isInitialServicePick || switchingIntoFarmerId) {
      manuallyEditedKeysRef.current.clear();
    } else if (isCustomerChange) {
      // Allow new customer selection to re-populate customer-mapped fields cleanly
      for (const f of activeFormFields) {
        if (
          selectedCustomer &&
          (!isFarmerIdService(activeServiceId) || FARMER_ID_AUTO_FILL_KEYS.has(f.fieldKey)) &&
          resolveAutoPopulatedFieldValue(f, selectedCustomer, { serviceId: activeServiceId }) !== undefined
        ) {
          manuallyEditedKeysRef.current.delete(f.fieldKey);
        }
      }
    }

    setFormData((prev) =>
      computeFormDataForSelection({
        fields: activeFormFields,
        customer: selectedCustomer,
        prevFormData: prev,
        isServiceChange: isInitialServicePick || switchingIntoFarmerId,
        isCustomerChange,
        manuallyEditedKeys: manuallyEditedKeysRef.current,
        serviceId: activeServiceId,
      })
    );

    if (isInitialServicePick || isCustomerChange || switchingIntoFarmerId) {
      setFieldErrors({});
    }

    lastServiceKeyRef.current = nextServiceKey;
    lastCustomerIdRef.current = nextCustomerId;
  }, [selectedServicesList, activeFormFields, selectedCustomer, primaryService]);

  useEffect(() => {
    saveFormDraft(wizardDraftKey, {
      workflowMode,
      selectedCustomerId,
      selectedServiceLines,
      formData,
      manuallyEditedKeys: Array.from(manuallyEditedKeysRef.current),
      paymentAmountInput,
      paymentAmountTouched: paymentAmountTouchedRef.current,
      lastNetPayable: lastNetPayableRef.current,
      discountType,
      discountInput,
      discountReason,
      paymentMethod,
      upiReference,
      promisedPaymentDate,
      promiseQuickDays,
      customPromiseDaysInput,
      syncNextFollowUp,
      nextFollowUpDate,
      promiseNotes,
      selectedWholesaleShopId,
      duplicateOverrideReason,
      lastServiceKey: lastServiceKeyRef.current,
      lastCustomerId: lastCustomerIdRef.current,
    });
  }, [
    wizardDraftKey,
    workflowMode,
    selectedCustomerId,
    selectedServiceLines,
    formData,
    paymentAmountInput,
    discountType,
    discountInput,
    discountReason,
    paymentMethod,
    upiReference,
    promisedPaymentDate,
    promiseQuickDays,
    customPromiseDaysInput,
    syncNextFollowUp,
    nextFollowUpDate,
    promiseNotes,
    selectedWholesaleShopId,
    duplicateOverrideReason,
  ]);

  // Check duplicate when customer & any selected service chosen (and refresh if apps are deleted/updated)
  useEffect(() => {
    const runDupCheck = () => {
      const ids = selectedServicesList.map((item) => item.service.serviceId);
      if (!selectedCustomerId || ids.length === 0) {
        setDuplicateWarning([]);
        return;
      }
      erpApi
        .checkDuplicateApplication(selectedCustomerId, ids)
        .then((res) => setDuplicateWarning(res.data.matches))
        .catch(() => setDuplicateWarning([]));
    };
    runDupCheck();
    window.addEventListener('mun:applications-changed', runDupCheck);
    return () => window.removeEventListener('mun:applications-changed', runDupCheck);
  }, [selectedCustomerId, selectedServicesList]);

  const handleInlineCustomerCreate = async () => {
    if (inlineCreating) return;
    setInlineCreating(true);
    try {
      const res = await erpApi.createCustomer({
        fullName: inlineCust.fullName,
        mobile: inlineCust.mobile,
        village: inlineCust.village,
        country: inlineCust.country.trim() || 'India',
        segment: 'Regular',
        consents: [
          { category: 'SMS_CONSENT', granted: true },
          { category: 'WHATSAPP_CONSENT', granted: true },
          { category: 'STATUS_UPDATE_CONSENT', granted: true },
          { category: 'PAYMENT_REMINDER_CONSENT', granted: true },
          { category: 'SERVICE_NOTIFICATION_CONSENT', granted: true },
          { category: 'PROMOTIONAL_CONSENT', granted: true },
          { category: 'DATA_PRIVACY_CONSENT', granted: true },
        ],
      });
      const firestoreCustomer = await saveNewCustomerToFirestore(res.data);
      const savedCustomer = upsertCachedCustomer(firestoreCustomer, { allowUntombstone: true });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mun:customer-created', { detail: savedCustomer }));
      }
      setCustomers((prev) => [savedCustomer, ...prev.filter((c) => c.customerId !== savedCustomer.customerId)]);
      setCustomerSearch('');
      setSelectedCustomerId(savedCustomer.customerId);
      setInlineCustOpen(false);
      setInlineCust({ fullName: '', mobile: '', village: '', country: 'India' });
      onShowToast('success', 'Customer Saved', `${savedCustomer.customerId} • Ref: ${savedCustomer.referenceNo || ''}`);
    } catch (err) {
      onShowToast('error', 'Inline Customer Registration Failed', extractFriendlyErrorMessage(err));
    } finally {
      setInlineCreating(false);
    }
  };

  const handleSubmit = async (submitMode: 'Draft' | 'Submitted') => {
    const customerDiagnostic = diagnoseCustomerSelectionForSubmit({
      selectedCustomerId,
      customers,
      selectedCustomer,
    });
    if (!customerDiagnostic.valid) {
      onShowToast('error', 'Submission Blocked', customerDiagnostic.reason || 'Valid active Customer is required.');
      return;
    }
    if (selectedServicesList.length === 0 || !primaryService) {
      onShowToast('error', 'Selection Required', 'Select a Customer and at least one Service.');
      return;
    }
    const activeCustomerId = selectedCustomer?.customerId || selectedCustomerId.trim();
    if (hasPvcSelected) {
      if (isWholesaleCustomer) {
        const linkedApproved = approvedWholesaleShops.find((s) => s.id === selectedWholesaleShopId);
        if (!selectedWholesaleShopId || !linkedApproved) {
          onShowToast(
            'error',
            'Wholesale Shop Required',
            'Link an approved Wholesale Partner Shop from CRM before submitting a wholesale PVC order.'
          );
          return;
        }
      }
      if (pvcQuoteLoading) {
        onShowToast('error', 'Calculating PVC Pricing', 'Please wait for the server PVC rate quote to finish.');
        return;
      }
      if (pvcQuoteError || !pvcQuoteData?.hasPvcLines) {
        onShowToast(
          'error',
          'PVC Pricing Unavailable',
          pvcQuoteError || `No PVC rate slab is configured for ${totalPvcCards} cards. Please ask the admin.`
        );
        return;
      }
    }
    if (!billingValidation.ok) {
      onShowToast(
        'error',
        'Invalid Discount',
        billingValidation.error || 'Please correct the discount amount before continuing.'
      );
      return;
    }
    if (submitMode === 'Submitted' && paymentValidationError) {
      onShowToast('error', 'Invalid Payment Amount', paymentValidationError);
      return;
    }
    if (submitMode === 'Submitted' && promiseValidationError) {
      onShowToast('error', 'Invalid Promise Date', promiseValidationError);
      return;
    }

    const submissionFormData = hasWbsedclSelected
      ? applyWbsedclPaymentDefaults(formData)
      : formData;

    if (submitMode === 'Submitted') {
      const nextErrors: Record<string, string> = {};
      for (const field of activeFormFields) {
        if (!field.required || !field.enabled) continue;
        const val = submissionFormData[field.fieldKey];
        if (field.fieldType === 'checkbox' && val !== true && String(val) !== 'true') {
          nextErrors[field.fieldKey] = `${field.label} must be checked.`;
        } else if (field.fieldType === 'multi_select') {
          if (!Array.isArray(val) || val.length === 0) {
            nextErrors[field.fieldKey] = `${field.label} requires at least one selection.`;
          }
        } else if (val === undefined || val === null || String(val).trim() === '') {
          nextErrors[field.fieldKey] = `${field.label} is required.`;
        }
      }
      if (showFarmerLandSection) {
        const jlRaw = String(submissionFormData.jlNo ?? '').trim();
        if (jlRaw && !isValidJlNoValue(jlRaw)) {
          nextErrors.jlNo = 'J.L. No must be digits only (maximum 4 digits).';
        }
        const khatianRaw = String(submissionFormData.khatian ?? '').trim();
        if (khatianRaw && !isValidKhatianValue(khatianRaw, true)) {
          nextErrors.khatian = 'Khatian must be up to 7 digits (optional "/" sub-number allowed).';
        }
      }
      if (hasWbsedclSelected) {
        const wbCheck = validateWbsedclFormFields(submissionFormData, true);
        if (!wbCheck.valid) {
          Object.assign(nextErrors, wbCheck.errors);
        }
      }
      if (Object.keys(nextErrors).length > 0) {
        setFieldErrors(nextErrors);
        const firstMsg = Object.values(nextErrors)[0];
        onShowToast('error', 'Required Fields Missing', firstMsg);
        return;
      }
    } else if (hasWbsedclSelected) {
      const wbDraftCheck = validateWbsedclFormFields(submissionFormData, false);
      if (!wbDraftCheck.valid) {
        setFieldErrors(wbDraftCheck.errors);
        onShowToast('error', 'Invalid WBSEDCL Field', Object.values(wbDraftCheck.errors)[0]);
        return;
      }
    }
    setFieldErrors({});
    setSubmitting(true);
    let activeAppPayload: Record<string, unknown> | null = null;
    let activeIdempotencyKey = '';
    try {
      const serviceItemsPayload = selectedServicesList.map((item) =>
        isPvcServiceItem(item.service) || isWbsedclService(item.service.serviceId)
          ? {
              serviceId: item.service.serviceId,
              quantity: item.quantity,
            }
          : {
              serviceId: item.service.serviceId,
              quantity: item.quantity,
              unitCharge: item.unitCharge,
            }
      );
      const cleanPaymentAmt =
        submitMode === 'Submitted' ? fromPaise(Math.max(0, enteredPaymentPaise)) : 0;
      const effectiveNextFollowUp =
        canSetPromiseDate && liveBalanceDuePaise > 0 && promisedPaymentDate
          ? syncNextFollowUp
            ? promisedPaymentDate
            : nextFollowUpDate || promisedPaymentDate
          : undefined;

      const appPayload: Record<string, unknown> = {
        customerId: activeCustomerId,
        serviceId: primaryService.serviceId,
        serviceItems: serviceItemsPayload,
        wholesaleShopId: hasPvcSelected && selectedWholesaleShopId ? selectedWholesaleShopId : undefined,
        submitMode,
        formData: submissionFormData,
        discountType: isAdmin ? billingCalc.discountType : 'FLAT',
        discountValue: isAdmin ? billingCalc.discountValue : 0,
        discountAmount: isAdmin ? billingCalc.discountAmount : 0,
        discountReason: isAdmin ? discountReason.trim() || undefined : undefined,
        duplicateOverrideReason: duplicateOverrideReason || undefined,
        initialPayment:
          submitMode === 'Submitted' && cleanPaymentAmt > 0
            ? {
                amount: cleanPaymentAmt,
                paymentMethod,
                upiReference: paymentMethod === 'UPI' ? upiReference.trim() || undefined : undefined,
              }
            : undefined,
        ...(submitMode === 'Submitted' && canSetPromiseDate && liveBalanceDuePaise > 0 && promisedPaymentDate
          ? {
              promisedPaymentDate,
              promiseQuickDays: promiseQuickDays ?? undefined,
              nextFollowUpDate: effectiveNextFollowUp,
              syncNextFollowUp,
              promiseNotes: promiseNotes.trim() || undefined,
            }
          : {}),
      };

      const attemptSig = JSON.stringify(appPayload);
      if (!submitAttemptKeyRef.current || submitAttemptKeyRef.current.signature !== attemptSig) {
        const randKey =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? `app-create-${crypto.randomUUID()}`
            : `app-create-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        submitAttemptKeyRef.current = { signature: attemptSig, key: randKey };
      }
      const idempotencyKey = submitAttemptKeyRef.current.key;
      activeAppPayload = appPayload;
      activeIdempotencyKey = idempotencyKey;

      let createdApp: ErpApplicationItem;
      try {
        const res = await erpApi.createApplication(appPayload, { idempotencyKey });
        createdApp = res.data;
      } catch (apiErr) {
        const msg = apiErr instanceof Error ? apiErr.message.toLowerCase() : '';
        const isNotFound = msg.includes('not found') || msg.includes('404');
        const isMissingCustomerSyncable =
          isNotFound ||
          msg.includes('valid active customer') ||
          msg.includes('customer record not found') ||
          msg.includes('no customer id is bound');
        if (isMissingCustomerSyncable && selectedCustomer) {
          await erpApi.syncCustomers([selectedCustomer]);
          const retryRes = await erpApi.createApplication(appPayload, { idempotencyKey });
          createdApp = retryRes.data;
        } else {
          throw apiErr;
        }
      }
      submitAttemptKeyRef.current = null;
      const savedApp = await saveApplicationToFirestore(createdApp, {
        customerFallback: selectedCustomer ?? undefined,
        serviceFallback: primaryService ?? undefined,
        isExplicitCreate: true,
      });
      for (const pay of savedApp.payments || []) {
        await savePaymentToFirestore({ ...pay, applicationNo: savedApp.applicationNo }, savedApp);
      }
      await saveRuntimeSnapshotNow().catch(() => false);
      clearFormDraft(wizardDraftKey);
      onShowToast('success', `Application ${savedApp.applicationNo} (${submitMode}) Saved to Cloud`);
      onCreated(savedApp);
    } catch (err) {
      if (activeAppPayload && activeIdempotencyKey && isOfflineOrTransientSyncError(err)) {
        enqueueApplicationSubmission({
          idempotencyKey: activeIdempotencyKey,
          customerId: activeCustomerId,
          customerName: selectedCustomer?.fullName || activeCustomerId,
          serviceId: primaryService.serviceId,
          submitMode,
          payload: activeAppPayload,
          lastError: extractFriendlyErrorMessage(err),
        });
        setSyncQueue(loadApplicationSyncQueue());
        submitAttemptKeyRef.current = null;
        onShowToast(
          'info',
          `Saved to Offline Sync Queue (${submitMode})`,
          'Will automatically sync to Firestore/backend when connection is restored.'
        );
        return;
      }
      if (err instanceof SecurityApiError && err.errors) {
        const serverFieldErrors: Record<string, string> = {};
        for (const [key, messages] of Object.entries(err.errors)) {
          if (Array.isArray(messages) && messages[0]) {
            serverFieldErrors[key] = String(messages[0]);
          }
        }
        if (Object.keys(serverFieldErrors).length > 0) {
          setFieldErrors(serverFieldErrors);
        }
      }
      onShowToast('error', 'Submission Blocked', extractFriendlyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const doesCustomerMatchQuery = useCallback((c: ErpCustomerItem, rawQuery: string) => {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return true;
    const qDigits = q.replace(/\D/g, '');
    const mobileLower = String(c.mobile || '').toLowerCase();
    const mobileDigits = mobileLower.replace(/\D/g, '');
    const haystack = [
      c.fullName,
      c.customerId,
      c.mobile,
      c.village,
      c.presentAddress,
      c.permanentAddress,
      c.blockMunicipality,
      c.district,
      (c as ErpCustomerItem & { referenceNo?: string; customerRefNo?: string }).referenceNo,
      (c as ErpCustomerItem & { referenceNo?: string; customerRefNo?: string }).customerRefNo,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return (
      haystack.includes(q) ||
      (qDigits.length >= 2 && mobileDigits.includes(qDigits))
    );
  }, []);

  const filteredCustomers = useMemo(() => {
    return customers.filter((c) => doesCustomerMatchQuery(c, customerSearch));
  }, [customers, customerSearch, doesCustomerMatchQuery]);

  const activeMatchedCustomer = useMemo(() => {
    if (!selectedCustomer) return null;
    if (!customerSearch.trim()) return selectedCustomer;
    return doesCustomerMatchQuery(selectedCustomer, customerSearch)
      ? selectedCustomer
      : null;
  }, [selectedCustomer, customerSearch, doesCustomerMatchQuery]);

  const filteredServices = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    return dedupeServicesByNormalizedName(services).masters.filter(
      (s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        s.serviceId.toLowerCase().includes(q) ||
        s.categoryName.toLowerCase().includes(q)
    );
  }, [services, serviceSearch]);

  const renderFieldInput = (field: DynamicFormFieldDef, readOnly = false) => {
    const val = formData[field.fieldKey];
    const hasError = Boolean(fieldErrors[field.fieldKey]);
    const borderCls = hasError
      ? 'border-[#E61C24] dark:border-[#E61C24]'
      : 'border-slate-300 dark:border-neutral-700';
    const surfaceCls = readOnly
      ? 'bg-neutral-100 dark:bg-neutral-800/70 text-neutral-700 dark:text-neutral-300 cursor-not-allowed'
      : 'bg-white dark:bg-[#070D1F]';
    const setVal = (v: unknown) => {
      if (readOnly) return;
      manuallyEditedKeysRef.current.add(field.fieldKey);
      setFormData((prev) => ({ ...prev, [field.fieldKey]: v }));
      setFieldErrors((prev) => {
        if (!prev[field.fieldKey]) return prev;
        const copy = { ...prev };
        delete copy[field.fieldKey];
        return copy;
      });
    };

    switch (field.fieldType) {
      case 'long_text':
      case 'address':
        return (
          <textarea
            rows={2}
            readOnly={readOnly}
            aria-readonly={readOnly || undefined}
            value={String(val ?? '')}
            onChange={(e) => setVal(e.target.value)}
            className={`w-full p-2 border ${borderCls} rounded ${surfaceCls} text-xs`}
          />
        );
      case 'dropdown':
        return (
          <select
            disabled={readOnly}
            aria-readonly={readOnly || undefined}
            value={String(val ?? '')}
            onChange={(e) => setVal(e.target.value)}
            className={`w-full h-9 px-2 border ${borderCls} rounded ${surfaceCls} text-xs`}
          >
            <option value="">-- Select --</option>
            {(field.options ?? []).map((opt) => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
        );
      case 'radio':
        return (
          <div className="flex flex-wrap gap-3 pt-1">
            {(field.options ?? []).map((opt) => (
              <label key={opt} className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                <input
                  type="radio"
                  name={field.fieldKey}
                  disabled={readOnly}
                  checked={val === opt}
                  onChange={() => setVal(opt)}
                />
                <span>{opt}</span>
              </label>
            ))}
          </div>
        );
      case 'yes_no':
        return (
          <div className="flex gap-4 pt-1">
            {['Yes', 'No'].map((opt) => (
              <label key={opt} className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                <input
                  type="radio"
                  name={field.fieldKey}
                  disabled={readOnly}
                  checked={val === opt}
                  onChange={() => setVal(opt)}
                />
                <span>{opt}</span>
              </label>
            ))}
          </div>
        );
      case 'checkbox':
        return (
          <label className="inline-flex items-center gap-2 text-xs pt-1 cursor-pointer">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={Boolean(val)}
              onChange={(e) => setVal(e.target.checked)}
            />
            <span>Confirmed</span>
          </label>
        );
      case 'multi_select': {
        const arr = Array.isArray(val) ? (val as string[]) : [];
        return (
          <div className="flex flex-wrap gap-2 pt-1">
            {(field.options ?? []).map((opt) => (
              <label key={opt} className="inline-flex items-center gap-1 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={arr.includes(opt)}
                  onChange={(e) =>
                    setVal(e.target.checked ? [...arr, opt] : arr.filter((i) => i !== opt))
                  }
                />
                <span>{opt}</span>
              </label>
            ))}
          </div>
        );
      }
      case 'date':
        return (
          <input
            type="date"
            readOnly={readOnly}
            aria-readonly={readOnly || undefined}
            value={String(val ?? '')}
            onChange={(e) => setVal(e.target.value)}
            className={`w-full h-9 px-3 border ${borderCls} rounded ${surfaceCls} text-xs`}
          />
        );
      case 'number':
        return (
          <input
            type="number"
            readOnly={readOnly}
            aria-readonly={readOnly || undefined}
            value={String(val ?? '')}
            onChange={(e) => setVal(e.target.value)}
            className={`w-full h-9 px-3 border ${borderCls} rounded ${surfaceCls} text-xs font-mono`}
          />
        );
      default:
        return (
          <input
            type={field.fieldType === 'email' ? 'email' : 'text'}
            readOnly={readOnly}
            aria-readonly={readOnly || undefined}
            value={String(val ?? '')}
            onChange={(e) => setVal(e.target.value)}
            placeholder={field.fieldType === 'pan' ? 'ABCDE1234F' : field.fieldType === 'aadhaar' ? '12 digits (auto-masked)' : ''}
            className={`w-full h-9 px-3 border ${borderCls} rounded ${surfaceCls} text-xs`}
          />
        );
    }
  };

  return (
    <div className="space-y-5 max-w-5xl">
      {syncQueue.length > 0 && (
        <div className="p-3.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/30 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>
              <strong>{syncQueue.length} application{syncQueue.length > 1 ? 's' : ''}</strong> queued offline and waiting to sync with backend/Firestore.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={syncingQueue}
              onClick={() => flushSyncQueue(false)}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingQueue ? 'animate-spin' : ''}`} />
              {syncingQueue ? 'Syncing...' : 'Sync Now'}
            </Button>
            <button
              type="button"
              onClick={() => {
                const next = removeQueuedApplicationSubmission(syncQueue[0].queueId);
                setSyncQueue(next);
              }}
              className="text-[11px] underline text-amber-900 dark:text-amber-300 cursor-pointer"
            >
              Discard oldest
            </button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              clearFormDraft(wizardDraftKey);
              onCancel();
            }}
            icon={<ArrowLeft className="h-3.5 w-3.5" />}
          >
            Back to Queue
          </Button>
          <h2 className="text-lg font-bold text-[#0B132B] dark:text-white">
            Create New Service Application
          </h2>
        </div>

        <div className="inline-flex border border-slate-300 dark:border-neutral-700 rounded overflow-hidden text-xs">
          <button
            type="button"
            onClick={() => setWorkflowMode('CUSTOMER_FIRST')}
            className={`px-3 h-8 font-medium cursor-pointer ${
              workflowMode === 'CUSTOMER_FIRST'
                ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C] dark:text-white'
                : 'bg-white dark:bg-[#0B132B]/90'
            }`}
          >
            Workflow A: Customer First
          </button>
          <button
            type="button"
            onClick={() => setWorkflowMode('SERVICE_FIRST')}
            className={`px-3 h-8 font-medium cursor-pointer ${
              workflowMode === 'SERVICE_FIRST'
                ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C] dark:text-white'
                : 'bg-white dark:bg-[#0B132B]/90'
            }`}
          >
            Workflow B: Service First
          </button>
        </div>
      </div>

      {/* Step 1: Select Customer & Service (order adapts cleanly to workflowMode) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Customer Selector Card */}
        <div
          className={`bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs ${
            workflowMode === 'SERVICE_FIRST' ? 'md:order-2' : 'md:order-1'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-sm">
              {workflowMode === 'CUSTOMER_FIRST' ? 'Step 1: Select Customer' : 'Step 2: Select or Register Customer'}
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setInlineCustOpen((p) => !p)}
              icon={<UserPlus className="h-3 w-3" />}
            >
              {inlineCustOpen ? 'Close Inline Form' : 'Quick Register'}
            </Button>
          </div>

          {inlineCustOpen ? (
            <div className="p-3 border border-slate-200 dark:border-neutral-700 rounded space-y-2 bg-[#F4F6FA] dark:bg-[#070D1F]">
              <input
                value={inlineCust.fullName}
                onChange={(e) => setInlineCust({ ...inlineCust, fullName: e.target.value })}
                placeholder="Customer Full Name *"
                className="w-full h-8 px-2 border rounded bg-white dark:bg-[#0B132B]/90"
              />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <MobileNumberInput
                  required
                  value={inlineCust.mobile}
                  onChange={(val) => setInlineCust((prev) => ({ ...prev, mobile: val }))}
                  heightClassName="h-8"
                  aria-label="Customer mobile number"
                />
                <input
                  value={inlineCust.village}
                  onChange={(e) => setInlineCust({ ...inlineCust, village: e.target.value })}
                  placeholder="Village *"
                  className="h-8 px-2 border rounded bg-white dark:bg-[#0B132B]/90"
                />
                <input
                  value={inlineCust.country}
                  onChange={(e) => setInlineCust({ ...inlineCust, country: e.target.value })}
                  placeholder="Country (India)"
                  className="h-8 px-2 border rounded bg-white dark:bg-[#0B132B]/90"
                />
              </div>
              <Button size="sm" variant="primary" loading={inlineCreating} disabled={inlineCreating} onClick={handleInlineCustomerCreate}>
                Save &amp; Select Customer
              </Button>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <input
                  type="search"
                  value={customerSearch}
                  onChange={(e) => {
                    const nextQuery = e.target.value;
                    setCustomerSearch(nextQuery);
                    if (
                      nextQuery.trim() &&
                      selectedCustomer &&
                      !doesCustomerMatchQuery(selectedCustomer, nextQuery)
                    ) {
                      setSelectedCustomerId('');
                    }
                  }}
                  placeholder="Search name, MCC ID, mobile, village or address..."
                  aria-label="Filter customers by name, MCC ID, mobile, village or address"
                  className="w-full h-8 px-2.5 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
                />
                {customerSearch.trim() && (
                  <div className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#070D1F] max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredCustomers.length === 0 ? (
                      <div className="px-2.5 py-2 text-[11px] text-slate-500 dark:text-slate-400">
                        No matching customers found for &ldquo;{customerSearch.trim()}&rdquo;.
                      </div>
                    ) : (
                      filteredCustomers.slice(0, 50).map((c) => {
                        const isChosen = activeMatchedCustomer?.customerId === c.customerId;
                        return (
                          <button
                            key={c.customerId}
                            type="button"
                            onClick={() => {
                              setSelectedCustomerId(c.customerId);
                              setCustomerSearch('');
                            }}
                            className={`w-full text-left px-2.5 py-1.5 transition-colors cursor-pointer ${
                              isChosen
                                ? 'bg-[#0D2A6C]/10 dark:bg-blue-900/40 text-[#0D2A6C] dark:text-blue-200'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                            }`}
                          >
                            <div className="font-semibold flex items-center justify-between gap-2">
                              <span className="truncate">{c.fullName}</span>
                              <span className="font-mono text-[10px] text-slate-500 shrink-0">
                                {c.customerId}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {formatIndianMobile(c.mobile)}
                              {c.village || c.presentAddress
                                ? ` · ${c.village || c.presentAddress}`
                                : ''}
                              {!isCustomerStatusActive(c.status) ? ` · [${c.status}]` : ''}
                            </div>
                          </button>
                        );
                      })
                    )}
                    {filteredCustomers.length > 50 && (
                      <div className="px-2.5 py-1 text-[10px] text-slate-500 bg-slate-50 dark:bg-slate-900">
                        Showing first 50 of {filteredCustomers.length} matches. Refine your search.
                      </div>
                    )}
                  </div>
                )}
              </div>
              <select
                value={activeMatchedCustomer?.customerId || ''}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="w-full h-9 px-2.5 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              >
                <option value="">
                  {customerSearch.trim()
                    ? filteredCustomers.length === 0
                      ? '-- No matching customers --'
                      : `-- Select from ${filteredCustomers.length} match${filteredCustomers.length === 1 ? '' : 'es'} --`
                    : '-- Choose Customer --'}
                </option>
                {filteredCustomers.map((c) => (
                  <option key={c.customerId} value={c.customerId}>
                    {c.customerId} — {c.fullName} ({formatIndianMobile(c.mobile)})
                    {!isCustomerStatusActive(c.status) ? ` [${c.status}]` : ''}
                  </option>
                ))}
              </select>
            </>
          )}

          {activeMatchedCustomer && (
            <div className="p-2.5 bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded space-y-0.5">
              <div className="font-semibold">
                {activeMatchedCustomer.fullName} · {activeMatchedCustomer.customerId} · {formatIndianMobile(activeMatchedCustomer.mobile)}
              </div>
              <div className="text-neutral-500">
                {activeMatchedCustomer.presentAddress || activeMatchedCustomer.village}
                {activeMatchedCustomer.country ? `, ${activeMatchedCustomer.country}` : ', India'}
              </div>
            </div>
          )}
        </div>

        {/* Multi-Service Dynamic Rows Selector Card */}
        <div
          className={`bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs ${
            workflowMode === 'SERVICE_FIRST' ? 'md:order-1' : 'md:order-2'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-sm">
              {workflowMode === 'SERVICE_FIRST' ? 'Step 1: Select Service(s)' : 'Step 2: Select Service(s)'}
            </span>
            <Button
              size="sm"
              variant="outline"
              icon={<Plus className="h-3 w-3" />}
              onClick={appendServiceRow}
            >
              + Add Another Service
            </Button>
          </div>

          <input
            type="search"
            value={serviceSearch}
            onChange={(e) => setServiceSearch(e.target.value)}
            placeholder="Search service name, ID or category..."
            className="w-full h-8 px-2.5 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
          />

          {hasPvcSelected && (
            <div
              className={`p-2.5 rounded border space-y-1.5 ${
                isWholesaleCustomer && !selectedWholesaleShopId
                  ? 'border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30'
                  : 'border-[#0D2A6C]/25 dark:border-[#0D2A6C]/60 bg-[#0D2A6C]/10 dark:bg-blue-950/20'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="wizard-wholesale-shop" className="font-semibold text-neutral-900 dark:text-white">
                  {isWholesaleCustomer ? 'Wholesale Partner Shop *' : 'Wholesale shop (Optional)'}
                </label>
                <span className="text-[11px] font-mono text-neutral-600 dark:text-neutral-300">
                  Mode: {selectedWholesaleShopId || isWholesaleCustomer ? 'Wholesale' : 'Individual (Default)'} · {totalPvcCards} card{totalPvcCards === 1 ? '' : 's'}
                </span>
              </div>
              <select
                id="wizard-wholesale-shop"
                aria-label="Wholesale shop"
                required={isWholesaleCustomer}
                value={selectedWholesaleShopId}
                onChange={(e) => setSelectedWholesaleShopId(e.target.value)}
                className="w-full h-8 px-2 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#0B132B]/90"
              >
                <option value="">
                  {isWholesaleCustomer
                    ? '-- Select Approved Wholesale Partner Shop --'
                    : 'Individual Customer (Default Slabs)'}
                </option>
                {approvedWholesaleShops.map((shop) => (
                  <option key={shop.id} value={shop.id}>
                    {shop.shopName} ({shop.shopCode})
                    {shop.customRatePerCard !== null && shop.customRatePerCard !== undefined
                      ? ` — Shop Custom ${formatCurrency(Number(shop.customRatePerCard))}/card`
                      : ' — Wholesale Slab'}
                  </option>
                ))}
              </select>
              {isWholesaleCustomer && !selectedWholesaleShopId && (
                <p role="alert" className="text-[11px] text-amber-800 dark:text-amber-300">
                  Wholesale customer detected: select or complete an approved Wholesale Partner Shop in CRM → Registered Wholesale Partner Shops before submitting this PVC order.
                </p>
              )}
            </div>
          )}

          <div className="divide-y divide-neutral-200 dark:divide-neutral-800 border border-slate-200 dark:border-slate-800 rounded bg-[#F4F6FA] dark:bg-[#070D1F]">
            {selectedServiceLines.map((line, index) => {
              const chosenService = line.serviceId
                ? services.find((s) => s.serviceId === line.serviceId)
                : undefined;
              const isRowPvc = isPvcServiceItem(chosenService);
              const rowOptions =
                chosenService && !filteredServices.some((s) => s.serviceId === chosenService.serviceId)
                  ? [chosenService, ...filteredServices]
                  : filteredServices;
              const chosenCatalogRate = chosenService
                ? resolveCatalogServiceRate(
                    chosenService,
                    serviceRateByCode.get(String(chosenService.serviceCode || '').trim().toUpperCase())
                  )
                : 0;
              const quotedPvcLine =
                isRowPvc && pvcQuoteData?.hasPvcLines
                  ? pvcQuoteData.lines.find((q) => q.serviceId === chosenService?.serviceId)
                  : undefined;
              const effectiveRate = isRowPvc
                ? !pvcQuoteError && pvcQuoteData?.hasPvcLines
                  ? Number(quotedPvcLine?.unitCharge ?? pvcQuoteData.appliedRatePerCard ?? 0)
                  : 0
                : chosenCatalogRate;
              const qty = Math.max(
                1,
                Math.min(isRowPvc ? 9999 : 99, Math.round(Number(line.quantity || 1)))
              );
              const lineSubtotal =
                isRowPvc && (pvcQuoteError || pvcQuoteLoading || !pvcQuoteData?.hasPvcLines)
                  ? null
                  : Math.round(effectiveRate * qty * 100) / 100;

              return (
                <div key={line.rowId} className="p-2.5 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono tabular-nums text-[11px] font-semibold text-neutral-500 w-6 shrink-0">
                      #{index + 1}
                    </span>
                    <select
                      ref={(el) => {
                        rowSelectRefs.current[line.rowId] = el;
                      }}
                      aria-label={`Select service for row ${index + 1}`}
                      value={line.serviceId}
                      onChange={(e) => updateServiceRowService(line.rowId, e.target.value)}
                      className="flex-1 min-w-0 h-8 px-2 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#0B132B]/90"
                    >
                      <option value="">
                        -- Choose Active Service ({filteredServices.length}) --
                      </option>
                      {rowOptions.map((s) => (
                        <option key={s.serviceId} value={s.serviceId}>
                          {s.serviceId} — {s.name}{' '}
                          {isPvcServiceItem(s)
                            ? '[PVC Slab Auto]'
                            : `(${formatCurrency(
                                resolveCatalogServiceRate(
                                  s,
                                  serviceRateByCode.get(String(s.serviceCode || '').trim().toUpperCase())
                                )
                              )})`}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      aria-label={`Remove service row ${index + 1}`}
                      onClick={() => removeServiceRow(line.rowId)}
                      className="p-1.5 text-[#E61C24] hover:bg-[#E61C24]/5 dark:hover:bg-red-950/40 rounded cursor-pointer shrink-0"
                      title={selectedServiceLines.length > 1 ? 'Remove service row' : 'Clear service row'}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pl-8">
                    <div className="flex items-center gap-1.5">
                      <label
                        htmlFor={`rate-${line.rowId}`}
                        className="text-[11px] text-neutral-500 font-medium flex items-center gap-1"
                        title={
                          isRowPvc
                            ? 'Server-Calculated PVC Slab / Wholesale Rate'
                            : 'Global Rate-Locked: Automatically fetched from Service Master'
                        }
                      >
                        Rate (₹){' '}
                        <span className="text-[9px] px-1 py-0.5 rounded bg-[#0D2A6C]/5 dark:bg-blue-950/40 text-[#0D2A6C] dark:text-blue-300 font-mono font-bold">
                          {isRowPvc ? 'PVC Auto' : 'Locked'}
                        </span>
                      </label>
                      <input
                        id={`rate-${line.rowId}`}
                        type={isRowPvc && (pvcQuoteLoading || Boolean(pvcQuoteError) || !pvcQuoteData?.hasPvcLines) ? 'text' : 'number'}
                        min={0}
                        step="0.01"
                        disabled
                        readOnly
                        aria-label={`Rate for service row ${index + 1}`}
                        value={
                          !chosenService
                            ? ''
                            : isRowPvc
                              ? pvcQuoteLoading
                                ? '...'
                                : pvcQuoteError || !pvcQuoteData?.hasPvcLines
                                  ? '—'
                                  : effectiveRate
                              : effectiveRate
                        }
                        placeholder={isRowPvc ? '—' : '0.00'}
                        className="h-7 w-24 px-2 text-right border border-slate-300 dark:border-neutral-700 rounded bg-neutral-100 dark:bg-neutral-800 font-mono tabular-nums cursor-not-allowed opacity-90"
                      />
                    </div>

                    <div className="flex items-center gap-1">
                      <span className="text-[11px] text-neutral-500 font-medium mr-1">Qty</span>
                      <button
                        type="button"
                        disabled={!chosenService}
                        aria-label={`Decrease quantity for row ${index + 1}`}
                        onClick={() => updateServiceRowQuantity(line.rowId, qty - 1)}
                        className="h-7 w-7 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#0B132B]/90 font-bold cursor-pointer disabled:opacity-50"
                      >
                        -
                      </button>
                      <input
                        type="number"
                        min={1}
                        max={isRowPvc ? 9999 : 99}
                        disabled={!chosenService}
                        aria-label={`Quantity for row ${index + 1}`}
                        value={qty}
                        onChange={(e) => updateServiceRowQuantity(line.rowId, Number(e.target.value))}
                        className="h-7 w-14 text-center border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#0B132B]/90 font-mono tabular-nums disabled:opacity-50"
                      />
                      <button
                        type="button"
                        disabled={!chosenService}
                        aria-label={`Increase quantity for row ${index + 1}`}
                        onClick={() => updateServiceRowQuantity(line.rowId, qty + 1)}
                        className="h-7 w-7 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#0B132B]/90 font-bold cursor-pointer disabled:opacity-50"
                      >
                        +
                      </button>
                    </div>

                    <div className="font-mono tabular-nums font-bold text-right min-w-[76px] text-[#0B132B] dark:text-white">
                      {lineSubtotal === null ? '—' : formatCurrency(lineSubtotal)}
                    </div>
                  </div>

                  {chosenService && !isRowPvc && (
                    <div className="pl-8 text-[11px] text-neutral-500 font-mono tabular-nums truncate">
                      Form v{chosenService.currentFormVersion} · Catalog {formatCurrency(chosenCatalogRate)} · SLA {chosenService.sla.expectedDays}d
                    </div>
                  )}
                  {chosenService && isRowPvc && (
                    <div className="pl-8 text-[11px] font-mono tabular-nums">
                      {pvcQuoteLoading ? (
                        <span className="text-[#0D2A6C] dark:text-blue-300">
                          Calculating combined PVC rate for {totalPvcCards} card{totalPvcCards === 1 ? '' : 's'}...
                        </span>
                      ) : pvcQuoteError ? (
                        <span className="text-[#E61C24] dark:text-red-400 font-medium">{pvcQuoteError}</span>
                      ) : pvcQuoteData?.hasPvcLines ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Combined {pvcQuoteData.totalCards} cards →{' '}
                          {pvcQuoteData.rateSource === 'SHOP_CUSTOM'
                            ? `Shop Custom Rate (${pvcQuoteData.wholesaleShop?.shopName || 'Wholesale'})`
                            : `slab ${pvcQuoteData.appliedSlabRange}`}{' '}
                          @ {formatCurrency(effectiveRate)}
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {hasPvcSelected && pvcQuoteError && (
            <div
              role="alert"
              className="px-3 py-2 rounded border border-[#E61C24]/25 dark:border-red-800 bg-[#E61C24]/5 dark:bg-red-950/40 text-[#E61C24] dark:text-red-300 text-[11px] font-medium"
            >
              {pvcQuoteError}
            </div>
          )}

          <div className="flex items-center justify-between px-2.5 py-2 rounded bg-neutral-100 dark:bg-neutral-800/70 font-semibold">
            <span className="font-mono tabular-nums">
              Combined Total · {selectedServicesList.length} service{selectedServicesList.length === 1 ? '' : 's'} · {totalServiceQuantity} qty
            </span>
            <span className="font-mono tabular-nums font-bold text-sm">{formatCurrency(combinedServiceTotal)}</span>
          </div>
        </div>
      </div>

      {/* Duplicate Application Guard Warning */}
      {duplicateWarning.length > 0 && (
        <div className="p-4 border border-amber-400 bg-amber-50 dark:bg-amber-950/30 rounded-lg text-xs space-y-2">
          <div className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4" />
            Duplicate Application Detected: Customer already has active {duplicateWarning.map((d) => `${d.applicationNo} (${d.status})`).join(', ')}
          </div>
          <input
            value={duplicateOverrideReason}
            onChange={(e) => setDuplicateOverrideReason(e.target.value)}
            placeholder="Enter authorized override reason if creating a second application intentionally..."
            className="w-full h-9 px-3 border border-amber-300 rounded bg-white dark:bg-[#070D1F]"
          />
        </div>
      )}

      {/* Dynamic Service Form + Always-Ready Payment & MCR Receipt Collection */}
      {primaryService && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                Service Form (v{primaryService.currentFormVersion}
                {selectedServicesList.length > 1 ? ` · ${selectedServicesList.length} Services` : ''})
              </h3>
              {selectedCustomer && (
                <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                  Auto-filled from {selectedCustomer.fullName} · {selectedCustomer.customerId}
                </span>
              )}
            </div>
            {hasWbsedclSelected && wbsedclBreakdown && (
              <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
                    <Zap className="w-4 h-4 text-amber-500" />
                    <span>WBSEDCL Bill Payment ({WBSEDCL_SERVICE_ID}) · Live Slab Pricing</span>
                  </div>
                  <span className="text-[11px] font-mono text-amber-800 dark:text-amber-300">
                    Master Config v{wbsedclBreakdown.slabConfigVersion} · Eff. {wbsedclBreakdown.effectiveDate} · {wbsedclConfigSource === 'live' ? 'Synced' : wbsedclConfigSource === 'cached' ? 'Cached Offline' : 'Default'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="p-2 rounded bg-white/90 dark:bg-[#070D1F] border border-amber-200/70 dark:border-amber-900/40">
                    <div className="text-[10px] text-neutral-500">Bill Amount</div>
                    <div className="font-mono font-bold text-neutral-900 dark:text-white">{formatCurrency(wbsedclBreakdown.billAmount)}</div>
                  </div>
                  <div className="p-2 rounded bg-white/90 dark:bg-[#070D1F] border border-amber-200/70 dark:border-amber-900/40">
                    <div className="text-[10px] text-neutral-500">Service Charge ({wbsedclBreakdown.slabId})</div>
                    <div className="font-mono font-bold text-neutral-900 dark:text-white">{formatCurrency(wbsedclBreakdown.serviceCharge)}</div>
                  </div>
                  <div className="p-2 rounded bg-white/90 dark:bg-[#070D1F] border border-amber-200/70 dark:border-amber-900/40">
                    <div className="text-[10px] text-neutral-500">Receipt Charge</div>
                    <div className="font-mono font-bold text-neutral-900 dark:text-white">{formatCurrency(wbsedclBreakdown.receiptCharge)}</div>
                  </div>
                  <div className="p-2 rounded bg-white/90 dark:bg-[#070D1F] border border-emerald-300 dark:border-emerald-800">
                    <div className="text-[10px] text-emerald-700 dark:text-emerald-400">Net Payable</div>
                    <div className="font-mono font-bold text-emerald-800 dark:text-emerald-300">{formatCurrency(wbsedclBreakdown.netPayable)}</div>
                  </div>
                </div>
                <div className="text-[11px] text-neutral-600 dark:text-neutral-300 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Overflow rule: {wbsedclBreakdown.overflowRule.description}
                    {wbsedclBreakdown.overflowApplied
                      ? ` · Applied ${wbsedclBreakdown.overflowSteps} extra step(s) (+${formatCurrency(wbsedclBreakdown.overflowAmount)})`
                      : ''}
                  </span>
                  <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                    Snapshot &amp; MCR receipt lock automatically on Submit
                  </span>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs min-w-0">
              {(() => {
                let farmerLandRendered = false;
                const farmerIdActiveServiceId = selectedServicesList.some((item) =>
                  isFarmerIdService(item.service.serviceId)
                )
                  ? FARMER_ID_SERVICE_ID
                  : primaryService?.serviceId;

                const updateFarmerLandField = (
                  fieldKey: 'mouza' | 'jlNo' | 'khatian' | 'dagDetails',
                  nextValue: string
                ) => {
                  manuallyEditedKeysRef.current.add(fieldKey);
                  setFormData((prev) => ({ ...prev, [fieldKey]: nextValue }));
                  setFieldErrors((prev) => {
                    if (!prev[fieldKey]) return prev;
                    const copy = { ...prev };
                    delete copy[fieldKey];
                    return copy;
                  });
                };

                return activeFormFields.map((field) => {
                  if (
                    hasWbsedclSelected &&
                    (WBSEDCL_PAYMENT_FIELD_KEYS as readonly string[]).includes(field.fieldKey)
                  ) {
                    return null;
                  }
                  if (isFarmerLandFieldKey(field.fieldKey)) {
                    if (!showFarmerLandSection || farmerLandRendered) {
                      return null;
                    }
                    farmerLandRendered = true;
                    return (
                      <FarmerLandDetailsSection
                        key="farmer-land-details-section"
                        fields={farmerLandFields}
                        values={{
                          mouza: String(formData.mouza ?? ''),
                          jlNo: String(formData.jlNo ?? ''),
                          khatian: String(formData.khatian ?? ''),
                          dagDetails: String(formData.dagDetails ?? ''),
                        }}
                        errors={{
                          mouza: fieldErrors.mouza,
                          jlNo: fieldErrors.jlNo,
                          khatian: fieldErrors.khatian,
                          dagDetails: fieldErrors.dagDetails,
                        }}
                        onChange={updateFarmerLandField}
                        readOnlyKeys={{
                          mouza: isFarmerIdFieldReadOnly({
                            serviceId: farmerIdActiveServiceId,
                            fieldKey: 'mouza',
                            customer: selectedCustomer,
                          }),
                          jlNo: isFarmerIdFieldReadOnly({
                            serviceId: farmerIdActiveServiceId,
                            fieldKey: 'jlNo',
                            customer: selectedCustomer,
                          }),
                          khatian: isFarmerIdFieldReadOnly({
                            serviceId: farmerIdActiveServiceId,
                            fieldKey: 'khatian',
                            customer: selectedCustomer,
                          }),
                          dagDetails: isFarmerIdFieldReadOnly({
                            serviceId: farmerIdActiveServiceId,
                            fieldKey: 'dagDetails',
                            customer: selectedCustomer,
                          }),
                        }}
                      />
                    );
                  }

                  const span = resolveFieldColSpan(field);
                  const errText = fieldErrors[field.fieldKey];
                  const isReadOnly = isFarmerIdFieldReadOnly({
                    serviceId: farmerIdActiveServiceId,
                    fieldKey: field.fieldKey,
                    customer: selectedCustomer,
                  });
                  return (
                    <div key={field.fieldKey} className={`min-w-0 ${span === 2 ? 'sm:col-span-2' : ''}`}>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="block font-medium">
                          {field.label} {field.required && <span className="text-[#E61C24]">*</span>}
                        </label>
                        {isReadOnly && (
                          <span className="text-[10px] font-medium text-neutral-500 dark:text-neutral-400">
                            Auto-filled · Read-only
                          </span>
                        )}
                      </div>
                      {renderFieldInput(field, isReadOnly)}
                      {errText && (
                        <p className="mt-1 text-[11px] font-medium text-[#E61C24] dark:text-red-400">
                          {errText}
                        </p>
                      )}
                    </div>
                  );
                });
              })()}
            </div>
            {hasWbsedclSelected && (
              <WbsedclPaymentFieldsSection
                values={{
                  consumerId: String(formData.consumerId ?? ''),
                  installationNo: String(formData.installationNo ?? ''),
                  billDate: String(formData.billDate ?? WBSEDCL_DEFAULT_BILL_DATE),
                  installmentId: String(formData.installmentId ?? ''),
                }}
                errors={{
                  consumerId: fieldErrors.consumerId,
                  installationNo: fieldErrors.installationNo,
                  billDate: fieldErrors.billDate,
                  installmentId: fieldErrors.installmentId,
                }}
                onChange={(fieldKey, nextValue) => {
                  manuallyEditedKeysRef.current.add(fieldKey);
                  setFormData((prev) => ({ ...prev, [fieldKey]: nextValue }));
                  setFieldErrors((prev) => {
                    if (!prev[fieldKey]) return prev;
                    const copy = { ...prev };
                    delete copy[fieldKey];
                    return copy;
                  });
                }}
              />
            )}
          </div>

          {/* Always Visible Discount & Initial Payment / MCR Receipt Collection */}
          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                Final Bill Discount, Initial Payment &amp; MCR Receipt
              </h3>
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-[11px] text-neutral-500">
                  Net Payable:{' '}
                  <strong className="font-mono text-neutral-900 dark:text-neutral-100">
                    {formatCurrency(billingCalc.netPayable)}
                  </strong>
                </span>
                {enteredPaymentPaise !== billingCalc.netPayablePaise && (
                  <button
                    type="button"
                    onClick={() => {
                      paymentAmountTouchedRef.current = true;
                      setPaymentAmountInput(String(billingCalc.netPayable));
                    }}
                    className="text-[11px] font-medium text-neutral-700 dark:text-neutral-300 underline cursor-pointer"
                  >
                    Match Net Payable
                  </button>
                )}
                {enteredPaymentPaise > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      paymentAmountTouchedRef.current = true;
                      setPaymentAmountInput('0');
                    }}
                    className="text-[11px] font-medium text-neutral-500 hover:text-neutral-900 dark:hover:text-white underline cursor-pointer"
                  >
                    Pay ₹0 (Credit/Due)
                  </button>
                )}
              </div>
            </div>

            {/* Discount Configuration Block (ADMIN only; read-only notice for non-Admins) */}
            <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F4F6FA] dark:bg-[#070D1F] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-neutral-900 dark:text-white">
                  Bill Discount {isAdmin ? '(Admin Control)' : '(Admin Only)'}
                </span>
                {isAdmin && maxDiscountPercent < 100 && (
                  <span className="text-[11px] font-mono text-neutral-500">
                    Max Allowed Cap: {maxDiscountPercent}% ({formatCurrency(billingCalc.maxAllowedDiscountAmount)})
                  </span>
                )}
              </div>

              {isAdmin ? (
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                  <div className="sm:col-span-3">
                    <label className="block font-medium mb-1">Discount Mode</label>
                    <div className="inline-flex w-full border border-slate-300 dark:border-neutral-700 rounded overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setDiscountType('FLAT')}
                        className={`flex-1 h-9 font-mono font-semibold cursor-pointer ${
                          discountType === 'FLAT'
                            ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C] dark:text-white'
                            : 'bg-white dark:bg-[#0B132B]/90 text-neutral-700 dark:text-neutral-300'
                        }`}
                      >
                        ₹ Flat
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiscountType('PERCENT')}
                        className={`flex-1 h-9 font-mono font-semibold cursor-pointer ${
                          discountType === 'PERCENT'
                            ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C] dark:text-white'
                            : 'bg-white dark:bg-[#0B132B]/90 text-neutral-700 dark:text-neutral-300'
                        }`}
                      >
                        % Percent
                      </button>
                    </div>
                  </div>

                  <div className="sm:col-span-3">
                    <label htmlFor="wizard-discount-value" className="block font-medium mb-1">
                      {discountType === 'PERCENT' ? 'Discount (%)' : 'Discount (₹)'}
                    </label>
                    <input
                      id="wizard-discount-value"
                      type="number"
                      min={0}
                      max={discountType === 'PERCENT' ? 100 : combinedServiceTotal}
                      step="0.01"
                      value={discountInput}
                      onChange={(e) => setDiscountInput(e.target.value)}
                      className="w-full h-9 px-3 border border-slate-300 dark:border-neutral-700 rounded font-mono bg-white dark:bg-[#0B132B]/90"
                    />
                  </div>

                  <div className="sm:col-span-6">
                    <label htmlFor="wizard-discount-reason" className="block font-medium mb-1">
                      Discount Reason / Note (Optional)
                    </label>
                    <input
                      id="wizard-discount-reason"
                      type="text"
                      value={discountReason}
                      onChange={(e) => setDiscountReason(e.target.value)}
                      placeholder="e.g., Regular Customer, Festival Offer, Bundle Adjustment"
                      className="w-full h-9 px-3 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#0B132B]/90"
                    />
                  </div>
                </div>
              ) : (
                <div className="px-3 py-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B]/90 text-[11px] text-neutral-500">
                  Final bill discounts require Administrator authorization. Standard published tariff applies ({formatCurrency(billingCalc.subtotal)}).
                </div>
              )}

              {!billingValidation.ok && (
                <div
                  role="alert"
                  className="px-2.5 py-1.5 rounded border border-[#E61C24]/25 dark:border-red-800 bg-[#E61C24]/5 dark:bg-red-950/40 text-[#E61C24] dark:text-red-300 text-[11px] font-medium"
                >
                  {billingValidation.error}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 font-mono tabular-nums text-[11px]">
                <div>
                  <div className="text-neutral-500">Subtotal</div>
                  <div className="font-bold text-neutral-900 dark:text-white">{formatCurrency(billingCalc.subtotal)}</div>
                </div>
                <div>
                  <div className="text-neutral-500">
                    Discount {billingCalc.discountType === 'PERCENT' && billingCalc.discountValue > 0 ? `(${billingCalc.discountValue}%)` : ''}
                  </div>
                  <div className="font-bold text-emerald-700 dark:text-emerald-400">
                    -{formatCurrency(billingCalc.discountAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-neutral-500">Net Payable</div>
                  <div className="font-bold text-[#0B132B] dark:text-white">{formatCurrency(billingCalc.netPayable)}</div>
                </div>
                <div>
                  <div className="text-neutral-500">Balance Due</div>
                  <div className={`font-bold ${liveBalanceDuePaise > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                    {formatCurrency(liveBalanceDue)}
                  </div>
                </div>
              </div>
              {billingCalc.netPayablePaise === 0 && (
                <div className="px-2.5 py-1.5 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 text-[11px] font-medium">
                  Net Payable is ₹0.00 — status on submit: <strong>Fully Paid - Zero Payable</strong> (no MCR cash receipt required).
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="initial-payment-amount" className="block font-medium mb-1">
                  Payment Collected Now (₹)
                </label>
                <input
                  id="initial-payment-amount"
                  type="number"
                  min={0}
                  max={billingCalc.netPayable}
                  step="0.01"
                  value={paymentAmountInput}
                  onChange={(e) => {
                    paymentAmountTouchedRef.current = true;
                    setPaymentAmountInput(e.target.value);
                  }}
                  className="w-full h-9 px-3 border border-slate-300 dark:border-neutral-700 rounded font-mono bg-white dark:bg-[#070D1F]"
                />
              </div>
              <div>
                <label htmlFor="initial-payment-method" className="block font-medium mb-1">
                  Method
                </label>
                <select
                  id="initial-payment-method"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as 'Cash' | 'UPI' | 'Card')}
                  className="w-full h-9 px-3 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
                >
                  <option value="Cash">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="Card">Card</option>
                </select>
              </div>
            </div>

            {paymentValidationError && (
              <div
                role="alert"
                className="px-2.5 py-1.5 rounded border border-[#E61C24]/25 dark:border-red-800 bg-[#E61C24]/5 dark:bg-red-950/40 text-[#E61C24] dark:text-red-300 text-[11px] font-medium"
              >
                {paymentValidationError}
              </div>
            )}

            {paymentMethod === 'UPI' && enteredPaymentPaise > 0 && (
              <div>
                <label htmlFor="initial-upi-reference" className="block font-medium mb-1">
                  UPI Reference ID *
                </label>
                <input
                  id="initial-upi-reference"
                  value={upiReference}
                  onChange={(e) => setUpiReference(e.target.value)}
                  placeholder="Enter UPI Transaction / UTR Reference"
                  className="w-full h-9 px-3 border border-slate-300 dark:border-neutral-700 rounded font-mono bg-white dark:bg-[#070D1F]"
                />
              </div>
            )}

            {/* Phase 11: Customer Promised Payment Date (shown only when Balance Due > 0 for ADMIN/MANAGER) */}
            {canSetPromiseDate && liveBalanceDuePaise > 0 && (
              <div className="p-3.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/20 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[#0B132B] dark:text-white">
                      Customer Promised Payment Date (Due: {formatCurrency(liveBalanceDue)})
                    </div>
                    <div className="text-[11px] text-neutral-600 dark:text-neutral-400">
                      Track when the customer commits to pay the remaining balance (Asia/Kolkata).
                    </div>
                  </div>
                  {promisedPaymentDate && (
                    <button
                      type="button"
                      onClick={() => {
                        setPromisedPaymentDate('');
                        setPromiseQuickDays(null);
                        setCustomPromiseDaysInput('');
                        setNextFollowUpDate('');
                      }}
                      className="text-[11px] font-semibold text-neutral-600 dark:text-neutral-300 hover:underline cursor-pointer"
                    >
                      Clear Date
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { label: 'Today', days: 0 },
                    { label: '7 days', days: 7 },
                    { label: '14 days', days: 14 },
                    { label: '30 days', days: 30 },
                  ].map((preset) => {
                    const targetDate = addKolkataDays(todayKolkata, preset.days);
                    const active = promiseQuickDays === preset.days && promisedPaymentDate === targetDate;
                    return (
                      <button
                        key={preset.days}
                        type="button"
                        onClick={() => {
                          setPromiseQuickDays(preset.days);
                          setCustomPromiseDaysInput(String(preset.days));
                          setPromisedPaymentDate(targetDate);
                          if (syncNextFollowUp) {
                            setNextFollowUpDate(targetDate);
                          }
                        }}
                        className={`px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                          active
                            ? 'bg-[#0B132B] text-white border-[#0B132B] dark:bg-[#0D2A6C] dark:text-white'
                            : 'bg-white dark:bg-[#0B132B]/90 border-slate-300 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                  <div className="inline-flex items-center gap-1 ml-1">
                    <input
                      type="number"
                      min={0}
                      max={365}
                      value={customPromiseDaysInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setCustomPromiseDaysInput(raw);
                        const days = Number(raw);
                        if (raw.trim() !== '' && Number.isFinite(days) && days >= 0 && days <= 365) {
                          const whole = Math.trunc(days);
                          const target = addKolkataDays(todayKolkata, whole);
                          setPromiseQuickDays(whole);
                          setPromisedPaymentDate(target);
                          if (syncNextFollowUp) {
                            setNextFollowUpDate(target);
                          }
                        }
                      }}
                      placeholder="Custom days"
                      aria-label="Custom promise days"
                      className="h-7 w-24 px-2 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#0B132B]/90 font-mono text-[11px]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="wizard-promise-date" className="block font-medium mb-1">
                      Promised Payment Date
                    </label>
                    <input
                      id="wizard-promise-date"
                      type="date"
                      min={todayKolkata}
                      max={maxPromiseDate}
                      value={promisedPaymentDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPromisedPaymentDate(val);
                        setPromiseQuickDays(null);
                        setCustomPromiseDaysInput('');
                        if (syncNextFollowUp) {
                          setNextFollowUpDate(val);
                        }
                      }}
                      className="w-full h-9 px-3 border border-slate-300 dark:border-neutral-700 rounded font-mono bg-white dark:bg-[#070D1F]"
                    />
                    {promisedPaymentDate && isValidIsoDateStr(promisedPaymentDate) && (
                      <div className="mt-1 text-[11px] font-mono text-amber-800 dark:text-amber-300">
                        {promiseQuickDays !== null ? `${promiseQuickDays} days → ` : 'Selected → '}
                        {new Date(`${promisedPaymentDate}T00:00:00Z`).toLocaleDateString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          timeZone: 'UTC',
                        })}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="flex items-center gap-2 font-medium mb-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={syncNextFollowUp}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSyncNextFollowUp(checked);
                          if (checked && promisedPaymentDate) {
                            setNextFollowUpDate(promisedPaymentDate);
                          }
                        }}
                      />
                      <span>Set next follow-up date same as promised date</span>
                    </label>
                    <input
                      type="date"
                      min={todayKolkata}
                      max={maxPromiseDate}
                      disabled={syncNextFollowUp}
                      value={syncNextFollowUp ? promisedPaymentDate : nextFollowUpDate}
                      onChange={(e) => setNextFollowUpDate(e.target.value)}
                      aria-label="Next follow-up date"
                      className="w-full h-9 px-3 border border-slate-300 dark:border-neutral-700 rounded font-mono bg-white dark:bg-[#070D1F] disabled:opacity-60"
                    />
                  </div>
                </div>

                {promiseValidationError && (
                  <div
                    role="alert"
                    className="px-2.5 py-1.5 rounded border border-[#E61C24]/25 dark:border-red-800 bg-[#E61C24]/5 dark:bg-red-950/40 text-[#E61C24] dark:text-red-300 text-[11px] font-medium"
                  >
                    {promiseValidationError}
                  </div>
                )}
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-neutral-500">
                Save Draft stores the application without recording any payment, MCR receipt, or reminder.
              </span>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    submitting ||
                    !billingValidation.ok ||
                    (hasPvcSelected && (pvcQuoteLoading || Boolean(pvcQuoteError) || !pvcQuoteData?.hasPvcLines))
                  }
                  onClick={() => handleSubmit('Draft')}
                >
                  Save Draft
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={submitting}
                  disabled={
                    !billingValidation.ok ||
                    Boolean(paymentValidationError) ||
                    Boolean(promiseValidationError) ||
                    (hasPvcSelected && (pvcQuoteLoading || Boolean(pvcQuoteError) || !pvcQuoteData?.hasPvcLines))
                  }
                  onClick={() => handleSubmit('Submitted')}
                >
                  Submit Application
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
