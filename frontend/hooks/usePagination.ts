import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PaginationMeta } from '../modules/types';

export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export type PageSizeOption = (typeof PAGE_SIZE_OPTIONS)[number];
export const DEFAULT_PAGE_SIZE: PageSizeOption = 10;
export const SHARED_PAGE_SIZE_KEY = 'mc_page_size';

export function isValidPageSize(value: unknown): value is PageSizeOption {
  const num = Number(value);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(num);
}

export function parseStoredPageSize(raw: string | null | undefined): PageSizeOption | null {
  if (raw === null || raw === undefined || raw.trim() === '') return null;
  const num = Number(raw);
  return isValidPageSize(num) ? num : null;
}

export function getPageSizeStorageKey(moduleKey?: string): string {
  const clean = String(moduleKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean ? `${SHARED_PAGE_SIZE_KEY}_${clean}` : SHARED_PAGE_SIZE_KEY;
}

/**
 * Reads only the numeric page size preference (10/20/50/100) from localStorage.
 * Never reads or stores row data or PII. Safe against blocked/corrupt storage.
 */
export function readPersistedPageSize(moduleKey?: string): PageSizeOption {
  if (typeof window === 'undefined') return DEFAULT_PAGE_SIZE;
  try {
    const specificKey = getPageSizeStorageKey(moduleKey);
    const specificVal = parseStoredPageSize(window.localStorage.getItem(specificKey));
    if (specificVal !== null) return specificVal;
    if (specificKey !== SHARED_PAGE_SIZE_KEY) {
      const fallbackVal = parseStoredPageSize(window.localStorage.getItem(SHARED_PAGE_SIZE_KEY));
      if (fallbackVal !== null) return fallbackVal;
    }
  } catch {
    // Ignore storage access errors (private browsing, sandboxed iframe, etc.)
  }
  return DEFAULT_PAGE_SIZE;
}

/**
 * Writes only the validated numeric page size preference (10/20/50/100) to localStorage.
 */
export function writePersistedPageSize(moduleKey: string | undefined, size: number): PageSizeOption {
  const validSize: PageSizeOption = isValidPageSize(size) ? size : DEFAULT_PAGE_SIZE;
  if (typeof window !== 'undefined') {
    try {
      const specificKey = getPageSizeStorageKey(moduleKey);
      window.localStorage.setItem(specificKey, String(validSize));
      if (specificKey !== SHARED_PAGE_SIZE_KEY) {
        window.localStorage.setItem(SHARED_PAGE_SIZE_KEY, String(validSize));
      }
    } catch {
      // Ignore storage quota/access errors
    }
  }
  return validSize;
}

export function formatRangeLabel(page: number, pageSize: number, totalItems: number): string {
  const safeTotal = Math.max(0, Math.floor(Number(totalItems) || 0));
  if (safeTotal === 0) return 'Showing 0 records';
  const safeSize = isValidPageSize(pageSize) ? pageSize : DEFAULT_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize));
  const safePage = Math.min(Math.max(1, Math.floor(Number(page) || 1)), totalPages);
  const start = (safePage - 1) * safeSize + 1;
  const end = Math.min(safePage * safeSize, safeTotal);
  return `Showing ${start} - ${end} of ${safeTotal} records`;
}

export type PageToken = number | 'ellipsis';

export function buildPageNumbers(currentPage: number, totalPages: number): PageToken[] {
  const safeTotal = Math.max(1, Math.floor(Number(totalPages) || 1));
  const safeCurrent = Math.min(Math.max(1, Math.floor(Number(currentPage) || 1)), safeTotal);

  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }

  const tokens: PageToken[] = [1];
  const windowStart = Math.max(2, safeCurrent - 1);
  const windowEnd = Math.min(safeTotal - 1, safeCurrent + 1);

  if (windowStart > 2) {
    tokens.push('ellipsis');
  }
  for (let p = windowStart; p <= windowEnd; p += 1) {
    tokens.push(p);
  }
  if (windowEnd < safeTotal - 1) {
    tokens.push('ellipsis');
  }
  tokens.push(safeTotal);
  return tokens;
}

export interface UsePaginationOptions {
  moduleKey: string;
  totalItems: number;
  resetDeps?: ReadonlyArray<unknown>;
  initialPage?: number;
}

export interface UsePaginationResult {
  page: number;
  pageSize: PageSizeOption;
  totalPages: number;
  totalItems: number;
  startIndex: number;
  endIndex: number;
  setPage: (next: number) => void;
  setPageSize: (size: number) => void;
  pageItems: <T>(items: readonly T[]) => T[];
  paginationMeta: PaginationMeta;
}

function serializeDeps(deps?: ReadonlyArray<unknown>): string {
  if (!deps || deps.length === 0) return '';
  try {
    return JSON.stringify(deps);
  } catch {
    return deps.map((d) => String(d ?? '')).join('|');
  }
}

export function usePagination({
  moduleKey,
  totalItems,
  resetDeps,
  initialPage = 1,
}: UsePaginationOptions): UsePaginationResult {
  const [pageSize, setPageSizeState] = useState<PageSizeOption>(() => readPersistedPageSize(moduleKey));
  const [page, setPageState] = useState<number>(() => Math.max(1, Math.floor(initialPage) || 1));

  // Sync persisted pageSize if moduleKey changes
  const prevModuleRef = useRef(moduleKey);
  useEffect(() => {
    if (prevModuleRef.current !== moduleKey) {
      prevModuleRef.current = moduleKey;
      setPageSizeState(readPersistedPageSize(moduleKey));
      setPageState(1);
    }
  }, [moduleKey]);

  // Auto-reset to page 1 when filters/search/tab/date dependencies change
  const depSignature = serializeDeps(resetDeps);
  const prevDepSigRef = useRef<string>(depSignature);
  useEffect(() => {
    if (prevDepSigRef.current !== depSignature) {
      prevDepSigRef.current = depSignature;
      setPageState(1);
    }
  }, [depSignature]);

  const safeTotal = Math.max(0, Math.floor(Number(totalItems) || 0));
  const totalPages = Math.max(1, Math.ceil(safeTotal / pageSize));

  // Clamp page safely if data shrinks
  useEffect(() => {
    setPageState((prev) => (prev > totalPages ? totalPages : prev < 1 ? 1 : prev));
  }, [totalPages]);

  const clampedPage = Math.min(Math.max(1, page), totalPages);

  const setPage = useCallback(
    (next: number) => {
      const target = Math.floor(Number(next) || 1);
      setPageState(Math.min(Math.max(1, target), totalPages));
    },
    [totalPages]
  );

  const setPageSize = useCallback(
    (nextSize: number) => {
      const valid = writePersistedPageSize(moduleKey, nextSize);
      setPageSizeState(valid);
      setPageState(1);
    },
    [moduleKey]
  );

  const startIndex = safeTotal === 0 ? 0 : (clampedPage - 1) * pageSize;
  const endIndex = safeTotal === 0 ? 0 : Math.min(startIndex + pageSize, safeTotal);

  const pageItems = useCallback(
    <T,>(items: readonly T[]): T[] => {
      if (!Array.isArray(items) || items.length === 0) return [];
      const tp = Math.max(1, Math.ceil(items.length / pageSize));
      const cp = Math.min(Math.max(1, clampedPage), tp);
      const start = (cp - 1) * pageSize;
      return items.slice(start, start + pageSize);
    },
    [clampedPage, pageSize]
  );

  const paginationMeta = useMemo<PaginationMeta>(
    () => ({
      page: clampedPage,
      perPage: pageSize,
      totalItems: safeTotal,
      totalPages,
    }),
    [clampedPage, pageSize, safeTotal, totalPages]
  );

  return {
    page: clampedPage,
    pageSize,
    totalPages,
    totalItems: safeTotal,
    startIndex,
    endIndex,
    setPage,
    setPageSize,
    pageItems,
    paginationMeta,
  };
}
