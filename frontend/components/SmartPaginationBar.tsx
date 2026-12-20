import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { buildPageNumbers } from '../hooks/usePagination';

export const SMART_PAGE_SIZES = [10, 20, 50, 100] as const;
export type SmartNumericPageSize = (typeof SMART_PAGE_SIZES)[number];
export type SmartPageSize = SmartNumericPageSize | 'ALL';

export const DEFAULT_SMART_PAGE_SIZE: SmartPageSize = 10;
export const DEFAULT_MAX_SERVER_LIMIT = 500;

export interface CsvColumnDef<T> {
  header: string;
  accessor: keyof T | ((row: T) => unknown);
}

export interface ServerPaginationParams {
  page: number;
  pageSize: SmartPageSize;
  limit: number;
  offset: number;
}

export interface SmartPaginationViewState<T> {
  page: number;
  pageSize: SmartPageSize;
  totalItems: number;
  totalPages: number;
  limit: number;
  offset: number;
  visibleRecords: T[];
}

export interface SmartPaginationBarProps<T extends Record<string, any> = Record<string, any>> {
  /** Rows for client-side slicing (or the already-fetched current page rows in server-side mode). */
  records?: readonly T[];
  /** Per-table localStorage key (e.g. "mun_crm_page_size"). */
  storageKey?: string;
  /** Default page size when no valid saved preference exists. */
  defaultPageSize?: SmartPageSize;
  /** Show the optional "All (total)" entry in the page-size dropdown. */
  showAllOption?: boolean;
  /** Allowed numeric page sizes. Defaults to [10, 20, 50, 100]. */
  pageSizeOptions?: readonly number[];

  /** Enable server-side / Firestore pagination mode (does not slice `records`). */
  serverSide?: boolean;
  /** Total matching record count from the backend/Firestore when `serverSide` is true. */
  totalItems?: number;
  /** Maximum limit allowed by the backend/Firestore query. Defaults to 500. */
  maxLimit?: number;
  /** Optional controlled current page (1-indexed). */
  page?: number;
  /** Optional controlled page change callback. */
  onPageChange?: (nextPage: number) => void;
  /** Optional controlled page size. */
  pageSize?: SmartPageSize;
  /** Optional controlled page size change callback. */
  onPageSizeChange?: (nextSize: SmartPageSize) => void;
  /** Forwarded query params whenever page or pageSize changes in server-side mode. */
  onServerQueryChange?: (params: ServerPaginationParams) => void;

  /** Callback receiving the derived view slice & pagination metadata. */
  onChangeView?: (view: SmartPaginationViewState<T>) => void;

  /** Show "Export View CSV" button when records exist. Defaults to true. */
  enableCsvExport?: boolean;
  /** Optional custom CSV filename. */
  csvFilename?: string;
  /** Optional explicit CSV column definitions (recommended for complex ERP objects). */
  csvColumns?: readonly CsvColumnDef<T>[];

  variant?: 'top' | 'bottom' | 'inline';
  ariaLabel?: string;
  className?: string;
}

export function isValidSmartPageSize(
  value: unknown,
  allowedSizes: readonly number[] = SMART_PAGE_SIZES,
  showAllOption = true
): value is SmartPageSize {
  if (value === 'ALL') return showAllOption;
  const num = Number(value);
  return Number.isFinite(num) && allowedSizes.includes(num);
}

export function parseSmartPageSize(
  raw: string | null | undefined,
  options?: { allowedSizes?: readonly number[]; showAllOption?: boolean }
): SmartPageSize | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const allowedSizes = options?.allowedSizes ?? SMART_PAGE_SIZES;
  const showAllOption = options?.showAllOption ?? true;
  if (trimmed.toUpperCase() === 'ALL') {
    return showAllOption ? 'ALL' : null;
  }
  const num = Number(trimmed);
  if (Number.isFinite(num) && allowedSizes.includes(num)) {
    return num as SmartNumericPageSize;
  }
  return null;
}

export function readSmartPageSize(
  storageKey: string,
  defaultPageSize: SmartPageSize = DEFAULT_SMART_PAGE_SIZE,
  showAllOption = true,
  allowedSizes: readonly number[] = SMART_PAGE_SIZES
): SmartPageSize {
  const safeDefault: SmartPageSize = isValidSmartPageSize(
    defaultPageSize,
    allowedSizes,
    showAllOption
  )
    ? defaultPageSize
    : (allowedSizes[0] as SmartNumericPageSize) ?? DEFAULT_SMART_PAGE_SIZE;

  if (typeof window === 'undefined') return safeDefault;
  try {
    const parsed = parseSmartPageSize(window.localStorage.getItem(storageKey), {
      allowedSizes,
      showAllOption,
    });
    return parsed ?? safeDefault;
  } catch {
    return safeDefault;
  }
}

export function writeSmartPageSize(
  storageKey: string,
  value: SmartPageSize,
  showAllOption = true,
  allowedSizes: readonly number[] = SMART_PAGE_SIZES
): SmartPageSize {
  const valid: SmartPageSize = isValidSmartPageSize(value, allowedSizes, showAllOption)
    ? value
    : (allowedSizes[0] as SmartNumericPageSize) ?? DEFAULT_SMART_PAGE_SIZE;

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(storageKey, String(valid));
    } catch {
      // ignore storage quota/privacy errors
    }
  }
  return valid;
}

export function clampServerPageLimit(
  pageSize: SmartPageSize,
  totalItems: number,
  maxLimit: number = DEFAULT_MAX_SERVER_LIMIT
): number {
  const safeMax = Math.max(1, Math.floor(Number(maxLimit) || DEFAULT_MAX_SERVER_LIMIT));
  if (pageSize === 'ALL') {
    const safeTotal = Math.max(1, Math.floor(Number(totalItems) || 1));
    return Math.min(safeTotal, safeMax);
  }
  const numeric = Math.max(1, Math.floor(Number(pageSize) || 10));
  return Math.min(numeric, safeMax);
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) and quotes CSV cells safely.
 */
export function escapeSafeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  let str: string;
  if (typeof value === 'object') {
    try {
      str = JSON.stringify(value);
    } catch {
      str = '';
    }
  } else {
    str = String(value);
  }
  // Avoid dumping massive inline Base64 data URLs into exported CSV files
  if (/^data:[a-z0-9/+.-]+;base64,/i.test(str) && str.length > 256) {
    str = '[embedded media omitted]';
  }
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function buildSafeCsv<T extends Record<string, any>>(
  rows: readonly T[],
  columns?: readonly CsvColumnDef<T>[]
): string {
  if (!rows.length) return '';
  if (columns && columns.length > 0) {
    const headerLine = columns.map((c) => escapeSafeCsvCell(c.header)).join(',');
    const bodyLines = rows.map((row) =>
      columns
        .map((c) => {
          const val = typeof c.accessor === 'function' ? c.accessor(row) : row[c.accessor];
          return escapeSafeCsvCell(val);
        })
        .join(',')
    );
    return `\uFEFF${[headerLine, ...bodyLines].join('\r\n')}`;
  }

  const keys = Object.keys(rows[0] ?? {});
  const headerLine = keys.map((k) => escapeSafeCsvCell(k)).join(',');
  const bodyLines = rows.map((row) =>
    keys.map((k) => escapeSafeCsvCell(row[k])).join(',')
  );
  return `\uFEFF${[headerLine, ...bodyLines].join('\r\n')}`;
}

export function formatSmartRangeLabel(
  startIndex: number,
  endIndex: number,
  total: number
): string {
  if (total <= 0) return 'Showing 0 records';
  return `Showing ${startIndex} - ${endIndex} of ${total} records`;
}

export function SmartPaginationBar<T extends Record<string, any> = Record<string, any>>({
  records = [],
  storageKey = 'mun_crm_page_size',
  defaultPageSize = 10,
  showAllOption = true,
  pageSizeOptions = SMART_PAGE_SIZES,
  serverSide = false,
  totalItems,
  maxLimit = DEFAULT_MAX_SERVER_LIMIT,
  page: controlledPage,
  onPageChange,
  pageSize: controlledPageSize,
  onPageSizeChange,
  onServerQueryChange,
  onChangeView,
  enableCsvExport = true,
  csvFilename,
  csvColumns,
  variant = 'bottom',
  ariaLabel = 'Table pagination',
  className = '',
}: SmartPaginationBarProps<T>) {
  const selectId = useId();
  const safeMaxLimit = Math.max(1, Math.floor(Number(maxLimit) || DEFAULT_MAX_SERVER_LIMIT));

  const [internalPageSize, setInternalPageSize] = useState<SmartPageSize>(() =>
    readSmartPageSize(storageKey, defaultPageSize, showAllOption, pageSizeOptions)
  );
  const [internalPage, setInternalPage] = useState(1);

  // Sync persisted page size if storageKey changes
  const prevStorageKeyRef = useRef(storageKey);
  useEffect(() => {
    if (prevStorageKeyRef.current !== storageKey) {
      prevStorageKeyRef.current = storageKey;
      const next = readSmartPageSize(storageKey, defaultPageSize, showAllOption, pageSizeOptions);
      setInternalPageSize(next);
      setInternalPage(1);
    }
  }, [storageKey, defaultPageSize, showAllOption, pageSizeOptions]);

  const activePageSize: SmartPageSize = useMemo(() => {
    const candidate = controlledPageSize ?? internalPageSize;
    return isValidSmartPageSize(candidate, pageSizeOptions, showAllOption)
      ? candidate
      : (pageSizeOptions[0] as SmartNumericPageSize) ?? DEFAULT_SMART_PAGE_SIZE;
  }, [controlledPageSize, internalPageSize, pageSizeOptions, showAllOption]);

  const total = Math.max(
    0,
    Math.floor(Number(totalItems !== undefined ? totalItems : records.length) || 0)
  );

  const effectiveLimit = serverSide
    ? clampServerPageLimit(activePageSize, total, safeMaxLimit)
    : activePageSize === 'ALL'
      ? Math.max(total, 1)
      : activePageSize;

  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, effectiveLimit)));
  const rawPage = controlledPage ?? internalPage;
  const safePage = total === 0 ? 1 : Math.min(Math.max(1, Math.floor(Number(rawPage) || 1)), totalPages);
  const offset = total === 0 ? 0 : (safePage - 1) * effectiveLimit;

  const visibleRecords = useMemo<T[]>(() => {
    if (serverSide) return Array.from(records);
    if (activePageSize === 'ALL') return Array.from(records);
    return records.slice(offset, offset + effectiveLimit);
  }, [serverSide, records, activePageSize, offset, effectiveLimit]);

  const startIndex = total === 0 ? 0 : offset + 1;
  const endIndex =
    total === 0
      ? 0
      : serverSide
        ? Math.min(total, offset + (records.length > 0 ? records.length : effectiveLimit))
        : activePageSize === 'ALL'
          ? total
          : Math.min(total, safePage * effectiveLimit);

  const rangeLabel = formatSmartRangeLabel(startIndex, endIndex, total);
  const pageTokens = totalPages > 1 ? buildPageNumbers(safePage, totalPages) : [];

  const onChangeViewRef = useRef(onChangeView);
  onChangeViewRef.current = onChangeView;
  const onServerQueryChangeRef = useRef(onServerQueryChange);
  onServerQueryChangeRef.current = onServerQueryChange;

  const prevServerSigRef = useRef<string>('');
  useEffect(() => {
    if (!serverSide) return;
    const sig = `${safePage}|${activePageSize}|${effectiveLimit}|${offset}`;
    if (prevServerSigRef.current === sig) return;
    prevServerSigRef.current = sig;
    onServerQueryChangeRef.current?.({
      page: safePage,
      pageSize: activePageSize,
      limit: effectiveLimit,
      offset,
    });
  }, [serverSide, safePage, activePageSize, effectiveLimit, offset]);

  const prevViewSigRef = useRef<string>('');
  useEffect(() => {
    const sig = `${safePage}|${activePageSize}|${total}|${totalPages}|${visibleRecords.length}|${offset}`;
    if (prevViewSigRef.current === sig) return;
    prevViewSigRef.current = sig;
    onChangeViewRef.current?.({
      page: safePage,
      pageSize: activePageSize,
      totalItems: total,
      totalPages,
      limit: effectiveLimit,
      offset,
      visibleRecords,
    });
  }, [safePage, activePageSize, total, totalPages, effectiveLimit, offset, visibleRecords]);

  // Keep internal page clamped if total shrinks
  useEffect(() => {
    if (controlledPage === undefined && internalPage > totalPages) {
      setInternalPage(totalPages);
    }
  }, [controlledPage, internalPage, totalPages]);

  const handleSetPage = useCallback(
    (next: number) => {
      const target = Math.min(Math.max(1, Math.floor(Number(next) || 1)), totalPages);
      if (controlledPage === undefined) {
        setInternalPage(target);
      }
      onPageChange?.(target);
    },
    [controlledPage, onPageChange, totalPages]
  );

  const handleSetPageSize = useCallback(
    (rawValue: string) => {
      const parsed =
        parseSmartPageSize(rawValue, { allowedSizes: pageSizeOptions, showAllOption }) ??
        ((pageSizeOptions[0] as SmartNumericPageSize) ?? DEFAULT_SMART_PAGE_SIZE);
      const saved = writeSmartPageSize(storageKey, parsed, showAllOption, pageSizeOptions);
      if (controlledPageSize === undefined) {
        setInternalPageSize(saved);
      }
      if (controlledPage === undefined) {
        setInternalPage(1);
      }
      onPageSizeChange?.(saved);
      onPageChange?.(1);
    },
    [
      pageSizeOptions,
      showAllOption,
      storageKey,
      controlledPageSize,
      controlledPage,
      onPageSizeChange,
      onPageChange,
    ]
  );

  const handleExportCsv = useCallback(() => {
    if (!visibleRecords.length || typeof document === 'undefined') return;
    const csv = buildSafeCsv(visibleRecords, csvColumns);
    if (!csv) return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeSlug = storageKey.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'view';
    a.download = csvFilename || `${safeSlug}-page-${safePage}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [visibleRecords, csvColumns, storageKey, csvFilename, safePage]);

  const isFirst = total === 0 || safePage <= 1;
  const isLast = total === 0 || safePage >= totalPages;
  const showCsvButton = enableCsvExport && records.length > 0 && visibleRecords.length > 0;
  const allOptionLabel =
    serverSide && total > safeMaxLimit ? `All (max ${safeMaxLimit})` : `All (${total})`;

  const wrapperClass =
    variant === 'inline'
      ? 'w-full max-w-full min-w-0 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400'
      : variant === 'top'
        ? 'w-full max-w-full min-w-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-[#F4F6FA]/70 dark:bg-[#0B132B]/70 text-xs text-slate-600 dark:text-slate-400'
        : 'w-full max-w-full min-w-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] text-xs text-slate-600 dark:text-slate-400';

  return (
    <nav aria-label={ariaLabel} className={`${wrapperClass} ${className}`.trim()}>
      {/* Left: Range summary + page size selector */}
      <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
        <span
          className="text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300"
          aria-live="polite"
        >
          {rangeLabel}
        </span>

        <div className="inline-flex items-center gap-1.5 shrink-0">
          <label
            htmlFor={selectId}
            className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap"
          >
            Show:
          </label>
          <select
            id={selectId}
            aria-label="Rows per page"
            value={activePageSize}
            onChange={(e) => handleSetPageSize(e.target.value)}
            className="h-8 max-w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#070D1F] px-2 text-xs font-medium tabular-nums text-[#0B132B] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 cursor-pointer"
          >
            {pageSizeOptions.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
            {showAllOption && (
              <option
                value="ALL"
                title={
                  serverSide && total > safeMaxLimit
                    ? `Server query limit is capped at ${safeMaxLimit} records`
                    : undefined
                }
              >
                {allOptionLabel}
              </option>
            )}
          </select>
        </div>
      </div>

      {/* Right: Prev / conditional page numbers / Next / conditional CSV export */}
      <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
        <button
          type="button"
          disabled={isFirst}
          onClick={() => handleSetPage(safePage - 1)}
          aria-label="Previous page"
          className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B132B] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-[#F4F6FA] dark:hover:bg-[#0D2A6C]/60 focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
        >
          <ChevronLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Previous</span>
        </button>

        {pageTokens.map((tok, idx) =>
          tok === 'ellipsis' ? (
            <span
              key={`ellipsis-${idx}`}
              aria-hidden="true"
              className="h-8 min-w-6 px-1 inline-flex items-center justify-center text-xs text-slate-400 select-none"
            >
              ...
            </span>
          ) : (
            <button
              key={tok}
              type="button"
              onClick={() => handleSetPage(tok)}
              aria-label={`Page ${tok}`}
              aria-current={tok === safePage ? 'page' : undefined}
              className={`h-8 min-w-8 px-2 rounded-md border text-xs font-medium tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 cursor-pointer transition-colors ${
                tok === safePage
                  ? 'bg-[#0B132B] text-white border-[#0B132B] dark:bg-white dark:text-[#0B132B] dark:border-white'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-[#F4F6FA] dark:bg-[#0B132B] dark:text-slate-300 dark:border-slate-700 dark:hover:bg-[#0D2A6C]/60'
              }`}
            >
              {tok}
            </button>
          )
        )}

        <button
          type="button"
          disabled={isLast}
          onClick={() => handleSetPage(safePage + 1)}
          aria-label="Next page"
          className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B132B] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-[#F4F6FA] dark:hover:bg-[#0D2A6C]/60 focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
        >
          <span className="hidden sm:inline">Next</span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </button>

        {showCsvButton && (
          <button
            type="button"
            onClick={handleExportCsv}
            className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-[#F4F6FA] dark:bg-[#070D1F] text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-[#0D2A6C]/60 focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]/40 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Export View CSV</span>
          </button>
        )}
      </div>
    </nav>
  );
}
