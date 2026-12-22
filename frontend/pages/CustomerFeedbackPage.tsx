import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Plus,
  RefreshCw,
  Search,
  Star,
} from 'lucide-react';
import { UserProfile } from '../modules/types';
import { erpApi } from '../services/erpApi';
import { normalizeFeedbackDisplayStatus, type FeedbackRecord } from '../services/erpFirestore';
import { extractFriendlyErrorMessage } from '../services/firebase';
import { Button } from '../components/Button';
import { usePagination } from '../hooks/usePagination';
import { DataTablePagination } from '../components/DataTablePagination';
import {
  REWARDS_TAB_META,
  RewardsWorkspacePanels,
  canAccessRewardsTab,
  classifyRequestErrorKind,
  type RewardsWorkspaceTab,
} from './rewards/RewardsWorkspacePanels';

export function resolveRatingFilterBounds(option: string): {
  minRating?: number;
  maxRating?: number;
} {
  switch (option) {
    case '1':
      return { minRating: 1, maxRating: 4 };
    case '5':
      return { minRating: 5, maxRating: 6 };
    case '7':
      return { minRating: 7, maxRating: 8 };
    case '9':
      return { minRating: 9, maxRating: 10 };
    default:
      return {};
  }
}

export function isNegativeFeedbackRecord(item: Pick<FeedbackRecord, 'rating' | 'isNegative'>): boolean {
  return typeof item.isNegative === 'boolean' ? item.isNegative : Number(item.rating ?? 10) <= 4;
}

export type FeedbackSidebarTab = RewardsWorkspaceTab;

export const ALLOWED_TABS: FeedbackSidebarTab[] = [
  'feedback',
  'dashboard',
  'scratch-cards',
  'wallets',
  'pos-redemption',
  'campaigns',
  'expiry',
  'transactions',
  'reports',
  'audit',
  'settings',
];

const TAB_META: Record<FeedbackSidebarTab, { title: string; description: string }> = {
  transactions: {
    title: 'Transaction History',
    description:
      'Immutable reward ledger history showing append-only credit, redemption, reversal, adjustment, and expiry entries.',
  },
  feedback: {
    title: 'Feedback',
    description:
      '10-star customer feedback submissions, rating analytics, search filters, and staff review tracking.',
  },
  dashboard: {
    title: 'Rewards Dashboard',
    description:
      'Live daily scratch pool allocation, aggregate reward liabilities, referral earnings, and feedback KPIs.',
  },
  'scratch-cards': {
    title: 'Digital Scratch Cards',
    description:
      'Issued digital scratch cards, reveal status, expiry tracking, and redacted prize status (unrevealed prizes stay hidden).',
  },
  wallets: {
    title: 'Customer Rewards Wallet',
    description:
      'Non-cash scratch and referral reward wallet lookup, balances, and maker-checker adjustments.',
  },
  'pos-redemption': {
    title: 'POS Reward Redemption',
    description:
      'Preview eligible invoice reward discounts and apply non-cash wallet redemptions at billing.',
  },
  campaigns: {
    title: 'Reward Campaigns',
    description:
      'Active reward campaigns, probability rules, bonus tiers, and campaign audit logs.',
  },
  expiry: {
    title: 'Expiry Management',
    description:
      'Upcoming reward expirations, expired wallet balances, and expiry visibility.',
  },
  reports: {
    title: 'Reports & MIS',
    description:
      'Feedback, scratch card, referral, and discount MIS summaries with permission-gated CSV export.',
  },
  audit: {
    title: 'Reward Audit & Security',
    description:
      'Read-only reconciliation exceptions, masked SMS outbox delivery log, and security oversight.',
  },
  settings: {
    title: 'Settings',
    description:
      'Master Admin policy configuration, daily pool caps, expiry days, and maker-checker thresholds.',
  },
};

function normalizeTab(tab?: string): FeedbackSidebarTab {
  if (tab && (ALLOWED_TABS as string[]).includes(tab)) {
    return tab as FeedbackSidebarTab;
  }
  return 'feedback';
}

interface CustomerFeedbackPageProps {
  currentUser: UserProfile;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  initialTab?: FeedbackSidebarTab;
}

const FeedbackPanel: React.FC<{
  currentUser: UserProfile;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}> = ({ currentUser, onShowToast }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'error' | 'denied' | 'network'>('error');
  const [feedbacks, setFeedbacks] = useState<FeedbackRecord[]>([]);
  const [analytics, setAnalytics] = useState<{
    totalCount: number;
    averageRating: number;
    reviewedCount: number;
    pendingCount: number;
    serviceBreakdown: Array<{ serviceName: string; count: number; avgRating: number }>;
  } | null>(null);

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [ratingFilter, setRatingFilter] = useState('ALL');
  const [showCreate, setShowCreate] = useState(false);

  const [customerName, setCustomerName] = useState(
    currentUser.role === 'CUSTOMER' ? currentUser.fullName : ''
  );
  const [mobile, setMobile] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [rating, setRating] = useState(10);
  const [comments, setComments] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const feedbackIdemRef = useRef<{ signature: string; key: string } | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const pagination = usePagination({
    totalItems: feedbacks.length,
    moduleKey: 'feedback',
    resetDeps: [query, statusFilter, ratingFilter],
  });

  const loadFeedback = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorKind('error');
    try {
      const ratingBounds = resolveRatingFilterBounds(ratingFilter);
      const res = await erpApi.getFeedbackAnalytics({
        q: query.trim() || undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        minRating: ratingBounds.minRating,
        maxRating: ratingBounds.maxRating,
      });
      setFeedbacks(res?.data?.feedbacks ?? []);
      setAnalytics(res?.data?.analytics ?? null);
    } catch (err) {
      setErrorKind(classifyRequestErrorKind(err));
      setError(extractFriendlyErrorMessage(err, 'Failed to load customer feedback.'));
    } finally {
      setLoading(false);
    }
  }, [query, statusFilter, ratingFilter]);

  useEffect(() => {
    void loadFeedback();
  }, [loadFeedback]);

  const isAdminPanelVisible = currentUser.role !== 'CUSTOMER';
  const negativeFeedbacks = isAdminPanelVisible
    ? feedbacks.filter((fb) => isNegativeFeedbackRecord(fb))
    : [];
  const paginatedFeedbacks = pagination.pageItems(feedbacks);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      const fbPayload = {
        customerName: customerName.trim(),
        mobile: mobile.trim(),
        serviceName: serviceName.trim() || 'General Service',
        invoiceNo: invoiceNo.trim() || undefined,
        rating,
        comments: comments.trim(),
      };
      const sig = JSON.stringify(fbPayload);
      if (!feedbackIdemRef.current || feedbackIdemRef.current.signature !== sig) {
        feedbackIdemRef.current = { signature: sig, key: `fd-${crypto.randomUUID()}` };
      }
      await erpApi.createFeedback(fbPayload, { idempotencyKey: feedbackIdemRef.current.key });
      feedbackIdemRef.current = null;
      onShowToast('success', 'Feedback submitted', 'Thank you — feedback has been recorded.');
      setShowCreate(false);
      setCustomerName(currentUser.role === 'CUSTOMER' ? currentUser.fullName : '');
      setMobile('');
      setServiceName('');
      setInvoiceNo('');
      setRating(10);
      setComments('');
      await loadFeedback();
    } catch (err) {
      onShowToast('error', 'Submission failed', extractFriendlyErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleReviewed = async (item: FeedbackRecord) => {
    setTogglingId(item.id);
    try {
      await erpApi.toggleFeedbackReviewed(item.id, !item.reviewed);
      await loadFeedback();
    } catch (err) {
      onShowToast('error', 'Update failed', extractFriendlyErrorMessage(err));
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {analytics && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="text-[11px] font-medium text-slate-500">Total Feedback</div>
            <div className="text-2xl font-bold text-[#0B132B] dark:text-white tabular-nums mt-1">
              {analytics.totalCount}
            </div>
          </div>
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="text-[11px] font-medium text-slate-500">Average Rating</div>
            <div className="text-2xl font-bold text-[#0B132B] dark:text-white tabular-nums mt-1 flex items-center gap-1.5">
              <span>{Number(analytics.averageRating ?? 0).toFixed(1)}/10</span>
              <Star className="h-4 w-4 text-amber-500 fill-amber-500" />
            </div>
          </div>
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="text-[11px] font-medium text-slate-500">Reviewed</div>
            <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
              {analytics.reviewedCount}
            </div>
          </div>
          <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="text-[11px] font-medium text-slate-500">Pending Review</div>
            <div className="text-2xl font-bold text-amber-700 dark:text-amber-400 tabular-nums mt-1">
              {analytics.pendingCount}
            </div>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
            <div className="relative flex-1 max-w-xs">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search customer, mobile, service..."
                className="w-full h-9 pl-8 pr-3 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-9 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md"
            >
              <option value="ALL">All Status</option>
              <option value="Submitted">Pending Review</option>
              <option value="Reviewed">Reviewed</option>
              <option value="Archived">Archived</option>
            </select>
            <select
              aria-label="Filter by rating"
              value={ratingFilter}
              onChange={(e) => setRatingFilter(e.target.value)}
              className="h-9 px-2.5 text-xs bg-white dark:bg-[#070D1F] border border-slate-200 dark:border-slate-700 rounded-md"
            >
              <option value="ALL">All Ratings</option>
              <option value="1">1–4 Stars (Negative)</option>
              <option value="5">5–6 Stars</option>
              <option value="7">7–8 Stars</option>
              <option value="9">9–10 Stars</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={loadFeedback}
              loading={loading}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Refresh
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => setShowCreate((v) => !v)}
              icon={<Plus className="h-3.5 w-3.5" />}
            >
              {showCreate ? 'Close Form' : 'Record Feedback'}
            </Button>
          </div>
        </div>

        {showCreate && (
          <form
            onSubmit={handleSubmit}
            className="border border-slate-200 dark:border-slate-700 rounded-lg p-4 bg-slate-50/70 dark:bg-[#070D1F] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs"
          >
            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                Customer Name *
              </label>
              <input
                required
                minLength={2}
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                className="w-full h-9 px-2.5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                10-Digit Mobile *
              </label>
              <input
                required
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                placeholder="e.g. 9876543210"
                className="w-full h-9 px-2.5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                Service Name
              </label>
              <input
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
                placeholder="e.g. PAN Card / Passport"
                className="w-full h-9 px-2.5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                Invoice / Reference No.
              </label>
              <input
                value={invoiceNo}
                onChange={(e) => setInvoiceNo(e.target.value)}
                className="w-full h-9 px-2.5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                Rating (1–10 Stars) *
              </label>
              <input
                type="number"
                min={1}
                max={10}
                required
                value={rating}
                onChange={(e) => setRating(Number(e.target.value))}
                className="w-full h-9 px-2.5 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block font-medium text-slate-600 dark:text-slate-300 mb-1">
                Comments
              </label>
              <textarea
                rows={2}
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                className="w-full px-2.5 py-2 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-700 rounded-md"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setShowCreate(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" variant="primary" loading={submitting}>
                Submit Feedback
              </Button>
            </div>
          </form>
        )}

        {error && (
          <div className="p-4 rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/30 dark:border-red-900 flex flex-wrap items-center justify-between gap-2 text-xs text-red-700 dark:text-red-300">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                {errorKind === 'denied'
                  ? `Permission Denied: ${error}`
                  : errorKind === 'network'
                    ? `Network error: ${error}`
                    : error}
              </span>
            </div>
            {errorKind !== 'denied' && (
              <Button size="sm" variant="outline" onClick={() => void loadFeedback()}>
                Retry
              </Button>
            )}
          </div>
        )}

        {isAdminPanelVisible && negativeFeedbacks.length > 0 && (
          <section
            aria-label="Negative Feedback Admin Panel"
            className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/20 p-3.5 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-red-800 dark:text-red-300">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Negative Feedback Alerts (Rating 1–4 / 10)</span>
                <span className="px-2 py-0.5 rounded bg-red-200/80 dark:bg-red-900 text-red-900 dark:text-red-100 text-[10px] font-semibold tabular-nums">
                  {negativeFeedbacks.length}
                </span>
              </div>
              <span className="text-[11px] text-red-700 dark:text-red-300/90">
                Admin follow-up queue · 1-star submissions stay equally eligible for token rewards
              </span>
            </div>
            <div className="divide-y divide-red-200/60 dark:divide-red-900/50 text-xs">
              {negativeFeedbacks.slice(0, 5).map((fb) => {
                const displayStatus = normalizeFeedbackDisplayStatus(fb.status, fb.reviewed);
                return (
                  <div key={`neg-${fb.id}`} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono text-[11px] text-red-900 dark:text-red-200 mr-2">
                        {fb.feedbackNo}
                      </span>
                      <span className="font-semibold text-[#0B132B] dark:text-white mr-2">
                        {fb.customerName}
                      </span>
                      <span className="font-semibold text-red-700 dark:text-red-300 tabular-nums mr-2">
                        {fb.rating}/10
                      </span>
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white/80 dark:bg-[#0B132B] border border-red-200 dark:border-red-800 text-red-800 dark:text-red-200">
                        {displayStatus}
                      </span>
                      {fb.comments && (
                        <div className="text-[11px] text-slate-700 dark:text-slate-300 mt-0.5 truncate max-w-xl">
                          {fb.comments}
                        </div>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      loading={togglingId === fb.id}
                      onClick={() => handleToggleReviewed(fb)}
                    >
                      {fb.reviewed ? 'Reopen' : 'Mark Reviewed'}
                    </Button>
                  </div>
                );
              })}
              {negativeFeedbacks.length > 5 && (
                <div className="pt-2 text-[11px] text-red-700 dark:text-red-300">
                  Showing 5 of {negativeFeedbacks.length} negative records. Use the &ldquo;1–4 Stars (Negative)&rdquo; filter above to review all.
                </div>
              )}
            </div>
          </section>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 pr-3">Ref</th>
                <th className="py-2 px-2">Customer</th>
                <th className="py-2 px-2">Service</th>
                <th className="py-2 px-2">Rating</th>
                <th className="py-2 px-2">Comments</th>
                <th className="py-2 px-2">Status</th>
                {currentUser.role !== 'CUSTOMER' && <th className="py-2 pl-2 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {paginatedFeedbacks.map((fb) => {
                const displayStatus = normalizeFeedbackDisplayStatus(fb.status, fb.reviewed);
                const breakdownEntries =
                  fb.ratingBreakdown && typeof fb.ratingBreakdown === 'object'
                    ? Object.entries(fb.ratingBreakdown).filter(
                        ([, v]) => Number.isFinite(Number(v)) && Number(v) >= 1 && Number(v) <= 5
                      )
                    : [];
                return (
                <tr key={fb.id}>
                  <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {fb.feedbackNo}
                  </td>
                  <td className="py-2.5 px-2">
                    <div className="font-medium text-[#0B132B] dark:text-white">{fb.customerName}</div>
                    <div className="text-[11px] text-slate-500 font-mono">{fb.mobile}</div>
                  </td>
                  <td className="py-2.5 px-2 text-slate-700 dark:text-slate-300">{fb.serviceName}</td>
                  <td className="py-2.5 px-2 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 font-semibold tabular-nums ${
                        isNegativeFeedbackRecord(fb) ? 'text-red-700 dark:text-red-400' : ''
                      }`}
                    >
                      <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />
                      {fb.rating}/10
                    </span>
                    {breakdownEntries.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {breakdownEntries.map(([k, v]) => (
                          <span
                            key={k}
                            className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 capitalize tabular-nums"
                          >
                            {k}: {Number(v)}/5
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-2 max-w-xs text-slate-600 dark:text-slate-300">
                    {fb.comments || '—'}
                  </td>
                  <td className="py-2.5 px-2 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold ${
                        displayStatus === 'Reviewed'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                          : displayStatus === 'Archived'
                            ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                      }`}
                    >
                      {displayStatus === 'Reviewed' && <CheckCircle2 className="h-3 w-3" />}
                      {displayStatus}
                    </span>
                  </td>
                  {currentUser.role !== 'CUSTOMER' && (
                    <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                      <Button
                        size="sm"
                        variant="outline"
                        loading={togglingId === fb.id}
                        onClick={() => handleToggleReviewed(fb)}
                      >
                        {fb.reviewed ? 'Reopen' : 'Mark Reviewed'}
                      </Button>
                    </td>
                  )}
                </tr>
                );
              })}
              {!loading && feedbacks.length === 0 && (
                <tr>
                  <td
                    colSpan={currentUser.role !== 'CUSTOMER' ? 7 : 6}
                    className="py-8 text-center text-slate-500"
                  >
                    No customer feedback records found.
                  </td>
                </tr>
              )}
              {loading && (
                <tr>
                  <td
                    colSpan={currentUser.role !== 'CUSTOMER' ? 7 : 6}
                    className="py-8 text-center text-slate-500"
                  >
                    Loading feedback records...
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {feedbacks.length > 0 && (
          <DataTablePagination
            page={pagination.page}
            totalItems={feedbacks.length}
            pageSize={pagination.pageSize}
            onPageChange={pagination.setPage}
            onPageSizeChange={pagination.setPageSize}
            ariaLabel="Customer feedback pagination"
          />
        )}
      </div>
    </div>
  );
};

export const CustomerFeedbackPage: React.FC<CustomerFeedbackPageProps> = ({
  currentUser,
  onShowToast,
  initialTab,
}) => {
  const [activeTab, setActiveTab] = useState<FeedbackSidebarTab>(() => normalizeTab(initialTab));

  useEffect(() => {
    if (initialTab) {
      setActiveTab(normalizeTab(initialTab));
    }
  }, [initialTab]);

  const visibleTabs = REWARDS_TAB_META.filter((t) => canAccessRewardsTab(currentUser, t.id));
  const currentTabAllowed = canAccessRewardsTab(currentUser, activeTab);
  const meta = TAB_META[activeTab];

  return (
    <div className="space-y-5 max-w-6xl mx-auto pb-12">
      {/* Header Branding Banner */}
      <div className="bg-[#0B1630] text-white rounded-xl p-5 sm:p-7 shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-600/30 border border-blue-400/30 text-blue-300 text-xs font-semibold mb-3">
            <Building2 className="h-3.5 w-3.5" /> MUN COMPUTER · Feedback &amp; Rewards
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">{meta.title}</h1>
          <p className="text-xs sm:text-sm text-neutral-300 mt-1 max-w-xl">{meta.description}</p>
          <div className="mt-3 text-xs font-mono text-[#D9BC7C]">
            One Place, Every Digital Solution.
          </div>
        </div>
      </div>

      {/* Responsive In-Page Tab Bar (11 Tabs, Permission-Aware; Backend Enforces Security) */}
      <nav
        aria-label="Feedback and Rewards tabs"
        className="flex gap-1.5 overflow-x-auto pb-1 border-b border-slate-200 dark:border-slate-800"
      >
        {visibleTabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-md whitespace-nowrap border-b-2 transition-colors cursor-pointer shrink-0 ${
                isActive
                  ? 'border-[#0D2A6C] bg-white dark:bg-[#0B132B] text-[#0D2A6C] dark:text-blue-300 font-semibold'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-[#0B132B] dark:hover:text-white hover:bg-slate-100/70 dark:hover:bg-slate-800/60'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Main Content Area */}
      {!currentTabAllowed ? (
        <div className="p-8 text-center rounded-xl border border-dashed border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/20 space-y-2">
          <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
            Permission Denied
          </p>
          <p className="text-xs text-amber-800 dark:text-amber-300 max-w-md mx-auto">
            Your account does not have permission to open &ldquo;{meta.title}&rdquo;. Access is enforced on the server as well.
          </p>
        </div>
      ) : activeTab === 'feedback' ? (
        <FeedbackPanel currentUser={currentUser} onShowToast={onShowToast} />
      ) : (
        <RewardsWorkspacePanels
          activeTab={activeTab}
          currentUser={currentUser}
          onShowToast={onShowToast}
        />
      )}
    </div>
  );
};
