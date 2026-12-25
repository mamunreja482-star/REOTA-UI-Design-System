import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Phase C: "PVC Card Printing (Desk & 8 Reports)" button and embedded desk are removed from Services', () => {
  const browser = read('frontend/components/services/ServicesCategoryBrowser.tsx');
  assert.doesNotMatch(browser, /Desk &amp; 8 Reports/);
  assert.doesNotMatch(browser, /Desk & 8 Reports/);
  assert.doesNotMatch(browser, /pvcWorkspaceOpen/);
  assert.doesNotMatch(browser, /onSelectPvc/);
  assert.doesNotMatch(browser, /pvcWorkspaceContent/);

  const catalog = read('frontend/pages/erp/ServicesCatalogPage.tsx');
  assert.doesNotMatch(catalog, /PvcPrintingPage/);
  assert.doesNotMatch(catalog, /pvcWorkspaceOpen/);
  assert.doesNotMatch(catalog, /pvcWorkspaceContent/);
});

test('Phase C: "PVC Card Printing Services" category and its services remain intact in catalog seeds', () => {
  const catalog675 = read('shared/servicesCatalog675.ts');
  assert.match(catalog675, /name:\s*'PVC Card Printing Services'/);

  const cscSeed = read('shared/cscCatalogSeed.ts');
  assert.match(cscSeed, /name:\s*'PVC Card Printing Services'/);
});
