import React, { useMemo, useState } from 'react';
import { ApplicationRecord } from '../../modules/types';

interface ServiceCategoryRow {
  label: string;
  completed: number;
  pending: number;
  total: number;
  barColor: string;
  pendingColor: string;
}

interface TopServicesStatusChartProps {
  applications: ApplicationRecord[];
}

const CATEGORY_DEFS = [
  {
    label: 'Aadhaar Services',
    barColor: '#2563EB',
    pendingColor: '#93C5FD',
    match: (text: string) =>
      text.includes('aadhaar') || text.includes('aadhar') || text.includes('uidai') || text.includes('e-kyc') || text.includes('ekyc'),
  },
  {
    label: 'PAN Card Services',
    barColor: '#10B981',
    pendingColor: '#6EE7B7',
    match: (text: string) =>
      text.includes('pan') || text.includes('nsdl') || text.includes('uti'),
  },
  {
    label: 'Ration Card Services',
    barColor: '#F59E0B',
    pendingColor: '#FDE68A',
    match: (text: string) =>
      text.includes('ration') || text.includes('food') || text.includes('khadya') || text.includes('nfsa'),
  },
  {
    label: 'Govt Schemes',
    barColor: '#8B5CF6',
    pendingColor: '#C4B5FD',
    match: (text: string) =>
      text.includes('scheme') ||
      text.includes('yojana') ||
      text.includes('ayushman') ||
      text.includes('farmer') ||
      text.includes('pm-') ||
      text.includes('annapurna') ||
      text.includes('lpg') ||
      text.includes('cpgrams') ||
      text.includes('pension') ||
      text.includes('scholarship') ||
      text.includes('caste') ||
      text.includes('income'),
  },
  {
    label: 'Banking',
    barColor: '#0EA5E9',
    pendingColor: '#7DD3FC',
    match: (text: string) =>
      text.includes('bank') ||
      text.includes('csp') ||
      text.includes('pnb') ||
      text.includes('aeps') ||
      text.includes('bill') ||
      text.includes('wbsedcl') ||
      text.includes('electric') ||
      text.includes('account') ||
      text.includes('insurance'),
  },
] as const;

function computeNiceAxisMax(maxVal: number): number {
  if (maxVal <= 5) return 5;
  if (maxVal <= 10) return 10;
  if (maxVal <= 20) return 20;
  if (maxVal <= 50) return 50;
  return Math.ceil(maxVal / 10) * 10;
}

export const TopServicesStatusChart: React.FC<TopServicesStatusChartProps> = ({
  applications,
}) => {
  const [hoveredLabel, setHoveredLabel] = useState<string | null>(null);

  const rows = useMemo<ServiceCategoryRow[]>(() => {
    const counts = CATEGORY_DEFS.map((def) => ({
      label: def.label,
      completed: 0,
      pending: 0,
      total: 0,
      barColor: def.barColor,
      pendingColor: def.pendingColor,
    }));

    for (const app of applications) {
      const hay = `${app.category || ''} ${app.serviceName || ''}`.toLowerCase();
      let idx = CATEGORY_DEFS.findIndex((d) => d.match(hay));
      if (idx === -1) {
        // Group miscellaneous citizen/digital services under Govt Schemes so real totals stay accurate
        idx = 3;
      }
      if (app.status === 'Completed') {
        counts[idx].completed += 1;
      } else {
        counts[idx].pending += 1;
      }
      counts[idx].total += 1;
    }

    return counts;
  }, [applications]);

  const maxTotal = useMemo(
    () => rows.reduce((m, r) => Math.max(m, r.total), 0),
    [rows]
  );
  const axisMax = computeNiceAxisMax(maxTotal);
  const ticks = useMemo(() => {
    const steps = 5;
    return Array.from({ length: steps + 1 }, (_, i) => Math.round((axisMax / steps) * i));
  }, [axisMax]);

  const activeRow = rows.find((r) => r.label === hoveredLabel) ?? null;

  return (
    <section
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 flex flex-col justify-between min-w-0 transition-colors"
      aria-label="Top Services & Work Status"
    >
      {/* Header + Completed / Pending legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h2 className="text-[14px] font-bold text-slate-900 dark:text-white truncate">
            Top Services &amp; Work Status
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
            {applications.length} total application{applications.length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="flex items-center gap-2 text-[11px] font-semibold shrink-0">
          <span className="text-emerald-600 dark:text-emerald-400">Completed</span>
          <span className="text-slate-300 dark:text-slate-600">/</span>
          <span className="text-amber-600 dark:text-amber-400">Pending</span>
        </div>
      </div>

      {/* Horizontal Bar Rows (~240px area) */}
      <div className="relative h-[220px] flex flex-col justify-between py-2">
        <div className="space-y-4 flex-1 flex flex-col justify-center">
          {rows.map((row) => {
            const completedPct = axisMax > 0 ? (row.completed / axisMax) * 100 : 0;
            const pendingPct = axisMax > 0 ? (row.pending / axisMax) * 100 : 0;
            const isHovered = hoveredLabel === row.label;

            return (
              <div
                key={row.label}
                onMouseEnter={() => setHoveredLabel(row.label)}
                onMouseLeave={() => setHoveredLabel(null)}
                className={`grid grid-cols-12 items-center gap-2.5 rounded-lg px-1 py-0.5 transition-colors cursor-default ${
                  isHovered ? 'bg-slate-50 dark:bg-slate-800/60' : ''
                }`}
              >
                <div className="col-span-5 sm:col-span-4 text-[11.5px] font-medium text-slate-700 dark:text-slate-300 text-right truncate">
                  {row.label}
                </div>

                <div className="col-span-7 sm:col-span-8 flex items-center gap-2 min-w-0">
                  <div className="flex-1 h-5 rounded-md bg-slate-100 dark:bg-slate-800/80 overflow-hidden flex items-center">
                    {row.completed > 0 && (
                      <div
                        style={{
                          width: `${Math.max(completedPct, 2)}%`,
                          backgroundColor: row.barColor,
                        }}
                        className="h-full transition-all duration-300"
                        title={`${row.label} — Completed: ${row.completed}`}
                      />
                    )}
                    {row.pending > 0 && (
                      <div
                        style={{
                          width: `${Math.max(pendingPct, 2)}%`,
                          backgroundColor: row.pendingColor,
                        }}
                        className="h-full transition-all duration-300"
                        title={`${row.label} — Pending: ${row.pending}`}
                      />
                    )}
                  </div>
                  <span className="w-7 text-right text-[11.5px] font-bold font-mono tabular-nums text-slate-800 dark:text-slate-100 shrink-0">
                    {row.total}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* X-Axis Scale */}
        <div className="grid grid-cols-12 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 mt-2">
          <div className="col-span-5 sm:col-span-4" />
          <div className="col-span-7 sm:col-span-8 pr-9 flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
            {ticks.map((t) => (
              <span key={t}>{t}</span>
            ))}
          </div>
        </div>

        {/* Interactive Tooltip */}
        {activeRow && (
          <div className="pointer-events-none absolute top-0 right-1 bg-slate-900 dark:bg-slate-950 text-white border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] tabular-nums z-10">
            <div className="font-semibold mb-0.5">{activeRow.label}</div>
            <div className="text-emerald-300">Completed: {activeRow.completed}</div>
            <div className="text-amber-300">Pending: {activeRow.pending}</div>
          </div>
        )}
      </div>
    </section>
  );
};
