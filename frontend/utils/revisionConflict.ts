import type { ErpApplicationItem } from '../modules/types';

export interface RevisionDiffEntry {
  field: string;
  before: string;
  after: string;
}

export function isRevisionConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { status?: number; statusCode?: number; code?: string; message?: string };
  if (e.status === 409 || e.statusCode === 409) {
    if (e.code === 'REVISION_CONFLICT') return true;
    const msg = String(e.message || '').toLowerCase();
    if (msg.includes('concurrency conflict') || msg.includes('revision')) return true;
  }
  if (e.code === 'REVISION_CONFLICT') return true;
  return false;
}

const fmtMoney = (v: unknown): string => {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return '₹0.00';
  return `₹${n.toFixed(2)}`;
};

export function diffApplicationSnapshot(
  prev: Partial<ErpApplicationItem> | null | undefined,
  latest: Partial<ErpApplicationItem> | null | undefined
): RevisionDiffEntry[] {
  if (!prev || !latest) return [];
  const changes: RevisionDiffEntry[] = [];

  const pushIfChanged = (field: string, before: string, after: string) => {
    if (before !== after) {
      changes.push({ field, before, after });
    }
  };

  if (prev._rev !== latest._rev) {
    pushIfChanged('Revision', String(prev._rev ?? '—'), String(latest._rev ?? '—'));
  }
  pushIfChanged('Status', String(prev.status || '—'), String(latest.status || '—'));

  const prevFin = prev.financialSummary;
  const nextFin = latest.financialSummary;
  if (prevFin || nextFin) {
    pushIfChanged('Paid Amount', fmtMoney(prevFin?.totalPaid), fmtMoney(nextFin?.totalPaid));
    pushIfChanged('Balance Due', fmtMoney(prevFin?.balanceDue), fmtMoney(nextFin?.balanceDue));
    pushIfChanged(
      'Payment Status',
      String(prevFin?.paymentStatusDisplay || prevFin?.paymentStatus || '—'),
      String(nextFin?.paymentStatusDisplay || nextFin?.paymentStatus || '—')
    );
  }

  pushIfChanged(
    'Assigned Staff',
    String(prev.assignedStaffId || 'Unassigned'),
    String(latest.assignedStaffId || 'Unassigned')
  );
  pushIfChanged(
    'Promised Date',
    String(prev.promisedPaymentDate || '—'),
    String(latest.promisedPaymentDate || '—')
  );
  pushIfChanged('Updated At', String(prev.updatedAt || '—'), String(latest.updatedAt || '—'));

  return changes;
}
