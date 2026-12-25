import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, FilePlus2, RefreshCw, Settings, ShieldAlert } from 'lucide-react';
import {
  isLpgEndpointNotFoundError,
  loadLocalLpgCases,
  lpgApi,
  type LpgCrmConsumerSnapshot,
  type LpgOverviewPayload,
} from '../../services/lpgApi';
import type { LpgCaseRecord, LpgTodaysWorkFilterKey } from '../../../shared/lpgTypes';
import { erpApi } from '../../services/erpApi';
import { loadCachedCustomers } from '../../services/customerLocalCache';
import { API_SYNC_TOPICS, subscribeApiResource } from '../../services/realtimeApiSync';
import type { PageKey } from '../../modules/types';
import { LpgSubPanelsA, type LpgTabKey } from './LpgSubPanelsA';
import { LpgSubPanelsB } from './LpgSubPanelsB';
import { NewLpgCaseModal } from './NewLpgCaseModal';

export const LPG_TABS: Array<{ id: LpgTabKey; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'connections', label: 'LPG Connections' },
  { id: 'bookings', label: 'Booking Management' },
  { id: 'booking-ref', label: 'Booking Reference' },
  { id: 'deliveries', label: 'Delivery Management' },
  { id: 'reminders', label: 'LPG Reminders' },
  { id: 'followups', label: 'Follow-up Management' },
  { id: 'services', label: 'Services & Products' },
  { id: 'replacement', label: 'Product Replacement' },
  { id: 'payments', label: 'Payment & Due' },
  { id: 'cash-register', label: 'Daily Cash Register' },
  { id: 'passbook', label: 'Digital Passbook' },
  { id: 'distributors', label: 'Distributor Management' },
  { id: 'complaints', label: 'Complaints & Feedback' },
];

export function normalizeLpgTabKey(raw?: string | null): LpgTabKey {
  const key = String(raw || '').trim().toLowerCase();
  if (key === 'consumers') return 'connections';
  if (key === 'services-products') return 'services';
  if (key === 'replacements') return 'replacement';
  if (LPG_TABS.some((t) => t.id === key)) return key as LpgTabKey;
  return 'overview';
}

function mapRawCustomerToLpgSnapshot(raw: Record<string, any>): LpgCrmConsumerSnapshot | null {
  const customerId = String(raw.customerId || raw.id || '').trim();
  if (!customerId) return null;
  const fullName = String(raw.fullName || raw.name || raw.customer_name || '').trim() || `Customer ${customerId}`;
  const rawArea = String(raw.areaType || '').trim();
  const areaType: '' | 'Rural' | 'Urban' =
    rawArea === 'Rural' || rawArea === 'Urban' ? rawArea : '';
  const aadhaarLast4 = String(raw.aadhaarLast4 || '').replace(/\D/g, '').slice(-4);
  return {
    customerId,
    erpRefNo: String(raw.erpRefNo || raw.referenceNo || ''),
    fullName,
    fatherOrHusbandName: String(raw.fatherOrHusbandName || raw.guardianName || ''),
    mobile: String(raw.mobile || raw.phone || ''),
    altMobile: String(raw.altMobile || ''),
    whatsapp: String(raw.whatsapp || raw.whatsappNumber || ''),
    aadhaarLast4,
    aadhaarMasked: String(raw.aadhaarMasked || (aadhaarLast4 ? `XXXX-XXXX-${aadhaarLast4}` : '')),
    panMasked: String(raw.panMasked || ''),
    village: String(raw.village || ''),
    areaType,
    blockMunicipalityId: String(raw.blockMunicipalityId || ''),
    blockMunicipality: String(raw.blockMunicipality || ''),
    wardId: String(raw.wardId || ''),
    wardNo: String(raw.wardNo || ''),
    address: String(raw.address || ''),
    district: String(raw.district || ''),
    pinCode: String(raw.pinCode || ''),
    country: String(raw.country || 'India'),
    status: String(raw.status || 'Active'),
    smsConsent: Boolean(raw.smsConsent ?? raw.consents?.SMS_CONSENT),
    whatsappConsent: Boolean(raw.whatsappConsent ?? raw.consents?.WHATSAPP_CONSENT),
    lpgProfile: raw.lpgProfile ?? null,
    hasIndianOilAppPassword: Boolean(raw.hasIndianOilAppPassword),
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
      const normalized = normalizeLpgTabKey(initialTab);
      setActiveTab(normalized);
      if (String(initialTab).toLowerCase() === 'consumers' && typeof window !== 'undefined') {
        const nextUrl = '/operations/lpg?tab=connections';
        if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
          window.history.replaceState({}, '', nextUrl);
        }
        onTabChange?.('connections');
      }
    }
  }, [initialTab, initialTabSeq, onTabChange]);

  const [data, setData] = useState<LpgOverviewPayload | null>(null);
  const [consumers, setConsumers] = useState<LpgCrmConsumerSnapshot[]>([]);
  const [customersSource, setCustomersSource] = useState<
    'lpg-api' | 'crm-fallback' | 'cache-fallback' | null
  >(null);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [loading, setLoading] = useState(true);
  const [endpointMissing404, setEndpointMissing404] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [lpgCases, setLpgCases] = useState<LpgCaseRecord[]>(() => loadLocalLpgCases());
  const [createCaseOpen, setCreateCaseOpen] = useState(false);
  const [todaysWorkFilter, setTodaysWorkFilter] = useState<{
    key: LpgTodaysWorkFilterKey;
    seq: number;
  } | null>(null);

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
      // Fall back to local cached CRM records below.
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
        setEndpointMissing404(overviewResult.endpointMissing404);

        if (overviewResult.endpointMissing404) {
          // Load CRM/Firestore customers safely when LPG overview route returns 404.
          await loadFallbackCrmCustomers('');
        } else {
          try {
            setLoadingCustomers(true);
            const lpgConsumers = await lpgApi.searchConsumers('');
            setConsumers(lpgConsumers);
            setCustomersSource('lpg-api');
          } catch (consumerErr) {
            if (isLpgEndpointNotFoundError(consumerErr)) {
              await loadFallbackCrmCustomers('');
            } else {
              throw consumerErr;
            }
          } finally {
            setLoadingCustomers(false);
          }
        }

        if (msg) setStatusMsg(msg);
      } catch (err) {
        setErrorMsg((err as Error).message || 'Unable to load LPG workspace.');
      } finally {
        setLoading(false);
      }
    },
    [loadFallbackCrmCustomers]
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    return subscribeApiResource(
      [API_SYNC_TOPICS.lpg, API_SYNC_TOPICS.customers],
      async () => {
        await loadAll();
        return true;
      },
      () => {
        // State is updated inside loadAll
      },
      () => {
        // Keep current workspace visible if background refresh fails
      },
      { immediate: false, pollIntervalMs: 25_000, resourceKey: 'lpg-workspace-live' }
    );
  }, [loadAll]);

  const handleSearchConsumers = async (q: string) => {
    setErrorMsg('');
    if (endpointMissing404) {
      await loadFallbackCrmCustomers(q);
      return;
    }
    try {
      setLoadingCustomers(true);
      const lpgConsumers = await lpgApi.searchConsumers(q);
      setConsumers(lpgConsumers);
      setCustomersSource('lpg-api');
    } catch (err) {
      if (isLpgEndpointNotFoundError(err)) {
        await loadFallbackCrmCustomers(q);
        return;
      }
      setErrorMsg((err as Error).message);
    } finally {
      setLoadingCustomers(false);
    }
  };

  const role = data?.role || 'STAFF';
  const canOperate = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const canManage = role === 'ADMIN' || role === 'MANAGER';
  const isAdmin = role === 'ADMIN';

  return (
    <div className="space-y-4" data-route="/operations/lpg">
      {/* Header (hidden on Overview tab, which renders its own exact title & action row) */}
      {activeTab !== 'overview' && (
        <div className="no-print bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-amber-900 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold">IndianOil LPG Management</h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {canOperate && (
                <button
                  type="button"
                  onClick={() => setCreateCaseOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  <FilePlus2 className="h-3.5 w-3.5" /> New LPG Booking / Case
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
        </div>
      )}

      {errorMsg && (
        <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-md px-4 py-2.5 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg('')}
            className="underline font-semibold cursor-pointer"
          >
            Dismiss
          </button>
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
            customersSource={customersSource}
            loadingCustomers={loadingCustomers}
            onRetryCustomers={() => loadFallbackCrmCustomers('')}
            canOperate={canOperate}
            canManage={canManage}
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onError={setErrorMsg}
            onNavigateTab={(nextTab, filterKey) => {
              const normalized = normalizeLpgTabKey(nextTab);
              setActiveTab(normalized);
              onTabChange?.(normalized);
              if (filterKey) {
                setTodaysWorkFilter((prev) => ({ key: filterKey, seq: (prev?.seq ?? 0) + 1 }));
              }
            }}
            onNavigateErp={onNavigate}
            onSearchConsumers={handleSearchConsumers}
            lpgCases={lpgCases}
            onOpenNewCase={() => setCreateCaseOpen(true)}
            todaysWorkFilter={todaysWorkFilter}
          />
          <LpgSubPanelsB
            tab={activeTab}
            data={data}
            consumers={consumers}
            canOperate={canOperate}
            canManage={canManage}
            isAdmin={isAdmin}
            onRefresh={loadAll}
            onError={setErrorMsg}
            todaysWorkFilter={todaysWorkFilter}
          />
          <NewLpgCaseModal
            isOpen={createCaseOpen}
            onClose={() => setCreateCaseOpen(false)}
            consumers={consumers}
            loadingConsumers={loadingCustomers}
            distributors={data.distributors}
            existingConnections={data.connections}
            existingCases={lpgCases}
            apiOffline={endpointMissing404}
            onSearchConsumers={handleSearchConsumers}
            onCreated={async (record, message) => {
              setLpgCases(loadLocalLpgCases());
              setStatusMsg(message);
              if (record.syncState === 'synced' && !endpointMissing404) {
                await loadAll(message);
              }
            }}
          />
        </>
      )}
    </div>
  );
};
