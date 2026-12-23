import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  History,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  ANNAPURNA_SERVICE_CONFIG_ID,
  AnnapurnaBundleAuditEntry,
  AnnapurnaServiceConfigDoc,
  BundledServiceItem,
  computeAnnapurnaBundleTotals,
  createDefaultAnnapurnaServiceConfig,
  isValidBundledServiceKey,
  slugifyBundledServiceKey,
} from '../../../shared/annapurnaTypes';
import { annapurnaApi, subscribeAnnapurnaServiceConfig } from '../../services/annapurnaFirestore';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { Button } from '../Button';

interface AnnapurnaBundleEditorPanelProps {
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export const AnnapurnaBundleEditorPanel: React.FC<AnnapurnaBundleEditorPanelProps> = ({
  onShowToast,
}) => {
  const [config, setConfig] = useState<AnnapurnaServiceConfigDoc>(() =>
    createDefaultAnnapurnaServiceConfig()
  );
  const [departmentEmail, setDepartmentEmail] = useState('');
  const [refsText, setRefsText] = useState('');
  const [services, setServices] = useState<BundledServiceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AnnapurnaBundleAuditEntry[]>([]);
  const [showAudit, setShowAudit] = useState(false);

  // Add new bundled service form
  const [newKey, setNewKey] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newMinutes, setNewMinutes] = useState('10');
  const [newFee, setNewFee] = useState('');
  const [newLocked, setNewLocked] = useState(true);
  const [keyManuallyEdited, setKeyManuallyEdited] = useState(false);

  useEffect(() => {
    const unsub = subscribeAnnapurnaServiceConfig(
      (live) => {
        setConfig(live);
        setLoading(false);
        setDirty((isDirty) => {
          if (!isDirty) {
            setDepartmentEmail(live.departmentEmail || '');
            setRefsText((live.linkedCaseTrackingRefs || []).join(', '));
            setServices(
              [...live.bundledServices]
                .sort((a, b) => a.order - b.order)
                .map((item, idx) => ({ ...item, order: idx + 1 }))
            );
          }
          return isDirty;
        });
      },
      () => {
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  const loadAuditLogs = async () => {
    try {
      const res = await annapurnaApi.getServiceConfigAuditLogs();
      setAuditLogs(Array.isArray(res.data) ? res.data : []);
    } catch {
      setAuditLogs([]);
    }
  };

  useEffect(() => {
    if (showAudit) {
      void loadAuditLogs();
    }
  }, [showAudit, config.version]);

  const previewTotals = useMemo(() => {
    return computeAnnapurnaBundleTotals({
      config: {
        ...config,
        departmentEmail,
        bundledServices: services,
      },
      familyMemberCount: 1,
      baseSlotMinutes: 15,
    });
  }, [config, departmentEmail, services]);

  const handleAddService = () => {
    const label = newLabel.trim();
    const key = (newKey.trim() || slugifyBundledServiceKey(label)).toLowerCase();
    const minutes = Math.round(Number(newMinutes));

    if (!label || label.length < 2) {
      onShowToast('error', 'Invalid Label', 'Enter a service label (minimum 2 characters).');
      return;
    }
    if (!isValidBundledServiceKey(key)) {
      onShowToast(
        'error',
        'Invalid Key',
        'Key must use lowercase letters, numbers, underscores, or hyphens (2-48 chars).'
      );
      return;
    }
    if (services.some((s) => s.key.toLowerCase() === key)) {
      onShowToast('error', 'Duplicate Key', `A bundled service with key "${key}" already exists.`);
      return;
    }
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 480) {
      onShowToast('error', 'Invalid Minutes', 'Minutes must be a whole number between 1 and 480.');
      return;
    }

    const rawFee = newFee.trim() === '' ? NaN : Number(newFee);
    if (newFee.trim() !== '' && (!Number.isFinite(rawFee) || rawFee < 0 || rawFee > 1_000_000)) {
      onShowToast('error', 'Invalid Fee', 'Fee must be a non-negative amount (₹0 or above).');
      return;
    }
    const fee = Number.isFinite(rawFee) && rawFee >= 0 ? Math.round(rawFee * 100) / 100 : undefined;

    setServices((prev) => [
      ...prev,
      {
        key,
        label,
        minutes,
        ...(fee !== undefined ? { fee } : {}),
        locked: newLocked,
        active: true,
        order: prev.length + 1,
      },
    ]);
    setNewKey('');
    setNewLabel('');
    setNewMinutes('10');
    setNewFee('');
    setNewLocked(true);
    setKeyManuallyEdited(false);
    setDirty(true);
  };

  const handleMove = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= services.length) return;
    setServices((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next.map((item, idx) => ({ ...item, order: idx + 1 }));
    });
    setDirty(true);
  };

  const handleUpdateField = <K extends keyof BundledServiceItem>(
    key: string,
    field: K,
    value: BundledServiceItem[K]
  ) => {
    setServices((prev) =>
      prev.map((item) => (item.key === key ? { ...item, [field]: value } : item))
    );
    setDirty(true);
  };

  const handleRemove = (key: string) => {
    setServices((prev) =>
      prev.filter((item) => item.key !== key).map((item, idx) => ({ ...item, order: idx + 1 }))
    );
    setDirty(true);
  };

  const handleResetToLive = () => {
    setDepartmentEmail(config.departmentEmail || '');
    setRefsText((config.linkedCaseTrackingRefs || []).join(', '));
    setServices(
      [...config.bundledServices]
        .sort((a, b) => a.order - b.order)
        .map((item, idx) => ({ ...item, order: idx + 1 }))
    );
    setDirty(false);
  };

  const handleSaveAndSync = async () => {
    const trimmedEmail = departmentEmail.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      onShowToast('error', 'Invalid Email', 'Enter a valid Annapurna Yojana Department email.');
      return;
    }
    const linkedCaseTrackingRefs = refsText
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const payloadServices = services.map((s, idx) => {
      const hasFee = s.fee !== undefined && s.fee !== null && Number.isFinite(Number(s.fee)) && Number(s.fee) >= 0;
      return {
        key: s.key.trim().toLowerCase(),
        label: s.label.trim(),
        minutes: Math.max(1, Math.round(Number(s.minutes || 1))),
        ...(hasFee ? { fee: Math.round(Number(s.fee) * 100) / 100 } : {}),
        locked: Boolean(s.locked),
        active: s.active !== false,
        order: idx + 1,
      };
    });

    setSaving(true);
    try {
      const res = await annapurnaApi.saveServiceConfig({
        name: config.name,
        departmentEmail: trimmedEmail,
        linkedCaseTrackingRefs,
        bundledServices: payloadServices,
      });
      const updated = res.data;
      setConfig(updated);
      setDepartmentEmail(updated.departmentEmail || '');
      setRefsText((updated.linkedCaseTrackingRefs || []).join(', '));
      setServices(
        [...updated.bundledServices]
          .sort((a, b) => a.order - b.order)
          .map((item, idx) => ({ ...item, order: idx + 1 }))
      );
      setDirty(false);
      if (showAudit) void loadAuditLogs();
      onShowToast(
        'success',
        `Saved & Synced (v${updated.version})`,
        `${updated.bundledServices.filter((s) => s.active).length} active service(s) live in booking.`
      );
    } catch (err) {
      onShowToast('error', 'Save Failed', extractFriendlyErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[#2563EB]/25 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <h3 className="text-sm font-bold text-[#0F172A]">
            Annapurna Yojana Bundled Services Editor
          </h3>
          <p className="text-xs text-[#64748B] mt-0.5">
            Single source of truth synced live to customer &amp; operator booking via{' '}
            <span className="font-mono text-[#0A2E8A]">
              serviceConfigs/{ANNAPURNA_SERVICE_CONFIG_ID}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          <span className="rounded-md bg-slate-100 px-2.5 py-1 text-slate-700 font-semibold">
            v{config.version}
          </span>
          <span className="rounded-md bg-blue-50 px-2.5 py-1 text-[#0A2E8A] font-semibold">
            {previewTotals.minutesPerPerson} min / person
          </span>
          <span className="rounded-md bg-emerald-50 px-2.5 py-1 text-emerald-700 font-semibold">
            {previewTotals.activeServices.length} active · {previewTotals.lockedServices.length} locked
          </span>
          <Button
            variant="ghost"
            size="sm"
            icon={<History className="w-3.5 h-3.5" />}
            onClick={() => setShowAudit((v) => !v)}
          >
            {showAudit ? 'Hide Audit' : 'Audit Log'}
          </Button>
        </div>
      </div>

      {/* Department Email & Linked Tracking References */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Annapurna Yojana Department Email
          </label>
          <input
            type="email"
            value={departmentEmail}
            onChange={(e) => {
              setDepartmentEmail(e.target.value);
              setDirty(true);
            }}
            placeholder="e.g. annapurna.dept@wb.gov.in"
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-[#2563EB] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Linked Case-Tracking / Acknowledgement Refs (comma-separated)
          </label>
          <input
            type="text"
            value={refsText}
            onChange={(e) => {
              setRefsText(e.target.value);
              setDirty(true);
            }}
            placeholder="e.g. WCD-ACK-PREFIX, CPGRAMS-PORTAL-REF"
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono focus:border-[#2563EB] focus:outline-none"
          />
        </div>
      </div>

      {/* Bundled Services Table */}
      {loading ? (
        <div className="py-6 text-center text-xs text-slate-500">Loading live bundle config...</div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
              <tr>
                <th className="py-2 px-3 w-20">Order</th>
                <th className="py-2 px-3">Key</th>
                <th className="py-2 px-3">Service Label</th>
                <th className="py-2 px-3 w-24">Minutes</th>
                <th className="py-2 px-3 w-24">Fee (₹)</th>
                <th className="py-2 px-3 w-28">Lock</th>
                <th className="py-2 px-3 w-24">Active</th>
                <th className="py-2 px-3 w-20 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {services.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-5 text-center text-slate-400">
                    No bundled services configured. Add one below before saving.
                  </td>
                </tr>
              ) : (
                services.map((svc, idx) => (
                  <tr
                    key={svc.key}
                    className={svc.active ? 'bg-white' : 'bg-slate-50/70 text-slate-400'}
                  >
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleMove(idx, -1)}
                          disabled={idx === 0}
                          className="p-1 rounded hover:bg-slate-100 disabled:opacity-30"
                          title="Move up"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMove(idx, 1)}
                          disabled={idx === services.length - 1}
                          className="p-1 rounded hover:bg-slate-100 disabled:opacity-30"
                          title="Move down"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <span className="font-mono text-[11px] text-slate-500">{idx + 1}</span>
                      </div>
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-600">{svc.key}</td>
                    <td className="py-2 px-3">
                      <input
                        type="text"
                        value={svc.label}
                        onChange={(e) => handleUpdateField(svc.key, 'label', e.target.value)}
                        className="w-full min-w-[180px] rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-[#2563EB] focus:outline-none"
                      />
                    </td>
                    <td className="py-2 px-3">
                      <input
                        type="number"
                        min={1}
                        max={480}
                        value={svc.minutes}
                        onChange={(e) =>
                          handleUpdateField(
                            svc.key,
                            'minutes',
                            Math.max(1, Math.min(480, Math.round(Number(e.target.value) || 1)))
                          )
                        }
                        className="w-20 rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-mono focus:border-[#2563EB] focus:outline-none"
                      />
                    </td>
                    <td className="py-2 px-3">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        placeholder="—"
                        value={svc.fee !== undefined ? svc.fee : ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          handleUpdateField(
                            svc.key,
                            'fee',
                            val === '' ? undefined : Math.max(0, Number(val))
                          );
                        }}
                        className="w-20 rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-mono focus:border-[#2563EB] focus:outline-none"
                      />
                    </td>
                    <td className="py-2 px-3">
                      <button
                        type="button"
                        onClick={() => handleUpdateField(svc.key, 'locked', !svc.locked)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors ${
                          svc.locked
                            ? 'border-amber-300 bg-amber-50 text-amber-800'
                            : 'border-slate-200 bg-white text-slate-600'
                        }`}
                      >
                        {svc.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        {svc.locked ? 'Locked' : 'Optional'}
                      </button>
                    </td>
                    <td className="py-2 px-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={svc.active}
                          onChange={(e) => handleUpdateField(svc.key, 'active', e.target.checked)}
                          className="rounded border-slate-300 text-[#2563EB]"
                        />
                        <span>{svc.active ? 'On' : 'Off'}</span>
                      </label>
                    </td>
                    <td className="py-2 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleRemove(svc.key)}
                        className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50"
                        title={`Remove ${svc.label}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Add New Bundled Service */}
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-3 space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
          Add Bundled Service
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
          <div className="sm:col-span-3">
            <label className="block text-[11px] text-slate-600 mb-0.5">Label</label>
            <input
              type="text"
              value={newLabel}
              onChange={(e) => {
                const val = e.target.value;
                setNewLabel(val);
                if (!keyManuallyEdited) setNewKey(slugifyBundledServiceKey(val));
              }}
              placeholder="e.g. BDO Grievance Letter"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-[#2563EB] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="block text-[11px] text-slate-600 mb-0.5">Unique Key</label>
            <input
              type="text"
              value={newKey}
              onChange={(e) => {
                setNewKey(e.target.value.toLowerCase());
                setKeyManuallyEdited(true);
              }}
              placeholder="bdo_grievance_letter"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono focus:border-[#2563EB] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-1">
            <label className="block text-[11px] text-slate-600 mb-0.5">Mins</label>
            <input
              type="number"
              min={1}
              max={480}
              value={newMinutes}
              onChange={(e) => setNewMinutes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono focus:border-[#2563EB] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] text-slate-600 mb-0.5">Fee (₹, opt.)</label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={newFee}
              onChange={(e) => setNewFee(e.target.value)}
              placeholder="0.00"
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono focus:border-[#2563EB] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-1 flex items-center h-[30px]">
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={newLocked}
                onChange={(e) => setNewLocked(e.target.checked)}
                className="rounded border-slate-300 text-[#2563EB]"
              />
              Lock
            </label>
          </div>
          <div className="sm:col-span-2">
            <Button variant="secondary" size="sm" icon={<Plus className="w-3.5 h-3.5" />} onClick={handleAddService} className="w-full">
              Add
            </Button>
          </div>
        </div>
      </div>

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="text-[11px] text-slate-500">
          Last updated:{' '}
          <span className="font-mono text-slate-700">
            {config.updatedAt ? new Date(config.updatedAt).toLocaleString('en-IN') : '—'}
          </span>
          {config.updatedBy ? ` by ${config.updatedBy}` : ''}
          {dirty ? <span className="ml-2 font-semibold text-amber-700">• Unsaved changes</span> : null}
        </div>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button variant="ghost" size="sm" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={handleResetToLive}>
              Discard
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            icon={<Save className="w-3.5 h-3.5" />}
            onClick={handleSaveAndSync}
            disabled={saving || loading}
          >
            {saving ? 'Syncing...' : 'Save & Sync'}
          </Button>
        </div>
      </div>

      {/* Recent Bundle Audit Trail */}
      {showAudit && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
          <div className="text-xs font-semibold text-slate-800">
            Bundle Config Change Audit Log
          </div>
          {auditLogs.length === 0 ? (
            <div className="text-xs text-slate-500">No bundle changes recorded yet.</div>
          ) : (
            <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 text-[11px]">
              {auditLogs.map((entry, i) => {
                const rawEntry = entry as unknown as Record<string, unknown>;
                const who = String(rawEntry.who || rawEntry.actorUserId || 'ADMIN');
                const ver = rawEntry.version ?? '';
                const note = String(rawEntry.note || '');
                const ts = String(rawEntry.timestamp || '');
                return (
                  <div key={String(rawEntry.auditId || i)} className="py-1.5 flex items-center justify-between gap-3">
                    <div>
                      <span className="font-mono font-bold text-[#0A2E8A]">
                        {ver ? `v${ver}` : 'UPDATE'}
                      </span>{' '}
                      by <span className="font-mono text-slate-800">{who}</span>
                      {note ? <span className="text-slate-600"> — {note}</span> : null}
                    </div>
                    <span className="font-mono text-slate-500 shrink-0">
                      {ts ? new Date(ts).toLocaleString('en-IN') : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
