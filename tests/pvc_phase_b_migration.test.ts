import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Phase B: Applications Management Hub hosts PVC Orders with parent link, statuses, Collect via App, Receipt, A4 Invoice, and visible standalone orders', () => {
  const apps = read('frontend/pages/erp/ApplicationsWorkspacePage.tsx');
  assert.match(apps, /PvcOrdersPanel/);
  assert.match(apps, /'pvc_orders'/);
  assert.match(apps, /PVC Orders/);

  const nav = read('frontend/modules/navigation.ts');
  assert.match(nav, /key:\s*'pvc_orders'/);

  const ordersPanel = read('frontend/components/pvc/PvcOrdersPanel.tsx');
  assert.match(ordersPanel, /Pending/);
  assert.match(ordersPanel, /Printing/);
  assert.match(ordersPanel, /Ready for Delivery/);
  assert.match(ordersPanel, /Delivered/);
  assert.match(ordersPanel, /Collect via App/);
  assert.match(ordersPanel, /Receipt/);
  assert.match(ordersPanel, /A4 Invoice/);
  assert.match(ordersPanel, /Standalone \(no parent app\)/);
  assert.match(ordersPanel, /STANDALONE/);
  assert.doesNotMatch(ordersPanel, /createApplication\(/);
});

test('Phase B: Accounts / Ledger hosts PVC Ledger reusing existing entries (no duplicate ledger)', () => {
  const ledger = read('frontend/pages/erp/FinancialLedgerPage.tsx');
  assert.match(ledger, /PvcCustomerLedgerPanel/);
  assert.match(ledger, /PVC Ledger/);
  assert.match(ledger, /pvc-ledger/);

  const panel = read('frontend/components/pvc/PvcCustomerLedgerPanel.tsx');
  assert.match(panel, /getPvcCustomerProfiles/);
  assert.match(panel, /View Ledger/);
  assert.match(panel, /Collect via App/);
  assert.match(panel, /A4 Invoice/);
});

test('Phase B: Reports hosts PVC Card Reports with all 8 reports', () => {
  const reports = read('frontend/pages/reports/ReportsDashboardPage.tsx');
  assert.match(reports, /PVC_CARDS/);
  assert.match(reports, /PVC Card Reports/);
  assert.match(reports, /PvcReportsPanel/);

  const panel = read('frontend/components/pvc/PvcReportsPanel.tsx');
  const expectedKeys = [
    'daily-summary',
    'mode-comparison',
    'card-type-volume',
    'slab-utilization',
    'wholesale-ledger',
    'individual-ledger',
    'payment-discount-register',
    'delivery-pipeline',
  ];
  for (const key of expectedKeys) {
    assert.match(panel, new RegExp(`key:\\s*'${key}'`), `Missing PVC report: ${key}`);
  }
});

test('Phase B: Master Settings hosts Slabs, Wholesale Control, and Cards', () => {
  const hub = read('frontend/pages/master-settings/MasterSettingsHub.tsx');
  assert.match(hub, /'pvc-slabs-wholesale'/);
  assert.match(hub, /PvcSlabsAndWholesalePanel/);
  assert.match(hub, /'pvc-slabs'/);
  assert.match(hub, /'pvc-wholesale-control'/);
  assert.match(hub, /'pvc-cards'/);

  const panel = read('frontend/pages/master-settings/PvcSlabsAndWholesalePanel.tsx');
  assert.match(panel, /Slabs \(/);
  assert.match(panel, /Wholesale Control \(/);
  assert.match(panel, /Cards \(/);
  assert.match(panel, /getPvcCardTypes/);
  assert.match(panel, /createPvcCardType/);
});

test('Phase B: Old PVC URLs route to their new ERP homes preserving permissions', () => {
  const app = read('frontend/App.tsx');
  assert.match(app, /pathname === '\/csc\/pvc'/);
  assert.match(app, /pathname === '\/operations\/pvc'/);
  assert.match(app, /pathname === '\/pvc-printing'/);
  assert.match(app, /redirectTo: '\/customers\?tab=wholesale-shops'/);
  assert.match(app, /redirectTo: '\/transactions\?tab=pvc-ledger'/);
  assert.match(app, /redirectTo: '\/reports\?module=pvc-cards'/);
  assert.match(app, /redirectTo: '\/master-settings\?tab=pvc-slabs'/);
  assert.match(app, /redirectTo: '\/master-settings\?tab=pvc-wholesale-control'/);
  assert.match(app, /redirectTo: '\/master-settings\?tab=pvc-cards'/);
  assert.match(app, /redirectTo: '\/applications\?tab=pvc_orders'/);
  assert.match(app, /case 'csc-pvc':[\s\S]*initialScope="pvc_orders"/);
});
