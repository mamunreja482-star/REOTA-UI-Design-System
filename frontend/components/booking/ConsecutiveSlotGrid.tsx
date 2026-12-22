import React from 'react';
import { CalendarX2, Clock, Link2 } from 'lucide-react';
import { ConsecutiveWindowOption } from '../../../shared/slotBookingEngine';

interface ConsecutiveSlotGridProps {
  windows: ConsecutiveWindowOption[];
  selectedStartTime: string;
  onSelectWindow: (win: ConsecutiveWindowOption) => void;
  requiredSlots: number;
  totalDurationMinutes: number;
  loading?: boolean;
  emptyMessage?: string;
}

export const ConsecutiveSlotGrid: React.FC<ConsecutiveSlotGridProps> = ({
  windows,
  selectedStartTime,
  onSelectWindow,
  requiredSlots,
  totalDurationMinutes,
  loading = false,
  emptyMessage,
}) => {
  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-center text-xs text-slate-500">
        Checking live consecutive {requiredSlots}-slot windows...
      </div>
    );
  }

  if (windows.length === 0) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-center space-y-1">
        <CalendarX2 className="w-5 h-5 text-amber-700 mx-auto" />
        <div className="text-xs font-semibold text-amber-900">
          No {requiredSlots} consecutive free sub-slot window available on this date.
        </div>
        <p className="text-[11px] text-amber-800">
          {emptyMessage ||
            `Choose another date or reduce family members to find ${requiredSlots} back-to-back free slots (${totalDurationMinutes} min total).`}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
        <span>
          Showing <strong className="text-slate-900">{windows.length}</strong> valid back-to-back{' '}
          {requiredSlots === 1 ? 'slot' : `${requiredSlots}-slot window`}(s) (booked or split windows hidden)
        </span>
        <span className="font-mono font-semibold text-[#0A2E8A]">
          {totalDurationMinutes} min total
        </span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {windows.map((win) => {
          const isSelected = selectedStartTime === win.slotStartTime;
          return (
            <button
              key={win.slotStartTime}
              type="button"
              onClick={() => onSelectWindow(win)}
              className={`text-left rounded-xl border p-3 transition-all ${
                isSelected
                  ? 'border-[#0A2E8A] bg-blue-50 ring-2 ring-[#2563EB]/30 shadow-sm'
                  : 'border-slate-200 bg-white hover:border-[#2563EB]/60 hover:bg-blue-50/30'
              }`}
            >
              <div className="text-xs sm:text-[13px] font-bold font-mono text-slate-900">
                {win.windowLabel}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 rounded-md bg-blue-100/80 px-1.5 py-0.5 font-semibold text-[#0A2E8A]">
                  <Link2 className="w-3 h-3" />
                  {win.requiredSlots} Linked Sub-Slot{win.requiredSlots === 1 ? '' : 's'}
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 font-mono font-semibold text-emerald-800">
                  <Clock className="w-3 h-3" />
                  {win.totalDurationMinutes} min
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
