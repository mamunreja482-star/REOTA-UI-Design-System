import React, { useCallback, useEffect, useState } from 'react';
import { History, Plus, RefreshCw, Save, Trash2, Zap } from 'lucide-react';
import { Button } from '../../components/Button';
import {
  WbsedclChargeSlabItem,
  wbsedclApi,
  estimateWbsedclFeeBreakdown,
} from '../../services/wbsedclApi';
import {
  WBSEDCL_SERVICE_ID,
  type WbsedclSlabConfigVersion,
} from '../../../shared/wbsedclConfig';
import { formatCurrency } from '../../services/apiClient';
import { extractFriendlyErrorMessage } from '../../services/firebase';

interface WbsedclSlabSettingsPanelProps {
  isAdmin: boolean;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, desc?: string) => void;
}

export const WbsedclSlabSettingsPanel: React.FC<WbsedclSlabSettingsPanelProps> = ({
  isAdmin,
  onShowToast,
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [currentVersion, setCurrentVersion] = useState(1);
  const [effectiveDate, setEffectiveDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [formVersion, setFormVersion] = useState(1);
  const [slabs, setSlabs] = useState<WbsedclChargeSlabItem[]>([]);
  const [stepAmount, setStepAmount] = useState('1000');
  const [chargePerStep, setChargePerStep] = useState('10');
  const [receiptCharge, setReceiptCharge] = useState('5');
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState<WbsedclSlabConfigVersion[]>([]);
  const [testAmount, setTestAmount] = useState('12500');

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await wbsedclApi.getConfig();
      const d = res.data;
      setCurrentVersion(d.config.currentVersion);
      setEffectiveDate(d.config.effectiveDate);
      setFormVersion(d.formVersion);
      setSlabs(d.config.slabs.map((s) => ({ ...s })));
      setStepAmount(String(d.config.overflowRule.stepAmount));
      setChargePerStep(String(d.config.overflowRule.chargePerStep));
      setReceiptCharge(String(d.config.receiptCharge));
      setHistory(d.history || []);
    } catch (err) {
      onShowToast('error', 'Failed to load WBSEDCL slab config', extractFriendlyErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const updateSlabField = (
    idx: number,
    key: 'fromAmount' | 'toAmount' | 'charge' | 'status',
    value: string
  ) => {
    setSlabs((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        if (key === 'status') {
          return { ...row, status: value === 'inactive' ? 'inactive' : 'active' };
        }
        return { ...row, [key]: Number(value) };
      })
    );
  };

  const addSlabRow = () => {
    const last = slabs[slabs.length - 1];
    const nextFrom = last ? Math.floor(last.toAmount) + 1 : 0;
    const nextTo = nextFrom + 1000;
    const nextCharge = last ? last.charge + 10 : 10;
    const now = new Date().toISOString();
    let suffix = slabs.length + 1;
    while (slabs.some((s) => s.slabId === `SLAB-${suffix}`)) suffix += 1;
    setSlabs((prev) => [
      ...prev,
      {
        slabId: `SLAB-${suffix}`,
        fromAmount: nextFrom,
        toAmount: nextTo,
        charge: nextCharge,
        status: 'active',
        version: currentVersion + 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: 'ADMIN',
      },
    ]);
  };

  const removeSlabRow = (idx: number) => {
    setSlabs((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, status: 'inactive' } : row))
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    const stepNum = Number(stepAmount);
    const chgNum = Number(chargePerStep);
    const rcptNum = Number(receiptCharge);
    if (!Number.isFinite(stepNum) || stepNum <= 0) {
      onShowToast('error', 'Invalid overflow step', 'Overflow step amount must be greater than 0.');
      return;
    }
    if (!Number.isFinite(chgNum) || chgNum < 0) {
      onShowToast('error', 'Invalid overflow charge', 'Overflow charge must be 0 or higher.');
      return;
    }
    if (!Number.isFinite(rcptNum) || rcptNum < 0) {
      onShowToast('error', 'Invalid receipt charge', 'Receipt charge must be 0 or higher.');
      return;
    }
    setSaving(true);
    try {
      const res = await wbsedclApi.updateConfig({
        slabs,
        overflowRule: {
          stepAmount: Math.round(stepNum),
          chargePerStep: chgNum,
          description: `₹${chgNum} per ₹${Math.round(stepNum).toLocaleString('en-IN')} or part thereof above highest active slab`,
        },
        receiptCharge: rcptNum,
        effectiveDate,
        reason: reason.trim() || `Updated WBSEDCL slabs from Master Settings`,
      });
      const d = res.data;
      setCurrentVersion(d.config.currentVersion);
      setEffectiveDate(d.config.effectiveDate);
      setSlabs(d.config.slabs.map((s) => ({ ...s })));
      setHistory(d.history || []);
      setReason('');
      onShowToast(
        'success',
        `Saved WBSEDCL Slab Config v${d.config.currentVersion}`,
        `Effective ${d.config.effectiveDate}. Past submitted receipts remain locked.`
      );
    } catch (err) {
      onShowToast('error', 'Save failed', extractFriendlyErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const previewBreakdown = estimateWbsedclFeeBreakdown(slabs, Number(testAmount) || 0, {
    overflowRule: {
      stepAmount: Number(stepAmount) || 1000,
      chargePerStep: Number(chargePerStep) || 10,
    },
    receiptCharge: Number(receiptCharge) || 0,
    currentVersion,
    effectiveDate,
  });

  if (loading) {
    return (
      <div className="p-6 text-xs text-neutral-500">
        Loading WBSEDCL slab configuration from Master Settings...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 dark:border-neutral-800 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-amber-500" />
            <h3 className="text-base font-bold text-[#0B132B] dark:text-white">
              WBSEDCL Bill Payment Slab Rules &amp; Overflow
            </h3>
          </div>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Service <span className="font-mono font-semibold">{WBSEDCL_SERVICE_ID}</span> (Form v{formVersion}) · Active Config{' '}
            <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-100">v{currentVersion}</span>{' '}
            · Effective <span className="font-mono">{effectiveDate}</span>. Submitted application receipts are permanently locked against future edits.
          </p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={loadConfig}>
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </Button>
      </div>

      <form onSubmit={handleSave} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block font-medium mb-1">Effective Date</label>
            <input
              type="date"
              disabled={!isAdmin}
              value={effectiveDate}
              onChange={(e) => setEffectiveDate(e.target.value)}
              className="w-full h-9 px-2.5 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block font-medium mb-1">Overflow Step (₹)</label>
            <input
              type="number"
              min={1}
              step={1}
              disabled={!isAdmin}
              value={stepAmount}
              onChange={(e) => setStepAmount(e.target.value)}
              className="w-full h-9 px-2.5 font-mono border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block font-medium mb-1">Overflow Charge / Step (₹)</label>
            <input
              type="number"
              min={0}
              step="0.01"
              disabled={!isAdmin}
              value={chargePerStep}
              onChange={(e) => setChargePerStep(e.target.value)}
              className="w-full h-9 px-2.5 font-mono border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block font-medium mb-1">Receipt Charge (₹)</label>
            <input
              type="number"
              min={0}
              step="0.01"
              disabled={!isAdmin}
              value={receiptCharge}
              onChange={(e) => setReceiptCharge(e.target.value)}
              className="w-full h-9 px-2.5 font-mono border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F] disabled:opacity-60"
            />
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-3 py-2 bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-[#0B132B] dark:text-white">
              Active &amp; Inactive Charge Slabs ({slabs.length})
            </span>
            {isAdmin && (
              <Button type="button" variant="secondary" size="sm" onClick={addSlabRow}>
                <Plus className="w-3.5 h-3.5" />
                Add Slab
              </Button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-neutral-50 dark:bg-neutral-900/60 text-neutral-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Slab ID</th>
                  <th className="px-3 py-2 font-medium">From (₹)</th>
                  <th className="px-3 py-2 font-medium">To (₹)</th>
                  <th className="px-3 py-2 font-medium">Service Charge (₹)</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  {isAdmin && <th className="px-3 py-2 font-medium text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {slabs.map((slab, idx) => (
                  <tr key={`${slab.slabId}-${idx}`}>
                    <td className="px-3 py-2 font-mono font-semibold">{slab.slabId}</td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min={0}
                        disabled={!isAdmin}
                        value={slab.fromAmount}
                        onChange={(e) => updateSlabField(idx, 'fromAmount', e.target.value)}
                        className="w-24 h-8 px-2 font-mono border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min={0}
                        disabled={!isAdmin}
                        value={slab.toAmount}
                        onChange={(e) => updateSlabField(idx, 'toAmount', e.target.value)}
                        className="w-24 h-8 px-2 font-mono border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        disabled={!isAdmin}
                        value={slab.charge}
                        onChange={(e) => updateSlabField(idx, 'charge', e.target.value)}
                        className="w-24 h-8 px-2 font-mono border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <select
                        disabled={!isAdmin}
                        value={slab.status}
                        onChange={(e) => updateSlabField(idx, 'status', e.target.value)}
                        className="h-8 px-2 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
                      >
                        <option value="active">Active</option>
                        <option value="inactive">Inactive</option>
                      </select>
                    </td>
                    {isAdmin && (
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => removeSlabRow(idx)}
                          className="text-neutral-500 hover:text-red-600 cursor-pointer p-1"
                          title="Mark slab inactive"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 text-xs flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="font-semibold text-amber-900 dark:text-amber-300">Overflow Rule:</span>{' '}
            <span>
              ₹{chargePerStep || '10'} per ₹{Number(stepAmount || 1000).toLocaleString('en-IN')} or part thereof above highest active slab.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-neutral-500">Test Bill ₹</span>
            <input
              type="number"
              min={0}
              value={testAmount}
              onChange={(e) => setTestAmount(e.target.value)}
              className="w-24 h-7 px-2 font-mono border border-amber-300 dark:border-amber-800 rounded bg-white dark:bg-[#070D1F]"
            />
            <span className="font-mono font-semibold">
              Svc {formatCurrency(previewBreakdown.serviceCharge)} + Rcpt {formatCurrency(previewBreakdown.receiptCharge)} = Net {formatCurrency(previewBreakdown.netPayable)}
            </span>
          </div>
        </div>

        {isAdmin && (
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
            <div className="flex-1 text-xs">
              <label className="block font-medium mb-1">Change Reason (recorded in Version History)</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Updated WBSEDCL overflow rule for FY 2026-27"
                className="w-full h-9 px-3 border border-slate-300 dark:border-neutral-700 rounded bg-white dark:bg-[#070D1F]"
              />
            </div>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving Version...' : `Save as Version v${currentVersion + 1}`}
            </Button>
          </div>
        )}
      </form>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-3 py-2 bg-[#F4F6FA] dark:bg-[#070D1F] border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
          <History className="w-3.5 h-3.5 text-neutral-500" />
          <span className="text-xs font-semibold text-[#0B132B] dark:text-white">
            Immutable Version &amp; Effective-Date History ({history.length})
          </span>
        </div>
        <div className="overflow-x-auto max-h-64 overflow-y-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-neutral-50 dark:bg-neutral-900/60 text-neutral-500">
              <tr>
                <th className="px-3 py-2 font-medium">Version</th>
                <th className="px-3 py-2 font-medium">Effective Date</th>
                <th className="px-3 py-2 font-medium">Slabs</th>
                <th className="px-3 py-2 font-medium">Overflow Rule</th>
                <th className="px-3 py-2 font-medium">Rcpt</th>
                <th className="px-3 py-2 font-medium">Reason</th>
                <th className="px-3 py-2 font-medium">Changed By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {history.map((h) => (
                <tr key={`hist-${h.version}-${h.changedAt}`}>
                  <td className="px-3 py-2 font-mono font-semibold">v{h.version}</td>
                  <td className="px-3 py-2 font-mono">{h.effectiveDate}</td>
                  <td className="px-3 py-2 font-mono">{h.slabs.filter((s) => s.status === 'active').length} active</td>
                  <td className="px-3 py-2">
                    ₹{h.overflowRule.chargePerStep} / ₹{h.overflowRule.stepAmount.toLocaleString('en-IN')}
                  </td>
                  <td className="px-3 py-2 font-mono">{formatCurrency(h.receiptCharge)}</td>
                  <td className="px-3 py-2">{h.reason}</td>
                  <td className="px-3 py-2 font-mono text-neutral-500">{h.changedBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
