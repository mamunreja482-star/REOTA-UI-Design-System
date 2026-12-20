import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Plus, RefreshCw, Settings, ShieldAlert, Truck } from 'lucide-react';
import {
  classifyLpgError,
  lpgApi,
  type LpgCrmConsumerSnapshot,
  type LpgFallbackMode,
  type LpgOverviewPayload,
} from '../../services/lpgApi';
import { erpApi } from '../../services/erpApi';
import { loadCachedCustomers } from '../../services/customerLocalCache';
import type { PageKey } from '../../modules/types';
import { LpgOverviewPanels } from './LpgOverviewPanels';
import { AddDistributorModal, NewLpgConsumerModal } from './LpgModals';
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
  { id: 'services', label: 'Services & Products' },
  { id: 'replacement', label: 'Product Replacement' },
  { id: 'payments', label: 'Payment & Due' },
  { id: 'cash-register', label: 'Daily Cash & Stock' },
  { id: 'passbook', label: 'Digital Passbook' },
  { id: 'distributors', label: 'Distributor Management' },
  { id: 'complaints', label: 'Complaints & Feedback' },
  { id: 'audit-logs', label: 'Audit Logs' },
];

export function normalizeLpgTabKey(raw?: string | null): LpgTabKey {
  const key = String(raw || '').trim().toLowerCase();
  if (key === 'services-products') return 'services';
  if (key === 'replacements') return 'replacement';
  if (LPG_TABS.some((t) => t.id === key)) return key as LpgTabKey;
  return 'overview';
}

function mapRawCustomerToLpgSnapshot(raw: Record<string, any>): LpgCrmConsumerSnapshot | null {
  const customerId = String(raw.customerId || raw.id || '').trim();
  if (!customerId) return null;
  const fullName = String(raw.fullName || raw.name || raw.customer_name || '').trim() || `Customer ${customerId}`;
  return {
    customerId,
    erpRefNo: String(raw.erpRefNo || raw.referenceNo || ''),
    fullName,
    fatherOrHusbandName: String(raw.fatherOrHusbandName || ''),
    mobile: String(raw.mobile || raw.phone || ''),
    altMobile: String(raw.altMobile || ''),
    village: String(raw.village || ''),
    address: String(raw.address || ''),
    district: String(raw.district || ''),
    pinCode: String(raw.pinCode || ''),
    status: String(raw.status || 'Active'),
    smsConsent: Boolean(raw.smsConsent ?? raw.consents?.SMS_CONSENT),
    whatsappConsent: Boolean(raw.whatsappConsent ?? raw.consents?.WHATSAPP_CONSENT),
  };
}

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
  const [activeTab, setActiveTab] = useState<LpgTabKey>(() => normalizeLpgTabKey(initialTab));
  useEffect(() => {
    if (initialTab) {
      setActiveTab(normalizeLpgTabKey(initialTab));
    }
  }, [initialTab, initialTabSeq]);

  const [data, setData] = useState<LpgOverviewPayload | null>(null);
  const [consumers, setConsumers] = useState<LpgCrmConsumerSnapshot[]>([]);
  const [customersSource, setCustomersSource] = useState<
    'lpg-api' | 'crm-fallback' | 'cache-fallback' | null
  >(null);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [loading, setLoading] = useState(true);
  const [fallbackMode, setFallbackMode] = useState<LpgFallbackMode>('none');
  const [fallbackMessage, setFallbackMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [showAddDistributor, setShowAddDistributor] = useState(false);
  const [showNewConsumer, setShowNewConsumer] = useState(false);

  const loadFallbackCrmCustomers = useCallback(async (q = '') => {
    setLoadingCustomers(true);
    try {
      const res = await erpApi.listCustomers({
        compact: true,
        limit: 500,
        q: q.trim() || undefined,
      });
      const list = (res?.data ?? [])
        .map((c) => mapRawCustomerToLpgSnapshot(c as unknown as Record<string, any>))
        .filter((c): c is LpgCrmConsumerSnapshot => Boolean(c));
      if (list.length > 0) {
        setConsumers(list);
        setCustomersSource('crm-fallback');
        return;
      }
    } catch {
      // Fall back to local cached CRM records only when offline/server-error.
    } finally {
      setLoadingCustomers(false);
    }

    try {
      const needle = q.trim().toLowerCase();
      const cached = loadCachedCustomers()
        .map((c) => mapRawCustomerToLpgSnapshot(c as unknown as Record<string, any>))
        .filter((c): c is LpgCrmConsumerSnapshot => Boolean(c))
        .filter(
          (c) =>
            !needle ||
            c.fullName.toLowerCase().includes(needle) ||
            c.customerId.toLowerCase().includes(needle) ||
            c.mobile.toLowerCase().includes(needle) ||
            c.village.toLowerCase().includes(needle)
        );
      setConsumers(cached);
      setCustomersSource(cached.length > 0 ? 'cache-fallback' : null);
    } catch {
      setConsumers([]);
      setCustomersSource(null);
    }
  }, []);

  const loadAll = useCallback(
    async (msg?: string) => {
      setErrorMsg('');
      try {
        const overviewResult = await lpgApi.getOverviewSafe();
        setData(overviewResult.overview);
        setFallbackMode(overviewResult.fallbackMode);
        setFallbackMessage(overviewResult.statusMessage);

        if (overviewResult.fallbackMode !== 'none') {
          // Only fall back to CRM/cache on network-offline or 5xx server error.
          await loadFallbackCrmCustomers('');
        } else {
          try {
            setLoadingCustomers(true);
            const lpgConsumers = await lpgApi.searchConsumers('');
            setConsumers(lpgConsumers);
            setCustomersSource('lpg-api');
          } catch (consumerErr) {
            const kind = classifyLpgError(consumerErr);
            if (kind === 'OFFLINE' || kind === 'SERVER_5XX') {
              await loadFallbackCrmCustomers('');
            } else {
              // 404 and other 4xx errors MUST be shown as real errors.
              throw consumerErr;
            }
          } finally {
            setLoadingCustomers(false);
          }
        }

        if (msg) setStatusMsg(msg);
      } catch (err) {
        const e = err as Error & { status?: number };
        const prefix = e.status === 404 ? 'HTTP 404 Error: ' : '';
        setFallbackMode('none');
        setFallbackMessage('');
        setErrorMsg(`${prefix}${e.message || 'Unable to load LPG workspace.'}`);
      } finally {
        setLoading(false);
      }
    },
    [loadFallbackCrmCustomers]
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSearchConsumers = async (q: string) => {
    setErrorMsg('');
    if (fallbackMode !== 'none') {
      await loadFallbackCrmCustomers(q);
      return;
    }
    try {
      setLoadingCustomers(true);
      const lpgConsumers = await lpgApi.searchConsumers(q);
      setConsumers(lpgConsumers);
      setCustomersSource('lpg-api');
    } catch (err) {
      const kind = classifyLpgError(err);
      if (kind === 'OFFLINE' || kind === 'SERVER_5XX') {
        await loadFallbackCrmCustomers(q);
        return;
      }
      const e = err as Error & { status?: number };
      const prefix = e.status === 404 ? 'HTTP 404 Error: ' : '';
      setErrorMsg(`${prefix}${e.message}`);
    } finally {
      setLoadingCustomers(false);
    }
  };

  const refreshDistributorsEverywhere = useCallback(async (msg?: string) => {
    try {
      const freshDistributors = await lpgApi.getDistributors();
      setData((prev) => (prev ? { ...prev, distributors: freshDistributors } : prev));
      if (msg) setStatusMsg(msg);
    } catch {
      await loadAll(msg);
    }
  }, [loadAll]);

  const switchTab = (nextTab: LpgTabKey) => {
    const normalized = normalizeLpgTabKey(nextTab);
    setActiveTab(normalized);
    onTabChange?.(normalized);
  };

  const role = data?.role || 'STAFF';
  const canOperate = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const canManage = role === 'ADMIN' || role === 'MANAGER';

  return (
    <div className="space-y-4" data-route="/operations/lpg">
      {/* Header */}
      <div className="no-print bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="bg-gradient-to-r from-[#06143D] via-[#0A225F] to-[#0D2A6C] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-blue-200">
              Operations · Single CRM Master · Role: {role} ·{' '}
              {LPG_TABS.find((t) => t.id === activeTab)?.label ?? 'Overview'}
            </p>
            <h2 className="text-base font-bold">IndianOil LPG Management</h2>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {canOperate && (
              <button
                type="button"
                onClick={() => setShowNewConsumer(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> New LPG Consumer
              </button>
            )}
            {canManage && (
              <button
                type="button"
                onClick={() => setShowAddDistributor(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-white/25 bg-white/10 hover:bg-white/20 text-[11px] font-semibold cursor-pointer"
              >
                <Truck className="h-3.5 w-3.5" /> Add Distributor
              </button>
            )}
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
              data-route="/operations/lpg/audit-logs"
              onClick={() => switchTab('audit-logs')}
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
      </div>

      {/* Status banner ONLY for network-offline or 5xx errors (never for 404) */}
      {fallbackMode !== 'none' && (
        <div
          role="status"
          className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-md px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-amber-200 dark:bg-amber-900/70 font-bold text-[10px] uppercase tracking-wide">
              {fallbackMode === 'offline-draft' ? 'Offline draft' : 'Server error'}
            </span>
            <span>{fallbackMessage}</span>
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
        <div
          role="alert"
          className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-md px-4 py-2.5 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-2"
        >
          <span>{errorMsg}</span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => void loadAll()}
              className="underline font-semibold cursor-pointer"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => setErrorMsg('')}
              className="underline font-semibold cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {statusMsg && (
        <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-md px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{statusMsg}</span>
          <button
            type="button"
            onClick={() => setStatusMsg('')}
            className="underline font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {loading ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-center text-xs text-slate-500">
          Loading IndianOil LPG workspace...
        </div>
      ) : !data ? (
        <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 rounded-lg p-8 text-center text-xs text-slate-600 dark:text-slate-300 space-y-2">
          <p className="font-semibold text-red-700 dark:text-red-400">
            LPG workspace could not be loaded.
          </p>
          <p>{errorMsg || 'Verify the backend LPG routes are reachable and try again.'}</p>
        </div>
      ) : (
        <>
          {activeTab === 'overview' && (
            <LpgOverviewPanels
              data={data}
              canOperate={canOperate}
              canManage={canManage}
              onNavigateTab={switchTab}
              onOpenNewConsumer={() => setShowNewConsumer(true)}
              onOpenAddDistributor={() => setShowAddDistributor(true)}
            />
          )}
          <LpgSubPanelsA
            tab={activeTab}
            data={data}
            consumers={consumers}
            customersSource={customersSource}
            loadingCustomers={loadingCustomers}
            onRetryCustomers={() => loadFallbackCrmCustomers('')}
            canOperate={canOperate}
            canManage={canManage}
            onRefresh={loadAll}
            onError={setErrorMsg}
            onNavigateTab={switchTab}
            onNavigateErp={onNavigate}
            onSearchConsumers={handleSearchConsumers}
            onOpenNewConsumer={() => setShowNewConsumer(true)}
            onOpenAddDistributor={() => setShowAddDistributor(true)}
          />
          <LpgSubPanelsB
            tab={activeTab}
            data={data}
            consumers={consumers}
            canOperate={canOperate}
            canManage={canManage}
            onRefresh={loadAll}
            onError={setErrorMsg}
            onOpenAddDistributor={() => setShowAddDistributor(true)}
          />
        </>
      )}

      <AddDistributorModal
        open={showAddDistributor}
        existingDistributors={data?.distributors ?? []}
        onClose={() => setShowAddDistributor(false)}
        onCreated={async (created) => {
          await refreshDistributorsEverywhere(
            `Distributor ${created.name}${created.code ? ` (${created.code})` : ''} added and dropdowns refreshed.`
          );
        }}
      />

      <NewLpgConsumerModal
        open={showNewConsumer}
        consumers={consumers}
        distributors={data?.distributors ?? []}
        canManageDistributors={canManage}
        onClose={() => setShowNewConsumer(false)}
        onSearchConsumers={handleSearchConsumers}
        onOpenAddDistributor={() => setShowAddDistributor(true)}
        onCreated={async (created) => {
          await loadAll(
            `LPG consumer connection ${created.consumerNumber} created (ID: ${created.lpgConsumerId || created.connectionId}).`
          );
        }}
      />
    </div>
  );
};
