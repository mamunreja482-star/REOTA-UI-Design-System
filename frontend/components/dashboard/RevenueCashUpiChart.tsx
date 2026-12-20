import React, { useMemo, useState } from 'react';
import { formatINR } from '../../services/formatters';

export type RevenueRangeMode = '7d' | 'month';

export interface RevenueBucketPoint {
  key: string;
  label: string;
  cash: number;
  upi: number;
  cashCount: number;
  upiCount: number;
}

interface RevenueCashUpiChartProps {
  sevenDayPoints: RevenueBucketPoint[];
  monthPoints: RevenueBucketPoint[];
}

function formatAxisINR(val: number): string {
  if (val <= 0) return '₹0';
  if (val >= 100_000) {
    const l = val / 100_000;
    return `₹${Number.isInteger(l) ? l : l.toFixed(1)}L`;
  }
  if (val >= 1_000) {
    const k = val / 1_000;
    return `₹${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return `₹${Math.round(val)}`;
}

function computeNiceMax(maxVal: number): number {
  if (maxVal <= 0) return 5000;
  const raw = maxVal * 1.15;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let nice = 10;
  if (norm <= 1) nice = 1;
  else if (norm <= 2) nice = 2;
  else if (norm <= 2.5) nice = 2.5;
  else if (norm <= 5) nice = 5;
  return Math.max(500, nice * mag);
}

export const RevenueCashUpiChart: React.FC<RevenueCashUpiChartProps> = ({
  sevenDayPoints,
  monthPoints,
}) => {
  const [rangeMode, setRangeMode] = useState<RevenueRangeMode>('7d');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const points = rangeMode === '7d' ? sevenDayPoints : monthPoints;

  const geometry = useMemo(() => {
    const svgW = 560;
    const svgH = 220;
    const padL = 48;
    const padR = 14;
    const padT = 14;
    const padB = 30;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;

    const maxVal = points.reduce((m, p) => Math.max(m, p.cash, p.upi), 0);
    const yMax = computeNiceMax(maxVal);
    const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((r) => yMax * r);
    const hasData = maxVal > 0;

    return { svgW, svgH, padL, padR, padT, padB, plotW, plotH, yMax, ticks, hasData };
  }, [points]);

  const activePoint =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < points.length
      ? points[hoveredIdx]
      : null;

  const totalCash = points.reduce((s, p) => s + p.cash, 0);
  const totalUpi = points.reduce((s, p) => s + p.upi, 0);

  return (
    <section
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 flex flex-col justify-between min-w-0 transition-colors"
      aria-label="Revenue: Cash vs UPI"
    >
      {/* Header + Last 7 Days / This Month toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h2 className="text-[14px] font-bold text-slate-900 dark:text-white truncate">
            Revenue: Cash vs UPI
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
            Cash {formatINR(totalCash)} · UPI {formatINR(totalUpi)}
          </p>
        </div>

        <div
          role="group"
          aria-label="Revenue chart timeframe"
          className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5 shrink-0"
        >
          <button
            type="button"
            onClick={() => {
              setRangeMode('7d');
              setHoveredIdx(null);
            }}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors ${
              rangeMode === '7d'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200/80 dark:border-slate-700'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-transparent'
            }`}
          >
            Last 7 Days
          </button>
          <button
            type="button"
            onClick={() => {
              setRangeMode('month');
              setHoveredIdx(null);
            }}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors ${
              rangeMode === 'month'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200/80 dark:border-slate-700'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-transparent'
            }`}
          >
            This Month
          </button>
        </div>
      </div>

      {/* Grouped Vertical Bar Chart (~240px area) */}
      <div className="relative h-[220px] w-full flex flex-col justify-center">
        <svg
          viewBox={`0 0 ${geometry.svgW} ${geometry.svgH}`}
          className="w-full h-full overflow-visible"
          role="img"
          aria-label={`Grouped bar chart comparing Cash and UPI collections for ${rangeMode === '7d' ? 'the last 7 days' : 'this month'}`}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {/* Horizontal grid lines & Y axis ticks */}
          {geometry.ticks.map((tick) => {
            const y =
              geometry.padT +
              geometry.plotH -
              (tick / geometry.yMax) * geometry.plotH;
            return (
              <g key={tick}>
                <line
                  x1={geometry.padL}
                  x2={geometry.svgW - geometry.padR}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  className={
                    tick === 0
                      ? 'text-slate-300 dark:text-slate-700'
                      : 'text-slate-100 dark:text-slate-800'
                  }
                  strokeWidth="1"
                />
                <text
                  x={geometry.padL - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono tabular-nums"
                >
                  {formatAxisINR(tick)}
                </text>
              </g>
            );
          })}

          {/* Grouped Bars */}
          {points.map((pt, idx) => {
            const n = Math.max(1, points.length);
            const groupW = geometry.plotW / n;
            const groupCenterX = geometry.padL + groupW * idx + groupW / 2;
            const barW = Math.min(20, Math.max(8, groupW * 0.28));
            const gap = Math.min(6, Math.max(2, groupW * 0.06));
            const baselineY = geometry.padT + geometry.plotH;

            const cashH = (Math.max(0, pt.cash) / geometry.yMax) * geometry.plotH;
            const upiH = (Math.max(0, pt.upi) / geometry.yMax) * geometry.plotH;
            const isHovered = hoveredIdx === idx;

            return (
              <g
                key={pt.key}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onFocus={() => setHoveredIdx(idx)}
              >
                {/* Hover highlight column */}
                <rect
                  x={geometry.padL + groupW * idx + 2}
                  y={geometry.padT}
                  width={Math.max(8, groupW - 4)}
                  height={geometry.plotH}
                  rx="6"
                  className={
                    isHovered
                      ? 'fill-slate-100/80 dark:fill-slate-800/60'
                      : 'fill-transparent'
                  }
                />

                {/* Cash Bar (Blue) */}
                <rect
                  x={groupCenterX - gap / 2 - barW}
                  y={cashH > 0 ? baselineY - cashH : baselineY - 2}
                  width={barW}
                  height={cashH > 0 ? cashH : 2}
                  rx="3"
                  className={
                    cashH > 0
                      ? 'fill-[#2563EB] dark:fill-blue-500 transition-opacity'
                      : 'fill-slate-200 dark:fill-slate-800'
                  }
                />

                {/* UPI Bar (Emerald) */}
                <rect
                  x={groupCenterX + gap / 2}
                  y={upiH > 0 ? baselineY - upiH : baselineY - 2}
                  width={barW}
                  height={upiH > 0 ? upiH : 2}
                  rx="3"
                  className={
                    upiH > 0
                      ? 'fill-[#10B981] dark:fill-emerald-500 transition-opacity'
                      : 'fill-slate-200 dark:fill-slate-800'
                  }
                />

                {/* X Axis Label */}
                <text
                  x={groupCenterX}
                  y={geometry.svgH - 8}
                  textAnchor="middle"
                  className={`text-[10.5px] font-medium ${
                    isHovered
                      ? 'fill-slate-900 dark:fill-white font-semibold'
                      : 'fill-slate-500 dark:fill-slate-400'
                  }`}
                >
                  {pt.label}
                </text>
              </g>
            );
          })}
        </svg>

        {/* Interactive Hover Tooltip */}
        {activePoint && (
          <div className="pointer-events-none absolute top-1 right-2 bg-slate-900 dark:bg-slate-950 text-white border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] tabular-nums z-10">
            <div className="font-semibold mb-0.5">{activePoint.label}</div>
            <div className="flex items-center gap-2 text-blue-300">
              <span className="h-2 w-2 rounded-xs bg-[#2563EB]" />
              <span>Cash: {formatINR(activePoint.cash)}</span>
            </div>
            <div className="flex items-center gap-2 text-emerald-300">
              <span className="h-2 w-2 rounded-xs bg-[#10B981]" />
              <span>UPI: {formatINR(activePoint.upi)}</span>
            </div>
          </div>
        )}

        {!geometry.hasData && (
          <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center">
            <span className="inline-block px-3 py-1 rounded-md bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 dark:text-slate-400">
              No Cash/UPI collections recorded for this period yet
            </span>
          </div>
        )}
      </div>

      {/* Legend */}
      <div className="mt-2 flex items-center justify-center gap-5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-xs bg-[#2563EB] dark:bg-blue-500" />
          Cash
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-xs bg-[#10B981] dark:bg-emerald-500" />
          UPI
        </span>
      </div>
    </section>
  );
};
