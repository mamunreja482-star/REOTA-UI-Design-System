import React from 'react';
import { PaginationMeta } from '../modules/types';
import { DataTablePagination } from './DataTablePagination';
import { TableSkeleton } from './LoadingSkeleton';
import { Button } from './Button';

export interface TableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  className?: string;
  render: (row: T) => React.ReactNode;
}

interface DataTableProps<T> {
  columns: TableColumn<T>[];
  data: T[];
  rowKey: (row: T) => string | number;
  loading?: boolean;
  pagination?: PaginationMeta;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  showTopPagination?: boolean;
  onRowClick?: (row: T) => void;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyActionLabel?: string;
  onEmptyAction?: () => void;
}

export function DataTable<T>({
  columns,
  data,
  rowKey,
  loading = false,
  pagination,
  onPageChange,
  onPageSizeChange,
  showTopPagination = true,
  onRowClick,
  emptyTitle = 'No records found',
  emptyDescription = 'Try adjusting your search query or filters.',
  emptyActionLabel,
  onEmptyAction,
}: DataTableProps<T>) {
  if (loading) {
    return <TableSkeleton rows={5} />;
  }

  const hasPagination = Boolean(pagination && onPageChange);

  if (data.length === 0) {
    return (
      <div>
        {hasPagination && showTopPagination && pagination && onPageChange && (
          <DataTablePagination
            variant="top"
            totalItems={pagination.totalItems}
            page={pagination.page}
            pageSize={pagination.perPage}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
          />
        )}
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-semibold text-[#0B132B] dark:text-slate-100">{emptyTitle}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
            {emptyDescription}
          </p>
          {emptyActionLabel && onEmptyAction && (
            <div className="mt-4">
              <Button variant="outline" size="sm" onClick={onEmptyAction}>
                {emptyActionLabel}
              </Button>
            </div>
          )}
        </div>
        {hasPagination && pagination && onPageChange && (
          <DataTablePagination
            variant="bottom"
            totalItems={pagination.totalItems}
            page={pagination.page}
            pageSize={pagination.perPage}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
          />
        )}
      </div>
    );
  }

  return (
    <div>
      {hasPagination && showTopPagination && pagination && onPageChange && (
        <DataTablePagination
          variant="top"
          totalItems={pagination.totalItems}
          page={pagination.page}
          pageSize={pagination.perPage}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
        />
      )}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-[#0B132B]/[0.03] dark:bg-[#0D2A6C]/25">
              {columns.map((col) => (
                <th
                  key={col.key}
                  className={`px-3 py-2 text-xs font-semibold text-[#0B132B]/80 dark:text-slate-300 whitespace-nowrap ${
                    col.align === 'right' ? 'text-right' : 'text-left'
                  } ${col.className ?? ''}`}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs sm:text-sm">
            {data.map((row) => (
              <tr
                key={rowKey(row)}
                onClick={() => onRowClick?.(row)}
                className={`transition-colors ${
                  onRowClick
                    ? 'hover:bg-[#0D2A6C]/5 dark:hover:bg-[#0D2A6C]/20 cursor-pointer'
                    : 'hover:bg-[#F4F6FA] dark:hover:bg-[#0D2A6C]/10'
                }`}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={`px-3 py-2 text-slate-900 dark:text-slate-100 align-middle ${
                      col.align === 'right' ? 'text-right tabular-nums' : 'text-left'
                    } ${col.className ?? ''}`}
                  >
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {hasPagination && pagination && onPageChange && (
        <DataTablePagination
          variant="bottom"
          totalItems={pagination.totalItems}
          page={pagination.page}
          pageSize={pagination.perPage}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
        />
      )}
    </div>
  );
}
