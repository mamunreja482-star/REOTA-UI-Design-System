import React, { useRef, useState } from 'react';
import { Check, Copy, Link2, X } from 'lucide-react';
import { Button } from './Button';
import { erpApi } from '../services/erpApi';
import { extractFriendlyErrorMessage } from '../services/firebase';
import { formatDateTimeIST } from '../services/formatters';

interface FeedbackLinkGeneratorProps {
  customerId: string;
  applicationNo?: string;
  invoiceNo?: string;
  cscOrderId?: string;
  serviceName?: string;
  onShowToast: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface GeneratedLinkState {
  url: string;
  expiresAt: string;
}

/**
 * Staff-only control to create a single-use feedback link and copy it manually.
 * Never sends SMS automatically and never persists the raw link in browser storage.
 */
export const FeedbackLinkGenerator: React.FC<FeedbackLinkGeneratorProps> = ({
  customerId,
  applicationNo,
  invoiceNo,
  cscOrderId,
  serviceName,
  onShowToast,
}) => {
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [generated, setGenerated] = useState<GeneratedLinkState | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleCreate = async () => {
    if (creating) return;
    setCreating(true);
    setCopied(false);
    try {
      const res = await erpApi.createFeedbackRequestToken({
        customerId,
        applicationNo,
        invoiceNo,
        cscOrderId,
        serviceName,
      });
      const rawHash = String(res.data.feedbackUrl || '').replace(/^\/+/, '');
      const fullUrl =
        typeof window !== 'undefined' && window.location?.origin
          ? `${window.location.origin}/${rawHash}`
          : res.data.feedbackUrl;
      setGenerated({
        url: fullUrl,
        expiresAt: res.data.expiresAt,
      });
      onShowToast(
        'success',
        'Feedback Link Created',
        'Single-use link ready to copy. No SMS was sent automatically.'
      );
    } catch (err) {
      onShowToast('error', 'Link Creation Failed', extractFriendlyErrorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!generated?.url) return;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(generated.url);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok && inputRef.current) {
      try {
        inputRef.current.focus();
        inputRef.current.select();
        ok = typeof document.execCommand === 'function' && document.execCommand('copy');
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      onShowToast('success', 'Link Copied', 'Feedback link copied to clipboard.');
      window.setTimeout(() => setCopied(false), 2500);
    } else {
      onShowToast('info', 'Copy Manually', 'Select the link box and press Ctrl+C to copy.');
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        loading={creating}
        disabled={creating}
        onClick={() => void handleCreate()}
        icon={<Link2 className="h-3.5 w-3.5" />}
        data-testid="create-feedback-link-btn"
      >
        Create feedback link
      </Button>

      {generated && (
        <div
          className="w-full basis-full mt-2 rounded-lg border border-blue-200 dark:border-blue-800/80 bg-blue-50/70 dark:bg-blue-950/30 p-3 flex flex-col gap-2"
          data-testid="feedback-link-result"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-[#0B132B] dark:text-slate-100">
                Single-use feedback link (valid until {formatDateTimeIST(generated.expiresAt)})
              </p>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                No SMS is sent automatically. Copy and share this link manually with the customer.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setGenerated(null);
                setCopied(false);
              }}
              aria-label="Close feedback link box"
              className="p-1 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-blue-100 dark:hover:bg-blue-900/40"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              readOnly
              value={generated.url}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Generated single-use feedback link"
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <Button
              size="sm"
              variant="primary"
              onClick={() => void handleCopy()}
              icon={copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              data-testid="copy-feedback-link-btn"
            >
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      )}
    </>
  );
};
