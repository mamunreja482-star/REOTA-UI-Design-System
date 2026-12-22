import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Banknote, Camera, History, Pencil, Plus, Printer, RotateCcw, Trash2, Users } from 'lucide-react';
import { UserProfile } from '../../modules/types';
import { financeApi } from '../../services/financeApi';
import { API_SYNC_TOPICS, emitApiSyncTopic } from '../../services/realtimeApiSync';
import {
  EmployeePayrollDoc,
  PayrollRunDoc,
  saveEmployeeToFirestore,
  savePayrollRunToFirestore,
  subscribeEmployeesFromFirestore,
  subscribePayrollRunsFromFirestore,
} from '../../services/erpFirestore';
import {
  AttendanceDoc,
  saveAttendanceToFirestore,
  subscribeAttendanceFromFirestore,
} from '../../services/erpLedgerFirestore';
import { uploadImageAssetToFirebaseStorage } from '../../services/storageService';
import { useCloudSync } from '../../services/cloudSync';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { formatCurrency } from '../../services/apiClient';
import { formatAmountInWordsINR, getTodayIsoIST } from '../../services/formatters';
import { useCompanyBranding } from '../../services/companyBranding';
import { PrintDocumentFooter, PrintDocumentHeader } from '../../components/PrintLayout';
import { Button } from '../../components/Button';
import { HrEmployeeManagement } from '../hr/HrEmployeeManagement';
import { HrLeaveManagement } from '../hr/HrLeaveManagement';
import { HrStaffAttendance } from '../hr/HrStaffAttendance';
import { Modal } from '../../components/Modal';
import { MobileNumberInput } from '../../components/MobileNumberInput';

type EmploymentTabKey = 'payroll' | 'attendance' | 'employeeMgmt' | 'leave' | 'advances' | 'staffAttendance';

interface PayrollEmployeesPageProps {
  currentUser: UserProfile;
  initialTab?: EmploymentTabKey;
  initialTabSeq?: number;
  onTabChange?: (tab: EmploymentTabKey) => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const PayrollEmployeesPage: React.FC<PayrollEmployeesPageProps> = ({
  currentUser,
  initialTab,
  initialTabSeq = 0,
  onTabChange: _onTabChange,
  onShowToast,
}) => {
  const [activeTab, setActiveTab] = useState<EmploymentTabKey>(
    initialTab ?? 'payroll'
  );
  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab, initialTabSeq]);
  const { companyProfile, printSettings } = useCompanyBranding();
  const [baseEmployees, setBaseEmployees] = useState<any[]>([]);
  const [basePayrollRuns, setBasePayrollRuns] = useState<any[]>([]);
  const [baseAttendance, setBaseAttendance] = useState<AttendanceDoc[]>([]);
  const [cloudEmployees, setCloudEmployees] = useState<EmployeePayrollDoc[]>([]);
  const [cloudPayrollRuns, setCloudPayrollRuns] = useState<PayrollRunDoc[]>([]);
  const [cloudAttendance, setCloudAttendance] = useState<AttendanceDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingEmp, setSavingEmp] = useState(false);
  const [savingAttEmpId, setSavingAttEmpId] = useState<string | null>(null);
  const [runningPayroll, setRunningPayroll] = useState(false);
  const [monthCode, setMonthCode] = useState(() => getTodayIsoIST().slice(0, 7));
  const [payrollPaymentMode, setPayrollPaymentMode] = useState<'Bank' | 'Cash'>('Bank');
  const [attendanceDate, setAttendanceDate] = useState(() => getTodayIsoIST());
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [selectedSlipRun, setSelectedSlipRun] = useState<any | null>(null);
  const [breakdownModalOpen, setBreakdownModalOpen] = useState(false);
  const [breakdownFocus, setBreakdownFocus] = useState<'roster' | 'gross' | 'net'>('gross');
  const [editingEmp, setEditingEmp] = useState<any | null>(null);
  const [savingEditEmp, setSavingEditEmp] = useState(false);
  const [editEmpForm, setEditEmpForm] = useState({
    basicSalary: 0,
    hra: 0,
    allowances: 0,
    pfDeduction: 0,
    tdsDeduction: 0,
    status: 'Active' as EmployeePayrollDoc['status'],
    statusReason: '',
  });
  const [correctingAtt, setCorrectingAtt] = useState<{
    emp: EmployeePayrollDoc;
    existing: AttendanceDoc;
    nextStatus: AttendanceDoc['status'];
  } | null>(null);
  const [correctionReason, setCorrectionReason] = useState('');
  const [historyAtt, setHistoryAtt] = useState<{
    empName: string;
    empId: string;
    date: string;
    record: AttendanceDoc;
  } | null>(null);
  const [voidTargetRun, setVoidTargetRun] = useState<any | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidingRun, setVoidingRun] = useState(false);
  const [deleteTargetRun, setDeleteTargetRun] = useState<any | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState('');
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteAck, setDeleteAck] = useState(false);
  const [deletingRun, setDeletingRun] = useState(false);
  const [empPhotoFile, setEmpPhotoFile] = useState<File | null>(null);
  const [empPhotoPreview, setEmpPhotoPreview] = useState<string>('');
  const [empForm, setEmpForm] = useState({
    fullName: '',
    designation: '',
    department: 'Operations',
    mobile: '',
    basicSalary: 12000,
    hra: 2000,
    allowances: 1000,
    pfDeduction: 600,
    tdsDeduction: 0,
  });

  const cloudSync = useCloudSync();
  const onShowToastRef = useRef(onShowToast);
  useEffect(() => {
    onShowToastRef.current = onShowToast;
  }, [onShowToast]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [res, attRes] = await Promise.all([
        financeApi.getEmployees(),
        financeApi.getAttendance().catch(() => ({ data: [] as AttendanceDoc[] })),
      ]);
      setBaseEmployees(res.data.employees);
      setBasePayrollRuns(res.data.payrollRuns);
      setBaseAttendance(attRes.data);
    } catch (err) {
      onShowToastRef.current('error', 'Failed to load Payroll Master', extractFriendlyErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!activeSessionUid) return;
    const accessOpts = {
      role: currentUser.role,
      status: currentUser.status,
      uid: activeSessionUid,
    };
    const onSubError = (label: string) => (err: unknown) => {
      onShowToastRef.current('error', `${label} Sync Error`, extractFriendlyErrorMessage(err));
    };
    const unsubEmp = subscribeEmployeesFromFirestore(setCloudEmployees, onSubError('Employees'), accessOpts);
    const unsubRuns = subscribePayrollRunsFromFirestore(setCloudPayrollRuns, onSubError('Payroll Runs'), accessOpts);
    const unsubAtt = subscribeAttendanceFromFirestore(setCloudAttendance, onSubError('Attendance'), accessOpts);
    return () => {
      unsubEmp();
      unsubRuns();
      unsubAtt();
    };
  }, [activeSessionUid, currentUser.role, currentUser.status]);

  useEffect(() => {
    return () => {
      if (empPhotoPreview && empPhotoPreview.startsWith('blob:')) {
        URL.revokeObjectURL(empPhotoPreview);
      }
    };
  }, [empPhotoPreview]);

  const employees = useMemo(() => {
    const map = new Map<string, any>();
    for (const emp of baseEmployees) map.set(emp.empId, emp);
    for (const emp of cloudEmployees) map.set(emp.empId, { ...(map.get(emp.empId) || {}), ...emp });
    return Array.from(map.values());
  }, [baseEmployees, cloudEmployees]);

  const payrollRuns = useMemo(() => {
    const map = new Map<string, any>();
    for (const run of basePayrollRuns) map.set(run.runId, run);
    for (const run of cloudPayrollRuns) map.set(run.runId, run);
    return Array.from(map.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
  }, [basePayrollRuns, cloudPayrollRuns]);

  const attendanceRecords = useMemo(() => {
    const map = new Map<string, AttendanceDoc>();
    for (const att of baseAttendance) map.set(att.attendanceId, att);
    for (const att of cloudAttendance) map.set(att.attendanceId, att);
    return Array.from(map.values());
  }, [baseAttendance, cloudAttendance]);

  const attendanceForDate = useMemo(() => {
    const map = new Map<string, AttendanceDoc>();
    for (const att of attendanceRecords) {
      if (att.date === attendanceDate) {
        map.set(att.empId, att);
      }
    }
    return map;
  }, [attendanceRecords, attendanceDate]);

  const canAdmin = currentUser.role === 'ADMIN';
  const activeEmployees = useMemo(
    () => employees.filter((e) => e.status === 'Active'),
    [employees]
  );
  const monthlyGrossEstimate = activeEmployees.reduce(
    (s, e) => s + Number(e.basicSalary || 0) + Number(e.hra || 0) + Number(e.allowances || 0),
    0
  );
  const monthlyDeductionsEstimate = activeEmployees.reduce(
    (s, e) => s + Number(e.pfDeduction || 0) + Number(e.tdsDeduction || 0),
    0
  );
  const monthlyNetEstimate = activeEmployees.reduce(
    (s, e) =>
      s +
      Math.max(
        0,
        Number(e.basicSalary || 0) +
          Number(e.hra || 0) +
          Number(e.allowances || 0) -
          Number(e.pfDeduction || 0) -
          Number(e.tdsDeduction || 0)
      ),
    0
  );

  const handlePhotoFileChange = (file: File | null) => {
    if (empPhotoPreview && empPhotoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(empPhotoPreview);
    }
    setEmpPhotoFile(file);
    setEmpPhotoPreview(file ? URL.createObjectURL(file) : '');
  };

  const handleAddEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEmp(true);
    try {
      let created: EmployeePayrollDoc;
      try {
        const res: any = await financeApi.createEmployee(empForm);
        created = res.data;
      } catch (apiErr) {
        const msg = apiErr instanceof Error ? apiErr.message.toLowerCase() : '';
        if (!(msg.includes('not found') || msg.includes('404'))) throw apiErr;
        created = {
          empId: `EMP_${Date.now().toString().slice(-6)}`,
          fullName: empForm.fullName.trim(),
          designation: empForm.designation.trim(),
          department: empForm.department.trim() || 'Operations',
          mobile: empForm.mobile.trim(),
          basicSalary: Number(empForm.basicSalary),
          hra: Number(empForm.hra),
          allowances: Number(empForm.allowances),
          pfDeduction: Number(empForm.pfDeduction),
          tdsDeduction: Number(empForm.tdsDeduction),
          status: 'Active',
        };
      }

      let empPhotoPendingMsg: string | null = null;
      if (empPhotoFile) {
        try {
          const uploaded = await uploadImageAssetToFirebaseStorage({
            file: empPhotoFile,
            folder: `employees/${created.empId}`,
            assetKey: 'photo',
          });
          created = {
            ...created,
            photoUrl: uploaded.downloadUrl,
            photoStoragePath: uploaded.storagePath,
          };
          try {
            const patchRes: any = await financeApi.updateEmployee(created.empId, {
              photoUrl: uploaded.downloadUrl,
              photoStoragePath: uploaded.storagePath,
            });
            if (patchRes?.data) {
              created = { ...created, ...patchRes.data };
            }
          } catch (patchErr) {
            const pmsg = patchErr instanceof Error ? patchErr.message.toLowerCase() : '';
            if (!(pmsg.includes('not found') || pmsg.includes('404'))) throw patchErr;
          }
        } catch (photoErr) {
          empPhotoPendingMsg = extractFriendlyErrorMessage(
            photoErr,
            'Employee photo upload failed or storage is unavailable.'
          );
        }
      }

      const saved = await saveEmployeeToFirestore(created);
      setBaseEmployees((prev) => [saved, ...prev.filter((item) => item.empId !== saved.empId)]);
      setCloudEmployees((prev) => [saved, ...prev.filter((item) => item.empId !== saved.empId)]);
      if (empPhotoPendingMsg) {
        onShowToast('error', 'Employee Saved — Photo Upload Pending', `${saved.fullName}: ${empPhotoPendingMsg}`);
      } else {
        onShowToast('success', 'Employee Saved', `${saved.fullName} added to Payroll Master.`);
      }
      setAddModalOpen(false);
      handlePhotoFileChange(null);
      setEmpForm({
        fullName: '',
        designation: '',
        department: 'Operations',
        mobile: '',
        basicSalary: 12000,
        hra: 2000,
        allowances: 1000,
        pfDeduction: 600,
        tdsDeduction: 0,
      });
      void loadData();
    } catch (err) {
      onShowToast('error', 'Add Employee Failed', extractFriendlyErrorMessage(err));
    } finally {
      setSavingEmp(false);
    }
  };

  const openEditEmployee = (emp: any) => {
    setEditingEmp(emp);
    setEditEmpForm({
      basicSalary: Number(emp.basicSalary || 0),
      hra: Number(emp.hra || 0),
      allowances: Number(emp.allowances || 0),
      pfDeduction: Number(emp.pfDeduction || 0),
      tdsDeduction: Number(emp.tdsDeduction || 0),
      status: (emp.status || 'Active') as EmployeePayrollDoc['status'],
      statusReason: '',
    });
  };

  const handleSaveEditEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmp) return;
    setSavingEditEmp(true);
    try {
      const payload = {
        basicSalary: Math.max(0, Number(editEmpForm.basicSalary || 0)),
        hra: Math.max(0, Number(editEmpForm.hra || 0)),
        allowances: Math.max(0, Number(editEmpForm.allowances || 0)),
        pfDeduction: Math.max(0, Number(editEmpForm.pfDeduction || 0)),
        tdsDeduction: Math.max(0, Number(editEmpForm.tdsDeduction || 0)),
        status: editEmpForm.status,
        ...(editEmpForm.statusReason.trim()
          ? { statusReason: editEmpForm.statusReason.trim() }
          : {}),
      };
      const res: any = await financeApi.updateEmployee(editingEmp.empId, payload);
      const merged: EmployeePayrollDoc = {
        ...editingEmp,
        ...payload,
        ...(res?.data || {}),
      };
      await saveEmployeeToFirestore(merged);
      setBaseEmployees((prev) =>
        prev.map((item) => (item.empId === merged.empId ? { ...item, ...merged } : item))
      );
      setCloudEmployees((prev) => {
        const exists = prev.some((item) => item.empId === merged.empId);
        return exists
          ? prev.map((item) => (item.empId === merged.empId ? { ...item, ...merged } : item))
          : [merged, ...prev];
      });
      onShowToast(
        'success',
        'Salary / Roster Updated',
        `${merged.fullName} (${merged.empId}) updated. Summary totals recalculated.`
      );
      setEditingEmp(null);
      void loadData();
    } catch (err) {
      onShowToast('error', 'Update Failed', extractFriendlyErrorMessage(err));
    } finally {
      setSavingEditEmp(false);
    }
  };

  const handleMarkAttendance = async (
    emp: EmployeePayrollDoc,
    status: AttendanceDoc['status'],
    remarks?: string
  ) => {
    setSavingAttEmpId(emp.empId);
    try {
      const attendanceId = `${attendanceDate}_${emp.empId}`;
      const existing = attendanceForDate.get(emp.empId);
      let apiSaved: AttendanceDoc;
      try {
        const res = await financeApi.markAttendance({
          date: attendanceDate,
          empId: emp.empId,
          employeeName: emp.fullName,
          department: emp.department || 'Operations',
          checkInTime: existing?.checkInTime || new Date().toISOString(),
          status,
          ...(remarks && remarks.trim() ? { remarks: remarks.trim() } : {}),
        });
        apiSaved = res.data;
      } catch (apiErr) {
        const msg = apiErr instanceof Error ? apiErr.message.toLowerCase() : '';
        if (!(msg.includes('not found') || msg.includes('404'))) throw apiErr;
        const nowIso = new Date().toISOString();
        const prevHistory = Array.isArray(existing?.auditHistory) ? existing.auditHistory : [];
        apiSaved = {
          ...(existing || {}),
          attendanceId,
          date: attendanceDate,
          empId: emp.empId,
          employeeName: emp.fullName,
          department: emp.department || 'Operations',
          checkInTime: existing?.checkInTime || nowIso,
          status,
          ...(remarks && remarks.trim() ? { remarks: remarks.trim() } : {}),
          markedBy: currentUser.userId,
          auditHistory: [
            ...prevHistory,
            {
              at: nowIso,
              actorUserId: currentUser.userId,
              fromStatus: existing ? existing.status : null,
              toStatus: status,
              ...(remarks && remarks.trim() ? { reason: remarks.trim() } : {}),
            },
          ],
        };
      }
      const saved = await saveAttendanceToFirestore(apiSaved);
      setBaseAttendance((prev) => [
        saved,
        ...prev.filter((a) => a.attendanceId !== saved.attendanceId),
      ]);
      setCloudAttendance((prev) => [
        saved,
        ...prev.filter((a) => a.attendanceId !== saved.attendanceId),
      ]);
      onShowToast(
        'success',
        existing ? 'Attendance Corrected' : 'Attendance Saved',
        existing
          ? `${emp.fullName}: ${existing.status} → ${status} (${attendanceDate}) logged in audit history.`
          : `${emp.fullName}: ${status} (${attendanceDate})`
      );
      setCorrectingAtt(null);
      setCorrectionReason('');
    } catch (err) {
      onShowToast('error', 'Attendance Save Failed', extractFriendlyErrorMessage(err));
    } finally {
      setSavingAttEmpId(null);
    }
  };

  const handleAttendanceButtonClick = (
    emp: EmployeePayrollDoc,
    status: AttendanceDoc['status']
  ) => {
    const existing = attendanceForDate.get(emp.empId);
    if (existing && existing.status !== status) {
      setCorrectingAtt({ emp, existing, nextStatus: status });
      setCorrectionReason('');
      return;
    }
    void handleMarkAttendance(emp, status);
  };

  const handleVoidPayroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTargetRun) return;
    if (voidReason.trim().length < 3) {
      onShowToast('error', 'Reason Required', 'Please enter a reason (minimum 3 characters).');
      return;
    }
    setVoidingRun(true);
    try {
      const res = await financeApi.voidPayrollBatch(voidTargetRun.runId, voidReason.trim());
      const updated = res.data.run;
      setBasePayrollRuns((prev) =>
        prev.map((r) => (r.runId === updated.runId ? { ...r, ...updated } : r))
      );
      setCloudPayrollRuns((prev) =>
        prev.map((r) => (r.runId === updated.runId ? { ...r, ...updated } : r))
      );
      emitApiSyncTopic([API_SYNC_TOPICS.payroll, API_SYNC_TOPICS.finance], {
        runId: updated.runId,
        action: 'void',
      });
      onShowToast(
        'success',
        'Payroll Batch Voided',
        res.data.reversalVoucherNo
          ? `${updated.runId} voided and reversed via GL voucher ${res.data.reversalVoucherNo}.`
          : `${updated.runId} marked Voided.`
      );
      setVoidTargetRun(null);
      setVoidReason('');
      void loadData();
    } catch (err) {
      onShowToast('error', 'Void Failed', extractFriendlyErrorMessage(err));
    } finally {
      setVoidingRun(false);
    }
  };

  const handleDeletePayroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTargetRun) return;
    if (deleteConfirmId.trim() !== deleteTargetRun.runId) {
      onShowToast('error', 'Confirmation Mismatch', `Type exact Batch ID "${deleteTargetRun.runId}".`);
      return;
    }
    if (deleteReason.trim().length < 3 || !deleteAck) {
      onShowToast('error', 'Confirmation Required', 'Enter a reason (min 3 chars) and check the acknowledgement.');
      return;
    }
    setDeletingRun(true);
    try {
      const res = await financeApi.deletePayrollBatch(
        deleteTargetRun.runId,
        deleteConfirmId.trim(),
        deleteReason.trim()
      );
      setBasePayrollRuns((prev) => prev.filter((r) => r.runId !== res.data.deletedRunId));
      setCloudPayrollRuns((prev) => prev.filter((r) => r.runId !== res.data.deletedRunId));
      emitApiSyncTopic([API_SYNC_TOPICS.payroll, API_SYNC_TOPICS.finance], {
        runId: res.data.deletedRunId,
        action: 'delete',
      });
      onShowToast(
        'success',
        'Payroll Batch Deleted',
        res.data.reversalVoucherNo
          ? `${res.data.deletedRunId} deleted; GL voucher ${res.data.voucherNo} reversed via ${res.data.reversalVoucherNo}.`
          : `${res.data.deletedRunId} permanently deleted.`
      );
      setDeleteTargetRun(null);
      setDeleteConfirmId('');
      setDeleteReason('');
      setDeleteAck(false);
      void loadData();
    } catch (err) {
      onShowToast('error', 'Delete Failed', extractFriendlyErrorMessage(err));
    } finally {
      setDeletingRun(false);
    }
  };

  const handleRunPayroll = async () => {
    setRunningPayroll(true);
    try {
      let runDoc: PayrollRunDoc | null = null;
      try {
        const res: any = await financeApi.runPayroll(monthCode, payrollPaymentMode, getTodayIsoIST());
        runDoc = res.data;
      } catch (apiErr) {
        const activeEmps = employees.filter((e) => e.status === 'Active');
        if (activeEmps.length === 0) throw apiErr;
        const slips = activeEmps.map((e) => {
          const gross = Number(e.basicSalary || 0) + Number(e.hra || 0) + Number(e.allowances || 0);
          const deductions = Number(e.pfDeduction || 0) + Number(e.tdsDeduction || 0);
          return {
            empId: e.empId,
            fullName: e.fullName,
            gross,
            deductions,
            netPay: Math.max(0, gross - deductions),
          };
        });
        const totalGross = slips.reduce((s, x) => s + x.gross, 0);
        const totalPf = activeEmps.reduce((s, e) => s + Number(e.pfDeduction || 0), 0);
        const totalTds = activeEmps.reduce((s, e) => s + Number(e.tdsDeduction || 0), 0);
        const totalNet = slips.reduce((s, x) => s + x.netPay, 0);
        runDoc = {
          runId: `PAY_${monthCode.replace('-', '')}_${Date.now().toString().slice(-4)}`,
          monthCode,
          voucherNo: `JV_PAY_${Date.now().toString().slice(-5)}`,
          paymentMode: payrollPaymentMode,
          employeeCount: activeEmps.length,
          grossTotal: totalGross,
          totalDeductions: totalPf + totalTds,
          netPayableTotal: totalNet,
          totalGross,
          totalPf,
          totalTds,
          totalNet,
          slips,
          status: 'POSTED',
          postedBy: currentUser.userId,
          createdAt: new Date().toISOString(),
        };
      }
      if (!runDoc) throw new Error('Payroll run did not produce a valid batch.');
      const saved = await savePayrollRunToFirestore(runDoc);
      setCloudPayrollRuns((prev) => [saved, ...prev.filter((item) => item.runId !== saved.runId)]);
      onShowToast(
        'success',
        'Payroll Posted & Saved to Cloud',
        saved.expenseVoucherNo
          ? `Run ${saved.runId} posted (${saved.voucherNo}) & linked Salary Expense ${saved.expenseVoucherNo} on Shop Cash.`
          : `Run ${saved.runId} posted via voucher ${saved.voucherNo}.`
      );
      void loadData();
    } catch (err) {
      onShowToast('error', 'Payroll Run Blocked', extractFriendlyErrorMessage(err));
    } finally {
      setRunningPayroll(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="bg-gradient-to-r from-[#06143D] via-[#0A225F] to-[#0D2A6C] text-white px-4 sm:px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/90">
              Employment Management ·{' '}
              {activeTab === 'employeeMgmt'
                ? 'Employees'
                : activeTab === 'attendance'
                  ? `Attendance (${attendanceForDate.size}/${employees.length})`
                  : activeTab === 'leave'
                    ? 'Leave'
                    : activeTab === 'advances'
                      ? 'Advances / Deductions'
                      : activeTab === 'staffAttendance'
                        ? 'Attendance History'
                        : 'Salary & Payslips'}
            </div>
            <h2 className="text-base sm:text-lg font-bold tracking-tight text-white truncate">
              Employment Management
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[#0B132B] dark:text-white">
          {canAdmin && activeTab === 'payroll' && (
            <>
              <input
                type="month"
                value={monthCode}
                onChange={(e) => setMonthCode(e.target.value)}
                className="h-9 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
              />
              <select
                value={payrollPaymentMode}
                onChange={(e) => setPayrollPaymentMode(e.target.value === 'Cash' ? 'Cash' : 'Bank')}
                aria-label="Payroll disbursement mode"
                className="h-9 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
              >
                <option value="Bank">Pay via Bank (GL 1010)</option>
                <option value="Cash">Pay via Shop Cash (COUNTER-2)</option>
              </select>
              <Button size="sm" variant="outline" loading={runningPayroll} onClick={handleRunPayroll} icon={<Banknote className="h-3.5 w-3.5" />}>
                Run &amp; Post Payroll
              </Button>
              <Button size="sm" variant="primary" onClick={() => setAddModalOpen(true)} icon={<Plus className="h-3.5 w-3.5" />}>
                Add Employee
              </Button>
            </>
          )}
          </div>
        </div>
      </div>

      {(activeTab === 'payroll' || activeTab === 'attendance') && (
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
        <button
          type="button"
          onClick={() => {
            setBreakdownFocus('roster');
            setBreakdownModalOpen(true);
          }}
          title="Click to inspect active roster breakdown and edit staff status or salary"
          className="text-left bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 hover:border-blue-400 dark:hover:border-blue-500 rounded-lg p-4 cursor-pointer transition-colors"
        >
          <div className="text-neutral-500 flex items-center justify-between">
            <span>Active Staff Roster</span>
            <Users className="h-4 w-4 text-neutral-400" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-lg font-bold font-mono tabular-nums">
              {activeEmployees.length}
            </span>
            <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
              View breakdown
            </span>
          </div>
        </button>
        <button
          type="button"
          onClick={() => {
            setBreakdownFocus('gross');
            setBreakdownModalOpen(true);
          }}
          title={`Basic + HRA + Allowances across ${activeEmployees.length} active staff. Click to view & edit.`}
          className="text-left bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 hover:border-blue-400 dark:hover:border-blue-500 rounded-lg p-4 cursor-pointer transition-colors"
        >
          <div className="text-neutral-500 flex items-center justify-between gap-2">
            <span>Monthly Gross Obligation</span>
            <span className="text-[10px] font-mono text-neutral-400">
              Ded: {formatCurrency(monthlyDeductionsEstimate)}
            </span>
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-lg font-bold font-mono tabular-nums">{formatCurrency(monthlyGrossEstimate)}</span>
            <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
              {canAdmin ? 'Edit / Breakdown' : 'View breakdown'}
            </span>
          </div>
        </button>
        <button
          type="button"
          onClick={() => {
            setBreakdownFocus('net');
            setBreakdownModalOpen(true);
          }}
          title={`Gross (${formatCurrency(monthlyGrossEstimate)}) − Deductions (${formatCurrency(monthlyDeductionsEstimate)}) = ${formatCurrency(monthlyNetEstimate)}. Click to view & edit.`}
          className="text-left bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 hover:border-emerald-400 dark:hover:border-emerald-500 rounded-lg p-4 cursor-pointer transition-colors"
        >
          <div className="text-neutral-500 flex items-center justify-between gap-2">
            <span>Estimated Net Bank Payout</span>
            <span className="text-[10px] font-mono text-neutral-400">Gross − PF/TDS</span>
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-lg font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {formatCurrency(monthlyNetEstimate)}
            </span>
            <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              View breakdown
            </span>
          </div>
        </button>
      </div>
      )}

      {activeTab === 'employeeMgmt' ? (
        <HrEmployeeManagement currentUser={currentUser} onShowToast={onShowToast} />
      ) : activeTab === 'staffAttendance' ? (
        <HrStaffAttendance currentUser={currentUser} onShowToast={onShowToast} />
      ) : activeTab === 'leave' ? (
        <HrLeaveManagement currentUser={currentUser} onShowToast={onShowToast} />
      ) : activeTab === 'advances' ? (
        <div className="space-y-4 text-xs">
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg p-3.5 text-amber-900 dark:text-amber-200">
            <div className="font-semibold">Standalone Salary Advance Endpoint Not Configured</div>
            <p className="mt-0.5 text-[11px] opacity-90">
              No backend API for issuing or recovering ad-hoc employee salary advances exists yet. Live statutory PF &amp; TDS deductions from the active roster and posted payroll runs are shown below.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="text-neutral-500">Monthly PF Deductions (Active)</div>
              <div className="mt-2 text-lg font-bold font-mono tabular-nums">
                {formatCurrency(
                  employees.filter((e) => e.status === 'Active').reduce((s, e) => s + Number(e.pfDeduction || 0), 0)
                )}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="text-neutral-500">Monthly TDS Deductions (Active)</div>
              <div className="mt-2 text-lg font-bold font-mono tabular-nums">
                {formatCurrency(
                  employees.filter((e) => e.status === 'Active').reduce((s, e) => s + Number(e.tdsDeduction || 0), 0)
                )}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
              <div className="text-neutral-500">Total Posted Run Deductions</div>
              <div className="mt-2 text-lg font-bold font-mono tabular-nums">
                {formatCurrency(
                  payrollRuns
                    .filter((r) => r.status !== 'Voided' && r.status !== 'REVERSED')
                    .reduce((s, r) => s + Number(r.totalDeductions || 0), 0)
                )}
              </div>
            </div>
          </div>
          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold">
              Statutory Deductions by Employee ({employees.length})
            </div>
            <table className="w-full text-left">
              <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                <tr>
                  <th className="px-4 py-2 font-medium">Emp ID</th>
                  <th className="px-4 py-2 font-medium">Employee</th>
                  <th className="px-4 py-2 font-medium">Department</th>
                  <th className="px-4 py-2 font-medium text-right">PF Deduction</th>
                  <th className="px-4 py-2 font-medium text-right">TDS Deduction</th>
                  <th className="px-4 py-2 font-medium text-right">Total Deduction</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {employees.map((emp) => {
                  const pf = Number(emp.pfDeduction || 0);
                  const tds = Number(emp.tdsDeduction || 0);
                  return (
                    <tr key={emp.empId}>
                      <td className="px-4 py-2 font-mono font-semibold">{emp.empId}</td>
                      <td className="px-4 py-2 font-medium text-[#0B132B] dark:text-white">{emp.fullName}</td>
                      <td className="px-4 py-2 text-neutral-600 dark:text-neutral-300">{emp.department}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">{formatCurrency(pf)}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">{formatCurrency(tds)}</td>
                      <td className="px-4 py-2 text-right font-mono font-semibold tabular-nums">{formatCurrency(pf + tds)}</td>
                    </tr>
                  );
                })}
                {employees.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-neutral-500">
                      No employees found in roster.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {payrollRuns.length > 0 && (
            <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 font-semibold">
                Posted Payroll Deduction Ledger ({payrollRuns.length})
              </div>
              <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {payrollRuns.map((run) => (
                  <div key={run.runId} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono">
                      <span className="font-bold">{run.runId}</span> · {run.monthCode} · Voucher {run.voucherNo}
                    </div>
                    <div className="font-mono font-semibold tabular-nums">
                      Deductions: {formatCurrency(Number(run.totalDeductions || 0))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : activeTab === 'attendance' ? (
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="font-semibold">
              Daily Staff Attendance Register ({attendanceForDate.size} marked on {attendanceDate})
            </div>
            <input
              type="date"
              value={attendanceDate}
              onChange={(e) => setAttendanceDate(e.target.value)}
              className="h-8 px-2.5 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] font-mono"
            />
          </div>
          <div className="divide-y divide-neutral-100 dark:divide-neutral-800 text-xs">
            {employees.map((emp) => {
              const rec = attendanceForDate.get(emp.empId);
              return (
                <div key={emp.empId} className="p-3 sm:p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    {emp.photoUrl ? (
                      <img
                        src={emp.photoUrl}
                        alt={emp.fullName}
                        className="h-9 w-9 rounded-full object-cover border border-slate-200 dark:border-neutral-700 shrink-0"
                      />
                    ) : (
                      <div className="h-9 w-9 rounded-full bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center font-semibold text-neutral-600 dark:text-neutral-300 shrink-0">
                        {String(emp.fullName || 'E').slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <div className="font-medium text-[#0B132B] dark:text-white">
                        {emp.fullName} <span className="font-mono text-[11px] text-neutral-500">({emp.empId})</span>
                      </div>
                      <div className="text-[11px] text-neutral-500">
                        {emp.designation} · {emp.department} · Marked:{' '}
                        <span className="font-semibold text-neutral-900 dark:text-white">
                          {rec ? rec.status : 'Not Marked'}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['Present', 'Half-Day', 'Absent', 'Leave'] as const).map((st) => (
                      <Button
                        key={st}
                        size="sm"
                        variant={rec?.status === st ? 'primary' : 'outline'}
                        disabled={savingAttEmpId === emp.empId || currentUser.role === 'AUDITOR'}
                        onClick={() => handleAttendanceButtonClick(emp, st)}
                      >
                        {st}
                      </Button>
                    ))}
                    {rec && (
                      <Button
                        size="sm"
                        variant="outline"
                        icon={<History className="h-3 w-3" />}
                        onClick={() =>
                          setHistoryAtt({
                            empName: emp.fullName,
                            empId: emp.empId,
                            date: attendanceDate,
                            record: rec,
                          })
                        }
                      >
                        History{Array.isArray(rec.auditHistory) && rec.auditHistory.length > 0 ? ` (${rec.auditHistory.length})` : ''}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
            {employees.length === 0 && (
              <div className="p-6 text-center text-neutral-500">No employees found in payroll roster.</div>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
              Employee Salary Structure ({employees.length})
            </div>
            {loading ? (
              <div className="p-6 text-xs text-neutral-500">Loading payroll directory...</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Emp ID</th>
                      <th className="px-4 py-2.5 font-medium">Employee &amp; Designation</th>
                      <th className="px-4 py-2.5 font-medium">Department</th>
                      <th className="px-4 py-2.5 font-medium text-right">Basic + HRA + Allow</th>
                      <th className="px-4 py-2.5 font-medium text-right">PF / TDS</th>
                      <th className="px-4 py-2.5 font-medium text-right">Net Monthly</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      {canAdmin && <th className="px-4 py-2.5 font-medium text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                    {employees.map((emp) => {
                      const gross = Number(emp.basicSalary || 0) + Number(emp.hra || 0) + Number(emp.allowances || 0);
                      const ded = Number(emp.pfDeduction || 0) + Number(emp.tdsDeduction || 0);
                      const net = Math.max(0, gross - ded);
                      return (
                        <tr key={emp.empId} className="hover:bg-[#F4F6FA] dark:hover:bg-neutral-950/60">
                          <td className="px-4 py-2.5 font-mono font-semibold">{emp.empId}</td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2.5">
                              {emp.photoUrl ? (
                                <img
                                  src={emp.photoUrl}
                                  alt={emp.fullName}
                                  className="h-8 w-8 rounded-full object-cover border border-slate-200 dark:border-neutral-700 shrink-0"
                                />
                              ) : (
                                <div className="h-8 w-8 rounded-full bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center text-[10px] font-semibold text-neutral-500 shrink-0">
                                  {String(emp.fullName || 'E').slice(0, 2).toUpperCase()}
                                </div>
                              )}
                              <div>
                                <div className="font-medium text-[#0B132B] dark:text-white">{emp.fullName}</div>
                                <div className="text-[11px] text-neutral-500">
                                  {emp.designation} {emp.userId ? `· ${emp.userId}` : ''}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-300">{emp.department}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatCurrency(gross)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-neutral-500">
                            {formatCurrency(ded)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums">
                            {formatCurrency(net)}
                          </td>
                          <td className="px-4 py-2.5 text-neutral-600 dark:text-neutral-300">{emp.status}</td>
                          {canAdmin && (
                            <td className="px-4 py-2.5 text-right">
                              <Button
                                size="sm"
                                variant="outline"
                                icon={<Pencil className="h-3 w-3" />}
                                onClick={() => openEditEmployee(emp)}
                              >
                                Edit Salary
                              </Button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {payrollRuns.length > 0 && (
            <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
                Posted Payroll Batches &amp; Salary Slips ({payrollRuns.length})
              </div>
              <div className="divide-y divide-neutral-100 dark:divide-neutral-800 text-xs">
                {payrollRuns.map((run) => {
                  const isVoided = run.status === 'Voided' || run.status === 'REVERSED';
                  return (
                    <div
                      key={run.runId}
                      className={`p-4 flex flex-wrap items-center justify-between gap-3 ${
                        isVoided ? 'bg-amber-50/40 dark:bg-amber-950/15' : ''
                      }`}
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2 font-mono font-bold">
                          <span>
                            {run.runId} · Month {run.monthCode} · GL Voucher {run.voucherNo}
                            {run.paymentMode ? ` · ${run.paymentMode === 'Cash' ? 'Shop Cash (COUNTER-2)' : 'Bank'}` : ''}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-sans font-semibold border ${
                              isVoided
                                ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-900/40 dark:text-amber-200 dark:border-amber-700'
                                : 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/40 dark:text-emerald-200 dark:border-emerald-700'
                            }`}
                          >
                            {run.status || 'Paid'}
                          </span>
                        </div>
                        <div className="text-neutral-500 mt-0.5">
                          {run.employeeCount} employees · Gross {formatCurrency(run.grossTotal)} · Statutory Deductions{' '}
                          {formatCurrency(run.totalDeductions)}
                          {run.expenseVoucherNo ? ` · Salary Expense: ${run.expenseVoucherNo}` : ''}
                        </div>
                        {isVoided && (
                          <div className="text-[11px] text-amber-800 dark:text-amber-300 mt-1">
                            Voided{run.voidedBy ? ` by ${run.voidedBy}` : ''}
                            {run.reversalVoucherNo ? ` · Reversal GL: ${run.reversalVoucherNo}` : ''}
                            {run.voidReason ? ` · Reason: ${run.voidReason}` : ''}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`font-mono font-bold text-sm mr-1 ${isVoided ? 'line-through text-neutral-400' : ''}`}>
                          {formatCurrency(run.netPayableTotal)}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<Printer className="h-3 w-3" />}
                          onClick={() => setSelectedSlipRun(run)}
                        >
                          Salary Slips
                        </Button>
                        {canAdmin && !isVoided && (
                          <Button
                            size="sm"
                            variant="outline"
                            icon={<RotateCcw className="h-3 w-3" />}
                            onClick={() => {
                              setVoidTargetRun(run);
                              setVoidReason('');
                            }}
                          >
                            Void / Reverse
                          </Button>
                        )}
                        {canAdmin && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-[#E61C24] border-red-200 hover:bg-red-50 dark:border-red-900 dark:hover:bg-red-950/40"
                            icon={<Trash2 className="h-3 w-3" />}
                            onClick={() => {
                              setDeleteTargetRun(run);
                              setDeleteConfirmId('');
                              setDeleteReason('');
                              setDeleteAck(false);
                            }}
                          >
                            Delete Batch
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      <Modal isOpen={addModalOpen} onClose={() => setAddModalOpen(false)} title="Add Employee to Payroll Master">
        <form onSubmit={handleAddEmployee} className="space-y-3 text-xs">
          <div className="flex items-center gap-3 p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-[#F4F6FA] dark:bg-[#070D1F]">
            {empPhotoPreview ? (
              <img
                src={empPhotoPreview}
                alt="Employee preview"
                className="h-12 w-12 rounded-full object-cover border border-slate-200 dark:border-neutral-700"
              />
            ) : (
              <div className="h-12 w-12 rounded-full bg-neutral-200 dark:bg-neutral-800 flex items-center justify-center text-neutral-500">
                <Camera className="h-5 w-5" />
              </div>
            )}
            <div className="flex-1 min-w-0">
              <div className="font-medium">Employee Photograph (Firebase Storage)</div>
              <div className="text-[11px] text-neutral-500 truncate">
                {empPhotoFile ? empPhotoFile.name : 'Optional ID photo (JPEG/PNG/WEBP, max 5 MB)'}
              </div>
            </div>
            <label className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-neutral-700 bg-white dark:bg-[#0B132B]/90 cursor-pointer hover:bg-neutral-100 dark:hover:bg-neutral-800 shrink-0">
              <span>{empPhotoFile ? 'Change' : 'Upload Photo'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => handlePhotoFileChange(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium mb-1">Full Name</label>
              <input
                required
                value={empForm.fullName}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, fullName: e.target.value }))}
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Designation</label>
              <input
                required
                value={empForm.designation}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, designation: e.target.value }))}
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Department</label>
              <input
                value={empForm.department}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, department: e.target.value }))}
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Mobile</label>
              <MobileNumberInput
                value={empForm.mobile}
                onChange={(val) => setEmpForm((prev) => ({ ...prev, mobile: val }))}
                aria-label="Employee mobile number"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Basic Salary (₹)</label>
              <input
                type="number"
                min={1}
                value={empForm.basicSalary}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, basicSalary: Number(e.target.value) }))}
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">HRA (₹)</label>
              <input
                type="number"
                min={0}
                value={empForm.hra}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, hra: Number(e.target.value) }))}
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Allowances (₹)</label>
              <input
                type="number"
                min={0}
                value={empForm.allowances}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, allowances: Number(e.target.value) }))}
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">PF + TDS Deduction (₹)</label>
              <input
                type="number"
                min={0}
                value={empForm.pfDeduction}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, pfDeduction: Number(e.target.value) }))}
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setAddModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={savingEmp}>
              Save Employee
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(selectedSlipRun)}
        onClose={() => setSelectedSlipRun(null)}
        title={`Payroll Salary Slips — ${selectedSlipRun?.monthCode || ''}`}
        maxWidthClass="max-w-3xl"
      >
        {selectedSlipRun && (
          <div className="space-y-4 text-xs">
            <div className="mun-print-sheet p-5 sm:p-6 border-2 border-neutral-950 rounded bg-white text-neutral-950 space-y-4">
              <PrintDocumentHeader
                company={companyProfile}
                documentTitle="PAYROLL SALARY REGISTER & SLIPS"
                documentSubtitle={`Pay Period: ${selectedSlipRun.monthCode}`}
                referenceNo={selectedSlipRun.voucherNo}
                includeLogo={printSettings.includeLogo}
              />

              <table className="w-full border-collapse border border-slate-300 text-xs">
                <thead>
                  <tr className="bg-neutral-100 border-b border-slate-300 text-[11px] font-semibold">
                    <th className="py-2 px-3 text-left">Employee</th>
                    <th className="py-2 px-3 text-right">Gross Pay</th>
                    <th className="py-2 px-3 text-right">Deductions</th>
                    <th className="py-2 px-3 text-right">Net Pay</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {selectedSlipRun.slips.map((slip: any) => (
                    <tr key={slip.empId}>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-[#0B132B]">{slip.fullName}</div>
                        <div className="text-[11px] font-mono text-neutral-500">{slip.empId}</div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatCurrency(slip.gross)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatCurrency(slip.deductions)}</td>
                      <td className="py-2 px-3 text-right font-mono font-bold tabular-nums">{formatCurrency(slip.netPay)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="border border-slate-300 rounded p-3 bg-[#F4F6FA] flex flex-col sm:flex-row sm:items-center justify-between gap-2 print-avoid-break">
                <div>
                  <span className="text-neutral-500 font-semibold">Total Net Disbursement in Words: </span>
                  <span className="font-semibold text-[#0B132B]">
                    {formatAmountInWordsINR(
                      selectedSlipRun.slips.reduce((acc: number, s: any) => acc + Number(s.netPay || 0), 0)
                    )}
                  </span>
                </div>
                <div className="font-mono font-bold text-sm tabular-nums shrink-0">
                  Total Net:{' '}
                  {formatCurrency(
                    selectedSlipRun.slips.reduce((acc: number, s: any) => acc + Number(s.netPay || 0), 0)
                  )}
                </div>
              </div>

              <PrintDocumentFooter
                company={companyProfile}
                printSettings={printSettings}
                disclaimer="Confidential Payroll Disbursement Record · Internal HR & Accounts Copy."
                generatedBy={currentUser.userId}
              />
            </div>
            <div className="flex justify-end gap-2 no-print">
              <Button size="sm" variant="primary" icon={<Printer className="h-3.5 w-3.5" />} onClick={() => window.print()}>
                Print A4 Slips
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Summary Card Breakdown Modal */}
      <Modal
        isOpen={breakdownModalOpen}
        onClose={() => setBreakdownModalOpen(false)}
        title={
          breakdownFocus === 'roster'
            ? 'Active Staff Roster Breakdown'
            : breakdownFocus === 'net'
              ? 'Estimated Net Bank Payout Breakdown'
              : 'Monthly Gross Obligation Breakdown'
        }
        maxWidthClass="max-w-4xl"
      >
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F4F6FA] dark:bg-[#070D1F]">
              <div className="text-neutral-500">Active Staff</div>
              <div className="text-base font-bold font-mono tabular-nums mt-0.5">{activeEmployees.length}</div>
            </div>
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F4F6FA] dark:bg-[#070D1F]">
              <div className="text-neutral-500">Monthly Gross Obligation</div>
              <div className="text-base font-bold font-mono tabular-nums mt-0.5">{formatCurrency(monthlyGrossEstimate)}</div>
            </div>
            <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30">
              <div className="text-emerald-700 dark:text-emerald-300">Estimated Net Payout (Gross − PF/TDS)</div>
              <div className="text-base font-bold font-mono tabular-nums mt-0.5 text-emerald-700 dark:text-emerald-400">
                {formatCurrency(monthlyNetEstimate)}
              </div>
            </div>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 text-neutral-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Employee</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium text-right">Basic</th>
                  <th className="px-3 py-2 font-medium text-right">HRA</th>
                  <th className="px-3 py-2 font-medium text-right">Allow</th>
                  <th className="px-3 py-2 font-medium text-right">Gross</th>
                  <th className="px-3 py-2 font-medium text-right">PF</th>
                  <th className="px-3 py-2 font-medium text-right">TDS</th>
                  <th className="px-3 py-2 font-medium text-right">Net</th>
                  {canAdmin && <th className="px-3 py-2 font-medium text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {employees.map((emp) => {
                  const isActive = emp.status === 'Active';
                  const basic = Number(emp.basicSalary || 0);
                  const hra = Number(emp.hra || 0);
                  const allow = Number(emp.allowances || 0);
                  const pf = Number(emp.pfDeduction || 0);
                  const tds = Number(emp.tdsDeduction || 0);
                  const gross = basic + hra + allow;
                  const net = Math.max(0, gross - pf - tds);
                  return (
                    <tr key={emp.empId} className={!isActive ? 'opacity-60' : ''}>
                      <td className="px-3 py-2">
                        <div className="font-semibold text-[#0B132B] dark:text-white">{emp.fullName}</div>
                        <div className="text-[10px] font-mono text-neutral-500">{emp.empId}</div>
                      </td>
                      <td className="px-3 py-2">{emp.status}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatCurrency(basic)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatCurrency(hra)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatCurrency(allow)}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">{formatCurrency(gross)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatCurrency(pf)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatCurrency(tds)}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(net)}
                      </td>
                      {canAdmin && (
                        <td className="px-3 py-2 text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => openEditEmployee(emp)}
                          >
                            Edit Salary / Deductions
                          </Button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-[#F4F6FA] dark:bg-[#070D1F] border-t border-slate-300 dark:border-slate-700 font-bold">
                <tr>
                  <td colSpan={5} className="px-3 py-2 text-right">Active Staff Totals ({activeEmployees.length})</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{formatCurrency(monthlyGrossEstimate)}</td>
                  <td colSpan={2} className="px-3 py-2 text-right font-mono tabular-nums text-neutral-600 dark:text-neutral-300">
                    -{formatCurrency(monthlyDeductionsEstimate)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatCurrency(monthlyNetEstimate)}
                  </td>
                  {canAdmin && <td />}
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="flex justify-end">
            <Button size="sm" variant="outline" onClick={() => setBreakdownModalOpen(false)}>
              Close
            </Button>
          </div>
        </div>
      </Modal>

      {/* Admin Edit Salary / Deductions & Status Modal */}
      <Modal
        isOpen={Boolean(editingEmp)}
        onClose={() => setEditingEmp(null)}
        title={`Edit Salary / Deductions — ${editingEmp?.fullName || ''} (${editingEmp?.empId || ''})`}
      >
        {editingEmp && (() => {
          const previewGross =
            Math.max(0, Number(editEmpForm.basicSalary || 0)) +
            Math.max(0, Number(editEmpForm.hra || 0)) +
            Math.max(0, Number(editEmpForm.allowances || 0));
          const previewDed =
            Math.max(0, Number(editEmpForm.pfDeduction || 0)) +
            Math.max(0, Number(editEmpForm.tdsDeduction || 0));
          const previewNet = Math.max(0, previewGross - previewDed);
          return (
            <form onSubmit={handleSaveEditEmployee} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Employment Status</label>
                  <select
                    value={editEmpForm.status}
                    onChange={(e) =>
                      setEditEmpForm((p) => ({ ...p, status: e.target.value as EmployeePayrollDoc['status'] }))
                    }
                    className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
                  >
                    <option value="Active">Active</option>
                    <option value="On Leave">On Leave</option>
                    <option value="Inactive">Inactive</option>
                    <option value="Resigned">Resigned</option>
                    <option value="Terminated">Terminated</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Basic Salary (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editEmpForm.basicSalary}
                    onChange={(e) => setEditEmpForm((p) => ({ ...p, basicSalary: Number(e.target.value) }))}
                    className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">HRA (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editEmpForm.hra}
                    onChange={(e) => setEditEmpForm((p) => ({ ...p, hra: Number(e.target.value) }))}
                    className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Allowances (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editEmpForm.allowances}
                    onChange={(e) => setEditEmpForm((p) => ({ ...p, allowances: Number(e.target.value) }))}
                    className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">PF Deduction (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editEmpForm.pfDeduction}
                    onChange={(e) => setEditEmpForm((p) => ({ ...p, pfDeduction: Number(e.target.value) }))}
                    className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">TDS Deduction (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={editEmpForm.tdsDeduction}
                    onChange={(e) => setEditEmpForm((p) => ({ ...p, tdsDeduction: Number(e.target.value) }))}
                    className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium mb-1">Audit Note / Reason (optional)</label>
                <input
                  value={editEmpForm.statusReason}
                  onChange={(e) => setEditEmpForm((p) => ({ ...p, statusReason: e.target.value }))}
                  placeholder="e.g., Corrected monthly basic salary / PF amount"
                  className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
                />
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F4F6FA] dark:bg-[#070D1F] flex flex-wrap items-center justify-between gap-2 font-mono">
                <span>Gross: <strong>{formatCurrency(previewGross)}</strong></span>
                <span>Deductions: <strong>{formatCurrency(previewDed)}</strong></span>
                <span className="text-emerald-700 dark:text-emerald-400">Net: <strong>{formatCurrency(previewNet)}</strong></span>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setEditingEmp(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" loading={savingEditEmp}>
                  Save &amp; Recalculate Totals
                </Button>
              </div>
            </form>
          );
        })()}
      </Modal>

      {/* Attendance Correction Modal */}
      <Modal
        isOpen={Boolean(correctingAtt)}
        onClose={() => {
          setCorrectingAtt(null);
          setCorrectionReason('');
        }}
        title="Correct Attendance Status"
      >
        {correctingAtt && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleMarkAttendance(
                correctingAtt.emp,
                correctingAtt.nextStatus,
                correctionReason
              );
            }}
            className="space-y-3 text-xs"
          >
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F4F6FA] dark:bg-[#070D1F]">
              <div className="font-semibold text-[#0B132B] dark:text-white">
                {correctingAtt.emp.fullName} ({correctingAtt.emp.empId}) · {attendanceDate}
              </div>
              <div className="mt-1">
                Changing status from{' '}
                <strong className="font-mono">{correctingAtt.existing.status}</strong> →{' '}
                <strong className="font-mono text-blue-600 dark:text-blue-400">
                  {correctingAtt.nextStatus}
                </strong>
              </div>
              <div className="text-[11px] text-neutral-500 mt-1">
                This correction will be appended to the permanent attendance audit history.
              </div>
            </div>
            <div>
              <label className="block font-medium mb-1">
                Correction Reason {correctingAtt.existing.source === 'Self' ? '*' : '(optional)'}
              </label>
              <input
                required={correctingAtt.existing.source === 'Self'}
                value={correctionReason}
                onChange={(e) => setCorrectionReason(e.target.value)}
                placeholder="e.g., Marked absent by mistake; employee worked full shift"
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setCorrectingAtt(null);
                  setCorrectionReason('');
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={savingAttEmpId === correctingAtt.emp.empId}
              >
                Update &amp; Log Audit Entry
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Attendance Append-Only Audit History Modal */}
      <Modal
        isOpen={Boolean(historyAtt)}
        onClose={() => setHistoryAtt(null)}
        title={`Attendance Audit History — ${historyAtt?.empName || ''} (${historyAtt?.date || ''})`}
      >
        {historyAtt && (
          <div className="space-y-3 text-xs">
            <div className="text-neutral-500">
              Current Status: <strong className="text-[#0B132B] dark:text-white">{historyAtt.record.status}</strong>
              {historyAtt.record.markedBy ? ` · Last Marked By: ${historyAtt.record.markedBy}` : ''}
            </div>
            {Array.isArray(historyAtt.record.auditHistory) && historyAtt.record.auditHistory.length > 0 ? (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                {[...historyAtt.record.auditHistory].reverse().map((entry, idx) => (
                  <div key={`${entry.at}-${idx}`} className="p-3 bg-white dark:bg-[#070D1F]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold">
                        {entry.fromStatus ? `${entry.fromStatus} → ` : 'Marked: '}
                        {entry.toStatus}
                      </span>
                      <span className="text-[11px] font-mono text-neutral-500">
                        {entry.at ? new Date(entry.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : ''} IST
                      </span>
                    </div>
                    <div className="text-[11px] text-neutral-500 mt-0.5">
                      By: <span className="font-mono">{entry.actorUserId}</span>
                      {entry.reason ? ` · Reason: ${entry.reason}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 text-center text-neutral-500 border border-slate-200 dark:border-slate-800 rounded-lg">
                No correction entries recorded for this date yet.
              </div>
            )}
            <div className="flex justify-end">
              <Button size="sm" variant="outline" onClick={() => setHistoryAtt(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Admin Payroll Void / Reverse Modal */}
      <Modal
        isOpen={Boolean(voidTargetRun)}
        onClose={() => {
          setVoidTargetRun(null);
          setVoidReason('');
        }}
        title={`Void / Reverse Payroll Batch — ${voidTargetRun?.runId || ''}`}
      >
        {voidTargetRun && (
          <form onSubmit={handleVoidPayroll} className="space-y-3 text-xs">
            <div className="p-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 space-y-1">
              <div className="font-semibold">Balanced Accounting Reversal</div>
              <p>
                This will mark batch <strong className="font-mono">{voidTargetRun.runId}</strong> ({voidTargetRun.monthCode}) as{' '}
                <strong>Voided</strong>, create a balanced contra reversal GL voucher for{' '}
                <strong className="font-mono">{voidTargetRun.voucherNo}</strong>
                {voidTargetRun.expenseVoucherNo ? (
                  <> and reverse linked Shop Cash Salary Expense <strong className="font-mono">{voidTargetRun.expenseVoucherNo}</strong></>
                ) : null}
                .
              </p>
              <div className="font-mono">
                Gross: {formatCurrency(voidTargetRun.grossTotal)} · Deductions: {formatCurrency(voidTargetRun.totalDeductions)} · Net:{' '}
                {formatCurrency(voidTargetRun.netPayableTotal)}
              </div>
            </div>
            <div>
              <label className="block font-medium mb-1">Reason for Void / Reversal (min 3 chars) *</label>
              <input
                required
                minLength={3}
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="e.g., Incorrect salary amounts in draft/test batch"
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setVoidTargetRun(null);
                  setVoidReason('');
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={voidingRun}>
                Void &amp; Post Reversal Voucher
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Admin Double-Confirmed Permanent Delete Payroll Batch Modal */}
      <Modal
        isOpen={Boolean(deleteTargetRun)}
        onClose={() => {
          setDeleteTargetRun(null);
          setDeleteConfirmId('');
          setDeleteReason('');
          setDeleteAck(false);
        }}
        title={`Permanently Delete Payroll Batch — ${deleteTargetRun?.runId || ''}`}
      >
        {deleteTargetRun && (
          <form onSubmit={handleDeletePayroll} className="space-y-3 text-xs">
            <div className="p-3 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-900 dark:text-red-200 space-y-1">
              <div className="font-semibold">Admin-Only Permanent Deletion (With Audit Trail)</div>
              <p>
                Deleting <strong className="font-mono">{deleteTargetRun.runId}</strong> ({deleteTargetRun.monthCode}) permanently removes the batch record from the database and reverses any active linked GL voucher (<strong className="font-mono">{deleteTargetRun.voucherNo}</strong>)
                {deleteTargetRun.expenseVoucherNo ? (
                  <> and Salary Expense (<strong className="font-mono">{deleteTargetRun.expenseVoucherNo}</strong>)</>
                ) : null}
                . An immutable deletion audit log is kept.
              </p>
            </div>
            <div>
              <label className="block font-medium mb-1">
                Type exact Batch ID <strong className="font-mono">{deleteTargetRun.runId}</strong> to confirm *
              </label>
              <input
                required
                value={deleteConfirmId}
                onChange={(e) => setDeleteConfirmId(e.target.value)}
                placeholder={deleteTargetRun.runId}
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] font-mono"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Reason for Deletion (min 3 chars) *</label>
              <input
                required
                minLength={3}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="e.g., Accidental duplicate / test payroll batch cleanup"
                className="w-full h-9 px-3 border border-slate-200 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <label className="flex items-start gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={deleteAck}
                onChange={(e) => setDeleteAck(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I understand this permanently deletes payroll batch <strong>{deleteTargetRun.runId}</strong> and posts balanced reversal entries for any unreversed GL/Cash records.
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setDeleteTargetRun(null);
                  setDeleteConfirmId('');
                  setDeleteReason('');
                  setDeleteAck(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={deletingRun}
                disabled={
                  deleteConfirmId.trim() !== deleteTargetRun.runId ||
                  deleteReason.trim().length < 3 ||
                  !deleteAck
                }
                className="!bg-[#E61C24] hover:!bg-red-700 !border-[#E61C24]"
              >
                Permanently Delete Batch
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};

