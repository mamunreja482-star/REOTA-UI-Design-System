import React from 'react';
import { FileCheck2, Lock, Users } from 'lucide-react';
import {
  ANNAPURNA_REQUIRED_DOCUMENTS,
  AnnapurnaBundleComputation,
  AnnapurnaServiceConfigDoc,
  MAX_FAMILY_MEMBER_COUNT,
} from '../../../shared/annapurnaTypes';
import { formatINR } from '../../services/formatters';

interface AnnapurnaBookingBundleCardProps {
  config: AnnapurnaServiceConfigDoc;
  totals: AnnapurnaBundleComputation;
  familyMemberCount: number;
  onFamilyMemberCountChange: (count: number) => void;
  selectedOptionalKeys: string[];
  onToggleOptionalKey: (key: string) => void;
  bundlePrice?: number;
  serviceFee?: number;
  bundleFee?: number;
  totalFee?: number;
  compact?: boolean;
}

const formatFeeWithFree = (value: number | undefined | null): string => {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num) || num <= 0) return '₹0.00 / Free';
  return formatINR(num);
};

export const AnnapurnaBookingBundleCard: React.FC<AnnapurnaBookingBundleCardProps> = ({
  config,
  totals,
  familyMemberCount,
  onFamilyMemberCountChange,
  selectedOptionalKeys,
  onToggleOptionalKey,
  bundlePrice,
  serviceFee,
  bundleFee,
  totalFee,
  compact = false,
}) => {
  const selectedOptSet = new Set(selectedOptionalKeys.map((k) => k.toLowerCase()));
  const resolvedBundleFee =
    bundleFee !== undefined && Number.isFinite(bundleFee)
      ? Math.max(0, bundleFee)
      : totals.totalBundleFee;
  const resolvedServiceFee =
    serviceFee !== undefined && Number.isFinite(serviceFee)
      ? Math.max(0, serviceFee)
      : bundlePrice !== undefined && Number.isFinite(bundlePrice)
        ? Math.max(0, bundlePrice)
        : 0;
  const resolvedTotalFee =
    totalFee !== undefined && Number.isFinite(totalFee)
      ? Math.max(0, totalFee)
      : Math.round((resolvedServiceFee + resolvedBundleFee) * 100) / 100;

  return (
    <div
      className={`rounded-xl border border-[#2563EB]/25 bg-blue-50/40 ${
        compact ? 'p-3 space-y-2.5' : 'p-4 space-y-3'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-bold text-[#0A2E8A]">
            Auto-Attached Bundled Services (Live v{config.version})
          </div>
          <div className="text-[11px] text-slate-600">
            Locked items are included automatically and cannot be removed.
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <span
            data-testid="bundle-fee-pill"
            className="inline-flex items-center gap-1 rounded-lg border border-[#0A2E8A]/20 bg-white px-2.5 py-1 text-xs font-mono font-bold text-[#0A2E8A] tabular-nums"
          >
            Bundle Fee: {formatFeeWithFree(resolvedBundleFee)}
            {familyMemberCount > 1 && totals.perPersonBundleFee > 0 && (
              <span className="font-normal text-[10px] text-slate-600">
                ({formatINR(totals.perPersonBundleFee)} × {familyMemberCount})
              </span>
            )}
          </span>
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg px-2.5 py-1">
            <Users className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Members</span>
            <input
              type="number"
              min={1}
              max={MAX_FAMILY_MEMBER_COUNT}
              value={familyMemberCount}
              onChange={(e) => {
                const n = Math.trunc(Number(e.target.value));
                onFamilyMemberCountChange(
                  Number.isFinite(n) ? Math.max(1, Math.min(MAX_FAMILY_MEMBER_COUNT, n)) : 1
                );
              }}
              className="w-12 rounded border border-slate-300 px-1.5 py-0.5 text-center font-mono text-xs focus:border-[#2563EB] focus:outline-none"
            />
          </label>
        </div>
      </div>

      {/* Checklist of active bundled services */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        {totals.activeServices.map((svc) => {
          const isLocked = Boolean(svc.locked);
          const isChecked = isLocked || selectedOptSet.has(svc.key.toLowerCase());
          const itemFee = typeof svc.fee === 'number' && Number.isFinite(svc.fee) ? svc.fee : 0;
          return (
            <label
              key={svc.key}
              className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                isLocked
                  ? 'border-slate-200 bg-slate-100/90 text-slate-700 cursor-not-allowed'
                  : isChecked
                    ? 'border-[#2563EB]/40 bg-white text-slate-900 cursor-pointer'
                    : 'border-slate-200 bg-white/70 text-slate-600 cursor-pointer'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <input
                  type="checkbox"
                  checked={isChecked}
                  disabled={isLocked}
                  onChange={() => {
                    if (!isLocked) onToggleOptionalKey(svc.key);
                  }}
                  className="rounded border-slate-300 text-[#2563EB] disabled:opacity-70"
                />
                <span className="truncate font-medium">{svc.label}</span>
                {isLocked && (
                  <Lock
                    className="w-3 h-3 text-amber-700 shrink-0"
                    aria-label="Locked bundled service"
                  />
                )}
              </span>
              <span className="font-mono text-[11px] text-slate-600 shrink-0 tabular-nums">
                {svc.minutes}m · {itemFee > 0 ? formatINR(itemFee) : '₹0.00 / Free'}
              </span>
            </label>
          );
        })}
      </div>

      {/* Live recalculated totals: duration / slots / tasks */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-[11px]">
        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
          <div className="text-slate-500">Per Person</div>
          <div className="font-mono font-bold text-slate-900">{totals.minutesPerPerson} min</div>
        </div>
        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
          <div className="text-slate-500">Total Minutes</div>
          <div className="font-mono font-bold text-[#0A2E8A]">{totals.totalMinutes} min</div>
        </div>
        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
          <div className="text-slate-500">Total Slots</div>
          <div className="font-mono font-bold text-slate-900">{totals.totalSlots}</div>
        </div>
        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
          <div className="text-slate-500">Total Tasks</div>
          <div className="font-mono font-bold text-emerald-700">{totals.totalTasks}</div>
        </div>
      </div>

      {/* Explicit fee breakdown: Service Fee / Bundle Fee / Total Fee Payable */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
          <div className="text-slate-500">Service Fee (₹)</div>
          <div className="font-mono font-bold text-slate-900 tabular-nums">
            {formatFeeWithFree(resolvedServiceFee)}
          </div>
        </div>
        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
          <div className="text-slate-500">Bundle Fee (₹)</div>
          <div className="font-mono font-bold text-[#0A2E8A] tabular-nums">
            {formatFeeWithFree(resolvedBundleFee)}
          </div>
        </div>
        <div className="rounded-lg bg-white border border-[#0A2E8A]/30 px-2.5 py-1.5">
          <div className="text-slate-500">Total Fee / Payable (₹)</div>
          <div className="font-mono font-bold text-emerald-800 tabular-nums">
            {formatFeeWithFree(resolvedTotalFee)}
          </div>
        </div>
      </div>

      {/* Automatic Required Documents Checklist for Annapurna Yojana Bundle */}
      <div className="rounded-lg border border-amber-300/80 bg-amber-50/80 p-2.5 space-y-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-950 uppercase tracking-wide">
          <FileCheck2 className="w-3.5 h-3.5 text-amber-700 shrink-0" />
          <span>Required Documents — Annapurna Yojana</span>
        </div>
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-amber-950 list-disc pl-4">
          {ANNAPURNA_REQUIRED_DOCUMENTS.map((docLabel) => (
            <li key={docLabel} className="font-medium">
              {docLabel}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
