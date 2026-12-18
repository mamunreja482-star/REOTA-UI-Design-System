import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { PaginationMeta } from '../modules/types';

interface PaginationProps {
  pagination: PaginationMeta;
  onPageChange: (page: number) => void;
}

export const Pagination: React.FC<PaginationProps> = ({
  pagination,
  onPageChange,
}) => {
  const { page, perPage, totalItems, totalPages } = pagination;
  const start = totalItems === 0 ? 0 : (page - 1) * perPage + 1;
  const end = Math.min(page * perPage, totalItems);

  const pageNumbers = Array.from({ length: totalPages }, (_, i) => i + 1);

  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] text-xs text-slate-600 dark:text-slate-400">
      <div className="tabular-nums">
        Showing <span className="font-medium text-[#0B132B] dark:text-slate-100">{start}</span>–
        <span className="font-medium text-[#0B132B] dark:text-slate-100">{end}</span> of{' '}
        <span className="font-medium text-[#0B132B] dark:text-slate-100">{totalItems}</span> records
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
          className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] text-slate-700 dark:text-slate-300 hover:bg-[#F4F6FA] dark:hover:bg-[#0D2A6C]/90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Prev</span>
        </button>

        {pageNumbers.map((num) => (
          <button
            key={num}
            type="button"
            onClick={() => onPageChange(num)}
            aria-current={num === page ? 'page' : undefined}
            className={`h-8 min-w-8 px-2 rounded border text-xs font-medium tabular-nums cursor-pointer transition-colors ${
              num === page
                ? 'bg-[#0B132B] text-white border-[#0B132B] dark:bg-white dark:text-[#0B132B] dark:border-white'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-[#F4F6FA] dark:bg-[#0B132B] dark:text-slate-300 dark:border-slate-800 dark:hover:bg-[#0D2A6C]/90'
            }`}
          >
            {num}
          </button>
        ))}

        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={page >= totalPages}
          aria-label="Next page"
          className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] text-slate-700 dark:text-slate-300 hover:bg-[#F4F6FA] dark:hover:bg-[#0D2A6C]/90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
        >
          <span className="hidden sm:inline">Next</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
