import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Loader2, ShieldCheck, Wrench } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './Button';
import {
  erpApi,
  type TombstoneChunkBackupPayload,
  type TombstoneChunkRepairPayload,
  type TombstoneQuarantineSection,
} from '../services/erpApi';
import { extractFriendlyErrorMessage } from '../services/firebase';

interface TombstoneChunkRepairModalProps {
  isOpen: boolean;
  onClose: () => void;
  warnings: TombstoneQuarantineSection[];
  onRepaired: (result: TombstoneChunkRepairPayload) => Promise<void> | void;
}

function triggerJsonDownload(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const TombstoneChunkRepairModal: React.FC<TombstoneChunkRepairModalProps> = ({
  isOpen,
  onClose,
  warnings,
  onRepaired,
}) => {
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupData, setBackupData] = useState<TombstoneChunkBackupPayload | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [repairResult, setRepairResult] = useState<TombstoneChunkRepairPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleClose = () => {
    if (backupLoading || repairing) return;
    setErrorMsg(null);
    onClose();
  };

  const handleDownloadBackup = async () => {
    setErrorMsg(null);
    setBackupLoading(true);
    try {
      const res = await erpApi.exportTombstoneChunkBackup();
      const backup = res.data;
      setBackupData(backup);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      triggerJsonDownload(`mun-tombstone-chunks-backup-${stamp}.json`, backup);
    } catch (err) {
      setErrorMsg(extractFriendlyErrorMessage(err, 'Failed to export pre-repair backup snapshot.'));
    } finally {
      setBackupLoading(false);
    }
  };

  const handleRepair = async () => {
    if (!backupData) return;
    setErrorMsg(null);
    setRepairing(true);
    try {
      const res = await erpApi.repairTombstoneChunks(true);
      setRepairResult(res.data);
      await onRepaired(res.data);
    } catch (err) {
      setErrorMsg(extractFriendlyErrorMessage(err, 'Failed to rebuild tombstone chunk metadata.'));
    } finally {
      setRepairing(false);
    }
  };

  const sectionEntries = repairResult ? Object.entries(repairResult.afterCounts) : [];

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Repair / Rebuild Tombstone Chunks"
      subtitle="Admin-only backup-first recovery for erpWorkflowAux tombstone metadata"
      size="lg"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={handleClose} disabled={backupLoading || repairing}>
            {repairResult ? 'Close' : 'Cancel'}
          </Button>
          {!repairResult && (
            <Button
              variant="primary"
              onClick={() => void handleRepair()}
              disabled={!backupData || backupLoading || repairing}
            >
              {repairing ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  Rebuilding Chunks...
                </>
              ) : (
                <>
                  <Wrench className="mr-1.5 h-4 w-4" />
                  Repair &amp; Rebuild Chunks
                </>
              )}
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4 text-sm text-neutral-700 dark:text-neutral-200">
        {warnings.length > 0 && !repairResult && (
          <div className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 p-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="space-y-1.5">
                <p className="font-semibold text-amber-900 dark:text-amber-200">
                  Quarantined tombstone section(s)
                </p>
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  Customer records and customer tombstones continue syncing normally. Rebuilding only
                  repairs normalized tombstone chunk metadata and removes stale orphan shards.
                </p>
                <ul className="space-y-1 text-xs font-mono text-amber-900 dark:text-amber-200">
                  {warnings.map((w) => (
                    <li key={`${w.manifestId}-${w.sectionKey}`}>
                      {w.sectionKey}: expected {w.expectedCount ?? 'unknown'}, reconstructed{' '}
                      {w.reconstructedCount}, recovered {w.recoveredCount} ({w.code})
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/60 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {backupData ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              )}
              <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                Step 1: Export Pre-Repair Backup JSON
              </span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleDownloadBackup()}
              disabled={backupLoading || repairing}
            >
              {backupLoading ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Exporting...
                </>
              ) : (
                <>
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                  {backupData ? 'Download Again' : 'Download Backup'}
                </>
              )}
            </Button>
          </div>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Saves the current <code>erpWorkflowAux</code> manifest, raw shard docs,{' '}
            <code>deleted_services</code>, and <code>erp_customer_tombstones</code> snapshot before
            any repair write runs.
          </p>
          {backupData && (
            <div className="rounded border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200">
              Backup downloaded ({backupData.source}): {backupData.summary.rawShardCount} shard doc(s),{' '}
              {backupData.summary.deletedServicesCount} deleted_services doc(s),{' '}
              {backupData.summary.customerTombstonesCount} customer tombstone doc(s).
            </div>
          )}
        </div>

        <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/60 p-3.5 space-y-1.5">
          <div className="flex items-center gap-2">
            {repairResult ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Wrench className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
            )}
            <span className="font-semibold text-neutral-900 dark:text-neutral-100">
              Step 2: Rebuild Tombstone Metadata Safely
            </span>
          </div>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Merges authoritative <code>deleted_services</code> docs with readable shard items,
            preserves all non-tombstone workflow sections intact, updates chunk counts atomically,
            and deletes stale orphan tombstone shards.
          </p>
        </div>

        {repairResult && (
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 space-y-2">
            <p className="font-semibold text-emerald-900 dark:text-emerald-200">
              Tombstone chunks rebuilt successfully ({repairResult.source})
            </p>
            <ul className="space-y-1 text-xs font-mono text-emerald-900 dark:text-emerald-200">
              {sectionEntries.map(([key, count]) => {
                const before = repairResult.beforeCounts[key];
                return (
                  <li key={key}>
                    {key}: before expected {before?.manifestExpected ?? 'none'} / readable{' '}
                    {before?.readableItems ?? 0} -&gt; rebuilt {count}
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-emerald-800 dark:text-emerald-300">
              Written shards: {repairResult.writtenShardIds.length} · Orphan shards removed:{' '}
              {repairResult.deletedOrphanShardIds.length}
            </p>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-800 dark:text-red-200"
          >
            {errorMsg}
          </div>
        )}
      </div>
    </Modal>
  );
};
