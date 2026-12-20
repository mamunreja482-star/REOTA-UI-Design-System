import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { UserProfile } from '../../modules/types';
import { financeApi, LeaveBalanceRow, LeaveRequestDoc, LeaveTypeDoc } from '../../services/financeApi';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { getTodayIsoIST } from '../../services/formatters';
import { Button } from '../../components/Button';
import { Modal } from '../../components/Modal';

type ToastFn = (type: 'success' | 'error' | 'info', title: string, description?: string) => void;

interface Props {
  currentUser: UserProfile;
  onShowToast: ToastFn;
}

const inputCls =
  'h-9 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md w-full';
const card = 'bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg';

const emptyType = {
  name: '',
  paid: true,
  yearlyLimit: 0,
  monthlyLimit: 0,
  halfDayAllowed: true,
  documentRequired: false,
  advanceNoticeDays: 0,
  approvalRequired: true,
  active: true,
};

export const HrLeaveManagement: React.FC<Props> = ({ currentUser, onShowToast }) => {
  const isAdmin = currentUser.role === 'ADMIN';
  const canDecide = currentUser.role === 'ADMIN' || currentUser.role === 'MANAGER';
  const [types, setTypes] = useState<LeaveTypeDoc[]>([]);
  const [requests, setRequests] = useState<LeaveRequestDoc[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [filter, setFilter] = useState<string>('Pending');
  const [loading, setLoading] = useState(true);

  const [apply, setApply] = useState({
    empId: '',
    leaveTypeId: '',
    fromDate: getTodayIsoIST(),
    toDate: getTodayIsoIST(),
    dayPart: 'Full',
    reason: '',
  });
  const [applying, setApplying] = useState(false);
  const [balance, setBalance] = useState<LeaveBalanceRow[]>([]);

  const [typeModal, setTypeModal] = useState<null | { id?: string; data: typeof emptyType }>(null);
  const [savingType, setSavingType] = useState(false);
  const [decide, setDecide] = useState<null | { leaveId: string; decision: 'reject' | 'correction' | 'cancel' }>(null);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, r, e] = await Promise.all([
        financeApi.getLeaveTypes(isAdmin),
        financeApi.getLeaveRequests(),
        financeApi.getEmployees(),
      ]);
      setTypes(t.data || []);
      setRequests(r.data || []);
      setEmployees((e.data.employees || []).filter((x: any) => x.status === 'Active' || x.status === 'On Leave'));
    } catch (err) {
      onShowToast('error', 'Could not load leave data', extractFriendlyErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, onShowToast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!apply.empId) {
      setBalance([]);
      return;
    }
    financeApi
      .getLeaveBalance(apply.empId, apply.fromDate.slice(0, 4))
      .then((r) => setBalance(r.data.balance))
      .catch(() => setBalance([]));
  }, [apply.empId, apply.fromDate, requests]);

  const activeTypes = useMemo(() => types.filter((t) => t.active), [types]);
  const selectedType = activeTypes.find((t) => t.leaveTypeId === apply.leaveTypeId);
  const shown = useMemo(
    () => requests.filter((r) => !filter || r.status === filter),
    [requests, filter]
  );

  const submitApply = async () => {
    if (!apply.empId || !apply.leaveTypeId || !apply.reason.trim()) {
      onShowToast('error', 'Missing details', 'Select employee, leave type and write a reason.');
      return;
    }
    setApplying(true);
    try {
      await financeApi.applyLeave(apply);
      onShowToast('success', 'Leave submitted', 'Sent for approval.');
      setApply({ ...apply, reason: '' });
      await load();
    } catch (err) {
      onShowToast('error', 'Leave not submitted', extractFriendlyErrorMessage(err));
    } finally {
      setApplying(false);
    }
  };

  const doDecision = async (leaveId: string, decision: 'approve' | 'reject' | 'correction' | 'cancel', n?: string) => {
    try {
      await financeApi.decideLeave(leaveId, decision, n);
      onShowToast('success', 'Leave updated', `${leaveId}: ${decision}`);
      setDecide(null);
      setNote('');
      await load();
    } catch (err) {
      onShowToast('error', 'Action failed', extractFriendlyErrorMessage(err));
    }
  };

  const saveType = async () => {
    if (!typeModal) return;
    if (!typeModal.data.name.trim()) {
      onShowToast('error', 'Name required', 'Enter a leave type name.');
      return;
    }
    setSavingType(true);
    try {
      if (typeModal.id) await financeApi.updateLeaveType(typeModal.id, typeModal.data);
      else await financeApi.createLeaveType(typeModal.data);
      onShowToast('success', 'Leave type saved');
      setTypeModal(null);
      await load();
    } catch (err) {
      onShowToast('error', 'Could not save leave type', extractFriendlyErrorMessage(err));
    } finally {
      setSavingType(false);
    }
  };

  const num = (v: string) => Math.max(0, Number(v) || 0);

  return (
    <div className="space-y-4 text-xs">
      {canDecide && (
        <div className={`${card} p-4 space-y-3`}>
          <div className="font-medium text-sm">Apply for leave</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label>
              <span className="text-neutral-500">Employee</span>
              <select className={inputCls} value={apply.empId} onChange={(e) => setApply({ ...apply, empId: e.target.value })}>
                <option value="">Select</option>
                {employees.map((e) => (
                  <option key={e.empId} value={e.empId}>
                    {e.fullName} ({e.empId})
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="text-neutral-500">Leave type</span>
              <select className={inputCls} value={apply.leaveTypeId} onChange={(e) => setApply({ ...apply, leaveTypeId: e.target.value })}>
                <option value="">Select</option>
                {activeTypes.map((t) => (
                  <option key={t.leaveTypeId} value={t.leaveTypeId}>
                    {t.name} ({t.paid ? 'Paid' : 'Unpaid'})
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="text-neutral-500">Day part</span>
              <select
                className={inputCls}
                value={apply.dayPart}
                onChange={(e) => setApply({ ...apply, dayPart: e.target.value, toDate: e.target.value === 'Full' ? apply.toDate : apply.fromDate })}
              >
                <option value="Full">Full day(s)</option>
                {(!selectedType || selectedType.halfDayAllowed) && <option value="First Half">First half</option>}
                {(!selectedType || selectedType.halfDayAllowed) && <option value="Second Half">Second half</option>}
              </select>
            </label>
            <label>
              <span className="text-neutral-500">From</span>
              <input
                type="date"
                className={inputCls}
                value={apply.fromDate}
                onChange={(e) =>
                  setApply({ ...apply, fromDate: e.target.value, toDate: apply.dayPart === 'Full' && apply.toDate >= e.target.value ? apply.toDate : e.target.value })
                }
              />
            </label>
            <label>
              <span className="text-neutral-500">To</span>
              <input
                type="date"
                className={inputCls}
                min={apply.fromDate}
                disabled={apply.dayPart !== 'Full'}
                value={apply.toDate}
                onChange={(e) => setApply({ ...apply, toDate: e.target.value })}
              />
            </label>
            <label>
              <span className="text-neutral-500">Reason</span>
              <input className={inputCls} value={apply.reason} onChange={(e) => setApply({ ...apply, reason: e.target.value })} />
            </label>
          </div>
          {selectedType?.documentRequired && (
            <div className="text-amber-700 dark:text-amber-300">
              This leave type needs a supporting document. Document upload is added in a later phase, so it cannot be applied from here yet.
            </div>
          )}
          {balance.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {balance.map((b) => (
                <span key={b.leaveTypeId} className="px-2 py-1 rounded bg-[#F4F6FA] dark:bg-[#070D1F]">
                  {b.name}: {b.remaining === null ? 'no limit' : `${b.remaining} left`} (used {b.approved}, pending {b.pending})
                </span>
              ))}
            </div>
          )}
          <Button size="sm" variant="primary" loading={applying} onClick={submitApply}>
            Submit leave
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="font-medium text-sm mr-2">Leave requests</div>
        {['Pending', 'Approved', 'Rejected', 'Correction Requested', 'Cancelled', ''].map((s) => (
          <button
            key={s || 'all'}
            type="button"
            aria-pressed={filter === s}
            onClick={() => setFilter(s)}
            className={`px-2.5 h-7 rounded-md border cursor-pointer ${
              filter === s ? 'bg-[#0B132B] text-white border-[#0B132B]' : 'border-slate-200 dark:border-neutral-700'
            }`}
          >
            {s || 'All'}
          </button>
        ))}
      </div>

      <div className={`${card} overflow-x-auto`}>
        <table className="w-full text-left">
          <thead className="text-neutral-500 border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th className="px-3 py-2 font-medium">Employee</th>
              <th className="px-3 py-2 font-medium">Type</th>
              <th className="px-3 py-2 font-medium">Dates</th>
              <th className="px-3 py-2 font-medium">Days</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-neutral-500">
                  Loading…
                </td>
              </tr>
            )}
            {!loading && shown.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-neutral-500">
                  No leave requests.
                </td>
              </tr>
            )}
            {shown.map((r) => (
              <tr key={r.leaveId} className="border-b last:border-0 border-slate-100 dark:border-slate-800 align-top">
                <td className="px-3 py-2">
                  <div className="font-medium">{r.employeeName}</div>
                  <div className="text-neutral-500">{r.reason}</div>
                </td>
                <td className="px-3 py-2">
                  {r.leaveTypeName}
                  <div className="text-neutral-500">{r.paid ? 'Paid' : 'Unpaid'}</div>
                </td>
                <td className="px-3 py-2">
                  {r.fromDate} to {r.toDate}
                  {r.dayPart !== 'Full' && <div className="text-neutral-500">{r.dayPart}</div>}
                </td>
                <td className="px-3 py-2">{r.days}</td>
                <td className="px-3 py-2">
                  {r.status}
                  {r.decisionNote && <div className="text-neutral-500">{r.decisionNote}</div>}
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  {canDecide && r.status === 'Pending' && (
                    <div className="inline-flex gap-1.5">
                      <Button size="sm" variant="primary" onClick={() => doDecision(r.leaveId, 'approve')}>
                        Approve
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setDecide({ leaveId: r.leaveId, decision: 'reject' })}>
                        Reject
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setDecide({ leaveId: r.leaveId, decision: 'correction' })}>
                        Correction
                      </Button>
                    </div>
                  )}
                  {canDecide && r.status === 'Approved' && (
                    <Button size="sm" variant="ghost" onClick={() => setDecide({ leaveId: r.leaveId, decision: 'cancel' })}>
                      Cancel leave
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isAdmin && (
        <div className={`${card} p-4 space-y-3`}>
          <div className="flex items-center justify-between">
            <div className="font-medium text-sm">Leave types</div>
            <Button size="sm" variant="outline" onClick={() => setTypeModal({ data: { ...emptyType } })}>
              New leave type
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="text-neutral-500">
                <tr>
                  <th className="py-1.5 font-medium">Name</th>
                  <th className="font-medium">Salary</th>
                  <th className="font-medium">Yearly</th>
                  <th className="font-medium">Monthly</th>
                  <th className="font-medium">Half-day</th>
                  <th className="font-medium">Document</th>
                  <th className="font-medium">Notice</th>
                  <th className="font-medium">Active</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {types.map((t) => (
                  <tr key={t.leaveTypeId} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="py-1.5">{t.name}</td>
                    <td>{t.paid ? 'Paid' : 'Unpaid'}</td>
                    <td>{t.yearlyLimit || 'No limit'}</td>
                    <td>{t.monthlyLimit || 'No limit'}</td>
                    <td>{t.halfDayAllowed ? 'Yes' : 'No'}</td>
                    <td>{t.documentRequired ? 'Required' : 'No'}</td>
                    <td>{t.advanceNoticeDays}d</td>
                    <td>{t.active ? 'Yes' : 'Disabled'}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="underline cursor-pointer"
                        onClick={() => {
                          const { leaveTypeId, ...rest } = t;
                          setTypeModal({ id: leaveTypeId, data: { ...emptyType, ...rest } });
                        }}
                      >
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="text-neutral-500">Leave types are never deleted. Disable one and old leave records stay intact.</div>
        </div>
      )}

      <Modal isOpen={!!typeModal} onClose={() => setTypeModal(null)} title={typeModal?.id ? 'Edit leave type' : 'New leave type'}>
        {typeModal && (
          <div className="space-y-3">
            <label className="block">
              <span className="text-neutral-500">Name</span>
              <input className={inputCls} value={typeModal.data.name} onChange={(e) => setTypeModal({ ...typeModal, data: { ...typeModal.data, name: e.target.value } })} />
            </label>
            <div className="grid grid-cols-3 gap-3">
              <label>
                <span className="text-neutral-500">Yearly limit (0 = none)</span>
                <input type="number" min={0} className={inputCls} value={typeModal.data.yearlyLimit} onChange={(e) => setTypeModal({ ...typeModal, data: { ...typeModal.data, yearlyLimit: num(e.target.value) } })} />
              </label>
              <label>
                <span className="text-neutral-500">Monthly limit</span>
                <input type="number" min={0} className={inputCls} value={typeModal.data.monthlyLimit} onChange={(e) => setTypeModal({ ...typeModal, data: { ...typeModal.data, monthlyLimit: num(e.target.value) } })} />
              </label>
              <label>
                <span className="text-neutral-500">Advance notice (days)</span>
                <input type="number" min={0} className={inputCls} value={typeModal.data.advanceNoticeDays} onChange={(e) => setTypeModal({ ...typeModal, data: { ...typeModal.data, advanceNoticeDays: num(e.target.value) } })} />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ['paid', 'Paid leave'],
                  ['halfDayAllowed', 'Half-day allowed'],
                  ['documentRequired', 'Document required'],
                  ['approvalRequired', 'Approval required'],
                  ['active', 'Active'],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={typeModal.data[k]}
                    onChange={(e) => setTypeModal({ ...typeModal, data: { ...typeModal.data, [k]: e.target.checked } })}
                  />
                  {label}
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setTypeModal(null)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" loading={savingType} onClick={saveType}>
                Save
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={!!decide}
        onClose={() => {
          setDecide(null);
          setNote('');
        }}
        title={decide?.decision === 'reject' ? 'Reject leave' : decide?.decision === 'correction' ? 'Request correction' : 'Cancel approved leave'}
      >
        <div className="space-y-3">
          <label className="block">
            <span className="text-neutral-500">Note {decide?.decision === 'cancel' ? '(optional)' : '(required)'}</span>
            <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setDecide(null)}>
              Back
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                if (!decide) return;
                if (decide.decision !== 'cancel' && !note.trim()) {
                  onShowToast('error', 'Note required', 'Write a note first.');
                  return;
                }
                void doDecision(decide.leaveId, decide.decision, note.trim());
              }}
            >
              Confirm
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
