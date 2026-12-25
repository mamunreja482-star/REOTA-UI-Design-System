import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  Search,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/Button';
import { MobileNumberInput, sanitizeIndianMobileInput } from '../../components/MobileNumberInput';
import {
  type BlockAreaType,
  getBlockMunicipalityDropdownOptions,
  getWardDropdownOptions,
  parseWardNumberValue,
  resolveBlockMunicipalityDisplay,
  useBlockMunicipalityMaster,
  useWardMaster,
} from '../../services/blockMunicipalityApi';
import { formatDateIST, getTodayIsoIST } from '../../services/formatters';
import {
  clearFormDraft,
  loadFormDraft,
  saveFormDraft,
} from '../../utils/formDraftStorage';
import {
  isLpgEndpointNotFoundError,
  lpgApi,
  saveLocalLpgCase,
  type LpgCrmConsumerSnapshot,
} from '../../services/lpgApi';
import {
  addIsoDays,
  assertNoIndianOilCredentials,
  generateLpgCaseId,
  type LpgBookingStatus,
  type LpgCaseRecord,
  type LpgConnectionRecord,
  type LpgDistributorRecord,
  type LpgFollowUpSlot,
  type LpgPortalReference,
} from '../../../shared/lpgTypes';

const DRAFT_KEY = 'lpg_new_booking_case_draft_v1';

const DEFAULT_LPG_STATUSES = [
  'Pending Verification',
  'New Booking',
  'Booked',
  'KYC Pending',
  'Under Process',
  'Scheduled for Delivery',
  'Delivered',
  'On Hold',
  'Cancelled',
];

const LPG_PORTAL_SCOPES = [
  { value: 'IOCL_PORTAL', label: 'IOCL / IndianOil Portal' },
  { value: 'SDMS_INDANE', label: 'SDMS / Indane Portal' },
  { value: 'BPCL_PORTAL', label: 'BPCL SmartLine Portal' },
  { value: 'HPCL_PORTAL', label: 'HPCL MyHPGas Portal' },
  { value: 'DBTL_PAHAL', label: 'DBTL / PAHAL Subsidy' },
  { value: 'CITIZEN_PORTAL', label: 'Citizen Portal' },
  { value: 'DISTRICT_FOOD', label: 'District Food Supply' },
  { value: 'OTHER', label: 'Other Department / Ref' },
];

const FOLLOW_UP_PRESET_DAYS = [7, 14, 16, 30, 35, 45];

interface LpgCaseDraftState {
  selectedCustomerId: string;
  beneficiaryName: string;
  guardianName: string;
  mobile: string;
  whatsapp: string;
  whatsappSameAsMobile: boolean;
  village: string;
  areaType: '' | BlockAreaType;
  blockMunicipalityId: string;
  blockMunicipality: string;
  wardId: string;
  wardNo: string;
  district: string;
  pinCode: string;
  country: string;
  serviceCharge: string;
  govtFee: string;
  consumerId: string;
  installationNo: string;
  distributorId: string;
  distributorCustomName: string;
  batchCylinderRef: string;
  portalReferences: LpgPortalReference[];
  initialStatus: string;
  customStatuses: string[];
  followUpSlot: '' | LpgFollowUpSlot;
  followUpIntervalDays: number | null;
  followUpCustomDaysInput: string;
  followUpManualDateInput: string;
  nextFollowUpDate: string;
  aadhaarLast4: string;
  remarks: string;
  smsConsentGranted: boolean;
  whatsappConsentGranted: boolean;
}

export interface NewLpgCaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  consumers: LpgCrmConsumerSnapshot[];
  loadingConsumers?: boolean;
  distributors: LpgDistributorRecord[];
  existingConnections: LpgConnectionRecord[];
  existingCases: LpgCaseRecord[];
  apiOffline?: boolean;
  onSearchConsumers?: (q: string) => Promise<void>;
  onCreated: (record: LpgCaseRecord, message: string) => Promise<void> | void;
}

function mapStatusToApiBookingStatus(statusLabel: string): LpgBookingStatus {
  const s = statusLabel.toLowerCase();
  if (s.includes('draft')) return 'Draft';
  if (s.includes('deliver')) return 'Delivered';
  if (s.includes('cancel')) return 'Cancelled';
  if (s.includes('book') && !s.includes('pending')) return 'Booked';
  return 'Pending Verification';
}

function isOfflineOrNetworkError(err: unknown): boolean {
  if (isLpgEndpointNotFoundError(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const msg = String((err as { message?: string }).message ?? '');
  return (
    /failed to fetch|network\s*error|load failed|ecconnrefused|offline|502|503|504/i.test(msg)
  );
}

export const NewLpgCaseModal: React.FC<NewLpgCaseModalProps> = ({
  isOpen,
  onClose,
  consumers,
  loadingConsumers = false,
  distributors,
  existingConnections,
  existingCases,
  apiOffline = false,
  onSearchConsumers,
  onCreated,
}) => {
  const { records: blockMasterRecords } = useBlockMunicipalityMaster();

  const [customerQuery, setCustomerQuery] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<LpgCrmConsumerSnapshot | null>(null);

  // Section A: Customer / Beneficiary Info
  const [beneficiaryName, setBeneficiaryName] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [mobile, setMobile] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [whatsappSameAsMobile, setWhatsappSameAsMobile] = useState(true);
  const [aadhaarMaskedView, setAadhaarMaskedView] = useState('');
  const [panMaskedView, setPanMaskedView] = useState('');
  const [village, setVillage] = useState('');
  const [areaType, setAreaType] = useState<'' | BlockAreaType>('');
  const [blockMunicipalityId, setBlockMunicipalityId] = useState('');
  const [blockMunicipality, setBlockMunicipality] = useState('');
  const [wardId, setWardId] = useState('');
  const [wardNo, setWardNo] = useState('');
  const [district, setDistrict] = useState('');
  const [pinCode, setPinCode] = useState('');
  const [country, setCountry] = useState('India');

  const { wards: wardMasterRecords } = useWardMaster(blockMunicipalityId || undefined);

  // Section B: Service Charges (strictly blank by default — no forced defaults)
  const [serviceCharge, setServiceCharge] = useState('');
  const [govtFee, setGovtFee] = useState('');

  // Section C: LPG Details & References
  const [consumerId, setConsumerId] = useState('');
  const [installationNo, setInstallationNo] = useState('');
  const [distributorId, setDistributorId] = useState('');
  const [distributorCustomName, setDistributorCustomName] = useState('');
  const [batchCylinderRef, setBatchCylinderRef] = useState('');
  const [portalReferences, setPortalReferences] = useState<LpgPortalReference[]>([
    { scope: 'IOCL_PORTAL', refNo: '' },
  ]);

  // Status & Follow-up
  const [initialStatus, setInitialStatus] = useState('Pending Verification');
  const [customStatuses, setCustomStatuses] = useState<string[]>([]);
  const [addingStatusOpen, setAddingStatusOpen] = useState(false);
  const [newCustomStatusLabel, setNewCustomStatusLabel] = useState('');
  const [customStatusError, setCustomStatusError] = useState<string | null>(null);
  const [followUpSlot, setFollowUpSlot] = useState<'' | LpgFollowUpSlot>('');
  const [followUpIntervalDays, setFollowUpIntervalDays] = useState<number | null>(null);
  const [followUpCustomDaysInput, setFollowUpCustomDaysInput] = useState('');
  const [followUpManualDateInput, setFollowUpManualDateInput] = useState('');
  const [nextFollowUpDate, setNextFollowUpDate] = useState('');

  // Remarks & Consents
  const [aadhaarLast4, setAadhaarLast4] = useState('');
  const [remarks, setRemarks] = useState('');
  const [smsConsentGranted, setSmsConsentGranted] = useState(false);
  const [whatsappConsentGranted, setWhatsappConsentGranted] = useState(false);

  const [submitError, setSubmitError] = useState('');
  const [savingCreate, setSavingCreate] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  const resetFormState = () => {
    setCustomerQuery('');
    setSelectedCustomer(null);
    setBeneficiaryName('');
    setGuardianName('');
    setMobile('');
    setWhatsapp('');
    setWhatsappSameAsMobile(true);
    setAadhaarMaskedView('');
    setPanMaskedView('');
    setVillage('');
    setAreaType('');
    setBlockMunicipalityId('');
    setBlockMunicipality('');
    setWardId('');
    setWardNo('');
    setDistrict('');
    setPinCode('');
    setCountry('India');
    setServiceCharge('');
    setGovtFee('');
    setConsumerId('');
    setInstallationNo('');
    setDistributorId('');
    setDistributorCustomName('');
    setBatchCylinderRef('');
    setPortalReferences([{ scope: 'IOCL_PORTAL', refNo: '' }]);
    setInitialStatus('Pending Verification');
    setAddingStatusOpen(false);
    setNewCustomStatusLabel('');
    setCustomStatusError(null);
    setFollowUpSlot('');
    setFollowUpIntervalDays(null);
    setFollowUpCustomDaysInput('');
    setFollowUpManualDateInput('');
    setNextFollowUpDate('');
    setAadhaarLast4('');
    setRemarks('');
    setSmsConsentGranted(false);
    setWhatsappConsentGranted(false);
    setSubmitError('');
  };

  // Restore session draft on open
  useEffect(() => {
    if (!isOpen) {
      setHydrated(false);
      return;
    }
    setSubmitError('');
    const draft = loadFormDraft<LpgCaseDraftState>(DRAFT_KEY);
    if (draft) {
      setBeneficiaryName(draft.beneficiaryName || '');
      setGuardianName(draft.guardianName || '');
      setMobile(draft.mobile || '');
      setWhatsapp(draft.whatsapp || '');
      setWhatsappSameAsMobile(draft.whatsappSameAsMobile ?? true);
      setVillage(draft.village || '');
      setAreaType(draft.areaType || '');
      setBlockMunicipalityId(draft.blockMunicipalityId || '');
      setBlockMunicipality(draft.blockMunicipality || '');
      setWardId(draft.wardId || '');
      setWardNo(draft.wardNo || '');
      setDistrict(draft.district || '');
      setPinCode(draft.pinCode || '');
      setCountry(draft.country || 'India');
      setServiceCharge(draft.serviceCharge ?? '');
      setGovtFee(draft.govtFee ?? '');
      setConsumerId(draft.consumerId || '');
      setInstallationNo(draft.installationNo || '');
      setDistributorId(draft.distributorId || '');
      setDistributorCustomName(draft.distributorCustomName || '');
      setBatchCylinderRef(draft.batchCylinderRef || '');
      setPortalReferences(
        Array.isArray(draft.portalReferences) && draft.portalReferences.length > 0
          ? draft.portalReferences
          : [{ scope: 'IOCL_PORTAL', refNo: '' }]
      );
      setInitialStatus(draft.initialStatus || 'Pending Verification');
      setCustomStatuses(Array.isArray(draft.customStatuses) ? draft.customStatuses : []);
      setFollowUpSlot(draft.followUpSlot || '');
      setFollowUpIntervalDays(draft.followUpIntervalDays ?? null);
      setFollowUpCustomDaysInput(draft.followUpCustomDaysInput || '');
      setFollowUpManualDateInput(draft.followUpManualDateInput || '');
      setNextFollowUpDate(draft.nextFollowUpDate || '');
      setAadhaarLast4(draft.aadhaarLast4 || '');
      setRemarks(draft.remarks || '');
      setSmsConsentGranted(Boolean(draft.smsConsentGranted));
      setWhatsappConsentGranted(Boolean(draft.whatsappConsentGranted));
      if (draft.selectedCustomerId) {
        const matched = consumers.find((c) => c.customerId === draft.selectedCustomerId) || null;
        if (matched) {
          setSelectedCustomer(matched);
          setAadhaarMaskedView(
            matched.aadhaarMasked || (matched.aadhaarLast4 ? `XXXX-XXXX-${matched.aadhaarLast4}` : '')
          );
          setPanMaskedView(matched.panMasked || '');
        }
      }
    }
    setHydrated(true);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Persist draft automatically while open
  useEffect(() => {
    if (!isOpen || !hydrated) return;
    const draft: LpgCaseDraftState = {
      selectedCustomerId: selectedCustomer?.customerId || '',
      beneficiaryName,
      guardianName,
      mobile,
      whatsapp,
      whatsappSameAsMobile,
      village,
      areaType,
      blockMunicipalityId,
      blockMunicipality,
      wardId,
      wardNo,
      district,
      pinCode,
      country,
      serviceCharge,
      govtFee,
      consumerId,
      installationNo,
      distributorId,
      distributorCustomName,
      batchCylinderRef,
      portalReferences,
      initialStatus,
      customStatuses,
      followUpSlot,
      followUpIntervalDays,
      followUpCustomDaysInput,
      followUpManualDateInput,
      nextFollowUpDate,
      aadhaarLast4,
      remarks,
      smsConsentGranted,
      whatsappConsentGranted,
    };
    saveFormDraft(DRAFT_KEY, draft);
  }, [
    isOpen,
    hydrated,
    selectedCustomer,
    beneficiaryName,
    guardianName,
    mobile,
    whatsapp,
    whatsappSameAsMobile,
    village,
    areaType,
    blockMunicipalityId,
    blockMunicipality,
    wardId,
    wardNo,
    district,
    pinCode,
    country,
    serviceCharge,
    govtFee,
    consumerId,
    installationNo,
    distributorId,
    distributorCustomName,
    batchCylinderRef,
    portalReferences,
    initialStatus,
    customStatuses,
    followUpSlot,
    followUpIntervalDays,
    followUpCustomDaysInput,
    followUpManualDateInput,
    nextFollowUpDate,
    aadhaarLast4,
    remarks,
    smsConsentGranted,
    whatsappConsentGranted,
  ]);

  // Debounced server search when user types in customer search
  useEffect(() => {
    if (!isOpen || !onSearchConsumers) return;
    const trimmed = customerQuery.trim();
    if (!trimmed) return;
    const timer = window.setTimeout(() => {
      void onSearchConsumers(trimmed);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [customerQuery, isOpen, onSearchConsumers]);

  const filteredCustomers = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    if (!q) return consumers;
    return consumers.filter((cust) => {
      const hay = [
        cust.customerId,
        cust.erpRefNo,
        cust.fullName,
        cust.fatherOrHusbandName,
        cust.mobile,
        cust.village,
        cust.district,
        cust.pinCode,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [consumers, customerQuery]);

  const handleSelectCustomer = (cust: LpgCrmConsumerSnapshot) => {
    setSelectedCustomer(cust);
    setBeneficiaryName(cust.fullName || '');
    setGuardianName(cust.fatherOrHusbandName || '');
    const cleanMob = sanitizeIndianMobileInput(cust.mobile || '');
    setMobile(cleanMob);
    const cleanWa = sanitizeIndianMobileInput(cust.whatsapp || '');
    if (cleanWa && cleanWa !== cleanMob) {
      setWhatsappSameAsMobile(false);
      setWhatsapp(cleanWa);
    } else {
      setWhatsappSameAsMobile(true);
      setWhatsapp(cleanMob);
    }
    const last4 = String(cust.aadhaarLast4 || '').replace(/\D/g, '').slice(-4);
    setAadhaarLast4(last4);
    setAadhaarMaskedView(cust.aadhaarMasked || (last4 ? `XXXX-XXXX-${last4}` : ''));
    setPanMaskedView(cust.panMasked || '');
    setVillage(cust.village || '');
    const resolvedBlock = resolveBlockMunicipalityDisplay(blockMasterRecords, cust);
    setAreaType(cust.areaType || (resolvedBlock.areaType as '' | BlockAreaType) || '');
    setBlockMunicipalityId(cust.blockMunicipalityId || '');
    setBlockMunicipality(resolvedBlock.blockMunicipality || cust.blockMunicipality || '');
    setWardId(cust.wardId || '');
    setWardNo(cust.wardNo || '');
    setDistrict(cust.district || '');
    setPinCode(String(cust.pinCode || '').replace(/\D/g, '').slice(0, 6));
    setCountry(cust.country || 'India');
    setSmsConsentGranted(Boolean(cust.smsConsent));
    setWhatsappConsentGranted(Boolean(cust.whatsappConsent));
    setSubmitError('');

    // Pre-fill LPG fields from synced CRM lpgProfile (falling back to existing connection)
    const existingConn = existingConnections.find((c) => c.customerId === cust.customerId);
    const lpgSource = cust.lpgProfile ?? existingConn;
    if (lpgSource) {
      if (!consumerId && lpgSource.consumerNumber) {
        const digits = lpgSource.consumerNumber.replace(/\D/g, '').slice(0, 9);
        if (digits) setConsumerId(digits);
      }
      if (!installationNo && lpgSource.svNumber) {
        const svDigits = lpgSource.svNumber.replace(/\D/g, '').slice(0, 8);
        if (svDigits) setInstallationNo(svDigits);
      }
      if (!distributorId && lpgSource.distributorId) {
        setDistributorId(lpgSource.distributorId);
      }
    }
  };

  // Duplicate case / connection detection
  const duplicateMatches = useMemo(() => {
    const cleanConsumer = consumerId.replace(/\D/g, '');
    const cleanMobile = mobile.replace(/\D/g, '');
    const matches: Array<{ id: string; label: string; status: string; reasons: string[] }> = [];

    for (const c of existingCases) {
      const reasons: string[] = [];
      if (selectedCustomer?.customerId && c.customerId === selectedCustomer.customerId) {
        reasons.push('Customer ID');
      }
      if (cleanConsumer.length === 9 && c.consumerId === cleanConsumer) {
        reasons.push('Consumer ID');
      }
      if (cleanMobile.length === 10 && c.mobile === cleanMobile) {
        reasons.push('Mobile');
      }
      if (reasons.length > 0) {
        matches.push({
          id: c.caseId,
          label: `${c.caseId} — ${c.beneficiaryName}`,
          status: c.status,
          reasons,
        });
      }
    }

    if (cleanConsumer.length === 9) {
      for (const conn of existingConnections) {
        if (conn.consumerNumber.replace(/\D/g, '') === cleanConsumer) {
          matches.push({
            id: conn.connectionId,
            label: `${conn.consumerNumber} (Existing Connection)`,
            status: conn.activeStatus,
            reasons: ['Consumer ID'],
          });
        }
      }
    }

    return matches;
  }, [consumerId, mobile, selectedCustomer, existingCases, existingConnections]);

  const statusOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const s of [...DEFAULT_LPG_STATUSES, ...customStatuses]) {
      const clean = s.trim();
      if (!clean || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      list.push(clean);
    }
    return list;
  }, [customStatuses]);

  const handleSaveCustomStatus = () => {
    const label = newCustomStatusLabel.trim();
    if (label.length < 2) {
      setCustomStatusError('Enter at least 2 characters for the status name.');
      return;
    }
    if (statusOptions.some((s) => s.toLowerCase() === label.toLowerCase())) {
      setCustomStatusError('That status already exists.');
      return;
    }
    setCustomStatuses((prev) => [...prev, label]);
    setInitialStatus(label);
    setNewCustomStatusLabel('');
    setCustomStatusError(null);
    setAddingStatusOpen(false);
  };

  const handleSelectQuickFollowUpDays = (days: number) => {
    const today = getTodayIsoIST();
    setFollowUpIntervalDays(days);
    setFollowUpCustomDaysInput('');
    setFollowUpManualDateInput('');
    setNextFollowUpDate(addIsoDays(today, days));
  };

  const handleCustomFollowUpDaysChange = (val: string) => {
    const clean = val.replace(/\D/g, '').slice(0, 4);
    setFollowUpCustomDaysInput(clean);
    setFollowUpManualDateInput('');
    if (!clean) {
      setFollowUpIntervalDays(null);
      setNextFollowUpDate('');
      return;
    }
    const n = Number.parseInt(clean, 10);
    if (Number.isFinite(n) && n >= 0 && n <= 3650) {
      setFollowUpIntervalDays(n);
      setNextFollowUpDate(addIsoDays(getTodayIsoIST(), n));
    }
  };

  const handleManualFollowUpDateChange = (iso: string) => {
    setFollowUpManualDateInput(iso);
    setFollowUpCustomDaysInput('');
    setFollowUpIntervalDays(null);
    setNextFollowUpDate(iso);
  };

  const handleClearFollowUpSelection = () => {
    setFollowUpIntervalDays(null);
    setFollowUpCustomDaysInput('');
    setFollowUpManualDateInput('');
    setNextFollowUpDate('');
  };

  const statusSuggestion = useMemo(() => {
    const st = initialStatus.toLowerCase();
    if (st.includes('new') || st.includes('draft')) {
      return 'Verify consumer ID, confirm KYC checklist, capture consent, and set an initial follow-up slot.';
    }
    if (st.includes('pending') || st.includes('hold') || st.includes('kyc')) {
      return 'List pending documents or agency confirmation details in remarks and schedule a reminder date.';
    }
    if (st.includes('book') || st.includes('process') || st.includes('schedul')) {
      return 'Record the official portal booking reference and schedule a delivery check follow-up.';
    }
    if (st.includes('deliver')) {
      return 'Confirm cylinder serial reference, fee settlement, and notify the customer.';
    }
    if (st.includes('cancel')) {
      return 'Record the official cancellation reason in intake notes before saving.';
    }
    return 'Record portal reference details and confirm the customer follow-up date.';
  }, [initialStatus]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');

    if (!selectedCustomer?.customerId) {
      setSubmitError('Select an existing Customer from the Single CRM Master list first.');
      return;
    }
    if (!beneficiaryName.trim()) {
      setSubmitError('Full Name is required.');
      return;
    }
    const cleanMobile = mobile.replace(/\D/g, '');
    if (cleanMobile.length !== 10) {
      setSubmitError('Enter a valid 10-digit Mobile number.');
      return;
    }
    const effectiveWhatsapp = (whatsappSameAsMobile ? cleanMobile : whatsapp).replace(/\D/g, '');
    if (effectiveWhatsapp && effectiveWhatsapp.length !== 10) {
      setSubmitError('WhatsApp number must be 10 digits or left blank.');
      return;
    }
    if (pinCode && pinCode.replace(/\D/g, '').length !== 6) {
      setSubmitError('PIN Code must be 6 digits when provided.');
      return;
    }
    const cleanConsumerId = consumerId.replace(/\D/g, '');
    if (cleanConsumerId.length !== 9) {
      setSubmitError('Consumer ID must be exactly 9 digits.');
      return;
    }
    const rawInstall = installationNo.replace(/\D/g, '');
    if (rawInstall && rawInstall.length !== 8) {
      setSubmitError('Installation No must be exactly 8 digits when provided (or leave blank to default to Consumer ID).');
      return;
    }
    const effectiveInstallationNo = rawInstall || cleanConsumerId;

    const cleanAadhaarLast4 = aadhaarLast4.replace(/\D/g, '');
    if (cleanAadhaarLast4 && cleanAadhaarLast4.length !== 4) {
      setSubmitError('Aadhaar Last 4 Digits must be strictly 4 digits (never enter full 12-digit Aadhaar).');
      return;
    }

    const parsedServiceCharge =
      serviceCharge.trim() === '' ? null : Number(serviceCharge);
    if (
      parsedServiceCharge !== null &&
      (!Number.isFinite(parsedServiceCharge) || parsedServiceCharge < 0)
    ) {
      setSubmitError('CSC Service Charge must be a valid non-negative amount.');
      return;
    }
    const parsedGovtFee = govtFee.trim() === '' ? null : Number(govtFee);
    if (parsedGovtFee !== null && (!Number.isFinite(parsedGovtFee) || parsedGovtFee < 0)) {
      setSubmitError('Govt / Agency Fee must be a valid non-negative amount.');
      return;
    }

    const cleanRefs = portalReferences
      .map((r) => ({ scope: r.scope.trim(), refNo: r.refNo.trim() }))
      .filter((r) => r.scope && r.refNo);

    const matchedDistributor = distributors.find((d) => d.distributorId === distributorId);
    const resolvedDistributorName =
      matchedDistributor?.name || distributorCustomName.trim() || '';

    const payloadCheck = {
      customerId: selectedCustomer.customerId,
      consumerId: cleanConsumerId,
      installationNo: effectiveInstallationNo,
      distributorName: resolvedDistributorName,
      batchCylinderRef: batchCylinderRef.trim(),
      remarks: remarks.trim(),
      portalReferences: cleanRefs,
    };

    try {
      assertNoIndianOilCredentials(payloadCheck);
    } catch (credErr) {
      setSubmitError((credErr as Error).message);
      return;
    }

    setSavingCreate(true);
    const nowIso = new Date().toISOString();
    let caseId = generateLpgCaseId(
      existingCases.map((c) => c.caseId),
      new Date(nowIso)
    );
    let syncState: LpgCaseRecord['syncState'] = 'local-draft';
    let linkedConnectionId: string | undefined;
    let linkedBookingId: string | undefined;
    let feedbackMsg = `Saved LPG case ${caseId} locally as offline snapshot.`;

    try {
      if (!apiOffline) {
        try {
          let conn = existingConnections.find(
            (c) =>
              c.customerId === selectedCustomer.customerId &&
              c.consumerNumber.replace(/\D/g, '') === cleanConsumerId
          );
          if (!conn) {
            conn = await lpgApi.createConnection({
              customerId: selectedCustomer.customerId,
              consumerNumber: cleanConsumerId,
              lpgId: '',
              connectionType: 'Domestic 14.2 kg',
              category: 'General',
              distributorId: distributorId || distributors[0]?.distributorId || '',
              svNumber: effectiveInstallationNo,
              connectionDate: getTodayIsoIST(),
              kycStatus: 'Pending',
              appRegistrationStatus: 'Not Using App',
              appRegistrationNote: 'Credentials intentionally never collected.',
            });
          }
          linkedConnectionId = conn.connectionId;

          const booking = await lpgApi.createBooking({
            connectionId: conn.connectionId,
            customerId: selectedCustomer.customerId,
            cylinderType: '14.2 kg Domestic',
            bookingDate: getTodayIsoIST(),
            status: mapStatusToApiBookingStatus(initialStatus),
            officialBookingRef: cleanRefs[0]?.refNo || '',
            cylinderAmount: parsedGovtFee ?? 0,
            serviceFee: parsedServiceCharge ?? 0,
            paymentMode: 'Due',
            notes: [
              batchCylinderRef.trim() ? `Batch/Ref: ${batchCylinderRef.trim()}` : '',
              `InstallNo: ${effectiveInstallationNo}`,
              nextFollowUpDate ? `Follow-up: ${nextFollowUpDate}${followUpSlot ? ` (${followUpSlot})` : ''}` : '',
              remarks.trim(),
            ]
              .filter(Boolean)
              .join(' | '),
          });
          linkedBookingId = booking.bookingId;
          if (booking.internalErpRef) {
            caseId = booking.internalErpRef;
          }
          syncState = 'synced';
          feedbackMsg = `Created LPG case ${caseId} and synced snapshot.`;
        } catch (apiErr) {
          if (!isOfflineOrNetworkError(apiErr)) {
            setSubmitError((apiErr as Error).message || 'Unable to create LPG booking.');
            setSavingCreate(false);
            return;
          }
          syncState = 'local-draft';
          feedbackMsg = `LPG API unavailable — saved ${caseId} as local draft snapshot.`;
        }
      }

      const record: LpgCaseRecord = {
        caseId,
        customerId: selectedCustomer.customerId,
        beneficiaryName: beneficiaryName.trim(),
        guardianName: guardianName.trim(),
        mobile: cleanMobile,
        whatsapp: effectiveWhatsapp,
        whatsappSameAsMobile,
        aadhaarLast4: cleanAadhaarLast4,
        village: village.trim(),
        areaType,
        blockMunicipalityId,
        blockMunicipality: blockMunicipality.trim(),
        wardId,
        wardNo: wardNo.trim(),
        district: district.trim(),
        pinCode: pinCode.replace(/\D/g, '').slice(0, 6),
        country: country.trim() || 'India',
        serviceCharge: parsedServiceCharge,
        govtFee: parsedGovtFee,
        consumerId: cleanConsumerId,
        installationNo: effectiveInstallationNo,
        distributorId,
        distributorName: resolvedDistributorName,
        batchCylinderRef: batchCylinderRef.trim(),
        portalReferences: cleanRefs,
        status: initialStatus,
        followUpSlot,
        followUpIntervalDays,
        nextFollowUpDate,
        remarks: remarks.trim(),
        smsConsent: smsConsentGranted,
        whatsappConsent: whatsappConsentGranted,
        syncState,
        linkedConnectionId,
        linkedBookingId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      saveLocalLpgCase(record);
      clearFormDraft(DRAFT_KEY);
      resetFormState();
      await onCreated(record, feedbackMsg);
      onClose();
    } finally {
      setSavingCreate(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="New LPG Booking / Case"
      description="Link an existing Single CRM Master customer first (never creates duplicate Customers). Temporary Case ID is generated atomically by Financial Year."
      size="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        {submitError && (
          <div
            role="alert"
            className="p-3 rounded-md bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-red-800 dark:text-red-200 flex items-start justify-between gap-2"
          >
            <span>{submitError}</span>
            <button
              type="button"
              onClick={() => setSubmitError('')}
              className="underline font-semibold cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Step 1: Existing Customer Selector */}
        <div className="p-3.5 rounded-md bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
              <UserCheck className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              <span>1. Select Existing Customer from Register (Auto-Fills Beneficiary Details) *</span>
            </label>
            {selectedCustomer && (
              <div className="flex items-center gap-2">
                <span className="font-mono text-emerald-700 dark:text-emerald-400 font-semibold flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Linked: {selectedCustomer.customerId}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCustomer(null);
                    setAadhaarMaskedView('');
                    setPanMaskedView('');
                  }}
                  className="text-[11px] px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Clear
                </button>
              </div>
            )}
          </div>

          {selectedCustomer && (
            <div className="px-2.5 py-1.5 rounded bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-[11px] text-emerald-900 dark:text-emerald-200">
              <span className="font-mono font-semibold">{selectedCustomer.customerId}</span> ·{' '}
              <span className="font-semibold">{selectedCustomer.fullName}</span>
              {selectedCustomer.fatherOrHusbandName
                ? ` (C/O ${selectedCustomer.fatherOrHusbandName})`
                : ''}{' '}
              · <span className="font-mono">{selectedCustomer.mobile}</span>
              {(() => {
                const resolvedSelBlock = resolveBlockMunicipalityDisplay(
                  blockMasterRecords,
                  selectedCustomer
                );
                const addr = [
                  selectedCustomer.village,
                  resolvedSelBlock.blockMunicipality,
                  selectedCustomer.district,
                  selectedCustomer.pinCode,
                ]
                  .filter(Boolean)
                  .join(', ');
                return addr ? ` · ${addr}` : '';
              })()}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={customerQuery}
                onChange={(e) => setCustomerQuery(e.target.value)}
                placeholder="Search by Customer ID / Name / Mobile Number / Village..."
                className="w-full h-9 pl-9 pr-3 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <select
              aria-label="Select Customer from Register"
              value={selectedCustomer?.customerId || ''}
              onChange={(e) => {
                const found = filteredCustomers.find((c) => c.customerId === e.target.value);
                if (found) handleSelectCustomer(found);
              }}
              className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
            >
              <option value="">
                {loadingConsumers
                  ? 'Loading Customers register...'
                  : `Select Customer (${filteredCustomers.length} loaded)...`}
              </option>
              {filteredCustomers.map((cust) => (
                <option key={cust.customerId} value={cust.customerId}>
                  {cust.customerId} · {cust.fullName} ({cust.mobile})
                  {cust.village ? ` · ${cust.village}` : ''}
                </option>
              ))}
            </select>
          </div>

          {loadingConsumers ? (
            <div className="text-slate-500">Searching ERP customers...</div>
          ) : filteredCustomers.length > 0 ? (
            <div className="max-h-32 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-950">
              {filteredCustomers.map((cust) => {
                const chosen = selectedCustomer?.customerId === cust.customerId;
                const addressLine = [
                  cust.village,
                  resolveBlockMunicipalityDisplay(blockMasterRecords, cust).blockMunicipality,
                  cust.district,
                  cust.pinCode,
                ]
                  .filter(Boolean)
                  .join(', ');
                return (
                  <button
                    key={cust.customerId}
                    type="button"
                    onClick={() => handleSelectCustomer(cust)}
                    className={`w-full px-3 py-2 text-left flex flex-wrap items-center justify-between gap-2 cursor-pointer transition-colors ${
                      chosen
                        ? 'bg-amber-50 dark:bg-amber-950/35 text-slate-900 dark:text-white'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-900'
                    }`}
                  >
                    <span>
                      <span className="font-mono font-semibold">{cust.customerId}</span> ·{' '}
                      <span className="font-semibold">{cust.fullName}</span>
                      {cust.fatherOrHusbandName ? ` (C/O ${cust.fatherOrHusbandName})` : ''} (
                      {cust.mobile})
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {addressLine || 'Address not set'}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="text-[11px] text-slate-500">
              No matching Customer found. Register the Customer in the Customers directory first if needed.
            </div>
          )}
        </div>

        {/* Duplicate Open Case / Connection Warning */}
        {duplicateMatches.length > 0 && (
          <div className="p-3 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 space-y-1.5 text-amber-950 dark:text-amber-100">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0" />
              <span>Existing LPG Record Notice ({duplicateMatches.length} match)</span>
            </div>
            <div className="space-y-1 text-[11px]">
              {duplicateMatches.map((m) => (
                <div key={m.id} className="font-mono">
                  {m.label} [{m.status}] · Matched: {m.reasons.join(', ')}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Section A — Customer / Beneficiary Info */}
        <div className="p-3.5 rounded-md bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="font-semibold text-slate-900 dark:text-white">
            A. Customer / Beneficiary Info
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="block font-medium mb-1">Temporary Application ID</label>
              <input
                readOnly
                value="Auto-generated FY Atomic ID (LPG-YYYY-YY-######)"
                className="w-full h-9 px-2.5 font-mono text-[11px] bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-500 dark:text-slate-400"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Linked Customer ID *</label>
              <input
                readOnly
                value={selectedCustomer?.customerId || 'Select Customer above'}
                className="w-full h-9 px-2.5 font-mono bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Full Name *</label>
              <input
                required
                value={beneficiaryName}
                onChange={(e) => setBeneficiaryName(e.target.value)}
                className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Father / Husband Name</label>
              <input
                value={guardianName}
                onChange={(e) => setGuardianName(e.target.value)}
                placeholder="Editable if missing on Customer"
                className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Mobile *</label>
              <MobileNumberInput
                required
                value={mobile}
                onChange={(val) => {
                  setMobile(val);
                  if (whatsappSameAsMobile) {
                    setWhatsapp(val);
                  }
                }}
                aria-label="Beneficiary Mobile Number"
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="block font-medium">WhatsApp Number</label>
                <label className="inline-flex items-center gap-1 text-[11px] font-normal cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={whatsappSameAsMobile}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setWhatsappSameAsMobile(checked);
                      if (checked) {
                        setWhatsapp(mobile);
                      }
                    }}
                  />
                  <span>Same as Mobile Number</span>
                </label>
              </div>
              <MobileNumberInput
                value={whatsappSameAsMobile ? mobile : whatsapp}
                onChange={(val) => setWhatsapp(val)}
                disabled={whatsappSameAsMobile}
                aria-label="Beneficiary WhatsApp Number"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Aadhaar (Masked)</label>
              <input
                readOnly
                aria-label="Aadhaar Masked"
                value={aadhaarMaskedView}
                placeholder="Not stored on CRM"
                className="w-full h-9 px-2.5 font-mono bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-200"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">PAN (Masked)</label>
              <input
                readOnly
                aria-label="PAN Masked"
                value={panMaskedView}
                placeholder="Not stored on CRM"
                className="w-full h-9 px-2.5 font-mono bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-700 dark:text-slate-200"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Village / Locality</label>
              <input
                value={village}
                onChange={(e) => setVillage(e.target.value)}
                placeholder="Editable for this case"
                className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Area Type</label>
              <select
                aria-label="LPG Area Type"
                value={areaType}
                onChange={(e) => {
                  const nextArea = e.target.value as '' | BlockAreaType;
                  setAreaType(nextArea);
                  setBlockMunicipalityId('');
                  setBlockMunicipality('');
                  setWardId('');
                  setWardNo('');
                }}
                className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              >
                <option value="">Select Area Type</option>
                <option value="Rural">Rural Block</option>
                <option value="Urban">Urban Municipality</option>
              </select>
            </div>
            <div>
              <label className="block font-medium mb-1">Block / Municipality</label>
              {(() => {
                const blockOptions = getBlockMunicipalityDropdownOptions(
                  blockMasterRecords,
                  areaType,
                  null
                );
                const selectedOptId =
                  blockOptions.find((opt) => opt.id === blockMunicipalityId)?.id ||
                  blockOptions.find(
                    (opt) =>
                      blockMunicipality &&
                      opt.name.toLowerCase() === blockMunicipality.trim().toLowerCase()
                  )?.id ||
                  '';
                const selectedCustResolved = selectedCustomer
                  ? resolveBlockMunicipalityDisplay(blockMasterRecords, selectedCustomer)
                  : null;
                return (
                  <>
                    <select
                      aria-label="LPG Block / Municipality"
                      disabled={!areaType}
                      value={selectedOptId}
                      onChange={(e) => {
                        const chosen = blockOptions.find((opt) => opt.id === e.target.value);
                        setBlockMunicipalityId(chosen?.id || '');
                        setBlockMunicipality(chosen?.name || '');
                        setWardId('');
                        setWardNo('');
                      }}
                      className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md disabled:opacity-60 focus:outline-none focus:border-amber-600"
                    >
                      <option value="">
                        {areaType ? 'Select Block / Municipality' : 'Select Area Type first'}
                      </option>
                      {blockOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {selectedCustResolved?.masterStatus === 'Inactive' && !blockMunicipalityId && (
                      <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                        Customer&apos;s linked block ({selectedCustResolved.blockMunicipality}) is inactive — select an Active block above.
                      </p>
                    )}
                  </>
                );
              })()}
            </div>
            <div>
              <label className="block font-medium mb-1">Ward</label>
              {(() => {
                const hasActiveUrbanWards =
                  areaType === 'Urban' &&
                  Boolean(blockMunicipalityId) &&
                  wardMasterRecords.some(
                    (w) => w.municipalityId === blockMunicipalityId && w.status === 'Active'
                  );
                if (hasActiveUrbanWards) {
                  const wardOptions = getWardDropdownOptions(
                    wardMasterRecords,
                    blockMunicipalityId,
                    { wardId, wardNo }
                  );
                  const wardNum = parseWardNumberValue(wardNo);
                  const selectedWardVal =
                    wardOptions.find((opt) => wardId && opt.wardId === wardId)?.wardId ||
                    wardOptions.find(
                      (opt) =>
                        wardNo &&
                        (opt.storedValue.toLowerCase() === wardNo.trim().toLowerCase() ||
                          opt.wardNo === wardNo.trim() ||
                          (wardNum !== null && parseWardNumberValue(opt.wardNo) === wardNum))
                    )?.wardId ||
                    '';
                  return (
                    <select
                      aria-label="LPG Ward"
                      value={selectedWardVal}
                      onChange={(e) => {
                        const chosen = wardOptions.find((opt) => opt.wardId === e.target.value);
                        setWardId(chosen && !chosen.isLegacyUnmatched ? chosen.wardId : '');
                        setWardNo(chosen?.storedValue || '');
                      }}
                      className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                    >
                      <option value="">Select Ward</option>
                      {wardOptions.map((opt) => (
                        <option key={opt.wardId} value={opt.wardId}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  );
                }
                return (
                  <input
                    aria-label="LPG Ward"
                    value={wardNo}
                    onChange={(e) => {
                      setWardNo(e.target.value);
                      setWardId('');
                    }}
                    placeholder="Ward (editable for this case)"
                    className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                  />
                );
              })()}
            </div>
            <div>
              <label className="block font-medium mb-1">District</label>
              <input
                value={district}
                onChange={(e) => setDistrict(e.target.value)}
                className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">PIN Code (6 digits)</label>
              <input
                maxLength={6}
                inputMode="numeric"
                value={pinCode}
                onChange={(e) => setPinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6-digit PIN"
                className="w-full h-9 px-2.5 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Country / Region</label>
              <input
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="Country / Region"
                className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
          </div>
        </div>

        {/* Section B — Service Charges (no forced defaults) */}
        <div className="p-3.5 rounded-md bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="font-semibold text-slate-900 dark:text-white">
            B. Service Charges
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium mb-1">CSC Service Charge (₹ Optional)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={serviceCharge}
                onChange={(e) => setServiceCharge(e.target.value)}
                placeholder="Blank (no default)"
                className="w-full h-9 px-2.5 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Govt / Agency Fee (₹ Optional)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={govtFee}
                onChange={(e) => setGovtFee(e.target.value)}
                placeholder="Blank (no default)"
                className="w-full h-9 px-2.5 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
          </div>
        </div>

        {/* Section C — LPG Details & References */}
        <div className="p-3.5 rounded-md bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="font-semibold text-slate-900 dark:text-white">
            C. LPG Details &amp; References
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block font-medium mb-1">Consumer ID * (9 digits)</label>
              <input
                required
                maxLength={9}
                inputMode="numeric"
                aria-label="Consumer ID"
                value={consumerId}
                onChange={(e) => setConsumerId(e.target.value.replace(/\D/g, '').slice(0, 9))}
                placeholder="9-digit Consumer ID"
                className="w-full h-9 px-2.5 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Installation No (8 digits)</label>
              <input
                maxLength={8}
                inputMode="numeric"
                aria-label="Installation No"
                value={installationNo}
                onChange={(e) => setInstallationNo(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder="Defaults to Consumer ID"
                className="w-full h-9 px-2.5 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Distributor / Agency</label>
              {distributors.length > 0 ? (
                <select
                  aria-label="Distributor / Agency"
                  value={distributorId}
                  onChange={(e) => {
                    setDistributorId(e.target.value);
                    if (e.target.value) setDistributorCustomName('');
                  }}
                  className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                >
                  <option value="">Select Distributor / Agency</option>
                  {distributors.map((d) => (
                    <option key={d.distributorId} value={d.distributorId}>
                      {d.name} ({d.code})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label="Distributor / Agency"
                  value={distributorCustomName}
                  onChange={(e) => setDistributorCustomName(e.target.value)}
                  placeholder="Enter Distributor / Agency"
                  className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                />
              )}
            </div>
            <div>
              <label className="block font-medium mb-1">Batch / Cylinder Ref</label>
              <input
                aria-label="Batch / Cylinder Ref"
                value={batchCylinderRef}
                onChange={(e) => setBatchCylinderRef(e.target.value)}
                placeholder="Optional cylinder / batch ref"
                className="w-full h-9 px-2.5 font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
              />
            </div>
          </div>

          {/* Portal / Department References */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="font-semibold text-slate-900 dark:text-white">
              Portal / Department References
            </div>
            <div className="space-y-2.5">
              {portalReferences.map((row, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2"
                >
                  {idx === 0 && (
                    <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 uppercase tracking-wide">
                      Primary
                    </div>
                  )}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <div className="sm:w-64 shrink-0">
                      <select
                        aria-label={`Portal / Dept Scope ${idx === 0 ? 'Primary' : idx + 1}`}
                        value={row.scope}
                        onChange={(e) => {
                          const nextScope = e.target.value;
                          setPortalReferences((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, scope: nextScope } : item
                            )
                          );
                        }}
                        className="w-full h-9 px-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                      >
                        {LPG_PORTAL_SCOPES.map((s) => (
                          <option key={s.value} value={s.value}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex-1">
                      <input
                        aria-label={`Reference No ${idx === 0 ? 'Primary' : idx + 1}`}
                        value={row.refNo}
                        onChange={(e) => {
                          const nextRefNo = e.target.value;
                          setPortalReferences((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, refNo: nextRefNo } : item
                            )
                          );
                        }}
                        placeholder="Reference No (unique per scope)"
                        className="w-full h-9 px-2.5 font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                      />
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove Reference Row ${idx + 1}`}
                      onClick={() => {
                        if (portalReferences.length === 1) {
                          setPortalReferences([{ scope: 'IOCL_PORTAL', refNo: '' }]);
                        } else {
                          setPortalReferences((prev) => prev.filter((_, i) => i !== idx));
                        }
                      }}
                      className="h-9 px-2.5 inline-flex items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 hover:border-red-300 dark:hover:border-red-800 cursor-pointer shrink-0"
                      title={portalReferences.length === 1 ? 'Clear row' : 'Remove row'}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setPortalReferences((prev) => [
                    ...prev,
                    { scope: 'IOCL_PORTAL', refNo: '' },
                  ])
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-950 font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>+ Add Another Portal / Reference</span>
              </button>
            </div>
          </div>
        </div>

        {/* Status & Follow-up */}
        <div className="p-3.5 rounded-md bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="font-semibold text-slate-900 dark:text-white">
            Application Status and Follow-up
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 items-start gap-3">
            <div className="space-y-2">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label className="block font-medium">Initial Application Status *</label>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingStatusOpen((prev) => !prev);
                      setCustomStatusError(null);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    Add Application Status
                  </button>
                </div>
                <select
                  aria-label="Initial Application Status"
                  value={initialStatus}
                  onChange={(e) => setInitialStatus(e.target.value)}
                  className="w-full h-9 px-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                >
                  {statusOptions.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              {addingStatusOpen && (
                <div className="p-2 rounded-md bg-white dark:bg-slate-950 border border-amber-300 dark:border-amber-800 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      aria-label="New application status name"
                      value={newCustomStatusLabel}
                      maxLength={60}
                      autoFocus
                      onChange={(e) => {
                        setNewCustomStatusLabel(e.target.value);
                        if (customStatusError) setCustomStatusError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveCustomStatus();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setAddingStatusOpen(false);
                          setNewCustomStatusLabel('');
                          setCustomStatusError(null);
                        }
                      }}
                      placeholder="e.g., Agency Verification Pending"
                      className="flex-1 min-w-0 h-8 px-2.5 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                    />
                    <button
                      type="button"
                      onClick={handleSaveCustomStatus}
                      className="h-8 px-2.5 rounded bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-medium cursor-pointer shrink-0"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingStatusOpen(false);
                        setNewCustomStatusLabel('');
                        setCustomStatusError(null);
                      }}
                      className="h-8 px-2 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium cursor-pointer shrink-0"
                      aria-label="Cancel adding application status"
                    >
                      <X className="w-3.5 h-3.5 inline sm:hidden" />
                      <span className="hidden sm:inline">Cancel</span>
                    </button>
                  </div>
                  {customStatusError && (
                    <p className="text-[11px] text-red-600 dark:text-red-400 font-medium" role="alert">
                      {customStatusError}
                    </p>
                  )}
                </div>
              )}

              <p
                className="px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-700 dark:text-slate-300"
                role="note"
              >
                {statusSuggestion}
              </p>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Preferred Follow-up Slot (Optional)
                </label>
                <div
                  className="grid grid-cols-3 gap-1.5"
                  role="group"
                  aria-label="Preferred follow-up slot"
                >
                  {(['Morning', 'Afternoon', 'Evening'] as const).map((slotOption) => {
                    const active = followUpSlot === slotOption;
                    return (
                      <button
                        key={slotOption}
                        type="button"
                        onClick={() => setFollowUpSlot(active ? '' : slotOption)}
                        className={`h-8 px-2 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
                          active
                            ? 'bg-amber-700 text-white border-amber-700'
                            : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {slotOption}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block font-medium">Next Follow-up Date</label>
                {(followUpIntervalDays !== null || nextFollowUpDate || followUpManualDateInput) && (
                  <button
                    type="button"
                    onClick={handleClearFollowUpSelection}
                    className="text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 underline cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {FOLLOW_UP_PRESET_DAYS.map((days) => {
                  const isActiveQuick =
                    followUpIntervalDays === days &&
                    followUpCustomDaysInput === '' &&
                    !followUpManualDateInput;
                  return (
                    <button
                      key={days}
                      type="button"
                      onClick={() => handleSelectQuickFollowUpDays(days)}
                      className={`px-2.5 py-1 rounded border font-mono tabular-nums text-[11px] cursor-pointer transition-colors ${
                        isActiveQuick
                          ? 'bg-amber-700 text-white border-amber-700'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {days} days
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Custom days</label>
                  <input
                    type="number"
                    min="0"
                    max="3650"
                    aria-label="Custom days"
                    value={followUpCustomDaysInput}
                    onChange={(e) => handleCustomFollowUpDaysChange(e.target.value)}
                    placeholder="Custom days"
                    className="w-full h-9 px-2.5 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">
                    Or pick date manually
                  </label>
                  <input
                    type="date"
                    aria-label="Or pick date manually"
                    min={getTodayIsoIST()}
                    value={followUpManualDateInput}
                    onChange={(e) => handleManualFollowUpDateChange(e.target.value)}
                    className="w-full h-9 px-2.5 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
                  />
                </div>
              </div>
              {nextFollowUpDate && (
                <div className="px-2.5 py-1.5 rounded bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-950 dark:text-amber-200">
                  Scheduled Date:{' '}
                  <span className="font-mono font-semibold tabular-nums">
                    {formatDateIST(nextFollowUpDate)} ({nextFollowUpDate})
                  </span>
                  {followUpIntervalDays !== null
                    ? ` · ${followUpIntervalDays}d interval`
                    : ' · Manual date'}
                  {followUpSlot ? ` · ${followUpSlot}` : ''}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Remarks & Aadhaar Last 4 */}
        <div className="p-3.5 rounded-md bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="font-semibold text-slate-900 dark:text-white">
            Aadhaar and Remarks
          </div>
          <div>
            <label className="block font-medium mb-1">
              Aadhaar Last 4 Digits (Optional, Masked Only)
              {aadhaarLast4.length === 4 && (
                <span className="ml-1.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                  XXXX-XXXX-{aadhaarLast4}
                </span>
              )}
            </label>
            <input
              maxLength={4}
              inputMode="numeric"
              value={aadhaarLast4}
              onChange={(e) => setAadhaarLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="Last 4 digits only"
              className="w-full h-9 px-2.5 font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
            />
          </div>
          <div>
            <label className="block font-medium mb-1">Case Remarks / Intake Notes</label>
            <textarea
              rows={2}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Document remarks, LPG portal notes, or special instructions..."
              className="w-full p-2.5 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-amber-600"
            />
          </div>
        </div>

        {/* Consents */}
        <div className="flex flex-wrap gap-4 p-2.5 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={smsConsentGranted}
              onChange={(e) => setSmsConsentGranted(e.target.checked)}
            />
            <span>SMS Notification Consent Granted</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={whatsappConsentGranted}
              onChange={(e) => setWhatsappConsentGranted(e.target.checked)}
            />
            <span>WhatsApp Notification Consent Granted</span>
          </label>
        </div>

        {/* Actions */}
        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              clearFormDraft(DRAFT_KEY);
              resetFormState();
              onClose();
            }}
          >
            Cancel
          </Button>
          <button
            type="submit"
            disabled={savingCreate}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-md bg-amber-700 hover:bg-amber-800 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer transition-colors"
          >
            {savingCreate ? 'Saving...' : 'Create Case & Sync Snapshot'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
