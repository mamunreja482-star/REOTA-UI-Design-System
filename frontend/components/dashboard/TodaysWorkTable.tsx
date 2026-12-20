import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardList,
  Clock,
  PauseCircle,
  Printer,
  Search,
  Sparkles,
} from 'lucide-react';
import { ApplicationRecord } from '../../modules/types';
import { formatINR } from '../../services/formatters';

interface TodaysWorkTableProps {
  applications: ApplicationRecord[];
  selectedDateIso: string;
  selectedDateLabel: string;
  onSelectApplication: (app: ApplicationRecord) => void;
  onOpenApplicationBill?: (appNo: string) => void;
  onOpenBillsPage: () => void;
  onNewApplication: () => void;
}

const PAGE_SIZE_OPTIONS = [10, 50, 100] as const;

function getWorkStatusStyle(status: ApplicationRecord['status']): {
  bg: string;
  label: string;
  icon: 'done' | 'progress' | 'hold' | 'pending';
} {
  if (status === 'Completed') {
    return {
      bg: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900',
      label: 'Completed',
      icon: 'done',
    };
  }
  if (status === 'Processing') {
    return {
      bg: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900',
      label: 'In Progress',
      icon: 'progress',
    };
  }
  if (status === 'On Hold') {
    return {
      bg: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-900',
      label: 'On Hold',
      icon: 'hold',
    };
  }
  return {
    bg: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-900',
    label: 'Pending',
    icon: 'pending',
  };
}

function getIsoDateIST(rawDate: string | undefined): string {
  if (!rawDate) return '';
  const trimmed = String(rawDate).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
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
        // Fallback to raw ISO prefix
      }
    }
    return trimmed.slice(0, 10);
  }
  return '';
}

export const TodaysWorkTable: React.FC<TodaysWorkTableProps> = ({
  applications,
  selectedDateIso,
  selectedDateLabel,
  onSelectApplication,
  onOpenApplicationBill,
  onOpenBillsPage,
  onNewApplication,
}) => {
  const [pageSize, setPageSize] = useState<number>(10);
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [scope, setScope] = useState<'date' | 'all'>('all');

  const todayRows = useMemo(
    () => applications.filter((a) => getIsoDateIST(a.submittedAt) === selectedDateIso),
    [applications, selectedDateIso]
  );

  // Default to selected date when that date actually has records, otherwise show all recent work
  useEffect(() => {
    setScope(todayRows.length > 0 ? 'date' : 'all');
    setPage(1);
  }, [selectedDateIso, todayRows.length]);

  const scopedRows = useMemo(() => {
    const base = scope === 'date' ? todayRows : applications;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter((a) => {
      const refNo = String(a.applicationNo || '').toLowerCase();
      const name = String(a.customerName || '').toLowerCase();
      const service = String(a.serviceName || '').toLowerCase();
      const phone = String(a.customerPhone || '').toLowerCase();
      const code = String(a.customerCode || '').toLowerCase();
      return (
        refNo.includes(q) ||
        name.includes(q) ||
        service.includes(q) ||
        phone.includes(q) ||
        code.includes(q)
      );
    });
  }, [scope, todayRows, applications, searchQuery]);

  const totalItems = scopedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    setPage(1);
  }, [pageSize, searchQuery, scope]);

  const visibleRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return scopedRows.slice(start, start + pageSize);
  }, [scopedRows, safePage, pageSize]);

  const startEntry = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endEntry = Math.min(totalItems, safePage * pageSize);

  const pageNumbers = useMemo(() => {
    const pages: number[] = [];
    const maxButtons = 5;
    let start = Math.max(1, safePage - 2);
    const end = Math.min(totalPages, start + maxButtons - 1);
    start = Math.max(1, end - maxButtons + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    return pages;
  }, [safePage, totalPages]);

  const handleOpenReceipt = (app: ApplicationRecord) => {
    if (app.applicationNo && onOpenApplicationBill) {
      onOpenApplicationBill(app.applicationNo);
    } else {
      onOpenBillsPage();
    }
  };

  return (
    <section
      className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl shadow-xs flex flex-col overflow-hidden"
      aria-label="Today's All Work"
    >
      {/* Navy header bar with row filter and live search */}
      <div className="bg-gradient-to-r from-[#0A1E56] via-[#0F2C74] to-[#0A1E56] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <ClipboardList className="h-4 w-4 text-blue-200 shrink-0" />
          <h2 className="text-[14px] font-bold text-white whitespace-nowrap">
            Today&apos;s All Work
          </h2>
          <div
            className="hidden sm:inline-flex items-center rounded-md bg-white/10 p-0.5 border border-white/15"
            role="group"
            aria-label="Work date scope"
          >
            <button
              type="button"
              onClick={() => setScope('date')}
              className={`px-2 py-0.5 text-[10px] font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
                scope === 'date'
                  ? 'bg-white text-[#0A1E56]'
                  : 'text-blue-100 hover:text-white'
              }`}
            >
              {todayRows.length > 0 ? `Selected (${todayRows.length})` : 'Selected (0)'}
            </button>
            <button
              type="button"
              onClick={() => setScope('all')}
              className={`px-2 py-0.5 text-[10px] font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
                scope === 'all'
                  ? 'bg-white text-[#0A1E56]'
                  : 'text-blue-100 hover:text-white'
              }`}
            >
              All ({applications.length})
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <label className="flex items-center gap-1.5 text-[11px] font-medium text-blue-100 shrink-0">
            <span>Show</span>
            <select
              aria-label="Entries per page"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="h-7 rounded-md bg-white text-[#0B132B] px-2 text-xs font-semibold border border-white/30 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
            >
              {PAGE_SIZE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
            <span>entries</span>
          </label>

          <div className="relative flex-1 sm:flex-none sm:w-56">
            <Search className="h-3.5 w-3.5 text-slate-400 pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Ref No, Customer, Service..."
              aria-label="Search work table"
              className="w-full h-7 pl-8 pr-2.5 rounded-md bg-white text-[#0B132B] placeholder:text-slate-400 text-xs border border-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
            />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto flex-1">
        <table className="w-full text-left border-collapse text-xs min-w-[660px]">
          <thead>
            <tr className="bg-[#F4F7FC] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold text-[#0B132B] dark:text-slate-200">
              <th className="py-2.5 px-3.5 whitespace-nowrap">Ref No</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Customer Name</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Service</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Work Status</th>
              <th className="py-2.5 px-3 whitespace-nowrap text-right">Bill / Amount</th>
              <th className="py-2.5 px-3.5 whitespace-nowrap text-center">Receipt / Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {visibleRows.map((app) => {
              const st = getWorkStatusStyle(app.status);
              const fee = Number(app.feeAmount || 0);
              const paid = Number(app.paidAmount || 0);
              const balance = Math.max(0, fee - paid);
              const isPaid = fee > 0 ? balance <= 0.009 : paid >= 0;
              const isPartial = paid > 0 && balance > 0.009;
              return (
                <tr
                  key={app.id}
                  className="hover:bg-[#F8FAFF] dark:hover:bg-[#0D2A6C]/20 transition-colors"
                >
                  <td className="py-2.5 px-3.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onSelectApplication(app)}
                      className="font-mono font-semibold text-[#0D2A6C] dark:text-blue-300 hover:underline cursor-pointer"
                    >
                      {app.applicationNo}
                    </button>
                  </td>
                  <td className="py-2.5 px-3 font-semibold text-[#0B132B] dark:text-slate-100 max-w-[165px] truncate uppercase">
                    {app.customerName}
                  </td>
                  <td
                    className="py-2.5 px-3 text-slate-700 dark:text-slate-300 max-w-[200px] truncate"
                    title={app.serviceName}
                  >
                    {app.serviceName}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${st.bg}`}
                    >
                      {st.icon === 'done' && <CheckCircle2 className="h-3 w-3 shrink-0" />}
                      {st.icon === 'progress' && <Sparkles className="h-3 w-3 shrink-0" />}
                      {st.icon === 'hold' && <PauseCircle className="h-3 w-3 shrink-0" />}
                      {st.icon === 'pending' && <Clock className="h-3 w-3 shrink-0" />}
                      {st.label}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap text-right">
                    <span className="inline-flex items-center justify-end gap-1.5">
                      <span className="font-mono font-bold tabular-nums text-[#0B132B] dark:text-white">
                        {formatINR(fee)}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          isPaid
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                            : isPartial
                            ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                            : 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                        }`}
                      >
                        {isPaid ? 'Paid' : isPartial ? 'Partial' : 'Due'}
                      </span>
                    </span>
                  </td>
                  <td className="py-2.5 px-3.5 whitespace-nowrap text-center">
                    <button
                      type="button"
                      onClick={() => handleOpenReceipt(app)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-gradient-to-b from-[#2563EB] to-[#1D4ED8] hover:from-[#1D4ED8] hover:to-[#1E40AF] text-white text-[11px] font-semibold shadow-xs transition-colors cursor-pointer"
                    >
                      <Printer className="h-3 w-3" />
                      Receipt
                    </button>
                  </td>
                </tr>
              );
            })}
            {visibleRows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  {searchQuery.trim() ? (
                    <span>
                      No matching work found for <strong>&ldquo;{searchQuery.trim()}&rdquo;</strong>.
                    </span>
                  ) : scope === 'date' && applications.length > 0 ? (
                    <div className="space-y-2">
                      <p>No applications recorded on {selectedDateLabel}.</p>
                      <button
                        type="button"
                        onClick={() => setScope('all')}
                        className="inline-flex items-center px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-[#0D2A6C] dark:text-blue-300 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Show all {applications.length} recent applications
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p>No applications recorded yet.</p>
                      <button
                        type="button"
                        onClick={onNewApplication}
                        className="inline-flex items-center px-3 py-1.5 rounded-md bg-[#0D2A6C] text-white font-semibold hover:bg-[#0A2054] cursor-pointer"
                      >
                        New Application
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-[#FAFCFF] dark:bg-[#070D1F]/70 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
        <span className="tabular-nums">
          Showing <strong className="text-[#0B132B] dark:text-white">{startEntry}</strong> to{' '}
          <strong className="text-[#0B132B] dark:text-white">{endEntry}</strong> of{' '}
          <strong className="text-[#0B132B] dark:text-white">{totalItems}</strong> entries
        </span>

        <div className="inline-flex items-center gap-1" role="navigation" aria-label="Pagination">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="h-7 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B132B] text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            Previous
          </button>
          {pageNumbers.map((num) => (
            <button
              key={num}
              type="button"
              onClick={() => setPage(num)}
              aria-current={num === safePage ? 'page' : undefined}
              className={`h-7 min-w-[28px] px-2 rounded-md border font-semibold tabular-nums cursor-pointer transition-colors ${
                num === safePage
                  ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B132B] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {num}
            </button>
          ))}
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="h-7 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B132B] text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            Next
          </button>
        </div>
      </div>
    </section>
  );
};
