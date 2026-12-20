import fs from 'node:fs';
import path from 'node:path';
import { toPaiseInt } from '../shared/money.js';

type FieldSpec = { rupee: string; paisa: string };

const COLLECTION_FIELD_SPECS: Record<string, FieldSpec[]> = {
  rewardSettings: [
    { rupee: 'dailyPoolAmount', paisa: 'dailyPoolAmountPaisa' },
    { rupee: 'minInvoiceAmount', paisa: 'minInvoiceAmountPaisa' },
    { rupee: 'maxDiscountPerInvoice', paisa: 'maxDiscountPerInvoicePaisa' },
  ],
  rewardScratchCards: [
    { rupee: 'prizeAmount', paisa: 'prizeAmountPaisa' },
    { rupee: 'remainingAmount', paisa: 'remainingAmountPaisa' },
    { rupee: 'redeemedAmount', paisa: 'redeemedAmountPaisa' },
  ],
  rewardReferralEarnings: [
    { rupee: 'invoiceNetAmount', paisa: 'invoiceNetAmountPaisa' },
    { rupee: 'earnedAmount', paisa: 'earnedAmountPaisa' },
  ],
  rewardLedger: [
    { rupee: 'amount', paisa: 'amountPaisa' },
    { rupee: 'signedAmount', paisa: 'signedAmountPaisa' },
    { rupee: 'balanceAfter', paisa: 'balanceAfterPaisa' },
    { rupee: 'remainingAmount', paisa: 'remainingAmountPaisa' },
  ],
  rewardAuditLogs: [
    { rupee: 'adjustmentTotal', paisa: 'adjustmentTotalPaisa' },
  ],
};

export interface BackfillCollectionReport {
  scanned: number;
  toUpdate: number;
  alreadyBackfilled: number;
  skipped: number;
  conflicts: Array<{ docId: string; field: string; rupeeValue: number; existingPaisa: unknown; expectedPaisa: number }>;
  sumRupeesBefore: Record<string, number>;
  sumPaisaAfter: Record<string, number>;
}

export function planPaisaBackfillForCollection(
  collection: string,
  docs: Array<{ id: string; data: Record<string, unknown> }>
): {
  report: BackfillCollectionReport;
  updates: Array<{ id: string; patch: Record<string, unknown>; addedFields: string[] }>;
} {
  const specs = COLLECTION_FIELD_SPECS[collection] || [];
  const report: BackfillCollectionReport = {
    scanned: 0,
    toUpdate: 0,
    alreadyBackfilled: 0,
    skipped: 0,
    conflicts: [],
    sumRupeesBefore: {},
    sumPaisaAfter: {},
  };
  const updates: Array<{ id: string; patch: Record<string, unknown>; addedFields: string[] }> = [];

  for (const doc of docs) {
    report.scanned += 1;
    const patch: Record<string, unknown> = {};
    const addedFields: string[] = [];
    let hasConflict = false;
    let hasAnyField = false;

    for (const spec of specs) {
      const rawRupee = doc.data[spec.rupee];
      if (rawRupee === undefined || rawRupee === null) continue;
      const rupeeVal = Number(rawRupee);
      if (!Number.isFinite(rupeeVal)) continue;
      hasAnyField = true;
      const expectedPaisa = toPaiseInt(rupeeVal);
      report.sumRupeesBefore[spec.rupee] = (report.sumRupeesBefore[spec.rupee] || 0) + rupeeVal;

      const existingPaisa = doc.data[spec.paisa];
      if (existingPaisa !== undefined && existingPaisa !== null) {
        if (typeof existingPaisa === 'number' && Number.isSafeInteger(existingPaisa) && existingPaisa === expectedPaisa) {
          report.sumPaisaAfter[spec.paisa] = (report.sumPaisaAfter[spec.paisa] || 0) + existingPaisa;
          continue;
        }
        hasConflict = true;
        report.conflicts.push({
          docId: doc.id,
          field: spec.paisa,
          rupeeValue: rupeeVal,
          existingPaisa,
          expectedPaisa,
        });
        continue;
      }

      patch[spec.paisa] = expectedPaisa;
      addedFields.push(spec.paisa);
      report.sumPaisaAfter[spec.paisa] = (report.sumPaisaAfter[spec.paisa] || 0) + expectedPaisa;
    }

    if (!hasAnyField) {
      report.skipped += 1;
      continue;
    }
    if (hasConflict) {
      report.skipped += 1;
      continue;
    }
    if (addedFields.length === 0) {
      report.alreadyBackfilled += 1;
      continue;
    }
    report.toUpdate += 1;
    updates.push({ id: doc.id, patch, addedFields });
  }

  return { report, updates };
}

async function runCli() {
  const args = process.argv.slice(2);
  const isApply = args.includes('--apply');
  const dryRun = !isApply || args.includes('--dry-run');
  const confirmProjectArg = args.find((a) => a.startsWith('--confirm-project='));
  const confirmProject = confirmProjectArg ? confirmProjectArg.slice('--confirm-project='.length).trim() : '';

  if (!dryRun && !confirmProject) {
    console.error('Refusing --apply without --confirm-project=<projectId>. Default mode is --dry-run.');
    process.exit(1);
  }

  const outDir = path.resolve(process.cwd(), '.backfill-reports');
  fs.mkdirSync(outDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const summary = {
    mode: dryRun ? 'DRY_RUN' : 'APPLY',
    projectId: confirmProject || null,
    executedAt: new Date().toISOString(),
    note: 'No live Firestore mutations are performed without explicit FIREBASE_SERVICE_ACCOUNT_JSON + --apply --confirm-project=<id>.',
    collections: Object.keys(COLLECTION_FIELD_SPECS),
  };
  const reportPath = path.join(outDir, `backfill-rewards-paisa-report-${ts}.json`);
  fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`Rewards paisa backfill plan written (${summary.mode}): ${reportPath}`);
}

const isDirectExec = process.argv[1] && path.resolve(process.argv[1]).endsWith('backfill-rewards-paisa.ts');
if (isDirectExec) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
