import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app';
import { ErpStore } from '../server/erpStore';
import { Phase03Store } from '../server/phase03Store';
import { SecurityStore } from '../server/securityStore';
import { seedTestFixtures } from '../server/testFixtures';
import { performFourLayerLogin } from './testAuthHelper';
import { isWholesaleShopComplete } from '../frontend/components/crm/WholesaleShopsPanel';
import type { WholesaleShop } from '../shared/cscTypes';

const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

test('PVC Workspace keeps only Orders and Cards tabs and links to Master Homes', () => {
  const pvcSrc = readRepoFile('frontend/pages/csc/PvcPrintingPage.tsx');

  assert.match(pvcSrc, /export type PvcTabKey = 'orders' \| 'cards';/);
  assert.doesNotMatch(pvcSrc, /'wholesale-rates'/);
  assert.doesNotMatch(pvcSrc, /'profiles'/);
  assert.doesNotMatch(pvcSrc, /8 Reports/);
  assert.doesNotMatch(pvcSrc, /tab === 'slabs'/);
  assert.doesNotMatch(pvcSrc, /tab === 'shops'/);
  assert.doesNotMatch(pvcSrc, /tab === 'reports'/);

  // Links to consolidated master homes
  assert.match(pvcSrc, /CRM → Partner Shops/);
  assert.match(pvcSrc, /Master Settings → Slabs &amp; Control/);
  assert.match(pvcSrc, /Main Ledger \(A\/C 4002\)/);
  assert.match(pvcSrc, /CSC_RPT_16\/17/);

  // Existing workflows preserved
  assert.match(pvcSrc, /PVC-&lt;YYYY&gt;-&lt;6-digit&gt;/);
  assert.match(pvcSrc, /updatePvcDelivery/);
  assert.match(pvcSrc, /CscReceiptPrintModal/);
  assert.match(pvcSrc, /A4 Invoice/);
});

test('CRM integrates Customer Type selector and canonical Wholesale Partner Shops panel', () => {
  const crmSrc = readRepoFile('frontend/pages/erp/CustomersCrmPage.tsx');
  const panelSrc = readRepoFile('frontend/components/crm/WholesaleShopsPanel.tsx');

  assert.match(crmSrc, /id="crm-customer-type"/);
  assert.match(crmSrc, /value="Individual"/);
  assert.match(crmSrc, /value="Wholesale"/);
  assert.match(crmSrc, /Registered Wholesale Partner Shops/);
  assert.match(crmSrc, /<WholesaleShopsPanel/);
  assert.match(crmSrc, /isWholesaleShopComplete/);

  // Exact 5 table columns in canonical component
  assert.match(panelSrc, /Add Wholesale Shop/);
  assert.match(panelSrc, /Code \/ Shop/);
  assert.match(panelSrc, /Owner &amp; Contacts/);
  assert.match(panelSrc, /Address \/ PIN \/ GST/);
  assert.match(panelSrc, /Rate &amp; Approval/);
  assert.match(panelSrc, /Actions/);
  assert.match(panelSrc, /subscribeWholesaleShopsFromFirestore/);
  assert.match(panelSrc, /mun:wholesale-shops-changed/);
});

test('Master Settings hosts PVC Slabs & Wholesale Control sourced from CRM shops', () => {
  const hubSrc = readRepoFile('frontend/pages/master-settings/MasterSettingsHub.tsx');
  const panelSrc = readRepoFile('frontend/pages/master-settings/PvcSlabsAndWholesalePanel.tsx');

  assert.match(hubSrc, /'pvc-slabs-wholesale'/);
  assert.match(hubSrc, /PVC Slabs & Wholesale Control/);
  assert.match(hubSrc, /<PvcSlabsAndWholesalePanel/);

  assert.match(panelSrc, /subscribePvcSlabsFromFirestore/);
  assert.match(panelSrc, /subscribeWholesaleShopsFromFirestore/);
  assert.match(panelSrc, /subscribePvcRateHistoryFromFirestore/);
  assert.match(panelSrc, /Wholesale Partner Rate &amp; Approval Control/);
  assert.match(panelSrc, /CRM → Registered Wholesale Partner Shops/);
});

test('ApplicationCreateWizard enforces approved Wholesale Shop for Wholesale PVC orders', () => {
  const wizardSrc = readRepoFile('frontend/pages/erp/ApplicationCreateWizard.tsx');

  assert.match(wizardSrc, /const isWholesaleCustomer = selectedCustomer\?\.customerType === 'Wholesale'/);
  assert.match(wizardSrc, /Wholesale Shop Required/);
  assert.match(wizardSrc, /Wholesale Partner Shop \*/);
  assert.match(wizardSrc, /mun:wholesale-shops-changed/);
});

test('isWholesaleShopComplete validates required partner shop fields', () => {
  const validShop: WholesaleShop = {
    id: 'SH-1',
    shopCode: 'WS-001',
    shopName: 'Maa Tara Enterprise',
    ownerName: 'Raju Das',
    mobile: '9876543210',
    address: 'Domkal Bazar, Murshidabad',
    active: true,
    approvalStatus: 'Approved',
    customRatePerCard: null,
    createdAt: new Date().toISOString(),
  };

  assert.equal(isWholesaleShopComplete(validShop), true);
  assert.equal(isWholesaleShopComplete(null), false);
  assert.equal(isWholesaleShopComplete({ ...validShop, address: '' }), false);
  assert.equal(isWholesaleShopComplete({ ...validShop, mobile: '12345' }), false);
  assert.equal(isWholesaleShopComplete({ ...validShop, ownerName: '  ' }), false);
  assert.equal(isWholesaleShopComplete({ ...validShop, shopName: '' }), false);
});

test('Server customer create/update preserves backward-compatible customerType and wholesaleShopId', async () => {
  const store = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(store, phase03Store);
  seedTestFixtures({ phase03Store, erpStore });
  const app = createApp(store, { phase03Store, erpStore, enableRateLimit: false });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const login = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105');
    const authHeaders = {
      'Content-Type': 'application/json',
      Cookie: Object.entries(login.cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join('; '),
      'X-CSRF-Token': login.cookies.mun_csrf || '',
    };

    // 1. Default Individual customer (no customerType passed — backward compatible)
    const indRes = await fetch(`${baseUrl}/api/erp/customers`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        fullName: 'Walkin Individual Test',
        mobile: '9831112223',
        village: 'Berhampore',
        district: 'Murshidabad',
        pinCode: '742101',
      }),
    });
    assert.equal(indRes.status, 201);
    const indBody = (await indRes.json()) as {
      data: { customerId: string; customerType?: string; wholesaleShopId?: string };
    };
    assert.equal(indBody.data.customerType, 'Individual');
    assert.equal(indBody.data.wholesaleShopId, undefined);

    // 2. Wholesale customer linked to a partner shop
    const wsRes = await fetch(`${baseUrl}/api/erp/customers`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        fullName: 'Wholesale Shop Owner Test',
        mobile: '9831112224',
        village: 'Domkal',
        district: 'Murshidabad',
        pinCode: '742303',
        customerType: 'Wholesale',
        wholesaleShopId: 'SHOP-WS-001',
        wholesaleShopCode: 'ws-001',
      }),
    });
    assert.equal(wsRes.status, 201);
    const wsBody = (await wsRes.json()) as {
      data: {
        customerId: string;
        customerType?: string;
        wholesaleShopId?: string;
        wholesaleShopCode?: string;
      };
    };
    assert.equal(wsBody.data.customerType, 'Wholesale');
    assert.equal(wsBody.data.wholesaleShopId, 'SHOP-WS-001');
    assert.equal(wsBody.data.wholesaleShopCode, 'WS-001');

    // 3. Updating back to Individual clears wholesale shop linkage cleanly
    const patchRes = await fetch(
      `${baseUrl}/api/erp/customers/${encodeURIComponent(wsBody.data.customerId)}`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ customerType: 'Individual' }),
      }
    );
    assert.equal(patchRes.status, 200);
    const patchBody = (await patchRes.json()) as {
      data: { customerType?: string; wholesaleShopId?: string; wholesaleShopCode?: string };
    };
    assert.equal(patchBody.data.customerType, 'Individual');
    assert.equal(patchBody.data.wholesaleShopId, undefined);
    assert.equal(patchBody.data.wholesaleShopCode, undefined);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
