import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Briefcase,
  ChevronDown,
  ChevronUp,
  CreditCard,
  FilePlus2,
  FileText,
  FolderClock,
  Gift,
  Landmark,
  Layers,
  Package,
  Printer,
  Receipt,
  RefreshCw,
  Settings,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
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
  PageKey,
  ServiceRateItem,
  TransactionRecord,
  UserProfile,
} from '../modules/types';
import { BRAND } from '../assets/brand';
import { Button } from '../components/Button';
import { StatusText } from '../components/StatusText';
import { QuickCreateMode } from '../components/QuickCreateModal';
import { CscAdminDashboardKpis } from '../../shared/cscTypes';
import { cscApi } from '../services/cscApi';
import { SecurityApiError } from '../services/securityApi';
import { extractFriendlyErrorMessage } from '../services/firebase';
import { formatDateIST, formatINR, getTodayIsoIST } from '../services/formatters';
import { useServicesStore } from '../services/servicesStore';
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

interface DashboardTransactionRow extends TransactionRecord {
  rawMethod: string;
}

function getUserInitials(fullName?: string): string {
  const clean = (fullName || 'MUN').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MC';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getCompactDateLabelIST(): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date());
  } catch {
    return formatDateIST(new Date());
  }
}

function formatPaymentMethodLabel(rawMethod?: string): string {
  const clean = String(rawMethod || '').trim();
  if (!clean) return 'Cash';
  const upper = clean.toUpperCase();
  if (upper === 'UPI' || upper === 'MOBILE BANKING') return 'UPI';
  if (upper === 'CARD') return 'Card';
  if (upper === 'BANK TRANSFER' || upper === 'BANK' || upper === 'NEFT' || upper === 'RTGS') {
    return 'Bank';
  }
  return clean;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  currentUser,
  pendingApprovalsCount = 0,
  erpSummary,
  customers,
  applications,
  transactions,
  onNavigate,
  onOpenApplicationScope,
  onOpenApplicationBill,
  onRefreshErp,
  onOpenQuickCreate,
  onSelectApplication,
  onShowToast,
}) => {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [cscKpis, setCscKpis] = useState<CscAdminDashboardKpis | null>(null);
  const [moreModulesOpen, setMoreModulesOpen] = useState(false);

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
        onShowToast('info', 'Dashboard Refreshed', 'Live counters updated.');
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  // Live ERP recent applications (fallback to passed applications prop)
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

  // Live ERP recent transactions (preserve original method label for Cash / UPI clarity)
  const displayTransactions = useMemo<DashboardTransactionRow[]>(() => {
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
        rawMethod: formatPaymentMethodLabel(p.paymentMethod),
        amount: p.amount,
        type: 'Collection',
        status: p.verificationStatus === 'Confirmed' ? 'Paid' : 'Pending',
        recordedAt: p.recordedAt,
      }));
    }
    return transactions.map((txn) => ({
      ...txn,
      rawMethod: formatPaymentMethodLabel(txn.paymentMethod),
    }));
  }, [erpSummary, transactions]);

  const recentFiveApplications = useMemo(
    () => displayApplications.slice(0, 5),
    [displayApplications]
  );
  const recentFiveTransactions = useMemo(
    () => displayTransactions.slice(0, 5),
    [displayTransactions]
  );

  // 4 core KPI metrics
  const totalAppsCount = erpSummary ? erpSummary.kpis.totalApplications : applications.length;
  const activeApplications = erpSummary
    ? erpSummary.kpis.activeApplications
    : applications.filter((a) => a.status === 'Processing' || a.status === 'Pending').length;

  const todayCollection = useMemo(() => {
    if (erpSummary) {
      return Math.max(0, erpSummary.kpis.todayCollection || 0);
    }
    const todayIso = getTodayIsoIST(0);
    return transactions
      .filter((txn) => txn.status === 'Paid' && txn.recordedAt.startsWith(todayIso))
      .reduce((sum, txn) => sum + txn.amount, 0);
  }, [erpSummary, transactions]);

  const pendingPaymentsTotal = useMemo(() => {
    if (typeof erpSummary?.kpis?.totalOutstanding === 'number') {
      return Math.max(0, erpSummary.kpis.totalOutstanding);
    }
    if (
      erpSummary?.recentApplications &&
      erpSummary.kpis.totalApplications <= erpSummary.recentApplications.length
    ) {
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

  const pendingDocsCount = erpSummary?.reminders?.missingOrPendingDocs ?? 0;
  const pvcPendingCount = cscKpis?.pvcPendingOrders ?? 0;
  const totalCustomers = erpSummary ? erpSummary.kpis.totalCustomers : customers.length;

  const userName = (currentUser?.fullName || 'Team Member').trim();
  const userInitials = getUserInitials(userName);
  const dateLabel = getCompactDateLabelIST();

  const quickNavLinks = useMemo(
    () =>
      [
        { label: 'CRM', page: 'customers' as PageKey, perm: 'customers.VIEW' },
        { label: 'Appointments', page: 'appointments' as PageKey, perm: 'appointments.VIEW' },
        { label: 'Annapurna', page: 'annapurna-yojana' as PageKey, perm: 'applications.VIEW' },
        { label: 'WBSEDCL', page: 'wbsedcl-billing' as PageKey, perm: 'transactions.VIEW' },
      ].filter((item) => canAccess(item.perm)),
    [canAccess]
  );

  const moreModules = useMemo(() => {
    const servicesCountLabel =
      unifiedStats.totalServices > 0 ? `${unifiedStats.totalServices} services` : 'Catalog & rates';
    return [
      {
        label: 'Services Catalog',
        sub: servicesCountLabel,
        page: 'services' as PageKey,
        icon: Layers,
        perm: 'services.VIEW',
      },
      {
        label: 'PVC Card Printing',
        sub: `${pvcPendingCount} pending`,
        page: 'csc-pvc' as PageKey,
        icon: Printer,
        perm: 'services.VIEW',
      },
      {
        label: 'CSC Orders',
        sub: 'Digital Seva orders',
        page: 'csc-orders' as PageKey,
        icon: ShoppingCart,
        perm: 'applications.VIEW',
      },
      {
        label: 'Daily Cashbook',
        sub: 'Cash count & closing',
        page: 'cashbook' as PageKey,
        icon: Wallet,
        perm: 'daily_cash.VIEW',
      },
      {
        label: 'Expenses',
        sub: 'Shop expense entries',
        page: 'expenses' as PageKey,
        icon: CreditCard,
        perm: 'expenses.VIEW',
      },
      {
        label: 'Finance Engine',
        sub: 'Accounts & vouchers',
        page: 'finance-hub' as PageKey,
        icon: Landmark,
        perm: 'finance_engine.VIEW',
      },
      {
        label: 'Feedback & Rewards',
        sub: 'Scratch cards & wallet',
        page: 'feedback' as PageKey,
        icon: Gift,
      },
      {
        label: 'HR & Payroll',
        sub: 'Staff, leave & salary',
        page: 'employees' as PageKey,
        icon: Briefcase,
        perm: 'employees.VIEW',
      },
      {
        label: 'Products & Stock',
        sub: 'Retail inventory',
        page: 'products' as PageKey,
        icon: Package,
        perm: 'products.VIEW',
      },
      {
        label: 'Reports & MIS',
        sub: `${totalCustomers} customers`,
        page: 'reports' as PageKey,
        icon: BarChart3,
        perm: 'report.view',
      },
      {
        label: 'Master Settings',
        sub:
          pendingApprovalsCount > 0
            ? `${pendingApprovalsCount} pending approval`
            : 'Branding & rates',
        page: 'master-settings' as PageKey,
        icon: SlidersHorizontal,
        perm: 'settings_proposal.VIEW',
      },
      {
        label: 'Security Center',
        sub: 'Devices & backups',
        page: 'security-dashboard' as PageKey,
        icon: ShieldCheck,
        perm: 'security_logs.VIEW',
      },
      {
        label: 'System Settings',
        sub: 'Config & preferences',
        page: 'settings' as PageKey,
        icon: Settings,
        perm: 'settings.VIEW',
      },
    ].filter((m) => canAccess(m.perm));
  }, [canAccess, unifiedStats.totalServices, pvcPendingCount, totalCustomers, pendingApprovalsCount]);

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

  const handlePrintTransaction = (txn: DashboardTransactionRow) => {
    if (txn.applicationNo && onOpenApplicationBill) {
      onOpenApplicationBill(txn.applicationNo);
    } else {
      onNavigate('bills-receipts');
    }
  };

  return (
    <div className="space-y-4">
      {/* Row 1: Operator Identity + Quick Links + 4 Primary Counter Actions */}
      <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl shadow-xs overflow-hidden">
        <div className="px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="h-9 w-9 rounded-lg bg-[#0D2A6C] text-white font-bold text-xs tracking-wide flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              {userInitials}
            </div>
            <div className="min-w-0">
              <div className="text-sm sm:text-[15px] font-bold tracking-tight text-[#0B132B] dark:text-white truncate uppercase">
                {userName}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {role} · {dateLabel}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
            <span className="text-slate-400 dark:text-slate-500 font-medium mr-0.5">Quick:</span>
            {quickNavLinks.map((link, idx) => (
              <React.Fragment key={link.page}>
                {idx > 0 && (
                  <span className="text-slate-300 dark:text-slate-700 select-none" aria-hidden="true">
                    |
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate(link.page)}
                  className="font-semibold text-[#0D2A6C] dark:text-blue-300 hover:underline cursor-pointer whitespace-nowrap px-0.5"
                >
                  {link.label}
                </button>
              </React.Fragment>
            ))}
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              aria-label="Refresh dashboard"
              title="Refresh live counters"
              className="ml-1 inline-flex items-center justify-center h-7 w-7 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="px-4 py-2.5 bg-[#F8FAFC] dark:bg-[#070D1F]/70 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => onOpenQuickCreate('customer')}
            className="gap-1.5"
          >
            <UserPlus className="h-3.5 w-3.5" />
            Add Customer
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenQuickCreate('application')}
            className="gap-1.5"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            New Application
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigate('transactions')}
            className="gap-1.5"
          >
            <Wallet className="h-3.5 w-3.5" />
            New Payment
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigate('bills-receipts')}
            className="gap-1.5"
          >
            <Receipt className="h-3.5 w-3.5" />
            Receipt
          </Button>
        </div>
      </section>

      {/* Row 2: 4 Core KPI Tiles */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3" aria-label="Key Operational Metrics">
        <button
          type="button"
          onClick={() => onNavigate('transactions')}
          className="text-left bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 hover:border-[#0D2A6C]/50 dark:hover:border-blue-500/50 rounded-xl px-4 py-3.5 transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Today
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 truncate">
            {formatINR(todayCollection)}
          </div>
        </button>

        <button
          type="button"
          onClick={openDueScope}
          className="text-left bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 hover:border-amber-500/60 rounded-xl px-4 py-3.5 transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Due
          </div>
          <div
            className={`mt-1 text-xl sm:text-2xl font-bold font-mono tabular-nums truncate ${
              pendingPaymentsTotal > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-[#0B132B] dark:text-white'
            }`}
          >
            {formatINR(pendingPaymentsTotal)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('applications')}
          className="text-left bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 hover:border-[#0D2A6C]/50 dark:hover:border-blue-500/50 rounded-xl px-4 py-3.5 transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Active
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-bold font-mono tabular-nums text-[#0B132B] dark:text-white truncate">
            {activeApplications}/{totalAppsCount}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('csc-pvc')}
          className="text-left bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 hover:border-[#0D2A6C]/50 dark:hover:border-blue-500/50 rounded-xl px-4 py-3.5 transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            PVC Pending
          </div>
          <div
            className={`mt-1 text-xl sm:text-2xl font-bold font-mono tabular-nums truncate ${
              pvcPendingCount > 0
                ? 'text-[#0D2A6C] dark:text-blue-400'
                : 'text-[#0B132B] dark:text-white'
            }`}
          >
            {pvcPendingCount}
          </div>
        </button>
      </section>

      {/* Row 3: Reminders (Only Due / Docs) | Recent 5 Applications */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Reminders — Strictly Due & Pending Docs */}
        <section className="lg:col-span-5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#0B132B] dark:text-white">
              Reminders <span className="font-normal text-slate-500 dark:text-slate-400">(Only Due / Docs)</span>
            </h2>
          </div>

          <div className="p-3 space-y-2 flex-1">
            <button
              type="button"
              onClick={openDueScope}
              className="w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#070D1F]/70 hover:border-amber-500/60 transition-colors text-left cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <AlertCircle
                  className={`h-4 w-4 shrink-0 ${
                    pendingPaymentsTotal > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0B132B] dark:text-white">
                    Balance Due
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Open pending payment queue
                  </div>
                </div>
              </div>
              <span
                className={`font-mono text-sm font-bold tabular-nums shrink-0 ${
                  pendingPaymentsTotal > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {formatINR(pendingPaymentsTotal)}
              </span>
            </button>

            <button
              type="button"
              onClick={openDocsScope}
              className="w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#070D1F]/70 hover:border-[#0D2A6C]/50 dark:hover:border-blue-500/50 transition-colors text-left cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <FolderClock
                  className={`h-4 w-4 shrink-0 ${
                    pendingDocsCount > 0 ? 'text-[#0D2A6C] dark:text-blue-400' : 'text-slate-400'
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#0B132B] dark:text-white">
                    Pending Docs
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Checklist items awaiting upload
                  </div>
                </div>
              </div>
              <span className="font-mono text-sm font-bold tabular-nums text-[#0B132B] dark:text-white shrink-0">
                {pendingDocsCount}
              </span>
            </button>

            {pendingPaymentsTotal === 0 && pendingDocsCount === 0 && (
              <p className="px-2 pt-1 text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                All clear — no pending dues or documents right now.
              </p>
            )}
          </div>
        </section>

        {/* Recent 5 Applications */}
        <section className="lg:col-span-7 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[#0B132B] dark:text-white">
              Recent 5 Applications
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('applications')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
            >
              View all <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1">
            {recentFiveApplications.map((app) => (
              <div
                key={app.id}
                className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-[#0D2A6C]/20 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => onSelectApplication(app)}
                  className="min-w-0 flex-1 text-left cursor-pointer"
                >
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-mono text-xs font-semibold text-[#0D2A6C] dark:text-blue-300">
                      {app.applicationNo}
                    </span>
                    <span className="text-xs font-medium text-[#0B132B] dark:text-white truncate">
                      {app.customerName}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {app.serviceName}
                  </div>
                </button>

                <div className="flex items-center gap-2.5 shrink-0">
                  <StatusText status={app.status} />
                  {onOpenApplicationBill && (
                    <button
                      type="button"
                      onClick={() => onOpenApplicationBill(app.applicationNo)}
                      title="Open Bill / Receipt"
                      className="text-slate-500 hover:text-[#0D2A6C] dark:text-slate-400 dark:hover:text-blue-300 p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
            {recentFiveApplications.length === 0 && (
              <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No applications yet. Click <strong>New Application</strong> above to start.
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Row 4: Recent 5 Transactions (Cash / UPI / Print Bill) */}
      <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[#0B132B] dark:text-white">
            Recent 5 Transactions{' '}
            <span className="font-normal text-slate-500 dark:text-slate-400">
              (Cash / UPI / Print Bill)
            </span>
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('transactions')}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
          >
            View Ledger <ArrowRight className="h-3 w-3" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {recentFiveTransactions.map((txn) => (
                <tr
                  key={txn.id}
                  className="hover:bg-slate-50 dark:hover:bg-[#0D2A6C]/20 transition-colors"
                >
                  <td className="px-4 py-2.5 font-mono font-semibold text-[#0B132B] dark:text-white whitespace-nowrap">
                    {txn.referenceNo}
                  </td>
                  <td className="px-4 py-2.5 text-[#0B132B] dark:text-slate-200 max-w-[220px] truncate">
                    {txn.customerName}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <span className="font-medium text-slate-600 dark:text-slate-300">
                      {txn.rawMethod}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums text-[#0B132B] dark:text-white whitespace-nowrap">
                    {formatINR(txn.amount)}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <StatusText status={txn.status} />
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handlePrintTransaction(txn)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-[#0D2A6C] dark:text-blue-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Printer className="h-3 w-3" />
                      Print Bill
                    </button>
                  </td>
                </tr>
              ))}
              {recentFiveTransactions.length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                  >
                    No transactions recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Row 5: Collapsible [More Modules v] + Compact Info Bar */}
      <section className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setMoreModulesOpen((prev) => !prev)}
            aria-expanded={moreModulesOpen}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-[#F8FAFC] dark:bg-[#070D1F] text-xs font-semibold text-[#0B132B] dark:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            More Modules
            {moreModulesOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2 tabular-nums">
            <span>v{BRAND.baseVersion}</span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1">
              <Users className="h-3 w-3" /> {totalCustomers} CRM
            </span>
            <span aria-hidden="true">·</span>
            <a
              href={BRAND.websiteUrl}
              className="text-[#0D2A6C] dark:text-blue-400 hover:underline font-sans font-medium"
            >
              www.muncomputer.org
            </a>
          </div>
        </div>

        {moreModulesOpen && (
          <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
            {moreModules.map((mod) => {
              const Icon = mod.icon;
              return (
                <button
                  key={mod.page}
                  type="button"
                  onClick={() => onNavigate(mod.page)}
                  className="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#070D1F]/70 hover:border-[#0D2A6C]/50 dark:hover:border-blue-500/50 transition-colors text-left cursor-pointer"
                >
                  <span className="h-8 w-8 rounded-md bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0 text-[#0D2A6C] dark:text-blue-300">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-[#0B132B] dark:text-white truncate">
                      {mod.label}
                    </span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {mod.sub}
                    </span>
                  </span>
                </button>
              );
            })}
            {canAccess('transactions.VIEW') && (
            <button
              type="button"
              onClick={() => onNavigate('wbsedcl-billing')}
              className="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#070D1F]/70 hover:border-[#0D2A6C]/50 dark:hover:border-blue-500/50 transition-colors text-left cursor-pointer"
            >
              <span className="h-8 w-8 rounded-md bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0 text-[#0D2A6C] dark:text-blue-300">
                <Zap className="h-4 w-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-[#0B132B] dark:text-white truncate">
                  WBSEDCL Bill Payment
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  Electricity slabs &amp; bill pay
                </span>
              </span>
            </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
