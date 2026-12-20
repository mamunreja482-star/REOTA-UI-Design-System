import React, { useMemo, useState } from 'react';
import { BarChart3, ChevronDown, TrendingDown, TrendingUp, Users, Wallet, Bell } from 'lucide-react';
import { formatINR } from '../../services/formatters';

export interface DailyCollectionPoint {
  isoDate: string;
  label: string;
  amount: number;
  count: number;
}

export type CollectionRangeDays = 7 | 14 | 30;

interface CollectionsOverviewChartProps {
  dailyPoints: DailyCollectionPoint[];
  rangeDays: CollectionRangeDays;
  onRangeChange: (days: CollectionRangeDays) => void;
  thisWeekTotal: number;
  thisMonthTotal: number;
  previousWeekTotal: number;
  previousMonthTotal: number;
  totalTransactionsInRange: number;
  previousTransactionsInRange: number;
  onViewReports?: () => void;
}

function formatCompactAxisINR(value: number): string {
  if (value <= 0) return '0';
  if (value >= 100_000) {
    const l = value / 100_000;
    return `${Number.isInteger(l) ? l : l.toFixed(1)}L`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return String(Math.round(value));
}

function formatWholeINR(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(safe);
}

function calcTrendPct(current: number, previous: number): number | null {
  if (previous <= 0 && current <= 0) return null;
  if (previous <= 0) return 100;
  return ((current - previous) / previous) * 100;
}

function computeNiceMax(maxVal: number): number {
  if (maxVal <= 0) return 10000;
  const raw = maxVal * 1.2;
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
  const normalized = raw / magnitude;
  let nice: number;
  if (normalized <= 1.2) nice = 1.25;
  else if (normalized <= 1.5) nice = 1.5;
  else if (normalized <= 2) nice = 2;
  else if (normalized <= 2.5) nice = 2.5;
  else if (normalized <= 3) nice = 3;
  else if (normalized <= 5) nice = 5;
  else nice = 10;
  return Math.ceil((nice * magnitude) / 500) * 500 || nice * magnitude;
}

export const CollectionsOverviewChart: React.FC<CollectionsOverviewChartProps> = ({
  dailyPoints,
  rangeDays,
  onRangeChange,
  thisWeekTotal,
  thisMonthTotal,
  previousWeekTotal,
  previousMonthTotal,
  totalTransactionsInRange,
  previousTransactionsInRange,
  onViewReports,
}) => {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const chartGeometry = useMemo(() => {
    const svgW = 640;
    const svgH = 210;
    const padL = 44;
    const padR = 20;
    const padT = 28;
    const padB = 30;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;

    const maxAmount = dailyPoints.reduce((m, p) => Math.max(m, p.amount), 0);
    const yMax = computeNiceMax(maxAmount);
    const steps = 5;
    const yTicks = Array.from({ length: steps + 1 }, (_, i) => (yMax / steps) * i);

    const n = dailyPoints.length;
    const coords = dailyPoints.map((pt, idx) => {
      const x = n <= 1 ? padL + plotW / 2 : padL + (idx / (n - 1)) * plotW;
      const y = padT + plotH - (Math.max(0, pt.amount) / yMax) * plotH;
      return { x, y, pt };
    });

    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');

    const areaPath =
      coords.length > 0
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
        : '';

    const labelStep = n <= 8 ? 1 : n <= 16 ? 2 : 5;

    return {
      svgW,
      svgH,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      yMax,
      yTicks,
      coords,
      linePath,
      areaPath,
      labelStep,
      hasData: maxAmount > 0,
    };
  }, [dailyPoints]);

  const activeIdx =
    hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < dailyPoints.length
      ? hoveredIndex
      : dailyPoints.length - 1;
  const activeCoord = chartGeometry.coords[activeIdx] ?? null;

  const avgPerDay =
    dailyPoints.length > 0
      ? dailyPoints.reduce((sum, p) => sum + p.amount, 0) / dailyPoints.length
      : 0;

  const weekTrend = calcTrendPct(thisWeekTotal, previousWeekTotal);
  const monthTrend = calcTrendPct(thisMonthTotal, previousMonthTotal);
  const txnTrend = calcTrendPct(totalTransactionsInRange, previousTransactionsInRange);

  const summaryMetrics = [
    {
      label: 'This Week',
      value: formatWholeINR(thisWeekTotal),
      trend: weekTrend,
      icon: Wallet,
      iconBg: 'bg-blue-100 text-[#0D2A6C] dark:bg-blue-900/50 dark:text-blue-300',
      cardBg: 'bg-[#EEF4FF] dark:bg-[#0D1E45]/70 border-blue-100 dark:border-blue-900/60',
    },
    {
      label: 'This Month',
      value: formatWholeINR(thisMonthTotal),
      trend: monthTrend,
      icon: Users,
      iconBg: 'bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300',
      cardBg: 'bg-[#F0F7FF] dark:bg-[#0C2142]/70 border-sky-100 dark:border-sky-900/60',
    },
    {
      label: 'Avg. / Day',
      value: formatWholeINR(avgPerDay),
      trend: null as number | null,
      icon: TrendingUp,
      iconBg: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300',
      cardBg: 'bg-[#F2F5FF] dark:bg-[#131C44]/70 border-indigo-100 dark:border-indigo-900/60',
    },
    {
      label: 'Transactions',
      value: new Intl.NumberFormat('en-IN').format(totalTransactionsInRange),
      trend: txnTrend,
      icon: Bell,
      iconBg: 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300',
      cardBg: 'bg-[#EEF4FF] dark:bg-[#0D1E45]/70 border-blue-100 dark:border-blue-900/60',
    },
  ];

  return (
    <section
      className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl shadow-xs flex flex-col overflow-hidden"
      aria-label="Collections Overview"
    >
      <div className="px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <BarChart3 className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400 shrink-0" />
          <h2 className="text-[15px] font-bold text-[#0B132B] dark:text-white truncate">
            Collections Overview
          </h2>
        </div>

        <div className="relative shrink-0">
          <select
            aria-label="Collections chart date range"
            value={rangeDays}
            onChange={(e) => onRangeChange(Number(e.target.value) as CollectionRangeDays)}
            className="appearance-none h-8 pl-3 pr-7 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#070D1F] text-xs font-semibold text-[#0B132B] dark:text-slate-100 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D2A6C]"
          >
            <option value={7}>7 Days</option>
            <option value={14}>14 Days</option>
            <option value={30}>30 Days</option>
          </select>
          <ChevronDown className="h-3.5 w-3.5 text-slate-500 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
        </div>
      </div>

      <div className="px-3 sm:px-4 pb-2 flex-1 flex flex-col justify-center min-h-[210px]">
        <div className="w-full relative">
          <svg
            viewBox={`0 0 ${chartGeometry.svgW} ${chartGeometry.svgH}`}
            className="w-full h-auto max-h-[235px] overflow-visible"
            role="img"
            aria-label={`Daily collections line chart for the last ${rangeDays} days`}
            onMouseLeave={() => setHoveredIndex(null)}
          >
            <defs>
              <linearGradient id="munCollAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#1D68E3" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#1D68E3" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Horizontal grid lines & Y axis labels */}
            {chartGeometry.yTicks.map((tick) => {
              const y =
                chartGeometry.padT +
                chartGeometry.plotH -
                (tick / chartGeometry.yMax) * chartGeometry.plotH;
              return (
                <g key={tick}>
                  <line
                    x1={chartGeometry.padL}
                    x2={chartGeometry.svgW - chartGeometry.padR}
                    y1={y}
                    y2={y}
                    stroke="currentColor"
                    className="text-slate-200 dark:text-slate-800"
                    strokeDasharray={tick === 0 ? undefined : '3 3'}
                    strokeWidth="1"
                  />
                  <text
                    x={chartGeometry.padL - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono tabular-nums"
                  >
                    {formatCompactAxisINR(tick)}
                  </text>
                </g>
              );
            })}

            {/* Area fill */}
            {chartGeometry.areaPath && (
              <path d={chartGeometry.areaPath} fill="url(#munCollAreaGrad)" />
            )}

            {/* Main line */}
            {chartGeometry.linePath && (
              <path
                d={chartGeometry.linePath}
                fill="none"
                stroke="#1D5BD6"
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {/* Active vertical guide */}
            {activeCoord && (
              <line
                x1={activeCoord.x}
                x2={activeCoord.x}
                y1={chartGeometry.padT}
                y2={chartGeometry.padT + chartGeometry.plotH}
                stroke="#0D2A6C"
                strokeOpacity="0.25"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
            )}

            {/* Points + X labels */}
            {chartGeometry.coords.map((c, idx) => {
              const isActive = idx === activeIdx;
              const showLabel =
                idx % chartGeometry.labelStep === 0 || idx === chartGeometry.coords.length - 1;
              return (
                <g key={c.pt.isoDate}>
                  {/* Invisible wider hover hit area */}
                  <rect
                    x={c.x - Math.max(10, chartGeometry.plotW / Math.max(2, dailyPoints.length * 2))}
                    y={chartGeometry.padT}
                    width={Math.max(20, chartGeometry.plotW / Math.max(1, dailyPoints.length))}
                    height={chartGeometry.plotH + 22}
                    fill="transparent"
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredIndex(idx)}
                    onFocus={() => setHoveredIndex(idx)}
                  />
                  <circle
                    cx={c.x}
                    cy={c.y}
                    r={isActive ? 5.5 : 3.5}
                    fill={isActive ? '#0D2A6C' : '#1D5BD6'}
                    stroke="#FFFFFF"
                    strokeWidth="2"
                    className="transition-transform"
                  />
                  {showLabel && (
                    <text
                      x={c.x}
                      y={chartGeometry.svgH - 8}
                      textAnchor="middle"
                      className={`text-[10px] font-medium ${
                        isActive
                          ? 'fill-[#0B132B] dark:fill-white font-semibold'
                          : 'fill-slate-500 dark:fill-slate-400'
                      }`}
                    >
                      {c.pt.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Callout pill for active point */}
            {activeCoord && (() => {
              const label = formatWholeINR(activeCoord.pt.amount);
              const pillW = Math.max(66, label.length * 7.6 + 16);
              const pillH = 22;
              const rawX = activeCoord.x - pillW / 2;
              const pillX = Math.max(
                chartGeometry.padL,
                Math.min(chartGeometry.svgW - chartGeometry.padR - pillW, rawX)
              );
              const pillY = Math.max(2, activeCoord.y - pillH - 10);
              return (
                <g pointerEvents="none">
                  <rect
                    x={pillX}
                    y={pillY}
                    width={pillW}
                    height={pillH}
                    rx="6"
                    fill="#0B2261"
                  />
                  <text
                    x={pillX + pillW / 2}
                    y={pillY + 14.5}
                    textAnchor="middle"
                    fill="#FFFFFF"
                    className="text-[11px] font-bold font-mono tabular-nums"
                  >
                    {label}
                  </text>
                </g>
              );
            })()}
          </svg>

          {!chartGeometry.hasData && (
            <div className="mt-1 text-center text-[11px] text-slate-500 dark:text-slate-400">
              No paid collections recorded in the last {rangeDays} days yet.
            </div>
          )}
          {activeCoord && hoveredIndex !== null && (
            <div className="mt-1 text-center text-[11px] text-slate-600 dark:text-slate-300 font-mono tabular-nums">
              {activeCoord.pt.label}: <strong>{formatINR(activeCoord.pt.amount)}</strong> ·{' '}
              {activeCoord.pt.count} txn(s)
            </div>
          )}
        </div>
      </div>

      {/* Bottom 4 summary strips */}
      <div className="px-4 pb-4 pt-2 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {summaryMetrics.map((m) => {
          const Icon = m.icon;
          const isPositive = m.trend !== null && m.trend >= 0;
          return (
            <button
              key={m.label}
              type="button"
              onClick={onViewReports}
              disabled={!onViewReports}
              className={`text-left border rounded-xl px-2.5 py-2 flex items-center gap-2 transition-colors ${m.cardBg} ${
                onViewReports ? 'cursor-pointer hover:border-[#0D2A6C]/40 dark:hover:border-blue-500/40' : ''
              }`}
            >
              <span className={`h-8 w-8 rounded-full flex items-center justify-center shrink-0 ${m.iconBg}`}>
                <Icon className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 truncate">
                  {m.label}
                </span>
                <span className="block text-[13px] font-bold font-mono tabular-nums text-[#0B132B] dark:text-white truncate">
                  {m.value}
                </span>
                <span className="block text-[10px] font-semibold tabular-nums truncate">
                  {m.trend === null ? (
                    <span className="text-slate-500 dark:text-slate-400">
                      {rangeDays}d average
                    </span>
                  ) : isPositive ? (
                    <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400">
                      <TrendingUp className="h-2.5 w-2.5" />
                      {Math.abs(m.trend).toFixed(1)}%
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-0.5 text-[#DC2626] dark:text-red-400">
                      <TrendingDown className="h-2.5 w-2.5" />
                      {Math.abs(m.trend).toFixed(1)}%
                    </span>
                  )}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
};
