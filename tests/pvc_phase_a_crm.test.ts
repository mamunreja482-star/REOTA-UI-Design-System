import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CscStore } from '../server/cscStore';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Phase A: CRM Wholesale shop registration defaults to Pending and deduplicates repeat saves per customer', () => {
  const store = new CscStore();
  const uniqueCid = `CUST-PHASEA-${Date.now()}`;
  const beforeCount = store.wholesaleShops.length;

  const first = store.createWholesaleShop({
    customerId: uniqueCid,
    shopName: 'Phase A Test Cyber Cafe',
    ownerName: 'Test Owner',
    mobile: '9876543210',
    address: 'Berhampore, Murshidabad',
    pinCode: '742101',
  });

  assert.equal(first.customerId, uniqueCid);
  assert.equal(first.approvalStatus, 'Pending', 'New wholesale shop must start Pending (never auto-approved)');
  assert.equal(store.wholesaleShops.length, beforeCount + 1);

  // Repeat save for same customerId updates in place without creating a duplicate
  const second = store.createWholesaleShop({
    customerId: uniqueCid,
    shopName: 'Phase A Test Cyber Cafe Updated',
    ownerName: 'Test Owner Updated',
    mobile: '9876543211',
    address: 'Berhampore Station Road',
    pinCode: '742101',
    approvalStatus: 'Approved', // Even if caller passes Approved on repeat create, approval must stay Pending
  });

  assert.equal(second.id, first.id, 'Repeat save must keep existing shop ID');
  assert.equal(second.shopCode, first.shopCode, 'Repeat save must keep existing shopCode');
  assert.equal(second.shopName, 'Phase A Test Cyber Cafe Updated');
  assert.equal(second.approvalStatus, 'Pending', 'Repeat save must not auto-approve');
  assert.equal(store.wholesaleShops.length, beforeCount + 1, 'No duplicate shop allowed');
  assert.equal(
    store.wholesaleShops.filter((s) => s.customerId === uniqueCid).length,
    1,
    'Exactly one shop linked to the CRM customer'
  );
});

test('Phase A: Server POST /api/csc/pvc/shops enforces Pending approval status', () => {
  const routes = read('server/cscRoutes.ts');
  assert.match(routes, /app\.post\('\/api\/csc\/pvc\/shops'[\s\S]*body\.approvalStatus\s*=\s*'Pending'/);
});

test('Phase A: CRM UI and API support Individual (default) / Wholesale linking and Registered Wholesale Partner Shops list', () => {
  const erpRoutes = read('server/erpRoutes.ts');
  assert.match(erpRoutes, /customerType:\s*b\.customerType\s*===\s*'Wholesale'\s*\?\s*'Wholesale'\s*:\s*'Individual'/);
  assert.match(erpRoutes, /wholesaleShopId/);
  assert.match(erpRoutes, /wholesaleShopCode/);

  const crm = read('frontend/pages/erp/CustomersCrmPage.tsx');
  assert.match(crm, /id="crm-customer-type"/);
  assert.match(crm, /customerType:\s*'Individual'\s*as\s*'Individual'\s*\|\s*'Wholesale'/);
  assert.match(crm, /<WholesaleShopsPanel/);
  assert.match(crm, /isWholesaleShopComplete/);
  assert.match(crm, /id="crm-wholesale-shops-section"/);
  assert.match(crm, /syncWholesaleShopForCustomer/);
  assert.match(crm, /approvalStatus:\s*'Pending'/);

  const shopsPanel = read('frontend/components/crm/WholesaleShopsPanel.tsx');
  assert.match(shopsPanel, /Registered Wholesale Partner Shops/);
  assert.match(shopsPanel, /approvalStatus:\s*'Pending'/);

  const wizard = read('frontend/pages/erp/ApplicationCreateWizard.tsx');
  assert.match(wizard, /const isWholesaleCustomer = selectedCustomer\?\.customerType === 'Wholesale';/);
  assert.match(wizard, /mun:wholesale-shops-changed/);
});
