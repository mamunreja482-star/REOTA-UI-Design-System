import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Gift,
  History,
  Lock,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Ticket,
  Wallet,
} from 'lucide-react';
import type { UserProfile } from '../../modules/types';
import { erpApi } from '../../services/erpApi';
import { Button } from '../../components/Button';
import { extractFriendlyErrorMessage } from '../../services/firebase';
import { usePagination } from '../../hooks/usePagination';
import { DataTablePagination } from '../../components/DataTablePagination';
import type {
  CampaignAuditLogEntry,
  CustomerRewardsOverview,
  DailyScratchPoolStats,
  InvoiceDiscountPreview,
  ReferralEarningRecord,
  RewardCampaignSettings,
  RewardLedgerEntry,
  RewardWalletType,
  ScratchCardRecord,
} from '../../../shared/rewardsTypes';

export type RewardsWorkspaceTab =
  | 'feedback'
  | 'dashboard'
  | 'scratch-cards'
  | 'wallets'
  | 'pos-redemption'
  | 'campaigns'
  | 'expiry'
  | 'transactions'
  | 'reports'
  | 'audit'
  | 'settings';

export interface RewardsSummaryPayload {
  roleMode: 'CUSTOMER' | 'STAFF';
  customerOverview?: CustomerRewardsOverview | null;
  campaignConfig?: Partial<RewardCampaignSettings>;
  settings?: RewardCampaignSettings;
  dailyPoolStats?: DailyScratchPoolStats;
  campaignAuditLogs?: CampaignAuditLogEntry[];
  recentScratchCards?: ScratchCardRecord[];
  recentReferralEarnings?: ReferralEarningRecord[];
  recentLedger?: RewardLedgerEntry[];
  kpis?: {
    totalScratchPoolToday: number;
    totalScratchAllocatedToday: number;
    remainingScratchBudgetToday: number;
    totalScratchIssuedCount: number;
    totalScratchWonAmount: number;
    totalScratchRedeemedAmount: number;
    totalScratchExpiredAmount: number;
    totalReferralEarnedAmount: number;
    totalReferralRedeemedAmount: number;
    totalReferredCustomers: number;
    totalFeedbacks: number;
    avgRating: number;
  };
  canExportReports?: boolean;
}

export type ClientFeedbackRewardsPermissionKey =
  | 'feedback_rewards.view'
  | 'feedback_rewards.moderate'
  | 'feedback_rewards.redeem'
  | 'feedback_rewards.adjust'
  | 'feedback_rewards.export';

export function classifyRequestErrorKind(err: unknown): 'denied' | 'network' | 'error' {
  const msg = err instanceof Error ? err.message : String(err || '');
  const status = (err as { status?: number; statusCode?: number } | null)?.status
    ?? (err as { status?: number; statusCode?: number } | null)?.statusCode;
  if (status === 403 || status === 401 || /forbidden|permission denied|unauthorized|403/i.test(msg)) {
    return 'denied';
  }
  if (
    /failed to fetch|network|offline|timeout|econnrefused|load failed|connection/i.test(msg)
  ) {
    return 'network';
  }
  return 'error';
}

export function hasClientRewardPermission(
  user: Pick<UserProfile, 'role' | 'isMasterAdmin' | 'permissions'>,
  key: ClientFeedbackRewardsPermissionKey
): boolean {
  if (user.isMasterAdmin === true) return true;
  if (user.role === 'CUSTOMER') return false;
  const perms = user.permissions;
  if (perms && Object.prototype.hasOwnProperty.call(perms, key)) {
    return Boolean(perms[key]);
  }
  switch (key) {
    case 'feedback_rewards.view':
      return (
        user.role === 'ADMIN' ||
        user.role === 'MANAGER' ||
        user.role === 'STAFF' ||
        user.role === 'AUDITOR' ||
        Boolean(perms?.['applications.VIEW'] || perms?.['customers.VIEW'] || perms?.['reports.VIEW'])
      );
    case 'feedback_rewards.moderate':
      return (
        user.role === 'ADMIN' ||
        user.role === 'MANAGER' ||
        Boolean(perms?.['applications.APPROVE'] || perms?.['customers.EDIT'])
      );
    case 'feedback_rewards.redeem':
      return (
        user.role === 'ADMIN' ||
        user.role === 'MANAGER' ||
        user.role === 'STAFF' ||
        Boolean(perms?.['applications.APPROVE'] || perms?.['customers.EDIT'] || perms?.['receipts.ADD'])
      );
    case 'feedback_rewards.adjust':
      return false;
    case 'feedback_rewards.export':
      return (
        user.role === 'ADMIN' ||
        user.role === 'MANAGER' ||
        user.role === 'AUDITOR' ||
        Boolean(perms?.['reports.EXPORT'])
      );
    default:
      return false;
  }
}

export function canAccessRewardsTab(
  user: Pick<UserProfile, 'role' | 'isMasterAdmin' | 'permissions'>,
  tab: RewardsWorkspaceTab
): boolean {
  if (user.isMasterAdmin === true) return true;
  if (tab === 'feedback') return true; // Customers can submit/view own feedback; staff view all
  if (user.role === 'CUSTOMER') {
    return (
      tab === 'dashboard' ||
      tab === 'scratch-cards' ||
      tab === 'wallets' ||
      tab === 'pos-redemption' ||
      tab === 'expiry' ||
      tab === 'transactions'
    );
  }
  switch (tab) {
    case 'dashboard':
    case 'scratch-cards':
    case 'wallets':
    case 'expiry':
    case 'transactions':
      return hasClientRewardPermission(user, 'feedback_rewards.view');
    case 'pos-redemption':
      return hasClientRewardPermission(user, 'feedback_rewards.redeem');
    case 'reports':
      return user.role === 'ADMIN' || user.role === 'MANAGER' || user.role === 'AUDITOR' || Boolean(user.permissions?.['reports.VIEW']);
    case 'campaigns':
    case 'audit':
    case 'settings':
      return user.role === 'ADMIN';
    default:
      return false;
  }
}

interface RewardsWorkspacePanelsProps {
  activeTab: Exclude<RewardsWorkspaceTab, 'feedback'>;
  currentUser: UserProfile;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const fmtCurrency = (n?: number | null) =>
  `₹${Number(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const CardBox: React.FC<{ title: string; subtitle?: string; right?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  subtitle,
  right,
  children,
}) => (
  <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
    <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-sm font-bold text-[#0B132B] dark:text-white">{title}</h3>
        {subtitle && <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>}
      </div>
      {right}
    </div>
    <div className="p-4">{children}</div>
  </div>
);

const StateBanner: React.FC<{
  kind: 'loading' | 'error' | 'network' | 'denied' | 'empty';
  message: string;
  onRetry?: () => void;
}> = ({ kind, message, onRetry }) => (
  <div className="p-8 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-[#0B132B]/60 space-y-2">
    {kind === 'loading' && <RefreshCw className="h-5 w-5 animate-spin text-[#0D2A6C] mx-auto" />}
    {(kind === 'error' || kind === 'network') && <AlertTriangle className="h-6 w-6 text-red-600 mx-auto" />}
    {kind === 'denied' && <Lock className="h-6 w-6 text-amber-600 mx-auto" />}
    {kind === 'empty' && <Gift className="h-6 w-6 text-slate-400 mx-auto" />}
    {kind === 'network' && (
      <div className="text-xs font-semibold text-red-700 dark:text-red-300">Network Connection Issue</div>
    )}
    <p className="text-xs text-slate-600 dark:text-slate-300 max-w-md mx-auto">{message}</p>
    {onRetry && (kind === 'error' || kind === 'network') && (
      <div className="pt-1">
        <Button size="sm" variant="outline" onClick={onRetry} icon={<RefreshCw className="h-3.5 w-3.5" />}>
          Retry
        </Button>
      </div>
    )}
  </div>
);

export const RewardsWorkspacePanels: React.FC<RewardsWorkspacePanelsProps> = ({
  activeTab,
  currentUser,
  onShowToast,
}) => {
  const isAdmin = currentUser.role === 'ADMIN' || currentUser.isMasterAdmin === true;
  const isManagerOrAdmin = isAdmin || currentUser.role === 'MANAGER';
  const isStaffLike = currentUser.role !== 'CUSTOMER';
  const canAdjustWallet =
    isManagerOrAdmin || hasClientRewardPermission(currentUser, 'feedback_rewards.adjust');
  const canExportCsv =
    hasClientRewardPermission(currentUser, 'feedback_rewards.export');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'error' | 'network' | 'denied'>('error');
  const [summary, setSummary] = useState<RewardsSummaryPayload | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Table Filters (date / campaign / staff / customer)
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [filterCampaign, setFilterCampaign] = useState('');
  const [filterStaff, setFilterStaff] = useState('');
  const [filterCustomer, setFilterCustomer] = useState('');

  // Wallet lookup & adjustment
  const [lookupCustomerId, setLookupCustomerId] = useState('');
  const [customerOverview, setCustomerOverview] = useState<CustomerRewardsOverview | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [adjWallet, setAdjWallet] = useState<RewardWalletType>('SCRATCH');
  const [adjDirection, setAdjDirection] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [adjSubmitting, setAdjSubmitting] = useState(false);
  const [adjustRequests, setAdjustRequests] = useState<
    Array<{
      requestId: string;
      customerId: string;
      customerName: string;
      walletType: RewardWalletType;
      direction: 'CREDIT' | 'DEBIT';
      amount: number;
      reason: string;
      status: string;
      createdBy: string;
      createdAt: string;
      decisionReason?: string | null;
    }>
  >([]);

  // POS Preview
  const [posCustomerId, setPosCustomerId] = useState('');
  const [posServiceCharge, setPosServiceCharge] = useState('500');
  const [posGovtFee, setPosGovtFee] = useState('0');
  const [posUseScratch, setPosUseScratch] = useState(true);
  const [posUseReferral, setPosUseReferral] = useState(true);
  const [posPreview, setPosPreview] = useState<InvoiceDiscountPreview | null>(null);
  const [posLoading, setPosLoading] = useState(false);

  // Campaign / Settings
  const [cfgPool, setCfgPool] = useState('1000');
  const [cfgExpiryDays, setCfgExpiryDays] = useState('30');
  const [cfgMinInvoice, setCfgMinInvoice] = useState('100');
  const [cfgMaxDisc, setCfgMaxDisc] = useState('');
  const [cfgMaxPct, setCfgMaxPct] = useState('');
  const [cfgRefType, setCfgRefType] = useState<'FIXED' | 'PERCENT'>('FIXED');
  const [cfgRefVal, setCfgRefVal] = useState('20');
  const [cfgPolicy, setCfgPolicy] = useState<'FUTURE_ONLY' | 'LIFETIME_RECALCULATION'>('FUTURE_ONLY');
  const [cfgApprovalThreshold, setCfgApprovalThreshold] = useState('100');
  const [cfgRequireBelow, setCfgRequireBelow] = useState(false);
  const [cfgAllowManagerSubmit, setCfgAllowManagerSubmit] = useState(false);
  const [cfgPaused, setCfgPaused] = useState(false);
  const [cfgReason, setCfgReason] = useState('');
  const [cfgSaving, setCfgSaving] = useState(false);

  // Reports
  const [reportFrom, setReportFrom] = useState('');
  const [reportTo, setReportTo] = useState('');
  const [reportCustomer, setReportCustomer] = useState('');
  const [reportStaff, setReportStaff] = useState('');
  const [reportData, setReportData] = useState<Record<string, any> | null>(null);
  const [reportLoading, setReportLoading] = useState(false);

  // Audit / Exceptions / SMS Outbox
  const [exceptions, setExceptions] = useState<
    Array<{
      exceptionId: string;
      type: string;
      severity: string;
      status: string;
      message: string;
      occurrenceCount: number;
      lastSeenAt: string;
      resolutionNotes?: string | null;
    }>
  >([]);
  const [smsOutbox, setSmsOutbox] = useState<
    Array<{
      outboxId: string;
      category: string;
      templateKey: string;
      recipientMobile: string;
      status: string;
      attempts: number;
      maxAttempts: number;
      lastError?: string | null;
      messagePreview: string;
      createdAt: string;
    }>
  >([]);
  const [reconciling, setReconciling] = useState(false);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorKind('error');
    try {
      const res = await erpApi.getRewardsSummary();
      setSummary(res.data);
      const s = res.data.settings;
      if (s) {
        setCfgPool(String(s.dailyPoolAmount ?? 1000));
        setCfgExpiryDays(String(s.scratchExpiryDays ?? 30));
        setCfgMinInvoice(String(s.minInvoiceAmount ?? 100));
        setCfgMaxDisc(s.maxDiscountPerInvoice !== null && s.maxDiscountPerInvoice !== undefined ? String(s.maxDiscountPerInvoice) : '');
        setCfgMaxPct(s.maxRedemptionPercent !== null && s.maxRedemptionPercent !== undefined ? String(s.maxRedemptionPercent) : '');
        setCfgRefType(s.referralRateType || 'FIXED');
        setCfgRefVal(String(s.referralRateValue ?? 20));
        setCfgApprovalThreshold(String(s.manualAdjustApprovalThreshold ?? 100));
        setCfgRequireBelow(Boolean(s.requireApprovalBelowThreshold));
        setCfgAllowManagerSubmit(Boolean(s.allowManagerSubmitAdjustment));
        setCfgPaused(Boolean(s.paused));
      }
      if (res.data.customerOverview) {
        setCustomerOverview(res.data.customerOverview);
      }
    } catch (err) {
      setErrorKind(classifyRequestErrorKind(err));
      setError(extractFriendlyErrorMessage(err, 'Failed to load rewards data.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const loadAdminQueues = useCallback(async () => {
    if (!isManagerOrAdmin) return;
    try {
      const reqRes = await erpApi.listRewardAdjustmentRequests();
      setAdjustRequests(reqRes.data);
    } catch {
      // Handled silently if role lacks access
    }
    if (isAdmin) {
      const [excRes, smsRes] = await Promise.allSettled([
        erpApi.listRewardExceptions(),
        erpApi.listRewardSmsOutbox(),
      ]);
      if (excRes.status === 'fulfilled') setExceptions(excRes.value.data);
      if (smsRes.status === 'fulfilled') setSmsOutbox(smsRes.value.data);
    }
  }, [isAdmin, isManagerOrAdmin]);

  useEffect(() => {
    if (activeTab === 'wallets' || activeTab === 'audit') {
      void loadAdminQueues();
    }
  }, [activeTab, loadAdminQueues]);

  const allCards = useMemo<ScratchCardRecord[]>(() => {
    if (summary?.roleMode === 'CUSTOMER') {
      return summary.customerOverview?.scratchCards || [];
    }
    return summary?.recentScratchCards || [];
  }, [summary]);

  const allLedger = useMemo<RewardLedgerEntry[]>(() => {
    if (summary?.roleMode === 'CUSTOMER') {
      return summary.customerOverview?.ledgerEntries || [];
    }
    return summary?.recentLedger || [];
  }, [summary]);

  const filteredCards = useMemo(() => {
    const custNeedle = filterCustomer.trim().toLowerCase();
    const campNeedle = filterCampaign.trim().toLowerCase();
    return allCards.filter((c) => {
      const dateStr = String(c.campaignDate || c.issuedAt || '').slice(0, 10);
      if (filterDateFrom && dateStr && dateStr < filterDateFrom) return false;
      if (filterDateTo && dateStr && dateStr > filterDateTo) return false;
      if (campNeedle && !`${c.campaignDate || ''} ${c.serviceName || ''} ${c.cardId}`.toLowerCase().includes(campNeedle)) {
        return false;
      }
      if (custNeedle && !`${c.customerId} ${c.customerName}`.toLowerCase().includes(custNeedle)) {
        return false;
      }
      return true;
    });
  }, [allCards, filterDateFrom, filterDateTo, filterCampaign, filterCustomer]);

  const filteredLedger = useMemo(() => {
    const custNeedle = filterCustomer.trim().toLowerCase();
    const staffNeedle = filterStaff.trim().toLowerCase();
    return allLedger.filter((e) => {
      const dateStr = String(e.createdAt || '').slice(0, 10);
      if (filterDateFrom && dateStr && dateStr < filterDateFrom) return false;
      if (filterDateTo && dateStr && dateStr > filterDateTo) return false;
      if (custNeedle && !`${e.customerId} ${e.reason}`.toLowerCase().includes(custNeedle)) return false;
      if (staffNeedle && !String(e.actorUserId || '').toLowerCase().includes(staffNeedle)) return false;
      return true;
    });
  }, [allLedger, filterDateFrom, filterDateTo, filterCustomer, filterStaff]);

  const expiringCards = useMemo(
    () =>
      filteredCards.filter((c) => {
        if (c.status === 'EXPIRED') return true;
        if (c.status === 'SCRATCHED' || c.status === 'UNSCRATCHED') {
          const diffDays = (Date.parse(c.expiresAt) - Date.now()) / (86400 * 1000);
          return diffDays <= 14;
        }
        return false;
      }),
    [filteredCards]
  );

  const ledgerPag = usePagination({
    moduleKey: 'rewards_ledger',
    totalItems: filteredLedger.length,
    resetDeps: [activeTab, filterDateFrom, filterDateTo, filterCustomer, filterStaff],
  });
  const cardPag = usePagination({
    moduleKey: 'rewards_cards',
    totalItems: filteredCards.length,
    resetDeps: [activeTab, filterDateFrom, filterDateTo, filterCampaign, filterCustomer],
  });
  const expiryPag = usePagination({
    moduleKey: 'rewards_expiry',
    totalItems: expiringCards.length,
    resetDeps: [activeTab, filterDateFrom, filterDateTo, filterCampaign, filterCustomer],
  });
  const adjPag = usePagination({
    moduleKey: 'rewards_adj_queue',
    totalItems: adjustRequests.length,
    resetDeps: [activeTab],
  });
  const excPag = usePagination({
    moduleKey: 'rewards_exceptions',
    totalItems: exceptions.length,
    resetDeps: [activeTab],
  });
  const smsPag = usePagination({
    moduleKey: 'rewards_sms_outbox',
    totalItems: smsOutbox.length,
    resetDeps: [activeTab],
  });

  const handleReveal = async (cardId: string) => {
    try {
      const res = await erpApi.revealScratchCard(cardId);
      onShowToast('success', 'Scratch Card Revealed', res.message);
      await loadSummary();
    } catch (err) {
      onShowToast('error', 'Reveal Failed', extractFriendlyErrorMessage(err));
    }
  };

  const handleLookupWallet = async () => {
    const id = lookupCustomerId.trim();
    if (!id) {
      onShowToast('info', 'Customer ID Required', 'Enter a customer ID to inspect reward wallets.');
      return;
    }
    setLookupLoading(true);
    try {
      const res = await erpApi.getCustomerRewards(id);
      setCustomerOverview(res.data);
    } catch (err) {
      setCustomerOverview(null);
      onShowToast('error', 'Lookup Failed', extractFriendlyErrorMessage(err));
    } finally {
      setLookupLoading(false);
    }
  };

  const handleSubmitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerOverview || !adjAmount || adjReason.trim().length < 3) {
      onShowToast('error', 'Validation Failed', 'Lookup a customer, enter an amount > 0, and provide a reason.');
      return;
    }
    setAdjSubmitting(true);
    try {
      const res = await erpApi.adjustRewardWallet({
        customerId: customerOverview.customerId,
        walletType: adjWallet,
        direction: adjDirection,
        amount: Number(adjAmount),
        reason: adjReason.trim(),
      });
      onShowToast(
        res.data.status === 'PENDING_APPROVAL' ? 'info' : 'success',
        res.data.status === 'PENDING_APPROVAL' ? 'Queued for Approval' : 'Adjustment Posted',
        res.message
      );
      if (res.data.overview) setCustomerOverview(res.data.overview);
      setAdjAmount('');
      setAdjReason('');
      await Promise.all([loadSummary(), loadAdminQueues()]);
    } catch (err) {
      onShowToast('error', 'Adjustment Failed', extractFriendlyErrorMessage(err));
    } finally {
      setAdjSubmitting(false);
    }
  };

  const handleApproveRequest = async (requestId: string) => {
    try {
      await erpApi.approveRewardAdjustmentRequest(requestId, 'Approved via Feedback & Rewards console');
      onShowToast('success', 'Request Approved', `Adjustment ${requestId} posted to ledger.`);
      await Promise.all([loadSummary(), loadAdminQueues()]);
    } catch (err) {
      onShowToast('error', 'Approval Failed', extractFriendlyErrorMessage(err));
    }
  };

  const handleRejectRequest = async (requestId: string) => {
    try {
      await erpApi.rejectRewardAdjustmentRequest(requestId, 'Rejected by Master Admin review');
      onShowToast('info', 'Request Rejected', `Adjustment ${requestId} rejected.`);
      await loadAdminQueues();
    } catch (err) {
      onShowToast('error', 'Rejection Failed', extractFriendlyErrorMessage(err));
    }
  };

  const handlePosPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    setPosLoading(true);
    try {
      const res = await erpApi.previewInvoiceRewards({
        customerId: posCustomerId.trim(),
        serviceChargeAmount: Number(posServiceCharge || 0),
        govtFeeAmount: Number(posGovtFee || 0),
        useScratchReward: posUseScratch,
        useReferralReward: posUseReferral,
      });
      setPosPreview(res.data);
    } catch (err) {
      onShowToast('error', 'Preview Failed', extractFriendlyErrorMessage(err));
    } finally {
      setPosLoading(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cfgReason.trim().length < 3) {
      onShowToast('error', 'Reason Required', 'Please provide an audit reason before saving settings.');
      return;
    }
    setCfgSaving(true);
    try {
      await erpApi.updateRewardSettings({
        dailyPoolAmount: Number(cfgPool || 0),
        scratchExpiryDays: Number(cfgExpiryDays || 30),
        minInvoiceAmount: Number(cfgMinInvoice || 0),
        maxDiscountPerInvoice: cfgMaxDisc.trim() === '' ? null : Number(cfgMaxDisc),
        maxRedemptionPercent: cfgMaxPct.trim() === '' ? null : Number(cfgMaxPct),
        referralRateType: cfgRefType,
        referralRateValue: Number(cfgRefVal || 0),
        manualAdjustApprovalThreshold: Number(cfgApprovalThreshold || 100),
        requireApprovalBelowThreshold: cfgRequireBelow,
        allowManagerSubmitAdjustment: cfgAllowManagerSubmit,
        paused: cfgPaused,
        ratePolicy: cfgPolicy,
        reason: cfgReason.trim(),
      });
      onShowToast('success', 'Settings Saved', 'Reward campaign configuration updated.');
      setCfgReason('');
      await loadSummary();
    } catch (err) {
      onShowToast('error', 'Save Failed', extractFriendlyErrorMessage(err));
    } finally {
      setCfgSaving(false);
    }
  };

  const handleLoadReports = async () => {
    setReportLoading(true);
    try {
      const res = await erpApi.getRewardsReports({
        dateFrom: reportFrom || undefined,
        dateTo: reportTo || undefined,
        customerId: reportCustomer.trim() || undefined,
        staffUserId: reportStaff.trim() || undefined,
      });
      setReportData(res.data as unknown as Record<string, any>);
    } catch (err) {
      onShowToast('error', 'Report Failed', extractFriendlyErrorMessage(err));
    } finally {
      setReportLoading(false);
    }
  };

  const handleExportReportsCsv = async () => {
    if (!canExportCsv) {
      onShowToast('error', 'Permission Denied', 'Exporting CSV requires feedback_rewards.export permission.');
      return;
    }
    setExportingCsv(true);
    try {
      const res = await erpApi.exportRewardsReportsCsv({
        dateFrom: reportFrom || undefined,
        dateTo: reportTo || undefined,
        customerId: reportCustomer.trim() || undefined,
      });
      const blob = new Blob([res.data.csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.data.filename;
      a.click();
      URL.revokeObjectURL(url);
      onShowToast('success', 'CSV Exported', 'Feedback & Rewards MIS report downloaded.');
    } catch (err) {
      onShowToast('error', 'Export Failed', extractFriendlyErrorMessage(err));
    } finally {
      setExportingCsv(false);
    }
  };

  const handleReconcile = async () => {
    setReconciling(true);
    try {
      const res = await erpApi.runRewardReconciliation();
      onShowToast(
        res.data.summary.issuesFound > 0 ? 'info' : 'success',
        'Reconciliation Complete',
        `${res.data.summary.checksRun} checks run · ${res.data.summary.issuesFound} issue(s) detected (read-only).`
      );
      await loadAdminQueues();
    } catch (err) {
      onShowToast('error', 'Reconciliation Failed', extractFriendlyErrorMessage(err));
    } finally {
      setReconciling(false);
    }
  };

  const handleResolveException = async (exceptionId: string) => {
    try {
      await erpApi.updateRewardException(exceptionId, {
        status: 'RESOLVED',
        resolutionNotes: 'Reviewed and resolved via Audit & Security console',
      });
      onShowToast('success', 'Exception Resolved', exceptionId);
      await Promise.all([loadSummary(), loadAdminQueues()]);
    } catch (err) {
      onShowToast('error', 'Update Failed', extractFriendlyErrorMessage(err));
    }
  };

  if (loading) {
    return <StateBanner kind="loading" message="Loading rewards data securely from server..." />;
  }
  if (error) {
    return <StateBanner kind={errorKind} message={error} onRetry={errorKind === 'denied' ? undefined : () => void loadSummary()} />;
  }

  const sharedFilterBar = (opts?: { showCampaign?: boolean; showStaff?: boolean }) => (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 mb-3 text-xs">
      <input
        type="date"
        aria-label="Filter from date"
        value={filterDateFrom}
        onChange={(e) => setFilterDateFrom(e.target.value)}
        className="h-8 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
      />
      <input
        type="date"
        aria-label="Filter to date"
        value={filterDateTo}
        onChange={(e) => setFilterDateTo(e.target.value)}
        className="h-8 px-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
      />
      <input
        value={filterCustomer}
        onChange={(e) => setFilterCustomer(e.target.value)}
        placeholder="Filter customer ID / name"
        className="h-8 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
      />
      {opts?.showCampaign && (
        <input
          value={filterCampaign}
          onChange={(e) => setFilterCampaign(e.target.value)}
          placeholder="Filter campaign / service"
          className="h-8 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
        />
      )}
      {opts?.showStaff && (
        <input
          value={filterStaff}
          onChange={(e) => setFilterStaff(e.target.value)}
          placeholder="Filter staff user ID"
          className="h-8 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
        />
      )}
    </div>
  );

  // Non-cash policy disclaimer shared across wallet & redemption views
  const nonCashNotice = (
    <div className="rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 text-[11px] text-[#0D2A6C] dark:text-blue-200">
      <strong>Non-Cash Store Credit Policy:</strong> Reward balances can only be redeemed as service-charge discounts on eligible MUN COMPUTER invoices. Cash withdrawal or bank transfer is not supported.
    </div>
  );

  if (activeTab === 'dashboard') {
    const k = summary?.kpis;
    return (
      <div className="space-y-4">
        {nonCashNotice}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-500">Daily Scratch Pool</div>
            <div className="text-xl font-bold font-mono text-[#0B132B] dark:text-white mt-1">
              {fmtCurrency(k?.totalScratchPoolToday ?? summary?.dailyPoolStats?.dailyPoolAmount)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Remaining: {fmtCurrency(k?.remainingScratchBudgetToday ?? summary?.dailyPoolStats?.remainingBudget)}
            </div>
          </div>
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-500">Scratch Cards Issued</div>
            <div className="text-xl font-bold font-mono text-[#0D2A6C] dark:text-blue-300 mt-1">
              {k?.totalScratchIssuedCount ?? allCards.length}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Redeemed: {fmtCurrency(k?.totalScratchRedeemedAmount)}
            </div>
          </div>
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-500">Referral Earnings Credited</div>
            <div className="text-xl font-bold font-mono text-emerald-600 mt-1">
              {fmtCurrency(k?.totalReferralEarnedAmount)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Referred Customers: {k?.totalReferredCustomers ?? 0}
            </div>
          </div>
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="text-xs text-slate-500">Customer Rating</div>
            <div className="text-xl font-bold font-mono text-amber-600 mt-1">
              {(k?.avgRating ?? 0).toFixed(1)} / 10
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Total Feedback: {k?.totalFeedbacks ?? 0}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (activeTab === 'scratch-cards') {
    const visible = cardPag.pageItems(filteredCards);
    return (
      <CardBox
        title="Digital Scratch Cards"
        subtitle="Unrevealed card prizes remain hidden from all roles (aggregate liability only on Dashboard)."
        right={
          <Button size="sm" variant="outline" onClick={() => void loadSummary()} icon={<RefreshCw className="h-3.5 w-3.5" />}>
            Refresh
          </Button>
        }
      >
        {sharedFilterBar({ showCampaign: true })}
        {filteredCards.length === 0 ? (
          <StateBanner kind="empty" message="No scratch cards match the current filters." />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {visible.map((c) => {
                const isUnrevealed = c.status === 'UNSCRATCHED';
                const hiddenPrize = isUnrevealed || Boolean(c.unrevealed);
                return (
                  <div
                    key={c.cardId}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 bg-[#F8FAFC] dark:bg-[#070D1F] flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-[#0B132B] dark:text-white">{c.cardId}</span>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {c.status}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-300">{c.customerName}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {c.invoiceNo || c.applicationNo || c.campaignDate}
                      </div>
                    </div>
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                      <div>
                        {hiddenPrize ? (
                          <span className="text-xs font-semibold text-[#2563EB] flex items-center gap-1">
                            <Sparkles className="h-3.5 w-3.5" /> Scratch to reveal
                          </span>
                        ) : c.outcome === 'WON' ? (
                          <span className="text-sm font-bold font-mono text-emerald-600">
                            {fmtCurrency(c.prizeAmount)} <span className="text-[10px] font-normal text-slate-500">(rem {fmtCurrency(c.remainingAmount)})</span>
                          </span>
                        ) : (
                          <span className="text-xs text-slate-500">{c.message || 'Better luck next time'}</span>
                        )}
                      </div>
                      {isUnrevealed && (
                        <Button size="sm" variant="primary" onClick={() => void handleReveal(c.cardId)} icon={<Ticket className="h-3.5 w-3.5" />}>
                          Reveal
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <DataTablePagination
              totalItems={filteredCards.length}
              page={cardPag.page}
              pageSize={cardPag.pageSize}
              onPageChange={cardPag.setPage}
              onPageSizeChange={cardPag.setPageSize}
            />
          </div>
        )}
      </CardBox>
    );
  }

  if (activeTab === 'wallets') {
    return (
      <div className="space-y-4">
        {nonCashNotice}
        {isStaffLike && (
          <CardBox title="Lookup Customer Reward Wallet" subtitle="View scratch & referral balances, referral code, and history.">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={lookupCustomerId}
                  onChange={(e) => setLookupCustomerId(e.target.value)}
                  placeholder="Enter Customer ID (e.g. CUST-...)"
                  className="w-full h-9 pl-9 pr-3 text-xs bg-white dark:bg-[#070D1F] border border-slate-300 dark:border-slate-700 rounded-md"
                />
              </div>
              <Button size="sm" variant="primary" loading={lookupLoading} onClick={() => void handleLookupWallet()}>
                Load Wallet
              </Button>
            </div>
          </CardBox>
        )}

        {customerOverview ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <div className="text-xs text-slate-500">Scratch Credit Balance</div>
              <div className="text-2xl font-bold font-mono text-[#0D2A6C] dark:text-blue-300 mt-1">
                {fmtCurrency(customerOverview.scratchWallet.availableBalance)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Earned: {fmtCurrency(customerOverview.scratchWallet.totalEarned)} · Redeemed: {fmtCurrency(customerOverview.scratchWallet.totalRedeemed)}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <div className="text-xs text-slate-500">Referral Credit Balance</div>
              <div className="text-2xl font-bold font-mono text-emerald-600 mt-1">
                {fmtCurrency(customerOverview.referralWallet.availableBalance)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1 font-mono">
                Code: {customerOverview.referralCode} · Referred: {customerOverview.referredCustomersCount}
              </div>
            </div>
            <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <div className="text-xs text-slate-500">Combined Available Credit</div>
              <div className="text-2xl font-bold font-mono text-[#0B132B] dark:text-white mt-1">
                {fmtCurrency(customerOverview.combinedAvailableBalance)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">{customerOverview.customerName} ({customerOverview.customerId})</div>
            </div>
          </div>
        ) : (
          <StateBanner kind="empty" message="Select or look up a customer to inspect reward wallets." />
        )}

        {canAdjustWallet && customerOverview && (
          <CardBox title="Manual Wallet Adjustment (Idempotent + Maker-Checker)" subtitle="Adjustments above the configured threshold queue for Master Admin approval.">
            <form onSubmit={(e) => void handleSubmitAdjustment(e)} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <select
                value={adjWallet}
                onChange={(e) => setAdjWallet(e.target.value as RewardWalletType)}
                className="h-9 px-2.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
              >
                <option value="SCRATCH">SCRATCH</option>
                <option value="REFERRAL">REFERRAL</option>
              </select>
              <select
                value={adjDirection}
                onChange={(e) => setAdjDirection(e.target.value as 'CREDIT' | 'DEBIT')}
                className="h-9 px-2.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
              >
                <option value="CREDIT">CREDIT (+)</option>
                <option value="DEBIT">DEBIT (-)</option>
              </select>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={adjAmount}
                onChange={(e) => setAdjAmount(e.target.value)}
                placeholder="Amount (₹)"
                className="h-9 px-2.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
              />
              <input
                value={adjReason}
                onChange={(e) => setAdjReason(e.target.value)}
                placeholder="Audit reason *"
                className="h-9 px-2.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
              />
              <Button type="submit" size="sm" variant="primary" loading={adjSubmitting}>
                Submit Adjustment
              </Button>
            </form>
          </CardBox>
        )}

        {isManagerOrAdmin && (
          <CardBox title="Pending Maker-Checker Approval Queue" subtitle="Self-approval is strictly blocked by server policy.">
            {adjustRequests.length === 0 ? (
              <StateBanner kind="empty" message="No manual adjustment requests in queue." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 dark:bg-[#070D1F] text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Request</th>
                      <th className="px-3 py-2">Customer</th>
                      <th className="px-3 py-2">Adjustment</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Maker</th>
                      <th className="px-3 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {adjPag.pageItems(adjustRequests).map((r) => (
                      <tr key={r.requestId}>
                        <td className="px-3 py-2 font-mono">{r.requestId}</td>
                        <td className="px-3 py-2">{r.customerName} ({r.customerId})</td>
                        <td className="px-3 py-2 font-mono">
                          {r.walletType} {r.direction} {fmtCurrency(r.amount)}
                        </td>
                        <td className="px-3 py-2">{r.status}</td>
                        <td className="px-3 py-2 font-mono">{r.createdBy}</td>
                        <td className="px-3 py-2 text-right space-x-1">
                          {isAdmin && r.status === 'PENDING' && r.createdBy !== currentUser.userId && (
                            <>
                              <Button size="sm" variant="primary" onClick={() => void handleApproveRequest(r.requestId)}>
                                Approve
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => void handleRejectRequest(r.requestId)}>
                                Reject
                              </Button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <DataTablePagination
                  totalItems={adjustRequests.length}
                  page={adjPag.page}
                  pageSize={adjPag.pageSize}
                  onPageChange={adjPag.setPage}
                  onPageSizeChange={adjPag.setPageSize}
                />
              </div>
            )}
          </CardBox>
        )}
      </div>
    );
  }

  if (activeTab === 'pos-redemption') {
    return (
      <div className="space-y-4">
        {nonCashNotice}
        <CardBox title="POS Reward Redemption Preview" subtitle="Server-side calculator respecting service-charge-only rules, min invoice, and max redemption %.">
          <form onSubmit={(e) => void handlePosPreview(e)} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">Customer ID</label>
              <input
                value={posCustomerId}
                onChange={(e) => setPosCustomerId(e.target.value)}
                placeholder="CUST-..."
                className="w-full h-9 px-2.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">Service Charge (₹)</label>
              <input
                type="number"
                min="0"
                value={posServiceCharge}
                onChange={(e) => setPosServiceCharge(e.target.value)}
                className="w-full h-9 px-2.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">Govt Fee (non-discountable ₹)</label>
              <input
                type="number"
                min="0"
                value={posGovtFee}
                onChange={(e) => setPosGovtFee(e.target.value)}
                className="w-full h-9 px-2.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-xs">
                <input type="checkbox" checked={posUseScratch} onChange={(e) => setPosUseScratch(e.target.checked)} />
                Scratch
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs">
                <input type="checkbox" checked={posUseReferral} onChange={(e) => setPosUseReferral(e.target.checked)} />
                Referral
              </label>
              <Button type="submit" size="sm" variant="primary" loading={posLoading}>
                Calculate
              </Button>
            </div>
          </form>

          {posPreview && (
            <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <div className="text-slate-500">Gross Bill</div>
                <div className="font-mono font-bold">{fmtCurrency(posPreview.grossBillAmount)}</div>
              </div>
              <div>
                <div className="text-slate-500">Scratch Discount</div>
                <div className="font-mono font-bold text-[#0D2A6C] dark:text-blue-300">{fmtCurrency(posPreview.scratchDiscountAmount)}</div>
              </div>
              <div>
                <div className="text-slate-500">Referral Discount</div>
                <div className="font-mono font-bold text-emerald-600">{fmtCurrency(posPreview.referralDiscountAmount)}</div>
              </div>
              <div>
                <div className="text-slate-500">Final Payable</div>
                <div className="font-mono font-bold text-base">{fmtCurrency(posPreview.finalPayableAmount)}</div>
              </div>
              {posPreview.ineligibleReason && (
                <div className="col-span-full text-[11px] text-amber-700 dark:text-amber-300">
                  Note: {posPreview.ineligibleReason}
                </div>
              )}
            </div>
          )}
        </CardBox>
      </div>
    );
  }

  if (activeTab === 'campaigns' || activeTab === 'settings') {
    if (!isAdmin) {
      return (
        <StateBanner
          kind="denied"
          message="Permission Denied: Only Master Admin can modify reward campaign settings, caps, or approval policies."
        />
      );
    }
    return (
      <CardBox
        title={activeTab === 'campaigns' ? 'Reward Campaign & Referral Configuration' : 'Reward Policy & Approval Settings'}
        subtitle="All changes are audit-logged. Probability weights (if specified) must total exactly 100%."
      >
        <form onSubmit={(e) => void handleSaveSettings(e)} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block font-medium mb-1">Daily Scratch Pool (₹)</label>
            <input type="number" min="0" value={cfgPool} onChange={(e) => setCfgPool(e.target.value)} className="w-full h-9 px-2.5 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
          </div>
          <div>
            <label className="block font-medium mb-1">Scratch Card Expiry (Days)</label>
            <input type="number" min="1" value={cfgExpiryDays} onChange={(e) => setCfgExpiryDays(e.target.value)} className="w-full h-9 px-2.5 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
          </div>
          <div>
            <label className="block font-medium mb-1">Min Eligible Invoice (₹)</label>
            <input type="number" min="0" value={cfgMinInvoice} onChange={(e) => setCfgMinInvoice(e.target.value)} className="w-full h-9 px-2.5 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
          </div>
          <div>
            <label className="block font-medium mb-1">Max Discount / Invoice (₹, optional)</label>
            <input type="number" min="0" value={cfgMaxDisc} onChange={(e) => setCfgMaxDisc(e.target.value)} placeholder="No cap" className="w-full h-9 px-2.5 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
          </div>
          <div>
            <label className="block font-medium mb-1">Max Redemption % (0-100, optional)</label>
            <input type="number" min="0" max="100" value={cfgMaxPct} onChange={(e) => setCfgMaxPct(e.target.value)} placeholder="No cap" className="w-full h-9 px-2.5 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
          </div>
          <div>
            <label className="block font-medium mb-1">Referral Rate Policy</label>
            <select value={cfgPolicy} onChange={(e) => setCfgPolicy(e.target.value as 'FUTURE_ONLY' | 'LIFETIME_RECALCULATION')} className="w-full h-9 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]">
              <option value="FUTURE_ONLY">FUTURE_ONLY (Recommended)</option>
              <option value="LIFETIME_RECALCULATION">LIFETIME_RECALCULATION</option>
            </select>
          </div>
          <div>
            <label className="block font-medium mb-1">Referral Rate Type</label>
            <select value={cfgRefType} onChange={(e) => setCfgRefType(e.target.value as 'FIXED' | 'PERCENT')} className="w-full h-9 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]">
              <option value="FIXED">FIXED (₹)</option>
              <option value="PERCENT">PERCENT (%)</option>
            </select>
          </div>
          <div>
            <label className="block font-medium mb-1">Referral Rate Value</label>
            <input type="number" min="0" step="0.01" value={cfgRefVal} onChange={(e) => setCfgRefVal(e.target.value)} className="w-full h-9 px-2.5 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
          </div>
          <div>
            <label className="block font-medium mb-1">Maker-Checker Threshold (₹)</label>
            <input type="number" min="0" value={cfgApprovalThreshold} onChange={(e) => setCfgApprovalThreshold(e.target.value)} className="w-full h-9 px-2.5 font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
          </div>
          <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap gap-5 pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={cfgPaused} onChange={(e) => setCfgPaused(e.target.checked)} />
              Pause campaign issuance
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={cfgRequireBelow} onChange={(e) => setCfgRequireBelow(e.target.checked)} />
              Require approval below threshold too
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={cfgAllowManagerSubmit} onChange={(e) => setCfgAllowManagerSubmit(e.target.checked)} />
              Allow Manager to submit adjustment requests
            </label>
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="block font-medium mb-1">Audit Reason *</label>
            <input required value={cfgReason} onChange={(e) => setCfgReason(e.target.value)} placeholder="Why is this configuration changing?" className="w-full h-9 px-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <Button type="submit" variant="primary" loading={cfgSaving} icon={<CheckCircle2 className="h-4 w-4" />}>
              Save Configuration
            </Button>
          </div>
        </form>
      </CardBox>
    );
  }

  if (activeTab === 'expiry') {
    const visibleExp = expiryPag.pageItems(expiringCards);
    return (
      <CardBox title="Expiry Management" subtitle="Scratch cards expired or expiring within 14 days.">
        {sharedFilterBar({ showCampaign: true })}
        {expiringCards.length === 0 ? (
          <StateBanner kind="empty" message="No cards expired or expiring soon." />
        ) : (
          <div className="space-y-3">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-[#070D1F] text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Card ID</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Expires At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visibleExp.map((c) => (
                    <tr key={c.cardId}>
                      <td className="px-3 py-2 font-mono">{c.cardId}</td>
                      <td className="px-3 py-2">{c.customerName}</td>
                      <td className="px-3 py-2">{c.status}</td>
                      <td className="px-3 py-2 font-mono">{new Date(c.expiresAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <DataTablePagination
              totalItems={expiringCards.length}
              page={expiryPag.page}
              pageSize={expiryPag.pageSize}
              onPageChange={expiryPag.setPage}
              onPageSizeChange={expiryPag.setPageSize}
            />
          </div>
        )}
      </CardBox>
    );
  }

  if (activeTab === 'transactions') {
    const visible = ledgerPag.pageItems(filteredLedger);
    return (
      <CardBox title="Transaction History" subtitle="Append-only integer-paisa backed credit, redemption, reversal, adjustment, and expiry entries.">
        {sharedFilterBar({ showStaff: true })}
        {filteredLedger.length === 0 ? (
          <StateBanner kind="empty" message="No reward ledger entries match the current filters." />
        ) : (
          <div className="space-y-3">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-[#070D1F] text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Ledger ID</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Wallet</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2 text-right">Balance After</th>
                    <th className="px-3 py-2">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visible.map((e) => (
                    <tr key={e.ledgerId}>
                      <td className="px-3 py-2 font-mono">{e.ledgerId}</td>
                      <td className="px-3 py-2 font-mono">{e.customerId}</td>
                      <td className="px-3 py-2">{e.walletType}</td>
                      <td className="px-3 py-2">{e.entryType}</td>
                      <td className={`px-3 py-2 text-right font-mono font-semibold ${e.signedAmount >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                        {e.signedAmount >= 0 ? '+' : ''}{fmtCurrency(e.signedAmount)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">{fmtCurrency(e.balanceAfter)}</td>
                      <td className="px-3 py-2 text-slate-500 max-w-xs truncate">{e.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <DataTablePagination
              totalItems={filteredLedger.length}
              page={ledgerPag.page}
              pageSize={ledgerPag.pageSize}
              onPageChange={ledgerPag.setPage}
              onPageSizeChange={ledgerPag.setPageSize}
            />
          </div>
        )}
      </CardBox>
    );
  }

  if (activeTab === 'reports') {
    if (!isStaffLike) {
      return <StateBanner kind="denied" message="Reports & MIS require staff reporting permissions." />;
    }
    return (
      <CardBox
        title="Rewards & Referral MIS Reports"
        subtitle="Filter by date range to inspect scratch cards, referrals, discounts, and feedback analytics."
        right={
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" aria-label="Report from date" value={reportFrom} onChange={(e) => setReportFrom(e.target.value)} className="h-8 px-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
            <input type="date" aria-label="Report to date" value={reportTo} onChange={(e) => setReportTo(e.target.value)} className="h-8 px-2 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
            <input value={reportCustomer} onChange={(e) => setReportCustomer(e.target.value)} placeholder="Customer" className="h-8 px-2 text-xs w-28 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
            <input value={reportStaff} onChange={(e) => setReportStaff(e.target.value)} placeholder="Staff ID" className="h-8 px-2 text-xs w-24 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#070D1F]" />
            <Button size="sm" variant="primary" loading={reportLoading} onClick={() => void handleLoadReports()} icon={<BarChart3 className="h-3.5 w-3.5" />}>
              Generate Report
            </Button>
            {reportData && canExportCsv && (
              <Button
                size="sm"
                variant="outline"
                loading={exportingCsv}
                onClick={() => void handleExportReportsCsv()}
              >
                Export CSV
              </Button>
            )}
          </div>
        }
      >
        {!reportData ? (
          <StateBanner kind="empty" message="Click Generate Report to load server-aggregated rewards MIS analytics." />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="p-4 rounded-lg bg-slate-50 dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="font-bold">Scratch Summary</div>
              <div>Issued: {reportData.scratchSummary?.totalIssued ?? 0}</div>
              <div>Won: {reportData.scratchSummary?.winnersCount ?? 0} ({fmtCurrency(reportData.scratchSummary?.totalWonAmount)})</div>
              <div>Redeemed: {fmtCurrency(reportData.scratchSummary?.totalRedeemedAmount)}</div>
            </div>
            <div className="p-4 rounded-lg bg-slate-50 dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="font-bold">Referral Summary</div>
              <div>Events: {reportData.referralSummary?.totalEarningEvents ?? 0}</div>
              <div>Credited: {fmtCurrency(reportData.referralSummary?.totalCreditedAmount)}</div>
              <div>Reversed: {fmtCurrency(reportData.referralSummary?.totalReversedAmount)}</div>
            </div>
            <div className="p-4 rounded-lg bg-slate-50 dark:bg-[#070D1F] border border-slate-200 dark:border-slate-800 space-y-1">
              <div className="font-bold">Discount Granted</div>
              <div>Discounted Invoices: {reportData.discountSummary?.discountedInvoicesCount ?? 0}</div>
              <div>Total: {fmtCurrency(reportData.discountSummary?.totalRewardDiscountGranted)}</div>
            </div>
          </div>
        )}
      </CardBox>
    );
  }

  // activeTab === 'audit'
  if (!isAdmin) {
    return (
      <StateBanner
        kind="denied"
        message="Permission Denied: Reconciliation exceptions, SMS outbox, and security audit require Master Admin access."
      />
    );
  }
  return (
    <div className="space-y-4">
      <CardBox
        title="Read-Only Reconciliation & Exceptions"
        subtitle="Detects ledger/card mismatches, negative balances, duplicate keys, expired-active cards, orphan redemptions, and budget overruns. Never auto-modifies balances."
        right={
          <Button size="sm" variant="primary" loading={reconciling} onClick={() => void handleReconcile()} icon={<ShieldAlert className="h-3.5 w-3.5" />}>
            Run Reconciliation
          </Button>
        }
      >
        {exceptions.length === 0 ? (
          <StateBanner kind="empty" message="No reconciliation exceptions recorded." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-[#070D1F] text-slate-500">
                <tr>
                  <th className="px-3 py-2">Severity</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Message</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {excPag.pageItems(exceptions).map((ex) => (
                  <tr key={ex.exceptionId}>
                    <td className="px-3 py-2 font-bold">{ex.severity}</td>
                    <td className="px-3 py-2 font-mono">{ex.type}</td>
                    <td className="px-3 py-2">{ex.message}</td>
                    <td className="px-3 py-2">{ex.status}</td>
                    <td className="px-3 py-2 text-right">
                      {ex.status !== 'RESOLVED' && (
                        <Button size="sm" variant="outline" onClick={() => void handleResolveException(ex.exceptionId)}>
                          Resolve
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <DataTablePagination
              totalItems={exceptions.length}
              page={excPag.page}
              pageSize={excPag.pageSize}
              onPageChange={excPag.setPage}
              onPageSizeChange={excPag.setPageSize}
            />
          </div>
        )}
      </CardBox>

      <CardBox title="SMS Outbox (Masked Numbers)" subtitle="Isolated delivery queue with consent suppression, deduplication, and dead-letter protection.">
        {smsOutbox.length === 0 ? (
          <StateBanner kind="empty" message="No reward SMS messages queued." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-[#070D1F] text-slate-500">
                <tr>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">Template</th>
                  <th className="px-3 py-2">Recipient</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Attempts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {smsPag.pageItems(smsOutbox).map((s) => (
                  <tr key={s.outboxId}>
                    <td className="px-3 py-2">{s.category}</td>
                    <td className="px-3 py-2 font-mono">{s.templateKey}</td>
                    <td className="px-3 py-2 font-mono">{s.recipientMobile}</td>
                    <td className="px-3 py-2">{s.status}</td>
                    <td className="px-3 py-2 font-mono">{s.attempts}/{s.maxAttempts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <DataTablePagination
              totalItems={smsOutbox.length}
              page={smsPag.page}
              pageSize={smsPag.pageSize}
              onPageChange={smsPag.setPage}
              onPageSizeChange={smsPag.setPageSize}
            />
          </div>
        )}
      </CardBox>
    </div>
  );
};

export const REWARDS_TAB_META: Array<{ id: RewardsWorkspaceTab; label: string; icon: React.ReactNode }> = [
  { id: 'feedback', label: 'Feedback', icon: <CheckCircle2 className="h-3.5 w-3.5" /> },
  { id: 'dashboard', label: 'Rewards Dashboard', icon: <Gift className="h-3.5 w-3.5" /> },
  { id: 'scratch-cards', label: 'Digital Scratch Cards', icon: <Ticket className="h-3.5 w-3.5" /> },
  { id: 'wallets', label: 'Customer Rewards Wallet', icon: <Wallet className="h-3.5 w-3.5" /> },
  { id: 'pos-redemption', label: 'POS Reward Redemption', icon: <Sparkles className="h-3.5 w-3.5" /> },
  { id: 'campaigns', label: 'Reward Campaigns', icon: <Gift className="h-3.5 w-3.5" /> },
  { id: 'expiry', label: 'Expiry Management', icon: <Clock className="h-3.5 w-3.5" /> },
  { id: 'transactions', label: 'Transaction History', icon: <History className="h-3.5 w-3.5" /> },
  { id: 'reports', label: 'Reports & MIS', icon: <BarChart3 className="h-3.5 w-3.5" /> },
  { id: 'audit', label: 'Reward Audit & Security', icon: <ShieldAlert className="h-3.5 w-3.5" /> },
  { id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5" /> },
];
