import React from 'react';
import { FileText } from 'lucide-react';
import type { NormalizedRequiredDocument } from '../../shared/requiredDocuments';

export interface RequiredDocumentsNoticeProps {
  documents: NormalizedRequiredDocument[];
  compact?: boolean;
  className?: string;
}

/**
 * Reusable bilingual, information-only "Documents to Bring" notice box
 * rendered right below the service selector in Customer and Admin booking flows.
 * Contains zero file upload inputs or controls.
 */
export const RequiredDocumentsNotice: React.FC<RequiredDocumentsNoticeProps> = ({
  documents,
  compact = false,
  className = '',
}) => {
  if (!Array.isArray(documents) || documents.length === 0) return null;

  return (
    <div
      className={`rounded-lg border border-amber-300 dark:border-amber-700/70 bg-amber-50/80 dark:bg-amber-950/30 ${
        compact ? 'p-3 space-y-2' : 'p-3.5 space-y-2.5'
      } ${className}`}
      role="region"
      aria-label="Documents to bring for your appointment"
    >
      <div className="flex items-start gap-2">
        <FileText className="h-4 w-4 text-amber-800 dark:text-amber-300 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="text-xs font-bold text-amber-950 dark:text-amber-100 leading-snug">
            Please bring these documents for your appointment:
          </div>
          <div className="text-[11px] font-medium text-amber-900 dark:text-amber-200/90 leading-snug">
            অ্যাপয়েন্টমেন্টের সময় এই ডকুমেন্টগুলো অবশ্যই নিয়ে আসবেন:
          </div>
        </div>
      </div>

      <ul className={`grid grid-cols-1 ${compact ? '' : 'sm:grid-cols-2'} gap-2`}>
        {documents.map((doc, idx) => (
          <li
            key={`${doc.docKey || doc.label}-${idx}`}
            className="rounded border border-amber-200/90 dark:border-amber-800/70 bg-white/90 dark:bg-[#0B132B]/70 px-2.5 py-2 text-xs flex flex-col gap-0.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="font-semibold text-[#0B132B] dark:text-white leading-snug">
                {doc.label}
              </span>
              <span
                className={`text-[10px] font-mono font-bold uppercase tracking-wide px-1.5 py-0.5 rounded shrink-0 ${
                  doc.required
                    ? 'bg-[#0D2A6C]/10 text-[#0D2A6C] dark:bg-blue-950 dark:text-blue-200'
                    : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {doc.required ? 'Mandatory' : 'Optional'}
              </span>
            </div>
            {doc.category && (
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                {doc.category}
              </div>
            )}
            {doc.instructions && (
              <div className="text-[11px] text-amber-950/90 dark:text-amber-200/90 leading-snug">
                {doc.instructions}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};
