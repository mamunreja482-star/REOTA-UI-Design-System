import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Bell,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  FilePlus2,
  FileText,
  FolderClock,
  Home,
  Hourglass,
  Monitor,
  Printer,
  Receipt,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
  Zap,
} from 'lucide-react';
import {
  ApplicationRecord,
  CustomerRecord,
  DashboardPreferenceConfig,
  ErpDashboardSummary,
  NotificationItem,
  PageKey,
  ServiceRateItem,
  TransactionRecord,
  UserProfile,
} from '../modules/types';
import { QuickCreateMode } from '../components/QuickCreateModal';
import { CscAdminDashboardKpis } from '../../shared/cscTypes';
import { cscApi } from '../services/cscApi';
import { appointmentApi } from '../services/appointmentApi';
import { SecurityApiError } from '../services/securityApi';
import { extractFriendlyErrorMessage } from '../services/firebase';
import { formatDateIST, formatINR, getTodayIsoIST } from '../services/formatters';
import { useServicesStore } from '../services/servicesStore';
import { API_SYNC_TOPICS } from '../services/realtimeApiSync';
import { useCloudSync } from '../services/cloudSync';
import {
  CollectionRangeDays,
  CollectionsOverviewChart,
  DailyCollectionPoint,
} from '../components/dashboard/CollectionsOverviewChart';
import { TodaysWorkTable } from '../components/dashboard/TodaysWorkTable';

interface DashboardPageProps {
  currentUser?: UserProfile;
  dashboardPreferences?: DashboardPreferenceConfig;
  serviceRates?: ServiceRateItem[];
  pendingApprovalsCount?: number;
  erpSummary?: ErpDashboardSummary | null;
  customers: CustomerRecord[];
  applications: ApplicationRecord[];
  transactions: TransactionRecord[];
  notifications?: NotificationItem[];
  onNavigate: (page: PageKey) => void;
  onOpenApplicationScope?: (scope: string, appNo?: string) => void;
  onOpenApplicationBill?: (appNo: string) => void;
  onOpenCustomerProfile?: (customerId: string) => void;
  onRefreshErp?: () => Promise<boolean | void> | void;
  onOpenQuickCreate: (mode: QuickCreateMode) => void;
  onSelectApplication: (app: ApplicationRecord) => void;
  onMarkNotificationRead?: (notifId: number) => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface UnifiedNotifRow {
  id: string;
  numericId?: number;
  title: string;
  message: string;
  category: 'Payment' | 'Application' | 'System' | 'Alert';
  isRead: boolean;
  createdAt: string;
}

function getFirstName(fullName?: string): string {
  const clean = (fullName || 'Team Member').trim();
  const first = clean.split(/\s+/).filter(Boolean)[0];
  return first || 'Team';
}

function getGreetingIST(): string {
  try {
    const hourStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      hour12: false,
    }).format(new Date());
    const hour = Number(hourStr);
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  } catch {
    return 'Good day';
  }
}

function formatReadableDateFromIso(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return formatDateIST(new Date());
  const dt = new Date(Date.UTC(y, m - 1, d, 6, 0, 0));
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      month: 'short',
      day: '2-digit',
      year: 'numeric',
    }).format(dt);
  } catch {
    return isoDate;
  }
}

function formatShortDayFromIso(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d, 6, 0, 0));
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      day: '2-digit',
    }).format(dt);
  } catch {
    return isoDate.slice(5);
  }
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function extractIsoDateIST(rawDate?: string): string {
  if (!rawDate) return '';
  const trimmed = String(rawDate).trim();
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(parsed);
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      const d = parts.find((p) => p.type === 'day')?.value;
      if (y && m && d) return `${y}-${m}-${d}`;
    } catch {
      // Fallback
    }
  }
  return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : '';
}

function formatWholeINR(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(safe);
}

function formatCompactCount(n: number): string {
  return new Intl.NumberFormat('en-IN').format(Math.max(0, Math.round(n)));
}

function formatRelativeTime(isoDate: string): string {
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  return `${days}d ago`;
}

function calcTrendPct(current: number, previous: number): number | null {
  if (previous <= 0 && current <= 0) return null;
  if (previous <= 0) return 100;
  return ((current - previous) / previous) * 100;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  currentUser,
  pendingApprovalsCount = 0,
  erpSummary,
  customers,
  applications,
  transactions,
  notifications = [],
  onNavigate,
  onOpenApplicationScope,
  onOpenApplicationBill,
  onRefreshErp,
  onOpenQuickCreate,
  onSelectApplication,
  onMarkNotificationRead,
  onShowToast,
}) => {
  const cloudSync = useCloudSync();
  const [selectedDateIso, setSelectedDateIso] = useState<string>(() => getTodayIsoIST(0));
  const [chartRangeDays, setChartRangeDays] = useState<CollectionRangeDays>(7);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [cscKpis, setCscKpis] = useState<CscAdminDashboardKpis | null>(null);
  const [appointmentsSummary, setAppointmentsSummary] = useState<{
    totalActive: number;
    remaining: number;
    confirmed: number;
  } | null>(null);

  const role = currentUser?.role ?? 'ADMIN';
  const {
    stats: unifiedStats,
    refreshServices: refreshUnifiedServices,
    refreshStats: refreshUnifiedStats,
  } = useServicesStore();

  const canAccess = useCallback(
    (requiredPermission?: string) => {
      if (!requiredPermission) return true;
      if (role === 'ADMIN') return true;
      return Boolean(currentUser?.permissions?.[requiredPermission]);
    },
    [role, currentUser?.permissions]
  );

  const loadCscKpis = useCallback(
    async (opts?: { notifyOnError?: boolean }): Promise<{ ok: boolean; error?: string }> => {
      if (role === 'CUSTOMER') return { ok: true };
      try {
        const [res] = await Promise.all([
          cscApi.getDashboardKpis({}),
          refreshUnifiedStats({}).catch(() => null),
          refreshUnifiedServices().catch(() => null),
        ]);
        setCscKpis(res.data);
        return { ok: true };
      } catch (err) {
        if (err instanceof SecurityApiError && err.status === 401) {
          return { ok: false };
        }
        const msg = extractFriendlyErrorMessage(err, 'Failed to load CSC operational KPIs.');
        if (opts?.notifyOnError) {
          onShowToast('error', 'CSC Dashboard Metrics Unavailable', msg);
        }
        return { ok: false, error: msg };
      }
    },
    [role, onShowToast, refreshUnifiedServices, refreshUnifiedStats]
  );

  const loadAppointmentsCount = useCallback(
    async (dateIso: string): Promise<{ ok: boolean; error?: string }> => {
      if (role === 'CUSTOMER') return { ok: true };
      try {
        const res = await appointmentApi.listAppointments({ date: dateIso });
        const summary = res.data?.summary;
        if (summary) {
          setAppointmentsSummary({
            totalActive: summary.totalActiveForDate ?? 0,
            remaining: summary.remainingForDate ?? 0,
            confirmed: summary.confirmedCount ?? 0,
          });
        } else {
          setAppointmentsSummary({
            totalActive: res.data?.appointments?.length ?? 0,
            remaining: 0,
            confirmed: 0,
          });
        }
        return { ok: true };
      } catch (err) {
        if (err instanceof SecurityApiError && (err.status === 401 || err.status === 403)) {
          return { ok: false };
        }
        return {
          ok: false,
          error: extractFriendlyErrorMessage(err, 'Failed to load appointments summary.'),
        };
      }
    },
    [role]
  );

  useEffect(() => {
    void loadCscKpis({ notifyOnError: true });
  }, [loadCscKpis]);

  useEffect(() => {
    void loadAppointmentsCount(selectedDateIso);
  }, [loadAppointmentsCount, selectedDateIso]);

  useEffect(() => {
    if (typeof window === 'undefined' || role === 'CUSTOMER') return;
    const topics = [
      API_SYNC_TOPICS.services,
      API_SYNC_TOPICS.csc,
      API_SYNC_TOPICS.serviceRates,
      API_SYNC_TOPICS.appointments,
      API_SYNC_TOPICS.reports,
    ];
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const handleSync = () => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        void loadCscKpis({ notifyOnError: false });
        void loadAppointmentsCount(selectedDateIso);
      }, 150);
    };
    for (const evt of topics) window.addEventListener(evt, handleSync);
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      for (const evt of topics) window.removeEventListener(evt, handleSync);
    };
  }, [role, loadCscKpis, loadAppointmentsCount, selectedDateIso]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const [erpResult, kpiResult, apptResult] = await Promise.allSettled([
        Promise.resolve(onRefreshErp?.()),
        loadCscKpis(),
        loadAppointmentsCount(selectedDateIso),
      ]);
      const errors: string[] = [];
      if (erpResult.status === 'rejected') {
        if (!(erpResult.reason instanceof SecurityApiError && erpResult.reason.status === 401)) {
          errors.push(`ERP: ${extractFriendlyErrorMessage(erpResult.reason)}`);
        }
      } else if (erpResult.value === false) {
        errors.push('ERP workspace sync reported errors.');
      }
      if (kpiResult.status === 'rejected') {
        if (!(kpiResult.reason instanceof SecurityApiError && kpiResult.reason.status === 401)) {
          errors.push(`CSC KPIs: ${extractFriendlyErrorMessage(kpiResult.reason)}`);
        }
      } else if (!kpiResult.value.ok && kpiResult.value.error) {
        errors.push(`CSC KPIs: ${kpiResult.value.error}`);
      }
      if (apptResult.status === 'rejected') {
        if (!(apptResult.reason instanceof SecurityApiError && apptResult.reason.status === 401)) {
          errors.push(`Appointments: ${extractFriendlyErrorMessage(apptResult.reason)}`);
        }
      }
      if (errors.length > 0) {
        onShowToast('error', 'Dashboard Refresh Partial Error', errors.join(' | '));
      } else {
        onShowToast('info', 'Dashboard Refreshed', 'Live counters updated.');
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  // Merge ERP recent applications (if provided) with applications list without duplicates
  const allApplications = useMemo<ApplicationRecord[]>(() => {
    const byNo = new Map<string, ApplicationRecord>();
    for (const app of applications) {
      if (app.applicationNo) byNo.set(app.applicationNo, app);
    }
    if (erpSummary?.recentApplications) {
      for (const a of erpSummary.recentApplications) {
        const mapped: ApplicationRecord = {
          id: a.id,
          applicationNo: a.applicationNo,
          customerId: 0,
          customerCode: a.customerId,
          customerName: a.customerSnapshot.fullName,
          customerPhone: a.customerSnapshot.mobile,
          serviceName: a.serviceSnapshot.name,
          category: a.serviceSnapshot.categoryName,
          feeAmount: a.financialSummary.serviceCharge,
          paidAmount: a.financialSummary.totalPaid,
          assignedTo: a.assignedStaffId || 'Unassigned',
          status:
            a.status === 'Completed' || a.status === 'Approved'
              ? 'Completed'
              : a.status === 'On Hold' || a.status === 'Rejected' || a.status === 'Cancelled'
              ? 'On Hold'
              : a.status === 'Processing' || a.status === 'Under Review'
              ? 'Processing'
              : 'Pending',
          submittedAt: a.createdAt,
          dueDate: a.expectedCompletionDate,
          notes: `Live Status: ${a.status}`,
        };
        if (mapped.applicationNo && !byNo.has(mapped.applicationNo)) {
          byNo.set(mapped.applicationNo, mapped);
        }
      }
    }
    return Array.from(byNo.values()).sort((x, y) => {
      const tx = Date.parse(x.submittedAt || '') || 0;
      const ty = Date.parse(y.submittedAt || '') || 0;
      return ty - tx;
    });
  }, [erpSummary, applications]);

  // Unified paid transactions map by ISO date (combining transactions prop, erpSummary.recentPayments & cscKpis trend)
  const dailyTotalsMap = useMemo(() => {
    const map = new Map<string, { amount: number; count: number }>();
    const seenIds = new Set<string>();

    for (const txn of transactions) {
      if (txn.status !== 'Paid' || txn.type === 'Refund') continue;
      const key = `${txn.referenceNo || txn.id}`;
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      const iso = extractIsoDateIST(txn.recordedAt);
      if (!iso) continue;
      const prev = map.get(iso) || { amount: 0, count: 0 };
      map.set(iso, { amount: prev.amount + (Number(txn.amount) || 0), count: prev.count + 1 });
    }

    if (erpSummary?.recentPayments) {
      for (const p of erpSummary.recentPayments) {
        if (p.verificationStatus !== 'Confirmed') continue;
        const key = `${p.receiptNo || p.transactionId || p.id}`;
        if (seenIds.has(key)) continue;
        seenIds.add(key);
        const iso = extractIsoDateIST(p.recordedAt);
        if (!iso) continue;
        const prev = map.get(iso) || { amount: 0, count: 0 };
        map.set(iso, { amount: prev.amount + (Number(p.amount) || 0), count: prev.count + 1 });
      }
    }

    if (cscKpis?.dailySalesTrend) {
      for (const row of cscKpis.dailySalesTrend) {
        const iso = extractIsoDateIST(row.date);
        if (!iso) continue;
        const prev = map.get(iso);
        // Only fill days where transactions map didn't already capture higher/matching totals
        if (!prev || prev.amount === 0) {
          map.set(iso, {
            amount: Math.max(prev?.amount ?? 0, Number(row.collection ?? row.sales ?? 0)),
            count: Math.max(prev?.count ?? 0, Number(row.orders ?? 0)),
          });
        }
      }
    }

    return map;
  }, [transactions, erpSummary?.recentPayments, cscKpis?.dailySalesTrend]);

  // Chart daily points for selected range ending at selectedDateIso
  const chartPoints = useMemo<DailyCollectionPoint[]>(() => {
    const pts: DailyCollectionPoint[] = [];
    for (let i = chartRangeDays - 1; i >= 0; i--) {
      const isoDate = shiftIsoDate(selectedDateIso, -i);
      const bucket = dailyTotalsMap.get(isoDate) || { amount: 0, count: 0 };
      pts.push({
        isoDate,
        label: formatShortDayFromIso(isoDate),
        amount: bucket.amount,
        count: bucket.count,
      });
    }
    return pts;
  }, [chartRangeDays, selectedDateIso, dailyTotalsMap]);

  // Period totals for Collections Overview bottom strip
  const sumPeriod = useCallback(
    (endIso: string, days: number, offsetEnd = 0) => {
      let amount = 0;
      let count = 0;
      for (let i = 0; i < days; i++) {
        const iso = shiftIsoDate(endIso, -i - offsetEnd);
        const bucket = dailyTotalsMap.get(iso);
        if (bucket) {
          amount += bucket.amount;
          count += bucket.count;
        }
      }
      return { amount, count };
    },
    [dailyTotalsMap]
  );

  const thisWeekStats = useMemo(() => sumPeriod(selectedDateIso, 7, 0), [sumPeriod, selectedDateIso]);
  const prevWeekStats = useMemo(() => sumPeriod(selectedDateIso, 7, 7), [sumPeriod, selectedDateIso]);
  const thisMonthStats = useMemo(() => sumPeriod(selectedDateIso, 30, 0), [sumPeriod, selectedDateIso]);
  const prevMonthStats = useMemo(() => sumPeriod(selectedDateIso, 30, 30), [sumPeriod, selectedDateIso]);
  const rangeStats = useMemo(
    () => sumPeriod(selectedDateIso, chartRangeDays, 0),
    [sumPeriod, selectedDateIso, chartRangeDays]
  );
  const prevRangeStats = useMemo(
    () => sumPeriod(selectedDateIso, chartRangeDays, chartRangeDays),
    [sumPeriod, selectedDateIso, chartRangeDays]
  );

  // Top 6 KPI computations
  const todayIsoActual = getTodayIsoIST(0);
  const selectedDayBucket = dailyTotalsMap.get(selectedDateIso) || { amount: 0, count: 0 };
  const yesterdayBucket = dailyTotalsMap.get(shiftIsoDate(selectedDateIso, -1)) || {
    amount: 0,
    count: 0,
  };

  const todayCollection =
    selectedDateIso === todayIsoActual && erpSummary
      ? Math.max(erpSummary.kpis.todayCollection || 0, selectedDayBucket.amount)
      : selectedDayBucket.amount;
  const collectionTrend = calcTrendPct(todayCollection, yesterdayBucket.amount);

  const activeApplications = erpSummary
    ? erpSummary.kpis.activeApplications
    : allApplications.filter((a) => a.status === 'Processing' || a.status === 'Pending').length;

  const totalApprovalsPending =
    pendingApprovalsCount +
    (erpSummary?.reminders?.pendingCancellations ?? 0) +
    (erpSummary?.reminders?.pendingReassignments ?? 0);

  const totalCustomers = erpSummary ? erpSummary.kpis.totalCustomers : customers.length;

  const totalInvoicesCount = useMemo(() => {
    const paidTxnCount = transactions.filter((t) => t.status === 'Paid' && t.type !== 'Refund').length;
    const erpApps = erpSummary?.kpis?.totalApplications ?? 0;
    const cscOrders = cscKpis?.totalOrders ?? 0;
    return Math.max(paidTxnCount, erpApps, cscOrders, allApplications.length);
  }, [transactions, erpSummary?.kpis?.totalApplications, cscKpis?.totalOrders, allApplications.length]);

  const todayAppointmentsCount = appointmentsSummary?.totalActive ?? 0;

  const pendingPaymentsTotal = useMemo(() => {
    if (typeof erpSummary?.kpis?.totalOutstanding === 'number') {
      return Math.max(0, erpSummary.kpis.totalOutstanding);
    }
    return allApplications.reduce((sum, app) => sum + Math.max(0, app.feeAmount - app.paidAmount), 0);
  }, [erpSummary, allApplications]);

  const dueAppsCount = useMemo(
    () => allApplications.filter((a) => Math.max(0, a.feeAmount - a.paidAmount) > 0.009).length,
    [allApplications]
  );

  const pendingDocsCount = erpSummary?.reminders?.missingOrPendingDocs ?? 0;
  const pvcPendingCount = cscKpis?.pvcPendingOrders ?? 0;
  const followUpCount =
    (erpSummary?.reminders?.pendingFollowUps ?? 0) +
    (erpSummary?.reminders?.overdueSlaApplications ?? 0);

  const servicesCountLabel =
    unifiedStats.totalServices > 0 ? `${unifiedStats.totalServices} services` : 'Catalog';

  // Notifications feed (real props first, then erpSummary.recentNotifications)
  const displayNotifications = useMemo<UnifiedNotifRow[]>(() => {
    if (notifications.length > 0) {
      return notifications.slice(0, 6).map((n) => ({
        id: `n-${n.id}`,
        numericId: n.id,
        title: n.title,
        message: n.message,
        category: n.category,
        isRead: n.isRead,
        createdAt: n.createdAt,
      }));
    }
    if (erpSummary?.recentNotifications && erpSummary.recentNotifications.length > 0) {
      return erpSummary.recentNotifications.slice(0, 6).map((n) => ({
        id: `e-${n.id}`,
        title: n.eventKey || 'Workspace Notification',
        message: n.messagePreview || n.recipient || '',
        category: n.eventKey?.toLowerCase().includes('payment')
          ? 'Payment'
          : n.eventKey?.toLowerCase().includes('due')
          ? 'Alert'
          : 'Application',
        isRead: n.status === 'Delivered (Internal)',
        createdAt: n.createdAt,
      }));
    }
    return [];
  }, [notifications, erpSummary?.recentNotifications]);

  const unreadNotifCount = useMemo(() => {
    if (notifications.length > 0) {
      return notifications.filter((n) => !n.isRead).length;
    }
    return displayNotifications.filter((n) => !n.isRead).length;
  }, [notifications, displayNotifications]);

  const openDueScope = () => {
    if (onOpenApplicationScope) {
      onOpenApplicationScope('DUE_PENDING');
    } else {
      onNavigate('applications');
    }
  };

  const openDocsScope = () => {
    if (onOpenApplicationScope) {
      onOpenApplicationScope('DOCUMENTS_PENDING');
    } else {
      onNavigate('applications');
    }
  };

  const firstName = getFirstName(currentUser?.fullName);
  const greeting = getGreetingIST();
  const readableSelectedDate = formatReadableDateFromIso(selectedDateIso);

  const isErpOnline = cloudSync.status !== 'offline';
  const isSystemHealthy = cloudSync.status !== 'error' && cloudSync.status !== 'offline';

  const kpiCards = [
    {
      label: "Today's Collection",
      value: formatWholeINR(todayCollection),
      trend: collectionTrend,
      sub: collectionTrend === null ? 'No prior day data' : 'vs yesterday',
      icon: Wallet,
      iconBg: 'bg-gradient-to-br from-[#2563EB] to-[#1D4ED8] text-white',
      onClick: () => onNavigate('transactions'),
    },
    {
      label: 'Active Applications',
      value: formatCompactCount(activeApplications),
      trend: null as number | null,
      sub: `${formatCompactCount(erpSummary?.kpis?.pendingApplications ?? 0)} pending`,
      icon: Users,
      iconBg: 'bg-gradient-to-br from-[#22C55E] to-[#16A34A] text-white',
      onClick: () => onNavigate('applications'),
    },
    {
      label: 'Pending Approvals',
      value: formatCompactCount(totalApprovalsPending),
      trend: null as number | null,
      sub: totalApprovalsPending > 0 ? 'Requires review' : 'All caught up',
      icon: Hourglass,
      iconBg: 'bg-gradient-to-br from-[#F59E0B] to-[#D97706] text-white',
      onClick: () => onNavigate(canAccess('approvals.VIEW') ? 'approvals' : 'master-settings'),
    },
    {
      label: 'Total Customers',
      value: formatCompactCount(totalCustomers),
      trend: null as number | null,
      sub: 'Registered CRM profiles',
      icon: Users,
      iconBg: 'bg-gradient-to-br from-[#8B5CF6] to-[#6D28D9] text-white',
      onClick: () => onNavigate('customers'),
    },
    {
      label: 'Total Invoices',
      value: formatCompactCount(totalInvoicesCount),
      trend: null as number | null,
      sub: `${formatCompactCount(transactions.filter((t) => t.status === 'Paid').length)} paid receipts`,
      icon: CreditCard,
      iconBg: 'bg-gradient-to-br from-[#3B82F6] to-[#1E40AF] text-white',
      onClick: () => onNavigate('bills-receipts'),
    },
    {
      label: "Today's Appointments",
      value: formatCompactCount(todayAppointmentsCount),
      trend: null as number | null,
      sub:
        appointmentsSummary && appointmentsSummary.remaining > 0
          ? `${appointmentsSummary.remaining} slots open`
          : 'Counter bookings',
      icon: Calendar,
      iconBg: 'bg-gradient-to-br from-[#10B981] to-[#059669] text-white',
      onClick: () => onNavigate('appointments'),
    },
  ];

  const quickActions = [
    {
      label: 'New Customer',
      icon: UserPlus,
      iconColor: 'text-[#1D4ED8] dark:text-blue-400',
      onClick: () => onOpenQuickCreate('customer'),
      allowed: true,
    },
    {
      label: 'New Application',
      icon: FilePlus2,
      iconColor: 'text-[#16A34A] dark:text-emerald-400',
      onClick: () => onOpenQuickCreate('application'),
      allowed: true,
    },
    {
      label: 'Record Payment',
      icon: Wallet,
      iconColor: 'text-[#DC2626] dark:text-red-400',
      onClick: () => onNavigate('transactions'),
      allowed: canAccess('transactions.VIEW'),
    },
    {
      label: 'Generate Receipt',
      icon: Receipt,
      iconColor: 'text-[#1D4ED8] dark:text-blue-400',
      onClick: () => onNavigate('bills-receipts'),
      allowed: canAccess('transactions.VIEW'),
    },
    {
      label: 'Book Appointment',
      icon: CalendarPlus,
      iconColor: 'text-[#7C3AED] dark:text-violet-400',
      onClick: () => onNavigate('appointments'),
      allowed: canAccess('applications.VIEW'),
    },
    {
      label: 'Create Invoice',
      icon: FileText,
      iconColor: 'text-[#2563EB] dark:text-blue-400',
      onClick: () => onNavigate('bills-receipts'),
      allowed: canAccess('transactions.VIEW'),
    },
    {
      label: 'Add Expense',
      icon: CreditCard,
      iconColor: 'text-[#D97706] dark:text-amber-400',
      onClick: () => onNavigate('expenses'),
      allowed: canAccess('expenses.VIEW'),
    },
    {
      label: 'View Reports',
      icon: BarChart3,
      iconColor: 'text-[#059669] dark:text-emerald-400',
      onClick: () => onNavigate('reports'),
      allowed: canAccess('report.view'),
    },
  ].filter((a) => a.allowed);

  const reminderRows = [
    {
      title: 'Appointments Today',
      subtitle: `${todayAppointmentsCount} scheduled`,
      timing: 'All Day',
      icon: Calendar,
      iconBg: 'bg-blue-50 text-[#1D4ED8] dark:bg-blue-950/60 dark:text-blue-300',
      onClick: () => onNavigate('appointments'),
    },
    {
      title: 'Pending Approvals',
      subtitle: `${totalApprovalsPending} items`,
      timing: 'All Day',
      icon: Hourglass,
      iconBg: 'bg-amber-50 text-[#D97706] dark:bg-amber-950/60 dark:text-amber-300',
      onClick: () => onNavigate(canAccess('approvals.VIEW') ? 'approvals' : 'master-settings'),
    },
    {
      title: 'Due Payments',
      subtitle: `${formatWholeINR(pendingPaymentsTotal)} (${dueAppsCount} items)`,
      timing: 'Today',
      icon: Wallet,
      iconBg: 'bg-emerald-50 text-[#16A34A] dark:bg-emerald-950/60 dark:text-emerald-300',
      onClick: openDueScope,
    },
    {
      title: 'Pending Docs & PVC',
      subtitle: `${pendingDocsCount} docs · ${pvcPendingCount} PVC`,
      timing: 'Today',
      icon: FolderClock,
      iconBg: 'bg-sky-50 text-[#0284C7] dark:bg-sky-950/60 dark:text-sky-300',
      onClick: openDocsScope,
    },
    {
      title: 'Follow-ups / SLA',
      subtitle: `${followUpCount} items · ${servicesCountLabel}`,
      timing: 'This Week',
      icon: AlertTriangle,
      iconBg: 'bg-red-50 text-[#DC2626] dark:bg-red-950/60 dark:text-red-300',
      onClick: () => onNavigate('applications'),
    },
  ];

  return (
    <div className="space-y-3.5">
      {/* Row 0: Breadcrumb + Date Filter + Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400"
        >
          <Home className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
          <span className="font-bold text-[#0B132B] dark:text-white">Dashboard</span>
          <span aria-hidden="true">/</span>
          <span>Overview</span>
        </nav>

        <div className="flex items-center gap-2">
          <label className="relative inline-flex items-center h-8 px-3 rounded-lg bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 text-xs font-semibold text-[#0B132B] dark:text-slate-100 shadow-2xs cursor-pointer hover:border-[#0D2A6C]/50">
            <Calendar className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400 mr-2 shrink-0" />
            <span className="whitespace-nowrap tabular-nums">{readableSelectedDate}</span>
            <input
              type="date"
              aria-label="Filter dashboard date"
              value={selectedDateIso}
              onChange={(e) => {
                if (e.target.value) setSelectedDateIso(e.target.value);
              }}
              className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
            />
          </label>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            aria-label="Refresh dashboard"
            title="Refresh live counters"
            className="inline-flex items-center justify-center h-8 w-8 rounded-lg bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Row 1: Welcome Banner */}
      <section className="rounded-xl bg-gradient-to-r from-[#071B54] via-[#0E3184] to-[#1342A8] text-white px-4 sm:px-5 py-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3.5 min-w-0">
          <div
            className="h-11 w-11 rounded-xl bg-[#E61C24] shadow-inner flex items-center justify-center shrink-0"
            aria-hidden="true"
          >
            <Monitor className="h-6 w-6 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-[22px] font-bold tracking-tight leading-tight truncate">
              {greeting}, <span className="text-[#FF6B72]">{firstName}</span>
            </h1>
            <p className="text-xs sm:text-[13px] text-blue-100/90 truncate mt-0.5">
              Welcome to MUN COMPUTER ERP – Your Business Management Workspace
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold shadow-xs ${
              isErpOnline ? 'bg-[#E61C24] text-white' : 'bg-amber-600 text-white'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-white" aria-hidden="true" />
            {isErpOnline ? 'ERP Online' : 'ERP Offline'}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold shadow-xs ${
              isSystemHealthy ? 'bg-[#16A34A] text-white' : 'bg-amber-600 text-white'
            }`}
          >
            {isSystemHealthy ? (
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            )}
            {isSystemHealthy ? 'System Healthy' : 'Sync Issue'}
          </span>
        </div>
      </section>

      {/* Row 2: 6 KPI Cards */}
      <section
        className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3"
        aria-label="Key Operational Metrics"
      >
        {kpiCards.map((card) => {
          const Icon = card.icon;
          const isPositive = card.trend !== null && card.trend >= 0;
          return (
            <button
              key={card.label}
              type="button"
              onClick={card.onClick}
              className="text-left bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 hover:border-[#0D2A6C]/50 dark:hover:border-blue-500/50 rounded-xl px-3.5 py-3 shadow-2xs transition-colors cursor-pointer flex flex-col justify-between gap-2 min-w-0"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <span
                  className={`h-10 w-10 rounded-lg flex items-center justify-center shrink-0 shadow-xs ${card.iconBg}`}
                >
                  <Icon className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 leading-tight truncate">
                    {card.label}
                  </div>
                  <div className="mt-0.5 text-lg sm:text-[20px] font-extrabold font-mono tabular-nums text-[#0B132B] dark:text-white leading-tight truncate">
                    {card.value}
                  </div>
                </div>
              </div>

              <div className="text-[11px] font-semibold truncate flex items-center gap-1 tabular-nums">
                {card.trend !== null ? (
                  <>
                    <span
                      className={`inline-flex items-center gap-0.5 ${
                        isPositive
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-[#DC2626] dark:text-red-400'
                      }`}
                    >
                      {isPositive ? (
                        <TrendingUp className="h-3 w-3 shrink-0" />
                      ) : (
                        <TrendingDown className="h-3 w-3 shrink-0" />
                      )}
                      {isPositive ? '+' : ''}
                      {card.trend.toFixed(1)}%
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 font-medium truncate">
                      {card.sub}
                    </span>
                  </>
                ) : (
                  <span className="text-slate-500 dark:text-slate-400 font-medium truncate">
                    {card.sub}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </section>

      {/* Row 3: Collections Overview Chart | Quick Actions | Today's Reminders */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <div className="xl:col-span-6 flex flex-col">
          <CollectionsOverviewChart
            dailyPoints={chartPoints}
            rangeDays={chartRangeDays}
            onRangeChange={setChartRangeDays}
            thisWeekTotal={thisWeekStats.amount}
            thisMonthTotal={thisMonthStats.amount}
            previousWeekTotal={prevWeekStats.amount}
            previousMonthTotal={prevMonthStats.amount}
            totalTransactionsInRange={rangeStats.count}
            previousTransactionsInRange={prevRangeStats.count}
            onViewReports={canAccess('report.view') ? () => onNavigate('reports') : undefined}
          />
        </div>

        {/* Quick Actions Box */}
        <section
          className="xl:col-span-3 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl shadow-xs flex flex-col overflow-hidden"
          aria-label="Quick Actions"
        >
          <div className="bg-gradient-to-r from-[#0A1E56] via-[#0F2C74] to-[#0A1E56] px-4 py-2.5 flex items-center gap-2">
            <Zap className="h-4 w-4 text-amber-300 shrink-0" />
            <h2 className="text-[14px] font-bold text-white">Quick Actions</h2>
          </div>

          <div className="p-3 grid grid-cols-2 gap-2.5 flex-1">
            {quickActions.map((act) => {
              const Icon = act.icon;
              return (
                <button
                  key={act.label}
                  type="button"
                  onClick={act.onClick}
                  className="bg-[#F8FAFF] dark:bg-[#070D1F]/80 hover:bg-[#EDF3FF] dark:hover:bg-[#122250] border border-slate-200 dark:border-slate-800 hover:border-[#0D2A6C]/40 dark:hover:border-blue-500/40 rounded-xl px-2 py-3 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
                >
                  <Icon className={`h-6 w-6 shrink-0 ${act.iconColor}`} />
                  <span className="text-[11px] font-bold text-[#0B132B] dark:text-slate-100 leading-tight">
                    {act.label}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Today's Reminders Box */}
        <section
          className="xl:col-span-3 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl shadow-xs flex flex-col overflow-hidden"
          aria-label="Today's Reminders"
        >
          <div className="bg-gradient-to-r from-[#0A1E56] via-[#0F2C74] to-[#0A1E56] px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="h-4 w-4 text-amber-300 shrink-0" />
              <h2 className="text-[14px] font-bold text-white truncate">Today&apos;s Reminders</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('applications')}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-100 hover:text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              View All <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1 flex flex-col justify-between">
            {reminderRows.map((row) => {
              const Icon = row.icon;
              return (
                <button
                  key={row.title}
                  type="button"
                  onClick={row.onClick}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-left hover:bg-[#F8FAFF] dark:hover:bg-[#0D2A6C]/20 transition-colors cursor-pointer flex-1"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${row.iconBg}`}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#0B132B] dark:text-white truncate">
                        {row.title}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        {row.subtitle}
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                    {row.timing}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Row 4: Today's All Work Table | Notifications Panel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <div className="xl:col-span-8 flex flex-col">
          <TodaysWorkTable
            applications={allApplications}
            selectedDateIso={selectedDateIso}
            selectedDateLabel={readableSelectedDate}
            onSelectApplication={onSelectApplication}
            onOpenApplicationBill={onOpenApplicationBill}
            onOpenBillsPage={() => onNavigate('bills-receipts')}
            onNewApplication={() => onOpenQuickCreate('application')}
          />
        </div>

        {/* Notifications Panel */}
        <section
          className="xl:col-span-4 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl shadow-xs flex flex-col overflow-hidden"
          aria-label="Notifications"
        >
          <div className="bg-gradient-to-r from-[#0A1E56] via-[#0F2C74] to-[#0A1E56] px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="h-4 w-4 text-blue-200 shrink-0" />
              <h2 className="text-[14px] font-bold text-white truncate">Notifications</h2>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {unreadNotifCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-[#E61C24] text-white text-[10px] font-bold tabular-nums whitespace-nowrap">
                  {unreadNotifCount} New
                </span>
              )}
              <button
                type="button"
                onClick={() => onNavigate('notifications')}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-100 hover:text-white cursor-pointer whitespace-nowrap"
              >
                View All <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1 overflow-y-auto max-h-[380px]">
            {displayNotifications.map((notif) => {
              const isPayment = notif.category === 'Payment';
              const isAlert = notif.category === 'Alert';
              const isApp = notif.category === 'Application';
              const iconBg = isPayment
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                : isAlert
                ? 'bg-red-50 text-[#DC2626] dark:bg-red-950/60 dark:text-red-300'
                : isApp
                ? 'bg-blue-50 text-[#1D4ED8] dark:bg-blue-950/60 dark:text-blue-300'
                : 'bg-violet-50 text-[#7C3AED] dark:bg-violet-950/60 dark:text-violet-300';

              return (
                <button
                  key={notif.id}
                  type="button"
                  onClick={() => {
                    if (notif.numericId !== undefined && !notif.isRead && onMarkNotificationRead) {
                      onMarkNotificationRead(notif.numericId);
                    }
                    onNavigate('notifications');
                  }}
                  className={`w-full px-3.5 py-3 flex items-start gap-2.5 text-left transition-colors cursor-pointer hover:bg-[#F8FAFF] dark:hover:bg-[#0D2A6C]/20 ${
                    !notif.isRead ? 'bg-blue-50/40 dark:bg-blue-950/15' : ''
                  }`}
                >
                  <span
                    className={`h-8 w-8 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${iconBg}`}
                  >
                    {isPayment ? (
                      <Wallet className="h-4 w-4" />
                    ) : isAlert ? (
                      <AlertTriangle className="h-4 w-4" />
                    ) : isApp ? (
                      <ClipboardList className="h-4 w-4" />
                    ) : notif.title.toLowerCase().includes('pvc') ? (
                      <Printer className="h-4 w-4" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-bold text-[#0B132B] dark:text-white leading-snug line-clamp-1">
                        {notif.title}
                      </span>
                      <span className="text-[10px] font-medium text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                        {formatRelativeTime(notif.createdAt)}
                      </span>
                    </div>
                    {notif.message && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-1">
                        {notif.message}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}

            {displayNotifications.length === 0 && (
              <div className="px-4 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                <Bell className="h-7 w-7 mx-auto mb-2 text-slate-300 dark:text-slate-600" />
                No notifications yet. New payments, applications, and reminders will appear here.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
