import React from 'react';
import { PaginationMeta } from '../modules/types';
import { DataTablePagination } from './DataTablePagination';

interface PaginationProps {
  pagination: PaginationMeta;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  variant?: 'top' | 'bottom' | 'inline';
  className?: string;
}

export const Pagination: React.FC<PaginationProps> = ({
  pagination,
  onPageChange,
  onPageSizeChange,
  variant = 'bottom',
  className,
}) => (
  <DataTablePagination
    totalItems={pagination.totalItems}
    page={pagination.page}
    pageSize={pagination.perPage}
    onPageChange={onPageChange}
    onPageSizeChange={onPageSizeChange}
    variant={variant}
    className={className}
  />
);
