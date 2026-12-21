import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, RefreshCw, Settings, ShieldAlert } from 'lucide-react';
import {
  isLpgEndpointNotFoundError,
  lpgApi,
  type LpgCrmConsumerSnapshot,
  type LpgOverviewPayload,
} from '../../services/lpgApi';
import { erpApi } from '../../services/erpApi';
import { loadCachedCustomers } from '../../services/customerLocalCache';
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

function formatLpgUserError(err: unknown, context: string): string {
  console.error(`[IndianOil LPG] ${context}:`, err);
  if (isLpgEndpointNotFoundError(err)) {
    return 'The IndianOil LPG service is temporarily unavailable. Please try again.';
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  if (!msg || /API endpoint not found|HTTP\s*\d{3}|\/api\//i.test(msg)) {
    return 'Unable to complete the LPG request right now. Please try again.';
  }
  return msg;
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
  const [retrying, setRetrying] = useState(false);
  const [endpointMissing404, setEndpointMissing404] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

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
    async (msg?: string, opts?: { isRetry?: boolean }) => {
      setErrorMsg('');
      if (opts?.isRetry) {
        setRetrying(true);
      }
      try {
        const overviewResult = await lpgApi.getOverviewSafe();
        setData(overviewResult.overview);
        setEndpointMissing404(overviewResult.endpointMissing404);

        if (overviewResult.endpointMissing404) {
          console.warn('[IndianOil LPG] GET /api/v1/lpg/overview returned 404 — showing limited fallback view.');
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
              console.warn('[IndianOil LPG] GET /api/v1/lpg/consumers returned 404 — falling back to CRM customers.');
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
        setErrorMsg(formatLpgUserError(err, 'loadAll'));
      } finally {
        setLoading(false);
        setRetrying(false);
      }
    },
    [loadFallbackCrmCustomers]
  );

  useEffect(() => {
    void loadAll();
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
        console.warn('[IndianOil LPG] GET /api/v1/lpg/consumers search returned 404 — falling back to CRM customers.');
        await loadFallbackCrmCustomers(q);
        return;
      }
      setErrorMsg(formatLpgUserError(err, 'searchConsumers'));
    } finally {
      setLoadingCustomers(false);
    }
  };

  const role = data?.role || 'STAFF';
  const canOperate = role === 'ADMIN' || role === 'MANAGER' || role === 'STAFF';
  const canManage = role === 'ADMIN' || role === 'MANAGER';

  return (
    <div className="space-y-4" data-route="/operations/lpg">
      {/* Header (15 operational LPG sub-items live in the permanent expandable sidebar group; Reports, Settings & Audit Logs route to core ERP modules) */}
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

      {endpointMissing404 && (
        <div
          role="status"
          className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 rounded-md px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            The IndianOil LPG service is temporarily unavailable. Showing a limited view until it reconnects.
          </span>
          <button
            type="button"
            disabled={retrying}
            onClick={() => void loadAll(undefined, { isRetry: true })}
            className="underline font-semibold cursor-pointer shrink-0 disabled:opacity-60 disabled:cursor-wait"
          >
            {retrying ? 'Retrying...' : 'Retry'}
          </button>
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
            onRefresh={loadAll}
            onError={(msg) => setErrorMsg(formatLpgUserError(new Error(msg), 'panelAction'))}
            onNavigateTab={(nextTab) => {
              const normalized = normalizeLpgTabKey(nextTab);
              setActiveTab(normalized);
              onTabChange?.(normalized);
            }}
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
            onError={(msg) => setErrorMsg(formatLpgUserError(new Error(msg), 'panelAction'))}
          />
        </>
      )}
    </div>
  );
};
