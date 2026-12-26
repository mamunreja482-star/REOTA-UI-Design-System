import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Ticket,
  User,
  X,
} from 'lucide-react';
import {
  appointmentApi,
  AppointmentConfirmationSlip,
  AppointmentSlotsResponse,
  PublicAppointmentConfig,
  PublicAppointmentServiceItem,
} from '../services/appointmentApi';
import { triggerIsolatedA4Print } from '../services/printAcknowledgement';
import {
  buildThermalAppointmentReceiptProps,
} from '../components/print/ThermalReceipt58';
import { useThermalPrint } from '../hooks/useThermalPrint';
import {
  AppointmentSlotSession,
  calculateCapacityUnits,
  DEFAULT_MAX_SERVICES_PER_APPOINTMENT,
  formatDateTime12hIST,
  MANDATORY_EARLY_ARRIVAL_NOTICE,
  PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
  resolveBaseSlotMinutes,
  resolveMaxServicesPerAppointment,
  resolvePublicSlotsRequireOtp,
  resolveServiceDurationMinutes,
  validateAppointmentSlotSelection,
} from '../../shared/appointmentHelpers';
import { Button } from '../components/Button';
import { ShopLogoContainer } from '../components/PrintLayout';
import { AnnapurnaBookingBundleCard } from '../components/annapurna/AnnapurnaBookingBundleCard';
import { subscribeAnnapurnaServiceConfig } from '../services/annapurnaFirestore';
import {
  ANNAPURNA_REQUIRED_DOCUMENTS,
  AnnapurnaServiceConfigDoc,
  computeAnnapurnaBundleTotals,
  computeBookingFeeBreakdown,
  createDefaultAnnapurnaServiceConfig,
  isAnnapurnaServiceCandidate,
} from '../../shared/annapurnaTypes';
import {
  DailySlotsDoc,
  FamilyBookingMode,
  FamilyMemberInput,
  UniversalServiceConfigDoc,
  computeFamilyBookingPlan,
  filterConsecutiveAvailableWindows,
} from '../../shared/slotBookingEngine';
import { FamilyMemberSlotPanel } from '../components/booking/FamilyMemberSlotPanel';
import { ConsecutiveSlotGrid } from '../components/booking/ConsecutiveSlotGrid';
import { ReadOnlySlotPreviewCard } from '../components/booking/ReadOnlySlotPreviewCard';
import {
  subscribeAllServiceConfigs,
  subscribeDailySlots,
  submitPublicFamilyBooking,
} from '../services/serviceConfigLive';
import { AppointmentConfirmationSlipCard } from '../components/AppointmentConfirmationSlipCard';
import { AppointmentSlipViewer } from '../components/AppointmentSlipViewer';
import { RequiredDocumentsNotice } from '../components/RequiredDocumentsNotice';
import {
  buildAppointmentSummaryMessage,
  collectRequiredDocumentsSnapshot,
  normalizeRequiredDocuments,
  resolveAppointmentRequiredDocuments,
} from '../../shared/requiredDocuments';
import {
  formatAppointmentDateDDMMYYYY,
  formatINR,
  formatTimeIST,
  getTodayIsoIST,
} from '../services/formatters';
import { useServicesStore } from '../services/servicesStore';
import { API_SYNC_TOPICS } from '../services/realtimeApiSync';
import {
  parseAppointmentTrackingFromLocation,
  parseTrackingLocationHash,
} from '../../shared/appointmentQr';
import {
  clearPublicBookingDraft,
  clearPublicOtpProof,
  evaluatePublicOtpGate,
  isValidIndianMobile10,
  loadOrCreatePublicBookingSessionId,
  loadPublicBookingDraft,
  loadPublicOtpProof,
  normalizeIndianMobile10,
  PublicOtpProof,
  resetPublicBookingSessionId,
  savePublicBookingDraft,
  savePublicOtpProof,
} from '../../shared/appointmentOtpState';
import type { AppointmentQrScanResult } from '../components/AppointmentQrScannerModal';
import { useLanguage } from '../i18n/translations';

const AppointmentQrScannerModal = React.lazy(() =>
  import('../components/AppointmentQrScannerModal').then((m) => ({
    default: m.AppointmentQrScannerModal,
  }))
);

interface PublicAppointmentBookingPageProps {
  initialMode?: 'book' | 'track';
  initialTrackAppointmentId?: string | null;
  initialTrackToken?: string | null;
  onExitToPortal?: () => void;
}

type BookingWizardStep = 1 | 2 | 3 | 4 | 5;

const WIZARD_STEPS: Array<{ step: BookingWizardStep; label: string }> = [
  { step: 1, label: 'Mobile & OTP' },
  { step: 2, label: 'Select Services' },
  { step: 3, label: 'Date & Slot' },
  { step: 4, label: 'Review' },
  { step: 5, label: 'Confirm' },
];

function addIsoDays(isoDate: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return d.toISOString().slice(0, 10);
}

function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export const PublicAppointmentBookingPage: React.FC<PublicAppointmentBookingPageProps> = ({
  initialMode = 'book',
  initialTrackAppointmentId = null,
  initialTrackToken = null,
  onExitToPortal,
}) => {
  const { t } = useLanguage();
  const pbCopy = t.publicBooking ?? {
    sendOtpDisabledReason: 'Enter a valid 10-digit mobile number.',
    step1VerifyOtpHint: 'Verify your mobile number with SMS OTP to continue.',
    step1NameRequiredHint: 'Enter Applicant Full Name to continue to Step 2.',
    step2SelectServiceReason: 'Please select at least one service to continue.',
  };
  const [tab, setTab] = useState<'book' | 'track'>(
    initialTrackAppointmentId || initialTrackToken ? 'track' : initialMode
  );
  const [config, setConfig] = useState<PublicAppointmentConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  // 5-Step Wizard state (session-scoped draft via shared helper)
  const [bookingSessionId, setBookingSessionId] = useState<string>(() =>
    loadOrCreatePublicBookingSessionId()
  );
  const initialDraftRef = useRef(loadPublicBookingDraft(bookingSessionId));
  const initialOtpLoadRef = useRef(loadPublicOtpProof(bookingSessionId));

  const [currentStep, setCurrentStep] = useState<BookingWizardStep>(
    initialDraftRef.current?.currentStep ?? 1
  );

  // Step 1: Mobile, OTP Login & Applicant Details (no CRM customer list shown)
  const [mobile, setMobile] = useState<string>(
    initialOtpLoadRef.current.proof?.verifiedPhone || initialDraftRef.current?.mobile || ''
  );
  const [customerName, setCustomerName] = useState(
    initialDraftRef.current?.customerName || ''
  );
  const [fatherOrHusbandName, setFatherOrHusbandName] = useState(
    initialDraftRef.current?.fatherOrHusbandName || ''
  );
  const [existingCustomerId, setExistingCustomerId] = useState(
    initialDraftRef.current?.existingCustomerId || ''
  );
  const [referenceNumber, setReferenceNumber] = useState(
    initialDraftRef.current?.referenceNumber || ''
  );
  const [remarks, setRemarks] = useState(initialDraftRef.current?.remarks || '');

  // OTP Verification State
  const [otpProof, setOtpProof] = useState<PublicOtpProof | null>(
    initialOtpLoadRef.current.proof
  );
  const [otpLastInvalidation, setOtpLastInvalidation] = useState<
    'PHONE_CHANGED' | 'EXPIRED' | null
  >(initialOtpLoadRef.current.expired ? 'EXPIRED' : null);
  const [otpChallengeId, setOtpChallengeId] = useState<string | null>(null);
  const [otpMaskedMobile, setOtpMaskedMobile] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [otpSending, setOtpSending] = useState(false);
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());

  // Step 2: Select Services (1 to 4)
  const [serviceSearch, setServiceSearch] = useState('');
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>(
    initialDraftRef.current?.selectedServiceIds ?? []
  );
  const [serviceLimitError, setServiceLimitError] = useState<string | null>(null);
  const [annapurnaBundleConfig, setAnnapurnaBundleConfig] = useState<AnnapurnaServiceConfigDoc>(
    () => createDefaultAnnapurnaServiceConfig()
  );
  const [annapurnaFamilyMembers, setAnnapurnaFamilyMembers] = useState<number>(1);
  const [annapurnaOptionalKeys, setAnnapurnaOptionalKeys] = useState<string[]>([]);
  const annapurnaOptInitializedRef = useRef(false);

  useEffect(() => {
    const unsub = subscribeAnnapurnaServiceConfig((liveCfg) => {
      setAnnapurnaBundleConfig(liveCfg);
      if (!annapurnaOptInitializedRef.current) {
        annapurnaOptInitializedRef.current = true;
        setAnnapurnaOptionalKeys(
          liveCfg.bundledServices
            .filter((item) => item.active && !item.locked)
            .map((item) => item.key)
        );
      }
    });
    return () => unsub();
  }, []);

  // Universal live serviceConfigs + Family Multi-Slot Booking state
  const [liveServiceConfigs, setLiveServiceConfigs] = useState<
    Record<string, UniversalServiceConfigDoc>
  >({});
  const [familyMode, setFamilyMode] = useState<FamilyBookingMode>('SELF_ONLY');
  const [familyMembers, setFamilyMembers] = useState<FamilyMemberInput[]>([
    { memberIndex: 1, name: '', relation: 'Self', mobile: '' },
  ]);
  const [liveDailySlots, setLiveDailySlots] = useState<DailySlotsDoc | null>(null);

  useEffect(() => {
    return subscribeAllServiceConfigs((configs) => {
      setLiveServiceConfigs(configs);
    });
  }, []);

  // Step 3: Date & IST slot state
  const [selectedDate, setSelectedDate] = useState(initialDraftRef.current?.selectedDate || '');
  const [slotsData, setSlotsData] = useState<AppointmentSlotsResponse | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [selectedSlotStart, setSelectedSlotStart] = useState<string>('');
  const [slotSessionFilter, setSlotSessionFilter] = useState<'ALL' | AppointmentSlotSession>('ALL');

  // Step 5: Submission & Confirmed Slip
  const bookingInFlightRef = useRef(false);
  const bookingIdemRef = useRef<{ signature: string; key: string } | null>(null);
  const slotRequestRef = useRef(0);
  const [bookingSubmitting, setBookingSubmitting] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [confirmedSlip, setConfirmedSlip] = useState<AppointmentConfirmationSlip | null>(null);
  const [confirmedTrackingToken, setConfirmedTrackingToken] = useState<string | null>(null);
  const [trackingTokenCopied, setTrackingTokenCopied] = useState(false);
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const { printThermalReceipt } = useThermalPrint();

  // Track Appointment state
  const [trackAppId, setTrackAppId] = useState(initialTrackAppointmentId || '');
  const [trackMobile, setTrackMobile] = useState('');
  const [trackToken, setTrackToken] = useState('');
  const [trackLoading, setTrackLoading] = useState(false);
  const [trackError, setTrackError] = useState<string | null>(null);
  const [trackNotice, setTrackNotice] = useState<string | null>(null);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const trackTokenInputRef = useRef<HTMLInputElement | null>(null);
  const initialLocationHandledRef = useRef(false);

  const {
    services: unifiedServices,
    getServiceById: getUnifiedServiceById,
    refreshServices: refreshUnifiedServices,
  } = useServicesStore();

  const loadConfig = useCallback(
    async (opts?: { silent?: boolean }) => {
      setConfigError(null);
      try {
        const cfg = await appointmentApi.getPublicConfig();
        setConfig(cfg);
        setSelectedDate((prev) => prev || cfg.todayIst);
        void refreshUnifiedServices();
      } catch (err) {
        if (!opts?.silent) {
          setConfigError(err instanceof Error ? err.message : 'Unable to load booking portal.');
        }
      }
    },
    [refreshUnifiedServices]
  );

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  // Countdown tick for OTP resend & verified session expiry
  useEffect(() => {
    if (resendSeconds <= 0 && !otpProof) return;
    const timer = window.setInterval(() => {
      setNowTickMs(Date.now());
      setResendSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSeconds, otpProof]);

  // Live catalog / service fee sync across tabs, focus, and periodic background refresh
  useEffect(() => {
    if (typeof window === 'undefined' || confirmedSlip) return;
    const syncEvents = [
      API_SYNC_TOPICS.services,
      API_SYNC_TOPICS.csc,
      API_SYNC_TOPICS.serviceRates,
      API_SYNC_TOPICS.appointments,
    ];
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSilentRefresh = () => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        void loadConfig({ silent: true });
      }, 80);
    };
    const handleVisibility = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        scheduleSilentRefresh();
      }
    };
    for (const evt of syncEvents) window.addEventListener(evt, scheduleSilentRefresh);
    window.addEventListener('focus', handleVisibility);
    document.addEventListener('visibilitychange', handleVisibility);
    const poll = setInterval(() => {
      void loadConfig({ silent: true });
    }, 15_000);
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      clearInterval(poll);
      for (const evt of syncEvents) window.removeEventListener(evt, scheduleSilentRefresh);
      window.removeEventListener('focus', handleVisibility);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [loadConfig, confirmedSlip]);

  const maxServicesAllowed = useMemo(() => {
    if (!config) return DEFAULT_MAX_SERVICES_PER_APPOINTMENT;
    return resolveMaxServicesPerAppointment({
      maxServicesPerAppointment: config.maxServicesPerAppointment,
    });
  }, [config]);

  const otpRequired = config ? Boolean(config.otpRequired) : true;
  const slotsRequireOtp = useMemo(
    () => (config ? resolvePublicSlotsRequireOtp(config) : true),
    [config]
  );

  const cleanMobile10 = normalizeIndianMobile10(mobile);

  const otpGate = useMemo(
    () =>
      evaluatePublicOtpGate({
        otpRequired,
        slotsRequireOtp,
        currentMobile: cleanMobile10,
        bookingSessionId,
        proof: otpProof,
        lastInvalidationReason: otpLastInvalidation,
        nowMs: nowTickMs,
      }),
    [otpRequired, slotsRequireOtp, cleanMobile10, bookingSessionId, otpProof, otpLastInvalidation, nowTickMs]
  );

  // Automatically invalidate expired OTP proof from session storage
  useEffect(() => {
    if (otpProof && otpGate.reason === 'EXPIRED') {
      clearPublicOtpProof(bookingSessionId);
      setOtpProof(null);
      setOtpLastInvalidation('EXPIRED');
      setOtpNotice(null);
      setOtpError('Your OTP verification expired. Please request a new 6-digit OTP to continue.');
      setSlotsData(null);
    }
  }, [otpProof, otpGate.reason, bookingSessionId]);

  const canLoadSlots = Boolean(
    config &&
      selectedServiceIds.length > 0 &&
      (!slotsRequireOtp || otpGate.unlocked)
  );

  // Persist lightweight draft in sessionStorage (never stores OTP code or verification tokens)
  useEffect(() => {
    if (confirmedSlip) return;
    savePublicBookingDraft(bookingSessionId, {
      mobile: cleanMobile10,
      customerName,
      fatherOrHusbandName,
      existingCustomerId,
      referenceNumber,
      remarks,
      selectedServiceIds,
      selectedDate,
      currentStep,
      savedAtMs: Date.now(),
    });
  }, [
    bookingSessionId,
    cleanMobile10,
    customerName,
    fatherOrHusbandName,
    existingCustomerId,
    referenceNumber,
    remarks,
    selectedServiceIds,
    selectedDate,
    currentStep,
    confirmedSlip,
  ]);

  const mergedConfigServices = useMemo<PublicAppointmentServiceItem[]>(() => {
    const base = config?.services ?? [];
    if (base.length === 0 && unifiedServices.length === 0) return [];
    const mapped = base.map((svc) => {
      const live =
        getUnifiedServiceById(svc.serviceId) ?? getUnifiedServiceById(svc.serviceCode);
      const livePrice = Number(
        live?.totalCustomerCharge ??
          live?.price ??
          svc.totalCustomerCharge ??
          svc.price ??
          svc.customerCharge ??
          0
      );
      const resolvedRequiredDocs =
        Array.isArray(svc.requiredDocuments) && svc.requiredDocuments.length > 0
          ? normalizeRequiredDocuments(svc.requiredDocuments, { skipDisabled: true })
          : normalizeRequiredDocuments(
              (live as { requiredDocuments?: unknown } | undefined)?.requiredDocuments,
              { skipDisabled: true }
            );
      if (!live) {
        return {
          ...svc,
          price: livePrice,
          totalCustomerCharge: livePrice,
          customerCharge: livePrice,
          requiredDocuments: resolvedRequiredDocs,
        };
      }
      return {
        ...svc,
        name: live.name || svc.name,
        categoryName: live.categoryName || svc.categoryName,
        price: livePrice,
        totalCustomerCharge: livePrice,
        customerCharge: livePrice,
        requiredDocuments: resolvedRequiredDocs,
      };
    });
    return mapped.filter((svc) => {
      const live =
        getUnifiedServiceById(svc.serviceId) ?? getUnifiedServiceById(svc.serviceCode);
      return live ? live.active && live.appointmentBookingEnabled !== false : true;
    });
  }, [config, unifiedServices, getUnifiedServiceById]);

  const baseSlotMinutes = useMemo(
    () => resolveBaseSlotMinutes({ slotDurationMinutes: config?.slotDurationMinutes }),
    [config?.slotDurationMinutes]
  );

  const hasAnnapurnaSelected = useMemo(() => {
    return selectedServiceIds.some((id) => {
      const svc = mergedConfigServices.find((s) => s.serviceId === id);
      return isAnnapurnaServiceCandidate(svc || { serviceId: id });
    });
  }, [selectedServiceIds, mergedConfigServices]);

  const annapurnaBundleTotals = useMemo(() => {
    return computeAnnapurnaBundleTotals({
      config: annapurnaBundleConfig,
      familyMemberCount: annapurnaFamilyMembers,
      selectedOptionalKeys: annapurnaOptionalKeys,
      baseSlotMinutes,
    });
  }, [annapurnaBundleConfig, annapurnaFamilyMembers, annapurnaOptionalKeys, baseSlotMinutes]);

  const resolvedSelectedServices = useMemo(() => {
    const baseList = selectedServiceIds
      .map((id) => mergedConfigServices.find((s) => s.serviceId === id))
      .filter((s): s is PublicAppointmentServiceItem => Boolean(s));
    const breakdown = computeBookingFeeBreakdown({
      items: baseList.map((svc) => ({
        serviceId: svc.serviceId,
        serviceCode: svc.serviceCode,
        name: svc.name,
        unitServiceFee: Number(svc.totalCustomerCharge ?? svc.customerCharge ?? svc.price ?? 0),
        isAnnapurna: isAnnapurnaServiceCandidate(svc),
      })),
      annapurnaBundle: hasAnnapurnaSelected ? annapurnaBundleTotals : null,
      multiplyAllServicesByMembers: familyMode === 'FAMILY' ? Math.max(1, familyMembers.length) : 1,
    });
    return baseList.map((svc, idx) => {
      const feePart = breakdown.items[idx];
      const isAnn = isAnnapurnaServiceCandidate(svc);
      const liveCfg = liveServiceConfigs[svc.serviceId];
      const durationMinutes = isAnn
        ? annapurnaBundleTotals.totalMinutes
        : liveCfg?.durationMinutes
          ? liveCfg.durationMinutes
          : resolveServiceDurationMinutes(svc.serviceId, {
              slotDurationMinutes: config?.slotDurationMinutes,
              perServiceSettings: config?.perServiceSettings,
            });
      const units = isAnn
        ? Math.max(1, annapurnaBundleTotals.totalSlots)
        : calculateCapacityUnits(durationMinutes, baseSlotMinutes);
      return {
        ...svc,
        unitFee: feePart.unitServiceFee,
        memberMultiplier: feePart.memberMultiplier,
        serviceFee: feePart.serviceFee,
        bundleFee: feePart.bundleFee,
        fee: feePart.totalFee,
        isZeroFee: feePart.isZeroTotal,
        durationMinutes,
        units,
      };
    });
  }, [
    selectedServiceIds,
    mergedConfigServices,
    config,
    baseSlotMinutes,
    hasAnnapurnaSelected,
    annapurnaBundleTotals,
    familyMode,
    familyMembers.length,
    liveServiceConfigs,
  ]);

  const selectionTotals = useMemo(() => {
    const totalServices = resolvedSelectedServices.length;
    const serviceFee =
      Math.round(resolvedSelectedServices.reduce((sum, s) => sum + s.serviceFee, 0) * 100) / 100;
    const bundleFee =
      Math.round(resolvedSelectedServices.reduce((sum, s) => sum + s.bundleFee, 0) * 100) / 100;
    const totalFee = Math.round((serviceFee + bundleFee) * 100) / 100;
    const totalDurationMinutes = resolvedSelectedServices.reduce(
      (sum, s) => sum + s.durationMinutes,
      0
    );
    const totalCapacityUnits = resolvedSelectedServices.reduce((sum, s) => sum + s.units, 0);
    const totalTasks = hasAnnapurnaSelected
      ? annapurnaBundleTotals.totalTasks +
        resolvedSelectedServices.filter((s) => !isAnnapurnaServiceCandidate(s)).length
      : totalServices;
    return {
      totalServices,
      serviceFee,
      bundleFee,
      totalFee,
      grandTotal: totalFee,
      totalDurationMinutes,
      totalCapacityUnits,
      totalTasks,
    };
  }, [resolvedSelectedServices, hasAnnapurnaSelected, annapurnaBundleTotals.totalTasks]);

  const familyPlan = useMemo(
    () =>
      computeFamilyBookingPlan({
        familyMode,
        primaryApplicantName: customerName,
        primaryMobile: cleanMobile10,
        members: familyMembers,
        primaryServiceIds: selectedServiceIds,
        primarySelectedOptionalBundleKeys: hasAnnapurnaSelected ? annapurnaOptionalKeys : undefined,
        servicesCatalog: mergedConfigServices,
        serviceConfigs: liveServiceConfigs,
        fallbackDurationMinutes: baseSlotMinutes,
      }),
    [
      familyMode,
      customerName,
      cleanMobile10,
      familyMembers,
      selectedServiceIds,
      hasAnnapurnaSelected,
      annapurnaOptionalKeys,
      mergedConfigServices,
      liveServiceConfigs,
      baseSlotMinutes,
    ]
  );

  useEffect(() => {
    if (!selectedDate || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate) || familyMode !== 'FAMILY') {
      return;
    }
    return subscribeDailySlots(
      selectedDate,
      familyPlan.requiredSlots,
      familyPlan.totalDurationMinutes,
      (docData) => setLiveDailySlots(docData)
    );
  }, [selectedDate, familyMode, familyPlan.requiredSlots, familyPlan.totalDurationMinutes]);

  const familyConsecutiveWindows = useMemo(() => {
    const baseEntries =
      liveDailySlots && liveDailySlots.date === selectedDate && Array.isArray(liveDailySlots.slots)
        ? liveDailySlots.slots
        : (slotsData?.slots || []).map((s) => ({
            slotKey: s.slotStartTime,
            slotStartTime: s.slotStartTime,
            slotEndTime: s.slotEndTime,
            label: s.label,
            session: s.session || 'MORNING',
            isBooked: s.status !== 'AVAILABLE',
            status: s.status,
          }));
    return filterConsecutiveAvailableWindows({
      slots: baseEntries,
      requiredSlots: familyPlan.requiredSlots,
      totalDurationMinutes: familyPlan.totalDurationMinutes,
    });
  }, [liveDailySlots, selectedDate, slotsData?.slots, familyPlan.requiredSlots, familyPlan.totalDurationMinutes]);

  const filteredServices = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    if (!q) return mergedConfigServices.slice(0, 60);
    return mergedConfigServices
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.serviceCode.toLowerCase().includes(q) ||
          s.categoryName.toLowerCase().includes(q)
      )
      .slice(0, 60);
  }, [mergedConfigServices, serviceSearch]);

  const handleMobileChange = (val: string) => {
    const digits = normalizeIndianMobile10(val).slice(0, 10);
    setMobile(digits);
    setOtpError(null);
    if (digits !== mobile) {
      setOtpChallengeId(null);
      setOtpMaskedMobile(null);
      setOtpCode('');
      setOtpNotice(null);
      setResendSeconds(0);
    }
    if (otpProof && otpProof.verifiedPhone !== digits) {
      clearPublicOtpProof(bookingSessionId);
      setOtpProof(null);
      setOtpChallengeId(null);
      setOtpMaskedMobile(null);
      setOtpCode('');
      setOtpNotice(null);
      setOtpLastInvalidation('PHONE_CHANGED');
      setSlotsData(null);
      setSelectedSlotStart('');
    }
  };

  const handleSendOtp = async () => {
    setOtpError(null);
    setOtpNotice(null);
    if (!isValidIndianMobile10(cleanMobile10)) {
      setOtpError('Enter a valid 10-digit Indian mobile number starting with 6-9.');
      return;
    }
    setOtpSending(true);
    try {
      const res = await appointmentApi.sendPublicOtp({
        mobile: cleanMobile10,
        bookingSessionId,
      });
      setOtpChallengeId(res.challengeId);
      setOtpMaskedMobile(res.maskedMobile);
      setOtpCode('');
      setResendSeconds(res.resendAfterSeconds || 45);
      setOtpLastInvalidation(null);
      setOtpNotice(
        `6-digit OTP sent to ${res.maskedMobile}. Valid for ${Math.max(1, Math.round((res.expiresInSeconds || 300) / 60))} minutes.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to send OTP right now.';
      if (/select.*service.*(?:before|for).*otp/i.test(msg)) {
        setOtpError(
          'Booking server version mismatch detected (outdated OTP handler deployed). Please contact the center administrator to redeploy the latest backend update.'
        );
      } else {
        setOtpError(msg);
      }
    } finally {
      setOtpSending(false);
    }
  };

  const handleVerifyOtp = async () => {
    setOtpError(null);
    setOtpNotice(null);
    if (!otpChallengeId) {
      setOtpError('Please send an OTP to your mobile number first.');
      return;
    }
    const cleanOtp = otpCode.replace(/\D/g, '').slice(0, 6);
    if (cleanOtp.length !== 6) {
      setOtpError('Enter the 6-digit OTP received via SMS.');
      return;
    }
    setOtpVerifying(true);
    try {
      const res = await appointmentApi.verifyPublicOtp({
        challengeId: otpChallengeId,
        mobile: cleanMobile10,
        otp: cleanOtp,
        bookingSessionId,
      });
      const now = Date.now();
      const proof: PublicOtpProof = {
        bookingSessionId,
        mobileVerified: true,
        verifiedPhone: normalizeIndianMobile10(res.mobile || cleanMobile10),
        bookingToken: res.bookingToken || null,
        slotSessionToken: res.slotSessionToken || null,
        verifiedAtMs: now,
        expiresAtMs:
          res.expiresAtMs || now + Math.max(60, res.expiresInSeconds || 900) * 1000,
        slotSessionExpiresAtMs:
          res.slotSessionExpiresAtMs ||
          (res.slotSessionExpiresInSeconds
            ? now + res.slotSessionExpiresInSeconds * 1000
            : now + 30 * 60 * 1000),
      };
      savePublicOtpProof(proof);
      setOtpProof(proof);
      setOtpLastInvalidation(null);
      setOtpCode('');
      setNowTickMs(now);
      setOtpNotice(`Mobile number ${proof.verifiedPhone} verified successfully.`);
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : 'OTP verification failed.');
    } finally {
      setOtpVerifying(false);
    }
  };

  const handleToggleService = (svc: PublicAppointmentServiceItem) => {
    setServiceLimitError(null);
    if (selectedServiceIds.includes(svc.serviceId)) {
      setSelectedServiceIds((prev) => prev.filter((id) => id !== svc.serviceId));
      setSelectedSlotStart('');
      return;
    }
    if (selectedServiceIds.length >= maxServicesAllowed) {
      setServiceLimitError(
        `Maximum ${maxServicesAllowed} service${maxServicesAllowed === 1 ? '' : 's'} allowed per appointment.`
      );
      return;
    }
    setSelectedServiceIds((prev) => [...prev, svc.serviceId]);
    setSelectedSlotStart('');
  };

  const handleRemoveService = (serviceId: string) => {
    setServiceLimitError(null);
    setSelectedServiceIds((prev) => prev.filter((id) => id !== serviceId));
    setSelectedSlotStart('');
  };

  const loadSlotsForDate = useCallback(
    async (dateVal: string, serviceIds: string[]) => {
      if (!dateVal || !/^\d{4}-\d{2}-\d{2}$/.test(dateVal) || serviceIds.length === 0) return;
      if (slotsRequireOtp && !otpGate.unlocked) return;
      setLoadingSlots(true);
      setSlotsError(null);
      const reqId = ++slotRequestRef.current;
      try {
        const data = await appointmentApi.getPublicSlots(dateVal, serviceIds, {
          mobile: cleanMobile10 || undefined,
          slotSessionToken: otpProof?.slotSessionToken || undefined,
          bookingToken: otpProof?.bookingToken || undefined,
          bookingSessionId,
          ...(hasAnnapurnaSelected
            ? {
                familyMemberCount: annapurnaFamilyMembers,
                selectedOptionalBundleKeys: annapurnaOptionalKeys,
              }
            : {}),
        });
        if (reqId !== slotRequestRef.current) return;
        setSlotsData(data);
        setSelectedSlotStart((prevSlot) => {
          if (!prevSlot || data.serviceDailyLimitBlocked) return '';
          const check = validateAppointmentSlotSelection({
            dayInfo: data,
            slotStartTime: prevSlot,
            requiredUnits: Math.max(1, Number(data.requiredUnits || 1)),
            requiredDurationMinutes: data.requiredDurationMinutes,
            baseSlotMinutes: data.slotDurationMinutes || baseSlotMinutes,
            effectiveAdvanceDays,
          });
          return check.ok ? prevSlot : '';
        });
      } catch (err) {
        if (reqId !== slotRequestRef.current) return;
        const status = (err as { status?: number })?.status;
        if (status === 401 && slotsRequireOtp) {
          clearPublicOtpProof(bookingSessionId);
          setOtpProof(null);
          setOtpLastInvalidation('EXPIRED');
          setSlotsData(null);
          setSlotsError('Your OTP session expired. Please verify your mobile number again in Step 1.');
          return;
        }
        setSlotsError(err instanceof Error ? err.message : 'Unable to load available time slots.');
      } finally {
        if (reqId === slotRequestRef.current) setLoadingSlots(false);
      }
    },
    [
      slotsRequireOtp,
      otpGate.unlocked,
      cleanMobile10,
      otpProof,
      bookingSessionId,
      hasAnnapurnaSelected,
      annapurnaFamilyMembers,
      annapurnaOptionalKeys,
    ]
  );

  useEffect(() => {
    if (
      canLoadSlots &&
      selectedDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(selectedDate) &&
      selectedServiceIds.length > 0
    ) {
      void loadSlotsForDate(selectedDate, selectedServiceIds);
    }
  }, [canLoadSlots, selectedDate, selectedServiceIds, loadSlotsForDate]);

  const expectedAppUrl = useMemo(() => {
    const configured = String(config?.appUrl || '').trim();
    if (configured) return configured;
    return typeof window !== 'undefined' ? window.location.origin : '';
  }, [config?.appUrl]);

  const executeTrackLookup = useCallback(
    async (appointmentId: string, trackingToken: string, mobileOpt?: string) => {
      const cleanedAppId = appointmentId.trim().toUpperCase();
      const cleanedToken = trackingToken.trim();
      const cleanedMobile = normalizeIndianMobile10(String(mobileOpt || '')).slice(0, 10);
      setTrackError(null);
      setTrackNotice(null);
      if (!cleanedAppId && !cleanedToken) {
        setTrackError(
          'Enter your Tracking Token (and optionally Appointment ID), or scan your appointment QR code.'
        );
        return;
      }
      if (!cleanedToken) {
        setTrackError(
          'Enter your Tracking Token from the confirmation slip. Mobile-only tracking is disabled for privacy protection.'
        );
        return;
      }
      if (cleanedMobile && !/^[6-9]\d{9}$/.test(cleanedMobile)) {
        setTrackError('Optional mobile verification must be a valid 10-digit Indian mobile number.');
        return;
      }
      setTrackLoading(true);
      try {
        const res = await appointmentApi.trackPublicAppointment({
          appointmentId: cleanedAppId || undefined,
          trackingToken: cleanedToken,
          mobile: cleanedMobile || undefined,
        });
        if (res.slip.appointmentId) {
          setTrackAppId(res.slip.appointmentId.toUpperCase());
        }
        const resolvedMobileDigits = normalizeIndianMobile10(
          res.appointment?.mobile || res.slip.mobile || ''
        );
        if (/^[6-9]\d{9}$/.test(resolvedMobileDigits)) {
          setTrackMobile(resolvedMobileDigits);
        }
        const maskedMob = res.appointment?.mobileMasked || res.slip.mobileMasked || '';
        setConfirmedSlip({
          ...res.slip,
          mobile: maskedMob || res.slip.mobile,
          completedAt: res.appointment?.completedAt || res.slip.completedAt || null,
          completedBy: null,
        });
        setConfirmedTrackingToken(cleanedToken);
        setTrackingTokenCopied(false);
      } catch (err) {
        setTrackError(err instanceof Error ? err.message : 'Unable to locate appointment.');
      } finally {
        setTrackLoading(false);
      }
    },
    []
  );

  // Auto-track when opened via confirmation QR code or URL query/hash parameters
  useEffect(() => {
    if (initialLocationHandledRef.current) return;
    if (typeof window === 'undefined') return;

    const parsed = parseAppointmentTrackingFromLocation(
      window.location.search,
      window.location.hash
    );
    const hashOnlyToken = parseTrackingLocationHash(window.location.hash);
    const resolvedAppId = (initialTrackAppointmentId || parsed.appointmentId || '')
      .trim()
      .toUpperCase();
    const resolvedToken = (initialTrackToken || hashOnlyToken || parsed.trackingToken || '').trim();
    const resolvedMobile = parsed.mobile || '';

    if (!resolvedAppId && !resolvedToken) return;
    initialLocationHandledRef.current = true;

    setTab('track');
    if (resolvedAppId) setTrackAppId(resolvedAppId);
    if (resolvedMobile) setTrackMobile(resolvedMobile);

    // Strip raw tracking token from address bar/history immediately after reading it
    const cleanParams = new URLSearchParams(window.location.search);
    let urlChanged = Boolean(window.location.hash && hashOnlyToken);
    for (const key of ['token', 'trackingToken', 't']) {
      if (cleanParams.has(key)) {
        cleanParams.delete(key);
        urlChanged = true;
      }
    }
    if (urlChanged) {
      const nextSearch = cleanParams.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`
      );
    }

    if (resolvedToken) {
      setTrackToken(resolvedToken);
      void executeTrackLookup(resolvedAppId, resolvedToken, resolvedMobile);
      return;
    }

    // Legacy QR without token: pre-fill Appointment ID and focus the Tracking Token field.
    setTrackToken('');
    setTrackNotice(
      `Appointment ID ${resolvedAppId} pre-filled. Please enter your Tracking Token to view the slip.`
    );
    window.setTimeout(() => trackTokenInputRef.current?.focus(), 0);
  }, [initialTrackAppointmentId, initialTrackToken, executeTrackLookup]);

  const handleQrScanSuccess = useCallback(
    (result: AppointmentQrScanResult) => {
      setQrScannerOpen(false);
      setTrackError(null);
      setTrackNotice(null);
      const cleanedAppId = (result.appointmentId || '').trim().toUpperCase();
      const cleanedMobile = result.mobile
        ? normalizeIndianMobile10(result.mobile).slice(0, 10)
        : trackMobile;
      setTrackAppId(cleanedAppId);
      if (result.mobile) {
        setTrackMobile(cleanedMobile);
      }
      if (result.trackingToken) {
        const cleanedToken = result.trackingToken.trim();
        setTrackToken(cleanedToken);
        void executeTrackLookup(cleanedAppId, cleanedToken, cleanedMobile);
        return;
      }
      // Legacy QR without token: fill Appointment ID only and focus Tracking Token field.
      setTrackToken('');
      setTrackNotice(
        `Appointment ID ${cleanedAppId} filled from QR code. Please enter your Tracking Token to continue.`
      );
      window.setTimeout(() => trackTokenInputRef.current?.focus(), 0);
    },
    [executeTrackLookup, trackMobile]
  );

  const minDate = config?.todayIst || getTodayIsoIST();
  const effectiveAdvanceDays = Math.max(
    1,
    Math.min(
      PUBLIC_MAX_ADVANCE_BOOKING_DAYS,
      Number(config?.advanceBookingDays ?? PUBLIC_MAX_ADVANCE_BOOKING_DAYS)
    )
  );
  const maxDate = addIsoDays(minDate, effectiveAdvanceDays);

  const validateSlotForCurrentSelection = useCallback(
    (slotStartTime: string) => {
      if (!slotsData || slotsData.date !== selectedDate) return null;
      return validateAppointmentSlotSelection({
        dayInfo: slotsData,
        slotStartTime,
        requiredUnits: Math.max(
          1,
          Number(selectionTotals.totalCapacityUnits || slotsData.requiredUnits || 1)
        ),
        requiredDurationMinutes:
          selectionTotals.totalDurationMinutes || slotsData.requiredDurationMinutes,
        baseSlotMinutes: slotsData.slotDurationMinutes || baseSlotMinutes,
        effectiveAdvanceDays,
      });
    },
    [
      slotsData,
      selectedDate,
      selectionTotals.totalCapacityUnits,
      selectionTotals.totalDurationMinutes,
      baseSlotMinutes,
      effectiveAdvanceDays,
    ]
  );

  const selectedSlotInfo = useMemo(() => {
    if (!slotsData || slotsData.date !== selectedDate || !selectedSlotStart) return null;
    const validation = validateSlotForCurrentSelection(selectedSlotStart);
    if (!validation || !validation.ok) return null;
    return slotsData.slots.find((s) => s.slotStartTime === selectedSlotStart) ?? null;
  }, [slotsData, selectedDate, selectedSlotStart, validateSlotForCurrentSelection]);
  const selectedFamilyWindow = useMemo(() => {
    if (familyMode !== 'FAMILY' || !selectedSlotStart) return null;
    return familyConsecutiveWindows.find((w) => w.slotStartTime === selectedSlotStart) ?? null;
  }, [familyMode, familyConsecutiveWindows, selectedSlotStart]);

  const serviceDailyLimits = useMemo(
    () => (Array.isArray(slotsData?.serviceDailyLimits) ? slotsData.serviceDailyLimits : []),
    [slotsData?.serviceDailyLimits]
  );
  const blockedServiceLimit = useMemo(
    () =>
      slotsData?.blockedServiceLimit ||
      serviceDailyLimits.find((item) => item.isLimitActive && item.isFull) ||
      null,
    [slotsData?.blockedServiceLimit, serviceDailyLimits]
  );
  const serviceDailyLimitBlocked = Boolean(
    slotsData?.serviceDailyLimitBlocked || blockedServiceLimit
  );
  const lowServiceLimits = useMemo(
    () => serviceDailyLimits.filter((item) => item.isLimitActive && item.isLow),
    [serviceDailyLimits]
  );

  const effectiveSlotStart =
    serviceDailyLimitBlocked
      ? ''
      : familyMode === 'FAMILY'
        ? (selectedFamilyWindow?.slotStartTime ?? '')
        : (selectedSlotInfo?.slotStartTime ?? '');

  const classifySlotSession = (slot: {
    session?: string;
    slotStartTime: string;
  }): AppointmentSlotSession => {
    if (slot.session === 'MORNING' || slot.session === 'AFTERNOON' || slot.session === 'EVENING') {
      return slot.session;
    }
    const [hStr] = String(slot.slotStartTime || '00:00').split(':');
    const hour = Number(hStr);
    if (hour < 12) return 'MORNING';
    if (hour >= 17) return 'EVENING';
    return 'AFTERNOON';
  };

  const publicUpcomingSlots = useMemo(() => {
    return (slotsData?.slots || []).filter(
      (s) => s.status !== 'PAST' && s.baseSlotStatus !== 'PAST'
    );
  }, [slotsData]);

  const hiddenPastSlotsCount = useMemo(() => {
    const all = slotsData?.slots || [];
    return Math.max(0, all.length - publicUpcomingSlots.length);
  }, [slotsData, publicUpcomingSlots]);

  const slotSessionCounts = useMemo(() => {
    const counts = { ALL: 0, MORNING: 0, AFTERNOON: 0, EVENING: 0 };
    for (const s of publicUpcomingSlots) {
      counts.ALL += 1;
      counts[classifySlotSession(s)] += 1;
    }
    return counts;
  }, [publicUpcomingSlots]);

  const filteredSlots = useMemo(() => {
    if (slotSessionFilter === 'ALL') return publicUpcomingSlots;
    return publicUpcomingSlots.filter((s) => classifySlotSession(s) === slotSessionFilter);
  }, [publicUpcomingSlots, slotSessionFilter]);

  const handleBookAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (currentStep !== 5) return;
    if (bookingInFlightRef.current || bookingSubmitting) return;
    setBookingError(null);

    if (!isValidIndianMobile10(cleanMobile10)) {
      setBookingError('Enter a valid 10-digit Indian mobile number in Step 1.');
      setCurrentStep(1);
      return;
    }
    if (otpRequired && !otpGate.unlocked) {
      setBookingError('Please complete 6-digit SMS OTP verification in Step 1 first.');
      setCurrentStep(1);
      return;
    }
    if (customerName.trim().length < 2) {
      setBookingError('Please enter the Applicant Full Name in Step 1.');
      setCurrentStep(1);
      return;
    }
    if (selectedServiceIds.length === 0) {
      setBookingError('Please select at least one service in Step 2.');
      setCurrentStep(2);
      return;
    }
    const effectiveDate = selectedDate || minDate;
    if (!effectiveDate || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
      setBookingError('Please select a valid appointment date (Asia/Kolkata IST).');
      setCurrentStep(3);
      return;
    }
    if (minDate && effectiveDate < minDate) {
      setBookingError('Cannot book appointments for past dates. Select today or a future date.');
      setCurrentStep(3);
      return;
    }
    if (maxDate && effectiveDate > maxDate) {
      setBookingError(
        `Appointments can only be booked up to ${effectiveAdvanceDays} days in advance.`
      );
      setCurrentStep(3);
      return;
    }
    if (serviceDailyLimitBlocked) {
      setBookingError(
        blockedServiceLimit
          ? `Today's limit full for this service (${blockedServiceLimit.bookedCount}/${blockedServiceLimit.dailyBookingLimit} booked). Please choose another date.`
          : 'Daily booking limit reached for this service on this date. Please choose another date.'
      );
      setCurrentStep(3);
      return;
    }
    if (!effectiveSlotStart) {
      setBookingError('Please select an available IST time slot in Step 3.');
      setCurrentStep(3);
      return;
    }
    if (familyMode === 'FAMILY') {
      if (!selectedFamilyWindow) {
        setBookingError(
          `Selected time does not have ${familyPlan.requiredSlots} consecutive free sub-slots (${familyPlan.totalDurationMinutes} min). Please choose an available window in Step 3.`
        );
        setCurrentStep(3);
        return;
      }
    } else {
      const step5SlotCheck = validateSlotForCurrentSelection(effectiveSlotStart);
      if (step5SlotCheck && !step5SlotCheck.ok) {
        setBookingError(step5SlotCheck.message);
        setCurrentStep(3);
        return;
      }
    }

    bookingInFlightRef.current = true;
    setBookingSubmitting(true);
    try {
      const bookPayload = {
        serviceIds: selectedServiceIds,
        serviceId: selectedServiceIds[0],
        customerName: customerName.trim(),
        fatherOrHusbandName: fatherOrHusbandName.trim() || undefined,
        mobile: cleanMobile10,
        existingCustomerId: existingCustomerId.trim() || undefined,
        referenceNumber: referenceNumber.trim() || undefined,
        remarks: remarks.trim() || undefined,
        appointmentDate: effectiveDate,
        slotStartTime: effectiveSlotStart,
        bookingSessionId,
        bookingToken: otpProof?.bookingToken || undefined,
        serviceFee: selectionTotals.serviceFee,
        bundleFee: selectionTotals.bundleFee,
        totalFee: selectionTotals.totalFee,
        ...(hasAnnapurnaSelected
          ? {
              familyMemberCount: annapurnaFamilyMembers,
              selectedOptionalBundleKeys: annapurnaOptionalKeys,
              configVersion: annapurnaBundleTotals.configVersion,
              appliedMinutesPerPerson: annapurnaBundleTotals.minutesPerPerson,
              totalMinutes: selectionTotals.totalDurationMinutes,
              totalTasks: selectionTotals.totalTasks,
              appliedServiceKeys: annapurnaBundleTotals.appliedServices.map((s) => s.key),
            }
          : {}),
      };
      const sig = JSON.stringify(bookPayload);
      if (!bookingIdemRef.current || bookingIdemRef.current.signature !== sig) {
        bookingIdemRef.current = { signature: sig, key: `at-pub-${crypto.randomUUID()}` };
      }
      if (familyMode === 'FAMILY') {
        const res = await submitPublicFamilyBooking({
          appointmentDate: effectiveDate,
          slotStartTime: effectiveSlotStart,
          customerName: customerName.trim(),
          fatherOrHusbandName: fatherOrHusbandName.trim() || undefined,
          mobile: cleanMobile10,
          remarks: remarks.trim() || undefined,
          serviceIds: selectedServiceIds,
          selectedOptionalBundleKeys: hasAnnapurnaSelected ? annapurnaOptionalKeys : undefined,
          familyMode: 'FAMILY',
          familyMembers: familyMembers.map((m, i) => ({
            ...m,
            memberIndex: i + 1,
            name: i === 0 ? (m.name || customerName.trim()) : m.name.trim(),
            mobile: i === 0 ? (m.mobile || cleanMobile10) : m.mobile,
          })),
          requiredSlots: familyPlan.requiredSlots,
          totalSubServiceTasks: familyPlan.totalSubServiceTasks,
          totalDurationMinutes: familyPlan.totalDurationMinutes,
          serviceConfigVersions: familyPlan.serviceConfigVersions,
          serviceFee: selectionTotals.serviceFee,
          bundleFee: selectionTotals.bundleFee,
          totalFee: selectionTotals.totalFee,
        });
        setConfirmedSlip(res.slip);
        setConfirmedTrackingToken(null);
        setTrackingTokenCopied(false);
        clearPublicOtpProof(bookingSessionId);
        clearPublicBookingDraft(bookingSessionId);
        return;
      }

      const res = await appointmentApi.bookPublicAppointment(bookPayload, {
        idempotencyKey: bookingIdemRef.current.key,
      });
      bookingIdemRef.current = null;
      setConfirmedSlip(res.slip);
      setConfirmedTrackingToken(res.trackingToken);
      setTrackingTokenCopied(false);
      clearPublicOtpProof(bookingSessionId);
      clearPublicBookingDraft(bookingSessionId);
    } catch (err) {
      setBookingError(err instanceof Error ? err.message : 'Appointment booking failed.');
      if (effectiveDate && canLoadSlots) {
        void loadSlotsForDate(effectiveDate, selectedServiceIds);
      }
    } finally {
      bookingInFlightRef.current = false;
      setBookingSubmitting(false);
    }
  };

  const handleTrackLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeTrackLookup(trackAppId, trackToken, trackMobile);
  };

  const handleDownloadPdf = async () => {
    if (!confirmedSlip) return;
    if (!confirmedTrackingToken) {
      setBookingError(
        'Tracking token is required to download the PDF slip. Use Track & Print Slip with your tracking token.'
      );
      return;
    }
    setDownloadingPdf(true);
    try {
      await appointmentApi.downloadPublicSlipPdf({
        appointmentId: confirmedSlip.appointmentId,
        trackingToken: confirmedTrackingToken,
        mobile: trackMobile.trim() || undefined,
      });
    } catch (err) {
      setBookingError(err instanceof Error ? err.message : 'PDF download failed.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const resetForAnotherBooking = () => {
    setConfirmedSlip(null);
    setConfirmedTrackingToken(null);
    setCurrentStep(1);
    setSelectedServiceIds([]);
    setServiceLimitError(null);
    setSelectedSlotStart('');
    setSlotsData(null);
    setCustomerName('');
    setFatherOrHusbandName('');
    setExistingCustomerId('');
    setReferenceNumber('');
    setRemarks('');
    setOtpProof(null);
    setOtpChallengeId(null);
    setOtpMaskedMobile(null);
    setOtpCode('');
    setOtpError(null);
    setOtpNotice(null);
    setOtpLastInvalidation(null);
    clearPublicOtpProof(bookingSessionId);
    clearPublicBookingDraft(bookingSessionId);
    const nextSessionId = resetPublicBookingSessionId();
    setBookingSessionId(nextSessionId);
    setBookingError(null);
    setTab('book');
    void refreshUnifiedServices();
  };

  const leaveSlip = (next: 'book' | 'track') => {
    if (confirmedSlip && tab === 'book') resetForAnotherBooking();
    setConfirmedSlip(null);
    setTab(next);
  };

  const step1Done =
    isValidIndianMobile10(cleanMobile10) &&
    customerName.trim().length >= 2 &&
    (!otpRequired || otpGate.unlocked);
  const step2Done = selectedServiceIds.length > 0;
  const step3Done = Boolean(
    (selectedDate || minDate) && effectiveSlotStart && !serviceDailyLimitBlocked
  );
  const canConfirmBooking = Boolean(
    config && step1Done && step2Done && step3Done && !serviceDailyLimitBlocked
  );

  const canOpenWizardStep = (step: BookingWizardStep): boolean => {
    if (step === 1) return true;
    if (step === 2) return step1Done;
    if (step === 3) return step1Done && step2Done;
    return step1Done && step2Done && step3Done;
  };

  useEffect(() => {
    if (!config || confirmedSlip) return;
    if (currentStep >= 2 && !step1Done) {
      setCurrentStep(1);
    } else if (currentStep >= 3 && !step2Done) {
      setCurrentStep(2);
    } else if (currentStep >= 4 && !step3Done) {
      setCurrentStep(3);
    }
  }, [config, confirmedSlip, currentStep, step1Done, step2Done, step3Done]);

  return (
    <div className="min-h-screen bg-[#F4F6FA] text-[#0B132B] flex flex-col">
      {/* Top Official Header */}
      <header className="bg-white border-b border-slate-200 print:hidden">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <ShopLogoContainer
              logoUrl={config?.company.logoUrl}
              alt={config?.company.companyName || 'MUN COMPUTER'}
              sizeClass="h-12 w-16"
            />
            <div className="min-w-0">
              <div className="text-base sm:text-lg font-bold tracking-tight text-[#0B132B] truncate">
                {config?.company.companyName || 'MUN COMPUTER'}
              </div>
              <div className="text-xs text-slate-600 truncate">
                Online Service Appointment &amp; Queue Token Booking
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => leaveSlip('book')}
              className={`px-3.5 py-2 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                tab === 'book'
                  ? 'bg-[#0B132B] text-white border-[#0B132B]'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-[#F4F6FA]'
              }`}
            >
              Book Appointment
            </button>
            <button
              type="button"
              onClick={() => leaveSlip('track')}
              className={`px-3.5 py-2 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                tab === 'track'
                  ? 'bg-[#0B132B] text-white border-[#0B132B]'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-[#F4F6FA]'
              }`}
            >
              Track &amp; Print Slip
            </button>
            {onExitToPortal && (
              <button
                type="button"
                onClick={onExitToPortal}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-[#0B132B] whitespace-nowrap"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Staff Login
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {configError ? (
          <div className="bg-white border border-[#E61C24]/25 rounded-xl p-6 text-center space-y-3">
            <AlertCircle className="h-8 w-8 text-[#E61C24] mx-auto" />
            <div className="text-sm font-semibold text-[#0B132B]">{configError}</div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadConfig()}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Retry
            </Button>
          </div>
        ) : confirmedSlip ? (
          /* UNIFIED CONFIRMED PRINTABLE SLIP VIEW */
          <div className="space-y-4">
            <div
              className={`rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden border ${
                confirmedSlip.status === 'Completed'
                  ? 'bg-emerald-50 border-emerald-300'
                  : confirmedSlip.status === 'In Progress' || confirmedSlip.status === 'Serving'
                    ? 'bg-blue-50 border-blue-300'
                    : confirmedSlip.status === 'Cancelled' || confirmedSlip.status === 'No Show'
                      ? 'bg-red-50 border-red-200'
                      : 'bg-amber-50 border-amber-300'
              }`}
            >
              <div className="flex items-start gap-3 min-w-0">
                <CheckCircle2
                  className={`h-5 w-5 shrink-0 mt-0.5 ${
                    confirmedSlip.status === 'Completed'
                      ? 'text-emerald-700'
                      : confirmedSlip.status === 'In Progress' || confirmedSlip.status === 'Serving'
                        ? 'text-blue-700'
                        : confirmedSlip.status === 'Cancelled' || confirmedSlip.status === 'No Show'
                          ? 'text-red-700'
                          : 'text-amber-700'
                  }`}
                />
                <div className="min-w-0">
                  <div
                    className={`text-sm font-bold ${
                      confirmedSlip.status === 'Completed'
                        ? 'text-emerald-950'
                        : confirmedSlip.status === 'In Progress' || confirmedSlip.status === 'Serving'
                          ? 'text-blue-950'
                          : confirmedSlip.status === 'Cancelled' || confirmedSlip.status === 'No Show'
                            ? 'text-red-950'
                            : 'text-amber-950'
                    }`}
                  >
                    {confirmedSlip.status === 'Completed'
                      ? 'Appointment Completed ✓ — '
                      : `Appointment ${confirmedSlip.status} — `}
                    <span className="font-mono">{confirmedSlip.appointmentId}</span>
                  </div>
                  <div
                    className={`text-xs flex flex-wrap gap-x-2 gap-y-0.5 mt-0.5 ${
                      confirmedSlip.status === 'Completed'
                        ? 'text-emerald-800'
                        : confirmedSlip.status === 'In Progress' || confirmedSlip.status === 'Serving'
                          ? 'text-blue-800'
                          : confirmedSlip.status === 'Cancelled' || confirmedSlip.status === 'No Show'
                            ? 'text-red-800'
                            : 'text-amber-800'
                    }`}
                  >
                    <span>
                      Token <strong className="font-mono">{confirmedSlip.tokenNumber}</strong>
                    </span>
                    {confirmedSlip.referenceNumber && (
                      <span>
                        · REF <strong className="font-mono">{confirmedSlip.referenceNumber}</strong>
                      </span>
                    )}
                    <span>
                      · {formatAppointmentDateDDMMYYYY(confirmedSlip.appointmentDate)} ·{' '}
                      {confirmedSlip.slotRangeIst || formatTimeIST(confirmedSlip.slotStartTime)}
                    </span>
                    {confirmedSlip.status === 'Completed' && confirmedSlip.completedAt && (
                      <span className="font-mono font-semibold">
                        · Completed on {formatDateTime12hIST(confirmedSlip.completedAt)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void triggerIsolatedA4Print({
                      containerId: 'print-acknowledgement',
                      bodyClass: 'mun-printing-acknowledgement',
                    });
                  }}
                  icon={<Printer className="h-3.5 w-3.5" />}
                >
                  Print
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const receiptData = buildThermalAppointmentReceiptProps({
                      slip: confirmedSlip,
                      expectedAppUrl,
                      servicesCatalog: unifiedServices,
                    });
                    if (!receiptData) return;
                    void printThermalReceipt(receiptData);
                  }}
                  icon={<Printer className="h-3.5 w-3.5" />}
                >
                  Print HOIN 58mm Receipt
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const msgDocs = resolveAppointmentRequiredDocuments({
                      snapshot: confirmedSlip.requiredDocuments,
                      serviceRefs: (confirmedSlip.serviceItems || []).map((i) => ({
                        serviceId: i.serviceId,
                        serviceCode: i.serviceCode,
                        name: i.serviceName,
                      })),
                      servicesCatalog: mergedConfigServices,
                      includeAnnapurnaDocs:
                        Array.isArray(confirmedSlip.appliedServices) &&
                        confirmedSlip.appliedServices.length > 0,
                    });
                    const summary = buildAppointmentSummaryMessage({
                      appointmentId: confirmedSlip.appointmentId,
                      tokenNumber: confirmedSlip.tokenNumber,
                      customerName: confirmedSlip.customerName,
                      serviceName: confirmedSlip.serviceName,
                      serviceNames: (confirmedSlip.serviceItems || []).map((i) => i.serviceName).filter(Boolean),
                      appointmentDateDisplay: formatAppointmentDateDDMMYYYY(confirmedSlip.appointmentDate),
                      slotLabel: confirmedSlip.slotRangeIst || formatTimeIST(confirmedSlip.slotStartTime),
                      totalFee: Number(confirmedSlip.totalFee ?? confirmedSlip.estimatedCharge ?? 0),
                      requiredDocuments: msgDocs,
                      companyName: confirmedSlip.company?.companyName,
                      companyPhone: confirmedSlip.company?.mobile,
                    });
                    if (navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(summary);
                      setSummaryCopied(true);
                      window.setTimeout(() => setSummaryCopied(false), 2200);
                    }
                  }}
                >
                  {summaryCopied ? 'Copied Summary' : 'Copy WhatsApp/SMS'}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={downloadingPdf}
                  onClick={handleDownloadPdf}
                  icon={<Download className="h-3.5 w-3.5" />}
                >
                  Download PDF
                </Button>
                <Button variant="outline" size="sm" onClick={resetForAnotherBooking}>
                  Book Another
                </Button>
              </div>
            </div>

            {bookingError && (
              <div className="p-3 rounded-lg bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24] flex items-start gap-2 print:hidden">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{bookingError}</span>
              </div>
            )}

            {confirmedTrackingToken && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-950 print:hidden">
                <div className="font-bold min-w-0">Save Your Private Tracking Token</div>
                <div className="flex items-center gap-2 shrink-0">
                  <code className="px-2.5 py-1 rounded bg-white border border-amber-300 font-mono text-[11px] font-bold select-all">
                    {confirmedTrackingToken}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (navigator.clipboard?.writeText) {
                        void navigator.clipboard.writeText(confirmedTrackingToken);
                        setTrackingTokenCopied(true);
                        window.setTimeout(() => setTrackingTokenCopied(false), 2000);
                      }
                    }}
                  >
                    {trackingTokenCopied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              </div>
            )}

            {(() => {
              const slipDocs = resolveAppointmentRequiredDocuments({
                snapshot: confirmedSlip.requiredDocuments,
                serviceRefs: (confirmedSlip.serviceItems || []).map((i) => ({
                  serviceId: i.serviceId,
                  serviceCode: i.serviceCode,
                  name: i.serviceName,
                })),
                servicesCatalog: mergedConfigServices,
                includeAnnapurnaDocs:
                  Array.isArray(confirmedSlip.appliedServices) &&
                  confirmedSlip.appliedServices.length > 0,
              });
              return (
                <>
                  <AppointmentConfirmationSlipCard
                    slip={confirmedSlip}
                    expectedAppUrl={expectedAppUrl}
                    requiredDocuments={slipDocs}
                  />

                  {typeof document !== 'undefined' &&
                    createPortal(
                      <div id="print-acknowledgement" aria-hidden="true">
                        <div className="mun-print-sheet mun-dual-copy-sheet">
                          <div className="mun-dual-copy-panel rounded-lg">
                            <AppointmentConfirmationSlipCard
                              slip={confirmedSlip}
                              expectedAppUrl={expectedAppUrl}
                              requiredDocuments={slipDocs}
                              copyLabel="CUSTOMER COPY"
                              compact
                              className="border-0 shadow-none p-0"
                            />
                          </div>
                          <div className="mun-cut-divider border-t border-dashed border-neutral-500 text-center text-[8px] font-mono tracking-widest text-neutral-600 pt-0.5">
                            ✂ CUT HERE · CUSTOMER COPY ABOVE / OFFICE COPY BELOW ✂
                          </div>
                          <div className="mun-dual-copy-panel rounded-lg">
                            <AppointmentConfirmationSlipCard
                              slip={confirmedSlip}
                              expectedAppUrl={expectedAppUrl}
                              requiredDocuments={slipDocs}
                              copyLabel="OFFICE COPY"
                              compact
                              className="border-0 shadow-none p-0"
                            />
                          </div>
                        </div>
                      </div>,
                      document.body
                    )}
                </>
              );
            })()}
          </div>
        ) : tab === 'track' ? (
          /* PUBLIC TRACK & DOWNLOAD SLIP */
          <>
          <div className="max-w-lg mx-auto bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5">
            <h2 className="text-base font-bold text-[#0B132B]">
              Track Appointment &amp; Download Slip
            </h2>

            {trackError && (
              <div className="p-3 rounded-lg bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24] flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{trackError}</span>
              </div>
            )}

            {trackNotice && !trackError && (
              <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-[#0D2A6C] flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{trackNotice}</span>
              </div>
            )}

            <form onSubmit={handleTrackLookup} className="space-y-4">
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-center"
                  onClick={() => {
                    setTrackError(null);
                    setTrackNotice(null);
                    setQrScannerOpen(true);
                  }}
                  icon={<Camera className="h-4 w-4" />}
                >
                  Scan QR
                </Button>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Appointment ID (Optional if token provided)
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={trackAppId}
                  onChange={(e) => setTrackAppId(e.target.value.toUpperCase())}
                  placeholder="e.g. MAP-2026-27-000001"
                  className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Tracking Token <span className="text-[#E61C24]">*</span>
                </label>
                <input
                  ref={trackTokenInputRef}
                  type="text"
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={trackToken}
                  onChange={(e) => setTrackToken(e.target.value.trim())}
                  placeholder="Enter tracking token from your slip"
                  className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Registered Mobile Number
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  autoComplete="off"
                  value={trackMobile}
                  onChange={(e) => setTrackMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  placeholder="10-digit mobile number"
                  className="w-full h-10 px-3 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                className="w-full justify-center"
                loading={trackLoading}
                icon={<Ticket className="h-4 w-4" />}
              >
                View Appointment Slip
              </Button>
            </form>

            {qrScannerOpen && (
              <React.Suspense
                fallback={
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
                    <div className="rounded-xl bg-white px-5 py-4 text-xs font-medium text-slate-700 shadow-lg flex items-center gap-2">
                      <RefreshCw className="h-4 w-4 animate-spin text-[#0D2A6C]" />
                      <span>Loading QR scanner...</span>
                    </div>
                  </div>
                }
              >
                <AppointmentQrScannerModal
                  open={qrScannerOpen}
                  expectedAppUrl={expectedAppUrl}
                  onClose={() => setQrScannerOpen(false)}
                  onScanSuccess={handleQrScanSuccess}
                />
              </React.Suspense>
            )}
          </div>

          <div className="max-w-3xl mx-auto mt-6">
            <AppointmentSlipViewer
              mode="public"
              expectedAppUrl={expectedAppUrl}
              onScanQrClick={() => {
                setTrackError(null);
                setTrackNotice(null);
                setQrScannerOpen(true);
              }}
            />
          </div>
          </>
        ) : config && !config.publicBookingEnabled ? (
          <div className="max-w-xl mx-auto bg-white border border-amber-200 rounded-xl p-6 text-center space-y-3">
            <AlertCircle className="h-9 w-9 text-amber-600 mx-auto" />
            <h2 className="text-base font-bold text-[#0B132B]">
              Online Appointment Booking Is Temporarily Paused
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              The center administrator has temporarily disabled public self-service slot booking.
              Please contact {config?.company.companyName || 'MUN COMPUTER'} at{' '}
              <span className="font-mono font-semibold">
                {config?.company.mobile || 'the counter'}
              </span>{' '}
              or switch to &ldquo;Track &amp; Print Slip&rdquo; for existing bookings.
            </p>
          </div>
        ) : (
          /* 5-STEP PUBLIC APPOINTMENT BOOKING WIZARD */
          <form onSubmit={handleBookAppointment} className="space-y-5">
            {/* 5-Step Progress Bar */}
            <nav
              aria-label="Booking progress"
              className="bg-white border border-slate-200 rounded-xl p-3 sm:p-4"
            >
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {WIZARD_STEPS.map((item) => {
                  const isActive = currentStep === item.step;
                  const canOpen = canOpenWizardStep(item.step);
                  const isCompleted =
                    (item.step === 1 && step1Done && currentStep > 1) ||
                    (item.step === 2 && step2Done && currentStep > 2) ||
                    (item.step === 3 && step3Done && currentStep > 3) ||
                    (item.step === 4 && step1Done && step2Done && step3Done && currentStep > 4);
                  return (
                    <button
                      key={item.step}
                      type="button"
                      disabled={!canOpen}
                      onClick={() => {
                        if (canOpen) setCurrentStep(item.step);
                      }}
                      title={
                        canOpen
                          ? undefined
                          : !step1Done
                            ? 'Complete Step 1 (Mobile, OTP & Name) first.'
                            : !step2Done
                              ? 'Select at least one service in Step 2 first.'
                              : 'Select a date and slot in Step 3 first.'
                      }
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-left transition-colors ${
                        isActive
                          ? 'bg-[#0B132B] text-white border-[#0B132B]'
                          : isCompleted
                            ? 'bg-emerald-50 text-emerald-900 border-emerald-200 hover:bg-emerald-100/70'
                            : canOpen
                              ? 'bg-[#F4F6FA] text-slate-700 border-slate-200 hover:bg-slate-100'
                              : 'bg-[#F4F6FA] text-slate-400 border-slate-200 opacity-60 cursor-not-allowed'
                      }`}
                    >
                      <span
                        className={`h-5 w-5 rounded-full text-[11px] font-mono font-bold flex items-center justify-center shrink-0 ${
                          isActive
                            ? 'bg-white text-[#0B132B]'
                            : isCompleted
                              ? 'bg-emerald-700 text-white'
                              : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {isCompleted ? <Check className="h-3 w-3" /> : item.step}
                      </span>
                      <span className="text-xs font-semibold truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </nav>

            {/* STEP 1: MOBILE NO & OTP LOGIN + APPLICANT FULL NAME */}
            {currentStep === 1 && (
              <>
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[#0B132B] flex items-center gap-2">
                    <User className="h-4 w-4 text-[#0D2A6C]" />
                    1. Mobile No &amp; OTP Login
                  </h2>
                  {otpGate.unlocked && otpRequired && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-800">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Verified · {formatCountdown(otpGate.remainingSeconds)} left
                    </span>
                  )}
                </div>

                {/* Mobile & OTP Box */}
                <div className="p-4 rounded-lg bg-[#F4F6FA] border border-slate-200 space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                    <div className={otpRequired ? 'md:col-span-8' : 'md:col-span-12'}>
                      <label className="block text-xs font-semibold text-slate-800 mb-1">
                        Mobile Number (10 digits) <span className="text-[#E61C24]">*</span>
                      </label>
                      <div className="relative">
                        <Smartphone className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="tel"
                          inputMode="numeric"
                          required
                          autoComplete="off"
                          value={mobile}
                          onChange={(e) => handleMobileChange(e.target.value)}
                          placeholder="Enter 10-digit Indian mobile number"
                          className="w-full h-10 pl-8 pr-3 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0D2A6C]"
                        />
                      </div>
                    </div>

                    {otpRequired && (
                      <div className="md:col-span-4 space-y-1">
                        <Button
                          type="button"
                          variant="outline"
                          className="w-full justify-center h-10"
                          loading={otpSending}
                          disabled={!isValidIndianMobile10(cleanMobile10) || resendSeconds > 0}
                          onClick={() => void handleSendOtp()}
                        >
                          {resendSeconds > 0
                            ? `Resend in ${resendSeconds}s`
                            : otpChallengeId
                              ? 'Resend OTP'
                              : 'Send SMS OTP'}
                        </Button>
                        {!isValidIndianMobile10(cleanMobile10) && !otpGate.unlocked && (
                          <p className="text-[11px] text-slate-600" role="status">
                            {pbCopy.sendOtpDisabledReason}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {otpRequired && otpChallengeId && !otpGate.unlocked && (
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end pt-2 border-t border-slate-200">
                      <div className="md:col-span-8">
                        <label className="block text-xs font-semibold text-slate-800 mb-1">
                          Enter 6-Digit SMS OTP{' '}
                          {otpMaskedMobile ? `(sent to ${otpMaskedMobile})` : ''}{' '}
                          <span className="text-[#E61C24]">*</span>
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          autoComplete="one-time-code"
                          value={otpCode}
                          onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="Enter 6-digit OTP"
                          className="w-full h-10 px-3 text-sm font-mono tracking-[0.25em] bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0D2A6C]"
                        />
                      </div>
                      <div className="md:col-span-4">
                        <Button
                          type="button"
                          variant="primary"
                          className="w-full justify-center h-10"
                          loading={otpVerifying}
                          disabled={otpCode.replace(/\D/g, '').length !== 6}
                          onClick={() => void handleVerifyOtp()}
                          icon={<ShieldCheck className="h-4 w-4" />}
                        >
                          Verify OTP
                        </Button>
                      </div>
                    </div>
                  )}

                  {!otpRequired && (
                    <div className="text-xs text-slate-600 flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
                      <span>
                        OTP verification is currently turned off by the center admin. Enter your
                        mobile number and full name to continue.
                      </span>
                    </div>
                  )}

                  {otpError && (
                    <div className="p-2.5 rounded-md bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24] flex items-start gap-2">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{otpError}</span>
                    </div>
                  )}

                  {otpNotice && !otpError && (
                    <div className="p-2.5 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-700" />
                      <span>{otpNotice}</span>
                    </div>
                  )}
                </div>

                {/* Applicant Details (No CRM auto-create, no customer lists shown) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Applicant Full Name <span className="text-[#E61C24]">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="off"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Enter full name as per Aadhaar / ID"
                      className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Father / Husband Name (Optional)
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      value={fatherOrHusbandName}
                      onChange={(e) => setFatherOrHusbandName(e.target.value)}
                      placeholder="Father or spouse full name"
                      className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Existing Customer ID (Optional)
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      value={existingCustomerId}
                      onChange={(e) => setExistingCustomerId(e.target.value)}
                      placeholder="Enter manually if you already have a CID"
                      className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Application / Claim Reference No (Optional)
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      value={referenceNumber}
                      onChange={(e) => setReferenceNumber(e.target.value)}
                      placeholder="Existing application or portal reference"
                      className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      Remarks / Purpose Note (Optional)
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      value={remarks}
                      onChange={(e) => setRemarks(e.target.value)}
                      placeholder="Any brief note about required documents or work"
                      className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-slate-500">
                  Public booking does not create or modify CRM Customer IDs automatically. Existing
                  Customer ID and Reference No are stored only if entered manually above.
                </p>

                <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-end gap-2 border-t border-slate-100">
                  {!step1Done && (
                    <span className="text-xs text-slate-600" role="status">
                      {!isValidIndianMobile10(cleanMobile10)
                        ? pbCopy.sendOtpDisabledReason
                        : otpRequired && !otpGate.unlocked
                          ? pbCopy.step1VerifyOtpHint
                          : pbCopy.step1NameRequiredHint}
                    </span>
                  )}
                  <Button
                    type="button"
                    variant="primary"
                    disabled={!step1Done}
                    onClick={() => setCurrentStep(2)}
                    icon={<ArrowRight className="h-4 w-4" />}
                  >
                    Next: Select Services
                  </Button>
                </div>
              </section>
              <ReadOnlySlotPreviewCard />
              </>
            )}

            {/* STEP 2: SELECT SERVICES (Multi-select 1 to 4) */}
            {currentStep === 2 && (
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[#0B132B]">
                    2. Select Services (1 to {maxServicesAllowed})
                  </h2>
                  <div className="relative w-full sm:w-72">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={serviceSearch}
                      onChange={(e) => setServiceSearch(e.target.value)}
                      placeholder="Search service name or code..."
                      className="w-full h-9 pl-8 pr-3 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D2A6C]"
                    />
                  </div>
                </div>

                {/* Selected Services Chips & Running Summary */}
                <div className="p-3.5 rounded-lg bg-[#F4F6FA] border border-slate-200 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-800">
                      Selected Services:{' '}
                      <span className="font-mono font-bold text-[#0D2A6C]">
                        {selectionTotals.totalServices} / {maxServicesAllowed}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-slate-700 tabular-nums">
                      {selectionTotals.totalDurationMinutes} mins ({selectionTotals.totalCapacityUnits}{' '}
                      unit{selectionTotals.totalCapacityUnits === 1 ? '' : 's'}) · {selectionTotals.totalTasks}{' '}
                      task{selectionTotals.totalTasks === 1 ? '' : 's'}
                    </span>
                  </div>

                  {/* Step 2 Summary Fee Breakdown */}
                  <div
                    data-testid="step2-fee-summary"
                    className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]"
                  >
                    <div className="rounded-md bg-white border border-slate-200 px-2.5 py-1.5 flex items-center justify-between sm:block">
                      <span className="text-slate-500">Service Fee (₹)</span>
                      <div className="font-mono font-bold text-[#0B132B] tabular-nums">
                        {selectionTotals.serviceFee > 0
                          ? formatINR(selectionTotals.serviceFee)
                          : '₹0.00 / Free'}
                      </div>
                    </div>
                    <div className="rounded-md bg-white border border-slate-200 px-2.5 py-1.5 flex items-center justify-between sm:block">
                      <span className="text-slate-500">Bundle Fee (₹)</span>
                      <div className="font-mono font-bold text-[#0A2E8A] tabular-nums">
                        {selectionTotals.bundleFee > 0
                          ? formatINR(selectionTotals.bundleFee)
                          : '₹0.00 / Free'}
                      </div>
                    </div>
                    <div className="rounded-md bg-white border border-[#0D2A6C]/30 px-2.5 py-1.5 flex items-center justify-between sm:block">
                      <span className="text-slate-600 font-medium">Total Fee / Payable (₹)</span>
                      <div className="font-mono font-bold text-emerald-800 tabular-nums">
                        {selectionTotals.totalFee > 0
                          ? formatINR(selectionTotals.totalFee)
                          : '₹0.00 / Free'}
                      </div>
                    </div>
                  </div>

                  {resolvedSelectedServices.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {resolvedSelectedServices.map((svc) => (
                        <div
                          key={svc.serviceId}
                          className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#0D2A6C]/5 border border-[#0D2A6C]/25 text-xs text-[#0B132B]"
                        >
                          <span className="font-semibold">{svc.name}</span>
                          <span className="font-mono text-[11px] text-[#0D2A6C] tabular-nums">
                            {svc.fee > 0 ? formatINR(svc.fee) : '₹0.00 / Free'} · {svc.durationMinutes}m ({svc.units}u)
                          </span>
                          <button
                            type="button"
                            aria-label={`Remove ${svc.name}`}
                            onClick={() => handleRemoveService(svc.serviceId)}
                            className="p-0.5 rounded hover:bg-blue-200/70 text-[#0D2A6C]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500">
                      No services selected yet. Click services below to add them.
                    </div>
                  )}

                  {serviceLimitError && (
                    <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 flex items-center gap-1.5">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      <span>{serviceLimitError}</span>
                    </div>
                  )}
                </div>

                {/* Searchable Multi-Select Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-80 overflow-y-auto pr-1">
                  {filteredServices.map((svc) => {
                    const isSelected = selectedServiceIds.includes(svc.serviceId);
                    const durationMins = resolveServiceDurationMinutes(svc.serviceId, {
                      slotDurationMinutes: config?.slotDurationMinutes,
                      perServiceSettings: config?.perServiceSettings,
                    });
                    const units = calculateCapacityUnits(durationMins, baseSlotMinutes);
                    const fee = Number(
                      svc.totalCustomerCharge ?? svc.price ?? svc.customerCharge ?? 0
                    );
                    return (
                      <button
                        key={svc.serviceId}
                        type="button"
                        onClick={() => handleToggleService(svc)}
                        className={`text-left p-3 rounded-lg border transition-colors ${
                          isSelected
                            ? 'bg-[#0D2A6C]/5 border-[#0D2A6C] ring-1 ring-blue-700'
                            : 'bg-white border-slate-200 hover:border-[#0D2A6C] hover:bg-blue-50/30'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-xs font-semibold text-[#0B132B] line-clamp-2">
                            {svc.name}
                          </div>
                          <span
                            className={`h-5 w-5 rounded flex items-center justify-center shrink-0 border ${
                              isSelected
                                ? 'bg-[#0D2A6C] text-white border-[#0D2A6C]'
                                : 'bg-white text-slate-500 border-slate-300'
                            }`}
                          >
                            {isSelected ? (
                              <Check className="h-3 w-3" />
                            ) : (
                              <Plus className="h-3 w-3" />
                            )}
                          </span>
                        </div>
                        <div className="mt-2 flex items-center justify-between text-[11px] text-slate-600">
                          <span className="truncate font-mono">
                            {svc.serviceCode} · {durationMins}m ({units}u)
                          </span>
                          <span className="font-mono font-bold text-[#0B132B] shrink-0 ml-2 tabular-nums">
                            {fee > 0 ? formatINR(fee) : '₹0.00 / Free'}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                  {filteredServices.length === 0 && (
                    <div className="col-span-full text-center py-6 text-xs text-slate-500">
                      No matching active services found.
                    </div>
                  )}
                </div>

                {resolvedSelectedServices.length > 0 && (
                  <RequiredDocumentsNotice
                    documents={collectRequiredDocumentsSnapshot({
                      serviceRefs: resolvedSelectedServices.map((s) => ({
                        serviceId: s.serviceId,
                        serviceCode: s.serviceCode,
                        name: s.name,
                        requiredDocuments: s.requiredDocuments,
                      })),
                      servicesCatalog: mergedConfigServices,
                      includeAnnapurnaDocs: hasAnnapurnaSelected,
                    })}
                  />
                )}

                {hasAnnapurnaSelected && (
                  <AnnapurnaBookingBundleCard
                    config={annapurnaBundleConfig}
                    totals={annapurnaBundleTotals}
                    familyMemberCount={annapurnaFamilyMembers}
                    onFamilyMemberCountChange={(count) => {
                      setAnnapurnaFamilyMembers(count);
                      setSelectedSlotStart('');
                    }}
                    selectedOptionalKeys={annapurnaOptionalKeys}
                    onToggleOptionalKey={(key) => {
                      setAnnapurnaOptionalKeys((prev) =>
                        prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
                      );
                      setSelectedSlotStart('');
                    }}
                    bundlePrice={
                      resolvedSelectedServices.find((s) =>
                        isAnnapurnaServiceCandidate({
                          serviceId: s.serviceId,
                          serviceCode: s.serviceCode,
                          name: s.name,
                        })
                      )?.fee
                    }
                    serviceFee={selectionTotals.serviceFee}
                    bundleFee={selectionTotals.bundleFee}
                    totalFee={selectionTotals.totalFee}
                  />
                )}

                {selectedServiceIds.length > 0 && (
                  <FamilyMemberSlotPanel
                    familyMode={familyMode}
                    onChangeMode={(mode) => {
                      setFamilyMode(mode);
                      setSelectedSlotStart('');
                    }}
                    members={familyMembers}
                    onChangeMembers={(next) => {
                      setFamilyMembers(next);
                      setSelectedSlotStart('');
                    }}
                    primaryApplicantName={customerName}
                    primaryMobile={cleanMobile10}
                    primaryServiceIds={selectedServiceIds}
                    availableServices={mergedConfigServices}
                    plan={familyPlan}
                  />
                )}

                <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-slate-100">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCurrentStep(1)}
                    icon={<ArrowLeft className="h-4 w-4" />}
                  >
                    Back: Mobile &amp; OTP
                  </Button>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    {selectedServiceIds.length === 0 && (
                      <span className="text-xs text-amber-800" role="alert">
                        {pbCopy.step2SelectServiceReason}
                      </span>
                    )}
                    <Button
                      type="button"
                      variant="primary"
                      disabled={selectedServiceIds.length === 0}
                      onClick={() => setCurrentStep(3)}
                      icon={<ArrowRight className="h-4 w-4" />}
                    >
                      Next: Date &amp; Available Slot
                    </Button>
                  </div>
                </div>
              </section>
            )}

            {/* STEP 3: DATE & IST SLOT SELECTION */}
            {currentStep === 3 && (
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-[#0B132B] flex items-center gap-2">
                      <Calendar className="h-4 w-4 text-[#0D2A6C]" />
                      3. Select Date &amp; Available Slot (Asia/Kolkata IST)
                    </h2>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Required contiguous duration:{' '}
                      <strong className="font-mono text-slate-800">
                        {selectionTotals.totalDurationMinutes} mins
                      </strong>{' '}
                      ({selectionTotals.totalCapacityUnits} unit
                      {selectionTotals.totalCapacityUnits === 1 ? '' : 's'} of {baseSlotMinutes}m) ·
                      Window up to {effectiveAdvanceDays} day
                      {effectiveAdvanceDays === 1 ? '' : 's'} ahead.
                    </p>
                  </div>
                  {canLoadSlots && (
                    <div className="flex items-center gap-2">
                      <input
                        type="date"
                        aria-label="Appointment Date (Asia/Kolkata IST)"
                        min={minDate}
                        max={maxDate || undefined}
                        value={selectedDate}
                        onChange={(e) => {
                          const nextDate = e.target.value;
                          setSelectedDate(nextDate);
                          setSelectedSlotStart('');
                          if (!nextDate) {
                            setSlotsData(null);
                            setSlotsError(null);
                          }
                        }}
                        className="h-9 px-3 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#0D2A6C]"
                      />
                      {selectedDate && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          loading={loadingSlots}
                          onClick={() => void loadSlotsForDate(selectedDate, selectedServiceIds)}
                          icon={<RefreshCw className="h-3.5 w-3.5" />}
                        >
                          Refresh
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {bookingError && (
                  <div role="alert" className="p-3 rounded-lg bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24]">
                    {bookingError}
                  </div>
                )}

                {slotsRequireOtp && !otpGate.unlocked ? (
                  <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2">
                      <Lock className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        Verify your 10-digit mobile number with SMS OTP in Step 1 to view live
                        available IST time slots.
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentStep(1)}
                    >
                      Go to Step 1
                    </Button>
                  </div>
                ) : selectedServiceIds.length === 0 ? (
                  <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-3">
                    <span>Select at least one service in Step 2 first to check slots.</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentStep(2)}
                    >
                      Go to Step 2
                    </Button>
                  </div>
                ) : (
                  <>
                    {loadingSlots && (
                      <div className="p-6 text-center text-xs text-slate-500">
                        Checking real-time slot availability for{' '}
                        {formatAppointmentDateDDMMYYYY(selectedDate)}...
                      </div>
                    )}

                    {!loadingSlots && slotsError && (
                      <div className="p-3 rounded-lg bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24] flex items-center justify-between gap-2">
                        <span>{slotsError}</span>
                      </div>
                    )}

                    {!loadingSlots && slotsData && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-3 py-2 rounded-md bg-[#F4F6FA] border border-slate-200">
                          <span>
                            Remaining Daily Capacity ({formatAppointmentDateDDMMYYYY(slotsData.date)}
                            ):{' '}
                            <strong className="font-mono tabular-nums text-[#0B132B]">
                              {slotsData.remainingCapacity} / {slotsData.dailyCapacity} units
                            </strong>
                          </span>
                          <span className="text-slate-600">
                            {slotsData.isPastDate
                              ? 'Past date — select today or a future date.'
                              : !slotsData.isWithinWindow
                                ? `Outside advance window (book within ${effectiveAdvanceDays} day${effectiveAdvanceDays === 1 ? '' : 's'}).`
                                : !slotsData.isWorkingDay || slotsData.isClosed
                                  ? slotsData.closedReason || 'Center is closed on this date.'
                                  : serviceDailyLimitBlocked
                                    ? 'Service daily booking limit reached — choose another date.'
                                    : !slotsData.bookingEnabled
                                      ? 'Online booking is paused for selected services.'
                                      : slotsData.remainingCapacity < selectionTotals.totalCapacityUnits
                                        ? 'Remaining daily capacity is insufficient for selected services — please pick another date.'
                                        : `${slotsData.slots.filter((s) => validateSlotForCurrentSelection(s.slotStartTime)?.ok).length} slots open`}
                          </span>
                        </div>

                        {serviceDailyLimitBlocked && blockedServiceLimit && (
                          <div
                            role="alert"
                            className="p-3 rounded-lg bg-red-50 border border-red-300 flex items-start gap-2.5 text-xs text-red-900"
                          >
                            <AlertCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                            <div className="space-y-0.5">
                              <div className="font-bold">
                                Today&apos;s limit full for this service (
                                {blockedServiceLimit.bookedCount}/
                                {blockedServiceLimit.dailyBookingLimit} booked)
                              </div>
                              <div className="text-red-800">
                                {blockedServiceLimit.serviceName} has reached its daily booking
                                limit on {formatAppointmentDateDDMMYYYY(slotsData.date)}. Please
                                choose another date to continue.
                              </div>
                            </div>
                          </div>
                        )}

                        {!serviceDailyLimitBlocked &&
                          lowServiceLimits.map((item) => (
                            <div
                              key={item.serviceId}
                              role="status"
                              className="p-3 rounded-lg bg-orange-50 border border-orange-300 flex items-start gap-2.5 text-xs text-orange-950"
                            >
                              <AlertCircle className="h-4 w-4 text-orange-600 shrink-0 mt-0.5" />
                              <div>
                                <span className="font-bold">
                                  Only {item.remaining} slot{item.remaining === 1 ? '' : 's'} left
                                  for this service today!
                                </span>{' '}
                                <span className="text-orange-800">
                                  ({item.serviceName}: {item.bookedCount}/
                                  {item.dailyBookingLimit} booked on{' '}
                                  {formatAppointmentDateDDMMYYYY(slotsData.date)})
                                </span>
                              </div>
                            </div>
                          ))}

                        {(!slotsData.isWorkingDay ||
                          slotsData.isClosed ||
                          !slotsData.isWithinWindow ||
                          slotsData.isPastDate ||
                          serviceDailyLimitBlocked ||
                          slotsData.remainingCapacity < selectionTotals.totalCapacityUnits) &&
                          slotsData.nextAvailableWorkingDate && (
                            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
                              <span>
                                Next available date:{' '}
                                <strong className="font-mono">
                                  {formatAppointmentDateDDMMYYYY(slotsData.nextAvailableWorkingDate)}
                                </strong>
                                {slotsData.nextAvailableSlot
                                  ? ` (${slotsData.nextAvailableSlot})`
                                  : ''}
                              </span>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setSelectedDate(slotsData.nextAvailableWorkingDate!);
                                  setSelectedSlotStart('');
                                }}
                              >
                                Switch to{' '}
                                {formatAppointmentDateDDMMYYYY(slotsData.nextAvailableWorkingDate)}
                              </Button>
                            </div>
                          )}

                        {familyMode === 'FAMILY' &&
                          !slotsData.isPastDate &&
                          !slotsData.isClosed &&
                          !serviceDailyLimitBlocked && (
                          <ConsecutiveSlotGrid
                            windows={familyConsecutiveWindows}
                            selectedStartTime={selectedSlotStart}
                            onSelectWindow={(win) => setSelectedSlotStart(win.slotStartTime)}
                            requiredSlots={familyPlan.requiredSlots}
                            totalDurationMinutes={familyPlan.totalDurationMinutes}
                          />
                        )}

                        {familyMode !== 'FAMILY' &&
                          !slotsData.isPastDate &&
                          slotsData.isWithinWindow &&
                          slotsData.isWorkingDay &&
                          !slotsData.isClosed &&
                          slotsData.bookingEnabled !== false &&
                          slotsData.remainingCapacity >= selectionTotals.totalCapacityUnits && (
                            <div className="space-y-3">
                              <div
                                className="flex flex-wrap items-center gap-1.5"
                                role="group"
                                aria-label="Filter slots by session"
                              >
                                {(
                                  [
                                    { key: 'ALL', label: 'All Sessions' },
                                    { key: 'MORNING', label: 'Morning' },
                                    { key: 'AFTERNOON', label: 'Afternoon' },
                                    { key: 'EVENING', label: 'Evening' },
                                  ] as Array<{
                                    key: 'ALL' | AppointmentSlotSession;
                                    label: string;
                                  }>
                                ).map((sessionOpt) => {
                                  const active = slotSessionFilter === sessionOpt.key;
                                  const count = slotSessionCounts[sessionOpt.key];
                                  return (
                                    <button
                                      key={sessionOpt.key}
                                      type="button"
                                      onClick={() => setSlotSessionFilter(sessionOpt.key)}
                                      className={`px-3 py-1.5 rounded-md border text-xs font-semibold transition-colors ${
                                        active
                                          ? 'bg-[#0B132B] text-white border-[#0B132B]'
                                          : 'bg-white text-slate-700 border-slate-300 hover:bg-[#F4F6FA]'
                                      }`}
                                    >
                                      {sessionOpt.label}{' '}
                                      <span className="font-mono text-[11px] opacity-80">
                                        ({count})
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>

                              {hiddenPastSlotsCount > 0 && (
                                <div className="px-3 py-2 rounded-md bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex items-center gap-2">
                                  <Clock className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                                  <span>
                                    {hiddenPastSlotsCount} earlier IST slot
                                    {hiddenPastSlotsCount === 1 ? '' : 's'} for today have passed and
                                    are hidden from online booking.
                                  </span>
                                </div>
                              )}

                              {filteredSlots.length === 0 ? (
                                <div className="p-4 rounded-lg bg-[#F4F6FA] border border-slate-200 text-xs text-slate-600 text-center">
                                  {publicUpcomingSlots.length === 0 && hiddenPastSlotsCount > 0 ? (
                                    <>
                                      All online slots for today have passed. Please select the next
                                      available working date.
                                    </>
                                  ) : (
                                    <>
                                      No slots scheduled in the{' '}
                                      <strong className="capitalize">
                                        {slotSessionFilter.toLowerCase()}
                                      </strong>{' '}
                                      session for this date. Switch to another session above.
                                    </>
                                  )}
                                </div>
                              ) : (
                                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2">
                                  {filteredSlots.map((slot) => {
                                    const isSelected = effectiveSlotStart === slot.slotStartTime;
                                    const isBlockedSlot = Boolean(
                                      slot.isBlocked || slot.availabilityReason === 'BLOCKED'
                                    );
                                    const validation = validateSlotForCurrentSelection(slot.slotStartTime);
                                    const isAvailable =
                                      Boolean(validation?.ok) &&
                                      !isBlockedSlot &&
                                      !serviceDailyLimitBlocked;
                                    const spanEnd =
                                      slot.bookingEndTimeDisplay ||
                                      formatTimeIST(
                                        validation?.ok
                                          ? validation.bookingEndTime
                                          : slot.bookingEndTime
                                      );
                                    const unavailableTooltip =
                                      slot.unavailableReason ||
                                      (isBlockedSlot
                                        ? slot.blockedReason || 'Blocked by operator leave rule'
                                        : '') ||
                                      (validation && !validation.ok ? validation.message : '') ||
                                      (slot.status === 'PAST'
                                        ? 'Past time in IST'
                                        : 'Unavailable / booked');
                                    return (
                                      <button
                                        key={slot.slotStartTime}
                                        type="button"
                                        disabled={!isAvailable}
                                        onClick={() => setSelectedSlotStart(slot.slotStartTime)}
                                        className={`px-2.5 py-2 rounded-md border text-xs font-mono tabular-nums transition-colors ${
                                          isSelected
                                            ? 'bg-[#0D2A6C] text-white border-blue-900 font-bold'
                                            : isAvailable
                                              ? 'bg-white text-[#0B132B] border-slate-300 hover:border-[#0D2A6C] hover:bg-[#0D2A6C]/5'
                                              : isBlockedSlot
                                                ? 'bg-amber-50/70 text-amber-800/80 border-amber-200 cursor-not-allowed'
                                                : 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed line-through'
                                        }`}
                                        title={
                                          isAvailable
                                            ? `${formatTimeIST(slot.slotStartTime)} - ${spanEnd}`
                                            : unavailableTooltip
                                        }
                                      >
                                        <div>{formatTimeIST(slot.slotStartTime)}</div>
                                        {isBlockedSlot ? (
                                          <div className="text-[10px] font-sans font-semibold text-amber-800">
                                            Blocked
                                          </div>
                                        ) : spanEnd ? (
                                          <div className="text-[10px] opacity-80">to {spanEnd}</div>
                                        ) : null}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}
                      </div>
                    )}
                  </>
                )}

                <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCurrentStep(2)}
                    icon={<ArrowLeft className="h-4 w-4" />}
                  >
                    Back: Select Services
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={!step3Done}
                    onClick={() => setCurrentStep(4)}
                    icon={<ArrowRight className="h-4 w-4" />}
                  >
                    Next: Review Details
                  </Button>
                </div>
              </section>
            )}

            {/* STEP 4: REVIEW APPOINTMENT DETAILS */}
            {currentStep === 4 && (
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <h2 className="text-sm font-bold text-[#0B132B] flex items-center gap-2">
                  <ClipboardCheck className="h-4 w-4 text-[#0D2A6C]" />
                  4. Review Appointment Details
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-[#F4F6FA] border border-slate-200 space-y-0.5">
                    <div className="text-slate-500">Applicant</div>
                    <div className="font-bold text-[#0B132B]">
                      {customerName.trim() || '—'}
                    </div>
                    <div className="font-mono text-slate-700">Mob: {cleanMobile10 || '—'}</div>
                    {fatherOrHusbandName.trim() && (
                      <div className="text-slate-600">
                        S/O / W/O: {fatherOrHusbandName.trim()}
                      </div>
                    )}
                    {(existingCustomerId.trim() || referenceNumber.trim()) && (
                      <div className="font-mono text-[11px] text-slate-600">
                        {existingCustomerId.trim() ? `CID: ${existingCustomerId.trim()}` : ''}
                        {existingCustomerId.trim() && referenceNumber.trim() ? ' · ' : ''}
                        {referenceNumber.trim() ? `REF: ${referenceNumber.trim()}` : ''}
                      </div>
                    )}
                  </div>
                  <div className="p-3 rounded-lg bg-[#F4F6FA] border border-slate-200 space-y-0.5">
                    <div className="text-slate-500">Date &amp; Slot (IST)</div>
                    <div className="font-bold text-[#0B132B]">
                      {selectedDate || minDate
                        ? formatAppointmentDateDDMMYYYY(selectedDate || minDate)
                        : '—'}
                    </div>
                    <div className="font-mono text-slate-700">
                      {effectiveSlotStart
                        ? `${formatTimeIST(effectiveSlotStart)}${
                            selectedSlotInfo?.bookingEndTimeDisplay
                              ? ` - ${selectedSlotInfo.bookingEndTimeDisplay}`
                              : ''
                          }`
                        : '—'}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {selectionTotals.totalDurationMinutes} min ·{' '}
                      {selectionTotals.totalCapacityUnits} unit
                      {selectionTotals.totalCapacityUnits === 1 ? '' : 's'} ({baseSlotMinutes}m/unit)
                    </div>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-lg overflow-hidden text-xs">
                  <table className="w-full text-left">
                    <thead className="bg-[#F4F6FA] border-b border-slate-200 text-slate-500">
                      <tr>
                        <th className="px-3 py-2">#</th>
                        <th className="px-3 py-2">Service Name</th>
                        <th className="px-3 py-2">Code</th>
                        <th className="px-3 py-2 text-right">Duration</th>
                        <th className="px-3 py-2 text-right">Service Fee</th>
                        <th className="px-3 py-2 text-right">Bundle Fee</th>
                        <th className="px-3 py-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {resolvedSelectedServices.map((svc, idx) => (
                        <tr key={svc.serviceId}>
                          <td className="px-3 py-2 font-mono text-slate-500">{idx + 1}</td>
                          <td className="px-3 py-2 font-semibold text-[#0B132B]">
                            {svc.name}
                            {svc.memberMultiplier > 1 && (
                              <span className="ml-1.5 font-mono text-[10px] font-normal text-slate-500">
                                ({svc.memberMultiplier} members)
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-600">
                            {svc.serviceCode}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {svc.durationMinutes}m ({svc.units}u)
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {svc.serviceFee > 0 ? formatINR(svc.serviceFee) : '₹0.00 / Free'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-[#0A2E8A]">
                            {svc.bundleFee > 0 ? formatINR(svc.bundleFee) : '₹0.00 / Free'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                            {svc.fee > 0 ? formatINR(svc.fee) : '₹0.00 / Free'}
                          </td>
                        </tr>
                      ))}
                      {hasAnnapurnaSelected && annapurnaBundleTotals.appliedServices.map((bs) => {
                        const bsFee = typeof bs.fee === 'number' && Number.isFinite(bs.fee) ? bs.fee : 0;
                        const bsTotal = Math.round(bsFee * annapurnaFamilyMembers * 100) / 100;
                        return (
                          <tr key={`bundle-${bs.key}`} className="bg-blue-50/30 text-[11px]">
                            <td className="px-3 py-1.5 font-mono text-slate-400">↳</td>
                            <td className="px-3 py-1.5 text-slate-700">
                              {bs.label}{' '}
                              <span className="font-mono text-[10px] text-slate-500">
                                ({bs.locked ? 'auto-attached' : 'optional bundle'})
                              </span>
                            </td>
                            <td className="px-3 py-1.5 font-mono text-slate-500">{bs.key}</td>
                            <td className="px-3 py-1.5 text-right font-mono text-slate-600 tabular-nums">
                              {bs.minutes * annapurnaFamilyMembers}m
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono text-slate-400">—</td>
                            <td className="px-3 py-1.5 text-right font-mono text-[#0A2E8A] tabular-nums">
                              {bsTotal > 0 ? formatINR(bsTotal) : '₹0.00 / Free'}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono text-slate-600 tabular-nums">
                              {bsTotal > 0 ? formatINR(bsTotal) : 'Included'}
                            </td>
                          </tr>
                        );
                      })}
                      {resolvedSelectedServices.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-3 py-4 text-center text-slate-500">
                            No services selected.
                          </td>
                        </tr>
                      )}
                    </tbody>
                    <tfoot className="bg-[#F4F6FA] border-t border-slate-200 font-bold text-[#0B132B]">
                      <tr>
                        <td colSpan={3} className="px-3 py-2.5">
                          Total ({selectionTotals.totalServices} service
                          {selectionTotals.totalServices === 1 ? '' : 's'} · {selectionTotals.totalTasks}{' '}
                          task{selectionTotals.totalTasks === 1 ? '' : 's'})
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {selectionTotals.totalDurationMinutes}m ({selectionTotals.totalCapacityUnits}u)
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {selectionTotals.serviceFee > 0 ? formatINR(selectionTotals.serviceFee) : '₹0.00 / Free'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[#0A2E8A]">
                          {selectionTotals.bundleFee > 0 ? formatINR(selectionTotals.bundleFee) : '₹0.00 / Free'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-800">
                          {selectionTotals.totalFee > 0 ? formatINR(selectionTotals.totalFee) : '₹0.00 / Free'}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {hasAnnapurnaSelected && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-1.5">
                    <div className="font-bold uppercase tracking-wide text-[11px]">
                      Required Documents — Annapurna Yojana
                    </div>
                    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 list-disc pl-4 text-[11px]">
                      {ANNAPURNA_REQUIRED_DOCUMENTS.map((docLabel) => (
                        <li key={docLabel} className="font-medium">
                          {docLabel}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {remarks.trim() && (
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
                    <span className="font-semibold text-slate-900">Remarks:</span> {remarks.trim()}
                  </div>
                )}

                <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCurrentStep(3)}
                    icon={<ArrowLeft className="h-4 w-4" />}
                  >
                    Back: Date &amp; Slot
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={!canConfirmBooking}
                    onClick={() => setCurrentStep(5)}
                    icon={<ArrowRight className="h-4 w-4" />}
                  >
                    Next: Confirm Booking
                  </Button>
                </div>
              </section>
            )}

            {/* STEP 5: CONFIRM APPOINTMENT & SLIP DOWNLOAD */}
            {currentStep === 5 && (
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <h2 className="text-sm font-bold text-[#0B132B] flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  5. Confirm Appointment &amp; Slip Download
                </h2>

                <div className="p-4 rounded-lg bg-[#F4F6FA] border border-slate-200 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#0B132B]">
                      Applicant: {customerName.trim() || '—'} ({cleanMobile10 || '—'})
                    </span>
                    <span className="font-mono font-bold text-[#0D2A6C]">
                      {selectedDate || minDate
                        ? formatAppointmentDateDDMMYYYY(selectedDate || minDate)
                        : '—'}{' '}
                      · {effectiveSlotStart ? formatTimeIST(effectiveSlotStart) : '—'}
                    </span>
                  </div>
                  <div className="text-slate-700">
                    {selectionTotals.totalServices} service
                    {selectionTotals.totalServices === 1 ? '' : 's'} · Total Duration:{' '}
                    <strong className="font-mono">
                      {selectionTotals.totalDurationMinutes} mins ({selectionTotals.totalCapacityUnits}{' '}
                      unit{selectionTotals.totalCapacityUnits === 1 ? '' : 's'})
                    </strong>{' '}
                    · Tasks: <strong className="font-mono">{selectionTotals.totalTasks}</strong>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs">
                    <span>
                      Service Fee:{' '}
                      <strong>
                        {selectionTotals.serviceFee > 0 ? formatINR(selectionTotals.serviceFee) : '₹0.00 / Free'}
                      </strong>
                    </span>
                    <span>
                      Bundle Fee:{' '}
                      <strong className="text-[#0A2E8A]">
                        {selectionTotals.bundleFee > 0 ? formatINR(selectionTotals.bundleFee) : '₹0.00 / Free'}
                      </strong>
                    </span>
                    <span>
                      Total Payable:{' '}
                      <strong className="text-emerald-800">
                        {selectionTotals.totalFee > 0 ? formatINR(selectionTotals.totalFee) : '₹0.00 / Free'}
                      </strong>
                    </span>
                  </div>
                </div>

                {hasAnnapurnaSelected && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-1.5">
                    <div className="font-bold uppercase tracking-wide text-[11px]">
                      Required Documents — Annapurna Yojana
                    </div>
                    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 list-disc pl-4 text-[11px]">
                      {ANNAPURNA_REQUIRED_DOCUMENTS.map((docLabel) => (
                        <li key={docLabel} className="font-medium">
                          {docLabel}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="p-3 rounded-lg bg-slate-50 border border-slate-300 text-xs text-neutral-900">
                  <span className="font-bold uppercase tracking-wide text-[10px] text-neutral-600 block mb-0.5">
                    Important Instruction
                  </span>
                  <span className="font-semibold">{MANDATORY_EARLY_ARRIVAL_NOTICE}</span>
                </div>

                {bookingError && (
                  <div className="p-3 rounded-lg bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24] flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{bookingError}</span>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCurrentStep(4)}
                    icon={<ArrowLeft className="h-4 w-4" />}
                  >
                    Back: Review Details
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    loading={bookingSubmitting}
                    disabled={!canConfirmBooking || bookingSubmitting}
                    icon={<CheckCircle2 className="h-4 w-4" />}
                  >
                    Confirm Appointment
                  </Button>
                </div>
              </section>
            )}
          </form>
        )}
      </main>
    </div>
  );
};
