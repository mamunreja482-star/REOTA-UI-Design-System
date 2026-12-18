import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Bell,
  Bookmark,
  Briefcase,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  ChevronRight,
  Clock,
  CloudDownload,
  CreditCard,
  FilePlus2,
  FileText,
  Flower2,
  Home,
  Hourglass,
  IndianRupee,
  Landmark,
  Layers,
  Monitor,
  Package,
  PieChart,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
  Wrench,
  Zap,
} from 'lucide-react';
import { CscAdminDashboardKpis } from '../../shared/cscTypes';
import {
  ApplicationRecord,
  ApplicationStatus,
  CustomerRecord,
  DashboardPreferenceConfig,
  ErpDashboardSummary,
  PageKey,
  ServiceRateItem,
  TransactionRecord,
  UserProfile,
} from '../modules/types';
import { Button } from '../components/Button';
import { DataTable, TableColumn } from '../components/DataTable';
import { StatusText } from '../components/StatusText';
import { KpiSkeletonGrid } from '../components/LoadingSkeleton';
import { formatCurrency, paginateArray } from '../services/apiClient';
import { cscApi } from '../services/cscApi';
import { SecurityApiError } from '../services/securityApi';
import { extractFriendlyErrorMessage } from '../services/firebase';
import { formatDateIST, formatINR, getCurrentFyLabelIST, getTodayIsoIST } from '../services/formatters';
import { QuickCreateMode } from '../components/QuickCreateModal';
import { useLanguage } from '../i18n/translations';
import { useServicesStore } from '../services/servicesStore';
import { formatCatalogCountSummary } from '../../shared/catalogStats';
import { API_SYNC_TOPICS } from '../services/realtimeApiSync';

interface DashboardPageProps {
  currentUser?: UserProfile;
  dashboardPreferences?: DashboardPreferenceConfig;
  serviceRates?: ServiceRateItem[];
  pendingApprovalsCount?: number;
  erpSummary?: ErpDashboardSummary | null;
  customers: CustomerRecord[];
  applications: ApplicationRecord[];
  transactions: TransactionRecord[];
  onNavigate: (page: PageKey) => void;
  onOpenApplicationScope?: (scope: string, appNo?: string) => void;
  onOpenApplicationBill?: (appNo: string) => void;
  onOpenCustomerProfile?: (customerId: string) => void;
  onRefreshErp?: () => Promise<boolean | void> | void;
  onOpenQuickCreate: (mode: QuickCreateMode) => void;
  onSelectApplication: (app: ApplicationRecord) => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const STATUS_FILTERS: Array<'All' | ApplicationStatus> = [
  'All',
  'Processing',
  'Pending',
  'Completed',
  'On Hold',
];

function getIstGreetingAndFirstName(fullName?: string): { greeting: string; firstName: string; dateBanner: string } {
  const now = new Date();
  let hourIst = now.getHours();
  try {
    const hourStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      hour12: false,
    }).format(now);
    const parsed = Number(hourStr);
    if (Number.isFinite(parsed)) hourIst = parsed;
  } catch {
    // Fallback to local clock
  }

  const greeting =
    hourIst < 12 ? 'Good morning' : hourIst < 17 ? 'Good afternoon' : 'Good evening';

  const cleanName = (fullName || 'Team Member').trim();
  const rawFirst = cleanName.split(/\s+/)[0] || 'Team';
  const firstName = rawFirst.charAt(0).toUpperCase() + rawFirst.slice(1).toLowerCase();

  let dateBanner = formatDateIST(now);
  try {
    dateBanner = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(now);
  } catch {
    // Fallback
  }

  return { greeting, firstName, dateBanner };
}

function formatShortDayLabelIST(isoDate: string): string {
  try {
    const d = new Date(`${isoDate}T00:00:00+05:30`);
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
    }).format(d);
  } catch {
    return isoDate.slice(5);
  }
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  currentUser,
  dashboardPreferences,
  serviceRates = [],
  pendingApprovalsCount = 0,
  erpSummary,
  customers,
  applications,
  transactions,
  onNavigate,
  onOpenApplicationScope,
  onOpenApplicationBill,
  onOpenCustomerProfile,
  onRefreshErp,
  onOpenQuickCreate,
  onSelectApplication,
  onShowToast,
}) => {
  const { t } = useLanguage();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [appSearch, setAppSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | ApplicationStatus>('All');
  const [appPage, setAppPage] = useState(1);
  const [txnPage, setTxnPage] = useState(1);
  const [period, setPeriod] = useState<'Today' | 'This Week' | 'This Month'>(
    dashboardPreferences?.defaultPeriod ?? 'Today'
  );
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [hoveredChartIdx, setHoveredChartIdx] = useState<number | null>(null);

  // Part 13: CSC 24 Operational KPIs & Date Filter
  const [cscKpis, setCscKpis] = useState<CscAdminDashboardKpis | null>(null);
  const [kpiFromDate, setKpiFromDate] = useState('');
  const [kpiToDate, setKpiToDate] = useState('');
  const [cscKpiLoading, setCscKpiLoading] = useState(false);

  const role = currentUser?.role ?? 'ADMIN';
  const {
    stats: unifiedStats,
    refreshServices: refreshUnifiedServices,
    refreshStats: refreshUnifiedStats,
  } = useServicesStore();

  const loadCscKpis = useCallback(async (opts?: { notifyOnError?: boolean }): Promise<{ ok: boolean; error?: string }> => {
    if (role === 'CUSTOMER') return { ok: true };
    setCscKpiLoading(true);
    try {
      const [res] = await Promise.all([
        cscApi.getDashboardKpis({
          fromDate: kpiFromDate || undefined,
          toDate: kpiToDate || undefined,
        }),
        refreshUnifiedStats({
          fromDate: kpiFromDate || undefined,
          toDate: kpiToDate || undefined,
        }).catch(() => null),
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
    } finally {
      setCscKpiLoading(false);
    }
  }, [role, kpiFromDate, kpiToDate, onShowToast, refreshUnifiedServices, refreshUnifiedStats]);

  useEffect(() => {
    void loadCscKpis({ notifyOnError: true });
  }, [loadCscKpis]);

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
      }, 100);
    };
    for (const evt of topics) window.addEventListener(evt, handleSync);
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      for (const evt of topics) window.removeEventListener(evt, handleSync);
    };
  }, [role, loadCscKpis]);

  const defaultRoleWidgets = useMemo(() => {
    if (dashboardPreferences && dashboardPreferences.enabledWidgets.length > 0) {
      return dashboardPreferences.enabledWidgets;
    }
    if (role === 'ADMIN') {
      return [
        'Total Customers',
        'Total Applications',
        'Today Collection',
        'Pending Payments',
        'Total Expenses',
        'Today Profit',
        'Recent Activities',
        'Pending Approvals',
        'Service-wise Reports',
        'Monthly Collection',
      ];
    }
    if (role === 'MANAGER') {
      return [
        'Total Customers',
        'Total Applications',
        'Today Collection',
        'Pending Payments',
        'Pending Approvals',
        'Recent Activities',
      ];
    }
    return ['Total Customers', 'Total Applications', 'Today Collection', 'Pending Payments', 'Recent Activities'];
  }, [dashboardPreferences, role]);

  const [hiddenWidgets, setHiddenWidgets] = useState<Record<string, boolean>>({});
  const isWidgetVisible = (name: string) =>
    defaultRoleWidgets.includes(name) && !hiddenWidgets[name];

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const [erpResult, kpiResult] = await Promise.allSettled([
        Promise.resolve(onRefreshErp?.()),
        loadCscKpis(),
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

      if (errors.length > 0) {
        onShowToast('error', 'Dashboard Refresh Partial Error', errors.join(' | '));
      } else {
        onShowToast('info', 'Dashboard Refreshed', 'Displaying latest live ERP & CSC operational dataset.');
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  // Map live ERP recent applications & payments into table shape when available
  const displayApplications = useMemo<ApplicationRecord[]>(() => {
    if (erpSummary?.recentApplications && erpSummary.recentApplications.length > 0) {
      return erpSummary.recentApplications.map((a) => ({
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
      }));
    }
    return applications;
  }, [erpSummary, applications]);

  const displayTransactions = useMemo<TransactionRecord[]>(() => {
    if (erpSummary?.recentPayments && erpSummary.recentPayments.length > 0) {
      return erpSummary.recentPayments.map((p) => ({
        id: p.id,
        referenceNo: p.receiptNo || p.transactionId,
        applicationNo: p.applicationNo,
        customerCode: p.customerId,
        customerName: p.customerName || p.customerId,
        paymentMethod:
          p.paymentMethod === 'UPI'
            ? 'Mobile Banking'
            : p.paymentMethod === 'Other'
            ? 'Cash'
            : p.paymentMethod,
        amount: p.amount,
        type: 'Collection',
        status: p.verificationStatus === 'Confirmed' ? 'Paid' : 'Pending',
        recordedAt: p.recordedAt,
      }));
    }
    return transactions;
  }, [erpSummary, transactions]);

  // KPI computations (Live ERP when loaded, period-aware fallback)
  const totalCustomers = erpSummary ? erpSummary.kpis.totalCustomers : customers.length;
  const totalAppsCount = erpSummary ? erpSummary.kpis.totalApplications : applications.length;
  const activeApplications = erpSummary
    ? erpSummary.kpis.activeApplications
    : applications.filter((a) => a.status === 'Processing' || a.status === 'Pending').length;
  const pendingApplications = erpSummary
    ? erpSummary.kpis.pendingApplications
    : applications.filter((a) => a.status === 'Pending').length;

  const periodCollection = useMemo(() => {
    if (erpSummary) {
      return period === 'Today' ? erpSummary.kpis.todayCollection : erpSummary.kpis.totalCollection;
    }
    const paid = transactions.filter((txn) => txn.status === 'Paid');
    if (period === 'Today') {
      const todayIso = getTodayIsoIST(0);
      return paid
        .filter((txn) => txn.recordedAt.startsWith(todayIso))
        .reduce((sum, txn) => sum + txn.amount, 0);
    }
    if (period === 'This Week') {
      const weekStartIso = getTodayIsoIST(-6);
      return paid
        .filter((txn) => txn.recordedAt >= weekStartIso)
        .reduce((sum, txn) => sum + txn.amount, 0);
    }
    return paid.reduce((sum, txn) => sum + txn.amount, 0);
  }, [erpSummary, transactions, period]);

  const monthlyCollection = useMemo(
    () =>
      erpSummary
        ? erpSummary.kpis.totalCollection
        : transactions.filter((txn) => txn.status === 'Paid').reduce((sum, txn) => sum + txn.amount, 0),
    [erpSummary, transactions]
  );

  const pendingPaymentsTotal = useMemo(() => {
    if (typeof erpSummary?.kpis?.totalOutstanding === 'number') {
      return Math.max(0, erpSummary.kpis.totalOutstanding);
    }
    if (erpSummary?.recentApplications && erpSummary.kpis.totalApplications <= erpSummary.recentApplications.length) {
      return erpSummary.recentApplications.reduce(
        (sum, app) => sum + Math.max(0, app.financialSummary.balanceDue),
        0
      );
    }
    return applications.reduce(
      (sum, app) => sum + Math.max(0, app.feeAmount - app.paidAmount),
      0
    );
  }, [erpSummary, applications]);

  const totalExpenses = erpSummary ? erpSummary.kpis.totalExpenses : 0;
  const todayProfit = useMemo(() => {
    if (erpSummary) {
      return Math.max(0, erpSummary.kpis.netCashBalance);
    }
    if (serviceRates.length > 0) {
      const avgMargin = 0.62;
      return Math.max(0, Math.round(periodCollection * avgMargin) - totalExpenses);
    }
    return Math.max(0, Math.round(periodCollection * 0.62) - totalExpenses);
  }, [erpSummary, periodCollection, totalExpenses, serviceRates]);

  // 7-day real collections chart series
  const chartSeries = useMemo(() => {
    const days = Array.from({ length: 7 }, (_, i) => {
      const iso = getTodayIsoIST(i - 6);
      return {
        iso,
        label: formatShortDayLabelIST(iso),
        amount: 0,
      };
    });
    const byDate = new Map(days.map((d) => [d.iso, d]));
    for (const txn of displayTransactions) {
      if (txn.status !== 'Paid') continue;
      const dayKey = (txn.recordedAt || '').slice(0, 10);
      const bucket = byDate.get(dayKey);
      if (bucket) {
        bucket.amount += Number(txn.amount) || 0;
      }
    }
    // Supplement from CSC dailySalesTrend if displayTransactions has zero entries on those days
    if (cscKpis?.dailySalesTrend && cscKpis.dailySalesTrend.length > 0) {
      for (const row of cscKpis.dailySalesTrend) {
        const bucket = byDate.get(row.date.slice(0, 10));
        if (bucket && bucket.amount === 0 && row.collection > 0) {
          bucket.amount = row.collection;
        }
      }
    }
    const maxAmount = Math.max(100, ...days.map((d) => d.amount));
    const avgDaily = days.reduce((s, d) => s + d.amount, 0) / 7;
    return { days, maxAmount, avgDaily };
  }, [displayTransactions, cscKpis]);

  // Filtered Recent Applications
  const filteredApplications = useMemo(() => {
    const q = appSearch.trim().toLowerCase();
    return displayApplications.filter((app) => {
      const matchesStatus = statusFilter === 'All' || app.status === statusFilter;
      const matchesQuery =
        !q ||
        app.applicationNo.toLowerCase().includes(q) ||
        app.customerName.toLowerCase().includes(q) ||
        app.serviceName.toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [displayApplications, appSearch, statusFilter]);

  const paginatedApps = useMemo(
    () => paginateArray(filteredApplications, appPage, 5),
    [filteredApplications, appPage]
  );

  const paginatedTxns = useMemo(
    () => paginateArray(displayTransactions, txnPage, 5),
    [displayTransactions, txnPage]
  );

  // Status Overview counts
  const statusBreakdown = useMemo(() => {
    if (erpSummary) {
      const sb = erpSummary.applicationStatusBreakdown || {};
      const total = Math.max(1, erpSummary.kpis.totalApplications);
      const completed = (sb['Completed'] || 0) + (sb['Approved'] || 0);
      const processing = (sb['Processing'] || 0) + (sb['Under Review'] || 0);
      const pending =
        (sb['Draft'] || 0) +
        (sb['Submitted'] || 0) +
        (sb['Pending Customer'] || 0) +
        (sb['Pending Office'] || 0) +
        (sb['Reopened'] || 0);
      const onHold = (sb['On Hold'] || 0) + (sb['Rejected'] || 0) + (sb['Cancelled'] || 0);
      return {
        total: erpSummary.kpis.totalApplications,
        items: [
          { label: 'Completed' as const, count: completed, pct: Math.round((completed / total) * 100), barColor: 'bg-emerald-600', strokeColor: '#10B981' },
          { label: 'Processing' as const, count: processing, pct: Math.round((processing / total) * 100), barColor: 'bg-[#1D5CE5]', strokeColor: '#1D5CE5' },
          { label: 'Pending' as const, count: pending, pct: Math.round((pending / total) * 100), barColor: 'bg-amber-500', strokeColor: '#F59E0B' },
          { label: 'On Hold' as const, count: onHold, pct: Math.round((onHold / total) * 100), barColor: 'bg-slate-400', strokeColor: '#64748B' },
        ],
      };
    }
    const total = Math.max(1, applications.length);
    const counts: Record<ApplicationStatus, number> = {
      Completed: applications.filter((a) => a.status === 'Completed').length,
      Processing: applications.filter((a) => a.status === 'Processing').length,
      Pending: applications.filter((a) => a.status === 'Pending').length,
      'On Hold': applications.filter((a) => a.status === 'On Hold').length,
    };
    return {
      total: applications.length,
      items: [
        { label: 'Completed' as const, count: counts.Completed, pct: Math.round((counts.Completed / total) * 100), barColor: 'bg-emerald-600', strokeColor: '#10B981' },
        { label: 'Processing' as const, count: counts.Processing, pct: Math.round((counts.Processing / total) * 100), barColor: 'bg-[#1D5CE5]', strokeColor: '#1D5CE5' },
        { label: 'Pending' as const, count: counts.Pending, pct: Math.round((counts.Pending / total) * 100), barColor: 'bg-amber-500', strokeColor: '#F59E0B' },
        { label: 'On Hold' as const, count: counts['On Hold'], pct: Math.round((counts['On Hold'] / total) * 100), barColor: 'bg-slate-400', strokeColor: '#64748B' },
      ],
    };
  }, [erpSummary, applications]);

  // Donut Chart slices (CSC Category Revenue when populated, else Application Status Breakdown)
  const businessDonut = useMemo(() => {
    const palette = ['#2563EB', '#16A34A', '#F59E0B', '#7C3AED'];
    if (cscKpis && cscKpis.categoryBreakdown.length > 0) {
      const top = cscKpis.categoryBreakdown.slice(0, 4);
      const totalRev = top.reduce((s, c) => s + Math.max(0, c.sales), 0);
      if (totalRev > 0) {
        return {
          centerLabel: formatCurrency(totalRev),
          centerSub: 'CSC Category Sales',
          slices: top.map((c, idx) => ({
            label: c.categoryName,
            detail: `${formatCurrency(c.sales)} (${c.orders})`,
            pct: Math.round((Math.max(0, c.sales) / totalRev) * 100),
            color: palette[idx % palette.length],
          })),
        };
      }
    }
    return {
      centerLabel: String(statusBreakdown.total),
      centerSub: 'Total Filings',
      slices: statusBreakdown.items.map((item, idx) => ({
        label: item.label,
        detail: `${item.count} apps`,
        pct: item.pct,
        color: palette[idx % palette.length],
      })),
    };
  }, [cscKpis, statusBreakdown]);

  // Customer Overview breakdown
  const customerSegments = useMemo(() => {
    const individual = customers.filter((c) => c.segment === 'Individual').length;
    const corporate = customers.filter((c) => c.segment === 'Corporate').length;
    const government = customers.filter((c) => c.segment === 'Government').length;
    const active = customers.filter((c) => c.status === 'Active').length;
    return { individual, corporate, government, active };
  }, [customers]);

  // Recent Activity Feed items (merged from live transactions & applications)
  const activityFeed = useMemo(() => {
    type FeedItem = {
      id: string;
      kind: 'payment' | 'application';
      title: string;
      subtitle: string;
      dateText: string;
      timestamp: string;
      onClick: () => void;
    };
    const items: FeedItem[] = [];
    for (const txn of displayTransactions.slice(0, 3)) {
      items.push({
        id: `txn-${txn.id}`,
        kind: 'payment',
        title: `${txn.status === 'Paid' ? 'Payment received from' : 'Pending payment for'} ${txn.customerName}`,
        subtitle: `Receipt ${txn.referenceNo} · ${formatCurrency(txn.amount)}`,
        dateText: formatDateIST(txn.recordedAt),
        timestamp: txn.recordedAt || '',
        onClick: () => {
          if (onOpenCustomerProfile && txn.customerCode) {
            onOpenCustomerProfile(txn.customerCode);
          } else {
            onNavigate('transactions');
          }
        },
      });
    }
    for (const app of displayApplications.slice(0, 3)) {
      items.push({
        id: `app-${app.applicationNo}`,
        kind: 'application',
        title: `Application ${app.applicationNo} (${app.status})`,
        subtitle: `${app.customerName} · ${app.serviceName}`,
        dateText: formatDateIST(app.submittedAt),
        timestamp: app.submittedAt || '',
        onClick: () => {
          if (erpSummary && onOpenApplicationScope) {
            onOpenApplicationScope('all', app.applicationNo);
          } else {
            onSelectApplication(app);
          }
        },
      });
    }
    return items
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 5);
  }, [displayTransactions, displayApplications, erpSummary, onNavigate, onOpenApplicationScope, onOpenCustomerProfile, onSelectApplication]);

  const { greeting, firstName, dateBanner } = getIstGreetingAndFirstName(currentUser?.fullName);

  // ERP Modules launch grid filtered by RBAC
  const erpModuleTiles = useMemo(() => {
    const tiles: Array<{
      id: string;
      label: string;
      page: PageKey;
      icon: React.ReactNode;
      tone: string;
      roles?: Array<UserProfile['role']>;
    }> = [
      { id: 'customers', label: 'Customer Management', page: 'customers', icon: <Users className="h-5 w-5" />, tone: 'text-[#1D5CE5] bg-blue-50 dark:bg-blue-950/60' },
      { id: 'applications', label: 'Applications', page: 'applications', icon: <FileText className="h-5 w-5" />, tone: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/60' },
      { id: 'appointments', label: 'Appointments', page: 'appointments', icon: <CalendarCheck className="h-5 w-5" />, tone: 'text-violet-600 bg-violet-50 dark:bg-violet-950/60' },
      { id: 'annapurna', label: 'Annapurna Yojana', page: 'annapurna-yojana', icon: <Flower2 className="h-5 w-5" />, tone: 'text-orange-600 bg-orange-50 dark:bg-orange-950/60', roles: ['ADMIN', 'MANAGER', 'STAFF'] },
      { id: 'bills', label: 'Billing / Receipts', page: 'bills-receipts', icon: <Receipt className="h-5 w-5" />, tone: 'text-[#0D2A6C] bg-blue-50 dark:bg-blue-950/60' },
      { id: 'payments', label: 'Payments', page: 'transactions', icon: <CreditCard className="h-5 w-5" />, tone: 'text-emerald-700 bg-emerald-50 dark:bg-emerald-950/60' },
      { id: 'cashbook', label: 'Cashbook', page: 'cashbook', icon: <Landmark className="h-5 w-5" />, tone: 'text-[#0B2568] bg-slate-100 dark:bg-slate-800/70', roles: ['ADMIN', 'MANAGER'] },
      { id: 'expenses', label: 'Expenses', page: 'expenses', icon: <Wallet className="h-5 w-5" />, tone: 'text-[#E61C24] bg-red-50 dark:bg-red-950/60', roles: ['ADMIN'] },
      { id: 'products', label: 'Products / POS', page: 'products', icon: <ShoppingCart className="h-5 w-5" />, tone: 'text-indigo-600 bg-indigo-50 dark:bg-indigo-950/60', roles: ['ADMIN', 'MANAGER', 'STAFF'] },
      { id: 'inventory', label: 'Inventory', page: 'inventory', icon: <Package className="h-5 w-5" />, tone: 'text-sky-600 bg-sky-50 dark:bg-sky-950/60', roles: ['ADMIN', 'MANAGER'] },
      { id: 'employees', label: 'Employees & Payroll', page: 'employees', icon: <Briefcase className="h-5 w-5" />, tone: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/60', roles: ['ADMIN', 'MANAGER'] },
      { id: 'reports', label: 'Reports & MIS', page: 'reports', icon: <BarChart3 className="h-5 w-5" />, tone: 'text-[#1D5CE5] bg-blue-50 dark:bg-blue-950/60', roles: ['ADMIN', 'MANAGER', 'AUDITOR'] },
      { id: 'notifications', label: 'Notifications', page: 'notifications', icon: <Bell className="h-5 w-5" />, tone: 'text-amber-500 bg-amber-50 dark:bg-amber-950/60' },
      { id: 'security', label: 'Security & Audit', page: 'security-dashboard', icon: <ShieldCheck className="h-5 w-5" />, tone: 'text-[#E61C24] bg-red-50 dark:bg-red-950/60', roles: ['ADMIN', 'AUDITOR'] },
      { id: 'services', label: 'Services Management', page: 'services', icon: <Wrench className="h-5 w-5" />, tone: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/60', roles: ['ADMIN', 'MANAGER', 'STAFF'] },
      { id: 'settings', label: 'Settings', page: 'master-settings', icon: <Settings className="h-5 w-5" />, tone: 'text-slate-700 bg-slate-100 dark:bg-slate-800/70', roles: ['ADMIN', 'MANAGER'] },
      { id: 'backup', label: 'Backup & Restore', page: 'backup-recovery', icon: <CloudDownload className="h-5 w-5" />, tone: 'text-[#1D5CE5] bg-blue-50 dark:bg-blue-950/60', roles: ['ADMIN'] },
      { id: 'csc-orders', label: 'CSC Orders', page: 'csc-orders', icon: <Layers className="h-5 w-5" />, tone: 'text-[#0D2A6C] bg-blue-50 dark:bg-blue-950/60', roles: ['ADMIN', 'MANAGER', 'STAFF'] },
    ];
    return tiles.filter((tile) => !tile.roles || tile.roles.includes(role));
  }, [role]);

  const applicationColumns: TableColumn<ApplicationRecord>[] = [
    {
      key: 'applicationNo',
      header: 'Application ID',
      render: (row) => (
        <span className="font-mono text-xs font-medium text-[#0B132B] dark:text-slate-100 whitespace-nowrap">
          {row.applicationNo}
        </span>
      ),
    },
    {
      key: 'customerName',
      header: 'Customer',
      render: (row) => (
        <div className="min-w-0">
          {onOpenCustomerProfile && row.customerCode ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenCustomerProfile(row.customerCode!);
              }}
              className="font-medium text-[#0B132B] dark:text-white hover:text-[#0D2A6C] dark:hover:text-blue-400 hover:underline cursor-pointer truncate text-left block max-w-full"
              title={`Open ${row.customerName} (${row.customerCode}) profile`}
            >
              {row.customerName}{' '}
              <span className="font-mono text-[11px] text-[#0D2A6C] dark:text-blue-400">
                ({row.customerCode})
              </span>
            </button>
          ) : (
            <div className="font-medium text-[#0B132B] dark:text-white truncate">{row.customerName}</div>
          )}
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{row.serviceName}</div>
        </div>
      ),
    },
    {
      key: 'assignedTo',
      header: 'Assigned',
      className: 'hidden sm:table-cell',
      render: (row) => (
        <span className="text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
          {row.assignedTo}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => <StatusText status={row.status} />,
    },
    {
      key: 'feeAmount',
      header: 'Fee',
      align: 'right',
      render: (row) => (
        <span className="font-mono text-xs font-medium text-[#0B132B] dark:text-slate-100 whitespace-nowrap tabular-nums">
          {formatCurrency(row.feeAmount)}
        </span>
      ),
    },
    ...(onOpenApplicationBill
      ? [
          {
            key: 'billAction',
            header: 'Bill / Print',
            align: 'right' as const,
            render: (row: ApplicationRecord) => (
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="outline"
                  icon={<Printer className="h-3 w-3" />}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenApplicationBill(row.applicationNo);
                  }}
                >
                  View / Print Bill
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const transactionColumns: TableColumn<TransactionRecord>[] = [
    {
      key: 'referenceNo',
      header: 'Reference',
      render: (row) => (
        <span className="font-mono text-xs font-medium text-[#0B132B] dark:text-slate-100 whitespace-nowrap">
          {row.referenceNo}
        </span>
      ),
    },
    {
      key: 'customerName',
      header: 'Customer',
      render: (row) => (
        <div>
          {onOpenCustomerProfile && row.customerCode ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenCustomerProfile(row.customerCode!);
              }}
              className="text-sm font-medium text-[#0B132B] dark:text-white hover:text-[#0D2A6C] dark:hover:text-blue-400 hover:underline cursor-pointer text-left"
              title={`Open ${row.customerName} (${row.customerCode}) profile`}
            >
              {row.customerName}{' '}
              <span className="font-mono text-[11px] text-[#0D2A6C] dark:text-blue-400">
                ({row.customerCode})
              </span>
            </button>
          ) : (
            <div className="text-sm font-medium text-[#0B132B] dark:text-white">{row.customerName}</div>
          )}
          <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">{row.applicationNo}</div>
        </div>
      ),
    },
    {
      key: 'paymentMethod',
      header: 'Method',
      className: 'hidden sm:table-cell',
      render: (row) => <span className="text-xs text-slate-700 dark:text-slate-300">{row.paymentMethod}</span>,
    },
    {
      key: 'recordedAt',
      header: 'Recorded',
      className: 'hidden md:table-cell',
      render: (row) => (
        <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
          {formatDateIST(row.recordedAt.slice(0, 10))}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => <StatusText status={row.status} />,
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-[#0B132B] dark:text-white whitespace-nowrap tabular-nums">
          {formatCurrency(row.amount)}
        </span>
      ),
    },
    ...(onOpenApplicationBill
      ? [
          {
            key: 'billAction',
            header: 'Bill / Print',
            align: 'right' as const,
            render: (row: TransactionRecord) =>
              row.applicationNo ? (
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<Printer className="h-3 w-3" />}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenApplicationBill(row.applicationNo);
                    }}
                  >
                    View / Print Bill
                  </Button>
                </div>
              ) : null,
          },
        ]
      : []),
  ];

  // SVG chart coordinates calculation
  const chartGeom = useMemo(() => {
    const w = 540;
    const h = 156;
    const padL = 46;
    const padR = 16;
    const padT = 18;
    const padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const pts = chartSeries.days.map((d, idx) => {
      const x = padL + (idx * plotW) / Math.max(1, chartSeries.days.length - 1);
      const ratio = d.amount / chartSeries.maxAmount;
      const y = padT + plotH - ratio * plotH;
      return { x, y, ...d };
    });
    const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const areaPath =
      pts.length > 0
        ? `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
        : '';
    return { w, h, padL, padR, padT, padB, plotH, pts, linePath, areaPath };
  }, [chartSeries]);

  const activeChartPointIdx = hoveredChartIdx !== null ? hoveredChartIdx : chartGeom.pts.length - 1;
  const activeChartPoint = chartGeom.pts[activeChartPointIdx];

  return (
    <div className="space-y-5">
      {/* Top Breadcrumb & Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs sm:text-sm">
          <Home className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
          <span className="font-semibold text-[#0B132B] dark:text-white">Dashboard</span>
          <span className="text-slate-400">/</span>
          <span className="text-slate-500 dark:text-slate-400 font-medium">Overview</span>
          <span className="hidden sm:inline-block text-slate-300 dark:text-slate-700">·</span>
          <span className="hidden sm:inline-block text-xs text-slate-500 dark:text-slate-400">
            {t.operationsDashboard} ({getCurrentFyLabelIST()})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center gap-1.5 h-8 px-2.5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium text-[#0B132B] dark:text-slate-200 shadow-xs">
            <Calendar className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400" />
            <span>{dateBanner}</span>
          </div>

          <div className="inline-flex items-center border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden bg-white dark:bg-[#0B132B] shadow-xs">
            {(['Today', 'This Week', 'This Month'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                className={`px-2.5 h-8 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  period === p
                    ? 'bg-[#0B2568] text-white dark:bg-blue-600 dark:text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#101C3D]'
                }`}
              >
                {p === 'Today' ? t.today : p === 'This Week' ? t.thisWeek : t.thisMonth}
              </button>
            ))}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setCustomizeOpen((prev) => !prev)}
            icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
          >
            {t.customizableWidgets}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleRefresh}
            loading={isRefreshing}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            aria-label={t.refreshView}
          >
            {t.refreshView}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onOpenQuickCreate('application')}
            icon={<FilePlus2 className="h-3.5 w-3.5" />}
          >
            {t.newApplication}
          </Button>
        </div>
      </div>

      {/* Deep Royal-Navy Hero Greeting Banner */}
      <section className="rounded-xl bg-gradient-to-r from-[#061A52] via-[#0B2C7A] to-[#081F5C] border border-[#143996] px-5 py-4 shadow-md text-white flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <div className="h-12 w-12 rounded-xl bg-gradient-to-br from-[#F02E3D] to-[#C8102E] shadow-md flex items-center justify-center shrink-0">
            <Monitor className="h-6 w-6 text-white" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold tracking-tight text-white truncate">
              {greeting}, <span className="text-[#FF4D5A]">{firstName}</span>
            </h2>
            <p className="text-xs text-blue-100/80 mt-0.5 truncate">
              Welcome to MUN COMPUTER ERP — Your Business Management Workspace · {role}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('applications')}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-semibold text-white transition-colors cursor-pointer"
          >
            <FileText className="h-3.5 w-3.5 text-blue-200" />
            <span>{activeApplications} Active Filings</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('transactions')}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-[#EF233C] to-[#C8102E] hover:from-[#F2384E] hover:to-[#D61535] text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
          >
            <IndianRupee className="h-3.5 w-3.5" />
            <span>{formatCurrency(periodCollection)} Collected</span>
          </button>
        </div>
      </section>

      {/* Customizable Widgets Drawer */}
      {customizeOpen && (
        <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4 shadow-sm">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-[#0B132B] dark:text-white">
              Visible Dashboard Widgets ({role})
            </span>
            <button
              type="button"
              onClick={() => setHiddenWidgets({})}
              className="text-xs text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
            >
              Reset Default
            </button>
          </div>
          <div className="flex flex-wrap gap-3">
            {defaultRoleWidgets.map((w) => (
              <label
                key={w}
                className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={!hiddenWidgets[w]}
                  onChange={() =>
                    setHiddenWidgets((prev) => ({ ...prev, [w]: !prev[w] }))
                  }
                  className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-700"
                />
                <span>{t.dashboardWidgets[w] ?? w}</span>
              </label>
            ))}
          </div>
        </section>
      )}

      {/* Top 6-Card KPI Strip (with colored icon tiles) */}
      {isRefreshing ? (
        <KpiSkeletonGrid />
      ) : (
        <section aria-label="Key Statistics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
          {isWidgetVisible('Today Collection') && (
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 shadow-sm flex items-start gap-3">
              <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-[#1D63ED] to-[#0D44B8] text-white flex items-center justify-center shrink-0 shadow-xs">
                <IndianRupee className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  {period === 'Today' ? t.dashboardWidgets['Today Collection'] : `${period} Collection`}
                </div>
                <div className="mt-0.5 text-lg font-bold tracking-tight text-[#0B132B] dark:text-white font-mono tabular-nums truncate">
                  {formatCurrency(periodCollection)}
                </div>
                <div className="mt-0.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium truncate">
                  {formatDateIST(new Date())}
                </div>
              </div>
            </div>
          )}

          {isWidgetVisible('Total Applications') && (
            <button
              type="button"
              onClick={() => onNavigate('applications')}
              className="text-left bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 hover:border-[#0D2A6C] rounded-xl p-3.5 shadow-sm flex items-start gap-3 transition-colors cursor-pointer"
            >
              <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-[#16A34A] to-[#15803D] text-white flex items-center justify-center shrink-0 shadow-xs">
                <FileText className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  Active Applications
                </div>
                <div className="mt-0.5 text-lg font-bold tracking-tight text-[#0B132B] dark:text-white tabular-nums truncate">
                  {activeApplications}{' '}
                  <span className="text-xs font-normal text-slate-400">/ {totalAppsCount}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium truncate">
                  {pendingApplications} pending action
                </div>
              </div>
            </button>
          )}

          {isWidgetVisible('Pending Approvals') && (
            <button
              type="button"
              onClick={() => onNavigate(role === 'ADMIN' ? 'master-settings' : 'approvals')}
              className="text-left bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 hover:border-[#0D2A6C] rounded-xl p-3.5 shadow-sm flex items-start gap-3 transition-colors cursor-pointer"
            >
              <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-[#F59E0B] to-[#D97706] text-white flex items-center justify-center shrink-0 shadow-xs">
                <Hourglass className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  {t.dashboardWidgets['Pending Approvals']}
                </div>
                <div className="mt-0.5 text-lg font-bold tracking-tight text-[#0B132B] dark:text-white tabular-nums truncate">
                  {pendingApprovalsCount}
                </div>
                <div className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400 font-medium truncate">
                  Review queue &rarr;
                </div>
              </div>
            </button>
          )}

          {isWidgetVisible('Total Customers') && (
            <button
              type="button"
              onClick={() => onNavigate('customers')}
              className="text-left bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 hover:border-[#0D2A6C] rounded-xl p-3.5 shadow-sm flex items-start gap-3 transition-colors cursor-pointer"
            >
              <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-[#7C3AED] to-[#5B21B6] text-white flex items-center justify-center shrink-0 shadow-xs">
                <Users className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  {t.dashboardWidgets['Total Customers']}
                </div>
                <div className="mt-0.5 text-lg font-bold tracking-tight text-[#0B132B] dark:text-white tabular-nums truncate">
                  {totalCustomers}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {customerSegments.active} active profiles
                </div>
              </div>
            </button>
          )}

          {role === 'ADMIN' && isWidgetVisible('Monthly Collection') ? (
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 shadow-sm flex items-start gap-3">
              <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-[#2563EB] to-[#1E40AF] text-white flex items-center justify-center shrink-0 shadow-xs">
                <CreditCard className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  {t.dashboardWidgets['Monthly Collection']}
                </div>
                <div className="mt-0.5 text-lg font-bold tracking-tight text-[#0B132B] dark:text-white font-mono tabular-nums truncate">
                  {formatCurrency(monthlyCollection)}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {getCurrentFyLabelIST()} total
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 shadow-sm flex items-start gap-3">
              <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-[#2563EB] to-[#1E40AF] text-white flex items-center justify-center shrink-0 shadow-xs">
                <Layers className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  CSC Total Orders
                </div>
                <div className="mt-0.5 text-lg font-bold tracking-tight text-[#0B132B] dark:text-white tabular-nums truncate">
                  {cscKpis?.totalOrders ?? 0}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {unifiedStats.activeServices} active services
                </div>
              </div>
            </div>
          )}

          {isWidgetVisible('Pending Payments') && (
            <button
              type="button"
              onClick={() => onNavigate('transactions')}
              className="text-left bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 hover:border-[#0D2A6C] rounded-xl p-3.5 shadow-sm flex items-start gap-3 transition-colors cursor-pointer"
            >
              <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-[#10B981] to-[#047857] text-white flex items-center justify-center shrink-0 shadow-xs">
                <Clock className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  {t.dashboardWidgets['Pending Payments']}
                </div>
                <div className="mt-0.5 text-lg font-bold tracking-tight text-[#0B132B] dark:text-white font-mono tabular-nums truncate">
                  {formatCurrency(pendingPaymentsTotal)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#E61C24] dark:text-red-400 font-medium truncate">
                  Outstanding balance
                </div>
              </div>
            </button>
          )}
        </section>
      )}

      {/* Admin Expenses & Net Cash Summary Strip (when enabled) */}
      {role === 'ADMIN' && (isWidgetVisible('Total Expenses') || isWidgetVisible('Today Profit')) && (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {isWidgetVisible('Total Expenses') && (
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 shadow-sm flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {t.dashboardWidgets['Total Expenses']} ({period})
                </div>
                <div className="mt-1 text-base font-bold font-mono text-[#0B132B] dark:text-white tabular-nums">
                  {formatCurrency(totalExpenses)}
                </div>
              </div>
              <Wallet className="h-5 w-5 text-slate-400 shrink-0" />
            </div>
          )}
          {isWidgetVisible('Today Profit') && (
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 shadow-sm flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {t.dashboardWidgets['Today Profit']}
                </div>
                <div className="mt-1 text-base font-bold font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {formatCurrency(todayProfit)}
                </div>
              </div>
              <TrendingUp className="h-5 w-5 text-emerald-600 shrink-0" />
            </div>
          )}
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 shadow-sm flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Completed Filings
              </div>
              <div className="mt-1 text-base font-bold font-mono text-[#0B132B] dark:text-white tabular-nums">
                {erpSummary ? erpSummary.kpis.completedApplications : statusBreakdown.items[0].count}
              </div>
            </div>
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
          </div>
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-3.5 shadow-sm flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Active Service Rates
              </div>
              <div className="mt-1 text-base font-bold font-mono text-[#0B132B] dark:text-white tabular-nums">
                {serviceRates.length || unifiedStats.activeServices}
              </div>
            </div>
            <ArrowUpRight className="h-5 w-5 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
          </div>
        </section>
      )}

      {/* Middle 3-Column Bento: Collections Overview Chart | Quick Actions | Today's Reminders */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Collections Overview (6 cols) */}
        <section className="lg:col-span-6 bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-4 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                Collections Overview
              </h3>
            </div>
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-md bg-[#F4F7FC] dark:bg-[#101C3D] text-[#0D2A6C] dark:text-blue-300 border border-slate-200 dark:border-slate-700">
              Last 7 Days (IST)
            </span>
          </div>

          <div className="relative w-full overflow-hidden">
            <svg
              viewBox={`0 0 ${chartGeom.w} ${chartGeom.h}`}
              className="w-full h-44 select-none"
              role="img"
              aria-label="7-Day Collections Overview Chart"
            >
              <defs>
                <linearGradient id="munCollectionsFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#1D5CE5" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#1D5CE5" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {[0, 0.25, 0.5, 0.75, 1].map((step) => {
                const y = chartGeom.padT + chartGeom.plotH * (1 - step);
                const val = Math.round(chartSeries.maxAmount * step);
                const label = val >= 1000 ? `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}K` : String(val);
                return (
                  <g key={step}>
                    <line
                      x1={chartGeom.padL}
                      y1={y}
                      x2={chartGeom.w - chartGeom.padR}
                      y2={y}
                      stroke="currentColor"
                      className="text-slate-200 dark:text-slate-800"
                      strokeDasharray={step === 0 ? undefined : '3 3'}
                    />
                    <text
                      x={chartGeom.padL - 8}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-slate-400 text-[10px] font-mono"
                    >
                      {label}
                    </text>
                  </g>
                );
              })}

              {chartGeom.areaPath && (
                <path d={chartGeom.areaPath} fill="url(#munCollectionsFill)" />
              )}
              {chartGeom.linePath && (
                <path
                  d={chartGeom.linePath}
                  fill="none"
                  stroke="#1D5CE5"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {chartGeom.pts.map((pt, idx) => {
                const isActive = idx === activeChartPointIdx;
                return (
                  <g
                    key={pt.iso}
                    onMouseEnter={() => setHoveredChartIdx(idx)}
                    onMouseLeave={() => setHoveredChartIdx(null)}
                    className="cursor-pointer"
                  >
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isActive ? 5 : 3.5}
                      fill={isActive ? '#0B2568' : '#1D5CE5'}
                      stroke="#ffffff"
                      strokeWidth="2"
                    />
                    <text
                      x={pt.x}
                      y={chartGeom.h - 6}
                      textAnchor="middle"
                      className="fill-slate-500 dark:fill-slate-400 text-[10px]"
                    >
                      {pt.label}
                    </text>
                  </g>
                );
              })}

              {activeChartPoint && (
                <g
                  transform={`translate(${Math.min(
                    chartGeom.w - 94,
                    Math.max(chartGeom.padL, activeChartPoint.x - 42)
                  )}, ${Math.max(2, activeChartPoint.y - 24)})`}
                >
                  <rect width="84" height="19" rx="5" fill="#0B2568" />
                  <text
                    x="42"
                    y="12.5"
                    textAnchor="middle"
                    fill="#ffffff"
                    className="text-[10px] font-bold font-mono"
                  >
                    {formatINR(activeChartPoint.amount).replace(/\.00$/, '')}
                  </text>
                </g>
              )}
            </svg>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-2">
            <div className="rounded-lg bg-[#EFF5FF] dark:bg-[#101C3D] border border-blue-100 dark:border-slate-800 px-3 py-2">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">{period}</div>
              <div className="mt-0.5 text-sm font-bold font-mono text-[#0B132B] dark:text-white tabular-nums truncate">
                {formatCurrency(periodCollection)}
              </div>
            </div>
            <div className="rounded-lg bg-[#EFF5FF] dark:bg-[#101C3D] border border-blue-100 dark:border-slate-800 px-3 py-2">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Monthly Total</div>
              <div className="mt-0.5 text-sm font-bold font-mono text-[#0B132B] dark:text-white tabular-nums truncate">
                {formatCurrency(monthlyCollection)}
              </div>
            </div>
            <div className="rounded-lg bg-[#EFF5FF] dark:bg-[#101C3D] border border-blue-100 dark:border-slate-800 px-3 py-2">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">7-Day Avg / Day</div>
              <div className="mt-0.5 text-sm font-bold font-mono text-[#0B132B] dark:text-white tabular-nums truncate">
                {formatCurrency(Math.round(chartSeries.avgDaily))}
              </div>
            </div>
            <div className="rounded-lg bg-[#EFF5FF] dark:bg-[#101C3D] border border-blue-100 dark:border-slate-800 px-3 py-2">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">Transactions</div>
              <div className="mt-0.5 text-sm font-bold font-mono text-[#0B132B] dark:text-white tabular-nums truncate">
                {displayTransactions.length}
              </div>
            </div>
          </div>
        </section>

        {/* Quick Actions Card (3 cols) */}
        <section
          aria-label="Quick Actions"
          className="lg:col-span-3 bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="bg-[#0B2568] text-white px-4 py-2.5 flex items-center gap-2">
            <Zap className="h-4 w-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-bold tracking-tight">{t.quickActions}</h3>
          </div>
          <div className="p-3 grid grid-cols-2 gap-2.5 flex-1">
            <button
              type="button"
              onClick={() => onNavigate('customers')}
              className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
            >
              <UserPlus className="h-5 w-5 text-[#1D5CE5]" />
              <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                {t.addCustomer}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onOpenQuickCreate('application')}
              className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
            >
              <FilePlus2 className="h-5 w-5 text-emerald-600" />
              <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                {t.newApplication}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('transactions')}
              className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
            >
              <CreditCard className="h-5 w-5 text-[#E61C24]" />
              <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                {t.newPayment}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate(role === 'ADMIN' || role === 'MANAGER' ? 'cashbook' : 'bills-receipts')}
              className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
            >
              <Printer className="h-5 w-5 text-[#0D2A6C] dark:text-blue-400" />
              <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                {t.createReceipt}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('appointments')}
              className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
            >
              <CalendarCheck className="h-5 w-5 text-violet-600" />
              <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                Appointments
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('bills-receipts')}
              className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
            >
              <Receipt className="h-5 w-5 text-[#1D5CE5]" />
              <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                Bills / Receipts
              </span>
            </button>
            {role === 'ADMIN' ? (
              <button
                type="button"
                onClick={() => onNavigate('expenses')}
                className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
              >
                <Wallet className="h-5 w-5 text-amber-600" />
                <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                  {t.addExpense}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('csc-orders')}
                className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
              >
                <Layers className="h-5 w-5 text-amber-600" />
                <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                  CSC Orders
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate(role === 'ADMIN' || role === 'MANAGER' ? 'reports' : 'services')}
              className="rounded-lg bg-[#F7FAFF] hover:bg-[#EAF1FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 p-2.5 flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
            >
              <BarChart3 className="h-5 w-5 text-emerald-600" />
              <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight">
                {role === 'ADMIN' || role === 'MANAGER' ? 'View Reports' : 'Services'}
              </span>
            </button>
          </div>
        </section>

        {/* Today's Reminders Card (3 cols) */}
        <section
          aria-label="Operational Reminders"
          className="lg:col-span-3 bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="bg-[#0B2568] text-white px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="h-4 w-4 text-amber-400 shrink-0" />
              <h3 className="text-sm font-bold tracking-tight truncate">Today&apos;s Reminders</h3>
            </div>
            <button
              type="button"
              onClick={() => (onOpenApplicationScope ? onOpenApplicationScope('all') : onNavigate('applications'))}
              className="text-[11px] font-semibold text-blue-200 hover:text-white inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <span>View All</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1">
            <button
              type="button"
              onClick={() => (onOpenApplicationScope ? onOpenApplicationScope('all') : onNavigate('applications'))}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 hover:bg-slate-50 dark:hover:bg-[#101C3D]/60 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-7 w-7 rounded-md bg-blue-50 dark:bg-blue-950/60 text-[#1D5CE5] flex items-center justify-center shrink-0">
                  <Calendar className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0B132B] dark:text-white truncate">
                    Pending Follow-ups
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {erpSummary ? erpSummary.reminders.pendingFollowUps : pendingApplications} items queued
                  </div>
                </div>
              </div>
              <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => onNavigate(role === 'ADMIN' ? 'master-settings' : 'approvals')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 hover:bg-slate-50 dark:hover:bg-[#101C3D]/60 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-7 w-7 rounded-md bg-amber-50 dark:bg-amber-950/60 text-amber-600 flex items-center justify-center shrink-0">
                  <Hourglass className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0B132B] dark:text-white truncate">
                    Pending Approvals
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {pendingApprovalsCount} awaiting review
                  </div>
                </div>
              </div>
              <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => onNavigate('transactions')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 hover:bg-slate-50 dark:hover:bg-[#101C3D]/60 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-7 w-7 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 flex items-center justify-center shrink-0">
                  <IndianRupee className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0B132B] dark:text-white truncate">
                    Due Payments
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    {formatCurrency(pendingPaymentsTotal)}
                  </div>
                </div>
              </div>
              <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => (onOpenApplicationScope ? onOpenApplicationScope('pending_docs') : onNavigate('applications'))}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 hover:bg-slate-50 dark:hover:bg-[#101C3D]/60 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-7 w-7 rounded-md bg-violet-50 dark:bg-violet-950/60 text-violet-600 flex items-center justify-center shrink-0">
                  <FileText className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0B132B] dark:text-white truncate">
                    Missing / Pending Docs
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {erpSummary?.reminders.missingOrPendingDocs ?? 0} checklist items
                  </div>
                </div>
              </div>
              <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => (onOpenApplicationScope ? onOpenApplicationScope('overdue') : onNavigate('applications'))}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 hover:bg-slate-50 dark:hover:bg-[#101C3D]/60 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-7 w-7 rounded-md bg-red-50 dark:bg-red-950/60 text-[#E61C24] flex items-center justify-center shrink-0">
                  <AlertTriangle className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0B132B] dark:text-white truncate">
                    Overdue SLA / Unassigned
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {erpSummary?.reminders.overdueSlaApplications ?? 0} overdue · {erpSummary?.reminders.unassignedApplications ?? 0} unassigned
                  </div>
                </div>
              </div>
              <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            </button>
          </div>
        </section>
      </div>

      {/* Lower 3-Column Bento: Recent Activities | Business Overview Donut | Live Operations */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Recent Activities Feed (5 cols) */}
        <section className="lg:col-span-5 bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden flex flex-col">
          <div className="bg-[#0B2568] text-white px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-blue-300 shrink-0" />
              <h3 className="text-sm font-bold tracking-tight">Recent Activities</h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('transactions')}
              className="text-[11px] font-semibold text-blue-200 hover:text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <span>View All</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1">
            {activityFeed.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No recent applications or payment activities recorded yet.
              </div>
            ) : (
              activityFeed.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  className="w-full px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-[#101C3D]/60 text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 ${
                        item.kind === 'payment'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-400'
                          : 'bg-blue-100 text-[#1D5CE5] dark:bg-blue-950/70 dark:text-blue-400'
                      }`}
                    >
                      {item.kind === 'payment' ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <FileText className="h-3.5 w-3.5" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#0B132B] dark:text-white truncate">
                        {item.title}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 shrink-0 tabular-nums">
                    {item.dateText}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>

        {/* Business Overview Donut Card (4 cols) */}
        <section className="lg:col-span-4 bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden flex flex-col">
          <div className="bg-[#0B2568] text-white px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <PieChart className="h-4 w-4 text-blue-300 shrink-0" />
              <h3 className="text-sm font-bold tracking-tight">Business Overview</h3>
            </div>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-white/15 text-blue-100">
              {getCurrentFyLabelIST()}
            </span>
          </div>

          <div className="p-4 flex flex-col sm:flex-row items-center gap-4 flex-1">
            {/* SVG Donut Ring */}
            <div className="relative h-32 w-32 shrink-0 flex items-center justify-center">
              <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
                <circle
                  cx="60"
                  cy="60"
                  r="44"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="16"
                  className="text-slate-100 dark:text-slate-800"
                />
                {(() => {
                  const r = 44;
                  const circ = 2 * Math.PI * r;
                  let offset = 0;
                  return businessDonut.slices.map((s) => {
                    const segLen = (Math.max(0, s.pct) / 100) * circ;
                    const el = segLen > 0 ? (
                      <circle
                        key={s.label}
                        cx="60"
                        cy="60"
                        r={r}
                        fill="none"
                        stroke={s.color}
                        strokeWidth="16"
                        strokeDasharray={`${segLen} ${circ - segLen}`}
                        strokeDashoffset={-offset}
                      />
                    ) : null;
                    offset += segLen;
                    return el;
                  });
                })()}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-2">
                <span className="text-xs font-bold text-[#0B132B] dark:text-white font-mono tabular-nums truncate max-w-[84px]">
                  {businessDonut.centerLabel}
                </span>
                <span className="text-[9px] text-slate-500 dark:text-slate-400 leading-tight">
                  {businessDonut.centerSub}
                </span>
              </div>
            </div>

            <div className="flex-1 w-full space-y-2 min-w-0">
              {businessDonut.slices.map((s) => (
                <div key={s.label} className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="text-slate-700 dark:text-slate-200 font-medium truncate">
                      {s.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">{s.detail}</span>
                    <span className="font-bold text-[#0B132B] dark:text-white w-8 text-right">
                      {s.pct}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Live Operations Snapshot Card (3 cols) */}
        <section className="lg:col-span-3 bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden flex flex-col">
          <div className="bg-[#0B2568] text-white px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Layers className="h-4 w-4 text-blue-300 shrink-0" />
              <h3 className="text-sm font-bold tracking-tight truncate">CSC Operations</h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(role === 'CUSTOMER' ? 'customer-portal' : 'csc-services')}
              className="text-[11px] font-semibold text-blue-200 hover:text-white inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <span>Details</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1">
            {[
              {
                label: 'Active Services',
                value: String(unifiedStats.activeServices),
                badgeClass: 'bg-blue-50 text-[#0D2A6C] dark:bg-blue-950/60 dark:text-blue-300',
                page: 'csc-services' as PageKey,
              },
              {
                label: 'PVC Pending',
                value: String(cscKpis?.pvcPendingOrders ?? 0),
                badgeClass: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
                page: 'csc-pvc' as PageKey,
              },
              {
                label: 'Open Grievances',
                value: String(cscKpis?.pendingGrievances ?? 0),
                badgeClass: 'bg-red-50 text-[#E61C24] dark:bg-red-950/60 dark:text-red-300',
                page: 'csc-grievances' as PageKey,
              },
              {
                label: 'e-KYC Pending',
                value: String(cscKpis?.ekycPending ?? 0),
                badgeClass: 'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
                page: 'csc-schemes' as PageKey,
              },
              {
                label: 'CSC Collection',
                value: formatINR(cscKpis?.totalCollection ?? 0).replace(/\.00$/, ''),
                badgeClass: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
                page: 'csc-orders' as PageKey,
              },
            ].map((row) => (
              <button
                key={row.label}
                type="button"
                onClick={() => onNavigate(role === 'CUSTOMER' ? 'customer-portal' : row.page)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-[#101C3D]/60 text-left transition-colors cursor-pointer"
              >
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
                  {row.label}
                </span>
                <span className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold tabular-nums ${row.badgeClass}`}>
                  {row.value}
                </span>
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* ERP Modules (All Sections) Launch Grid */}
      <section className="bg-white dark:bg-[#0B132B] border border-slate-200/90 dark:border-slate-800 rounded-xl p-4 shadow-sm">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Bookmark className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
            <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
              ERP Modules (All Sections)
            </h3>
          </div>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {erpModuleTiles.length} permitted workspaces
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 xl:grid-cols-9 gap-2.5">
          {erpModuleTiles.map((tile) => (
            <button
              key={tile.id}
              type="button"
              onClick={() => onNavigate(tile.page)}
              className="group rounded-xl bg-[#F8FAFF] hover:bg-[#ECF3FF] dark:bg-[#070D1F] dark:hover:bg-[#101C3D] border border-slate-200/80 dark:border-slate-800 hover:border-[#0D2A6C]/50 p-3 flex flex-col items-center justify-center gap-2 text-center transition-all cursor-pointer"
            >
              <div className={`h-9 w-9 rounded-lg flex items-center justify-center ${tile.tone}`}>
                {tile.icon}
              </div>
              <span className="text-[11px] font-semibold text-[#0B132B] dark:text-slate-100 leading-tight line-clamp-2">
                {tile.label}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Part 13: CSC Digital Service Center — 24 Operational KPIs */}
      {role !== 'CUSTOMER' && cscKpis && (() => {
        const useUnifiedCatalog = unifiedStats.totalServices > 0 || unifiedStats.categories > 0;
        const liveCategoriesCount = unifiedStats.categories || unifiedStats.totalCategories;
        const liveSubcategoriesCount = unifiedStats.subcategories || unifiedStats.totalSubcategories;
        const liveTotalServicesCount = unifiedStats.totalServices;
        const liveActiveServicesCount = unifiedStats.activeServices;
        const liveInactiveServicesCount = unifiedStats.inactiveServices;
        const liveCatalogSummary = formatCatalogCountSummary({
          categories: liveCategoriesCount,
          subcategories: liveSubcategoriesCount,
          totalServices: liveTotalServicesCount,
        });
        const liveOrdersCount = useUnifiedCatalog && unifiedStats.orders !== undefined ? unifiedStats.orders : cscKpis.totalOrders;
        const liveSalesAmount = useUnifiedCatalog && unifiedStats.sales !== undefined ? unifiedStats.sales : cscKpis.totalSales;
        const liveCollectionAmount = useUnifiedCatalog && unifiedStats.collection !== undefined ? unifiedStats.collection : cscKpis.totalCollection;
        const liveDueAmount = useUnifiedCatalog && unifiedStats.due !== undefined ? unifiedStats.due : cscKpis.totalDue;
        const liveTodaysSales = useUnifiedCatalog && unifiedStats.todaysSales !== undefined ? unifiedStats.todaysSales : cscKpis.todaysSales;
        const liveMonthlySales = useUnifiedCatalog && unifiedStats.monthlySales !== undefined ? unifiedStats.monthlySales : cscKpis.monthlySales;
        const liveCustomersCount = useUnifiedCatalog && unifiedStats.totalCustomers !== undefined ? Math.max(unifiedStats.totalCustomers, cscKpis.totalCustomers) : cscKpis.totalCustomers;
        return (
        <section
          aria-label="CSC Digital Center 24 Operational KPIs"
          className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4 shadow-sm"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div>
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                CSC Digital Service Center · 24 Live Operational KPIs
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                Live operational metrics across {liveCatalogSummary} ({liveActiveServicesCount} Active · {liveInactiveServicesCount} Inactive), PVC Printing, Grievances, PM-JAY, MMSBY &amp; e-KYC
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <span>From</span>
                <input
                  type="date"
                  value={kpiFromDate}
                  onChange={(e) => setKpiFromDate(e.target.value)}
                  className="h-8 px-2 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md font-mono text-[#0B132B] dark:text-slate-100"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <span>To</span>
                <input
                  type="date"
                  value={kpiToDate}
                  onChange={(e) => setKpiToDate(e.target.value)}
                  className="h-8 px-2 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md font-mono text-[#0B132B] dark:text-slate-100"
                />
              </label>
              {(kpiFromDate || kpiToDate) && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setKpiFromDate('');
                    setKpiToDate('');
                  }}
                >
                  Clear Dates
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => void loadCscKpis({ notifyOnError: true })} loading={cscKpiLoading}>
                Sync KPIs
              </Button>
            </div>
          </div>

          {/* 24 KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Total Customers', value: String(liveCustomersCount), mono: false },
              { label: 'Total Categories', value: String(liveCategoriesCount), mono: false },
              { label: 'Total Services', value: String(liveTotalServicesCount), mono: false },
              { label: 'Active Services', value: String(liveActiveServicesCount), mono: false, tone: 'text-emerald-700 dark:text-emerald-400' },
              { label: 'Inactive Services', value: String(liveInactiveServicesCount), mono: false },
              { label: 'Total Orders', value: String(liveOrdersCount), mono: false },
              { label: 'Pending Applications', value: String(cscKpis.pendingApplications), mono: false, tone: 'text-amber-600 dark:text-amber-400' },
              { label: 'Processing Apps', value: String(cscKpis.processingApplications), mono: false, tone: 'text-[#0D2A6C] dark:text-blue-400' },
              { label: 'Completed Apps', value: String(cscKpis.completedApplications), mono: false, tone: 'text-emerald-700 dark:text-emerald-400' },
              { label: 'Total Sales', value: formatINR(liveSalesAmount), mono: true },
              { label: 'Total Collection', value: formatINR(liveCollectionAmount), mono: true, tone: 'text-emerald-700 dark:text-emerald-400' },
              { label: 'Total Due', value: formatINR(liveDueAmount), mono: true, tone: 'text-[#E61C24] dark:text-red-400' },
              { label: "Today's Sales", value: formatINR(liveTodaysSales), mono: true },
              { label: 'Monthly Sales', value: formatINR(liveMonthlySales), mono: true },
              { label: 'PVC Individual Orders', value: String(cscKpis.pvcIndividualOrders), mono: false },
              { label: 'PVC Wholesale Orders', value: String(cscKpis.pvcWholesaleOrders), mono: false },
              { label: 'Total PVC Cards Printed', value: String(cscKpis.totalPvcCardsPrinted), mono: false },
              { label: 'PVC Pending Orders', value: String(cscKpis.pvcPendingOrders), mono: false, tone: 'text-amber-600 dark:text-amber-400' },
              { label: 'Total Grievances', value: String(cscKpis.totalGrievances), mono: false },
              { label: 'Pending Grievances', value: String(cscKpis.pendingGrievances), mono: false, tone: 'text-amber-600 dark:text-amber-400' },
              { label: 'MMSBY Orders', value: String(cscKpis.mmsbyOrders), mono: false },
              { label: 'Ayushman Bharat Orders', value: String(cscKpis.ayushmanBharatOrders), mono: false },
              { label: 'e-KYC Pending', value: String(cscKpis.ekycPending), mono: false, tone: 'text-amber-600 dark:text-amber-400' },
              { label: 'e-KYC Completed', value: String(cscKpis.ekycCompleted), mono: false, tone: 'text-emerald-700 dark:text-emerald-400' },
            ].map((kpi) => (
              <div
                key={kpi.label}
                className="bg-[#F4F7FC] dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 rounded-lg p-3"
              >
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                  {kpi.label}
                </div>
                <div
                  className={`mt-1 text-base font-bold tabular-nums truncate ${
                    kpi.mono ? 'font-mono ' : ''
                  }${kpi.tone ?? 'text-[#0B132B] dark:text-white'}`}
                >
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          {/* Quick Module Links & Category / Trend Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="lg:col-span-6 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0B132B] dark:text-white">
                  Category Revenue Breakdown
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Top active service categories
                </span>
              </div>
              {cscKpis.categoryBreakdown.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                  Configure service rates and place CSC orders to view category revenue breakdown.
                </p>
              ) : (
                <div className="space-y-2">
                  {cscKpis.categoryBreakdown.slice(0, 5).map((cat) => {
                    const maxSales = Math.max(
                      1,
                      ...cscKpis.categoryBreakdown.map((c) => c.sales)
                    );
                    const pct = Math.min(100, Math.round((cat.sales / maxSales) * 100));
                    return (
                      <div key={cat.categoryName} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-800 dark:text-slate-200 truncate">
                            {cat.categoryName} ({cat.orders})
                          </span>
                          <span className="font-mono font-medium text-[#0B132B] dark:text-white tabular-nums shrink-0">
                            {formatINR(cat.sales)}
                          </span>
                        </div>
                        <div className="h-1.5 bg-slate-100 dark:bg-[#101C3D] rounded-full overflow-hidden">
                          <div className="h-full bg-[#0D2A6C] dark:bg-blue-500" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="lg:col-span-6 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-[#0B132B] dark:text-white">
                    Recent Daily Sales Trend
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Sales vs Collection (INR)
                  </span>
                </div>
                {cscKpis.dailySalesTrend.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                    No CSC orders recorded in the selected date window yet.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
                    {cscKpis.dailySalesTrend.slice(-4).map((d) => (
                      <div
                        key={d.date}
                        className="px-3 py-1.5 flex items-center justify-between text-xs bg-neutral-50/50 dark:bg-neutral-950/50"
                      >
                        <span className="font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                          {formatDateIST(d.date)} · {d.orders} ord
                        </span>
                        <span className="font-mono text-[#0B132B] dark:text-white tabular-nums">
                          Sales {formatINR(d.sales)} · Coll {formatINR(d.collection)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => onNavigate('csc-services')}>
                  CSC Services &amp; Rates
                </Button>
                <Button variant="outline" size="sm" onClick={() => onNavigate('csc-orders')}>
                  CSC Orders
                </Button>
                <Button variant="outline" size="sm" onClick={() => onNavigate('csc-pvc')}>
                  PVC Printing
                </Button>
                <Button variant="outline" size="sm" onClick={() => onNavigate('csc-grievances')}>
                  Grievance &amp; RTI
                </Button>
                <Button variant="outline" size="sm" onClick={() => onNavigate('csc-schemes')}>
                  Schemes Hub
                </Button>
                <Button variant="outline" size="sm" onClick={() => onNavigate('annapurna-yojana')}>
                  Annapurna Yojana
                </Button>
              </div>
            </div>
          </div>
        </section>
        );
      })()}

      {/* Main Content Split: Recent Applications Table + Overviews */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Recent Applications Table (8 cols) */}
        <section className="lg:col-span-8 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-sm">
          <div className="px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                Recent Applications
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Click any row to inspect details or update status
              </p>
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={appSearch}
                onChange={(e) => {
                  setAppSearch(e.target.value);
                  setAppPage(1);
                }}
                placeholder="Filter applications..."
                aria-label="Filter recent applications"
                className="w-full h-9 pl-8 pr-3 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-lg text-[#0B132B] dark:text-slate-100 focus:outline-none focus:border-[#0D2A6C]"
              />
            </div>
          </div>

          <div className="px-4 sm:px-5 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-neutral-50/50 dark:bg-neutral-950/40 flex items-center gap-1 overflow-x-auto">
            {STATUS_FILTERS.map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => {
                  setStatusFilter(status);
                  setAppPage(1);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === status
                    ? 'bg-[#0B2568] text-white dark:bg-white dark:text-[#0B132B]'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#0D2A6C]/90 hover:text-[#0B132B] dark:hover:text-white'
                }`}
              >
                {status}
              </button>
            ))}
          </div>

          <DataTable
            columns={applicationColumns}
            data={paginatedApps.items}
            rowKey={(r) => r.applicationNo}
            loading={isRefreshing}
            pagination={paginatedApps.pagination}
            onPageChange={setAppPage}
            onRowClick={(row) => {
              if (erpSummary && onOpenApplicationScope) {
                onOpenApplicationScope('all', row.applicationNo);
              } else {
                onSelectApplication(row);
              }
            }}
            emptyTitle="No matching applications"
            emptyDescription="Clear the filter or create a new application."
            emptyActionLabel="Reset Filters"
            onEmptyAction={() => {
              setAppSearch('');
              setStatusFilter('All');
              setAppPage(1);
            }}
          />
        </section>

        {/* Right Column: Application Status Overview + Service/Customer Overview (4 cols) */}
        <div className="lg:col-span-4 space-y-5">
          <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                Application Status Overview
              </h3>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                {statusBreakdown.total} total
              </span>
            </div>

            <div className="mt-4 h-2.5 w-full rounded-full bg-slate-100 dark:bg-[#101C3D] overflow-hidden flex">
              {statusBreakdown.items.map(
                (item) =>
                  item.count > 0 && (
                    <div
                      key={item.label}
                      style={{ width: `${item.pct}%` }}
                      className={`${item.barColor} h-full`}
                      title={`${item.label}: ${item.count}`}
                    />
                  )
              )}
            </div>

            <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {statusBreakdown.items.map((item) => (
                <div
                  key={item.label}
                  className="py-2.5 flex items-center justify-between text-xs"
                >
                  <StatusText status={item.label} />
                  <div className="flex items-center gap-3 font-mono tabular-nums">
                    <span className="text-[#0B132B] dark:text-white font-semibold">{item.count}</span>
                    <span className="text-slate-400 w-9 text-right">{item.pct}%</span>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {role === 'ADMIN' && isWidgetVisible('Service-wise Reports') && serviceRates.length > 0 && (
            <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                  {t.dashboardWidgets['Service-wise Reports']}
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('reports')}
                  className="text-xs font-medium text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Open Reports
                </button>
              </div>
              <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
                {serviceRates.slice(0, 4).map((sr) => (
                  <div key={sr.serviceCode} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-[#0B132B] dark:text-white truncate">{sr.serviceName}</div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        Charge {formatCurrency(sr.customerCharge)} · Cost {formatCurrency(sr.serviceCost)}
                      </div>
                    </div>
                    <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 shrink-0 tabular-nums">
                      +{formatCurrency(sr.profitAmount)}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                Customer Overview
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('customers')}
                className="text-xs font-medium text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
              >
                View all
              </button>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2 pb-4 border-b border-slate-100 dark:border-slate-800 text-center">
              <div className="py-2 bg-[#F4F7FC] dark:bg-[#070D1F] rounded-lg">
                <div className="text-base font-bold text-[#0B132B] dark:text-white tabular-nums">
                  {customerSegments.individual}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Individual</div>
              </div>
              <div className="py-2 bg-[#F4F7FC] dark:bg-[#070D1F] rounded-lg">
                <div className="text-base font-bold text-[#0B132B] dark:text-white tabular-nums">
                  {customerSegments.corporate}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Corporate</div>
              </div>
              <div className="py-2 bg-[#F4F7FC] dark:bg-[#070D1F] rounded-lg">
                <div className="text-base font-bold text-[#0B132B] dark:text-white tabular-nums">
                  {customerSegments.government}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Gov.</div>
              </div>
            </div>

            <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {customers.slice(0, 4).map((cust) => (
                <div
                  key={cust.id}
                  className="py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    {onOpenCustomerProfile && cust.customerCode ? (
                      <button
                        type="button"
                        onClick={() => onOpenCustomerProfile(cust.customerCode)}
                        className="text-xs font-medium text-[#0B132B] dark:text-white hover:text-[#0D2A6C] dark:hover:text-blue-400 hover:underline cursor-pointer truncate text-left block max-w-full"
                      >
                        {cust.fullName}{' '}
                        <span className="font-mono text-[11px] text-[#0D2A6C] dark:text-blue-400">
                          ({cust.customerCode})
                        </span>
                      </button>
                    ) : (
                      <div className="text-xs font-medium text-[#0B132B] dark:text-white truncate">
                        {cust.fullName}
                      </div>
                    )}
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {cust.segment} · {cust.totalApplications} applications
                    </div>
                  </div>
                  <div className="font-mono text-xs font-medium text-[#0B132B] dark:text-slate-200 tabular-nums shrink-0">
                    {formatCurrency(cust.totalSpent)}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Recent Transactions Table */}
      {isWidgetVisible('Recent Activities') && (
        <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-sm">
          <div className="px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">
                Recent Transactions
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Latest payment collections across service counters
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate('transactions')}
            >
              View Ledger
            </Button>
          </div>

          <DataTable
            columns={transactionColumns}
            data={paginatedTxns.items}
            rowKey={(tRow) => tRow.id}
            loading={isRefreshing}
            pagination={paginatedTxns.pagination}
            onPageChange={setTxnPage}
          />
        </section>
      )}
    </div>
  );
};
