import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Calendar, Clock, Eye } from 'lucide-react';
import { resolveApiUrl } from '../../services/authTokenStorage';
import { formatAppointmentDateDDMMYYYY, getTodayIsoIST } from '../../services/formatters';

interface PublicPreviewSlot {
  slotStartTime: string;
  slotEndTime: string;
  slotStartTimeDisplay?: string;
  slotEndTimeDisplay?: string;
  label?: string;
  status: 'AVAILABLE' | 'BOOKED' | 'PAST' | 'CLOSED';
  bookedCount?: number;
  maxCustomersPerSlot?: number;
  remainingSlotCapacity?: number;
}

interface PublicSlotsApiPayload {
  success?: boolean;
  message?: string;
  data?: {
    date: string;
    isWorkingDay: boolean;
    isClosed?: boolean;
    isBlackoutClosed?: boolean;
    closedReason?: string | null;
    bookingEnabled?: boolean;
    availableSlotsCount?: number;
    availableCount?: number;
    nextAvailableWorkingDate?: string | null;
    nextAvailableSlot?: string | null;
    slots?: PublicPreviewSlot[];
  };
}

type SlotBadgeKind = 'Available' | 'Limited' | 'Full';

function classifySlot(slot: PublicPreviewSlot): { badge: SlotBadgeKind; remaining: number } {
  const maxSeats = Math.max(1, Number(slot.maxCustomersPerSlot ?? 1));
  const rawRemaining =
    typeof slot.remainingSlotCapacity === 'number'
      ? Math.max(0, Math.floor(slot.remainingSlotCapacity))
      : slot.status === 'AVAILABLE'
        ? Math.max(0, maxSeats - Math.max(0, Number(slot.bookedCount ?? 0)))
        : 0;

  if (slot.status === 'BOOKED' || rawRemaining <= 0) {
    return { badge: 'Full', remaining: 0 };
  }
  const limitedThreshold = maxSeats > 2 ? Math.max(1, Math.floor(maxSeats / 3)) : 1;
  if (rawRemaining <= limitedThreshold && maxSeats > 1) {
    return { badge: 'Limited', remaining: rawRemaining };
  }
  return { badge: 'Available', remaining: rawRemaining };
}

function getBadgeClasses(badge: SlotBadgeKind): string {
  if (badge === 'Available') {
    return 'bg-emerald-50 border-emerald-200 text-emerald-800';
  }
  if (badge === 'Limited') {
    return 'bg-amber-50 border-amber-200 text-amber-800';
  }
  return 'bg-rose-50 border-rose-200 text-rose-700';
}

function getCardClasses(badge: SlotBadgeKind): string {
  if (badge === 'Available') {
    return 'bg-slate-50/70 border-slate-200';
  }
  if (badge === 'Limited') {
    return 'bg-amber-50/40 border-amber-200/80';
  }
  return 'bg-slate-50 border-slate-200 opacity-80';
}

export const ReadOnlySlotPreviewCard: React.FC = () => {
  const [todayIso] = useState<string>(() => getTodayIsoIST());
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [slotsResponse, setSlotsResponse] = useState<PublicSlotsApiPayload['data'] | null>(null);

  useEffect(() => {
    let active = true;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;

    const loadPreview = async (isInitial: boolean) => {
      if (isInitial) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await fetch(
          resolveApiUrl(`/api/slots?date=${encodeURIComponent(todayIso)}`),
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller?.signal,
          }
        );
        if (!res.ok) {
          throw new Error(`Unable to load availability (HTTP ${res.status}).`);
        }
        const json = (await res.json()) as PublicSlotsApiPayload;
        if (!active) return;
        if (!json?.success || !json.data) {
          throw new Error(json?.message || 'Unable to load live slot availability.');
        }
        setSlotsResponse(json.data);
        setError(null);
      } catch (err) {
        if (!active) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        if (isInitial) {
          setError('Live slot availability is temporarily unavailable.');
        }
      } finally {
        if (active && isInitial) {
          setLoading(false);
        }
      }
    };

    void loadPreview(true);

    const refreshInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadPreview(false);
    }, 60_000);

    return () => {
      active = false;
      clearInterval(refreshInterval);
      controller?.abort();
    };
  }, [todayIso]);

  const previewSlots = useMemo(() => {
    const raw = Array.isArray(slotsResponse?.slots) ? slotsResponse!.slots : [];
    return raw.filter((slot) => slot.status === 'AVAILABLE' || slot.status === 'BOOKED');
  }, [slotsResponse]);

  const openCount = useMemo(
    () => previewSlots.filter((s) => s.status === 'AVAILABLE').length,
    [previewSlots]
  );

  const isClosedDay = Boolean(
    slotsResponse &&
      (slotsResponse.isClosed ||
        slotsResponse.isBlackoutClosed ||
        !slotsResponse.isWorkingDay ||
        slotsResponse.bookingEnabled === false)
  );

  return (
    <section
      aria-label="Available Slots (View-Only Preview)"
      className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 overflow-hidden"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-[#0B132B] flex items-center gap-2">
            <Clock className="h-4 w-4 text-[#0D2A6C] shrink-0" />
            <span className="truncate">Available Slots</span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700 uppercase tracking-wide shrink-0">
              <Eye className="h-3 w-3" />
              View Only
            </span>
          </h2>
          <p className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 shrink-0" />
            <span>Today ({formatAppointmentDateDDMMYYYY(todayIso)}) · Asia/Kolkata IST</span>
          </p>
        </div>
        {!loading && !error && !isClosedDay && previewSlots.length > 0 && (
          <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[#F4F6FA] border border-slate-200 text-[11px] font-semibold text-slate-700 tabular-nums self-start sm:self-auto shrink-0">
            {openCount} open slot{openCount === 1 ? '' : 's'}
          </span>
        )}
      </div>

      {/* Mandatory view-only notice */}
      <div
        role="note"
        className="p-3 rounded-lg bg-[#F4F6FA] border border-slate-200 text-xs text-slate-700 flex items-start gap-2"
      >
        <Eye className="h-4 w-4 text-[#0D2A6C] shrink-0 mt-0.5" />
        <span>
          View-only availability. Complete Step 1 (OTP) &amp; Step 2 (Services) to book at Step 3:
          Date &amp; Slot.
        </span>
      </div>

      {/* Loading skeleton */}
      {loading && (
        <div
          aria-busy="true"
          aria-label="Loading available slots"
          className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5"
        >
          {Array.from({ length: 8 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 animate-pulse"
            >
              <div className="h-3.5 w-20 rounded bg-slate-200" />
              <div className="h-4 w-16 rounded bg-slate-200" />
              <div className="h-3 w-14 rounded bg-slate-200" />
            </div>
          ))}
        </div>
      )}

      {/* Error state */}
      {!loading && error && (
        <div
          role="status"
          className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2"
        >
          <AlertCircle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Empty / closed state */}
      {!loading && !error && (isClosedDay || previewSlots.length === 0) && (
        <div
          role="status"
          className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-center space-y-1"
        >
          <p className="text-xs font-semibold text-slate-800">
            {isClosedDay
              ? slotsResponse?.closedReason || 'Center is closed for bookings today.'
              : 'No remaining slots available for today.'}
          </p>
          {slotsResponse?.nextAvailableWorkingDate && (
            <p className="text-[11px] text-slate-600">
              Next available date:{' '}
              <span className="font-mono font-semibold text-slate-800">
                {formatAppointmentDateDDMMYYYY(slotsResponse.nextAvailableWorkingDate)}
              </span>
              {slotsResponse.nextAvailableSlot ? ` · ${slotsResponse.nextAvailableSlot}` : ''}
            </p>
          )}
        </div>
      )}

      {/* Non-interactive read-only slot grid */}
      {!loading && !error && !isClosedDay && previewSlots.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
          {previewSlots.map((slot) => {
            const { badge, remaining } = classifySlot(slot);
            const displayTime =
              slot.slotStartTimeDisplay || slot.label || slot.slotStartTime;
            return (
              <button
                key={`${slot.slotStartTime}-${slot.slotEndTime}`}
                type="button"
                disabled
                aria-disabled="true"
                tabIndex={-1}
                className={`min-w-0 w-full rounded-lg border p-2.5 text-left pointer-events-none select-none cursor-default flex flex-col gap-1.5 ${getCardClasses(
                  badge
                )}`}
              >
                <span className="text-xs font-mono font-bold text-[#0B132B] truncate">
                  {displayTime}
                </span>
                <div className="flex items-center justify-between gap-1.5 min-w-0">
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold leading-none shrink-0 ${getBadgeClasses(
                      badge
                    )}`}
                  >
                    {badge}
                  </span>
                  <span className="text-[10px] font-medium text-slate-600 tabular-nums truncate">
                    {remaining} seat{remaining === 1 ? '' : 's'} left
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
