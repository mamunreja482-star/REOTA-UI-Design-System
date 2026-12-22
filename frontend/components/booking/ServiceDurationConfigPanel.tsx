import React, { useEffect, useState } from 'react';
import { Clock, Save } from 'lucide-react';
import {
  ServiceCatalogLike,
  UniversalServiceConfigDoc,
} from '../../../shared/slotBookingEngine';
import {
  saveLiveServiceConfig,
  subscribeAllServiceConfigs,
} from '../../services/serviceConfigLive';

interface ServiceDurationConfigPanelProps {
  services: ServiceCatalogLike[];
  onShowToast?: (type: 'success' | 'error' | 'info', title: string, message: string) => void;
}

export const ServiceDurationConfigPanel: React.FC<ServiceDurationConfigPanelProps> = ({
  services,
  onShowToast,
}) => {
  const [configs, setConfigs] = useState<Record<string, UniversalServiceConfigDoc>>({});
  const [selectedServiceId, setSelectedServiceId] = useState<string>('');
  const [minutesInput, setMinutesInput] = useState<string>('15');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    return subscribeAllServiceConfigs((data) => {
      setConfigs(data);
    });
  }, []);

  const selectable = services.slice(0, 80);

  useEffect(() => {
    if (!selectedServiceId && selectable.length > 0) {
      setSelectedServiceId(selectable[0].serviceId);
    }
  }, [selectable, selectedServiceId]);

  useEffect(() => {
    if (!selectedServiceId) return;
    const live = configs[selectedServiceId];
    if (live) {
      setMinutesInput(String(live.durationMinutes));
    } else {
      const cat = selectable.find((s) => s.serviceId === selectedServiceId);
      setMinutesInput(String(cat?.durationMinutes || cat?.estimatedMinutes || 15));
    }
  }, [selectedServiceId, configs]);

  const activeConfig = selectedServiceId ? configs[selectedServiceId] : undefined;
  const activeService = selectable.find((s) => s.serviceId === selectedServiceId);

  const handleSave = async () => {
    if (!selectedServiceId || !activeService) return;
    const mins = Math.round(Number(minutesInput));
    if (!Number.isFinite(mins) || mins < 1 || mins > 480) {
      onShowToast?.('error', 'Invalid Duration', 'Enter a whole number between 1 and 480 minutes.');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveLiveServiceConfig(selectedServiceId, {
        name: activeService.name,
        category: activeService.categoryName,
        isBundled: Boolean(activeConfig?.isBundled),
        durationMinutes: mins,
      });
      setConfigs((prev) => ({ ...prev, [saved.id]: saved }));
      onShowToast?.(
        'success',
        'Duration Synced Live',
        `${saved.name} updated to ${saved.durationMinutes} min (v${saved.version}).`
      );
    } catch (err) {
      onShowToast?.(
        'error',
        'Save Failed',
        err instanceof Error ? err.message : 'Unable to save service duration.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-xs sm:text-sm font-bold text-[#0A2E8A] flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-[#2563EB]" />
            Live Single-Service Duration Config (Single Source of Truth)
          </h4>
          <p className="text-[11px] text-slate-600">
            Updates <code className="font-mono text-slate-800">serviceConfigs/{'{serviceId}'}</code>, increments version, and syncs live to all booking views.
          </p>
        </div>
        {activeConfig ? (
          <span className="rounded-md bg-slate-100 px-2 py-1 text-[11px] font-mono font-semibold text-slate-700">
            v{activeConfig.version}
          </span>
        ) : null}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
        <div className="sm:col-span-6">
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Select Service (e.g., Aadhaar / Gmail Assistance)
          </label>
          <select
            value={selectedServiceId}
            onChange={(e) => setSelectedServiceId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs focus:border-[#2563EB] focus:outline-none"
          >
            {selectable.map((s) => (
              <option key={s.serviceId} value={s.serviceId}>
                {s.name}
                {configs[s.serviceId] ? ` (${configs[s.serviceId].durationMinutes} min · v${configs[s.serviceId].version})` : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-3">
          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
            Minutes per Person
          </label>
          <input
            type="number"
            min={1}
            max={480}
            value={minutesInput}
            onChange={(e) => setMinutesInput(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-mono focus:border-[#2563EB] focus:outline-none"
          />
        </div>
        <div className="sm:col-span-3">
          <button
            type="button"
            disabled={saving || !selectedServiceId}
            onClick={handleSave}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0A2E8A] px-3 py-2 text-xs font-semibold text-white hover:bg-[#08256e] disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Syncing...' : 'Save & Sync'}
          </button>
        </div>
      </div>
    </div>
  );
};
