import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildPageNumbers,
  DEFAULT_PAGE_SIZE,
  formatRangeLabel,
  getPageSizeStorageKey,
  isValidPageSize,
  PAGE_SIZE_OPTIONS,
  parseStoredPageSize,
  readPersistedPageSize,
  SHARED_PAGE_SIZE_KEY,
  usePagination,
  writePersistedPageSize,
  type UsePaginationResult,
} from '../frontend/hooks/usePagination';
import { DataTablePagination } from '../frontend/components/DataTablePagination';
import { DataTable } from '../frontend/components/DataTable';

interface MockStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
}

function withMockWindowLocalStorage<T>(
  initial: Record<string, string>,
  fn: (store: Map<string, string>) => T
): T {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>(Object.entries(initial));
  const localStorage: MockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k)! : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
  (globalThis as { window?: unknown }).window = { localStorage };
  try {
    return fn(store);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
}

function withThrowingLocalStorage<T>(fn: () => T): T {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const localStorage: MockStorage = {
    getItem: () => {
      throw new Error('SecurityError: storage blocked');
    },
    setItem: () => {
      throw new Error('QuotaExceededError: storage full');
    },
    removeItem: () => {
      throw new Error('SecurityError: storage blocked');
    },
    clear: () => {
      throw new Error('SecurityError: storage blocked');
    },
  };
  (globalThis as { window?: unknown }).window = { localStorage };
  try {
    return fn();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
}

test('pagination constants expose exactly [10, 20, 50, 100] with default 10', () => {
  assert.deepEqual(Array.from(PAGE_SIZE_OPTIONS), [10, 20, 50, 100]);
  assert.equal(DEFAULT_PAGE_SIZE, 10);
  assert.equal(SHARED_PAGE_SIZE_KEY, 'mc_page_size');
  assert.equal(isValidPageSize(10), true);
  assert.equal(isValidPageSize(20), true);
  assert.equal(isValidPageSize(50), true);
  assert.equal(isValidPageSize(100), true);
  assert.equal(isValidPageSize(15), false);
  assert.equal(isValidPageSize(25), false);
  assert.equal(isValidPageSize(0), false);
  assert.equal(isValidPageSize(-10), false);
});

test('formatRangeLabel formats normal, partial, clamped, and zero-record states', () => {
  assert.equal(formatRangeLabel(1, 10, 21), 'Showing 1 - 10 of 21 records');
  assert.equal(formatRangeLabel(2, 10, 21), 'Showing 11 - 20 of 21 records');
  assert.equal(formatRangeLabel(3, 10, 21), 'Showing 21 - 21 of 21 records');
  assert.equal(formatRangeLabel(99, 10, 21), 'Showing 21 - 21 of 21 records');
  assert.equal(formatRangeLabel(1, 20, 21), 'Showing 1 - 20 of 21 records');
  assert.equal(formatRangeLabel(1, 10, 0), 'Showing 0 records');
  assert.equal(formatRangeLabel(5, 50, 0), 'Showing 0 records');
  assert.equal(formatRangeLabel(1, 10, -4), 'Showing 0 records');
  assert.equal(formatRangeLabel(1, 999, 21), 'Showing 1 - 10 of 21 records');
});

test('buildPageNumbers returns full list for <=7 pages and ellipsis for larger counts', () => {
  assert.deepEqual(buildPageNumbers(1, 1), [1]);
  assert.deepEqual(buildPageNumbers(1, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(buildPageNumbers(4, 7), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(buildPageNumbers(1, 12), [1, 2, 'ellipsis', 12]);
  assert.deepEqual(buildPageNumbers(6, 12), [1, 'ellipsis', 5, 6, 7, 'ellipsis', 12]);
  assert.deepEqual(buildPageNumbers(12, 12), [1, 'ellipsis', 11, 12]);
});

test('localStorage persistence validates allowed values and never stores invalid/PII strings', () => {
  assert.equal(getPageSizeStorageKey('crm'), 'mc_page_size_crm');
  assert.equal(getPageSizeStorageKey('Annapurna Yojana'), 'mc_page_size_annapurna_yojana');
  assert.equal(getPageSizeStorageKey(''), 'mc_page_size');

  assert.equal(parseStoredPageSize('10'), 10);
  assert.equal(parseStoredPageSize('20'), 20);
  assert.equal(parseStoredPageSize('50'), 50);
  assert.equal(parseStoredPageSize('100'), 100);
  assert.equal(parseStoredPageSize('15'), null);
  assert.equal(parseStoredPageSize('999'), null);
  assert.equal(parseStoredPageSize('-10'), null);
  assert.equal(parseStoredPageSize('abc'), null);
  assert.equal(parseStoredPageSize(''), null);
  assert.equal(parseStoredPageSize(null), null);
  assert.equal(parseStoredPageSize('{"customer":"PII"}'), null);

  withMockWindowLocalStorage({ mc_page_size_crm: 'invalid', mc_page_size: '50' }, () => {
    assert.equal(readPersistedPageSize('crm'), 50);
  });

  withMockWindowLocalStorage({ mc_page_size_crm: '999', mc_page_size: 'not-a-number' }, () => {
    assert.equal(readPersistedPageSize('crm'), 10);
  });

  withMockWindowLocalStorage({}, (store) => {
    assert.equal(readPersistedPageSize('appointments'), 10);
    const written = writePersistedPageSize('appointments', 20);
    assert.equal(written, 20);
    assert.equal(store.get('mc_page_size_appointments'), '20');
    assert.equal(store.get('mc_page_size'), '20');

    const coerced = writePersistedPageSize('appointments', 33);
    assert.equal(coerced, 10);
    assert.equal(store.get('mc_page_size_appointments'), '10');
    assert.equal(store.get('mc_page_size'), '10');
  });

  withThrowingLocalStorage(() => {
    assert.equal(readPersistedPageSize('crm'), 10);
    assert.equal(writePersistedPageSize('crm', 50), 50);
  });
});

test('DataTablePagination renders Show dropdown (10/20/50/100), range label, ellipsis, and aria attributes', () => {
  const html = renderToStaticMarkup(
    React.createElement(DataTablePagination, {
      totalItems: 120,
      page: 6,
      pageSize: 10,
      onPageChange: () => undefined,
      onPageSizeChange: () => undefined,
      ariaLabel: 'CRM pagination',
    })
  );

  assert.match(html, /aria-label="CRM pagination"/);
  assert.match(html, /aria-label="Rows per page"/);
  assert.match(html, /<option value="10" selected="">10<\/option>/);
  assert.match(html, /<option value="20">20<\/option>/);
  assert.match(html, /<option value="50">50<\/option>/);
  assert.match(html, /<option value="100">100<\/option>/);
  assert.match(html, /Showing 51 - 60 of 120 records/);
  assert.match(html, /aria-label="Page 6" aria-current="page"/);
  assert.match(html, /\.\.\./);
  assert.match(html, /aria-label="Previous page"/);
  assert.match(html, /aria-label="Next page"/);
  // Previous and Next should NOT be disabled on page 6 of 12
  assert.doesNotMatch(html, /disabled="" aria-label="Previous page"/);
  assert.doesNotMatch(html, /disabled="" aria-label="Next page"/);
});

test('DataTablePagination zero-record state shows "Showing 0 records", disables Prev/Next, and keeps selector visible', () => {
  const html = renderToStaticMarkup(
    React.createElement(DataTablePagination, {
      totalItems: 0,
      page: 1,
      pageSize: 10,
      onPageChange: () => undefined,
      onPageSizeChange: () => undefined,
    })
  );

  assert.match(html, /Showing 0 records/);
  assert.match(html, /aria-label="Rows per page"/);
  assert.match(html, /<option value="10" selected="">10<\/option>/);
  assert.match(html, /<option value="20">20<\/option>/);
  assert.match(html, /<option value="50">50<\/option>/);
  assert.match(html, /<option value="100">100<\/option>/);
  assert.match(html, /disabled=""[^>]*aria-label="Previous page"/);
  assert.match(html, /disabled=""[^>]*aria-label="Next page"/);
});

test('usePagination defaults to 10, respects valid persisted size, falls back on invalid value, and clamps page/items', () => {
  const sample = Array.from({ length: 21 }, (_, idx) => idx + 1);

  let captured: UsePaginationResult | null = null;
  const Harness: React.FC<{ moduleKey: string; totalItems: number; initialPage?: number; resetDeps?: unknown[] }> = (
    props
  ) => {
    captured = usePagination(props);
    return React.createElement('div', null, `${captured.page}:${captured.pageSize}:${captured.totalPages}`);
  };

  // Invalid stored value falls back to 10
  withMockWindowLocalStorage({ mc_page_size_testmod: '777' }, () => {
    renderToStaticMarkup(
      React.createElement(Harness, { moduleKey: 'testmod', totalItems: sample.length, resetDeps: ['q1'] })
    );
    assert.ok(captured);
    assert.equal(captured!.pageSize, 10);
    assert.equal(captured!.page, 1);
    assert.equal(captured!.totalPages, 3);
    assert.deepEqual(captured!.pageItems(sample), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  // Valid stored value is loaded and out-of-range initialPage clamps synchronously
  withMockWindowLocalStorage({ mc_page_size_testmod: '20' }, () => {
    renderToStaticMarkup(
      React.createElement(Harness, { moduleKey: 'testmod', totalItems: sample.length, initialPage: 9 })
    );
    assert.ok(captured);
    assert.equal(captured!.pageSize, 20);
    assert.equal(captured!.totalPages, 2);
    assert.equal(captured!.page, 2);
    assert.deepEqual(captured!.pageItems(sample), [21]);
  });

  // Clamping when data shrinks below current page slice
  withMockWindowLocalStorage({}, () => {
    renderToStaticMarkup(
      React.createElement(Harness, { moduleKey: 'shrink', totalItems: 5, initialPage: 4 })
    );
    assert.ok(captured);
    assert.equal(captured!.page, 1);
    assert.equal(captured!.totalPages, 1);
    assert.deepEqual(captured!.pageItems([1, 2, 3, 4, 5]), [1, 2, 3, 4, 5]);
  });
});

test('DataTable renders both top and bottom DataTablePagination bars even when dataset is empty', () => {
  const columns = [{ key: 'name', header: 'Name', render: (r: { id: string; name: string }) => r.name }];
  const emptyHtml = renderToStaticMarkup(
    React.createElement(DataTable<{ id: string; name: string }>, {
      columns,
      data: [],
      rowKey: (r) => r.id,
      pagination: { page: 1, perPage: 10, totalItems: 0, totalPages: 1 },
      onPageChange: () => undefined,
      onPageSizeChange: () => undefined,
      emptyTitle: 'No rows',
    })
  );

  const navMatches = emptyHtml.match(/<nav /g) || [];
  assert.equal(navMatches.length, 2, 'Expected both top and bottom pagination nav elements');
  assert.equal((emptyHtml.match(/Showing 0 records/g) || []).length, 2);
  assert.match(emptyHtml, /aria-label="Rows per page"/);
});
