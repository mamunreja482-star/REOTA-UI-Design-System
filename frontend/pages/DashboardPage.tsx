import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileText,
  FolderClock,
  PauseCircle,
  Printer,
  Sparkles,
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
import { erpApi } from '../services/erpApi';
import { SecurityApiError } from '../services/securityApi';
import { extractFriendlyErrorMessage } from '../services/firebase';
import { formatINR } from '../services/formatters';
import { API_SYNC_TOPICS } from '../services/realtimeApiSync';
import {
  computeUnifiedKpiSummary,
  getKolkataTodayIso,
} from '../../shared/paymentLedger';
import {
  RevenueBucketPoint,
  RevenueCashUpiChart,
} from '../components/dashboard/RevenueCashUpiChart';
import { TopServicesStatusChart } from '../components/dashboard/TopServicesStatusChart';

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

interface UnifiedTxnRow {
  id: string;
  receiptId: string;
  applicationNo: string;
  customerName: string;
  paymentType: string;
  paymentMethodRaw: string;
  amount: number;
  status: string;
  recordedAt: string;
}

const SHOW_LIMIT_OPTIONS = [10, 50, 100] as const;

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
      // Fallback below
    }
  }
  return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : '';
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function formatWeekdayShortFromIso(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d, 6, 0, 0));
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
    }).format(dt);
  } catch {
    return isoDate.slice(5);
  }
}

function classifyPaymentChannel(method?: string): 'cash' | 'upi' {
  const normalized = String(method || '').toLowerCase();
  if (
    normalized.includes('upi') ||
    normalized.includes('mobile') ||
    normalized.includes('online') ||
    normalized.includes('gpay') ||
    normalized.includes('phonepe') ||
    normalized.includes('paytm') ||
    normalized.includes('qr') ||
    normalized.includes('bank') ||
    normalized.includes('card')
  ) {
    return 'upi';
  }
  return 'cash';
}

function getAppStatusMeta(status: ApplicationRecord['status']) {
  if (status === 'Completed') {
    return {
      label: 'Completed',
      className: 'text-emerald-600 dark:text-emerald-400',
      Icon: CheckCircle2,
    };
  }
  if (status === 'Processing') {
    return {
      label: 'Processing',
      className: 'text-blue-600 dark:text-blue-400',
      Icon: Sparkles,
    };
  }
  if (status === 'On Hold') {
    return {
      label: 'On Hold',
      className: 'text-red-600 dark:text-red-400',
      Icon: PauseCircle,
    };
  }
  return {
    label: 'Pending',
    className: 'text-amber-600 dark:text-amber-400',
    Icon: Clock,
  };
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  currentUser,
  erpSummary,
  applications,
  transactions,
  onNavigate,
  onOpenApplicationScope,
  onOpenApplicationBill,
  onSelectApplication,
  onShowToast,
}) => {
  const [cscKpis, setCscKpis] = useState<CscAdminDashboardKpis | null>(null);
  const [liveErpSummary, setLiveErpSummary] = useState<ErpDashboardSummary | null>(null);
  const [recentAppsLimit, setRecentAppsLimit] = useState<number>(10);
  const [recentTxnsLimit, setRecentTxnsLimit] = useState<number>(10);

  const role = currentUser?.role ?? 'ADMIN';
  const activeErpSummary = liveErpSummary ?? erpSummary;

  const loadCscKpis = useCallback(
    async (opts?: { notifyOnError?: boolean }) => {
      if (role === 'CUSTOMER') return;
      try {
        const res = await cscApi.getDashboardKpis({});
        setCscKpis(res.data);
      } catch (err) {
        if (err instanceof SecurityApiError && err.status === 401) {
          return;
        }
        if (opts?.notifyOnError) {
          onShowToast(
            'error',
            'CSC Dashboard Metrics Unavailable',
            extractFriendlyErrorMessage(err, 'Failed to load CSC operational KPIs.')
          );
        }
      }
    },
    [role, onShowToast]
  );

  const loadErpSummary = useCallback(async () => {
    if (role === 'CUSTOMER' || role === 'EMPLOYEE') return;
    try {
      const res = await erpApi.getDashboardSummary();
      if (res?.data) {
        setLiveErpSummary(res.data);
      }
    } catch (err) {
      if (err instanceof SecurityApiError && (err.status === 401 || err.status === 403)) {
        return;
      }
    }
  }, [role]);

  useEffect(() => {
    void loadCscKpis({ notifyOnError: false });
    void loadErpSummary();
  }, [loadCscKpis, loadErpSummary]);

  useEffect(() => {
    if (typeof window === 'undefined' || role === 'CUSTOMER') return;
    const topics = [
      API_SYNC_TOPICS.payments,
      API_SYNC_TOPICS.receipts,
      API_SYNC_TOPICS.invoices,
      API_SYNC_TOPICS.refunds,
      API_SYNC_TOPICS.applications,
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
        void loadErpSummary();
      }, 150);
    };
    for (const evt of topics) window.addEventListener(evt, handleSync);
    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      for (const evt of topics) window.removeEventListener(evt, handleSync);
    };
  }, [role, loadCscKpis, loadErpSummary]);

  // Unified applications list (deduplicated)
  const allApplications = useMemo<ApplicationRecord[]>(() => {
    const byNo = new Map<string, ApplicationRecord>();
    for (const app of applications) {
      if (app.applicationNo) byNo.set(app.applicationNo, app);
    }
    if (activeErpSummary?.recentApplications) {
      for (const a of activeErpSummary.recentApplications) {
        const mapped: ApplicationRecord = {
          id: a.id,
          applicationNo: a.applicationNo,
          customerId: 0,
          customerCode: a.customerId,
          customerName: a.customerSnapshot.fullName,
          customerPhone: a.customerSnapshot.mobile,
          serviceName: a.serviceSnapshot.name,
          category: a.serviceSnapshot.categoryName,
          feeAmount: a.financialSummary.netPayable ?? a.financialSummary.serviceCharge,
          paidAmount: a.financialSummary.netCollected ?? a.financialSummary.totalPaid,
          balanceDue: a.financialSummary.balanceDue,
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
  }, [activeErpSummary, applications]);

  // Unified transactions list (deduplicated, sorted newest first)
  const allTransactions = useMemo<UnifiedTxnRow[]>(() => {
    const byKey = new Map<string, UnifiedTxnRow>();

    if (activeErpSummary?.recentPayments) {
      for (const p of activeErpSummary.recentPayments) {
        if (p.isVoided) continue;
        const key = String(p.receiptNo || p.transactionId || p.id);
        byKey.set(key, {
          id: `erp-${p.id}`,
          receiptId: p.receiptNo || p.transactionId || `PAY-${p.id}`,
          applicationNo: p.applicationNo || '',
          customerName: p.customerName || 'Walk-in Customer',
          paymentType: p.paymentMethod || p.paymentType || 'Cash',
          paymentMethodRaw: p.paymentMethod || 'Cash',
          amount: Number(p.amount) || 0,
          status: p.verificationStatus === 'Confirmed' ? 'Paid' : p.verificationStatus || 'Paid',
          recordedAt: p.recordedAt || '',
        });
      }
    }

    for (const txn of transactions) {
      if (txn.type === 'Refund') continue;
      const key = String(txn.referenceNo || txn.id);
      if (!byKey.has(key)) {
        byKey.set(key, {
          id: `txn-${txn.id}`,
          receiptId: txn.referenceNo || `TXN-${txn.id}`,
          applicationNo: txn.applicationNo || '',
          customerName: txn.customerName || 'Walk-in Customer',
          paymentType: txn.paymentMethod === 'Mobile Banking' ? 'UPI' : txn.paymentMethod || 'Cash',
          paymentMethodRaw: txn.paymentMethod || 'Cash',
          amount: Number(txn.amount) || 0,
          status: txn.status || 'Paid',
          recordedAt: txn.recordedAt || '',
        });
      }
    }

    return Array.from(byKey.values()).sort((a, b) => {
      const ta = Date.parse(a.recordedAt || '') || 0;
      const tb = Date.parse(b.recordedAt || '') || 0;
      return tb - ta;
    });
  }, [activeErpSummary?.recentPayments, transactions]);

  // Daily Cash vs UPI buckets (strictly Asia/Kolkata)
  const todayIso = activeErpSummary?.kpis?.asOfDateKolkata || getKolkataTodayIso();

  const dailyChannelMap = useMemo(() => {
    const map = new Map<string, { cash: number; upi: number; cashCount: number; upiCount: number }>();
    for (const row of allTransactions) {
      if (row.status !== 'Paid' && row.status !== 'Confirmed') continue;
      const iso = extractIsoDateIST(row.recordedAt);
      if (!iso) continue;
      const prev = map.get(iso) || { cash: 0, upi: 0, cashCount: 0, upiCount: 0 };
      const channel = classifyPaymentChannel(row.paymentMethodRaw);
      if (channel === 'upi') {
        prev.upi += row.amount;
        prev.upiCount += 1;
      } else {
        prev.cash += row.amount;
        prev.cashCount += 1;
      }
      map.set(iso, prev);
    }
    return map;
  }, [allTransactions]);

  const sevenDayRevenuePoints = useMemo<RevenueBucketPoint[]>(() => {
    const pts: RevenueBucketPoint[] = [];
    for (let i = 6; i >= 0; i--) {
      const iso = shiftIsoDate(todayIso, -i);
      const bucket = dailyChannelMap.get(iso) || { cash: 0, upi: 0, cashCount: 0, upiCount: 0 };
      pts.push({
        key: iso,
        label: formatWeekdayShortFromIso(iso),
        cash: bucket.cash,
        upi: bucket.upi,
        cashCount: bucket.cashCount,
        upiCount: bucket.upiCount,
      });
    }
    return pts;
  }, [todayIso, dailyChannelMap]);

  const monthRevenuePoints = useMemo<RevenueBucketPoint[]>(() => {
    const [yearStr, monthStr] = todayIso.split('-');
    const year = Number(yearStr) || 2026;
    const month = Number(monthStr) || 1;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const weekRanges = [
      { key: 'w1', label: 'Days 1–7', start: 1, end: 7 },
      { key: 'w2', label: 'Days 8–14', start: 8, end: 14 },
      { key: 'w3', label: 'Days 15–21', start: 15, end: 21 },
      { key: 'w4', label: 'Days 22–28', start: 22, end: Math.min(28, daysInMonth) },
      ...(daysInMonth > 28
        ? [{ key: 'w5', label: `Days 29–${daysInMonth}`, start: 29, end: daysInMonth }]
        : []),
    ];

    return weekRanges.map((wk) => {
      let cash = 0;
      let upi = 0;
      let cashCount = 0;
      let upiCount = 0;
      for (let day = wk.start; day <= wk.end; day++) {
        const iso = `${yearStr}-${monthStr}-${String(day).padStart(2, '0')}`;
        const bucket = dailyChannelMap.get(iso);
        if (bucket) {
          cash += bucket.cash;
          upi += bucket.upi;
          cashCount += bucket.cashCount;
          upiCount += bucket.upiCount;
        }
      }
      return { key: wk.key, label: wk.label, cash, upi, cashCount, upiCount };
    });
  }, [todayIso, dailyChannelMap]);

  // Top 4 KPI summary values (single shared formula: Asia/Kolkata TODAY + App & Standalone PVC DUE)
  const fallbackKpiSummary = useMemo(
    () =>
      computeUnifiedKpiSummary({
        applications: activeErpSummary?.recentApplications ?? [],
        payments: activeErpSummary?.recentPayments ?? [],
        asOfDateKolkata: todayIso,
      }),
    [activeErpSummary?.recentApplications, activeErpSummary?.recentPayments, todayIso]
  );

  const todayCollection =
    typeof activeErpSummary?.kpis?.todayCollection === 'number'
      ? Math.max(0, activeErpSummary.kpis.todayCollection)
      : fallbackKpiSummary.todayCollection;

  const dueAmount = useMemo(() => {
    if (typeof activeErpSummary?.kpis?.totalOutstanding === 'number') {
      return Math.max(0, activeErpSummary.kpis.totalOutstanding);
    }
    if (activeErpSummary?.recentApplications?.length) {
      return fallbackKpiSummary.totalDue;
    }
    return allApplications.reduce(
      (sum, app) =>
        sum +
        (typeof app.balanceDue === 'number'
          ? Math.max(0, app.balanceDue)
          : Math.max(0, app.feeAmount - app.paidAmount)),
      0
    );
  }, [activeErpSummary, fallbackKpiSummary.totalDue, allApplications]);

  const dueBreakdown = activeErpSummary?.kpis?.dueBreakdown ?? null;
  const dueBreakdownLabel = dueBreakdown
    ? `Apps ${formatINR(dueBreakdown.applicationDue)} · PVC ${formatINR(dueBreakdown.standalonePvcDue)}${
        dueBreakdown.excludedLinkedPvcCount > 0
          ? ` (${dueBreakdown.excludedLinkedPvcCount} linked excl.)`
          : ''
      }`
    : null;

  const activeApplications = activeErpSummary
    ? activeErpSummary.kpis.activeApplications
    : allApplications.filter((a) => a.status === 'Processing' || a.status === 'Pending').length;

  const totalApplications = activeErpSummary
    ? Math.max(activeErpSummary.kpis.totalApplications || 0, allApplications.length)
    : allApplications.length;

  const pvcPendingCount = cscKpis?.pvcPendingOrders ?? 0;
  const pendingDocsCount = activeErpSummary?.reminders?.missingOrPendingDocs ?? 0;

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

  const visibleRecentApps = useMemo(
    () => allApplications.slice(0, recentAppsLimit),
    [allApplications, recentAppsLimit]
  );

  const visibleRecentTxns = useMemo(
    () => allTransactions.slice(0, recentTxnsLimit),
    [allTransactions, recentTxnsLimit]
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Row 1: 4 Clean KPI Summary Cards right at the top */}
      <section
        className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4"
        aria-label="Key Performance Indicators"
      >
        <button
          type="button"
          onClick={() => onNavigate('transactions')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-300 dark:hover:border-emerald-700 rounded-xl px-4 sm:px-5 py-4 transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-bold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            TODAY
          </div>
          <div className="mt-1.5 text-xl sm:text-[26px] font-extrabold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 leading-tight truncate">
            {formatINR(todayCollection)}
          </div>
        </button>

        <button
          type="button"
          onClick={openDueScope}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-amber-300 dark:hover:border-amber-700 rounded-xl px-4 sm:px-5 py-4 transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-bold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            DUE
          </div>
          <div className="mt-1.5 text-xl sm:text-[26px] font-extrabold font-mono tabular-nums text-amber-600 dark:text-amber-400 leading-tight truncate">
            {formatINR(dueAmount)}
          </div>
          {dueBreakdownLabel && (
            <div className="mt-1 text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate" title={dueBreakdownLabel}>
              {dueBreakdownLabel}
            </div>
          )}
        </button>

        <button
          type="button"
          onClick={() => onNavigate('applications')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700 rounded-xl px-4 sm:px-5 py-4 transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-bold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            ACTIVE
          </div>
          <div className="mt-1.5 text-xl sm:text-[26px] font-extrabold font-mono tabular-nums text-slate-900 dark:text-white leading-tight truncate">
            {activeApplications}/{totalApplications}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('csc-pvc')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-600 rounded-xl px-4 sm:px-5 py-4 transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-bold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            PVC PENDING
          </div>
          <div className="mt-1.5 text-xl sm:text-[26px] font-extrabold font-mono tabular-nums text-slate-900 dark:text-white leading-tight truncate">
            {pvcPendingCount}
          </div>
        </button>
      </section>

      {/* Row 2: 2 Corporate Analytics Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch">
        <RevenueCashUpiChart
          sevenDayPoints={sevenDayRevenuePoints}
          monthPoints={monthRevenuePoints}
        />
        <TopServicesStatusChart applications={allApplications} />
      </div>

      {/* Row 3: Middle-Bottom — Reminders (Only Due / Docs) | Recent Applications */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left: Reminders (Only Due / Docs) */}
        <section
          className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col transition-colors"
          aria-label="Reminders (Only Due / Docs)"
        >
          <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800">
            <h2 className="text-[14px] font-bold text-slate-900 dark:text-white">
              Reminders <span className="font-normal text-slate-500 dark:text-slate-400">(Only Due / Docs)</span>
            </h2>
          </div>

          <div className="p-4 space-y-3 flex-1 flex flex-col justify-center">
            <button
              type="button"
              onClick={openDueScope}
              className="w-full flex items-center justify-between gap-3 px-4 py-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-amber-50/70 dark:hover:bg-amber-950/30 border border-slate-200/80 dark:border-slate-700/80 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="h-9 w-9 rounded-lg bg-amber-100 dark:bg-amber-900/40 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <AlertCircle className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-bold text-slate-900 dark:text-white truncate">
                    Balance Due
                  </div>
                  <div className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate" title={dueBreakdownLabel || 'Open pending payment queue'}>
                    {dueBreakdownLabel || 'Open pending payment queue'}
                  </div>
                </div>
              </div>
              <span className="text-[13.5px] font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400 shrink-0">
                {formatINR(dueAmount)}
              </span>
            </button>

            <button
              type="button"
              onClick={openDocsScope}
              className="w-full flex items-center justify-between gap-3 px-4 py-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-blue-50/70 dark:hover:bg-blue-950/30 border border-slate-200/80 dark:border-slate-700/80 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="h-9 w-9 rounded-lg bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0">
                  <FolderClock className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-bold text-slate-900 dark:text-white truncate">
                    Pending Docs
                  </div>
                  <div className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                    Checklist items awaiting upload
                  </div>
                </div>
              </div>
              <span className="text-[14px] font-bold font-mono tabular-nums text-slate-900 dark:text-white shrink-0">
                {pendingDocsCount}
              </span>
            </button>
          </div>
        </section>

        {/* Right: Recent Applications */}
        <section
          className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col transition-colors"
          aria-label="Recent Applications"
        >
          <div className="px-4 sm:px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[14px] font-bold text-slate-900 dark:text-white">
              Recent Applications
            </h2>

            <div className="flex items-center gap-3 shrink-0">
              <label className="inline-flex items-center gap-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                <span>Show:</span>
                <select
                  aria-label="Recent applications rows"
                  value={recentAppsLimit}
                  onChange={(e) => setRecentAppsLimit(Number(e.target.value))}
                  className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {SHOW_LIMIT_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                onClick={() => onNavigate('applications')}
                className="inline-flex items-center gap-1 text-[12px] font-semibold text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer whitespace-nowrap"
              >
                View all <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 flex-1 max-h-[340px] overflow-y-auto">
            {visibleRecentApps.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                No applications recorded yet.
              </div>
            ) : (
              visibleRecentApps.map((app) => {
                const st = getAppStatusMeta(app.status);
                const StatusIcon = st.Icon;
                return (
                  <div
                    key={app.id}
                    className="px-4 sm:px-5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectApplication(app)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-[12px] font-bold font-mono text-slate-900 dark:text-white whitespace-nowrap">
                          {app.applicationNo}
                        </span>
                        <span className="text-[12px] font-bold text-slate-800 dark:text-slate-100 uppercase truncate">
                          {app.customerName}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {app.serviceName}
                      </div>
                    </button>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1 text-[11.5px] font-semibold whitespace-nowrap ${st.className}`}
                      >
                        <StatusIcon className="h-3.5 w-3.5 shrink-0" />
                        {st.label}
                      </span>
                      <button
                        type="button"
                        aria-label={`Open receipt for ${app.applicationNo}`}
                        title="Open bill / details"
                        onClick={() => {
                          if (app.applicationNo && onOpenApplicationBill) {
                            onOpenApplicationBill(app.applicationNo);
                          } else {
                            onSelectApplication(app);
                          }
                        }}
                        className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white cursor-pointer transition-colors"
                      >
                        <FileText className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Row 4: Bottom — Recent Transactions (Cash / UPI / Print Bill) */}
      <section
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden transition-colors"
        aria-label="Recent Transactions (Cash / UPI / Print Bill)"
      >
        <div className="px-4 sm:px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[14px] font-bold text-slate-900 dark:text-white">
            Recent Transactions{' '}
            <span className="font-normal text-slate-500 dark:text-slate-400">
              (Cash / UPI / Print Bill)
            </span>
          </h2>

          <div className="flex items-center gap-3 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
              <span>Show:</span>
              <select
                aria-label="Recent transactions rows"
                value={recentTxnsLimit}
                onChange={(e) => setRecentTxnsLimit(Number(e.target.value))}
                className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {SHOW_LIMIT_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => onNavigate('transactions')}
              className="inline-flex items-center gap-1 text-[12px] font-semibold text-slate-700 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer whitespace-nowrap"
            >
              View Ledger <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs min-w-[680px]">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Receipt ID</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Customer Name</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Payment Type</th>
                <th className="py-2.5 px-3 whitespace-nowrap text-right">Amount</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {visibleRecentTxns.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-5 py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                  >
                    No transactions recorded yet.
                  </td>
                </tr>
              ) : (
                visibleRecentTxns.map((txn) => {
                  const isPaid = txn.status === 'Paid' || txn.status === 'Confirmed';
                  return (
                    <tr
                      key={txn.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <td className="py-2.5 px-4 sm:px-5 font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {txn.receiptId}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-700 dark:text-slate-200 uppercase max-w-[200px] truncate">
                        {txn.customerName}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {txn.paymentType}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                        {formatINR(txn.amount)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 font-semibold ${
                            isPaid
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {isPaid ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <Clock className="h-3.5 w-3.5 shrink-0" />
                          )}
                          {txn.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            if (txn.applicationNo && onOpenApplicationBill) {
                              onOpenApplicationBill(txn.applicationNo);
                            } else {
                              onNavigate('bills-receipts');
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
                        >
                          <Printer className="h-3 w-3 shrink-0" />
                          Print Bill
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
