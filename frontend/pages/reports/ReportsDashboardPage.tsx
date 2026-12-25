import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Download,
  RefreshCw,
  ArrowUpRight,
  TrendingUp,
  Users,
  FileText,
  IndianRupee,
} from 'lucide-react';
import { PageKey, UserProfile } from '../../modules/types';
import { formatINR } from '../../services/formatters';
import { ReportAuditLogItem, ReportingDashboardData, reportApi } from '../../services/reportApi';
import { erpApi } from '../../services/erpApi';
import { lpgApi } from '../../services/lpgApi';
import { financeApi } from '../../services/financeApi';
import { phase09Api } from '../../services/phase09Api';
import { useCloudSync } from '../../services/cloudSync';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { subscribeReportAuditLogsFromFirestore } from '../../services/reportFirestore';
import { Button } from '../../components/Button';
import { RewardsWorkspacePanels } from '../rewards/RewardsWorkspacePanels';
import { PvcReportsPanel } from '../../components/pvc/PvcReportsPanel';

export type ReportsModuleFilter =
  | 'ALL'
  | 'APPLICATIONS'
  | 'PVC_CARDS'
  | 'LPG'
  | 'CASHBOOK_CSP'
  | 'EMPLOYMENT'
  | 'BI_QA'
  | 'FEEDBACK_REWARDS';

interface ReportsDashboardPageProps {
  currentUser: UserProfile;
  initialModule?: ReportsModuleFilter;
  initialModuleSeq?: number;
  onNavigate: (page: PageKey) => void;
  onQuickOpenReport?: (reportKey: string) => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface ModuleReportRow {
  id: string;
  label: string;
  category: string;
  status: string;
  amount: number | null;
  date: string;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const esc = (v: string | number) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const ReportsDashboardPage: React.FC<ReportsDashboardPageProps> = ({
  currentUser,
  initialModule,
  initialModuleSeq = 0,
  onNavigate,
  onQuickOpenReport,
  onShowToast,
}) => {
  const cloudSync = useCloudSync();
  const [data, setData] = useState<ReportingDashboardData | null>(null);
  const [cloudAuditLogs, setCloudAuditLogs] = useState<ReportAuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [moduleLoading, setModuleLoading] = useState(false);
  const [moduleRows, setModuleRows] = useState<ModuleReportRow[]>([]);
  const [moduleNote, setModuleNote] = useState<string | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [financialYear, setFinancialYear] = useState('ALL');
  const [moduleFilter, setModuleFilter] = useState<ReportsModuleFilter>(
    initialModule ?? 'ALL'
  );
  useEffect(() => {
    if (initialModule) {
      setModuleFilter(initialModule);
    }
  }, [initialModule, initialModuleSeq]);
  const [searchStaff, setSearchStaff] = useState('');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const res = await reportApi.getDashboard({
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        financialYear: financialYear !== 'ALL' ? financialYear : undefined,
      });
      setData(res.data);
    } catch (err) {
      onShowToast('error', 'Failed to load Reporting Dashboard', extractFriendlyErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, financialYear, onShowToast]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const loadModuleReport = useCallback(async (mod: ReportsModuleFilter) => {
    if (mod === 'ALL' || mod === 'FEEDBACK_REWARDS' || mod === 'PVC_CARDS') {
      setModuleRows([]);
      setModuleNote(null);
      return;
    }
    setModuleLoading(true);
    setModuleNote(null);
    try {
      if (mod === 'APPLICATIONS') {
        const res = await erpApi.listApplications();
        const apps = Array.isArray(res.data) ? res.data : [];
        setModuleRows(
          apps.map((a) => ({
            id: a.applicationNo,
            label: `${a.customerSnapshot?.fullName || a.customerId} — ${a.serviceSnapshot?.name || ''}`,
            category: a.serviceSnapshot?.categoryName || 'Application',
            status: a.status,
            amount: Number(a.financialSummary?.serviceCharge ?? 0),
            date: String(a.createdAt || '').slice(0, 10),
          }))
        );
      } else if (mod === 'LPG') {
        const res = await lpgApi.getOverviewSafe();
        const bookings = res.overview.bookings || [];
        if (res.endpointMissing404) {
          setModuleNote('LPG API endpoint returned 404 in this environment; showing safe empty fallback.');
        }
        setModuleRows(
          bookings.map((b) => ({
            id: b.bookingId,
            label: `${b.cylinderType} — ${b.officialBookingRef || b.internalErpRef || b.bookingId} (${b.customerId})`,
            category: 'LPG Booking',
            status: b.status,
            amount: Number(b.cylinderAmount ?? 0) + Number(b.serviceFee ?? 0),
            date: String(b.bookingDate || '').slice(0, 10),
          }))
        );
      } else if (mod === 'CASHBOOK_CSP') {
        const [ledgerRes, finRes] = await Promise.all([
          erpApi.getFinanceLedger().catch(() => null),
          financeApi.getOverview('ENT-MAIN').catch(() => null),
        ]);
        const rows: ModuleReportRow[] = [];
        for (const p of ledgerRes?.data?.payments || []) {
          rows.push({
            id: p.receiptNo || p.transactionId,
            label: `${p.customerName} — ${p.serviceName} (${p.paymentMethod})`,
            category: `Shop Cash / ${p.counterCode || 'COUNTER-2'}`,
            status: p.isVoided ? 'VOIDED' : p.verificationStatus,
            amount: Number(p.amount || 0),
            date: String(p.recordedAt || '').slice(0, 10),
          });
        }
        for (const e of ledgerRes?.data?.expenses || []) {
          rows.push({
            id: e.voucherNo,
            label: `${e.category}: ${e.description}`,
            category: `Expense / ${e.counterCode || 'COUNTER-2'}`,
            status: e.status,
            amount: -Number(e.amount || 0),
            date: String(e.expenseDate || e.createdAt || '').slice(0, 10),
          });
        }
        for (const c of finRes?.data?.pnbCspLedger || []) {
          rows.push({
            id: c.cspTxnId,
            label: `${c.txnType} — ${c.customerRef} (Principal isolated in ENT-PNB-CSP)`,
            category: 'PNB CSP Commission (GL 4105)',
            status: c.commissionPostedVoucher ? 'POSTED' : 'ISOLATED',
            amount: Number(c.commissionIncome || 0),
            date: String(c.createdAt || '').slice(0, 10),
          });
        }
        setModuleNote(
          'PNB CSP customer principals remain strictly isolated in ENT-PNB-CSP; only commission income (GL 4105) is shown in revenue.'
        );
        setModuleRows(rows);
      } else if (mod === 'EMPLOYMENT') {
        const res = await financeApi.getEmployees();
        const emps = res.data?.employees || [];
        setModuleRows(
          emps.map((e: any) => {
            const gross = Number(e.basicSalary || 0) + Number(e.hra || 0) + Number(e.allowances || 0);
            const ded = Number(e.pfDeduction || 0) + Number(e.tdsDeduction || 0);
            return {
              id: e.empId,
              label: `${e.fullName} — ${e.designation}`,
              category: e.department || 'Operations',
              status: e.status,
              amount: Math.max(0, gross - ded),
              date: String(e.joinedDate || '').slice(0, 10),
            };
          })
        );
      } else if (mod === 'BI_QA') {
        const res = await phase09Api.getDashboard();
        const mods = res.data?.moduleBreakdown || [];
        setModuleRows(
          mods.map((m) => ({
            id: m.moduleName,
            label: `${m.passed}/${m.total} Passed · ${m.failed} Failed · ${m.blocked} Blocked`,
            category: 'BI & Quality Releases',
            status: `${m.qualityScorePct}%`,
            amount: null,
            date: '',
          }))
        );
      }
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err, 'Failed to load module report data.');
      setModuleNote(msg);
      setModuleRows([]);
      onShowToast('error', 'Module Report Load Failed', msg);
    } finally {
      setModuleLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadModuleReport(moduleFilter);
  }, [moduleFilter, loadModuleReport]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    const canListAudit =
      currentUser.role === 'ADMIN' ||
      currentUser.role === 'MANAGER' ||
      currentUser.role === 'AUDITOR';
    if (!activeSessionUid || !canListAudit) return;
    let lastErrorAt = 0;
    return subscribeReportAuditLogsFromFirestore(
      (logs) => setCloudAuditLogs(logs),
      (err) => {
        const now = Date.now();
        if (now - lastErrorAt > 8000) {
          lastErrorAt = now;
          onShowToast('error', 'Report Activity Sync Error', extractFriendlyErrorMessage(err));
        }
      }
    );
  }, [activeSessionUid, currentUser.role, onShowToast]);

  const recentActivity = useMemo(() => {
    const base = data?.recentReportsActivity ?? [];
    const seen = new Set<string>();
    const combined: ReportAuditLogItem[] = [];
    for (const item of [...cloudAuditLogs, ...base]) {
      const key = `${item.id}_${item.action}_${item.reportName}_${item.createdAt}`;
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(item);
      }
    }
    return combined.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }, [cloudAuditLogs, data?.recentReportsActivity]);

  const filteredModuleRows = useMemo(() => {
    return moduleRows.filter((r) => {
      if (fromDate && r.date && r.date < fromDate) return false;
      if (toDate && r.date && r.date > toDate) return false;
      return true;
    });
  }, [moduleRows, fromDate, toDate]);

  const handleExportModuleCsv = () => {
    const filename = `mun-report-${moduleFilter.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
    if (moduleFilter === 'ALL') {
      const rows = (data?.staffPerformance ?? []).map((s) => [
        s.staffId,
        s.staffName,
        s.totalAssigned,
        s.completed,
        s.overdue,
        `${s.completionRatePct}%`,
      ]);
      downloadCsvFile(filename, ['Staff ID', 'Name', 'Assigned', 'Completed', 'Overdue', 'Rate'], rows);
    } else {
      downloadCsvFile(
        filename,
        ['Reference ID', 'Details', 'Category', 'Status', 'Amount (INR)', 'Date'],
        filteredModuleRows.map((r) => [
          r.id,
          r.label,
          r.category,
          r.status,
          r.amount === null ? '' : r.amount,
          r.date,
        ])
      );
    }
    onShowToast('success', 'CSV Exported', filename);
  };

  const kpis = data?.kpis;
  const totalPayMix =
    (kpis?.paymentBreakdown.cash ?? 0) +
    (kpis?.paymentBreakdown.upi ?? 0) +
    (kpis?.paymentBreakdown.other ?? 0);

  const pct = (part: number) => (totalPayMix > 0 ? Math.round((part / totalPayMix) * 100) : 0);

  const filteredStaff = (data?.staffPerformance ?? []).filter(
    (s) =>
      !searchStaff.trim() ||
      s.staffId.toLowerCase().includes(searchStaff.toLowerCase()) ||
      s.staffName.toLowerCase().includes(searchStaff.toLowerCase())
  );

  const moduleLabelMap: Record<ReportsModuleFilter, string> = {
    ALL: 'All Modules',
    APPLICATIONS: 'Applications',
    PVC_CARDS: 'PVC Card Reports',
    LPG: 'LPG',
    CASHBOOK_CSP: 'Cashbook & CSP',
    EMPLOYMENT: 'Employment Management',
    BI_QA: 'BI & Quality Releases',
    FEEDBACK_REWARDS: 'Feedback & Rewards',
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <h1 className="text-xl font-bold text-[#0B132B] dark:text-white tracking-tight">
          Reporting &amp; Business Intelligence Dashboard
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          {moduleFilter !== 'FEEDBACK_REWARDS' && moduleFilter !== 'PVC_CARDS' && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportModuleCsv}
              icon={<Download className="h-3.5 w-3.5" />}
            >
              Export CSV
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            loading={loading || moduleLoading}
            onClick={() => {
              void loadDashboard();
              void loadModuleReport(moduleFilter);
            }}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs">
        <div>
          <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Module</label>
          <select
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value as ReportsModuleFilter)}
            aria-label="Filter report module"
            className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md font-medium"
          >
            <option value="ALL">All Modules</option>
            <option value="APPLICATIONS">Applications</option>
            <option value="PVC_CARDS">PVC Card Reports (8 Reports)</option>
            <option value="LPG">LPG</option>
            <option value="CASHBOOK_CSP">Cashbook &amp; CSP</option>
            <option value="EMPLOYMENT">Employment Management</option>
            <option value="BI_QA">BI &amp; Quality Releases</option>
            <option value="FEEDBACK_REWARDS">Module: Feedback &amp; Rewards</option>
          </select>
        </div>
        <div>
          <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Financial Year</label>
          <select
            value={financialYear}
            onChange={(e) => setFinancialYear(e.target.value)}
            className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md"
          >
            <option value="ALL">All Financial Years</option>
            <option value="2026-27">FY 2026-27 (Apr–Mar)</option>
            <option value="2025-26">FY 2025-26 (Apr–Mar)</option>
          </select>
        </div>
        <div>
          <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">From Date</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md"
          />
        </div>
        <div>
          <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">To Date</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full h-9 px-2.5 bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md"
          />
        </div>
        <div className="flex items-end gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setFromDate('');
              setToDate('');
              setFinancialYear('ALL');
              setModuleFilter('ALL');
            }}
          >
            Reset Filters
          </Button>
        </div>
      </div>

      {/* PVC Card Printing Reports (8 Reports) */}
      {moduleFilter === 'PVC_CARDS' && (
        <PvcReportsPanel
          currentUser={currentUser}
          initialFromDate={fromDate}
          initialToDate={toDate}
        />
      )}

      {/* Feedback & Rewards MIS Module View */}
      {moduleFilter === 'FEEDBACK_REWARDS' && (
        <RewardsWorkspacePanels
          activeTab="reports"
          currentUser={currentUser}
          onShowToast={onShowToast}
        />
      )}

      {/* Specific Operational Module Report View */}
      {moduleFilter !== 'ALL' && moduleFilter !== 'FEEDBACK_REWARDS' && moduleFilter !== 'PVC_CARDS' && (
        <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden text-xs">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#0B132B] dark:text-white">
                Module Report: {moduleLabelMap[moduleFilter]} ({filteredModuleRows.length})
              </h2>
              {moduleNote && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">{moduleNote}</p>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportModuleCsv}
              icon={<Download className="h-3.5 w-3.5" />}
            >
              Export CSV
            </Button>
          </div>
          {moduleLoading ? (
            <div className="p-6 text-center text-slate-500">Loading {moduleLabelMap[moduleFilter]} report data...</div>
          ) : filteredModuleRows.length === 0 ? (
            <div className="p-6 text-center text-slate-500">
              No records available for {moduleLabelMap[moduleFilter]} in the selected range.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">Reference</th>
                    <th className="px-4 py-2 font-medium">Details</th>
                    <th className="px-4 py-2 font-medium">Category</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium text-right">Amount</th>
                    <th className="px-4 py-2 font-medium text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredModuleRows.slice(0, 100).map((row, idx) => (
                    <tr key={`${row.id}_${idx}`}>
                      <td className="px-4 py-2 font-mono font-semibold whitespace-nowrap">{row.id}</td>
                      <td className="px-4 py-2 text-[#0B132B] dark:text-slate-100">{row.label}</td>
                      <td className="px-4 py-2 text-slate-500 whitespace-nowrap">{row.category}</td>
                      <td className="px-4 py-2 font-mono whitespace-nowrap">{row.status}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                        {row.amount === null ? '—' : formatINR(row.amount)}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-slate-500 whitespace-nowrap">
                        {row.date || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Primary KPI Grid */}
      {moduleFilter === 'ALL' && kpis && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Reports Generated</span>
                <BarChart3 className="h-4 w-4 text-slate-700 dark:text-slate-300" />
              </div>
              <div className="mt-2 text-2xl font-bold text-[#0B132B] dark:text-white tabular-nums">
                {kpis.totalReportsGenerated}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                Today: {kpis.dailyReportsCount} · 7d: {kpis.weeklyReportsCount} · 30d: {kpis.monthlyReportsCount}
              </div>
            </div>

            <button
              type="button"
              onClick={() => onQuickOpenReport ? onQuickOpenReport('CUST_COMPLETE_LIST') : onNavigate('reports-catalog')}
              className="text-left bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 hover:border-neutral-400 rounded-lg p-4 cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Total Customers</span>
                <Users className="h-4 w-4 text-slate-700 dark:text-slate-300" />
              </div>
              <div className="mt-2 text-2xl font-bold text-[#0B132B] dark:text-white tabular-nums flex items-center gap-2">
                {kpis.totalCustomers}
                <ArrowUpRight className="h-4 w-4 text-slate-400" />
              </div>
              <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                Active: {kpis.activeCustomers} · Growth: {kpis.growthIndicators.customerGrowthPct}%
              </div>
            </button>

            <button
              type="button"
              onClick={() => onQuickOpenReport ? onQuickOpenReport('APP_TOTAL_REPORT') : onNavigate('reports-catalog')}
              className="text-left bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 hover:border-neutral-400 rounded-lg p-4 cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Applications &amp; Success Rate</span>
                <FileText className="h-4 w-4 text-slate-700 dark:text-slate-300" />
              </div>
              <div className="mt-2 text-2xl font-bold text-[#0B132B] dark:text-white tabular-nums flex items-center gap-2">
                {kpis.totalApplications} <span className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">({kpis.applicationSuccessRatePct}%)</span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                Done: {kpis.completedApplications} · Pending: {kpis.pendingApplications} · Rej/Can: {kpis.rejectedOrCancelledApplications}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onQuickOpenReport ? onQuickOpenReport('CUST_DUE_REPORT') : onNavigate('reports-catalog')}
              className="text-left bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 hover:border-neutral-400 rounded-lg p-4 cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Collections vs Customer Dues</span>
                <IndianRupee className="h-4 w-4 text-slate-700 dark:text-slate-300" />
              </div>
              <div className="mt-2 text-xl font-bold text-[#0B132B] dark:text-white tabular-nums">
                {formatINR(kpis.totalCollections)}
              </div>
              <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-400 font-medium tabular-nums">
                Outstanding Dues: {formatINR(kpis.outstandingCustomerDues)}
              </div>
            </button>
          </div>

          {/* Financial Row + Payment Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-[#0B132B] dark:text-white">
                  Posted Financial Performance (Excludes PNB CSP Principal &amp; Draft/Reversed Vouchers)
                </h2>
                <TrendingUp className="h-4 w-4 text-slate-500" />
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-neutral-50/70 dark:bg-neutral-950/50">
                  <div className="text-[11px] text-slate-500">Total Income</div>
                  <div className="mt-1 text-lg font-bold text-[#0B132B] dark:text-white tabular-nums">
                    {currentUser.role === 'STAFF' ? 'Restricted' : formatINR(kpis.totalIncome)}
                  </div>
                </div>
                <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-neutral-50/70 dark:bg-neutral-950/50">
                  <div className="text-[11px] text-slate-500">Total Expenses</div>
                  <div className="mt-1 text-lg font-bold text-[#0B132B] dark:text-white tabular-nums">
                    {currentUser.role === 'STAFF' ? 'Restricted' : formatINR(kpis.totalExpenses)}
                  </div>
                </div>
                <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-neutral-50/70 dark:bg-neutral-950/50">
                  <div className="text-[11px] text-slate-500">Net Profit</div>
                  <div className="mt-1 text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    {currentUser.role === 'STAFF' ? 'Restricted' : formatINR(kpis.netProfit)}
                  </div>
                </div>
              </div>
              <p className="mt-3 text-[11px] text-slate-500">
                {kpis.growthIndicators.methodologyNote}
              </p>
            </div>

            <div className="lg:col-span-5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5">
              <h2 className="text-sm font-semibold text-[#0B132B] dark:text-white mb-3">
                Cash / UPI / Other Collection Summary
              </h2>
              <div className="space-y-2.5 text-xs">
                {[
                  { label: 'Cash', val: kpis.paymentBreakdown.cash, bar: 'bg-[#0B132B] dark:bg-white' },
                  { label: 'UPI / Digital', val: kpis.paymentBreakdown.upi, bar: 'bg-[#0D2A6C] dark:bg-blue-400' },
                  { label: 'Card / Bank / Other', val: kpis.paymentBreakdown.other, bar: 'bg-neutral-500' },
                ].map((item) => (
                  <div key={item.label}>
                    <div className="flex justify-between tabular-nums mb-1">
                      <span className="text-slate-700 dark:text-slate-300">{item.label}</span>
                      <span className="font-semibold text-[#0B132B] dark:text-white">
                        {formatINR(item.val)} ({pct(item.val)}%)
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 dark:bg-[#101C3D] rounded overflow-hidden">
                      <div className={`h-full ${item.bar}`} style={{ width: `${pct(item.val)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Staff Performance & Module Activation Status */}
      {moduleFilter === 'ALL' && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-[#0B132B] dark:text-white">
              Staff Performance &amp; SLA Compliance
            </h2>
            <input
              type="text"
              value={searchStaff}
              onChange={(e) => setSearchStaff(e.target.value)}
              placeholder="Search staff ID or name..."
              className="h-8 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 pr-3">Staff</th>
                  <th className="py-2 px-2 text-right">Assigned</th>
                  <th className="py-2 px-2 text-right">Done</th>
                  <th className="py-2 px-2 text-right">Overdue</th>
                  <th className="py-2 pl-2 text-right">Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredStaff.map((st) => (
                  <tr key={st.staffId}>
                    <td className="py-2 pr-3">
                      <div className="font-medium text-[#0B132B] dark:text-white">{st.staffName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{st.staffId}</div>
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums">{st.totalAssigned}</td>
                    <td className="py-2 px-2 text-right tabular-nums">{st.completed}</td>
                    <td className="py-2 px-2 text-right tabular-nums text-[#E61C24]">{st.overdue}</td>
                    <td className="py-2 pl-2 text-right tabular-nums font-semibold">{st.completionRatePct}%</td>
                  </tr>
                ))}
                {filteredStaff.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-500">
                      No staff assignments recorded in range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-[#0B132B] dark:text-white mb-2">
              Business Module Report Availability
            </h2>
            <div className="space-y-2 text-xs">
              {(data?.enabledBusinessModules ?? []).map((mod) => (
                <div
                  key={mod.key}
                  className="p-2.5 rounded border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-2"
                >
                  <div>
                    <div className="font-medium text-[#0B132B] dark:text-slate-100">{mod.label}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{mod.reason}</div>
                  </div>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-mono rounded ${
                      mod.enabled
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                        : 'bg-slate-100 text-slate-600 dark:bg-[#101C3D] dark:text-slate-400'
                    }`}
                  >
                    {mod.enabled ? 'ACTIVE' : 'HIDDEN'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
            <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2">
              Recent Report Activity
            </h3>
            <div className="space-y-1.5 text-[11px]">
              {recentActivity.slice(0, 5).map((act) => (
                <div key={`${act.id}_${act.createdAt}`} className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-300">
                  <span className="truncate">
                    <span className="font-mono font-semibold">{act.action}</span> · {act.reportName}
                  </span>
                  <span className="font-mono text-slate-400 shrink-0">{act.exportFormat}</span>
                </div>
              ))}
              {recentActivity.length === 0 && (
                <div className="text-slate-500">No report exports logged yet in this session.</div>
              )}
            </div>
          </div>
        </div>
      </div>
      )}
    </div>
  );
};
