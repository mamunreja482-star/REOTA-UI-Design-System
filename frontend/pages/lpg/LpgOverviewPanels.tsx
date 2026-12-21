import React from 'react';
import { PackageCheck, Plus, ShieldAlert, Truck } from 'lucide-react';
import type { LpgOverviewPayload } from '../../services/lpgApi';
import type { LpgTabKey } from './LpgSubPanelsA';

interface LpgOverviewPanelsProps {
  data: LpgOverviewPayload;
  canOperate: boolean;
  canManage: boolean;
  onNavigateTab: (tab: LpgTabKey) => void;
  onOpenNewConsumer: () => void;
  onOpenAddDistributor: () => void;
}

function stockBadgeClasses(status: string): string {
  if (status === 'Balanced') {
    return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
  }
  if (status === 'Variance Alert') {
    return 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300 border-red-200 dark:border-red-800';
  }
  return 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800';
}

export const LpgOverviewPanels: React.FC<LpgOverviewPanelsProps> = ({
  data,
  canOperate,
  canManage,
  onNavigateTab,
  onOpenNewConsumer,
  onOpenAddDistributor,
}) => {
  const activeRule = data.reminderRules[0];
  const pendingRefCount = data.bookings.filter((b) => b.refVerificationStatus === 'Pending Verification').length;
  const dueSoonCount = data.reminders.filter((r) => r.status !== 'Upcoming').length;
  type LegacyStockVariant = { variant: string; filled: number; empty: number; varianceStatus: string };
  type LegacyStockSummary = { overallStatus?: string; totals: { filled: number; empty: number }; variants: LegacyStockVariant[] };
  const stock = (data as LpgOverviewPayload & { stock?: LegacyStockSummary }).stock;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">LPG Connections</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {data.connections.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">Linked to Existing Customer CRM</p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Total Bookings</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {data.bookings.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">{pendingRefCount} pending official ref</p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Refill Reminders Due</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-[#DC2626] dark:text-red-400">
            {dueSoonCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Rule v{activeRule?.version ?? 1} · {activeRule?.basis ?? 'Delivery Date'} +{activeRule?.intervalDays ?? 25}d
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Expected Closing Cash</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            ₹{data.cashRegister.expectedClosingCash.toLocaleString('en-IN')}
          </p>
          <p className="mt-1 text-xs text-slate-500">IST Date: {data.cashRegister.date}</p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-500 dark:text-slate-400">Cylinder Stock</p>
            <span
              className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${stockBadgeClasses(
                stock?.overallStatus ?? 'Not verified'
              )}`}
            >
              {stock?.overallStatus ?? 'Not verified'}
            </span>
          </div>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {stock?.totals.filled ?? 0}{' '}
            <span className="text-xs font-normal text-slate-500">filled</span> / {stock?.totals.empty ?? 0}{' '}
            <span className="text-xs font-normal text-slate-500">empty</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {(stock?.variants ?? []).map((v) => `${v.variant}: ${v.filled}/${v.empty}`).join(' · ')}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Quick Workspace Actions</h2>
            <div className="flex flex-wrap gap-2">
              {canOperate && (
                <button
                  type="button"
                  onClick={onOpenNewConsumer}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#0D2A6C] hover:bg-[#0A225F] text-white font-semibold cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" /> New LPG Consumer
                </button>
              )}
              {canManage && (
                <button
                  type="button"
                  onClick={onOpenAddDistributor}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-[#0D2A6C] text-[#0D2A6C] dark:border-blue-400 dark:text-blue-300 font-semibold cursor-pointer hover:bg-blue-50 dark:hover:bg-blue-950/30"
                >
                  <Truck className="h-3.5 w-3.5" /> Add Distributor
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            {(
              [
                ['consumers', 'Consumer Management'],
                ['connections', 'LPG Connections'],
                ['bookings', 'Booking Management'],
                ['deliveries', 'Delivery Management'],
                ['reminders', 'LPG Reminders'],
                ['cash-register', 'Daily Cash & Stock'],
                ['distributors', 'Distributor Management'],
                ['audit-logs', 'Audit Logs'],
              ] as Array<[LpgTabKey, string]>
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => onNavigateTab(tabKey)}
                className="px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
              <PackageCheck className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
              Cylinder Stock Reconciliation
            </h2>
            <button
              type="button"
              onClick={() => onNavigateTab('cash-register')}
              className="text-[11px] font-semibold text-[#0D2A6C] dark:text-blue-400 hover:underline cursor-pointer"
            >
              Manage Stock →
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-1.5 pr-3">Variant</th>
                  <th className="py-1.5 px-2 text-right">Filled</th>
                  <th className="py-1.5 px-2 text-right">Empty</th>
                  <th className="py-1.5 pl-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(stock?.variants ?? []).map((v) => (
                  <tr key={v.variant}>
                    <td className="py-1.5 pr-3 font-mono font-semibold">{v.variant}</td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">{v.filled}</td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">{v.empty}</td>
                    <td className="py-1.5 pl-2 text-right">
                      <span
                        className={`inline-block px-2 py-0.5 text-[10px] font-semibold rounded border ${stockBadgeClasses(
                          v.varianceStatus
                        )}`}
                      >
                        {v.varianceStatus}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            Security lock: Aadhaar last 4 digits only · IndianOil passwords/OTP/MPIN never collected.
          </p>
        </div>
      </div>
    </div>
  );
};
