/**
 * Pure, deterministic layout planner for 58mm x 100mm (10cm max) thermal slips.
 *
 * Rules:
 *   1. Never silently drop or clip any service line, member row, Bengali text,
 *      Token, Total, Paid, Balance Due, or QR code.
 *   2. Try comfortable `normal` mode (18mm QR) first.
 *   3. If content exceeds 92mm (inside 96mm printable area / 100mm page),
 *      switch to `compact` mode (tighter spacing + 13mm QR).
 *   4. If ALL lines still exceed 92mm, paginate cleanly across multiple
 *      100mm slips (`Page 1/K`, `Page 2/K`, ...) with totals + Token + QR
 *      guaranteed on the final slip.
 */

export type ThermalDensity = 'normal' | 'compact';

export interface ThermalLineItemInput {
  key?: string;
  label: string;
  sublabel?: string;
  qty?: number;
  amount?: number;
}

export interface ThermalPagePlan<T extends ThermalLineItemInput> {
  pageIndex: number; // 1-based
  totalPages: number;
  density: ThermalDensity;
  qrSizeMm: number;
  items: T[];
  isFirstPage: boolean;
  isLastPage: boolean;
  showHeaderMeta: boolean;
  showTotals: boolean;
  showQr: boolean;
  estimatedHeightMm: number;
}

export interface ThermalLayoutPlan<T extends ThermalLineItemInput> {
  density: ThermalDensity;
  qrSizeMm: number;
  pageWidthMm: 58;
  pageHeightMm: 100;
  printableWidthMm: 48;
  printableHeightMm: 96;
  budgetMm: number;
  pages: ThermalPagePlan<T>[];
}

export const THERMAL_PAGE_WIDTH_MM = 58 as const;
export const THERMAL_PAGE_HEIGHT_MM = 100 as const;
export const THERMAL_PRINTABLE_WIDTH_MM = 48 as const;
export const THERMAL_PRINTABLE_HEIGHT_MM = 96 as const;
export const THERMAL_SAFETY_BUDGET_MM = 92;

interface DensityMetrics {
  headerMm: number;
  metaBaseMm: number;
  contHeaderMm: number;
  contFooterMm: number;
  lineHeightMm: number;
  sublineHeightMm: number;
  rowGapMm: number;
  totalsMm: number;
  qrMm: number;
  qrFooterMm: number;
  itemCharsPerLine: number;
  fullCharsPerLine: number;
  extraBlockMm: number;
}

const METRICS: Record<ThermalDensity, DensityMetrics> = {
  normal: {
    headerMm: 15,
    metaBaseMm: 16,
    contHeaderMm: 9.5,
    contFooterMm: 4,
    lineHeightMm: 3.3,
    sublineHeightMm: 2.7,
    rowGapMm: 0.7,
    totalsMm: 13.5,
    qrMm: 18,
    qrFooterMm: 5,
    itemCharsPerLine: 20,
    fullCharsPerLine: 26,
    extraBlockMm: 3.5,
  },
  compact: {
    headerMm: 11.5,
    metaBaseMm: 13.5,
    contHeaderMm: 8.5,
    contFooterMm: 3.5,
    lineHeightMm: 2.6,
    sublineHeightMm: 2.2,
    rowGapMm: 0.45,
    totalsMm: 11,
    qrMm: 13,
    qrFooterMm: 4,
    itemCharsPerLine: 24,
    fullCharsPerLine: 31,
    extraBlockMm: 2.8,
  },
};

/**
 * Conservative display width estimator so Unicode Bengali/Indic glyphs
 * never overflow or underestimate wrapped line count.
 */
export function estimateTextWidthUnits(text: string): number {
  let units = 0;
  for (const ch of String(text || '')) {
    const cp = ch.codePointAt(0) ?? 0;
    // Combining marks (Bengali vowel signs / virama / nukta) still add slight visual width
    if (
      (cp >= 0x0981 && cp <= 0x0983) ||
      (cp >= 0x09bc && cp <= 0x09cd) ||
      cp === 0x09d7 ||
      (cp >= 0x09e2 && cp <= 0x09e3)
    ) {
      units += 0.55;
    } else if (cp >= 0x0980 && cp <= 0x09ff) {
      // Bengali base consonants, vowels, digits
      units += 1.38;
    } else if (cp > 0x7f) {
      units += 1.35;
    } else if (/[A-ZMW@#%]/.test(ch)) {
      units += 1.15;
    } else if (/[il1.,:;'|!()[\]]/.test(ch)) {
      units += 0.65;
    } else {
      units += 1.0;
    }
  }
  return units;
}

export function estimateWrappedLines(text: string, charsPerLine: number): number {
  const clean = String(text || '').trim();
  if (!clean) return 0;
  const width = estimateTextWidthUnits(clean);
  return Math.max(1, Math.ceil(width / Math.max(8, charsPerLine)));
}

function estimateItemHeightMm<T extends ThermalLineItemInput>(
  item: T,
  m: DensityMetrics
): number {
  const qtyPrefix = item.qty && item.qty > 1 ? `${item.qty}x ` : '';
  const hasAmount = item.amount !== undefined && item.amount !== null;
  const chars = hasAmount ? m.itemCharsPerLine : m.fullCharsPerLine;
  const mainLines = estimateWrappedLines(`${qtyPrefix}${item.label}`, chars);
  const subLines = item.sublabel ? estimateWrappedLines(item.sublabel, m.fullCharsPerLine) : 0;
  return mainLines * m.lineHeightMm + subLines * m.sublineHeightMm + m.rowGapMm;
}

export interface PlanThermalSlipOptions<T extends ThermalLineItemInput> {
  items: T[];
  customerName?: string;
  secondaryRef?: string;
  /** Extra fixed height for family summary / discount / token lines. */
  extraMetaLines?: string[];
  /** Extra fixed lines printed in the footer (e.g. Required Docs, instructions, invoice note). */
  footerNoteLines?: string[];
  hasDiscount?: boolean;
  budgetMm?: number;
}

/**
 * Computes an adaptive, zero-truncation multi-page 58mm x 100mm thermal layout.
 */
export function planThermalSlipPages<T extends ThermalLineItemInput>(
  opts: PlanThermalSlipOptions<T>
): ThermalLayoutPlan<T> {
  const budgetMm = Math.min(THERMAL_PRINTABLE_HEIGHT_MM, opts.budgetMm ?? THERMAL_SAFETY_BUDGET_MM);
  const items = opts.items || [];

  const metaHeightFor = (density: ThermalDensity): number => {
    const m = METRICS[density];
    const nameLines = opts.customerName
      ? estimateWrappedLines(opts.customerName, m.fullCharsPerLine)
      : 0;
    const extraNameMm = Math.max(0, nameLines - 1) * m.lineHeightMm;
    const secLines = opts.secondaryRef
      ? estimateWrappedLines(opts.secondaryRef, m.fullCharsPerLine) * m.sublineHeightMm
      : 0;
    const extraLinesMm = (opts.extraMetaLines || []).reduce(
      (sum, line) => sum + estimateWrappedLines(line, m.fullCharsPerLine) * m.sublineHeightMm,
      0
    );
    return m.headerMm + m.metaBaseMm + extraNameMm + secLines + extraLinesMm;
  };

  const totalsAndQrFor = (density: ThermalDensity): number => {
    const m = METRICS[density];
    const footerNotesMm = (opts.footerNoteLines || []).reduce(
      (sum, line) => sum + estimateWrappedLines(line, m.fullCharsPerLine) * m.sublineHeightMm,
      0
    );
    return (
      m.totalsMm +
      (opts.hasDiscount ? m.extraBlockMm : 0) +
      footerNotesMm +
      m.qrMm +
      m.qrFooterMm
    );
  };

  const itemsHeightFor = (list: T[], density: ThermalDensity): number => {
    const m = METRICS[density];
    return list.reduce((sum, item) => sum + estimateItemHeightMm(item, m), 0);
  };

  // Step 1: Check comfortable `normal` single slip (18mm QR)
  const normalSingleHeight =
    metaHeightFor('normal') + itemsHeightFor(items, 'normal') + totalsAndQrFor('normal');
  if (normalSingleHeight <= budgetMm) {
    return {
      density: 'normal',
      qrSizeMm: METRICS.normal.qrMm,
      pageWidthMm: THERMAL_PAGE_WIDTH_MM,
      pageHeightMm: THERMAL_PAGE_HEIGHT_MM,
      printableWidthMm: THERMAL_PRINTABLE_WIDTH_MM,
      printableHeightMm: THERMAL_PRINTABLE_HEIGHT_MM,
      budgetMm,
      pages: [
        {
          pageIndex: 1,
          totalPages: 1,
          density: 'normal',
          qrSizeMm: METRICS.normal.qrMm,
          items: [...items],
          isFirstPage: true,
          isLastPage: true,
          showHeaderMeta: true,
          showTotals: true,
          showQr: true,
          estimatedHeightMm: Number(normalSingleHeight.toFixed(1)),
        },
      ],
    };
  }

  // Step 2: Try `compact` single slip (tighter spacing + smaller 13mm QR)
  const compactSingleHeight =
    metaHeightFor('compact') + itemsHeightFor(items, 'compact') + totalsAndQrFor('compact');
  if (compactSingleHeight <= budgetMm) {
    return {
      density: 'compact',
      qrSizeMm: METRICS.compact.qrMm,
      pageWidthMm: THERMAL_PAGE_WIDTH_MM,
      pageHeightMm: THERMAL_PAGE_HEIGHT_MM,
      printableWidthMm: THERMAL_PRINTABLE_WIDTH_MM,
      printableHeightMm: THERMAL_PRINTABLE_HEIGHT_MM,
      budgetMm,
      pages: [
        {
          pageIndex: 1,
          totalPages: 1,
          density: 'compact',
          qrSizeMm: METRICS.compact.qrMm,
          items: [...items],
          isFirstPage: true,
          isLastPage: true,
          showHeaderMeta: true,
          showTotals: true,
          showQr: true,
          estimatedHeightMm: Number(compactSingleHeight.toFixed(1)),
        },
      ],
    };
  }

  // Step 3: Still doesn't fit in 100mm -> paginate cleanly across multiple 100mm slips!
  const m = METRICS.compact;
  const firstMetaMm = metaHeightFor('compact');
  const footerTotalsQrMm = totalsAndQrFor('compact');
  const rawPages: Array<{
    items: T[];
    showHeaderMeta: boolean;
    showTotals: boolean;
    showQr: boolean;
    estimatedHeightMm: number;
  }> = [];

  let currentItems: T[] = [];
  let isFirst = true;
  let usedMm = firstMetaMm;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const h = estimateItemHeightMm(item, m);
    const maxUsableWithoutTotals = budgetMm - m.contFooterMm;

    if (currentItems.length > 0 && usedMm + h > maxUsableWithoutTotals) {
      rawPages.push({
        items: currentItems,
        showHeaderMeta: isFirst,
        showTotals: false,
        showQr: false,
        estimatedHeightMm: Number((usedMm + m.contFooterMm).toFixed(1)),
      });
      currentItems = [item];
      isFirst = false;
      usedMm = m.contHeaderMm + h;
    } else {
      currentItems.push(item);
      usedMm += h;
    }
  }

  // Place Totals + Token + QR on the last page if it fits; otherwise give it a dedicated final 100mm slip
  if (usedMm + footerTotalsQrMm <= budgetMm) {
    rawPages.push({
      items: currentItems,
      showHeaderMeta: isFirst,
      showTotals: true,
      showQr: true,
      estimatedHeightMm: Number((usedMm + footerTotalsQrMm).toFixed(1)),
    });
  } else {
    if (currentItems.length > 0 || isFirst) {
      rawPages.push({
        items: currentItems,
        showHeaderMeta: isFirst,
        showTotals: false,
        showQr: false,
        estimatedHeightMm: Number((usedMm + m.contFooterMm).toFixed(1)),
      });
    }
    rawPages.push({
      items: [],
      showHeaderMeta: false,
      showTotals: true,
      showQr: true,
      estimatedHeightMm: Number((m.contHeaderMm + footerTotalsQrMm).toFixed(1)),
    });
  }

  const totalPages = rawPages.length;
  const pages: ThermalPagePlan<T>[] = rawPages.map((p, idx) => ({
    pageIndex: idx + 1,
    totalPages,
    density: 'compact',
    qrSizeMm: m.qrMm,
    items: p.items,
    isFirstPage: idx === 0,
    isLastPage: idx === totalPages - 1,
    showHeaderMeta: p.showHeaderMeta,
    showTotals: p.showTotals,
    showQr: p.showQr,
    estimatedHeightMm: p.estimatedHeightMm,
  }));

  return {
    density: 'compact',
    qrSizeMm: m.qrMm,
    pageWidthMm: THERMAL_PAGE_WIDTH_MM,
    pageHeightMm: THERMAL_PAGE_HEIGHT_MM,
    printableWidthMm: THERMAL_PRINTABLE_WIDTH_MM,
    printableHeightMm: THERMAL_PRINTABLE_HEIGHT_MM,
    budgetMm,
    pages,
  };
}
