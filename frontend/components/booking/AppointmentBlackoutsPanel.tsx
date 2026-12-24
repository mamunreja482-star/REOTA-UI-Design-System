import React, { useCallback, useEffect, useState } from 'react';
import { CalendarOff, Clock, Plus, Trash2, AlertCircle } from 'lucide-react';
import {
  formatBlackoutTimeRangeDisplay,
  validateAppointmentBlackoutInput,
  type AppointmentBlackout,
  type AppointmentBlackoutBlockType,
} from '../../../shared/appointmentHelpers';
import {
  addBlackout,
  deleteBlackout,
  formatBlackoutApiError,
  getUpcomingBlackouts,
} from '../../services/appointmentBlackoutFirestore';
import { formatAppointmentDateDDMMYYYY, getTodayIsoIST } from '../../services/formatters';
import { AmPmTimePicker } from '../annapurna/AmPmTimePicker';
import { Button } from '../Button';

const inputCls =
  'w-full px-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B132B] text-[#0B132B] dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600/30';
const labelCls = 'block text-xs font-medium text-slate-800 dark:text-slate-200 mb-1';

export interface AppointmentBlackoutsPanelProps {
  isAdmin: boolean;
  currentUserName?: string;
  onShowToast?: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const AppointmentBlackoutsPanel: React.FC<AppointmentBlackoutsPanelProps> = ({
  isAdmin,
  currentUserName = 'Admin',
  onShowToast,
}) => {
  const todayIst = getTodayIsoIST();
  const [blackouts, setBlackouts] = useState<AppointmentBlackout[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [date, setDate] = useState<string>(todayIst);
  const [blockType, setBlockType] = useState<AppointmentBlackoutBlockType>('FULL_DAY');
  const [startTime, setStartTime] = useState<string>('09:30');
  const [endTime, setEndTime] = useState<string>('13:00');
  const [reason, setReason] = useState<string>('');

  const loadBlackouts = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await getUpcomingBlackouts(getTodayIsoIST());
      setBlackouts(rows);
    } catch (err) {
      const msg = formatBlackoutApiError(err, 'load');
      setLoadError(msg);
      onShowToast?.('error', 'Load Failed', msg);
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadBlackouts();
  }, [loadBlackouts]);

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const validation = validateAppointmentBlackoutInput(
      {
        date,
        blockType,
        ...(blockType === 'PARTIAL_DAY' ? { startTime, endTime } : {}),
        reason,
      },
      getTodayIsoIST(),
      blackouts
    );
    if (!validation.ok) {
      setFormError(validation.message);
      return;
    }

    setSaving(true);
    try {
      const created = await addBlackout(validation.normalized, currentUserName, blackouts);
      setBlackouts((prev) =>
        [...prev, created].sort((a, b) => {
          const dateCmp = a.date.localeCompare(b.date);
          if (dateCmp !== 0) return dateCmp;
          if (a.blockType !== b.blockType) return a.blockType === 'FULL_DAY' ? -1 : 1;
          return (a.startTime || '').localeCompare(b.startTime || '');
        })
      );
      setReason('');
      onShowToast?.(
        'success',
        'Block Rule Added',
        `${formatAppointmentDateDDMMYYYY(created.date)} — ${formatBlackoutTimeRangeDisplay(created)}`
      );
    } catch (err) {
      const msg = formatBlackoutApiError(err, 'create');
      setFormError(msg);
      onShowToast?.('error', 'Add Rule Failed', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRule = async (item: AppointmentBlackout) => {
    setDeletingId(item.id);
    setFormError(null);
    try {
      await deleteBlackout(item.id);
      setBlackouts((prev) => prev.filter((b) => b.id !== item.id));
      onShowToast?.(
        'success',
        'Block Rule Removed',
        `${formatAppointmentDateDDMMYYYY(item.date)} is updated.`
      );
    } catch (err) {
      const msg = formatBlackoutApiError(err, 'delete');
      setFormError(msg);
      onShowToast?.('error', 'Delete Failed', msg);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="mt-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F4F6FA] dark:bg-[#070D1F] p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 p-1.5 rounded-md bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70">
            <CalendarOff className="h-4 w-4" />
          </div>
          <div>
            <h4 className="text-xs sm:text-sm font-semibold text-[#0B132B] dark:text-white">
              Date-Specific Leaves &amp; Blocked Time Slots (IST)
            </h4>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
              Block an entire calendar date or a specific time window without changing your global schedule or Live Slot Supply Calculator.
            </p>
          </div>
        </div>
        <span className="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300">
          {blackouts.length} Active Upcoming
        </span>
      </div>

      {/* Add Block Rule Form */}
      {isAdmin && (
        <form onSubmit={handleAddRule} className="space-y-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] p-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div>
              <label htmlFor="blackout-date" className={labelCls}>
                Date (IST)
              </label>
              <input
                id="blackout-date"
                type="date"
                min={todayIst}
                required
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  setFormError(null);
                }}
                className={`${inputCls} font-mono tabular-nums`}
              />
            </div>

            <div className="sm:col-span-1 lg:col-span-2">
              <label className={labelCls}>Block Type</label>
              <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Block Type">
                <button
                  type="button"
                  role="radio"
                  aria-checked={blockType === 'FULL_DAY'}
                  onClick={() => {
                    setBlockType('FULL_DAY');
                    setFormError(null);
                  }}
                  className={`px-2.5 py-2 rounded-md border text-[11px] font-semibold transition-colors ${
                    blockType === 'FULL_DAY'
                      ? 'bg-[#0D2A6C] text-white border-[#0D2A6C]'
                      : 'bg-white dark:bg-[#070D1F] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-900'
                  }`}
                >
                  Full Day Holiday / Closed
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={blockType === 'PARTIAL_DAY'}
                  onClick={() => {
                    setBlockType('PARTIAL_DAY');
                    setFormError(null);
                  }}
                  className={`px-2.5 py-2 rounded-md border text-[11px] font-semibold transition-colors ${
                    blockType === 'PARTIAL_DAY'
                      ? 'bg-[#0D2A6C] text-white border-[#0D2A6C]'
                      : 'bg-white dark:bg-[#070D1F] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-900'
                  }`}
                >
                  Specific Time Range
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="blackout-reason" className={labelCls}>
                Reason <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="blackout-reason"
                type="text"
                maxLength={200}
                placeholder="e.g., Personal work, Bank visit"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className={inputCls}
              />
            </div>

            {blockType === 'PARTIAL_DAY' && (
              <>
                <div>
                  <label className={labelCls}>Start Time (IST)</label>
                  <AmPmTimePicker
                    value24={startTime}
                    onChange24={(next) => {
                      setStartTime(next);
                      setFormError(null);
                    }}
                  />
                </div>
                <div>
                  <label className={labelCls}>End Time (IST)</label>
                  <AmPmTimePicker
                    value24={endTime}
                    onChange24={(next) => {
                      setEndTime(next);
                      setFormError(null);
                    }}
                  />
                </div>
              </>
            )}
          </div>

          {formError && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-md border border-red-200 bg-red-50 dark:bg-red-950/30 dark:border-red-900 text-red-800 dark:text-red-300 text-xs">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={saving}
              icon={<Plus className="h-3.5 w-3.5" />}
            >
              Add Block Rule
            </Button>
          </div>
        </form>
      )}

      {/* Active Upcoming Blocks Table */}
      <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] overflow-hidden">
        {loading ? (
          <div className="px-4 py-6 text-center text-xs text-slate-500">
            Loading upcoming blocked dates...
          </div>
        ) : loadError ? (
          <div className="px-4 py-5 flex items-start gap-2 text-xs text-red-800 dark:text-red-300 bg-red-50/70 dark:bg-red-950/20">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{loadError}</span>
          </div>
        ) : blackouts.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No upcoming dates or time ranges are blocked. All regular working days follow your global schedule.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#070D1F] text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Type / Time (IST)</th>
                  <th className="py-2.5 px-3">Reason</th>
                  <th className="py-2.5 px-3">Added By</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {blackouts.map((item) => {
                  const isFullDay = item.blockType === 'FULL_DAY';
                  return (
                    <tr
                      key={item.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors"
                    >
                      <td className="py-2.5 px-3 font-mono font-semibold text-[#0B132B] dark:text-white whitespace-nowrap tabular-nums">
                        {formatAppointmentDateDDMMYYYY(item.date)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold ${
                            isFullDay
                              ? 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900'
                              : 'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900'
                          }`}
                        >
                          {isFullDay ? (
                            <CalendarOff className="h-3 w-3" />
                          ) : (
                            <Clock className="h-3 w-3" />
                          )}
                          {formatBlackoutTimeRangeDisplay(item)}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                        {item.reason || <span className="text-slate-400">—</span>}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {item.createdBy || 'Admin'}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        {isAdmin ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            loading={deletingId === item.id}
                            onClick={() => void handleDeleteRule(item)}
                            icon={<Trash2 className="h-3 w-3 text-red-600" />}
                            className="text-red-700 border-red-200 hover:bg-red-50 dark:text-red-400 dark:border-red-900 dark:hover:bg-red-950/40"
                          >
                            Delete
                          </Button>
                        ) : (
                          <span className="text-[11px] text-slate-400">Read-only</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
