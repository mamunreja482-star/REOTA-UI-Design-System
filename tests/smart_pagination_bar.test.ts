import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildSafeCsv,
  clampServerPageLimit,
  escapeSafeCsvCell,
  parseSmartPageSize,
  readSmartPageSize,
  SmartPaginationBar,
  writeSmartPageSize,
} from '../frontend/components/SmartPaginationBar';

function withMockLocalStorage<T>(
  initial: Record<string, string>,
  fn: (store: Map<string, string>) => T
): T {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const store = new Map<string, string>(Object.entries(initial));
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
    },
  };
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
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
      clear: () => {
        throw new Error('blocked');
      },
    },
  };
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

const makeRows = (count: number) =>
  Array.from({ length: count }, (_, idx) => ({
    id: idx + 1,
    customerId: `MCC-${String(idx + 1).padStart(4, '0')}`,
    fullName: `Customer ${idx + 1}`,
  }));

test('parseSmartPageSize, readSmartPageSize, and writeSmartPageSize persist 10/20/50/100/ALL safely', () => {
  assert.equal(parseSmartPageSize('10'), 10);
  assert.equal(parseSmartPageSize('20'), 20);
  assert.equal(parseSmartPageSize('50'), 50);
  assert.equal(parseSmartPageSize('100'), 100);
  assert.equal(parseSmartPageSize('ALL'), 'ALL');
  assert.equal(parseSmartPageSize('all'), 'ALL');
  assert.equal(parseSmartPageSize('ALL', { showAllOption: false }), null);
  assert.equal(parseSmartPageSize('15'), null);
  assert.equal(parseSmartPageSize('NaN'), null);
  assert.equal(parseSmartPageSize('{"a":1}'), null);

  withMockLocalStorage({ mun_crm_page_size: 'ALL', mun_other_size: '50' }, (store) => {
    assert.equal(readSmartPageSize('mun_crm_page_size', 10, true), 'ALL');
    assert.equal(readSmartPageSize('mun_crm_page_size', 10, false), 10);
    assert.equal(readSmartPageSize('mun_other_size', 10, true), 50);
    assert.equal(readSmartPageSize('mun_missing_key', 20, true), 20);

    writeSmartPageSize('mun_crm_page_size', 20);
    assert.equal(store.get('mun_crm_page_size'), '20');
    writeSmartPageSize('mun_crm_page_size', 'ALL');
    assert.equal(store.get('mun_crm_page_size'), 'ALL');
  });

  withThrowingLocalStorage(() => {
    assert.equal(readSmartPageSize('mun_crm_page_size', 10, true), 10);
    assert.equal(writeSmartPageSize('mun_crm_page_size', 50), 50);
  });
});

test('clampServerPageLimit respects backend maxLimit including ALL', () => {
  assert.equal(clampServerPageLimit(10, 1200, 500), 10);
  assert.equal(clampServerPageLimit(100, 22, 500), 100);
  assert.equal(clampServerPageLimit('ALL', 22, 500), 22);
  assert.equal(clampServerPageLimit('ALL', 1200, 500), 500);
  assert.equal(clampServerPageLimit('ALL', 0, 500), 1);
  assert.equal(clampServerPageLimit(100, 500, 50), 50);
});

test('CSV export neutralizes formula injection and omits huge inline base64 media', () => {
  assert.equal(escapeSafeCsvCell('=SUM(A1:A2)'), '"\'=SUM(A1:A2)"');
  assert.equal(escapeSafeCsvCell('+1+1'), '"\'+1+1"');
  assert.equal(escapeSafeCsvCell('-100'), '"\'-100"');
  assert.equal(escapeSafeCsvCell('@cmd'), '"\'@cmd"');
  assert.equal(escapeSafeCsvCell('He said "Hi"'), '"He said ""Hi"""');
  assert.equal(
    escapeSafeCsvCell(`data:image/png;base64,${'A'.repeat(300)}`),
    '"[embedded media omitted]"'
  );

  const csv = buildSafeCsv(
    [{ name: '=evil', amount: 150 }],
    [
      { header: 'Name', accessor: 'name' },
      { header: 'Amount', accessor: 'amount' },
    ]
  );
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /"Name","Amount"/);
  assert.match(csv, /"'=evil","150"/);
});

test('SmartPaginationBar renders 22 records with 10/20/50/100/All (22), page numbers 1-3, and Export View CSV', () => {
  const html = renderToStaticMarkup(
    React.createElement(SmartPaginationBar, {
      records: makeRows(22),
      storageKey: 'mun_crm_page_size',
      defaultPageSize: 10,
      showAllOption: true,
    })
  );

  assert.match(html, /Showing 1 - 10 of 22 records/);
  assert.match(html, /<option value="10" selected="">10<\/option>/);
  assert.match(html, /<option value="20">20<\/option>/);
  assert.match(html, /<option value="50">50<\/option>/);
  assert.match(html, /<option value="100">100<\/option>/);
  assert.match(html, /<option value="ALL">All \(22\)<\/option>/);
  assert.match(html, /aria-label="Page 1" aria-current="page"/);
  assert.match(html, /aria-label="Page 2"/);
  assert.match(html, /aria-label="Page 3"/);
  assert.match(html, /disabled=""[^>]*aria-label="Previous page"/);
  assert.doesNotMatch(html, /disabled=""[^>]*aria-label="Next page"/);
  assert.match(html, /Export View CSV/);
  assert.match(html, /flex-wrap/);
  assert.match(html, /min-w-0/);
});

test('SmartPaginationBar hides numbered buttons when totalPages <= 1 (e.g. All (22))', () => {
  const html = renderToStaticMarkup(
    React.createElement(SmartPaginationBar, {
      records: makeRows(22),
      storageKey: 'mun_crm_page_size',
      pageSize: 'ALL',
      showAllOption: true,
    })
  );

  assert.match(html, /Showing 1 - 22 of 22 records/);
  assert.doesNotMatch(html, /aria-label="Page \d+"/);
  assert.match(html, /disabled=""[^>]*aria-label="Previous page"/);
  assert.match(html, /disabled=""[^>]*aria-label="Next page"/);
  assert.match(html, /Export View CSV/);
});

test('SmartPaginationBar hides CSV export and page numbers when records.length === 0', () => {
  const html = renderToStaticMarkup(
    React.createElement(SmartPaginationBar, {
      records: [],
      storageKey: 'mun_crm_page_size',
      showAllOption: true,
    })
  );

  assert.match(html, /Showing 0 records/);
  assert.doesNotMatch(html, /Export View CSV/);
  assert.doesNotMatch(html, /aria-label="Page \d+"/);
  assert.match(html, /disabled=""[^>]*aria-label="Previous page"/);
  assert.match(html, /disabled=""[^>]*aria-label="Next page"/);
});

test('SmartPaginationBar server-side mode caps All label at maxLimit and renders ellipsis', () => {
  const html = renderToStaticMarkup(
    React.createElement(SmartPaginationBar, {
      records: makeRows(50),
      serverSide: true,
      totalItems: 1200,
      maxLimit: 500,
      page: 2,
      pageSize: 50,
      showAllOption: true,
    })
  );

  assert.match(html, /Showing 51 - 100 of 1200 records/);
  assert.match(html, /All \(max 500\)/);
  assert.match(html, /\.\.\./);
  assert.match(html, /Export View CSV/);
  assert.doesNotMatch(html, /disabled=""[^>]*aria-label="Previous page"/);
  assert.doesNotMatch(html, /disabled=""[^>]*aria-label="Next page"/);
});

test('Multiple SmartPaginationBar instances generate unique select IDs', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      'div',
      null,
      React.createElement(SmartPaginationBar, { records: makeRows(22), storageKey: 'mun_a', variant: 'top' }),
      React.createElement(SmartPaginationBar, { records: makeRows(22), storageKey: 'mun_b', variant: 'bottom' })
    )
  );
  const ids = Array.from(html.matchAll(/<select id="([^"]+)"/g)).map((m) => m[1]);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
});
