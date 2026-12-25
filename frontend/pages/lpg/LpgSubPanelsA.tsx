import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, FilePlus2, Lock, MessageCircle, Pencil, Plus, Printer, Search, ShieldAlert } from 'lucide-react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/Button';
import type { LpgCrmConsumerSnapshot, LpgOverviewPayload } from '../../services/lpgApi';
import { lpgApi } from '../../services/lpgApi';
import { SecurityApiError } from '../../services/securityApi';
import type { PageKey } from '../../modules/types';
import {
  LPG_CYLINDER_VARIANTS,
  buildBookingReminderWhatsAppText,
  buildLpgWhatsAppUrl,
  isLpgDeliveryPending,
  isLpgHoseDueItem,
  istTodayIso,
  type LpgBookingRecord,
  type LpgBookingStatus,
  type LpgCaseRecord,
  type LpgCategory,
  type LpgConnectionRecord,
  type LpgConnectionType,
  type LpgCylinderHolderType,
  type LpgCylinderVariant,
  type LpgEkycStatus,
  type LpgRefVerificationStatus,
  type LpgReminderBasis,
  type LpgReminderScope,
  type LpgTodaysWorkFilterKey,
} from '../../../shared/lpgTypes';
import { FormField, LPG_FORM_GRID_CLASS, LPG_INPUT_CLASS } from './FormField';
import { LpgOverviewDashboard } from './LpgOverviewDashboard';
import {
  LpgCustomerLabel,
  LpgCustomerSelector,
  LpgTableToolbar,
  buildDeliveryReceiptInput,
  buildReminderReceiptInput,
  matchesLpgCustomerQuery,
  useLpgPagination,
  type LpgReceiptInput,
} from './LpgSharedComponents';
import { LpgReceiptModal } from './LpgReceiptModal';

export type LpgTabKey =
  | 'overview'
  | 'connections'
  | 'bookings'
  | 'booking-ref'
  | 'deliveries'
  | 'reminders'
  | 'followups'
  | 'services'
  | 'replacement'
  | 'services-products'
  | 'replacements'
  | 'payments'
  | 'cash-register'
  | 'passbook'
  | 'distributors'
  | 'complaints'
  | 'reports'
  | 'settings'
  | 'audit-logs';

export function resolveLpgCustomerName(
  record: { customerName?: string; name?: string; fullName?: string; customer_name?: string; customerId?: string; consumerNumber?: string },
  customerMap: Map<string, LpgCrmConsumerSnapshot>
): string {
  const direct =
    record.customerName ||
    record.fullName ||
    record.name ||
    record.customer_name ||
    '';
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  if (record.customerId) {
    const matched = customerMap.get(record.customerId) as
      | (LpgCrmConsumerSnapshot & { name?: string; customer_name?: string })
      | undefined;
    const fromMap = matched?.fullName || matched?.name || matched?.customer_name || '';
    if (typeof fromMap === 'string' && fromMap.trim()) return fromMap.trim();
    return `Customer ${record.customerId}`;
  }
  if (record.consumerNumber) return `Consumer ${record.consumerNumber}`;
  return 'Unnamed Customer';
}

interface PanelsAProps {
  tab: LpgTabKey;
  data: LpgOverviewPayload;
  consumers: LpgCrmConsumerSnapshot[];
  customersSource?: 'lpg-api' | 'crm-fallback' | 'cache-fallback' | null;
  loadingCustomers?: boolean;
  onRetryCustomers?: () => Promise<void>;
  canOperate: boolean;
  canManage: boolean;
  isAdmin?: boolean;
  onRefresh: (msg?: string) => Promise<void>;
  onError: (msg: string) => void;
  onNavigateTab: (tab: LpgTabKey, filterKey?: LpgTodaysWorkFilterKey) => void;
  onNavigateErp: (page: PageKey) => void;
  onSearchConsumers: (q: string) => Promise<void>;
  lpgCases?: LpgCaseRecord[];
  onOpenNewCase?: () => void;
  todaysWorkFilter?: { key: LpgTodaysWorkFilterKey; seq: number } | null;
}

export const LpgSubPanelsA: React.FC<PanelsAProps> = ({
  tab,
  data,
  consumers,
  customersSource = null,
  loadingCustomers = false,
  onRetryCustomers,
  canOperate,
  canManage,
  isAdmin = false,
  onRefresh,
  onError,
  onNavigateTab,
  onNavigateErp,
  onSearchConsumers,
  lpgCases = [],
  onOpenNewCase,
  todaysWorkFilter = null,
}) => {
  const [consumerQ, setConsumerQ] = useState('');
  const [selectedCustId, setSelectedCustId] = useState('');
  const [refDrafts, setRefDrafts] = useState<Record<string, string>>({});

  // Connection form (CRM single source of truth)
  const [editingConnectionId, setEditingConnectionId] = useState<string | null>(null);
  const [connCustId, setConnCustId] = useState('');
  const [connNo, setConnNo] = useState('');
  const [connLpgId, setConnLpgId] = useState('');
  const [connType, setConnType] = useState<LpgConnectionType>('Domestic 14.2 kg');
  const [connCat, setConnCat] = useState<LpgCategory>('General');
  const [connDistId, setConnDistId] = useState('');
  const [connSv, setConnSv] = useState('');
  const [connEkycStatus, setConnEkycStatus] = useState<LpgEkycStatus>('Not checked');
  const [connEkycDate, setConnEkycDate] = useState('');
  const [connHoseDate, setConnHoseDate] = useState('');
  const [connWhatsappOptOut, setConnWhatsappOptOut] = useState(false);
  const [connEkycFilter, setConnEkycFilter] = useState<'ALL' | LpgEkycStatus>('ALL');
  const [dlStatusFilter, setDlStatusFilter] = useState<'ALL' | 'PENDING' | 'Delivered'>('ALL');
  const [hoseDueFilter, setHoseDueFilter] = useState<'ALL' | 'DUE_ONLY'>('ALL');
  const [togglingOptOutId, setTogglingOptOutId] = useState<string | null>(null);
  const [connAppStatus, setConnAppStatus] = useState<'Registered' | 'Assisted Setup Pending' | 'Not Using App'>('Not Using App');
  const [connAppPassword, setConnAppPassword] = useState('');
  const [showConnAppPassword, setShowConnAppPassword] = useState(false);
  const [connHasSavedPassword, setConnHasSavedPassword] = useState(false);
  const [pendingStatusChange, setPendingStatusChange] = useState<'Not Using App' | 'Assisted Setup Pending' | null>(null);
  const [clearingPassword, setClearingPassword] = useState(false);
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, string>>({});
  const [revealingId, setRevealingId] = useState<string | null>(null);

  // Always wipe any revealed plaintext passwords from React state on tab switch or unmount
  useEffect(() => {
    setRevealedPasswords({});
    return () => {
      setRevealedPasswords({});
    };
  }, [tab]);

  useEffect(() => {
    if (!todaysWorkFilter) return;
    if (todaysWorkFilter.key === 'PENDING_DELIVERIES') {
      setDlStatusFilter('PENDING');
    } else if (todaysWorkFilter.key === 'HOSE_DUE') {
      setHoseDueFilter('DUE_ONLY');
    }
  }, [todaysWorkFilter]);

  // Booking form
  const [bkCustId, setBkCustId] = useState('');
  const [bkConnId, setBkConnId] = useState('');
  const [bkOfficialRef, setBkOfficialRef] = useState('');
  const [bkStatus, setBkStatus] = useState<LpgBookingStatus>('Pending Verification');
  const [bkCylAmt, setBkCylAmt] = useState('0');
  const [bkFeeAmt, setBkFeeAmt] = useState('0');
  const [bkPayMode, setBkPayMode] = useState<'Cash' | 'UPI' | 'Bank Transfer' | 'Due'>('Due');
  const [bkNotes, setBkNotes] = useState('');
  const [submittingBooking, setSubmittingBooking] = useState(false);
  const bookingSubmitLockRef = useRef(false);
  const bookingIdemKeyRef = useRef<string | null>(null);
  const [duplicateWarningState, setDuplicateWarningState] = useState<{
    message: string;
    warnings: Array<{ code: string; message: string; existingBookingId?: string; existingRef?: string }>;
  } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [submittingOverride, setSubmittingOverride] = useState(false);
  const [receiptTarget, setReceiptTarget] = useState<LpgReceiptInput | null>(null);

  // Booking Reference tab filters & remarks
  const [refSearchQ, setRefSearchQ] = useState('');
  const [refStatusFilter, setRefStatusFilter] = useState<'All' | LpgRefVerificationStatus>('All');
  const [refNoteDrafts, setRefNoteDrafts] = useState<Record<string, string>>({});

  // Reminder rule form
  const activeRule = data.reminderRules[0];
  const [rBasis, setRBasis] = useState<LpgReminderBasis>(activeRule?.basis ?? 'Delivery Date');
  const [rInterval, setRInterval] = useState(String(activeRule?.intervalDays ?? 25));
  const [rAdvance, setRAdvance] = useState(String(activeRule?.advanceDays ?? 3));
  const [rScope, setRScope] = useState<LpgReminderScope>(activeRule?.scope ?? 'All Domestic');
  const [rEffective, setREffective] = useState(istTodayIso());
  const [rReason, setRReason] = useState('');
  useEffect(() => {
    if (!activeRule) return;
    setRBasis(activeRule.basis);
    setRInterval(String(activeRule.intervalDays));
    setRAdvance(String(activeRule.advanceDays));
    setRScope(activeRule.scope);
  }, [activeRule?.version]);

  // Delivery form
  const [dlBkId, setDlBkId] = useState('');
  const [dlSerialOut, setDlSerialOut] = useState('');
  const [dlSerialIn, setDlSerialIn] = useState('');
  const [dlStaff, setDlStaff] = useState('');
  const [dlEmptyReturned, setDlEmptyReturned] = useState(true);

  // Cylinder Register manual adjustment form
  const [cylVariant, setCylVariant] = useState<LpgCylinderVariant>('14.2 kg Domestic');
  const [cylFilledDelta, setCylFilledDelta] = useState('0');
  const [cylEmptyDelta, setCylEmptyDelta] = useState('0');
  const [cylHolderType, setCylHolderType] = useState<LpgCylinderHolderType>('Godown');
  const [cylHolderName, setCylHolderName] = useState('Main Godown');
  const [cylReason, setCylReason] = useState('');
  const [adjustingCyl, setAdjustingCyl] = useState(false);

  const customerMap = useMemo(() => new Map(consumers.map((c) => [c.customerId, c])), [consumers]);
  const connectionMap = useMemo(
    () => new Map(data.connections.map((c) => [c.connectionId, c])),
    [data.connections]
  );
  const distributorMap = useMemo(
    () => new Map(data.distributors.map((d) => [d.distributorId, d])),
    [data.distributors]
  );
  const consumerNoByCustomerId = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of data.connections) {
      if (c.customerId && c.consumerNumber && !map.has(c.customerId)) {
        map.set(c.customerId, c.consumerNumber);
      }
    }
    return map;
  }, [data.connections]);
  const connectionsForSelectedBkCust = useMemo(
    () => (bkCustId ? data.connections.filter((c) => c.customerId === bkCustId) : data.connections),
    [bkCustId, data.connections]
  );
  const filteredRefBookings = useMemo(() => {
    const needle = refSearchQ.trim().toLowerCase();
    return data.bookings.filter((b) => {
      if (refStatusFilter !== 'All' && b.refVerificationStatus !== refStatusFilter) return false;
      if (!needle) return true;
      const conn = connectionMap.get(b.connectionId);
      const cust = customerMap.get(b.customerId) || { customerId: b.customerId };
      if (
        (b.internalErpRef || '').toLowerCase().includes(needle) ||
        (b.officialBookingRef || '').toLowerCase().includes(needle) ||
        (conn?.consumerNumber || '').toLowerCase().includes(needle)
      ) {
        return true;
      }
      return matchesLpgCustomerQuery(cust, refSearchQ, conn?.consumerNumber);
    });
  }, [data.bookings, refSearchQ, refStatusFilter, connectionMap, customerMap]);

  const filteredConnections = useMemo(
    () =>
      data.connections.filter((cn) => {
        if (connEkycFilter === 'ALL') return true;
        return (cn.ekycStatus ?? 'Not checked') === connEkycFilter;
      }),
    [data.connections, connEkycFilter]
  );

  const filteredDeliveries = useMemo(
    () =>
      data.deliveries.filter((d) => {
        if (dlStatusFilter === 'PENDING') return isLpgDeliveryPending(d);
        if (dlStatusFilter === 'Delivered') return d.status === 'Delivered';
        return true;
      }),
    [data.deliveries, dlStatusFilter]
  );

  const bookingsPagination = useLpgPagination(data.bookings, 10);
  const refPagination = useLpgPagination(filteredRefBookings, 10);
  const deliveriesPagination = useLpgPagination(filteredDeliveries, 10);
  const cylinderMovements = data.cylinderMovements ?? [];
  const cylinderStock = data.cylinderStock ?? LPG_CYLINDER_VARIANTS.map((variant) => ({ variant, filled: 0, empty: 0, updatedAt: '' }));
  const cylinderMovementsPagination = useLpgPagination(cylinderMovements, 10);
  const remindersPagination = useLpgPagination(data.reminders, 10);
  const hoseDueItems = data.hoseDue?.items ?? [];
  const filteredHoseDueItems = useMemo(
    () =>
      hoseDueItems.filter((item) => {
        if (hoseDueFilter === 'DUE_ONLY') return isLpgHoseDueItem(item);
        return true;
      }),
    [hoseDueItems, hoseDueFilter]
  );
  const hoseDuePagination = useLpgPagination(filteredHoseDueItems, 10);
  const bookingMap = useMemo(
    () => new Map(data.bookings.map((b) => [b.bookingId, b])),
    [data.bookings]
  );

  const activeCust = customerMap.get(selectedCustId) ?? consumers[0];
  const pendingRefCount = data.bookings.filter((b) => b.refVerificationStatus === 'Pending Verification').length;
  const dueSoonCount = data.reminders.filter((r) => r.status !== 'Upcoming').length;

  const resetBookingIdemKey = () => {
    bookingIdemKeyRef.current = null;
  };

  const getOrCreateBookingIdemKey = (): string => {
    if (!bookingIdemKeyRef.current) {
      bookingIdemKeyRef.current =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `lpg-bk-${crypto.randomUUID()}`
          : `lpg-bk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return bookingIdemKeyRef.current;
  };

  const buildBookingReceiptInput = (b: LpgBookingRecord): LpgReceiptInput => {
    const conn = connectionMap.get(b.connectionId);
    const cust = customerMap.get(b.customerId) || { customerId: b.customerId };
    const dist = conn?.distributorId ? distributorMap.get(conn.distributorId) : undefined;
    const totalAmount = (Number(b.cylinderAmount) || 0) + (Number(b.serviceFee) || 0);
    return {
      title: 'LPG Booking Receipt',
      receiptRef: b.internalErpRef,
      statusLabel: b.status,
      linkedBookingRef: b.internalErpRef,
      officialBookingRef: b.officialBookingRef || '',
      customer: cust,
      consumerNumber: conn?.consumerNumber,
      lpgId: conn?.lpgId,
      svNumber: conn?.svNumber,
      distributorLabel: dist ? `${dist.name}${dist.code ? ` (${dist.code})` : ''}` : '',
      fields: [
        { label: 'Cylinder Type', value: b.cylinderType },
        { label: 'Ref Verification', value: b.refVerificationStatus },
        { label: 'Payment Mode', value: b.paymentMode },
        { label: 'Cylinder Amount', value: `₹${b.cylinderAmount}`, mono: true },
        { label: 'Local Shop Fee', value: `₹${b.serviceFee}`, mono: true },
      ],
      dates: [
        { label: 'Booking Date', value: b.bookingDate },
        ...(b.deliveryDate ? [{ label: 'Delivery Date', value: b.deliveryDate }] : []),
      ],
      totalAmount,
      paidAmount: Number(b.paidAmount) || 0,
      notes: b.notes || '',
    };
  };

  const handleSelectBookingCustomer = (nextCustomerId: string) => {
    setBkCustId(nextCustomerId);
    resetBookingIdemKey();
    if (!nextCustomerId) {
      setBkConnId('');
      return;
    }
    const matchingConns = data.connections.filter((c) => c.customerId === nextCustomerId);
    setBkConnId(matchingConns[0]?.connectionId || '');
  };

  const resetConnectionForm = (keepCustomerId?: string) => {
    setEditingConnectionId(null);
    setConnCustId(keepCustomerId ?? '');
    setConnNo('');
    setConnLpgId('');
    setConnSv('');
    setConnEkycStatus('Not checked');
    setConnEkycDate('');
    setConnHoseDate('');
    setConnWhatsappOptOut(false);
    setConnType('Domestic 14.2 kg');
    setConnCat('General');
    setConnDistId('');
    setConnAppStatus('Not Using App');
    setConnAppPassword('');
    setShowConnAppPassword(false);
    setConnHasSavedPassword(false);
  };

  const loadConnectionIntoForm = (conn: LpgConnectionRecord) => {
    setEditingConnectionId(conn.connectionId);
    setConnCustId(conn.customerId);
    setConnNo(conn.consumerNumber || '');
    setConnLpgId(conn.lpgId || '');
    setConnSv(conn.svNumber || '');
    setConnEkycStatus(conn.ekycStatus ?? 'Not checked');
    setConnEkycDate(conn.ekycDate || '');
    setConnHoseDate(conn.surakshaHoseReplacedDate || '');
    setConnWhatsappOptOut(Boolean(conn.whatsappOptOut));
    setConnType(conn.connectionType);
    setConnCat(conn.category);
    setConnDistId(conn.distributorId || '');
    setConnAppStatus(conn.appRegistrationStatus);
    setConnHasSavedPassword(Boolean(conn.hasIndianOilAppPassword));
    setConnAppPassword('');
    setShowConnAppPassword(false);
  };

  const handleSelectConnectionCustomer = (nextCustomerId: string) => {
    setRevealedPasswords({});
    setConnCustId(nextCustomerId);
    setConnAppPassword('');
    setShowConnAppPassword(false);
    if (!nextCustomerId) {
      resetConnectionForm('');
      return;
    }
    const existingConn = data.connections.find((c) => c.customerId === nextCustomerId);
    if (existingConn) {
      loadConnectionIntoForm(existingConn);
      return;
    }
    const crmCust = customerMap.get(nextCustomerId);
    const prof = crmCust?.lpgProfile;
    if (prof) {
      setEditingConnectionId(prof.connectionId || null);
      setConnNo(prof.consumerNumber || '');
      setConnLpgId(prof.lpgId || '');
      setConnSv(prof.svNumber || '');
      setConnEkycStatus(prof.ekycStatus ?? 'Not checked');
      setConnEkycDate(prof.ekycDate || '');
      setConnHoseDate(prof.surakshaHoseReplacedDate || '');
      setConnWhatsappOptOut(Boolean(prof.whatsappOptOut));
      setConnType(prof.connectionType || 'Domestic 14.2 kg');
      setConnCat(prof.category || 'General');
      setConnDistId(prof.distributorId || '');
      setConnAppStatus(prof.appRegistrationStatus || 'Not Using App');
      setConnHasSavedPassword(Boolean(crmCust?.hasIndianOilAppPassword));
      return;
    }
    resetConnectionForm(nextCustomerId);
  };

  const handleAppStatusChange = (next: 'Registered' | 'Assisted Setup Pending' | 'Not Using App') => {
    if (
      connAppStatus === 'Registered' &&
      next !== 'Registered' &&
      (connHasSavedPassword || connAppPassword.trim().length > 0)
    ) {
      setPendingStatusChange(next);
      return;
    }
    setConnAppStatus(next);
    if (next !== 'Registered') {
      setConnAppPassword('');
      setShowConnAppPassword(false);
    }
  };

  const handleConfirmClearAppPassword = async () => {
    if (!pendingStatusChange) return;
    const targetStatus = pendingStatusChange;
    if (editingConnectionId && connHasSavedPassword) {
      setClearingPassword(true);
      try {
        await lpgApi.updateConnection(editingConnectionId, {
          appRegistrationStatus: targetStatus,
          clearAppPassword: true,
        });
        setConnAppStatus(targetStatus);
        setConnHasSavedPassword(false);
        setConnAppPassword('');
        setShowConnAppPassword(false);
        setRevealedPasswords((prev) => {
          const copy = { ...prev };
          delete copy[editingConnectionId];
          return copy;
        });
        setPendingStatusChange(null);
        await onRefresh(`App status changed to "${targetStatus}" and stored app password cleared.`);
      } catch (err) {
        onError((err as Error).message);
      } finally {
        setClearingPassword(false);
      }
      return;
    }
    setConnAppStatus(targetStatus);
    setConnAppPassword('');
    setShowConnAppPassword(false);
    setConnHasSavedPassword(false);
    setPendingStatusChange(null);
  };

  const handleToggleRevealPassword = async (connectionId: string) => {
    if (!isAdmin) return;
    if (revealedPasswords[connectionId] !== undefined) {
      setRevealedPasswords((prev) => {
        const copy = { ...prev };
        delete copy[connectionId];
        return copy;
      });
      return;
    }
    setRevealingId(connectionId);
    try {
      const res = await lpgApi.revealConnectionPassword(connectionId);
      setRevealedPasswords((prev) => ({ ...prev, [connectionId]: res.password }));
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setRevealingId(null);
    }
  };

  const submitConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const custId = connCustId || consumers[0]?.customerId || '';
      if (!custId) throw new Error('Select an existing CRM customer first.');
      const trimmedAppPassword = connAppStatus === 'Registered' ? connAppPassword.trim() : '';
      const payload = {
        customerId: custId,
        consumerNumber: connNo,
        lpgId: connLpgId,
        connectionType: connType,
        category: connCat,
        distributorId: connDistId || '',
        svNumber: connSv,
        kycStatus: 'Pending' as const,
        ekycStatus: connEkycStatus,
        ekycDate: connEkycDate.trim() || null,
        surakshaHoseReplacedDate: connHoseDate.trim() || null,
        whatsappOptOut: connWhatsappOptOut,
        appRegistrationStatus: connAppStatus,
        appRegistrationNote:
          trimmedAppPassword || (connAppStatus === 'Registered' && connHasSavedPassword)
            ? 'Optional IndianOil app password stored encrypted in server-only collection.'
            : 'No password/OTP/MPIN/PIN stored.',
        ...(trimmedAppPassword ? { indianOilAppPassword: trimmedAppPassword } : {}),
      };
      if (editingConnectionId) {
        const updated = await lpgApi.updateConnection(editingConnectionId, payload);
        setConnHasSavedPassword(Boolean(updated.hasIndianOilAppPassword));
        setConnAppPassword('');
        setShowConnAppPassword(false);
        await onRefresh('LPG connection updated and synced with CRM customer.');
      } else {
        await lpgApi.createConnection({
          ...payload,
          connectionDate: istTodayIso(),
        });
        resetConnectionForm('');
        await onRefresh('LPG connection saved and synced with CRM customer.');
      }
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const resolveSelectedBookingConnection = (): LpgConnectionRecord | undefined => {
    if (bkConnId) return data.connections.find((c) => c.connectionId === bkConnId);
    if (bkCustId) return data.connections.find((c) => c.customerId === bkCustId);
    return data.connections[0];
  };

  const executeCreateBooking = async (opts?: { adminOverride?: boolean; overrideReason?: string }) => {
    const conn = resolveSelectedBookingConnection();
    if (!conn) throw new Error('Select a CRM customer with a linked LPG connection first.');
    const idempotencyKey = opts?.adminOverride
      ? typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `lpg-bk-ovr-${crypto.randomUUID()}`
        : `lpg-bk-ovr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      : getOrCreateBookingIdemKey();

    await lpgApi.createBooking({
      connectionId: conn.connectionId,
      customerId: conn.customerId,
      cylinderType:
        conn.connectionType === 'Commercial 19 kg'
          ? '19 kg Commercial'
          : conn.connectionType === 'Domestic 5 kg'
          ? '5 kg Domestic'
          : '14.2 kg Domestic',
      bookingDate: istTodayIso(),
      status: bkStatus,
      officialBookingRef: bkOfficialRef,
      cylinderAmount: Number(bkCylAmt) || 0,
      serviceFee: Number(bkFeeAmt) || 0,
      paymentMode: bkPayMode,
      notes: bkNotes,
      idempotencyKey,
      ...(opts?.adminOverride
        ? { adminOverride: true, overrideReason: opts.overrideReason || '' }
        : {}),
    });
    resetBookingIdemKey();
    setBkOfficialRef('');
    setBkNotes('');
    setDuplicateWarningState(null);
    setOverrideReason('');
    await onRefresh(
      opts?.adminOverride
        ? 'LPG booking created with audited Admin override.'
        : 'LPG booking created with separate Internal ERP Ref.'
    );
  };

  const submitBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (bookingSubmitLockRef.current || submittingBooking) return;
    bookingSubmitLockRef.current = true;
    setSubmittingBooking(true);
    try {
      await executeCreateBooking();
    } catch (err) {
      const apiErr = err as SecurityApiError & { data?: { warnings?: Array<{ code: string; message: string; existingBookingId?: string; existingRef?: string }> } };
      if (apiErr?.status === 409 && apiErr?.code === 'DUPLICATE_BOOKING_WARNING') {
        const warnings = Array.isArray(apiErr.data?.warnings)
          ? apiErr.data.warnings
          : [{ code: 'DUPLICATE_BOOKING_WARNING', message: apiErr.message }];
        setDuplicateWarningState({ message: apiErr.message, warnings });
        setOverrideReason('');
      } else {
        onError((err as Error).message);
      }
    } finally {
      bookingSubmitLockRef.current = false;
      setSubmittingBooking(false);
    }
  };

  const handleConfirmAdminOverride = async () => {
    const trimmed = overrideReason.trim();
    if (!trimmed) {
      onError('Enter an override reason before continuing.');
      return;
    }
    if (submittingOverride) return;
    setSubmittingOverride(true);
    try {
      await executeCreateBooking({ adminOverride: true, overrideReason: trimmed });
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSubmittingOverride(false);
    }
  };

  const submitReminderRule = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await lpgApi.saveReminderRule({
        basis: rBasis,
        intervalDays: Number(rInterval) || 25,
        advanceDays: Number(rAdvance) || 3,
        scope: rScope,
        effectiveDate: rEffective,
        reason: rReason,
      });
      setRReason('');
      await onRefresh('Saved new Reminder Rule version.');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const submitDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const booking = data.bookings.find((b) => b.bookingId === (dlBkId || data.bookings[0]?.bookingId));
      if (!booking) throw new Error('Select a valid booking first.');
      await lpgApi.saveDelivery({
        bookingId: booking.bookingId,
        connectionId: booking.connectionId,
        deliveryDate: istTodayIso(),
        cylinderSerialOut: dlSerialOut,
        cylinderSerialIn: dlSerialIn,
        emptyReturned: dlEmptyReturned,
        deliveryStaff: dlStaff,
        status: 'Delivered',
        receiverNote: 'Recorded from Delivery Management.',
      });
      setDlSerialOut('');
      setDlSerialIn('');
      setDlStaff('');
      setDlEmptyReturned(true);
      await onRefresh('Delivery record saved and cylinder register updated.');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const submitCylinderAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    const filledDelta = Number(cylFilledDelta);
    const emptyDelta = Number(cylEmptyDelta);
    if (!Number.isInteger(filledDelta) || !Number.isInteger(emptyDelta)) {
      onError('Filled and empty deltas must be whole numbers.');
      return;
    }
    if (filledDelta === 0 && emptyDelta === 0) {
      onError('Enter a non-zero filled or empty delta.');
      return;
    }
    if (!cylReason.trim()) {
      onError('A reason is required for manual cylinder stock adjustments.');
      return;
    }
    setAdjustingCyl(true);
    try {
      await lpgApi.adjustCylinderStock({
        variant: cylVariant,
        filledDelta,
        emptyDelta,
        holderType: cylHolderType,
        holderName: cylHolderName.trim() || cylHolderType,
        date: istTodayIso(),
        reason: cylReason.trim(),
      });
      setCylFilledDelta('0');
      setCylEmptyDelta('0');
      setCylReason('');
      await onRefresh('Manual cylinder adjustment recorded.');
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setAdjustingCyl(false);
    }
  };

  return (
    <>
      {tab === 'overview' && (
        <LpgOverviewDashboard
          data={data}
          consumers={consumers}
          lpgCases={lpgCases}
          canOperate={canOperate}
          onNavigateTab={onNavigateTab}
          onOpenNewCase={onOpenNewCase}
        />
      )}

      {tab === 'connections' && (
        <div className="space-y-4">
          {canOperate && (
            <form onSubmit={submitConnection} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Link LPG Connection to Existing CRM Customer</h2>
                  <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    {loadingCustomers
                      ? 'Loading CRM customers...'
                      : `${consumers.length} CRM customer${consumers.length === 1 ? '' : 's'} loaded`}
                    {customersSource === 'crm-fallback' && ' · Fallback: Customer CRM / Firestore'}
                    {customersSource === 'cache-fallback' && ' · Fallback: Local CRM Cache'}
                  </p>
                </div>
                <span className="text-slate-500 flex items-center gap-1"><ShieldAlert className="h-3.5 w-3.5" /> Optional app password saved only for Registered users (no OTP/MPIN/PIN stored)</span>
              </div>
              {!loadingCustomers && consumers.length === 0 && (
                <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-amber-900 dark:text-amber-200">
                  <span>
                    No CRM customers loaded yet. Retry loading from Customer CRM/Firestore or register customers first.
                  </span>
                  <div className="flex items-center gap-2">
                    {onRetryCustomers && (
                      <button
                        type="button"
                        onClick={() => void onRetryCustomers()}
                        className="px-2.5 py-1 rounded bg-amber-900 text-white dark:bg-amber-600 font-semibold cursor-pointer"
                      >
                        Retry Load Customers
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onNavigateErp('customers')}
                      className="underline font-semibold cursor-pointer"
                    >
                      Open CRM
                    </button>
                  </div>
                </div>
              )}
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Select Existing CRM Customer" htmlFor="conn-cust-id" required>
                  <select
                    id="conn-cust-id"
                    value={connCustId}
                    onChange={(e) => handleSelectConnectionCustomer(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select CRM customer...</option>
                    {consumers.map((c) => (
                      <option key={c.customerId} value={c.customerId}>
                        {c.fullName} ({c.customerId})
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Consumer Number" htmlFor="conn-no" required>
                  <input
                    id="conn-no"
                    value={connNo}
                    onChange={(e) => setConnNo(e.target.value)}
                    placeholder="Enter consumer number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="17-Digit LPG ID" htmlFor="conn-lpg-id" hint="Optional">
                  <input
                    id="conn-lpg-id"
                    value={connLpgId}
                    onChange={(e) => setConnLpgId(e.target.value)}
                    placeholder="17-digit LPG ID"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="SV Number" htmlFor="conn-sv" hint="Optional">
                  <input
                    id="conn-sv"
                    value={connSv}
                    onChange={(e) => setConnSv(e.target.value)}
                    placeholder="Subscription Voucher number"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Connection Type" htmlFor="conn-type" required>
                  <select
                    id="conn-type"
                    value={connType}
                    onChange={(e) => setConnType(e.target.value as LpgConnectionType)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Domestic 14.2 kg</option>
                    <option>Domestic 5 kg</option>
                    <option>Commercial 19 kg</option>
                  </select>
                </FormField>
                <FormField label="Category" htmlFor="conn-cat" required>
                  <select
                    id="conn-cat"
                    value={connCat}
                    onChange={(e) => setConnCat(e.target.value as LpgCategory)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>General</option>
                    <option>Ujjwala</option>
                    <option>Commercial</option>
                  </select>
                </FormField>
                <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <FormField label="IndianOil App Register Status" htmlFor="conn-app-status">
                    <select
                      id="conn-app-status"
                      value={connAppStatus}
                      onChange={(e) =>
                        handleAppStatusChange(
                          e.target.value as 'Registered' | 'Assisted Setup Pending' | 'Not Using App'
                        )
                      }
                      className={LPG_INPUT_CLASS}
                    >
                      <option>Not Using App</option>
                      <option>Assisted Setup Pending</option>
                      <option>Registered</option>
                    </select>
                  </FormField>
                  {connAppStatus === 'Registered' && (
                    <FormField
                      label="IndianOil App Password"
                      htmlFor="conn-app-password"
                      hint={
                        connHasSavedPassword
                          ? 'Saved encrypted · Leave blank to keep existing'
                          : 'Optional · Stored encrypted (server-only)'
                      }
                    >
                      <div className="relative min-w-0">
                        <input
                          id="conn-app-password"
                          type={showConnAppPassword ? 'text' : 'password'}
                          value={connAppPassword}
                          onChange={(e) => setConnAppPassword(e.target.value)}
                          placeholder={
                            connHasSavedPassword
                              ? 'Enter new password to replace'
                              : 'Enter optional app password'
                          }
                          autoComplete="new-password"
                          maxLength={128}
                          className={`${LPG_INPUT_CLASS} pr-9 font-mono`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowConnAppPassword((prev) => !prev)}
                          aria-label={showConnAppPassword ? 'Hide IndianOil app password' : 'Show IndianOil app password'}
                          title={showConnAppPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                        >
                          {showConnAppPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </FormField>
                  )}
                </div>
                <FormField label="Distributor" htmlFor="conn-dist-id" hint="Optional">
                  <select
                    id="conn-dist-id"
                    value={connDistId}
                    onChange={(e) => setConnDistId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select distributor (optional)</option>
                    {data.distributors.map((d) => (
                      <option key={d.distributorId} value={d.distributorId}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField
                  label="e-KYC Status"
                  htmlFor="conn-ekyc-status"
                  hint="Never store Aadhaar number, OTP, or biometrics"
                >
                  <select
                    id="conn-ekyc-status"
                    value={connEkycStatus}
                    onChange={(e) => setConnEkycStatus(e.target.value as LpgEkycStatus)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="Not checked">Not checked</option>
                    <option value="Pending">Pending</option>
                    <option value="Done">Done</option>
                  </select>
                </FormField>
                <FormField label="e-KYC Date" htmlFor="conn-ekyc-date" hint="Optional (Asia/Kolkata)">
                  <input
                    id="conn-ekyc-date"
                    type="date"
                    value={connEkycDate}
                    onChange={(e) => setConnEkycDate(e.target.value)}
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField
                  label="Suraksha Hose Replaced Date"
                  htmlFor="conn-hose-date"
                  hint="Interval configured in Settings"
                >
                  <input
                    id="conn-hose-date"
                    type="date"
                    value={connHoseDate}
                    onChange={(e) => setConnHoseDate(e.target.value)}
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <div className="flex items-end pb-1.5">
                  <label
                    htmlFor="conn-whatsapp-optout"
                    className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    <input
                      id="conn-whatsapp-optout"
                      type="checkbox"
                      checked={connWhatsappOptOut}
                      onChange={(e) => setConnWhatsappOptOut(e.target.checked)}
                    />
                    Opt out of WhatsApp reminders
                  </label>
                </div>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {editingConnectionId ? 'Update Connection' : 'Save Connection'}
                </button>
                {(editingConnectionId || connNo || connCustId) && (
                  <button
                    type="button"
                    onClick={() => resetConnectionForm('')}
                    className="px-3 py-2 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                  >
                    New / Clear
                  </button>
                )}
                {editingConnectionId && (
                  <span className="text-[11px] text-slate-500 font-mono">
                    Editing {editingConnectionId} · Synced with CRM
                  </span>
                )}
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-semibold text-slate-900 dark:text-white">
                LPG Connections ({filteredConnections.length} / {data.connections.length})
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="conn-ekyc-filter" className="text-slate-500 font-medium">
                  e-KYC Filter:
                </label>
                <select
                  id="conn-ekyc-filter"
                  value={connEkycFilter}
                  onChange={(e) => setConnEkycFilter(e.target.value as 'ALL' | LpgEkycStatus)}
                  className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="ALL">All</option>
                  <option value="Done">Done</option>
                  <option value="Pending">Pending</option>
                  <option value="Not checked">Not checked</option>
                </select>
              </div>
            </div>
            <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-2.5">CRM ID</th>
                  <th className="px-4 py-2.5">Consumer No</th>
                  <th className="px-4 py-2.5">Type / Category</th>
                  <th className="px-4 py-2.5">e-KYC</th>
                  <th className="px-4 py-2.5">Hose Replaced</th>
                  <th className="px-4 py-2.5">App Status</th>
                  <th className="px-4 py-2.5">App Password</th>
                  <th className="px-4 py-2.5">Last Delivered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredConnections.length === 0 ? (
                  <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-500">No LPG connections match the current filter.</td></tr>
                ) : filteredConnections.map((cn) => {
                  const revealed = revealedPasswords[cn.connectionId];
                  const isRevealing = revealingId === cn.connectionId;
                  const ekycLabel = cn.ekycStatus ?? 'Not checked';
                  return (
                    <tr
                      key={cn.connectionId}
                      className={editingConnectionId === cn.connectionId ? 'bg-amber-50/60 dark:bg-amber-950/20' : undefined}
                    >
                      <td className="px-4 py-2.5 font-mono">{cn.customerId}</td>
                      <td className="px-4 py-2.5 font-mono font-semibold">{cn.consumerNumber}</td>
                      <td className="px-4 py-2.5">
                        <div>{cn.connectionType} · {cn.category}</div>
                        {cn.whatsappOptOut && (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                            WA Opt-Out
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <div className={ekycLabel === 'Done' ? 'font-semibold text-emerald-700 dark:text-emerald-400' : ekycLabel === 'Pending' ? 'font-semibold text-amber-700 dark:text-amber-400' : 'text-slate-500'}>
                          {ekycLabel}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">{cn.ekycDate || '—'}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">
                        {cn.surakshaHoseReplacedDate || '—'}
                      </td>
                      <td className="px-4 py-2.5">{cn.appRegistrationStatus}</td>
                      <td className="px-4 py-2.5">
                        {cn.hasIndianOilAppPassword ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span
                              className="inline-flex items-center gap-1 font-mono text-slate-700 dark:text-slate-300"
                              title="Encrypted password stored in server-only collection"
                            >
                              <Lock className="h-3 w-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              {revealed !== undefined ? (
                                <span className="select-all bg-amber-50 dark:bg-amber-950/40 px-1 rounded border border-amber-200 dark:border-amber-800">
                                  {revealed}
                                </span>
                              ) : (
                                <>
                                  <span>••••••••</span>
                                  <span className="font-sans text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                                    Saved
                                  </span>
                                </>
                              )}
                            </span>
                            {isAdmin && (
                              <button
                                type="button"
                                disabled={isRevealing}
                                onClick={() => void handleToggleRevealPassword(cn.connectionId)}
                                title={
                                  revealed !== undefined
                                    ? 'Hide password'
                                    : 'Reveal password (Admin only, audited)'
                                }
                                aria-label={
                                  revealed !== undefined
                                    ? `Hide app password for ${cn.consumerNumber}`
                                    : `Reveal app password for ${cn.consumerNumber}`
                                }
                                className="p-1 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                              >
                                {revealed !== undefined ? (
                                  <EyeOff className="h-3.5 w-3.5" />
                                ) : (
                                  <Eye className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">
                        <div className="flex items-center justify-between gap-2">
                          <span>{cn.lastDeliveredDate ?? '—'}</span>
                          {canOperate && (
                            <button
                              type="button"
                              onClick={() => loadConnectionIntoForm(cn)}
                              title={`Edit ${cn.consumerNumber}`}
                              aria-label={`Edit connection ${cn.consumerNumber}`}
                              className="p-1 rounded text-slate-500 hover:text-[#0D2A6C] hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </div>
          <ConfirmDialog
            isOpen={pendingStatusChange !== null}
            onClose={() => {
              if (!clearingPassword) setPendingStatusChange(null);
            }}
            onConfirm={() => void handleConfirmClearAppPassword()}
            title="Clear stored IndianOil App Password?"
            description={`Changing IndianOil App Register Status from "Registered" to "${pendingStatusChange ?? ''}" will permanently clear the stored app password for this connection.`}
            confirmLabel="Clear Password & Change Status"
            cancelLabel="Keep Registered"
            variant="danger"
            loading={clearingPassword}
          />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onSearchConsumers(consumerQ);
            }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Search Existing Customer Register (CRM)
            </h2>
            <div className={LPG_FORM_GRID_CLASS}>
              <FormField
                label="Search Existing CRM Customer"
                htmlFor="lpg-consumer-search"
                hint="Search by Customer ID, ERP Ref, Name, Mobile, or Village"
                className="md:col-span-2"
              >
                <div className="relative min-w-0">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="lpg-consumer-search"
                    type="text"
                    value={consumerQ}
                    onChange={(e) => setConsumerQ(e.target.value)}
                    placeholder="e.g. MCC-2026-27-000001, Name, or 10-digit Mobile"
                    className={`${LPG_INPUT_CLASS} pl-9`}
                  />
                </div>
              </FormField>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-slate-800 hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <Search className="h-3.5 w-3.5" /> Search CRM
              </button>
              {canOperate && onOpenNewCase && (
                <button
                  type="button"
                  onClick={onOpenNewCase}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
                >
                  <FilePlus2 className="h-3.5 w-3.5" /> New LPG Booking / Case
                </button>
              )}
            </div>
          </form>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800 max-h-[380px] overflow-y-auto">
              {consumers.length === 0 ? (
                <p className="p-6 text-xs text-slate-500 text-center">No customers found in Existing Customer CRM yet. Register customers in Existing Customer CRM first.</p>
              ) : (
                consumers.map((c) => (
                  <button
                    key={c.customerId}
                    type="button"
                    onClick={() => setSelectedCustId(c.customerId)}
                    className={`w-full text-left px-4 py-3 text-xs cursor-pointer ${activeCust?.customerId === c.customerId ? 'bg-amber-50 dark:bg-amber-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}`}
                  >
                    <p className="font-semibold text-slate-900 dark:text-white">{c.fullName}</p>
                    <p className="font-mono text-slate-500">{c.customerId} · {c.mobile} · {c.village}</p>
                  </button>
                ))
              )}
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 text-xs space-y-2">
              {activeCust ? (
                <>
                  <p className="text-slate-500">Read-Only CRM Snapshot</p>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">{activeCust.fullName}</h3>
                  <p className="font-mono">Customer ID: {activeCust.customerId} · Ref: {activeCust.erpRefNo}</p>
                  <p>Mobile: {activeCust.mobile} · Address: {activeCust.address}, {activeCust.district} {activeCust.pinCode}</p>
                  <p>SMS Consent: <strong>{activeCust.smsConsent ? 'Granted' : 'Missing'}</strong> · WhatsApp Consent: <strong>{activeCust.whatsappConsent ? 'Granted' : 'Missing'}</strong></p>
                  <div className="pt-1 border-t border-slate-100 dark:border-slate-800 space-y-1">
                    <p>
                      e-KYC Status:{' '}
                      <strong>{activeCust.lpgProfile?.ekycStatus ?? 'Not checked'}</strong>
                      {activeCust.lpgProfile?.ekycDate ? ` (${activeCust.lpgProfile.ekycDate})` : ''}
                      <span className="block text-[11px] text-slate-500">
                        No Aadhaar number, OTP, or biometrics are stored for e-KYC.
                      </span>
                    </p>
                    <p>
                      Suraksha Hose Replaced:{' '}
                      <strong className="font-mono">
                        {activeCust.lpgProfile?.surakshaHoseReplacedDate || 'Not recorded'}
                      </strong>
                    </p>
                    {(() => {
                      const activeConn = data.connections.find((c) => c.customerId === activeCust.customerId);
                      const optedOut = Boolean(activeCust.lpgProfile?.whatsappOptOut ?? activeConn?.whatsappOptOut);
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span>
                            WhatsApp Reminders:{' '}
                            <strong className={optedOut ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}>
                              {optedOut ? 'Opted Out' : 'Allowed'}
                            </strong>
                          </span>
                          {canOperate && activeConn && (
                            <button
                              type="button"
                              disabled={togglingOptOutId === activeConn.connectionId}
                              onClick={async () => {
                                setTogglingOptOutId(activeConn.connectionId);
                                try {
                                  await lpgApi.updateConnectionWhatsAppOptOut(activeConn.connectionId, !optedOut);
                                  await onRefresh(
                                    !optedOut
                                      ? 'Customer opted out of WhatsApp reminders.'
                                      : 'WhatsApp reminders allowed for customer.'
                                  );
                                } catch (err) {
                                  onError((err as Error).message);
                                } finally {
                                  setTogglingOptOutId(null);
                                }
                              }}
                              className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                            >
                              {optedOut ? 'Allow WhatsApp' : 'Opt Out of WhatsApp'}
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </>
              ) : (
                <p className="text-slate-500">Select a CRM customer to view read-only snapshot.</p>
              )}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                LPG Booking / Case Snapshots ({lpgCases.length})
              </h3>
              {canOperate && onOpenNewCase && (
                <button
                  type="button"
                  onClick={onOpenNewCase}
                  className="text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                >
                  + Create Case
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Case ID &amp; Customer</th>
                    <th className="px-4 py-2.5">Beneficiary</th>
                    <th className="px-4 py-2.5">Consumer / Install No</th>
                    <th className="px-4 py-2.5">Portal Ref</th>
                    <th className="px-4 py-2.5">Charges</th>
                    <th className="px-4 py-2.5">Follow-up</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {lpgCases.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No LPG cases recorded yet. Click &ldquo;New LPG Booking / Case&rdquo; to link an existing Customer and create a case.
                      </td>
                    </tr>
                  ) : (
                    lpgCases.map((c) => (
                      <tr key={c.caseId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-mono">
                          <div className="font-semibold text-slate-900 dark:text-white">{c.caseId}</div>
                          <div className="text-[11px] text-slate-500">{c.customerId}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900 dark:text-white">{c.beneficiaryName}</div>
                          <div className="text-[11px] text-slate-500 font-mono">{c.mobile}</div>
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          <div className="font-semibold">{c.consumerId}</div>
                          <div className="text-[11px] text-slate-500">Inst: {c.installationNo}</div>
                        </td>
                        <td className="px-4 py-3 font-mono">
                          {c.portalReferences.length > 0 ? (
                            <div className="space-y-0.5">
                              {c.portalReferences.map((pr, idx) => (
                                <div key={`${pr.scope}-${idx}`} className="text-[11px]">
                                  {pr.scope}: {pr.refNo}
                                </div>
                              ))}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          <div>CSC {c.serviceCharge !== null ? `₹${c.serviceCharge}` : '—'}</div>
                          <div className="text-[11px] text-slate-500">
                            Fee {c.govtFee !== null ? `₹${c.govtFee}` : '—'}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          {c.nextFollowUpDate || '—'}
                          {c.followUpSlot && (
                            <div className="text-[11px] text-slate-500 font-sans">{c.followUpSlot}</div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900 dark:text-white">{c.status}</div>
                          <div className="text-[11px] text-amber-700 dark:text-amber-400">
                            {c.syncState === 'synced' ? 'Synced' : 'Local Draft'}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'bookings' && (
        <div className="space-y-4">
          {canOperate && (
            <form onSubmit={submitBooking} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Create LPG Booking (Separate Internal ERP Ref &amp; Official Ref)</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField
                  label="Select CRM Customer &amp; Linked Connection"
                  htmlFor="bk-cust-search"
                  required
                  className="md:col-span-2"
                >
                  <LpgCustomerSelector
                    id="bk-cust-search"
                    customers={consumers}
                    value={bkCustId}
                    onChange={handleSelectBookingCustomer}
                    consumerNoByCustomerId={consumerNoByCustomerId}
                  />
                  {bkCustId && connectionsForSelectedBkCust.length === 0 && (
                    <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                      No LPG connection linked to this CRM customer yet. Link one under Connections first.
                    </p>
                  )}
                  {connectionsForSelectedBkCust.length > 1 && (
                    <div className="mt-2">
                      <label htmlFor="bk-conn-id" className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Choose Linked Connection
                      </label>
                      <select
                        id="bk-conn-id"
                        value={bkConnId || connectionsForSelectedBkCust[0]?.connectionId || ''}
                        onChange={(e) => {
                          setBkConnId(e.target.value);
                          resetBookingIdemKey();
                        }}
                        className={LPG_INPUT_CLASS}
                      >
                        {connectionsForSelectedBkCust.map((c) => (
                          <option key={c.connectionId} value={c.connectionId}>
                            {c.consumerNumber} ({c.connectionType} · {c.category})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </FormField>
                <FormField
                  label="Official IndianOil Ref"
                  htmlFor="bk-official-ref"
                  hint="Optional — verify later under Booking Reference"
                >
                  <input
                    id="bk-official-ref"
                    value={bkOfficialRef}
                    onChange={(e) => {
                      setBkOfficialRef(e.target.value);
                      resetBookingIdemKey();
                    }}
                    placeholder="Official IndianOil booking ref"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Booking Status" htmlFor="bk-status" required>
                  <select
                    id="bk-status"
                    value={bkStatus}
                    onChange={(e) => {
                      setBkStatus(e.target.value as LpgBookingStatus);
                      resetBookingIdemKey();
                    }}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Pending Verification</option>
                    <option>Draft</option>
                    <option>Booked</option>
                    <option>Delivered</option>
                  </select>
                </FormField>
                <FormField label="Payment Mode" htmlFor="bk-pay-mode" required>
                  <select
                    id="bk-pay-mode"
                    value={bkPayMode}
                    onChange={(e) => {
                      setBkPayMode(e.target.value as typeof bkPayMode);
                      resetBookingIdemKey();
                    }}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>Due</option>
                    <option>Cash</option>
                    <option>UPI</option>
                    <option>Bank Transfer</option>
                  </select>
                </FormField>
                <FormField label="Cylinder Amount (₹)" htmlFor="bk-cyl-amt">
                  <input
                    id="bk-cyl-amt"
                    type="number"
                    min={0}
                    value={bkCylAmt}
                    onChange={(e) => {
                      setBkCylAmt(e.target.value);
                      resetBookingIdemKey();
                    }}
                    placeholder="0"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Local Shop Fee (₹)" htmlFor="bk-fee-amt">
                  <input
                    id="bk-fee-amt"
                    type="number"
                    min={0}
                    value={bkFeeAmt}
                    onChange={(e) => {
                      setBkFeeAmt(e.target.value);
                      resetBookingIdemKey();
                    }}
                    placeholder="0"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Notes" htmlFor="bk-notes" className="md:col-span-2">
                  <input
                    id="bk-notes"
                    value={bkNotes}
                    onChange={(e) => {
                      setBkNotes(e.target.value);
                      resetBookingIdemKey();
                    }}
                    placeholder="Optional booking notes"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={submittingBooking}
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {submittingBooking ? 'Saving...' : 'Create Booking'}
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <LpgTableToolbar
              idPrefix="lpg-bookings"
              pageSize={bookingsPagination.pageSize}
              onPageSizeChange={bookingsPagination.setPageSize}
              page={bookingsPagination.page}
              totalPages={bookingsPagination.totalPages}
              startIndex={bookingsPagination.startIndex}
              endIndex={bookingsPagination.endIndex}
              total={bookingsPagination.total}
              onPageChange={bookingsPagination.setPage}
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">Internal ERP Ref &amp; Customer</th>
                    <th className="px-4 py-2.5">Official Ref</th>
                    <th className="px-4 py-2.5">Dates</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {bookingsPagination.slice.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No LPG bookings yet.</td></tr>
                  ) : bookingsPagination.slice.map((b) => {
                    const conn = connectionMap.get(b.connectionId);
                    const cust = customerMap.get(b.customerId) || { customerId: b.customerId };
                    const isCancelled = b.status === 'Cancelled';
                    return (
                      <tr key={b.bookingId} className={isCancelled ? 'bg-red-50/40 dark:bg-red-950/15' : undefined}>
                        <td className="px-4 py-2.5 min-w-[240px] max-w-[360px]">
                          <div className="font-mono font-semibold text-slate-900 dark:text-white">{b.internalErpRef}</div>
                          <div className="mt-0.5">
                            <LpgCustomerLabel customer={cust} consumerNumber={conn?.consumerNumber} compact />
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono">
                          {b.officialBookingRef || 'Pending Verification'}
                          <div className="text-[11px] text-amber-700 dark:text-amber-400">{b.refVerificationStatus}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">
                          B: {b.bookingDate}
                          <div className="text-[11px] text-slate-500">D: {b.deliveryDate ?? '—'}</div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className={`font-semibold ${isCancelled ? 'text-red-700 dark:text-red-400 uppercase tracking-wide' : 'text-slate-800 dark:text-slate-100'}`}>
                            {isCancelled ? 'CANCELLED' : b.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          ₹{b.cylinderAmount} + ₹{b.serviceFee}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {canOperate && b.status !== 'Delivered' && !isCancelled && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void lpgApi.updateBookingStatus(b.bookingId, { status: 'Delivered' }).then(() => onRefresh('Marked Delivered.')).catch((err) => onError((err as Error).message))}
                                  className="px-2 py-1 rounded bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
                                >
                                  Deliver
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void lpgApi.updateBookingStatus(b.bookingId, { status: 'Cancelled' }).then(() => onRefresh('Booking Cancelled.')).catch((err) => onError((err as Error).message))}
                                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-semibold cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => setReceiptTarget(buildBookingReceiptInput(b))}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                            >
                              <Printer className="h-3 w-3" /> Receipt
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'booking-ref' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={refSearchQ}
                onChange={(e) => {
                  setRefSearchQ(e.target.value);
                  refPagination.resetPage();
                }}
                placeholder="Search Internal Ref, Official Ref, CRM ID, name, mobile, PIN, or Consumer No..."
                className={`${LPG_INPUT_CLASS} pl-8 h-9`}
              />
            </div>
            <label htmlFor="bk-ref-status-filter" className="text-slate-600 dark:text-slate-300 font-medium">
              Verification
            </label>
            <select
              id="bk-ref-status-filter"
              value={refStatusFilter}
              onChange={(e) => {
                setRefStatusFilter(e.target.value as 'All' | LpgRefVerificationStatus);
                refPagination.resetPage();
              }}
              className="h-9 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="All">All</option>
              <option value="Pending Verification">Pending Verification</option>
              <option value="Verified">Verified</option>
              <option value="Mismatch">Mismatch</option>
            </select>
          </div>
          <LpgTableToolbar
            idPrefix="lpg-booking-ref"
            pageSize={refPagination.pageSize}
            onPageSizeChange={refPagination.setPageSize}
            page={refPagination.page}
            totalPages={refPagination.totalPages}
            startIndex={refPagination.startIndex}
            endIndex={refPagination.endIndex}
            total={refPagination.total}
            onPageChange={refPagination.setPage}
          />
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-2.5">Internal ERP Ref &amp; Customer</th>
                  <th className="px-4 py-2.5">Official IndianOil Booking Ref</th>
                  <th className="px-4 py-2.5">Remark</th>
                  <th className="px-4 py-2.5">Verification</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {refPagination.slice.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No bookings to verify.</td></tr>
                ) : refPagination.slice.map((b) => {
                  const draft = refDrafts[b.bookingId] ?? b.officialBookingRef;
                  const noteDraft = refNoteDrafts[b.bookingId] ?? '';
                  const conn = connectionMap.get(b.connectionId);
                  const cust = customerMap.get(b.customerId) || { customerId: b.customerId };
                  const isCancelled = b.status === 'Cancelled';
                  return (
                    <tr key={b.bookingId} className={isCancelled ? 'bg-red-50/40 dark:bg-red-950/15' : undefined}>
                      <td className="px-4 py-2.5 min-w-[230px] max-w-[340px]">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold text-slate-900 dark:text-white">{b.internalErpRef}</span>
                          {isCancelled && (
                            <span className="text-[10px] font-bold text-red-700 dark:text-red-400 uppercase tracking-wide">
                              CANCELLED
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5">
                          <LpgCustomerLabel customer={cust} consumerNumber={conn?.consumerNumber} compact />
                        </div>
                      </td>
                      <td className="px-4 py-2.5 min-w-[180px]">
                        <FormField label="Official IndianOil Ref" htmlFor={`bk-ref-${b.bookingId}`}>
                          <input
                            id={`bk-ref-${b.bookingId}`}
                            disabled={!canOperate}
                            value={draft}
                            onChange={(e) => setRefDrafts((p) => ({ ...p, [b.bookingId]: e.target.value }))}
                            placeholder="Enter official ref"
                            className={`${LPG_INPUT_CLASS} font-mono`}
                          />
                        </FormField>
                      </td>
                      <td className="px-4 py-2.5 min-w-[160px]">
                        <FormField label="Remark" htmlFor={`bk-ref-note-${b.bookingId}`} hint="Optional">
                          <input
                            id={`bk-ref-note-${b.bookingId}`}
                            disabled={!canOperate}
                            value={noteDraft}
                            onChange={(e) => setRefNoteDrafts((p) => ({ ...p, [b.bookingId]: e.target.value }))}
                            placeholder="Optional remark"
                            className={LPG_INPUT_CLASS}
                          />
                        </FormField>
                      </td>
                      <td className="px-4 py-2.5 font-semibold whitespace-nowrap">{b.refVerificationStatus}</td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {canOperate && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void lpgApi
                                    .updateBookingRef(b.bookingId, {
                                      officialBookingRef: draft,
                                      refVerificationStatus: 'Verified',
                                      note: noteDraft,
                                    })
                                    .then(() => {
                                      setRefNoteDrafts((p) => ({ ...p, [b.bookingId]: '' }));
                                      return onRefresh('Reference verified.');
                                    })
                                    .catch((err) => onError((err as Error).message))
                                }
                                className="px-2.5 py-1 rounded bg-[#0D2A6C] text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Verify
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void lpgApi
                                    .updateBookingRef(b.bookingId, {
                                      officialBookingRef: draft,
                                      refVerificationStatus: 'Mismatch',
                                      note: noteDraft,
                                    })
                                    .then(() => {
                                      setRefNoteDrafts((p) => ({ ...p, [b.bookingId]: '' }));
                                      return onRefresh('Marked mismatch.');
                                    })
                                    .catch((err) => onError((err as Error).message))
                                }
                                className="px-2.5 py-1 rounded border border-red-300 text-red-700 dark:text-red-400 text-[11px] font-semibold cursor-pointer"
                              >
                                Mismatch
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => setReceiptTarget(buildBookingReceiptInput(b))}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                          >
                            <Printer className="h-3 w-3" /> Receipt
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'deliveries' && (
        <div className="space-y-4">
          {canOperate && (
            <form onSubmit={submitDelivery} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Record Cylinder Delivery</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Select Booking" htmlFor="dl-bk-id" required>
                  <select
                    id="dl-bk-id"
                    value={dlBkId || data.bookings[0]?.bookingId || ''}
                    onChange={(e) => setDlBkId(e.target.value)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="">Select Booking...</option>
                    {data.bookings.map((b) => (
                      <option key={b.bookingId} value={b.bookingId}>
                        {b.internalErpRef}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Delivery Staff" htmlFor="dl-staff">
                  <input
                    id="dl-staff"
                    value={dlStaff}
                    onChange={(e) => setDlStaff(e.target.value)}
                    placeholder="Staff name"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
                <FormField label="Filled Cylinder Serial Out" htmlFor="dl-serial-out">
                  <input
                    id="dl-serial-out"
                    value={dlSerialOut}
                    onChange={(e) => setDlSerialOut(e.target.value)}
                    placeholder="Filled cylinder serial"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="Empty Cylinder Serial In" htmlFor="dl-serial-in">
                  <input
                    id="dl-serial-in"
                    value={dlSerialIn}
                    onChange={(e) => setDlSerialIn(e.target.value)}
                    placeholder="Empty cylinder serial"
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                  <input
                    id="dl-empty-returned"
                    type="checkbox"
                    checked={dlEmptyReturned}
                    onChange={(e) => setDlEmptyReturned(e.target.checked)}
                  />
                  Empty cylinder returned (+1 Empty, -1 Filled)
                </label>
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer"
                >
                  Log Delivery
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <LpgTableToolbar
              idPrefix="lpg-deliveries"
              pageSize={deliveriesPagination.pageSize}
              onPageSizeChange={deliveriesPagination.setPageSize}
              page={deliveriesPagination.page}
              totalPages={deliveriesPagination.totalPages}
              startIndex={deliveriesPagination.startIndex}
              endIndex={deliveriesPagination.endIndex}
              total={deliveriesPagination.total}
              onPageChange={deliveriesPagination.setPage}
              rightSlot={
                <select
                  id="dl-status-filter"
                  aria-label="Filter delivery status"
                  value={dlStatusFilter}
                  onChange={(e) => {
                    setDlStatusFilter(e.target.value as typeof dlStatusFilter);
                    deliveriesPagination.resetPage();
                  }}
                  className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="ALL">All Deliveries</option>
                  <option value="PENDING">Pending Only</option>
                  <option value="Delivered">Delivered</option>
                </select>
              }
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">Delivery ID</th>
                    <th className="px-4 py-2.5">Consumer</th>
                    <th className="px-4 py-2.5">Serial Out / In</th>
                    <th className="px-4 py-2.5">Staff</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {deliveriesPagination.slice.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No deliveries logged yet.</td></tr>
                  ) : deliveriesPagination.slice.map((d) => {
                    const conn = connectionMap.get(d.connectionId);
                    const bk = bookingMap.get(d.bookingId);
                    const cust = customerMap.get(d.customerId) || {
                      customerId: d.customerId,
                      fullName: d.customerName,
                      consumerNumber: d.consumerNumber,
                    };
                    const dist = conn?.distributorId ? distributorMap.get(conn.distributorId) : undefined;
                    return (
                      <tr key={d.deliveryId}>
                        <td className="px-4 py-2.5 font-mono font-semibold whitespace-nowrap">{d.deliveryId}</td>
                        <td className="px-4 py-2.5 min-w-[220px] max-w-[340px]">
                          <LpgCustomerLabel customer={cust} consumerNumber={d.consumerNumber || conn?.consumerNumber} compact />
                        </td>
                        <td className="px-4 py-2.5 font-mono whitespace-nowrap">{d.cylinderSerialOut || '—'} / {d.cylinderSerialIn || '—'}</td>
                        <td className="px-4 py-2.5">{d.deliveryStaff || '—'}</td>
                        <td className="px-4 py-2.5 font-semibold whitespace-nowrap">
                          <div>{d.status}</div>
                          {d.cylinderStockApplied && (
                            <div className="text-[10px] font-normal text-emerald-700 dark:text-emerald-400">
                              Stock Applied ({d.cylinderMovementId || 'once'})
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              setReceiptTarget(
                                buildDeliveryReceiptInput({
                                  deliveryId: d.deliveryId,
                                  bookingId: d.bookingId,
                                  linkedBookingRef: bk?.internalErpRef,
                                  officialBookingRef: bk?.officialBookingRef,
                                  deliveryDate: d.deliveryDate,
                                  cylinderSerialOut: d.cylinderSerialOut,
                                  cylinderSerialIn: d.cylinderSerialIn,
                                  deliveryStaff: d.deliveryStaff,
                                  status: d.status,
                                  receiverNote: d.receiverNote,
                                  consumerNumber: d.consumerNumber || conn?.consumerNumber,
                                  lpgId: conn?.lpgId,
                                  svNumber: conn?.svNumber,
                                  distributorLabel: dist ? `${dist.name}${dist.code ? ` (${dist.code})` : ''}` : '',
                                  customer: cust,
                                })
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                          >
                            <Printer className="h-3 w-3" /> Receipt
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Cylinder Register (Filled / Empty &amp; Holder)
                </h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Updated automatically once per delivery (never counted twice). Manual adjustments require a reason.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {cylinderStock.map((row) => (
                <div
                  key={row.variant}
                  className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1"
                >
                  <p className="font-semibold text-slate-900 dark:text-white">{row.variant}</p>
                  <p className="font-mono tabular-nums text-sm">
                    Filled: <strong>{row.filled}</strong> · Empty: <strong>{row.empty}</strong>
                  </p>
                </div>
              ))}
            </div>

            {canOperate && (
              <form onSubmit={submitCylinderAdjustment} className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-3">
                <h3 className="font-semibold text-slate-900 dark:text-white">Manual Cylinder Stock Adjustment</h3>
                <div className={LPG_FORM_GRID_CLASS}>
                  <FormField label="Cylinder Variant" htmlFor="cyl-variant" required>
                    <select
                      id="cyl-variant"
                      value={cylVariant}
                      onChange={(e) => setCylVariant(e.target.value as LpgCylinderVariant)}
                      className={LPG_INPUT_CLASS}
                    >
                      {LPG_CYLINDER_VARIANTS.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </FormField>
                  <FormField label="Filled Δ" htmlFor="cyl-filled-delta" hint="Use + to add, - to deduct">
                    <input
                      id="cyl-filled-delta"
                      type="number"
                      step={1}
                      value={cylFilledDelta}
                      onChange={(e) => setCylFilledDelta(e.target.value)}
                      className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </FormField>
                  <FormField label="Empty Δ" htmlFor="cyl-empty-delta" hint="Use + to add, - to deduct">
                    <input
                      id="cyl-empty-delta"
                      type="number"
                      step={1}
                      value={cylEmptyDelta}
                      onChange={(e) => setCylEmptyDelta(e.target.value)}
                      className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </FormField>
                  <FormField label="Holder Type" htmlFor="cyl-holder-type" required>
                    <select
                      id="cyl-holder-type"
                      value={cylHolderType}
                      onChange={(e) => {
                        const next = e.target.value as LpgCylinderHolderType;
                        setCylHolderType(next);
                        if (!cylHolderName.trim() || cylHolderName === 'Main Godown') {
                          setCylHolderName(next === 'Godown' ? 'Main Godown' : '');
                        }
                      }}
                      className={LPG_INPUT_CLASS}
                    >
                      <option value="Godown">Godown</option>
                      <option value="Staff">Staff</option>
                      <option value="Customer">Customer</option>
                      <option value="Distributor">Distributor</option>
                    </select>
                  </FormField>
                  <FormField label="Holder Name" htmlFor="cyl-holder-name" required>
                    <input
                      id="cyl-holder-name"
                      value={cylHolderName}
                      onChange={(e) => setCylHolderName(e.target.value)}
                      placeholder="Godown / Staff / Customer / Distributor name"
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                  <FormField label="Reason (Required)" htmlFor="cyl-reason" required className="md:col-span-2">
                    <input
                      id="cyl-reason"
                      value={cylReason}
                      onChange={(e) => setCylReason(e.target.value)}
                      placeholder="e.g. Opening stock count / distributor refill receipt / damaged return"
                      className={LPG_INPUT_CLASS}
                    />
                  </FormField>
                </div>
                <button
                  type="submit"
                  disabled={adjustingCyl || !cylReason.trim()}
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {adjustingCyl ? 'Saving...' : 'Record Adjustment'}
                </button>
              </form>
            )}

            <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
              <LpgTableToolbar
                idPrefix="lpg-cylinders"
                pageSize={cylinderMovementsPagination.pageSize}
                onPageSizeChange={cylinderMovementsPagination.setPageSize}
                page={cylinderMovementsPagination.page}
                totalPages={cylinderMovementsPagination.totalPages}
                startIndex={cylinderMovementsPagination.startIndex}
                endIndex={cylinderMovementsPagination.endIndex}
                total={cylinderMovementsPagination.total}
                onPageChange={cylinderMovementsPagination.setPage}
              />
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3 py-2">Movement ID</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Source</th>
                      <th className="px-3 py-2">Variant</th>
                      <th className="px-3 py-2">Filled Δ</th>
                      <th className="px-3 py-2">Empty Δ</th>
                      <th className="px-3 py-2">Holder</th>
                      <th className="px-3 py-2">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {cylinderMovementsPagination.slice.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-3 py-6 text-center text-slate-500">
                          No cylinder movements recorded yet.
                        </td>
                      </tr>
                    ) : (
                      cylinderMovementsPagination.slice.map((m) => (
                        <tr key={m.movementId}>
                          <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap">{m.movementId}</td>
                          <td className="px-3 py-2 font-mono whitespace-nowrap">{m.date}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {m.sourceType === 'DELIVERY' ? 'Delivery' : 'Manual Adjustment'}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">{m.variant}</td>
                          <td className="px-3 py-2 font-mono tabular-nums">
                            {m.filledDelta > 0 ? `+${m.filledDelta}` : m.filledDelta}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums">
                            {m.emptyDelta > 0 ? `+${m.emptyDelta}` : m.emptyDelta}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {m.holderType}: {m.holderName}
                          </td>
                          <td className="px-3 py-2">{m.reason}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'reminders' && (
        <div className="space-y-4">
          {canManage && (
            <form onSubmit={submitReminderRule} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Reminder Engine Rule Configuration (Admin / Manager)</h2>
              <div className={LPG_FORM_GRID_CLASS}>
                <FormField label="Calculation Basis" htmlFor="rem-basis" required>
                  <select
                    id="rem-basis"
                    value={rBasis}
                    onChange={(e) => setRBasis(e.target.value as LpgReminderBasis)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option value="Delivery Date">Basis B: Delivery Date</option>
                    <option value="Booking Date">Basis A: Booking Date</option>
                  </select>
                </FormField>
                <FormField label="Connection Scope" htmlFor="rem-scope" required>
                  <select
                    id="rem-scope"
                    value={rScope}
                    onChange={(e) => setRScope(e.target.value as LpgReminderScope)}
                    className={LPG_INPUT_CLASS}
                  >
                    <option>All Domestic</option>
                    <option>All Connections</option>
                    <option>Ujjwala Only</option>
                    <option>Commercial Only</option>
                  </select>
                </FormField>
                <FormField
                  label="Interval Days"
                  htmlFor="rem-interval"
                  required
                  hint="Typical: 25, 45, or custom (1–365)"
                >
                  <input
                    id="rem-interval"
                    type="number"
                    min={1}
                    max={365}
                    value={rInterval}
                    onChange={(e) => setRInterval(e.target.value)}
                    placeholder="25"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField
                  label="Advance Reminder Days"
                  htmlFor="rem-advance"
                  required
                  hint="Typical: 3, 7, or 10 days before due"
                >
                  <input
                    id="rem-advance"
                    type="number"
                    min={0}
                    max={90}
                    value={rAdvance}
                    onChange={(e) => setRAdvance(e.target.value)}
                    placeholder="3"
                    className={`${LPG_INPUT_CLASS} font-mono tabular-nums`}
                  />
                </FormField>
                <FormField label="Effective Date" htmlFor="rem-effective" required>
                  <input
                    id="rem-effective"
                    type="date"
                    value={rEffective}
                    onChange={(e) => setREffective(e.target.value)}
                    className={`${LPG_INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField
                  label="Reason for Rule Change"
                  htmlFor="rem-reason"
                  required
                  hint="Required for rule version history"
                  className="md:col-span-2"
                >
                  <input
                    id="rem-reason"
                    value={rReason}
                    onChange={(e) => setRReason(e.target.value)}
                    placeholder="Enter reason for updating reminder rule"
                    className={LPG_INPUT_CLASS}
                  />
                </FormField>
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-[#0D2A6C] hover:bg-[#091f50] text-white font-semibold cursor-pointer whitespace-nowrap"
                >
                  Save New Version
                </button>
              </div>
            </form>
          )}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <LpgTableToolbar
              idPrefix="lpg-reminders"
              pageSize={remindersPagination.pageSize}
              onPageSizeChange={remindersPagination.setPageSize}
              page={remindersPagination.page}
              totalPages={remindersPagination.totalPages}
              startIndex={remindersPagination.startIndex}
              endIndex={remindersPagination.endIndex}
              total={remindersPagination.total}
              onPageChange={remindersPagination.setPage}
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5">Consumer</th>
                    <th className="px-4 py-2.5">Basis Date</th>
                    <th className="px-4 py-2.5">Remind On</th>
                    <th className="px-4 py-2.5">Due Date</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Ignored Draft/Cancel</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {remindersPagination.slice.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-500">No reminders computed yet.</td></tr>
                  ) : remindersPagination.slice.map((r) => {
                    const conn = connectionMap.get(r.connectionId);
                    const cust = customerMap.get(r.customerId) || {
                      customerId: r.customerId,
                      fullName: r.customerName,
                      consumerNumber: r.consumerNumber,
                    };
                    const dist = conn?.distributorId ? distributorMap.get(conn.distributorId) : undefined;
                    return (
                      <tr key={r.connectionId}>
                        <td className="px-4 py-2.5 min-w-[220px] max-w-[340px]">
                          <LpgCustomerLabel customer={cust} consumerNumber={r.consumerNumber || conn?.consumerNumber} compact />
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">{r.basisDate}</td>
                        <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">{r.remindOnDate}</td>
                        <td className="px-4 py-2.5 font-mono tabular-nums font-semibold whitespace-nowrap">{r.dueDate}</td>
                        <td className="px-4 py-2.5 font-semibold whitespace-nowrap">{r.status}</td>
                        <td className="px-4 py-2.5 tabular-nums">{r.ignoredDraftCancelledCount}</td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {(() => {
                            const waOptOut = Boolean(
                              conn?.whatsappOptOut ||
                                ('lpgProfile' in cust ? cust.lpgProfile?.whatsappOptOut : false)
                            );
                            const mobile =
                              ('whatsapp' in cust && cust.whatsapp) ||
                              ('mobile' in cust ? cust.mobile : '') ||
                              '';
                            const waText = buildBookingReminderWhatsAppText({
                              customerName: r.customerName || ('fullName' in cust ? cust.fullName : ''),
                              consumerNumber: r.consumerNumber || conn?.consumerNumber,
                              dueDate: r.dueDate,
                              remindOnDate: r.remindOnDate,
                              status: r.status,
                            });
                            const wa = buildLpgWhatsAppUrl({
                              mobile,
                              optOut: waOptOut,
                              message: waText,
                            });
                            return (
                              <div className="inline-flex items-center gap-1">
                                {wa.ok ? (
                                  <a
                                    href={wa.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Open WhatsApp reminder in Bengali (press Send manually)"
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-[11px] font-semibold"
                                  >
                                    <MessageCircle className="h-3 w-3" /> WhatsApp
                                  </a>
                                ) : (
                                  <span
                                    title={
                                      wa.reason === 'OPTED_OUT'
                                        ? 'Customer opted out of WhatsApp reminders'
                                        : wa.reason === 'MISSING_MOBILE'
                                          ? 'Mobile number missing in CRM'
                                          : 'Invalid Indian mobile number'
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-400 text-[11px] cursor-not-allowed"
                                  >
                                    <MessageCircle className="h-3 w-3" />
                                    {wa.reason === 'OPTED_OUT'
                                      ? 'Opted Out'
                                      : wa.reason === 'MISSING_MOBILE'
                                        ? 'No Mobile'
                                        : 'Invalid Mobile'}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReceiptTarget(
                                      buildReminderReceiptInput({
                                        connectionId: r.connectionId,
                                        consumerNumber: r.consumerNumber || conn?.consumerNumber,
                                        lpgId: conn?.lpgId,
                                        svNumber: conn?.svNumber,
                                        distributorLabel: dist ? `${dist.name}${dist.code ? ` (${dist.code})` : ''}` : '',
                                        customer: cust,
                                        basis: r.basis,
                                        basisDate: r.basisDate,
                                        remindOnDate: r.remindOnDate,
                                        dueDate: r.dueDate,
                                        intervalDays: r.intervalDays,
                                        advanceDays: r.advanceDays,
                                        ruleVersion: r.ruleVersion,
                                        status: r.status,
                                      })
                                    )
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Printer className="h-3 w-3" /> Receipt
                                </button>
                              </div>
                            );
                          })()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden text-xs">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Suraksha Hose Replacement Due List
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {data.hoseDue?.intervalConfigured
                    ? `Interval from Settings: ${data.hoseDue.intervalMonths} month(s) · Connections without hose date: ${data.hoseDue.missingDateCount}`
                    : 'Interval not configured in Settings — no default interval is assumed.'}
                </p>
              </div>
              {canManage && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('settings')}
                  className="text-xs font-semibold text-[#0D2A6C] dark:text-amber-400 hover:underline cursor-pointer"
                >
                  Configure Interval in Settings
                </button>
              )}
            </div>
            {!data.hoseDue?.intervalConfigured ? (
              <div className="p-4 text-amber-900 dark:text-amber-200 bg-amber-50/70 dark:bg-amber-950/30">
                Set the Suraksha hose replacement interval (months) in LPG Settings to compute the due list. Connections with missing replacement dates ({data.hoseDue?.missingDateCount ?? 0}) can be updated on the LPG Connections tab.
              </div>
            ) : (
              <>
                <LpgTableToolbar
                  idPrefix="lpg-hose-due"
                  pageSize={hoseDuePagination.pageSize}
                  onPageSizeChange={hoseDuePagination.setPageSize}
                  page={hoseDuePagination.page}
                  totalPages={hoseDuePagination.totalPages}
                  startIndex={hoseDuePagination.startIndex}
                  endIndex={hoseDuePagination.endIndex}
                  total={hoseDuePagination.total}
                  onPageChange={hoseDuePagination.setPage}
                  rightSlot={
                    <select
                      id="hose-due-filter"
                      aria-label="Filter Suraksha hose due status"
                      value={hoseDueFilter}
                      onChange={(e) => {
                        setHoseDueFilter(e.target.value as typeof hoseDueFilter);
                        hoseDuePagination.resetPage();
                      }}
                      className="h-7 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      <option value="ALL">All Tracked</option>
                      <option value="DUE_ONLY">Overdue &amp; Due Soon</option>
                    </select>
                  }
                />
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="px-4 py-2.5">Consumer</th>
                        <th className="px-4 py-2.5">Last Replaced</th>
                        <th className="px-4 py-2.5">Interval</th>
                        <th className="px-4 py-2.5">Next Due</th>
                        <th className="px-4 py-2.5">Days Until Due</th>
                        <th className="px-4 py-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {hoseDuePagination.slice.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                            No connections have a recorded Suraksha hose replacement date yet.
                          </td>
                        </tr>
                      ) : (
                        hoseDuePagination.slice.map((item) => (
                          <tr key={item.connectionId}>
                            <td className="px-4 py-2.5">
                              <div className="font-semibold text-slate-900 dark:text-white">{item.customerName}</div>
                              <div className="text-[11px] font-mono text-slate-500">{item.consumerNumber}</div>
                            </td>
                            <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">{item.lastReplacedDate}</td>
                            <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">{item.intervalMonths} mo</td>
                            <td className="px-4 py-2.5 font-mono font-semibold tabular-nums whitespace-nowrap">{item.nextDueDate}</td>
                            <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">{item.daysUntilDue}</td>
                            <td
                              className={`px-4 py-2.5 font-semibold whitespace-nowrap ${
                                item.status === 'Overdue'
                                  ? 'text-red-700 dark:text-red-400'
                                  : item.status === 'Due Soon'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {item.status}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      <Modal
        isOpen={duplicateWarningState !== null}
        onClose={() => {
          if (!submittingOverride) {
            setDuplicateWarningState(null);
            setOverrideReason('');
          }
        }}
        title="Duplicate / Minimum-Gap Booking Warning"
        subtitle="Enforced by server before assigning a booking reference number."
        size="md"
        footer={
          isAdmin ? (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  setDuplicateWarningState(null);
                  setOverrideReason('');
                }}
                disabled={submittingOverride}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={submittingOverride}
                onClick={() => void handleConfirmAdminOverride()}
              >
                Override &amp; Create Booking
              </Button>
            </>
          ) : (
            <Button
              variant="secondary"
              onClick={() => {
                setDuplicateWarningState(null);
                setOverrideReason('');
              }}
            >
              Close
            </Button>
          )
        }
      >
        <div className="space-y-3 text-xs">
          <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-1.5 text-amber-900 dark:text-amber-200">
            {(duplicateWarningState?.warnings ?? []).map((w, idx) => (
              <p key={`${w.code}-${idx}`} className="font-medium">
                {w.message}
              </p>
            ))}
          </div>
          {isAdmin ? (
            <FormField
              label="Override Reason"
              htmlFor="bk-override-reason"
              required
              hint="Recorded in the immutable audit log and booking event history."
            >
              <textarea
                id="bk-override-reason"
                rows={3}
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Explain why this duplicate or early booking should be allowed"
                className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-600"
              />
            </FormField>
          ) : (
            <p className="text-slate-600 dark:text-slate-300 font-medium">
              Admin override with a reason is required.
            </p>
          )}
        </div>
      </Modal>

      <LpgReceiptModal
        isOpen={receiptTarget !== null}
        onClose={() => setReceiptTarget(null)}
        receipt={receiptTarget}
      />
    </>
  );
};
