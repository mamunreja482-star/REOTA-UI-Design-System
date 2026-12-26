import { deriveCustomerReferenceNo } from '../../../shared/referenceRegistry';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  History,
  Lock,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  AdminAppointmentsListResponse,
  appointmentApi,
  AppointmentAuditLogEntry,
  AppointmentConfirmationSlip,
  AppointmentRecord,
  AppointmentSecurityFlag,
  AppointmentServiceItem,
  AppointmentSettings,
  AppointmentSlotsResponse,
} from '../../services/appointmentApi';
import { triggerIsolatedA4Print } from '../../services/printAcknowledgement';
import {
  buildThermalAppointmentReceiptProps,
} from '../../components/print/ThermalReceipt58';
import { useThermalPrint } from '../../hooks/useThermalPrint';
import { erpApi } from '../../services/erpApi';
import { SecurityApiError } from '../../services/securityApi';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { AnnapurnaBookingBundleCard } from '../../components/annapurna/AnnapurnaBookingBundleCard';
import { subscribeAnnapurnaServiceConfig } from '../../services/annapurnaFirestore';
import {
  AnnapurnaServiceConfigDoc,
  computeAnnapurnaBundleTotals,
  createDefaultAnnapurnaServiceConfig,
  isAnnapurnaServiceCandidate,
} from '../../../shared/annapurnaTypes';
import {
  FamilyBookingMode,
  FamilyMemberInput,
  UniversalServiceConfigDoc,
  computeFamilyBookingPlan,
} from '../../../shared/slotBookingEngine';
import { FamilyMemberSlotPanel } from '../../components/booking/FamilyMemberSlotPanel';
import { BulkRescheduleModal } from '../../components/booking/BulkRescheduleModal';
import { ServiceDurationConfigPanel } from '../../components/booking/ServiceDurationConfigPanel';
import {
  submitAdminFamilyBooking,
  subscribeAllServiceConfigs,
} from '../../services/serviceConfigLive';
import {
  saveAppointmentToFirestore,
  subscribeAppointmentsFromFirestore,
} from '../../services/appointmentFirestore';
import { useCloudSync } from '../../services/cloudSync';
import {
  fetchCustomersFromFirestore,
  subscribeCustomersFromFirestore,
} from '../../services/customerFirestore';
import {
  loadCachedCustomers,
  upsertCachedCustomers,
} from '../../services/customerLocalCache';
import { mergeCustomerLists } from '../../services/customerCrmHelpers';
import {
  AppointmentStatus,
  CompanyProfileSettings,
  ErpCustomerItem,
  ErpServiceItem,
  ToastMessage,
  UserProfile,
} from '../../modules/types';
import {
  buildContiguousSlotAllocations,
  calculateCapacityUnits,
  deriveReservedSlots,
  formatDateTime12hIST,
  formatSlotRange12h,
  formatTime12h,
  MANDATORY_EARLY_ARRIVAL_NOTICE,
  MAX_CUSTOMERS_PER_SLOT,
  resolveBaseSlotMinutes,
  resolveDailyCapSlotPlan,
  resolveMaxServicesPerAppointment,
  resolveServiceDurationMinutes,
  SlotCapMode,
  synthesizeAppointmentServiceItems,
  validateAppointmentSlotSelection,
} from '../../../shared/appointmentHelpers';
import { isRevisionConflictError } from '../../utils/revisionConflict';
import { clearFormDraft, loadFormDraft, saveFormDraft } from '../../utils/formDraftStorage';
import { Button } from '../../components/Button';
import { Modal } from '../../components/Modal';
import { AppointmentConfirmationSlipCard } from '../../components/AppointmentConfirmationSlipCard';
import { AppointmentSlipViewer } from '../../components/AppointmentSlipViewer';
import { RequiredDocumentsNotice } from '../../components/RequiredDocumentsNotice';
import {
  buildAppointmentSummaryMessage,
  collectRequiredDocumentsSnapshot,
  normalizeRequiredDocuments,
  resolveAppointmentRequiredDocuments,
} from '../../../shared/requiredDocuments';
import { AmPmTimePicker } from '../../components/annapurna/AmPmTimePicker';
import {
  formatAppointmentDateDDMMYYYY,
  formatDateTimeIST,
  formatINR,
  formatTimeIST,
  getTodayIsoIST,
} from '../../services/formatters';
import { useServicesStore } from '../../services/servicesStore';
import { API_SYNC_TOPICS, emitApiSyncTopic } from '../../services/realtimeApiSync';

function resolveCustomerMobile10(c: ErpCustomerItem): string {
  return String(c.mobile || c.phone || c.whatsapp || '')
    .replace(/\D/g, '')
    .slice(-10);
}

function resolveCustomerRefNo(c: ErpCustomerItem): string {
  return (
    deriveCustomerReferenceNo(c.customerId, c.referenceNo)
  );
}

function resolveCustomerFatherOrHusband(c: ErpCustomerItem): string {
  return String(
    c.fatherOrHusbandName || (c as unknown as { careOf?: string }).careOf || ''
  ).trim();
}

interface CustomerNameAutocompleteProps {
  value: string;
  linkedCustomerId?: string;
  customers: ErpCustomerItem[];
  loadingCustomers?: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
  onSelectCustomer: (customer: ErpCustomerItem) => void;
  onClearLink?: () => void;
}

const CustomerNameAutocomplete: React.FC<CustomerNameAutocompleteProps> = ({
  value,
  linkedCustomerId,
  customers,
  loadingCustomers = false,
  placeholder = 'Type name, mobile, MCC ID or MCR ref...',
  onChange,
  onSelectCustomer,
  onClearLink,
}) => {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const matches = useMemo(() => {
    const active = customers.filter((c) => !c.deletedAt && !c.isArchived);
    const rawQuery = value.trim();
    if (!rawQuery) {
      return active.slice(0, 12);
    }

    const q = rawQuery.toLowerCase();
    const qDigits = rawQuery.replace(/\D/g, '');
    const scored: Array<{ customer: ErpCustomerItem; score: number }> = [];

    for (const c of active) {
      const fullName = String(c.fullName || c.name || '').trim();
      const nameLower = fullName.toLowerCase();
      const cidLower = String(c.customerId || '').trim().toLowerCase();
      const refLower = resolveCustomerRefNo(c).toLowerCase();
      const mob10 = resolveCustomerMobile10(c);
      const careOfLower = resolveCustomerFatherOrHusband(c).toLowerCase();

      let score = 0;
      if (
        nameLower === q ||
        cidLower === q ||
        refLower === q ||
        (qDigits.length === 10 && mob10 === qDigits)
      ) {
        score = 100;
      } else if (
        nameLower.startsWith(q) ||
        cidLower.startsWith(q) ||
        refLower.startsWith(q) ||
        (qDigits.length >= 3 && mob10.startsWith(qDigits))
      ) {
        score = 80;
      } else if (nameLower.split(/\s+/).some((part) => part.startsWith(q))) {
        score = 60;
      } else if (
        nameLower.includes(q) ||
        cidLower.includes(q) ||
        refLower.includes(q) ||
        (qDigits.length >= 3 && mob10.includes(qDigits)) ||
        careOfLower.includes(q)
      ) {
        score = 40;
      }

      if (score > 0) {
        scored.push({ customer: c, score });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aTime = Date.parse(a.customer.createdAt || '') || 0;
      const bTime = Date.parse(b.customer.createdAt || '') || 0;
      return bTime - aTime;
    });

    return scored.slice(0, 15).map((item) => item.customer);
  }, [customers, value]);

  useEffect(() => {
    setHighlightedIndex((prev) =>
      matches.length === 0 ? -1 : Math.min(prev, matches.length - 1)
    );
  }, [matches.length]);

  const handleSelect = (customer: ErpCustomerItem) => {
    onSelectCustomer(customer);
    setOpen(false);
    setHighlightedIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setHighlightedIndex(matches.length > 0 ? 0 : -1);
      } else if (matches.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % matches.length);
      }
    } else if (e.key === 'ArrowUp') {
      if (open && matches.length > 0) {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev <= 0 ? matches.length - 1 : prev - 1));
      }
    } else if (e.key === 'Enter' && open && highlightedIndex >= 0 && matches[highlightedIndex]) {
      e.preventDefault();
      handleSelect(matches[highlightedIndex]);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.nativeEvent.stopImmediatePropagation();
      setOpen(false);
      setHighlightedIndex(-1);
    }
  };

  const trimmedLinked = String(linkedCustomerId || '').trim();

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          required
          autoComplete="off"
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setHighlightedIndex(-1);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-autocomplete="list"
          aria-expanded={open}
          className="w-full h-9 pl-8 pr-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md focus:outline-none focus:border-[#0D2A6C]"
        />
      </div>

      {trimmedLinked && (
        <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-emerald-700 dark:text-emerald-400 font-mono">
          <span className="truncate">Linked customer profile: {trimmedLinked}</span>
          {onClearLink && (
            <button
              type="button"
              onClick={onClearLink}
              className="inline-flex items-center gap-0.5 text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 underline shrink-0"
            >
              <X className="h-2.5 w-2.5" />
              Unlink
            </button>
          )}
        </div>
      )}

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-9 mt-1 z-30 bg-white dark:bg-[#0B132B]/90 border border-slate-300 dark:border-neutral-700 rounded-md shadow-lg max-h-56 overflow-y-auto divide-y divide-neutral-100 dark:divide-neutral-800"
        >
          <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-neutral-500 bg-[#F4F6FA] dark:bg-[#070D1F] flex items-center justify-between">
            <span>
              {value.trim()
                ? `${matches.length} matching customer${matches.length === 1 ? '' : 's'}`
                : 'Recent Customers (select to auto-fill)'}
            </span>
            {loadingCustomers && <span className="font-normal">Syncing...</span>}
          </div>

          {matches.length === 0 ? (
            <div className="px-3 py-2.5 text-[11px] text-neutral-500">
              No existing profile matched — continue typing to book manually as a new walk-in customer.
            </div>
          ) : (
            matches.map((c, idx) => {
              const name = String(c.fullName || c.name || '').trim();
              const mob = resolveCustomerMobile10(c);
              const refNo = resolveCustomerRefNo(c);
              const careOf = resolveCustomerFatherOrHusband(c);
              const isHighlighted = idx === highlightedIndex;
              return (
                <button
                  key={c.customerId || `${name}-${mob}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isHighlighted}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(c);
                  }}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  className={`w-full text-left px-3 py-2 transition-colors ${
                    isHighlighted
                      ? 'bg-[#0D2A6C]/5 dark:bg-blue-950/60'
                      : 'hover:bg-[#F4F6FA] dark:hover:bg-neutral-800/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0B132B] dark:text-white truncate">
                      {name}
                    </span>
                    <span className="font-mono text-[10px] font-semibold text-[#0D2A6C] dark:text-blue-300 shrink-0">
                      {c.customerId}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-neutral-600 dark:text-neutral-400 font-mono">
                    <span>{mob || 'No mobile'}</span>
                    {refNo && <span>· {refNo}</span>}
                    {careOf && <span className="font-sans">· C/O {careOf}</span>}
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

interface AppointmentsWorkspacePageProps {
  currentUser: UserProfile;
  services?: ErpServiceItem[];
  customers?: ErpCustomerItem[];
  companyProfile?: CompanyProfileSettings;
  initialTab?: 'calendar' | 'queue' | 'register';
  initialTabSeq?: number;
  onTabChange?: (tab: 'calendar' | 'queue' | 'register') => void;
  onShowToast: (type: ToastMessage['type'], title: string, description?: string) => void;
}

const STATUS_BADGE_MAP: Record<AppointmentStatus, string> = {
  Confirmed: 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-700',
  'Checked In': 'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-700',
  Waiting: 'bg-yellow-50 text-yellow-800 border-yellow-300 dark:bg-yellow-950/40 dark:text-yellow-300 dark:border-yellow-700',
  Serving: 'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-950/40 dark:text-blue-200 dark:border-blue-700',
  'In Progress': 'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-950/40 dark:text-blue-200 dark:border-blue-700',
  Completed: 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-700',
  Cancelled: 'bg-[#E61C24]/5 text-[#E61C24] border-[#E61C24]/25 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800',
  'No Show': 'bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800',
  Rescheduled: 'bg-purple-50 text-purple-800 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800',
};

const formatStatusBadgeLabel = (status: AppointmentStatus): string =>
  status === 'Completed' ? 'Completed ✓' : status;

const matchesGroupedStatusFilter = (status: AppointmentStatus, filter: string): boolean => {
  if (!filter || filter === 'ALL') return true;
  if (filter === 'PENDING') {
    return status === 'Confirmed' || status === 'Waiting' || status === 'Checked In';
  }
  if (filter === 'IN_PROGRESS') {
    return status === 'In Progress' || status === 'Serving';
  }
  if (filter === 'COMPLETED') {
    return status === 'Completed';
  }
  return status === filter;
};

const isCompletableStatus = (status: AppointmentStatus): boolean =>
  status !== 'Completed' && status !== 'Cancelled' && status !== 'No Show';

const toIstIsoDateFromTimestamp = (iso?: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
};

const SOURCE_BADGE_MAP: Record<string, string> = {
  'Public Online Booking': 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800',
  'Admin Created Booking': 'bg-neutral-100 text-neutral-800 border-slate-300 dark:bg-neutral-800 dark:text-neutral-200 dark:border-neutral-700',
};

interface MultiServiceSelectorProps {
  selectedServiceIds: string[];
  onChange: (nextIds: string[]) => void;
  services: ErpServiceItem[];
  settings?: AppointmentSettings | null;
  slotsData?: AppointmentSlotsResponse | null;
  resolvePrice: (service: ErpServiceItem) => number;
}

const MultiServiceSelector: React.FC<MultiServiceSelectorProps> = ({
  selectedServiceIds,
  onChange,
  services,
  settings,
  slotsData,
  resolvePrice,
}) => {
  const [query, setQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const maxServices = resolveMaxServicesPerAppointment(settings);
  const baseSlotMinutes = resolveBaseSlotMinutes(settings);

  const selectedServices = useMemo(() => {
    const map = new Map(services.map((s) => [s.serviceId, s]));
    return selectedServiceIds
      .map((id) => map.get(id))
      .filter((s): s is ErpServiceItem => Boolean(s));
  }, [services, selectedServiceIds]);

  const filteredServices = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? services.filter((s) => {
          const hay = `${s.name} ${s.serviceCode} ${s.categoryName || ''}`.toLowerCase();
          return hay.includes(q);
        })
      : services;
    return list.slice(0, 40);
  }, [services, query]);

  const totals = useMemo(() => {
    let totalFee = 0;
    let totalDurationMinutes = 0;
    let totalCapacityUnits = 0;
    for (const s of selectedServices) {
      const fee = resolvePrice(s);
      const dur = resolveServiceDurationMinutes(s.serviceId, settings);
      const units = calculateCapacityUnits(dur, baseSlotMinutes);
      totalFee += fee;
      totalDurationMinutes += dur;
      totalCapacityUnits += units;
    }
    return {
      count: selectedServices.length,
      totalFee,
      totalDurationMinutes,
      totalCapacityUnits,
    };
  }, [selectedServices, settings, baseSlotMinutes, resolvePrice]);

  const atLimit = selectedServiceIds.length >= maxServices;
  const remainingCap = slotsData?.remainingCapacity;
  const dailyCap = slotsData?.dailyCapacity;
  const capExceeded =
    typeof remainingCap === 'number' && totals.totalCapacityUnits > remainingCap;

  const handleAddService = (serviceId: string) => {
    if (selectedServiceIds.includes(serviceId)) return;
    if (selectedServiceIds.length >= maxServices) return;
    onChange([...selectedServiceIds, serviceId]);
    setQuery('');
  };

  const handleRemoveService = (serviceId: string) => {
    onChange(selectedServiceIds.filter((id) => id !== serviceId));
  };

  return (
    <div ref={containerRef} className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="font-semibold">
          Services *{' '}
          <span className="font-mono font-normal text-[11px] text-[#0D2A6C] dark:text-blue-300">
            ({selectedServiceIds.length} of {maxServices} services)
          </span>
        </label>
        {typeof remainingCap === 'number' && typeof dailyCap === 'number' && (
          <span
            className={`font-mono text-[11px] font-semibold ${
              capExceeded
                ? 'text-[#E61C24] dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            Remaining Capacity: {remainingCap}/{dailyCap} units
          </span>
        )}
      </div>

      <div className="relative">
        <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onFocus={() => setDropdownOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setDropdownOpen(true);
          }}
          placeholder={
            atLimit
              ? `Maximum ${maxServices} services selected (remove one to change)`
              : 'Search service by name or code to add...'
          }
          className="w-full h-9 pl-8 pr-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md text-xs focus:outline-none focus:border-[#0D2A6C]"
        />

        {dropdownOpen && (
          <div className="absolute left-0 right-0 top-9 mt-1 z-30 bg-white dark:bg-[#0B132B]/90 border border-slate-300 dark:border-neutral-700 rounded-md shadow-lg max-h-52 overflow-y-auto divide-y divide-neutral-100 dark:divide-neutral-800">
            {filteredServices.length === 0 ? (
              <div className="px-3 py-2 text-[11px] text-neutral-500">
                No matching active services found.
              </div>
            ) : (
              filteredServices.map((s) => {
                const alreadySelected = selectedServiceIds.includes(s.serviceId);
                const fee = resolvePrice(s);
                const dur = resolveServiceDurationMinutes(s.serviceId, settings);
                const units = calculateCapacityUnits(dur, baseSlotMinutes);
                const disabled = alreadySelected || atLimit;
                return (
                  <button
                    key={s.serviceId}
                    type="button"
                    disabled={disabled}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      if (!disabled) {
                        handleAddService(s.serviceId);
                      }
                    }}
                    className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors ${
                      alreadySelected
                        ? 'bg-emerald-50/70 dark:bg-emerald-950/30 text-neutral-500 cursor-default'
                        : atLimit
                          ? 'opacity-50 cursor-not-allowed'
                          : 'hover:bg-[#0D2A6C]/5 dark:hover:bg-blue-950/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#0B132B] dark:text-white truncate">
                        {s.name}{' '}
                        <span className="font-mono text-[10px] text-neutral-500">
                          ({s.serviceCode})
                        </span>
                      </div>
                      <div className="text-[10px] text-neutral-500 font-mono">
                        {s.categoryName} · {dur} min ({units} unit{units === 1 ? '' : 's'})
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono">
                      <div className="font-bold text-[#0B132B] dark:text-white tabular-nums">
                        {formatINR(fee)}
                      </div>
                      <div className="text-[10px] text-[#0D2A6C] dark:text-blue-300">
                        {alreadySelected ? 'Selected' : atLimit ? 'Limit Reached' : '+ Add'}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {selectedServices.length === 0 ? (
        <div className="px-3 py-2 rounded border border-dashed border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/20 text-[11px] text-amber-900 dark:text-amber-300">
          Select at least 1 service from the search box above.
        </div>
      ) : (
        <div className="space-y-1.5">
          {selectedServices.map((s, idx) => {
            const fee = resolvePrice(s);
            const dur = resolveServiceDurationMinutes(s.serviceId, settings);
            const units = calculateCapacityUnits(dur, baseSlotMinutes);
            return (
              <div
                key={s.serviceId}
                className="px-2.5 py-2 rounded bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px]"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-[#0B132B] dark:text-white truncate">
                    {idx + 1}. {s.name}{' '}
                    <span className="font-mono text-[10px] text-neutral-500">
                      ({s.serviceCode})
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-neutral-500">
                    {s.categoryName} · {dur} min · {units} unit{units === 1 ? '' : 's'}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono font-bold text-[#0B132B] dark:text-white tabular-nums">
                    {formatINR(fee)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRemoveService(s.serviceId)}
                    title={`Remove ${s.name}`}
                    className="p-1 rounded text-neutral-500 hover:text-[#E61C24] hover:bg-[#E61C24]/5 dark:hover:bg-red-950/40"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}

          <div className="px-3 py-2 rounded bg-[#0D2A6C]/70 dark:bg-blue-950/30 border border-[#0D2A6C]/25 dark:border-[#0D2A6C] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <span className="font-semibold text-blue-950 dark:text-blue-200">
              Totals: {totals.count} service{totals.count === 1 ? '' : 's'} ·{' '}
              {totals.totalDurationMinutes} min · {totals.totalCapacityUnits} unit
              {totals.totalCapacityUnits === 1 ? '' : 's'}
            </span>
            <span className="font-bold text-blue-950 dark:text-white tabular-nums">
              Total Fee: {formatINR(totals.totalFee)}
            </span>
          </div>
        </div>
      )}

      {selectedServices.length > 0 && (
        <RequiredDocumentsNotice
          compact
          documents={collectRequiredDocumentsSnapshot({
            serviceRefs: selectedServices.map((s) => ({
              serviceId: s.serviceId,
              serviceCode: s.serviceCode,
              name: s.name,
              requiredDocuments: s.requiredDocuments,
            })),
            servicesCatalog: services,
          })}
        />
      )}
    </div>
  );
};

export const AppointmentsWorkspacePage: React.FC<AppointmentsWorkspacePageProps> = ({
  currentUser,
  services: servicesProp,
  customers: customersProp,
  companyProfile,
  initialTab,
  initialTabSeq = 0,
  onTabChange: _onTabChange,
  onShowToast,
}) => {
  const cloudSync = useCloudSync();
  const {
    services: unifiedServices,
    getServiceById: getUnifiedServiceById,
    refreshServices: refreshUnifiedServices,
  } = useServicesStore();
  const isAdmin = currentUser.role === 'ADMIN';
  const canInternalOverride = ['ADMIN', 'MANAGER', 'STAFF'].includes(currentUser.role);
  const settingsPerms = currentUser.permissions?.settings;
  const canCapacityOverride =
    isAdmin || (Array.isArray(settingsPerms) && settingsPerms.includes('EDIT'));
  const apptPerms = currentUser.permissions?.appointments;
  const canAdd = isAdmin || (Array.isArray(apptPerms) ? apptPerms.includes('ADD') : Boolean(apptPerms));
  const canEdit = isAdmin || (Array.isArray(apptPerms) ? apptPerms.includes('EDIT') : Boolean(apptPerms));

  const getCustRefNo = useCallback((c: ErpCustomerItem): string => {
    return resolveCustomerRefNo(c);
  }, []);

  const [loadedServices, setLoadedServices] = useState<ErpServiceItem[]>(servicesProp ?? []);
  const [fsCustomers, setFsCustomers] = useState<ErpCustomerItem[]>([]);
  const [apiCustomers, setApiCustomers] = useState<ErpCustomerItem[]>([]);
  const [cachedCustomers, setCachedCustomers] = useState<ErpCustomerItem[]>(() =>
    currentUser.role === 'CUSTOMER' ? [] : loadCachedCustomers()
  );
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const services = servicesProp && servicesProp.length > 0 ? servicesProp : loadedServices;
  const customers = useMemo(() => {
    const merged = mergeCustomerLists({
      firestoreCustomers: fsCustomers,
      apiCustomers: customersProp && customersProp.length > 0 ? customersProp : apiCustomers,
      cachedCustomers,
    });
    return merged.filter((c) => !c.deletedAt && !c.isArchived);
  }, [fsCustomers, apiCustomers, cachedCustomers, customersProp]);
  const [activeTab, setActiveTab] = useState<'calendar' | 'queue' | 'register'>(
    initialTab ?? 'calendar'
  );
  useEffect(() => {
    if (initialTab && ['calendar', 'queue', 'register'].includes(initialTab)) {
      setActiveTab(initialTab);
    }
  }, [initialTab, initialTabSeq]);

  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayIsoIST());
  const [bulkRescheduleOpen, setBulkRescheduleOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [listData, setListData] = useState<AdminAppointmentsListResponse | null>(null);
  const [fsAppointments, setFsAppointments] = useState<AppointmentRecord[]>([]);
  const [slotsData, setSlotsData] = useState<AppointmentSlotsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [completingIds, setCompletingIds] = useState<Record<string, boolean>>({});

  // Admin New Booking Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createSlotsData, setCreateSlotsData] = useState<AppointmentSlotsResponse | null>(null);
  const [createForm, setCreateForm] = useState({
    serviceIds: [] as string[],
    customerName: '',
    fatherOrHusbandName: '',
    mobile: '',
    existingCustomerId: '',
    referenceNumber: '',
    remarks: '',
    appointmentDate: getTodayIsoIST(),
    slotStartTime: '',
    assignedStaffId: '',
    assignedCounterCode: '',
    capacityOverride: false,
    pastSlotOverride: false,
    overrideReason: '',
  });
  const [createSlotFilter, setCreateSlotFilter] = useState<'ALL' | 'Morning' | 'Afternoon' | 'Evening'>('ALL');
  const [creating, setCreating] = useState(false);
  const createAptIdemRef = useRef<{ signature: string; key: string } | null>(null);
  const [liveServiceConfigs, setLiveServiceConfigs] = useState<
    Record<string, UniversalServiceConfigDoc>
  >({});
  const [createFamilyMode, setCreateFamilyMode] = useState<FamilyBookingMode>('SELF_ONLY');
  const [createFamilyMembersList, setCreateFamilyMembersList] = useState<FamilyMemberInput[]>([
    { memberIndex: 1, name: '', relation: 'Self', mobile: '' },
  ]);

  useEffect(() => {
    return subscribeAllServiceConfigs((configs) => {
      setLiveServiceConfigs(configs);
    });
  }, []);

  // Edit Appointment Modal
  const [editTarget, setEditTarget] = useState<AppointmentRecord | null>(null);
  const [editSlotsData, setEditSlotsData] = useState<AppointmentSlotsResponse | null>(null);
  const [editForm, setEditForm] = useState({
    serviceIds: [] as string[],
    customerName: '',
    fatherOrHusbandName: '',
    mobile: '',
    existingCustomerId: '',
    referenceNumber: '',
    remarks: '',
    appointmentDate: getTodayIsoIST(),
    slotStartTime: '',
    assignedStaffId: '',
    assignedCounterCode: '',
    reason: '',
    capacityOverride: false,
    pastSlotOverride: false,
    overrideReason: '',
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const [annapurnaBundleConfig, setAnnapurnaBundleConfig] = useState<AnnapurnaServiceConfigDoc>(
    () => createDefaultAnnapurnaServiceConfig()
  );
  const [createFamilyMembers, setCreateFamilyMembers] = useState(1);
  const [createOptionalKeys, setCreateOptionalKeys] = useState<string[]>([]);
  const [editFamilyMembers, setEditFamilyMembers] = useState(1);
  const [editOptionalKeys, setEditOptionalKeys] = useState<string[]>([]);
  const annapurnaOptInitRef = useRef(false);

  useEffect(() => {
    const unsub = subscribeAnnapurnaServiceConfig((liveCfg) => {
      setAnnapurnaBundleConfig(liveCfg);
      if (!annapurnaOptInitRef.current) {
        annapurnaOptInitRef.current = true;
        const defaults = liveCfg.bundledServices
          .filter((item) => item.active && !item.locked)
          .map((item) => item.key);
        setCreateOptionalKeys(defaults);
        setEditOptionalKeys(defaults);
      }
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (editTarget) {
      setEditFamilyMembers(Math.max(1, Number(editTarget.familyMemberCount || 1)));
      if (Array.isArray(editTarget.appliedServices) && editTarget.appliedServices.length > 0) {
        setEditOptionalKeys(
          editTarget.appliedServices.filter((s) => !s.locked).map((s) => s.key)
        );
      }
    }
  }, [editTarget]);

  // Inline Slot & Cap Settings Modal (Admin only)
  const [slotSettingsOpen, setSlotSettingsOpen] = useState(false);
  const [savingSlotSettings, setSavingSlotSettings] = useState(false);
  const [slotSettingsDraft, setSlotSettingsDraft] = useState<{
    dailyCapacity: number;
    maxCustomersPerSlot: number;
    slotCapMode: SlotCapMode;
    endTime: string;
  }>({
    dailyCapacity: 30,
    maxCustomersPerSlot: 1,
    slotCapMode: 'FIXED_HOURS',
    endTime: '16:00',
  });

  // Share Public Booking Link & WhatsApp QR Poster Modal
  const [shareOpen, setShareOpen] = useState(false);
  const [publicQrUrl, setPublicQrUrl] = useState('');

  // Reschedule Modal
  const [rescheduleTarget, setRescheduleTarget] = useState<AppointmentRecord | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleSlots, setRescheduleSlots] = useState<AppointmentSlotsResponse | null>(null);
  const [rescheduleSlot, setRescheduleSlot] = useState('');
  const [rescheduleReason, setRescheduleReason] = useState('');
  const [rescheduleOverride, setRescheduleOverride] = useState(false);
  const [reschedulePastOverride, setReschedulePastOverride] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);

  // Assign Staff / Counter Modal
  const [assignTarget, setAssignTarget] = useState<AppointmentRecord | null>(null);
  const [assignStaffId, setAssignStaffId] = useState('');
  const [assignCounterCode, setAssignCounterCode] = useState('');
  const [assignNotes, setAssignNotes] = useState('');
  const [assigning, setAssigning] = useState(false);

  // Cancel Modal
  const [cancelTarget, setCancelTarget] = useState<AppointmentRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // Slip Preview / Audit Modal
  const [inspectTarget, setInspectTarget] = useState<AppointmentRecord | null>(null);
  const [inspectAuditLogs, setInspectAuditLogs] = useState<AppointmentAuditLogEntry[]>([]);
  const [inspectAuditLoading, setInspectAuditLoading] = useState(false);
  const { printThermalReceipt } = useThermalPrint();

  // Admin / Manager Security Flags Modal
  const isAdminOrManager = currentUser.role === 'ADMIN' || currentUser.role === 'MANAGER';
  const [flagsOpen, setFlagsOpen] = useState(false);
  const [slipLookupOpen, setSlipLookupOpen] = useState(false);
  const [securityFlags, setSecurityFlags] = useState<AppointmentSecurityFlag[]>([]);
  const [flagsLoading, setFlagsLoading] = useState(false);
  const [resolvingFlagId, setResolvingFlagId] = useState<string | null>(null);

  // Customer Appointment History Modal
  const [historyModal, setHistoryModal] = useState<{
    mobile: string;
    customerName: string;
    appointments: AppointmentRecord[];
    matchedCustomerId?: string;
    matchedReferenceNo?: string;
  } | null>(null);

  const publicBookingUrl = useMemo(() => {
    if (typeof window === 'undefined') return '?bookAppointment=1';
    return `${window.location.origin}/?bookAppointment=1`;
  }, []);

  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;
  const hasLoadedWorkspaceRef = useRef(false);
  const createDraftKey = `appointments_create_${currentUser.userId || 'anon'}`;

  const loadWorkspace = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent ?? hasLoadedWorkspaceRef.current;
    if (!silent) {
      setLoading(true);
    }
    try {
      const dateParam = activeTab === 'register' ? 'ALL' : selectedDate;
      const [listRes, slotRes] = await Promise.all([
        appointmentApi.listAppointments({
          date: dateParam,
          status: statusFilter,
          bookingSource: sourceFilter,
          q: searchQuery.trim() || undefined,
        }),
        appointmentApi.getAdminSlots(selectedDate),
      ]);
      setListData(listRes.data);
      setSlotsData(slotRes.data);
      hasLoadedWorkspaceRef.current = true;
    } catch (err) {
      onShowToastRef.current(
        'error',
        'Failed to Load Appointments',
        err instanceof Error ? err.message : undefined
      );
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [activeTab, selectedDate, statusFilter, sourceFilter, searchQuery]);

  useEffect(() => {
    void loadWorkspace({ silent: hasLoadedWorkspaceRef.current });
  }, [loadWorkspace]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const topics = [
      API_SYNC_TOPICS.services,
      API_SYNC_TOPICS.csc,
      API_SYNC_TOPICS.serviceRates,
      API_SYNC_TOPICS.appointments,
    ];
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const handleSync = () => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        void refreshUnifiedServices();
        void loadWorkspace({ silent: true });
      }, 80);
    };
    for (const evt of topics) window.addEventListener(evt, handleSync);
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      for (const evt of topics) window.removeEventListener(evt, handleSync);
    };
  }, [loadWorkspace, refreshUnifiedServices]);

  useEffect(() => {
    if (servicesProp && servicesProp.length > 0 && customersProp && customersProp.length > 0) return;
    let active = true;
    setLoadingCustomers(true);
    void Promise.allSettled([
      servicesProp && servicesProp.length > 0 ? Promise.resolve(null) : erpApi.listServices(),
      customersProp && customersProp.length > 0 ? Promise.resolve(null) : erpApi.listCustomers({ compact: true, includeDeleted: false }),
    ])
      .then(([srvRes, custRes]) => {
        if (!active) return;
        if (srvRes.status === 'fulfilled' && srvRes.value) {
          setLoadedServices(srvRes.value.data);
        }
        if (custRes.status === 'fulfilled' && custRes.value) {
          const activeList = custRes.value.data.filter((c) => !c.deletedAt && !c.isArchived);
          setApiCustomers(activeList);
          upsertCachedCustomers(activeList);
        }
        const lookupFailures: string[] = [];
        const failedPairs: Array<[string, PromiseSettledResult<unknown>]> = [
          ['Services', srvRes],
          ['Customers', custRes],
        ];
        for (const [label, res] of failedPairs) {
          if (res.status === 'rejected') {
            if (res.reason instanceof SecurityApiError && res.reason.status === 401) {
              continue;
            }
            lookupFailures.push(`${label}: ${extractFriendlyErrorMessage(res.reason)}`);
          }
        }
        if (lookupFailures.length > 0) {
          onShowToastRef.current(
            'error',
            'Appointments Lookup Load Issue',
            lookupFailures.join('; ')
          );
        }
      })
      .finally(() => {
        if (active) setLoadingCustomers(false);
      });
    return () => {
      active = false;
    };
  }, [servicesProp, customersProp]);

  const activeSessionUid =
    cloudSync.sessionUserId ||
    currentUser.firebaseUid ||
    currentUser.userId ||
    null;

  // Real-time Firestore customers subscription for operator autocomplete & lookup
  useEffect(() => {
    if (!activeSessionUid || cloudSync.isAnonymous || currentUser.role === 'CUSTOMER') {
      return;
    }
    const unsub = subscribeCustomersFromFirestore(
      (list) => {
        const activeList = list.filter((c) => !c.deletedAt && !c.isArchived);
        setFsCustomers(activeList);
        if (activeList.length > 0) {
          upsertCachedCustomers(activeList);
        }
      },
      () => {
        // Non-blocking: cached & API customers remain available
      },
      {
        role: currentUser.role,
        status: currentUser.status,
        uid: activeSessionUid,
      }
    );
    return () => unsub();
  }, [activeSessionUid, cloudSync.isAnonymous, currentUser.role, currentUser.status]);

  // Real-time Firestore appointments subscription so cold starts or server restarts never lose appointments
  useEffect(() => {
    if (
      !activeSessionUid ||
      cloudSync.isAnonymous ||
      currentUser.role === 'CUSTOMER'
    ) {
      return;
    }
    const unsub = subscribeAppointmentsFromFirestore(
      (list) => {
        setFsAppointments(list);
      },
      () => {
        // Non-blocking: Express API list remains primary
      },
      {
        role: currentUser.role,
        status: currentUser.status,
        uid: activeSessionUid,
      }
    );
    return () => unsub();
  }, [activeSessionUid, cloudSync.isAnonymous, currentUser.role, currentUser.status]);

  // Keep customer lookup list fresh when CRM dispatches updates or modals open
  useEffect(() => {
    const refreshFromCacheAndApi = () => {
      if (currentUser.role !== 'CUSTOMER') {
        setCachedCustomers(loadCachedCustomers());
      }
      void erpApi
        .listCustomers({ compact: true, includeDeleted: false })
        .then((res) => {
          const activeList = res.data.filter((c) => !c.deletedAt && !c.isArchived);
          setApiCustomers(activeList);
        })
        .catch(() => {});
    };

    window.addEventListener('mun:customers-changed', refreshFromCacheAndApi);
    return () => window.removeEventListener('mun:customers-changed', refreshFromCacheAndApi);
  }, [currentUser.role]);

  useEffect(() => {
    if (!createOpen && !editTarget) return;
    if (currentUser.role !== 'CUSTOMER') {
      setCachedCustomers(loadCachedCustomers());
    }
    if (activeSessionUid && !cloudSync.isAnonymous && fsCustomers.length === 0) {
      setLoadingCustomers(true);
      void fetchCustomersFromFirestore({ compact: true, includeDeleted: false })
        .then((list) => {
          const activeList = list.filter((c) => !c.deletedAt && !c.isArchived);
          setFsCustomers(activeList);
          if (activeList.length > 0) upsertCachedCustomers(activeList);
        })
        .catch(() => {})
        .finally(() => setLoadingCustomers(false));
    }
  }, [createOpen, editTarget, activeSessionUid, cloudSync.isAnonymous, currentUser.role, fsCustomers.length]);

  useEffect(() => {
    if (!shareOpen) return;
    void QRCode.toDataURL(publicBookingUrl, { width: 260, margin: 2 })
      .then((url) => setPublicQrUrl(url))
      .catch(() => setPublicQrUrl(''));
  }, [shareOpen, publicBookingUrl]);

  const createHasAnnapurna = useMemo(
    () =>
      createForm.serviceIds.some((id) => {
        const svc = services.find((s) => s.serviceId === id) || getUnifiedServiceById(id);
        return isAnnapurnaServiceCandidate(svc || { serviceId: id });
      }),
    [createForm.serviceIds, services, getUnifiedServiceById]
  );

  const editHasAnnapurna = useMemo(
    () =>
      editForm.serviceIds.some((id) => {
        const svc = services.find((s) => s.serviceId === id) || getUnifiedServiceById(id);
        return isAnnapurnaServiceCandidate(svc || { serviceId: id });
      }),
    [editForm.serviceIds, services, getUnifiedServiceById]
  );

  const createAnnapurnaTotals = useMemo(
    () =>
      computeAnnapurnaBundleTotals({
        config: annapurnaBundleConfig,
        familyMemberCount: createFamilyMembers,
        selectedOptionalKeys: createOptionalKeys,
        baseSlotMinutes: Math.max(1, Number(listData?.settings?.slotDurationMinutes || 15)),
      }),
    [annapurnaBundleConfig, createFamilyMembers, createOptionalKeys, listData?.settings?.slotDurationMinutes]
  );

  const editAnnapurnaTotals = useMemo(
    () =>
      computeAnnapurnaBundleTotals({
        config: annapurnaBundleConfig,
        familyMemberCount: editFamilyMembers,
        selectedOptionalKeys: editOptionalKeys,
        baseSlotMinutes: Math.max(1, Number(listData?.settings?.slotDurationMinutes || 15)),
      }),
    [annapurnaBundleConfig, editFamilyMembers, editOptionalKeys, listData?.settings?.slotDurationMinutes]
  );

  const createServiceIdsKey = createForm.serviceIds.join(',');
  const createOptionalKeysSig = createOptionalKeys.join(',');
  useEffect(() => {
    if (!createOpen || !createForm.appointmentDate) return;
    let active = true;
    void appointmentApi
      .getAdminSlots(
        createForm.appointmentDate,
        createForm.serviceIds,
        undefined,
        createHasAnnapurna
          ? {
              familyMemberCount: createFamilyMembers,
              selectedOptionalBundleKeys: createOptionalKeys,
            }
          : undefined
      )
      .then((res) => {
        if (!active) return;
        setCreateSlotsData(res.data);
      })
      .catch(() => {
        if (active) setCreateSlotsData(null);
      });
    return () => {
      active = false;
    };
  }, [createOpen, createForm.appointmentDate, createServiceIdsKey, createHasAnnapurna, createFamilyMembers, createOptionalKeysSig]);

  const editServiceIdsKey = editForm.serviceIds.join(',');
  const editOptionalKeysSig = editOptionalKeys.join(',');
  useEffect(() => {
    if (!editTarget || !editForm.appointmentDate) return;
    let active = true;
    void appointmentApi
      .getAdminSlots(
        editForm.appointmentDate,
        editForm.serviceIds,
        editTarget.appointmentId,
        editHasAnnapurna
          ? {
              familyMemberCount: editFamilyMembers,
              selectedOptionalBundleKeys: editOptionalKeys,
            }
          : undefined
      )
      .then((res) => {
        if (!active) return;
        setEditSlotsData(res.data);
      })
      .catch(() => {
        if (active) setEditSlotsData(null);
      });
    return () => {
      active = false;
    };
  }, [editTarget, editForm.appointmentDate, editServiceIdsKey, editHasAnnapurna, editFamilyMembers, editOptionalKeysSig]);

  useEffect(() => {
    if (!rescheduleTarget || !rescheduleDate) return;
    const svcIds =
      rescheduleTarget.serviceItems && rescheduleTarget.serviceItems.length > 0
        ? rescheduleTarget.serviceItems.map((i) => i.serviceId)
        : [rescheduleTarget.serviceId];
    void appointmentApi
      .getAdminSlots(rescheduleDate, svcIds, rescheduleTarget.appointmentId)
      .then((res) => setRescheduleSlots(res.data))
      .catch(() => setRescheduleSlots(null));
  }, [rescheduleTarget, rescheduleDate]);

  useEffect(() => {
    if (!inspectTarget) {
      setInspectAuditLogs([]);
      setInspectAuditLoading(false);
      return;
    }

    let cancelled = false;
    setInspectAuditLoading(true);
    void appointmentApi
      .getAppointmentAuditLogs(inspectTarget.appointmentId)
      .then((res) => {
        if (!cancelled) setInspectAuditLogs(res.data?.auditLogs || []);
      })
      .catch(() => {
        if (!cancelled) setInspectAuditLogs([]);
      })
      .finally(() => {
        if (!cancelled) setInspectAuditLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [inspectTarget]);

  const loadSecurityFlags = useCallback(async () => {
    if (!isAdminOrManager) return;
    setFlagsLoading(true);
    try {
      const res = await appointmentApi.listSecurityFlags();
      setSecurityFlags(res.data?.flags || []);
    } catch (err) {
      onShowToastRef.current(
        'error',
        'Unable to load security flags',
        err instanceof Error ? err.message : undefined
      );
    } finally {
      setFlagsLoading(false);
    }
  }, [isAdminOrManager]);

  const handleResolveSecurityFlag = async (flagId: string) => {
    setResolvingFlagId(flagId);
    try {
      const res = await appointmentApi.resolveSecurityFlag(flagId);
      const updated = res.data?.flag;
      setSecurityFlags((prev) =>
        prev.map((f) => (f.flagId === flagId ? updated || { ...f, resolvedAt: new Date().toISOString() } : f))
      );
      onShowToastRef.current('success', 'Security flag resolved');
    } catch (err) {
      onShowToastRef.current(
        'error',
        'Failed to resolve security flag',
        err instanceof Error ? err.message : undefined
      );
    } finally {
      setResolvingFlagId(null);
    }
  };

  const activeServices = useMemo(() => {
    const baseList: ErpServiceItem[] =
      services.length > 0
        ? services.map((s) => {
            const live = getUnifiedServiceById(s.serviceId) ?? getUnifiedServiceById(s.serviceCode);
            if (!live) return s;
            const livePrice = Number(live.price ?? live.totalCustomerCharge ?? s.totalCustomerCharge ?? s.customerCharge ?? 0);
            return {
              ...s,
              name: live.name || s.name,
              categoryName: live.categoryName || s.categoryName,
              customerCharge: livePrice,
              totalCustomerCharge: livePrice,
              serviceCharge: live.serviceCharge ?? s.serviceCharge,
              govtFee: live.govtFee ?? s.govtFee,
              status: live.status,
              availability: live.availability,
            };
          })
        : unifiedServices.map((u) => ({
            id: Number(u.displayOrder ?? 0),
            serviceId: u.serviceId,
            serviceCode: u.serviceCode,
            serialNumber: u.serialNumber,
            name: u.name,
            categoryId: u.categoryId,
            categoryName: u.categoryName,
            subcategoryId: u.subcategoryId,
            subcategoryName: u.subcategoryName,
            description: u.description,
            displayOrder: u.displayOrder,
            serviceCharge: u.serviceCharge,
            serviceCost: 0,
            govtFee: u.govtFee,
            additionalCharges: u.additionalCharges,
            totalCustomerCharge: u.price,
            customerCharge: u.price,
            profitAmount: 0,
            termsAndConditions: 'Standard citizen service instructions apply.',
            status: u.status,
            availability: u.availability,
            sla: {
              processingMode: 'FIXED',
              expectedDays: u.slaDays,
              minDays: u.slaDays,
              maxDays: u.slaDays,
              dayType: 'CALENDAR',
              excludeHolidays: false,
              startEvent: 'ON_SUBMIT',
              pauseOnStatuses: [],
              warningThresholdPct: 80,
              breachThresholdHours: 24,
            },
            requiredDocuments: normalizeRequiredDocuments(
              (u as { requiredDocuments?: unknown }).requiredDocuments
            ),
            currentFormVersion: 1,
            formVersions: [],
            automationRules: [],
            processingTimeHistory: [],
            deletedAt: null,
            createdBy: 'SYSTEM',
            updatedBy: 'SYSTEM',
            createdAt: u.updatedAt || '',
            updatedAt: u.updatedAt || '',
          }));
    return baseList
      .filter((s) => s.status === 'Active' && s.availability === 'Available' && !s.deletedAt)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [services, unifiedServices, getUnifiedServiceById]);

  const resolveServicePrice = useCallback(
    (s: ErpServiceItem): number => {
      const live = getUnifiedServiceById(s.serviceId) ?? getUnifiedServiceById(s.serviceCode);
      return Number(live?.price ?? s.totalCustomerCharge ?? s.customerCharge ?? 0);
    },
    [getUnifiedServiceById]
  );

  const computeSelectionTotals = useCallback(
    (serviceIds: string[], baseOverride?: number) => {
      const currentSettings = listData?.settings;
      const baseSlotMinutes = baseOverride || resolveBaseSlotMinutes(currentSettings);
      const map = new Map(activeServices.map((s) => [s.serviceId, s]));
      let totalFee = 0;
      let totalDurationMinutes = 0;
      let requiredUnits = 0;
      for (const sid of serviceIds) {
        const svc = map.get(sid);
        if (svc) totalFee += resolveServicePrice(svc);
        const dur = resolveServiceDurationMinutes(sid, currentSettings);
        const units = calculateCapacityUnits(dur, baseSlotMinutes);
        totalDurationMinutes += dur;
        requiredUnits += units;
      }
      return {
        baseSlotMinutes,
        serviceCount: serviceIds.length,
        totalFee,
        totalDurationMinutes: serviceIds.length > 0 ? totalDurationMinutes : baseSlotMinutes,
        requiredUnits: Math.max(1, requiredUnits),
      };
    },
    [activeServices, resolveServicePrice, listData?.settings]
  );

  const createSelectionTotals = useMemo(
    () => computeSelectionTotals(createForm.serviceIds, createSlotsData?.slotDurationMinutes),
    [computeSelectionTotals, createForm.serviceIds, createSlotsData?.slotDurationMinutes]
  );

  const editSelectionTotals = useMemo(
    () => computeSelectionTotals(editForm.serviceIds, editSlotsData?.slotDurationMinutes),
    [computeSelectionTotals, editForm.serviceIds, editSlotsData?.slotDurationMinutes]
  );

  const createFamilyPlan = useMemo(
    () =>
      computeFamilyBookingPlan({
        familyMode: createFamilyMode,
        primaryApplicantName: createForm.customerName,
        primaryMobile: createForm.mobile,
        members: createFamilyMembersList,
        primaryServiceIds: createForm.serviceIds,
        primarySelectedOptionalBundleKeys: createHasAnnapurna ? createOptionalKeys : undefined,
        servicesCatalog: activeServices,
        serviceConfigs: liveServiceConfigs,
        fallbackDurationMinutes: Math.max(
          1,
          Number(createSlotsData?.slotDurationMinutes || listData?.settings?.slotDurationMinutes || 15)
        ),
      }),
    [
      createFamilyMode,
      createForm.customerName,
      createForm.mobile,
      createFamilyMembersList,
      createForm.serviceIds,
      createHasAnnapurna,
      createOptionalKeys,
      activeServices,
      liveServiceConfigs,
      createSlotsData?.slotDurationMinutes,
      listData?.settings?.slotDurationMinutes,
    ]
  );

  const allowedCounters = useMemo(
    () =>
      (listData?.counters || []).filter(
        (c) => c.counterCode === 'COUNTER-1' || c.counterCode === 'COUNTER-2'
      ),
    [listData?.counters]
  );

  const handleOpenCreateModal = (prefillSlot?: string, opts?: { pastOverride?: boolean }) => {
    const draft = loadFormDraft<typeof createForm>(createDraftKey);
    const defaultForm = {
      serviceIds: activeServices[0]?.serviceId ? [activeServices[0].serviceId] : [],
      customerName: '',
      fatherOrHusbandName: '',
      mobile: '',
      existingCustomerId: '',
      referenceNumber: '',
      remarks: '',
      appointmentDate: selectedDate,
      slotStartTime: prefillSlot || '',
      assignedStaffId: '',
      assignedCounterCode: '',
      capacityOverride: false,
      pastSlotOverride: Boolean(opts?.pastOverride && canInternalOverride),
      overrideReason: '',
    };
    if (draft) {
      setCreateForm({
        ...defaultForm,
        ...draft,
        ...(prefillSlot ? { appointmentDate: selectedDate, slotStartTime: prefillSlot } : {}),
        ...(opts?.pastOverride && canInternalOverride ? { pastSlotOverride: true } : {}),
      });
    } else {
      setCreateForm(defaultForm);
    }
    setCreateOpen(true);
  };

  const handleOpenSlotSettings = () => {
    const current = listData?.settings;
    setSlotSettingsDraft({
      dailyCapacity: current?.dailyCapacity ?? slotsData?.dailyCapacity ?? 30,
      maxCustomersPerSlot:
        current?.maxCustomersPerSlot ?? slotsData?.baseMaxCustomersPerSlot ?? slotsData?.maxCustomersPerSlot ?? 1,
      slotCapMode: current?.slotCapMode ?? slotsData?.slotCapMode ?? 'FIXED_HOURS',
      endTime: current?.endTime ?? slotsData?.baseEndTime ?? slotsData?.endTime ?? '16:00',
    });
    setSlotSettingsOpen(true);
  };

  const handleSaveSlotSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSavingSlotSettings(true);
    try {
      const clampedCap = Math.max(1, Math.min(500, Math.round(Number(slotSettingsDraft.dailyCapacity) || 30)));
      const clampedPerSlot = Math.max(
        1,
        Math.min(MAX_CUSTOMERS_PER_SLOT, Math.round(Number(slotSettingsDraft.maxCustomersPerSlot) || 1))
      );
      const res = await appointmentApi.saveSettings({
        dailyCapacity: clampedCap,
        maxCustomersPerSlot: clampedPerSlot,
        slotCapMode: slotSettingsDraft.slotCapMode,
        endTime: slotSettingsDraft.endTime,
      });
      onShowToast(
        'success',
        'Slot & Cap Settings Updated',
        `Cap ${res.data.settings.dailyCapacity}/day · ${res.data.settings.maxCustomersPerSlot || 1}/slot · ${res.data.settings.slotCapMode || 'FIXED_HOURS'}`
      );
      setSlotSettingsOpen(false);
      emitApiSyncTopic(API_SYNC_TOPICS.appointments);
      void loadWorkspace();
    } catch (err) {
      onShowToast(
        'error',
        'Failed to Save Slot Settings',
        err instanceof Error ? err.message : undefined
      );
    } finally {
      setSavingSlotSettings(false);
    }
  };

  useEffect(() => {
    if (!createOpen) return;
    const hasDraftContent = Boolean(
      createForm.customerName.trim() ||
        createForm.mobile.trim() ||
        createForm.existingCustomerId.trim() ||
        createForm.referenceNumber.trim() ||
        createForm.remarks.trim()
    );
    if (!hasDraftContent) return;
    saveFormDraft(createDraftKey, createForm);
  }, [createOpen, createDraftKey, createForm]);

  const handleOpenEditModal = (apt: AppointmentRecord) => {
    const initialIds =
      Array.isArray(apt.serviceItems) && apt.serviceItems.length > 0
        ? apt.serviceItems.map((item) => item.serviceId).filter(Boolean)
        : apt.serviceId
          ? [apt.serviceId]
          : [];
    setEditTarget(apt);
    setEditForm({
      serviceIds: initialIds,
      customerName: apt.customerName,
      fatherOrHusbandName: apt.fatherOrHusbandName || '',
      mobile: apt.mobile,
      existingCustomerId: apt.existingCustomerId || '',
      referenceNumber: apt.referenceNumber || '',
      remarks: apt.remarks || '',
      appointmentDate: apt.appointmentDate,
      slotStartTime: apt.slotStartTime,
      assignedStaffId: apt.assignedStaffId || '',
      assignedCounterCode: apt.assignedCounterCode || '',
      reason: '',
      capacityOverride: false,
      pastSlotOverride: false,
      overrideReason: '',
    });
  };

  const handleSaveEditAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    if (editForm.serviceIds.length === 0) {
      onShowToast('error', 'Service Required', 'Select at least 1 service for this appointment.');
      return;
    }
    if (!editForm.slotStartTime) {
      onShowToast('error', 'Slot Required', 'Select an available appointment start time.');
      return;
    }
    const useCapOverride = canCapacityOverride && editForm.capacityOverride;
    const usePastOverride = canInternalOverride && editForm.pastSlotOverride;
    if ((useCapOverride || usePastOverride) && editForm.overrideReason.trim().length < 5) {
      onShowToast(
        'error',
        'Override Reason Required',
        'Enter at least 5 characters explaining the override for the audit log.'
      );
      return;
    }
    if (editSlotsData && !useCapOverride) {
      const check = validateAppointmentSlotSelection({
        dayInfo: editSlotsData,
        slotStartTime: editForm.slotStartTime,
        requiredUnits: editSelectionTotals.requiredUnits,
        requiredDurationMinutes: editSelectionTotals.totalDurationMinutes,
        baseSlotMinutes: editSelectionTotals.baseSlotMinutes,
        allowPastSlotOverride: usePastOverride,
      });
      if (!check.ok) {
        onShowToast('error', 'Slot Window Unavailable', check.message);
        return;
      }
    }
    setSavingEdit(true);
    try {
      const res = await appointmentApi.updateAppointment(editTarget.appointmentId, {
        serviceIds: editForm.serviceIds,
        serviceId: editForm.serviceIds[0],
        customerName: editForm.customerName.trim(),
        fatherOrHusbandName: editForm.fatherOrHusbandName.trim(),
        mobile: editForm.mobile.trim(),
        existingCustomerId: editForm.existingCustomerId.trim(),
        referenceNumber: editForm.referenceNumber.trim(),
        remarks: editForm.remarks.trim(),
        appointmentDate: editForm.appointmentDate,
        slotStartTime: editForm.slotStartTime,
        assignedStaffId: editForm.assignedStaffId || null,
        assignedCounterCode: editForm.assignedCounterCode || null,
        reason: editForm.reason.trim() || undefined,
        capacityOverride: useCapOverride,
        pastSlotOverride: usePastOverride,
        overrideReason: useCapOverride || usePastOverride ? editForm.overrideReason.trim() : undefined,
        ...(editHasAnnapurna
          ? {
              familyMemberCount: editFamilyMembers,
              selectedOptionalBundleKeys: editOptionalKeys,
              configVersion: editAnnapurnaTotals.configVersion,
              appliedMinutesPerPerson: editAnnapurnaTotals.minutesPerPerson,
              totalMinutes:
                editAnnapurnaTotals.totalMinutes +
                editForm.serviceIds
                  .filter((id) => {
                    const s = activeServices.find((x) => x.serviceId === id);
                    return !isAnnapurnaServiceCandidate(s || { serviceId: id });
                  })
                  .reduce((sum, id) => sum + resolveServiceDurationMinutes(id, settings), 0),
              totalTasks:
                editAnnapurnaTotals.totalTasks +
                editForm.serviceIds.filter((id) => {
                  const s = activeServices.find((x) => x.serviceId === id);
                  return !isAnnapurnaServiceCandidate(s || { serviceId: id });
                }).length,
            }
          : {}),
      });
      await saveAppointmentToFirestore(res.data.appointment);
      onShowToast(
        'success',
        'Appointment Updated',
        `${res.data.appointment.appointmentId} (${res.data.appointment.tokenNumber})`
      );
      setEditTarget(null);
      emitApiSyncTopic(API_SYNC_TOPICS.appointments);
      void refreshUnifiedServices();
      void loadWorkspace();
    } catch (err) {
      onShowToast('error', 'Update Failed', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCreateAdminAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createForm.serviceIds.length === 0) {
      onShowToast('error', 'Service Required', 'Select at least 1 service before confirming.');
      return;
    }
    const effectiveRequiredUnits =
      createFamilyMode === 'FAMILY'
        ? createFamilyPlan.requiredSlots
        : createSelectionTotals.requiredUnits;
    const effectiveRequiredMinutes =
      createFamilyMode === 'FAMILY'
        ? createFamilyPlan.totalDurationMinutes
        : createSelectionTotals.totalDurationMinutes;
    const firstOpenSlot = (createSlotsData?.slots || []).find((s) =>
      createSlotsData
        ? validateAppointmentSlotSelection({
            dayInfo: createSlotsData,
            slotStartTime: s.slotStartTime,
            requiredUnits: effectiveRequiredUnits,
            requiredDurationMinutes: effectiveRequiredMinutes,
            baseSlotMinutes: createSelectionTotals.baseSlotMinutes,
          }).ok
        : s.status === 'AVAILABLE'
    );
    const resolvedSlotStartTime = createForm.slotStartTime || firstOpenSlot?.slotStartTime || '';
    if (!resolvedSlotStartTime) {
      onShowToast(
        'error',
        'Slot Required',
        `No open ${effectiveRequiredUnits}-slot window (${effectiveRequiredMinutes} min) is available for the selected date.`
      );
      return;
    }
    const useCapOverride = canCapacityOverride && createForm.capacityOverride;
    const usePastOverride = canInternalOverride && createForm.pastSlotOverride;
    if ((useCapOverride || usePastOverride) && createForm.overrideReason.trim().length < 5) {
      onShowToast(
        'error',
        'Override Reason Required',
        'Enter at least 5 characters explaining the override for the audit log.'
      );
      return;
    }
    if (createSlotsData && !useCapOverride && createFamilyMode !== 'FAMILY') {
      const check = validateAppointmentSlotSelection({
        dayInfo: createSlotsData,
        slotStartTime: resolvedSlotStartTime,
        requiredUnits: effectiveRequiredUnits,
        requiredDurationMinutes: effectiveRequiredMinutes,
        baseSlotMinutes: createSelectionTotals.baseSlotMinutes,
        allowPastSlotOverride: usePastOverride,
      });
      if (!check.ok) {
        onShowToast('error', 'Slot Window Unavailable', check.message);
        return;
      }
    }
    if (creating) return;
    setCreating(true);
    try {
      const aptPayload = {
        serviceIds: createForm.serviceIds,
        serviceId: createForm.serviceIds[0],
        customerName: createForm.customerName.trim(),
        fatherOrHusbandName: createForm.fatherOrHusbandName.trim() || undefined,
        mobile: createForm.mobile.trim(),
        existingCustomerId: createForm.existingCustomerId.trim() || undefined,
        referenceNumber: createForm.referenceNumber.trim() || undefined,
        remarks: createForm.remarks.trim() || undefined,
        appointmentDate: createForm.appointmentDate,
        slotStartTime: resolvedSlotStartTime,
        assignedStaffId: createForm.assignedStaffId || undefined,
        assignedCounterCode: createForm.assignedCounterCode || undefined,
        capacityOverride: useCapOverride,
        pastSlotOverride: usePastOverride,
        overrideReason: useCapOverride || usePastOverride ? createForm.overrideReason.trim() : undefined,
        ...(createHasAnnapurna
          ? {
              familyMemberCount: createFamilyMembers,
              selectedOptionalBundleKeys: createOptionalKeys,
              configVersion: createAnnapurnaTotals.configVersion,
              appliedMinutesPerPerson: createAnnapurnaTotals.minutesPerPerson,
              totalMinutes:
                createAnnapurnaTotals.totalMinutes +
                createForm.serviceIds
                  .filter((id) => {
                    const s = activeServices.find((x) => x.serviceId === id);
                    return !isAnnapurnaServiceCandidate(s || { serviceId: id });
                  })
                  .reduce((sum, id) => sum + resolveServiceDurationMinutes(id, settings), 0),
              totalTasks:
                createAnnapurnaTotals.totalTasks +
                createForm.serviceIds.filter((id) => {
                  const s = activeServices.find((x) => x.serviceId === id);
                  return !isAnnapurnaServiceCandidate(s || { serviceId: id });
                }).length,
              appliedServiceKeys: createAnnapurnaTotals.appliedServices.map((s) => s.key),
            }
          : {}),
      };
      const sig = JSON.stringify(aptPayload);
      if (!createAptIdemRef.current || createAptIdemRef.current.signature !== sig) {
        createAptIdemRef.current = { signature: sig, key: `at-adm-${crypto.randomUUID()}` };
      }
      if (createFamilyMode === 'FAMILY') {
        const famRes = await submitAdminFamilyBooking({
          appointmentDate: createForm.appointmentDate,
          slotStartTime: resolvedSlotStartTime,
          customerName: createForm.customerName.trim(),
          fatherOrHusbandName: createForm.fatherOrHusbandName.trim() || undefined,
          mobile: createForm.mobile.trim(),
          remarks: createForm.remarks.trim() || undefined,
          serviceIds: createForm.serviceIds,
          selectedOptionalBundleKeys: createHasAnnapurna ? createOptionalKeys : undefined,
          familyMode: 'FAMILY',
          familyMembers: createFamilyMembersList.map((m, i) => ({
            ...m,
            memberIndex: i + 1,
            name: i === 0 ? (m.name || createForm.customerName.trim()) : m.name.trim(),
            mobile: i === 0 ? (m.mobile || createForm.mobile.trim()) : m.mobile,
          })),
          requiredSlots: createFamilyPlan.requiredSlots,
          totalSubServiceTasks: createFamilyPlan.totalSubServiceTasks,
          totalDurationMinutes: createFamilyPlan.totalDurationMinutes,
          serviceConfigVersions: createFamilyPlan.serviceConfigVersions,
        });
        await saveAppointmentToFirestore(famRes.appointment);
        onShowToast(
          'success',
          'Family Multi-Slot Booking Confirmed',
          `${famRes.appointment.parentCaseId || famRes.appointment.appointmentId} · ${createFamilyPlan.requiredSlots} linked sub-slot(s)`
        );
        setCreateFamilyMode('SELF_ONLY');
        setCreateFamilyMembersList([{ memberIndex: 1, name: '', relation: 'Self', mobile: '' }]);
        clearFormDraft(createDraftKey);
        setCreateOpen(false);
        setSelectedDate(createForm.appointmentDate);
        emitApiSyncTopic(API_SYNC_TOPICS.appointments);
        void refreshUnifiedServices();
        void loadWorkspace({ silent: true });
        return;
      }

      const res = await appointmentApi.createAdminAppointment(aptPayload, {
        idempotencyKey: createAptIdemRef.current.key,
      });
      createAptIdemRef.current = null;
      await saveAppointmentToFirestore(res.data.appointment);
      onShowToast(
        'success',
        'Appointment Confirmed',
        `${res.data.appointment.appointmentId} · Token ${res.data.appointment.tokenNumber}`
      );
      clearFormDraft(createDraftKey);
      setCreateOpen(false);
      setSelectedDate(createForm.appointmentDate);
      emitApiSyncTopic(API_SYNC_TOPICS.appointments);
      void refreshUnifiedServices();
      void loadWorkspace({ silent: true });
    } catch (err) {
      onShowToast('error', 'Booking Failed', err instanceof Error ? err.message : undefined);
    } finally {
      setCreating(false);
    }
  };

  const handleStatusChange = async (record: AppointmentRecord, nextStatus: AppointmentStatus) => {
    if (nextStatus === 'Cancelled') {
      setCancelTarget(record);
      setCancelReason('');
      return;
    }
    if (nextStatus === 'Completed') {
      if (record.status === 'Completed' || completingIds[record.appointmentId]) return;
      const optimisticNow = new Date().toISOString();
      const operatorName = currentUser.fullName || currentUser.userId || 'Operator';
      const prevListData = listData;
      const prevFsAppointments = fsAppointments;
      const prevInspectTarget = inspectTarget;
      const optimisticRecord: AppointmentRecord = {
        ...record,
        status: 'Completed',
        completedAt: optimisticNow,
        completedBy: operatorName,
        completedByUserId: currentUser.userId,
        updatedAt: optimisticNow,
      };
      setCompletingIds((prev) => ({ ...prev, [record.appointmentId]: true }));
      setListData((prev) => {
        if (!prev) return prev;
        const todayIso = prev.todayIst || getTodayIsoIST();
        return {
          ...prev,
          appointments: prev.appointments.map((item) =>
            item.appointmentId === record.appointmentId ? optimisticRecord : item
          ),
          summary: {
            ...prev.summary,
            completedCount: (prev.summary.completedCount ?? 0) + 1,
            completedTodayCount:
              (prev.summary.completedTodayCount ??
                prev.summary.completedCount ??
                0) + (toIstIsoDateFromTimestamp(optimisticNow) === todayIso ? 1 : 0),
          },
        };
      });
      setFsAppointments((prev) =>
        prev.map((item) =>
          item.appointmentId === record.appointmentId ? optimisticRecord : item
        )
      );
      if (inspectTarget?.appointmentId === record.appointmentId) {
        setInspectTarget(optimisticRecord);
      }
      try {
        const res = await appointmentApi.updateStatus(record.appointmentId, {
          status: 'Completed',
          expectedRev: record._rev,
          _rev: record._rev,
        });
        if (res.data?.appointment) {
          const saved = res.data.appointment;
          setListData((prev) =>
            prev
              ? {
                  ...prev,
                  appointments: prev.appointments.map((item) =>
                    item.appointmentId === saved.appointmentId ? saved : item
                  ),
                }
              : prev
          );
          setFsAppointments((prev) =>
            prev.map((item) =>
              item.appointmentId === saved.appointmentId ? saved : item
            )
          );
          if (inspectTarget?.appointmentId === saved.appointmentId) {
            setInspectTarget(saved);
          }
          await saveAppointmentToFirestore(saved);
        }
        onShowToast('success', 'Marked Completed ✓', `${record.appointmentId} marked completed by ${operatorName}`);
        void loadWorkspace({ silent: true });
      } catch (err) {
        setListData(prevListData);
        setFsAppointments(prevFsAppointments);
        setInspectTarget(prevInspectTarget);
        if (isRevisionConflictError(err)) {
          onShowToast(
            'info',
            'Appointment Updated Elsewhere',
            'Another operator modified this appointment. Refreshed latest status.'
          );
          void loadWorkspace({ silent: true });
        } else {
          onShowToast('error', 'Update Failed', err instanceof Error ? err.message : undefined);
        }
      } finally {
        setCompletingIds((prev) => {
          const next = { ...prev };
          delete next[record.appointmentId];
          return next;
        });
      }
      return;
    }
    try {
      const res = await appointmentApi.updateStatus(record.appointmentId, {
        status: nextStatus,
        expectedRev: record._rev,
        _rev: record._rev,
      });
      if (res.data?.appointment) {
        if (inspectTarget?.appointmentId === res.data.appointment.appointmentId) {
          setInspectTarget(res.data.appointment);
        }
        await saveAppointmentToFirestore(res.data.appointment);
      }
      onShowToast('success', 'Status Updated', `${record.appointmentId} → ${nextStatus}`);
      void loadWorkspace({ silent: true });
    } catch (err) {
      if (isRevisionConflictError(err)) {
        onShowToast(
          'info',
          'Appointment Updated Elsewhere',
          'Another operator modified this appointment. Refreshed latest status.'
        );
        void loadWorkspace({ silent: true });
      } else {
        onShowToast('error', 'Update Failed', err instanceof Error ? err.message : undefined);
      }
    }
  };

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      const res = await appointmentApi.updateStatus(cancelTarget.appointmentId, {
        status: 'Cancelled',
        reason: cancelReason.trim(),
      });
      if (res.data?.appointment) {
        await saveAppointmentToFirestore(res.data.appointment);
      }
      onShowToast(
        'info',
        'Appointment Cancelled',
        `${cancelTarget.appointmentId} slot freed for reuse.`
      );
      setCancelTarget(null);
      void loadWorkspace();
    } catch (err) {
      onShowToast('error', 'Cancellation Failed', err instanceof Error ? err.message : undefined);
    } finally {
      setCancelling(false);
    }
  };

  const handleConfirmReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleTarget) return;
    setRescheduling(true);
    try {
      const res = await appointmentApi.rescheduleAppointment(rescheduleTarget.appointmentId, {
        appointmentDate: rescheduleDate,
        slotStartTime: rescheduleSlot,
        reason: rescheduleReason.trim(),
        capacityOverride: canCapacityOverride ? rescheduleOverride : false,
        pastSlotOverride: canInternalOverride ? reschedulePastOverride : false,
      });
      await saveAppointmentToFirestore(res.data.appointment);
      onShowToast(
        'success',
        'Appointment Rescheduled',
        `${res.data.appointment.appointmentId} moved to ${formatAppointmentDateDDMMYYYY(rescheduleDate)} · ${formatTimeIST(res.data.appointment.slotStartTime)} (${res.data.appointment.tokenNumber})`
      );
      setRescheduleTarget(null);
      void loadWorkspace();
    } catch (err) {
      onShowToast('error', 'Reschedule Failed', err instanceof Error ? err.message : undefined);
    } finally {
      setRescheduling(false);
    }
  };

  const handleConfirmAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignTarget) return;
    setAssigning(true);
    try {
      const res = await appointmentApi.assignAppointment(assignTarget.appointmentId, {
        assignedStaffId: assignStaffId || undefined,
        assignedCounterCode: assignCounterCode || undefined,
        notes: assignNotes.trim() || undefined,
      });
      if (res.data?.appointment) {
        await saveAppointmentToFirestore(res.data.appointment);
      }
      onShowToast('success', 'Assignment Saved', `Updated desk assignment for ${assignTarget.appointmentId}`);
      setAssignTarget(null);
      void loadWorkspace();
    } catch (err) {
      onShowToast('error', 'Assignment Failed', err instanceof Error ? err.message : undefined);
    } finally {
      setAssigning(false);
    }
  };

  const handleInspectCustomerHistory = async (record: AppointmentRecord) => {
    try {
      const lookupKey = record.mobile || record.existingCustomerId || record.referenceNumber || '';
      const res = await appointmentApi.getCustomerHistory(lookupKey);
      setHistoryModal({
        mobile: res.data.mobile,
        customerName: res.data.customer?.fullName || record.customerName,
        matchedCustomerId: res.data.customer?.customerId || record.existingCustomerId,
        matchedReferenceNo: res.data.customer?.referenceNo || record.referenceNumber,
        appointments: res.data.appointments,
      });
    } catch (err) {
      onShowToast('error', 'History Lookup Failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleDownloadSlip = async (appointmentId: string) => {
    try {
      await appointmentApi.downloadAdminSlipPdf(appointmentId);
    } catch (err) {
      onShowToast('error', 'PDF Download Failed', err instanceof Error ? err.message : undefined);
    }
  };

  const summary = listData?.summary;
  const appointments = useMemo(() => {
    const apiItems = listData?.appointments || [];
    if (fsAppointments.length === 0) return apiItems;
    const byId = new Map<string, AppointmentRecord>();
    for (const item of fsAppointments) {
      if (activeTab !== 'register' && item.appointmentDate !== selectedDate) continue;
      if (!matchesGroupedStatusFilter(item.status, statusFilter)) continue;
      if (sourceFilter !== 'ALL' && item.bookingSource !== sourceFilter) continue;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const itemHay = (item.serviceItems || [])
          .map((si) => `${si.serviceName} ${si.serviceCode}`)
          .join(' ');
        const hay = `${item.appointmentId} ${item.tokenNumber} ${item.customerName} ${item.mobile} ${item.serviceName} ${item.serviceCode} ${itemHay} ${item.existingCustomerId || ''} ${item.referenceNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      byId.set(item.appointmentId, item);
    }
    for (const item of apiItems) {
      const existing = byId.get(item.appointmentId);
      if (!existing || String(item.updatedAt || '').localeCompare(String(existing.updatedAt || '')) >= 0) {
        byId.set(item.appointmentId, item);
      }
    }
    return Array.from(byId.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
  }, [listData?.appointments, fsAppointments, activeTab, selectedDate, statusFilter, sourceFilter, searchQuery]);
  const settings = listData?.settings;

  const completedTodayCount = useMemo(() => {
    if (typeof summary?.completedTodayCount === 'number') {
      return summary.completedTodayCount;
    }
    const todayIst = listData?.todayIst || getTodayIsoIST();
    return appointments.filter((a) => {
      if (a.status !== 'Completed') return false;
      const doneDate = toIstIsoDateFromTimestamp(a.completedAt);
      return doneDate ? doneDate === todayIst : a.appointmentDate === todayIst;
    }).length;
  }, [summary?.completedTodayCount, listData?.todayIst, appointments]);

  const queueAppointments = useMemo(
    () =>
      [...appointments]
        .filter((a) => a.appointmentDate === selectedDate && a.status !== 'Cancelled')
        .sort((a, b) => a.tokenSequence - b.tokenSequence),
    [appointments, selectedDate]
  );

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <h1 className="text-xl font-bold tracking-tight text-[#0B132B] dark:text-white flex items-center gap-2">
          <CalendarClock className="h-5 w-5 text-[#0D2A6C] dark:text-blue-400" />
          Appointments &amp; Daily Queue Desk
        </h1>
        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSlipLookupOpen(true)}
            icon={<Search className="h-3.5 w-3.5" />}
          >
            Slip Lookup
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShareOpen(true)}
            icon={<QrCode className="h-3.5 w-3.5" />}
          >
            Public Link &amp; QR
          </Button>
          {isAdminOrManager && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setFlagsOpen(true);
                void loadSecurityFlags();
              }}
              icon={<ShieldAlert className="h-3.5 w-3.5" />}
            >
              Security Flags
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadWorkspace()}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
          {canAdd && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => handleOpenCreateModal()}
              icon={<Plus className="h-3.5 w-3.5" />}
            >
              New Admin Booking
            </Button>
          )}
        </div>
      </div>

      {/* KPI Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-neutral-500">Occupied Units / Daily Cap</div>
          <div className="text-xl font-bold font-mono tabular-nums text-[#0B132B] dark:text-white mt-1">
            {summary?.occupiedUnitsForDate ?? slotsData?.bookedCount ?? 0} / {summary?.dailyCapacity ?? slotsData?.dailyCapacity ?? 30}
          </div>
          <div className="text-[11px] text-emerald-700 dark:text-emerald-400 mt-0.5 font-mono tabular-nums">
            {summary?.remainingUnitsForDate ?? summary?.remainingForDate ?? slotsData?.remainingCapacity ?? 30} units left ·{' '}
            {slotsData?.availableSlotsCount ?? summary?.availableSlotsCount ?? 0}/{slotsData?.totalSlotCount ?? summary?.totalSlotCount ?? slotsData?.slots.length ?? 0} slots open
          </div>
          {(slotsData?.shortfallUnits ?? summary?.shortfallUnits ?? 0) > 0 && (
            <div className="text-[10px] text-amber-700 dark:text-amber-400 font-semibold mt-0.5">
              Supply shortfall: {slotsData?.slotUnitCapacity ?? summary?.slotUnitCapacity ?? 0} unit supply
            </div>
          )}
        </div>
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-neutral-500">Public Online Bookings</div>
          <div className="text-xl font-bold font-mono tabular-nums text-sky-800 dark:text-sky-300 mt-1">
            {summary?.publicCount ?? 0}
          </div>
          <div className="text-[11px] text-neutral-500 mt-0.5">OTP verified self-service</div>
        </div>
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-neutral-500">Admin Created</div>
          <div className="text-xl font-bold font-mono tabular-nums text-[#0B132B] dark:text-white mt-1">
            {summary?.adminCount ?? 0}
          </div>
          <div className="text-[11px] text-neutral-500 mt-0.5">Walk-in / phone desk</div>
        </div>
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5">
          <div className="text-[11px] font-medium text-neutral-500">Checked In / Serving</div>
          <div className="text-xl font-bold font-mono tabular-nums text-[#0D2A6C] dark:text-blue-300 mt-1">
            {(summary?.checkedInCount ?? 0) + (summary?.servingCount ?? 0)}
          </div>
          <div className="text-[11px] text-neutral-500 mt-0.5">
            Serving now: {summary?.servingCount ?? 0}
          </div>
        </div>
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 col-span-2 lg:col-span-1">
          <div className="text-[11px] font-medium text-neutral-500">Completed / Cancelled</div>
          <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300 mt-1">
            {summary?.completedCount ?? 0}{' '}
            <span className="text-sm font-normal text-neutral-500">/ {summary?.cancelledCount ?? 0}</span>
          </div>
          <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium mt-0.5 tabular-nums">
            Completed Today: {completedTodayCount} · No-show: {summary?.noShowCount ?? 0}
          </div>
        </div>
      </div>

      {/* Navigation Tabs & Filters */}
      <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#070D1F] p-0.5" role="tablist" aria-label="Appointment Status Filter">
              {([
                { key: 'ALL', label: 'All' },
                { key: 'PENDING', label: 'Pending' },
                { key: 'IN_PROGRESS', label: 'In Progress' },
                { key: 'Completed', label: 'Completed' },
              ] as const).map((tab) => {
                const active =
                  statusFilter === tab.key ||
                  (tab.key === 'Completed' && statusFilter === 'COMPLETED');
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setStatusFilter(tab.key)}
                    className={`px-2.5 py-1 text-xs font-semibold rounded transition-colors ${
                      active
                        ? tab.key === 'Completed'
                          ? 'bg-emerald-600 text-white'
                          : tab.key === 'IN_PROGRESS'
                            ? 'bg-blue-600 text-white'
                            : tab.key === 'PENDING'
                              ? 'bg-amber-500 text-white'
                              : 'bg-[#0D2A6C] text-white'
                        : 'text-neutral-600 dark:text-neutral-300 hover:bg-white dark:hover:bg-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:border-emerald-700 dark:text-emerald-200 text-xs font-semibold tabular-nums">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Completed Today: {completedTodayCount}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activeTab !== 'register' && (
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="h-8 px-2.5 text-xs font-mono bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
              />
            )}
            {(isAdmin ||
              currentUser.role === 'MANAGER' ||
              (Array.isArray(apptPerms) && apptPerms.includes('APPROVE'))) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setBulkRescheduleOpen(true)}
                icon={<CalendarClock className="h-3.5 w-3.5" />}
              >
                Reschedule Entire Day
              </Button>
            )}
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="h-8 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
            >
              <option value="ALL">All Sources</option>
              <option value="Public Online Booking">Public Online Booking</option>
              <option value="Customer Portal Booking">Customer Portal Booking</option>
              <option value="Admin Created Booking">Admin Created Booking</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-8 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING">Pending (All Booked)</option>
              <option value="Confirmed">Confirmed</option>
              <option value="Checked In">Checked In</option>
              <option value="Waiting">Waiting</option>
              <option value="IN_PROGRESS">In Progress (All Active)</option>
              <option value="Serving">Serving</option>
              <option value="In Progress">In Progress</option>
              <option value="Completed">Completed</option>
              <option value="No Show">No Show</option>
              <option value="Cancelled">Cancelled</option>
            </select>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ID, Token, Mobile, Name..."
                className="h-8 pl-8 pr-3 text-xs w-48 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
              />
            </div>
          </div>
        </div>

        {/* Slot Availability Grid on Calendar Tab */}
        {activeTab === 'calendar' && slotsData && (() => {
          const totalSlotsCount = slotsData.totalSlotCount ?? slotsData.slots.length;
          const availSlotsCount =
            slotsData.availableSlotsCount ??
            slotsData.slots.filter((s) => s.status === 'AVAILABLE').length;
          const pastSlotsCount =
            slotsData.pastSlotsCount ??
            slotsData.slots.filter((s) => (s.baseSlotStatus ?? s.status) === 'PAST').length;
          const perSlotMax = slotsData.maxCustomersPerSlot ?? 1;
          const unitSupply = slotsData.slotUnitCapacity ?? totalSlotsCount * perSlotMax;
          const shortfall = slotsData.shortfallUnits ?? Math.max(0, slotsData.dailyCapacity - unitSupply);
          const hasActiveFilter =
            sourceFilter !== 'ALL' || statusFilter !== 'ALL' || Boolean(searchQuery.trim());
          const filteredApptIds = new Set(appointments.map((a) => a.appointmentId));

          return (
            <div className="space-y-2">
              {currentUser.role === 'ADMIN' && activeServices.length > 0 && (
                <ServiceDurationConfigPanel
                  services={activeServices}
                  onShowToast={onShowToast}
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    {slotsData.slotDurationMinutes || 15}-Minute IST Slot Grid ({formatAppointmentDateDDMMYYYY(selectedDate)}) —{' '}
                    {canAdd ? 'Click an open or past slot to book' : 'View slot occupancy'}
                  </span>
                  {hasActiveFilter && (
                    <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-[10px] font-semibold text-sky-800 dark:text-sky-300">
                      Filter active: {sourceFilter !== 'ALL' ? sourceFilter : 'All Sources'} · {statusFilter !== 'ALL' ? statusFilter : 'All Statuses'}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                  <span className="text-neutral-700 dark:text-neutral-300">
                    Occupied Units / Daily Cap:{' '}
                    <strong>{slotsData.bookedCount}/{slotsData.dailyCapacity}</strong>
                  </span>
                  <span className="text-emerald-700 dark:text-emerald-400">
                    Available Slots: <strong>{availSlotsCount}/{totalSlotsCount}</strong>
                  </span>
                  <span className="text-neutral-500">
                    Supply: {unitSupply} units ({perSlotMax}/slot
                    {(slotsData.extendedSlotsAdded ?? 0) > 0
                      ? ` · +${slotsData.extendedSlotsAdded} ext`
                      : ''}
                    )
                  </span>
                  {pastSlotsCount > 0 && (
                    <span className="text-amber-700 dark:text-amber-400">
                      Past: {pastSlotsCount}
                    </span>
                  )}
                  {isAdmin && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleOpenSlotSettings}
                      icon={<SlidersHorizontal className="h-3 w-3" />}
                    >
                      Slot &amp; Cap
                    </Button>
                  )}
                </div>
              </div>

              {shortfall > 0 && (
                <div className="px-3 py-2 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-950 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <AlertTriangle className="h-3.5 w-3.5 inline mr-1 -mt-0.5" />
                    Daily cap is <strong>{slotsData.dailyCapacity}</strong>, but current schedule generates{' '}
                    <strong>{totalSlotsCount} slots × {perSlotMax}/slot = {unitSupply} units</strong>{' '}
                    (shortfall: {shortfall} units).
                  </span>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={handleOpenSlotSettings}
                      className="font-semibold underline hover:text-amber-700 dark:hover:text-amber-100"
                    >
                      Expand Slots or Parallel Capacity
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-4 sm:grid-cols-8 md:grid-cols-10 lg:grid-cols-12 gap-1.5">
                {slotsData.slots.map((s) => {
                  const rawStatus = s.baseSlotStatus ?? s.status;
                  const open = s.status === 'AVAILABLE';
                  const isPast = rawStatus === 'PAST';
                  const isBooked = s.status === 'BOOKED' || Number(s.bookedCount || 0) > 0;
                  const matchedAppt = s.appointmentId
                    ? appointments.find((a) => a.appointmentId === s.appointmentId)
                    : undefined;
                  const matchesFilter =
                    !hasActiveFilter || (s.appointmentId ? filteredApptIds.has(s.appointmentId) : false);
                  const canClickPastOverride = isPast && canInternalOverride && canAdd && !slotsData.isClosed && slotsData.isWorkingDay;
                  const clickable = (open && canAdd) || (isBooked && Boolean(s.appointmentId)) || canClickPastOverride;

                  return (
                    <button
                      key={s.slotStartTime}
                      type="button"
                      disabled={!clickable}
                      onClick={() => {
                        if (open && canAdd) {
                          handleOpenCreateModal(s.slotStartTime);
                        } else if (canClickPastOverride) {
                          handleOpenCreateModal(s.slotStartTime, { pastOverride: true });
                        } else if (s.appointmentId) {
                          if (matchedAppt) setInspectTarget(matchedAppt);
                        }
                      }}
                      className={`px-1.5 py-1.5 rounded border text-[11px] font-mono tabular-nums text-center transition-colors ${
                        open && canAdd
                          ? 'bg-white dark:bg-[#070D1F] border-slate-300 dark:border-neutral-700 hover:border-[#0D2A6C] text-neutral-900 dark:text-neutral-100'
                          : isBooked
                            ? matchesFilter
                              ? 'bg-[#0D2A6C]/10 dark:bg-blue-950/60 border-[#0D2A6C]/40 dark:border-blue-600 text-[#0D2A6C] dark:text-blue-200 font-semibold'
                              : 'bg-neutral-100 dark:bg-[#0B132B]/70 border-slate-200 dark:border-slate-800 text-neutral-400 opacity-60'
                            : canClickPastOverride
                              ? 'bg-amber-50/70 dark:bg-amber-950/20 border-dashed border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-300 hover:bg-amber-100 cursor-pointer'
                              : 'bg-neutral-100 dark:bg-[#0B132B]/90 border-slate-200 dark:border-slate-800 text-neutral-400 cursor-not-allowed'
                      }`}
                      title={
                        s.appointmentId
                          ? matchedAppt
                            ? `Booked: ${matchedAppt.appointmentId} (${synthesizeAppointmentServiceItems(matchedAppt).length} svc · ${formatSlotRange12h(matchedAppt.slotStartTime, matchedAppt.slotEndTime)} IST · ${matchedAppt.bookingSource})`
                            : `Booked: ${s.appointmentId}${hasActiveFilter ? ' (outside current filter)' : ''}`
                          : canClickPastOverride
                            ? `${formatTimeIST(s.slotStartTime)} (Past IST — click to create with Admin Override / Past Slot)`
                            : `${formatTimeIST(s.slotStartTime)} (${rawStatus} · ${s.bookedCount || 0}/${s.maxCustomersPerSlot || perSlotMax})`
                      }
                    >
                      <div>{formatTimeIST(s.slotStartTime)}</div>
                      {perSlotMax > 1 && !isPast && (
                        <div className="text-[9px] leading-none opacity-80 mt-0.5">
                          {s.bookedCount || 0}/{s.maxCustomersPerSlot || perSlotMax}
                        </div>
                      )}
                      {canClickPastOverride && (
                        <div className="text-[8px] leading-none opacity-85 mt-0.5 font-sans font-semibold">
                          Override
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* Tab 1 & Tab 3 Table OR Tab 2 Queue Board */}
        {loading ? (
          <div className="py-10 text-center text-xs text-neutral-500">Loading appointments...</div>
        ) : activeTab === 'queue' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {queueAppointments.length === 0 ? (
              <div className="col-span-full py-10 text-center text-xs text-neutral-500">
                No active queue tokens for {formatAppointmentDateDDMMYYYY(selectedDate)}.
              </div>
            ) : (
              queueAppointments.map((apt) => (
                <div
                  key={apt.appointmentId}
                  className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F4F6FA]/70 dark:bg-[#070D1F] space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-lg font-mono font-bold text-[#0D2A6C] dark:text-blue-300 tabular-nums">
                        {apt.tokenNumber}
                      </div>
                      <div className="text-[11px] font-mono text-neutral-500">{apt.appointmentId}</div>
                      {(apt.previousBookingDate || apt.rescheduledFromDate) && (
                        <div className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded border border-purple-200 bg-purple-50 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800 text-[10px] font-semibold">
                          Rescheduled from{' '}
                          {formatAppointmentDateDDMMYYYY(
                            apt.previousBookingDate || apt.rescheduledFromDate || ''
                          )}
                        </div>
                      )}
                      {apt.pastSlotOverride && (
                        <div className="text-[10px] font-semibold text-amber-800 dark:text-amber-300 mt-0.5">
                          {apt.overrideLabel || 'Admin Override / Past Slot'}
                        </div>
                      )}
                    </div>
                    <div className="text-right shrink-0 space-y-1">
                      <span
                        className={`inline-block px-2 py-0.5 text-[11px] font-semibold rounded border ${STATUS_BADGE_MAP[apt.status]}`}
                      >
                        {formatStatusBadgeLabel(apt.status)}
                      </span>
                      {apt.status === 'Completed' && apt.completedAt && (
                        <div className="text-[10px] font-mono text-emerald-700 dark:text-emerald-300 leading-tight">
                          <div>{formatDateTime12hIST(apt.completedAt)}</div>
                          {apt.completedBy && (
                            <div className="font-sans text-[9.5px] opacity-90">by {apt.completedBy}</div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1 text-xs">
                    <div className="font-semibold text-[#0B132B] dark:text-white">{apt.customerName}</div>
                    {(() => {
                      const items = synthesizeAppointmentServiceItems(apt);
                      const totalFee = apt.totalFee ?? apt.estimatedCharge;
                      const totalDur = apt.totalDurationMinutes ?? apt.slotDurationMinutes;
                      const totalUnits = Math.max(1, Number(apt.totalCapacityUnits || items.reduce((s, i) => s + Number(i.capacityUnits || 1), 0) || 1));
                      return (
                        <div className="text-neutral-600 dark:text-neutral-400">
                          <div className="truncate">
                            {items.length > 1
                              ? `${items.length} Services: ${items.map((i) => i.serviceName).join(' + ')}`
                              : `${apt.serviceName} (${apt.serviceCode})`}
                          </div>
                          <div className="font-mono text-[10px] text-neutral-500">
                            {formatINR(totalFee)} · {totalDur}m · {totalUnits} slot{totalUnits === 1 ? '' : 's'}
                          </div>
                        </div>
                      );
                    })()}
                    <div className="font-mono text-neutral-600 dark:text-neutral-400">
                      {apt.slotEndTime ? formatSlotRange12h(apt.slotStartTime, apt.slotEndTime) : formatTimeIST(apt.slotStartTime)} · {apt.mobile}
                    </div>
                    {(apt.existingCustomerId || apt.referenceNumber) && (
                      <div className="text-[11px] font-mono text-neutral-500">
                        {apt.existingCustomerId ? `CID: ${apt.existingCustomerId}` : ''}
                        {apt.existingCustomerId && apt.referenceNumber ? ' · ' : ''}
                        {apt.referenceNumber ? `REF: ${apt.referenceNumber}` : ''}
                      </div>
                    )}
                    <div className="text-[11px] text-neutral-500">
                      Counter: {apt.assignedCounterCode || 'Unassigned'} · Staff:{' '}
                      {apt.assignedStaffName || 'Unassigned'}
                    </div>
                  </div>

                  {canEdit && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                      {apt.status === 'Confirmed' && (
                        <Button size="sm" variant="outline" onClick={() => void handleStatusChange(apt, 'Checked In')}>
                          Check In
                        </Button>
                      )}
                      {(apt.status === 'Confirmed' || apt.status === 'Checked In') && (
                        <Button size="sm" variant="primary" onClick={() => void handleStatusChange(apt, 'Serving')}>
                          Start Serving
                        </Button>
                      )}
                      {isCompletableStatus(apt.status) && (
                        <Button
                          size="sm"
                          variant="outline"
                          loading={Boolean(completingIds[apt.appointmentId])}
                          disabled={Boolean(completingIds[apt.appointmentId])}
                          onClick={() => void handleStatusChange(apt, 'Completed')}
                          icon={<CheckCircle2 className="h-3 w-3" />}
                          className="border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-700"
                        >
                          Mark Completed
                        </Button>
                      )}
                      {apt.status !== 'Completed' && apt.status !== 'No Show' && (
                        <Button size="sm" variant="outline" onClick={() => void handleStatusChange(apt, 'No Show')}>
                          No Show
                        </Button>
                      )}
                      {apt.status !== 'Completed' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleOpenEditModal(apt)}
                          icon={<Edit3 className="h-3 w-3" />}
                        >
                          Edit
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setAssignTarget(apt);
                          setAssignStaffId(apt.assignedStaffId || '');
                          setAssignCounterCode(apt.assignedCounterCode || '');
                          setAssignNotes('');
                        }}
                      >
                        Assign
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-neutral-500">
                  <th className="py-2.5 pr-3 font-semibold">Appointment / Token</th>
                  <th className="py-2.5 pr-3 font-semibold">Schedule (IST)</th>
                  <th className="py-2.5 pr-3 font-semibold">Customer</th>
                  <th className="py-2.5 pr-3 font-semibold">Service</th>
                  <th className="py-2.5 pr-3 font-semibold">Source &amp; Status</th>
                  <th className="py-2.5 pr-3 font-semibold">Counter / Staff</th>
                  <th className="py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {appointments.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-neutral-500">
                      No appointments match the current filter.
                    </td>
                  </tr>
                ) : (
                  appointments.map((apt) => (
                    <tr key={apt.appointmentId} className="hover:bg-[#F4F6FA] dark:hover:bg-neutral-950/60">
                      <td className="py-2.5 pr-3 align-top">
                        <div className="font-mono font-bold text-[#0B132B] dark:text-white">
                          {apt.appointmentId}
                        </div>
                        <div className="font-mono text-[11px] font-semibold text-[#0D2A6C] dark:text-blue-300">
                          Token {apt.tokenNumber}
                        </div>
                        {apt.capacityOverride && (
                          <div className="text-[10px] text-amber-700 dark:text-amber-400 font-semibold mt-0.5">
                            Admin Capacity Override
                          </div>
                        )}
                        {apt.pastSlotOverride && (
                          <div className="text-[10px] text-amber-800 dark:text-amber-300 font-semibold mt-0.5">
                            {apt.overrideLabel || 'Admin Override / Past Slot'}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 align-top font-mono tabular-nums">
                        <div className="font-semibold text-neutral-900 dark:text-neutral-100">
                          {formatAppointmentDateDDMMYYYY(apt.appointmentDate)}
                        </div>
                        <div className="text-neutral-600 dark:text-neutral-400 whitespace-nowrap">
                          {apt.slotEndTime ? formatSlotRange12h(apt.slotStartTime, apt.slotEndTime) : formatTimeIST(apt.slotStartTime)}
                        </div>
                        {Array.isArray(apt.reservedSlots) && apt.reservedSlots.length > 1 && (
                          <div className="text-[10px] text-[#0D2A6C] dark:text-blue-300">
                            {apt.reservedSlots.length} slots reserved
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <div className="font-semibold text-[#0B132B] dark:text-white">
                          {apt.customerName}
                        </div>
                        <div className="font-mono text-neutral-600 dark:text-neutral-400">
                          {apt.mobile}{' '}
                          {apt.otpVerified && (
                            <span className="text-emerald-700 dark:text-emerald-400">(OTP)</span>
                          )}
                        </div>
                        {(apt.existingCustomerId || apt.referenceNumber) && (
                          <div className="text-[10px] font-mono text-neutral-500">
                            {apt.existingCustomerId ? `${apt.existingCustomerId}` : ''}
                            {apt.existingCustomerId && apt.referenceNumber ? ' · ' : ''}
                            {apt.referenceNumber ? `${apt.referenceNumber}` : ''}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleInspectCustomerHistory(apt)}
                          className="text-[11px] text-[#0D2A6C] dark:text-blue-300 hover:underline inline-flex items-center gap-1 mt-0.5"
                        >
                          <History className="h-3 w-3" /> History
                        </button>
                      </td>
                      <td className="py-2.5 pr-3 align-top max-w-[220px]">
                        {(() => {
                          const items = synthesizeAppointmentServiceItems(apt);
                          const totalFee = apt.totalFee ?? apt.estimatedCharge;
                          const totalDur = apt.totalDurationMinutes ?? apt.slotDurationMinutes;
                          const totalUnits = Math.max(1, Number(apt.totalCapacityUnits || items.reduce((s, i) => s + Number(i.capacityUnits || 1), 0) || 1));
                          return (
                            <>
                              <div className="font-medium text-neutral-900 dark:text-neutral-100 truncate">
                                {items.length > 1
                                  ? `${items.length} Services: ${items[0].serviceName} +${items.length - 1}`
                                  : apt.serviceName}
                              </div>
                              <div className="text-[11px] text-neutral-500 font-mono truncate">
                                {items.length > 1
                                  ? items.map((i) => i.serviceCode).join(', ')
                                  : apt.serviceCode}{' '}
                                · {formatINR(totalFee)} · {totalDur}m · {totalUnits} slot{totalUnits === 1 ? '' : 's'}
                              </div>
                            </>
                          );
                        })()}
                      </td>
                      <td className="py-2.5 pr-3 align-top space-y-1">
                        <div>
                          <span
                            className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${
                              SOURCE_BADGE_MAP[apt.bookingSource] || ''
                            }`}
                          >
                            {apt.bookingSource}
                          </span>
                        </div>
                        <div>
                          <span
                            className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${
                              STATUS_BADGE_MAP[apt.status]
                            }`}
                          >
                            {formatStatusBadgeLabel(apt.status)}
                          </span>
                          {apt.status === 'Completed' && (apt.completedAt || apt.completedBy) && (
                            <div className="mt-0.5 text-[10px] text-emerald-700 dark:text-emerald-300 leading-tight">
                              {apt.completedAt && (
                                <div className="font-mono tabular-nums">
                                  {formatDateTime12hIST(apt.completedAt)}
                                </div>
                              )}
                              {apt.completedBy && (
                                <div className="opacity-90">by {apt.completedBy}</div>
                              )}
                            </div>
                          )}
                        </div>
                        {(apt.previousBookingDate || apt.rescheduledFromDate) && (
                          <div>
                            <span className="inline-block px-2 py-0.5 rounded border border-purple-200 bg-purple-50 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800 text-[10px] font-semibold">
                              Rescheduled from{' '}
                              {formatAppointmentDateDDMMYYYY(
                                apt.previousBookingDate || apt.rescheduledFromDate || ''
                              )}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <div>{apt.assignedCounterCode || '—'}</div>
                        <div className="text-[11px] text-neutral-500">{apt.assignedStaffName || 'Unassigned'}</div>
                      </td>
                      <td className="py-2.5 align-top text-right">
                        <div className="inline-flex items-center gap-1 flex-wrap justify-end">
                          <Button size="sm" variant="outline" onClick={() => setInspectTarget(apt)}>
                            Slip / Audit
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void handleDownloadSlip(apt.appointmentId)}
                            icon={<Download className="h-3 w-3" />}
                          >
                            PDF
                          </Button>
                          {canEdit && isCompletableStatus(apt.status) && (
                            <Button
                              size="sm"
                              variant="outline"
                              loading={Boolean(completingIds[apt.appointmentId])}
                              disabled={Boolean(completingIds[apt.appointmentId])}
                              onClick={() => void handleStatusChange(apt, 'Completed')}
                              icon={<CheckCircle2 className="h-3 w-3" />}
                              className="border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-700"
                            >
                              Mark Completed
                            </Button>
                          )}
                          {canEdit && apt.status !== 'Completed' && apt.status !== 'Cancelled' && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleOpenEditModal(apt)}
                                icon={<Edit3 className="h-3 w-3" />}
                              >
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setRescheduleTarget(apt);
                                  setRescheduleDate(apt.appointmentDate);
                                  setRescheduleSlot('');
                                  setRescheduleReason('');
                                  setRescheduleOverride(false);
                                  setReschedulePastOverride(false);
                                }}
                              >
                                Reschedule
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => void handleStatusChange(apt, 'Cancelled')}
                              >
                                Cancel
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal 1: Admin Create Appointment */}
      <Modal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Appointment (Admin / Counter Desk)"
        size="lg"
      >
        <form onSubmit={handleCreateAdminAppointment} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <MultiServiceSelector
                selectedServiceIds={createForm.serviceIds}
                onChange={(nextIds) =>
                  setCreateForm((prev) => ({
                    ...prev,
                    serviceIds: nextIds,
                  }))
                }
                services={activeServices}
                settings={settings}
                slotsData={createSlotsData}
                resolvePrice={resolveServicePrice}
              />
              {createHasAnnapurna && (
                <div className="mt-2">
                  <AnnapurnaBookingBundleCard
                    config={annapurnaBundleConfig}
                    totals={createAnnapurnaTotals}
                    familyMemberCount={createFamilyMembers}
                    onFamilyMemberCountChange={(count) => {
                      setCreateFamilyMembers(count);
                      setCreateForm((prev) => ({ ...prev, slotStartTime: '' }));
                    }}
                    selectedOptionalKeys={createOptionalKeys}
                    onToggleOptionalKey={(key) => {
                      setCreateOptionalKeys((prev) =>
                        prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
                      );
                      setCreateForm((prev) => ({ ...prev, slotStartTime: '' }));
                    }}
                    bundlePrice={(() => {
                      const annId = createForm.serviceIds.find((id) => {
                        const s = activeServices.find((x) => x.serviceId === id);
                        return isAnnapurnaServiceCandidate(s || { serviceId: id });
                      });
                      const annSvc = annId ? activeServices.find((x) => x.serviceId === annId) : undefined;
                      return annSvc ? resolveServicePrice(annSvc) : undefined;
                    })()}
                    compact
                  />
                </div>
              )}
              {createForm.serviceIds.length > 0 && (
                <div className="mt-2">
                  <FamilyMemberSlotPanel
                    familyMode={createFamilyMode}
                    onChangeMode={(mode) => {
                      setCreateFamilyMode(mode);
                      setCreateForm((prev) => ({ ...prev, slotStartTime: '' }));
                    }}
                    members={createFamilyMembersList}
                    onChangeMembers={(next) => {
                      setCreateFamilyMembersList(next);
                      setCreateForm((prev) => ({ ...prev, slotStartTime: '' }));
                    }}
                    primaryApplicantName={createForm.customerName}
                    primaryMobile={createForm.mobile}
                    primaryServiceIds={createForm.serviceIds}
                    availableServices={activeServices}
                    plan={createFamilyPlan}
                    compact
                  />
                </div>
              )}
            </div>
            <div>
              <label className="block font-semibold mb-1">Customer Full Name *</label>
              <CustomerNameAutocomplete
                value={createForm.customerName}
                linkedCustomerId={createForm.existingCustomerId}
                customers={customers}
                loadingCustomers={loadingCustomers}
                onChange={(val) =>
                  setCreateForm((prev) => ({
                    ...prev,
                    customerName: val,
                  }))
                }
                onSelectCustomer={(found) => {
                  const cleanMob = resolveCustomerMobile10(found);
                  const refNo = getCustRefNo(found);
                  const careOf = resolveCustomerFatherOrHusband(found);
                  setCreateForm((prev) => ({
                    ...prev,
                    customerName: String(found.fullName || found.name || '').trim(),
                    mobile: cleanMob || prev.mobile,
                    existingCustomerId: found.customerId || '',
                    referenceNumber: refNo || '',
                    fatherOrHusbandName:
                      careOf || (prev.existingCustomerId ? '' : prev.fatherOrHusbandName),
                  }));
                }}
                onClearLink={() =>
                  setCreateForm((prev) => ({
                    ...prev,
                    existingCustomerId: '',
                    referenceNumber: '',
                  }))
                }
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">10-Digit Mobile *</label>
              <input
                type="tel"
                required
                value={createForm.mobile}
                onChange={(e) =>
                  setCreateForm({
                    ...createForm,
                    mobile: e.target.value.replace(/\D/g, '').slice(0, 10),
                  })
                }
                className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Existing Customer ID (Optional)</label>
              <input
                type="text"
                list="erp-customer-ids"
                value={createForm.existingCustomerId}
                onChange={(e) => {
                  const cid = e.target.value;
                  const found = customers.find(
                    (c) => c.customerId.toUpperCase() === cid.trim().toUpperCase()
                  );
                  setCreateForm((prev) => ({
                    ...prev,
                    existingCustomerId: cid,
                    referenceNumber: found ? getCustRefNo(found) : prev.referenceNumber,
                    customerName:
                      found ? found.fullName || found.name || prev.customerName : prev.customerName,
                    fatherOrHusbandName: found
                      ? resolveCustomerFatherOrHusband(found) || prev.fatherOrHusbandName
                      : prev.fatherOrHusbandName,
                    mobile: found
                      ? resolveCustomerMobile10(found) || prev.mobile
                      : prev.mobile,
                  }));
                }}
                placeholder="MCC-2026-27-..."
                className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              />
              <datalist id="erp-customer-ids">
                {customers.slice(0, 100).map((c) => (
                  <option key={c.customerId} value={c.customerId}>
                    {c.fullName || c.name} ({resolveCustomerMobile10(c)}) · {getCustRefNo(c)}
                  </option>
                ))}
              </datalist>
            </div>
            <div>
              <label className="block font-semibold mb-1">Customer REF NO (Optional)</label>
              <input
                type="text"
                list="erp-customer-refs"
                value={createForm.referenceNumber}
                onChange={(e) => {
                  const ref = e.target.value;
                  const found = customers.find(
                    (c) => getCustRefNo(c).toUpperCase() === ref.trim().toUpperCase()
                  );
                  setCreateForm((prev) => ({
                    ...prev,
                    referenceNumber: ref,
                    existingCustomerId: found ? found.customerId : prev.existingCustomerId,
                    customerName:
                      found ? found.fullName || found.name || prev.customerName : prev.customerName,
                    fatherOrHusbandName: found
                      ? resolveCustomerFatherOrHusband(found) || prev.fatherOrHusbandName
                      : prev.fatherOrHusbandName,
                    mobile: found
                      ? resolveCustomerMobile10(found) || prev.mobile
                      : prev.mobile,
                  }));
                }}
                placeholder="MCR-2026-27-..."
                className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              />
              <datalist id="erp-customer-refs">
                {customers.slice(0, 100).map((c) => {
                  const refVal = getCustRefNo(c);
                  return (
                    <option key={refVal || c.customerId} value={refVal}>
                      {c.fullName || c.name} ({c.customerId})
                    </option>
                  );
                })}
              </datalist>
            </div>
            <div>
              <label className="block font-semibold mb-1">Father / Husband Name</label>
              <input
                type="text"
                value={createForm.fatherOrHusbandName}
                onChange={(e) =>
                  setCreateForm({ ...createForm, fatherOrHusbandName: e.target.value })
                }
                className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Appointment Date (IST) *</label>
              <input
                type="date"
                required
                value={createForm.appointmentDate}
                onChange={(e) =>
                  setCreateForm({ ...createForm, appointmentDate: e.target.value, slotStartTime: '' })
                }
                className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              />
            </div>
            <div className="sm:col-span-2 w-full space-y-2">
              <label className="block font-semibold">
                Slot Start Time (IST) *{' '}
                {createSelectionTotals.requiredUnits > 1 && (
                  <span className="font-mono font-normal text-[11px] text-[#0D2A6C] dark:text-blue-300">
                    — Reserves {createSelectionTotals.requiredUnits} consecutive × {createSelectionTotals.baseSlotMinutes}m slots ({createSelectionTotals.totalDurationMinutes} min)
                  </span>
                )}
              </label>
              {(() => {
                const getPeriod = (hhmm: string): 'Morning' | 'Afternoon' | 'Evening' => {
                  const [hStr, mStr] = String(hhmm || '').split(':');
                  const total = (Number(hStr) || 0) * 60 + (Number(mStr) || 0);
                  if (total < 12 * 60) return 'Morning';
                  if (total < 17 * 60) return 'Afternoon';
                  return 'Evening';
                };
                const allowCreatePastOverride =
                  canInternalOverride &&
                  (createForm.pastSlotOverride || (canCapacityOverride && createForm.capacityOverride));
                const allowCreateCapOverride = canCapacityOverride && createForm.capacityOverride;
                const allSlots = createSlotsData?.slots || [];
                const validateSlot = (slotStartTime: string) =>
                  createSlotsData
                    ? validateAppointmentSlotSelection({
                        dayInfo: createSlotsData,
                        slotStartTime,
                        requiredUnits: createSelectionTotals.requiredUnits,
                        requiredDurationMinutes: createSelectionTotals.totalDurationMinutes,
                        baseSlotMinutes: createSelectionTotals.baseSlotMinutes,
                        allowPastSlotOverride: allowCreatePastOverride,
                      })
                    : null;
                const availSlots = allSlots.filter((s) => {
                  const v = validateSlot(s.slotStartTime);
                  return v ? v.ok : s.status === 'AVAILABLE';
                });
                const firstAvail = availSlots[0] || null;
                const buckets: Record<'Morning' | 'Afternoon' | 'Evening', typeof allSlots> = {
                  Morning: [],
                  Afternoon: [],
                  Evening: [],
                };
                for (const sl of allSlots) {
                  buckets[getPeriod(sl.slotStartTime)].push(sl);
                }
                const effectiveFilter =
                  createSlotFilter !== 'ALL' && buckets[createSlotFilter].length === 0
                    ? 'ALL'
                    : createSlotFilter;
                const visibleSlots =
                  effectiveFilter === 'ALL' ? allSlots : buckets[effectiveFilter];
                const chosenSlot = createForm.slotStartTime
                  ? allSlots.find((s) => s.slotStartTime === createForm.slotStartTime) || null
                  : null;
                const summarySlot = chosenSlot || firstAvail;
                const summaryValidation = summarySlot ? validateSlot(summarySlot.slotStartTime) : null;
                const summaryAllocations = summarySlot
                  ? summaryValidation?.ok
                    ? summaryValidation.slotAllocations
                    : buildContiguousSlotAllocations({
                        startTime: summarySlot.slotStartTime,
                        totalUnits: createSelectionTotals.requiredUnits,
                        baseSlotMinutes: createSelectionTotals.baseSlotMinutes,
                        slots: allSlots,
                      })
                  : [];
                const summaryEndTime = summarySlot
                  ? summaryValidation?.ok
                    ? summaryValidation.bookingEndTime
                    : summarySlot.bookingEndTime || summarySlot.slotEndTime
                  : '';
                const summaryReservedChips = deriveReservedSlots(summaryAllocations);
                const isAutoAssigned =
                  !createForm.slotStartTime ||
                  Boolean(firstAvail && createForm.slotStartTime === firstAvail.slotStartTime);

                return (
                  <div className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F4F6FA]/60 dark:bg-[#070D1F]/60 p-2.5">
                    {/* Auto-Assign Next Available Slot Header Bar */}
                    <button
                      type="button"
                      disabled={!firstAvail}
                      onClick={() => {
                        if (!firstAvail) return;
                        setCreateForm((prev) => ({ ...prev, slotStartTime: firstAvail.slotStartTime }));
                      }}
                      className={`w-full flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md border text-left text-[11px] font-medium transition-colors ${
                        !firstAvail
                          ? 'bg-slate-100 dark:bg-slate-900 text-slate-400 border-slate-200 dark:border-slate-800 cursor-not-allowed'
                          : isAutoAssigned
                            ? 'bg-[#0D2A6C] text-white border-[#0D2A6C] cursor-pointer'
                            : 'bg-white dark:bg-[#0B132B] text-[#0B132B] dark:text-slate-100 border-slate-200 dark:border-neutral-700 hover:border-[#0D2A6C] cursor-pointer'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <Sparkles className="w-3.5 h-3.5 shrink-0" />
                        Auto-Assign Next Available Slot
                      </span>
                      <span className="font-mono text-[10px] opacity-90">
                        {firstAvail
                          ? `${formatSlotRange12h(
                              firstAvail.slotStartTime,
                              firstAvail.bookingEndTime || firstAvail.slotEndTime
                            )} (${createSelectionTotals.requiredUnits} slot${createSelectionTotals.requiredUnits === 1 ? '' : 's'})`
                          : createSlotsData
                            ? 'No open window'
                            : 'Loading slots...'}
                      </span>
                    </button>

                    {/* Filter Pills */}
                    {allSlots.length > 0 && (
                      <div
                        className="flex flex-wrap items-center gap-1.5"
                        role="tablist"
                        aria-label="Filter appointment slots by time of day"
                      >
                        {(['ALL', 'Morning', 'Afternoon', 'Evening'] as const).map((period) => {
                          const bucket = period === 'ALL' ? allSlots : buckets[period];
                          const openCnt = bucket.filter((s) => {
                            const v = validateSlot(s.slotStartTime);
                            return v ? v.ok : s.status === 'AVAILABLE';
                          }).length;
                          const isEmpty = period !== 'ALL' && bucket.length === 0;
                          const isActive = effectiveFilter === period;
                          const label = period === 'ALL' ? 'All' : period;
                          return (
                            <button
                              key={period}
                              type="button"
                              role="tab"
                              aria-selected={isActive}
                              disabled={isEmpty}
                              onClick={() => {
                                if (!isEmpty) setCreateSlotFilter(period);
                              }}
                              className={`h-7 px-2.5 rounded border text-[10px] font-medium whitespace-nowrap transition-colors ${
                                isEmpty
                                  ? 'bg-slate-50 dark:bg-[#0B132B] text-slate-400 border-slate-200 dark:border-slate-800 cursor-not-allowed'
                                  : isActive
                                    ? 'bg-[#0D2A6C]/10 dark:bg-blue-900/40 text-[#0D2A6C] dark:text-blue-200 border-[#0D2A6C] cursor-pointer'
                                    : 'bg-white dark:bg-[#070D1F] text-neutral-600 dark:text-neutral-300 border-slate-200 dark:border-slate-700 hover:border-slate-400 cursor-pointer'
                              }`}
                            >
                              {label} ({openCnt}/{bucket.length})
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Responsive 15-min IST Slot Cards Grid */}
                    {visibleSlots.length > 0 ? (
                      <div
                        role="group"
                        aria-label="Available appointment time slots"
                        className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2"
                      >
                        {visibleSlots.map((slot) => {
                          const cap = Math.max(1, Number(slot.maxCustomersPerSlot ?? 1) || 1);
                          const booked = Math.max(0, Number(slot.bookedCount ?? 0) || 0);
                          const rawStatus = slot.baseSlotStatus ?? slot.status;
                          const slotValidation = validateSlot(slot.slotStartTime);
                          const isAvailable = slotValidation ? slotValidation.ok : slot.status === 'AVAILABLE';
                          const isBlockedBySpan = !isAvailable && rawStatus === 'AVAILABLE';
                          const isPastRaw = rawStatus === 'PAST';
                          const isFull = rawStatus === 'BOOKED' || booked >= cap || isBlockedBySpan;
                          const canOverridePastSlot =
                            allowCreatePastOverride && isPastRaw && !createSlotsData?.isClosed && createSlotsData?.isWorkingDay !== false;
                          const canOverrideFullSlot =
                            allowCreateCapOverride && isFull && !createSlotsData?.isClosed && createSlotsData?.isWorkingDay !== false;
                          const canOverrideSlot = canOverridePastSlot || canOverrideFullSlot;
                          const canPick = isAvailable || canOverrideSlot;
                          const isSelected = createForm.slotStartTime === slot.slotStartTime;
                          const isInSelectedWindow =
                            summaryReservedChips.length > 1 &&
                            !isSelected &&
                            summaryReservedChips.includes(slot.slotStartTime);
                          const rangeLabel =
                            createSelectionTotals.requiredUnits > 1
                              ? formatSlotRange12h(
                                  slot.slotStartTime,
                                  slotValidation?.ok
                                    ? slotValidation.bookingEndTime
                                    : slot.bookingEndTime || slot.slotEndTime
                                )
                              : slot.label;
                          const isBlockedSlot = Boolean(
                            slot.isBlocked || slot.availabilityReason === 'BLOCKED'
                          );
                          const capLabel = isAvailable
                            ? createSelectionTotals.requiredUnits > 1
                              ? `${createSelectionTotals.requiredUnits} slots open`
                              : `${booked}/${cap} available`
                            : isBlockedSlot
                              ? 'Blocked'
                              : rawStatus === 'CLOSED'
                                ? 'Closed'
                                : rawStatus === 'PAST'
                                  ? 'Past'
                                  : isBlockedBySpan
                                    ? `Need ${createSelectionTotals.requiredUnits} free`
                                    : `${booked}/${cap} full`;

                          return (
                            <button
                              key={slot.slotStartTime}
                              type="button"
                              disabled={!canPick}
                              aria-pressed={isSelected}
                              title={
                                isAvailable
                                  ? `${rangeLabel} IST (${createSelectionTotals.requiredUnits} slot${createSelectionTotals.requiredUnits === 1 ? '' : 's'})`
                                  : slotValidation && !slotValidation.ok
                                    ? slotValidation.message
                                    : slot.unavailableReason || `${slot.label} (${capLabel})`
                              }
                              onClick={() =>
                                setCreateForm((prev) => ({
                                  ...prev,
                                  slotStartTime: slot.slotStartTime,
                                }))
                              }
                              className={`p-2 rounded-md border text-left transition-colors ${
                                isSelected
                                  ? 'bg-[#0D2A6C] text-white border-[#0D2A6C] ring-1 ring-[#0D2A6C]/30 cursor-pointer'
                                  : isInSelectedWindow
                                    ? 'bg-[#0D2A6C]/10 dark:bg-blue-950/40 text-[#0D2A6C] dark:text-blue-200 border-[#0D2A6C]/40'
                                    : isAvailable
                                      ? 'bg-white dark:bg-[#070D1F] border-slate-200 dark:border-slate-700 hover:border-[#0D2A6C] hover:bg-[#0D2A6C]/5 cursor-pointer'
                                      : canOverrideSlot
                                        ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100 cursor-pointer'
                                        : 'bg-slate-100 dark:bg-[#0B132B] border-slate-200 dark:border-slate-800 text-slate-400 cursor-not-allowed opacity-80'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-mono font-semibold text-[10px] leading-tight">
                                  {createSelectionTotals.requiredUnits > 1
                                    ? formatTime12h(slot.slotStartTime)
                                    : slot.label}
                                </span>
                                {!isAvailable && (
                                  <Lock className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
                                )}
                              </div>
                              <div
                                className={`text-[10px] font-mono leading-tight ${
                                  isSelected
                                    ? 'text-blue-100'
                                    : isInSelectedWindow
                                      ? 'text-[#0D2A6C] dark:text-blue-300'
                                      : isAvailable
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : canOverrideSlot
                                          ? 'text-amber-800 dark:text-amber-300'
                                          : 'text-slate-400'
                                }`}
                              >
                                {isInSelectedWindow ? 'Reserved (part)' : capLabel}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="px-2.5 py-2 rounded bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 text-[11px] text-neutral-500">
                        {createSlotsData ? 'No slots generated for this date.' : 'Loading available slots...'}
                      </div>
                    )}

                    {/* Bottom Summary Strip */}
                    {summarySlot && (
                      <div
                        className={`px-2.5 py-2 rounded border text-[11px] space-y-1.5 ${
                          summaryValidation && !summaryValidation.ok && !allowCreateCapOverride
                            ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
                            : 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span>
                            {isAutoAssigned ? 'Auto-assigned' : 'Selected'}:{' '}
                            <span className="font-mono font-semibold">{createForm.appointmentDate}</span>
                            {' · '}
                            <span className="font-mono font-semibold">
                              {formatSlotRange12h(summarySlot.slotStartTime, summaryEndTime)} IST
                            </span>
                            {' · '}
                            <span className="font-mono">
                              {createSelectionTotals.requiredUnits} × {createSelectionTotals.baseSlotMinutes}m slots
                              {' · '}
                              {createSelectionTotals.totalDurationMinutes} min
                              {' · '}
                              {formatINR(createSelectionTotals.totalFee)}
                              {summaryValidation?.ok && summaryValidation.usedPastSlotOverride
                                ? ' (Admin Override / Past Slot)'
                                : summaryValidation && !summaryValidation.ok && allowCreateCapOverride
                                  ? ' (Capacity Override)'
                                  : ''}
                            </span>
                          </span>
                        </div>
                        {summaryReservedChips.length > 1 && (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[10px] font-semibold opacity-80">Reserved slots:</span>
                            {summaryReservedChips.map((chip) => (
                              <span
                                key={chip}
                                className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-[#070D1F] border border-current/20 font-mono text-[10px]"
                              >
                                {formatTime12h(chip)}
                              </span>
                            ))}
                          </div>
                        )}
                        {summaryValidation && !summaryValidation.ok && !allowCreateCapOverride && (
                          <div className="text-[10px] font-medium">{summaryValidation.message}</div>
                        )}
                      </div>
                    )}

                    {/* Manual off-schedule time picker when override is enabled */}
                    {(allowCreateCapOverride || allowCreatePastOverride) && (
                      <div className="pt-1 border-t border-amber-200 dark:border-amber-800/60">
                        <span className="block text-[10px] font-semibold text-amber-900 dark:text-amber-200 mb-1">
                          Custom Override Time (Optional)
                        </span>
                        <AmPmTimePicker
                          value24={createForm.slotStartTime || '09:30'}
                          onChange24={(next) => setCreateForm({ ...createForm, slotStartTime: next })}
                          showPreview={false}
                        />
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
            <div>
              <label className="block font-semibold mb-1">Assign Counter</label>
              <select
                value={createForm.assignedCounterCode}
                onChange={(e) =>
                  setCreateForm({ ...createForm, assignedCounterCode: e.target.value })
                }
                className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              >
                <option value="">Unassigned</option>
                {allowedCounters.map((c) => (
                  <option key={c.counterCode} value={c.counterCode}>
                    {c.counterCode} — {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">Assign Staff</label>
              <select
                value={createForm.assignedStaffId}
                onChange={(e) => setCreateForm({ ...createForm, assignedStaffId: e.target.value })}
                className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              >
                <option value="">Unassigned</option>
                {(listData?.staffDirectory || []).map((u) => (
                  <option key={u.userId} value={u.userId}>
                    {u.fullName} ({u.role})
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">Reference / Remarks</label>
              <input
                type="text"
                value={createForm.remarks}
                onChange={(e) => setCreateForm({ ...createForm, remarks: e.target.value })}
                placeholder="Notes or application reference"
                className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              />
            </div>
          </div>

          {canInternalOverride && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2">
              <label className="flex items-center gap-2 font-semibold text-amber-950 dark:text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createForm.pastSlotOverride}
                  onChange={(e) =>
                    setCreateForm({
                      ...createForm,
                      pastSlotOverride: e.target.checked,
                    })
                  }
                />
                <ShieldAlert className="h-4 w-4" />
                Past-Slot Override (Admin Override / Past Slot · Audit Logged)
              </label>
              {canCapacityOverride && (
                <label className="flex items-center gap-2 font-semibold text-amber-950 dark:text-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createForm.capacityOverride}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        capacityOverride: e.target.checked,
                        slotStartTime:
                          e.target.checked && !createForm.slotStartTime
                            ? '09:30'
                            : createForm.slotStartTime,
                      })
                    }
                  />
                  <Lock className="h-4 w-4" />
                  Admin Capacity Override (Full Slots / Daily Cap · Audit Logged)
                </label>
              )}
              {(createForm.pastSlotOverride || (canCapacityOverride && createForm.capacityOverride)) && (
                <input
                  type="text"
                  required
                  value={createForm.overrideReason}
                  onChange={(e) => setCreateForm({ ...createForm, overrideReason: e.target.value })}
                  placeholder="Mandatory override justification reason (min 5 characters)..."
                  className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-amber-300 dark:border-amber-700 rounded-md"
                />
              )}
            </div>
          )}

          <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 text-[11px] text-neutral-800 dark:text-slate-200">
            <span className="font-semibold">Important Notice:</span> {MANDATORY_EARLY_ARRIVAL_NOTICE}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                clearFormDraft(createDraftKey);
                setCreateOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={creating}>
              Confirm Booking
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal 1B: Edit Appointment */}
      <Modal
        isOpen={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Edit Appointment — ${editTarget?.appointmentId || ''} (${editTarget?.tokenNumber || ''})`}
        size="lg"
      >
        {editTarget && (
          <form onSubmit={handleSaveEditAppointment} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <MultiServiceSelector
                  selectedServiceIds={editForm.serviceIds}
                  onChange={(nextIds) =>
                    setEditForm((prev) => ({
                      ...prev,
                      serviceIds: nextIds,
                    }))
                  }
                  services={activeServices}
                  settings={settings}
                  slotsData={editSlotsData}
                  resolvePrice={resolveServicePrice}
                />
                {editHasAnnapurna && (
                  <div className="mt-2">
                    <AnnapurnaBookingBundleCard
                      config={annapurnaBundleConfig}
                      totals={editAnnapurnaTotals}
                      familyMemberCount={editFamilyMembers}
                      onFamilyMemberCountChange={(count) => {
                        setEditFamilyMembers(count);
                        setEditForm((prev) => ({ ...prev, slotStartTime: '' }));
                      }}
                      selectedOptionalKeys={editOptionalKeys}
                      onToggleOptionalKey={(key) => {
                        setEditOptionalKeys((prev) =>
                          prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
                        );
                        setEditForm((prev) => ({ ...prev, slotStartTime: '' }));
                      }}
                      bundlePrice={(() => {
                        const annId = editForm.serviceIds.find((id) => {
                          const s = activeServices.find((x) => x.serviceId === id);
                          return isAnnapurnaServiceCandidate(s || { serviceId: id });
                        });
                        const annSvc = annId ? activeServices.find((x) => x.serviceId === annId) : undefined;
                        return annSvc ? resolveServicePrice(annSvc) : undefined;
                      })()}
                      compact
                    />
                  </div>
                )}
              </div>
              <div>
                <label className="block font-semibold mb-1">Customer Full Name *</label>
                <CustomerNameAutocomplete
                  value={editForm.customerName}
                  linkedCustomerId={editForm.existingCustomerId}
                  customers={customers}
                  loadingCustomers={loadingCustomers}
                  onChange={(val) => setEditForm((prev) => ({ ...prev, customerName: val }))}
                  onSelectCustomer={(found) => {
                    const cleanMob = resolveCustomerMobile10(found);
                    const refNo = getCustRefNo(found);
                    const careOf = resolveCustomerFatherOrHusband(found);
                    setEditForm((prev) => ({
                      ...prev,
                      customerName: String(found.fullName || found.name || '').trim(),
                      mobile: cleanMob || prev.mobile,
                      existingCustomerId: found.customerId || '',
                      referenceNumber: refNo || '',
                      fatherOrHusbandName:
                        careOf || (prev.existingCustomerId ? '' : prev.fatherOrHusbandName),
                    }));
                  }}
                  onClearLink={() =>
                    setEditForm((prev) => ({
                      ...prev,
                      existingCustomerId: '',
                      referenceNumber: '',
                    }))
                  }
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">10-Digit Mobile *</label>
                <input
                  type="tel"
                  required
                  value={editForm.mobile}
                  onChange={(e) =>
                    setEditForm({
                      ...editForm,
                      mobile: e.target.value.replace(/\D/g, '').slice(0, 10),
                    })
                  }
                  className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Existing Customer ID</label>
                <input
                  type="text"
                  list="erp-customer-ids"
                  value={editForm.existingCustomerId}
                  onChange={(e) => {
                    const cid = e.target.value;
                    const found = customers.find(
                      (c) => c.customerId.toUpperCase() === cid.trim().toUpperCase()
                    );
                    setEditForm((prev) => ({
                      ...prev,
                      existingCustomerId: cid,
                      referenceNumber: found ? getCustRefNo(found) : prev.referenceNumber,
                      customerName: found
                        ? found.fullName || found.name || prev.customerName
                        : prev.customerName,
                      fatherOrHusbandName: found
                        ? resolveCustomerFatherOrHusband(found) || prev.fatherOrHusbandName
                        : prev.fatherOrHusbandName,
                      mobile: found
                        ? resolveCustomerMobile10(found) || prev.mobile
                        : prev.mobile,
                    }));
                  }}
                  placeholder="MCC-2026-27-..."
                  className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Customer REF NO</label>
                <input
                  type="text"
                  list="erp-customer-refs"
                  value={editForm.referenceNumber}
                  onChange={(e) => {
                    const ref = e.target.value;
                    const found = customers.find(
                      (c) => getCustRefNo(c).toUpperCase() === ref.trim().toUpperCase()
                    );
                    setEditForm((prev) => ({
                      ...prev,
                      referenceNumber: ref,
                      existingCustomerId: found ? found.customerId : prev.existingCustomerId,
                      customerName: found
                        ? found.fullName || found.name || prev.customerName
                        : prev.customerName,
                      fatherOrHusbandName: found
                        ? resolveCustomerFatherOrHusband(found) || prev.fatherOrHusbandName
                        : prev.fatherOrHusbandName,
                      mobile: found
                        ? resolveCustomerMobile10(found) || prev.mobile
                        : prev.mobile,
                    }));
                  }}
                  placeholder="MCR-2026-27-..."
                  className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Father / Husband Name</label>
                <input
                  type="text"
                  value={editForm.fatherOrHusbandName}
                  onChange={(e) =>
                    setEditForm({ ...editForm, fatherOrHusbandName: e.target.value })
                  }
                  className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Appointment Date (DD-MM-YYYY: {formatAppointmentDateDDMMYYYY(editForm.appointmentDate)}) *</label>
                <input
                  type="date"
                  required
                  value={editForm.appointmentDate}
                  onChange={(e) =>
                    setEditForm({ ...editForm, appointmentDate: e.target.value, slotStartTime: '' })
                  }
                  className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  Appointment Time (IST) *{' '}
                  {editSelectionTotals.requiredUnits > 1 && (
                    <span className="font-mono font-normal text-[10px] text-[#0D2A6C] dark:text-blue-300">
                      ({editSelectionTotals.requiredUnits} slots · {editSelectionTotals.totalDurationMinutes}m)
                    </span>
                  )}
                </label>
                {(() => {
                  const allEditSlots = editSlotsData?.slots || [];
                  const reqUnits = editSelectionTotals.requiredUnits;
                  const reqDur = editSelectionTotals.totalDurationMinutes;
                  const baseMin = editSelectionTotals.baseSlotMinutes;
                  const allowEditPastOverride =
                    canInternalOverride &&
                    (editForm.pastSlotOverride || (canCapacityOverride && editForm.capacityOverride));
                  const allowEditCapOverride = canCapacityOverride && editForm.capacityOverride;
                  const evalEditSlot = (slotStart: string) =>
                    editSlotsData
                      ? validateAppointmentSlotSelection({
                          dayInfo: editSlotsData,
                          slotStartTime: slotStart,
                          requiredUnits: reqUnits,
                          requiredDurationMinutes: reqDur,
                          baseSlotMinutes: baseMin,
                          allowPastSlotOverride: allowEditPastOverride,
                        })
                      : null;

                  const selectedValidation = editForm.slotStartTime
                    ? evalEditSlot(editForm.slotStartTime)
                    : null;
                  const selectedAllocations = editForm.slotStartTime
                    ? selectedValidation?.ok
                      ? selectedValidation.slotAllocations
                      : buildContiguousSlotAllocations({
                          startTime: editForm.slotStartTime,
                          totalUnits: reqUnits,
                          baseSlotMinutes: baseMin,
                          slots: allEditSlots,
                        })
                    : [];
                  const selectedChips = deriveReservedSlots(selectedAllocations);
                  const selectedEndTime = editForm.slotStartTime
                    ? selectedValidation?.ok
                      ? selectedValidation.bookingEndTime
                      : allEditSlots.find((s) => s.slotStartTime === editForm.slotStartTime)
                          ?.bookingEndTime ||
                        editTarget.slotEndTime
                    : '';
                  const hasWindowError = Boolean(
                    editForm.slotStartTime &&
                      selectedValidation &&
                      !selectedValidation.ok &&
                      !allowEditCapOverride
                  );

                  return (
                    <div className="space-y-1.5">
                      <select
                        required
                        value={editForm.slotStartTime}
                        onChange={(e) => setEditForm({ ...editForm, slotStartTime: e.target.value })}
                        className={`w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border rounded-md ${
                          hasWindowError
                            ? 'border-red-400 dark:border-red-700'
                            : 'border-slate-300 dark:border-neutral-700'
                        }`}
                      >
                        <option value="">Select slot...</option>
                        {allEditSlots.map((s) => {
                          const v = evalEditSlot(s.slotStartTime);
                          const isCurrent =
                            editForm.appointmentDate === editTarget.appointmentDate &&
                            s.slotStartTime === editTarget.slotStartTime;
                          const isOpen = v ? v.ok : s.status === 'AVAILABLE';
                          const endForLabel = v?.ok ? v.bookingEndTime : s.bookingEndTime || s.slotEndTime;
                          const rangeText = formatSlotRange12h(s.slotStartTime, endForLabel);
                          const disabled = !isOpen && !allowEditCapOverride;
                          const suffix = isOpen
                            ? `${reqUnits > 1 ? ` · ${reqUnits} slots` : ''}${isCurrent ? ' · Current' : ''}${v?.ok && v.usedPastSlotOverride ? ' · Past Override' : ''}`
                            : ` · Unavailable${v && !v.ok ? ` (${v.code === 'SLOT_FULL' ? 'Overlap/Full' : v.code === 'CONTIGUOUS_UNAVAILABLE' ? 'Break/Closing' : v.code === 'SLOT_PAST' ? 'Past' : 'Closed'})` : ''}`;
                          return (
                            <option
                              key={s.slotStartTime}
                              value={s.slotStartTime}
                              disabled={disabled}
                            >
                              {formatTimeIST(s.slotStartTime)} ({rangeText}{suffix})
                            </option>
                          );
                        })}
                        {allEditSlots.length === 0 &&
                          editForm.appointmentDate === editTarget.appointmentDate &&
                          editTarget.slotStartTime && (
                            <option value={editTarget.slotStartTime}>
                              {formatTimeIST(editTarget.slotStartTime)} (
                              {formatSlotRange12h(
                                editTarget.slotStartTime,
                                editTarget.slotEndTime
                              )}{' '}
                              · Current)
                            </option>
                          )}
                      </select>

                      {editForm.slotStartTime && (
                        <div
                          className={`p-2 rounded border text-[11px] space-y-1 ${
                            hasWindowError
                              ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
                              : 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1 font-mono font-semibold">
                            <span>
                              {selectedEndTime
                                ? `${formatSlotRange12h(editForm.slotStartTime, selectedEndTime)} IST`
                                : formatTimeIST(editForm.slotStartTime)}
                            </span>
                            <span className="font-normal">
                              {reqUnits} × {baseMin}m slot{reqUnits === 1 ? '' : 's'} · {reqDur}m ·{' '}
                              {formatINR(editSelectionTotals.totalFee)}
                            </span>
                          </div>
                          {selectedChips.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="text-[10px] font-semibold opacity-80">
                                Reserved:
                              </span>
                              {selectedChips.map((chip) => (
                                <span
                                  key={chip}
                                  className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-[#070D1F] border border-current/20 font-mono text-[10px]"
                                >
                                  {formatTime12h(chip)}
                                </span>
                              ))}
                            </div>
                          )}
                          {hasWindowError && selectedValidation && !selectedValidation.ok && (
                            <div className="text-[10px] font-medium">
                              {selectedValidation.message}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
              <div>
                <label className="block font-semibold mb-1">Counter Desk</label>
                <select
                  value={editForm.assignedCounterCode}
                  onChange={(e) =>
                    setEditForm({ ...editForm, assignedCounterCode: e.target.value })
                  }
                  className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                >
                  <option value="">Unassigned</option>
                  {allowedCounters.map((c) => (
                    <option key={c.counterCode} value={c.counterCode}>
                      {c.counterCode} — {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Staff Operator</label>
                <select
                  value={editForm.assignedStaffId}
                  onChange={(e) => setEditForm({ ...editForm, assignedStaffId: e.target.value })}
                  className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                >
                  <option value="">Unassigned</option>
                  {(listData?.staffDirectory || []).map((u) => (
                    <option key={u.userId} value={u.userId}>
                      {u.fullName} ({u.role})
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">Remarks</label>
                <input
                  type="text"
                  value={editForm.remarks}
                  onChange={(e) => setEditForm({ ...editForm, remarks: e.target.value })}
                  className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">Edit Audit Reason (Optional)</label>
                <input
                  type="text"
                  value={editForm.reason}
                  onChange={(e) => setEditForm({ ...editForm, reason: e.target.value })}
                  placeholder="Why was this appointment updated?"
                  className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
                />
              </div>
              {canInternalOverride && (
                <div className="sm:col-span-2 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2">
                  <label className="flex items-center gap-2 font-semibold text-amber-950 dark:text-amber-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editForm.pastSlotOverride}
                      onChange={(e) =>
                        setEditForm({ ...editForm, pastSlotOverride: e.target.checked })
                      }
                    />
                    <ShieldAlert className="h-4 w-4" />
                    Past-Slot Override (Admin Override / Past Slot · Audit Logged)
                  </label>
                  {canCapacityOverride && (
                    <label className="flex items-center gap-2 font-semibold text-amber-950 dark:text-amber-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editForm.capacityOverride}
                        onChange={(e) =>
                          setEditForm({ ...editForm, capacityOverride: e.target.checked })
                        }
                      />
                      <Lock className="h-4 w-4" />
                      Admin Capacity Override (Full Slots / Daily Cap · Audit Logged)
                    </label>
                  )}
                  {(editForm.pastSlotOverride || (canCapacityOverride && editForm.capacityOverride)) && (
                    <input
                      type="text"
                      required
                      value={editForm.overrideReason}
                      onChange={(e) => setEditForm({ ...editForm, overrideReason: e.target.value })}
                      placeholder="Mandatory override justification reason (min 5 characters)..."
                      className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-amber-300 dark:border-amber-700 rounded-md"
                    />
                  )}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setEditTarget(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={savingEdit}
                disabled={Boolean(
                  editSlotsData &&
                    editForm.slotStartTime &&
                    !(canCapacityOverride && editForm.capacityOverride) &&
                    !validateAppointmentSlotSelection({
                      dayInfo: editSlotsData,
                      slotStartTime: editForm.slotStartTime,
                      requiredUnits: editSelectionTotals.requiredUnits,
                      requiredDurationMinutes: editSelectionTotals.totalDurationMinutes,
                      baseSlotMinutes: editSelectionTotals.baseSlotMinutes,
                      allowPastSlotOverride: canInternalOverride && editForm.pastSlotOverride,
                    }).ok
                )}
              >
                Save Changes
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal 2: Share Public Booking Link & WhatsApp QR Poster */}
      <Modal
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        title="Public Online Booking URL & WhatsApp QR Code"
        size="md"
      >
        <div className="space-y-4 text-xs text-center">
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#070D1F] inline-block">
            {publicQrUrl ? (
              <img src={publicQrUrl} alt="Public Booking QR" className="h-52 w-52 mx-auto" />
            ) : (
              <div className="h-52 w-52 flex items-center justify-center text-neutral-400">
                Generating QR...
              </div>
            )}
            <div className="mt-2 font-bold text-sm text-[#0B132B] dark:text-white">
              {companyProfile?.companyName || 'MUN COMPUTER'}
            </div>
            <div className="text-[11px] text-neutral-500">
              Scan to Book Appointment · Instant Queue Token
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={publicBookingUrl}
              className="flex-1 h-9 px-3 font-mono text-xs bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded-md"
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(publicBookingUrl);
                onShowToast('success', 'Copied Link', publicBookingUrl);
              }}
              icon={<Copy className="h-3.5 w-3.5" />}
            >
              Copy
            </Button>
            <a
              href={publicBookingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#0B132B] text-white hover:bg-neutral-800 dark:bg-[#0D2A6C] dark:text-white dark:hover:bg-neutral-200 transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open
            </a>
          </div>
          {publicQrUrl && (
            <div className="flex justify-center gap-2">
              <a
                href={publicQrUrl}
                download="MUN_COMPUTER_Appointment_QR.png"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md border border-slate-300 hover:bg-[#F4F6FA]"
              >
                <Download className="h-3.5 w-3.5" />
                Download QR Image (PNG)
              </a>
            </div>
          )}
        </div>
      </Modal>

      {/* Modal 3: Reschedule */}
      <Modal
        isOpen={Boolean(rescheduleTarget)}
        onClose={() => setRescheduleTarget(null)}
        title={`Reschedule ${rescheduleTarget?.appointmentId || ''}`}
        size="md"
      >
        <form onSubmit={handleConfirmReschedule} className="space-y-4 text-xs">
          <div>
            <label className="block font-semibold mb-1">New Appointment Date (IST) *</label>
            <input
              type="date"
              required
              value={rescheduleDate}
              onChange={(e) => {
                setRescheduleDate(e.target.value);
                setRescheduleSlot('');
              }}
              className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
            />
          </div>
          <div>
            <label className="block font-semibold mb-1">New Slot Start Time (IST) *</label>
            {rescheduleOverride ? (
              <AmPmTimePicker
                value24={rescheduleSlot || '09:30'}
                onChange24={(next) => setRescheduleSlot(next)}
                showPreview={false}
              />
            ) : (
              <select
                required
                value={rescheduleSlot}
                onChange={(e) => setRescheduleSlot(e.target.value)}
                className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              >
                <option value="">Select available slot...</option>
                {(rescheduleSlots?.slots || []).map((s) => {
                  const reqUnits = Math.max(1, Number(s.requiredUnits || rescheduleSlots?.requiredUnits || 1));
                  const rangeLabel =
                    reqUnits > 1
                      ? `${formatSlotRange12h(s.slotStartTime, s.bookingEndTime || s.slotEndTime)} · ${reqUnits} slots`
                      : s.label;
                  const rawStatus = s.baseSlotStatus ?? s.status;
                  const isPastSlot = rawStatus === 'PAST';
                  const allowedByPastOverride =
                    isPastSlot && canInternalOverride && reschedulePastOverride;
                  return (
                    <option
                      key={s.slotStartTime}
                      value={s.slotStartTime}
                      disabled={s.status !== 'AVAILABLE' && !allowedByPastOverride}
                    >
                      {formatTimeIST(s.slotStartTime)} ({rangeLabel}
                      {allowedByPastOverride
                        ? ' · Past Override'
                        : s.status !== 'AVAILABLE'
                          ? ' · Unavailable'
                          : ''}
                      )
                    </option>
                  );
                })}
              </select>
            )}
          </div>
          <div>
            <label className="block font-semibold mb-1">Reschedule Reason *</label>
            <input
              type="text"
              required
              value={rescheduleReason}
              onChange={(e) => setRescheduleReason(e.target.value)}
              placeholder="Customer requested reschedule / counter unavailability..."
              className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
            />
          </div>
          {canInternalOverride && (
            <label className="flex items-center gap-2 font-medium cursor-pointer text-amber-900 dark:text-amber-300">
              <input
                type="checkbox"
                checked={reschedulePastOverride}
                onChange={(e) => setReschedulePastOverride(e.target.checked)}
              />
              Past-Slot Override (Admin Override / Past Slot)
            </label>
          )}
          {canCapacityOverride && (
            <label className="flex items-center gap-2 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={rescheduleOverride}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setRescheduleOverride(checked);
                  if (checked && !rescheduleSlot) {
                    setRescheduleSlot(rescheduleTarget?.slotStartTime || '09:30');
                  }
                }}
              />
              Admin Capacity Override
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setRescheduleTarget(null)}>
              Close
            </Button>
            <Button type="submit" variant="primary" loading={rescheduling}>
              Confirm Reschedule
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal 4: Assign Staff / Counter */}
      <Modal
        isOpen={Boolean(assignTarget)}
        onClose={() => setAssignTarget(null)}
        title={`Assign Counter / Staff — ${assignTarget?.appointmentId || ''}`}
        size="sm"
      >
        <form onSubmit={handleConfirmAssign} className="space-y-4 text-xs">
          <div>
            <label className="block font-semibold mb-1">Counter Desk</label>
            <select
              value={assignCounterCode}
              onChange={(e) => setAssignCounterCode(e.target.value)}
              className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
            >
              <option value="">Unassigned</option>
              {allowedCounters.map((c) => (
                <option key={c.counterCode} value={c.counterCode}>
                  {c.counterCode} — {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1">Operator / Staff</label>
            <select
              value={assignStaffId}
              onChange={(e) => setAssignStaffId(e.target.value)}
              className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
            >
              <option value="">Unassigned</option>
              {(listData?.staffDirectory || []).map((u) => (
                <option key={u.userId} value={u.userId}>
                  {u.fullName} ({u.role})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1">Assignment Note</label>
            <input
              type="text"
              value={assignNotes}
              onChange={(e) => setAssignNotes(e.target.value)}
              className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAssignTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={assigning}>
              Save Assignment
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal 5: Cancel Reason */}
      <Modal
        isOpen={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title={`Cancel Appointment ${cancelTarget?.appointmentId || ''}`}
        size="sm"
      >
        <form onSubmit={handleConfirmCancel} className="space-y-4 text-xs">
          <div className="p-3 rounded bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              Cancelling frees the {formatTimeIST(cancelTarget?.slotStartTime)} slot and restores daily capacity while retaining full audit history.
            </span>
          </div>
          <div>
            <label className="block font-semibold mb-1">Cancellation Reason *</label>
            <input
              type="text"
              required
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Customer requested cancellation..."
              className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setCancelTarget(null)}>
              Keep Booking
            </Button>
            <Button type="submit" variant="danger" loading={cancelling}>
              Confirm Cancel
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal 6: Inspect Slip & Audit Trail */}
      <Modal
        isOpen={Boolean(inspectTarget)}
        onClose={() => setInspectTarget(null)}
        title={`Appointment Slip & Audit — ${inspectTarget?.appointmentId || ''}`}
        size="lg"
      >
        {inspectTarget && (() => {
          const inspectDocs = resolveAppointmentRequiredDocuments({
            snapshot: inspectTarget.requiredDocuments,
            serviceRefs: synthesizeAppointmentServiceItems(inspectTarget).map((i) => ({
              serviceId: i.serviceId,
              serviceCode: i.serviceCode,
              name: i.serviceName,
            })),
            servicesCatalog: activeServices,
            includeAnnapurnaDocs:
              Array.isArray(inspectTarget.appliedServices) &&
              inspectTarget.appliedServices.length > 0,
          });
          const summaryMessage = buildAppointmentSummaryMessage({
            appointmentId: inspectTarget.appointmentId,
            tokenNumber: inspectTarget.tokenNumber,
            customerName: inspectTarget.customerName,
            serviceName: inspectTarget.serviceName,
            serviceNames: synthesizeAppointmentServiceItems(inspectTarget)
              .map((i) => i.serviceName)
              .filter(Boolean),
            appointmentDateDisplay: formatAppointmentDateDDMMYYYY(inspectTarget.appointmentDate),
            slotLabel: inspectTarget.slotEndTime
              ? formatSlotRange12h(inspectTarget.slotStartTime, inspectTarget.slotEndTime)
              : formatTimeIST(inspectTarget.slotStartTime),
            totalFee: Number(inspectTarget.totalFee ?? inspectTarget.estimatedCharge ?? 0),
            requiredDocuments: inspectDocs,
            companyName: companyProfile?.companyName,
            companyPhone: companyProfile?.mobile,
          });
          const cleanMobile = String(inspectTarget.mobile || '').replace(/\D/g, '').slice(-10);
          const waHref =
            cleanMobile.length === 10
              ? `https://wa.me/91${cleanMobile}?text=${encodeURIComponent(summaryMessage)}`
              : '';
          return (
            <div className="space-y-5 text-xs">
              {inspectTarget.status === 'Completed' ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:border-emerald-700 dark:text-emerald-200 print:hidden">
                  <div className="flex items-center gap-2 font-semibold">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>Completed ✓</span>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums">
                    {inspectTarget.completedAt ? formatDateTime12hIST(inspectTarget.completedAt) : 'Completion timestamp recorded'}
                    {inspectTarget.completedBy ? ` · by ${inspectTarget.completedBy}` : ''}
                  </div>
                </div>
              ) : canEdit && isCompletableStatus(inspectTarget.status) ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:border-amber-700 dark:text-amber-200 print:hidden">
                  <span className="font-semibold">Status: {inspectTarget.status}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    loading={Boolean(completingIds[inspectTarget.appointmentId])}
                    disabled={Boolean(completingIds[inspectTarget.appointmentId])}
                    onClick={() => void handleStatusChange(inspectTarget, 'Completed')}
                    icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                    className="border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700"
                  >
                    Mark Completed
                  </Button>
                </div>
              ) : null}
              <AppointmentConfirmationSlipCard
                record={inspectTarget}
                auditLogs={inspectAuditLogs}
                auditLoading={inspectAuditLoading}
                showLegacyAuditDetail
                requiredDocuments={inspectDocs}
              />

              <div className="flex justify-end gap-2 print:hidden flex-wrap">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(summaryMessage);
                      onShowToast(
                        'success',
                        'Summary Copied',
                        'WhatsApp/SMS booking summary with Documents to Bring copied.'
                      );
                    }
                  }}
                >
                  Copy WhatsApp/SMS
                </Button>
                {waHref && (
                  <a
                    href={waHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center px-3 py-1.5 rounded-md border border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-xs font-semibold transition-colors"
                  >
                    Share on WhatsApp
                  </a>
                )}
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
                  Print 2-Copy A4
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const receiptData = buildThermalAppointmentReceiptProps({
                      record: inspectTarget,
                      staffId: currentUser?.userId,
                      servicesCatalog: activeServices,
                    });
                    if (!receiptData) return;
                    void printThermalReceipt(receiptData);
                  }}
                  icon={<Printer className="h-3.5 w-3.5" />}
                >
                  Print HOIN 58mm Receipt
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleDownloadSlip(inspectTarget.appointmentId)}
                  icon={<Download className="h-3.5 w-3.5" />}
                >
                  Download PDF Slip
                </Button>
              </div>

              {typeof document !== 'undefined' &&
                createPortal(
                  <div id="print-acknowledgement" aria-hidden="true">
                    <div className="mun-print-sheet mun-dual-copy-sheet">
                      <div className="mun-dual-copy-panel rounded-lg">
                        <AppointmentConfirmationSlipCard
                          record={inspectTarget}
                          requiredDocuments={inspectDocs}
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
                          record={inspectTarget}
                          requiredDocuments={inspectDocs}
                          copyLabel="OFFICE COPY"
                          compact
                          className="border-0 shadow-none p-0"
                        />
                      </div>
                    </div>
                  </div>,
                  document.body
                )}
            </div>
          );
        })()}
      </Modal>

      {/* Modal 7: Customer Appointment History */}
      <Modal
        isOpen={Boolean(historyModal)}
        onClose={() => setHistoryModal(null)}
        title={`Customer Appointment History — ${historyModal?.customerName || ''}`}
        size="md"
      >
        {historyModal && (
          <div className="space-y-3 text-xs">
            <div className="p-3 rounded bg-[#F4F6FA] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <div className="font-semibold">{historyModal.customerName}</div>
                <div className="font-mono text-neutral-500">{historyModal.mobile}</div>
              </div>
              {(historyModal.matchedCustomerId || historyModal.matchedReferenceNo) && (
                <div className="font-mono font-bold text-[#0D2A6C] dark:text-blue-300 text-right">
                  {historyModal.matchedCustomerId ? <div>CID: {historyModal.matchedCustomerId}</div> : null}
                  {historyModal.matchedReferenceNo ? <div className="text-[11px]">REF: {historyModal.matchedReferenceNo}</div> : null}
                </div>
              )}
            </div>
            <div className="divide-y divide-neutral-200 dark:divide-neutral-800 max-h-72 overflow-y-auto">
              {historyModal.appointments.map((a) => {
                const items = synthesizeAppointmentServiceItems(a);
                return (
                  <div key={a.appointmentId} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-mono font-bold">{a.appointmentId} ({a.tokenNumber})</div>
                      <div className="text-neutral-600 dark:text-neutral-400">
                        {items.length > 1
                          ? `${items.length} Services: ${items.map((i) => i.serviceName).join(', ')}`
                          : `${a.serviceName} (${a.serviceCode})`}
                      </div>
                    </div>
                    <div className="text-right font-mono space-y-0.5">
                      <div>{formatAppointmentDateDDMMYYYY(a.appointmentDate)} · {formatTimeIST(a.slotStartTime)}</div>
                      <span className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-semibold font-sans ${STATUS_BADGE_MAP[a.status]}`}>
                        {formatStatusBadgeLabel(a.status)}
                      </span>
                      {a.status === 'Completed' && a.completedAt && (
                        <div className="text-[10px] text-emerald-700 dark:text-emerald-300">
                          {formatDateTime12hIST(a.completedAt)}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Modal>

      {/* Modal 8: Security Flags (Admin / Manager) */}
      <Modal
        isOpen={flagsOpen}
        onClose={() => setFlagsOpen(false)}
        title="Appointment Security & OTP Abuse Flags"
        size="lg"
      >
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadSecurityFlags()}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Refresh
            </Button>
          </div>
          {flagsLoading ? (
            <div className="py-8 text-center text-neutral-500">Loading security flags...</div>
          ) : securityFlags.length === 0 ? (
            <div className="py-8 text-center text-neutral-500 border border-dashed border-slate-200 dark:border-slate-800 rounded-md">
              No appointment security flags recorded.
            </div>
          ) : (
            <div className="max-h-96 overflow-y-auto divide-y divide-neutral-100 dark:divide-neutral-800 border border-slate-200 dark:border-slate-800 rounded-md">
              {securityFlags.map((flag) => (
                <div key={flag.flagId} className="p-3 flex items-start justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-[#0B132B] dark:text-white">
                        {flag.type}
                      </span>
                      <span className="font-mono text-[10px] font-semibold uppercase text-neutral-600 dark:text-neutral-400">
                        {flag.severity}
                      </span>
                      {flag.resolvedAt ? (
                        <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                          RESOLVED
                        </span>
                      ) : (
                        <span className="text-[10px] font-semibold text-rose-700 dark:text-rose-400">
                          OPEN
                        </span>
                      )}
                    </div>
                    <div className="text-neutral-700 dark:text-neutral-300">{flag.reason}</div>
                    <div className="text-[11px] font-mono text-neutral-500">
                      {flag.mobileMasked ? `Mobile: ${flag.mobileMasked} · ` : ''}
                      {flag.appointmentId ? `Appt: ${flag.appointmentId} · ` : ''}
                      {formatDateTimeIST(flag.createdAt)}
                      {flag.resolvedBy ? ` · Resolved by ${flag.resolvedBy}` : ''}
                    </div>
                  </div>
                  {isAdmin && !flag.resolvedAt && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={resolvingFlagId === flag.flagId}
                      onClick={() => void handleResolveSecurityFlag(flag.flagId)}
                    >
                      {resolvingFlagId === flag.flagId ? 'Saving...' : 'Resolve'}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* Modal: Staff Slip Lookup, Print & PDF */}
      <Modal
        isOpen={slipLookupOpen}
        onClose={() => setSlipLookupOpen(false)}
        title="Appointment Slip Lookup — Print & PDF"
        size="lg"
      >
        <AppointmentSlipViewer mode="staff" />
      </Modal>

      {/* Modal: Admin Slot & Daily Cap Settings */}
      <Modal
        isOpen={slotSettingsOpen}
        onClose={() => setSlotSettingsOpen(false)}
        title="Slot Generation & Daily Unit Cap Settings"
        size="md"
      >
        <form onSubmit={handleSaveSlotSettings} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold mb-1">Daily Unit Cap (Shared)</label>
              <input
                type="number"
                min={1}
                max={500}
                value={slotSettingsDraft.dailyCapacity}
                onChange={(e) =>
                  setSlotSettingsDraft({
                    ...slotSettingsDraft,
                    dailyCapacity: Math.max(1, Math.min(500, Math.round(Number(e.target.value) || 30))),
                  })
                }
                className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Units / Customers per Slot</label>
              <input
                type="number"
                min={1}
                max={MAX_CUSTOMERS_PER_SLOT}
                value={slotSettingsDraft.maxCustomersPerSlot}
                onChange={(e) =>
                  setSlotSettingsDraft({
                    ...slotSettingsDraft,
                    maxCustomersPerSlot: Math.max(
                      1,
                      Math.min(MAX_CUSTOMERS_PER_SLOT, Math.round(Number(e.target.value) || 1))
                    ),
                  })
                }
                className="w-full h-9 px-3 font-mono bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">Daily Cap vs Slot Generation Mode</label>
              <select
                value={slotSettingsDraft.slotCapMode}
                onChange={(e) =>
                  setSlotSettingsDraft({
                    ...slotSettingsDraft,
                    slotCapMode: e.target.value as SlotCapMode,
                  })
                }
                className="w-full h-9 px-3 bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-neutral-700 rounded-md"
              >
                <option value="FIXED_HOURS">Fixed Hours &amp; Per-Slot Limit</option>
                <option value="AUTO_PARALLEL_CAPACITY">Auto Parallel Capacity (Scale Units/Slot to Meet Cap)</option>
                <option value="AUTO_EXTEND_HOURS">Auto Extend Hours (Generate Extra Slots up to 11:45 PM IST)</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">Base Desk End Time (IST)</label>
              <AmPmTimePicker
                value24={slotSettingsDraft.endTime}
                onChange24={(next) => setSlotSettingsDraft({ ...slotSettingsDraft, endTime: next })}
              />
            </div>
          </div>

          {(() => {
            const plan = resolveDailyCapSlotPlan({
              startTime: listData?.settings?.startTime || slotsData?.startTime || '09:30',
              endTime: slotSettingsDraft.endTime,
              slotDurationMinutes:
                listData?.settings?.slotDurationMinutes || slotsData?.slotDurationMinutes || 15,
              lunchBreakEnabled:
                listData?.settings?.lunchBreakEnabled ?? slotsData?.lunchBreakEnabled ?? true,
              lunchStartTime:
                listData?.settings?.lunchStartTime || slotsData?.lunchStartTime || '13:00',
              lunchEndTime: listData?.settings?.lunchEndTime || slotsData?.lunchEndTime || '14:00',
              maxCustomersPerSlot: slotSettingsDraft.maxCustomersPerSlot,
              dailyCapacity: slotSettingsDraft.dailyCapacity,
              slotCapMode: slotSettingsDraft.slotCapMode,
            });
            return (
              <div
                className={`p-3 rounded-md border space-y-1 text-[11px] ${
                  plan.shortfallUnits > 0
                    ? 'bg-amber-50 border-amber-200 text-amber-950 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200'
                    : 'bg-emerald-50/70 border-emerald-200 text-emerald-950 dark:bg-emerald-950/20 dark:border-emerald-800 dark:text-emerald-200'
                }`}
              >
                <div className="font-mono font-semibold tabular-nums">
                  {plan.totalSlotCount} slots ({plan.baseSlotCount} base
                  {plan.extendedSlotsAdded > 0 ? ` + ${plan.extendedSlotsAdded} extended` : ''}) ×{' '}
                  {plan.effectiveMaxCustomersPerSlot}/slot = {plan.slotUnitCapacity} unit supply
                </div>
                <div className="font-mono tabular-nums">
                  Effective End: {formatTime12h(plan.effectiveEndTime)} IST · Target Daily Cap:{' '}
                  {slotSettingsDraft.dailyCapacity}
                </div>
                {plan.shortfallUnits > 0 && (
                  <div>
                    Shortfall of <strong>{plan.shortfallUnits} units</strong>. Switch mode to Auto Parallel Capacity or Auto Extend Hours, or raise Units/Slot / End Time.
                  </div>
                )}
              </div>
            );
          })()}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={() => setSlotSettingsOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={savingSlotSettings}>
              Save &amp; Refresh Grid
            </Button>
          </div>
        </form>
      </Modal>

      <BulkRescheduleModal
        open={bulkRescheduleOpen}
        onClose={() => setBulkRescheduleOpen(false)}
        defaultSourceDate={selectedDate}
        canForceOverride={
          canCapacityOverride ||
          (Array.isArray(apptPerms) && apptPerms.includes('APPROVE'))
        }
        onCompleted={(res) => {
          onShowToast(
            'success',
            'Bulk Reschedule Complete',
            `Shifted ${res.movedCount} appointment(s) to ${res.targetDateDisplay}.`
          );
          setSelectedDate(res.targetDate);
          void loadWorkspace({ silent: true });
        }}
      />
    </div>
  );
};
