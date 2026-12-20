import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, RefreshCw, Settings, ShieldAlert } from 'lucide-react';
import {
  isLpgEndpointNotFoundError,
  lpgApi,
  type LpgCrmConsumerSnapshot,
  type LpgOverviewPayload,
} from '../../services/lpgApi';
import type { PageKey } from '../../modules/types';
import { LpgSubPanelsA, type LpgTabKey } from './LpgSubPanelsA';
import { LpgSubPanelsB } from './LpgSubPanelsB';

export const LPG_TABS: Array<{ id: LpgTabKey; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'consumers', label: 'Consumer Management' },
  { id: 'connections', label: 'LPG Connections' },
  { id: 'bookings', label: 'Booking Management' },
  { id: 'booking-ref', label: 'Booking Reference' },
  { id: 'deliveries', label: 'Delivery Management' },
  { id: 'reminders', label: 'LPG Reminders' },
  { id: 'followups', label: 'Follow-up Management' },
  { id: 'services-products', label: 'Services & Products' },
  { id: 'replacements', label: 'Product Replacement' },
  { id: 'payments', label: 'Payment & Due' },
  { id: 'cash-register', label: 'Daily Cash Register' },
  { id: 'passbook', label: 'Digital Passbook' },
  { id: 'distributors', label: 'Distributor Management' },
  { id: 'complaints', label: 'Complaints & Feedback' },
  { id: 'ai-assistant', label: 'AI Assistant' },
];

interface IndianOilLpgPageProps {
  onNavigate: (page: PageKey) => void;
  initialTab?: LpgTabKey;
  initialTabSeq?: number;
  onTabChange?: (tab: LpgTabKey) => void;
}

export const IndianOilLpgPage: React.FC<IndianOilLpgPageProps> = ({
  onNavigate,
  initialTab,
  initialTabSeq = 0,
  onTabChange,
}) => {
  const [activeTab, setActiveTab] = useState<LpgTabKey>(initialTab ?? 'overview');
  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab, initialTabSeq]);
  const [data, setData] = useState<LpgOverviewPayload | null>(null);
  const [consumers, setConsumers] = useState<LpgCrmConsumerSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [endpointMissing404, setEndpointMissing404] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const loadAll = useCallback(async (msg?: string) => {
    setErrorMsg('');
    try {
      const overviewResult = await lpgApi.getOverviewSafe();
      setData(overviewResult.overview);
      setEndpointMissing404(overviewResult.endpointMissing404);

      if (overviewResult.endpointMissing404) {
        // Avoid cascading errors when LPG backend routes are not mounted yet (HTTP 404).
        setConsumers([]);
      } else {
        try {
          setConsumers(await lpgApi.searchConsumers(''));
        } catch (consumerErr) {
          if (isLpgEndpointNotFoundError(consumerErr)) {
            setConsumers([]);
          } else {
            throw consumerErr;
          }
        }
      }

      if (msg) setStatusMsg(msg);
    } catch (err) {
      setErrorMsg((err as Error).message || 'Unable to load LPG workspace.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSearchConsumers = async (q: string) => {
    setErrorMsg('');
    try {
      setConsumers(await lpgApi.searchConsumers(q));
    } catch (err) {
      if (isLpgEndpointNotFoundError(err)) {
        setConsumers([]);
        return;
      }
      setErrorMsg((err as Error).message);
    }
  };

  const role = data?.role || 'STAFF';
  const canOperate = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const canManage = role === 'ADMIN' || role === 'MANAGER';

  return (
    <div className="space-y-4" data-route="/operations/lpg">
      {/* Header + 16 LPG-specific Sub-Tabs Bar (Reports, Settings & Audit Logs route to core ERP modules) */}
      <div className="no-print bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="bg-gradient-to-r from-[#06143D] via-[#0A225F] to-[#0D2A6C] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-blue-200">
              Operations · Single CRM Master · Role: {role} · {LPG_TABS.length} Sub-Tabs
            </p>
            <h2 className="text-base font-bold">IndianOil LPG Management</h2>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-route="/reports"
              onClick={() => onNavigate('reports')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-white/20 bg-white/10 hover:bg-white/20 text-[11px] font-semibold cursor-pointer"
            >
              <BarChart3 className="h-3.5 w-3.5" /> Reports
            </button>
            <button
              type="button"
              data-route="/settings"
              onClick={() => onNavigate('settings')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-white/20 bg-white/10 hover:bg-white/20 text-[11px] font-semibold cursor-pointer"
            >
              <Settings className="h-3.5 w-3.5" /> Settings
            </button>
            <button
              type="button"
              data-route="/settings/audit-logs"
              onClick={() => onNavigate('security-logs')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-white/20 bg-white/10 hover:bg-white/20 text-[11px] font-semibold cursor-pointer"
            >
              <ShieldAlert className="h-3.5 w-3.5" /> Audit Logs
            </button>
            <button
              type="button"
              onClick={() => void loadAll('Refreshed LPG workspace.')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white/15 hover:bg-white/25 text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
          </div>
        </div>
        <nav
          role="tablist"
          aria-label="IndianOil LPG sub-tabs"
          className="flex items-center gap-1 overflow-x-auto whitespace-nowrap px-2 border-t border-slate-100/10"
        >
          {LPG_TABS.map((t) => {
            const isActive = t.id === activeTab;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  setActiveTab(t.id);
                  onTabChange?.(t.id);
                }}
                className={`px-3 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer shrink-0 whitespace-nowrap ${
                  isActive
                    ? 'border-[#E61C24] text-[#0D2A6C] dark:text-white bg-[#F4F7FC]/70 dark:bg-white/5'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </nav>
      </div>

      {endpointMissing404 && (
        <div
          role="status"
          className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-md px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            LPG overview endpoint (<code>GET /api/v1/lpg/overview</code>) returned 404 — showing a safe empty fallback view until the LPG API is available.
          </span>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="underline font-semibold cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-md px-4 py-2.5 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="underline font-semibold cursor-pointer">
            Dismiss
          </button>
        </div>
      )}
      {statusMsg && (
        <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-md px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg('')} className="underline font-semibold cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {loading || !data ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-center text-xs text-slate-500">
          Loading IndianOil LPG workspace...
        </div>
      ) : (
        <>
          <LpgSubPanelsA
            tab={activeTab}
            data={data}
            consumers={consumers}
            canOperate={canOperate}
            canManage={canManage}
            onRefresh={loadAll}
            onError={setErrorMsg}
            onNavigateTab={setActiveTab}
            onNavigateErp={onNavigate}
            onSearchConsumers={handleSearchConsumers}
          />
          <LpgSubPanelsB
            tab={activeTab}
            data={data}
            consumers={consumers}
            canOperate={canOperate}
            canManage={canManage}
            onRefresh={loadAll}
            onError={setErrorMsg}
          />
        </>
      )}
    </div>
  );
};
