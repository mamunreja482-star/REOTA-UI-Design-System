import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Plus, Printer, Search, Settings2, Trash2, UserCheck } from 'lucide-react';
import {
  ErpApplicationItem,
  ErpApplicationStatus,
  ReferenceFieldDefItem,
  UserProfile,
} from '../../modules/types';
import { erpApi } from '../../services/erpApi';
import { Button } from '../../components/Button';
import { DataTable, TableColumn } from '../../components/DataTable';
import { Modal } from '../../components/Modal';
import { formatCurrency, paginateArray } from '../../services/apiClient';
import { formatDateIST } from '../../services/formatters';
import { ApplicationCreateWizard } from './ApplicationCreateWizard';
import { ApplicationProfileView } from './ApplicationProfileView';
import { useCloudSync } from '../../services/cloudSync';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import {
  deleteApplicationFromFirestore,
  subscribeApplicationsFromFirestore,
} from '../../services/erpFirestore';
import { PvcOrdersPanel } from '../../components/pvc/PvcOrdersPanel';
import { PaymentDueBadge } from '../../components/PaymentDueBadge';
import { computeSignedDue } from '../../../shared/paymentLedger';

interface ApplicationsWorkspacePageProps {
  currentUser: UserProfile;
  initialScope?: string;
  initialCustomerId?: string | null;
  initialServiceId?: string | null;
  initialSelectedAppNo?: string | null;
  initialSelectedTab?: 'overview' | 'print';
  startWizardOnOpen?: boolean;
  scopeLaunchSeq?: number;
  wizardLaunchSeq?: number;
  onScopeChange?: (scope: string) => void;
  onPendingReassignmentsChange?: (count: number) => void;
  onConsumeWizardLaunch?: () => void;
  onOpenCustomerProfile?: (customerId: string) => void;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const ALL_STATUSES: ErpApplicationStatus[] = [
  'Draft',
  'Submitted',
  'Under Review',
  'Processing',
  'Pending Customer',
  'Pending Office',
  'Approved',
  'Rejected',
  'Completed',
  'Cancelled',
  'On Hold',
  'Reopened',
];

export const ApplicationsWorkspacePage: React.FC<ApplicationsWorkspacePageProps> = ({
  currentUser,
  initialScope = 'all',
  initialCustomerId = null,
  initialServiceId = null,
  initialSelectedAppNo = null,
  initialSelectedTab = 'overview',
  startWizardOnOpen = false,
  scopeLaunchSeq = 0,
  wizardLaunchSeq = 0,
  onScopeChange,
  onPendingReassignmentsChange,
  onConsumeWizardLaunch,
  onOpenCustomerProfile,
  onShowToast,
}) => {
  const [scope, setScope] = useState<'all' | 'mine' | 'unassigned' | 'pending_docs' | 'overdue' | 'reassignments' | 'pvc_orders' | 'ref_config'>(
    (initialScope as 'all') || 'all'
  );
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  const cloudSync = useCloudSync();
  const [apiApplications, setApiApplications] = useState<ErpApplicationItem[]>([]);
  const [fsApplications, setFsApplications] = useState<ErpApplicationItem[]>([]);
  const [deletedAppNos, setDeletedAppNos] = useState<string[]>([]);
  const [reassignments, setReassignments] = useState<ErpApplicationItem['reassignments']>([]);
  const [refFields, setRefFields] = useState<ReferenceFieldDefItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [wizardOpen, setWizardOpen] = useState(startWizardOnOpen);
  const [selectedAppNo, setSelectedAppNo] = useState<string | null>(null);
  const [selectedAppTab, setSelectedAppTab] = useState<'overview' | 'print'>(initialSelectedTab);
  const [reviewingCode, setReviewingCode] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ErpApplicationItem | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deletingTarget, setDeletingTarget] = useState(false);

  const canPermanentDelete =
    currentUser.role === 'ADMIN' ||
    Boolean(currentUser.isMasterAdmin) ||
    Boolean(currentUser.permissions?.['applications.DELETE']);

  // Admin custom reference field creation
  const [newRefForm, setNewRefForm] = useState({
    fieldKey: '',
    label: '',
    uniqueScope: 'NONE' as 'NONE' | 'GLOBAL' | 'PER_SERVICE',
  });

  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;
  const onConsumeWizardLaunchRef = useRef(onConsumeWizardLaunch);
  onConsumeWizardLaunchRef.current = onConsumeWizardLaunch;
  const hasLoadedAppsRef = useRef(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (startWizardOnOpen) {
      setWizardOpen(true);
      onConsumeWizardLaunchRef.current?.();
    }
  }, [startWizardOnOpen, wizardLaunchSeq]);

  useEffect(() => {
    if (initialSelectedAppNo) {
      setSelectedAppTab(initialSelectedTab || 'overview');
      setSelectedAppNo(initialSelectedAppNo);
      onConsumeWizardLaunchRef.current?.();
    }
  }, [initialSelectedAppNo, initialSelectedTab]);

  useEffect(() => {
    if (!initialScope) return;
    if (
      ['all', 'mine', 'unassigned', 'pending_docs', 'overdue', 'reassignments', 'pvc_orders'].includes(initialScope) ||
      (initialScope === 'ref_config' && currentUser.role === 'ADMIN')
    ) {
      setScope(initialScope as typeof scope);
      setPage(1);
    }
  }, [initialScope, scopeLaunchSeq, currentUser.role]);

  useEffect(() => {
    onPendingReassignmentsChange?.(reassignments.filter((r) => r.status === 'Pending').length);
  }, [reassignments, onPendingReassignmentsChange]);

  const loadMeta = useCallback(async () => {
    try {
      const [reassRes, refRes, tombRes] = await Promise.all([
        erpApi.listReassignmentRequests(),
        erpApi.listReferenceFields(),
        erpApi.getTombstones().catch(() => null),
      ]);
      setReassignments(reassRes.data);
      setRefFields(refRes.data);
      if (tombRes?.data?.deletedApplicationNos) {
        setDeletedAppNos((prev) => Array.from(new Set([...prev, ...tombRes.data.deletedApplicationNos])));
      }
    } catch {
      // Non-fatal metadata refresh warning handled by primary data load if needed
    }
  }, []);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const loadData = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent ?? hasLoadedAppsRef.current;
    if (!silent) {
      setLoading(true);
    }
    try {
      const apiScope = ['all', 'mine', 'unassigned', 'pending_docs', 'overdue'].includes(scope)
        ? scope
        : 'all';
      const appsRes = await erpApi.listApplications({
        q: debouncedQuery || undefined,
        status: statusFilter || undefined,
        scope: apiScope,
      });
      setApiApplications(appsRes.data);
      hasLoadedAppsRef.current = true;
      if (scope === 'reassignments' || scope === 'ref_config') {
        void loadMeta();
      }
    } catch (err) {
      onShowToastRef.current('error', 'Failed to load Applications', extractFriendlyErrorMessage(err));
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [scope, debouncedQuery, statusFilter, loadMeta]);

  useEffect(() => {
    void loadData({ silent: hasLoadedAppsRef.current });
  }, [loadData]);

  const activeSessionUid =
    cloudSync.sessionUserId || currentUser.firebaseUid || currentUser.userId || null;

  useEffect(() => {
    if (!activeSessionUid) {
      setFsApplications([]);
      return;
    }
    const unsub = subscribeApplicationsFromFirestore(
      (docs) => setFsApplications(docs),
      (err) => {
        onShowToastRef.current('error', 'Cloud Applications Sync Error', extractFriendlyErrorMessage(err));
      },
      {
        role: currentUser.role,
        status: currentUser.status,
        uid: activeSessionUid,
      }
    );
    return () => unsub();
  }, [activeSessionUid, currentUser.role, currentUser.status]);

  const applications = useMemo(() => {
    const deletedSet = new Set(deletedAppNos);
    const byId = new Map<string, ErpApplicationItem>();

    for (const a of fsApplications) {
      if (deletedSet.has(a.applicationNo) || a.archivedAt) continue;
      byId.set(a.applicationNo, a);
    }
    for (const a of apiApplications) {
      if (deletedSet.has(a.applicationNo) || a.archivedAt) continue;
      const fsMatch = byId.get(a.applicationNo);
      if (!fsMatch) {
        byId.set(a.applicationNo, a);
        continue;
      }
      const fsTs = Date.parse(fsMatch.updatedAt || fsMatch.createdAt || '') || 0;
      const apiTs = Date.parse(a.updatedAt || a.createdAt || '') || 0;
      byId.set(a.applicationNo, fsTs > apiTs ? fsMatch : a);
    }

    const q = query.trim().toLowerCase();
    return Array.from(byId.values())
      .filter((a) => {
        if (scope === 'mine' && a.assignedStaffId !== currentUser.userId) return false;
        if (scope === 'unassigned' && a.assignedStaffId) return false;
        if (scope === 'pending_docs' && a.checklistSummary.missingCount === 0 && a.checklistSummary.pendingVerification === 0) return false;
        if (scope === 'overdue' && a.slaStatus.badge !== 'danger') return false;
        if (statusFilter && a.status !== statusFilter) return false;
        if (q) {
          const hay = [
            a.applicationNo,
            a.customerId,
            a.customerSnapshot?.fullName || '',
            a.customerSnapshot?.mobile || '',
            a.customerSnapshot?.village || '',
            a.serviceSnapshot?.name || '',
            ...(a.references || []).map((r) => r.value),
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }, [apiApplications, fsApplications, deletedAppNos, scope, statusFilter, query, currentUser.userId]);

  const paginated = useMemo(() => paginateArray(applications, page, 8), [applications, page]);

  const handleConfirmQueuePermanentDelete = async () => {
    if (!deleteTarget || deletingTarget) return;
    setDeletingTarget(true);
    const target = deleteTarget;
    try {
      let cleanedText = '';
      try {
        const res = await erpApi.deleteApplication(target.applicationNo, deleteReason);
        const c = res.data?.cleaned;
        if (c) {
          const parts: string[] = [];
          if (c.invoices) parts.push(`${c.invoices} invoice ref(s)`);
          if (c.receipts) parts.push(`${c.receipts} MCR receipt(s)`);
          if (c.payments) parts.push(`${c.payments} ledger entry(s)`);
          if (c.pvcOrders) parts.push(`${c.pvcOrders} PVC order(s)`);
          if (parts.length > 0) cleanedText = `Cleaned ${parts.join(', ')}.`;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (!(msg.includes('not found') || msg.includes('404'))) throw err;
      }

      setDeletedAppNos((prev) => Array.from(new Set([...prev, target.applicationNo])));
      setApiApplications((prev) => prev.filter((a) => a.applicationNo !== target.applicationNo));
      setFsApplications((prev) => prev.filter((a) => a.applicationNo !== target.applicationNo));
      await deleteApplicationFromFirestore(target.applicationNo);

      window.dispatchEvent(new CustomEvent('mun:applications-changed'));
      window.dispatchEvent(new CustomEvent('mun:payments-changed'));
      window.dispatchEvent(new CustomEvent('mun:customers-changed'));

      onShowToast(
        'success',
        'Application Permanently Deleted',
        `${target.applicationNo} (${target.customerSnapshot?.fullName || target.customerId}) removed.${cleanedText ? ` ${cleanedText}` : ''}`
      );
      setDeleteTarget(null);
      setDeleteReason('');
      await loadData();
    } catch (err) {
      onShowToast('error', 'Permanent Delete Blocked', extractFriendlyErrorMessage(err));
    } finally {
      setDeletingTarget(false);
    }
  };

  if (wizardOpen) {
    return (
      <ApplicationCreateWizard
        currentUser={currentUser}
        initialCustomerId={initialCustomerId}
        initialServiceId={initialServiceId}
        onCancel={() => setWizardOpen(false)}
        onCreated={(app) => {
          setWizardOpen(false);
          setSelectedAppTab('overview');
          setSelectedAppNo(app.applicationNo);
          loadData();
        }}
        onShowToast={onShowToast}
      />
    );
  }

  const columns: TableColumn<ErpApplicationItem>[] = [
    {
      key: 'applicationNo',
      header: 'Application ID',
      render: (r) => (
        <div>
          <div className="font-mono text-xs font-semibold text-[#0B132B] dark:text-white">
            {r.applicationNo}
          </div>
          <div className="font-mono text-[11px] text-neutral-500">
            SLA: {r.slaStatus.label}
          </div>
        </div>
      ),
    },
    {
      key: 'customer',
      header: 'Customer & Service',
      render: (r) => (
        <div>
          <div className="font-medium text-[#0B132B] dark:text-white">
            {onOpenCustomerProfile && r.customerId ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenCustomerProfile(r.customerId);
                }}
                className="text-left hover:text-[#0D2A6C] dark:hover:text-blue-400 hover:underline cursor-pointer"
                title="Open Customer 360° Profile"
              >
                {r.customerSnapshot.fullName}{' '}
                <span className="font-mono text-xs text-[#0D2A6C] dark:text-blue-400">
                  ({r.customerId})
                </span>
              </button>
            ) : (
              <>
                {r.customerSnapshot.fullName} ({r.customerId})
              </>
            )}
          </div>
          <div className="text-xs text-neutral-500">
            {r.serviceSnapshot.name} · v{r.serviceSnapshot.appliedFormVersion}
            {(r.serviceSnapshot.serviceItems?.length ?? 0) > 1
              ? ` · ${r.serviceSnapshot.serviceItems!.length} services`
              : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'assigned',
      header: 'Staff / Counter',
      render: (r) => (
        <div className="text-xs">
          <div className="font-mono">{r.assignedStaffId || 'Unassigned'}</div>
          <div className="text-neutral-500">{r.assignedCounterCode || '-'}</div>
        </div>
      ),
    },
    {
      key: 'checklist',
      header: 'Docs & Refs',
      render: (r) => (
        <div className="text-xs font-mono">
          <div>
            Docs: {r.checklistSummary.verifiedDocuments}V / {r.checklistSummary.uploadedDocuments}U
          </div>
          {r.references.length > 0 && (
            <div className="text-[11px] text-neutral-500">
              {r.references[0].label}: {r.references[0].value}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status & Due',
      render: (r) => {
        const fee = Number(
          r.financialSummary?.netPayable ??
            r.netPayable ??
            r.financialSummary?.grossBillAmount ??
            r.grossBillAmount ??
            r.financialSummary?.serviceCharge ??
            0
        );
        const paid = Number(
          r.financialSummary?.netCollected ??
            r.paidAmount ??
            r.financialSummary?.totalPaid ??
            0
        );
        const isCancelledOrRejected = r.status === 'Cancelled' || r.status === 'Rejected';
        const signed = computeSignedDue(fee, paid);
        const dueAmount = isCancelledOrRejected
          ? 0
          : typeof r.financialSummary?.dueAmount === 'number' &&
              Number.isFinite(r.financialSummary.dueAmount) &&
              r.financialSummary.dueAmount === signed.dueAmount
            ? r.financialSummary.dueAmount
            : signed.dueAmount;
        return (
          <div className="text-xs space-y-1">
            <div className="font-semibold">{r.status}</div>
            <div className="font-mono text-neutral-500">{formatDateIST(r.expectedCompletionDate)}</div>
            <div>
              <PaymentDueBadge
                dueAmount={dueAmount}
                testId={`status-due-badge-${r.applicationNo}`}
              />
            </div>
          </div>
        );
      },
    },
    {
      key: 'finance',
      header: 'Paid / Fee',
      align: 'right',
      render: (r) => {
        const fee = Number(
          r.financialSummary?.netPayable ??
            r.netPayable ??
            r.financialSummary?.grossBillAmount ??
            r.grossBillAmount ??
            r.financialSummary?.serviceCharge ??
            0
        );
        const paid = Number(
          r.financialSummary?.netCollected ??
            r.paidAmount ??
            r.financialSummary?.totalPaid ??
            0
        );
        const isCancelledOrRejected = r.status === 'Cancelled' || r.status === 'Rejected';
        const dueAmount = isCancelledOrRejected ? 0 : computeSignedDue(fee, paid).dueAmount;
        return (
          <div className="text-right font-mono text-xs tabular-nums space-y-1">
            <div className="font-semibold">{formatCurrency(paid)}</div>
            <div className="text-neutral-500">of {formatCurrency(fee)}</div>
            <div className="flex justify-end">
              <PaymentDueBadge
                dueAmount={dueAmount}
                testId={`paid-fee-due-badge-${r.applicationNo}`}
              />
            </div>
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) => {
        const hasConfirmedPaid = Number(r.financialSummary?.netCollected ?? 0) > 0;
        return (
          <div className="flex items-center justify-end gap-1.5">
            <Button
              size="sm"
              variant="outline"
              icon={<Printer className="h-3 w-3" />}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedAppTab('print');
                setSelectedAppNo(r.applicationNo);
              }}
            >
              View / Print Bill
            </Button>
            {canPermanentDelete && (
              <Button
                size="sm"
                variant="danger"
                icon={<Trash2 className="h-3 w-3" />}
                disabled={hasConfirmedPaid}
                title={
                  hasConfirmedPaid
                    ? 'Cannot permanently delete: confirmed non-zero payments exist. Archive or void payments first.'
                    : `Permanently delete ${r.applicationNo} and any zero/unpaid/unconfirmed bills & receipts`
                }
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleteReason('');
                  setDeleteTarget(r);
                }}
              >
                Delete
              </Button>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h2 className="text-xl font-bold text-[#0B132B] dark:text-white">
          Applications Management Hub
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-200 dark:border-neutral-700 overflow-hidden bg-[#F4F6FA] dark:bg-[#070D1F]">
            <button
              type="button"
              onClick={() => {
                setScope('all');
                onScopeChange?.('all');
              }}
              className={`px-3 h-8 text-xs font-medium cursor-pointer ${
                scope !== 'pvc_orders'
                  ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C]'
                  : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
              }`}
            >
              Applications
            </button>
            <button
              type="button"
              onClick={() => {
                setScope('pvc_orders');
                onScopeChange?.('pvc_orders');
              }}
              className={`px-3 h-8 text-xs font-medium border-l border-slate-200 dark:border-neutral-700 cursor-pointer ${
                scope === 'pvc_orders'
                  ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C]'
                  : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
              }`}
            >
              PVC Orders
            </button>
          </div>
          <Button
            size="sm"
            variant="primary"
            onClick={() => setWizardOpen(true)}
            icon={<Plus className="h-3.5 w-3.5" />}
          >
            New Application
          </Button>
        </div>
      </div>

      {scope === 'pvc_orders' ? (
        <PvcOrdersPanel
          currentUser={currentUser}
          onOpenParentApplication={(appNo) => {
            setSelectedAppTab('overview');
            setSelectedAppNo(appNo);
          }}
          onShowToast={onShowToast}
        />
      ) : scope === 'reassignments' ? (
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-neutral-100 dark:divide-neutral-800 text-xs">
          {reassignments.length === 0 ? (
            <div className="p-6 text-neutral-500">No reassignment requests recorded.</div>
          ) : (
            reassignments.map((r) => (
              <div key={r.requestCode} className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono font-bold">{r.requestCode} · {r.applicationNo}</div>
                  <div>
                    Requested by {r.requestedBy} → Proposed: {r.proposedStaffId || 'Queue'} ({r.proposedCounterCode || '-'})
                  </div>
                  <div className="text-neutral-500">Reason: {r.reason} · Status: {r.status}</div>
                </div>
                {r.status === 'Pending' && (currentUser.role === 'ADMIN' || currentUser.role === 'MANAGER') && (
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={reviewingCode === r.requestCode}
                      disabled={Boolean(reviewingCode)}
                      icon={<UserCheck className="h-3.5 w-3.5" />}
                      onClick={async () => {
                        setReviewingCode(r.requestCode);
                        try {
                          await erpApi.reviewReassignment(r.requestCode, 'Approved', 'Approved by supervisor');
                          onShowToast('success', 'Reassignment Approved', r.requestCode);
                          loadData();
                        } catch (err) {
                          onShowToast('error', 'Approval Failed', extractFriendlyErrorMessage(err));
                        } finally {
                          setReviewingCode(null);
                        }
                      }}
                    >
                      Approve
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      loading={reviewingCode === r.requestCode}
                      disabled={Boolean(reviewingCode)}
                      onClick={async () => {
                        setReviewingCode(r.requestCode);
                        try {
                          await erpApi.reviewReassignment(r.requestCode, 'Rejected', 'Rejected by supervisor');
                          onShowToast('info', 'Reassignment Rejected', r.requestCode);
                          loadData();
                        } catch (err) {
                          onShowToast('error', 'Rejection Failed', extractFriendlyErrorMessage(err));
                        } finally {
                          setReviewingCode(null);
                        }
                      }}
                    >
                      Reject
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      ) : scope === 'ref_config' && currentUser.role === 'ADMIN' ? (
        <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4 text-xs">
          <div className="font-semibold text-sm flex items-center gap-2">
            <Settings2 className="h-4 w-4" />
            Dynamic Reference Number Configuration (7 Defaults + Admin Custom Fields)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              value={newRefForm.fieldKey}
              onChange={(e) => setNewRefForm({ ...newRefForm, fieldKey: e.target.value })}
              placeholder="Field key (e.g. portal_arn)"
              className="h-9 px-3 border rounded font-mono bg-white dark:bg-[#070D1F]"
            />
            <input
              value={newRefForm.label}
              onChange={(e) => setNewRefForm({ ...newRefForm, label: e.target.value })}
              placeholder="Display Label (e.g. Portal ARN)"
              className="h-9 px-3 border rounded bg-white dark:bg-[#070D1F]"
            />
            <select
              value={newRefForm.uniqueScope}
              onChange={(e) => setNewRefForm({ ...newRefForm, uniqueScope: e.target.value as typeof newRefForm.uniqueScope })}
              className="h-9 px-2 border rounded bg-white dark:bg-[#070D1F]"
            >
              <option value="NONE">Uniqueness: None</option>
              <option value="PER_SERVICE">Uniqueness: Per Service</option>
              <option value="GLOBAL">Uniqueness: Global</option>
            </select>
            <Button
              size="sm"
              variant="primary"
              onClick={async () => {
                try {
                  await erpApi.createReferenceField(newRefForm);
                  const { saveRuntimeSnapshotNow } = await import('../../services/runtimeSync');
                  await saveRuntimeSnapshotNow().catch(() => false);
                  setNewRefForm({ fieldKey: '', label: '', uniqueScope: 'NONE' });
                  await loadData();
                  onShowToast('success', 'Reference Field Saved', 'Custom reference field persisted.');
                } catch (err) {
                  console.error('[ApplicationsWorkspace] Failed saving reference field:', err);
                  onShowToast('error', 'Save Failed', extractFriendlyErrorMessage(err));
                }
              }}
            >
              Add Custom Field
            </Button>
          </div>
          <div className="divide-y divide-neutral-100 dark:divide-neutral-800 border rounded">
            {refFields.map((rf) => (
              <div key={rf.id} className="p-3 flex items-center justify-between">
                <div>
                  <span className="font-semibold">{rf.label}</span>
                  <span className="ml-2 font-mono text-neutral-500">({rf.fieldKey} · Scope: {rf.uniqueScope})</span>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    try {
                      await erpApi.updateReferenceField(rf.id, { enabled: !rf.enabled });
                      const { saveRuntimeSnapshotNow } = await import('../../services/runtimeSync');
                      await saveRuntimeSnapshotNow().catch(() => false);
                      await loadData();
                      onShowToast('success', 'Reference Field Updated', `${rf.label} ${!rf.enabled ? 'enabled' : 'disabled'}.`);
                    } catch (err) {
                      console.error('[ApplicationsWorkspace] Failed updating reference field:', err);
                      onShowToast('error', 'Update Failed', extractFriendlyErrorMessage(err));
                    }
                  }}
                >
                  {rf.enabled ? 'Enabled (Disable)' : 'Disabled (Enable)'}
                </Button>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Search MCA ID, Customer, Mobile, Village, Reference #..."
                className="w-full h-9 pl-8 pr-3 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="h-9 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
            >
              <option value="">All 12 Statuses</option>
              {ALL_STATUSES.map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
          </div>

          <div className="bg-white dark:bg-[#0B132B]/90 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <DataTable
              columns={columns}
              data={paginated.items}
              rowKey={(r) => r.applicationNo}
              loading={loading}
              pagination={paginated.pagination}
              onPageChange={setPage}
              onRowClick={(r) => {
                setSelectedAppTab('overview');
                setSelectedAppNo(r.applicationNo);
              }}
            />
          </div>
        </>
      )}

      {selectedAppNo && (
        <ApplicationProfileView
          applicationNo={selectedAppNo}
          currentUser={currentUser}
          initialTab={selectedAppTab}
          onClose={() => setSelectedAppNo(null)}
          onOpenCustomerProfile={(cid) => {
            setSelectedAppNo(null);
            onOpenCustomerProfile?.(cid);
          }}
          onUpdated={loadData}
          onShowToast={onShowToast}
        />
      )}

      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => {
          if (!deletingTarget) {
            setDeleteTarget(null);
            setDeleteReason('');
          }
        }}
        title="Permanently Delete Application"
        subtitle={deleteTarget ? `${deleteTarget.applicationNo} · ${deleteTarget.status}` : ''}
        size="md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={deletingTarget}
              onClick={() => {
                setDeleteTarget(null);
                setDeleteReason('');
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={deletingTarget}
              icon={<Trash2 className="h-3.5 w-3.5" />}
              onClick={() => void handleConfirmQueuePermanentDelete()}
            >
              Delete Permanently
            </Button>
          </div>
        }
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg border border-[#E61C24]/25 dark:border-red-900/60 bg-[#E61C24]/70 dark:bg-red-950/30 p-3 flex items-start gap-2.5 text-red-900 dark:text-red-200">
              <AlertTriangle className="h-4 w-4 text-[#E61C24] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">
                  This permanently erases {deleteTarget.applicationNo} and clears active duplicate warnings.
                </div>
                <p className="text-[11px] opacity-90">
                  Any linked ₹0.00 / unpaid / voided service invoice (MCI), unconfirmed or zero payment receipt (MCR), draft/queue entry, and linked unpaid PVC/reward records will also be permanently deleted and customer totals recalculated.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-[#F4F6FA] dark:bg-[#070D1F] p-3">
              <div>
                <div className="text-[11px] text-neutral-500">Customer</div>
                <div className="font-semibold text-[#0B132B] dark:text-white">
                  {deleteTarget.customerSnapshot?.fullName || deleteTarget.customerId}
                </div>
                <div className="font-mono text-[11px] text-neutral-500">{deleteTarget.customerId}</div>
              </div>
              <div>
                <div className="text-[11px] text-neutral-500">Service &amp; Fee</div>
                <div className="font-semibold text-[#0B132B] dark:text-white truncate">
                  {deleteTarget.serviceSnapshot?.name}
                </div>
                <div className="font-mono text-[11px] text-neutral-500">
                  Collected: {formatCurrency(deleteTarget.financialSummary?.netCollected ?? 0)} of{' '}
                  {formatCurrency(deleteTarget.financialSummary?.serviceCharge ?? 0)}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                Deletion Reason (Audit Log)
              </label>
              <input
                type="text"
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="e.g., Duplicate draft / ₹0.00 unconfirmed test application cleanup"
                maxLength={250}
                className="w-full h-9 px-3 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-neutral-700 rounded-md"
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
