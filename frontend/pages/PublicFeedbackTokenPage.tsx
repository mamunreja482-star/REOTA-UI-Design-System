import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Gift,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Star,
} from 'lucide-react';
import { BRAND } from '../assets/brand';

export type FeedbackTokenErrorCode =
  | 'TOKEN_NOT_FOUND'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_ALREADY_USED'
  | 'DUPLICATE_FEEDBACK'
  | 'INVOICE_NOT_COMPLETED'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

interface ValidatedTokenInfo {
  valid: boolean;
  serviceName: string;
  invoiceRef: string;
  expiresAt: string;
}

interface RedactedScratchCard {
  cardId?: string;
  status?: string;
  expiresAt?: string;
  revealedPrizeAmount?: number | null;
}

interface SubmitSuccessData {
  feedbackNo: string;
  rating: number;
  isNegative?: boolean;
  rewardStatus?: 'ISSUED' | 'INELIGIBLE' | 'BLOCKED_SELF_REWARD' | string;
  scratchCard?: RedactedScratchCard | null;
}

interface BreakdownField {
  key: 'speed' | 'staff' | 'price' | 'quality' | 'accuracy';
  label: string;
}

const BREAKDOWN_FIELDS: ReadonlyArray<BreakdownField> = [
  { key: 'speed', label: 'Speed' },
  { key: 'staff', label: 'Staff Helpfulness' },
  { key: 'price', label: 'Pricing Transparency' },
  { key: 'quality', label: 'Service Quality' },
  { key: 'accuracy', label: 'Accuracy' },
];

/**
 * Extracts a raw feedback token from any supported public link shape:
 * - #feedback-token=<rawToken>   (canonical format returned by POST /api/erp/feedback/tokens)
 * - ?feedback-token=<rawToken> or ?feedbackToken=<rawToken>
 * - /feedback-token/<rawToken>
 */
export function parseFeedbackTokenFromLocation(loc?: {
  hash?: string;
  search?: string;
  pathname?: string;
}): string | null {
  const source =
    loc ?? (typeof window !== 'undefined' ? window.location : null);
  if (!source) return null;

  try {
    const hash = String(source.hash || '').replace(/^#/, '');
    if (hash) {
      const hashMatch = /(?:^|&)feedback-token=([^&]+)/i.exec(hash);
      if (hashMatch?.[1]) {
        return decodeURIComponent(hashMatch[1]).trim() || null;
      }
      const hashCamelMatch = /(?:^|&)feedbackToken=([^&]+)/i.exec(hash);
      if (hashCamelMatch?.[1]) {
        return decodeURIComponent(hashCamelMatch[1]).trim() || null;
      }
    }

    const params = new URLSearchParams(String(source.search || ''));
    const qTok = (
      params.get('feedback-token') ||
      params.get('feedbackToken') ||
      ''
    ).trim();
    if (qTok) return qTok;

    const pathMatch = /^\/feedback-token\/([^/]+)\/?$/i.exec(
      String(source.pathname || '')
    );
    if (pathMatch?.[1]) {
      return decodeURIComponent(pathMatch[1]).trim() || null;
    }
  } catch {
    return null;
  }

  return null;
}

function classifyError(
  status: number,
  code: string | undefined,
  fallbackMessage: string
): { code: FeedbackTokenErrorCode; title: string; message: string } {
  const upper = String(code || '').toUpperCase();
  if (upper === 'TOKEN_EXPIRED') {
    return {
      code: 'TOKEN_EXPIRED',
      title: 'This feedback link has expired',
      message:
        fallbackMessage ||
        'Feedback links expire after their validity window. Please ask the MUN COMPUTER desk for a new link if you still wish to share feedback.',
    };
  }
  if (upper === 'TOKEN_ALREADY_USED' || upper === 'DUPLICATE_FEEDBACK') {
    return {
      code: upper === 'DUPLICATE_FEEDBACK' ? 'DUPLICATE_FEEDBACK' : 'TOKEN_ALREADY_USED',
      title: 'Feedback already submitted',
      message:
        fallbackMessage ||
        'This single-use feedback link has already been used. Thank you for taking the time to share your experience.',
    };
  }
  if (upper === 'TOKEN_NOT_FOUND' || status === 404) {
    return {
      code: 'TOKEN_NOT_FOUND',
      title: 'Invalid feedback link',
      message:
        fallbackMessage ||
        'This feedback link could not be found or is incomplete. Please double-check the link you received.',
    };
  }
  if (upper === 'INVOICE_NOT_COMPLETED') {
    return {
      code: 'INVOICE_NOT_COMPLETED',
      title: 'Service not yet completed',
      message:
        fallbackMessage ||
        'Feedback can only be submitted once the associated service is marked Completed.',
    };
  }
  return {
    code: 'UNKNOWN_ERROR',
    title: 'Unable to load feedback link',
    message:
      fallbackMessage ||
      'Something went wrong while checking this feedback link. Please try again.',
  };
}

function formatExpiry(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

interface PublicFeedbackTokenPageProps {
  token: string;
}

export const PublicFeedbackTokenPage: React.FC<PublicFeedbackTokenPageProps> = ({
  token,
}) => {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'submitted'>(
    'loading'
  );
  const [tokenInfo, setTokenInfo] = useState<ValidatedTokenInfo | null>(null);
  const [errorInfo, setErrorInfo] = useState<{
    code: FeedbackTokenErrorCode;
    title: string;
    message: string;
  } | null>(null);

  const [rating, setRating] = useState<number>(0);
  const [hoverRating, setHoverRating] = useState<number>(0);
  const [ratingBreakdown, setRatingBreakdown] = useState<
    Partial<Record<BreakdownField['key'], number>>
  >({});
  const [comments, setComments] = useState<string>('');
  const [testimonialConsent, setTestimonialConsent] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitResult, setSubmitResult] = useState<SubmitSuccessData | null>(null);

  const validateToken = useCallback(async () => {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) {
      setErrorInfo(classifyError(404, 'TOKEN_NOT_FOUND', 'Invalid feedback link.'));
      setPhase('error');
      return;
    }

    setPhase('loading');
    setErrorInfo(null);
    try {
      const res = await fetch(
        `/api/public/feedback-token/${encodeURIComponent(cleanToken)}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        }
      );
      const body = (await res.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        data?: ValidatedTokenInfo & { code?: string };
        error?: { code?: string; message?: string };
      } | null;

      if (!res.ok || !body?.success || !body.data?.valid) {
        const code = body?.error?.code || body?.data?.code;
        const message = body?.error?.message || body?.message || '';
        setErrorInfo(classifyError(res.status, code, message));
        setPhase('error');
        return;
      }

      setTokenInfo({
        valid: true,
        serviceName: String(body.data.serviceName || 'General Service'),
        invoiceRef: String(body.data.invoiceRef || ''),
        expiresAt: String(body.data.expiresAt || ''),
      });
      setPhase('ready');
    } catch {
      setErrorInfo({
        code: 'NETWORK_ERROR',
        title: 'Connection error',
        message: 'Could not reach MUN COMPUTER right now. Please check your internet connection and try again.',
      });
      setPhase('error');
    }
  }, [token]);

  useEffect(() => {
    void validateToken();
  }, [validateToken]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (rating < 1 || rating > 10) {
      setFormError('Please select a rating between 1 and 10 stars before submitting.');
      return;
    }

    setSubmitting(true);
    try {
      const cleanBreakdown: Record<string, number> = {};
      for (const field of BREAKDOWN_FIELDS) {
        const v = ratingBreakdown[field.key];
        if (typeof v === 'number' && v >= 1 && v <= 5) {
          cleanBreakdown[field.key] = Math.round(v);
        }
      }

      const res = await fetch(
        `/api/public/feedback-token/${encodeURIComponent(String(token || '').trim())}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            rating: Math.round(rating),
            comments: comments.trim(),
            testimonialConsent,
            ...(Object.keys(cleanBreakdown).length > 0
              ? { ratingBreakdown: cleanBreakdown }
              : {}),
          }),
        }
      );

      const body = (await res.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        data?: SubmitSuccessData & { code?: string };
        error?: { code?: string; message?: string };
      } | null;

      if (!res.ok || !body?.success || !body.data) {
        const code = body?.error?.code || body?.data?.code;
        const message = body?.error?.message || body?.message || '';
        const upper = String(code || '').toUpperCase();
        if (
          upper === 'TOKEN_EXPIRED' ||
          upper === 'TOKEN_ALREADY_USED' ||
          upper === 'TOKEN_NOT_FOUND' ||
          upper === 'DUPLICATE_FEEDBACK' ||
          upper === 'INVOICE_NOT_COMPLETED'
        ) {
          setErrorInfo(classifyError(res.status, upper, message));
          setPhase('error');
          return;
        }
        setFormError(message || 'Unable to submit your feedback. Please try again.');
        return;
      }

      setSubmitResult(body.data);
      setPhase('submitted');
    } catch {
      setFormError(
        'Connection error while submitting your feedback. Please check your internet connection and try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const activeStar = hoverRating || rating;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 flex flex-col">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-2xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={BRAND.logoPath}
              alt={BRAND.name}
              className="h-9 w-auto max-w-[120px] object-contain shrink-0"
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold tracking-tight truncate">
                {BRAND.name}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Customer Feedback
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400 shrink-0">
            <ShieldCheck className="w-4 h-4" />
            <span>Single-use private link</span>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-8 sm:py-10">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden">
          {phase === 'loading' && (
            <div className="px-6 py-16 text-center space-y-3">
              <Loader2 className="w-7 h-7 animate-spin text-slate-500 mx-auto" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                Verifying your feedback link...
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Checking link validity without accessing any personal details.
              </p>
            </div>
          )}

          {phase === 'error' && errorInfo && (
            <div className="px-6 py-12 text-center space-y-4">
              {errorInfo.code === 'TOKEN_EXPIRED' ? (
                <Clock className="w-10 h-10 text-amber-600 dark:text-amber-400 mx-auto" />
              ) : errorInfo.code === 'TOKEN_ALREADY_USED' ||
                errorInfo.code === 'DUPLICATE_FEEDBACK' ? (
                <CheckCircle2 className="w-10 h-10 text-emerald-600 dark:text-emerald-400 mx-auto" />
              ) : (
                <AlertCircle className="w-10 h-10 text-red-600 dark:text-red-400 mx-auto" />
              )}
              <div className="space-y-1.5 max-w-md mx-auto">
                <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {errorInfo.title}
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {errorInfo.message}
                </p>
              </div>
              {errorInfo.code === 'NETWORK_ERROR' || errorInfo.code === 'UNKNOWN_ERROR' ? (
                <button
                  type="button"
                  onClick={() => void validateToken()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <RefreshCw className="w-4 h-4" />
                  Try again
                </button>
              ) : null}
            </div>
          )}

          {phase === 'ready' && tokenInfo && (
            <form onSubmit={handleSubmit} className="divide-y divide-slate-200 dark:divide-slate-800">
              <div className="px-6 py-5 bg-slate-50/70 dark:bg-slate-800/40">
                <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Share your feedback
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                  Your honest rating helps us improve service at {BRAND.name}.
                </p>
                <dl className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Service</dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5 break-words">
                      {tokenInfo.serviceName}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Reference</dt>
                    <dd className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5 break-all">
                      {tokenInfo.invoiceRef}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 dark:text-slate-400">Link expires</dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                      {formatExpiry(tokenInfo.expiresAt)}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="px-6 py-6 space-y-6">
                <div>
                  <label className="block text-sm font-medium text-slate-900 dark:text-slate-100">
                    Overall Rating <span className="text-red-600">*</span>
                  </label>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Select 1 (Poor) to 10 (Excellent).
                  </p>
                  <div
                    className="mt-3 flex flex-wrap items-center gap-1.5"
                    role="radiogroup"
                    aria-label="Overall rating out of 10"
                    onMouseLeave={() => setHoverRating(0)}
                  >
                    {Array.from({ length: 10 }, (_, idx) => idx + 1).map((num) => {
                      const selected = rating === num;
                      const lit = num <= activeStar;
                      return (
                        <button
                          key={num}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          aria-label={`${num} out of 10 stars`}
                          onMouseEnter={() => setHoverRating(num)}
                          onClick={() => {
                            setRating(num);
                            setFormError(null);
                          }}
                          className={`w-10 h-10 rounded-lg border flex flex-col items-center justify-center transition-colors focus:outline-none focus:ring-2 focus:ring-red-600 ${
                            lit
                              ? 'bg-amber-50 border-amber-400 text-amber-600 dark:bg-amber-950/50 dark:border-amber-600 dark:text-amber-400'
                              : 'bg-white border-slate-200 text-slate-400 hover:border-slate-300 dark:bg-slate-900 dark:border-slate-700'
                          }`}
                        >
                          <Star
                            className="w-4 h-4"
                            fill={lit ? 'currentColor' : 'none'}
                          />
                          <span className="text-[10px] leading-none mt-0.5 font-medium">
                            {num}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {rating > 0 && (
                    <p className="mt-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                      Selected: {rating} / 10
                    </p>
                  )}
                </div>

                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Detailed Ratings <span className="text-xs font-normal text-slate-500">(optional, 1–5)</span>
                  </p>
                  <div className="mt-3 space-y-2.5">
                    {BREAKDOWN_FIELDS.map((field) => {
                      const value = ratingBreakdown[field.key] ?? 0;
                      return (
                        <div
                          key={field.key}
                          className="flex flex-wrap items-center justify-between gap-2 text-sm"
                        >
                          <span className="text-slate-700 dark:text-slate-300">
                            {field.label}
                          </span>
                          <div className="flex items-center gap-1">
                            {[1, 2, 3, 4, 5].map((n) => (
                              <button
                                key={n}
                                type="button"
                                aria-label={`${field.label}: ${n} out of 5`}
                                onClick={() =>
                                  setRatingBreakdown((prev) => ({
                                    ...prev,
                                    [field.key]: prev[field.key] === n ? undefined : n,
                                  }))
                                }
                                className={`w-8 h-8 rounded border text-xs font-medium transition-colors ${
                                  n <= value
                                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                                    : 'border-slate-200 text-slate-500 hover:border-slate-400 dark:border-slate-700 dark:text-slate-400'
                                }`}
                              >
                                {n}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="public-feedback-comments"
                    className="block text-sm font-medium text-slate-900 dark:text-slate-100"
                  >
                    Comments <span className="text-xs font-normal text-slate-500">(optional)</span>
                  </label>
                  <textarea
                    id="public-feedback-comments"
                    rows={4}
                    maxLength={1000}
                    value={comments}
                    onChange={(e) => setComments(e.target.value)}
                    placeholder="Tell us what went well or how we can serve you better..."
                    className="mt-1.5 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-red-600 focus:border-red-600"
                  />
                  <p className="mt-1 text-right text-xs text-slate-500 dark:text-slate-400">
                    {comments.length} / 1000
                  </p>
                </div>

                <label className="flex items-start gap-3 p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={testimonialConsent}
                    onChange={(e) => setTestimonialConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-red-700 focus:ring-red-600"
                  />
                  <span className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                    I consent to my comment and rating being displayed publicly as a verified
                    review (without my mobile number, email, or customer ID). Leave unchecked to
                    keep your feedback private.
                  </span>
                </label>

                {formError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 dark:border-red-900/60 dark:bg-red-950/40 px-3.5 py-2.5 text-sm text-red-800 dark:text-red-200"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="pt-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Submitting uses this single-use link once. No SMS will be sent.
                  </p>
                  <button
                    type="submit"
                    disabled={submitting || rating < 1}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-red-700 hover:bg-red-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 text-white text-sm font-semibold transition-colors shrink-0"
                  >
                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    {submitting ? 'Submitting...' : 'Submit Feedback'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {phase === 'submitted' && submitResult && (
            <div className="px-6 py-12 text-center space-y-5">
              <CheckCircle2 className="w-12 h-12 text-emerald-600 dark:text-emerald-400 mx-auto" />
              <div className="space-y-1.5 max-w-md mx-auto">
                <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
                  Thank you for your feedback
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Your rating of <strong>{submitResult.rating} / 10</strong> has been recorded
                  with reference <span className="font-mono font-medium">{submitResult.feedbackNo}</span>.
                </p>
              </div>

              {submitResult.rewardStatus === 'ISSUED' && submitResult.scratchCard && (
                <div className="max-w-sm mx-auto rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 text-left flex items-start gap-3">
                  <Gift className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="text-xs text-amber-900 dark:text-amber-200 space-y-1">
                    <p className="font-semibold">Reward scratch card issued</p>
                    <p>
                      Card ID:{' '}
                      <span className="font-mono">
                        {submitResult.scratchCard.cardId || 'Issued'}
                      </span>
                    </p>
                    <p>
                      Eligible feedback receives the same rating-neutral reward draw regardless of
                      score.
                    </p>
                  </div>
                </div>
              )}

              {submitResult.rewardStatus === 'BLOCKED_SELF_REWARD' && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Feedback saved. Rewards are not issued for internal staff accounts.
                </p>
              )}

              <p className="text-xs text-slate-500 dark:text-slate-400">
                You may safely close this page. This link has now been used.
              </p>
            </div>
          )}
        </div>
      </main>

      <footer className="py-5 text-center text-xs text-slate-500 dark:text-slate-400">
        {BRAND.copyrightNotice}
      </footer>
    </div>
  );
};
