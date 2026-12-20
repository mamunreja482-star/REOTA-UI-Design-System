import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { lpgApi, type LpgCrmConsumerSnapshot, type LpgOverviewPayload } from '../../services/lpgApi';
import type { PageKey } from '../../modules/types';
import { LpgSubPanelsA, type LpgTabKey } from './LpgSubPanelsA';
import { LpgSubPanelsB } from './LpgSubPanelsB';

const LPG_TABS: Array<{ id: LpgTabKey; label: string }> = [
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
  { id: 'reports', label: 'Reports' },
  { id: 'settings', label: 'Settings' },
  { id: 'audit-logs', label: 'Audit Logs' },
];

interface IndianOilLpgPageProps {
  onNavigate: (page: PageKey) => void;
}

export const IndianOilLpgPage: React.FC<IndianOilLpgPageProps> = ({ onNavigate }) => {
  const [activeTab, setActiveTab] = useState<LpgTabKey>('overview');
  const [data, setData] = useState<LpgOverviewPayload | null>(null);
  const [consumers, setConsumers] = useState<LpgCrmConsumerSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const loadAll = useCallback(async (msg?: string) => {
    setErrorMsg('');
    try {
      const [overview, crmList] = await Promise.all([lpgApi.getOverview(), lpgApi.searchConsumers('')]);
      setData(overview);
      setConsumers(crmList);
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
      setErrorMsg((err as Error).message);
    }
  };

  const role = data?.role || 'STAFF';
  const canOperate = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const canManage = role === 'ADMIN' || role === 'MANAGER';

  return (
    <div className="space-y-4">
      {/* Horizontal 19 Sub-Tabs Bar matching Hero Workspace aesthetic */}
      <div className="no-print bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="bg-gradient-to-r from-[#06143D] via-[#0A225F] to-[#0D2A6C] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-blue-200">
              Single CRM Master · Role: {role} · 19 Sub-Tabs
            </p>
            <h2 className="text-base font-bold">IndianOil LPG Management</h2>
          </div>
          <button
            type="button"
            onClick={() => void loadAll('Refreshed LPG workspace.')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white/10 hover:bg-white/20 text-xs font-semibold cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
        <nav role="tablist" aria-label="IndianOil LPG sub-tabs" className="flex items-center gap-1 overflow-x-auto whitespace-nowrap px-2 border-t border-slate-100/10">
          {LPG_TABS.map((t) => {
            const isActive = t.id === activeTab;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(t.id)}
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

      {errorMsg && (
        <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-md px-4 py-2.5 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="underline font-semibold cursor-pointer">Dismiss</button>
        </div>
      )}
      {statusMsg && (
        <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-md px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg('')} className="underline font-semibold cursor-pointer">Dismiss</button>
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
