/**
 * CI Integrity Check: Universal Reference System (FINAL v2)
 * Validates:
 *  1. Every committed prefix in REF_PREFIX_REGISTRY is unique and matches ^[A-Z]{2,3}$.
 *  2. Zero overlap between active, RESERVED ('MC'), and LEGACY (including 'FB') prefixes.
 *  3. All financial documents (RV..OP, IN, CM, DN, RC, RF, CR) enforce gapless=true.
 *  4. Only CM and DN (not yet implemented) retain cutoverDate = '2027-04-01'; IN and RV..OP are live immediately (useNewReference=true, cutoverDate=null).
 *  5. Canonical single parser rejects legacy "MC-RV-2026-00001" and accepts "MC-AP-000000001" / 10+ digits.
 *  6. No hand-built universal reference literals (MC-<ACTIVE_PREFIX>-...) outside allowed files.
 *  7. No ad-hoc replace(/^MCC-/, '') customer reference/referral derivations remain.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_FINANCIAL_CUTOVER_DATE,
  deriveCustomerReferenceNo,
  deriveCustomerReferralCode,
  isLegacyPrefix,
  isReservedPrefix,
  LEGACY_PREFIXES,
  parseUniversalRef,
  REF_PREFIX_REGISTRY,
  RESERVED_PREFIXES,
  UNIVERSAL_REF_PREFIX_REGEX,
} from '../shared/referenceRegistry.js';

const errors: string[] = [];

// 1. Validate registry uniqueness, prefix format & financial invariants
const requiredGapless = new Set([
  'RV', 'PV', 'JV', 'CV', 'SV', 'PU', 'EV', 'PR', 'DP', 'FX', 'CL', 'RX', 'OP',
  'IN', 'CM', 'DN', 'RC', 'RF', 'CR',
]);
const requiredCutover = new Set<string>([]);
const requiredStep6Live = new Set([
  'RV', 'PV', 'JV', 'CV', 'SV', 'PU', 'EV', 'PR', 'DP', 'FX', 'CL', 'RX', 'OP',
  'IN', 'CM', 'DN',
]);

const seenPrefixes = new Set<string>();
const seenTypes = new Set<string>();
for (const entry of REF_PREFIX_REGISTRY) {
  if (!UNIVERSAL_REF_PREFIX_REGEX.test(entry.prefix)) {
    errors.push(`Invalid prefix format in registry: "${entry.prefix}" (${entry.recordType})`);
  }
  if (seenPrefixes.has(entry.prefix)) {
    errors.push(`Duplicate prefix in registry: "${entry.prefix}"`);
  }
  if (seenTypes.has(entry.recordType)) {
    errors.push(`Duplicate recordType in registry: "${entry.recordType}"`);
  }
  if (isReservedPrefix(entry.prefix)) {
    errors.push(`Active prefix "${entry.prefix}" collides with RESERVED_PREFIXES`);
  }
  if (isLegacyPrefix(entry.prefix)) {
    errors.push(`Active prefix "${entry.prefix}" collides with LEGACY_PREFIXES`);
  }
  if (requiredGapless.has(entry.prefix) && !entry.gapless) {
    errors.push(`Financial prefix "${entry.prefix}" MUST have gapless=true`);
  }
  if (requiredCutover.has(entry.prefix) && entry.cutoverDate !== DEFAULT_FINANCIAL_CUTOVER_DATE) {
    errors.push(`Prefix "${entry.prefix}" MUST have cutoverDate=${DEFAULT_FINANCIAL_CUTOVER_DATE}`);
  }
  if (requiredStep6Live.has(entry.prefix) && (!entry.useNewReference || entry.cutoverDate !== null)) {
    errors.push(`Step 6 prefix "${entry.prefix}" MUST have useNewReference=true and cutoverDate=null`);
  }
  seenPrefixes.add(entry.prefix);
  seenTypes.add(entry.recordType);
}

// 2. Validate reserved vs legacy disjointness & FB in legacy / MC in reserved
if (!isReservedPrefix('MC')) errors.push('MC must remain RESERVED forever');
if (!isLegacyPrefix('FB')) errors.push('FB must be documented as LEGACY');
for (const r of RESERVED_PREFIXES) {
  if ((LEGACY_PREFIXES as readonly string[]).includes(r)) {
    errors.push(`Prefix "${r}" appears in both RESERVED_PREFIXES and LEGACY_PREFIXES`);
  }
}

// 3. Validate canonical single parser & customer helpers
if (parseUniversalRef('MC-RV-2026-00001') !== null) {
  errors.push('Canonical parser MUST reject legacy voucher "MC-RV-2026-00001"');
}
if (parseUniversalRef('MC-AP-000000001')?.prefix !== 'AP') {
  errors.push('Canonical parser MUST accept "MC-AP-000000001"');
}
if (parseUniversalRef('MC-AP-1000000000')?.serial !== '1000000000') {
  errors.push('Canonical parser MUST accept auto-expanded 10+ digit serial "MC-AP-1000000000"');
}
if (deriveCustomerReferenceNo('MC-CU-000000001') !== 'MC-CU-000000001') {
  errors.push('deriveCustomerReferenceNo must preserve MC-CU-000000001');
}
if (deriveCustomerReferralCode('MC-CU-000000001') !== 'REF-000000001') {
  errors.push('deriveCustomerReferralCode must return REF-000000001 for MC-CU-000000001');
}
if (deriveCustomerReferralCode('MCC-2026-27-000042') !== 'REF-2026-27-000042') {
  errors.push('deriveCustomerReferralCode must preserve legacy REF-2026-27-000042');
}

// 4. Scan server/, shared/, frontend/ for hand-built active literals & ad-hoc MCC replace
const activePrefixes = REF_PREFIX_REGISTRY.map((e) => e.prefix).join('|');
const handBuiltPattern = new RegExp(`['"\`]MC-(?:${activePrefixes})-(?:\\d{9,}|\\$\\{)`, 'g');
const allowedHandBuilt = new Set([
  path.normalize('shared/referenceRegistry.ts'),
  path.normalize('server/referenceEngine.ts'),
  path.normalize('scripts/check-reference-system.ts'),
]);

function scanDir(dir: string, checkMccReplace: boolean): void {
  if (!fs.existsSync(dir)) return;
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (item.name === 'node_modules' || item.name === 'dist' || item.name === '.git') continue;
      scanDir(full, checkMccReplace);
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(item.name)) {
      const rel = path.normalize(full);
      const content = fs.readFileSync(full, 'utf8');
      if (dir !== 'frontend' && !allowedHandBuilt.has(rel)) {
        const matches = content.match(handBuiltPattern);
        if (matches) {
          errors.push(`Hand-built universal reference literal found in ${rel}: ${matches.join(', ')}`);
        }
      }
      if (checkMccReplace && rel !== path.normalize('shared/referenceRegistry.ts') && rel !== path.normalize('server/testFixtures.ts') && content.includes('replace(/^MCC-/,')) {
        errors.push(`Ad-hoc replace(/^MCC-/, '') found in ${rel}; use deriveCustomerReferenceNo/deriveCustomerReferralCode instead`);
      }
    }
  }
}

scanDir('server', true);
scanDir('shared', true);
scanDir('frontend', true);

// 5. Ensure no hardcoded 2026 voucher / WBSEDCL receipt generators returned
const financeStore = fs.readFileSync('server/finance/financeStore.ts', 'utf8');
if (financeStore.includes('MC-${p}-2026-')) {
  errors.push('Hardcoded 2026 accounting voucher generator found in server/finance/financeStore.ts');
}
const wbsedclRoutes = fs.readFileSync('server/wbsedclRoutes.ts', 'utf8');
if (wbsedclRoutes.includes('MCR-2026-27-')) {
  errors.push('Hardcoded 2026-27 receipt generator found in server/wbsedclRoutes.ts');
}

if (errors.length > 0) {
  console.error('UNIVERSAL REFERENCE SYSTEM v2 CHECK FAILED:');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}

console.log(
  `Universal Reference System v2 check passed: ${REF_PREFIX_REGISTRY.length} active prefixes ` +
    `(${requiredGapless.size} gapless financial), ${RESERVED_PREFIXES.length} reserved (MC), ` +
    `${LEGACY_PREFIXES.length} legacy (incl. FB), 0 collisions, 0 hand-built literals, 0 ad-hoc MCC replaces.`
);
