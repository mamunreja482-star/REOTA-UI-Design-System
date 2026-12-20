import React from 'react';
import { UserProfile } from '../../modules/types';

type ToastFn = (type: 'success' | 'error' | 'info', title: string, description?: string) => void;

export interface HrStaffAttendanceProps {
  currentUser?: UserProfile;
  onShowToast?: ToastFn;
}

export function HrStaffAttendance(_props: HrStaffAttendanceProps) {
  return (
    <div className="p-4">
      <h2 className="text-lg font-semibold">Staff Attendance</h2>
      <p className="text-sm text-gray-500">Attendance module loaded.</p>
    </div>
  );
}
