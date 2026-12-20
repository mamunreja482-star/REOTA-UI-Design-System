import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, MapPinOff, RefreshCw } from 'lucide-react';
import { UserProfile } from '../../modules/types';
import { financeApi } from '../../services/financeApi';
import {
  AttendanceDoc,
  subscribeAttendanceFromFirestore,
} from '../../services/erpLedgerFirestore';
import { useCloudSync } from '../../services/cloudSync';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { getTodayIsoIST } from '../../services/formatters';
import { Button } from '../../components/Button';

type ToastFn = (type: 'success' | 'error' | 'info', title: string, description?: string) => void;

export interface HrStaffAttendanceProps {
  currentUser?: UserProfile;
  onShowToast?: ToastFn;
}

export function HrStaffAttendance({ currentUser, onShowToast }: HrStaffAttendanceProps) {
  const cloudSync = useCloudSync();
  const [dateFilter, setDateFilter] = useState(() => getTodayIsoIST());
  const [baseRecords, setBaseRecords] = useState<AttendanceDoc[]>([]);
  const [cloudRecords, setCloudRecords] = useState<AttendanceDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await financeApi.getAttendance();
      setBaseRecords(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err, 'Unable to load attendance records.');
      setErrorMsg(msg);
      onShowToast?.('error', 'Attendance Load Failed', msg);
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser?.firebaseUid || currentUser?.userId || null;

  useEffect(() => {
    if (!activeSessionUid || !currentUser) return;
    const unsub = subscribeAttendanceFromFirestore(
      setCloudRecords,
      (err) => {
        onShowToast?.('error', 'Attendance Sync Error', extractFriendlyErrorMessage(err));
      },
      {
        role: currentUser.role,
        status: currentUser.status,
        uid: activeSessionUid,
      }
    );
    return () => unsub();
  }, [activeSessionUid, currentUser, onShowToast]);

  const merged = useMemo(() => {
    const map = new Map<string, AttendanceDoc>();
    for (const r of baseRecords) map.set(r.attendanceId, r);
    for (const r of cloudRecords) map.set(r.attendanceId, r);
    return Array.from(map.values())
      .filter((r) => !dateFilter || r.date === dateFilter)
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [baseRecords, cloudRecords, dateFilter]);

  return (
    <div className="space-y-4 text-xs">
      <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg p-3.5 flex items-start gap-2.5 text-amber-900 dark:text-amber-200">
        <MapPinOff className="h-4 w-4 shrink-0 mt-0.5" />
        <div>
          <div className="font-semibold">GPS / Geofence Self Check-In Endpoint Not Configured</div>
          <p className="mt-0.5 text-[11px] opacity-90">
            The backend does not currently expose a GPS or geofence attendance verification API. Live daily attendance records from the Employment Management register are shown below.
          </p>
        </div>
      </div>

      <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-[#0B132B] dark:text-white">
            <CalendarDays className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" />
            <span>Staff Attendance History ({merged.length})</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              aria-label="Filter attendance date"
              className="h-8 px-2.5 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] font-mono"
            />
            {dateFilter && (
              <Button size="sm" variant="outline" onClick={() => setDateFilter('')}>
                All Dates
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              loading={loading}
              onClick={() => void loadRecords()}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Refresh
            </Button>
          </div>
        </div>

        {errorMsg ? (
          <div className="p-6 text-center text-[#E61C24] dark:text-red-400">
            {errorMsg}
          </div>
        ) : loading ? (
          <div className="p-6 text-center text-neutral-500">Loading attendance records...</div>
        ) : merged.length === 0 ? (
          <div className="p-6 text-center text-neutral-500">
            No attendance entries recorded{dateFilter ? ` for ${dateFilter}` : ''}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                <tr>
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 font-medium">Employee</th>
                  <th className="px-4 py-2 font-medium">Department</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Marked By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {merged.map((rec) => (
                  <tr key={rec.attendanceId}>
                    <td className="px-4 py-2 font-mono whitespace-nowrap">{rec.date}</td>
                    <td className="px-4 py-2">
                      <span className="font-medium text-[#0B132B] dark:text-white">{rec.employeeName}</span>{' '}
                      <span className="font-mono text-neutral-500">({rec.empId})</span>
                    </td>
                    <td className="px-4 py-2 text-neutral-600 dark:text-neutral-300">{rec.department || '-'}</td>
                    <td className="px-4 py-2 font-semibold">{rec.status}</td>
                    <td className="px-4 py-2 font-mono text-neutral-500">{rec.markedBy || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
