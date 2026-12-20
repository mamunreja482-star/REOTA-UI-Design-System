import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, Pencil } from 'lucide-react';
import { UserProfile } from '../../modules/types';
import { financeApi, LeaveRequestDoc } from '../../services/financeApi';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { Button } from '../../components/Button';
import { Modal } from '../../components/Modal';

type ToastFn = (type: 'success' | 'error' | 'info', title: string, description?: string) => void;

interface Props {
  currentUser: UserProfile;
  onShowToast: ToastFn;
}

const STATUS_STYLE: Record<string, string> = {
  Active: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300',
  'On Leave': 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  Inactive: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200',
  Resigned: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300',
};

const inputCls =
  'h-9 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md w-full';

const EDIT_FIELDS: Array<[string, string]> = [
  ['designation', 'Designation'],
  ['department', 'Department'],
  ['address', 'Address'],
  ['emergencyContactName', 'Emergency contact name'],
  ['emergencyContactMobile', 'Emergency contact mobile'],
  ['emergencyContactRelation', 'Relation'],
  ['bankAccountName', 'Bank account holder'],
  ['bankAccountNumber', 'Bank account number'],
  ['bankIfsc', 'IFSC'],
  ['bankName', 'Bank name'],
  ['shiftId', 'Shift ID'],
];
const LINK_FIELD = ['userId', 'Linked login user ID (for self check-in)'] as const;

export const HrEmployeeManagement: React.FC<Props> = ({ currentUser, onShowToast }) => {
  const [employees, setEmployees] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [dept, setDept] = useState('');
  const [status, setStatus] = useState('');
  const [editing, setEditing] = useState<any | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [viewing, setViewing] = useState<any | null>(null);
  const [leaveHistory, setLeaveHistory] = useState<LeaveRequestDoc[]>([]);
  const [attendanceHistory, setAttendanceHistory] = useState<any[]>([]);

  const canEdit = currentUser.role === 'ADMIN' || currentUser.role === 'MANAGER';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await financeApi.getEmployees();
      setEmployees(res.data.employees || []);
    } catch (err) {
      onShowToast('error', 'Could not load employees', extractFriendlyErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const departments = useMemo(
    () => Array.from(new Set(employees.map((e) => e.department).filter(Boolean))).sort(),
    [employees]
  );

  const counts = useMemo(
    () => ({
      total: employees.length,
      active: employees.filter((e) => e.status === 'Active').length,
      inactive: employees.filter((e) => e.status === 'Inactive').length,
      resigned: employees.filter((e) => e.status === 'Resigned').length,
    }),
    [employees]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter(
      (e) =>
        (!dept || e.department === dept) &&
        (!status || e.status === status) &&
        (!q ||
          String(e.fullName || '').toLowerCase().includes(q) ||
          String(e.empId || '').toLowerCase().includes(q) ||
          String(e.mobile || '').includes(q))
    );
  }, [employees, search, dept, status]);

  const openEdit = (emp: any) => {
    const f: Record<string, string> = { status: emp.status || 'Active', statusReason: emp.statusReason || '' };
    for (const [k] of EDIT_FIELDS) f[k] = emp[k] || '';
    f.userId = emp.userId || '';
    setForm(f);
    setEditing(emp);
  };

  const openView = async (emp: any) => {
    setViewing(emp);
    setLeaveHistory([]);
    setAttendanceHistory([]);
    try {
      const [leaves, att] = await Promise.all([
        financeApi.getLeaveRequests({ empId: emp.empId }),
        financeApi.getAttendance(),
      ]);
      setLeaveHistory(leaves.data || []);
      setAttendanceHistory((att.data || []).filter((a: any) => a.empId === emp.empId).slice(0, 31));
    } catch (err) {
      onShowToast('error', 'Could not load history', extractFriendlyErrorMessage(err));
    }
  };

  const save = async () => {
    if (!editing) return;
    if ((form.status === 'Resigned' || form.status === 'Inactive') && !form.statusReason.trim()) {
      onShowToast('error', 'Reason required', 'Enter a reason for Inactive / Resigned status.');
      return;
    }
    setSaving(true);
    try {
      const payload = { ...form };
      if (currentUser.role !== 'ADMIN' || (payload.userId || '') === (editing.userId || '')) delete payload.userId;
      await financeApi.updateEmployee(editing.empId, payload);
      onShowToast('success', 'Employee updated', `${editing.fullName} saved.`);
      setEditing(null);
      await load();
    } catch (err) {
      onShowToast('error', 'Update failed', extractFriendlyErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const card = 'bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg';

  return (
    <div className="space-y-4 text-xs">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {(
          [
            ['Total', counts.total],
            ['Active', counts.active],
            ['Inactive', counts.inactive],
            ['Resigned', counts.resigned],
          ] as const
        ).map(([label, n]) => (
          <div key={label} className={`${card} p-3`}>
            <div className="text-neutral-500">{label}</div>
            <div className="text-xl font-semibold">{n}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <input
          className={`${inputCls} flex-1 min-w-[180px]`}
          placeholder="Search name, ID, mobile"
          aria-label="Search employees"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className={`${inputCls} w-auto`} aria-label="Department" value={dept} onChange={(e) => setDept(e.target.value)}>
          <option value="">All departments</option>
          {departments.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <select className={`${inputCls} w-auto`} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All status</option>
          {['Active', 'On Leave', 'Inactive', 'Resigned'].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      <div className={`${card} overflow-x-auto`}>
        <table className="w-full text-left">
          <thead className="text-neutral-500 border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th className="px-3 py-2 font-medium">Employee</th>
              <th className="px-3 py-2 font-medium">Department</th>
              <th className="px-3 py-2 font-medium">Joined</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-neutral-500">
                  Loading…
                </td>
              </tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-neutral-500">
                  No employees match.
                </td>
              </tr>
            )}
            {filtered.map((e) => (
              <tr key={e.empId} className="border-b last:border-0 border-slate-100 dark:border-slate-800">
                <td className="px-3 py-2">
                  <div className="font-medium">{e.fullName}</div>
                  <div className="text-neutral-500">
                    {e.empId} · {e.designation}
                  </div>
                </td>
                <td className="px-3 py-2">{e.department}</td>
                <td className="px-3 py-2">{e.joinedDate}</td>
                <td className="px-3 py-2">
                  <span className={`px-2 py-0.5 rounded ${STATUS_STYLE[e.status] || ''}`}>{e.status}</span>
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  <button type="button" aria-label={`View ${e.fullName}`} className="p-1.5 cursor-pointer" onClick={() => openView(e)}>
                    <Eye className="h-4 w-4" />
                  </button>
                  {canEdit && (
                    <button type="button" aria-label={`Edit ${e.fullName}`} className="p-1.5 cursor-pointer" onClick={() => openEdit(e)}>
                      <Pencil className="h-4 w-4" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="px-3 py-2 text-neutral-500 border-t border-slate-200 dark:border-slate-800">
          Employees are never deleted. Use Inactive or Resigned; attendance, leave and salary history stay.
        </div>
      </div>

      <Modal isOpen={!!editing} onClose={() => setEditing(null)} title={`Edit ${editing?.fullName || ''}`}>
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {EDIT_FIELDS.map(([key, label]) => (
              <label key={key} className="block">
                <span className="text-neutral-500">{label}</span>
                <input className={inputCls} value={form[key] || ''} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
              </label>
            ))}
            {currentUser.role === 'ADMIN' && (
              <label className="block">
                <span className="text-neutral-500">{LINK_FIELD[1]}</span>
                <input className={inputCls} value={form.userId || ''} onChange={(e) => setForm({ ...form, userId: e.target.value })} />
              </label>
            )}
            <label className="block">
              <span className="text-neutral-500">Status</span>
              <select className={inputCls} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                {['Active', 'On Leave', 'Inactive', 'Resigned'].map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-neutral-500">Status reason</span>
              <input className={inputCls} value={form.statusReason || ''} onChange={(e) => setForm({ ...form, statusReason: e.target.value })} />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" loading={saving} onClick={save}>
              Save
            </Button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={!!viewing} onClose={() => setViewing(null)} title={viewing ? `${viewing.fullName} (${viewing.empId})` : ''}>
        {viewing && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              <div>Designation: {viewing.designation}</div>
              <div>Department: {viewing.department}</div>
              <div>Mobile: {viewing.mobile || '-'}</div>
              <div>Joined: {viewing.joinedDate}</div>
              <div>Status: {viewing.status}</div>
              <div>Resigned on: {viewing.resignedDate || '-'}</div>
              <div>Emergency: {viewing.emergencyContactName || '-'} {viewing.emergencyContactMobile || ''}</div>
              <div>Bank: {viewing.bankName || '-'} {viewing.bankAccountNumber ? `· ${String(viewing.bankAccountNumber).slice(-4).padStart(String(viewing.bankAccountNumber).length, '*')}` : ''}</div>
            </div>
            <div>
              <div className="font-medium mb-1">Leave history ({leaveHistory.length})</div>
              {leaveHistory.length === 0 ? (
                <div className="text-neutral-500">None</div>
              ) : (
                <ul className="space-y-1">
                  {leaveHistory.slice(0, 10).map((l) => (
                    <li key={l.leaveId}>
                      {l.fromDate} to {l.toDate} · {l.leaveTypeName} · {l.days}d · {l.status}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <div className="font-medium mb-1">Recent attendance ({attendanceHistory.length})</div>
              {attendanceHistory.length === 0 ? (
                <div className="text-neutral-500">None</div>
              ) : (
                <ul className="space-y-1 max-h-40 overflow-y-auto">
                  {attendanceHistory.map((a) => (
                    <li key={a.attendanceId}>
                      {a.date} · {a.status}
                      {a.remarks ? ` · ${a.remarks}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
