import React, { useId } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  buildPageNumbers,
  DEFAULT_PAGE_SIZE,
  formatRangeLabel,
  isValidPageSize,
  PAGE_SIZE_OPTIONS,
} from '../hooks/usePagination';

export interface DataTablePaginationProps {
  totalItems: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  variant?: 'top' | 'bottom' | 'inline';
  className?: string;
  ariaLabel?: string;
}

export const DataTablePagination: React.FC<DataTablePaginationProps> = ({
  totalItems,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  variant = 'bottom',
  className = '',
  ariaLabel = 'Table pagination',
}) => {
  const selectId = useId();
  const safeTotal = Math.max(0, Math.floor(Number(totalItems) || 0));
  const safeSize = isValidPageSize(pageSize) ? pageSize : DEFAULT_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize));
  const safePage = safeTotal === 0 ? 1 : Math.min(Math.max(1, Math.floor(Number(page) || 1)), totalPages);
  const rangeLabel = formatRangeLabel(safePage, safeSize, safeTotal);
  const tokens = safeTotal === 0 ? [] : buildPageNumbers(safePage, totalPages);

  const isFirst = safeTotal === 0 || safePage <= 1;
  const isLast = safeTotal === 0 || safePage >= totalPages;

  const wrapperClass =
    variant === 'inline'
      ? 'flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm text-slate-600 dark:text-slate-400'
      : variant === 'top'
        ? 'flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-[#F4F6FA]/60 dark:bg-[#0B132B]/70 text-xs sm:text-sm text-slate-600 dark:text-slate-400'
        : 'flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] text-xs sm:text-sm text-slate-600 dark:text-slate-400';

  return (
    <nav
      aria-label={ariaLabel}
      className={`${wrapperClass} ${className}`.trim()}
    >
      {/* Left: Show dropdown + range label */}
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        {onPageSizeChange && (
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <label
              htmlFor={selectId}
              className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 whitespace-nowrap"
            >
              Show
            </label>
            <select
              id={selectId}
              aria-label="Rows per page"
              value={safeSize}
              onChange={(e) => {
                const next = Number(e.target.value);
                onPageSizeChange(isValidPageSize(next) ? next : DEFAULT_PAGE_SIZE);
              }}
              className="h-8 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#070D1F] text-[#0B132B] dark:text-slate-100 text-xs sm:text-sm font-medium tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 cursor-pointer"
            >
              {PAGE_SIZE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>
        )}

        <span
          className="text-xs sm:text-sm tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap"
          aria-live="polite"
        >
          {rangeLabel}
        </span>
      </div>

      {/* Right: Previous, numbered pages with ellipsis, Next */}
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => onPageChange(safePage - 1)}
          disabled={isFirst}
          aria-label="Previous page"
          className="h-8 px-2 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] text-slate-700 dark:text-slate-300 text-xs sm:text-sm hover:bg-[#F4F6FA] dark:hover:bg-[#0D2A6C]/90 focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
        >
          <ChevronLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Previous</span>
        </button>

        {tokens.map((tok, idx) =>
          tok === 'ellipsis' ? (
            <span
              key={`ellipsis-${idx}`}
              aria-hidden="true"
              className="h-8 min-w-6 px-1 inline-flex items-center justify-center text-xs sm:text-sm text-slate-400 select-none"
            >
              ...
            </span>
          ) : (
            <button
              key={tok}
              type="button"
              onClick={() => onPageChange(tok)}
              aria-label={`Page ${tok}`}
              aria-current={tok === safePage ? 'page' : undefined}
              className={`h-8 min-w-8 px-2 rounded border text-xs sm:text-sm font-medium tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 cursor-pointer transition-colors ${
                tok === safePage
                  ? 'bg-[#0B132B] text-white border-[#0B132B] dark:bg-white dark:text-[#0B132B] dark:border-white'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-[#F4F6FA] dark:bg-[#0B132B] dark:text-slate-300 dark:border-slate-800 dark:hover:bg-[#0D2A6C]/90'
              }`}
            >
              {tok}
            </button>
          )
        )}

        <button
          type="button"
          onClick={() => onPageChange(safePage + 1)}
          disabled={isLast}
          aria-label="Next page"
          className="h-8 px-2 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] text-slate-700 dark:text-slate-300 text-xs sm:text-sm hover:bg-[#F4F6FA] dark:hover:bg-[#0D2A6C]/90 focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
        >
          <span className="hidden sm:inline">Next</span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
};
