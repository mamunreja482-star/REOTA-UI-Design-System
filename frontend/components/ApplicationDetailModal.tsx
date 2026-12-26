import React from 'react';
import { Printer } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';
import { StatusText } from './StatusText';
import { ApplicationRecord } from '../modules/types';
import { formatCurrency } from '../services/apiClient';
import { formatIndianMobile } from '../services/formatters';

interface ApplicationDetailModalProps {
  application: ApplicationRecord | null;
  onClose: () => void;
  onUpdateStatus: (id: number, status: ApplicationRecord['status']) => Promise<boolean | void> | void;
  onOpenApplicationBill?: (appNo: string) => void;
}

export const ApplicationDetailModal: React.FC<ApplicationDetailModalProps> = ({
  application,
  onClose,
  onUpdateStatus,
  onOpenApplicationBill,
}) => {
  const [updatingStatus, setUpdatingStatus] = React.useState<'Completed' | 'Processing' | null>(null);

  if (!application) return null;

  const balanceDue =
    typeof application.balanceDue === 'number'
      ? Math.max(0, application.balanceDue)
      : Math.max(0, application.feeAmount - application.paidAmount);

  return (
    <Modal
      isOpen={Boolean(application)}
      onClose={onClose}
      title={application.applicationNo}
      subtitle={`${application.serviceName} · Submitted ${application.submittedAt}`}
      size="md"
      footer={
        <div className="flex flex-wrap items-center justify-between w-full gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {onOpenApplicationBill && (
              <Button
                variant="primary"
                size="sm"
                icon={<Printer className="h-3.5 w-3.5" />}
                onClick={() => {
                  const appNo = application.applicationNo;
                  onClose();
                  onOpenApplicationBill(appNo);
                }}
              >
                View / Print Bill
              </Button>
            )}
            {application.status !== 'Completed' && (
              <Button
                variant="secondary"
                size="sm"
                loading={updatingStatus === 'Completed'}
                disabled={Boolean(updatingStatus)}
                onClick={async () => {
                  setUpdatingStatus('Completed');
                  try {
                    const result = await onUpdateStatus(application.id, 'Completed');
                    if (result !== false) onClose();
                  } finally {
                    setUpdatingStatus(null);
                  }
                }}
              >
                Mark Completed
              </Button>
            )}
            {application.status === 'Pending' && (
              <Button
                variant="outline"
                size="sm"
                loading={updatingStatus === 'Processing'}
                disabled={Boolean(updatingStatus)}
                onClick={async () => {
                  setUpdatingStatus('Processing');
                  try {
                    const result = await onUpdateStatus(application.id, 'Processing');
                    if (result !== false) onClose();
                  } finally {
                    setUpdatingStatus(null);
                  }
                }}
              >
                Move to Processing
              </Button>
            )}
          </div>
          <Button variant="outline" size="sm" disabled={Boolean(updatingStatus)} onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Current Status</span>
          <StatusText status={application.status} />
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Customer</dt>
            <dd className="font-medium text-[#0B132B] dark:text-slate-100 mt-0.5">{application.customerName}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Contact Phone</dt>
            <dd className="font-mono text-xs text-slate-800 dark:text-slate-200 mt-1">
              {application.customerPhone ? formatIndianMobile(application.customerPhone) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Category</dt>
            <dd className="text-[#0B132B] dark:text-slate-200 mt-0.5">{application.category}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Assigned Staff</dt>
            <dd className="text-[#0B132B] dark:text-slate-200 mt-0.5">{application.assignedTo}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Due Date</dt>
            <dd className="font-mono text-xs text-slate-800 dark:text-slate-200 mt-1">{application.dueDate}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">Total Fee / Paid</dt>
            <dd className="font-mono tabular-nums text-[#0B132B] dark:text-slate-100 mt-0.5">
              {formatCurrency(application.feeAmount)} · Paid {formatCurrency(application.paidAmount)}
            </dd>
          </div>
        </dl>

        <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800 text-sm">
          <span className="text-slate-600 dark:text-slate-400">Balance Due</span>
          <span
            className={`font-mono font-semibold tabular-nums ${
              balanceDue > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {formatCurrency(balanceDue)}
          </span>
        </div>

        {application.notes && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Operational Notes</p>
            <p className="text-sm text-slate-700 dark:text-slate-300">{application.notes}</p>
          </div>
        )}
      </div>
    </Modal>
  );
};
